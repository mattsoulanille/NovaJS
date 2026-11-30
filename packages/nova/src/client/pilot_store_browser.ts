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
    BackendContents, ChannelLike, isPilotDataKey, PilotStore, PilotStoreBackend,
    setCurrentPilotStore, StoreWrite,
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
/** How long to wait for IndexedDB to open before giving up on it. */
const OPEN_TIMEOUT_MS = 8000;
/** How long to wait for another tab's migration before going without it. */
const LOCK_TIMEOUT_MS = 15000;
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
function isWellFormed(text: string): boolean {
    return !/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/
        .test(text);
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
        return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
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
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error ?? new Error('Transaction aborted.'));
    });
}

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
        const unreadable: string[] = [];
        for (const row of rows) {
            try {
                records.set(row.key,
                    { seq: row.seq, value: await decodeValue(row) });
            } catch {
                unreadable.push(row.key);
            }
        }
        return { records, unreadable };
    }

    async write(writes: readonly StoreWrite[]): Promise<void> {
        // Encode BEFORE opening the transaction: an IndexedDB transaction
        // commits itself once it is idle, so it cannot wait on gzip.
        const rows: StoredRecord[] = await Promise.all(writes.map(
            async write => ({
                key: write.key,
                seq: write.seq,
                ...(write.value === null ? { enc: 'deleted' as const }
                    : await encodeValue(write.value)),
            })));
        // 'strict': the write is on disk when it reports complete — the
        // save a player just made must survive a crash right after.
        const tx = this.db.transaction(OBJECT_STORE, 'readwrite',
            { durability: 'strict' });
        const done = transactionDone(tx);
        const objects = tx.objectStore(OBJECT_STORE);
        for (const row of rows) {
            const existing = objects.get(row.key);
            existing.onsuccess = () => {
                const stored = existing.result as StoredRecord | undefined;
                // Never replace a newer write (pilot_store.ts header).
                if (!stored || stored.seq <= row.seq) {
                    objects.put(row);
                }
            };
        }
        await done;
    }

    async read(key: string): Promise<{ seq: number, value: string } | undefined> {
        const tx = this.db.transaction(OBJECT_STORE, 'readonly');
        const row = await requestPromise(
            tx.objectStore(OBJECT_STORE).get(key)) as StoredRecord | undefined;
        if (!row) {
            return undefined;
        }
        const value = await decodeValue(row);
        return value === null ? undefined : { seq: row.seq, value };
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
        /** Console handle on the pilot store: status() and flush(). */
        novaPilotStore?: {
            status: () => ReturnType<PilotStore['status']>,
            flush: () => Promise<void>,
        };
    }
}

/**
 * Opens the pilot store and makes it the client's storage. Call (and
 * await) before anything reads a save. Never rejects: when IndexedDB is
 * unavailable the page keeps plain localStorage, exactly as before the
 * store existed — unless this browser's pilots already moved to
 * IndexedDB, in which case pilot writes are refused for this page load
 * (see {@link pilotDataUnavailable}) and the player is told.
 */
export async function installBrowserPilotStore():
    Promise<PilotStore | undefined> {
    const local = pageLocalStorage();
    if (!local) {
        return undefined;
    }
    let backend: IndexedDbPilotBackend | undefined;
    try {
        if (typeof indexedDB === 'undefined') {
            throw new Error('This browser has no IndexedDB.');
        }
        const opening = IndexedDbPilotBackend.open();
        let gaveUp = false;
        // An open that completes after the timeout is closed, unused.
        opening.then(late => {
            if (gaveUp) {
                late.close();
            }
        }, () => undefined);
        try {
            backend = await timeout(opening, OPEN_TIMEOUT_MS,
                'Opening IndexedDB');
        } catch (e) {
            gaveUp = true;
            throw e;
        }
    } catch (e) {
        backend = undefined;
        let inUse = false;
        try {
            inUse = local.getItem(STORE_IN_USE_KEY) !== null;
        } catch {
            inUse = false;
        }
        if (inUse) {
            console.error('Pilot store: IndexedDB will not open, and this '
                + 'browser keeps its pilots there. Saving is off for this '
                + 'page load.', e);
            installClientStorage(pilotDataUnavailable(local));
            try {
                window.alert('NovaJS could not open the browser storage that '
                    + 'holds your pilots, so they cannot be loaded or saved '
                    + 'right now. Nothing has been deleted. Try reloading the '
                    + 'page or restarting the browser.');
            } catch {
                // No alert (headless): the console error stands.
            }
        } else {
            console.warn('Pilot store: IndexedDB is unavailable; pilots stay '
                + 'in localStorage (about 5 MB).', e);
        }
        return undefined;
    }
    let channel: BroadcastChannel | undefined;
    try {
        channel = typeof BroadcastChannel !== 'undefined'
            ? new BroadcastChannel(CHANNEL_NAME) : undefined;
    } catch {
        channel = undefined;
    }
    let store: PilotStore;
    try {
        store = await PilotStore.open({
            local,
            backend,
            tabId: tabId(),
            // Structurally a ChannelLike; only its event type is wider.
            channel: channel as unknown as ChannelLike | undefined,
            storageManager: typeof navigator !== 'undefined'
                ? navigator.storage : undefined,
            withLock: withOpenLock,
        });
    } catch (e) {
        // The database opened but could not be read. Nothing was moved
        // out of localStorage (migration runs after the read), so the
        // page can safely stay where it is.
        console.error('Pilot store: could not read IndexedDB; pilots stay '
            + 'in localStorage for this page load.', e);
        channel?.close();
        backend.close();
        return undefined;
    }
    try {
        local.setItem(STORE_IN_USE_KEY, '1');
    } catch {
        // Only the unavailable-IndexedDB guard reads it.
    }
    setCurrentPilotStore(store);
    installClientStorage(store);
    store.installPageHooks(window, document);
    window.novaPilotStore = {
        status: () => store.status(),
        flush: () => store.flush(),
    };
    return store;
}
