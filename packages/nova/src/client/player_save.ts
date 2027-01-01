/**
 * ============================================================================
 * Saving the local player, and the pilot-history checkpoints
 * ============================================================================
 *
 * The save is a pure READ of where the player is: the docked or
 * launching entity while the player is out of the simulation (it carries
 * everything the venues committed), else the display world's player
 * entity (which mirrors the simulation). Which of those applies is a
 * question for the client state machine (client/client_state.ts): the
 * handle chain browser.ts used to walk — `pendingLaunchedShip ??
 * pendingGateLaunch ?? dockedShip?.entity ?? gateDockedShip?.entity ??
 * ...` — had already missed the gate handles once (issue #69), and the
 * selectors here cannot miss a variant the compiler knows about.
 *
 * Checkpoints (title/pilot_history.ts) are recorded on every departure by
 * the landed UI's requests, and in flight by comparing each periodic save
 * against the newest checkpoint (a capture, a mission accepted from a
 * ship). Client-local: the simulation is never involved.
 */
import type { Entity } from 'nova_ecs/entity';
import type { World } from 'nova_ecs/world';
import type { ControlBitPair, ControlBitResolver } from '../nova_plugin/ncb/index.js';
import { displayName } from '../nova_plugin/core/index.js';
import {
    decodeSave, encodeSave, extractSaveData, extractSavedEscorts,
    getActiveSaveKey, resetSave, SaveData, writeSave,
} from '../nova_plugin/pilot/index.js';
import {
    CheckpointRequest, checkpointRequests, describeFlightChanges,
} from '../spaceport/checkpoint_requests.js';
import { MissionUniverse } from '../spaceport/mission_universe.js';
import type { JsonValue } from '../title/json_patch.js';
import {
    isSalvageMarker, latestState, loadHistory, recordCheckpoint,
} from '../title/pilot_history.js';
import { touchPilotBySaveKey } from '../title/pilot_registry.js';
import {
    activeSystemId, ClientStateSlot, dockedShip, launchingEntity, liveSystem,
} from './client_state.js';
import { FleetLedger, getPlayerShipEntity, localPlayerShipUuid } from './fleet_ledger.js';
import type { SimulationGameData } from './gamedata/simulation_game_data.js';

/**
 * The control-bit namespace resolver for the plug-in set the SERVER
 * loaded, and the saved bits it could not represent (their plug-in is
 * not loaded here). Set once per game session from the save it restored;
 * the save writes bits as (namespace, bit) pairs through the resolver
 * and carries the parked pairs along unchanged, so a pilot's progress in
 * a plug-in survives a stint on a server without it
 * (nova_plugin/ncb/control_bit_namespaces.ts).
 */
export interface ControlBitContext {
    readonly resolver: ControlBitResolver;
    parked: ControlBitPair[];
}

const SAVE_INTERVAL_MS = 10_000;

export class PlayerPersistence {
    /** See ControlBitContext. Undefined until a session has restored a save. */
    controlBits: ControlBitContext | undefined;
    /**
     * The save at the ACTIVE pilot's newest checkpoint, as this session
     * last saw it: the baseline the in-flight change detector compares
     * against. Loaded from the stored history on game entry, then
     * tracked in memory as checkpoints are recorded (so no history fold
     * per periodic save).
     */
    private lastCheckpointData: SaveData | undefined;
    private checkpointRecorderInstalled = false;
    /**
     * The pilot's game has ended in flight (a death with "Respawn after
     * death" off, client/player_death.ts): nothing is saved or
     * checkpointed from then on, so the pilot stays exactly as its last
     * save left it, as the original's file does (reference "The player's
     * death (death)"); from the hit until the death is certain, the
     * {@link deathHold} keeps saves off. Cleared when the next session
     * starts.
     */
    private gameOver = false;
    /**
     * Saves held while the local ship MAY be in its death sequence with
     * "Respawn after death" off (client/player_death.ts): from the killing
     * hit until `holding` says the state shows otherwise. A HOLD, not a
     * latch (issue #428): the hit can be a prediction that a rollback takes
     * back, and the display then hears no event saying so, only state.
     * Dropped when `world` is no longer the live system's.
     */
    private deathHold: { world: World, holding: () => boolean } | undefined;
    private saveTriggersInstalled = false;
    /**
     * Puts what the live system's entry already stepped into its display
     * world, now instead of on the next ticker frame
     * (FramePump.takeUpArrival). Set by the session while it runs.
     */
    arrivalTaker: (() => void) | undefined;

    constructor(private readonly state: ClientStateSlot,
        private readonly fleet: FleetLedger,
        private readonly gameData: SimulationGameData) { }

    /**
     * The uuid the local player's escorts are filed under, wherever the
     * player currently is. It is the same uuid across a landing (the
     * docked handle keeps the ship's in-world uuid), which is exactly why
     * the rosters can be keyed by it while the player is out of the world.
     *
     * Undefined only in the narrow windows between states (mid-relaunch,
     * mid-jump). Callers must treat that as "don't know", never as "no
     * escorts": in multiplayer the rosters can hold other peers' entries,
     * and saving those would hand this pilot someone else's ships.
     */
    localPlayerUuid(): string | undefined {
        const state = this.state.state;
        const docked = dockedShip(state);
        if (docked) {
            return docked.uuid;
        }
        const world = liveSystem(state)?.world;
        return world ? localPlayerShipUuid(world) : undefined;
    }

    /**
     * The save payload for the local player right now: `entity` when
     * given (a venue's just-committed docked ship, see
     * checkpoint_requests.ts), else the player entity this client
     * currently holds. Undefined if there's no player ship yet (mid-jump)
     * or nothing meaningful to persist.
     */
    buildSaveData(entity?: Entity): SaveData | undefined {
        const state = this.state.state;
        const live = liveSystem(state);
        if (!live) {
            return undefined;
        }
        // While docked the player entity is out of the display world; the
        // docked/relaunching entity carries the freshest state (mission
        // acceptances, payments, the advanced date). A HYPERGATE dock
        // holds the entity the same way (issue #69).
        const playerShip = entity
            ?? launchingEntity(state)
            ?? dockedShip(state)?.entity
            ?? getPlayerShipEntity(live.world);
        if (!playerShip) {
            return undefined;
        }
        const data = extractSaveData(playerShip, live.systemId,
            this.controlBits
                ? { resolver: this.controlBits.resolver, parked: this.controlBits.parked }
                : undefined);
        if (!data) {
            return undefined;
        }
        // Escorts, as whole serialized entities. Needs the simulation's
        // serializer, which the live system carries. Likewise a player
        // uuid: without one we cannot tell this pilot's escorts from a
        // peer's, and writing none beats writing someone else's (the
        // next save, ~10s later, has one).
        const player = this.localPlayerUuid();
        if (player) {
            data.escorts = extractSavedEscorts(
                this.fleet.escortsToSave(player, live.world), live.serializer);
            if (data.escorts.length > 0) {
                // The player's own uuid goes with them. Restoring re-mints
                // the player, and a fighter launched from the player's
                // OWN bays names it in OwnerComponent/SourceComponent;
                // without this the restored fighter chases a dead uuid
                // and can never dock (see SaveData.playerUuid).
                data.playerUuid = player;
            }
            // The hires a lift-off attempt has popped off the hull and
            // not yet put into the world (FleetLedger's holds, issue
            // #341) are still this pilot's pending hires.
            const held = this.fleet.heldHires(player);
            if (held.length > 0) {
                data.pendingHires = [...data.pendingHires ?? [],
                    ...held.map(({ shipId, cargo }) =>
                        ({ ship: shipId, cargo: [...cargo] }))];
            }
            // Likewise the auto-aborted missions' queued ships a lift-off
            // attempt took off the hull to spawn (issue #468): still queued
            // until the attempt ends. Only when the hull has no queue of its
            // own: a failed attempt puts the same queue back on the hull.
            const heldShips = this.fleet.heldAutoAbortShips(player);
            if (heldShips.length > 0 && data.autoAbortShips.length === 0) {
                data.autoAbortShips = heldShips.map(batch => ({
                    ...batch,
                    shipObjective: {
                        ...batch.shipObjective,
                        live: new Map(batch.shipObjective.live),
                    },
                }));
            }
        }
        return data;
    }

    /**
     * A system is published one ticker frame before its display world is
     * given the frames that bring the player's ship in. A save in between
     * (the page closing right at an arrival cannot wait for a frame) takes
     * them up first, or it would find no ship and leave the save from
     * before the journey standing (#523).
     */
    takeUpArrival(): void {
        try {
            this.arrivalTaker?.();
        } catch (e) {
            console.warn('Failed to take up an arrival before a save:', e);
        }
    }

    /**
     * Serializes the local player's current state to the client storage. No-op
     * with nothing to persist. In flight, also notices state changes the
     * SIMULATION made since the last checkpoint — a capture, a mission
     * accepted from a ship — and records a checkpoint for them.
     *
     * Returns whether a save was written. Nothing is written unless the
     * client holds a player ship in a LIVE system, which is what keeps a
     * broken moment from overwriting a good save: mid-jump, stranded, or
     * frozen after a failed resync (the `desynced` state, #333 — whose
     * system is deliberately not live) the stored save stands, so the
     * periodic and pagehide saves cannot replace it either.
     */
    saveNow(): boolean {
        // (First: its frames can bring the ship's death, which holds saves.)
        this.takeUpArrival();
        if (this.savesHeld()) {
            return false;
        }
        const data = this.buildSaveData();
        if (!data) {
            return false;
        }
        writeSave(data);
        // Every save stamps the pilot as used: the Open Pilot list is
        // sorted by recency (title/pilot_registry.ts pilotRecency).
        touchPilotBySaveKey(getActiveSaveKey());
        this.noticeFlightChanges(data);
        return true;
    }

    /**
     * Stops every save and checkpoint for the rest of this session: the
     * pilot died for good (see {@link gameOver}). The exit to the title
     * then writes nothing either.
     */
    endGame(): void {
        this.gameOver = true;
    }

    /** Whether {@link endGame} has stopped this session's saves. */
    get gameEnded(): boolean {
        return this.gameOver;
    }

    /**
     * Holds every save and checkpoint while `holding()` is true: the local
     * ship in `world` took what may be a killing hit (see
     * {@link deathHold}). Replaces any earlier hold.
     */
    holdSavesForDeath(world: World, holding: () => boolean): void {
        this.deathHold = { world, holding };
    }

    /**
     * Whether saves are stopped right now: the game ended, or a death hold
     * whose world is still live says to hold. A hold that no longer holds
     * is dropped here, the next save's check being the moment the state
     * is read.
     */
    private savesHeld(): boolean {
        if (this.gameOver) {
            return true;
        }
        const hold = this.deathHold;
        if (hold === undefined) {
            return false;
        }
        if (liveSystem(this.state.state)?.world === hold.world
            && hold.holding()) {
            return true;
        }
        this.deathHold = undefined;
        return false;
    }

    /** A new session: saves run again (see {@link gameOver}). */
    resumeSaving(): void {
        this.gameOver = false;
        this.deathHold = undefined;
    }

    /** Seeds the in-flight change baseline from the stored history. */
    loadCheckpointBaseline(): void {
        const history = loadHistory(getActiveSaveKey());
        // What a damaged history can still give is older than the save.
        const newest = isSalvageMarker(history?.checkpoints.at(-1))
            ? undefined : latestState(history);
        this.lastCheckpointData = newest === undefined
            ? undefined : decodeSave(JSON.stringify(newest));
    }

    /**
     * Moves the in-flight change baseline onto the hull the session
     * actually started in. A Load Anyway (#131) records the save as it
     * was — naming the missing plug-in's ship — as the newest checkpoint,
     * then flies a substitute; without this the first periodic save would
     * read the substitution as a capture ("Captured Shuttle").
     */
    rebaseCheckpointShip(ship: string): void {
        if (this.lastCheckpointData) {
            this.lastCheckpointData = { ...this.lastCheckpointData, ship };
        }
    }

    /**
     * Records a checkpoint of the player's state for the active pilot:
     * writes the save from the requested entity (so save and checkpoint
     * agree) and appends the checkpoint to the pilot's history. Skipped
     * when there is nothing to snapshot (mid-jump, no player yet).
     */
    recordCheckpointNow(request: CheckpointRequest): void {
        if (this.savesHeld()) {
            return;
        }
        // Mid-jump the player is in no world and its escorts are on the
        // jump roster under no known player uuid; a snapshot then would
        // silently drop them, so wait for the next depart / periodic
        // detection instead.
        if (!this.localPlayerUuid()) {
            return;
        }
        const data = this.buildSaveData(request.entity);
        if (!data) {
            return;
        }
        writeSave(data);
        touchPilotBySaveKey(getActiveSaveKey());
        let envelope: JsonValue;
        try {
            envelope = JSON.parse(encodeSave(data)) as JsonValue;
        } catch (e) {
            console.warn('Failed to encode the save for a checkpoint:', e);
            return;
        }
        const state = this.state.state;
        const stellar = request.stellar ?? dockedShip(state)?.planetId;
        const system = activeSystemId(state);
        try {
            recordCheckpoint(getActiveSaveKey(), envelope, {
                label: request.label,
                kind: request.kind,
                date: { ...data.date },
                ...(system ? { system } : {}),
                ...(stellar ? { stellar } : {}),
                at: Date.now(),
            });
            this.lastCheckpointData = data;
        } catch (e) {
            console.warn('Failed to record a checkpoint:', e);
        }
    }

    /**
     * The in-flight half of checkpoint recording: nothing landed
     * announces a boarding capture or a mission accepted from a ship in
     * flight, so the periodic save compares the ship type and mission set
     * against the last checkpoint and records one for whatever changed.
     * Only IN FLIGHT: while docked, the venues announce their own changes
     * (and a just-bought ship lives on a new entity the docked handle
     * does not yet point at).
     */
    private noticeFlightChanges(data: SaveData): void {
        if (this.state.state.kind !== 'inSpace' || !this.lastCheckpointData) {
            return;
        }
        const universe = MissionUniverse.shared(this.gameData);
        const changes = describeFlightChanges(this.lastCheckpointData, data, {
            shipName: id => this.gameData.data.Ship.getCached(id)?.name
                ?.split(';')[0].trim(),
            missionName: id => {
                const name = universe.getMission(id)?.name;
                return name === undefined ? undefined : displayName(name);
            },
        });
        if (changes.length === 0) {
            return;
        }
        // One checkpoint for the batch; the first change names its kind.
        this.recordCheckpointNow({
            label: changes.map(c => c.label).join('; '),
            kind: changes[0].kind,
        });
    }

    /** Subscribes the recorder to the landed UI's checkpoint requests. */
    installCheckpointRecorder(): void {
        if (this.checkpointRecorderInstalled) {
            return;
        }
        this.checkpointRecorderInstalled = true;
        checkpointRequests.subscribe(request => {
            try {
                this.recordCheckpointNow(request);
            } catch (e) {
                console.warn('Checkpoint request failed:', e);
            }
        });
    }

    /**
     * Wires up when the game persists the player's state:
     * - periodically (every ~10s),
     * - when the page is being hidden or unloaded (pagehide / the tab
     *   going to the background), which are more reliable than
     *   beforeunload.
     * Landing at a spaceport also saves; that hook lives on each display
     * world's LandEvent (client/docking.ts).
     */
    installSaveTriggers(): void {
        if (this.saveTriggersInstalled) {
            return;
        }
        this.saveTriggersInstalled = true;
        const saveNow = () => this.saveNow();
        setInterval(saveNow, SAVE_INTERVAL_MS);
        // pagehide fires on navigation away / tab close and is far more
        // reliable than beforeunload (which browsers may skip).
        window.addEventListener('pagehide', saveNow);
        // Save whenever the tab is backgrounded: on mobile this is often
        // the last event before the page is discarded.
        document.addEventListener('visibilitychange', () => {
            if (document.visibilityState === 'hidden') {
                saveNow();
            }
        });
        // Console-callable escape hatches.
        window.novaSaveNow = saveNow;
        window.novaResetSave = () => {
            resetSave();
            console.info('Cleared the saved game. Reload to start fresh.');
        };
    }
}
