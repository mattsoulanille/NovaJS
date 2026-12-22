import { Entities, UUID } from 'nova_ecs/arg_types';
import { Optional } from 'nova_ecs/optional';
import { EntityMap } from 'nova_ecs/entity_map';
import { Angle } from 'nova_ecs/datatypes/angle';
import { Position } from 'nova_ecs/datatypes/position';
import { MovementState, MovementStateComponent } from 'nova_ecs/plugins/movement_plugin';
import { WeaponData } from 'novadatainterface/weapon_data';
import { SimulationGameDataInterface } from '../../client/gamedata/simulation_game_data.js';
import { System } from 'nova_ecs/system';
import { EscortCommandComponent, MissionShipComponent } from '../player/index.js';
import { SimulationGameDataResource } from '../core/index.js';
import { JumpComponent } from '../travel/index.js';
import { flockPlayer } from './allegiance.js';
import { aimsWithHull, MINE_AIM_TOLERANCE, minesWith } from './npc_mining.js';
import { NpcComponent } from './npc_component.js';
import { NpcDecisionSystem } from './npc_decision.js';
import { NpcPlunderBoardSystem } from './npc_plunder_board.js';
import { TargetComponent } from '../ship/index.js';
import { suicideWeaponInReachState } from '../ship/index.js';
import { WeaponsState, WeaponsStateComponent } from '../ship/index.js';

/**
 * NPC trigger control: holds the weapons' `firing` flags for the mode and
 * target NpcDecisionSystem chose (see the AI overview in npc_ai_plugin.ts).
 */

/**
 * An NPC fires each weapon whenever its target is inside THAT weapon's own
 * reach (synced WeaponState.reach, or its submunitions' subReach when they
 * carry farther), guided missiles included. MEASURED (reference "A dry
 * standoff hull that is held ... (ammohold)", finding 5): a standoff disc
 * whose guided missile reaches 3,300 px fired its whole magazine from
 * 1,034-1,056, 1,426-1,442 and 1,798-1,814 px, where NovaJS had a flat
 * 1,200 px for every weapon. A weapon with no bounded reach (a bay)
 * launches within this, the old flat radius (unmeasured).
 */
export const NPC_UNBOUNDED_FIRE_RANGE = 1200;

/** Whether an NPC's weapon (its synced state) reaches a target
 * `distanceSquared` away (squared px, center to center). */
export function npcWeaponReaches(
    state: { reach?: number, subReach?: number },
    distanceSquared: number): boolean {
    const reach = Math.max(state.reach ?? NPC_UNBOUNDED_FIRE_RANGE,
        state.subReach ?? 0);
    return distanceSquared <= reach * reach;
}

/**
 * An NPC fires a weapon that points where the HULL points (a fixed gun, a
 * rocket, a fixed beam) only while its nose is within this angle (rad) of
 * its target. GUESS for the angle (the miners' MINE_AIM_TOLERANCE); the
 * rule itself follows the reference: an NPC's fixed-gun fire goes AT its
 * target ("Standoff attacks": a bolt every 1.8 s "at the player" from the
 * hold; short guns "about once a pass" on attack passes), and escorts
 * whose only weapons are fixed guns never fired from a formation slot
 * that did not point them at a raider ("E-fight wave 5").
 */
export const NPC_FIXED_AIM_TOLERANCE = 0.25;

/** Front / rear quadrant half-angle: combat's QUADRANT_HALF_ANGLE (Bible
 * Guidance 7 / 8, "+/-45° off the ship's nose"), with its boundaries. */
const QUADRANT_HALF_ANGLE = Math.PI / 4;

/**
 * Whether an NPC's `weapon` bears on a target at `target`: a hull-aimed
 * weapon (wëap Guidance unguided / rocket / beam) within
 * NPC_FIXED_AIM_TOLERANCE of the nose; a front- or rear-quadrant gun
 * with the target in its own quadrant (out of it the gun fires straight
 * along its axis, as a player's does, reference "Turret blind spots" wave
 * 45: for an NPC that is a shot at nothing, so it holds; GUESS, the
 * original's NPC was not watched with its target out of the arc); every
 * other weapon (turrets, guided missiles, bombs, bays, point defence) aims
 * or steers itself and always bears. Without this an NPC sprayed its
 * fixed guns wherever its hull pointed while turning onto its target, and
 * round the whole circle while it spun on the spot (see steerNoseOnHold,
 * npc_steering.ts): Matthew's "NPCs sometimes fire randomly in all
 * directions rather than firing at their target" (2026-11-30).
 */
export function npcWeaponBears(weapon: WeaponData,
    movement: Pick<MovementState, 'position' | 'rotation'>,
    target: Position): boolean {
    if (!('guidance' in weapon)) {
        return true;
    }
    const guidance = weapon.guidance;
    if (guidance !== 'unguided' && guidance !== 'rocket'
        && guidance !== 'beam' && guidance !== 'frontQuadrant'
        && guidance !== 'rearQuadrant') {
        return true;
    }
    const toTarget = target.subtract(movement.position);
    if (toTarget.lengthSquared < 1e-12) {
        return true;
    }
    const bearing = Math.abs(Angle.fromAngleLike(movement.rotation)
        .distanceTo(toTarget.angle).angle);
    switch (guidance) {
        case 'frontQuadrant':
            return bearing < QUADRANT_HALF_ANGLE;
        case 'rearQuadrant':
            return bearing > 3 * QUADRANT_HALF_ANGLE;
        default:
            return bearing <= NPC_FIXED_AIM_TOLERANCE;
    }
}

/**
 * A miner's trigger (mode 'mine', npc_mining.ts): every weapon it mines
 * with (minesWith) fires at the rock while the rock is within that
 * weapon's reach and, for a fixed gun or beam, while the nose is within
 * MINE_AIM_TOLERANCE of it; everything else holds. Weapon data comes from
 * the same staged cache the attack branch reads. No PRNG.
 */
function fireAtRock(rockUuid: string | undefined,
    weapons: WeaponsState, movement: MovementState, entities: EntityMap,
    gameData: SimulationGameDataInterface) {
    const rock = rockUuid === undefined ? undefined
        : entities.get(rockUuid)?.components.get(MovementStateComponent);
    const toRock = rock?.position.subtract(movement.position);
    const distanceSquared = toRock?.lengthSquared ?? Infinity;
    const aimed = toRock !== undefined && distanceSquared > 0 && Math.abs(
        movement.rotation.distanceTo(toRock.angle).angle) <= MINE_AIM_TOLERANCE;
    let minerWeaponsOnly = false;
    for (const [id, weapon] of weapons) {
        const data = gameData.data.Weapon.getCached(id);
        if (weapon.count > 0 && data && 'asteroidMiner' in data
            && data.asteroidMiner) {
            minerWeaponsOnly = true;
            break;
        }
    }
    for (const [id, weapon] of weapons) {
        const data = gameData.data.Weapon.getCached(id);
        if (!rock || !data || weapon.count <= 0
            || !minesWith(data, minerWeaponsOnly)
            || weapon.reach === undefined
            || distanceSquared > weapon.reach * weapon.reach
            || (aimsWithHull(data) && !aimed)) {
            weapon.firing = false;
            continue;
        }
        weapon.target = rockUuid;
        weapon.firing = true;
    }
}

/**
 * Fires every weapon at the NPC's target while attacking and in range;
 * ceases fire otherwise.
 *
 * BAYS INCLUDED: a bay's ammo is its fighters (weapon_parse's
 * AmmoTypeParse), so the magazine bounds the total and the reload clock
 * paces the launches. No separate "has a target" gate is needed here —
 * `inRange` is already false unless the NPC is in attack mode with a
 * LIVE target entity, so an idle carrier never opens its hangar.
 * Launched fighters are pointed at the carrier's victim by
 * NpcWingCommandSystem (escort_command_plugin). On the original a stock
 * Fed Carrier in ordinary traffic launched its Vipers and Anacondas at
 * the player it was attacking (reference_experiments "B NPC carrier
 * wave 5").
 *
 * EXCEPT A MISSION SHIP PROTECTING A PLAYER. A mïsn ShipBehav 1 carrier
 * (a kit carrier and the stock Fed Carrier alike) fought raiders
 * attacking the player for 70 s with its own guns and NEVER launched
 * (reference "Q4"). Here that is a mission ship (MissionShipComponent) in
 * a player's flock (allegiance.ts's flockPlayer): ShipBehav 1 ships and
 * escort-goal ships, which mission_ship_spawn puts in formation on their
 * owner. Its bays hold; its other weapons fire as usual. Ships in the
 * flock that ARE the player's (hired or captured escorts) never reach
 * this system (the escort-command bail below): a carrier escort's bays
 * are pulled by EscortCommandBehaviorSystem's fireAt while it engages
 * (unmeasured on the original; GUESS, see there).
 *
 * A SHIP IN A JUMP SEQUENCE HOLDS ITS FIRE. NpcDecisionSystem bails on a
 * jumping ship so it cannot talk itself back into a fight, but bailing
 * PRESERVES the mode and target it was carrying when the sequence began —
 * so a ship already in 'attack' with a live victim goes on firing all
 * through its stop, its turn, its spin-up and its departure burn. That is
 * exactly the opposite of the "committed, so it disengages" the visible
 * sequence exists to show.
 *
 * WHO ACTUALLY REACHES THAT STATE. Not the NPC departure path:
 * departByJump is called from NpcSteeringSystem's 'flee' and 'depart'
 * arms, so the mode at the moment beginDepartureJump attaches the
 * component is structurally never 'attack'. The reachable case is a
 * FOLLOW jump. sweepableEscorts keys on the flock chain, not on
 * EscortCommandComponent, so an NPC FLEET ESCORT whose leader the player
 * captured (convertToEscort re-parents the leader onto the player; the
 * leader's own fleet escorts keep formation on it and are marked as the
 * player's) is swept into beginFollowJump while still running its own NPC
 * AI — including 'attack' with a live target, since it has no escort
 * command to make NpcDecisionSystem yield. Hired escorts, bay fighters
 * and mission ships all avoid it for their own reasons; this one does not.
 *
 * GATED, NOT CLEARED. The ship keeps its mode and target and simply does
 * not shoot while the JumpComponent is there; the weapons are released
 * (`firing = false`) on the tick the gate takes effect, which is what
 * stops a beam or a stream weapon that was already firing. Clearing the
 * target instead would be a one-way door: a sequence CANCELLED by a
 * disable (JumpDisableCancelSystem deletes the JumpComponent) would leave
 * the repaired ship blank and unable to defend itself until its next
 * think tick. With the gate, the same ship resumes firing on the very
 * tick the component goes, at the target it already had.
 */
export const NpcFireControlSystem = new System({
    name: 'NpcFireControlSystem',
    args: [NpcComponent, WeaponsStateComponent, TargetComponent,
        MovementStateComponent, Optional(JumpComponent), Entities,
        SimulationGameDataResource,
        Optional(EscortCommandComponent), UUID,
        Optional(MissionShipComponent)] as const,
    step(npc, weapons, target, movement, jump, entities, gameData,
        escortCommand, uuid, missionShip) {
        if (escortCommand) {
            // A player-commanded escort: the escort command framework
            // (escort_command_plugin) owns its TRIGGERS as well as its
            // steering. The other two halves of this AI already yield
            // to it — NpcDecisionSystem and NpcSteeringSystem both bail
            // on EscortCommandComponent — and fire control not doing so
            // was Matthew's "escorts sometimes don't fire when
            // commanded; they just circle the enemy" playtest report.
            //
            // THE MECHANISM. Because NpcDecisionSystem bails, a
            // commanded escort's `npc.mode` is never 'attack', so
            // `inRange` below is always false and this system used to
            // clear `firing` on EVERY weapon of EVERY escort that has an
            // NpcComponent — while EscortCommandBehaviorSystem set those
            // very same flags in the same tick. Neither system ordered
            // itself against the other, and this one runs later, so its
            // cease-fire was the write that survived into the latched
            // state WeaponsSystem reads.
            //
            // WHY IT LOOKED INTERMITTENT RATHER THAN TOTAL. Not
            // flakiness — system order is deterministic
            // (topologicalSortList is a stable function of registration
            // order), so an affected escort NEVER fired. What varied was
            // WHICH ESCORT, because only some kinds carry NpcComponent
            // at all:
            //   - hired escorts (spawnHiredEscorts -> makeNpcShip) and
            //     captured prizes (convertToEscort keeps the NPC brain,
            //     only clearing mode/aggressor) HAVE it -> silent;
            //   - bay-launched fighters do NOT (bay_plugin builds them
            //     with makeShip) -> they fired correctly all along.
            // So the same player, in the same session, saw some escorts
            // shoot and others just circle.
            //
            // STEERING NEVER SHOWED IT: EscortCommandBehaviorSystem is
            // the only writer of a commanded escort's movement, so the
            // ship orbited its victim at standoff exactly as ordered
            // while its guns stayed cold — the reported symptom.
            //
            // Bailing (rather than ordering the two systems) is what
            // keeps ALL of the escort framework's firing decisions
            // intact, not just the attack case: hold-fire while
            // landing/jumping, holdPosition's cease-fire, and the
            // formation-time turret rule are equally
            // this system's to leave alone.
            //
            // NPC-CARRIER WINGS ARE COVERED, NOT ORPHANED. A bay fighter
            // launched by an NPC carrier carries EscortCommandComponent
            // too, and NpcWingCommandSystem mirrors the carrier's victim
            // onto it as an 'attack' command; EscortCommandBehaviorSystem
            // then fires its weapons. So the wings that reach this bail
            // have a live trigger-owner either way.
            return;
        }
        if (jump) {
            // Committed to leaving: cease fire for the whole sequence.
            // Falling through with `inRange` false would do the same, but
            // saying it here keeps the reason legible and skips the range
            // math for a ship that is not allowed to shoot regardless.
            for (const [, weapon] of weapons) {
                weapon.firing = false;
            }
            return;
        }
        if (npc.mode === 'mine') {
            fireAtRock(npc.mineTarget, weapons, movement, entities, gameData);
            return;
        }
        const other = npc.mode === 'attack' && target.target
            ? entities.get(target.target)?.components
                .get(MovementStateComponent)
            : undefined;
        const distanceSquared = other === undefined ? Infinity
            : other.position.subtract(movement.position).lengthSquared;
        // Walked only when there is something to shoot at; it reads the
        // synced flock links alone, so every peer agrees.
        const protector = other !== undefined && missionShip !== undefined
            && flockPlayer(uuid, id => entities.get(id)) !== undefined;
        for (const [id, weapon] of weapons) {
            // Point defence fires on its own whatever this flag says
            // (WeaponsSystem), at prey it picks inside its OWN reach
            // (fire_weapon_plugin choosePointDefenseTarget): a missile
            // flying at its ship, or a hostile PD-vulnerable ship. The
            // flag only names the exit point's preferred target.
            if (other === undefined
                || !npcWeaponReaches(weapon, distanceSquared)) {
                weapon.firing = false;
                continue;
            }
            const weaponData = gameData.data.Weapon.getCached(id);
            if (weaponData == null) {
                continue;
            }
            if (protector && weaponData.type === 'BayWeaponData') {
                // Reference Q4: a carrier protecting the player keeps its
                // fighters in the hangar.
                weapon.firing = false;
                continue;
            }
            // Turret blind spots are NOT filtered here, on purpose. This
            // system holds a trigger; it does not decide what leaves the
            // barrel. A full turret whose target is in a blind sector is
            // refused by fireFromEntity (blind_spots.ts; a quadrant
            // turret there fires straight along its axis instead, the
            // same as the player's), which returns
            // without spawning a shot, without consuming ammo and
            // without restarting the reload clock — so latching `firing`
            // costs nothing and the turret opens up the instant the
            // target crosses into a live sector, with no per-weapon
            // geometry recomputed here every tick. The one AI site that
            // does need the predicate is the escort formation rule,
            // which CHOOSES a victim rather than just aiming at the
            // ship's existing target (escort_command_plugin).
            weapon.target = target.target;
            if (!npcWeaponBears(weaponData, movement, other!.position)) {
                // Not pointed at the target: hold (npcWeaponBears).
                weapon.firing = false;
                continue;
            }
            // A SUICIDE weapon (wëap AmmoType -999) is held to its own
            // suicideReach (its parent shot's, not its submunitions'):
            // firing one out of range does not waste a round, it wastes
            // the ship. Held until the shot can connect — see
            // weapon_range.ts. (The matching "close all the way in"
            // steering lives in escort_command_plugin, because in
            // practice a suicide weapon reaches the field on a bay
            // fighter, and every bay fighter is an escort.)
            weapon.firing =
                suicideWeaponInReachState(weapon, distanceSquared);
        }
    },
    // NpcPlunderBoardSystem is a #237 pin (shared: *): NpcAiPlugin's
    // registration order.
    after: [NpcDecisionSystem, NpcPlunderBoardSystem],
});
