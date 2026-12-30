#!/usr/bin/env node
// What TS does with an input that names a ship which is not there, as every ship is that an engine
// dropped (DESIGN_DERIVE.md section 6.2). Each input that can name a ship or a stellar is played in
// three rooms that are otherwise the same: without it, naming a uuid nobody has, and naming
// something that is there. The last must differ from the first, or the case shows nothing.
//   node rust/ts_harness/repro/missing_ship_inputs.mjs       exit 0: all is as `expect` below says
// Compared: the engine's own digest and every serialized component, after the input and for 60 ticks.
// Then every kind of input a client sends (but addEntity) from a pilot whose own ship is not there.
import '../own_checkout.mjs';
import { applyInputRecords, loadInputRecordsGameData } from 'nova/dist/src/communication/simulation_input.js';
import { buildSceneWorld, componentsOf } from '../scene_world.mjs';
import { digestOf } from '../digest.mjs';

const say = console.log;
console.log = console.warn = console.error = console.info = () => { };
const AT = 20, TICKS = 60;

const at = (x, y) => ({ x, y, rotation: 0, vx: 0, vy: 0 });
const marker = deal => ({ PlayerEscort: { player: 'pilot', parent: 'pilot', provenance: 'captured', deal } });
const escort = (uuid, slot, deal, more = {}) => ({ uuid, shipId: 'nova:128', aiType: 2, govt: null, ...at(200 + 80 * slot, 300),
    hiredBy: 'pilot', slot, owner: 'peer', components: marker(deal), ...more });
const bay = [['nova:138', 1], ['nova:139', 1]];
const scene = {
    name: 'missing_ship', system: 'nova:128', slice: 'missions', ticks: AT + TICKS, inputSeed: 5, ships: [],
    patches: { Ship: { 'nova:128': { escortUpgradeShip: 'nova:129' } }, Govt: { 'nova:129': { flags: { warshipsTakeBribes: true, alwaysAttacksPlayer: true } } },
        Planet: { 'nova:134': { govt: 'nova:129', flags: { canLand: true } } } },
    defenseFleets: { 'planet nova:134': { launched: 0, nextLaunch: 600, demanders: [] } },
    players: [
        { uuid: 'pilot', peerId: 'peer', shipId: 'nova:129', ...at(300, 200), fuel: 30, missions: [{ id: 'nova:128' }], pilot: { Credits: { credits: 900000 }, DominatedStellars: ['nova:133'], CombatRating: { kills: 1e6 } } },
        { uuid: 'other', peerId: 'else', shipId: 'nova:129', ...at(-900, 200) },
    ],
    npcs: [
        { uuid: 'trader', shipId: 'nova:128', aiType: 1, govt: 'nova:128', ...at(900, 400) },
        { uuid: 'raider', shipId: 'nova:129', aiType: 3, govt: 'nova:129', ...at(1500, -900), outfits: [['nova:128', 2]] },
        escort('escort', 0, { kind: 'none' }), escort('selling', 1, { kind: 'sale' }),
        escort('refitting', 2, { kind: 'upgrade', toShip: 'nova:129' }), escort('carrier', 3, { kind: 'none' }, { shipId: 'nova:130', outfits: bay }),
    ],
};
const PLANET = 'planet nova:128', GONE = 'nobody-has-this';
const hail = (kind, more) => u => ({ kind: 'hail', action: { kind, target: u, ...more } });
const act = (kind, more) => u => ({ kind: 'escortAction', action: { kind, target: u, ...more } });
const mission = { id: 'nova:130', acceptedDay: 0, acceptedAt: PLANET, travelPlanet: null, returnPlanet: null, cargoType: -1, cargoQty: 0,
    cargoLoaded: false, travelDone: false, deadlineDay: null };
const accept = more => u => ({ kind: 'acceptMission', accepted: { missionId: 'nova:130', mission, creditsDelta: 100, offeredBy: u, ...more } });
const NOTHING = 'nothing', APPLIED = 'applied';
/** [what, the input, something that is there, what TS does when it is not, inputs before]. */
const cases = [
    ['setTarget', u => ({ kind: 'setTarget', target: u }), 'trader', NOTHING],
    ['setTarget, with a target already', u => ({ kind: 'setTarget', target: u }), 'raider', NOTHING, [{ kind: 'setTarget', target: 'trader' }]],
    ...['requestAssistance', 'lowerPrice'].map(k => [`hail ${k}`, hail(k), 'trader', NOTHING]),
    ['hail bribe', hail('bribe'), 'raider', NOTHING],
    ['hail message', hail('message', { message: 'greetings' }), 'other', NOTHING],
    ['hail demandTribute', hail('demandTribute'), 'planet nova:134', NOTHING],
    ['hail releaseTribute', hail('releaseTribute'), 'planet nova:133', NOTHING],
    ['escortAction releaseEscort', act('releaseEscort'), 'escort', NOTHING],
    ['escortAction queueSale', act('queueSale'), 'escort', NOTHING],
    ['escortAction cancelSale', act('cancelSale'), 'selling', NOTHING],
    ['escortAction queueUpgrade', act('queueUpgrade', { toShip: 'nova:129' }), 'escort', NOTHING],
    ['escortAction cancelUpgrade', act('cancelUpgrade'), 'refitting', NOTHING],
    ['refundFighter', u => ({ kind: 'refundFighter', refund: { carrier: u, bayWeaponId: 'nova:133' } }), 'carrier', NOTHING],
    ['removeEntity', u => ({ kind: 'removeEntity', uuid: u }), 'escort', NOTHING],
    ['acceptMission, offered by it', accept(), 'trader', APPLIED],
    ['acceptMission, offered by it, which then leaves', accept({ offeredByFate: 'leave' }), 'trader', APPLIED],
    ['acceptMission, offered by it, over at once', accept({ autoAborted: true }), 'trader', NOTHING],
    ['refuseMission, offered by it', u => ({ kind: 'refuseMission', refused: { missionId: 'nova:130', offeredBy: u, creditsDelta: 100 } }), 'trader', APPLIED],
    ['setPlanetTarget', u => ({ kind: 'setPlanetTarget', target: u }), PLANET, NOTHING],
    ['autopilot', u => ({ kind: 'autopilot', target: u }), PLANET, NOTHING],
    ['autopilot, while it flies', u => ({ kind: 'autopilot', target: u }), 'planet nova:133', APPLIED, [{ kind: 'autopilot', target: PLANET }]],
];

/** The room's state after the input and after each step behind it. */
async function play(inputs, { before = [], peerId = 'peer', missing = false } = {}) {
    // (A copy: the room writes into the components a scene gives it.)
    const { world } = await buildSceneWorld(structuredClone(scene), 'full');
    if (missing) world.entities.delete('pilot');
    const records = [[AT - 10, before], [AT, inputs]].filter(r => r[1].length)
        .map(([tick, inputs], seq) => ({ tick, peerId, seq, inputs }));
    await loadInputRecordsGameData(world, records);
    const out = [];
    const look = () => out.push(digestOf(world).hash + JSON.stringify([...world.entities].map(([u, e]) => [u, componentsOf(e)])));
    for (let t = 0; t < AT + TICKS; t++) {
        const now = records.filter(r => r.tick === t);
        if (now.length) applyInputRecords(world, structuredClone(now));
        if (t === AT) look();
        world.step();
        if (t >= AT) look();
    }
    return out;
}
const same = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);

let bad = 0;
const check = (what, ok, result) => { if (!ok) bad++; say(`${ok ? 'shown    ' : 'NOT SHOWN'} ${what}: ${result}`); };
const controls = new Map();
const control = async before => {
    const k = JSON.stringify(before);
    if (!controls.has(k)) controls.set(k, await play([], { before }));
    return controls.get(k);
};
for (const [what, input, there, expect, before = []] of cases) {
    const without = await control(before);
    const gone = await play([input(GONE)], { before }), real = await play([input(there)], { before });
    const did = same(without, gone) ? NOTHING : APPLIED;
    check(what, did === expect && !same(without, real),
        `${did === NOTHING ? 'does nothing' : 'CHANGES the room'} when it is missing${same(without, real) ? '; and nothing when it is there: no proof' : ''}`);
}

// A pilot whose own ship is not there.
const own = [
    ...cases.map(([what, input, there]) => [what, input(there)]),
    ['control', { kind: 'control', events: [{ action: 'accelerate', state: 'start' }] }],
    ['analogControl', { kind: 'analogControl', heading: 1, throttle: 1 }],
    ['setTurretAim', { kind: 'setTurretAim', accurate: true }],
    ['jettisonCargo', { kind: 'jettisonCargo' }],
    ['setJumpRoute', { kind: 'setJumpRoute', route: ['nova:129'] }],
    ['captureShip', { kind: 'captureShip', capture: { name: 'x' } }],
    ['abortMission', { kind: 'abortMission', aborted: { missionId: 'nova:128', creditsDelta: 5 } }],
    ['missionSetString', { kind: 'missionSetString', record: { missionId: 'nova:128', kind: 'shipDone', creditsDelta: 5 } }],
    ['stellarSetString', { kind: 'stellarSetString', record: { seq: 1, planetId: 'nova:128', creditsDelta: 5 } }],
    ['nebulaExplored', { kind: 'nebulaExplored', record: { nebulaId: 'nova:128', bitsSet: ['b1'] } }],
];
const without = await play([], { missing: true });
const moved = [], idle = [];
for (const [what, input] of own) if (!same(without, await play([input], { missing: true }))) moved.push(what);
for (const [what, input] of own.slice(cases.length)) if (same(await control([]), await play([input]))) idle.push(what);
// (An owner may still take its own ships out.)
check(`${own.length} inputs of a pilot without a ship`, moved.join() === 'removeEntity', `all but [${moved.join(', ')}] do nothing`);
say(`          (no proof for [${idle.join(', ')}]: in this room they do nothing with the ship there either)`);
process.exit(bad ? 1 : 0);
