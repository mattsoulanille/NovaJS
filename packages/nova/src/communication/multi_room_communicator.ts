import { isLeft } from "fp-ts/lib/Either.js";
import * as t from 'io-ts';
import { set } from "nova_ecs/datatypes/set";
import { Communicator, MessageWithSource, Peers } from "nova_ecs/plugins/multiplayer_plugin";
import { DefaultMap } from "nova_ecs/utils";
import { BehaviorSubject, EMPTY, Observable, of, Subject } from "rxjs";
import { filter, map, mergeMap, takeUntil, tap } from "rxjs/operators";

/**
 * The room envelope inside a communicator message: a room's membership
 * traffic (join/leave, the peer set) or a message to the room.
 * `roomMessageType` threads the room payload's codec through (see
 * socket_message.ts); the rooms themselves decode with the untyped
 * `RoomMessage` and hand the payload to the room's subscribers.
 */
export function roomMessageType<A, O>(payload: t.Type<A, O, unknown>) {
    return t.intersection([
        t.type({
            room: t.string,
        }),
        t.partial({
            message: payload,
            peers: set(t.string),
            inRoom: t.boolean,
            getPeers: t.literal(true),
        })
    ]);
}

export const RoomMessage = roomMessageType(t.unknown);
type RoomMessage = t.TypeOf<typeof RoomMessage>;

/** The communicators that announce identity changes: a reconnect changes
 * `uuid` (#354; communicator_client.ts `identity`, passed through by the
 * rooms below). */
export interface IdentityAnnouncer {
    readonly identity?: Observable<string | undefined>;
}

/** The communicator's identity stream, when it announces one. */
export function identityOf(communicator: Communicator):
    Observable<string | undefined> | undefined {
    return (communicator as Communicator & IdentityAnnouncer).identity;
}

class RoomCommunicator implements Communicator {
    constructor(private communicator: Communicator,
        public messages: Observable<MessageWithSource<unknown>>,
        public sendMessage: (message: unknown, destination?: string) => void,
        public peers: Peers,
        public servers: BehaviorSubject<Set<string>>,
        public connected: BehaviorSubject<boolean>) { }
    get uuid() {
        return this.communicator.uuid;
    }
    /** The underlying communicator's identity stream, when it has one
     * (communicator_client.ts): a reconnect changes `uuid` (#354). */
    get identity() {
        return identityOf(this.communicator);
    }
}

export class MultiRoom {
    private roomMap: DefaultMap<string, [Communicator, () => void]>;
    /**
     * SERVER side: the name of every room a peer enters (each `inRoom`),
     * after its peer set has been updated. The relay opens a room nobody
     * declared in advance from this (nova_plugin/server_plugin.ts): a
     * bring-your-own-data player's systems the server's own data may not
     * have, docs/byo_data.md.
     */
    readonly roomEntered = new Subject<string>();
    /** SERVER side: a peer's socket closed, after it has been taken out of
     * every room it was in. (Leaving a room does not fire this.) */
    readonly peerDisconnected = new Subject<string>();
    private roomPeers = new DefaultMap<string, Peers>(() =>
        new Peers(new BehaviorSubject(new Set())));

    constructor(private communicator: Communicator) {
        const messages = communicator.messages.pipe(
            map(({ message, source }) => ({
                maybeMessage: RoomMessage.decode(message),
                source,
            })),
            tap(({ maybeMessage }) => {
                if (isLeft(maybeMessage)) {
                    console.warn(`Got invalid message ${JSON.stringify(maybeMessage, undefined, 2)}`);
                }
            }),
            mergeMap(({ maybeMessage, source }) => {
                if (isLeft(maybeMessage)) {
                    return EMPTY;
                } else {
                    return of({
                        message: maybeMessage.right,
                        source
                    })
                }
            }));


        if (communicator.uuid && communicator.servers.value.has(communicator.uuid)) {
            // We are a server. Keep track of all peers for each room.
            messages.pipe(
                filter(({ message }) => 'inRoom' in message)
            ).subscribe(({ message, source }) => {
                const peers = this.roomPeers.get(message.room);
                const currentPeers = new Set([...peers.current.value]);
                if (message.inRoom) {
                    currentPeers.add(source);
                    peers.current.next(currentPeers);
                } else {
                    currentPeers.delete(source);
                    peers.current.next(currentPeers);
                }

                communicator.sendMessage(RoomMessage.encode({
                    room: message.room,
                    peers: currentPeers,
                }), currentPeers);
                if (message.inRoom) {
                    this.roomEntered.next(message.room);
                }
            });
        }

        communicator.peers.leave.subscribe(peer => {
            for (const [, peers] of this.roomPeers) {
                if (peers.current.value.has(peer)) {
                    const newPeers = new Set([...peers.current.value]);
                    newPeers.delete(peer);
                    peers.current.next(newPeers);
                }
            }
            this.peerDisconnected.next(peer);
        });

        this.roomMap = new DefaultMap(key => {
            // `cleanup` (run by leave()) fires `finish`, which tears down
            // every subscription piped through takeUntil(finish) below.
            const finish = new Subject();
            const cleanup = () => {
                finish.next(true);
            }

            const roomMessages = messages.pipe(
                takeUntil(finish),
                filter(({ message }) => message.room === key)
            );

            const peers = this.roomPeers.get(key);
            roomMessages.pipe(
                takeUntil(finish),
                filter(({ message }) => Boolean(message.peers)),
                filter(({ source }) => communicator.servers.value.has(source))
            ).subscribe(({ message }) => {
                peers.current.next(message.peers!);
            });

            return [new RoomCommunicator(
                communicator,
                roomMessages.pipe(
                    takeUntil(finish),
                    filter(({ message }) => 'message' in message),
                    map(({ message, source }) => ({ message: message.message, source }))
                ),
                (message: unknown, destination?: string | Set<string>) => {
                    let destSet: Set<string>;
                    if (destination instanceof Set) {
                        destSet = destination;
                    } else if (typeof destination === 'string') {
                        destSet = new Set([destination]);
                    } else {
                        destSet = new Set(peers.current.value);
                        // Don't send to self
                        destSet.delete(communicator.uuid ?? '');
                    }
                    this.communicator.sendMessage(RoomMessage.encode({
                        message,
                        room: key,
                    }), destSet);
                },
                peers,
                communicator.servers,
                communicator.connected,
            ), cleanup];
        });

        if (communicator.connected.value) {
            this.joinCurrentRooms();
        }

        communicator.connected.subscribe(connected => {
            if (connected) {
                this.joinCurrentRooms();
            }
        });
    }

    join(room: string) {
        const [communicatorRoom] = this.roomMap.get(room);
        // Notify the server that we are in this room.
        this.communicator.sendMessage(RoomMessage.encode({
            room: room,
            inRoom: true,
        }), [...this.communicator.servers.value][0]);
        return communicatorRoom;
    }

    leave(room: string) {
        // Notify the server that we are not in this room.
        this.communicator.sendMessage(RoomMessage.encode({
            room: room,
            inRoom: false,
        }), [...this.communicator.servers.value][0]);
        const [, cleanup] = this.roomMap.get(room);
        this.roomPeers.delete(room);
        this.roomMap.delete(room)
        if (cleanup) {
            cleanup()
        }
    }

    private joinCurrentRooms() {
        for (const [room] of this.roomMap) {
            this.join(room);
        }
    }
}
