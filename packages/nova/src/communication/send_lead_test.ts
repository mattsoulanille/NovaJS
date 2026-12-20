import 'jasmine';
import { MockCommunicator } from 'nova_ecs/plugins/mock_communicator';
import { CommunicatorResource } from 'nova_ecs/plugins/multiplayer_plugin';
import { SerializerPlugin } from 'nova_ecs/plugins/serializer_plugin';
import { TimePlugin } from 'nova_ecs/plugins/time_plugin';
import { World } from 'nova_ecs/world';
import { advanceSimulationDebt } from '../client/frame_pump.js';
import { SIMULATION_STEP_MS } from '../nova_plugin/make_system.js';
import { unwrapRollbackMessage, wrapRollbackMessage } from './rollback_protocol.js';
import { RollbackRelay } from './rollback_relay.js';
import {
    LEAD_SLEW_MS_PER_S, MAX_LEAD_MS, MIN_LEAD_MS, SendLead,
} from './send_lead.js';
import { SimulationBridgeHost } from './simulation_bridge_host.js';

describe('SendLead', () => {
    let lead: SendLead;
    const half = (roundTripMs: number) => MIN_LEAD_MS + roundTripMs / 2;

    beforeEach(() => {
        lead = new SendLead();
    });

    it('is four ticks until something is measured, and never less', () => {
        expect(lead.leadMs(0)).toBe(MIN_LEAD_MS);
        lead.note(0, 0);
        expect(lead.leadMs(0)).toBe(MIN_LEAD_MS);
    });

    it('is that and half the round trip', () => {
        lead.note(80, 0);
        expect(lead.leadMs(0)).toBeCloseTo(half(80), 9);
    });

    it('shares what rollbacks cost evenly between a near and a far peer', () => {
        const far = new SendLead();
        lead.note(20, 0);
        far.note(120, 0);
        // How far a record goes back at its receiver (send_lead.ts).
        const depth = (from: SendLead, roundTripMs: number, to: SendLead) =>
            roundTripMs + to.leadMs(0) - from.leadMs(0);
        expect(depth(lead, 20, far)).toBeCloseTo(70, 9);
        expect(depth(far, 120, lead)).toBeCloseTo(70, 9);
    });

    it('is capped for a connection that is always slower', () => {
        for (let t = 0; t < 3000; t += 500) lead.note(900, t);
        expect(lead.leadMs(3000)).toBe(MAX_LEAD_MS);
    });

    it('does not move for stalls', () => {
        for (let t = 0; t < 60_000; t += 400) {
            lead.note(t % 2000 === 1200 ? 400 : 50, t);
            expect(lead.leadMs(t)).toBeCloseTo(half(50), 9);
        }
    });

    it('follows a connection that changed, slowly', () => {
        lead.note(50, 0);
        let previous = lead.leadMs(0);
        for (const roundTripMs of [200, 80]) {
            const start = previous === half(50) ? 0 : 60_000;
            for (let t = start + 400; t <= start + 60_000; t += 400) {
                lead.note(roundTripMs, t);
                const now = lead.leadMs(t);
                expect(Math.abs(now - previous)).toBeLessThanOrEqual(
                    LEAD_SLEW_MS_PER_S * 0.4 + 1e-9);
                previous = now;
            }
            expect(previous).toBeCloseTo(half(roundTripMs), 9);
        }
    });

    it('keeps what it had while nothing is measured', () => {
        lead.note(160, 0);
        const high = lead.leadMs(0);
        expect(lead.leadMs(300_000)).toBe(high);
    });

    describe('at a system entry', () => {
        it('starts from what the last system ran at', () => {
            lead = new SendLead(150);
            expect(lead.leadMs(0)).toBe(150);
            lead = new SendLead(5000);
            expect(lead.leadMs(0)).toBe(MAX_LEAD_MS);
        });

        it('drops the round trips a busy page made slow', () => {
            lead.note(90, 0);
            lead.note(400, 500);
            lead.note(300, 1000);
            lead.leadMs(1000);
            lead.settleEntry();
            expect(lead.leadMs(1000)).toBeCloseTo(half(90), 9);
        });

        it('moves from what it remembered as slowly as ever', () => {
            lead = new SendLead(150);
            lead.leadMs(0);
            lead.note(60, 0);
            lead.settleEntry();
            expect(lead.leadMs(0)).toBe(150);
            expect(lead.leadMs(1000)).toBeCloseTo(150 - LEAD_SLEW_MS_PER_S, 9);
        });
    });
});

/**
 * The host, the pump's accumulator and the relay over a link with a delay,
 * on a virtual clock: are records logged where they were sent for?
 */
describe('the send-ahead lead over a delayed link', () => {
    let relay: RollbackRelay | undefined;
    afterEach(() => relay?.close());

    function makeLink({ rttMs, jitterMs = 0, frameMs = SIMULATION_STEP_MS,
        initialLeadMs }: {
            rttMs: number, jitterMs?: number, frameMs?: number,
            initialLeadMs?: number,
        }) {
        let now = 1000;
        spyOn(performance, 'now').and.callFake(() => now);
        const queue: { due: number, deliver: () => void }[] = [];
        const lastDue = new Map<string, number>();
        let seed = 7;
        const random = () => (seed = seed * 16807 % 2147483647) / 2147483647;
        const ends = new Map(['server', 'a'].map(
            uuid => [uuid, new MockCommunicator(uuid)]));
        for (const [uuid, end] of ends) {
            end.peers.current.next(new Set(ends.keys()));
            end.sendMessage = message => {
                const to = ends.get(uuid === 'a' ? 'server' : 'a')!;
                // (In order, as the socket keeps them.)
                const due = Math.max(lastDue.get(uuid) ?? 0,
                    now + rttMs / 2 + random() * jitterMs);
                lastDue.set(uuid, due);
                queue.push({ due, deliver: () => to.messages.next(
                    { source: uuid, message: structuredClone(message) }) });
            };
        }
        const server = ends.get('server')!;
        relay = new RollbackRelay(server, { autoClock: false });
        const world = new World('link test world');
        world.addPlugin(SerializerPlugin);
        world.addPlugin(TimePlugin);
        world.resources.set(CommunicatorResource, ends.get('a')!);
        const host = new SimulationBridgeHost(world, {} as never, { initialLeadMs });
        const stamps: number[] = [];
        const send = ends.get('a')!.sendMessage;
        ends.get('a')!.sendMessage = (message, destination) => {
            const rollback = unwrapRollbackMessage(message);
            if (rollback?.kind === 'inputs') stamps.push(rollback.record.tick);
            send(message, destination);
        };

        let nextFrame = now, nextSync = now, debt = 0;
        let pacing: ReturnType<SimulationBridgeHost['snapshot']>['pacing'];
        const rates: number[] = [];
        /** Runs `ms`; `onFrame` before each frame's steps. */
        const run = (ms: number, onFrame?: (frame: number) => void) => {
            const until = now + ms;
            for (let frame = 0; now < until;) {
                queue.sort((a, b) => a.due - b.due);
                const next = Math.min(queue[0]?.due ?? Infinity, nextFrame, nextSync);
                relay!.stepClock(next - now);
                now = next;
                if (queue[0]?.due === now) {
                    queue.shift()!.deliver();
                } else if (nextSync === now) {
                    nextSync += 250;
                    server.sendMessage(wrapRollbackMessage({ kind: 'tickSync',
                        tick: relay!.tick, settled: relay!.settledTick }));
                } else {
                    nextFrame += frameMs;
                    onFrame?.(frame++);
                    const step = advanceSimulationDebt({ timeDebt: debt,
                        elapsedMs: frameMs, paused: false, pendingSteps: 0, pacing });
                    debt = step.timeDebt;
                    if (step.steps > 0) {
                        pacing = host.stepAndSnapshot(step.steps).frame.pacing;
                        if (pacing) rates.push(pacing.rate / (pacing.speed ?? 1));
                    }
                }
            }
        };
        const press = (frame: number) => {
            if (frame % 20 === 0) {
                host.controlEvents([{ action: 'turnLeft',
                    state: frame % 40 === 0 ? 'start' : false }]);
            }
        };
        const retimed = () => host.status().rollbackEvents?.['retimed'] ?? 0;
        return { host, run, press, retimed, stamps, rates };
    }

    for (const [name, options] of Object.entries({
        '120 ms': { rttMs: 120 },
        '200 ms': { rttMs: 200 },
        '80 ms and up to 15 ms jitter each way': { rttMs: 80, jitterMs: 15 },
        '120 ms at 20 frames a second': { rttMs: 120, frameMs: 50 },
    })) {
        it(`has every record logged where it was applied at ${name}, the first one too`, () => {
            const { run, press, retimed, stamps } = makeLink(options);
            // Settled by the probes alone: no input before this.
            run(15_000);
            run(20_000, press);
            expect(stamps.length).toBeGreaterThan(15);
            expect(retimed()).toBe(0);
        });
    }

    it('holds at 2x', () => {
        const { host, run, press, retimed, stamps } = makeLink({ rttMs: 120 });
        host.setSpeedVote(true, true);
        run(20_000);
        expect(host.snapshot().pacing?.speed).toBe(2);
        run(10_000, press);
        expect(stamps.length).toBeGreaterThan(15);
        expect(retimed()).toBe(0);
    });

    it('never speeds up or slows down by more than the slew, and never '
        + 'stamps a record before the last', () => {
        const { run, press, rates, stamps } = makeLink({ rttMs: 200, jitterMs: 30 });
        run(60_000, press);
        expect(Math.max(...rates)).toBeLessThanOrEqual(1.05 + 1e-9);
        expect(Math.min(...rates)).toBeGreaterThanOrEqual(0.95 - 1e-9);
        for (let i = 1; i < stamps.length; i++) {
            expect(stamps[i]!).toBeGreaterThan(stamps[i - 1]!);
        }
    });

    it('is right for the first input after a system entry', async () => {
        const { host, run, press, retimed, stamps } =
            makeLink({ rttMs: 120, initialLeadMs: 160 });
        // The sim is not stepped while the entry is made ready.
        host.step = () => { };
        run(1500);
        delete (host as Partial<SimulationBridgeHost>).step;
        host.controlEvents([{ action: 'accelerate', state: 'start' }]);
        await host.catchUpToRoomClock();
        run(3000, press);
        expect(stamps.length).toBeGreaterThan(5);
        // What went out during the catch-up included (an arrival's ship).
        expect(retimed()).toBe(0);
    });
});
