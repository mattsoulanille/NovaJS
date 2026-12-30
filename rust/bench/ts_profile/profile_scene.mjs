// node --import ./hook.mjs profile_scene.mjs <scene.json> <inputs.json> <reduced|full> [reps=12] [K=60]
// A bench scene through the real driver (RollbackSimulation) in Node, for
// hook.mjs to time per system: warm up over the scene, then K-tick rollbacks
// at the bench protocol's eight points in turn. TS_PROFILE_OUT as for
// run_full.sh; prints the median and mean rollback.
import '../../ts_harness/own_checkout.mjs';
import fs from 'node:fs';
import { RollbackSimulation } from 'nova_ecs/plugins/rollback_plugin';
import { TimeResource } from 'nova_ecs/plugins/time_plugin';
import { deriveEntityComponents } from 'nova/dist/src/nova_plugin/core/entity_factory.js';
import { ROLLBACK_HISTORY_CAPACITY } from 'nova/dist/src/communication/simulation_bridge_host.js';
import { applyInputs, buildSceneWorld } from '../../ts_harness/scene_world.mjs';
import { DEFAULT_PARAMS, pointTicks } from '../protocol.mjs';

/** Times `reps` K-tick rollbacks of `world` (just built) over the scene's
 * points; under hook.mjs, warm-up rollbacks go to their own phase. */
export async function profileWorld(world, scene, frames, k, reps) {
    const frame0 = world.resources.get(TimeResource).frame;
    const sim = new RollbackSimulation(world, {
        applyInputs: (w, f) => applyInputs(w, scene, f),
        complete: deriveEntityComponents,
        capacity: ROLLBACK_HISTORY_CAPACITY,
    });
    for (let t = 0; t < frames.length; t++) sim.setInputs(frame0 + t + 1, frames[t]);
    const P = globalThis.__tsProfile;
    const samples = [];
    for (const point of pointTicks(frames.length, { ...DEFAULT_PARAMS, ks: [k] })) {
        while (sim.tick < frame0 + point + k) sim.step();
        // (Untimed: the first point compiles the code, as the bench's warm-up does.)
        if (P) P.warming = true;
        for (let i = samples.length ? 1 : 6; i > 0; i--) sim.rollbackTo(frame0 + point);
        if (P) P.warming = false;
        for (let i = 0; i < Math.ceil(reps / 8); i++) {
            const t0 = performance.now();
            sim.rollbackTo(frame0 + point);
            samples.push(performance.now() - t0);
            await new Promise(r => setImmediate(r));
        }
    }
    samples.sort((a, b) => a - b);
    return `${scene.name} rollback_k${k} (RollbackSimulation): median ${samples[samples.length >> 1].toFixed(1)} ms, `
        + `mean ${(samples.reduce((a, b) => a + b) / samples.length).toFixed(1)} ms, n ${samples.length}`;
}

if (process.argv[1].endsWith('profile_scene.mjs')) {
    const [scenePath, inputsPath, mode, reps = '12', k = '60'] = process.argv.slice(2);
    const scene = JSON.parse(fs.readFileSync(scenePath, 'utf8'));
    const frames = JSON.parse(fs.readFileSync(inputsPath, 'utf8')).frames;
    const { world } = await buildSceneWorld(scene, mode);
    console.log(`ts-${mode} ${await profileWorld(world, scene, frames, Number(k), Number(reps))}`);
    process.exit(0);
}
