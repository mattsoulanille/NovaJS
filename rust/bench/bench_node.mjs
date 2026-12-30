// One engine, one scene, in Node:
//   node bench_node.mjs --engine ts|wasm --scene s.json --inputs i.json --out r.json
//        [--mode reduced|full] [--seed seed.json] [--ts-bundle bundle.js]
//        [--wasm x.wasm --bundle bundle.json] [--label L] [--trace t.jsonl]
//        [--params '{"budgetMs":300}']
// --trace writes the engine's straight-run trace first (untimed) for the
// parity check. GC pauses come from PerformanceObserver 'gc' entries and are
// attributed to each timed region by timestamp.
import fs from 'node:fs';
import { PerformanceObserver, performance } from 'node:perf_hooks';
import { runProtocol, runTrace, timerResolution, stats } from './protocol.mjs';

const argv = process.argv;
const arg = (n, d) => { const i = argv.indexOf('--' + n); return i >= 0 ? argv[i + 1] : d; };
const engine = arg('engine');
const scene = JSON.parse(fs.readFileSync(arg('scene'), 'utf8'));
const frames = JSON.parse(fs.readFileSync(arg('inputs'), 'utf8')).frames;
const params = JSON.parse(arg('params', '{}'));
const mode = arg('mode', 'reduced');

const gcs = [];
new PerformanceObserver(list => {
    for (const e of list.getEntries()) gcs.push({ start: e.startTime, dur: e.duration, kind: e.detail?.kind });
}).observe({ entryTypes: ['gc'] });

let adapter, tsMod;
if (engine === 'ts') {
    tsMod = arg('ts-bundle') ? await import(new URL('file://' + fs.realpathSync(arg('ts-bundle')))) : await import('./ts_engine.mjs');
    adapter = await tsMod.makeTsAdapter(scene, frames, mode, JSON.parse(fs.readFileSync(arg('seed'), 'utf8')));
} else {
    const { makeWasmAdapter } = await import('./wasm_adapter.mjs');
    adapter = await makeWasmAdapter(fs.readFileSync(arg('wasm')), fs.readFileSync(arg('bundle'), 'utf8'), frames);
}
if (arg('trace')) {
    // Line by line: a bench200 trace is past V8's maximum string length.
    const fd = fs.openSync(arg('trace'), 'w');
    for (const line of runTrace(adapter, frames.length)) fs.writeSync(fd, line + '\n');
    fs.closeSync(fd);
}
const now = () => performance.now();
const windows = {};
const res = runProtocol(adapter, frames.length, params, now, (name, phase) => {
    (windows[name] ??= {})[phase] = now();
});
await new Promise(r => setTimeout(r, 50)); // let the observer deliver
// JS heap with the protocol's world and its full 360-snapshot ring alive.
globalThis.gc?.();
const heapUsedBytes = process.memoryUsage().heapUsed;
const gc = {};
for (const [name, w] of Object.entries(windows)) {
    const inside = gcs.filter(g => g.start >= w.start && g.start < w.end);
    gc[name] = { count: inside.length, totalMs: inside.reduce((a, g) => a + g.dur, 0), maxMs: Math.max(0, ...inside.map(g => g.dur)) };
}
let rollbackSimCheck;
if (engine === 'ts' && mode === 'reduced') {
    // The real driver at the protocol's points and K=8, for comparison with
    // rollback_k8 (same points, same timeline).
    const k = 8, points = res.meta.points;
    rollbackSimCheck = { k, points, ...stats(await tsMod.rollbackSimulationCheck(scene, frames, mode,
        JSON.parse(fs.readFileSync(arg('seed'), 'utf8')), k, points, 50, now)) };
}
const out = {
    engine: engine === 'ts' ? `ts-${mode}` : 'wasm',
    label: arg('label', engine === 'ts' ? `ts-${mode}` : 'wasm'),
    host: 'node', node: process.version, v8: process.versions.v8,
    scene: scene.name, ships: scene.ships.length + (scene.players?.length ?? 0) + (scene.npcs?.length ?? 0), slice: scene.slice, ticks: frames.length,
    systems: adapter.systemCount, tsBundle: !!arg('ts-bundle'),
    timerResolutionMs: timerResolution(now),
    // JS heap after the run (TS: the 360-snapshot ring is in it).
    heapUsedBytes,
    ...res, gc, rollbackSimCheck,
};
fs.writeFileSync(arg('out'), JSON.stringify(out, null, 1));
const m = res.measurements;
const k = m.resim_k8 ? 8 : res.meta.params.ks.at(-1);
console.log(`${out.label} ${scene.name}: step ${m.step.median.toFixed(2)}us resim_k${k} ${m[`resim_k${k}`].median.toFixed(1)}us `
    + `rollback_k${k} ${m[`rollback_k${k}`].median.toFixed(1)}us checks ${Object.values(m).filter(x => x.check).map(x => x.check).every(c => c === 'ok') ? 'ok' : 'FAILED'}`);
process.exit(0);
