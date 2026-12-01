import * as t from 'io-ts';
import { Component } from 'nova_ecs/component';

/**
 * Escort command state (see escort_command_plugin.ts for the systems).
 * Split into its own module so bay_plugin (which stamps the default
 * command on launched fighters) and the command plugin (which imports
 * bay_plugin's return-home flow) don't form an import cycle.
 */

export const EscortCommand = t.union([
    /** Hold formation on the leader. The default; commands reset to
     * this at the boundaries where escorts are (re)created — entering
     * a system and lifting off from a planet. */
    t.literal('formation'),
    /** Attack the ship snapshotted in `target` until it is destroyed,
     * then return to formation. Given with no target (the player had
     * none), the order stands and the escort keeps formation. */
    t.literal('attack'),
    /** Fly formation, but engage any iff-hostile ship that comes
     * within DEFEND_RADIUS; `target` holds the current intruder. */
    t.literal('defend'),
    /** Come to rest relative to the system and stay put (no anchor:
     * knocked around, it stops again where it is). */
    t.literal('holdPosition'),
    /** Return to the parent's bay and dock (bay-launched fighters);
     * plain escorts just return to formation. */
    t.literal('returnToBay'),
]);
export type EscortCommand = t.TypeOf<typeof EscortCommand>;

export const EscortCommandState = t.intersection([t.type({
    command: EscortCommand,
}), t.partial({
    /** attack: the commanded victim (the player's target at command
     * time), or, for an `untargeted` attack, the hostile currently being
     * engaged (absent while there is none). defend: the intruder
     * currently being engaged. */
    target: t.string,
    /** attack only: given with nothing targeted (`f` with no target), so
     * the escort goes after the owner's iff-hostile ships one after
     * another rather than one victim (escort_command_plugin.ts,
     * UNTARGETED ATTACK). */
    untargeted: t.literal(true),
    /** attack only, with `untargeted`: the victim a TARGETED attack named
     * before it handed over to the untargeted rule at that victim's
     * disable (escort_command_plugin.ts). `f` on it again changes nothing
     * (reference "Repeated targeted f (refsound)"). */
    named: t.string,
})]);
export type EscortCommandState = t.TypeOf<typeof EscortCommandState>;

/**
 * The victim an attack order names: the player's target when `f` was
 * given, also after the order handed over to the untargeted rule at that
 * victim's disable; undefined for `f` given with nothing targeted and for
 * every other order. `f` on this ship again is the same order (MEASURED,
 * reference "Repeated targeted f (refsound)": no status line and no voice,
 * whether the escorts were still finishing the disabled victim or had
 * moved on to another hostile; they stayed where they were).
 */
export function attackNamedVictim(
    state: Pick<EscortCommandState, 'command' | 'target' | 'untargeted' | 'named'>):
    string | undefined {
    if (state.command !== 'attack') {
        return undefined;
    }
    return state.untargeted ? state.named : state.target;
}

/**
 * The escort command panel's four categories (`e`; rows 2-5 after
 * "All Ships"), from shïp EscortType: "Tells Nova which of the four
 * categories of escorts to put this ship type into when organizing the
 * escort control menu" (EVN Bible).
 */
export const ESCORT_CATEGORIES =
    ['fighter', 'medium', 'warship', 'freighter'] as const;
export type EscortCategory = typeof ESCORT_CATEGORIES[number];

/**
 * The control actions that narrow an escort order to one category. They
 * have no keybinding: the escort panel (display/escort_panel.ts) puts the
 * selected row's action, as a 'start' edge, in the SAME input record as
 * the order key, and EscortCommandInputSystem reads only that edge — so a
 * selector left held by an earlier record never narrows a later order,
 * and nothing about the panel's state has to live in the simulation.
 * With no selector edge an order reaches every category (row 1, or the
 * panel closed).
 */
export const ESCORT_CATEGORY_SELECTORS = {
    fighter: 'escortSelectFighters',
    medium: 'escortSelectMedium',
    warship: 'escortSelectWarships',
    freighter: 'escortSelectFreighters',
} as const satisfies Record<EscortCategory, string>;

/** shïp inherentAI 1, "Wimpy trader". */
const AI_WIMPY_TRADER = 1;

/**
 * Which panel category an escort belongs to. shïp EscortType 0-3 is taken
 * as given (0 Fighter, 1 Medium Ship, 2 Warship, 3 Freighter).
 *
 * EscortType -1 is "Have the game try to figure it out at runtime"
 * (Bible), and how the original does that is unknown. Every stock hull
 * sets 0-3 explicitly; -1 occurs only in plug-ins (Arpia, Star Wars Mod).
 * The guess here follows how the stock data itself assigns types:
 *  - a ship launched from a bay is a Fighter (every stock bay ship is 0);
 *  - inherentAI 1, wimpy trader, is a Freighter (36 of the 37 stock
 *    wimpy-trader hulls are 3);
 *  - anything else is Medium, the commonest type. That includes an
 *    inherentAI 3 warship, MEASURED: the original listed the kit's Kit
 *    Escort (EscortType -1, AI 3, 4000 / 4000) under "3) Medium Ships"
 *    (reference "Mission escorts and bay-fighter hails, missionescort");
 *    the old "AI 3 is a Warship" guess (92 of 141 stock warship hulls are
 *    2) put it under Warships.
 * Out-of-range values and a hull whose data is missing get the same
 * guess.
 */
export function escortCategoryOf(
    ship: { escortType: number, inherentAI: number } | undefined,
    bayLaunched: boolean): EscortCategory {
    const explicit = ship ? ESCORT_CATEGORIES[ship.escortType] : undefined;
    if (explicit) {
        return explicit;
    }
    if (bayLaunched) {
        return 'fighter';
    }
    if (ship?.inherentAI === AI_WIMPY_TRADER) {
        return 'freighter';
    }
    return 'medium';
}

/**
 * Per-escort command state. Shared, serializer-registered simulation
 * state: commands arrive as player input records and must resolve
 * identically on every peer.
 */
export const EscortCommandComponent =
    new Component<EscortCommandState>('EscortCommand');

/**
 * Per-player escort orders, carried on the player's SHIP as
 * serializable sim state — deliberately NOT a client-local display
 * setting: `restrictTurretsToTarget` gates whether escort turrets FIRE,
 * which is shared simulation behavior; a client-local toggle would make
 * each peer simulate different shots (an instant desync). Toggled
 * through the ordinary control-input path (the unbound
 * 'escortRestrictFire' action), so it rides input records like every
 * other piece of player intent.
 */
export const EscortOrders = t.type({
    /** Restrict formation escorts' opportunistic turret
     * fire to the ship the player currently targets (still only if
     * that ship is iff-hostile). */
    restrictTurretsToTarget: t.boolean,
});
export type EscortOrders = t.TypeOf<typeof EscortOrders>;
export const EscortOrdersComponent = new Component<EscortOrders>('EscortOrders');
