import { Entity } from 'nova_ecs/entity';
import { FiringGroupComponent, firingImmune, victimFiringGroup } from '../ship/index.js';
import { OwnerComponent, TargetComponent } from '../ship/index.js';
import {
    applyAggression, flockRoot, isInFlock, isPlayerSideShip, NpcComponent,
    playerSideAggressor, sameFlock,
} from '../npc/index.js';
import { PointDefenseRule } from '../core/index.js';

/**
 * The player's flock — flockParent, isInFlock and MAX_FLOCK_DEPTH — lives in
 * npc/allegiance.ts, so the NPC decision step can ask the same question the
 * target brackets do; it is re-exported here for its many combat callers.
 */
export { flockParent, isInFlock, MAX_FLOCK_DEPTH } from '../npc/index.js';

/**
 * WHOM A POINT DEFENSE COVERS BESIDES ITS OWN SHIP: whether a missile
 * flying at `target` is prey for the point defense of the ship `source`
 * (point_defense.ts's `targetCovered`), under the room's `pointDefense`
 * rule (core/room_rules.ts). A missile at `source` itself, or at its
 * owner, is prey under both rules (isPointDefenseCandidate).
 *
 *  - 'original', measured on the reference Mac (docs/
 *    reference_experiments.md, "Point defense covering the fleet
 *    (pdcover)"): an escort covers its flock's LEADER (flockRoot: the
 *    player above a hired escort, the lead of an NPC fleet; GUESS: the
 *    player, not the carrier, above an escort's bay fighter) and nobody
 *    else. The player's hired escorts shot every missile a raider
 *    launched at the player, and an NPC fleet's escorts every missile the
 *    player launched at their lead; the player's own point defense never
 *    shot a missile at its escort, nor an escort one at its fellow escort
 *    right beside it, nor an NPC fleet's escort (or its lead) one at a
 *    fleetmate.
 *  - 'novajs', the default: the whole flock (sameFlock — the leader,
 *    every escort, their bay fighters), from any ship of it, the leader
 *    included (Matthew: "if one of them, or the main ship, is targeted by
 *    a missile that's in range of another's point defense, that one
 *    should try to shoot it down"). NPC fleets alike: the rule is one sim
 *    rule for every flock, not a player perk.
 *
 * Pure over synced components (the flock links), so every peer agrees.
 */
export function pointDefenseCovers(target: string | undefined,
    source: string, rule: PointDefenseRule,
    getEntity: (uuid: string) => Entity | undefined): boolean {
    if (target === undefined || target === source) {
        return false; // Its own ship: covered by the candidacy rule itself.
    }
    if (rule === 'novajs') {
        return sameFlock(target, source, getEntity);
    }
    return flockRoot(source, getEntity) === target;
}

/**
 * The two FLOCK facts a point defense candidate needs (point_defense.ts's
 * `inFlock` and `targetCovered`), in one place for the three callers
 * (the turret's choice in fire_weapon_plugin and the collision-time
 * twins in projectile_plugin / beam_plugin), so they can never disagree.
 *
 * `inFlock`: the candidate is our own side's — in the flock of the
 * turret's owner (`viewerUuid`) or of the turret's own ship (`source`),
 * or, for a missile, LAUNCHED by a ship of the turret ship's flock (the
 * leader's missile, a fellow escort's). The last clause matters once a
 * missile at a flock-mate is prey: the player's own missile locked on his
 * escort (or a fellow escort's on the player) is still ours, never prey.
 *
 * `targetCovered`: a missile's target is a ship the turret covers under
 * the room's rule (pointDefenseCovers); never for a ship.
 */
export function pointDefenseFlockFacts(uuid: string, entity: Entity,
    isShip: boolean, viewerUuid: string, sourceUuid: string,
    rule: PointDefenseRule,
    getEntity: (uuid: string) => Entity | undefined):
    { inFlock: boolean, targetCovered: boolean } {
    return {
        inFlock: pointDefenseInFlock(uuid, entity, isShip, viewerUuid,
            sourceUuid, getEntity),
        targetCovered: pointDefenseTargetCovered(entity, isShip, sourceUuid,
            rule, getEntity),
    };
}

/** pointDefenseFlockFacts's `inFlock` alone. */
export function pointDefenseInFlock(uuid: string, entity: Entity,
    isShip: boolean, viewerUuid: string, sourceUuid: string,
    getEntity: (uuid: string) => Entity | undefined): boolean {
    const launcher = isShip ? undefined
        : entity.components.get(OwnerComponent)?.owner;
    return isInFlock(uuid, viewerUuid, getEntity)
        || (viewerUuid !== sourceUuid
            && isInFlock(uuid, sourceUuid, getEntity))
        || (launcher !== undefined && launcher !== uuid
            && sameFlock(launcher, sourceUuid, getEntity));
}

/** pointDefenseFlockFacts's `targetCovered` alone. */
export function pointDefenseTargetCovered(entity: Entity, isShip: boolean,
    sourceUuid: string, rule: PointDefenseRule,
    getEntity: (uuid: string) => Entity | undefined): boolean {
    return !isShip && pointDefenseCovers(
        entity.components.get(TargetComponent)?.target, sourceUuid, rule,
        getEntity);
}

/**
 * Guided-missile provocation: locking a GUIDED missile onto a ship is
 * itself an act of war — the moment the missile spawns with a target,
 * that target turns hostile to the shooter (a brave trader fights
 * back, a wimpy trader runs, a warship engages), no damage required.
 * Called from the projectile spawn path (deterministic sim event on
 * every peer), NOT from the hit handler.
 *
 * Exempt: the shooter's own transitive flock (escorts and fighters —
 * a stray lock on your own wing is not a betrayal) and anything in
 * the shooter's firing group (fleetmates; the same immunity that
 * makes their shots pass through each other).
 *
 * Against an NPC the effect is the NPC aggression channel
 * (npc.aggressor), with the think timer zeroed so the reaction is
 * immediate rather than waiting out the current decision interval.
 * Against a PLAYER's ship — which has no NPC brain to provoke — it is
 * trigger (a) of the behavioral aggression rule (aggression.ts): the
 * shooter is hostile to that player for the next 30 seconds. A ship
 * can be neither (an unmanned hulk), in which case there is simply
 * nobody to provoke; `now` is the sim clock in milliseconds.
 */
export function provokeGuidedLock(target: string, source: string | undefined,
    ownerRoot: string,
    getEntity: (uuid: string) => Entity | undefined, now: number): void {
    const victim = getEntity(target);
    if (!victim) {
        return;
    }
    if (isInFlock(target, ownerRoot, getEntity)) {
        return;
    }
    const shooter = source ? getEntity(source) : undefined;
    const shooterGroup = shooter?.components.get(FiringGroupComponent)?.group
        ?? ownerRoot;
    const victimGroup = victimFiringGroup(
        victim.components.get(FiringGroupComponent),
        victim.components.get(OwnerComponent)?.owner, target);
    if (firingImmune(shooterGroup, victimGroup, undefined, undefined)) {
        return;
    }
    // ONE answer for "who shot me": the same firing-group-root resolution
    // the damage path uses (aggression_plugin's damagerRoot — group root,
    // else the concrete firer). Crediting the concrete firer here while
    // damage credited the root split one escort's missile into two
    // different aggressor entries on the victim (review finding M1,
    // 2026-08-15).
    const aggressor = shooter?.components.get(FiringGroupComponent)?.group
        ?? source ?? ownerRoot;
    const npc = victim.components.get(NpcComponent);
    if (npc) {
        // A PLAYER's flock is the exception, as on the damage path
        // (npc_targeting.ts's responsibleShip): the NPC goes after the
        // escort that locked on, not the player (reference "A trader shot
        // by the player's escort, wave 12"). The player-side aggression
        // record below keeps the root.
        npc.aggressor = isPlayerSideShip(aggressor, getEntity)
            ? playerSideAggressor(source, getEntity) ?? aggressor
            : aggressor;
        npc.nextDecision = 0;
    }
    // A lock draws no blood, but it is hostile on its face, so it flips
    // the pair hostile outright rather than feeding the damage
    // accumulator.
    applyAggression(victim, aggressor, now,
        { damage: 0, deliberate: true });
}
