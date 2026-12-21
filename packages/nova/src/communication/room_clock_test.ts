import 'jasmine';
import { SIMULATION_STEP_MS } from '../nova_plugin/make_system.js';
import { RoomClock } from './room_clock.js';
import { SendLead } from './send_lead.js';

describe('RoomClock', () => {
    it('extrapolates at 1x by default and switches at the exact atTick boundary', () => {
        const clock = new RoomClock();
        // Server at tick 100, announcing 2x effective at tick 105.
        clock.setSpeed({
            speed: 2, atTick: 105, fastVotes: 2, totalVoters: 2,
        }, 100, 1000);

        expect(clock.speedAt(100)).toBe(1);
        expect(clock.speedAt(104)).toBe(1);
        expect(clock.speedAt(105)).toBe(2);
        expect(clock.speedAt(200)).toBe(2);

        // Before the boundary: 3 steps at 1x -> tick 103.
        expect(clock.estimatedServerTick(1000 + 3 * SIMULATION_STEP_MS))
            .toBeCloseTo(103, 6);
        // Exactly at the boundary: 5 steps at 1x -> tick 105.
        expect(clock.estimatedServerTick(1000 + 5 * SIMULATION_STEP_MS))
            .toBeCloseTo(105, 6);
        // After the boundary: 5 steps at 1x + 4 steps at 2x -> 105 + 8 = 113.
        expect(clock.estimatedServerTick(1000 + 9 * SIMULATION_STEP_MS))
            .toBeCloseTo(113, 6);
    });

    it('extrapolates piecewise-linearly across a 2x -> 1x slowdown at atTick', () => {
        const clock = new RoomClock();
        // Server at tick 200 (running 2x), announcing 1x effective at tick 206.
        clock.setSpeed({
            speed: 1, atTick: 206, fastVotes: 1, totalVoters: 2,
        }, 200, 5000);

        expect(clock.speedAt(205)).toBe(2);
        expect(clock.speedAt(206)).toBe(1);

        // 6 ticks at 2x take 3 * SIMULATION_STEP_MS.
        expect(clock.estimatedServerTick(5000 + 1.5 * SIMULATION_STEP_MS))
            .toBeCloseTo(203, 6);
        expect(clock.estimatedServerTick(5000 + 3 * SIMULATION_STEP_MS))
            .toBeCloseTo(206, 6);
        // 4 more steps at 1x -> 210.
        expect(clock.estimatedServerTick(5000 + 7 * SIMULATION_STEP_MS))
            .toBeCloseTo(210, 6);
    });

    it('paces around 1x before atTick and around 2x from atTick onward', () => {
        const clock = new RoomClock();
        clock.setSpeed({
            speed: 2, atTick: 105, fastVotes: 1, totalVoters: 1,
        }, 100, 0);

        // At localTick 104 (with server at 100, 4 ticks lead): base speed is 1.
        const before = clock.pacing(104, 0)!;
        expect(before.speed).toBe(1);
        expect(before.behindTicks).toBeCloseTo(0, 6);
        expect(before.rate).toBeCloseTo(1, 6);

        // At localTick 105 (at boundary, server at 105): base speed switches to 2
        // and send-ahead lead scales to 8 ticks (same ~67 ms wall-clock margin).
        clock.resetDrift();
        const atBoundary = clock.pacing(113, 5 * SIMULATION_STEP_MS)!;
        expect(atBoundary.speed).toBe(2);
        expect(atBoundary.behindTicks).toBeCloseTo(0, 6);
        expect(atBoundary.rate).toBeCloseTo(2, 6);
    });

    it('keeps running at 2x across subsequent tickSync messages', () => {
        const clock = new RoomClock();
        clock.setSpeed({
            speed: 2, atTick: 50, fastVotes: 1, totalVoters: 1,
        }, 50, 0);
        clock.sync(170, 1000);
        expect(clock.estimatedServerTick(1000 + 10 * SIMULATION_STEP_MS))
            .toBeCloseTo(190, 6);
        expect(clock.speedAt(170)).toBe(2);
    });

    describe('behindTicks', () => {
        it('is the drift pacing() reports, raw and without touching its '
            + 'smoothing', () => {
            const clock = new RoomClock();
            expect(clock.behindTicks(0, 0)).toBeUndefined();
            clock.sync(100, 0);
            // Server 100 + 4-tick lead - local 80.
            expect(clock.behindTicks(80, 0)).toBeCloseTo(24, 6);
            // Reading it twice changes nothing; pacing() then smooths
            // from scratch (its first reading IS the raw drift).
            expect(clock.behindTicks(80, 0)).toBeCloseTo(24, 6);
            const pacing = clock.pacing(80, 0)!;
            expect(pacing.behindTicks).toBeCloseTo(24, 6);
            expect(pacing.rate).toBeCloseTo(1.05, 6);
            // Ahead of the target: negative.
            expect(clock.behindTicks(110, 0)).toBeCloseTo(-6, 6);
        });

        it('scales the send-ahead lead with the room speed', () => {
            const clock = new RoomClock();
            clock.setSpeed({
                speed: 2, atTick: 0, fastVotes: 1, totalVoters: 1,
            }, 200, 0);
            // 200 + 8-tick lead at 2x - 190, then 2 ticks per step.
            expect(clock.behindTicks(190, 0)).toBeCloseTo(18, 6);
            expect(clock.behindTicks(190, 3 * SIMULATION_STEP_MS))
                .toBeCloseTo(24, 6);
        });
    });

    describe('the lead it is given (send_lead.ts)', () => {
        const noted = (roundTripMs: number) => {
            const lead = new SendLead();
            lead.note(roundTripMs, 0);
            return lead;
        };

        it('is a time: twice the ticks at 2x', () => {
            // 4 ticks, and half of a round trip of 12.
            for (const [speed, ticks] of [[1, 10], [2, 20]] as const) {
                const clock = new RoomClock(noted(12 * SIMULATION_STEP_MS));
                clock.setSpeed({ speed, atTick: 0, fastVotes: 0, totalVoters: 1 },
                    100, 0);
                expect(clock.behindTicks(100, 0)).toBeCloseTo(ticks, 6);
            }
        });

        it('has the right ticks of each speed across a change', () => {
            const clock = new RoomClock(noted(12 * SIMULATION_STEP_MS));
            // 1x until tick 104, then 2x: 4 steps at 1x, 6 at 2x.
            clock.setSpeed({ speed: 2, atTick: 104, fastVotes: 1, totalVoters: 1 },
                100, 0);
            expect(clock.behindTicks(100, 0)).toBeCloseTo(4 + 12, 6);
        });

        it('moves the peer by the slew alone', () => {
            const lead = noted(0);
            const clock = new RoomClock(lead);
            clock.sync(100, 0);
            expect(clock.pacing(104, 0)!.rate).toBeCloseTo(1, 6);
            for (let i = 0; i < 4; i++) lead.note(300, 0);
            // The local clock, running at the rate it is given.
            let local = 104;
            let fastest = 0;
            for (let ms = 10; ms <= 30_000; ms += 10) {
                const { rate } = clock.pacing(local, ms)!;
                local += rate * 10 / SIMULATION_STEP_MS;
                fastest = Math.max(fastest, rate);
            }
            // 9 ticks further ahead, at 1% fast.
            expect(local - 104 - 30_010 / SIMULATION_STEP_MS).toBeCloseTo(9, 1);
            expect(fastest).toBeLessThan(1.02);
        });
    });

    describe('late syncs', () => {
        const at = (tick: number) => tick * SIMULATION_STEP_MS;

        it('ignores a sync that arrived late: the estimate never drops '
            + 'for a delayed message', () => {
            const clock = new RoomClock();
            clock.sync(60, at(60));
            // The tick-120 sync sat 12 ticks in a busy event loop.
            clock.sync(120, at(132));
            expect(clock.estimatedServerTick(at(132))).toBeCloseTo(132, 6);
            // And the next timely one changes nothing either.
            clock.sync(180, at(180));
            expect(clock.estimatedServerTick(at(190))).toBeCloseTo(190, 6);
        });

        it('takes a sync that shows the clock further on (an earlier '
            + 'anchor was late)', () => {
            const clock = new RoomClock();
            // A join reply that arrived 24 ticks after it was sent.
            clock.sync(100, at(124));
            expect(clock.estimatedServerTick(at(160))).toBeCloseTo(136, 6);
            clock.sync(160, at(160));
            expect(clock.estimatedServerTick(at(160))).toBeCloseTo(160, 6);
        });

        it('forgets late anchors after the window, so a server that runs '
            + 'slow is followed', () => {
            const clock = new RoomClock();
            clock.sync(15, at(15));
            // From here the server's clock runs 10 ticks behind the
            // extrapolation; within the window the early anchor wins ...
            for (let tick = 60; tick <= 240; tick += 15) {
                clock.sync(tick - 10, at(tick));
                expect(clock.estimatedServerTick(at(tick))).toBeCloseTo(tick, 6);
            }
            // ... and once it ages out the slower clock is the estimate.
            clock.sync(250, at(260));
            expect(clock.estimatedServerTick(at(260))).toBeCloseTo(250, 6);
        });

        it('keeps its estimate through a silence, whatever queued up '
            + 'meanwhile', () => {
            const clock = new RoomClock();
            clock.sync(90, at(90));
            clock.sync(100, at(105));
            // Busy for ten seconds, then all forty syncs at once, the last
            // of them sent 10 ticks before.
            for (let tick = 110; tick <= 695; tick += 15) {
                clock.sync(tick, at(705));
            }
            expect(clock.estimatedServerTick(at(705))).toBeCloseTo(705, 6);
            // As long as any other sync counts.
            for (let tick = 720; tick <= 960; tick += 15) {
                clock.sync(tick - 8, at(tick));
            }
            expect(clock.estimatedServerTick(at(960))).toBeCloseTo(952, 6);
        });

        it('follows a server that lost time, from its second sync on', () => {
            const clock = new RoomClock();
            clock.sync(100, at(100));
            // It stood still for 900 ticks and caught up 600 of them.
            clock.sync(700, at(1000));
            clock.sync(715, at(1015));
            expect(clock.estimatedServerTick(at(1015))).toBeCloseTo(715, 6);
        });

        it('takes a far-lower clock at once (a new timeline, not a late '
            + 'message), and reset() forgets everything', () => {
            const clock = new RoomClock();
            clock.sync(5000, 0);
            clock.sync(10, at(10));
            expect(clock.estimatedServerTick(at(10))).toBeCloseTo(10, 6);
            clock.reset();
            expect(clock.estimatedServerTick(at(10))).toBeUndefined();
        });

        describe('a resync\'s catch-up reply (continueWith, #472)', () => {
            const state = { speed: 1 as const, atTick: 0, fastVotes: 0,
                totalVoters: 1 };

            it('keeps the syncs from before it: a late reply does not pull '
                + 'the clock back', () => {
                const clock = new RoomClock();
                clock.setSpeed(state, 100, at(100));
                clock.sync(160, at(160));
                // The reply was built at 200 and arrived 16 ticks later.
                expect(clock.continueWith(200, state, at(216))).toBeTrue();
                expect(clock.estimatedServerTick(at(216))).toBeCloseTo(216, 6);
                // A reset (a new room log) anchors on the reply alone.
                clock.reset();
                clock.setSpeed(state, 200, at(216));
                expect(clock.estimatedServerTick(at(216))).toBeCloseTo(200, 6);
            });

            it('takes the reply when it is the newest word', () => {
                const clock = new RoomClock();
                clock.setSpeed(state, 100, at(100));
                expect(clock.continueWith(150, state, at(150))).toBeTrue();
                expect(clock.estimatedServerTick(at(150))).toBeCloseTo(150, 6);
            });

            it('changes nothing when the speed schedule is another one, or '
                + 'there is no clock yet', () => {
                const clock = new RoomClock();
                expect(clock.continueWith(200, state, at(216))).toBeFalse();
                expect(clock.estimatedServerTick(at(216))).toBeUndefined();
                clock.setSpeed(state, 100, at(100));
                expect(clock.continueWith(200,
                    { ...state, speed: 2, atTick: 190 }, at(216))).toBeFalse();
                expect(clock.estimatedServerTick(at(216))).toBeCloseTo(216, 6);
                expect(clock.speedAt(200)).toBe(1);
            });

            it('goes on through more than a second of silence, but not past '
                + 'the time its syncs count for (#477)', () => {
                const clock = new RoomClock();
                clock.setSpeed(state, 100, at(100));
                // A second and a half of nothing; the reply was built at 180
                // and arrived 10 ticks later.
                expect(clock.continueWith(180, state, at(200))).toBeTrue();
                expect(clock.estimatedServerTick(at(200))).toBeCloseTo(200, 6);
                // Fifteen seconds of nothing: the server stood still and
                // caught up 600 ticks of the 900. The old syncs say nothing
                // of that clock, and their extrapolation would run 300
                // ahead of it.
                const late = new RoomClock();
                late.setSpeed(state, 100, at(100));
                expect(late.continueWith(700, state, at(1000))).toBeFalse();
                late.reset();
                late.setSpeed(state, 700, at(1000));
                expect(late.estimatedServerTick(at(1000))).toBeCloseTo(700, 6);
                // Just inside the window it still goes on.
                const inside = new RoomClock();
                inside.setSpeed(state, 100, at(100));
                expect(inside.continueWith(330, state,
                    at(100) + 4000)).toBeTrue();
            });
        });

        describe('roomSpeed notices (noteSpeed, #477)', () => {
            const state = { speed: 1 as const, atTick: 0, fastVotes: 0,
                totalVoters: 2 };

            it('take a tally that changes nothing else as one more sync: the '
                + 'history stays', () => {
                const clock = new RoomClock();
                clock.setSpeed(state, 100, at(100));
                clock.sync(140, at(152));
                // One player of two wants 2x; the notice came 10 ticks late.
                clock.noteSpeed({ ...state, fastVotes: 1 }, 150, at(160));
                expect(clock.estimatedServerTick(at(160))).toBeCloseTo(160, 6);
                expect(clock.speedState?.fastVotes).toBe(1);
                expect(clock.speedAt(1000)).toBe(1);
            });

            it('keep the syncs that still hold across a switch', () => {
                const clock = new RoomClock();
                clock.setSpeed(state, 100, at(100));
                clock.sync(140, at(152));
                // 2x from 161, announced at 160 and 10 ticks late: from the
                // tick-100 sync, 61 ticks at 1x and then 9 steps at 2x (the
                // notice alone would say 160).
                clock.noteSpeed({ speed: 2, atTick: 161, fastVotes: 2,
                    totalVoters: 2 }, 160, at(170));
                expect(clock.speedAt(160)).toBe(1);
                expect(clock.speedAt(161)).toBe(2);
                expect(clock.estimatedServerTick(at(170))).toBeCloseTo(179, 6);
            });

            it('drop the syncs from before the last boundary on a switch '
                + 'back: they ran at another speed', () => {
                const clock = new RoomClock();
                clock.setSpeed(state, 100, at(100));
                clock.noteSpeed({ speed: 2, atTick: 151, fastVotes: 2,
                    totalVoters: 2 }, 150, at(150));
                clock.sync(208, at(180));
                // Back to 1x from 211. Taken at 2x up to it, the tick-100
                // sync would say 245.5 at step 190.
                clock.noteSpeed({ speed: 1, atTick: 211, fastVotes: 1,
                    totalVoters: 2 }, 210, at(180));
                expect(clock.speedAt(210)).toBe(2);
                expect(clock.speedAt(211)).toBe(1);
                expect(clock.estimatedServerTick(at(190))).toBeCloseTo(220.5, 6);
            });
        });
    });
});
