import * as t from 'io-ts';
import { isLeft } from 'fp-ts/lib/Either.js';
import { Emit, Entities, GetEntity, UUID } from 'nova_ecs/arg_types';
import { Component } from 'nova_ecs/component';
import { Angle } from 'nova_ecs/datatypes/angle';
import { Position } from 'nova_ecs/datatypes/position';
import { Entity } from 'nova_ecs/entity';
import { EcsEvent } from 'nova_ecs/events';
import { Plugin } from 'nova_ecs/plugin';
import { MovementStateComponent, teleport } from 'nova_ecs/plugins/movement_plugin';
import { Optional } from 'nova_ecs/optional';
import { EncodedEntity, Serializer, SerializerResource } from 'nova_ecs/plugins/serializer_plugin';
import { RandomResource } from 'nova_ecs/plugins/random_plugin';
import { TimeResource, TimeSystem } from 'nova_ecs/plugins/time_plugin';
import { Query } from 'nova_ecs/query';
import { System } from 'nova_ecs/system';
import { registerSimulationBridgeEvent } from '../../communication/simulation_bridge_events.js';
import { deImmerify } from '../../util/deimmerify.js';
import { JumpRouteProvider, WARP_OUT_SOUND } from './jump_plugin.js';
import { LandEvent, PlanetComponent, PlanetDataComponent } from './planet_plugin.js';
import { getShipMovementPhysics, leaveCombat, ShipPhysicsComponent } from '../ship/index.js';
import { PlayerSoundEvent, roomRulesOf } from '../core/index.js';

/**
 * Hypergate / wormhole transit. Landing on a stellar whose spöb has the
 * hypergate (0x1000) or wormhole (0x2000) flag transports the ship to a linked
 * gate/wormhole in another system instead of opening the spaceport (EVN Bible
 * p. 61).
 *
 * Two flows share the arrival machinery here:
 *
 * - WORMHOLE: no choice — {@link GateDepartureSystem} picks the exit with the
 *   replicated RandomResource, removes the ship, and emits
 *   {@link GateTransitEvent} (mirroring FinishJumpEvent: it carries the whole
 *   serialized entity across the worker/room boundary). The browser resolves
 *   the exit spöb to its system and calls the same `jumpTo` room switch the
 *   jump sequence uses. Under the `wormholes: 'novajs'` room rule a
 *   wormhole holds the exit an entry drew for WORMHOLE_WINDOW_MS of sim
 *   time (restarted by each entry), so a ship close behind another comes
 *   out where it did; 'original' draws every entry afresh.
 *
 * - HYPERGATE: landing docks the ship like a spaceport landing (the browser
 *   removes it through the dock machinery) and opens the hypergate map
 *   (gate_map_plugin.ts / GateMap), where the player picks one of the gate's
 *   linked neighbors. On selection the browser tags the ship with a
 *   {@link GateArrivalComponent} and rides the same `jumpTo` room switch;
 *   closing the map without a pick relaunches the ship at the origin gate.
 *
 * Arrival in the destination system is positioned by {@link GateArrivalSystem}:
 * the ship appears at the arrival gate's centre, flying out — the sim world there
 * already has that gate loaded as a planet entity, so no cross-system data
 * lookup is needed mid-step.
 *
 * Determinism: the wormhole choice is sim-side seeded random (every peer picks
 * the same exit); the hypergate choice is the player's own input, carried in
 * the re-insertion input record like any other player decision. The spöb ->
 * system *resolution* and the room switch are player-local (only the
 * transiting player follows), exactly like a normal jump.
 */

/**
 * A ship emerges AT the destination gate's centre and coasts straight out of
 * it at this fraction of its top speed (reference "Hypergate emergence, wave
 * 59": on the original the first frame put the ship within a few px of the
 * gate's centre for 40, 150 and 325 px gate art alike, then it coasted at
 * 0.49-0.52 of the hull's top speed, a Leviathan 22 px/s and a Starbridge
 * 87-91, inertial or inertialess, facing the way it flew).
 */
export const GATE_EMERGENCE_SPEED_FRACTION = 0.5;

/**
 * Rides on a transiting ship to its destination system and positions it at the
 * arrival gate. `destinationSpob` is the global id of the gate/wormhole to
 * emerge at; null means a random wormhole whose exit is resolved on arrival by
 * the browser (which knows the full wormhole list). `randomDraw` is a
 * replicated [0,1) draw used to pick that random exit deterministically.
 * Serializer-registered, so it crosses the wire with the entity and rides the
 * default rollback-snapshot codec (no snapshot_policies entry needed).
 */
export const GateArrivalType = t.intersection([
    t.type({
        emergenceAngle: t.union([t.number, t.null]),
        randomDraw: t.number,
    }),
    t.partial({
        destinationSpob: t.union([t.string, t.null]),
    }),
]);
export type GateArrival = t.TypeOf<typeof GateArrivalType>;
export const GateArrivalComponent = new Component<GateArrival>('GateArrival');

export interface GateTransit {
    entity: Entity,
    uuid: string,
    /** The departure gate/wormhole spöb global id (so a random wormhole can be
     * resolved to a *different* exit). */
    fromSpob: string,
    /** Destination gate/wormhole spöb global id, or null for a random
     * wormhole (resolved by the browser from the full wormhole list). */
    destinationSpob: string | null,
}
export const GateTransitEvent = new EcsEvent<GateTransit>('GateTransitEvent');

/**
 * How long a wormhole keeps the exit an entry drew, in ms of SIM time,
 * under the `wormholes: 'novajs'` room rule (core/room_rules.ts). Matthew:
 * "a specific wormhole goes to the same destination for like 7 seconds".
 */
export const WORMHOLE_WINDOW_MS = 7000;

/**
 * The exit a wormhole is holding (room rule `wormholes: 'novajs'`): what
 * the last entry drew, and the sim time (TimeResource.time) until which
 * the next entry gets the same. `destinationSpob` and `randomDraw` are
 * exactly the GateArrival fields that entry carried, so a follower's
 * arrival is the leader's: the same linked exit, or, through a link-less
 * wormhole, the same draw the browser resolves to the same random exit
 * (GateDestinationResolver.randomWormholeExit) and the same emergence
 * heading where the exit's angle is random.
 *
 * Lives on the WORMHOLE's planet entity, serializer-registered, so it is
 * ordinary synced sim state: every peer writes it on the tick the entry
 * happens, a baseline carries it to a joiner, and a rollback restores it.
 * Each entry REPLACES it (never edits it in place). A lapsed window is not
 * pruned, only not honoured (the StellarBribes pattern), so no system has
 * to run on a clock to keep it right.
 */
export const WormholeWindowType = t.type({
    destinationSpob: t.union([t.string, t.null]),
    randomDraw: t.number,
    until: t.number,
});
export type WormholeWindow = t.TypeOf<typeof WormholeWindowType>;
export const WormholeWindowComponent =
    new Component<WormholeWindow>('WormholeWindow');

/**
 * Which exit an entry into a wormhole with `destinations` takes at sim
 * time `now`. A window still open (`now` before its `until`) gives its
 * exit; otherwise the entry draws: a wormhole with links one of them by
 * `draw`, a link-less one null (a random other link-less wormhole, which
 * the browser resolves from `draw`). Pass no window under the 'original'
 * rule, where every entry draws.
 */
export function wormholeExit(destinations: readonly string[],
    window: WormholeWindow | undefined, now: number, draw: number)
    : { destinationSpob: string | null, randomDraw: number } {
    if (window && now < window.until) {
        return {
            destinationSpob: window.destinationSpob,
            randomDraw: window.randomDraw,
        };
    }
    return {
        destinationSpob: destinations.length === 0 ? null
            : destinations[Math.floor(draw * destinations.length)],
        randomDraw: draw,
    };
}

const EncodedGateTransitEvent = t.type({
    entity: EncodedEntity,
    uuid: t.string,
    fromSpob: t.string,
    destinationSpob: t.union([t.string, t.null]),
});

export function GateTransitEventType(serializer: Serializer) {
    return new t.Type<GateTransit, {
        entity: EncodedEntity,
        uuid: string,
        fromSpob: string,
        destinationSpob: string | null,
    }>(
        'GateTransitEventType',
        (_u): _u is GateTransit => true,
        (input, context) => {
            const encoded = EncodedGateTransitEvent.validate(input, context);
            if (isLeft(encoded)) {
                return encoded;
            }
            const decoded = serializer.decode(encoded.right.entity);
            if (isLeft(decoded)) {
                return t.failure(
                    encoded.right.entity,
                    context,
                    serializer.describeDecodeFailure(encoded.right.entity, decoded.left),
                );
            }
            return t.success({
                entity: decoded.right,
                uuid: encoded.right.uuid,
                fromSpob: encoded.right.fromSpob,
                destinationSpob: encoded.right.destinationSpob,
            });
        },
        (data) => ({
            entity: serializer.encode(data.entity),
            uuid: data.uuid,
            fromSpob: data.fromSpob,
            destinationSpob: data.destinationSpob,
        }),
    );
}

registerSimulationBridgeEvent({ event: GateTransitEvent });

/**
 * On landing, if the landed stellar is a WORMHOLE, choose the exit, tag the
 * ship with a {@link GateArrivalComponent}, remove it from this system, and
 * emit {@link GateTransitEvent} to carry it across. A wormhole offers no
 * choice (EVN Bible p. 61), so the whole transit is sim-side and immediate.
 *
 * Hypergates are NOT handled here: landing on one docks the ship like a
 * spaceport landing (the browser removes it through the same dock machinery)
 * and opens the hypergate map, where the player picks one of the gate's
 * linked neighbors. See the browser's gate-map flow and gate_map_plugin.ts.
 *
 * Runs on the landing ship (LandEvent is targeted at it). The refuel-on-land
 * system also fires on this event; that is harmless (the ship simply arrives
 * refuelled).
 */
export const GateDepartureSystem = new System({
    name: 'GateDepartureSystem',
    events: [LandEvent],
    args: [LandEvent, GetEntity, UUID, Entities, RandomResource, TimeResource,
        new Query([PlanetComponent, PlanetDataComponent] as const), Emit] as const,
    step(landed, entity, uuid, entities, random, time, planets, emit) {
        // Find the landed planet's data to read its gate info.
        let gate = undefined;
        for (const [planet, planetData] of planets) {
            if (planet.id === landed.id) {
                gate = planetData.gate;
                break;
            }
        }
        if (gate?.kind !== 'wormhole') {
            // Ordinary planet: normal landing. Hypergate: the browser docks
            // the ship and opens the hypergate map instead.
            return;
        }

        // Choose the exit. A wormhole with links exits at a seeded-random one
        // of them; a link-less wormhole exits at a random other link-less
        // wormhole, resolved by the browser (which has the full list) from
        // randomDraw. The draw comes from the replicated RandomResource, so
        // every peer picks the same exit. It is drawn on every entry, held
        // window or not, so the rule never shifts the room's random stream.
        // A linked pick is provisional: the sim cannot see which copy of
        // an NCB-stacked system exists for the pilot, so the browser
        // settles the same draw on a link in a system he can see
        // (GateDestinationResolver.wormholeExit), which is this pick
        // whenever every link is visible.
        //
        // Under the 'novajs' wormholes rule an entry inside the window the
        // last one opened takes that entry's exit, and every entry (re)opens
        // the window for WORMHOLE_WINDOW_MS of sim time (wormholeExit,
        // WormholeWindowComponent). The window lives on the wormhole's own
        // entity, which LandEvent names.
        const draw = random.next();
        const wormhole = entities.get(landed.uuid);
        const held = roomRulesOf(entities).wormholes === 'novajs'
            ? wormhole : undefined;
        const { destinationSpob, randomDraw } = wormholeExit(
            gate.destinations, held?.components.get(WormholeWindowComponent),
            time.time, draw);
        held?.components.set(WormholeWindowComponent, {
            destinationSpob, randomDraw,
            until: time.time + WORMHOLE_WINDOW_MS,
        });

        entity.components.set(GateArrivalComponent, {
            destinationSpob,
            emergenceAngle: gate.emergenceAngle,
            randomDraw,
        });

        // Out of this system's fight: no trigger still held and no lock
        // on a ship left behind when it comes out of the exit (leaveCombat;
        // the hypergate's dock does the same, client/docking.ts).
        leaveCombat(entity);
        entities.delete(uuid);
        deImmerify(entity);
        emit(GateTransitEvent,
            { entity, uuid, fromSpob: landed.id, destinationSpob }, [uuid]);
    },
    // Determinism rule 4: the window is stamped and judged by
    // TimeResource. LandEvent's emitter already runs after TimeSystem;
    // the explicit edge keeps it so.
    after: [TimeSystem],
});

/**
 * The direction a ship comes out of a gate / wormhole: `gateAngle` (the
 * destination's CustSndID clock angle, else the carried one; degrees) when
 * there is one, else the replicated [0, 1) `randomDraw` turned into a
 * heading. Shared by GateArrivalSystem and the client's placement of a
 * following mission escort coming out with the player
 * (client/system_entry.ts gateEmergenceArrival).
 */
export function gateEmergenceAngle(gateAngle: number | null,
    randomDraw: number): Angle {
    return gateAngle !== null
        ? new Angle(gateAngle * Math.PI / 180)
        : new Angle(randomDraw * 2 * Math.PI - Math.PI);
}

/**
 * The first tick after a transiting ship arrives in the destination system.
 * The ship appears AT the arrival gate's centre (matched by spöb global id
 * among the system's planet entities), facing the emergence direction and
 * coasting along it at half its top speed (GATE_EMERGENCE_SPEED_FRACTION),
 * with the "jump in" sound (snd 130 "Warp out" — the same sound a hyperspace
 * arrival plays; the data has no gate-specific sound). The DESTINATION
 * gate's CustSndID decides the direction (0-359 an exact clock angle; every
 * stock gate says 120); anything else means "random", chosen
 * deterministically from the replicated randomDraw. On the original a random
 * gate's direction does not follow the departure heading (wave 59: six
 * departures at 140-170 deg came out at 100, 290, 150, 100, 320 and 310).
 *
 * The sound is emitted targeted at the ship, so only that ship's own pilot
 * hears it (the display's PlayerSoundSystem plays player-targeted sounds for
 * the local player's ship only) — the established self-only sound channel the
 * jump sequence uses.
 */
export const GateArrivalSystem = new System({
    name: 'GateArrivalSystem',
    args: [GateArrivalComponent, MovementStateComponent, GetEntity, UUID,
        Optional(ShipPhysicsComponent), Emit,
        new Query([PlanetComponent, MovementStateComponent,
            PlanetDataComponent] as const)] as const,
    step(arrival, movement, entity, uuid, shipPhysics, emit, planets) {
        // The browser resolves destinationSpob to a concrete gate before
        // re-inserting the ship (random wormholes and the hypergate map's
        // pick both happen there), so by the time this runs it should name a
        // real gate in this system.
        let gatePosition: Position | undefined;
        let gateAngle: number | null = null;
        if (arrival.destinationSpob) {
            for (const [planet, planetMovement, planetData] of planets) {
                if (planet.id === arrival.destinationSpob) {
                    gatePosition = planetMovement.position;
                    // The DESTINATION gate's own CustSndID controls the angle
                    // ships emerge from it (Bible p. 60). The carried angle
                    // (from the departure side) is the fallback.
                    gateAngle = planetData.gate?.emergenceAngle
                        ?? arrival.emergenceAngle;
                    break;
                }
            }
        }

        if (gatePosition) {
            // Emerge at the gate's centre, facing the emergence angle (or a
            // seeded-random direction when the angle is unspecified) and
            // coasting along it at half the hull's top speed; targetSpeed
            // keeps an inertialess hull coasting too, as on the original.
            const angle = gateEmergenceAngle(gateAngle, arrival.randomDraw);
            const speed = shipPhysics
                ? getShipMovementPhysics(shipPhysics).maxVelocity
                    * GATE_EMERGENCE_SPEED_FRACTION
                : 0;
            teleport(movement, new Position(gatePosition.x, gatePosition.y),
                angle.getUnitVector().scale(speed));
            movement.rotation = angle;
            movement.targetSpeed = speed;
        }
        // If the gate wasn't found (shouldn't happen), the ship simply keeps
        // the position it arrived with rather than getting stuck.
        emit(PlayerSoundEvent, { id: WARP_OUT_SOUND }, [uuid]);
        entity.components.delete(GateArrivalComponent);
    },
    // #237 pin (shared: ControlledBy, JumpRouteComponent): GateTransitPlugin
    // registers after JumpPlugin.
    after: [JumpRouteProvider],
});

export const GateTransitPlugin: Plugin = {
    name: 'GateTransitPlugin',
    build(world) {
        const serializer = world.resources.get(SerializerResource);
        serializer?.addComponent(GateArrivalComponent, GateArrivalType);
        serializer?.addComponent(WormholeWindowComponent, WormholeWindowType);
        if (serializer) {
            serializer.addEvent(GateTransitEvent, GateTransitEventType(serializer));
        }
        world.addSystem(GateDepartureSystem);
        world.addSystem(GateArrivalSystem);
    },
};
