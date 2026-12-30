// Cost of one whole-state digest call, wasm (sim_wasm `digest()`) vs the TS
// oracle (hashSimulationState), on the same states of a benchmark scene:
//   node bench/digest_cost.mjs <sim_wasm.wasm> <scene.json> <inputs.json> <bundle.json> [ticks=60,300,540]
// At each tick both engines are stepped there from genesis, their digests
// are checked equal, then each is timed (median of 15 samples of >= 20 ms).
// Not part of the rollback measurement; the game digests every 60 ticks.
import fs from 'node:fs';
import { performance } from 'node:perf_hooks';
import { loadWasmEngine } from '../ts_harness/wasm_engine.mjs';
import { buildSceneWorld, readJson, applyInputs } from '../ts_harness/scene_world.mjs';
import { digestOf } from '../ts_harness/digest.mjs';

const [wasmPath, scenePath, inputsPath, bundlePath, tickArg = '60,300,540'] = process.argv.slice(2);
const scene = readJson(scenePath), frames = readJson(inputsPath).frames;
const eng = await loadWasmEngine(fs.readFileSync(wasmPath));
eng.loadBundle(fs.readFileSync(bundlePath, 'utf8'));
const { world } = await buildSceneWorld(scene);

function time(fn) {
    let batch = 1;
    for (;;) { const t = performance.now(); for (let i = 0; i < batch; i++) fn(); if (performance.now() - t >= 20) break; batch *= 2; }
    const samples = [];
    for (let s = 0; s < 15; s++) {
        const t = performance.now();
        for (let i = 0; i < batch; i++) fn();
        samples.push((performance.now() - t) * 1000 / batch);
    }
    samples.sort((a, b) => a - b);
    return samples[7];
}

let at = 0;
for (const tick of tickArg.split(',').map(Number)) {
    for (; at < tick; at++) {
        eng.applyFrame(frames[at]); eng.call('step');
        applyInputs(world, scene, frames[at]); world.step();
    }
    const w = (eng.exports.digest() >>> 0).toString(16).padStart(8, '0');
    const t = digestOf(world).hash;
    if (w !== t) throw new Error(`tick ${tick}: wasm digest ${w} != TS ${t}`);
    const n = world.entities.size;
    let sink = 0;
    const wasmUs = time(() => { sink ^= eng.exports.digest(); });
    const tsUs = time(() => { sink ^= digestOf(world).hash.length; });
    console.log(`tick ${tick}: ${n} TS entities (digest ${w}): wasm ${wasmUs.toFixed(1)} us/call, ` +
        `TS hashSimulationState ${tsUs.toFixed(1)} us/call (${(tsUs / wasmUs).toFixed(1)}x)`);
}
process.exit(0);
