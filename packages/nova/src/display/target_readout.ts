/**
 * What the status bar's target pane shows in its bottom-left readout.
 * Pure so the rule is testable without PIXI:
 *  - A shïp Flags 0x0200 hull reads nothing at all (below).
 *  - A DISABLED target reads "Disabled" (bright text, replacing the
 *    shield/armor percent entirely — matching the original game's
 *    presentation, see ui_screenshots/status_bar/ship_disabled.jpg).
 *  - A rescue ship WAITING for its pilot (mïsn ShipStart 2,
 *    npc/system_hold.ts's waitingForRescue) reads "Waiting" the same way
 *    (reference "Contraband / rescue / A14, wave 19": "UFS Enterprise,
 *    Waiting"; then "Shield: 100%" once released). Both words are the
 *    stock STR# 2002 "misc strings" 346 / 347 (TARGET_DISABLED_TEXT,
 *    TARGET_WAITING_TEXT).
 *  - Otherwise shields show while any remain. Once they are gone, the
 *    hull's shïp Flags decide (EVN Bible ~:2522-2524; reference
 *    "Target pane health readout, shïp Flags 0x0100 / 0x0200",
 *    targethealth 2026-11-28):
 *    - 0x0100 ("Show % armor on target display instead of 'Shields
 *      Down'"), the human classes: "Armor: N%";
 *    - neither bit (the Polaris, Wraith, Vell-os ... classes): "Shields
 *      Down" (STR# 2002 #14), bright, in the Disabled slot — or, for a
 *      hull with no shield at all (max 0), "No Shields" (#13) from the
 *      start;
 *    - 0x0200 ("Don't show armor or shield state on status display",
 *      the Krypt Pod and the Ravens): nothing at all, at any health,
 *      not even "Disabled".
 *  The player's own shield / armor bars are drawn whatever the hull (the
 *  reference player flew a 0x0200 Raven with all three bars shown).
 */
export type TargetReadout =
    | { kind: 'disabled' }
    | { kind: 'waiting' }
    | { kind: 'shield', percent: number }
    | { kind: 'armor', percent: number }
    | { kind: 'shieldsDown' }
    | { kind: 'noShields' }
    | { kind: 'none' };

/** STR# 2002 index 346 (0-based), the disabled target's readout. */
export const TARGET_DISABLED_INDEX = 346;
export const TARGET_DISABLED_TEXT = 'Disabled';
/** STR# 2002 index 347, a waiting rescue ship's readout. */
export const TARGET_WAITING_INDEX = 347;
export const TARGET_WAITING_TEXT = 'Waiting';
/** STR# 2002 index 14: a flag-0x0100-less target whose shield is gone. */
export const TARGET_SHIELDS_DOWN_INDEX = 14;
export const TARGET_SHIELDS_DOWN_TEXT = 'Shields Down';
/** STR# 2002 index 13: the same for a hull with no shield at all. */
export const TARGET_NO_SHIELDS_INDEX = 13;
export const TARGET_NO_SHIELDS_TEXT = 'No Shields';

/**
 * The target hull's two readout bits (ShipData.targetShowsArmor /
 * hideTargetHealth: shïp Flags 0x0100 / 0x0200).
 */
export interface TargetHealthFlags {
    targetShowsArmor: boolean;
    hideTargetHealth: boolean;
}

/**
 * What a hull reads when no flags are known (a ship whose ShipData has not
 * loaded, a caller with no hull): the armor percent, the rule NovaJS used
 * for every ship before the flags were read and the one 225 of the 288
 * stock hulls set.
 */
export const SHOW_ARMOR_FLAGS: TargetHealthFlags = {
    targetShowsArmor: true, hideTargetHealth: false,
};

/** `status`: true (or 'disabled') for a disabled target, 'waiting' for a
 * rescue ship waiting for its pilot, false otherwise. `shield` / `armor`
 * are percents; `shieldMax` the shield's capacity (0: the hull has none). */
export function targetReadout(status: boolean | 'disabled' | 'waiting',
    shield?: number, armor?: number,
    flags: TargetHealthFlags = SHOW_ARMOR_FLAGS,
    shieldMax?: number): TargetReadout {
    // A 0x0200 hull hides even "Disabled": the Krypt Pod read nothing
    // from full health through its disablement (grey brackets) to its
    // destruction. "Waiting" goes with it (a GUESS: not measured, but it
    // shares the slot).
    if (flags.hideTargetHealth) {
        return { kind: 'none' };
    }
    if (status === true || status === 'disabled') {
        return { kind: 'disabled' };
    }
    if (status === 'waiting') {
        return { kind: 'waiting' };
    }
    if (shield && shield > 0) {
        return { kind: 'shield', percent: shield };
    }
    if (typeof armor !== 'number') {
        return { kind: 'none' };
    }
    if (!flags.targetShowsArmor) {
        return shieldMax !== undefined && shieldMax <= 0
            ? { kind: 'noShields' } : { kind: 'shieldsDown' };
    }
    // Stat.percent is current / max * 100, which is NaN for a stat
    // whose max is 0 — the stock Escape Pod (shïp nova:895) has no
    // shield and no armor at all. Nothing to have is 0% of it, not
    // "NaN%".
    return { kind: 'armor', percent: Number.isFinite(armor) ? armor : 0 };
}
