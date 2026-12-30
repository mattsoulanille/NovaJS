#!/usr/bin/env node
// A display that hears nothing for a while, as that of a window in the background, in a room whose log grows as it does in play:
//   node ts_harness/display_gap.mjs <sim_wasm.wasm (features bridge)> <dir with bundle.json, inputs.json> [<dir> ...] [--gap 110,210] [--seed 1] [--ticks 700]
// Each room twice. One engine has the whole log from the start, frees nothing and tells its display every tick. The other is given the records only as their ticks come, and none again that are settled, as a client's log is; it frees every few ticks all
// that nobody names (so a name that comes later may get the number, and the place in memory, of one that is gone), goes back now and then, and has times without a message: that of --gap, or up to
// 300 ticks drawn from the seed. At every message both displays must hold the same. Told besides: how many entities had gone and were back between two messages, and how many came with the uuid
// of nobody who was there but the number of a name that had been freed. Exit code 1: they differ.
import fs from 'node:fs';
import { Display } from './display.mjs';
import { draws } from './late_room.mjs';
import { loadWasmEngine } from './wasm_engine.mjs';

const args = process.argv.slice(2), opt = (n, d) => { const i = args.indexOf(n); return i < 0 ? d : args.splice(i, 2)[1]; };
const GAP = opt('--gap')?.split(',').map(Number), SEED = Number(opt('--seed', 1)), TICKS = Number(opt('--ticks', 700)), [wasmPath, ...dirs] = args, RING = 64;
if (!dirs.length) { console.error('usage: see the head of display_gap.mjs'); process.exit(2); }
const wasm = await WebAssembly.compile(fs.readFileSync(wasmPath)), sum = { ticks: 0, gaps: 0, backs: 0, freed: 0, again: 0 }, problems = [];
const text = v => JSON.stringify(v, (_, x) => x === undefined ? '@undef' : typeof x === 'number' && !Number.isFinite(x) ? 'no number' : x);
/** The first thing in which `b` is not `a`. */
function unlike(a, b) {
    for (const u of new Set([...a.entities.keys(), ...b.entities.keys()])) {
        const [ea, eb] = [a.entities.get(u), b.entities.get(u)];
        if (!ea || !eb) return `${u} is in ${ea ? 'the first' : 'the second'} alone`;
        if (ea.name !== eb.name) return `${u} is called ${ea.name} and ${eb.name}`;
        for (const c of new Set([...ea.components.keys(), ...eb.components.keys()])) {
            const [ta, tb] = [ea, eb].map(e => e.components.has(c) ? text(e.components.get(c)) : 'nothing');
            if (ta !== tb) return `${u} ${c}: ${ta.slice(0, 300)} and ${tb.slice(0, 300)}`;
        }
    }
    if (text([...a.shots.data]) !== text([...b.shots.data]) || `${a.shots.weaponIds}` !== `${b.shots.weaponIds}`) return 'the shots';
}
for (const [n, dir] of dirs.entries()) {
    const bundle = fs.readFileSync(`${dir}/bundle.json`, 'utf8'), inputs = JSON.parse(fs.readFileSync(`${dir}/inputs.json`, 'utf8')), rand = draws(SEED * 1000 + n), int = (a, b) => a + Math.floor(rand() * (b - a + 1));
    const ticks = Math.min(TICKS, inputs.frames.length), records = inputs.records ?? [], plain = await loadWasmEngine(wasm), other = await loadWasmEngine(wasm), a = new Display(plain), b = new Display(other);
    // (`n` more than the tick to come, so that a record is there before it is due.)
    const upTo = t => JSON.stringify({ ...inputs, records: records.filter(r => r.tick >= floor && r.tick <= t) });
    let have = -1, floor = 0;
    const grow = t => { const k = records.filter(r => r.tick <= t).length; if (k !== have) other.loadInputs(upTo(t)); have = k; };
    for (const e of [plain, other]) e.loadBundle(bundle);
    plain.loadInputs(JSON.stringify(inputs));
    grow(1);
    const play = (e, t) => { if (inputs.ships.length) e.applyFrame(inputs.frames[t]); e.exports.apply_player_records(t); e.step(); };
    const tick = t => { grow(t + 1); other.call('snapshot', t % RING); play(other, t); };
    let wrong, from = GAP ? GAP[0] : int(5, 120), to = GAP ? GAP[1] : from + int(2, 300), used = '';
    let ever = new Set();
    a.tell(); b.tell();
    for (let t = 0; t < ticks && !wrong; t++) {
        play(plain, t); a.tell(); tick(t); sum.ticks++;
        const quiet = t >= from && t < to, there = quiet && new Set(a.entities.keys());
        // (Those of the last message who are gone now: are they back at the next?)
        if (quiet) for (const u of b.entities.keys()) if (!there.has(u)) ever.add(u);
        if (t % 40 === 39 && t - 7 > floor) { other.call('restore', (t - 7) % RING); for (let u = t - 7; u <= t; u++) tick(u); sum.backs++; }
        if (t % 8 === 7 && t - 5 > floor) {
            floor = t - 5;
            other.call('forget_unused', floor % RING);
            const now = text(other.inUse());
            sum.freed += used !== '' && now !== used;
            used = now;
        }
        if (quiet) continue;
        b.tell();
        if (t >= to) {
            for (const u of ever) sum.again += b.entities.has(u);
            ever = new Set(); sum.gaps++;
            [from, to] = GAP ? [Infinity, Infinity] : (k => [k, k + int(2, 300)])(t + int(1, 60));
        }
        const d = unlike(a, b);
        if (d) wrong = `after tick ${t + 1}: the display that saw all, and the other: ${d}`;
        if (plain.exports.digest() !== other.exports.digest()) wrong ??= `after tick ${t + 1}: the rooms differ`;
    }
    if (wrong) problems.push(`${dir}: ${wrong}`);
}
problems.forEach(p => console.log(`DISPLAY GAP MISMATCH: ${p}`));
console.log(`DISPLAY GAP ${problems.length ? `${problems.length} of` : 'OK:'} ${dirs.length} rooms, ${sum.ticks} ticks, ${sum.gaps} times without a message, ${sum.again} entities gone and back in them, ${sum.backs} times back, ${sum.freed} times something else in use after a freeing`);
if (problems.length) process.exit(1);
if (!sum.gaps || !sum.freed) { console.log('DISPLAY GAP: no time without a message, or nothing was freed'); process.exit(1); }
