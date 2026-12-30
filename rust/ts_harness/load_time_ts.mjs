#!/usr/bin/env node
// A room to join in the middle of, and how long TypeScript's late joiner takes for it, to compare load_time.mjs with (DESIGN_BASELINE.md 6.3):
//   node ts_harness/load_time_ts.mjs <scene.json> <start> --at <tick> [--ticks 400] [--data installed|stock] [--runs 9] [--behind 1000] [--make]
// TS plays the scene to `--at`, with all its systems and no records (so a scene without pilots who do anything), and `<start>.bundle.json` and `.inputs.json` are what a joiner gets
// there, for load_time.mjs and nova_sim. `<start>.digest.jsonl`: TS's digest of each of the `--ticks` after it, for compare_digests.mjs. --make: no more than that.
// Then the joiner, in this process, each time in a world of its own:
//   the world      its system without anybody in it (a client has it before it asks to join)
//   the baseline   what stands in the snapshot staged, and the snapshot put into the world
//   catching up    as load_time.mjs has it, by the ticks as they took here
// The first run is by itself: nothing is compiled yet then, as in a page that was just opened.
// --data: the game data that are installed on this machine, all of them (local_data.mjs), as a joiner's bundle has them (3.7), and not a fight's own (the seed.json of real_probe.mjs). Its scene.json is a scene for this. ONLY into rust/out, and never its figures into a file of the repository.
// All records that the room needs are read and parsed before the clock starts: TS plays the scene first, in this process, with the same data.
// It says nothing of the wire, of fetching the data, nor of the snapshot that a client takes of every tick. For a quiet machine.
import './own_checkout.mjs';
import fs from 'node:fs';
import path from 'node:path';
import v8 from 'node:v8';
import { performance } from 'node:perf_hooks';
import { clean, median, ms, tell } from './catch_up.mjs';
import { digestOf } from './digest.mjs';
import { buildSceneWorld, copyOf, makeBundle, RUST_DIR, sceneGameData, SLICES, writeBundle } from './scene_world.mjs';
import { crossed } from './wire_baseline.mjs';
const { makeSystem } = await import('nova/dist/src/nova_plugin/make_system.js');
const { deriveEntityComponents } = await import('nova/dist/src/nova_plugin/core/entity_factory.js');
const { loadWireSnapshotGameData } = await import('nova/dist/src/nova_plugin/spawn/index.js');
const { restoreWireWorldSnapshot, wireSnapshotWorld } = await import('nova_ecs/plugins/snapshot_plugin');

const args = process.argv.slice(2), option = (name, or) => { const i = args.indexOf(name); return i < 0 ? or : args.splice(i, 2)[1]; };
const flag = name => { const i = args.indexOf(name); return i >= 0 && !!args.splice(i, 1); };
const AT = Number(option('--at')), TICKS = Number(option('--ticks', 400)), DATA = option('--data'), RUNS = Number(option('--runs', 9)), BEHIND = Number(option('--behind', 1000)), MAKE = flag('--make'), [SCENE, START] = args;
if (args.length !== 2 || !(AT > 1) || !(TICKS > 0) || !(RUNS >= 1)) { console.error('usage: load_time_ts.mjs <scene.json> <start> --at <tick> [--ticks N] [--data installed|stock] [--runs N] [--behind ms] [--make]'); process.exit(2); }
if (DATA && !path.resolve(START).startsWith(path.join(RUST_DIR, 'out') + path.sep)) throw new Error('real data stays in rust/out');
if (DATA) process.env.NOVA_LOCAL_DATA = DATA;
const say = console.log;
console.log = console.warn = console.info = console.debug = () => { };

const scene = JSON.parse(fs.readFileSync(SCENE, 'utf8'));
if ([...scene.players ?? [], ...scene.arrivals ?? []].some(p => p.keys?.length || p.inputs?.length || 'tick' in p)) throw new Error(`${SCENE} has records`);
scene.slice = 'missions';
const gameData = await sceneGameData(scene);
let rows, sent, entities;
{
    const { world } = await buildSceneWorld(structuredClone(scene), 'full', [], gameData);
    for (let t = 1; t < AT; t++) world.step();
    const snapshot = crossed(wireSnapshotWorld(world), AT), inputs = { ships: [], frames: Array.from({ length: TICKS }, () => []), records: [] };
    fs.mkdirSync(path.dirname(START), { recursive: true });
    const bundle = copyOf(await makeBundle(scene, world, gameData, inputs, [], { baseline: { tick: AT, ...snapshot } }));
    bundle.systemOrder = bundle.systemOrder.filter(s => SLICES.missions.includes(s));
    rows = ['Ship', 'Weapon', 'Outfit', 'Govt'].map(t => `${Object.keys(bundle.gameData[t]).length} ${t}`).join(', ');
    [sent, entities] = [v8.serialize(bundle.baseline), bundle.baseline.entities.length];
    writeBundle(`${START}.bundle.json`, bundle);
    fs.writeFileSync(`${START}.inputs.json`, JSON.stringify(inputs));
    const digests = [];
    for (let t = 0; ; t++) { digests.push(JSON.stringify({ tick: t, ...digestOf(world) })); if (t === TICKS) break; world.step(); }
    fs.writeFileSync(`${START}.digest.jsonl`, `${digests.join('\n')}\n`);
}
say(`${path.basename(START)}: a bundle with ${rows}`);
if (MAKE) process.exit(0);

const runs = [], worlds = [];
for (let k = 0; k <= RUNS; k++) {
    const snapshot = v8.deserialize(sent);
    clean();
    const began = performance.now(), world = await makeSystem(scene.system, gameData, 'worker', { npcs: false }), made = performance.now();
    await loadWireSnapshotGameData(world, snapshot);
    restoreWireWorldSnapshot(world, snapshot, deriveEntityComponents);
    const load = performance.now() - made, step = Array.from({ length: TICKS }, () => { const t = performance.now(); world.step(); return performance.now() - t; });
    worlds.push(made - began);
    runs.push({ load, step });
}
const [first, ...others] = runs, loads = others.map(r => r.load);
say(`${path.basename(START)}, TypeScript: ${entities} entities, at tick ${AT}; ${RUNS} runs, and one before them`);
say(`when the clock starts: the baseline is there taken from the wire, as objects; all records of the room are parsed and in memory, for the scene was played here before; the joiner's world is made without anybody in it (told apart). The wire and fetching the data are not in it`);
say(`the world       ${ms(median(worlds.slice(1)))} (the first ${ms(worlds[0])})\nthe baseline    ${ms(median(loads))} (${ms(Math.min(...loads))} to ${ms(Math.max(...loads))}; the first ${ms(first.load)})`);
say(tell(others, BEHIND).text);
say(`the first run:\n${tell([first], BEHIND).text.split('\n').filter(l => l.includes('worst')).map(l => l.replace(', worst: ', ':')).join('\n')}`);
process.exit(0);
