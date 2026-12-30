// Protocol adapter for the wasm build (crates/sim_wasm through
// ts_harness/wasm_engine.mjs). Every call crosses the JS/wasm boundary the
// way a game worker would: inputs are written as bytes into wasm memory per
// tick (apply), and display() copies display_state() out of linear memory.
import { loadWasmEngine } from '../ts_harness/wasm_engine.mjs';
import { SLOT_GENESIS, RING_BASE, RING_SIZE } from './protocol.mjs';

export async function makeWasmAdapter(wasmBytes, bundleText, frames) {
    const eng = await loadWasmEngine(wasmBytes);
    eng.loadBundle(bundleText);
    const x = eng.exports, step = eng.rawStep();
    // (A tick that failed would be timed as one that did its work.)
    const ok = (r, what) => { if (r !== 0) throw new Error(`${what}: ${eng.why()}`); };
    ok(x.snapshot(SLOT_GENESIS), 'snapshot');
    let ri = 0;
    return {
        hasDisplay: true,
        snapshot: s => ok(x.snapshot(s), 'snapshot'),
        restore: s => ok(x.restore(s), 'restore'),
        apply: t => eng.applyFrame(frames[t]),
        step,
        ringSnapshot: () => { ok(x.snapshot(RING_BASE + ri), 'snapshot'); ri = (ri + 1) % RING_SIZE; },
        ringSlot: s => ok(x.snapshot(RING_BASE + s), 'snapshot'),
        ringStart: () => { ri = 0; },
        display: () => eng.displayState(),
        trace: tick => eng.traceLine(tick),
        memoryBytes: () => x.memory.buffer.byteLength,
        digest: () => x.digest() >>> 0,
    };
}
