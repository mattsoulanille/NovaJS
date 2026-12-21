import { SIMULATION_STEP_MS } from "../nova_plugin/make_system.js";
import { RoomSpeed, RoomSpeedState } from "./rollback_protocol.js";
import { SendLead } from "./send_lead.js";
import { SimulationPacing } from "./simulation_frame.js";

/** Clock slew per tick of drift: 1% rate change per tick. */
const PACING_GAIN = 0.01;
/**
 * The pacing rate stays within ±5% of the room's base speed (1x or 2x):
 * drift is corrected by running time imperceptibly fast or slow, never by
 * visibly skipping or doubling ticks. (Gross divergence is snapped
 * instead; see the pump.)
 */
const PACING_MAX_SLEW = 0.05;

/**
 * How long a sync keeps counting toward the clock estimate (with at most
 * SYNC_SAMPLES of them): the estimate is the LEAST DELAYED recent sync
 * extrapolated to now. A tickSync that sat in a busy event loop (the
 * main thread forwarding room traffic to the worker mid-asset-load, a
 * long frame) — or a catch-up reply, a big message that arrives late
 * by its own transfer and decode — used to pull the estimate down until
 * the next one snapped it back up: 10-25 ticks of sudden drift right
 * after a system entry, which the slew took seconds over while every
 * input landed that many ticks late.
 */
const SYNC_WINDOW_MS = 4000;
// Sixteen: the relay syncs four times a second (rollback_relay.ts
// TICK_SYNC_INTERVAL_MS), and the window should still span its 4 s.
const SYNC_SAMPLES = 16;
/**
 * After a silence of this long (four syncs), what the estimate stood at
 * counts as one more sync of this moment. A worker that was busy for seconds,
 * or a link that stalled, then gets all the syncs that queued up at once,
 * each as late as it waited; with those from before too old to count, the
 * estimate fell by up to a sync interval just as the player's first keys
 * were stamped by it.
 */
const SYNC_SILENCE_MS = 1000;
/** Syncs closer together than this were queued somewhere. */
const SYNC_QUEUED_MS = 100;
/**
 * A sync this many ticks (scaled by speed) BELOW the estimate is not a
 * late message but a different clock (a server that stood still for longer
 * than it catches up): it replaces the history at once. Unless it was
 * queued, or is the first after a silence, which may just be late by it. One
 * below the sync before it is always a different clock.
 */
const SYNC_RESET_TICKS = 60;

/** A server tick and the local time it arrived. */
interface ClockSample {
    tick: number;
    at: number;
}

/**
 * The room's clock as this peer sees it: the server's canonical tick
 * from its periodic tickSyncs (or a catch-up / roomSpeed reply), when
 * they arrived, and the room's speed schedule (1x or 2x, switching at an
 * announced tick boundary `atTick`) — extrapolated piecewise-linearly
 * from the least delayed recent sync — plus the smoothed drift the
 * pacing slew is derived from.
 */
export class RoomClock {
    /** `lead`: how far ahead of the server's clock this peer aims to run
     * (send_lead.ts). */
    constructor(readonly lead = new SendLead()) { }

    /** Recent syncs, oldest first (see SYNC_WINDOW_MS). */
    private samples: ClockSample[] = [];
    /** The newest sync, as it came. */
    private lastSync?: ClockSample;
    /** Lightly smoothed pacing drift; tickSync arrival jitter shifts
     * the raw estimate by a tick or two frame to frame. */
    private smoothedDrift?: number;
    /** Speed before `speedAtTick`. */
    private prevSpeed: RoomSpeed = 1;
    /** Speed from `speedAtTick` onward. */
    private nextSpeed: RoomSpeed = 1;
    /** Tick boundary at which `nextSpeed` takes (or took) effect. */
    private speedAtTick = 0;
    /** Last roomSpeed state announced by the server, if any. */
    private lastSpeedState?: RoomSpeedState;

    /** Records the server's canonical tick as of `now`. */
    sync(tick: number, now = performance.now()) {
        const estimate = this.estimatedServerTick(now);
        if (estimate !== undefined && this.lastSync) {
            const sinceLast = now - this.lastSync.at;
            const silence = sinceLast > SYNC_SILENCE_MS;
            if (tick < this.lastSync.tick
                || (!silence && sinceLast >= SYNC_QUEUED_MS
                    && tick < estimate - SYNC_RESET_TICKS * this.nextSpeed)) {
                this.samples = [];
            } else if (silence) {
                this.samples = [{ tick: estimate, at: now }];
            }
        }
        this.lastSync = { tick, at: now };
        // (One that says no more than the new one is of no more use, and a
        // queue of them must not push out one that is.)
        this.samples = this.samples
            .filter(sample => now - sample.at <= SYNC_WINDOW_MS
                && this.extrapolate(sample, now - sample.at) > tick)
            .slice(-(SYNC_SAMPLES - 1));
        this.samples.push({ tick, at: now });
    }

    /**
     * Forgets every sync: a join or resync starts a new timeline, whose
     * clock the reply's tick (sync / setSpeed right after) anchors.
     */
    reset() {
        this.samples = [];
        this.lastSync = undefined;
        this.smoothedDrift = undefined;
    }

    /**
     * A catch-up reply from the room log this peer was already on (a
     * resync, whose relay clock went on all along): the syncs from before
     * it still count, and the reply is one more. A catch-up reply is a big
     * message, often the most delayed of them, and anchoring the estimate on
     * it alone (reset) put the clock that far behind just as the rebuilt
     * world stamped its first records: moved by the relay for a healthy
     * player (#472, fuzz seed 6053). Only while the speed schedule is the
     * one this clock knows (the extrapolation knows one boundary), and only
     * within SYNC_WINDOW_MS of the last sync: after a longer silence (a
     * disconnect) the old syncs count for nothing, and the silence rule
     * would turn their extrapolation into a sample of now, up to
     * SYNC_RESET_TICKS ahead of a relay clock that lost time meanwhile (a
     * stall past MAX_CLOCK_CATCHUP_TICKS) for as long as it counted (#477).
     * Returns false, changing nothing, otherwise: the caller resets.
     */
    continueWith(tick: number, state?: RoomSpeedState,
        now = performance.now()): boolean {
        const known = this.lastSpeedState;
        const same = state === undefined ? known === undefined
            : known !== undefined && known.speed === state.speed
            && known.atTick === state.atTick;
        if (!same || this.lastSync === undefined
            || now - this.lastSync.at > SYNC_WINDOW_MS) {
            return false;
        }
        if (state) {
            this.lastSpeedState = { ...state };
        }
        this.sync(tick, now);
        this.smoothedDrift = undefined;
        return true;
    }

    /**
     * Records a server speed announcement (`roomSpeed` or `catchUp`),
     * optionally refreshing the clock anchor at the same instant so
     * piecewise extrapolation across `state.atTick` is exact. The sync
     * history restarts from that anchor (or the newest sync): the
     * extrapolation knows a single speed boundary, and a sync from
     * before an earlier one would extrapolate wrongly.
     */
    setSpeed(state: RoomSpeedState, syncTick?: number, now = performance.now()) {
        if (syncTick !== undefined) {
            this.lastSync = { tick: syncTick, at: now };
            this.samples = [this.lastSync];
        } else {
            this.samples = this.samples.slice(-1);
        }
        const anchorTick = this.samples[0]?.tick ?? 0;
        // A future transition (`atTick > anchorTick`) only exists when
        // flipping between 1x and 2x, so before `atTick` the room runs at
        // the other speed. Once `anchorTick >= atTick`, `state.speed` is
        // already active everywhere from the anchor onward.
        this.prevSpeed = state.atTick > anchorTick
            ? (state.speed === 2 ? 1 : 2)
            : state.speed;
        this.nextSpeed = state.speed;
        this.speedAtTick = state.atTick;
        this.lastSpeedState = { ...state };
    }

    /**
     * A `roomSpeed` notice: the relay's speed schedule and vote tally, sent
     * at its clock's `tick`. One that leaves the schedule as this clock knows
     * it (a tally that changed, #477) is one more sync, and the history
     * stays. A switch keeps the syncs that extrapolate the same across the
     * new boundary as they did before it (those since the last boundary this
     * clock knew, when the room ran at the new boundary's "before" speed
     * from them on), so a late notice does not leave the estimate on itself
     * alone.
     */
    noteSpeed(state: RoomSpeedState, tick: number, now = performance.now()) {
        const known = this.lastSpeedState;
        if (known !== undefined && known.speed === state.speed
            && known.atTick === state.atTick && this.lastSync !== undefined) {
            this.lastSpeedState = { ...state };
            this.sync(tick, now);
            return;
        }
        if (known === undefined || this.samples.length === 0) {
            this.setSpeed(state, tick, now);
            return;
        }
        // What the room ran at just before the new boundary, as known.
        const before = this.speedAt(state.atTick - 1);
        const kept = this.samples.filter(sample => sample.tick >= state.atTick
            || this.speedAt(sample.tick) === before);
        // (A boundary still to come is a switch from the other speed; one
        // that says otherwise is not the schedule these syncs ran on.)
        const pending = state.atTick > tick;
        if (pending && before === state.speed) {
            this.setSpeed(state, tick, now);
            return;
        }
        this.prevSpeed = before;
        this.nextSpeed = state.speed;
        this.speedAtTick = state.atTick;
        this.lastSpeedState = { ...state };
        this.samples = kept;
        this.sync(tick, now);
        this.smoothedDrift = undefined;
    }

    /** The room's clock multiplier (1 or 2) at a given tick. */
    speedAt(tick: number): RoomSpeed {
        return tick >= this.speedAtTick ? this.nextSpeed : this.prevSpeed;
    }

    /** The last speed state announced by the relay, if any. */
    get speedState(): RoomSpeedState | undefined {
        return this.lastSpeedState;
    }

    /** Forgets the smoothed drift (after the local tick jumps). */
    resetDrift() {
        this.smoothedDrift = undefined;
    }

    /** The room's clock now: each recent sync extrapolated piecewise-
     * linearly across any scheduled speed boundary `speedAtTick`, and
     * the furthest of them taken — the least delayed one (messages
     * arrive late, never early). `aheadMs`: not now, but that much
     * later. */
    estimatedServerTick(now = performance.now(), aheadMs = 0):
        number | undefined {
        let estimate: number | undefined;
        for (const sample of this.samples) {
            const extrapolated = this.extrapolate(sample,
                Math.max(0, now - sample.at) + aheadMs);
            if (estimate === undefined || extrapolated > estimate) {
                estimate = extrapolated;
            }
        }
        return estimate;
    }

    private extrapolate({ tick: syncTick }: ClockSample, elapsed: number): number {
        if (syncTick < this.speedAtTick && this.prevSpeed !== this.nextSpeed) {
            const ticksBefore = this.speedAtTick - syncTick;
            const msBefore = ticksBefore * (SIMULATION_STEP_MS / this.prevSpeed);
            if (elapsed <= msBefore) {
                return syncTick + (elapsed / SIMULATION_STEP_MS) * this.prevSpeed;
            }
            return this.speedAtTick
                + ((elapsed - msBefore) / SIMULATION_STEP_MS) * this.nextSpeed;
        }
        return syncTick + (elapsed / SIMULATION_STEP_MS) * this.nextSpeed;
    }

    /**
     * How far `localTick` trails the pacing target right now: the raw
     * drift {@link pacing} slews against, without its smoothing (and
     * without touching it). Negative when the peer runs ahead. Undefined
     * until the first sync.
     *
     * The target is where the server's clock will be in the send-ahead
     * lead's time (send_lead.ts): a lead in ms, so twice the ticks at 2x,
     * and the right number of each across a speed change.
     */
    behindTicks(localTick: number, now = performance.now()): number | undefined {
        const target = this.estimatedServerTick(now, this.lead.leadMs(now));
        return target === undefined ? undefined : target - localTick;
    }

    /**
     * How this peer's clock should slew to track the room's: the room's
     * base speed at `localTick` (1x before `atTick`, 2x from `atTick`
     * onward, or vice versa) multiplied by a small slew factor proportional
     * to {@link behindTicks}.
     */
    pacing(localTick: number, now = performance.now()): SimulationPacing | undefined {
        const behindTicks = this.behindTicks(localTick, now);
        if (behindTicks === undefined) {
            return undefined;
        }
        const speed = this.speedAt(localTick);
        this.smoothedDrift = this.smoothedDrift === undefined ? behindTicks
            : this.smoothedDrift * 0.9 + behindTicks * 0.1;
        const slew = 1 + Math.max(-PACING_MAX_SLEW, Math.min(
            PACING_MAX_SLEW, this.smoothedDrift * PACING_GAIN));
        return { rate: speed * slew, behindTicks, speed };
    }
}
