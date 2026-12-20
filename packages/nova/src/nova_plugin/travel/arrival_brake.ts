import * as t from 'io-ts';
import { Component } from 'nova_ecs/component';
import { Entity } from 'nova_ecs/entity';
import { MovementPhysicsComponent } from 'nova_ecs/plugins/movement_plugin';

/**
 * How an NPC comes out of hyperspace: ordinary traffic (a düde's ship, a
 * flët, a përs; spawn/npc_spawn_plugin.ts jumpInState) and a mission's
 * ShipStart 1 ships (missions/mission_ship_spawn.ts) alike. Not a gate
 * arrival and not a reinforcement fleet, which are measured separately.
 */

/**
 * How far from the SYSTEM CENTRE (not the player) a hyperspace arrival
 * comes out, px: a uniform draw. MEASURED twice. Mission ships (reference
 * "ShipStart 1 arrival delay (wave 54)", finding 3): the first radar fixes
 * of 36 arrivals lay 1,584-2,216 px from the centre (mean 1,898, sd 166)
 * whether the player sat at the centre, 2,000 px off it or about 1,200 px
 * off it after a jump. Ordinary traffic (reference "Ordinary hyperspace
 * arrivals (Forgejo #412, wave 55)", 145 arrivals): 1,619-2,072 px, medians
 * 1,850-1,936, with the player at the centre or 1,200 px off it. A first
 * fix comes 0-0.25 s after the arrival, about 165 px along the braking
 * track on average (HYPERSPACE_ARRIVAL_SPEED's straight-line brake), so the
 * arrival itself averages about 2,060 px with a spread of about 140 px once
 * that track is taken out: uniform 1,800-2,300.
 */
export const HYPERSPACE_ARRIVAL_DISTANCE = { min: 1800, max: 2300 } as const;

/**
 * How fast an NPC comes out of hyperspace, px/s, the same for every hull,
 * heading for the system centre.
 *
 * MEASURED (reference "ShipStart 1 arrival delay (wave 54)", finding 5):
 * the first two radar fixes of an arrival gave 794-1,352 px/s (mean 1,042
 * over 36 arrivals; Speed 50 and Speed 1000 hulls alike), and the radar
 * then stepped 8-9, 5, 2, 1 radar px a refresh (about 1,070, 630, 250,
 * 125 px/s a quarter second apart) as the ship braked to its cruise. The
 * first fix comes 0-0.25 s after the arrival and its speed is an average
 * over the next 0.25 s, so it is already well into the brake: a straight
 * line from 1,450 px/s down to the cruise over HYPERSPACE_ARRIVAL_BRAKE_MS
 * reproduces both the first-fix mean (about 1,040) and the step profile
 * (about 1,040, 630, 235). Not the 1,100 px/s the first fixes suggest at
 * face value, which would show about 800 px/s at them. Close to the
 * player's own hyperspace top speed (JUMP_BASE_SPEED, 1,500). Ordinary
 * traffic the same (wave 55: medians 955-1,057 px/s over the first 0.25 s,
 * a Speed 50 hull, a Speed 1000 hull and a flët alike).
 */
export const HYPERSPACE_ARRIVAL_SPEED = 1450;

/**
 * How long a hyperspace arrival's brake takes, ms: its speed cap falls in a
 * straight line from the arrival speed to the hull's own cruise over this
 * long, whatever the hull's Accel (ArrivalBrake). MEASURED (wave 54,
 * finding 5): about 0.8 s for Speed 50, 300 and 1000 hulls; an Accel-50
 * hull went from about 1,000 to about 30 px/s in under a second, so the
 * brake is not the hull's acceleration. Wave 55: the same for traffic.
 */
export const HYPERSPACE_ARRIVAL_BRAKE_MS = 800;

/**
 * A hyperspace arrival's brake: put on the ship where it is spawned
 * (beginArrivalBrake; a mission ship still in hyperspace carries it beside
 * PendingMissionJump) and run, from its first tick in the system, by
 * EffectiveMovementPhysicsSystem (afterburner_plugin.ts), which caps the
 * ship's speed at arrivalBrakeCap and takes this off when `remainingMs`
 * (counted down by each tick's delta_ms; relative) runs out. `fromSpeed` is
 * the speed the cap starts at (the arrival speed). Synced state: it rides
 * insertion records, snapshots and the wire.
 */
export const ArrivalBrakeType = t.type({
    fromSpeed: t.number,
    remainingMs: t.number,
});
export type ArrivalBrake = t.TypeOf<typeof ArrivalBrakeType>;
export const ArrivalBrakeComponent =
    new Component<ArrivalBrake>('ArrivalBrake');

/**
 * The speed cap of a braking arrival whose hull's own cap this tick is
 * `cruise`: a straight line from `fromSpeed` (all
 * HYPERSPACE_ARRIVAL_BRAKE_MS left) down to `cruise` (none left), never
 * below `cruise` (a hull faster than the arrival keeps its own cap). Pure.
 */
export function arrivalBrakeCap(brake: ArrivalBrake, cruise: number): number {
    const share = Math.min(1,
        Math.max(0, brake.remainingMs / HYPERSPACE_ARRIVAL_BRAKE_MS));
    return Math.max(cruise, cruise + (brake.fromSpeed - cruise) * share);
}

/**
 * Puts a fresh arrival brake on `ship`, which is moving at
 * HYPERSPACE_ARRIVAL_SPEED. A ship that already has its movement physics
 * (one inserted fully formed, in the middle of a tick) has its speed cap
 * lifted to the arrival speed now: a MovementSystem step on the hull's own
 * cap, before EffectiveMovementPhysicsSystem first ran for this ship, would
 * clip the arrival speed before the brake began.
 */
export function beginArrivalBrake(ship: Entity) {
    ship.components.set(ArrivalBrakeComponent, {
        fromSpeed: HYPERSPACE_ARRIVAL_SPEED,
        remainingMs: HYPERSPACE_ARRIVAL_BRAKE_MS,
    });
    const physics = ship.components.get(MovementPhysicsComponent);
    if (physics) {
        physics.maxVelocity = Math.max(physics.maxVelocity,
            HYPERSPACE_ARRIVAL_SPEED);
    }
}
