import * as https from "https";
import * as http from "http";
import * as t from "io-ts";
import "jasmine";
import { SocketChannelServer, TEXT_FRAME_CLOSE_CODE } from "./socket_channel_server.js";
import { SocketMessage } from "./socket_message.js";
import { MessageType } from "./communicator_message.js";
import { CommunicatorServer } from "./communicator_server.js";
import { MultiRoom } from "./multi_room_communicator.js";
import {
    RELAY_INPUTS_BURST, RELAY_INPUTS_MAX_BYTES, RELAY_INPUTS_MAX_INPUTS,
    RELAY_INPUTS_REFILL_PER_S, RelayInputAllowance, RollbackRelay,
} from "./rollback_relay.js";
import { wrapRollbackMessage } from "./rollback_protocol.js";
import { firstValueFrom, Subject } from "rxjs";
import { take } from "rxjs/operators";
import { WebSocket, WebSocketServer } from "ws";
import { Callbacks, On, trackOn } from "./test_utils.js";
import { decodeWireOrThrow, WireCodec } from "./wire_codec.js";
import {
    liveWireCodec, liveWireFingerprint, peekWireRollbackKind, socketCodecFor,
    WireMessage,
} from "./wire_schemas.js";
import { UncarriableMessageError } from "./wire_send_policy.js";

/**
 * The frames here go through a schema'd codec whose payload is untyped
 * (opaque), so the plumbing specs can send any shape; the live wire's
 * typed schema is exercised end to end in binary_wire_test.ts.
 */
const codec = socketCodecFor(t.unknown);

describe("SocketChannelServer", function () {

    let wss: jasmine.SpyObj<WebSocketServer>;
    let wssCallbacks: Callbacks;

    beforeEach(() => {
        wss = jasmine.createSpyObj<WebSocketServer>("WebSocket.Server Spy", ["on"]);
        let on: On;
        [wssCallbacks, on] = trackOn();
        wss.on.and.callFake(on);
    });

    it("should be created", () => {
        const server = new SocketChannelServer({
            wss, codec,
        });
        expect(server).toBeDefined();
    });

    it("binds to the `upgrade` event on the http server", () => {
        const httpsServer =
            jasmine.createSpyObj<https.Server>("http.Server Spy", ["on"]);

        const [callbacks, on] = trackOn();
        httpsServer.on.and.callFake(on);
        new SocketChannelServer({
            server: httpsServer
        });

        expect(callbacks["upgrade"].length).toBe(1);
    });

    it("binds to the websocket's `connection` listener", () => {
        new SocketChannelServer({
            wss, timeout: 10, codec,
        });

        expect(wss.on).toHaveBeenCalled();
        expect(wss.on.calls.mostRecent().args[0]).toBe("connection");
    });

    it("binds listeners to a client's socket", () => {
        new SocketChannelServer({
            wss, timeout: 10, codec,
        });

        const webSocket = jasmine.createSpyObj<WebSocket>("WebSocket Spy",
            ["on", "removeAllListeners", "terminate"]);
        const [webSocketCallbacks, on] = trackOn();
        webSocket.on.and.callFake(on);
        (webSocket as any).readyState = WebSocket.CONNECTING;

        expect(wssCallbacks["connection"][0]).toBeDefined();
        wssCallbacks["connection"][0](webSocket as unknown as WebSocket);

        expect(webSocketCallbacks["open"].length).toBe(1);
        expect(webSocketCallbacks["message"].length).toBe(1);
        expect(webSocketCallbacks["close"].length).toBe(1);
        // ws emits `error` for protocol violations (invalid UTF-8 in a
        // text frame, a frame over maxPayload); an EventEmitter with no
        // error listener throws ERR_UNHANDLED_ERROR — process exit.
        expect(webSocketCallbacks["error"].length).toBe(1);
        expect(() => webSocketCallbacks["error"][0](
            new Error('WS_ERR_INVALID_UTF8'))).not.toThrow();
    });

    it("bounds the frame size it will buffer", () => {
        const httpsServer =
            jasmine.createSpyObj<https.Server>("http.Server Spy", ["on"]);
        const [, on] = trackOn();
        httpsServer.on.and.callFake(on);
        const server = new SocketChannelServer({ server: httpsServer });
        // ws's default is 100 MiB, fully buffered and JSON.parsed per
        // frame from any client that passed the version gate.
        expect(server.wss.options.maxPayload).toBe(16 * 1024 * 1024);
        expect(server.wss.options.perMessageDeflate).toEqual(jasmine.objectContaining({
            threshold: 1024,
            clientNoContextTakeover: true,
            serverNoContextTakeover: true,
        }));
    });

    it("broadcast() encodes the frame once and sends the exact buffer to every open recipient", () => {
        const encodeSpy = jasmine.createSpy("encode").and.callFake(
            (v: unknown) => codec.encode(v));
        const countingCodec = {
            encoding: codec.encoding,
            encode: encodeSpy,
            decode: codec.decode.bind(codec),
        };
        const server = new SocketChannelServer({
            wss, timeout: 10, codec: countingCodec,
        });

        const clients = [0, 1, 2].map(() => {
            const c = new ClientHarness(server);
            wssCallbacks["connection"][0](c.websocket as unknown as WebSocket);
            c.open();
            return c;
        });
        const uuids = [...server.clients];
        expect(uuids.length).toBe(3);
        for (const uuid of uuids) {
            expect(server.hasClient(uuid)).toBeTrue();
        }
        expect(server.hasClient("missing")).toBeFalse();

        const sent = server.broadcast(uuids, { kind: "tickSync", tick: 42 });
        expect(sent).toBe(3);
        expect(encodeSpy).toHaveBeenCalledTimes(1);
        // All 3 sockets receive the exact same Uint8Array buffer instance.
        expect(clients[0]!.frames[0]).toBe(clients[1]!.frames[0]);
        expect(clients[1]!.frames[0]).toBe(clients[2]!.frames[0]);
        for (const c of clients) {
            expect(c.lastMessage!.message).toEqual({ kind: "tickSync", tick: 42 });
        }

        // Disconnecting updates hasClient immediately.
        clients[0]!.close();
        expect(server.hasClient(uuids[0]!)).toBeFalse();
    });

    describe("hostile frames", () => {
        it("drops an undecodable binary frame and keeps serving", async () => {
            const warnings: string[] = [];
            const server = new SocketChannelServer({
                wss, timeout: 10, warn: m => warnings.push(m), codec,
            });
            const client1 = new ClientHarness(server);
            wssCallbacks["connection"][0](client1.websocket as unknown as WebSocket);
            client1.open();

            expect(() => client1.sendBinary(new Uint8Array([0xff, 0xff, 0xff]))).not.toThrow();
            expect(() => client1.sendBinary(new Uint8Array([]))).not.toThrow();
            expect(() => client1.sendBinary(new Uint8Array([0x02, 0x7f]))).not.toThrow();
            expect(warnings.some(w => /undecodable/.test(w))).toBeTrue();

            // Still a client, still served.
            expect(server.clients.size).toBe(1);
            expect(client1.websocket.close).not.toHaveBeenCalled();
            const emitted = firstValueFrom(server.message.pipe(take(1)));
            client1.sendMessage({ message: { ok: true } });
            expect((await emitted).message).toEqual({ ok: true });
        });

        it("closes a client that sends a TEXT frame, naming the reason", () => {
            // No JSON fallback: the wire is binary. A text frame is a
            // client speaking an older build's wire.
            const warnings: string[] = [];
            const server = new SocketChannelServer({
                wss, timeout: 10, warn: m => warnings.push(m), codec,
            });
            const client1 = new ClientHarness(server);
            wssCallbacks["connection"][0](client1.websocket as unknown as WebSocket);
            client1.open();

            const messages: unknown[] = [];
            server.message.subscribe(m => messages.push(m));
            client1.sendRaw(JSON.stringify(SocketMessage.encode({ message: { ok: true } })));
            expect(messages).toEqual([]);
            expect(client1.websocket.close).toHaveBeenCalledWith(
                TEXT_FRAME_CLOSE_CODE, jasmine.stringMatching(/text frames are not accepted.*Avro/));
            expect(warnings.some(w => /text frame/.test(w))).toBeTrue();
        });

        it("a refused socket has an error listener while its close frame is in flight",
            () => {
                const server = new SocketChannelServer({
                    wss, timeout: 10, buildVersion: 'v1', warn: () => { },
                });
                const webSocket = jasmine.createSpyObj<WebSocket>("WebSocket Spy",
                    ["on", "close", "removeAllListeners", "terminate"]);
                const [callbacks, on] = trackOn();
                webSocket.on.and.callFake(on);
                (webSocket as any).readyState = WebSocket.OPEN;
                wssCallbacks["connection"][0](webSocket as unknown as WebSocket,
                    { url: '/?v=v2' } as never);
                expect(webSocket.close).toHaveBeenCalled();
                expect(server.clients.size).toBe(0);
                expect(callbacks["error"]?.length).toBe(1);
                expect(() => callbacks["error"][0](new Error('x'))).not.toThrow();
            });
    });

    it("creates an entry for a new client in the clients set", () => {
        const server = new SocketChannelServer({
            wss, timeout: 10, codec,
        });
        const webSocket = jasmine.createSpyObj<WebSocket>("WebSocket Spy",
            ["on", "removeAllListeners", "terminate"]);
        const [webSocketCallbacks, on] = trackOn();
        webSocket.on.and.callFake(on);
        (webSocket as any).readyState = WebSocket.CONNECTING;
        wssCallbacks["connection"][0](webSocket as unknown as WebSocket);

        const uuids = [...server.clients];
        expect(uuids.length).toBe(1);
    });

    it("emits when a client connects", async () => {
        const server = new SocketChannelServer({
            wss, timeout: 10, codec,
        });

        // Connect client 1
        const client1 = new ClientHarness(server);
        wssCallbacks["connection"][0](client1.websocket as unknown as WebSocket);
        const client1Uuid = [...server.clients][0];

        const peerConnectPromise = firstValueFrom(server.clientConnect.pipe(take(1)));

        client1.open();

        const peerConnect = await peerConnectPromise;
        expect(peerConnect).toEqual(client1Uuid);
    });

    it("emits when a client disconnects", async () => {
        const server = new SocketChannelServer({
            wss, timeout: 10, codec,
        });

        // Connect client 1
        const client1 = new ClientHarness(server);
        wssCallbacks["connection"][0](client1.websocket as unknown as WebSocket);
        const client1Uuid = [...server.clients][0];
        client1.open();

        const peerDisconnectPromise = firstValueFrom(server.clientDisconnect.pipe(take(1)));

        client1.close();

        const peerDisconnect = await peerDisconnectPromise;
        expect(peerDisconnect).toEqual(client1Uuid);
    });

    it("send() sends a message to a peer", () => {
        const server = new SocketChannelServer({
            wss, timeout: 10, codec,
        });

        const testMessage = {
            foo: 'bar',
            cat: 'dog',
        };

        // Connect client 1
        const client1 = new ClientHarness(server);
        wssCallbacks["connection"][0](client1.websocket as unknown as WebSocket);
        const client1UUID = [...server.clients][0];
        client1.open();

        server.send(client1UUID, testMessage);

        expect(client1.lastMessage!.message)
            .toEqual(testMessage);
    });

    it("emits messages sent by clients", async () => {
        const server = new SocketChannelServer({
            wss, timeout: 10, codec,
        });

        // Connect client 1
        const client1 = new ClientHarness(server);
        wssCallbacks["connection"][0](client1.websocket as unknown as WebSocket);
        const client1Uuid = [...server.clients][0];
        client1.open();

        const testMessage = {
            foo: 'bar',
            cat: 'dog',
        };

        const serverEmitsPromise = firstValueFrom(server.message.pipe(take(1)));


        client1.sendMessage({ message: testMessage });

        const serverEmits = await serverEmitsPromise;

        expect(serverEmits.message).toEqual(testMessage);
        expect(serverEmits.source).toEqual(client1Uuid);
    });

    it("pings a client if it hasn't received a message in a while", async () => {
        jasmine.clock().install();

        const server = new SocketChannelServer({
            wss, codec,
            timeout: 10, // 10 ms
        });

        // Connect client 1
        const client1 = new ClientHarness(server);
        wssCallbacks["connection"][0](client1.websocket as unknown as WebSocket);

        client1.open();

        jasmine.clock().tick(11);
        expect(client1.lastMessage!.ping).toBe(true);

        jasmine.clock().tick(11)

        jasmine.clock().uninstall();
    });

    it("does not disconnect a client if it replies", async () => {
        jasmine.clock().install();

        const server = new SocketChannelServer({
            wss, codec,
            timeout: 10, // 10 ms
        });

        // Connect client 1
        const client1 = new ClientHarness(server);
        wssCallbacks["connection"][0](client1.websocket as unknown as WebSocket);
        const client1Uuid = [...server.clients][0];
        client1.open();

        jasmine.clock().tick(11);
        expect(client1.lastMessage?.ping).toBe(true);

        client1.sendMessage({ pong: true });

        jasmine.clock().tick(11);

        expect([...server.clients]).toEqual([client1Uuid]);

        jasmine.clock().uninstall();
    });

    it("disconnects a client if it doesn't reply in time", async () => {
        jasmine.clock().install();

        const server = new SocketChannelServer({
            wss, codec,
            timeout: 10, // 10 ms
        });

        // Connect client 1
        const client1 = new ClientHarness(server);
        wssCallbacks["connection"][0](client1.websocket as unknown as WebSocket);
        const client1Uuid = [...server.clients][0];
        client1.open();

        const peerDisconnectPromise = firstValueFrom(server.clientDisconnect.pipe(take(1)));

        jasmine.clock().tick(25);

        const peerDisconnect = await peerDisconnectPromise;
        expect(peerDisconnect).toEqual(client1Uuid);
        // ...and closes the socket: forgetting the map entry alone left
        // the TCP connection open with no listeners at all (a leaked
        // descriptor per keepalive cycle, and a crash on a late error).
        expect(client1.websocket.terminate).toHaveBeenCalled();
        expect(server.clients.size).toBe(0);
        // A close event trailing the timeout removal is harmless.
        expect(() => client1.close()).not.toThrow();
        jasmine.clock().uninstall();
    });

    it("replies to pings", async () => {
        const server = new SocketChannelServer({
            wss, timeout: 10, codec,
        });

        // Connect client 1
        const client1 = new ClientHarness(server);
        wssCallbacks["connection"][0](client1.websocket as unknown as WebSocket);
        client1.open();

        client1.sendMessage({ ping: true });

        expect(client1.lastMessage!.pong).toBe(true);
    });

    /**
     * A message the wire codec cannot encode (#272): a hard error under
     * the strict policy — the default here, NODE_ENV not being
     * production — and a dropped-with-a-warning under recover. Never
     * sent, and never the client's problem, in either.
     */
    describe("a message the wire cannot carry", () => {
        // The opaque payload encoding has no branch for a function.
        const uncarriable = { f: () => 1 };

        function connect(server: SocketChannelServer) {
            const client = new ClientHarness(server);
            wssCallbacks["connection"][0](client.websocket as unknown as WebSocket);
            client.open();
            return { client, uuid: [...server.clients][0] };
        }

        it("throws under the default (strict) policy and keeps the client", () => {
            const warn = jasmine.createSpy<(m: string) => void>("warn");
            const server = new SocketChannelServer({ wss, timeout: 10, codec, warn });
            const { client, uuid } = connect(server);

            expect(() => server.send(uuid, uncarriable)).toThrowError(UncarriableMessageError,
                /Not sending a message to .* the avro wire cannot carry/);
            expect(client.frames).toEqual([]);
            expect(warn).not.toHaveBeenCalled();
            expect(client.websocket.close).not.toHaveBeenCalled();
            expect(server.clients.has(uuid)).toBeTrue();

            expect(server.send(uuid, { ok: true })).toBeTrue();
            expect(client.lastMessage!.message).toEqual({ ok: true });
        });

        it("drops it with a warning under the recover policy", () => {
            const warn = jasmine.createSpy<(m: string) => void>("warn");
            const server = new SocketChannelServer({
                wss, timeout: 10, codec, warn, sendPolicy: 'recover',
            });
            const { client, uuid } = connect(server);

            expect(server.send(uuid, uncarriable)).toBeFalse();
            expect(client.frames).toEqual([]);
            expect(warn).toHaveBeenCalledTimes(1);
            expect(warn.calls.mostRecent().args[0])
                .toMatch(/Not sending a message to .* the avro wire cannot carry/);

            expect(server.send(uuid, { ok: true })).toBeTrue();
            expect(client.lastMessage!.message).toEqual({ ok: true });
        });
    });

    describe("relay inputs pre-decode limits (#473)", () => {
        const live = liveWireCodec();

        function encodeLiveFrame(frame: WireMessage): Uint8Array {
            return live.encode(SocketMessage.encode(frame));
        }

        function encodeInputsFrame(room: string, tick: number,
            inputs: { kind: 'control', events: { action: 'accelerate', state: 'start' }[] }[]
                | { kind: 'setJumpRoute', route: string[] }[]
                | { kind: 'jettisonCargo' }[] = [
                    { kind: 'control', events: [{ action: 'accelerate', state: 'start' }] },
                ]): Uint8Array {
            return encodeLiveFrame({
                message: {
                    type: MessageType.message,
                    message: {
                        room,
                        message: { rollback: { kind: 'inputs', record: { tick, inputs } } },
                    },
                },
            });
        }

        function connectLive(server: SocketChannelServer) {
            const client = new ClientHarness(server, live);
            wssCallbacks["connection"][0](client.websocket as unknown as WebSocket);
            client.open();
            return { client, uuid: [...server.clients][0]! };
        }

        it("peekWireRollbackKind identifies rollback kinds from raw Avro bytes", () => {
            expect(peekWireRollbackKind(encodeInputsFrame('nova:128', 1))).toBe('inputs');
            expect(peekWireRollbackKind(encodeLiveFrame({
                message: {
                    type: MessageType.message,
                    message: {
                        room: 'nova:128',
                        message: {
                            rollback: {
                                kind: 'desyncDump',
                                dump: { tick: 1, engine: 'test', checkpoints: [], rollbackLog: [] },
                            },
                        },
                    },
                },
            }))).toBe('desyncDump');
            expect(peekWireRollbackKind(encodeLiveFrame({
                message: {
                    type: MessageType.message,
                    message: {
                        room: 'nova:128',
                        message: { rollback: { kind: 'joinRequest' } },
                    },
                },
            }))).toBe('joinRequest');
            expect(peekWireRollbackKind(encodeLiveFrame({ ping: true }))).toBeUndefined();
            expect(peekWireRollbackKind(encodeLiveFrame({
                message: {
                    type: MessageType.message,
                    message: { room: 'nova:128', inRoom: true },
                },
            }))).toBeUndefined();
            expect(peekWireRollbackKind(new Uint8Array([]))).toBeUndefined();
            expect(peekWireRollbackKind(new Uint8Array([0xff, 0xff]))).toBeUndefined();
        });

        it("drops oversized and rate-limited inputs frames before Avro decoding without disconnecting", () => {
            let now = 1000;
            const decodeSpy = jasmine.createSpy("decode").and.callFake(
                (bytes: Uint8Array) => live.decode(bytes));
            const spiedLive = {
                encoding: live.encoding,
                fingerprint: liveWireFingerprint(),
                encode: live.encode.bind(live),
                decode: decodeSpy,
            };
            const allowance = new RelayInputAllowance();
            const server = new SocketChannelServer({
                wss, timeout: 10000, codec: spiedLive, inputAllowance: allowance,
                now: () => now,
            });
            const { client, uuid } = connectLive(server);
            const received: unknown[] = [];
            server.message.subscribe(m => received.push(m));

            // 1. Oversized inputs frame (> RELAY_INPUTS_MAX_BYTES): dropped
            // BEFORE codec.decode is ever called, and client stays connected.
            const hugeInputs = encodeInputsFrame('nova:128', 1, [
                { kind: 'setJumpRoute', route: ['x'.repeat(RELAY_INPUTS_MAX_BYTES + 1)] },
            ]);
            expect(hugeInputs.length).toBeGreaterThan(RELAY_INPUTS_MAX_BYTES);
            client.sendBinary(hugeInputs);
            expect(decodeSpy).not.toHaveBeenCalled();
            expect(received.length).toBe(0);
            expect(client.websocket.close).not.toHaveBeenCalled();
            expect(server.hasClient(uuid)).toBeTrue();

            // 2. Large non-inputs frame (desyncDump > RELAY_INPUTS_MAX_BYTES)
            // still decodes and passes through untouched (and spends no inputs token).
            const bigDump = encodeLiveFrame({
                message: {
                    type: MessageType.message,
                    message: {
                        room: 'nova:128',
                        message: {
                            rollback: {
                                kind: 'desyncDump',
                                dump: {
                                    tick: 60,
                                    engine: 'x'.repeat(RELAY_INPUTS_MAX_BYTES + 1024),
                                    checkpoints: [],
                                    rollbackLog: [],
                                },
                            },
                        },
                    },
                },
            });
            expect(bigDump.length).toBeGreaterThan(RELAY_INPUTS_MAX_BYTES);
            client.sendBinary(bigDump);
            expect(decodeSpy).toHaveBeenCalledTimes(1);
            expect(received.length).toBe(1);

            // 3. The oversized inputs frame spent 1 token, so only
            // RELAY_INPUTS_BURST - 1 small inputs frames decode before the
            // rate limit drops the rest BEFORE decoding.
            decodeSpy.calls.reset();
            received.length = 0;
            const smallInputs = encodeInputsFrame('nova:128', 2);
            for (let i = 0; i < RELAY_INPUTS_BURST + 50; i++) {
                client.sendBinary(smallInputs);
            }
            expect(decodeSpy).toHaveBeenCalledTimes(RELAY_INPUTS_BURST - 1);
            expect(received.length).toBe(RELAY_INPUTS_BURST - 1);
            expect(client.websocket.close).not.toHaveBeenCalled();

            // 4. After 1 second, RELAY_INPUTS_REFILL_PER_S more decode.
            decodeSpy.calls.reset();
            received.length = 0;
            now += 1000;
            for (let i = 0; i < RELAY_INPUTS_REFILL_PER_S + 20; i++) {
                client.sendBinary(smallInputs);
            }
            expect(decodeSpy).toHaveBeenCalledTimes(RELAY_INPUTS_REFILL_PER_S);
            expect(received.length).toBe(RELAY_INPUTS_REFILL_PER_S);
        });

        it("charges each inputs record once across SocketChannelServer and RollbackRelay when sharing one allowance", () => {
            let now = 1000;
            const allowance = new RelayInputAllowance();
            const channel = new SocketChannelServer({
                wss, timeout: 10000, codec: live, inputAllowance: allowance,
                now: () => now,
            });
            const comm = new CommunicatorServer(channel);
            const multiRoom = new MultiRoom(comm);
            const serverRoom = multiRoom.join('nova:128');
            const relay = new RollbackRelay(serverRoom, {
                autoClock: false, inputAllowance: allowance, now: () => now,
            });
            try {
                const { client } = connectLive(channel);
                // Join room nova:128.
                client.sendBinary(encodeLiveFrame({
                    message: {
                        type: MessageType.message,
                        message: { room: 'nova:128', inRoom: true },
                    },
                }));

                // 10 oversized frames (dropped at socket) + 10 over-count frames
                // (dropped at relay) all charge the same shared bucket.
                const hugeInputs = encodeInputsFrame('nova:128', 1, [
                    { kind: 'setJumpRoute', route: ['x'.repeat(RELAY_INPUTS_MAX_BYTES + 1)] },
                ]);
                const overCountInputs = encodeInputsFrame('nova:128', 1,
                    Array.from({ length: RELAY_INPUTS_MAX_INPUTS + 1 },
                        () => ({ kind: 'jettisonCargo' as const })));
                for (let i = 0; i < 10; i++) {
                    client.sendBinary(hugeInputs);
                    client.sendBinary(overCountInputs);
                }
                expect(relay.inputLog.length).toBe(0);

                // Exactly RELAY_INPUTS_BURST - 20 valid inputs records pass
                // (proving valid frames are NOT double-charged).
                const validFrame = encodeInputsFrame('nova:128', 5);
                for (let i = 0; i < RELAY_INPUTS_BURST; i++) {
                    client.sendBinary(validFrame);
                }
                expect(relay.inputLog.length).toBe(RELAY_INPUTS_BURST - 20);

                // Catch-up still works while input budget is empty.
                client.frames.length = 0;
                client.sendBinary(encodeLiveFrame({
                    message: {
                        type: MessageType.message,
                        message: {
                            room: 'nova:128',
                            message: wrapRollbackMessage({
                                kind: 'joinRequest', schema: liveWireFingerprint(),
                            }) as never,
                        },
                    },
                }));
                expect(client.frames.length).toBeGreaterThan(0);

                // Disconnecting forgets the peer's allowance.
                client.close();
            } finally {
                relay.close();
            }
        });
    });
});

class ClientHarness {
    readonly websocket: jasmine.SpyObj<WebSocket>;
    readonly callbacks: Callbacks;
    readonly messagesFromServer = new Subject<SocketMessage>();
    lastMessage?: SocketMessage;
    /** Every frame the server sent, raw. */
    readonly frames: unknown[] = [];

    constructor(private server: SocketChannelServer, private harnessCodec: WireCodec = codec) {
        this.websocket = jasmine.createSpyObj<WebSocket>("WebSocket Spy",
            ["on", "send", "close", "removeAllListeners", "terminate"]);
        const [callbacks, on] = trackOn();
        this.websocket.on.and.callFake(on);
        (this.websocket as any).readyState = WebSocket.CONNECTING;
        this.callbacks = callbacks;
        this.websocket.send.and.callFake((data: unknown) => {
            this.frames.push(data);
            if (!(data instanceof Uint8Array)) {
                throw new Error(`The server sent a non-binary frame: ${String(data)}`);
            }
            const socketMessage = decodeWireOrThrow(this.harnessCodec, SocketMessage, data);
            this.messagesFromServer.next(socketMessage);
            this.lastMessage = socketMessage;
        });
    }
    open() {
        (this.websocket as any).readyState = WebSocket.OPEN;
        this.callbacks["open"][0]();
    }
    close() {
        (this.websocket as any).readyState = WebSocket.CLOSING;
        this.callbacks["close"][0]();
        (this.websocket as any).readyState = WebSocket.CLOSED;
    }
    sendMessage(message: SocketMessage) {
        this.sendBinary(this.harnessCodec.encode(SocketMessage.encode(message)));
    }
    /** A binary frame as ws hands it to the server's message listener. */
    sendBinary(bytes: Uint8Array) {
        this.callbacks["message"][0](Buffer.from(bytes), true);
    }
    /** A TEXT frame as ws hands it over: a Buffer, `isBinary` false. */
    sendRaw(text: string) {
        this.callbacks["message"][0](Buffer.from(text), false);
    }
}
