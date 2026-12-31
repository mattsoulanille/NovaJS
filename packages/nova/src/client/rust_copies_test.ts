import 'jasmine';
import { encodeSave, saveDefaults } from '../nova_plugin/pilot/index.js';
import { storeForSure } from '../title/sure_storage.js';
import { discoveryKeyFor } from '../nova_plugin/player/index.js';
import {
    historyKeyFor, loadHistory, recordCheckpoint, rewindPilotSave,
} from '../title/pilot_history.js';
import {
    bringBackRustCopy, createPilot, deletePilot, getActivePilot, importPilot, listPilots, openPilot,
    PILOT_REGISTRY_KEY, PilotRecord,
} from '../title/pilot_registry.js';
import { MAX_BACKUPS_PER_KEY, PilotStore } from './pilot_store.js';
import { MemoryBackend, MemoryChannelHub, MemoryLocalStorage } from './pilot_store_memory.js';
import {
    copyBeforeRust, countRustCopies, firstRustCopyKey, MAX_LATER_COPIES, NoRustCopyError, readRustCopy,
    rustCopies, rustCopyLabel,
} from './rust_copies.js';
import {
    markingStorage, pilotTexts, PilotTexts, rustMark, rustMarkFits, rustMarkKey,
    textDigest, withRustMark,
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

describe('the copies from before sessions on the Rust engine', () => {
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

    it('are four at most: the first stays, and the last three that anybody else may have saved', async () => {
        const { backend, store, key } = await setUp();
        const first = await copyBeforeRust(store, key);
        const played = [];
        for (const credits of [200, 300, 400, 500, 600]) {
            clock += 1000;
            play(store, key, credits);
            const texts = await copyBeforeRust(store, key);
            expect(texts.save).toBe(save(credits));
            played.unshift(credits);
            const copies = copiesIn(backend, key);
            expect(textsOf(copies[0].copy!)).toEqual(first);
            expect(textsOf(copies.at(-1)!.copy!)).toEqual(texts);
            const offered = await rustCopies(store, key);
            expect(offered.map(c => c.copy!.save)).toEqual([100, ...played.slice(0, 3)].map(save));
            expect(offered.map(c => c.key).sort()).toEqual(copies.map(c => c.key));
            expect(countRustCopies(store, key)).toBe(copies.length);
            expect(offered.map(c => c.first)).toEqual(offered.map((_, i) => i === 0));
            expect(offered[1].at! - Date.now()).toBeLessThan(10);
        }
        expect(MAX_LATER_COPIES).toBe(3);
    });

    it('are not made of what a copy has as it is', async () => {
        const { backend, store, key } = await setUp();
        const first = await copyBeforeRust(store, key);
        const put = (texts: PilotTexts) => {
            store.setItem(key, texts.save!);
            store.setItem(historyKeyFor(key), texts.history!);
            store.setItem(discoveryKeyFor(key), texts.discovery!);
        };
        clock += 1000;
        play(store, key, 200);
        const second = await copyBeforeRust(store, key);
        play(markingStorage(store, key, second), key, 250);
        put(second);
        await copyBeforeRust(store, key);
        put(first);
        await copyBeforeRust(store, key);
        expect(copiesIn(backend, key).map(c => c.copy!.save)).toEqual([save(100), save(200)]);
    });

    describe('when Rust saves and its mark is lost', () => {
        /** First 100, then Rust; the standard engine's last is 200, of which Rust starts. */
        async function onRust() {
            const at = await setUp();
            const { store, key } = at;
            play(markingStorage(store, key, await copyBeforeRust(store, key)), key, 150);
            clock += 1000;
            play(store, key, 200);
            const rust = markingStorage(store, key, await copyBeforeRust(store, key));
            await store.flush();
            return { ...at, rust };
        }
        const saves = (backend: MemoryBackend, key: string) => copiesIn(backend, key).map(c => c.copy!.save);

        it('keep what the standard engine saved last, beside what may be Rust\'s, and say of each what is true of it', async () => {
            const { local, backend, store, key, rust } = await onRust();
            // Nothing takes the mark, and then the tab is closed.
            backend.failKeys.add(rustMarkKey(key));
            local.refuse.add(rustMarkKey(key));
            play(rust, key, 250);
            await store.flush();
            backend.failKeys.clear();
            local.refuse.clear();
            clock += 1000;
            const next = await open(local, backend);
            await copyBeforeRust(next, key);
            expect(saves(backend, key)).toEqual([save(100), save(200), save(250)]);
            const offered = await rustCopies(next, key);
            expect(offered.map(c => c.sure)).toEqual([true, false, false]);
            const labels = offered.map(rustCopyLabel);
            expect(labels[0]).toMatch(/^Bring back the first, .*\d.*: from before its first Rust session$/);
            for (const label of labels.slice(1)) {
                expect(label).toMatch(/^Bring back \d.*: from when a Rust session began$/);
            }
        });

        it('are not made at all while the page still has the mark', async () => {
            const { local, backend, store, key, rust } = await onRust();
            for (const nowhere of [false, true]) {
                backend.failKeys.add(rustMarkKey(key));
                if (nowhere) { local.refuse.add(rustMarkKey(key)); }
                play(rust, key, 250);
                await store.flush();
                backend.failKeys.clear();
                local.refuse.clear();
                await copyBeforeRust(store, key);
                expect(saves(backend, key)).toEqual([save(100), save(200)]);
            }
        });

        it('keep it too when a full disk takes the mark and not the save', async () => {
            const { local, backend, store, key, rust } = await onRust();
            play(rust, key, 250);
            await store.flush();
            backend.failKeys.add(key);
            local.refuse.add(key);
            rust.setItem(key, save(260));
            await store.flush();
            backend.failKeys.clear();
            local.refuse.clear();
            clock += 1000;
            const next = await open(local, backend);
            await copyBeforeRust(next, key);
            expect(saves(backend, key)).toEqual([save(100), save(200), save(250)]);
        });

        it('are not made for a tab that is closed right after a sure write, or a rewind', async () => {
            for (const what of ['sure', 'rewind']) {
                const { local, backend, store, key, rust } = await onRust();
                play(rust, key, 250);
                await store.flush();
                const write = backend.write.bind(backend);
                // Nothing that this tab does after its next write is heard of.
                backend.write = async (writes, sure) => {
                    await write(writes, sure);
                    backend.write = () => new Promise(() => { });
                };
                await (what === 'sure' ? rust.commit!(new Map([[key, save(260)]])) : rewindPilotSave(key, 0, store));
                backend.write = write;
                clock += 1000;
                const next = await open(local, backend);
                expect(next.getItem(key)).toBe(save(what === 'sure' ? 260 : 100));
                await copyBeforeRust(next, key);
                expect(saves(backend, key)).withContext(what).toEqual([save(100), save(200)]);
            }
        });

        it('are not made because two tabs with Rust each have a part in the mark', async () => {
            const { local, backend, store, key } = await setUp();
            const hub = new MemoryChannelHub();
            const a = await open(local, backend, hub), b = await open(local, backend, hub);
            void store;
            const [inA, inB] = [markingStorage(a, key, await copyBeforeRust(a, key)),
                markingStorage(b, key, await copyBeforeRust(b, key))];
            inA.setItem(key, save(250));
            await a.flush();
            inB.setItem(discoveryKeyFor(key), '{"b":1}');
            await b.flush();
            inA.setItem(key, save(260));
            await a.flush();
            const next = await open(local, backend);
            await copyBeforeRust(next, key);
            expect(saves(backend, key)).toEqual([save(100)]);
        });
    });

    it('that are surely from before Rust stay beside any number that may not be', async () => {
        const { local, backend, store, key } = await setUp();
        // Closed right after the first copy: no session, no mark.
        const write = backend.write.bind(backend);
        backend.write = async (writes, sure) => writes.some(w => w.key === rustMarkKey(key))
            ? Promise.reject(new Error('closed')) : write(writes, sure);
        await reason(copyBeforeRust(store, key));
        backend.write = write;
        const played = async (credits: number) => {
            clock += 1000;
            const tab = await open(local, backend);
            play(tab, key, credits);
            await copyBeforeRust(tab, key);
            return (await rustCopies(tab, key)).map(c => `${JSON.parse(c.copy!.save!).data.credits}${c.sure ? '!' : ''}`);
        };
        expect(await played(200)).toEqual(['100!', '200!']);
        expect(await played(300)).toEqual(['100!', '300', '200!']);
        expect(await played(400)).toEqual(['100!', '400', '300', '200!']);
        expect(await played(500)).toEqual(['100!', '500', '400', '200!']);
        expect(copiesIn(backend, key).length).toBe(4);
    });

    it('that are older than the newest that is surely from before Rust are removed, and never offered', async () => {
        const { local, backend, store, key } = await setUp();
        await copyBeforeRust(store, key);
        const template = copiesIn(backend, key)[0].copy!;
        const put = (credits: number, sure: boolean) => backend.rows.set(`${firstRustCopyKey(key)}:${clock += 1000}`,
            { seq: clock, value: JSON.stringify({ ...template, save: save(credits), ...(sure ? { sure } : {}) }) });
        put(200, false);
        put(300, true);
        put(400, true);
        put(500, false);
        const tab = await open(local, backend);
        const offered = async () => (await rustCopies(tab, key)).map(c => c.copy!.save);
        expect(await offered()).toEqual([100, 500, 400].map(save));
        clock += 1000;
        play(tab, key, 600);
        await copyBeforeRust(tab, key);
        expect(await offered()).toEqual([100, 600, 500, 400].map(save));
        expect(copiesIn(backend, key).map(c => c.copy!.save)).toEqual([100, 400, 500, 600].map(save));
    });

    it('are not surely from before Rust if only the page has a mark, not the database', async () => {
        const { backend, store, key } = await setUp();
        const rust = markingStorage(store, key, await copyBeforeRust(store, key));
        // The database has lost it, and refuses the next: that stays with the page.
        await store.flush();
        backend.rows.delete(rustMarkKey(key));
        backend.failKeys.add(rustMarkKey(key));
        play(rust, key, 150);
        await store.flush();
        expect(backend.rows.has(rustMarkKey(key))).toBeFalse();
        expect(store.getItem(rustMarkKey(key))).not.toBeNull();
        backend.failKeys.clear();
        clock += 1000;
        play(store, key, 200);
        await copyBeforeRust(store, key);
        const copies = copiesIn(backend, key);
        expect(copies.map(c => c.copy!.save)).toEqual([save(100), save(200)]);
        expect(copies[1].copy!.sure).toBeUndefined();
    });

    it('of an earlier build with a fraction in the name are counted, offered, and removed in their turn', async () => {
        const { local, backend, store, key } = await setUp();
        await copyBeforeRust(store, key);
        clock += 1000;
        play(store, key, 200);
        await copyBeforeRust(store, key);
        const { key: whole } = copiesIn(backend, key)[1];
        const old = `${whole}.375`;
        backend.rows.set(old, backend.rows.get(whole)!);
        backend.rows.delete(whole);
        const next = await open(local, backend);
        expect(countRustCopies(next, key)).toBe(2);
        expect((await rustCopies(next, key)).map(c => c.key)).toEqual([firstRustCopyKey(key), old]);
        clock -= 5000;
        for (const credits of [300, 400, 500]) {
            play(next, key, credits);
            await copyBeforeRust(next, key);
            expect(backend.rows.has(old)).toBe(credits < 500);
        }
        clock += 5000;
        const numbers = copiesIn(backend, key).slice(1).map(c => Number(c.key.split(':').at(-1)));
        expect(numbers.every(n => Number.isInteger(n) && n > Number(whole.split(':').at(-1)))).toBeTrue();
        expect((await rustCopies(next, key)).map(c => c.copy!.save)).toEqual([100, 500, 400, 300].map(save));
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

    it('get a whole number above one with a fraction that another tab has just made', async () => {
        const { backend, store, key } = await setUp();
        await copyBeforeRust(store, key);
        const ahead = clock + 1e6 + 0.375;
        backend.rows.set(`${firstRustCopyKey(key)}:${ahead}`, { seq: ahead, value: 'x' });
        play(store, key, 200);
        await copyBeforeRust(store, key);
        expect((await rustCopies(store, key))[1].key).toBe(`${firstRustCopyKey(key)}:${ahead + 0.625}`);
    });

    describe('when the clock has gone back', () => {
        it('are still numbered above every one there is, and none is taken for older', async () => {
            const local = new MemoryLocalStorage(), backend = new MemoryBackend(), hub = new MemoryChannelHub();
            const a = await open(local, backend, hub);
            const { saveKey: key } = createPilot({ name: 'K', nickname: '', gender: 'male', strict: false }, a);
            play(a, key, 100);
            await copyBeforeRust(a, key);
            clock += 1000;
            play(a, key, 200);
            await a.flush();
            const b = await open(local, backend, hub);
            clock += 60_000;
            // Closed right after its copy: no mark.
            const set = a.setItem.bind(a);
            a.setItem = (k, v) => {
                if (k === rustMarkKey(key)) { throw new Error('closed'); }
                set(k, v);
            };
            await copyBeforeRust(a, key);
            clock -= 120_000;
            try {
                play(b, key, 300);
                await copyBeforeRust(b, key);
                expect(copiesIn(backend, key).map(c => c.copy!.save)).toEqual([save(100), save(200), save(300)]);
                const next = await open(local, backend);
                expect((await rustCopies(next, key)).map(c => c.copy!.save)).toEqual([save(100), save(300), save(200)]);
                await copyBeforeRust(next, key);
                expect(copiesIn(backend, key).map(c => c.copy!.save)).toEqual([save(100), save(200), save(300)]);
            } finally {
                clock += 120_000;
            }
        });

        it('are numbered above the highest of several, in whatever order those are', async () => {
            // (The database gives keys as texts: ...:10000000 before ...:9999999.)
            for (const numbers of [[9_999_999, 10_000_000], [10_000_000, 9_999_999], [10_000_000, 10_000_001],
                [10_000_001, 10_000_000]]) {
                const { backend, store, key } = await setUp();
                await copyBeforeRust(store, key);
                const readUnder = backend.readUnder.bind(backend), add = backend.add.bind(backend);
                for (const n of numbers) {
                    backend.rows.set(`${firstRustCopyKey(key)}:${n}`, { seq: n, value: 'of another build' });
                }
                backend.readUnder = async prefix => new Map([...await readUnder(prefix)].reverse());
                backend.add = (prefix, name, value, signal) =>
                    add(prefix, there => name(numbers[0] < numbers[1] ? there : [...there].reverse()), value, signal);
                play(store, key, 200);
                await copyBeforeRust(store, key);
                const expected = `${firstRustCopyKey(key)}:${Math.max(...numbers) + 1}`;
                expect((await rustCopies(store, key))[1].key).withContext(`${numbers}`).toBe(expected);
            }
        });

        it('and a backup with a tab\'s fraction in its number is passed as well', async () => {
            const { local, backend, store, key } = await setUp();
            await store.flush();
            const ahead = clock + 1e9 + 0.5;
            backend.rows.set(`${key}:backup:${ahead}`, { seq: ahead, value: save(1) });
            const next = await open(local, backend);
            next.setItem(key, save(500));
            await next.flush();
            expect(backend.rows.get(key)!.seq).toBeGreaterThan(ahead);
        });

        it('are not stopped by a record whose number cannot be passed, which stays', async () => {
            for (const name of ['Infinity', '1e300', '9007199254740991', '9007199254740993', '-5', '1.', '01', 'x', '']) {
                const { local, backend, store, key } = await setUp();
                await copyBeforeRust(store, key);
                const bad = `${firstRustCopyKey(key)}:${name}`;
                backend.rows.set(bad, { seq: Number(name) || 1, value: 'x' });
                const next = await open(local, backend);
                expect(countRustCopies(next, key)).withContext(name).toBe(1);
                for (const credits of [200, 300]) {
                    clock += 1000;
                    play(next, key, credits);
                    await copyBeforeRust(next, key, { timeoutMs: 1000 });
                    const [, latest] = await rustCopies(next, key);
                    expect(latest.copy!.save).withContext(name).toBe(save(credits));
                    expect(Number.isSafeInteger(Number(latest.key.split(':').at(-1)))).toBeTrue();
                }
                expect(backend.rows.has(bad)).withContext(name).toBeTrue();
                expect(copiesIn(backend, key).length).withContext(name).toBe(4);
            }
        });

        it('say when they were made, whatever their number', async () => {
            const { backend, store, key } = await setUp();
            await copyBeforeRust(store, key);
            const ahead = Date.now() + 1e9;
            backend.rows.set(`${firstRustCopyKey(key)}:${ahead}`, { seq: ahead, value: 'of another build' });
            play(store, key, 200);
            await copyBeforeRust(store, key);
            const [, latest] = await rustCopies(store, key);
            expect(latest.key).toBe(`${firstRustCopyKey(key)}:${ahead + 1}`);
            expect(Math.abs(latest.at! - Date.now())).toBeLessThan(5000);
        });
    });

    it('of the pilot as it is now are not removed, though there are enough newer ones', async () => {
        const { backend, store, key } = await setUp();
        await copyBeforeRust(store, key);
        clock += 1000;
        play(store, key, 200);
        const texts = await copyBeforeRust(store, key);
        const now = copiesIn(backend, key)[1];
        // So many that it is not among those worth keeping for itself.
        for (let i = 1; i <= MAX_LATER_COPIES; i++) {
            const newer = JSON.stringify({ ...now.copy, save: save(i) });
            clock += 1000;
            backend.rows.set(`${firstRustCopyKey(key)}:${clock}`, { seq: clock, value: newer });
        }
        const next = await open(new MemoryLocalStorage(), backend);
        await copyBeforeRust(next, key);
        expect(copiesIn(backend, key).some(c => c.key === now.key && c.copy!.save === texts.save)).toBeTrue();
    });

    it('that cannot be read stay, and hide no whole one', async () => {
        for (const damaged of ['text of another build', undefined]) {
            const { backend, store, key } = await setUp();
            await copyBeforeRust(store, key);
            clock += 1000;
            play(store, key, 200);
            await copyBeforeRust(store, key);
            const whole = copiesIn(backend, key)[1].key;
            clock += 1000;
            const bad = `${firstRustCopyKey(key)}:${clock}`;
            backend.rows.set(bad, { seq: clock, value: damaged ?? 'x' });
            if (damaged === undefined) { backend.undecodable.add(bad); }
            const next = await open(new MemoryLocalStorage(), backend);
            expect((await rustCopies(next, key)).map(c => c.key)).toEqual([firstRustCopyKey(key), whole]);
            await copyBeforeRust(next, key);
            expect((await rustCopies(next, key)).map(c => c.key)).toEqual([firstRustCopyKey(key), whole]);
            clock += 1000;
            play(next, key, 300);
            await copyBeforeRust(next, key);
            expect(copiesIn(backend, key).map(c => c.key)).toContain(bad);
            expect((await rustCopies(next, key)).map(c => c.copy!.save)).toEqual([100, 300, 200].map(save));
            // With no other, it is offered: it can be saved as a file.
            await next.removeSide((await rustCopies(next, key)).slice(1).map(c => c.key));
            expect((await rustCopies(next, key))[1]).toEqual(jasmine.objectContaining(
                { key: bad, copy: undefined, text: damaged }));
            expect(countRustCopies(next, key)).toBe(2);
        }
    });

    it('are offered newest first, and no more than are kept if one could not be removed', async () => {
        const { backend, store, key } = await setUp();
        await copyBeforeRust(store, key);
        spyOn(backend, 'remove').and.rejectWith(new Error('no'));
        for (const credits of [200, 300, 400, 500]) {
            clock += 1000;
            play(store, key, credits);
            await copyBeforeRust(store, key);
        }
        expect(copiesIn(backend, key).length).toBe(5);
        expect((await rustCopies(store, key)).map(c => c.copy!.save)).toEqual([100, 500, 400, 300].map(save));
        expect(countRustCopies(store, key)).toBe(4);
    });

    it('are not made of a text that the database has and nobody can read', async () => {
        const { backend, store, key } = await setUp();
        // Another tab's, that has come since this page was loaded; it took
        // the one that this page had for none, as this page does.
        store.removeItem(discoveryKeyFor(key));
        await store.flush();
        backend.rows.set(discoveryKeyFor(key), { seq: clock + 5, value: 'x' });
        backend.undecodable.add(discoveryKeyFor(key));
        expect(await reason(copyBeforeRust(store, key, { settleMs: 60 }))).toContain('is not what the game has');
        expect(copiesIn(backend, key)).toEqual([]);
    });

    describe('of a pilot that another tab deletes meanwhile', () => {
        async function leftBehind(bare = false) {
            const local = new MemoryLocalStorage(), backend = new MemoryBackend(), hub = new MemoryChannelHub();
            if (bare) {
                // From before there was a list: its save is at the bare key.
                local.setItem('novajs:save', save(1));
            }
            const a = await open(local, backend, hub), b = await open(local, backend, hub);
            const make = (name: string) => createPilot({ name, nickname: '', gender: 'male', strict: false }, a);
            const [old] = listPilots(a);
            const stays = make('Stays'), gone = bare ? old : make('Gone');
            for (const { saveKey } of [stays, gone]) {
                play(a, saveKey, 100);
            }
            await a.flush();
            const texts = pilotTexts(gone.saveKey, b);
            deletePilot(gone.id, a);
            await a.flush();
            // What the copy leaves that was made at that moment.
            backend.rows.set(firstRustCopyKey(gone.saveKey), { seq: clock, value: JSON.stringify(
                { format: 'novajs-pilot-before-rust', version: 1, at: 1, build: '', pilot: null, ...texts }) });
            backend.rows.set(rustMarkKey(gone.saveKey), { seq: clock, value: rustMark(texts) });
            const start = async () => {
                const next = await open(local, backend);
                await copyBeforeRust(next, stays.saveKey);
                await new Promise(resolve => setTimeout(resolve, 5));
                await next.flush();
                return [...backend.rows].filter(([k, row]) => k.startsWith(gone.saveKey) && row.value !== null)
                    .map(([k]) => k.slice(gone.saveKey.length));
            };
            return { local, backend, stays, gone, start };
        }
        const both = [':backup:before-rust', ':rust-mark'];

        it('go at the next start, of any pilot', async () => {
            const { backend, stays, start } = await leftBehind();
            expect(await start()).toEqual([]);
            expect(copiesIn(backend, stays.saveKey).length).toBe(1);
        });

        it('stay at the bare save key, which a later pilot may get', async () => {
            const { local, backend, gone, start } = await leftBehind(true);
            expect(gone.saveKey).toBe('novajs:save');
            // (Also when no other pilot's key, which begins with it, is listed.)
            expect([...(await open(new MemoryLocalStorage(), backend)).leftOfDeleted().keys()]).toEqual([]);
            expect(local.getItem(PILOT_REGISTRY_KEY)).not.toContain('"novajs:save"');
            expect(backend.value('novajs:save')).toBeNull();
            await start();
            expect(backend.rows.has(firstRustCopyKey('novajs:save'))).toBeTrue();
            expect(backend.value(rustMarkKey('novajs:save'))).not.toBeNull();
        });

        it('stay if there is any sign of the pilot', async () => {
            // In any list, one that cannot be read too; a save; a text; a backup.
            const signs: Array<(all: Awaited<ReturnType<typeof leftBehind>>) => void> = [
                ({ local, gone }) => local.setItem('novajs:pilots:of-another-scenario', JSON.stringify([gone])),
                ({ local, gone }) => local.setItem('novajs:pilots:quarantine', `{"pilots":["${gone.saveKey}`),
                ({ backend, gone }) => backend.rows.set(gone.saveKey, { seq: clock + 9, value: save(5) }),
                ({ backend, gone }) => backend.rows.set(historyKeyFor(gone.saveKey), { seq: clock + 9, value: '{}' }),
                ({ backend, gone }) => backend.rows.set(`${gone.saveKey}:backup:5`, { seq: 5, value: save(5) }),
                // Never known to have been deleted.
                ({ backend, gone }) => backend.rows.delete(gone.saveKey),
            ];
            for (const [i, sign] of signs.entries()) {
                const all = await leftBehind();
                sign(all);
                expect(await all.start()).withContext(`sign ${i}`).toEqual(jasmine.arrayContaining(both));
            }
        });

        it('stay if the pilot has come back in the database since this page was loaded', async () => {
            const { local, backend, stays, gone } = await leftBehind();
            const next = await open(local, backend);
            backend.rows.set(gone.saveKey, { seq: clock + 9, value: save(5) });
            await copyBeforeRust(next, stays.saveKey);
            await new Promise(resolve => setTimeout(resolve, 5));
            expect(copiesIn(backend, gone.saveKey).length).toBe(1);
        });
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
                            || !['readTogether', 'readUnder', 'add', 'remove', 'write'].includes(String(name))) {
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
                expect(copiesIn(backend, key).length).withContext(`seed ${seed}`).toBe(withFirst ? 3 : 2);
            }
        });
    });

    describe('that cannot be made', () => {
        it('say that the storage is full, and leave the older ones', async () => {
            const { backend, store, key } = await setUp();
            const add = spyOn(backend, 'add').and.callThrough();
            const full = Object.assign(new Error('full'), { name: 'QuotaExceededError' });
            add.and.rejectWith(full);
            const said = await reason(copyBeforeRust(store, key));
            expect(said).toContain('the browser\'s storage quota for NovaJS is used up');
            expect(said).not.toContain('localStorage');
            // The browser refuses, and by its own account there is room.
            const roomy = await PilotStore.open({
                local: new MemoryLocalStorage(), backend, tabId: 'roomy', now: () => clock, log: quiet,
                storageManager: { estimate: async () => ({ usage: 30 * 1024 ** 2, quota: 1024 ** 3 }) },
            });
            const disk = await reason(copyBeforeRust(roomy, key));
            expect(disk).toContain('30 MB of the 1.0 GB');
            expect(disk).toContain('The disk may be full');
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
                expect(await reason(copyBeforeRust(store, key))).toContain('not enough browser storage');
                expect(JSON.stringify(copiesIn(backend, key))).toBe(before);
                expect(pilotRows(backend, key)).toBe(rows);
                add.and.callThrough();
                await copyBeforeRust(store, key);
                expect(copiesIn(backend, key).at(-1)!.copy!.save).toBe(save(credits));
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
            backend.add = async (...args: Parameters<MemoryBackend['add']>) => {
                const added = await add(...args);
                backend.garbleKeys.add(added!.key);
                return added;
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

        it('are not tried for ever when each is gone again', async () => {
            const { backend, store, key } = await setUp();
            await copyBeforeRust(store, key);
            clock += 1000;
            play(store, key, 200);
            const add = backend.add.bind(backend);
            let made = 0;
            backend.add = async (...args: Parameters<MemoryBackend['add']>) => {
                const added = await add(...args);
                backend.rows.delete(added!.key);
                made++;
                return added;
            };
            expect(await reason(copyBeforeRust(store, key))).toContain('gone again');
            expect(made).toBeLessThan(50);
        });

        it('leave no mark once the time is up', async () => {
            const { backend, store, key } = await setUp();
            await copyBeforeRust(store, key);
            const mark = store.getItem(rustMarkKey(key));
            for (const credits of [200, 300, 400, 500]) {
                clock += 1000;
                play(store, key, credits);
                await store.flush();
                if (credits < 500) {
                    await copyBeforeRust(store, key);
                }
            }
            const last = store.getItem(rustMarkKey(key));
            expect(last).not.toBe(mark);
            // The last thing before the mark is the removal of the older one.
            let go = () => { };
            const remove = backend.remove.bind(backend);
            backend.remove = async keys => {
                await new Promise<void>(resolve => { go = resolve; });
                return remove(keys);
            };
            expect(await reason(copyBeforeRust(store, key, { timeoutMs: 60 }))).toContain('in time');
            go();
            await new Promise(resolve => setTimeout(resolve, 20));
            expect(store.getItem(rustMarkKey(key))).toBe(last);
        });

        it('say so in a browser without the database', async () => {
            expect(await reason(copyBeforeRust(undefined, 'novajs:save'))).toContain('database');
        });

        it('for want of room for the mark leave the first session on the standard engine, and no later one', async () => {
            const { local, backend, store, key } = await setUp();
            for (const elsewhere of [false, true]) {
                // (In localStorage it would not be sure to be on disk.)
                backend.failKeys.add(rustMarkKey(key));
                if (!elsewhere) { local.refuse.add(rustMarkKey(key)); }
                expect(await reason(copyBeforeRust(store, key))).toContain('not enough browser storage');
                await store.flush();
                expect(backend.value(rustMarkKey(key))).toBeNull();
                expect(copiesIn(backend, key).length).toBe(1);
                local.refuse.clear();
            }
            backend.failKeys.clear();
            await copyBeforeRust(store, key);
            backend.failKeys.add(rustMarkKey(key));
            clock += 1000;
            play(store, key, 200);
            await copyBeforeRust(store, key);
            expect(copiesIn(backend, key).length).toBe(2);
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
                                || !['readTogether', 'readUnder', 'add', 'remove', 'write'].includes(String(name))) {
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
                    for (let i = 0; i < 16; i++) {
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
                    expect(after.length).withContext(context).toBe(1 + had);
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
        it('(one of main\'s, with a fraction in its name, is still listed as set aside)', async () => {
            const { local, backend, key } = await setUp();
            for (const name of ['1001.25', '1002.75:contested', '1000.5:contested']) {
                backend.rows.set(`${key}:backup:${name}`, { seq: parseFloat(name), value: save(7) });
            }
            const next = await open(local, backend);
            expect(next.contestedBackups(key)).toEqual([1002.75, 1000.5].map(at =>
                ({ key: `${key}:backup:${at}:contested`, at })));
            expect(await next.restoreBackup(`${key}:backup:1002.75:contested`)).toBeTrue();
            expect(next.getItem(key)).toBe(save(7));
        });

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
            const [{ key: copyKey }] = await rustCopies(store, key);
            const result = bringBackRustCopy(readRustCopy(await store.readSide(copyKey))!, store);
            await store.flush();
            if (!result.ok) {
                throw new Error(result.reason);
            }
            const back = result.pilot;
            expect(back.name).toMatch(/^Kestrel \(copy of \d{4}-\d\d-\d\d\)$/);
            expect(back.profile).toEqual(pilot.profile);
            expect(back.saveKey).not.toBe(key);
            expect(store.getItem(back.saveKey)).toBe(texts.save);
            expect(store.getItem(discoveryKeyFor(back.saveKey))).toBe(texts.discovery);
            const had = JSON.parse(texts.history!) as { checkpoints: unknown[] };
            expect(loadHistory(back.saveKey, store)!.checkpoints.length)
                .toBe(had.checkpoints.length + 1);
            expect(loadHistory(back.saveKey, store)!.checkpoints.at(-1)!.label)
                .toBe('Copied at: the start of a session on the Rust engine');
            // Opening it as the title does leaves it where the copy was.
            openPilot(back.id, { atLastDeparture: true }, store);
            expect(store.getItem(back.saveKey)).toBe(texts.save);
            expect(pilotRows(backend, key)).toBe(rows);
            expect(JSON.stringify(copiesIn(backend, key))).toBe(copies);
            expect(active).toBe(pilot.id);
            expect(listPilots(local).map(p => p.id)).toEqual([pilot.id, back.id]);
            // And it has no copy: it gets one of its own.
            expect(await rustCopies(store, back.saveKey)).toEqual([]);
            await copyBeforeRust(store, back.saveKey, { pilot: back });
            expect(copiesIn(backend, back.saveKey).length).toBe(1);
            // Again: another one, not in its place.
            const again = bringBackRustCopy(readRustCopy(await store.readSide(copyKey))!, store);
            expect(again.ok && again.pilot.name).toBe(`${back.name} (2)`);
        });

        it('are taken in from a file too, which is the copy as it is stored', async () => {
            const { store, pilot, key } = await setUp();
            await copyBeforeRust(store, key, { pilot });
            const [{ text, copy }] = await rustCopies(store, key);
            const result = importPilot(text!, store);
            expect(result.ok && store.getItem(result.pilot.saveKey)).toBe(copy!.save!);
            expect(result.ok && result.pilot.name).toMatch(/^Kestrel \(copy of \d/);
            // A save of a later build: neither way, and nothing is written.
            const pilots = listPilots(store).length;
            const later = { ...copy!, save: copy!.save!.replace(/"version":\d+/, '"version":9999') };
            expect(later.save).not.toBe(copy!.save!);
            for (const refused of [bringBackRustCopy(later, store), importPilot(JSON.stringify(later), store),
                importPilot(JSON.stringify({ ...copy, version: 2 }), store)]) {
                expect(refused.ok).toBeFalse();
            }
            expect(listPilots(store).length).toBe(pilots);
        });

        it('are refused from a file that has no game or no time, and go without what the game cannot read', async () => {
            const { store, pilot, key } = await setUp();
            await copyBeforeRust(store, key, { pilot });
            const [{ copy }] = await rustCopies(store, key);
            const pilots = listPilots(store).length;
            const none = { save: null, history: null, discovery: null };
            for (const [changed, words] of [
                [none, /has no game in it/],
                [{ ...none, history: '{"oops', discovery: '{{{' }, /Nothing in that copy could be read/],
                [{ at: 1e300 }, /this build cannot read/],
                [{ at: -1e300 }, /this build cannot read/],
            ] as const) {
                const refused = importPilot(JSON.stringify({ ...copy, ...changed }), store);
                expect(refused.ok ? 'taken' : refused.reason).toMatch(words);
            }
            expect(listPilots(store).length).toBe(pilots);
            for (const discovery of ['{{{', '5', '{"version":9999,"entries":[]}', '{"version":1,"entries":"x"}']) {
                const result = importPilot(JSON.stringify({ ...copy, discovery }), store);
                expect(result.ok && store.getItem(discoveryKeyFor(result.pilot.saveKey)))
                    .withContext(discovery).toBeNull();
                expect(result.ok && store.getItem(result.pilot.saveKey)).toBe(copy!.save!);
            }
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
        expect(await rewindPilotSave(key, 1, store)).toBeTrue();
        expect(store.getItem(rustMarkKey(key))).toBeNull();
        store.setItem(rustMarkKey(key), rustMark(pilotTexts(key, store)));
        expect(await rewindPilotSave(key, 0, store)).toBeTrue();
        expect(store.getItem(key)).toBe(save(100));
        expect(rustMarkFits(store.getItem(rustMarkKey(key)), pilotTexts(key, store))).toBeTrue();
        play(store, key, 400);
        const stale = store.getItem(rustMarkKey(key));
        expect(await rewindPilotSave(key, 0, store)).toBeTrue();
        expect(store.getItem(rustMarkKey(key))).toBe(stale);
        const entries = new Map([[key, 'x']]);
        expect(withRustMark(key, { getItem() { throw new Error('no'); } }, entries)).toBe(entries);
    });

    it('does not vouch for what another tab saved while a rewind was stored', async () => {
        const { store, key } = await setUp();
        play(store, key, 200);
        store.setItem(rustMarkKey(key), rustMark(pilotTexts(key, store)));
        const commit = store.commit.bind(store);
        spyOn(store, 'commit').and.callFake(async (entries, timeLimitMs) => {
            await commit(entries, timeLimitMs);
            // (The one text of the three that a rewind does not write.)
            store.setItem(discoveryKeyFor(key), '{}');
        });
        expect(await rewindPilotSave(key, 0, store)).toBeTrue();
        expect(store.getItem(key)).toBe(save(100));
        expect(rustMarkFits(store.getItem(rustMarkKey(key)), pilotTexts(key, store))).toBeFalse();
    });

    it('is on disk with a sure write or a rewind, in one transaction, or neither is', async () => {
        const { backend, store, key } = await setUp();
        const rust = markingStorage(store, key, pilotTexts(key, store));
        play(rust, key, 200);
        await store.flush();
        const fits = () => rustMarkFits(backend.value(rustMarkKey(key)),
            pilotTexts(key, { getItem: k => backend.value(k) }));
        const act = {
            sure: (limit?: number) => rust.commit!(new Map([[key, save(210)], ['novajs:save:other', 'x']]), limit)
                .then(() => true, () => false),
            rewind: (limit?: number) => rewindPilotSave(key, 0, store, clock, limit),
        };
        for (const what of ['sure', 'rewind'] as const) {
            backend.writeCalls = [];
            const before = JSON.stringify([...backend.rows]);
            // Refused: neither. (The rewind has nothing to say that it renewed the mark.)
            backend.failAll = true;
            expect(await act[what]()).withContext(what).toBeFalse();
            backend.failAll = false;
            await store.flush();
            expect(JSON.stringify([...backend.rows])).withContext(what).toBe(before);
            expect(store.getItem(rustMarkKey(key))).toBe(backend.value(rustMarkKey(key)));
            expect(backend.writeCalls.map(call => call.some(w => w.key === rustMarkKey(key))))
                .withContext(what).toEqual([true]);
            // Given up on, and it lands after all: both.
            const write = backend.write.bind(backend);
            let landed: Promise<void> | undefined;
            backend.write = (writes, sure) => landed = new Promise<void>(resolve => setTimeout(resolve, 30))
                .then(() => write(writes, sure && { ...sure, wanted: () => true }));
            expect(await act[what](5)).withContext(what).toBeFalse();
            await landed;
            backend.write = write;
            expect(JSON.stringify([...backend.rows])).withContext(what).not.toBe(before);
            expect(fits()).withContext(what).toBeTrue();
            // And as it should be.
            expect(await act[what]()).withContext(what).toBeTrue();
            expect(fits()).withContext(what).toBeTrue();
        }
    });

    it('hands on that a write is on disk or refused, and one with its old value', async () => {
        const { backend, store, key } = await setUp();
        const rust = markingStorage(store, key, pilotTexts(key, store));
        await storeForSure(rust, new Map([[key, save(200)]]));
        // Before any flush: it waited for the database.
        expect(backend.value(key)).toBe(save(200));
        await store.flush();
        expect(rustMarkFits(backend.value(rustMarkKey(key)), pilotTexts(key, store))).toBeTrue();
        const mark = store.getItem(rustMarkKey(key));
        backend.failAll = true;
        await expectAsync(storeForSure(rust, new Map([[key, save(300)]]))).toBeRejected();
        backend.failAll = false;
        expect(store.getItem(key)).toBe(save(200));
        expect(store.getItem(rustMarkKey(key))).toBe(mark);

        rust.replaceKeeping!(key, save(400), `${key}:aside`, save(200));
        await store.flush();
        expect([backend.value(key), backend.value(`${key}:aside`)]).toEqual([save(400), save(200)]);
        expect(rustMarkFits(backend.value(rustMarkKey(key)), pilotTexts(key, store))).toBeTrue();
    });

    it('asks a storage for no more than it can do', async () => {
        const held = new Map<string, string>();
        const plain = {
            getItem: (key: string) => held.get(key) ?? null,
            setItem: (key: string, value: string) => void held.set(key, value),
            removeItem: (key: string) => void held.delete(key),
        };
        const rust = markingStorage(plain, 'novajs:save', pilotTexts('novajs:save', plain));
        expect([rust.commit, rust.replaceKeeping]).toEqual([undefined, undefined]);
        await storeForSure(rust, new Map([['novajs:save', 'a']]));
        expect(rustMarkFits(held.get(rustMarkKey('novajs:save')), pilotTexts('novajs:save', plain))).toBeTrue();
    });

    it('tells long texts apart that differ in their last unit, or their middle', () => {
        const long = save(100).repeat(3000);
        const middle = long.length >> 1;
        expect(new Set([long, `${long.slice(0, -1)}#`,
            `${long.slice(0, middle)}#${long.slice(middle + 1)}`].map(textDigest)).size).toBe(3);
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
