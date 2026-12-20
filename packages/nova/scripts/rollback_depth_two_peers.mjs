// What the send-ahead lead (communication/send_lead.ts, #362) costs in
// company: two peers in one room, one near the server and one far from it,
// both tapping their turn keys, and how often and how deep each has to roll
// back. A peer's own records come back retimed when its lead is too short
// for its connection; the other's always land near the relay's clock, so a
// peer rolls back further for them the further ahead it runs.
//
// Two node clients (the shipped socket client, bridge host and pacing) over
// the real sockets to YOUR OWN server, each through its own delay proxy
// (scripts/lib/delay_proxy.mjs). Nothing else should load the machine.
//
//   PORT=<server port> node scripts/rollback_depth_two_peers.mjs
//     [NEAR=20] [FAR=120 (round trips, ms)] [JITTER=0 (up to, each way)]
//     [SPEED=1] [SECONDS=40] [SETTLE=15] [SYSTEM=nova:130] [SHIP=nova:165]
//     [DIST=<a built dist, to measure another build; its own server>]
//   (from packages/nova, with `PORT=<port> node dist/server.js` running)
//
// Prints one line per peer. Exit code 1 if either desynced.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { filter, firstValueFrom } from 'rxjs';
import { CommunicatorResource, MultiplayerData } from 'nova_ecs/plugins/multiplayer_plugin';
import { SerializerResource } from 'nova_ecs/plugins/serializer_plugin';
import { delayProxy } from './lib/delay_proxy.mjs';

const PORT = Number(process.env.PORT ?? '8473');
const RTTS = { near: Number(process.env.NEAR ?? '20'), far: Number(process.env.FAR ?? '120') };
const JITTER = Number(process.env.JITTER ?? '0');
const SPEED = Number(process.env.SPEED ?? '1');
const SECONDS = Number(process.env.SECONDS ?? '40');
const SETTLE = Number(process.env.SETTLE ?? '15');
const SYSTEM = process.env.SYSTEM ?? 'nova:130';
const SHIP = process.env.SHIP ?? 'nova:165';
const here = path.dirname(fileURLToPath(import.meta.url));
const DIST = path.resolve(process.env.DIST ?? path.join(here, '../dist'));
const sleep = ms => new Promise(r => setTimeout(r, ms));
const load = file => import(path.join(DIST, 'src', file));

const { SocketChannelClient } = await load('communication/socket_channel_client.js');
const { CommunicatorClient } = await load('communication/communicator_client.js');
const { MultiRoom } = await load('communication/multi_room_communicator.js');
const { SimulationBridgeHost } = await load('communication/simulation_bridge_host.js');
const { advanceSimulationDebt } = await load('client/frame_pump.js');
const { makeSystem } = await load('nova_plugin/make_system.js');
const { SimulationGameData } = await load('client/gamedata/simulation_game_data.js');
const { makeShip } = await load('nova_plugin/ship/index.js');
const { ControlledByComponent } = await load('nova_plugin/player/index.js');
const { connectUrlWithVersion } = await load('common/version_handshake.js');
const { BUILD_VERSION } = await load('common/generated_build_version.js');

async function makeClient(name) {
    const proxy = await delayProxy({ target: PORT, rttMs: RTTS[name], jitterMs: JITTER });
    const channel = new SocketChannelClient({
        webSocketFactory: () => new WebSocket(
            connectUrlWithVersion(`ws://localhost:${proxy.port}`, BUILD_VERSION)),
        warn: message => console.error(`${name} socket:`, message),
    });
    const room = new MultiRoom(new CommunicatorClient(channel)).join(SYSTEM);
    await firstValueFrom(room.peers.current.pipe(
        filter(peers => [...room.servers.value].some(server => peers.has(server)))));
    // (The game data does not go through the proxy.)
    const gameData = new SimulationGameData(`http://localhost:${PORT}`);
    const world = await makeSystem(SYSTEM, gameData, 'node');
    world.resources.set(CommunicatorResource, room);
    const host = new SimulationBridgeHost(world, gameData);
    if (!await host.joinRoom()) {
        throw new Error(`${name} could not join`);
    }
    const ship = makeShip(await gameData.data.Ship.get(SHIP));
    ship.components.set(ControlledByComponent, { peerId: room.uuid });
    ship.components.set(MultiplayerData, { owner: room.uuid });
    await host.addEntity(`${name}-ship`, world.resources.get(SerializerResource).encode(ship));
    await host.catchUpToRoomClock();
    return { name, host, timeDebt: 0, lastPumpMs: performance.now(), pacing: undefined,
        keys: 0, down: undefined, nextKeyAt: Infinity };
}

function pump(client, now) {
    const next = advanceSimulationDebt({
        timeDebt: client.timeDebt, elapsedMs: now - client.lastPumpMs,
        paused: false, pendingSteps: 0, pacing: client.pacing,
    });
    client.lastPumpMs = now;
    client.timeDebt = next.timeDebt;
    if (next.steps > 0) {
        client.pacing = client.host.stepAndSnapshot(next.steps).frame.pacing ?? client.pacing;
    }
}

/** The turn keys, as turn_lag_browser.mjs taps them. */
function tapKeys(client, now) {
    if (now < client.nextKeyAt) return;
    const turn = client.keys >> 1;
    if (client.down) {
        client.host.controlEvents([{ action: client.down, state: false }]);
        client.down = undefined;
        client.nextKeyAt = now + 450 + (turn * 53) % 200;
    } else {
        client.down = turn % 2 ? 'turnRight' : 'turnLeft';
        client.host.controlEvents([{ action: client.down, state: 'start' }]);
        client.nextKeyAt = now + 200 + (turn * 37) % 300;
    }
    client.keys++;
}

const clients = [await makeClient('near'), await makeClient('far')];
async function runFor(seconds) {
    const start = performance.now();
    let frame = 0;
    while (performance.now() - start < seconds * 1000) {
        const now = performance.now();
        for (const client of clients) {
            tapKeys(client, now);
            pump(client, now);
        }
        frame++;
        await sleep(Math.max(0, start + frame * 1000 / 60 - performance.now()));
    }
}
if (SPEED === 2) {
    for (const { host } of clients) host.setSpeedVote(true, true);
}
// (Offset, so that the two do not press their keys in step.)
clients.forEach((client, i) => { client.nextKeyAt = performance.now() + i * 310; });
await runFor(SETTLE);
for (const client of clients) {
    client.host.perfCounters();
    client.keys = 0;
}
await runFor(SECONDS);
let desyncs = 0;
for (const { name, host, keys } of clients) {
    const c = host.perfCounters();
    const { desyncCount, leadMs } = host.status();
    desyncs += desyncCount;
    console.log(JSON.stringify({ peer: name, rttMs: RTTS[name], jitterMs: JITTER, speed: SPEED,
        leadMs: leadMs === undefined ? null : Math.round(leadMs), keys,
        retimed: c.events.retimed ?? 0, rollbacks: c.rollbacks,
        meanDepth: c.rollbacks ? Number((c.rollbackDepthSum / c.rollbacks).toFixed(1)) : 0,
        maxDepth: c.rollbackMaxDepth, resteppedTicks: c.rollbackDepthSum,
        stepMsPerS: Number((c.stepMs / c.windowMs * 1000).toFixed(1)),
        stepCallMaxMs: Number(c.stepCallMaxMs.toFixed(1)), desyncs: desyncCount }));
}
process.exit(desyncs ? 1 : 0);
