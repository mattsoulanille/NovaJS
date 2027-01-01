#!/usr/bin/env node
// A pilot saved with a plug-in that has since been taken away: what of it the client sends, and whether the engine plays it as TS does.
//   node ts_harness/missing_ids.mjs --list
//   node ts_harness/missing_ids.mjs <case> <scene.json>        a scene for many_check.mjs, with the records that the client would send
//   node ts_harness/missing_ids.mjs --check <nova_sim> <sim_wasm.wasm> <dir> [--jobs N] [case...]      all of them, against what EXPECTED says; and whether each field of a save has its case
// Each case puts one id that the data lack into a saved game (`gone:...`, as a plug-in's own would be). Everything else is the client's own code: the save is written and read
// (save_game.ts), opened as with the title's Load Anyway (player_start.ts), its escorts decoded and prepared (system_entry.ts), and the fleet put in (fleet_insertion.ts) over a
// bridge that stages each ship as the simulation's host does and then writes the record down. What the client leaves out or its staging refuses is in `made_of.held_back`.
// `plugin` makes no id up: a plug-in of its own beside the synthetic data, a pilot who flies there with two escorts and what the plug-in has to give, their save as
// the client writes it; and then the same save where the plug-in is not.
// (With NODE_ENV=production, as the game is played: a dev build of TS throws for a ship with an oütf that is not there.)
import './own_checkout.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const say = console.log, warned = []; console.log = console.info = console.debug = () => { }; console.warn = (...a) => warned.push(a.map(String).join(' ').slice(0, 300));
const stored = new Map();
Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: { getItem: k => stored.get(k) ?? null, setItem: (k, v) => stored.set(k, String(v)), removeItem: k => stored.delete(k), key: i => [...stored.keys()][i] ?? null, get length() { return stored.size; }, clear: () => stored.clear() } });
const { buildSceneWorld, buildNpc, sceneGameData, plainText } = await import('./scene_world.mjs');
const { preparePlayerStart } = await import('nova/dist/src/client/player_start.js');
const { insertPlayerAndFleet } = await import('nova/dist/src/client/fleet_insertion.js');
const { FleetLedger, prepareMissionShips } = await import('nova/dist/src/client/fleet_ledger.js');
const { takePendingHires } = await import('nova/dist/src/spaceport/pending_escorts.js');
const { takeMissingAmmoStock } = await import('nova/dist/src/spaceport/escort_restock.js');
const { encodeSave, extractSaveData, saveDefaults, SAVE_KEY, extractSavedEscorts, restoreSavedEscorts, prepareCarriedEntitiesForFreshWorld } = await import('nova/dist/src/nova_plugin/pilot/index.js');
const { PEER_LOCAL_COMPONENTS } = await import('nova/dist/src/nova_plugin/player/ship_control.js');
const { stageEncodedComponentsGameData, deriveEntityComponents } = await import('nova/dist/src/nova_plugin/core/index.js');
const { loadEntityGameData } = await import('nova/dist/src/nova_plugin/spawn/index.js');
const { SerializerResource } = await import('nova_ecs/plugins/serializer_plugin');
const { MovementStateComponent } = await import('nova_ecs/plugins/movement_plugin');
const { Position } = await import('nova_ecs/datatypes/position');
const { Angle } = await import('nova_ecs/datatypes/angle');
const { Vector } = await import('nova_ecs/datatypes/vector');

const SYSTEM = 'nova:128', PRIOR = 'the-pilot-before', PEER = 'p-ann';
const objective = more => ({ goal: 0, systemId: null, shipStart: 0, behavior: 0, dudeId: 'nova:128', total: 1, satisfied: 0, complete: false, failed: false, shipDonePending: false, live: [], ...more });
const mission = (id, more = {}) => ({ id, acceptedDay: 1, acceptedAt: 'nova:128', travelPlanet: null, returnPlanet: null, cargoType: 0, cargoQty: 0, cargoLoaded: false, travelDone: false, deadlineDay: null, ...more });
const part = (e, name) => e.entity.components.find(([n]) => n === name) ?? e.entity.components[e.entity.components.push([name, undefined]) - 1];
/** What is put into the save. `s`: the save; `hired`, `fighter`: escorts of it, as they are encoded. */
const CASES = {
    nothing: () => { },
    ship: s => { s.ship = 'gone:128'; },
    system: s => { s.system = 'gone:128'; },
    outfit: s => { s.outfits.push(['gone:128', 1]); },
    // (An oütf that a wëap makes of itself. The wëap is here, but no shïp has it built in any more: a plug-in had changed a shïp, or the pilot came out of a file of the original.
    // A launcher then, with such rounds alone, and some of them beside those of the data.)
    outfit_built_in: s => { s.outfits.push(['nova:128:builtInWeapon', 1]); },
    outfit_built_in_rounds: s => { s.outfits.push(['nova:129', 1], ['nova:129:builtInAmmo', 2]); },
    outfit_built_in_all: s => { s.outfits.push(['nova:129:builtInAmmo', 1], ['nova:129:builtInWeapon', 2], ['nova:130', 1]); },
    legal_record: s => { s.legalRecords.push(['gone:128', -50], ['nova:129', 7]); },
    // (A save from before the records were per system: the client gives each system what the old one says of its gövt.)
    govt_records: s => { s.govtRecords = [['gone:128', -50], ['nova:128', -9]]; },
    rank: s => { s.ranks.push('gone:128', 'nova:128'); },
    junk: s => { s.cargo.push(['junk:gone:128', 3]); },
    mission_cargo: s => { s.cargo.push(['mission:gone:128', 3]); },
    mission: s => { s.missions.push(['gone:128', mission('gone:128', { travelPlanet: 'gone:129', returnPlanet: 'gone:130', acceptedAt: 'gone:131' })]); },
    mission_ships: s => { s.missions.push(['gone:132', mission('gone:132', { shipObjective: objective({ systemId: SYSTEM, dudeId: 'gone:133', total: 2 }) })]); },
    abort_ships: s => { s.autoAbortShips = [{ missionId: 'gone:128', travelPlanet: 'gone:130', returnPlanet: null, shipObjective: objective({ systemId: SYSTEM, dudeId: 'gone:129' }) }]; },
    cron: s => { s.cronStates.push(['gone:128', { phase: 'active', phaseStart: 1, nextEligible: 3 }]); },
    dominated: s => { s.dominated = ['gone:128', 'nova:128']; },
    reinforcement_calls: s => { s.reinforcementCalls = [['gone:128', 5]]; },
    stored_ship: s => { s.storedShips.push({ ship: 'gone:128', name: 'x', outfits: [['gone:129', 2]], cargo: [['junk:gone:130', 1]], fuel: 100, storedAt: 'gone:131' }); },
    notice: s => { s.pendingNotices = [{ missionId: 'gone:128', missionName: 'x', text: 'x', type: 'failed' }]; },
    stellar_string: s => { s.stellarSetStrings = { next: 2, pending: [{ seq: 1, planetId: 'gone:128', kind: 'dominate' }] }; },
    hire: s => { s.pendingHires = [{ ship: 'gone:128', cargo: [] }, { ship: 'nova:129', cargo: [['junk:gone:128', 2]] }]; },
    escort_ship: (s, hired) => { part(hired, 'Ship')[1] = { id: 'gone:128' }; },
    escort_outfit: (s, hired) => { part(hired, 'OutfitsStateComponent')[1].push(['gone:128', { count: 1 }]); },
    escort_outfit_and_weapon: (s, hired) => { CASES.escort_outfit(s, hired); CASES.escort_weapon(s, hired); },
    escort_outfit_built_in: (s, hired) => { part(hired, 'OutfitsStateComponent')[1].push(['nova:128:builtInWeapon', { count: 1 }]); },
    // (As every save has it from before the rounds of a wëap went to the oütf of whose rounds it fires: 4abcb0d05.)
    escort_outfit_built_in_rounds: (s, hired) => { part(hired, 'OutfitsStateComponent')[1].push(['nova:129:builtInWeapon', { count: 1 }], ['nova:129:builtInAmmo', { count: 3 }]); },
    escort_weapon: (s, hired) => { const w = part(hired, 'WeaponsStateComponent')[1]; w.push(['gone:128', { ...structuredClone(w[0][1]), firing: true }]); },
    // (The wëap is there, but it was another then. Or the client is older, and did not write this yet.)
    escort_weapon_changed: (s, hired) => { Object.assign(part(hired, 'WeaponsStateComponent')[1][0][1], { reach: 777.5, subReach: 900, suicideReach: 40, turreted: true, fireGroup: 'secondary', ammoOutfits: ['gone:128'] }); },
    escort_weapon_older: (s, hired) => { const w = part(hired, 'WeaponsStateComponent')[1][0][1]; delete w.reach; delete w.turreted; },
    escort_ammo_stock: (s, hired) => { part(hired, 'PlayerEscort')[1].ammoStock = [['gone:128', 3], ['nova:130', 4]]; },
    escort_upgrade: (s, hired) => { part(hired, 'PlayerEscort')[1].deal = { kind: 'upgrade', toShip: 'gone:128' }; },
    escort_govt: (s, hired) => { part(hired, 'GovtComponent')[1] = { id: 'gone:128' }; },
    escort_junk: (s, hired) => { part(hired, 'Cargo')[1] = [['junk:gone:128', 2]]; },
    escort_jump: (s, hired) => { part(hired, 'JumpSequence')[1] = { to: 'gone:128', stage: 'stopping', direction: 1 }; },
    /** All that is played on both sides, in one save. */
    all: (...a) => { for (const k of Object.keys(CASES)) if (k !== 'all' && EXPECTED[k].sent && !EXPECTED[k].held && !EXPECTED[k].rust) CASES[k](...a); },
    /** (`fly` has made this one.) */
    plugin: () => { },
    fighter_bay: (s, hired, fighter) => { part(fighter, 'BayFighterComponent')[1].bayWeaponId = 'gone:128'; },
    // (Its launcher is empty. Is it out of rounds, and does it go home? Nobody can say, for a wëap that is not here.)
    fighter_empty: (s, hired, fighter) => { const w = part(fighter, 'WeaponsStateComponent')[1]; w.push(['nova:129', { ...structuredClone(w[0][1]), fireGroup: 'secondary' }], ['gone:129', structuredClone(w[0][1])]); },
    fighter_ammo: (s, hired, fighter) => { part(fighter, 'BayFighterComponent')[1].ammoOutfit = 'gone:128'; },
};
/**
 * What becomes of it. `sent`: the ids that reach the room; `held`: what the client does with the rest, and `names`: what it tells the player is missing; `ships`: how many ships it sends;
 * `anew`: not a word is said, and each escort has the wëaps that its oütfs give it here (#511, withoutStaleEscortWeapons); `rust`: why the engine alone refuses the ship (elsewhere it plays as TS does).
 */
const UNINSTALLED = 'first refused: This saved game needs content that is not installed';
const ESCORTS_OUTFIT = { held: UNINSTALLED, names: "(escort's outfit gone:128)", anew: true };
const EXPECTED = {
    nothing: {}, ship: { held: UNINSTALLED, names: '(ship gone:128)' }, system: {}, outfit: { held: UNINSTALLED, names: '(outfit gone:128)' },
    // (TS makes such an oütf of its wëap whenever it is asked for one, and so does the engine: `add_made_outfits`.)
    outfit_built_in: {}, outfit_built_in_rounds: {}, outfit_built_in_all: {}, escort_outfit_built_in: {}, escort_outfit_built_in_rounds: {}, legal_record: { sent: ['gone:128'] }, govt_records: {}, rank: { sent: ['gone:128'] }, junk: { sent: ['junk:gone:128'] },
    mission_cargo: { sent: ['mission:gone:128'] }, mission: { sent: ['gone:128', 'gone:129', 'gone:130', 'gone:131'] }, mission_ships: { sent: ['gone:132', 'gone:133'] }, abort_ships: { sent: [] }, cron: { sent: ['gone:128'] },
    dominated: { sent: ['gone:128'] }, reinforcement_calls: { sent: ['gone:128'] }, stored_ship: { sent: ['gone:128', 'gone:129', 'gone:131', 'junk:gone:130'] }, notice: { sent: ['gone:128'] }, stellar_string: { sent: ['gone:128'] },
    hire: { sent: ['junk:gone:128'], held: UNINSTALLED, names: '(hired escort gone:128)' }, escort_ship: { held: UNINSTALLED, names: '(escort gone:128)', ships: 2 },
    escort_outfit: ESCORTS_OUTFIT, escort_outfit_and_weapon: ESCORTS_OUTFIT, escort_ammo_stock: ESCORTS_OUTFIT, escort_weapon: { anew: true }, escort_weapon_changed: { sent: ['gone:128'] }, escort_weapon_older: {}, escort_upgrade: { sent: ['gone:128'] },
    // (No escort of a save has a gövt: a hired one is made without, and a captured one loses its own.)
    escort_govt: { sent: ['gone:128'], rust: 'unknown gövt gone:128' }, escort_junk: { sent: ['junk:gone:128'] }, escort_jump: {},
    all: { sent: ['gone:128', 'gone:129', 'gone:130', 'gone:131', 'gone:132', 'gone:133', 'junk:gone:128', 'junk:gone:130', 'mission:gone:128'] },
    plugin: { sent: ['gone:200', 'gone:201', 'gone:202', 'junk:gone:200'], held: UNINSTALLED }, fighter_bay: { sent: ['gone:128'] }, fighter_empty: { anew: true }, fighter_ammo: { sent: ['gone:128'] },
};
/** Each field of a save: the case that has an id of it, or why none has. */
const FIELDS = {
    ship: 'ship', outfits: 'outfit', system: 'system', missions: 'mission', ranks: 'rank', cargo: 'junk', cronStates: 'cron', legalRecords: 'legal_record', govtRecords: 'govt_records', escorts: 'escort_ship', autoAbortShips: 'abort_ships', storedShips: 'stored_ship',
    pendingHires: 'hire', reinforcementCalls: 'reinforcement_calls', dominated: 'dominated', pendingNotices: 'notice', stellarSetStrings: 'stellar_string',
    credits: { no: 'a number' }, date: { no: 'a date' }, combatRatings: { no: 'only `kills` is read' }, discovery: { no: "the client's own map: no component" }, novaControlBits: { no: 'numbers' },
    controlBits: { no: 'those of a plug-in that is not there stay with the client (control_bit_namespaces.ts)' }, plugins: { no: 'names, for a message' }, playerUuid: { no: 'replaced' }, shipName: { no: 'free text' }, shipColor: { no: 'a colour' }, stockOutfits: { no: 'a flag' },
};
const [CASE, OUT] = process.argv.slice(2);
if (CASE === '--check') {
    const { spawn } = await import('node:child_process'), here = path.dirname(fileURLToPath(import.meta.url));
    const args = process.argv.slice(3), at = args.indexOf('--jobs'), jobs = at < 0 ? 4 : Number(args.splice(at, 2)[1]), [native, wasm, dir, ...only] = args, bad = [];
    const { SaveData } = await import('nova/dist/src/nova_plugin/pilot/save_game.js');
    const fields = SaveData.types.flatMap(t => Object.keys(t.props));
    if (fields.length < 20) bad.push('the fields of a save are not found');
    bad.push(...fields.filter(k => !(CASES[FIELDS[k]] || FIELDS[k]?.no)).map(k => `a save has ${k}, of which missing_ids.mjs says nothing: can it name what the data lack?`));
    bad.push(...Object.keys(CASES).filter(k => !EXPECTED[k]).map(k => `${k}: nothing is said of what becomes of it`));
    const run = (...a) => new Promise(done => { let said = ''; const p = spawn(process.execPath, a, { env: { ...process.env, NODE_ENV: 'production' } }); p.stdout.on('data', d => said += d); p.stderr.on('data', d => said += d); p.on('close', code => done({ code, said: said.trim() })); });
    const rest = only.length ? only : Object.keys(CASES), last = said => { try { return JSON.parse(said.split('\n').at(-1)); } catch { return undefined; } };
    fs.mkdirSync(dir, { recursive: true });
    await Promise.all(Array.from({ length: jobs }, async () => {
        for (let k; (k = rest.shift());) {
            const file = path.join(dir, `${k}.json`), want = { sent: [], ...EXPECTED[k] }, made = await run(path.join(here, 'missing_ids.mjs'), k, file), of = last(made.said), wrong = [];
            if (!of) { bad.push(`${k}: ${made.said.slice(-400)}`); continue; }
            if (`${of.gone_sent.toSorted()}` !== `${want.sent.toSorted()}`) wrong.push(`${of.gone_sent.join(' ') || 'nothing'} is sent, not ${want.sent.join(' ') || 'nothing'}`);
            if (want.held ? !of.held_back.some(h => h.startsWith(want.held)) : of.held_back.length) wrong.push(`held back: ${of.held_back.join('; ') || 'nothing'}`);
            if (want.names && !of.held_back.some(h => h.includes(want.names))) wrong.push(`the player is not told of ${want.names}: ${of.held_back.join('; ')}`);
            if (want.ships && of.sent !== want.ships) wrong.push(`${of.sent} ships are sent, not ${want.ships}`);
            if (want.anew && of.armed_otherwise.length) wrong.push(`${of.armed_otherwise.join(' ')} has other wëaps than the data give it`);
            if (want.anew && !want.held && of.warned.length) wrong.push(`it is said: ${of.warned.join('; ')}`);
            const ran = await run(path.join(here, 'many_check.mjs'), native, wasm, path.join(dir, k), file, ...(['all', 'plugin'].includes(k) ? ['--joiners', '4,60,150'] : ['--quick'])), r = last(ran.said);
            const why = JSON.stringify(r?.problems ?? ran.said.slice(-600));
            if (want.rust ? r?.ok !== false || !why.includes(want.rust) : r?.ok !== true) wrong.push(want.rust ? `the engine does not refuse it for "${want.rust}": ${why.slice(0, 600)}` : why.slice(0, 900));
            bad.push(...wrong.map(w => `${k}: ${w}`));
            say(`${wrong.length ? 'WRONG' : 'ok'} ${k}${want.rust ? ` (refused by the engine: ${want.rust})` : ''}`);
        }
    }));
    say(bad.length ? bad.join('\n') : 'MISSING IDS OK');
    process.exit(bad.length ? 1 : 0);
}
if (CASE === '--list') { say(Object.keys(CASES).join('\n')); process.exit(0); }
if (!CASES[CASE] || !OUT) { console.error('usage: missing_ids.mjs --list | <case> <scene.json> | --check <nova_sim> <sim_wasm.wasm> <dir>'); process.exit(2); }

const foe = { uuid: 'foe', shipId: 'nova:129', x: 500, y: 300, rotation: 1, vx: 0, vy: 0, aiType: 3, govt: 'nova:129', outfits: [['nova:128', 2]], npcState: { aggressor: 'ann' }, target: 'ann' };
const scene = { name: `missing_ids.${CASE}`, system: SYSTEM, slice: 'missions', ticks: 700, inputSeed: 1, rngSeed: 7, ships: [], players: [], npcs: [foe], patches: { Ship: { 'nova:131': { aiFlags: { runsAwayWhenOutOfAmmo: true } } } } };
/** A plug-in named `gone` in `dir`, which is then a data folder with it. It changes a wëap and a shïp of the data, and puts a wëap of its own on an oütf that is there. */
async function pluginData(dir) {
    const { SYNTHETIC_DATA_ROOT, makeSyntheticGameData } = await import('nova/dist/src/communication/simulation_test_fixture.js');
    const { buildPluginResources } = await import('../../scripts/novaref/plugin_make.mjs');
    const { buildResourceFork } = await import('resource_fork');
    const base = path.join(SYNTHETIC_DATA_ROOT, 'Nova Files'), more = (type, id, clone, set, over) => ({ type, id, clone: `${type}:${clone}`, set, ...over ? { override: true } : {} });
    const resources = buildPluginResources({ stock: base, resources: [
        // (All made up.)
        more('wëap', 200, 128, { speed: 900 }), more('oütf', 128, 128, { modVal: 200 }, true), more('wëap', 129, 129, { duration: 90, speed: 1100 }, true),
        more('shïp', 200, 131, { speed: 700 }), more('shïp', 129, 129, { speed: 500, shield: 900, escortUpgradeTo: 200, escortUpgradeCost: 5 }, true),
        more('oütf', 200, 129, {}), more('wëap', 201, 133, {}), more('oütf', 201, 138, { modVal: 201 }), more('oütf', 202, 139, { modVal: 201 }),
        more('ränk', 200, 128, {}), more('sÿst', 200, 129, { x: 900 }), more('mïsn', 200, 128, {}), more('jünk', 200, 128, {}), more('crön', 200, 128, {}),
    ] });
    fs.rmSync(dir, { recursive: true, force: true });
    fs.mkdirSync(path.join(dir, 'Plug-ins'), { recursive: true });
    fs.symlinkSync(base, path.join(dir, 'Nova Files'));
    const fork = buildResourceFork(resources, { dataOffset: 256 });
    // (As scripts/novaref/plugin_make.mjs does.)
    fs.writeFileSync(path.join(dir, 'Plug-ins', 'gone'), new Uint8Array(fork));
    return makeSyntheticGameData(dir);
}
/** The save of a pilot who has flown there. */
async function fly(data) {
    const pilot = {
        SystemLegalRecords: [['gone:200', -50], ['nova:129', 7]], ActiveRanksComponent: ['gone:200', 'nova:128'], Cargo: [['junk:gone:200', 3], ['food', 2]],
        Missions: [['gone:200', mission('gone:200')]], CronStates: [['gone:200', { phase: 'active', phaseStart: 1, nextEligible: 3 }]], CombatRating: { kills: 12 },
    };
    const player = { uuid: PRIOR, shipId: 'nova:130', ...at, outfits: [['nova:128', 2], ['gone:200', 1], ['gone:201', 1], ['gone:202', 2]], peer: PEER, pilot };
    const npcs = [escort('hired', { shipId: 'nova:129', outfits: [['nova:128', 2], ['nova:129', 1]] }), escort('second', { shipId: 'nova:131', slot: 1 }),
        escort('fighter', { shipId: 'nova:131', slot: 2, components: { Owner: { owner: PRIOR }, Source: PRIOR, BayFighterComponent: { bayWeaponId: 'gone:201', ammoOutfit: 'gone:202' } }, marks: ['ReturnWhenTargetRemoved'] })];
    const { world: there } = await buildSceneWorld({ ...scene, players: [player], npcs: [...npcs, { ...foe, target: PRIOR, npcState: { aggressor: PRIOR } }] }, 'reduced', [], data);
    for (let k = 0; k < 90; k++) there.step();
    const of = uuid => there.entities.get(uuid) ?? (() => { throw new Error(`${uuid} is gone`); })();
    const marker = [...of('hired').components].find(([c]) => c.name === 'PlayerEscort')[1];
    marker.deal = { kind: 'upgrade', toShip: 'gone:200' };
    const save = extractSaveData(of(PRIOR), SYSTEM);
    return JSON.parse(JSON.stringify({ ...save, playerUuid: PRIOR, escorts: extractSavedEscorts(['hired', 'second', 'fighter'].map(uuid => ({ uuid, entity: of(uuid) })), there.resources.get(SerializerResource)) }));
}

const { world, gameData } = await buildSceneWorld({ ...scene, npcs: [] }), serializer = world.resources.get(SerializerResource);

// The save, as it was written then.
const at = { x: 60, y: 0, rotation: 0, vx: 0, vy: 0 }, escort = (uuid, more) => ({ uuid, ...at, aiType: 0, govt: null, hiredBy: PRIOR, slot: 0, owner: PEER, outfits: [['nova:128', 2]], ...more });
const fleet = [];
for (const n of [escort('hired', { shipId: 'nova:129' }), escort('fighter', { shipId: 'nova:131', slot: 1, components: { Owner: { owner: PRIOR }, Source: PRIOR, BayFighterComponent: { bayWeaponId: 'nova:133', ammoOutfit: 'nova:139' } }, marks: ['ReturnWhenTargetRemoved'] })]) {
    const entity = await buildNpc(world, gameData, n);
    deriveEntityComponents(world, entity);
    fleet.push({ uuid: n.uuid, entity });
}
const save = CASE === 'plugin' ? await fly(await pluginData(`${path.resolve(OUT)}.data`)) : JSON.parse(JSON.stringify({ ...saveDefaults(), ship: 'nova:130', outfits: [['nova:128', 2], ['nova:138', 1], ['nova:139', 2]], system: SYSTEM, playerUuid: PRIOR, escorts: extractSavedEscorts(fleet, serializer) }));
CASES[CASE](save, save.escorts[0], save.escorts[1]);
stored.set(SAVE_KEY, encodeSave(save));

// Opened without it.
const heldBack = [], records = [], ledger = new FleetLedger();
const runtime = { gameData, fleet: ledger, saves: { controlBits: undefined, loadCheckpointBaseline() { }, installCheckpointRecorder() { }, rebaseCheckpointShip() { } } };
const open = loadAnyway => preparePlayerStart(runtime, new URLSearchParams(), () => PEER, { loadAnyway });
const { ship } = await open(false).catch(e => { heldBack.push(`first refused: ${e.message}`); return open(true); });
ship.components.set(MovementStateComponent, { accelerating: 0, position: new Position(0, 0), rotation: new Angle(0), turnBack: false, turning: 0, turnTo: null, velocity: new Vector(0, 0) });
if (!ledger.restoredSave) throw new Error(`the save does not decode: ${warned.join(' | ')}`);
const { escorts: blobs, armament, playerUuid: prior } = ledger.restoredSave;
const escorts = restoreSavedEscorts(blobs, serializer, { player: prior, armament });
for (const { entity } of escorts) await takeMissingAmmoStock(entity, { getOutfit: id => gameData.data.Outfit.get(id) }).catch(e => heldBack.push(`no ammo snapshot: ${e.message}`));
const batch = escorts.map(e => ({ ...e, player: 'ann', priorPlayer: prior }));
prepareCarriedEntitiesForFreshWorld(ship, 'ann', batch, undefined);
const hires = takePendingHires(ship), missionShips = await prepareMissionShips(gameData, ship, 'ann', SYSTEM, batch.length + hires.length, undefined, undefined, false);
const bridge = { async addEntity(uuid, entity) {
    const encoded = structuredClone(serializer.encode(entity));
    encoded.components = encoded.components.filter(([name]) => !PEER_LOCAL_COMPONENTS.has(name));
    // (typescript_core.ts, `staging.entities`: what this rejects is never sent.)
    await stageEncodedComponentsGameData(gameData, [encoded.components]);
    const decoded = serializer.decode(structuredClone(encoded));
    if (decoded._tag === 'Left') throw new Error('does not decode');
    await loadEntityGameData(world, decoded.right);
    records.push({ kind: 'addEntity', uuid, entity: encoded });
} };
let n = 0;
const { failed } = await insertPlayerAndFleet({ bridge, playerUuid: 'ann', player: ship, escorts: batch, hires, missionShips, ownerUuid: PEER, baseSlot: 0, mintUuid: () => `ann-${n++}`, getShip: id => gameData.data.Ship.get(id) });
heldBack.push(...failed.map(f => `kept on the client's roster: ${f.uuid}`));
const tap = (tick, action) => [{ tick, inputs: [{ kind: 'control', events: [{ action, state: 'start' }] }] }, { tick: tick + 5, inputs: [{ kind: 'control', events: [{ action, state: false }] }] }];
const all = [{ tick: 3, inputs: records }, { tick: 6, inputs: [{ kind: 'setTarget', target: 'foe' }] }, ...tap(8, 'attack'), ...tap(14, 'nextSecondary'), ...tap(20, 'firePrimary'), ...tap(30, 'fireSecondary'), ...tap(60, 'accelerate')];
// (What a ship of a save has for its wëaps is of the game that it was armed in. Which of them the data would arm otherwise:)
const arms = l => JSON.stringify(l.map(([id, { firing, target, lastFired, ...s }]) => [id, Object.entries(s).sort(([a], [b]) => a < b ? -1 : 1)]));
scene.oddCounts = [];
for (const { uuid, entity } of records) {
    const has = (e, name) => e.components.find(([n]) => n === name)?.[1], of = name => has(entity, name), sent = of('WeaponsStateComponent');
    if (!sent) continue;
    const here = await buildNpc(world, gameData, { uuid: `${uuid} here`, ...at, shipId: of('Ship').id, aiType: 0, govt: null, outfits: (of('OutfitsStateComponent') ?? []).map(([id, { count }]) => [id, count]) });
    deriveEntityComponents(world, here);
    const theirs = JSON.parse(JSON.stringify(has(serializer.encode(here), 'WeaponsStateComponent') ?? []));
    if (arms(theirs) !== arms(JSON.parse(JSON.stringify(sent)))) scene.oddCounts.push(uuid);
}
scene.records = all.sort((a, b) => a.tick - b.tick).map((r, seq) => ({ tick: r.tick, peerId: PEER, seq, inputs: r.inputs }));
scene.made_of = { case: CASE, sent: records.length, held_back: heldBack, armed_otherwise: scene.oddCounts, gone_sent: [...new Set(JSON.stringify(records).match(/[a-z:]*gone:\d+/g) ?? [])], warned: warned.filter(w => /gone/.test(w)).slice(0, 8) };
fs.writeFileSync(OUT, plainText(scene));
say(JSON.stringify(scene.made_of));
