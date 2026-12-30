// The bench worker: one engine, one scene, the shared protocol. A module
// worker of a cross-origin-isolated page (the server sends COOP/COEP), so
// performance.now() has the fine (5 us) resolution.
import { runProtocol, runTrace, timerResolution } from '../protocol.mjs';
import { makeWasmAdapter } from '../wasm_adapter.mjs';

const get = async (url, as) => {
    const r = await fetch(url);
    if (!r.ok) throw new Error(`${url}: ${r.status}`);
    return as === 'json' ? r.json() : as === 'text' ? r.text() : r.arrayBuffer();
};

onmessage = async ({ data: job }) => {
    try {
        const scene = await get(job.scene, 'json');
        const frames = (await get(job.inputs, 'json')).frames;
        let adapter;
        if (job.engine === 'ts') {
            const m = await import(job.tsBundle);
            adapter = await m.makeTsAdapter(scene, frames, job.mode, await get(job.seed, 'json'));
        } else {
            adapter = await makeWasmAdapter(await get(job.wasm), await get(job.bundle, 'text'), frames);
        }
        if (job.trace) {
            // Uploaded in parts of ~32 MB, never as one body: the bench200
            // trace is ~500 MB since the combat/travel stages, and a single
            // fetch() body that size crashes the renderer (rust/bench/README.md,
            // "Chrome harness"). Untimed, before the protocol, as before.
            const lines = runTrace(adapter, frames.length);
            const PART = 32 << 20;
            let part = 0;
            for (let i = 0; i < lines.length;) {
                let n = 0;
                const j0 = i;
                while (i < lines.length && (i === j0 || n + lines[i].length < PART)) n += lines[i++].length + 1;
                const body = lines.slice(j0, i).join('\n') + '\n';
                const r = await fetch(`/upload/${job.trace}?part=${part++}`, { method: 'POST', body });
                if (!r.ok) throw new Error(`trace upload failed (part ${part - 1}): ${r.status}`);
            }
        }
        const now = () => performance.now();
        const res = runProtocol(adapter, frames.length, job.params, now, (name, phase) => performance.mark(`bench:${phase}:${name}`));
        postMessage({
            ...res, crossOriginIsolated: self.crossOriginIsolated, timerResolutionMs: timerResolution(now),
            userAgent: navigator.userAgent, systems: adapter.systemCount,
        });
    } catch (e) {
        postMessage({ error: String(e && e.stack || e) });
    }
};
