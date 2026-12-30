#!/usr/bin/env node
// How long a late joiner takes (DESIGN_BASELINE.md 6.3): node ts_harness/load_time.mjs <sim_wasm.wasm> <start> [--runs 9] [--behind 1000] [--small <bundle.json>]
// The start is what replay_rooms.mjs --keep leaves: `<start>.bundle.json` and `<start>.inputs.json`. For example, a room of 110 ships before the first shot:
//   node ts_harness/scene_baselines.mjs <nova_sim> <sim_wasm.wasm> <scratch> --at 3 --measure --load-only scenes/wings110.json
//   node ts_harness/load_time.mjs <sim_wasm.wasm> <scratch>/wings110/wings110_3_3
// Its tables (DESIGN_TABLES.md) and its room are loaded apart, each run in engines of its own. Told are medians of the runs, and the worst:
//   the tables      `load_tables`, which a page does once
//   the room        `load_room` on them, and how much of it is the baseline: what it takes more than the same room without its ships and shots
//   the whole       `load_bundle` of both in one text, beside the two together
//   gone on         the ticks that the room has gone on when `load_room` ends: `--behind` ms (the relay's SETTLE_WINDOW_MS, by which a baseline is old
//                   already when it is made) and that load itself, at speed 1x and 2x
//   catching up     to play these, and those that pass meanwhile, each as long as it took in that run: `step`, with the records
//   rollbacks       the first six of 60 ticks, with a snapshot before each tick, in a first room and in a second one loaded beside it: each one's time and
//                   by how much memory grew. The same with whole bundles. (Of a build without `load_tables` only this and the whole are told, and the catching up is after the whole.)
// For each speed also the time that a tick takes, of the time that the game has for one, and exit 1 if a run does not catch up in the ticks there are.
// The runs share what V8 has compiled, so the first pays for that: one more is made before the `--runs`, and told by itself. --small: another bundle is loaded once before them all, as in a browser that has been in a room.
// Then the bytes, and the memory: with the tables, one room, its rollbacks, a second room beside it, and that one's.
// The bundle must have ALL shïps, wëaps, oütfs and gövts of the data, as a joiner's has (3.7): how many there are is told. One with a fight's own is loaded several times as fast.
// Only texts are kept while the clock runs: what needs the bundle taken apart is done in another process, or V8 collects that garbage in the middle of a load.
// It says nothing of what TS does before (the wire, staging, writing the bundle), nor of the network. For a quiet machine.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { performance } from 'node:perf_hooks';
import { roomText, tablesText } from './bundle_text.mjs';
import { clean, median, ms, tell } from './catch_up.mjs';
import { loadWasmEngine } from './wasm_engine.mjs';

const [TABLES, ROOM, FEW] = ['tables', 'room', 'few'].map(x => `${x}.json`), BACK = 60, BACKS = 6, took = f => { const t = performance.now(); f(); return performance.now() - t; };
if (process.argv[2] === '--take-apart') {
    // Of the start, in a process of its own: what there is to tell of it, and the bundle without ships and shots.
    const [start, to] = process.argv.slice(3), bundle = JSON.parse(fs.readFileSync(`${start}.bundle.json`, 'utf8')), ticks = JSON.parse(fs.readFileSync(`${start}.inputs.json`, 'utf8')).frames.length;
    if (!bundle.baseline) throw new Error(`${start} has a genesis and no baseline`);
    const all = bundle.baseline.entities, has = (e, ...names) => e.components.some(([c]) => names.includes(c));
    const ships = all.filter(e => has(e, 'Ship')), shots = all.filter(e => has(e, 'Projectile', 'ProjectileData', 'BeamData', 'BeamState', 'BlastComponent', 'ShipExplosion')), rows = o => Object.keys(o ?? {}).length;
    const few = { ...bundle, baseline: { ...bundle.baseline, entities: all.filter(e => !ships.includes(e) && !shots.includes(e)) } };
    for (const [part, text] of [[TABLES, tablesText(bundle)], [ROOM, roomText(bundle)], [FEW, roomText(few)]]) fs.writeFileSync(path.join(to, part), text);
    console.log(JSON.stringify({ ships: ships.length, shots: shots.length, entities: all.length, tick: bundle.baseline.tick, ticks, bytes: Buffer.byteLength(JSON.stringify(bundle.baseline)),
        rows: { shïps: rows(bundle.gameData.Ship), wëaps: rows(bundle.gameData.Weapon), oütfs: rows(bundle.gameData.Outfit), gövts: rows(bundle.gameData.Govt), 'hull sheets': rows(bundle.hulls.spriteSheets) } }));
    process.exit(0);
}
if (process.argv[2] === '--first') {
    // Loads each text by the call before it.
    const engine = await loadWasmEngine(fs.readFileSync(process.argv[3])), texts = process.argv.slice(4).map(a => a.split('=')).map(([call, f]) => [call, fs.readFileSync(f, 'utf8')]);
    console.log(JSON.stringify(texts.map(([call, text]) => took(() => engine[call](text)))));
    process.exit(0);
}
const args = process.argv.slice(2), option = (name, or) => { const i = args.indexOf(name); return i < 0 ? or : Number(args.splice(i, 2)[1]); };
const small = args.indexOf('--small'), SMALL = small < 0 ? null : args.splice(small, 2)[1];
const RUNS = option('--runs', 9), BEHIND = option('--behind', 1000), [WASM, START] = args;
if (args.length !== 2 || !(RUNS >= 1) || !(BEHIND >= 0)) { console.error('usage: load_time.mjs <sim_wasm.wasm> <start> [--runs N] [--behind ms] [--small bundle.json]'); process.exit(2); }

/** The rest of this file in a new process, and what it says. */
const apart = (...a) => {
    const { status, stdout, stderr } = spawnSync(process.execPath, [import.meta.filename, ...a], { encoding: 'utf8' });
    if (status !== 0) { console.error(stderr); process.exit(2); }
    return JSON.parse(stdout);
};
const PARTS = fs.mkdtempSync(path.join(os.tmpdir(), 'load_time-'));
process.on('exit', () => fs.rmSync(PARTS, { recursive: true, force: true }));
const told = apart('--take-apart', START, PARTS), TICKS = told.ticks, wasm = fs.readFileSync(WASM), at = f => path.join(PARTS, f);
const [text, tables, room, few, inputs] = [`${START}.bundle.json`, ...[TABLES, ROOM, FEW].map(at), `${START}.inputs.json`].map(f => fs.readFileSync(f, 'utf8'));
const SPLIT = 'load_tables' in (await loadWasmEngine(wasm)).exports;
const fresh = (...calls) => { const l = [1, 2, 3].map(() => apart('--first', WASM, ...calls)); return l[0].map((_, k) => median(l.map(r => r[k]))); };
const [freshWhole] = fresh(`loadBundle=${START}.bundle.json`), freshParts = SPLIT ? fresh(`loadTables=${at(TABLES)}`, `loadRoom=${at(ROOM)}`) : [];
const mib = b => `${(b / 2 ** 20).toFixed(1)} MiB`, memory = e => e.exports.memory.buffer.byteLength;
if (TICKS < BACK) { console.error(`load_time: ${path.basename(START)} has ${TICKS} ticks, and a rollback is ${BACK}`); process.exit(2); }

/** The room just loaded: its first rollbacks, as [ms, bytes that memory grew by]. A snapshot is taken before each tick that is played again, as in the game's ring. */
function rollbacks(e) {
    const x = e.exports, ok = r => { if (r !== 0) throw new Error(e.why()); }, play = t => { e.applyRecorded(t); e.step(); };
    e.loadInputs(inputs);
    ok(x.snapshot(0));
    for (let t = 0; t < BACK; t++) play(t);
    return Array.from({ length: BACKS }, () => {
        const was = memory(e), time = took(() => {
            ok(x.restore(0));
            for (let t = 0; t < BACK; t++) { ok(x.snapshot(t)); play(t); }
        });
        return [time, memory(e) - was];
    });
}
const loads = { tables: [], room: [], few: [], whole: [] }, steps = [], backs = {}, used = {};
/** Two rooms, one beside the other, and the first rollbacks of each. */
function two(e, how, load) {
    const u = used[how] ??= {}, b = backs[how] ??= [[], []];
    for (const k of [0, 1]) {
        load();
        u[`${k} loaded`] = memory(e);
        b[k].push(rollbacks(e));
        u[`${k} played`] = memory(e);
    }
}
if (SMALL) (await loadWasmEngine(wasm)).loadBundle(fs.readFileSync(SMALL, 'utf8'));
for (let k = 0; k <= RUNS; k++) {
    const [whole, parts, less, a, b] = await Promise.all([1, 2, 3, 4, 5].map(() => loadWasmEngine(wasm)));
    const timed = (name, f) => () => { clean(); loads[name].push(took(f)); };
    // (Which goes first changes, so that none always finds the machine warm. The tables of `less` are no measurement.)
    const all = [timed('whole', () => whole.loadBundle(text)), ...SPLIT ? [
        () => { timed('tables', () => parts.loadTables(tables))(); timed('room', () => parts.loadRoom(room))(); },
        () => { less.loadTables(tables); timed('few', () => less.loadRoom(few))(); }] : []];
    for (const i of all.keys()) all[(i + k) % all.length]();
    const e = SPLIT ? parts : whole;
    e.loadInputs(inputs);
    steps.push(Array.from({ length: TICKS }, (_, t) => took(() => { e.applyRecorded(t); e.step(); })));
    const rooms = [() => two(a, 'whole bundles', () => a.loadBundle(text)), ...SPLIT ? [() => { b.loadTables(tables); (used['on one set'] ??= {}).tables = memory(b); two(b, 'on one set', () => b.loadRoom(room)); }] : []];
    for (const i of rooms.keys()) { clean(); rooms[(i + k) % rooms.length](); }
}
// (The first run pays for V8's compiling, so it stands by itself, as in load_time_ts.mjs; the medians and the worst are of the others.)
const joins = SPLIT ? loads.room : loads.whole, runs = steps.map((step, k) => ({ load: joins[k], step })), [first, ...others] = runs, rest = l => l.slice(1);
const got = SPLIT ? "the room's text" : 'the bundle', alone = tell([first], BEHIND, got), joined = tell(others, BEHIND, got), of = name => median(rest(loads[name]));
const line = name => { const l = rest(loads[name]); return `${ms(median(l))} (${ms(Math.min(...l))} to ${ms(Math.max(...l))}; the first ${ms(loads[name][0])})`; };
console.log(`${path.basename(START)}: ${told.ships} ships, ${told.shots} shots, ${told.entities} entities, at tick ${told.tick}; ${TICKS} ticks after it; ${RUNS} runs, and one before them`);
console.log(`the bundle has  ${Object.entries(told.rows).map(([k, n]) => `${n} ${k}`).join(', ')} (all that the data have? 3.7)`);
console.log(`when the clock starts: ${SPLIT ? 'the tables are loaded, and the room is there as one text, written' : 'the bundle is there as one text, written; the module is compiled and an engine made of it, with nothing loaded'}. The records are read in, and that is not in it. The page's own part (the wire, staging, writing the text) is not in it either`);
if (SPLIT) {
    console.log(`the tables      ${line('tables')}\nthe room        ${line('room')}\n  the baseline  ${ms(of('room') - of('few'))} of it\ntogether        ${ms(median(rest(loads.tables).map((t, k) => t + loads.room[k + 1])))}`);
    console.log(`first of all    ${ms(freshParts[0])} the tables, ${ms(freshParts[1])} the room, ${ms(freshWhole)} the whole (each way in a process of its own, medians of 3)`);
} else console.log(`first of all    ${ms(freshWhole)} the whole (in a process of its own, median of 3)`);
console.log(`the whole       ${line('whole')}`);
console.log(joined.text);
console.log(`the first run in this process${SMALL ? `, after ${path.basename(SMALL)} was loaded` : ''}:\n${alone.text.split('\n').filter(l => l.includes('worst')).map(l => l.replace(', worst: ', ':')).join('\n')}`);
for (const [how, rooms] of Object.entries(backs)) for (const [k, all] of rooms.entries()) {
    const grew = all.at(-1).map(r => r[1]);
    console.log(`${how}, the ${['first', 'second'][k]} room's first ${BACKS} rollbacks of ${BACK} ticks: ${Array.from({ length: BACKS }, (_, i) => ms(median(rest(all).map(r => r[i][0])))).join(', ')}; memory grew by ${grew.map(g => mib(g)).join(', ')}`);
}
console.log(`bytes: the bundle ${mib(Buffer.byteLength(text))}, of it the room ${mib(Buffer.byteLength(room))}, of that the baseline ${mib(told.bytes)}`);
for (const [how, u] of Object.entries(used)) console.log(`memory, ${how}: ${u.tables ? `${mib(u.tables)} with the tables, ` : ''}${mib(u['0 loaded'])} with a room, ${mib(u['0 played'])} after its rollbacks, ${mib(u['1 loaded'])} with a second loaded beside it, ${mib(u['1 played'])} after those of that one; it is never given back`);
if (!alone.ends || !joined.ends) { console.error(`load_time: a joiner did not catch up within the ${TICKS} ticks of ${path.basename(START)}`); process.exit(1); }
