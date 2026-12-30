#!/usr/bin/env node
// Every change of a hold in a scene, in TS:
//   node ts_harness/hold_coverage.mjs scenes/hold_of_all.json [--check]     (or scenes/hold_full.json)
// --check, for hold_of_all: each thing that scene is for happened, with a röid's yield, another jünk and a mission's
// cargo in the hold; for hold_full: that in a hold without room the jünk that breeds came before the one that decays, and that
// with little room in the escorts' the smaller id moved there. Exit 1 if one did not.
import { applyInputs, buildSceneWorld } from './scene_world.mjs';
import { applyPlayerRecords, recordsByTick, stageRecords } from './player_scene.mjs';
import { encodeMissionInputs } from './missions_scene.mjs';
import { recordInputs } from './record_inputs.mjs';
import { readScene } from './visitors.mjs';

const scene = readScene(process.argv[2]), CHECK = process.argv.includes('--check');
const inputs = JSON.parse(JSON.stringify(await encodeMissionInputs(scene, await recordInputs(scene))));
const { world } = await buildSceneWorld(scene);
await stageRecords(world, inputs);
const part = (e, name) => [...e.components].find(([c]) => c.name === name)?.[1];
const look = () => {
    const holds = new Map(), all = [...world.entities];
    for (const [uuid, e] of all) { const c = part(e, 'Cargo'); if (c) holds.set(uuid, new Map(c)); }
    return { holds, boxes: all.filter(([, e]) => part(e, 'Debris')).length };
};
const text = h => [...h].map(([k, n]) => `${k} ${n}`).join(', ') || 'empty';
const tons = (at, uuid, key) => at.holds.get(uuid)?.get(key) ?? 0, empty = (at, uuid) => at.holds.get(uuid)?.size === 0;

const YIELDS = 'junk:nova:129', BREEDS = 'junk:nova:128', MISSION = 'mission:nova:128';
const allIn = (at, uuid) => [YIELDS, BREEDS, MISSION].every(k => tons(at, uuid, k) > 0);
const did = {}, note = (what, tick) => { (did[what] ??= []).push(tick); };
/** The two pilots of hold_full between two ticks: if the greater id, or the smaller number, came first it would be something else. */
function classifyFull(was, is, tick) {
    const all = (at, uuid) => [...at.holds.get(uuid).values()].reduce((a, b) => a + b, 0), more = (uuid, key) => tons(is, uuid, key) - tons(was, uuid, key);
    if (all(was, 'player0') === 15 && more('player0', BREEDS) === 0 && more('player0', YIELDS) === -1) note('no room to breed, then one decayed', tick);
    if (more('hold1', 'junk:nova:100') === 2 && more('player1', BREEDS) === 0 && more('hold1', BREEDS) === 1 && all(is, 'hold1') === 5) note('the escorts\' room went to the smaller id', tick);
}
/** What happened to alice (player0) and to the disabled pilot (player1) between two ticks. */
function classify(was, is, tick) {
    const more = (uuid, key) => tons(is, uuid, key) - tons(was, uuid, key), full = allIn(was, 'player0');
    if (more('player0', YIELDS) > 0 && is.boxes < was.boxes) note(full ? 'scooped, all aboard' : did.jettisoned ? 'scooped again' : 'scooped', tick);
    if (!empty(was, 'loot0') && empty(is, 'loot0') && allIn(is, 'player0')) note('took a hulk\'s', tick);
    if (full && more('player0', BREEDS) === 1 && more('player0', YIELDS) === -1) note('bred and decayed', tick);
    if (full && empty(is, 'player0')) note('jettisoned', tick);
    if (allIn(was, 'player1') && tons(is, 'player1', MISSION) > 0 && [YIELDS, BREEDS].every(k => tons(is, 'player1', k) === 0)) note('plundered', tick);
}

const FULL = scene.name === 'hold_full', records = recordsByTick(inputs);
let was = { holds: new Map(), boxes: 0 };
for (let tick = 0; tick <= inputs.frames.length; tick++) {
    if (tick) {
        applyInputs(world, scene, inputs.frames[tick - 1]);
        applyPlayerRecords(world, records, tick - 1);
        world.step();
    }
    const is = look();
    for (const [uuid, h] of CHECK ? [] : is.holds) if (!was.holds.has(uuid) || text(h) !== text(was.holds.get(uuid))) console.log(`${tick} ${uuid}: ${text(h)} (${is.boxes} boxes adrift)`);
    if (tick && CHECK) (FULL ? classifyFull : classify)(was, is, tick);
    was = is;
}
if (CHECK) {
    const lacks = (FULL ? ['no room to breed, then one decayed', 'the escorts\' room went to the smaller id'] : ['took a hulk\'s', 'scooped, all aboard', 'bred and decayed', 'jettisoned', 'scooped again', 'plundered']).filter(w => !did[w]);
    for (const [what, ticks] of Object.entries(did)) console.log(`${what}: ${ticks.length}, first at ${ticks[0]}`);
    if (lacks.length) { console.error(`never: ${lacks.join('; ')}`); process.exit(1); }
}
process.exit(0);
