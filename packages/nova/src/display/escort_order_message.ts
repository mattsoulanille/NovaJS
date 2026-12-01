// The status line an escort order prints: "New escort orders assigned:  All
// ships defending." Measured on the reference Mac (docs/reference_experiments.md,
// "Escort order status lines, escortorders"):
//
//  * The line is STR# 2002 133 ("New escort orders assigned:  ", two
//    trailing spaces), the addressed group (134-138: "Fighters", "Medium
//    ships", "Warships", "Freighters", "All ships"), a space, and the
//    order's present form (154-158: "returning to hangar." / "returning to
//    formation." / "holding position." / "defending." / "attacking
//    target."). An attack with no target uses the future form instead
//    (153 "will attack.").
//  * Row 1 of the `e` panel and the keys with the panel closed address
//    "All ships"; rows 2-5 their category.
//  * It is printed only when the order changes something: the same order
//    again (`c` with everyone already in Formation, `f` on the same target,
//    also once that target is disabled and the escorts finish it or have
//    moved on to another hostile: reference "Repeated targeted f,
//    refsound") prints nothing.
//  * It stays ESCORT_ORDER_LINE_HOLD_MS, about half the 8 s of the other
//    lines, then goes dark at once.
//
// The words come from the scenario's STR# 2002, so a plug-in can change
// them; the stock wording below stands in until it loads.
import {
    attackNamedVictim, ESCORT_CATEGORIES, EscortCategory, EscortCommand,
} from '../nova_plugin/player/index.js';

/**
 * How long the line stays: 133-140 recording frames (4.43-4.67 s) in nine
 * timed lines of the escortorders runs; the panel's "You don't have any
 * escorts." stayed 133 frames too, and the take-off line's 4.3-4.6 s is the
 * same hold.
 */
export const ESCORT_ORDER_LINE_HOLD_MS = 4500;

export const ESCORT_ORDER_STRING_TABLE = 'nova:2002';

export interface EscortOrderStrings {
    lead: string;
    /** The addressed group: a category, or every one. */
    groups: Record<EscortCategory | 'all', string>;
    /** The order's present form ("defending."). */
    present: Record<EscortCommand, string>;
    /** An attack given with no target ("will attack."). */
    willAttack: string;
}

export const ESCORT_ORDER_STRINGS: EscortOrderStrings = {
    lead: 'New escort orders assigned:  ',
    groups: {
        fighter: 'Fighters',
        medium: 'Medium ships',
        warship: 'Warships',
        freighter: 'Freighters',
        all: 'All ships',
    },
    present: {
        returnToBay: 'returning to hangar.',
        formation: 'returning to formation.',
        holdPosition: 'holding position.',
        defend: 'defending.',
        attack: 'attacking target.',
    },
    willAttack: 'will attack.',
};

/** 0-based indexes into STR# 2002. */
export const ESCORT_ORDER_STRING_INDEXES = {
    lead: 133,
    groups: { fighter: 134, medium: 135, warship: 136, freighter: 137, all: 138 },
    present: {
        returnToBay: 154, formation: 155, holdPosition: 156, defend: 157,
        attack: 158,
    },
    willAttack: 153,
} as const;

/** The line's words out of STR# 2002, keeping each stock fallback where the
 * table has nothing usable. The lead keeps its trailing spaces. */
export function escortOrderStrings(table: readonly string[] | undefined):
    EscortOrderStrings {
    const pick = (index: number, fallback: string) =>
        table?.[index]?.trim() ? table[index] : fallback;
    const i = ESCORT_ORDER_STRING_INDEXES;
    const f = ESCORT_ORDER_STRINGS;
    const groups = [...ESCORT_CATEGORIES, 'all'] as const;
    return {
        lead: pick(i.lead, f.lead),
        groups: Object.fromEntries(groups.map(g =>
            [g, pick(i.groups[g], f.groups[g])])) as EscortOrderStrings['groups'],
        present: Object.fromEntries((Object.keys(f.present) as EscortCommand[])
            .map(c => [c, pick(i.present[c], f.present[c])])) as
            Record<EscortCommand, string>,
        willAttack: pick(i.willAttack, f.willAttack),
    };
}

/** One of the player's direct escorts and its current order. */
export interface EscortOrderEntry {
    category: EscortCategory;
    command: EscortCommand;
    /** attack: the victim it was given, or the hostile it is engaging on
     * an untargeted attack (none while there is none). */
    target?: string;
    /** attack: given with nothing targeted (`f` with no target), or a
     * targeted attack handed over at its victim's disable. */
    untargeted?: true;
    /** attack, handed over: the victim the targeted order named. */
    named?: string;
}

/** An order the player just gave. */
export interface EscortOrder {
    command: EscortCommand;
    /** The panel row's category; undefined for every category. */
    category?: EscortCategory;
    /** The player's target when the order was given. */
    target?: string;
}

/**
 * Whether `order` changes any escort it reaches: an escort on another order,
 * or (an attack) one naming another victim. The original printed nothing
 * (and said nothing) for the same order twice: `c` with everyone in
 * Formation; `f` again on the target the order named, also after that
 * target was DISABLED, whether the escorts were still finishing it or had
 * already gone for another hostile (reference "Repeated targeted f,
 * refsound"); `f` with NOTHING targeted while the escorts were already
 * attacking (reference fnotarget, keep_a: they kept their victim). An
 * attack on a NEW target printed the line (refsound). GUESS: `f` on the
 * very ship an attack given with no target happens to be engaging counts
 * as a change (it names a victim where the order named none).
 */
export function escortOrderChanges(entries: readonly EscortOrderEntry[],
    order: EscortOrder): boolean {
    return entries.some(entry =>
        (order.category === undefined || entry.category === order.category)
        && escortOrderEntryChanges(entry, order.command, order.target));
}

/** Whether `command` (on `target`, the player's target when it is given)
 * changes this escort's standing order (escortOrderChanges). */
export function escortOrderEntryChanges(
    entry: Pick<EscortOrderEntry, 'command' | 'target' | 'untargeted' | 'named'>,
    command: EscortCommand, target: string | undefined): boolean {
    if (entry.command !== command) {
        return true;
    }
    if (command !== 'attack' || target === undefined) {
        // An attack with nothing targeted leaves an attacking escort on
        // what it is attacking.
        return false;
    }
    return attackNamedVictim(entry) !== target;
}

/** The status line for `order`: "New escort orders assigned:  Medium ships
 * defending.". */
export function escortOrderMessage(strings: EscortOrderStrings,
    order: EscortOrder): string {
    const phrase = order.command === 'attack' && order.target === undefined
        ? strings.willAttack : strings.present[order.command];
    return `${strings.lead}${strings.groups[order.category ?? 'all']} ${phrase}`;
}
