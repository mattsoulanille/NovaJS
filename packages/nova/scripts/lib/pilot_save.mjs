/**
 * Reading and seeding a pilot's save from the headless-browser scripts
 * (scripts/*_browser.mjs), through the page's own pilot store.
 *
 * Since the pilot store (client/pilot_store.ts), every key under
 * `novajs:save` lives in IndexedDB behind an in-memory copy, not in
 * localStorage: `localStorage.getItem('novajs:save')` comes back null, and
 * a save written into localStorage behind the store's back is NOT taken
 * over the stored one at the next load (a same-day copy loses the tie and
 * is parked as a backup). So these go through `window.novaPilotStore`,
 * the store's console handle (getItem/setItem/flush):
 *
 *  - {@link readPilotSave}: in a page running the game, saves now
 *    (novaSaveNow) and reads the save back from the store.
 *  - {@link writePilotSave}: loads the title page (no game running, so no
 *    periodic or pagehide save can overwrite what is written; the game
 *    page's own last save is replayed from its journal first), writes the
 *    save through the store and waits for it to reach IndexedDB. The
 *    caller then boots the game (`/?mute=1&enter=1` ...) as usual and the
 *    game starts from that save.
 *  - {@link editPilotSave}: the two together, with an edit in between.
 *
 * The usual shape (a fresh pilot, given something, in flight):
 *
 *     await boot(`${BASE}/?reset=1&mute=1&system=${SYSTEM}&enter=1`);
 *     await editPilotSave(page, BASE, save => {
 *         save.data.outfits.push(['nova:266', 1]);
 *     });
 *     await boot(`${BASE}/?mute=1&enter=1`);
 */

/** The save key of a fresh profile's (first) pilot: save_game SAVE_KEY. */
export const SAVE_KEY = 'novajs:save';

const STORE_TIMEOUT_MS = 90000;

/** Waits for the page's pilot store to be open (its console handle set). */
async function storeReady(page) {
    try {
        await page.waitForFunction(() => window.novaPilotStore?.getItem,
            { timeout: STORE_TIMEOUT_MS, polling: 100 });
    } catch (e) {
        throw new Error('The page has no pilot store (window.novaPilotStore): '
            + `IndexedDB did not open, or the build predates the store. ${e}`);
    }
}

/**
 * The save of the pilot at `key`, parsed (`{ data, ... }`), as the page's
 * pilot store holds it. In a page running the game it saves first, so the
 * save is the game as it is now.
 */
export async function readPilotSave(page, key = SAVE_KEY) {
    await storeReady(page);
    const text = await page.evaluate(k => {
        window.novaSaveNow?.();
        return window.novaPilotStore.getItem(k);
    }, key);
    if (text === null) {
        throw new Error(`No pilot save at ${key} in the pilot store.`);
    }
    return JSON.parse(text);
}

/**
 * Makes `save` (an object, or its JSON text) the save of the pilot at
 * `key`: loads the title page at `origin` (e.g. `http://localhost:8123`),
 * writes it through the pilot store and waits until IndexedDB has it. The
 * page is left on the title; boot the game from there.
 */
export async function writePilotSave(page, origin, save, key = SAVE_KEY) {
    const text = typeof save === 'string' ? save : JSON.stringify(save);
    // A bare load stops at the title: no game, so nothing saves over this.
    await page.goto(`${origin}/?mute=1`,
        { waitUntil: 'domcontentloaded', timeout: STORE_TIMEOUT_MS });
    await storeReady(page);
    const back = await page.evaluate(async (k, t) => {
        window.novaPilotStore.setItem(k, t);
        await window.novaPilotStore.flush();
        return window.novaPilotStore.getItem(k);
    }, key, text);
    if (back !== text) {
        throw new Error(`The pilot store did not take the save at ${key}.`);
    }
}

/**
 * Reads the running game's save ({@link readPilotSave}), hands it to
 * `edit` (which changes it in place, or returns the save to write), and
 * writes the result ({@link writePilotSave}). Returns what was written.
 */
export async function editPilotSave(page, origin, edit, key = SAVE_KEY) {
    const save = await readPilotSave(page, key);
    const edited = (await edit(save)) ?? save;
    await writePilotSave(page, origin, edited, key);
    return edited;
}
