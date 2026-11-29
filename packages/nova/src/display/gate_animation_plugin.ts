import { GetEntity, GetWorld, RunQuery, UUID } from 'nova_ecs/arg_types';
import { Component } from 'nova_ecs/component';
import { AddEvent, EcsEvent } from 'nova_ecs/events';
import { Plugin } from 'nova_ecs/plugin';
import { MovementStateComponent } from 'nova_ecs/plugins/movement_plugin';
import { CommunicatorResource } from 'nova_ecs/plugins/multiplayer_plugin';
import { TimeResource } from 'nova_ecs/plugins/time_plugin';
import { Provide } from 'nova_ecs/provide';
import { Query } from 'nova_ecs/query';
import { Resource } from 'nova_ecs/resource';
import { System } from 'nova_ecs/system';
import { SingletonComponent } from 'nova_ecs/world';
import {
    PlanetComponent, PlanetDataComponent, PlanetTargetComponent,
    holdsGateClearance, stellarClearanceFor, StellarBribesComponent,
} from '../nova_plugin/travel/index.js';
import { Optional } from 'nova_ecs/optional';
import { SimulationGameDataResource, SystemIdResource } from '../nova_plugin/core/index.js';
import { ActiveRanksComponent } from '../nova_plugin/ncb/index.js';
import {
    OutfitsStateComponent, ShipComponent, ShipDataComponent,
} from '../nova_plugin/ship/index.js';
import {
    ControlledByComponent, DominatedComponent, MissionsComponent, PlayerShipSelector,
} from '../nova_plugin/player/index.js';
import { LegalRecordsComponent } from '../nova_plugin/reputation/index.js';
import { GATE_NPC_OPEN_RANGE, NpcComponent } from '../nova_plugin/npc/index.js';
import { defaultSimulationTime, SimulationTimeResource } from './simulation_time.js';
import { AnimationGraphicComponent, AnimationGraphicInsert, ObjectDrawSystem } from './animation_graphic_plugin.js';
import { BoardingUiSystem } from "./boarding_plugin.js";
import { TargetShipBeepSystem } from "./ui_sound_triggers_plugin.js";
import { LeaveGateMapEvent, OpenGateMapEvent } from './gate_map_plugin.js';

/**
 * Hypergate open/close animation (display-only, player-local).
 *
 * The stock hypergate sprite (rlëD 2001, shared by every animated stock gate)
 * has 42 frames: one opening sequence whose final two frames flicker while
 * the gate stands open.
 *
 * Behavior (matching the original game):
 * - IDLE: closed, DRAWN as its small grey closed sprite (frame 0, frozen)
 *   while no ship has the gate selected as its landing target and no
 *   arrival is due. MEASURED (reference "Hypergates, wave 30", finding 5):
 *   wave 29's and wave 30's shots show the idle gate 150-250 px from the
 *   ship before any press. Wave 24's "not drawn" was a misreading: there
 *   the player started ON the gate, whose closed sprite showed under the
 *   ship. The closing sequence plays back down to that sprite (MEASURED
 *   at 10 fps: reference "Wave-24 leftovers, wave 25", the frames shrink
 *   inward for about 0.4-0.6 s after the gate map's Done with no pick).
 * - CLEARED: the opening sequence plays FORWARD; on reaching the last two
 *   frames it ALTERNATES between them (the "working" flicker). A player
 *   opens the gate only once traffic control has CLEARED it there
 *   (PlanetTarget `cleared`, set inside the gate's clearance zone by
 *   the selecting `l` or, after a request, with no press):
 *   selecting the gate from farther out only REQUESTS, and the gate stays
 *   a closed idle sprite (MEASURED: reference "Hypergate `l` range and the
 *   request lines, wave 29", "only the clearance OPENS the gate").
 * - DESELECTED: the sequence plays BACKWARDS from wherever it is, back to
 *   closed. Mid-animation reversals continue from the current frame.
 * - ARRIVAL: a ship comes out of a gate that is ALREADY OPEN. MEASURED
 *   (reference "Hypergate emergence, wave 59", run g1, and wave 56's
 *   gate_a recording, 30 fps): the stock gate stood fully open, flickering,
 *   within two recorded frames of the new system's first, with no opening
 *   sequence on screen. So an arrival hold puts the gate straight into its
 *   open flicker (openGateAtOnce) instead of playing the 3.4 s opening from
 *   the closed sprite: playing it made the gate look closed as the player
 *   came out (Matthew, 2026-11-28: "a hypergate started in its closed
 *   state when I left it"). For the local player the browser announces the
 *   destination gate the moment the room switch starts
 *   (GateArrivalAnticipationEvent); remote ships' arrivals carry no
 *   advance information (the sim consumes the arrival marker within a
 *   tick, before any delta reaches this peer), so their gates open when the
 *   ship appears at the emergence point, and an escort or another player
 *   coming out later re-opens or extends the hold the same way. The hold
 *   then runs out and the gate plays its closing sequence.
 * - DOCKED (the gate map): the gate the local player has docked at stays
 *   open behind the map (wave 59 g1 / wave 56 gate_a: the departure gate
 *   stood open on the frames between Return and the white flash), so a
 *   pick leaves through an open gate and Done ("Hypergate jump
 *   cancelled.") plays the closing sequence from open as the ship lifts
 *   back off (reference "Wave-24 leftovers, wave 25"). Without the hold
 *   the gate began closing the moment the docked ship left the world (its
 *   landing target went with it), and the pilot lifted off from a closed
 *   gate.
 *
 * Selection visibility: PlanetTargetComponent is per-ship, delta-synced
 * simulation state, so every ship's landing target — including other
 * players' — is visible to this display world; "no one selecting it" means
 * exactly that. (In practice only player ships ever set a landing target.)
 *
 * Purely cosmetic and driven by the display world's wall clock; never
 * touches simulation state.
 */

/** How long each animation frame shows. The spöb AnimDelay of every stock
 * gate is 0 (unset; the Bible's unit is 30ths of a second), so the rate is
 * tuned to feel. */
export const GATE_FRAME_MS = 80;
/** How long an announced/observed arrival holds the gate open (it opens at
 * once, openGateAtOnce). Sized when an arrival still played the ~3.4 s
 * opening first; kept, so the arriving ship pulls well away before the gate
 * closes. (The original closed sooner: about 1.2 s after a Leviathan came
 * out in wave 59's g1, 0.3 s after a Starbridge in wave 56's gate_a.) */
export const GATE_ARRIVAL_HOLD_MS = 5000;

export interface GateAnimationState {
    mode: 'closed' | 'opening' | 'flicker' | 'closing';
    frame: number;
    /** Display-clock time (ms) the frame last advanced. */
    lastAdvance: number;
}

/**
 * Advances the gate animation state machine one display tick. Pure and
 * unit-testable: `wantOpen` is the resolved trigger (selection or arrival),
 * `frames` the sprite's frame count, `now` the display clock in ms.
 *
 * closed --open--> opening --(reaches the last two frames)--> flicker;
 * opening/flicker --close--> closing, which steps BACKWARDS from the
 * CURRENT frame (no jumps on mid-animation reversals) down to closed;
 * closing --open--> opening resumes forward from the current frame.
 */
export function stepGateAnimation(state: GateAnimationState, wantOpen: boolean,
    frames: number, now: number) {
    if (frames < 2) {
        return; // A static (single-frame) gate has nothing to animate.
    }
    const advance = now - state.lastAdvance >= GATE_FRAME_MS;
    switch (state.mode) {
        case 'closed':
            state.frame = 0;
            if (wantOpen) {
                state.mode = 'opening';
                state.lastAdvance = now;
            }
            break;
        case 'opening':
            if (!wantOpen) {
                // Reverse from the current frame; no jump.
                state.mode = 'closing';
                break;
            }
            if (advance) {
                state.lastAdvance = now;
                if (state.frame + 1 >= frames - 1) {
                    state.frame = frames - 1;
                    state.mode = 'flicker';
                } else {
                    state.frame++;
                }
            }
            break;
        case 'flicker':
            if (!wantOpen) {
                state.mode = 'closing';
                break;
            }
            if (advance) {
                state.lastAdvance = now;
                // The open gate alternates between the sequence's last two
                // frames.
                state.frame =
                    state.frame === frames - 1 ? frames - 2 : frames - 1;
            }
            break;
        case 'closing':
            if (wantOpen) {
                // Resume opening from the current frame; no jump.
                state.mode = 'opening';
                break;
            }
            if (advance) {
                state.lastAdvance = now;
                if (state.frame <= 1) {
                    state.frame = 0;
                    state.mode = 'closed';
                } else {
                    state.frame--;
                }
            }
            break;
    }
}

/**
 * Shows the gate fully open (its flicker) at once, from wherever it is: a
 * ship is coming out of it (reference "Hypergate emergence, wave 59").
 * Already flickering, it is left alone so the flicker keeps its rhythm.
 */
export function openGateAtOnce(state: GateAnimationState, frames: number,
    now: number) {
    if (frames < 2 || state.mode === 'flicker') {
        return;
    }
    state.mode = 'flicker';
    state.frame = frames - 1;
    state.lastAdvance = now;
}

export const GateAnimationComponent =
    new Component<GateAnimationState>('GateAnimation');

const GateAnimationProvider = Provide({
    name: 'GateAnimationProvider',
    provided: GateAnimationComponent,
    args: [PlanetDataComponent] as const,
    factory: (): GateAnimationState =>
        ({ mode: 'closed', frame: 0, lastAdvance: 0 }),
    // #156 pin (shared: *): GateAnimationPlugin registers after
    // BoardingDisplayPlugin.
    after: [BoardingUiSystem],
});

/**
 * Announces that a ship (the local player) is about to arrive through the
 * gate whose spöb global id is `spob`. The browser emits this on the
 * destination display world as soon as it exists — before the room join
 * completes and the ship is inserted — so the gate's opening gets whatever
 * head start that latency provides.
 */
export const GateArrivalAnticipationEvent =
    new EcsEvent<{ spob: string }>('GateArrivalAnticipationEvent');

/**
 * spöb global id -> display-clock time (ms) until which that gate holds
 * open for an arrival. A resource (not per-gate state) so an anticipation
 * that lands before the gate entity or its animation state exists is not
 * lost.
 */
export const GateAnticipationResource =
    new Resource<Map<string, number>>('GateAnticipation');

/**
 * spöb global id -> display-clock time (ms) until which the gate the local
 * player docked at holds open: Infinity while the gate map is up, a short
 * tail after a pick (in case the transit fails and the ship lifts back off
 * here), dropped on Done so the gate closes as the ship lifts off. Unlike
 * an arrival, a dock hold never jumps the animation: the gate was already
 * open for the cleared ship that docked.
 */
export const GateDockHoldResource =
    new Resource<Map<string, number>>('GateDockHold');

const DockAtGateSystem = new System({
    name: 'GateAnimationDockAtGate',
    events: [OpenGateMapEvent],
    args: [OpenGateMapEvent, GateDockHoldResource, SingletonComponent] as const,
    step({ gateSpob }, holds) {
        holds.set(gateSpob, Infinity);
    },
});

const LeaveGateSystem = new System({
    name: 'GateAnimationLeaveGate',
    events: [LeaveGateMapEvent],
    args: [LeaveGateMapEvent, GateDockHoldResource, TimeResource,
        SingletonComponent] as const,
    step({ destinationSpob }, holds, time) {
        // Only the local player docks, at one gate at a time.
        for (const spob of [...holds.keys()]) {
            if (destinationSpob === null) {
                holds.delete(spob);
            } else {
                holds.set(spob, time.time + GATE_ARRIVAL_HOLD_MS);
            }
        }
    },
});

const AnticipateArrivalSystem = new System({
    name: 'AnticipateArrivalSystem',
    events: [GateArrivalAnticipationEvent],
    args: [GateArrivalAnticipationEvent, GateAnticipationResource,
        TimeResource] as const,
    step({ spob }, anticipation, time) {
        anticipation.set(spob, time.time + GATE_ARRIVAL_HOLD_MS);
    },
});

const GateQuery = new Query([PlanetComponent, PlanetDataComponent,
    MovementStateComponent] as const);

/**
 * How near a gate's centre a ship that appears out of nowhere must be for
 * this peer to take it as just arrived through that gate. Ships emerge AT
 * the centre (GateArrivalSystem, reference wave 59) and coast out at half
 * their top speed, so the radius is the coast this peer may miss before it
 * first sees the ship (the 600 px the old 300 px emergence point allowed).
 */
export const GATE_ARRIVAL_SIGHTING_RADIUS = 600;

/**
 * A ship appearing out of nowhere at a gate just arrived through it (remote
 * players' transits give this peer no earlier signal): hold that gate open.
 * NOT the local player's own ship: its gate arrivals are announced
 * (GateArrivalAnticipationEvent), and its other appearances at a gate are
 * no arrival: the lift-off after the gate map's Done, where the original
 * plays the closing sequence at once (reference "Wave-24 leftovers, wave
 * 25"), or a pilot that starts on a gate, whose closed sprite shows under
 * the ship (reference "Hypergates, wave 30").
 */
const ShipArrivedAtGateSystem = new System({
    name: 'ShipArrivedAtGateSystem',
    events: [AddEvent],
    args: [ShipComponent, MovementStateComponent,
        Optional(ControlledByComponent), GateAnticipationResource,
        TimeResource, RunQuery, GetEntity, GetWorld] as const,
    step(_ship, movement, controlledBy, anticipation, time, runQuery, entity,
        world) {
        const localPeer = world.resources.get(CommunicatorResource)?.uuid;
        if (entity.components.has(PlayerShipSelector)
            || (localPeer !== undefined && controlledBy?.peerId === localPeer)) {
            return;
        }
        for (const [planet, planetData, gateMovement] of runQuery(GateQuery)) {
            if (planetData.gate?.kind !== 'hypergate') {
                continue;
            }
            const distance = movement.position
                .subtract(gateMovement.position).length;
            if (distance < GATE_ARRIVAL_SIGHTING_RADIUS) {
                anticipation.set(planet.id, time.time + GATE_ARRIVAL_HOLD_MS);
            }
        }
    },
    // #156 pin (shared: *): among the AddEvent handlers, after the graphic
    // insert.
    after: [AnimationGraphicInsert],
});

/**
 * A ship's landing selection plus everything the clearance rule reads. A
 * PLAYER (the only kind of ship that carries a legal record) opens a gate
 * only while it holds the gate's clearance (holdsGateClearance: its `l`
 * inside the clearance zone was answered with #91-93, and the clearance
 * has not lapsed) and only if the gate
 * would still let it through — the same
 * stellarClearanceFor verdict the landing gate, radar blip and comm dialog
 * quote (ränk 147 unlocks the stock network) — so a pilot without access
 * sees a gate that ignores them. NPC selections open it as before.
 */
const NpcGateQuery = new Query([NpcComponent, MovementStateComponent] as const);

const ShipTargetQuery = new Query([PlanetTargetComponent,
    Optional(LegalRecordsComponent), Optional(ShipDataComponent),
    Optional(OutfitsStateComponent), Optional(StellarBribesComponent),
    Optional(ActiveRanksComponent), Optional(MissionsComponent),
    Optional(DominatedComponent)] as const);

/** Whether `holds` keeps the gate `spob` open at `now`; drops a lapsed hold. */
function holdStands(holds: Map<string, number>, spob: string, now: number) {
    const until = holds.get(spob);
    if (until === undefined) {
        return false;
    }
    if (now < until) {
        return true;
    }
    holds.delete(spob);
    return false;
}

export const GateAnimationSystem = new System({
    name: 'GateAnimationSystem',
    args: [GateAnimationComponent, PlanetComponent, PlanetDataComponent,
        AnimationGraphicComponent, UUID, TimeResource,
        GateAnticipationResource, GateDockHoldResource, RunQuery,
        GetWorld] as const,
    step(state, planet, planetData, graphic, uuid, time, anticipation,
        dockHolds, runQuery, world) {
        // Optional resources: a test world without game data treats every
        // selection as cleared (the pre-clearance rule).
        const gameData = world.resources.get(SimulationGameDataResource);
        const simTime = world.resources.get(SimulationTimeResource);
        if (planetData.gate?.kind !== 'hypergate') {
            return;
        }
        // The frame count comes from the loaded sprite sheet (all frames load
        // regardless of the declared 'normal' range). A single-frame gate
        // (e.g. plug-in gates with static sprites) has nothing to animate.
        const sprites = [...graphic.sprites.values()];
        const frames = Math.min(...sprites.map(s => s.frames));
        if (!Number.isFinite(frames) || frames < 2) {
            return;
        }

        // An arrival through this gate, pending or fresh, shows it fully
        // open at once: the ship comes out of an open gate.
        const arriving = holdStands(anticipation, planet.id, time.time);
        // The gate the local player is docked at (gate map up) holds open.
        const docked = holdStands(dockHolds, planet.id, time.time);

        // Open while ANY ship has this gate selected as its landing target
        // (per-ship synced state, so other players' selections count too),
        // or while one of the holds above stands.
        let wantOpen = arriving || docked;
        for (const [target, records, shipData, outfits, bribes, ranks,
            missions, dominated] of runQuery(ShipTargetQuery)) {
            if (wantOpen) {
                break;
            }
            if (target.target !== uuid) {
                continue;
            }
            // A player that has only requested (selected from outside the
            // clearance zone), or whose clearance has lapsed (reference
            // "Landing clearance lapse, wave 32", finding 3), leaves the
            // gate closed: the lapse is a sim-clock stamp, judged against
            // the mirrored sim clock.
            if (records && !holdsGateClearance(target, simTime?.time ?? 0)) {
                continue;
            }
            // Bribe expiries are sim-clock stamps: judge them against the
            // mirrored sim clock, never this world's wall clock.
            const cleared = !records || !gameData || stellarClearanceFor({
                planetData, gameData, records, shipData, outfits, bribes,
                ranks, missions, dominated, planetId: planet.id,
                systemId: world.resources.get(SystemIdResource),
                now: simTime?.time ?? 0,
            }).cleared;
            if (cleared) {
                wantOpen = true;
                break;
            }
        }
        // An NPC flying INTO this gate to leave by it (mode 'gate',
        // npc_hypergate.ts) opens it once it is close: reference "NPC
        // hypergate traffic, wave 60", the gate stood open while the ship
        // was still about 250 px out. NpcComponent and the positions are
        // delta-synced, so every peer opens it alike.
        if (!wantOpen) {
            const gatePosition = world.entities.get(uuid)?.components
                .get(MovementStateComponent)?.position;
            if (gatePosition) {
                for (const [npc, movement] of runQuery(NpcGateQuery)) {
                    if (npc.mode === 'gate' && npc.destination === uuid
                        && movement.position.subtract(gatePosition)
                            .lengthSquared
                            < GATE_NPC_OPEN_RANGE * GATE_NPC_OPEN_RANGE) {
                        wantOpen = true;
                        break;
                    }
                }
            }
        }

        if (arriving) {
            openGateAtOnce(state, frames, time.time);
        }
        stepGateAnimation(state, wantOpen, frames, time.time);

        // Override the frame ObjectDrawSystem's rotation pass picked (planets
        // have a 1-frame 'normal' set, which pins frame 0 every tick). The
        // idle gate stays drawn at frame 0 (reference "Hypergates, wave 30").
        for (const sprite of sprites) {
            sprite.frame = Math.min(frames - 1, state.frame);
        }
    },
    // GateAnimationProvider is a #156 pin (shared: *).
    after: [ObjectDrawSystem, GateAnimationProvider],
    // #156 pin (shared: *): before the UI sound triggers.
    before: [TargetShipBeepSystem],
});

export const GateAnimationPlugin: Plugin = {
    name: 'GateAnimationPlugin',
    build(world) {
        world.addComponent(GateAnimationComponent);
        world.resources.set(GateAnticipationResource, new Map());
        world.resources.set(GateDockHoldResource, new Map());
        if (!world.resources.has(SimulationTimeResource)) {
            world.resources.set(SimulationTimeResource,
                defaultSimulationTime());
        }
        world.addSystem(GateAnimationProvider);
        world.addSystem(DockAtGateSystem);
        world.addSystem(LeaveGateSystem);
        world.addSystem(AnticipateArrivalSystem);
        world.addSystem(ShipArrivedAtGateSystem);
        world.addSystem(GateAnimationSystem);
    },
    remove(world) {
        world.removeSystem(GateAnimationSystem);
        world.removeSystem(ShipArrivedAtGateSystem);
        world.removeSystem(AnticipateArrivalSystem);
        world.removeSystem(LeaveGateSystem);
        world.removeSystem(DockAtGateSystem);
        world.removeSystem(GateAnimationProvider);
        world.resources.delete(GateAnticipationResource);
        world.resources.delete(GateDockHoldResource);
    }
}
