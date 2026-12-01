// The escort command panel: what `e` (controls.json `escorts`, the
// original's escortMenuKey) shows over the space view. Measured on the
// reference Mac in an 832x604 window (docs/reference_experiments.md,
// "E-view: the escort command panel"):
//
//  * A floating 160x120 box at (15,150) with a 1px outline in cölr
//    FloatingMap and NO background (the stars show through).
//  * "Escort Commands" centred at the top, then five rows 18px apart:
//    `1) All Ships`, `2) Fighters`, `3) Medium Ships`, `4) Warships`,
//    `5) Freighters`. Rows 2-5 show the category's current order
//    right-aligned; a category with no escorts is drawn grey.
//  * The selected row sits on a 153x13 bar of cölr EscortHilite.
//
// Behaviour (the doc's table): `e` toggles it, opening on row 1 every
// time; with no escorts it does not open and the status line says so.
// 1-5 and clicks pick a row; f/d/v/c give the selected category (row 1:
// every category) Attack/Defend/Hold Position/Formation, and with the
// panel closed they go to every category. It never pauses the game. A grey
// row cannot be selected. Each order that changes something puts "New
// escort orders assigned:  ..." on the status line (escort_order_message.ts).
//
// Lifetime (the doc's "Wave 4: the panel's lifetime"): the panel closes
// itself 250 frames (8.3 s at the original's 30 fps) after it opens, and
// selecting a row (1-5 or a click) restarts that count. Nothing else
// touches it: order keys, turning, thrust, reverse, fire and Tab neither
// restart it nor close it. (Wave 2's "Up/Down close it" was this timer.)
//
// This module is the panel's logic, free of PIXI so it can be specced:
// the control-event filter (EscortPanelController) and the rows
// (escortPanelRows). escort_panel_plugin.ts draws it and wires it in.
//
// MULTIPLAYER. The panel is client-local UI; only orders reach the
// simulation, as ordinary control input. A row-2..5 order carries that
// category's selector action as a 'start' edge in the SAME batch, so the
// same input record (nova_plugin/player/escort_command.ts
// ESCORT_CATEGORY_SELECTORS). Selecting a row sends nothing at all.
import type { ControlAction, ControlEvent } from '../nova_plugin/core/index.js';
import {
    ESCORT_CATEGORIES, ESCORT_CATEGORY_SELECTORS, EscortCategory, EscortCommand,
} from '../nova_plugin/player/index.js';

/** The panel's outer box, in UI-logical pixels. */
export const ESCORT_PANEL_SIZE = { width: 160, height: 120 };
/**
 * Where the box's top-left corner goes. The original's 832x604 window has
 * it at (15,150). The only floating element measured at both window sizes,
 * the `h` minimap, keeps the same 150px top at 1920x1080 (and the same
 * 16px gap to the status bar it is anchored to), so floating panels are
 * placed at fixed offsets, not scaled: this one keeps (15,150) from the
 * top-left corner at every size.
 */
export const ESCORT_PANEL_POSITION = { x: 15, y: 150 };
/** The selection bar, relative to the box: x 19-171, rows 18px apart from
 * row 1's y 180-192 (absolute, in the 832x604 measurement). */
export const ESCORT_PANEL_BAR = { x: 4, y: 30, width: 153, height: 13 };
export const ESCORT_PANEL_ROW_PITCH = 18;
export const ESCORT_PANEL_ROWS = 5;

/**
 * How long the panel stays up untouched, in the original's 30 fps frames:
 * it closed 248-251 recording frames after `e` (and 249-250 after a row
 * key) in every trial of two runs.
 */
export const ESCORT_PANEL_LIFETIME_FRAMES = 250;
/** One of the original's frames, in ms. */
export const ESCORT_PANEL_FRAME_MS = 1000 / 30;

/**
 * The panel's words: stock Nova's STR# 2002 ("misc strings"), which the
 * plugin reads at build time; these are the fallbacks. The indexes are
 * 0-based into the table's strings.
 */
export const ESCORT_PANEL_STRINGS = {
    title: 'Escort Commands',
    noEscorts: 'You don\'t have any escorts.',
    allShips: 'All Ships',
    categories: {
        fighter: 'Fighters',
        medium: 'Medium Ships',
        warship: 'Warships',
        freighter: 'Freighters',
    } as Record<EscortCategory, string>,
    orders: {
        defend: 'Defend',
        attack: 'Attack',
        holdPosition: 'Hold Position',
        returnToBay: 'Return to Hangar',
        formation: 'Formation',
    } as Record<EscortCommand, string>,
};
export type EscortPanelStrings = typeof ESCORT_PANEL_STRINGS;
export const ESCORT_PANEL_STRING_TABLE = 'nova:2002';
export const ESCORT_PANEL_STRING_INDEXES = {
    title: 132,
    noEscorts: 50,
    allShips: 143,
    categories: { fighter: 139, medium: 140, warship: 141, freighter: 142 },
    orders: {
        defend: 144, attack: 145, holdPosition: 146, returnToBay: 147,
        formation: 148,
    },
} as const;

/** Reads the panel's strings out of STR# 2002, keeping each fallback where
 * the table has nothing usable. */
export function escortPanelStrings(table: readonly string[] | undefined):
    EscortPanelStrings {
    const pick = (index: number, fallback: string) =>
        table?.[index]?.trim() ? table[index] : fallback;
    const i = ESCORT_PANEL_STRING_INDEXES;
    const f = ESCORT_PANEL_STRINGS;
    return {
        title: pick(i.title, f.title),
        noEscorts: pick(i.noEscorts, f.noEscorts),
        allShips: pick(i.allShips, f.allShips),
        categories: Object.fromEntries(ESCORT_CATEGORIES.map(c =>
            [c, pick(i.categories[c], f.categories[c])])) as
            Record<EscortCategory, string>,
        orders: Object.fromEntries((Object.keys(f.orders) as EscortCommand[])
            .map(o => [o, pick(i.orders[o], f.orders[o])])) as
            Record<EscortCommand, string>,
    };
}

/** One of the player's direct escorts, as the panel sees it. */
export interface EscortPanelEntry {
    category: EscortCategory;
    command: EscortCommand;
    /** attack: its victim (escort_order_message's same-order test). */
    target?: string;
    /** attack: given with nothing targeted, or handed over at its named
     * victim's disable (the same test). */
    untargeted?: true;
    /** attack: the victim a handed-over targeted attack named (the same
     * test). */
    named?: string;
}

export interface EscortPanelRow {
    label: string;
    /** The category's current order; empty for row 1. */
    order: string;
    /** False draws the row grey: no escorts in it. */
    enabled: boolean;
}

/**
 * The five rows. Orders are kept per escort, so a category's order is the
 * one most of its escorts are on (one that finished an attack has gone
 * back to Formation by itself); a tie goes to the deliberate order over
 * Formation (ORDER_PRECEDENCE). An empty category shows Formation, what a
 * brand-new escort starts on.
 */
export function escortPanelRows(entries: readonly EscortPanelEntry[],
    strings: EscortPanelStrings): EscortPanelRow[] {
    const rows: EscortPanelRow[] = [{
        label: `1) ${strings.allShips}`,
        order: '',
        enabled: entries.length > 0,
    }];
    for (const [i, category] of ESCORT_CATEGORIES.entries()) {
        const counts = new Map<EscortCommand, number>();
        for (const entry of entries) {
            if (entry.category === category) {
                counts.set(entry.command, (counts.get(entry.command) ?? 0) + 1);
            }
        }
        let order: EscortCommand = 'formation';
        let best = 0;
        for (const command of ORDER_PRECEDENCE) {
            const count = counts.get(command) ?? 0;
            if (count > best) {
                order = command;
                best = count;
            }
        }
        rows.push({
            label: `${i + 2}) ${strings.categories[category]}`,
            order: strings.orders[order],
            enabled: best > 0,
        });
    }
    return rows;
}

/** Tie-break for escortPanelRows: a deliberate order outranks Formation,
 * the state escorts drift back to by themselves. */
const ORDER_PRECEDENCE: readonly EscortCommand[] =
    ['attack', 'defend', 'holdPosition', 'returnToBay', 'formation'];

/** The order keys: f, d, v, c (and NovaJS's Alt+C return-to-bay). */
const ORDER_ACTIONS = new Set<ControlAction>(
    ['attack', 'defend', 'holdPosition', 'formation', 'returnToBay']);
/** Rows 1-5 answer to the stellar-selection number keys while open. */
const ROW_ACTIONS = new Map<ControlAction, number>(
    [1, 2, 3, 4, 5].map(n => [`selectStellar${n}` as ControlAction, n - 1]));
/** Row 2..5 -> the category selector its orders carry. */
const ROW_SELECTORS: readonly (ControlAction | undefined)[] = [undefined,
    ...ESCORT_CATEGORIES.map(c => ESCORT_CATEGORY_SELECTORS[c])];
/** Row 1..5 -> the category its orders address (row 1: every one). */
const ROW_CATEGORIES: readonly (EscortCategory | undefined)[] = [undefined,
    ...ESCORT_CATEGORIES];

export interface EscortPanelHost {
    /** Whether the local player has any direct escorts right now. */
    hasEscorts(): boolean;
    /** Puts a line on the status line. */
    message(text: string): void;
    /**
     * Whether a row can be selected: the original skips a grey row (no
     * escorts in its category), keeping the selection where it was
     * (reference "Escort order status lines, escortorders": `2` and `5` on
     * grey Fighters / Freighters rows left Warships selected, and the next
     * order went to the Warships). Every row when absent.
     */
    rowEnabled?(row: number): boolean;
    /** An order key went out (panel open or closed), for the category of
     * the selected row (undefined: every category). */
    ordered?(command: EscortCommand, category: EscortCategory | undefined): void;
    /** Plays a UI sound (reference "Escort command sounds, escortsounds":
     * `e` opening or closing the panel plays snd 150, `e` with no escorts
     * snd 153, picking a row that has escorts snd 152). Optional for specs. */
    playSound?(id: string): void;
}

/** snd 150: `e` opened or closed the escort panel. */
export const ESCORT_PANEL_TOGGLE_SOUND = 'nova:150';
/** snd 152: a row with escorts was picked (a number key or a click). */
export const ESCORT_PANEL_ROW_SOUND = 'nova:152';
/** snd 153 ("can't do that"): `e` with no escorts, with the status line
 * "You don't have any escorts." (the order keys stay silent then). */
export const ESCORT_PANEL_REFUSED_SOUND = 'nova:153';

/**
 * The panel's state and its say over the keyboard. `filter` takes one
 * batch of in-space control events and returns what should go on to the
 * simulation and the rest of the client: `e` and the row keys are
 * consumed while they act on the panel, and an order on rows 2-5 gains
 * its category selector.
 *
 * The self-close timer is driven by `advance`, which the display world
 * calls once per frame with that frame's elapsed time (client-local UI:
 * it never touches the simulation). Time is counted in the original's
 * frames, so a spec can step it frame by frame.
 */
export class EscortPanelController {
    open = false;
    selectedRow = 0;
    strings: EscortPanelStrings = ESCORT_PANEL_STRINGS;
    /** Original frames (fractional) since the panel opened or a row was
     * last selected. */
    private frames = 0;

    constructor(private readonly host: EscortPanelHost) { }

    /** Whole original frames since the panel opened or a row was last
     * selected (0 while closed). */
    get framesOpen(): number {
        return this.open ? Math.floor(this.frames) : 0;
    }

    /**
     * Moves the self-close timer on by `deltaMs` of display time, closing
     * the panel once it has gone ESCORT_PANEL_LIFETIME_FRAMES frames
     * without a row being selected.
     */
    advance(deltaMs: number) {
        if (!this.open || !(deltaMs > 0)) {
            return;
        }
        this.frames += deltaMs / ESCORT_PANEL_FRAME_MS;
        if (this.frames >= ESCORT_PANEL_LIFETIME_FRAMES) {
            this.close();
        }
    }

    filter(events: readonly ControlEvent[]): ControlEvent[] {
        const passed: ControlEvent[] = [];
        for (const event of events) {
            if (event.action === 'escorts') {
                if (event.state === 'start') {
                    this.toggle();
                }
                continue; // The simulation has no use for it.
            }
            if (!this.open) {
                if (event.state === 'start'
                    && ORDER_ACTIONS.has(event.action)) {
                    this.host.ordered?.(event.action as EscortCommand,
                        undefined);
                }
                passed.push(event);
                continue;
            }
            const row = ROW_ACTIONS.get(event.action);
            if (row !== undefined && event.state !== false) {
                if (event.state === 'start') {
                    this.selectRow(row);
                }
                continue;
            }
            // An order neither closes the panel nor restarts its timer.
            if (event.state === 'start' && ORDER_ACTIONS.has(event.action)) {
                const selector = ROW_SELECTORS[this.selectedRow];
                if (selector) {
                    passed.push({ action: selector, state: 'start' });
                }
                this.host.ordered?.(event.action as EscortCommand,
                    ROW_CATEGORIES[this.selectedRow]);
            }
            passed.push(event);
        }
        return passed;
    }

    /** Selects a row (a row key or a click) and restarts the timer; a grey
     * row (EscortPanelHost.rowEnabled) is skipped and the timer runs on
     * (GUESS: not timed on the original). */
    selectRow(row: number) {
        if (row >= 0 && row < ESCORT_PANEL_ROWS
            && (this.host.rowEnabled?.(row) ?? true)) {
            this.selectedRow = row;
            this.frames = 0;
            // A grey row is skipped silently (reference escortsounds).
            this.host.playSound?.(ESCORT_PANEL_ROW_SOUND);
        }
    }

    close() {
        this.open = false;
        this.frames = 0;
    }

    private toggle() {
        if (this.open) {
            this.close();
            this.host.playSound?.(ESCORT_PANEL_TOGGLE_SOUND);
            return;
        }
        if (!this.host.hasEscorts()) {
            this.host.message(this.strings.noEscorts);
            this.host.playSound?.(ESCORT_PANEL_REFUSED_SOUND);
            return;
        }
        this.host.playSound?.(ESCORT_PANEL_TOGGLE_SOUND);
        this.open = true;
        this.selectedRow = 0;
        this.frames = 0;
    }
}
