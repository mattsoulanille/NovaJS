#!/usr/bin/env node
// Rollbacks that overlap: node ts_harness/overlap_log.mjs <sim_wasm.wasm> <dir>... [--seed N] [--jobs N] [--maxdelay 40] [--looks 14] [--guess <file>]
//   <dir>: bundle.json and inputs.json. Every pilot has a line of its own, with a delay that wanders and stalls; what waited in a stall comes all at once. So records of several pilots come in one tick,
//   for different ticks gone by, and while a room is still playing one correction it may get the next. The log is given in the order things came, not in that of the ticks.
//   At `looks` moments, most of them right behind such a tick, the room must be as a new one that is given the log as it stands: also where that log lacks what is yet to come.
//   --guess: the log as it stands at one of those moments, {at, records: [their places in inputs.json]}, for TypeScript to play too (many_check.mjs).
import fs from 'node:fs';
import { draws, recorded } from './late_room.mjs';
const args = process.argv.slice(2), option = (n, or) => { const i = args.indexOf(n); return i < 0 ? or : args.splice(i, 2)[1]; };
const seed = Number(option('--seed', 1)), MAX = Number(option('--maxdelay', 40)), LOOKS = Number(option('--looks', 14)), GUESS = option('--guess'), [wasm, dir] = args, RING = 64;
const { records, ticks, engine } = recorded(wasm, dir), rand = draws(seed * 40507 + 11), int = (a, b) => a + Math.floor(rand() * (b - a + 1));
const lines = new Map();
/** When the record arrives here: in the order its peer sent them. */
const comes = records.map(x => {
    const l = lines.get(x.peerId) ?? lines.set(x.peerId, { lag: int(0, 12), stall: -1, last: 0 }).get(x.peerId);
    if (rand() < 0.25) l.lag = int(0, 25);
    if (rand() < 0.2) l.stall = Math.ceil((x.tick + int(3, 25)) / 5) * 5; // (stalls end on common ticks: several come at once)
    return l.last = Math.min(x.tick + MAX, Math.max(l.last, x.tick + (x.tick < l.stall ? l.stall - x.tick : l.lag)));
});
const b = await engine([]), slots = Array(RING).fill(-1), jumble = records.map((_, i) => seed % 2 ? rand() : -i);
let ties = 0; // (how often there are such)
// (Records of one tick that `applyInputRecords` cannot tell apart, of one peer and one seq, apply in the order of the log: another order is another game, in TS too. The relay sends
//  its log to everybody in one order, so those keep theirs: the relay's own, which have no seq, and what a scene gives the server.)
for (const same of Map.groupBy(records.keys(), i => JSON.stringify([records[i].tick, records[i].peerId ?? '', records[i].seq ?? -1])).values()) { if (same.length > 1) ties++; const drawn = same.map(i => jumble[i]).sort((x, y) => x - y); same.forEach((i, k) => { jumble[i] = drawn[k]; }); }
const order = records.map((_, i) => i).sort((x, y) => comes[x] - comes[y] || jumble[x] - jumble[y]);
const n = { rollbacks: 0, overlapped: 0, several: 0, looks: 0, partial: 0, ties }, bySeveral = [];
for (let now = 1; now < ticks + MAX; now++) { const f = records.filter((x, i) => comes[i] === now && x.tick < now); if (new Set(f.map(x => x.peerId)).size > 1 && new Set(f.map(x => x.tick)).size > 1) bySeveral.push(now); }
const looks = new Set([ticks + MAX]);
while (looks.size < Math.min(LOOKS, ticks / 2)) looks.add(bySeveral.length && rand() < 0.75 ? Math.min(bySeveral[int(0, bySeveral.length - 1)] + int(0, 1), ticks + MAX) : int(2, ticks));
const guessAt = [...looks].filter(t => t < ticks)[0];
const said = new Map(), tick = t => { b.call('snapshot', t % RING); slots[t % RING] = t; said.set(t, b.tick(t)); };
let corrected = [-1, -1];
for (let now = 0; now <= ticks + MAX; now++) {
    const at = Math.min(now, ticks), fresh = order.filter(i => comes[i] === now), late = fresh.filter(i => records[i].tick < at);
    if (fresh.length) b.load(order.filter(i => comes[i] <= now).map(i => records[i]));
    if (late.length) {
        const from = Math.min(...late.map(i => records[i].tick));
        n.rollbacks++; if (from < corrected[1] && now - corrected[2] < 10) n.overlapped++;
        if (new Set(late.map(i => records[i].peerId)).size > 1 && new Set(late.map(i => records[i].tick)).size > 1) n.several++;
        corrected = [from, at, now];
        if (slots[from % RING] !== from) throw new Error(`the driver has no snapshot of ${from} at ${now}`);
        b.call('restore', from % RING);
        for (let t = from; t < at; t++) tick(t);
    }
    if (looks.has(now)) {
        const log = order.filter(i => comes[i] <= now), s = await engine([...log].sort((x, y) => x - y).map(i => records[i])), got = b.seen(at); // (as the file has them: the room itself is given them in the order they came, a tick's too, and that must not matter)
        for (let t = 0; t < at; t++) { const w = s.tick(t); if (said.get(t) !== w) { console.log(`OVERLAP FAILED ${dir}, seed ${seed}: at ${now} the inputs of tick ${t} gave ${said.get(t)}, straight ${w}`); process.exit(1); } }
        const want = s.seen(at), bad = Object.keys(want).filter(k => got[k] !== want[k]);
        if (bad.length) {
            const [x, y] = [b.stateByName(), s.stateByName()].map(t => t.split('\n')), k = x.findIndex((l, i) => l !== y[i]);
            console.log(`OVERLAP FAILED ${dir}, seed ${seed}: frame ${at} at ${now}: another ${bad}; ${x.slice(Math.max(0, k - 6), k + 1).map(l => l.trim()).join(' ')}, not ${y[k]?.trim()}`); process.exit(1);
        }
        n.looks++; if (log.length < records.filter(x => x.tick < at).length) n.partial++;
        if (GUESS && now === guessAt) fs.writeFileSync(GUESS, JSON.stringify({ at, records: log.sort((x, y) => x - y) }));
    }
    if (now < ticks) tick(now);
}
console.log(`OVERLAP OK ${JSON.stringify(n)}`);
process.exit(0);
