import { Communicator } from "nova_ecs/plugins/multiplayer_plugin";
import { distinctUntilChanged, filter, skip, Subscription } from "rxjs";
import { warnThrottled } from "../common/log_throttle.js";
import { InputRecord, PROTOCOL_VERSION, RollbackProtocolMessage, SpeedVote, unwrapRollbackMessage, wrapRollbackMessage, DataDeclaration } from "./rollback_protocol.js";
import { liveWireFingerprint } from "./wire_schemas.js";

/**
 * The bridge host's side of the rollback protocol transport: which
 * room messages it accepts (server-originated only) and how a join's
 * catch-up is requested. The message shapes and codecs themselves
 * live in rollback_protocol.ts.
 */

/** The relay this peer publishes to, if it is in a room with one. */
export function relayServer(communicator: Communicator | undefined): string | undefined {
    return communicator?.uuid
        ? [...communicator.servers.value][0] : undefined;
}

/** What the host does with each relayed rollback message. */
export interface RollbackMessageHandlers {
    inputs(record: InputRecord): void;
    tickSync(tick: number, settled: number): void;
    inputLog(records: InputRecord[]): void;
    desync(tick: number, hashes: [string, string][], canonical?: string): void;
    desyncDumpRequest(): void;
    /** The room refused one of this peer's insertions (#354). Optional:
     * a receiver that does not handle it ignores it, as before. */
    inputRefused?(notice: InputRefusedNotice): void;
    /** The room's clock speed and vote tally (#371). Optional so older
     * test doubles do not have to implement it. */
    roomSpeed?(notice: RoomSpeedMessage): void;
}

export type InputRefusedNotice =
    Extract<RollbackProtocolMessage, { kind: 'inputRefused' }>;

export type RoomSpeedMessage =
    Extract<RollbackProtocolMessage, { kind: 'roomSpeed' }>;

/**
 * Receives relayed rollback-protocol messages from the room and
 * dispatches them to the handlers.
 */
export function subscribeRollbackMessages(
    communicator: Communicator, handlers: RollbackMessageHandlers): Subscription {
    return communicator.messages.subscribe(({ source, message }) => {
        // Trust model item 4 (rollback_protocol.ts): every legitimate
        // rollback message a peer receives is server-originated — the relay is the single
        // fan-out, and it stamps each record's peerId with the
        // socket it came from. Anything from another source is a
        // forgery (a tickSync to derail pacing, a desync naming us,
        // a record wearing our own peerId/seq to move our applied
        // inputs, an inputLog steering our ship as "us") and is
        // dropped. The server also no longer relays client-chosen
        // destinations (communicator_server.ts), so this is belt
        // and braces.
        if (!communicator.servers.value.has(source)) {
            warnThrottled(`bridge-source:${source}`, () =>
                `Ignoring rollback message from non-server peer ${source}`);
            return;
        }
        const rollbackMessage = unwrapRollbackMessage(message);
        if (!rollbackMessage) {
            return;
        }
        switch (rollbackMessage.kind) {
            case 'inputs':
                handlers.inputs(rollbackMessage.record);
                break;
            case 'tickSync':
                handlers.tickSync(rollbackMessage.tick, rollbackMessage.settled);
                break;
            case 'inputLog':
                handlers.inputLog(rollbackMessage.records);
                break;
            case 'desync':
                handlers.desync(rollbackMessage.tick,
                    rollbackMessage.hashes, rollbackMessage.canonical);
                break;
            case 'desyncDumpRequest':
                // The server wants this peer's state history as a
                // reference (e.g. its own archive was outvoted).
                handlers.desyncDumpRequest();
                break;
            case 'inputRefused':
                handlers.inputRefused?.(rollbackMessage);
                break;
            case 'roomSpeed':
                handlers.roomSpeed?.(rollbackMessage);
                break;
        }
    });
}

export type CatchUpMessage = Extract<RollbackProtocolMessage, { kind: 'catchUp' }>;

/**
 * Keeps a peer's joinRequests apart, over all its reconstructions: each costs
 * the server a full catch-up reply, and a connection that flaps asks again
 * every time it comes up. The player has no ship while a request waits, so
 * what a reconnect needs goes at once (one lost with the connection, one on
 * the next, one more if the id was late; and the same again soon after, at
 * least in part). Only past that are they held to two a second.
 */
export class JoinRequestPace {
    private static readonly BURST = 4;
    private static readonly INTERVAL_MS = 500;
    /** When the requests made so far are all paid for. */
    private paidAt = -Infinity;

    /** How long the next request has to wait, in ms. */
    get wait(): number {
        const { BURST, INTERVAL_MS } = JoinRequestPace;
        return Math.max(0,
            this.paidAt - performance.now() - (BURST - 1) * INTERVAL_MS);
    }

    note() {
        this.paidAt = Math.max(this.paidAt, performance.now())
            + JoinRequestPace.INTERVAL_MS;
    }
}

/**
 * Asks the relay for a catch-up (the input log, plus a baseline when
 * it has one), retrying until it answers or `timeoutMs` passes.
 * `onCatchUp` runs synchronously on the reply, before the returned
 * promise settles, so the caller's bookkeeping happens ahead of any
 * microtask that could observe the reply. A `joinRefused` (the relay's
 * wire schema differs) ends the attempt at once, with the reason
 * logged: retrying would be refused again. A `joinWarning` (the room
 * declared a different system order, #155) is logged and the join
 * goes on. `systems` is this peer's system-order hash
 * (system_order.ts), declared on every request.
 *
 * A connection that goes down takes the request, or its answer, with it, so
 * the relay is asked again as soon as there is another one. Waiting for the
 * next retry instead left up to three seconds in which the server could
 * start over, and what its room had decided about this peer's ships since
 * the drop (#354, disowned) was never heard.
 *
 * `request` names the reconstruction (rollback_protocol.ts joinRequest): a
 * reply to another one is ignored. Such a reply was built before this peer's
 * latest records were logged, and their echoes have come and gone by the time
 * it arrives, so a world rebuilt from it would never have them.
 */
export function requestCatchUp(
    communicator: Communicator,
    { timeoutMs, fresh, request: id, systems, speedVote, data, onRefused,
        pace = new JoinRequestPace() }:
        {
            timeoutMs: number, fresh: boolean, request?: string,
            systems?: string, speedVote?: SpeedVote,
            /** This peer's game data (bring-your-own data), declared on every request. */
            data?: DataDeclaration,
            /** Told the relay's reason when it refuses the join. */
            onRefused?: (reason: string) => void,
            /** Shared by all of a peer's requests. */
            pace?: JoinRequestPace,
        },
    onCatchUp: (catchUp: CatchUpMessage) => void,
): Promise<CatchUpMessage | undefined> {
    return new Promise<CatchUpMessage | undefined>(resolve => {
        const subscription = communicator.messages.subscribe({ complete: () => {
            // (The worker left the system: worker_room_communicator.ts. If it had
            // already, this is called before there is anything to stop.)
            queueMicrotask(() => { stop(); resolve(undefined); });
        }, next: ({ source, message }) => {
            // Only the relay answers a join; a catchUp from anyone
            // else would hand us a fabricated world to reconstruct.
            if (!communicator.servers.value.has(source)) {
                return;
            }
            const rollbackMessage = unwrapRollbackMessage(message);
            if (rollbackMessage?.kind === 'catchUp') {
                // (A relay double may not repeat it.)
                if (rollbackMessage.request !== undefined
                    && rollbackMessage.request !== id) {
                    return;
                }
                stop();
                onCatchUp(rollbackMessage);
                resolve(rollbackMessage);
            } else if (rollbackMessage?.kind === 'joinRefused') {
                stop();
                console.error(`The relay refused the join: ${rollbackMessage.reason}`);
                onRefused?.(rollbackMessage.reason);
                resolve(undefined);
            } else if (rollbackMessage?.kind === 'joinWarning') {
                console.warn(`The relay warned about this join: ${rollbackMessage.reason}`);
            }
        } });
        let held: ReturnType<typeof setTimeout> | undefined;
        const request = () => {
            const server = [...communicator.servers.value][0];
            if (server) {
                // (What is sent with no connection goes nowhere.)
                if (communicator.connected.value) {
                    if (pace.wait > 0) {
                        clearTimeout(held);
                        held = setTimeout(request, pace.wait);
                        return;
                    }
                    pace.note();
                }
                // Resyncs ask for a baseline captured now: the log
                // tail over a fresh baseline is just the transit
                // window, so recovery costs ~200ms instead of the
                // 1-2s rebuild of an up-to-30s-old baseline's tail.
                const schema = liveWireFingerprint();
                communicator.sendMessage(wrapRollbackMessage({
                    kind: 'joinRequest',
                    protocol: PROTOCOL_VERSION,
                    ...(fresh ? { fresh } : {}),
                    ...(id !== undefined ? { request: id } : {}),
                    ...(schema !== undefined ? { schema } : {}),
                    ...(systems !== undefined ? { systems } : {}),
                    ...(speedVote !== undefined ? { speedVote } : {}),
                    ...(data !== undefined ? { data } : {}),
                }), server);
            }
        };
        // The relay may not exist yet when the first peer joins.
        // Space the retries out: every request costs the server a
        // full catch-up reply (baseline + log, megabytes), and
        // stacking those drowns exactly the slow links that need
        // the retry.
        let retry = setInterval(request, 3000);
        const timeout = setTimeout(() => {
            stop();
            resolve(undefined);
        }, timeoutMs);
        subscription.add(communicator.connected.pipe(
            distinctUntilChanged(), skip(1), filter(connected => connected),
        ).subscribe(() => {
            clearInterval(retry);
            retry = setInterval(request, 3000);
            request();
        }));
        const stop = () => {
            clearInterval(retry);
            clearTimeout(held);
            clearTimeout(timeout);
            subscription.unsubscribe();
        };
        request();
    });
}
