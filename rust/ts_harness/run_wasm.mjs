// node run_wasm.mjs <sim_wasm.wasm> <bundle.json> <inputs.json> <trace.jsonl> [--digest <digest.jsonl>] [--dropped <file>] [--rollback]
//      [--hulls-root <Nova_Data root> [--hulls-no-plugins]]   (bundle without hulls.spriteSheets:
//      hull templates derived from the data files; needs sim_wasm --features derive_hulls)
// Runs the wasm build in Node and writes its trace (inputs go through the
// same byte buffer the benchmarks use) and, with --digest, its whole-state
// digest at the checkpoints (digest.mjs isCheckpoint). --rollback instead
// runs the snapshot/restore/rerun check inside wasm (trace, digest and whole state:
// everything a snapshot holds, sim::state; a mismatch names the first field).
// --rollback-many rolls back the way the game does, all through the run: one
// engine runs straight; a second, every 5 to 24 ticks, takes a snapshot, runs
// 1, 8, 30 or 60 ticks on guessed inputs (the last frame held and the players'
// records missing, no input at all, the true ones, or one tick out of step), goes back and runs
// the true inputs. Its trace, digest and state must equal the straight run's at every
// tick, so whatever a guess leaves behind outside the snapshot shows.
// --rollback-ring does it with the game's snapshot ring: a snapshot before
// every tick, guessed or true, into a small ring (64 slots, so it wraps). The
// second engine runs 4 to 60 ticks ahead of the inputs it has; as true inputs
// come in it goes back to the first guessed tick, while the newer slots still
// hold the abandoned timeline, reruns over them (true inputs as far as known,
// then guesses to the present), and now and then goes back again, into slots
// that rerun or an earlier one wrote. Every true tick is compared as above.
// --rollback-crossings goes back over every tick at which a list crosses its inline size (either way), from
// just before it, 5 and 20 ticks before, on the true inputs: those bring most crossings about, and the others meet
// one by luck. Every true tick is compared as above.
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { loadWasmEngine } from './wasm_engine.mjs';
import { digestEveryArg, isCheckpoint } from './digest.mjs';
import { plainText, roomText, tablesText } from './bundle_text.mjs';

const [wasmPath, bundlePath, inputsPath, tracePath] = process.argv.slice(2);
const inputs = JSON.parse(fs.readFileSync(inputsPath, 'utf8'));
/** An engine at tick 0 of the scene. */
async function load() {
    const e = await loadWasmEngine(fs.readFileSync(wasmPath));
    const hr = process.argv.indexOf('--hulls-root');
    if (hr > 0) {
        const text = fs.readFileSync(bundlePath, 'utf8'), from = [process.argv[hr + 1], !process.argv.includes('--hulls-no-plugins')];
        // (In a rollback run its tables and its room apart, so that both ways are taken.)
        if (process.argv.some(a => a.startsWith('--rollback'))) {
            await e.loadTablesDeriveHulls(tablesText(JSON.parse(text)), ...from);
            e.loadRoom(roomText(JSON.parse(text)));
        } else await e.loadBundleDeriveHulls(text, ...from);
    } else {
        e.loadBundle(fs.readFileSync(bundlePath, 'utf8'));
    }
    if (inputs.records) e.loadInputs(plainText({ ships: inputs.ships, frames: [], records: inputs.records }));
    return e;
}
/**
 * The puppets' columns. None for a log without puppets: the input buffer has a
 * column for every entity of the bundle that is no NPC and no player, so in a
 * room taken in mid-play for its shots and rocks too, and a write of zeros
 * takes a missile's target away.
 */
const applyFrame = (e, frame) => { if (inputs.ships.length) e.applyFrame(frame); };
/** One tick's inputs: the puppets' columns, then the players' records. */
const apply = (t, e = eng) => {
    applyFrame(e, inputs.frames[t]);
    if (inputs.records) e.applyRecords(t);
};
const eng = await load();
const sha = (...lines) => lines.reduce((h, l) => h.update(l), createHash('sha1')).digest('hex');
/** What a rerun must leave after tick `t`, and have dropped before it, as the straight run did. (Each list with its one owner, in both.) */
const seen = (e, t) => (e.checkLists(`tick ${t}`), { trace: sha(e.traceLine(t)), digest: sha(e.digestLine(t)), state: e.stateHash(),
    'dropped inputs': JSON.stringify(e.dropped()) });
/** Ends the run if `e` after tick `t` is not `want`. */
async function same(e, t, want, after = '') {
    const got = seen(e, t), unlike = Object.keys(want).filter(k => got[k] !== want[k]);
    if (!unlike.length) return;
    const straight = await load();
    for (let i = 0; i < t; i++) { apply(i, straight); straight.step(); }
    console.log(`ROLLBACK MISMATCH (wasm) at tick ${t}${after}: unlike the straight run in ${unlike.join(', ')}; first field: `
        + `${e.stateDifference(straight.stateText()) ?? 'none'}`);
    process.exit(1);
}
if (process.argv.includes('--rollback')) {
    const n = inputs.frames.length, mid = n >> 1;
    for (let t = 0; t < mid; t++) { apply(t); eng.step(); }
    eng.call('snapshot', 0);
    const want = [];
    for (let t = mid; t < n; t++) { apply(t); eng.step(); want.push(seen(eng, t + 1)); }
    eng.call('restore', 0);
    eng.checkLists(`restored to tick ${mid}`);
    for (let t = mid; t < n; t++) {
        apply(t); eng.step();
        await same(eng, t + 1, want[t - mid]);
    }
    console.log(`ROLLBACK OK (wasm): snapshot at tick ${mid}, ${n - mid} ticks rerun identical (trace, digest and state, every tick; each list has its one owner)`);
    process.exit(0);
}
const CROSSINGS = process.argv.includes('--rollback-crossings');
if (process.argv.includes('--rollback-many') || process.argv.includes('--rollback-ring') || CROSSINGS) {
    const n = inputs.frames.length;
    const want = [], over = new Set();
    for (let t = 0, forms = eng.listForms(); t < n; t++) {
        apply(t); eng.step(); want.push(seen(eng, t + 1));
        if (!CROSSINGS) continue;
        const now = eng.listForms();
        if ([...now].some(([key, spilled]) => spilled !== (forms.get(key) ?? false))) over.add(t);
        forms = now;
    }
    const two = await load();
    const truth = t => apply(t, two);
    // A guess for tick t made when the true inputs are known up to tick p.
    const idle = (inputs.frames[0] ?? []).map(() => [0, false, false, false, -1]);
    const guesses = [['held', (t, p) => applyFrame(two, inputs.frames[Math.max(0, p - 1)])], ['idle', () => applyFrame(two, idle)], ['true', truth],
        // One step too many first, so that the timeline given up differs even in a scene without inputs.
        ['skewed', (t, p) => { if (t === p) two.call('step'); applyFrame(two, inputs.frames[Math.max(0, p - 1)]); }]];
    // Every guess meets every depth.
    const pick = i => guesses[(i + (i >> 2)) % guesses.length];
    // Ticks whose records a guess went without, and which were then rerun with them: records that came late.
    const late = new Set(), recordsAt = new Map();
    for (const r of inputs.records ?? []) recordsAt.set(r.tick, (recordsAt.get(r.tick) ?? 0) + 1);
    const didComeLate = () => `records that came late: ${[...late].reduce((n, t) => n + recordsAt.get(t), 0)} of ${inputs.records?.length ?? 0}`;
    const guessTick = (t, p, [name, guess]) => {
        if (name !== 'true' && recordsAt.has(t)) late.add(t);
        try {
            guess(t, p); two.call('step');
        } catch (e) {
            console.log(`ROLLBACK GUESS TRAPPED (wasm): ${name} inputs at tick ${t}, known up to ${p}: ${e.message}`);
            process.exit(1);
        }
    };
    let back = 0, reran = 0;
    // Lists that cross their inline size in what is then rolled back.
    const crossed = {};
    const crossings = (from, to = two.listForms()) => {
        for (const [key, spilled] of to) {
            if (spilled === (from.get(key) ?? false)) continue;
            (crossed[key.split('\t')[1]] ??= [0, 0])[spilled ? 0 : 1]++;
        }
    };
    const didCross = () => 'lists that crossed in what was rolled back (into a pool / back inline): '
        + (Object.keys(crossed).sort().map(k => `${k} ${crossed[k].join('/')}`).join(', ') || 'none');
    const trueTick = t => {
        truth(t); two.call('step');
        return same(two, t + 1, want[t], `, after ${back} rollbacks`);
    };
    if (process.argv.includes('--rollback-many')) {
        const depths = [8, 60, 1, 30];
        for (let t = 0, next = 1, i = 0; t < n; t++) {
            if (t === next) {
                const k = Math.min(depths[i % depths.length], n - t);
                const forms = two.listForms();
                two.call('snapshot', 0);
                for (let j = 0; j < k; j++) guessTick(t + j, t, pick(i));
                crossings(forms);
                two.call('restore', 0);
                two.checkLists(`restored to tick ${t}`);
                back++; reran += k; next = t + 5 + (i * 7) % 20; i++;
            }
            await trueTick(t);
        }
        console.log(`ROLLBACKS OK (wasm): ${back} rollbacks over ${reran} guessed ticks, then ${n} ticks identical to a straight run (trace, digest and state, every tick; each list has its one owner)`);
        console.log(didCross());
        console.log(didComeLate());
        process.exit(0);
    }
    if (CROSSINGS) {
        for (let t = 0; t < n; t++) {
            for (const before of [20, 5, 0]) {
                if (!over.has(t + before)) continue;
                const to = Math.min(n, t + before + 3), forms = two.listForms();
                two.call('snapshot', 0);
                for (let j = t; j < to; j++) guessTick(j, t, guesses[2]);
                crossings(forms);
                two.call('restore', 0);
                two.checkLists(`restored to tick ${t}`);
                back++; reran += to - t;
            }
            await trueTick(t);
        }
        console.log(`ROLLBACKS OK (wasm): ${back} rollbacks over ${reran} ticks, across each of ${over.size} ticks with a crossing; ${n} ticks identical to a straight run (trace, digest and state, every tick; each list has its one owner)`);
        console.log(didCross());
        process.exit(over.size ? 0 : 1);
    }
    const RING = 64, held = new Array(RING).fill(-1), leads = [4, 60, 12, 30];
    let writes = 0, again = 0, known = 0, now = 0, frees = 0;
    const forms = new Array(RING);
    const save = t => { two.call('snapshot', t % RING); forms[t % RING] = two.listForms(); held[t % RING] = t; writes++; };
    const goBack = t => {
        if (held[t % RING] !== t) throw new Error(`the ring holds tick ${held[t % RING]}, not ${t}`);
        crossings(forms[t % RING]);
        two.call('restore', t % RING); back++;
        two.checkLists(`restored to tick ${t}`);
    };
    for (let i = 0; known < n; i++) {
        const guess = pick(i);
        // Run ahead of the known inputs.
        for (const to = Math.min(n, known + leads[i % leads.length]); now < to; now++) {
            save(now); guessTick(now, known, guess); reran++;
        }
        // True inputs for some or all of the guessed ticks: back to the first.
        const from = known, lead = now - known;
        known += (i + (i >> 2)) % 2 ? lead : Math.max(1, lead >> 1);
        goBack(from);
        for (let t = from; t < known; t++) { save(t); await trueTick(t); }
        // Again, to a tick of this rerun or, past its start, of an earlier one.
        if (i % 3 !== 1) {
            const to = Math.max(0, now - RING + 1, i % 3 ? from - 5 : (from + known) >> 1);
            goBack(to); again++;
            for (let t = to; t < known; t++) { save(t); await trueTick(t); }
        }
        // Back to before here no more: what only earlier ticks name is freed.
        const oldest = Math.max(0, known - 5);
        if (i % 2 && held[oldest % RING] === oldest) { two.call('forget_unused', oldest % RING); frees++; }
        // And on to the present, on the next guess.
        for (let t = known; t < now; t++) { save(t); guessTick(t, known, pick(i + 1)); reran++; }
    }
    console.log(`ROLLBACK RING OK (wasm): ${back} rollbacks (${again} into a rerun) over ${reran} guessed ticks, ${writes} snapshots into ${RING} slots, unused names freed ${frees} times; ${n} ticks identical to a straight run (trace, digest and state, every tick; each list has its one owner)`);
    console.log(didCross());
    console.log(didComeLate());
    process.exit(0);
}
const out = fs.openSync(tracePath, 'w');
const di = process.argv.indexOf('--digest');
const dig = di > 0 ? fs.openSync(process.argv[di + 1], 'w') : undefined;
const last = inputs.frames.length;
const every = digestEveryArg();
const dr = process.argv.indexOf('--dropped');
const drops = dr > 0 ? fs.openSync(process.argv[dr + 1], 'w') : undefined;
const digest = tick => {
    if (dig !== undefined && isCheckpoint(tick, last, every)) fs.writeSync(dig, eng.digestLine(tick) + '\n');
};
fs.writeSync(out, eng.traceLine(0) + '\n');
digest(0);
for (let t = 0; t < inputs.frames.length; t++) {
    apply(t);
    if (drops !== undefined) for (const d of eng.dropped()) fs.writeSync(drops, JSON.stringify(d) + '\n');
    eng.step();
    fs.writeSync(out, eng.traceLine(t + 1) + '\n');
    digest(t + 1);
}
fs.closeSync(out);
if (dig !== undefined) fs.closeSync(dig);
console.log(`wasm run: ${inputs.frames.length} ticks -> ${tracePath}`);
