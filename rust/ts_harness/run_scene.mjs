// The oracle run: node run_scene.mjs <scene.json> <inputs.json> <outDir> [--mode reduced|full] [--digest-every N] [--no-trace]
// Writes <outDir>/bundle.json (genesis for the Rust engine), <outDir>/bundle.ships.json (what TS makes of the ships that the engine makes itself) and
// <outDir>/ts_drops.jsonl (what TS itself drops of the inputs, by its own words: refused_alone.mjs) and
// <outDir>/ts_trace.jsonl (tick 0 = genesis, tick k = after k input ticks; --no-trace: digests alone, for a run of hours of play).
import fs from 'node:fs';
import path from 'node:path';
import { applyInputs, assertFullOrder, buildSceneWorld, makeBundle, readJson, traceLine, writeBundle } from './scene_world.mjs';
import { readScene } from './visitors.mjs';
import { stageInputShips } from './missions_scene.mjs';
import { applyPlayerRecords, recordsByTick, stageRecords, whatItDrops } from './player_scene.mjs';
import { withoutDropped } from './dropped.mjs';
import { restoreWorld, snapshotWorld } from 'nova_ecs/plugins/snapshot_plugin';
import { deriveEntityComponents } from 'nova/dist/src/nova_plugin/core/index.js';
import { checkTokens, digestEveryArg, digestLine, isCheckpoint } from './digest.mjs';

const [scenePath, inputsPath, outDir] = process.argv.slice(2);
const mode = process.argv.includes('--mode') ? process.argv[process.argv.indexOf('--mode') + 1] : 'reduced';
const scene = readScene(scenePath);
const inputs = readJson(inputsPath);
fs.mkdirSync(outDir, { recursive: true });
// --drop A,B (full mode only): also remove these systems, e.g. the
// collision systems for a stage that has none, to check the reduced world
// against everything else the full world runs (compare_full.mjs).
const drop = process.argv.includes('--drop') ? process.argv[process.argv.indexOf('--drop') + 1].split(',') : [];
const { world, gameData } = await buildSceneWorld(scene, mode, drop);
await stageRecords(world, inputs);
const missionShips = await stageInputShips(scene, world, gameData, inputs); // missions track
if (mode === 'reduced') {
    writeBundle(path.join(outDir, 'bundle.json'), await makeBundle(scene, world, gameData, inputs, missionShips));
}
const out = fs.openSync(path.join(outDir, mode === 'reduced' ? 'ts_trace.jsonl' : 'ts_full_trace.jsonl'), 'w');
// The whole-state digest (hashSimulationState) at the checkpoints
// (digest.mjs isCheckpoint); checkTokens proves the token re-derivation the
// comparator's diagnostics use still reproduces it.
const dig = fs.openSync(path.join(outDir, mode === 'reduced' ? 'ts_digest.jsonl' : 'ts_full_digest.jsonl'), 'w');
const last = inputs.frames.length;
const every = digestEveryArg();
const digest = tick => {
    if (!isCheckpoint(tick, last, every)) return;
    checkTokens(world);
    fs.writeSync(dig, JSON.stringify(digestLine(world, tick)) + '\n');
};
const trace = tick => { if (!process.argv.includes('--no-trace')) fs.writeSync(out, JSON.stringify(traceLine(world, tick)) + '\n'); };
trace(0);
digest(0);
const records = recordsByTick(withoutDropped(inputs)), drops = [];
// (Where the engine alone drops something, TS is asked first what it says of it: it applies all of the tick's inputs, and goes back.)
const asked = new Set((inputs.dropped ?? []).filter(d => !d.ts).map(d => d.tick)), whole = recordsByTick(inputs);
for (let t = 0; t < inputs.frames.length; t++) {
    applyInputs(world, scene, inputs.frames[t]);
    let said;
    if (asked.has(t)) {
        const before = snapshotWorld(world);
        said = whatItDrops(() => applyPlayerRecords(world, whole, t));
        restoreWorld(world, before, deriveEntityComponents);
        applyPlayerRecords(world, records, t);
    } else said = whatItDrops(() => applyPlayerRecords(world, records, t));
    for (const x of said) drops.push(JSON.stringify({ tick: t, said: x }) + '\n');
    world.step();
    trace(t + 1);
    digest(t + 1);
}
fs.writeFileSync(path.join(outDir, 'ts_drops.jsonl'), drops.join(''));
fs.closeSync(out);
fs.closeSync(dig);
assertFullOrder(world);
console.log(`${mode} TS world: ${world.systemNames.length} systems, ${inputs.frames.length} ticks -> ${outDir}`);
process.exit(0);
