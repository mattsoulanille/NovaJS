/**
 * The names the New Pilot dialog starts with.
 *
 * The original keeps them in the scenario data, not the application:
 * stock STR# 128 "Default Names" (Nova Data 5) holds nine strings in
 * three runs of three: full names (1-3: "Shane Merrol", "Cade Connelly",
 * "Goroth Obarskyr"), nicknames (4-6: "Hunter", "Hawkeye", "Maverick")
 * and then three ship-like names (7-9). The reference Mac (EV Nova 1.1.1,
 * 2026-11-28, docs/reference_experiments.md "New Pilot default names")
 * shows a fresh pick on EVERY opening of the dialog, the full name and
 * the nickname drawn independently of each other (Shane Merrol + Hawkeye,
 * Shane Merrol + Maverick, ...). Uniform is a GUESS (7 samples, every
 * entry of both runs seen). NovaJS used to hard-code
 * "Shane Merrol" / "Hawkeye".
 *
 * Display-only, so the pick uses the UI's own randomness, never the
 * sim's. A plug-in that replaces STR# 128 replaces the lists, the same
 * way the stock id resolves for every other STR# lookup.
 */

/** The stock "Default Names" STR#. */
export const DEFAULT_NAMES_STRING_TABLE = 'nova:128';

/** How many entries each run of STR# 128 holds. */
const RUN_LENGTH = 3;

export interface DefaultPilotNames {
    name: string;
    nickname: string;
}

/** A uniform pick among the run's non-empty entries ('' when none). */
function pickFrom(strings: readonly string[], start: number,
    random: () => number): string {
    const run = strings.slice(start, start + RUN_LENGTH)
        .filter(s => s.trim() !== '');
    if (run.length === 0) {
        return '';
    }
    return run[Math.min(run.length - 1, Math.floor(random() * run.length))];
}

/**
 * The full name and nickname to offer, from STR# 128's strings (index 0
 * is the first string). The two are independent draws. A missing or
 * short table gives empty fields rather than invented names.
 */
export function pickDefaultPilotNames(
    strings: readonly string[] | undefined,
    random: () => number = Math.random): DefaultPilotNames {
    const table = strings ?? [];
    return {
        name: pickFrom(table, 0, random),
        nickname: pickFrom(table, RUN_LENGTH, random),
    };
}
