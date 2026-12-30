// Whether an input record can queue an event ahead of the step that
// `player::step` (crates/sim/src/systems/player/mod.rs) has no case for, which
// panics. Tries every synthetic oütf, bought and sold, in every record kind
// that carries outfit changes, every shïp in every one that changes the hull, alone and with all oütfs at once,
// against the real engine:
//   CARGO_TARGET_DIR=... node input_event_reach.mjs <outDir>
// Each case is one run, to the end, that drops nothing; the pilot has a prize then, that captureShip is about. A panic, or any other exit, fails the script. Needs `cargo build --release -p cli`.
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const out = path.resolve(process.argv[2] ?? path.join(HERE, '../out/input_event_reach'));
const native = path.join(process.env.CARGO_TARGET_DIR ?? '/mnt/data/cargo-target/rust-core', 'release/nova_sim');
fs.mkdirSync(out, { recursive: true });
const file = name => path.join(out, name);

const mission = { id: 'nova:128' };
fs.writeFileSync(file('scene.json'), JSON.stringify({
    name: 'input_event_reach', system: 'nova:128', slice: 'missions', ticks: 40, inputSeed: 1, rngSeed: 2, ships: [], patches: { Outfit: { 'nova:156': { marines: 400000 } } },
    npcs: [{ uuid: 'prize', shipId: 'nova:129', aiType: 3, govt: 'nova:130', x: -5, y: 9, rotation: 0.1, vx: 0, vy: 0, shield: 0, armor: 1 }],
    players: [{ uuid: 'pilot', peerId: 'peer', shipId: 'nova:130', x: 0, y: 0, rotation: 0, vx: 0, vy: 0,
        missions: [mission], pilot: { Credits: { credits: 900 } }, outfits: [['nova:156', 1]], keys: [['board', 5, 6], ['plunderCapture', 9, 10]], inputs: [[3, { kind: 'setTarget', target: 'prize' }]] }],
}));
const node = (script, ...args) => execFileSync('node', [path.join(HERE, script), ...args], { stdio: ['ignore', 'ignore', 'inherit'] });
node('record_inputs.mjs', file('scene.json'), file('inputs.json'));
node('run_scene.mjs', file('scene.json'), file('inputs.json'), out);

const inputs = JSON.parse(fs.readFileSync(file('inputs.json'), 'utf8'));
const { Outfit: outfits, Ship } = JSON.parse(fs.readFileSync(file('bundle.json'), 'utf8')).gameData, hulls = Object.keys(Ship);

const kinds = {
    refuseMission: e => ({ refused: { missionId: 'nova:129', ...e } }),
    abortMission: e => ({ aborted: { missionId: 'nova:128', ...e } }),
    missionSetString: e => ({ record: { missionId: 'nova:128', kind: 'shipDone', ...e } }),
    stellarSetString: e => ({ record: { seq: 1, planetId: 'nova:128', ...e } }),
    acceptMission: e => ({ accepted: { missionId: 'nova:129', autoAborted: true, ...e } }),
    captureShip: e => ({ capture: { name: 'Prize', escort: true, ...e } }),
    'captureShip, to move over': e => ({ capture: { name: 'Prize', ...e } }),
};
const cases = [];
for (const [name, wrap] of Object.entries(kinds)) {
    const kind = name.split(',')[0];
    for (const id of Object.keys(outfits)) {
        for (const delta of [1, -1]) cases.push([`${name} ${id} ${delta}`, { kind, ...wrap({ outfitsDelta: [[id, delta]] }) }]);
    }
    for (const shipId of [...hulls, 'nova:7777']) {
        for (const more of [{}, { outfitsDelta: Object.keys(outfits).map(id => [id, 1]) }]) cases.push([`${name} ${shipId} ${Object.keys(more)}`, { kind, ...wrap({ shipChange: { shipId }, ...more }) }]);
    }
}

let ran = 0, bad = 0;
for (const [name, input] of cases) {
    // A key in the same tick, on both sides of the record.
    const key = state => ({ kind: 'control', events: [{ action: 'accelerate', state }] });
    fs.writeFileSync(file('case.json'), JSON.stringify({ ...inputs,
        records: [...inputs.records, { tick: 20, peerId: 'peer', seq: 99, inputs: [key('start'), input, key(false)] }] }));
    const r = spawnSync(native, ['run', file('bundle.json'), file('case.json'), file('trace.jsonl'), '--dropped', file('dropped.jsonl')], { encoding: 'utf8' });
    const rows = r.status === 0 ? fs.readFileSync(file('dropped.jsonl'), 'utf8').trim() : '';
    // (Who moved over is where the prize lay, at -5; else the case shows nothing.)
    const lies = () => JSON.parse(fs.readFileSync(file('trace.jsonl'), 'utf8').trim().split('\n')[22]).e.find(e => e.id === 'pilot').f['MovementState.position.x'];
    if (r.status === 0 && !rows && (!name.includes('move over') || lies() === 'c014000000000000')) ran++;
    else {
        bad++;
        console.log(`${name}: exit ${r.status} ${r.stderr.trim().slice(0, 300)} ${rows}`);
    }
}
console.log(`${cases.length} records: ${ran} ran, ${bad} otherwise (a panic, or a broken case)`);
process.exitCode = bad || !ran ? 1 : 0;
