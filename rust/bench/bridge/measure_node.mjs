// node measure_node.mjs <ts bundle.mjs> <seed.json> <scene.json> <inputs.json> ts
// node measure_node.mjs ... wasm <sim_wasm.wasm> <bundle.json>      -> one JSON line
// BRIDGE_PARAMS='{"passes":4}'
import fs from 'node:fs';
import path from 'node:path';
import { measureTs, measureWasm } from './measure.mjs';
const [tsBundle, seed, scenePath, inputs, engine, wasm, bundle] = process.argv.slice(2);
const json = p => JSON.parse(fs.readFileSync(p, 'utf8'));
const ts = await import('file://' + path.resolve(tsBundle));
const scene = json(scenePath), { frames } = json(inputs), params = JSON.parse(process.env.BRIDGE_PARAMS ?? '{}');
const gameData = ts.seededGameData(json(seed));
const { world } = await ts.buildSceneWorld(scene, 'reduced', [], gameData);
const res = engine === 'ts'
    ? await measureTs(ts, { frames, world, gameData, applyInputs: (w, f) => ts.applyInputs(w, scene, f) }, params)
    : await measureWasm(ts, { frames, world, gameData, wasm: fs.readFileSync(wasm), bundle: fs.readFileSync(bundle, 'utf8') }, params);
console.log(JSON.stringify({ scene: scene.name, engine, ...res }));
process.exit(0);
