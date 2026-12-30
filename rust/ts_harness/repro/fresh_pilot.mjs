#!/usr/bin/env node
// Whether the engine takes a brand-new pilot, as the client makes one of the chär (DESIGN_DERIVE.md section 6.5).
//   node rust/ts_harness/repro/fresh_pilot.mjs <nova_sim> <scratch dir>
//     exit 0: taken, and played as TS does; 1: not; 2: the script itself failed
// chär Status1-4 is negated in the systems of the gövt's enemies (reputation/system_records.ts
// initialRecordsFromGovtStatuses), and the negative of a status of 0 is -0: it is in the ship's
// SystemLegalRecords, crosses the wire as it is, and is hashed as -0.
import '../own_checkout.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { LegalGeographyResource } from 'nova/dist/src/nova_plugin/reputation/reputation_plugin.js';
import { initialRecordsFromGovtStatuses } from 'nova/dist/src/nova_plugin/reputation/system_records.js';
import { buildSceneWorld, makeBundle, plainText, writeBundle } from '../scene_world.mjs';
import { applyPlayerRecords, recordsByTick, stageRecords } from '../player_scene.mjs';
import { recordInputs } from '../record_inputs.mjs';
import { digestOf } from '../digest.mjs';

const [NATIVE, DIR] = process.argv.slice(2);
if (!NATIVE || !DIR) { console.error('usage: fresh_pilot.mjs <nova_sim> <scratch dir>'); process.exit(2); }
const say = console.log;
console.log = console.warn = console.error = console.info = console.debug = () => { };
for (const e of ['uncaughtException', 'unhandledRejection']) process.on(e, x => { say(x?.stack ?? x); process.exit(2); });
fs.mkdirSync(DIR, { recursive: true });

const base = { name: 'fresh_pilot', slice: 'missions', system: 'nova:128', ticks: 300, inputSeed: 1, ships: [], npcs: [], players: [] };
const { world: any, gameData } = await buildSceneWorld(structuredClone(base));
const [chär] = (await gameData.ids).PlayerStart ?? ['nova:128'];
const { govtStatuses } = await gameData.data.PlayerStart.get(chär);
const records = [...initialRecordsFromGovtStatuses(govtStatuses, any.resources.get(LegalGeographyResource))];
say(`chär ${chär}: ${JSON.stringify(govtStatuses)} -> records ${plainText(records)}`);
let bad = 0;
for (const [what, rows] of [['as the client makes it', records], ['every -0 made 0', records.map(([s, r]) => [s, r + 0])]]) {
    const scene = { ...base, arrivals: [{ uuid: 'pilot', peerId: 'a', shipId: 'nova:128', tick: 10, x: 0, y: 0, rotation: 0, vx: 0, vy: 0,
        pilot: { SystemLegalRecords: rows }, keys: [['accelerate', 20, 90], ['firePrimary', 30, 200]] }] };
    const inputs = await recordInputs(structuredClone(scene));
    const { world } = await buildSceneWorld(structuredClone(scene));
    await stageRecords(world, inputs);
    const file = path.join(DIR, 'fresh_pilot');
    writeBundle(`${file}.bundle.json`, await makeBundle(scene, world, gameData, inputs, []));
    fs.writeFileSync(`${file}.inputs.json`, plainText(inputs));
    const r = spawnSync(NATIVE, ['run', `${file}.bundle.json`, `${file}.inputs.json`, '/dev/null', '--digest', `${file}.digest.jsonl`, '--digest-every', '1'], { encoding: 'utf8' });
    let said;
    if (r.status !== 0) said = `REFUSED ${r.stderr.trim().split('\n')[0]}`;
    else {
        const by = recordsByTick(inputs), rust = fs.readFileSync(`${file}.digest.jsonl`, 'utf8').trim().split('\n').map(l => JSON.parse(l).hash);
        let differs = digestOf(world).hash === rust[0] ? undefined : 0;
        for (let t = 0; t < scene.ticks; t++) {
            applyPlayerRecords(world, by, t);
            world.step();
            if (differs === undefined && digestOf(world).hash !== rust[t + 1]) differs = t + 1;
        }
        said = differs === undefined ? 'digest as TS at every tick' : `FIRST DIFFERENCE at tick ${differs}`;
    }
    if (!/as TS/.test(said)) bad++;
    say(`${what}: ${said}`);
}
process.exit(bad ? 1 : 0);
