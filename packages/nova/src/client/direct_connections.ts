import { Communicator } from 'nova_ecs/plugins/multiplayer_plugin';
import { Subject, Subscription } from 'rxjs';
import { warnThrottled } from '../common/log_throttle.js';
import { DIRECT_INPUTS_MAX_BYTES } from '../communication/direct_inputs.js';
import { identityOf } from '../communication/multi_room_communicator.js';
import {
    DIRECT_SIGNAL_MAX_LENGTH, DirectSignal, unwrapRollbackMessage, wrapRollbackMessage,
} from '../communication/rollback_protocol.js';

/**
 * ============================================================================
 * Direct connections to the other players in the room (#420)
 * ============================================================================
 *
 * The main thread's half of communication/direct_inputs.ts: one WebRTC data
 * channel to each other player of this system's room, over which the two
 * simulations send each other copies of their input records. The server
 * passes the setup messages between the two (rollback_protocol.ts
 * DirectSignal) and nothing else.
 *
 * OFF UNLESS BOTH PLAYERS TURNED IT ON (the `enhDirectInputs` enhancement,
 * off by default). A direct connection shows each player's IP address to the
 * other, and to the STUN service that tells a browser its public address. So:
 *
 *  - with the setting off, nothing here creates an RTCPeerConnection, sends
 *    a message or answers one;
 *  - with it on, this player says `hello` to the others in the room, which
 *    tells them only that it is on. One with it on answers `welcome`. A
 *    connection is made, and the STUN service contacted, only for a pair
 *    that has heard this from each other;
 *  - switching it off closes every connection at once and says `bye`.
 *
 * NOTHING DEPENDS ON A CONNECTION. Every record still goes through the
 * server; a pair that cannot connect, or whose connection dies, just uses
 * that, as before. There is no TURN server, and a failed connection is tried
 * again only when the room's members or the network change ({@link sync},
 * the browser's `online` event), never in a loop.
 *
 * Of each pair, the player with the smaller uuid offers. A reconnect gives a
 * player a new uuid: everything is torn down and set up again under it.
 *
 * Over the channel, the first byte says what follows: an input record as the
 * simulation encoded it (direct_inputs.ts), or a ping or its echo, by which
 * the round trip is measured for the debug display.
 */

/**
 * The STUN service: tells a browser its public address, so that two players
 * behind home routers can reach each other. Cloudflare's, which needs no
 * account or key. It sees the IP address of a player who has direct
 * connections on while another player in the room has too, and nothing of
 * the game. If it cannot be reached, players on one network still connect.
 */
export const DIRECT_STUN_SERVER = 'stun:stun.cloudflare.com:3478';

const TAG_INPUTS = 0;
const TAG_PING = 1;
const TAG_PONG = 2;
const PING_INTERVAL_MS = 2000;
/** A connection that has not opened by then has failed. */
const CONNECT_TIMEOUT_MS = 20_000;
/** The data channel that carries everything. */
const CHANNEL_LABEL = 'inputs';
/** Addresses taken from the other end, for one connection. */
const MAX_CANDIDATES = 64;
/** A new connection to one player is made no sooner than this after the
 * last: each is a question to the STUN service, and a player who keeps
 * asking for one gets one in this time. */
const RECONNECT_INTERVAL_MS = 5000;
/** Messages taken from one player over its data channel: this many at once,
 * and this many a second after. A player sends a record a frame at most,
 * and a ping every few seconds. */
/**
 * What a session description from another player must be before it is given
 * to the browser: one section, the data channel's, and so no audio or video;
 * `candidates` is how many addresses it carries, which count against
 * MAX_CANDIDATES. Undefined for any other. An address over TCP is refused
 * wherever it comes (isTcpCandidate): these connections are UDP.
 */
export function dataChannelDescription(sdp: string): { candidates: number } | undefined {
    const lines = sdp.split(/\r\n|\r|\n/);
    const media = lines.filter(line => line.startsWith('m='));
    if (media.length !== 1
        || !/^m=application \S+ \S+ webrtc-datachannel\s*$/.test(media[0]!)) {
        return undefined;
    }
    const candidates = lines.filter(line => line.startsWith('a=candidate:'));
    if (candidates.some(line => isTcpCandidate(line.slice(2)))) {
        return undefined;
    }
    return { candidates: candidates.length };
}

/** Whether an address line ("candidate:1 1 udp ...") is one over TCP. */
export function isTcpCandidate(candidate: string): boolean {
    return candidate.trim().split(/\s+/)[2]?.toLowerCase() === 'tcp';
}

const MESSAGE_BURST = 240;
const MESSAGE_REFILL_PER_S = 120;

/** How one other player is reached, for the debug display. */
export interface DirectPeerStatus {
    peer: string;
    /** `direct`: its inputs come straight from it too. `connecting`: being
     * set up. `server`: through the server only (it has the setting off, or
     * the connection could not be made or was lost). */
    state: 'direct' | 'connecting' | 'server';
    /** The round trip over the direct connection, in ms. */
    roundTripMs?: number;
}

interface Link {
    /** It has said hello or welcome since it was last seen to leave or say
     * bye. */
    willing: boolean;
    /** We have said hello to it. */
    greeted: boolean;
    connection?: RTCPeerConnection;
    channel?: RTCDataChannel;
    open: boolean;
    /** Gave up; tried again when the room or the network changes. */
    failed: boolean;
    /** Addresses that came before the session description they belong to. */
    candidates: RTCIceCandidateInit[];
    /** How many addresses this connection has been given in all. */
    candidatesTaken: number;
    described: boolean;
    /** The timer of a welcome that waits for RECONNECT_INTERVAL_MS to pass
     * since the last one. */
    welcoming?: ReturnType<typeof setTimeout>;
    /** The timer of a connection that waits for RECONNECT_INTERVAL_MS to
     * pass. */
    waiting?: ReturnType<typeof setTimeout>;
    /** What is left of its allowance of messages, and as of when. */
    messages: { tokens: number, at: number };
    roundTripMs?: number;
    timeout?: ReturnType<typeof setTimeout>;
}

export interface DirectConnectionsOptions {
    /** Whether the player has direct connections on, read whenever it
     * matters; call {@link DirectConnections.sync} when it changes. */
    enabled: () => boolean;
    /** For specs. */
    makeConnection?: (configuration: RTCConfiguration) => RTCPeerConnection;
    now?: () => number;
}

export class DirectConnections {
    /** Input records the other players sent directly. `source` is the
     * player at the other end of the connection they came on. */
    readonly received = new Subject<{ source: string, bytes: Uint8Array }>();
    /** How many connections are open, whenever that changes. */
    readonly openCount = new Subject<number>();
    private readonly links = new Map<string, Link>();
    /** When the last connection to each player was made, for as long as
     * that holds up the next (a player that leaves and returns, or this
     * player's setting going off and on, does not start it over). */
    private readonly madeAt = new Map<string, number>();
    /** When each player was last sent a welcome, likewise. */
    private readonly welcomedAt = new Map<string, number>();
    private readonly subscriptions: Subscription[] = [];
    private readonly ping?: ReturnType<typeof setInterval>;
    private uuid?: string;
    private members = new Set<string>();
    private lastOpen = 0;
    private closed = false;
    private readonly now: () => number;

    constructor(private readonly room: Communicator,
        private readonly options: DirectConnectionsOptions) {
        this.now = options.now ?? (() => performance.now());
        this.subscriptions.push(
            room.messages.subscribe(({ source, message }) => {
                // Only the relay passes these on, stamped with their sender.
                if (!room.servers.value.has(source)) {
                    return;
                }
                // (Cheap test first: every room message comes by here.)
                const kind = (message as { rollback?: { kind?: unknown } } | null)
                    ?.rollback?.kind;
                if (kind !== 'directSignaled') {
                    return;
                }
                const rollback = unwrapRollbackMessage(message);
                if (rollback?.kind === 'directSignaled') {
                    this.signaled(rollback.from, rollback.signal);
                }
            }),
            room.peers.current.subscribe(() => this.sync(true)),
            room.servers.subscribe(() => this.sync()),
        );
        const identity = identityOf(room);
        if (identity) {
            this.subscriptions.push(identity.subscribe(() => this.sync()));
        }
        this.ping = setInterval(() => this.pingAll(), PING_INTERVAL_MS);
        globalThis.addEventListener?.('online', this.retry);
    }

    /** The network came back: one more try for what had failed. */
    private readonly retry = () => this.sync(true);

    /**
     * Brings the connections in line with the setting, this player's uuid
     * and the room's members. `changed`: the room's members or the network
     * changed, so connections that failed get another try.
     */
    sync(changed = false) {
        if (this.closed) {
            return;
        }
        const uuid = this.room.uuid;
        if (!this.options.enabled() || uuid === undefined) {
            this.dropAll(true);
            this.uuid = uuid;
            return;
        }
        if (uuid !== this.uuid) {
            // A reconnect: the others know this player by another name now,
            // and the old name's connections are nobody's.
            this.dropAll(false);
            this.uuid = uuid;
        }
        const servers = this.room.servers.value;
        this.members = new Set([...this.room.peers.current.value]
            .filter(peer => peer !== uuid && !servers.has(peer)));
        for (const peer of [...this.links.keys()]) {
            if (!this.members.has(peer)) {
                this.drop(peer);
                this.links.delete(peer);
            }
        }
        if (servers.size === 0) {
            return;
        }
        for (const peer of this.members) {
            const link = this.link(peer);
            if (changed && link.failed) {
                link.failed = false;
                link.greeted = false;
            }
            if (!link.greeted) {
                link.greeted = true;
                this.signal(peer, { type: 'hello' });
            }
            this.connect(peer, link);
        }
    }

    /** Sends an input record to every player connected directly. */
    send(bytes: Uint8Array) {
        for (const link of this.links.values()) {
            if (link.open) {
                this.transmit(link, TAG_INPUTS, bytes);
            }
        }
    }

    /** Every other player in the room, and how it is reached. */
    status(): DirectPeerStatus[] {
        const servers = this.room.servers.value;
        const others = [...this.room.peers.current.value].filter(peer =>
            peer !== this.room.uuid && !servers.has(peer));
        return others.sort().map(peer => {
            const link = this.links.get(peer);
            return {
                peer,
                state: link?.open ? 'direct' as const
                    : link?.connection ? 'connecting' as const : 'server' as const,
                ...(link?.open && link.roundTripMs !== undefined
                    ? { roundTripMs: link.roundTripMs } : {}),
            };
        });
    }

    close() {
        if (this.closed) {
            return;
        }
        this.dropAll(true);
        this.closed = true;
        for (const subscription of this.subscriptions) {
            subscription.unsubscribe();
        }
        clearInterval(this.ping);
        globalThis.removeEventListener?.('online', this.retry);
        this.received.complete();
        this.openCount.complete();
    }

    private link(peer: string): Link {
        let link = this.links.get(peer);
        if (!link) {
            link = {
                willing: false, greeted: false, open: false, failed: false,
                candidates: [], candidatesTaken: 0, described: false,
                messages: { tokens: MESSAGE_BURST, at: this.now() },
            };
            this.links.set(peer, link);
        }
        return link;
    }

    private signal(to: string, signal: DirectSignal) {
        const server = [...this.room.servers.value][0];
        if (server !== undefined) {
            this.room.sendMessage(wrapRollbackMessage(
                { kind: 'directSignal', to, signal }), server);
        }
    }

    private signaled(from: string, signal: DirectSignal) {
        // With the setting off, nothing is answered and nothing is made.
        if (this.closed || !this.options.enabled() || this.uuid === undefined
            || from === this.uuid || !this.room.peers.current.value.has(from)
            || this.room.servers.value.has(from)) {
            return;
        }
        this.members.add(from);
        const link = this.link(from);
        switch (signal.type) {
            case 'hello':
                link.willing = true;
                link.greeted = true;
                this.welcome(from, link);
                if (link.failed || (link.connection && !link.open
                    && this.offers(from))) {
                    // It is trying again (its side failed, or it came back).
                    this.drop(from);
                    link.failed = false;
                }
                this.connect(from, link);
                break;
            case 'welcome':
                link.willing = true;
                this.connect(from, link);
                break;
            case 'bye':
                this.drop(from);
                link.willing = false;
                link.failed = false;
                break;
            case 'offer':
                if (this.offers(from)) {
                    // (Not its to make.)
                    return;
                }
                link.willing = true;
                this.drop(from);
                link.failed = false;
                // (The latest offer is the one answered.)
                this.whenAllowed(from, link,
                    () => void this.answer(from, link, signal.sdp));
                break;
            case 'answer':
                if (link.connection && this.offers(from) && !link.described) {
                    void this.describe(from, link,
                        { type: 'answer', sdp: signal.sdp });
                }
                break;
            case 'candidate': {
                const candidate: RTCIceCandidateInit = {
                    candidate: signal.candidate,
                    ...(signal.mid !== undefined ? { sdpMid: signal.mid } : {}),
                    ...(signal.line !== undefined
                        ? { sdpMLineIndex: signal.line } : {}),
                };
                if (!link.connection || link.candidatesTaken >= MAX_CANDIDATES
                    || isTcpCandidate(signal.candidate)) {
                    return;
                }
                link.candidatesTaken++;
                if (link.described) {
                    link.connection.addIceCandidate(candidate)
                        .catch(() => { /* One address fewer to try. */ });
                } else {
                    link.candidates.push(candidate);
                }
                break;
            }
        }
    }

    /**
     * Answers a hello: at once, or when RECONNECT_INTERVAL_MS has passed
     * since the last welcome to that player. One for however many hellos
     * came meanwhile; late, not lost, because a player that has just turned
     * the setting on waits for it.
     */
    private welcome(peer: string, link: Link) {
        if (link.welcoming !== undefined) {
            return;
        }
        const now = this.now();
        const last = this.welcomedAt.get(peer);
        const wait = last === undefined ? 0 : last + RECONNECT_INTERVAL_MS - now;
        const send = () => {
            const at = this.now();
            for (const [other, then] of this.welcomedAt) {
                if (at - then >= RECONNECT_INTERVAL_MS) {
                    this.welcomedAt.delete(other);
                }
            }
            this.welcomedAt.set(peer, at);
            this.signal(peer, { type: 'welcome' });
        };
        if (wait <= 0) {
            send();
            return;
        }
        link.welcoming = setTimeout(() => {
            link.welcoming = undefined;
            if (!this.closed && this.links.get(peer) === link && link.willing
                && this.options.enabled()) {
                send();
            }
        }, wait);
    }

    /** Whether this player makes the offer to `peer`: of two, the one with
     * the smaller uuid. */
    private offers(peer: string): boolean {
        return this.uuid! < peer;
    }

    /**
     * Runs `make`, which makes a connection to the player of `link`, now or
     * when RECONNECT_INTERVAL_MS has passed since the last one was made. One
     * waits at a time: a later one takes its place.
     */
    private whenAllowed(peer: string, link: Link, make: () => void) {
        clearTimeout(link.waiting);
        link.waiting = undefined;
        const now = this.now();
        const madeAt = this.madeAt.get(peer);
        const wait = madeAt === undefined ? 0
            : madeAt + RECONNECT_INTERVAL_MS - now;
        if (wait <= 0) {
            make();
            return;
        }
        link.waiting = setTimeout(() => {
            link.waiting = undefined;
            if (!this.closed && this.links.get(peer) === link
                && !link.connection && this.options.enabled()) {
                make();
            }
        }, wait);
    }

    private create(peer: string, link: Link): RTCPeerConnection {
        const now = this.now();
        for (const [other, at] of this.madeAt) {
            if (now - at >= RECONNECT_INTERVAL_MS) {
                this.madeAt.delete(other);
            }
        }
        this.madeAt.set(peer, now);
        const configuration = { iceServers: [{ urls: DIRECT_STUN_SERVER }] };
        const connection = this.options.makeConnection?.(configuration)
            ?? new RTCPeerConnection(configuration);
        link.connection = connection;
        link.described = false;
        link.candidates = [];
        link.candidatesTaken = 0;
        connection.onicecandidate = ({ candidate }) => {
            if (link.connection !== connection || !candidate?.candidate
                || candidate.candidate.length > DIRECT_SIGNAL_MAX_LENGTH
                // (The other end takes none over TCP.)
                || isTcpCandidate(candidate.candidate)) {
                return;
            }
            this.signal(peer, {
                type: 'candidate', candidate: candidate.candidate,
                ...(candidate.sdpMid != null ? { mid: candidate.sdpMid } : {}),
                ...(candidate.sdpMLineIndex != null
                    ? { line: candidate.sdpMLineIndex } : {}),
            });
        };
        connection.onconnectionstatechange = () => {
            if (link.connection === connection
                && (connection.connectionState === 'failed'
                    || connection.connectionState === 'closed')) {
                this.fail(peer, link);
            }
        };
        link.timeout = setTimeout(() => {
            if (link.connection === connection && !link.open) {
                this.fail(peer, link);
            }
        }, CONNECT_TIMEOUT_MS);
        return connection;
    }

    /** Makes the offer to a willing peer, when it is this player's to make
     * and there is no connection yet. */
    private connect(peer: string, link: Link) {
        if (!link.willing || link.failed || link.connection || !this.offers(peer)) {
            return;
        }
        this.whenAllowed(peer, link, () => this.offer(peer, link));
    }

    private offer(peer: string, link: Link) {
        if (!link.willing || link.failed || link.connection) {
            return;
        }
        const connection = this.create(peer, link);
        // Unordered and never resent: a lost record must not hold up the
        // next, and the server's copy of it is on its way anyhow.
        this.adopt(peer, link, connection.createDataChannel(CHANNEL_LABEL,
            { ordered: false, maxRetransmits: 0 }));
        void (async () => {
            try {
                const offer = await connection.createOffer();
                await connection.setLocalDescription(offer);
                if (link.connection === connection && offer.sdp !== undefined) {
                    this.signal(peer, { type: 'offer', sdp: offer.sdp });
                }
            } catch (error) {
                this.failed(peer, link, connection, error);
            }
        })();
    }

    private async answer(peer: string, link: Link, sdp: string) {
        const connection = this.create(peer, link);
        connection.ondatachannel = ({ channel }) => {
            // One channel, the first of that name; any other is closed.
            if (link.connection === connection && link.channel === undefined
                && channel.label === CHANNEL_LABEL) {
                this.adopt(peer, link, channel);
            } else {
                try {
                    channel.close();
                } catch {
                    // Closed already.
                }
            }
        };
        try {
            await this.describe(peer, link, { type: 'offer', sdp });
            if (link.connection !== connection) {
                return;
            }
            const answer = await connection.createAnswer();
            await connection.setLocalDescription(answer);
            if (link.connection === connection && answer.sdp !== undefined) {
                this.signal(peer, { type: 'answer', sdp: answer.sdp });
            }
        } catch (error) {
            this.failed(peer, link, connection, error);
        }
    }

    private async describe(peer: string, link: Link,
        description: RTCSessionDescriptionInit) {
        const connection = link.connection!;
        const checked = dataChannelDescription(description.sdp ?? '');
        if (!checked
            || link.candidatesTaken + checked.candidates > MAX_CANDIDATES) {
            this.failed(peer, link, connection,
                'its session description is not a data channel\'s alone');
            return;
        }
        link.candidatesTaken += checked.candidates;
        try {
            await connection.setRemoteDescription(description);
        } catch (error) {
            this.failed(peer, link, connection, error);
            return;
        }
        if (link.connection !== connection) {
            return;
        }
        link.described = true;
        for (const candidate of link.candidates.splice(0)) {
            connection.addIceCandidate(candidate).catch(() => { });
        }
    }

    private adopt(peer: string, link: Link, channel: RTCDataChannel) {
        link.channel = channel;
        channel.binaryType = 'arraybuffer';
        channel.onopen = () => {
            if (link.channel !== channel) {
                return;
            }
            link.open = true;
            clearTimeout(link.timeout);
            this.noteOpen();
            this.transmit(link, TAG_PING, stamp(this.now()));
        };
        channel.onclose = () => {
            if (link.channel === channel) {
                this.fail(peer, link);
            }
        };
        channel.onmessage = ({ data }) => {
            if (link.channel !== channel || !(data instanceof ArrayBuffer)
                || data.byteLength < 1
                || data.byteLength > DIRECT_INPUTS_MAX_BYTES + 1
                || !this.allowMessage(link)) {
                return;
            }
            const bytes = new Uint8Array(data);
            const body = bytes.subarray(1);
            switch (bytes[0]) {
                case TAG_INPUTS:
                    this.received.next({ source: peer, bytes: body });
                    break;
                case TAG_PING:
                    if (body.length === 8) {
                        this.transmit(link, TAG_PONG, body);
                    }
                    break;
                case TAG_PONG:
                    if (body.length === 8) {
                        const sent = new DataView(body.buffer, body.byteOffset, 8)
                            .getFloat64(0);
                        const roundTrip = this.now() - sent;
                        if (roundTrip >= 0 && roundTrip < 60_000) {
                            link.roundTripMs = roundTrip;
                        }
                    }
                    break;
            }
        };
        if (channel.readyState === 'open') {
            channel.onopen(new Event('open'));
        }
    }

    /** Charges one message to the player's allowance; false when it has
     * none left. */
    private allowMessage(link: Link): boolean {
        const now = this.now();
        const allowance = link.messages;
        allowance.tokens = Math.min(MESSAGE_BURST, allowance.tokens
            + Math.max(0, now - allowance.at) / 1000 * MESSAGE_REFILL_PER_S);
        allowance.at = now;
        if (allowance.tokens < 1) {
            return false;
        }
        allowance.tokens--;
        return true;
    }

    private transmit(link: Link, tag: number, body: Uint8Array) {
        const channel = link.channel;
        if (!channel || channel.readyState !== 'open') {
            return;
        }
        const message = new Uint8Array(body.length + 1);
        message[0] = tag;
        message.set(body, 1);
        try {
            channel.send(message);
        } catch (error) {
            // (Too big for the channel, or closing: the server's copy will do.)
            warnThrottled('direct-send', () =>
                `Could not send over a direct connection: ${String(error)}`);
        }
    }

    private pingAll() {
        for (const link of this.links.values()) {
            if (link.open) {
                this.transmit(link, TAG_PING, stamp(this.now()));
            }
        }
    }

    private failed(peer: string, link: Link, connection: RTCPeerConnection,
        error: unknown) {
        if (link.connection === connection) {
            warnThrottled('direct-setup', () =>
                `No direct connection to ${peer}: ${String(error)}`);
            this.fail(peer, link);
        }
    }

    /** The connection could not be made, or was lost: the server's path
     * alone from here, until the room or the network changes. */
    private fail(peer: string, link: Link) {
        this.drop(peer);
        link.failed = true;
    }

    /** Closes the connection to `peer`, if any. */
    private drop(peer: string) {
        const link = this.links.get(peer);
        if (!link) {
            return;
        }
        const { connection, channel } = link;
        link.connection = undefined;
        link.channel = undefined;
        link.open = false;
        link.described = false;
        link.candidates = [];
        link.roundTripMs = undefined;
        clearTimeout(link.timeout);
        clearTimeout(link.waiting);
        link.waiting = undefined;
        try {
            channel?.close();
            connection?.close();
        } catch {
            // Closed already.
        }
        this.noteOpen();
    }

    /** Closes everything and forgets everyone. `farewell`: tell those who
     * were greeted that this player is no longer available. */
    private dropAll(farewell: boolean) {
        for (const [peer, link] of this.links) {
            this.drop(peer);
            if (farewell && link.greeted) {
                this.signal(peer, { type: 'bye' });
            }
        }
        this.links.clear();
        this.members = new Set();
        this.noteOpen();
    }

    private noteOpen() {
        let open = 0;
        for (const link of this.links.values()) {
            if (link.open) {
                open++;
            }
        }
        if (open !== this.lastOpen) {
            this.lastOpen = open;
            this.openCount.next(open);
        }
    }
}

let live: DirectConnections | undefined;

/** The system the player is in: its connections, for the debug control
 * (`novaSim.direct()`). */
export function setLiveDirectConnections(connections: DirectConnections | undefined) {
    live = connections;
}

export function liveDirectConnections(): DirectConnections | undefined {
    return live;
}

function stamp(now: number): Uint8Array {
    const bytes = new Uint8Array(8);
    new DataView(bytes.buffer).setFloat64(0, now);
    return bytes;
}
