// node survey.mjs <scene.json> <inputs.json>: what crosses the bridge today,
// per presented frame (one tick per frame), counted from the real
// DeltaFrameEncoder over the reduced TS world.
import { applyInputs, buildSceneWorld, readJson } from '../../ts_harness/scene_world.mjs';
import { TsHost } from './ts_host.mjs';
const [scenePath, inputsPath] = process.argv.slice(2);
const scene = readJson(scenePath), { frames } = readJson(inputsPath);
const { world } = await buildSceneWorld(scene);
const host = new TsHost(world);
const first = host.frame(0);
const changed = {}, removed = {}, added = {}, events = {}, evBytes = {}, bytes = {};
const n = { frames: 0, changedEntities: 0, addedEntities: 0, removedEntities: 0, shots: 0, json: 0 };
const inc = (o, k, v = 1) => { o[k] = (o[k] ?? 0) + v; };
for (let t = 0; t < frames.length; t++) {
    applyInputs(world, scene, frames[t]);
    host.beforeStep(t + 1);
    world.step();
    const f = host.frame(t + 1);
    n.frames++;
    n.changedEntities += f.changed.length;
    n.addedEntities += f.added.length;
    n.removedEntities += f.removed.length;
    n.shots += f.packedProjectiles.count;
    for (const [, d] of f.changed) {
        for (const [c, v] of d.changed) { inc(changed, c); inc(bytes, c, JSON.stringify(v)?.length ?? 4); }
        for (const c of d.removed) inc(removed, c);
    }
    for (const [, e] of f.added) for (const [c] of e.components) inc(added, c);
    for (const e of f.events) { inc(events, e.name); inc(evBytes, e.name, JSON.stringify(e).length); }
}
const per = o => Object.fromEntries(Object.entries(o).sort((a, b) => b[1] - a[1]).map(([k, v]) => [k, +(v / n.frames).toFixed(3)]));
console.log(JSON.stringify({ scene: scene.name, firstFrame: { entities: first.added.length, shots: first.packedProjectiles.count },
    perFrame: per(n), changed: per(changed), changedJsonBytes: per(bytes), componentsRemoved: per(removed), added: per(added), events: per(events), eventJsonBytes: per(evBytes) }, null, 1));
process.exit(0);
