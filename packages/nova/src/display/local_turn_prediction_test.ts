import 'jasmine';
import { Angle } from 'nova_ecs/datatypes/angle';
import { Position } from 'nova_ecs/datatypes/position';
import { Vector } from 'nova_ecs/datatypes/vector';
import { Entity } from 'nova_ecs/entity';
import {
    MovementPhysicsComponent, MovementState, MovementStateComponent,
    MovementTimeLimitResource, MovementType,
} from 'nova_ecs/plugins/movement_plugin';
import { FixedTimestepResource, TimePlugin } from 'nova_ecs/plugins/time_plugin';
import { World } from 'nova_ecs/world';
import { advanceSimulationDebt } from '../client/frame_pump.js';
import type { ControlAction } from '../nova_plugin/core/index.js';
import { DisabledComponent } from '../nova_plugin/ship/index.js';
import { JumpComponent } from '../nova_plugin/travel/index.js';
import {
    blendRotation, CORRECTION_TAU_MS, heldTurning, keyedRotation,
    LocalTurnPredictor, simulationOverridesKeys, SNAP_RADIANS, StepRequest, syncedStep,
} from './local_turn_prediction.js';
import {
    advanceDisplayClock, MovementExtrapolationPlugin, snapshotMaxLeadMs,
} from './movement_extrapolation_plugin.js';

const STEP_MS = 1000 / 60;
const TURN_RATE = 2 * Math.PI / 3; // 120°/s, the Shuttle's
const TICK_TURN = TURN_RATE * STEP_MS / 1000;

describe('heldTurning', () => {
    const held = (...actions: ControlAction[]) => new Set(actions);
    it('is the turn keys\' turning', () => {
        expect(heldTurning(held())).toBe(0);
        expect(heldTurning(held('turnLeft'))).toBe(-1);
        expect(heldTurning(held('turnRight', 'accelerate'))).toBe(1);
        expect(heldTurning(held('turnLeft', 'turnRight'))).toBe(0);
    });
    it('says nothing while point-to or reverse steers the ship', () => {
        expect(heldTurning(held('turnLeft', 'pointTo'))).toBeUndefined();
        expect(heldTurning(held('reverse'))).toBeUndefined();
    });
});

describe('blendRotation', () => {
    it('adds the frame\'s own turn when the authority agrees', () => {
        expect(blendRotation({
            shown: 0.5, step: 0.01, authoritative: 0.51, frameMs: 6,
        })).toBeCloseTo(0.51, 12);
    });
    it('pulls toward the authority over CORRECTION_TAU_MS, never jumping', () => {
        let shown = 0;
        const authoritative = 0.05;
        const seen: number[] = [];
        for (let t = 0; t < 5 * CORRECTION_TAU_MS; t += 6) {
            shown = blendRotation({ shown, step: 0, authoritative, frameMs: 6 });
            seen.push(shown);
        }
        // Monotone, each frame a fraction of what is left.
        for (let i = 1; i < seen.length; i++) {
            expect(seen[i]).toBeGreaterThanOrEqual(seen[i - 1]);
        }
        expect(seen[0]).toBeLessThan(authoritative * 0.25);
        expect(shown).toBeCloseTo(authoritative, 3);
    });
    it('is frame-rate independent', () => {
        const after = (frameMs: number) => {
            let shown = 0;
            for (let t = 0; t < 60 - 1e-9; t += frameMs) {
                shown = blendRotation({
                    shown, step: 0, authoritative: 0.1, frameMs,
                });
            }
            return shown;
        };
        expect(after(1000 / 165)).toBeCloseTo(after(1000 / 60), 2);
    });
    it('wraps across ±π', () => {
        const shown = blendRotation({
            shown: Math.PI - 0.01, step: 0.005,
            authoritative: -Math.PI + 0.005, frameMs: 6,
        });
        // Between the two, the short way round (through π), not across 0.
        expect(Math.abs(shown)).toBeGreaterThan(Math.PI - 0.01);
    });
    it('takes a large difference (or a teleport) at once', () => {
        expect(blendRotation({
            shown: 0, step: 0, authoritative: SNAP_RADIANS + 0.01, frameMs: 6,
        })).toBeCloseTo(SNAP_RADIANS + 0.01, 12);
        expect(blendRotation({
            shown: 0, step: 0, authoritative: 0.02, frameMs: 6, snap: true,
        })).toBeCloseTo(0.02, 12);
    });
});

function movement(turning: number, extra: Partial<MovementState> = {}):
    MovementState {
    return {
        position: new Position(0, 0), velocity: new Vector(0, 0),
        rotation: new Angle(0), turning, turnBack: false, accelerating: 0,
        ...extra,
    };
}

const physics = () => ({
    acceleration: 100, maxVelocity: 100, turnRate: TURN_RATE,
    movementType: MovementType.INERTIAL,
});
const frame = { delta_ms: STEP_MS, delta_s: STEP_MS / 1000, time: 0, frame: 0 };

/** One request, then its snapshot, as the pump does them. */
function landed(predictor: LocalTurnPredictor, state: MovementState | undefined,
    told: number | undefined, keysOverridden?: boolean) {
    const request = predictor.noteRequest(STEP_MS, told);
    predictor.noteSnapshot(request, 'ship', state, keysOverridden);
}

describe('keyedRotation', () => {
    const base = { rotation: 0.5, turnRate: TURN_RATE };
    it('adds the steps in flight at the turning each was told, then the unstepped time at the live one', () => {
        expect(keyedRotation({
            ...base, unsteppedMs: 10, live: 0,
            inFlight: [{ simMs: 2 * STEP_MS, told: -1 }],
        })).toBeCloseTo(0.5 - 2 * TICK_TURN, 12);
        expect(keyedRotation({
            ...base, unsteppedMs: STEP_MS / 2, live: 1, inFlight: [],
        })).toBeCloseTo(0.5 + TICK_TURN / 2, 12);
        // Half a tick of key delay off the unstepped time (only).
        expect(keyedRotation({
            ...base, unsteppedMs: STEP_MS / 2, live: 1, keyDelayMs: STEP_MS / 2,
            inFlight: [{ simMs: STEP_MS, told: 1 }],
        })).toBeCloseTo(0.5 + TICK_TURN, 12);
    });
    it('knows nothing when a turning is unknown', () => {
        expect(keyedRotation({
            ...base, unsteppedMs: 0, live: undefined, inFlight: [],
        })).toBeUndefined();
        expect(keyedRotation({
            ...base, unsteppedMs: 0, live: 0,
            inFlight: [{ simMs: STEP_MS, told: undefined }],
        })).toBeUndefined();
    });
});

describe('LocalTurnPredictor', () => {
    it('drives the turn from the keys while the simulation obeys them', () => {
        const predictor = new LocalTurnPredictor(STEP_MS);
        landed(predictor, movement(1), 1);
        predictor.track('ship', 0);
        expect(predictor.predictingFromKeys).toBeTrue();
        const state = movement(1);
        predictor.before(state, false);
        expect(state.turning).toBe(0);
    });
    it('leaves a ship the simulation steers some other way alone', () => {
        const predictor = new LocalTurnPredictor(STEP_MS);
        // Point-to / autopilot: a turnTo.
        landed(predictor, movement(1, { turnTo: new Angle(1) }), 0);
        predictor.track('ship', -1);
        expect(predictor.predictingFromKeys).toBeFalse();
        const state = movement(1, { turnTo: new Angle(1) });
        predictor.before(state, false);
        expect(state.turning).toBe(1);
        // Retrograde.
        landed(predictor, movement(0, { turnBack: true }), 0);
        expect(predictor.predictingFromKeys).toBeFalse();
    });
    it('stops trusting the keys when the simulation ignored them', () => {
        // A disabled ship at rest: it was told "left", and its turn state
        // did not change (no MovementState in the frame at all).
        const predictor = new LocalTurnPredictor(STEP_MS);
        landed(predictor, movement(0), 0);
        predictor.track('ship', -1);
        expect(predictor.predictingFromKeys).toBeTrue();
        landed(predictor, undefined, -1);
        expect(predictor.predictingFromKeys).toBeFalse();
        // The keys work again: the next told change shows up.
        landed(predictor, movement(-1), -1);
        expect(predictor.predictingFromKeys).toBeTrue();
    });
    it('never trusts the keys while the simulation takes the controls away', () => {
        // A disabled ship at rest with no key down AGREES with the keys
        // (turning 0, told 0); pressing one must not turn it on the display.
        const predictor = new LocalTurnPredictor(STEP_MS);
        landed(predictor, movement(0), 0, true);
        predictor.track('ship', -1);
        expect(predictor.predictingFromKeys).toBeFalse();
        const state = movement(0);
        predictor.before(state, false);
        expect(state.turning).toBe(0);
        // A snapshot without the ship's MovementState (nothing changed)
        // still carries the override.
        landed(predictor, undefined, -1, true);
        expect(predictor.predictingFromKeys).toBeFalse();
        // Repaired (or the jump ended): the keys drive it again.
        landed(predictor, movement(-1), -1, false);
        expect(predictor.predictingFromKeys).toBeTrue();
    });
    it('a request whose frame never comes does not shift the ones after it', () => {
        // The call was rejected, or applying its frame threw, or it was
        // asked for at the last system after this one was taken up.
        const predictor = new LocalTurnPredictor(STEP_MS);
        predictor.noteRequest(STEP_MS, 1);
        predictor.noteRequest(STEP_MS, 1);
        landed(predictor, movement(0), 0);
        // The frame was told 0 and turns by 0: it obeys. Compared with the
        // oldest request in the queue, told 1, it did not.
        predictor.track('ship', 0);
        expect(predictor.predictingFromKeys).toBeTrue();
        // And the orphans are gone, not counted as steps in flight.
        landed(predictor, movement(-1), -1);
        expect(predictor.predictingFromKeys).toBeTrue();
        predictor.track('ship', 0, STEP_MS / 2);
        const state = movement(-1);
        for (let i = 0; i < 2; i++) {
            predictor.before(state, true);
            predictor.after(state, physics(), frame, true);
        }
        expect(state.rotation.angle).toBeCloseTo(0, 9);
    });
    it('a frame with no request of its own leaves the queue alone', () => {
        // A system entry's frames.
        const predictor = new LocalTurnPredictor(STEP_MS);
        const request = predictor.noteRequest(STEP_MS, 1);
        predictor.noteSnapshot(undefined, 'ship', movement(0));
        expect(predictor.predictingFromKeys).toBeFalse();
        predictor.track('ship', 1);
        predictor.noteSnapshot(request, 'ship', movement(1));
        expect(predictor.predictingFromKeys).toBeTrue();
    });
    it('knows nothing before a snapshot, or for another ship', () => {
        const predictor = new LocalTurnPredictor(STEP_MS);
        predictor.track('ship', 1);
        expect(predictor.predictingFromKeys).toBeFalse();
        landed(predictor, movement(1), 1);
        predictor.track('other ship', 1);
        expect(predictor.predictingFromKeys).toBeFalse();
    });
});

describe('syncedStep', () => {
    const base = { turnRate: TURN_RATE, deltaS: STEP_MS / 1000, shown: 1 };
    it('is a frame\'s turn at the state\'s turning when nothing steers', () => {
        expect(syncedStep({ ...base, turning: -1, steered: false, now: 1 }))
            .toBeCloseTo(-TICK_TURN, 12);
        expect(syncedStep({ ...base, turning: 0, steered: false, now: 1.5 }))
            .toBe(0);
    });
    it('goes no further than the snapshot while steered toward a heading', () => {
        // A hair off the bearing: turning says "left", the turn is a hair.
        expect(syncedStep({ ...base, turning: -1, steered: true, now: 1 - 1e-4 }))
            .toBeCloseTo(-1e-4, 12);
        expect(syncedStep({ ...base, turning: 1, steered: true, now: 1 - 1e-4 }))
            .toBeCloseTo(-1e-4, 12);
        // Far off: a frame's turn at most, the blend does the rest.
        expect(syncedStep({ ...base, turning: 1, steered: true, now: 2 }))
            .toBeCloseTo(TICK_TURN, 12);
        expect(syncedStep({ ...base, turning: 0, steered: true, now: 0 }))
            .toBeCloseTo(-TICK_TURN, 12);
    });
});

describe('the local player\'s ship held facing a slowly drifting target (\'a\')', () => {
    /**
     * The display world's MovementSystem with the predictor: the ship
     * points at `target` (turnTo, no turn keys), which crawls across its
     * bow; a snapshot lands every frame a little stale (the lead), its
     * rotation the simulation's bearing. Returns the drawn rotations.
     */
    async function run(predict: boolean) {
        const world = new World('face target display');
        await world.addPlugin(TimePlugin);
        world.resources.set(FixedTimestepResource, { delta_ms: STEP_MS });
        await world.addPlugin(MovementExtrapolationPlugin);
        const limit = world.resources.get(MovementTimeLimitResource)!;
        const physics = {
            maxVelocity: 300, turnRate: TURN_RATE, acceleration: 100,
            movementType: MovementType.INERTIAL,
        } as const;
        // 3 degrees a second of bearing, 500 px off the bow.
        const targetAt = (ms: number) =>
            new Position(500, 500 * Math.tan(3 * ms / 1000 * Math.PI / 180));
        const target = new Entity('target').addComponent(MovementStateComponent,
            movement(0, { position: targetAt(0) }));
        world.entities.set('target', target);
        const steering = (ms: number) => movement(0, {
            turnTo: 'target', rotation: targetAt(ms).angle,
        });
        const ship = new Entity('ship')
            .addComponent(MovementStateComponent, steering(0))
            .addComponent(MovementPhysicsComponent, physics);
        world.entities.set('ship', ship);
        const predictor = new LocalTurnPredictor(STEP_MS);
        predictor.noteSnapshot(undefined, 'ship',
            ship.components.get(MovementStateComponent));
        const shown: number[] = [];
        const sim: number[] = [];
        for (let k = 1; k < 240; k++) {
            const ms = k * STEP_MS;
            // The pump's step and its snapshot, carrying the simulation's
            // bearing a tick ago; the display draws it a fraction of a ms
            // on, less than the way to the bearing, so the lead's
            // turnToAngle leaves turning at 1.
            const request = predictor.noteRequest(STEP_MS, undefined);
            const state = steering(ms - STEP_MS);
            ship.components.set(MovementStateComponent, state);
            sim.push(state.rotation.angle);
            predictor.noteSnapshot(request, 'ship', state);
            target.components.set(MovementStateComponent,
                movement(0, { position: targetAt(ms) }));
            limit.skipUuids = new Set(['ship']);
            limit.syncedLeadMs = 0.1 + 0.1 * (k % 3);
            limit.predictor = predict ? predictor : undefined;
            predictor.track('ship', undefined, 0);
            world.step();
            shown.push(ship.components.get(MovementStateComponent)!.rotation.angle);
        }
        return { shown, sim };
    }

    it('turns steadily with the bearing: no frame\'s turn past the snapshot, '
        + 'no shaking', async () => {
        const { shown, sim } = await run(true);
        let reversals = 0;
        for (let i = 2; i < shown.length; i++) {
            if ((shown[i] - shown[i - 1]) * (shown[i - 1] - shown[i - 2]) < 0) {
                reversals++;
            }
        }
        expect(reversals).toBe(0);
        for (let i = 0; i < shown.length; i++) {
            // Within a few ms of bearing change of the snapshot.
            expect(Math.abs(shown[i] - sim[i])).toBeLessThan(TICK_TURN / 20);
        }
    });

    it('draws what the plain extrapolation draws', async () => {
        const predicted = await run(true);
        const plain = await run(false);
        for (let i = 0; i < plain.shown.length; i++) {
            expect(predicted.shown[i]).toBeCloseTo(plain.shown[i], 6);
        }
    });
});

/**
 * ============================================================================
 * A TURN KEY HELD AND LET GO, AT 165 Hz, END TO END
 * ============================================================================
 *
 * The pieces the browser runs: the pump's step debt, a simulation that
 * applies the held keys on its next stepped tick, a one-frame round trip,
 * the presentation clock, and the display world's MovementSystem with (or
 * without) the local predictor. Returns the displayed rotation per frame
 * and the simulation's final rotation.
 */
async function runTurn(options: {
    predict: boolean,
    hz: number,
    pressFrame: number,
    releaseFrame: number,
    frames: number,
    roundTrip?: number,
    /** The simulation overrides the keys (a disabled ship). */
    ignoreKeys?: boolean,
    /** ...and every snapshot says so (simulationOverridesKeys). */
    signalOverride?: boolean,
}) {
    const frameMs = 1000 / options.hz;
    const world = new World('turn display');
    await world.addPlugin(TimePlugin);
    world.resources.set(FixedTimestepResource, { delta_ms: frameMs });
    await world.addPlugin(MovementExtrapolationPlugin);
    const limit = world.resources.get(MovementTimeLimitResource)!;
    const physics = {
        maxVelocity: 300, turnRate: TURN_RATE, acceleration: 100,
        movementType: MovementType.INERTIAL,
    } as const;
    let simRotation = 0;
    let simTurning = 0;
    const ship = new Entity('ship')
        .addComponent(MovementStateComponent, movement(0))
        .addComponent(MovementPhysicsComponent, physics);
    world.entities.set('ship', ship);
    const predictor = new LocalTurnPredictor(STEP_MS);
    // The system entry's own frame: the ship's full state, no request.
    predictor.noteSnapshot(undefined, 'ship',
        ship.components.get(MovementStateComponent), options.signalOverride);

    let debt = 0;
    let inFlight: { landsAt: number, rotation: number, turning: number,
        tickMs: number, pumpFrameMs: number, debtMs: number,
        changed: boolean, request: StepRequest } | undefined;
    let lastPumpMs: number | undefined;
    let displaySim: number | undefined;
    let previousFrameMs: number | undefined;
    let simMs = 0;
    const shown: number[] = [];
    for (let k = 0; k < options.frames; k++) {
        const now = k * frameMs;
        const held = k >= options.pressFrame && k < options.releaseFrame
            ? -1 : 0;
        let synced = false;
        if (inFlight && inFlight.landsAt <= k) {
            const landed = inFlight;
            inFlight = undefined;
            let state: MovementState | undefined;
            if (landed.changed) {
                state = movement(landed.turning,
                    { rotation: new Angle(landed.rotation) });
                ship.components.set(MovementStateComponent, state);
                synced = true;
            }
            predictor.noteSnapshot(landed.request, 'ship', state,
                options.signalOverride);
            const clock = advanceDisplayClock({
                previousSimTimeMs: displaySim,
                frameDeltaMs: previousFrameMs === undefined ? 0
                    : now - previousFrameMs,
                rate: 1,
                snapshot: {
                    simTimeMs: landed.tickMs,
                    maxLeadMs: snapshotMaxLeadMs({
                        debtMs: landed.debtMs, pumpFrameMs: landed.pumpFrameMs,
                        previousFrameMs: previousFrameMs ?? now, rate: 1,
                    }),
                },
            });
            displaySim = clock.simTimeMs;
            limit.syncedLeadMs = clock.syncedLeadMs;
        } else {
            const clock = advanceDisplayClock({
                previousSimTimeMs: displaySim,
                frameDeltaMs: previousFrameMs === undefined ? 0
                    : now - previousFrameMs,
                rate: 1,
            });
            displaySim = clock.simTimeMs;
            limit.syncedLeadMs = 0;
        }
        previousFrameMs = now;
        limit.skipUuids = new Set(synced ? ['ship'] : []);
        if (options.predict) {
            limit.predictor = predictor;
            predictor.track('ship', held, debt
                + (lastPumpMs === undefined ? 0 : now - lastPumpMs));
        }
        world.step();
        shown.push(ship.components.get(MovementStateComponent)!.rotation.angle);

        // The pump: the keys held now go with this step.
        if (!inFlight) {
            const next = advanceSimulationDebt({
                timeDebt: debt,
                elapsedMs: lastPumpMs === undefined ? 0 : now - lastPumpMs,
                paused: false, pendingSteps: 0,
            });
            lastPumpMs = now;
            debt = next.timeDebt;
            if (next.steps > 0) {
                const request = predictor.noteRequest(
                    next.steps * STEP_MS, held);
                const before = { rotation: simRotation, turning: simTurning };
                for (let s = 0; s < next.steps; s++) {
                    simTurning = options.ignoreKeys ? 0 : held;
                    simRotation += simTurning * TICK_TURN;
                    simMs += STEP_MS;
                }
                const changed = simTurning !== before.turning
                    || simRotation !== before.rotation;
                inFlight = {
                    landsAt: k + (options.roundTrip ?? 1),
                    rotation: simRotation, turning: simTurning, tickMs: simMs,
                    pumpFrameMs: now, debtMs: debt, changed, request,
                };
            }
        }
    }
    return { shown, simRotation };
}

describe('the local player\'s turn at a high refresh rate', () => {
    const press = 30;
    const release = 30 + 66; // ~400 ms of turning at 165 Hz
    const frames = release + 60;

    /** Rotation progress past the release frame's, in the turn's
     * direction (left = decreasing), per frame after the release. */
    function afterRelease(shown: number[]) {
        const at = shown[release - 1];
        return shown.slice(release).map(r => -(r - at));
    }

    it('without prediction: turns on after the release, then snaps back', async () => {
        const { shown, simRotation } = await runTurn({
            predict: false, hz: 165, pressFrame: press, releaseFrame: release,
            frames,
        });
        const past = afterRelease(shown);
        const peak = Math.max(...past);
        const settled = past.at(-1)!;
        // The bug: a frame or more of turning, then a backward snap.
        expect(peak).toBeGreaterThan(0.5 * TICK_TURN);
        expect(peak - settled).toBeGreaterThan(0.5 * TICK_TURN);
        expect(shown.at(-1)!).toBeCloseTo(simRotation, 9);
    });

    for (const hz of [120, 144, 165]) {
        it(`with prediction at ${hz} Hz: stops at once and settles without a snap`, async () => {
            const scale = hz / 165;
            const pressAt = Math.round(press * scale);
            const releaseAt = Math.round(release * scale);
            const { shown, simRotation } = await runTurn({
                predict: true, hz, pressFrame: pressAt, releaseFrame: releaseAt,
                frames: releaseAt + 60,
            });
            const at = shown[releaseAt - 1];
            const past = shown.slice(releaseAt).map(r => -(r - at));
            // The frame after the release does not turn on.
            expect(past[0]).toBeLessThan(0.05 * TICK_TURN);
            // Whatever is left between where the display stopped and
            // where the simulation did is closed smoothly: no frame moves
            // more than a fraction of a tick's turn.
            for (let i = 1; i < past.length; i++) {
                expect(Math.abs(past[i] - past[i - 1]))
                    .toBeLessThan(0.5 * TICK_TURN);
            }
            // ...and it ends exactly where the simulation stopped, which
            // is within half a tick's turn of where the display did.
            expect(Math.abs(new Angle(simRotation - at).angle))
                .toBeLessThan(0.5 * TICK_TURN + 1e-9);
            expect(shown.at(-1)!).toBeCloseTo(simRotation, 4);
            // The press shows on the very next frame.
            expect(shown[pressAt]).toBeLessThan(shown[pressAt - 1]);
            // While held, it turns every frame at (about) the turn rate,
            // snapshots landing or not: no stall, no jump.
            // (The first few frames close the press's own sub-tick
            // residue: the time accrued before it is stepped turning.)
            const frameTurn = TURN_RATE / hz;
            for (let i = pressAt + 12; i < releaseAt; i++) {
                const step = shown[i - 1] - shown[i];
                expect(step).toBeGreaterThan(0.5 * frameTurn);
                expect(step).toBeLessThan(1.5 * frameTurn);
            }
        });
    }

    it('with a slow round trip (3 frames), still no overshoot', async () => {
        const { shown, simRotation } = await runTurn({
            predict: true, hz: 165, pressFrame: press, releaseFrame: release,
            frames, roundTrip: 3,
        });
        const past = afterRelease(shown);
        expect(Math.max(...past)).toBeLessThan(0.05 * TICK_TURN + 1e-9);
        expect(shown.at(-1)!).toBeCloseTo(simRotation, 4);
    });

    it('a ship the simulation will not turn is not turned by the keys for long', async () => {
        const { shown } = await runTurn({
            predict: true, hz: 165, pressFrame: press, releaseFrame: release,
            frames, ignoreKeys: true,
        });
        // At most a round trip's worth of turn shows before the first
        // snapshot after the press says the keys are being ignored.
        expect(Math.max(...shown.map(Math.abs))).toBeLessThan(2 * TICK_TURN);
        expect(shown.at(-1)!).toBeCloseTo(0, 4);
    });

    it('a disabled ship (the snapshots say so) does not turn at all when a key is pressed', async () => {
        // Matthew, 2026-12-12: "I was able to slightly turn while disabled".
        for (const hz of [60, 120, 165]) {
            const scale = hz / 165;
            const pressAt = Math.round(press * scale);
            const releaseAt = Math.round(release * scale);
            for (const roundTrip of [1, 3]) {
                const { shown } = await runTurn({
                    predict: true, hz, pressFrame: pressAt,
                    releaseFrame: releaseAt, frames: releaseAt + 30,
                    roundTrip, ignoreKeys: true, signalOverride: true,
                });
                expect(shown.every(r => r === 0))
                    .withContext(`${hz} Hz, round trip ${roundTrip}`)
                    .toBeTrue();
            }
        }
        // The same keys on a healthy ship turn it on the very next frame.
        const { shown } = await runTurn({
            predict: true, hz: 165, pressFrame: press, releaseFrame: release,
            frames,
        });
        expect(shown[press]).toBeLessThan(shown[press - 1]);
    });
});

describe('simulationOverridesKeys', () => {
    it('is the simulation\'s own overrides: disabled, or in a jump', () => {
        expect(simulationOverridesKeys(undefined)).toBeFalse();
        const ship = () => new Entity('ship')
            .addComponent(MovementStateComponent, movement(0));
        expect(simulationOverridesKeys(ship())).toBeFalse();
        expect(simulationOverridesKeys(ship()
            .addComponent(DisabledComponent, { repairAt: 1e9 }))).toBeTrue();
        expect(simulationOverridesKeys(ship()
            .addComponent(JumpComponent,
                { stage: 'arriving', direction: 0, to: 'nova:129' }))).toBeTrue();
    });
});
