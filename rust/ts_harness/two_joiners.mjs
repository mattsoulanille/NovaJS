#!/usr/bin/env node
// Two late joiners of one room, from baselines of different ticks (DESIGN_BASELINE.md 6.2): node ts_harness/two_joiners.mjs <sim_wasm.wasm> <start> <later start>... [--seed N] [--late 0.5]
//   [--maxdelay 20]
// The starts are of one room, as replay_rooms.mjs --keep leaves them: `<scratch>/<room>_<tick>_<tick>` with .bundle.json and .inputs.json. (scene_baselines.mjs --at 100,200)
// The first plays; a share of the records comes late, to each of them at a time of its own, and it goes back for them. Each other one joins when its baseline is
// settled, in the middle of a tick in which the first goes back: at a tick that it has gone back past, before it is through. The joiner has the records that have come to it by then,
// catches up, and goes back for the rest. Every tick that is final for all must then have one digest, and at a dozen of them, spread over all and the last with them, the whole state is the
// same by names (plain_state.mjs, which names what may look otherwise and is the same; how often it did is told: LET PASS), as it is a tick after each joiner's baseline. That something came late, that the first went back, and that somebody joined while it did is counted, and none of it may be 0: if no record of the room is late
// enough in it for that, the comparison ends with 3 and not with 0.
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { plainText } from './bundle_text.mjs';
import { draws } from './late_room.mjs';
import { differs } from './plain_state.mjs';
import { loadWasmEngine } from './wasm_engine.mjs';

const args = process.argv.slice(2), option = (name, or) => { const i = args.indexOf(name); return i < 0 ? or : Number(args.splice(i, 2)[1]); };
const SEED = option('--seed', 1), LATE = option('--late', 0.5), DELAY = option('--maxdelay', 20), [WASM, ...STARTS] = args, RING = 64;
if (STARTS.length < 2 || !(LATE >= 0) || !(DELAY >= 2 && DELAY < RING - 4)) { console.error('usage: two_joiners.mjs <sim_wasm.wasm> <start> <later start>... [--seed N] [--late share] [--maxdelay ticks]'); process.exit(2); }
/** The room's tick that a start is of: a baseline's, or a genesis's (survey.mjs), whose engine has been there from the start. */
const startOf = b => b.baseline ? b.baseline.tick : b.genesis.time.frame;
const wasm = fs.readFileSync(WASM), rand = draws(SEED * 7919 + 3), sha = t => createHash('sha1').update(t).digest('hex').slice(0, 12);

/** A peer that has the baseline of `start`. Ticks are the room's: its baseline is of `from`, and its log counts from there. `lateFrom`: one record at least comes late to it, at this tick or later, if there is one that can. */
async function peer(start, lateFrom) {
    const [bundle, inputs] = ['bundle', 'inputs'].map(f => fs.readFileSync(`${start}.${f}.json`, 'utf8')), log = JSON.parse(inputs), from = startOf(JSON.parse(bundle)), end = from + log.frames.length;
    const comes = (log.records ?? []).map(r => r.tick + from + (rand() < LATE ? 2 + Math.floor(rand() * (DELAY - 1)) : 0)), slots = [], e = await loadWasmEngine(wasm);
    // (One tick late is in time: the clock is ahead by that. `can`: those that can come late so far in.)
    const can = lateFrom === undefined ? [] : (log.records ?? []).map((r, i) => [i, r.tick + from]).filter(([, t]) => t + DELAY >= lateFrom);
    if (can.length && !comes.some((c, i) => c >= lateFrom && c > log.records[i].tick + from)) {
        const [i, t] = can[Math.floor(rand() * can.length)];
        comes[i] = Math.max(lateFrom, t + 2) + Math.floor(rand() * (t + DELAY - Math.max(lateFrom, t + 2) + 1));
    }
    let at = from, known = -1, backs = 0, begun;
    const look = (t, whole) => [sha(e.digestLine(t)), whole ? e.stateByName() : undefined];
    const system = JSON.parse(bundle).system;
    // (Not JSON.stringify, which makes 0 of -0. Each record's text is made once.)
    const { records = [], ...rest } = log, written = records.map(plainText), head = plainText(rest).slice(0, -1);
    const load = now => { e.loadInputs(`${head},"records":[${written.filter((_, i) => comes[i] <= now).join()}]}`); known = now; };
    const step = () => { e.call('snapshot', at % RING); slots[at % RING] = at; e.applyRecorded(at - from); e.step(); at++; if (at === from + 1) begun = look(at, true); };
    return {
        start, from, end, system, could: can.length > 0, late: comes.filter((c, i) => c > log.records[i].tick + from).length, records: comes.length, backs: () => backs,
        /** The clock's ticks at which it goes back. */
        returns: new Set(comes.filter((c, i) => c > log.records[i].tick + from)),
        /** The clock is at `now`: what has come is applied, going back for it. `midway` is run once it has gone back, before it plays on; whether it went back. */
        async goOn(now, midway) {
            if (known < 0) { e.loadBundle(bundle); load(now); }
            const first = Math.min(...log.records.filter((_, i) => comes[i] > known && comes[i] <= now).map(r => r.tick + from));
            if (now > known) load(now);
            const back = first < at;
            if (back) {
                if (slots[first % RING] !== first) throw new Error(`${start}: no snapshot of ${first} at ${now}`);
                e.call('restore', first % RING);
                at = first;
                backs++;
                await midway?.();
            }
            while (at < Math.min(now, end)) step();
            return back;
        },
        /** The same of the tick after its baseline, with the records that it has. */
        begun: () => begun,
        /** Its digest at `t`, a tick that no record can change any more, and with `whole` its state. */
        finalAt(t, whole) {
            if (t === at) return look(t, whole);
            if (slots[t % RING] !== t) throw new Error(`${start}: no snapshot of ${t}`);
            e.call('snapshot', RING); // (Where it is.)
            e.call('restore', t % RING);
            const d = look(t, whole);
            e.call('restore', RING);
            return d;
        },
    };
}

const tickOf = s => startOf(JSON.parse(fs.readFileSync(`${s}.bundle.json`, 'utf8'))), waiting = [];
for (const [k, s] of STARTS.map(s => [tickOf(s), s]).sort((a, b) => a[0] - b[0]).map(x => x[1]).entries()) waiting.push(await peer(s, k ? undefined : STARTS.map(tickOf).sort((a, b) => a - b)[1] + DELAY));
const [one] = waiting, END = one.end, here = [waiting.shift()], joined = [];
if (waiting.some(p => p.end !== END)) throw new Error('these are not starts of one room');
let compared = 0, within = 0, firsts = 0;
const used = new Map();
const spread = new Set(Array.from({ length: 12 }, (_, k) => END - Math.floor(k * (END - waiting[0].from - 1) / 12))), wholes = [];
/** That those `there` have one state at `t`; `all`: [digest, state] of each. */
function alike(t, there, all) {
    for (const [i, [digest, state]] of all.entries()) {
        const what = i && differs({ digest: all[0][0], state: all[0][1] }, { digest, state }, one.system, used);
        if (what) throw new Error(`seed ${SEED}, tick ${t}: the joiner of ${there[i].from} has another state than the first: ${what}`);
    }
}
for (let now = one.from; now <= END + DELAY; now++) {
    // (A baseline is of a tick that is final. Who finds nobody going back for a while joins anyhow, and it is told; but the first of them waits, if there is a return to come and nobody has joined in one.)
    const joins = waiting.filter(p => now >= p.from + DELAY), join = async (p, midway) => { waiting.splice(waiting.indexOf(p), 1); await p.goOn(now); here.push(p); joined.push(`${p.from} at ${now}${midway ? ', the first going back' : ''}`); within += !!midway; };
    const later = !within && [...one.returns].some(t => t > now);
    await here[0].goOn(now, async () => { for (const p of joins) await join(p, true); });
    for (const p of joins) if (waiting.includes(p) && !(later && p === waiting[0]) && (now >= p.from + 3 * DELAY || now >= END)) await join(p, false);
    for (const p of here.slice(1)) await p.goOn(now);
    // (A tick after its baseline, when it has worked out what no baseline has. The first's state of then is taken as soon as it is final, for whoever joins late.)
    for (const p of [...waiting, ...here.slice(1)]) {
        const t = p.from + 1;
        if (t === now - DELAY && t <= END) p.theirs = one.finalAt(t, true);
        if (!p.theirs || !here.includes(p)) continue;
        const all = [p.theirs, p.begun()];
        if (all[0][0] !== all[1][0]) throw new Error(`seed ${SEED}, tick ${t}: the joiner of ${p.from} has ${all[1][0]}, the first ${all[0][0]}`);
        alike(t, [one, p], all);
        p.theirs = undefined;
        firsts++;
    }
    const final = Math.min(now - DELAY, END), there = here.filter(p => p.from < final);
    if (there.length < 2) continue;
    const all = there.map(p => p.finalAt(final, spread.has(final)));
    if (new Set(all.map(a => a[0])).size > 1) throw new Error(`seed ${SEED}, tick ${final}, at ${now}: ${there.map((p, i) => `the joiner of ${p.from} has ${all[i][0]}`).join(', ')}`);
    compared++;
    if (!spread.delete(final)) continue;
    alike(final, there, all);
    wholes.push(`${final} (${all[0][1].split('\n').length} lines)`);
}
const late = here.reduce((n, p) => n + p.late, 0), backs = here.reduce((n, p) => n + p.backs(), 0), told = `seed ${SEED}: from ${here.map(p => p.from).join(', ')}, joined: ${joined.join('; ')}. ${compared} ticks with one digest, `
    + `${wholes.length} with one state: ${wholes.join(', ')}; ${firsts} joiners in the first's state a tick after their baselines. ${late} records late, ${backs} rollbacks, ${within} joins within one. ` + here.map(p => `${p.from}: ${p.late} of ${p.records} records late, back ${p.backs()} times`).join('; ');
console.log(`LET PASS ${JSON.stringify(Object.fromEntries(used))}`);
if (!compared || !wholes.some(w => w.startsWith(`${END} `))) { console.error(`Error: nothing was compared, ${told}`); process.exit(1); }
if (!late || !backs || !within) { console.error(`${one.could ? 'Error: nobody joined within a rollback' : 'NOTHING LATE'}, ${told}`); process.exit(one.could ? 1 : 3); }
console.log(`TWO JOINERS OK, ${told}`);
process.exit(0);
