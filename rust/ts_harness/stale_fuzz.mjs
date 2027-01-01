#!/usr/bin/env node
// Snapshots against logs that change: node ts_harness/stale_fuzz.mjs <sim_wasm.wasm> <dir>... [--seed N] [--jobs N] [--ops 300] [--ticks 120]
//   <dir>: bundle.json and inputs.json of a scene (record_inputs.mjs, run_scene.mjs)
// Random calls: ticks, snapshots, logs that gain and lose records in the past, the present (also between a tick's inputs and its step) and the
// future, `restore` and `forget_unused` of any snapshot. Each must be taken or refused as sim_wasm's header says, and a
// state that is taken must be that of a new room with the log as it is now. (Beyond what was freed at: no log is changed there,
// as no relay may.) A room that has no good snapshot left begins again. So does one that drops what TypeScript takes for the one reason that hangs on
// who was here before, in logs that are gone (outfits::bring): a new room may have room for it. There a client goes on in TypeScript (`apply_as_ts`).
import { command, draws, each, recorded } from './late_room.mjs';

const RING = 16, run = command({ ops: 300, ticks: 120 }), { ops, seed } = run.opts;

await each(run, async dir => {
    const { records, ticks, engine } = recorded(run.wasm, dir), rand = draws(seed * 9973 + 5);
    const end = Math.min(Math.max(run.opts.ticks, records[0]?.tick + 60 || 0), ticks), free = records.map((_, i) => i).filter(i => records[i].tick < end);
    if (!free.length) return `STALE FUZZ OK: ${dir} has no record that a log could lose`;
    const int = n => Math.floor(rand() * n), calls = [], count = { logs: 0, restored: 0, refused: 0, freed: 0, rooms: 0, full: 0 };
    const wrong = what => { throw new Error(`${what}\n  the last calls: ${calls.slice(-40).join(' ')}`); };
    /** `call` of the slot; whether it was taken. */
    const taken = (b, call, k) => {
        const no = b.exports[call](k);
        said = no ? b.why() : 'taken';
        calls.push(`${call}(${k})${no ? '!' : ''}`);
        return !no;
    };
    let said, b, have, slots, now, confirmed, stale;
    const log = () => records.filter((_, i) => have.has(i));
    const begin = async () => {
        have = new Set(records.map((_, i) => i).filter(() => rand() < 0.7));
        [b, slots, now, confirmed, stale] = [await engine(log()), Array(RING).fill(null), 0, 0, false];
        count.rooms++;
        calls.push('begin');
    };
    /** Another log, with changes less than `near` ticks from now: the first tick it changes. */
    const change = near => {
        const some = free.filter(i => records[i].tick >= confirmed && Math.abs(records[i].tick - now) < near);
        if (!some.length) return;
        const picked = [...new Set(Array.from({ length: 1 + int(3) }, () => some[int(some.length)]))], first = Math.min(...picked.map(i => records[i].tick));
        for (const i of picked) if (!have.delete(i)) have.add(i);
        for (const s of slots) if (s) s.stale ||= s.at > first;
        b.load(log());
        calls.push(`log(${first})`);
        count.logs++;
        return first;
    };
    const known = new Map();
    /** A new room with the log as it is, at frame `to`. */
    const straight = async to => {
        const key = `${to}: ${[...have].filter(i => records[i].tick < to).sort((x, y) => x - y)}`;
        if (!known.has(key)) {
            const s = await engine(log());
            for (let t = 0; t < to; t++) s.tick(t);
            known.set(key, s.seen(to));
        }
        return known.get(key);
    };
    await begin();
    for (let op = 0; op < ops; op++) {
        const good = slots.map((s, k) => s && !s.stale ? k : -1).filter(k => k >= 0).sort((x, y) => slots[x].at - slots[y].at), what = rand();
        if (!good.length && (stale || now >= end)) await begin();
        // (Most are good ones, and late: or the room gets nowhere.)
        const any = of => of.length && rand() < 0.8 ? of[Math.max(int(of.length), int(of.length))] : int(RING);
        if (what < 0.6) for (let n = 1 + int(5); n && now < end; n--) {
            if (rand() < 0.8) {
                const k = int(RING);
                if (!taken(b, 'snapshot', k)) wrong(said);
                slots[k] = { at: now, stale, aside: false };
            }
            // (Half of a tick, another log, the rest: the tick is made of what no log has.)
            let first;
            const became = b.tick(now, () => { if (rand() < 0.1) first = change(1) ?? change(6); });
            stale ||= first <= now;
            calls.push(`tick(${now++})`);
            if (/ that weapons make of themselves","alone":true/.test(became)) { count.full++; await begin(); break; }
        } else if (what < 0.7) {
            stale ||= change(rand() < 0.7 ? 6 : Infinity) < now;
        } else if (what < 0.92) {
            const k = any(good), s = slots[k];
            if (taken(b, 'restore', k) !== !!(s && !s.stale)) wrong(`restore of ${JSON.stringify(s)}: ${said}`);
            if (!s || s.stale) { count.refused++; continue; }
            for (const o of slots) if (o && o !== s) o.aside ||= s.aside || o.at > s.at;
            [now, stale, s.aside] = [s.at, false, false];
            const got = b.seen(now), want = await straight(now);
            if (Object.keys(got).some(k => got[k] !== want[k])) wrong(`frame ${now}, restored, is not that of the log`);
            count.restored++;
        } else {
            const k = any(good.filter(k => !slots[k].aside)), s = slots[k];
            if (taken(b, 'forget_unused', k) !== !!(s && !s.stale && !s.aside)) wrong(`forget_unused of ${JSON.stringify(s)}: ${said}`);
            if (!s || s.stale || s.aside) { count.refused++; continue; }
            slots = slots.map(o => o === s || o && !o.aside && !o.stale && o.at >= s.at ? o : null);
            confirmed = Math.max(confirmed, s.at);
            count.freed++;
        }
    }
    if (!count.restored || !count.freed || !count.refused) wrong(`too few of something: ${JSON.stringify(count)}`);
    return `STALE FUZZ OK: ${dir}, seed ${seed}: ${count.logs} logs, ${count.restored} restored as the log has it, ${count.freed} freed at, ${count.refused} refused, ${count.rooms} rooms${count.full ? `, ${count.full} full of outfits` : ''}`;
});
