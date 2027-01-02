/**
 * ============================================================================
 * Entering a system: the one transition that builds a world
 * ============================================================================
 *
 * Every way the local player arrives in a system — the startup entry, a
 * hyperspace jump, a hypergate pick, a wormhole, a recovery re-entry —
 * comes through {@link jumpTo}. It tears the system being left down,
 * claims the destination (names it, joins its room), builds the
 * serializer world and the simulation worker, joins the room's history,
 * builds the display world, waits for the server peer, inserts the
 * player and its fleet, and publishes the whole thing as ONE
 * {@link LiveSystem} on the client state machine (client/client_state.ts):
 * `beginTransit` -> `claimSystem` -> `arrive`.
 *
 * Under a session generation (client/session_transitions.ts): an
 * exit-to-title mid-way invalidates the scope, the next `check()` throws,
 * the scope's failure cleanups terminate the worker, discard the display
 * world if one was built, and release the claim, and the escort batch
 * goes back to its rosters. No world is ever published over the title
 * screen, nor left drawn and listening under the next one.
 */
import * as Comlink from 'comlink';
import { CommunicatorResource } from 'nova_ecs/plugins/multiplayer_plugin';
import {
    MovementStateComponent, MovementTimeLimitResource,
} from 'nova_ecs/plugins/movement_plugin';
import { TimePlugin, TimeScaleResource } from 'nova_ecs/plugins/time_plugin';
import type { Plugin } from 'nova_ecs/plugin';
import type { Entity } from 'nova_ecs/entity';
import { World } from 'nova_ecs/world';
import type * as PIXI from 'pixi.js';
import type { CoreDifference } from '../rust_engine/comparing_core.js';
import { combineLatest, filter, firstValueFrom, Subscription, timeout } from 'rxjs';
import { enhancementEnabled, onEnhancementsChanged } from '../enhancements.js';
import {
    DirectConnections, liveDirectConnections, setLiveDirectConnections,
} from './direct_connections.js';
import { v4 } from 'uuid';
import {
    applySimulationFrame, applySimulationFrameSliced, movementSyncedSinceStep,
    stageSimulationFrameGameData, syncedComponents, warnedUnsyncableEntities,
} from '../communication/apply_simulation_frame.js';
import type { AsyncSimulationBridgeClient } from '../communication/async_simulation_bridge_client.js';
import type { SimulationFrame } from '../communication/simulation_frame.js';
import {
    makeBrowserSimulationBridgeClient,
} from '../communication/simulation_bridge_browser_worker.js';
import {
    forwardRoomToWorker, workerRoomState,
} from '../communication/worker_room_communicator.js';
import { DEBUG_FLAGS } from '../debug_flags.js';
import { Display } from '../display/display_plugin.js';
import { closeFlightOverlays } from '../display/flight_overlays.js';
import { GateArrivalAnticipationEvent } from '../display/gate_animation_plugin.js';
import {
    addBelowJumpFade, holdStatusBarForDeparture, jumpFadeCovering,
} from '../display/jump_fade_plugin.js';
import {
    setArrivalAbandoned, setArrivalJumped, setArrivalRoute,
} from '../display/status_message_plugin.js';
import { PixiAppResource } from '../display/pixi_app_resource.js';
import { LoopingSounds } from '../display/sound_plugin.js';
import { DisplayRoot } from '../display/stage_resource.js';
import { SimulationTimeResource } from '../display/simulation_time.js';
import { RoomSpeedResource } from '../display/speed_indicator_plugin.js';
import { disposeStarmap } from '../display/starmap_plugin.js';
import { applySystemBackground } from '../display/system_environment_plugin.js';
import {
    ControlsSubject, DisplayAssetDataResource, SimulationGameDataResource, SystemIdResource,
} from '../nova_plugin/core/index.js';
import {
    GateArrivalComponent, gateEmergenceAngle, reconcileRouteOnArrival,
} from '../nova_plugin/travel/index.js';
import type { MissionShipArrival } from '../nova_plugin/missions/index.js';
import { ShipDataComponent } from '../nova_plugin/ship/index.js';
import { Angle } from 'nova_ecs/datatypes/angle';
import { Position } from 'nova_ecs/datatypes/position';
import { Vector } from 'nova_ecs/datatypes/vector';
import { makeSimulationSerializer } from '../nova_plugin/make_system.js';
import {
    restoreSavedEscorts, prepareCarriedEntitiesForFreshWorld,
} from '../nova_plugin/pilot/index.js';
import {
    carriedBatchMustHold, CarriedEscort, restoreFailedTransitionBatch,
    takeEscortsForTransition,
} from '../spaceport/landed_escorts.js';
import { takeMissingAmmoStock } from '../spaceport/escort_restock.js';
import {
    restorePendingHires, takePendingHires,
} from '../spaceport/pending_escorts.js';
import { resetOfferRolls } from '../spaceport/mission_offers.js';
import { settleCarriedMapOutfits } from '../spaceport/map_outfit.js';
import { claimActiveSystem } from './active_system_claim.js';
import { showDataNotice } from './byo/data_notice.js';
import type { SimulationGameDataInterface } from './gamedata/simulation_game_data.js';
import {
    arrive, beginTransit, claimSystem, ClientState, liveSystem, LiveSystem,
    releaseClaim, TransitPlan,
} from './client_state.js';
import { insertPlayerAndFleet } from './fleet_insertion.js';
import {
    prepareMissionShips, refundLostFighters, restoreAutoAbortShips,
} from './fleet_ledger.js';
import { applyDisplaySpeed } from './frame_pump.js';
import { FrameBudget, FrameSliceResource } from './frame_slice.js';
import { onResyncFailed } from './resync_failure.js';
import { describeJoinRefusal } from './room_keys.js';
import { ClientRuntime, SERVER_PEER_TIMEOUT_MS } from './runtime.js';
import { isSessionEnded, TransitionScope } from './session_transitions.js';

/**
 * Subscribes the client's handlers to a freshly built display world's
 * events (landing, departure, jumps, gate transits, escort carries, the
 * dialogs' bridge calls). Supplied by the game session, which owns those
 * handlers; kept out of here so this module has no reason to know about
 * them.
 */
export type WorldWiring = (world: World,
    bridge: AsyncSimulationBridgeClient, systemId: string) => void;

/**
 * The three things a system entry BUILDS, as a seam: the simulation's
 * serializer, the simulation itself (a worker and the two ends of its
 * bridge), and the display world. The game always uses
 * {@link BROWSER_ENTRY_DEPS}; a spec hands {@link jumpTo} stand-ins, which
 * is what lets a whole entry — claim, insertions, a late failure, the
 * hand-back — run under node with no Worker and no PIXI renderer (issue
 * #340's test gap).
 */
export interface SystemEntryDeps {
    makeSerializer(gameData: ClientRuntime['gameData']):
        Promise<LiveSystem['serializer']>;
    makeSimulation(serializer: LiveSystem['serializer']): {
        worker: Worker,
        host: ReturnType<typeof makeBrowserSimulationBridgeClient>['host'],
        client: AsyncSimulationBridgeClient,
    };
    makeDisplayWorld(runtime: ClientRuntime, systemId: string,
        sliceBudget?: FrameBudget): Promise<World>;
    /** The plugin makeDisplayWorld's worlds are built with, to discard one. */
    display: Plugin;
}

export function makeSimulationWorker(): Worker {
    // A page playing on its own folder names itself in the worker's
    // URL, so the service worker serves the worker that folder's data
    // too (client/byo/sw_protocol.ts BYO_HOST_PARAM, docs/byo_data.md).
    return new Worker('/simulation_bridge_browser_worker_bundle.js'
        + (window.novaBoot?.local?.workerQuery ?? ''), {
        type: 'module',
    });
}

export const BROWSER_ENTRY_DEPS: SystemEntryDeps = {
    makeSerializer: gameData => makeSimulationSerializer(gameData),
    makeSimulation(serializer) {
        const worker = makeSimulationWorker();
        return { worker, ...makeBrowserSimulationBridgeClient(worker, serializer) };
    },
    makeDisplayWorld: (runtime, systemId, sliceBudget) =>
        makeDisplayWorld(runtime, systemId, sliceBudget),
    display: Display,
};

/**
 * What an entry got done before it failed, for {@link jumpTo}'s hand-back:
 * roster uuid -> the uuid the escort was INSERTED under
 * (FleetInsertionResult.reinserted). The insertion rewrote the batch's
 * references to one another (a fighter's parent and carrier) to those
 * uuids, so a row handed back after that point must be keyed by its new
 * one or the retry cannot match the pair up again (issue #340).
 */
interface EntryProgress {
    reinserted: ReadonlyMap<string, string>;
}

/**
 * Moves the player to another system. Takes the escorts riding along out
 * of the client's rosters first, and — whatever happens — never drops
 * them on the floor.
 *
 * The batch has to be taken BEFORE the teardown inside, but everything
 * after that point awaits a world build, a worker, and a room join, any
 * of which can reject. A local variable would take the batch with it, so
 * a failed transition hands it back to the roster it came from, where
 * the standing flush picks it up as soon as there is a player ship to put
 * it beside. (The ship itself is the caller's problem: client/transit.ts
 * recovers it.)
 */
export async function jumpTo(runtime: ClientRuntime, plan: TransitPlan,
    wire: WorldWiring, deps: SystemEntryDeps = BROWSER_ENTRY_DEPS):
    Promise<void> {
    // Take the escorts that left this system with the player BEFORE the
    // teardown drops the old system's state. Anything left over belongs
    // to another peer's player, whose own client carries it.
    //
    // A landed roster is taken along too rather than discarded: this path
    // also serves a hypergate/wormhole transit, where the player can dock
    // at the gate holding escorts that already left the simulation. They
    // ride to the destination instead of being lost. (A gate transit's
    // escorts arrive on the LANDED roster too — they are swept at the
    // gate, where no destination system exists to name yet — so this one
    // take covers hyperspace jumps, hypergates and wormholes alike.)
    // NEITHER HALF IS RESTOCKED HERE: see takeEscortsForTransition.
    const { fleet } = runtime;
    const { batch: jumpEscorts, fromLanded } = takeEscortsForTransition(
        fleet.jumping, fleet.landed, plan.uuid);
    // THE RETRY OF THE LOST (ruling #148): escorts that left the previous
    // world without dying — an insertion that never took, a correction, a
    // desync — re-enter with the player through this same batch, fresh
    // uuids and formation stations and all, exactly as a carried escort
    // does. Destroyed ones were never recorded (FleetLedger.lost).
    const lostEscorts = fleet.takeLost(plan.uuid,
        jumpEscorts.map(escort => escort.uuid),
        jumpEscorts.map(escort => escort.entity));
    if (lostEscorts.length > 0) {
        console.info(`Respawning ${lostEscorts.length} escort(s) that were `
            + 'lost without being destroyed.');
        jumpEscorts.push(...lostEscorts);
    }
    // Run as a TRACKED transition of the current session: an exit-to-title
    // in the middle of it invalidates the scope, enterSystem bails at its
    // next check, and the teardown waits for that before it resets the
    // rosters — so the batch handed back below lands before the reset,
    // never after it (issue #30).
    const progress: EntryProgress = { reinserted: new Map() };
    try {
        await runtime.transitions.run(scope => enterSystem(runtime, plan,
            jumpEscorts, scope, wire, deps, progress));
    } catch (e) {
        // Never drop a single escort — but put each one back on the
        // roster it came from, so a landed escort keeps its landed
        // bookkeeping instead of being quietly reclassified as mid-jump.
        //
        // UNLESS THE SESSION IS GONE: then the rosters belong to no one
        // (the teardown resets them, and the save that stands predates
        // the jump), and a batch pushed onto them from here would be
        // dealt into the NEXT session's first system.
        if (!isSessionEnded(e)) {
            // Less what enterSystem already put back itself before it
            // failed (a held batch, a rejected insertion): see `held`.
            // An escort that had ALREADY GONE IN when the entry failed (a
            // late failure: the staging, the catch-up) comes back under
            // the uuid it went in under, which is what its wing's
            // references now name (EntryProgress).
            const back = restoreFailedTransitionBatch(jumpEscorts, fromLanded,
                [...fleet.jumping, ...fleet.landed], progress.reinserted);
            fleet.landed.push(...back.landed);
            fleet.jumping.push(...back.jumping);
        }
        throw e;
    }
}

async function makeDisplayWorld(runtime: ClientRuntime, systemId: string,
    sliceBudget?: FrameBudget): Promise<World> {
    const displayWorld = new World(`${systemId} display`);
    displayWorld.resources.set(SimulationGameDataResource, runtime.gameData);
    displayWorld.resources.set(DisplayAssetDataResource,
        runtime.displayAssetData);
    displayWorld.resources.set(PixiAppResource, runtime.app);
    displayWorld.resources.set(SystemIdResource, systemId);
    displayWorld.resources.set(ControlsSubject, runtime.controlsSubject);
    displayWorld.resources.set(CommunicatorResource, runtime.communicator);
    if (sliceBudget) {
        displayWorld.resources.set(FrameSliceResource, sliceBudget);
    }
    // The display world keeps its own wall-clock time for smooth
    // rendering, scaled by the room's active speed (1x or 2x, R2 #371) so
    // display-only effects, animations and movement extrapolation match the
    // room's pace. (The simulation runs on fixed, 0-based logical time.)
    await displayWorld.addPlugin(TimePlugin);
    displayWorld.resources.set(TimeScaleResource, { scale: 1 });
    try {
        await displayWorld.addPlugin(Display);
    } catch (e) {
        // Teardown must always finish even if the build aborted because the
        // session ended: drop the build's aborting slice budget first.
        displayWorld.resources.delete(FrameSliceResource);
        // The plugins that did build are subscribed to the runtime's
        // controls: take them down with the build (see discardDisplayWorld).
        await displayWorld.removePlugin(Display).catch(removeError =>
            console.warn('Failed to remove a display world whose build '
                + 'failed:', removeError));
        throw e;
    } finally {
        displayWorld.resources.delete(FrameSliceResource);
    }
    return displayWorld;
}

/**
 * Tears down the simulation half of a live system (bridge/worker, room
 * subscriptions, room membership, looping sounds, and sync bookkeeping)
 * without touching its display world yet. Used directly when an uncovered
 * transition (wormhole / mission move) keeps the departing system's last
 * drawn frame on screen until the destination display world is ready to
 * replace it.
 */
async function teardownLiveSimulation(runtime: ClientRuntime,
    live: LiveSystem): Promise<void> {
    // Close the bridge FIRST, so no new pump frame starts a call against
    // the dying worker (the pump reads the bridge off the state, which
    // the caller has already moved on from). A frame already awaiting
    // one is unwedged by close(), which settles every in-flight call with
    // SimulationBridgeClosedError (the pump treats that as "a transition
    // took my bridge").
    await live.bridge.close();
    for (const subscription of live.roomSubscriptions) {
        subscription.unsubscribe();
    }
    runtime.multiRoom.leave(runtime.roomKeys?.keyFor(live.systemId)
        ?? live.systemId);
    // Stop any looping sounds immediately so weapon/death loops do not keep
    // ringing while the departing display world waits to be swapped out.
    live.world.resources.get(LoopingSounds)?.stopAll();
    syncedComponents.clear();
    // The freshness stamps name uuids from the world being torn down.
    movementSyncedSinceStep.clear();
}

/** Drops every entity of a torn-down display world but its singleton:
 * the synced uuids are no longer known by then (teardownLiveSimulation
 * clears the bookkeeping), and nothing reads the world again. */
function clearDisplayEntities(world: World): void {
    for (const uuid of [...world.entities.keys()]) {
        if (uuid !== 'singleton') {
            world.entities.delete(uuid);
        }
    }
}

/**
 * Tears a live system down: detaches and closes the simulation bridge,
 * unsubscribes the room forwarders, removes the display stage, leaves
 * the system room, drops the Display plugin, and clears the synced
 * entities. Shared by a system transition (which then joins the next
 * system) and by leaving the game entirely (exit-to-title). The caller
 * moves the state machine; this only performs the effects. An uncovered
 * transit takes the two halves apart (teardownLiveSimulation now, the
 * display at swapDisplayWorlds).
 *
 * THE PLAYER'S SHIP IS NOT REMOVED HERE. It used to be scheduled as a
 * `removeEntity` input just before `close()`, on the theory that every
 * other peer would see it vanish — but an input is only published by a
 * `step()`, and nothing steps between the two calls (the pump is
 * detached first, by design), so the record never left this client
 * (issue #68). On a jump or a gate pick the simulation has already
 * deleted the ship on every peer anyway; on an exit-to-title the
 * mechanism that actually removes it is the room leave (in
 * teardownLiveSimulation): the server's relay authors a `removePeer`
 * record for a peer that leaves (rollback_relay.ts), which every peer
 * applies deterministically to everything this peer owned.
 */
export async function teardownLiveSystem(runtime: ClientRuntime,
    live: LiveSystem, sliceBudget?: FrameBudget): Promise<void> {
    await teardownLiveSimulation(runtime, live);
    await discardDisplayWorld(runtime.app, live.world, Display, sliceBudget);
    clearDisplayEntities(live.world);
}

/**
 * Takes a departing display world that stays on screen through an
 * uncovered transit out of play, as its teardown would have at once:
 * every in-flight overlay closed (the full map, mission/player info, the
 * hail channel, an offer: display/flight_overlays.ts) so none of them
 * keeps the keyboard focus stack — an open map would otherwise swallow
 * Escape (no exit to the title) and answer keys for a world that is gone
 * — and nothing in it hit-tested any more (status bar buttons, stellars).
 * The map commits no route as it closes, as at its teardown
 * (disposeStarmap): the simulation it would go to is being closed.
 *
 * Exported for the specs.
 */
export function freezeHeldDisplay(world: World): void {
    disposeStarmap(world);
    closeFlightOverlays(world);
    const root = world.resources.get(DisplayRoot);
    if (root) {
        root.eventMode = 'none';
    }
}

/**
 * Replaces a held departing display world on `app.stage` with the ready
 * destination display world in one synchronous step (so no animation frame
 * can draw an empty stage or two worlds at once), hands off the status bar
 * and renderer background colour, and tears down the departing world's
 * Display plugin.
 *
 * `display` is the plugin the departing world was built with; only specs
 * pass it.
 */
export async function swapDisplayWorlds(app: PIXI.Application,
    origin: World, destination: World,
    display: Plugin = Display): Promise<void> {
    holdStatusBarForDeparture(origin);
    const originRoot = origin.resources.get(DisplayRoot);
    if (originRoot?.parent === app.stage) {
        app.stage.removeChild(originRoot);
    }
    applySystemBackground(destination);
    const destinationRoot = destination.resources.get(DisplayRoot);
    if (destinationRoot) {
        destinationRoot.visible = true;
    }
    await discardDisplayWorld(app, origin, display);
    clearDisplayEntities(origin);
}

/**
 * Takes a display world off the screen and out of the game for good: its
 * root off the app stage, and its Display plugin removed — which is what
 * unsubscribes the handlers its plugins hung on the runtime-wide
 * ControlsSubject and dismisses whatever overlay of its was open. For a
 * live system's teardown, and for a world a failed transition built but
 * never published (see enterSystem).
 *
 * `display` is the plugin the world was built with; only specs pass it.
 */
export async function discardDisplayWorld(app: Pick<PIXI.Application, 'stage'>,
    world: World, display: Plugin = Display,
    sliceBudget?: FrameBudget): Promise<void> {
    const root = world.resources.get(DisplayRoot);
    if (root?.parent === app.stage) {
        app.stage.removeChild(root);
    }
    if (sliceBudget) {
        world.resources.set(FrameSliceResource, sliceBudget);
    }
    try {
        await world.removePlugin(display);
    } finally {
        if (sliceBudget) {
            world.resources.delete(FrameSliceResource);
        }
    }
}

/**
 * Where a player arriving through a hypergate or a wormhole comes out, as
 * a following mission escort's arrival (mission_ship_spawn.ts
 * MissionShipArrival with `gate`): the arrival gate's centre (its spöb
 * position; stellars do not move) and the emergence direction
 * GateArrivalSystem will give the player on its first tick there (the
 * destination's CustSndID, else the carried angle, else the player's
 * replicated draw: gateEmergenceAngle). The player entity still holds its
 * ORIGIN station here, which is why the hired escorts are held for the
 * flush; the escort's place is known without the player's.
 *
 * Undefined when the entity carries no GateArrivalComponent, the transit
 * names no arrival gate, or the gate's data cannot be read: the escort
 * then takes its ShipStart roll, as before.
 */
export async function gateEmergenceArrival(
    gameData: Pick<SimulationGameDataInterface, 'data'>, player: Entity,
    arrivalSpob: string | undefined): Promise<MissionShipArrival | undefined> {
    const gateArrival = player.components.get(GateArrivalComponent);
    const spob = gateArrival?.destinationSpob ?? arrivalSpob;
    if (!gateArrival || !spob) {
        return undefined;
    }
    let planet;
    try {
        planet = await gameData.data.Planet.get(spob);
    } catch (e) {
        console.warn(`Arrival gate ${spob} could not be read:`, e);
        return undefined;
    }
    return {
        position: new Position(planet.position[0], planet.position[1]),
        rotation: gateEmergenceAngle(planet.gate?.emergenceAngle
            ?? gateArrival.emergenceAngle, gateArrival.randomDraw),
        velocity: new Vector(0, 0),
        frameWidth: player.components.get(ShipDataComponent)
            ?.spriteFrameWidth ?? 0,
        gate: true,
    };
}

async function enterSystem(runtime: ClientRuntime, plan: TransitPlan,
    jumpEscorts: CarriedEscort[], scope: TransitionScope,
    wire: WorldWiring, deps: SystemEntryDeps, progress: EntryProgress):
    Promise<void> {
    const { state, fleet, gameData, multiRoom, app, communicator } = runtime;
    const { entity, to, uuid } = plan;
    // The session may already have ended while the caller was awaiting
    // something ahead of this (the FinishJumpEvent handler's date advance
    // runs the mission preload on the first jump): nothing below may
    // touch the torn-down session.
    scope.check();
    // The crossing ended any autopilot in the simulation (the carried
    // entity gate drops it, pilot/transition_prep.ts); forget a tap the
    // old world never showed.
    runtime.autopilot?.reset();
    // A GATE arrival is positioned by GateArrivalSystem on the first tick
    // in the destination world, so the entity still holds its ORIGIN
    // station here. Hold the batch and let flushCarriedJumpEscorts put it
    // down once the marker clears (see gateArrivalPending). A hyperspace
    // jump, a multi-jump (ModType 32) included, set its arrival at
    // departure and never holds: a multi-jump is one jump to its last hop.
    const holdBatch = carriedBatchMustHold(entity);
    fleet.resetSlotFloor(); // Fresh world, fresh slot run.
    // "Mission randomizing values are recalculated each time you warp
    // into a system" (EVN Bible, AvailRandom). The spaceport keys its
    // visit rolls by system id, which cannot see a jump out and straight
    // back in with no landing between; this is the system-entry hook
    // that closes that gap (spaceport/mission_offers.ts).
    resetOfferRolls();
    // LEAVE: the system being left (and any docked handle) goes out of
    // the state BEFORE its teardown, so the pump — which reads the live
    // system off the state each frame — never steps a world on its way
    // out or starts a frame against a closing bridge.
    const origin = liveSystem(state.state);
    // When a jump overlay (e.g. JumpStarfield) is active, cooperatively slice
    // main-thread teardown, display build, and initial-frame decode across
    // animation frames so PIXI keeps drawing smoothly throughout the load.
    const covering = jumpFadeCovering(app);
    // Without a transition cover (wormhole, Mxxx/Nxxx mission move), tearing
    // the departing display world down up front leaves the stage empty until
    // the destination finishes loading. Keep the departing display world on
    // screen (frozen, simulation closed) and swap it for the destination
    // atomically once the destination is ready.
    const holdOriginDisplay = origin !== undefined && !covering;
    const teardownBudget = covering ? new FrameBudget() : undefined;
    const buildBudget = covering
        ? new FrameBudget(undefined, { onResume: () => scope.check() })
        : undefined;
    // The clock the carried entities' timers are on: the departed world's
    // sim time, read off its display mirror before the teardown below
    // (THE CARRIED CLOCK, pilot/transition_prep.ts). None when there is
    // no world being left (the startup entry, a recovery after the
    // origin was torn down): the gate stamps an unknown clock then, and
    // an entity stamped on an earlier attempt keeps that stamp.
    const leftAt = origin?.world.resources.get(SimulationTimeResource)?.time;
    state.apply(s => beginTransit(s, plan));
    let heldOrigin: LiveSystem | undefined;
    if (origin) {
        if (holdOriginDisplay) {
            heldOrigin = origin;
            scope.onFailure(async () => {
                const held = heldOrigin;
                heldOrigin = undefined;
                if (held) {
                    await discardDisplayWorld(app, held.world, deps.display);
                    clearDisplayEntities(held.world);
                }
            });
            freezeHeldDisplay(origin.world);
            await teardownLiveSimulation(runtime, origin);
        } else {
            await teardownLiveSystem(runtime, origin, teardownBudget);
        }
    }
    scope.check();
    // Name the destination and join its room, with the undo registered on
    // the scope: a rejection anywhere below, before a world is published,
    // leaves the room again and clears the claim, so the state never
    // names a system with no world behind it (client/active_system_claim.ts).
    // Which room this entry joins: the system's own, or, when that room
    // runs other game files than this player's, the room of everybody
    // with this player's files (client/room_keys.ts, docs/byo_data.md).
    const roomKeys = runtime.roomKeys;
    if (roomKeys) {
        await scope.race(roomKeys.resolve(to));
    }
    const rooms = roomKeys ? {
        join: (systemId: string) => multiRoom.join(roomKeys.keyFor(systemId)),
        leave: (systemId: string) => multiRoom.leave(roomKeys.keyFor(systemId)),
    } : multiRoom;
    const room = claimActiveSystem(scope, to, rooms, {
        get: () => {
            const s = state.state;
            return s.kind === 'transit' ? s.claim?.systemId : undefined;
        },
        set: id => {
            if (id === undefined) {
                state.apply(releaseClaim);
            } else {
                state.apply(s => claimSystem(s, { systemId: id }));
            }
        },
        published: () => state.state.kind !== 'transit',
    });
    // The long waits below go through scope.race so an exit-to-title
    // settles them at once instead of waiting out a world build or a
    // room join it is about to throw away.
    // The simulation serializer's codecs depend only on `gameData`, not on
    // the destination system, so building and caching it once avoids
    // constructing a throwaway simulation world on the main thread every jump.
    const serializer = await scope.race(deps.makeSerializer(gameData));
    // Test/driving lever (see visual_compare/driver.mjs): the simulation
    // serializer's componentsByName registry is the only in-page handle
    // on the synced-component singletons (e.g. the Boarding component),
    // which the headless harness needs to inject dialog state the way
    // novaHailDialog drives the comm dialog. Not used by gameplay.
    window.novaSimSerializer = serializer;

    // A loaded save's escorts decode HERE, at the first moment in a
    // session that a serializer exists. They are pushed into this
    // transition's carried batch, which the insertion below already
    // handles — fresh uuids, intra-batch carrier remapping, formation
    // stations, commands reset to 'formation'. Pushing (rather than
    // reassigning) also means jumpTo's failure path hands them back to
    // the jump roster with the rest, so a failed startup transition
    // cannot drop them.
    const restoredSave = fleet.restoredSave;
    if (restoredSave) {
        fleet.restoredSave = undefined; // One-shot: the startup transit.
        const priorPlayer = restoredSave.playerUuid;
        // The pilot's own uuid is what makes the phantom-bay-fighter
        // cleanup possible at all (every reference inside a saved escort
        // is in the pre-save namespace); without one the array is
        // restored verbatim, exactly as it always was.
        const restored = restoreSavedEscorts(restoredSave.escorts, serializer,
            priorPlayer !== undefined
                ? { player: priorPlayer, armament: restoredSave.armament }
                : undefined);
        // `priorPlayer` rides each entry so a fighter the player had
        // launched from its own bays comes back pointing at the LIVE
        // player rather than the pre-save uuid. Absent in a save written
        // before the field existed, in which case nothing is remapped.
        // An OWNED escort saved before ammo snapshots existed gets one
        // now, from what it was saved with, so it never rearms to capacity
        // (escort_restock.ts's takeMissingAmmoStock). A failed outfit lookup
        // writes nothing and leaves it to the first restock's backstop.
        for (const { uuid: savedUuid, entity: escort } of restored) {
            try {
                await scope.race(takeMissingAmmoStock(escort, {
                    getOutfit: id => gameData.data.Outfit.get(id),
                }));
            } catch (e) {
                scope.check();
                console.warn(`Saved escort ${savedUuid}: no ammo snapshot `
                    + 'taken at load:', e);
            }
        }
        jumpEscorts.push(...restored.map(escort => ({
            ...escort, player: uuid, priorPlayer,
        })));
        if (restored.length > 0) {
            console.info(`Restored ${restored.length} escort(s) from the `
                + `saved game.`);
        }
    }

    // THE CARRIED-ENTITY PREPARATION FOR A FRESH WORLD, player and escorts
    // alike: aggression tables, the player's reticles, every escort's
    // out-of-batch references. Run HERE rather than back in jumpTo
    // because the batch is only final now: a restored save's escorts were
    // pushed onto it just above. See prepareCarriedEntitiesForFreshWorld.
    prepareCarriedEntitiesForFreshWorld(entity, uuid, jumpEscorts, leftAt);

    // On the Rust engine the worker of the last system plays this one too
    // (kept_worker.ts). If this entry fails, whatever for, it goes: the next
    // try begins with a new one.
    const engine = runtime.engine?.forEntry();
    const kept = engine && runtime.engine?.worker;
    const { worker, host, client: bridge } = kept
        ? await scope.race(kept.open(serializer))
        : deps.makeSimulation(serializer);
    if (kept) {
        scope.onFailure(() => kept.end(worker));
    }

    // From here on there is a Worker to account for. It is published (as
    // part of the LiveSystem) only at the very end, so a rejection
    // anywhere in between — the room join, the snapshot, the display
    // world, an insertion, or the session ending — used to leave it
    // alive for the page lifetime, still joined to the room under this
    // peer's uuid (issue #67). Closing the bridge terminates it; the
    // scope runs this if (and only if) the transition rejects.
    let roomSubscriptions: Subscription[] = [];
    scope.onFailure(async () => {
        for (const subscription of roomSubscriptions) {
            subscription.unsubscribe();
        }
        roomSubscriptions = [];
        await bridge.close();
    });

    // Forward room traffic to the worker BEFORE init: init awaits
    // joinRoom, whose catch-up reply arrives on this channel. With the
    // subscription after init, every join's reply was dropped and the
    // world silently started at tick 0 in a room with real history (the
    // first desync's resync then papered over it). The worker buffers
    // anything that arrives before its communicator exists. The
    // forwarding includes this peer's IDENTITY: a reconnect assigns a new
    // uuid mid-game, and the worker must follow it (#354).
    roomSubscriptions = forwardRoomToWorker(room, host);

    // Direct connections to the room's other players (#420), for those who
    // turned them on: nothing WebRTC exists otherwise. Torn down with the
    // room's forwarding, and at once when the setting goes off.
    const direct = new DirectConnections(room, {
        enabled: () => enhancementEnabled('enhDirectInputs')
            && typeof RTCPeerConnection !== 'undefined',
    });
    setLiveDirectConnections(direct);
    roomSubscriptions.push(
        direct.received.subscribe(({ source, bytes }) => {
            void host.receiveDirect(source, bytes);
        }),
        direct.openCount.subscribe(open => {
            void host.setDirectOpen(open > 0);
        }),
        new Subscription(onEnhancementsChanged(() => direct.sync())),
        new Subscription(() => {
            direct.close();
            if (liveDirectConnections() === direct) {
                setLiveDirectConnections(undefined);
            }
        }),
    );

    // The worker's cache is fresh: hand it the destination's genesis data
    // from the main thread's caches, when the one-jump-ahead warm-up has
    // the destination's list (#370). Prefer the pre-encoded UTF-8 JSON bytes
    // transferred zero-copy over structured-cloning the full object graph on
    // the main thread. Only when the values are cached changes, never what
    // they are.
    const encodedSeed = await runtime.nextHopPrefetch?.encodedSeedFor(to)
        .catch(() => undefined);
    const gameDataSeed = encodedSeed
        ? undefined
        : await runtime.nextHopPrefetch?.seedFor(to).catch(() => undefined);
    scope.check();
    const dataDeclaration = await scope.race(
        (gameData.getDataDeclaration?.() ?? Promise.resolve(undefined))
            .catch(() => undefined));
    const initPromise = host.init(
        {
            systemId: to,
            roomState: workerRoomState(room),
            initialSpeedVote: {
                wantFast: runtime.capsLock.active,
                inSpace: true,
            },
            ...(DEBUG_FLAGS.projectileEntities
                ? { packProjectiles: false } : {}),
            ...(runtime.sendLeadMs !== undefined
                ? { initialLeadMs: runtime.sendLeadMs } : {}),
            ...(encodedSeed
                ? {
                    gameDataSeedBytes: Comlink.transfer(
                        encodedSeed, [encodedSeed]),
                }
                : { gameDataSeed }),
            ...(dataDeclaration ? { dataDeclaration } : {}),
            ...(engine ? { engine } : {}),
        },
        Comlink.proxy(async (message, destination) => {
            if (kept && bridge.isClosed) {
                // Of the last tick before the worker heard that the system
                // was left: this may be the next one's room by now.
                return;
            }
            room.sendMessage(message, destination);
        }),
        Comlink.proxy(async (bytes: Uint8Array) => {
            if (kept && bridge.isClosed) {
                return;
            }
            direct.send(bytes);
        }),
        ...(engine ? [Comlink.proxy(
            async (difference: CoreDifference) => {
                runtime.engine?.difference(difference);
            })] as const : []),
    );
    const workerReadyPromise = (async () => {
        const { joinRefusal, engineRefusal } = (await initPromise) ?? {};
        const left = engine && runtime.engine?.entered(
            engineRefusal, joinRefusal !== undefined);
        if (joinRefusal !== undefined) {
            // The relay would not have this peer (bring-your-own data
            // that differs from the room's, a race the room check above
            // could not see): the worker plays on alone.
            showDataNotice([...describeJoinRefusal(joinRefusal),
                ...(left !== undefined ? [left] : [])]);
        }
        return await bridge.snapshot();
    })();
    workerReadyPromise.catch(() => { });

    // Build the display world in parallel with worker init/join/snapshot,
    // time-sliced across frames when a jump overlay is animating.
    // A WORLD THAT NEVER GOES LIVE IS DISCARDED WITH ITS TRANSITION. From
    // here until `arrive` below it may be on the app stage and its plugins
    // are subscribed to the runtime's ControlsSubject, which outlives
    // every world and every session — but only a PUBLISHED world is
    // ever torn down (teardownLiveSystem). Register the cleanup before
    // awaiting so a worker failure, server-peer timeout, insertion rejection,
    // or exit-to-title always discards the built world.
    buildBudget?.reset();
    let builtDisplayWorld: World | undefined;
    const displayWorldPromise = deps.makeDisplayWorld(runtime, to, buildBudget)
        .then(world => {
            builtDisplayWorld = world;
            return world;
        });
    displayWorldPromise.catch(() => { });
    scope.onFailure(async () => {
        const world = builtDisplayWorld
            ?? await displayWorldPromise.catch(() => undefined);
        if (world) {
            await discardDisplayWorld(app, world, deps.display);
        }
    });

    const [initialFrame, displayWorld] = await scope.race(
        Promise.all([workerReadyPromise, displayWorldPromise]));
    scope.check();
    if (plan.gateKind !== undefined) {
        // The arrival line's lead: "Exiting hypergate in the ..." /
        // "Passing through a wormhole into the ..." (reference "Gate map,
        // wave 27"). Set before the world's first step composes the line.
        setArrivalRoute(displayWorld, plan.gateKind);
    }
    if (plan.kind === 'hyper') {
        // The destination's message buoy answers a jump.
        setArrivalJumped(displayWorld);
    }
    // "(Two fighters abandoned)": the fighters that could not make the jump
    // and were still out when the player left (FightersAbandonedEvent).
    setArrivalAbandoned(displayWorld, fleet.takeAbandonedFighters());
    window.simulationWorker = worker;
    if (!heldOrigin) {
        window.displayWorld = displayWorld;
    }

    const root = displayWorld.resources.get(DisplayRoot);
    if (!root) {
        throw new Error('World did not have Pixi Stage');
    }
    // Under a jump's starfield/white-out, the departing status bar's
    // stand-in, or a held departing display world: keep the destination root
    // hidden until arrival so PIXI never draws an unstepped destination over
    // or alongside the departing view; reveal it right before `arrive`.
    addBelowJumpFade(app, root);
    root.visible = !jumpFadeCovering(app) && !heldOrigin;
    // Hand the fresh world the current scales and viewport sizes: the UI
    // layer's transform, the DisplayScale resource the camera reads, and
    // one ResizeEvent so ScreenSize / WorldScreenSize are right from the
    // first frame rather than the window-sized values ScreenSizePlugin
    // seeds them with.
    runtime.applyDisplayScale(displayWorld);
    wire(displayWorld, bridge, to);
    const showWorld = async () => {
        // The last thing that can fail is behind us: the session is checked
        // one final time so a world is never published over a title screen.
        scope.check();
        if (heldOrigin) {
            const toDiscard = heldOrigin;
            heldOrigin = undefined;
            window.displayWorld = displayWorld;
            await swapDisplayWorlds(app, toDiscard.world, displayWorld,
                deps.display);
            scope.check();
        } else {
            root.visible = true;
        }
    };
    const makeLive = (entryFrames: SimulationFrame[]): LiveSystem => ({
        systemId: to, world: displayWorld, bridge, serializer, worker,
        roomSubscriptions, entryFrames,
    });
    if (initialFrame.resyncFailed) {
        // The server never answered the room join, whatever the tries
        // (SimulationBridgeHost.joinRoom): the worker's world is not the
        // room's and is frozen. Said as any lost sync is (#333): the dialog
        // over the empty system, and a reload from the last save, which this
        // entry has not touched. (Not a failed transition: the way back is
        // another join of the same server.)
        const live = makeLive([]);
        await showWorld();
        state.apply(s => arrive(s, live));
        onResyncFailed(runtime, live);
        return;
    }
    // Warm the destination display world's lazy topological sort, ResizeEvent
    // handlers (StatusBarResize, StarfieldResize, CentreUiSystem), and query
    // cache entries on an empty entity map while the hyperspace starfield is
    // still animating, so the first live frame (lastStarfield->white) does not
    // pay all of them at once. No player entity exists yet, so JumpFadeSystem
    // and arrival messages do not run, and extrapolation is kept disabled.
    if (buildBudget && !root.visible) {
        await buildBudget.yieldIfOver();
        const movementLimit = displayWorld.resources.get(MovementTimeLimitResource);
        if (movementLimit) {
            movementLimit.enabled = false;
        }
        displayWorld.step();
        await buildBudget.yieldIfOver();
    }

    // Wait until the current peer set includes the server, without racing
    // between an immediate state check and a later join event
    // subscription. BOUNDED (issue #72): a socket drop mid-transition
    // used to leave this waiting forever, white screen up, escort batch
    // held in a local. The rxjs timeout drops the subscription and
    // rejects, which lands on the recovery paths like any other failed
    // transition; the session ending settles it sooner still.
    await scope.race(firstValueFrom(
        combineLatest([room.peers.current, room.servers]).pipe(
            filter(([peers, servers]) =>
                [...servers].some(server => peers.has(server))),
            timeout({ first: SERVER_PEER_TIMEOUT_MS }))));
    // Escorts that followed the player through hyperspace are inserted
    // at formation stations around the arrival point, coasting in at the
    // player's arrival velocity. Instant carry with no warp-in animation
    // of their own (documented v1 seam). Their commands are reset to
    // formation by prepareCarriedEscorts, which also keeps any
    // carrier-and-wing relationships inside the batch intact.
    //
    // UNLESS the batch must be HELD: another hop is coming, or the player
    // has not been placed at its arrival gate yet. Then it waits rather
    // than being put down here. The next jumpTo takes it straight back
    // out of the roster (same player uuid), and flushCarriedJumpEscorts
    // puts it down once the chain ends / the gate exit is known.
    const arrivingEscorts = holdBatch ? [] : jumpEscorts;
    // The bar's hires of a spaceport the player was MOVED out of (a landed
    // `Mxxx` / `Nxxx`, transit.ts followSpaceportSystemMove): the lift-off
    // that would have spawned them never ran, so they come in here, after
    // the carried escorts, exactly as the launch inserts them. Popped
    // before the player is encoded (display-side bookkeeping), and put
    // back if the player's own insertion rejects (fleet_insertion.ts's
    // failure policy). Every other transit finds none: a launch pops them.
    const hires = takePendingHires(entity);
    // Mission ships whose spawn system this is (or that follow the
    // player) jump in with the player. Prepared before the player entity
    // is encoded into its insertion record. Unconditional on purpose:
    // every transit carries the LOCAL PLAYER'S ship, and an entity with
    // no MissionsComponent builds nothing anyway.
    //
    // A hyperspace arrival (not a held gate batch, whose entity still
    // holds its ORIGIN station) brings a FOLLOWING mission escort in on
    // its formation station beside the player, as the carried escorts
    // above, rather than at its ShipStart roll (MissionShipArrival).
    //
    // A gate / wormhole arrival (the held batch) brings it out of the
    // arrival gate with the player instead (gateEmergenceArrival).
    //
    // A ShipStart 1 batch jumps in from the side a HYPERSPACE arrival came
    // from (`hyperspace`: the arrival heading points away from it), and
    // every entry but the session start is a new visit that jumps an
    // already-arrived batch in again (reference wave 54, #413).
    const movement = entity.components.get(MovementStateComponent);
    const arrival = holdBatch
        ? await gateEmergenceArrival(gameData, entity, plan.arrivalSpob)
        : movement ? {
            position: Position.fromVectorLike(movement.position),
            rotation: Angle.fromAngleLike(movement.rotation),
            velocity: Vector.fromVectorLike(movement.velocity),
            frameWidth: entity.components.get(ShipDataComponent)
                ?.spriteFrameWidth ?? 0,
            ...(plan.kind === 'hyper' ? { hyperspace: true as const } : {}),
        } : undefined;
    scope.check();
    const missionShips = await prepareMissionShips(gameData, entity, uuid,
        to, arrivingEscorts.length + hires.length, undefined, arrival,
        plan.kind !== 'startup');
    // The auto-aborted missions' queued ships were just taken off the
    // hull to be spawned once. If this entry fails, now or after the
    // fleet is in (issue #340), the ships go with the world and the
    // queue is put back for the retry.
    scope.onFailure(() => restoreAutoAbortShips(entity));
    scope.check();
    // A gate/wormhole arrival reconciles the pinned route with where the
    // player actually is (a hyperspace arrival's route is already right —
    // beginJump shifted it at jump start; see reconcileRouteOnArrival).
    // The entity carries a GateArrivalComponent exactly when it came by
    // gate. Mutating the held entity BEFORE it is encoded into its
    // insertion record keeps this on the owner-driven input path.
    reconcileRouteOnArrival(entity, to,
        entity.components.has(GateArrivalComponent) ? 'gate' : 'jump');
    // A map granted on the way (a jump's days: the Vell-os and ARPIA
    // "topographic" crons) explores the area around the system entered,
    // and comes off the ship before it is encoded (spaceport/map_outfit.ts).
    try {
        await settleCarriedMapOutfits(entity, to, gameData);
    } catch (e) {
        console.warn('Failed to apply map outfits:', e);
    }
    scope.check();
    // THE ONE INSERTION SEQUENCE (client/fleet_insertion.ts): player,
    // carried escorts, mission ships. A fresh world has a fresh slot run
    // (the floor was reset above), so stations start at 0.
    fleet.noteSlotsUsed(uuid, arrivingEscorts.length + hires.length);
    let inserted: Awaited<ReturnType<typeof insertPlayerAndFleet>>;
    try {
        inserted = await insertPlayerAndFleet({
            bridge, playerUuid: uuid, player: entity,
            escorts: arrivingEscorts, hires, missionShips,
            ownerUuid: communicator.uuid ?? undefined, baseSlot: 0,
            mintUuid: v4, getShip: id => gameData.data.Ship.get(id),
        });
    } catch (e) {
        restorePendingHires(entity, hires);
        throw e;
    }
    // THE FLEET IS IN, BUT THE ENTRY CAN STILL FAIL (the staging and the
    // catch-up below fetch and step): from here a failure closes the
    // world the fleet just went into, so what went in has to come back
    // out with it (issue #340). The carried escorts are jumpTo's to hand
    // back, under the uuids they went in under (`progress`); the hires
    // that went in are pending again on the player's hull, for the retry
    // to put in as this entry did. (One whose own insertion rejected is
    // already on the jump roster as a built escort, below, and is not put
    // back. A hull that could not be loaded rejected the insertion before
    // anything went in: the catch above put every hire back.)
    progress.reinserted = inserted.reinserted;
    scope.onFailure(() => restorePendingHires(entity, inserted.hiresInserted));
    window.myShip = entity;
    if (holdBatch) {
        // Held for the gate arrival: they come out of the arrival gate
        // when the flush puts them down (GateEmergence, wave 59).
        fleet.jumping.push(...jumpEscorts.map(escort =>
            ({ ...escort, emergeAtGate: plan.arrivalSpob })));
    }
    // An escort whose own insertion rejected is not dropped: the standing
    // flush puts it down on a later frame (issue #31).
    fleet.jumping.push(...inserted.failed);
    // THE REFUND OF THE LOST FIGHTERS (issue #258): a bay fighter that
    // left the previous world without dying or docking is a round owed
    // to its carrier's bay, credited now that the fleet is back in a
    // world — the player's own bays at once (the player just went in),
    // a hired carrier's when the carrier did (this batch, or the flush
    // that puts a held or failed one down). AFTER the roster pushes
    // above, so a carrier not yet back is seen as carried and waited
    // for rather than dropped. No fighter is respawned.
    await refundLostFighters({
        fleet, gameData,
        ownerUuid: () => communicator.uuid ?? undefined,
    }, bridge, displayWorld, uuid, inserted.reinserted);
    // The new bridge starts from a fresh delta stream, so drop any
    // bookkeeping from the previous system's sync.
    syncedComponents.clear();
    warnedUnsyncableEntities.clear();
    // The frame's game-data references (ShipData & co.) resolve in the
    // display's own caches: stage them before applying.
    await scope.race(stageSimulationFrameGameData(gameData, initialFrame));
    if (buildBudget) {
        buildBudget.reset();
        await applySimulationFrameSliced(
            initialFrame, serializer, displayWorld, buildBudget);
        scope.check();
    } else {
        applySimulationFrame(initialFrame, serializer, displayWorld);
    }
    const speedHolder = displayWorld.resources.get(RoomSpeedResource);
    if (speedHolder) {
        speedHolder.status = initialFrame.roomSpeed;
    }
    applyDisplaySpeed(displayWorld,
        initialFrame.roomSpeed?.speed ?? initialFrame.pacing?.speed ?? 1);
    // Pre-build initial entity graphics (planets, asteroids, NPCs) on a hidden
    // warm-up step during the starfield phase rather than on the white frame.
    // No player entity is in displayWorld yet, so JumpFadeSystem stays idle.
    if (buildBudget && !root.visible) {
        await buildBudget.yieldIfOver();
        const movementLimit = displayWorld.resources.get(MovementTimeLimitResource);
        if (movementLimit) {
            movementLimit.enabled = false;
        }
        displayWorld.step();
        await buildBudget.yieldNow();
    }
    const entryFrames = await scope.race(
        catchUpToRoomClock(bridge, gameData));
    await showWorld();
    if (plan.arrivalSpob !== undefined) {
        // Announce the incoming gate arrival right before the world goes live:
        // queued and processed on the first live step (its planets are
        // inserted), opening the destination gate ahead of the ship's
        // appearance.
        displayWorld.emit(GateArrivalAnticipationEvent,
            { spob: plan.arrivalSpob });
    }
    state.apply(s => arrive(s, makeLive(entryFrames)));
}

/**
 * At most this many catch-up rounds on entry: each steps to the room's
 * clock and takes (and stages) the frame it produced, and staging costs
 * real time — the next round steps what that cost. One round is the
 * norm; staging a frame whose assets are already warm is quick.
 */
const ENTRY_CATCH_UP_ROUNDS = 3;
/** A round that stepped no more than this many ticks ends the loop. */
const ENTRY_CATCH_UP_SETTLED_TICKS = 2;

/**
 * THE ENTRY CATCH-UP. By now the destination world has sat unstepped
 * since its room join finished — through the display world's build, the
 * server-peer wait, the insertions and the staging — while the room's
 * clock ran on: over a real link, a second or more. Left to the frame
 * pump, that gap was a 60-tick snap plus the ±5% slew, and every input
 * in the meantime landed the gap's worth of ticks late (inputs are
 * stamped at the room's clock, never behind it): control lag that took
 * up to ~10 seconds to fade. Instead, the simulation steps straight to
 * the clock HERE, while the transition screen still hides the world,
 * and the frames that produced are handed to the pump (LiveSystem
 * .entryFrames), which applies them — events and all — before it draws
 * the first in-space frame. The insertions scheduled above are stamped
 * at the room's clock as the catch-up steps through them, so the player
 * is in the world in that first frame.
 *
 * The ticks are ordinary live ticks (the pump's snap would have stepped
 * the very same ones), so the timeline is unchanged; only when they run
 * moves. Offline (no room clock) nothing is stepped and no frame taken.
 */
async function catchUpToRoomClock(bridge: AsyncSimulationBridgeClient,
    gameData: ClientRuntime['gameData']): Promise<SimulationFrame[]> {
    const frames: SimulationFrame[] = [];
    for (let round = 0; round < ENTRY_CATCH_UP_ROUNDS; round++) {
        const stepped = await bridge.catchUpToRoomClock();
        if (stepped === 0) {
            break;
        }
        const frame = await bridge.snapshot();
        await stageSimulationFrameGameData(gameData, frame);
        frames.push(frame);
        if (stepped <= ENTRY_CATCH_UP_SETTLED_TICKS) {
            break;
        }
    }
    return frames;
}

/** Whether `state` has `systemId` up as its live system (recovery asks). */
export function isSystemLive(state: ClientState, systemId: string | undefined):
    boolean {
    return systemId !== undefined && liveSystem(state)?.systemId === systemId;
}
