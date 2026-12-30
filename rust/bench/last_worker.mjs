// The worker of bench/last_run.mjs: one job, in Chrome. What the page hands it is in memory before any clock runs. Each act is {name, ms, from} (`from`: ms since the epoch), and `same` is whether the
// room was TS's afterwards, by TS's own digest of that tick from last_prep.mjs.
//   protocol   protocol.mjs, as bench/chrome/worker.mjs runs it, after a run from the start with a digest every 30 ticks
//   enter      a system is entered: the engine is made, its data and the room loaded, 60 steps with a snapshot before each, then rollbacks of 60
//   join       from the bytes of the game's catch-up message to the room's present
//   memory     the room played with a snapshot of each of 360 ticks; the driver reads the memory while this worker waits
import { runProtocol, RING_SIZE } from './protocol.mjs';
import { makeWasmAdapter } from './wasm_adapter.mjs';
import { loadWasmEngine } from '../ts_harness/wasm_engine.mjs';

const get = async (url, as) => {
    const r = await fetch(url);
    if (!r.ok) throw new Error(`${url}: ${r.status}`);
    return as === 'json' ? r.json() : as === 'text' ? r.text() : r.arrayBuffer();
};
const now = () => performance.now(), epoch = t => performance.timeOrigin + t, BACK = 60;
const acts = [];
/** `f`, an act by name. */
const act = (name, f) => { const t = now(), r = f(); acts.push({ name, ms: now() - t, from: epoch(t) }); return r; };
const actAsync = async (name, f) => { const t = now(), r = await f(); acts.push({ name, ms: now() - t, from: epoch(t) }); return r; };
/** As ts_harness/bundle_text.mjs has it, which imports Node's crypto. */
const plainText = v => JSON.stringify(v, (_k, v) => Object.is(v, -0) ? '@-0@' : v).replaceAll('"@-0@"', '-0.0');

/** One way to drive either engine: {tick(t, slot), restore(slot), hash()}. `ring`: how many slots. */
function rustRoom(e) {
    const x = e.exports;
    return { tick(t, slot) { if (slot !== undefined) e.call('snapshot', slot); e.applyRecorded(t); e.step(); }, snapshot: s => e.call('snapshot', s), restore: s => e.call('restore', s), hash: () => x.digest() >>> 0, bytes: () => x.memory.buffer.byteLength };
}
function tsRoom(ts, world) {
    const slots = [];
    return { tick(_, slot) { if (slot !== undefined) slots[slot] = ts.snapshotWorld(world); world.step(); }, snapshot: s => { slots[s] = ts.snapshotWorld(world); }, restore: s => ts.restoreWorld(world, slots[s], ts.deriveEntityComponents), hash: () => parseInt(ts.hashSimulationState(world).hash, 16) >>> 0, bytes: () => 0 };
}

async function protocol(job, ts) {
    const { frames } = await get(job.at.inputs, 'json'), want = await get(job.at.digests, 'json');
    let a, hash;
    if (job.engine === 'ts') {
        a = await ts.makeTsAdapter(await get(job.at.scene, 'json'), frames, 'reduced', await get(job.at.seed, 'json'));
        hash = () => parseInt(ts.hashSimulationState(a.world).hash, 16) >>> 0;
    } else {
        a = await makeWasmAdapter(await get(job.at.wasm), await get(job.at.bundle, 'text'), frames);
        hash = () => a.digest();
    }
    let same = hash() === want[0];
    for (let t = 0; t < frames.length; t++) { a.apply(t); a.step(); if (t + 1 in want) same &&= hash() === want[t + 1]; }
    const { measurements } = runProtocol(a, frames.length, job.params, now);
    for (const m of Object.values(measurements)) { m.from = epoch(m.from); m.to = epoch(m.to); if (m.check) same &&= m.check === 'ok'; }
    return { same, measurements };
}

/** The engine of a system entered, up to its first step. */
async function entered(job, ts, texts) {
    if (job.engine === 'ts') {
        const data = act('the data', () => ts.dataOf(texts.seed));
        const world = await actAsync('the system', () => ts.makeSystem(texts.system, data, 'worker', { npcs: false }));
        await actAsync('the room', async () => { await ts.loadWireSnapshotGameData(world, texts.snapshot); ts.restoreWireWorldSnapshot(world, texts.snapshot, ts.deriveEntityComponents); });
        return tsRoom(ts, world);
    }
    const module = job.module ?? await actAsync('compile', () => WebAssembly.compile(texts.wasm));
    const e = await actAsync('instantiate', () => loadWasmEngine(module));
    if (texts.warm) act('the warm-up', () => warmUp(e, texts.warm));
    if (texts.other) { // (The engine is kept: another room of the same data ran in it, and its ring is full.)
        e.loadTables(texts.tables); e.loadRoom(texts.other); e.loadInputs(texts.inputs);
        const r = rustRoom(e);
        for (let k = 0; k < 3; k++) { if (k) r.restore(0); for (let t = 0; t < RING_SIZE; t++) r.tick(t, t); }
    } else act('the tables', () => e.loadTables(texts.tables));
    act('the room', () => e.loadRoom(texts.room));
    e.loadInputs(texts.inputs);
    return rustRoom(e);
}
/** A small room played whole in the same engine, back 60 ticks after each 60 (first_run.mjs). */
function warmUp(e, { bundle, inputs }) {
    e.loadBundle(bundle);
    e.loadInputs(inputs);
    const r = rustRoom(e);
    for (let t = 0; t < 300; t++) {
        r.tick(t, t % BACK);
        if (t % BACK === BACK - 1) { r.restore(0); for (let b = t - BACK + 1; b <= t; b++) r.tick(b, b % BACK); }
    }
}
async function enter(job, ts) {
    const rust = job.engine !== 'ts', texts = rust
        ? { wasm: job.module ? undefined : await get(job.at.wasm), tables: await get(job.at.tables, 'text'), room: await get(job.at.room, 'text'), inputs: await get(job.at.inputs, 'text'),
            ...(job.at.other ? { other: await get(job.at.other, 'text') } : {}), ...(job.at.warm ? { warm: { bundle: await get(job.at.warm, 'text'), inputs: await get(job.at.warmInputs, 'text') } } : {}) }
        : { system: (await get(job.at.scene, 'json')).system, seed: await get(job.at.seed, 'json'), snapshot: await get(job.at.snapshot, 'json') };
    const want = await get(job.at.digests, 'json'), r = await entered(job, ts, texts);
    let same = true;
    act('the first step', () => r.tick(0, 0));
    act('59 steps more', () => { for (let t = 1; t < BACK; t++) r.tick(t, t); });
    same &&= r.hash() === want[BACK];
    for (let k = 1; k <= (job.rolls ?? 0); k++) act(`rollback ${k}`, () => { r.restore(0); for (let t = 0; t < BACK; t++) r.tick(t, t); });
    return { same: same && r.hash() === want[BACK], acts };
}
async function join(job, ts) {
    const want = await get(job.at.digests, 'json'), bytes = new Uint8Array(await get(job.at.bytes)), inputs = await get(job.at.inputs, 'text'), TICKS = 480;
    let r, begin;
    if (job.engine === 'ts') {
        const world = await ts.makeSystem((await get(job.at.scene, 'json')).system, ts.dataOf(await get(job.at.seed, 'json')), 'worker', { npcs: false });
        await new Promise(done => setTimeout(done, 300)); // (What the making has left is no part of it.)
        begin = now();
        const { snapshot } = act('from the bytes', () => ts.baselineOf(bytes));
        await actAsync('the room', async () => { await ts.loadWireSnapshotGameData(world, snapshot); ts.restoreWireWorldSnapshot(world, snapshot, ts.deriveEntityComponents); });
        r = tsRoom(ts, world);
    } else {
        const e = await loadWasmEngine(await get(job.at.wasm)), rest = JSON.parse(await get(job.at.rest, 'text'));
        e.loadTables(await get(job.at.tables, 'text'));
        await new Promise(done => setTimeout(done, 300));
        begin = now();
        const { tick, snapshot } = act('from the bytes', () => ts.baselineOf(bytes));
        const text = act('the text', () => plainText({ ...rest, baseline: { tick, ...snapshot } }));
        act('the room', () => { e.loadRoom(text); e.loadInputs(inputs); });
        r = rustRoom(e);
    }
    const load = now() - begin, step = [];
    for (let t = 0; t < TICKS; t++) { const s = now(); r.tick(t, t % RING_SIZE); step.push(now() - s); }
    return { same: r.hash() === want[TICKS], acts, load, step };
}
let held;
async function memory(job, ts) {
    let texts = job.engine === 'ts'
        ? { system: (await get(job.at.scene, 'json')).system, seed: await get(job.at.seed, 'json'), snapshot: await get(job.at.snapshot, 'json') }
        : { wasm: await get(job.at.wasm), tables: await get(job.at.tables, 'text'), room: await get(job.at.room, 'text'), inputs: await get(job.at.inputs, 'text') };
    const want = await get(job.at.digests, 'json'), t = now(), r = held = await entered(job, ts, texts), loaded = r.bytes();
    texts = undefined;
    for (let t = 0; t < RING_SIZE; t++) r.tick(t, t);
    return { same: r.hash() === want[RING_SIZE], loaded, full: r.bytes(), from: epoch(t), waits: true };
}

onmessage = async ({ data: job }) => {
    try {
        if (job.end) { held = undefined; return; }
        // (The Rust jobs that need nothing of it do not load it.)
        const ts = job.engine === 'ts' || job.kind === 'join' ? await import(job.at.ts) : undefined, from = Date.now();
        const said = await { protocol, enter, join, memory }[job.kind](job, ts);
        postMessage({ ...said, began: from, ended: Date.now(), isolated: self.crossOriginIsolated });
    } catch (e) { postMessage({ error: String(e && e.stack || e) }); }
};
