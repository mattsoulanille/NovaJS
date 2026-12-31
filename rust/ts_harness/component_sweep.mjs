#!/usr/bin/env node
// Is any component of a ship lost without a word? Every component TypeScript's Serializer knows is put, one at a
// time, on every kind of ship a bundle has, and the ship is played by both engines: the Rust one must refuse it
// (or drop the input that brings it), saying why, or have TypeScript's digest at every tick (sim::known).
//   node ts_harness/component_sweep.mjs <nova_sim> <scratch dir> [--jobs N] [--only <component>] [--on <place>] [--list]
//     exit 0: so it is; 1: one is lost, or a component has no sample below; --list: say what became of each
// The ships: a pilot who comes in (his addEntity record is sent with it), an escort of his and a fighter out of its bay, each
// with a record of its own, a pilot, an NPC and a player's escort of genesis, and a mission's ship (its record too). A component that is no Serializer's cannot be taken from a record: TypeScript
// leaves it out, and so must the engine. In a ship of genesis it is put into the bundle, which must then be refused by its name.
// The same on a pilot, an NPC and each kind of the room's own things (stellars plain and armed, gates, rocks, boxes, the spawner ...) of a baseline, which TypeScript takes as a late joiner does (restoreWireWorldSnapshot): there also the
// components that cross in a baseline alone. And on what is in flight there, a shot, one that has burst out of another, a beam and both kinds of blasts, as soon as there is one.
// And each number of each component is made -0, which TypeScript hashes unlike 0: where 0 is read, -0 must be too.
import './own_checkout.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { buildSceneWorld, copyOf, makeBundle, plainText, planetsOf, writeBundle } from './scene_world.mjs';
import { applyPlayerRecords, recordsByTick, stageRecords } from './player_scene.mjs';
import { encodeMissionInputs, stageInputShips } from './missions_scene.mjs';
import { recordInputs } from './record_inputs.mjs';
import { componentKinds, digestOf } from './digest.mjs';
import { knownComponents, tsComponents } from './refusal_names.mjs';
import { crossed } from './wire_baseline.mjs';
import { kindsOf } from './room_parts.mjs';
const { deriveEntityComponents } = await import('nova/dist/src/nova_plugin/core/entity_factory.js');
const { loadWireSnapshotGameData } = await import('nova/dist/src/nova_plugin/spawn/index.js');
const { restoreWireWorldSnapshot, wireSnapshotWorld } = await import('nova_ecs/plugins/snapshot_plugin');

const args = process.argv.slice(2);
const opt = (name, or) => args.includes(name) ? args[args.indexOf(name) + 1] : or;
const [NATIVE, DIR] = args, ONLY = opt('--only'), PLACE = opt('--on'), JOBS = Number(opt('--jobs', 8)), SHARD = opt('--shard');
if (!NATIVE || !DIR) { console.error('usage: component_sweep.mjs <nova_sim> <scratch dir>'); process.exit(2); }
const KNOWN = knownComponents();
const TICKS = 160, ENTERS = 10;

const objective = { goal: 0, systemId: null, shipStart: 0, behavior: -1, dudeId: 'nova:128', total: 1, satisfied: 0, complete: false,
    failed: false, shipDonePending: false, live: [] };
const stat = { current: 30, max: 60, min: 0, recharge: 1 };
const movement = { accelerating: 0, position: { x: 300, y: 1300 }, rotation: { angle: 0.5 }, turnBack: false, turning: 0, velocity: { x: 0, y: -200 } };
const MARK = null; // a marker's encoded form
/** Each component as the Serializer sends it, with something in every field; a list: several, all tried.
 * null: a sample is taken from the ship itself, which always has it. */
const SAMPLES = {
    ActiveRanksComponent: ['nova:129'], ActiveSecondaryWeapon: { secondary: 'nova:128' }, AggressionComponent: [['npc', { at: 0, damage: 3, hostile: true }]],
    AggressionSuppressGovtsComponent: ['nova:131'], AnimationComponent: { owner: 'ship', id: 'nova:129' }, AppliedOutfitsComponent: {}, Armor: stat,
    ArrivalBrake: { fromSpeed: 1450, remainingMs: 700 }, AssistingComponent: { client: 'other', fuelTo: 90 }, Asteroid: { health: 5, id: 'nova:128' },
    AsteroidField: { targetCount: 1, types: ['nova:128'], nextRespawn: 5 }, Autopilot: { target: 'planet nova:128', landIn: 0, heading: 1, throttle: 1 },
    BayFighterComponent: { bayWeaponId: 'nova:133', ammoOutfit: 'nova:133', launchBrake: true, launchCoast: 0.5 }, BeamData: { id: 'nova:134' }, BeamState: {},
    Boarded: { boarder: 'npc', active: false, plundered: true, creditsTaken: true }, Boarding: { target: 'npc', creditsAvailable: 5, ammoAvailable: 1, captureOdds: 5, cargoTaken: false, creditsTaken: true, fuelTaken: false,
        ammoTaken: false, capture: 'none', crimeApplied: true },
    BombFuses: [['nova:135', 9000]], Booty: { flags: 1, credits: 5000 }, Cargo: [['cargo:1', 4]], CarriedClock: { leftAt: 5 },
    ChooseRandomTargetComponent: { interval: 2500, nextTime: 900 }, CloakActiveComponent: { active: true, held: true, since: 0 }, CollectableEscort: MARK, CombatRating: { kills: 9 },
    ContrabandScanned: { at: 0, hostile: 'nova:128', found: ['cargo:1'] }, ControlBitsComponent: [5, 9], ControlledBy: { peerId: 'p-solo' }, Credits: { credits: 77 },
    CronStates: [['nova:128', { phase: 'idle', phaseStart: 1, nextEligible: 2 }]],
    DamageAttribution: { root: 'npc', disabledAtHit: true, disableCredited: true, disableChargedTo: 'npc', killCredited: false }, DeathAIComponent: MARK,
    Debris: { commodity: 'cargo:1', expires: 9000 }, DefenseFleet: { demanders: ['other'], launched: 1, nextLaunch: 5 }, DisabledComponent: [{ repairAt: 900 }, { repairAt: 900, hulk: true }],
    DominatedStellars: ['nova:128'], EscortCommand: { command: 'attack', target: 'npc', untargeted: true, named: 'npc' }, EscortIdentity: { id: 'nova:128:npc:900@92.0000000000000001deadbeefffffffff' },
    EscortLanding: { planet: 'planet nova:128' }, EscortOrders: { restrictTurretsToTarget: true }, EscortPayroll: ['nova:129'], FiringGroup: { group: 'npc', govt: 'nova:129' },
    FoldState: { progress: 0.5 }, FollowComponent: MARK, FormationComponent: { leader: 'npc', slot: 0, rcs: true, joining: true }, Fuel: stat,
    FuelHaggle: [['other', { asks: 1, countered: true }]], GameDate: { day: 2, month: 3, year: 1177 }, GateArrival: { emergenceAngle: 1, destinationSpob: 'nova:130', randomDraw: 0.5 },
    GovtComponent: { id: 'nova:129' }, HyperspaceArrival: { at: 0 }, ImmuneToPlayer: MARK, Ionization: stat, IonizationColorComponent: { color: 77 }, IsIonizedComponent: true,
    JamDecisionComponent: { steer: 'veerAway' }, JammingComponent: [5, 6, 7, 8], JumpRouteComponent: { route: ['nova:129'] },
    JumpSequence: [{ stage: 'aligning', direction: 1, to: '', vanish: true, brake: 30 }, { stage: 'aligning', direction: 1, to: 'nova:129' }],
    MercyHaggle: [['other', { channel: 1, asks: 1, countered: true }]], MissionShipComponent: { mission: 'nova:128', owner: 'other', name: 'Marked', subtitle: 'Second' },
    Missions: [['nova:128', { id: 'nova:128', acceptedDay: 0, acceptedAt: 'planet nova:128', travelPlanet: null, returnPlanet: null, cargoType: -1, cargoQty: 0,
        cargoLoaded: false, travelDone: false, deadlineDay: null }]],
    MovementPhysics: { acceleration: 10, maxVelocity: 50, movementType: 0, turnRate: 1 }, MovementState: movement, MultiplayerData: { owner: 'p-solo' }, NoRespawn: {},
    NpcComponent: { aiType: 3, mode: 'patrol', waypoint: [5, 6], nextDecision: 900, departAt: 30000 }, NpcSpawner: { targetCount: 0, entries: [], nextSpawn: 0 },
    OutfitsStateComponent: [['nova:128', { count: 2 }]], Owner: { owner: 'npc' }, PendingAutoAbortShips: [{ missionId: 'nova:128', shipObjective: objective, travelPlanet: null, returnPlanet: null }],
    PendingMissionJump: { remainingMs: 500, movement }, PendingMissionNotices: [{ missionId: 'nova:131', missionName: 'M', type: 'failed', text: 'old' }],
    PendingStellarSetStrings: { next: 3, pending: [{ seq: 1, planetId: 'nova:128', kind: 'release' }] }, PersComponent: { id: 'nova:128', name: 'Oda', subtitle: 'x' },
    Planet: { id: 'nova:128' }, PlanetData: { id: 'nova:128' }, PlanetTargetComponent: { target: 'planet nova:128', cleared: 'planet nova:128', clearedUntil: 5000 },
    PlayerEscort: { player: 'other', parent: 'other', deal: { kind: 'none' }, provenance: 'hired', ammoStock: [['nova:130', 7]] }, PlayerNames: { pilot: 'P', ship: 'S' },
    Projectile: { id: 'nova:128', source: 'npc' }, ProjectileData: { id: 'nova:128' }, ProjectileFireTime: 5,
    ReinforcementCall: { arriveAt: 900, caller: 'npc', victim: 'other', npcCalledAt: 5 }, ReinforcementCalls: [[['nova:128', 4]], [['nova:131', 4]]],
    ReturnComponent: MARK, ReturnWhenTargetRemoved: MARK, RoomRules: { limits: 'novajs', massTrick: 'prevent', pointDefense: 'novajs', wormholes: 'novajs' }, RoomSpeed: { speed: 2 },
    SentHail: { to: 'other', message: 'mercy', seq: 3, at: 5 }, Shield: stat, ShieldFlash: { level: 0.5, since: 5 }, Ship: { id: 'nova:130' }, ShipControl: MARK, ShipData: { id: 'nova:130' },
    ShipOfferSpentComponent: { missionId: 'nova:128' }, ShipPaint: { red: 1, green: 2, blue: 3 }, ShootAllWeaponsComponent: MARK, ShotFamilyBudget: 5, Source: 'npc',
    StellarBribes: [['nova:128', 9000]], StellarDefender: { planet: 'planet nova:128', player: 'other' }, StellarHaggle: [['nova:128', { countered: true, withdrawn: false }]],
    StoredShips: [{ ship: 'nova:129', name: 'N', outfits: [['nova:128', 1]], cargo: [], fuel: 5, storedAt: 'nova:128' }], StrictPlay: {}, SystemHoldComponent: { reason: 'shipOffer' },
    SystemLegalRecords: [['nova:128', -90]], SystemVisit: 2, TargetComponent: { target: 'npc' }, TractorShot: 'pull', TumbleAnimation: { frameRate: 5, phase: 0.5 },
    TurretAim: { accurate: true }, VulnerableToPD: MARK,
    WeaponsStateComponent: [['nova:128', { count: 1, firing: true, fireGroup: 'primary', target: 'npc' }]],
    WormholeWindow: { destinationSpob: 'nova:130', randomDraw: 0.5, until: 5000 },
};
/** Those above that are a list of samples, not one that is a list. */
const SEVERAL = new Set(['DisabledComponent', 'JumpSequence', 'ReinforcementCalls']);
const samplesOf = name => SEVERAL.has(name) ? SAMPLES[name] : [SAMPLES[name]];

/** Those that cross in a baseline alone, by a codec written by hand (snapshot_policies.ts `setWire`; crates/sim/src/snapshot_shapes.json). */
const BY_HAND = {
    AnalogControl: { heading: 1, throttle: 0.5 }, BlastComponent: { shield: 1, armor: 2, ionization: 0, ionizationColor: 0, passThroughShield: 0, knockback: 3 }, BlastDone: { done: false },
    BlastIgnoreComponent: ['npc'], BlastRadiusComponent: 12, CollisionHitter: ['normal'], CollisionVulnurability: ['normal'], DecoyTargetComponent: { weight: 1 },
    ShipControlState: [['accelerate', true], ['firePrimary', 'repeat']], ShipExplodingComponent: 900, ShipExplosion: { mass: 40 }, SubCount: [['nova:128', 1]], TargetIndexComponent: { index: 0 },
    WeaponsComponent: [['nova:128', { lastFired: 100, burstCount: 0, reloadingBurst: false, wasFiring: true, exitIndex: 0, lastShot: 'gone' }]],
};
/** (Of these two both codecs know the form; TypeScript sends them by the one written by hand.) */
const sentBy = name => name in BY_HAND || name === 'BayFighterComponent' || name === 'ReturnWhenTargetRemoved' ? 'wire' : 'serializer';

const at = (x, y) => ({ x, y, rotation: 0, vx: 0, vy: 0 });
const base = { slice: 'missions', system: 'nova:128', inputSeed: 5, ticks: TICKS, ships: [], patches: {} };
const other = { uuid: 'other', peerId: 'p-other', shipId: 'nova:129', ...at(-600, 400), outfits: [['nova:128', 2]], keys: [['firePrimary', 60, 150]] };
const npc = { uuid: 'npc', shipId: 'nova:129', aiType: 3, govt: 'nova:129', ...at(700, -500) };
const solo = { shipId: 'nova:129', peerId: 'p-solo', ...at(-200, -300), outfits: [['nova:128', 2]], keys: [['accelerate', 30, 90]] };
const seen = { shipId: 'nova:129', aiType: 3, govt: 'nova:130', ...at(200, 900) };
const flock = (leader, own, who) => ({ PlayerEscort: { player: 'lead', parent: leader, deal: { kind: 'none' }, ...who }, FiringGroup: { group: 'lead' },
    FormationComponent: { leader, slot: 0 }, EscortCommand: { command: 'formation' }, ...own });
const lead = { uuid: 'lead', tick: ENTERS, ...solo };
const PLACES = {
    'a pilot who comes in': { players: [other], npcs: [npc], arrivals: [{ uuid: 'it', tick: ENTERS, ...solo }] },
    'an escort who comes in': { players: [other], npcs: [npc], arrivals: [{ ...lead, fleet: [
        { uuid: 'it', tick: ENTERS, ...seen, govt: null, owner: 'p-solo', components: flock('lead', {}, { provenance: 'hired' }) }] }] },
    'a fighter who comes in': { players: [other], npcs: [npc], arrivals: [{ ...lead, fleet: [
        { uuid: 'it', tick: ENTERS, ...seen, govt: null, owner: 'p-solo', shipId: 'nova:128', launched: true, marks: ['ReturnWhenTargetRemoved'],
            components: flock('lead', { Owner: { owner: 'lead' }, Source: 'lead', BayFighterComponent: { bayWeaponId: 'nova:133' } }) }] }] },
    'a pilot of genesis': { players: [other, { uuid: 'it', ...solo }], npcs: [npc] },
    'an NPC': { players: [other], npcs: [npc, { uuid: 'it', ...seen }] },
    'an escort': { players: [other], npcs: [npc, { uuid: 'it', ...seen, components: {
        PlayerEscort: { player: 'other', deal: { kind: 'none' }, provenance: 'hired' }, EscortIdentity: { id: 'it' }, FiringGroup: { group: 'other' }, NpcComponent: null,
        GovtComponent: null, FormationComponent: { leader: 'other', slot: 0 }, EscortCommand: { command: 'formation' }, MultiplayerData: { owner: 'p-other' } } }] },
    "a mission's ship": { npcs: [npc], players: [{ ...other, inputs: [[ENTERS, { kind: 'acceptMission', accepted: { missionId: 'nova:128',
        mission: { id: 'nova:128', shipObjective: { goal: 0, total: 1 } }, ships: [{ uuid: 'it', ...seen, missionShip: { mission: 'nova:128', owner: 'other' } }] } }]] }] },
};
PLACES['a pilot of a baseline'] = PLACES['a pilot of genesis'];
PLACES['an NPC of a baseline'] = PLACES['an NPC'];
/** The room's own things, in a baseline (a genesis goes through the same loader, behind `baseline::unfold`): `it` is the first of that kind (room_parts.mjs). */
const patchesOf = scene => JSON.parse(fs.readFileSync(new URL(`../scenes/${scene}.json`, import.meta.url), 'utf8')).patches;
const rocks = { ...patchesOf('adrift'), ...patchesOf('player_gates'), ...patchesOf('fleet_reinforcements') };
rocks.System = { 'nova:130': { ...patchesOf('adrift').System['nova:130'], ...patchesOf('fleet_reinforcements').System['nova:128'] } };
const ROCKS = { system: 'nova:130', patches: rocks, brokenRocks: [{ x: 2500, y: 2500 }], limits: 'original', reinforcementCall: { arriveAt: 9000, caller: 'npc', victim: 'other' },
    spawner: { targetCount: 2, entries: [{ weight: 1, dude: { aiType: 1, govt: 'nova:128', ships: [{ id: 'nova:128', weight: 1 }] } }] } }, GUNS = { system: 'nova:129', patches: patchesOf('ai2_stellar_guns') };
for (const [kind, room] of Object.entries({ stellar: ROCKS, wormhole: ROCKS, 'armed stellar': GUNS, hypergate: GUNS, 'asteroid field': ROCKS, asteroid: ROCKS, 'box adrift': ROCKS, 'NPC spawner': ROCKS, reinforcements: ROCKS,
    'room rules': ROCKS, singleton: ROCKS })) PLACES[`${kind}, of a baseline`] = { players: [other], npcs: [npc], ...room, it: kind };
/** Whatever flies: other's guns, one of them with shots that burst into more and go off, and a ship that is blowing up. (`soon`: whoever joins does so as soon as there is one.) */
const burst = patchesOf('submunitions').Weapon, ARMED = { system: 'nova:128', soon: true, patches: { Weapon: { ...burst, 'nova:140': { ...burst['nova:140'], fireGroup: 'primary', shotDuration: 300 } } },
    players: [{ ...other, outfits: [['nova:128', 2], ['nova:131', 1], ['nova:149', 1]], keys: [['firePrimary', 1, 150]] }], npcs: [{ ...npc, ...at(-600, 100), components: { Shield: { current: 0, max: 30, min: 0, recharge: 0 }, Armor: { current: 1, max: 60, min: 0, recharge: 0 } } }, { ...npc, uuid: 'prey', ...at(-560, -500) }] };
for (const kind of ['shot', 'submunition', 'beam', 'blast', 'blast of a ship']) PLACES[`${kind}, of a baseline`] = { ...ARMED, it: kind };
const JOINS = 20, joined = place => place.endsWith('of a baseline');

const record = async scene => encodeMissionInputs(scene, await recordInputs(structuredClone(scene)));
/** The encoded entity a record of `inputs` brings as `it`. */
function sent(inputs) {
    for (const i of (inputs.records ?? []).flatMap(r => r.inputs)) {
        if (i.kind === 'addEntity' && i.uuid === 'it') return i.entity;
        const ship = (i.accepted?.ships ?? []).find(s => s.uuid === 'it');
        if (ship) return ship.entity;
    }
}
const set = (entity, name, value) => {
    entity.components = [...entity.components.filter(([k]) => k !== name), [name, value]];
};

function native(file) {
    const r = spawnSync(NATIVE, ['run', `${file}.bundle.json`, `${file}.inputs.json`, `${file}.trace.jsonl`, '--digest', `${file}.digest.jsonl`, '--digest-every', '1', '--dropped', `${file}.dropped.jsonl`], { encoding: 'utf8' });
    if (r.status === 0) {
        const rows = fs.readFileSync(`${file}.dropped.jsonl`, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l));
        return rows.length ? { why: rows.map(d => d.why).join('; ') } : {};
    }
    const why = (r.stderr + r.stdout).trim().split('\n').filter(l => l && !/RUST_BACKTRACE/.test(l));
    // (A baseline is refused with all its reasons, a line for each.)
    const panic = /panicked at/.test(r.stderr);
    return { why: panic ? why.at(-1) : why.join(' / '), panic };
}

const shared = {}; // the game data, loaded once for each set of patches
const dataOf = scene => shared[JSON.stringify(scene.patches)];
const memo = {};
const write = (file, bundle, inputs) => {
    writeBundle(`${file}.bundle.json`, bundle);
    fs.writeFileSync(`${file}.inputs.json`, plainText(inputs));
};

/** What a snapshot has in place of what JSON has not (`toJsonSafe`; a marker is `undefined`). */
const safe = v => v === null || v === undefined ? { $undefined: true } : Object.is(v, -0) ? { $negzero: true } : Array.isArray(v) ? v.map(x => x === null ? null : safe(x))
    : typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, x === null ? null : safe(x)])) : v;

/** The same as `play`, on an entity of a baseline: of tick JOINS of the scene, or of the first later one that has it, if it is `soon`. */
async function playBaseline(place, name, value, file) {
    const scene = { ...base, name: 'sweep', ...structuredClone(PLACES[place]) };
    if (!memo[place]) {
        const inputs = await record(scene), { world, gameData } = await buildSceneWorld(structuredClone(scene), 'reduced', undefined, dataOf(scene));
        shared[JSON.stringify(scene.patches)] ??= gameData;
        await stageRecords(world, inputs);
        const by = recordsByTick(inputs);
        const spobs = await planetsOf(world, gameData), find = () => !scene.it ? 'it' : scene.it === 'singleton' ? scene.it
            : [...world.entities].find(([uuid, e]) => kindsOf(uuid, Object.fromEntries([...e.components].map(([c, v]) => [c.name, v])), spobs).includes(scene.it))?.[0];
        // (What came in the tick just gone lacks what the next one gives it: one tick more.)
        let joins = 0;
        for (let on = true; on && joins < TICKS - 20; joins++) {
            on = joins + 1 < JOINS || scene.soon && !find();
            applyPlayerRecords(world, by, joins);
            world.step();
        }
        const found = find();
        if (!found) throw new Error(`there is no ${scene.it} at tick ${joins}`);
        const records = inputs.records.filter(r => r.tick >= joins).map(r => ({ ...r, tick: r.tick - joins }));
        memo[place] = [crossed(wireSnapshotWorld(world), joins + 1), { ...inputs, frames: inputs.frames.slice(joins), records }, found, joins];
    }
    const [snapshot, inputs, uuid, joins] = structuredClone(memo[place]);
    if (name) {
        const put = list => [...list.filter(([k]) => k !== name), [name, safe(value), sentBy(name)]];
        if (uuid === 'singleton') snapshot.singleton = put(snapshot.singleton);
        else { const it = snapshot.entities.find(e => e.uuid === uuid); it.components = put(it.components); }
    }
    const joiner = async () => {
        const { world } = await buildSceneWorld({ ...base, name: 'sweep', system: scene.system, patches: scene.patches, players: [], npcs: [] }, 'reduced', undefined, dataOf(scene));
        await stageRecords(world, inputs);
        await loadWireSnapshotGameData(world, structuredClone(snapshot));
        restoreWireWorldSnapshot(world, structuredClone(snapshot), deriveEntityComponents);
        return world;
    };
    const ts = [];
    let bundle, no;
    try {
        const world = await joiner();
        bundle = copyOf(await makeBundle(scene, world, dataOf(scene), inputs, [], { baseline: { tick: joins + 1, ...snapshot } }));
        const by = recordsByTick(inputs);
        ts.push(digestOf(world).hash);
        for (let t = 0; t < TICKS - joins; t++) { applyPlayerRecords(world, by, t); world.step(); ts.push(digestOf(world).hash); }
    } catch (e) {
        no = `no such room: TypeScript itself says ${e.message.split('\n')[0]}`;
        // (It may fail in a step alone. The engine must still end well.)
        if (!bundle) return [no, !!name];
    }
    write(file, bundle, inputs);
    const { why, panic } = native(file);
    if (why && !name) return [`refused as it is: ${why}`, false];
    if (why) return [`${why.includes(name) ? 'refused' : 'refused for something else'}: ${why}`, !panic];
    if (no) return [`${no}; the engine plays it`, false];
    const other = fs.readFileSync(`${file}.digest.jsonl`, 'utf8').trim().split('\n').map(JSON.parse).find(l => l.hash !== ts[l.tick]);
    return other ? [`LOST: the digest is another from tick ${other.tick}`, false] : ['read', true];
}

/** `name` with `value` on the ship of `place`: [what became of it, whether that is right]. No name: the ship as it is. */
async function play(place, name, value, file) {
    if (joined(place)) return playBaseline(place, name, value, file);
    let scene = { ...base, name: 'sweep', ...structuredClone(PLACES[place]) };
    const patch = name ? { [name]: value } : {};
    // (null says "without it" to a scene. A marker decodes from nothing too.)
    if (name && value === null) patch[name] = undefined;
    if (place === 'a pilot of genesis') scene.players[1].pilot = patch;
    if (place === 'an NPC' || place === 'an escort') Object.assign(scene.npcs[1].components ??= {}, patch);
    const inputs = structuredClone(await (memo[place] ??= record(scene)));
    const entity = sent(inputs);
    if (name && entity) set(entity, name, value);
    let world, gameData, bundle;
    try {
        ({ world, gameData } = await buildSceneWorld(structuredClone(scene), 'reduced', undefined, dataOf(scene)));
        shared[JSON.stringify(scene.patches)] ??= gameData;
        await stageRecords(world, inputs);
        const ships = await stageInputShips(scene, world, gameData, inputs);
        bundle = copyOf(await makeBundle(scene, world, gameData, inputs, ships));
    } catch (e) {
        return [`no such room: TypeScript itself says ${e.message.split('\n')[0]}`, !!name];
    }
    write(file, bundle, inputs);
    const { why, panic } = native(file);
    if (why && !name) return [`refused as it is: ${why}`, false];
    if (why) return [`${why.includes(name) ? 'refused' : 'refused for something else'}: ${why}`, !panic];
    const by = recordsByTick(inputs), ts = [digestOf(world).hash];
    for (let t = 0; t < TICKS; t++) { applyPlayerRecords(world, by, t); world.step(); ts.push(digestOf(world).hash); }
    for (const l of fs.readFileSync(`${file}.digest.jsonl`, 'utf8').trim().split('\n').map(JSON.parse)) {
        if (l.hash !== ts[l.tick]) return [`LOST: the digest is another from tick ${l.tick}`, false];
    }
    return ['read', true];
}

/** Every number in `v`: [its path, `v` with `x` there]. */
function* numbers(v, x, path = '') {
    if (typeof v === 'number') yield [path, x];
    else if (v && typeof v === 'object') {
        for (const k of Object.keys(v)) {
            for (const [at, y] of numbers(v[k], x, `${path}.${k}`)) {
                const copy = structuredClone(v);
                copy[k] = y;
                yield [at, copy];
            }
        }
    }
}
/** Whether each number of `value` may be -0 wherever it may be 0. */
async function negativeZeros(place, name, value, file) {
    const zeros = [...numbers(value, 0)], said = [];
    for (const [i, [path, v]] of [...numbers(value, -0)].entries()) {
        const [what] = await play(place, name, v, file);
        if (what === 'read') { said.push([`${path} read`, true]); continue; }
        const [zero] = await play(place, name, zeros[i][1], file);
        // (Names for a way to fly and for an AI, which nobody computes: a whole number, or refused.)
        said.push([`${path}: 0 ${zero}, -0 ${what}`, zero !== 'read' || ['.movementType', '.aiType'].includes(path) && /^refused/.test(what)]);
    }
    const bad = said.filter(s => !s[1]);
    return [`-0: ${(bad.length ? bad : said).map(s => s[0]).join('; ')}`, !bad.length];
}

/** `name`, which no Serializer knows, in the bundle's own words. */
async function plant(place, name, file) {
    const scene = { ...base, name: 'sweep', ...structuredClone(PLACES[place]) };
    const key = `bundle ${place}`;
    if (!memo[key]) {
        const inputs = await record(scene);
        const { world, gameData } = await buildSceneWorld(structuredClone(scene), 'reduced', undefined, dataOf(scene));
        shared[JSON.stringify(scene.patches)] ??= gameData;
        await stageRecords(world, inputs);
        const ships = await stageInputShips(scene, world, gameData, inputs);
        memo[key] = [copyOf(await makeBundle(scene, world, gameData, inputs, ships)), inputs];
    }
    const [bundle, inputs] = structuredClone(memo[key]);
    const ship = bundle.genesis.entities.find(e => e.uuid === 'it');
    const out = [];
    for (const comps of [ship.components]) {
        if (name in comps) { out.push(['its own', true]); continue; }
        comps[name] = true;
        write(file, bundle, inputs);
        const { why, panic } = native(file);
        // (One that is read may be refused for what `true` is not.)
        const { unhashed } = KNOWN;
        out.push([why ? `refused: ${why}` : 'LOST: loaded', !!why && (why.includes(name) || unhashed.includes(name)) && !panic]);
        delete comps[name];
    }
    return [out.map(o => o[0]).join('; '), out.every(o => o[1])];
}

if (SHARD === undefined) {
    fs.mkdirSync(DIR, { recursive: true });
    const lines = await Promise.all(Array.from({ length: JOBS }, (_, k) => new Promise(done => {
        const p = spawn(process.execPath, [fileURLToPath(import.meta.url), ...args, '--shard', `${k}/${JOBS}`], { stdio: ['ignore', 'pipe', 'inherit'] });
        let text = '';
        p.stdout.on('data', d => { text += d; });
        p.on('close', code => done(code === 0 ? text : `${text}\nBAD shard ${k} ended with ${code}`));
    })));
    const rows = lines.join('\n').split('\n').filter(l => /^(ok|BAD) /.test(l)).sort();
    const bad = rows.filter(l => l.startsWith('BAD'));
    (args.includes('--list') ? rows : bad).forEach(l => console.log(l));
    const count = re => rows.filter(l => re.test(l)).length;
    console.log(`${bad.length ? 'COMPONENTS LOST' : 'COMPONENTS OK'} (${rows.length} cases: ${count(/ -> read/)} read, ${count(/ -> refused/)} refused, ${count(/ -> its own/)} always there, ${count(/ -> no such room/)} no such room, ${count(/ -> -0:/)} with -0)`);
    process.exit(bad.length || !rows.length ? 1 : 0);
}

const [k, n] = SHARD.split('/').map(Number), file = path.join(DIR, `sweep${k}`), print = console.log;
console.log = console.warn = console.info = console.debug = () => { };
const { world } = await buildSceneWorld({ ...base, name: 'sweep', players: [], npcs: [] }, 'reduced');
const sendable = [...componentKinds(world).values()].map(c => c.name).sort();
const cases = [];
for (const place of Object.keys(PLACES)) {
    cases.push([place, 'nothing', () => play(place, undefined, undefined, file)]);
    for (const name of joined(place) ? [...sendable, ...Object.keys(BY_HAND)] : sendable) {
        if (name in BY_HAND) {
            cases.push([place, name, () => play(place, name, BY_HAND[name], file)]);
            if (!numbers(BY_HAND[name], 0).next().done) cases.push([place, name, () => negativeZeros(place, name, BY_HAND[name], file)]);
            continue;
        }
        if (!(name in SAMPLES)) { if (k === 0) print(`BAD ${name}: no sample of it here`); continue; }
        for (const value of samplesOf(name)) {
            cases.push([place, name, () => play(place, name, value, file)]);
            if (!numbers(value, 0).next().done) cases.push([place, name, () => negativeZeros(place, name, value, file)]);
        }
    }
    for (const name of [...tsComponents(), 'NoSuchComponent'].filter(c => !sendable.includes(c) && !(joined(place) && c in BY_HAND))) {
        // (A record can say it. TypeScript's Serializer leaves it out, and plays on.)
        // (A baseline that says it is another build's.)
        cases.push([place, name, () => joined(place) ? play(place, name, true, file) : PLACES[place].arrivals || place === "a mission's ship" ? play(place, name, true, file).then(([what]) => [what, what === 'read']) : plant(place, name, file)]);
    }
}
for (const [i, [place, name, run]] of cases.entries()) {
    if (i % n !== k || ONLY && ONLY !== name || PLACE && !place.includes(PLACE)) continue;
    let what, right;
    try { [what, right] = await run(); } catch (e) { [what, right] = [`the sweep failed: ${e.stack}`.replaceAll('\n', ' '), false]; }
    print(`${right ? 'ok ' : 'BAD'} ${name} on ${place} -> ${what}`);
}
process.exit(0);
