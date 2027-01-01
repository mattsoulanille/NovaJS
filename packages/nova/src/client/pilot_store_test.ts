import 'jasmine';
import {
    encodeSave, SAVE_KEY, SaveData, saveDefaults, setActiveSaveKey,
} from '../nova_plugin/pilot/index.js';
import { discoveryKeyFor } from '../nova_plugin/player/index.js';
import { PilotProfile } from '../title/client_prefs.js';
import {
    historyKeyFor, historyQuarantineKeyFor, loadHistory, recordCheckpoint,
    rewindPilotSave,
} from '../title/pilot_history.js';
import {
    createPilot, deletePilot, exportPilot, forkPilot, importPilot, listPilots,
    PILOT_REGISTRY_KEY, PILOT_SAVE_KEY_PREFIX,
} from '../title/pilot_registry.js';
import {
    BackendContents, formatBytes, isPilotDataKey, JOURNAL_KEY_PREFIX,
    LocalStorageLike, PERSIST_RECORD_KEY, PERSIST_RETRY_MS, PilotStore,
    isSideKey, MAX_BACKUPS_PER_KEY, PilotStoreBackend, RESIDENT_MARKS_KEY,
    setCurrentPilotStore,
    StorageFullError,
    storageFullReason, StoreWrite, SureWrite, tabFraction,
} from './pilot_store.js';
import {
    decodeValue, encodeValue, fallBackWithoutStore, IndexedDbPilotBackend,
    isWellFormed,
    STORE_IN_USE_KEY,
} from './pilot_store_browser.js';
import { clientStorage, installClientStorage } from './client_storage.js';
import {
    LoadAnywayNotRecordedError, recordLoadAnyway,
} from '../title/pilot_quarantine.js';
import { PlayerPersistence } from './player_save.js';
import { pilotKeyKind, resolveConflict } from './pilot_store_conflict.js';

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
    /** Keys whose writes throw a quota error. */
    readonly refuse = new Set<string>();
    setItem(key: string, value: string) {
        if (this.refuse.has(key)) {
            throw quotaError();
        }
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
    /** Rows the codec cannot decode (raw bytes, in the real backend). */
    undecodable = new Set<string>();
    /** While set, writes never settle (the tab is dying). */
    hold = false;
    writeCalls: StoreWrite[][] = [];

    async loadAll(): Promise<BackendContents> {
        const unreadable: { key: string, movedTo: string }[] = [];
        for (const key of [...this.undecodable]) {
            if (key.includes(':undecodable:')) {
                continue; // Already set aside.
            }
            const movedTo = `${key}:undecodable:1`;
            this.rows.set(movedTo, this.rows.get(key)!);
            this.rows.delete(key);
            this.undecodable.delete(key);
            this.undecodable.add(movedTo);
            unreadable.push({ key, movedTo });
        }
        const records = new Map([...this.rows]
            .filter(([key]) => !isSideKey(key)));
        const side = new Map([...this.rows]
            .filter(([key]) => isSideKey(key))
            .map(([key, row]) => [key, row.seq] as [string, number]));
        this.sideLoads++;
        return { records, unreadable, side };
    }
    /** How many loads listed side records (they are never decoded). */
    sideLoads = 0;
    async remove(keys: readonly string[]) {
        if (this.failAll) {
            throw quotaError();
        }
        for (const key of keys) {
            this.rows.delete(key);
        }
    }
    write(writes: readonly StoreWrite[], sure?: SureWrite): Promise<void> {
        this.writeCalls.push([...writes]);
        if (sure && (!sure.wanted() || writes.some(
            w => (this.rows.get(w.key)?.seq ?? 0) > w.seq))) {
            return Promise.reject(new Error('superseded'));
        }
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

function save(credits: number, day?: number): string {
    const defaults = saveDefaults();
    const data: SaveData = {
        ...defaults, ship: 'nova:128', outfits: [], system: 'nova:130',
        credits,
        ...(day === undefined ? {} : { date: { ...defaults.date, day } }),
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
                // The next load cannot prove the old build's write is
                // further along (same in-game day): the stored copy stays
                // and the other is kept as a backup.
                backend.write = write;
                const reloaded = await openStore(local, backend);
                expect(JSON.parse(reloaded.getItem(kestrel.saveKey)!).data.credits)
                    .toBe(100);
                expect(local.getItem(kestrel.saveKey)).toBeNull();
                expect(backend.value(backupsOf(backend, kestrel.saveKey)[0]))
                    .toBe(save(123));
                // A same-day loser is contested: the player may want it.
                expect(reloaded.contestedBackups(kestrel.saveKey).length)
                    .toBe(1);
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

/** The keys of `backend` holding a backup of `key`. */
function backupsOf(backend: MemoryBackend, key: string): string[] {
    return [...backend.rows.keys()]
        .filter(k => k.startsWith(`${key}:backup:`)).sort();
}

/** A history with `n` checkpoints for the save at `key`, as stored. */
function historyText(key: string, n: number, firstCredits = 100): string {
    const scratch = new MemoryLocalStorage();
    for (let i = 0; i < n; i++) {
        recordCheckpoint(key, JSON.parse(save(firstCredits + i, 10 + i)),
            { label: `Departed ${i}` }, scratch);
    }
    return scratch.getItem(historyKeyFor(key))!;
}

describe('the pilot store, against a stale localStorage writer', () => {
    const KEY = `${PILOT_SAVE_KEY_PREFIX}a`;
    const HISTORY = historyKeyFor(KEY);
    beforeEach(() => {
        clock += 10_000;
    });

    /** A pilot moved to the store and then flown on (day 20, 6 checkpoints). */
    async function migratedAndPlayed() {
        const local = new MemoryLocalStorage();
        local.setItem(KEY, save(500, 15));
        local.setItem(HISTORY, historyText(KEY, 5));
        const backend = new MemoryBackend();
        const store = await openStore(local, backend);
        clock += 1000;
        store.setItem(KEY, save(900, 20));
        recordCheckpoint(KEY, JSON.parse(save(900, 20)), { label: 'Later' },
            store);
        await store.flush();
        return { local, backend, played: store.getItem(KEY)!,
            playedHistory: store.getItem(HISTORY)! };
    }

    it('keeps the real pilot over an old tab\'s stale save and its '
        + 'one-checkpoint history, and keeps those as backups', async () => {
            const { local, backend, played, playedHistory } =
                await migratedAndPlayed();
            // The old-build tab, still open: its periodic save from stale
            // memory, and a checkpoint over the (now empty) history.
            const staleSave = save(500, 15);
            const staleHistory = historyText(KEY, 1, 500);
            clock += 3_600_000;
            local.setItem(KEY, staleSave);
            local.setItem(HISTORY, staleHistory);
            const next = await openStore(local, backend);
            expect(next.getItem(KEY)).toBe(played);
            expect(next.getItem(HISTORY)).toBe(playedHistory);
            expect(pilotKeysIn(local)).toEqual([]);
            const [saveBackup] = backupsOf(backend, KEY);
            expect(backend.value(saveBackup)).toBe(staleSave);
            const [historyBackup] = backupsOf(backend, HISTORY);
            expect(backend.value(historyBackup)).toBe(staleHistory);
            // Listed, never loaded into memory.
            expect(next.getItem(saveBackup)).toBeNull();
            expect(await next.readSide(saveBackup)).toBe(staleSave);
            // A stale (older-day) save is not offered back.
            expect(next.contestedBackups(KEY)).toEqual([]);
        });

    it('keeps the real pilot over an old tab that started it from the '
        + 'defaults', async () => {
            const { local, backend, played } = await migratedAndPlayed();
            const fromDefaults = encodeSave({ ...saveDefaults(), ship: 'nova:128',
                outfits: [], system: 'nova:130' });
            local.setItem(KEY, fromDefaults);
            const next = await openStore(local, backend);
            expect(next.getItem(KEY)).toBe(played);
            expect(backend.value(backupsOf(backend, KEY)[0])).toBe(fromDefaults);
        });

    it('takes a localStorage copy that is provably further along, keeping '
        + 'the stored one as a backup', async () => {
            const { local, backend, played, playedHistory } =
                await migratedAndPlayed();
            const later = save(1200, 25);
            // The same history, one checkpoint further on.
            const scratch = new MemoryLocalStorage();
            scratch.setItem(HISTORY, playedHistory);
            recordCheckpoint(KEY, JSON.parse(later), { label: 'Even later' },
                scratch);
            const extended = scratch.getItem(HISTORY)!;
            local.setItem(KEY, later);
            local.setItem(HISTORY, extended);
            const next = await openStore(local, backend);
            expect(next.getItem(KEY)).toBe(later);
            expect(next.getItem(HISTORY)).toBe(extended);
            expect(backend.value(backupsOf(backend, KEY)[0])).toBe(played);
            expect(backend.value(backupsOf(backend, HISTORY)[0]))
                .toBe(playedHistory);
        });

    it('does not bring a deleted pilot back', async () => {
        const local = new MemoryLocalStorage();
        local.setItem(KEY, save(1, 15));
        const backend = new MemoryBackend();
        const store = await openStore(local, backend);
        store.removeItem(KEY);
        await store.flush();
        local.setItem(KEY, save(2, 30)); // The old tab still flies it.
        const next = await openStore(local, backend);
        expect(next.getItem(KEY)).toBeNull();
        expect(backend.value(backupsOf(backend, KEY)[0])).toBe(save(2, 30));
    });

    it('merges two discovery records', async () => {
        const key = discoveryKeyFor(KEY);
        const record = (entries: [string, number][]) =>
            JSON.stringify({ version: 1, entries });
        const local = new MemoryLocalStorage();
        local.setItem(key, record([['nova:130', 2], ['nova:131', 1]]));
        const backend = new MemoryBackend();
        await openStore(local, backend);
        local.setItem(key, record([['nova:131', 2], ['nova:200', 1]]));
        const next = await openStore(local, backend);
        expect(JSON.parse(next.getItem(key)!).entries).toEqual(
            [['nova:130', 2], ['nova:131', 2], ['nova:200', 1]]);
    });

    describe('when a new-build tab wrote localStorage itself', () => {
        it('takes its copy when it is newer than the database (a write '
            + 'fallback), whatever the content says', async () => {
                const local = new MemoryLocalStorage();
                const backend = new MemoryBackend();
                const store = await openStore(local, backend);
                store.setItem(KEY, save(1, 15));
                await store.flush();
                clock += 1000;
                backend.failKeys.add(KEY);
                store.setItem(KEY, save(2, 15)); // Same day: content can't tell.
                await store.flush();
                expect(store.status().resident).toEqual([KEY]);
                expect(JSON.parse(local.getItem(RESIDENT_MARKS_KEY)!)[KEY])
                    .toBeGreaterThan(backend.rows.get(KEY)!.seq);
                backend.failKeys.clear();
                const next = await openStore(local, backend);
                expect(next.getItem(KEY)).toBe(save(2, 15));
                // The stamp proves the stored copy older: no backup.
                expect(backupsOf(backend, KEY)).toEqual([]);
                expect(local.getItem(RESIDENT_MARKS_KEY)).toBeNull();
            });

        it('keeps a healthy tab\'s NEWER database copy over a fallen-back '
            + 'tab\'s older localStorage copy', async () => {
                const local = new MemoryLocalStorage();
                const backend = new MemoryBackend();
                const sick = await openStore(local, backend);
                const healthy = await openStore(local, backend);
                backend.failKeys.add(KEY);
                sick.setItem(KEY, save(1, 15));
                await sick.flush();
                backend.failKeys.clear();
                clock += 1000;
                healthy.setItem(KEY, save(2, 15));
                await healthy.flush();
                const next = await openStore(local, backend);
                expect(next.getItem(KEY)).toBe(save(2, 15));
                expect(backend.value(backupsOf(backend, KEY)[0]))
                    .toBe(save(1, 15));
            });
    });

    it('tells a tab whose key stayed in localStorage when another tab '
        + 'moves it', async () => {
            const local = new MemoryLocalStorage();
            const backend = new MemoryBackend();
            const hub = new MemoryChannelHub();
            local.setItem(HISTORY, historyText(KEY, 10));
            backend.failAll = true;
            const y = await openStore(local, backend, { channel: hub.channel() });
            backend.failAll = false;
            expect(y.status().resident).toEqual([HISTORY]);
            const eleven = historyText(KEY, 11);
            y.setItem(HISTORY, eleven);
            clock += 1000;
            const x = await openStore(local, backend, { channel: hub.channel() });
            expect(x.status().migrated).toEqual([HISTORY]);
            expect(local.getItem(HISTORY)).toBeNull();
            // Y reads the moved copy, and writes it to the database now.
            expect(y.getItem(HISTORY)).toBe(eleven);
            expect(y.status().resident).toEqual([]);
            expect(loadHistory(KEY, y)!.checkpoints.length).toBe(11);
            clock += 1000;
            const twelve = historyText(KEY, 12);
            y.setItem(HISTORY, twelve);
            await y.flush();
            expect(local.getItem(HISTORY)).toBeNull();
            expect(backend.value(HISTORY)).toBe(twelve);
        });

    it('moves an undecodable record aside instead of writing over it',
        async () => {
            const backend = new MemoryBackend();
            await backend.write([{ key: KEY, seq: 5, value: '<bytes>' }]);
            backend.undecodable.add(KEY);
            const errors: unknown[] = [];
            const store = await openStore(new MemoryLocalStorage(), backend, {
                log: { ...quiet, error: (...a: unknown[]) => errors.push(a) },
            });
            expect(errors.length).toBe(1);
            expect(store.getItem(KEY)).toBeNull();
            store.setItem(KEY, save(3));
            await store.flush();
            expect(backend.value(`${KEY}:undecodable:1`)).toBe('<bytes>');
            expect(backend.value(KEY)).toBe(save(3));
        });

    it('journals a delete IndexedDB refuses, and makes it at the next load',
        async () => {
            const local = new MemoryLocalStorage();
            const backend = new MemoryBackend();
            const store = await openStore(local, backend);
            store.setItem(KEY, save(1));
            await store.flush();
            backend.failKeys.add(KEY);
            store.removeItem(KEY);
            await store.flush();
            expect(store.getItem(KEY)).toBeNull();
            expect(backend.value(KEY)).toBe(save(1)); // Not deleted yet.
            expect(local.getItem(KEY)).toBeNull();
            backend.failKeys.clear();
            const next = await openStore(local, backend);
            expect(next.getItem(KEY)).toBeNull();
            expect(backend.value(KEY)).toBeNull();
            expect([...local.map.keys()]
                .filter(k => k.startsWith(JOURNAL_KEY_PREFIX))).toEqual([]);
        });
});

describe('the pilot store\'s in-use marker', () => {
    it('is set before the first key leaves localStorage', async () => {
        const local = new MemoryLocalStorage();
        local.setItem(SAVE_KEY, save(1));
        let markedWhenRemoved: string | null | undefined;
        const remove = local.removeItem.bind(local);
        local.removeItem = key => {
            markedWhenRemoved ??= local.getItem(STORE_IN_USE_KEY);
            remove(key);
        };
        await openStore(local, new MemoryBackend(),
            { inUseKey: STORE_IN_USE_KEY });
        expect(markedWhenRemoved).toBe('1');
    });

    it('is set right after the first key moves when localStorage is full',
        async () => {
            const local = new MemoryLocalStorage();
            local.setItem(SAVE_KEY, save(1));
            local.quotaChars = local.used();
            await openStore(local, new MemoryBackend(),
                { inUseKey: STORE_IN_USE_KEY });
            expect(local.getItem(STORE_IN_USE_KEY)).toBe('1');
        });

    it('lets an abandoned open stop before anything moves', async () => {
        const local = new MemoryLocalStorage();
        local.setItem(SAVE_KEY, save(1));
        await expectAsync(openStore(local, new MemoryBackend(), {
            inUseKey: STORE_IN_USE_KEY,
            beforeMigrate: () => { throw new Error('gave up'); },
        })).toBeRejected();
        expect(local.getItem(SAVE_KEY)).toBe(save(1));
        expect(local.getItem(STORE_IN_USE_KEY)).toBeNull();
    });

    describe('when the store cannot be used', () => {
        let original: PropertyDescriptor | undefined;
        let local: MemoryLocalStorage;
        beforeEach(() => {
            local = new MemoryLocalStorage();
            original = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
            Object.defineProperty(globalThis, 'localStorage',
                { value: local, configurable: true });
        });
        afterEach(() => {
            installClientStorage(undefined);
            if (original) {
                Object.defineProperty(globalThis, 'localStorage', original);
            } else {
                delete (globalThis as { localStorage?: unknown }).localStorage;
            }
        });
        const quietConsole = () => {
            spyOn(console, 'warn');
            spyOn(console, 'error');
        };

        it('stays on plain localStorage on a browser that never used it',
            () => {
                quietConsole();
                fallBackWithoutStore(local as unknown as Storage, 'test', null);
                clientStorage()!.setItem(SAVE_KEY, 'x');
                expect(local.getItem(SAVE_KEY)).toBe('x');
            });

        it('refuses pilot writes once pilots have moved', () => {
            quietConsole();
            local.setItem(STORE_IN_USE_KEY, '1');
            local.setItem(PILOT_REGISTRY_KEY, '{}');
            fallBackWithoutStore(local as unknown as Storage, 'test', null);
            const storage = clientStorage()!;
            expect(() => storage.setItem(SAVE_KEY, 'from defaults')).toThrow();
            expect(local.getItem(SAVE_KEY)).toBeNull();
            expect(storage.getItem(PILOT_REGISTRY_KEY)).toBe('{}');
        });
    });
});

describe('the pilot store conflict rule', () => {
    it('classifies keys by their suffix', () => {
        expect(pilotKeyKind(SAVE_KEY)).toBe('save');
        expect(pilotKeyKind(`${PILOT_SAVE_KEY_PREFIX}x`)).toBe('save');
        expect(pilotKeyKind(historyKeyFor(SAVE_KEY))).toBe('history');
        expect(pilotKeyKind(discoveryKeyFor(`${PILOT_SAVE_KEY_PREFIX}x`)))
            .toBe('discovery');
        expect(pilotKeyKind(`${SAVE_KEY}:quarantine`)).toBe('other');
        expect(pilotKeyKind(`${SAVE_KEY}:backup:5`)).toBe('other');
    });

    it('keeps the stored copy on a tie, or on anything unreadable', () => {
        expect(resolveConflict(SAVE_KEY, save(2, 15), save(1, 15)).winner)
            .toBe('stored');
        expect(resolveConflict(SAVE_KEY, 'SAVE-v1-stale', save(1, 15)).winner)
            .toBe('stored');
        expect(resolveConflict(`${SAVE_KEY}:quarantine`, 'a', 'b').winner)
            .toBe('stored');
    });
});

describe('the pilot store codec, at the edges', () => {
    it('keeps a leading byte-order mark', async () => {
        const text = `﻿${'x'.repeat(2000)}`;
        const encoded = await encodeValue(text);
        expect(encoded.enc).toBe('gzip');
        expect(await decodeValue(encoded)).toBe(text);
    });

    it('round-trips large non-ASCII text', async () => {
        const text = 'Pilot Ünïcødé 🚀 名前 '.repeat(20000);
        expect(await decodeValue(await encodeValue(text))).toBe(text);
    });

    it('tells well-formed text from unpaired surrogates', () => {
        expect(isWellFormed('a🚀b')).toBeTrue();
        expect(isWellFormed('a\uD800b')).toBeFalse();
        expect(isWellFormed('a\uDC00')).toBeFalse();
        expect(isWellFormed('\uD800')).toBeFalse();
        expect(isWellFormed('')).toBeTrue();
    });
});

describe('the pilot store\'s backups', () => {
    const KEY = `${PILOT_SAVE_KEY_PREFIX}b`;
    beforeEach(() => {
        clock += 10_000;
    });

    /** Has an old-build tab write a same-day save behind the store's back. */
    async function staleWriteAndLoad(local: MemoryLocalStorage,
        backend: MemoryBackend, credits: number) {
        clock += 1000;
        local.setItem(KEY, save(credits, 15));
        return openStore(local, backend);
    }

    it(`keeps at most ${MAX_BACKUPS_PER_KEY} per key, the newest`, async () => {
        const local = new MemoryLocalStorage();
        local.setItem(KEY, save(1, 15));
        const backend = new MemoryBackend();
        await openStore(local, backend);
        for (const credits of [2, 3, 4, 5]) {
            await staleWriteAndLoad(local, backend, credits);
        }
        const kept = backupsOf(backend, KEY);
        expect(kept.length).toBe(MAX_BACKUPS_PER_KEY);
        expect(kept.map(k => JSON.parse(backend.value(k)!).data.credits).sort())
            .toEqual([4, 5]);
    });

    it('are listed at load but never held in memory', async () => {
        const local = new MemoryLocalStorage();
        local.setItem(KEY, save(1, 15));
        const backend = new MemoryBackend();
        await openStore(local, backend);
        await staleWriteAndLoad(local, backend, 2);
        const reloaded = await openStore(local, backend);
        const [backup] = backupsOf(backend, KEY);
        expect(reloaded.status().backups).toBe(1);
        expect(reloaded.sideKeys()).toEqual([backup]);
        expect(reloaded.getItem(backup)).toBeNull();
        expect(await reloaded.readSide(backup)).toBe(save(2, 15));
    });

    it('offer a contested copy back, and restoring it can be undone',
        async () => {
            const local = new MemoryLocalStorage();
            local.setItem(KEY, save(1, 15));
            const backend = new MemoryBackend();
            await openStore(local, backend);
            const store = await staleWriteAndLoad(local, backend, 2);
            expect(store.getItem(KEY)).toBe(save(1, 15));
            const [offered] = store.contestedBackups(KEY);
            expect(offered.key).toMatch(/:backup:\d+:contested$/);
            expect(await store.restoreBackup(offered.key)).toBeTrue();
            expect(store.getItem(KEY)).toBe(save(2, 15));
            expect(backend.value(KEY)).toBe(save(2, 15));
            // The copy it replaced is offered back in turn.
            const [swapped] = store.contestedBackups(KEY);
            expect(await store.readSide(swapped.key)).toBe(save(1, 15));
            expect(store.contestedBackups(KEY).length).toBe(1);
            expect(await store.restoreBackup(swapped.key)).toBeTrue();
            expect(store.getItem(KEY)).toBe(save(1, 15));
            expect(await store.restoreBackup('nope:backup:1')).toBeFalse();
        });

    it('go with their pilot when it is deleted, and only theirs',
        async () => {
            const local = new MemoryLocalStorage();
            const backend = new MemoryBackend();
            let store = await openStore(local, backend);
            const legacy = createPilot(PROFILE, store);
            const other = createPilot({ ...PROFILE, name: 'Wren' }, store);
            for (const pilot of [legacy, other]) {
                store.setItem(pilot.saveKey, save(1, 15));
                recordCheckpoint(pilot.saveKey, JSON.parse(save(1, 15)),
                    { label: 'Departed' }, store);
            }
            await store.flush();
            // A backup and a set-aside record for each.
            for (const pilot of [legacy, other]) {
                clock += 1000;
                local.setItem(pilot.saveKey, save(9, 15));
            }
            await backend.write([{ key: `${other.saveKey}:undecodable:5`,
                seq: 5, value: 'raw' }]);
            store = await openStore(local, backend);
            expect(store.status().backups).toBe(3);
            deletePilot(other.id, store);
            await store.flush();
            await new Promise(resolve => setTimeout(resolve, 0));
            const live = [...backend.rows].filter(([, r]) => r.value !== null)
                .map(([k]) => k);
            expect(live.filter(k => k.startsWith(other.saveKey))).toEqual([]);
            expect(live.filter(k => k.startsWith(legacy.saveKey)).length)
                .toBe(3); // save, history, its backup
            expect(store.status().backups).toBe(1);
        });

    it('never touch another pilot when the LEGACY pilot is deleted',
        async () => {
            const local = new MemoryLocalStorage();
            local.setItem(SAVE_KEY, save(1, 15));
            local.setItem(`${PILOT_SAVE_KEY_PREFIX}x`, save(2, 15));
            const backend = new MemoryBackend();
            const store = await openStore(local, backend);
            await store.removeFamily(SAVE_KEY);
            expect(store.getItem(SAVE_KEY)).toBeNull();
            expect(store.getItem(`${PILOT_SAVE_KEY_PREFIX}x`)).toBe(save(2, 15));
            expect(backend.value(`${PILOT_SAVE_KEY_PREFIX}x`)).toBe(save(2, 15));
        });
});

describe('the pilot store, when nothing will take a write', () => {
    const KEY = `${PILOT_SAVE_KEY_PREFIX}c`;

    it('keeps the unload journal until the write lands', async () => {
        const local = new MemoryLocalStorage();
        const backend = new MemoryBackend();
        const store = await openStore(local, backend);
        const journalKeys = () => [...local.map.keys()]
            .filter(k => k.startsWith(JOURNAL_KEY_PREFIX));
        store.onPageHiding();
        backend.failKeys.add(KEY);
        local.refuse.add(KEY);
        store.setItem(KEY, save(7));
        await store.flush();
        expect(store.status().stranded).toBe(1);
        expect(journalKeys().length).toBe(1);
        expect(JSON.parse(local.getItem(journalKeys()[0])!).entries[0].value)
            .toBe(save(7));
        // The tab dies here: the next load replays it.
        backend.failKeys.clear();
        const next = await openStore(local, backend);
        expect(next.getItem(KEY)).toBe(save(7));
    });

    it('retries a stranded write after the next write that lands',
        async () => {
            const local = new MemoryLocalStorage();
            const backend = new MemoryBackend();
            const store = await openStore(local, backend);
            store.onPageHiding();
            backend.failKeys.add(KEY);
            local.refuse.add(KEY);
            store.setItem(KEY, save(7));
            await store.flush();
            backend.failKeys.clear();
            store.setItem(SAVE_KEY, save(1));
            await store.flush();
            expect(backend.value(KEY)).toBe(save(7));
            expect(store.status().stranded).toBe(0);
            expect([...local.map.keys()]
                .filter(k => k.startsWith(JOURNAL_KEY_PREFIX))).toEqual([]);
        });
});

describe('two tabs that write a key in the same millisecond', () => {
    const KEY = `${PILOT_SAVE_KEY_PREFIX}t`, HISTORY = historyKeyFor(KEY);
    const settled = () => new Promise(resolve => setTimeout(resolve, 5));

    async function tabsOf(ids: readonly string[], ms = 4_000_000) {
        const local = new MemoryLocalStorage(), backend = new MemoryBackend();
        const hub = new MemoryChannelHub();
        const open = (tabId: string) => PilotStore.open({ local, backend, tabId,
            now: () => ms, log: quiet, channel: hub.channel() });
        return { local, backend, open,
            stores: await Promise.all(ids.map(open)) };
    }

    for (const ids of [['A', 'B'], ['B', 'A']]) {
        for (const first of [0, 1]) {
            it(`agree with the database on one of them (${ids}, ${first} `
                + 'commits first)', async () => {
                    const { local, backend, open, stores } = await tabsOf(ids);
                    // Twice: in step with each other they tie again.
                    for (let round = 0; round < 2; round++) {
                        for (const [i, store] of stores.entries()) {
                            store.setItem(KEY, `save ${round} of ${ids[i]}`);
                            store.setItem(HISTORY,
                                `history ${round} of ${ids[i]}`);
                        }
                        await stores[first].flush();
                        await stores[1 - first].flush();
                        await settled();
                        const [save, history] =
                            [KEY, HISTORY].map(key => backend.value(key));
                        expect(save).toMatch(`save ${round} of `);
                        // Not the save of one and the history of the other.
                        expect(history)
                            .toBe(save!.replace('save', 'history'));
                        for (const store of [...stores, await open('C')]) {
                            expect([store.getItem(KEY), store.getItem(HISTORY)])
                                .toEqual([save!, history!]);
                        }
                    }
                    expect(local.length).toBe(0);
                });
        }
    }

    it('are ordered the same way by the unload journal', async () => {
        const values: (string | null)[] = [];
        for (const closing of ['A', 'B']) {
            const { backend, open, stores } = await tabsOf(['A', 'B']);
            const [closes, stays] = closing === 'A' ? stores
                : [stores[1], stores[0]];
            backend.hold = true;
            closes.setItem(KEY, `of ${closing}`);
            closes.onPageHiding(); // Its write dies with the page.
            await settled();
            backend.hold = false;
            stays.setItem(KEY, closing === 'A' ? 'of B' : 'of A');
            await stays.flush();
            const next = await open('next');
            expect(next.getItem(KEY)).toBe(backend.value(KEY)!);
            values.push(next.getItem(KEY));
        }
        expect(values[0]).toBe(values[1]);
    });

    it('stay in order with whole numbers, as an earlier build writes them, '
        + 'and with a clock that went back', async () => {
            const { backend, open, stores: [store] } = await tabsOf(['A'], 50);
            await backend.write([{ key: KEY, seq: 900, value: 'stored' }]);
            const next = await open('next');
            next.setItem(KEY, 'newer');
            await next.flush();
            const { seq } = backend.rows.get(KEY)!;
            expect(Math.floor(seq)).toBe(901);
            expect(seq).toBeGreaterThan(901);
            // The earlier build's next number: the last one it saw plus 1.
            await backend.write([{ key: KEY, seq: seq + 1, value: 'its' }]);
            expect(backend.value(KEY)).toBe('its');
            store.setItem(KEY, 'one that never heard of it');
            await store.flush();
            expect(backend.value(KEY)).toBe('its');
            // And ours after that.
            const last = await open('last');
            last.setItem(KEY, 'ours');
            await last.flush();
            expect(backend.value(KEY)).toBe('ours');
        });

    it('have a fraction of their own that is exact in the number', () => {
        const fractions = new Set<number>();
        for (let i = 0; i < 5000; i++) {
            const fraction = tabFraction(`tab ${i}`);
            fractions.add(fraction);
            expect(fraction > 0 && fraction < 1).toBeTrue();
            const at = Date.UTC(2100, 0, 1);
            expect(at + fraction - at).toBe(fraction);
        }
        expect(fractions.size).toBeGreaterThan(1500);
    });
});

describe('a Load Anyway through the pilot store (issue #511)', () => {
    const KEY = `${PILOT_SAVE_KEY_PREFIX}d`, HISTORY = historyKeyFor(KEY);
    const MISSING = [{ kind: 'escortOutfit', id: 'gone:300' }] as const;
    const data = (): SaveData => ({
        ...saveDefaults(), ship: 'nova:128', outfits: [], system: 'nova:130',
    });
    afterEach(() => {
        setCurrentPilotStore(undefined);
        installClientStorage(undefined);
    });

    async function open() {
        const local = new MemoryLocalStorage();
        const backend = new MemoryBackend();
        const store = await openStore(local, backend);
        setCurrentPilotStore(store);
        installClientStorage(store);
        return { local, backend, store };
    }
    const labels = (store: PilotStore) =>
        loadHistory(KEY, store)?.checkpoints.map(c => c.label);

    it('counts only what IndexedDB committed: not what would fall back to '
        + 'localStorage, which may never reach the disk', async () => {
            const { local, backend, store } = await open();
            backend.failKeys.add(HISTORY);
            await expectAsync(recordLoadAnyway(KEY, data(), MISSING))
                .toBeRejectedWithError(LoadAnywayNotRecordedError);
            // And nothing changed, in memory either.
            expect(store.getItem(HISTORY)).toBeNull();
            expect(local.getItem(HISTORY)).toBeNull();
            backend.failKeys.clear();
            await recordLoadAnyway(KEY, data(), MISSING);
            expect(backend.value(HISTORY)).toBe(store.getItem(HISTORY));
            expect(labels(store)).toEqual(['Loaded anyway without "gone"']);
        });

    it('moves a history that had fallen back to localStorage into '
        + 'IndexedDB with the entry', async () => {
            const { local, backend, store } = await open();
            backend.failKeys.add(HISTORY);
            recordCheckpoint(KEY, JSON.parse(save(1)), { label: 'Departed' },
                store);
            await store.flush();
            expect(store.status().resident).toEqual([HISTORY]);
            backend.failKeys.clear();
            await recordLoadAnyway(KEY, data(), MISSING);
            expect(store.status().resident).toEqual([]);
            expect(local.getItem(HISTORY)).toBeNull();
            const next = await openStore(local, backend);
            expect(labels(next))
                .toEqual(['Departed', 'Loaded anyway without "gone"']);
        });

    it('refuses when the database gives back something else', async () => {
        const { backend, store } = await open();
        backend.garbleKeys.add(HISTORY);
        await expectAsync(recordLoadAnyway(KEY, data(), MISSING))
            .toBeRejectedWithError(LoadAnywayNotRecordedError);
        expect(store.getItem(HISTORY)).toBeNull();
    });

    it('refuses after its time limit when the store never answers, and the '
        + 'entry landing late replaces nothing newer', async () => {
            const { backend, store } = await open();
            const write = backend.write.bind(backend);
            const held: Array<() => void> = [];
            backend.write = writes => new Promise((resolve, reject) =>
                held.push(() => write(writes).then(resolve, reject)));
            await expectAsync(recordLoadAnyway(KEY, data(), MISSING,
                undefined, 0, 5)).toBeRejectedWithError(
                    LoadAnywayNotRecordedError);
            expect(held.length).toBe(1);
            // The player goes on; a newer history lands before the late one.
            backend.write = write;
            recordCheckpoint(KEY, JSON.parse(save(3)), { label: 'Newer' },
                store);
            await store.flush();
            held[0]();
            await new Promise(resolve => setTimeout(resolve, 5));
            expect(labels(store)).toEqual(['Newer']);
            expect(backend.value(HISTORY)).toBe(store.getItem(HISTORY));
        });

    it('keeps a newer history that is still waiting to be written when the '
        + 'late entry lands first', async () => {
            const { backend, store } = await open();
            const write = backend.write.bind(backend);
            const held: Array<() => void> = [];
            backend.write = writes => new Promise((resolve, reject) =>
                held.push(() => write(writes).then(resolve, reject)));
            await expectAsync(recordLoadAnyway(KEY, data(), MISSING,
                undefined, 0, 5)).toBeRejected();
            recordCheckpoint(KEY, JSON.parse(save(3)), { label: 'Newer' },
                store);
            for (let i = 0; i < 2; i++) {
                await new Promise(resolve => setTimeout(resolve, 5));
                held[i]();
                await new Promise(resolve => setTimeout(resolve, 5));
                expect(labels(store)).toEqual(['Newer']);
            }
            expect(backend.value(HISTORY)).toBe(store.getItem(HISTORY));
        });

    it('has every earlier write on disk before the entry counts',
        async () => {
            const { backend, store } = await open();
            const write = backend.write.bind(backend);
            // The database is slow with the earlier write only.
            backend.write = async writes => {
                if (writes.some(w => w.key === KEY)) {
                    await new Promise(resolve => setTimeout(resolve, 5));
                }
                await write(writes);
            };
            store.setItem(KEY, save(9));
            await store.commit(new Map([[HISTORY, 'entry']]));
            expect(backend.value(KEY)).toBe(save(9));
            expect(backend.value(HISTORY)).toBe('entry');
        });

    it('keeps what was written to localStorage while the entry was on its '
        + 'way', async () => {
            const { local, backend, store } = await open();
            backend.failKeys.add(HISTORY);
            store.setItem(HISTORY, 'fallen back');
            await store.flush();
            backend.failKeys.clear();
            const write = backend.write.bind(backend);
            let release = () => { /* set below */ };
            backend.write = writes => new Promise((resolve, reject) => {
                release = () => void write(writes).then(resolve, reject);
            });
            const entry = store.commit(new Map([[HISTORY, 'entry']]));
            await new Promise(resolve => setTimeout(resolve, 1));
            store.setItem(HISTORY, 'newer');
            release();
            await entry;
            expect(store.getItem(HISTORY)).toBe('newer');
            expect(local.getItem(HISTORY)).toBe('newer');
        });

    it('finds an entry that landed late there at the next try', async () => {
        const { backend, store } = await open();
        const write = backend.write.bind(backend);
        let release = () => { /* set below */ };
        backend.write = writes => new Promise((resolve, reject) => {
            release = () => void write(writes).then(resolve, reject);
        });
        await expectAsync(recordLoadAnyway(KEY, data(), MISSING, undefined, 0,
            5)).toBeRejected();
        backend.write = write;
        release();
        await new Promise(resolve => setTimeout(resolve, 5));
        await recordLoadAnyway(KEY, data(), MISSING);
        expect(labels(store)).toEqual(['Loaded anyway without "gone"']);
    });
});

describe('the pilot history on a full disk (issue #515)', () => {
    const KEY = `${PILOT_SAVE_KEY_PREFIX}h`, HISTORY = historyKeyFor(KEY);
    const ASIDE = historyQuarantineKeyFor(KEY);
    const DAMAGED = '{not json';
    afterEach(() => {
        setCurrentPilotStore(undefined);
        installClientStorage(undefined);
    });
    async function open(local = new MemoryLocalStorage(),
        backend = new MemoryBackend()) {
        const store = await openStore(local, backend);
        setCurrentPilotStore(store);
        installClientStorage(store);
        return { local, backend, store };
    }
    const checkpoint = (store: PilotStore, n: number) => recordCheckpoint(KEY,
        JSON.parse(save(n)), { label: `Departed ${n}`, kind: 'depart' }, store);
    const labels = (store: PilotStore) =>
        loadHistory(KEY, store)?.checkpoints.map(c => c.label);

    async function flown() {
        const opened = await open();
        checkpoint(opened.store, 1);
        checkpoint(opened.store, 2);
        opened.store.setItem(KEY, save(9));
        await opened.store.flush();
        return opened;
    }

    for (const key of [HISTORY, KEY]) {
        it(`rewinds nothing when '${key}' cannot be written`, async () => {
            const { local, backend, store } = await flown();
            const before = [backend.value(KEY), backend.value(HISTORY)];
            backend.failKeys.add(key);
            expect(await rewindPilotSave(KEY, 0)).toBeFalse();
            await store.flush();
            expect([backend.value(KEY), backend.value(HISTORY)])
                .toEqual(before);
            expect([store.getItem(KEY), store.getItem(HISTORY)])
                .toEqual(before);
            expect(local.getItem(KEY)).toBeNull();
            backend.failKeys.clear();
            expect(await rewindPilotSave(KEY, 0)).toBeTrue();
            expect(backend.value(KEY)).toBe(save(1));
            expect(labels(await openStore(local, backend))).toEqual(
                ['Departed 1', 'Before rewind', 'Rewound to: Departed 1']);
        });
    }

    it('says no after its time limit when the store never answers',
        async () => {
            const { backend, store } = await flown();
            backend.hold = true;
            expect(await rewindPilotSave(KEY, 0, undefined, 0, 5)).toBeFalse();
            expect(store.getItem(KEY)).toBe(save(9));
        });

    it('never writes the save before the history that holds what it replaces',
        async () => {
            const { backend } = await flown();
            backend.writeCalls = [];
            expect(await rewindPilotSave(KEY, 0)).toBeTrue();
            expect(backend.writeCalls.map(call => call.map(w => w.key)))
                .toEqual([[HISTORY, KEY]]);
        });

    /** A store whose pilot has a damaged history, kept in `where`. */
    async function damaged(where: 'database' | 'localStorage') {
        const opened = await open();
        const { backend, store } = opened;
        if (where === 'localStorage') {
            backend.failKeys.add(HISTORY);
        }
        store.setItem(HISTORY, DAMAGED);
        await store.flush();
        expect(store.status().resident)
            .toEqual(where === 'localStorage' ? [HISTORY] : []);
        backend.failKeys.clear();
        return opened;
    }

    for (const where of ['database', 'localStorage'] as const) {
        const kept = (local: MemoryLocalStorage, backend: MemoryBackend) =>
            where === 'database' ? backend.value(HISTORY)
                : local.getItem(HISTORY);

        it(`keeps a damaged history in the ${where} by reading it, and until `
            + 'its copy is written', async () => {
                const { local, backend, store } = await damaged(where);
                backend.failKeys.add(ASIDE);
                expect(labels(store)).toBeUndefined();
                await store.flush();
                expect(kept(local, backend)).toBe(DAMAGED);
                for (const n of [1, 2]) {
                    checkpoint(store, n);
                    await store.flush();
                    expect(kept(local, backend)).toBe(DAMAGED);
                }
                expect(labels(store)).toEqual(['Departed 1', 'Departed 2']);
                // Nor does the copy stand in localStorage only.
                expect(local.getItem(ASIDE)).toBeNull();
                // A page opened now finds it, and is none the worse.
                const now = new MemoryLocalStorage();
                for (const [k, v] of local.map) { now.map.set(k, v); }
                const rows = new MemoryBackend();
                for (const [k, v] of backend.rows) { rows.rows.set(k, v); }
                expect((await openStore(now, rows)).getItem(HISTORY))
                    .toBe(DAMAGED);

                // Room again: the next write takes both along.
                backend.failKeys.clear();
                store.setItem(KEY, save(3));
                await store.flush();
                expect(backend.value(ASIDE)).toBe(DAMAGED);
                expect(local.getItem(HISTORY)).toBeNull();
                expect(store.status().stranded).toBe(0);
                const next = await openStore(local, backend);
                expect(labels(next)).toEqual(['Departed 1', 'Departed 2']);
                expect(next.getItem(ASIDE)).toBe(DAMAGED);
            });

        it(`takes the copy of a damaged history in the ${where} along when a `
            + 'rewind is what is written next', async () => {
                const { local, backend, store } = await damaged(where);
                backend.failKeys.add(ASIDE);
                store.setItem(KEY, save(9));
                checkpoint(store, 1);
                await store.flush();
                expect(await rewindPilotSave(KEY, 0)).toBeFalse();
                expect(kept(local, backend)).toBe(DAMAGED);
                backend.failKeys.clear();
                expect(await rewindPilotSave(KEY, 0)).toBeTrue();
                expect(backend.value(ASIDE)).toBe(DAMAGED);
                expect(store.status().stranded).toBe(0);
                expect(labels(await openStore(local, backend))).toEqual(
                    ['Departed 1', 'Before rewind', 'Rewound to: Departed 1']);
            });

        it(`deletes a damaged history in the ${where} with its pilot, its `
            + 'copy written or not', async () => {
                const { local, backend, store } = await damaged(where);
                backend.failKeys.add(ASIDE);
                checkpoint(store, 1);
                await store.flush();
                backend.failKeys.clear();
                await store.removeFamily(KEY);
                await store.flush();
                expect(local.getItem(HISTORY)).toBeNull();
                const next = await openStore(local, backend);
                expect([next.getItem(HISTORY), next.getItem(ASIDE)])
                    .toEqual([null, null]);
            });
    }

    it('compares the flight with nothing older than the damage', async () => {
        const { store } = await flown();
        setActiveSaveKey(KEY);
        const saves = Object.create(PlayerPersistence.prototype) as PlayerPersistence;
        const baseline = () => {
            saves.loadCheckpointBaseline();
            return (saves as unknown as
                { lastCheckpointData?: SaveData }).lastCheckpointData?.credits;
        };
        try {
            expect(baseline()).toBe(2);
            store.setItem(HISTORY, store.getItem(HISTORY)!.slice(0, -20));
            expect(baseline()).toBeUndefined();
        } finally {
            setActiveSaveKey(undefined);
        }
    });

    it('never replaces play newer than the rewind, whatever the rewind had '
        + 'to wait for', async () => {
            const { backend, store } = await flown();
            const write = backend.write.bind(backend);
            let release = () => { /* set below */ };
            backend.write = writes => new Promise((resolve, reject) => {
                release = () => void write(writes).then(resolve, reject);
            });
            // An ordinary write is stuck, and the rewind behind it.
            store.setItem(`${KEY}:discovery`, 'x');
            await new Promise(resolve => setTimeout(resolve, 1));
            const rewound = rewindPilotSave(KEY, 0);
            const before = store.getItem(HISTORY);
            store.setItem(KEY, save(60));
            backend.write = write;
            release();
            expect(await rewound).toBeFalse();
            await store.flush();
            for (const get of [(key: string) => store.getItem(key),
                (key: string) => backend.value(key)]) {
                expect([get(KEY), get(HISTORY)]).toEqual([save(60), before]);
            }
        });

    for (const where of ['database', 'localStorage'] as const) {
        it(`rewinds nothing when the save in the ${where} is written again `
            + 'while the transaction waits', async () => {
                const { local, backend, store } = await flown();
                if (where === 'localStorage') {
                    backend.failKeys.add(KEY);
                    store.setItem(KEY, save(10));
                    await store.flush();
                    backend.failKeys.clear();
                }
                const before = store.getItem(HISTORY);
                const write = backend.write.bind(backend);
                let release = () => { /* set below */ };
                backend.write = (writes, sure) =>
                    new Promise((resolve, reject) => {
                        release = () => void write(writes, sure)
                            .then(resolve, reject);
                    });
                const rewound = rewindPilotSave(KEY, 0);
                await new Promise(resolve => setTimeout(resolve, 1));
                backend.write = write;
                store.setItem(KEY, save(60));
                release();
                expect(await rewound).toBeFalse();
                await store.flush();
                expect([store.getItem(KEY), store.getItem(HISTORY),
                    backend.value(HISTORY)]).toEqual([save(60), before, before]);
                expect(where === 'database' ? backend.value(KEY)
                    : local.getItem(KEY)).toBe(save(60));
            });
    }

    for (const by of ['this tab', 'another']) {
        it(`has the history that landed when ${by} saves again before it is `
            + 'read back', async () => {
                const { backend, store } = await flown();
                const write = backend.write.bind(backend);
                backend.write = async (writes, sure) => {
                    await write(writes, sure);
                    backend.write = write;
                    if (by === 'this tab') {
                        store.setItem(KEY, save(60));
                        await store.flush();
                    } else {
                        await write([{ key: KEY, value: save(60),
                            seq: backend.rows.get(KEY)!.seq + 1 }]);
                    }
                };
                await rewindPilotSave(KEY, 0);
                expect(labels(store)).toEqual(
                    ['Departed 1', 'Before rewind', 'Rewound to: Departed 1']);
                expect(store.getItem(HISTORY)).toBe(backend.value(HISTORY)!);
                expect(backend.value(KEY)).toBe(save(60));
            });
    }

    it('writes a history and the copy of what it replaces in one transaction, '
        + 'retried or not', async () => {
            const { backend, store } = await damaged('database');
            // A write of another key in the batch fails it.
            backend.failKeys.add(KEY);
            store.setItem(KEY, save(9));
            checkpoint(store, 1);
            backend.writeCalls = [];
            await store.flush();
            const together = backend.writeCalls.filter(call =>
                call.some(w => w.key === HISTORY || w.key === ASIDE));
            expect(together.length).toBe(2);
            for (const call of together) {
                expect(call.map(w => w.key))
                    .toEqual(jasmine.arrayContaining([HISTORY, ASIDE]));
            }
            expect(backend.value(ASIDE)).toBe(DAMAGED);
        });

    describe('in IndexedDB', () => {
        /** As much of a database as one write needs; answers when told to. */
        function database(seqs: Record<string, number>) {
            const rows = new Map(Object.entries(seqs)
                .map(([key, seq]) => [key, { key, seq }]));
            const asked: Array<() => void> = [];
            const tx = {
                oncomplete: () => { /* set by the backend */ },
                onabort: () => { /* set by the backend */ },
                error: null, aborted: false,
                abort() { this.aborted = true; this.onabort(); },
                objectStore: () => ({
                    get(key: string) {
                        const request = { result: rows.get(key),
                            onsuccess: () => { /* set by the backend */ } };
                        asked.push(() => request.onsuccess());
                        return request;
                    },
                    put(row: { key: string, seq: number }) {
                        rows.set(row.key, row);
                    },
                }),
            };
            const Backend = IndexedDbPilotBackend as unknown as
                new (db: unknown) => IndexedDbPilotBackend;
            const limit = new AbortController();
            const sure = { signal: limit.signal, wanted: () => true,
                pause: <T>(own: Promise<T>) => own };
            return { rows, tx, limit, sure,
                backend: new Backend({ transaction: () => tx }),
                async answer() {
                    while (asked.length < 2) {
                        await new Promise(resolve => setTimeout(resolve, 1));
                    }
                    asked.forEach(each => each());
                    if (!tx.aborted) { tx.oncomplete(); }
                },
                seqs: () => [HISTORY, KEY].map(key => rows.get(key)?.seq),
            };
        }
        const WRITES = [{ key: HISTORY, seq: 5, value: 'h' },
            { key: KEY, seq: 6, value: 's' }];

        for (const [newer, seqs] of [
            ['history', [9, 1]], ['save', [1, 9]]] as const) {
            it(`writes neither when the ${newer} there is newer`, async () => {
                const db = database({ [HISTORY]: seqs[0], [KEY]: seqs[1] });
                const written = db.backend.write(WRITES, db.sure);
                void db.answer();
                await expectAsync(written).toBeRejected();
                expect(db.seqs()).toEqual([...seqs]);
            });
        }

        it('writes neither when one was written again in the meantime, and '
            + 'both otherwise', async () => {
                const db = database({ [HISTORY]: 1, [KEY]: 1 });
                let asked = 0;
                const written = db.backend.write(WRITES,
                    { ...db.sure, wanted: () => ++asked < 2 });
                void db.answer();
                await expectAsync(written).toBeRejected();
                expect(db.seqs()).toEqual([1, 1]);
                const other = database({ [HISTORY]: 1, [KEY]: 1 });
                const both = other.backend.write(WRITES, other.sure);
                void other.answer();
                await both;
                expect(other.seqs()).toEqual([5, 6]);
            });

        it('cancels the transaction at the time limit', async () => {
            const db = database({ [HISTORY]: 1, [KEY]: 1 });
            const written = db.backend.write(WRITES, db.sure);
            setTimeout(() => db.limit.abort(), 20);
            await expectAsync(written).toBeRejected();
            expect(db.tx.aborted).toBeTrue();
        });
    });

    it('does not count its own work towards the time limit', async () => {
        const { backend, store } = await open();
        const write = backend.write.bind(backend);
        backend.write = async (writes, sure) => {
            await sure?.pause(new Promise<void>(
                resolve => setTimeout(resolve, 60)));
            await write(writes, sure);
        };
        await store.commit(new Map([[HISTORY, 'entry']]), 30);
        expect(backend.value(HISTORY)).toBe('entry');
    });

    it('replays a journal with the copy, or leaves it', async () => {
        const { local, backend, store } = await damaged('database');
        backend.failKeys.add(ASIDE);
        checkpoint(store, 1);
        await store.flush();
        store.onPageHiding();
        expect((await openStore(local, backend)).getItem(HISTORY))
            .toBe(DAMAGED);
        backend.failKeys.clear();
        const next = await openStore(local, backend);
        expect(labels(next)).toEqual(['Departed 1']);
        expect(next.getItem(ASIDE)).toBe(DAMAGED);
    });

    it('commits over an older write of the key that fell back to '
        + 'localStorage while it waited', async () => {
            const { local, backend, store } = await open();
            backend.failKeys.add(HISTORY);
            store.setItem(HISTORY, 'older');
            const write = backend.write.bind(backend);
            backend.write = writes => {
                if (writes.some(w => w.value === 'entry')) {
                    backend.failKeys.clear();
                }
                return write(writes);
            };
            await store.commit(new Map([[HISTORY, 'entry']]));
            expect(store.getItem(HISTORY)).toBe('entry');
            expect(local.getItem(HISTORY)).toBeNull();
        });
});

describe('the pilot store after a timed-out open', () => {
    let original: PropertyDescriptor | undefined;
    afterEach(() => {
        installClientStorage(undefined);
        if (original) {
            Object.defineProperty(globalThis, 'localStorage', original);
        } else {
            delete (globalThis as { localStorage?: unknown }).localStorage;
        }
    });

    it('refuses pilot writes once migration began, even with no in-use '
        + 'marker (a full localStorage)', () => {
            spyOn(console, 'error');
            const local = new MemoryLocalStorage();
            original = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
            Object.defineProperty(globalThis, 'localStorage',
                { value: local, configurable: true });
            fallBackWithoutStore(local as unknown as Storage, 'test', null, true);
            expect(() => clientStorage()!.setItem(SAVE_KEY, 'x')).toThrow();
            expect(local.getItem(SAVE_KEY)).toBeNull();
        });
});
