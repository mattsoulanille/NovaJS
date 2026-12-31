import 'jasmine';
import { encodeSave, saveDefaults } from '../nova_plugin/pilot/index.js';
import { discoveryKeyFor } from '../nova_plugin/player/index.js';
import {
    historyKeyFor, loadHistory, recordCheckpoint, rewindPilotSave,
} from '../title/pilot_history.js';
import {
    bringBackRustCopy, createPilot, deletePilot, getActivePilot, listPilots, openPilot,
    PILOT_REGISTRY_KEY, PilotRecord,
} from '../title/pilot_registry.js';
import { MAX_BACKUPS_PER_KEY, PilotStore, StoreWrite } from './pilot_store.js';
import { MemoryBackend, MemoryChannelHub, MemoryLocalStorage } from './pilot_store_memory.js';
import {
    copyBeforeRust, firstRustCopyKey, NoRustCopyError, readRustCopy, rustCopies,
} from './rust_copies.js';
import {
    keepRustMark, markingStorage, pilotTexts, PilotTexts, rustMark, rustMarkFits, rustMarkKey,
    textDigest,
} from './rust_mark.js';

const quiet = { info() { }, warn() { }, error() { } };
let clock = 2_000_000;
let tabs = 0;

function open(local: MemoryLocalStorage, backend: MemoryBackend, hub?: MemoryChannelHub) {
    return PilotStore.open({
        local, backend, tabId: `rust${++tabs}`, now: () => clock, log: quiet,
        ...(hub ? { channel: hub.channel() } : {}),
    });
}

const save = (credits: number) => encodeSave({
    ...saveDefaults(), ship: 'nova:128', outfits: [], system: 'nova:130', credits,
});

/** The pilot saves, as the game does it: the three texts, one after another. */
function play(storage: Pick<PilotStore, 'getItem' | 'setItem' | 'removeItem'>, saveKey: string,
    credits: number) {
    storage.setItem(saveKey, save(credits));
    recordCheckpoint(saveKey, JSON.parse(save(credits)), { label: `At ${credits}` }, storage);
    storage.setItem(discoveryKeyFor(saveKey),
        JSON.stringify({ version: 1, entries: [['nova:130', credits]] }));
}

async function setUp() {
    const local = new MemoryLocalStorage(), backend = new MemoryBackend();
    const store = await open(local, backend);
    const pilot = createPilot({ name: 'Kestrel', nickname: 'K', gender: 'female', strict: false }, store);
    play(store, pilot.saveKey, 100);
    await store.flush();
    return { local, backend, store, pilot, key: pilot.saveKey };
}

/** The copies in the database, the first one first. */
function copiesIn(backend: MemoryBackend, saveKey: string) {
    const first = firstRustCopyKey(saveKey);
    return [...backend.rows.keys()].filter(key => key.startsWith(first)).sort()
        .map(key => ({ key, copy: readRustCopy(backend.value(key) ?? undefined) }));
}

const textsOf = ({ save, history, discovery }: PilotTexts): PilotTexts => ({ save, history, discovery });

/** The pilot's own records, without the mark and what is beside it. */
const pilotRows = (backend: MemoryBackend, saveKey: string) => JSON.stringify(
    [saveKey, historyKeyFor(saveKey), discoveryKeyFor(saveKey)].map(key => backend.rows.get(key)));

const reason = (promise: Promise<unknown>) => promise.then(() => 'copied', (e: unknown) => {
    expect(e).toBeInstanceOf(NoRustCopyError);
    return (e as Error).message;
});

describe('the copies from before the Rust engine', () => {
    beforeEach(() => {
        clock += 10_000;
        spyOn(console, 'warn');
    });

    it('keep the pilot letter for letter before its first session, and change nothing of it', async () => {
        const { local, backend, store, pilot, key } = await setUp();
        const rows = pilotRows(backend, key), registry = local.getItem(PILOT_REGISTRY_KEY);
        const texts = pilotTexts(key, store);
        expect(await copyBeforeRust(store, key, { pilot })).toEqual(texts);
        const copies = copiesIn(backend, key);
        expect(copies.map(c => c.key)).toEqual([firstRustCopyKey(key)]);
        expect(textsOf(copies[0].copy!)).toEqual(texts);
        expect(PilotRecord.is(copies[0].copy!.pilot)).toBeTrue();
        await store.flush();
        expect(pilotRows(backend, key)).toBe(rows);
        expect(local.getItem(PILOT_REGISTRY_KEY)).toBe(registry);
        expect(rustMarkFits(backend.value(rustMarkKey(key)), texts)).toBeTrue();
    });

    it('are not made again while only Rust saves the pilot', async () => {
        const { local, backend, store, key } = await setUp();
        const texts = await copyBeforeRust(store, key);
        const before = JSON.stringify(copiesIn(backend, key));
        const rust = markingStorage(store, key, texts);
        play(rust, key, 200);
        rust.removeItem(discoveryKeyFor(key));
        await store.flush();
        clock += 1000;
        const next = await open(local, backend);
        await copyBeforeRust(next, key);
        expect(JSON.stringify(copiesIn(backend, key))).toBe(before);
    });

    it('are two at most: the first stays, the latest follows what TypeScript saves', async () => {
        const { backend, store, key } = await setUp();
        const first = await copyBeforeRust(store, key);
        for (const credits of [200, 300, 400]) {
            clock += 1000;
            play(store, key, credits);
            const texts = await copyBeforeRust(store, key);
            const copies = copiesIn(backend, key);
            expect(copies.length).toBe(2);
            expect(textsOf(copies[0].copy!)).toEqual(first);
            expect(textsOf(copies[1].copy!)).toEqual(texts);
            expect(texts.save).toBe(save(credits));
            expect(rustCopies(store, key).map(c => c.first)).toEqual([true, false]);
            expect(rustCopies(store, key)[1].at - clock).toBeLessThan(10);
        }
    });

    it('notice a save in any one of the three texts', async () => {
        for (const which of ['', ':history', ':discovery']) {
            const { backend, store, key } = await setUp();
            await copyBeforeRust(store, key);
            clock += 1000;
            store.setItem(key + which, `${store.getItem(key + which)} `);
            await copyBeforeRust(store, key);
            expect(copiesIn(backend, key).length).withContext(which).toBe(2);
        }
    });

    it('have what is still queued when the session starts', async () => {
        const { backend, store, key } = await setUp();
        play(store, key, 555);
        expect(backend.value(key)).toBe(save(100));
        await copyBeforeRust(store, key);
        expect(copiesIn(backend, key)[0].copy!.save).toBe(save(555));
    });

    it('have what the last page left in its journal', async () => {
        const { local, backend, store, key } = await setUp();
        backend.hold = true;
        play(store, key, 556);
        (store as unknown as { onPageHiding(): void }).onPageHiding();
        backend.hold = false;
        const next = await open(local, backend);
        await copyBeforeRust(next, key);
        expect(copiesIn(backend, key)[0].copy!.save).toBe(save(556));
    });

    it('are of a pilot that has never flown, too', async () => {
        const { backend, store } = await setUp();
        const wren = createPilot({ name: 'Wren', nickname: '', gender: 'male', strict: false }, store);
        await copyBeforeRust(store, wren.saveKey, { pilot: wren });
        const [{ copy }] = copiesIn(backend, wren.saveKey);
        expect(textsOf(copy!)).toEqual({ save: null, history: null, discovery: null });
        const back = bringBackRustCopy(copy!, store);
        expect(back.ok && store.getItem(back.pilot.saveKey)).toBeNull();
    });

    it('are each pilot\'s own', async () => {
        const { backend, store, key } = await setUp();
        await copyBeforeRust(store, key);
        const wren = createPilot({ name: 'Wren', nickname: '', gender: 'male', strict: false }, store);
        play(store, wren.saveKey, 7);
        await copyBeforeRust(store, wren.saveKey);
        expect(copiesIn(backend, key).map(c => c.copy!.save)).toEqual([save(100)]);
        expect(copiesIn(backend, wren.saveKey).map(c => c.copy!.save)).toEqual([save(7)]);
    });

    describe('with another tab', () => {
        it('wait while it saves the pilot, and are of one moment', async () => {
            const { backend, store, key } = await setUp();
            // Its save is in the database, and the word of it not here yet.
            const theirs = await open(new MemoryLocalStorage(), backend);
            clock += 1000;
            play(theirs, key, 900);
            await theirs.flush();
            const copied = copyBeforeRust(store, key);
            setTimeout(() => {
                for (const which of ['', ':history', ':discovery']) {
                    const row = backend.rows.get(key + which)!;
                    (store as unknown as { applyRemote(data: unknown): void })
                        .applyRemote({ key: key + which, ...row });
                }
            }, 80);
            expect(await copied).toEqual(pilotTexts(key, theirs));
            expect(copiesIn(backend, key)[0].copy!.save).toBe(save(900));
        });

        it('end the wait in plain words, with no copy and no mark', async () => {
            const { backend, store, key } = await setUp();
            const theirs = await open(new MemoryLocalStorage(), backend);
            clock += 1000;
            play(theirs, key, 900);
            await theirs.flush();
            expect(await reason(copyBeforeRust(store, key, { settleMs: 60 })))
                .toContain('it may be open in another tab');
            expect(copiesIn(backend, key)).toEqual([]);
            expect(store.getItem(rustMarkKey(key))).toBeNull();
        });

        it('lose nothing when both start at once, whatever the order of their steps', async () => {
            // Seeds 51000 to 51119: which of the two does its next step.
            for (let seed = 51000; seed < 51120; seed++) {
                const { local, backend, store, key } = await setUp();
                const withFirst = seed % 2 === 0;
                if (withFirst) {
                    await copyBeforeRust(store, key);
                    clock += 1000;
                    play(store, key, seed);
                    await store.flush();
                }
                const firstText = backend.value(firstRustCopyKey(key));
                const hub = new MemoryChannelHub();
                let state = seed;
                const waiting: Array<() => void> = [];
                const stepped = (inner: MemoryBackend) => new Proxy(inner, {
                    get(target, name) {
                        const member = Reflect.get(target, name) as unknown;
                        if (typeof member !== 'function'
                            || !['readTogether', 'add', 'remove', 'write'].includes(String(name))) {
                            return member;
                        }
                        return async (...args: unknown[]) => {
                            await new Promise<void>(resolve => waiting.push(resolve));
                            return (member as (...a: unknown[]) => unknown).apply(target, args);
                        };
                    },
                });
                const tabsOpen = await Promise.all([0, 1].map(() => open(local, stepped(backend), hub)));
                let done = 0;
                const results = tabsOpen.map(tab => copyBeforeRust(tab, key).finally(() => done++));
                while (done < 2) {
                    await new Promise(resolve => setImmediate(resolve));
                    state = (Math.imul(state, 1103515245) + 12345) >>> 0;
                    waiting.splice((state >>> 16) % Math.max(1, waiting.length), 1)[0]?.();
                }
                const texts = await results[0];
                expect(await results[1]).toEqual(texts);
                const copies = copiesIn(backend, key);
                expect(copies.every(c => c.copy)).withContext(`seed ${seed}`).toBeTrue();
                if (withFirst) {
                    expect(backend.value(firstRustCopyKey(key))).toBe(firstText);
                }
                expect(copies.some(c => c.copy!.save === texts.save && c.copy!.history === texts.history))
                    .withContext(`seed ${seed}`).toBeTrue();
                waiting.splice(0).forEach(go => go());
                // The next start clears up what two at once may leave.
                clock += 1000;
                const next = await open(new MemoryLocalStorage(), backend);
                play(next, key, 1);
                await copyBeforeRust(next, key);
                expect(copiesIn(backend, key).length).withContext(`seed ${seed}`).toBe(2);
            }
        });
    });

    describe('that cannot be made', () => {
        it('say that the storage is full, and leave the older ones', async () => {
            const { backend, store, key } = await setUp();
            const add = spyOn(backend, 'add').and.callThrough();
            const full = Object.assign(new Error('full'), { name: 'QuotaExceededError' });
            add.and.rejectWith(full);
            expect(await reason(copyBeforeRust(store, key))).toMatch(/full/);
            expect(copiesIn(backend, key)).toEqual([]);
            add.and.callThrough();
            await copyBeforeRust(store, key);
            for (const credits of [200, 300]) {
                clock += 1000;
                play(store, key, credits);
                await store.flush();
                const before = JSON.stringify(copiesIn(backend, key));
                const rows = pilotRows(backend, key);
                add.and.rejectWith(full);
                expect(await reason(copyBeforeRust(store, key))).toMatch(/full/);
                expect(JSON.stringify(copiesIn(backend, key))).toBe(before);
                expect(pilotRows(backend, key)).toBe(rows);
                add.and.callThrough();
                await copyBeforeRust(store, key);
                expect(copiesIn(backend, key)[1].copy!.save).toBe(save(credits));
            }
        });

        it('are not taken for made when they come back different', async () => {
            const { backend, store, key } = await setUp();
            await copyBeforeRust(store, key);
            clock += 1000;
            play(store, key, 200);
            await copyBeforeRust(store, key);
            const before = JSON.stringify(copiesIn(backend, key));
            clock += 1000;
            play(store, key, 300);
            const add = backend.add.bind(backend);
            backend.add = async (write: StoreWrite & { readonly value: string }) => {
                backend.garbleKeys.add(write.key);
                return add(write);
            };
            expect(await reason(copyBeforeRust(store, key))).toContain('did not come back');
            expect(JSON.stringify(copiesIn(backend, key))).toBe(before);
        });

        it('are not made anew over a first one that cannot be read', async () => {
            const { backend, store, key } = await setUp();
            await copyBeforeRust(store, key);
            const row = backend.rows.get(firstRustCopyKey(key))!;
            row.value = row.value!.slice(0, -5);
            const damaged = row.value;
            expect(await reason(copyBeforeRust(store, key))).toContain('cannot be read');
            expect(backend.value(firstRustCopyKey(key))).toBe(damaged);
        });

        it('end in time when the database does not answer', async () => {
            const { backend, store, key } = await setUp();
            backend.hold = true;
            expect(await reason(copyBeforeRust(store, key, { timeoutMs: 40 }))).toContain('in time');
            backend.hold = false;
            await new Promise(resolve => setTimeout(resolve, 20));
            expect(copiesIn(backend, key)).toEqual([]);
        });

        it('say so in a browser without the database', async () => {
            expect(await reason(copyBeforeRust(undefined, 'novajs:save'))).toContain('database');
        });

        it('are no matter of the mark: without room for it one copy too many is made', async () => {
            const { backend, store, key } = await setUp();
            backend.failKeys.add(rustMarkKey(key));
            await copyBeforeRust(store, key);
            await store.flush();
            expect(backend.value(rustMarkKey(key))).toBeNull();
            expect(copiesIn(backend, key).length).toBe(1);
        });
    });

    /**
     * The tab is closed at the nth thing asked of the database: before it is
     * done, or after, with the answer never heard.
     */
    it('survive the tab being closed at each step', async () => {
        for (const had of [0, 1, 2]) {
            for (const done of [false, true]) {
                for (let at = 0; ; at++) {
                    const { local, backend, store, key } = await setUp();
                    for (let made = 0; made < had; made++) {
                        await copyBeforeRust(store, key);
                        clock += 1000;
                        play(store, key, 200 + made);
                    }
                    await store.flush();
                    const texts = pilotTexts(key, store), rows = pilotRows(backend, key);
                    const before = copiesIn(backend, key);
                    let steps = 0;
                    const dying = new Proxy(backend, {
                        get(target, name) {
                            const member = Reflect.get(target, name) as unknown;
                            if (typeof member !== 'function'
                                || !['readTogether', 'add', 'remove', 'write'].includes(String(name))) {
                                return member;
                            }
                            return async (...args: unknown[]) => {
                                const step = steps++;
                                if (step < at || (step === at && done)) {
                                    const result = await (member as (...a: unknown[]) => unknown)
                                        .apply(target, args);
                                    if (step < at) {
                                        return result;
                                    }
                                }
                                return new Promise(() => { });
                            };
                        },
                    });
                    const tab = await open(local, dying);
                    void copyBeforeRust(tab, key, { timeoutMs: 1_000_000 }).catch(() => { });
                    for (let i = 0; i < 12; i++) {
                        await new Promise(resolve => setImmediate(resolve));
                    }
                    const context = `${had} copies, closed ${done ? 'after' : 'before'} step ${at}`;
                    expect(pilotRows(backend, key)).withContext(context).toBe(rows);
                    const left = copiesIn(backend, key);
                    expect(left.every(c => c.copy)).withContext(context).toBeTrue();
                    if (had > 0) {
                        expect(left[0]).withContext(context).toEqual(before[0]);
                    }
                    // The latest there was, or a newer one.
                    expect(left.length).withContext(context).toBeGreaterThanOrEqual(before.length);
                    clock += 1000;
                    const next = await open(local, backend);
                    await copyBeforeRust(next, key);
                    const after = copiesIn(backend, key);
                    expect(after.length).withContext(context).toBe(had === 0 ? 1 : 2);
                    expect(textsOf(after[after.length - 1].copy!)).withContext(context).toEqual(texts);
                    if (steps <= at) {
                        expect(at).toBeGreaterThan(3);
                        break;
                    }
                }
            }
        }
    });

    describe('beside the store\'s own backups', () => {
        it('are neither pruned nor offered as set aside, and go with the pilot', async () => {
            const { local, backend, store, pilot, key } = await setUp();
            const wren = createPilot({ name: 'Wren', nickname: '', gender: 'male', strict: false }, store);
            play(store, wren.saveKey, 7);
            await copyBeforeRust(store, wren.saveKey);
            await copyBeforeRust(store, key);
            clock += 1000;
            play(store, key, 200);
            await copyBeforeRust(store, key);
            await store.flush();
            const copies = JSON.stringify(copiesIn(backend, key));
            for (let i = 0; i < MAX_BACKUPS_PER_KEY + 3; i++) {
                backend.rows.set(`${key}:backup:${1000 + i}${i % 2 ? ':contested' : ''}`,
                    { seq: 1000 + i, value: save(i) });
            }
            const next = await open(local, backend);
            const contested = next.contestedBackups(key);
            expect(contested.length).toBeGreaterThan(0);
            expect(contested.some(c => c.key.includes('rust'))).toBeFalse();
            await next.restoreBackup(contested[0].key);
            await next.flush();
            expect(JSON.stringify(copiesIn(backend, key))).toBe(copies);
            // (What a restore puts in the save is not Rust's.)
            expect(rustMarkFits(next.getItem(rustMarkKey(key)), pilotTexts(key, next))).toBeFalse();
            deletePilot(pilot.id, next);
            await next.flush();
            await new Promise(resolve => setTimeout(resolve, 10));
            expect([...backend.rows].filter(([k, row]) => (k === key || k.startsWith(`${key}:`)) && row.value !== null)).toEqual([]);
            expect(copiesIn(backend, wren.saveKey).length).toBe(1);
        });
    });

    describe('brought back', () => {
        it('are a new pilot, with everything as it was; the copy and the played one stay', async () => {
            const { local, backend, store, pilot, key } = await setUp();
            const active = getActivePilot(store)?.id;
            const texts = await copyBeforeRust(store, key, { pilot });
            play(markingStorage(store, key, texts), key, 200);
            await store.flush();
            const rows = pilotRows(backend, key), copies = JSON.stringify(copiesIn(backend, key));
            const [{ key: copyKey }] = rustCopies(store, key);
            const result = bringBackRustCopy(readRustCopy(await store.readSide(copyKey))!, store);
            await store.flush();
            if (!result.ok) {
                throw new Error(result.reason);
            }
            const back = result.pilot;
            expect(back.name).toMatch(/^Kestrel \(before Rust, \d{4}-\d\d-\d\d\)$/);
            expect(back.profile).toEqual(pilot.profile);
            expect(back.saveKey).not.toBe(key);
            expect(store.getItem(back.saveKey)).toBe(texts.save);
            expect(store.getItem(discoveryKeyFor(back.saveKey))).toBe(texts.discovery);
            const had = JSON.parse(texts.history!) as { checkpoints: unknown[] };
            expect(loadHistory(back.saveKey, store)!.checkpoints.length)
                .toBe(had.checkpoints.length + 1);
            // Opening it as the title does leaves it where the copy was.
            openPilot(back.id, { atLastDeparture: true }, store);
            expect(store.getItem(back.saveKey)).toBe(texts.save);
            expect(pilotRows(backend, key)).toBe(rows);
            expect(JSON.stringify(copiesIn(backend, key))).toBe(copies);
            expect(active).toBe(pilot.id);
            expect(listPilots(local).map(p => p.id)).toEqual([pilot.id, back.id]);
            // And it has no copy: it gets one of its own.
            expect(rustCopies(store, back.saveKey)).toEqual([]);
            await copyBeforeRust(store, back.saveKey, { pilot: back });
            expect(copiesIn(backend, back.saveKey).length).toBe(1);
            // Again: another one, not in its place.
            const again = bringBackRustCopy(readRustCopy(await store.readSide(copyKey))!, store);
            expect(again.ok && again.pilot.name).toBe(`${back.name} (2)`);
        });
    });
});

describe('the mark of the Rust engine', () => {
    beforeEach(() => {
        clock += 10_000;
    });

    it('is written right after each save, in the same transaction', async () => {
        const { backend, store, key } = await setUp();
        const rust = markingStorage(store, key, pilotTexts(key, store));
        backend.writeCalls = [];
        rust.setItem(key, save(300));
        await store.flush();
        expect(backend.writeCalls.map(call => call.map(w => w.key))).toEqual([[key, rustMarkKey(key)]]);
        expect(rustMarkFits(store.getItem(rustMarkKey(key)), pilotTexts(key, store))).toBeTrue();
        expect(rust.getItem(key)).toBe(save(300));
    });

    it('is no concern of other keys, nor of another pilot\'s', async () => {
        const { store, key } = await setUp();
        const rust = markingStorage(store, key, pilotTexts(key, store));
        rust.setItem('novajs:prefs:x', '1');
        rust.setItem(`${key}2`, save(1));
        expect(store.getItem(rustMarkKey(key))).toBeNull();
        expect(store.getItem('novajs:prefs:x')).toBe('1');
    });

    it('never fails a save, nor hides that one failed', () => {
        spyOn(console, 'warn');
        const held = new Map<string, string>();
        const storage = {
            getItem: (key: string) => held.get(key) ?? null,
            setItem: (key: string, value: string) => {
                if (key.endsWith(':rust-mark') || value === 'too much') {
                    throw new Error('full');
                }
                held.set(key, value);
            },
            removeItem: (key: string) => void held.delete(key),
        };
        const rust = markingStorage(storage, 'novajs:save', pilotTexts('novajs:save', storage));
        rust.setItem('novajs:save', 'a');
        expect(held.get('novajs:save')).toBe('a');
        expect(() => rust.setItem('novajs:save', 'too much')).toThrowError('full');
        rust.removeItem('novajs:save');
        expect(held.size).toBe(0);
    });

    it('goes along with a rewind if it fitted, and only then', async () => {
        const { store, key } = await setUp();
        play(store, key, 200);
        play(store, key, 300);
        expect(rewindPilotSave(key, 1, store)).toBeTrue();
        expect(store.getItem(rustMarkKey(key))).toBeNull();
        store.setItem(rustMarkKey(key), rustMark(pilotTexts(key, store)));
        expect(rewindPilotSave(key, 0, store)).toBeTrue();
        expect(store.getItem(key)).toBe(save(100));
        expect(rustMarkFits(store.getItem(rustMarkKey(key)), pilotTexts(key, store))).toBeTrue();
        play(store, key, 400);
        const stale = store.getItem(rustMarkKey(key));
        expect(rewindPilotSave(key, 0, store)).toBeTrue();
        expect(store.getItem(rustMarkKey(key))).toBe(stale);
        keepRustMark(key, { getItem() { throw new Error('no'); }, setItem() { }, removeItem() { } })();
    });

    it('tells texts apart that differ in one unit, wherever it is', () => {
        const text = save(100);
        const digests = new Set([textDigest(null), textDigest(''), textDigest(text)]);
        for (let i = 0; i < text.length; i++) {
            digests.add(textDigest(text.slice(0, i) + String.fromCharCode(text.charCodeAt(i) ^ 1)
                + text.slice(i + 1)));
        }
        expect(digests.size).toBe(text.length + 3);
    });
});
