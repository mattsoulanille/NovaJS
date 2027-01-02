import { isLeft } from "fp-ts/lib/Either.js";
import { WireWorldSnapshot } from "nova_ecs/plugins/snapshot_plugin";
import { Communicator, CommunicatorResource } from "nova_ecs/plugins/multiplayer_plugin";
import { EncodedEntity } from "nova_ecs/plugins/serializer_plugin";
import { World } from "nova_ecs/world";
import { filter, firstValueFrom } from "rxjs";
import { v4 } from "uuid";
import { SimulationGameDataInterface } from "../client/gamedata/simulation_game_data.js";
import { ControlAction, ControlEvent } from '../nova_plugin/core/index.js';
import { InputRecord, inputNeedsStaging, SimulationInput } from "./simulation_input.js";
import { warnThrottled } from "../common/log_throttle.js";
import {
    CapturedShip, HailAction, StellarSetString,
} from "../nova_plugin/encounters/index.js";
import { EscortAction, FighterRefund } from "../nova_plugin/escorts/index.js";
import {
    AbortedMission, AcceptedMission, MissionSetString, NebulaExplored,
    RefusedMission,
} from "../nova_plugin/missions/index.js";
import { canonicalDesyncHash, DesyncDump, RollbackLogEntry, SpeedVote, STATE_HASH_INTERVAL, wrapRollbackMessage, DataDeclaration } from "./rollback_protocol.js";
import { InputRefusedNotice, JoinRequestPace, relayServer, requestCatchUp, subscribeRollbackMessages } from "./rollback_messages.js";
import { encodedEntityStamps, restampEncodedEntity } from "./peer_identity.js";
import { fleetAmong } from "./captured_fleet.js";
import { roomCouldMint, withFreshIds } from "./reentry_ids.js";
import { coldWeapons, WeaponsState, WeaponsStateComponent } from '../nova_plugin/ship/index.js';
import {
    AnalogControlState, AUTOPILOT_CANCEL_ACTIONS, AutopilotComponent, ControlledByComponent, PEER_LOCAL_COMPONENTS,
} from '../nova_plugin/player/index.js';
import { EncodedSimulationBridgeEvent } from "./simulation_bridge_events.js";
import {
    SimulationBridgeHostApi, SimulationHashes, SimulationPerfCounters,
    SimulationStatus, StepResult,
} from "./simulation_bridge_api.js";
import { SimulationFrame } from "./simulation_frame.js";
import {
    NO_ROOM, NOT_LET_IN, SimulationCore, SimulationCoreFactory, SimulationTimeline,
} from "./simulation_core.js";
import { Convictions, DID_NOT_AGREE } from "./convictions.js";
import type { CoreDifference } from "../rust_engine/comparing_core.js";
import { GuardedCore } from "./guarded_core.js";
import { assertUnplayed, TypeScriptCore } from "./typescript_core.js";
import { RoomClock } from "./room_clock.js";
import { MAX_LEAD_MS, SendLead } from "./send_lead.js";
import { SIMULATION_STEP_MS } from "../nova_plugin/make_system.js";
import { SETTLE_WINDOW_MS } from "./rollback_relay.js";
import { inputThroughWire } from "./wire_schemas.js";
import { takeTickInputs } from "./tick_inputs.js";
import {
    decodeDirectInputs, DIRECT_INPUTS_MAX_BYTES, DirectInputLink, encodeDirectInputs,
    mayGoDirect, sameInputs,
} from "./direct_inputs.js";


/**
 * ...and publish a checkpoint's hash once it is this many 1x ticks old
 * (scaled by the room's active speed so the ~500 ms wall-clock settle
 * window stays the same at 2x, R1 #371): past any realistic rollback
 * depth, so the hashed state is settled. (Rollbacks that do cross a
 * pending checkpoint recompute its hash during resimulation.)
 */
const STATE_HASH_SETTLE_TICKS = 30;
/**
 * Rollback snapshot ring capacity: 3 seconds at the fastest room speed
 * (2x = 120 ticks/s -> 360 ticks; 6 seconds at 1x). See
 * MAX_UNCONFIRMED_TICKS for what it has to hold.
 */
export const ROLLBACK_HISTORY_CAPACITY = 360;
/**
 * How far the local tick may run past the relay-confirmed tick
 * ({@link SimulationBridgeHost.confirmedThrough}) before step() holds.
 * A record that arrives later still lands at or after the confirmed
 * tick + 1, so rolling back to it needs the ring to reach back that
 * far: the ring's ticks less a margin.
 *
 * A hold freezes the player's own ship, so a healthy peer must never meet
 * it. At 2x, the most ticks a second, the local tick runs ahead of the
 * confirmed one by the send-ahead lead (MAX_LEAD_MS, 36), the settle window
 * (SETTLE_WINDOW_MS, 120) and a tickSync interval (30): at most 186. The
 * other 134 are for the room's traffic to stall in: 1.1 s at 2x, and
 * 3.8 s at 1x, where the same three come to 93. (What a record of this
 * peer's own still on its way holds back is less: its tick was at most one
 * lead ahead of the clock.) A peer whose traffic stalls for longer pauses
 * instead of stepping into ticks it could never correct.
 */
export const MAX_UNCONFIRMED_TICKS = 320;
/**
 * A record of this peer's that the relay has not echoed although its
 * settled tick went this far past the record's never reached the room's
 * log (the relay echoes every record it logs): this peer applied an
 * input the room does not have, so it resyncs.
 */
const ECHO_TIMEOUT_TICKS = 600;
/** A direct copy stamped further ahead of this world's tick than this is
 * dropped: no honest sender leads by that much, and it would sit in the
 * timeline until the tick came. */
const DIRECT_MAX_AHEAD_TICKS = 120;
/** One player's direct copies waiting to be looked at, and its provisional
 * records, at once (each player has its own count, so one that floods takes
 * nothing from the others); more than this and the relay's copies will do. */
const DIRECT_MAX_BUFFERED_PER_PEER = 128;
/**
 * A player whose direct copies are replaced or withdrawn more than
 * DIRECT_CHANGED_LIMIT times in DIRECT_CHANGED_WINDOW_MS has its direct
 * copies ignored for DIRECT_IGNORED_MS: each one costs this world a rollback,
 * and the relay's copies carry that player meanwhile. (An honest player gets
 * there with a socket that stalls past the settle window; it loses nothing
 * but the shortcut, for a while.)
 */
const DIRECT_CHANGED_LIMIT = 5;
const DIRECT_CHANGED_WINDOW_MS = 5000;
const DIRECT_IGNORED_MS = 15_000;
/** Minimum time between automatic desync recoveries. */
const RESYNC_COOLDOWN_MS = 10_000;
/**
 * Reconstruction traffic is heavy (a baseline snapshot is megabytes)
 * and mobile links are slow: give a join (a system entry's, a resync's) a
 * generous window, and keep retrying the whole reconstruction — a peer that gives up plays on
 * a forked timeline, reporting mismatched hashes forever (the Android
 * incident: three timed-out resyncs, seventeen convictions).
 */
const RESYNC_JOIN_TIMEOUT_MS = 20_000;
const RESYNC_RETRY_MS = 3_000;
/** How long a join waits for a server to show up at all, before the peer
 * plays on alone. */
const OFFLINE_JOIN_TIMEOUT_MS = 5_000;
const RESYNC_MAX_ATTEMPTS = 8;
/**
 * A system entry gives up sooner than a resync, after about a minute: its
 * player looks at a black screen the whole time and has no game yet to keep
 * (a dead socket is replaced within seconds, and this peer's requests then
 * go over the new one).
 */
const JOIN_MAX_ATTEMPTS = 3;
/**
 * Staging an insertion record loads game data over the network on
 * browser peers; a single failed fetch must not silently drop the
 * record — a peer missing one entity diverges permanently (the other
 * half of the Android incident: one dropped ship insertion).
 */
const STAGING_MAX_ATTEMPTS = 5;
const STAGING_RETRY_MS = 1_000;
/**
 * Reconstruction fast-forward yields a macrotask every this many
 * ticks, so a worker mid-rebuild keeps receiving room traffic (and
 * the clock estimate stays live) instead of blocking for the whole
 * replay.
 */
const FAST_FORWARD_YIELD_TICKS = 120;
/**
 * The entry catch-up (catchUpToRoomClock) steps live ticks in chunks
 * of this many, yielding a macrotask between chunks so the worker keeps
 * servicing room traffic (tickSyncs, relayed records) while it runs.
 */
const CATCH_UP_CHUNK_TICKS = 30;
/**
 * The clock moves while the catch-up steps (a tick costs real time), so
 * it re-targets: at most this many passes, each closing the gap the
 * previous one left behind.
 */
const CATCH_UP_PASSES = 4;
/**
 * How often, at most, this peer measures its round trip to the relay
 * (probeRoundTrip). Asked as tickSyncs arrive,
 * four a second, so every other one.
 */
const PROBE_INTERVAL_MS = 400;
/**
 * What a record's way to the relay may take longer than the measured round
 * trip (earliestStamp): the jitter of an ordinary connection, and a frame.
 */
const TRIP_MARGIN_MS = 100;
/** A probe unanswered this long was lost with its connection. */
const PROBE_TIMEOUT_MS = 10_000;
/**
 * The largest step batch that is not a catch-up, in ms: what the frame pump
 * owes at most for a slow frame (MAX_CATCHUP_STEPS).
 */
const ORDINARY_BATCH_MS = 6 * SIMULATION_STEP_MS;
/**
 * How far the relay's settled tick may fall short of keeping pace with its
 * clock between two window readings and the later one still count as steady
 * (noteOpenTicks): the ticks either reading may round by. Readings closer
 * together than this say nothing either way.
 */
const OPEN_READING_SLACK_TICKS = 2;

/**
 * How long a re-entry's re-insertion waits for this peer's OLD copy of an
 * entity to leave the room (#354): the relay authors removePeer for the
 * old uuid when the server notices the old socket is gone — at once for a
 * clean close, within its keepalive (two 30 s timeouts,
 * socket_channel_server.ts) for a connection that died half-open. 90 s
 * covers that with margin; past it the entity is given up, loudly.
 */
const REINSERTION_HOLD_MS = 90_000;
/** Staging attempts for one re-insertion batch before it is given up. */
const REINSERTION_MAX_ATTEMPTS = 5;
/**
 * How many times a refusal notice may send this peer back through a
 * re-entry (#354, handleRefusal) before it stops and reports the failure.
 * A re-entry under the right identity is refused zero times; a refusal
 * that keeps coming back means this peer's identity itself is wrong, and
 * looping would never end.
 */
const MAX_REFUSAL_REENTRIES = 3;
/**
 * How long a refusal naming an identity this host has never held waits for
 * that identity to be forwarded (it is normally milliseconds behind the
 * socket) before the failure is reported (#354, handleRefusal). A resync
 * waits as long for the id of a new connection (identityLearned).
 */
const IDENTITY_GRACE_MS = 5_000;
/** How often identityLearned looks for it. */
const IDENTITY_POLL_MS = 20;

/**
 * One of this peer's own entities, captured for a re-entry (#354): its
 * insertion-record encoding, and whether it is part of this peer's FLEET
 * — its player ship, escorts and their fighters (peer_departure.ts), what
 * a departure removes and a re-entry always brings back — rather than
 * another ship it owned, which a departure merely disowns.
 */
interface CapturedEntity {
    entity: EncodedEntity;
    fleet: boolean;
    /** This world's time as it was captured. */
    leftAt?: number;
    /** The room timeline this host was on then (rollback_relay.ts
     * `timeline`). */
    timeline?: string;
}
/** A captured entity waiting to be put back (scheduleReinsertions). */
interface Reinsertion extends CapturedEntity {
    attempts: number;
}
/** The player's own ship that an input is an order to: an escort released,
 * sold or upgraded, or the carrier a lost fighter's round goes back to. No
 * world has the ship while it waits to go back into the room, so the order
 * would be lost. */
function orderedShip(input: SimulationInput): string | undefined {
    return input.kind === 'escortAction' ? input.action.target
        : input.kind === 'refundFighter' ? input.refund.carrier : undefined;
}
/** `order`, to `ship`. */
function orderTo(order: SimulationInput, ship: string): SimulationInput {
    return order.kind === 'escortAction'
        ? { ...order, action: { ...order.action, target: ship } }
        : order.kind === 'refundFighter'
            ? { ...order, refund: { ...order.refund, carrier: ship } } : order;
}
/** What goes in together: each under `uuid`, captured under `captured`;
 * `restarted` when the room is not the one it was captured in. */
type ReinsertionBatch = { captured: string, uuid: string,
    entity: EncodedEntity, restarted?: { leftAt?: number } }[];
/** How many rollback-machinery events the black-box ring retains. */
const ROLLBACK_LOG_CAPACITY = 64;
/**
 * Maximum estimated serialized size for a desyncDump message. Kept comfortably
 * below the 16 MiB WebSocket payload limit (socket_channel_server.ts) so large
 * battles with thousands of projectiles never trigger a 1009 disconnect.
 */
const DESYNC_DUMP_MAX_BYTES = 10 * 1024 * 1024;
/** Entity count above which desyncDump caps checkpoint history to recent ticks. */
const DESYNC_DUMP_HEAVY_ENTITY_THRESHOLD = 500;
/** Max checkpoints kept in a desyncDump for heavy battles (> 500 entities). */
const DESYNC_DUMP_HEAVY_MAX_CHECKPOINTS = 6;

function estimateJsonBytes(value: unknown, limit: number): number {
    if (value === null || value === undefined) {
        return 4;
    }
    switch (typeof value) {
        case 'boolean':
            return value ? 4 : 5;
        case 'number':
            return 12;
        case 'string':
            return value.length + 2;
        case 'object': {
            if (Array.isArray(value)) {
                let bytes = 2;
                for (let i = 0; i < value.length; i++) {
                    bytes += estimateJsonBytes(value[i], limit - bytes) + 1;
                    if (bytes > limit) {
                        return bytes;
                    }
                }
                return bytes;
            }
            let bytes = 2;
            const obj = value as Record<string, unknown>;
            for (const key in obj) {
                if (!Object.prototype.hasOwnProperty.call(obj, key)) {
                    continue;
                }
                const v = obj[key];
                if (v === undefined) {
                    continue;
                }
                bytes += key.length + 4 + estimateJsonBytes(v, limit - bytes);
                if (bytes > limit) {
                    return bytes;
                }
            }
            return bytes;
        }
        default:
            return 8;
    }
}

/** A monotonic wall clock for the perf counters (worker, main thread and
 * node alike). Telemetry only: never read by the simulation. */
/** A record's name among all players' records, when it has one. */
function directKey({ peerId, seq }: InputRecord): string | undefined {
    return peerId !== undefined && seq !== undefined
        ? `${peerId} ${seq}` : undefined;
}

function perfNow(): number {
    return globalThis.performance?.now() ?? Date.now();
}

type PerfWindow = Omit<SimulationPerfCounters, 'windowMs'>
    & { startedAt: number };

function emptyPerfWindow(startedAt: number): PerfWindow {
    return {
        startedAt, stepCalls: 0, ticks: 0, stepMs: 0, stepCallMaxMs: 0,
        snapshotCalls: 0, snapshotMs: 0, snapshotMaxMs: 0,
        rollbacks: 0, rollbackDepthSum: 0, rollbackMaxDepth: 0,
        // (No prototype: an event name is only ever a count.)
        events: Object.create(null) as Record<string, number>,
    };
}

/** The keys that do something for as long as they are down: each leaves a mark
 * on the ship (a weapon's `firing`, its turning, its thrust) that only the
 * ship's controls take off again. */
const LASTING_ACTIONS: readonly ControlAction[] = ['accelerate', 'reverse',
    'turnLeft', 'turnRight', 'pointTo', 'afterburner', 'firePrimary',
    'fireSecondary', 'hyperjump'];

/** Whether the steering of the player's ship is all that `inputs` holds. */
function onlySteering(inputs: readonly SimulationInput[]): boolean {
    return inputs.every(({ kind }) => kind === 'control'
        || kind === 'analogControl' || kind === 'setTurretAim');
}

/**
 * `inputs` in their order, the steering in records of its own: an action the
 * room puts off (keepOrderAfter) then takes no steering with it. The relay
 * logs both on one tick, in this order, when it moves them.
 */
function apartFromSteering(inputs: SimulationInput[]): SimulationInput[][] {
    const parts: SimulationInput[][] = [];
    for (const input of inputs) {
        const last = parts.at(-1);
        if (last && onlySteering(last) === onlySteering([input])) {
            last.push(input);
        } else {
            parts.push([input]);
        }
    }
    return parts;
}

export class SimulationBridgeHost implements SimulationBridgeHostApi {
    private queuedEvents: EncodedSimulationBridgeEvent[] = [];
    /**
     * Events for step ticks at or below this have been flushed to the
     * display (snapshot() advances it). An emission during the
     * RE-execution of such a tick — rollback resimulation — would be a
     * duplicate of an event the display already received, so it is
     * dropped. Forward execution only ever steps ticks above this
     * (snapshot() sets it to the tick already stepped and flushed), so
     * nothing is ever dropped on the live path and forward behaviour
     * is unchanged.
     */
    private eventsForwardedThrough = -1;
    /** The simulation (simulation_core.ts). */
    private core: SimulationCore;
    /** Its ticks and the records on them. */
    private get rollback(): SimulationTimeline {
        return this.core;
    }
    /** Makes the core that takes over when `core` cannot go on. */
    private readonly makeStandardCore: () => SimulationCore;
    /** Throws if a core has played on the world for that. */
    private readonly checkOwnWorld: () => void;
    private onStandardCore: boolean;
    /** Why the core this host started with could not go on, once it could not
     * (leaveCore): the rest of the session is played on the standard one. */
    coreRefusal?: string;
    /** Whether a frame has said that it is (SimulationFrame.engineLeft). */
    private toldBack = false;
    /** When that was (Date.now), until the room is joined again on the
     * standard one. */
    private recoveringSince?: number;
    /** What the display still has from the core before this one. */
    private leftOnDisplay?: string[];
    private communicator?: Communicator;
    /** Inputs that apply at the next stepped tick (or, for what
     * takeTickInputs holds back, a later one). */
    private pendingInputs: SimulationInput[] = [];
    /**
     * The tick of this peer's latest record on the current timeline.
     * Records never go on an earlier tick than the one before them
     * (authored order), and what takeTickInputs held back from a record
     * goes on a LATER tick than that record — even while catching up,
     * when the room clock that stamps records stands still for a whole
     * burst of steps. Only a held-back remainder is bumped, so the bump
     * cannot become a lasting lead over the clock: see step().
     */
    private lastRecordTick = -Infinity;
    /** The latest tick the relay has logged a record of this peer's at: it
     * logs none of the later ones before it (rollback_relay.ts
     * lastRecordTicks). */
    private lastLoggedTick = -Infinity;
    /** Whether the last takeTickInputs held inputs back: the next record
     * carries what it held back. */
    private holdingBack = false;
    /**
     * During the entry catch-up, the tick it is stepping to: inputs are
     * stamped no earlier, where they reach the relay in time. The room
     * clock's next tick, where a catch-up stamps them otherwise, is a round
     * trip too early, so the relay retimed every arrival's own insertion
     * and the ship was rolled back just after it appeared.
     */
    private entryTarget = -Infinity;
    /**
     * Remote peers' input records, relayed by the server. Buffered
     * here until per-peer input application lands (Phase 3 step 3).
     */
    private remoteInputs: InputRecord[] = [];
    /** Bumped whenever remoteInputs is cleared, so in-flight staged
     * records from before the clear discard themselves. */
    private remoteInputsGeneration = 0;
    /**
     * The room's clock: the server's canonical tick from its periodic
     * tickSync, and when it arrived — extrapolated between syncs.
     */
    private roomClock: RoomClock;
    /** When the round-trip probe in flight was sent, if one is, and when
     * the last one was. */
    private probeSentAt?: number;
    private lastProbeAt = -Infinity;
    /** This peer's latest Caps Lock / in-space speed vote (#371). */
    private localSpeedVote?: { wantFast: boolean, inSpace: boolean };
    /** Which socket uuid last published `localSpeedVote` (re-sent on reconnect). */
    private speedVoteSentForPeer?: string;
    /** World hashes at checkpoint ticks, awaiting settling. */
    private checkpointHashes = new Map<number, string>();
    /** Recent rollback-machinery events, for desync dumps. */
    private rollbackLog: RollbackLogEntry[] = [];
    /** Every rollback event logged, tallied by name (status()). */
    private rollbackEventCounts = new Map<string, number>();
    /** Cumulative rollback depth counters (diagnostics / E2E measurements). */
    private rollbackCount = 0;
    private rollbackDepthSum = 0;
    private rollbackMaxDepth = 0;
    /**
     * The performance telemetry window (perfCounters()): wall-clock cost
     * of step() / snapshot() and the rollback activity since the last
     * read. Measured on the side, never read by the simulation.
     */
    private perf = emptyPerfWindow(perfNow());
    /** Sequence numbers for published records, so a relay echo of a
     * retimed record can name which local application to move. */
    private nextSeq = 0;
    /** Where each published record was applied locally, by seq. */
    private sentRecords = new Map<number, number>();
    /** step() is holding at the confirmed tick's limit (logged once per
     * hold). */
    private holdingForRelay = false;
    /**
     * THE RELAY-CONFIRMED TICK (the 2026-11-27 nova:129 desyncs): the
     * latest SETTLED tick of the relay's — in a tickSync or a catch-up
     * reply — this peer has received. The relay logs every record AFTER
     * its settled tick and forwards it at once on the same ordered
     * channel, so once a reading of R has arrived, every record for a tick
     * at or before R has arrived before it. That makes R the horizon of
     * what this peer KNOWS about the room, where the wall-clock pacing
     * only says where the room probably is. (The relay's clock itself,
     * the same messages' `tick`, confirms nothing: records for ticks up to
     * a settle window behind it may still come.)
     *
     * Undefined until this peer joins a room (offline play), and in one
     * whose relay runs no clock (the in-process specs drive theirs by hand,
     * rollback_protocol.ts `unclocked`) until a tickSync comes.
     */
    private relayConfirmedTick?: number;
    /** How far behind its clock the relay still logs records, in ticks, as
     * of its last reading, no wider than a steady one (noteOpenTicks). */
    private openTicks = 0;
    /** The relay's last clock and settled tick, for noteOpenTicks. */
    private lastOpenReading?: { tick: number, settled: number };
    /** The last reading taken while the settled tick kept pace. */
    private steadyOpenTicks?: number;
    /** Relayed records still staging (integrateStaged): delivered, but not
     * yet integrated — they hold the confirmed tick below their own. By
     * the remoteInputsGeneration they were delivered in: a record from
     * before a clear discards itself and holds nothing. */
    private stagingRecords = new Map<InputRecord, number>();
    /**
     * This peer's published records the relay has not echoed back yet,
     * by seq: the tick each was applied at here. The relay echoes every
     * record it logs to its sender (a retimed one at its new tick), so an
     * entry here is a record whose final tick this peer does not know —
     * an uplink stall delays it, and the relay may yet retime it.
     */
    private unconfirmedRecords = new Map<number, number>();
    /** The other players' direct connections (direct_inputs.ts), if any. */
    private readonly directLink?: DirectInputLink;
    /** Direct copies received and not yet looked at (integrateDirect). */
    private directInputs: InputRecord[] = [];
    /** How many of directInputs, and of provisional, each player has. */
    private directWaiting = new Map<string, number>();
    private provisionalCount = new Map<string, number>();
    /** When each player's direct copies were lately replaced or withdrawn,
     * and until when its copies are ignored for it (DIRECT_CHANGED_LIMIT). */
    private directChanged = new Map<string, { at: number[], ignoredUntil: number }>();
    /**
     * PROVISIONAL records: other players' records that came directly and are
     * applied here, and whose copy from the relay has not come yet
     * (integrateRemoteInputs has the rule). By peer and seq; `at` is when the
     * direct copy came.
     */
    private provisional = new Map<string, { record: InputRecord, at: number }>();
    /** The other players' records the relay has delivered, by peer and seq,
     * as far back as this world can roll: a direct copy of one of them is
     * dropped. */
    private relayed = new Map<string, number>();
    private relayedPrunedAt = -Infinity;
    /** How much sooner the direct copies came than the relay's, of those
     * that were confirmed since the last status(). */
    private directGain = { count: 0, sumMs: 0 };
    /** What the last catch-up held of this peer's own records: those of its
     * log, by seq and tick, and all through its baseline's tick. */
    private caughtUpOwn = { through: -Infinity, records: new Set<string>() };
    /** The reconstruction under way (joinRoom, or a resync with all its
     * attempts), as its joinRequests name it. This peer publishes nothing
     * while it runs, so the reply to any of its requests will do, however
     * late; one to an earlier reconstruction will not. */
    private reconstruction?: string;
    /** Tick of the last uploaded dump, for deduping the relay's
     * request fallback against our own unprompted push. */
    private lastDumpTick = -Infinity;
    /** Desync notifications received (own divergence or another peer's). */
    desyncCount = 0;
    private lastJoinSucceeded?: boolean;
    private resyncing = false;
    /**
     * The worker's own joinRoom while it runs (#333). A reconstruction
     * like a resync's, but it used to run outside the `resyncing` guard:
     * a staging failure mid-join forced a resync that restored genesis
     * and swapped `this.rollback` under the join's fast-forward. A resync
     * now waits for it before touching the world.
     */
    private joinInFlight?: Promise<boolean>;
    /**
     * TERMINAL (#333, ruling admin1): a resync ran out of attempts. The
     * world is a genesis reconstruction with no player in it, and nothing
     * here can be trusted again, so the host freezes for good: step() and
     * every input are no-ops, no further resync runs, and snapshot()
     * sends no state — the display keeps the last real frame it got. The
     * client is told once, on the next frame ({@link SimulationFrame.
     * resyncFailed}), saves, and offers a page reload.
     *
     * The same terminal state ends a failed IDENTITY recovery (#354,
     * giveUpIdentityRecovery): a room that keeps refusing this peer's
     * fleet under the identity it has is a session that cannot be
     * recovered either. One give-up mechanism, entered through
     * failTerminally from both.
     */
    private resyncFailed = false;
    /** Whether a snapshot has already carried `resyncFailed`. */
    private resyncFailureReported = false;
    /**
     * ============================================================
     * Identity (#354): ownership follows the CURRENT connection
     * ============================================================
     * The server assigns a peer uuid per socket, so a reconnect hands
     * this peer a NEW one mid-game (communicator_client.ts identity,
     * forwarded to a browser worker by worker_room_communicator.ts).
     * Every entity it owns is still stamped with the old one, and the
     * room — which stamps every record with the socket it arrived on —
     * would refuse each of them as somebody else's. So on a change the
     * host RE-ENTERS (reenter): it captures its own fleet from the
     * timeline it was on, rebuilds the world from the room (a resync,
     * under the new id) and re-inserts the fleet, re-stamped, as
     * ordinary insertion records every peer and the archive apply alike.
     *
     * `ownPeerIds` is every id this peer has held: what its entities
     * may still be stamped with. `actingPeerId` is the one it last
     * acted under.
     */
    private ownPeerIds = new Set<string>();
    private actingPeerId?: string;
    /** Own entities waiting to be re-inserted after a re-entry's
     * rejoin, by uuid, in insertion order (player ships first). */
    private reinsertions = new Map<string, Reinsertion>();
    /** The last batch put in the input queue, by the uuid each goes in
     * under: what a re-entry takes back if it is still there (reenter). */
    private queuedReinsertions = new Map<string,
        { captured: string, pending: Reinsertion }>();
    /** The fresh id of each id of the old room's that the fleet waiting in
     * `reinsertions` holds, when the room started over (reentry_ids.ts).
     * Kept until the whole fleet is in, so a retry, or a member that goes
     * in later, uses the same ones. */
    private freshIds = new Map<string, string>();
    /** For each id a ship was captured under, the one it was put into the
     * input queue under instead: what the client means by the old one until
     * it is shown the new one. Forgotten then, or once the player has another
     * ship of the old number (forgetReused): an order given to the wrong ship
     * can't be undone, so one that comes too late for this is lost. */
    private readonly renamed = new Map<string, string>();
    /** What the client asked of ships that wait in `reinsertions`: it goes
     * into the input queue behind them (freedOrders). */
    private heldOrders: SimulationInput[] = [];
    /** The timeline (rollback_relay.ts) of the room last joined. */
    private roomTimeline?: string;
    /** Uuids of insertions the room told this peer it refused
     * (handleRefusal): never in the room, so their absence from it is no
     * verdict on them. */
    private refusedInsertions = new Set<string>();
    /**
     * ============================================================
     * Un-destroyed return (#354, the maintainer's ruling 2)
     * ============================================================
     * "Player and escorts return un-destroyed if they were somehow
     * destroyed after the player disconnected." The room's half of that
     * needs nothing here: whatever the room does to the old connection's
     * copy while this peer is away (a destruction included) never reaches
     * this world, so the re-entry's capture still has the ship, and puts
     * it back. THIS world's half: while disconnected it plays on alone,
     * and a fleet ship it sees die then (on inputs and predictions the
     * room never confirmed) would be missing from that capture. So the
     * fleet is captured again the moment the connection drops, every
     * fleet ship that dies from then on is noted, and the re-entry
     * restores those from the disconnect-time capture. A ship destroyed
     * BEFORE the disconnect is in neither capture and stays destroyed.
     * One that was still on its way in at the drop (a re-entry's fleet, a
     * lift-off) is captured as it goes in (noteInsertedSinceDrop).
     * (Player ships never leave the world on death — they respawn,
     * death_plugin.ts PlayerDeathSystem — so in practice this is the
     * escorts and the fighters.)
     */
    private disconnectFleet?: Map<string, CapturedEntity>;
    private diedSinceDisconnect = new Set<string>();
    private wasConnected = false;
    /** The id this peer had on the connection it lost last. */
    private lostPeerId?: string;
    /** The id of the connection the room last answered a joinRequest on;
     * undefined if this peer had not learned it (identityLearned). */
    private answeredAs?: string;
    /** What the client has taken out of the world (removeEntity) and not put
     * back: a re-entry must not either. The removal may still be on its way,
     * or have been refused (a copy under an old id). */
    private takenOut = new Set<string>();
    /** Keeps joinRequests apart while a connection comes and goes. */
    private readonly joinPace = new JoinRequestPace();
    private reinsertionInFlight = false;
    /** How long this re-entry has waited for the room to let go of the old
     * connection's ships, as of `tick`: in the room's ticks at the speed they
     * ran at, so that neither 2x nor a page that stood still for a while (and
     * has yet to hear what the room did meanwhile) cuts it short. */
    private oldConnectionHeld = { ms: 0, tick: -Infinity };
    /** What the player holds down, as the page has told this host: the keys
     * and the joystick. For a ship that is put back (tellHeldControls). */
    private readonly held = new Map<ControlAction, 'start' | 'repeat'>();
    private heldStick?: AnalogControlState;
    /** The player's ship that was put back, and has not been told these yet. */
    private owedControls?: string;
    /** The identity changed while a resync was running: run another once
     * it ends, so the rejoin happens under the new id. */
    private resyncAgain = false;
    /** This peer's fleet as it stood when the last resync began: what an
     * identity change mid-resync re-inserts (the world being rebuilt
     * holds nothing worth capturing). */
    private preResyncFleet?: Map<string, CapturedEntity>;
    /** This world's time as the last resync abandoned it. */
    private preResyncTime?: number;
    /** Re-entries a refusal notice has caused (handleRefusal). */
    private refusalReentries = 0;
    /** A refusal named an identity this host has not (yet) learned. */
    private unknownIdentity?: { peer: string, since: number };
    private identityRecoveryFailed = false;
    // protected so failure-path tests can observe whether a resync proceeded
    // (a proceeding resync refreshes this; a cooldown no-op leaves it).
    protected lastResyncTime = -Infinity;

    private readonly convictions: Convictions;
    private readonly onLeftConvicted?: (report: CoreDifference) => void;
    /** Where the last resync ended: what the room says of an earlier tick is
     * of the timeline before it. */
    private rebuiltTick = -Infinity;

    private readonly resyncCooldownMs: number;
    private readonly resyncJoinTimeoutMs: number;
    private readonly resyncRetryMs: number;
    private readonly resyncMaxAttempts: number;
    private readonly stagingMaxAttempts: number;
    private readonly stagingRetryMs: number;
    private readonly identityGraceMs: number;

    private readonly dataDeclaration?: DataDeclaration;
    /**
     * Why the relay refused this peer's last join (its wire schema, or
     * bring-your-own data that differs from the room's), if it did. The
     * browser worker reports it to the page.
     */
    joinRefusal?: string;

    constructor(
        world: World,
        simulationGameData: SimulationGameDataInterface,
        { resyncCooldownMs = RESYNC_COOLDOWN_MS,
            resyncJoinTimeoutMs = RESYNC_JOIN_TIMEOUT_MS,
            resyncRetryMs = RESYNC_RETRY_MS,
            resyncMaxAttempts = RESYNC_MAX_ATTEMPTS,
            stagingMaxAttempts = STAGING_MAX_ATTEMPTS,
            stagingRetryMs = STAGING_RETRY_MS,
            identityGraceMs = IDENTITY_GRACE_MS,
            initialSpeedVote,
            packProjectiles = true,
            initialLeadMs,
            directLink,
            dataDeclaration,
            makeCore, convictions = new Convictions(), onLeftConvicted }: {
                resyncCooldownMs?: number,
                resyncJoinTimeoutMs?: number,
                resyncRetryMs?: number,
                resyncMaxAttempts?: number,
                stagingMaxAttempts?: number,
                stagingRetryMs?: number,
                identityGraceMs?: number,
                initialSpeedVote?: SpeedVote,
                packProjectiles?: boolean,
                /** The send-ahead lead this peer last ran at, in an
                 * earlier system (leadMs): where this one starts. */
                initialLeadMs?: number,
                /** Direct connections to the other players, when the player
                 * has turned them on (#420). */
                directLink?: DirectInputLink,
                /**
                 * This peer's game data (bring-your-own data,
                 * docs/byo_data.md), declared on every joinRequest so
                 * the relay can keep a room to one data set. Omitted:
                 * the server's files.
                 */
                dataDeclaration?: DataDeclaration,
                /**
                 * Another engine than the TypeScript one on `world`. Such a
                 * core leaves `world` at its genesis: it is what the host
                 * goes on with if the core cannot (leaveCore). Only for a
                 * world in a room (SimulationCoreFactory).
                 */
                makeCore?: SimulationCoreFactory,
                /** With `makeCore`: what the rooms before this one found its
                 * engine to have played otherwise (leaveIfConvictedAgain), and
                 * who is told if it is left for that. */
                convictions?: Convictions,
                onLeftConvicted?: (report: CoreDifference) => void,
            } = {},
    ) {
        this.dataDeclaration = dataDeclaration;
        this.directLink = directLink;
        this.roomClock = new RoomClock(new SendLead(initialLeadMs));
        this.identityGraceMs = identityGraceMs;
        this.convictions = convictions;
        this.onLeftConvicted = onLeftConvicted;
        this.resyncCooldownMs = resyncCooldownMs;
        this.resyncJoinTimeoutMs = resyncJoinTimeoutMs;
        this.resyncRetryMs = resyncRetryMs;
        this.resyncMaxAttempts = resyncMaxAttempts;
        this.stagingMaxAttempts = stagingMaxAttempts;
        this.stagingRetryMs = stagingRetryMs;
        if (initialSpeedVote) {
            this.localSpeedVote = {
                wantFast: initialSpeedVote.wantFast,
                inSpace: initialSpeedVote.inSpace,
            };
        }
        const coreOptions = {
            // Enough for netcode rollback margins and short
            // novaSim.rewind time travel.
            capacity: ROLLBACK_HISTORY_CAPACITY,
            packProjectiles,
            listener: {
                // Rollback resimulation re-executes ticks whose events the
                // display already received: forwarding a re-emission would
                // deliver it twice (the double-explosion / double-sound
                // class of bug). Corrections to already-displayed ticks
                // reach the display as state (the delta stream snaps),
                // never as replayed events.
                wantsEvents: (tick: number | undefined) =>
                    tick === undefined || tick > this.eventsForwardedThrough,
                event: (event: EncodedSimulationBridgeEvent) => {
                    this.queuedEvents.push(event);
                },
                died: (uuids: string[]) => this.noteDeaths(uuids),
                checkpoint: (tick: number, hash: string) => {
                    this.checkpointHashes.set(tick, hash);
                },
            },
        };
        this.makeStandardCore = () =>
            new TypeScriptCore(world, simulationGameData, coreOptions);
        const communicator = world.resources.get(CommunicatorResource);
        this.communicator = communicator;
        if (makeCore && !communicator) {
            throw new Error('Without a room, only the standard simulation core '
                + 'will do: another could not be replaced if it cannot go on');
        }
        this.onStandardCore = !makeCore;
        this.checkOwnWorld = () => assertUnplayed(world);
        this.core = makeCore ? new GuardedCore(makeCore, coreOptions, () => this.ownPeerIds) : this.makeStandardCore();
        if (makeCore) {
            this.checkOwnWorld();
        }
        this.eventsForwardedThrough = this.rollback.tick;
        // Receive relayed rollback-protocol messages from the room.
        if (communicator) {
            subscribeRollbackMessages(communicator, {
                inputs: record => this.integrateStaged(record),
                tickSync: (tick, settled) => {
                    this.noteOpenTicks(tick, settled);
                    this.roomClock.sync(tick);
                    this.noteSettled(settled, true);
                    this.probeRoundTrip();
                },
                inputLog: records => {
                    if (records.length === 0) {
                        this.noteProbeReply();
                    }
                    for (const record of records) {
                        this.integrateStaged(record);
                    }
                },
                desync: (tick, hashes, canonical) =>
                    this.handleDesync(tick, hashes, canonical),
                desyncDumpRequest: () => this.sendDesyncDump(),
                inputRefused: notice => this.handleRefusal(notice),
                roomSpeed: notice => {
                    // (RoomClock.noteSpeed: a tally that changed nothing
                    // else is a sync; a switch keeps the syncs it can.)
                    this.roomClock.noteSpeed({
                        speed: notice.speed,
                        atTick: notice.atTick,
                        fastVotes: notice.fastVotes,
                        totalVoters: notice.totalVoters,
                    }, notice.tick);
                },
            });
            // Direct copies have a path of their own: only what the server
            // sent is a room message (rollback_messages.ts).
            directLink?.received.subscribe(({ source, bytes }) =>
                this.receiveDirect(source, bytes));
            // The identity this host starts under: no re-entry for it.
            this.noteIdentity();
            communicator.connected.subscribe(
                connected => this.noteConnected(connected));
        }
    }

    private noteDeaths(uuids: string[]) {
        if (!this.disconnectFleet || this.resyncing) {
            return;
        }
        for (const uuid of uuids) {
            if (this.disconnectFleet.get(uuid)?.fleet) {
                this.diedSinceDisconnect.add(uuid);
            }
        }
    }

    /**
     * The core cannot go on (SimulationCore.refusal): this peer goes back into
     * the room it is in on the standard core, by a resync, whose restoreGenesis
     * changes the cores. The room has the input that was refused, and all the
     * others. False while the core can go on.
     */
    private leaveCore(): boolean {
        if (this.core.refusal === undefined) {
            return false;
        }
        // Whatever the cooldown says: there is no playing on.
        void this.resync(true);
        return true;
    }

    /**
     * Everything that changes the simulation goes through tick-stamped
     * input records: schedule() queues an input for the next stepped
     * tick, where the rollback driver records and applies it. This is
     * the same path resimulation replays.
     *
     * The one choke point for this peer's own inputs, so the one place
     * they are checked (#295): every input runs the wire's own codec
     * (wire_schemas.ts inputThroughWire) BEFORE it is applied or
     * published. The authoring host's records never cross the receiving
     * codecs, so an input the wire refuses used to apply here while the
     * room never saw it — the sender's socket throws on it (drops it in
     * production, #272) or the relay's decode drops it — a
     * self-inflicted desync the relay convicts (#270, the e2e 'stop'
     * control). Refused per input, with a warning naming its kind; the
     * rest of the tick's inputs are unaffected. An admitted input is
     * scheduled as the wire hands it back, so this timeline applies
     * exactly what every other peer's does.
     */
    private schedule(input: SimulationInput) {
        if (this.resyncFailed) {
            // Frozen for good (#333): nothing is applied or published.
            return;
        }
        const received = inputThroughWire(input);
        if (isLeft(received)) {
            const kind = String((input as { kind?: unknown }).kind);
            warnThrottled(`bridge-input-invalid:${kind}`, () =>
                `Dropping a local ${kind} input the wire would refuse: `
                + received.left);
            return;
        }
        // What the room receives, which is what it applies (stripped of
        // anything the strict codecs drop): the same input here.
        const ship = orderedShip(received.right);
        if (ship === undefined) {
            this.pendingInputs.push(received.right);
            return;
        }
        // Here and not when a tick takes it: the client means the ship it
        // sees now. The queue has every ship by the id this host has it under,
        // and is kept right when that changes (reinsertBatch, reenter).
        const own = this.renamed.get(ship) ?? ship;
        (this.reinsertions.has(own) ? this.heldOrders : this.pendingInputs)
            .push(orderTo(received.right, own));
    }

    step(count = 1) {
        const started = perfNow();
        const tickBefore = this.rollback.tick;
        try {
            this.stepUntimed(count);
        } finally {
            // (After a resync swapped `this.rollback`, the tick can move
            // backwards: only forward progress counts.)
            const perf = this.perf;
            const elapsed = perfNow() - started;
            perf.stepCalls++;
            perf.ticks += Math.max(0, this.rollback.tick - tickBefore);
            perf.stepMs += elapsed;
            if (elapsed > perf.stepCallMaxMs) {
                perf.stepCallMaxMs = elapsed;
            }
        }
    }

    private stepUntimed(count: number) {
        if (this.resyncFailed) {
            // Frozen for good (#333): no stepping, and no re-entry either.
            return;
        }
        if (this.joinInFlight) {
            // This is not the room's world yet (joinRoom).
            return;
        }
        // A reconnect changed this peer's uuid (#354): re-enter under it.
        this.noteIdentity();
        this.checkUnknownIdentity();
        if (this.resyncing) {
            // Mid-recovery the world is being rebuilt from the input
            // log; stepping it would fork a fresh timeline.
            return;
        }
        this.scheduleReinsertions();
        this.integrateRemoteInputs();
        if (this.leaveCore() || this.resyncing) {
            // Integration found a fork it cannot roll back (lateRecord,
            // retimeTooOld, rollbackTooOld) and started a resync, which
            // restored genesis and replaced `this.rollback` before its
            // first await. Stepping on would advance the genesis world,
            // and publish this tick's inputs from it: sent after the
            // resync's joinRequest, such a record is not in the catch-up
            // log, and its echo, arriving after the catch-up cleared
            // `sentRecords`, is taken for a pre-resync one and dropped —
            // the room applies the input and this peer never does. The
            // queue waits for the rebuilt timeline, as during any resync.
            return;
        }
        // (Of ships that no longer wait, but were not put back.)
        this.pendingInputs.unshift(...this.freedOrders());
        const batchEnd = this.rollback.tick + count;
        for (let i = 0; i < count; i++) {
            // Never step into ticks a record still on its way could not
            // be rolled back to (see MAX_UNCONFIRMED_TICKS): hold, and
            // let the pump's pacing catch up once the room's traffic
            // arrives. A peer that played on used to apply such records
            // past its rollback horizon — a certain fork, convicted at
            // every checkpoint until the cooldown-gated resync ran.
            // (Not while disconnected: a peer that lost its socket plays
            // on alone, as it always did, until the reconnect re-enters.)
            const confirmed = this.confirmedThrough();
            if (confirmed !== undefined && this.wasConnected
                && this.rollback.tick + 1 > confirmed + MAX_UNCONFIRMED_TICKS) {
                if (!this.holdingForRelay) {
                    this.holdingForRelay = true;
                    this.logRollbackEvent('holdForRelay', {
                        confirmed, unechoed: this.unconfirmedRecords.size,
                    });
                }
                break;
            }
            this.holdingForRelay = false;
            this.tellHeldControls();
            // One tick's share of the queue: a press and its release
            // (a quick tap) never share a record, nor do two presses of
            // one key (tick_inputs.ts); the rest waits for the next tick.
            const carriesHeldBack = this.holdingBack;
            const { now: inputs, later } = takeTickInputs(this.pendingInputs);
            this.pendingInputs = later;
            this.holdingBack = later.length > 0;
            if (inputs.length > 0) {
                const base = Math.max(this.rollback.tick + 1,
                    this.earliestStamp(count, batchEnd));
                // Never before this peer's previous record, and a held-
                // back remainder strictly after the record it was held
                // back from (a tap's release after its press). The lead
                // this can build over `base` is one tick per remainder
                // in a chain stamped while `base` stands still; a record
                // that carries nothing held back adds none, so the lead
                // is gone once `base` (local tick or room clock) moves
                // past it — a steady per-tick input stream after a
                // catch-up is stamped at `base` again, not carried ahead.
                const tick = Math.max(base, carriesHeldBack
                    ? this.lastRecordTick + 1 : this.lastRecordTick);
                this.lastRecordTick = tick;
                for (const part of apartFromSteering(inputs)) {
                    // Nor an action before one the relay moved on, wherever
                    // it was stamped (keepOrderAfter). Not kept in
                    // lastRecordTick: no steering waits for an action.
                    this.recordInputs(part, onlySteering(part) ? tick
                        : Math.max(tick, this.lastLoggedTick));
                }
            }
            this.rollback.step();
            if (this.leaveCore()) {
                return;
            }
        }
        // Sent records that fell behind the rollback horizon can no
        // longer be moved by an echo — but one whose echo is still due
        // stays: if that echo retimes it, integrateRemoteInputs must see
        // retimeTooOld (and resync), not an unknown seq it would take for
        // a pre-resync echo and ignore, leaving this peer forked. While
        // the relay's clock confirms, step() holds before an unechoed
        // record ages out of the ring, so this matters only unconfirmed
        // (no tickSync yet, a relay without a clock); the echo timeout
        // and the catch-up's clear bound the entries kept.
        for (const [seq, tick] of this.sentRecords) {
            if (tick <= this.rollback.earliestTick
                && !this.unconfirmedRecords.has(seq)) {
                this.sentRecords.delete(seq);
            }
        }
        this.pruneRelayed();
        this.forgetReused();
        this.publishStateHashes();
        const settled = this.settledThrough();
        if (settled !== undefined) {
            this.core.settled(settled);
        }
    }

    /** Records this peer's `inputs` for `tick`, and publishes them. */
    private recordInputs(inputs: SimulationInput[], tick: number) {
        const communicator = this.communicator;
        const peerId = communicator?.uuid;
        const record: InputRecord = {
            peerId,
            tick,
            seq: this.nextSeq++,
            // An insertion stamped with one of this peer's OLD ids
            // (scheduled before a reconnect landed) is re-stamped to the id
            // the record goes out under: the room applies it under that id,
            // and so must we.
            inputs: peerId === undefined ? inputs
                : inputs.map(input => this.restampInput(input, peerId)),
        };
        this.addRecord(tick, record);
        this.noteInsertedSinceDrop(record.inputs);
        this.sentRecords.set(record.seq!, tick);
        // (Only a record carrying our id can be recognised in its echo.)
        if (this.publishInputs(record) && peerId !== undefined) {
            this.unconfirmedRecords.set(record.seq!, tick);
            this.publishDirect(record);
        }
    }

    /**
     * Takes the relay's reading of how far behind its clock it still logs
     * records (tick - settled, from a tickSync or a catch-up reply). After a
     * stall of the server's own the relay holds its settled tick where it
     * was until the input that queued meanwhile is read (rollback_relay.ts
     * SETTLE_READ_FIRINGS), and a tickSync sent meanwhile says the window is
     * the whole stall wide: hundreds of ticks. Taken at its word, it let
     * earliestStamp stamp a peer that was itself held through the stall
     * (holdForRelay) far behind the clock, and a moment later the settled
     * tick jumped past those records: retimed, a healthy player's own inputs
     * moved (#472, fuzz seeds 50027 and 469004 --mode=server).
     *
     * So a reading counts as it is (VETTED) only when the settled tick kept
     * pace with the clock since the last one: within OPEN_READING_SLACK_TICKS
     * of it, or of half of it while a speed boundary lies between them (a
     * switch to 2x runs the clock twice as fast as the window's 1x ticks
     * settle). One that was partly held is not. Otherwise it counts no wider
     * than the last vetted one, or, with none yet on this room log (the
     * first reading, a catch-up reply from a new room or a restarted server,
     * forgetOpenTicks), than the relay's nominal window: joining just after
     * a stall must not take the stall for the window (#477). Narrower is
     * always safe (a record stamped a little later than it might have been);
     * wider moves a player's own records. A room's first second, whose
     * settled tick stands at 0 while the window fills, reads narrower than
     * the window and is taken as it is.
     */
    private noteOpenTicks(tick: number, settled: number) {
        const reading = tick - settled;
        const last = this.lastOpenReading;
        if (last !== undefined && tick >= last.tick
            && tick - last.tick <= OPEN_READING_SLACK_TICKS) {
            // Too close to the last to say whether the settled tick moved
            // with the clock (two readings of one held moment, say): no
            // wider than what is known, and the next reading is weighed
            // against the older one.
            this.openTicks = Math.min(reading, this.unvettedOpenTicks(tick, settled));
            return;
        }
        this.lastOpenReading = { tick, settled };
        if (last !== undefined && tick >= last.tick) {
            const clockMoved = tick - last.tick;
            const settledMoved = settled - last.settled;
            const boundary = this.roomClock.speedState?.atTick;
            const acrossSpeeds = boundary !== undefined
                && boundary > last.settled && boundary <= tick;
            const needed = (acrossSpeeds ? clockMoved / 2 : clockMoved)
                - OPEN_READING_SLACK_TICKS;
            if (settledMoved >= needed) {
                this.steadyOpenTicks = reading;
                this.openTicks = reading;
                return;
            }
        }
        this.openTicks = Math.min(reading, this.unvettedOpenTicks(tick, settled));
    }

    /** What a reading that is not vetted counts as at most (noteOpenTicks):
     * the last vetted one, or the relay's nominal window at the slower of
     * the speeds at either end of it. */
    private unvettedOpenTicks(tick: number, settled: number): number {
        if (this.steadyOpenTicks !== undefined) {
            return this.steadyOpenTicks;
        }
        const speed = Math.min(this.roomClock.speedAt(settled),
            this.roomClock.speedAt(tick));
        return Math.round(SETTLE_WINDOW_MS / SIMULATION_STEP_MS) * speed;
    }

    /** Forgets the relay's window readings: a new room log (a new room, a
     * restarted server) is another relay's clock. */
    private forgetOpenTicks() {
        this.lastOpenReading = undefined;
        this.steadyOpenTicks = undefined;
    }

    /**
     * The earliest tick this peer's next record may be stamped for, its own
     * next tick aside (which, while the local tick leads the room's clock as
     * it should, is later).
     *
     * A peer behind the clock (a worker that cannot keep up, a stall it is
     * slewing back from) stamps its own next tick all the same, as long as
     * the relay will still log the record there: its player's keys act at
     * once, and the others roll back. (Stamping the clock's next tick, as
     * before the settle window, a key only acted when the lagging local tick
     * got there: a control lag of all it was behind.) The exceptions:
     *
     *  - further behind than the window, the first tick that will still be
     *    open when the record arrives (a whole round trip past the clock's
     *    estimate, which is already as old as the way here); a record before
     *    it would come back moved;
     *  - in the batch of a catch-up, its last tick: the player pressed the
     *    key now, not at the start of the time the batch makes up for, all
     *    of which it would act through before the next frame is drawn (even
     *    past the clock's next tick: a batch ends a lead ahead of the clock);
     *  - entering a system, the tick the entry steps to (entryTarget).
     */
    private earliestStamp(count: number, batchEnd: number): number {
        const estimated = this.roomClock.estimatedServerTick();
        if (estimated === undefined) {
            return -Infinity;
        }
        const clockNext = Math.ceil(estimated) + 1;
        if (this.entryTarget > -Infinity) {
            return Math.max(this.entryTarget, clockNext);
        }
        const { roundTripMs } = this.roomClock.lead;
        const arrival = this.roomClock.estimatedServerTick(undefined,
            roundTripMs === undefined ? MAX_LEAD_MS
                : roundTripMs + TRIP_MARGIN_MS)!;
        const firstOpen = Math.ceil(arrival) + 1 - this.openTicks;
        const catchingUp = count * SIMULATION_STEP_MS
            / this.roomClock.speedAt(batchEnd) > ORDINARY_BATCH_MS;
        return Math.max(Math.min(clockNext, firstOpen),
            catchingUp ? batchEnd : -Infinity);
    }

    /**
     * THE ENTRY CATCH-UP: steps this world straight to the room clock's
     * pacing target (the extrapolated server tick plus the send-ahead
     * lead), and returns how many ticks it stepped.
     *
     * A system entry (a fresh join, a jump arrival) leaves the local tick
     * behind the room's: the join's own fast-forward stops within 30
     * ticks of the clock, and everything the entry does after it (the
     * display world, the server-peer wait, the insertions, staging)
     * runs while nothing steps this world — over a real link, a second
     * or more. Left to the frame pump, that gap is closed by a 60-tick
     * snap plus the ±5% slew, and every input the player gives in the
     * meantime is stamped at the room clock (never behind it, see step)
     * and only takes effect when the lagging local tick reaches it: a
     * control lag of the whole gap that shrinks at ~3 ticks a second.
     * The system entry calls this instead, while the transition screen
     * still hides the world, so the first in-space frame is already on
     * the clock and steady-state pacing has nothing left to correct.
     *
     * These are ordinary live ticks — exactly what the pump's snap
     * would step, through the same step() — so nothing about the
     * timeline changes, only when the ticks run. Events they emit queue
     * for the next snapshot as usual. A no-op without a room clock
     * (offline play) and while a resync rebuilds the world.
     */
    async catchUpToRoomClock(): Promise<number> {
        // The first input must already be stamped with the right lead.
        this.roomClock.lead.settleEntry();
        try {
            return await this.stepToRoomClock();
        } finally {
            this.entryTarget = -Infinity;
        }
    }

    private async stepToRoomClock(): Promise<number> {
        let stepped = 0;
        for (let pass = 0; pass < CATCH_UP_PASSES; pass++) {
            const behind = this.roomClock.behindTicks(this.rollback.tick);
            let remaining = behind === undefined ? 0 : Math.floor(behind);
            if (remaining <= 0) {
                break;
            }
            this.entryTarget = this.rollback.tick + remaining;
            while (remaining > 0) {
                if (this.resyncing || this.resyncFailed) {
                    return stepped;
                }
                const chunk = Math.min(remaining, CATCH_UP_CHUNK_TICKS);
                const before = this.rollback.tick;
                this.step(chunk);
                if (this.resyncing || this.resyncFailed) {
                    // step() started a resync: the world is back at
                    // genesis and the resync's join catches it up.
                    return stepped;
                }
                const advanced = this.rollback.tick - before;
                stepped += advanced;
                remaining -= chunk;
                if (advanced < chunk) {
                    // Holding for the relay's confirmation (step()): the
                    // pump's pacing takes the rest once it arrives.
                    break;
                }
                await new Promise(resolve => setTimeout(resolve, 0));
            }
        }
        if (stepped > 0) {
            // The local tick just jumped; stale smoothed drift would
            // slew against the old position.
            this.roomClock.resetDrift();
            this.logRollbackEvent('entryCatchUp', { ticks: stepped });
        }
        return stepped;
    }

    /**
     * Joins the room's shared timeline: requests a catch-up from the
     * relay and replays its input log — over the archived baseline
     * when the server has one, else over the deterministic genesis
     * world. False when there is no room to join: no server (offline play,
     * from tick 0), or one whose relay refuses this peer (joinRefusal).
     *
     * A server that does not answer is neither (#440). The world is not the
     * room's then, and a host that played on in it would publish its player's
     * ship and its hashes into a room it had never seen. So the join is
     * retried as a resync is, nothing steps or is published meanwhile, and
     * when its attempts run out it gives up as a resync does
     * (failTerminally): the entry shows the player the lost-sync dialog.
     */
    // `fresh` defaults on: joins (system entry, hyperjump arrivals)
    // and resyncs all replay the log tail over the baseline, and a
    // baseline captured now shrinks that tail from up-to-30s to the
    // transit window. Relays without a fresh provider fall back to
    // the periodic baseline.
    async joinRoom(timeoutMs = this.resyncJoinTimeoutMs,
        { fresh = true }: { fresh?: boolean } = {}): Promise<boolean> {
        // One reconstruction at a time (#333): a join started while a
        // resync (or another join) is rebuilding the world would
        // interleave with it on the same world and rollback driver.
        if (this.resyncing || this.joinInFlight || this.resyncFailed) {
            console.warn('joinRoom while a reconstruction is in flight '
                + 'or after a failed resync; ignored');
            return false;
        }
        const join = this.joinWithRetries(timeoutMs, fresh);
        this.joinInFlight = join;
        try {
            return await join;
        } finally {
            this.joinInFlight = undefined;
        }
    }

    private async joinWithRetries(timeoutMs: number, fresh: boolean):
        Promise<boolean> {
        const serverKnown = () => relayServer(
            this.communicator) !== undefined;
        this.reconstruction = v4();
        let again = false;
        for (let attempt = 1; ; ) {
            if (again) {
                this.restoreGenesis();
            }
            again = true;
            try {
                if (this.recoveringSince !== undefined && !this.wasConnected) {
                    await this.connection();
                }
                if (await this.reconstructFromRoom(serverKnown() ? timeoutMs
                    : Math.min(timeoutMs, OFFLINE_JOIN_TIMEOUT_MS), { fresh })) {
                    this.recoveringSince = undefined;
                    return true;
                }
            } catch (error) {
                console.error('Join reconstruction failed:', error);
            }
            if (this.resyncFailed) {
                return false;
            }
            if (this.joinRefusal !== undefined) {
                // Whatever the core: to go round once more with another would
                // be to ask a relay that does not answer a second time.
                this.forgetRoom();
                this.playAlone(NOT_LET_IN);
                return false;
            }
            if (this.core.refusal === undefined && !serverKnown()) {
                this.playAlone(NO_ROOM);
                return false;
            }
            const next = await this.nextAttempt(attempt, 'join');
            if (next === undefined) {
                return false;
            }
            attempt = next;
        }
    }

    /**
     * The join ends without a room, before anything was played: this world
     * plays on alone, and always on the standard core, which alone can do
     * without a room (SimulationCore.restamp).
     */
    private playAlone(why: string) {
        console.warn('No room to join; starting at tick 0');
        if (!this.onStandardCore) {
            this.coreRefusal = this.core.refusal ?? why;
            this.takeStandardCore();
        }
        this.recoveringSince = undefined;
    }

    /** Whether this world is in no room (playAlone). (The page's line does not
     * forget a server that it has heard of: in a room, one is known.) */
    private get alone() {
        return relayServer(this.communicator) === undefined;
    }

    /** The standard core in the place of the one there is, whose timeline is
     * done with. */
    private takeStandardCore() {
        this.checkOwnWorld();
        this.leftOnDisplay = this.core.displayed();
        // Those of a tick that was not played whole may be among them.
        this.queuedEvents = [];
        this.core.close();
        this.core = this.makeStandardCore();
        this.onStandardCore = true;
    }

    /** Until there is a connection. */
    private async connection() {
        if (this.communicator) {
            await firstValueFrom(this.communicator.connected.pipe(
                filter(connected => connected)));
        }
    }

    /**
     * The room would not have this peer, which plays on alone. The relay
     * told it the time all the same while it asked to join. Kept, that
     * settled tick would be the last one ever confirmed, and step() would
     * hold for good MAX_UNCONFIRMED_TICKS after it; and until then the world
     * would run after the clock of a room it is not in.
     *
     * So do the other players' records that came meanwhile: kept, each would
     * go in once this world's own ticks reach its tick, and one still being
     * staged that could not be loaded would end in a resync, with no room to
     * have it from. And a notice for an id never learned, for which
     * checkUnknownIdentity would give up in the end.
     */
    private forgetRoom() {
        this.remoteInputs = [];
        this.remoteInputsGeneration++;
        this.unknownIdentity = undefined;
        this.relayConfirmedTick = undefined;
        this.forgetOpenTicks();
        this.roomClock = new RoomClock(this.roomClock.lead);
    }

    /** Puts the world back to its genesis, for a reconstruction to start
     * from. */
    private restoreGenesis() {
        if (this.closed) {
            return;
        }
        if (this.core.refusal !== undefined) {
            this.coreRefusal = this.core.refusal;
            console.error(`The simulation core cannot go on: ${this.coreRefusal}`);
            this.logRollbackEvent('coreRefused');
            this.takeStandardCore();
            this.recoveringSince = Date.now();
        }
        this.core.restoreGenesis();
        // The clock just jumped back to genesis; a horizon from
        // the abandoned timeline would silently swallow every
        // event if the rejoin fails and play continues offline.
        // (A successful joinRoom re-advances it.)
        this.eventsForwardedThrough = this.rollback.tick;
        this.remoteInputs = [];
        this.remoteInputsGeneration++;
        // (With the rollback driver went every provisional record.)
        this.forgetDirect(false);
        this.checkpointHashes.clear();
    }

    /** After a reconstruction's failed `attempt`: waits, and returns the
     * number of the next, or, with none left, gives up for good and returns
     * undefined. */
    private async nextAttempt(attempt: number, what: 'join' | 'resync') {
        if (this.closed) {
            return undefined;
        }
        if (this.joinRefusal !== undefined) {
            // (Of a resync: a join ends with playAlone.) The room changed
            // while this peer was away (a server started again with other
            // game files, say). It won't have this peer however often it
            // asks, and on whichever core, and the relay does not even answer
            // a second time: every further attempt would stand still for its
            // whole timeout.
            this.failTerminally({ attempts: attempt, cause: 'refused' });
            return undefined;
        }
        if (this.core.refusal !== undefined) {
            // At once, and no failure of the room's: the standard core takes
            // over (restoreGenesis).
            return attempt;
        }
        if (this.recoveringSince !== undefined && !this.wasConnected) {
            // A peer whose core goes on plays on alone while its connection
            // is down, however long. This one has nothing to play on: it
            // waits as long (connection).
            return 1;
        }
        this.logRollbackEvent(`${what}Retry`, { attempt });
        if (attempt >= (what === 'resync' ? this.resyncMaxAttempts
            : Math.min(this.resyncMaxAttempts, JOIN_MAX_ATTEMPTS))) {
            console.error(`The ${what} failed after ${attempt} attempts`);
            // Terminal (#333): stepping on from here would play
            // the bare genesis world — no player ship, the clock
            // at zero — as if it were the session.
            this.failTerminally({ attempts: attempt, cause: what });
            return undefined;
        }
        await new Promise(resolve => setTimeout(resolve, this.resyncRetryMs));
        return this.closed ? undefined : attempt + 1;
    }

    /**
     * The body of a join: catch-up request, staging, baseline restore,
     * log replay. Called by joinRoom (guarded) and by resync (which holds
     * `resyncing` itself); protected so a spec can observe whether two
     * ever overlap.
     */
    protected async reconstructFromRoom(timeoutMs: number,
        { fresh }: { fresh: boolean }): Promise<boolean> {
        // Before anything can end this one: it is this join's refusal that
        // counts, not an earlier one's.
        this.joinRefusal = undefined;
        const communicator = this.communicator;
        if (!communicator?.uuid) {
            return false;
        }
        // Carry this peer's Caps Lock vote inside joinRequest so a joiner
        // with Caps Lock already on (or a reconnecting peer) votes yes
        // atomically with its join without ever flipping a 2x room to 1x (#371).
        const sentSpeedVote = this.localSpeedVote
            ? { ...this.localSpeedVote } : undefined;
        const catchUp = await requestCatchUp(communicator, {
            timeoutMs, fresh, request: this.reconstruction,
            pace: this.joinPace,
            // #155: lets the relay notice a peer whose world runs its
            // systems in a different order from the room's.
            systems: this.core.systemOrder,
            ...(this.dataDeclaration ? { data: this.dataDeclaration } : {}),
            onRefused: reason => {
                this.joinRefusal = reason;
            },
            ...(sentSpeedVote ? { speedVote: sentSpeedVote } : {}),
        },
            reply => {
                if (sentSpeedVote) {
                    this.speedVoteSentForPeer = communicator.uuid;
                }
                // Records relayed to us before this reply were
                // logged by the relay before it built the reply
                // (messages are ordered), so they are already in
                // the catch-up log: drop them or they apply twice.
                this.remoteInputs = [];
                this.remoteInputsGeneration++;
                // Nor is anything provisional: the log is the room's.
                this.forgetDirect(true);
                // Our published records are all in the catch-up
                // log (retimed where the relay retimed them);
                // in-flight echoes must not move anything.
                this.sentRecords.clear();
                this.unconfirmedRecords.clear();
                this.answeredAs = this.wasConnected
                    && communicator.uuid === this.lostPeerId
                    ? undefined : communicator.uuid;
                if (this.joinInFlight && !this.resyncing
                    && communicator.uuid !== undefined) {
                    // Nothing in the room is this peer's yet, so an identity
                    // that changed while it joined needs no re-entry.
                    this.actingPeerId = communicator.uuid;
                    this.ownPeerIds.add(communicator.uuid);
                    // And so none comes that would forget a connection lost
                    // meanwhile. What dies from here on dies in the room.
                    this.forgetDrop();
                }
                this.caughtUpOwn = {
                    through: reply.baseline?.tick ?? -Infinity,
                    records: new Set(reply.records
                        .filter(record => record.peerId === communicator.uuid)
                        .map(record => `${record.seq}@${record.tick}`)),
                };
                // The reply confirms like a tickSync: the catch-up log
                // holds every record through its settled tick.
                // (Replacing, not raising: a restarted relay's clock
                // starts over.)
                this.noteSettled(reply.settled, !reply.unclocked);
                // The room clock stamps from here, after whatever of this
                // peer's own the log already has (a resync's pressed key,
                // whose release must not go before it).
                this.lastLoggedTick = -Infinity;
                this.lastRecordTick = reply.records.reduce((last, record) =>
                    record.peerId === communicator.uuid
                        ? Math.max(last, record.tick) : last, -Infinity);
                // The reply carries the relay's clock: seed the
                // estimate now rather than waiting up to a second
                // for the first periodic tickSync. Without this,
                // inputs recorded right after a join (the arriving
                // ship's insertion after a hyperjump) are stamped
                // with the local tick, which trails the relay —
                // the relay then retimes the record for everyone
                // but the sender, and the sender's own ship
                // diverges until a resync rebuilds it from the
                // log.
                // On the same room log (a resync), the syncs before the
                // reply still count (RoomClock.continueWith); a new log (a
                // new room, a restarted server) starts the clock over.
                // (continueWith also declines after a silence longer than
                // its syncs count for: a relay clock that lost time
                // meanwhile must not be extrapolated past, #477.) Its
                // window readings are that relay's too, and a new log's
                // first reading is weighed afresh (noteOpenTicks, #477).
                const sameLog = reply.timeline !== undefined
                    && reply.timeline === this.roomTimeline;
                const continued = sameLog && this.roomClock.continueWith(
                    reply.tick, reply.roomSpeed);
                if (!continued) {
                    this.roomClock.reset();
                    if (reply.roomSpeed) {
                        this.roomClock.setSpeed(reply.roomSpeed, reply.tick);
                    } else {
                        this.roomClock.sync(reply.tick);
                    }
                }
                if (!sameLog) {
                    this.forgetOpenTicks();
                }
                this.noteOpenTicks(reply.tick, reply.settled);
                this.countEvent(continued ? 'clockContinued' : 'clockReset');
            });
        if (!catchUp) {
            this.lastJoinSucceeded = false;
            return false;
        }
        // Stage everything the reconstruction inserts — baseline
        // entities and replayed insertion records were loaded by other
        // worlds, not this one — so applying them is synchronous.
        if (catchUp.baseline) {
            await this.core.staging.baseline(catchUp.baseline.snapshot);
        }
        await this.core.staging.records(catchUp.records);
        if (this.closed) {
            return false;
        }
        if (catchUp.baseline) {
            this.core.restoreBaseline(catchUp.baseline.snapshot);
        }
        for (const record of catchUp.records) {
            this.addRecord(record.tick, record);
            this.noteRelayed(record);
        }
        // catchUp.tick is stale by however long staging took (seconds
        // of asset loading on a cold cache); fast-forward to the
        // room's clock *now*, or play begins far behind and the pump
        // snaps through the gap at a visible fast-forward. Chunked so
        // the worker keeps servicing room traffic mid-rebuild, and
        // re-targeted afterward since the clock moves while it runs.
        // But no further than step() would go without hearing from the room.
        const roomTick = () => Math.min(
            Math.max(catchUp.tick,
                Math.ceil(this.roomClock.estimatedServerTick() ?? 0)),
            (this.confirmedThrough() ?? Infinity) + MAX_UNCONFIRMED_TICKS);
        this.takeBufferedRecords();
        await this.rollback.fastForward(roomTick(), FAST_FORWARD_YIELD_TICKS);
        for (let pass = 0; pass < 3; pass++) {
            const target = roomTick();
            if (target - this.rollback.tick <= 30) {
                break;
            }
            this.takeBufferedRecords();
            await this.rollback.fastForward(target, FAST_FORWARD_YIELD_TICKS);
        }
        if (this.core.refusal !== undefined) {
            return false;
        }
        // Events emitted during the replay describe history: a
        // resyncing display already showed the real versions before
        // the desync, and a fresh join should not open on 30 seconds
        // of stale explosions. Drop them rather than deliver a burst.
        this.queuedEvents = [];
        // The replayed history counts as delivered (dropped, above):
        // only ticks stepped from here on forward events.
        this.eventsForwardedThrough = this.rollback.tick;
        // The local tick just jumped; stale smoothed drift would slew
        // against the new position.
        this.roomClock.resetDrift();
        this.lastJoinSucceeded = true;
        const restarted = this.roomTimeline !== undefined
            && this.roomTimeline !== catchUp.timeline;
        this.roomTimeline = catchUp.timeline;
        if (restarted) {
            this.enterNewRoom();
        }
        this.logRollbackEvent('join', {
            catchUpTick: catchUp.tick,
            baselineTick: catchUp.baseline?.tick ?? 'none',
            records: catchUp.records.length,
        });
        return true;
    }

    /**
     * Puts the records that were relayed while a reconstruction staged its
     * game data where the replay will come to them. Left to the first step
     * after it, those older than the snapshot ring by then (a slow load: a
     * cold cache takes seconds) were lateRecords, and the player's entry
     * began with a resync.
     */
    private takeBufferedRecords() {
        const own = this.communicator?.uuid;
        this.remoteInputs = this.remoteInputs.filter(record => {
            if (record.tick <= this.rollback.tick || record.peerId === own) {
                return true;
            }
            this.addRecord(record.tick, record);
            this.noteRelayed(record);
            return false;
        });
    }

    /**
     * Queues a relayed record for integration — after loading the game
     * data for any entity it inserts. The originating peer staged
     * before scheduling; every *other* world must stage from the
     * record itself, or the insertion derives against unloaded data
     * and silently diverges. Integration is tick-keyed, so a record
     * that finishes staging late simply integrates as a deeper
     * rollback correction.
     */
    private integrateStaged(record: InputRecord) {
        if (this.resyncFailed) {
            // Frozen for good (#333): nothing integrates any more, and
            // buffering would only grow until the page reloads.
            return;
        }
        // (An escort action needs no staging: none of them builds a ship on
        // the tick it lands. Queueing an upgrade only records the target
        // class on the escort's marker; the class itself is loaded by the
        // client that settles the deal at lift-off — see
        // spaceport/escort_deals.ts.)
        if (record.inputs.some(inputNeedsStaging)) {
            // If the buffer is cleared while staging (a catch-up log
            // arrived, which contains this record), drop it: pushing
            // after the clear would apply it twice.
            const generation = this.remoteInputsGeneration;
            const stage = async () => {
                for (let attempt = 1; ; attempt++) {
                    try {
                        await this.stageRecords([record]);
                        break;
                    } catch (error) {
                        if (generation !== this.remoteInputsGeneration) {
                            return;
                        }
                        if (attempt >= this.stagingMaxAttempts) {
                            // A peer missing this entity is diverged for
                            // good; force a resync (bypassing the time
                            // cooldown) so the record is never silently
                            // dropped. A plain resync() would no-op if the
                            // cooldown were still cooling from a recent
                            // resync, leaving this peer forked for ~10s
                            // until checkpoint conviction notices. The
                            // resync re-requests the whole log and retries
                            // the loads (and itself retries until it lands);
                            // if a resync is already running, force still
                            // yields to it — that resync re-stages this
                            // record anyway.
                            console.error('Failed to stage insertion '
                                + 'record; resyncing:', error);
                            this.logRollbackEvent('stagingFailed', {
                                recordTick: record.tick,
                                peer: record.peerId ?? 'unknown',
                            });
                            void this.resync(true);
                            return;
                        }
                        await new Promise(resolve => setTimeout(resolve,
                            this.stagingRetryMs * attempt));
                    }
                }
                if (generation === this.remoteInputsGeneration) {
                    this.remoteInputs.push(record);
                }
            };
            this.stagingRecords.set(record, generation);
            void (async () => {
                try {
                    await stage();
                } finally {
                    this.stagingRecords.delete(record);
                }
            })();
        } else {
            this.remoteInputs.push(record);
        }
    }

    /** Stages records' game data; overridable for failure-path tests. */
    protected stageRecords(records: InputRecord[]): Promise<void> {
        return this.core.staging.records(records);
    }

    /** Merges a record into the tick's record list. */
    private addRecord(tick: number, record: InputRecord) {
        const existing = this.rollback.getInputs(tick) ?? [];
        this.rollback.setInputs(tick, [...existing, record]);
    }

    /**
     * Folds relayed remote input records into the timeline. Records
     * for past ticks trigger a rollback: restore before the earliest
     * correction and resimulate with the true inputs — the core of
     * rollback netcode.
     *
     * DIRECT COPIES (#420, direct_inputs.ts). A record another player sent
     * straight here is PROVISIONAL: a guess at what the relay will log. The
     * relay's copy is the truth. For each (peer, seq) of another player's:
     *
     *  1. the direct copy comes first: it goes on its stamped tick, rolling
     *     back if that has passed, and is remembered as provisional;
     *  2. the relay's copy comes, same tick and same inputs: confirmed, and
     *     nothing rolls back;
     *  3. the relay's copy comes, another tick or other inputs: the
     *     provisional one comes out and the relay's goes in (moveRecord, as
     *     for this peer's own record the relay retimed);
     *  4. the relay's copy came first: the direct one is dropped;
     *  5. the relay's SETTLED tick reaches a provisional record's tick and
     *     its copy has not come: the relay never logged it there, so it
     *     comes out. (If it turns up at a later tick, it goes in then.)
     *  6. too old to roll back to, at or before the settled tick, or far
     *     ahead: the direct copy is dropped;
     *  7. a join or resync starts: every provisional record is forgotten
     *     (forgetDirect).
     *
     * Row 5 is what keeps worlds from disagreeing, and it is sound by the
     * relay's one invariant: every record is logged after the settled tick of
     * that moment and sent on the same ordered socket as the settled tick, so
     * this peer has heard every record through the settled tick it has
     * heard. All the relay sent is looked at here before the direct copies
     * and before row 5, and this runs before any hash is published
     * (stepUntimed), so no hash for a tick at or before the settled one ever
     * describes a provisional record. A sender whose socket died after its
     * direct copy went out is the ordinary way to row 5.
     */
    private integrateRemoteInputs() {
        if (this.remoteInputs.length === 0 && this.directInputs.length === 0
            && this.provisional.size === 0) {
            return;
        }
        const records = this.remoteInputs;
        this.remoteInputs = [];
        const communicator = this.communicator;
        let earliestCorrection: number | undefined;
        const correct = (tick: number) => {
            if (tick <= this.rollback.tick) {
                earliestCorrection = Math.min(earliestCorrection ?? Infinity, tick);
            }
        };
        for (const record of records) {
            // The relay echoes every record back to its sender, at the
            // tick it logged it: when it retimed one, the room applies it
            // at the echoed tick, so move our local application there or
            // fork silently. (An echo at the tick we used just confirms.)
            if (record.peerId !== undefined
                && record.peerId === communicator?.uuid
                && record.seq !== undefined) {
                // Its final tick is known now, whichever branch below.
                this.unconfirmedRecords.delete(record.seq);
                this.lastLoggedTick = Math.max(this.lastLoggedTick, record.tick);
                const oldTick = this.sentRecords.get(record.seq);
                if (oldTick === record.tick
                    || (oldTick === undefined && this.caughtUp(record))) {
                    continue;
                }
                if (oldTick === undefined) {
                    // Logged, but neither applied here nor in the catch-up
                    // this world was rebuilt from. The room has it, so this
                    // world must: as anyone's record.
                    this.logRollbackEvent('echoUnknown', {
                        seq: record.seq, tick: record.tick,
                    });
                } else {
                    if (oldTick <= this.rollback.earliestTick) {
                        // The stale application is beyond the rollback
                        // horizon: this timeline has already forked from
                        // the room's. Resync now (cooldown-gated) instead
                        // of playing on a fork until checkpoint conviction
                        // says so seconds later — quieter, and no desync
                        // line for a divergence we already know about.
                        this.logRollbackEvent('retimeTooOld', {
                            seq: record.seq, from: oldTick, to: record.tick,
                        });
                        void this.resync();
                        if (this.resyncing) {
                            // The resync replaced `this.rollback` with a
                            // genesis one; the rest of this batch is in the
                            // log its catch-up replays.
                            return;
                        }
                        continue;
                    }
                    this.logRollbackEvent('retimed', {
                        seq: record.seq, from: oldTick, to: record.tick,
                    });
                    // A seq is only unique PER PEER (every peer numbers its
                    // records from 0), so the stale application is the
                    // record at oldTick with OUR peerId and this seq — not
                    // every record there with this seq. Filtering on seq
                    // alone dropped another peer's record that happened to
                    // share the tick and the number: two peers' first
                    // records (their ship insertions, seq 0 each) stamped
                    // for the same tick, one of them retimed, and the
                    // sender silently never inserted the other's ship (the
                    // binary_wire_e2e checkpoint-420 desync).
                    this.moveRecord(oldTick, record);
                    this.sentRecords.set(record.seq, record.tick);
                    correct(oldTick);
                    this.keepOrderAfter(record, correct);
                    continue;
                }
            }
            // Another player's, which may have come directly already.
            const key = directKey(record);
            if (key !== undefined && record.peerId !== communicator?.uuid) {
                this.noteRelayed(record);
                const direct = this.provisional.get(key);
                if (direct) {
                    this.forgetProvisional(key, direct.record);
                    if (direct.record.tick === record.tick
                        && sameInputs(direct.record, record)) {
                        // Row 2: it is in the timeline already.
                        this.countEvent('directConfirmed');
                        this.directGain.count++;
                        this.directGain.sumMs += perfNow() - direct.at;
                        continue;
                    }
                    // Row 3.
                    this.logRollbackEvent('directReplaced', {
                        peer: record.peerId!, seq: record.seq!,
                        from: direct.record.tick, to: record.tick,
                    });
                    this.noteDirectChanged(record.peerId!);
                    this.removeProvisional(direct.record);
                    correct(direct.record.tick);
                }
            }
            // Too old to roll back to: apply as soon as possible so
            // the entity at least exists, and resync (cooldown-gated)
            // — applying at the wrong tick is a guaranteed fork, and
            // waiting for checkpoint conviction to say so costs
            // seconds on a fork we already know about. (Seen live: a
            // heavy plugin carrier's insertion staging outran the
            // ring horizon on a slow link, and every NPC that shot at
            // the not-yet-present carrier diverged.)
            const tick = Math.max(record.tick, this.rollback.earliestTick + 1);
            if (tick !== record.tick) {
                this.logRollbackEvent('lateRecord', {
                    recordTick: record.tick, appliedAt: tick,
                    peer: record.peerId ?? 'unknown',
                });
                void this.resync();
                if (this.resyncing) {
                    // As for retimeTooOld: nothing more goes into the
                    // abandoned timeline (or the genesis one replacing it).
                    return;
                }
            }
            this.addRecord(tick, { ...record, tick });
            correct(tick);
        }
        this.integrateDirect(correct);
        if (earliestCorrection !== undefined) {
            const toTick = earliestCorrection - 1;
            const depth = this.rollback.tick - toTick;
            this.rollbackCount++;
            this.rollbackDepthSum += depth;
            if (depth > this.rollbackMaxDepth) {
                this.rollbackMaxDepth = depth;
            }
            this.perf.rollbacks++;
            this.perf.rollbackDepthSum += depth;
            if (depth > this.perf.rollbackMaxDepth) {
                this.perf.rollbackMaxDepth = depth;
            }
            this.logRollbackEvent('rollback', {
                toTick,
                depth,
                records: records.length,
            });
            // Queued-but-unflushed events from the ticks about to be
            // re-simulated describe the abandoned timeline; the
            // resimulation re-emits the corrected versions (their ticks
            // sit above the forwarded horizon, so they queue normally).
            // Keeping the originals would forward each such tick's
            // events twice.
            const heldEvents = this.queuedEvents;
            this.queuedEvents = heldEvents.filter(
                event => event.tick === undefined || event.tick <= toTick);
            if (!this.rollback.rollbackTo(toTick)
                && this.core.refusal === undefined) {
                // The target tick is behind the ring-buffer horizon, so
                // the rollback did not happen and the corrected inputs
                // apply late. Nothing was re-simulated, so the held
                // events are still the only copies: put them back.
                this.queuedEvents = heldEvents;
                // Log it so desync forensics can see why — and resync
                // (cooldown-gated), like the sibling too-old paths
                // (retimeTooOld, lateRecord): inputs applied at the
                // wrong tick are a known fork, and waiting for
                // checkpoint conviction costs seconds on a divergence
                // we already know about.
                this.logRollbackEvent('rollbackTooOld', { toTick, depth });
                void this.resync();
            }
        }
    }

    /** Takes a record off the tick it was applied on and puts the relay's
     * copy of it where the relay logged it. */
    private moveRecord(oldTick: number, record: InputRecord) {
        this.removeRecord(oldTick, record);
        this.addRecord(record.tick, record);
    }

    /**
     * The relay moved `moved`, one of this peer's records, to a later tick.
     * What this peer recorded after it must not take effect before it: a
     * lift-off that a docking's removal passed took the ship out of the
     * world, for good if the connection went before the lift-off's own echo.
     * The relay logs a peer's records in their order, none before the last
     * one's tick, so they go on that tick too, where it will log them unless
     * it has to move them further (their echoes say).
     *
     * Steering is never put off for it: its records (apartFromSteering) are
     * moved only within the past, and otherwise wait for their echoes.
     */
    private keepOrderAfter(moved: InputRecord, correct: (tick: number) => void) {
        for (const [seq, tick] of [...this.sentRecords]) {
            if (seq <= moved.seq! || tick >= moved.tick
                || tick <= this.rollback.earliestTick) {
                continue;
            }
            const later = this.rollback.getInputs(tick)?.find(
                r => r.peerId === moved.peerId && r.seq === seq);
            if (!later || (moved.tick > this.rollback.tick
                && onlySteering(later.inputs))) {
                continue;
            }
            this.moveRecord(tick, { ...later, tick: moved.tick });
            this.sentRecords.set(seq, moved.tick);
            if (this.unconfirmedRecords.has(seq)) {
                this.unconfirmedRecords.set(seq, moved.tick);
            }
            correct(tick);
        }
    }

    // A seq is only unique PER PEER (every peer numbers its records from
    // 0), so a record is the one at the tick with ITS peerId and seq — not
    // every record there with this seq. Filtering on seq alone dropped
    // another peer's record that happened to share the tick and the
    // number: two peers' first records (their ship insertions, seq 0
    // each) stamped for the same tick, one of them retimed, and the
    // sender silently never inserted the other's ship (the
    // binary_wire_e2e checkpoint-420 desync).
    private removeRecord(tick: number, { peerId, seq }: InputRecord) {
        this.rollback.setInputs(tick,
            (this.rollback.getInputs(tick) ?? []).filter(
                r => r.peerId !== peerId || r.seq !== seq));
    }

    /**
     * Takes a provisional record out of the timeline: THAT record, not every
     * record on its tick with its peer and seq. A player that left and came
     * back under the same name numbers its records from 0 again, and the
     * relay's record with a provisional one's peer and seq may be another
     * record altogether, which stays.
     */
    private removeProvisional(record: InputRecord) {
        this.rollback.setInputs(record.tick,
            (this.rollback.getInputs(record.tick) ?? []).filter(r => r !== record));
    }

    private forgetProvisional(key: string, record: InputRecord) {
        this.provisional.delete(key);
        const count = (this.provisionalCount.get(record.peerId!) ?? 1) - 1;
        if (count > 0) {
            this.provisionalCount.set(record.peerId!, count);
        } else {
            this.provisionalCount.delete(record.peerId!);
        }
    }

    /** A direct copy arrived (direct_inputs.ts). `source` is the player at
     * the other end of the connection it came on: the record is that
     * player's, whatever it says. */
    private receiveDirect(source: string, bytes: Uint8Array) {
        const communicator = this.communicator;
        if (this.resyncFailed || this.resyncing || this.joinInFlight
            || !this.lastJoinSucceeded || this.roomTimeline === undefined
            || source === communicator?.uuid
            || communicator?.servers.value.has(source)) {
            return;
        }
        const waiting = this.directWaiting.get(source) ?? 0;
        if (waiting >= DIRECT_MAX_BUFFERED_PER_PEER
            || perfNow() < (this.directChanged.get(source)?.ignoredUntil ?? 0)) {
            this.countEvent('directDropped');
            return;
        }
        const message = decodeDirectInputs(bytes);
        // (Another timeline: a room that started over, or another room.)
        if (!message || message.timeline !== this.roomTimeline
            || !mayGoDirect(message.record)) {
            this.countEvent('directDropped');
            return;
        }
        const { tick, seq, inputs } = message.record;
        this.directInputs.push({ peerId: source, tick, seq, inputs });
        this.directWaiting.set(source, waiting + 1);
    }

    /** Rows 1, 4, 5 and 6 of integrateRemoteInputs' rule, after everything
     * the relay sent has been looked at. */
    private integrateDirect(correct: (tick: number) => void) {
        const records = this.directInputs;
        this.directInputs = [];
        this.directWaiting.clear();
        const settled = this.relayConfirmedTick;
        if (settled === undefined) {
            // No relay whose settled tick would ever take one back.
            return;
        }
        for (const record of records) {
            const key = directKey(record)!;
            const held = this.provisionalCount.get(record.peerId!) ?? 0;
            if (this.relayed.has(key) || this.provisional.has(key)
                || held >= DIRECT_MAX_BUFFERED_PER_PEER
                || record.tick <= settled
                || record.tick <= this.rollback.earliestTick
                || record.tick > this.rollback.tick + DIRECT_MAX_AHEAD_TICKS
                // A record of this peer and seq is on the tick already (the
                // relay's, whose key this world has since forgotten): two
                // there would be told apart by nothing.
                || this.rollback.getInputs(record.tick)?.some(r =>
                    r.peerId === record.peerId && r.seq === record.seq)) {
                this.countEvent('directDropped');
                continue;
            }
            this.addRecord(record.tick, record);
            this.provisional.set(key, { record, at: perfNow() });
            this.provisionalCount.set(record.peerId!, held + 1);
            this.countEvent('directApplied');
            correct(record.tick);
        }
        this.withdrawSettled(settled, correct);
    }

    /** Row 5: what is still provisional on a tick the relay has settled was
     * never logged there. */
    private withdrawSettled(settled: number, correct: (tick: number) => void) {
        for (const [key, { record }] of this.provisional) {
            if (record.tick <= settled) {
                this.forgetProvisional(key, record);
                this.logRollbackEvent('directWithdrawn', {
                    peer: record.peerId!, seq: record.seq!, tick: record.tick,
                });
                this.noteDirectChanged(record.peerId!);
                this.removeProvisional(record);
                correct(record.tick);
            }
        }
    }

    /** Forgets every direct copy. `inTimeline`: the provisional ones are
     * still in the rollback driver's inputs, and come out. */
    private forgetDirect(inTimeline: boolean) {
        if (inTimeline) {
            for (const { record } of this.provisional.values()) {
                this.removeProvisional(record);
            }
        }
        this.provisional.clear();
        this.provisionalCount.clear();
        this.directInputs = [];
        this.directWaiting.clear();
        this.relayed.clear();
    }

    private noteRelayed(record: InputRecord) {
        const key = directKey(record);
        if (key !== undefined) {
            // The latest tick of the key (a seq used again after a leave and
            // a return): it is forgotten when that one is out of reach.
            this.relayed.set(key, Math.max(record.tick,
                this.relayed.get(key) ?? -Infinity));
        }
    }

    /** A direct copy of `peer`'s was replaced or withdrawn. */
    private noteDirectChanged(peer: string) {
        const now = perfNow();
        const changed = this.directChanged.get(peer) ?? { at: [], ignoredUntil: 0 };
        this.directChanged.set(peer, changed);
        changed.at = changed.at.filter(at => now - at < DIRECT_CHANGED_WINDOW_MS);
        changed.at.push(now);
        if (changed.at.length > DIRECT_CHANGED_LIMIT && now >= changed.ignoredUntil) {
            changed.at = [];
            changed.ignoredUntil = now + DIRECT_IGNORED_MS;
            this.logRollbackEvent('directIgnored', {
                peer, forMs: DIRECT_IGNORED_MS,
            });
        }
    }

    /** Forgets the relay's records this world can no longer roll back to: a
     * direct copy of one is stamped no later, and is dropped for its age. */
    private pruneRelayed() {
        if (this.rollback.tick - this.relayedPrunedAt < 60
            && this.rollback.tick >= this.relayedPrunedAt) {
            return;
        }
        this.relayedPrunedAt = this.rollback.tick;
        const earliest = this.rollback.earliestTick;
        for (const [key, tick] of this.relayed) {
            if (tick <= earliest) {
                this.relayed.delete(key);
            }
        }
        const now = perfNow();
        for (const [peer, changed] of this.directChanged) {
            if (now >= changed.ignoredUntil
                && changed.at.every(at => now - at >= DIRECT_CHANGED_WINDOW_MS)) {
                this.directChanged.delete(peer);
            }
        }
    }

    /** A copy of this peer's record for the players it is connected to
     * directly. */
    private publishDirect(record: InputRecord) {
        if (!this.directLink || this.directLink.open?.() === false
            || this.roomTimeline === undefined
            || !this.lastJoinSucceeded || !mayGoDirect(record)) {
            return;
        }
        try {
            const bytes = encodeDirectInputs(this.roomTimeline, record);
            if (bytes.length > DIRECT_INPUTS_MAX_BYTES) {
                // (The other end would drop it unread.)
                return;
            }
            this.directLink.send(bytes);
            this.countEvent('directSent');
        } catch (error) {
            warnThrottled('direct-inputs-send', () =>
                `Could not send a record directly: ${String(error)}`);
        }
    }

    /** Whether the last catch-up already held this own record. */
    private caughtUp({ seq, tick }: InputRecord): boolean {
        return tick <= this.caughtUpOwn.through
            || this.caughtUpOwn.records.has(`${seq}@${tick}`);
    }

    /**
     * Publishes this peer's inputs to the server relay only: the relay
     * is the single fan-out, so peers never receive a record twice
     * (once directly, once relayed).
     */
    private publishInputs(record: InputRecord): boolean {
        const communicator = this.communicator;
        const server = relayServer(communicator);
        if (!communicator || !server) {
            return false;
        }
        communicator.sendMessage(wrapRollbackMessage({
            kind: 'inputs',
            record,
        }), server);
        return true;
    }

    /**
     * The relay's settled tick arrived, in a tickSync or a catch-up reply
     * (see relayConfirmedTick). `starts`: it begins the confirmation if
     * nothing has yet.
     *
     * Also the echo timeout: the relay logs and echoes each record when
     * it receives it, so a record of ours whose tick settled long ago
     * without an echo never made it into the room's log.
     */
    private noteSettled(tick: number, starts: boolean) {
        if (this.relayConfirmedTick === undefined && !starts) {
            return;
        }
        this.relayConfirmedTick = tick;
        for (const [seq, recordTick] of this.unconfirmedRecords) {
            if (tick - recordTick > ECHO_TIMEOUT_TICKS && !this.echoWaits(seq)) {
                this.unconfirmedRecords.delete(seq);
                this.logRollbackEvent('echoMissing', { seq, tick: recordTick });
                // Whatever the cooldown says: this timeline is a fork of the
                // room's, and nothing here would remember it. (It cannot
                // storm: the catch-up forgets every unechoed record, and the
                // next needs the whole timeout again.)
                void this.resync(true);
            }
        }
    }

    /** Whether the echo of this peer's record `seq` has come and waits for
     * the next step to take it in, or for its game data: a worker that stood
     * still for longer than the echo timeout reads the echo and the syncs
     * long after it in one go, and steps only then. */
    private echoWaits(seq: number) {
        const own = this.communicator?.uuid;
        const isIt = (record: InputRecord) =>
            record.seq === seq && record.peerId === own;
        return this.remoteInputs.some(isIt)
            || [...this.stagingRecords].some(([record, generation]) =>
                generation === this.remoteInputsGeneration && isIt(record));
    }

    /**
     * Measures the round trip, for the send-ahead lead (send_lead.ts): asks
     * the relay for the input log from a tick that never comes, which it
     * answers at once with an empty one.
     */
    private probeRoundTrip() {
        const now = perfNow();
        if (this.probeSentAt !== undefined
            && now - this.probeSentAt < PROBE_TIMEOUT_MS) {
            return;
        }
        const communicator = this.communicator;
        const server = relayServer(communicator);
        if (!communicator || !server || this.resyncFailed
            || now - this.lastProbeAt < PROBE_INTERVAL_MS) {
            return;
        }
        this.probeSentAt = this.lastProbeAt = now;
        communicator.sendMessage(wrapRollbackMessage({
            kind: 'inputLogRequest', fromTick: Number.MAX_SAFE_INTEGER,
        }), server);
    }

    private noteProbeReply() {
        if (this.probeSentAt === undefined) {
            return;
        }
        const now = perfNow();
        this.roomClock.lead.note(now - this.probeSentAt, now);
        this.probeSentAt = undefined;
    }

    /** How far ahead of the relay's clock this peer is running, in ms of
     * real time (send_lead.ts): what its next system's host starts from. */
    leadMs(): number {
        return this.roomClock.lead.leadMs(perfNow());
    }

    /**
     * The last tick whose inputs this peer knows in full: the relay-
     * confirmed tick, held below any relayed record still staging, and
     * below any record of this peer's whose final tick the relay has not
     * yet echoed. Undefined when no relay clock confirms anything.
     */
    private confirmedThrough(): number | undefined {
        if (this.relayConfirmedTick === undefined) {
            return undefined;
        }
        let confirmed = this.relayConfirmedTick;
        for (const [record, generation] of this.stagingRecords) {
            if (generation === this.remoteInputsGeneration) {
                confirmed = Math.min(confirmed, record.tick - 1);
            }
        }
        for (const record of this.remoteInputs) {
            confirmed = Math.min(confirmed, record.tick - 1);
        }
        for (const tick of this.unconfirmedRecords.values()) {
            confirmed = Math.min(confirmed, tick - 1);
        }
        return confirmed;
    }

    /**
     * The last tick that nothing can change any more (SimulationCore.settled):
     * that whose inputs are known in full, held below the direct copies that
     * wait for the relay's. No later than the local tick.
     */
    private settledThrough(): number | undefined {
        let settled = this.confirmedThrough();
        if (settled === undefined) {
            return undefined;
        }
        for (const { record } of this.provisional.values()) {
            settled = Math.min(settled, record.tick - 1);
        }
        return Math.min(settled, this.rollback.tick);
    }

    /**
     * Publishes checkpoint hashes that have settled: old enough that
     * no further rollback will cross them, so every honest peer hashed
     * the same timeline. The relay compares them across peers.
     */
    private publishStateHashes() {
        const communicator = this.communicator;
        const server = relayServer(communicator);
        // Scale the settle window by the room's active speed so the ~500 ms
        // real-time settle margin holds at 2x as well (R1 #371).
        const settleTicks = STATE_HASH_SETTLE_TICKS
            * this.roomClock.speedAt(this.rollback.tick);
        // And never before the room's records for the checkpoint have all
        // arrived (the 2026-11-27 nova:129 desyncs): a hash published on
        // the settle window alone describes whatever this peer had heard
        // by then. When its room traffic stalled for a second or two (a
        // busy tab, a congested link, a stalled server), that was a
        // timeline missing another peer's inputs, or holding its own at
        // ticks the relay then moved them from — mismatches that convict
        // an honest peer three checkpoints later.
        const confirmed = this.confirmedThrough() ?? Infinity;
        for (const [tick, hash] of this.checkpointHashes) {
            if (tick <= this.rollback.tick - settleTicks && tick <= confirmed) {
                this.checkpointHashes.delete(tick);
                if (communicator && server) {
                    communicator.sendMessage(wrapRollbackMessage(
                        { kind: 'stateHash', tick, hash }), server);
                }
            }
        }
    }

    /**
     * The relay saw peers disagree about the state at a tick. If this
     * peer's hash is not the canonical one, its timeline has diverged
     * from the input log's true simulation: recover with a full resync.
     */
    private handleDesync(tick: number, hashes: [string, string][],
        relayCanonical?: string) {
        this.desyncCount++;
        const communicator = this.communicator;
        const mine = hashes.find(
            ([peerId]) => peerId === communicator?.uuid)?.[1];
        // The relay's verdict excludes stale reporters from the vote;
        // recompute locally only for older relays that don't send it
        // (tie votes prefer the server's archive hash: the input
        // log's true simulation).
        const canonical = relayCanonical ?? canonicalDesyncHash(
            hashes, communicator?.servers.value);
        // A peer that never reported this tick (it joined afterwards)
        // has no evidence it diverged.
        const diverged = mine !== undefined && mine !== canonical;
        console.error(`Desync at tick ${tick}:`, Object.fromEntries(hashes),
            diverged ? '- this peer diverged; resyncing'
                : '- this peer matches the canonical state');
        if (diverged) {
            // Upload the evidence before resync discards it: the
            // pinned checkpoint states are this timeline's black box.
            this.sendDesyncDump(tick);
            if (!this.onStandardCore && this.mayResync() && tick > this.rebuiltTick) {
                this.leaveIfConvictedAgain(tick, mine, canonical!);
            }
            void this.resync();
        }
    }

    /**
     * A resync cures a page that missed something. It cures no engine that
     * plays otherwise than the room: that is rebuilt, differs again, and so on
     * for good, while the player sees another world than all the others. So at
     * the second time the resync that follows is the one that leaves it
     * (restoreGenesis, SimulationCore.refusal).
     */
    private leaveIfConvictedAgain(tick: number, mine: string, room: string) {
        const again = this.convictions.note({ at: Date.now(),
            systemId: this.core.systemId, tick, hash: { mine, room } });
        if (!again || this.core.refusal !== undefined) {
            return;
        }
        const hashes = this.core.hashes();
        this.core.giveUp?.(DID_NOT_AGREE);
        if (this.core.refusal === DID_NOT_AGREE) {
            this.onLeftConvicted?.(this.convictions.report(hashes));
        }
    }

    /** Appends to the rollback black-box ring. */
    /** Counts an event too frequent for the rollback log. */
    private countEvent(event: string) {
        this.rollbackEventCounts.set(event,
            (this.rollbackEventCounts.get(event) ?? 0) + 1);
        this.perf.events[event] = (this.perf.events[event] ?? 0) + 1;
    }

    private logRollbackEvent(event: string,
        detail?: Record<string, number | string>) {
        this.countEvent(event);
        this.rollbackLog.push({
            event,
            atTick: this.rollback.tick,
            ...(detail ? { detail } : {}),
        });
        if (this.rollbackLog.length > ROLLBACK_LOG_CAPACITY) {
            this.rollbackLog.splice(0,
                this.rollbackLog.length - ROLLBACK_LOG_CAPACITY);
        }
    }

    /**
     * Uploads this peer's recent checkpoint states and rollback log to
     * the server, which records them for offline desync analysis
     * (analyze_desync.mjs). The pinned structural snapshots are
     * wire-encoded here — the only time that cost is paid.
     */
    private sendDesyncDump(desyncTick?: number) {
        const communicator = this.communicator;
        const server = relayServer(communicator);
        if (!communicator || !server) {
            return;
        }
        // The relay requests a dump from every convicted peer as a
        // fallback for lost pushes; having just pushed, skip the echo.
        if (this.rollback.tick - this.lastDumpTick < STATE_HASH_INTERVAL * 2) {
            return;
        }
        this.lastDumpTick = this.rollback.tick;
        const sortedSnapshots = this.core.checkpoints();
        const checkpoints: { tick: number, snapshot: WireWorldSnapshot }[] = [];
        const heavyWorld = this.core.entityCount > DESYNC_DUMP_HEAVY_ENTITY_THRESHOLD;
        const maxCount = heavyWorld ? DESYNC_DUMP_HEAVY_MAX_CHECKPOINTS : sortedSnapshots.length;
        const rollbackLog = [...this.rollbackLog];
        let usedBytes = estimateJsonBytes(rollbackLog, DESYNC_DUMP_MAX_BYTES) + 256;
        for (let i = sortedSnapshots.length - 1; i >= 0 && checkpoints.length < maxCount; i--) {
            const { tick, entityCount, encode } = sortedSnapshots[i]!;
            if (!heavyWorld && entityCount > DESYNC_DUMP_HEAVY_ENTITY_THRESHOLD
                && checkpoints.length >= DESYNC_DUMP_HEAVY_MAX_CHECKPOINTS) {
                break;
            }
            const wireSnapshot = encode();
            const entryBytes = estimateJsonBytes(wireSnapshot, DESYNC_DUMP_MAX_BYTES - usedBytes) + 32;
            if (usedBytes + entryBytes > DESYNC_DUMP_MAX_BYTES) {
                break;
            }
            usedBytes += entryBytes;
            checkpoints.push({ tick, snapshot: wireSnapshot });
        }
        checkpoints.reverse();
        const dump: DesyncDump = {
            tick: this.rollback.tick,
            ...(desyncTick !== undefined ? { desyncTick } : {}),
            engine: typeof navigator === 'object' && navigator?.userAgent
                ? navigator.userAgent
                : typeof process === 'object'
                    ? `node ${process.version}` : 'unknown',
            checkpoints,
            rollbackLog,
        };
        communicator.sendMessage(
            wrapRollbackMessage({ kind: 'desyncDump', dump }), server);
    }

    private mayResync(force = false) {
        return !this.resyncing && !this.resyncFailed && (force
            || Date.now() - this.lastResyncTime >= this.resyncCooldownMs);
    }

    /**
     * Full desync recovery: restore the deterministic genesis world
     * and rejoin the room, resimulating the relay's input log — the
     * same reconstruction a late joiner performs.
     */
    // `force` bypasses the time cooldown but NOT the `resyncing` guard. It is
    // for the forks this peer knows of and would forget: a record the room
    // never echoed (noteSettled), and a staging failure (integrateStaged): a
    // peer that cannot load an inserted entity's data is diverged for good, so it
    // must resync even if the cooldown is still cooling from an earlier
    // resync — otherwise the record is dropped and the peer forks silently
    // until the desync detector fires ~10s later. The `resyncing` guard is
    // still honoured, so a burst of failed insertions can't storm: the first
    // forced resync sets `resyncing`, the rest fold into it (it rebuilds the
    // whole log and re-stages every record), and once it lands `lastResyncTime`
    // is fresh so the ordinary desync-detector callers are cooldown-gated
    // again. Not exposed on the public interface — internal callers only.
    async resync(force = false): Promise<boolean> {
        if (!this.mayResync(force)) {
            return false;
        }
        this.lastResyncTime = Date.now();
        // What this peer owns on the timeline being abandoned, should its
        // identity change before the rebuild lands (reenter).
        this.preResyncFleet = this.captureOwnFleet();
        this.preResyncTime = this.core.time?.time;
        this.resyncing = true;
        this.answeredAs = undefined;
        this.logRollbackEvent('resync');
        try {
            // The worker's initial join is a reconstruction too (#333):
            // restoring genesis under it would swap the world and the
            // rollback driver out from under its fast-forward. Let it
            // finish; this resync then rebuilds from the full log anyway
            // (which is what re-stages the record whose failure forced
            // it).
            if (this.joinInFlight) {
                await this.joinInFlight.catch(() => false);
            }
            // Retry the whole reconstruction until it lands: while
            // `resyncing`, step() is a no-op, so the sim pauses (and
            // publishes no checkpoint hashes) instead of playing on —
            // and reporting — a fork. A peer that "gives up" after a
            // failed join is convicted every third checkpoint forever.
            this.reconstruction = v4();
            for (let attempt = 1; ; ) {
                this.restoreGenesis();
                try {
                    if (this.recoveringSince !== undefined && !this.wasConnected) {
                        await this.connection();
                    }
                    const rejoined = await this.reconstructFromRoom(
                        this.resyncJoinTimeoutMs, { fresh: true })
                        && await this.identityLearned();
                    if (this.resyncFailed) {
                        // An identity give-up ended the session while the
                        // reconstruction ran: it stays ended.
                        this.lastJoinSucceeded = false;
                        return false;
                    }
                    if (rejoined) {
                        this.recoveringSince = undefined;
                        this.rebuiltTick = this.rollback.tick;
                        return true;
                    }
                } catch (error) {
                    // Reconstruction staging can fail on a flaky
                    // link; the retry refetches.
                    console.error('Resync reconstruction failed:', error);
                }
                const next = await this.nextAttempt(attempt, 'resync');
                if (next === undefined) {
                    return false;
                }
                attempt = next;
            }
        } finally {
            if (!this.resyncFailed) {
                // Before the captured fleet is let go of.
                this.noteIdentity(true);
            }
            this.resyncing = false;
            this.preResyncFleet = undefined;
            if (this.resyncAgain) {
                // The identity changed mid-rebuild: that rebuild may have
                // joined under the old id. Once more, under the new one.
                this.resyncAgain = false;
                void this.resync(true);
            }
        }
    }

    /**
     * Follows this peer's identity (#354). The first id seen is simply
     * adopted; a CHANGE — a reconnect — re-enters the room under the new
     * one. While a resync rebuilds the world that waits for its end
     * (`rebuilt`): only then is it known on which connection the room
     * answered, and so which fleet is the one to put back.
     *
     * A world that is in no room (the relay refused it, WorkerRoomCommunicator
     * detach) has nothing to re-enter: its ships are given the new id where
     * they are. They have to follow it all the same, since the client goes
     * by the new id at once: under the old one the player's ship would be
     * somebody else's to it, and the one it puts back after a landing would
     * be refused here as somebody else's.
     */
    private noteIdentity(rebuilt = false) {
        const current = this.communicator?.uuid;
        if (current === undefined) {
            return;
        }
        this.ownPeerIds.add(current);
        if (current === this.actingPeerId || (this.resyncing && !rebuilt)) {
            return;
        }
        const previous = this.actingPeerId;
        this.actingPeerId = current;
        if (previous === undefined) {
            return;
        }
        this.logRollbackEvent('identityChanged');
        if (this.alone) {
            this.core.restamp?.(id => this.isStaleOwnId(id, current), current);
            return;
        }
        // Answered while the connection that had the fleet was still up, the
        // rebuilt world has it as the room did: without what the room had
        // lost by then.
        this.reenter(this.resyncing && this.answeredAs !== previous
            ? this.preResyncFleet : this.captureOwnFleet());
    }

    /**
     * Whether a resync that rejoined the room may end. Every connection has a
     * new id, learned only after `connected` (communicator_client.ts), and
     * the room let go of this peer's fleet with the old one. If it answered
     * on a connection whose id is not known yet, the world just rebuilt has
     * no fleet, and the captured one must be kept until the id comes and it
     * is put back (reenter). An id that does not come within the grace, or a
     * connection that goes down first, makes this a failed attempt. (While it
     * recovers, the player has nothing to look at but a still picture, and
     * another attempt would wait for the same id: past the grace it ends.)
     *
     * The page's own channel can't bring an id after the answer: the server's
     * first frame on a connection names it, and client/system_entry.ts
     * forwards everything in order. So this waits for no one there.
     */
    private async identityLearned(): Promise<boolean> {
        const since = Date.now();
        while (this.answeredAs === undefined && !this.resyncFailed
            && this.communicator?.uuid
                === this.lostPeerId) {
            if (!this.wasConnected) {
                return false;
            }
            if (Date.now() - since > this.identityGraceMs) {
                if (this.recoveringSince !== undefined) {
                    this.giveUpIdentityRecovery(
                        'it was never told the id of its new connection');
                }
                return false;
            }
            await new Promise(resolve => setTimeout(resolve, IDENTITY_POLL_MS));
        }
        return true;
    }

    /** Whether `peerId` is one of this peer's own ids other than `current`. */
    private isStaleOwnId(peerId: string, current: string): boolean {
        return peerId !== current && this.ownPeerIds.has(peerId);
    }

    /**
     * The re-entry: this peer's fleet as captured from the timeline it was on
     * (or, mid-resync, from the one that resync abandoned), the world
     * rebuilt from the room under the current identity (a forced resync —
     * on a restarted server, a room with no memory of this peer at all;
     * on the same server, a log that may already hold the removePeer for
     * the old id), then the fleet re-inserted under its own uuids,
     * re-stamped (scheduleReinsertions). The rebuild is unavoidable either
     * way: records relayed while the socket was down went to the dead one.
     * (A resync that ends here, answered under the current identity, was it.)
     */
    private reenter(captured = this.resyncing
        ? this.preResyncFleet : this.captureOwnFleet()) {
        const current = this.communicator?.uuid;
        const fleet = new Map(captured ?? []);
        // The fleet ships this world saw die after the connection dropped,
        // as they stood at the drop (ruling 2; see disconnectFleet).
        for (const uuid of [...this.diedSinceDisconnect].sort()) {
            const captured = this.disconnectFleet?.get(uuid);
            if (captured?.fleet && !fleet.has(uuid)) {
                fleet.set(uuid, captured);
            }
        }
        this.forgetDrop();
        // A batch of the last re-entry that no tick has taken yet is in no
        // world, and was made for the room of that re-entry: it waits again,
        // as it was captured.
        const undone = new Map<string, string>();
        this.pendingInputs = this.pendingInputs.filter(input => {
            const queued = input.kind === 'addEntity'
                ? this.queuedReinsertions.get(input.uuid) : undefined;
            if (queued) {
                this.reinsertions.set(queued.captured, queued.pending);
                undone.set((input as { uuid: string }).uuid, queued.captured);
                this.renamed.delete(queued.captured);
            }
            return !queued;
        });
        this.queuedReinsertions.clear();
        // (The connection just lost has as long to go as any.)
        this.oldConnectionHeld = { ms: 0, tick: -Infinity };
        for (const [uuid, entry] of fleet) {
            // Only what is stamped with a STALE own id: whatever already
            // carries the current one is the room's business, and its log
            // has the truth about it (re-inserting it could resurrect a
            // ship the room destroyed).
            const stale = current !== undefined && encodedEntityStamps(entry.entity)
                .some(id => this.isStaleOwnId(id, current));
            if (stale && !this.reinsertions.has(uuid)) {
                this.reinsertions.set(uuid, { ...entry, attempts: 0 });
            }
        }
        // The orders still in the queue wait with the ships they are for.
        this.pendingInputs = this.pendingInputs.flatMap(input => {
            const ship = orderedShip(input);
            const own = ship && (undone.get(ship) ?? ship);
            if (own === undefined || !this.reinsertions.has(own)) {
                return [input];
            }
            this.heldOrders.push(orderTo(input, own));
            return [];
        });
        this.logRollbackEvent('reenter', { entities: this.reinsertions.size });
        if (this.resyncing) {
            this.resyncAgain = this.answeredAs !== current;
            return;
        }
        void this.resync(true);
    }

    /** The last drop is made good: see disconnectFleet. */
    private forgetDrop() {
        this.disconnectFleet = undefined;
        this.diedSinceDisconnect.clear();
    }

    /**
     * The connection went down (or came up). On the drop, the fleet is
     * captured as it stands, for the un-destroyed return (disconnectFleet).
     */
    private noteConnected(connected: boolean) {
        if (this.closed) {
            // (The communicator of a system that was left still follows the
            // page's line: WorkerRoomCommunicator.detach.)
            return;
        }
        if (!connected && this.wasConnected) {
            // An id that came and went between two steps is one too.
            this.lostPeerId =
                this.communicator?.uuid;
            if (this.lostPeerId !== undefined) {
                this.ownPeerIds.add(this.lostPeerId);
            }
            if (this.alone) {
                // No re-entry follows, and what dies here is dead.
                this.wasConnected = false;
                return;
            }
            // What died after an earlier drop that no re-entry has followed
            // yet comes back all the same: it is kept as it was then.
            const earlier = this.disconnectFleet;
            const fleet = new Map(this.resyncing
                ? this.preResyncFleet : this.captureOwnFleet());
            for (const uuid of this.diedSinceDisconnect) {
                const captured = earlier?.get(uuid);
                if (captured && !fleet.has(uuid)) {
                    fleet.set(uuid, captured);
                } else {
                    this.diedSinceDisconnect.delete(uuid);
                }
            }
            this.disconnectFleet = fleet;
        }
        this.wasConnected = connected;
    }

    /**
     * `inputs` were just recorded. What they put in after a drop was in no
     * world to be captured from then, and can die before the re-entry like
     * any other ship of the fleet: it joins the disconnect-time capture as
     * it goes in.
     */
    private noteInsertedSinceDrop(inputs: SimulationInput[]) {
        if (!this.disconnectFleet
            || !inputs.some(input => input.kind === 'addEntity')) {
            return;
        }
        const own = this.captureOwnFleet();
        for (const input of inputs) {
            const captured = input.kind === 'addEntity'
                ? own.get(input.uuid) : undefined;
            if (input.kind === 'addEntity' && captured) {
                this.disconnectFleet.set(input.uuid, captured);
            }
        }
    }

    /**
     * Every entity in this world stamped with one of this peer's ids, wire
     * encoded as an insertion record carries it (peer-local markers
     * stripped), each marked fleet or not (peer_departure.ts). Player
     * ships first — escorts' formations and fighters' bays name them —
     * then by uuid.
     *
     * As the room will have it once this peer's records for ticks to come
     * apply: an insertion among them may be lost with its connection. Not
     * what the client has taken out, nor what waits in the input queue to go
     * in, which it still will.
     */
    private captureOwnFleet(): Map<string, CapturedEntity> {
        const fleet = new Map<string, CapturedEntity>();
        if (this.ownPeerIds.size === 0) {
            return fleet;
        }
        const coming = new Map<string, EncodedEntity>();
        for (const input of this.rollback.futureInputs().flat()
            .filter(({ peerId }) => peerId !== undefined
                && this.ownPeerIds.has(peerId))
            .flatMap(({ inputs }) => inputs)) {
            if (input.kind === 'addEntity'
                && this.core.staging.decodes(input.entity)) {
                coming.set(input.uuid, input.entity);
            }
        }
        const find = (uuid: string) => coming.get(uuid)
            ?? this.core.encodedEntity(uuid);
        const queued = new Set(this.pendingInputs.map(input =>
            input.kind === 'addEntity' ? input.uuid : undefined));
        const own = new Map<string, EncodedEntity>();
        for (const uuid of new Set([
            ...this.core.stampedWith(this.ownPeerIds), ...coming.keys()])) {
            const entity = uuid === 'singleton' ? undefined : find(uuid);
            if (entity && encodedEntityStamps(entity)
                .some(id => this.ownPeerIds.has(id))) {
                own.set(uuid, entity);
            }
        }
        const fleetUuids = fleetAmong(own, find, id => this.ownPeerIds.has(id));
        const controlled = ({ components }: EncodedEntity) =>
            components.some(([name]) => name === ControlledByComponent.name) ? 0 : 1;
        const leftAt = this.core.time?.time;
        for (const [uuid, entity] of [...own]
            .filter(([uuid]) => !queued.has(uuid) && !this.takenOut.has(uuid))
            .sort(([a, entityA], [b, entityB]) =>
                controlled(entityA) - controlled(entityB)
                || (a < b ? -1 : a > b ? 1 : 0))) {
            const encoded = structuredClone(entity);
            fleet.set(uuid, {
                entity: {
                    ...encoded,
                    components: encoded.components.filter(
                        ([name]) => !PEER_LOCAL_COMPONENTS.has(name)),
                },
                fleet: fleetUuids.has(uuid),
                leftAt,
                timeline: this.roomTimeline,
            });
        }
        return fleet;
    }

    /** `input`, with any insertion stamped with a stale own id re-stamped
     * to `peerId`. The same object when nothing is stale. */
    private restampInput(input: SimulationInput, peerId: string): SimulationInput {
        const isStale = (id: string) => this.isStaleOwnId(id, peerId);
        if (input.kind === 'addEntity') {
            const entity = restampEncodedEntity(input.entity, isStale, peerId);
            return entity === input.entity ? input : { ...input, entity };
        }
        if (input.kind === 'acceptMission' && input.accepted.ships) {
            let changed = false;
            const ships = input.accepted.ships.map(ship => {
                const entity = restampEncodedEntity(
                    ship.entity as EncodedEntity, isStale, peerId);
                changed ||= entity !== ship.entity;
                return entity === ship.entity ? ship : { ...ship, entity };
            });
            return changed
                ? { ...input, accepted: { ...input.accepted, ships } }
                : input;
        }
        return input;
    }

    /**
     * Puts a re-entry's captured fleet back into the room, once the rejoin
     * has landed. An entity whose uuid the room still holds under one of
     * this peer's OLD ids — the server has not yet noticed the old socket
     * is gone, so its removePeer has not landed — waits for it: inserting
     * over it would be refused (an entity this peer no longer owns), and a
     * fresh uuid would leave a duplicate. One already back under the
     * current id is done. One the room holds for somebody else is not this
     * peer's to replace. The rest go in as ONE batch, staged first, so the
     * whole fleet lands on one tick. All of it waits while the room has the
     * old copy of the player's ship, or is still to have it: the departure of
     * the old connection takes that ship's escorts, and knows them by the
     * ship's uuid, which the new one has too (peer_departure.ts).
     *
     * The FLEET (player ships, escorts, their fighters) always comes back
     * — the room removed it with the old connection, and the maintainer's
     * ruling returns it as this peer last had it, un-destroyed. Any OTHER
     * own entity (mission ships, spawned NPCs) the old connection's
     * removePeer DISOWNED and left in the room (peer_departure.ts): if
     * the room is on the timeline this peer captured it from, it is the
     * room's now — held there unowned (left alone), or gone since
     * (destroyed, departed: not resurrected). Only a room on a DIFFERENT
     * timeline (a restarted server, a room that emptied and started over)
     * never knew it, and gets it back like the fleet.
     *
     * Such a room also makes the old one's ids again, for ships of its own
     * (#499, reentry_ids.ts): there, whatever has the id of a ship the old
     * simulation made (a prize) is another ship, and the fleet goes in under
     * fresh ids. The player's ship never needs one (a v4, client/
     * game_session.ts), and the client follows it by its uuid.
     */
    private scheduleReinsertions() {
        if (this.reinsertions.size === 0) {
            this.freshIds.clear();
            return;
        }
        if (this.reinsertionInFlight
            || this.lastJoinSucceeded !== true) {
            return;
        }
        const current = this.communicator?.uuid;
        if (current === undefined) {
            return;
        }
        if (this.oldConnectionStillToLeave(current)) {
            return;
        }
        const batch: ReinsertionBatch = [];
        const waitedMs = this.waitedForOldConnection();
        for (const [uuid, pending] of [...this.reinsertions]) {
            const stamps = this.core.stampsOf(uuid);
            // Unknown on either side counts as another timeline: a fresh id
            // is never wrong, and a kept one can lose the ship.
            const sameTimeline = pending.timeline !== undefined
                && pending.timeline === this.roomTimeline;
            const roomRemembers = !pending.fleet && sameTimeline
                && !this.refusedInsertions.has(uuid);
            const fresh = sameTimeline ? undefined : this.freshIdOf(uuid);
            // (With a fresh id to go in under, only this peer's own copy is
            // in its way: the timeline was unknown, and is the same.)
            if (stamps && (fresh === undefined
                || stamps.some(id => this.ownPeerIds.has(id)))) {
                if (stamps.length > 0 && stamps.every(id => id === current)) {
                    this.reinsertions.delete(uuid);
                    continue;
                }
                if (stamps.length === 0) {
                    // Disowned by the old connection's removePeer: a world
                    // ship now, nobody's to replace.
                    this.logRollbackEvent('disowned', { uuid });
                    this.reinsertions.delete(uuid);
                    continue;
                }
                if (stamps.some(id => this.isStaleOwnId(id, current))) {
                    if (waitedMs > REINSERTION_HOLD_MS) {
                        console.error(`Giving up re-inserting ${uuid}: the `
                            + 'room still holds it under this peer\'s old '
                            + 'identity');
                        this.reinsertions.delete(uuid);
                    }
                    continue;
                }
                console.warn(`Not re-inserting ${uuid}: the room holds it `
                    + 'for another peer');
                this.reinsertions.delete(uuid);
                continue;
            }
            if (roomRemembers) {
                // Disowned and then gone from the room (destroyed, or it
                // left): the room's verdict stands.
                this.logRollbackEvent('disownedGone', { uuid });
                this.reinsertions.delete(uuid);
                continue;
            }
            const entity = restampEncodedEntity(pending.entity,
                id => this.isStaleOwnId(id, current), current);
            batch.push({
                captured: uuid, uuid: fresh ?? uuid,
                entity: sameTimeline ? entity : withFreshIds(entity,
                    id => this.freshIdOf(id),
                    id => this.reinsertions.has(id)
                        || this.core.stampsOf(this.freshIdOf(id) ?? id) !== undefined),
                ...sameTimeline ? {}
                    : { restarted: { leftAt: pending.leftAt } },
            });
        }
        // (Its removePeer would take the escorts of the ship of that name,
        // whoever owns them. That ship may not be one that waits here: its
        // player has docked with it, and the room never heard.)
        if (batch.length === 0 || (waitedMs <= REINSERTION_HOLD_MS
            && this.oldShipThere(current))) {
            return;
        }
        this.reinsertionInFlight = true;
        void this.reinsertBatch(batch).finally(() => {
            this.reinsertionInFlight = false;
        });
    }

    /** Whether the room still has a player ship of this peer's old
     * connections. */
    private oldShipThere(current: string): boolean {
        const stale = new Set([...this.ownPeerIds].filter(id => id !== current));
        return this.core.stampedWith(stale).some(uuid =>
            this.core.encodedEntity(uuid)?.components.some(([name, data]) =>
                name === ControlledByComponent.name
                && stale.has((data as { peerId: string }).peerId)));
    }

    /** Counts the ticks since it last did into `oldConnectionHeld`. */
    private waitedForOldConnection(): number {
        const { tick } = this.rollback;
        const held = this.oldConnectionHeld;
        // (A rebuild may have put the clock back.)
        const ticks = Number.isFinite(held.tick)
            ? Math.max(0, tick - held.tick) : 0;
        held.ms += ticks * SIMULATION_STEP_MS / this.roomClock.speedAt(tick);
        held.tick = tick;
        return held.ms;
    }

    /**
     * Whether the room's log has anything of this peer's old connections on
     * ticks still to come: a lift-off it had stamped ahead, and the
     * removePeer after it. A fleet put back before those is refused for the
     * ships they bring, and loses the rest to the removal.
     */
    private oldConnectionStillToLeave(current: string): boolean {
        return this.rollback.futureInputs().flat().some(({ peerId, inputs }) =>
            (peerId !== undefined && this.isStaleOwnId(peerId, current))
            || inputs.some(input => input.kind === 'removePeer'
                && this.isStaleOwnId(input.peerId, current)));
    }

    /** The id that replaces `uuid` in a room that started over; undefined
     * for one that no room makes, which is kept. */
    private freshIdOf(uuid: string): string | undefined {
        const systemId = this.core.systemId;
        if (systemId === undefined || !roomCouldMint(systemId, uuid)) {
            return undefined;
        }
        let fresh = this.freshIds.get(uuid);
        if (fresh === undefined) {
            fresh = v4();
            this.freshIds.set(uuid, fresh);
        }
        return fresh;
    }

    /**
     * What the client put in for the room this host was in before `join`
     * (a lift-off while the server restarted) and no tick has taken yet:
     * off the old room's names and clock, like the fleet that was in it.
     */
    private enterNewRoom() {
        // An id that a room makes may be another ship's here. Whatever has
        // another kind of id is in the client's hands as before: the records
        // that put it in and took it out again may both be on their way.
        const systemId = this.core.systemId;
        for (const uuid of this.takenOut) {
            if (systemId !== undefined && roomCouldMint(systemId, uuid)) {
                this.takenOut.delete(uuid);
            }
        }
        this.pendingInputs = this.pendingInputs.map(input =>
            input.kind === 'addEntity' ? {
                ...input, entity: this.fromOldRoom(input.entity),
            } : input);
    }

    private fromOldRoom(entity: EncodedEntity): EncodedEntity {
        return this.core.staging.offOldClock(withFreshIds(entity,
            id => this.freshIdOf(id), id => this.reinsertions.has(id)
                || this.preResyncFleet?.has(id) === true),
            this.preResyncTime);
    }

    /**
     * Stages a batch's game data in this world, before it is scheduled
     * synchronously as one record: a resync's genesis restore keeps the
     * caches, but a capture replayed onto a rebuilt world must not assume
     * it. Overridable for failure-path tests, as stageRecords is.
     */
    protected async stageReinsertions(batch: EncodedEntity[]): Promise<void> {
        await this.core.staging.entities(batch, 'a re-inserted entity');
    }

    private async reinsertBatch(batch: ReinsertionBatch) {
        const timeline = this.roomTimeline;
        try {
            await this.stageReinsertions(batch.map(({ entity }) => entity));
        } catch (error) {
            for (const { captured } of batch) {
                const pending = this.reinsertions.get(captured);
                if (pending && ++pending.attempts >= REINSERTION_MAX_ATTEMPTS) {
                    this.reinsertions.delete(captured);
                }
            }
            console.error('Failed to stage a re-entry\'s fleet:', error);
            return;
        }
        if (this.resyncing || this.roomTimeline !== timeline) {
            // The world is being rebuilt, or was, perhaps from another
            // room: the batch was made for the one before it. Everything
            // still waits, and is looked at again after the rejoin.
            return;
        }
        this.queuedReinsertions.clear();
        for (const { captured, uuid, entity, restarted } of batch) {
            // Still wanted (a later re-entry may have re-queued it, and the
            // world may have changed while staging awaited)?
            const pending = this.reinsertions.get(captured);
            if (!pending || this.core.stampsOf(uuid) !== undefined) {
                continue;
            }
            this.reinsertions.delete(captured);
            this.refusedInsertions.delete(captured);
            this.queuedReinsertions.set(uuid, { captured, pending });
            if (uuid !== captured) {
                this.renamed.set(captured, uuid);
                this.heldOrders = this.heldOrders.map(order =>
                    orderedShip(order) === captured
                        ? orderTo(order, uuid) : order);
            }
            const own = entity.components.some(([name]) =>
                name === ControlledByComponent.name);
            if (own) {
                this.owedControls = uuid;
            }
            const ship = own ? this.withFireHeld(entity) : entity;
            this.schedule({ kind: 'addEntity', uuid, entity: restarted
                ? this.core.staging.offOldClock(ship, restarted.leftAt) : ship });
        }
        // Behind the ships, and before whatever is asked of them next.
        this.pendingInputs.push(...this.freedOrders());
        this.logRollbackEvent('reinserted', { entities: batch.length });
    }

    /** The player's ship as it is put back: its triggers are for what the
     * player holds then (tellHeldControls), not for what was held when it was
     * captured. (Escorts fire by their own orders, which they keep.) */
    private withFireHeld(ship: EncodedEntity): EncodedEntity {
        return { ...ship, components: ship.components.map(([name, data]) => {
            const weapons = name === WeaponsStateComponent.name ? WeaponsState.decode(data) : undefined;
            return weapons && !isLeft(weapons)
                ? [name, WeaponsState.encode(coldWeapons(weapons.right))] : [name, data];
        }) };
    }

    /**
     * Tells the player's ship that was put back what the player holds down
     * now. A captured ship has the marks of the keys (LASTING_ACTIONS), but
     * not the keys. So it went on firing, turning or thrusting until the next
     * key, when the release was for a tick that the room never had, or came
     * while the ship was in no world; and what was still held stopped with
     * the next key.
     *
     * A tick after the ship is in the world: on the tick that brings it, its
     * weapons do not listen yet. Before whatever else waits: that is newer.
     */
    private tellHeldControls() {
        const own = this.communicator?.uuid;
        if (this.owedControls === undefined || own === undefined
            || !this.core.stampsOf(this.owedControls)?.includes(own)) {
            return;
        }
        const ship = this.core.encodedEntity(this.owedControls)?.components;
        if (!ship?.some(([name, data]) => name === ControlledByComponent.name
            && (data as { peerId?: unknown } | null)?.peerId === own)) {
            return;
        }
        this.owedControls = undefined;
        // An autopilot steers, whatever the keys say, and ends with any of
        // those that are the player's own hand on the helm.
        const flown = ship.some(([name]) => name === AutopilotComponent.name);
        const controls: SimulationInput[] = [{
            kind: 'control', events: LASTING_ACTIONS
                .filter(action => !flown || !AUTOPILOT_CANCEL_ACTIONS.has(action))
                // (As the page told it: a jump key that was pressed after the
                // arrival is not one that was held through it.)
                .map(action => ({ action, state: this.held.get(action) ?? false })),
        }];
        if (this.heldStick && !flown) {
            controls.push({ kind: 'analogControl', ...this.heldStick });
        }
        this.pendingInputs.unshift(...controls);
    }

    /**
     * The room refused one of this peer's insertions (#354; the archive
     * reports every refusal once, rollback_relay.ts reportRefusal). Logged
     * once per notice. Then, by what the notice says about identity:
     *
     *  - The room stamped the record with an id this host has NEVER held:
     *    its view of its own identity is behind the socket's. Normally the
     *    forwarded identity is a moment away (and its change re-enters);
     *    if it has not arrived within the grace (IDENTITY_GRACE_MS), no
     *    re-entry under the id this host has can ever be accepted, and the
     *    failure is reported (giveUpIdentityRecovery) instead of looping.
     *  - The refused entity is in this world under one of this peer's
     *    other, STALE ids: it re-enters, re-stamped — at most
     *    MAX_REFUSAL_REENTRIES times, then the failure is reported.
     *  - Anything else is the room's deterministic verdict, which no
     *    re-entry would change.
     */
    private handleRefusal(notice: InputRefusedNotice) {
        console.warn(`The room refused this peer's ${notice.input} of `
            + `${notice.uuid} (record tick ${notice.tick}): ${notice.reason}`);
        this.logRollbackEvent('inputRefused', {
            uuid: notice.uuid, recordTick: notice.tick,
        });
        // Whatever else follows, the room never took this entity from us:
        // its absence there is no verdict (scheduleReinsertions).
        this.refusedInsertions.add(notice.uuid);
        if (this.identityRecoveryFailed) {
            return;
        }
        if (!this.ownPeerIds.has(notice.peer)) {
            this.unknownIdentity ??= { peer: notice.peer, since: Date.now() };
            return;
        }
        const insertedStale = this.core.stampsOf(notice.uuid)
            ?.some(id => this.isStaleOwnId(id, notice.peer));
        if (!insertedStale) {
            return;
        }
        if (this.refusalReentries >= MAX_REFUSAL_REENTRIES) {
            this.giveUpIdentityRecovery(`giving up after `
                + `${MAX_REFUSAL_REENTRIES} re-entries`);
            return;
        }
        this.refusalReentries++;
        this.reenter();
    }

    /** handleRefusal's wait for an identity the room knows and this host
     * does not (yet): cleared once it arrives, fatal past the grace. */
    private checkUnknownIdentity() {
        if (!this.unknownIdentity || this.identityRecoveryFailed) {
            return;
        }
        if (this.ownPeerIds.has(this.unknownIdentity.peer)) {
            this.unknownIdentity = undefined;
            return;
        }
        if (Date.now() - this.unknownIdentity.since > this.identityGraceMs) {
            this.giveUpIdentityRecovery('the room knows this peer as '
                + `${this.unknownIdentity.peer}, which this host never learned`);
        }
    }

    /**
     * The room keeps refusing this peer's fleet, and re-entering cannot
     * change that: stop, through the resync give-up's terminal path (#333,
     * failTerminally) — the host freezes for good, the next frame carries
     * `resyncFailed` once, and the client saves, freezes the universe and
     * offers its Reload button (client/resync_failure.ts, the client's
     * `desynced` state). status().identityRecoveryFailed says which of the
     * two give-ups it was.
     */
    private giveUpIdentityRecovery(why: string) {
        if (this.identityRecoveryFailed || this.resyncFailed) {
            return;
        }
        this.identityRecoveryFailed = true;
        this.unknownIdentity = undefined;
        console.error('The room refuses this peer\'s fleet under the identity '
            + `this host has; ${why}.`);
        this.logRollbackEvent('identityRecoveryFailed');
        this.failTerminally({ cause: 'identity' });
    }

    /**
     * The ONE terminal give-up (#333): a resync out of attempts, or an
     * identity recovery the room keeps refusing (#354). Freezes the host
     * for good (see `resyncFailed`); snapshot() then reports it once.
     * Idempotent.
     */
    private failTerminally(detail: Record<string, string | number>) {
        if (this.resyncFailed) {
            return;
        }
        this.resyncFailed = true;
        this.lastJoinSucceeded = false;
        this.remoteInputs = [];
        this.remoteInputsGeneration++;
        this.pendingInputs = [];
        this.queuedEvents = [];
        this.reinsertions.clear();
        this.heldOrders = [];
        this.logRollbackEvent('resyncFailed', detail);
        // Terminal (#333 / #371): this peer is frozen until reload and must
        // stop counting in the room's speed vote so a frozen "no" cannot pin
        // the room at 1x.
        this.localSpeedVote = { wantFast: false, inSpace: false };
        this.publishSpeedVote();
    }

    status(): SimulationStatus {
        return {
            tick: this.rollback.tick,
            desyncCount: this.desyncCount,
            joined: this.lastJoinSucceeded,
            rollbackEvents: Object.fromEntries(this.rollbackEventCounts),
            leadMs: this.leadMs(),
            rollbackDepth: {
                count: this.rollbackCount, sum: this.rollbackDepthSum,
                max: this.rollbackMaxDepth,
            },
            ...(this.directGain.count > 0 ? {
                directGainMs: this.directGain.sumMs / this.directGain.count,
            } : {}),
            ...(this.resyncFailed ? { resyncFailed: true } : {}),
            ...(this.coreRefusal !== undefined
                ? { coreRefusal: this.coreRefusal } : {}),
            ...(this.identityRecoveryFailed
                ? { identityRecoveryFailed: true } : {}),
            ...(this.recoveringSince !== undefined && !this.resyncFailed ? {
                recovery: {
                    since: this.recoveringSince,
                    waitingFor: this.wasConnected ? 'room' : 'connection',
                },
            } : {}),
        };
    }

    /** Cumulative rollback depth statistics for E2E / diagnostics (#371). */
    rollbackStats(): { count: number, maxDepth: number, meanDepth: number } {
        return {
            count: this.rollbackCount,
            maxDepth: this.rollbackMaxDepth,
            meanDepth: this.rollbackCount > 0
                ? this.rollbackDepthSum / this.rollbackCount : 0,
        };
    }

    perfCounters(): SimulationPerfCounters {
        const now = perfNow();
        const window = this.perf;
        this.perf = emptyPerfWindow(now);
        const { startedAt, ...counters } = window;
        return { ...counters, windowMs: now - startedAt };
    }

    entityHashes(): SimulationHashes {
        return this.core.hashes();
    }

    rewind(ticks: number): boolean {
        if (this.resyncFailed) {
            return false;
        }
        // True time travel: restore the past and continue from there,
        // discarding the abandoned future. (rollbackTo, by contrast,
        // replays the inputs back to the present - the netcode
        // primitive - which is a visual no-op.)
        const rewound = this.rollback.rewindTo(this.rollback.tick - ticks);
        if (rewound) {
            this.logRollbackEvent('rewind', { ticks });
            // The discarded future's records are gone with it.
            this.lastRecordTick = Math.min(this.lastRecordTick,
                this.rollback.tick);
            this.lastLoggedTick = Math.min(this.lastLoggedTick,
                this.rollback.tick);
            // Queued events from the discarded future name ticks that
            // no longer exist; and the re-lived timeline's events
            // should fire afresh (time travel re-lives them), so the
            // forwarded horizon comes back with the clock.
            this.queuedEvents = this.queuedEvents.filter(event =>
                event.tick === undefined || event.tick <= this.rollback.tick);
            this.eventsForwardedThrough = Math.min(
                this.eventsForwardedThrough, this.rollback.tick);
            // Checkpoint hashes from the discarded future would report a
            // timeline that no longer exists.
            for (const tick of this.checkpointHashes.keys()) {
                if (tick > this.rollback.tick) {
                    this.checkpointHashes.delete(tick);
                }
            }
        }
        return rewound;
    }

    controlEvents(events: ControlEvent[]) {
        for (const { action, state } of events) {
            if (state === false) {
                this.held.delete(action);
            } else {
                this.held.set(action, state);
            }
        }
        this.schedule({ kind: 'control', events });
    }

    analogControl(control: AnalogControlState) {
        this.heldStick = control.heading === null && control.throttle === null
            ? undefined : { heading: control.heading, throttle: control.throttle };
        this.schedule({
            kind: 'analogControl',
            heading: control.heading,
            throttle: control.throttle,
        });
    }

    setTarget(target: string | null) {
        this.schedule({ kind: 'setTarget', target });
    }

    setPlanetTarget(target: string | null) {
        this.schedule({ kind: 'setPlanetTarget', target });
    }

    autopilot(target: string | null) {
        this.schedule({ kind: 'autopilot', target });
    }

    setTurretAim(accurate: boolean) {
        this.schedule({ kind: 'setTurretAim', accurate });
    }

    jettisonCargo() {
        this.schedule({ kind: 'jettisonCargo' });
    }

    hail(action: HailAction) {
        this.schedule({ kind: 'hail', action });
    }

    /**
     * An escort-management action from the comm dialog (escort_action.ts).
     *
     * NOTHING IS STAGED, unlike acceptMission or addEntity: no escort
     * action builds a ship on the tick its record lands. A release only
     * drops components, and queueing an upgrade only writes the target
     * class's id onto the escort's ownership marker — the class is loaded
     * (and the hull actually swapped) by the client that settles the deal
     * at lift-off, spaceport/escort_deals.ts. Kept async so the bridge
     * interface, and every caller's `await`, are unchanged.
     */
    async escortAction(action: EscortAction) {
        this.schedule({ kind: 'escortAction', action });
    }

    /**
     * A lost bay fighter's round back to its carrier's bay (issue #258,
     * escorts/bay_plugin.ts applyRefundFighter). Stages the bay wëap
     * first — the refund's ceiling reads it from this worker's own
     * cache — the same closure loadInputRecordsGameData stages for every
     * other world applying the record.
     */
    async refundFighter(refund: FighterRefund) {
        await this.core.staging.weapons([refund.bayWeaponId]);
        this.schedule({ kind: 'refundFighter', refund });
    }

    /**
     * An in-flight mission acceptance (mission_accept.ts). Stages the
     * mission's special/aux ships BEFORE scheduling, exactly as addEntity
     * stages its single one — applying (and replaying) the input has to
     * be synchronous, so every entity's game-data closure must already be
     * loaded when the record lands.
     */
    async acceptMission(accepted: AcceptedMission) {
        await this.core.staging.entities((accepted.ships ?? []).map(
            ship => ship.entity as EncodedEntity), 'mission ship');
        // The outfits the accept GRANTS are staged like the ships: this
        // worker's cache is its own (the display side warming its
        // cache does not warm it), and applying the grant rebuilds the
        // player's weapons/physics from the cache on the very tick the
        // record lands — and so is the class an OnAccept `Cxxx` / `Exxx`
        // / `Hxxx` changes the player to. Same closure
        // loadInputRecordsGameData stages for every other world applying
        // this record.
        await this.core.staging.setString(accepted);
        this.schedule({ kind: 'acceptMission', accepted });
    }

    /**
     * An in-flight mission refusal whose OnRefuse did something
     * (mission_accept.ts RefusedMissionType). Stages what the result
     * names — granted outfits, the class a change of ship goes to —
     * BEFORE scheduling, as acceptMission does, so applying it (and
     * replaying it) is synchronous.
     */
    async refuseMission(refused: RefusedMission) {
        await this.core.staging.setString(refused);
        this.schedule({ kind: 'refuseMission', refused });
    }

    /**
     * An in-flight abort of one of the player's own missions
     * (mission_accept.ts AbortedMissionType). Its OnAbort can grant
     * outfits or change the ship like any set string, so what it names
     * is staged BEFORE scheduling, as for a refusal.
     */
    async abortMission(aborted: AbortedMission) {
        await this.core.staging.setString(aborted);
        this.schedule({ kind: 'abortMission', aborted });
    }

    /**
     * The capture prompt's "Use As My Ship" (encounters/boarding_plugin.ts
     * CapturedShipType): the new hull's name and its set strings' deltas.
     * Both hulls are already in the world, so their classes and outfits
     * are staged; what the set strings name (a granted outfit, a change of
     * ship) is staged BEFORE scheduling, as for an abort.
     */
    async captureShip(capture: CapturedShip) {
        await this.core.staging.setString(capture);
        this.schedule({ kind: 'captureShip', capture });
    }

    /**
     * A stellar's OnDominate / OnRelease (encounters/tribute.ts
     * StellarSetStringType): the deltas of the string the simulation owed
     * the pilot. What the string names (a granted outfit, a change of
     * ship) is staged BEFORE scheduling, as for an abort.
     */
    async stellarSetString(record: StellarSetString) {
        await this.core.staging.setString(record);
        this.schedule({ kind: 'stellarSetString', record });
    }

    /**
     * A mission's OnShipDone or in-flight OnFailure
     * (missions/mission_set_string_record.ts MissionSetStringType): the
     * deltas of the string the simulation marked owed. What the string
     * names is staged BEFORE scheduling, as for an abort.
     */
    async missionSetString(record: MissionSetString) {
        await this.core.staging.setString(record);
        this.schedule({ kind: 'missionSetString', record });
    }

    /**
     * A nëbu's OnExplore (missions/nebula_explored_record.ts
     * NebulaExploredType): bit deltas only, so nothing to stage.
     */
    nebulaExplored(record: NebulaExplored) {
        this.schedule({ kind: 'nebulaExplored', record });
    }

    stepAndSnapshot(count = 1): StepResult {
        const start = perfNow();
        this.step(count);
        const hostMs = perfNow() - start;
        const frame = this.snapshot();
        return { hostMs, frame, leadMs: this.leadMs() };
    }

    snapshot(): SimulationFrame {
        const started = perfNow();
        try {
            return this.snapshotUntimed();
        } finally {
            const perf = this.perf;
            const elapsed = perfNow() - started;
            perf.snapshotCalls++;
            perf.snapshotMs += elapsed;
            if (elapsed > perf.snapshotMaxMs) {
                perf.snapshotMaxMs = elapsed;
            }
        }
    }

    private engineLeft(back: boolean): Pick<SimulationFrame, 'engineLeft'> {
        if (this.coreRefusal === undefined || this.toldBack) {
            return {};
        }
        this.toldBack = back;
        return {
            engineLeft: {
                reason: this.coreRefusal, back,
                // (Not of `recovery`: that is over before the room is asked
                // once more under a new id, and the frames are empty still.)
                ...(back || this.resyncFailed ? {}
                    : { waitingFor: this.wasConnected ? 'room' : 'connection' }),
            },
        };
    }

    private snapshotUntimed(): SimulationFrame {
        if (this.resyncFailed) {
            // Frozen (#333): no state ever leaves the genesis world the
            // failed recovery left behind, so the display holds the last
            // real frame. The failure itself is announced exactly once.
            const announce = !this.resyncFailureReported;
            this.resyncFailureReported = true;
            return {
                added: [], changed: [], removed: [], events: [],
                ...(announce ? { resyncFailed: true, ...this.engineLeft(false) } : {}),
                ...(announce && this.joinRefusal !== undefined
                    ? { resyncRefusal: this.joinRefusal } : {}),
            };
        }
        if (this.resyncing) {
            // Mid-resync the world is a genesis reconstruction being
            // replayed forward; serializing it would flash pre-join
            // state onto the display (and once made the old client-side
            // autopilot, seeing its ship vanish, cancel itself). Hold
            // the frame (and the queued events) until the resync
            // lands; the first post-resync snapshot diffs against
            // lastSent as usual.
            return {
                added: [], changed: [], removed: [], events: [],
                ...this.engineLeft(false),
                reentering: true,
            };
        }
        // First: a core may give its events as late as this.
        const { added, changed, removed, packedProjectiles } =
            this.core.frame();
        const events = this.queuedEvents;
        this.queuedEvents = [];
        // Everything stepped so far is now in the display's hands: any
        // re-execution of these ticks (rollback resimulation) must not
        // queue its events again.
        this.eventsForwardedThrough = this.rollback.tick;
        for (const [old, uuid] of this.renamed) {
            if (this.core.stampsOf(uuid) !== undefined) {
                this.renamed.delete(old);
            }
        }
        if (this.leftOnDisplay) {
            const kept = new Set(added.map(([uuid]) => uuid));
            removed.push(...this.leftOnDisplay.filter(uuid => !kept.has(uuid)));
            this.leftOnDisplay = undefined;
        }

        const speedState = this.roomClock.speedState;
        const roomSpeed = speedState ? {
            speed: this.roomClock.speedAt(this.rollback.tick),
            targetSpeed: speedState.speed,
            atTick: speedState.atTick,
            fastVotes: speedState.fastVotes,
            totalVoters: speedState.totalVoters,
            wantFast: this.localSpeedVote?.wantFast ?? false,
            inSpace: this.localSpeedVote?.inSpace ?? true,
        } : undefined;

        return {
            added,
            changed,
            removed,
            ...(packedProjectiles ? { packedProjectiles } : {}),
            time: this.core.time,
            events,
            pacing: this.roomClock.pacing(this.rollback.tick),
            ...(roomSpeed ? { roomSpeed } : {}),
            ...(this.roomTimeline !== undefined
                ? { timeline: this.roomTimeline } : {}),
            ...this.engineLeft(true),
            ...(this.ownShipWaits() ? { reentering: true } : {}),
        };
    }

    /** Whether the player's own ship waits to be put back (reenter), or is
     * queued for a tick that has not come: until that, it is in no world. */
    private ownShipWaits(): boolean {
        return this.owedControls !== undefined || [...this.reinsertions.values()].some(({ entity }) =>
            entity.components.some(([name]) =>
                name === ControlledByComponent.name));
    }

    /**
     * Forgets all previously sent state so the next snapshot resends
     * every entity in full.
     */
    resetSync() {
        this.core.resetFrames();
    }

    async addEntity(uuid: string, entity: EncodedEntity) {
        // Peer-local markers (PlayerShipSelector) must not cross the
        // wire: every peer derives its own from ControlledBy, and a
        // marker arriving in a record would briefly crown this ship
        // "the local player" on every other peer. Solo play (no room)
        // keeps them: they are the no-peer fallback.
        const communicator = this.communicator;
        const timeline = this.roomTimeline;
        if (communicator?.uuid) {
            entity = {
                ...entity,
                components: [...entity.components].filter(
                    ([name]) => !PEER_LOCAL_COMPONENTS.has(name)),
            };
        }
        // Stage, load, then schedule: the entity's transitive game
        // data closure is loaded before the insertion input is
        // recorded, so applying (and replaying) the input is
        // synchronous.
        await this.core.staging.entities([entity], 'entity');
        if (timeline !== undefined && this.roomTimeline !== timeline) {
            // Another room was joined while it loaded (enterNewRoom).
            entity = this.fromOldRoom(entity);
        }
        this.takenOut.delete(uuid);
        this.renamed.delete(uuid);
        if (this.owedControls === uuid) {
            // The one that was put back was gone before it was told.
            this.owedControls = undefined;
        }
        this.schedule({ kind: 'addEntity', uuid, entity });
    }

    /** Forgets the old ids that are another ship of the player's by now. */
    private forgetReused() {
        for (const old of this.renamed.keys()) {
            if (this.core.stampsOf(old)?.some(id => this.ownPeerIds.has(id))) {
                this.renamed.delete(old);
            }
        }
    }

    /** Takes out of `heldOrders` those whose ship no longer waits. */
    private freedOrders(): SimulationInput[] {
        const waits = (order: SimulationInput) =>
            this.reinsertions.has(orderedShip(order)!);
        const freed = this.heldOrders.filter(order => !waits(order));
        this.heldOrders = this.heldOrders.filter(waits);
        return freed;
    }

    /** Takes a ship out of the world for the client to hold (a docking, a
     * gate's carried escorts). A re-entry that captured it must not put it
     * back: it would be in space and in the client's hands. */
    removeEntity(uuid: string) {
        uuid = this.renamed.get(uuid) ?? uuid;
        this.takenOut.add(uuid);
        for (const captured of [this.reinsertions, this.queuedReinsertions,
            this.preResyncFleet, this.disconnectFleet]) {
            captured?.delete(uuid);
        }
        this.schedule({ kind: 'removeEntity', uuid });
    }

    setPlayerJumpRoute(route: string[]) {
        this.schedule({ kind: 'setJumpRoute', route });
    }

    /**
     * Non-simulation control: publishes this peer's Caps Lock 2x speed vote
     * and whether it is in space to the relay when changed (#371). Never
     * enters the simulation input log.
     */
    setSpeedVote(wantFast: boolean, inSpace: boolean) {
        if (this.resyncFailed) {
            // Frozen for good (#333): failTerminally already withdrew this
            // peer's vote; do not re-enter the voter pool before reload.
            return;
        }
        const communicator = this.communicator;
        const changed = this.localSpeedVote?.wantFast !== wantFast
            || this.localSpeedVote?.inSpace !== inSpace
            || (communicator?.uuid !== undefined
                && this.speedVoteSentForPeer !== communicator.uuid);
        this.localSpeedVote = { wantFast, inSpace };
        if (changed) {
            this.publishSpeedVote();
        }
    }

    private publishSpeedVote() {
        if (!this.localSpeedVote) {
            return;
        }
        const communicator = this.communicator;
        const server = relayServer(communicator);
        if (!communicator || !server) {
            return;
        }
        this.speedVoteSentForPeer = communicator.uuid;
        communicator.sendMessage(wrapRollbackMessage({
            kind: 'speedVote',
            wantFast: this.localSpeedVote.wantFast,
            inSpace: this.localSpeedVote.inSpace,
        }), server);
    }

    /** Debug "Add Enemy": one makeNpc ship near the system center. */
    async spawnNpc(shipId: string) {
        await this.scheduleNpcs([shipId], false);
    }

    /**
     * Debug "Add 25 Enemies": one makeNpc ship per id, each at a uniformly
     * random point of the system (scatter_spawn.ts: its stellars' box plus
     * a margin) with a random heading. One bridge call: the ships are
     * staged in parallel, then every insertion is scheduled together, so
     * they all land in the same tick's input record.
     */
    async spawnNpcsAcrossSystem(shipIds: readonly string[]) {
        await this.scheduleNpcs(shipIds, true);
    }

    private async scheduleNpcs(shipIds: readonly string[], scattered: boolean) {
        const npcs = await this.core.staging.npcs(shipIds, scattered, () => {
            const communicator = this.communicator;
            if (!communicator?.uuid) {
                throw new Error("Expected communicator uuid to exist before spawning NPC");
            }
            return communicator.uuid;
        });
        // Each spawn becomes an insertion input: staged host-side, then
        // scheduled, so replaying it is deterministic. No await between
        // them: a batch goes out in one tick's record.
        for (const entity of npcs) {
            this.schedule({ kind: 'addEntity', uuid: v4(), entity });
        }
    }

    /** Left for good (close). */
    private closed = false;

    /**
     * The page has left the system, and this worker goes on to another one
     * (client/kept_worker.ts; any other worker just ends). The host is frozen
     * as after a lost sync: what is still under way in it, a join, a resync or
     * a staging, comes to its end and changes nothing, and nothing more is
     * sent. The core is closed when this returns. Its communicator is to be
     * closed with it: nothing is heard from then on.
     *
     * True if the core can be had again by another system: it never refused.
     */
    close(): boolean {
        const sound = this.core.refusal === undefined && this.coreRefusal === undefined;
        if (!this.closed) {
            this.closed = true;
            this.resyncFailed = true;
            this.communicator = undefined;
            this.remoteInputs = [];
            this.remoteInputsGeneration++;
            this.pendingInputs = [];
            this.queuedEvents = [];
            this.heldOrders = [];
            this.reinsertions.clear();
            this.core.close();
        }
        return sound;
    }
}
