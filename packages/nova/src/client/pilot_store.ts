/**
 * ============================================================================
 * The pilot store: pilot data in IndexedDB, behind a synchronous face
 * ============================================================================
 *
 * WHY. Every pilot's save, checkpoint history and discovery record used to
 * live in localStorage, which browsers cap at about 5 MB per site with no
 * way to ask for more. A well-travelled pilot's history alone is ~1.6 MB,
 * so two or three pilots filled it and the title refused the next copy
 * ("There is not enough browser storage..."). IndexedDB gets a share of
 * the free disk instead (hundreds of MB and up), and
 * `navigator.storage.persist()` asks the browser not to evict it.
 *
 * WHAT MOVES. Exactly the keys under the save key: `novajs:save`,
 * `novajs:save:pilot-<id>`, and everything derived from one —
 * `:history`, `:discovery`, every `:quarantine`. The registry
 * (`novajs:pilots`), the preferences and everything else stay in
 * localStorage: they are small and many are read before anything async
 * could run. ({@link isPilotDataKey} is the one rule.)
 *
 * HOW THE CALLERS STAY SYNCHRONOUS. The save, history, discovery and
 * registry modules all read and write through a localStorage-shaped
 * getItem/setItem/removeItem, and rely on a write being visible to the
 * very next read. The store keeps an in-memory copy of every pilot key,
 * loaded once at page start (browser.ts awaits it before anything reads a
 * save): reads come from the copy, writes land in the copy at once and
 * are queued for IndexedDB. The queue is drained by ONE loop, so writes
 * never interleave; it coalesces per key (only the newest value of a key
 * is ever written), and every write carries a sequence number that the
 * database write checks, so an older value can never land over a newer
 * one — from this tab, a second tab, or a replayed journal.
 *
 * THE LAST WRITE IS DURABLE. A queued write that has not committed when
 * the tab goes away would be lost, so from the moment the page is hidden
 * (visibilitychange → hidden, pagehide) every pending write is also
 * copied, synchronously, into a localStorage journal
 * (`novajs:pilotstore:journal:<tab>`), and kept there until the queue
 * drains. Writes made while hidden (the game's own pagehide save runs
 * after this listener) update the journal as they happen. The next page
 * load replays any journal whose entries are newer than the database's
 * and then deletes it.
 *
 * MIGRATION (never lose a pilot). On load, under a cross-tab lock, every
 * pilot key still in localStorage is moved into IndexedDB, one key at a
 * time, in one transaction per key: write, read back, compare character
 * for character, and only then remove it from localStorage — and only if
 * localStorage still holds the very value that was copied (a write that
 * slipped in meanwhile stays where it is). Each moved key is broadcast to
 * the other tabs. A key whose move fails STAYS in localStorage and keeps
 * being read and written there for the rest of the session (it is
 * "resident"); the next load tries again. Running it again (a reload, a
 * second tab) finds nothing left to move.
 *
 * WHEN BOTH HOLD THE KEY, a localStorage copy is NOT presumed newer: an
 * old-build tab left open across the deploy keeps writing stale saves
 * there, a one-checkpoint history rebuilt from nothing, or a pilot started
 * from the defaults. The localStorage copy replaces the database's only
 *  - when a new-build tab wrote it there itself (a resident key or a write
 *    fallback) AFTER the database copy: such writes are stamped with their
 *    sequence number in `novajs:pilotstore:resident`; or
 *  - when its content proves it is further along (pilot_store_conflict.ts:
 *    a later in-game date, a history that extends the stored one, a merged
 *    discovery record).
 * Otherwise the database copy stays. EITHER WAY THE LOSER IS KEPT (except
 * on the stamp path, where the stamp already proves the stored copy
 * older), under `<key>:backup:<seq>` in IndexedDB, written in the same
 * transaction, so a wrong call is recoverable and never a loss. A loser
 * that only lost a TIE (a same-day save, a history that went its own way)
 * is "contested": its key ends `:contested`, it is logged by name, and the
 * Open Pilot dialog offers to restore it (restoreBackup). A deleted key (a
 * deleted pilot) is not brought back by a stray localStorage copy; that
 * copy too goes to a backup key.
 *
 * BACKUPS ARE BOUNDED AND NOT LOADED. At most {@link MAX_BACKUPS_PER_KEY}
 * per key are kept (the oldest go). Backups and undecodable records
 * (`:backup:`, `:undecodable:`) are listed at load, never decoded: they
 * stay in the database until read on demand (readSide). Deleting a pilot
 * deletes its whole `<saveKey>` family, these included (removeFamily).
 *
 * REVERTING THIS CHANGE IS NOT SAFE ON ITS OWN. A build without the store
 * reads pilots only from localStorage, and after migration they are not
 * there: every pilot would look like it never played, and starting one
 * would begin from the defaults. Nothing would be deleted (the old build
 * never touches IndexedDB, and when a store build returns, the rule above
 * keeps the real pilots and parks the meanwhile-saves as backups), but
 * players would see empty pilots for as long as the revert is live. So:
 * never revert past this commit without first shipping a migrate-back
 * step (copy every IndexedDB pilot key back into localStorage, space
 * permitting, and clear `novajs:pilotstore:inUse`).
 *
 * WHEN INDEXEDDB FAILS. If the database cannot be opened on a browser
 * that never used it, the store is never installed and the game runs on
 * localStorage exactly as before. Once a store has started migrating
 * (`novajs:pilotstore:inUse`, set before the first key moves), a page
 * that cannot open it refuses pilot writes instead (pilot_store_browser.ts).
 * If one write fails after it opened, the store retries it alone and then
 * falls back to writing that key to localStorage (resident and stamped
 * from then on); if even that fails the error is logged and the value
 * lives on in memory until the next write of the key — and in the unload
 * journal, which is kept until it lands. A delete that fails
 * is kept in a localStorage journal and replayed at the next load. A
 * record the codec cannot decode is moved aside to
 * `<key>:undecodable:<time>` at load, never overwritten.
 *
 * COPIES FROM BEFORE THE RUST ENGINE are side records too, named
 * `<saveKey>:backup:before-rust...` (rust_copies.ts, which makes them and
 * decides when). They are not of the numbered kind, so nothing here prunes
 * them or offers them as contested, and no older build does; a pilot's
 * deletion takes them along with the rest of its family.
 *
 * EXPORT/IMPORT are untouched: they read and write the same strings
 * through the same calls, and the store gives back exactly the string it
 * was given (the IndexedDB codec, pilot_store_browser.ts, round-trips it
 * or stores it uncompressed).
 *
 * Client-only bookkeeping: the simulation never sees any of this.
 */

import type { KeyValueStorage } from './client_storage.js';
import { resolveConflict } from './pilot_store_conflict.js';

/** The legacy save key every pilot key starts with (save_game SAVE_KEY). */
const PILOT_DATA_ROOT = 'novajs:save';

/**
 * Whether `key` is pilot data (IndexedDB) rather than a small setting
 * (localStorage). Every pilot's save key is `novajs:save` (the first,
 * migrated pilot) or `novajs:save:pilot-<id>` (pilot_registry), and every
 * other per-pilot key is the save key plus a `:suffix`.
 */
export function isPilotDataKey(key: string): boolean {
    return key === PILOT_DATA_ROOT || key.startsWith(`${PILOT_DATA_ROOT}:`);
}

/** localStorage key prefix of the per-tab write journals. */
export const JOURNAL_KEY_PREFIX = 'novajs:pilotstore:journal:';
/** localStorage key recording the last persist() request and its answer. */
export const PERSIST_RECORD_KEY = 'novajs:storage:persist';
/** How long a refused persist() request is left alone before asking again. */
export const PERSIST_RETRY_MS = 30 * 24 * 60 * 60 * 1000;
/**
 * localStorage key: the sequence numbers of the pilot keys new-build tabs
 * wrote to localStorage themselves (resident keys, write fallbacks).
 */
export const RESIDENT_MARKS_KEY = 'novajs:pilotstore:resident';
const JOURNAL_VERSION = 1;

/**
 * The fraction of a ms that a tab's sequence numbers all end in: it decides
 * between two tabs that write in the same ms, the same way for both of them,
 * the database and the journal, and for everything they write together (a
 * save and its history). It is never 0, so it never ties with the whole
 * numbers earlier builds wrote, which compare with these as they are; 2048ths
 * of a ms are exact in a double until the year 2109. Two tabs get the same one
 * once in 2047 times; ties between those are as they were without it.
 */
export function tabFraction(tabId: string): number {
    let hash = 0;
    for (let i = 0; i < tabId.length; i++) {
        hash = (Math.imul(hash, 31) + tabId.charCodeAt(i)) >>> 0;
    }
    return (1 + hash % 2047) / 2048;
}

/** Where the losing copy of a migration conflict is kept. */
export function backupKeyFor(key: string, seq: number,
    contested = false): string {
    return `${key}:backup:${seq}${contested ? CONTESTED_SUFFIX : ''}`;
}

const CONTESTED_SUFFIX = ':contested';

/** How many backups of one key are kept; older ones are deleted. */
export const MAX_BACKUPS_PER_KEY = 2;

/**
 * Whether `key` is a side record: a backup or an undecodable record. Those
 * are listed at load but never decoded or held in memory.
 */
export function isSideKey(key: string): boolean {
    return /:(backup|undecodable):/.test(key);
}

/** The first number of ms that is no Date's: above it nothing counts as a time. */
const LARGEST_TIME = 8.64e15;

/**
 * The number that a side record is named with (what follows its prefix), if a
 * new one can be numbered above it: not past the last time that a date can
 * have. We name with whole ones; an earlier build left some with its tab's
 * fraction. Undefined for anything else, which is no name of ours.
 */
export function sideNumber(name: string): number | undefined {
    const number = /^[1-9]\d*(\.\d+)?$/.test(name) ? Number(name) : NaN;
    return number < LARGEST_TIME ? number : undefined;
}

/** The save key whose family `key` belongs to, or undefined. */
export function pilotFamilyOf(key: string): string | undefined {
    return /^(novajs:save(?::pilot-[^:]+)?)(?::|$)/.exec(key)?.[1];
}

/** A restorable copy (a contested backup) of a pilot's save. */
export interface ContestedBackup {
    /** The backup's own key (pass it to restoreBackup). */
    readonly key: string;
    /** When it was set aside (ms since the epoch). */
    readonly at: number;
}

/** One write as the database sees it: a value, or null for a delete. */
export interface StoreWrite {
    readonly key: string;
    readonly seq: number;
    readonly value: string | null;
}

/** What {@link PilotStoreBackend.loadAll} found. */
export interface BackendContents {
    /** Every record, deletes (null) included, with its sequence number. */
    readonly records: ReadonlyMap<string, { seq: number, value: string | null }>;
    /**
     * Records whose stored bytes could not be decoded: moved aside to
     * `movedTo` (raw, untouched) so no write lands over them.
     */
    readonly unreadable: readonly { key: string, movedTo: string }[];
    /**
     * Side records ({@link isSideKey}), LISTED ONLY: key -> sequence
     * number. Their values are not read or decoded at load.
     */
    readonly side: ReadonlyMap<string, number>;
}

/** The name and the sequence number for a new record, among the names `there`. */
export type SideName = (there: readonly string[]) => { key: string, seq: number };

/** What a backend asks and tells the store during {@link PilotStore.commit}. */
export interface SureWrite {
    /** Asked in the transaction, right before anything is put. */
    wanted(): boolean;
    /** Aborted at the time limit: the transaction is then, if it still can. */
    readonly signal: AbortSignal;
    /** `own` work (packing, unpacking): the time limit does not count it. */
    pause<T>(own: Promise<T>): Promise<T>;
}

/**
 * The database under the store: IndexedDB in the browser
 * (pilot_store_browser.ts), an in-memory map in specs.
 */
export interface PilotStoreBackend {
    loadAll(): Promise<BackendContents>;
    /**
     * Writes `writes` in ONE transaction. Each is skipped when the stored
     * record's sequence number is already higher (a newer write won).
     * Rejects if the transaction fails; then nothing was written. With
     * `sure` it writes all of them or, when one is to be skipped, none, and
     * rejects.
     */
    write(writes: readonly StoreWrite[], sure?: SureWrite): Promise<void>;
    /** Reads one record back (undefined: absent or deleted). */
    read(key: string, sure?: SureWrite):
        Promise<{ seq: number, value: string } | undefined>;
    /**
     * Reads records as they are at ONE moment (one transaction). A record
     * that is absent or deleted is not in the answer; one whose bytes cannot
     * be decoded is, as undefined.
     */
    readTogether(keys: readonly string[]): Promise<Map<string, string | undefined>>;
    /** The same for every record whose key begins with `prefix`. */
    readUnder(prefix: string): Promise<Map<string, string | undefined>>;
    /**
     * Writes a new record. `name` is given the keys that begin with `prefix`
     * and says which one it gets, in the transaction that writes it: nobody
     * else can take or pass that name in between. Undefined, and nothing
     * written, if there is a record of that name already.
     * Aborting `signal` takes the transaction back: it then rejects, and
     * nothing was or will be written.
     */
    add(prefix: string, name: SideName, value: string, signal?: AbortSignal):
        Promise<{ key: string, seq: number } | undefined>;
    /** Deletes records outright (side records: no sequence check). */
    remove(keys: readonly string[]): Promise<void>;
    close(): void;
}

/** localStorage, plus the enumeration migration and journal replay need. */
export interface LocalStorageLike extends KeyValueStorage {
    readonly length: number;
    key(index: number): string | null;
}

/** The parts of `navigator.storage` the store uses. */
export interface StorageManagerLike {
    estimate?(): Promise<{ usage?: number, quota?: number }>;
    persisted?(): Promise<boolean>;
    persist?(): Promise<boolean>;
}

/** The parts of a BroadcastChannel the store uses. */
export interface ChannelLike {
    postMessage(message: unknown): void;
    onmessage: ((event: { data: unknown }) => void) | null;
    close?(): void;
}

export interface PilotStoreOptions {
    readonly local: LocalStorageLike;
    readonly backend: PilotStoreBackend;
    /** Names this tab's journal. Unique per page load. */
    readonly tabId: string;
    readonly now?: () => number;
    /** Cross-tab notifications of committed writes. */
    readonly channel?: ChannelLike;
    readonly storageManager?: StorageManagerLike;
    /**
     * Runs `fn` holding the cross-tab migration lock (Web Locks), telling
     * it whether the lock really is held.
     */
    readonly withLock?: <T>(fn: (locked: boolean) => Promise<T>) => Promise<T>;
    readonly log?: Pick<Console, 'info' | 'warn' | 'error'>;
    /**
     * Called just before migration starts. Throwing aborts the open with
     * nothing moved (the browser half gives up after a timeout this way).
     */
    readonly beforeMigrate?: () => void;
    /**
     * localStorage key set before the first key leaves localStorage
     * (pilot_store_browser.ts STORE_IN_USE_KEY). If localStorage is too
     * full to take it then, it is set right after the first key moves.
     */
    readonly inUseKey?: string;
}

/** A storage-full error, saying WHICH storage is full. */
export class StorageFullError extends Error {
    // The name every browser's quota error carries, so code that tests
    // for a quota error (pilot_registry isQuotaError) recognizes it.
    override readonly name = 'QuotaExceededError';
    constructor(readonly store: 'indexedDB' | 'localStorage',
        readonly usage?: number, readonly quota?: number,
        /** The browser's own error, when there was one. */
        readonly original?: unknown) {
        super(`The browser's ${store} storage is full.`);
    }
}

/** Whether `e` is a browser storage quota error (or a StorageFullError). */
export function isQuotaError(e: unknown): boolean {
    const name = (e as { name?: unknown } | null)?.name;
    const code = (e as { code?: unknown } | null)?.code;
    return name === 'QuotaExceededError'
        || name === 'NS_ERROR_DOM_QUOTA_REACHED'
        || code === 22 || code === 1014;
}

/** A human-readable byte count ("812 KB", "3.4 MB", "1.2 GB"). */
export function formatBytes(bytes: number): string {
    if (bytes < 1024 * 1024) {
        return `${Math.max(1, Math.round(bytes / 1024))} KB`;
    }
    if (bytes < 1024 * 1024 * 1024) {
        const mb = bytes / (1024 * 1024);
        return `${mb < 10 ? mb.toFixed(1) : Math.round(mb)} MB`;
    }
    return `${(bytes / (1024 * 1024 * 1024)).toFixed(1)} GB`;
}

interface Entry { seq: number; value: string | null }

interface JournalFile {
    version: number;
    entries: StoreWrite[];
}

/** What {@link PilotStore.status} reports (window.novaPilotStore). */
export interface PilotStoreStatus {
    /** Pilot keys loaded or migrated into IndexedDB this page load. */
    readonly keys: number;
    /** Pilot keys still kept in localStorage (a failed copy). */
    readonly resident: readonly string[];
    /** Writes not yet committed. */
    readonly pending: number;
    readonly migrated: readonly string[];
    /** Side records (backups, undecodable) in the database. */
    readonly backups: number;
    /** Writes that could be saved nowhere yet (journaled, retried). */
    readonly stranded: number;
    readonly estimate?: { usage: number, quota: number };
    /** The last persist() answer, if one was asked for. */
    readonly persisted?: boolean;
}

export class PilotStore implements KeyValueStorage {
    private readonly local: LocalStorageLike;
    private readonly backend: PilotStoreBackend;
    private readonly now: () => number;
    private readonly log: Pick<Console, 'info' | 'warn' | 'error'>;
    private readonly journalKey: string;
    /** Every pilot key this store knows, deletes included (value null). */
    private readonly known = new Map<string, Entry>();
    /** Writes queued for the database, newest per key. */
    private readonly pending = new Map<string, Entry>();
    /** Pilot keys read and written in localStorage (see the header). */
    private readonly resident = new Set<string>();
    private readonly migratedKeys: string[] = [];
    private lastSeq = 0;
    private readonly fraction: number;
    private draining = false;
    private hiding = false;
    private journalWritten = false;
    private flushWaiters: Array<() => void> = [];
    private estimate: { usage: number, quota: number } | undefined;
    private estimateAt = -Infinity;
    private persistRequested = false;
    private persisted: boolean | undefined;
    private inUseMarked = false;
    /** Deletes IndexedDB refused, journaled for the next load. */
    private readonly deferred = new Map<string, StoreWrite>();
    /** Side records in the database: key -> sequence number (no values). */
    private readonly side = new Map<string, number>();
    /**
     * Writes neither IndexedDB nor localStorage would take: kept in the
     * unload journal (which therefore stays) and retried after the next
     * write that lands.
     */
    private readonly stranded = new Map<string, StoreWrite>();
    /**
     * Keys whose stored value `old` is only to be replaced together with its
     * copy at `aside` ({@link replaceKeeping}), until that has committed.
     */
    private readonly keeping =
        new Map<string, { readonly aside: string, readonly old: string }>();

    private constructor(private readonly options: PilotStoreOptions) {
        this.local = options.local;
        this.backend = options.backend;
        this.now = options.now ?? (() => Date.now());
        this.log = options.log ?? console;
        this.journalKey = `${JOURNAL_KEY_PREFIX}${options.tabId}`;
        this.fraction = tabFraction(options.tabId);
    }

    /**
     * Opens the store: loads the database into memory, replays any
     * journal a closed tab left, and migrates whatever pilot data is
     * still in localStorage — the last two under the cross-tab lock.
     * Rejects only if the database cannot be read at all (the caller then
     * stays on plain localStorage).
     */
    static async open(options: PilotStoreOptions): Promise<PilotStore> {
        const store = new PilotStore(options);
        if (options.channel) {
            // Before the load, so no commit from another tab slips
            // between the snapshot and the subscription.
            options.channel.onmessage = event => store.applyRemote(event.data);
        }
        const withLock = options.withLock ?? (fn => fn(false));
        await withLock(async locked => {
            await store.load(true);
            await store.replayJournals();
            options.beforeMigrate?.();
            store.markInUse();
            await store.migrateFromLocalStorage();
            if (!locked) {
                // Without the lock another tab may have moved keys out of
                // localStorage between this tab's load and its scan: read
                // the database again (newer entries only are taken).
                await store.load(false);
            }
        });
        void store.refreshEstimate(true);
        return store;
    }

    // -----------------------------------------------------------------
    // The storage face.
    // -----------------------------------------------------------------

    getItem(key: string): string | null {
        if (!isPilotDataKey(key)) {
            return this.local.getItem(key);
        }
        if (this.resident.has(key)) {
            // Another tab may have migrated it away since; its broadcast
            // then put the value in memory.
            return this.local.getItem(key) ?? this.known.get(key)?.value ?? null;
        }
        return this.known.get(key)?.value ?? null;
    }

    setItem(key: string, value: string): void {
        if (!isPilotDataKey(key)) {
            this.localSet(key, value);
            return;
        }
        if (this.resident.has(key)) {
            this.localSet(key, value);
            this.stampResident(key, this.nextSeq());
            return;
        }
        this.checkRoom(key, value);
        this.queue(key, value);
        this.requestPersistence();
    }

    removeItem(key: string): void {
        if (!isPilotDataKey(key)) {
            this.local.removeItem(key);
            return;
        }
        // A key being replaced still has its old value in localStorage, if
        // that is where it lived (replaceKeeping).
        const wasKept = this.keeping.delete(key);
        const wasResident = this.resident.delete(key) || wasKept;
        if (wasResident) {
            this.local.removeItem(key);
            this.stampResident(key, undefined);
        }
        // A resident key may still have a stale copy in the database (a
        // migration that did not compare equal): the delete must reach it
        // too, or the next load would bring that copy back.
        if (wasResident || this.known.get(key)?.value != null
            || this.pending.has(key)) {
            this.queue(key, null);
        }
    }

    /**
     * setItem for a key whose stored value `old` must not be lost: `old` is
     * written to `aside` in the SAME transaction, so the database never has
     * the new value without the copy of the old one. While neither can be
     * written (a full disk) the old value stays where it is and the new one
     * lives in memory and in the unload journal: neither of the two falls
     * back to localStorage, which could take the one and not the other.
     */
    replaceKeeping(key: string, value: string, aside: string, old: string):
        void {
        this.checkRoom(key, old + value);
        // One that lives in localStorage moves to the database with this; the
        // old value is taken out of localStorage once it has landed there.
        for (const k of [key, aside]) {
            this.resident.delete(k);
        }
        this.keeping.set(key, { aside, old });
        this.queue(aside, old);
        this.queue(key, value);
        this.requestPersistence();
    }

    /** Resolves once every write made so far has committed (or fallen back). */
    flush(): Promise<void> {
        if (this.pending.size === 0 && !this.draining) {
            return Promise.resolve();
        }
        return new Promise(resolve => this.flushWaiters.push(resolve));
    }

    /**
     * Writes `entries` in one transaction, all or none, and resolves once
     * IndexedDB has committed them and reads them back; rejects otherwise,
     * and then nothing has changed. For a write something else depends on:
     * setItem falls back to localStorage, which the browser puts on disk
     * later and may fail to (a full disk), without ever saying so. A key kept
     * in localStorage by such a fallback moves back to the database with this
     * write.
     *
     * The writes take their place in the order NOW: if any of the keys is
     * written again before they land, none of them does. It rejects too when
     * the database has kept it waiting for `timeLimitMs` in all (the store's
     * own work, packing and unpacking, does not count), and then cancels the
     * transaction. Only one that is already completing can still land.
     */
    async commit(entries: ReadonlyMap<string, string>,
        timeLimitMs = Infinity): Promise<void> {
        const limit = new AbortController();
        const refused = new Promise<never>((_, reject) => {
            limit.signal.onabort = () => reject(limit.signal.reason);
        });
        let left = timeLimitMs;
        let since = 0;
        let timer: ReturnType<typeof setTimeout> | undefined;
        const stop = () => {
            clearTimeout(timer);
            left -= performance.now() - since;
        };
        const start = () => {
            since = performance.now();
            if (left < Infinity) {
                timer = setTimeout(() => limit.abort(new Error('The storage '
                    + `did not answer within ${timeLimitMs} ms.`)), left);
            }
        };
        start();
        try {
            await Promise.race([this.land(entries, limit.signal, async own => {
                stop();
                try {
                    return await own;
                } finally {
                    start();
                }
            }), refused]);
        } finally {
            stop();
        }
    }

    private async land(entries: ReadonlyMap<string, string>,
        signal: AbortSignal, pause: SureWrite['pause']): Promise<void> {
        const writes = [...entries].map(([key, value]) => ({
            key, seq: this.nextSeq(), value,
            // What localStorage holds now, if the key lives there.
            local: this.resident.has(key) ? this.local.getItem(key) : undefined,
        }));
        const rows: StoreWrite[] =
            writes.map(({ key, seq, value }) => ({ key, seq, value }));
        const sure: SureWrite = {
            signal, pause,
            wanted: () => !signal.aborted && !writes.some(({ key, seq }) =>
                (this.known.get(key)?.seq ?? 0) > seq || (this.resident.has(key)
                    && (this.residentMarks()[key] ?? 0) > seq)),
        };
        await this.flush();
        for (const { key } of writes) {
            // Still waiting for the copy of what it replaces: that goes along.
            const copy = this.stranded.get(this.keeping.get(key)?.aside ?? '');
            if (copy && !entries.has(copy.key)
                && (await this.backend.read(copy.key, sure))?.value
                    !== copy.value) {
                rows.unshift(copy);
            }
        }
        await this.backend.write(rows, sure);
        for (const { key, seq, value } of rows) {
            const back = await this.backend.read(key, sure);
            // Written again since it landed: it did land, and the others of
            // `rows` with it.
            const overtaken = Math.max(back?.seq ?? 0,
                this.known.get(key)?.seq ?? 0) > seq;
            if (back?.value !== value && !overtaken) {
                throw new Error(`'${key}' does not read back from IndexedDB as `
                    + 'it was written.');
            }
        }
        for (const row of rows) {
            if (this.adopt(row.key, row)
                || this.known.get(row.key)?.seq === row.seq) {
                if ((this.pending.get(row.key)?.seq ?? Infinity) < row.seq) {
                    this.pending.delete(row.key);
                }
                this.stranded.delete(row.key);
            }
            this.replaced(row.key);
        }
        for (const { key, seq, local } of writes) {
            // Unless it was written there again meanwhile: that is the newer
            // one. (An older write may also have fallen back to it just now,
            // while this one waited for it; its stamp says so.)
            if (this.resident.has(key) && (local === undefined
                ? (this.residentMarks()[key] ?? Infinity) < seq
                : this.local.getItem(key) === local)) {
                this.resident.delete(key);
                this.local.removeItem(key);
                this.stampResident(key, undefined);
            }
        }
        this.broadcast(rows);
    }

    status(): PilotStoreStatus {
        let keys = 0;
        for (const entry of this.known.values()) {
            if (entry.value != null) {
                keys++;
            }
        }
        return {
            keys,
            resident: [...this.resident],
            pending: this.pending.size,
            migrated: [...this.migratedKeys],
            backups: this.side.size,
            stranded: this.stranded.size,
            ...(this.estimate ? { estimate: { ...this.estimate } } : {}),
            ...(this.persisted !== undefined ? { persisted: this.persisted } : {}),
        };
    }

    /** The last storage estimate, if the browser gave one. */
    lastEstimate(): { usage: number, quota: number } | undefined {
        return this.estimate && { ...this.estimate };
    }

    // -----------------------------------------------------------------
    // Page lifecycle.
    // -----------------------------------------------------------------

    /**
     * The page is being hidden or unloaded: journal every pending write
     * now, and every write from here until the page is visible again.
     */
    onPageHiding(): void {
        this.hiding = true;
        this.writeJournal();
    }

    /** The page is visible again: the queue alone carries writes again. */
    onPageVisible(): void {
        this.hiding = false;
    }

    /** Wires {@link onPageHiding}/{@link onPageVisible} to the page. */
    installPageHooks(win: Pick<Window, 'addEventListener'>,
        doc: Pick<Document, 'addEventListener' | 'visibilityState'>): void {
        win.addEventListener('pagehide', () => this.onPageHiding());
        win.addEventListener('pageshow', () => this.onPageVisible());
        doc.addEventListener('visibilitychange', () => {
            if (doc.visibilityState === 'hidden') {
                this.onPageHiding();
            } else {
                this.onPageVisible();
            }
        });
    }

    // -----------------------------------------------------------------
    // Internals.
    // -----------------------------------------------------------------

    private async load(report: boolean): Promise<void> {
        const contents = await this.backend.loadAll();
        for (const [key, entry] of contents.records) {
            this.adopt(key, entry);
        }
        for (const [key, seq] of contents.side) {
            this.side.set(key, seq);
            this.lastSeq = Math.max(this.lastSeq, seq < LARGEST_TIME ? seq : 0);
        }
        if (report) {
            for (const { key, movedTo } of contents.unreadable) {
                this.log.error(`Pilot store: the stored '${key}' could not `
                    + `be decoded; it was moved aside to '${movedTo}'.`);
            }
        }
    }

    /**
     * The next number in the order of writes: the time in ms, or one more
     * than the last one seen, plus this tab's own fraction of a ms.
     */
    private nextSeq(): number {
        this.lastSeq = Math.max(this.now(), Math.floor(this.lastSeq) + 1)
            + this.fraction;
        return this.lastSeq;
    }

    /** Takes `entry` for `key` if it is newer than what is known. */
    private adopt(key: string, entry: Entry): boolean {
        this.lastSeq = Math.max(this.lastSeq, entry.seq);
        const current = this.known.get(key);
        if (current && current.seq >= entry.seq) {
            return false;
        }
        this.known.set(key, { seq: entry.seq, value: entry.value });
        return true;
    }

    private applyRemote(data: unknown): void {
        const write = data as Partial<StoreWrite> | null;
        if (!write || typeof write.key !== 'string'
            || typeof write.seq !== 'number' || !isPilotDataKey(write.key)
            || !(typeof write.value === 'string' || write.value === null)) {
            return;
        }
        if (isSideKey(write.key)) {
            // A backup another tab set aside: listed, never held.
            if (write.value === null) {
                this.side.delete(write.key);
            } else {
                this.side.set(write.key, write.seq);
            }
            return;
        }
        if (this.resident.has(write.key)
            && this.local.getItem(write.key) === null) {
            // Another tab moved this key out of localStorage: it lives in
            // the database (and, now, in memory) from here on.
            this.resident.delete(write.key);
        }
        if (this.adopt(write.key, { seq: write.seq, value: write.value })) {
            // A write of ours still queued is older: the database would
            // skip it anyway, and the journal must not resurrect it.
            const mine = this.pending.get(write.key);
            if (mine && mine.seq < write.seq) {
                this.pending.delete(write.key);
            }
        }
    }

    private localSet(key: string, value: string): void {
        try {
            this.local.setItem(key, value);
        } catch (e) {
            if (isQuotaError(e)) {
                const estimate = this.estimate;
                throw new StorageFullError('localStorage', estimate?.usage,
                    estimate?.quota, e);
            }
            throw e;
        }
    }

    /**
     * Refuses a write the browser's quota plainly cannot take, so a
     * caller that writes a new pilot all or nothing (pilot_registry
     * commitNewPilot) still hears "full" synchronously. Judged on the
     * uncompressed growth against the last estimate, so it only fires
     * when the quota really is nearly spent.
     */
    private checkRoom(key: string, value: string): void {
        const estimate = this.estimate;
        if (!estimate) {
            return;
        }
        const growth = value.length - (this.known.get(key)?.value?.length ?? 0);
        if (growth > 0 && estimate.usage + growth > estimate.quota) {
            throw new StorageFullError('indexedDB', estimate.usage,
                estimate.quota);
        }
    }

    private queue(key: string, value: string | null): void {
        const entry = { seq: this.nextSeq(), value };
        this.known.set(key, entry);
        this.pending.set(key, entry);
        this.stranded.delete(key);
        if (this.hiding) {
            this.writeJournal();
        }
        void Promise.resolve().then(() => this.drain());
    }

    private async drain(): Promise<void> {
        if (this.draining) {
            return;
        }
        this.draining = true;
        try {
            while (this.pending.size > 0) {
                for (const [key, { aside }] of this.keeping) {
                    // Never without the copy of what it replaces.
                    const copy = this.stranded.get(aside);
                    if (copy && this.pending.has(key)) {
                        this.stranded.delete(aside);
                        this.pending.set(aside,
                            { seq: copy.seq, value: copy.value });
                    }
                }
                const batch: StoreWrite[] = [...this.pending].map(
                    ([key, entry]) => ({ key, seq: entry.seq, value: entry.value }));
                try {
                    await this.backend.write(batch);
                    this.committed(batch);
                    // The database takes writes again: give what was
                    // stranded one more try.
                    for (const [key, write] of this.stranded) {
                        if (!this.pending.has(key)) {
                            this.pending.set(key,
                                { seq: write.seq, value: write.value });
                        }
                    }
                    this.stranded.clear();
                } catch (e) {
                    this.log.warn('Pilot store: a batched write failed; '
                        + 'retrying its keys one at a time.', e);
                    const pairs = batch.flatMap(write => {
                        const copy = batch.find(other => other.key
                            === this.keeping.get(write.key)?.aside);
                        return copy ? [[copy, write]] : [];
                    });
                    for (const pair of pairs) {
                        await this.writePair(pair);
                    }
                    for (const write of batch) {
                        if (!pairs.some(pair => pair.includes(write))) {
                            await this.writeAlone(write);
                        }
                    }
                }
            }
            if (this.journalWritten && this.stranded.size === 0) {
                this.removeJournal();
            }
        } finally {
            this.draining = false;
            const waiters = this.flushWaiters;
            this.flushWaiters = [];
            for (const resolve of waiters) {
                resolve();
            }
        }
        void this.refreshEstimate(false);
    }

    private committed(batch: readonly StoreWrite[]): void {
        for (const write of batch) {
            if (this.pending.get(write.key)?.seq === write.seq) {
                this.pending.delete(write.key);
            }
            this.replaced(write.key);
        }
        this.broadcast(batch);
    }

    /**
     * The database has `key`, and with it the copy of what it replaced, if
     * that was to be kept: localStorage need not hold the old value any more.
     */
    private replaced(key: string): void {
        const kept = this.keeping.get(key);
        if (!kept) {
            return;
        }
        this.keeping.delete(key);
        for (const k of [key, kept.aside]) {
            if (!this.resident.has(k) && this.local.getItem(k) === kept.old) {
                this.local.removeItem(k);
                this.stampResident(k, undefined);
            }
        }
    }

    /** Writes a key and the copy of what it replaces, or keeps both waiting. */
    private async writePair(pair: readonly StoreWrite[]): Promise<void> {
        try {
            await this.backend.write(pair);
            this.committed(pair);
        } catch (e) {
            for (const write of pair) {
                if (this.pending.get(write.key)?.seq === write.seq) {
                    this.pending.delete(write.key);
                    this.stranded.set(write.key, write);
                }
            }
            this.log.error(`Pilot store: could not write '${pair[1].key}' to `
                + 'IndexedDB with the copy of what it replaces; the stored one '
                + 'is left as it is and the new one is kept in memory and in '
                + 'the unload journal.', e);
        }
    }

    private broadcast(writes: readonly StoreWrite[]): void {
        for (const write of writes) {
            try {
                this.options.channel?.postMessage(
                    { key: write.key, seq: write.seq, value: write.value });
            } catch {
                // Another tab simply reads it at its next load.
            }
        }
    }

    private async writeAlone(write: StoreWrite): Promise<void> {
        try {
            await this.backend.write([write]);
            this.committed([write]);
            return;
        } catch (e) {
            this.log.error(`Pilot store: could not write '${write.key}' to `
                + 'IndexedDB; falling back to localStorage for it.', e);
        }
        if (this.pending.get(write.key)?.seq !== write.seq) {
            return; // A newer write of the key is queued; it gets its turn.
        }
        this.pending.delete(write.key);
        if (write.value === null) {
            // A delete cannot fall back to localStorage (the database copy
            // would come back at the next load): journal it instead.
            this.deferred.set(write.key, write);
            this.writeDeferred();
            return;
        }
        try {
            this.local.setItem(write.key, write.value);
            this.resident.add(write.key);
            this.stampResident(write.key, write.seq);
        } catch (e) {
            this.stranded.set(write.key, write);
            this.log.error(`Pilot store: '${write.key}' could not be saved `
                + 'anywhere (localStorage is full too). It is kept in memory '
                + 'and in the unload journal, and retried after the next write '
                + 'that lands.', e);
        }
    }

    private writeJournal(): void {
        if (this.pending.size === 0 && this.stranded.size === 0) {
            if (this.journalWritten) {
                this.removeJournal();
            }
            return;
        }
        const entries: StoreWrite[] = [
            ...[...this.stranded.values()].filter(w => !this.pending.has(w.key)),
            ...[...this.pending].map(
                ([key, entry]) => ({ key, seq: entry.seq, value: entry.value })),
        ];
        // Histories are the big values; when everything does not fit, the
        // saves and discovery records still should.
        const attempts = [entries,
            entries.filter(e => !/:history(:|$)/.test(e.key))];
        for (const attempt of attempts) {
            try {
                this.local.setItem(this.journalKey, JSON.stringify(
                    { version: JOURNAL_VERSION, entries: attempt } satisfies JournalFile));
                this.journalWritten = true;
                if (attempt.length < entries.length) {
                    this.log.warn('Pilot store: the unload journal left out '
                        + 'a history to fit in localStorage.');
                }
                return;
            } catch {
                // Try the smaller journal.
            }
        }
        this.log.error('Pilot store: could not journal pending writes '
            + '(localStorage is full); they may be lost if the tab closes '
            + 'before they commit.');
    }

    private removeJournal(): void {
        try {
            this.local.removeItem(this.journalKey);
        } catch {
            // Replayed (and dropped) at the next load: its entries are
            // committed, so the sequence check skips them.
        }
        this.journalWritten = false;
    }

    private localKeys(): string[] {
        const keys: string[] = [];
        for (let i = 0; i < this.local.length; i++) {
            const key = this.local.key(i);
            if (key !== null) {
                keys.push(key);
            }
        }
        return keys;
    }

    /** Replays every tab's leftover unload journal. */
    private async replayJournals(): Promise<void> {
        for (const journalKey of this.localKeys()) {
            if (!journalKey.startsWith(JOURNAL_KEY_PREFIX)) {
                continue;
            }
            const raw = this.local.getItem(journalKey);
            let journal: JournalFile | undefined;
            try {
                journal = raw == null ? undefined : JSON.parse(raw) as JournalFile;
            } catch {
                journal = undefined;
            }
            const writes = (journal?.version === JOURNAL_VERSION
                && Array.isArray(journal.entries) ? journal.entries : [])
                .filter(w => w && typeof w.key === 'string'
                    && isPilotDataKey(w.key) && typeof w.seq === 'number'
                    && (typeof w.value === 'string' || w.value === null))
                .filter(w => (this.known.get(w.key)?.seq ?? -Infinity) < w.seq);
            if (raw != null && journal === undefined) {
                this.log.error(`Pilot store: unreadable journal '${journalKey}' `
                    + 'left in place.');
                continue;
            }
            try {
                if (writes.length > 0) {
                    await this.backend.write(writes);
                    for (const write of writes) {
                        this.adopt(write.key, write);
                    }
                    this.log.info(`Pilot store: replayed ${writes.length} `
                        + `write(s) a closed tab left in '${journalKey}'.`);
                }
                this.local.removeItem(journalKey);
            } catch (e) {
                // Left for the next load; nothing lost.
                this.log.error(`Pilot store: could not replay '${journalKey}'.`, e);
            }
        }
    }

    /**
     * Moves every pilot key still in localStorage into the database, one
     * transaction per key, deciding conflicts as the header says; anything
     * that fails stays resident.
     */
    private async migrateFromLocalStorage(): Promise<void> {
        const marks = this.residentMarks();
        for (const key of this.localKeys()) {
            if (!isPilotDataKey(key)) {
                continue;
            }
            const value = this.local.getItem(key);
            if (value == null) {
                continue;
            }
            const stored = this.known.get(key);
            const seq = Math.max(this.nextSeq(), (stored?.seq ?? 0) + 1);
            this.lastSeq = seq;
            // What the key ends up holding, and what is kept aside.
            let final: string | null = value;
            const writes: StoreWrite[] = [];
            let contested = false;
            const backup = (loser: string) => writes.push({
                key: this.freeBackupKey(key, seq, contested), seq, value: loser,
            });
            if (!stored || stored.value === value) {
                if (!stored) {
                    writes.push({ key, seq, value });
                }
            } else if ((marks[key] ?? -Infinity) > stored.seq) {
                // Written here by a new-build tab after the database copy:
                // the stamp proves the stored copy older, so no backup.
                writes.push({ key, seq, value });
            } else if (stored.value === null) {
                final = null; // A deleted pilot stays deleted.
                backup(value);
            } else {
                const resolution = resolveConflict(key, value, stored.value);
                if (resolution.winner === 'local') {
                    writes.push({ key, seq, value });
                    backup(stored.value);
                } else if (resolution.winner === 'stored') {
                    final = stored.value;
                    contested = resolution.contested;
                    backup(value);
                } else {
                    final = resolution.value;
                    if (final !== stored.value) {
                        writes.push({ key, seq, value: final });
                    }
                }
            }
            if (!await this.writeVerified(key, writes)) {
                this.resident.add(key);
                continue;
            }
            // Single-threaded from here to the remove: nothing in this tab
            // can write between the compare and the removal.
            if (this.local.getItem(key) !== value) {
                this.resident.add(key);
                this.log.warn(`Pilot store: '${key}' changed while it was `
                    + 'copied; it stays in localStorage until the next load.');
                continue;
            }
            for (const write of writes) {
                if (isSideKey(write.key)) {
                    this.side.set(write.key, write.seq);
                } else {
                    this.adopt(write.key, write);
                }
            }
            try {
                this.local.removeItem(key);
            } catch {
                this.resident.add(key);
                continue;
            }
            if (!this.inUseMarked) {
                this.markInUse();
            }
            if (marks[key] !== undefined) {
                this.stampResident(key, undefined);
            }
            const kept = writes.find(w => w.key !== key)?.key;
            if (final !== value && contested) {
                this.log.warn(`Pilot store: localStorage's '${key}' might be `
                    + 'the newer copy, but nothing proves it, so the stored '
                    + `copy stays. It is kept at '${kept}'; the Open Pilot `
                    + 'dialog can restore it.');
            } else if (final !== value) {
                this.log.warn(`Pilot store: localStorage's '${key}' did not `
                    + 'replace the newer stored copy; it is kept at '
                    + `'${kept ?? '(merged in)'}'.`);
            } else if (kept) {
                this.log.warn(`Pilot store: '${key}' from localStorage replaced `
                    + `the stored copy, which is kept at '${kept}'.`);
            }
            this.migratedKeys.push(key);
            await this.trimBackups(key);
            // Every write, and the key's final state: a tab still holding
            // this key in localStorage reads it from memory from now on.
            const current = this.known.get(key);
            this.broadcast([...writes.filter(w => w.key !== key),
                { key, seq: current?.seq ?? seq, value: current?.value ?? null }]);
        }
        if (this.migratedKeys.length > 0) {
            this.log.info(`Pilot store: moved ${this.migratedKeys.length} pilot `
                + 'key(s) from localStorage to IndexedDB.');
        }
    }

    /** Writes `writes` in one transaction and reads each back. */
    private async writeVerified(key: string, writes: readonly StoreWrite[]):
        Promise<boolean> {
        if (writes.length === 0) {
            return true;
        }
        try {
            await this.backend.write(writes);
            for (const write of writes) {
                const back = await this.backend.read(write.key);
                if (back?.value !== write.value) {
                    this.log.error(`Pilot store: '${write.key}' read back from `
                        + `IndexedDB differently; '${key}' stays in localStorage.`);
                    return false;
                }
            }
            return true;
        } catch (e) {
            this.log.error(`Pilot store: could not copy '${key}' to `
                + 'IndexedDB; it stays in localStorage.', e);
            return false;
        }
    }

    private freeBackupKey(key: string, seq: number, contested: boolean):
        string {
        let n = Math.floor(seq);
        while (this.side.has(backupKeyFor(key, n, false))
            || this.side.has(backupKeyFor(key, n, true))) {
            n++;
        }
        return backupKeyFor(key, n, contested);
    }

    /**
     * The backups of `key` (not of its sub-keys), newest first. (An earlier
     * build can leave one with a fraction in its key.)
     */
    private backupsOf(key: string): string[] {
        const prefix = `${key}:backup:`;
        return [...this.side.keys()]
            .filter(k => k.startsWith(prefix)
                && /^\d+(\.\d+)?(:contested)?$/.test(k.slice(prefix.length)))
            .sort((a, b) => this.side.get(b)! - this.side.get(a)!
                || (b < a ? -1 : 1));
    }

    /** Deletes all but the newest {@link MAX_BACKUPS_PER_KEY} of `key`. */
    private async trimBackups(key: string): Promise<void> {
        const extra = this.backupsOf(key).slice(MAX_BACKUPS_PER_KEY);
        if (extra.length === 0) {
            return;
        }
        try {
            await this.backend.remove(extra);
            for (const k of extra) {
                this.side.delete(k);
            }
        } catch (e) {
            this.log.warn(`Pilot store: could not drop old backups of '${key}'.`, e);
        }
    }

    // -----------------------------------------------------------------
    // Side records: backups, restore, whole-pilot delete.
    // -----------------------------------------------------------------

    /** Reads a side record (a backup) from the database, on demand. */
    async readSide(key: string): Promise<string | undefined> {
        if (!this.side.has(key)) {
            return undefined;
        }
        return (await this.backend.read(key))?.value;
    }

    /**
     * The records of `keys` in the database, at one moment. What this page
     * has queued is not in it before a {@link flush}.
     */
    readTogether(keys: readonly string[]): Promise<Map<string, string | undefined>> {
        return this.backend.readTogether(keys);
    }

    /** The same for every record whose key begins with `prefix`. */
    readUnder(prefix: string): Promise<Map<string, string | undefined>> {
        return this.backend.readUnder(prefix);
    }

    /**
     * Adds the side record `prefix`, or if it is to be `numbered`, one of a
     * number above all that `<prefix><number>` has in the database: the time
     * in ms, or more if the clock has gone back. Undefined if there is one of
     * that name already: nothing is ever overwritten. Rejects if it cannot be
     * written, and then it is not there.
     */
    async addSide(prefix: string, numbered: boolean, value: string,
        signal?: AbortSignal): Promise<string | undefined> {
        if (!isSideKey(prefix) || !isPilotDataKey(prefix)) {
            throw new Error(`'${prefix}' is no side record's key`);
        }
        this.checkRoom(prefix, value);
        // Whole: the build before ours reads no other names. Between two tabs of one ms
        // the transaction decides, in which each sees the other's name.
        const now = Math.floor(this.nextSeq());
        const name: SideName = there => {
            if (!numbered) {
                return { key: prefix, seq: now };
            }
            const seq = there.map(key => sideNumber(key.slice(prefix.length)) ?? 0)
                .reduce((most, n) => n >= most ? Math.floor(n) + 1 : most, now);
            return { key: `${prefix}${seq}`, seq };
        };
        let added: { key: string, seq: number } | undefined;
        try {
            added = await this.backend.add(prefix, name, value, signal);
        } catch (e) {
            if (!isQuotaError(e)) {
                throw e;
            }
            await this.refreshEstimate(true);
            throw new StorageFullError('indexedDB', this.estimate?.usage,
                this.estimate?.quota, e);
        }
        if (!added) {
            return undefined;
        }
        this.lastSeq = Math.max(this.lastSeq, added.seq);
        this.side.set(added.key, added.seq);
        // (The other tabs list it. They have no use for the value.)
        this.broadcast([{ ...added, value: '' }]);
        return added.key;
    }

    /**
     * Pilots that were deleted and of which this page still knows a record:
     * their save keys, each with the keys of what is left. Deleted means that
     * the save's own deletion is on record. A pilot that localStorage names
     * anywhere (any scenario's list, a list that cannot be read, a journal) is
     * never among them, nor is the one of the bare save key, which a later
     * pilot may get again.
     */
    leftOfDeleted(): Map<string, string[]> {
        const left = new Map<string, string[]>();
        for (const key of [...this.side.keys(), ...[...this.known]
            .filter(([, entry]) => entry.value !== null).map(([k]) => k)]) {
            const pilot = pilotFamilyOf(key);
            if (pilot?.startsWith('novajs:save:pilot-')
                && this.known.get(pilot)?.value === null) {
                left.set(pilot, [...left.get(pilot) ?? [], key]);
            }
        }
        if (left.size > 0) {
            const local = this.localKeys()
                .map(key => `${key}\n${this.local.getItem(key)}`).join('\n');
            for (const pilot of [...left.keys()].filter(key => local.includes(key))) {
                left.delete(pilot);
            }
        }
        return left;
    }

    /** Deletes side records. Rejects if the database will not. */
    async removeSide(keys: readonly string[]): Promise<void> {
        if (keys.some(key => !isSideKey(key))) {
            throw new Error('Only side records are removed like this');
        }
        await this.backend.remove(keys);
        for (const key of keys) {
            this.side.delete(key);
        }
        this.broadcast(keys.map(key => ({ key, seq: this.nextSeq(), value: null })));
    }

    /** About when a side record was made (its number, in ms since the epoch);
     * undefined: this page knows of none. */
    sideAt(key: string): number | undefined {
        return this.side.get(key);
    }

    /** Every side record key (backups, undecodable), for diagnostics. */
    sideKeys(): string[] {
        return [...this.side.keys()];
    }

    /**
     * The contested backups of the save at `saveKey`, newest first: copies
     * that lost a migration only on a tie and might be the player's real
     * progress (the header).
     */
    contestedBackups(saveKey: string): ContestedBackup[] {
        return this.backupsOf(saveKey)
            .filter(k => k.endsWith(CONTESTED_SUFFIX))
            .map(k => ({ key: k, at: this.side.get(k)! }));
    }

    /**
     * Makes the backup at `backupKey` its key's live value again. The
     * value it replaces is kept as a contested backup in turn, so the
     * player can swap back. Resolves false when the backup is gone.
     */
    async restoreBackup(backupKey: string): Promise<boolean> {
        const at = backupKey.indexOf(':backup:');
        const value = at < 0 ? undefined : await this.readSide(backupKey);
        if (value === undefined) {
            return false;
        }
        const key = backupKey.slice(0, at);
        const current = this.getItem(key);
        if (current !== null && current !== value) {
            const seq = this.nextSeq();
            const aside = this.freeBackupKey(key, seq, true);
            await this.backend.write([{ key: aside, seq, value: current }]);
            this.side.set(aside, seq);
        }
        this.setItem(key, value);
        await this.flush();
        await this.backend.remove([backupKey]);
        this.side.delete(backupKey);
        await this.trimBackups(key);
        this.log.info(`Pilot store: restored '${key}' from '${backupKey}'.`);
        return true;
    }

    /**
     * Deletes every key of the pilot whose save key is `saveKey`: the save
     * and everything beside it, backups and undecodable records included.
     */
    async removeFamily(saveKey: string): Promise<void> {
        for (const key of [...this.known.keys(), ...this.resident]) {
            if (pilotFamilyOf(key) === saveKey) {
                this.removeItem(key);
            }
        }
        const side = [...this.side.keys()]
            .filter(k => pilotFamilyOf(k) === saveKey);
        if (side.length > 0) {
            try {
                await this.backend.remove(side);
                for (const k of side) {
                    this.side.delete(k);
                }
            } catch (e) {
                this.log.warn(`Pilot store: could not delete the backups of `
                    + `'${saveKey}'.`, e);
            }
        }
        await this.flush();
    }

    private residentMarks(): Record<string, number> {
        try {
            const parsed: unknown = JSON.parse(
                this.local.getItem(RESIDENT_MARKS_KEY) ?? '{}');
            return typeof parsed === 'object' && parsed !== null
                ? parsed as Record<string, number> : {};
        } catch {
            return {};
        }
    }

    /** Records (or, with undefined, forgets) that this build wrote `key`. */
    private stampResident(key: string, seq: number | undefined): void {
        const marks = this.residentMarks();
        if (seq === undefined) {
            if (!(key in marks)) {
                return;
            }
            delete marks[key];
        } else {
            marks[key] = seq;
        }
        try {
            if (Object.keys(marks).length === 0) {
                this.local.removeItem(RESIDENT_MARKS_KEY);
            } else {
                this.local.setItem(RESIDENT_MARKS_KEY, JSON.stringify(marks));
            }
        } catch {
            // Without the stamp, the content rule decides at the next load
            // (and keeps the loser as a backup).
        }
    }

    private markInUse(): void {
        const key = this.options.inUseKey;
        if (!key || this.inUseMarked) {
            return;
        }
        try {
            this.local.setItem(key, '1');
            this.inUseMarked = true;
        } catch {
            // Full: retried right after the first key leaves localStorage.
        }
    }

    private writeDeferred(): void {
        const deferredKey = `${JOURNAL_KEY_PREFIX}deferred:${this.options.tabId}`;
        try {
            this.local.setItem(deferredKey, JSON.stringify({
                version: JOURNAL_VERSION, entries: [...this.deferred.values()],
            } satisfies JournalFile));
        } catch (e) {
            this.log.error('Pilot store: could not journal a refused delete; '
                + 'the deleted data may come back at the next load.', e);
        }
    }

    private async refreshEstimate(force: boolean): Promise<void> {
        const manager = this.options.storageManager;
        if (!manager?.estimate || (!force && this.now() - this.estimateAt < 5000)) {
            return;
        }
        this.estimateAt = this.now();
        try {
            const { usage, quota } = await manager.estimate();
            if (typeof usage === 'number' && typeof quota === 'number'
                && quota > 0) {
                this.estimate = { usage, quota };
            }
        } catch {
            // No estimate; the room check is skipped.
        }
    }

    /**
     * Asks the browser to keep the site's storage (persist()) the first
     * time a pilot is written in a page load: then the request is
     * about the player's data, not a prompt on arrival. Chrome answers
     * silently; Firefox may show one prompt. The answer is recorded, and a
     * refusal is not asked again for {@link PERSIST_RETRY_MS}.
     */
    private requestPersistence(): void {
        if (this.persistRequested) {
            return;
        }
        this.persistRequested = true;
        const manager = this.options.storageManager;
        if (!manager?.persist) {
            return;
        }
        void (async () => {
            try {
                if (await manager.persisted?.()) {
                    this.persisted = true;
                    return;
                }
                let record: { granted?: unknown, at?: unknown } | undefined;
                try {
                    record = JSON.parse(this.local.getItem(PERSIST_RECORD_KEY)
                        ?? 'null') ?? undefined;
                } catch {
                    record = undefined;
                }
                if (record && record.granted === false
                    && typeof record.at === 'number'
                    && this.now() - record.at < PERSIST_RETRY_MS) {
                    this.persisted = false;
                    return;
                }
                const granted = await manager.persist!();
                this.persisted = granted;
                try {
                    this.local.setItem(PERSIST_RECORD_KEY,
                        JSON.stringify({ granted, at: this.now() }));
                } catch {
                    // Asked again next page load; harmless.
                }
                this.log.info(`Pilot store: persistent storage ${granted
                    ? 'granted' : 'not granted'}.`);
            } catch (e) {
                this.log.warn('Pilot store: persist() failed', e);
            }
        })();
    }
}

let current: PilotStore | undefined;

/** Records the page's open store (pilot_store_browser.ts). */
export function setCurrentPilotStore(store: PilotStore | undefined): void {
    current = store;
}

/** The page's open store, if IndexedDB opened. */
export function currentPilotStore(): PilotStore | undefined {
    return current;
}

/**
 * The reason a write of a new pilot (`what`: "imported pilot", "copy")
 * shows when storage is full: says WHICH storage is full and, when the
 * browser reports it, how much is in use of how much.
 */
export function storageFullReason(what: string, error: unknown,
    store: PilotStore | undefined = current): string {
    const estimate = error instanceof StorageFullError
        && error.usage !== undefined && error.quota !== undefined
        ? { usage: error.usage, quota: error.quota }
        : store?.lastEstimate();
    const tail = ' Delete or export a pilot to make room, then try again.';
    const head = `There is not enough browser storage for the ${what}`;
    if (error instanceof StorageFullError && error.store === 'indexedDB') {
        if (error.original !== undefined && estimate
            && estimate.usage < 0.9 * estimate.quota) {
            return `${head}: the browser refused it, though NovaJS is using only `
                + `${formatBytes(estimate.usage)} of the ${formatBytes(estimate.quota)} `
                + 'it is allowed. The disk may be full.' + tail;
        }
        const used = estimate
            ? `: NovaJS is using ${formatBytes(estimate.usage)} of the `
            + `${formatBytes(estimate.quota)} this browser allows it.`
            : ': the browser\'s storage quota for NovaJS is used up.';
        return head + used + tail;
    }
    const overall = estimate
        ? ` (the site is using ${formatBytes(estimate.usage)} of `
        + `${formatBytes(estimate.quota)} overall)` : '';
    if (store) {
        return `${head}: the browser's localStorage, which holds the pilot `
            + `list and settings and is capped at about 5 MB, is full${overall}.`
            + tail;
    }
    return `${head}: this browser did not let NovaJS use IndexedDB, so pilots `
        + `are kept in localStorage, which is capped at about 5 MB${overall}.`
        + tail;
}
