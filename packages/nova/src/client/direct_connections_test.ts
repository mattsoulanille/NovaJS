import 'jasmine';
import { MockCommunicator } from 'nova_ecs/plugins/mock_communicator';
import { RollbackRelay } from '../communication/rollback_relay.js';
import {
    DirectSignal, RollbackProtocolMessage, unwrapRollbackMessage, wrapRollbackMessage,
} from '../communication/rollback_protocol.js';
import {
    dataChannelDescription, DIRECT_STUN_SERVER, DirectConnections, isTcpCandidate,
} from './direct_connections.js';

/** A data channel's session description, as a browser writes one, from the
 * fake connection `id`. */
const sdpOf = (id: number, extra = '') => 'v=0\r\n'
    + `o=- ${id} 2 IN IP4 127.0.0.1\r\n`
    + 's=-\r\nt=0 0\r\n'
    + 'm=application 9 UDP/DTLS/SCTP webrtc-datachannel\r\n'
    + 'c=IN IP4 0.0.0.0\r\na=mid:0\r\na=sctp-port:5000\r\n' + extra;

/**
 * Just enough of WebRTC: connections that find each other by the addresses
 * they exchange, each with one data channel, over a network that can be cut.
 */
class FakeNetwork {
    readonly made: FakeConnection[] = [];
    reachable = true;
    make = (configuration: RTCConfiguration) => {
        const connection = new FakeConnection(this, this.made.length, configuration);
        this.made.push(connection);
        return connection as unknown as RTCPeerConnection;
    };
    get open() {
        return this.made.filter(connection => connection.channel?.readyState === 'open');
    }
    /** Every open connection dies, as when a route goes away. */
    cut() {
        this.reachable = false;
        for (const connection of this.open) {
            connection.lose();
        }
    }
}

class FakeChannel {
    readyState = 'connecting';
    binaryType = '';
    other?: FakeChannel;
    onopen?: (event: Event) => void;
    onclose?: () => void;
    onmessage?: (event: { data: ArrayBuffer }) => void;
    constructor(readonly options?: RTCDataChannelInit, readonly label = 'inputs') { }
    send(data: Uint8Array) {
        const copy = data.slice().buffer;
        const other = this.other;
        queueMicrotask(() => {
            if (other?.readyState === 'open') {
                other.onmessage?.({ data: copy });
            }
        });
    }
    close() {
        if (this.readyState !== 'closed') {
            this.readyState = 'closed';
            this.onclose?.();
        }
    }
}

class FakeConnection {
    connectionState = 'new';
    channel?: FakeChannel;
    remote?: number;
    /** Addresses it was given. */
    candidates = 0;
    onicecandidate?: (event: { candidate: unknown }) => void;
    onconnectionstatechange?: () => void;
    ondatachannel?: (event: { channel: FakeChannel }) => void;
    constructor(private readonly network: FakeNetwork, readonly id: number,
        readonly configuration: RTCConfiguration) { }
    createDataChannel(label: string, options: RTCDataChannelInit) {
        this.channel = new FakeChannel(options, label);
        return this.channel;
    }
    async createOffer() {
        return { type: 'offer', sdp: sdpOf(this.id) };
    }
    async createAnswer() {
        return { type: 'answer', sdp: sdpOf(this.id) };
    }
    async setLocalDescription() {
        queueMicrotask(() => this.onicecandidate?.({ candidate: {
            candidate: `candidate ${this.id}`, sdpMid: '0', sdpMLineIndex: 0,
        } }));
    }
    async setRemoteDescription({ sdp }: { sdp: string }) {
        this.remote = Number(/^o=- (\d+)/m.exec(sdp)![1]);
    }
    async addIceCandidate({ candidate }: { candidate: string }) {
        this.candidates++;
        const other = this.network.made[Number(candidate.split(' ')[1])]!;
        if (!this.network.reachable || this.connectionState === 'closed'
            || other.connectionState === 'closed') {
            return;
        }
        // The offerer has the channel; the answerer is handed its end.
        const [offerer, answerer] = this.channel ? [this, other] : [other, this];
        if (!offerer.channel || answerer.channel) {
            return;
        }
        answerer.channel = new FakeChannel();
        offerer.channel.other = answerer.channel;
        answerer.channel.other = offerer.channel;
        answerer.ondatachannel?.({ channel: answerer.channel });
        for (const end of [offerer, answerer]) {
            end.connectionState = 'connected';
            end.channel!.readyState = 'open';
            end.channel!.onopen?.(new Event('open'));
        }
    }
    lose() {
        this.connectionState = 'failed';
        this.onconnectionstatechange?.();
    }
    close() {
        if (this.connectionState === 'closed') {
            return;
        }
        this.connectionState = 'closed';
        const other = this.channel?.other;
        this.channel?.close();
        // The far end notices.
        queueMicrotask(() => other?.close());
    }
}

describe('DirectConnections', () => {
    let server: MockCommunicator;
    let relay: RollbackRelay;
    let network: FakeNetwork;
    let room: Map<string, MockCommunicator>;
    const made: DirectConnections[] = [];
    const on = new Set<string>();
    /** Every message each player sent the server. */
    let sent: Map<string, RollbackProtocolMessage[]>;
    /** The connections' clock. */
    let time = 0;
    /** As the relay would pass it on. */
    const fromServer = (to: MockCommunicator, from: string, signal: DirectSignal) =>
        to.messages.next({ source: 'server', message: wrapRollbackMessage(
            { kind: 'directSignaled', from, signal }) });

    const settle = async () => {
        for (let i = 0; i < 30; i++) {
            await new Promise(resolve => setImmediate(resolve));
        }
    };
    function members() {
        for (const peer of room.values()) {
            peer.mockPeers = room;
            peer.peers.current.next(new Set(room.keys()));
        }
    }
    function player(uuid: string) {
        const comm = new MockCommunicator(uuid);
        room.set(uuid, comm);
        const send = comm.sendMessage.bind(comm);
        sent.set(uuid, []);
        comm.sendMessage = (message, destination) => {
            const rollback = unwrapRollbackMessage(message);
            if (rollback) {
                sent.get(comm.uuid!)?.push(rollback);
            }
            send(message, destination);
        };
        members();
        /** How many connections this player has made. */
        const count = { made: 0 };
        const connections = new DirectConnections(comm, {
            enabled: () => on.has(uuid),
            makeConnection: configuration => {
                count.made++;
                return network.make(configuration);
            },
            now: () => time,
        });
        made.push(connections);
        const received: { source: string, bytes: number[] }[] = [];
        connections.received.subscribe(({ source, bytes }) =>
            received.push({ source, bytes: [...bytes] }));
        return { comm, connections, received, count };
    }
    const states = (connections: DirectConnections) =>
        connections.status().map(({ peer, state }) => `${peer} ${state}`);

    beforeEach(() => {
        server = new MockCommunicator('server');
        room = new Map([['server', server]]);
        sent = new Map();
        network = new FakeNetwork();
        on.clear();
        time = 0;
        relay = new RollbackRelay(server, { autoClock: false });
    });
    afterEach(() => {
        for (const connections of made.splice(0)) {
            connections.close();
        }
        relay.close();
    });

    it('makes nothing and says nothing with the setting off, whatever the '
        + 'others do', async () => {
        on.add('a');
        const a = player('a');
        const b = player('b');
        await settle();
        expect(network.made.length).toBe(0);
        expect(sent.get('b')).toEqual([]);
        // a said hello, and nobody answered.
        expect(sent.get('a')).toEqual([
            { kind: 'directSignal', to: 'b', signal: { type: 'hello' } }]);
        expect(states(a.connections)).toEqual(['b server']);
        expect(states(b.connections)).toEqual(['a server']);
        // An offer all the same: still nothing.
        a.comm.sendMessage(wrapRollbackMessage({ kind: 'directSignal', to: 'b',
            signal: { type: 'offer', sdp: sdpOf(0) } }), 'server');
        await settle();
        expect(network.made.length).toBe(0);
        expect(sent.get('b')).toEqual([]);
    });

    it('connects two players who both have it on, unordered and unreliable, '
        + 'and carries their records each way', async () => {
        on.add('a').add('b');
        const a = player('a');
        const b = player('b');
        await settle();
        expect(network.made.length).toBe(2);
        expect(network.made[0]!.configuration).toEqual(
            { iceServers: [{ urls: DIRECT_STUN_SERVER }] });
        // The smaller uuid made the offer and the channel.
        expect(network.made[0]!.channel!.options).toEqual(
            { ordered: false, maxRetransmits: 0 });
        expect(states(a.connections)).toEqual(['b direct']);
        expect(states(b.connections)).toEqual(['a direct']);
        a.connections.send(new Uint8Array([1, 2, 3]));
        b.connections.send(new Uint8Array([9]));
        await settle();
        expect(b.received).toEqual([{ source: 'a', bytes: [1, 2, 3] }]);
        expect(a.received).toEqual([{ source: 'b', bytes: [9] }]);
        expect(a.connections.status()[0]!.roundTripMs).toBeDefined();
    });

    it('closes at once when either switches it off, and comes back when it '
        + 'is on again', async () => {
        on.add('a').add('b');
        const a = player('a');
        const b = player('b');
        await settle();
        on.delete('b');
        b.connections.sync();
        expect(network.open.length).toBe(0);
        expect(states(b.connections)).toEqual(['a server']);
        await settle();
        expect(states(a.connections)).toEqual(['b server']);
        // And a does not try on its own.
        expect(network.made.length).toBe(2);
        b.connections.send(new Uint8Array([1]));
        a.connections.send(new Uint8Array([1]));
        await settle();
        expect(a.received.concat(b.received)).toEqual([]);
        time += 6000;
        on.add('b');
        b.connections.sync();
        await settle();
        expect(states(a.connections)).toEqual(['b direct']);
        expect(states(b.connections)).toEqual(['a direct']);
    });

    it('falls back to the server when the connection dies, and tries again '
        + 'only when the room changes', async () => {
        on.add('a').add('b').add('c');
        const a = player('a');
        const b = player('b');
        await settle();
        network.cut();
        await settle();
        expect(states(a.connections)).toEqual(['b server']);
        expect(states(b.connections)).toEqual(['a server']);
        const tried = network.made.length;
        a.connections.sync();
        b.connections.sync();
        await settle();
        expect(network.made.length).toBe(tried);
        // Somebody comes in: one more try each.
        time += 6000;
        network.reachable = true;
        const c = player('c');
        await settle();
        expect(states(a.connections)).toEqual(['b direct', 'c direct']);
        expect(states(b.connections)).toEqual(['a direct', 'c direct']);
        expect(states(c.connections)).toEqual(['a direct', 'b direct']);
    });

    it('never connects a pair that cannot reach each other, and does not '
        + 'keep trying', async () => {
        on.add('a').add('b');
        network.reachable = false;
        jasmine.clock().install();
        try {
            const a = player('a');
            player('b');
            for (let i = 0; i < 40; i++) {
                await Promise.resolve();
            }
            expect(states(a.connections)).toEqual(['b connecting']);
            jasmine.clock().tick(21_000);
            expect(states(a.connections)).toEqual(['b server']);
            jasmine.clock().tick(120_000);
            expect(network.made.length).toBe(2);
        } finally {
            jasmine.clock().uninstall();
        }
    });

    it('drops the connection to a player who leaves, and sets everything up '
        + 'again under a new uuid after a reconnect', async () => {
        on.add('a').add('b').add('a2');
        const a = player('a');
        const b = player('b');
        await settle();
        // a's socket reconnects: the server knows it as a2 now.
        time += 6000;
        room.delete('a');
        a.comm.uuid = 'a2';
        room.set('a2', a.comm);
        sent.set('a2', []);
        members();
        await settle();
        expect(states(b.connections)).toEqual(['a2 direct']);
        expect(states(a.connections)).toEqual(['b direct']);
        expect(network.open.length).toBe(2);
        b.connections.send(new Uint8Array([7]));
        await settle();
        expect(a.received).toEqual([{ source: 'b', bytes: [7] }]);
    });

    it('takes setup messages from the server alone, and an offer only from '
        + 'the player whose it is to make', async () => {
        on.add('a').add('b');
        const a = player('a');
        const b = player('b');
        on.delete('a');
        a.connections.sync();
        await settle();
        const before = network.made.length;
        // As if b itself had sent it to a.
        a.comm.messages.next({ source: 'b', message: wrapRollbackMessage({
            kind: 'directSignaled', from: 'b', signal: { type: 'hello' } }) });
        on.add('a');
        // b is the larger uuid: it answers, it does not offer.
        a.comm.messages.next({ source: 'server', message: wrapRollbackMessage({
            kind: 'directSignaled', from: 'b', signal: { type: 'offer', sdp: sdpOf(9) } }) });
        // Nor from somebody who is not in the room.
        a.comm.messages.next({ source: 'server', message: wrapRollbackMessage({
            kind: 'directSignaled', from: 'z', signal: { type: 'hello' } }) });
        expect(network.made.length).toBe(before);
        expect(states(b.connections)).toEqual(['a server']);
    });

    it('uses the first data channel called inputs and closes any other',
        async () => {
            on.add('a').add('b');
            const a = player('a');
            const b = player('b');
            await settle();
            const answerer = network.made[1]!;
            const second = new FakeChannel();
            const named = new FakeChannel(undefined, 'something else');
            for (const channel of [second, named]) {
                channel.readyState = 'open';
                answerer.ondatachannel!({ channel });
                expect(channel.readyState).toBe('closed');
            }
            // The one in use is as it was.
            expect(states(b.connections)).toEqual(['a direct']);
            a.connections.send(new Uint8Array([4]));
            await settle();
            expect(b.received).toEqual([{ source: 'a', bytes: [4] }]);
            // One of another name is not taken as the first either.
            const lone = new FakeChannel(undefined, 'other');
            lone.readyState = 'open';
            const before = network.made.length;
            time += 6000;
            fromServer(b.comm, 'a', { type: 'offer', sdp: sdpOf(0) });
            await settle();
            expect(network.made.length).toBe(before + 1);
            network.made[before]!.ondatachannel!({ channel: lone });
            expect(lone.readyState).toBe('closed');
            expect(states(b.connections)).toEqual(['a connecting']);
        });

    it('takes so many addresses for a connection and no more, before its '
        + 'description or after', async () => {
        on.add('a').add('b');
        player('a');
        const b = player('b');
        await settle();
        const answerer = network.made[1]!;
        const taken = answerer.candidates;
        for (let i = 0; i < 200; i++) {
            fromServer(b.comm, 'a', { type: 'candidate', candidate: 'candidate 0' });
        }
        await settle();
        expect(answerer.candidates).toBeGreaterThan(taken);
        expect(answerer.candidates).toBe(64);
    });

    it('makes one connection to a player in five seconds, however often it '
        + 'is asked', async () => {
        on.add('a').add('b');
        player('a');
        const b = player('b');
        await settle();
        expect(b.count.made).toBe(1);
        jasmine.clock().install();
        try {
            const turns = async () => {
                for (let i = 0; i < 40; i++) {
                    await Promise.resolve();
                }
            };
            for (let i = 0; i < 20; i++) {
                time += 100;
                fromServer(b.comm, 'a', { type: 'offer', sdp: sdpOf(0) });
                fromServer(b.comm, 'a', { type: 'hello' });
                await turns();
            }
            // Two seconds after the first: none yet.
            expect(b.count.made).toBe(1);
            time += 3000;
            jasmine.clock().tick(3000);
            await turns();
            expect(b.count.made).toBe(2);
            for (let i = 0; i < 20; i++) {
                time += 100;
                fromServer(b.comm, 'a', { type: 'offer', sdp: sdpOf(0) });
                await turns();
            }
            expect(b.count.made).toBe(2);
            // Nor does switching it off and on start the count over.
            on.delete('b');
            b.connections.sync();
            on.add('b');
            b.connections.sync();
            fromServer(b.comm, 'a', { type: 'offer', sdp: sdpOf(0) });
            await turns();
            expect(b.count.made).toBe(2);
        } finally {
            jasmine.clock().uninstall();
        }
    });

    it('takes so many messages from a player at once, and none that is too '
        + 'long', async () => {
        on.add('a').add('b');
        const a = player('a');
        const b = player('b');
        await settle();
        a.connections.send(new Uint8Array(4097));
        await settle();
        expect(b.received).toEqual([]);
        a.connections.send(new Uint8Array(4096));
        for (let i = 0; i < 500; i++) {
            a.connections.send(new Uint8Array([i & 255]));
        }
        await settle();
        expect(b.received.length).toBeGreaterThan(200);
        expect(b.received.length).toBeLessThanOrEqual(240);
        expect(b.received[0]!.bytes.length).toBe(4096);
        // A second later, a second's worth more.
        const before = b.received.length;
        time += 1000;
        for (let i = 0; i < 500; i++) {
            a.connections.send(new Uint8Array([i & 255]));
        }
        await settle();
        expect(b.received.length - before).toBe(120);
    });

    it('answers one hello with a welcome, and many with one more five '
        + 'seconds on', async () => {
        on.add('a').add('b');
        player('a');
        const b = player('b');
        await settle();
        const welcomes = () => sent.get('b')!.filter(message =>
            message.kind === 'directSignal' && message.signal.type === 'welcome').length;
        // (b came second: it said hello and has had none to answer.)
        expect(welcomes()).toBe(0);
        jasmine.clock().install();
        try {
            for (let i = 0; i < 50; i++) {
                time += 10;
                fromServer(b.comm, 'a', { type: 'hello' });
            }
            expect(welcomes()).toBe(1);
            time += 5000;
            jasmine.clock().tick(5000);
            expect(welcomes()).toBe(2);
            jasmine.clock().tick(60_000);
            expect(welcomes()).toBe(2);
            // Long after, a hello is answered at once.
            time += 60_000;
            fromServer(b.comm, 'a', { type: 'hello' });
            expect(welcomes()).toBe(3);
        } finally {
            jasmine.clock().uninstall();
        }
    });

    it('takes a session description only of one data channel, with no '
        + 'audio, video or address over TCP', () => {
        expect(dataChannelDescription(sdpOf(1))).toEqual({ candidates: 0 });
        expect(dataChannelDescription(sdpOf(1,
            'a=candidate:1 1 udp 2122260223 192.0.2.1 54321 typ host\r\n'
            + 'a=candidate:2 1 UDP 1686052607 198.51.100.1 54321 typ srflx\r\n')))
            .toEqual({ candidates: 2 });
        for (const refused of [
            '', 'offer 0', 'v=0\r\n',
            sdpOf(1, 'm=audio 9 UDP/TLS/RTP/SAVPF 111\r\n'),
            sdpOf(1, 'm=video 9 UDP/TLS/RTP/SAVPF 96\r\n'),
            sdpOf(1, 'm=application 9 UDP/DTLS/SCTP webrtc-datachannel\r\n'),
            sdpOf(1).replace('m=application', 'm=audio'),
            sdpOf(1).replace('webrtc-datachannel', '5000'),
            sdpOf(1, 'a=candidate:1 1 tcp 1518280447 192.0.2.1 9 typ host tcptype active\r\n'),
            sdpOf(1, 'a=candidate:1 1 TCP 1518280447 192.0.2.1 9 typ host\r\n'),
            // (Whatever ends its lines.)
            sdpOf(1).replace(/\r\n/g, '\n') + 'm=video 9 UDP/TLS/RTP/SAVPF 96\n',
        ]) {
            expect(dataChannelDescription(refused)).withContext(refused).toBeUndefined();
        }
        expect(isTcpCandidate('candidate:1 1 tcp 1518280447 192.0.2.1 9 typ host')).toBeTrue();
        expect(isTcpCandidate('candidate:1 1 udp 2122260223 192.0.2.1 54321 typ host'))
            .toBeFalse();
    });

    it('gives the browser no description but a data channel\'s, counts the '
        + 'addresses in one, and takes none over TCP', async () => {
        on.add('a').add('b');
        const a = player('a');
        const b = player('b');
        await settle();
        const described = (connection: FakeConnection) => connection.remote !== undefined;
        // An offer with a video section: b makes a connection for it and
        // gives it nothing.
        time += 6000;
        fromServer(b.comm, 'a', { type: 'offer',
            sdp: sdpOf(0, 'm=video 9 UDP/TLS/RTP/SAVPF 96\r\n') });
        await settle();
        const refused = network.made[network.made.length - 1]!;
        expect(described(refused)).toBeFalse();
        expect(states(b.connections)).toEqual(['a server']);
        // The addresses inside a description count against the 64, and one
        // over TCP is not passed on.
        time += 6000;
        const lines = Array.from({ length: 60 }, (_, i) =>
            `a=candidate:${i} 1 udp 1 192.0.2.1 ${1000 + i} typ host\r\n`).join('');
        fromServer(b.comm, 'a', { type: 'offer', sdp: sdpOf(0, lines) });
        await settle();
        const counted = network.made[network.made.length - 1]!;
        expect(described(counted)).toBeTrue();
        const given = counted.candidates;
        fromServer(b.comm, 'a', { type: 'candidate',
            candidate: 'candidate:1 1 tcp 1 192.0.2.1 9 typ host tcptype active' });
        for (let i = 0; i < 20; i++) {
            fromServer(b.comm, 'a', { type: 'candidate',
                candidate: 'candidate:1 1 udp 1 192.0.2.1 2000 typ host' });
        }
        await settle();
        expect(counted.candidates - given).toBeLessThanOrEqual(4);
        expect(counted.candidates - given).toBeGreaterThan(0);
        // And a description with more than the budget is refused whole.
        time += 6000;
        fromServer(b.comm, 'a', { type: 'offer', sdp: sdpOf(0, lines + lines) });
        await settle();
        expect(described(network.made[network.made.length - 1]!)).toBeFalse();
        // An answer likewise. (b is out of it: a's offer is answered here.)
        on.delete('b');
        b.connections.sync();
        await settle();
        time += 6000;
        const before = network.made.length;
        fromServer(a.comm, 'b', { type: 'hello' });
        await settle();
        const offering = network.made[before]!;
        expect(offering.connectionState).toBe('new');
        fromServer(a.comm, 'b', { type: 'answer',
            sdp: sdpOf(before + 1, 'm=audio 9 UDP/TLS/RTP/SAVPF 111\r\n') });
        await settle();
        expect(described(offering)).toBeFalse();
        expect(offering.connectionState).toBe('closed');
        expect(states(a.connections)).toEqual(['b server']);
    });
});
