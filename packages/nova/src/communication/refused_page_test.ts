import 'jasmine';
import { Angle } from 'nova_ecs/datatypes/angle';
import { Position } from 'nova_ecs/datatypes/position';
import { Vector } from 'nova_ecs/datatypes/vector';
import { MockCommunicator } from 'nova_ecs/plugins/mock_communicator';
import { MovementStateComponent } from 'nova_ecs/plugins/movement_plugin';
import { CommunicatorResource, MultiplayerData } from 'nova_ecs/plugins/multiplayer_plugin';
import { SerializerResource } from 'nova_ecs/plugins/serializer_plugin';
import { SYNTHETIC } from 'novaparse/synthetic/universe';
import { BehaviorSubject } from 'rxjs';
import { advanceSimulationDebt } from '../client/frame_pump.js';
import { describeJoinRefusal, describeReturnRefusal } from '../client/room_keys.js';
import { resetWarnThrottle } from '../common/log_throttle.js';
import { makeSystem, SIMULATION_STEP_MS } from '../nova_plugin/make_system.js';
import {
    ControlledByComponent, NO_DEAL, PlayerEscortComponent, PlayerShipSelector,
} from '../nova_plugin/player/index.js';
import { makeShip } from '../nova_plugin/ship/index.js';
import { completeEntity } from '../nova_plugin/spawn/index.js';
import { engineForSpec } from '../rust_engine/built_engine_for_specs.js';
import { comparingCoreFactory } from '../rust_engine/comparing_core.js';
import { rustCoreFactory } from '../rust_engine/rust_core.js';
import {
    DataDeclaration, RollbackProtocolMessage, unwrapRollbackMessage,
    wrapRollbackMessage,
} from './rollback_protocol.js';
import { RollbackRelay } from './rollback_relay.js';
import {
    MAX_UNCONFIRMED_TICKS, SimulationBridgeHost,
} from './simulation_bridge_host.js';
import { getSyntheticGameData } from './simulation_test_fixture.js';
import {
    forwardRoomToWorker, joinOrPlayAlone, WorkerRoomCommunicator,
    workerRoomState,
} from './worker_room_communicator.js';

const NOVA = { prefix: 'nova', count: 1, digest: '01', types: [] };
const MINE: DataDeclaration = { fingerprint: 'b'.repeat(32), plugins: [NOVA] };
const THEIRS: DataDeclaration = {
    fingerprint: 'a'.repeat(32),
    plugins: [NOVA, { prefix: 'Nuke', count: 1, digest: '02', types: [] }],
};

/**
 * A page whose join the relay refuses (rollback_relay.ts joinRefused), with
 * a real relay, the worker's own view of the room and the page's frame
 * pacing, on a virtual clock. Mostly it has heard the relay's clock by then:
 * a tickSync goes to everybody in the room's channel.
 *
 * On each engine that a page can be on: it is refused on that one, and plays
 * alone on the standard one, whose world the specs look into.
 */
for (const engine of ['typescript', 'rust', 'both'] as const) {
    describe(`a page the room refuses, on ${engine}`, () => refusedOn(engine));
}

function refusedOn(engine: 'typescript' | 'rust' | 'both') {
    let now: number;
    let timers: { due: number, ms: number, fire: () => void }[];
    let server: MockCommunicator;
    let me: MockCommunicator & { identity: BehaviorSubject<string | undefined> };
    let relay: RollbackRelay | undefined;
    let hosts: SimulationBridgeHost[];

    beforeEach(() => {
        resetWarnThrottle();
        spyOn(console, 'warn');
        spyOn(console, 'error');
        hosts = [];
        now = 1000;
        spyOn(performance, 'now').and.callFake(() => now);
        server = new MockCommunicator('server');
        me = Object.assign(new MockCommunicator('me'),
            { identity: new BehaviorSubject<string | undefined>('me') });
        const all = new Map([['server', server], ['me', me]]);
        for (const peer of all.values()) {
            peer.mockPeers = all;
            peer.peers.current.next(new Set(all.keys()));
        }
    });

    afterEach(() => {
        relay?.close();
        // (An engine plays one room at a time.)
        hosts.forEach(host => host.close());
    });

    /** The server's room, running `data`'s files; in place of an earlier
     * server's, if there was one. */
    function openRoom(data: DataDeclaration) {
        relay?.close();
        timers = [];
        relay = new RollbackRelay(server, {
            data, every: (ms, fire) => {
                timers.push({ due: now + ms, ms, fire });
                return () => { };
            },
        });
    }

    function pass(ms: number) {
        for (const until = now + ms; now < until;) {
            now += 1;
            for (const timer of timers.filter(({ due }) => due <= now)) {
                timer.due = now + timer.ms;
                timer.fire();
            }
        }
    }

    async function makePage() {
        const gameData = await getSyntheticGameData();
        const makeWorld = () => makeSystem(SYNTHETIC.systems.thessaly, gameData,
            'worker', { npcs: false });
        const world = await makeWorld();
        const worker = new WorkerRoomCommunicator(
            (message, to) => me.sendMessage(message, to), workerRoomState(me));
        forwardRoomToWorker(me, {
            receiveRoomMessage: (source, message) =>
                worker.receiveMessage(source, message),
            updateRoomState: state => worker.updateRoomState(state),
        });
        world.resources.set(CommunicatorResource, worker);
        const host = new SimulationBridgeHost(world, gameData,
            {
                dataDeclaration: MINE, resyncRetryMs: 10, stagingRetryMs: 10,
                identityGraceMs: 100,
                ...engine === 'typescript' ? {} : {
                    makeCore: engine === 'rust'
                        ? await rustCoreFactory(await engineForSpec(gameData), world)
                        : await comparingCoreFactory(await engineForSpec(gameData),
                            world, makeWorld,
                            ({ tick }) => fail(`the engines differ at tick ${tick}`)),
                },
            });
        hosts.push(host);
        return { gameData, world, worker, host };
    }
    type Page = Awaited<ReturnType<typeof makePage>>;

    /** As a system entry, or a lift-off, puts the player in: under the id
     * the page has by then. */
    async function enter({ gameData, world, host }: Page, escorted = false) {
        const ship = makeShip((await gameData.data.Ship.get(SYNTHETIC.ships.skiff))!);
        ship.components.set(ControlledByComponent, { peerId: me.uuid! });
        ship.components.set(MultiplayerData, { owner: me.uuid! });
        const movement = ship.components.get(MovementStateComponent)!;
        movement.position = new Position(0, 50);
        movement.rotation = new Angle(1);
        movement.velocity = new Vector(0, 0);
        await completeEntity(world, ship);
        await host.addEntity('ship',
            world.resources.get(SerializerResource)!.encode(ship));
        if (escorted) {
            const escort = makeShip((await gameData.data.Ship.get(SYNTHETIC.ships.skiff))!);
            escort.components.set(MultiplayerData, { owner: me.uuid! });
            escort.components.set(PlayerEscortComponent, {
                player: 'ship', parent: 'ship', provenance: 'hired',
                deal: NO_DEAL,
            });
            escort.components.get(MovementStateComponent)!.position =
                new Position(100, 50);
            await completeEntity(world, escort);
            await host.addEntity('escort',
                world.resources.get(SerializerResource)!.encode(escort));
        }
        await host.catchUpToRoomClock();
    }

    /** `count` frames of the page; returns the most ticks one of them ran. */
    function frames({ host }: Page, count: number) {
        let debt = 0;
        let most = 0;
        let pacing: ReturnType<SimulationBridgeHost['snapshot']>['pacing'];
        for (let i = 0; i < count; i++) {
            pass(Math.round(SIMULATION_STEP_MS));
            const step = advanceSimulationDebt({
                timeDebt: debt, elapsedMs: SIMULATION_STEP_MS, paused: false,
                pendingSteps: 0, pacing,
            });
            debt = step.timeDebt;
            most = Math.max(most, step.steps);
            pacing = host.stepAndSnapshot(step.steps).frame.pacing ?? undefined;
        }
        return most;
    }

    /** Why the page is on the standard engine, if it was on another. */
    const expectLeft = ({ host }: Page, reason?: string) =>
        expect(host.status().coreRefusal)
            .toBe(engine === 'typescript' ? undefined : reason);

    const kindsSent = () => server.allMessages.map(message =>
        unwrapRollbackMessage((message as { message: unknown }).message)?.kind);

    async function expectPlaysOn(page: Page) {
        expectLeft(page, 'The room did not let you in');
        server.allMessages.length = 0;
        await enter(page);
        // At its own pace from the first frame: nothing to catch up with.
        expect(page.host.status().tick).toBeLessThan(5);
        const count = 2 * MAX_UNCONFIRMED_TICKS;
        expect(frames(page, count)).toBeLessThanOrEqual(2);
        expect(page.host.status().tick).toBeGreaterThan(count - 5);
        // And the player still flies.
        const angle = () => page.world.entities.get('ship')!.components
            .get(MovementStateComponent)!.rotation.angle;
        const before = angle();
        page.host.controlEvents([{ action: 'turnLeft', state: 'start' }]);
        frames(page, 20);
        expect(angle()).not.toBe(before);
        expect(page.host.status().rollbackEvents).toEqual({});
        // The room hears nothing of it.
        expect(kindsSent()).toEqual([]);
        expect(relay!.inputLog.filter(({ peerId }) => peerId === 'me')).toEqual([]);
    }

    for (const heard of [true, false]) {
        it('for its game files plays on alone, '
            + (heard ? 'having heard the room\'s clock' : 'refused at once'),
            async () => {
                openRoom(THEIRS);
                pass(5000);
                const page = await makePage();
                if (heard) {
                    pass(300);
                }
                const { joinRefusal } = await joinOrPlayAlone(page.host, page.worker);
                expect(describeJoinRefusal(joinRefusal!)).toEqual([
                    'This system is being played with different game files '
                    + 'from yours, so you are flying here alone.',
                    'Only the room has: Nuke',
                ]);
                await expectPlaysOn(page);
            });
    }

    for (const staged of ['before', 'after', 'never'] as const) {
        it('keeps nothing of what the room\'s others did while it asked: a ship '
            + `whose data is there ${staged} the refusal`, async () => {
                openRoom(THEIRS);
                pass(5000);
                const page = await makePage();
                const { gameData, world, host } = page;
                const theirs = makeShip((await gameData.data.Ship.get(SYNTHETIC.ships.skiff))!);
                theirs.components.set(MultiplayerData, { owner: 'other' });
                await completeEntity(world, theirs);
                let arrive: () => void = () => { };
                spyOn(host as unknown as { stageRecords(): Promise<void> }, 'stageRecords')
                    .and.callFake(() => staged === 'before' ? Promise.resolve()
                        : staged === 'never' ? Promise.reject(new Error('not there'))
                            : new Promise(resolve => { arrive = resolve; }));
                // As the relay sends them on, to everybody in the channel.
                const say = (message: RollbackProtocolMessage) =>
                    server.sendMessage(wrapRollbackMessage(message));
                say({ kind: 'inputs', record: { tick: 40, seq: 1, peerId: 'other', inputs: [
                    { kind: 'addEntity', uuid: 'theirs',
                        entity: world.resources.get(SerializerResource)!.encode(theirs) }] } });
                say({ kind: 'inputs', record: { tick: 40, seq: 2, peerId: 'other', inputs: [
                    { kind: 'removeEntity', uuid: 'ship' }] } });
                // To this page's line, about an id that it never hears of.
                say({ kind: 'inputRefused', peer: 'nobody', uuid: 'theirs', tick: 40,
                    input: 'addEntity', reason: 'made up' });
                if (staged === 'before') {
                    await new Promise(resolve => setTimeout(resolve));
                }
                const { joinRefusal } = await joinOrPlayAlone(page.host, page.worker);
                expect(joinRefusal).toBeDefined();
                arrive();
                await enter(page);
                frames(page, 30);
                // Past the tries for the data, and the wait for the id.
                await new Promise(resolve => setTimeout(resolve, 150));
                frames(page, 60);
                expect(host.status().tick).toBeGreaterThan(80);
                expect(world.entities.has('theirs')).toBeFalse();
                expect(world.entities.has('ship')).toBeTrue();
                expect(host.status().resyncFailed).toBeUndefined();
                expect(host.status().rollbackEvents).toEqual({ inputRefused: 1 });
            });
    }

    it('for its version plays on alone', async () => {
        openRoom(MINE);
        pass(5000);
        const page = await makePage();
        pass(300);
        const send = me.sendMessage.bind(me);
        spyOn(me, 'sendMessage').and.callFake((message, to) => send(
            unwrapRollbackMessage(message)?.kind === 'joinRequest'
                ? { rollback: { kind: 'joinRequest', schema: 'another' } }
                : message, to));
        const { joinRefusal } = await joinOrPlayAlone(page.host, page.worker);
        expect(describeJoinRefusal(joinRefusal!)).toEqual([
            'The server runs a different version of the game, so you are '
            + 'flying here alone. Reload the page to play with others.']);
        await expectPlaysOn(page);
    });

    it('at twice the speed plays on alone at its own', async () => {
        openRoom(THEIRS);
        // (Somebody else in it, who wants it.)
        const other = new MockCommunicator('other');
        other.mockPeers = me.mockPeers;
        me.mockPeers.set('other', other);
        server.peers.current.next(new Set(['server', 'me', 'other']));
        const page = await makePage();
        relay!['submitSpeedVote']('me', { wantFast: true, inSpace: true });
        relay!['submitSpeedVote']('other', { wantFast: true, inSpace: true });
        pass(3000);
        expect(relay!.speed).toBe(2);
        await joinOrPlayAlone(page.host, page.worker);
        await expectPlaysOn(page);
    });

    it('when it comes back to it says so at once, instead of asking on and on',
        async () => {
            openRoom(MINE);
            pass(5000);
            const page = await makePage();
            expect(await joinOrPlayAlone(page.host, page.worker)).toEqual({});
            await enter(page);
            frames(page, 60);
            // The server starts again with other files.
            openRoom(THEIRS);
            pass(1000);
            server.allMessages.length = 0;
            expect(await page.host.resync(true)).toBeFalse();
            expect(kindsSent().filter(kind => kind === 'joinRequest').length)
                .toBe(1);
            const { resyncFailed, resyncRefusal, engineLeft } = page.host.snapshot();
            expect(resyncFailed).toBeTrue();
            // That is no fault of the engine's, and nothing is said of it.
            expectLeft(page, undefined);
            expect(engineLeft).toBeUndefined();
            expect(describeReturnRefusal(resyncRefusal!)).toBe(
                'The server now runs different game files.\n\n'
                + 'Reload the page to continue from your last save.');
            expect(describeReturnRefusal('wire schema differs')).toBe(
                'The server now runs a different version of the game.\n\n'
                + 'Reload the page to continue from your last save.');
        });

    if (engine !== 'typescript') {
        it('as its engine breaks plays on alone, and does not ask again', async () => {
            openRoom(THEIRS);
            pass(5000);
            const page = await makePage();
            breakEngine(page);
            expect((await joinOrPlayAlone(page.host, page.worker)).joinRefusal)
                .toBeDefined();
            expect(kindsSent().filter(kind => kind === 'joinRequest').length)
                .toBe(1);
            expectLeft(page, 'It broke');
            await enter(page);
            frames(page, 30);
            expect(page.world.entities.has('ship')).toBeTrue();
        });

        it('when its engine brings it back to it says both, each once', async () => {
            openRoom(MINE);
            pass(5000);
            const page = await makePage();
            await joinOrPlayAlone(page.host, page.worker);
            await enter(page);
            frames(page, 60);
            openRoom(THEIRS);
            pass(1000);
            server.allMessages.length = 0;
            breakEngine(page);
            expect(await page.host.resync(true)).toBeFalse();
            expect(kindsSent().filter(kind => kind === 'joinRequest').length)
                .toBe(1);
            const frame = page.host.snapshot();
            expect(frame.resyncRefusal).toBeDefined();
            expect(frame.engineLeft).toEqual({ reason: 'It broke', back: false });
            const next = page.host.snapshot();
            expect([next.resyncFailed, next.resyncRefusal, next.engineLeft])
                .toEqual([undefined, undefined, undefined]);
        });
    }

    /** From now on the engine cannot go on. */
    function breakEngine({ host }: Page) {
        const core = host['core'];
        Object.defineProperty(core, 'refusal', { value: 'It broke' });
    }

    /** The line goes, and the next one gives the page another id. Its first
     * frame names the server too, before the id (communicator_client.ts). */
    function newLine(uuid: string) {
        me.connected.next(false);
        me.uuid = uuid;
        me.connected.next(true);
        me.servers.next(new Set(['server']));
        me.identity.next(uuid);
    }

    for (const [drops, lines] of [
        ['one drop', [['b']]],
        ['several', [['b'], ['c'], ['d']]],
        ['two between one frame and the next', [['b', 'c'], ['d', 'e']]],
    ] as [string, string[][]][]) {
        it(`plays on under the page's new id after ${drops}: flies, lands, `
            + 'lifts off, with its escort', async () => {
                openRoom(THEIRS);
                pass(5000);
                const page = await makePage();
                await joinOrPlayAlone(page.host, page.worker);
                server.allMessages.length = 0;
                await enter(page, true);
                frames(page, 30);
                const { world, host } = page;
                const part = (uuid: string) => world.entities.get(uuid)?.components;
                const angle = () =>
                    part('ship')!.get(MovementStateComponent)!.rotation.angle;
                const expectMine = () => {
                    expect(part('ship')?.get(ControlledByComponent))
                        .toEqual({ peerId: me.uuid! });
                    expect(part('ship')?.has(PlayerShipSelector)).toBeTrue();
                    for (const uuid of ['ship', 'escort']) {
                        expect(part(uuid)?.get(MultiplayerData)?.owner)
                            .withContext(uuid).toBe(me.uuid!);
                    }
                };
                expectMine();
                expectLeft(page, 'The room did not let you in');
                for (const ids of lines) {
                    // A key held through it goes on working, and is let go.
                    host.controlEvents([{ action: 'turnLeft', state: 'start' }]);
                    frames(page, 5);
                    ids.forEach(newLine);
                    const before = angle();
                    frames(page, 5);
                    expect(angle()).not.toBe(before);
                    host.controlEvents([{ action: 'turnLeft', state: false }]);
                    frames(page, 60);
                    const still = angle();
                    frames(page, 10);
                    expect(angle()).toBe(still);
                    expectMine();

                    // A landing takes the ships out; the lift-off brings
                    // them back under the page's id.
                    host.removeEntity('ship');
                    host.removeEntity('escort');
                    frames(page, 10);
                    expect(part('ship')).toBeUndefined();
                    expect(part('escort')).toBeUndefined();
                    if (ids.length > 1) {
                        // Under an id that is gone before the next frame.
                        newLine(ids[0] + ids[0]);
                        await enter(page, true);
                        newLine(ids[1] + ids[1]);
                    } else {
                        await enter(page, true);
                    }
                    frames(page, 10);
                    expectMine();
                }
                expect(host.status().rollbackEvents).toEqual({
                    identityChanged: lines.flat().length,
                });
                expect(kindsSent()).toEqual([]);
            });
    }

    it('and that asks again is not ended by the earlier refusal', async () => {
        openRoom(THEIRS);
        const page = await makePage();
        expect(await page.host.joinRoom()).toBeFalse();
        expect(page.host.joinRefusal).toBeDefined();
        // The right files by now, and a first try that fails for want of an id.
        openRoom(MINE);
        page.worker.uuid = undefined;
        const asked = page.host.resync(true);
        page.worker.uuid = 'me';
        expect(await asked).toBeTrue();
        expect(page.host.status().resyncFailed).toBeUndefined();
    });
}
