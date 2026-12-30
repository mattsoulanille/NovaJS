#!/usr/bin/env node
// How high the memory of an engine goes that is kept from room to room (DESIGN_FIRST_RUN.md, "The worker is kept"):
//   node ts_harness/keep_memory.mjs <sim_wasm.wasm> <start> <another start> [--ring 360] [--loads 6]
// The starts are load_time.mjs's, with one set of tables. The rooms come by turns, each played until its ring is full of its last states, and then the next is loaded in its place:
//   beside     while the old room and its ring are there, as it is now
//   given up   the old ring first: a snapshot of now, and forget_unused on it. The old room can then not go back any more, so if the new one is refused, it goes
//              on only as long as no record comes for an earlier tick; else it needs a resync
// Told after each step in MiB; wasm gives none back, so each is the highest until then. Memory does not depend on how busy the machine is.
// Before the first change a damaged room is tried (refused late, so it takes the memory of a whole load: told on a line of its own), and the old one must go on as if
// nothing had been. Exit code 1 if it does not.
import fs from 'node:fs';
import { roomText, tablesText } from './bundle_text.mjs';
import { loadWasmEngine } from './wasm_engine.mjs';

const args = process.argv.slice(2), option = (name, or) => { const i = args.indexOf(name); return Number(i < 0 ? or : args.splice(i, 2)[1]); };
const RING = option('--ring', 360), LOADS = option('--loads', 6), [wasmPath, ...starts] = args;
if (starts.length !== 2 || !(RING >= 1 && RING < 512) || !(LOADS >= 1)) { console.error('usage: see the head of keep_memory.mjs'); process.exit(2); }
const wasm = await WebAssembly.compile(fs.readFileSync(wasmPath));
const rooms = starts.map(s => {
    const bundle = JSON.parse(fs.readFileSync(`${s}.bundle.json`, 'utf8')), inputs = fs.readFileSync(`${s}.inputs.json`, 'utf8');
    return { tables: tablesText(bundle), room: roomText(bundle), inputs, ticks: JSON.parse(inputs).frames.length };
});
if (rooms.some(r => r.ticks <= RING)) { console.error(`keep_memory: a room has no more ticks than the ring has slots (${RING})`); process.exit(2); }
if (rooms[0].tables !== rooms[1].tables) { console.error('keep_memory: the two starts are not of one set of tables'); process.exit(2); }
/** Refused late: one of its entities is there twice. */
const damaged = room => { const b = JSON.parse(room), { entities } = b.baseline ?? b.genesis; entities.push(entities[0]); return JSON.stringify(b); };
const must = (what, ok) => { if (!ok) { console.error(`keep_memory: ${what}`); process.exit(1); } };

for (const giveUp of [false, true]) {
    const e = await loadWasmEngine(wasm), x = e.exports, mib = () => (x.memory.buffer.byteLength / 2 ** 20).toFixed(1), said = [];
    const tick = t => { e.call('snapshot', t % RING); e.applyRecorded(t); e.step(); };
    e.loadTables(rooms[0].tables);
    said.push(`the tables ${mib()}`);
    for (let k = 0; k <= LOADS; k++) {
        const { room, inputs, ticks } = rooms[k % 2];
        e.loadRoom(room);
        e.loadInputs(inputs);
        const loaded = mib();
        for (let t = 0; t < ticks - 1; t++) tick(t);
        said.push(`${k ? `change ${k}` : 'the first room'}: loaded ${loaded}, its ring full ${mib()}`);
        if (k === LOADS) break;
        const giveRingUp = () => { e.call('snapshot', RING); e.call('forget_unused', RING); };
        if (giveUp) giveRingUp();
        if (k === 0) {
            const was = x.digest();
            let why;
            try { e.loadRoom(damaged(rooms[1].room)); } catch (error) { why = error.message; }
            must('a damaged room was taken', why);
            must('the old room is another after a room was refused', x.digest() === was);
            let back = true;
            try { e.call('restore', (ticks - 2) % RING); } catch { back = false; }
            must(giveUp ? 'the ring was not given up' : 'the old room cannot go back after a room was refused', back === !giveUp);
            e.applyRecorded(ticks - (back ? 2 : 1));
            e.step();
            if (back) { e.applyRecorded(ticks - 1); e.step(); }
            said.push(`(refused as it should be, the old room went on: ${(x.digest() >>> 0).toString(16)}, ${mib()})`);
            if (giveUp) giveRingUp();
        }
    }
    console.log(`${giveUp ? 'the old ring given up first' : 'the new room beside the old ring'}, MiB:\n  ${said.join('\n  ')}`);
}
