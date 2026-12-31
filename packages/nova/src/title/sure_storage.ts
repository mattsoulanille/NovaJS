/**
 * Writes to a pilot's storage that something else depends on: they are on
 * disk, all of them, before the caller goes on, or none of them is and the
 * caller hears of it.
 */
import type { KeyValueStorage } from '../client/client_storage.js';

/**
 * How long such a write waits for the browser's storage in all, in ms, before
 * it counts as refused. Nothing is on screen meanwhile.
 */
export const SURE_WRITE_TIME_LIMIT_MS = 10_000;

/**
 * Stores `entries` in `store`, all or none, and resolves once they are
 * STORED; rejects otherwise. With the browser's pilot store in use, stored
 * means committed to IndexedDB in one transaction (PilotStore.commit), which
 * is cancelled once it has waited for the database for `timeLimitMs`. In a
 * plain localStorage, `entries` are written in their order, and put back when
 * one is refused.
 */
export async function storeForSure(store: KeyValueStorage,
    entries: ReadonlyMap<string, string>,
    timeLimitMs = SURE_WRITE_TIME_LIMIT_MS): Promise<void> {
    // (Asked of the storage, not whether it is the pilot store: a session on
    // the Rust engine has one that stands before it, rust_mark.ts.)
    const commits = store.commit !== undefined;
    await store.commit?.(entries, timeLimitMs);
    const before = new Map([...entries.keys()]
        .map(key => [key, store.getItem(key)] as const));
    try {
        for (const [key, value] of entries) {
            if (!commits) {
                store.setItem(key, value);
            }
            if (store.getItem(key) !== value) {
                throw new Error(`'${key}' does not read back.`);
            }
        }
    } catch (e) {
        if (!commits) {
            for (const [key, value] of before) {
                if (value === null) {
                    store.removeItem(key);
                } else if (store.getItem(key) !== value) {
                    store.setItem(key, value);
                }
            }
        }
        throw e;
    }
}
