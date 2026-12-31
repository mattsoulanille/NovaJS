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
 *  - `<saveKey>:backup:before-rust:<number>`, the LATEST: made at the start of
 *    a session on Rust if anybody else has saved the pilot since Rust last did
 *    (rust_mark.ts). The number is the time, but always above every other one
 *    in the database: it says which was made later, also after the clock has
 *    gone back. When it was made by the clock is in the copy (`at`).
 *
 * {@link copyBeforeRust} is called before the session reads or writes
 * anything of the pilot, and the session is on Rust only if it succeeds. What
 * it makes is read back from the database and compared before it counts. A new
 * latest copy goes in under a name of its own, and the one before is removed
 * only after that: at every moment, and wherever the tab is closed, there is
 * a whole one. (Two are then left; the next start sees to it.) What cannot be
 * read is never removed: another build may be able to.
 *
 * TWO TABS. Copies are only ever added, never written over, and a tab removes
 * only copies that it has read itself, that are older than one it has checked,
 * and that are not of the pilot as it is now. So two that start with one pilot
 * at once may make two latest copies of the same state, and lose none.
 *
 * A tab that copies a pilot while another deletes it leaves the copy and the
 * mark behind. The next start on Rust, of any pilot, clears them
 * ({@link clearLeftovers}).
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
import { isQuotaError, PilotStore, sideNumber, storageFullReason } from './pilot_store.js';
import {
    PILOT_TEXT_NAMES, PILOT_TEXTS, pilotTexts, PilotTexts, rustMark, rustMarkFits, rustMarkKey,
} from './rust_mark.js';

/** In the copy, and in the file that one is saved as. */
export const COPY_FORMAT = 'novajs-pilot-before-rust';
const COPY_VERSION = 1;

/** The whole of {@link copyBeforeRust} ends after this, one way or the other. */
export const COPY_TIMEOUT_MS = 15_000;
/** How long another tab may be in the middle of saving the pilot. */
export const COPY_SETTLE_MS = 2_000;
const COPY_SETTLE_POLL_MS = 50;
/** How often a copy is made again that another tab has removed. */
const MAX_TRIES = 20;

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
export interface RustCopyEntry {
    readonly key: string;
    readonly first: boolean;
    /** When it was made, by the clock of then; undefined: not known. */
    readonly at?: number;
    /** What is stored; undefined: bytes that are no text. */
    readonly text?: string;
    /** Undefined: this build cannot read it. */
    readonly copy?: RustCopy;
}

export function firstRustCopyKey(saveKey: string): string {
    return `${saveKey}:backup:before-rust`;
}

/** How many {@link rustCopies} will offer, as far as this page knows without
 * reading them. */
export function countRustCopies(store: PilotStore, saveKey: string): number {
    const first = firstRustCopyKey(saveKey), keys = store.sideKeys();
    return Number(keys.includes(first)) + Number(keys.some(key => key.startsWith(`${first}:`)
        && sideNumber(key.slice(first.length + 1)) !== undefined));
}

/** The latest copies in the database, the newest first: one, or what a closed
 * tab or another build left. */
async function latestCopies(store: PilotStore, saveKey: string) {
    const prefix = `${firstRustCopyKey(saveKey)}:`;
    return [...await store.readUnder(prefix)]
        .flatMap(([key, text]) => {
            const number = sideNumber(key.slice(prefix.length));
            return number === undefined ? [] : [{ key, text, number, copy: readRustCopy(text) }];
        })
        .sort((a, b) => b.number - a.number);
}

/**
 * The copies to offer of the pilot at `saveKey`, the first one first, then the
 * newest latest that can be read. One that cannot is offered only if there is
 * no other: its text can still be saved as a file.
 */
export async function rustCopies(store: PilotStore, saveKey: string): Promise<RustCopyEntry[]> {
    const firstKey = firstRustCopyKey(saveKey);
    const [first, latest] = await Promise.all([
        store.readTogether([firstKey]), latestCopies(store, saveKey),
    ]);
    const entry = (key: string, text: string | undefined): RustCopyEntry => {
        const copy = readRustCopy(text);
        return { key, first: key === firstKey, at: copy?.at ?? store.sideAt(key), text, copy };
    };
    const shown = latest.find(({ copy }) => copy) ?? latest[0];
    return [
        ...(first.has(firstKey) ? [entry(firstKey, first.get(firstKey))] : []),
        ...(shown ? [entry(shown.key, shown.text)] : []),
    ];
}

/** `text` as a copy, or undefined if it is none that this build can read. */
export function readRustCopy(text: string | undefined): RustCopy | undefined {
    let copy: Partial<RustCopy> | null;
    try {
        copy = JSON.parse(text ?? 'null') as Partial<RustCopy> | null;
    } catch {
        return undefined;
    }
    return copy?.format === COPY_FORMAT && copy.version === COPY_VERSION
        && typeof copy.at === 'number' && !Number.isNaN(new Date(copy.at).getTime())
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
        : await add(store, firstKey, false, text, signal) !== undefined ? copy
        // Another tab was quicker.
        : readRustCopy((await store.readTogether([firstKey])).get(firstKey));
    signal.throwIfAborted();
    if (!firstCopy) {
        throw new NoRustCopyError('its first copy, from before it was ever on the Rust engine, cannot be read');
    }
    const latest = await latestCopies(store, saveKey);
    signal.throwIfAborted();
    const whole = latest.find(({ copy: read }) => read);
    let checked = whole?.key;
    if (!rustMarkFits(mark, texts) && !sameTexts(whole?.copy ?? firstCopy, texts)) {
        // (Undefined: again, under the next name.)
        checked = undefined;
        for (let tries = 0; checked === undefined; signal.throwIfAborted()) {
            if (tries++ === MAX_TRIES) {
                throw new NoRustCopyError('each new copy was gone again at once; it may be open in another tab');
            }
            checked = await add(store, `${firstKey}:`, true, text, signal);
        }
    }
    if (checked !== undefined) {
        // (A new one is not in the list: all of them are older.)
        const older = latest.slice(latest.findIndex(({ key }) => key === checked) + 1);
        await removeOlder(store, older.filter(({ copy: read }) => read && !sameTexts(read, texts))
            .map(({ key }) => key));
    }
    signal.throwIfAborted();
    try {
        store.setItem(rustMarkKey(saveKey), rustMark(texts));
    } catch (e) {
        // One copy too many, some day.
        console.warn('The mark of the Rust engine was not written:', e);
    }
    // (Nothing of this session waits for it.)
    void clearLeftovers(store).catch(e =>
        console.warn('What is left of a deleted pilot could not be cleared:', e));
    return texts;
}

/**
 * Removes the copies and the mark of pilots that were deleted while another
 * tab copied them (PilotStore.leftOfDeleted says how sure that is). If the
 * database has anything else of such a pilot, all of it stays.
 */
async function clearLeftovers(store: PilotStore): Promise<void> {
    for (const [saveKey, keys] of store.leftOfDeleted()) {
        const mark = rustMarkKey(saveKey), first = firstRustCopyKey(saveKey);
        const copies = keys.filter(key => key === first || key.startsWith(`${first}:`));
        const stored = await store.readUnder(saveKey);
        if ([...stored.keys()].some(key => key !== mark && !copies.includes(key))) {
            continue;
        }
        await store.removeSide(copies);
        store.removeItem(mark);
    }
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
async function add(store: PilotStore, prefix: string, numbered: boolean, text: string, signal: AbortSignal):
    Promise<string | undefined> {
    const key = await store.addSide(prefix, numbered, text, signal);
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

/** Removes copies older than one that is whole. */
async function removeOlder(store: PilotStore, older: readonly string[]): Promise<void> {
    if (older.length === 0) {
        return;
    }
    try {
        await store.removeSide(older);
    } catch (e) {
        // The next start removes them.
        console.warn('An older copy of the pilot could not be removed:', e);
    }
}
