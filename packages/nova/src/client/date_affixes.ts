/**
 * The pilot's date prefix and suffix (Bible chär DatePrefix / DateSuffix:
 * "appended to the start / end of the date whenever it's displayed"),
 * from the chär the pilot was made from (title/char_choice.ts).
 *
 * Client-only display state: set when a game session builds the player
 * (client/player_start.ts) and read by every date the client draws (the
 * maps, the mission screens, the status line). Never sim state.
 */

/** What goes around a displayed date. */
export interface DateAffixes {
    readonly prefix: string;
    readonly suffix: string;
}

/** The stock scenario's: no prefix, " NC" (chär 128). Used before any
 * chär is known and for a data set without one. */
export const STOCK_DATE_AFFIXES: DateAffixes = { prefix: '', suffix: ' NC' };

let current: DateAffixes = STOCK_DATE_AFFIXES;

/** The affixes of a chär (or the stock ones without one). */
export function dateAffixesOf(char?: { datePrefix: string, dateSuffix: string }):
    DateAffixes {
    return char
        ? { prefix: char.datePrefix, suffix: char.dateSuffix }
        : STOCK_DATE_AFFIXES;
}

/** The active pilot's affixes. */
export function currentDateAffixes(): DateAffixes {
    return current;
}

/** Sets the active pilot's affixes (the session's player start). */
export function setCurrentDateAffixes(affixes: DateAffixes): void {
    current = affixes;
}
