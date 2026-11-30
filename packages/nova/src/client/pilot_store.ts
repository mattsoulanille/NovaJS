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
 * pilot key still in localStorage is copied into IndexedDB, read back,
 * compared character for character, and only then removed from
 * localStorage — and only if localStorage still holds the very value that
 * was copied (a write that slipped in meanwhile stays where it is). A key
 * whose copy fails or does not compare equal STAYS in localStorage and
 * keeps being read and written there for the rest of the session (it is
 * "resident"); the next load tries again. A key present in localStorage
 * is always the newest copy of it — the store never writes a pilot key to
 * localStorage except for exactly these resident keys and the write
 * fallback below — so a retry may safely overwrite the database's copy.
 * Running it again (a reload, a second tab) finds nothing left to move.
 *
 * WHEN INDEXEDDB FAILS. If the database cannot be opened at all the store
 * is never installed and the game runs on localStorage exactly as before.
 * If one write fails after it opened, the store retries it alone and then
 * falls back to writing that key to localStorage (resident from then on);
 * if even that fails the error is logged and the value lives on in memory
 * until the next write of the key.
 *
 * EXPORT/IMPORT are untouched: they read and write the same strings
 * through the same calls, and the store gives back exactly the string it
 * was given (the IndexedDB codec, pilot_store_browser.ts, round-trips it
 * or stores it uncompressed).
 *
 * Client-only bookkeeping: the simulation never sees any of this.
 */

import type { KeyValueStorage } from './client_storage.js';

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
const JOURNAL_VERSION = 1;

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
    /** Keys whose stored bytes could not be decoded (left untouched). */
    readonly unreadable: readonly string[];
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
     * Rejects if the transaction fails; then nothing was written.
     */
    write(writes: readonly StoreWrite[]): Promise<void>;
    /** Reads one record back (undefined: absent or deleted). */
    read(key: string): Promise<{ seq: number, value: string } | undefined>;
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
    private draining = false;
    private hiding = false;
    private journalWritten = false;
    private flushWaiters: Array<() => void> = [];
    private estimate: { usage: number, quota: number } | undefined;
    private estimateAt = -Infinity;
    private persistRequested = false;
    private persisted: boolean | undefined;

    private constructor(private readonly options: PilotStoreOptions) {
        this.local = options.local;
        this.backend = options.backend;
        this.now = options.now ?? (() => Date.now());
        this.log = options.log ?? console;
        this.journalKey = `${JOURNAL_KEY_PREFIX}${options.tabId}`;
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
        if (!isPilotDataKey(key) || this.resident.has(key)) {
            this.localSet(key, value);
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
        const wasResident = this.resident.delete(key);
        if (wasResident) {
            this.local.removeItem(key);
        }
        // A resident key may still have a stale copy in the database (a
        // migration that did not compare equal): the delete must reach it
        // too, or the next load would bring that copy back.
        if (wasResident || this.known.get(key)?.value != null
            || this.pending.has(key)) {
            this.queue(key, null);
        }
    }

    /** Resolves once every write made so far has committed (or fallen back). */
    flush(): Promise<void> {
        if (this.pending.size === 0 && !this.draining) {
            return Promise.resolve();
        }
        return new Promise(resolve => this.flushWaiters.push(resolve));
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
        if (report) {
            for (const key of contents.unreadable) {
                this.log.error(`Pilot store: the stored '${key}' could not `
                    + 'be decoded; it is left as it is.');
            }
        }
    }

    private nextSeq(): number {
        this.lastSeq = Math.max(this.now(), this.lastSeq + 1);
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
                const batch: StoreWrite[] = [...this.pending].map(
                    ([key, entry]) => ({ key, seq: entry.seq, value: entry.value }));
                try {
                    await this.backend.write(batch);
                    this.committed(batch);
                } catch (e) {
                    this.log.warn('Pilot store: a batched write failed; '
                        + 'retrying its keys one at a time.', e);
                    for (const write of batch) {
                        await this.writeAlone(write);
                    }
                }
            }
            if (this.journalWritten) {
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
            try {
                this.options.channel?.postMessage(write);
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
        try {
            if (write.value === null) {
                this.local.removeItem(write.key);
            } else {
                this.local.setItem(write.key, write.value);
                this.resident.add(write.key);
            }
        } catch (e) {
            this.log.error(`Pilot store: '${write.key}' could not be saved `
                + 'anywhere (localStorage is full too). It is kept in memory '
                + 'until its next write.', e);
        }
    }

    private writeJournal(): void {
        if (this.pending.size === 0) {
            if (this.journalWritten) {
                this.removeJournal();
            }
            return;
        }
        const entries: StoreWrite[] = [...this.pending].map(
            ([key, entry]) => ({ key, seq: entry.seq, value: entry.value }));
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
     * Copies every pilot key still in localStorage into the database,
     * one by one: write, read back, compare, and only then remove it from
     * localStorage. Anything that fails stays resident (header).
     */
    private async migrateFromLocalStorage(): Promise<void> {
        for (const key of this.localKeys()) {
            if (!isPilotDataKey(key)) {
                continue;
            }
            const value = this.local.getItem(key);
            if (value == null) {
                continue;
            }
            // Newer than anything the database holds for the key: the
            // localStorage copy is the authoritative one (header).
            const seq = Math.max(this.nextSeq(),
                (this.known.get(key)?.seq ?? 0) + 1);
            this.lastSeq = seq;
            let readBack: { seq: number, value: string } | undefined;
            try {
                await this.backend.write([{ key, seq, value }]);
                readBack = await this.backend.read(key);
            } catch (e) {
                this.resident.add(key);
                this.log.error(`Pilot store: could not copy '${key}' to `
                    + 'IndexedDB; it stays in localStorage.', e);
                continue;
            }
            if (readBack?.value !== value) {
                this.resident.add(key);
                this.log.error(`Pilot store: '${key}' read back from IndexedDB `
                    + 'differently; it stays in localStorage.');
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
            this.adopt(key, { seq, value });
            try {
                this.local.removeItem(key);
            } catch {
                // Still in localStorage and so still authoritative: the
                // next load copies it again (idempotent).
                this.resident.add(key);
                continue;
            }
            this.migratedKeys.push(key);
        }
        if (this.migratedKeys.length > 0) {
            this.log.info(`Pilot store: moved ${this.migratedKeys.length} pilot `
                + 'key(s) from localStorage to IndexedDB.');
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
