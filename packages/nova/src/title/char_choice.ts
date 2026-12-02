/**
 * Which chär (starting character, Bible "The chär resource") a new pilot
 * starts from, and what the New Pilot dialog offers.
 *
 * Reference "Choosing a starting character (charpick)" in
 * docs/reference_experiments.md measured the original. Pure functions
 * over the parsed PlayerStartData, for specs; title_dialogs.ts draws the
 * choice, title_flow.ts stores it on the pilot's profile, and
 * client/player_start.ts applies it.
 */
import type { PlayerStartData } from 'novadatainterface/player_start_data';

/** The parts of a chär the choice reads. */
export type CharEntry = Pick<PlayerStartData, 'id' | 'name' | 'isDefault'>;

/** The resource number of a global id ("nova:128" -> 128). */
export function charResourceNumber(id: string): number {
    const n = Number(id.slice(id.lastIndexOf(':') + 1));
    return Number.isFinite(n) ? n : Number.MAX_SAFE_INTEGER;
}

/** By resource id, then by global id (two plug-ins' chär of one number). */
function byResourceId(a: CharEntry, b: CharEntry): number {
    return charResourceNumber(a.id) - charResourceNumber(b.id)
        || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}

/**
 * Whether the New Pilot menu lists this chär. MEASURED (charpick): a chär
 * whose name starts with a period is NOT offered: the stock data's only
 * chär is ".Trader", and Galvenic Pirates (adding chär 140 "Turbulence")
 * made the original start every new pilot as Turbulence without a choice.
 */
export function charOffered(entry: CharEntry): boolean {
    return !entry.name.startsWith('.');
}

/**
 * Menu order: by name, ignoring case. MEASURED (charpick): chär 129
 * "Zulu Kit", 130 "Alpha Kit", 131 "Mike Kit" and 132 "beta Kit" are
 * listed Alpha Kit, beta Kit, Mike Kit, Zulu Kit (neither by id nor by
 * ASCII). Ties (and how punctuation and digits sort: GUESS, not measured)
 * fall back to the resource id.
 */
function byMenuName(a: CharEntry, b: CharEntry): number {
    const x = a.name.toLowerCase();
    const y = b.name.toLowerCase();
    return (x < y ? -1 : x > y ? 1 : 0) || byResourceId(a, b);
}

/**
 * The chär the menu offers, in menu order. When none is offered (the
 * stock data alone: only ".Trader"), every chär is a candidate, so a new
 * pilot still has one to start from.
 */
export function offeredChars<T extends CharEntry>(starts: readonly T[]): T[] {
    const offered = starts.filter(charOffered);
    return [...(offered.length > 0 ? offered : starts)].sort(byMenuName);
}

/**
 * The chär selected when the dialog opens: Bible Flags 0x0001 "Denotes
 * the 'default' chär resource, which will be automatically selected in
 * the popup menu. If more than one chär resource has this bit set ...
 * the one with the lowest ID will be considered the default." Without a
 * flagged one, the menu's first entry.
 */
export function defaultChar<T extends CharEntry>(starts: readonly T[]):
    T | undefined {
    const offered = offeredChars(starts);
    // MEASURED (charpick): with Zulu Kit (129) and Alpha Kit (130) both
    // flagged, Zulu was selected though the menu lists Alpha first; with
    // Alpha (130) and Mike (131) flagged, Alpha.
    return [...offered].sort(byResourceId).find(s => s.isDefault)
        ?? offered[0];
}

/**
 * Whether the New Pilot dialog shows the choice at all: only with more
 * than one chär to choose from (MEASURED: the stock dialog, and the one
 * with Galvenic Pirates installed, show none).
 */
export function charChoiceShown(starts: readonly CharEntry[]): boolean {
    return offeredChars(starts).length > 1;
}

/**
 * The chär a pilot starts from: the URL's `?char=` override (tests and
 * the harness), else the one stored on the pilot's profile at creation
 * (when the data still has it), else the default.
 */
export function chooseChar<T extends CharEntry>(starts: readonly T[],
    requested?: string | null, profileChar?: string | null): T | undefined {
    return (requested ? starts.find(s => s.id === requested) : undefined)
        ?? (profileChar ? starts.find(s => s.id === profileChar) : undefined)
        ?? defaultChar(starts);
}
