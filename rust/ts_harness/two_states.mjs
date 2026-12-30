#!/usr/bin/env node
// Two starts of one room, each played straight on to one tick, and the state of each by names in a file, for diff: what is unlike where two_joiners.mjs tells only the first line.
//   node ts_harness/two_states.mjs <sim_wasm.wasm> <start> <later start> <tick> <outDir>
// The starts as replay_rooms.mjs --keep and scene_baselines.mjs leave them (<start>.bundle.json, .inputs.json). `insertion_order` and what else plain_state.mjs lets pass is in there too. From the final round (Fable).
import fs from 'node:fs';
import path from 'node:path';
import { loadWasmEngine } from './wasm_engine.mjs';

const [wasm, one, other, tick, out] = process.argv.slice(2);
if (!out) { console.error('usage: see the head of two_states.mjs'); process.exit(2); }
fs.mkdirSync(out, { recursive: true });
for (const start of [one, other]) {
    const [bundle, inputs] = ['bundle', 'inputs'].map(f => fs.readFileSync(`${start}.${f}.json`, 'utf8')), b = JSON.parse(bundle), from = b.baseline?.tick ?? b.genesis.time.frame, e = await loadWasmEngine(fs.readFileSync(wasm)), to = path.join(out, `from_${from}.txt`);
    e.loadBundle(bundle);
    e.loadInputs(inputs);
    for (let t = from; t < Number(tick); t++) { e.applyRecorded(t - from); e.step(); }
    fs.writeFileSync(to, e.stateByName());
    console.log(`${to}: ${JSON.parse(e.digestLine(Number(tick))).hash}`);
}
