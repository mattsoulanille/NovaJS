// A tick's records given when they are needed (`set_records`), against the whole log read at once (`load_inputs`):
//   node ts_harness/tick_records.mjs <sim_wasm.wasm> <dir with bundle.json and inputs.json>... [--seed 1] [--late 24] [--jobs 4]
// One engine has the log and plays it. The other starts without one, as in a game (rust_core.ts): each record comes up to --late ticks after its tick or
// before it, so the room is played without it first, goes back and plays on with it, tick by tick, each list given again only where it is another than
// the engine has. Now and then a list holds what is not true: records without some of their inputs, of another tick, twice, or none at all, for a while.
// So the engine reads the records in an order of its own, and some that are nobody's; every 100 ticks it forgets what only older ticks name. Every tick,
// as it is played for the last time, must be the first engine's: trace, digest, the state by name, and what was dropped.
import { command, draws, each, recorded } from './late_room.mjs';
import { plainText } from './bundle_text.mjs';

const RING = 64;
const run = command({ late: 24 });
await each(run, async dir => {
    const { opts: { seed, late } } = run, room = recorded(run.wasm, dir), rnd = draws(seed), int = n => Math.floor(rnd() * n);
    const byTick = new Map();
    for (const r of room.records) byTick.set(r.tick, [...byTick.get(r.tick) ?? [], r]);
    const truth = await room.engine(room.records);
    let at = -1, said_;

    const e = await room.engine([]), x = e.exports, has = new Map(), known = new Map();
    const ok = (what, no) => { if (no) throw new Error(`${what}: ${e.why()}`); };
    /** What becomes known when: at present tick `at`, the list of tick `t` is `list`. */
    const news = Array.from({ length: room.ticks + late + 1 }, () => []);
    const all = [...byTick].flatMap(([t, list]) => list.map(r => [t, r]));
    let compared = 0, lies = 0, late_ = 0, backs = 0, given = 0;
    for (const [t, list] of byTick) {
        let at = 0;
        list.forEach((_, k) => {
            at = Math.max(at, t + int(late + 8) - 8, 0);
            late_ += at > t;
            news[Math.min(at, news.length - 1)].push([t, list.slice(0, k + 1)]);
        });
        if (rnd() < 0.3) {
            // A lie of a while, over when the last of them is there.
            const [, other] = all[int(all.length)], lie = [
                () => [], () => list.slice(1), () => [...list, { ...other, tick: t }], () => list.map(r => ({ ...r, inputs: r.inputs.slice(0, int(r.inputs.length)) })),
            ][int(4)]();
            const from = Math.max(0, at - int(late));
            news[from].push([t, lie]);
            news[Math.min(at + 1, news.length - 1)].push([t, list]);
            lies++;
        }
    }
    const play = (t, present) => {
        ok('snapshot', x.snapshot(t % RING));
        const list = known.get(t);
        if (list !== has.get(t)) {
            const bytes = new TextEncoder().encode(plainText(list)), at = x.alloc(bytes.length);
            new Uint8Array(x.memory.buffer).set(bytes, at);
            ok(`the records of tick ${t}`, x.set_records(at, bytes.length));
            x.dealloc(at, bytes.length);
            has.set(t, list);
            given++;
        }
        const said = e.tick(t);
        // (Once each, when nothing more is to come for it: to write the state out takes longer than the tick.)
        if (t >= still[present]) return;
        compared++;
        const got = { said, ...e.seen(t) };
        while (at < t) said_ = truth.tick(++at);
        const want = { said: said_, ...truth.seen(t) };
        for (const k of Object.keys(got)) if (want[k] !== got[k]) throw new Error(`tick ${t}: ${k}: ${want[k]} of the whole log, ${got[k]} a tick at a time`);
    };
    /** The first tick that anything is still to come for after present tick `at`. */
    const still = news.map(() => Infinity);
    for (let at = news.length - 2; at >= 0; at--) still[at] = Math.min(still[at + 1], ...news[at + 1].map(([t]) => t));
    for (let present = 0; present < news.length; present++) {
        let back = present;
        for (const [t, list] of news[present]) {
            const old = known.get(t);
            if (old && old.length === list.length && old.every((r, k) => r === list[k])) continue;
            known.set(t, list);
            back = Math.min(back, t);
        }
        const end = Math.min(present, room.ticks);
        // (Nothing more is to come: what waited for that is compared now.)
        if (present === news.length - 1) back = Math.min(back, at + 1);
        if (back < end) {
            if (end - back >= RING) throw new Error(`--late ${late} is more than the ring has`);
            ok('restore', x.restore(back % RING));
            backs++;
            for (let t = back; t < end; t++) play(t, present);
        }
        if (present < room.ticks) play(present, present);
        if (present % 100 === 99 && present > RING && present < room.ticks - RING) ok('forget_unused', x.forget_unused((present - late - 2) % RING));
    }
    if (at !== room.ticks - 1) throw new Error('the last tick was not compared');
    return `ok ${dir.split('/').at(-1)}: ${compared} of ${room.ticks} ticks compared, ${room.records.length} records (${late_} late), ${lies} lists untrue for a while, back ${backs} times, ${given} lists given`;
});
