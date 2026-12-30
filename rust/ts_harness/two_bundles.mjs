// node two_bundles.mjs <nova_sim> <sim_wasm.wasm> <parity outDir> [ticks]
// One bundle must not run on what another left in the instance (thread-local
// scratch and caches: the posed hulls, say). Takes the bundle.json and
// inputs.json of a parity.sh run (a scene that fights: `combat`, `beams`) and
// a second bundle, the same with every hull half the size. Wasm: both loaded
// into one instance, in both orders, and the first again after the second;
// native (`nova_sim two-worlds`): also stepped in turns. The digest after every
// tick must be a fresh instance's. Exit code 1 if not, or if the hulls made no
// difference.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadWasmEngine } from './wasm_engine.mjs';

const [native, wasmPath, dir, ticksArg] = process.argv.slice(2);
const bundlePath = path.join(dir, 'bundle.json'), inputsPath = path.join(dir, 'inputs.json');
const whole = fs.readFileSync(bundlePath, 'utf8'), inputs = fs.readFileSync(inputsPath, 'utf8');
const ticks = Math.min(Number(ticksArg ?? Infinity), JSON.parse(inputs).frames.length);
const halve = v => Array.isArray(v) ? v.map(halve) : v * 0.5;
const parsed = JSON.parse(whole);
const sheets = parsed.hulls.spriteSheets;
for (const id in sheets) sheets[id] = halve(sheets[id]);
// (JSON.stringify drops the sign of a zero.)
const half = JSON.stringify(parsed, (_, v) => Object.is(v, -0) ? '@-0@' : v).replaceAll('"@-0@"', '-0.0');
const bundles = { whole, half };

const wasm = fs.readFileSync(wasmPath);
/** The digests of `names`' bundles, run one after another in one instance. */
async function run(...names) {
    const eng = await loadWasmEngine(wasm);
    return names.map(name => {
        eng.loadBundle(bundles[name]);
        eng.loadInputs(inputs);
        return Array.from({ length: ticks }, (_, t) => {
            eng.applyRecorded(t);
            eng.step();
            return eng.exports.digest() >>> 0;
        });
    });
}
const firstDifference = (a, b) => a.findIndex((d, t) => d !== b[t]) + 1; // 0: none
const fresh = { whole: (await run('whole'))[0], half: (await run('half'))[0] };
const matter = firstDifference(fresh.whole, fresh.half);
let ok = matter > 0;
if (!ok) console.log('TWO BUNDLES: the hulls make no difference in this scene, nothing is tested');
for (const order of [['whole', 'half', 'whole'], ['half', 'whole', 'half']]) {
    (await run(...order)).forEach((digests, k) => {
        const at = firstDifference(digests, fresh[order[k]]);
        if (!at) return;
        ok = false;
        console.log(`TWO BUNDLES MISMATCH (wasm): ${order.slice(0, k + 1).join(', ')}: differs from a fresh instance at tick ${at}`);
    });
}
if (ok) console.log(`TWO BUNDLES OK (wasm): ${ticks} ticks, both orders (the hulls matter from tick ${matter})`);

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'two_bundles-'));
try {
    const halfPath = path.join(tmp, 'half.json');
    fs.writeFileSync(halfPath, half);
    const r = spawnSync(native, ['two-worlds', bundlePath, halfPath, inputsPath, String(ticks)], { encoding: 'utf8' });
    process.stdout.write(r.stdout + r.stderr);
    ok &&= r.status === 0;
} finally {
    fs.rmSync(tmp, { recursive: true });
}
process.exit(ok ? 0 : 1);
