import { Entities, GetEntity, UUID } from 'nova_ecs/arg_types';
import { Angle } from 'nova_ecs/datatypes/angle';
import { Position } from 'nova_ecs/datatypes/position';
import { Vector } from 'nova_ecs/datatypes/vector';
import { Optional } from 'nova_ecs/optional';
import {
    MovementPhysicsComponent, MovementState, MovementStateComponent,
    MovementSystem,
} from 'nova_ecs/plugins/movement_plugin';
import { TimeResource, TimeSystem } from 'nova_ecs/plugins/time_plugin';
import { System } from 'nova_ecs/system';
import { DisabledComponent } from '../ship/index.js';
import { EscortCommandComponent } from '../player/index.js';
import { JumpComponent, JumpSequenceSystem, JUMP_DISTANCE } from '../travel/index.js';
import { NpcComponent } from './npc_component.js';
import {
    INTERCEPTOR_ORBIT_RADIUS, NpcDecisionSystem, WAYPOINT_RADIUS,
} from './npc_decision.js';
import { chaserBlocksJump, departByJump, steerOutward } from './npc_departure.js';
import { FormationComponent, offFormationBusiness } from './npc_formation.js';
import {
    brakeInertialess, flyInertialess, inertialessPhysics, steerInertialessTo,
} from './inertialess_steering.js';
import { NPC_BOARD_APPROACH_SPEED, NPC_BOARD_REACH } from './npc_plunder.js';
import {
    CONTRABAND_SIT_RADIUS, CONTRABAND_SIT_SPEED, CONTRABAND_SIT_STOP_SPEED,
} from './contraband.js';
import { flownOff } from './contraband_target.js';
import {
    MINE_HOLD_SPEED, MINE_STANDOFF_FRACTION, miningReach, SCOOP_ARRIVE_RADIUS,
    SCOOP_ARRIVE_SPEED,
} from './npc_mining.js';
import { EscortLandingComponent } from '../player/index.js';
import { ShipDataComponent, ShipPhysicsComponent, unchargedTurnRate } from '../ship/index.js';
import { waitingForRescue } from './system_hold.js';
import {
    SHUTTLE_ARRIVE_RADIUS, SHUTTLE_DWELL_MS, SHUTTLE_ONE_STOP_DWELL_MS,
    SHUTTLE_REST_SPEED, shuttleTurnPoint,
} from './npc_shuttle.js';
import {
    RETREAT_STANDOFF_HOLD_SPEED, RETREAT_STANDOFF_MAX, RETREAT_STANDOFF_MIN,
} from './npc_retreat.js';
import { OutfitsStateComponent, TargetComponent, weaponStateHasRounds, WeaponsStateComponent } from '../ship/index.js';
import { BurstReloadingResource, updateNpcCloak } from './npc_cloak.js';
import { GATE_ENTER_RADIUS, GATE_ENTER_SPEED } from './npc_hypergate.js';

/**
 * Executes the mode NpcDecisionSystem chose (see the AI overview in
 * npc_ai_plugin.ts): the arrival primitive and the per-mode steering.
 */

// --- Tuning constants ---

/** How long a trader parks beside a planet, standing in for a landing.
 * Reference "Shuttles and T1 traders, wave 15": 70 parks of the original's
 * AI 1 traders, median 15.2 s (10-90% 12.2-17.9 s), 20-100 px from the
 * stellar's centre; no trader vanished on a planet (T1 waves 13-15), so
 * the park IS what the original shows. */
export const TRADER_DWELL_MS = 15_000;
/** Traders arrive at a planet within this distance... */
const PLANET_ARRIVE_RADIUS = 90;
/** ...and below this speed (matches AttemptLandingSystem's numbers:
 * dist^2 < 10000, speed^2 < 3000). */
const PLANET_ARRIVE_SPEED = 50;
/** Distance at which an arriving ship starts braking. */
const ARRIVE_SLOW_RADIUS = 400;
/** A cruising ship aims along its velocity error (cruise speed straight
 * at the goal, minus its velocity) PLUS a pull of this fraction of its
 * cruise speed straight at the goal (see steerArrive). The pull is what
 * the heading follows once the error has shrunk to nothing, so the nose
 * settles on the goal instead of on floating-point residue; it fades into
 * the error as the error grows, so there is no band edge to flip across.
 * Fitted, not measured: a quarter of cruise speed is far above the
 * residue (the error that set the heading before) and well below the
 * drift of the #316 Cargo Drone orbit the error-burn exists to cancel (a
 * sideways velocity of top speed is an error of 1.4 x top speed). It is
 * also the "on course" band for coasting in (ARRIVE_APPROACH_SPEED_FRACTION). */
export const ARRIVE_GOAL_PULL_FRACTION = 0.25;
/** Inside the slow radius, an arrival that must come in below top speed
 * cruises at this fraction of its arrival speed (see steerArrive). Fitted:
 * anything under 1 keeps a cruising ship out of the brake branch; 0.9
 * keeps the last stretch about as quick as it was (the old controller
 * hovered at the arrival speed), and the on-course band
 * (ARRIVE_GOAL_PULL_FRACTION) around it is wide enough that a ship
 * coasting in at just under the arrival speed is left alone. */
export const ARRIVE_APPROACH_SPEED_FRACTION = 0.9;
/** Attackers stop thrusting toward their target inside this range. */
const ATTACK_STANDOFF = 250;
/**
 * STANDOFF hulls (shïp Flags2 0x0002, "Ship prefers standoff attacks";
 * ShipAIFlags.prefersStandoff). MEASURED (reference "Standoff attacks
 * (shïp Flags2 0x0002)" and its round 2, 2026-11-28; seventeen runs):
 *
 *  - Shot from close by, the hull flies straight away at top speed for
 *    about STANDOFF_RETREAT_SECONDS and stops: the kit discs (135 px/s) at
 *    430-515 px, the Phoenix (Frunch'ek, 101 px/s) at 360-400.
 *  - Then it holds still, nose on its attacker, firing, wherever it is as
 *    long as its LONGEST weapon reaches, SUBMUNITIONS INCLUDED: discs with
 *    a 1,200 px gun held 500 px when they backed off from the player and
 *    900-960 px when they were already that far out when shot; with a
 *    short turret beside the long gun, 460-530 px; the Phoenix (2,200 px
 *    railgun) 376 px in one run, 990-1,130 in the other; a disc carrying
 *    the stock Nanites (a 187 px turret whose guided nanite flies another
 *    2,250 px) held 900-960 px for three minutes, its nanites homing in
 *    from there. Matthew: "They should try to be within range of their
 *    longest range weapon ... account for submunition distance."
 *  - A SWARMING standoff hull (Flags2 0x0001 too) closes to its weapons'
 *    OWN reach instead: the stock Krypt Pod (the same Nanites) backed off to
 *    about 790 px, crept in at 4-5 px/s and held 166 px (0.89 of 187), in
 *    both runs. GUESS that the swarm bit is the difference (the Krypt Pod
 *    is also inertialess); the swarm + standoff discs (a 1,200 px gun) and
 *    the Phoenix (also 0x0003) stayed well inside their own reach anyway.
 *  - Inside its reach every hull drifted slowly OUT (0.3-0.8 px/s, up to
 *    140 px in three minutes): not modelled, a hold is still.
 *  - A SHORT-reach hull, one whose retreat would carry it out of its own
 *    reach, stops well inside it (reference "The Vell-os Javelin's
 *    standoff (shïp 175)", 2026-12-01; Matthew: "the AI for it has it
 *    standing position too far from me to hit with the beam it's
 *    firing"): the stock Vell-os Javelin (inertialess, its longest weapon
 *    a 340 px turret beam, 169 px/s) shot from close by backed off to
 *    236-244 px (0.7 of 340) in three runs, not its 3.7 s of top speed;
 *    driven out to 950 px it flew straight back in at speed (not at a
 *    crawl) and held 199-226 px.
 *  - The stock Fed Patrol Boat (reference "A dry standoff hull that is
 *    held ... (ammohold)", 2026-12-21) held still 356-395 px out, just past
 *    its 350 px blasters, not 3.7 s of its speed (STANDOFF_SHORT_GUN_
 *    FRACTION); a 450 px/s disc backed off only to about 1,045 px
 *    (STANDOFF_RETREAT_MAX); with its Ravens spent it made attack passes
 *    (STANDOFF_MIN_REACH). NOT modelled: arriving from afar as on-sight
 *    hostile traffic it stopped at 500-600 px; provoked 1,490 px out it
 *    flew in THROUGH its target before backing off to its hold.
 *  - NOT modelled (one rig each, see the reference): a standoff hull
 *    HOSTILE ON SIGHT (pirate gövt) did not stand off at all: a kit disc
 *    with a 1,200 px gun made attack passes inside about 280 px, and the
 *    hostile Javelin hovered 150-330 px out with its beams only, within
 *    117 px with all its stock weapons (its dart bay too).
 */
/** How long the provoked retreat lasts, in seconds of top speed: the hull
 * backs off to this times its top speed (STANDOFF_APPROACH_FRACTION of its
 * longest reach when that is nearer; STANDOFF_REACH_FRACTION for a swarming
 * hull). MEASURED: 430-515 px at 135 px/s
 * (3.2-3.8 s), 360-400 px at 101 px/s (3.6-4.0 s). */
export const STANDOFF_RETREAT_SECONDS = 3.7;
/** ...and holds within this fraction of its longest weapon's reach (a
 * swarming hull closing to it from beyond). MEASURED: the Krypt Pod closed to 166 px of its 187 px
 * turret's reach (0.89). */
export const STANDOFF_REACH_FRACTION = 0.9;
/**
 * A (non-swarming) standoff hull backs off no farther than this fraction of
 * its longest weapon's reach, and flies in to it from beyond its band.
 * MEASURED: the Vell-os Javelin (340 px turret beam) stopped its retreat at
 * 236-244 px, three runs (0.69-0.72), and came back in to 199-226 px. Long
 * guns are unaffected: their retreat (STANDOFF_RETREAT_SECONDS) is nearer
 * (a kit disc with a 1,200 px gun backs off 500 px, 0.42 of its reach).
 */
export const STANDOFF_APPROACH_FRACTION = 0.7;
/** A SWARMING standoff hull beyond its hold closes at this speed (px/s).
 * MEASURED: the Krypt Pod (Flags2 0x0001 too) crept in at 4-5 px/s, twice.
 * A hull that does not swarm closes at top speed: the Vell-os Javelin flew
 * back in from 950 to about 210 px in about 6 s (reference "The Vell-os
 * Javelin's standoff"). */
export const STANDOFF_CREEP_SPEED = 4.5;
/** ...but only within this many px past its hold: farther out it closes at
 * top speed like any attacker. GUESS: the Krypt Pod crept from 790 px; a
 * ship that picks its fight from across the system is not seen crawling. */
export const STANDOFF_CREEP_RANGE = 1000;
/** A non-swarming standoff hull already inside its band but still closing
 * on its target faster than this (px/s; half its top speed for a slower
 * hull) is on its way in from beyond: it carries on to `near` rather than
 * stopping at the band's outer edge (stateless hysteresis; a hull shot
 * while sitting in its band, the disc at 900 px, is not closing and stays
 * put). Tuning value: under the 40 px/s an inertial hull's arrival slows
 * to (RETREAT_STANDOFF_HOLD_SPEED), so it is not let go on the way in. */
export const STANDOFF_CLOSING_SPEED = 20;
/** A hold is kept within this many px either side (steerStandoff's band).
 * A steering tuning value, not a measurement: the band the retreat
 * stand-off holds (60 px) at the same hold speed. */
export const STANDOFF_HULL_BAND = 30;
/**
 * An INERTIAL standoff hull holding (or creeping in to) its band flies
 * nose on its target (steerNoseOnHold) and leaves any velocity error of
 * up to this many ticks of its own thrust alone, apart from the closing
 * speed it can trim with the nose where it is. Fitted, not measured: the
 * deadband has to be wider than one tick of thrust (one tick can then
 * never flip the error round), and three ticks (6 px/s for a Striker, 10
 * with its AI afterburner) is still far under any drift the eye reads as
 * "moving" at a hold.
 */
export const STANDOFF_HOLD_DEADBAND_TICKS = 3;
/** ...and inside that deadband it only thrusts (to close in, or to stop an
 * outward drift) with its nose within this angle (rad) of the target, so
 * the trim never pushes it sideways. GUESS. */
export const STANDOFF_HOLD_THRUST_TOLERANCE = 0.2;
/** Outside the deadband, it burns along the error once its nose is within
 * this angle (rad) of it: the brake's alignment in steerArrive. */
const STANDOFF_HOLD_BURN_TOLERANCE = 0.4;
/**
 * A hull whose LONGEST working weapon is a FIXED gun (not a turret)
 * reaching less than this does not stand off at all: it makes ordinary
 * attack passes. MEASURED: kit hulls whose only gun was a fixed 150 px or
 * 250 px gun flew straight through the player and out to about 400 px,
 * again and again, firing once a pass (reference "Standoff attacks",
 * round 1); a stock Fed Patrol Boat whose Raven Rockets were spent, left
 * with its five 350 px Medium Blasters (NovaJS 355), did the same: passes
 * straight through the player and out to 250-440 px, one every 8-9 s,
 * for four minutes, five runs (reference "A dry standoff hull that is
 * held ... (ammohold)", finding 3); a 700 px fixed gun held (round 1's
 * `so_mid`). Between 355 and 700 px: GUESS, the middle.
 */
export const STANDOFF_MIN_REACH = 525;
/**
 * A (non-swarming) standoff hull backs off no farther than this times the
 * reach of its SHORTEST working fixed weapon (gun, rocket or missile: not
 * a turret, nor point defense, which picks its own prey and is never
 * aimed at the target: WeaponState.turreted), and flies in to it from
 * beyond its band. MEASURED (reference
 * ammohold, finding 4): the stock Fed Patrol Boat (180 px/s; five 350 px
 * Medium Blasters, NovaJS 355, beside its 1,633-1,800 px Raven Rockets)
 * held still 356-395 px out in six runs, whether it backed off from beside
 * the player (where 3.7 s of its top speed is 666 px) or was provoked
 * 1,490 px out and flew in; 380 / 355 = 1.07. Fits the other measured
 * holds, where this is never the nearest: the kit discs' only weapons
 * (700 / 1,200 px), round 2's 187 px TURRET beside a 1,200 px gun (held
 * 462-528 px), the Phoenix (Frunch'ek, its short chaingun a quadrant
 * turret), the Javelin (turret beams).
 * GUESS that it is the short FIXED gun that pulls the hold in: one stock
 * hull. Open question: is it the blasters' reach, or something about the
 * Raven ROCKETS (Guidance 6) or the hull? A long-missile disc (one guided
 * missile) held 1,430-1,800 px (far_mq / far_h). Unmeasured: a short fixed
 * gun under STANDOFF_MIN_REACH beside a long one, shot from close by (this
 * rule has it hold just past the short gun).
 */
export const STANDOFF_SHORT_GUN_FRACTION = 1.07;
/**
 * The provoked retreat never carries a standoff hull farther than this
 * (px). MEASURED once (reference ammohold `fast_m`): a disc of 450 px/s
 * (Speed 1000, Accel 1500) with a 3,300 px guided missile, shot beside the
 * player, backed off to 1,034-1,056 px, not 3.7 s of its top speed (1,665
 * px). Every slower hull measured backs off nearer than this. GUESS: one
 * run, and a cap is only the simplest reading (the retreat may instead be
 * shorter in time for a fast or quick-accelerating hull: the Patrol Boat's
 * 380 px is also 2.1 s of its speed, where STANDOFF_SHORT_GUN_FRACTION
 * reads it).
 */
export const STANDOFF_RETREAT_MAX = 1050;
/**
 * ...and for a TURRET (wëap Guidance 3 / 4 / 7 / 8, and point defense 9 /
 * 10, WeaponState.turreted: it needs no nose on
 * its target), this. MEASURED: the stock Krypt Pod, whose one weapon is
 * a 187 px Nanites turret, held 166 px, where a kit hull whose only weapon
 * was a 150 px turret made passes like the short fixed guns. Between 150
 * and 187 px: GUESS. The split from STANDOFF_MIN_REACH rests on the
 * Krypt Pod (an inertialess swarm hull besides): GUESS that the turret is
 * what lets it stand off that close.
 */
export const STANDOFF_MIN_TURRET_REACH = 160;

/** One weapon's synced fields standoffBand reads. */
type StandoffWeapon = {
    count: number, reach?: number, subReach?: number, turreted?: boolean,
    ammoOutfits?: readonly string[],
};

/** Where a standoff hull keeps its target: no nearer than `near` (it backs
 * off to it at top speed), no farther than `far` (from beyond it a
 * swarming hull creeps in to `far`, any other flies in to `near`), and
 * anywhere between it holds still. */
export interface StandoffBand {
    near: number;
    far: number;
}

/**
 * A standoff hull's band (StandoffBand), from its SYNCED weapon states
 * (WeaponState.reach / subReach / turreted, so every peer agrees), its top
 * speed and whether it swarms: `far` is STANDOFF_REACH_FRACTION of its
 * longest weapon's reach (its submunitions' when they carry farther,
 * unless the hull swarms: then the weapon's own), `near`
 * STANDOFF_RETREAT_SECONDS of top speed (never past STANDOFF_RETREAT_MAX),
 * never past `far` for a swarming hull, nor, for any other, past
 * STANDOFF_APPROACH_FRACTION of that reach or STANDOFF_SHORT_GUN_FRACTION
 * of its shortest fixed weapon's.
 * Undefined when that longest weapon reaches under STANDOFF_MIN_REACH (a
 * fixed gun) or STANDOFF_MIN_TURRET_REACH (a turret): it attacks like any
 * other hull (a disc whose only weapon was the Javelin's 260 px FIXED beam
 * made passes, reference "The Vell-os Javelin's standoff"). A
 * hull with no bounded reach (unarmed, bays only) has no `far`: it backs
 * off to `near` and otherwise holds where it is (GUESS).
 *
 * A weapon OUT OF AMMO is not counted (weaponStateHasRounds, against the
 * ship's synced `outfits`): its reach is nothing it can hit with. MEASURED
 * (reference ammohold, finding 3): a stock Fed Patrol Boat (Flags2 0x0002;
 * five 355 px Medium Blasters, four 1,633 px Raven Rocket pods) kept in
 * the system by mïsn ShipBehav 0 did not hold at the Ravens' reach once
 * they were spent (Matthew's playtest, 2026-12-21, saw NovaJS do that),
 * nor at the blasters': with the blasters under STANDOFF_MIN_REACH it made
 * attack passes.
 */
export function standoffBand(
    weapons: Iterable<readonly [string, StandoffWeapon]> | undefined,
    topSpeed: number, swarms = false,
    outfits?: ReadonlyMap<string, { count: number }>):
    StandoffBand | undefined {
    let longest: StandoffWeapon | undefined;
    let reach = 0;
    // The shortest working FIXED weapon's own reach
    // (STANDOFF_SHORT_GUN_FRACTION).
    let shortestFixed = Infinity;
    for (const [, state] of weapons ?? []) {
        if (state.count <= 0 || !weaponStateHasRounds(state, outfits)) {
            continue;
        }
        if (!state.turreted && state.reach !== undefined
            && state.reach < shortestFixed) {
            shortestFixed = state.reach;
        }
        const r = swarms ? state.reach : state.subReach ?? state.reach;
        if (r !== undefined && Number.isFinite(r)
            && (longest === undefined || r > reach
                || (r === reach && !state.turreted))) {
            longest = state;
            reach = r;
        }
    }
    const retreat = Math.min(STANDOFF_RETREAT_MAX,
        STANDOFF_RETREAT_SECONDS * Math.max(0, topSpeed));
    if (longest === undefined) {
        return { near: retreat, far: Infinity };
    }
    if (reach < (longest.turreted
        ? STANDOFF_MIN_TURRET_REACH : STANDOFF_MIN_REACH)) {
        return undefined;
    }
    const far = STANDOFF_REACH_FRACTION * reach;
    // A swarming hull holds at the edge of its own reach (the Krypt Pod);
    // any other backs off no farther than, and closes in to,
    // STANDOFF_APPROACH_FRACTION of it (the Vell-os Javelin), which only a
    // short-reach hull ever meets: a long gun's retreat is nearer.
    // A short fixed gun aboard pulls a hull that does not swarm in to just
    // past its reach (the Fed Patrol Boat's blasters, reference ammohold).
    return {
        near: swarms ? Math.min(retreat, far)
            : Math.min(retreat, STANDOFF_APPROACH_FRACTION * reach,
                STANDOFF_SHORT_GUN_FRACTION * shortestFixed),
        far,
    };
}
/** An orbiting ship (steerOrbit) that is this far off its circle steers
 * 45° off the tangent toward it; nearer, proportionally less. Fitted: a
 * gentle return (a fighter-speed hull covers it in about a second) that
 * does not have the nose chasing the radial error back and forth. */
export const ORBIT_CORRECTION_DISTANCE = 200;
/** ...and never more than atan(3), about 72° off the tangent, so a ship
 * far outside the circle (just launched, back from a chase) spirals in
 * rather than flying at the planet and having to turn through 90° at the
 * circle. */
const ORBIT_MAX_CORRECTION = 3;
/** How fast (per second) an orbiting ship turns its velocity onto its
 * course, on top of the circle's own rate: a velocity 0.1 rad off course
 * is asked to turn 0.2 rad/s faster. Fitted: closes a course error in
 * about half a second without overshooting it. */
const ORBIT_COURSE_GAIN = 2;

// --- Steering ---

/**
 * How far out a speed-limited arrival (steerArrive) starts slowing for
 * its goal: ARRIVE_SLOW_RADIUS, or the room the hull needs to turn around
 * at top speed (half a turn at its turn rate) and then brake from top
 * speed to `arriveSpeed`, whichever is farther. Only slow-turning fast
 * hulls need more than the slow radius (the Leviathan, nova:192, 481 px).
 */
export function arriveSlowRadius(physics: {
    acceleration: number, turnRate: number, speed: number,
}, arriveSpeed: number): number {
    if (!(physics.turnRate > 0) || !(physics.acceleration > 0)) {
        return ARRIVE_SLOW_RADIUS;
    }
    const flip = physics.speed * Math.PI / physics.turnRate;
    const brake = Math.max(0, physics.speed * physics.speed
        - arriveSpeed * arriveSpeed) / (2 * physics.acceleration);
    return Math.max(ARRIVE_SLOW_RADIUS, flip + brake);
}

/** The physics an NPC steering helper reads: ShipPhysics's fields, and its
 * `inertialess` flag (NpcSteeringSystem hands an inertialess hull's
 * EFFECTIVE numbers in, see inertialessPhysics). */
export interface ArrivePhysics {
    acceleration: number;
    turnRate: number;
    speed: number;
    inertialess?: boolean;
}

/** The step an inertialess arrival throttles over when its caller names
 * none: the simulation's fixed 60 Hz tick. Every in-simulation caller
 * passes the tick's own delta. */
const DEFAULT_DELTA_S = 1 / 60;

/**
 * Point-and-thrust arrival: steer toward the goal and burn while far;
 * inside the slow radius, turn retrograde and brake until slow.
 * Built from the same movement primitives the jump sequence's
 * 'stopping' stage uses. Returns true once arrived.
 *
 * An INERTIALESS hull (`physics.inertialess`) is flown by
 * arriveInertialess instead: turning retrograde and thrusting only flies
 * it the other way at the speed it already has, so it never slowed and
 * circled the goal for good. `delta_s` is the tick it throttles over.
 */
export function steerArrive(movement: MovementState, physics: ArrivePhysics,
    goal: Position, arriveRadius: number, arriveSpeed: number,
    delta_s = DEFAULT_DELTA_S): boolean {
    if (physics.inertialess) {
        return arriveInertialess(movement, physics, goal, arriveRadius,
            arriveSpeed, delta_s);
    }
    const toGoal = goal.subtract(movement.position);
    const distance = toGoal.length;
    const speed = movement.velocity.length;
    if (distance < arriveRadius && speed < arriveSpeed) {
        movement.accelerating = 0;
        movement.turnTo = null;
        movement.turnBack = false;
        return true;
    }
    // Time to stop at current speed vs. time to reach the goal:
    // brake when stopping distance (with margin) exceeds what's left.
    const stopDistance = physics.acceleration > 0
        ? speed * speed / (2 * physics.acceleration) : 0;
    // An arrival at top speed (a patrol waypoint) has no speed to shed on
    // the way in. Reading `speed > arriveSpeed` for it anyway braked a
    // ship burning at its speed cap, which rounding leaves a hair over it.
    const speedLimited = arriveSpeed < physics.speed;
    // Where a speed-limited arrival starts slowing: the slow radius, or
    // farther out if the hull needs more room than that to TURN AROUND (a
    // half turn at its turn rate, flown at top speed) and then brake from
    // top speed to the arrival speed. A slow-turning fast hull (the
    // Leviathan, nova:192: 67.5 px/s, 13.5 px/s^2, 30°/s, a 6 s flip
    // covering 405 px) began its flip at the slow radius and sailed
    // straight past the planet, 216 px out the far side, before it had
    // braked and could come back. Fixed per hull (top speed, a full half
    // turn) rather than from the current speed and the turn still left:
    // either of those shrinks as the ship comes round and slows, and let
    // it out of the brake, nose forward again, short of the planet.
    const slowRadius = speedLimited
        ? arriveSlowRadius(physics, arriveSpeed) : ARRIVE_SLOW_RADIUS;
    if (distance < Math.max(arriveRadius, stopDistance * 1.5)
        || (speedLimited && distance < slowRadius
            && speed > arriveSpeed)) {
        // Brake: turn retrograde, thrust when roughly aligned.
        movement.turnTo = null;
        movement.turnBack = true;
        movement.accelerating = 0;
        if (speed > arriveSpeed * 0.5) {
            const reverse = movement.velocity.angle.add(Math.PI);
            const misalignment = movement.rotation.distanceTo(reverse).angle;
            if (Math.abs(misalignment) < 0.4) {
                movement.accelerating = 1;
            }
        }
        return false;
    }
    // Cruise: thrust along (cruise speed straight at the goal) minus (the
    // current velocity), when roughly aligned. Pointing the nose at the
    // goal itself never burns off velocity ACROSS the line to it, and a
    // hull with a lot of top speed for its acceleration then orbits the
    // goal outside the braking radius forever (#316: the stock Cargo
    // Drone, Speed 400 / Accel 200, takes 5 s to reach top speed and did
    // exactly that). Burning along the velocity error cancels the drift
    // and reduces to "point at the goal" when there is none.
    //
    // The cruise speed is top speed, except on the last stretch (inside
    // the slow radius) of an arrival that has to come in slower than top
    // speed: there it is just under the arrival speed. Asking for top
    // speed there drove a ship that had just braked to the arrival speed
    // straight back over it, into the brake branch above, and it flipped
    // between "retrograde" and "nose on the goal" every second or so all
    // the way in (any hull faster than 50 px/s, at every planet).
    movement.turnBack = false;
    const slowing = speedLimited && distance < slowRadius;
    const cruiseSpeed = slowing
        ? Math.min(physics.speed, ARRIVE_APPROACH_SPEED_FRACTION * arriveSpeed)
        : physics.speed;
    const burn = toGoal.normalize(cruiseSpeed)
        .subtract(Vector.fromVectorLike(movement.velocity));
    const pull = ARRIVE_GOAL_PULL_FRACTION * cruiseSpeed;
    if (slowing && speed >= cruiseSpeed && burn.length <= pull) {
        // Coasting the last stretch in at (just under) the arrival speed,
        // on course and typically nose-back from the brake: no burn
        // wanted, so no turn either. The current heading, not null: a
        // null turnTo leaves the ship turning at whatever rate it last
        // turned.
        movement.turnTo = Angle.fromAngleLike(movement.rotation);
        movement.accelerating = 0;
        return false;
    }
    // Aim along the error plus a steady pull at the goal. On course the
    // error is a sliver whose DIRECTION is noise: at its speed cap a ship
    // is left an error that is all cross-track, 90° off its course, whose
    // sign flips as it flies. Steering by the bare error swung slow
    // freighters (a Leviathan or a Pegasus pottering in to a planet at
    // 40-50 px/s) back and forth by up to 90° every few seconds, all the
    // way in (Matthew, 2026-11-23: "Why so much wiggling?"). With the
    // pull the nose sits on the goal; the burn there tops the speed up,
    // or at the cap just swings the velocity onto the nose, mopping up
    // the drift. (A hard switch between "on the goal" and "along the
    // error" made patrolling warships ride the switch, swinging between
    // the two.)
    const aim = burn.add(toGoal.normalize(pull));
    // The aim can only vanish for a ship well over its cruise speed
    // straight at the goal (overspeed bleeding off); nose on the goal.
    const heading = aim.length > pull / 2 ? aim.angle : toGoal.angle;
    movement.turnTo = heading;
    const misalignment = movement.rotation.distanceTo(heading).angle;
    movement.accelerating = Math.abs(misalignment) < 0.6 ? 1 : 0;
    return false;
}

/**
 * Flies a plunder boarder (gövt Flags 0x1000, npc_plunder.ts) onto its
 * prize and keeps it there: the original's pirate flies the last stretch
 * in at about 29 px/s relative, stops dead centre on centre, and sits on
 * its prize for the dock ("NPC boarding approach (npcboard)").
 *
 * APPROACH (`docked` false). An inertial hull runs steerArrive IN THE
 * PRIZE'S FRAME: its position and velocity relative to the prize, the
 * goal the prize's centre, arriving inside NPC_BOARD_REACH below
 * NPC_BOARD_APPROACH_SPEED. So it matches a drifting prize's velocity on
 * the way in rather than arriving where the prize was. Its brake turns
 * retrograde to the RELATIVE velocity (an explicit heading: the
 * integrator's turnBack would turn against the absolute one). An
 * inertialess hull flies steerInertialessTo with the prize's velocity.
 * NpcPlunderBoardSystem decides when it has arrived (npcBoardArrived)
 * and starts the dock.
 *
 * DOCKED (`docked` true). Stopped dead on the prize: an inertial hull's
 * velocity is set to the prize's every tick, no thrust, heading held (the
 * original's pirate sat with no relative motion at all); an inertialess
 * one, whose integrator would undo a set velocity, keeps flying at the
 * prize's centre with its velocity.
 */
export function steerBoard(movement: MovementState, physics: ArrivePhysics,
    prize: MovementState, docked: boolean,
    delta_s = DEFAULT_DELTA_S): void {
    const prizePosition = Position.fromVectorLike(prize.position);
    const prizeVelocity = Vector.fromVectorLike(prize.velocity);
    if (physics.inertialess) {
        steerInertialessTo(movement, prizePosition, physics, delta_s,
            { goalVelocity: prizeVelocity });
        return;
    }
    if (docked) {
        movement.velocity = prizeVelocity;
        movement.accelerating = 0;
        movement.turnBack = false;
        movement.turnTo = Angle.fromAngleLike(movement.rotation);
        return;
    }
    const offset = Position.fromVectorLike(movement.position)
        .subtract(prizePosition);
    const relative: MovementState = {
        ...movement,
        position: new Position(offset.x, offset.y),
        velocity: Vector.fromVectorLike(movement.velocity)
            .subtract(prizeVelocity),
    };
    steerArrive(relative, physics, new Position(0, 0), NPC_BOARD_REACH,
        NPC_BOARD_APPROACH_SPEED, delta_s);
    movement.accelerating = relative.accelerating;
    if (relative.turnBack) {
        movement.turnBack = false;
        movement.turnTo = relative.velocity.angle.add(Math.PI);
    } else {
        movement.turnBack = false;
        movement.turnTo = relative.turnTo;
    }
}

/**
 * steerArrive for an INERTIALESS hull (inertialess_steering.ts): nose on
 * the goal, throttled to the speed it can still brake and turn from
 * (steerInertialessTo), so it comes in and stops on the goal rather than
 * circling it. Arrived inside `arriveRadius` below `arriveSpeed`, as an
 * inertial ship; then a speed-limited arrival (a planet, a hold point)
 * brakes to a stop where it is, heading held, and one at top speed (a
 * patrol waypoint) keeps its speed and heading, as an inertial ship
 * coasts on. A top-speed arrival needs only the radius: an inertialess
 * hull flies AT its cap, which `speed < arriveSpeed` may never pass.
 */
function arriveInertialess(movement: MovementState, physics: ArrivePhysics,
    goal: Position, arriveRadius: number, arriveSpeed: number,
    delta_s: number): boolean {
    const distance = goal.subtract(movement.position).length;
    const speedLimited = arriveSpeed < physics.speed;
    if (distance < arriveRadius
        && (!speedLimited || movement.velocity.length < arriveSpeed)) {
        if (speedLimited) {
            brakeInertialess(movement, physics.acceleration, delta_s);
        } else {
            movement.accelerating = 0;
            movement.turnBack = false;
            movement.turnTo = Angle.fromAngleLike(movement.rotation);
        }
        return true;
    }
    steerInertialessTo(movement, goal, physics, delta_s);
    return false;
}

/** steerBuzz's default: it burns while its nose is within this of the
 * heading it wants (radians). */
export const BUZZ_THRUST_TOLERANCE = 0.6;

/**
 * Flies straight at `goal` at TOP SPEED and through it, never braking: an
 * interceptor BUZZING a ship (mode 'scan'; contraband_scan.ts counts the
 * buzz as it passes, and the next think turns it for the next ship). The
 * reference cutters passed the ships they buzzed at full speed, mostly
 * 6-15 px off, and overshot 100-150 px before turning (reference "Scanner
 * behaviour after a scan (scanhover)"). An inertial hull steers its
 * velocity onto the line as steerArrive's cruise does (the velocity error
 * plus a pull at the goal); an inertialess one points its nose at the
 * goal. It burns while its nose is within `thrustTolerance` of the heading
 * it wants (BUZZ_THRUST_TOLERANCE; a player escort's attack run holds a
 * narrower one, ESCORT_RUN_THRUST_TOLERANCE in escort_command_plugin.ts).
 * No PRNG.
 */
export function steerBuzz(movement: MovementState, physics: ArrivePhysics,
    goal: Position, thrustTolerance = BUZZ_THRUST_TOLERANCE) {
    const toGoal = goal.subtract(movement.position);
    movement.turnBack = false;
    if (toGoal.length < 1e-6) {
        // On the goal: hold the heading and keep the burn on, so it passes.
        movement.turnTo = Angle.fromAngleLike(movement.rotation);
        movement.accelerating = 1;
        return;
    }
    let heading = toGoal.angle;
    if (!physics.inertialess) {
        const pull = ARRIVE_GOAL_PULL_FRACTION * physics.speed;
        const aim = toGoal.normalize(physics.speed)
            .subtract(Vector.fromVectorLike(movement.velocity))
            .add(toGoal.normalize(pull));
        if (aim.length > pull / 2) {
            heading = aim.angle;
        }
    }
    movement.turnTo = heading;
    const misalignment = movement.rotation.distanceTo(heading).angle;
    movement.accelerating = Math.abs(misalignment) < thrustTolerance ? 1 : 0;
}

/**
 * Circles `centre` at `radius` (an interceptor, AI 4, round its home
 * planet), in the direction the old orbit waypoints advanced: the
 * direction of increasing clock angle about the centre.
 *
 * The COURSE is the circle's tangent turned toward the circle by the
 * radial error (ORBIT_CORRECTION_DISTANCE, ORBIT_MAX_CORRECTION). The ship
 * flies it at top speed, thrusting whenever its nose is roughly where it
 * wants it, and steers its VELOCITY onto the course by where it points
 * that thrust: at top speed (the cap holds the speed) thrust at an angle
 * φ off the velocity turns it at acceleration * sin φ / speed, so the nose
 * leads the velocity by the φ that gives the turn rate wanted: the
 * circle's own rate (speed / radius) plus ORBIT_COURSE_GAIN times the
 * angle the velocity is off the course. On the circle that is a steady
 * lead (Firebird: 62° inside its velocity, Aurora Carrier: 12°), and the
 * nose turns round with the course at a steady rate, one way.
 *
 * Replaces chasing discrete orbit waypoints (45° apart, each re-aimed and
 * braked for within WAYPOINT_RADIUS), which swung fighter-speed hulls'
 * noses back and forth about once a second all the way round. A hull that
 * cannot turn tightly enough for the circle at top speed (sin φ would pass
 * 1) flies a wider one, held by the radial correction. Below a tenth of
 * top speed (setting off) the velocity has no useful direction and the
 * nose simply points along the course. No PRNG.
 */
export function steerOrbit(movement: MovementState, physics: {
    acceleration: number, speed: number,
}, centre: Position, radius: number) {
    const fromCentre = movement.position.subtract(centre);
    const distance = fromCentre.length;
    // On the centre itself any radial will do; take the nose.
    const radial = distance > 1e-9
        ? Vector.fromVectorLike(fromCentre).normalize(1)
        : movement.rotation.getUnitVector();
    // The radial turned a quarter clockwise: unit vectors are
    // (sin θ, -cos θ), so this is the unit vector at θ + π/2.
    const tangent = new Vector(-radial.y, radial.x);
    const correction = Math.max(-ORBIT_MAX_CORRECTION,
        Math.min(ORBIT_MAX_CORRECTION,
            (distance - radius) / ORBIT_CORRECTION_DISTANCE));
    const course = tangent.subtract(radial.scale(correction)).angle;
    const velocity = Vector.fromVectorLike(movement.velocity);
    const speed = velocity.length;
    let heading = course;
    if (speed > 0.1 * physics.speed && physics.acceleration > 0) {
        const offCourse = velocity.angle.distanceTo(course).angle;
        const turnRate = speed / radius + ORBIT_COURSE_GAIN * offCourse;
        const sinLead = Math.max(-1, Math.min(1,
            turnRate * speed / physics.acceleration));
        heading = velocity.angle.add(Math.asin(sinLead));
    }
    movement.turnBack = false;
    movement.turnTo = heading;
    const misalignment = movement.rotation.distanceTo(heading).angle;
    movement.accelerating = Math.abs(misalignment) < 0.6 ? 1 : 0;
}

/**
 * Holds a stand-off: get to the band `min`-`max` px from the enemy, on the
 * line through it, and once there (and slow) turn to face it so forward
 * guns bear. Uses the arrival primitive, so a ship running in at speed
 * brakes rather than sailing through the band. With the two ships on top
 * of each other the escape heading is the ship's own facing. By default
 * the gövt 0x0010 retreat's band (npc_retreat.ts, RETREAT_STANDOFF_MIN-
 * MAX); a standoff hull (Flags2 0x0002) holds within its standoffBand.
 */
export function steerStandoff(movement: MovementState, physics: ArrivePhysics,
    targetUuid: string, enemy: Position, min = RETREAT_STANDOFF_MIN,
    max = RETREAT_STANDOFF_MAX, delta_s = DEFAULT_DELTA_S) {
    const fromEnemy = movement.position.subtract(enemy);
    const mid = (min + max) / 2;
    const offset = fromEnemy.lengthSquared > 1e-12
        ? fromEnemy.normalize(mid)
        : movement.rotation.getUnitVector().scale(mid);
    const held = steerArrive(movement, physics, enemy.add(offset),
        (max - min) / 2, RETREAT_STANDOFF_HOLD_SPEED, delta_s);
    if (held) {
        movement.turnTo = targetUuid;
    }
}

/**
 * An INERTIAL standoff hull (shïp Flags2 0x0002) holding its band, or
 * creeping in to it: nose on its target, closing at `closingSpeed` (0 to
 * hold; STANDOFF_CREEP_SPEED to creep in). The reference hull "holds
 * still, nose on its attacker, firing" ("Standoff attacks (shïp Flags2
 * 0x0002)").
 *
 * WHY NOT THE ARRIVAL PRIMITIVE. These speeds are far below one tick of
 * an inertial hull's thrust: a Striker (nova:163, 121.5 px/s², 194 with
 * its AI afterburner) changes speed by 2-3 px/s a TICK, about the whole
 * 4.5 px/s creep. Flown by steerArrive (steering by the velocity error,
 * and braking retrograde to under 1 px/s to stop), every single-tick burn
 * overshot and flipped the error's direction, the nose chased it, and
 * the hull spun round and round on the spot, its fixed beam firing the
 * whole time: Matthew's "NPCs ... sort of just spin left and right at
 * random, firing their weapons" (a Striker fighting a Fed Destroyer in
 * Kania, 2026-11-30).
 *
 * So the velocity error (`closingSpeed` toward the target, minus the
 * velocity) is left alone within STANDOFF_HOLD_DEADBAND_TICKS ticks of
 * thrust: the nose stays on the target and thrusts, only while it points
 * there (STANDOFF_HOLD_THRUST_TOLERANCE), when that tick leaves the
 * closing speed still no faster than wanted. That stops an outward drift
 * (knockback pushes a hull AWAY from the guns hitting it) and creeps in,
 * without ever overshooting into a turn. A bigger error (coming out of
 * the retreat or a fast approach, a hard push across) is burned off
 * along the error, as the arrival does, until it is back inside. With
 * `stopInward` (the caller's: the hull is inside its hold), so is any
 * closing faster than half a tick of thrust, the creep it came in on:
 * nose-on thrust cannot stop that, and left alone it carried the hull
 * right through its band (the reference's Krypt Pod "crept 790 -> 166
 * px, then held 166 px still"). That costs one turn round and back, not a
 * spin: the burn leaves the closing speed within half a tick of zero,
 * under the trigger. Small drifts across, and in through the hold's own
 * +/- STANDOFF_HULL_BAND, are left: every hull of the reference drifted a
 * little at its hold.
 * `tickThrust` is the speed one tick of thrust gives this tick
 * (effective acceleration x delta). No PRNG.
 */
export function steerNoseOnHold(movement: MovementState, targetUuid: string,
    enemy: Position, closingSpeed: number, tickThrust: number,
    stopInward = false) {
    const toEnemy = enemy.subtract(movement.position);
    const along = toEnemy.lengthSquared > 1e-12
        ? toEnemy.normalize(1)
        : movement.rotation.getUnitVector();
    const velocity = Vector.fromVectorLike(movement.velocity);
    const error = along.scale(closingSpeed).subtract(velocity);
    const closing = velocity.dot(along);
    movement.turnBack = false;
    if (tickThrust > 0
        && (error.length > STANDOFF_HOLD_DEADBAND_TICKS * tickThrust
            || (stopInward && closing > closingSpeed + tickThrust / 2))) {
        const heading = error.angle;
        movement.turnTo = heading;
        movement.accelerating = Math.abs(movement.rotation
            .distanceTo(heading).angle) < STANDOFF_HOLD_BURN_TOLERANCE ? 1 : 0;
        return;
    }
    movement.turnTo = targetUuid;
    movement.accelerating = tickThrust > 0
        && closing + tickThrust <= closingSpeed
        && Math.abs(movement.rotation.distanceTo(along.angle).angle)
        < STANDOFF_HOLD_THRUST_TOLERANCE ? 1 : 0;
}

/**
 * Flies a miner to its rock and holds it there, nose on: within `reach`
 * and slow, it stops thrusting and turns to face the rock (NpcFireControl
 * fires); otherwise it arrives at a point MINE_STANDOFF_FRACTION of
 * `reach` off the rock, on the line from the rock to itself. Rocks drift
 * (10-50 px/s), so a rock that drifts out of reach is simply approached
 * again. No PRNG.
 */
export function steerMine(movement: MovementState, physics: ArrivePhysics,
    rockUuid: string, rock: Position, reach: number,
    delta_s = DEFAULT_DELTA_S) {
    const fromRock = movement.position.subtract(rock);
    const distance = fromRock.length;
    if (distance <= reach
        && movement.velocity.length <= 2 * MINE_HOLD_SPEED) {
        if (physics.inertialess) {
            // Not drifting on into the rock at the speed it came in with
            // (an inertialess hull keeps it): stop, facing the rock.
            brakeInertialess(movement, physics.acceleration, delta_s,
                rockUuid);
            return;
        }
        movement.turnTo = rockUuid;
        movement.turnBack = false;
        movement.accelerating = 0;
        return;
    }
    const standoff = MINE_STANDOFF_FRACTION * reach;
    const offset = fromRock.lengthSquared > 1e-12
        ? fromRock.normalize(standoff)
        : movement.rotation.getUnitVector().scale(standoff);
    if (steerArrive(movement, physics, rock.add(offset), standoff / 2,
        MINE_HOLD_SPEED, delta_s)) {
        movement.turnTo = rockUuid;
    }
}

/**
 * Executes the NPC's current mode every tick. Departing and fleeing
 * ships hand themselves to the hyperspace jump sequence (see the NPC
 * DEPARTURE section of npc_ai_plugin.ts's overview, and
 * npc_departure.ts); everything else steers here.
 */
export const NpcSteeringSystem = new System({
    name: 'NpcSteeringSystem',
    args: [NpcComponent, MovementStateComponent, ShipPhysicsComponent,
        TargetComponent, Optional(FormationComponent),
        Optional(EscortCommandComponent), Optional(EscortLandingComponent),
        Optional(DisabledComponent), Optional(JumpComponent),
        Optional(WeaponsStateComponent), Optional(MovementPhysicsComponent),
        TimeResource, Entities, GetEntity, UUID, BurstReloadingResource] as const,
    step(npc, movement, physics, target, formation, escortCommand, landing,
        disabled, jump, weapons, movementPhysics, time, entities, entity,
        uuid, burstReloading) {
        // An NPC's own cloak (shïp Flags2 0x0800 / 0x0100 / 0x0200), or a
        // follower cloaking with its leader (npc_cloak.ts), every tick,
        // whatever the arm below does or skips.
        updateNpcCloak(entity, npc, time.time, formation, escortCommand,
            (id) => entities.get(id), burstReloading);
        if (jump) {
            // Committed to the hyperspace jump: JumpSequenceSystem owns
            // this ship's controls until it leaves (it overrides them
            // anyway). A ship disabled mid-sequence is no exception here
            // any more: the general disabled-cancels-jump rule
            // (JumpDisableCancelSystem) has already taken the
            // JumpComponent away before this system runs, so a disabled
            // ship never reaches this branch at all. If it is repaired
            // later it falls through to the mode switch below and decides
            // to depart afresh, starting a whole new sequence.
            return;
        }
        if (landing) {
            // Following the player down to a planet (player_escort_plugin
            // steers this ship). Checked before the escort-command bail so
            // an escort without command state still yields.
            return;
        }
        if (escortCommand) {
            return; // Player-commanded: see escort_command_plugin.
        }
        // What the arrival helpers fly by: the ship's own physics, or for
        // an INERTIALESS hull the effective numbers the integrator applies
        // this tick (its throttle converts a speed change with them) and
        // the flag that hands it to arriveInertialess. An inertial ship's
        // steering reads its own physics, with the uncharged whole-degree
        // turn it really flies by (unchargedTurnRate, E6B wave 52) for
        // the arrival's turn-around room.
        const inertialess = inertialessPhysics(movementPhysics, physics);
        const steering: ArrivePhysics = inertialess
            ? { ...inertialess, inertialess: true }
            : {
                acceleration: physics.acceleration,
                turnRate: unchargedTurnRate(physics.turnRate),
                speed: physics.speed,
                inertialess: physics.inertialess,
            };
        if (waitingForRescue(entity)) {
            // A ShipStart-2 rescue ship waiting for the player holds still
            // where it is (system_hold.ts; reference wave 19: "Waiting").
            steerArrive(movement, steering,
                Position.fromVectorLike(movement.position), 1, 1,
                time.delta_s);
            return;
        }
        // Escorts holding formation are steered by FormationSystem —
        // unless they are off doing something of their own, a plunder run
        // included (a warship peeling out of formation to board a hulk
        // must not be dragged back to its station). One list with
        // FormationSystem's (offFormationBusiness), so exactly one of the
        // two steers.
        if (formation && entities.has(formation.leader)
            && !offFormationBusiness(npc.mode)) {
            return;
        }
        switch (npc.mode) {
            case 'travel': {
                const destination = npc.destination
                    ? entities.get(npc.destination)?.components
                        .get(MovementStateComponent)?.position
                    : undefined;
                if (!destination) {
                    return; // Decision system will re-plan.
                }
                // A SHUTTLE (it has a lane: npc_shuttle.ts) turns round
                // short of the stellar, between it and the lane's other
                // end, after a short pause; a trader parks beside it.
                const shuttle = npc.laneEnd !== undefined;
                const laneEnd = shuttle
                    ? entities.get(npc.laneEnd!)?.components
                        .get(MovementStateComponent)?.position
                    : undefined;
                const goal = shuttle
                    ? shuttleTurnPoint(Position.fromVectorLike(destination),
                        laneEnd && Position.fromVectorLike(laneEnd),
                        movement.position)
                    : Position.fromVectorLike(destination);
                const arrived = steerArrive(movement, steering, goal,
                    shuttle ? SHUTTLE_ARRIVE_RADIUS : PLANET_ARRIVE_RADIUS,
                    PLANET_ARRIVE_SPEED, time.delta_s);
                if (arrived) {
                    npc.mode = 'dwell';
                    // A shuttle's lane of one stop is a single visit
                    // (npc_shuttle.ts), with its own measured stop.
                    npc.until = time.time + (!shuttle ? TRADER_DWELL_MS
                        : npc.laneEnd === npc.destination
                            ? SHUTTLE_ONE_STOP_DWELL_MS : SHUTTLE_DWELL_MS);
                }
                break;
            }
            case 'dwell': {
                // Loiter: brake to a stop and sit. A trader leaves a
                // drift under 10 px/s. A SHUTTLE brakes to a standstill,
                // the last of it with part of a tick's thrust: on a lane
                // too short to fly (npc_shuttle.ts shuttleTurnPoint) it
                // must sit still between the stellars for good (reference
                // "Shuttles wave 16"), where a 10 px/s drift carried it
                // out of the arrival radius at every pause and back.
                if (inertialess) {
                    // An inertialess hull keeps its speed until it brakes:
                    // brake to a standstill, heading held (it would fly
                    // off along a retrograde turn at the same speed).
                    brakeInertialess(movement, inertialess.acceleration,
                        time.delta_s);
                    break;
                }
                movement.turnTo = null;
                movement.accelerating = 0;
                const speed = movement.velocity.length;
                const shuttle = npc.laneEnd !== undefined;
                const rest = shuttle ? SHUTTLE_REST_SPEED : 10;
                movement.turnBack = speed > rest;
                if (speed > rest) {
                    const reverse = movement.velocity.angle.add(Math.PI);
                    const thrust = shuttle && physics.acceleration > 0
                        && time.delta_s > 0
                        ? Math.min(1,
                            speed / (physics.acceleration * time.delta_s))
                        : 1;
                    // The partial last burn waits for a closer heading,
                    // or it leaves most of the speed sideways.
                    const aligned = thrust < 1 ? 0.1 : 0.4;
                    if (Math.abs(movement.rotation.distanceTo(reverse).angle)
                        < aligned) {
                        movement.accelerating = thrust;
                    }
                }
                break;
            }
            case 'patrol': {
                // An interceptor (AI 4) circles its home planet.
                const home = npc.aiType === 4 && npc.destination
                    ? entities.get(npc.destination)?.components
                        .get(MovementStateComponent)?.position
                    : undefined;
                if (home) {
                    steerOrbit(movement, physics,
                        Position.fromVectorLike(home),
                        INTERCEPTOR_ORBIT_RADIUS);
                    break;
                }
                if (!npc.waypoint) {
                    return;
                }
                steerArrive(movement, steering,
                    new Position(npc.waypoint[0], npc.waypoint[1]),
                    WAYPOINT_RADIUS, steering.speed, time.delta_s);
                break;
            }
            case 'board': {
                // Flying over to plunder a hulk (gövt Flags 0x1000). This
                // arm only STEERS; the arrival and the claim itself belong
                // to NpcPlunderBoardSystem, which sweeps in uuid order so
                // two warships reaching the same hulk on the same tick
                // cannot resolve differently on different peers.
                const prize = npc.boardTarget
                    ? entities.get(npc.boardTarget) : undefined;
                const prizeMovement =
                    prize?.components.get(MovementStateComponent);
                if (!prize || !prizeMovement
                    || !prize.components.has(DisabledComponent)) {
                    // Destroyed, jumped out, or patched up while we flew.
                    npc.mode = undefined;
                    npc.boardTarget = undefined;
                    delete npc.boardUntil;
                    return;
                }
                steerBoard(movement, steering, prizeMovement,
                    npc.boardUntil !== undefined, time.delta_s);
                break;
            }
            case 'scan': {
                // An interceptor (AI 4, contraband_scan.ts) flying at a ship
                // in mode 'scan'. This arm only STEERS: the scan of a player
                // ship and the count of a buzz are ContrabandScanSystem's,
                // in uuid order. A BUZZ (its target is not the ship it
                // buzzed last) goes straight through at top speed
                // (steerBuzz). A SIT (its target IS that ship: there is no
                // other ship to buzz) is a slow, tight arrival beside it
                // (contraband_target.ts's holdingScan; the reference
                // cutters sat still 23-51 px from a lone pilot); once it
                // has COME UP TO the ship (scanSatOn) it holds the spot, not
                // the ship (reference wave 19: a cutter does not follow a
                // clean ship that flies off): it moves after it no faster
                // than CONTRABAND_SIT_SPEED, and brakes where it is once the
                // ship is past CONTRABAND_SIT_LEASH (the decision step then
                // lets go).
                const quarryShip = npc.scanTarget
                    ? entities.get(npc.scanTarget) : undefined;
                const quarry = quarryShip?.components
                    .get(MovementStateComponent);
                if (!quarryShip || !quarry) {
                    npc.mode = undefined;
                    delete npc.scanTarget;
                    delete npc.scanSatOn;
                    return;
                }
                if (npc.scanTarget !== npc.scanLast) {
                    steerBuzz(movement, steering,
                        Position.fromVectorLike(quarry.position));
                    break;
                }
                const settled = npc.scanSatOn === npc.scanTarget;
                if (settled && flownOff(npc.scanTarget, npc.scanSatOn,
                    Position.fromVectorLike(quarry.position)
                        .subtract(movement.position).lengthSquared)) {
                    steerArrive(movement, steering,
                        Position.fromVectorLike(movement.position),
                        CONTRABAND_SIT_RADIUS, CONTRABAND_SIT_STOP_SPEED,
                        time.delta_s);
                    break;
                }
                steerArrive(movement,
                    settled ? { ...steering, speed: Math.min(steering.speed,
                        CONTRABAND_SIT_SPEED) } : steering,
                    Position.fromVectorLike(quarry.position),
                    CONTRABAND_SIT_RADIUS, CONTRABAND_SIT_STOP_SPEED,
                    time.delta_s);
                break;
            }
            case 'mine': {
                // A miner shooting a rock apart (npc_mining.ts). This arm
                // only STEERS; NpcFireControlSystem pulls the trigger.
                const rock = npc.mineTarget
                    ? entities.get(npc.mineTarget)?.components
                        .get(MovementStateComponent)
                    : undefined;
                const reach = weapons ? miningReach(weapons) : undefined;
                if (!rock || reach === undefined) {
                    // Broken up (or the guns are gone): the decision
                    // system picks the debris or the next rock.
                    npc.mode = undefined;
                    delete npc.mineTarget;
                    return;
                }
                steerMine(movement, steering, npc.mineTarget!,
                    Position.fromVectorLike(rock.position), reach,
                    time.delta_s);
                break;
            }
            case 'scoop': {
                // A miner flying over a debris box; ScoopSystem takes it
                // into the hold on contact (combat/asteroid_plugin.ts).
                const box = npc.mineTarget
                    ? entities.get(npc.mineTarget)?.components
                        .get(MovementStateComponent)
                    : undefined;
                if (!box) {
                    // Scooped, or faded away.
                    npc.mode = undefined;
                    delete npc.mineTarget;
                    return;
                }
                steerArrive(movement, steering,
                    Position.fromVectorLike(box.position),
                    SCOOP_ARRIVE_RADIUS, SCOOP_ARRIVE_SPEED, time.delta_s);
                break;
            }
            case 'attack': {
                const other = target.target
                    ? entities.get(target.target)?.components
                        .get(MovementStateComponent)
                    : undefined;
                if (!other) {
                    return;
                }
                if (npc.retreatSince !== undefined) {
                    // A gövt 0x0010 warship that is losing: hold off
                    // instead of closing (npc_retreat.ts).
                    steerStandoff(movement, steering, target.target!,
                        Position.fromVectorLike(other.position),
                        RETREAT_STANDOFF_MIN, RETREAT_STANDOFF_MAX,
                        time.delta_s);
                    break;
                }
                const hullFlags = entity.components.get(ShipDataComponent)
                    ?.aiFlags;
                const swarms = hullFlags?.swarms ?? false;
                const band = hullFlags?.prefersStandoff
                    ? standoffBand(weapons, physics.speed, swarms,
                        entity.components.get(OutfitsStateComponent))
                    : undefined;
                if (band !== undefined) {
                    // A standoff hull (Flags2 0x0002): back off to `near`
                    // at top speed, close in from beyond `far` (a swarming
                    // hull crawls in to `far`, any other flies in to
                    // `near`), and anywhere between hold still, nose on
                    // the target (reference "Standoff attacks (shïp Flags2
                    // 0x0002)", round 2, and "The Vell-os Javelin's
                    // standoff").
                    const enemy = Position.fromVectorLike(other.position);
                    const toEnemy = enemy.subtract(movement.position);
                    const distance = toEnemy.length;
                    // A hull that does not swarm, beyond its band or on
                    // its way in from there (still closing fast), flies in
                    // to `near` at top speed: the Javelin came back from
                    // 950 px to about 210 at speed, where NovaJS had it
                    // crawl in at the Krypt Pod's 4.5 px/s from as far as
                    // 1,300 px, its 340 px beams firing at nothing.
                    const closingSpeed = distance > 1e-6
                        ? movement.velocity.x * toEnemy.x / distance
                            + movement.velocity.y * toEnemy.y / distance
                        : 0;
                    if (!swarms
                        && distance > band.near + STANDOFF_HULL_BAND
                        && (distance > band.far + STANDOFF_HULL_BAND
                            || closingSpeed > Math.min(STANDOFF_CLOSING_SPEED,
                                0.5 * steering.speed))) {
                        steerStandoff(movement, steering, target.target!,
                            enemy, band.near - STANDOFF_HULL_BAND,
                            band.near + STANDOFF_HULL_BAND, time.delta_s);
                        break;
                    }
                    // An inertial hull stops a turn-and-brake past where
                    // it lets go of the throttle, so its retreat ends that
                    // much short of `near` to come to rest about there:
                    // the stop from the speed it is backing off at NOW
                    // (not its top speed), so a hull sitting close in still
                    // backs off. With the top speed, a hull whose stop is
                    // nearly as long as `near` (the Patrol Boat: 346 of
                    // 380 px; reference ammohold) never moved from beside
                    // its target.
                    const outward = Math.max(0, -closingSpeed);
                    const stopping = steering.inertialess
                        || !(steering.turnRate > 0)
                        || !(steering.acceleration > 0) ? 0
                        : outward * Math.PI / steering.turnRate
                            + outward * outward
                                / (2 * steering.acceleration);
                    const inner = band.near - stopping - STANDOFF_HULL_BAND;
                    // (Only a swarming hull is still out here.)
                    const creeping = swarms
                        && distance > band.far + STANDOFF_HULL_BAND
                        && distance - band.far <= STANDOFF_CREEP_RANGE;
                    if (!steering.inertialess && distance >= inner
                        && (creeping
                            || distance <= band.far + STANDOFF_HULL_BAND)) {
                        // An inertial hull holds, or creeps in, nose on
                        // (steerNoseOnHold: the arrival primitive spun it
                        // on the spot at these speeds).
                        // Drifting in is tolerated down to the hold's
                        // near edge (the creep coasting in), stopped
                        // past it.
                        steerNoseOnHold(movement, target.target!, enemy,
                            creeping ? STANDOFF_CREEP_SPEED : 0,
                            (movementPhysics?.acceleration
                                ?? steering.acceleration) * time.delta_s,
                            distance < band.far - STANDOFF_HULL_BAND);
                        break;
                    }
                    if (distance >= inner
                        && distance <= band.far + STANDOFF_HULL_BAND) {
                        // In the band: stop where it is, then face it.
                        if (steerArrive(movement, steering,
                            Position.fromVectorLike(movement.position), 1, 1,
                            time.delta_s)) {
                            movement.turnTo = target.target!;
                        }
                        break;
                    }
                    if (distance < inner) {
                        // Too close: straight away at top speed (the
                        // reference's retreat), and the band's brake
                        // above stops it once it is out.
                        const away = Vector.fromVectorLike(movement.position)
                            .subtract(enemy);
                        const heading = away.lengthSquared > 1e-12
                            ? away.angle
                            : Angle.fromAngleLike(movement.rotation);
                        if (steering.inertialess) {
                            flyInertialess(movement,
                                heading.getUnitVector().scale(steering.speed),
                                heading, steering.acceleration, time.delta_s);
                        } else {
                            movement.turnTo = heading;
                            movement.turnBack = false;
                            movement.accelerating = Math.abs(movement.rotation
                                .distanceTo(heading).angle) < 0.8 ? 1 : 0;
                        }
                        break;
                    }
                    const hold = band.far;
                    const crawl = swarms && distance > band.far
                        && distance - band.far <= STANDOFF_CREEP_RANGE;
                    steerStandoff(movement, crawl
                        ? { ...steering, speed: Math.min(steering.speed,
                            STANDOFF_CREEP_SPEED) }
                        : steering, target.target!, enemy,
                        hold - STANDOFF_HULL_BAND, hold + STANDOFF_HULL_BAND,
                        time.delta_s);
                    break;
                }
                const toTarget = other.position.subtract(movement.position);
                movement.turnTo = target.target!;
                movement.turnBack = false;
                movement.accelerating =
                    toTarget.length > ATTACK_STANDOFF ? 1 : 0;
                break;
            }
            case 'flee': {
                const aggressor = npc.aggressor
                    ? entities.get(npc.aggressor)?.components
                        .get(MovementStateComponent)
                    : undefined;
                // Far enough from the center to jump: start the jump
                // sequence (same exit as 'depart') — unless the chaser
                // is right behind (see chaserBlocksJump). The decision
                // is unchanged; only the exit is, so a fleeing ship is
                // now seen to align and warp out rather than blink away
                // — and it stays shootable, and interruptible by being
                // disabled, for the length of the sequence.
                if (movement.position.length > JUMP_DISTANCE
                    && !(aggressor
                        && chaserBlocksJump(movement, aggressor))
                    && departByJump(entity, movement, physics, disabled)) {
                    break;
                }
                // Run from the attacker; with no attacker position,
                // run outward from the system center.
                const away = aggressor
                    ? movement.position.subtract(aggressor.position)
                    : new Vector(movement.position.x, movement.position.y);
                // At the depart radius the ship is off the edge of the
                // playfield, so a chaser on its tail no longer holds it
                // here: it jumps anyway. A ship that CANNOT jump (disabled,
                // or held: see departByJump) stays where it is — never
                // deleted (see the 'depart' arm).
                if (steerOutward(movement, away)) {
                    departByJump(entity, movement, physics, disabled);
                }
                break;
            }
            case 'gate': {
                // INTO A HYPERGATE (npc_hypergate.ts): fly to its centre
                // like a landing and, there, leave the system. A disabled
                // ship goes nowhere; a held one never decided this (the
                // decision keeps gates out of a held ship's stops).
                const gate = npc.destination
                    ? entities.get(npc.destination)?.components
                        .get(MovementStateComponent)?.position
                    : undefined;
                if (!gate || disabled) {
                    return; // Decision system will re-plan.
                }
                if (steerArrive(movement, steering,
                    Position.fromVectorLike(gate), GATE_ENTER_RADIUS,
                    GATE_ENTER_SPEED, time.delta_s)) {
                    entities.delete(uuid);
                }
                break;
            }
            case 'depart': {
                // Fly outward until clear of the no-jump zone (the same
                // threshold the flee exit uses), then jump out.
                if (movement.position.length > JUMP_DISTANCE
                    && departByJump(entity, movement, physics, disabled)) {
                    break;
                }
                // Only a ship that cannot jump at all is still here past
                // the no-jump zone: a DISABLED one or a HELD one
                // (departByJump). Neither leaves. There used to be a
                // delete-at-the-edge fallback at NPC_DEPART_RADIUS, which
                // by then only ever removed disabled ships — and removed
                // them on the tick they were disabled when a player shot
                // one out of its jump sequence out there (playtest
                // 2026-11-24: a Fed Viper, then a Fed Destroyer hit with
                // a disable-only weapon, vanished "right as it was
                // disabled"). A disabled ship stays put, boardable, until
                // it is destroyed, repaired, or the player leaves (EVN
                // Bible: a disabled ship is dead in space; mïsn ShipGoal 5
                // ships "stay that way until you board them").
                // A ship that came out of a hypergate flies on along the
                // gate's emergence angle (wave 60), the rest straight away
                // from the system centre.
                steerOutward(movement, npc.departHeading !== undefined
                    ? new Angle(npc.departHeading).getUnitVector()
                    : new Vector(movement.position.x, movement.position.y));
                break;
            }
        }
    },
    after: [TimeSystem, NpcDecisionSystem],
    // Explicit edge rather than a toposort accident: a ship that decides
    // to leave this tick enters the sequence and starts stopping on the
    // same tick, and the ordering is stable across a snapshot restore
    // (determinism rule 4). The reverse edge would be a cycle via
    // DisabledMovementSystem, which is after both.
    before: [MovementSystem, JumpSequenceSystem],
});
