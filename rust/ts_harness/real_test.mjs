#!/usr/bin/env node
// The final test on recorded play, room by room (survey.mjs does the like of rooms it records itself):
//   node rust/ts_harness/real_test.mjs <nova_sim> <sim_wasm.wasm (features bridge)> <out dir> [--jobs N] [--baselines 4] [--stop <file>] <rooms...>
//   node rust/ts_harness/real_test.mjs --report <out dir>...
// Each room is played from its start, from --baselines of its baselines, and from just before and after each rare event (replay_rooms.mjs --events):
// TS against its server's digests, native Rust against TS at every tick and input. Each of those starts then in wasm against native, through four rollback checks, with
// records late by as much as the recording had (late_log.mjs), and the display of each frame against TS's encoder (bench/bridge/check.mjs).
// A room that has its result in <out dir> is not tested again: a run can be stopped (also by --stop, once that file is there) and gone on with.
// Of the installed game data only in the git-ignored rust/out: LOCAL ONLY.
import './own_checkout.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { needsBridge } from './display.mjs';
import { checksOf, pool, run } from './rerun.mjs';

const args = process.argv.slice(2);
const option = (name, otherwise) => { const i = args.indexOf(name); return i < 0 ? otherwise : args.splice(i, 2)[1]; };
if (args[0] === '--report') { report(args.slice(1)); process.exit(0); }
const JOBS = Number(option('--jobs', 6)), BASELINES = option('--baselines', '4'), STOP = option('--stop');
const [NATIVE, WASM, OUT, ...FILES] = args;
if (!FILES.length) { console.error('usage: see the head of real_test.mjs'); process.exit(2); }
needsBridge(WASM);
fs.mkdirSync(OUT, { recursive: true });
const resultOf = file => path.join(OUT, `${path.basename(file, '.room')}.json`), began = Date.now();
const stopped = () => STOP !== undefined && fs.existsSync(STOP);
let bad = 0, left = 0;

const todo = FILES.filter(f => !fs.existsSync(resultOf(f))).sort((a, b) => fs.statSync(b).size - fs.statSync(a).size);
// (Two pools of one, so that a room's checks come right after its replay and its bundles go again.)
const slots = Array(JOBS).fill(0), waiting = [];
const take = () => new Promise(resolve => { const i = slots.indexOf(0); if (i >= 0) { slots[i] = 1; resolve(i); } else waiting.push(resolve); });
const free = i => { const next = waiting.shift(); if (next) next(i); else slots[i] = 0; };
const inSlot = async f => { const i = await take(); try { return await f(); } finally { free(i); } };
await pool(Math.max(2, Math.ceil(JOBS / 2)), todo.map(file => ({ go: async () => {
    if (stopped()) { left++; return; }
    const name = path.basename(file, '.room'), scratch = path.join(OUT, 'scratch', name), problems = [];
    fs.rmSync(scratch, { recursive: true, force: true });
    const { code, text } = await inSlot(() => run('node', [path.join(import.meta.dirname, 'replay_rooms.mjs'), NATIVE, scratch, '--baselines', BASELINES, '--events', '--keep', file]).done);
    const rows = text.split('\n').filter(l => l.startsWith('{')).map(l => JSON.parse(l));
    if (code !== 0 || !rows.length) problems.push(`the replay broke off (${code}): ${text.slice(-400)}`);
    for (const r of rows) if (r.first !== 'matched') problems.push(`from ${r.from}: ${r.failed ?? (r.recordedDiffers !== undefined ? `TS does not play it as recorded, tick ${r.recordedDiffers}` : (r.reasons ?? []).map(x => `${x.kind}: ${x.what}`).join('; ').slice(0, 500))}`);
    const checks = rows.filter(r => r.base).flatMap(r => checksOf(r, NATIVE, WASM, { problems, late: 1, share: 0.4, maxdelay: Math.min(60, Math.max(20, r.latest ?? 0)), ...(r.whole ? { display: file } : {}) }));
    await Promise.all(checks.map(c => inSlot(c.go)));
    fs.writeFileSync(resultOf(file), JSON.stringify({ room: name, problems, rows }));
    // (What is wrong stays to be looked at.)
    if (problems.length) bad++; else fs.rmSync(scratch, { recursive: true, force: true });
    console.log(`[${Math.round((Date.now() - began) / 1000)}s] ${name}: ${rows.length} starts, ${rows.reduce((n, r) => n + Object.keys(r.reruns ?? {}).length, 0)} checks; ${problems.length ? `NOT ALIKE\n  ${problems.map(p => p.slice(0, 700)).join('\n  ')}` : 'all alike'}`);
} })));
console.log(`${todo.length - left} rooms tested, ${bad} with something unlike; ${left} left because of ${STOP}; ${FILES.length - todo.length} had their result`);
process.exit(bad ? 1 : 0);

/** The table: each rare type, how often the logs show it, in how many rooms, from how many starts it was played and in how many checks it was covered. */
function report(dirs) {
    const rooms = dirs.flatMap(d => fs.readdirSync(d).filter(f => f.endsWith('.json')).map(f => JSON.parse(fs.readFileSync(path.join(d, f), 'utf8'))));
    const types = new Map(), checks = {}, refused = new Map();
    let starts = 0, ticks = 0, inputs = 0, late = 0, latest = 0;
    for (const { rows } of rooms) {
        const whole = rows.find(r => r.from === 'genesis') ?? rows[0];
        late += whole?.late ?? 0;
        latest = Math.max(latest, whole?.latest ?? 0);
        for (const e of whole?.events ?? []) {
            const t = types.get(e.what) ?? { times: 0, rooms: new Set(), late: 0, starts: 0, checks: 0 };
            types.set(e.what, t);
            t.times++; t.rooms.add(whole.room); t.late += e.came ? 1 : 0;
            for (const r of rows) {
                const from = r.from === 'genesis' ? 0 : Number(r.from.split(' ')[1]);
                if (from >= e.tick || !r.matchedTo) continue;
                t.starts++; t.checks += Object.values(r.reruns ?? {}).filter(c => c.ok).length;
            }
        }
        for (const r of rows) {
            starts++; ticks += r.ticks ?? 0; inputs += r.compared ?? 0;
            for (const x of r.reasons ?? []) refused.set(`${x.kind}: ${x.what}`.slice(0, 200), (refused.get(`${x.kind}: ${x.what}`.slice(0, 200)) ?? 0) + 1);
            for (const [k, c] of Object.entries(r.reruns ?? {})) { const n = checks[k] ??= { of: 0, ok: 0, back: 0, late: 0 }; n.of++; n.ok += c.ok; n.back += c.back; n.late += c.late; }
        }
    }
    const wrong = rooms.filter(r => r.problems.length);
    console.log(`${rooms.length} rooms, ${starts} starts, ${ticks} ticks, ${inputs} inputs compared one by one; ${late} records came late, by ${latest} ticks at most; ${wrong.length} rooms with something unlike\n`);
    console.log('| Rare type | Times in the logs | Rooms | came late | Starts that play it | Checks passed over it |\n|---|---|---|---|---|---|');
    for (const [k, t] of types) console.log(`| ${k} | ${t.times} | ${t.rooms.size} | ${t.late} | ${t.starts} | ${t.checks} |`);
    console.log('\n| Check | Starts | Passed | Rollbacks | Records late |\n|---|---|---|---|---|');
    for (const [k, c] of Object.entries(checks)) console.log(`| ${k} | ${c.of} | ${c.ok} | ${c.back || ''} | ${c.late || ''} |`);
    console.log(refused.size ? `\nRefused or unlike:\n${[...refused].map(([k, n]) => `- ${k} (${n} starts)`).join('\n')}` : '\nNothing refused.');
    for (const r of wrong) console.log(`\n${r.room}:\n  ${r.problems.join('\n  ').slice(0, 2000)}`);
}
