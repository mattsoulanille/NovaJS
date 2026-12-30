// Prints how the players' TS state changes over a scene (credits, cargo,
// aggression, boarded, shots in the air that are theirs), to see that a scene
// exercises what it is for:
//   node player_probe.mjs <scene.json> <inputs.json>
import { applyInputs, buildSceneWorld, readJson } from './scene_world.mjs';
import { stageInputShips } from './missions_scene.mjs';
import { applyPlayerRecords, recordsByTick, stageRecords } from './player_scene.mjs';

const [scene, inputs] = process.argv.slice(2, 4).map(readJson);
const { world, gameData } = await buildSceneWorld(scene, 'reduced', []);
await stageInputShips(scene, world, gameData, inputs);
await stageRecords(world, inputs);
const records = recordsByTick(inputs);
const plain = v => v instanceof Map ? Object.fromEntries([...v].map(([k, x]) => [k, plain(x)]))
    : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, plain(x)])) : v;
const last = new Map();
const names = process.argv[4]?.split(',') ?? ['Credits', 'Cargo', 'CargoComponent', 'Boarded', 'AggressionComponent', 'ReinforcementCalls', 'NoRespawn', 'TurretAim', 'ActiveSecondaryWeapon'];
for (let t = 0; t <= inputs.frames.length; t++) {
    for (const [id, e] of world.entities) {
        const npc = [...e.components].find(([c]) => c.name === 'NpcComponent')?.[1];
        const seen = [...e.components].filter(([c]) => names.includes(c.name)).map(([c, v]) => [c.name, plain(v)]);
        if (npc) seen.push(['aggressor', npc.aggressor], ['pacifiedFrom', plain(npc.pacifiedFrom)]);
        for (const [name, v] of seen) {
            // Not the clocks inside: a change of who or what counts.
            const s = JSON.stringify(v, (k, x) => typeof x === 'number' && /time|until|last|at$/i.test(k) ? 'T' : x) ?? '-';
            if ((last.get(`${id} ${name}`) ?? '-') !== s) console.log(`t${t} ${id} ${name} ${s}`);
            last.set(`${id} ${name}`, s);
        }
    }
    if (t === inputs.frames.length) break;
    applyInputs(world, scene, inputs.frames[t]);
    applyPlayerRecords(world, records, t);
    world.step();
}
process.exit(0);
