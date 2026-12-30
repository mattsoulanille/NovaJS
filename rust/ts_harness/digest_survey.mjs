// node digest_survey.mjs <scene.json> <inputs.json> [--every N] [--samples K]
// Runs the scene's reduced TS world and lists, per entity kind (trace kind,
// else the uuid's stem), every component hashWorld hashes, its codec kind,
// up to K distinct token shapes (numbers elided), and each entity name
// pattern: what the Rust digest must reproduce for this scene.
import { buildSceneWorld, readJson, applyInputs, kindOf } from './scene_world.mjs';
import { applyPlayerRecords, recordsByTick, stageRecords } from './player_scene.mjs';
import { digestTokens, checkTokens } from './digest.mjs';

const scene = readJson(process.argv[2]), inputs = readJson(process.argv[3]);
const opt = (f, d) => process.argv.includes(f) ? Number(process.argv[process.argv.indexOf(f) + 1]) : d;
const every = opt('--every', 1), samples = opt('--samples', 3);
const { world } = await buildSceneWorld(scene);
await stageRecords(world, inputs);
const seen = new Map(), names = new Map();
const visit = () => {
    checkTokens(world);
    for (const e of digestTokens(world).entities) {
        const k = kindOf(world.entities.get(e.uuid)) ?? e.uuid.replace(/[ :]?[\w:]*\d+$/, '');
        const nk = `${k} ${e.uuid.replace(/\d+$/, 'N')}`;
        (names.get(nk) ?? names.set(nk, new Set()).get(nk)).add(e.name);
        for (const c of e.comps) {
            const key = `${k}\t${c.name}\t${c.kind}`;
            const set = seen.get(key) ?? seen.set(key, new Set()).get(key);
            if (set.size < samples) set.add(JSON.stringify(c.tokens).replace(/"n","[0-9a-f]{16}"/g, '"n",#'));
        }
    }
};
visit();
for (let t = 0; t < inputs.frames.length; t++) {
    applyInputs(world, scene, inputs.frames[t]);
    applyPlayerRecords(world, recordsByTick(inputs), t);
    world.step();
    if ((t + 1) % every === 0) visit();
}
for (const [k, v] of names) console.log(`NAME\t${k}\t${[...v].map(n => JSON.stringify(n)).join(' ')}`);
for (const [k, v] of [...seen].sort()) {
    console.log(k);
    for (const s of v) console.log(`    ${s.slice(0, 600)}`);
}
process.exit(0);
