import { parentPort, workerData } from 'node:worker_threads';
import v8 from 'node:v8';
import vm from 'node:vm';

/** In a worker thread: the build's own simulation worker, as in a browser.
 * (kept_worker_check.mjs, whose messages with `check` are for this file.) */
const { bundle, origin, seed } = workerData;
v8.setFlagsFromString('--expose-gc');
const collect = vm.runInNewContext('gc');
const ask = globalThis.fetch;
const memories = [];
const instantiate = WebAssembly.instantiate;
WebAssembly.instantiate = async (...args) => {
    const made = await instantiate.apply(WebAssembly, args);
    const { exports } = made.instance ?? made;
    // (Node's own fetch has a wasm too.)
    if (exports.load_room) { memories.push(new WeakRef(exports.memory)); }
    return made;
};
Object.assign(globalThis, {
    addEventListener: parentPort.addEventListener.bind(parentPort),
    removeEventListener: parentPort.removeEventListener.bind(parentPort),
    postMessage: parentPort.postMessage.bind(parentPort),
    fetch: (path, ...rest) => ask(new URL(path, origin), ...rest),
});
let state = seed;
Math.random = () => {
    state = (state + 0x6D2B79F5) | 0;
    let t = Math.imul(state ^ (state >>> 15), state | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
for (const level of ['log', 'info', 'warn', 'error']) {
    console[level] = (...said) => parentPort.postMessage({ check: 'said', level, said: said.map(x => String(x?.stack ?? x)).join(' ').slice(0, 600) });
}
// (First: what comes before there is anybody to hear it is kept, as in a browser.)
await import(bundle);
parentPort.on('message', async ({ check, ms }) => {
    if (check === 'memory') {
        // (What was left is let go of in later turns.)
        for (let i = 0; i < 3; i++) { await new Promise(resolve => setTimeout(resolve, 20)); collect(); }
        const live = memories.map(memory => memory.deref()).filter(Boolean);
        parentPort.postMessage({ check: 'memory', heap: process.memoryUsage().heapUsed, buffers: process.memoryUsage().arrayBuffers, started: memories.length,
            wasm: live.reduce((sum, memory) => sum + memory.buffer.byteLength, 0) });
    } else if (check === 'busy') {
        const until = performance.now() + ms;
        while (performance.now() < until) { /* as at a long tick */ }
    }
});
