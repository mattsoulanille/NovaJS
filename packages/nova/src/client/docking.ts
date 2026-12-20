/**
 * ============================================================================
 * Docking: spaceport landings and hypergate docks, and the lift-offs
 * ============================================================================
 *
 * A landing is a two-phase affair. The simulation announces it
 * (LandEvent) while the ship is still in the world; the CLIENT then, on
 * its next pump frame, removes the ship from the simulation (an input
 * record every peer applies), holds the entity itself, and opens the
 * venue. A lift-off is the mirror: the venue announces the departure
 * (LeaveSpaceportEvent / LeaveGateMapEvent) with the committed entity,
 * and the next pump frame puts the fleet back through the one insertion
 * sequence (client/fleet_insertion.ts). Both lift-offs also take the
 * LOST roster (FleetLedger.takeLost): a lost (not destroyed) escort is
 * retried at a same-system land-and-lift-off too, not only at the next
 * system entry (issue #257, extending ruling #148) — un-restocked, since
 * it never touched the pad.
 *
 * The two phases are the `landing` -> `landed` (-> `landed{launching}`
 * -> `inSpace`) and `gateLanding` -> `gateMap` (-> `gateMap{launching}`
 * -> `inSpace`) legs of the client state machine. The event handlers
 * here move the first half of each leg; {@link runDockingFrame}, called
 * by the frame pump, performs the second half's effects in the order the
 * pump always ran them.
 */
import type { Entity } from 'nova_ecs/entity';
import type { World } from 'nova_ecs/world';
import { v4 } from 'uuid';
import { OpenGateMapEvent } from '../display/gate_map_plugin.js';
import { OpenSpaceportEvent } from '../display/spaceport_plugin.js';
import { settleCarriedMapOutfits } from '../spaceport/map_outfit.js';
import {
    showDepartureMessages, showTakeOffMessage,
} from '../display/status_message_plugin.js';
import {
    AutopilotComponent, DISCOVERY_LANDED, GameDateComponent, markDiscovered,
    PlayerShipSelector,
} from '../nova_plugin/player/index.js';
import { displayNameOf } from '../nova_plugin/core/index.js';
import { PlanetTargetComponent } from '../nova_plugin/travel/index.js';
import { clearBombFuses, leaveCombat, TargetComponent } from '../nova_plugin/ship/index.js';
import {
    restorePendingHires, takePendingHires,
} from '../spaceport/pending_escorts.js';
import {
    PendingDeparture, PendingDepartureComponent,
} from '../spaceport/landed_departure.js';
import {
    SimulationBridgeClosedError,
} from '../communication/async_simulation_bridge_client.js';
import {
    abandonLaunch, dock, dockAtGate, DockedShip, gateLaunched, land,
    landAtGate, launched, liveSystem, LiveSystem, requestLaunch,
    swapDockedShip,
} from './client_state.js';
import type { CarriedEscort } from '../spaceport/landed_escorts.js';
import { insertPlayerAndFleet } from './fleet_insertion.js';
import {
    autoAbortShipsTakenFrom, liveFormationMembers, prepareMissionShips,
    refundLostFighters, restoreAutoAbortShips,
} from './fleet_ledger.js';
import type { ClientRuntime } from './runtime.js';

/**
 * Landing drops your target. In the original you have no reticle while
 * landed and none when you lift off again — targeting simply does not
 * survive a landing — so both the ship target and the stellar selection
 * go as the ship is docked. The guns go cold too (leaveCombat): a trigger
 * held as the ship touched down would otherwise still be held when it
 * lifts off or comes out of a hypergate, whatever the key did meanwhile
 * (its key-up reached no ship while docked).
 *
 * Done HERE, on the entity the client is holding out of the world, which
 * is the same commit pattern the spaceport uses for everything else it
 * changes while docked (fuel, outfits, cargo): the cleared components
 * ride back into the simulation with the launch's addEntity input
 * record, so every peer sees the same thing at the same tick and nothing
 * is written behind the sim's back. The display's own reticles are taken
 * down by the corner sweep systems (target_corners_plugin): the drawing
 * systems run on the player's entity, and a docked player has no entity
 * in the display world at all.
 */
function clearTargetsOnLanding(ship: Entity): void {
    leaveCombat(ship);
    if (ship.components.has(TargetComponent)) {
        ship.components.set(TargetComponent, { target: undefined });
    }
    if (ship.components.has(PlanetTargetComponent)) {
        ship.components.set(PlanetTargetComponent, { target: undefined });
    }
    // The landing ended the autopilot in the simulation (its LandEvent);
    // the held entity must not carry a copy back out on the lift-off.
    ship.components.delete(AutopilotComponent);
}

/**
 * LandEvent from the simulation. Only the local player's landing, and
 * only from flight: a landing already pending or standing ignores it.
 */
export function onLand(runtime: ClientRuntime, world: World,
    data: { id: string }, entities: ReadonlyArray<string | Entity> | undefined):
    void {
    const { state, gameData, saves } = runtime;
    if (state.state.kind !== 'inSpace') {
        return;
    }
    // The planet's data is warm here (makeSystem loaded every planet in
    // this system before the world stepped).
    const landedPlanet = gameData.data.Planet.getCached(data.id);
    // Landing on a WORMHOLE transits immediately: the sim handles the
    // whole transfer (GateDepartureSystem -> GateTransitEvent) and nothing
    // docks or opens here.
    if (landedPlanet?.gate?.kind === 'wormhole') {
        return;
    }
    const playerShipRef = entities?.[0];
    const playerShipUuid = typeof playerShipRef === 'string'
        ? playerShipRef : playerShipRef?.uuid;
    const playerShip = playerShipUuid
        ? world.entities.get(playerShipUuid) : undefined;
    if (!playerShipUuid || !playerShip
        || !playerShip.components.has(PlayerShipSelector)) {
        return;
    }
    const ship = { uuid: playerShipUuid, entity: playerShip, planetId: data.id };
    // Landing on a HYPERGATE docks the ship (removed from the system like
    // a spaceport landing) and opens the hypergate map, where the player
    // picks one of the gate's linked neighbors (or lifts back off).
    state.apply(s => landedPlanet?.gate?.kind === 'hypergate'
        ? landAtGate(s, ship) : land(s, ship));
    // Landing is a natural save point — the hypergate dock exactly like
    // the spaceport one: the ship is out of the sim from here until it
    // transits or lifts off, and the periodic save reads it through the
    // docked state (issue #69).
    saves.saveNow();
}

/**
 * LeaveSpaceportEvent: the player hit Depart. Departure is THE
 * checkpoint (the original saved the pilot file on every depart). The
 * relaunching entity carries everything the venues committed, including
 * a ship bought at the shipyard and the escort deals the spaceport
 * settled on the way out (spaceport/escort_deals.ts: the Leave settles
 * them, shows the player the report, and resolves only once that dialog
 * is closed — so by the time this fires the roster already lacks the
 * escorts that were sold and the ledger already holds the money).
 */
export function onLeaveSpaceport(runtime: ClientRuntime, launching: Entity,
    statusMessages: readonly string[] = []): void {
    const { state, gameData, saves } = runtime;
    const current = state.state;
    // The docked handle names the stellar; read it before the state moves
    // (the launch is still one frame away, and the handle survives it).
    const planetId = current.kind === 'landed' ? current.ship.planetId : undefined;
    const planetName = planetId
        ? displayNameOf(gameData.data.Planet.getCached(planetId)?.name)
            || undefined
        : undefined;
    if (current.kind === 'landed') {
        // The take-off line ("Launching from Earth on June 24th, 1177
        // NC."), then a landed `Qxxx`'s message
        // (spaceport/landed_departure.ts) over it, on the status line of
        // the world the ship is lifting off into — this one.
        const date = launching.components.get(GameDateComponent);
        if (planetName && date) {
            showTakeOffMessage(current.system.world, planetName, date);
        }
        showDepartureMessages(current.system.world, statusMessages, false);
    }
    state.apply(s => requestLaunch(s, launching));
    saves.recordCheckpointNow({
        label: `Departed ${planetName ?? 'the spaceport'}`,
        kind: 'depart',
        entity: launching,
        ...(planetId ? { stellar: planetId } : {}),
    });
}

/**
 * Takes the landed departure (spaceport/landed_departure.ts) off the hull
 * the spaceport's Leave committed: display-side bookkeeping that must not
 * ride into any insertion record. Undefined when the visit asked nothing.
 */
export function takePendingDeparture(launching: Entity):
    PendingDeparture | undefined {
    const departure = launching.components.get(PendingDepartureComponent);
    launching.components.delete(PendingDepartureComponent);
    return departure;
}

/** The fleet-insertion dependencies, as the standing flushes build them. */
function fleetContext(runtime: ClientRuntime) {
    return {
        fleet: runtime.fleet, gameData: runtime.gameData,
        ownerUuid: () => runtime.communicator.uuid ?? undefined,
    };
}

/**
 * Opens the spaceport over the docked ship: at the landing, and again
 * (`relaunchNotice`) when a lift-off had to be given up, see
 * {@link LAUNCH_ATTEMPTS}.
 */
function openSpaceport(runtime: ClientRuntime, live: LiveSystem,
    ship: DockedShip, relaunchNotice?: string): void {
    const { state, fleet } = runtime;
    live.world.emit(OpenSpaceportEvent, {
        planetId: ship.planetId,
        ship: ship.entity,
        // The ship has just been pulled out of the world, but things
        // it launched (bay fighters) still point at this uuid, so the
        // outfitter can find them.
        uuid: ship.uuid,
        // Live getter, not a snapshot: fighters keep landing into the
        // roster while the player shops, and each one still counts
        // against the outfitter's buy caps.
        landedEscorts: () => fleet.landed,
        // A ship bought at the shipyard is a NEW entity, and every
        // save is built from whichever one the docked handle names.
        // The spaceport publishes the trade as it happens so the
        // handle follows the hull that will actually lift off
        // (Spaceport.adoptPurchasedShip).
        onShipSwap: (hull: Entity) => {
            try {
                swapDockedShip(state.state, hull);
            } catch (e) {
                console.warn('Ship swap outside a dock ignored:', e);
            }
        },
        ...(relaunchNotice === undefined ? {} : { relaunchNotice }),
    });
}

/**
 * A SPACEPORT LIFT-OFF THAT FAILS IS RETRIED A FEW TIMES, THEN GIVEN UP
 * (issue #341). The launch can reject before anything has gone in: the
 * escorts' restock or a hull's data failed to load, or the player's own
 * insertion was refused. Everything is then back where it was (see the
 * launch block's catch) and the launch is tried again, which is right for
 * a load that failed once. But a failure that repeats every time (an
 * entity the serializer cannot round-trip, a host-side decode error) used
 * to be retried on every pump frame for ever: the spaceport closed, the
 * ship nowhere, the console filling at 60 lines a second, and Escape the
 * only way out.
 *
 * So at most this many attempts, the later ones after a pause (in pump
 * frames, so a retry is not the very next frame of the same hiccup); when
 * the last fails, the launch is abandoned: the state goes back to plain
 * `landed`, and the spaceport comes back up over the same hull with
 * {@link LAUNCH_FAILED_NOTICE}. Nothing is lost by it — the fleet, the
 * hires and what the visit bought are all still on the pad — and the
 * player can try Leave again or do something else first.
 */
export const LAUNCH_ATTEMPTS = 3;
/** Pump frames to wait before attempt 2, 3, ... (the last entry repeats). */
const LAUNCH_RETRY_WAIT_FRAMES = [30, 120];
/** What the reopened spaceport tells the player (Spaceport.showAfterFailedLaunch). */
export const LAUNCH_FAILED_NOTICE = 'Your ship could not lift off: the game '
    + 'failed to put it back into the system. Nothing has been lost. You '
    + 'are still landed, and can try to leave again.';

/** Failed attempts so far, and the frames left before the next one. */
interface LaunchRetry {
    failures: number;
    wait: number;
}
/**
 * Per docked handle: a handle lives for one landing, so a new landing
 * starts with a clean count, and a count is dropped with its handle.
 */
const launchRetries = new WeakMap<DockedShip, LaunchRetry>();

/**
 * The docking half of a pump frame, in the order the pump always ran
 * its blocks: dock a pending spaceport landing, launch a requested
 * departure, dock a pending hypergate landing, lift off from a gate
 * whose map closed without a pick. Each block re-reads the state, so a
 * block's transition is seen by the ones after it in the same frame
 * exactly as the flag writes were.
 *
 * NOTHING SETTLES HERE while the player is docked. The escort deals
 * queued over the comm channel settle in the SPACEPORT'S Leave
 * (spaceport/escort_deals.ts, ruling #249): the spaceport settles them,
 * shows the player the report, and only then resolves its show() into
 * LeaveSpaceportEvent — which is what sets `launching` and lets the
 * launch block below build the insertion records. So the fleet cannot
 * be in space before the player has closed that dialog, and a frame that
 * runs while the dialog is up finds a `landed` state with nothing to
 * launch and does nothing.
 *
 * `live` is the system this frame captured; every await inside is
 * against its bridge, and a transition that takes the bridge away
 * settles the await with SimulationBridgeClosedError, which the pump
 * treats as the frame's end.
 */
export async function runDockingFrame(runtime: ClientRuntime,
    live: LiveSystem): Promise<void> {
    const { state, fleet, gameData, communicator } = runtime;
    const { bridge, world } = live;

    let current = state.state;
    if (current.kind === 'landing') {
        const { ship } = current;
        await bridge.removeEntity(ship.uuid);
        clearTargetsOnLanding(ship.entity);
        // A landing ends the flight a bomb aboard was timed by; the
        // lift-off starts its fuse anew (ship/bomb_plugin.ts). A hypergate
        // dock, below, is still the same flight.
        clearBombFuses(ship.entity);
        // Landing is how a system reaches discovery level 2: you learn
        // what the ports sell and what they trade in, which is the pilot
        // file's "visited and landed within" (see discovery.ts). Entering
        // the system already set level 1.
        markDiscovered(live.systemId, DISCOVERY_LANDED);
        openSpaceport(runtime, live, ship);
        current = state.apply(dock);
    }
    const retry = current.kind === 'landed' && current.launching
        ? launchRetries.get(current.ship) : undefined;
    if (retry && retry.wait > 0) {
        // Between attempts of a lift-off that failed (LAUNCH_ATTEMPTS).
        retry.wait--;
    } else if (current.kind === 'landed' && current.launching) {
        const launching = current.launching;
        const docked = current.ship;
        // Escorts hired in the bar spawn alongside the relaunched player
        // ship. The pending list is display-side bookkeeping; pop it
        // before the entity is encoded into the addEntity input record.
        // Each hire carries the hold the trade center filled while docked.
        const pendingEscorts = takePendingHires(launching);
        // What this attempt has taken, where a save can find it while the
        // attempt awaits (FleetLedger's holds): the hires now, the
        // escorts as they come off their rosters.
        const hold = fleet.holdForLaunch(docked.uuid, pendingEscorts);
        // Filled in INSIDE the try: everything from here to the insertion
        // can reject, and the catch must find whatever was taken so far
        // (issue #341: the restock used to be awaited out here, where a
        // rejection lost the hires just popped).
        let returningEscorts: CarriedEscort[] = [];
        let lostEscorts: CarriedEscort[] = [];
        try {
            // Escorts that landed with the player take off with them, still
            // carrying their damage, outfits, and (for deployed bay fighters)
            // their bay identity. Escorts that never made it down are
            // re-attached in the simulation instead (EscortReattachSystem).
            // A restock that rejects has put the roster back itself.
            returningEscorts =
                await fleet.takeLandedEscortsRestocked(docked.uuid, gameData,
                    hold);
            // THE LOST-ESCORT RETRY AT A LIFT-OFF (issue #257, extending
            // ruling #148): escorts lost without dying — an insertion that
            // never took, a correction, a desync — are retried at the next
            // system entry (jumpTo's takeLost); a land-and-lift-off in the
            // same system is the same "the fleet goes back into the world",
            // so the launch takes the lost roster too. They ride the ordinary
            // insertion (fresh uuid, formation station, command reset) but
            // are NOT restocked: the restock above is for escorts that put
            // down at the port, and these never did. Kept as their own array
            // so a failed PLAYER insertion hands each half back to the roster
            // it came from — a lost escort returned to `landed` would be
            // restocked by the retry.
            lostEscorts = fleet.takeLost(docked.uuid,
                returningEscorts.map(escort => escort.uuid),
                [...returningEscorts.map(escort => escort.entity),
                    ...world.entities.values()]);
            hold.escorts.push(...lostEscorts);
            if (lostEscorts.length > 0) {
                console.info(`Respawning ${lostEscorts.length} escort(s) that `
                    + 'were lost without being destroyed.');
            }
            // One slot run across all three batches inserted by this
            // launch: the display world does not see any of them until a
            // later frame, so each batch must be told where to start.
            const launchBaseSlot = fleet.nextClientSlot(world, docked.uuid);
            const missionBaseSlot = launchBaseSlot
                + returningEscorts.length + pendingEscorts.length
                + lostEscorts.length;
            // Mission ships spawn alongside the relaunch; prepared before
            // the player entity is encoded, inserted after it.
            const missionShips = await prepareMissionShips(gameData,
                launching, docked.uuid, live.systemId, missionBaseSlot, world);
            // The auto-aborted missions' queue those ships came from is off
            // the hull now: on the hold, so a save still writes it queued
            // until the attempt ends (issue #468).
            hold.autoAbortShips = autoAbortShipsTakenFrom(launching);
            fleet.noteSlotsUsed(docked.uuid, missionBaseSlot);
            // A map granted while docked (the landing's day, an outfit's
            // OnPurchase, a mission's set string) explores the area around
            // this system and comes off the ship before it is encoded
            // (spaceport/map_outfit.ts).
            try {
                await settleCarriedMapOutfits(launching, live.systemId,
                    gameData);
            } catch (e) {
                console.warn('Failed to apply map outfits:', e);
            }
            // THE ONE INSERTION SEQUENCE (client/fleet_insertion.ts):
            // player (stamped with the multiplayer identity — a ship
            // bought at the shipyard is a fresh entity), returning
            // escorts, hires, mission ships. The lost retry rides at the
            // back of the carried batch.
            const inserted = await insertPlayerAndFleet({
                bridge, playerUuid: docked.uuid, player: launching,
                escorts: [...returningEscorts, ...lostEscorts],
                hires: pendingEscorts, missionShips,
                ownerUuid: communicator.uuid ?? undefined,
                baseSlot: launchBaseSlot, mintUuid: v4,
                // Escorts still flying on the player (they never made it
                // down) share the formation the launch is placed in.
                liveFollowers: await liveFormationMembers(world, docked.uuid,
                    id => gameData.data.Ship.get(id)),
                getShip: id => gameData.data.Ship.get(id),
                // The placed batch's references name the new uuids from
                // here; the hold's rows follow (issue #468).
                onEscortsPlaced: placed => fleet.rekeyHold(hold, placed),
            });
            // A hire whose own insertion rejected is a built escort from
            // here, going back on a roster below: no longer pending in a
            // save. The hires that went in stay pending on the hold until
            // the attempt ends, because the display world (which the save
            // reads) does not show them before then (issue #468). The
            // escorts stay on the hold too; a save unions them with the
            // world and the rosters by identity.
            hold.hires = [...inserted.hiresInserted];
            // An escort whose own insertion rejected goes back on a
            // roster; the standing flush retries it. WHICH roster keeps
            // the restock rule straight (issue #257): a lost-origin
            // escort never touched a pad, so it goes to the JUMP roster,
            // whose flush re-inserts un-restocked — the same routing the
            // system-entry retry uses (system_entry.ts puts its own
            // failed batch on `jumping` too). Landed-origin failures
            // stay on the landed roster as before. Matched by ENTITY
            // identity: a failed row is re-keyed to the uuid it was
            // about to be inserted under (fleet_insertion.ts), so the
            // roster uuid it came from is no longer on it.
            const lostEntities = new Set(lostEscorts.map(row => row.entity));
            fleet.jumping.push(...inserted.failed.filter(
                row => lostEntities.has(row.entity)));
            fleet.landed.push(...inserted.failed.filter(
                row => !lostEntities.has(row.entity)));
            // THE LOST-FIGHTER REFUND AT A LIFT-OFF (issue #258): the
            // same moment as the lost-escort retry above. The player's
            // own bays are credited now; a hired carrier's when the
            // carrier is back — in this batch, still in flight, or by
            // the flush that puts a failed one down (hence after the
            // roster pushes above). The fleet is IN by now, so a refund
            // that rejects must not reach the catch below, which puts
            // back a fleet that never went in: it is logged, and the
            // launch stands.
            try {
                await refundLostFighters(fleetContext(runtime), bridge,
                    world, docked.uuid, inserted.reinserted);
            } catch (e) {
                if (e instanceof SimulationBridgeClosedError) {
                    throw e;
                }
                console.warn('Lost-fighter refund failed at lift-off:', e);
            }
        } catch (e) {
            // The launch rejected before the fleet went in: the restock,
            // a hull's data, or the player's own insertion (after which
            // nothing else can reject). Everything goes back where it was
            // — the escorts to the landed roster, the lost retry to the
            // lost roster (so the retry stays un-restocked), the hires
            // onto the docked entity — with the state still `landed` and
            // `launching` (issue #31). Before this, the re-run found an
            // empty roster and a popped hire list: the fleet was gone
            // from the session and from the next save.
            fleet.landed.push(...returningEscorts);
            fleet.lost.push(...lostEscorts);
            restorePendingHires(launching, pendingEscorts);
            // ...and the auto-aborted missions' queued ships, which the
            // mission-ship preparation took off the hull to spawn once.
            restoreAutoAbortShips(launching);
            fleet.releaseHold(hold);
            // A transition that took the bridge away (a teardown, a
            // resync) is not a failed launch: the pump treats it as the
            // frame's end, and nothing is counted.
            const now = state.state;
            if (e instanceof SimulationBridgeClosedError
                || liveSystem(now) !== live
                || now.kind !== 'landed'
                || now.launching !== launching) {
                throw e;
            }
            const failures = (launchRetries.get(docked)?.failures ?? 0) + 1;
            if (failures < LAUNCH_ATTEMPTS) {
                // Tried again after a pause (LAUNCH_ATTEMPTS); the pump
                // logs this one.
                launchRetries.set(docked, {
                    failures,
                    wait: LAUNCH_RETRY_WAIT_FRAMES[Math.min(failures,
                        LAUNCH_RETRY_WAIT_FRAMES.length) - 1],
                });
                throw e;
            }
            // GIVEN UP: back to the pad, and say so. The hull the Leave
            // committed is the one that stays docked (it is what the
            // handle already names unless a trade's swap was missed).
            launchRetries.delete(docked);
            console.error(`The lift-off failed ${failures} times; the ship `
                + 'stays docked and the spaceport reopens:', e);
            swapDockedShip(now, launching);
            state.apply(abandonLaunch);
            openSpaceport(runtime, live, docked, LAUNCH_FAILED_NOTICE);
            return;
        }
        fleet.releaseHold(hold);
        launchRetries.delete(docked);
        if (launching.components.has(PlayerShipSelector)) {
            window.myShip = launching;
        }
        current = state.apply(launched);
    }
    // Hypergate docking, mirroring the spaceport dock above: remove the
    // landed ship from the sim and open the hypergate map.
    if (current.kind === 'gateLanding') {
        const { ship } = current;
        await bridge.removeEntity(ship.uuid);
        // Docking at a gate drops the target too — same rule, and the
        // ship either transits (new world) or lifts back off.
        clearTargetsOnLanding(ship.entity);
        world.emit(OpenGateMapEvent, {
            gateSpob: ship.planetId,
            systemId: live.systemId,
            ship: ship.entity,
        });
        current = state.apply(dockAtGate);
    }
    // The map closed without a destination: lift back off from the gate
    // into the origin system (nothing strands the ship).
    if (current.kind === 'gateMap' && current.launching) {
        const launching = current.launching;
        const docked = current.ship;
        // Any escorts that had already landed also lift off here, exactly
        // as at a spaceport — otherwise a roster captured before the gate
        // dock would be stranded out of the world.
        // What this lift-off has taken, where a save can find it while it
        // awaits, as at the spaceport launch above (issue #468: a save in
        // between used to write no escorts). Filled inside the try, so the
        // catch finds whatever was taken so far.
        const hold = fleet.holdForLaunch(docked.uuid, []);
        let gateEscorts: CarriedEscort[] = [];
        let gateLost: CarriedEscort[] = [];
        try {
            gateEscorts = await fleet.takeLandedEscortsRestocked(docked.uuid,
                gameData, hold);
            // THE LOST-ESCORT RETRY AT A LIFT-OFF (issue #257): the same
            // take the spaceport launch makes — a gate lift-off puts the
            // fleet back into the world it docked from, which is the
            // same-system land-and-lift-off the ruling names.
            // Un-restocked, like there.
            gateLost = fleet.takeLost(docked.uuid,
                gateEscorts.map(escort => escort.uuid),
                [...gateEscorts.map(escort => escort.entity),
                    ...world.entities.values()]);
            hold.escorts.push(...gateLost);
            if (gateLost.length > 0) {
                console.info(`Respawning ${gateLost.length} escort(s) that `
                    + 'were lost without being destroyed.');
            }
            const gateBaseSlot = fleet.nextClientSlot(world, docked.uuid);
            // Mission ships despawned while gate-docked; respawn them with
            // the lift-off (same shape as the spaceport launch above).
            const gateMissionShips = await prepareMissionShips(gameData,
                launching, docked.uuid, live.systemId,
                gateBaseSlot + gateEscorts.length + gateLost.length, world);
            hold.autoAbortShips = autoAbortShipsTakenFrom(launching);
            fleet.noteSlotsUsed(docked.uuid,
                gateBaseSlot + gateEscorts.length + gateLost.length);
            // The same insertion sequence as the spaceport launch, with
            // the lost retry riding at the back of the carried batch.
            const inserted = await insertPlayerAndFleet({
                bridge, playerUuid: docked.uuid, player: launching,
                escorts: [...gateEscorts, ...gateLost],
                missionShips: gateMissionShips,
                ownerUuid: communicator.uuid ?? undefined,
                baseSlot: gateBaseSlot, mintUuid: v4,
                liveFollowers: await liveFormationMembers(world, docked.uuid,
                    id => gameData.data.Ship.get(id)),
                getShip: id => gameData.data.Ship.get(id),
                onEscortsPlaced: placed => fleet.rekeyHold(hold, placed),
            });
            // Failed insertions by origin, as at the spaceport launch
            // above: lost-origin escorts to the jump roster (un-restocked
            // flush), landed-origin ones to the landed roster. Matched by
            // ENTITY identity — a failed row is re-keyed to the uuid it
            // was about to be inserted under (fleet_insertion.ts).
            const gateLostEntities = new Set(gateLost.map(row => row.entity));
            fleet.jumping.push(...inserted.failed.filter(
                row => gateLostEntities.has(row.entity)));
            fleet.landed.push(...inserted.failed.filter(
                row => !gateLostEntities.has(row.entity)));
            // The lost-fighter refund, as at the spaceport launch above.
            await refundLostFighters(fleetContext(runtime), bridge, world,
                docked.uuid, inserted.reinserted);
        } catch (e) {
            // Same failure policy as the spaceport launch above: each half
            // back to the roster it came from (a restock that rejected has
            // put its batch back itself, and left these empty), and the
            // auto-aborted missions' queue back on the hull.
            fleet.landed.push(...gateEscorts);
            fleet.lost.push(...gateLost);
            restoreAutoAbortShips(launching);
            fleet.releaseHold(hold);
            throw e;
        }
        fleet.releaseHold(hold);
        if (launching.components.has(PlayerShipSelector)) {
            window.myShip = launching;
        }
        state.apply(gateLaunched);
    }
}
