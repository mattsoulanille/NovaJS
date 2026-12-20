import { fork } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { filter, firstValueFrom, Subject } from 'rxjs';
import { CommunicatorResource, MultiplayerData } from 'nova_ecs/plugins/multiplayer_plugin';
import { SerializerResource } from 'nova_ecs/plugins/serializer_plugin';
import { delayProxy } from './delay_proxy.mjs';

/**
 * Node peers for the netcode scripts: the shipped socket client, bridge
 * host and pacing over a real socket to YOUR OWN server, each through its
 * own delay proxy (./delay_proxy.mjs).
 */
const here = path.dirname(fileURLToPath(import.meta.url));

/** The modules of a build (`dist`, default this checkout's). */
export async function loadBuild(dist = path.join(here, '../../dist')) {
    const load = file => import(path.join(path.resolve(dist), 'src', file));
    return {
        ...await load('communication/socket_channel_client.js'),
        ...await load('communication/communicator_client.js'),
        ...await load('communication/multi_room_communicator.js'),
        ...await load('communication/simulation_bridge_host.js'),
        ...await load('client/frame_pump.js'),
        ...await load('nova_plugin/make_system.js'),
        ...await load('client/gamedata/simulation_game_data.js'),
        ...await load('nova_plugin/ship/index.js'),
        ...await load('nova_plugin/player/index.js'),
        ...await load('common/version_handshake.js'),
        ...await load('common/generated_build_version.js'),
    };
}

/**
 * Direct connections between the players of one process (#420,
 * communication/direct_inputs.ts): what a player's host sends goes to the
 * other players in its system after `delayMs` and up to `jitterMs` more (so
 * copies overtake each other), is lost with probability `loss`, and comes
 * twice with probability `duplicate`. `down` cuts them all.
 */
export class DirectHub {
    down = false;
    delivered = 0;
    links = new Set();
    constructor({ delayMs = 1, jitterMs = 0, loss = 0, duplicate = 0 } = {}) {
        Object.assign(this, { delayMs, jitterMs, loss, duplicate });
    }

    /** The link of `peer`'s host in the system it is entering. */
    link(peer, system) {
        const link = { peer, system, received: new Subject() };
        this.links.add(link);
        return {
            received: link.received,
            close: () => this.links.delete(link),
            send: bytes => {
                // (The player at this end of the connection, as it is now.)
                const source = peer.room?.uuid;
                for (const other of this.links) {
                    if (this.down || other === link || other.system !== system
                        || source === undefined || Math.random() < this.loss) {
                        continue;
                    }
                    const copies = Math.random() < this.duplicate ? 2 : 1;
                    for (let i = 0; i < copies; i++) {
                        setTimeout(() => {
                            if (this.links.has(other) && !this.down) {
                                this.delivered++;
                                other.received.next({ source, bytes: bytes.slice() });
                            }
                        }, this.delayMs + Math.random() * this.jitterMs);
                    }
                }
            },
        };
    }
}

/** One player: a socket, and the system it is in. */
export class NodePeer {
    timeDebt = 0;
    pacing = undefined;
    keys = 0;
    down = undefined;
    nextKeyAt = Infinity;
    /** Every worker step call's cost since the last takeStepTimes(). */
    stepTimes = [];

    static async connect(build, { name, port, rttMs = 0, jitterMs = 0,
        spikes = [], seed = 1, direct }) {
        const peer = new NodePeer();
        // (`direct`: a DirectHub shared with the other players.)
        Object.assign(peer, { build, name, port, rttMs, direct });
        peer.proxy = await delayProxy(
            { target: port, rttMs, jitterMs, spikes, seed });
        peer.channel = new build.SocketChannelClient({
            webSocketFactory: () => new WebSocket(build.connectUrlWithVersion(
                `ws://localhost:${peer.proxy.port}`, build.BUILD_VERSION)),
            warn: message => console.error(`${name} socket:`, message),
        });
        peer.rooms = new build.MultiRoom(new build.CommunicatorClient(peer.channel));
        // (The game data does not go through the proxy.)
        peer.gameData = new build.SimulationGameData(`http://localhost:${port}`);
        return peer;
    }

    /** Enters a system as the client does: a new world, joined to the
     * room, the ship inserted, and stepped to the room's clock. */
    async enter(system, ship) {
        const { build } = this;
        const room = this.room = this.rooms.join(system);
        this.system = system;
        await firstValueFrom(room.peers.current.pipe(filter(
            peers => [...room.servers.value].some(server => peers.has(server)))));
        const world = await build.makeSystem(system, this.gameData, 'node');
        world.resources.set(CommunicatorResource, room);
        this.directLink?.close();
        this.directLink = this.direct?.link(this, system);
        const host = new build.SimulationBridgeHost(world, this.gameData, {
            ...(this.host ? { initialLeadMs: this.host.leadMs?.() } : {}),
            ...(this.directLink ? { directLink: this.directLink } : {}),
        });
        if (!await host.joinRoom(20_000)) {
            throw new Error(`${this.name} could not join ${system}`);
        }
        this.world = world;
        this.host = host;
        this.pacing = undefined;
        this.timeDebt = 0;
        this.shipUuid = `${this.name}-ship`;
        if (ship) {
            await this.insertShip(ship);
        }
        await host.catchUpToRoomClock?.();
        this.lastPumpMs = performance.now();
    }

    async insertShip(ship) {
        const { build, room, world } = this;
        const entity = build.makeShip(await this.gameData.data.Ship.get(ship));
        entity.components.set(build.ControlledByComponent, { peerId: room.uuid });
        entity.components.set(MultiplayerData, { owner: room.uuid });
        await this.host.addEntity(this.shipUuid,
            world.resources.get(SerializerResource).encode(entity));
    }

    leave() {
        this.rooms.leave(this.system);
        this.directLink?.close();
        this.directLink = undefined;
        this.host = undefined;
    }

    /** One display frame's worth of simulation. */
    pump(now) {
        if (!this.host) {
            return;
        }
        const next = this.build.advanceSimulationDebt({
            timeDebt: this.timeDebt, elapsedMs: now - this.lastPumpMs,
            paused: false, pendingSteps: 0, pacing: this.pacing,
        });
        this.lastPumpMs = now;
        this.timeDebt = next.timeDebt;
        if (next.steps > 0) {
            const started = performance.now();
            const { frame } = this.host.stepAndSnapshot(next.steps);
            this.stepTimes.push(performance.now() - started);
            this.pacing = frame.pacing ?? this.pacing;
        }
    }

    takeStepTimes() {
        const times = this.stepTimes;
        this.stepTimes = [];
        return times;
    }

    key(action, state) {
        this.host?.controlEvents([{ action, state }]);
    }

    /** The turn keys, as turn_lag_browser.mjs taps them. */
    tapKeys(now) {
        if (now < this.nextKeyAt) return;
        const turn = this.keys >> 1;
        if (this.down) {
            this.key(this.down, false);
            this.down = undefined;
            this.nextKeyAt = now + 450 + (turn * 53) % 200;
        } else {
            this.down = turn % 2 ? 'turnRight' : 'turnLeft';
            this.key(this.down, 'start');
            this.nextKeyAt = now + 200 + (turn * 37) % 300;
        }
        this.keys++;
    }
}

/** Runs `frame(now, n)` at 60 Hz for `seconds`. */
export async function runFrames(seconds, frame) {
    const start = performance.now();
    for (let n = 0; performance.now() - start < seconds * 1000; n++) {
        await frame(performance.now(), n);
        await new Promise(resolve => setTimeout(resolve,
            Math.max(0, start + (n + 1) * 1000 / 60 - performance.now())));
    }
}

export function quantile(values, q) {
    const sorted = [...values].sort((a, b) => a - b);
    return sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))];
}

/**
 * A NodePeer flying in a process of its own (./flying_peer.mjs). Options as
 * NodePeer.connect's, and `system`, `ship`, `npcs` (spawned as it enters),
 * `dist`, `offsetMs` (to its first key) and `leadMs` (an experiment: a fixed
 * send-ahead lead).
 *
 * @returns {Promise<{ vote(fast: boolean): void, report(): Promise<object>,
 *   stop(): void }>} `report`: what it did since the last one.
 */
export async function flyPeer(options) {
    const child = fork(path.join(here, 'flying_peer.mjs'),
        [JSON.stringify(options)], { stdio: ['ignore', 'ignore', 'inherit', 'ipc'] });
    const next = key => new Promise((resolve, reject) => {
        const listen = message => {
            if (message[key] !== undefined) {
                child.off('message', listen);
                resolve(message[key]);
            }
        };
        child.on('message', listen);
        child.once('exit', code => reject(new Error(
            `${options.name} exited with code ${code}`)));
    });
    await next('flying');
    return {
        vote: fast => child.send({ vote: fast }),
        report: () => {
            const reported = next('report');
            child.send({ report: true });
            return reported;
        },
        stop: () => {
            child.removeAllListeners('exit');
            child.kill();
        },
    };
}
