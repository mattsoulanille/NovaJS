import { isLeft } from "fp-ts/lib/Either.js";
import https from "https";
import http from "http";
import { BehaviorSubject, Subject } from "rxjs";
import { v4 } from "uuid";
import { WebSocketServer, WebSocket as NodeWebSocket } from "ws";
import { ChannelServer, MessageWithSourceType } from "./channel.js";
import { SocketMessage } from "./socket_message.js";
import { warnThrottled } from "../common/log_throttle.js";
import {
    shouldAdmitClient, truncateCloseReason, VERSION_MISMATCH_CLOSE_CODE,
    versionFromConnectUrl,
} from "../common/version_handshake.js";
import { RELAY_INPUTS_MAX_BYTES, RelayInputAllowance } from "./relay_input_limits.js";
import { decodeWire, WireCodec } from "./wire_codec.js";
import { liveWireCodec, liveWireFingerprint, peekWireRollbackKind } from "./wire_schemas.js";
import {
    defaultWireSendPolicy, reportUncarriable, WireSendPolicy,
} from "./wire_send_policy.js";

interface Client {
    socket: NodeWebSocket;
    keepaliveTimeout?: NodeJS.Timeout;
}

/**
 * The largest frame a client may send. ws's default is 100 MiB, fully
 * buffered and decoded per frame. The largest legitimate
 * client->server message is a desync dump (32 checkpoint snapshots of
 * a busy system: low single-digit MiB); DesyncRecorder caps what it
 * writes at the same figure. ws closes a frame over this with 1009.
 */
export const MAX_PAYLOAD_BYTES = 16 * 1024 * 1024;

/**
 * The close code for a TEXT frame. The wire is binary (Avro, protocol
 * 7): a text frame can only come from a client speaking the JSON wire
 * of an older build, and there is no fallback — a JSON message would
 * have to be re-validated against a schema the sender never derived.
 * 1003 is WebSocket's "unsupported data"; the reason says why.
 */
export const TEXT_FRAME_CLOSE_CODE = 1003;
export const TEXT_FRAME_CLOSE_REASON =
    'text frames are not accepted: this server speaks the binary (Avro) wire';

/** The bytes of a ws message, whatever ws buffered it as. */
export function rawDataBytes(data: string | Buffer | ArrayBuffer | Buffer[]): Uint8Array {
    if (typeof data === 'string') {
        return new TextEncoder().encode(data);
    }
    if (Array.isArray(data)) {
        return Buffer.concat(data);
    }
    if (data instanceof ArrayBuffer) {
        return new Uint8Array(data);
    }
    return data;
}

export class SocketChannelServer implements ChannelServer {
    readonly message = new Subject<MessageWithSourceType<unknown>>();
    readonly clientConnect = new Subject<string>();
    readonly clientDisconnect = new Subject<string>();
    readonly connected = new BehaviorSubject(true); // Server is always connected

    private clientMap = new Map<string, Client>();
    readonly wss: WebSocketServer;
    private warn: (m: string) => void = console.warn;
    /** How socket messages become frames; the live wire unless a test
     * supplies its own. */
    private readonly codec: WireCodec;
    /** Peeks the rollback message kind from raw Avro bytes before decoding
     * when this server speaks the live wire schema. */
    private readonly peekRollbackKind?: (bytes: Uint8Array) => string | undefined;
    /** Per-socket budget for peer `inputs` records (#473), shared with the
     * rooms' relays when supplied by the server. */
    private readonly inputAllowance: RelayInputAllowance;
    private readonly now: () => number;
    /** What `sendRawIfOpen` does with a message the codec rejects. */
    private readonly sendPolicy: WireSendPolicy;

    // Send a ping if a packet hasn't been received in this long
    // If the ping doesn't get back in this much time, disconnect them.
    readonly timeout: number;

    /**
     * This server's build stamp. When set, a connecting client must
     * announce the same stamp or it is refused before it is admitted.
     *
     * Optional because the socket layer is also used by tests and tools
     * that have no build identity; when it is undefined the check is
     * skipped entirely. Production always sets it (`server.ts`).
     */
    private readonly buildVersion?: string;

    constructor({
        server, warn, wss, timeout, buildVersion, codec, sendPolicy,
        inputAllowance, now,
    }: {
        server?: http.Server | https.Server,
        warn?: ((m: string) => void),
        wss?: WebSocketServer, timeout?: number,
        buildVersion?: string,
        codec?: WireCodec,
        /**
         * What to do with a message the codec cannot encode
         * (wire_send_policy.ts). Omitted, it is this process's own
         * (`NODE_ENV`): strict under the spec runner; `server.ts`
         * passes it explicitly and announces the same one to clients.
         */
        sendPolicy?: WireSendPolicy,
        /** Shared per-socket `inputs` budget (#473). */
        inputAllowance?: RelayInputAllowance,
        /** Injectable wall clock (ms) for deterministic rate-limit specs. */
        now?: () => number,
    }) {

        if (warn) {
            this.warn = warn;
        }

        this.buildVersion = buildVersion;
        const live = liveWireCodec();
        this.codec = codec ?? live;
        this.peekRollbackKind = this.codec === live
            || (this.codec.encoding === 'avro'
                && (this.codec as { fingerprint?: unknown }).fingerprint
                    === liveWireFingerprint())
            ? peekWireRollbackKind : undefined;
        this.inputAllowance = inputAllowance ?? new RelayInputAllowance();
        this.now = now ?? (() => performance.now());
        this.sendPolicy = sendPolicy ?? defaultWireSendPolicy();

        if (wss) {
            this.wss = wss;
        }
        else if (server) {
            this.wss = new WebSocketServer({
                server: server,
                maxPayload: MAX_PAYLOAD_BYTES,
                // Small steady-state frames (< 1 KiB) skip deflate completely;
                // large catchUp / desyncDump frames compress 5x-8x with low CPU.
                perMessageDeflate: {
                    threshold: 1024,
                    zlibDeflateOptions: { level: 1, memLevel: 7 },
                    zlibInflateOptions: { chunkSize: 16 * 1024 },
                    clientNoContextTakeover: true,
                    serverNoContextTakeover: true,
                    concurrencyLimit: 10,
                },
            });
        }
        else {
            throw new Error("httpsServer or wss must be defined");
        }

        if (timeout) {
            this.timeout = timeout;
        } else {
            this.timeout = 30000;
        }

        this.wss.on("connection", this.onConnect.bind(this));
    }

    get clients() {
        return new Set(this.clientMap.keys());
    }

    /** O(1) membership test without copying `clientMap.keys()` into a Set. */
    hasClient(uuid: string): boolean {
        return this.clientMap.has(uuid);
    }

    private encodeSocketMessage(destinationLabel: string,
        socketMessage: SocketMessage): Uint8Array | undefined {
        try {
            return this.codec.encode(SocketMessage.encode(socketMessage));
        } catch (error) {
            // A message the wire schema does not admit is a bug in
            // the sender, not a reason to drop the client: never
            // sent, and under the strict policy thrown to the
            // caller (wire_send_policy.ts).
            reportUncarriable(this.sendPolicy, this.warn,
                `Not sending a message to ${destinationLabel} the `
                + `${this.codec.encoding} wire cannot carry: ${String(error)}`);
            return undefined;
        }
    }

    private sendRawIfOpen(destination: string,
        socketMessage: SocketMessage): boolean {

        const client = this.clientMap.get(destination);
        if (!client) {
            this.warn(`No such client ${destination}`);
        } else if (client.socket.readyState === WebSocket.OPEN) {
            const frame = this.encodeSocketMessage(destination, socketMessage);
            if (!frame) {
                return false;
            }
            // A Uint8Array goes as a BINARY frame.
            client.socket.send(frame);
            return true;
        }
        return false;
    }

    send(destination: string, message: unknown) {
        return this.sendRawIfOpen(destination, { message });
    }

    /**
     * Encodes `message` ONCE and sends the resulting binary frame to every
     * open client in `destinations`. Returns the number of sockets sent to.
     */
    broadcast(destinations: Iterable<string>, message: unknown): number {
        const openClients: Client[] = [];
        for (const destination of destinations) {
            const client = this.clientMap.get(destination);
            if (!client) {
                this.warn(`No such client ${destination}`);
            } else if (client.socket.readyState === WebSocket.OPEN) {
                openClients.push(client);
            }
        }
        if (openClients.length === 0) {
            return 0;
        }
        const frame = this.encodeSocketMessage(
            `${openClients.length} clients`, { message });
        if (!frame) {
            return 0;
        }
        for (const client of openClients) {
            client.socket.send(frame);
        }
        return openClients.length;
    }

    /** Retires a client's connection at once (ChannelServer.disconnect):
     * the same removal its keepalive timeout performs, socket torn down
     * and clientDisconnect emitted synchronously. */
    disconnect(client: string) {
        this.handleClientClose(client);
    }

    private resetClientTimeout(uuid: string) {
        const client = this.clientMap.get(uuid);
        if (!client) {
            throw new Error(`Tried to reset keepalive timeout`
                + ` of nonexistant client ${uuid}`);
        }

        if (client.keepaliveTimeout) {
            clearTimeout(client.keepaliveTimeout);
        }

        client.keepaliveTimeout = setTimeout(() => {
            // Send the client a ping
            this.sendRawIfOpen(uuid, { ping: true });
            client.keepaliveTimeout = setTimeout(() => {
                // Remove the client if it hasn't responded. Closing the
                // socket is part of removing it: forgetting the map
                // entry alone left the TCP connection open with no
                // listeners at all — a leaked descriptor per keepalive
                // cycle on a flaky link, and a receiver error on that
                // orphan then threw ERR_UNHANDLED_ERROR.
                this.handleClientClose(uuid);
            }, this.timeout);
        }, this.timeout);
    }

    /**
     * Every socket needs an `error` listener for its whole life: ws's
     * receiver emits `error` on the WebSocket for protocol violations
     * (invalid UTF-8 in a text frame, reserved bits, a frame over
     * maxPayload), and an EventEmitter with no `error` listener throws
     * — an uncaught exception from a network peer's bytes. ws closes
     * the socket itself after such an error, so the `close` listener
     * does the cleanup; this one only reports.
     */
    private guardSocketErrors(webSocket: NodeWebSocket, who: string) {
        webSocket.on("error", (error: unknown) => {
            this.warn(`Socket error from ${who}: ${String(error)}`);
        });
    }

    /**
     * Handles when a client first connects.
     *
     * `request` is the HTTP upgrade request `ws` hands to the `connection`
     * listener; the client's build stamp rides on its query string.
     */
    private onConnect(webSocket: NodeWebSocket,
        request?: http.IncomingMessage) {

        // THE VERSION GATE. Everything below this block admits the client:
        // it lands in `clientMap` and `clientConnect` fires, which is what
        // lets it join a room. A build-mismatched client must never get
        // that far -- once it is in a room with updated peers it steps a
        // different simulation and fails the desync hash, and the rollback
        // relay can then only report the damage after the fact. So the
        // refusal happens here, before any client state exists.
        if (this.buildVersion !== undefined) {
            const clientVersion = versionFromConnectUrl(request?.url);
            const decision = shouldAdmitClient(this.buildVersion, clientVersion);
            if (!decision.admit) {
                this.warn(`Refusing websocket connection: ${decision.reason}`);
                // A refused socket still has a close frame in flight
                // and a receiver that can error while it does.
                this.guardSocketErrors(webSocket, 'refused client');
                // The client reads this code and reloads itself to pick up
                // the current bundle. The reason carries the server's stamp
                // so a refusal is diagnosable from a browser console alone.
                webSocket.close(VERSION_MISMATCH_CLOSE_CODE,
                    truncateCloseReason(decision.reason));
                return;
            }
        }

        const clientUUID = v4();
        this.guardSocketErrors(webSocket, clientUUID);
        // This uuid is used only for communication and
        // has nothing to do with the game engine's uuids
        const client: Client = {
            socket: webSocket,
        };
        this.clientMap.set(clientUUID, client);
        this.resetClientTimeout(clientUUID);

        if (webSocket.readyState === WebSocket.CONNECTING) {
            webSocket.on("open", () => {
                this.clientConnect.next(clientUUID);
            });
        } else if (webSocket.readyState === WebSocket.OPEN) {
            this.clientConnect.next(clientUUID);
        } else {
            const state = webSocket.readyState === WebSocket.CLOSING
                ? "CLOSING" : "CLOSED";
            throw new Error(`Expected socket to be in CONNECTING or CONNECTED state but it was ${state}`);
        }

        webSocket.on("message", this.handleMessageFromClient.bind(this, clientUUID));
        webSocket.on("close", this.handleClientClose.bind(this, clientUUID));
    }

    // Handles messages received from clients. Forwards messages to their destination.
    //
    // ws invokes this synchronously from the socket's data handler, so
    // anything thrown here is an uncaught exception: every failure
    // below drops the message instead.
    private handleMessageFromClient(clientUUID: string,
        serialized: string | Buffer | ArrayBuffer | Buffer[], isBinary?: boolean) {
        const client = this.clientMap.get(clientUUID);
        if (!client) {
            // A frame that raced the client's removal.
            this.warn(`Dropping message from departed client ${clientUUID}`);
            return;
        }
        this.resetClientTimeout(clientUUID);

        // ws hands a text frame over with `isBinary` false (its data
        // is still a Buffer). There is no text fallback: close, with
        // the reason, so the mismatch is diagnosable from either end.
        if (isBinary === false || typeof serialized === 'string') {
            this.warn(`Closing client ${clientUUID}: it sent a text frame; `
                + TEXT_FRAME_CLOSE_REASON);
            client.socket.close(TEXT_FRAME_CLOSE_CODE,
                truncateCloseReason(TEXT_FRAME_CLOSE_REASON));
            return;
        }

        const bytes = rawDataBytes(serialized);
        // Pre-decode limits for peer `inputs` frames (#473): check the
        // per-socket budget and byte size cap BEFORE Avro decoding so an
        // oversized or flooded `inputs` frame never burns CPU or memory on
        // decoding. Charged before the size check so oversized frames still
        // spend from the peer's budget; never disconnects for one burst.
        const isInputsFrame = this.peekRollbackKind?.(bytes) === 'inputs';
        if (isInputsFrame) {
            if (!this.inputAllowance.take(clientUUID, this.now())) {
                warnThrottled(`socket-inputs-flood:${clientUUID}`, () =>
                    `Dropping inputs frame from ${clientUUID}: rate limit exceeded`);
                return;
            }
            if (bytes.length > RELAY_INPUTS_MAX_BYTES) {
                warnThrottled(`socket-inputs-size:${clientUUID}`, () =>
                    `Dropping inputs frame of ${bytes.length} bytes from `
                    + `${clientUUID}: exceeds ${RELAY_INPUTS_MAX_BYTES} bytes`);
                return;
            }
        }

        const maybeSocketMessage = decodeWire(this.codec, SocketMessage, bytes);
        if (isLeft(maybeSocketMessage)) {
            this.warn(`Dropping undecodable message from client ${clientUUID}: `
                + (maybeSocketMessage.left[0]?.message ?? 'not a socket message'));
            return;
        }

        const socketMessage = maybeSocketMessage.right;
        if (socketMessage.pong) {
            // We already reset the client timeout above.
            // No need to do anything if it's a pong.
            return;
        }

        if (socketMessage.ping) {
            this.sendRawIfOpen(clientUUID, { pong: true });
            return;
        }

        if (!socketMessage.message) {
            this.warn(`Message from ${clientUUID} had no data`);
            return;
        }

        if (isInputsFrame) {
            // Mark the inner rollback envelope so RollbackRelay knows this
            // frame was already rate-charged and byte-size-checked here.
            const roomEnvelope = (socketMessage.message as {
                message?: { message?: unknown };
            } | null)?.message?.message;
            if (typeof roomEnvelope === 'object' && roomEnvelope !== null) {
                this.inputAllowance.markSocketChecked(roomEnvelope);
            }
        }

        this.message.next({
            message: socketMessage.message,
            source: clientUUID,
        });
    }

    /**
     * Removes a client: on its socket closing, or on a keepalive
     * timeout (in which case the socket is still open and is torn down
     * here). Idempotent — a close event can trail a timeout removal.
     */
    private handleClientClose(clientUUID: string) {
        const client = this.clientMap.get(clientUUID);
        if (!client) {
            return;
        }

        if (client.keepaliveTimeout !== undefined) {
            clearTimeout(client.keepaliveTimeout);
        }

        client.socket.removeAllListeners();
        // Listenerless sockets throw on a late receiver error; keep a
        // sink until the socket is gone for good.
        client.socket.on("error", () => { });
        if (client.socket.readyState !== WebSocket.CLOSED) {
            client.socket.terminate();
        }
        this.clientMap.delete(clientUUID);
        this.inputAllowance.forget(clientUUID);
        this.clientDisconnect.next(clientUUID);
    }
}
