/**
 * Writes to a pilot's storage that something else depends on: they are on
 * disk, all of them, before the caller goes on, or none of them is and the
 * caller hears of it.
 */
import { currentPilotStore } from '../client/pilot_store.js';
import type { KeyValueStorage } from '../client/client_storage.js';

/**
 * How long such a write waits for the browser's storage, in ms, before it
 * counts as refused. Nothing is on screen meanwhile.
 */
export const SURE_WRITE_TIME_LIMIT_MS = 10_000;

/**
 * Stores `entries` in `store`, all or none, and resolves once they are
 * STORED; rejects otherwise. With the browser's pilot store in use, stored
 * means committed to IndexedDB in one transaction (PilotStore.commit), and a
 * store that does not answer within `timeLimitMs` counts as a refusal; the
 * entries may still land after that. In a plain localStorage, `entries` are
 * written in their order, and put back when one is refused.
 */
export async function storeForSure(store: KeyValueStorage,
    entries: ReadonlyMap<string, string>,
    timeLimitMs = SURE_WRITE_TIME_LIMIT_MS): Promise<void> {
    const pilotStore = currentPilotStore();
    if (store === pilotStore) {
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
            await Promise.race([
                pilotStore.commit(entries),
                new Promise<never>((_, reject) => {
                    timer = setTimeout(() => reject(new Error(
                        `The storage did not answer within ${timeLimitMs} `
                        + 'ms.')), timeLimitMs);
                }),
            ]);
        } finally {
            clearTimeout(timer);
        }
    }
    const before = new Map([...entries.keys()]
        .map(key => [key, store.getItem(key)] as const));
    try {
        for (const [key, value] of entries) {
            if (store !== pilotStore) {
                store.setItem(key, value);
            }
            if (store.getItem(key) !== value) {
                throw new Error(`'${key}' does not read back.`);
            }
        }
    } catch (e) {
        if (store !== pilotStore) {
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
