// What another player's connection costs (communication/send_lead.ts and the
// relay's settle window, #362): two peers in one room, one near the server
// and one far from it, both tapping their turn keys, and how often and how
// deep each has to roll back. A peer's own records come back retimed only
// when they miss the window; the other's always land near the relay's clock
// or behind it, so a peer rolls back further for them the further ahead it
// runs and the later they come.
//
// Two node clients (scripts/lib/node_peer.mjs), a process each, over the real
// sockets to YOUR OWN server, each through its own delay proxy. Nothing else
// should load the machine.
//
//   PORT=<server port> node scripts/rollback_depth_two_peers.mjs
//     [NEAR=20] [FAR=120 (round trips, ms)] [JITTER=0 (up to, each way)]
//     [SPIKES=<far's stalls: 150:3,400:10 is to 150 ms about every 3 s and
//       to 400 ms about every 10 s>] [SPEED=1] [SECONDS=40] [SETTLE=15]
//     [NPCS=0 (extra ships across the system)] [NPC_SHIP=nova:143]
//     [SYSTEM=nova:130] [SHIP=nova:165]
//     [LEADS=<near's and far's send-ahead lead, pinned: 67,120>]
//     [DIST=<a built dist, to measure another build; its own server>]
//   (from packages/nova, with `PORT=<port> node dist/server.js` running)
//
// Prints one line per peer. Exit code 1 if either desynced.
import path from 'node:path';
import { parseSpikes } from './lib/delay_proxy.mjs';
import { flyPeer } from './lib/node_peer.mjs';

const { env } = process;
const RTTS = { near: Number(env.NEAR ?? '20'), far: Number(env.FAR ?? '120') };
const SPEED = Number(env.SPEED ?? '1');
const leads = (env.LEADS ?? '').split(',').filter(Boolean).map(Number);
const sleep = seconds => new Promise(r => setTimeout(r, seconds * 1000));

const peers = [];
for (const [i, name] of ['near', 'far'].entries()) {
    peers.push(await flyPeer({
        name, port: Number(env.PORT ?? '8473'), rttMs: RTTS[name],
        jitterMs: Number(env.JITTER ?? '0'),
        spikes: name === 'far' ? parseSpikes(env.SPIKES) : [],
        system: env.SYSTEM ?? 'nova:130', ship: env.SHIP ?? 'nova:165',
        npcs: name === 'near' ? Number(env.NPCS ?? '0') : 0, npcShip: env.NPC_SHIP,
        dist: env.DIST && path.resolve(env.DIST), leadMs: leads[i],
        // (Offset, so that the two do not press their keys in step.)
        offsetMs: i * 310,
    }));
}
if (SPEED === 2) {
    for (const peer of peers) peer.vote(true);
}
await sleep(Number(env.SETTLE ?? '15'));
await Promise.all(peers.map(peer => peer.report()));
await sleep(Number(env.SECONDS ?? '40'));
let desyncs = 0;
for (const report of await Promise.all(peers.map(peer => peer.report()))) {
    desyncs += report.desyncs;
    console.log(JSON.stringify(report));
}
for (const peer of peers) peer.stop();
process.exit(desyncs ? 1 : 0);
