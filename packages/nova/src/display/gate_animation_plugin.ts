import { GetEntity, GetWorld, RunQuery, UUID } from 'nova_ecs/arg_types';
import { Component } from 'nova_ecs/component';
import { Entity } from 'nova_ecs/entity';
import { AddEvent, DeleteEvent, EcsEvent } from 'nova_ecs/events';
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
    ControlledByComponent, DominatedComponent, MissionsComponent,
    PlayerEscortComponent, PlayerShipSelector,
} from '../nova_plugin/player/index.js';
import { LegalRecordsComponent } from '../nova_plugin/reputation/index.js';
import {
    GATE_ENTER_RADIUS, GATE_NPC_OPEN_RANGE, GATE_SILHOUETTE_MS, NpcComponent,
    NpcState,
} from '../nova_plugin/npc/index.js';
import { NpcSpawnerComponent } from '../nova_plugin/spawn/index.js';
import { defaultSimulationTime, SimulationTimeResource } from './simulation_time.js';
import { AnimationGraphicComponent, AnimationGraphicInsert, ObjectDrawSystem } from './animation_graphic_plugin.js';
import { gateClipPosition } from "./models/model_pose.js";
import { BoardingUiSystem } from "./boarding_plugin.js";
import { TargetShipBeepSystem } from "./ui_sound_triggers_plugin.js";
import { LeaveGateMapEvent, OpenGateMapEvent } from './gate_map_plugin.js';

/**
 * Hypergate open/close animation (display-only, player-local).
 *
 * The stock hypergate sprite (rlëD 2001, shared by every animated stock gate)
 * has 42 frames: one opening sequence (0-9 the closed gate with a growing
 * spark, then the lightning spreading), whose last five frames loop while
 * the gate stands open.
 *
 * TIMING, MEASURED by matching every recorded frame against the 42 sprite
 * frames (reference "NPC hypergate traffic, wave 60" base 23-29 s at 10
 * fps; "Hypergate emergence, wave 59" g1 and wave 56's gate_a at 30 fps):
 * the gate steps ONE sprite frame a 60 Hz tick, opening and closing alike
 * (52-63 frames a second across the three; 0 to 38 in 0.6-0.7 s, 36 to 0
 * in 0.63 s), so either way takes about 0.7 s. Frames 0-9 all look closed,
 * so the visible closing is about 0.5 s (wave 25's 0.4-0.6 s at 10 fps).
 * Standing open it runs frames 37-41 IN ORDER, again one a tick (g1's
 * 30 fps samples step +2 mod 5: 37, 39, 41, 38, 40), and frame 36 never
 * shows. Confirmed at 60 fps (reference "Hypergate approach
 * (gateapproach)": 37, 38, 39, 40, 41, 37, ... one a captured frame); a
 * clip drawn at about 35-40 frames a second shows the same five frames
 * as 37, 39, 41, 38, 40, which looks like a longer loop but is not. (Wave 60's "about 1.9 s" runs from the start of an NPC's opening
 * to the ship coming out: the opening itself is done by 0.7 s and the gate
 * works for the rest.)
 *
 * Behavior (matching the original game):
 * - IDLE: closed, DRAWN as its small grey closed sprite (frame 0, frozen)
 *   while no ship has the gate selected as its landing target and no
 *   arrival is due. MEASURED (reference "Hypergates, wave 30", finding 5):
 *   wave 29's and wave 30's shots show the idle gate 150-250 px from the
 *   ship before any press. Wave 24's "not drawn" was a misreading: there
 *   the player started ON the gate, whose closed sprite showed under the
 *   ship. The closing sequence plays back down to that sprite (reference
 *   "Wave-24 leftovers, wave 25": the frames shrink inward after the gate
 *   map's Done with no pick).
 * - CLEARED: the opening sequence plays FORWARD and then loops its last
 *   five frames (the "working" mode, `flicker` here). A player
 *   opens the gate only once traffic control has CLEARED it there
 *   (PlanetTarget `cleared`, set inside the gate's clearance zone by
 *   the selecting `l` or, after a request, with no press):
 *   selecting the gate from farther out only REQUESTS, and the gate stays
 *   a closed idle sprite (MEASURED: reference "Hypergate `l` range and the
 *   request lines, wave 29", "only the clearance OPENS the gate").
 * - DESELECTED: the sequence plays BACKWARDS from wherever it is, back to
 *   closed. Mid-animation reversals continue from the current frame.
 * - ARRIVAL: a ship comes out of a gate that is ALREADY OPEN. MEASURED
 *   (reference "Hypergate emergence, wave 59", run g1, 30 fps): the stock
 *   gate stood open, working, from the third recorded frame of the new
 *   system, with no opening sequence on screen. So an arrival hold puts
 *   the gate straight into its working loop (openGateAtOnce) instead of
 *   playing the opening from the closed sprite: playing it made the gate
 *   look closed as the player
 *   came out (Matthew, 2026-11-28: "a hypergate started in its closed
 *   state when I left it"). For the local player the browser announces the
 *   destination gate the moment the room switch starts
 *   (GateArrivalAnticipationEvent); remote ships' arrivals carry no
 *   advance information (the sim consumes the arrival marker within a
 *   tick, before any delta reaches this peer), so their gates open when the
 *   ship appears at the emergence point, and another player coming out
 *   later re-opens or extends the hold the same way. The local player's
 *   own escorts leave the gate alone: the original did NOT re-open for an
 *   escort (g1's came out about 2.8 s after the player, by a closed gate).
 *   The hold (GATE_ARRIVAL_HOLD_MS, counted from the player's ship being
 *   in the world) then runs out and the gate plays its closing sequence.
 * - NPC ARRIVAL: the gate plays its WHOLE opening first. MEASURED
 *   (reference "NPC hypergate traffic, wave 60", "What an arrival looks
 *   like"): the gate opens, about 2 s later a grey silhouette of the hull
 *   fades in at its centre and the ship comes out; several ships come out
 *   of one opening; the gate closes about 0.6 s after the last. The sim
 *   STAGES an NPC's gate arrival on the spawner (NpcSpawner `gateArrivals`,
 *   npc/npc_hypergate.ts GATE_ARRIVAL_LEAD_MS) before the ship exists, so
 *   this peer opens the gate the moment it sees one pending there, keeps it
 *   open while any is, and starts closing GATE_NPC_ARRIVAL_HOLD_MS after
 *   the last ship is out (gate_silhouette_plugin.ts draws the silhouette).
 * - NPC DEPARTURE: an NPC flying into the gate opens it once it is
 *   GATE_NPC_OPEN_RANGE out, and the gate holds open while its silhouette
 *   fades at the centre (GATE_SILHOUETTE_MS) before closing (wave 60: "at
 *   the centre it turned into the grey silhouette, faded within about 0.3
 *   s and the gate closed").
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

/** How long each animation frame shows: one frame a 60 Hz tick (MEASURED,
 * see TIMING above; the spöb AnimDelay of every stock gate is 0, unset). */
export const GATE_FRAME_MS = 1000 / 60;
/** How many of the sequence's last frames loop while the gate stands open
 * (37-41 of the stock 42; MEASURED, see TIMING above). */
export const GATE_WORKING_FRAMES = 5;
/**
 * How long an arrival holds the gate open (it opens at once,
 * openGateAtOnce) before it starts closing. Taken from ONE arrival, and NOT
 * PINNED: in wave 59's g1 (a Leviathan into HG-Kania) the gate worked from
 * the new system's third recorded frame and began closing 1.15 s after
 * the first; in wave 56's gate_a (a Leviathan into HG-Alphara) it was
 * already closing on the first frame after the white flash (frame 35,
 * about 0.1 s in). Nothing in the recordings explains the difference (same
 * hull, both coasting at 22 px/s, so it is not the ship clearing the
 * gate). An NPC's arrival (wave 60 base, 23-29 s) held about 3.4 s after
 * the ship came out. This takes g1's 1.15 s, the one player arrival seen
 * standing open; pinning it needs a reference run of several arrivals.
 */
export const GATE_ARRIVAL_HOLD_MS = 1150;
/**
 * How long the gate stays working after an NPC comes out before it starts
 * closing. MEASURED (wave 60 base, `spells.jsonl` / `silhouettes.jsonl`,
 * ~25 single openings at 10 fps): the blue lightning is gone 0.5-0.6 s
 * after the ship shows in colour, and the closing takes about 0.45 s from
 * the working loop to the frames without lightning (frame ~15), so the
 * closing starts about 0.1-0.15 s after the ship is out.
 */
export const GATE_NPC_ARRIVAL_HOLD_MS = 150;
/** How near the centre an NPC that came out of a gate (NpcState
 * `departHeading`) must be first seen for this peer to take it as just
 * arrived: it comes out AT the centre at twice its top speed, so a frame
 * or two of flight. Farther out it came out long ago (a world this peer
 * has just entered). */
export const GATE_NPC_ARRIVAL_SIGHTING_RADIUS = 150;
/** How long the gate the local player docked at stays open after a pick on
 * the gate map, in case the transit fails and the ship lifts back off here
 * (the world normally tears down first). Not a measurement. */
export const GATE_PICK_HOLD_MS = 5000;

export interface GateAnimationState {
    mode: 'closed' | 'opening' | 'flicker' | 'closing';
    frame: number;
    /** Display-clock time (ms) the frame last advanced. */
    lastAdvance: number;
}

/** The first frame of the working loop for a sprite of `frames` frames. */
export function workingLoopStart(frames: number) {
    return Math.max(0, frames - GATE_WORKING_FRAMES);
}

/** The frame a gate is on at display time `now`, and how far it is on its way
 * to the next. */
export function gateFrameNow(state: GateAnimationState, now: number): number {
    const passed = Math.min(1, Math.max(0,
        (now - state.lastAdvance) / GATE_FRAME_MS));
    return state.mode === 'closed' ? state.frame
        : state.mode === 'closing' ? state.frame - passed
            : state.frame + passed;
}

/**
 * Advances the gate animation state machine to display time `now`. Pure and
 * unit-testable: `wantOpen` is the resolved trigger (selection or arrival),
 * `frames` the sprite's frame count, `now` the display clock in ms.
 *
 * closed --open--> opening --(reaches the last frame)--> flicker (the
 * working loop over the last GATE_WORKING_FRAMES frames, in order);
 * opening/flicker --close--> closing, which steps BACKWARDS from the
 * CURRENT frame (no jumps on mid-animation reversals) down to closed;
 * closing --open--> opening resumes forward from the current frame.
 *
 * The frame steps by elapsed TIME, one per GATE_FRAME_MS, so a display
 * running below 60 fps still opens and closes the gate in about 0.7 s.
 */
export function stepGateAnimation(state: GateAnimationState, wantOpen: boolean,
    frames: number, now: number) {
    if (frames < 2) {
        return; // A static (single-frame) gate has nothing to animate.
    }
    if (state.mode === 'closed') {
        state.frame = 0;
        if (wantOpen) {
            // Frame 0 shows now; the sequence steps from here.
            state.mode = 'opening';
            state.lastAdvance = now;
        }
        return;
    }
    // Reversals take effect at once, from the current frame.
    if (wantOpen && state.mode === 'closing') {
        state.mode = 'opening';
    } else if (!wantOpen && state.mode !== 'closing') {
        state.mode = 'closing';
    }
    // The epsilon keeps a clock advanced in exact 1000/60 ms steps from
    // losing a frame to rounding.
    const steps = Math.floor(
        (now - state.lastAdvance) / GATE_FRAME_MS + 1e-6);
    if (steps <= 0) {
        return;
    }
    state.lastAdvance += steps * GATE_FRAME_MS;
    const loopStart = workingLoopStart(frames);
    // Bounded: after a long stall (a hidden tab) one full pass is plenty.
    for (let i = 0; i < Math.min(steps, 2 * frames); i++) {
        if (state.mode === 'opening') {
            state.frame++;
            if (state.frame >= frames - 1) {
                state.frame = frames - 1;
                state.mode = 'flicker';
            }
        } else if (state.mode === 'flicker') {
            state.frame = state.frame >= frames - 1
                || state.frame < loopStart ? loopStart : state.frame + 1;
        } else {
            state.frame--;
            if (state.frame <= 0) {
                state.frame = 0;
                state.mode = 'closed';
                return;
            }
        }
    }
}

/**
 * Shows the gate standing open (its working loop) at once, from wherever it
 * is: a ship is coming out of it (reference "Hypergate emergence, wave
 * 59"). Already working, it is left alone so the loop keeps its rhythm.
 */
export function openGateAtOnce(state: GateAnimationState, frames: number,
    now: number) {
    if (frames < 2 || state.mode === 'flicker') {
        return;
    }
    state.mode = 'flicker';
    state.frame = workingLoopStart(frames);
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
 * completes and the ship is inserted — so the gate stands open from the
 * world's first frame, and its hold runs from the moment the ship appears
 * (GatePendingArrivalResource).
 */
export const GateArrivalAnticipationEvent =
    new EcsEvent<{ spob: string }>('GateArrivalAnticipationEvent');

/**
 * spöb global id -> how much longer (ms) that gate holds open for an
 * arrival. A resource (not per-gate state) so an anticipation that lands
 * before the gate entity or its animation state exists is not lost. A
 * COUNTDOWN (ArrivalHoldClockSystem), each step taking at most
 * ARRIVAL_HOLD_MAX_STEP_MS off it, so a stall while the new system loads
 * (0.6 s with no frame in a headless run, right after the ship went in)
 * cannot eat a hold the player never saw.
 */
export const GateAnticipationResource =
    new Resource<Map<string, number>>('GateAnticipation');

/** The most one display step counts off an arrival hold. */
export const ARRIVAL_HOLD_MAX_STEP_MS = 50;

const ArrivalHoldClockSystem = new System({
    name: 'GateArrivalHoldClock',
    args: [GateAnticipationResource, TimeResource, SingletonComponent] as const,
    step(anticipation, time) {
        const elapsed = Math.min(Math.max(0, time.delta_ms),
            ARRIVAL_HOLD_MAX_STEP_MS);
        for (const [spob, remaining] of anticipation) {
            if (remaining - elapsed <= 0) {
                anticipation.delete(spob);
            } else {
                anticipation.set(spob, remaining - elapsed);
            }
        }
    },
});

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
                holds.set(spob, time.time + GATE_PICK_HOLD_MS);
            }
        }
    },
});

/**
 * The gates an announced local arrival is still pending at: the gate holds
 * open (up to ARRIVAL_PENDING_MAX_MS) until the player's ship appears in
 * this world, and GATE_ARRIVAL_HOLD_MS counts from THAT moment. Counted
 * from the announcement instead, the room join (0.6 s in a headless run)
 * ate half the 1.15 s hold before the player could see the gate.
 */
export const GatePendingArrivalResource =
    new Resource<Set<string>>('GatePendingArrival');

/** The most an announced arrival holds its gate open waiting for the ship
 * (a transit that never completes tears this world down anyway). */
export const ARRIVAL_PENDING_MAX_MS = 15000;

const AnticipateArrivalSystem = new System({
    name: 'AnticipateArrivalSystem',
    events: [GateArrivalAnticipationEvent],
    args: [GateArrivalAnticipationEvent, GateAnticipationResource,
        GatePendingArrivalResource] as const,
    step({ spob }, anticipation, pending) {
        anticipation.set(spob, ARRIVAL_PENDING_MAX_MS);
        pending.add(spob);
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
 * (GateArrivalAnticipationEvent; its appearance only starts that hold's
 * clock), and its other appearances at a gate are no arrival: the lift-off
 * after the gate map's Done, where the original plays the closing sequence
 * at once (reference "Wave-24 leftovers, wave 25"), or a pilot that starts
 * on a gate, whose closed sprite shows under the ship (reference
 * "Hypergates, wave 30"). Nor the local player's escorts.
 */
const ShipArrivedAtGateSystem = new System({
    name: 'ShipArrivedAtGateSystem',
    events: [AddEvent],
    args: [ShipComponent, MovementStateComponent,
        Optional(PlayerEscortComponent), Optional(NpcComponent),
        GateAnticipationResource, GatePendingArrivalResource, RunQuery,
        GetEntity, GetWorld] as const,
    step(_ship, movement, escort, npc, anticipation, pending, runQuery,
        entity, world) {
        const localPeer = world.resources.get(CommunicatorResource)?.uuid;
        const isLocal = (ship: Entity | undefined) => !!ship
            && (ship.components.has(PlayerShipSelector)
                || (localPeer !== undefined && ship.components
                    .get(ControlledByComponent)?.peerId === localPeer));
        if (isLocal(entity)) {
            // The announced arrival's ship is here: its hold starts now.
            for (const spob of pending) {
                anticipation.set(spob, GATE_ARRIVAL_HOLD_MS);
            }
            pending.clear();
            return;
        }
        if (escort && isLocal(world.entities.get(escort.player))) {
            // The player's own escorts do not touch the gate: in the
            // original g1's came out about 2.8 s after the player, past a
            // gate that had closed (NovaJS's come out a tick after him).
            return;
        }
        // An NPC came out of a gate only if it carries the heading it came
        // out on (spawn/npc_spawn_plugin.ts leaveFromGate): any other NPC
        // appearing near a gate (the population this peer sees on entering
        // the system, a fleet's escorts beside their lead) is no arrival.
        if (npc && npc.departHeading === undefined) {
            return;
        }
        const radius = npc ? GATE_NPC_ARRIVAL_SIGHTING_RADIUS
            : GATE_ARRIVAL_SIGHTING_RADIUS;
        const hold = npc ? GATE_NPC_ARRIVAL_HOLD_MS : GATE_ARRIVAL_HOLD_MS;
        for (const [planet, planetData, gateMovement] of runQuery(GateQuery)) {
            if (planetData.gate?.kind !== 'hypergate') {
                continue;
            }
            const distance = movement.position
                .subtract(gateMovement.position).length;
            if (distance < radius) {
                anticipation.set(planet.id, Math.max(hold,
                    anticipation.get(planet.id) ?? 0));
            }
        }
    },
    // #156 pin (shared: *): among the AddEvent handlers, after the graphic
    // insert.
    after: [AnimationGraphicInsert],
});

/**
 * The gate (its entity uuid) an NPC that has just left this world went
 * INTO: one in mode 'gate' bound for it, gone within twice the sim's
 * GATE_ENTER_RADIUS of its centre (the sim lets it go inside that
 * radius); undefined for any other NPC that left (a jump, a landing, a
 * kill).
 */
export function gateEntered(npc: NpcState, position: { x: number, y: number },
    world: { entities: ReadonlyMap<string, Entity> }): string | undefined {
    if (npc.mode !== 'gate' || !npc.destination) {
        return undefined;
    }
    const gatePosition = world.entities.get(npc.destination)?.components
        .get(MovementStateComponent)?.position;
    if (!gatePosition) {
        return undefined;
    }
    const dx = position.x - gatePosition.x;
    const dy = position.y - gatePosition.y;
    return dx * dx + dy * dy < 4 * GATE_ENTER_RADIUS * GATE_ENTER_RADIUS
        ? npc.destination : undefined;
}

/**
 * gate entity uuid -> display-clock time (ms) until which the gate holds
 * open for an NPC that has just gone into it: its silhouette fades at the
 * centre first (GATE_SILHOUETTE_MS; gate_silhouette_plugin.ts).
 */
export const GateDepartureHoldResource =
    new Resource<Map<string, number>>('GateDepartureHold');

const NpcEnteredGateSystem = new System({
    name: 'NpcEnteredGateSystem',
    events: [DeleteEvent],
    args: [NpcComponent, MovementStateComponent, GateDepartureHoldResource,
        TimeResource, GetWorld] as const,
    step(npc, movement, holds, time, world) {
        const gate = gateEntered(npc, movement.position, world);
        if (gate) {
            holds.set(gate, time.time + GATE_SILHOUETTE_MS);
        }
    },
});

/** Whether an NPC's arrival is staged (pending) at the gate entity
 * `gateUuid` (NpcSpawner `gateArrivals`, synced to every peer), and the
 * soonest sim time one comes out. */
function stagedArrival(world: { entities: ReadonlyMap<string, Entity> },
    gateUuid: string): number | undefined {
    const arrivals = world.entities.get('npc spawner')?.components
        .get(NpcSpawnerComponent)?.gateArrivals;
    let soonest: number | undefined;
    for (const arrival of arrivals ?? []) {
        if (arrival.gate === gateUuid) {
            soonest = Math.min(soonest ?? Infinity, arrival.emergeAt);
        }
    }
    return soonest;
}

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
        GateAnticipationResource, GateDockHoldResource,
        GateDepartureHoldResource, RunQuery, GetWorld] as const,
    step(state, planet, planetData, graphic, uuid, time, anticipation,
        dockHolds, departHolds, runQuery, world) {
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
        const arriving = anticipation.has(planet.id);
        // The gate the local player is docked at (gate map up) holds open.
        const docked = holdStands(dockHolds, planet.id, time.time);
        // An NPC's staged arrival plays the whole opening first; an NPC
        // that has just gone in holds it while its silhouette fades.
        const staged = stagedArrival(world, uuid);
        const departing = holdStands(departHolds, uuid, time.time);

        // Open while ANY ship has this gate selected as its landing target
        // (per-ship synced state, so other players' selections count too),
        // or while one of the holds above stands.
        let wantOpen = arriving || docked || staged !== undefined
            || departing;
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
        } else if (staged !== undefined && state.mode === 'closed'
            && staged - (simTime?.time ?? 0) < frames * GATE_FRAME_MS) {
            // A staged arrival this peer learnt of too late for the whole
            // opening (it has just entered the system): the ship still
            // comes out of an open gate.
            openGateAtOnce(state, frames, time.time);
        }
        stepGateAnimation(state, wantOpen, frames, time.time);

        // Override the frame ObjectDrawSystem's rotation pass picked (planets
        // have a 1-frame 'normal' set, which pins frame 0 every tick). The
        // idle gate stays drawn at frame 0 (reference "Hypergates, wave 30").
        for (const sprite of sprites) {
            sprite.frame = Math.min(frames - 1, state.frame);
        }
        graphic.clipPosition = gateClipPosition(
            gateFrameNow(state, time.time), frames, GATE_WORKING_FRAMES);
    },
    // GateAnimationProvider is a #156 pin (shared: *).
    after: [ObjectDrawSystem, GateAnimationProvider, ArrivalHoldClockSystem],
    // #156 pin (shared: *): before the UI sound triggers.
    before: [TargetShipBeepSystem],
});

export const GateAnimationPlugin: Plugin = {
    name: 'GateAnimationPlugin',
    build(world) {
        world.addComponent(GateAnimationComponent);
        world.resources.set(GateAnticipationResource, new Map());
        world.resources.set(GateDockHoldResource, new Map());
        world.resources.set(GatePendingArrivalResource, new Set());
        world.resources.set(GateDepartureHoldResource, new Map());
        if (!world.resources.has(SimulationTimeResource)) {
            world.resources.set(SimulationTimeResource,
                defaultSimulationTime());
        }
        world.addSystem(GateAnimationProvider);
        world.addSystem(ArrivalHoldClockSystem);
        world.addSystem(DockAtGateSystem);
        world.addSystem(LeaveGateSystem);
        world.addSystem(AnticipateArrivalSystem);
        world.addSystem(ShipArrivedAtGateSystem);
        world.addSystem(NpcEnteredGateSystem);
        world.addSystem(GateAnimationSystem);
    },
    remove(world) {
        world.removeSystem(GateAnimationSystem);
        world.removeSystem(NpcEnteredGateSystem);
        world.removeSystem(ShipArrivedAtGateSystem);
        world.removeSystem(AnticipateArrivalSystem);
        world.removeSystem(LeaveGateSystem);
        world.removeSystem(DockAtGateSystem);
        world.removeSystem(ArrivalHoldClockSystem);
        world.removeSystem(GateAnimationProvider);
        world.resources.delete(GateAnticipationResource);
        world.resources.delete(GateDockHoldResource);
        world.resources.delete(GatePendingArrivalResource);
        world.resources.delete(GateDepartureHoldResource);
    }
}
