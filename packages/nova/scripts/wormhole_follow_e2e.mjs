// End-to-end check of the wormhole exit window (room rule `wormholes`,
// travel/gate_transit_plugin.ts): starts a real NovaJS server on its own
// port, joins TWO node clients to one room over the actual sockets, parks
// each one's ship on the room's wormhole, and has A go through it and B
// follow a moment later, both by `land` control inputs that cross the
// wire. Each world sees both transits (GateTransitEvent), so the check is:
//  - both worlds agree on every transit and on the wormhole's held window
//    (and their entity hashes match at a parked checkpoint, with no
//    desync);
//  - under 'novajs' (the default) B comes out where A did: the same draw,
//    so the same random-wormhole exit (GateDestinationResolver), unless
//    B entered 7 s or more after A (a gapTicks of 480 shows the lapse);
//  - under 'original' B's draw is its own.
//
//   node scripts/wormhole_follow_e2e.mjs [novajs|original] [port] [gapTicks]
//     (run from packages/nova after a build; needs Nova_Data)
//     The rule is passed to the server as NOVA_ROOM_WORMHOLES. gapTicks
//     (default 120, 2 s) is how long B waits after A's transit.
//
// Exit status 0 when the run matches the rule and the peers agree.
import { spawn } from 'child_process';
import path from 'path';
import { fileURLToPath } from 'url';
import { filter, firstValueFrom } from 'rxjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const packageRoot = path.resolve(here, '..');
process.chdir(packageRoot);

const RULE = process.argv[2] ?? 'novajs';
const PORT = Number(process.argv[3] ?? 18343);
const GAP_TICKS = Number(process.argv[4] ?? 120);
// Sol and its link-less wormhole (stock: every wormhole is link-less, so
// an exit is a random other wormhole, resolved from the entry's draw).
const SYSTEM = 'nova:130';
const WORMHOLE = 'nova:465';
const SHIP = 'nova:128';

const { SocketChannelClient } = await import('../dist/src/communication/socket_channel_client.js');
const { CommunicatorClient } = await import('../dist/src/communication/communicator_client.js');
const { MultiRoom } = await import('../dist/src/communication/multi_room_communicator.js');
const { SimulationBridgeHost } = await import('../dist/src/communication/simulation_bridge_host.js');
const { makeSystem } = await import('../dist/src/nova_plugin/make_system.js');
const { SimulationGameData } = await import('../dist/src/client/gamedata/simulation_game_data.js');
const { makeShip } = await import('../dist/src/nova_plugin/ship/index.js');
const { ControlledByComponent } = await import('../dist/src/nova_plugin/player/index.js');
const { connectUrlWithVersion } = await import('../dist/src/common/version_handshake.js');
const { BUILD_VERSION } = await import('../dist/src/common/generated_build_version.js');
const { liveWireFingerprint } = await import('../dist/src/communication/wire_schemas.js');
const {
    GateArrivalComponent, GateDestinationResolver, GateTransitEvent,
    WormholeWindowComponent, WORMHOLE_WINDOW_MS,
} = await import('../dist/src/nova_plugin/travel/index.js');
const { roomRulesOf } = await import('../dist/src/nova_plugin/core/index.js');
const { CommunicatorResource, MultiplayerData } = await import('nova_ecs/plugins/multiplayer_plugin');
const { SerializerResource } = await import('nova_ecs/plugins/serializer_plugin');
const { MovementStateComponent } = await import('nova_ecs/plugins/movement_plugin');
const { Position } = await import('nova_ecs/datatypes/position');
const { Vector } = await import('nova_ecs/datatypes/vector');
const { Angle } = await import('nova_ecs/datatypes/angle');
const { TimeResource } = await import('nova_ecs/plugins/time_plugin');

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const log = (...args) => console.error(`[wormhole e2e ${((performance.now()) / 1000).toFixed(1)}s]`, ...args);

log(`starting server on port ${PORT} (NOVA_ROOM_WORMHOLES=${RULE})`);
const server = spawn(process.execPath, ['dist/server.js'], {
    env: { ...process.env, PORT: String(PORT), NOVA_ROOM_WORMHOLES: RULE },
    stdio: ['ignore', 'pipe', 'pipe'],
});
let serverLog = '';
server.stdout.on('data', chunk => { serverLog += chunk; });
server.stderr.on('data', chunk => { serverLog += chunk; });
const stop = code => {
    server.kill('SIGTERM');
    process.exit(code);
};
process.on('SIGINT', () => stop(130));
for (let i = 0; i < 600; i++) {
    try {
        const response = await fetch(`http://localhost:${PORT}/version`);
        if (response.ok) {
            break;
        }
    } catch {
        // Not listening yet.
    }
    await sleep(500);
    if (i === 599) {
        log('server never came up:\n' + serverLog.slice(-2000));
        stop(1);
    }
}
log('server up; ' + (serverLog.match(/room rules: .*/)?.[0] ?? 'no room rules line'));

async function makeClient(name, index) {
    const channel = new SocketChannelClient({
        webSocketFactory: () => new WebSocket(
            connectUrlWithVersion(`ws://localhost:${PORT}`, BUILD_VERSION)),
        warn: message => log(`${name} socket:`, message),
    });
    const communicator = new CommunicatorClient(channel);
    const rooms = new MultiRoom(communicator);
    const room = rooms.join(SYSTEM);
    await firstValueFrom(room.peers.current.pipe(
        filter(peers => [...room.servers.value].some(server => peers.has(server)))));
    const gameData = new SimulationGameData(`http://localhost:${PORT}`);
    const world = await makeSystem(SYSTEM, gameData, 'node');
    world.resources.set(CommunicatorResource, room);
    const host = new SimulationBridgeHost(world, gameData);
    const joined = await host.joinRoom();
    log(`${name} joined=${joined} uuid=${room.uuid} tick=${host.status().tick}`);
    if (!joined) {
        log('join failed; server log:\n' + serverLog.slice(-2000));
        stop(1);
    }
    // Every transit this world runs, by ship (a resimulation repeats one;
    // the last word stands).
    const transits = new Map();
    world.events.get(GateTransitEvent).subscribe(({ data }) => {
        const arrival = data.entity.components.get(GateArrivalComponent);
        transits.set(data.uuid, {
            time: world.resources.get(TimeResource).time,
            from: data.fromSpob,
            destinationSpob: data.destinationSpob,
            randomDraw: arrival?.randomDraw,
        });
    });
    // The ship sits still on the wormhole, a little apart from the other.
    const wormhole = await gameData.data.Planet.get(WORMHOLE);
    const ship = makeShip(await gameData.data.Ship.get(SHIP));
    const movement = ship.components.get(MovementStateComponent);
    ship.components.set(MovementStateComponent, {
        ...movement,
        position: new Position(wormhole.position[0] + 10 * index,
            wormhole.position[1]),
        rotation: new Angle(0),
        velocity: new Vector(0, 0),
    });
    ship.components.set(ControlledByComponent, { peerId: room.uuid });
    ship.components.set(MultiplayerData, { owner: room.uuid });
    const uuid = `${name}-ship`;
    await host.addEntity(uuid, world.resources.get(SerializerResource).encode(ship));
    return { name, host, room, world, gameData, transits, uuid };
}

function pumpAll(clients, steps = 1) {
    for (const client of clients) {
        client.host.step(steps);
        client.host.snapshot();
    }
}

async function runTicks(clients, ticks) {
    const until = Math.max(...clients.map(c => c.host.status().tick)) + ticks;
    while (clients.some(c => c.host.status().tick < until)) {
        for (const client of clients) {
            if (client.host.status().tick < until) {
                client.host.step(1);
                client.host.snapshot();
            }
        }
        await sleep(16);
    }
}

/** Presses `land` on `client` until its own world carries its ship
 * through the wormhole (select, clearance, enter: a press each). */
async function enterWormhole(clients, client) {
    for (let press = 0; press < 12; press++) {
        client.host.controlEvents([{ action: 'land', state: 'start' }]);
        await runTicks(clients, 10);
        client.host.controlEvents([{ action: 'land', state: false }]);
        await runTicks(clients, 20);
        if (client.transits.has(client.uuid)) {
            log(`${client.name} went through after ${press + 1} presses at tick ${client.host.status().tick}`);
            return;
        }
    }
    log(`${client.name} never went through; server log tail:\n` + serverLog.slice(-2000));
    stop(1);
}

const a = await makeClient('A', 0);
const b = await makeClient('B', 1);
const clients = [a, b];
await runTicks(clients, 60);

await enterWormhole(clients, a);
await runTicks(clients, GAP_TICKS);
await enterWormhole(clients, b);

// Park both on one tick with the records settled, then compare.
const parkAt = Math.ceil((Math.max(a.host.status().tick, b.host.status().tick) + 120) / 60) * 60;
for (let i = 0; i < 400 && clients.some(c => c.host.status().tick < parkAt); i++) {
    for (const client of clients) {
        const tick = client.host.status().tick;
        if (tick < parkAt) {
            client.host.step(Math.min(10, parkAt - tick));
        }
    }
    await sleep(16);
}
await sleep(500);
pumpAll(clients, 0);

const hashesA = new Map(a.host.entityHashes().entities);
const hashesB = new Map(b.host.entityHashes().entities);
const differences = [];
for (const uuid of new Set([...hashesA.keys(), ...hashesB.keys()])) {
    if (hashesA.get(uuid) !== hashesB.get(uuid)) {
        differences.push(`${uuid}: A ${hashesA.get(uuid) ?? 'absent'} B ${hashesB.get(uuid) ?? 'absent'}`);
    }
}
const windows = clients.map(client => client.world.entities
    .get(`planet ${WORMHOLE}`)?.components.get(WormholeWindowComponent) ?? null);
const seen = clients.map(client => ({
    A: client.transits.get(a.uuid), B: client.transits.get(b.uuid),
}));
const resolver = new GateDestinationResolver(a.gameData);
const exits = {
    A: await resolver.randomWormholeExit(WORMHOLE, seen[0].A.randomDraw, new Set()),
    B: await resolver.randomWormholeExit(WORMHOLE, seen[0].B.randomDraw, new Set()),
};
const peersAgree = JSON.stringify(seen[0]) === JSON.stringify(seen[1])
    && JSON.stringify(windows[0]) === JSON.stringify(windows[1]);
const followed = seen[0].B.randomDraw === seen[0].A.randomDraw
    && exits.A === exits.B;
// B follows A only under 'novajs' and inside A's window (a gapTicks past
// 7 s shows the lapse: a fresh draw).
const entryGapMs = seen[0].B.time - seen[0].A.time;
const expectFollow = RULE !== 'original' && entryGapMs < WORMHOLE_WINDOW_MS;
const desyncs = clients.map(c => c.host.status().desyncCount);
const ok = peersAgree && followed === expectFollow && differences.length === 0
    && desyncs.every(n => n === 0)
    && roomRulesOf(a.world.entities).wormholes === RULE
    && (RULE !== 'original' ? windows[0] !== null : windows[0] === null);
console.log(JSON.stringify({
    ok, rule: RULE, roomRules: roomRulesOf(a.world.entities),
    windowMs: WORMHOLE_WINDOW_MS, gapTicks: GAP_TICKS, entryGapMs,
    transitsSeenByA: seen[0], transitsSeenByB: seen[1],
    resolvedExits: exits, followed, peersAgree, windows,
    desyncs, tick: a.host.entityHashes().tick,
    entities: hashesA.size, differences: differences.slice(0, 10),
    schema: liveWireFingerprint(),
}, null, 2));
log(ok ? (expectFollow ? 'FOLLOWED' : 'INDEPENDENT') + ', DETERMINISTIC' : 'FAILED');
stop(ok ? 0 : 1);
