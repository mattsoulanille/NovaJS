import { Angle } from 'nova_ecs/datatypes/angle';
import type { Entity } from 'nova_ecs/entity';
import type {
    MovementPhysics, MovementPredictor, MovementState,
} from 'nova_ecs/plugins/movement_plugin';
import type { Time } from 'nova_ecs/plugins/time_plugin';
import type { ControlAction } from '../nova_plugin/core/index.js';
import { DisabledComponent } from '../nova_plugin/ship/index.js';
import { JumpComponent } from '../nova_plugin/travel/index.js';

/**
 * THE LOCAL PLAYER'S TURN, predicted from the keys rather than from the
 * last snapshot.
 *
 * The display world extrapolates every mover between simulation snapshots
 * (MovementExtrapolationPlugin) from the turn state the LAST snapshot
 * carried. For the player's own ship that state is a round trip old: a
 * key release reaches the worker, is applied on its next stepped tick,
 * and only the snapshot after that says `turning: 0`. Until it lands the
 * display goes on rotating the ship, and when it does land the ship jumps
 * to where the simulation stopped. Measured in headless Chrome at 120-165
 * Hz (turn-overshoot branch, 12 turns a run): after a release the ship
 * went on turning for 1.5-2 display frames on average (up to 4), then
 * snapped BACK — 1.3° on a Manticore (90°/s), 2.1° on a Sylvatha (150°/s),
 * 4.2° on a 300°/s Akarui; and where the display was BEHIND the simulation
 * (the presentation clock draws each snapshot at the time it represents, a
 * round trip and the step debt behind the simulation's latest tick) the
 * stop landed FORWARD instead, up to 3.7° (Manticore, 120 Hz) and 5° (2x).
 * A press took 2-3 frames to show, then jumped about a tick's turn.
 * Matthew: "I turn and then the ship turns one more frame after I stop
 * pressing turn" (Linux, 155 fps), a snap forward on a Manticore at 160 Hz
 * and back on a Sylvatha at 120 Hz.
 *
 * But the display KNOWS the keys: the same control events it sends the
 * simulation. So for the local player's own ship only:
 *
 *  1. Its `turning` is the held keys' turning from the moment the event is
 *     sent (the ControlRouter's view of what the CURRENT simulation has
 *     been told, so a key a menu swallowed counts as up), whenever the
 *     simulation is steering the ship by those keys ({@link
 *     LocalTurnPredictor.noteSnapshot}). Release stops the drawn rotation
 *     at once; press starts it at once.
 *  2. Its DRAWN rotation is continuous: each frame it advances by this
 *     frame's turn, and is pulled toward where the simulation WILL have
 *     the ship ({@link keyedRotation}) exponentially, time constant
 *     CORRECTION_TAU_MS, instead of jumping to it. That target is exact
 *     bookkeeping, not a guess: the last snapshot's rotation, plus every
 *     step asked for since at the turning the simulation was told before
 *     it (control events and step requests share one ordered channel to
 *     the worker), plus the time the pump has accrued but not yet asked
 *     for, at the turning held now (the next step will run with it). So
 *     the display is neither ahead of the simulation (the old overshoot:
 *     extrapolating a turn the keys had already ended) nor behind it (a
 *     forward snap: the presentation clock draws each snapshot at the
 *     time it represents, a round trip and the step debt behind the
 *     simulation, so a stop landed further on than the display had got).
 *     What is left is the tick: the simulation applies a key at its next
 *     tick boundary, which the target splits the difference on (half a
 *     tick of key delay, keyedRotation), so it moves by at most half a
 *     tick's turn when a key changes; that residue is what is smoothed. A large difference (a teleport, a respawn, a jump arrival:
 *     anything beyond SNAP_RADIANS, or a teleportCount bump) is taken at
 *     once. When the keys do not drive the ship, the target is the
 *     ordinary extrapolated snapshot.
 *
 * The simulation, its inputs and their timing are untouched: this only
 * changes what the display world draws, and every authoritative snapshot
 * still overwrites the display's MovementState. Other ships keep plain
 * extrapolation.
 */
export const CORRECTION_TAU_MS = 30;
/** Beyond this the authoritative rotation is taken at once (see above). */
export const SNAP_RADIANS = Math.PI / 4;

/**
 * The turning (-1, 0, 1) a set of held controls gives a ship the
 * simulation steers by its keys (ControlShipSystem), or undefined when the
 * held controls steer it some other way: `pointTo` (turn toward the
 * target) and `reverse` (an inertial hull turns retrograde) take the
 * heading over, so the keys alone do not say how it turns.
 */
export function heldTurning(held: ReadonlySet<ControlAction>):
    number | undefined {
    if (held.has('pointTo') || held.has('reverse')) {
        return undefined;
    }
    return (held.has('turnLeft') ? -1 : 0) + (held.has('turnRight') ? 1 : 0);
}

/**
 * Whether the simulation is taking its controls away from `ship` (as the
 * display world last synced it): on its next ticks it overwrites whatever
 * the held turn and thrust keys wrote, whichever keys are held. Mirrors the
 * simulation's own overrides, which run after ControlShipSystem:
 *
 *  - DisabledMovementSystem (encounters/disabled_plugin.ts): a ship with
 *    DisabledComponent gets turning 0, no thrust, no turnTo/turnBack;
 *  - JumpSequenceSystem (travel/jump_plugin.ts, overrideControls): a ship
 *    with JumpComponent is flown by the jump sequence. (Its one exception,
 *    a follower whose leader stopped jumping, deletes the component on
 *    that same tick, so no snapshot shows it.)
 *
 * Both components are simulation state the snapshots carry. Without this
 * the keys' agreement with the snapshot was the only test, and a disabled
 * ship with no key down agrees (turning 0, told 0): a key pressed then
 * turned the drawn ship until the next snapshot disagreed, and the
 * correction pulled it back (Matthew, 2026-12-12: "I was able to slightly
 * turn while disabled"). Steering that writes a turnTo or turnBack
 * (autopilot, point-to, reverse) needs nothing here: the snapshot's own
 * state says so.
 */
export function simulationOverridesKeys(ship: Entity | undefined): boolean {
    return ship !== undefined && (ship.components.has(DisabledComponent)
        || ship.components.has(JumpComponent));
}

/** `a - b` wrapped into [-π, π). */
function angleDifference(a: number, b: number): number {
    return new Angle(a - b).angle;
}

/**
 * One step of the drawn rotation (rule 2 above), pure so it can be pinned
 * without a world. `shown` is what the last frame drew, `step` this
 * frame's own turn, `authoritative` where the simulation's state (with
 * this frame's extrapolation) puts the ship. Returns the rotation to draw.
 */
export function blendRotation(options: {
    shown: number,
    step: number,
    authoritative: number,
    frameMs: number,
    snap?: boolean,
}): number {
    const raw = options.shown + options.step;
    const error = angleDifference(options.authoritative, raw);
    if (options.snap || Math.abs(error) > SNAP_RADIANS) {
        return new Angle(options.authoritative).angle;
    }
    const pull = 1 - Math.exp(-Math.max(0, options.frameMs) / CORRECTION_TAU_MS);
    return new Angle(raw + error * pull).angle;
}

/**
 * A synced frame's own turn (the `step` of {@link blendRotation}): where
 * the last frame drew the ship (`shown`) to where this frame's snapshot,
 * plus its lead, puts it (`now`). Pure.
 *
 * Turned by the keys (or not at all), it is the frame's time at the
 * state's turning. Steered toward a heading instead (turnTo: point-to,
 * autopilot, an analog stick; turnBack: reverse), the turn stops AT that
 * heading, so `turning` says only which way the controller last pushed:
 * the lead integration's turnToAngle sets it to ±1 whenever the bearing is
 * further than the lead's own few ms of turn, even 0.01 degrees off. Taken
 * as a whole frame's turn, that put the drawn ship a frame's turn (1.2
 * degrees on a Shuttle) past the snapshot every few frames, and the blend
 * pulled it back: holding 'a' on a target drifting slowly across the bow
 * shook the ship between two headings (Matthew 2026-12-12: "Holding 'a'
 * while moving really slowly relative to your target can sometimes make
 * the frame predictor vibrate between turn frames of the ship"; measured
 * headless, scripts/face_target_turn_browser.mjs: 37 reversals in 230
 * frames, up to 1.16 degrees, against a simulation heading that never
 * reversed). So a steered step goes toward `now`, by at most a frame's
 * turn.
 */
export function syncedStep(options: {
    turning: number,
    turnRate: number,
    deltaS: number,
    steered: boolean,
    shown: number,
    now: number,
}): number {
    const reach = options.turnRate * options.deltaS;
    if (!options.steered) {
        return options.turning * reach;
    }
    const toNow = angleDifference(options.now, options.shown);
    return Math.max(-reach, Math.min(reach, toNow));
}

/**
 * Where the simulation will have the ship once it has stepped everything
 * the display has shown, from what it has been told (rule 2 above). Pure.
 *
 * `rotation` is its rotation in the last applied snapshot; `inFlight` the
 * steps asked for since (simulation ms, and the held keys' turning the
 * simulation was told before each: it steps them with that turning);
 * `unsteppedMs` the simulation time the pump has accrued and not yet asked
 * for, which the NEXT step will run with whatever is held then — `live`.
 * Undefined when any of those turnings is unknown.
 *
 * `keyDelayMs` (half a tick) is taken off the unstepped time: the
 * simulation applies a key at its next tick boundary, which is half a tick
 * away on average. Without it a release always left the target up to one
 * whole tick's turn BEHIND where the display stopped (the time accrued
 * before the release goes by unturned) and a press up to one ahead; with
 * it the residue is at most half a tick either way, and averages none.
 * While a key is held the offset is constant, so the turn stays smooth.
 */
export function keyedRotation(options: {
    rotation: number,
    turnRate: number,
    inFlight: readonly { simMs: number, told: number | undefined }[],
    unsteppedMs: number,
    live: number | undefined,
    keyDelayMs?: number,
}): number | undefined {
    if (options.live === undefined) {
        return undefined;
    }
    let turnMs = options.live
        * (Math.max(0, options.unsteppedMs) - (options.keyDelayMs ?? 0));
    for (const request of options.inFlight) {
        if (request.told === undefined) {
            return undefined;
        }
        turnMs += request.told * request.simMs;
    }
    return new Angle(options.rotation + options.turnRate * turnMs / 1000).angle;
}

/** Steps the pump asked the simulation for: `simMs` of them, the keys'
 * turning having been `told` before. */
export interface StepRequest {
    readonly simMs: number;
    readonly told: number | undefined;
}

/**
 * The display's predictor for the local player's ship, installed on the
 * display world's MovementTimeLimitResource (`predictor`) by the frame
 * pump. See the comment at the top of this file.
 */
export class LocalTurnPredictor implements MovementPredictor {
    uuid: string | undefined;

    /** `tickMs`: the simulation's fixed step (keyedRotation's keyDelayMs
     * is half of it). */
    constructor(private readonly tickMs: number) { }

    /** The held keys' turning (heldTurning) as the simulation has been
     * told them, right now; and the simulation time the pump has accrued
     * but not yet stepped. */
    private live: number | undefined;
    private unsteppedMs = 0;
    /** Steps asked for whose snapshot has not been applied yet, oldest
     * first, with the turning the simulation was told before each. */
    private readonly inFlight: StepRequest[] = [];
    /**
     * Whether the simulation, as of its last snapshot, was steering the
     * ship by the keys it had been told: its turning was theirs, with no
     * turnTo (autopilot, analog stick, point-to) or turnBack, and the
     * simulation was not taking the controls away (a disabled ship, a jump
     * in progress: simulationOverridesKeys). A ship that fails this is
     * extrapolated as before. The override is asked separately because a
     * ship the simulation holds still agrees with the keys by coincidence
     * whenever no key is down.
     *
     * So does a simulation that applies the keys LATE: while it is catching
     * up to the room's clock (the moments after a system entry, a stall),
     * the bridge host stamps local inputs at the clock's next tick rather
     * than its own (never behind the room), and they take effect only when
     * the catch-up reaches it. Measured once in a stalled headless run: the
     * ship stopped on the release, then followed the simulation on for its
     * extra 5 ticks. Steady state (the local tick leads the room's) is
     * unaffected.
     */
    private obeying = false;
    /** The simulation's own state, from the last snapshot that carried
     * the ship's MovementState (untouched by the display). */
    private sim: { rotation: number, turning: number, steered: boolean }
        | undefined;
    private teleportCount: number | undefined;
    /** What the last frame drew. Undefined: start afresh from the state. */
    private shown: number | undefined;
    /** The display clock's own authoritative rotation (the snapshot's,
     * extrapolated), for a ship the keys do not drive. */
    private extrapolated: number | undefined;
    /** The state's rotation as `before` found it this step. */
    private preStep = 0;

    /**
     * Each display frame, before the display world steps: which entity is
     * the local player's ship, the turning its held keys give, and the
     * simulation ms the pump has accrued but not stepped.
     */
    track(uuid: string | undefined, live: number | undefined,
        unsteppedMs = 0) {
        this.switchTo(uuid);
        this.live = live;
        this.unsteppedMs = unsteppedMs;
    }

    /** The pump is asking for `simMs` of steps, the keys' turning
     * having been `told` (every control event already sent goes first).
     * Returns the request, for noteSnapshot when its frame is applied. */
    noteRequest(simMs: number, told: number | undefined): StepRequest {
        const request = { simMs, told };
        this.inFlight.push(request);
        return request;
    }

    /**
     * A simulation frame was applied: the one `request` asked for (a system
     * entry's own frames have none). Frames come in order, so any request
     * before it will never have one: the bridge call was rejected, applying
     * the frame threw, or the pump that asked was still at the last system.
     * (Those used to stay in the queue, and every later frame was compared
     * with the request before its own.) `uuid` is the local player's ship
     * after it; `synced` its MovementState as that frame left it, if the
     * frame carried one (a ship whose turn state and position did not
     * change carries none, and its last one still stands);
     * `keysOverridden` whether the simulation is taking the ship's
     * controls away ({@link simulationOverridesKeys}): then the keys drive
     * nothing, whatever they happen to agree with.
     */
    noteSnapshot(request: StepRequest | undefined, uuid: string | undefined,
        synced: MovementState | undefined, keysOverridden = false) {
        if (request) {
            this.inFlight.splice(0, this.inFlight.indexOf(request) + 1);
        }
        this.switchTo(uuid);
        if (synced) {
            this.sim = {
                rotation: synced.rotation.angle,
                turning: synced.turning,
                steered: Boolean(synced.turnTo) || synced.turnBack,
            };
        }
        this.obeying = !keysOverridden
            && request?.told !== undefined
            && this.sim !== undefined
            && !this.sim.steered
            && this.sim.turning === request.told;
    }

    /** Forget everything (a new live system, a new ship). */
    reset() {
        this.uuid = undefined;
        this.inFlight.length = 0;
        this.forgetShip();
    }

    /** Whether the keys drive the prediction right now. */
    get predictingFromKeys(): boolean {
        return this.obeying && this.live !== undefined;
    }

    before(state: MovementState, _synced: boolean) {
        this.preStep = state.rotation.angle;
        if (this.predictingFromKeys && !state.turnTo && !state.turnBack) {
            // Also what picks the banked sprite frames and the bank.
            state.turning = this.live!;
        } else if (this.sim) {
            // Not (or no longer) the keys': the simulation's own turning.
            // The display's state object can outlive a key prediction —
            // a ship whose state stops changing is not resent — and must
            // not go on turning by keys the simulation ignored.
            state.turning = this.sim.turning;
        }
    }

    after(state: MovementState, physics: MovementPhysics, frameTime: Time,
        synced: boolean) {
        const now = state.rotation.angle;
        const teleported = state.teleportCount !== this.teleportCount;
        this.teleportCount = state.teleportCount;
        if (this.shown === undefined || this.extrapolated === undefined) {
            this.shown = this.extrapolated = now;
            return;
        }
        let step: number;
        if (synced) {
            // A snapshot placed it (plus its lead). This frame's own turn,
            // which the skipped integration did not draw.
            this.extrapolated = now;
            step = syncedStep({
                turning: state.turning, turnRate: physics.turnRate,
                deltaS: frameTime.delta_s,
                steered: Boolean(state.turnTo) || state.turnBack,
                shown: this.shown, now,
            });
        } else {
            // Integrated from what the last frame drew.
            step = angleDifference(now, this.preStep);
            this.extrapolated = new Angle(this.extrapolated + step).angle;
        }
        const keyed = this.predictingFromKeys && this.sim ? keyedRotation({
            rotation: this.sim.rotation, turnRate: physics.turnRate,
            inFlight: this.inFlight, unsteppedMs: this.unsteppedMs,
            live: this.live, keyDelayMs: this.tickMs / 2,
        }) : undefined;
        // A ship the simulation holds still is exactly where its last
        // snapshot left it (it is not resent while that stays true).
        const held = this.sim && this.sim.turning === 0 && !this.sim.steered
            ? this.sim.rotation : undefined;
        this.shown = blendRotation({
            shown: this.shown, step,
            authoritative: keyed ?? held ?? this.extrapolated,
            frameMs: frameTime.delta_ms, snap: teleported,
        });
        if (this.shown !== now) {
            state.rotation = new Angle(this.shown);
        }
    }

    freeze() {
        // Prediction is off (paused, a resync hold): the next frame
        // starts again from wherever the state is.
        this.shown = undefined;
        this.extrapolated = undefined;
    }

    private forgetShip() {
        this.obeying = false;
        this.sim = undefined;
        this.teleportCount = undefined;
        this.shown = undefined;
        this.extrapolated = undefined;
    }

    /** Another ship (or none): what was known of the last one goes, the
     * steps in flight stay (they are the simulation's, whichever ship). */
    private switchTo(uuid: string | undefined) {
        if (uuid !== this.uuid) {
            this.forgetShip();
            this.uuid = uuid;
        }
    }
}

