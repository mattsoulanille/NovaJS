import { Emit, GetEntity, SetComponent, UUID } from 'nova_ecs/arg_types';
import { wrapNearestDelta } from 'nova_ecs/datatypes/position';
import { atan2, hypot } from 'nova_ecs/deterministic_math';
import { Optional } from 'nova_ecs/optional';
import { Plugin } from 'nova_ecs/plugin';
import {
    MovementPhysics, MovementPhysicsComponent, MovementState,
    MovementStateComponent, MovementType,
} from 'nova_ecs/plugins/movement_plugin';
import { SerializerResource } from 'nova_ecs/plugins/serializer_plugin';
import { TimeSystem } from 'nova_ecs/plugins/time_plugin';
import { Query } from 'nova_ecs/query';
import { ReadOnly } from 'nova_ecs/read_only';
import { System } from 'nova_ecs/system';
import { World } from 'nova_ecs/world';
import { landable } from '../core/index.js';
import {
    AutopilotComponent, AutopilotEndEvent, AutopilotLandPressEvent,
    AutopilotType, findControlledEntity, ShipControlStateComponent,
} from '../player/index.js';
import { DisabledComponent, ExplodingComponent } from '../ship/index.js';
import { JumpComponent } from './jump_state.js';
import {
    applySetPlanetTarget, LAND_SPEED_SQUARED, LandEvent, landingDistance,
    PlanetComponent, PlanetDataComponent, stellarApproachRange,
} from './planet_plugin.js';
import { ControlShipSystem } from './ship_controller_plugin.js';

/**
 * ============================================================================
 * The landing autopilot, in the simulation
 * ============================================================================
 *
 * Tap or click a planet and the ship flies there and lands. One input
 * record starts it (`autopilot`, the stellar's uuid; null stops it) and
 * AutopilotSystem flies it every tick from simulation state, so every peer
 * flies the same flight and nothing is sent while it does. It used to be a
 * client-side loop (autopilot.ts, Nov 2026) that read the DISPLAY world
 * and sent analog heading/throttle and timed 'land' taps every frame; the
 * flight logic below is that loop's, unchanged, moved here (Matthew,
 * 2026-12-12: "Yes, move the autopilot into the sim").
 *
 * STEERING goes through ControlShipSystem exactly as the virtual
 * joystick's analog input does (the component's heading/throttle), so the
 * jump sequence, a disabled ship, the afterburner and gravity override it
 * as they override the player's own controls.
 *
 * LANDING goes through the player's own `l`: AutopilotLandPressEvent is
 * answered by AttemptLandingSystem (planet_plugin.ts) with the clearance,
 * the permission and its refusals and the LandEvent a key press gets.
 *
 * IT ENDS (AutopilotEndEvent, or the input that cancels it) when:
 *  - the player's own movement controls or the virtual joystick are used
 *    (applyControlEvents / applyAnalogControl, AUTOPILOT_CANCEL_ACTIONS);
 *  - an `autopilot` input with null arrives (the client's cancel);
 *  - the target is gone from the world, or turns out not to be a port
 *    (its press answers "unlandable" and the autopilot stops);
 *  - the ship is disabled, exploding or jumping;
 *  - the ship lands (LandEvent, AutopilotLandedSystem);
 *  - the ship crosses into another system (the carried-entity gate,
 *    pilot/transition_prep.ts, drops the component).
 */

/**
 * Landing wants the ship cleared and inside the stellar's landing window:
 * a SQUARE around its centre measured as max(|dx|, |dy|)
 * (landingDistance) of half-width stellarApproachRange (the smaller of
 * the 249 px clearance zone, where the first press clears, and the art's
 * trunc(1.75 W) window, where the next one lands; for a wormhole or an
 * uninhabited stellar, which clear nobody, the window alone, where the
 * first press lands: stellarUsesClearance), and slower than 20 px/s
 * (LAND_SPEED_SQUARED); aim inside both: 90% of the half-width on the
 * same square, half the speed² (about 14 px/s). The approach itself flies
 * at the centre, so it enters the square on any heading.
 */
const ARRIVE_RANGE_FRACTION = 0.9;
const ARRIVE_SPEED_SQUARED = LAND_SPEED_SQUARED / 2;
/** Stop aiming closer than this (px), or 60% of a small stellar's range. */
const STOP_MARGIN = 60;
const STOP_MARGIN_RANGE_FRACTION = 0.6;
/** An inertial ship coasts once its velocity is this close (px/s) to the
 * wanted one; finer than the landing gate, so it settles below it. */
const COAST_TOLERANCE = 4;
/** Below a full burn's worth of correction the inertial throttle is
 * proportional: a needed change of `acceleration * this` px/s (a fifth of
 * a second's thrust) burns at full throttle, smaller ones less, so braking
 * to the 20 px/s gate does not overshoot it. */
const PROPORTIONAL_BURN_SECONDS = 0.2;
/** Thrust only when facing within this many radians of the burn. */
const BURN_FACING_TOLERANCE = 0.5;
/**
 * Ticks between 'land' presses while the ship waits in the window (the
 * first press clears it, the next lands; a refused one is asked again).
 * Half a second at 60 Hz, about the client autopilot's cadence (a 5-frame
 * hold and a 30-frame gap at its display rate); a press is an edge, so
 * there is no hold to model here.
 */
export const AUTOPILOT_LAND_PRESS_TICKS = 30;

function angleDifference(a: number, b: number) {
    let difference = (a - b) % (2 * Math.PI);
    if (difference < -Math.PI) {
        difference += 2 * Math.PI;
    } else if (difference >= Math.PI) {
        difference -= 2 * Math.PI;
    }
    return difference;
}

/**
 * The fastest approach speed (px/s) from which a ship can still stop
 * within `distance` px: it first coasts for `turnSeconds` while it turns
 * its nose retrograde, then brakes at `acceleration`, so
 * v·turnSeconds + v²/(2a) = distance, solved for v.
 *
 * The turn is what an inertial hull needs and the plain bang-bang
 * v = sqrt(2·a·d) left out. A nimble hull flips in a fraction of a second
 * and barely notices; a heavy one does not. Matthew's Auroran Thunderforge
 * (turn 1.18 rad/s, so 2.7 s to turn round, at 166 px/s) coasted about
 * 440 px before it could brake at all, sailed through the 28 px window
 * of the 17 x 31 Auroran LP V and swung back and forth across it for
 * five minutes without landing (the return of "Auroran 19: Observe
 * Auroran Border", nova:676). The half-turn is the worst case (the nose
 * pointed at the planet); an inertialess ship stops when its throttle
 * does, so it passes 0.
 */
export function stoppableSpeed(acceleration: number, turnSeconds: number,
    distance: number): number {
    if (acceleration <= 0 || distance <= 0) {
        return 0;
    }
    return acceleration * (Math.sqrt(turnSeconds * turnSeconds
        + 2 * distance / acceleration) - turnSeconds);
}

/** One tick's steering: what the joystick would say. */
export interface AutopilotSteer {
    /** Null inside the window: the keys (none held) keep the nose. */
    heading: number | null;
    throttle: number;
    /** Inside the window and slow enough: a 'land' press is due. */
    arrived: boolean;
}

/**
 * The autopilot's steering for one tick: a pure function of the ship's and
 * the stellar's synced state (the client loop's flight logic, unchanged).
 */
export function autopilotSteer(movement: MovementState,
    physics: MovementPhysics, stellar: MovementState,
    approachRange: number): AutopilotSteer {
    const arriveDistance = ARRIVE_RANGE_FRACTION * approachRange;
    const stopMargin = Math.min(STOP_MARGIN,
        STOP_MARGIN_RANGE_FRACTION * approachRange);

    // The system is a torus: fly the SHORTEST way round, as the sim's
    // own steering does (Position.subtract wraps; 'pointTo' turns by
    // it). A ship past the +x edge with the planet just over the -x
    // one used to set off across the whole system (or, nearer, to
    // misjudge the distance it had to brake in) instead of hopping
    // the seam.
    const toX = wrapNearestDelta(stellar.position.x - movement.position.x);
    const toY = wrapNearestDelta(stellar.position.y - movement.position.y);
    const distanceSquared = toX * toX + toY * toY;
    const speedSquared = movement.velocity.x * movement.velocity.x
        + movement.velocity.y * movement.velocity.y;

    if (landingDistance(toX, toY) < arriveDistance
        && speedSquared < ARRIVE_SPEED_SQUARED) {
        return { heading: null, throttle: 0, arrived: true };
    }

    const distance = Math.sqrt(distanceSquared);
    const speed = Math.sqrt(speedSquared);
    const desiredSpeed = Math.min(physics.maxVelocity,
        0.8 * stoppableSpeed(physics.acceleration,
            physics.movementType === MovementType.INERTIALESS
                ? 0 : Math.PI / Math.max(physics.turnRate, 1e-3),
            Math.max(0, distance - stopMargin)));

    if (physics.movementType === MovementType.INERTIALESS) {
        // Velocity follows the nose; point at the planet and match
        // the approach speed (negative throttle brakes).
        const throttle = Math.max(-1, Math.min(1,
            (desiredSpeed - speed) / Math.max(1, physics.acceleration * 0.5)));
        return { heading: atan2(toX, -toY), throttle, arrived: false };
    }

    // Inertial: steer the velocity vector toward "approach the
    // planet at desiredSpeed". Near the planet desiredSpeed → 0,
    // so the correction becomes a retrograde burn.
    const desiredVelocityX = distance > 0 ? (toX / distance) * desiredSpeed : 0;
    const desiredVelocityY = distance > 0 ? (toY / distance) * desiredSpeed : 0;
    const burnX = desiredVelocityX - movement.velocity.x;
    const burnY = desiredVelocityY - movement.velocity.y;
    const burn = hypot(burnX, burnY);
    if (burn < Math.min(physics.acceleration * 0.05, COAST_TOLERANCE)) {
        // Velocity is right; coast, nose toward the planet.
        return { heading: atan2(toX, -toY), throttle: 0, arrived: false };
    }
    const burnHeading = atan2(burnX, -burnY);
    const facingError = Math.abs(
        angleDifference(burnHeading, movement.rotation.angle));
    return {
        heading: burnHeading,
        throttle: facingError < BURN_FACING_TOLERANCE
            ? Math.min(1, burn
                / Math.max(1, physics.acceleration * PROPORTIONAL_BURN_SECONDS))
            : 0,
        arrived: false,
    };
}

/**
 * Applies a peer's `autopilot` input to the ship it controls: a stellar's
 * uuid starts (or re-aims) the autopilot there and selects the stellar, so
 * the landing handshake acts on it and the nav readout lights up at once
 * (applySetPlanetTarget); null stops it. A uuid that is not a stellar of
 * this world stops it too (the client loop cancelled itself on its first
 * frame then). Every peer resolves the input from synced state alone.
 */
export function applyAutopilot(world: World, peerId: string | undefined,
    target: string | null) {
    const found = findControlledEntity(world, peerId);
    if (!found) {
        return;
    }
    const { entity } = found;
    const stellar = target === null ? undefined : world.entities.get(target);
    if (target === null || !stellar?.components.has(PlanetComponent)
        || !stellar.components.has(MovementStateComponent)) {
        entity.components.delete(AutopilotComponent);
        return;
    }
    applySetPlanetTarget(world, peerId, target);
    entity.components.set(AutopilotComponent,
        { target, heading: null, throttle: null, landIn: 0 });
    // ControlShipSystem, which applies the steering, needs the digital
    // control state (as applyAnalogControl ensures for the joystick).
    if (!entity.components.has(ShipControlStateComponent)) {
        entity.components.set(ShipControlStateComponent, new Map());
    }
}

const AutopilotTargetsQuery = new Query([UUID,
    ReadOnly(MovementStateComponent), ReadOnly(PlanetComponent),
    ReadOnly(Optional(PlanetDataComponent))] as const);

/**
 * Flies every autopiloted ship one tick: decides this tick's steering
 * (ControlShipSystem, which runs next, applies it) and presses 'land'
 * every AUTOPILOT_LAND_PRESS_TICKS while the ship waits in the window.
 * Reads the ship and the stellar as the previous tick left them, as the
 * player reading the screen would.
 */
export const AutopilotSystem = new System({
    name: 'AutopilotSystem',
    args: [AutopilotComponent, ReadOnly(MovementStateComponent),
        ReadOnly(MovementPhysicsComponent), AutopilotTargetsQuery, UUID,
        ReadOnly(Optional(DisabledComponent)),
        ReadOnly(Optional(ExplodingComponent)),
        ReadOnly(Optional(JumpComponent)), SetComponent(AutopilotComponent),
        Emit] as const,
    step(autopilot, movement, physics, stellars, uuid, disabled, exploding,
        jump, setAutopilot, emit) {
        const end = () => emit(AutopilotEndEvent, undefined, [uuid]);
        if (disabled || exploding || jump) {
            end();
            return;
        }
        const stellar = stellars.find(([stellarUuid]) =>
            stellarUuid === autopilot.target);
        if (!stellar) {
            // The stellar is gone (a different world's uuid, removed).
            end();
            return;
        }
        const [, stellarMovement, , planetData] = stellar;
        const steer = autopilotSteer(movement, physics, stellarMovement,
            stellarApproachRange(planetData));
        let landIn = autopilot.landIn;
        if (steer.arrived) {
            if (landIn <= 0) {
                emit(AutopilotLandPressEvent, true, [uuid]);
                landIn = AUTOPILOT_LAND_PRESS_TICKS;
                if (planetData && !landable(planetData)) {
                    // Not a port (scenery, a dead gate): the press says
                    // so, as the player's own would, and the flight ends.
                    end();
                }
            } else {
                landIn--;
            }
        }
        if (steer.heading !== autopilot.heading
            || steer.throttle !== autopilot.throttle
            || landIn !== autopilot.landIn) {
            // Replaced, never mutated (see AutopilotComponent).
            setAutopilot({
                target: autopilot.target, heading: steer.heading,
                throttle: steer.throttle, landIn,
            });
        }
    },
    after: [TimeSystem],
    before: [ControlShipSystem],
});

/** Ends the autopilot on the ship AutopilotEndEvent names. */
export const AutopilotEndSystem = new System({
    name: 'AutopilotEndSystem',
    events: [AutopilotEndEvent],
    args: [AutopilotComponent, GetEntity] as const,
    step(_autopilot, entity) {
        entity.components.delete(AutopilotComponent);
    },
});

/** A landing (or a gate's entry: the same LandEvent) ends the flight. */
export const AutopilotLandedSystem = new System({
    name: 'AutopilotLandedSystem',
    events: [LandEvent],
    args: [AutopilotComponent, UUID, Emit] as const,
    step(_autopilot, uuid, emit) {
        emit(AutopilotEndEvent, undefined, [uuid]);
    },
});

export const AutopilotPlugin: Plugin = {
    name: 'AutopilotPlugin',
    build(world) {
        // Synchronously, before any await: the wire-snapshot registry
        // (communication/wire_snapshot_components.ts) reads the
        // registrations a plugin build makes in its synchronous prefix.
        world.resources.get(SerializerResource)?.addComponent(
            AutopilotComponent, AutopilotType);
        world.addSystem(AutopilotSystem);
        world.addSystem(AutopilotEndSystem);
        world.addSystem(AutopilotLandedSystem);
    },
};
