/**
 * ============================================================================
 * The in-page relay: single-player with no server (docs/byo_data.md)
 * ============================================================================
 *
 * Every system entry joins a room and waits for the server to be in it
 * (system_entry.ts): the simulation's tick clock, its input log and the
 * catch-up a join replays all come from the relay. With no server at all —
 * the installed app opened offline, with the player's own folder mounted —
 * the page runs that relay itself: the same CommunicatorServer, MultiRoom
 * and ServerPlugin the game server runs (rooms opened on demand, no
 * archive, no game data), wired to the page's CommunicatorClient through
 * an in-memory channel instead of a WebSocket. The game above the channel
 * cannot tell the difference, so offline play takes the exact code paths
 * of online play with one peer.
 *
 * Messages cross the loopback as structured clones, on a macrotask, the
 * way they cross a socket: neither end ever holds the other's objects.
 */
import { BehaviorSubject, Subject } from 'rxjs';
import { World } from 'nova_ecs/world';
import { ChannelClient, ChannelServer, MessageWithSourceType } from '../../communication/channel.js';
import { CommunicatorServer } from '../../communication/communicator_server.js';
import { MultiRoom } from '../../communication/multi_room_communicator.js';
import { mintRoomSeed } from '../../communication/rollback_relay.js';
import { DEFAULT_ROOM_RULES } from '../../nova_plugin/core/index.js';
import { MultiRoomResource, NovaPlugin } from '../../nova_plugin/nova_plugin.js';
import {
    RoomRulesResource, RoomSeedResource, ServerPlugin,
} from '../../nova_plugin/server_plugin.js';

const LOCAL_CLIENT_ID = 'local-player';

function later(f: () => void) {
    setTimeout(f, 0);
}

class LoopbackChannelServer implements ChannelServer {
    readonly message = new Subject<MessageWithSourceType<unknown>>();
    readonly clientConnect = new Subject<string>();
    readonly clientDisconnect = new Subject<string>();
    readonly clients = new Set<string>();
    readonly connected = new BehaviorSubject(true);
    deliver?: (message: unknown) => void;

    send(destination: string, message: unknown): void {
        if (!this.clients.has(destination)) {
            return;
        }
        const copy = structuredClone(message);
        later(() => this.deliver?.(copy));
    }

    disconnect(client: string): void {
        if (this.clients.delete(client)) {
            this.clientDisconnect.next(client);
        }
    }
}

class LoopbackChannelClient implements ChannelClient {
    readonly connected = new BehaviorSubject(false);
    readonly message = new Subject<unknown>();

    constructor(private readonly server: LoopbackChannelServer,
        ready: Promise<void>) {
        server.deliver = message => {
            if (!this.connected.value) {
                // Like the socket: connected on the server's first frame.
                this.connected.next(true);
            }
            this.message.next(message);
        };
        void ready.then(() => later(() => {
            server.clients.add(LOCAL_CLIENT_ID);
            server.clientConnect.next(LOCAL_CLIENT_ID);
        }), e => console.error('The in-page relay failed to start:', e));
    }

    send(message: unknown): void {
        const copy = structuredClone(message);
        later(() => this.server.message.next({ source: LOCAL_CLIENT_ID, message: copy }));
    }

    disconnect(): void {
        this.server.disconnect(LOCAL_CLIENT_ID);
        this.connected.next(false);
    }

    setReconnectPreamble(): void {
        // The loopback never replaces its connection.
    }
}

/**
 * Starts the in-page relay and returns the channel the page's
 * CommunicatorClient talks to instead of a socket. The client end
 * "connects" once the relay's plugins are up.
 */
export function startLocalRelay(): ChannelClient {
    const serverChannel = new LoopbackChannelServer();
    const communicator = new CommunicatorServer(serverChannel);
    const multiRoom = new MultiRoom(communicator);
    const world = new World();
    world.resources.set(MultiRoomResource, multiRoom);
    world.resources.set(RoomSeedResource, mintRoomSeed);
    world.resources.set(RoomRulesResource, DEFAULT_ROOM_RULES);
    const ready = (async () => {
        await world.addPlugin(NovaPlugin);
        await world.addPlugin(ServerPlugin);
    })();
    console.log('Playing offline: the page runs its own relay (docs/byo_data.md).');
    return new LoopbackChannelClient(serverChannel, ready);
}
