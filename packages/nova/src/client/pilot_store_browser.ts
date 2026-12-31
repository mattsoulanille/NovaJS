/**
 * The pilot store's browser half: the IndexedDB backend, the value codec,
 * and the one call browser.ts makes at page start
 * ({@link installBrowserPilotStore}). The store itself, and why it
 * exists, is client/pilot_store.ts.
 */

import {
    installClientStorage, KeyValueStorage, pageLocalStorage,
} from './client_storage.js';
import {
    BackendContents, ChannelLike, isPilotDataKey, isSideKey, PilotStore,
    PilotStoreBackend,
    setCurrentPilotStore, SideName, StoreWrite, SureWrite,
} from './pilot_store.js';

const DB_NAME = 'novajs';
const DB_VERSION = 1;
const OBJECT_STORE = 'pilotData';
const CHANNEL_NAME = 'novajs-pilot-store';
const LOCK_NAME = 'novajs-pilot-store-open';
/**
 * Set in localStorage once this browser has opened the pilot store: from
 * then on pilots live in IndexedDB, and a page that cannot open it must
 * not quietly start new saves in localStorage (pilot_store.ts treats a
 * localStorage copy as the newest one, so those would replace the real
 * pilots at the next good load).
 */
export const STORE_IN_USE_KEY = 'novajs:pilotstore:inUse';
/**
 * How long to wait for IndexedDB to open before trying once more, and then
 * giving up on it.
 */
const OPEN_TIMEOUT_MS = 8000;
/** How long to wait for another tab's migration before going without it. */
const LOCK_TIMEOUT_MS = 15000;
/** Where an undecodable record is moved: `<key>:undecodable:<time>`. */
const UNDECODABLE_INFIX = ':undecodable:';
/** How long PilotStore.open (lock wait, load, migration) may take. */
const STORE_OPEN_TIMEOUT_MS = 30000;
/** Values shorter than this are stored as they are (gzip would not pay). */
const COMPRESS_MIN_CHARS = 1024;

// ---------------------------------------------------------------------------
// The codec.
// ---------------------------------------------------------------------------

/** How one value is stored. 'deleted' is a delete's marker (no data). */
export type EncodedValue =
    | { enc: 'gzip', data: Uint8Array }
    | { enc: 'plain', data: string }
    | { enc: 'deleted' };

/**
 * Whether `text` survives UTF-8 (no unpaired surrogate). JSON.stringify
 * never produces one, but a quarantined raw value could hold anything,
 * and such a value is stored uncompressed rather than altered.
 */
export function isWellFormed(text: string): boolean {
    // A loop, not a lookbehind regex: Safari before 16.4 cannot even
    // parse one, which would take the whole bundle down.
    for (let i = 0; i < text.length; i++) {
        const unit = text.charCodeAt(i);
        if (unit >= 0xD800 && unit <= 0xDBFF) {
            const next = text.charCodeAt(i + 1);
            if (!(next >= 0xDC00 && next <= 0xDFFF)) {
                return false;
            }
            i++;
        } else if (unit >= 0xDC00 && unit <= 0xDFFF) {
            return false;
        }
    }
    return true;
}

async function pipeBytes(bytes: Uint8Array,
    transform: GenericTransformStream): Promise<Uint8Array> {
    const stream = new Blob([bytes as Uint8Array<ArrayBuffer>]).stream()
        .pipeThrough(transform as unknown as ReadableWritablePair<Uint8Array, Uint8Array>);
    return new Uint8Array(await new Response(stream).arrayBuffer());
}

/**
 * Encodes a stored string: gzip (CompressionStream) for anything sizeable,
 * else as it is. {@link decodeValue} returns exactly `value`.
 */
export async function encodeValue(value: string): Promise<EncodedValue> {
    if (value.length >= COMPRESS_MIN_CHARS
        && typeof CompressionStream !== 'undefined' && isWellFormed(value)) {
        try {
            return {
                enc: 'gzip',
                data: await pipeBytes(new TextEncoder().encode(value),
                    new CompressionStream('gzip')),
            };
        } catch {
            // Stored plain instead.
        }
    }
    return { enc: 'plain', data: value };
}

/** Decodes what {@link encodeValue} made (null for a delete marker). */
export async function decodeValue(stored: { enc?: unknown, data?: unknown }):
    Promise<string | null> {
    if (stored.enc === 'deleted') {
        return null;
    }
    if (stored.enc === 'plain' && typeof stored.data === 'string') {
        return stored.data;
    }
    if (stored.enc === 'gzip' && (stored.data instanceof Uint8Array
        || stored.data instanceof ArrayBuffer)) {
        const bytes = await pipeBytes(new Uint8Array(stored.data),
            new DecompressionStream('gzip'));
        // ignoreBOM: a value that STARTS with U+FEFF keeps it.
        return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
            .decode(bytes);
    }
    throw new Error(`Unknown stored encoding '${String(stored.enc)}'.`);
}

// ---------------------------------------------------------------------------
// The IndexedDB backend.
// ---------------------------------------------------------------------------

interface StoredRecord {
    key: string;
    seq: number;
    enc: EncodedValue['enc'];
    data?: Uint8Array | string;
}

function requestPromise<T>(request: IDBRequest<T>): Promise<T> {
    return new Promise((resolve, reject) => {
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
    });
}

function transactionDone(tx: IDBTransaction): Promise<void> {
    return new Promise((resolve, reject) => {
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error ?? new Error('Transaction aborted.'));
        tx.onabort = () => reject(tx.error ?? new Error('Transaction aborted.'));
    });
}

const keysUnder = (prefix: string) => IDBKeyRange.bound(prefix, `${prefix}\uffff`);

export class IndexedDbPilotBackend implements PilotStoreBackend {
    private constructor(private readonly db: IDBDatabase) {
        // Another tab upgrading the schema: step aside rather than block it.
        db.onversionchange = () => db.close();
    }

    static open(factory: IDBFactory = indexedDB):
        Promise<IndexedDbPilotBackend> {
        return new Promise((resolve, reject) => {
            const request = factory.open(DB_NAME, DB_VERSION);
            request.onupgradeneeded = () => {
                const db = request.result;
                if (!db.objectStoreNames.contains(OBJECT_STORE)) {
                    db.createObjectStore(OBJECT_STORE, { keyPath: 'key' });
                }
            };
            request.onsuccess = () =>
                resolve(new IndexedDbPilotBackend(request.result));
            request.onerror = () => reject(request.error);
        });
    }

    async loadAll(): Promise<BackendContents> {
        const tx = this.db.transaction(OBJECT_STORE, 'readonly');
        const rows = await requestPromise(
            tx.objectStore(OBJECT_STORE).getAll()) as StoredRecord[];
        const records = new Map<string, { seq: number, value: string | null }>();
        const side = new Map<string, number>();
        const bad: StoredRecord[] = [];
        for (const row of rows) {
            if (isSideKey(row.key)) {
                // Backups and set-aside records: listed, never decoded.
                side.set(row.key, row.seq);
                continue;
            }
            try {
                records.set(row.key,
                    { seq: row.seq, value: await decodeValue(row) });
            } catch {
                bad.push(row);
            }
        }
        // Move what cannot be decoded aside, raw, so no write lands on it.
        const unreadable: { key: string, movedTo: string }[] = [];
        if (bad.length > 0) {
            const moveTx = this.db.transaction(OBJECT_STORE, 'readwrite',
                { durability: 'strict' });
            const done = transactionDone(moveTx);
            const objects = moveTx.objectStore(OBJECT_STORE);
            const at = Date.now();
            for (const row of bad) {
                const movedTo = `${row.key}${UNDECODABLE_INFIX}${at}`;
                objects.put({ ...row, key: movedTo });
                objects.delete(row.key);
                unreadable.push({ key: row.key, movedTo });
                side.set(movedTo, row.seq);
            }
            await done;
        }
        return { records, unreadable, side };
    }

    async write(writes: readonly StoreWrite[], sure?: SureWrite):
        Promise<void> {
        // Encode BEFORE opening the transaction: an IndexedDB transaction
        // commits itself once it is idle, so it cannot wait on gzip.
        const packed: Promise<StoredRecord[]> = Promise.all(writes.map(
            async write => ({
                key: write.key,
                seq: write.seq,
                ...(write.value === null ? { enc: 'deleted' as const }
                    : await encodeValue(write.value)),
            })));
        const rows = await (sure?.pause(packed) ?? packed);
        if (sure && !sure.wanted()) {
            throw new Error('Written again since, or given up.');
        }
        // 'strict': the write is on disk when it reports complete — the
        // save a player just made must survive a crash right after.
        const tx = this.db.transaction(OBJECT_STORE, 'readwrite',
            { durability: 'strict' });
        const done = transactionDone(tx);
        const abort = () => {
            try {
                tx.abort();
            } catch {
                // Too late: it is completing, or has.
            }
        };
        sure?.signal.addEventListener('abort', abort);
        const objects = tx.objectStore(OBJECT_STORE);
        const newest: StoredRecord[] = [];
        let unanswered = rows.length;
        for (const row of rows) {
            const existing = objects.get(row.key);
            existing.onsuccess = () => {
                const stored = existing.result as StoredRecord | undefined;
                // Never replace a newer write (pilot_store.ts header).
                if (!stored || stored.seq <= row.seq) {
                    newest.push(row);
                }
                if (--unanswered > 0) {
                    return;
                }
                if (sure && (newest.length < rows.length || !sure.wanted())) {
                    abort();
                    return;
                }
                for (const each of newest) {
                    objects.put(each);
                }
            };
        }
        await done;
    }

    async read(key: string, sure?: SureWrite):
        Promise<{ seq: number, value: string } | undefined> {
        const tx = this.db.transaction(OBJECT_STORE, 'readonly');
        const row = await requestPromise(
            tx.objectStore(OBJECT_STORE).get(key)) as StoredRecord | undefined;
        if (!row) {
            return undefined;
        }
        const unpacked = decodeValue(row);
        const value = await (sure?.pause(unpacked) ?? unpacked);
        return value === null ? undefined : { seq: row.seq, value };
    }

    async readTogether(keys: readonly string[]):
        Promise<Map<string, string | undefined>> {
        const objects = this.db.transaction(OBJECT_STORE, 'readonly')
            .objectStore(OBJECT_STORE);
        return this.decoded(await Promise.all(keys.map(key => requestPromise(
            objects.get(key)) as Promise<StoredRecord | undefined>)));
    }

    async readUnder(prefix: string): Promise<Map<string, string | undefined>> {
        return this.decoded(await requestPromise(
            this.db.transaction(OBJECT_STORE, 'readonly').objectStore(OBJECT_STORE)
                .getAll(keysUnder(prefix))) as StoredRecord[]);
    }

    private async decoded(rows: readonly (StoredRecord | undefined)[]):
        Promise<Map<string, string | undefined>> {
        const found = new Map<string, string | undefined>();
        for (const row of rows) {
            if (!row) {
                continue;
            }
            let value: string | null | undefined;
            try {
                value = await decodeValue(row);
            } catch {
                value = undefined;
            }
            if (value !== null) {
                found.set(row.key, value);
            }
        }
        return found;
    }

    async add(prefix: string, name: SideName, value: string,
        signal?: AbortSignal): Promise<{ key: string, seq: number } | undefined> {
        // (Before the transaction, as in write.)
        const encoded = await encodeValue(value);
        signal?.throwIfAborted();
        const tx = this.db.transaction(OBJECT_STORE, 'readwrite',
            { durability: 'strict' });
        const done = transactionDone(tx);
        const abort = () => {
            try {
                tx.abort();
            } catch {
                // Over already, one way or the other: `done` says which.
            }
        };
        signal?.addEventListener('abort', abort);
        try {
            const objects = tx.objectStore(OBJECT_STORE);
            let added: { key: string, seq: number } | undefined;
            const there = objects.getAllKeys(keysUnder(prefix));
            there.onsuccess = () => {
                const keys = there.result as string[];
                const named = name(keys);
                if (!keys.includes(named.key)) {
                    objects.put({ ...named, ...encoded });
                    added = named;
                }
            };
            await done;
            return added;
        } finally {
            signal?.removeEventListener('abort', abort);
        }
    }

    async remove(keys: readonly string[]): Promise<void> {
        const tx = this.db.transaction(OBJECT_STORE, 'readwrite',
            { durability: 'strict' });
        const done = transactionDone(tx);
        const objects = tx.objectStore(OBJECT_STORE);
        for (const key of keys) {
            objects.delete(key);
        }
        await done;
    }

    close(): void {
        this.db.close();
    }
}

// ---------------------------------------------------------------------------
// Page start.
// ---------------------------------------------------------------------------

function timeout<T>(promise: Promise<T>, ms: number, what: string): Promise<T> {
    return new Promise((resolve, reject) => {
        const timer = setTimeout(
            () => reject(new Error(`${what} timed out after ${ms} ms.`)), ms);
        promise.then(value => {
            clearTimeout(timer);
            resolve(value);
        }, error => {
            clearTimeout(timer);
            reject(error);
        });
    });
}

function tabId(): string {
    try {
        if (typeof crypto !== 'undefined' && crypto.randomUUID) {
            return crypto.randomUUID();
        }
    } catch {
        // Fall through.
    }
    return `${Date.now().toString(36)}-${performance.now().toString(36)}`;
}

/** Runs `fn` under the cross-tab lock, or without it if none is to be had. */
async function withOpenLock<T>(fn: (locked: boolean) => Promise<T>):
    Promise<T> {
    const locks = typeof navigator !== 'undefined' ? navigator.locks : undefined;
    if (!locks?.request || typeof AbortSignal?.timeout !== 'function') {
        return fn(false);
    }
    let ran = false;
    try {
        return await locks.request(LOCK_NAME,
            { signal: AbortSignal.timeout(LOCK_TIMEOUT_MS) }, () => {
                ran = true;
                return fn(true);
            });
    } catch (e) {
        if (ran) {
            throw e;
        }
        // Another tab has held the lock for a long time (or locks are
        // broken): the sequence checks keep a lock-free open safe.
        console.warn('Pilot store: opening without the cross-tab lock.', e);
        return fn(false);
    }
}

/**
 * A storage that refuses pilot writes: what the page runs on when this
 * browser's pilots are in IndexedDB but IndexedDB will not open now.
 * Pilot reads come back empty; writes throw (and are logged by the
 * callers), so nothing new is written where it would later replace the
 * real pilots. Everything else is plain localStorage.
 */
function pilotDataUnavailable(local: Storage): KeyValueStorage {
    const refuse = () => {
        throw new Error('Pilot storage (IndexedDB) is unavailable; '
            + 'not saving.');
    };
    return {
        getItem: key => isPilotDataKey(key) ? null : local.getItem(key),
        setItem: (key, value) => isPilotDataKey(key)
            ? refuse() : local.setItem(key, value),
        removeItem: key => isPilotDataKey(key)
            ? refuse() : local.removeItem(key),
    };
}

declare global {
    interface Window {
        /**
         * Console handle on the pilot store: status() and flush(), and
         * getItem/setItem through the store itself (what the headless
         * scripts read and seed a pilot's save with:
         * scripts/lib/pilot_save.mjs).
         */
        novaPilotStore?: {
            status: () => ReturnType<PilotStore['status']>,
            flush: () => Promise<void>,
            getItem: (key: string) => string | null,
            setItem: (key: string, value: string) => void,
        };
    }
}

/** Whether this browser's pilots have (begun to) move to IndexedDB. */
function storeInUse(local: Storage): boolean {
    try {
        return local.getItem(STORE_IN_USE_KEY) !== null;
    } catch {
        return false;
    }
}

/**
 * The page cannot use the store. On a browser that never used it, plain
 * localStorage is exactly right. On one whose pilots are (partly) in
 * IndexedDB, it is not: pilot writes are refused for this page load and
 * the player is told.
 */
function fallBack(local: Storage, why: string, error: unknown,
    migrationBegan = false): undefined {
    if (!migrationBegan && !storeInUse(local)) {
        console.warn(`Pilot store: ${why}; pilots stay in localStorage `
            + '(about 5 MB).', error);
        return undefined;
    }
    console.error(`Pilot store: ${why}, and this browser keeps its pilots `
        + 'in IndexedDB. Saving is off for this page load.', error);
    installClientStorage(pilotDataUnavailable(local));
    try {
        window.alert('NovaJS could not open the browser storage that holds '
            + 'your pilots, so they cannot be loaded or saved right now. '
            + 'Nothing has been deleted. Try reloading the page or '
            + 'restarting the browser.');
    } catch {
        // No alert (headless): the console error stands.
    }
    return undefined;
}

/** {@link fallBack}, for the specs. */
export const fallBackWithoutStore = fallBack;

/** Opens IndexedDB, waiting OPEN_TIMEOUT_MS; a late open is closed unused. */
async function openBackendOnce(): Promise<IndexedDbPilotBackend> {
    const opening = IndexedDbPilotBackend.open();
    let gaveUp = false;
    opening.then(late => {
        if (gaveUp) {
            late.close();
        }
    }, () => undefined);
    try {
        return await timeout(opening, OPEN_TIMEOUT_MS, 'Opening IndexedDB');
    } catch (e) {
        gaveUp = true;
        throw e;
    }
}

/**
 * Opens the pilot store and makes it the client's storage. Call (and
 * await) before anything reads a save. Never rejects and never hangs: it
 * settles within about a minute in the worst case (two IndexedDB open
 * attempts, then the store's own load and migration under a timeout).
 * When the store cannot be used, see {@link fallBack}.
 */
export async function installBrowserPilotStore():
    Promise<PilotStore | undefined> {
    const local = pageLocalStorage();
    if (!local) {
        return undefined;
    }
    if (typeof indexedDB === 'undefined') {
        return fallBack(local, 'this browser has no IndexedDB', undefined);
    }
    let backend: IndexedDbPilotBackend;
    try {
        backend = await openBackendOnce();
    } catch (first) {
        console.warn('Pilot store: IndexedDB did not open; trying once more.',
            first);
        try {
            backend = await openBackendOnce();
        } catch (e) {
            return fallBack(local, 'IndexedDB will not open', e);
        }
    }
    let channel: BroadcastChannel | undefined;
    try {
        channel = typeof BroadcastChannel !== 'undefined'
            ? new BroadcastChannel(CHANNEL_NAME) : undefined;
    } catch {
        channel = undefined;
    }
    // Set once this page has given up waiting: the open then stops before
    // migrating (beforeMigrate), so a page that went on without the store
    // never has keys moved out from under it.
    let abandoned = false;
    // Set the moment migration may begin moving keys. The in-use marker
    // cannot always say so: a FULL localStorage cannot take it until the
    // first key has moved.
    let migrationBegan = false;
    let store: PilotStore;
    try {
        store = await timeout(PilotStore.open({
            local,
            backend,
            tabId: tabId(),
            // Structurally a ChannelLike; only its event type is wider.
            channel: channel as unknown as ChannelLike | undefined,
            storageManager: typeof navigator !== 'undefined'
                ? navigator.storage : undefined,
            withLock: withOpenLock,
            inUseKey: STORE_IN_USE_KEY,
            beforeMigrate: () => {
                if (abandoned) {
                    throw new Error('The page stopped waiting for the store.');
                }
                migrationBegan = true;
            },
        }), STORE_OPEN_TIMEOUT_MS, 'Opening the pilot store');
    } catch (e) {
        abandoned = true;
        // The read failed or took too long. If migration had begun (or
        // ever ran, STORE_IN_USE_KEY), fallBack refuses pilot writes: a
        // migration still running keeps moving keys into IndexedDB, and
        // this page must not write pilot keys to localStorage behind it.
        // If it had not begun, it never will (beforeMigrate throws now),
        // nothing left localStorage, and plain localStorage is right.
        channel?.close();
        return fallBack(local, 'IndexedDB could not be read', e,
            migrationBegan);
    }
    setCurrentPilotStore(store);
    installClientStorage(store);
    store.installPageHooks(window, document);
    window.novaPilotStore = {
        status: () => store.status(),
        flush: () => store.flush(),
        getItem: key => store.getItem(key),
        setItem: (key, value) => store.setItem(key, value),
    };
    return store;
}
