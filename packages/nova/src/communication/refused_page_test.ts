import 'jasmine';
import { Angle } from 'nova_ecs/datatypes/angle';
import { Position } from 'nova_ecs/datatypes/position';
import { Vector } from 'nova_ecs/datatypes/vector';
import { MockCommunicator } from 'nova_ecs/plugins/mock_communicator';
import { MovementStateComponent } from 'nova_ecs/plugins/movement_plugin';
import { CommunicatorResource, MultiplayerData } from 'nova_ecs/plugins/multiplayer_plugin';
import { SerializerResource } from 'nova_ecs/plugins/serializer_plugin';
import { SYNTHETIC } from 'novaparse/synthetic/universe';
import { advanceSimulationDebt } from '../client/frame_pump.js';
import { describeJoinRefusal } from '../client/room_keys.js';
import { resetWarnThrottle } from '../common/log_throttle.js';
import { makeSystem, SIMULATION_STEP_MS } from '../nova_plugin/make_system.js';
import { ControlledByComponent } from '../nova_plugin/player/index.js';
import { makeShip } from '../nova_plugin/ship/index.js';
import { completeEntity } from '../nova_plugin/spawn/index.js';
import { DataDeclaration, unwrapRollbackMessage } from './rollback_protocol.js';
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
 */
describe('a page the room refuses', () => {
    let now: number;
    let timers: { due: number, ms: number, fire: () => void }[];
    let server: MockCommunicator;
    let me: MockCommunicator;
    let relay: RollbackRelay | undefined;

    beforeEach(() => {
        resetWarnThrottle();
        spyOn(console, 'warn');
        spyOn(console, 'error');
        now = 1000;
        spyOn(performance, 'now').and.callFake(() => now);
        server = new MockCommunicator('server');
        me = new MockCommunicator('me');
        const all = new Map([['server', server], ['me', me]]);
        for (const peer of all.values()) {
            peer.mockPeers = all;
            peer.peers.current.next(new Set(all.keys()));
        }
    });

    afterEach(() => relay?.close());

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
        const world = await makeSystem(SYNTHETIC.systems.thessaly, gameData,
            'worker', { npcs: false });
        const worker = new WorkerRoomCommunicator(
            (message, to) => me.sendMessage(message, to), workerRoomState(me));
        forwardRoomToWorker(me, {
            receiveRoomMessage: (source, message) =>
                worker.receiveMessage(source, message),
            updateRoomState: state => worker.updateRoomState(state),
        });
        world.resources.set(CommunicatorResource, worker);
        const host = new SimulationBridgeHost(world, gameData,
            { dataDeclaration: MINE });
        return { gameData, world, worker, host };
    }
    type Page = Awaited<ReturnType<typeof makePage>>;

    /** As a system entry puts the player in. */
    async function enter({ gameData, world, host }: Page) {
        const ship = makeShip((await gameData.data.Ship.get(SYNTHETIC.ships.skiff))!);
        ship.components.set(ControlledByComponent, { peerId: 'me' });
        ship.components.set(MultiplayerData, { owner: 'me' });
        const movement = ship.components.get(MovementStateComponent)!;
        movement.position = new Position(0, 50);
        movement.rotation = new Angle(1);
        movement.velocity = new Vector(0, 0);
        await completeEntity(world, ship);
        await host.addEntity('ship',
            world.resources.get(SerializerResource)!.encode(ship));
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

    const kindsSent = () => server.allMessages.map(message =>
        unwrapRollbackMessage((message as { message: unknown }).message)?.kind);

    async function expectPlaysOn(page: Page) {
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
            expect(page.host.snapshot().resyncFailed).toBeTrue();
        });
});
