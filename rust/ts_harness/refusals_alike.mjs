#!/usr/bin/env node
// Whether two builds of the engine say the same of the same broken bundles, word for word, and make the same of those they load: for a change that must only make the load cheaper.
//   node ts_harness/refusals_alike.mjs <old sim_wasm.wasm> <new sim_wasm.wasm> [--places 701] <bundle.json>...
// The bundles are those of rooms loaded from a baseline: what scene_baselines.mjs or replay_rooms.mjs --keep leaves, or those of crates/sim/tests/broken_bundles.json. Broken are the bundle itself, each of its own keys, each key of its baseline, and of all the places
// deeper in the baseline (each field and each entry of a list) about `--places`, evenly spread; each in eleven ways: left out, null, a text, -0.5, 7, true, `undefined`, -0, an empty object, an empty list, and twice in a list.
// What both load must have the same digest then and after two steps. A trap is never alike, with whatever. Exits with 1 if anything differs or traps, or if nothing was refused, or nothing loaded.
import fs from 'node:fs';
import path from 'node:path';
import { loadWasmEngine } from './wasm_engine.mjs';

const args = process.argv.slice(2), at = args.indexOf('--places'), PLACES = at < 0 ? 701 : Number(args.splice(at, 2)[1]), [OLD, NEW, ...FILES] = args;
if (!FILES.length || !(PLACES >= 1)) { console.error('usage: refusals_alike.mjs <old sim_wasm.wasm> <new sim_wasm.wasm> [--places N] <bundle.json>...'); process.exit(2); }
const wasm = [OLD, NEW].map(f => fs.readFileSync(f)), engines = [];
/** What engine `i` says of `text`. One that trapped is of no more use: the next bundle gets another. */
async function says(i, text) {
    const e = engines[i] ??= await loadWasmEngine(wasm[i]);
    let done = 'the load';
    try {
        e.loadBundle(text);
        const { digest, step } = e.exports, all = [digest()];
        done = 'a step';
        for (let k = 0; k < 2; k++) all.push(step(), digest());
        return { loaded: true, said: `loaded: ${all.join(' ')}` };
    } catch (why) {
        if (!(why instanceof WebAssembly.RuntimeError)) return { said: String(why.message) };
        engines[i] = undefined;
        return { trap: true, said: `TRAP in ${done}: ${why.message}` };
    }
}
let differ = 0, all = 0, no = 0, yes = 0;
for (const file of FILES) {
    const root = { bundle: JSON.parse(fs.readFileSync(file, 'utf8')) }, doc = root.bundle, first = [[root, 'bundle'], ...Object.keys(doc).map(k => [doc, k])], places = [];
    if (!doc.baseline) throw new Error(`${file} has no baseline`);
    const walk = (o, to) => { for (const k of Object.keys(o)) { to.push([o, k]); if (o[k] && typeof o[k] === 'object') walk(o[k], places); } };
    walk(doc.baseline, first);
    let cases = 0, refused = 0, bad = 0;
    const every = Math.max(1, Math.round(places.length / PLACES));
    for (const [o, k] of [...first, ...places.filter((_, q) => q % every === 0)]) {
        const was = o[k];
        for (const v of [undefined, null, 'x', -0.5, 7, true, { $undefined: true }, { $negzero: true }, {}, [], [was, was]]) {
            if (v === undefined && (o === root || Array.isArray(o))) continue;
            o[k] = v;
            const text = JSON.stringify(root.bundle), [a, b] = [await says(0, text), await says(1, text)];
            cases++;
            if (a.loaded) yes++; else refused++;
            if ((a.said !== b.said || a.trap || b.trap) && bad++ < 5) console.log(`${path.basename(file)}, ${k}: ${JSON.stringify(v)?.slice(0, 80)}\n  old: ${a.said.slice(0, 300)}\n  new: ${b.said.slice(0, 300)}`);
        }
        o[k] = was;
    }
    console.log(`${path.basename(file)}: ${cases} cases, ${refused} refused, ${bad} not alike or trapped`);
    all += cases; no += refused; differ += bad;
}
console.log(`${all} cases, ${no} refused, ${yes} loaded, ${differ} not alike or trapped`);
process.exit(differ || !no || !yes ? 1 : 0);
