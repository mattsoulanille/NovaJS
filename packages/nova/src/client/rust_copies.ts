/**
 * ============================================================================
 * The copies of a pilot from before the Rust engine played it
 * ============================================================================
 *
 * Another engine writes the pilot's saves while it plays. In case it writes
 * something wrong, the pilot is kept as it was, in at most two copies beside
 * it in the pilot store (pilot_store.ts):
 *
 *  - `<saveKey>:backup:before-rust`, the FIRST: from before the first session
 *    on Rust. Never overwritten, never removed but with the pilot.
 *  - `<saveKey>:backup:before-rust:<time>`, the LATEST: made at the start of a
 *    session on Rust if anybody else has saved the pilot since Rust last did
 *    (rust_mark.ts).
 *
 * {@link copyBeforeRust} is called before the session reads or writes
 * anything of the pilot, and the session is on Rust only if it succeeds. What
 * it makes is read back from the database and compared before it counts. A new
 * latest copy goes in under a name of its own, and the one before is removed
 * only after that: at every moment, and wherever the tab is closed, there is
 * a whole one. (Two are then left; the next start sees to it.)
 *
 * TWO TABS. Copies are only ever added, never written over, and a tab removes
 * only copies older than one it has checked itself. So two that start with one
 * pilot at once may make two latest copies of the same state, and lose none.
 *
 * What is copied is what the storage gives the game, at one moment. The three
 * texts and the mark are read from the database in one transaction and must be
 * what this page has in memory. They are not while another tab is saving the
 * pilot: that is waited for, but not for long. What a tab saves after that is
 * not in the copy, and need not be: the copy is of a moment before Rust.
 *
 * The played pilot, its keys, the list of pilots: nothing of it is changed. A
 * build that knows nothing of this lists the copies as it does backups, prunes
 * and offers none, and deletes them with the pilot.
 */
import { BUILD_VERSION } from '../common/generated_build_version.js';
import type { PilotRecord } from '../title/pilot_registry.js';
import { isQuotaError, PilotStore, storageFullReason } from './pilot_store.js';
import {
    PILOT_TEXT_NAMES, PILOT_TEXTS, pilotTexts, PilotTexts, rustMark, rustMarkFits, rustMarkKey,
} from './rust_mark.js';

const COPY_FORMAT = 'novajs-pilot-before-rust';
const COPY_VERSION = 1;

/** The whole of {@link copyBeforeRust} ends after this, one way or the other. */
export const COPY_TIMEOUT_MS = 15_000;
/** How long another tab may be in the middle of saving the pilot. */
export const COPY_SETTLE_MS = 2_000;
const COPY_SETTLE_POLL_MS = 50;

/** One copy, as it is stored. */
export interface RustCopy extends PilotTexts {
    readonly format: typeof COPY_FORMAT;
    readonly version: typeof COPY_VERSION;
    /** When it was made (ms since the epoch), and by which build. */
    readonly at: number;
    readonly build: string;
    /** The pilot's entry in the list of pilots, if it has one. */
    readonly pilot: unknown;
}

/** A copy that there is, for the player to choose. */
export interface RustCopyEntry { readonly key: string; readonly at: number; readonly first: boolean }

export function firstRustCopyKey(saveKey: string): string {
    return `${saveKey}:backup:before-rust`;
}

/** The latest copies, the newest first: one, or what a closed tab left. */
function latestKeys(store: PilotStore, saveKey: string): string[] {
    const prefix = `${firstRustCopyKey(saveKey)}:`;
    const time = (key: string) => Number(key.slice(prefix.length));
    return store.sideKeys().filter(key => key.startsWith(prefix) && time(key) > 0)
        .sort((a, b) => time(b) - time(a));
}

/** The copies there are of the pilot at `saveKey`, the first one first. */
export function rustCopies(store: PilotStore, saveKey: string): RustCopyEntry[] {
    const first = firstRustCopyKey(saveKey);
    return [first, ...latestKeys(store, saveKey).slice(0, 1)].flatMap(key => {
        const at = store.sideAt(key);
        return at === undefined ? [] : [{ key, at, first: key === first }];
    });
}

/** `text` as a copy, or undefined if it is none that this build can read. */
export function readRustCopy(text: string | undefined): RustCopy | undefined {
    let copy: Partial<RustCopy> | null;
    try {
        copy = JSON.parse(text ?? 'null') as Partial<RustCopy> | null;
    } catch {
        return undefined;
    }
    return copy?.format === COPY_FORMAT && copy.version === COPY_VERSION && typeof copy.at === 'number'
        && PILOT_TEXT_NAMES.every(name => copy[name] === null || typeof copy[name] === 'string')
        ? copy as RustCopy : undefined;
}

/** Why there is no copy: `message` goes on from "The pilot could not be
 * copied: ", without a full stop. */
export class NoRustCopyError extends Error {
    override readonly name = 'NoRustCopyError';
}

const sameTexts = (a: PilotTexts, b: PilotTexts) =>
    PILOT_TEXT_NAMES.every(name => a[name] === b[name]);

export interface CopyOptions {
    /** The pilot's entry in the list of pilots. */
    readonly pilot?: PilotRecord;
    readonly timeoutMs?: number;
    readonly settleMs?: number;
}

/**
 * Sees to it that the pilot at `saveKey` can be got back as it is now, or as
 * it was when somebody other than Rust last saved it, and marks it as Rust's.
 * Resolves to its texts. Rejects with a NoRustCopyError, and then the session
 * must not be on Rust; whatever copies there were are there still.
 */
export async function copyBeforeRust(store: PilotStore | undefined, saveKey: string,
    options: CopyOptions = {}): Promise<PilotTexts> {
    if (!store) {
        throw new NoRustCopyError('this browser does not let the game use its database');
    }
    const ending = new AbortController();
    const timer = setTimeout(() => ending.abort(
        new NoRustCopyError('the browser\'s database did not answer in time')),
        options.timeoutMs ?? COPY_TIMEOUT_MS);
    const { signal } = ending;
    // (Nobody may be waiting for it when it comes.)
    const ended = new Promise<never>((_, reject) =>
        signal.addEventListener('abort', () => reject(signal.reason)));
    ended.catch(() => { });
    try {
        return await Promise.race([ended, secure(store, saveKey, options, signal)]);
    } catch (e) {
        console.warn('Pilot not copied before its session on Rust:', e);
        if (e instanceof NoRustCopyError) {
            throw e;
        }
        throw new NoRustCopyError(isQuotaError(e)
            ? storageFullReason('copy', e, store).replace(/\.$/, '')
            : 'the browser\'s database refused it');
    } finally {
        clearTimeout(timer);
        // What is still under way ends at its next step.
        ending.abort();
    }
}

async function secure(store: PilotStore, saveKey: string, options: CopyOptions, signal: AbortSignal):
    Promise<PilotTexts> {
    const { texts, mark, first } = await settled(store, saveKey, options.settleMs ?? COPY_SETTLE_MS, signal);
    const copy: RustCopy = {
        format: COPY_FORMAT, version: COPY_VERSION, at: Date.now(), build: BUILD_VERSION,
        pilot: options.pilot ?? null, ...texts,
    };
    const text = JSON.stringify(copy);
    const firstKey = firstRustCopyKey(saveKey);
    const firstCopy = first.there ? readRustCopy(first.text)
        : await add(store, () => firstKey, text, signal) !== undefined ? copy
        // Another tab was quicker.
        : readRustCopy((await store.readTogether([firstKey])).get(firstKey));
    signal.throwIfAborted();
    if (!firstCopy) {
        throw new NoRustCopyError('its first copy, from before it was ever on the Rust engine, cannot be read');
    }
    const latest = latestKeys(store, saveKey);
    const stored = await store.readTogether(latest);
    signal.throwIfAborted();
    const whole = latest.find(key => readRustCopy(stored.get(key)));
    const newest = whole === undefined ? firstCopy : readRustCopy(stored.get(whole))!;
    let checked = whole;
    if (!rustMarkFits(mark, texts) && !sameTexts(newest, texts)) {
        // (Undefined: again, under the next name.)
        for (checked = undefined; checked === undefined; signal.throwIfAborted()) {
            checked = await add(store, seq => `${firstKey}:${seq}`, text, signal);
        }
    }
    if (checked !== undefined) {
        await removeOlder(store, saveKey, checked);
    }
    signal.throwIfAborted();
    try {
        store.setItem(rustMarkKey(saveKey), rustMark(texts));
    } catch (e) {
        // One copy too many, some day.
        console.warn('The mark of the Rust engine was not written:', e);
    }
    return texts;
}

/** The pilot as the database has it, once that is what the game is given. */
async function settled(store: PilotStore, saveKey: string, settleMs: number, signal: AbortSignal) {
    const keys = PILOT_TEXT_NAMES.map(name => saveKey + PILOT_TEXTS[name]);
    const markKey = rustMarkKey(saveKey), firstKey = firstRustCopyKey(saveKey);
    for (const start = Date.now(); ; ) {
        await store.flush();
        const stored = await store.readTogether([...keys, markKey, firstKey]);
        signal.throwIfAborted();
        const texts = pilotTexts(saveKey, { getItem: key => stored.get(key) ?? null });
        if (keys.every(key => !stored.has(key) || stored.get(key) !== undefined)
            && sameTexts(texts, pilotTexts(saveKey, store))) {
            return {
                texts, mark: stored.get(markKey),
                first: { there: stored.has(firstKey), text: stored.get(firstKey) },
            };
        }
        if (Date.now() - start >= settleMs) {
            throw new NoRustCopyError('what the browser has stored of it is not what the game has; '
                + 'it may be open in another tab');
        }
        await new Promise(resolve => setTimeout(resolve, COPY_SETTLE_POLL_MS));
        signal.throwIfAborted();
    }
}

/**
 * Adds a copy and compares what is then in the database. Undefined if there is
 * one of that name already, or if it is gone again: another tab has a newer
 * one that it has checked, and removed this one as an older.
 */
async function add(store: PilotStore, keyAt: (seq: number) => string, text: string, signal: AbortSignal):
    Promise<string | undefined> {
    const key = await store.addSide(keyAt, text, signal);
    if (key === undefined) {
        return undefined;
    }
    const stored = await store.readTogether([key]);
    if (!stored.has(key)) {
        return undefined;
    }
    if (stored.get(key) !== text) {
        // Of no use to anybody, and it would be taken for a whole one's.
        await store.removeSide([key]).catch(e => console.warn(`'${key}' is damaged, and stays:`, e));
        throw new NoRustCopyError('the copy did not come back from the database as it was written');
    }
    return key;
}

/** Removes the latest copies older than `checked`, which is whole. */
async function removeOlder(store: PilotStore, saveKey: string, checked: string): Promise<void> {
    const latest = latestKeys(store, saveKey);
    const older = latest.slice(latest.indexOf(checked) + 1);
    if (!latest.includes(checked) || older.length === 0) {
        return;
    }
    try {
        await store.removeSide(older);
    } catch (e) {
        // The next start removes them.
        console.warn('An older copy of the pilot could not be removed:', e);
    }
}
