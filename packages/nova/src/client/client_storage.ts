/**
 * The client's key-value storage: what every "persist this for the
 * player" module (save_game, pilot_history, discovery_store,
 * pilot_registry) reads and writes when a spec does not hand it a store.
 *
 * In the browser that is the pilot store (client/pilot_store.ts) once
 * browser.ts has opened it: pilot data (the saves, histories and
 * discovery records, every key under `novajs:save`) goes to IndexedDB
 * through an in-memory copy, everything else to localStorage. Until it is
 * installed, and wherever it never is (node, specs, a browser that would
 * not open IndexedDB), this is plain `localStorage` — looked up on every
 * call, so a spec that swaps `globalThis.localStorage` sees its swap.
 *
 * Client-only bookkeeping: nothing here is simulation state.
 */

/** The storage surface the persisting modules use (localStorage's). */
export interface KeyValueStorage {
    getItem(key: string): string | null;
    setItem(key: string, value: string): void;
    removeItem(key: string): void;
    /** Of the pilot store alone (pilot_store.ts replaceKeeping, commit).
     * Whoever wraps a storage hands them on. */
    replaceKeeping?(key: string, value: string, aside: string, old: string):
        void;
    commit?(entries: ReadonlyMap<string, string>, timeLimitMs?: number):
        Promise<void>;
}

let installed: KeyValueStorage | undefined;

/** Makes `storage` the client's storage (undefined: back to localStorage). */
export function installClientStorage(storage: KeyValueStorage | undefined):
    void {
    installed = storage;
}

/** The page's localStorage, or undefined where there is none. */
export function pageLocalStorage(): Storage | undefined {
    try {
        return typeof localStorage !== 'undefined' ? localStorage : undefined;
    } catch {
        // Accessing localStorage can throw (e.g. disabled cookies).
        return undefined;
    }
}

/** The client's storage now: the installed one, else localStorage. */
export function clientStorage(): KeyValueStorage | undefined {
    return installed ?? pageLocalStorage();
}

/**
 * A storage object that forwards every call to {@link clientStorage} AT
 * CALL TIME. For a holder built once and kept (the client's discovery
 * store) that may be built before the pilot store is installed: it would
 * otherwise keep plain localStorage for the life of the page.
 */
export const lateBoundClientStorage: KeyValueStorage = {
    getItem: key => clientStorage()?.getItem(key) ?? null,
    setItem: (key, value) => clientStorage()?.setItem(key, value),
    removeItem: key => clientStorage()?.removeItem(key),
};
