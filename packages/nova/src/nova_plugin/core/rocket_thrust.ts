import { Angle } from 'nova_ecs/datatypes/angle';
import { Vector } from 'nova_ecs/datatypes/vector';

/**
 * ============================================================================
 * How a freeflight rocket (wëap Guidance 6) gets to its Speed
 * ============================================================================
 *
 * The Bible: "Freeflight rocket (launched straight ahead, accelerates to
 * its maximum velocity)". Measured on the original (docs/
 * reference_experiments.md, "FFP Turret reach (ffpturret)"): a rocket's
 * velocity APPROACHES its Speed along its heading exponentially, from
 * whatever velocity it was launched with, at about
 * ROCKET_APPROACH_RATE_PER_S:
 *
 *  - fired from a ship at rest, a Speed-600 rocket (180 px/s) rose to its
 *    speed as 180 t - 180 / k (1 - e^-kt) with k = 2.74 / s;
 *  - a rocket SUBMUNITION starts with its parent shot's velocity
 *    (fire_weapon_plugin.ts fireSubs) and then works toward its own
 *    Speed: a Speed-300 (90 px/s) sub of a 270 px/s bolt slowed from the
 *    bolt's speed toward 90 px/s (k 2.5-3.3), and ForceField Weapons'
 *    Speed-0 "FFP anti ship" mine, thrown at 450 px/s by the FFP Turret's
 *    one-frame bolt, coasted to rest about 155 px on (k 2.4-2.8, at rest
 *    and from a ship coasting at 87 px/s alike).
 *
 * So a rocket whose launcher moves faster than the rocket's Speed is
 * slowed, smoothly, rather than clamped at once: NovaJS used to add a
 * constant 1200 px/s² and cut the velocity to the Speed every step, which
 * stopped a Speed-0 rocket dead where it spawned.
 */
export const ROCKET_APPROACH_RATE_PER_S = 2.7;

/**
 * A rocket's velocity after `deltaS` seconds: `velocity` relaxed toward
 * `speed` px/s along `heading` by e^(-k deltaS). Math.exp is the
 * deterministic one in every simulating context (nova_ecs
 * deterministic_math, installed by makeSystem). Returns a new Vector.
 */
export function rocketVelocityStep(velocity: Vector, heading: Angle,
    speed: number, deltaS: number): Vector {
    const target = heading.getUnitVector().scale(speed);
    const keep = Math.exp(-ROCKET_APPROACH_RATE_PER_S * deltaS);
    return target.add(velocity.subtract(target).scale(keep));
}

/**
 * How far a rocket of Speed `speed` px/s flies in `durationS` seconds along
 * its heading when launched at `launchSpeed` px/s along it (0 from a ship
 * at rest; its parent's speed for a submunition): the integral of
 * rocketVelocityStep, speed t + (launch - speed) / k (1 - e^-kt).
 */
export function rocketFlightDistance(speed: number, durationS: number,
    launchSpeed = 0): number {
    const k = ROCKET_APPROACH_RATE_PER_S;
    return speed * durationS
        + (launchSpeed - speed) / k * (1 - Math.exp(-k * durationS));
}

/** A rocket's speed along its heading after `durationS` seconds
 * (rocketFlightDistance's derivative). */
export function rocketSpeedAfter(speed: number, durationS: number,
    launchSpeed = 0): number {
    return speed + (launchSpeed - speed)
        * Math.exp(-ROCKET_APPROACH_RATE_PER_S * durationS);
}
