// The rocks near a fuse (crates/sim/src/systems/combat.rs `ProxRocks`), counted against a plain walk over all rocks of the room.
//   node ts_harness/near_check.mjs --build                            the check build, into $CARGO_TARGET_DIR/near_check
//   node ts_harness/near_check.mjs <wasm> <bundle.json> <inputs.json> [--name <n>] [--digest <hex>] [--ts <ts_digest.jsonl>]
// Plays the room to its end, then once more as a client does: a snapshot at each tick, and every 40 ticks 25 back and on again.
// One line: questions asked, rocks in the plain walks, rocks that the index showed, rocks in reach, questions with a difference,
// over both plays; then what the first play had for it (combat.rs `near_check::COUNTS`). Exit 1 if there was a difference, or the two
// plays end unlike (or not in --digest), or either is in another state than TS at a tick of --ts (run_scene.mjs --digest-every).
// The rooms made for it: near_rooms.mjs.
// Tables with a fuse longer than the room's (the whole game's) are the case that matters: any bundle does.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { loadWasmEngine } from './wasm_engine.mjs';

const args = process.argv.slice(2);
if (args[0] === '--build') {
    const dir = path.join(process.env.CARGO_TARGET_DIR ?? '/mnt/data/cargo-target/rust-core', 'near_check');
    execFileSync('cargo', ['build', '--release', '-q', '-p', 'sim_wasm', '--target', 'wasm32-unknown-unknown', '--features', 'near_check'],
        { cwd: path.join(import.meta.dirname, '..'), stdio: 'inherit', env: { ...process.env, CARGO_TARGET_DIR: dir, NOVA_NEAR_CHECK: '1' } });
    console.log(path.join(dir, 'wasm32-unknown-unknown/release/sim_wasm.wasm'));
    process.exit(0);
}
const opt = name => { const k = args.indexOf(name); return k < 0 ? undefined : args.splice(k, 2)[1]; };
const ts = opt('--ts'), theirs = new Map(ts ? fs.readFileSync(ts, 'utf8').trim().split('\n').map(l => JSON.parse(l)).map(l => [l.tick, l.hash]) : []);
const want = opt('--digest'), name = opt('--name') ?? path.basename(path.dirname(path.resolve(args[1])));
const [wasm, bundle, inputs] = args;
const e = await loadWasmEngine(fs.readFileSync(wasm)), x = e.exports;
if (!x.near_check) throw new Error('not the check build: near_check.mjs --build');
const text = fs.readFileSync(bundle, 'utf8'), log = fs.readFileSync(inputs, 'utf8'), ticks = JSON.parse(log).frames.length;
let unlike;
const play = back => {
    e.loadBundle(text); e.loadInputs(log);
    const same = t => { if (theirs.has(t) && JSON.parse(e.digestLine(t)).hash !== theirs.get(t)) unlike ??= t; };
    same(0);
    const tick = t => { if (back) e.call('snapshot', t % 64); e.applyRecorded(t); e.step(); };
    for (let t = 0; t < ticks; t++) {
        tick(t);
        if (back && t % 40 === 39) {
            e.call('restore', (t - 25) % 64);
            for (let u = t - 25; u <= t; u++) tick(u);
        }
        same(t + 1);
    }
    // (`digest` alone has the pilots that were turned away in it, which TS does not know.)
    return JSON.parse(e.digestLine(ticks)).hash;
};
const counts = () => Array.from({ length: 13 }, (_, k) => x.near_check(k));
const one = play(false), [, , , , , over, broke, fragments, after, lengths, longer, shorter, flew] = counts(), two = play(true), n = counts();
const wrong = [n[4] && `${n[4]} questions with a difference`, one !== two && `with rollbacks ${two}, without ${one}`,
    want && want !== one && `ends in ${one}, not in ${want}`, unlike !== undefined && `unlike TS at tick ${unlike}`].filter(Boolean);
console.log(`${wrong.length ? 'NEAR FAILED' : 'NEAR OK'} ${name}: ${ticks} ticks, ${n[0]} questions, ${n[1]} rocks walked, ${n[2]} shown, ${n[3]} in reach, ${n[4]} differences; ${over} in reach over the edge, ${broke} rocks broken, ${fragments} fragments, ${after} questions after a break, ${lengths} ticks of several lengths, ${longer} longer, ${shorter} shorter, ${flew} shots over the edge${wrong.length ? `: ${wrong.join('; ')}` : ''}`);
process.exit(wrong.length ? 1 : 0);
