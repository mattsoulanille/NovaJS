import { Communicator } from "nova_ecs/plugins/multiplayer_plugin";
import { Subscription } from "rxjs";
import { v4 } from "uuid";
import { warnThrottled } from "../common/log_throttle.js";
import { SIMULATION_STEP_MS } from "../nova_plugin/make_system.js";
import { ArchiveBaseline, canonicalDesyncHash, DataDeclaration, DesyncDump, DIRECT_SIGNAL_MAX_LENGTH, DirectSignal, InputRecord, PROTOCOL_VERSION, RoomSpeed, RoomSpeedState, STATE_HASH_INTERVAL, unwrapRollbackMessage, wrapRollbackMessage } from "./rollback_protocol.js";
import {
    DATA_FINGERPRINT_VERSION, describeDataManifestDiff, diffDataManifests,
} from "novaparse/data_manifest";
import { liveWireFingerprint } from "./wire_schemas.js";
import {
    exceedsInputByteLimit, RELAY_INPUTS_BURST, RELAY_INPUTS_MAX_BYTES,
    RELAY_INPUTS_MAX_INPUTS, RELAY_INPUTS_REFILL_PER_S, RelayInputAllowance,
} from "./relay_input_limits.js";
import type { InputRefusal, SimulationInput } from "./simulation_input.js";
import type { RoomRules } from "../nova_plugin/core/index.js";

export {
    RELAY_INPUTS_BURST, RELAY_INPUTS_MAX_BYTES, RELAY_INPUTS_MAX_INPUTS,
    RELAY_INPUTS_REFILL_PER_S, RelayInputAllowance,
};

/** Everything the relay knows about a convicted desync, for the
 * incident recorder. */
export interface DesyncInfo {
    tick: number;
    hashes: [string, string][];
    canonical: string;
    /** Peers whose mismatch streak crossed the threshold this tick. */
    convicted: string[];
    /** True when the timely majority outvoted the archive's hash. */
    archiveOutvoted: boolean;
    /** The relay's settled tick at the conviction: the incident's log holds
     * every input through it. Later ticks may yet have gained records, so a
     * replay of the log says nothing certain about them. */
    settledTick: number;
    /** Each reporter's protocol version from its join request; 0 for
     * peers that never sent one (a build predating versioning — the
     * stale-cached-bundle signature). */
    peerProtocols: Record<string, number>;
    /** The system-order hash (system_order.ts) the room's first joiner
     * declared: what every later joiner was compared against. Absent
     * when no member has declared one since the room last emptied. */
    roomSystemOrder?: string;
    /** Each reporter's declared system-order hash; a reporter that
     * declared none is absent. A value differing from roomSystemOrder
     * means the peers did not run the same system order (#155). */
    peerSystemOrders: Record<string, string>;
}

/**
 * The server's role in rollback multiplayer: not a simulation
 * authority, but the room's input relay, tick clock, and input
 * archive.
 *
 * - Relay: forwards each peer's tick-stamped input records to the
 *   other peers, stamping the sender's identity and clamping the tick
 *   so nobody can inject inputs into the settled past.
 * - Clock: advances the canonical tick at the fixed simulation rate
 *   and broadcasts it periodically so peers can pace themselves.
 * - Archive: retains the input log and serves it to late joiners.
 *
 * TWO TICKS. `tick` is the CLOCK: the room's now, which the peers pace
 * themselves by. `settledTick` trails it by SETTLE_WINDOW_MS and says what
 * is FINAL: no record is ever logged at or before it, so whoever has heard
 * everything the relay sent before saying so holds every input through it.
 * Anything that must not change again (what the archive simulates, a
 * baseline, a published checkpoint hash, a trimmed log) goes by the settled
 * tick; anything that is about the present goes by the clock.
 */

/**
 * THE SETTLE WINDOW (#362): how long after a tick the relay still logs
 * records for it. A record is logged at the tick its sender applied it on,
 * unless that tick has settled, so a connection whose messages come up to
 * this late never moves its own player's inputs: the OTHER peers roll back
 * to the late record instead (the maintainer's ruling, 2026-12-19: a
 * player's own ship must feel the same whatever the network does, at the
 * cost of what everyone else sees of a player with a bad connection).
 *
 * A whole second, because what makes records late is less the steady delay
 * (the send-ahead lead, send_lead.ts, covers much of that) than a link that
 * stalls: a busy wireless network or a lost packet's retransmission holds
 * everything for 200 to 800 ms. What it costs:
 *
 *  - the other peers step again what a stalled player's late records
 *    change, up to this much of it, once per stall;
 *  - everything that waits for final inputs waits this much longer: the
 *    archive and its baselines (a joiner replays a second more of the log)
 *    and the checkpoint hashes;
 *  - a peer must be able to roll back that much further: see
 *    MAX_UNCONFIRMED_TICKS (simulation_bridge_host.ts) for the arithmetic.
 *
 * In ms of real time: 60 ticks at 1x, 120 at 2x.
 */
export const SETTLE_WINDOW_MS = 1000;
/**
 * A STALL OF THE SERVER'S OWN must not use the window up. When the event loop
 * has stood still (a collection, another room's archive), the clock catches
 * up at once, but what came in meanwhile is still waiting to be read, and is
 * judged by the settled tick of the moment it is. So the settled tick goes by
 * the clock of this many firings of the clock's timer ago, plus
 * SETTLE_BURST_MS: after a stall it stays where it was until the loop has
 * gone round that often, 50 ms of reading. (Several, not one: a compressed
 * message is inflated on another thread, and the next one of its socket only
 * after it.) While the loop keeps up, the sum is past the clock, and the
 * settled tick is exactly a window behind it.
 */
const SETTLE_READ_FIRINGS = 3;
/** What the settled tick may advance by before the loop has gone round: the
 * most a stall costs a record of its window. */
const SETTLE_BURST_MS = 100;
/**
 * How long (in 1x ticks; scaled by `activeSpeed` so wall time stays ~10s at
 * 2x, R1 #371) an incomplete set of state-hash reports waits for stragglers
 * before being compared as-is and dropped.
 */
const STATE_HASH_SWEEP_TICKS = 600;

/**
 * Maximum ticks `stepClock` may advance in a single catch-up burst (10s at
 * 1x, 5s at 2x). Capped in ticks rather than raw wall ms so a server stall
 * at 2x cannot trigger a 1200-tick catch-up burst (#371).
 */
const MAX_CLOCK_CATCHUP_TICKS = 600;

/**
 * How often the relay broadcasts its clock (`tickSync`). Besides pacing,
 * each one CONFIRMS every record up to its settled tick to the peers that
 * receive it (records are logged after the settled tick and forwarded on
 * the same ordered channel): a peer publishes a checkpoint hash only once
 * it is confirmed, and holds its stepping a rollback window past the
 * confirmation (simulation_bridge_host.ts confirmedThrough). Four a
 * second keeps the confirmation within ~15 ticks (1x) / ~30 (2x) of the
 * relay's settled tick; a tickSync is a few bytes.
 */
const TICK_SYNC_INTERVAL_MS = 250;

/**
 * Per-peer speedVote token bucket (#371): allows a short burst of 3 toggles
 * (instant for normal human Caps Lock taps or landing right after a toggle)
 * and coalesces any rapid flood to at most 4 updates/second (last one wins).
 */
const SPEED_VOTE_BURST = 3;

/**
 * Per-peer token bucket for `directSignal` (#420): setting up a connection
 * to one player takes an offer or an answer and a dozen or so addresses, all
 * at once, so the burst covers a full room's worth, and the refill is far
 * more than a player who is not flooding ever needs.
 */
const DIRECT_SIGNAL_BURST = 200;
const DIRECT_SIGNAL_REFILL_PER_S = 20;

/**
 * Each player's allowance of `directSignal`s. It belongs to the player's
 * socket, not to its stay in a room: the server makes one for all its rooms
 * and forgets a player when its socket closes (server_plugin.ts), so leaving
 * a room and entering it again, or another, refills nothing.
 */
export class DirectSignalAllowance {
    private readonly buckets = new Map<string, { tokens: number, at: number }>();

    /** Charges one message to `peer`; false when it has none left. */
    take(peer: string, now: number): boolean {
        const bucket = this.buckets.get(peer)
            ?? { tokens: DIRECT_SIGNAL_BURST, at: now };
        bucket.tokens = Math.min(DIRECT_SIGNAL_BURST, bucket.tokens
            + Math.max(0, now - bucket.at) / 1000 * DIRECT_SIGNAL_REFILL_PER_S);
        bucket.at = now;
        this.buckets.set(peer, bucket);
        if (bucket.tokens < 1) {
            return false;
        }
        bucket.tokens--;
        return true;
    }

    /** The player's socket closed. */
    forget(peer: string) {
        this.buckets.delete(peer);
    }
}

const utf8 = new TextEncoder();
const DEFAULT_SPEED_VOTE_REFILL_MS = 250;

/**
 * A peer is convicted of desync only after this many *consecutive*
 * mismatched checkpoints. A rollback correction that lands deeper
 * than the settle margin makes every peer's already-sent report
 * describe the abandoned timeline — a false positive that corrects
 * itself by the next checkpoint. Real divergence persists.
 */
const DEFAULT_DESYNC_THRESHOLD = 3;

/**
 * A checkpoint report arriving more than this many 1x ticks (scaled by
 * `activeSpeed` so wall time stays ~4s at 2x, R1 #371) after its
 * checkpoint settled, the first moment anyone may report it, comes from a
 * client running well behind the room's clock (a throttled tab, an
 * overloaded machine). Such reports are still compared — a stale client
 * can be convicted — but they get no vote in what the canonical state is.
 */
const TIMELY_REPORT_TICKS = 240;

/**
 * #374 (ruling of 2026-11-23): when a checkpoint has exactly two
 * voices, ONE client and the server's archive, a disagreement never
 * convicts the client. One client's word against the archive's is a tie,
 * and the tie-break used to go to the server, so the archive convicted
 * the client. In the nova:282 incident the convicted client matched a
 * clean replay of the log; the archive was the one that had diverged
 * from its own log. A wrong conviction forces a resync, which costs the
 * player a hiccup and cures nothing when the archive is at fault.
 * Cheating is not a concern, so the client is trusted: its hash is the
 * canonical one. That marks the archive as outvoted (the loud "Archive
 * diverged" path, which records an incident), and nobody resyncs.
 *
 * `hashes` is every report of the checkpoint plus the archive's. A lone
 * client counts whether or not its report was timely: a throttled solo
 * tab is no likelier to be the diverged party. With any further report
 * (two clients and the archive, or more) this returns undefined and the
 * majority vote stands as before, stale reporters still having no vote
 * (TIMELY_REPORT_TICKS).
 */
export function loneClientCanonical(hashes: readonly [string, string][],
    archive: string | undefined): string | undefined {
    if (archive === undefined || hashes.length !== 2) {
        return undefined;
    }
    const clients = hashes.filter(([peerId]) => peerId !== archive);
    if (clients.length !== 1) {
        return undefined;
    }
    return clients[0]![1];
}

/**
 * A fresh room seed (#140, nova_plugin/spawn/spawn_bits.ts): 32 random
 * bits from the platform's CSPRNG. Server-side only — the relay mints it
 * when it opens a room and hands it to every world of the room through
 * the room's input log; no simulation ever calls this.
 */
export function mintRoomSeed(): number {
    return globalThis.crypto.getRandomValues(new Uint32Array(1))[0]!;
}

/**
 * How far past the relay's clock a departed peer's removal may be put off
 * to come after its last records. A peer stamps its records ahead of the
 * relay's clock (send_lead.ts: by at most MAX_LEAD_MS, 36 ticks at 2x), so
 * a client that leaves on the heels of its own last input (a wormhole: the
 * entry is the `land` press, and the client follows its own transit to
 * the next system at once) used to be removed at the relay's next tick,
 * BEFORE that press: every other world removed the ship as a disconnect,
 * the entry never happened there, and the room's random stream and the
 * wormhole's exit window (gate_transit_plugin.ts) never saw it. One
 * second (half of one at 2x) covers any honest lead; a record stamped
 * farther out is outlived by the removal, as every record was before.
 */
export const DEPARTURE_MAX_DEFER_TICKS = 60;

/**
 * The tick a departed peer's `removePeer` is stamped at: the relay's next
 * tick, or just after the peer's last logged record when that is later
 * (at most DEPARTURE_MAX_DEFER_TICKS past the clock), so every input it
 * sent before leaving is applied while its ship still exists.
 *
 * By the CLOCK, not the settled tick, though either would do for the log:
 * the ship leaves now, and a removal in the past would only make every
 * peer roll back to take away a ship they have already seen fly on. (No
 * record of the peer's can come later: its messages are in order on one
 * socket, and the relay hears only members.)
 */
export function departureTick(relayTick: number,
    lastRecordTick: number | undefined): number {
    const next = relayTick + 1;
    if (lastRecordTick === undefined) {
        return next;
    }
    return Math.max(next,
        Math.min(lastRecordTick + 1, relayTick + 1 + DEPARTURE_MAX_DEFER_TICKS));
}

export class RollbackRelay {
    /** THE CLOCK: the room's present tick. */
    tick = 0;
    /**
     * THE SETTLED TICK: the last one whose inputs are final (see
     * SETTLE_WINDOW_MS). It is where the clock stood that long ago, ticks of
     * a faster or slower stretch included, so it only moves forward, across
     * a speed change too.
     */
    settledTick = 0;
    /** The ticks after settledTick up to the clock, oldest first, in runs of
     * equal length. Their time is in half 1x ticks, so that both speeds are
     * whole numbers. */
    private unsettled: { halfTicks: 1 | 2, count: number }[] = [];
    /** The real time all ticks took up to the clock, and up to the settled
     * tick. */
    private clockHalfTicks = 0;
    private settledHalfTicks = 0;
    private readonly settleHalfTicks: number;
    private readonly burstHalfTicks: number;
    /** clockHalfTicks at the clock timer's last firings, oldest first (see
     * SETTLE_READ_FIRINGS). Empty for a clock that is stepped by hand, which
     * settles at once. */
    private firings: number[] = [];
    /** The settled tick is held back by a stall, and a tickSync said so. */
    private syncedWhileHeld = false;
    private log: InputRecord[] = [];
    /**
     * This relay's TIMELINE: one id per relay instance, i.e. per input log
     * — a new one whenever the room's log starts over (a server restart,
     * or a room that emptied and was re-opened). Sent with every catchUp,
     * so a re-entering peer can tell a room that remembers its old
     * connection (same timeline: whatever that connection owned besides
     * its fleet is the room's business now — disowned, or gone) from one
     * that never knew it (#354, simulation_bridge_host.ts
     * scheduleReinsertions). Not a secret: it names a log every member
     * already holds.
     */
    readonly timeline = v4();
    /** Peers' state-hash reports awaiting comparison, by tick. */
    private stateHashes =
        new Map<number, Map<string, { hash: string, arrivedAt: number, timelyTicks: number }>>();
    private getBaseline?: () => ArchiveBaseline | undefined;
    private getFreshBaseline?: () => ArchiveBaseline | undefined;
    private getReferenceHash?: (tick: number) => string | undefined;
    private readonly desyncThreshold: number;
    private onArchiveOutvoted?: (tick: number) => void;
    private onDesync?: (info: DesyncInfo) => void;
    private onDesyncDump?: (peerId: string, dump: DesyncDump) => void;
    /** Consecutive mismatched checkpoints per reporter. */
    private mismatchStreaks = new Map<string, number>();
    /** Protocol versions peers declared at join (0 = never declared). */
    private peerProtocols = new Map<string, number>();
    /** System-order hashes peers declared at join (#155). */
    private peerSystemOrders = new Map<string, string>();
    /**
     * The game data this room runs (bring-your-own data, docs/byo_data.md).
     * `pinnedData` is fixed for the relay's life: the server's own files,
     * for a room its archive simulates. Otherwise the room takes the data
     * of its first joiner that declares any, and forgets it when the room
     * empties. A joiner declaring different data is refused and kept out
     * (`dataRefused`): not a member for votes, hashes or inputs.
     */
    private readonly pinnedData?: DataDeclaration;
    private roomData?: DataDeclaration;
    private dataRefused = new Set<string>();
    /** The latest tick each peer's input records were logged at: its
     * removePeer comes after them (DEPARTURE_MAX_DEFER_TICKS), and so does
     * every later record of its own (a peer that has just resynced may
     * stamp a key's release before the press it sent ahead). */
    private lastRecordTicks = new Map<string, number>();
    /** Departed peers' latest removal ticks, until they settle: the same socket
     * may enter again (a player who jumps out and back), and a record from
     * after its return must not land before the removal. */
    private removalTicks = new Map<string, number>();
    /**
     * The room's reference system order: the FIRST hash any member
     * declared since the room last emptied. The relay has no world of
     * its own to compute one from (the archive builds lazily), so the
     * first joiner defines it and later joiners are compared to it.
     */
    private roomSystemOrder?: string;
    /**
     * Peers whose state history the incident recorder is waiting for:
     * everyone a desync broadcast named as diverged (they push a dump
     * unprompted) plus anyone explicitly asked. A dump from anyone
     * else is dropped — an unsolicited dump is the largest message a
     * client can send, written to disk by the recorder, and nothing
     * legitimate ever sends one.
     */
    private dumpsExpected = new Set<string>();
    private readonly subscription: Subscription;
    private stopTimers: (() => void)[] = [];
    private lastClockTime?: number;
    private clockDebt = 0;
    private readonly stepMs: number;
    /**
     * Per-peer speed vote (#371). Peers that join the room channel
     * (`peers.join`) wait in `pendingJoinPeers` until their `joinRequest`
     * (which carries their initial `speedVote`) or a `speedVote` arrives —
     * that way a newcomer with Caps Lock already on never momentarily drops
     * a 2x room to 1x during the 100-200ms `makeSystem` startup window.
     * Any other member without an explicit vote defaults to
     * `{ wantFast: false, inSpace: true }`.
     */
    private speedVotes = new Map<string, { wantFast: boolean, inSpace: boolean }>();
    /** Each peer's allowance of connection setup messages (passDirectSignal). */
    private readonly directSignalAllowance: DirectSignalAllowance;
    /** Each peer's allowance of `inputs` records (#473). */
    private readonly inputAllowance: RelayInputAllowance;
    /** Newcomers that sent `inRoom: true` but have not yet sent `joinRequest` or `speedVote`. */
    private pendingJoinPeers = new Set<string>();
    /** Per-peer speedVote token bucket + trailing-edge coalescer (#371). */
    private speedVoteLimits = new Map<string, {
        tokens: number,
        lastRefillMs: number,
        pending?: { wantFast: boolean, inSpace: boolean },
        timer?: ReturnType<typeof setTimeout>,
    }>();
    private readonly speedVoteRefillMs: number;
    private readonly now: () => number;
    /** Clock multiplier currently active at `this.tick` (1 or 2). */
    private activeSpeed: RoomSpeed = 1;
    /** Scheduled speed change, activating once `this.tick >= atTick`. */
    private pendingSpeed?: { speed: RoomSpeed, atTick: number };
    /** Tick boundary at which the current or scheduled speed takes effect. */
    private speedAtTick = 0;
    private fastVotes = 0;
    private totalVoters = 0;

    private joinSubscription: Subscription;
    private leaveSubscription: Subscription;

    constructor(private room: Communicator,
        { autoClock = true, stepMs = SIMULATION_STEP_MS, baseline,
            freshBaseline, referenceHash, onArchiveOutvoted, onDesync,
            onDesyncDump, roomSeed, roomRules, data,
            desyncThreshold = DEFAULT_DESYNC_THRESHOLD,
            speedVoteRefillMs = DEFAULT_SPEED_VOTE_REFILL_MS,
            directSignalAllowance = new DirectSignalAllowance(),
            inputAllowance = new RelayInputAllowance(),
            settleWindowMs = SETTLE_WINDOW_MS,
            now = () => performance.now(),
            every = (ms, fire) => {
                const timer = setInterval(fire, ms);
                return () => clearInterval(timer);
            } }: {
                autoClock?: boolean, stepMs?: number,
                /**
                 * This room instance's seed (#140; the server passes
                 * mintRoomSeed()). Logged as the room's first record, a
                 * server-authored `roomSeed` input at tick 1, so every
                 * world of the room — the archive, the first entrant,
                 * every later joiner through the log or a baseline —
                 * applies the same seed at the same tick. Omitted, the
                 * room is unseeded: its worlds keep their genesis
                 * population (the fixed mode specs run in).
                 */
                roomSeed?: number,
                /**
                 * This room's rules (nova_plugin/core/room_rules.ts; the
                 * server passes its configured rules). Logged in the
                 * room's first record beside the seed, a server-authored
                 * `roomRules` input, for the same reason: every world of
                 * the room applies the same rules at the same tick.
                 * Omitted, the room's worlds run the defaults.
                 */
                roomRules?: RoomRules,
                /**
                 * The game data this room is pinned to: the server's
                 * files, for a room its archive simulates. Omitted, the
                 * room takes its first declaring joiner's data.
                 */
                data?: DataDeclaration,
                /** The newest archived baseline, when an archive runs. */
                baseline?: () => ArchiveBaseline | undefined,
                /** A baseline captured on demand from the archive's
                 * live world, for `fresh` join requests (resyncs):
                 * the log tail over it is seconds shorter than over
                 * the periodic baseline, making recovery cheap. */
                freshBaseline?: () => ArchiveBaseline | undefined,
                /** The archive sim's hash at a checkpoint tick: the
                 * true simulation's vote in desync comparisons. */
                referenceHash?: (tick: number) => string | undefined,
                /** Consecutive mismatched checkpoints before a desync
                 * broadcast (1 = convict immediately). */
                desyncThreshold?: number,
                /** Token refill interval (ms) for per-peer speedVote rate
                 * limiting (0 disables rate limiting). */
                speedVoteRefillMs?: number,
                /** The players' allowances of connection setup messages
                 * (#420). The server passes one for all its rooms; without
                 * one the room keeps its own, for as long as it is open. */
                directSignalAllowance?: DirectSignalAllowance,
                /** The players' allowances of `inputs` records (#473). The
                 * server shares one across the socket layer and all rooms;
                 * without one the room keeps its own. */
                inputAllowance?: RelayInputAllowance,
                /** How long ticks stay open to late records. */
                settleWindowMs?: number,
                /** Injectable wall clock (ms) for deterministic rate-limit specs. */
                now?: () => number,
                /** Runs `fire` every `ms` until the returned function is
                 * called; injectable like `now`, for specs. */
                every?: (ms: number, fire: () => void) => () => void,
                /** Called when unanimous peers outvote the archive:
                 * the hook for dumping archive-side diagnostics. */
                onArchiveOutvoted?: (tick: number) => void,
                /** Called on each conviction, with everything the
                 * incident recorder needs from the relay's side. */
                onDesync?: (info: DesyncInfo) => void,
                /** Called when a peer uploads its state history (its
                 * own conviction, or a desyncDumpRequest). */
                onDesyncDump?: (peerId: string, dump: DesyncDump) => void,
            } = {}) {
        this.stepMs = stepMs;
        this.settleHalfTicks = Math.round(settleWindowMs / stepMs * 2);
        this.burstHalfTicks = Math.round(SETTLE_BURST_MS / stepMs * 2);
        this.pinnedData = data;
        this.speedVoteRefillMs = speedVoteRefillMs;
        this.directSignalAllowance = directSignalAllowance;
        this.inputAllowance = inputAllowance;
        this.now = now;
        this.getBaseline = baseline;
        this.getFreshBaseline = freshBaseline;
        this.getReferenceHash = referenceHash;
        this.desyncThreshold = desyncThreshold;
        this.onArchiveOutvoted = onArchiveOutvoted;
        this.onDesync = onDesync;
        this.onDesyncDump = onDesyncDump;
        this.totalVoters = this.roomPeers().size;
        const opening: SimulationInput[] = [];
        if (roomSeed !== undefined) {
            opening.push({ kind: 'roomSeed', seed: roomSeed >>> 0 });
        }
        if (roomRules !== undefined) {
            opening.push({ kind: 'roomRules', rules: { ...roomRules } });
        }
        if (opening.length > 0) {
            // Before anyone has joined: the first entrant's catch-up
            // carries it like any other logged record. Not broadcast —
            // nobody has a timeline yet.
            this.log.push({
                ...(room.uuid !== undefined ? { peerId: room.uuid } : {}),
                tick: this.tick + 1,
                inputs: opening,
            });
        }
        this.subscription = room.messages.subscribe(({ source, message }) => {
            this.handleMessage(source, message);
        });
        // Newcomers enter the room channel before their worker finishes
        // makeSystem and sends joinRequest. Hold them in pendingJoinPeers
        // until joinRequest (carrying their initial speedVote) arrives, so a
        // yes-voter never flips a 2x room down to 1x mid-load (#371).
        this.joinSubscription = room.peers.join.subscribe(peerId => {
            if (peerId === this.room.uuid) {
                return;
            }
            if (!this.speedVotes.has(peerId)) {
                this.pendingJoinPeers.add(peerId);
            }
        });
        // A disconnect is an input: the server authors a removePeer
        // record so every peer (and the log) deterministically removes
        // the ship.
        this.leaveSubscription = room.peers.leave.subscribe(peerId => {
            this.syncWallClock();
            const record: InputRecord = {
                peerId: this.room.uuid,
                // (Nor before a removal still to come, of an earlier stay:
                // removalTicks then names the last of them.)
                tick: Math.max(this.removalTicks.get(peerId) ?? 0,
                    departureTick(this.tick, this.lastRecordTicks.get(peerId))),
                inputs: [{ kind: 'removePeer', peerId }],
            };
            this.lastRecordTicks.delete(peerId);
            this.removalTicks.set(peerId, record.tick);
            this.log.push(record);
            this.room.sendMessage(
                wrapRollbackMessage({ kind: 'inputs', record }));
            // Per-peer bookkeeping is keyed by socket uuid, which is
            // fresh on every reconnect: forget the departed.
            this.mismatchStreaks.delete(peerId);
            this.peerProtocols.delete(peerId);
            this.peerSystemOrders.delete(peerId);
            this.dataRefused.delete(peerId);
            this.dumpsExpected.delete(peerId);
            this.pendingJoinPeers.delete(peerId);
            this.speedVotes.delete(peerId);
            this.clearSpeedVoteLimit(peerId);
            this.recomputeSpeed();
            // An emptied room starts over: the next first joiner (maybe
            // a newer build) defines the reference.
            if (this.roomPeers().size === 0) {
                this.roomSystemOrder = undefined;
                this.roomData = undefined;
            }
        });

        if (autoClock) {
            this.lastClockTime = this.now();
            this.firings = [this.clockHalfTicks];
            // (Stale and held hash reports are swept by stepClock /
            // advanceTicks, which the clock drives.)
            this.stopTimers = [
                every(stepMs, () => this.clockFired()),
                every(TICK_SYNC_INTERVAL_MS, () => {
                    this.syncWallClock();
                    this.sendTickSync();
                }),
            ];
        }
    }

    private clockFired() {
        this.syncWallClock();
        this.firings.push(this.clockHalfTicks);
        this.firings = this.firings.slice(-(SETTLE_READ_FIRINGS + 1));
        this.settle();
        if (this.syncedWhileHeld && !this.settlingHeld()) {
            // What the stall held back is final now. A peer that waits for
            // it (MAX_UNCONFIRMED_TICKS) need not wait for the next sync.
            this.sendTickSync();
        }
    }

    private sendTickSync() {
        this.syncedWhileHeld = this.settlingHeld();
        this.room.sendMessage(wrapRollbackMessage({
            kind: 'tickSync', tick: this.tick, settled: this.settledTick,
        }));
    }

    /**
     * Catches `this.tick` up to wall time when `autoClock` is enabled.
     * Called from the clock and tickSync timers AND before handling a
     * room message or a peer leave: after the event loop stalls (a
     * synchronous archive catch-up, a GC pause), the socket I/O that
     * queued meanwhile is handled in the same loop iteration's poll phase,
     * before the timers run again, so without this a `joinRequest` was
     * answered with a catch-up tick, and a `removePeer` stamped, a whole
     * stall behind the room (a candidate for the 2026-11-27 nova:129
     * resync whose catch-up came back at 8377 while the peer's wall-clock
     * estimate of the room stood at 8671).
     *
     * The settled tick moves with it, but after a stall only once the input
     * that queued meanwhile is read (SETTLE_READ_FIRINGS). Like the clock it
     * only ever moves forward, so a tickSync confirms every record through
     * the settled tick it carries (simulation_bridge_host.ts
     * confirmedThrough): every record is logged after the settled tick of
     * its moment.
     */
    private syncWallClock() {
        if (this.lastClockTime === undefined) {
            return;
        }
        const now = this.now();
        const elapsed = now - this.lastClockTime;
        this.lastClockTime = now;
        this.stepClock(elapsed);
    }

    /** The clock speed currently active at `this.tick` (1 or 2). */
    get speed(): RoomSpeed {
        return this.activeSpeed;
    }

    /** The room's current (or scheduled) speed state and vote tally. */
    get speedState(): RoomSpeedState {
        return {
            speed: this.pendingSpeed?.speed ?? this.activeSpeed,
            atTick: this.speedAtTick,
            fastVotes: this.fastVotes,
            totalVoters: this.totalVoters,
        };
    }

    /**
     * Advances the room's clock from `elapsedMs` of wall time: at 1x one
     * tick consumes `stepMs`, at 2x one tick consumes `stepMs / 2` (two
     * ticks per `stepMs`). A pending speed change activates at its exact
     * `atTick` boundary so the relay and every peer's RoomClock switch
     * pace on the same tick.
     */
    stepClock(elapsedMs: number): number {
        if (elapsedMs < 0) {
            return 0;
        }
        // Cap debt so a stall cannot trigger more than MAX_CLOCK_CATCHUP_TICKS
        // in one catch-up burst (600 ticks at both 1x and 2x, never 1200).
        const maxDebt = (this.stepMs / this.activeSpeed) * MAX_CLOCK_CATCHUP_TICKS;
        this.clockDebt = Math.min(this.clockDebt + elapsedMs, maxDebt);
        let advanced = 0;
        while (advanced < MAX_CLOCK_CATCHUP_TICKS) {
            const tickCost = this.stepMs / this.activeSpeed;
            if (this.clockDebt + 1e-9 < tickCost) {
                break;
            }
            this.clockDebt = Math.max(0, this.clockDebt - tickCost);
            advanced++;
            this.tickForward();
            this.activatePendingSpeed();
        }
        if (advanced >= MAX_CLOCK_CATCHUP_TICKS) {
            this.clockDebt = 0;
        }
        if (advanced > 0) {
            this.settle();
            this.sweepStateHashes();
        }
        return advanced;
    }

    advanceTicks(ticks: number) {
        for (let i = 0; i < ticks; i++) {
            this.tickForward();
        }
        this.activatePendingSpeed();
        this.settle();
        this.sweepStateHashes();
    }

    private tickForward() {
        this.tick++;
        const halfTicks = this.activeSpeed === 2 ? 1 : 2;
        const last = this.unsettled[this.unsettled.length - 1];
        if (last?.halfTicks === halfTicks) {
            last.count++;
        } else {
            this.unsettled.push({ halfTicks, count: 1 });
        }
        this.clockHalfTicks += halfTicks;
    }

    /** How far the clock counts for settling: all of it, unless the event
     * loop has just stood still (SETTLE_READ_FIRINGS). */
    private settleFrom(): number {
        const [read] = this.firings;
        return read === undefined ? this.clockHalfTicks
            : Math.min(this.clockHalfTicks, read + this.burstHalfTicks);
    }

    private settlingHeld(): boolean {
        return this.settleFrom() < this.clockHalfTicks;
    }

    /** Brings the settled tick up to where the clock stood a settle window
     * ago. */
    private settle() {
        const from = this.settleFrom();
        for (let run = this.unsettled[0]; run !== undefined
            && from - this.settledHalfTicks - run.halfTicks >= this.settleHalfTicks;
            run = this.unsettled[0]) {
            this.settledHalfTicks += run.halfTicks;
            this.settledTick++;
            if (--run.count === 0) {
                this.unsettled.shift();
            }
        }
        for (const [peerId, tick] of this.removalTicks) {
            if (tick <= this.settledTick) {
                this.removalTicks.delete(peerId);
            }
        }
    }

    private activatePendingSpeed() {
        if (this.pendingSpeed && this.tick >= this.pendingSpeed.atTick) {
            const changed = this.pendingSpeed.speed !== this.activeSpeed;
            this.activeSpeed = this.pendingSpeed.speed;
            this.pendingSpeed = undefined;
            if (changed) {
                this.logRoomSpeed();
            }
        }
    }

    /**
     * The simulation's copy of the room speed (nova_plugin/core/
     * room_speed.ts): a server-authored `roomSpeed` record at the tick
     * after the clock switched, logged and broadcast like a removePeer.
     * Only an actual switch writes one, so a vote reverted before its
     * boundary never reaches the simulation. Every world applies it at the
     * same tick (a peer that is past it rolls back), so the speed-dependent
     * rules (the 2x jump clock) never depend on when a peer heard it.
     */
    private logRoomSpeed() {
        const record: InputRecord = {
            ...(this.room.uuid !== undefined ? { peerId: this.room.uuid } : {}),
            tick: this.tick + 1,
            inputs: [{ kind: 'roomSpeed', speed: this.activeSpeed }],
        };
        this.log.push(record);
        this.room.sendMessage(wrapRollbackMessage({ kind: 'inputs', record }));
    }

    private sweepStateHashes() {
        // Retry comparisons held for a trailing archive hash, and
        // force ones whose stragglers never reported. Scale the sweep
        // horizon by activeSpeed so the ~10s wall-clock window is preserved
        // at 2x (R1 #371). From the settled tick: no peer reports a
        // checkpoint, and the archive has no hash for it, before it settles.
        const sweepTicks = STATE_HASH_SWEEP_TICKS * this.activeSpeed;
        for (const tick of [...this.stateHashes.keys()]) {
            this.compareStateHashes(tick,
                tick < this.settledTick - sweepTicks);
        }
    }

    /**
     * Passes one player's connection setup message on to another (#420,
     * rollback_protocol.ts DirectSignal). THE ONE THING A PLAYER CAN HAVE
     * THE SERVER SEND TO ANOTHER PLAYER, so: only to another member of this
     * room, stamped with the socket it came from, a validated shape
     * (unwrapRollbackMessage), limited in size and in rate. Anything else is
     * dropped. Nothing here touches the clock, the log or the archive.
     */
    private passDirectSignal(source: string, to: string, signal: DirectSignal,
        peers: Set<string>) {
        if (to === source || !peers.has(source) || !peers.has(to)) {
            return;
        }
        // Charged before anything is measured: one that is dropped for its
        // size costs what one that is passed on does.
        if (!this.directSignalAllowance.take(source, this.now())) {
            warnThrottled(`relay-direct-flood:${source}`, () =>
                `Dropping connection setup messages from ${source}: too many`);
            return;
        }
        // In bytes as sent (UTF-8), not characters.
        const text = 'sdp' in signal ? signal.sdp
            : 'candidate' in signal ? signal.candidate + (signal.mid ?? '') : '';
        const length = text.length * 3 <= DIRECT_SIGNAL_MAX_LENGTH ? 0
            : utf8.encode(text).length;
        if (length > DIRECT_SIGNAL_MAX_LENGTH) {
            warnThrottled(`relay-direct-long:${source}`, () =>
                `Dropping a ${signal.type} of ${length} bytes from ${source}`);
            return;
        }
        this.room.sendMessage(wrapRollbackMessage(
            { kind: 'directSignaled', from: source, signal }), to);
    }

    private clearSpeedVoteLimit(peerId: string) {
        const entry = this.speedVoteLimits.get(peerId);
        if (entry?.timer !== undefined) {
            clearTimeout(entry.timer);
        }
        this.speedVoteLimits.delete(peerId);
    }

    /**
     * Applies a peer's `speedVote` under a per-peer token bucket with
     * trailing-edge coalescing (last one wins): normal taps apply at once,
     * while a buggy peer flooding toggles is limited to at most a few
     * roomSpeed rebroadcasts per second (#371).
     */
    private submitSpeedVote(peerId: string,
        vote: { wantFast: boolean, inSpace: boolean }) {
        const current = this.speedVotes.get(peerId);
        const existing = this.speedVoteLimits.get(peerId);
        if (current && current.wantFast === vote.wantFast
            && current.inSpace === vote.inSpace
            && !existing?.pending) {
            return;
        }
        const now = this.now();
        let entry = existing;
        if (!entry) {
            entry = { tokens: SPEED_VOTE_BURST, lastRefillMs: now };
            this.speedVoteLimits.set(peerId, entry);
        } else if (this.speedVoteRefillMs > 0) {
            const elapsed = Math.max(0, now - entry.lastRefillMs);
            entry.tokens = Math.min(SPEED_VOTE_BURST,
                entry.tokens + elapsed / this.speedVoteRefillMs);
            entry.lastRefillMs = now;
        } else {
            entry.tokens = SPEED_VOTE_BURST;
            entry.lastRefillMs = now;
        }

        if (entry.tokens >= 1) {
            entry.tokens -= 1;
            if (entry.timer !== undefined) {
                clearTimeout(entry.timer);
                entry.timer = undefined;
            }
            entry.pending = undefined;
            this.speedVotes.set(peerId, vote);
            this.recomputeSpeed();
            return;
        }

        // Bucket exhausted: coalesce (last one wins) and flush once a token
        // refills.
        entry.pending = vote;
        if (entry.timer === undefined) {
            const delayMs = Math.max(1,
                Math.ceil((1 - entry.tokens) * this.speedVoteRefillMs));
            entry.timer = setTimeout(() => this.flushSpeedVote(peerId), delayMs);
        }
    }

    private flushSpeedVote(peerId: string) {
        const entry = this.speedVoteLimits.get(peerId);
        if (!entry) {
            return;
        }
        entry.timer = undefined;
        const pending = entry.pending;
        entry.pending = undefined;
        if (!pending || !this.roomPeers().has(peerId)) {
            return;
        }
        const now = this.now();
        if (this.speedVoteRefillMs > 0) {
            const elapsed = Math.max(0, now - entry.lastRefillMs);
            entry.tokens = Math.min(SPEED_VOTE_BURST,
                entry.tokens + elapsed / this.speedVoteRefillMs);
        } else {
            entry.tokens = SPEED_VOTE_BURST;
        }
        entry.lastRefillMs = now;
        entry.tokens = Math.max(0, entry.tokens - 1);
        this.speedVotes.set(peerId, pending);
        this.recomputeSpeed();
    }

    /**
     * Re-evaluates the room's unanimous speed vote across all in-space
     * members (#371).
     *
     * - Landed players (`inSpace: false`) do not vote.
     * - Members who have not yet voted default to `{ wantFast: false,
     *   inSpace: true }`, so a newcomer without Caps Lock drops the room
     *   back to 1x at the next tick boundary (`this.tick + 1`).
     * - Default when NO player in the room is in space (`totalVoters === 0`):
     *   return to 1x, so a room whose occupants are all docked in spaceport
     *   menus does not burn 2x CPU on the relay and archive for nobody.
     */
    private recomputeSpeed() {
        let fastVotes = 0;
        let totalVoters = 0;
        for (const peerId of this.roomPeers()) {
            if (this.pendingJoinPeers.has(peerId)) {
                continue;
            }
            const vote = this.speedVotes.get(peerId)
                ?? { wantFast: false, inSpace: true };
            if (!vote.inSpace) {
                continue;
            }
            totalVoters++;
            if (vote.wantFast) {
                fastVotes++;
            }
        }
        const targetSpeed: RoomSpeed =
            totalVoters > 0 && fastVotes === totalVoters ? 2 : 1;

        const prevScheduled = this.pendingSpeed?.speed ?? this.activeSpeed;
        const prevFastVotes = this.fastVotes;
        const prevTotalVoters = this.totalVoters;
        const speedChanged = targetSpeed !== prevScheduled;
        const votesChanged = fastVotes !== prevFastVotes
            || totalVoters !== prevTotalVoters;

        this.fastVotes = fastVotes;
        this.totalVoters = totalVoters;

        if (speedChanged) {
            if (targetSpeed === this.activeSpeed) {
                // Reverted before the pending tick boundary was reached.
                this.pendingSpeed = undefined;
                this.speedAtTick = this.tick;
            } else {
                const atTick = this.tick + 1;
                this.pendingSpeed = { speed: targetSpeed, atTick };
                this.speedAtTick = atTick;
            }
        }

        // Broadcast on a speed flip, or when vote counts changed while
        // someone wants (or just stopped wanting) 2x. Stay silent when
        // everyone is at 1x with zero votes so idle joins/leaves add no
        // traffic.
        if (speedChanged
            || (votesChanged && (fastVotes > 0 || prevFastVotes > 0))) {
            this.room.sendMessage(wrapRollbackMessage({
                kind: 'roomSpeed',
                tick: this.tick,
                ...this.speedState,
            }));
        }
    }

    get inputLog(): readonly InputRecord[] {
        return this.log;
    }

    /** How many checkpoint ticks have reports awaiting comparison
     * (diagnostics / memory-bound specs). */
    get pendingStateHashTicks(): number {
        return this.stateHashes.size;
    }

    /**
     * Drops records at or before `uptoTick` — safe once an archived
     * baseline at that tick exists, since reconstruction starts there (and
     * a baseline is of a settled tick, so nothing more is logged before it).
     * Bounds the log's memory for long-lived rooms.
     */
    trimLog(uptoTick: number) {
        this.log = this.log.filter(record => record.tick > uptoTick);
    }

    /** The room's peers, excluding the relay itself and any peer refused
     * for bringing different game data. */
    private roomPeers(): Set<string> {
        const peers = new Set(this.room.peers.current.value);
        if (this.room.uuid) {
            peers.delete(this.room.uuid);
        }
        for (const refused of this.dataRefused) {
            peers.delete(refused);
        }
        return peers;
    }

    /**
     * The game data this room runs, if it is pinned to any yet: what a
     * client checks before it enters (server.ts's /roomData route) so a
     * player with different files can be told which, and fly elsewhere.
     */
    get roomDataDeclaration(): DataDeclaration | undefined {
        return this.pinnedData ?? this.roomData;
    }

    /**
     * THE DATA GATE (bring-your-own data): undefined to admit `source`,
     * else the refusal's reason. A joiner that declares nothing is taken
     * to run the server's own files (every client before BYO, and the
     * node tools): admitted without comparison and pinning nothing.
     */
    private checkData(source: string, declared: DataDeclaration | undefined):
        string | undefined {
        if (declared === undefined) {
            return undefined;
        }
        const room = this.pinnedData ?? this.roomData;
        if (room === undefined) {
            this.roomData = declared;
            return undefined;
        }
        if (room.fingerprint === declared.fingerprint) {
            return undefined;
        }
        const lines = describeDataManifestDiff(diffDataManifests(
            { version: DATA_FINGERPRINT_VERSION, plugins: declared.plugins },
            { version: DATA_FINGERPRINT_VERSION, plugins: room.plugins }));
        return `game data differs from this room's (yours ${declared.fingerprint}, `
            + `the room's ${room.fingerprint})`
            + (lines.length > 0 ? ': ' + lines.join('; ') : '');
    }

    /**
     * Compares a tick's state-hash reports once every current peer has
     * reported (or immediately, when forced by the stale sweep). On
     * mismatch, broadcasts a desync notification; the diverged peers
     * recover by resimulating the input log.
     */
    private compareStateHashes(tick: number, force = false) {
        const reports = this.stateHashes.get(tick);
        if (!reports) {
            return;
        }
        const reference = this.getReferenceHash?.(tick);
        if (!force) {
            for (const peer of this.roomPeers()) {
                if (!reports.has(peer)) {
                    return;
                }
            }
            // The archive trails the clock by up to its update
            // interval; comparing before its hash exists would count
            // a lone peer as self-agreement and reset its mismatch
            // streak. Hold the reports — advanceTicks retries, and
            // the sweep eventually forces a verdict regardless.
            if (this.getReferenceHash && reference === undefined) {
                return;
            }
        }
        this.stateHashes.delete(tick);

        // Only timely reports vote on the canonical state: a report
        // this far behind the room's clock comes from a throttled or
        // overloaded client, whose word shouldn't decide who resyncs.
        // (Stale reporters are still compared, and convicted, below.)
        // The archive's hash always joins as a standing witness: it
        // breaks two-peer ties (a tie-break alone can crown the
        // diverged peer canonical, making the divergence permanent).
        // It never convicts a lone client on its own word, though
        // (#374, see loneClientCanonical).
        const voters: [string, string][] = [...reports]
            .filter(([, report]) => report.arrivedAt - tick <= report.timelyTicks)
            .map(([peerId, report]) => [peerId, report.hash]);
        const allHashes: [string, string][] = [...reports]
            .map(([peerId, report]) => [peerId, report.hash]);
        if (reference !== undefined && this.room.uuid) {
            voters.push([this.room.uuid, reference]);
            allHashes.push([this.room.uuid, reference]);
        }
        if (new Set(allHashes.map(([, hash]) => hash)).size <= 1) {
            for (const [peerId] of allHashes) {
                this.mismatchStreaks.delete(peerId);
            }
            return;
        }
        const canonical = (reference !== undefined
            ? loneClientCanonical(allHashes, this.room.uuid) : undefined)
            ?? canonicalDesyncHash(voters,
                this.room.uuid ? new Set([this.room.uuid]) : undefined);
        if (canonical === undefined) {
            // Nothing but stale reports and no archive: no one to
            // trust, so no verdict.
            return;
        }
        // Convict only after `desyncThreshold` consecutive mismatched
        // checkpoints: a rollback correction landing deeper than the
        // settle margin makes already-sent reports describe the
        // abandoned timeline — a false positive gone by the next
        // checkpoint. Real divergence keeps the streak alive.
        const convicted: string[] = [];
        for (const [peerId, hash] of allHashes) {
            if (hash === canonical) {
                this.mismatchStreaks.delete(peerId);
                continue;
            }
            const streak = (this.mismatchStreaks.get(peerId) ?? 0) + 1;
            this.mismatchStreaks.set(peerId, streak);
            if (streak >= this.desyncThreshold) {
                convicted.push(peerId);
                this.mismatchStreaks.delete(peerId);
            }
        }
        if (convicted.length === 0) {
            return;
        }
        console.log(`Desync at tick ${tick} (canonical ${canonical}):`,
            Object.fromEntries(allHashes));
        const archiveOutvoted =
            reference !== undefined && canonical !== reference;
        // The timely majority outvoting the archive means the
        // *archive* has diverged — and every baseline it captures from
        // here on reconstructs the wrong world. Loud, because recovery
        // (rebuilding the archive) is not automatic yet.
        if (archiveOutvoted) {
            console.error(
                `Archive diverged from all peers at tick ${tick}`);
            this.onArchiveOutvoted?.(tick);
            // The convicted party is the server's own sim, which the
            // incident record can already reconstruct — what it lacks
            // is a canonical *reference*. Ask one healthy timely peer
            // for its state history.
            const healthy = voters.find(([peerId, hash]) =>
                hash === canonical && peerId !== this.room.uuid);
            if (healthy) {
                this.dumpsExpected.add(healthy[0]);
                this.room.sendMessage(wrapRollbackMessage(
                    { kind: 'desyncDumpRequest' }), healthy[0]);
            }
        }
        // Every peer the broadcast shows off-canonical uploads its
        // history unprompted on seeing it (simulation_bridge.ts
        // handleDesync) — not only the convicted ones, whose streak
        // merely crossed the threshold first. Expect exactly those.
        for (const [peerId, hash] of allHashes) {
            if (hash !== canonical && peerId !== this.room.uuid) {
                this.dumpsExpected.add(peerId);
            }
        }
        this.onDesync?.({
            tick, hashes: allHashes, canonical, convicted, archiveOutvoted,
            settledTick: this.settledTick,
            peerProtocols: Object.fromEntries(allHashes.map(([peerId]) =>
                [peerId, this.peerProtocols.get(peerId)
                    ?? (peerId === this.room.uuid ? PROTOCOL_VERSION : 0)])),
            ...(this.roomSystemOrder !== undefined
                ? { roomSystemOrder: this.roomSystemOrder } : {}),
            peerSystemOrders: Object.fromEntries(allHashes.flatMap(([peerId]) => {
                const systems = this.peerSystemOrders.get(peerId);
                return systems === undefined ? [] : [[peerId, systems]];
            })),
        });
        this.room.sendMessage(wrapRollbackMessage({
            kind: 'desync', tick, hashes: allHashes, canonical,
        }));
        // Fallback for lost dump pushes: convicted peers upload
        // unprompted on seeing the desync, but if that push never
        // arrives (it happened for a whole session), the incident is
        // evidence-free. An explicit request costs one message; peers
        // that just pushed ignore it (dump dedupe).
        for (const peerId of convicted) {
            if (peerId !== this.room.uuid) {
                this.room.sendMessage(wrapRollbackMessage(
                    { kind: 'desyncDumpRequest' }), peerId);
            }
        }
    }

    /**
     * #155: a joiner whose simulation world runs its systems in a
     * different order from the room's WILL desync, and no state hash
     * says why. Compared against the room's first declaration; on a
     * mismatch, warn here and tell the joiner (joinWarning) so it logs
     * it too — but serve the join: the fingerprint gate above is the
     * refusal mechanism, and the first joiner is not necessarily the
     * right one. Once per mismatching join (a resync is a join).
     */
    private compareSystemOrder(source: string, systems: string | undefined) {
        if (systems === undefined) {
            this.peerSystemOrders.delete(source);
            return;
        }
        this.peerSystemOrders.set(source, systems);
        if (this.roomSystemOrder === undefined) {
            this.roomSystemOrder = systems;
            return;
        }
        if (systems === this.roomSystemOrder) {
            return;
        }
        const reason = `system order mismatch: peer ${systems}, room `
            + `${this.roomSystemOrder} (the room's first declaration); `
            + 'the simulations run their systems in different orders '
            + 'and will desync';
        console.warn(`Peer ${source} joined with a ${reason}`);
        this.room.sendMessage(wrapRollbackMessage(
            { kind: 'joinWarning', reason }), source);
    }

    /**
     * An insertion the room refused (#354): the archive applies every
     * logged record exactly once and reports each authorisation drop here
     * (room_archive.ts, simulation_input.ts InputRefusalResource). The
     * drop itself already happened, deterministically, on every world;
     * this only stops it being SILENT. Logged once (rate-limited per peer,
     * so a peer flooding refusals cannot flood the log) and told to the
     * sender alone, if it is still in the room — the notice names the
     * identity the record was stamped with, so the sender can tell an
     * insertion it stamped with a stale uuid from any other refusal.
     */
    reportRefusal(refusal: InputRefusal) {
        warnThrottled(`relay-refused:${refusal.peerId}`, () =>
            `Refused ${refusal.peerId}'s ${refusal.input} of ${refusal.uuid}`
            + (refusal.tick !== undefined ? ` at tick ${refusal.tick}` : '')
            + `: ${refusal.reason}`);
        if (!this.roomPeers().has(refusal.peerId)) {
            return;
        }
        this.room.sendMessage(wrapRollbackMessage({
            kind: 'inputRefused',
            peer: refusal.peerId,
            tick: refusal.tick ?? this.tick,
            ...(refusal.seq !== undefined ? { seq: refusal.seq } : {}),
            uuid: refusal.uuid,
            input: refusal.input,
            reason: refusal.reason,
        }), refusal.peerId);
    }

    /**
     * Pre-decode gate for a member's `inputs` envelope (#473): enforces the
     * per-socket rate budget, byte-size cap, and inputs-per-record cap BEFORE
     * `unwrapRollbackMessage` runs io-ts validation. When `SocketChannelServer`
     * already charged and byte-checked the raw Avro frame before decoding,
     * `consumeSocketChecked` skips double-charging and only the inputs-per-
     * record cap remains.
     */
    private allowInputsEnvelope(source: string, raw: unknown,
        rawRollback: object): boolean {
        const socketChecked = this.inputAllowance.consumeSocketChecked(raw);
        if (!socketChecked) {
            if (!this.inputAllowance.take(source, this.now())) {
                warnThrottled(`relay-inputs-flood:${source}`, () =>
                    `Dropping inputs from ${source}: rate limit exceeded`);
                return false;
            }
            if (exceedsInputByteLimit(raw, RELAY_INPUTS_MAX_BYTES)) {
                warnThrottled(`relay-inputs-size:${source}`, () =>
                    `Dropping inputs from ${source}: exceeds `
                    + `${RELAY_INPUTS_MAX_BYTES} bytes`);
                return false;
            }
        }
        const record = (rawRollback as { record?: unknown }).record;
        if (typeof record === 'object' && record !== null) {
            const inputs = (record as { inputs?: unknown }).inputs;
            if (Array.isArray(inputs)
                && inputs.length > RELAY_INPUTS_MAX_INPUTS) {
                warnThrottled(`relay-inputs-count:${source}`, () =>
                    `Dropping inputs from ${source}: ${inputs.length} inputs `
                    + `exceeds limit of ${RELAY_INPUTS_MAX_INPUTS}`);
                return false;
            }
        }
        return true;
    }

    private handleMessage(source: string, raw: unknown) {
        this.syncWallClock();
        if (typeof raw !== 'object' || raw === null || !('rollback' in raw)) {
            return;
        }
        // Trust model item 3 (rollback_protocol.ts): only room MEMBERS
        // speak here. Checked before decoding so non-members cannot make the
        // relay decode or log anything.
        const peers = this.roomPeers();
        if (!peers.has(source)) {
            const kind = (raw as { rollback?: { kind?: unknown } }).rollback?.kind;
            warnThrottled(`relay-nonmember:${source}`, () =>
                `Dropping ${String(kind ?? 'rollback')} from ${source}: `
                + (this.dataRefused.has(source)
                    ? 'refused for its game data' : 'not in this room'));
            return;
        }
        const rawRollback = (raw as { rollback: unknown }).rollback;
        if (typeof rawRollback === 'object' && rawRollback !== null
            && (rawRollback as { kind?: unknown }).kind === 'inputs') {
            if (!this.allowInputsEnvelope(source, raw, rawRollback)) {
                return;
            }
        }
        // Validated: a malformed envelope is dropped here, never
        // dereferenced (one used to throw inside this subscriber and
        // take the server process down — rxjs rethrows on a macrotask).
        const message = unwrapRollbackMessage(raw);
        if (!message) {
            return;
        }
        switch (message.kind) {
            case 'inputs': {
                if (message.record.inputs.length > RELAY_INPUTS_MAX_INPUTS) {
                    warnThrottled(`relay-inputs-count:${source}`, () =>
                        `Dropping inputs from ${source}: `
                        + `${message.record.inputs.length} inputs exceeds `
                        + `limit of ${RELAY_INPUTS_MAX_INPUTS}`);
                    break;
                }
                // Stamp identity and clamp time: peers cannot speak for
                // others, and a settled tick takes no more inputs. One that
                // comes that late goes on the first tick that does: the
                // least its sender's own ship can be moved by.
                const record: InputRecord = {
                    peerId: source,
                    tick: Math.max(message.record.tick, this.settledTick + 1,
                        this.lastRecordTicks.get(source) ?? 0,
                        (this.removalTicks.get(source) ?? -1) + 1),
                    ...(message.record.seq !== undefined
                        ? { seq: message.record.seq } : {}),
                    inputs: message.record.inputs,
                };
                this.log.push(record);
                this.lastRecordTicks.set(source, record.tick);
                // Single broadcast to every room peer — both peers other than
                // `source` and the echo back to `source` itself receive the
                // exact same record, so encoding once covers the entire room.
                // Echoing every record to its sender tells it the final logged
                // tick (clamped or not) so it can move retimed records and
                // advance confirmedThrough (the 2026-11-27 nova:129 desyncs).
                this.room.sendMessage(
                    wrapRollbackMessage({ kind: 'inputs', record }), peers);
                break;
            }
            case 'directSignal':
                this.passDirectSignal(source, message.to, message.signal, peers);
                break;
            case 'joinRequest': {
                const protocol = message.protocol ?? 0;
                this.peerProtocols.set(source, protocol);
                // THE SCHEMA GATE. A peer whose wire schema fingerprint
                // differs from this build's encodes every frame
                // differently; the build handshake should have refused
                // it at the socket, and this is the room-level check
                // behind that: refuse the join with the reason rather
                // than serve a baseline it will misread. Since protocol
                // 7 the fingerprint is REQUIRED, not compared when
                // offered: a joiner that omits it is refused too. The
                // only wire that sends none is the json rollback
                // (wire_codec.ts WIRE_ENCODING), and a relay on that
                // wire has no fingerprint of its own to require.
                const schema = liveWireFingerprint();
                if (schema !== undefined && message.schema !== schema) {
                    const reason = message.schema === undefined
                        ? `wire schema fingerprint missing: protocol ${PROTOCOL_VERSION} `
                        + `requires joinRequest.schema (server ${schema})`
                        : `wire schema mismatch: peer ${message.schema}, `
                        + `server ${schema} (protocol ${PROTOCOL_VERSION})`;
                    console.warn(`Refusing join of ${source}: ${reason}`);
                    this.room.sendMessage(wrapRollbackMessage(
                        { kind: 'joinRefused', reason }), source);
                    break;
                }
                const dataRefusal = this.checkData(source, message.data);
                if (dataRefusal !== undefined) {
                    console.warn(`Refusing join of ${source}: ${dataRefusal}`);
                    this.dataRefused.add(source);
                    this.pendingJoinPeers.delete(source);
                    this.speedVotes.delete(source);
                    this.clearSpeedVoteLimit(source);
                    this.room.sendMessage(wrapRollbackMessage(
                        { kind: 'joinRefused', reason: dataRefusal }), source);
                    this.recomputeSpeed();
                    break;
                }
                if (protocol !== PROTOCOL_VERSION) {
                    // A version-mismatched peer WILL desync no matter
                    // how healthy the netcode is. Loud, and stamped
                    // into any incident this peer causes.
                    //
                    // This check is FORENSIC and, since the build-version
                    // handshake landed, should now be unreachable in
                    // production: a peer only gets here after being
                    // admitted by SocketChannelServer, which refuses any
                    // client whose BUILD stamp differs from the server's
                    // (see src/common/version_handshake.ts). The handshake
                    // PREVENTS the skew this can only OBSERVE -- by the
                    // time a joinRequest arrives, a mismatched build has
                    // already been in a position to desync. Kept anyway:
                    // it is the last line of defense if a peer reaches the
                    // relay by some path that bypasses the socket gate,
                    // and `peerProtocols` still stamps every incident
                    // record. If this warning ever fires now, the
                    // handshake itself is the thing to suspect.
                    console.warn(`Peer ${source} joined with protocol `
                        + `${protocol || 'none (pre-versioning build — '
                        + 'stale cached bundle?)'}; server has `
                        + `${PROTOCOL_VERSION}`);
                }
                this.compareSystemOrder(source, message.systems);
                // Count the joiner's speed vote BEFORE building catchUp so a
                // joiner with Caps Lock already on never flips a 2x room to
                // 1x, and a joiner without Caps Lock drops it immediately
                // with catchUp.roomSpeed carrying the updated state (#371).
                const wasPending = this.pendingJoinPeers.delete(source);
                if (!this.speedVotes.has(source)) {
                    this.speedVotes.set(source, message.speedVote
                        ? {
                            wantFast: message.speedVote.wantFast,
                            inSpace: message.speedVote.inSpace,
                        }
                        : { wantFast: false, inSpace: true });
                    this.recomputeSpeed();
                } else if (message.speedVote) {
                    this.submitSpeedVote(source, {
                        wantFast: message.speedVote.wantFast,
                        inSpace: message.speedVote.inSpace,
                    });
                } else if (wasPending) {
                    this.recomputeSpeed();
                }
                // With an archived baseline, reconstruction starts
                // there: only the log tail after it is needed. A
                // fresh request (resync) gets a baseline captured
                // now, shrinking the tail to the settle window and
                // the archive's own lag. Every record logged so far is
                // in the one or the other: the baseline is of a settled
                // tick. A later one, however far back its tick, reaches
                // the joiner (a member already) as it does everyone.
                const baseline = (message.fresh
                    ? this.getFreshBaseline?.() : undefined)
                    ?? this.getBaseline?.();
                this.room.sendMessage(wrapRollbackMessage({
                    kind: 'catchUp',
                    tick: this.tick,
                    settled: this.settledTick,
                    timeline: this.timeline,
                    ...(message.request !== undefined
                        ? { request: message.request } : {}),
                    ...(this.lastClockTime === undefined
                        ? { unclocked: true } : {}),
                    roomSpeed: this.speedState,
                    records: baseline
                        ? this.log.filter(record => record.tick > baseline.tick)
                        : [...this.log],
                    ...(baseline ? { baseline } : {}),
                }), source);
                break;
            }
            case 'speedVote': {
                this.pendingJoinPeers.delete(source);
                this.submitSpeedVote(source, {
                    wantFast: message.wantFast,
                    inSpace: message.inSpace,
                });
                break;
            }
            case 'stateHash': {
                // A bucket lives until every member reports it or the
                // sweep passes it, so a tick nobody else will ever
                // report — off the checkpoint grid, or far enough in
                // the future that the sweep is ages away — was a
                // permanent Map entry per distinct value. Peers report
                // only checkpoints the relay has told them are settled,
                // so a legitimate report is always well behind the clock;
                // the margin is generous only because it costs nothing.
                const sweepTicks = STATE_HASH_SWEEP_TICKS * this.activeSpeed;
                if (message.tick % STATE_HASH_INTERVAL !== 0
                    || message.tick > this.tick + sweepTicks) {
                    warnThrottled(`relay-statehash:${source}`, () =>
                        `Dropping stateHash for tick ${message.tick} from `
                        + `${source}: not a reachable checkpoint (relay `
                        + `tick ${this.tick})`);
                    break;
                }
                let reports = this.stateHashes.get(message.tick);
                if (!reports) {
                    reports = new Map();
                    this.stateHashes.set(message.tick, reports);
                }
                reports.set(source, {
                    hash: message.hash,
                    arrivedAt: this.settledTick,
                    timelyTicks: TIMELY_REPORT_TICKS * this.activeSpeed,
                });
                this.compareStateHashes(message.tick);
                break;
            }
            case 'desyncDump': {
                if (!this.dumpsExpected.delete(source)) {
                    warnThrottled(`relay-dump:${source}`, () =>
                        `Dropping unsolicited desync dump from ${source}`);
                    break;
                }
                this.onDesyncDump?.(source, message.dump);
                break;
            }
            case 'inputLogRequest': {
                this.room.sendMessage(wrapRollbackMessage({
                    kind: 'inputLog',
                    records: this.log.filter(record => record.tick >= message.fromTick),
                }), source);
                break;
            }
            // 'tickSync' and 'inputLog' are server -> peer only.
        }
    }

    close() {
        this.subscription.unsubscribe();
        this.joinSubscription.unsubscribe();
        this.leaveSubscription.unsubscribe();
        for (const stop of this.stopTimers) {
            stop();
        }
        for (const entry of this.speedVoteLimits.values()) {
            if (entry.timer !== undefined) {
                clearTimeout(entry.timer);
            }
        }
        this.speedVoteLimits.clear();
    }
}
