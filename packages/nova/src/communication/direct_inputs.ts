import { isLeft } from 'fp-ts/lib/Either.js';
import { Observable } from 'rxjs';
import { MessageType } from './communicator_message.js';
import { InputRecord } from './rollback_protocol.js';
import { inputNeedsStaging } from './simulation_input.js';
import { SocketMessage } from './socket_message.js';
import { decodeWire, firstDifference, WireCodec } from './wire_codec.js';
import { liveWireCodec, WireMessage, WireMessageType } from './wire_schemas.js';

/**
 * ============================================================================
 * Inputs sent straight to the other players (#420)
 * ============================================================================
 *
 * A shortcut beside the server. A player's input record goes to the relay as
 * ever, and a copy goes to each player it has a direct connection to (WebRTC
 * in the browser, client/direct_connections.ts), which takes about half the
 * round trip between the two where the relay's copy takes half of each one's
 * round trip to the server. So the others see a key sooner and roll back less
 * for it. A player's own ship is not affected, and nothing is lost when a
 * direct copy is: the relay's copy still comes.
 *
 * THE SERVER STAYS THE AUTHORITY. A direct copy is PROVISIONAL, a guess at
 * what the relay will log, and the relay's copy is the truth
 * (simulation_bridge_host.ts integrateRemoteInputs has the rule, row by row).
 * The confirmed tick, the checkpoint hashes, the hold and the echo timeout go
 * by the relay alone.
 *
 * What is sent: the record inside the socket's own envelope, through the
 * socket's own codec, so what arrives is what the relay's copy will hold
 * (encoding can change a number). Never a record that needs game data loaded
 * before it applies (inputNeedsStaging): those are rare and large, and take
 * the server's path alone.
 */

/** The host's end of the direct connections. Unordered and unreliable: a
 * message may be lost, repeated, or overtake another. */
export interface DirectInputLink {
    /** To every player this one is connected to directly. */
    send(bytes: Uint8Array): void;
    /** Whether anyone is connected at the moment; when absent, `send` is
     * called for every record. */
    open?(): boolean;
    /** What they sent. `source` is the player at the other end of the
     * connection the bytes arrived on, never what the bytes say. */
    readonly received: Observable<{ source: string, bytes: Uint8Array }>;
}

/** A direct message longer than this is dropped unread, and a record that
 * would make one is not sent: a player's keys of one frame take a few dozen
 * bytes. */
export const DIRECT_INPUTS_MAX_BYTES = 4096;
/** A direct record holds no more inputs than this. */
export const DIRECT_INPUTS_MAX_INPUTS = 32;

/** Whether a record may go directly (see above). */
export function mayGoDirect(record: InputRecord): boolean {
    return record.seq !== undefined
        && record.inputs.length > 0
        && record.inputs.length <= DIRECT_INPUTS_MAX_INPUTS
        && !record.inputs.some(inputNeedsStaging);
}

/** `record` for the direct connections, as the socket would encode it. */
export function encodeDirectInputs(timeline: string, record: InputRecord,
    codec: WireCodec = liveWireCodec()): Uint8Array {
    // (Longer than DIRECT_INPUTS_MAX_BYTES and the other end drops it: the
    // relay's copy is the one that counts.)
    const frame: WireMessage = {
        message: {
            type: MessageType.message,
            message: {
                room: '',
                message: { rollback: { kind: 'directInputs', timeline, record } },
            },
        },
    };
    return codec.encode(SocketMessage.encode(frame));
}

/** The record in a direct message, or undefined for anything else. */
export function decodeDirectInputs(bytes: Uint8Array,
    codec: WireCodec = liveWireCodec()):
    { timeline: string, record: InputRecord } | undefined {
    if (bytes.length > DIRECT_INPUTS_MAX_BYTES) {
        return undefined;
    }
    const decoded = decodeWire(codec, WireMessageType, bytes);
    if (isLeft(decoded)) {
        return undefined;
    }
    const communicator = decoded.right.message;
    const rollback = communicator?.type === MessageType.message
        ? communicator.message.message?.rollback : undefined;
    // (Nor an empty one: nobody sends a record of nothing.)
    return rollback?.kind === 'directInputs'
        && rollback.record.inputs.length > 0
        && rollback.record.inputs.length <= DIRECT_INPUTS_MAX_INPUTS
        ? { timeline: rollback.timeline, record: rollback.record } : undefined;
}

/** Whether two copies of a record hold the same inputs. (A false "no" only
 * costs a rollback.) */
export function sameInputs(a: InputRecord, b: InputRecord): boolean {
    return firstDifference(a.inputs, b.inputs, '') === undefined;
}
