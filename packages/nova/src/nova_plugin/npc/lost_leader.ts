import { Angle } from 'nova_ecs/datatypes/angle';
import { Position } from 'nova_ecs/datatypes/position';
import { Vector } from 'nova_ecs/datatypes/vector';
import { MovementState } from 'nova_ecs/plugins/movement_plugin';
import { ESCORT_CLOAK_OFF_DELAY_MS } from './escort_cloak.js';
import { SteeringPhysics, steerInertialessTo } from './inertialess_steering.js';
import { NpcState } from './npc_component.js';

/**
 * ============================================================================
 * A follower with no cloaking device loses its cloaked leader
 * ============================================================================
 *
 * Reference "A deviceless escort following a cloaked leader (cloakfollow)"
 * (docs/reference_experiments.md, 2026-11-29): the player cloaked with five
 * disc escorts that carry no cloaking device, flying a steady straight line
 * at about 132 px/s (two runs) and 44 px/s (two runs), or sitting still and
 * then hopping about 155, 404 and 800 px (one run).
 *  - About 1.85 s after the cloak key every one of them stopped keeping its
 *    slot and braked to a halt where it was (both speeds, four runs).
 *  - While the player stayed within about 365 px of an escort it sat there:
 *    14 s after a 155 px hop with not a twitch.
 *  - Once the player was farther than that, the escort flew at full speed
 *    to where it had seen the player and stopped there, on the player's own
 *    track (not its formation slot: the flock bunched on one point). From
 *    a slow (44 px/s) player that point was the player's position as the
 *    escort set off, give or take half a second, so every escort hopped
 *    about every 8.4 s (365 px / 44 px/s); the escort that was left farther
 *    behind went first. From a fast (132 px/s) player the flock came up to
 *    70-150 px behind it every 9.1 s; after a hop that STOPPED the player,
 *    to 120-250 px PAST the stopped player, along the line it had moved.
 *  - Whether the cloak shows on the radar (oütf ModVal 0x0002) changed
 *    nothing: the hidden-from-radar runs repeated the visible ones to the
 *    frame.
 *  - The player decloaking brought them back to formation, starting about
 *    1.3 s after the key (the decloak delay escorts with a device take,
 *    ESCORT_CLOAK_OFF_DELAY_MS).
 *
 * Here: a formation follower holding formation whose leader is cloaked,
 * with no working cloaking device of its own, not cloaked itself (an NPC
 * fleet escort its lead's area cloak covers keeps its slot) and not caught
 * in the player's area-cloak shimmer (escortcloak finding 6: it kept its
 * slot), LOSES the leader LOST_LEADER_HALT_DELAY_MS after it first sees it
 * cloaked. From then it flies to and holds a point (NpcState lostGoalX /
 * lostGoalY): first its own stopping point (it brakes where it is), then,
 * on every tick the leader is farther than LOST_LEADER_SIGHT_RANGE from
 * it, the leader's position: the last place it saw it. FormationSystem
 * flies it there and stops it on the point (steerLostLeaderHold). The same
 * rule covers an NPC fleet's escorts (GUESS: the old escortcloak control
 * run shows a cloaked AI 1 lead's deviceless fleet sitting still for 8-12 s
 * at a time and moving off between, not measured further).
 *
 * Not modelled: what brought the original's flock closer than that to a
 * FAST leader, and past one that had stopped. The point those runs flew
 * for was ahead of where the leader was seen at 365 px (led along its
 * motion), but no single lead fits them and the slow runs, whose points
 * had none. Here a fast leader's flock chases about 365 px behind it
 * instead of hopping up close every 9 s, and a leader that has stopped is
 * reached on its spot, not overshot.
 *
 * Synced state and the sim clock only: no PRNG, no wall clock.
 */

/** The follower loses its leader this long after it first sees it cloaked
 * (reference: the halts began 1.80-1.90 s after the cloak key in four
 * runs). */
export const LOST_LEADER_HALT_DELAY_MS = 1850;
/** A lost follower takes a fresh look at its leader whenever the leader is
 * farther than this (px; reference: the slow runs' hops set off with the
 * player 357-368 px from the escort's point, five hops). */
export const LOST_LEADER_SIGHT_RANGE = 365;
/** After the leader decloaks a lost follower holds its point this much
 * longer before it takes up formation (reference: about 1.3 s after the
 * decloak key, less the input latency; the delay escorts with a device
 * take to decloak). */
export const LOST_LEADER_REJOIN_DELAY_MS = ESCORT_CLOAK_OFF_DELAY_MS;

interface Point {
    readonly x: number;
    readonly y: number;
}

interface Body {
    readonly position: Point;
    readonly velocity: Point;
}

/** Forgets every trace of a lost leader on `npc`. */
export function clearLostLeader(npc: NpcState) {
    delete npc.leaderCloakedAt;
    delete npc.lostGoalX;
    delete npc.lostGoalY;
    delete npc.leaderBackAt;
}

/**
 * Steps a formation follower's lost-leader state at sim time `now` and
 * returns the point it should fly to and hold, or undefined while it keeps
 * formation. `eligible` is whether the rule applies at all (see the module
 * comment); `acceleration` (px/s²) places the stopping point of the halt.
 */
export function lostLeaderGoal(npc: NpcState, now: number,
    eligible: boolean, leaderCloaked: boolean, follower: Body, leader: Body,
    acceleration: number): Point | undefined {
    if (!eligible) {
        clearLostLeader(npc);
        return undefined;
    }
    const lost = npc.lostGoalX !== undefined && npc.lostGoalY !== undefined;
    if (!leaderCloaked) {
        if (!lost) {
            clearLostLeader(npc);
            return undefined;
        }
        if (npc.leaderBackAt === undefined) {
            npc.leaderBackAt = now;
        }
        if (now - npc.leaderBackAt < LOST_LEADER_REJOIN_DELAY_MS) {
            return { x: npc.lostGoalX!, y: npc.lostGoalY! };
        }
        clearLostLeader(npc);
        return undefined;
    }
    delete npc.leaderBackAt;
    if (npc.leaderCloakedAt === undefined) {
        npc.leaderCloakedAt = now;
    }
    if (!lost) {
        if (now - npc.leaderCloakedAt < LOST_LEADER_HALT_DELAY_MS) {
            return undefined;
        }
        // The loss: brake to a halt where it is.
        const { x: vx, y: vy } = follower.velocity;
        const speed = Math.sqrt(vx * vx + vy * vy);
        const reach = acceleration > 0 ? speed / (2 * acceleration) : 0;
        npc.lostGoalX = follower.position.x + vx * reach;
        npc.lostGoalY = follower.position.y + vy * reach;
    }
    const dx = leader.position.x - follower.position.x;
    const dy = leader.position.y - follower.position.y;
    if (dx * dx + dy * dy
        > LOST_LEADER_SIGHT_RANGE * LOST_LEADER_SIGHT_RANGE) {
        npc.lostGoalX = leader.position.x;
        npc.lostGoalY = leader.position.y;
    }
    return { x: npc.lostGoalX!, y: npc.lostGoalY! };
}

/** Inside this distance (px) of its point, slower than
 * LOST_LEADER_HOLD_SPEED, a lost follower is holding it: it trims what
 * drift is left without turning. */
export const LOST_LEADER_HOLD_RADIUS = 12;
/** See LOST_LEADER_HOLD_RADIUS (px/s). */
export const LOST_LEADER_HOLD_SPEED = 20;
/** A holding follower trims its drift at this fraction of its
 * acceleration, as formation station-keeping does (RCS_ACCEL_FRACTION). */
export const LOST_LEADER_TRIM_FRACTION = 0.25;
/** An inertial follower plans to stop on its point using this fraction of
 * its acceleration, leaving room for the half turn it brakes after. */
export const LOST_LEADER_BRAKE_FRACTION = 0.8;
/** An inertial follower burns while its nose is within this (rad) of the
 * way it wants to go. */
const BURN_ALIGNMENT = 0.4;

/**
 * Flies a lost follower to its point and stops it there (reference: the
 * discs flew at full speed and came smoothly to rest on the point, with
 * no overshoot to come back from). An INERTIALESS hull is flown by
 * steerInertialessTo. An inertial one wants a velocity straight at the
 * point, no faster than it can still stop from in the distance left after
 * a half turn (LOST_LEADER_BRAKE_FRACTION of its acceleration), and turns
 * and burns along the difference; once on the point and slow it trims the
 * drift left without turning, as formation station-keeping does. Pure
 * (writes `movement` only); `physics` is the hull's own (inertial) or
 * effective (inertialess, `inertialess` set) numbers.
 */
export function steerLostLeaderHold(movement: MovementState,
    physics: SteeringPhysics & { inertialess?: boolean }, goal: Point,
    delta_s: number) {
    const target = new Position(goal.x, goal.y);
    if (physics.inertialess) {
        steerInertialessTo(movement, target, physics, delta_s);
        return;
    }
    const toGoal = target.subtract(movement.position);
    const distance = toGoal.length;
    const velocity = Vector.fromVectorLike(movement.velocity);
    const speed = velocity.length;
    if (distance <= LOST_LEADER_HOLD_RADIUS && speed < LOST_LEADER_HOLD_SPEED) {
        const budget = physics.acceleration * LOST_LEADER_TRIM_FRACTION
            * delta_s;
        movement.velocity = speed <= budget ? new Vector(0, 0)
            : velocity.subtract(velocity.normalize(budget));
        movement.accelerating = 0;
        movement.turnBack = false;
        movement.turnTo = Angle.fromAngleLike(movement.rotation);
        return;
    }
    const flip = physics.turnRate > 0 ? speed * Math.PI / physics.turnRate
        : 0;
    const room = Math.max(0, distance - LOST_LEADER_HOLD_RADIUS / 2 - flip);
    const want = Math.min(physics.speed, Math.sqrt(2
        * LOST_LEADER_BRAKE_FRACTION * Math.max(0, physics.acceleration)
        * room));
    const desired = distance > 1e-9 ? toGoal.normalize(want)
        : new Vector(0, 0);
    const correction = desired.subtract(velocity);
    if (correction.length < physics.acceleration * delta_s) {
        movement.accelerating = 0;
        movement.turnBack = false;
        movement.turnTo = Angle.fromAngleLike(movement.rotation);
        return;
    }
    const heading = correction.angle;
    movement.turnBack = false;
    movement.turnTo = heading;
    const misalignment = movement.rotation.distanceTo(heading).angle;
    movement.accelerating = Math.abs(misalignment) < BURN_ALIGNMENT ? 1 : 0;
}
