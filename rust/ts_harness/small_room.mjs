#!/usr/bin/env node
// A small room for replay_rooms.mjs that needs no server: node small_room.mjs <file.room> [--moved]
// Two pilots come in, give inputs of many kinds and go on; TS plays it, and its digests are the recording's. plants.mjs has the
// engine lose one of those inputs without a word, or with a wrong one (inputs_lost): the replay must tell.
// --moved: cat comes in as well, who moves over into a ship that was won (captureShip) and shoots from it, and TS gives what a late joiner
// gets before that tick, right after it and later: replay_rooms.mjs --baselines all.
import './own_checkout.mjs';
import fs from 'node:fs';
import v8 from 'node:v8';

const log = console.log;
console.log = console.warn = console.info = console.debug = () => { };
const { makeSystem } = await import('nova/dist/src/nova_plugin/make_system.js');
const { hashSimulationState } = await import('nova/dist/src/nova_plugin/simulation_digest.js');
const { applyInputRecords, loadInputRecordsGameData } = await import('nova/dist/src/communication/simulation_input.js');
const { ShipComponent } = await import('nova/dist/src/nova_plugin/ship/index.js');
const { wireSnapshotWorld } = await import('nova_ecs/plugins/snapshot_plugin');
const { sceneGameData } = await import('./scene_world.mjs');
const { loadPlayerData } = await import('./player_scene.mjs');
const { recordInputs } = await import('./record_inputs.mjs');
const { encodeMissionInputs } = await import('./missions_scene.mjs');

const MOVED = process.argv.includes('--moved'), MOVE = 160;
const at = (x, y) => ({ x, y, rotation: 0, vx: 0, vy: 0 }), TICKS = 420;
const scene = { name: 'small_room', slice: 'missions', system: 'nova:128', inputSeed: 5, ticks: TICKS, ships: [], npcs: [], players: [], patches: {}, arrivals: [
    { uuid: 'ann', peerId: 'p-ann', tick: 5, shipId: 'nova:129', ...at(-200, -300), outfits: [['nova:128', 2]],
        keys: [['accelerate', 30, 90], ['firePrimary', 60, 150], ['turnLeft', 100, 110], ['accelerate', 200, 330]],
        // (Of the last ones no digest of a tick tells: a key that does nothing here, and what is taken back at once.)
        inputs: [[40, { kind: 'setTarget', target: 'bob' }], [50, { kind: 'setPlanetTarget', target: 'planet nova:128' }], [70, { kind: 'setTurretAim', accurate: true }],
            [80, { kind: 'analogControl', heading: 1, throttle: 0.5 }], [95, { kind: 'analogControl', heading: null, throttle: null }], [120, { kind: 'jettisonCargo' }],
            [340, { kind: 'setTurretAim', accurate: false }], [340, { kind: 'setTurretAim', accurate: true }]] },
    { uuid: 'bob', peerId: 'p-bob', tick: 9, shipId: 'nova:130', ...at(300, 100), outfits: [], keys: [['accelerate', 20, 60], ['map', 250, 260]],
        inputs: [[140, { kind: 'setTarget', target: 'ann' }], [141, { kind: 'setTarget', target: null }]] },
] };
if (MOVED) {
    scene.records = [{ tick: 100, peerId: 'server', seq: 900, inputs: [{ kind: 'roomSpeed', speed: 2 }] }];
    // (No shot under way before those ticks: the engine loads no such baseline yet. ann holds a key through the tick of the move, bob has let one go.)
    scene.arrivals[0].keys = [['accelerate', 30, 90], ['turnLeft', 150, 170], ['firePrimary', 300, 360]];
    scene.arrivals.push({ uuid: 'cat', peerId: 'p-cat', tick: 12, shipId: 'nova:129', ...at(-700, 400), outfits: [['nova:128', 2]], cargo: [['cargo:1', 5]],
        keys: [['firePrimary', 210, 300], ['accelerate', 220, 260]], inputs: [[60, { kind: 'setTarget', target: 'ann' }], [MOVE, { kind: 'captureShip', capture: { name: 'Prize' } }], [220, { kind: 'setTarget', target: 'prize' }]],
        fleet: [{ uuid: 'prize', shipId: 'nova:128', ...at(-660, 440), aiType: 3, govt: 'nova:130', owner: 'p-cat', shield: 0, armor: 1 }],
        pilot: { Credits: { credits: 900 }, Boarding: { target: 'prize', creditsAvailable: 50, ammoAvailable: 0, captureOdds: 75, cargoTaken: false, creditsTaken: false, fuelTaken: false, ammoTaken: false, capture: 'succeeded', crimeApplied: true } } });
}
const inputs = await encodeMissionInputs(scene, await recordInputs(structuredClone(scene)));
const records = inputs.records.map(r => ({ ...r, tick: r.tick + 1 }));
const gameData = await sceneGameData({ slice: 'missions' });
await loadPlayerData(gameData);
const world = await makeSystem('nova:128', gameData, 'node'), hashes = {}, baselines = [];
await loadInputRecordsGameData(world, structuredClone(records));
for (let t = 1; t <= TICKS; t++) {
    const now = records.filter(r => r.tick === t);
    if (now.length) applyInputRecords(world, structuredClone(now));
    world.step();
    hashes[t] = hashSimulationState(world).hash;
    if (MOVED && [MOVE - 1, MOVE, MOVE + 1, MOVE + 2, MOVE + 3, MOVE + 40].includes(t)) baselines.push({ tick: t, snapshot: v8.serialize(wireSnapshotWorld(world)) });
    if (MOVED && t === MOVE + 3 && world.entities.get('cat').components.get(ShipComponent).id !== 'nova:128') throw new Error('cat did not move over');
}
fs.writeFileSync(process.argv[2], v8.serialize({ label: 'small', room: 'nova:128', endTick: TICKS, records, hashes, baselines, refusals: [] }));
log(`${records.length} records, ${records.reduce((n, r) => n + r.inputs.length, 0)} inputs, ${TICKS} ticks`);
process.exit(0);
