import { Entity } from 'nova_ecs/entity';
import { GovtData } from 'novadatainterface/govt_data';
import { govtDispositionTo, LegalRecords, LocalLaw } from '../reputation/index.js';
import { OutfitsState, OutfitsStateComponent, WeaponsState, WeaponsStateComponent } from '../ship/index.js';
import { flockRoot } from './allegiance.js';
import { NpcComponent } from './npc_component.js';

/**
 * ============================================================================
 * On sight: which ships go looking for a fight
 * ============================================================================
 *
 * The NPC brain (npc_decision.ts's NpcDecisionSystem) splits its ships in
 * two. WARSHIPS (AI 3) and INTERCEPTORS (AI 4) hunt every ship their
 * government counts as an enemy (govtDispositionTo 'enemy': the gövt
 * enemies classes, the xenophobic and always-attacks flags, and a legal
 * record in the CURRENT system below -CrimeTol when the government
 * enforces that system's law — reference A14, local_law.ts). TRADERS (AI 1 wimpy, AI 2 brave) never do: they
 * only react to a ship that has actually shot at them (AI 1 runs, AI 2
 * fights back while the odds hold).
 *
 * This module is that split, written once, so the brain and the IFF colour
 * (combat/hostility.ts's styleForTarget: target brackets, radar blips, the
 * 'r' key, the comm channel) read the same predicate and cannot disagree.
 * Reference K9 (docs/reference_experiments.md) and Matthew's ruling
 * (2026-11-23): "IFF bracket colors correspond to hostility regardless of
 * govt's stance." On the original, AI 1 traders of a govt hostile to the
 * player (by gövt 0x0004 or by the player's record) show YELLOW brackets
 * while that govt's warships, which attack, show red.
 */

/**
 * Whether a ship of this AI type, `armed` or not (isArmed), hunts its
 * government's enemies on sight: ARMED warships (3) and interceptors (4).
 * The cases of NpcDecisionSystem's AI switch that read its hostiles list
 * are exactly these.
 *
 * An UNARMED one hunts nobody (reference "Unarmed on-sight hostiles
 * (unarmed)", docs/reference_experiments.md): on the original an AI 3 of
 * the always-attacks-the-player gövt 362 with no weapon shows YELLOW
 * corners where its armed twin shows red, the player's escorts on an
 * untargeted `f` leave it alone, and it never closes on the player (wave
 * 36). Nor does it fight back: shot by the player it stayed yellow
 * (NpcDecisionSystem gives an unarmed hunter no `retaliation` either).
 */
export function huntsOnSight(aiType: number | undefined,
    armed: boolean): boolean {
    return armed && (aiType === 3 || aiType === 4);
}

/**
 * WHAT COUNTS AS ARMED for hunting on sight (huntsOnSight): the ship
 * mounts a weapon that is not a fighter bay. Reference "Unarmed on-sight
 * hostiles (unarmed)", docs/reference_experiments.md, immobile AI 3 discs
 * of the always-attacks gövt 362 on the original:
 *  - no weapon: yellow (fnotarget; wave 36: it never closes in);
 *  - a point-defense turret alone (Guidance 9): RED, and it shot at the
 *    player;
 *  - a gun with wëap Flags2 0x0100 "AI ships won't use this weapon"
 *    alone: RED (it never fired);
 *  - a fighter bay alone, with two fighters or with none: yellow, and no
 *    fighter was ever launched.
 *  - an ammo-using weapon alone (reference U1, 2026-11-30): RED and
 *    attacks while ammo > 0 (mobile traffic and mission-placed alike),
 *    YELLOW and passive at 0 rounds, flipping immediately from red to
 *    yellow the instant the final round is spent.
 *
 * A bay is the one weapon whose synced state has no `reach` (WeaponState
 * .reach: "Absent for a bay, whose reach is unbounded"; the brave trader's
 * "unarmed or bay-only, there is no reach" reads it the same way). An
 * ammo-using weapon carries its synced `ammoOutfits` list (derived in
 * outfit_plugin.ts), checked against the ship's synced OutfitsState.
 *
 * `weapons` undefined (not derived yet: its outfit data is still loading)
 * is no verdict and reads ARMED, the stance every ship had before this
 * rule, so a cold cache never paints a warship neutral for a tick.
 *
 * Synced state only (WeaponsState + OutfitsState), so the corners, the NPC
 * brain and the escort brains on every peer reach the same answer.
 */
export function isArmed(weapons: WeaponsState | undefined,
    outfits?: OutfitsState | undefined): boolean {
    if (weapons === undefined) {
        return true;
    }
    for (const state of weapons.values()) {
        if (state.count <= 0 || state.reach === undefined) {
            continue;
        }
        if (state.ammoOutfits !== undefined) {
            if (!outfits || !state.ammoOutfits.some(
                id => (outfits.get(id)?.count ?? 0) > 0)) {
                continue;
            }
        }
        return true;
    }
    return false;
}

/** isArmed over a ship entity's own synced WeaponsState + OutfitsState. */
export function entityArmed(entity: Entity): boolean {
    return isArmed(entity.components.get(WeaponsStateComponent),
        entity.components.get(OutfitsStateComponent));
}

/**
 * Whether a ship flying AI `aiType`, `armed` or not (isArmed), for
 * government `selfGovt` attacks a
 * ship of government `otherGovt` (with `otherRecords`, its legal records
 * when it is a player) on sight, before either has fired, in a system
 * where `law` is in force: it hunts (huntsOnSight) and its government
 * counts the other as an enemy (govtDispositionTo — the same call, with
 * the same local law, ränk 0x0100 suppression and contraband detection
 * (`otherDetectedBy`, contraband_target.ts's contrabandDetectedBy), that
 * NpcDecisionSystem makes for its hostiles list).
 *
 * Range and MaxOdds are deliberately not part of it. They decide WHEN a
 * hunter engages (an interceptor stays near its planet, a warship
 * outmatched holds off), not WHETHER it is hostile.
 */
export function attacksOnSight(aiType: number | undefined, armed: boolean,
    selfGovt: GovtData | undefined, otherGovt: GovtData | undefined,
    otherRecords: LegalRecords | undefined, law: LocalLaw,
    otherRankSuppresses?: boolean, otherDetectedBy?: string): boolean {
    return huntsOnSight(aiType, armed) && govtDispositionTo(selfGovt, otherGovt,
        otherRecords, law, otherRankSuppresses, otherDetectedBy) === 'enemy';
}

/**
 * The AI type that decides whether `uuid` attacks on sight: its own
 * NpcComponent's, or, for a ship with no NPC brain of its own, its flock
 * root's (allegiance.ts's flockRoot). The second case is an NPC carrier's
 * bay fighter: it has no NpcComponent and flies on the escort command its
 * carrier gives it, so it goes hunting exactly when the carrier does.
 * Undefined for a ship nobody's NPC brain flies (another player's ship, a
 * player's own escorts), which hunts nobody on sight.
 */
export function onSightAiType(uuid: string, entity: Entity,
    getEntity: (uuid: string) => Entity | undefined): number | undefined {
    const own = entity.components.get(NpcComponent)?.aiType;
    if (own !== undefined) {
        return own;
    }
    const root = flockRoot(uuid, getEntity);
    if (root === undefined || root === uuid) {
        return undefined;
    }
    return getEntity(root)?.components.get(NpcComponent)?.aiType;
}
