import type { KeyValueStorage } from './client_storage.js';

/**
 * Whether anybody but the Rust engine has saved a pilot since that engine
 * last did (rust_copies.ts makes a copy of the pilot then).
 *
 * A build that knows nothing of Rust leaves no sign of itself, so the sign is
 * Rust's: a digest of each of the pilot's texts, written anew beside them
 * whenever one of them is saved while Rust plays ({@link markingStorage}).
 * Texts that are others than the mark says were saved by somebody else.
 *
 * It is a pilot key like any other, `<saveKey>:rust-mark`, written with the
 * storage's own setItem right after the save. The two are then as a rule in
 * one transaction and in the same unload journal; if a crash ever falls
 * between them the mark does not fit, and one copy too many is made.
 */

/** What a pilot's game consists of, by what follows the save key. */
export const PILOT_TEXTS = { save: '', history: ':history', discovery: ':discovery' } as const;
export type PilotText = keyof typeof PILOT_TEXTS;
export const PILOT_TEXT_NAMES = Object.keys(PILOT_TEXTS) as PilotText[];
export type PilotTexts = Record<PilotText, string | null>;
type Mark = Record<PilotText, string>;

export function rustMarkKey(saveKey: string): string {
    return `${saveKey}:rust-mark`;
}

/**
 * The text's length and a 53-bit hash (cyrb53): against chance, not against
 * anyone who wants two alike. crypto.subtle has no synchronous one, and none
 * at all on a page over http.
 */
export function textDigest(text: string | null): string {
    if (text === null) {
        return 'none';
    }
    let a = 0xdeadbeef, b = 0x41c6ce57;
    for (let i = 0; i < text.length; i++) {
        const unit = text.charCodeAt(i);
        a = Math.imul(a ^ unit, 2654435761);
        b = Math.imul(b ^ unit, 1597334677);
    }
    a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909);
    b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909);
    return `${text.length}:${(4294967296 * (2097151 & b) + (a >>> 0)).toString(36)}`;
}

function digests(texts: PilotTexts): Mark {
    return {
        save: textDigest(texts.save), history: textDigest(texts.history),
        discovery: textDigest(texts.discovery),
    };
}

/** The pilot's texts as `storage` gives them to the game. */
export function pilotTexts(saveKey: string, storage: Pick<KeyValueStorage, 'getItem'>): PilotTexts {
    const get = (name: PilotText) => storage.getItem(saveKey + PILOT_TEXTS[name]);
    return { save: get('save'), history: get('history'), discovery: get('discovery') };
}

/** The mark of `texts`, as it is stored. */
export function rustMark(texts: PilotTexts): string {
    return JSON.stringify(digests(texts));
}

/** Whether `mark` is that of `texts`: nobody but Rust has saved since. */
export function rustMarkFits(mark: string | null | undefined, texts: PilotTexts): boolean {
    return typeof mark === 'string' && mark === rustMark(texts);
}

/**
 * `storage` for the time that Rust plays the pilot at `saveKey`, whose texts
 * are `texts` as it begins: each of them that is saved or removed renews the
 * mark. The save is done, or has thrown, before the mark is looked at, and a
 * mark that cannot be written is let go: it then does not fit.
 */
export function markingStorage(storage: KeyValueStorage, saveKey: string, texts: PilotTexts):
    KeyValueStorage {
    const mark = digests(texts);
    const names = new Map(PILOT_TEXT_NAMES.map(name => [saveKey + PILOT_TEXTS[name], name]));
    const written = (key: string, value: string | null) => {
        const name = names.get(key);
        if (name === undefined) {
            return;
        }
        try {
            mark[name] = textDigest(value);
            storage.setItem(rustMarkKey(saveKey), JSON.stringify(mark));
        } catch (e) {
            console.warn('The mark of the Rust engine was not written:', e);
        }
    };
    return {
        getItem: key => storage.getItem(key),
        setItem: (key, value) => {
            storage.setItem(key, value);
            written(key, value);
        },
        removeItem: key => {
            storage.removeItem(key);
            written(key, null);
        },
        // What the pilot store can do and localStorage cannot (a caller asks
        // for it by name, and does without).
        ...(storage.replaceKeeping ? {
            replaceKeeping: (key, value, aside, old) => {
                storage.replaceKeeping!(key, value, aside, old);
                written(key, value);
            },
        } : {}),
        ...(storage.commit ? {
            commit: async (entries, timeLimitMs) => {
                await storage.commit!(entries, timeLimitMs);
                for (const [key, value] of entries) {
                    written(key, value);
                }
            },
        } : {}),
    };
}

/**
 * For a change to the pilot in which no engine plays, and which only puts back
 * what its own history has (a rewind): a mark that fits now is made to fit
 * again by calling what this returns with what was written, by key, once it is
 * stored. The mark is of the texts as they were read here with those in their
 * place, not of what is there by then: the store takes its time, and another
 * tab may have saved. A pilot without a mark, or with one that does not fit,
 * is left as it is. Never throws.
 */
export function keepRustMark(saveKey: string, storage: KeyValueStorage):
    (written: ReadonlyMap<string, string>) => void {
    let texts: PilotTexts;
    try {
        const mark = storage.getItem(rustMarkKey(saveKey));
        texts = pilotTexts(saveKey, storage);
        if (mark === null || !rustMarkFits(mark, texts)) {
            return () => { };
        }
    } catch {
        return () => { };
    }
    return written => {
        try {
            const now = (name: PilotText) =>
                written.get(saveKey + PILOT_TEXTS[name]) ?? texts[name];
            storage.setItem(rustMarkKey(saveKey), rustMark({
                save: now('save'), history: now('history'), discovery: now('discovery'),
            }));
        } catch (e) {
            console.warn('The mark of the Rust engine was not renewed:', e);
        }
    };
}
