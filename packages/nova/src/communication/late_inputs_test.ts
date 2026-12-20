import 'jasmine';
import { Angle } from 'nova_ecs/datatypes/angle';
import { Position } from 'nova_ecs/datatypes/position';
import { Vector } from 'nova_ecs/datatypes/vector';
import { MockCommunicator } from 'nova_ecs/plugins/mock_communicator';
import { MovementStateComponent } from 'nova_ecs/plugins/movement_plugin';
import { CommunicatorResource, MultiplayerData } from 'nova_ecs/plugins/multiplayer_plugin';
import { SerializerPlugin, SerializerResource } from 'nova_ecs/plugins/serializer_plugin';
import { TimePlugin, TimeResource } from 'nova_ecs/plugins/time_plugin';
import { World } from 'nova_ecs/world';
import { advanceSimulationDebt } from '../client/frame_pump.js';
import { staleDerivedComponents } from '../nova_plugin/core/index.js';
import { makeSystem, SIMULATION_STEP_MS } from '../nova_plugin/make_system.js';
import { ControlledByComponent } from '../nova_plugin/player/index.js';
import { makeShip } from '../nova_plugin/ship/index.js';
import { hashSimulationState } from '../nova_plugin/simulation_digest.js';
import { completeEntity } from '../nova_plugin/spawn/index.js';
import {
    InputRecord, unwrapRollbackMessage, wrapRollbackMessage,
} from './rollback_protocol.js';
import { RollbackRelay, SETTLE_WINDOW_MS } from './rollback_relay.js';
import { RoomArchive } from './room_archive.js';
import { MAX_LEAD_MS } from './send_lead.js';
import {
    MAX_UNCONFIRMED_TICKS, ROLLBACK_HISTORY_CAPACITY, SimulationBridgeHost,
} from './simulation_bridge_host.js';
import { applyInputRecords, loadInputRecordsGameData } from './simulation_input.js';
import { getSyntheticGameData } from './simulation_test_fixture.js';

/**
 * Late inputs (#362, rollback_relay.ts SETTLE_WINDOW_MS): the relay, its
 * archive and real bridge hosts over links that delay and stall, on a
 * virtual clock. Whatever the links do, every world must come to the same
 * state, each input must apply exactly once, and a player whose messages are
 * less than the window late must never have its own ship moved.
 */

interface Link {
    /** One way, ms. */
    delayMs: number;
    /** Stalls of this long, about every `everyMs`. */
    stalls?: { forMs: number, everyMs: number }[];
}

class Peer {
    host!: SimulationBridgeHost;
    world!: World;
    ready = false;
    debt = 0;
    pacing: ReturnType<SimulationBridgeHost['snapshot']>['pacing'];
    /** Every own record published, as the host stamped it. */
    readonly sent: InputRecord[] = [];
    stalledUntil = 0;
    /** A stall of one direction only. */
    readonly stalledWay = { up: 0, down: 0 };
    /** Its worker does nothing until then: no step, and what the room sent
     * waits in the queue. */
    busyUntil = 0;
    /** A worker that cannot keep up: at most this many ticks a second. */
    ticksPerSecond = Infinity;
    allowance = 0;
    lastPump?: number;
    nextStalls: number[];
    readonly lastDue = new Map<string, number>();
    constructor(readonly uuid: string, readonly comm: MockCommunicator,
        readonly link: Link) {
        this.nextStalls = (link.stalls ?? []).map(() => 0);
    }
}

class Room {
    now = 1000;
    readonly server = new MockCommunicator('server');
    readonly peers = new Map<string, Peer>();
    readonly relay: RollbackRelay;
    readonly archive: RoomArchive;
    /** The whole log (the relay's own is trimmed). */
    readonly logged: InputRecord[];
    private queue: { peer: Peer, way: 'up' | 'down', due: number,
        deliver: () => void }[] = [];
    /** The relay's own timers, and the server's event loop, which runs none
     * of them and reads nothing until serverStalledUntil. */
    private readonly timers: { due: number, ms: number, fire: () => void }[] = [];
    serverStalledUntil = 0;
    /** Archive updates run beside the room, as the server's do. */
    interleaveArchive = false;
    private archiving?: Promise<void>;
    private seed: number;
    private nextArchive = 1700;
    private nextFrame = 1000;
    readonly desyncs: unknown[] = [];
    speeds = new Set<number>();

    constructor(seed: number) {
        this.seed = seed;
        spyOn(performance, 'now').and.callFake(() => this.now);
        this.members();
        this.relay = new RollbackRelay(this.server, {
            roomSeed: 7,
            every: (ms, fire) => {
                this.timers.push({ due: this.now + ms, ms, fire });
                return () => { };
            },
            referenceHash: tick => this.archive.hashAt(tick),
            baseline: () => this.archive.latest,
            freshBaseline: () => this.archive.captureState(),
            onDesync: info => this.desyncs.push(info),
            speedVoteRefillMs: 0,
        });
        this.logged = [...this.relay.inputLog];
        this.archive = new RoomArchive(this.relay, async () =>
            makeSystem('nova:128', await getSyntheticGameData(), 'node'),
            { autoUpdate: false, intervalTicks: 600, name: 'late inputs spec' });
        // The server's end: what it sends goes through each peer's link.
        this.server.sendMessage = (message, destination) => {
            const to = destination === undefined ? [...this.peers.keys()]
                : typeof destination === 'string' ? [destination]
                    : [...destination as Iterable<string>];
            const rollback = unwrapRollbackMessage(message);
            if (rollback?.kind === 'inputs') {
                this.logged.push(rollback.record);
            }
            for (const uuid of to) {
                const peer = this.peers.get(uuid);
                if (peer) {
                    this.send(peer, 'down', () => peer.comm.messages.next(
                        { source: 'server', message: structuredClone(message) }));
                }
            }
        };
    }

    random() {
        this.seed = this.seed * 16807 % 2147483647;
        return this.seed / 2147483647;
    }

    private members() {
        const all = new Set(['server', ...this.peers.keys()]);
        this.server.peers.current.next(all);
        for (const { comm } of this.peers.values()) {
            comm.peers.current.next(all);
        }
    }

    private send(peer: Peer, way: 'up' | 'down', deliver: () => void) {
        peer.link.stalls?.forEach(({ forMs, everyMs }, i) => {
            if (this.now >= peer.nextStalls[i]!) {
                if (peer.nextStalls[i]! > 0) {
                    peer.stalledUntil = Math.max(peer.stalledUntil, this.now + forMs);
                }
                peer.nextStalls[i] = this.now + everyMs * (0.5 + this.random());
            }
        });
        // (In order, as the socket keeps them.)
        const due = Math.max(peer.lastDue.get(way) ?? 0,
            Math.max(this.now, peer.stalledUntil, peer.stalledWay[way])
            + peer.link.delayMs);
        peer.lastDue.set(way, due);
        this.queue.push({ peer, way, due, deliver });
    }

    /** A player enters, while the room goes on (`onFrame` as in run). */
    async enter(uuid: string, link: Link, onFrame?: (peer: Peer) => void):
        Promise<Peer> {
        return this.during(this.join(uuid, link), onFrame);
    }

    private async join(uuid: string, link: Link): Promise<Peer> {
        const gameData = await getSyntheticGameData();
        const world = await makeSystem('nova:128', gameData, 'worker');
        const peer = new Peer(uuid, new MockCommunicator(uuid), link);
        this.peers.set(uuid, peer);
        peer.comm.sendMessage = message => {
            const rollback = unwrapRollbackMessage(message);
            if (rollback?.kind === 'inputs') {
                peer.sent.push(structuredClone(rollback.record));
            }
            const copy = structuredClone(message);
            this.send(peer, 'up', () =>
                this.server.messages.next({ source: uuid, message: copy }));
        };
        this.members();
        peer.world = world;
        peer.world.resources.set(CommunicatorResource, peer.comm);
        peer.host = new SimulationBridgeHost(peer.world, gameData);
        expect(await peer.host.joinRoom(60_000)).toBeTrue();
        const ids = await gameData.ids;
        const ship = makeShip(await gameData.data.Ship.get([...ids.Ship].sort()[0]!));
        ship.components.set(ControlledByComponent, { peerId: uuid });
        ship.components.set(MultiplayerData, { owner: uuid });
        const movement = ship.components.get(MovementStateComponent)!;
        movement.position = new Position(80 * this.peers.size, 50);
        movement.rotation = new Angle(this.peers.size);
        movement.velocity = new Vector(0, 0);
        await completeEntity(peer.world, ship);
        await peer.host.addEntity(`ship ${uuid}`,
            peer.world.resources.get(SerializerResource)!.encode(ship));
        await peer.host.catchUpToRoomClock();
        peer.ready = true;
        return peer;
    }

    leave(uuid: string) {
        const peer = this.peers.get(uuid)!;
        peer.ready = false;
        // As a socket closes: after everything it sent has come through.
        this.send(peer, 'up', () => {
            if (this.peers.get(uuid) === peer) {
                this.peers.delete(uuid);
            }
            this.members();
        });
    }

    /** Runs `ms` of real time at 60 frames a second. */
    async run(ms: number, onFrame?: (peer: Peer) => void) {
        const until = this.now + ms;
        while (this.now < until) {
            // When the far end gets to a message.
            const readAt = ({ peer, way, due }: typeof this.queue[0]) =>
                Math.max(due, way === 'up' ? this.serverStalledUntil
                    : peer.busyUntil);
            this.queue.sort((a, b) => readAt(a) - readAt(b));
            this.timers.sort((a, b) => a.due - b.due);
            const message = this.queue[0];
            const messageAt = message ? readAt(message) : Infinity;
            const timer = this.timers[0]!;
            const timerAt = Math.max(timer.due, this.serverStalledUntil);
            const archiveAt = Math.max(this.nextArchive, this.serverStalledUntil);
            this.now = Math.max(this.now,
                Math.min(messageAt, timerAt, archiveAt, this.nextFrame));
            // (After a stall node runs the timers first, then the sockets.)
            if (timerAt <= this.now) {
                timer.due = this.now + timer.ms;
                timer.fire();
            } else if (messageAt <= this.now) {
                this.queue.shift()!.deliver();
            } else if (archiveAt <= this.now) {
                this.nextArchive = this.now + 1000;
                this.archiving = this.archive.update();
                if (!this.interleaveArchive) {
                    await this.archiving;
                }
            } else {
                this.nextFrame += SIMULATION_STEP_MS;
                for (const peer of this.peers.values()) {
                    if (peer.ready && this.now >= peer.busyUntil) {
                        onFrame?.(peer);
                        this.pump(peer);
                    }
                }
                // Staging, joins and resyncs go on between frames.
                await new Promise(resolve => setImmediate(resolve));
            }
        }
    }

    /** Runs until `done`, which goes on meanwhile. */
    async during<T>(done: Promise<T>, onFrame?: (peer: Peer) => void): Promise<T> {
        let finished = false;
        void done.finally(() => { finished = true; }).catch(() => { });
        while (!finished) {
            await this.run(50, onFrame);
        }
        return done;
    }

    private pump(peer: Peer) {
        const elapsedMs = this.now - (peer.lastPump ?? this.now - SIMULATION_STEP_MS);
        peer.lastPump = this.now;
        const step = advanceSimulationDebt({
            timeDebt: peer.debt, elapsedMs, paused: false,
            pendingSteps: 0, pacing: peer.pacing,
        });
        peer.debt = step.timeDebt;
        peer.allowance = Math.min(Math.max(6, step.steps),
            peer.allowance + peer.ticksPerSecond * elapsedMs / 1000);
        const steps = Math.min(step.steps, Math.floor(peer.allowance));
        peer.allowance -= steps;
        if (steps > 0) {
            const { frame } = peer.host.stepAndSnapshot(steps);
            peer.pacing = frame.pacing ?? peer.pacing;
            this.speeds.add(peer.pacing?.speed ?? 1);
        }
    }

    /** Stops every input, lets everything settle, parks all worlds on one
     * settled tick and returns each one's digest there, the log's own replay
     * among them. */
    async settle() {
        await this.run(4000);
        this.interleaveArchive = false;
        await this.archiving;
        const tick = () => Math.max(...[...this.peers.values()]
            .map(peer => frame(peer.world)));
        const parkAt = tick() + 1;
        for (const peer of this.peers.values()) {
            peer.ready = false;
            expect(peer.host.status().desyncCount).toBe(0);
            while (frame(peer.world) < parkAt) {
                peer.host.step();
            }
        }
        await this.run(3000);
        for (const peer of this.peers.values()) {
            peer.host.step(0);
        }
        const digests = new Map([...this.peers.values()].map(peer =>
            [peer.uuid, describe_(peer.world)] as const));
        // The log itself, replayed from genesis, up to the same tick.
        const replay = await makeSystem('nova:128', await getSyntheticGameData(), 'node');
        const log = this.logged;
        await loadInputRecordsGameData(replay, log);
        while (frame(replay) < parkAt) {
            const at = frame(replay) + 1;
            const records = log.filter(record => record.tick === at);
            if (records.length > 0) {
                applyInputRecords(replay, records);
            }
            replay.step();
            if (at % 60 === 0 && this.archive.hashAt(at) !== undefined) {
                expect(`${at} ${this.archive.hashAt(at)}`)
                    .toBe(`${at} ${hashSimulationState(replay).hash}`);
            }
        }
        digests.set('the log', describe_(replay));
        for (const world of [replay, this.archive.archiveWorld!,
            ...[...this.peers.values()].map(peer => peer.world)]) {
            expect(staleDerivedComponents(world)).toEqual([]);
        }
        return digests;
    }

    close() {
        this.archive.close();
        this.relay.close();
    }
}

const frame = (world: World) => world.resources.get(TimeResource)!.frame;

function describe_(world: World): string {
    const hashed = hashSimulationState(world);
    return JSON.stringify([frame(world), hashed.hash,
    [...hashed.entities].sort(([a], [b]) => a < b ? -1 : 1)]);
}

function expectAllAlike(digests: Map<string, string>) {
    const [[, first]] = digests as unknown as [[string, string]];
    for (const [who, digest] of digests) {
        expect(`${who} ${digest.slice(0, 200)}`).toBe(`${who} ${first.slice(0, 200)}`);
        expect(digest).toBe(first);
    }
}

describe('the settle window', () => {
    let room: Room;
    afterEach(() => room?.close());

    const KEYS = ['turnLeft', 'turnRight', 'accelerate', 'firePrimary'] as const;
    /** Taps keys at random. */
    function tapper(room: Room, chance = 0.08) {
        const down = new Map<Peer, Set<string>>();
        return (peer: Peer) => {
            if (room.random() > chance) {
                return;
            }
            const held = down.get(peer) ?? new Set();
            down.set(peer, held);
            const action = KEYS[Math.floor(room.random() * KEYS.length)]!;
            if (held.delete(action)) {
                peer.host.controlEvents([{ action, state: false }]);
            } else {
                held.add(action);
                peer.host.controlEvents([{ action, state: 'start' }]);
            }
        };
    }
    const count = (peer: Peer, event: string) =>
        peer.host.status().rollbackEvents?.[event] ?? 0;

    /** Every record a peer sent is in the log once, with the inputs it was
     * sent with. */
    function expectOnce(peer: Peer) {
        const own = room.logged.filter(record => record.peerId === peer.uuid);
        expect(own.map(record => record.seq)).toEqual(peer.sent.map(r => r.seq));
        expect(own.map(record => record.inputs)).toEqual(peer.sent.map(r => r.inputs));
        for (let i = 1; i < own.length; i++) {
            expect(own[i]!.tick).toBeGreaterThanOrEqual(own[i - 1]!.tick);
        }
    }

    it('leaves a player\'s own inputs where they were through stalls shorter '
        + 'than itself, and everyone agrees', async () => {
        room = new Room(11);
        const far = await room.enter('far', { delayMs: 25, stalls: [
            { forMs: 100, everyMs: 1500 }, { forMs: 350, everyMs: 4000 },
            { forMs: 800, everyMs: 9000 }] });
        const near = await room.enter('near', { delayMs: 5 });
        await room.run(30_000, tapper(room));
        // It did send late ones...
        const late = near.host.perfCounters();
        expect(late.rollbackMaxDepth).toBeGreaterThan(25);
        // ...and none was moved, nor was either ship frozen or rebuilt.
        for (const peer of [far, near]) {
            expect(peer.sent.length).toBeGreaterThan(50);
            for (const event of ['retimed', 'holdForRelay', 'lateRecord', 'resync']) {
                expect(`${peer.uuid} ${event} ${count(peer, event)}`)
                    .toBe(`${peer.uuid} ${event} 0`);
            }
        }
        expectAllAlike(await room.settle());
        expectOnce(far);
        expectOnce(near);
        expect(room.desyncs).toEqual([]);
    }, 240_000);

    it('moves what comes later than itself, and everyone still agrees', async () => {
        room = new Room(5);
        const far = await room.enter('far', { delayMs: 40, stalls: [
            { forMs: 1800, everyMs: 6000 }] });
        const near = await room.enter('near', { delayMs: 5 });
        await room.run(30_000, tapper(room));
        expect(count(far, 'retimed')).toBeGreaterThan(0);
        expect(count(far, 'lateRecord') + count(far, 'retimeTooOld')).toBe(0);
        expectAllAlike(await room.settle());
        expectOnce(far);
        expectOnce(near);
        expect(room.desyncs).toEqual([]);
    }, 240_000);

    it('holds across speed changes, a late joiner, a leaver and a forced '
        + 'resync, all while records come late', async () => {
        room = new Room(23);
        const stalls = [{ forMs: 350, everyMs: 2500 }, { forMs: 700, everyMs: 7000 }];
        const a = await room.enter('a', { delayMs: 30, stalls });
        const b = await room.enter('b', { delayMs: 60, stalls });
        const tap = tapper(room, 0.12);
        await room.run(5000, tap);
        for (const { host } of [a, b]) {
            host.setSpeedVote(true, true);
        }
        await room.run(8000, tap);
        expect([...room.speeds].sort()).toEqual([1, 2]);
        // Mid-flight, with a's and b's late records around the catch-up.
        const c = await room.enter('c', { delayMs: 20, stalls }, tap);
        await room.run(6000, tap);
        c.host.setSpeedVote(true, true);
        await room.run(6000, tap);
        expect(await room.during(b.host.resync(true), tap)).toBeTrue();
        await room.run(4000, tap);
        room.leave('a');
        await room.run(4000, tap);
        const d = await room.enter('d', { delayMs: 90, stalls }, tap);
        await room.run(6000, tap);
        for (const peer of [b, c, d]) {
            expect(count(peer, 'lateRecord') + count(peer, 'retimeTooOld')
                + count(peer, 'rollbackTooOld')).toBe(0);
        }
        expectAllAlike(await room.settle());
        for (const peer of [a, b, c, d]) {
            expectOnce(peer);
        }
        expect(room.desyncs).toEqual([]);
    }, 240_000);

    it('lets a player in whose game data loads slowly, without a resync',
        async () => {
            room = new Room(31);
            const tap = tapper(room, 0.2);
            const a = await room.enter('a', { delayMs: 20 });
            await room.run(4000, tap);
            // The catch-up's ships take longer to load than the rollback
            // ring is long, while a goes on pressing keys.
            const gameData = await getSyntheticGameData();
            const getShip = gameData.data.Ship.get.bind(gameData.data.Ship);
            const enteredAt = room.now;
            let slow = true;
            spyOn(gameData.data.Ship, 'get').and.callFake(async (...args) => {
                const ship = await getShip(...args);
                while (slow && room.now < enteredAt + 10_000) {
                    await new Promise(resolve => setTimeout(resolve, 1));
                }
                return ship;
            });
            const b = await room.enter('b', { delayMs: 20 }, tap);
            slow = false;
            await room.run(3000, tap);
            expect(count(b, 'lateRecord') + count(b, 'resync')).toBe(0);
            expectAllAlike(await room.settle());
            expectOnce(a);
        }, 240_000);

    it('takes what queued up behind a stall of the server\'s own, longer than '
        + 'itself, as it came', async () => {
        room = new Room(1501);
        const a = await room.enter('a', { delayMs: 30 });
        const b = await room.enter('b', { delayMs: 60 });
        const tap = tapper(room, 0.2);
        a.host.setSpeedVote(true, true);
        b.host.setSpeedVote(true, true);
        await room.run(3000, tap);
        for (const stallMs of [700, 1500]) {
            room.serverStalledUntil = room.now + stallMs;
            await room.run(stallMs + 2500, tap);
        }
        // One with a join waiting behind it.
        room.serverStalledUntil = room.now + 1500;
        await room.enter('c', { delayMs: 20 }, tap);
        await room.run(2000, tap);
        for (const peer of [a, b]) {
            expect(`${peer.uuid} ${count(peer, 'retimed')}`).toBe(`${peer.uuid} 0`);
            expect(count(peer, 'lateRecord') + count(peer, 'resync')).toBe(0);
        }
        expectAllAlike(await room.settle());
        expectOnce(a);
        expectOnce(b);
        expect(room.desyncs).toEqual([]);
    }, 240_000);

    it('rebuilds a world that applied an input the room never echoed, however '
        + 'lately it was rebuilt', async () => {
        room = new Room(83);
        // (The resync cooldown reads Date.now.)
        spyOn(Date, 'now').and.callFake(() => room.now);
        const a = await room.enter('a', { delayMs: 20 });
        const b = await room.enter('b', { delayMs: 50 });
        a.host.setSpeedVote(true, true);
        b.host.setSpeedVote(true, true);
        const tap = tapper(room, 0.25);
        await room.run(3000, tap);
        expect([...room.speeds]).toContain(2);
        // Its uplink stalls past the echo timeout (6 s), and again as the
        // rebuild is done.
        for (const stallMs of [6500, 9500]) {
            b.stalledWay.up = room.now + stallMs;
            await room.run(stallMs + 400, tap);
        }
        expect(count(b, 'echoMissing')).toBeGreaterThan(1);
        expect(count(b, 'resync')).toBe(2);
        await room.run(3000);
        expectAllAlike(await room.settle());
        expect(room.desyncs).toEqual([]);
    }, 240_000);

    /** How many of a peer's records the relay logged elsewhere than where it
     * had applied them. */
    function moved(peer: Peer) {
        const stamped = new Map(peer.sent.map(record => [record.seq, record.tick]));
        return room.logged.filter(record => record.peerId === peer.uuid
            && record.tick !== stamped.get(record.seq)).length;
    }

    it('leaves a player far from the server its inputs when its machine was '
        + 'busy for seconds, and when it cannot keep up', async () => {
        room = new Room(47);
        const far = await room.enter('far', { delayMs: 250 });
        const tap = tapper(room, 0.5);
        await room.run(3000, tap);
        // A hidden tab: the first keys back come before the clock has
        // caught up.
        for (let i = 0; i < 3; i++) {
            far.busyUntil = room.now + 5000;
            await room.run(6500, tap);
        }
        expect(`hidden ${moved(far)}`).toBe('hidden 0');
        far.ticksPerSecond = 50;
        await room.run(9000, tap);
        expect(room.relay.tick - frame(far.world)).toBeGreaterThan(
            room.relay.tick - room.relay.settledTick);
        expect(`slow ${moved(far)}`).toBe('slow 0');
        expectAllAlike(await room.settle());
        expect(room.desyncs).toEqual([]);
    }, 240_000);

    it('holds through a random mix of it all: returns on the same socket, '
        + 'stalls of the server, rebuilds and speed changes', async () => {
        room = new Room(107);
        room.interleaveArchive = true;
        const tap = tapper(room, 0.2);
        const pick = (below: number) => Math.floor(room.random() * below);
        const link = () => ({
            delayMs: 10 + pick(140),
            stalls: [{ forMs: 200 + pick(700), everyMs: 2000 + pick(4000) }],
        });
        const names = ['a', 'b', 'c'];
        await room.enter('a', link(), tap);
        await room.enter('b', link(), tap);
        let fast = false;
        for (const event of ['speed', 'stall', 'return', 'rebuild', 'return',
            'stall', 'speed', 'rebuild', 'stall', 'return']) {
            const name = names[pick(names.length)]!;
            const peer = room.peers.get(name);
            if (event === 'speed') {
                fast = !fast;
                for (const { host } of room.peers.values()) {
                    host.setSpeedVote(fast, true);
                }
            } else if (event === 'stall') {
                room.serverStalledUntil = room.now + 200 + pick(2500);
            } else if (event === 'return') {
                if (peer && room.peers.size > 1) {
                    // A key goes down on the way out, as a wormhole's does.
                    peer.host.controlEvents([{ action: 'accelerate', state: 'start' }]);
                    peer.host.step(1);
                    room.leave(name);
                    while (room.peers.get(name) === peer) {
                        await room.run(10, tap);
                    }
                }
                (await room.enter(name, link(), tap)).host.setSpeedVote(fast, true);
            } else {
                const { host } = peer ?? room.peers.get('a') ?? room.peers.get('b')!;
                expect(await room.during(host.resync(true), tap)).toBeTrue();
            }
            await room.run(300 + pick(2500), tap);
        }
        for (const peer of room.peers.values()) {
            expect(`${peer.uuid} ${count(peer, 'lateRecord')}`).toBe(`${peer.uuid} 0`);
        }
        expectAllAlike(await room.settle());
        expect(room.desyncs).toEqual([]);
    }, 240_000);

    it('fits the rollback ring at 2x, with a second of stalled traffic to '
        + 'spare', () => {
        const at2x = (ms: number) => Math.ceil(ms / SIMULATION_STEP_MS * 2);
        const steady = at2x(MAX_LEAD_MS) + at2x(SETTLE_WINDOW_MS) + at2x(250);
        expect(steady + at2x(1000)).toBeLessThan(MAX_UNCONFIRMED_TICKS);
        // (A record lands at the confirmed tick + 1 at the earliest, so the
        // tick to restore is the confirmed one itself.)
        expect(MAX_UNCONFIRMED_TICKS).toBeLessThan(ROLLBACK_HISTORY_CAPACITY);
    });
});

describe('an own record\'s echo', () => {
    it('is applied when neither this world nor its catch-up had the record',
        () => {
            const comm = new MockCommunicator('me');
            comm.peers.current.next(new Set(['server', 'me']));
            comm.sendMessage = () => { };
            const world = new World('echo test world');
            world.addPlugin(SerializerPlugin);
            world.addPlugin(TimePlugin);
            world.resources.set(CommunicatorResource, comm);
            const host = new SimulationBridgeHost(world, {} as never);
            host.step(100);
            const echo = (seq: number) => {
                comm.messages.next({ source: 'server', message: wrapRollbackMessage({
                    kind: 'inputs', record: { peerId: 'me', tick: 95, seq, inputs: [
                        { kind: 'control', events: [{ action: 'turnLeft', state: 'start' }] },
                    ] } }) });
                host.step(1);
            };
            echo(5);
            expect(host.status().rollbackEvents).toEqual(
                { echoUnknown: 1, rollback: 1 });
            // Its own, at the tick it applied it: nothing to do.
            host.controlEvents([{ action: 'turnLeft', state: false }]);
            host.step(1);
            echo(0);
            expect(host.status().rollbackEvents!['echoUnknown']).toBe(1);
        });
});

describe('the tick a key goes on, for a peer behind the room\'s clock', () => {
    /** A host at tick 100, told the clock stands at `tick`. */
    function behind(tick: number) {
        const clock = spyOn(performance, 'now').and.returnValue(1000);
        const comm = new MockCommunicator('me');
        comm.peers.current.next(new Set(['server', 'me']));
        const stamps: number[] = [];
        comm.sendMessage = message => {
            const rollback = unwrapRollbackMessage(message);
            if (rollback?.kind === 'inputs') {
                stamps.push(rollback.record.tick);
            }
        };
        const world = new World('stamp test world');
        world.addPlugin(SerializerPlugin);
        world.addPlugin(TimePlugin);
        world.resources.set(CommunicatorResource, comm);
        const host = new SimulationBridgeHost(world, {} as never);
        host.step(100);
        comm.messages.next({ source: 'server', message: wrapRollbackMessage(
            { kind: 'tickSync', tick, settled: tick - 60 }) });
        /** Answers the host's round-trip probe, this long after it. */
        const answerProbe = (roundTripMs: number) => {
            clock.and.returnValue(1000 + roundTripMs);
            comm.messages.next({ source: 'server', message: wrapRollbackMessage(
                { kind: 'inputLog', records: [] }) });
        };
        const press = (count: number) => {
            host.controlEvents([{ action: 'turnLeft', state: 'start' }]);
            host.step(count);
            return stamps.at(-1);
        };
        return { press, answerProbe };
    }

    it('is its own next one, so that the ship answers at once', () => {
        const { press } = behind(130);
        expect(press(2)).toBe(101);
        expect(press(1)).toBe(103);
    });

    it('is one the relay will still have open when the record arrives', () => {
        // Settled: 140. With nothing measured it has the longest lead, 18
        // ticks, to get there.
        const { press, answerProbe } = behind(200);
        expect(press(1)).toBe(200 - 60 + 18 + 1);
        // The clock has gone 29.4 ticks on since. The record takes 490 ms,
        // and has 100 to spare: 35.4 ticks more.
        answerProbe(490);
        expect(press(1)).toBe(265 - 60 + 1);
    });

    it('is the last of a catch-up\'s batch, not the first', () => {
        // Not turning, in one frame, for all the time the batch makes up.
        const { press } = behind(130);
        expect(press(20)).toBe(120);
        // Nor the clock's next one, which the batch goes past by the lead.
        expect(press(28)).toBe(148);
    });
});
