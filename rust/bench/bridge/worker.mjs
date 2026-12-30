// Chrome worker for the bridge measurement: job { engine, scene, inputs,
// seed, tsBundle, wasm?, bundle?, params } (bench_chrome.mjs, `worker`).
import { measureTs, measureWasm } from './measure.mjs';

const get = async (url, as) => {
    const r = await fetch(url);
    if (!r.ok) throw new Error(`${url}: ${r.status}`);
    return as === 'json' ? r.json() : as === 'text' ? r.text() : r.arrayBuffer();
};

onmessage = async ({ data: job }) => {
    try {
        const ts = await import(job.tsBundle);
        const scene = await get(job.scene, 'json'), { frames } = await get(job.inputs, 'json');
        const gameData = ts.seededGameData(await get(job.seed, 'json'));
        const { world } = await ts.benchWorld(scene, 'reduced', gameData);
        const common = { frames, world, gameData };
        const res = job.engine === 'ts'
            ? await measureTs(ts, { ...common, applyInputs: (w, f) => ts.applyInputs(w, scene, f) }, job.params)
            : await measureWasm(ts, { ...common, wasm: await get(job.wasm), bundle: await get(job.bundle, 'text') }, job.params);
        postMessage({ ...res, crossOriginIsolated: self.crossOriginIsolated });
    } catch (e) {
        postMessage({ error: String(e && e.stack || e) });
    }
};
