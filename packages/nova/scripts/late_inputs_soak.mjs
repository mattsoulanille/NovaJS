// A long look for what the settle window (communication/rollback_relay.ts
// SETTLE_WINDOW_MS, #362) could break: players on connections with different
// delays that stall now and then, flying, firing, landing, jumping between
// two systems, joining and leaving mid-flight, rebuilding their world, at 1x
// and 2x. Node clients (scripts/lib/node_peer.mjs) over the real sockets to
// YOUR OWN server.
//
//   PORT=<server port> node scripts/late_inputs_soak.mjs
//     [MINUTES=4] [RTTS=20,50,120] [SPIKES=150:3,400:10,1000:30]
//     [SYSTEMS=nova:130,nova:129] [SHIP=nova:165] [NPCS=6] [SPEED=1]
//     [SEED=1] [SERVER_LOG=<the server's log, searched for desyncs>]
//     [DIRECT=<delay:jitter:loss:duplicate, e.g. 2:60:0.2:0.2: the players
//       also send their inputs straight to each other (#420) over such a
//       link, which dies half way through and comes back for the last
//       quarter>]
//     [DIST=<a built dist, to measure another build; its own server>]
//   (from packages/nova, with `PORT=<port> node dist/server.js` running)
//
// At the end everyone meets in the first system with one more player who
// joins only then (and so has its whole world from the server's archive and
// log), and every digest must be the same. Prints one line per player; exit
// code 1 on a desync, a digest that differs, or a server log with one.
import fs from 'node:fs';
import { parseSpikes } from './lib/delay_proxy.mjs';
import { DirectHub, loadBuild, NodePeer, runFrames } from './lib/node_peer.mjs';

const { env } = process;
const PORT = Number(env.PORT ?? '8473');
const MINUTES = Number(env.MINUTES ?? '4');
const RTTS = (env.RTTS ?? '20,50,120').split(',').map(Number);
const SPIKES = parseSpikes(env.SPIKES ?? '150:3,400:10,1000:30');
const SYSTEMS = (env.SYSTEMS ?? 'nova:130,nova:129').split(',');
const SHIP = env.SHIP ?? 'nova:165';
const NPCS = Number(env.NPCS ?? '6');
const SPEED = Number(env.SPEED ?? '1');
const log = (...args) => console.error(`[${(performance.now() / 1000).toFixed(1)}s]`, ...args);
let seed = Number(env.SEED ?? '1') * 48271 % 2147483647;
const random = () => (seed = seed * 16807 % 2147483647) / 2147483647;
const build = await loadBuild(env.DIST);
const [delayMs, jitterMs, loss, duplicate] = (env.DIRECT ?? '').split(':').map(Number);
const direct = env.DIRECT
    ? new DirectHub({ delayMs, jitterMs: jitterMs || 0, loss: loss || 0,
        duplicate: duplicate || 0 }) : undefined;

const peers = [];
const totals = new Map();
/** What a host counted, before it goes (each system has a new one). */
function collect(peer) {
    if (!peer.host) return;
    const { rollbackEvents = {}, desyncCount } = peer.host.status();
    const stats = peer.host.rollbackStats();
    const total = totals.get(peer.name)
        ?? { desyncs: 0, rollbacks: 0, maxDepth: 0, events: {} };
    totals.set(peer.name, total);
    total.desyncs += desyncCount;
    total.rollbacks += stats.count;
    total.maxDepth = Math.max(total.maxDepth, stats.maxDepth);
    for (const [event, count] of Object.entries(rollbackEvents)) {
        total.events[event] = (total.events[event] ?? 0) + count;
    }
}

async function enter(peer, system) {
    peer.busy = true;
    await peer.enter(system, SHIP);
    peer.host.setSpeedVote(SPEED === 2, true);
    peer.held = new Set();
    peer.landed = false;
    peer.busy = false;
}

async function connect(name, rttMs, i) {
    const peer = await NodePeer.connect(build,
        { name, port: PORT, rttMs, spikes: SPIKES, seed: i + 1, direct });
    peers.push(peer);
    await enter(peer, SYSTEMS[0]);
    peer.nextEventAt = performance.now() + 6000 + 4000 * i;
    log(`${name} (${rttMs} ms) in ${SYSTEMS[0]}`);
    return peer;
}

const KEYS = ['turnLeft', 'turnRight', 'accelerate', 'firePrimary', 'fireSecondary'];
function fly(peer) {
    if (random() > 0.1) return;
    const action = KEYS[Math.floor(random() * KEYS.length)];
    if (peer.held.delete(action)) {
        peer.key(action, false);
    } else {
        peer.held.add(action);
        peer.key(action, 'start');
    }
    if (random() < 0.05) {
        peer.host.analogControl({ heading: random() * 6, throttle: random() });
    }
}

/** Now and then, something larger than a key. */
function happen(peer, now) {
    if (now < peer.nextEventAt) return;
    peer.nextEventAt = now + 8000 + random() * 8000;
    const what = random();
    if (peer.landed) {
        void peer.insertShip(SHIP).then(() => { peer.landed = false; });
    } else if (what < 0.35) {
        log(`${peer.name} lands`);
        // (As the client's docking does, client/docking.ts.)
        peer.host.removeEntity(peer.shipUuid);
        peer.landed = true;
        peer.nextEventAt = now + 2500;
    } else if (what < 0.75) {
        const to = SYSTEMS[(SYSTEMS.indexOf(peer.system) + 1) % SYSTEMS.length];
        log(`${peer.name} jumps to ${to}`);
        collect(peer);
        peer.busy = true;
        peer.leave();
        void enter(peer, to).catch(error => { log('entry failed', error); process.exit(1); });
    } else {
        log(`${peer.name} rebuilds its world`);
        void peer.host.resync(true);
    }
}

let ending = false;
const frame = now => {
    for (const peer of peers) {
        if (peer.busy || !peer.host) continue;
        if (!ending) {
            happen(peer, now);
            if (peer.busy) continue;
            if (!peer.landed) fly(peer);
        }
        peer.pump(now);
    }
};
/** Frames for as long as `promise` takes. */
async function during(promise) {
    let done = false;
    const settled = promise.finally(() => { done = true; });
    while (!done) await runFrames(0.1, frame);
    return await settled;
}

for (const [i, rtt] of RTTS.slice(0, -1).entries()) {
    await during(connect(`p${i}`, rtt, i));
}
if (NPCS > 0) {
    await peers[0].host.spawnNpcsAcrossSystem(Array(NPCS).fill('nova:143'));
}
await runFrames(MINUTES * 60 / 3, frame);
await during(connect(`p${RTTS.length - 1}`, RTTS.at(-1), RTTS.length - 1));
await runFrames(MINUTES * 60 / 6, frame);
if (direct) {
    log(`the direct links die (${direct.delivered} copies delivered)`);
    direct.down = true;
}
await runFrames(MINUTES * 60 / 4, frame);
if (direct) {
    log('the direct links are back');
    direct.down = false;
}
await runFrames(MINUTES * 60 / 4, frame);

log('everyone to the first system');
ending = true;
while (peers.some(peer => peer.busy)) await runFrames(0.2, frame);
for (const peer of peers) {
    if (peer.system !== SYSTEMS[0]) {
        collect(peer);
        peer.busy = true;
        peer.leave();
        await during(enter(peer, SYSTEMS[0]));
    } else {
        for (const action of peer.held) peer.key(action, false);
    }
}
await during(connect('last', 30, 9));
await runFrames(8, frame);
const parkAt = Math.ceil((Math.max(...peers.map(p => p.host.status().tick)) + 60) / 60) * 60;
for (let i = 0; i < 1000 && peers.some(p => p.host.status().tick < parkAt); i++) {
    for (const { host } of peers) {
        if (host.status().tick < parkAt) host.step(1);
    }
    await new Promise(resolve => setTimeout(resolve, 8));
}
await new Promise(resolve => setTimeout(resolve, 4000));
let ok = true;
const reference = peers.at(-1).host.entityHashes();
for (const peer of peers) {
    peer.host.step(0);
    collect(peer);
    const digest = peer.host.entityHashes();
    const total = totals.get(peer.name);
    const same = digest.hash === reference.hash && digest.tick === reference.tick;
    const moved = total.events.retimed ?? 0;
    ok &&= same && total.desyncs === 0;
    if (!same) {
        const theirs = new Map(reference.entities);
        const mine = new Map(digest.entities);
        log(`${peer.name} differs:`, [...new Set([...theirs.keys(), ...mine.keys()])]
            .filter(uuid => theirs.get(uuid) !== mine.get(uuid)).slice(0, 8));
    }
    console.log(JSON.stringify({ peer: peer.name, rttMs: peer.rttMs, speed: SPEED,
        stalls: peer.proxy.stalls(), same, tick: digest.tick, digest: digest.hash,
        entities: digest.entities.length, moved, ...total }));
}
if (env.SERVER_LOG) {
    const bad = fs.readFileSync(env.SERVER_LOG, 'utf8').split('\n')
        .filter(line => /desync|diverged|quarantined|Refused/i.test(line));
    ok &&= bad.length === 0;
    console.log(JSON.stringify({ serverLogLines: bad.length, first: bad.slice(0, 5) }));
}
if (direct) {
    console.log(JSON.stringify({ directCopiesDelivered: direct.delivered }));
}
console.log(ok ? 'AGREED' : 'DISAGREED');
process.exit(ok ? 0 : 1);
