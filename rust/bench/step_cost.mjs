// What the safe step of the wasm costs over the raw one, in a client's loop:
// inputs, step, snapshot into a ring; every 10 ticks back by 10 and forth again
// (`nova_sim stepcost` natively). Prints the time per tick and the digest; to
// count instructions, run it under a counter with node's compiler kept simple:
//   node --no-liftoff --single-threaded bench/step_cost.mjs <sim_wasm.wasm built
//     --features raw_step> <bundle.json> <inputs.json> raw|safe|alone [passes]
// `alone`: the safe step without snapshots by the caller, so with the engine's own.
import fs from 'node:fs';
import { loadWasmEngine } from '../ts_harness/wasm_engine.mjs';

const [wasm, bundle, inputs, how, passes = '1'] = process.argv.slice(2);
const eng = await loadWasmEngine(fs.readFileSync(wasm));
eng.loadBundle(fs.readFileSync(bundle, 'utf8'));
eng.loadInputs(fs.readFileSync(inputs, 'utf8'));
const x = eng.exports, n = JSON.parse(fs.readFileSync(inputs, 'utf8')).frames.length;
const must = r => { if (r !== 0) throw new Error('refused'); };
// (`rawStep` checks its own.)
const step = how === 'raw' ? eng.rawStep() : () => must(x.step());
const RING = 16, GENESIS = 500;
must(x.snapshot(GENESIS));
let ticks = 0;
const t0 = performance.now();
for (let p = 0; p < Number(passes); p++) {
    must(x.restore(GENESIS));
    if (how === 'alone') {
        for (let t = 0; t < n; t++, ticks++) { must(x.apply_recorded(t + 1)); step(); }
        continue;
    }
    must(x.snapshot(0));
    for (let from = 0; from < n; from += 10) {
        for (const again of [false, true]) {
            if (again) must(x.restore(from % RING));
            for (let t = from; t < Math.min(from + 10, n); t++, ticks++) {
                must(x.apply_recorded(t + 1));
                step();
                must(x.snapshot((t + 1) % RING));
            }
        }
    }
}
const us = (performance.now() - t0) * 1000 / ticks;
console.log(`${how}: ${ticks} ticks, ${us.toFixed(2)} us each, digest ${(x.digest() >>> 0).toString(16)}`);
