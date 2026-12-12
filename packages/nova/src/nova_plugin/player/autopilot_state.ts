import * as t from 'io-ts';
import { Component } from 'nova_ecs/component';
import { EcsEvent } from 'nova_ecs/events';
import { ControlAction } from '../core/index.js';

/**
 * THE LANDING AUTOPILOT's state on the player's ship (tap or click a
 * planet: fly there and land; travel/autopilot_plugin.ts flies it).
 *
 * It is simulation state, set by ONE input record (`autopilot`, the
 * stellar's uuid, or null for off) and developed every tick by
 * AutopilotSystem from synced state alone, so every peer flies the same
 * flight with no per-tick input at all (Matthew, 2026-12-12: "Why does
 * autopilot need to send anything? Shouldn't it be a deterministic
 * behavior across clients?" ... "Yes, move the autopilot into the sim").
 * Serializer-registered, so rollback snapshots, wire baselines and the
 * desync hash carry it and the display reads it from the frame stream.
 *
 * - `target`: the stellar's entity uuid (`planet <id>`).
 * - `heading` / `throttle`: this tick's steering, in AnalogControlState's
 *   terms (ControlShipSystem applies them exactly as it applies the
 *   virtual joystick's, overriding the digital controls per axis); null
 *   leaves the axis to the keys. Written by AutopilotSystem every tick
 *   before ControlShipSystem reads it.
 * - `landIn`: ticks until the next 'land' press once the ship is inside
 *   the landing window and slow (0: press now).
 *
 * Replaced, never mutated (its io-ts encode is the identity, so a
 * snapshot may share the live object).
 */
export const AutopilotType = t.type({
    target: t.string,
    heading: t.union([t.number, t.null]),
    throttle: t.union([t.number, t.null]),
    landIn: t.number,
});
export type Autopilot = t.TypeOf<typeof AutopilotType>;
export const AutopilotComponent = new Component<Autopilot>('Autopilot');

/**
 * The player's own controls that take the ship back from the autopilot:
 * every movement control, pressed, repeated or released (what the client
 * autopilot cancelled on before it moved into the simulation). Firing and
 * targeting deliberately do not, so the player can defend themselves on
 * the way to a planet. An analog (virtual joystick) input cancels too
 * (applyAnalogControl).
 */
export const AUTOPILOT_CANCEL_ACTIONS: ReadonlySet<ControlAction> =
    new Set<ControlAction>(['accelerate', 'turnLeft', 'turnRight',
        'reverse', 'pointTo', 'land', 'hyperjump', 'afterburner', 'board']);

/**
 * The autopilot's 'land' press, targeted at the ship: AttemptLandingSystem
 * (travel/planet_plugin.ts) answers it exactly as it answers the player's
 * own `l` (clearance, permission and refusals, the LandEvent). Its data is
 * always `true`, so a system that also runs on other events can tell the
 * press's run by an Optional(AutopilotLandPressEvent) arg.
 */
export const AutopilotLandPressEvent =
    new EcsEvent<true>('AutopilotLandPressEvent');

/**
 * Ends the autopilot on the targeted ship (AutopilotEndSystem deletes the
 * component). A step system cannot delete a component without taking the
 * whole entity, which would share state with every other step system.
 */
export const AutopilotEndEvent = new EcsEvent<undefined>('AutopilotEndEvent');
