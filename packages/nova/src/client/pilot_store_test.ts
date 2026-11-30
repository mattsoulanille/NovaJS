import 'jasmine';
import {
    encodeSave, SAVE_KEY, SaveData, saveDefaults, setActiveSaveKey,
} from '../nova_plugin/pilot/index.js';
import { discoveryKeyFor } from '../nova_plugin/player/index.js';
import { PilotProfile } from '../title/client_prefs.js';
import { historyKeyFor, loadHistory, recordCheckpoint } from '../title/pilot_history.js';
import {
    createPilot, exportPilot, forkPilot, importPilot, listPilots,
    PILOT_REGISTRY_KEY, PILOT_SAVE_KEY_PREFIX,
} from '../title/pilot_registry.js';
import {
    BackendContents, formatBytes, isPilotDataKey, JOURNAL_KEY_PREFIX,
    LocalStorageLike, PERSIST_RECORD_KEY, PERSIST_RETRY_MS, PilotStore,
    PilotStoreBackend, StorageFullError, storageFullReason, StoreWrite,
} from './pilot_store.js';
import { decodeValue, encodeValue } from './pilot_store_browser.js';

function quotaError(): Error {
    const e = new Error('The quota has been exceeded.');
    e.name = 'QuotaExceededError';
    return e;
}

/** localStorage in memory, with a localStorage-like character quota. */
class MemoryLocalStorage implements LocalStorageLike {
    readonly map = new Map<string, string>();
    constructor(public quotaChars = Infinity) { }
    get length() { return this.map.size; }
    key(index: number) { return [...this.map.keys()][index] ?? null; }
    getItem(key: string) { return this.map.get(key) ?? null; }
    used(): number {
        let total = 0;
        for (const [k, v] of this.map) {
            total += k.length + v.length;
        }
        return total;
    }
    setItem(key: string, value: string) {
        const without = this.used() - (this.map.has(key)
            ? key.length + this.map.get(key)!.length : 0);
        if (without + key.length + value.length > this.quotaChars) {
            throw quotaError();
        }
        this.map.set(key, value);
    }
    removeItem(key: string) { this.map.delete(key); }
}

/**
 * The IndexedDB backend in memory: the same sequence-guarded writes, plus
 * levers to fail writes, garble reads, and hold writes in flight (a tab
 * that dies before its transaction commits).
 */
class MemoryBackend implements PilotStoreBackend {
    readonly rows = new Map<string, { seq: number, value: string | null }>();
    /** Keys whose writes reject. */
    failKeys = new Set<string>();
    /** Every write rejects. */
    failAll = false;
    /** read() returns a damaged value for these keys. */
    garbleKeys = new Set<string>();
    /** While set, writes never settle (the tab is dying). */
    hold = false;
    writeCalls: StoreWrite[][] = [];

    async loadAll(): Promise<BackendContents> {
        return { records: new Map(this.rows), unreadable: [] };
    }
    write(writes: readonly StoreWrite[]): Promise<void> {
        this.writeCalls.push([...writes]);
        if (this.hold) {
            return new Promise(() => undefined);
        }
        if (this.failAll || writes.some(w => this.failKeys.has(w.key))) {
            return Promise.reject(quotaError());
        }
        for (const w of writes) {
            const existing = this.rows.get(w.key);
            if (!existing || existing.seq <= w.seq) {
                this.rows.set(w.key, { seq: w.seq, value: w.value });
            }
        }
        return Promise.resolve();
    }
    async read(key: string) {
        const row = this.rows.get(key);
        if (!row || row.value === null) {
            return undefined;
        }
        return {
            seq: row.seq,
            value: this.garbleKeys.has(key) ? `${row.value}#` : row.value,
        };
    }
    close() { }
    value(key: string) { return this.rows.get(key)?.value ?? null; }
}

/** A BroadcastChannel pair in memory. */
class MemoryChannelHub {
    private members: Array<{ onmessage: ((e: { data: unknown }) => void) | null }> = [];
    channel() {
        const member = {
            onmessage: null as ((e: { data: unknown }) => void) | null,
            postMessage: (data: unknown) => {
                for (const other of this.members) {
                    if (other !== member) {
                        other.onmessage?.({ data: structuredClone(data) });
                    }
                }
            },
        };
        this.members.push(member);
        return member;
    }
}

const quiet = { info() { }, warn() { }, error() { } };
let clock = 1_000_000;
const now = () => clock;
let tabs = 0;

function openStore(local: MemoryLocalStorage, backend: MemoryBackend,
    extra: Partial<Parameters<typeof PilotStore.open>[0]> = {}) {
    return PilotStore.open({
        local, backend, tabId: `tab${++tabs}`, now, log: quiet, ...extra,
    });
}

function save(credits: number): string {
    const data: SaveData = {
        ...saveDefaults(), ship: 'nova:128', outfits: [], system: 'nova:130',
        credits,
    };
    return encodeSave(data);
}

const PROFILE: PilotProfile = {
    name: 'Kestrel', nickname: 'K', gender: 'female', strict: false,
};

/** A localStorage holding a registry, prefs and two played pilots. */
function legacyLocalStorage(quotaChars = Infinity) {
    const local = new MemoryLocalStorage();
    const kestrel = createPilot(PROFILE, local);
    const wren = createPilot({ ...PROFILE, name: 'Wren' }, local);
    for (const [pilot, credits] of [[kestrel, 100], [wren, 7000]] as const) {
        local.setItem(pilot.saveKey, save(credits));
        recordCheckpoint(pilot.saveKey, JSON.parse(save(credits)),
            { label: 'Departed Earth' }, local);
        local.setItem(discoveryKeyFor(pilot.saveKey),
            JSON.stringify({ version: 1, entries: [['nova:130', 2]] }));
    }
    local.setItem('novajs:prefs:settings', '{"music":true}');
    local.quotaChars = quotaChars;
    return { local, kestrel, wren };
}

function pilotKeysIn(local: MemoryLocalStorage): string[] {
    return [...local.map.keys()].filter(isPilotDataKey).sort();
}

describe('the pilot store', () => {
    beforeEach(() => {
        clock += 10_000;
    });
    afterEach(() => setActiveSaveKey(SAVE_KEY));

    it('routes exactly the save-key family to IndexedDB', () => {
        expect(isPilotDataKey(SAVE_KEY)).toBeTrue();
        expect(isPilotDataKey(`${PILOT_SAVE_KEY_PREFIX}abc`)).toBeTrue();
        expect(isPilotDataKey(historyKeyFor(`${PILOT_SAVE_KEY_PREFIX}abc`)))
            .toBeTrue();
        expect(isPilotDataKey(discoveryKeyFor(SAVE_KEY))).toBeTrue();
        expect(isPilotDataKey(`${SAVE_KEY}:quarantine`)).toBeTrue();
        expect(isPilotDataKey(PILOT_REGISTRY_KEY)).toBeFalse();
        expect(isPilotDataKey('novajs:saved')).toBeFalse();
        expect(isPilotDataKey(`${JOURNAL_KEY_PREFIX}x`)).toBeFalse();
    });

    describe('migration', () => {
        it('moves two pilots out of localStorage, byte for byte, and '
            + 'leaves the registry and prefs behind', async () => {
                const { local } = legacyLocalStorage();
                const before = new Map(local.map);
                const backend = new MemoryBackend();
                const store = await openStore(local, backend);
                expect(pilotKeysIn(local)).toEqual([]);
                expect(local.getItem(PILOT_REGISTRY_KEY))
                    .toBe(before.get(PILOT_REGISTRY_KEY)!);
                expect(local.getItem('novajs:prefs:settings'))
                    .toBe('{"music":true}');
                const moved = [...before.keys()].filter(isPilotDataKey);
                expect(moved.length).toBe(6);
                for (const key of moved) {
                    expect(backend.value(key)).toBe(before.get(key)!);
                    expect(store.getItem(key)).toBe(before.get(key)!);
                }
                expect([...store.status().migrated].sort()).toEqual(moved.sort());
                expect(store.status().resident).toEqual([]);
            });

        it('exports every pilot exactly as before the move', async () => {
            const { local } = legacyLocalStorage();
            const pilots = listPilots(local);
            const exportsBefore = pilots.map(p => exportPilot(p.id, local));
            const store = await openStore(local, new MemoryBackend());
            expect(pilots.map(p => exportPilot(p.id, store)))
                .toEqual(exportsBefore);
        });

        it('works with a FULL localStorage, and frees it', async () => {
            const { local } = legacyLocalStorage();
            local.quotaChars = local.used();
            expect(() => local.setItem('novajs:x', 'y')).toThrow();
            const store = await openStore(local, new MemoryBackend());
            expect(pilotKeysIn(local)).toEqual([]);
            // Room again: a new pilot (registry in localStorage, save in
            // the store) now fits.
            const pilot = createPilot({ ...PROFILE, name: 'Osprey' }, store);
            store.setItem(pilot.saveKey, save(5));
            await store.flush();
            expect(listPilots(store).map(p => p.name))
                .toEqual(['Kestrel', 'Wren', 'Osprey']);
        });

        it('keeps a key whose copy FAILS in localStorage, reads and writes '
            + 'it there, and moves it at the next load', async () => {
                const { local, wren } = legacyLocalStorage();
                const backend = new MemoryBackend();
                backend.failKeys.add(wren.saveKey);
                const store = await openStore(local, backend);
                expect(pilotKeysIn(local)).toEqual([wren.saveKey]);
                expect(store.status().resident).toEqual([wren.saveKey]);
                expect(JSON.parse(store.getItem(wren.saveKey)!).data.credits)
                    .toBe(7000);
                store.setItem(wren.saveKey, save(7500));
                expect(JSON.parse(local.getItem(wren.saveKey)!).data.credits)
                    .toBe(7500);
                // Its history (a different key) did move.
                expect(local.getItem(historyKeyFor(wren.saveKey))).toBeNull();
                expect(loadHistory(wren.saveKey, store)).toBeDefined();

                backend.failKeys.clear();
                const reloaded = await openStore(local, backend);
                expect(pilotKeysIn(local)).toEqual([]);
                expect(JSON.parse(reloaded.getItem(wren.saveKey)!).data.credits)
                    .toBe(7500);
            });

        it('keeps a key whose read-back differs in localStorage', async () => {
            const { local, kestrel } = legacyLocalStorage();
            const original = local.getItem(kestrel.saveKey);
            const backend = new MemoryBackend();
            backend.garbleKeys.add(kestrel.saveKey);
            const store = await openStore(local, backend);
            expect(local.getItem(kestrel.saveKey)).toBe(original);
            expect(store.getItem(kestrel.saveKey)).toBe(original);
            expect(store.status().resident).toEqual([kestrel.saveKey]);
        });

        it('keeps a key that changed in localStorage during the copy',
            async () => {
                const { local, kestrel } = legacyLocalStorage();
                const backend = new MemoryBackend();
                const write = backend.write.bind(backend);
                backend.write = async writes => {
                    await write(writes);
                    if (writes[0].key === kestrel.saveKey) {
                        // The old build in another tab saves meanwhile.
                        local.setItem(kestrel.saveKey, save(123));
                    }
                };
                const store = await openStore(local, backend);
                expect(JSON.parse(store.getItem(kestrel.saveKey)!).data.credits)
                    .toBe(123);
                expect(local.getItem(kestrel.saveKey)).not.toBeNull();
                // The next load takes the newer localStorage copy.
                backend.write = write;
                const reloaded = await openStore(local, backend);
                expect(JSON.parse(reloaded.getItem(kestrel.saveKey)!).data.credits)
                    .toBe(123);
                expect(local.getItem(kestrel.saveKey)).toBeNull();
            });

        it('is idempotent across reloads', async () => {
            const { local } = legacyLocalStorage();
            const backend = new MemoryBackend();
            const first = await openStore(local, backend);
            const snapshot = new Map(backend.rows);
            const second = await openStore(local, backend);
            expect(second.status().migrated).toEqual([]);
            expect(backend.rows).toEqual(snapshot);
            for (const key of snapshot.keys()) {
                expect(second.getItem(key)).toBe(first.getItem(key));
            }
        });

        it('is safe with two tabs opening at once', async () => {
            const { local } = legacyLocalStorage();
            const before = new Map([...local.map].filter(([k]) => isPilotDataKey(k)));
            const backend = new MemoryBackend();
            // No lock at all (the worst case): both copy, both verify.
            const [a, b] = await Promise.all([openStore(local, backend),
                openStore(local, backend)]);
            expect(pilotKeysIn(local)).toEqual([]);
            for (const [key, value] of before) {
                expect(a.getItem(key)).toBe(value);
                expect(b.getItem(key)).toBe(value);
                expect(backend.value(key)).toBe(value);
            }
        });

        it('runs under the cross-tab lock when one is given', async () => {
            const { local } = legacyLocalStorage();
            let held = 0;
            let maxHeld = 0;
            let chain = Promise.resolve();
            const withLock = <T>(fn: (locked: boolean) => Promise<T>):
                Promise<T> => {
                const run = chain.then(async () => {
                    held++;
                    maxHeld = Math.max(maxHeld, held);
                    try {
                        return await fn(true);
                    } finally {
                        held--;
                    }
                });
                chain = run.then(() => undefined, () => undefined);
                return run;
            };
            const backend = new MemoryBackend();
            const [a, b] = await Promise.all([
                openStore(local, backend, { withLock }),
                openStore(local, backend, { withLock })]);
            expect(maxHeld).toBe(1);
            expect(a.status().migrated.length).toBe(6);
            expect(b.status().migrated.length).toBe(0);
        });
    });

    describe('writes', () => {
        it('are visible at once, coalesced, and committed by flush',
            async () => {
                const local = new MemoryLocalStorage();
                const backend = new MemoryBackend();
                const store = await openStore(local, backend);
                store.setItem(SAVE_KEY, 'a');
                store.setItem(SAVE_KEY, 'b');
                store.setItem(SAVE_KEY, 'c');
                expect(store.getItem(SAVE_KEY)).toBe('c');
                await store.flush();
                expect(backend.value(SAVE_KEY)).toBe('c');
                expect(backend.writeCalls.length).toBe(1);
                expect(local.getItem(SAVE_KEY)).toBeNull();
                expect(store.status().pending).toBe(0);
            });

        it('send everything else to localStorage', async () => {
            const local = new MemoryLocalStorage();
            const store = await openStore(local, new MemoryBackend());
            store.setItem(PILOT_REGISTRY_KEY, '{}');
            expect(local.getItem(PILOT_REGISTRY_KEY)).toBe('{}');
            store.removeItem(PILOT_REGISTRY_KEY);
            expect(local.getItem(PILOT_REGISTRY_KEY)).toBeNull();
        });

        it('delete, and stay deleted after a reload', async () => {
            const local = new MemoryLocalStorage();
            const backend = new MemoryBackend();
            const store = await openStore(local, backend);
            store.setItem(SAVE_KEY, 'x');
            await store.flush();
            store.removeItem(SAVE_KEY);
            expect(store.getItem(SAVE_KEY)).toBeNull();
            await store.flush();
            const reloaded = await openStore(local, backend);
            expect(reloaded.getItem(SAVE_KEY)).toBeNull();
        });

        it('never land an older value over a newer one', async () => {
            const backend = new MemoryBackend();
            await backend.write([{ key: SAVE_KEY, seq: 50, value: 'new' }]);
            await backend.write([{ key: SAVE_KEY, seq: 40, value: 'old' }]);
            expect(backend.value(SAVE_KEY)).toBe('new');
        });

        it('fall back to localStorage when IndexedDB refuses one',
            async () => {
                const local = new MemoryLocalStorage();
                const backend = new MemoryBackend();
                const store = await openStore(local, backend);
                backend.failKeys.add(SAVE_KEY);
                store.setItem(SAVE_KEY, save(42));
                store.setItem(discoveryKeyFor(SAVE_KEY), '{}');
                await store.flush();
                expect(local.getItem(SAVE_KEY)).toBe(save(42));
                // The other key of the batch still went to IndexedDB.
                expect(backend.value(discoveryKeyFor(SAVE_KEY))).toBe('{}');
                expect(store.status().resident).toEqual([SAVE_KEY]);
                // ...and its next write stays there; the next load moves it.
                store.setItem(SAVE_KEY, save(43));
                expect(local.getItem(SAVE_KEY)).toBe(save(43));
                backend.failKeys.clear();
                const reloaded = await openStore(local, backend);
                expect(reloaded.getItem(SAVE_KEY)).toBe(save(43));
                expect(local.getItem(SAVE_KEY)).toBeNull();
            });

        it('refuse, synchronously, a write the quota cannot take',
            async () => {
                const store = await openStore(new MemoryLocalStorage(),
                    new MemoryBackend(), {
                        storageManager: {
                            estimate: async () => ({ usage: 990, quota: 1000 }),
                        },
                    });
                await store.flush();
                await new Promise(resolve => setTimeout(resolve, 0));
                expect(() => store.setItem(SAVE_KEY, 'x'.repeat(50)))
                    .toThrowMatching(e => e instanceof StorageFullError
                        && e.store === 'indexedDB' && e.quota === 1000);
                expect(store.getItem(SAVE_KEY)).toBeNull();
                store.setItem(SAVE_KEY, 'x'.repeat(5));
                expect(store.getItem(SAVE_KEY)).toBe('xxxxx');
            });
    });

    describe('the unload journal', () => {
        it('keeps the last write when the tab dies before it commits',
            async () => {
                const local = new MemoryLocalStorage();
                const backend = new MemoryBackend();
                const store = await openStore(local, backend);
                store.setItem(SAVE_KEY, save(1));
                await store.flush();
                backend.hold = true; // Nothing commits from here on.
                store.onPageHiding();
                // The game's own pagehide save runs after the store's
                // listener, and lands in the journal too.
                store.setItem(SAVE_KEY, save(2));
                store.setItem(historyKeyFor(SAVE_KEY), '{"h":1}');
                const journals = [...local.map.keys()]
                    .filter(k => k.startsWith(JOURNAL_KEY_PREFIX));
                expect(journals.length).toBe(1);
                // The tab is gone; the next page load:
                backend.hold = false;
                const reloaded = await openStore(local, backend);
                expect(reloaded.getItem(SAVE_KEY)).toBe(save(2));
                expect(reloaded.getItem(historyKeyFor(SAVE_KEY))).toBe('{"h":1}');
                expect(backend.value(SAVE_KEY)).toBe(save(2));
                expect([...local.map.keys()]
                    .filter(k => k.startsWith(JOURNAL_KEY_PREFIX))).toEqual([]);
            });

        it('is removed once the queue drains, and never replays an '
            + 'older value', async () => {
                const local = new MemoryLocalStorage();
                const backend = new MemoryBackend();
                const store = await openStore(local, backend);
                store.onPageHiding();
                store.setItem(SAVE_KEY, save(1));
                await store.flush();
                expect([...local.map.keys()]
                    .filter(k => k.startsWith(JOURNAL_KEY_PREFIX))).toEqual([]);
                // A stale journal left by a long-dead tab:
                local.setItem(`${JOURNAL_KEY_PREFIX}dead`, JSON.stringify({
                    version: 1, entries: [{ key: SAVE_KEY, seq: 1, value: 'stale' }],
                }));
                const reloaded = await openStore(local, backend);
                expect(reloaded.getItem(SAVE_KEY)).toBe(save(1));
                expect(local.getItem(`${JOURNAL_KEY_PREFIX}dead`)).toBeNull();
            });
    });

    describe('two tabs', () => {
        it('see each other\'s committed writes', async () => {
            const local = new MemoryLocalStorage();
            const backend = new MemoryBackend();
            const hub = new MemoryChannelHub();
            const a = await openStore(local, backend, { channel: hub.channel() });
            const b = await openStore(local, backend, { channel: hub.channel() });
            a.setItem(SAVE_KEY, save(10));
            await a.flush();
            expect(b.getItem(SAVE_KEY)).toBe(save(10));
            clock += 5;
            b.setItem(SAVE_KEY, save(11));
            await b.flush();
            expect(a.getItem(SAVE_KEY)).toBe(save(11));
            expect(backend.value(SAVE_KEY)).toBe(save(11));
        });
    });

    describe('persistence', () => {
        function manager(answer: boolean, persisted = false) {
            return {
                persisted: jasmine.createSpy('persisted')
                    .and.resolveTo(persisted),
                persist: jasmine.createSpy('persist').and.resolveTo(answer),
            };
        }
        const settle = () => new Promise(resolve => setTimeout(resolve, 0));

        it('is asked for once, at the first pilot write, and recorded',
            async () => {
                const local = new MemoryLocalStorage();
                const storageManager = manager(true);
                const store = await openStore(local, new MemoryBackend(),
                    { storageManager });
                expect(storageManager.persist).not.toHaveBeenCalled();
                store.setItem(PILOT_REGISTRY_KEY, '{}');
                expect(storageManager.persist).not.toHaveBeenCalled();
                store.setItem(SAVE_KEY, 'a');
                store.setItem(SAVE_KEY, 'b');
                await settle();
                expect(storageManager.persist).toHaveBeenCalledTimes(1);
                expect(JSON.parse(local.getItem(PERSIST_RECORD_KEY)!))
                    .toEqual({ granted: true, at: clock });
                expect(store.status().persisted).toBeTrue();
            });

        it('does not ask again soon after a refusal', async () => {
            const local = new MemoryLocalStorage();
            local.setItem(PERSIST_RECORD_KEY,
                JSON.stringify({ granted: false, at: clock - 1000 }));
            const storageManager = manager(true);
            const store = await openStore(local, new MemoryBackend(),
                { storageManager });
            store.setItem(SAVE_KEY, 'a');
            await settle();
            expect(storageManager.persist).not.toHaveBeenCalled();

            local.setItem(PERSIST_RECORD_KEY, JSON.stringify(
                { granted: false, at: clock - PERSIST_RETRY_MS - 1 }));
            const later = await openStore(local, new MemoryBackend(),
                { storageManager });
            later.setItem(SAVE_KEY, 'a');
            await settle();
            expect(storageManager.persist).toHaveBeenCalledTimes(1);
        });

        it('is not asked for when already granted', async () => {
            const storageManager = manager(true, true);
            const store = await openStore(new MemoryLocalStorage(),
                new MemoryBackend(), { storageManager });
            store.setItem(SAVE_KEY, 'a');
            await settle();
            expect(storageManager.persist).not.toHaveBeenCalled();
        });
    });

    describe('with the pilot registry on top', () => {
        it('imports, forks and exports pilots byte for byte', async () => {
            const { local, kestrel } = legacyLocalStorage();
            const exported = exportPilot(kestrel.id, local)!;
            const store = await openStore(local, new MemoryBackend());
            expect(exportPilot(kestrel.id, store)).toBe(exported);
            const imported = importPilot(exported, store);
            expect(imported.ok).toBeTrue();
            const fork = forkPilot(kestrel.id, 'current', 'Kestrel Copy', store);
            expect(fork.ok).toBeTrue();
            await store.flush();
            // Their saves are in the store, not localStorage.
            expect(pilotKeysIn(local)).toEqual([]);
            const reloaded = await openStore(local, new MemoryBackend());
            expect(reloaded.getItem(kestrel.saveKey)).toBeNull(); // new DB
            const same = await openStore(local, (store as unknown as {
                backend: MemoryBackend }).backend);
            const reExported = exportPilot(
                imported.ok ? imported.pilot.id : '', same)!;
            expect(JSON.parse(reExported)).toEqual(
                { ...JSON.parse(exported), name: 'Kestrel (2)' });
        });

        it('says which storage is full, with the numbers', () => {
            expect(storageFullReason('copy', new StorageFullError('indexedDB',
                812 * 1024 * 1024, 820 * 1024 * 1024)))
                .toBe('There is not enough browser storage for the copy: '
                    + 'NovaJS is using 812 MB of the 820 MB this browser '
                    + 'allows it. Delete or export a pilot to make room, then '
                    + 'try again.');
            expect(storageFullReason('copy', quotaError(), undefined))
                .toContain('did not let NovaJS use IndexedDB, so pilots are '
                    + 'kept in localStorage, which is capped at about 5 MB');
            expect(storageFullReason('copy', new StorageFullError(
                'localStorage', 4 * 1024 * 1024, 2 * 1024 * 1024 * 1024),
            {} as PilotStore)).toContain('the browser\'s localStorage, which '
                + 'holds the pilot list and settings and is capped at about '
                + '5 MB, is full (the site is using 4.0 MB of 2.0 GB overall).');
            expect(formatBytes(1500)).toBe('1 KB');
        });

        it('refuses a fork cleanly when the registry cannot be written',
            async () => {
                const { local, kestrel } = legacyLocalStorage();
                const backend = new MemoryBackend();
                const store = await openStore(local, backend);
                local.quotaChars = local.used();
                const result = forkPilot(kestrel.id, 'current', 'Copy', store);
                expect(result.ok).toBeFalse();
                expect(!result.ok && result.reason)
                    .toContain('not enough browser storage for the copy');
                await store.flush();
                expect(listPilots(store).length).toBe(2);
                // No orphaned save of the would-be copy.
                const live = [...backend.rows].filter(([, r]) => r.value !== null)
                    .map(([k]) => k);
                expect(live.length).toBe(6);
            });
    });
});

describe('the pilot store codec', () => {
    it('round-trips a large save exactly, compressed', async () => {
        const text = JSON.stringify({
            history: Array.from({ length: 2000 }, (_, i) => ({ i, label: `Departed ${i} ✦` })),
        });
        const encoded = await encodeValue(text);
        expect(encoded.enc).toBe('gzip');
        expect(encoded.enc === 'gzip' && encoded.data.byteLength)
            .toBeLessThan(text.length / 4);
        expect(await decodeValue(encoded)).toBe(text);
    });

    it('stores small values and unpaired surrogates as they are',
        async () => {
            expect(await encodeValue('{"a":1}'))
                .toEqual({ enc: 'plain', data: '{"a":1}' });
            const odd = `${'x'.repeat(2000)}\uD800`;
            const encoded = await encodeValue(odd);
            expect(encoded.enc).toBe('plain');
            expect(await decodeValue(encoded)).toBe(odd);
        });

    it('decodes a delete marker as null and refuses an unknown one',
        async () => {
            expect(await decodeValue({ enc: 'deleted' })).toBeNull();
            await expectAsync(decodeValue({ enc: 'zstd', data: 'x' }))
                .toBeRejected();
        });
});
