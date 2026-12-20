import * as t from 'io-ts';
import { Entities, UUID } from 'nova_ecs/arg_types';
import { Entity } from "nova_ecs/entity";
import { EcsEvent } from 'nova_ecs/events';
import { Plugin } from "nova_ecs/plugin";
import { CommunicatorResource, MultiplayerData } from "nova_ecs/plugins/multiplayer_plugin";
import { EncodedEntity } from "nova_ecs/plugins/serializer_plugin";
import { Query } from 'nova_ecs/query';
import { Resource } from 'nova_ecs/resource';
import { System } from 'nova_ecs/system';
import { SingletonComponent } from 'nova_ecs/world';
import { Subscription } from 'rxjs';
import { hashSimulationState } from "./simulation_digest.js";
import { TimeResource } from "nova_ecs/plugins/time_plugin";
import {
    DirectSignalAllowance, mintRoomSeed, RelayInputAllowance, RollbackRelay,
} from "../communication/rollback_relay.js";
import { RoomArchive } from "../communication/room_archive.js";
import type { DesyncRecorder } from "../server/desync_recorder.js";
import { DEFAULT_ROOM_RULES, RoomRules, SimulationGameDataResource } from "./core/index.js";
import type { DataDeclaration } from "../communication/rollback_protocol.js";
import { warnThrottled } from "../common/log_throttle.js";
import { makeSystem } from './make_system.js';
import { MultiRoomResource, SystemComponent } from "./nova_plugin.js";

export const PlayerData = t.intersection([
    t.type({
        uuid: t.string,
    }),
    t.partial({
        system: t.string,
        ship: EncodedEntity,
    })
]);
export type PlayerData = t.TypeOf<typeof PlayerData>;

const RemovedPeerEvent = new EcsEvent<string>('RemovedPeerEvent');

/**
 * How the server seeds a room it opens (#140, spawn/spawn_bits.ts): by
 * default a fresh seed per room instance (mintRoomSeed). server.ts sets
 * it from NOVA_ROOM_SEED (parseRoomSeedSetting) for reproducible runs; a
 * provider that returns undefined opens UNSEEDED rooms, whose worlds keep
 * the fixed genesis population exactly as before the room seed existed.
 */
export const RoomSeedResource = new Resource<() => number | undefined>('RoomSeed');

/**
 * The rules the server opens every room with (core/room_rules.ts):
 * server.ts reads them from settings/server.json `roomRules` and the
 * NOVA_ROOM_LIMITS / NOVA_ROOM_WORMHOLES overrides. Unset, rooms run
 * DEFAULT_ROOM_RULES.
 */
export const RoomRulesResource = new Resource<RoomRules>('RoomRulesSetting');

/**
 * NOVA_ROOM_SEED: unset = a fresh seed per room (the game); `off` =
 * unseeded rooms (the fixed system-id genesis); a non-negative integer =
 * that seed for every room (the same population on every visit, still
 * under the entrant's bits).
 */
export function parseRoomSeedSetting(setting: string | undefined):
    () => number | undefined {
    if (setting === undefined || setting === '') {
        return mintRoomSeed;
    }
    if (setting === 'off') {
        return () => undefined;
    }
    const seed = Number(setting);
    if (!Number.isSafeInteger(seed) || seed < 0) {
        throw new Error(`NOVA_ROOM_SEED must be unset, 'off' or a `
            + `non-negative integer, not '${setting}'`);
    }
    return () => seed >>> 0;
}

export const ManageClientsSystem = new System({
    name: 'ManageClients',
    events: [RemovedPeerEvent],
    args: [RemovedPeerEvent, new Query([MultiplayerData, UUID] as const),
        Entities, SingletonComponent] as const,
    step: (removedPeer, multiplayerEntities, entities) => {
        // Remove entities of peers who have disconnected. Tracker issue:
        // keep them for a reconnecting peer instead.
        for (const [multiplayerData, uuid] of multiplayerEntities) {
            if (multiplayerData.owner === removedPeer) {
                entities.delete(uuid);
            }
        }
    }
});

const LeaveSubscription = new Resource<Subscription>('LeaveSubscription');

const ServerSystemPlugin: Plugin = {
    name: 'ServerSystemPlugin',
    build(world) {
        const communicator = world.resources.get(CommunicatorResource);
        if (!communicator) {
            throw new Error('Expected CommunicatorResource to exist');
        }
        world.addSystem(ManageClientsSystem);
        const subscription = communicator.peers.leave.subscribe(peer => {
            console.log(`${peer} left`);
            world.emit(RemovedPeerEvent, peer);
        });
        world.resources.set(LeaveSubscription, subscription);
    },
    remove(world) {
        world.resources.get(LeaveSubscription)?.unsubscribe();
    }
}

/**
 * The game data the server's own files are (bring-your-own data,
 * docs/byo_data.md): every room the server ARCHIVES simulates these
 * files, so the relay pins those rooms to them (rollback_relay.ts data
 * gate). Absent: rooms are pinned only by their first joiner.
 */
export const ServerDataResource = new Resource<DataDeclaration>('ServerData');

/**
 * The per-socket `inputs` rate/size allowance (#473), shared with
 * `SocketChannelServer` when `server.ts` creates one so pre-decode socket
 * drops and relay-side drops draw from the same per-socket bucket.
 */
export const InputAllowanceResource =
    new Resource<RelayInputAllowance>('InputAllowance');

/**
 * The black-box desync recorder (server/desync_recorder.ts, node only):
 * server.ts makes one. The browser's offline relay (client/byo/
 * local_relay.ts) runs this plugin without one.
 */
export const DesyncRecorderResource = new Resource<
    Pick<DesyncRecorder, 'recordDesync' | 'recordClientDump'>>('DesyncRecorder');

/**
 * What the relay knows about its rooms, for the HTTP side (server.ts's
 * /roomData route): the game data a room is pinned to, so a client can
 * check before it enters.
 */
export class RelayRegistry {
    private readonly relays = new Map<string, RollbackRelay>();
    private readonly pinned = new Map<string, DataDeclaration>();
    /**
     * The data `room` runs, if it is pinned: by the server (a room it
     * archives, pinned to its own files even while empty) or by the
     * players in it (its first joiner's files).
     */
    roomData(room: string): (DataDeclaration & { pinnedBy: 'server' | 'players' }) | undefined {
        const server = this.pinned.get(room);
        if (server) {
            return { ...server, pinnedBy: 'server' };
        }
        const players = this.relays.get(room)?.roomDataDeclaration;
        return players ? { ...players, pinnedBy: 'players' } : undefined;
    }
    /** @internal ServerPlugin's bookkeeping. */
    setRelay(room: string, relay: RollbackRelay | undefined) {
        if (relay) {
            this.relays.set(room, relay);
        } else {
            this.relays.delete(room);
        }
    }
    /** @internal A room pinned to the server's data even while empty. */
    pin(room: string, data: DataDeclaration) {
        this.pinned.set(room, data);
    }
    get openRooms(): number {
        return this.relays.size;
    }
}
export const RelayRegistryResource = new Resource<RelayRegistry>('RelayRegistry');

/**
 * Rooms the relay opens on demand (any name a peer enters that is not one
 * of the server's own systems) are capped, and their names bounded, so a
 * client cannot make the server hold unbounded rooms.
 */
export const MAX_ON_DEMAND_ROOMS = 4096;
export function isOnDemandRoomName(name: string): boolean {
    return name.length > 0 && name.length <= 200 && !/[\0\n\r]/.test(name);
}

export const ServerPlugin: Plugin = {
    name: 'Server',
    async build(world) {
        // Optional since bring-your-own data (docs/byo_data.md): a
        // relay-only server (NOVA_BYO_ONLY) has no game data, archives
        // nothing, and opens every room on demand.
        const gameData = world.resources.get(SimulationGameDataResource);
        const multiRoom = world.resources.get(MultiRoomResource);
        if (!multiRoom) {
            throw new Error('MultiRoomResource must exist');
        }
        const serverData = world.resources.get(ServerDataResource);
        let registry = world.resources.get(RelayRegistryResource);
        if (!registry) {
            registry = new RelayRegistry();
            world.resources.set(RelayRegistryResource, registry);
        }
        const relayRegistry = registry;

        // Rooms are pure input exchanges: the server is not a
        // simulation *authority* for them. Each active room gets a
        // RollbackRelay (input relay, tick clock, input archive) plus a
        // RoomArchive: a trailing sim of the room's deterministic
        // world, wire-snapshotted periodically so joiners reconstruct
        // from a recent baseline plus the log tail rather than
        // replaying from genesis. A room opened on demand (not one of
        // the server's systems, or a server without data) has no
        // archive: joiners replay its log from genesis, and state
        // hashes are compared among the peers alone.
        const roomSeed = world.resources.get(RoomSeedResource) ?? mintRoomSeed;
        const roomRules = world.resources.get(RoomRulesResource)
            ?? DEFAULT_ROOM_RULES;
        const relays = new Map<string, RollbackRelay>();
        // One allowance of connection setup messages (#420) and `inputs`
        // records (#473) per socket, whatever rooms it is in or returns to.
        const directSignalAllowance = new DirectSignalAllowance();
        const inputAllowance = world.resources.get(InputAllowanceResource)
            ?? new RelayInputAllowance();
        multiRoom.peerDisconnected.subscribe(peer => {
            directSignalAllowance.forget(peer);
            inputAllowance.forget(peer);
        });
        const archives = new Map<string, RoomArchive>();
        // The black-box recorder: every desync conviction becomes a
        // timestamped directory under desyncs/ for offline analysis.
        const desyncRecorder = world.resources.get(DesyncRecorderResource);
        const opened = new Set<string>();
        const openRoom = (systemId: string, archived: boolean) => {
            opened.add(systemId);
            if (archived && serverData) {
                relayRegistry.pin(systemId, serverData);
            }
            const systemRoom = multiRoom.join(systemId);
            systemRoom.peers.current.subscribe(peers => {
                const empty = [...peers].every(v => systemRoom.servers.value.has(v));
                if (empty) {
                    if (relays.has(systemId)) {
                        console.log(`Closing rollback room ${systemId}`);
                        archives.get(systemId)?.close();
                        archives.delete(systemId);
                        relays.get(systemId)?.close();
                        relays.delete(systemId);
                        relayRegistry.setRelay(systemId, undefined);
                    }
                } else if (!relays.has(systemId)) {
                    console.log(`Starting rollback room ${systemId}`
                        + (archived ? '' : ' (on demand, no archive)'));
                    const relay = new RollbackRelay(systemRoom, {
                        // A player is entering a system nobody is in:
                        // this room instance gets its own seed, and its
                        // population is rolled fresh at the first
                        // entrant's tick, under the entrant's bits
                        // (#140, nova_plugin/spawn/spawn_bits.ts). A room
                        // somebody is in is joined as it is; one that
                        // empties is closed above, and the next entrant
                        // gets a new seed.
                        roomSeed: roomSeed(),
                        // Every room of this server runs the server's
                        // rules, logged beside the seed.
                        roomRules,
                        directSignalAllowance,
                        inputAllowance,
                        // An archived room simulates the server's own
                        // files, so only peers with those files may
                        // join it (docs/byo_data.md).
                        ...(archived && serverData ? { data: serverData } : {}),
                        baseline: () => archives.get(systemId)?.latest,
                        // Resyncs reconstruct from a baseline captured
                        // now: the log tail shrinks from up-to-30s to
                        // the transit window, making recovery ~200ms
                        // instead of a 1-2s rebuild hiccup.
                        freshBaseline: () =>
                            archives.get(systemId)?.captureState(),
                        ...(archived ? {
                            referenceHash: (tick: number) =>
                                archives.get(systemId)?.hashAt(tick),
                        } : {}),
                        // Diagnostics for the unresolved archive-vs-
                        // everyone divergence: dump the archive's view
                        // so it can be diffed against novaSim.hashes()
                        // from a client.
                        onArchiveOutvoted: () => {
                            const world = archives.get(systemId)?.archiveWorld;
                            if (!world) {
                                return;
                            }
                            const hashes = hashSimulationState(world);
                            console.error(`Archive world (tick ${world.resources
                                .get(TimeResource)?.frame}, digest `
                                + `${hashes.hash}):`,
                                Object.fromEntries(hashes.resources),
                                Object.fromEntries(hashes.entities));
                        },
                        onDesync: info => {
                            desyncRecorder?.recordDesync(systemId, info, {
                                baselines:
                                    archives.get(systemId)?.baselines() ?? [],
                                log: relays.get(systemId)?.inputLog ?? [],
                                archiveEntityHashes: archives.get(systemId)
                                    ?.entityHashesAt(info.tick),
                                archiveResourceHashes: archives.get(systemId)
                                    ?.resourceHashesAt(info.tick),
                                archiveState: archives.get(systemId)
                                    ?.captureState(),
                                // The data the relay's gate pinned the
                                // room to (#407): the server's files for
                                // an archived room, else its first
                                // declaring joiner's.
                                data: relays.get(systemId)
                                    ?.roomDataDeclaration,
                            });
                        },
                        onDesyncDump: (peerId, dump) => {
                            desyncRecorder?.recordClientDump(
                                systemId, peerId, dump);
                        },
                    });
                    relays.set(systemId, relay);
                    relayRegistry.setRelay(systemId, relay);
                    if (archived && gameData) {
                        archives.set(systemId, new RoomArchive(relay,
                            () => makeSystem(systemId, gameData, 'node'),
                            { name: systemId }));
                    }
                }
            });
        };
        if (gameData) {
            for (const systemId of (await gameData.ids).System) {
                openRoom(systemId, true);
            }
        }
        // Any other room a peer enters is opened on demand, unarchived
        // (a bring-your-own-data player's own systems, or a room
        // partitioned by its data, docs/byo_data.md).
        multiRoom.roomEntered.subscribe(name => {
            if (opened.has(name) || !isOnDemandRoomName(name)) {
                return;
            }
            if (opened.size >= MAX_ON_DEMAND_ROOMS) {
                warnThrottled('relay-room-cap', () =>
                    `Not opening room ${name}: ${opened.size} rooms already open`);
                return;
            }
            openRoom(name, false);
        });
    }
}
