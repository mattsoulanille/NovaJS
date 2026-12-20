// One player in a process of its own, so that what a rollback costs it
// delays nobody else's clock: the program behind flyPeer() (node_peer.mjs).
// Enters, taps its turn keys, and reports what it did.
import { loadBuild, NodePeer, quantile, runFrames } from './node_peer.mjs';

const options = JSON.parse(process.argv[2]);
const peer = await NodePeer.connect(await loadBuild(options.dist), options);
await peer.enter(options.system, options.ship);
if (options.leadMs !== undefined) {
    // An experiment: run this far ahead, whatever the connection.
    peer.host.roomClock.lead.leadMs = () => options.leadMs;
}
if (options.npcs > 0) {
    await peer.host.spawnNpcsAcrossSystem(
        Array(options.npcs).fill(options.npcShip ?? 'nova:143'));
}
peer.nextKeyAt = performance.now() + (options.offsetMs ?? 0);
const round = x => Number(x.toFixed(1));
function report() {
    const { name, host, keys, world } = peer;
    const c = host.perfCounters();
    const { desyncCount, leadMs } = host.status();
    const calls = peer.takeStepTimes();
    peer.keys = 0;
    return {
        peer: name, rttMs: options.rttMs, stalls: peer.proxy.stalls(),
        speed: peer.pacing?.speed, entities: world.entities.size,
        leadMs: leadMs === undefined ? null : Math.round(leadMs), keys,
        retimed: c.events.retimed ?? 0, holds: c.events.holdForRelay ?? 0,
        resyncs: c.events.resync ?? 0, rollbacks: c.rollbacks,
        meanDepth: c.rollbacks ? round(c.rollbackDepthSum / c.rollbacks) : 0,
        maxDepth: c.rollbackMaxDepth, resteppedTicks: c.rollbackDepthSum,
        stepMsPerS: round(c.stepMs / c.windowMs * 1000),
        callMs: { p50: round(quantile(calls, 0.5)), p95: round(quantile(calls, 0.95)),
            p99: round(quantile(calls, 0.99)), max: round(Math.max(...calls)) },
        callsOver16ms: calls.filter(ms => ms > 16.7).length,
        callsOver50ms: calls.filter(ms => ms > 50).length,
        heapMb: Math.round(process.memoryUsage().heapUsed / 2 ** 20),
        desyncs: desyncCount,
    };
}
process.on('message', message => {
    if (message.vote !== undefined) peer.host.setSpeedVote(message.vote, true);
    if (message.report) process.send({ report: report() });
});
process.on('disconnect', () => process.exit(0));
process.send({ flying: true });
for (;;) {
    await runFrames(10, now => {
        peer.tapKeys(now);
        peer.pump(now);
    });
}
