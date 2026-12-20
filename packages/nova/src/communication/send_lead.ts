import { SIMULATION_STEP_MS } from "../nova_plugin/make_system.js";

/**
 * ============================================================================
 * THE SEND-AHEAD LEAD, per peer (#362)
 * ============================================================================
 *
 * How far ahead of the relay's clock a peer steps its simulation. It does
 * nothing for the peer's own ship: that takes its keys on the peer's next
 * tick whatever the lead, and the relay logs them there as long as they come
 * within the settle window (rollback_relay.ts SETTLE_WINDOW_MS). What it
 * decides is who pays for the connection. A player's record reaches another
 * peer at
 *
 *     the sender's round trip + the receiver's lead - the sender's lead
 *
 * past its tick there, and the receiver rolls back that far and steps it all
 * again. Over the two directions the leads cancel: together the two peers
 * pay for both round trips, whatever they run at. A lead of the whole round
 * trip (as it was before the settle window, when a late record was moved)
 * puts all of a slow connection's cost on its own player, for every input of
 * everyone else's; no lead puts it all on everyone else. The cost of a
 * rollback shows only when it is a long one, a hitch of several frames, so
 * the best is the split in which neither is long: HALF the round trip each.
 * Then both roll back by the mean of their round trips, which is also the
 * time a message really takes between them.
 *
 * (Measured with 40 extra ships in the system, near 20 ms and far 120 ms
 * with stalls, 40 s at 1x, scripts/rollback_depth_two_peers.mjs: step calls
 * over 50 ms, near / far: 2 / 51 at the whole round trip, 13 / 4 at none of
 * it, 4 / 4 at half.)
 *
 * The round trip is the median of the last WINDOW_MS, timed by an empty
 * `inputLogRequest` (simulation_bridge_host.ts probeRoundTrip). The median,
 * because a stall is no reason to change anything: whatever comes late in
 * one is logged where it was sent for, and running further ahead from then
 * on would only cost more. And it moves slowly, for the peer follows it by
 * running its clock a little fast or slow (room_clock.ts), its own ship's
 * included.
 *
 * In ms of real time: at 2x the same time is twice as many ticks.
 *
 * Peer-local pacing only: which ticks run when, never what they compute.
 */

/** What everyone runs ahead by, whatever the connection: four ticks. The
 * same for all, it changes no rollback; it keeps the records of a good
 * connection ahead of the relay's clock. */
export const MIN_LEAD_MS = 4 * SIMULATION_STEP_MS;
/**
 * The most: eighteen ticks (36 at 2x), for a round trip of 467 ms. The hard
 * limits are further out: a departing peer's removal waits for its last
 * record at most DEPARTURE_MAX_DEFER_TICKS (60, rollback_relay.ts) past the
 * relay's clock; see also MAX_UNCONFIRMED_TICKS (simulation_bridge_host.ts).
 */
export const MAX_LEAD_MS = 18 * SIMULATION_STEP_MS;
/** How long a measured round trip counts. */
export const WINDOW_MS = 20_000;
/** How fast the lead moves, in ms a second: the pacing follows it by
 * running 1% fast or slow. */
export const LEAD_SLEW_MS_PER_S = 10;

export class SendLead {
    private samples: { roundTripMs: number, at: number }[] = [];
    private target?: number;
    /** The round trip it goes by: the median (above). Undefined until one is
     * measured. */
    roundTripMs?: number;
    private current?: number;
    private currentAt = 0;

    /** `remembered`: the lead this peer last ran at, in an earlier system
     * on the same connection; what to start from. */
    constructor(private readonly remembered?: number) {
        this.reset();
    }

    private reset() {
        this.samples = [];
        this.target = undefined;
        this.roundTripMs = undefined;
        this.current = this.remembered === undefined
            || !Number.isFinite(this.remembered) ? undefined
            : clampLead(this.remembered);
    }

    /** A round trip was measured. */
    note(roundTripMs: number, now: number) {
        this.samples = this.samples.filter(({ at }) => now - at <= WINDOW_MS);
        this.samples.push({ roundTripMs, at: now });
        const sorted = this.samples.map(sample => sample.roundTripMs)
            .sort((a, b) => a - b);
        this.roundTripMs = sorted[(sorted.length - 1) >> 1]!;
        this.target = clampLead(MIN_LEAD_MS + this.roundTripMs / 2);
    }

    /**
     * A system entry is about to put the player in space. Round trips
     * measured until now crossed a page busy building the new system, so
     * only their least says anything about the connection; start from that
     * and from what was remembered.
     */
    settleEntry() {
        const least = this.samples.reduce<typeof this.samples[0] | undefined>(
            (best, sample) => best && best.roundTripMs <= sample.roundTripMs
                ? best : sample, undefined);
        this.reset();
        if (least) {
            this.note(least.roundTripMs, least.at);
        }
    }

    /** The lead to run at now, in ms of real time. */
    leadMs(now: number): number {
        const most = Math.max(0, now - this.currentAt) / 1000 * LEAD_SLEW_MS_PER_S;
        this.currentAt = now;
        if (this.target !== undefined) {
            this.current = this.current === undefined ? this.target
                : this.current + Math.max(-most,
                    Math.min(most, this.target - this.current));
        }
        return this.current ?? MIN_LEAD_MS;
    }
}

function clampLead(ms: number): number {
    return Math.min(MAX_LEAD_MS, Math.max(MIN_LEAD_MS, ms));
}
