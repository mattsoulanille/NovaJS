import { SIMULATION_STEP_MS } from "../nova_plugin/make_system.js";

/**
 * ============================================================================
 * THE SEND-AHEAD LEAD, per peer (#362)
 * ============================================================================
 *
 * A peer steps its simulation some way ahead of the relay's clock, so that
 * the input records it stamps for its next tick reach the relay before the
 * relay's clock passes that tick. One that arrives later is logged at the
 * relay's next tick instead, for everybody (rollback_relay.ts), and its
 * sender has to roll back and move it: every key then takes effect late,
 * and a turn goes on for that long after the key is up.
 *
 * How far ahead is enough? A peer does not read the relay's clock, only its
 * tickSyncs, each one downlink old; its estimate (room_clock.ts) trails the
 * clock by that downlink. The record then takes one uplink. So the lead has
 * to cover the whole ROUND TRIP, plus the ticks a step batch runs at once
 * (a record is stamped for the batch's first tick). It used to be four
 * ticks, 67 ms, for everyone: a round trip of 80 ms made every record late.
 *
 * So each peer measures its own round trip: the time from sending a record
 * to its echo (the relay echoes every record to its sender), and, so that
 * the first key after a quiet minute is covered too, the time an empty
 * `inputLogRequest` takes (simulation_bridge_host.ts probeRoundTrip). The
 * lead is the second longest of the last WINDOW_MS, plus a margin, between
 * the old four ticks and MAX_LEAD_MS. The second longest, because one
 * message that sat in a stall says nothing about the next; but a record
 * that did come back retimed counts as two, so the lead rises at once.
 * It comes down only slowly, as the long ones age out.
 *
 * A round trip is measured in ms and so is the lead: at 2x the same time is
 * twice as many ticks.
 *
 * Peer-local pacing only: which ticks run when, never what they compute.
 */

/** The least lead: the four ticks every peer used to run ahead. */
export const MIN_LEAD_MS = 4 * SIMULATION_STEP_MS;
/**
 * The most: eighteen ticks (36 at 2x), which covers round trips to about
 * 265 ms. What bounds it is the cost to this peer: another player's record
 * reaches it stamped near the relay's clock, so every tick of lead is a
 * tick more to roll back and step again for each of their inputs, and that
 * much longer that their ships are drawn on a guess. A peer further off
 * than this has its records retimed by the excess only.
 *
 * The hard limits are further out. A departing peer's removal waits for its
 * last record at most DEPARTURE_MAX_DEFER_TICKS (60, rollback_relay.ts)
 * past the relay's clock, which is 24 more than 36. step() holds
 * MAX_UNCONFIRMED_TICKS (200, simulation_bridge_host.ts) past the last
 * tickSync, and at 2x the lead, a tickSync interval and a 265 ms round trip
 * come to about 100; the snapshot ring holds 240.
 */
export const MAX_LEAD_MS = 18 * SIMULATION_STEP_MS;
/**
 * Added to the measured round trip: the estimate of the relay's clock comes
 * from whole ticks, and the pacing holds the local tick to within a
 * fraction of one.
 */
export const LEAD_MARGIN_MS = SIMULATION_STEP_MS;
/** How long a measured round trip counts. */
export const WINDOW_MS = 20_000;
/** How fast the lead comes down, in ms a second: 0.6 ticks a second, which
 * the pacing follows by running 1% slow. */
export const LEAD_FALL_MS_PER_S = 10;

interface Sample {
    /** The lead this round trip would have needed, margin aside. */
    neededMs: number;
    at: number;
    /** How many later ones were as long: at two it can never be one of the
     * two longest again, and is dropped. (An analog stick sends a record
     * every tick.) */
    outlasted: number;
}

export class SendLead {
    private samples: Sample[] = [];
    /** The shortest since the start. */
    private least?: Sample;
    private current?: number;
    private currentAt = 0;

    /** `remembered`: the lead this peer last needed, in an earlier system
     * on the same connection; what to start from. */
    constructor(private readonly remembered?: number) {
        this.reset();
    }

    private reset() {
        this.samples = [];
        this.least = undefined;
        this.current = this.remembered === undefined
            || !Number.isFinite(this.remembered) ? undefined
            : clampLead(this.remembered);
    }

    /**
     * A round trip was measured. `batchMs` is the simulation time of the
     * step batch a record was stamped in (or that records are being
     * stamped in); `retimed`, whether the relay logged the record later
     * than its stamp.
     */
    note({ roundTripMs, batchMs, retimed = false, now }: {
        roundTripMs: number, batchMs: number, retimed?: boolean, now: number,
    }) {
        const neededMs = roundTripMs + batchMs;
        this.add({ neededMs, at: now, outlasted: 0 });
        // (Not one that no lead would have covered: a stall, which is as
        // likely to have retimed it, is not worth running at the cap for.)
        if (retimed && neededMs + LEAD_MARGIN_MS <= MAX_LEAD_MS) {
            this.add({ neededMs, at: now, outlasted: 0 });
        }
    }

    private add(sample: Sample) {
        this.samples = this.samples.filter(old =>
            sample.at - old.at <= WINDOW_MS
            && (old.neededMs > sample.neededMs || ++old.outlasted < 2));
        this.samples.push(sample);
        if (!this.least || sample.neededMs < this.least.neededMs) {
            this.least = sample;
        }
    }

    /**
     * A system entry is about to put the player in space. Round trips
     * measured until now crossed a page busy building the new system, so
     * only their least says anything about the connection; start from that
     * and from what was remembered.
     */
    settleEntry() {
        const { least } = this;
        this.reset();
        if (least) {
            this.add(least);
        }
    }

    /** The lead to run at now, in ms of real time. */
    leadMs(now: number): number {
        const longest = this.samples
            .filter(({ at }) => now - at <= WINDOW_MS)
            .map(({ neededMs }) => neededMs)
            .sort((a, b) => b - a);
        const needed = longest[1] ?? longest[0];
        const elapsedS = Math.max(0, now - this.currentAt) / 1000;
        this.currentAt = now;
        if (needed !== undefined) {
            const target = clampLead(needed + LEAD_MARGIN_MS);
            this.current = this.current === undefined ? target
                : Math.max(target, this.current - elapsedS * LEAD_FALL_MS_PER_S);
        }
        // (With nothing measured lately there is no reason to move it.)
        return this.current ?? MIN_LEAD_MS;
    }
}

function clampLead(ms: number): number {
    return Math.min(MAX_LEAD_MS, Math.max(MIN_LEAD_MS, ms));
}
