#!/usr/bin/env node
// Ships that lose their uuid to one that the room makes: node ts_harness/take_ids.mjs <nova_sim> <sim_wasm.wasm> <scratch dir> [--seed N] [--most 4] [--jobs 2] [--no-baselines] <scenes...>
// A pilot can bring a ship back to a room that counts its ids anew, so the room may come to that ship's id once more (scenes/ids_come_round.json). Here that
// happens in any scene: TS plays it once, and `--most` ships that are in it from the start, or come in a fleet, are renamed to ids that the room gives to a ship
// (a fighter, traffic, a defender) while they are there, drawn from the seed. The scene so changed is then compared with TS: state and digest at each
// tick, and its late joiners, for whom the room's count is set back as well (scene_baselines.mjs --ids).
// How many ids were taken is told; with none in all the scenes together it fails.
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { createHash } from 'node:crypto';
import { pool, run } from './rerun.mjs';

const args = process.argv.slice(2), option = (name, or) => { const i = args.indexOf(name); return i < 0 ? or : args.splice(i, 2)[1]; };
const flag = name => { const i = args.indexOf(name); return i >= 0 && !!args.splice(i, 1); };
const SEED = option('--seed', '1'), MOST = Number(option('--most', 4)), JOBS = Number(option('--jobs', 2)), ALONE = flag('--no-baselines');
const [NATIVE, WASM, DIR, ...SCENES] = args, tool = f => path.join(import.meta.dirname, f), problems = [];
if (!SCENES.length) { console.error('usage: see the head of take_ids.mjs'); process.exit(2); }
const MADE = /:(npc|bay:[^:]+):(\d+)$/, by = f => createHash('sha256').update(`${SEED} ${f}`).digest('hex');
const node = async (...a) => { const r = await run('node', a).done; if (r.code !== 0) throw new Error(`${path.basename(a[0])}: ${r.text.trim().slice(-500)}`); return r.text; };
/** TS plays `file`: its ticks, each the count of ids and where each ship is. */
async function played(file, dir) {
    fs.mkdirSync(dir, { recursive: true });
    await node(tool('record_inputs.mjs'), file, `${dir}/inputs.json`);
    await node(tool('run_scene.mjs'), file, `${dir}/inputs.json`, dir, '--digest-every', '1');
    const ticks = [];
    // (A big room's is longer than a string can be.)
    for await (const l of readline.createInterface({ input: fs.createReadStream(`${dir}/ts_trace.jsonl`) })) if (l.startsWith('{"tick"')) {
        const t = JSON.parse(l);
        ticks.push({ ids: Number(t.g.ids), ships: new Map(t.e.filter(e => e.k === 'ship').map(e => [e.id, ['x', 'y'].map(d => Buffer.from(e.f[`MovementState.position.${d}`] ?? '7ff8000000000000', 'hex').readDoubleBE())])) });
    }
    return ticks;
}
let taken = 0, late = 0;
await pool(JOBS, SCENES.map(file => ({ go: async () => {
    const name = path.basename(file, '.json'), dir = path.join(DIR, name), as = path.join(dir, `${name}.json`);
    fs.rmSync(dir, { recursive: true, force: true });
    try {
        const ticks = await played(file, `${dir}/first`), text = fs.readFileSync(file, 'utf8'), scene = JSON.parse(text);
        // (A ship that is called what the scenes' format says itself, a key of it or `none`, keeps its name: all strings alike are replaced below.)
        const word = u => u === 'none' || new RegExp(`"${u.replace(/\W/g, '\\$&')}"\\s*:`).test(text);
        const whose = [...scene.npcs ?? [], ...(scene.arrivals ?? []).flatMap(a => a.fleet ?? [])].map(n => n.uuid).filter(u => u && !MADE.test(u) && !word(u));
        const born = new Map(), here = new Set(ticks[0].ships.keys());
        ticks.forEach((t, k) => { for (const u of t.ships.keys()) if (!here.has(u)) { here.add(u); if (MADE.test(u)) born.set(u, k); } });
        const pairs = whose.flatMap(w => [...born].filter(([, k]) => ticks[k - 1].ships.has(w)).map(([u, k]) => [by(`${name} ${w} ${u}`), w, u, k])).sort();
        const names = new Map(), given = new Set();
        for (const [, w, u] of pairs) if (names.size < MOST && !names.has(w) && !given.has(u)) { names.set(w, u); given.add(u); }
        if (!names.size) { console.error(`${name}: no ship to rename`); return; }
        fs.writeFileSync(as, text.replace(/"((?:[^"\\]|\\.)*)"/g, (all, s) => names.has(s) ? JSON.stringify(names.get(s)) : all));
        const again = await played(as, dir), found = [];
        // (One taken: the count goes past its number, and it is another ship, or is somewhere else.)
        for (const u of given) {
            const n = Number(u.match(MADE)[2]), k = again.findIndex(t => t.ids > n), [a, b] = [again[k - 1]?.ships.get(u), again[k]?.ships.get(u)];
            if (a && b && Math.hypot(a[0] - b[0], a[1] - b[1]) > 20) found.push(`${u} at ${k}`);
        }
        taken += found.length;
        const r = await run(NATIVE, ['run', `${dir}/bundle.json`, `${dir}/inputs.json`, `${dir}/rust.trace`, '--digest', `${dir}/rust.digest`, '--digest-every', '1']).done;
        if (r.code !== 0) throw new Error(`the engine: ${r.text.trim().slice(-500)}`);
        await node(tool('compare_traces.mjs'), `${dir}/ts_trace.jsonl`, `${dir}/rust.trace`);
        await node(tool('compare_digests.mjs'), `${dir}/ts_digest.jsonl`, `${dir}/rust.digest`, '--allow', NATIVE);
        if (!ALONE) for (const ids of [[], ['--ids', '0']]) {
            await node(tool('scene_baselines.mjs'), NATIVE, WASM, `${dir}/late${ids.length}`, '--seed', SEED, '--jobs', '1', '--measure', ...ids, as);
            late++;
        }
        for (const f of fs.readdirSync(dir)) if (/trace|digest/.test(f)) fs.rmSync(path.join(dir, f));
        console.error(`${name}: ${[...names].map(([w, u]) => `${w} is ${u}`).join(', ')}; taken: ${found.join(', ') || 'none'}`);
    } catch (e) { problems.push(`${name}: ${e.message}`); console.error(`${name}: FAILED`); }
} })));
if (!taken) problems.push('no ship lost its id');
console.log(problems.length ? `\n## Not passed (seed ${SEED})\n\n${problems.map(p => `- ${p}`).join('\n')}` : `\nPassed: ${taken} ships lost their id to another in ${SCENES.length} scenes, ${late} runs with late joiners, seed ${SEED}.`);
process.exit(problems.length ? 1 : 0);
