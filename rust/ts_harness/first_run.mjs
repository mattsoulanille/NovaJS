#!/usr/bin/env node
// What a first run in a fresh process pays, its parts told apart (DESIGN_FIRST_RUN.md):
//   node ts_harness/first_run.mjs <sim_wasm.wasm> <start> [--runs 5] [--other <start>] [--warm <start>] [--warm-ticks 300] [--only A,K] [--flags] [--cold [--flags]]
// The starts are load_time.mjs's: `<start>.bundle.json` and `<start>.inputs.json`, with a baseline. Each sample is a process of its own, the kinds by turns, and what
// is timed runs in a worker, as in the client. First the ways a client could go:
//   A   the page's first worker: everything cold
//   N   a new worker that compiles the bytes itself, after others that did so, played and ended: today's client at each jump, which ends the old worker
//       (`teardownLiveSimulation`) before it makes the new one
//   L   as N, but the last of the others is still there: V8 finds compiled code by the module's bytes, as long as some module of them is alive in the process
//   P   as N, but all of them were posted one module, which the page keeps. If L is as good, it is enough that the old worker outlives the compiling
//   K   the worker is kept: the tables are there, and a room with a full ring of 360, in whose place the new one comes. That room was THE SAME ONE, played three
//       times: the most that a kept worker can give, for a jump leads to another. (Its memory while the new one is loaded is
//       told with it: wasm never gives any back, so it is the highest there was.)
//   J   as K, but the room before, also played three times, was the one of --other, which must be on the same tables: a jump
//   W   as A, after a warm-up in the same instance: the room of --warm, whole, for --warm-ticks and some rollbacks (what that takes is told too)
// Then two that tell the parts apart:
//   B   a new instance of a module that others in this worker have played on
//   D   as B, and its memory was grown to where theirs ended, and written to
// So A - B is V8's compiling, B - D memory, D - K what the engine makes only once (K has no tables to load). --flags: A again under V8's flags, which tell the
// compiling at the first call from the slow code after it. This is Node: Chrome's V8 may do otherwise.
// The acts, in this order, each timed by itself: the tables, the room, 60 steps, and six rollbacks of 60 ticks. The ring is made as the game makes it, a snapshot
// before each step; and once more in a second engine of the same kind in the first rollback, as load_time.mjs does.
// Told: medians, with the lowest and the highest; and of the medians how much memory grew, page faults, and CPU time over the clock's (above 1: other threads compile).
// --cold: something else instead of all that, the first 24 rollbacks into a ring of 360 that is empty (kinds A, and W with --warm): eight points of the room, 60 ticks
// from each, by turns; the first 6 fill the ring, the next 18 write over slots that had another tick's state. Told is what they take beyond the same rollback
// later on, done often: twelve times a point, the mean of the middle two. Behind it, in [], what the same sum over the same points gives for those warm ones, the
// median with the lowest and the highest: what is no larger is noise. "Drift" is how much longer a warm one took in the first half of them than in the second:
// if it is not near 0 they were not warm. V8 is kept out as far as can be: before the ring is touched all is played for a second, with snapshots into a slot of its
// own, and then 3 s are waited, for the fast code comes from another thread. With --flags each kind also with V8's code held still, all of it slow
// (--liftoff-only) and all of it fast from the start (--no-liftoff --no-wasm-lazy-compilation). What the ring costs shows in all three, V8's part in the plain one
// alone. The warm-up is here --warm's room for 360 ticks and ONE rollback over all of them.
// On two cores or more, on a quiet machine. At the end each has the same state, with all its numbers (`state_by_name`), and the same
// digest: exit 1 if one is not as the others. tiny.sh runs it once, for that alone.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { isMainThread, parentPort, Worker, workerData } from 'node:worker_threads';
import { roomText, tablesText } from './bundle_text.mjs';
import { loadWasmEngine } from './wasm_engine.mjs';

const BACK = 60, BACKS = 6, TIMES = 3, RING = 360;
const memory = e => e.exports.memory.buffer.byteLength;
const must = (e, name, ...args) => e.call(name, ...args);

/** `f`, timed: ms, bytes that memory grew by, small page faults, CPU ms. */
function timed(e, f) {
    const was = memory(e), use = process.resourceUsage(), t = performance.now();
    f();
    const ms = performance.now() - t, now = process.resourceUsage();
    return { ms, grew: memory(e) - was, faults: now.minorPageFault - use.minorPageFault, cpu: (now.userCPUTime + now.systemCPUTime - use.userCPUTime - use.systemCPUTime) / 1000 };
}
/** All acts of the room; `kept`: in an engine that has the tables. `ring`: 'before', a snapshot before each step; 'within', none until the first rollback. */
function play(e, { tables, room, inputs }, ring, kept = false) {
    const x = e.exports, acts = {};
    const tick = (t, snap) => { if (snap) must(e, 'snapshot', t); e.applyRecorded(t); e.step(); };
    if (!kept) acts['the tables'] = timed(e, () => e.loadTables(tables));
    acts['the room'] = timed(e, () => e.loadRoom(room));
    e.loadInputs(inputs);
    if (ring === 'within') must(e, 'snapshot', 0);
    acts['the first step'] = timed(e, () => tick(0, ring === 'before'));
    acts[`${BACK - 1} steps more`] = timed(e, () => { for (let t = 1; t < BACK; t++) tick(t, ring === 'before'); });
    for (let k = 1; k <= BACKS; k++) {
        acts[`rollback ${k}`] = timed(e, () => { must(e, 'restore', 0); for (let t = 0; t < BACK; t++) tick(t, true); });
    }
    return { acts, digest: (x.digest() >>> 0).toString(16) };
}
/** A room played for its warmth. */
function warmUp(e, { bundle, inputs }, ticks) {
    e.loadBundle(bundle);
    e.loadInputs(inputs);
    const n = Math.min(ticks, JSON.parse(inputs).frames.length), tick = t => { must(e, 'snapshot', t % BACK); e.applyRecorded(t); e.step(); };
    for (let t = 0; t < n; t++) {
        tick(t);
        if (t % BACK === BACK - 1) {
            must(e, 'restore', 0);
            for (let b = t - BACK + 1; b <= t; b++) tick(b);
        }
    }
}

/** A room played for the memory of its ring: one rollback over all of it. */
function warmUpDeep(e, { bundle, inputs }) {
    e.loadBundle(bundle);
    e.loadInputs(inputs);
    for (let back = 0; back < 2; back++) {
        if (back) must(e, 'restore', 0);
        for (let t = 0; t < RING; t++) { must(e, 'snapshot', t); e.applyRecorded(t); e.step(); }
    }
}
/** The first rollbacks into an empty ring, beyond what each takes when it was done often. `wait`: ms, for V8's other threads to end. */
async function cold(e, { tables, room, inputs }, ticks, wait) {
    const POINTS = 8, COLD = 40, ROLLS = COLD + 12 * POINTS, OWN = RING + POINTS;
    const at = [...Array(POINTS).keys()].map(i => BACK + Math.round(i * (Math.min(ticks, 600) - 2 * BACK - 1) / (POINTS - 1)));
    e.loadTables(tables);
    e.loadRoom(room);
    e.loadInputs(inputs);
    let slot = 0;
    const tick = t => { e.applyRecorded(t); e.step(); };
    for (let t = 0; t < at.at(-1) + BACK; t++) { if (at.includes(t)) must(e, 'snapshot', RING + at.indexOf(t)); tick(t); }
    const back = (i, to) => { must(e, 'restore', RING + i); for (let t = at[i]; t < at[i] + BACK; t++) { tick(t); if (to) must(e, 'snapshot', to()); } };
    for (let k = 0, t = performance.now(); k < 3 * POINTS || k % POINTS || performance.now() - t < 1000; k++) back(k % POINTS, () => OWN);
    await new Promise(done => setTimeout(done, wait));
    const pages = [memory(e) / 65536], took = [];
    for (let k = 0; k < ROLLS; k++) {
        back(k % POINTS);
        const t = performance.now();
        back(k % POINTS, () => slot++ % RING);
        took.push(performance.now() - t);
        pages.push(memory(e) / 65536);
    }
    const mean = l => l.reduce((a, b) => a + b) / l.length;
    const warm = at.map((_, i) => mean(took.filter((_, k) => k >= COLD && k % POINTS === i).toSorted((a, b) => a - b).slice(5, 7)));
    const beyond = took.map((ms, k) => ms - warm[k % POINTS]), sum = (from, n) => beyond.slice(from, from + n).reduce((a, b) => a + b, 0);
    const part = (from, n) => {
        const same = [];
        for (let k = COLD + from % POINTS; k + n <= ROLLS; k += POINTS) same.push(sum(k, n));
        return { ms: sum(from, n), pages: pages[from + n] - pages[from], same };
    };
    return {
        first: part(0, 6), next: part(6, 18), later: part(24, COLD - 24), warm: mean(warm), drift: mean(took.slice(COLD, COLD + 48)) - mean(took.slice(COLD + 48)), morePages: pages[ROLLS] - pages[COLD],
        digest: (e.exports.digest() >>> 0).toString(16),
    };
}

const texts = parts => ({ tables: fs.readFileSync(path.join(parts, 'tables.json'), 'utf8'), room: fs.readFileSync(path.join(parts, 'room.json'), 'utf8') });
const starts = start => ({ bundle: fs.readFileSync(`${start}.bundle.json`, 'utf8'), inputs: fs.readFileSync(`${start}.inputs.json`, 'utf8') });

/** One sample, in this process and thread. */
async function sample({ kind, ring, wasm, start, parts, other, warm, warmTicks, coldTicks, wait, module }) {
    const room = { ...texts(parts), inputs: starts(start).inputs }, once = {};
    const at = async (name, f) => { const t = performance.now(), r = await f(); once[name] = performance.now() - t; return r; };
    const bytes = module ? null : fs.readFileSync(wasm);
    module ??= await at('compile', () => WebAssembly.compile(bytes));
    let high = 0;
    if (kind === 'B' || kind === 'D') {
        for (let k = 0; k < TIMES; k++) {
            const other = await loadWasmEngine(module);
            play(other, room, ring);
            high = memory(other);
        }
    }
    const e = await at('instantiate', () => loadWasmEngine(module));
    if (kind === 'D') {
        const n = high - memory(e), p = e.exports.alloc(n);
        if (p === 0) throw new Error(`no room for ${n} bytes`);
        new Uint8Array(e.exports.memory.buffer).fill(1, p, p + n);
        e.exports.dealloc(p, n);
    }
    if ('KJ'.includes(kind)) {
        const before = kind === 'K' ? room : { ...room, room: fs.readFileSync(path.join(parts, 'other.json'), 'utf8'), inputs: starts(other).inputs };
        for (let k = 0; k < TIMES; k++) play(e, before, ring);
        for (let s = 0; s < RING; s++) must(e, 'snapshot', s);
        once['MiB with a full ring'] = memory(e) / 2 ** 20;
    }
    if (kind === 'W') {
        const w = starts(warm);
        await at('the warm-up', () => coldTicks ? warmUpDeep(e, w) : warmUp(e, w, warmTicks));
    }
    if (coldTicks) {
        const got = await cold(e, room, coldTicks, wait);
        return { ...got, once, memory: memory(e), state: createHash('sha256').update(e.stateByName()).digest('hex'), e };
    }
    const got = play(e, room, ring, 'KJ'.includes(kind)), used = memory(e);
    return { ...got, once, memory: used, state: createHash('sha256').update(e.stateByName()).digest('hex'), e };
}

/** `how` in a worker, which is ended after it; or, if it is to `stay`, what ends it comes with what it said. */
const inWorker = how => new Promise((done, fail) => {
    const w = new Worker(new URL(import.meta.url), { workerData: { firstRun: how } });
    let got;
    w.on('message', m => { got = m; if (how.stay) done({ ...m, end: () => w.terminate() }); });
    w.on('error', fail);
    w.on('exit', code => got ? done(got) : fail(new Error(`a worker ended with ${code} and said nothing`)));
});

if (!isMainThread) {
    const { e, ...said } = await sample(workerData.firstRun);
    parentPort.postMessage(said);
    // (The engine, and with it the module, is alive as long as this waits.)
    if (workerData.firstRun.stay) parentPort.on('message', () => e);
} else if (process.argv[2] === '--sample') {
    const how = JSON.parse(process.argv[3]);
    const module = how.kind === 'P' ? await WebAssembly.compile(fs.readFileSync(how.wasm)) : undefined;
    let last;
    for (let k = 'NLP'.includes(how.kind) ? TIMES : 0; k > 0; k--) last = await inWorker({ ...how, module, stay: how.kind === 'L' && k === 1 });
    const got = await inWorker({ ...how, module });
    await last?.end?.();
    console.log(JSON.stringify(got));
} else {
    const args = process.argv.slice(2), option = (name, or) => { const i = args.indexOf(name); return i < 0 ? or : args.splice(i, 2)[1]; };
    const runs = Number(option('--runs', 5)), other = option('--other', null), warm = option('--warm', null), warmTicks = Number(option('--warm-ticks', 300)), only = option('--only', null)?.split(',');
    const isCold = args.includes('--cold') && args.splice(args.indexOf('--cold'), 1).length > 0, flags = args.includes('--flags') && args.splice(args.indexOf('--flags'), 1).length > 0, [wasm, start] = args;
    if (args.length !== 2 || isCold && other || !(runs >= 1) || !(warmTicks >= 0)) { console.error('usage: see the head of first_run.mjs'); process.exit(2); }
    if (os.availableParallelism() < 2) { console.error('first_run: on one core V8 compiles on the clock of what is timed: take two'); process.exit(2); }
    const run = (nodeFlags, ...a) => {
        const { status, signal, stdout, stderr } = spawnSync(process.execPath, [...nodeFlags, ...a], { encoding: 'utf8', maxBuffer: 2 ** 28 });
        if (status !== 0) { console.error(`first_run: ${a.join(' ')}: ${signal ?? status}\n${stderr}`); process.exit(2); }
        return JSON.parse(stdout);
    };
    const parts = fs.mkdtempSync(path.join(os.tmpdir(), 'first_run-'));
    process.on('exit', () => fs.rmSync(parts, { recursive: true, force: true }));
    const told = run([], path.join(import.meta.dirname, 'load_time.mjs'), '--take-apart', start, parts);
    if (told.ticks < BACK) { console.error(`first_run: ${path.basename(start)} has ${told.ticks} ticks, and a rollback is ${BACK}`); process.exit(2); }
    if (isCold && told.ticks < 3 * BACK) { console.error(`first_run: ${path.basename(start)} has ${told.ticks} ticks, and --cold wants ${3 * BACK}`); process.exit(2); }
    if (isCold && warm && JSON.parse(fs.readFileSync(`${warm}.inputs.json`, 'utf8')).frames.length < RING) { console.error(`first_run: --cold wants a warm-up room of ${RING} ticks`); process.exit(2); }
    if (other) {
        const [here, there] = [start, other].map(s => JSON.parse(fs.readFileSync(`${s}.bundle.json`, 'utf8')));
        if (tablesText(here) !== tablesText(there)) { console.error('first_run: the room of --other is on other tables'); process.exit(2); }
        if (JSON.parse(fs.readFileSync(`${other}.inputs.json`, 'utf8')).frames.length < BACK) { console.error('first_run: the room of --other is too short'); process.exit(2); }
        fs.writeFileSync(path.join(parts, 'other.json'), roomText(there));
    }
    const kinds = (isCold ? ['A', ...warm ? ['W'] : []] : ['A', 'N', 'L', 'P', 'K', ...other ? ['J'] : [], ...warm ? ['W'] : [], 'B', 'D']).map(kind => ({ name: kind, kind, nodeFlags: [] }));
    if (flags && isCold) kinds.push(...[['--liftoff-only'], ['--no-liftoff', '--no-wasm-lazy-compilation']].flatMap(f => kinds.map(k => ({ ...k, name: `${k.kind} ${f.join(' ')}`, nodeFlags: f }))));
    else if (flags) for (const f of [['--no-wasm-lazy-compilation'], ['--liftoff-only'], ['--no-liftoff', '--no-wasm-lazy-compilation']]) kinds.push({ name: `A ${f.join(' ')}`, kind: 'A', nodeFlags: f });
    const asked = kinds.filter(k => !only || only.includes(k.kind));
    if (!asked.length || only?.some(o => !kinds.some(k => k.kind === o))) { console.error(`first_run: --only takes ${[...new Set(kinds.map(k => k.kind))].join(', ')}${other ? '' : ' (and J with --other)'}${warm ? '' : ' (and W with --warm)'}`); process.exit(2); }
    const got = new Map(), rings = isCold ? ['empty'] : ['before', 'within'];
    for (let r = 0; r < runs; r++) for (const i of asked.keys()) {
        const { name, kind, nodeFlags } = asked[(i + r) % asked.length];
        for (const ring of rings) {
            const key = `${name}\t${ring}`;
            if (!got.has(key)) got.set(key, []);
            got.get(key).push(run(nodeFlags, import.meta.filename, '--sample', JSON.stringify({ kind, ring, wasm, start, parts, other, warm, warmTicks, coldTicks: isCold ? told.ticks : 0, wait: nodeFlags.length ? 0 : 3000 })));
        }
    }
    const median = l => l.toSorted((a, b) => a - b)[l.length >> 1], ms = v => v.toFixed(1), mib = b => (b / 2 ** 20).toFixed(1);
    const say = l => `${ms(median(l))} (${ms(Math.min(...l))} to ${ms(Math.max(...l))})`;
    console.log(`${path.basename(start)}: ${told.ships} ships, ${told.shots} shots, ${told.entities} entities; ${runs} processes of each kind; ms, medians (lowest to highest)`);
    if (isCold) for (const { name } of asked) {
        const all = got.get(`${name}\tempty`), of = l => `${median(l).toFixed(2)} (${Math.min(...l).toFixed(2)} to ${Math.max(...l).toFixed(2)})`;
        const part = k => `${of(all.map(s => s[k].ms))} [${of(all.flatMap(s => s[k].same))}], +${median(all.map(s => s[k].pages))} pages`;
        console.log(`${name}: a warm rollback of ${BACK} ${of(all.map(s => s.warm))}, drift ${of(all.map(s => s.drift))}, memory at the end ${mib(median(all.map(s => s.memory)))} MiB; beyond a warm one:`);
        for (const [what, k] of [['the first 6', 'first'], ['the next 18', 'next'], ['16 more', 'later']]) console.log(`  ${what.padEnd(12)} ${part(k)}`);
        console.log(`  ${'the warm ones'.padEnd(12)} +${median(all.map(s => s.morePages))} pages`);
    }
    else for (const ring of rings) {
        console.log(`\nthe ring is made ${ring === 'before' ? 'before the rollbacks, a slot a step, as the game does' : 'within the first rollback'}`);
        for (const { name } of asked) {
            const all = got.get(`${name}\t${ring}`);
            console.log(`${name}: ${Object.keys(all[0].once).map(k => `${k} ${say(all.map(s => s.once[k]))}`).join(', ')}; memory at the end ${mib(median(all.map(s => s.memory)))} MiB`);
            for (const act of Object.keys(all[0].acts)) {
                const l = all.map(s => s.acts[act]), of = k => median(l.map(a => a[k]));
                console.log(`  ${act.padEnd(16)} ${say(l.map(a => a.ms)).padEnd(28)} memory +${mib(of('grew'))} MiB, ${of('faults')} faults, CPU ${median(l.map(a => a.cpu / a.ms)).toFixed(1)}x`);
            }
        }
    }
    const ends = s => `${s.digest}, ${s.state.slice(0, 12)}`, states = new Set([...got.values()].flat().map(s => `${s.digest} ${s.state}`));
    if (states.size !== 1) { console.error(`first_run: the kinds end in ${states.size} states: ${[...got].map(([k, l]) => `${k.replace('\t', ' ')} ${[...new Set(l.map(ends))].join(' or ')}`).join('; ')}`); process.exit(1); }
    console.log(`\nall end in one state, with all its numbers (${ends([...got.values()][0][0])})`);
}
