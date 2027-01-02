import 'jasmine';
import * as http from 'http';
import * as net from 'net';
import { AddressInfo } from 'net';
import { v4 } from 'uuid';
import { Entity } from 'nova_ecs/entity';
import { Communicator, CommunicatorResource, MultiplayerData } from 'nova_ecs/plugins/multiplayer_plugin';
import { EncodedEntity, SerializerResource } from 'nova_ecs/plugins/serializer_plugin';
import { MovementStateComponent } from 'nova_ecs/plugins/movement_plugin';
import { Position } from 'nova_ecs/datatypes/position';
import { Angle } from 'nova_ecs/datatypes/angle';
import { Vector } from 'nova_ecs/datatypes/vector';
import { World } from 'nova_ecs/world';
import { isLeft } from 'fp-ts/lib/Either.js';
import { SYNTHETIC } from 'novaparse/synthetic/universe';
import {
    arrive, beginTransit, claimSystem, ClientState, ClientStateSlot, enterGame,
    liveSystem, LiveSystem,
} from '../client/client_state.js';
import { insertPlayerAndFleet } from '../client/fleet_insertion.js';
import { FleetLedger } from '../client/fleet_ledger.js';
import { HeldFleetRoom } from '../client/held_fleet_room.js';
import { restampHeldFleet } from '../client/identity.js';
import { freezeOnResyncFailure } from '../client/resync_failure.js';
import { resetWarnThrottle } from '../common/log_throttle.js';
import { connectUrlWithVersion } from '../common/version_handshake.js';
import { makeSystem } from '../nova_plugin/make_system.js';
import { ControlAction, ControlEvent, GovtComponent, Stat } from '../nova_plugin/core/index.js';
import {
    HyperspaceArrivalComponent, JumpComponent, StellarBribesComponent,
} from '../nova_plugin/travel/index.js';
import {
    CarriedClockComponent, prepareCarriedEntitiesForFreshWorld,
} from '../nova_plugin/pilot/index.js';
import type { CarriedEscort } from '../spaceport/landed_escorts.js';
import {
    AggressionComponent, DeathAIComponent, FormationComponent, NpcComponent,
} from '../nova_plugin/npc/index.js';
import {
    AutopilotComponent, CreditsComponent, ControlledByComponent, EscortCommandComponent, EscortIdentityComponent,
    escortIdentityOf, isOriginalOf, MissionsComponent, MissionShipComponent, NO_DEAL,
    PlayerEscortComponent,
} from '../nova_plugin/player/index.js';
import {
    ArmorComponent, BayFighterComponent, BoardedComponent, BoardingComponent, CargoComponent,
    DeathEvent, DisabledComponent, FiringGroupComponent, FuelComponent, makeShip,
    OutfitsStateComponent, ShipComponent, ShipDataComponent, SourceComponent, TargetComponent,
    WeaponsStateComponent,
} from '../nova_plugin/ship/index.js';
import { TimeResource } from 'nova_ecs/plugins/time_plugin';
import { applySimulationFrame } from './apply_simulation_frame.js';
import { CommunicatorMessage, MessageType } from './communicator_message.js';
import { InputRecord, SimulationInput } from './simulation_input.js';
import { completeEntity } from '../nova_plugin/spawn/index.js';
import { FinishJumpEvent } from '../nova_plugin/travel/index.js';
import { FighterDockedEvent, ReturnWhenTargetRemovedComponent } from '../nova_plugin/escorts/index.js';
import { ControlBitsComponent } from '../nova_plugin/ncb/index.js';
import { ActiveSecondaryWeapon } from '../nova_plugin/combat/index.js';
import { CommunicatorClient } from './communicator_client.js';
import { CommunicatorServer } from './communicator_server.js';
import { MultiRoom } from './multi_room_communicator.js';
import { unwrapRollbackMessage, wrapRollbackMessage } from './rollback_protocol.js';
import { DesyncInfo, RollbackRelay } from './rollback_relay.js';
import { RoomArchive } from './room_archive.js';
import { SimulationBridgeClient } from './simulation_bridge_client.js';
import { newHost, SPEC_CORE } from './host_for_specs.js';
import { EngineSaysNo } from '../rust_engine/engine_calls.js';
import { breaksDown, engineForSpec } from '../rust_engine/built_engine_for_specs.js';
import { rustCoreFactory } from '../rust_engine/rust_core.js';
import type { SimulationCoreFactory } from './simulation_core.js';
import { TypeScriptCore } from './typescript_core.js';
import { SimulationBridgeHost } from './simulation_bridge_host.js';
import { getSyntheticGameData } from './simulation_test_fixture.js';
import { SocketChannelClient } from './socket_channel_client.js';
import { SocketChannelServer } from './socket_channel_server.js';
import { SocketMessage } from './socket_message.js';
import { decodeWireOrThrow } from './wire_codec.js';
import { liveWireCodec } from './wire_schemas.js';
import {
    forwardRoomToWorker, WorkerRoomCommunicator, workerRoomState,
} from './worker_room_communicator.js';

const BUILD = 'reconnect-reentry-build';
const SYSTEM = SYNTHETIC.systems.thessaly;

/**
 * The browser's simulation worker sees the room through the main thread's
 * forwarding (client/system_entry.ts): the same WorkerRoomCommunicator and
 * forwardRoomToWorker the browser uses, so the spec drives the worker's
 * view of its own identity, not the room's live getter. `forwardIdentity:
 * false` withholds identity updates — a worker that only ever learned its
 * init-time uuid, the shape of the incident (#354).
 */
function workerView(room: Communicator, forwardIdentity: boolean | IdentityGate):
    WorkerRoomCommunicator {
    const worker = new WorkerRoomCommunicator(
        (message, destination) => room.sendMessage(message, destination),
        workerRoomState(room));
    const forward = (deliver: () => void, message: unknown, identity = false) => {
        if (forwardIdentity instanceof IdentityGate) {
            forwardIdentity.pass(deliver, message, identity);
        } else if (forwardIdentity || !identity) {
            deliver();
        }
    };
    forwardRoomToWorker(room, {
        receiveRoomMessage: (source, message) => forward(
            () => worker.receiveMessage(source, message), message),
        updateRoomState: state => forward(
            () => worker.updateRoomState(state), state, 'uuid' in state),
    });
    return worker;
}

/**
 * A worker that hears late: while closed, holds the first identity update
 * back AND everything forwarded after it, in order. The browser forwards all
 * of it over one worker channel, so no answer, and no `connected: false`,
 * ever overtakes the id that came before it. (Closed, with no new id yet, it
 * lets everything by.)
 */
class IdentityGate {
    private held: { deliver: () => void, message: unknown }[] = [];
    closed = false;
    pass(deliver: () => void, message: unknown, identity: boolean) {
        if (this.held.length > 0 || (this.closed && identity)) {
            this.held.push({ deliver, message });
        } else {
            deliver();
        }
    }
    /** How many answers to a join wait here. */
    get answers(): number {
        return this.held.filter(({ message }) =>
            unwrapRollbackMessage(message)?.kind === 'catchUp').length;
    }
    /** Lets it all through at once: nothing steps in between. */
    open() {
        this.closed = false;
        while (this.held.length > 0) {
            this.held[0].deliver();
            this.held.shift();
        }
    }
}

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

/**
 * A TCP proxy between a client and the server that can go HALF-OPEN the
 * way a real link does (#366): `stall()` silences every connection open at
 * that moment for good — nothing crosses it either way, and neither end is
 * ever closed, so the server keeps the old peer until its keepalive gives
 * up — while connections made during the outage hang mid-handshake (their
 * bytes held) until `resume()`. `hold()` only makes one way late: what the
 * server, or the client, sends waits for `pass()`.
 */
class HalfOpenProxy {
    port = 0;
    private server?: net.Server;
    private links: {
        sides: [net.Socket, net.Socket],
        dead: boolean,
        held: [net.Socket, Buffer][],
    }[] = [];
    private stalled = false;
    /** Whose frames are late, and those that wait. */
    private late?: { from: 'server' | 'client', held: [net.Socket, Buffer][] };

    constructor(private readonly target: () => number) { }

    async start() {
        this.server = net.createServer(client => this.accept(client));
        await new Promise<void>(resolve =>
            this.server!.listen(0, '127.0.0.1', () => resolve()));
        this.port = (this.server.address() as AddressInfo).port;
    }

    private accept(client: net.Socket) {
        const upstream = net.connect(this.target(), '127.0.0.1');
        const link = {
            sides: [client, upstream] as [net.Socket, net.Socket],
            dead: false,
            held: [] as [net.Socket, Buffer][],
        };
        this.links.push(link);
        const pipe = (from: net.Socket, to: net.Socket) => from.on('data', chunk => {
            if (link.dead) {
                return;
            }
            if (this.stalled) {
                link.held.push([to, chunk]);
                return;
            }
            if (this.late?.from === (from === client ? 'client' : 'server')) {
                this.late.held.push([to, chunk]);
                return;
            }
            to.write(chunk);
        });
        // As `ws` does on its own sockets. Without it a small frame can wait
        // some 40 ms for the other end's delayed ACK: 30 steps of a spec and
        // more, so an echo came after the digest it corrects (#532).
        for (const side of link.sides) {
            side.setNoDelay(true);
        }
        pipe(client, upstream);
        pipe(upstream, client);
        for (const side of link.sides) {
            side.on('error', () => undefined);
            // A dead link's close is not carried either: that is what
            // makes it half-open.
            side.on('close', () => {
                if (!link.dead) {
                    for (const other of link.sides) {
                        other.destroy();
                    }
                }
            });
        }
    }

    stall() {
        for (const link of this.links) {
            link.dead = true;
        }
        this.stalled = true;
    }

    resume() {
        this.stalled = false;
        for (const link of this.links) {
            for (const [to, chunk] of link.held.splice(0)) {
                if (!link.dead) {
                    to.write(chunk);
                }
            }
        }
    }

    hold(from: 'server' | 'client') {
        this.late = { from, held: [] };
    }

    pass() {
        const held = this.late?.held ?? [];
        this.late = undefined;
        for (const [to, chunk] of held) {
            to.write(chunk);
        }
    }

    async close() {
        for (const link of this.links) {
            for (const side of link.sides) {
                side.destroy();
            }
        }
        await new Promise<void>(resolve => this.server?.close(() => resolve())
            ?? resolve());
    }
}

/**
 * How long a wait on the sockets may take before it fails, naming what it
 * waited for. Everything these specs wait on is real — sockets, the
 * server's handling of them, all in this one process — and a busy machine
 * (a full turbo run beside other work) stretches a handshake that takes
 * milliseconds alone by orders of magnitude, so the bound is a backstop
 * against a hang, not a check: no spec here rides on how FAST a wait
 * returns. Where speed is the point (a token retires the old connection
 * "at once"), the specs check the cause instead — the retirement done by
 * the time the server has handled the token frame — and that the wait
 * stayed inside the server keepalive that would otherwise have done it.
 */
const WAIT_MS = 120_000;
/** Each spec's jasmine timeout: room for a few backstopped waits on a
 * loaded machine. (The suite takes ~25 s in all on an idle one.) */
const SPEC_MS = 300_000;
/** beforeEach/afterEach: a server start or stop, under the same load
 * (the default 5 s jasmine interval is not). */
const HOOK_MS = 60_000;

/** Sockets whose dial failed. Node fires `error` for one and may leave it
 * CONNECTING for good, with no `close` (a browser always sends that too): a
 * dial to a refused port, or a handshake that went out over a connection left
 * from the server that was stopped. */
const failedDials = new WeakSet<WebSocket>();
function dial(port: number): WebSocket {
    const webSocket = new WebSocket(
        connectUrlWithVersion(`ws://127.0.0.1:${port}`, BUILD));
    webSocket.addEventListener('error', () => failedDials.add(webSocket));
    return webSocket;
}

/**
 * Opens another socket for one that closed, or whose dial failed, without the
 * server ever speaking on it. The client's keepalive does that by itself, but
 * only after a while (1.2 s, and some six for a dial that hangs), and a spec
 * may have put it off (setKeepalive). Called from the waits for a connection
 * to come up — only there, so a socket a spec closed on purpose stays closed.
 * A half-open socket stays OPEN as far as the client knows, so this never
 * touches one. Always true: it goes first in a wait's condition.
 */
function retryClosed(socket: SocketChannelClient): true {
    const now = Date.now();
    if (!socket.connected.value
        && now - (lastRetry.get(socket) ?? -Infinity) >= RETRY_MS) {
        lastRetry.set(socket, now);
        const { webSocket } = socket;
        if (webSocket.readyState === webSocket.CONNECTING
            && failedDials.has(webSocket)) {
            socket.reconnect();
        } else {
            socket.reconnectIfClosed();
        }
    }
    return true;
}
/** At most one retry per socket this often: a refused dial fails at
 * once, and the waits poll every 5 ms. */
const RETRY_MS = 100;
const lastRetry = new WeakMap<SocketChannelClient, number>();

async function until(condition: () => boolean, what: string, ms = WAIT_MS) {
    const start = Date.now();
    while (!condition()) {
        if (Date.now() - start > ms) {
            throw new Error(`Timed out waiting for ${what}`);
        }
        await sleep(5);
    }
}

/**
 * #354: the server assigns a peer uuid per SOCKET, so a reconnect (any
 * network drop, a server restart with a tab in the game) gives the
 * client a NEW uuid mid-game. Real sockets, real relay and archive, the
 * same server stack server_plugin builds; the clients' simulation sees the
 * room through the browser worker's forwarding.
 */
describe('a socket reconnect mid-game (#354)', () => {
    let httpServer: http.Server;
    /** Every connection to it, the ones still in their handshake too. */
    let serverSockets: Set<net.Socket>;
    let channel: SocketChannelServer;
    let relay: RollbackRelay;
    let archive: RoomArchive;
    let desyncs: DesyncInfo[];
    /** Every stateHash the relay received, by reporter. */
    let reports: { source: string, tick: number, hash: string }[];
    let port: number;
    let sockets: SocketChannelClient[];
    let peers: Peer[];
    let serverRoom: Communicator;
    /** Display mirrors pumped on every step (mirror below). */
    let pumps: (() => void)[];
    /** Whether the rooms have NPC traffic (off unless a spec wants ships
     * the simulation made). */
    let npcs: boolean;
    /** Whether the relay says what has settled, as a real server's does (its
     * clock is the specs' own, so otherwise it confirms nothing and a page
     * tells its digests by their age alone). */
    let clocked: boolean;
    /** The seed the next room opens with (none: an unseeded room). */
    let roomSeed: number | undefined;
    /** Whether `step` waits until what was sent has arrived, and the hosts take
     * the relay's tick for the room's clock (off unless a spec counts on the
     * ticks between what a player does and what comes of it). The relay's clock
     * goes by `step` here, and a host's estimate of it by the computer's: on a
     * busy machine the player's inputs are stamped many ticks ahead. */
    let noLag: boolean;

    async function startServer(listenPort = 0) {
        httpServer = http.createServer();
        const connections = serverSockets = new Set<net.Socket>();
        httpServer.on('connection', socket => {
            connections.add(socket);
            socket.on('close', () => connections.delete(socket));
        });
        channel = new SocketChannelServer({
            server: httpServer, buildVersion: BUILD, warn: () => undefined,
            timeout: 600_000,
        });
        // On the address the clients dial, not the wildcard: on macOS
        // another process may bind 127.0.0.1 on the very port a wildcard
        // listener holds, and from then on every connection to 127.0.0.1
        // reaches IT (caught under load: an editor's language server and
        // a desktop app, each listening on 127.0.0.1 on the suite's
        // port) — the peer's sockets failing at once, retry after retry,
        // without this server ever seeing one. Bound to 127.0.0.1
        // ourselves, such a bind fails instead and this server answers.
        await new Promise<void>((resolve, reject) => {
            httpServer.once('error', reject);
            httpServer.listen(listenPort, '127.0.0.1', () => resolve());
        });
        port = (httpServer.address() as AddressInfo).port;
        serverRoom = new MultiRoom(new CommunicatorServer(channel))
            .join(SYSTEM);
        serverRoom.messages.subscribe(({ source, message }) => {
            const unwrapped = unwrapRollbackMessage(message);
            if (unwrapped?.kind === 'stateHash') {
                reports.push({ source, tick: unwrapped.tick, hash: unwrapped.hash });
            }
        });
        relay = new RollbackRelay(serverRoom, {
            autoClock: false, settleWindowMs: 0, roomSeed,
            baseline: () => archive?.latest,
            freshBaseline: () => archive?.captureState(),
            referenceHash: tick => archive?.hashAt(tick),
            onDesync: info => desyncs.push(info),
        });
        const gameData = await getSyntheticGameData();
        archive = new RoomArchive(relay,
            () => makeSystem(SYSTEM, gameData, 'node', { npcs }),
            { autoUpdate: false, intervalTicks: 600 });
    }

    async function stopServer() {
        relay.close();
        archive.close();
        channel.wss.close();
        const closed = new Promise<void>(resolve => httpServer.close(() => resolve()));
        // Not only the channel's clients: a dial still in its handshake is
        // none yet, and would keep the server from closing for good.
        for (const socket of serverSockets) {
            socket.destroy();
        }
        await closed;
    }

    beforeEach(async () => {
        resetWarnThrottle();
        desyncs = [];
        reports = [];
        sockets = [];
        peers = [];
        pumps = [];
        npcs = false;
        clocked = false;
        roomSeed = undefined;
        noLag = false;
        await startServer();
    }, HOOK_MS);

    afterEach(async () => {
        for (const socket of sockets) {
            socket.disconnect();
            clearTimeout((socket as unknown as {
                keepaliveTimeout?: NodeJS.Timeout }).keepaliveTimeout);
        }
        await stopServer();
    }, HOOK_MS);

    interface Peer {
        name: string;
        socket: SocketChannelClient;
        /** While down, no dial of the client's gets anywhere (goOffline). */
        line: { down: boolean };
        communicator: CommunicatorClient;
        room: Communicator;
        /** The simulation's view of the room (the browser worker's). */
        worker: WorkerRoomCommunicator;
        world: World;
        host: SimulationBridgeHost;
        client: SimulationBridgeClient;
        shipUuid: string;
    }

    async function makePlayerShip(world: World, owner: string, x: number,
        shipId: string = SYNTHETIC.ships.skiff) {
        // The client stamps a ship with an id the worker heard of before it
        // hears of the ship: both go over the one channel.
        const told = peers.find(peer => peer.world === world)?.worker.uuid;
        if (told !== undefined && owner !== told) {
            throw new Error(`${owner} is not the id the host was told, ${told}`);
        }
        const gameData = await getSyntheticGameData();
        const shipData = await gameData.data.Ship.get(shipId);
        const ship = makeShip(shipData!);
        // Stamped the way the client stamps the player (player_start.ts,
        // fleet_insertion.ts): owned and controlled by this socket's uuid.
        ship.components.set(ControlledByComponent, { peerId: owner });
        ship.components.set(MultiplayerData, { owner });
        const movement = ship.components.get(MovementStateComponent)!;
        movement.position = new Position(x, 50);
        movement.rotation = new Angle(1);
        movement.velocity = new Vector(0, 0);
        await completeEntity(world, ship);
        return ship;
    }

    async function makePeer(name: string, x: number,
        { forwardIdentity = true, hostOptions = {}, via, onSocket, whileJoining,
            ship = SYNTHETIC.ships.skiff, core }: {
            forwardIdentity?: boolean | IdentityGate,
            hostOptions?: ConstructorParameters<typeof SimulationBridgeHost>[2],
            /** Connect through this proxy instead of straight to the server. */
            via?: HalfOpenProxy,
            /** Sees every WebSocket the client creates, as it is created. */
            onSocket?: (webSocket: WebSocket) => void,
            /** Happens once the host has asked for the room, before it has
             * the answer. */
            whileJoining?: (joining: Pick<Peer, 'socket' | 'communicator' | 'room'>) => Promise<void>,
            /** The hull the player ship goes in with at once; null: none. */
            ship?: string | null,
            /** Another core than TypeScript's, on a world of its own. */
            core?: (world: World) => Promise<SimulationCoreFactory>,
        } = {}): Promise<Peer> {
        const gameData = await getSyntheticGameData();
        const line = { down: false };
        const socket = new SocketChannelClient({
            webSocketFactory: () => {
                // (No line: nothing listens on port 1.)
                const webSocket = dial(line.down ? 1 : via?.port ?? port);
                onSocket?.(webSocket);
                return webSocket;
            },
            warn: () => undefined,
            // (The keepalive is the game's.)
        });
        sockets.push(socket);
        const communicator = new CommunicatorClient(socket);
        const room = new MultiRoom(communicator).join(SYSTEM);
        await until(() => retryClosed(socket) && communicator.uuid !== undefined
            && room.peers.current.value.has('server')
            && room.peers.current.value.has(communicator.uuid),
            `${name} in the room`);
        const world = await makeSystem(SYSTEM, gameData, 'worker', { npcs });
        const worker = workerView(room, forwardIdentity);
        world.resources.set(CommunicatorResource, worker);
        const ofCore = core && await makeSystem(SYSTEM, gameData, 'worker', { npcs });
        ofCore?.resources.set(CommunicatorResource, worker);
        const host = await newHost(world, gameData, { ...hostOptions,
            ...ofCore ? { makeCore: await core!(ofCore) } : {} });
        if (noLag) {
            const clock = host['roomClock'], estimated = clock.estimatedServerTick.bind(clock);
            clock.estimatedServerTick = (...args) => estimated(...args) === undefined ? undefined : relay.tick;
        }
        const serializer = world.resources.get(SerializerResource)!;
        const client = new SimulationBridgeClient(host, serializer);
        const joined = host.joinRoom();
        await whileJoining?.({ socket, communicator, room });
        expect(await joined).toBeTrue();
        const shipUuid = `ship ${name}`;
        if (ship !== null) {
            const player = await makePlayerShip(world, communicator.uuid!, x,
                ship);
            player.components.set(CreditsComponent, { credits: 0 });
            await client.addEntity(shipUuid, player);
        }
        const peer = {
            name, socket, line, communicator, room, worker, world, host, client, shipUuid,
        };
        peers.push(peer);
        return peer;
    }

    /** All that is on its way, to the server and from it, has arrived: a ping
     * comes after it, and its answer after what the client had sent. (A machine
     * that is busy has the next tick's timer due before it looks at a socket.) */
    async function delivered() {
        await Promise.all([...channel.wss.clients].filter(({ readyState }) => readyState === WebSocket.OPEN)
            .map(async client => {
                await new Promise<void>(resolve => {
                    const done = () => { clearTimeout(timer); client.off('pong', done); client.off('close', done); resolve(); };
                    // (A line that is down answers nothing.)
                    const timer = setTimeout(done, 1000);
                    client.on('pong', done);
                    client.on('close', done);
                    client.ping();
                });
            }));
        // (And is in the worlds: a ship is staged before its record is taken.)
        for (let i = 0; i < 1000 && peers.some(({ host }) => host['stagingRecords'].size > 0); i++) { await sleep(1); }
    }

    async function step(ticks: number) {
        for (let i = 0; i < ticks; i++) {
            for (const peer of peers) {
                peer.host.step();
            }
            if (noLag) { await delivered(); }
            relay.advanceTicks(1);
            if (clocked && relay.tick % 15 === 0) {
                relay['sendTickSync']();
            }
            if (noLag) { await delivered(); }
            if (relay.tick % 30 === 0) {
                await archive.update();
            }
            for (const pump of pumps) {
                pump();
            }
            await sleep(1);
        }
    }

    /** Steps until the room has logged all the peer sent and the peer has
     * heard so: until then what it sees of it is its own prediction, and on a
     * busy machine the room may log it later than it was stamped. */
    async function confirmed(peer: Peer) {
        const waiting = () => peer.host['unconfirmedRecords'].size > 0;
        for (let i = 0; i < 1500 && waiting(); i++) {
            await step(1);
        }
        expect(waiting()).withContext(`${peer.name} waits for the room`).toBeFalse();
        await step(1);
    }

    /** Reconnects a peer's socket and waits until it is back in the room
     * under its NEW uuid. */
    async function reconnect(peer: Peer): Promise<{ before: string, after: string }> {
        const before = peer.communicator.uuid!;
        peer.line.down = false;
        peer.socket.reconnect();
        await until(() => retryClosed(peer.socket)
            && peer.communicator.uuid !== undefined
            && peer.communicator.uuid !== before
            && peer.room.peers.current.value.has(peer.communicator.uuid),
            `${peer.name} back in the room under a new uuid`);
        const after = peer.communicator.uuid!;
        expect(after).not.toBe(before);
        return { before, after };
    }

    const stamps = (world: World | undefined, uuid: string) => {
        const entity = world?.entities.get(uuid);
        return entity && {
            owner: entity.components.get(MultiplayerData)?.owner,
            controller: entity.components.get(ControlledByComponent)?.peerId,
        };
    };

    /** No conviction, and the peer's checkpoint reports since `fromTick`
     * match the archive (the log's true simulation) — several of them, so
     * "no desync" is not a peer that simply stopped reporting. The LAST it
     * told for each tick counts: with nothing that says what has settled
     * (`clocked`), a page tells a digest by its age, and tells it again when
     * the late echo of one of its own records has moved that (#532). */
    function expectInLockstep(peer: Peer, fromTick: number,
        { convictionsFrom = 0 } = {}) {
        expect(desyncs.filter(d => d.tick >= convictionsFrom)
            .map(d => `tick ${d.tick}: ${d.convicted.join()}`)).toEqual([]);
        const last = new Map(reports.filter(report =>
            report.source === peer.communicator.uuid && report.tick >= fromTick
            && archive.hashAt(report.tick) !== undefined)
            .map(({ tick, hash }) => [tick, hash]));
        expect(last.size).withContext(`${peer.name}'s matched checkpoints`)
            .toBeGreaterThanOrEqual(5);
        for (const [tick, hash] of last) {
            expect(hash).withContext(`${peer.name} at ${tick}`)
                .toBe(archive.hashAt(tick)!);
        }
    }

    /** An escort-like ship the peer inserted: OWNED (MultiplayerData), not
     * controlled — what hired escorts, bay fighters and mission ships are. */
    async function addOwnedShip(peer: Peer, uuid: string, x: number) {
        const ship = await makePlayerShip(peer.world, peer.worker.uuid!, x);
        ship.components.delete(ControlledByComponent);
        await peer.client.addEntity(uuid, ship);
    }

    /** A hired escort of the peer's player ship, stamped the way
     * fleet_insertion.ts buildHiredEscort stamps one: owned, marked, in
     * formation, and removed on death like any NPC. Part of the FLEET
     * (peer_departure.ts). */
    async function addEscort(peer: Peer, uuid: string, x: number, slot = 0,
        provenance: 'hired' | 'captured' = 'hired') {
        const ship = await makePlayerShip(peer.world, peer.worker.uuid!, x);
        ship.components.delete(ControlledByComponent);
        ship.components.set(PlayerEscortComponent, {
            player: peer.shipUuid, parent: peer.shipUuid, provenance,
            deal: NO_DEAL,
        });
        ship.components.set(FormationComponent, { leader: peer.shipUuid, slot });
        ship.components.set(DeathAIComponent, undefined);
        await peer.client.addEntity(uuid, ship);
    }

    /** A mission ship the peer's mission spawned at system entry
     * (fleet_insertion.ts): owned, and tethered to the player ship
     * (untethered: no mission to hold, only the owner's presence). */
    async function addMissionShip(peer: Peer, uuid: string, x: number) {
        const ship = await makePlayerShip(peer.world, peer.worker.uuid!, x);
        ship.components.delete(ControlledByComponent);
        ship.components.set(MissionShipComponent, {
            mission: 'synthetic:mission', owner: peer.shipUuid, untethered: true,
        });
        await peer.client.addEntity(uuid, ship);
    }

    /** Server-authored inputs, exactly as the relay authors removePeer:
     * logged and broadcast for the next tick. Exempt from ownership (Trust
     * model item 5), so they can do to a peer's ship what the room's
     * simulation might while that peer is away. */
    function serverInputs(inputs: SimulationInput[]) {
        const record: InputRecord = {
            peerId: 'server', tick: relay.tick + 1, inputs,
        };
        (relay as unknown as { log: InputRecord[] }).log.push(record);
        serverRoom.sendMessage(wrapRollbackMessage({ kind: 'inputs', record }));
    }

    /** A half-open drop: neither direction of the socket carries anything
     * any more, and its close never reaches the server, which still holds
     * the connection. Returns the real close. */
    function halfOpen(peer: Peer): () => void {
        const dead = peer.socket.webSocket;
        const close = dead.close.bind(dead);
        dead.close = () => undefined;
        dead.send = () => undefined;
        return close;
    }

    /** The line goes, and stays gone until `reconnect`: the client gives its
     * socket up and dials again, as its keepalive does, and goes on doing so,
     * but gets nowhere. The server hears of the close, unless the drop is
     * half-open. */
    function goOffline(peer: Peer, { halfOpen: silent = true } = {}) {
        peer.line.down = true;
        if (silent) {
            halfOpen(peer);
        }
        peer.socket.reconnect();
    }

    /**
     * For each connection the server hears from from now on: whether
     * `old` was still in the room once the server had handled that
     * connection's FIRST communicator frame. The communicator server
     * subscribed to the channel before this does, and a token's
     * retirement is synchronous (communicator_server.ts redeemToken), so
     * `false` for a reconnect is the retirement done on the token itself
     * — whatever the wall clock says.
     */
    function oldConnectionAtFirstFrame(old: string): Map<string, boolean> {
        const atFirst = new Map<string, boolean>();
        channel.message.subscribe(({ source }) => {
            if (!atFirst.has(source)) {
                atFirst.set(source, relay['roomPeers']().has(old));
            }
        });
        return atFirst;
    }

    /** Sets a client's keepalive (ms), re-armed from now. */
    function setKeepalive(socket: SocketChannelClient, ms: number) {
        (socket as unknown as { timeout: number }).timeout = ms;
        socket.resetTimeout();
    }

    /** The client's display world and fleet ledger, fed by the peer's
     * frames exactly as client/frame_pump.ts feeds them (game_session.ts
     * notes deaths and dockings from the frame's events first). */
    function mirror(peer: Peer, state?: () => ClientState) {
        const display = new World('display');
        const held = new HeldFleetRoom();
        const serializer = peer.world.resources.get(SerializerResource)!;
        const fleet = new FleetLedger();
        pumps.push(() => {
            const frame = peer.client.snapshot();
            for (const event of frame.events) {
                if (event.name === DeathEvent.name) {
                    for (const uuid of event.entityUuids ?? []) {
                        fleet.noteDeath(uuid);
                    }
                }
                if (event.name === FighterDockedEvent.name) { event.entityUuids?.forEach(uuid => { fleet.noteDocked(uuid); }); }
            }
            held.beforeFrame(display);
            applySimulationFrame(frame, serializer, display, {
                onRemove: (uuid, entity) => fleet.noteRemoved(uuid, entity,
                    peer.shipUuid, serializer, display.entities),
            });
            if (state) {
                held.afterFrame(display, frame.timeline, state(), fleet);
            }
            for (const [uuid] of frame.added) {
                fleet.escortReturned(uuid, display.entities.get(uuid));
            }
        });
        return { display, fleet };
    }

    it('re-enters the room under the new uuid with zero desyncs, a second peer converging', async () => {
        const a = await makePeer('a', 100);
        await addEscort(a, 'escort a', 150);
        await addOwnedShip(a, 'npc a', 400);
        await addMissionShip(a, 'mission a', 450);
        await step(5);
        const b = await makePeer('b', -100);
        await step(240);
        expect(desyncs).toEqual([]);

        const { after } = await reconnect(a);
        const rejoinedAt = relay.tick;
        await step(900);
        await archive.update();

        expectInLockstep(a, rejoinedAt);
        expectInLockstep(b, rejoinedAt);
        // The ship is in the room (the archive is the log's true
        // simulation), owned and controlled by the CURRENT connection,
        // and the second peer agrees. So is the ship it merely owns.
        const expected = { owner: after, controller: after };
        expect(stamps(archive.archiveWorld, a.shipUuid)).toEqual(expected);
        expect(stamps(b.world, a.shipUuid)).toEqual(expected);
        expect(stamps(a.world, a.shipUuid)).toEqual(expected);
        const owned = { owner: after, controller: undefined };
        expect(stamps(archive.archiveWorld, 'escort a')).toEqual(owned);
        expect(stamps(b.world, 'escort a')).toEqual(owned);
        expect(stamps(a.world, 'escort a')).toEqual(owned);
        // The clean close's removePeer DISOWNED the rest (the maintainer's
        // ruling): the room kept them as world ships, and the re-entry left
        // them that way rather than reclaiming them.
        const disowned = { owner: undefined, controller: undefined };
        for (const uuid of ['npc a', 'mission a']) {
            for (const [where, world] of [['archive', archive.archiveWorld],
                ['a', a.world], ['b', b.world]] as const) {
                expect(stamps(world, uuid)).withContext(`${uuid} on ${where}`)
                    .toEqual(disowned);
            }
        }
        // The mission ship's tether resumed with its owner's ship back
        // under the same uuid.
        expect(archive.archiveWorld!.entities.get('mission a')!.components
            .get(MissionShipComponent)?.ownerDisconnected).toBeUndefined();
        // b's own ship never moved owners.
        expect(stamps(archive.archiveWorld, b.shipUuid)).toEqual(
            { owner: b.communicator.uuid, controller: b.communicator.uuid });
    }, SPEC_MS);

    it('re-enters a RESTARTED server, which has no memory of either peer', async () => {
        const a = await makePeer('a', 100);
        await addEscort(a, 'escort a', 150);
        await addOwnedShip(a, 'npc a', 400);
        await step(5);
        const b = await makePeer('b', -100);
        await step(240);
        expect(desyncs).toEqual([]);

        // The server process restarts on the same port with a fresh relay
        // and archive (the incident: a tab left in the game).
        await stopServer();
        desyncs = [];
        reports = [];
        await startServer(port);
        const reconnectedA = await reconnect(a);
        const reconnectedB = await reconnect(b);
        await step(900);
        await archive.update();

        expectInLockstep(a, 0);
        expectInLockstep(b, 0);
        for (const [peer, { after }] of [[a, reconnectedA], [b, reconnectedB]] as const) {
            const expected = { owner: after, controller: after };
            expect(stamps(archive.archiveWorld, peer.shipUuid)).toEqual(expected);
            expect(stamps(a.world, peer.shipUuid)).toEqual(expected);
            expect(stamps(b.world, peer.shipUuid)).toEqual(expected);
        }
        const owned = { owner: reconnectedA.after, controller: undefined };
        expect(stamps(archive.archiveWorld, 'escort a')).toEqual(owned);
        expect(stamps(b.world, 'escort a')).toEqual(owned);
        // A room on a NEW timeline never knew the old connection, so
        // nothing was disowned: the rest of what a owns comes back too.
        expect(stamps(archive.archiveWorld, 'npc a')).toEqual(owned);
        expect(stamps(b.world, 'npc a')).toEqual(owned);
    }, SPEC_MS);

    it('keeps the ship it was docked with: a reconnect while landed, then the lift-off', async () => {
        const a = await makePeer('a', 100);
        await step(5);
        const b = await makePeer('b', -100);
        await step(120);
        // Landing: the ship leaves the simulation and the client holds the
        // hull (client_state.ts DockedShip) — a decoded copy, as the
        // landing event hands it over.
        const serializer = a.world.resources.get(SerializerResource)!;
        const decoded = serializer.decode(structuredClone(
            serializer.encode(a.world.entities.get(a.shipUuid)!)));
        if (isLeft(decoded)) {
            throw new Error('Failed to decode the docked hull');
        }
        const hull: Entity = decoded.right;
        a.client.removeEntity(a.shipUuid);
        await step(1);
        await confirmed(a);
        await step(60);
        expect(archive.archiveWorld!.entities.has(a.shipUuid)).toBeFalse();

        const { before, after } = await reconnect(a);
        const landed = {
            kind: 'landed', system: {} as LiveSystem,
            ship: { uuid: a.shipUuid, entity: hull, planetId: SYNTHETIC.planets.port },
        } as ClientState;
        const fleet = new FleetLedger();
        // What game_session's identity subscription does on the change.
        expect(restampHeldFleet(landed, fleet, before, after)).toBe(1);
        expect(hull.components.get(ControlledByComponent)?.peerId).toBe(after);
        expect(hull.components.get(MultiplayerData)?.owner).toBe(after);
        await step(120);

        // Lift-off: THE insertion sequence the client uses, stamping the
        // current connection's uuid.
        const gameData = await getSyntheticGameData();
        await insertPlayerAndFleet({
            bridge: {
                addEntity: async (uuid, entity) => a.client.addEntity(uuid, entity),
            },
            playerUuid: a.shipUuid, player: hull,
            escorts: [], ownerUuid: a.communicator.uuid,
            baseSlot: 0, mintUuid: v4, getShip: id => gameData.data.Ship.get(id),
        });
        const liftedAt = relay.tick;
        await step(600);
        await archive.update();

        expectInLockstep(a, liftedAt);
        expectInLockstep(b, liftedAt);
        const expected = { owner: after, controller: after };
        expect(stamps(archive.archiveWorld, a.shipUuid)).toEqual(expected);
        expect(stamps(a.world, a.shipUuid)).toEqual(expected);
        expect(stamps(b.world, a.shipUuid)).toEqual(expected);
    }, SPEC_MS);

    it('without a token, waits for the old copy to leave a room whose server has not noticed the old socket died', async () => {
        const a = await makePeer('a', 100);
        await addEscort(a, 'escort a', 150);
        await step(5);
        const b = await makePeer('b', -100);
        await step(240);

        // A half-open drop: the client gives up on its socket, but the
        // close never reaches the server, which still has the OLD uuid in
        // the room — with the ship it owns. And no token to present (the
        // keepalive path every pre-token build took).
        const close = halfOpen(a);
        a.communicator['reconnectToken'] = undefined;
        const { before, after } = await reconnect(a);
        await step(300);
        await archive.update();
        // Held, not collided and not duplicated: the room still has the old
        // copy (one entity, the old owner), nobody was refused, and nobody
        // desynced.
        expect(desyncs).toEqual([]);
        const old = { owner: before, controller: before };
        expect(stamps(archive.archiveWorld, a.shipUuid)).toEqual(old);
        expect(stamps(a.world, a.shipUuid)).toEqual(old);
        expect(stamps(b.world, a.shipUuid)).toEqual(old);
        expect(stamps(archive.archiveWorld, 'escort a')?.owner).toBe(before);

        // The server notices (its keepalive would): removePeer for the old
        // uuid, and the held re-insertion goes in.
        close();
        await until(() => !relay['roomPeers']().has(before), 'the old socket gone');
        const noticedAt = relay.tick;
        await step(600);
        await archive.update();

        expectInLockstep(a, noticedAt);
        expectInLockstep(b, noticedAt);
        const expected = { owner: after, controller: after };
        expect(stamps(archive.archiveWorld, a.shipUuid)).toEqual(expected);
        expect(stamps(a.world, a.shipUuid)).toEqual(expected);
        expect(stamps(b.world, a.shipUuid)).toEqual(expected);
        const owned = { owner: after, controller: undefined };
        expect(stamps(archive.archiveWorld, 'escort a')).toEqual(owned);
        expect(stamps(b.world, 'escort a')).toEqual(owned);
    }, SPEC_MS);

    it('with its token, retires the half-open old connection at once: no wait, zero desyncs, a second peer converging', async () => {
        const a = await makePeer('a', 100);
        await addEscort(a, 'escort a', 150);
        await step(5);
        const b = await makePeer('b', -100);
        await step(240);

        const firstFrames = new Map<string, unknown>();
        const inRoom = oldConnectionAtFirstFrame(a.communicator.uuid!);
        channel.message.subscribe(({ source, message }) => {
            if (!firstFrames.has(source)) {
                firstFrames.set(source, message);
            }
        });
        halfOpen(a);
        const droppedAt = Date.now();
        const { before, after } = await reconnect(a);
        // The old peer left the room on the token alone — the socket is
        // still open as far as the server's keepalive knows: gone by the
        // time the server had handled the new connection's first frame,
        // and long before that keepalive could have noticed.
        await until(() => !relay['roomPeers']().has(before),
            'the old connection retired');
        expect(inRoom.get(after))
            .withContext('the old connection in the room once the token was handled')
            .toBeFalse();
        expect(Date.now() - droppedAt).toBeLessThan(channel.timeout);
        expect(channel.clients.has(before)).toBeFalse();
        // On the token, as the new connection's first frame (#366).
        expect(firstFrames.get(after)).toEqual(CommunicatorMessage.encode({
            type: MessageType.reconnect, token: jasmine.any(String) as unknown as string,
        }));
        const retiredAt = relay.tick;
        await step(120);
        await archive.update();
        // The fleet is back, well inside the keepalive's minute.
        const expected = { owner: after, controller: after };
        expect(stamps(archive.archiveWorld, a.shipUuid)).toEqual(expected);
        expect(stamps(archive.archiveWorld, 'escort a'))
            .toEqual({ owner: after, controller: undefined });
        await step(480);
        await archive.update();

        expectInLockstep(a, retiredAt);
        expectInLockstep(b, retiredAt);
        expect(stamps(b.world, a.shipUuid)).toEqual(expected);
        expect(stamps(a.world, a.shipUuid)).toEqual(expected);
        expect(stamps(b.world, 'escort a'))
            .toEqual({ owner: after, controller: undefined });
        // Exactly one removePeer for the old connection, on one tick.
        const removals = relay.inputLog.filter(record => record.inputs.some(
            input => input.kind === 'removePeer' && input.peerId === before));
        expect(removals.length).toBe(1);
    }, SPEC_MS);

    /**
     * #366, the browser's shape of the same drop: a link that goes
     * half-open under a client still playing. The client's own keepalive
     * gives up on the silent socket; every replacement socket hangs
     * mid-handshake for the rest of the outage, while the client keeps
     * pinging and its simulation keeps sending room traffic — all of it
     * QUEUED by SocketChannelClient, as a browser's CONNECTING socket
     * forces. The token must still be the new connection's first frame,
     * or the server ignores it and the old peer stays for the keepalive's
     * minute.
     */
    it('with its token, retires the half-open old connection at once when pings and room traffic queued during the outage', async () => {
        const proxy = new HalfOpenProxy(() => port);
        await proxy.start();
        try {
            /** What a's client wrote on each socket it created, decoded. */
            const written: SocketMessage[][] = [];
            const codec = liveWireCodec();
            const a = await makePeer('a', 100, {
                via: proxy,
                onSocket: webSocket => {
                    const frames: SocketMessage[] = [];
                    written.push(frames);
                    const send = webSocket.send.bind(webSocket);
                    webSocket.send = (data: Parameters<WebSocket['send']>[0]) => {
                        frames.push(decodeWireOrThrow(codec, SocketMessage,
                            data as Uint8Array));
                        send(data);
                    };
                },
            });
            await addEscort(a, 'escort a', 150);
            await step(5);
            const b = await makePeer('b', -100);
            await step(240);
            /** The communicator frames the SERVER received, by connection,
             * in order. */
            const received = new Map<string, unknown[]>();
            channel.message.subscribe(({ source, message }) => {
                received.set(source, [...received.get(source) ?? [], message]);
            });
            const lateTokens = spyOn(console, 'warn').and.callThrough();
            const before = a.communicator.uuid!;
            const inRoom = oldConnectionAtFirstFrame(before);
            const { length: socketsBefore } = written;

            // The outage: a and b keep playing, and a keeps sending.
            const sentDuringOutage: unknown[] = [];
            const sending = a.socket.send.bind(a.socket);
            a.socket.send = (message: unknown) => {
                if (!a.socket.connected.value) {
                    sentDuringOutage.push(message);
                }
                sending(message);
            };
            // A short keepalive for the outage only, so the client gives
            // up on the silent socket and churns through replacements
            // quickly (outside it, a keepalive this short would also give
            // up on a live socket whenever a loaded machine stalls the
            // server's frames for 4 x 150 ms).
            setKeepalive(a.socket, 150);
            proxy.stall();
            // Two seconds of it at least, and until the client has given
            // up, opened a replacement and sent room traffic into it.
            const outageEnds = Date.now() + 2_000;
            const outageDone = () => Date.now() >= outageEnds
                && !a.socket.connected.value
                && written.length > socketsBefore
                && sentDuringOutage.length > 0;
            while (!outageDone() && Date.now() < outageEnds + WAIT_MS) {
                await step(1);
                await sleep(10);
            }
            // The outage is over as far as the keepalive goes: the
            // replacement now pending must not be replaced again before its
            // handshake (held by the proxy until resume) and the server's
            // first frame get through — a 150 ms window a loaded machine
            // misses, leaving two replacements that connected.
            setKeepalive(a.socket, 600_000);
            expect(a.socket.connected.value).withContext('a noticed').toBeFalse();
            expect(written.length).withContext('replacement sockets')
                .toBeGreaterThan(socketsBefore);
            expect(sentDuringOutage.length)
                .withContext('room traffic sent while disconnected')
                .toBeGreaterThan(0);

            proxy.resume();
            const resumedAt = Date.now();
            await until(() => retryClosed(a.socket)
                && a.communicator.uuid !== before
                && a.room.peers.current.value.has(a.communicator.uuid!),
                'a back under a new uuid');
            const after = a.communicator.uuid!;
            // The old peer leaves on the token alone: gone by the time the
            // server had handled the new connection's first frame, and long
            // before the server's keepalive could have noticed.
            await until(() => !relay['roomPeers']().has(before),
                'the old connection retired');
            expect(inRoom.get(after))
                .withContext('the old connection in the room once the token was handled')
                .toBeFalse();
            expect(Date.now() - resumedAt).toBeLessThan(channel.timeout);
            expect(channel.clients.has(before)).toBeFalse();

            // The new connection's FIRST communicator frame was the token...
            const first = CommunicatorMessage.decode(received.get(after)?.[0]);
            expect(isLeft(first) ? undefined : first.right.type)
                .withContext('the new connection\'s first frame')
                .toBe(MessageType.reconnect);
            // ...and the very first frame the client wrote on that socket,
            // ahead of any ping: nothing stale was replayed before it.
            const connected = written.slice(socketsBefore)
                .filter(frames => frames.length > 0);
            expect(connected.length).withContext('replacements that connected')
                .toBe(1);
            expect(connected[0][0].message === undefined ? undefined
                : (CommunicatorMessage.decode(connected[0][0].message) as
                    { right?: { type: MessageType } }).right?.type)
                .withContext('the first frame written').toBe(MessageType.reconnect);
            expect(lateTokens.calls.allArgs().some(args =>
                String(args[0]).includes('presented a reconnect token after')))
                .toBeFalse();

            const retiredAt = relay.tick;
            await step(120);
            await archive.update();
            const expected = { owner: after, controller: after };
            expect(stamps(archive.archiveWorld, a.shipUuid)).toEqual(expected);
            expect(stamps(archive.archiveWorld, 'escort a'))
                .toEqual({ owner: after, controller: undefined });
            await step(480);
            await archive.update();
            expectInLockstep(a, retiredAt);
            expectInLockstep(b, retiredAt);
            expect(stamps(b.world, a.shipUuid)).toEqual(expected);
            const removals = relay.inputLog.filter(record => record.inputs.some(
                input => input.kind === 'removePeer' && input.peerId === before));
            expect(removals.length).toBe(1);
        } finally {
            await proxy.close();
        }
    }, SPEC_MS);

    for (const [late, from] of [['echo of its own record', 'server'], ['record itself', 'client']] as const) {
        it(`tells no digest that a late ${late} can still change, when the relay says what has settled (#532)`, async () => {
            const proxy = new HalfOpenProxy(() => port);
            await proxy.start();
            try {
                clocked = true;
                const a = await makePeer('a', 100, { via: proxy });
                await makePeer('b', -100);
                const CHECKPOINT = 240;
                await step(CHECKPOINT - 3 - relay.tick);
                await until(() => a.host['confirmedThrough']() !== undefined, 'a tickSync');
                const told: string[] = [];
                const send = a.worker.sendMessage.bind(a.worker);
                a.worker.sendMessage = (message, destination) => {
                    const sent = unwrapRollbackMessage(message);
                    if (sent?.kind === 'stateHash' && sent.tick === CHECKPOINT) {
                        told.push(sent.hash);
                    }
                    send(message, destination);
                };

                // The ship goes in before the checkpoint for a, and after it
                // for the room, whose clock is ahead. a hears so much later.
                await addOwnedShip(a, 'late ship', 300);
                proxy.hold(from);
                a.host.step();
                expect([...a.host['unconfirmedRecords'].values()].some(tick => tick <= CHECKPOINT))
                    .withContext('stamped before the checkpoint').toBeTrue();
                relay.advanceTicks(6);
                await step(60);
                expect(a.host['rollback'].tick).withContext('a plays on')
                    .toBeGreaterThan(CHECKPOINT + 45);
                expect(told).withContext('told too early').toEqual([]);

                proxy.pass();
                await confirmed(a);
                await step(60);
                await archive.update();
                const logged = relay.inputLog.find(({ inputs }) => inputs.some(input =>
                    input.kind === 'addEntity' && input.uuid === 'late ship'));
                expect(logged?.tick).withContext('logged after it')
                    .toBeGreaterThan(CHECKPOINT);
                expect(told).withContext('told once, and right')
                    .toEqual([archive.hashAt(CHECKPOINT)!]);
                expect(desyncs).toEqual([]);
            } finally {
                await proxy.close();
            }
        }, SPEC_MS);
    }

    it('removes a departed peer\'s player ship and escorts, and disowns the rest, on every world', async () => {
        const a = await makePeer('a', 100);
        await addEscort(a, 'escort a', 150);
        await addOwnedShip(a, 'npc a', 400);
        await addMissionShip(a, 'mission a', 450);
        const b = await makePeer('b', -100);
        await step(240);
        for (const uuid of [a.shipUuid, 'escort a', 'npc a', 'mission a']) {
            expect(archive.archiveWorld!.entities.has(uuid)).withContext(uuid)
                .toBeTrue();
        }

        // a leaves for good.
        const gone = a.communicator.uuid!;
        peers.splice(peers.indexOf(a), 1);
        a.socket.disconnect();
        await until(() => !relay['roomPeers']().has(gone), 'a gone');
        const leftAt = relay.tick;
        await step(600);
        await archive.update();

        expectInLockstep(b, leftAt);
        for (const [where, world] of [['archive', archive.archiveWorld],
            ['b', b.world]] as const) {
            expect(world!.entities.has(a.shipUuid)).withContext(where).toBeFalse();
            expect(world!.entities.has('escort a')).withContext(where).toBeFalse();
            for (const uuid of ['npc a', 'mission a']) {
                expect(stamps(world, uuid)).withContext(`${uuid} on ${where}`)
                    .toEqual({ owner: undefined, controller: undefined });
            }
            // Kept by the owner-absence despawn, flagged.
            expect(world!.entities.get('mission a')!.components
                .get(MissionShipComponent)?.ownerDisconnected)
                .withContext(where).toBeTrue();
        }
    }, SPEC_MS);

    it('returns the fleet un-destroyed: ships gone after the disconnect come back, the ledger counts no loss or death, and one gone before it stays gone', async () => {
        const a = await makePeer('a', 100);
        await addEscort(a, 'escort 0', 130, 0);
        await addEscort(a, 'escort 1', 150, 1);
        await addEscort(a, 'escort 2', 170, 2);
        await addOwnedShip(a, 'npc a', 400);
        await addOwnedShip(a, 'npc b', 450);
        const b = await makePeer('b', -100);
        await step(240);

        // BEFORE the disconnect: escort 0 leaves the fleet for good, on
        // every world (its owner's own removal; done before the ledger is
        // watching, since a bare removal is the ledger's ordinary
        // unexplained loss, ruling #148 — nothing to do with a reconnect).
        a.client.removeEntity('escort 0');
        await step(60);
        expect(archive.archiveWorld!.entities.has('escort 0')).toBeFalse();
        const { display, fleet } = mirror(a);
        await step(60);
        for (const uuid of ['escort 1', 'escort 2']) {
            expect(display.entities.has(uuid)).withContext(uuid).toBeTrue();
        }

        // The connection drops, half-open, and the client notices.
        goOffline(a);
        // While a is away, the room loses escort 1 (to the room's own
        // simulation, which a never hears of: a server-stamped removal
        // stands in for its destruction there)...
        serverInputs([{ kind: 'removeEntity', uuid: 'escort 1' }]);
        // (One of the ships it merely owns goes the same way: NOT fleet,
        // so NOT returned — the room's verdict on a disowned ship stands.)
        serverInputs([{ kind: 'removeEntity', uuid: 'npc a' }]);
        // ...and a's world, playing on alone, watches escort 2 die (a
        // real DeathEvent; the ledger notes it).
        a.world.emit(DeathEvent, a.world.resources.get(TimeResource)!,
            ['escort 2']);
        await step(120);
        expect(archive.archiveWorld!.entities.has('escort 1')).toBeFalse();
        expect(a.world.entities.has('escort 1')).toBeTrue();
        expect(a.world.entities.has('escort 2')).toBeFalse();
        expect(display.entities.has('escort 2')).toBeFalse();

        const { after } = await reconnect(a);
        const rejoinedAt = relay.tick;
        await step(600);
        await archive.update();

        expectInLockstep(a, rejoinedAt);
        expectInLockstep(b, rejoinedAt);
        const owned = { owner: after, controller: undefined };
        for (const uuid of ['escort 1', 'escort 2']) {
            for (const [where, world] of [['archive', archive.archiveWorld],
                ['a', a.world], ['b', b.world]] as const) {
                expect(stamps(world, uuid)).withContext(`${uuid} on ${where}`)
                    .toEqual(owned);
            }
            expect(display.entities.has(uuid)).withContext(uuid).toBeTrue();
        }
        for (const [where, world] of [['archive', archive.archiveWorld],
            ['a', a.world], ['b', b.world]] as const) {
            expect(world!.entities.has('escort 0')).withContext(where).toBeFalse();
            expect(world!.entities.has('npc a')).withContext(where).toBeFalse();
            // The one the room kept is a world ship now, not reclaimed.
            expect(stamps(world, 'npc b')).withContext(where)
                .toEqual({ owner: undefined, controller: undefined });
        }
        // Neither return is booked as a loss to respawn (a duplicate at the
        // next system entry) nor kept as a death (which would explain away
        // a later, real loss).
        expect(fleet.lost.map(row => row.uuid)).toEqual([]);
        const deaths = (fleet as unknown as { recentDeaths: Set<string> })
            .recentDeaths;
        expect(deaths.has('escort 1')).toBeFalse();
        expect(deaths.has('escort 2')).toBeFalse();
    }, SPEC_MS);

    /**
     * THE ESCORT DOUBLE (playtest, 2026-11-27: "I saw one of my escorts
     * double", right after "Escort … left the world without dying" and a
     * reconnect). Every way a reconnect can leave one escort as two live
     * entities, driven through the real socket stack, with the client's
     * display mirror and fleet ledger fed as the frame pump feeds them.
     */
    describe('one escort, one live copy, across a reconnect', () => {
        /** Live copies of escort identity `id` in `world`. */
        function copies(world: World | undefined, id: string): string[] {
            return [...world?.entities ?? []].filter(([, entity]) =>
                !entity.components.has(ControlledByComponent)
                && entity.components.get(EscortIdentityComponent)?.id === id)
                .map(([uuid]) => uuid).sort();
        }

        function expectOneCopy(peers: Peer[], id: string,
            display?: World) {
            for (const [where, world] of [['archive', archive.archiveWorld],
                ...peers.map(peer => [peer.name, peer.world] as const)] as const) {
                expect(copies(world, id).length)
                    .withContext(`${id} on ${where}`).toBe(1);
            }
            if (display) {
                expect(copies(display, id).length)
                    .withContext(`${id} on the display`).toBe(1);
            }
        }

        it('in flight, through a clean close: back once, nothing lost', async () => {
            const a = await makePeer('a', 100);
            await addEscort(a, 'escort a', 150);
            const b = await makePeer('b', -100);
            const { display, fleet } = mirror(a);
            await step(240);
            expect(copies(a.world, 'escort a')).toEqual(['escort a']);

            await reconnect(a);
            const rejoinedAt = relay.tick;
            await step(600);
            await archive.update();

            expectInLockstep(a, rejoinedAt);
            expectOneCopy([a, b], 'escort a', display);
            expect(fleet.lost).toEqual([]);
        }, SPEC_MS);

        it('in flight, into a RESTARTED server: back once, nothing lost',
            async () => {
                const a = await makePeer('a', 100);
                await addEscort(a, 'escort a', 150);
                const { display, fleet } = mirror(a);
                await step(240);

                await stopServer();
                desyncs = [];
                reports = [];
                await startServer(port);
                await reconnect(a);
                await step(600);
                await archive.update();

                expectInLockstep(a, 0);
                expectOneCopy([a], 'escort a', display);
                expect(fleet.lost).toEqual([]);
            }, SPEC_MS);

        it('docked with an escort left in space, lifting off while the '
            + 're-entry is still putting it back: the lost retry and the '
            + 're-insertion meet, and one copy is dropped everywhere',
            async () => {
                const a = await makePeer('a', 100);
                await addEscort(a, 'escort a', 150);
                const b = await makePeer('b', -100);
                const { display, fleet } = mirror(a);
                await step(240);
                // Landing: the player's hull leaves the simulation and the
                // client holds it; the escort (left behind — disabled, or
                // under a hold order) stays in space, still owned.
                const serializer = a.world.resources.get(SerializerResource)!;
                const decoded = serializer.decode(structuredClone(
                    serializer.encode(a.world.entities.get(a.shipUuid)!)));
                if (isLeft(decoded)) {
                    throw new Error('Failed to decode the docked hull');
                }
                const hull: Entity = decoded.right;
                a.client.removeEntity(a.shipUuid);
                await step(60);
                expect(copies(a.world, 'escort a')).toEqual(['escort a']);

                const { before, after } = await reconnect(a);
                const landed = {
                    kind: 'landed', system: {} as LiveSystem,
                    ship: { uuid: a.shipUuid, entity: hull, planetId: SYNTHETIC.planets.port },
                } as ClientState;
                restampHeldFleet(landed, fleet, before, after);
                // The rebuilt world drops the escort (the old connection's
                // removePeer took it); the ledger books it LOST before the
                // re-entry's re-insertion puts it back.
                for (let i = 0; i < 1200 && fleet.lost.length === 0; i++) {
                    await step(1);
                }
                expect(fleet.lost.map(row => row.uuid)).withContext(
                    'the escort booked lost').toEqual(['escort a']);
                const warn = spyOn(console, 'warn').and.callThrough();
                // The lift-off, in that window: docking.ts's take and the
                // one insertion sequence.
                const lostRows = fleet.takeLost(a.shipUuid, [],
                    display.entities.values());
                expect(lostRows.map(row => row.uuid)).toEqual(['escort a']);
                const gameData = await getSyntheticGameData();
                await insertPlayerAndFleet({
                    bridge: {
                        addEntity: async (uuid, entity) => a.client.addEntity(uuid, entity),
                    },
                    playerUuid: a.shipUuid, player: hull, escorts: lostRows,
                    ownerUuid: a.communicator.uuid,
                    baseSlot: 0, mintUuid: v4, getShip: id => gameData.data.Ship.get(id),
                });
                const liftedAt = relay.tick;
                await step(600);
                await archive.update();

                expectInLockstep(a, liftedAt);
                expectInLockstep(b, liftedAt);
                expectOneCopy([a, b], 'escort a', display);
                // The drop is not a loss to respawn.
                expect(fleet.lost).toEqual([]);
                // Whether the double happened depends on the race; if it
                // did, the simulation said so.
                const dropped = warn.calls.allArgs().filter(([message]) =>
                    String(message).includes('second live copy'));
                console.info(`escort double ${dropped.length > 0
                    ? 'REPRODUCED and dropped' : 'not reached'} this run`);
            }, SPEC_MS);
    });

    /**
     * The simulation names what it makes `<system>:<kind>:<n>` from a count
     * that starts at 0 in every room (core/id_factory.ts), and a captured
     * ship keeps the id it had as an NPC. A room that started over makes the
     * same names again, for other ships.
     */
    describe('a prize under an id the simulation made (#499)', () => {
        /** The NPCs of `world` by the simulation's own ids. */
        const npcIds = (world: World) => [...world.entities.keys()]
            .filter(uuid => uuid.startsWith(`${SYSTEM}:npc:`));

        const entityOf = (world: World, uuid: string): Entity => {
            const serializer = world.resources.get(SerializerResource)!;
            const decoded = serializer.decode(structuredClone(
                serializer.encode(world.entities.get(uuid)!)));
            if (isLeft(decoded)) {
                throw new Error(`Failed to copy ${uuid}`);
            }
            return decoded.right;
        };

        /** The server replaces `uuid` with an edited copy of itself: what a
         * peer may not do to a world ship, and the simulation does. */
        async function edit(peer: Peer, uuid: string,
            change: (entity: Entity) => void) {
            const entity = entityOf(peer.world, uuid);
            change(entity);
            serverInputs([{
                kind: 'addEntity', uuid, entity: peer.world.resources
                    .get(SerializerResource)!.encode(entity),
            }]);
            await step(20);
        }

        /** Captures the NPC `uuid` for the peer: the markers boarding's
         * convertToEscort sets, under the id the ship already has. */
        async function capture(peer: Peer, uuid: string, slot = 0) {
            await edit(peer, uuid, prize => {
                prize.components.delete(GovtComponent);
                prize.components.set(FormationComponent,
                    { leader: peer.shipUuid, slot });
                prize.components.set(EscortCommandComponent,
                    { command: 'formation' });
                prize.components.set(FiringGroupComponent,
                    { group: peer.shipUuid });
                prize.components.set(PlayerEscortComponent, {
                    player: peer.shipUuid, parent: peer.shipUuid,
                    provenance: 'captured', deal: NO_DEAL,
                });
                prize.components.set(MultiplayerData,
                    { owner: peer.worker.uuid! });
            });
            expect(prizes(peer.world, uuid))
                .withContext('captured').toEqual([uuid]);
        }

        /** The live copies of the escort first seen as `id`. */
        const prizes = (world: World, id: string) => [...world.entities]
            .filter(([, entity]) => isOriginalOf(entity.components
                .get(EscortIdentityComponent)?.id ?? '', id))
            .map(([uuid]) => uuid);

        /** Removes every NPC but the fleets', so the spawner makes more. */
        function clearTraffic(world: World) {
            serverInputs(npcIds(world).filter(uuid => !world.entities.get(uuid)!
                .components.has(PlayerEscortComponent))
                .map(uuid => ({ kind: 'removeEntity', uuid })));
        }

        async function stepUntil(condition: () => boolean, what: string) {
            for (let i = 0; i < 1500 && !condition(); i++) {
                await step(1);
            }
            expect(condition()).withContext(what).toBeTrue();
        }

        /** The peer's host, for its staging seam. */
        const staging = (peer: Peer) => peer.host as unknown as {
            stageReinsertions(batch: EncodedEntity[]): Promise<void> };

        async function restartServer() {
            await stopServer();
            desyncs = [];
            reports = [];
            await startServer(port);
        }

        beforeEach(async () => {
            await stopServer();
            npcs = true;
            await startServer();
        }, HOOK_MS);

        it('keeps the prize when the new room has a ship of its own under '
            + 'that id', async () => {
            const a = await makePeer('a', 5000);
            await step(30);
            const id = npcIds(a.world)[0];
            await capture(a, id);

            await restartServer();
            await reconnect(a);
            await step(400);
            await archive.update();

            const room = archive.archiveWorld!;
            expect(prizes(room, id).length).withContext('the prize').toBe(1);
            expect(prizes(a.world, id)).toEqual(prizes(room, id));
            // The new room's own ship of that id is still its own.
            expect(room.entities.get(id)?.components.has(PlayerEscortComponent))
                .toBeFalse();
            expectInLockstep(a, 0);
        }, SPEC_MS);

        it('keeps the prize when the new room\'s count comes round to its id',
            async () => {
                const a = await makePeer('a', 5000);
                await step(30);
                const genesis = new Set(npcIds(a.world));
                clearTraffic(a.world);
                const later = () => npcIds(a.world)
                    .find(uuid => !genesis.has(uuid));
                await stepUntil(() => later() !== undefined, 'more traffic');
                const id = later()!;
                // (The peer runs ahead of the room: let the room make it.)
                await step(30);
                await capture(a, id);

                await restartServer();
                await reconnect(a);
                await step(120);
                await archive.update();
                const room = archive.archiveWorld!;
                expect(prizes(room, id).length).withContext('back').toBe(1);

                clearTraffic(room);
                // The room makes its own ship of that id.
                await stepUntil(() => a.world.entities.has(id)
                    && !a.world.entities.get(id)!.components
                        .has(PlayerEscortComponent), 'the id made again');
                await step(300);
                await archive.update();
                expect(prizes(room, id).length).withContext('kept').toBe(1);
                expect(prizes(a.world, id)).toEqual(prizes(room, id));
                expectInLockstep(a, 0);
            }, SPEC_MS);

        /** The entities the room's log inserts, by uuid. */
        function insertions(): Map<string, EncodedEntity> {
            return new Map((relay as unknown as { log: InputRecord[] }).log
                .flatMap(record => record.inputs)
                .flatMap(input => input.kind === 'addEntity'
                    ? [[input.uuid, input.entity] as const] : []));
        }

        const dataOf = (entity: EncodedEntity | undefined, name: string) =>
            entity?.components.find(([component]) => component === name)?.[1] as
            Record<string, unknown> | undefined;

        it('takes the references inside the fleet along, and leaves none to '
            + 'the old room\'s ships', async () => {
            const a = await makePeer('a', 5000);
            await addEscort(a, 'hired', 5050, 5);
            await step(30);
            const [carrier, wing, foe, other] = npcIds(a.world);
            await capture(a, carrier, 0);
            await capture(a, wing, 1);
            const owner = a.communicator.uuid!;

            // No step runs between here and the re-entry's capture.
            await stopServer();
            const ship = (uuid: string) => a.world.entities.get(uuid)!.components;
            ship(a.shipUuid).set(TargetComponent, { target: foe });
            ship('hired').set(TargetComponent, { target: carrier });
            ship('hired').set(PlayerEscortComponent, {
                ...ship('hired').get(PlayerEscortComponent)!, parent: carrier });
            ship('hired').set(FormationComponent, { leader: carrier, slot: 0 });
            ship('hired').set(SourceComponent, carrier);
            ship(wing).set(TargetComponent, { target: other });
            ship(wing).set(NpcComponent, { ...ship(wing).get(NpcComponent)!,
                aggressor: carrier, pacifiedFrom: foe, scanLast: other });
            ship(wing).set(AggressionComponent, new Map([
                [carrier, { at: 0, damage: 1, hostile: false }],
                [foe, { at: 0, damage: 1, hostile: true }]]));
            const fighter = `${SYSTEM}:bay:${owner}:900`;
            const launched = entityOf(a.world, 'hired');
            launched.components.delete(EscortIdentityComponent);
            await completeEntity(a.world, launched);
            a.world.entities.set(fighter, launched);
            desyncs = [];
            reports = [];
            await startServer(port);
            await reconnect(a);
            await step(120);

            const inserted = insertions();
            const under = (id: string) => [...inserted].find(([, entity]) =>
                isOriginalOf(String(dataOf(entity,
                    EscortIdentityComponent.name)?.id), id))?.[0];
            const [newCarrier, newWing] = [under(carrier)!, under(wing)!];
            expect([...inserted.keys()].sort()).toEqual(
                [a.shipUuid, 'hired', newCarrier, newWing, fighter].sort());
            expect(newCarrier).toMatch(/^[0-9a-f-]{36}$/);
            for (const [uuid, entity] of inserted) {
                const held = JSON.stringify(entity.components.filter(([name]) =>
                    name !== EscortIdentityComponent.name));
                expect(held).withContext(uuid).not.toContain(`${SYSTEM}:npc:`);
            }
            const hired = inserted.get('hired');
            expect(dataOf(hired, TargetComponent.name)?.target).toBe(newCarrier);
            expect(dataOf(hired, PlayerEscortComponent.name)?.parent)
                .toBe(newCarrier);
            expect(dataOf(hired, FormationComponent.name)?.leader)
                .toBe(newCarrier);
            expect(dataOf(hired, SourceComponent.name) as unknown)
                .toBe(newCarrier);
            const wingNow = inserted.get(newWing);
            expect(dataOf(wingNow, NpcComponent.name)?.aggressor)
                .toBe(newCarrier);
            expect(dataOf(wingNow, TargetComponent.name)?.target)
                .toBeUndefined();
            expect(dataOf(inserted.get(a.shipUuid), TargetComponent.name)
                ?.target).toBeUndefined();
        }, SPEC_MS);

        it('on the same timeline puts the prize back under its own id, its '
            + 'references as they were', async () => {
            const a = await makePeer('a', 5000);
            await step(30);
            const [id, foe] = npcIds(a.world);
            await capture(a, id);
            await makePeer('b', -5000); // Keeps the room open.
            await step(30);
            goOffline(a, { halfOpen: false });
            await step(30);
            expect(a.socket.connected.value).withContext('still offline').toBeFalse();
            const npc = a.world.entities.get(id)!.components;
            npc.set(NpcComponent, { ...npc.get(NpcComponent)!, scanLast: foe });
            await reconnect(a);
            const rejoinedAt = relay.tick;
            await step(600);
            await archive.update();

            expect(prizes(archive.archiveWorld!, id)).toEqual([id]);
            expect(prizes(a.world, id)).toEqual([id]);
            const back = insertions().get(id);
            expect(dataOf(back, NpcComponent.name)?.scanLast).toBe(foe);
            expectInLockstep(a, rejoinedAt);
        }, SPEC_MS);

        it('shows the client one copy, and books nothing lost', async () => {
            const a = await makePeer('a', 5000);
            const { display, fleet } = mirror(a);
            await step(30);
            // An id the new room has not come to, so that it has no ship
            // there for the display to go on showing.
            const id = `${SYSTEM}:npc:500`;
            a.world.entities.set(id, entityOf(a.world, npcIds(a.world)[0]));
            await capture(a, id);
            const fighter = `${SYSTEM}:bay:${a.communicator.uuid}:900`;
            const launched = entityOf(a.world, id);
            launched.components.delete(EscortIdentityComponent);
            launched.components.set(BayFighterComponent,
                { bayWeaponId: 'synthetic:bay' });
            launched.components.set(SourceComponent, id);
            a.client.addEntity(fighter, launched);
            await step(20);
            expect(display.entities.has(fighter)).toBeTrue();
            const booked = spyOn(fleet, 'noteRemoved').and.callThrough();

            await restartServer();
            await reconnect(a);
            await step(400);

            // (The rebuilt world did drop both before they came back.)
            expect(booked.calls.allArgs().map(([uuid]) => uuid))
                .toEqual(jasmine.arrayContaining([id, fighter]));
            expect(prizes(display, id).length).toBe(1);
            expect(display.entities.has(fighter)).toBeTrue();
            expect(fleet.lost.map(row => row.uuid)).toEqual([]);
            expect(fleet.lostFighters).toEqual([]);
        }, SPEC_MS);

        it('brings the prize back once when staging fails and is retried',
            async () => {
                const a = await makePeer('a', 5000);
                await step(30);
                const id = npcIds(a.world)[0];
                await capture(a, id);
                await restartServer();
                const errors = spyOn(console, 'error');
                const stage = spyOn(staging(a), 'stageReinsertions')
                    .and.rejectWith(new Error('a flaky link'));
                await reconnect(a);
                await stepUntil(() => errors.calls.allArgs().some(([message]) =>
                    String(message).includes('stage a re-entry')), 'a failure');
                stage.and.callThrough();
                await step(400);
                await archive.update();
                expect(prizes(archive.archiveWorld!, id).length).toBe(1);
                expect(prizes(a.world, id).length).toBe(1);
                expectInLockstep(a, 0);
            }, SPEC_MS);

        for (const when of ['its fleet is being staged',
            'its fleet waits in the input queue']) {
            it(`survives a second restart while ${when}`, async () => {
                const a = await makePeer('a', 5000);
                await step(30);
                // An id the new room has not come to: free there.
                const id = `${SYSTEM}:npc:500`;
                a.world.entities.set(id, entityOf(a.world, npcIds(a.world)[0]));
                await capture(a, id);
                const b = await makePeer('b', -5000); // Keeps the room open.
                await step(30);
                // The first reconnect is to the SAME room: the fleet is on
                // its way back under its own ids...
                await reconnect(a);
                let release = () => { };
                const gate = new Promise<void>(resolve => { release = resolve; });
                const stage = spyOn(staging(a), 'stageReinsertions')
                    .and.returnValue(gate);
                const reentered = () => stage.calls.count() > 0;
                for (let i = 0; i < 1500 && !reentered(); i++) {
                    await step(1);
                }
                expect(reentered()).toBeTrue();
                stage.and.callThrough();
                const queued = () => (a.host as unknown as {
                    pendingInputs: SimulationInput[] }).pendingInputs.some(input =>
                    input.kind === 'addEntity' && input.uuid === id);
                const inQueue = when.includes('queue');
                if (inQueue) {
                    release();
                    await sleep(5);
                    expect(queued()).toBeTrue();
                }
                // ...when the server restarts, and the room starts over.
                await restartServer();
                await reconnect(a);
                await reconnect(b);
                if (!inQueue) {
                    // The world is being rebuilt when the staging ends.
                    a.host.step();
                    release();
                    await sleep(0);
                }
                await step(500);
                await archive.update();
                const room = archive.archiveWorld!;
                expect(prizes(room, id).length).toBe(1);
                expect(prizes(a.world, id)).toEqual(prizes(room, id));
                expect(prizes(room, id)).not.toEqual([id]);
                expect(room.entities.has(a.shipUuid)).toBeTrue();
                expectInLockstep(a, 0);
                expectInLockstep(b, 0);
            }, SPEC_MS);
        }

        describe('with a relay that names no timeline', () => {
            const unnamed = () => {
                (relay as unknown as { timeline?: string }).timeline = undefined;
            };

            it('takes the room for another one', async () => {
                unnamed();
                const a = await makePeer('a', 5000);
                await step(30);
                const id = npcIds(a.world)[0];
                await capture(a, id);
                await restartServer();
                unnamed();
                await reconnect(a);
                await step(400);
                await archive.update();
                expect(prizes(archive.archiveWorld!, id).length).toBe(1);
                expectInLockstep(a, 0);
            }, SPEC_MS);

            it('but still waits for its own old copy to leave', async () => {
                unnamed();
                const a = await makePeer('a', 5000);
                await step(30);
                const id = npcIds(a.world)[0];
                await capture(a, id);
                await makePeer('b', -5000);
                await step(30);
                const close = halfOpen(a);
                // (Without its token, which would retire the old one.)
                (a.communicator as unknown as { reconnectToken?: string })
                    .reconnectToken = undefined;
                await reconnect(a);
                for (let i = 0; i < 120; i++) {
                    await step(1);
                    expect(prizes(a.world, id).length).toBeLessThan(2);
                }
                close();
                await step(400);
                await archive.update();
                expect(prizes(archive.archiveWorld!, id).length).toBe(1);
                expect(prizes(a.world, id).length).toBe(1);
            }, SPEC_MS);
        });
    });

    /**
     * A prize keeps the identity it was first stamped with through jumps and
     * saves, and every room of a system names its ships alike: no reconnect
     * is needed to capture two ships of one name.
     */
    describe('prizes of two visits to one system (#500)', () => {
        const copyOf = (world: World, uuid: string): Entity => {
            const serializer = world.resources.get(SerializerResource)!;
            const decoded = serializer.decode(structuredClone(
                serializer.encode(world.entities.get(uuid)!)));
            if (isLeft(decoded)) {
                throw new Error(`Failed to copy ${uuid}`);
            }
            return decoded.right;
        };
        const escorts = (world: World) => [...world.entities]
            .filter(([, entity]) => entity.components.has(PlayerEscortComponent))
            .map(([uuid]) => uuid).sort();
        const npcIds = (world: World) => [...world.entities]
            .filter(([uuid, entity]) => uuid.startsWith(`${SYSTEM}:npc:`)
                && !entity.components.has(PlayerEscortComponent))
            .map(([uuid]) => uuid);
        const clearTraffic = (world: World) => serverInputs(npcIds(world)
            .map(uuid => ({ kind: 'removeEntity', uuid })));
        const press = async (peer: Peer, action: ControlEvent['action']) => {
            peer.client.controlEvents([{ action, state: 'start' }]);
            await step(3);
            peer.client.controlEvents([{ action, state: false }]);
            await step(3);
        };
        /** A hull with crew enough for the best odds. */
        const CREWED = SYNTHETIC.ships.hulk;

        /**
         * The pilot boards and captures `id` with the keys and the prompt's
         * record. The server only sets the scene, as a fight would leave it
         * (the hulk disabled, alongside), and sets it again when the seeded
         * roll goes against the boarders.
         */
        async function boardAndCapture(peer: Peer, id: string) {
            const npc = copyOf(peer.world, id);
            for (let attempt = 0; attempt < 40; attempt++) {
                const player = peer.world.entities.get(peer.shipUuid)!
                    .components.get(MovementStateComponent)!;
                const hulk = structuredClone(peer.world.resources
                    .get(SerializerResource)!.encode(npc));
                const scene = peer.world.resources.get(SerializerResource)!
                    .decode(hulk);
                if (isLeft(scene)) {
                    throw new Error('Failed to copy the hulk');
                }
                scene.right.components.set(DisabledComponent,
                    { repairAt: null, hulk: true });
                scene.right.components.set(MovementStateComponent, {
                    ...scene.right.components.get(MovementStateComponent)!,
                    position: player.position, rotation: player.rotation,
                    velocity: new Vector(0, 0),
                });
                serverInputs([{
                    kind: 'addEntity', uuid: id, entity: peer.world.resources
                        .get(SerializerResource)!.encode(scene.right),
                }]);
                await step(20);
                peer.client.setTarget(id);
                await step(5);
                await press(peer, 'board');
                await press(peer, 'plunderCapture');
                // (The roll goes by the tick the room has the key on.)
                await confirmed(peer);
                const session = peer.world.entities.get(peer.shipUuid)!
                    .components.get(BoardingComponent);
                if (session?.capture === 'succeeded') {
                    await peer.client.captureShip({ name: '', escort: true });
                    await step(1);
                    await confirmed(peer);
                    await step(30);
                    expect(peer.world.entities.get(id)?.components
                        .get(PlayerEscortComponent)?.provenance)
                        .withContext(`${id} captured`).toBe('captured');
                    return;
                }
                if (session) {
                    await press(peer, 'plunderDone');
                }
                await step(10);
            }
            throw new Error(`${id} was never captured`);
        }

        /** The pilot leaves the system with the fleet (the room closes behind
         * the last one out) and comes back: a new room, a new connection. */
        async function leaveAndReturn(peer: Peer, seed?: number) {
            const player = copyOf(peer.world, peer.shipUuid);
            const batch: CarriedEscort[] = escorts(peer.world).map(uuid => ({
                player: peer.shipUuid, uuid, entity: copyOf(peer.world, uuid) }));
            const leftAt = peer.world.resources.get(TimeResource)!.time;
            peers.splice(peers.indexOf(peer), 1);
            peer.socket.disconnect();
            await stopServer();
            desyncs = [];
            reports = [];
            roomSeed = seed;
            await startServer();
            const next = await makePeer('back', 0, { ship: null });
            next.shipUuid = peer.shipUuid;
            prepareCarriedEntitiesForFreshWorld(player, peer.shipUuid, batch,
                leftAt);
            const gameData = await getSyntheticGameData();
            await insertPlayerAndFleet({
                bridge: { addEntity: async (uuid, entity) =>
                    next.client.addEntity(uuid, entity) },
                playerUuid: peer.shipUuid, player, escorts: batch,
                ownerUuid: next.communicator.uuid, baseSlot: 0, mintUuid: v4,
                getShip: id => gameData.data.Ship.get(id),
            });
            await step(60);
            return next;
        }

        async function open(seed?: number) {
            await stopServer();
            npcs = true;
            roomSeed = seed;
            await startServer();
        }

        it('keeps the prize of the first visit when the ship of the same name '
            + 'is captured on the second', async () => {
            await open(1234);
            const a = await makePeer('a', 0, { ship: CREWED });
            await step(60);
            const id = npcIds(a.world)[0];
            await boardAndCapture(a, id);

            const back = await leaveAndReturn(a, 5678);
            const [old] = escorts(back.world);
            expect(npcIds(back.world)).withContext('the name again').toContain(id);
            await boardAndCapture(back, id);
            clearTraffic(back.world);
            await step(10);
            const identities = (world: World) => escorts(world).map(uuid =>
                [uuid, escortIdentityOf(world.entities.get(uuid)!)]);
            const stamped = identities(back.world);
            expect(stamped.map(([uuid]) => uuid)).toEqual([old, id].sort());
            expect(stamped.every(([, identity]) => isOriginalOf(identity!, id)))
                .toBeTrue();

            // A rollback through the stamp gives it again, the archive never
            // predicted it, and a late joiner has it from the room.
            const { rollback } = back.host as unknown as { rollback: {
                tick: number, rollbackTo(tick: number): unknown } };
            const from = rollback.tick - 60;
            expect(Number(/@(\d+)\./.exec(escortIdentityOf(
                back.world.entities.get(id)!)!)![1])).toBeGreaterThan(from);
            rollback.rollbackTo(from);
            expect(identities(back.world)).withContext('rolled back')
                .toEqual(stamped);
            await step(30);
            const late = await makePeer('late', 4000);
            clearTraffic(back.world);
            await step(400);
            await archive.update();
            for (const world of [back.world, archive.archiveWorld!, late.world]) {
                expect(identities(world).filter(([uuid]) =>
                    stamped.some(([mine]) => mine === uuid))).toEqual(stamped);
            }
            expectInLockstep(back, 0);
            expectInLockstep(late, 0);
        }, SPEC_MS);
    });

    /**
     * What a ship brings from a room into the one that replaced it, beside
     * its id: times on the old room's clock (the new one starts at zero) and,
     * docked, the names of the old room's ships.
     */
    describe('timers and docked ships across a restart (#501)', () => {
        const FOE = `${SYSTEM}:npc:3`;
        const copyOf = (world: World, uuid: string): Entity => {
            const serializer = world.resources.get(SerializerResource)!;
            const decoded = serializer.decode(structuredClone(
                serializer.encode(world.entities.get(uuid)!)));
            if (isLeft(decoded)) {
                throw new Error(`Failed to copy ${uuid}`);
            }
            return decoded.right;
        };
        const now = (peer: Peer) => peer.world.resources.get(TimeResource)!.time;

        /** Leaves stamps of `at` on a ship, and names of the old room's. */
        function stampShip(ship: Entity, at: number) {
            ship.components.set(DisabledComponent, { repairAt: at + 1500 });
            ship.components.get(ArmorComponent)!.current = 1;
            ship.components.set(AggressionComponent, new Map([
                [FOE, { at, damage: 1, hostile: true }]]));
            const weapons = ship.components.get(WeaponsStateComponent)!;
            ship.components.set(WeaponsStateComponent, new Map(
                [...weapons].map(([id, state]) =>
                    [id, { ...state, lastFired: at }])));
        }

        async function restart(peer: Peer) {
            await stopServer();
            desyncs = [];
            reports = [];
            await startServer(port);
            return await reconnect(peer);
        }

        /** What `ship` still has of the old room's clock and ships. */
        function leftovers(ship: Entity | undefined) {
            const { components } = ship ?? new Entity();
            return {
                disabled: components.has(DisabledComponent),
                aggression: components.has(AggressionComponent),
                fired: [...components.get(WeaponsStateComponent) ?? []]
                    .some(([, state]) => state.lastFired !== undefined),
                bribes: components.has(StellarBribesComponent),
                aggressor: components.get(NpcComponent)?.aggressor,
            };
        }
        const NOTHING = { disabled: false, aggression: false, fired: false,
            bribes: false, aggressor: undefined };

        it('runs the timers of a fleet in flight on, from where they were',
            async () => {
                const a = await makePeer('a', 100);
                await addEscort(a, 'escort a', 150);
                await step(900);
                await stopServer();
                stampShip(a.world.entities.get('escort a')!, now(a));
                const player = a.world.entities.get(a.shipUuid)!;
                player.components.set(AggressionComponent, new Map([
                    [FOE, { at: now(a), damage: 1, hostile: true }]]));
                player.components.set(StellarBribesComponent, new Map([
                    [SYNTHETIC.planets.port, now(a) + 30_000]]));
                desyncs = [];
                reports = [];
                await startServer(port);
                await reconnect(a);
                await step(400);
                await archive.update();

                const room = archive.archiveWorld!;
                expect(room.resources.get(TimeResource)!.time)
                    .withContext('a young room').toBeLessThan(12_000);
                expect(leftovers(room.entities.get('escort a')))
                    .toEqual(NOTHING);
                expect(leftovers(room.entities.get(a.shipUuid)))
                    .toEqual(NOTHING);
                expectInLockstep(a, 0);
            }, SPEC_MS);

        it('leaves the timers of a fleet the same room takes back as they are',
            async () => {
                const a = await makePeer('a', 100);
                await addEscort(a, 'escort a', 150);
                await makePeer('b', -100);
                await step(300);
                const repairAt = now(a) + 1e6;
                serverInputs([{ kind: 'addEntity', uuid: 'escort a',
                    entity: a.world.resources.get(SerializerResource)!.encode(
                        (() => {
                            const ship = copyOf(a.world, 'escort a');
                            stampShip(ship, repairAt - 1500);
                            return ship;
                        })()) }]);
                await step(30);
                await reconnect(a);
                await step(600);
                await archive.update();
                expect(archive.archiveWorld!.entities.get('escort a')!
                    .components.get(DisabledComponent)?.repairAt).toBe(repairAt);
                expectInLockstep(a, 0);
            }, SPEC_MS);

        /** Lands the peer's ship and escort: both leave the simulation and
         * the client holds them, stamped and with names of the old room's. */
        async function dock(peer: Peer) {
            const hull = copyOf(peer.world, peer.shipUuid);
            const escort = copyOf(peer.world, 'escort a');
            stampShip(escort, now(peer));
            escort.components.set(NpcComponent, {
                aiType: 0, aggressor: FOE,
            });
            hull.components.set(AggressionComponent, new Map([
                [FOE, { at: now(peer), damage: 1, hostile: true }]]));
            const landed = {
                kind: 'landed', system: {} as LiveSystem,
                ship: { uuid: peer.shipUuid, entity: hull,
                    planetId: SYNTHETIC.planets.port },
            } as ClientState;
            const { fleet, display } = mirror(peer, () => landed);
            await step(1);
            peer.client.removeEntity(peer.shipUuid);
            peer.client.removeEntity('escort a');
            fleet.landed.push({ player: peer.shipUuid, uuid: 'escort a',
                entity: escort });
            await step(30);
            fleet.lost.length = 0;
            return { hull, landed, fleet, display };
        }

        async function liftOff(peer: Peer, hull: Entity, fleet: FleetLedger) {
            const gameData = await getSyntheticGameData();
            await insertPlayerAndFleet({
                bridge: { addEntity: async (uuid, entity) =>
                    peer.client.addEntity(uuid, entity) },
                playerUuid: peer.shipUuid, player: hull,
                escorts: fleet.landed.splice(0),
                ownerUuid: peer.communicator.uuid, baseSlot: 0, mintUuid: v4,
                getShip: id => gameData.data.Ship.get(id),
            });
        }

        async function expectClean(peer: Peer) {
            await step(400);
            await archive.update();
            const room = archive.archiveWorld!;
            expect(leftovers(room.entities.get(peer.shipUuid))).toEqual(NOTHING);
            const flown = [...room.entities.values()].filter(entity =>
                entity.components.has(PlayerEscortComponent));
            expect(flown.length).toBe(1);
            // (The host cannot drop a name from an encoded ship; it makes it
            // one that no ship has, reentry_ids.ts.)
            const left = leftovers(flown[0]);
            expect({ ...left, aggressor: left.aggressor === FOE
                || room.entities.has(left.aggressor ?? '')
                ? left.aggressor : undefined }).toEqual(NOTHING);
            expectInLockstep(peer, 0);
        }

        it('lifts a docked fleet off into the new room without the old one\'s '
            + 'times and names', async () => {
                const a = await makePeer('a', 100);
                await addEscort(a, 'escort a', 150);
                await step(900);
                const { hull, landed, fleet } = await dock(a);
                const { before, after } = await restart(a);
                restampHeldFleet(landed, fleet, before, after);
                await step(120);
                await liftOff(a, hull, fleet);
                await expectClean(a);
            }, SPEC_MS);

        it('so too when it lifts off before the new room has let it in',
            async () => {
                const a = await makePeer('a', 100);
                await addEscort(a, 'escort a', 150);
                await step(900);
                const { hull, landed, fleet } = await dock(a);
                const { before, after } = await restart(a);
                restampHeldFleet(landed, fleet, before, after);
                await liftOff(a, hull, fleet);
                await expectClean(a);
            }, SPEC_MS);

        it('leaves a docked fleet alone when the room is the same one',
            async () => {
                const a = await makePeer('a', 100);
                await addEscort(a, 'escort a', 150);
                await makePeer('b', -100);
                await step(300);
                const { landed, fleet } = await dock(a);
                const { before, after } = await reconnect(a);
                restampHeldFleet(landed, fleet, before, after);
                await step(300);
                expect(leftovers(fleet.landed[0].entity)).toEqual({
                    disabled: true, aggression: true, fired: true,
                    bribes: false, aggressor: FOE });
                expect(fleet.landed[0].entity.components
                    .has(CarriedClockComponent)).toBeFalse();
            }, SPEC_MS);
    });

    /**
     * A resync under way as the connection changes. The new id comes first
     * and the room's answer close behind it, and nothing steps while a page is
     * hidden, so the host may note both at once: the fleet the resync captured
     * goes back in all the same.
     */
    describe('a resync around a reconnect', () => {
        const resyncing = (peer: Peer) =>
            (peer.host as unknown as { resyncing: boolean }).resyncing;

        async function expectFleetBack(peer: Peer, others: Peer[],
            gone: string[] = []) {
            const from = relay.tick;
            await step(600);
            await archive.update();
            expectInLockstep(peer, from + 120);
            const after = peer.communicator.uuid;
            for (const [where, world] of [['archive', archive.archiveWorld],
                ...[peer, ...others].map(p => [p.name, p.world] as const)] as const) {
                expect(stamps(world, peer.shipUuid)).withContext(where)
                    .toEqual({ owner: after, controller: after });
                expect(stamps(world, 'escort a')).withContext(where)
                    .toEqual({ owner: after, controller: undefined });
                // (One each: whatever else is a's would be a double.)
                expect([...world?.entities ?? []].filter(([, entity]) =>
                    entity.components.get(MultiplayerData)?.owner === after)
                    .map(([uuid]) => uuid).sort()).withContext(where)
                    .toEqual(['escort a', peer.shipUuid]);
                for (const uuid of gone) {
                    expect(world?.entities.has(uuid))
                        .withContext(`${uuid} on ${where}`).toBeFalse();
                }
            }
        }

        async function scene(gate: IdentityGate | boolean,
            hostOptions: ConstructorParameters<typeof SimulationBridgeHost>[2] = {}) {
            const a = await makePeer('a', 100, { forwardIdentity: gate, hostOptions });
            await addEscort(a, 'escort a', 150);
            await addEscort(a, 'dead escort', 170, 1);
            const b = await makePeer('b', -100);
            await step(120);
            // It dies before the connection does: gone for good.
            a.client.removeEntity('dead escort');
            await step(60);
            return { a, b };
        }

        it('keeps the fleet when the id and the answer come at once', async () => {
            const gate = new IdentityGate();
            const { a, b } = await scene(gate);
            gate.closed = true;
            await reconnect(a);
            const resync = a.host.resync(true);
            await until(() => gate.answers > 0, 'the answer');
            gate.open();
            await resync;
            await expectFleetBack(a, [b], ['dead escort']);
        }, SPEC_MS);

        it('keeps it when the id comes before the answer, between two steps', async () => {
            const gate = new IdentityGate();
            const { a, b } = await scene(gate);
            gate.closed = true;
            await reconnect(a);
            const resync = a.host.resync(true);
            gate.open();
            await resync;
            await expectFleetBack(a, [b], ['dead escort']);
        }, SPEC_MS);

        it('keeps it through a second reconnect before the first one\'s id',
            async () => {
                const gate = new IdentityGate();
                const { a, b } = await scene(gate, { resyncRetryMs: 10 });
                gate.closed = true;
                await reconnect(a);
                const resync = a.host.resync(true);
                await until(() => gate.answers > 0, 'the answer');
                await reconnect(a);
                await sleep(50);
                gate.open();
                await resync;
                await expectFleetBack(a, [b], ['dead escort']);
            }, SPEC_MS);

        it('keeps it when the first attempt fails', async () => {
            const gate = new IdentityGate();
            const { a, b } = await scene(gate, { resyncRetryMs: 10 });
            gate.closed = true;
            await reconnect(a);
            const host = a.host as unknown as {
                reconstructFromRoom(...args: unknown[]): Promise<boolean>,
            };
            const rebuild = host.reconstructFromRoom.bind(host);
            let calls = 0;
            spyOn(host, 'reconstructFromRoom').and.callFake((...args) =>
                calls++ === 0 ? Promise.reject(new Error('a failed fetch'))
                    : rebuild(...args));
            const resync = a.host.resync(true);
            await until(() => gate.answers > 0, 'the answer');
            gate.open();
            await resync;
            await expectFleetBack(a, [b], ['dead escort']);
        }, SPEC_MS);

        it('keeps it in a room that started over', async () => {
            const gate = new IdentityGate();
            const { a, b } = await scene(gate);
            await stopServer();
            desyncs = [];
            reports = [];
            await startServer(port);
            gate.closed = true;
            await reconnect(a);
            await reconnect(b);
            const resync = a.host.resync(true);
            await until(() => gate.answers > 0, 'the answer');
            gate.open();
            await resync;
            await expectFleetBack(a, [b], ['dead escort']);
        }, SPEC_MS);

        it('gives up, and says so, when the id never comes', async () => {
            const { a } = await scene(false, {
                identityGraceMs: 50, resyncRetryMs: 10, resyncMaxAttempts: 2,
            });
            await reconnect(a);
            expect(await a.host.resync(true)).toBeFalse();
            expect(a.host.status().resyncFailed).toBeTrue();
            expect(a.host.snapshot().resyncFailed).toBeTrue();
        }, SPEC_MS);

        it('asks again on the new connection, and hears what the old room '
            + 'made of its ships before the server starts over', async () => {
            const a = await makePeer('a', 100);
            await addEscort(a, 'escort a', 150);
            await addOwnedShip(a, 'npc a', 400);
            const b = await makePeer('b', -100);
            await step(120);
            // (The timed retry would come some time in the outage or after it.
            // Here it is out of the way.)
            const every = globalThis.setInterval;
            spyOn(globalThis, 'setInterval').and.callFake(((
                fn: () => void, ms?: number) =>
                every(fn, ms === 3000 ? 600_000 : ms)) as typeof setInterval);
            // The request is lost with the connection.
            const close = halfOpen(a);
            void a.host.resync(true);
            close();
            await reconnect(a);
            const deadline = Date.now() + 10_000;
            while ((a.host.status().rollbackEvents?.['disowned'] ?? 0) === 0
                && Date.now() < deadline) {
                await step(1);
            }
            expect(resyncing(a)).toBeFalse();
            expect(stamps(a.world, 'npc a'))
                .toEqual({ owner: undefined, controller: undefined });

            await stopServer();
            desyncs = [];
            reports = [];
            await startServer(port);
            await reconnect(a);
            await reconnect(b);
            await expectFleetBack(a, [b], ['npc a']);
        }, SPEC_MS);

        const mineIn = (world: World | undefined, me?: string) =>
            [...world?.entities ?? []].filter(([, entity]) =>
                entity.components.get(MultiplayerData)?.owner === me)
                .map(([uuid]) => uuid).sort();
        const settle = async () => { await step(400); await archive.update(); };
        const lead = { initialLeadMs: 500, resyncRetryMs: 10 };

        /** The room's clock is ahead (this page was slow): what a sends next
         * is applied some ticks from now, for a as well. */
        const behind = async (a: Peer, act: () => void) => {
            relay.advanceTicks(25);
            const moved = () => a.host.status().rollbackEvents?.['retimed'] ?? 0;
            const before = moved();
            act();
            a.host.step(1);
            for (let i = 0; i < 400 && moved() === before; i++) { await sleep(2); a.host.step(0); }
            expect(moved()).withContext('the room moved the record on').toBeGreaterThan(before);
        };
        for (const during of [false, true]) {
            it('leaves out a ship whose removal is not applied yet'
                + (during ? ', a resync under way' : ''), async () => {
                const a = await makePeer('a', 100, { hostOptions: lead });
                await addEscort(a, 'escort a', 150);
                await step(120);
                await behind(a, () => a.client.removeEntity(a.shipUuid));
                expect(a.host['pendingInputs'].length).withContext('taken').toBe(0);
                expect(a.world.entities.has(a.shipUuid)).withContext('not applied yet').toBeTrue();
                if (during) {
                    const close = halfOpen(a);
                    void a.host.resync(true);
                    close();
                }
                await reconnect(a);
                await settle();
                expect(mineIn(archive.archiveWorld, a.communicator.uuid)).toEqual(['escort a']);
            }, SPEC_MS);
        }

        it('keeps a ship whose lift-off is not applied yet', async () => {
            const a = await makePeer('a', 100, { hostOptions: lead });
            await addEscort(a, 'escort a', 150);
            await step(120);
            a.client.removeEntity(a.shipUuid);
            await step(60);
            const ship = await makePlayerShip(a.world, a.worker.uuid!, 100);
            await a.client.addEntity(a.shipUuid, ship);
            await behind(a, () => undefined);
            expect(a.host['pendingInputs'].length).withContext('taken').toBe(0);
            expect(a.world.entities.has(a.shipUuid)).withContext('not applied yet').toBeFalse();
            await reconnect(a);
            await settle();
            expect(mineIn(archive.archiveWorld, a.communicator.uuid)).toEqual(['escort a', 'ship a']);
        }, SPEC_MS);

        for (const [again, uuids] of [
            [false, ['escort a']], [true, ['escort a', 'ship a']],
        ] as const) {
            it('leaves out a ship that lifted off and docked while the server '
                + 'started over, neither applied yet'
                + (again ? ', unless it lifted off once more' : ''), async () => {
                const a = await makePeer('a', 100, { hostOptions: lead });
                await addEscort(a, 'escort a', 150);
                await step(120);
                a.client.removeEntity(a.shipUuid);
                await step(60);
                const liftOff = async () => a.client.addEntity(a.shipUuid,
                    await makePlayerShip(a.world, a.worker.uuid!, 100));
                await stopServer(); desyncs = []; reports = [];
                await startServer(port);
                // Before the new room answers.
                await liftOff();
                a.client.removeEntity(a.shipUuid);
                if (again) { await liftOff(); }
                await reconnect(a);
                a.host.step();
                await until(() => !resyncing(a), 'the new room');
                await behind(a, () => undefined);
                expect(a.host['pendingInputs'].filter(input =>
                    'uuid' in input && input.uuid === a.shipUuid))
                    .withContext('taken').toEqual([]);
                expect(a.world.entities.has(a.shipUuid)).withContext('not applied yet').toBeFalse();
                await reconnect(a);
                await settle();
                expect(mineIn(archive.archiveWorld, a.communicator.uuid)).toEqual([...uuids]);
            }, SPEC_MS);
        }

        it('keeps a ship that lifted off again before the room took out the one '
            + 'that had docked', async () => {
            const a = await makePeer('a', 100, { hostOptions: lead });
            await addEscort(a, 'escort a', 150);
            await step(120);
            // The room puts the docking off. The server is gone before it
            // hears of the lift-off, which waits here for the docking.
            await behind(a, () => a.client.removeEntity(a.shipUuid));
            const ship = await makePlayerShip(a.world, a.worker.uuid!, 100);
            await stopServer(); desyncs = []; reports = [];
            await a.client.addEntity(a.shipUuid, ship);
            a.host.step(1);
            expect(a.host['rollback'].futureInputs().flat()
                .flatMap(({ inputs }) => inputs.map(({ kind }) => kind)))
                .withContext('still to come').toEqual(['removeEntity', 'addEntity']);
            await startServer(port);
            await reconnect(a);
            await settle();
            expect(mineIn(archive.archiveWorld, a.communicator.uuid)).toEqual(['escort a', 'ship a']);
        }, SPEC_MS);

        for (const known of [true, false]) {
            it('keeps a ship that lifted off '
                + (known ? 'after' : 'before') + ' word came that the room had '
                + 'put its docking off, the connection dropping next', async () => {
                const a = await makePeer('a', 100, { hostOptions: lead });
                await addEscort(a, 'escort a', 150);
                await step(120);
                const ship = await makePlayerShip(a.world, a.worker.uuid!, 100);
                const dock = () => a.client.removeEntity(a.shipUuid);
                if (known) {
                    await behind(a, dock);
                    await a.client.addEntity(a.shipUuid, ship);
                    a.host.step(1);
                } else {
                    relay.advanceTicks(25);
                    dock();
                    a.host.step(1);
                    await a.client.addEntity(a.shipUuid, ship);
                    a.host.step(1);
                    await until(() => a.host['remoteInputs'].length > 0, 'the echo');
                    // (That of the lift-off does not make it.)
                    a.host['remoteInputs'].splice(1);
                }
                goOffline(a);
                await step(60);
                expect(a.world.entities.has(a.shipUuid)).withContext('in space').toBeTrue();
                await reconnect(a);
                await settle();
                expect(mineIn(archive.archiveWorld, a.communicator.uuid)).toEqual(['escort a', 'ship a']);
            }, SPEC_MS);
        }

        it('keeps what a player does in the order it was done in, on the tick '
            + 'the room logs it at, and never holds the steering back for it', async () => {
            const a = await makePeer('a', 100, { hostOptions: lead });
            await addEscort(a, 'escort a', 150);
            await step(120);
            const own = () => relay.inputLog.filter(({ peerId, seq }) =>
                peerId === a.communicator.uuid && seq !== undefined);
            const tickOf = (seq: number) => a.host['sentRecords'].get(seq);
            const steer = (state: 'start' | false) => a.client.controlEvents([
                { action: 'accelerate', state }]);
            const speed = () => a.world.entities.get(a.shipUuid)!.components
                .get(MovementStateComponent)!.velocity.length;
            const first = a.host['nextSeq'];

            relay.advanceTicks(25);
            a.client.removeEntity('escort a');
            a.host.step(1);
            await addEscort(a, 'escort a', 150);
            a.host.step(1);
            // Steering, sent before the echoes come...
            steer('start');
            a.host.step(1);
            const pressed = speed();
            expect(pressed).withContext('at once').toBeGreaterThan(0);
            await until(() => a.host['remoteInputs'].length > 0, 'the echo');
            const rest = a.host['remoteInputs'].splice(1);
            a.host.step(0);
            const moved = tickOf(first)!;
            expect(moved).toBeGreaterThan(a.host.status().tick);
            expect(tickOf(first + 1)).withContext('the insertion after '
                + 'the removal').toBe(moved);
            expect(speed()).withContext('still under way').toBe(pressed);
            // ...and after the first one.
            steer(false);
            a.host.step(1);
            expect(tickOf(first + 3)).withContext('the next tick')
                .toBe(a.host.status().tick);

            await until(() => own().length >= first + 4, 'the room\'s log');
            expect(own().find(({ seq }) => seq === first + 1)!.tick)
                .withContext('where the room has it').toBe(moved);
            a.host['remoteInputs'].unshift(...rest);
            await settle();
            expect(mineIn(archive.archiveWorld, a.communicator.uuid)).toEqual(['escort a', 'ship a']);
            expect(desyncs).toEqual([]);
            expectInLockstep(a, relay.tick - 330);
        }, SPEC_MS);

        it('steers at once before, with and after an action the room puts off, '
            + 'and a tap ends after it began', async () => {
            const a = await makePeer('a', 100, { hostOptions: lead });
            await step(120);
            await behind(a, () => a.client.setTarget(a.shipUuid));
            const steer = (state: 'start' | false) => a.client.controlEvents([
                { action: 'accelerate', state }]);
            /** How many ticks on each record of the next step is, by kind. */
            const next = (act: () => void) => {
                const first = a.host['nextSeq'], tick = a.host.status().tick;
                act();
                a.host.step(1);
                return [...a.host['sentRecords']].filter(([seq]) => seq >= first)
                    .map(([seq, at]) => [a.host['rollback'].getInputs(at)!
                        .find(record => record.seq === seq)!.inputs
                        .map(({ kind }) => kind).join(), at - tick]);
            };
            const putOff = a.host['lastLoggedTick'] - a.host.status().tick;
            expect(putOff).toBeGreaterThan(10);
            expect(next(() => steer('start'))).toEqual([['control', 1]]);
            expect(next(() => a.client.setTarget(null)))
                .toEqual([['setTarget', putOff - 1]]);
            // (The key goes down and up again before a tick: the release is
            // held back for the next one.)
            expect(next(() => {
                steer(false);
                a.client.setTarget(a.shipUuid);
            })).toEqual([['control', 1], ['setTarget', putOff - 2]]);
            expect(next(() => {
                a.client.setTarget(null);
                steer('start');
                steer(false);
                steer('start');
            })).toEqual([['setTarget', putOff - 3], ['control', 1]]);
            expect(next(() => undefined)).toEqual([['control', 1]]);
            await settle();
            const own = relay.inputLog.filter(({ peerId, seq }) =>
                peerId === a.communicator.uuid && seq !== undefined);
            expect(own.map(({ tick }) => tick))
                .toEqual(own.map(({ tick }) => tick).sort((x, y) => x - y));
            expect(own.map(({ seq }) => seq))
                .toEqual(own.map(({ seq }) => seq).sort((x, y) => x! - y!));
            expect(desyncs).toEqual([]);
            expectInLockstep(a, relay.tick - 330);
        }, SPEC_MS);

        it('puts nothing off for what an earlier room logged', async () => {
            const a = await makePeer('a', 100);
            await step(300);
            a.client.setTarget(a.shipUuid);
            await step(20);
            expect(a.host['lastLoggedTick']).toBeGreaterThan(300);
            await stopServer(); desyncs = []; reports = [];
            await startServer(port);
            await reconnect(a);
            a.host.step();
            await until(() => !resyncing(a), 'the new room');
            await step(5);
            const seq = a.host['nextSeq'], tick = a.host.status().tick;
            expect(tick).toBeLessThan(100);
            a.client.setTarget(null);
            a.host.step(1);
            expect(a.host['sentRecords'].get(seq)! - tick).toBeLessThan(30);
        }, SPEC_MS);

        it('plays the ticks again that it takes the steering after an action '
            + 'from', async () => {
            const a = await makePeer('a', 100, { hostOptions: lead });
            const b = await makePeer('b', -100);
            await step(120);
            const speed = () => a.world.entities.get(a.shipUuid)!.components
                .get(MovementStateComponent)!.velocity.length;
            await behind(a, () => a.client.setTarget(a.shipUuid));
            const first = a.host['nextSeq'];
            const tickOf = (seq: number) => a.host['sentRecords'].get(seq)!;
            // An action put off, and steering at once after it; the room is
            // later still with both, and this page plays past that.
            a.client.setTarget(null);
            a.host.step(1);
            a.client.controlEvents([{ action: 'accelerate', state: 'start' }]);
            a.host.step(1);
            const steered = tickOf(first + 1);
            expect(steered).toBeLessThan(tickOf(first));
            relay.advanceTicks(5);
            a.host.step(relay.tick + 4 - a.host.status().tick);
            const before = speed();
            await until(() => a.host['remoteInputs'].length > 1, 'both echoes');
            const rest = a.host['remoteInputs'].splice(1);
            a.host.step(0);
            expect(tickOf(first + 1)).toBe(tickOf(first));
            expect(tickOf(first + 1)).toBeGreaterThan(steered);
            expect(tickOf(first + 1)).toBeLessThanOrEqual(a.host.status().tick);
            expect(speed()).withContext('for a few ticks only').toBeLessThan(before / 2);
            a.host['remoteInputs'].unshift(...rest);
            b.host.step(relay.tick - b.host.status().tick);
            const from = relay.tick;
            await settle();
            expect(desyncs).toEqual([]);
            expectInLockstep(a, from + 60);
        }, SPEC_MS);

        for (const [docks, before] of [
            [false, 1], [false, 2], [true, 1], [true, 2]] as const) {
            it('puts the fleet back after the old connection has gone, when its '
                + `last lift-off was still to come, ${before} on`
                + (docks ? ', the ship docked again' : ''), async () => {
                const a = await makePeer('a', 100);
                await addEscort(a, 'escort a', 150);
                const b = await makePeer('b', -100);
                await step(120);
                a.client.removeEntity(a.shipUuid);
                await step(60);
                // This page runs ahead of the room: the lift-off is for a
                // tick to come there, and the old connection's removePeer
                // for the one after it.
                a.host.step(8);
                await a.client.addEntity(a.shipUuid,
                    await makePlayerShip(a.world, a.worker.uuid!, 100));
                a.host.step(1);
                const kinds = () => relay.inputLog.filter(({ tick }) => tick > relay.tick)
                    .flatMap(({ inputs }) => inputs.map(({ kind }) => kind));
                await until(() => kinds().length > 0, 'the lift-off');
                const liftOff = relay.inputLog.at(-1)!.tick;
                // (The room loses the escort, which returns all the same.)
                serverInputs([{ kind: 'removeEntity', uuid: 'escort a' }]);
                relay.advanceTicks(liftOff - before - relay.tick);
                await reconnect(a);
                expect(kinds()).withContext('to come').toEqual(['addEntity', 'removePeer']);
                a.host.step();
                await until(() => !resyncing(a), 'the room');
                // (Time to load what it would put in, on its next tick.)
                spyOn(a.host as unknown as { earliestStamp(): number },
                    'earliestStamp').and.returnValue(-Infinity);
                for (let i = 0; i < 20; i++) { a.host.step(0); await sleep(2); }
                if (docks) { a.client.removeEntity(a.shipUuid); }
                await settle();
                const fleet = docks ? ['escort a'] : ['escort a', 'ship a'];
                for (const world of [archive.archiveWorld, a.world, b.world]) {
                    expect(mineIn(world, a.communicator.uuid)).toEqual(fleet);
                }
                expect(desyncs).toEqual([]);
            }, SPEC_MS);
        }

        it('puts back no escort while the room still has the old ship, which '
            + 'would take it along', async () => {
            const a = await makePeer('a', 100);
            await addEscort(a, 'escort a', 150);
            await step(120);
            const close = halfOpen(a);
            // The room loses the escort, which returns all the same.
            serverInputs([{ kind: 'removeEntity', uuid: 'escort a' }]);
            a.communicator['reconnectToken'] = undefined;
            const { before } = await reconnect(a);
            await step(60);
            expect(relay['roomPeers']().has(before)).withContext('half open').toBeTrue();
            close();
            await until(() => !relay['roomPeers']().has(before), 'gone');
            await settle();
            expect(mineIn(archive.archiveWorld, a.communicator.uuid)).toEqual(['escort a', 'ship a']);
        }, SPEC_MS);

        /** The connection goes half-open and a is back on a new one, without
         * the token that would retire it. What a does `meanwhile` is lost.
         * Returns the old one's close. */
        const backBeside = async (a: Peer, meanwhile?: () => void) => {
            const close = halfOpen(a);
            meanwhile?.();
            a.communicator['reconnectToken'] = undefined;
            const { before } = await reconnect(a);
            const held = () => relay['roomPeers']().has(before);
            expect(held()).withContext('half open').toBeTrue();
            return async () => {
                close();
                await until(() => !held(), 'gone');
            };
        };

        it('puts back no escort while the room still has the old ship of a '
            + 'player who has docked, the docking lost', async () => {
            const a = await makePeer('a', 100);
            await addEscort(a, 'escort a', 150);
            await step(120);
            // The room loses the escort, which returns all the same.
            serverInputs([{ kind: 'removeEntity', uuid: 'escort a' }]);
            const gone = await backBeside(a, () => {
                a.client.removeEntity(a.shipUuid);
                a.host.step(1);
            });
            await step(120);
            expect(stamps(a.world, a.shipUuid)).withContext('the old one').toBeDefined();
            expect(a.host['reinsertions'].has('escort a')).withContext('waits').toBeTrue();
            await gone();
            await settle();
            for (const world of [archive.archiveWorld, a.world]) {
                expect(mineIn(world, a.communicator.uuid)).toEqual(['escort a']);
            }
        }, SPEC_MS);

        for (const docked of [false, true]) {
            it('says with each frame whether the player\'s ship is still to be '
                + `put back (${docked ? 'docked: an escort is' : 'in space'})`, async () => {
                const a = await makePeer('a', 100);
                await addEscort(a, 'escort a', 150);
                await step(60);
                const said = () => a.host.snapshot().reentering ?? false;
                expect(said()).toBeFalse();
                const close = await backBeside(a, () => {
                    if (docked) {
                        a.client.removeEntity(a.shipUuid);
                        a.host.step(1);
                    }
                });
                await step(60);
                await until(() => !resyncing(a), 'the room again');
                expect(a.host['reinsertions'].size).toBe(docked ? 1 : 2);
                expect(said()).toBe(!docked);
                await close();
                await settle();
                expect(a.host['reinsertions'].size).toBe(0);
                expect(said()).toBeFalse();
                const rebuilt = a.host.resync(true);
                expect(said()).withContext('mid-resync').toBeTrue();
                await rebuilt;
                expect(said()).toBeFalse();
            }, SPEC_MS);
        }

        it('waits as long for the old connection to go when the room is at 2x',
            async () => {
                const a = await makePeer('a', 100);
                await addEscort(a, 'escort a', 150);
                a.host.setSpeedVote(true, true);
                await step(60);
                const close = await backBeside(a);
                await step(60);
                // (Until then it is at tick 0, where the room was at 1x.)
                await until(() => !resyncing(a), 'the room again');
                expect(a.host['roomClock'].speedAt(a.host.status().tick)).toBe(2);
                // Over the 60 s that the server may take to notice.
                for (let i = 0; i < 74; i++) {
                    a.host.step(100);
                    relay.advanceTicks(100);
                    await archive.update();
                    await sleep(2);
                }
                expect(a.host.status().tick).toBeGreaterThan(7200);
                expect([...a.host['reinsertions'].keys()].sort()).toEqual(['escort a', 'ship a']);
                await close();
                await settle();
                expect(mineIn(archive.archiveWorld, a.communicator.uuid)).toEqual(['escort a', 'ship a']);
            }, SPEC_MS);

        it('gives the old connection up after 90 s', async () => {
            const a = await makePeer('a', 100);
            await step(60);
            await backBeside(a);
            await step(30);
            const error = spyOn(console, 'error');
            a.host['oldConnectionHeld'].ms = 89_000;
            await step(30);
            expect(a.host['reinsertions'].size).toBe(1);
            await step(40);
            expect(a.host['reinsertions'].size).toBe(0);
            expect(error.calls.allArgs().flat().join()).toContain('Giving up re-inserting ship a');
        }, SPEC_MS);

        it('gives the old connection 90 s again at each reconnect', async () => {
            const a = await makePeer('a', 100);
            await step(60);
            const first = await backBeside(a);
            await step(30);
            a.host['oldConnectionHeld'].ms = 89_000;
            const second = await backBeside(a);
            await step(120);
            expect([...a.host['reinsertions'].keys()]).toEqual(['ship a']);
            await first();
            await second();
            await settle();
            expect(mineIn(archive.archiveWorld, a.communicator.uuid)).toEqual(['ship a']);
        }, SPEC_MS);

        it('keeps the fleet when its re-insertion is not applied yet', async () => {
            const a = await makePeer('a', 100, { hostOptions: lead });
            await addEscort(a, 'escort a', 150);
            await step(120);
            await reconnect(a);
            const n = () => a.host.status().rollbackEvents?.['reinserted'] ?? 0;
            for (let i = 0; i < 600 && n() === 0; i++) { await step(1); }
            await behind(a, () => undefined);
            await reconnect(a);
            await settle();
            expect(mineIn(archive.archiveWorld, a.communicator.uuid)).toEqual(['escort a', 'ship a']);
        }, SPEC_MS);

        it('returns an escort that died offline through a second drop before '
            + 'the id', async () => {
            const gate = new IdentityGate();
            const a = await makePeer('a', 100, { forwardIdentity: gate, hostOptions: { resyncRetryMs: 10 } });
            await addEscort(a, 'escort a', 150);
            await step(120);
            goOffline(a);
            a.world.emit(DeathEvent, a.world.resources.get(TimeResource)!, ['escort a']);
            await step(20);
            expect(a.world.entities.has('escort a')).toBeFalse();
            gate.closed = true;
            await reconnect(a);
            const resync = a.host.resync(true);
            await until(() => gate.answers > 0, 'the answer');
            await reconnect(a);
            gate.open();
            await resync;
            await settle();
            expect(mineIn(archive.archiveWorld, a.communicator.uuid)).toEqual(['escort a', 'ship a']);
        }, SPEC_MS);

        describe('a page whose line dropped while it joined', () => {
            /** It has the room's answer on the new connection, under the new
             * id, and never had anything in the room under the old one. */
            const joinsThroughADrop = () => makePeer('a', 100, {
                hostOptions: { resyncRetryMs: 10 },
                whileJoining: async ({ socket, communicator, room }) => {
                    const before = communicator.uuid;
                    socket.reconnect();
                    await until(() => retryClosed(socket) && communicator.uuid !== undefined
                        && communicator.uuid !== before
                        && room.peers.current.value.has(communicator.uuid), 'back while joining');
                },
            });
            /** `uuid` dies, for the room as for a. */
            const dies = async (a: Peer, uuid: string) => {
                a.world.emit(DeathEvent, a.world.resources.get(TimeResource)!, [uuid]);
                serverInputs([{ kind: 'removeEntity', uuid }]);
                await step(60);
                expect(a.world.entities.has(uuid)).withContext(`${uuid} died`).toBeFalse();
            };
            /** What is a's after another reconnect, in the room and for a. */
            const afterAnother = async (a: Peer) => {
                await reconnect(a);
                await settle();
                const mine = mineIn(archive.archiveWorld, a.communicator.uuid);
                expect(mineIn(a.world, a.communicator.uuid)).toEqual(mine);
                expect(desyncs).toEqual([]);
                return mine;
            };
            /** `uuid` as `world` has it, changed: what the client puts in for
             * it, or the room makes of it. */
            const changed = (a: Peer, uuid: string, change: (ship: Entity) => void) => {
                const serializer = a.world.resources.get(SerializerResource)!;
                const decoded = serializer.decode(structuredClone(
                    serializer.encode(a.world.entities.get(uuid)!)));
                if (isLeft(decoded)) { throw new Error(`${uuid} did not decode`); }
                change(decoded.right);
                return decoded.right;
            };

            const gone: [string, (a: Peer) => Promise<void>][] = [
                ['that died', a => dies(a, 'escort a')],
                ['released, that died', async a => {
                    await a.client.escortAction({ kind: 'releaseEscort', target: 'escort a' });
                    await step(60);
                    expect(a.world.entities.get('escort a')!.components
                        .has(PlayerEscortComponent)).withContext('released').toBeFalse();
                    await dies(a, 'escort a');
                }],
                ['another player took, that died', async a => {
                    const serializer = a.world.resources.get(SerializerResource)!;
                    serverInputs([{ kind: 'addEntity', uuid: 'escort a',
                        entity: serializer.encode(changed(a, 'escort a', ship => {
                            ship.components.set(MultiplayerData, { owner: 'another' });
                            ship.components.delete(PlayerEscortComponent);
                        })) }]);
                    await step(60);
                    await dies(a, 'escort a');
                }],
                ['in a new hull, that died', async a => {
                    a.client.removeEntity('escort a');
                    await step(60);
                    await addEscort(a, 'escort a', 150);
                    await step(60);
                    await dies(a, 'escort a');
                }],
                ['that the player took in', async a => {
                    a.client.removeEntity('escort a');
                    await step(60);
                }],
                ['from a bay, that died', async a => {
                    await a.client.addEntity('escort a', changed(a, 'escort a', ship => {
                        ship.components.set(BayFighterComponent, { bayWeaponId: SYNTHETIC.weapons.skiffBay });
                        // (A launch gives it both.)
                        ship.components.set(ReturnWhenTargetRemovedComponent, undefined);
                        ship.components.set(SourceComponent, 'ship a');
                    }));
                    await step(60);
                    await dies(a, 'escort a');
                }],
            ];
            for (const [what, happens] of gone) {
                it(`gets no escort back ${what}`, async () => {
                    const a = await joinsThroughADrop();
                    await addEscort(a, 'escort a', 150);
                    await step(120);
                    await happens(a);
                    expect(await afterAnother(a)).toEqual(['ship a']);
                }, SPEC_MS);
            }

            /** The player's ship is destroyed and respawns, on every world. */
            const respawns = async (a: Peer) => {
                let died = 0;
                const sub = a.world.events.get(DeathEvent).subscribe(() => { died++; });
                a.client.controlEvents([{ action: 'selfDestruct', state: 'start' }]);
                for (let i = 0; i < 600 && died === 0; i++) { await step(1); }
                sub.unsubscribe();
                expect(died).withContext('deaths').toBeGreaterThan(0);
                await step(30);
            };
            /** The player lifts off with another hull, and has 500 credits. */
            const changesHull = async (a: Peer) => {
                a.client.removeEntity('ship a');
                await step(60);
                const ship = await makePlayerShip(a.world, a.worker.uuid!, 100, SYNTHETIC.ships.warden);
                ship.components.set(CreditsComponent, { credits: 500 });
                await a.client.addEntity('ship a', ship);
                await step(60);
            };
            const own = (world: World | undefined) => {
                const ship = world!.entities.get('ship a')!.components;
                return [ship.get(ShipDataComponent)!.id, ship.get(CreditsComponent)!.credits];
            };

            for (const order of ['before', 'after'] as const) {
                it(`keeps the player's hull and money, changed ${order} a death`, async () => {
                    const a = await joinsThroughADrop();
                    await step(120);
                    if (order === 'before') { await changesHull(a); }
                    await respawns(a);
                    if (order === 'after') { await changesHull(a); }
                    expect(await afterAnother(a)).toEqual(['ship a']);
                    for (const world of [archive.archiveWorld, a.world]) {
                        expect(own(world)).toEqual([SYNTHETIC.ships.warden, 500]);
                    }
                }, SPEC_MS);
            }

            it('gets back what died offline after that, as anybody does', async () => {
                const a = await joinsThroughADrop();
                await addEscort(a, 'escort a', 150);
                await step(120);
                goOffline(a);
                a.world.emit(DeathEvent, a.world.resources.get(TimeResource)!, ['escort a']);
                await step(20);
                expect(a.world.entities.has('escort a')).toBeFalse();
                expect(await afterAnother(a)).toEqual(['escort a', 'ship a']);
            }, SPEC_MS);

            it('leaves a ship docked that had died and respawned', async () => {
                const a = await joinsThroughADrop();
                await step(120);
                await respawns(a);
                a.client.removeEntity('ship a');
                await step(60);
                expect(await afterAnother(a)).toEqual([]);
            }, SPEC_MS);

            it('keeps an escort that lives, its hull and its sale', async () => {
                const a = await joinsThroughADrop();
                await addEscort(a, 'escort a', 150);
                await step(60);
                a.client.removeEntity('escort a');
                await step(60);
                const ship = await makePlayerShip(a.world, a.worker.uuid!, 150, SYNTHETIC.ships.warden);
                ship.components.delete(ControlledByComponent);
                ship.components.set(PlayerEscortComponent, {
                    player: 'ship a', parent: 'ship a', provenance: 'captured', deal: NO_DEAL });
                ship.components.set(FormationComponent, { leader: 'ship a', slot: 0 });
                ship.components.set(DeathAIComponent, undefined);
                await a.client.addEntity('escort a', ship);
                await step(60);
                await a.client.escortAction({ kind: 'queueSale', target: 'escort a' });
                await step(60);
                expect(await afterAnother(a)).toEqual(['escort a', 'ship a']);
                for (const world of [archive.archiveWorld, a.world]) {
                    const { components } = world!.entities.get('escort a')!;
                    expect(components.get(ShipDataComponent)!.id).toBe(SYNTHETIC.ships.warden);
                    expect(components.get(PlayerEscortComponent)!.deal).toEqual({ kind: 'sale' });
                }
            }, SPEC_MS);
        });

        /** The escort goes into a's world while a is offline, and then dies
         * there, or is taken in by the client. */
        const goesInOfflineAnd = async (a: Peer, end: 'dies' | 'is taken in') => {
            for (let i = 0; i < 200 && !a.world.entities.has('escort a'); i++) { await step(1); }
            expect(a.world.entities.has('escort a')).withContext('went in').toBeTrue();
            if (end === 'dies') {
                a.world.emit(DeathEvent, a.world.resources.get(TimeResource)!, ['escort a']);
            } else {
                a.client.removeEntity('escort a');
            }
            await step(5);
            expect(a.world.entities.has('escort a')).withContext(end).toBeFalse();
            expect(a.socket.connected.value).withContext('still offline').toBeFalse();
            await reconnect(a);
            await settle();
            expect(mineIn(archive.archiveWorld, a.communicator.uuid)).toEqual(
                end === 'dies' ? ['escort a', 'ship a'] : ['ship a']);
            expect(mineIn(a.world, a.communicator.uuid)).toEqual(
                mineIn(archive.archiveWorld, a.communicator.uuid));
        };
        for (const end of ['dies', 'is taken in'] as const) {
            it('goes by what became of an escort whose re-insertion was still '
                + `waiting at the drop: it ${end}`, async () => {
                const a = await makePeer('a', 100);
                await addEscort(a, 'escort a', 150);
                await step(120);
                await reconnect(a);
                a.host.step();
                await until(() => !resyncing(a), 'the room');
                expect(a.world.entities.has('escort a')).toBeFalse();
                expect(a.host['reinsertions'].has('escort a')).toBeTrue();
                goOffline(a);
                await goesInOfflineAnd(a, end);
            }, SPEC_MS);

            it('goes by what became of an escort that lifted off offline: it '
                + end, async () => {
                const a = await makePeer('a', 100);
                await step(120);
                goOffline(a);
                await addEscort(a, 'escort a', 150);
                await goesInOfflineAnd(a, end);
            }, SPEC_MS);
        }

        it('takes out an escort by its old id that waits under a fresh one', async () => {
            const a = await makePeer('a', 100);
            const old = `${SYSTEM}:npc:7`;
            await addEscort(a, old, 150);
            await step(120);
            await stopServer(); desyncs = []; reports = [];
            await startServer(port);
            await reconnect(a);
            for (let i = 0; i < 600 && a.host['queuedReinsertions'].size === 0; i++) {
                a.host.step(0); await sleep(1);
                if (i % 5 === 0) { a.host.step(); relay.advanceTicks(1); }
            }
            a.client.removeEntity(old);
            await settle();
            expect(mineIn(archive.archiveWorld, a.communicator.uuid)).toEqual(['ship a']);
        }, SPEC_MS);

        /** Steps `a` in small turns, for its loading, until `there`. */
        const waitFor = async (a: Peer, there: () => boolean, what: string) => {
            for (let i = 0; i < 600 && !there(); i++) {
                a.host.step(0); await sleep(1);
                if (i % 5 === 0 && !there()) { a.host.step(); relay.advanceTicks(1); }
            }
            expect(there()).withContext(what).toBeTrue();
        };
        const startOver = async () => {
            await stopServer(); desyncs = []; reports = [];
            await startServer(port);
        };

        it('takes out an escort by the id the client knows when it has had '
            + 'two since (#513)', async () => {
            const a = await makePeer('a', 100, { hostOptions: lead });
            const old = `${SYSTEM}:npc:7`;
            await addEscort(a, old, 150);
            await step(120);
            await startOver();
            await reconnect(a);
            await waitFor(a, () => a.host['queuedReinsertions'].size > 0, 'queued');
            // The room takes it for a tick to come, and is gone before that.
            await behind(a, () => undefined);
            expect(mineIn(a.world, a.communicator.uuid)).toEqual([]);
            await startOver();
            await reconnect(a);
            a.host.step();
            await until(() => !resyncing(a), 'the second room');
            const waiting = [...a.host['reinsertions'].keys()];
            expect(waiting.length).toBe(2);
            expect(waiting).not.toContain(old);
            // The client was never shown it since the first room.
            a.client.removeEntity(old);
            await settle();
            for (const world of [archive.archiveWorld, a.world]) {
                expect(mineIn(world, a.communicator.uuid)).toEqual(['ship a']);
            }
        }, SPEC_MS);

        for (const [where, restarts] of [
            ['the same room', false], ['a room that started over', true]] as const) {
            it('gives an escort the orders that came while it waited to go '
                + `back into ${where}`, async () => {
                const a = await makePeer('a', 100);
                const id = restarts ? `${SYSTEM}:npc:7` : 'escort a';
                await addEscort(a, id, 150, 0, 'captured');
                await addEscort(a, 'escort b', 190, 1);
                await makePeer('b', -100);
                await step(120);
                const order = (kind: 'releaseEscort' | 'queueSale' | 'cancelSale', target: string) =>
                    a.client.escortAction({ kind, target });
                if (restarts) { await startOver(); }
                await reconnect(a);
                a.host.step();
                await until(() => !resyncing(a), 'the room');
                expect(a.host['reinsertions'].has(id)).toBeTrue();
                await order('queueSale', id);
                await order('cancelSale', id);
                await order('queueSale', id);
                await order('releaseEscort', 'escort b');
                a.host.step();
                await settle();
                for (const world of [archive.archiveWorld, a.world]) {
                    const mine = [...world!.entities].filter(([, { components }]) =>
                        components.has(PlayerEscortComponent));
                    expect(mine.length).withContext('escorts').toBe(1);
                    expect(mine[0]![0] === id).toBe(!restarts);
                    expect(mine[0]![1].components.get(PlayerEscortComponent)!.deal)
                        .toEqual({ kind: 'sale' });
                }
                expect(desyncs).toEqual([]);
            }, SPEC_MS);
        }

        /** a's prize of the first room, which goes back into one that started
         * over: as far as the room's answer. */
        const prizeReturns = async (options?: Parameters<typeof makePeer>[2]) => {
            const a = await makePeer('a', 100, options);
            const prize = `${SYSTEM}:npc:7`;
            await addEscort(a, prize, 150, 0, 'captured');
            await step(120);
            await startOver();
            await reconnect(a);
            a.host.step();
            await until(() => !resyncing(a), 'the room');
            expect(a.host['reinsertions'].has(prize)).toBeTrue();
            return { a, prize };
        };
        const escortsIn = (world: World | undefined) => [...world!.entities]
            .filter(([, { components }]) => components.has(PlayerEscortComponent));
        const dealsIn = (world: World | undefined) => escortsIn(world)
            .map(([, { components }]) => components.get(PlayerEscortComponent)!.deal);

        for (const shown of [false, true]) for (const how of ['release', 'take out'] as const) {
            it(`does not ${how} the first prize for a second of its number `
                + `that has just gone${shown ? ', the first shown' : ''}`, async () => {
                const { a, prize } = await prizeReturns();
                await settle();
                const [[first]] = escortsIn(a.world) as [[string, unknown]];
                expect(first).not.toBe(prize);
                expect(a.host['renamed'].has(prize)).toBeTrue();
                if (shown) {
                    a.client.snapshot();
                    expect(a.host['renamed'].has(prize)).toBeFalse();
                } else {
                    await addEscort(a, prize, 190, 1);
                    // (As if captured: no input of a's client named it.)
                    a.host['renamed'].set(prize, first);
                    await step(60);
                    expect(escortsIn(a.world).length).toBe(2);
                    serverInputs([{ kind: 'removeEntity', uuid: prize }]);
                    await step(5);
                }
                if (how === 'release') {
                    await a.client.escortAction({ kind: 'releaseEscort', target: prize });
                } else {
                    a.client.removeEntity(prize);
                }
                await settle();
                for (const world of [archive.archiveWorld, a.world]) {
                    expect(escortsIn(world).map(([uuid]) => uuid)).toEqual([first]);
                }
            }, SPEC_MS);
        }

        for (const again of ['none', 'reconnect', 'restart'] as const) for (const when of ['before', 'after'] as const) {
            it(`keeps an order given ${when} the ships were queued`
                + (again === 'none' ? '' : ` through a second ${again} before a tick takes them`), async () => {
                const { a, prize } = await prizeReturns();
                const sell = () => a.client.escortAction({ kind: 'queueSale', target: prize });
                if (when === 'before') { await sell(); }
                for (let i = 0; i < 600 && a.host['queuedReinsertions'].size === 0; i++) {
                    a.host.step(0); await sleep(1);
                    if (i % 20 === 19) { a.host.step(); }
                }
                if (when === 'after') { await sell(); }
                expect(a.host['pendingInputs'].map(({ kind }) => kind))
                    .toEqual(['addEntity', 'addEntity', 'escortAction']);
                if (again === 'restart') { await startOver(); }
                if (again !== 'none') { await reconnect(a); }
                await settle();
                for (const world of [archive.archiveWorld, a.world]) {
                    expect(dealsIn(world)).toEqual([{ kind: 'sale' }]);
                }
            }, SPEC_MS);
        }

        /** a's core cannot play the first tick that it is to once `now`: it
         * breaks, also as it goes back if `how` says so; or it says no, and is sound. */
        const refusing = (rust: boolean, how = 'breaks') => {
            const at = { now: false };
            const core = async (world: World): Promise<SimulationCoreFactory> => {
                const gameData = await getSyntheticGameData();
                if (rust) {
                    const make = await rustCoreFactory(await engineForSpec(gameData), world);
                    return options => {
                        const made = make(options);
                        if (how.startsWith('breaks')) {
                            breaksDown(made, () => at.now, how === 'breaks as it goes back' ? ['answers', 'restore'] : ['step']);
                            return made;
                        }
                        const calls = made['calls'], real = calls.exports;
                        Object.defineProperty(calls, 'exports', { configurable: true, value: new Proxy({}, {
                            get(_, name) {
                                if (name === 'step' && at.now) { throw new EngineSaysNo('made up'); }
                                return Reflect.get(real, name);
                            },
                        }) });
                        return made;
                    };
                }
                return options => {
                    const made = new TypeScriptCore(world, gameData, options);
                    const play = made.step.bind(made);
                    let refusal: string | undefined;
                    Object.defineProperty(made, 'refusal', { get: () => refusal });
                    made.step = () => {
                        if (at.now) { refusal = 'It cannot'; } else { play(); }
                    };
                    // (As the Rust one: it is where it was before it went back.)
                    const back = made.rollbackTo.bind(made);
                    made.rollbackTo = tick => {
                        if (at.now) { refusal = 'It cannot'; }
                        return refusal === undefined && back(tick);
                    };
                    return made;
                };
            };
            return { at, core };
        };
        for (const rust of [false, true]) for (const when of ['while the ships wait', 'in the tick that takes them',
            'in the tick that takes the ships, and the order after it',
            'offline, and the room starts over', 'offline, given while there is no engine'] as const) {
            it(`keeps an order to an escort that goes back when ${rust ? 'the Rust engine' : 'another core'} `
                + `cannot go on: ${when}`, async () => {
                const { at, core } = refusing(rust);
                const { a, prize } = await prizeReturns({ core, hostOptions: { resyncRetryMs: 10 } });
                const sell = () => a.client.escortAction({ kind: 'queueSale', target: prize });
                const later = /no engine|after it/.test(when);
                if (!later) { await sell(); }
                if (when.startsWith('in the tick')) {
                    await waitFor(a, () => a.host['queuedReinsertions'].size > 0, 'queued');
                    expect(a.host['pendingInputs'].map(({ kind }) => kind))
                        .toEqual(['addEntity', 'addEntity', ...later ? [] : ['escortAction' as const]]);
                }
                const offline = when.startsWith('offline');
                if (offline) { goOffline(a, { halfOpen: false }); }
                expect(a.host.status().coreRefusal).toBeUndefined();
                at.now = true;
                a.host.step();
                expect(resyncing(a)).withContext('on its way back').toBeTrue();
                if (later) { await sell(); }
                if (offline) {
                    await startOver();
                    await reconnect(a);
                }
                await until(() => !resyncing(a), 'the room');
                await settle();
                expect(a.host.status().coreRefusal).toMatch(rust ? /^The Rust engine broke down/ : /^It cannot$/);
                for (const world of [archive.archiveWorld, a.world]) {
                    expect(dealsIn(world)).toEqual([{ kind: 'sale' }]);
                    expect(escortsIn(world)[0][0]).not.toBe(prize);
                    expect(mineIn(world, a.communicator.uuid).length).withContext('ships').toBe(2);
                }
                expect(a.host['heldOrders']).toEqual([]);
                expect(desyncs).toEqual([]);
            }, SPEC_MS);
        }

        /**
         * a's engine gives up, and the line goes before the room has answered: the
         * room takes a's ships out with the connection, and has those back that a
         * brings. What a has done is in the room's log, with what it did to others:
         * a brings its ships as they are after it, or it would be half done.
         */
        describe('whose engine gives up (#529)', () => {
            const { ships } = SYNTHETIC;
            interface Scene { a: Peer, b: Peer, display: World }
            /** What a player has, as the client sees it. */
            const has = (world: World, uuid: string) => {
                const ship = world.entities.get(uuid)!.components;
                return {
                    hull: ship.get(ShipComponent)!.id, credits: ship.get(CreditsComponent)!.credits,
                    cargo: cargoOf(world, uuid), fuel: ship.get(FuelComponent)!.current,
                    disabled: ship.has(DisabledComponent),
                    missions: [...ship.get(MissionsComponent)?.keys() ?? []].sort(), bits: [...ship.get(ControlBitsComponent) ?? []].sort(),
                    outfits: [...ship.get(OutfitsStateComponent)!].map(([id, { count }]) => [id, count]).sort(),
                    escorts: [...world.entities].filter(([, { components }]) =>
                        components.get(PlayerEscortComponent)?.player === uuid)
                        .map(([id, { components }]) => [id, components.get(ShipComponent)!.id,
                            components.has(BayFighterComponent), components.get(PlayerEscortComponent)!.deal.kind]).sort(),
                };
            };
            const count = (outfits: ReturnType<typeof has>['outfits']) => outfits.reduce((sum, [, n]) => sum + Number(n), 0);
            const cargoOf = (world: World, uuid: string) =>
                [...world.entities.get(uuid)?.components.get(CargoComponent) ?? []].sort();
            const copyOf = (world: World, uuid: string): Entity => {
                const serializer = world.resources.get(SerializerResource)!;
                const copy = serializer.decode(structuredClone(serializer.encode(world.entities.get(uuid)!)));
                if (isLeft(copy)) { throw new Error(`Failed to copy ${uuid}`); }
                return copy.right;
            };
            /** The server puts `uuid`, as `change` leaves it, beside the ship `by`. */
            async function putBeside(uuid: string, by: string, change: (ship: Entity) => void) {
                await archive.update();
                const world = archive.archiveWorld!, ship = copyOf(world, uuid);
                const { position, rotation } = world.entities.get(by)!.components.get(MovementStateComponent)!;
                ship.components.set(MovementStateComponent, { ...ship.components.get(MovementStateComponent)!,
                    position, rotation, velocity: new Vector(0, 0) });
                change(ship);
                serverInputs([{ kind: 'addEntity', uuid, entity: world.resources.get(SerializerResource)!.encode(ship) }]);
                await step(10);
            }
            const press = async (peer: Peer, action: ControlEvent['action'], held = 3) => {
                peer.client.controlEvents([{ action, state: 'start' }]);
                await step(held);
                peer.client.controlEvents([{ action, state: false }]);
                await step(1);
            };
            const board = async (peer: Peer, target: string) => {
                await step(10);
                peer.client.setTarget(target);
                await step(5);
                await press(peer, 'board');
                await confirmed(peer);
            };
            const freight = (ship: Entity) => { ship.components.set(CargoComponent, new Map([['cargo:1', 7]])); };
            const hulk = (ship: Entity) => {
                freight(ship);
                ship.components.set(DisabledComponent, { repairAt: null, hulk: true });
            };
            /** (A ship that somebody flies is disabled by its armor alone.) */
            const shotUp = (ship: Entity) => {
                const { max } = ship.components.get(ArmorComponent)!;
                ship.components.set(ArmorComponent, new Stat({ current: max / 100, max, min: 0, recharge: 0 }));
            };
            const NPC = `${SYSTEM}:npc:`;
            const someNpc = (world: World) => {
                const id = [...world.entities].find(([uuid, { components }]) => uuid.startsWith(NPC)
                    // (Nobody boards a ship twice.)
                    && !components.has(PlayerEscortComponent) && !components.has(BoardedComponent))?.[0];
                expect(id).withContext('an NPC').toBeDefined();
                return id!;
            };
            /** An NPC that waits to be boarded, with cargo and money in it. */
            async function prey({ a, display }: Scene) {
                const id = someNpc(display);
                await putBeside(id, a.shipUuid, hulk);
                return id;
            }
            /** a's crew takes it, and the client is asked what it is to be. */
            async function taken(scene: Scene) {
                const { a, display } = scene;
                const session = () => display.entities.get(a.shipUuid)!.components.get(BoardingComponent);
                for (let attempt = 0; attempt < 40; attempt++) {
                    await board(a, await prey(scene));
                    await press(a, 'plunderCapture');
                    await confirmed(a);
                    if (session()?.capture === 'succeeded') { return; }
                    if (session()) { await press(a, 'plunderDone'); }
                    await step(10);
                }
                throw new Error('never captured');
            }
            /** An escort that it captured. */
            async function prize(scene: Scene) {
                const { a, display } = scene;
                await taken(scene);
                a.client.captureShip({ name: '', escort: true });
                await confirmed(a);
                await step(30);
                return [...display.entities].find(([, { components }]) =>
                    components.get(PlayerEscortComponent)?.player === a.shipUuid)![0];
            }
            /** A ship beside a's, which `needs` its help and can pay. (One that is
             * friendly repairs nobody; one that a has bought off does, for money.) */
            async function helper({ a, display }: Scene, needs: (ship: Entity) => void, boughtOff = false) {
                const id = someNpc(display);
                // (None is left to keep it busy with a fight.)
                serverInputs([...display.entities.keys()].filter(uuid => uuid.startsWith(NPC) && uuid !== id)
                    .map(uuid => ({ kind: 'removeEntity', uuid })));
                await putBeside(a.shipUuid, a.shipUuid, ship => {
                    ship.components.set(CreditsComponent, { credits: 50_000 });
                    needs(ship);
                });
                await putBeside(id, a.shipUuid, ({ components }) => {
                    components.set(GovtComponent, { id: boughtOff ? 'nova:129' : 'nova:130' });
                    components.set(NpcComponent, { aiType: boughtOff ? 3 : 1, mode: 'travel',
                        ...boughtOff ? { pacifiedFrom: a.shipUuid } : {} });
                    components.set(TargetComponent, { target: undefined });
                });
                return { act: async () => a.client.hail({ kind: 'requestAssistance', target: id }) };
            }

            interface Deed {
                hull: string,
                /** What comes before it. Gives what the player does, and to whom. */
                ready(scene: Scene): Promise<{ act(): Promise<unknown>, other?: string }>,
                /** The ticks until it is all done. */
                lasts?: number,
                /** It takes its time, more than there is between two answers. */
                flies?: boolean,
            }
            const DEEDS: Record<string, Deed> = {
                'the money of a boarded ship': { hull: ships.hulk, async ready(scene) {
                    const other = await prey(scene);
                    await board(scene.a, other);
                    return { other, act: () => press(scene.a, 'plunderCredits') };
                } },
                'the cargo of a boarded ship': { hull: ships.hulk, async ready(scene) {
                    const other = await prey(scene);
                    await board(scene.a, other);
                    return { other, act: () => press(scene.a, 'plunderCargo') };
                } },
                'the cargo of another player': { hull: ships.hulk, async ready({ a, b }) {
                    await putBeside(b.shipUuid, a.shipUuid, ship => { freight(ship); shotUp(ship); });
                    await board(a, b.shipUuid);
                    return { other: b.shipUuid, act: () => press(a, 'plunderCargo') };
                } },
                'the cargo that another player takes': { hull: ships.hulk, async ready({ a, b }) {
                    await putBeside(a.shipUuid, b.shipUuid, ship => { freight(ship); shotUp(ship); });
                    await board(b, a.shipUuid);
                    return { other: b.shipUuid, act: () => press(b, 'plunderCargo') };
                } },
                'a captured ship': { hull: ships.hulk, async ready(scene) {
                    await taken(scene);
                    return { act: async () => scene.a.client.captureShip({ name: '', escort: true }) };
                } },
                'a captured ship to fly': { hull: ships.hulk, async ready(scene) {
                    await taken(scene);
                    return { act: async () => scene.a.client.captureShip({ name: 'Prize' }) };
                } },
                'a fighter that left its bay': { hull: ships.warden, async ready({ a, display }) {
                    for (let i = 0; i < 9 && display.entities.get(a.shipUuid)!.components
                        .get(ActiveSecondaryWeapon)?.secondary !== SYNTHETIC.weapons.skiffBay; i++) {
                        await press(a, 'nextSecondary');
                    }
                    // (Until the bay lets one go at once.)
                    await step(90);
                    return { act: () => press(a, 'fireSecondary', 1) };
                } },
                'the fuel it bought': { hull: ships.hulk, lasts: 220, ready: scene => helper(scene, ({ components }) => {
                    const { max } = components.get(FuelComponent)!;
                    components.set(FuelComponent, new Stat({ current: 0, max, min: 0, recharge: 0 }));
                }) },
                'the fuel of a boarded ship': { hull: ships.hulk, async ready(scene) {
                    await putBeside(scene.a.shipUuid, scene.a.shipUuid, ({ components }) => {
                        const { max } = components.get(FuelComponent)!;
                        components.set(FuelComponent, new Stat({ current: 0, max, min: 0, recharge: 0 }));
                    });
                    const other = await prey(scene);
                    await board(scene.a, other);
                    return { other, act: () => press(scene.a, 'plunderFuel') };
                } },
                'a mission taken in flight, and its control bit': { hull: ships.hulk, async ready({ a }) {
                    await putBeside(a.shipUuid, a.shipUuid, ({ components }) => {
                        components.set(MissionsComponent, new Map());
                        components.set(ControlBitsComponent, new Set());
                    });
                    return { act: async () => a.client.acceptMission({ missionId: 'nova:128', bitsSet: [4242], mission: {
                        id: 'nova:128', acceptedDay: 1, acceptedAt: 'nova:128', travelPlanet: null, returnPlanet: null,
                        cargoType: -1, cargoQty: 0, cargoLoaded: false, travelDone: false, deadlineDay: null } }) };
                } },
                'an escort less that it released': { hull: ships.hulk, async ready(scene) {
                    const target = await prize(scene);
                    return { act: async () => scene.a.client.escortAction({ kind: 'releaseEscort', target }) };
                } },
                'an escort that is for sale': { hull: ships.hulk, async ready(scene) {
                    const target = await prize(scene);
                    return { act: async () => scene.a.client.escortAction({ kind: 'queueSale', target }) };
                } },
                'a round less that it fired': { hull: ships.corsair, async ready({ a, display }) {
                    for (let i = 0; i < 9 && display.entities.get(a.shipUuid)!.components
                        .get(ActiveSecondaryWeapon)?.secondary !== 'nova:129'; i++) {
                        await press(a, 'nextSecondary');
                    }
                    await step(90);
                    return { act: () => press(a, 'fireSecondary', 1) };
                } },
                'a fighter that came back to its bay': { hull: ships.warden, flies: true, async ready(scene) {
                    const { a, display } = scene;
                    await (await DEEDS['a fighter that left its bay'].ready(scene)).act();
                    await step(30);
                    const fighter = [...display.entities].find(([, { components }]) => components.has(BayFighterComponent)
                        && components.get(PlayerEscortComponent)?.player === a.shipUuid)![0];
                    return { act: async () => {
                        await press(a, 'returnToBay', 1);
                        for (let i = 0; i < 600 && display.entities.has(fighter); i++) { await step(1); }
                    } };
                } },
                'the repair it bought': { hull: ships.hulk, ready: scene => helper(scene, shotUp, true) },
            };

            /** Where the engine gives up, and how: `no` says so, and is sound. */
            const HOWS = ['breaks in a rollback', 'says no in a rollback', 'breaks in the next tick',
                // (While it is asked how things are, or to go back: before any tick.)
                'breaks as it goes back'] as const;
            type How = typeof HOWS[number];
            /** `back`: where between two ticks whose answers are always kept
             * (ANSWERS_EVERY) the deed comes, just before the engine gives up;
             * none: longer before than those are apart. */
            async function expectHad({ hull, ready, lasts = 0, flies = false }: Deed, how: How, rust: boolean, back?: number, lineHolds = false) {
                await stopServer();
                npcs = noLag = true;
                roomSeed = 1234;
                await startServer();
                const { at, core } = refusing(rust, how);
                const a = await makePeer('a', 0, { ship: hull, core, hostOptions: { resyncRetryMs: 10 } });
                const b = await makePeer('b', 2000, { ship: ships.hulk });
                const { display, fleet } = mirror(a);
                await step(60);
                const { act, other } = await ready({ a, b, display });
                await confirmed(a);
                await confirmed(b);
                while (back !== undefined && a.host['core'].tick % 15 !== back) { await step(1); }
                const before = has(display, a.shipUuid), goesBackTo = a.host['core'].tick;
                await act();
                await confirmed(a);
                await confirmed(b);
                if (back === undefined) { await step(Math.max(40, lasts)); }
                if (back === 1 && !flies) {
                    expect(a.host['core'].tick - goesBackTo).withContext('no answers in between').toBeLessThan(14);
                }
                await archive.update();
                expect(a.host.status().coreRefusal).toBeUndefined();
                const theRoom = archive.archiveWorld!, mine = has(display, a.shipUuid);
                const theirs = other === undefined ? undefined : cargoOf(theRoom, other);
                expect(mine).withContext('it was done').not.toEqual(before);

                if (!lineHolds) { goOffline(a, { halfOpen: false }); }
                at.now = true;
                if (how !== 'breaks in the next tick') {
                    expect(a.host['core'].rollbackTo(goesBackTo)).toBeFalse();
                }
                a.host.step();
                expect(resyncing(a)).toBeTrue();
                if (!lineHolds) { await reconnect(a); }
                await until(() => !resyncing(a), 'the room');
                await step(120);
                await archive.update();
                for (const world of [display, theRoom, b.world]) {
                    const { fuel, outfits, escorts, ...now } = has(world, a.shipUuid);
                    if (how.endsWith('in a rollback') || back === undefined || lineHolds) {
                        expect({ fuel, outfits, escorts, ...now }).toEqual(mine);
                        continue;
                    }
                    // (Since the deed's own tick it has only flown, and that is lost:
                    // fuel that flowed in.)
                    const { fuel: had, outfits: rounds, escorts: fighters, ...rest } = mine;
                    expect(now).toEqual(rest);
                    expect(had - fuel).toBeLessThan(7);
                    expect(escorts).toEqual(jasmine.arrayContaining(fighters));
                    expect(count(outfits) + escorts.length).withContext('a round is in the bay or flies')
                        .toBe(count(rounds) + fighters.length);
                }
                // (A boarded ship may blow itself up for it: tripPlunderSelfDestruct.)
                if (other !== undefined && (other === b.shipUuid || theRoom.entities.has(other))) {
                    expect(cargoOf(theRoom, other)).toEqual(theirs!);
                }
                // And the client owes nothing of it, nor has it in what it saves.
                expect(fleet.escortsToSave(a.shipUuid, display).map(({ uuid }) => uuid).sort())
                    .toEqual(has(display, a.shipUuid).escorts.map(([uuid]) => String(uuid)));
                expect(fleet.lost.map(({ uuid }) => uuid)).toEqual([]);
                expect(fleet.lostFighters).toEqual([]);
                expect(a.host.status().coreRefusal).toMatch(!rust ? /^It cannot$/
                    : how.startsWith('breaks') ? /^The Rust engine broke down/ : / is new to the Rust engine$/);
                expect(desyncs).toEqual([]);
            }
            /** a has just taken a boarded ship's cargo, with an escort that it has captured. */
            async function plundered(rust: boolean, how: How) {
                await stopServer();
                npcs = noLag = true;
                roomSeed = 1234;
                await startServer();
                const { at, core } = refusing(rust, how);
                const a = await makePeer('a', 0, { ship: ships.hulk, core, hostOptions: { resyncRetryMs: 10 } });
                const b = await makePeer('b', 2000, { ship: ships.hulk });
                const scene = { a, b, ...mirror(a) };
                await step(60);
                const escort = await prize(scene);
                const other = await prey(scene);
                await board(a, other);
                const goesBackTo = a.host['core'].tick;
                return { ...scene, at, escort, other, goesBackTo };
            }
            const nothingOwed = ({ lost, lostFighters }: FleetLedger) => {
                expect(lost.map(({ uuid }) => uuid)).toEqual([]);
                expect(lostFighters).toEqual([]);
            };

            for (const rust of [true, false]) for (const how of ['breaks in a rollback', 'says no in a rollback'] as const) {
                it(`has what it took when a late record is what makes it go back: ${rust ? `Rust ${how}` : `another core ${how}`}`, async () => {
                    const { a, b, at, display, fleet, other } = await plundered(rust, how);
                    // What the server says from now on comes late: one ship fewer, before a takes the cargo.
                    const host = a.host as unknown as { integrateStaged(record: InputRecord): void };
                    const take = host.integrateStaged.bind(a.host), late: InputRecord[] = [];
                    host.integrateStaged = record => { if (record.peerId === 'server') { late.push(record); } else { take(record); } };
                    const gone = [...display.entities.keys()].find(uuid => uuid.startsWith(NPC) && uuid !== other
                        && !display.entities.get(uuid)!.components.has(PlayerEscortComponent))!;
                    serverInputs([{ kind: 'removeEntity', uuid: gone }]);
                    await step(3);
                    await press(a, 'plunderCargo');
                    await confirmed(a);
                    expect(late.length).toBe(1);
                    expect(display.entities.has(gone)).toBeTrue();
                    const mine = has(display, a.shipUuid);
                    expect(mine.cargo).toEqual([['cargo:1', 7]]);
                    goOffline(a, { halfOpen: false });
                    at.now = true;
                    host.integrateStaged = take;
                    late.forEach(take);
                    const engine = a.host['core'], before = engine.tick;
                    a.host.step();
                    expect(before - late[0]!.tick).withContext('ticks late').toBeGreaterThan(2);
                    expect(engine.tick).withContext('it stands where it stood').toBe(before);
                    expect(resyncing(a)).toBeTrue();
                    await reconnect(a);
                    await until(() => !resyncing(a), 'the room');
                    await step(120);
                    await archive.update();
                    for (const world of [display, archive.archiveWorld!, b.world]) {
                        expect(has(world, a.shipUuid)).toEqual(mine);
                        expect(world.entities.has(gone)).toBeFalse();
                        if (world.entities.has(other)) { expect(cargoOf(world, other)).toEqual([]); }
                    }
                    nothingOwed(fleet);
                    expect(desyncs).toEqual([]);
                }, SPEC_MS);
            }

            /** What comes between the failure and the answer, and what there is of a's then. */
            const BETWEEN: Record<string, { lineHolds: boolean, act(scene: Awaited<ReturnType<typeof plundered>>): Promise<unknown>, ship: boolean }> = {
                'a landing, offline': { lineHolds: false, ship: false, act: async ({ a }) => a.client.removeEntity(a.shipUuid) },
                'a landing': { lineHolds: true, ship: false, act: async ({ a }) => a.client.removeEntity(a.shipUuid) },
                'its death in the room': { lineHolds: true, ship: false, act: async ({ a }) =>
                    serverInputs([{ kind: 'removeEntity', uuid: a.shipUuid }]) },
                // (As the first answer is there, and not taken yet.)
                ...Object.fromEntries([false, true].map(unheard => [`the line going once more${unheard ? ', unheard' : ''}`, { lineHolds: false, ship: true,
                    act: async ({ a }: { a: Peer }) => {
                        const host = a.host as unknown as { reconstructFromRoom(...args: unknown[]): Promise<boolean> };
                        const rebuild = host.reconstructFromRoom.bind(host);
                        let answered = false, go = () => { };
                        const hold = new Promise<void>(resolve => { go = resolve; });
                        host.reconstructFromRoom = async (...args) => {
                            host.reconstructFromRoom = rebuild;
                            answered = true;
                            await hold;
                            return await rebuild(...args);
                        };
                        await reconnect(a);
                        await until(() => answered, 'the answer');
                        goOffline(a, { halfOpen: unheard });
                        go();
                        await sleep(30);
                        expect(resyncing(a)).toBeTrue();
                    } }])),
            };
            for (const [what, { lineHolds, act, ship }] of Object.entries(BETWEEN)) for (const rust of [true, false]) {
                it(`has all once after ${what} before the room is back: ${rust ? 'Rust breaks' : 'another core says no'}`, async () => {
                    const scene = await plundered(rust, 'breaks in a rollback'), { a, b, at, display, fleet, escort, other, goesBackTo } = scene;
                    await press(a, 'plunderCargo');
                    await confirmed(a);
                    const mine = has(display, a.shipUuid);
                    expect(mine.cargo).toEqual([['cargo:1', 7]]);
                    if (!lineHolds) { goOffline(a, { halfOpen: false }); }
                    at.now = true;
                    expect(a.host['core'].rollbackTo(goesBackTo)).toBeFalse();
                    a.host.step();
                    expect(resyncing(a)).toBeTrue();
                    await act(scene);
                    if (!lineHolds) { await reconnect(a); }
                    await until(() => !resyncing(a), 'the room');
                    await step(200);
                    await archive.update();
                    for (const world of [display, archive.archiveWorld!, b.world]) {
                        expect(world.entities.has(a.shipUuid)).toBe(ship);
                        if (ship) { expect(has(world, a.shipUuid)).toEqual(mine); }
                        expect([...world.entities.values()].filter(({ components }) =>
                            components.get(PlayerEscortComponent)?.player === a.shipUuid).length).withContext('escorts').toBe(1);
                        if (world.entities.has(other)) { expect(cargoOf(world, other)).toEqual([]); }
                    }
                    expect(escort).toBeDefined();
                    nothingOwed(fleet);
                    expect(desyncs).toEqual([]);
                }, SPEC_MS);
            }
            for (const rust of [true, false]) for (const lineHolds of [true, false]) {
                it(`jumps on, once, when ${rust ? 'Rust breaks' : 'another core says no'} in it${lineHolds ? '' : ', and the line goes'}`, async () => {
                    const { a, b, at } = await plundered(rust, 'breaks in the next tick');
                    const snapshot = a.client.snapshot.bind(a.client), jumped: unknown[] = [];
                    a.client.snapshot = () => {
                        const frame = snapshot();
                        jumped.push(...frame.events.filter(({ name }) => name === FinishJumpEvent.name));
                        return frame;
                    };
                    await putBeside(a.shipUuid, a.shipUuid, ({ components }) => {
                        components.set(MovementStateComponent, { ...components.get(MovementStateComponent)!, position: new Position(5000, 0) });
                    });
                    a.client.setPlayerJumpRoute(['nova:129']);
                    await press(a, 'hyperjump');
                    await step(40);
                    if (!lineHolds) { goOffline(a, { halfOpen: false }); }
                    at.now = true;
                    a.host.step();
                    relay.advanceTicks(30);
                    if (!lineHolds) { await reconnect(a); }
                    await until(() => !resyncing(a), 'the room');
                    expect(jumped).toEqual([]);
                    await step(400);
                    await archive.update();
                    expect(jumped.length).toBe(1);
                    for (const world of [a.world, archive.archiveWorld!, b.world]) {
                        expect(world.entities.has(a.shipUuid)).toBeFalse();
                        expect([...world.entities.values()].filter(({ components }) =>
                            components.get(PlayerEscortComponent)?.player === a.shipUuid)).toEqual([]);
                    }
                    expect(desyncs).toEqual([]);
                }, SPEC_MS);
            }
            for (const how of HOWS) for (const what of ['the cargo of a boarded ship', 'a captured ship to fly']) {
                it(`has ${what} while the line holds: Rust ${how}`, () => expectHad(DEEDS[what], how, true, 1, true), SPEC_MS);
            }
            for (const [what, deed] of Object.entries(DEEDS)) {
                for (const how of HOWS) {
                    for (const back of [1, 8, undefined]) {
                        it(`has ${what} once: Rust ${how}, ${back === undefined ? 'long after it' : `at once, ${back}`}`,
                            () => expectHad(deed, how, true, back), SPEC_MS);
                    }
                }
                it(`has ${what} once: another core says no in a rollback, at once`,
                    () => expectHad(deed, 'says no in a rollback', false, 1), SPEC_MS);
            }
        });

        describe('and the keys', () => {
            /** What the keys left on a's ship. */
            const marks = (peer: Peer) => [archive.archiveWorld, peer.world].map(world => {
                const { components } = world!.entities.get(peer.shipUuid)!;
                const { turning, accelerating, turnTo } = components.get(MovementStateComponent)!;
                return {
                    firing: [...components.get(WeaponsStateComponent)!]
                        .filter(([, { firing }]) => firing).map(([id]) => id),
                    turning, accelerating, steered: turnTo !== null && turnTo !== undefined,
                };
            });
            const press = (peer: Peer, state: 'start' | false, ...actions: ControlAction[]) =>
                peer.client.controlEvents(actions.map(action => ({ action, state })));
            const still = { firing: [], turning: 0, accelerating: 0, steered: false };
            const all = ['firePrimary', 'turnLeft', 'accelerate'] as const;
            const busy = { firing: ['nova:128'], turning: -1, accelerating: 1, steered: false };

            /** a holds `all` down and loses the line. */
            const begin = async () => {
                const a = await makePeer('a', 0);
                await makePeer('b', 2000);
                await step(60);
                press(a, 'start', ...all);
                await step(60);
                expect(marks(a)).toEqual([busy, busy]);
                return a;
            };
            const lose = async (a: Peer) => {
                goOffline(a, { halfOpen: false });
                await reconnect(a);
                a.host.step();
                expect(resyncing(a)).toBeTrue();
            };
            const back = async (a: Peer) => {
                await until(() => !resyncing(a), 'the room');
                await step(300);
            };

            /** Until a's ship is on its way in, and has not been told yet. */
            const putBack = async (a: Peer) => {
                for (let i = 0; i < 2000 && a.host['owedControls'] === undefined; i++) {
                    a.host.step(); relay.advanceTicks(1); await sleep(1);
                }
                expect(a.host['owedControls']).toBe(a.shipUuid);
            };

            it('says with each frame that the ship is queued to go in, until it is there', async () => {
                const a = await begin();
                await lose(a);
                await putBack(a);
                expect(a.host['reinsertions'].has(a.shipUuid)).toBeFalse();
                expect(a.world.entities.has(a.shipUuid)).toBeFalse();
                expect(a.host.snapshot().reentering).toBeTrue();
                await step(60);
                expect(a.world.entities.has(a.shipUuid)).toBeTrue();
                expect(a.host.snapshot().reentering).toBeUndefined();
            }, SPEC_MS);

            // Keys that do something once, when they go down.
            const once = ['selfDestruct', 'land', 'hail', 'board', 'cloak', 'nextSecondary',
                'nearestTarget', 'returnToBay'] as const;
            for (const [what, keys, released] of [
                ['pressed once and let go', [...once, 'hyperjump', 'fireSecondary'], true],
                ['still down that does something once', once, false],
            ] as const) for (const offline of [false, true]) {
                it(`presses no key again that was ${what}`
                    + (offline ? ', while the line was down' : ''), async () => {
                    const a = await makePeer('a', 0);
                    await makePeer('b', 2000);
                    await step(60);
                    if (offline) { goOffline(a); }
                    press(a, 'start', ...keys);
                    await step(5);
                    if (released) { press(a, false, ...keys); }
                    await step(5);
                    await lose(a);
                    await back(a);
                    expect(a.world.entities.has(a.shipUuid)).toBeTrue();
                    const told = relay.inputLog.filter(({ peerId }) => peerId === a.communicator.uuid)
                        .flatMap(({ inputs }) => inputs)
                        .flatMap(input => input.kind === 'control' ? input.events : []);
                    expect(told.length).withContext('told of its keys').toBeGreaterThan(0);
                    expect(told.filter(({ state }) => state !== false)).toEqual([]);
                }, SPEC_MS);
            }

            it('lets go of what is let go while the room is asked for', async () => {
                const a = await begin();
                await lose(a);
                press(a, false, ...all);
                await back(a);
                expect(marks(a)).toEqual([still, still]);
            }, SPEC_MS);

            it('lets go of what was let go without a line', async () => {
                const a = await begin();
                goOffline(a, { halfOpen: false });
                press(a, false, ...all);
                for (let i = 0; i < 5; i++) { a.host.step(); }
                await reconnect(a);
                await back(a);
                expect(marks(a)).toEqual([still, still]);
            }, SPEC_MS);

            it('fires nothing on the way back that is not asked for', async () => {
                const a = await begin();
                goOffline(a, { halfOpen: false });
                press(a, false, ...all);
                // (Captured with the trigger down, as by an engine that lost
                // the ticks of the release.)
                for (const [, state] of a.world.entities.get(a.shipUuid)!
                    .components.get(WeaponsStateComponent)!) { state.firing = true; }
                await reconnect(a);
                a.host.step();
                await until(() => !resyncing(a), 'the room');
                const firing = new Set<boolean>();
                for (let i = 0; i < 300; i++) {
                    await step(1);
                    const weapons = a.world.entities.get(a.shipUuid)?.components.get(WeaponsStateComponent);
                    for (const [, state] of weapons ?? []) { firing.add(state.firing); }
                }
                expect([...firing]).toEqual([false]);
            }, SPEC_MS);

            it('goes on with what is still held, whatever other key comes next', async () => {
                const a = await begin();
                await lose(a);
                await back(a);
                expect(marks(a)).toEqual([busy, busy]);
                press(a, 'start', 'nextTarget');
                await step(60);
                expect(marks(a)).toEqual([busy, busy]);
                press(a, false, ...all);
                await step(60);
                expect(marks(a)).toEqual([still, still]);
            }, SPEC_MS);

            it('begins what is pressed while the room is asked for', async () => {
                const a = await begin();
                press(a, false, ...all);
                await step(5);
                await lose(a);
                press(a, 'start', ...all);
                await back(a);
                expect(marks(a)).toEqual([busy, busy]);
            }, SPEC_MS);

            it('follows the joystick', async () => {
                const a = await begin();
                press(a, false, ...all);
                a.client.analogControl({ heading: 1, throttle: 0.5 });
                await step(5);
                await lose(a);
                await back(a);
                const held = { ...still, accelerating: 0.5, steered: true };
                expect(marks(a)).toEqual([held, held]);
                await lose(a);
                a.client.analogControl({ heading: null, throttle: null });
                await back(a);
                expect(marks(a)).toEqual([still, still]);
            }, SPEC_MS);

            it('leaves the helm to the autopilot', async () => {
                const a = await begin();
                press(a, false, ...all);
                a.client.autopilot(`planet ${SYNTHETIC.planets.port}`);
                await step(60);
                const flown = () => [archive.archiveWorld, a.world].map(world =>
                    world!.entities.get(a.shipUuid)!.components.has(AutopilotComponent));
                expect(flown()).toEqual([true, true]);
                await lose(a);
                await until(() => !resyncing(a), 'the room');
                await step(30);
                expect(flown()).toEqual([true, true]);
            }, SPEC_MS);

            for (const pressed of [false, true]) {
                it('inside the no-jump zone, ' + (pressed
                    ? 'starts no jump for a jump key pressed after the arrival'
                    : 'starts the jump of a jump key held through the arrival'), async () => {
                    const a = await begin();
                    press(a, false, ...all);
                    a.client.setPlayerJumpRoute([SYNTHETIC.systems.kestrel]);
                    await step(60);
                    a.world.entities.get(a.shipUuid)!.components
                        .set(HyperspaceArrivalComponent, { at: 0 });
                    await lose(a);
                    a.client.controlEvents([{ action: 'hyperjump', state: pressed ? 'start' : 'repeat' }]);
                    await until(() => !resyncing(a), 'the room');
                    const jumps = new Set<boolean>();
                    for (let i = 0; i < 60; i++) {
                        await step(1);
                        const ship = archive.archiveWorld!.entities.get(a.shipUuid);
                        if (ship) { jumps.add(ship.components.has(JumpComponent)); }
                    }
                    expect(jumps.has(true)).toBe(!pressed);
                }, SPEC_MS);
            }

            it('tells the ship once, when the line goes again on its way back', async () => {
                const a = await begin();
                await lose(a);
                await putBack(a);
                await lose(a);
                press(a, false, 'turnLeft');
                await back(a);
                expect(marks(a)).toEqual([{ ...busy, turning: 0 }, { ...busy, turning: 0 }]);
                expect(a.host['owedControls']).toBeUndefined();
            }, SPEC_MS);

            it('tells a later ship of that name nothing', async () => {
                const a = await begin();
                await lose(a);
                await putBack(a);
                a.client.removeEntity(a.shipUuid);
                await a.client.addEntity(a.shipUuid, await makePlayerShip(a.world,
                    a.communicator.uuid!, 0, SYNTHETIC.ships.skiff));
                expect(a.host['owedControls']).toBeUndefined();
            }, SPEC_MS);

            it('keeps step with a player whose game does not do this', async () => {
                const a = await begin();
                const old = peers.find(({ name }) => name === 'b')!;
                const host = old.host as unknown as {
                    tellHeldControls(): void, withFireHeld(ship: EncodedEntity): EncodedEntity };
                host.tellHeldControls = () => { };
                host.withFireHeld = ship => ship;
                press(old, 'start', ...all);
                await step(60);
                for (const peer of [a, old]) {
                    goOffline(peer, { halfOpen: false });
                    await reconnect(peer);
                    peer.host.step();
                    await until(() => !resyncing(peer), 'the room');
                    const from = relay.tick;
                    await step(600);
                    await archive.update();
                    for (const each of [a, old]) { expectInLockstep(each, from + 120); }
                    expect(marks(a)).toEqual([busy, busy]);
                }
            }, SPEC_MS);
        });

        it('keeps the order of a sale and its cancelling while the ships load', async () => {
            const { a, prize } = await prizeReturns();
            await a.client.escortAction({ kind: 'queueSale', target: prize });
            for (let i = 0; i < 600 && !a.host['reinsertionInFlight']; i++) {
                a.host.step(); relay.advanceTicks(1);
                if (!a.host['reinsertionInFlight']) { await sleep(1); }
            }
            expect(a.host['reinsertionInFlight']).toBeTrue();
            void a.client.escortAction({ kind: 'cancelSale', target: prize });
            await until(() => !a.host['reinsertionInFlight'], 'loaded');
            expect(a.host['pendingInputs'].map(input => input.kind === 'escortAction'
                ? input.action.kind : input.kind))
                .toEqual(['addEntity', 'addEntity', 'queueSale', 'cancelSale']);
            await settle();
            for (const world of [archive.archiveWorld, a.world]) {
                expect(dealsIn(world)).toEqual([{ kind: 'none' }]);
            }
        }, SPEC_MS);

        for (const stepping of [false, true]) {
            it('does not return an escort the room had lost before the drop'
                + (stepping ? ', stepping' : ''), async () => {
                const a = await makePeer('a', 100);
                await addEscort(a, 'escort a', 150);
                await step(120);
                // The room loses it while a is connected; a resyncs with it
                // still in its world.
                serverInputs([{ kind: 'removeEntity', uuid: 'escort a' }]);
                relay.advanceTicks(5);
                const host = a.host as unknown as { reconstructFromRoom(...args: unknown[]): Promise<boolean> };
                const rebuild = host.reconstructFromRoom.bind(host);
                let answered = false, go = () => { };
                const hold = new Promise<void>(resolve => { go = resolve; });
                let first = true;
                spyOn(host, 'reconstructFromRoom').and.callFake(async (...args) => {
                    const ok = await rebuild(...args);
                    // (The game data of the answer takes a while to load.)
                    if (first) { first = false; answered = true; await hold; }
                    return ok;
                });
                expect(a.world.entities.has('escort a')).toBeTrue();
                const resync = a.host.resync(true);
                await until(() => answered, 'answer');
                expect(a.world.entities.has('escort a')).toBeFalse();
                await reconnect(a);
                if (stepping) { a.host.step(); }
                go();
                await resync;
                await settle();
                expect(mineIn(archive.archiveWorld, a.communicator.uuid)).toEqual(['ship a']);
            }, SPEC_MS);
        }

        it('does not ask for the room at every turn of a flapping connection', async () => {
            const a = await makePeer('a', 100);
            await step(60);
            let requests = 0, answers = 0;
            const relayAny = relay as unknown as { getFreshBaseline: () => unknown };
            const fresh = relayAny.getFreshBaseline;
            relayAny.getFreshBaseline = () => { answers++; return fresh(); };
            serverRoom.messages.subscribe(({ message }) => {
                if (unwrapRollbackMessage(message)?.kind === 'joinRequest') { requests++; }
            });
            const start = performance.now();
            void a.host.resync(true);
            for (let i = 0; i < 10; i++) {
                await reconnect(a);
            }
            // Four at once, and one every half second.
            const allowed = () => 5 + (performance.now() - start) / 500;
            expect(requests).toBeLessThanOrEqual(allowed());
            await until(() => !resyncing(a), 'the room');
            await settle();
            expect(mineIn(archive.archiveWorld, a.communicator.uuid)).toEqual(['ship a']);
            expect(answers).toBeLessThanOrEqual(allowed());
        }, SPEC_MS);

        it('leaves out a ship that docked while the room held its old copy', async () => {
            const a = await makePeer('a', 100);
            await addEscort(a, 'escort a', 150);
            await step(120);
            const close = halfOpen(a);
            a.communicator['reconnectToken'] = undefined;
            const { before } = await reconnect(a);
            await step(60);
            a.client.removeEntity(a.shipUuid);
            await step(30);
            await reconnect(a);
            await step(60);
            close();
            await until(() => !relay['roomPeers']().has(before), 'gone');
            await settle();
            expect(mineIn(archive.archiveWorld, a.communicator.uuid)).toEqual(['escort a']);
        }, SPEC_MS);

        it('keeps a ship that lifted off under an id that came and went '
            + 'between two steps', async () => {
            const a = await makePeer('a', 100);
            await addEscort(a, 'escort a', 150);
            await step(120);
            a.client.removeEntity(a.shipUuid);
            await step(60);
            await reconnect(a);
            // (The client stamps the hull with the connection it is on.)
            const ship = await makePlayerShip(a.world, a.worker.uuid!, 100);
            await a.client.addEntity(a.shipUuid, ship);
            await reconnect(a);
            await settle();
            expect(mineIn(archive.archiveWorld, a.communicator.uuid)).toEqual(['escort a', 'ship a']);
        }, SPEC_MS);

        it('puts a prize into a room that started over under a fresh id, the '
            + 'id and the answer coming at once', async () => {
            const gate = new IdentityGate();
            const a = await makePeer('a', 100, { forwardIdentity: gate });
            const old = `${SYSTEM}:npc:7`;
            await addEscort(a, old, 150);
            await step(120);
            await stopServer();
            desyncs = [];
            reports = [];
            await startServer(port);
            gate.closed = true;
            await reconnect(a);
            const resync = a.host.resync(true);
            await until(() => gate.answers > 0, 'the answer');
            gate.open();
            await resync;
            await settle();
            const mine = mineIn(archive.archiveWorld, a.communicator.uuid);
            expect(mine.length).toBe(2);
            expect(mine).toContain('ship a');
            expect(mine).not.toContain(old);
        }, SPEC_MS);

        /** The client takes the ship in (client/docking.ts) in the frame
         * pump, whatever the host is doing. */
        for (const [when, dock] of [
            ['just before the re-entry', async (peer: Peer) => {
                peer.client.removeEntity(peer.shipUuid);
                peer.host.step();
            }],
            ['while the room is rebuilt', async (peer: Peer) => {
                peer.host.step();
                expect(resyncing(peer)).toBeTrue();
                peer.client.removeEntity(peer.shipUuid);
            }],
        ] as const) {
            it(`does not put back a ship that docked ${when}`, async () => {
                const a = await makePeer('a', 100);
                await addEscort(a, 'escort a', 150);
                const b = await makePeer('b', -100);
                await step(120);
                const { after } = await reconnect(a);
                await dock(a);
                await step(300);
                await archive.update();
                for (const world of [a.world, b.world, archive.archiveWorld!]) {
                    expect(world.entities.has(a.shipUuid)).toBeFalse();
                    expect(stamps(world, 'escort a')?.owner).toBe(after);
                }
            }, SPEC_MS);
        }
    });

    describe('the reconnect token', () => {
        interface Connection {
            name: string;
            socket: SocketChannelClient;
            communicator: CommunicatorClient;
            room: Communicator;
            /** Every communicator frame this socket received. */
            frames: unknown[];
        }

        async function connect(name: string): Promise<Connection> {
            const socket = new SocketChannelClient({
                webSocketFactory: () => dial(port),
                warn: () => undefined,
            });
            sockets.push(socket);
            const frames: unknown[] = [];
            socket.message.subscribe(frame => frames.push(frame));
            const communicator = new CommunicatorClient(socket);
            const room = new MultiRoom(communicator).join(SYSTEM);
            await until(() => retryClosed(socket)
                && communicator.uuid !== undefined
                && room.peers.current.value.has(communicator.uuid),
                `${name} in the room`);
            return { name, socket, communicator, room, frames };
        }

        const tokenOf = (connection: Connection) =>
            connection.communicator['reconnectToken'] as string | undefined;

        /** Reconnects over a half-open drop, presenting `token` (the
         * connection's own by default). */
        async function reconnectWith(connection: Connection, token?: string) {
            const before = connection.communicator.uuid!;
            const dead = connection.socket.webSocket;
            dead.close = () => undefined;
            dead.send = () => undefined;
            if (token !== undefined) {
                connection.communicator['reconnectToken'] = token;
            }
            connection.socket.reconnect();
            await until(() => retryClosed(connection.socket)
                && connection.communicator.uuid !== before
                && connection.room.peers.current.value.has(
                    connection.communicator.uuid!),
                `${connection.name} back under a new uuid`);
            return { before, after: connection.communicator.uuid! };
        }

        /** Let the server handle whatever is in flight. */
        const settle = () => sleep(100);

        const serverPeers = () => serverRoom.peers.current.value;

        it('is issued per connection, fresh each time, and reaches no one else', async () => {
            const a = await connect('a');
            const b = await connect('b');
            const log = spyOn(console, 'log').and.callThrough();
            const warn = spyOn(console, 'warn').and.callThrough();
            const error = spyOn(console, 'error').and.callThrough();
            const first = tokenOf(a)!;
            expect(first).toMatch(/^[A-Za-z0-9_-]{43}$/); // 256 bits, base64url
            expect(tokenOf(b)).not.toBe(first);
            await reconnectWith(a);
            const second = tokenOf(a)!;
            expect(second).not.toBe(first);
            await settle();

            const carries = (frames: unknown[], token: string) =>
                frames.some(frame => JSON.stringify(frame,
                    (_key, value) => value instanceof Set ? [...value] : value)
                    .includes(token));
            expect(carries(b.frames, first)).toBeFalse();
            expect(carries(b.frames, second)).toBeFalse();
            expect(carries(a.frames, first)).toBeTrue();
            // Never logged, by the server or the clients.
            const logged = [log, warn, error].some(spy => spy.calls.allArgs()
                .some(args => args.some(arg => String(arg).includes(first)
                    || String(arg).includes(second))));
            expect(logged).toBeFalse();
        }, SPEC_MS);

        it('a wrong token retires nobody: the half-open old connection stays until the server notices', async () => {
            const a = await connect('a');
            const b = await connect('b');
            const { before, after } = await reconnectWith(a,
                'A'.repeat(43));
            await settle();
            expect(serverPeers().has(before)).toBeTrue();
            expect(serverPeers().has(after)).toBeTrue();
            expect(serverPeers().has(b.communicator.uuid!)).toBeTrue();
            expect(channel.clients.has(before)).toBeTrue();
        }, SPEC_MS);

        it('a spent token retires nobody, however often it is replayed', async () => {
            const a = await connect('a');
            const b = await connect('b');
            const spent = tokenOf(a)!;
            const first = await reconnectWith(a);
            await until(() => !serverPeers().has(first.before), 'a retired');
            // Replayed from another fresh connection, and by a itself.
            const c = await connect('c');
            const replayed = await reconnectWith(c, spent);
            const again = await reconnectWith(a, spent);
            await settle();
            expect(serverPeers().has(first.after)).toBeTrue();
            expect(serverPeers().has(again.before)).toBeTrue();
            expect(serverPeers().has(replayed.before)).toBeTrue();
            expect(serverPeers().has(b.communicator.uuid!)).toBeTrue();
        }, SPEC_MS);

        it('another client\'s token, from a connection already speaking, retires nobody and is not spent by it', async () => {
            const b = await connect('b');
            const mallory = await connect('mallory');
            const stolen = tokenOf(b)!;
            mallory.socket.send(CommunicatorMessage.encode({
                type: MessageType.reconnect, token: stolen,
            }));
            await settle();
            expect(serverPeers().has(b.communicator.uuid!)).toBeTrue();
            expect(channel.clients.has(b.communicator.uuid!)).toBeTrue();
            // b's own reconnect still retires its old connection with it.
            const { before } = await reconnectWith(b);
            await until(() => !serverPeers().has(before), 'b\'s old connection retired');
            expect(serverPeers().has(mallory.communicator.uuid!)).toBeTrue();
        }, SPEC_MS);

        it('grants no identity: the presenter gets a NEW uuid, and nothing the old connection owned', async () => {
            const a = await makePeer('a', 100);
            await addEscort(a, 'escort a', 150);
            await step(120);
            halfOpen(a);
            // Detach a's simulation, so nothing re-inserts the fleet: what
            // the token alone does to it is all that is left to see.
            peers.splice(peers.indexOf(a), 1);
            const { before, after } = await reconnect(a);
            await until(() => !relay['roomPeers']().has(before), 'retired');
            await step(60);
            await archive.update();
            expect(after).not.toBe(before);
            expect(archive.archiveWorld!.entities.has(a.shipUuid)).toBeFalse();
            expect(archive.archiveWorld!.entities.has('escort a')).toBeFalse();
            const stampedAfter = [...archive.archiveWorld!.entities.values()]
                .filter(entity => entity.components.get(MultiplayerData)?.owner === after
                    || entity.components.get(ControlledByComponent)?.peerId === after);
            expect(stampedAfter).toEqual([]);
        }, SPEC_MS);
    });

    describe('refused insertions are not silent', () => {
        function refusalsAt(peer: Peer) {
            const notices: { uuid: string, peer: string, reason: string }[] = [];
            peer.room.messages.subscribe(({ message }) => {
                const unwrapped = unwrapRollbackMessage(message);
                if (unwrapped?.kind === 'inputRefused') {
                    notices.push(unwrapped);
                }
            });
            return notices;
        }

        it('tells the sender, exactly once, and logs it once', async () => {
            const a = await makePeer('a', 100);
            const b = await makePeer('b', -100);
            const atA = refusalsAt(a);
            const atB = refusalsAt(b);
            await step(60);
            const warn = spyOn(console, 'warn').and.callThrough();
            // An insertion declaring another peer as its owner: the
            // ownership rule refuses it on every world (Trust model 5).
            const forged = await makePlayerShip(a.world, a.worker.uuid!, 300);
            forged.components.set(ControlledByComponent, { peerId: 'mallory' });
            forged.components.set(MultiplayerData, { owner: 'mallory' });
            await a.client.addEntity('forged', forged);
            await step(240);
            await archive.update();

            expect(atA.map(notice => notice.uuid)).toEqual(['forged']);
            expect(atA[0]!.peer).toBe(a.communicator.uuid!);
            expect(atA[0]!.reason).toContain('mallory');
            expect(atB).toEqual([]);
            const lines = (needle: string) => warn.calls.allArgs()
                .filter(args => String(args[0]).includes(needle)).length;
            expect(lines(`Refused ${a.communicator.uuid}'s addEntity of forged`))
                .withContext('the relay\'s log line').toBe(1);
            expect(lines('The room refused this peer\'s addEntity of forged'))
                .withContext('the peer\'s log line').toBe(1);
            // Nothing for a re-entry to fix: the forged owner was never
            // this peer's, so it stays refused and nobody desyncs.
            expect(a.host.status().identityRecoveryFailed).toBeUndefined();
            expect(desyncs).toEqual([]);
        }, SPEC_MS);

        /** An escort stamped by the worker's identity, as a worker-side
         * spawn is: after a reconnect the worker has not followed, the
         * OLD one. */
        async function insertWorkerStampedEscort(peer: Peer) {
            const escort = await makePlayerShip(peer.world, peer.worker.uuid!, 200);
            escort.components.delete(ControlledByComponent);
            await peer.client.addEntity('escort a', escort);
        }

        it('waits for an identity the room knows and the worker has not learned yet, then recovers', async () => {
            // The worker's forwarded identity lags the socket's past the
            // room's refusal of an insertion it made in the gap.
            const gate = new IdentityGate();
            const a = await makePeer('a', 100, { forwardIdentity: gate });
            const b = await makePeer('b', -100);
            const atA = refusalsAt(a);
            await step(120);
            gate.closed = true;
            const { after } = await reconnect(a);
            await insertWorkerStampedEscort(a);
            for (let i = 0; i < 100 && atA.length === 0; i++) {
                await step(10);
            }
            expect(atA.map(notice => notice.peer)).toEqual([after]);
            // Well inside the grace, the worker still waiting.
            await step(60);
            expect(a.host.status().identityRecoveryFailed).toBeUndefined();

            // The identity arrives: its change re-enters, the escort the
            // room refused going back in under the current id.
            gate.open();
            const recoveredAt = relay.tick;
            await step(900);
            await archive.update();

            expect(a.host.status().identityRecoveryFailed).toBeUndefined();
            // (The gap itself may be convicted: the worker played on under
            // an id the room no longer stamps. From the recovery on, none.)
            expectInLockstep(a, recoveredAt + 300,
                { convictionsFrom: recoveredAt + 300 });
            expectInLockstep(b, recoveredAt + 300,
                { convictionsFrom: recoveredAt + 300 });
            const owned = { owner: after, controller: undefined };
            expect(stamps(archive.archiveWorld, 'escort a')).toEqual(owned);
            expect(stamps(b.world, 'escort a')).toEqual(owned);
            expect(stamps(archive.archiveWorld, a.shipUuid))
                .toEqual({ owner: after, controller: after });
        }, SPEC_MS);

        it('reports the failure rather than loop when the worker never learns its identity', async () => {
            // The identity forwarding broken: nothing this worker inserts
            // under the id it has can ever be accepted.
            const a = await makePeer('a', 100, {
                forwardIdentity: false, hostOptions: { identityGraceMs: 300 },
            });
            await makePeer('b', -100);
            const atA = refusalsAt(a);
            await step(120);
            await reconnect(a);
            await step(30);
            await insertWorkerStampedEscort(a);
            for (let i = 0; i < 100 && !a.host.status().identityRecoveryFailed; i++) {
                await step(10);
            }
            expect(a.host.status().identityRecoveryFailed).toBeTrue();
            // One refusal, no re-entry to be refused again — and it stays
            // that way.
            expect(atA.length).toBe(1);
            await step(600);
            expect(atA.length).toBe(1);
        }, SPEC_MS);

        it('ends a never-recoverable identity in #333\'s terminal state, '
            + 'reported exactly once', async () => {
            // Integration of #354 with #333: the identity give-up takes
            // the resync give-up's one terminal path — the host frozen for
            // good, one frame announcing it, and the client's save and
            // `desynced` freeze (client/resync_failure.ts; the Reload
            // dialog on top of it is browser-only) — not a flag of its own.
            const a = await makePeer('a', 100, {
                forwardIdentity: false, hostOptions: { identityGraceMs: 300 },
            });
            await makePeer('b', -100);
            const announced: number[] = [];
            const live = { systemId: SYSTEM } as unknown as LiveSystem;
            const state = new ClientStateSlot();
            state.apply(s => arrive(claimSystem(beginTransit(enterGame(s), {
                kind: 'startup', from: undefined, to: SYSTEM,
                uuid: a.shipUuid, entity: new Entity(),
            }), { systemId: SYSTEM }), live));
            let saves = 0;
            const runtime = {
                state,
                saves: { saveNow: () => { saves++; return true; } },
            } as unknown as Parameters<typeof freezeOnResyncFailure>[0];
            // The frame pump's half (client/frame_pump.ts): a frame that
            // carries `resyncFailed` saves and freezes. (Snapshotted on
            // every step, even once frozen, to count the announcements.)
            pumps.push(() => {
                const frame = a.client.snapshot();
                if (frame.resyncFailed) {
                    announced.push(relay.tick);
                    if (liveSystem(state.state) === live) {
                        freezeOnResyncFailure(runtime, live);
                    }
                }
            });
            await step(120);
            await reconnect(a);
            await step(30);
            await insertWorkerStampedEscort(a);
            for (let i = 0; i < 100 && !a.host.status().identityRecoveryFailed; i++) {
                await step(10);
            }
            expect(a.host.status().identityRecoveryFailed).toBeTrue();
            expect(a.host.status().resyncFailed).toBeTrue();
            expect(a.host.status().joined).toBeFalse();
            const frozenAt = a.host.status().tick;
            await step(600);

            expect(announced.length).withContext('frames announcing it')
                .toBe(1);
            expect(saves).withContext('lost-sync saves').toBe(1);
            expect(state.state.kind).toBe('desynced');
            // Frozen: no stepping, no state sent, no further resync.
            expect(a.host.status().tick).toBe(frozenAt);
            const later = a.host.snapshot();
            expect(later.resyncFailed).toBeUndefined();
            expect(later.added).toEqual([]);
            expect(later.changed).toEqual([]);
            expect(await a.host.resync(true)).toBeFalse();
            expect(a.host.status().tick).toBe(frozenAt);
        }, SPEC_MS);

        it('re-enters on a refusal of an entity it holds under a stale id, at most three times', async () => {
            const a = await makePeer('a', 100);
            await addEscort(a, 'escort a', 150);
            await makePeer('b', -100);
            await step(120);
            const { before, after } = await reconnect(a);
            await step(600);
            expect(stamps(a.world, 'escort a')?.owner).toBe(after);
            const error = spyOn(console, 'error').and.callThrough();
            // A refusal of an escort this world still holds under the old
            // id (as a local application under it that the re-entry
            // missed would leave it): each one re-enters, re-stamped.
            const refuse = () => {
                a.world.entities.get('escort a')!.components.set(
                    MultiplayerData, { owner: before });
                a.worker.receiveMessage('server', wrapRollbackMessage({
                    kind: 'inputRefused', peer: after, tick: relay.tick,
                    uuid: 'escort a', input: 'addEntity',
                    reason: `declares owner ${before}`,
                }));
            };
            for (let attempt = 1; attempt <= 3; attempt++) {
                refuse();
                await step(300);
                // The re-entry rebuilt the world from the room, where the
                // escort is the current connection's.
                expect(stamps(a.world, 'escort a')?.owner)
                    .withContext(`re-entry ${attempt}`).toBe(after);
                expect(a.host.status().identityRecoveryFailed).toBeUndefined();
            }
            refuse();
            await step(30);
            expect(a.host.status().identityRecoveryFailed).toBeTrue();
            expect(error.calls.allArgs().filter(args =>
                String(args[0]).includes('giving up after 3 re-entries')).length)
                .toBe(1);
        }, SPEC_MS);
    });

    /**
     * Drops, reconnects, resyncs, restarts, dockings and lift-offs in random
     * order, some of them before the last has settled: at the end every world
     * has the player's fleet, each ship once. A few seeds here;
     * scripts/reconnect_fuzz.mjs runs any others. (The sockets are real, so a
     * seed fixes what is done, not when the answers come.)
     */
    describe('random reconnects', () => {
        const [first, last] = (process.env['RECONNECT_FUZZ_SEEDS'] ?? '1-3')
            .split('-').map(Number);
        const repeats = Number(process.env['RECONNECT_FUZZ_REPEAT'] ?? 1);
        /** For the script: a line for each run, and what a failed one did. */
        const report = process.env['RECONNECT_FUZZ_SEEDS'] === undefined
            ? () => undefined : (line: string) => console.info(line);

        async function run(seed: number) {
            let state = (seed * 7919 + 13) >>> 0;
            const r = () => {
                state = (state + 0x6D2B79F5) >>> 0;
                let t = state;
                t = Math.imul(t ^ (t >>> 15), t | 1);
                t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
                return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
            };
            const int = (lo: number, hi: number) => lo + Math.floor(r() * (hi - lo + 1));
            // Half the seeds have ships die while the player is offline, and
            // two in three a prize under an id that rooms make.
            const deaths = r() < 0.5, withPrize = r() < 2 / 3;
            const count = withPrize ? int(4, 14) : int(3, 9);

            const gate = new IdentityGate();
            const a = await makePeer('a', 100, { forwardIdentity: gate,
                hostOptions: { resyncRetryMs: 10 } });
            await addEscort(a, 'escort a', 150);
            await addEscort(a, 'dead escort', 170, 1);
            await addOwnedShip(a, 'npc a', 400);
            /** What the prize goes by: a new room gives it another id. */
            let prize = `${SYSTEM}:npc:7`;
            if (withPrize) {
                await addEscort(a, prize, 190, 2);
            }
            const named = ['ship a', 'escort a', 'dead escort', 'npc a'];
            pumps.push(() => {
                for (const [uuid, { components }] of a.world.entities) {
                    if (components.has(PlayerEscortComponent) && !named.includes(uuid)) {
                        prize = uuid;
                    }
                }
            });
            const b = await makePeer('b', -100);
            await step(60);
            a.client.removeEntity('dead escort');
            await step(40);

            let docked = false, restarted = false, dropped = false;
            let hasPrize = withPrize;
            const ops: string[] = [];
            const act: [weight: number, act: () => Promise<void> | void][] = [
                [25, async () => {
                    ops.push('reconnect'); dropped = true;
                    await reconnect(a);
                }],
                [8, async () => {
                    ops.push('halfOpenReconnect'); dropped = true;
                    halfOpen(a);
                    await reconnect(a);
                }],
                [10, () => {
                    ops.push('drop'); dropped = true;
                    goOffline(a);
                }],
                [10, () => {
                    ops.push(gate.closed ? 'open' : 'close');
                    if (gate.closed) { gate.open(); } else { gate.closed = true; }
                }],
                [15, () => {
                    ops.push('resync');
                    void a.host.resync(true);
                }],
                [20, async () => {
                    ops.push(docked ? 'lift' : 'dock');
                    if (docked) {
                        await a.client.addEntity(a.shipUuid,
                            await makePlayerShip(a.world, a.worker.uuid!, 100));
                    } else {
                        a.client.removeEntity(a.shipUuid);
                    }
                    docked = !docked;
                }],
                [8, async () => {
                    ops.push('restart'); restarted = true; dropped = true;
                    await stopServer(); desyncs = []; reports = [];
                    await startServer(port);
                    await reconnect(b);
                }],
            ];
            for (let i = 0; i < count; i++) {
                // (Every draw is made whatever the state is, so that a seed
                // does the same each time.)
                const [ahead, ticks] = [r() < 0.12, int(5, 40)];
                if (withPrize && ahead) {
                    ops.push(`behind${ticks}`);
                    relay.advanceTicks(ticks);
                }
                if (r() < 0.05 && hasPrize) {
                    ops.push('carry'); hasPrize = false;
                    a.client.removeEntity(prize);
                }
                let x = r() * act.reduce((sum, [weight]) => sum + weight, 0);
                await act.find(([weight]) => (x -= weight) < 0)![1]();
                // (By hand, in the world of the one core: with both at once
                // that would be a difference. The seed does the rest.)
                if (r() < 0.5 && deaths && SPEC_CORE !== 'both' && SPEC_CORE !== 'mixed' && !a.socket.connected.value
                    && a.world.entities.has('escort a') && !a.host['resyncing']) {
                    ops.push('offlineDeath');
                    a.world.emit(DeathEvent, a.world.resources.get(TimeResource)!, ['escort a']);
                    a.world['flush']();
                }
                const [wait, ms, few, many] = [r(), int(1, 40), int(1, 5), int(5, 80)];
                if (wait >= 0.3 && wait < 0.5) {
                    ops.push(`sleep${ms}`);
                    await sleep(ms);
                } else if (wait >= 0.5) {
                    const n = wait < 0.75 ? few : many;
                    ops.push(`step${n}`);
                    await step(n);
                }
            }
            gate.open();
            const live = () => a.socket.connected.value && a.communicator.uuid !== undefined
                && a.room.peers.current.value.has(a.communicator.uuid)
                && relay['roomPeers']().has(a.communicator.uuid);
            if (!live()) {
                ops.push('finalReconnect'); dropped = true;
                await reconnect(a);
                await until(live, 'a back');
            }
            await step(200);
            for (let i = 0; i < 40 && a.host['resyncing']; i++) { await step(20); }
            const settled = relay.tick;
            await step(420);
            await archive.update();

            const me = a.communicator.uuid;
            const problems: string[] = [];
            if (a.host.status().resyncFailed) { problems.push('the resync failed'); }
            for (const [where, world] of [['archive', archive.archiveWorld],
                ['a', a.world], ['b', b.world]] as const) {
                const mine = [...world?.entities ?? []].filter(([uuid, { components }]) =>
                    uuid !== 'npc a' && (named.includes(uuid)
                        || components.get(MultiplayerData)?.owner === me
                        || components.has(PlayerEscortComponent)))
                    .map(([uuid]) => named.includes(uuid) ? uuid : 'prize').sort();
                const want = ['escort a', ...(hasPrize ? ['prize'] : []),
                    ...(docked ? [] : ['ship a'])];
                if (mine.join() !== want.join()) {
                    problems.push(`${where} has [${mine}], not [${want}]`);
                }
                if (dropped && !restarted && stamps(world, 'npc a')?.owner !== undefined) {
                    problems.push(`${where}: npc a is still owned`);
                }
            }
            if (desyncs.some(({ tick }) => tick > settled)) { problems.push('a desync'); }
            report(`RESULT ${seed} ${problems.length > 0 ? 'BAD' : 'ok'} `
                + `${ops.join(' ')} || ${problems.join('; ')}`);
            if (problems.length > 0) {
                report(`LOG ${seed} ` + a.host['rollbackLog']
                    .filter(({ event }) => !['lateRecord', 'rollback', 'retimed'].includes(event))
                    .slice(-45).map(entry => JSON.stringify(entry)).join(' '));
            }
            expect(problems).withContext(ops.join(' ')).toEqual([]);
        }

        for (let seed = first; seed <= last; seed++) {
            for (let i = 1; i <= repeats; i++) {
                it(`seed ${seed}` + (repeats > 1 ? `, run ${i}` : ''),
                    () => run(seed), SPEC_MS);
            }
        }
    });
});
