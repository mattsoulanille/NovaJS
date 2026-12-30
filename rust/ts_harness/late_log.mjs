#!/usr/bin/env node
// The log as a client gets it: node ts_harness/late_log.mjs <sim_wasm.wasm> <dir>... [--seed N] [--jobs N] [--maxdelay 20] [--late 0.25] [--trim] [--keep]
//   <dir>: bundle.json and inputs.json of a scene (record_inputs.mjs, run_scene.mjs)
// A share `late` of the records comes up to `maxdelay` ticks after its tick. With each that comes the log is loaded again, and the
// room goes back to before the first new one and on. Now and then it goes back to a tick that no record can come for any
// more: the state there must be that of a room that had the whole log from the start, and what became of the inputs too. There it also frees
// what is unused (`forget_unused`; --keep: never): so everything that a late record names must still be there, or come again.
// --trim: later logs leave out what is before the tick that was freed at. (Else what is TAIL ticks before it.)
// Every other check loads a log once, and whole.
import { command, draws, each, recorded } from './late_room.mjs';

const RING = 64, TAIL = 400;
const run = command({ maxdelay: 20, late: 0.25, trim: false, keep: false });
const { maxdelay, late, trim, keep, seed } = run.opts;
if (maxdelay > RING - 4) throw new Error(`no more than ${RING - 4} ticks late`);

/** The first line of the state `a` that `b` has not, with some before it. */
const unlike = (a, b) => {
    const [x, y] = [a, b].map(t => t.split('\n')), k = x.findIndex((l, i) => l !== y[i]);
    return k < 0 ? 'none' : `${x.slice(Math.max(0, k - 6), k + 1).map(l => l.trim()).join(' ')}, instead of ${y[k]?.trim()}`;
};

await each(run, async dir => {
    const { records, ticks, engine } = recorded(run.wasm, dir), rand = draws(seed * 40503 + 17);
    if (!records.length) return `LATE LOG OK: ${dir} has no record that could come late`;
    // The frames to go back to, once nothing before them can change.
    const looks = new Set(Array.from({ length: ticks }, (_, t) => t).filter(t => t && rand() < 0.08)).add(ticks);
    const a = await engine(records), want = new Map(), became = [];
    for (let t = 0; t < ticks; t++) {
        became.push(a.tick(t));
        if (looks.has(t + 1)) want.set(t + 1, a.seen(t + 1));
    }
    const comes = records.map(r => r.tick + (rand() < late ? 1 + Math.floor(rand() * maxdelay) : 0));
    const final = Array(ticks).fill(-1); // from when on a tick has all its records, and those before it theirs
    records.forEach((r, i) => { if (r.tick < ticks) final[r.tick] = Math.max(final[r.tick], comes[i]); });
    for (let t = 1; t < ticks; t++) final[t] = Math.max(final[t], final[t - 1]);

    const here = i => comes[i] <= now, b = await engine([]), slots = Array(RING).fill(-1);
    let now = 0, confirmed = 0, logs = 0, checks = 0, frees = 0;
    const back = t => {
        if (slots[t % RING] !== t) throw new Error(`the driver has no snapshot of ${t}`);
        b.call('restore', t % RING);
    };
    const tick = t => {
        b.call('snapshot', t % RING);
        slots[t % RING] = t;
        const got = b.tick(t);
        if (final[t] <= now && got !== became[t]) throw new Error(`tick ${t}, played at ${now}: its inputs gave ${got}, with the whole log ${became[t]}`);
    };
    const compare = async t => {
        const got = b.seen(t), bad = Object.keys(got).filter(k => got[k] !== want.get(t)[k]);
        checks++;
        if (!bad.length) return;
        const s = await engine(records);
        for (let i = 0; i < t; i++) s.tick(i);
        throw new Error(`frame ${t}, at ${now}: another ${bad.join(', ')} than with the whole log; ${unlike(b.stateByName(), s.stateByName())}`);
    };
    // (At the end the last ones come.)
    for (; now < ticks + maxdelay; now++) {
        const fresh = records.filter((_, i) => comes[i] === now), at = Math.min(now, ticks);
        if (fresh.length) {
            b.load(records.filter((r, i) => here(i) && r.tick >= confirmed - (trim ? 0 : TAIL)));
            logs++;
            const from = Math.min(...fresh.map(r => r.tick));
            if (from < at) {
                back(from);
                for (let t = from; t < at; t++) tick(t);
            }
        }
        if (now < ticks) tick(now);
        const settled = now - maxdelay;
        if (settled < ticks && looks.has(settled)) {
            back(settled);
            await compare(settled);
            if (!keep && rand() < 0.6) {
                b.call('forget_unused', settled % RING);
                confirmed = settled;
                frees++;
            }
            for (let t = settled; t < Math.min(now + 1, ticks); t++) tick(t);
        }
    }
    await compare(ticks);
    return `LATE LOG OK: ${dir}, seed ${seed}: ${records.filter((r, i) => comes[i] > r.tick).length} of ${records.length} records late, ${logs} logs, `
        + `${checks} frames compared, freed ${frees} times`;
});
