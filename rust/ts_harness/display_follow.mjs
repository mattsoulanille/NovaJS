#!/usr/bin/env node
// What a display holds depends on the room alone, not on when this peer went back, freed something, or had another room before:
//   node ts_harness/display_follow.mjs <sim_wasm.wasm (features bridge)> <bundle.json> <inputs.json> [<bundle.json> <inputs.json> ...] [--ticks 1500]
// Each room twice, a message a tick. One is loaded whole and only played. The other comes after another room (or itself) on its engine that was told and left in the middle of a tick, on tables of its own
// (load_tables, load_room), goes back seven ticks and on again every 50, frees what nobody names every ten, with all that is free in the memory written over each time, and is offered a log that is refused. After every tick
// both displays must hold the same, and at the end what one that starts now is told. Exit code 1: they do not, or no room went back and freed something. (By Fable, the reviewer of round 14, who found so that
// a pilot's MultiplayerData was told only once something had been freed. display_texts.mjs compares with TS.)
import fs from 'node:fs';
import { roomText, tablesText } from './bundle_text.mjs';
import { Display, hasBridge, overwrite } from './display.mjs';
import { draws } from './late_room.mjs';
import { loadWasmEngine } from './wasm_engine.mjs';

const args = process.argv.slice(2), i = args.indexOf('--ticks'), TICKS = i < 0 ? 1500 : Number(args.splice(i, 2)[1]), [wasmPath, ...files] = args;
if (!files.length || files.length % 2) { console.error('usage: see the head of display_follow.mjs'); process.exit(2); }
const wasm = fs.readFileSync(wasmPath);
if (!hasBridge(wasm)) { console.log('DISPLAY FOLLOW NOT CHECKED: this wasm has no bridge'); process.exit(2); }
const rooms = [];
for (let k = 0; k < files.length; k += 2) rooms.push({ file: files[k], whole: fs.readFileSync(files[k], 'utf8'), inputs: fs.readFileSync(files[k + 1], 'utf8') });

const text = v => JSON.stringify(v, (_, x) => x === undefined ? '@undef' : typeof x === 'number' && !Number.isFinite(x) ? 'no number' : x);
/** The first thing in which `b` is not `a`. */
function unlike(a, b) {
    for (const u of new Set([...a.entities.keys(), ...b.entities.keys()])) {
        const [ea, eb] = [a.entities.get(u), b.entities.get(u)];
        if (!ea || !eb) return `${u} is there in ${ea ? 'the first' : 'the second'} alone`;
        if (ea.name !== eb.name) return `${u} is called ${ea.name} and ${eb.name}`;
        for (const c of new Set([...ea.components.keys(), ...eb.components.keys()])) {
            const [ta, tb] = [ea, eb].map(e => e.components.has(c) ? text(e.components.get(c)) : 'nothing');
            if (ta !== tb) return `${u} ${c}: ${ta.slice(0, 300)} and ${tb.slice(0, 300)}`;
        }
    }
    if (text([...a.shots.data]) !== text([...b.shots.data]) || `${a.shots.weaponIds}` !== `${b.shots.weaponIds}`) return 'the shots';
}
/** A log that is refused at its end, whose names nobody else has: what it brought into the room's tables goes again. */
function refusedLog(inputs) {
    const log = JSON.parse(inputs), named = n => `nobody ${n} ${'x'.repeat(40)}`;
    if (!log.records?.length) return;
    // (The last has no `inputs`.)
    log.records.push({ tick: 1e9, peerId: 'somebody new', seq: 0, inputs: [1, 2, 3].map(n => ({ kind: 'setTarget', target: named(n) })) }, { tick: 1e9 + 1, peerId: 'somebody new', seq: 1 });
    return JSON.stringify(log);
}

const problems = [], sum = { backs: 0, freed: 0, refused: 0, ticks: 0 };
for (const [n, { file, whole, inputs }] of rooms.entries()) {
    const bundle = JSON.parse(whole), before = rooms[(n + 1) % rooms.length], ticks = Math.min(JSON.parse(inputs).frames.length, TICKS), rand = draws(n + 1);
    const plain = await loadWasmEngine(wasm), other = await loadWasmEngine(wasm), x = other.exports;
    plain.loadBundle(whole);
    plain.loadInputs(inputs);
    other.loadBundle(before.whole);
    other.loadInputs(before.inputs);
    const early = new Display(other);
    for (let k = 0; k < Math.min(120, JSON.parse(before.inputs).frames.length); k++) { other.applyRecorded(k); if (k < 119) other.step(); early.tell(); }
    other.loadTables(tablesText(bundle));
    other.loadRoom(roomText(bundle));
    other.loadInputs(inputs);
    const a = new Display(plain), b = new Display(other), bad = refusedLog(inputs), churn = () => overwrite(x, 3000, m => Math.floor(rand() * m));
    const tick = k => { other.call('snapshot', k % 64); other.applyRecorded(k); other.step(); };
    let wrong, had = '';
    const look = when => { const d = unlike(a, b); if (d) wrong ??= `${when}: the room that was only played, and the other: ${d}`; };
    a.tell(); b.tell(); look('at the load');
    for (let k = 0; k < ticks && !wrong; k++) {
        plain.applyRecorded(k); plain.step(); a.tell();
        tick(k); b.tell();
        look(`after tick ${k + 1}`);
        if (k % 50 === 48) {
            other.call('restore', (k - 7) % 64);
            for (let j = k - 7; j <= k; j++) tick(j);
            churn(); b.tell(); sum.backs++;
        } else if (k % 10 === 9 && k % 50 < 42) {
            other.call('forget_unused', (k - 9) % 64);
            churn();
            const has = other.inUse();
            if (had && has !== had) sum.freed++;
            had = has;
            if (bad && k % 100 === 19) { try { other.loadInputs(bad); wrong = 'the log that is to be refused was taken'; } catch { sum.refused++; } churn(); }
            b.tell();
        }
        look(`after tick ${k + 1} (gone back ${sum.backs} times in all)`);
        if (plain.exports.digest() !== x.digest()) wrong ??= `after tick ${k + 1}: the rooms differ`;
    }
    x.bridge_reset();
    const now = new Display(other);
    now.tell();
    const d = unlike(now, b);
    if (d) wrong ??= `at the end: a display that starts now, and the one that was there: ${d}`;
    if (wrong) problems.push(`${file}: ${wrong}`);
    sum.ticks += ticks;
}
problems.forEach(p => console.log(`DISPLAY FOLLOW MISMATCH: ${p}`));
if (problems.length) process.exit(1);
console.log(`DISPLAY FOLLOW OK: ${rooms.length} rooms, ${sum.ticks} ticks, ${sum.backs} times back, ${sum.freed} times something else in use after a freeing, ${sum.refused} logs refused`);
if (!sum.backs || !sum.freed) { console.log('DISPLAY FOLLOW: no room went back, or nothing was freed'); process.exit(1); }
