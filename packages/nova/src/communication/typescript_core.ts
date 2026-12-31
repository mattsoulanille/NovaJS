import { isLeft } from "fp-ts/lib/Either.js";
import { Entity } from "nova_ecs/entity";
import { MultiplayerData } from "nova_ecs/plugins/multiplayer_plugin";
import { RollbackSimulation } from "nova_ecs/plugins/rollback_plugin";
import { EncodedEntity, SerializerResource } from "nova_ecs/plugins/serializer_plugin";
import {
    restoreWireWorldSnapshot, restoreWorld, snapshotWorld, SnapshotPolicies,
    SnapshotPoliciesResource, wireSnapshotOfSnapshot, WireWorldSnapshot, WorldSnapshot,
} from "nova_ecs/plugins/snapshot_plugin";
import { Time, TimeResource } from "nova_ecs/plugins/time_plugin";
import { World } from "nova_ecs/world";
import { SimulationGameDataInterface } from "../client/gamedata/simulation_game_data.js";
import {
    deriveEntityComponents, stageEncodedComponentsGameData, SystemIdResource,
} from "../nova_plugin/core/index.js";
import { SetStringEffects } from "../nova_plugin/missions/index.js";
import {
    makeNpc, scatterShip, stellarPositions, systemScatterExtent,
} from "../nova_plugin/npc/index.js";
import { leaveRestartedRoom } from "../nova_plugin/pilot/index.js";
import {
    ControlledByComponent, PEER_LOCAL_COMPONENTS,
} from "../nova_plugin/player/index.js";
import { DeathEvent } from "../nova_plugin/ship/index.js";
import { hashSimulationState } from "../nova_plugin/simulation_digest.js";
import {
    loadEntityGameData, loadWeaponsGameData, loadWireSnapshotGameData,
} from "../nova_plugin/spawn/index.js";
import { classifyPeerDeparture } from "./peer_departure.js";
import { entityStamps } from "./peer_identity.js";
import { STATE_HASH_INTERVAL } from "./rollback_protocol.js";
import { SimulationHashes } from "./simulation_bridge_api.js";
import {
    EncodedSimulationBridgeEvent, getRegisteredSimulationBridgeEvents,
} from "./simulation_bridge_events.js";
import {
    CapturedEntity, CoreListener, CoreOptions, CoreStaging, PinnedCheckpoint,
    SimulationCore,
} from "./simulation_core.js";
import { DeltaFrameEncoder, EntityFrame } from "./simulation_frame.js";
import {
    applyInputRecords, InputRecord, loadInputRecordsGameData,
    loadSetStringEffectsGameData,
} from "./simulation_input.js";
import { systemOrderHash } from "./system_order.js";

/**
 * How many recent checkpoint states the peer pins for desync dumps:
 * 32 checkpoints = 1920 ticks (~32s). The window must reach back past
 * the *last matching* checkpoint despite conviction lag (threshold
 * mismatches, settle, reporting, the archive's trailing hash) AND
 * dump-delivery lag — over an internet link, a desyncDumpRequest's
 * reply arrived ~28s after the conviction it answered, and the
 * evidence window had already slid past the origin. Pinned in the
 * rollback ring's cheap structural form; wire-encoded only if a dump
 * is actually sent.
 */
const CHECKPOINT_SNAPSHOT_RETENTION = 32;

function serializerOf(world: World) {
    const serializer = world.resources.get(SerializerResource);
    if (!serializer) {
        throw new Error("Expected serializer resource to exist");
    }
    return serializer;
}

/** Worlds that a core has been made on. */
const taken = new WeakSet<World>();

/**
 * Throws unless `world` can still become what a room's log is played on: at
 * tick 0, and never given to a core, which would have played on it (it may
 * have gone back to tick 0 since). For the world that a host with another
 * core keeps to go on with.
 */
export function assertUnplayed(world: World) {
    const frame = world.resources.get(TimeResource)?.frame ?? 0;
    if (taken.has(world) || frame !== 0) {
        throw new Error('The world that the standard simulation core would take '
            + 'over on is not at its genesis: '
            + (taken.has(world) ? 'another core has it' : `it is at tick ${frame}`));
    }
}

/**
 * The simulation in TypeScript (simulation_core.ts): a World at its genesis,
 * driven by a RollbackSimulation.
 */
export class TypeScriptCore implements SimulationCore {
    readonly refusal = undefined;
    readonly staging: CoreStaging;
    private readonly listener: CoreListener;
    private readonly capacity: number;
    private readonly frameEncoder: DeltaFrameEncoder;
    private rollback: RollbackSimulation<InputRecord[]>;
    /**
     * The tick the rollback driver is currently stepping (its settle
     * tick), set by the driver's beforeStep hook; undefined between
     * steps and after every frame. Stamps events with the tick they
     * belong to — unambiguously, unlike reading TimeResource mid-step
     * (TimeSystem advances it partway through).
     */
    private steppingTick?: number;
    /** Events given to the listener whose data are the world's own time
     * object (fixEventTimes). */
    private liveTimed: EncodedSimulationBridgeEvent[] = [];
    /**
     * The pre-join genesis state. Desync recovery restores it and
     * resimulates the relay's input log — the late-join reconstruction,
     * repurposed.
     */
    private readonly genesis: WorldSnapshot;
    /**
     * Structural snapshots pinned at recent checkpoint ticks, beyond
     * the rollback ring's horizon: evidence for a desync dump. A
     * rollback across a pinned checkpoint re-pins the corrected state,
     * mirroring the hash recompute.
     */
    private readonly checkpointSnapshots = new Map<number, WorldSnapshot>();

    constructor(private readonly world: World,
        simulationGameData: SimulationGameDataInterface,
        { listener, capacity, packProjectiles }: CoreOptions) {
        taken.add(world);
        this.listener = listener;
        this.capacity = capacity;
        this.staging = new TypeScriptStaging(world, simulationGameData);
        this.frameEncoder = new DeltaFrameEncoder({ packProjectiles });
        // Bare test worlds may not have snapshot policies configured.
        if (!world.resources.has(SnapshotPoliciesResource)) {
            world.resources.set(SnapshotPoliciesResource, new SnapshotPolicies());
        }
        this.genesis = snapshotWorld(world);
        this.rollback = this.makeRollback();
        world.events.get(DeathEvent).subscribe(({ entities }) => {
            this.listener.died((entities ?? []).map(target =>
                typeof target === 'string' ? target : target.uuid));
        });
        for (const registration of getRegisteredSimulationBridgeEvents()) {
            world.events.get(registration.event).subscribe(({ data, entities }) => {
                const tick = this.steppingTick;
                if (!this.listener.wantsEvents(tick)) {
                    return;
                }
                const entityUuids = registration.includeEntityUuids
                    ? entities?.map(entity => typeof entity === "string" ? entity : entity.uuid)
                    : undefined;
                const event: EncodedSimulationBridgeEvent = {
                    name: registration.name,
                    data: serializerOf(world).encodeEvent(registration.event, data),
                    ...(tick !== undefined ? { tick } : {}),
                    ...(entityUuids ? { entityUuids } : {}),
                };
                if (event.data === world.resources.get(TimeResource)) {
                    this.liveTimed.push(event);
                }
                this.listener.event(event);
            });
        }
    }

    /**
     * Death events carry the world's TimeResource object, which the next
     * tick advances in place, and a frame of several ticks sends its events
     * after the last. So at the end of a tick each event it emitted gets
     * that tick's time to keep (#483). Not a copy at the emitters: a
     * control-triggered one (self-destruct, a plunder trap) emits before
     * TimeSystem runs, while the simulation handles the event after, and
     * dates the death by it (ShipZeroArmorSystem).
     */
    private fixEventTimes() {
        if (this.liveTimed.length === 0) {
            return;
        }
        const time = this.world.resources.get(TimeResource);
        for (const event of this.liveTimed) {
            if (event.data === time) {
                event.data = { ...time };
            }
        }
        this.liveTimed = [];
    }

    private makeRollback(): RollbackSimulation<InputRecord[]> {
        return new RollbackSimulation<InputRecord[]>(this.world, {
            applyInputs: applyInputRecords,
            complete: deriveEntityComponents,
            // Stamps bridge events with the tick being stepped
            // (fires for live, resimulated and fast-forwarded ticks
            // alike, before the tick's inputs are applied, so input-
            // application emissions are stamped too).
            beforeStep: tick => { this.steppingTick = tick; },
            capacity: this.capacity,
            // Fires on resimulated ticks too, so a rollback across a
            // pending checkpoint recomputes its hash from the
            // corrected state.
            onStep: tick => {
                this.fixEventTimes();
                if (tick > 0 && tick % STATE_HASH_INTERVAL === 0) {
                    // The SIMULATION digest (entities + time, RNG and
                    // id counter), so a resource divergence is caught
                    // here rather than once it reaches an entity (#398).
                    this.listener.checkpoint(tick,
                        hashSimulationState(this.world).hash);
                    const snapshot = this.rollback.snapshotAt(tick);
                    if (snapshot) {
                        this.checkpointSnapshots.set(tick, snapshot);
                        for (const old of this.checkpointSnapshots.keys()) {
                            if (old <= tick - STATE_HASH_INTERVAL
                                * CHECKPOINT_SNAPSHOT_RETENTION) {
                                this.checkpointSnapshots.delete(old);
                            }
                        }
                    }
                }
            },
        });
    }

    get systemId() {
        return this.world.resources.get(SystemIdResource);
    }

    get systemOrder() {
        return systemOrderHash(this.world.systemNames);
    }

    restoreGenesis() {
        restoreWorld(this.world, this.genesis, deriveEntityComponents);
        this.rollback = this.makeRollback();
        this.steppingTick = undefined;
        // The pinned states describe the abandoned timeline.
        this.checkpointSnapshots.clear();
    }

    restoreBaseline(snapshot: WireWorldSnapshot) {
        restoreWireWorldSnapshot(this.world, snapshot, deriveEntityComponents);
        // The rollback driver's history belongs to the pre-restore
        // timeline; start fresh from the baseline.
        this.rollback = this.makeRollback();
    }

    settled() {
        // (The ring's length bounds what is kept.)
    }

    get tick() {
        return this.rollback.tick;
    }

    get earliestTick() {
        return this.rollback.earliestTick;
    }

    getInputs(tick: number) {
        return this.rollback.getInputs(tick);
    }

    setInputs(tick: number, records: InputRecord[]) {
        this.rollback.setInputs(tick, records);
    }

    step() {
        this.rollback.step();
    }

    rollbackTo(tick: number) {
        return this.rollback.rollbackTo(tick);
    }

    rewindTo(tick: number) {
        const rewound = this.rollback.rewindTo(tick);
        if (rewound) {
            this.steppingTick = undefined;
            for (const pinned of this.checkpointSnapshots.keys()) {
                if (pinned > tick) {
                    this.checkpointSnapshots.delete(pinned);
                }
            }
        }
        return rewound;
    }

    async fastForward(tick: number, yieldEvery?: number) {
        await this.rollback.fastForward(tick, yieldEvery);
        this.steppingTick = undefined;
        this.liveTimed = [];
    }

    get time(): Time | undefined {
        const time = this.world.resources.get(TimeResource);
        return time && { ...time };
    }

    get entityCount() {
        return this.world.entities.size;
    }

    hashes(): SimulationHashes {
        const hashed = hashSimulationState(this.world);
        return {
            tick: this.tick,
            hash: hashed.hash,
            entities: [...hashed.entities],
            resources: [...hashed.resources],
        };
    }

    stampsOf(uuid: string) {
        const entity = this.world.entities.get(uuid);
        return entity && entityStamps(entity);
    }

    captureOwnFleet(peerIds: ReadonlySet<string>): Map<string, CapturedEntity> {
        const fleet = new Map<string, CapturedEntity>();
        const serializer = this.world.resources.get(SerializerResource);
        if (!serializer || peerIds.size === 0) {
            return fleet;
        }
        const fleetUuids = new Set(classifyPeerDeparture(this.world.entities,
            id => peerIds.has(id)).fleet);
        const own = [...this.world.entities].filter(([uuid, entity]) =>
            uuid !== 'singleton'
            && entityStamps(entity).some(id => peerIds.has(id)));
        const controlled = (entity: Entity) =>
            entity.components.has(ControlledByComponent) ? 0 : 1;
        own.sort(([a, entityA], [b, entityB]) =>
            controlled(entityA) - controlled(entityB)
            || (a < b ? -1 : a > b ? 1 : 0));
        for (const [uuid, entity] of own) {
            const encoded = structuredClone(serializer.encode(entity));
            fleet.set(uuid, {
                entity: {
                    ...encoded,
                    components: encoded.components.filter(
                        ([name]) => !PEER_LOCAL_COMPONENTS.has(name)),
                },
                fleet: fleetUuids.has(uuid),
                leftAt: this.world.resources.get(TimeResource)?.time,
            });
        }
        return fleet;
    }

    checkpoints(): PinnedCheckpoint[] {
        return [...this.checkpointSnapshots]
            .sort(([a], [b]) => a - b)
            .map(([tick, snapshot]) => ({
                tick,
                entityCount: snapshot.entities.length,
                encode: () => wireSnapshotOfSnapshot(this.world, snapshot),
            }));
    }

    frame(): EntityFrame {
        // So that a stray between-steps emission is never stamped with —
        // and dropped for — a tick it did not belong to.
        this.steppingTick = undefined;
        return this.frameEncoder.encode(this.world, serializerOf(this.world));
    }

    resetFrames() {
        this.frameEncoder.reset();
    }

    displayed() {
        return this.frameEncoder.sentUuids();
    }

    close() {
        // (Nothing but memory of its own, which goes with it.)
    }
}

/** Staging into the caches of the game data that `world` uses. */
export class TypeScriptStaging implements CoreStaging {
    constructor(private readonly world: World,
        private readonly simulationGameData: SimulationGameDataInterface) { }

    baseline(snapshot: WireWorldSnapshot) {
        return loadWireSnapshotGameData(this.world, snapshot);
    }

    records(records: InputRecord[]) {
        return loadInputRecordsGameData(this.world, records);
    }

    async entities(encoded: EncodedEntity[], what: string) {
        // The entities' game-data references (ShipData & co., see
        // core/game_data_ref.ts) resolve during the decode: stage them
        // in THIS world's cache first — the display side warming its
        // own does not warm the worker's.
        await stageEncodedComponentsGameData(this.simulationGameData,
            encoded.map(entity => entity.components));
        const serializer = serializerOf(this.world);
        const entities = encoded.map(entity => {
            const decoded = serializer.decode(entity);
            if (isLeft(decoded)) {
                throw new Error(`Failed to decode ${what}: `
                    + serializer.describeDecodeFailure(entity, decoded.left));
            }
            return decoded.right;
        });
        // Their closures load together (#368).
        await Promise.all(entities.map(
            entity => loadEntityGameData(this.world, entity)));
    }

    setString(effects: SetStringEffects) {
        return loadSetStringEffectsGameData(this.world, effects);
    }

    weapons(ids: string[]) {
        return loadWeaponsGameData(this.world, ids);
    }

    offOldClock(entity: EncodedEntity, leftAt: number | undefined): EncodedEntity {
        const serializer = serializerOf(this.world);
        const decoded = serializer.decode(structuredClone(entity));
        if (isLeft(decoded)) {
            return entity;
        }
        leaveRestartedRoom(decoded.right, leftAt);
        return serializer.encode(decoded.right);
    }

    async npcs(shipIds: readonly string[], scattered: boolean,
        owner: () => string): Promise<EncodedEntity[]> {
        // (scatter_spawn.ts: the stellars' box plus a margin.)
        const extent = scattered
            ? systemScatterExtent(stellarPositions(this.world)) : undefined;
        const npcs = await Promise.all(shipIds.map(async shipId => {
            // Load through this world's own game data: the display side
            // warming its cache does not warm the worker's cache.
            const shipData = await this.simulationGameData.data.Ship.get(shipId);
            if (!shipData) {
                throw new Error(`Failed to load ship ${shipId} for NPC spawn`);
            }
            const npc = makeNpc(shipData);
            if (extent) {
                scatterShip(npc, extent, Math.random);
            }
            await loadEntityGameData(this.world, npc);
            return npc;
        }));
        const peer = owner();
        return npcs.map(npc => {
            npc.components.set(MultiplayerData, { owner: peer });
            return structuredClone(serializerOf(this.world).encode(npc));
        });
    }
}
