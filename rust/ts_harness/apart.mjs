#!/usr/bin/env node
// A bundle in two texts, its tables and its room (sim::scene::load_tables, load_room), is what it is as a whole:
//   node ts_harness/apart.mjs <nova_sim> <sim_wasm.wasm> <bundle.json> <inputs.json> [<bundle.json> <inputs.json> ...]
// (More rooms: of the same data, as a scene's baselines are.) Compared are the state as loaded, with all its numbers; state, digest
// and dropped inputs at every tick; the state at the end; and with a build for rooms the first message to the display. In wasm all
// the rooms are loaded in ONE instance, on the tables of the first: one after the other; then the first again, for its first 300 ticks, after
// each of these: a room refused at its first check, one refused for an entity, tables refused at once and late, a whole bundle, a room that ended
// within a rollback. Natively (`nova_sim apart`) likewise, and in turns. Exit code 1 if anything differs.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { plainText, roomText, tablesText } from './bundle_text.mjs';
import { loadWasmEngine } from './wasm_engine.mjs';

const [native, wasmPath, ...files] = process.argv.slice(2);
if (files.length < 2 || files.length % 2) { console.error('usage: see the head of apart.mjs'); process.exit(2); }
const inNative = new Promise(done => {
    const child = spawn(native, ['apart', ...files], { stdio: ['ignore', 'pipe', 'pipe'] }), out = [];
    for (const s of [child.stdout, child.stderr]) s.on('data', d => out.push(d));
    child.on('close', status => done([status, Buffer.concat(out).toString()]));
});
const wasm = fs.readFileSync(wasmPath), read = f => fs.readFileSync(f, 'utf8');

/** What the engine's room does, for `most` ticks. */
function play(eng, inputs, most = Infinity) {
    const x = eng.exports, p = { loaded: eng.stateText(), frame: firstFrame(x), ticks: [], end: undefined };
    eng.loadInputs(inputs);
    const n = JSON.parse(inputs).frames.length;
    for (let t = 0; t < Math.min(n, most); t++) {
        eng.applyRecorded(t);
        const dropped = JSON.stringify(eng.dropped());
        eng.step();
        p.ticks.push(`${x.state_hash()} ${x.digest()} ${dropped}`);
    }
    if (n <= most) p.end = eng.stateText();
    return p;
}
/** What the display is told first: its strings, in their order. (All else in the message are numbers of the state, and addresses.) */
function firstFrame(x) {
    if (!x.bridge_encode) return undefined;
    const out = x.bridge_encode() >>> 2;
    if (!out) throw new Error('bridge_encode gave no message');
    const m = new Uint32Array(x.memory.buffer), [at, n] = m.slice(out + 6, out + 8);
    return Array.from({ length: n }, (_, k) => {
        const [p, l] = m.subarray((at >>> 2) + 2 * k);
        return new TextDecoder().decode(new Uint8Array(x.memory.buffer, p, l));
    }).join('\n');
}
/** Where `p` is not `want`. */
function unlike(p, want) {
    if (p.loaded !== want.loaded) {
        const [a, b] = [p, want].map(x => x.loaded.split('\n')), k = a.findIndex((l, i) => l !== b[i]);
        return `as it was loaded: ${a[k]} for ${b[k]}`;
    }
    if (p.frame !== want.frame) return 'in what the display is told first';
    const t = p.ticks.findIndex((d, i) => d !== want.ticks[i]);
    if (t >= 0) return `at tick ${t + 1}`;
    return p.end !== undefined && p.end !== want.end || p.end === undefined && p.ticks.length === want.ticks.length ? 'at the end' : undefined;
}

const rooms = [];
for (let i = 0; i < files.length; i += 2) {
    const whole = read(files[i]), inputs = read(files[i + 1]), bundle = JSON.parse(whole), eng = await loadWasmEngine(wasm);
    eng.loadBundle(whole);
    rooms.push({ bundle, whole, inputs, room: roomText(bundle), want: play(eng, inputs) });
}
const [first] = rooms, eng = await loadWasmEngine(wasm), problems = [];
const check = (what, r, most) => {
    eng.loadRoom(r.room);
    const why = unlike(play(eng, r.inputs, most), r.want);
    if (why) problems.push(`${what}: unlike the whole bundle ${why}`);
};
const refuses = (what, load, text, says) => {
    try { eng[load](text); } catch (e) {
        if (!e.message.includes(says)) problems.push(`${what}: refused, but ${e.message}`);
        return;
    }
    problems.push(`${what} is taken`);
};
const changed = (text, change) => { const v = JSON.parse(text); change(v); return plainText(v); };
const tables = tablesText(first.bundle);
refuses('a room before there are tables', 'loadRoom', first.room, 'no tables');
eng.loadTables(tables);
rooms.forEach((r, k) => check(`room ${k + 1}`, r));

const again = what => check(`the first room after ${what}`, first, 300);
if (rooms.length > 1) again('the others');
refuses('a room of other data', 'loadRoom', changed(first.room, r => { r.dataId = 'another'; }), 'of the data "another"');
again('one of other data');
const bad = changed(first.room, r => {
    const e = (r.genesis ?? r.baseline).entities[0];
    if (Array.isArray(e?.components)) e.components.push(['NoSuchComponent', 1, 'wire']); else if (e) e.components.NoSuchComponent = 1;
});
if (bad !== first.room) {
    refuses('a room with a component that nobody knows', 'loadRoom', bad, 'NoSuchComponent');
    again('one that was refused for an entity');
}
// (Of these the instance keeps nothing: the room is loaded on the tables that were there.)
refuses('tables of nobody', 'loadTables', changed(tables, t => { delete t.dataId; }), 'has no dataId');
if (first.bundle.law?.junk) refuses('tables with a jünk of no name', 'loadTables', changed(tables, t => { t.dataId = 'another'; t.law.junk.push({}); }), 'law.junk.id');
eng.loadBundle(first.whole);
again('refused tables and a whole bundle');
{
    eng.loadRoom(first.room);
    eng.loadInputs(first.inputs);
    const n = first.want.ticks.length, mid = n >> 1, to = (a, b) => { for (let t = a; t < Math.min(b, n); t++) { eng.applyRecorded(t); eng.step(); } };
    to(0, mid);
    eng.call('snapshot', 0);
    to(mid, mid + 20);
    eng.call('restore', 0);
    to(mid, mid + 7);
    if (mid + 7 < n) eng.applyRecorded(mid + 7);
    again('one that ended within a rollback');
}
for (const p of problems) console.log(`APART MISMATCH (wasm): ${p}`);
if (!problems.length) console.log(`APART OK (wasm): ${rooms.length} rooms in one instance, on one set of tables, each as its whole bundle in an instance of its own${first.want.frame === undefined ? '' : ', to the display too'}`);
const [status, said] = await inNative;
process.stdout.write(said);
process.exit(status || problems.length ? 1 : 0);
