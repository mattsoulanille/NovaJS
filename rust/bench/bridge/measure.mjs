// What the bridge costs per presented frame, today's and the prototype's, in
// whichever host runs this (Node, or Chrome's worker: worker.mjs).
//
// Both engines run the same window of a scene (ticks FROM..TO, one presented
// frame per tick, as at 60 Hz) PASSES times, each pass from the same snapshot
// with a fresh encoder and display. Each stage of each frame is timed on its
// own; a figure is the total over every frame of the measured passes divided by
// the frames, GC included. Chrome's clock ticks every 5 us: with thousands of
// frames at unrelated phases that averages out, and `checkUs` proves it (the
// step + encode loop without inner timers, against the sum of the two).
import { loadWasmEngine } from '../../ts_harness/wasm_engine.mjs';
import { Decoder } from './decode.mjs';
import { componentNames, copyMessage } from './worker_side.mjs';

export const DEFAULTS = { from: 60, to: 540, warmup: 3, passes: 8 };
const now = () => performance.now();

/** Two ends of a MessageChannel: `send` = the sender's cost (postMessage
 * serializes at once); `receive` = the reader's (Chrome deserializes when
 * `data` is first read; Node before the event, so there it reads 0). */
function channel() {
    const { port1, port2 } = new MessageChannel();
    let resolve;
    port2.onmessage = e => { const t = now(); const data = e.data; const dt = now() - t; resolve({ data, dt }); };
    return {
        async cross(value, transfer) {
            const got = new Promise(r => { resolve = r; });
            const t = now();
            port1.postMessage(value, transfer);
            const send = now() - t;
            const { data, dt } = await got;
            return { data, send, receive: dt };
        },
        close() { port1.close(); port2.close(); },
    };
}

/** engine: { restore(), step(t), encode(t), pack(encoded) -> [message,
 * transfer], decode(message) -> frame, reset(), digest(), sink } */
async function measure(engine, stages, p) {
    const sum = Object.fromEntries(stages.map(s => [s, 0]));
    let frames = 0, bytes = 0, checkUs = 0, checked = 0, full = { encode: 0, decode: 0 };
    const ch = channel();
    const add = (s, ms) => { sum[s] += ms; };
    for (let pass = -p.warmup; pass < p.passes; pass++) {
        if (pass === 0) for (const s of stages) sum[s] = 0;
        engine.restore();
        engine.reset();
        // The first frame holds everything (a system entry).
        let t0 = now();
        const e0 = engine.pack(engine.encode(p.from));
        let t1 = now();
        const f0 = engine.decode(structuredClone(e0[0], { transfer: e0[1] }));
        let t2 = now();
        if (pass >= 0) { full.encode += t1 - t0; full.decode += t2 - t1; }
        await engine.sink.stage(f0);
        engine.sink.apply(f0);
        for (let t = p.from; t < p.to; t++) {
            const a = now();
            engine.step(t);
            const b = now();
            const enc = engine.encode(t + 1);
            const c = now();
            const [message, transfer] = engine.pack(enc);
            const d = now();
            const { data, send, receive } = await ch.cross(message, transfer);
            const e = now();
            const frame = engine.decode(data);
            const f = now();
            const staged = engine.sink.stage(frame);
            const g = now();
            await staged;
            const h = now();
            engine.sink.apply(frame);
            const i = now();
            add('step', b - a); add('encode', c - b); add('pack', d - c); add('send', send); add('receive', receive);
            add('decode', f - e); add('apply', g - f + i - h);
            if (pass >= 0) { frames++; bytes += data.buffer?.byteLength ?? 0; }
        }
        // The same without inner timers: step + encode + pack.
        engine.restore();
        engine.reset();
        engine.encode(p.from);
        t0 = now();
        for (let t = p.from; t < p.to; t++) { engine.step(t); engine.pack(engine.encode(t + 1)); }
        if (pass >= 0) { checkUs += (now() - t0) * 1000; checked += p.to - p.from; }
    }
    ch.close();
    // The state hash, at eight states of the window.
    let hashMs = 0, hashes = 0;
    engine.restore();
    const gap = (p.to - p.from) / 8 | 0;
    for (let t = p.from; t < p.to; t++) {
        engine.step(t);
        if ((t + 1 - p.from) % gap === 0) {
            for (let k = 0; k < 5; k++) engine.digest();
            const t0 = now();
            for (let k = 0; k < 20; k++) engine.digest();
            hashMs += now() - t0;
            hashes += 20;
        }
    }
    const us = Object.fromEntries(stages.map(s => [s, sum[s] * 1000 / frames]));
    return { frames, bytesPerFrame: bytes / frames, us, checkUs: checkUs / checked,
        stepEncodePackUs: us.step + us.encode + us.pack,
        firstFrameUs: { encode: full.encode * 1000 / p.passes, decode: full.decode * 1000 / p.passes },
        hashUs: hashMs * 1000 / hashes, hash: engine.digest() };
}
const STAGES = ['step', 'encode', 'pack', 'send', 'receive', 'decode', 'apply'];

/** The prototype. `ts`: the ts_host.mjs exports (or the bundle's); `world`,
 * `gameData`: any harness world of the scene, for its serializer. */
export async function measureWasm(ts, { wasm, bundle, frames, world, gameData }, params = {}) {
    const p = { ...DEFAULTS, ...params };
    const eng = await loadWasmEngine(wasm);
    eng.loadBundle(bundle);
    const x = eng.exports, step = eng.rawStep();
    for (let t = 0; t < p.from; t++) { eng.applyFrame(frames[t]); step(); }
    eng.call('snapshot', 0);
    const names = componentNames(x);
    const serializer = world.resources.get(ts.SerializerResource);
    const engine = {
        restore() { eng.call('restore', 0); },
        reset() {
            x.bridge_reset();
            eng.call('bridge_events', 1);
            this.decoder = new Decoder(names, id => gameData.data.Weapon.getCached(id));
            this.sink = new ts.FrameSink(serializer, gameData);
        },
        step(t) { eng.applyFrame(frames[t]); step(); },
        encode() { return x.bridge_encode(); },
        pack(out) { const m = copyMessage(x, out); return [m, [m.buffer]]; },
        decode(m) { return this.decoder.decode(m); },
        digest() { return x.digest() >>> 0; },
    };
    const r = await measure(engine, STAGES, p);
    // The step alone, events off: what the prototype adds to the step itself.
    eng.call('bridge_events', 0);
    let ms = 0;
    for (let k = 0; k < p.passes; k++) { eng.call('restore', 0); const t0 = now(); for (let t = p.from; t < p.to; t++) engine.step(t); ms += now() - t0; }
    return { ...r, stepEventsOffUs: ms * 1000 / (p.passes * (p.to - p.from)) };
}

/** Today's bridge over the reduced TS world: DeltaFrameEncoder, then the frame
 * object itself crosses (structured clone, the packed shots transferred). */
export async function measureTs(ts, { frames, world, gameData, applyInputs }, params = {}) {
    const p = { ...DEFAULTS, ...params };
    for (let t = 0; t < p.from; t++) { applyInputs(world, frames[t]); world.step(); }
    const start = ts.snapshotWorld(world);
    const host = new ts.TsHost(world);
    const serializer = host.serializer;
    const frame0 = world.resources.get(ts.TimeResource).frame - p.from;
    const engine = {
        restore() { ts.restoreWorld(world, start, ts.deriveEntityComponents); },
        reset() {
            host.encoder.reset();
            host.events = [];
            host.forwarded = -1;
            this.sink = new ts.FrameSink(serializer, gameData);
        },
        step(t) { host.beforeStep(frame0 + t + 1); applyInputs(world, frames[t]); world.step(); },
        encode(tick) { return host.frame(frame0 + tick); },
        pack(frame) {
            const b = frame.packedProjectiles.data;
            return [frame, b.byteLength > 0 ? [b.buffer] : []];
        },
        decode(m) { return m; },
        digest() { return parseInt(ts.hashSimulationState(world).hash, 16); },
    };
    return measure(engine, STAGES, p);
}
