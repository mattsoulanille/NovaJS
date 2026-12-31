import 'jasmine';
import { World } from 'nova_ecs/world';
import { Angle } from 'nova_ecs/datatypes/angle';
import { Position } from 'nova_ecs/datatypes/position';
import { Vector } from 'nova_ecs/datatypes/vector';
import { MockCommunicator } from 'nova_ecs/plugins/mock_communicator';
import { MovementStateComponent } from 'nova_ecs/plugins/movement_plugin';
import { CommunicatorResource } from 'nova_ecs/plugins/multiplayer_plugin';
import { SerializerResource } from 'nova_ecs/plugins/serializer_plugin';
import { TimeResource, TimeSystem } from 'nova_ecs/plugins/time_plugin';
import { wireSnapshotWorld } from 'nova_ecs/plugins/snapshot_plugin';
import { System } from 'nova_ecs/system';
import { SingletonComponent } from 'nova_ecs/world';
import { hashSimulationState } from '../nova_plugin/simulation_digest.js';
import { makeSystem } from '../nova_plugin/make_system.js';
import { ControlledByComponent } from '../nova_plugin/player/index.js';
import { makeShip } from '../nova_plugin/ship/index.js';
import { completeEntity } from '../nova_plugin/spawn/index.js';
import { unwrapRollbackMessage } from './rollback_protocol.js';
import { RollbackRelay } from './rollback_relay.js';
import { RoomArchive } from './room_archive.js';
import { SimulationBridgeClient } from './simulation_bridge_client.js';
import { newHost } from './host_for_specs.js';
import { SimulationBridgeHost } from './simulation_bridge_host.js';
import { applyInputRecords, InputRecord, loadInputRecordsGameData } from './simulation_input.js';
import { getSyntheticGameData } from './simulation_test_fixture.js';

// The archive's periodic update builds the room's world lazily via
// makeSystem, whose genesis loads reject when game data stays
// unloadable (#60). The interval callback must catch that: an
// unhandled rejection kills the server process under Node's default
// --unhandled-rejections=throw, taking every room's relay with it.
describe('RoomArchive periodic update', () => {
    // Enough for a rejecting makeWorld: update never reaches the relay
    // before construction fails, and a fresh world at tick 0 has
    // nothing to step to.
    const relay = { tick: 0, inputLog: [], trimLog() { } } as unknown as RollbackRelay;
    let archive: RoomArchive | undefined;

    beforeEach(() => {
        jasmine.clock().install();
    });

    afterEach(() => {
        archive?.close();
        archive = undefined;
        jasmine.clock().uninstall();
    });

    /** Lets the rejection propagate through update()'s await chain. */
    async function settle() {
        for (let i = 0; i < 10; i++) {
            await Promise.resolve();
        }
        await new Promise(resolve => setImmediate(resolve));
    }

    it('logs a failed world build instead of leaking an unhandled rejection', async () => {
        const error = spyOn(console, 'error');
        archive = new RoomArchive(relay, () => Promise.reject(
            new Error('Failed to load düde nova:128 after 3 attempts')),
            { name: 'nova:128' });

        jasmine.clock().tick(1000);
        await settle();

        // Jasmine fails the running spec on an unhandled rejection,
        // so reaching this line at all is the guard; the log is the
        // observable trace. With no world yet, the archive is at tick 0.
        expect(error).toHaveBeenCalledWith(jasmine.stringMatching(
            /Archive nova:128 update failed at tick 0: .*düde nova:128/));
        expect(archive.archiveWorld).toBeUndefined();
    });

    it('retries construction on the next tick after a failed build', async () => {
        spyOn(console, 'error');
        let attempts = 0;
        archive = new RoomArchive(relay, async () => {
            attempts++;
            if (attempts === 1) {
                throw new Error('transient');
            }
            return new World('archive');
        });

        jasmine.clock().tick(1000);
        await settle();
        expect(attempts).toBe(1);
        expect(archive.archiveWorld).toBeUndefined();

        jasmine.clock().tick(1000);
        await settle();
        expect(attempts).toBe(2);
        expect(archive.archiveWorld).toBeDefined();
    });
});

/**
 * The archive's periodic update ran as `void this.update()`: one
 * rejection — a record this world could not stage, a plug-in system
 * throwing on construction — was an unhandled rejection, which exits
 * the server process under Node's default --unhandled-rejections=throw.
 * Against a real relay, and listening for the stray rejection itself.
 */
describe('RoomArchive', () => {
    it('a failing periodic update is reported, never an unhandled rejection',
        async () => {
            const server = new MockCommunicator('server');
            const relay = new RollbackRelay(server, { autoClock: false });
            const unhandled: unknown[] = [];
            const onUnhandled = (reason: unknown) => { unhandled.push(reason); };
            process.on('unhandledRejection', onUnhandled);
            const errors = spyOn(console, 'error');
            // Real timers are not mocked: let the promise chain of a
            // failed update settle completely between intervals.
            const settle = () => new Promise(resolve => setImmediate(resolve));
            jasmine.clock().install();
            let attempts = 0;
            const archive = new RoomArchive(relay, async () => {
                attempts++;
                throw new Error('makeSystem exploded');
            }, { name: 'nova:130' });
            try {
                // Two intervals: the first failure must not stop the
                // second attempt either.
                jasmine.clock().tick(1001);
                await settle();
                jasmine.clock().tick(1001);
                await settle();
            } finally {
                archive.close();
                jasmine.clock().uninstall();
            }
            // Let any stray rejection surface before asserting.
            await new Promise(resolve => setTimeout(resolve, 5));
            process.off('unhandledRejection', onUnhandled);
            relay.close();
            expect(attempts).toBe(2);
            expect(unhandled).toEqual([]);
            // Count the archive's own reports, not every console.error:
            // Node prints process warnings through console.error too, and
            // the one-time DEP0030 SlowBuffer deprecation from avsc's
            // module load (queued during spec loading) is delivered on the
            // first macrotask turn of the run, which, run alone, is this
            // spec's settle() and lands in the spy.
            const reports = errors.calls.allArgs()
                .map(([message]) => String(message))
                .filter(message => message.startsWith('Archive nova:130 '));
            expect(reports).toEqual(Array(2).fill(
                'Archive nova:130 update failed at tick 0: '
                + 'Error: makeSystem exploded'));
        });
});

/**
 * The archive's update yields to the event loop every few ticks (it
 * shares the server's one loop with every room's relay; a busy 2x room's
 * catch-up blocked it for hundreds of ms a second). Yielding must change
 * nothing about the world it computes: these step a real system with a
 * player's inputs and compare against one synchronous pass over the
 * same log — the old update loop, inlined.
 */
describe('RoomArchive chunked update', () => {
    let comms: Map<string, MockCommunicator>;
    let relay: RollbackRelay;
    const archives: RoomArchive[] = [];

    beforeEach(() => {
        comms = new Map([
            ['server', new MockCommunicator('server')],
            ['a', new MockCommunicator('a')],
        ]);
        for (const comm of comms.values()) {
            comm.mockPeers = comms;
            comm.peers.current.next(new Set(comms.keys()));
        }
        relay = new RollbackRelay(comms.get('server')!,
            // (No window: every tick settles at once. Late records have their
            // own spec below.)
            { autoClock: false, roomSeed: 0x5eed, settleWindowMs: 0 });
    });

    afterEach(() => {
        for (const archive of archives.splice(0)) {
            archive.close();
        }
        relay.close();
    });

    async function systemId() {
        const ids = await (await getSyntheticGameData()).ids;
        return [...ids.System].sort()[0]!;
    }

    /** The archive's world: NPC traffic on, so every tick moves things. */
    async function makeArchiveWorld() {
        return makeSystem(await systemId(), await getSyntheticGameData(),
            'node', { npcs: true });
    }

    /** A flying peer whose records feed the relay's log. */
    async function makeFlyingPeer() {
        const gameData = await getSyntheticGameData();
        const world = await makeSystem(await systemId(), gameData, 'worker',
            { npcs: false });
        world.resources.set(CommunicatorResource, comms.get('a')!);
        const host = await newHost(world, gameData);
        const client = new SimulationBridgeClient(host,
            world.resources.get(SerializerResource)!);
        const ids = await gameData.ids;
        const ship = makeShip(await gameData.data.Ship.get([...ids.Ship].sort()[0]!));
        ship.components.set(ControlledByComponent, { peerId: 'a' });
        const movement = ship.components.get(MovementStateComponent)!;
        movement.position = new Position(100, 50);
        movement.rotation = new Angle(1);
        movement.velocity = new Vector(0, 0);
        await completeEntity(world, ship);
        await client.addEntity('ship a', ship);
        return host;
    }

    /** Advances the relay and the peer together, playing `inputs`. */
    function play(host: SimulationBridgeHost, ticks: number,
        inputs: Map<number, Parameters<SimulationBridgeHost['controlEvents']>[0]>) {
        for (let i = 0; i < ticks; i++) {
            relay.advanceTicks(1);
            const events = inputs.get(relay.tick);
            if (events) {
                host.controlEvents(events);
            }
            host.step();
        }
    }

    const frame = (world: World) => world.resources.get(TimeResource)!.frame;

    it('reaches the same world and checkpoint hashes as one synchronous pass, '
        + 'with records logged while it yields', async () => {
        const host = await makeFlyingPeer();
        play(host, 200, new Map([
            [5, [{ action: 'accelerate', state: 'start' }]],
            [40, [{ action: 'turnLeft', state: 'start' }]],
            [75, [{ action: 'turnLeft', state: false }]],
            [130, [{ action: 'accelerate', state: false }]],
        ]));
        const archive = new RoomArchive(relay, makeArchiveWorld,
            { autoUpdate: false });
        archives.push(archive);
        await archive.update();  // builds the world, then steps to 200
        expect(archive.tick).toBe(200);
        play(host, 100, new Map());

        // The second update runs from 200 to 300 in chunks. At each
        // yield the room carries on: the relay's clock moves and the
        // peer plays an input, logged for a tick after 300 — it must
        // wait for the next update, not slip into this one.
        const seenMidUpdate: number[] = [];
        let midUpdateInputs = [
            [{ action: 'turnRight', state: 'start' }],
            [{ action: 'turnRight', state: false }],
            [{ action: 'accelerate', state: 'start' }],
        ] as Parameters<SimulationBridgeHost['controlEvents']>[0][];
        let updating = true;
        const onYield = () => {
            if (!updating) {
                return;
            }
            seenMidUpdate.push(archive.tick);
            const events = midUpdateInputs.shift();
            if (events) {
                host.controlEvents(events);
            }
            relay.advanceTicks(3);
            host.step(3);
            setImmediate(onYield);
        };
        const update = archive.update();
        setImmediate(onYield);
        await update;
        updating = false;
        expect(archive.tick).toBe(300);
        // It did yield, mid-catch-up.
        expect(seenMidUpdate.some(tick => tick > 200 && tick < 300)).toBeTrue();
        const midUpdateRecords = relay.inputLog.filter(record =>
            record.peerId === 'a' && record.tick > 300);
        expect(midUpdateRecords.length).toBeGreaterThan(0);
        await archive.update();
        const target = relay.tick;
        expect(target).toBeGreaterThan(300);
        expect(archive.tick).toBe(target);

        // The same log in one synchronous pass (the update loop as it was
        // before the chunking), hashing the same checkpoints.
        const log: InputRecord[] = [...relay.inputLog];
        const reference = await makeArchiveWorld();
        await loadInputRecordsGameData(reference, log);
        const byTick = new Map<number, InputRecord[]>();
        for (const record of log) {
            byTick.set(record.tick, [...byTick.get(record.tick) ?? [], record]);
        }
        const referenceHashes = new Map<number, string>();
        while (frame(reference) < target) {
            const records = byTick.get(frame(reference) + 1);
            if (records) {
                applyInputRecords(reference, records);
            }
            reference.step();
            if (frame(reference) % 60 === 0) {
                referenceHashes.set(frame(reference),
                    hashSimulationState(reference).hash);
            }
        }
        expect(referenceHashes.size).toBeGreaterThanOrEqual(5);
        for (const [tick, hash] of referenceHashes) {
            expect(`${tick}: ${archive.hashAt(tick)}`).toEqual(`${tick}: ${hash}`);
        }
        expect(hashSimulationState(archive.archiveWorld!).hash)
            .toEqual(hashSimulationState(reference).hash);
        // The peer's ship is in both, flying on the mid-update inputs.
        expect(archive.archiveWorld!.entities.has('ship a')).toBeTrue();
    }, 240_000);

    it('steps only to the settled tick, so a late record is in its world '
        + 'like any other (#362)', async () => {
        relay.close();
        relay = new RollbackRelay(comms.get('server')!,
            { autoClock: false, roomSeed: 0x5eed });
        const host = await makeFlyingPeer();
        const archive = new RoomArchive(relay, makeArchiveWorld,
            { autoUpdate: false });
        archives.push(archive);
        play(host, 200, new Map());
        await archive.update();
        expect(archive.tick).toBe(relay.settledTick);
        expect(relay.tick - archive.tick).toBe(60);
        // A key 55 ticks late: logged where it was pressed, which the
        // archive has yet to reach.
        relay.advanceTicks(55);
        await archive.update();
        host.controlEvents([{ action: 'turnLeft', state: 'start' }]);
        host.step();
        expect(relay.inputLog.at(-1)!.tick).toBe(frame(
            (host as unknown as { core: { world: World } }).core.world));
        expect(relay.inputLog.at(-1)!.tick).toBeLessThan(relay.tick - 50);
        expect(archive.tick).toBeLessThan(relay.inputLog.at(-1)!.tick);
        host.step(55);
        relay.advanceTicks(120);
        host.step(120);
        await archive.update();
        const shipOf = (world: World) => world.entities.get('ship a')!
            .components.get(MovementStateComponent)!.rotation.angle;
        while (archive.tick < frame((host as unknown as { core: { world: World } }).core.world)) {
            relay.advanceTicks(1);
            await archive.update();
        }
        expect(shipOf(archive.archiveWorld!)).toBe(shipOf(
            (host as unknown as { core: { world: World } }).core.world));
    }, 240_000);

    it('stops at the next yield when closed mid-update, and stays stopped',
        async () => {
            const archive = new RoomArchive(relay, makeArchiveWorld,
                { autoUpdate: false, intervalTicks: 60 });
            archives.push(archive);
            await archive.update();
            relay.advanceTicks(200);
            const update = archive.update();
            // Close at the first yield that finds it stepping.
            const closeOnceStepping = () => {
                if (archive.tick > 0) {
                    archive.close();
                } else {
                    setImmediate(closeOnceStepping);
                }
            };
            setImmediate(closeOnceStepping);
            await update;
            const stoppedAt = archive.tick;
            expect(stoppedAt).toBeGreaterThan(0);
            expect(stoppedAt).toBeLessThan(200);
            // No baseline from the abandoned catch-up, and no more steps.
            expect(archive.latest).toBeUndefined();
            await archive.update();
            expect(archive.tick).toBe(stoppedAt);
        }, 240_000);

    it('memoizes captureState per tick and shares it with the periodic baseline', async () => {
        const archive = new RoomArchive(relay, makeArchiveWorld,
            { autoUpdate: false, intervalTicks: 20 });
        archives.push(archive);
        relay.advanceTicks(20);
        await archive.update();

        expect(archive.latest).toBeDefined();
        expect(archive.latest!.tick).toBe(20);
        // A joiner asking for a fresh baseline right after the periodic
        // archive snapshot at tick 20 reuses the exact cached object.
        const firstCapture = archive.captureState();
        const secondCapture = archive.captureState();
        expect(firstCapture).toBe(archive.latest);
        expect(secondCapture).toBe(firstCapture);

        // Stepping to a new tick invalidates the stale capture cache.
        relay.advanceTicks(5);
        await archive.update();
        const nextCapture = archive.captureState();
        expect(nextCapture).toBeDefined();
        expect(nextCapture!.tick).toBe(25);
        expect(nextCapture).not.toBe(firstCapture);
        expect(archive.captureState()).toBe(nextCapture);
    }, 240_000);
});

/**
 * #396: a tick that throws (a system, or applying its records) leaves
 * the archive's live world part-way through it. The archive used to
 * read its cursor off the world's clock, which TimeSystem advances
 * mid-step, and retry on that same world — skipping the rest of the
 * tick (a throw after the clock) or re-applying its records over their
 * own effects (before) — then serve the result to joiners, publish it
 * as a baseline and vote with it. Now it quarantines, rebuilds from its
 * last committed baseline (or genesis) plus the retained log, and only
 * then serves state again. Each spec injects a fault into every world
 * the archive builds and compares the recovered archive against an
 * uninterrupted, fault-free pass over the full log.
 */
describe('RoomArchive quarantine after a partial tick (#396)', () => {
    let comms: Map<string, MockCommunicator>;
    let relay: RollbackRelay;
    let archive: RoomArchive | undefined;
    /** Every record the relay logged, kept past trimLog for the
     * uninterrupted reference run. */
    let fullLog: Set<InputRecord>;
    let errors: jasmine.Spy;
    let logs: jasmine.Spy;

    beforeEach(() => {
        comms = new Map([
            ['server', new MockCommunicator('server')],
            ['a', new MockCommunicator('a')],
            ['b', new MockCommunicator('b')],
        ]);
        for (const comm of comms.values()) {
            comm.mockPeers = comms;
            comm.peers.current.next(new Set(comms.keys()));
        }
        // Wired the way server_plugin.ts wires a real room.
        relay = new RollbackRelay(comms.get('server')!, {
            autoClock: false, roomSeed: 0x5eed, settleWindowMs: 0,
            baseline: () => archive?.latest,
            freshBaseline: () => archive?.captureState(),
            referenceHash: tick => archive?.hashAt(tick),
        });
        fullLog = new Set();
        errors = spyOn(console, 'error');
        logs = spyOn(console, 'log');
    });

    afterEach(() => {
        archive?.close();
        archive = undefined;
        relay.close();
    });

    const frame = (world: World) => world.resources.get(TimeResource)!.frame;

    async function systemId() {
        const ids = await (await getSyntheticGameData()).ids;
        return [...ids.System].sort()[0]!;
    }

    interface Faults {
        /** The tick that throws. */
        at: number;
        /** Whether it throws before TimeSystem advances the clock, or after. */
        side: 'before' | 'after';
        /** How many more times it throws. */
        left: number;
    }

    /** The archive's world (NPC traffic on, so every tick moves things),
     * with a fault injector on either side of TimeSystem. */
    async function makeArchiveWorld(faults?: Faults) {
        const world = await makeSystem(await systemId(),
            await getSyntheticGameData(), 'node', { npcs: true });
        const inject = (side: Faults['side'], tick: number) => {
            if (faults?.side === side && faults.at === tick && faults.left > 0) {
                faults.left--;
                throw new Error(`injected fault ${side} the clock at tick ${tick}`);
            }
        };
        world.addSystem(new System({
            name: 'FaultBeforeClock',
            args: [TimeResource, SingletonComponent] as const,
            before: [TimeSystem],
            step: time => inject('before', time.frame + 1),
        }));
        world.addSystem(new System({
            name: 'FaultAfterClock',
            args: [TimeResource, SingletonComponent] as const,
            after: [TimeSystem],
            step: time => inject('after', time.frame),
        }));
        return world;
    }

    async function makePeer(peerId: string) {
        const gameData = await getSyntheticGameData();
        const world = await makeSystem(await systemId(), gameData, 'worker',
            { npcs: true });
        world.resources.set(CommunicatorResource, comms.get(peerId)!);
        const host = await newHost(world, gameData);
        const client = new SimulationBridgeClient(host,
            world.resources.get(SerializerResource)!);
        return { world, host, client };
    }

    async function makeShipFor(world: World, controller: string, x: number) {
        const gameData = await getSyntheticGameData();
        const ids = await gameData.ids;
        const ship = makeShip(await gameData.data.Ship.get([...ids.Ship].sort()[0]!));
        ship.components.set(ControlledByComponent, { peerId: controller });
        const movement = ship.components.get(MovementStateComponent)!;
        movement.position = new Position(x, 50);
        movement.rotation = new Angle(1);
        movement.velocity = new Vector(0, 0);
        await completeEntity(world, ship);
        return ship;
    }

    /** Peer a, flying its own ship. */
    async function makeFlyingPeer() {
        const peer = await makePeer('a');
        await peer.client.addEntity('ship a',
            await makeShipFor(peer.world, 'a', 100));
        return peer;
    }

    type Controls = Parameters<SimulationBridgeHost['controlEvents']>[0];
    /** Advances the relay and peer a together, playing `inputs`. */
    function play(host: SimulationBridgeHost, ticks: number,
        inputs = new Map<number, Controls>()) {
        for (let i = 0; i < ticks; i++) {
            relay.advanceTicks(1);
            const events = inputs.get(relay.tick);
            if (events) {
                host.controlEvents(events);
            }
            host.step();
            for (const record of relay.inputLog) {
                fullLog.add(record);
            }
        }
    }

    /** The uninterrupted run: one fault-free pass over the full log. */
    async function uninterrupted(target: number) {
        const log = [...fullLog];
        const world = await makeArchiveWorld();
        await loadInputRecordsGameData(world, log);
        const byTick = new Map<number, InputRecord[]>();
        for (const record of log) {
            byTick.set(record.tick, [...byTick.get(record.tick) ?? [], record]);
        }
        const hashes = new Map<number, string>();
        while (frame(world) < target) {
            const records = byTick.get(frame(world) + 1);
            if (records) {
                applyInputRecords(world, records);
            }
            world.step();
            if (frame(world) % 60 === 0) {
                hashes.set(frame(world), hashSimulationState(world).hash);
            }
        }
        return { world, hashes };
    }

    /** The recovered archive: its world, fresh capture and checkpoint
     * hashes all equal the uninterrupted run's at the same tick. */
    async function expectRecovered(archive: RoomArchive) {
        expect(archive.quarantined).toBeFalse();
        const reference = await uninterrupted(archive.tick);
        const world = archive.archiveWorld!;
        expect(frame(world)).toBe(archive.tick);
        expect(hashSimulationState(world).hash)
            .toEqual(hashSimulationState(reference.world).hash);
        expect(archive.captureState()!.snapshot)
            .toEqual(wireSnapshotWorld(reference.world));
        expect(reference.hashes.size).toBeGreaterThanOrEqual(2);
        for (const [tick, hash] of reference.hashes) {
            expect(`${tick}: ${archive.hashAt(tick)}`).toEqual(`${tick}: ${hash}`);
        }
    }

    /**
     * Peer b joins (a fresh join, as on system entry) while the archive
     * is quarantined. What it reconstructs from is recorded, and its
     * world must be the uninterrupted run's — never the partial tick.
     */
    async function joinDuringQuarantine() {
        expect(archive!.quarantined).toBeTrue();
        const peerB = await makePeer('b');
        let catchUp: { tick: number, baselineTick?: number } | undefined;
        const subscription = comms.get('b')!.messages.subscribe(({ message }) => {
            const unwrapped = unwrapRollbackMessage(message);
            if (unwrapped?.kind === 'catchUp') {
                catchUp = {
                    tick: unwrapped.tick,
                    baselineTick: unwrapped.baseline?.tick,
                };
            }
        });
        expect(await peerB.host.joinRoom()).toBeTrue();
        subscription.unsubscribe();
        const tick = frame(peerB.world);
        const reference = await uninterrupted(tick);
        expect(hashSimulationState(peerB.world).hash)
            .withContext(`joiner at tick ${tick}`)
            .toEqual(hashSimulationState(reference.world).hash);
        return catchUp!;
    }

    const messages = (spy: jasmine.Spy, prefix: string) => spy.calls.allArgs()
        .map(([message]) => String(message))
        .filter(message => message.startsWith(prefix));

    it('quarantines a throw after the clock advanced, then rebuilds from '
        + 'genesis to the uninterrupted world', async () => {
        const faults: Faults = { at: 100, side: 'after', left: 1 };
        const peerA = await makeFlyingPeer();
        play(peerA.host, 150, new Map<number, Controls>([
            [5, [{ action: 'accelerate', state: 'start' }]],
            [40, [{ action: 'turnLeft', state: 'start' }]],
            [75, [{ action: 'turnLeft', state: false }]],
            [110, [{ action: 'accelerate', state: false }]],
        ]));
        archive = new RoomArchive(relay, () => makeArchiveWorld(faults),
            { autoUpdate: false, name: 'test' });
        await archive.update();

        expect(archive.quarantined).toBeTrue();
        // The committed cursor stops at the last whole tick, while the
        // live world's clock already stands on the failed one: the old
        // cursor (the clock) would have skipped the rest of tick 100.
        expect(archive.tick).toBe(99);
        expect(frame(archive.archiveWorld!)).toBe(100);
        expect(archive.captureState()).toBeUndefined();
        expect(archive.hashAt(60)).toBeUndefined();
        expect(messages(errors, 'Archive test')).toEqual([
            'Archive test quarantined: tick 100 failed after committed tick '
            + '99 (failure 1/3); rebuilding from genesis on the next update: '
            + 'Error: injected fault after the clock at tick 100']);

        // No baseline yet: a joiner replays the whole (untrimmed) log.
        const catchUp = await joinDuringQuarantine();
        expect(catchUp.baselineTick).toBeUndefined();

        await archive.update();
        expect(faults.left).toBe(0);
        expect(archive.tick).toBe(150);
        await expectRecovered(archive);
        const lines = messages(logs, 'Archive test');
        expect(lines[0]).toMatch(/^Archive test rebuilding from genesis after failed tick 100 \(failure 1\/3\): replaying \d+ retained records$/);
        expect(lines[1]).toBe('Archive test recovered: the rebuilt world '
            + 'passed failed tick 100 and reached tick 150');
    }, 240_000);

    it('quarantines a throw before the clock advanced without re-applying '
        + 'the tick\'s records or re-sending their refusals', async () => {
        const peerA = await makeFlyingPeer();
        play(peerA.host, 20, new Map<number, Controls>([
            [5, [{ action: 'accelerate', state: 'start' }]],
        ]));
        // An insertion the room refuses (a ship declaring another
        // peer's control): the archive reports it to the relay, which
        // tells peer a. The fault hits the very tick it applies at,
        // after its records went in.
        await peerA.client.addEntity('ship stolen',
            await makeShipFor(peerA.world, 'b', -100));
        play(peerA.host, 130, new Map<number, Controls>([
            [60, [{ action: 'turnRight', state: 'start' }]],
            [90, [{ action: 'turnRight', state: false }]],
        ]));
        const stolen = relay.inputLog.find(record => record.inputs.some(
            input => input.kind === 'addEntity' && input.uuid === 'ship stolen'));
        expect(stolen).toBeDefined();
        const faults: Faults = { at: stolen!.tick, side: 'before', left: 1 };
        const refusals = spyOn(relay, 'reportRefusal').and.callThrough();
        archive = new RoomArchive(relay, () => makeArchiveWorld(faults),
            { autoUpdate: false, name: 'test' });
        await archive.update();

        expect(archive.quarantined).toBeTrue();
        expect(archive.tick).toBe(faults.at - 1);
        // The clock never moved, but the tick's records were applied: a
        // retry on this world would have applied them a second time.
        expect(frame(archive.archiveWorld!)).toBe(faults.at - 1);
        expect(refusals).toHaveBeenCalledTimes(1);
        expect(refusals.calls.argsFor(0)[0]).toEqual(jasmine.objectContaining({
            peerId: 'a', uuid: 'ship stolen', tick: faults.at }));
        expect(archive.captureState()).toBeUndefined();

        const catchUp = await joinDuringQuarantine();
        expect(catchUp.baselineTick).toBeUndefined();

        await archive.update();
        expect(archive.tick).toBe(150);
        await expectRecovered(archive);
        expect(archive.archiveWorld!.entities.has('ship stolen')).toBeFalse();
        // The rebuild applied the refused record again, silently.
        expect(refusals).toHaveBeenCalledTimes(1);
    }, 240_000);

    it('rebuilds from the last committed baseline after the log was trimmed',
        async () => {
            const faults: Faults = { at: 150, side: 'after', left: 1 };
            archive = new RoomArchive(relay, () => makeArchiveWorld(faults),
                { autoUpdate: false, intervalTicks: 60, name: 'test' });
            const peerA = await makeFlyingPeer();
            play(peerA.host, 60, new Map<number, Controls>([
                [5, [{ action: 'accelerate', state: 'start' }]],
                [40, [{ action: 'turnLeft', state: 'start' }]],
            ]));
            await archive.update();
            play(peerA.host, 60, new Map<number, Controls>([
                [75, [{ action: 'turnLeft', state: false }]],
                [100, [{ action: 'firePrimary', state: 'start' }]],
            ]));
            await archive.update();
            expect(archive.previous!.tick).toBe(60);
            expect(archive.latest!.tick).toBe(120);
            // The log behind `previous` is gone: replaying the retained
            // log from genesis would miss peer a's ship and inputs.
            expect(relay.inputLog.every(record => record.tick > 60)).toBeTrue();
            expect([...fullLog].some(record => record.tick <= 60)).toBeTrue();

            play(peerA.host, 60, new Map<number, Controls>([
                [130, [{ action: 'turnRight', state: 'start' }]],
                [160, [{ action: 'firePrimary', state: false }]],
            ]));
            await archive.update();
            expect(archive.quarantined).toBeTrue();
            expect(archive.tick).toBe(149);
            // No baseline from the quarantined world, though the
            // interval elapsed.
            expect(archive.latest!.tick).toBe(120);
            expect(messages(errors, 'Archive test')).toEqual([
                'Archive test quarantined: tick 150 failed after committed '
                + 'tick 149 (failure 1/3); rebuilding from the baseline at '
                + 'tick 120 on the next update: Error: injected fault after '
                + 'the clock at tick 150']);

            // A joiner meanwhile reconstructs from the last committed
            // baseline, not from the partial tick.
            const catchUp = await joinDuringQuarantine();
            expect(catchUp.baselineTick).toBe(120);

            await archive.update();
            expect(archive.tick).toBe(180);
            await expectRecovered(archive);
            expect(messages(logs, 'Archive test rebuilding')).toEqual([
                jasmine.stringMatching(/^Archive test rebuilding from the baseline at tick 120 after failed tick 150 /)]);
            // Recovered, it publishes baselines again — of the
            // uninterrupted world.
            expect(archive.latest!.tick).toBe(180);
            expect(archive.latest!.snapshot)
                .toEqual(wireSnapshotWorld((await uninterrupted(180)).world));
        }, 240_000);

    it('gives up after repeated failures and stays quarantined, without looping',
        async () => {
            const faults: Faults = { at: 100, side: 'after', left: Infinity };
            let builds = 0;
            archive = new RoomArchive(relay, () => {
                builds++;
                return makeArchiveWorld(faults);
            }, { autoUpdate: false, name: 'test' });
            const peerA = await makeFlyingPeer();
            play(peerA.host, 150);
            for (let i = 0; i < 6; i++) {
                await archive.update();
            }
            // The first build, then two rebuilds that hit the same throw.
            expect(builds).toBe(3);
            expect(archive.gaveUpRecovery).toBeTrue();
            expect(archive.quarantined).toBeTrue();
            expect(archive.tick).toBe(99);
            expect(archive.captureState()).toBeUndefined();
            expect(archive.hashAt(60)).toBeUndefined();
            expect(archive.latest).toBeUndefined();
            expect(messages(errors, 'Archive test quarantined').length).toBe(2);
            expect(messages(errors, 'Archive test gave up')).toEqual([
                'Archive test gave up: tick 100 failed, 3 failures without a '
                + 'recovery. It stays quarantined at committed tick 99 (no '
                + 'fresh baselines or checkpoint votes); joiners reconstruct '
                + 'from genesis: Error: injected fault after the clock at '
                + 'tick 100']);
            // Joins still work, from the committed state.
            const catchUp = await joinDuringQuarantine();
            expect(catchUp.baselineTick).toBeUndefined();
        }, 240_000);

    it('a room closed mid-recovery stays stopped', async () => {
        const faults: Faults = { at: 30, side: 'before', left: 1 };
        let builds = 0;
        archive = new RoomArchive(relay, () => {
            builds++;
            return makeArchiveWorld(faults);
        }, { autoUpdate: false, name: 'test' });
        const peerA = await makeFlyingPeer();
        play(peerA.host, 60);
        await archive.update();
        expect(archive.quarantined).toBeTrue();
        const failedWorld = archive.archiveWorld;
        // Closed while the rebuild builds its world.
        const rebuilding = archive.update();
        archive.close();
        await rebuilding;
        await archive.update();
        expect(builds).toBe(2);
        expect(archive.archiveWorld).toBe(failedWorld);
        expect(archive.tick).toBe(29);
        expect(archive.captureState()).toBeUndefined();
    }, 240_000);
});
