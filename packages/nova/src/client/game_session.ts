/**
 * ============================================================================
 * A game session: from Enter Ship to the title screen coming back
 * ============================================================================
 *
 * {@link startGame} opens a session generation, builds the player
 * (client/player_start.ts), enters the first system
 * (client/system_entry.ts), and installs everything a session needs on
 * the page-lifetime surfaces: the keyboard and touch controls, tap
 * targeting, the frame pump (client/frame_pump.ts), the stats overlay,
 * the console levers. It returns the teardown that reverses all of it,
 * so the player can be dropped back on the title screen and re-enter
 * cleanly (enter -> esc -> enter -> esc ...).
 *
 * The display-world event wiring lives here too ({@link wireWorld}):
 * each system entry builds a fresh display world, and this is where its
 * landing / departure / jump / gate / escort-carry events are routed to
 * the docking, transit and save modules, and its dialogs' actions to the
 * bridge.
 */
import { Entity } from 'nova_ecs/entity';
import { World } from 'nova_ecs/world';
import Stats from 'stats.js';
import { v4 } from 'uuid';
import { AutopilotClient } from '../autopilot.js';
import { ControlSinks } from '../touch_controls.js';
import type { AsyncSimulationBridgeClient } from '../communication/async_simulation_bridge_client.js';
import { warnedUnsyncableEntities } from '../communication/apply_simulation_frame.js';
import { CaptureShipEvent, PlunderActionEvent } from '../display/boarding_plugin.js';
import { StellarSetStringEvent } from '../display/stellar_set_string_plugin.js';
import { MissionSetStringEvent } from '../display/mission_set_string_plugin.js';
import { LeaveGateMapEvent } from '../display/gate_map_plugin.js';
import {
    EscortActionEvent, HailRequestEvent,
} from '../display/hail_dialog_plugin.js';
import { jumpFadeCovering, resetJumpFade } from '../display/jump_fade_plugin.js';
import { AbortMissionEvent } from '../display/mission_info_plugin.js';
import { JettisonCargoRequestEvent } from '../display/player_info_plugin.js';
import {
    AcceptShipMissionEvent, RefuseShipMissionEvent,
} from '../display/ship_mission_offer_plugin.js';
import { LeaveSpaceportEvent } from '../display/spaceport_plugin.js';
import {
    NebulaExploredEvent, SetJumpRouteEvent,
} from '../display/starmap_plugin.js';
import { EscortPanelResource } from '../display/escort_panel_plugin.js';
import {
    AddEnemiesEvent, AddEnemyEvent, DebugActionEvent,
} from '../display/status_bar.js';
import { isTextEntryActive } from '../input_focus.js';
import { installModifierTracking } from '../modifier_keys.js';
import {
    ControlEvent, displayNameOf, EcsControlEvent, Controls,
    SimulationGameDataResource,
} from '../nova_plugin/core/index.js';
import { GateTransitEvent, FinishJumpEvent, LandEvent } from '../nova_plugin/travel/index.js';
import type { AcceptedMission, MissionSetString } from '../nova_plugin/missions/index.js';
import {
    applyAbortMission, applyAcceptMission, applyMissionSetString,
    applyNebulaExplored, applyRefuseMission, MissionSystemMoveEvent,
} from '../nova_plugin/missions/index.js';
import { applyStellarSetString } from '../nova_plugin/encounters/index.js';
import { MultiRoomResource, NovaPlugin } from '../nova_plugin/nova_plugin.js';
import {
    EscortJumpEvent, EscortLandedEvent, FighterDockedEvent,
    FightersAbandonedEvent,
} from '../nova_plugin/escorts/index.js';
import { DeathEvent } from '../nova_plugin/ship/index.js';
import { PlayerShipSelector, AnalogControlState } from '../nova_plugin/player/index.js';
import { resetMostRecentlyActivatedRank } from '../nova_plugin/ncb/index.js';
import type { CarriedEscort } from '../spaceport/landed_escorts.js';
import { MenuControls } from '../spaceport/menu_controls.js';
import { MissionUniverse } from '../spaceport/mission_universe.js';
import { warmChangeShipTargets } from '../spaceport/change_ship_targets.js';
import { clearShipDoneTextShown } from '../spaceport/ship_done_shown.js';
import { installCtrlClickGuard, installTapTargeting } from '../tap_targeting.js';
import { StatusBarResource } from '../display/status_bar_resource.js';
import { tapShip, TouchGestureDeps, touchGestureHandlers } from './touch_gestures.js';
import {
    installTouchControls, primaryPointerIsCoarse, TouchControlsPresence,
    touchControlsMode,
} from '../touch_controls.js';
import {
    beginTeardown, dockedShip, enterFailed, enterGame, isDockedForExit,
    isInGame, liveSystem, tornDown,
} from './client_state.js';
import { ControlRouter } from './control_routing.js';
import { KeyActions } from './key_actions.js';
import { onFocusLoss, releaseHeldInputs } from './focus_loss.js';
import { onLand, onLeaveSpaceport, takePendingDeparture } from './docking.js';
import {
    cancelPlayerKill, seenDestroyed, watchPlayerDeath,
} from './player_death.js';
import {
    localPlayerShipUuid, spawnHiredEscorts,
} from './fleet_ledger.js';
import { FpsMeterToggle } from './fps_meter.js';
import { FramePump } from './frame_pump.js';
import { LostTransferWatch } from './lost_transfer.js';
import { PerfTelemetry } from './perf_telemetry.js';
import { BUILD_VERSION } from '../common/generated_build_version.js';
import { PrefetchBudget } from './background_prefetch.js';
import { LandedUiPrefetch } from './landed_ui_prefetch.js';
import { fetchSystemResources, NextHopPrefetch } from './next_hop_prefetch.js';
import { followIdentity } from './identity.js';
import { getActiveSaveKey } from '../nova_plugin/pilot/index.js';
import { getActivePilot } from '../title/pilot_registry.js';
import { preparePlayerStart, PlayerStartOptions } from './player_start.js';
import { ClientRuntime, sendToBridge } from './runtime.js';
import { enhancementEnabled, onEnhancementsChanged } from '../enhancements.js';
import { ServerWaitHost, waitForServer } from './server_wait.js';
import { jumpTo, teardownLiveSystem, WorldWiring } from './system_entry.js';
import {
    followGateTransit, followHyperspaceJump, followMissionSystemMove,
    followSpaceportSystemMove, leaveGateMap,
} from './transit.js';

/** What the session needs from the page beyond the runtime. */
export interface SessionHost {
    /** The live control map (the active pilot's bindings). */
    controls(): Controls | undefined;
    /**
     * The client-local scale hotkeys: returns true when the event was
     * one (it never reaches the simulation). See browser.ts.
     */
    applyScaleControl(event: ControlEvent): boolean;
    /** The global display scale, for the tap hit test. */
    globalScale(): number;
    /** What an entry shows while the server has not answered yet. */
    readonly serverWait: ServerWaitHost;
}

// Tap/click targeting and the touch controls live on the persistent
// canvas/body and read live state through the runtime, so they are
// installed exactly once (not per session).
let tapTargetingInstalled = false;
let touchPresence: TouchControlsPresence | undefined;
/** The current session's sinks, which the page-lifetime touch controls drive. */
let touchSinks: ControlSinks | undefined;
let turretAimSyncInstalled = false;

/**
 * Whether a carry event belongs to the LOCAL player, so other peers'
 * escorts are never added to this client's rosters (it would never
 * respawn them, and in a busy room the arrays would grow all session).
 * While the local player is out of the world — landed or mid-jump, which
 * is exactly when its own escorts are handed over — there is no local
 * ship to compare against, so an unattributable event is accepted and
 * pruned at consume time.
 */
function isLocalCarriedEscort(runtime: ClientRuntime, world: World,
    player: string): boolean {
    if (dockedShip(runtime.state.state)?.uuid === player) {
        return true;
    }
    const local = localPlayerShipUuid(world);
    return local === undefined || local === player;
}

/**
 * Routes a fresh display world's events to the client. Every handler
 * that leaves the system captures the system as it stands NOW (for the
 * recovery paths) rather than reading the state later.
 */
function wireWorld(runtime: ClientRuntime, pump: FramePump,
    lostTransfers: LostTransferWatch): WorldWiring {
    const wire: WorldWiring = (world: World,
        bridge: AsyncSimulationBridgeClient) => {
        const { gameData, fleet } = runtime;
        // A record whose set string moves the player to another system
        // (Mxxx / Nxxx) is remembered until the move's event comes: should
        // the event be lost, the watch follows the move from the record
        // (client/lost_transfer.ts, #342).
        const noteSent = (record: unknown,
            replay?: (scratch: World, peerId: string | undefined) => void) =>
            lostTransfers.noteRecordSent(world, record, performance.now(),
                replay);
        /** The frame's event accounts for its targets leaving the world. */
        const explain = (entities: readonly (string | { uuid: string })[]
            | undefined) => {
            for (const target of entities ?? []) {
                lostTransfers.explain(typeof target === 'string'
                    ? target : target.uuid);
            }
        };
        world.events.get(LeaveSpaceportEvent).subscribe(({ data }) => {
            // A landed `Mxxx` / `Nxxx` (spaceport/landed_departure.ts)
            // sends the departure to another system instead of back into
            // this one; a `Qxxx`'s message rides either way.
            const departure = takePendingDeparture(data);
            const docked = runtime.state.state;
            if (departure?.move && docked.kind === 'landed') {
                const planetName = displayNameOf(gameData.data.Planet
                    .getCached(docked.ship.planetId)?.name);
                followSpaceportSystemMove(runtime,
                    { entity: data, uuid: docked.ship.uuid }, {
                        ...departure.move,
                        statusMessages: departure.statusMessages,
                        checkpointLabel:
                            `Departed ${planetName || 'the spaceport'}`,
                    }, wire);
                return;
            }
            onLeaveSpaceport(runtime, data, departure?.statusMessages);
        });
        world.events.get(AddEnemyEvent).subscribe(({ data }) => {
            const { shipId } = data;
            sendToBridge(gameData.data.Ship.get(shipId)
                .then(() => bridge.spawnNpc(shipId)), 'Add enemy');
        });
        // "Add 25 Enemies": warm the display's cache for each hull (as
        // above), then ONE bridge call for the whole batch.
        world.events.get(AddEnemiesEvent).subscribe(({ data }) => {
            const { shipIds } = data;
            sendToBridge(Promise.all([...new Set(shipIds)].map(
                shipId => gameData.data.Ship.get(shipId)))
                .then(() => bridge.spawnNpcsAcrossSystem(shipIds)),
                'Add enemies');
        });
        // Plunder/capture dialog buttons drive the sim through the control
        // input path: a single 'start' edge fires the edge-triggered
        // boarding action system (BoardingActionSystem) once, replayed on
        // every peer. Idempotency lives in the sim.
        world.events.get(PlunderActionEvent).subscribe(({ data }) => {
            sendToBridge(bridge.controlEvents([
                { action: data.action, state: 'start' }]), 'Plunder action');
        });
        // Debug-button cheats (status_bar.ts): forwarded on the same
        // control-event input path as the plunder actions, so the
        // +credits / clear-record edge fires DebugCheatSystem once,
        // replayed on every peer.
        world.events.get(DebugActionEvent).subscribe(({ data }) => {
            sendToBridge(bridge.controlEvents([
                { action: data.action, state: 'start' }]), 'Debug action');
        });
        world.events.get(SetJumpRouteEvent).subscribe(({ data }) => {
            pump.noteJumpRouteSent(data.route);
            sendToBridge(bridge.setPlayerJumpRoute(data.route), 'Jump route');
        });
        // Hail dialog actions become deterministic input records:
        // assist/bribe go through bridge.hail.
        world.events.get(HailRequestEvent).subscribe(({ data }) => {
            sendToBridge(bridge.hail(data.action), 'Hail');
        });
        // The escort comm dialog's MANAGEMENT functions (release / sell /
        // upgrade — nova_plugin/escorts/escort_action.ts) take the same road, on
        // their own bridge call for the shape of the record rather than
        // for any staging: NOTHING is staged here. A release only drops
        // components, and queueing an upgrade only writes the target
        // class's id onto the escort's ownership marker — the class is
        // loaded, and the hull actually swapped, much later, by the
        // client that settles the deal as the player leaves a spaceport
        // (spaceport/escort_deals.ts).
        world.events.get(EscortActionEvent).subscribe(({ data }) => {
            sendToBridge(bridge.escortAction(data.action), 'Escort action');
        });
        // A mission accepted from a përs ship in flight (mïsn AvailLoc 2).
        // The display resolved the whole acceptance against a detached
        // copy of the player and handed over the resulting record plus
        // the raw mission ships; the ships are ENCODED here, where the
        // bridge's serializer lives, and the pair goes out as ONE input
        // record so the mission and its ambush land on the same tick on
        // every peer.
        world.events.get(AcceptShipMissionEvent).subscribe(({ data }) => {
            const serializer = bridge.getSerializer();
            const encodeShips = (ships: Entity[]) => ships.map(ship => ({
                uuid: v4(),
                entity: serializer.encode(ship),
            }));
            const record: AcceptedMission = {
                ...data.record,
                ...(data.ships.length > 0
                    ? { ships: encodeShips(data.ships) } : {}),
                ...(data.startedShips?.length
                    ? { startedMissionShips: encodeShips(data.startedShips) }
                    : {}),
            };
            // (Replayed without its ships: they belong to the system left.)
            noteSent(data.record, (scratch, peerId) => {
                // The hull that made the offer stands in the scratch world
                // as a bare entity: an auto-aborted accept is only honoured
                // when its offerer is there.
                if (data.record.offeredBy !== undefined) {
                    scratch.entities.set(data.record.offeredBy, new Entity());
                }
                applyAcceptMission(scratch, peerId, data.record);
            });
            void bridge.acceptMission(record).catch(e => {
                console.warn('Failed to accept a ship-offered mission:', e);
            });
        });
        // A REFUSED ship-offered mission whose OnRefuse did something (a
        // plug-in's — no stock AvailLoc 2 mission has one): the same road
        // as an accept, on its own input kind (mission_accept.ts
        // RefusedMissionType). Nothing to encode — a refusal spawns no
        // ships.
        world.events.get(RefuseShipMissionEvent).subscribe(({ data }) => {
            noteSent(data.record, (scratch, peerId) =>
                applyRefuseMission(scratch, peerId, data.record));
            void bridge.refuseMission(data.record).catch(e => {
                console.warn('Failed to refuse a ship-offered mission:', e);
            });
        });
        // A mission the player aborted from the in-flight 'i' dialog: its
        // OnAbort resolved against a detached copy, like a refusal's
        // OnRefuse, on its own input kind (mission_accept.ts
        // AbortedMissionType).
        world.events.get(AbortMissionEvent).subscribe(({ data }) => {
            noteSent(data.record, (scratch, peerId) =>
                applyAbortMission(scratch, peerId, data.record));
            void bridge.abortMission(data.record).catch(e => {
                console.warn('Failed to abort a mission:', e);
            });
        });
        // The player-info dialog's Jettison Cargo, confirmed in flight:
        // the `jettisonCargo` input kind, applied to this pilot's own ship
        // (nova_plugin/ship/jettison_cargo.ts).
        world.events.get(JettisonCargoRequestEvent).subscribe(() => {
            sendToBridge(bridge.jettisonCargo(), 'Jettison cargo');
        });
        // The capture prompt's "Use As My Ship", renamed and its set strings
        // resolved (display/boarding_plugin.ts useCapturedShip), on its own
        // input kind (encounters/boarding_plugin.ts CapturedShipType).
        world.events.get(CaptureShipEvent).subscribe(({ data }) => {
            // (No replay: a capture swaps in a hull that only the world
            // it was captured in holds.)
            noteSent(data.capture);
            void bridge.captureShip(data.capture).catch(e => {
                console.warn('Failed to use the captured ship:', e);
            });
        });
        // A stellar's OnDominate / OnRelease the simulation owed the pilot,
        // resolved by display/stellar_set_string_plugin.ts, on its own
        // input kind (encounters/tribute.ts StellarSetStringType).
        world.events.get(StellarSetStringEvent).subscribe(({ data }) => {
            noteSent(data.record, (scratch, peerId) =>
                applyStellarSetString(scratch, peerId, data.record));
            void bridge.stellarSetString(data.record).catch(e => {
                console.warn('Failed to send a stellar set string:', e);
            });
        });
        // A mission's OnShipDone or in-flight OnFailure, resolved by
        // display/mission_set_string_plugin.ts the moment the simulation
        // marked it, on its own input kind
        // (missions/mission_set_string_record.ts MissionSetStringType).
        world.events.get(MissionSetStringEvent).subscribe(({ data }) => {
            // (Replayed without its started ships, like an accept's.)
            noteSent(data.record, (scratch, peerId) =>
                applyMissionSetString(scratch, peerId, data.record));
            const serializer = bridge.getSerializer();
            const record: MissionSetString = data.startedShips?.length
                ? {
                    ...data.record,
                    startedMissionShips: data.startedShips.map(ship => ({
                        uuid: v4(),
                        entity: serializer.encode(ship),
                    })),
                }
                : data.record;
            void bridge.missionSetString(record).catch(e => {
                console.warn('Failed to send a mission set string:', e);
            });
        });
        // A nëbu's OnExplore, run by display/starmap_plugin.ts when the
        // map finds the nebula visible and the string would change a bit,
        // on its own input kind (missions/nebula_explored_record.ts).
        world.events.get(NebulaExploredEvent).subscribe(({ data }) => {
            noteSent(data.record, (scratch, peerId) =>
                applyNebulaExplored(scratch, peerId, data.record));
            void bridge.nebulaExplored(data.record).catch(e => {
                console.warn('Failed to send a nebula OnExplore:', e);
            });
        });
        world.events.get(LandEvent).subscribe(({ data, entities }) => {
            onLand(runtime, world, data, entities);
        });
        // The player's escorts, handed over by the simulation as it
        // deletes them from this system. Collected synchronously here;
        // the transit / launch that consumes them runs later. Entries for
        // other peers' players are dropped when a batch is consumed —
        // only the owning client respawns them.
        const pushCarried = (rows: CarriedEscort[],
            data: { player: string, uuid: string, entity: Entity }) => {
            if (!isLocalCarriedEscort(runtime, world, data.player)) {
                return;
            }
            fleet.pushCarried(rows, data);
        };
        world.events.get(EscortJumpEvent).subscribe(({ data }) => {
            pushCarried(fleet.jumping, data);
        });
        world.events.get(EscortLandedEvent).subscribe(({ data }) => {
            pushCarried(fleet.landed, data);
        });
        // The local player's own death, when "Respawn after death" is off:
        // saves stop at the hit, and the title takes over a few seconds
        // after the explosion (client/player_death.ts).
        watchPlayerDeath(world, runtime.saves);
        // A death, noted BEFORE the frame's removals reach the ledger
        // (apply_simulation_frame.ts emits events first): the removal
        // that follows is a destruction, not a loss, and the ship stays
        // destroyed (FleetLedger.lost, ruling #148).
        world.events.get(DeathEvent).subscribe(({ entities }) => {
            for (const target of entities ?? []) {
                fleet.noteDeath(typeof target === 'string'
                    ? target : target.uuid);
            }
            // ...and, for the player's own ship, not a lost transfer.
            explain(entities);
        });
        // A docking, noted the same way: the fighter's removal is the
        // magazine's business — its round was credited by the dock — so
        // it is not a LOST fighter owed a refund (FleetLedger.lostFighters,
        // issue #258).
        world.events.get(FighterDockedEvent).subscribe(({ entities }) => {
            for (const target of entities ?? []) {
                fleet.noteDocked(typeof target === 'string'
                    ? target : target.uuid);
            }
        });
        // Fighters ABANDONED at a jump (escorts/player_escort_plugin.ts
        // abandonFightersLeftBehind): their removal is final, no round is
        // owed (noted like a death), and the local player's next arrival
        // line says how many were left.
        world.events.get(FightersAbandonedEvent).subscribe(
            ({ data, entities }) => {
                for (const target of entities ?? []) {
                    fleet.noteDeath(typeof target === 'string'
                        ? target : target.uuid);
                }
                if (isLocalCarriedEscort(runtime, world, data.player)) {
                    fleet.noteAbandonedFighters(data.count);
                }
            });
        world.events.get(FinishJumpEvent).subscribe(({ data }) => {
            // Every peer simulates every ship's jump; only follow it to
            // the new system if the jumping ship is the local player's.
            // (The event carries the ship, which the sim already removed
            // this frame, so the display entity cannot be consulted.)
            if (!data.entity.components.has(PlayerShipSelector)) {
                return;
            }
            lostTransfers.explain(data.uuid);
            followHyperspaceJump(runtime, data, wire);
        });
        world.events.get(GateTransitEvent).subscribe(({ data }) => {
            // Wormhole transit reuses the jump room-switch. Only the local
            // player follows it to the destination system (like a jump);
            // the sim already removed the carried ship this frame.
            if (!data.entity.components.has(PlayerShipSelector)) {
                return;
            }
            lostTransfers.explain(data.uuid);
            followGateTransit(runtime, data, wire);
        });
        world.events.get(MissionSystemMoveEvent).subscribe(({ data }) => {
            // A set string's Mxxx / Nxxx run in flight (an accept or a
            // refusal, mission_ship_change.ts): the sim has already taken
            // the ship out of this system. Only the local player follows,
            // as with a jump.
            if (!data.entity.components.has(PlayerShipSelector)) {
                return;
            }
            lostTransfers.explain(data.uuid);
            followMissionSystemMove(runtime, data, wire);
        });
        world.events.get(LeaveGateMapEvent).subscribe(({ data }) => {
            leaveGateMap(runtime, data, wire);
        });
    };
    return wire;
}

/**
 * Enters the game. Resolves to the teardown that leaves it again. If the
 * entry fails (the startup transit rejected, the player left while it
 * waited for the server, ...), everything it had installed is released and
 * the state is back at the title before the rejection reaches the caller —
 * so a failed Enter Ship can be retried, and a half-entered session can
 * never be "exited".
 */
export async function startGame(runtime: ClientRuntime, host: SessionHost,
    options: PlayerStartOptions = {}): Promise<() => Promise<void>> {
    runtime.state.apply(enterGame);
    // Cleanups for everything this session registers on shared,
    // session-independent surfaces — document/window listeners, the PIXI
    // ticker, the frame-pump worker, the stats overlay. Run (and cleared)
    // when the player leaves the game back to the title, so re-entering
    // doesn't stack duplicate listeners/tickers/workers.
    const sessionDisposers: Array<() => void> = [];
    try {
        return await enterSession(runtime, host, sessionDisposers, options);
    } catch (e) {
        await abandonEntry(runtime, sessionDisposers);
        throw e;
    }
}

async function enterSession(runtime: ClientRuntime, host: SessionHost,
    sessionDisposers: Array<() => void>, options: PlayerStartOptions):
    Promise<() => Promise<void>> {
    const { app, gameData, communicator, multiRoom, state, fleet, saves } =
        runtime;
    // The server's first message names this page, and nothing can be entered
    // before it. Waited for FIRST: the player may go back to the title
    // meanwhile, and there is then nothing to undo (client/server_wait.ts).
    await waitForServer(communicator, host.serverWait);
    // Before anything of the pilot is read or written.
    await runtime.engine?.beginSession(getActiveSaveKey(), getActivePilot());
    // "Which ShipDoneTexts has the player already read in flight" belongs
    // to ONE pilot's session; a switch to another pilot (or a reset)
    // starts with none read. Cheap insurance: an entry is normally
    // consumed by the very next date advance anyway.
    clearShipDoneTextShown();
    // Likewise the <RRK> "most recently activated rank" pointer, which the
    // Bible says is not kept between game sessions: it must not carry one
    // pilot's rank into another pilot's briefing.
    resetMostRecentlyActivatedRank();
    // A death that ended the LAST session's game stopped its saves
    // (client/player_death.ts); this one saves again.
    cancelPlayerKill();
    saves.resumeSaving();
    // A fresh session generation: every transition from here on (the
    // startup entry included) runs under it, and teardownGame ends it.
    runtime.transitions.begin();
    const world = new World();
    world.resources.set(SimulationGameDataResource, gameData);
    // No 'main room' lobby (the legacy delta-sync multiplayer plugin
    // that used it is deleted, #317). The simulation lives in the
    // worker (a per-system rollback room) and the picture in the
    // display world; this outer world is stepped for NovaPlugin's
    // bookkeeping only, and nothing reads its entities.
    world.resources.set(MultiRoomResource, multiRoom);
    await world.addPlugin(NovaPlugin);
    window.world = world;

    // Make the player's ship
    const query = new URLSearchParams(window.location.search);
    // The owner is READ, not captured: the server assigns a uuid per
    // socket, and a reconnect changes it mid-game (#354).
    const start = await preparePlayerStart(runtime, query,
        () => communicator.uuid, options);
    window.myShip = start.ship;
    // Everything the client holds out of the simulation (the docked hull,
    // a transit's carried player, the escort rosters) follows the current
    // connection; the worker re-enters the room for what it holds
    // (client/identity.ts, simulation_bridge_host.ts reenter).
    const identitySubscription = followIdentity(communicator.identity,
        () => state.state, fleet);
    sessionDisposers.push(() => identitySubscription.unsubscribe());

    const stats = new Stats();
    const fpsMeter = new FpsMeterToggle(stats.dom);
    document.body.appendChild(stats.dom);
    sessionDisposers.push(() => stats.dom.remove());

    const controlRouter = new ControlRouter();
    function emitControlEvents(controlEvents: ControlEvent[]) {
        // The escort command panel (`e`) has first say over in-space keys:
        // it consumes its own toggle and, while open, the row keys 1-5,
        // and adds the selected category's selector to an order key
        // (display/escort_panel.ts).
        const escortPanel = liveSystem(state.state)?.world.resources
            .get(EscortPanelResource)?.controller;
        if (escortPanel) {
            controlEvents = escortPanel.filter(controlEvents);
        }
        if (controlEvents.length === 0) {
            return;
        }
        // Client-local presentation actions (FPS meter, display scale) are
        // handled here and filtered before reaching the simulation bridge so
        // they can never enter the input log or alter simulation state.
        // Key auto-repeat reaches the UI but not the bridge (see
        // ControlRouter).
        const live = liveSystem(state.state);
        controlRouter.route(controlEvents, {
            consumeLocal: controlEvent =>
                fpsMeter.handleControlEvent(controlEvent)
                || host.applyScaleControl(controlEvent),
            displayWorld: live?.world,
            controlsSubject: live ? runtime.controlsSubject : undefined,
            bridge: live?.bridge,
            send: call => sendToBridge(call, 'Control events'),
        });
    }
    // The held-j route jump: a jump key held across a transition reaches
    // the new system only once its arrival has been seen (ControlRouter).
    // Read once per ticker frame; the router waits a further frame (and
    // ARRIVAL_DECISION_DELAY_MS) after the one that first showed it.
    const arrivalTick = () => controlRouter.frame({
        bridge: liveSystem(state.state)?.bridge,
        arrivalHidden: jumpFadeCovering(app),
        send: call => sendToBridge(call, 'Control events'),
        now: performance.now(),
    });
    app.ticker.add(arrivalTick);
    sessionDisposers.push(() => app.ticker.remove(arrivalTick));
    // Whether Option is held, for landed UI that follows it live (the
    // shipyard's Buy Ship on the hull you fly: modifier_keys.ts). Its own
    // capture listeners and blur, ahead of every handler below.
    sessionDisposers.push(installModifierTracking(window));

    const controlSinks: ControlSinks = {
        controlEvents: emitControlEvents,
        analogControl(control: AnalogControlState) {
            sendToBridge(liveSystem(state.state)?.bridge.analogControl(control),
                'Analog control');
        },
    };
    // The landing autopilot is the SIMULATION's (travel/autopilot_plugin.ts):
    // one input starts it, and every peer flies it from there.
    const autopilot = new AutopilotClient(
        target => sendToBridge(
            liveSystem(state.state)?.bridge.autopilot(target), 'Autopilot'),
        () => ({
            world: liveSystem(state.state)?.world,
            peerId: communicator.uuid ?? undefined,
        }));
    runtime.autopilot = autopilot;
    const pump = new FramePump(runtime, world, stats);
    // The local ship's turn is drawn from the keys the simulation has been
    // told, not a round trip late (display/local_turn_prediction.ts).
    pump.heldControls = bridge => controlRouter.heldBy(bridge);
    // The player's ship leaving the world with no event to say why
    // (client/lost_transfer.ts, #342): followed from its last state, by
    // the same follow-throughs the events take.
    const lostTransfers: LostTransferWatch = new LostTransferWatch({
        inSpaceIn: displayWorld => state.state.kind === 'inSpace'
            && state.state.system.world === displayWorld,
        connected: () => communicator.connected.value,
        gameData,
        legalGeography: () =>
            MissionUniverse.shared(gameData).legalGeography(),
        seenDestroyed,
        follow: {
            hyper: data => followHyperspaceJump(runtime, data, wire),
            gate: data => followGateTransit(runtime, data, wire),
            move: data => followMissionSystemMove(runtime, data, wire),
        },
    });
    const wire: WorldWiring = wireWorld(runtime, pump, lostTransfers);
    pump.lostTransfers = lostTransfers;
    saves.arrivalTaker = () => pump.takeUpArrival();
    // A reconnect's re-entry takes the fleet out of the room and puts it
    // back: not a lost transfer, and the watch holds off around it.
    const connectionChanged = () =>
        lostTransfers.noteConnectionChange(performance.now());
    const connectedSubscription =
        communicator.connected.subscribe(connectionChanged);
    const identityChangedSubscription =
        communicator.identity.subscribe(connectionChanged);
    sessionDisposers.push(() => {
        connectedSubscription.unsubscribe();
        identityChangedSubscription.unsubscribe();
    });
    runtime.lostTransfers = lostTransfers;
    sessionDisposers.push(() => { runtime.lostTransfers = undefined; });
    window.novaLostTransfers = lostTransfers;

    await jumpTo(runtime, {
        kind: 'startup', from: undefined, to: start.systemId,
        uuid: v4(), entity: start.ship,
    }, wire);

    // Warm the mission/cron/planet caches in the background so the first
    // landing or jump doesn't stall on them. Deliberately after the
    // initial join: these ~2000 fetches share Chrome's per-host
    // connection pool with the world-load fetches above.
    const missionUniverse = MissionUniverse.shared(gameData);
    void missionUniverse.load()
        .then(() => warmChangeShipTargets(gameData, missionUniverse))
        .catch(e => {
            console.warn('Failed to preload mission data:', e);
        });
    // ...and, from now on, whatever landing in the current system will
    // need: the spaceport's art and data, warmed at low priority while
    // the player is in space (#369; client/landed_ui_prefetch.ts).
    // Both background warm-ups share one small budget of requests in
    // flight (client/background_prefetch.ts).
    const prefetchBudget = new PrefetchBudget();
    const landedUiPrefetch = new LandedUiPrefetch(gameData,
        runtime.displayAssetData, { budget: prefetchBudget });
    sessionDisposers.push(landedUiPrefetch.follow(state));
    window.novaLandedUiPrefetch = landedUiPrefetch;
    // ...and what the NEXT system on the player's route will need, one
    // jump ahead (#370; client/next_hop_prefetch.ts). The pump reports
    // the hop; the next entry seeds the sim worker from it.
    const nextHopPrefetch = new NextHopPrefetch(gameData,
        runtime.displayAssetData, fetchSystemResources(),
        { budget: prefetchBudget });
    const stopNextHop = nextHopPrefetch.follow(state);
    runtime.nextHopPrefetch = nextHopPrefetch;
    sessionDisposers.push(() => {
        stopNextHop();
        if (runtime.nextHopPrefetch === nextHopPrefetch) {
            runtime.nextHopPrefetch = undefined;
        }
    });
    window.novaNextHopPrefetch = nextHopPrefetch;

    saves.installSaveTriggers();

    // Console levers for tests/debugging.
    window.novaAutopilot = autopilot;
    // Inject control events directly (bypassing the keyboard), e.g.
    //   novaControls.send([{action: 'nearestTarget', state: 'start'}])
    // followed by the matching {state: false} release.
    window.novaControls = { send: emitControlEvents };
    // Hire escorts onto the player through the SAME spawn path the bar's
    // hire flow uses (formation slots, firing group, default escort
    // command), without the landing UI — e.g.
    // novaSpawnEscorts(['nova:133', 'nova:133']).
    window.novaSpawnEscorts = async (shipIds: string[]) => {
        const live = liveSystem(state.state);
        if (!live) {
            throw new Error('No live system');
        }
        const playerUuid = localPlayerShipUuid(live.world);
        const player = playerUuid
            ? live.world.entities.get(playerUuid) : undefined;
        if (!playerUuid || !player) {
            throw new Error('No player ship');
        }
        await spawnHiredEscorts({
            fleet, gameData, ownerUuid: () => communicator.uuid ?? undefined,
        }, live.bridge, live.world, playerUuid, player, shipIds);
    };
    // What the client is currently holding for its escorts (see
    // spaceport/landed_escorts.ts). `landed` is the roster held while
    // docked or swept at a gate; `jumping` is the batch waiting for the
    // destination system's world to be built — or held over a gate
    // arrival; `lost` the escorts that left the world without dying,
    // to be respawned at the next system entry (ruling #148).
    window.novaEscortRosters = () => fleet.summary();
    // The same-system convergence invariant, live (FleetLedger.audit).
    window.novaEscortAudit = (expected?: string[]) => {
        const live = liveSystem(state.state);
        return live ? fleet.audit(live.world, expected) : null;
    };

    const keyActions = new KeyActions();
    function handleControlEvent(event: KeyboardEvent) {
        const controls = host.controls();
        if (!controls) {
            return;
        }
        // A focused text-entry surface (the starmap Find dialog, the
        // quantity dialog, an HTML input overlay, ...) owns the keyboard:
        // generate no game control PRESSES at all, so typing can't fire
        // hotkeys (digits selecting stellar bodies, 'd' departing, 'm'
        // opening the map). Releases still flow (like the overlay case
        // below) so a control held when the field opened can't stay
        // stuck on. Determinism-safe: dropped presses are never recorded
        // as inputs, so no peer is affected.
        if (isTextEntryActive() && event.type !== 'keyup') {
            return;
        }
        if (event.key === 'Tab') {
            event.preventDefault();
        }
        // Return presses the default button of the landed screen (or
        // dialog) that holds the keyboard: Leave in the spaceport, Done in
        // a venue (MenuControls.defaultButton). Main thread only, like any
        // menu key; in flight nothing is focused and Return does nothing.
        if (event.type === 'keydown'
            && MenuControls.pressDefaultButton(event)) {
            event.preventDefault();
            return;
        }
        // Escape, on a surface that tells it apart from its other 'depart'
        // keys (MenuControls.cancelButton: the hail dialog, whose `d`
        // demands tribute with enhHailDCloses off).
        if (event.type === 'keydown'
            && MenuControls.pressCancelButton(event)) {
            event.preventDefault();
            return;
        }
        // A letter answers the choice dialog that holds the keyboard (a
        // mission offer, the jettison confirm, a hail price;
        // MenuControls.answerButtons): the first letter of a button's
        // caption, or `y` / `n`. Elsewhere letters stay game keys: `y`
        // hails in flight and opens Your Ships in the shipyard.
        if (event.type === 'keydown'
            && MenuControls.pressAnswerKey(event)) {
            event.preventDefault();
            return;
        }
        // A key-up releases what its press pressed, whatever the
        // modifiers are now (Alt let go before C: key_actions.ts).
        const actions = keyActions.resolve(controls, event);
        const controlEvents: ControlEvent[] = actions.map(action => ({
            action,
            state: event.type === 'keyup' ? false
                : event.repeat ? 'repeat' : 'start',
        }));
        // Consume the client-local FPS meter toggle before menu routing so
        // Option+F works everywhere (in space and over menus) without ever
        // leaking into menus or simulation inputs (#371 R4). `fullscreen`
        // (Option+Return) is dropped the same way: the page-lifetime
        // shortcut (client/fullscreen.ts, installed by browser.ts) already
        // toggled it inside this same keydown.
        const remainingEvents: ControlEvent[] = [];
        for (const controlEvent of controlEvents) {
            if (controlEvent.action === 'fullscreen') {
                continue;
            }
            if (fpsMeter.handleControlEvent(controlEvent)) {
                if (event.type !== 'keyup') {
                    event.preventDefault();
                }
                continue;
            }
            remainingEvents.push(controlEvent);
        }
        if (remainingEvents.length === 0) {
            return;
        }
        // A modal overlay (starmap, gate map, player info, spaceport
        // menus) owns the keyboard while it holds focus: its own control
        // bindings still fire (via controlsSubject), but the same keys
        // must NOT also drive the ship in the sim underneath — otherwise
        // Tab cycles the ship target while it cycles the map's jump
        // route, Space fires the primary weapon, and the arrows turn the
        // ship. Route presses to the menu layer (and display-only
        // handlers) only.
        //
        // Key RELEASES are the exception: they still reach the sim, so a
        // control held down when the overlay opened (e.g. accelerate)
        // doesn't stay stuck on after the overlay closes.
        //
        // This branch never calls the bridge (the display world's
        // EcsControlEvent stays on the main thread), so its key repeats —
        // which the menus need for list scrolling — record no inputs.
        if (MenuControls.focused && event.type !== 'keyup') {
            liveSystem(state.state)?.world.emit(EcsControlEvent, remainingEvents);
            for (const controlEvent of remainingEvents) {
                runtime.controlsSubject.next(controlEvent);
            }
            return;
        }
        // The keyboard flies the ship: on a mouse-first device the touch
        // controls step aside until the next touch. First, so a latched
        // touch fire turns off before this key's own events go in.
        if (event.type === 'keydown') {
            touchPresence?.keyboardFlightInput();
        }
        emitControlEvents(remainingEvents);
    }
    document.addEventListener('keydown', handleControlEvent);
    document.addEventListener('keyup', handleControlEvent);
    sessionDisposers.push(() => {
        document.removeEventListener('keydown', handleControlEvent);
        document.removeEventListener('keyup', handleControlEvent);
    });

    // Like tap targeting: the on-screen touch controls live on the
    // persistent body and are installed at most once. A phone or tablet
    // (coarse primary pointer) gets them now; a mouse-first device with
    // a touchscreen (a touchscreen laptop, Chrome on Linux/Wayland) on
    // its first touch in flight (touch_controls.ts). They drive the
    // CURRENT session's sinks, so a re-entry from the title doesn't
    // leave them talking to a torn-down session.
    touchSinks = controlSinks;
    sessionDisposers.push(() => {
        if (touchSinks === controlSinks) {
            touchSinks = undefined;
        }
    });
    if (!touchPresence) {
        touchPresence = new TouchControlsPresence(
            touchControlsMode(window.location.search, primaryPointerIsCoarse()),
            () => installTouchControls({
                sinks: {
                    controlEvents: events => touchSinks?.controlEvents(events),
                    analogControl: control => touchSinks?.analogControl(control),
                },
                // With "Touch gestures" on, a tap on the target display or
                // the secondary-weapon line cycles, so no TGT/SEC buttons.
                gestures: {
                    on: () => enhancementEnabled('enhTouchGestures'),
                    onChange: listener => {
                        let last = enhancementEnabled('enhTouchGestures');
                        onEnhancementsChanged(() => {
                            const on = enhancementEnabled('enhTouchGestures');
                            if (on !== last) {
                                last = on;
                                listener();
                            }
                        });
                    },
                },
            }));
    }
    touchPresence.start();
    sessionDisposers.push(touchPresence.listen(document,
        () => isInGame(state.state) && !isDockedForExit(state.state)));

    // The window lost focus (Cmd+Tab, a click on another window) or the
    // page was hidden: the key-ups and finger lifts of whatever is held
    // now will go elsewhere, so they are made here, and go out the way a
    // key-up's release does, to the bridge and so to every player
    // (client/focus_loss.ts, #461).
    sessionDisposers.push(onFocusLoss(window, document, () => {
        releaseHeldInputs({
            touch: touchPresence ? () => touchPresence!.focusLost() : undefined,
            keyboard: () => keyActions.releaseAll(),
            simulation: () =>
                controlRouter.heldBy(liveSystem(state.state)?.bridge),
            emit: emitControlEvents,
        });
        // The held-j route jump follows the key, not the bridge.
        controlRouter.releaseKeys();
    }));

    // The one Enhancements toggle the simulation sees: "Accurate turret
    // aim" (nova_plugin/player/turret_aim.ts). Every insertion stamps the
    // pref on the ship (fleet_insertion.ts); a change in flight goes in as
    // a setTurretAim input record, so every peer aims this player's
    // turrets the same way. Installed once; reads the live bridge through
    // the runtime state, so it survives re-entries. A change while docked
    // finds no ship (the input is a no-op) and the next lift-off's
    // insertion carries it.
    if (!turretAimSyncInstalled) {
        turretAimSyncInstalled = true;
        let lastTurretAim = enhancementEnabled('enhAccurateTurretAim');
        onEnhancementsChanged(() => {
            const accurate = enhancementEnabled('enhAccurateTurretAim');
            if (accurate === lastTurretAim) {
                return;
            }
            lastTurretAim = accurate;
            sendToBridge(liveSystem(state.state)?.bridge.setTurretAim(accurate),
                'Turret aim');
        });
    }

    // Tap or click on a ship to target it; on a planet to autopilot there
    // and land. Installed once on the persistent canvas (never torn
    // down): it reads the live world / bridge / autopilot through the
    // runtime, so it keeps working across re-entries without stacking
    // duplicate listeners.
    if (!tapTargetingInstalled) {
        tapTargetingInstalled = true;
        // A ctrl-click fires the secondary and still clicks (M3).
        installCtrlClickGuard(app.view as unknown as HTMLElement);
        // The touch gestures (client/touch_gestures.ts, enhancement
        // "Touch gestures"): every one goes out as the keys' own control
        // events through the CURRENT session's path (touchSinks, as the
        // on-screen buttons do), or as a tap's own targeting input.
        const gestureDeps: TouchGestureDeps = {
            active: () => enhancementEnabled('enhTouchGestures')
                && isInGame(state.state) && !isDockedForExit(state.state)
                && liveSystem(state.state) !== undefined,
            modalOpen: () => MenuControls.focused !== undefined,
            paneAt: (x, y) => {
                const scale = host.globalScale();
                return liveSystem(state.state)?.world.resources
                    .get(StatusBarResource)
                    ?.touchPaneAt({ x: x / scale, y: y / scale });
            },
            playerShip: () => {
                const world = liveSystem(state.state)?.world;
                const uuid = world ? localPlayerShipUuid(world) : undefined;
                return uuid ? world!.entities.get(uuid) : undefined;
            },
            entity: uuid => liveSystem(state.state)?.world.entities.get(uuid),
            emit: events => touchSinks?.controlEvents(events),
            setTarget: uuid => sendToBridge(
                liveSystem(state.state)?.bridge.setTarget(uuid), 'Target ship'),
            setPlanetTarget: uuid => sendToBridge(
                liveSystem(state.state)?.bridge.setPlanetTarget(uuid),
                'Select stellar'),
        };
        installTapTargeting(app.view as unknown as HTMLElement, {
            getWorld: () => liveSystem(state.state)?.world,
            getMyPeerId: () => communicator.uuid ?? undefined,
            targetShip: (uuid, pointerType) =>
                tapShip(gestureDeps, uuid, pointerType),
            gestures: touchGestureHandlers(gestureDeps),
            navigateToPlanet: uuid => {
                // One input: the simulation selects the stellar (so the
                // land handshake acts on THIS planet even if another was
                // already picked, and the nav readout lights up at once)
                // and flies there (travel/autopilot_plugin.ts). The
                // player's own movement keys or stick end it in the sim.
                runtime.autopilot?.navigateTo(uuid);
            },
            // A click on the map, a dialog, a button or the status bar is
            // NOT a click on space: while a modal menu owns the keyboard,
            // or when PIXI's hit test finds an interactive UI object under
            // the pointer (only UI is interactive; ships/planets are
            // picked by distance above), the tap stops here instead of
            // targeting/landing on whatever is drawn underneath. hitTest
            // takes LOGICAL stage coordinates; a pointer event's clientX/Y
            // are CSS pixels, which differ by the global scale.
            isBlocked: (x, y) => MenuControls.focused !== undefined
                || app.renderer.events.rootBoundary.hitTest(
                    x / host.globalScale(), y / host.globalScale()) !== null,
        });
    }

    // Publish this peer's Caps Lock 2x speed vote and whether it is in space
    // whenever either changes (#371). Landed/docked players do not vote; a
    // peer frozen in the terminal `desynced` state (#333) already withdrew
    // its vote inside SimulationBridgeHost.failTerminally().
    const publishSpeedVote = () => {
        const live = liveSystem(state.state);
        if (!live) {
            return;
        }
        sendToBridge(live.bridge.setSpeedVote(
            runtime.capsLock.active, state.state.kind === 'inSpace'),
            'Speed vote');
    };
    sessionDisposers.push(runtime.capsLock.subscribe(() => publishSpeedVote()));
    sessionDisposers.push(state.subscribe(() => publishSpeedVote()));
    publishSpeedVote();

    sessionDisposers.push(pump.install(app));

    // Performance stats (client/perf_telemetry.ts, docs/perf_stats.md):
    // display-side timing and counts, sent every ~12 s unless the player
    // switched "Send performance stats" off. Its disposer sends what the
    // last window holds. Development servers only: under a production
    // server (runtime.perfStats false) nothing is made, so the pump has
    // no probe, no ticker hook or PerformanceObserver is added, and
    // nothing is ever sent.
    if (runtime.perfStats) {
        const perfTelemetry = new PerfTelemetry({
            app, state: () => state.state, buildVersion: BUILD_VERSION,
        });
        pump.perf = perfTelemetry;
        window.novaPerfTelemetry = perfTelemetry;
        const stopPerfTelemetry = perfTelemetry.install();
        sessionDisposers.push(() => {
            pump.perf = undefined;
            stopPerfTelemetry();
        });
    }

    // The teardown returned to the title orchestrator: reverse everything
    // this session set up, so the player can be dropped back on the title
    // screen and re-enter cleanly.
    return async function teardownGame() {
        // Save the game as it is on the screen, before anything is ended or
        // awaited: the frame in flight below can still take the ship out of
        // the world (a wormhole entered in that very frame), and the
        // transition that would follow it is refused from here on. The save
        // further down then finds no ship, and this one stands (#523).
        const save = () => {
            try {
                saves.saveNow();
            } catch (e) {
                console.warn('Failed to save on exit to title:', e);
            }
        };
        save();
        // END THE SESSION GENERATION FIRST (issue #30): every transition
        // still in flight — a jump on its white screen, a gate pick
        // building its destination — is invalidated at once and bails at
        // its next check, terminating the worker it made and handing its
        // escort batch back to the rosters. Waited for below, BEFORE the
        // save and the reset, so nothing lands on the rosters after they
        // have been snapshotted and cleared, and no world is ever
        // published over the title screen.
        const transitionsSettled = runtime.transitions.end();
        // A game-ending death's hold (client/player_death.ts) ends with
        // the session, whoever ended it.
        cancelPlayerKill();
        // Stop the pump, heartbeat and input listeners BEFORE closing the
        // bridge, so no frame pumps against a dying worker and no stray
        // keypress reaches a torn-down world.
        for (const dispose of sessionDisposers) {
            try {
                dispose();
            } catch (e) {
                console.warn('Session teardown step failed:', e);
            }
        }
        sessionDisposers.length = 0;
        // The frame already in flight completes against the still-open
        // bridge (a lift-off in progress finishes putting its fleet in,
        // so the save below sees it), and the transitions finish bailing
        // out.
        await pump.frameInFlight;
        await transitionsSettled;
        // Persist: a pure read of the display world, still intact. (A
        // no-op after a game-ending death: PlayerPersistence.endGame.)
        save();
        saves.arrivalTaker = undefined;
        runtime.engine?.endSession();
        // Tear down the system room + bridge + display world. Leaving the
        // room is what removes this player's ship (and everything else it
        // owns) for every other peer: the server authors a removePeer
        // record (see teardownLiveSystem).
        const live = liveSystem(state.state);
        state.apply(beginTeardown);
        if (live) {
            await teardownLiveSystem(runtime, live);
        }
        // The hyperspace white-out (display/jump_fade_plugin.ts) lives on
        // the APP stage by design: it has to outlive the display world
        // that is torn down mid-jump, and only the destination world's
        // JumpFadeSystem clears it. An exit-to-title during the white
        // screen has no destination world, so the title would come back
        // under a full-white cover until the next Enter Ship (issue #30).
        // Nothing else of a session's is left on the app stage.
        resetJumpFade(app);

        // Reset the session state so the next entry starts clean. The
        // rosters, and any stash the last session never got to spend
        // (leaving it would deal a dead save's escorts into the NEXT
        // pilot's first system).
        fleet.reset();
        warnedUnsyncableEntities.clear();
        autopilot.reset();
        runtime.autopilot = undefined;
        state.apply(tornDown);
    };
}

/**
 * The entry rejected. Whatever it had installed comes down: the
 * listeners and pump (if it got that far), the session generation (so a
 * transition still bailing out finishes doing so), and a live system if
 * one was published before the failure. The state ends at the title.
 */
async function abandonEntry(runtime: ClientRuntime,
    sessionDisposers: Array<() => void>): Promise<void> {
    for (const dispose of sessionDisposers) {
        try {
            dispose();
        } catch (e) {
            console.warn('Session teardown step failed:', e);
        }
    }
    sessionDisposers.length = 0;
    runtime.engine?.endSession();
    runtime.saves.arrivalTaker = undefined;
    await runtime.transitions.end();
    runtime.fleet.reset();
    runtime.autopilot?.reset();
    runtime.autopilot = undefined;
    const { state } = runtime;
    const live = liveSystem(state.state);
    if (live) {
        state.apply(beginTeardown);
        try {
            await teardownLiveSystem(runtime, live);
        } catch (e) {
            console.warn('Failed to tear down the system after a failed '
                + 'entry:', e);
        }
        state.apply(tornDown);
    } else if (state.state.kind !== 'title') {
        state.apply(enterFailed);
    }
}
