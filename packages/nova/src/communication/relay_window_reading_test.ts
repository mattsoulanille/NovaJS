import 'jasmine';
import { MockCommunicator } from 'nova_ecs/plugins/mock_communicator';
import { CommunicatorResource } from 'nova_ecs/plugins/multiplayer_plugin';
import { SerializerPlugin } from 'nova_ecs/plugins/serializer_plugin';
import { SnapshotPolicies, SnapshotPoliciesResource } from 'nova_ecs/plugins/snapshot_plugin';
import { TimePlugin, TimeResource } from 'nova_ecs/plugins/time_plugin';
import { World } from 'nova_ecs/world';
import { SIMULATION_STEP_MS } from '../nova_plugin/make_system.js';
import { RoomSpeedState, unwrapRollbackMessage, wrapRollbackMessage } from './rollback_protocol.js';
import { RoomClock } from './room_clock.js';
import { SimulationBridgeHost } from './simulation_bridge_host.js';

/**
 * What a peer makes of the relay's clock and settle-window readings across
 * stalls, speed changes and new room logs (simulation_bridge_host.ts
 * noteOpenTicks and the catch-up reply's clock, #472, #477). The relay is
 * scripted: each spec says what its tickSyncs and catch-up replies read.
 */
describe('the relay\'s window and clock, as a peer reads them', () => {
    let now: number;
    beforeEach(() => {
        now = 10_000;
        spyOn(performance, 'now').and.callFake(() => now);
    });

    /** Real time for `ticks` 1x ticks. */
    const ticks = (count: number) => count * SIMULATION_STEP_MS;

    interface Reply {
        tick: number;
        settled: number;
        timeline?: string;
        roomSpeed?: RoomSpeedState;
    }

    const oneX: RoomSpeedState = { speed: 1, atTick: 0, fastVotes: 0,
        totalVoters: 1 };

    async function joined(first: Reply) {
        let reply = first;
        const comm = new MockCommunicator('me');
        comm.peers.current.next(new Set(['server', 'me']));
        comm.sendMessage = message => {
            const rollback = unwrapRollbackMessage(message);
            if (rollback?.kind === 'joinRequest') {
                const answer = reply;
                queueMicrotask(() => fromServer({
                    kind: 'catchUp', records: [], timeline: 'room',
                    roomSpeed: oneX, request: rollback.request, ...answer,
                }));
            }
        };
        const fromServer = (message: Parameters<typeof wrapRollbackMessage>[0]) =>
            comm.messages.next({ source: 'server', message: wrapRollbackMessage(message) });
        const world = new World('relay window reading');
        world.addPlugin(SerializerPlugin);
        world.addPlugin(TimePlugin);
        const policies = new SnapshotPolicies();
        const time = world.resources.get(TimeResource)!;
        policies.addResource({
            name: 'time',
            save: () => ({ ...time }),
            restore: saved => Object.assign(time, saved as object),
        });
        world.resources.set(SnapshotPoliciesResource, policies);
        world.resources.set(CommunicatorResource, comm);
        const host = new SimulationBridgeHost(world, {
            ids: Promise.resolve({} as never),
            data: { Ship: { getCached: () => undefined } },
        } as never, { resyncCooldownMs: 0 });
        expect(await host.joinRoom(1000)).toBeTrue();
        const inside = host as unknown as {
            openTicks: number, roomClock: RoomClock };
        return {
            host,
            open: () => inside.openTicks,
            estimate: () => inside.roomClock.estimatedServerTick(now),
            events: () => host.status().rollbackEvents ?? {},
            tickSync: (tick: number, settled: number) =>
                fromServer({ kind: 'tickSync', tick, settled }),
            roomSpeed: (tick: number, state: RoomSpeedState) =>
                fromServer({ kind: 'roomSpeed', tick, ...state }),
            /** A resync whose catch-up reply reads `next`. */
            resync: async (next: Reply) => {
                reply = next;
                expect(await host.resync(true)).toBeTrue();
            },
        };
    }

    describe('the settle window (noteOpenTicks)', () => {
        it('takes a steady reading as it is', async () => {
            const { open, tickSync } = await joined({ tick: 1000, settled: 940 });
            expect(open()).toBe(60);
            tickSync(1015, 955);
            expect(open()).toBe(60);
        });

        it('counts a reading held through a server stall no wider than the '
            + 'last steady one, and the jump after it as it is', async () => {
            const { open, tickSync } = await joined({ tick: 1000, settled: 940 });
            tickSync(1015, 955);
            // The server stood still for 285 ticks; its settled tick is held
            // where it was until what queued meanwhile is read.
            tickSync(1300, 955);
            expect(open()).toBe(60);
            tickSync(1301, 956);
            expect(open()).toBe(60);
            // Then it jumps: a real reading again.
            tickSync(1315, 1255);
            expect(open()).toBe(60);
            tickSync(1330, 1270);
            expect(open()).toBe(60);
        });

        it('does not count a reading that was partly held as steady '
            + '(#477: half of the clock\'s progress was enough)', async () => {
            const { open, tickSync } = await joined({ tick: 1000, settled: 940 });
            tickSync(1015, 955);
            // The settled tick moved 10 of the clock's 15.
            tickSync(1030, 965);
            expect(open()).toBe(60);
            // The next kept pace with that one: the relay's window is that
            // wide now, steadily.
            tickSync(1045, 980);
            expect(open()).toBe(65);
        });

        it('caps a first reading that was held at the nominal window: a join '
            + 'just after a stall (#477)', async () => {
            const { open, tickSync } = await joined({ tick: 1300, settled: 940 });
            expect(open()).toBe(60);
            tickSync(1301, 941);
            expect(open()).toBe(60);
            tickSync(1315, 1255);
            expect(open()).toBe(60);
        });

        it('takes a room\'s first second, narrower than the window, as it is',
            async () => {
                const { open, tickSync } = await joined({ tick: 20, settled: 0 });
                expect(open()).toBe(20);
                tickSync(35, 0);
                expect(open()).toBe(35);
            });

        it('relaxes to half the clock\'s progress only across a speed '
            + 'boundary: 1x to 2x and back', async () => {
            const { open, tickSync, roomSpeed } = await joined(
                { tick: 1000, settled: 940 });
            tickSync(1015, 955);
            // 2x from 1031: the clock runs twice as fast as the 1x ticks in
            // the window settle.
            roomSpeed(1030, { speed: 2, atTick: 1031, fastVotes: 1,
                totalVoters: 1 });
            tickSync(1030, 970);
            tickSync(1060, 985);
            expect(open()).toBe(75);
            tickSync(1090, 1000);
            expect(open()).toBe(90);
            // A second on, the window is all 2x ticks: 120 of them.
            tickSync(1135, 1022);
            expect(open()).toBe(113);
            tickSync(1151, 1031);
            expect(open()).toBe(120);
            tickSync(1181, 1061);
            expect(open()).toBe(120);
            tickSync(1211, 1091);
            expect(open()).toBe(120);
            // Past the boundary, half no longer does: the settled tick moved
            // 15 of the clock's 30.
            tickSync(1241, 1106);
            expect(open()).toBe(120);
            tickSync(1271, 1151);
            expect(open()).toBe(120);
            // Back to 1x from 1272: the window's 2x ticks settle faster than
            // the clock moves, and it narrows to 60 again.
            roomSpeed(1271, { speed: 1, atTick: 1272, fastVotes: 0,
                totalVoters: 1 });
            tickSync(1287, 1182);
            expect(open()).toBe(105);
            tickSync(1332, 1272);
            expect(open()).toBe(60);
        });

        it('starts over on a new room log: a restarted server\'s first '
            + 'reading is weighed afresh, at its own speed (#477)', async () => {
            const { open, tickSync, roomSpeed, resync } = await joined(
                { tick: 1000, settled: 940 });
            roomSpeed(1000, { speed: 2, atTick: 1001, fastVotes: 1,
                totalVoters: 1 });
            tickSync(1120, 1000);
            now += ticks(60);
            tickSync(1240, 1120);
            expect(open()).toBe(120);
            // The server restarted at 1x and stalled: its settled tick is
            // held 400 behind. Neither the old room's 2x window nor that
            // one is the new room's.
            now += ticks(30);
            await resync({ tick: 5000, settled: 4600, timeline: 'restarted',
                roomSpeed: oneX });
            expect(open()).toBe(60);
            tickSync(5015, 4601);
            expect(open()).toBe(60);
            tickSync(5030, 4970);
            expect(open()).toBe(60);
        });
    });

    describe('a resync\'s catch-up reply and the room clock', () => {
        it('goes on from the syncs before it on the same room log, within '
            + 'their window: a late reply does not pull the clock back',
            async () => {
                const { estimate, events, tickSync, resync } = await joined(
                    { tick: 1000, settled: 940 });
                now += ticks(15);
                tickSync(1015, 955);
                // The reply was built at 1100 and arrived 20 ticks later.
                now += ticks(105);
                await resync({ tick: 1100, settled: 1040, timeline: 'room' });
                expect(events()['clockContinued']).toBe(1);
                expect(estimate()).toBeCloseTo(1120, 6);
            });

        it('starts over after a longer silence than the syncs count for '
            + '(#477: a relay clock that lost time)', async () => {
            const { estimate, events, tickSync, resync } = await joined(
                { tick: 1000, settled: 940 });
            tickSync(1000, 940);
            // Five seconds of nothing; the server's clock stood still for
            // a while of it and gave up catching up.
            now += 5000;
            await resync({ tick: 1100, settled: 1040, timeline: 'room' });
            expect(events()['clockContinued']).toBeUndefined();
            expect(events()['clockReset']).toBe(2);
            expect(estimate()).toBeCloseTo(1100, 6);
        });

        it('starts over on another room log', async () => {
            const { estimate, events, tickSync, resync } = await joined(
                { tick: 1000, settled: 940 });
            now += ticks(15);
            tickSync(1015, 955);
            now += ticks(105);
            await resync({ tick: 200, settled: 140, timeline: 'restarted' });
            expect(events()['clockContinued']).toBeUndefined();
            expect(estimate()).toBeCloseTo(200, 6);
        });
    });
});
