/**
 * What the browser remembers about the player's own EV Nova folder
 * (docs/byo_data.md), in IndexedDB:
 *
 *   folder   the FileSystemDirectoryHandle the player picked, so a later
 *            visit re-reads the same folder after one permission click
 *            (Chrome keeps handles in IndexedDB; the permission itself
 *            lapses when the last tab of the site closes);
 *   hashes   each file's resource digests keyed by (path, size,
 *            modification time), so a reload with unchanged files computes
 *            the data fingerprint without reading them again.
 *
 * Every call degrades to "nothing remembered" when IndexedDB is not
 * available (a private window): the player picks again, the files are
 * hashed again.
 */
const DB_NAME = 'novajs-byo';
const DB_VERSION = 1;
const HANDLES = 'handles';
const HASHES = 'hashes';
const FOLDER_KEY = 'folder';
const BASE_KEY = 'base';

function openDb(): Promise<IDBDatabase> {
    return new Promise((resolve, reject) => {
        const request = indexedDB.open(DB_NAME, DB_VERSION);
        request.onupgradeneeded = () => {
            const db = request.result;
            if (!db.objectStoreNames.contains(HANDLES)) {
                db.createObjectStore(HANDLES);
            }
            if (!db.objectStoreNames.contains(HASHES)) {
                db.createObjectStore(HASHES);
            }
        };
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
    });
}

async function withStore<T>(store: string, mode: IDBTransactionMode,
    action: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
    const db = await openDb();
    try {
        return await new Promise<T>((resolve, reject) => {
            const transaction = db.transaction(store, mode);
            const request = action(transaction.objectStore(store));
            transaction.oncomplete = () => resolve(request.result);
            transaction.onerror = () => reject(transaction.error);
            transaction.onabort = () => reject(transaction.error);
        });
    } finally {
        db.close();
    }
}

export async function loadSavedFolder(): Promise<FileSystemDirectoryHandle | undefined> {
    try {
        return await withStore<FileSystemDirectoryHandle | undefined>(HANDLES, 'readonly',
            s => s.get(FOLDER_KEY));
    } catch (e) {
        console.warn('Could not read the remembered EV Nova folder:', e);
        return undefined;
    }
}

export async function saveFolder(handle: FileSystemDirectoryHandle): Promise<void> {
    try {
        await withStore(HANDLES, 'readwrite', s => s.put(handle, FOLDER_KEY));
    } catch (e) {
        console.warn('Could not remember the EV Nova folder:', e);
    }
}

/** The base game's Nova Files the player picked once (scenario_library.ts). */
export async function loadSavedBase(): Promise<FileSystemDirectoryHandle | undefined> {
    try {
        return await withStore<FileSystemDirectoryHandle | undefined>(HANDLES, 'readonly',
            s => s.get(BASE_KEY));
    } catch {
        return undefined;
    }
}

export async function saveBase(handle: FileSystemDirectoryHandle): Promise<void> {
    try {
        await withStore(HANDLES, 'readwrite', s => s.put(handle, BASE_KEY));
    } catch (e) {
        console.warn('Could not remember the base Nova Files:', e);
    }
}

export async function forgetFolder(): Promise<void> {
    try {
        await withStore(HANDLES, 'readwrite', s => s.delete(FOLDER_KEY));
    } catch (e) {
        console.warn('Could not forget the EV Nova folder:', e);
    }
}

/** v2: the value is the file's resource digests (data_fingerprint.ts), as JSON. */
export function hashKey(path: string, size: number, lastModified: number): string {
    return `v2\n${path}\n${size}\n${lastModified}`;
}

/** Many hashes in one transaction: key -> hash, for the keys stored. */
export async function loadHashes(keys: readonly string[]): Promise<Map<string, string>> {
    const found = new Map<string, string>();
    try {
        const db = await openDb();
        try {
            await new Promise<void>((resolve, reject) => {
                const transaction = db.transaction(HASHES, 'readonly');
                const store = transaction.objectStore(HASHES);
                for (const key of keys) {
                    const request = store.get(key);
                    request.onsuccess = () => {
                        if (typeof request.result === 'string') {
                            found.set(key, request.result);
                        }
                    };
                }
                transaction.oncomplete = () => resolve();
                transaction.onerror = () => reject(transaction.error);
            });
        } finally {
            db.close();
        }
    } catch {
        // Only a cache.
    }
    return found;
}

/** Many hashes in one transaction. */
export async function saveHashes(entries: ReadonlyMap<string, string>): Promise<void> {
    if (entries.size === 0) {
        return;
    }
    try {
        const db = await openDb();
        try {
            await new Promise<void>((resolve, reject) => {
                const transaction = db.transaction(HASHES, 'readwrite');
                const store = transaction.objectStore(HASHES);
                for (const [key, hash] of entries) {
                    store.put(hash, key);
                }
                transaction.oncomplete = () => resolve();
                transaction.onerror = () => reject(transaction.error);
            });
        } finally {
            db.close();
        }
    } catch {
        // Only a cache.
    }
}
