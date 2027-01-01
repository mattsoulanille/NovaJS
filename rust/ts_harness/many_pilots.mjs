#!/usr/bin/env node
// Rooms of three to eight pilots in which rare events meet: node ts_harness/many_pilots.mjs <seed> <scene.json> [--values]
// TS plays the room while this looks at it and gives the pilots their inputs, by what is there at that tick. Then it plays it again with more inputs, aimed at the very ticks at
// which something rare came to pass (a ship taken, sold, docked, gone, out by a jump or a gate; a mission ended), or at one or two beside them. Everything ends up in the scene's `records`, as sent.
// --values: numbers and lists at their ends (0, -0, 1, the largest), ids twice, targets gone, in inputs and in the ships that come in.
// --anything: whatever names an entity (whom to target, hail, board, order, sell; who made an offer, whom a ship follows; what is taken away) names in two of five cases
// anything the room has: a shot, a beam, a blast, a rock, a box, a stellar, the room itself; and there are rocks and boxes. No client sends most of it.
// --loops: wëaps that release each other, beams among them, each with a limit of its own from -1 to 4; and most prizes and hired ships come with an identity of an earlier room, whose uuids this one
// gives again: bare, with a stamp, or the same as another ship has.
// --session: as the game begins a room. Its world is `makeSystem`'s own, with its traffic, and nobody has stepped it; what is there else comes by the records from the first tick on: the relay's
// opening, then each pilot with his fleet (and the others that the room begins with otherwise), most of them on that very tick. So the records alone tell the room (replay_rooms.mjs, genesis).
// --built-in: many of the ships have oütfs that a wëap makes of itself (novaparse built_in_weapon_outfit.ts) and that no shïp of the data is sold with, as out of an old save: launchers with such rounds
// alone, with those of the data as well, and with none, so that who boards another takes some along.
// Neither: what a real client can send, so the engine must refuse nothing of it that TS lets in (many_check.mjs). `made_with` in the scene says which of the two it was made with.
// Prints one JSON line: what met what, how often.
import './own_checkout.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { draws } from './late_room.mjs';
const args = process.argv.slice(2), VALUES = args.includes('--values'), ANYTHING = args.includes('--anything'), LOOPS = args.includes('--loops'), SESSION = args.includes('--session'), BUILT_IN = args.includes('--built-in'), [SEED, OUT] = args.filter(a => !a.startsWith('--'));
const quiet = () => { }; const say = console.log; console.log = console.warn = console.info = console.debug = quiet;
const { buildSceneWorld, buildNpc, sceneGameData, plainText } = await import('./scene_world.mjs');
const { applyPlayerRecords } = await import('./player_scene.mjs');
const { encodeMissionInputs } = await import('./missions_scene.mjs');
const { loadInputRecordsGameData, SimulationInputType } = await import('nova/dist/src/communication/simulation_input.js');
const { inputThroughWire } = await import('nova/dist/src/communication/wire_schemas.js');
const { SerializerResource } = await import('nova_ecs/plugins/serializer_plugin');
const { TimeResource } = await import('nova_ecs/plugins/time_plugin');
const { LandEvent } = await import('nova/dist/src/nova_plugin/travel/planet_plugin.js');
const { EscortLandedEvent } = await import('nova/dist/src/nova_plugin/escorts/player_escort_plugin.js');
const { FighterDockedEvent } = await import('nova/dist/src/nova_plugin/escorts/bay_plugin.js');
const { GateTransitEvent } = await import('nova/dist/src/nova_plugin/travel/gate_transit_plugin.js');
/** Keys that the client keeps to itself: the panel of the escorts (`display/escort_panel.ts`, `filter`), the frame counter and the scale (`game_session.ts`, `emitControlEvents`). */
const CLIENT_ONLY = /^(escorts|toggleFpsMeter|uiScale(Up|Down)|globalScale(Up|Down)|resetScale)$/;
const { ControlAction } = await import('nova/dist/src/nova_plugin/core/controls.js'), KEYS = Object.keys(ControlAction.keys).filter(k => !CLIENT_ONLY.test(k));
const { CarriedClockComponent } = await import('nova/dist/src/nova_plugin/pilot/transition_prep.js');
const SHAPES = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, '../crates/sim/src/wire_shapes.json')));

const seed = Number(SEED), r = draws(seed * 2654435761 + 77), odds = p => r() < p, int = (a, b) => a + Math.floor(r() * (b - a + 1)), pick = l => l[Math.floor(r() * l.length)];
const some = (n, f) => Array.from({ length: n }, (_, k) => f(k));
const TICKS = int(260, 420) * Number(process.env.LONG ?? 1), N = int(3, 8), SYSTEM = pick(['nova:128', 'nova:128', 'nova:130', 'nova:130', 'nova:129']);
const NAMES = ['ann', 'ben', 'cy', 'dee', 'eve', 'fay', 'gil', 'hal'].slice(0, N), peer = n => `p-${n}`, ofPeer = p => p.slice(2);
const SPOBS = { 'nova:128': [['nova:128', 120, -80], ['nova:129', -260, 140], ['nova:133', -40, 320], ['nova:134', 420, 220]], 'nova:129': [['nova:130', 0, 250], ['nova:137', -320, -220]], 'nova:130': [['nova:132', 60, 200], ['nova:135', -320, -160]] }[SYSTEM];
const GALAXY = ['nova:128', 'nova:129', 'nova:130', 'nova:131'], NEXT = { 'nova:128': ['nova:129', 'nova:130'], 'nova:129': ['nova:128', 'nova:131'], 'nova:130': ['nova:128'] }[SYSTEM];
const HULLS = ['nova:128', 'nova:129', 'nova:130', 'nova:131', 'nova:133'];

// ---------------------------------------------------------------- the room as it begins
const patches = { Outfit: { 'nova:156': { marines: 400000 }, 'nova:153': { persistent: true }, 'nova:135': { persistent: odds(0.5) } },
    Ship: { 'nova:128': { escortUpgradeShip: 'nova:129' }, 'nova:129': { escortUpgradeShip: 'nova:131' }, 'nova:130': { escortUpgradeShip: 'nova:129' } } };
if (odds(0.4)) for (const h of ['nova:129', 'nova:130', 'nova:131']) if (odds(0.6)) patches.Ship[h] = { ...patches.Ship[h], physics: { canJumpWithoutSlowing: true, jumpSpeedMult: 1.6, multiJump: int(0, 2) } };
for (const [id] of SPOBS) if (odds(id === SPOBS[0][0] ? 0.8 : 0.4)) (patches.Planet ??= {})[id] = { minStatus: pick([-5, 0, 5]) };
// What a pilot sets out to do, besides what comes to mind: lands (or takes the gate), calls its fighters home, blows itself up with them out, haggles, or takes the ship that others take too.
const FOCUS = process.env.FOCUS ? ['chain', 'dock', 'haggle', 'land'][seed % 4] : undefined;
const PLOT = Object.fromEntries(NAMES.map(n => [n, { what: FOCUS && odds(0.7) ? FOCUS : pick(['land', 'land', 'land', 'dock', 'dock', 'bomb', 'haggle', 'haggle', 'chain', 'chain', 'chain', 'chain', null]), from: int(30, TICKS - 150) }]));
const ARMOR = pick([15, 30, 60]), chain = Object.values(PLOT).filter(p => p.what === 'chain').length > 1; // (One hull that a few shots disable, and all who are after it around it.)
if (chain) for (const p of Object.values(PLOT)) if (p.what === 'chain') p.from = int(4, 30);
if (chain) for (const h of ['nova:130']) patches.Ship[h] = { ...patches.Ship[h], physics: { ...patches.Ship[h]?.physics, shield: 1, armor: ARMOR } };
if (ANYTHING) (patches.System ??= {})[SYSTEM] = { asteroids: int(1, 4) };
// (Places where things happen: one by a stellar, one far enough out to jump.)
const places = [[SPOBS[0][1], SPOBS[0][2]], [1700, 1500], [-1900, 1300], [-1600, -1900]].slice(0, int(2, 3));
const near = (p, by) => ({ x: p[0] + int(-by, by), y: p[1] + int(-by, by) }), still = () => ({ rotation: int(0, 62) / 10, vx: 0, vy: 0 });
const loadout = big => [['nova:128', int(1, 4)], ...(odds(0.5) ? [['nova:129', 1], ['nova:130', int(1, 8)]] : []), ...(big ? [['nova:138', int(1, 2)], ['nova:139', int(1, 5)]] : []), ...(odds(0.2) ? [['nova:143', 1]] : []), ...(big && odds(0.3) ? [['nova:150', 1], ['nova:151', int(1, 2)]] : [])];
const players = [], npcs = [], at = {};
const session = target => ({ target, creditsAvailable: int(0, 500), ammoAvailable: int(0, 3), captureOdds: 75, cargoTaken: odds(0.3), creditsTaken: odds(0.3), fuelTaken: odds(0.3), ammoTaken: odds(0.3), capture: pick(['succeeded', 'succeeded', 'succeeded', 'none', 'failed']), crimeApplied: odds(0.5) });
const mark = (n, parent, provenance) => ({ PlayerEscort: { player: n, parent, provenance, deal: pick([{ kind: 'none' }, { kind: 'none' }, { kind: 'sale' }]) } });
NAMES.forEach((n, k) => {
    const plot = PLOT[n].what, place = at[n] = plot === 'land' ? (SYSTEM === 'nova:130' && odds(0.75) ? SPOBS[1] : pick(SPOBS)).slice(1) : plot === 'chain' && chain ? places[1] : pick(places), flies = ['dock', 'bomb'].includes(plot), carrier = flies || odds(0.6), p = { uuid: n, peerId: peer(n), shipId: carrier ? 'nova:130' : pick(['nova:129', 'nova:129', 'nova:131', 'nova:128']), ...near(place, plot === 'land' ? 40 : 220), ...still(),
        outfits: [...(flies ? [['nova:138', 2], ['nova:139', 6]] : []), ...loadout(carrier).filter(o => !flies || !['nova:138', 'nova:139'].includes(o[0])), ['nova:156', 1], ...(odds(0.5) ? [['nova:137', int(1, 3)]] : []), ...(odds(0.3) ? [['nova:134', 1]] : [])], missions: [],
        pilot: { Credits: { credits: int(0, 1e5) }, SystemLegalRecords: GALAXY.filter(() => plot === 'haggle' || odds(0.4)).map(s => [s, plot === 'haggle' ? -20 : int(-30, 30)]), CombatRating: { kills: pick([0, 40, 30000]) }, PlayerNames: { pilot: n, ship: `${n}'s first` }, JumpRouteComponent: { route: [pick(NEXT)] },
            ...(odds(0.5) ? { GameDate: { day: int(1, 28), month: int(1, 12), year: 1177 } } : {}), ...(odds(0.25) ? { NoRespawn: {} } : {}), ...(odds(0.2) ? { StrictPlay: {} } : {}), ...(odds(0.3) ? { DominatedStellars: [SPOBS[0][0]] } : {}) } };
    if (plot === 'chain' && chain) { const a = k * 2 * Math.PI / N, d = int(60, 160); p.x = place[0] + Math.round(Math.sin(a) * d); p.y = place[1] + Math.round(Math.cos(a) * d); p.rotation = 0; if (p.shipId === 'nova:130') p.shipId = 'nova:129'; }
    players.push(p);
    const b = { x: p.x, y: p.y }, beside = (by = 60) => ({ x: b.x + int(-by, by), y: b.y + int(-by, by), ...still() });
    some(int(0, 3), slot => {
        const uuid = `${n}-e${slot}`, big = odds(0.45);
        npcs.push({ uuid, shipId: big ? 'nova:130' : pick(['nova:128', 'nova:129', 'nova:131']), ...beside(120), aiType: 0, govt: null, hiredBy: n, slot, owner: peer(n), outfits: loadout(big), components: mark(n, n, pick(['hired', 'captured', 'captured'])),
            ...(odds(0.3) ? { shield: 0, armor: pick([1, 20]) } : {}), ...(odds(0.4) ? { cargo: [['cargo:1', int(1, 9)]] } : {}) });
    });
    some(int(0, 2), m => {
        const id = `nova:${200 + 10 * k + m}`, goal = pick([0, 1, 2, 3, 3, 5, 6, 4]), uuid = `${n}-m${m}`, escort = goal === 3;
        p.missions.push({ id, ...(odds(0.4) ? { cargoType: 1, cargoQty: int(0, 3), cargoLoaded: odds(0.5) } : {}), ...(odds(0.3) ? { failIfPlayerDisabledOrDestroyed: true } : {}), shipObjective: { goal, total: int(1, 2), ...(escort ? { behavior: 1 } : {}) } });
        npcs.push({ uuid, shipId: pick(['nova:128', 'nova:129', 'nova:130']), ...beside(90), aiType: 3, govt: pick(['nova:128', 'nova:129', 'nova:130', 'nova:131']), missionShip: { mission: id, owner: n, ...(odds(0.2) ? { attacksOwner: true } : {}) }, hold: 'missionGoal',
            ...(escort ? { formation: { leader: n, slot: 5 + m }, firingGroup: n } : {}), ...(odds(0.6) ? { shield: 0, armor: pick([1, 1, 12]) } : {}), ...(goal === 5 && odds(0.5) ? { components: { DisabledComponent: { repairAt: null, hulk: true } }, shield: 0, armor: 1 } : {}) });
    });
    if (odds(0.7)) npcs.push({ uuid: `${n}-prize`, shipId: pick(['nova:130', 'nova:130', 'nova:129', 'nova:131']), x: p.x + int(-4, 4), y: p.y + int(-4, 4), rotation: p.rotation, vx: 0, vy: 0, aiType: 3, govt: pick(['nova:128', 'nova:129', 'nova:130', null]), shield: 0, armor: 1, outfits: loadout(odds(0.5)), cargo: [['cargo:2', int(1, 9)]] });
});
some(int(1, 4), k => npcs.push({ uuid: `foe${k}`, shipId: pick(['nova:129', 'nova:129', 'nova:130', 'nova:131']), ...near(pick(places), 500), ...still(), aiType: 3, govt: pick(['nova:129', 'nova:129', 'nova:128']), outfits: [['nova:128', int(2, 5)]], target: chain && k < 2 ? 'common' : pick(NAMES), npcState: { aggressor: pick(NAMES) } }));
if (chain) { // The carrier in the middle: nobody's, or a pilot's already.
    const of = odds(0.5) ? pick(NAMES) : undefined;
    npcs.push({ uuid: 'common', shipId: 'nova:130', x: places[1][0], y: places[1][1], ...still(), ...(of ? { aiType: 0, govt: null, hiredBy: of, slot: 6, owner: peer(of), components: mark(of, of, 'captured') } : { aiType: 3, govt: pick(['nova:129', 'nova:130']) }), outfits: loadout(true), shield: 0, armor: 1, cargo: [['cargo:2', 3]] });
}
// Who has a session open as the room begins: often more than one with the same hull.
const hulls = npcs.filter(s => !s.uuid.startsWith('foe')).map(s => s.uuid), common = chain ? 'common' : pick(hulls);
const TOGETHER = int(5, 40); // (when those who hold the common hull all answer)
for (const p of players) if (chain && PLOT[p.uuid].what === 'chain' && odds(0.9)) { p.pilot.Boarding = { ...session('common'), capture: 'succeeded' }; PLOT[p.uuid].answers = TOGETHER + pick([0, 0, 1, 2, 6, 14, 30]); } else if (odds(0.65)) p.pilot.Boarding = session(odds(0.35) && common ? common : odds(0.7) && hulls.includes(`${p.uuid}-prize`) ? `${p.uuid}-prize` : pick(hulls));
if (LOOPS) {
    const r3 = draws(seed * 69069 + 5), int3 = (a, b) => a + Math.floor(r3() * (b - a + 1)), some3 = l => l[Math.floor(r3() * l.length)];
    const W = patches.Weapon ??= {}, ids = ['nova:128', 'nova:130', 'nova:131', 'nova:140', 'nova:142', 'nova:164', 'nova:165'].sort(() => r3() - 0.5);
    // (Rings of one to three, the blaster in the first: whoever is here has one. The limits keep a ring of three with two each below some hundred shots.)
    ids.splice(ids.indexOf('nova:128'), 1); ids.unshift('nova:128');
    while (ids.length) {
        const ring = ids.splice(0, int3(1, 3));
        for (const [k, id] of ring.entries()) {
            const limit = int3(-1, ring.length > 2 ? 2 : 4), to = (id, count) => ({ id, count, theta: some3([0, 20, -30]), limit, fireAtNearest: r3() < 0.2, subIfExpire: r3() < 0.9 });
            W[id] = { ...W[id], shotDuration: int3(120, 400), submunitions: [to(ring[(k + 1) % ring.length], limit < 3 && r3() < 0.4 ? 2 : 1), ...(r3() < 0.25 && limit < 2 ? [to(id, 1)] : [])] };
        }
    }
    const earlier = k => `nova:128:npc:${k}`, stamp = () => `@${int3(1, 9)}.${some3(['00000001deadbeef0000000000abcdef', 'ffffffff00000000123456789abcdef0'])}`;
    for (const x of npcs) if (x.components?.PlayerEscort && r3() < 0.7) x.components.EscortIdentity = { id: earlier(int3(1, 12)) + (r3() < 0.6 ? stamp() : '') };
}
// What saves of another game bring (missing_ids.mjs): on some of the pilots and escorts.
const r5 = draws(seed * 40503 + 11), odds5 = p => r5() < p, GONE = ['gone:128', 'gone:129', 'gone:130'], gone = () => GONE[Math.floor(r5() * 3)], strange = f => odds5(0.12) ? gone() : f();
const armedElsewhere = [];
if (odds5(0.6)) {
    for (const p of players) {
        if (odds5(0.4)) p.pilot.SystemLegalRecords.splice(Math.floor(r5() * 3), 0, [gone(), Math.floor(r5() * 60) - 30]);
        if (odds5(0.4)) p.pilot.ActiveRanksComponent = [gone(), ...(odds5(0.6) ? ['nova:128'] : []), ...(odds5(0.3) ? ['gone:131'] : [])];
    }
    for (const x of npcs) {
        const mark = x.components?.PlayerEscort;
        if (!mark) continue;
        if (odds5(0.3)) mark.deal = { kind: 'upgrade', toShip: gone() };
        if (odds5(0.3)) mark.ammoStock = [['nova:130', 4], [gone(), 3]].slice(Math.floor(r5() * 2));
        const slot = (reach, more) => ({ count: 1 + Math.floor(r5() * 3), firing: false, fireGroup: odds5(0.7) ? 'primary' : 'secondary', reach, ...(odds5(0.3) ? { turreted: true } : {}), ...(odds5(0.2) ? { suicideReach: 60 } : {}), ...(odds5(0.2) ? { subReach: reach + 100 } : {}), ...more });
        if (odds5(0.4)) { armedElsewhere.push(x.uuid); x.components.WeaponsStateComponent = [[gone(), slot(150 + Math.floor(r5() * 500), odds5(0.2) ? { ammoOutfits: ['gone:128', 'nova:130'] } : {})], ...(odds5(0.7) ? [['nova:128', slot(100 + Math.floor(r5() * 400))]] : [])].sort(() => r5() - 0.5); }
    }
}
if (BUILT_IN) {
    const r6 = draws(seed * 92821 + 19), odds6 = p => r6() < p, int6 = (a, b) => a + Math.floor(r6() * (b - a + 1)), some6 = l => l[int6(0, l.length - 1)];
    // (Two more that fire the rounds of the launcher, as a turret does those of the rack beside it. An oütf that a wëap makes of itself is made of the data: a patch of the wëap it has to be told.)
    const SAME = ['nova:129', 'nova:161', 'nova:162'].filter((id, k) => !k || odds6(0.7)), gun = id => `${id}:builtInWeapon`, rounds = id => `${id}:builtInAmmo`;
    for (const id of SAME.slice(1)) { (patches.Weapon ??= {})[id] = { ...patches.Weapon[id], ammoType: ['weapon', 'nova:129'] }; patches.Outfit[rounds(id)] = { ammoFor: 'nova:129' }; }
    const OWN = { 'nova:129': 'nova:129', 'nova:161': 'nova:176', 'nova:162': 'nova:178' };
    for (const x of [...players, ...npcs]) {
        if (!x.outfits || !odds6(0.6)) continue;
        const put = (id, n) => { const o = x.outfits.find(o => o[0] === id); if (o) o[1] += n; else x.outfits.splice(int6(0, x.outfits.length), 0, [id, n]); };
        if (odds6(0.4)) x.outfits = x.outfits.filter(([id]) => id !== 'nova:130');
        for (const id of SAME) { if (odds6(0.6)) put(odds6(0.5) ? gun(id) : OWN[id], int6(1, 2)); if (odds6(0.5)) put(rounds(id), int6(1, 4)); }
        if (odds6(0.3)) put(gun(some6(['nova:128', 'nova:130', 'nova:132', 'nova:134'])), 1);
        if (odds6(0.3)) { put(gun('nova:133'), 1); put(odds6(0.5) ? rounds('nova:133') : 'nova:139', int6(1, 3)); }
        if (odds6(0.3)) put(rounds('nova:128'), 2);
    }
}
// (Who takes the last rounds of a kind from another, or the first, keeps the list that the wëap's state has of them, and may jump away with it: `oddRounds`, TS then tells derive_check who.)
const scene = { ...(armedElsewhere.length ? { oddCounts: armedElsewhere } : {}), ...(BUILT_IN ? { oddRounds: true } : {}), name: `many_pilots.${seed}`, ...(VALUES || ANYTHING ? { made_with: args.filter(a => a.startsWith('--') && !['--loops', '--session', '--built-in'].includes(a)) } : {}), system: SYSTEM, slice: 'missions', ticks: TICKS, inputSeed: seed, rngSeed: int(1, 1e6), patches, ships: [], players, npcs };

/** tick -> the records that bring everybody, of a room that begins empty. */
const COMING = new Map();
if (SESSION) {
    const r4 = draws(seed * 30011 + 3), { encodeArrivals } = await import('./player_scene.mjs'), { applyShipState } = await import('./scene_world.mjs');
    Object.assign(scene, { fresh: true, natural: true, players: [], npcs: [] });
    delete scene.rngSeed;
    const of = Map.groupBy(npcs, x => NAMES.find(n => x.uuid.startsWith(`${n}-`)) ?? NAMES[0]);
    const all = players.map((p, k) => ({ ...p, tick: r4() < 0.6 ? 0 : 1 + Math.floor(r4() * 40), steps: r4() < 0.5 ? 0 : 1 + Math.floor(r4() * 5), ...(of.has(p.uuid) ? { fleet: of.get(p.uuid) } : {}) }));
    for (const [a, input] of await encodeArrivals({ ...scene, arrivals: all }, async s => buildSceneWorld({ ...s, natural: false }), applyShipState, buildNpc)) {
        COMING.set(a.tick, [...COMING.get(a.tick) ?? [], { tick: a.tick, peerId: peer(a.uuid), inputs: [...a.with[0], input, ...a.with[1]] }]);
    }
}

// ---------------------------------------------------------------- what a pilot does
const NUMBERS = [0, -0, 1, -1, 0.5, 2, 255, 32767, 65535, 1e6], odd = v => VALUES && odds(0.35) ? pick(NUMBERS) : v;
const data = await sceneGameData(scene);
let world, serializer, ships, comps, now;
const c = (u, name) => comps(u)?.get(name);
const look = () => {
    const seen = new Map();
    comps = u => { if (!seen.has(u)) { const e = world.entities.get(u); seen.set(u, e && new Map([...e.components].map(([k, v]) => [k.name, v]))); } return seen.get(u); };
    ships = [...world.entities.keys()].filter(u => c(u, 'Ship'));
};
const shipOf = n => ships.find(u => c(u, 'ControlledBy')?.peerId === peer(n));
const flockOf = n => ships.filter(u => c(u, 'PlayerEscort')?.player === n || c(u, 'MultiplayerData')?.owner === peer(n) && u !== n);
/** Each kind of thing alike, whether there is one of it or two hundred. */
const thing = () => { if (odds(0.03)) return ''; const kinds = Map.groupBy(world.entities.keys(), u => ships.includes(u) ? 'a ship' : u.replace(/[0-9]+$/, '')), kind = pick([...kinds.keys()]); return pick(kinds.get(kind)); };
const any = f => ANYTHING && odds(0.4) ? thing() : f();
const anyone = () => any(() => odds(VALUES ? 0.15 : 0.04) ? pick(['nobody', '', 'singleton', ...NAMES]) : pick(ships.length ? ships : NAMES));
const known = [];
/** (An offer comes from a person's ship: never a pilot's, nor the system's own entity.) */
const offerer = () => any(() => pick(ships.filter(u => !comps(u).has('ControlledBy'))));
const target = n => any(() => odds(0.5) && flockOf(n).length ? pick(flockOf(n)) : odds(0.15) && known.length ? pick(known) : anyone());
const tap = (...actions) => ({ kind: 'control', events: [...actions.map(action => ({ action, state: 'start' })), ...(odds(0.8) ? actions.map(action => ({ action, state: false })) : [])] });
const hold = (action, state) => ({ kind: 'control', events: [{ action, state }] });
let made = 0;
const missionShip = (n, id) => ({ uuid: odds(VALUES ? 0.25 : 0.08) ? target(n) || 'nobody' : `${n}-x${made++}`, shipId: pick(['nova:128', 'nova:129', 'nova:130']), ...near(at[n], 200), ...still(), aiType: 3, govt: pick(['nova:128', 'nova:129', 'nova:130']), missionShip: { mission: id, owner: any(() => n) }, hold: 'missionGoal',
    ...(odds(0.4) ? { formation: { leader: any(() => n), slot: 7 }, firingGroup: any(() => n) } : { target: any(() => n) }), ...(odds(0.3) ? { shield: 0, armor: 1 } : {}), ...(odds(0.2) ? { jumpIn: int(1, 2000) } : {}) });
const effects = n => {
    const list = f => VALUES && odds(0.2) ? [] : (l => VALUES && odds(0.4) ? [...l, ...l] : l)(some(int(1, 2), f)), e = {}, may = (k, p, v) => { if (odds(p)) e[k] = v(); };
    may('creditsDelta', 0.5, () => odd(int(-2000, 2000))); may('dateDelta', 0.15, () => VALUES ? pick([0, 1, 400]) : 1); may('bitsSet', 0.3, () => list(() => pick([0, 1, 5, 9999]))); may('bitsCleared', 0.2, () => list(() => pick([0, 1, 5])));
    may('ranksGranted', 0.15, () => list(() => strange(() => pick(['nova:128', 'nova:129', 'nova:130'])))); may('ranksRevoked', 0.1, () => list(() => strange(() => pick(['nova:128', 'nova:129']))));
    may('suppressGovtsAdded', 0.15, () => list(() => pick(['nova:128', 'nova:129', 'nova:131']))); may('suppressGovtsRemoved', 0.1, () => list(() => pick(['nova:128', 'nova:129'])));
    may('outfitsDelta', 0.35, () => list(() => [pick(['nova:128', 'nova:130', 'nova:138', 'nova:139', 'nova:135', 'nova:153', 'nova:156']), VALUES ? pick([0, 1, -1, -99, 99, 32767]) : int(-2, 3)]));
    may('cargoDelta', 0.25, () => list(() => [pick(['cargo:1', 'cargo:2', 'junk:nova:128']), VALUES ? pick([0, 1, -1, -999, 999]) : int(-5, 5)]));
    may('recordsDelta', 0.2, () => list(() => [strange(() => pick(GALAXY)), VALUES ? pick([0, 1, -1, 40000, -40000]) : int(-9, 9)]));
    may('shipChange', 0.12, () => ({ shipId: pick(HULLS) })); may('moveToSystem', 0.06, () => ({ systemId: pick(GALAXY), keepCoordinates: odds(0.5) })); may('shipName', 0.15, () => VALUES ? pick(['', ' ', 'x'.repeat(400), 'Zoë 🚀', '<b>']) : `${n}'s new`);
    if (odds(0.15)) { const id = `nova:${300 + int(0, 5)}`; e.missionsStarted = list(() => [id, { id, shipObjective: { goal: 0, total: 1 } }]); if (odds(0.6)) e.startedMissionShips = some(int(VALUES ? 0 : 1, 2), () => missionShip(n, id)); }
    may('missionsEnded', 0.12, () => list(() => pick([...(c(shipOf(n), 'Missions')?.keys() ?? []), 'nova:999'])));
    return e;
};
/** (A client sends either a mission or `autoAborted`: ship_mission_accept.ts, `autoAborted = !active`.) */
const missionOrNone = (mission, aborted) => VALUES || ANYTHING ? { mission, ...(aborted ? { autoAborted: true } : {}) } : mission && !aborted ? { mission } : { mission: null, autoAborted: true };
const missionOf = n => pick([...(c(shipOf(n), 'Missions')?.keys() ?? []), ...(odds(0.1) ? ['nova:999'] : [])]) ?? 'nova:200';
/** Each deed: [weight, kind, inputs of the pilot `n`]. */
const unsent = [], away = new Map(), counts = {}; // who is out, and what comes back when
const DEEDS = [
    [6, 'capture', n => [{ kind: 'captureShip', capture: { name: `${n}'s prize`, ...(odds(0.55) ? { escort: true } : {}), ...(odds(0.35) ? effects(n) : {}) } }]],
    [5, 'jump', n => [...(odds(0.6) ? [{ kind: 'setJumpRoute', route: VALUES && odds(0.4) ? pick([[], [SYSTEM], [pick(NEXT), pick(NEXT)], Array(130).fill(pick(NEXT))]) : [pick(NEXT), ...(odds(0.3) ? [pick(GALAXY)] : [])] }] : []), tap('hyperjump')]],
    [4, 'land', () => [...(odds(0.5) ? [{ kind: 'setPlanetTarget', target: odds(0.9) ? `planet ${pick(SPOBS)[0]}` : anyone() }] : []), tap('land')]],
    [2, 'autopilot', () => [{ kind: 'autopilot', target: odds(0.1) ? null : `planet ${pick(SPOBS)[0]}` }]],
    [5, 'escortAction', n => [{ kind: 'escortAction', action: (kind => ({ kind, target: target(n), ...(kind === 'queueUpgrade' ? { toShip: pick(HULLS) } : {}) }))(pick(['releaseEscort', 'releaseEscort', 'queueSale', 'cancelSale', 'queueUpgrade', 'cancelUpgrade'])) }]],
    [4, 'order', () => [tap(pick(['attack', 'defend', 'formation', 'holdPosition', 'returnToBay', 'returnToBay']), ...(odds(0.3) ? [pick(['escortSelectFighters', 'escortSelectWarships', 'escortSelectMedium'])] : []))]],
    [4, 'launch', () => [tap('nextSecondary'), hold('fireSecondary', 'start')]], [2, 'stopFire', () => [hold('fireSecondary', false), hold('firePrimary', false)]],
    [3, 'hail', n => [{ kind: 'hail', action: (kind => ({ kind, target: kind.endsWith('Tribute') ? `planet ${pick(SPOBS)[0]}` : odds(0.3) ? `planet ${pick(SPOBS)[0]}` : target(n), ...(kind === 'message' ? { message: pick(['greetings', 'assistance', 'mercy']) } : {}), ...(['lowerPrice', 'bribe'].includes(kind) && odds(0.6) ? { channel: int(0, 3) } : {}) }))(pick(['requestAssistance', 'lowerPrice', 'bribe', 'demandTribute', 'releaseTribute', 'message'])) }]],
    [1.5, 'selfDestruct', () => [tap('selfDestruct')]],
    [5, 'board', n => [{ kind: 'setTarget', target: ships.includes(`${n}-prize`) && odds(0.6) ? `${n}-prize` : pick(ships.filter(u => c(u, 'DisabledComponent')).concat('nobody')) }, tap('board')]],
    [4, 'plunder', () => [tap(pick(['plunderCargo', 'plunderCredits', 'plunderFuel', 'plunderAmmo', 'plunderCapture', 'plunderCapture', 'plunderCapture', 'plunderDone', 'plunderOfferOnly']), ...(odds(0.2) ? ['plunderCredits'] : []))]],
    [3, 'accept', n => { const id = odds(0.15) ? missionOf(n) : `nova:${300 + int(0, 9)}`; return [{ kind: 'acceptMission', accepted: { missionId: id, ...missionOrNone(odds(0.9) ? { id, shipObjective: { goal: pick([-1, 0, 1, 2, 3, 5, 6]), total: odd(int(1, 2)) } } : null, odds(0.1)), ...(odds(0.3) ? { offeredBy: offerer() ?? 'nobody', ...(odds(0.7) ? { offeredByFate: pick(['replace', 'leave']) } : {}) } : {}), ...(odds(0.6) ? { ships: some(int(VALUES ? 0 : 1, 2), () => missionShip(n, id)) } : {}), ...effects(n) } }]; }],
    [3, 'missionEnds', n => { const missionId = missionOf(n); return [pick([() => ({ kind: 'abortMission', aborted: { missionId, ...effects(n) } }), () => ({ kind: 'missionSetString', record: { missionId, kind: pick(['shipDone', 'failure']), ...(odds(0.4) ? { notices: [{ missionId, missionName: 'x', type: 'shipDone', text: 'done' }] } : {}), ...effects(n) } }), () => ({ kind: 'refuseMission', refused: { missionId, missionsEnded: [missionId], ...effects(n) } })])()]; }],
    [1, 'strings', n => [pick([() => ({ kind: 'stellarSetString', record: { seq: odd(int(0, 2)), planetId: SPOBS[0][0], ...effects(n) } }), () => ({ kind: 'nebulaExplored', record: { nebulaId: 'nova:128', bitsSet: [int(0, 30)] } })])()]],
    [2, 'refund', n => [{ kind: 'refundFighter', refund: { carrier: odds(0.5) ? shipOf(n) ?? n : target(n), bayWeaponId: pick(['nova:133', 'nova:133', 'nova:141', 'nova:128']) } }]],
    [1.5, 'jettison', () => [{ kind: 'jettisonCargo' }]], [1.5, 'cloak', () => [tap('cloak')]],
    [4, 'target', n => [{ kind: 'setTarget', target: odds(0.1) ? null : target(n) }]], [2, 'targetKeys', () => [tap(pick(['nextTarget', 'nearestTarget', 'escortTarget', 'resetNav', 'selectStellar1', 'selectStellar2']))]],
    [6, 'fly', () => [hold(pick(['accelerate', 'turnLeft', 'turnRight', 'reverse', 'pointTo', 'firePrimary', 'firePrimary', 'afterburner']), pick(['start', 'start', false, 'repeat']))]],
    [1.5, 'stick', () => [{ kind: 'analogControl', heading: odds(0.3) ? null : VALUES ? pick([0, -0, 1, Math.PI, -Math.PI, 7]) : r() * 6 - 3, throttle: odds(0.3) ? null : VALUES ? pick([0, -0, 1, -1, 2]) : r() * 2 - 1 }, { kind: 'setTurretAim', accurate: odds(0.5) }]],
    // (A ship that is here comes again: over itself, under another name, twice in one record, with its fleet, or gone and back in one.)
    ...(VALUES ? [[2, 'again', n => {
        const packed = pack(n); if (!packed) return [{ kind: 'setTarget', target: null }];
        const [own, ...rest] = packed, other = { ...structuredClone(pick(packed)), uuid: pick([`${n}-again${made++}`, own.uuid, pick(NAMES), 'nobody', 'x'.repeat(200), 'Zoë 🚀']) };
        count('again');
        return pick([() => [own], () => [own, own], () => [other], () => [{ kind: 'removeEntity', uuid: own.uuid }, own, ...rest], () => [own, { kind: 'removeEntity', uuid: own.uuid }, own], () => [...rest, ...rest.slice().reverse()], () => [...rest.map(e => ({ kind: 'removeEntity', uuid: e.uuid })), ...rest], () => [other, own, { kind: 'removeEntity', uuid: other.uuid }]])();
    }]] : []),
    // (Keys in odd orders: nothing in it, let go before pressed, pressed twice, held on, all at once, those of the menus and the cheats.)
    ...(VALUES ? [[3, 'keys', () => { const K = ['accelerate', 'turnRight', 'turnLeft', 'reverse', 'pointTo', 'firePrimary', 'fireSecondary', 'resetSecondary', 'nextTarget', 'friendlyTarget', 'nearestTarget', 'nextSecondary', 'previousSecondary', 'afterburner', 'cloak', 'hail', 'board', 'plunderCargo', 'plunderCapture', 'plunderDone', 'debugGiveCredits', 'debugClearRecord', 'map', 'missions', 'attack', 'defend', 'formation', 'returnToBay', 'escortRestrictFire', 'escortSelectFreighters', 'hyperjump', 'resetNav', 'selectStellar3', 'selectStellar9', 'land', 'depart', 'recharge', 'up'];
        const one = pick(K), S = ['start', false, 'repeat', true]; return [{ kind: 'control', events: pick([() => [], () => [false, 'start', 'start', false, false].map(state => ({ action: one, state })), () => K.map(action => ({ action, state: pick(S) })), () => K.map(action => ({ action, state: false })), () => Array.from({ length: int(1, 6) }, () => ({ action: pick(K), state: pick(S) }))])() }]; }]] : []),
    // (Each record that names an entity, for whatever the room has.)
    ...(ANYTHING ? [[25, 'names', n => { const u = thing(), id = `nova:${300 + int(0, 9)}`; return pick([
        () => [{ kind: 'setTarget', target: u }, tap(pick(['board', 'attack', 'firePrimary', 'fireSecondary']))], () => [{ kind: 'hail', action: { kind: pick(['requestAssistance', 'lowerPrice', 'bribe', 'demandTribute', 'releaseTribute']), target: u } }],
        () => [{ kind: 'hail', action: { kind: 'message', target: u, message: 'greetings' } }], () => [{ kind: 'escortAction', action: { kind: pick(['releaseEscort', 'queueSale', 'cancelSale', 'cancelUpgrade']), target: u } }],
        () => [{ kind: 'escortAction', action: { kind: 'queueUpgrade', target: u, toShip: pick(HULLS) } }], () => [{ kind: 'refundFighter', refund: { carrier: u, bayWeaponId: 'nova:133' } }],
        ...some(3, () => () => [{ kind: 'acceptMission', accepted: { missionId: id, mission: { id, shipObjective: { goal: 0, total: 1 } }, offeredBy: u, ...(odds(0.4) ? { offeredByFate: pick(['replace', 'leave']), ships: [missionShip(n, id)] } : {}) } }]),
        () => [{ kind: 'removeEntity', uuid: u }], () => [{ kind: 'setPlanetTarget', target: u }, tap('land')], () => [{ kind: 'autopilot', target: u }],
    ])(); }]] : []),
    [1.2, 'removeOwn', n => [{ kind: 'removeEntity', uuid: odds(0.5) ? n : target(n) }]],
];
const WEIGHT = DEEDS.reduce((s, d) => s + d[0], 0);
const deed = kinds => { if (kinds) { const kind = pick(kinds); return DEEDS.find(d => d[1] === kind) ?? DEEDS[0]; } let x = r() * WEIGHT; return DEEDS.find(d => (x -= d[0]) < 0) ?? DEEDS[0]; };

// ---------------------------------------------------------------- those who leave and come back
const LEAVES = ['removeOwnFleet', 'removePeer', 'removePeer'];
/** The pilot's ship and what flies with it, as it is now, as inputs. */
function pack(n) {
    const own = shipOf(n); if (!own) return;
    const flock = flockOf(n).filter(u => odds(0.8)), time = world.resources.get(TimeResource).time, clock = pick([time, time, undefined, null, 0]);
    return [own, ...flock].map(uuid => {
        const e = structuredClone(serializer.encode(world.entities.get(uuid)));
        if (odds(0.6)) e.components = e.components.filter(([k]) => !['JumpSequence', 'JumpComponent', 'GateArrival', 'Boarding'].includes(k));
        if (clock !== undefined) e.components.push(['CarriedClock', clock === null ? {} : { leftAt: clock }]);
        return { kind: 'addEntity', uuid, entity: VALUES ? twist(e) : e };
    });
}
/** Some numbers and lists of a ship at their ends, each still what its codec takes. */
function twist(entity) {
    const spots = [];
    (function walk(shape, v, set, name) {
        if (typeof shape === 'string') { if (['number', 'boolean', 'string'].includes(shape) && v !== undefined && !/aiType|goal$|live\[\]|joining/.test(name)) spots.push([shape, v, set, name]); else if (shape === 'stat') for (const k of ['current']) spots.push(['stat', v[k], x => { v[k] = x; }, name]); return; }
        const [[k, s]] = Object.entries(shape);
        if (k === 'has' || k === 'may') { for (const [f, t] of Object.entries(s)) if (v?.[f] !== undefined) walk(t, v[f], x => { v[f] = x; }, `${name}.${f}`); }
        else if (k === 'all') s.forEach(t => walk(t, v, set, name)); else if (k === 'only') walk(s, v, set, name);
        else if (['list', 'set', 'map'].includes(k) && Array.isArray(v)) { spots.push(['list', v, set, name]); if (k !== 'map') v.forEach((x, i) => walk(s, x, y => { v[i] = y; }, `${name}[]`)); else v.forEach(row => { if (Array.isArray(row)) { walk(s[1], row[1], y => { row[1] = y; }, `${name}[]`); } }); }
        else if (k === 'any') { const t = s.find(t => typeof t === 'string' && typeof v === t); if (t) walk(t, v, set, name); }
    }({ has: Object.fromEntries(entity.components.map(([n]) => [n, SHAPES[n]]).filter(([n, s]) => s && !['AnimationComponent', 'MovementState', 'ShipData', 'Ship', 'ControlledBy', 'MultiplayerData', 'MovementPhysics', 'ShipPhysicsComponent', 'CollisionVulnurability', 'WeaponsStateComponent'].includes(n))) },
        Object.fromEntries(entity.components), () => { }, ''));
    for (let k = int(1, 5); k && spots.length; k--) {
        const [kind, v, set, name] = pick(spots);
        if (kind === 'number') set(pick(/GameDate.month/.test(name) ? [1, 2, 12, 13, 14, 99, 0, -3] : /count|Count|seq|slot|kills|Date|year|day/.test(name) ? [0, 1, 2, 99, 32767] : /Records/.test(name) ? [0, 1, -1, 32767, -32767] : NUMBERS));
        else if (kind === 'stat') set(pick([0, 0, 1, v / 2, v])); else if (kind === 'boolean') set(!v);
        else if (kind === 'string') { if (/target|boarder|aggressor|player|parent|leader|owner|source|root|\.group$/i.test(name) && !/fireGroup/.test(name)) set(pick(['nobody', '', ...NAMES, ...ships.slice(0, 5)])); }
        else set(pick([() => [], () => [...v].reverse(), () => v.length ? [...v, structuredClone(pick(v))] : v, () => v.slice(0, 1)])());
        if (kind !== 'string' || /target|boarder|aggressor|player|parent|leader|owner|source|root|\.group$/i.test(name)) twisted.push(name.replace(/^\./, ''));
    }
    return entity;
}
const twisted = [];

// ---------------------------------------------------------------- what comes to pass
const familyOf = u => u && (NAMES.find(n => u === n || u.startsWith(`${n}-`)) ?? c(u, 'PlayerEscort')?.player ?? (c(u, 'MultiplayerData')?.owner ? ofPeer(c(u, 'MultiplayerData').owner) : undefined));
class Watch {
    constructor() { this.was = new Map(); this.events = []; }
    look(t) {
        const is = new Map(), say = (what, uuid, who) => this.events.push({ t, what, uuid, who });
        for (const u of ships) is.set(u, { who: familyOf(u), jump: c(u, 'JumpSequence')?.stage, dead: !!comps(u).has('ShipExplodingComponent'), off: comps(u).has('DisabledComponent'), of: c(u, 'PlayerEscort')?.player, deal: c(u, 'PlayerEscort')?.deal?.kind, hull: c(u, 'Ship').id, back: c(u, 'EscortCommand')?.command, bay: comps(u).has('BayFighterComponent'),
            board: c(u, 'Boarding')?.capture, down: comps(u).has('EscortLanding') || comps(u).has('Autopilot'), pilot: comps(u).has('ControlledBy'), haggle: comps(u).has('StellarHaggle') || comps(u).has('FuelHaggle') || comps(u).has('MercyHaggle'), fuse: c(u, 'ShipControlState')?.get('selfDestruct') === 'start', mission: c(u, 'MissionShipComponent')?.mission, name: c(u, 'PlayerNames')?.ship, tgt: c(u, 'TargetComponent')?.target, source: c(u, 'Source'),
            m: [...c(u, 'Missions') ?? []].map(([id, m]) => [id, `${m.failed}${m.shipObjective?.complete}${m.shipObjective?.failed}${m.shipObjective?.satisfied}`].join()).join(';') });
        const sent = this.sent ?? new Set();
        for (const [u, a] of this.was) {
            const b = is.get(u);
            if (!b) { say(sent.has(u) ? 'removed' : a.jump ? 'jumpedOut' : a.dead ? 'died' : a.back === 'returnToBay' && a.bay ? 'docked' : a.bay ? 'fighterGone' : a.down ? 'landed' : a.pilot ? 'pilotGone' : 'gone', u, a.who); continue; }
            if (a.jump !== b.jump) say(b.jump ? `jump:${b.jump}` : 'jumpEnds', u, b.who);
            if (!a.dead && b.dead) say('dying', u, b.who); if (a.off !== b.off) say(b.off ? 'disabled' : 'repaired', u, b.who);
            if (a.of !== b.of) say(b.of ? a.of ? 'changedOwner' : 'taken' : 'letGo', u, b.of ?? a.of); if (a.deal !== b.deal && a.of === b.of) say('deal', u, b.who);
            if (a.pilot && a.name !== b.name) say('newShip', u, b.who); if (a.board !== b.board) say(b.board ? `boarding:${b.board}` : 'boardingEnds', u, b.who);
            if (!a.fuse && b.fuse) { say('fuse', u, b.who); if ([...is.values()].some(x => x.bay && x.of === b.who)) count('SELF-DESTRUCT with fighters out'); } if (a.m !== b.m) say('mission', u, b.who); if (!a.haggle && b.haggle) say('haggle', u, b.who); if (!a.mission !== !b.mission) say('missionShipFreed', u, b.who);
        }
        for (const [u, b] of is) if (!this.was.has(u) && this.was.size) say(b.bay ? 'launched' : 'came', u, b.who);
        for (const e of this.events) if (e.t === t && ['landed', 'gate'].includes(e.what)) { const g = this.was.get(e.uuid)?.tgt, now = is.get(g), then = this.was.get(g); if (then && (!now || now.dead && !then.dead)) count(`${e.what.toUpperCase()} as its target dies or goes`); }
        this.owners ??= new Map(); for (const [u, b] of is) { const a = this.was.get(u); if (a && b.of && a.of !== b.of) this.owners.set(u, (this.owners.get(u) ?? 0) + 1); }
        for (const [u, b] of is) if (!this.was.has(u) && b.source && this.owners.get(b.source)) count(`FIGHTER of a taken carrier, taken ${this.owners.get(b.source)} times`);
        this.was = is;
    }
}

// ---------------------------------------------------------------- the play
const seqs = new Map();
/** What the pilot's plot has it do now. */
function plotted(n, t) {
    const p = PLOT[n], own = shipOf(n), k = t - p.from;
    if (own && ['dock', 'bomb'].includes(p.what) && k < 0 && t % 10 === 5) return c(own, 'ActiveSecondaryWeapon')?.secondary === 'nova:133' ? [hold('fireSecondary', t % 20 === 5 && 'start')] : [tap('nextSecondary')];
    if (!own || !p.what || k < 0) return [];
    if (p.what === 'land') {
        const near = SPOBS.map(s => [Math.hypot(s[1] - c(own, 'MovementState').position.x, s[2] - c(own, 'MovementState').position.y), s[0]]).sort((a, b) => a[0] - b[0])[0][1];
        if (heard.some(e => e.what === 'landed' && e.uuid === own)) { p.from = t + int(30, 120); return ['LAND']; }
        return k === 0 ? [{ kind: 'setPlanetTarget', target: `planet ${near}` }, tap('land')] : k % 6 === 0 && k < 40 ? [tap('land')] : [];
    }
    if (p.what === 'dock') { const home = ships.filter(u => c(u, 'BayFighterComponent') && c(u, 'PlayerEscort')?.player === n && c(u, 'EscortCommand')?.command === 'returnToBay'); if (home.length && odds(0.12)) return [{ kind: 'escortAction', action: { kind: pick(['releaseEscort', 'queueSale', 'cancelSale']), target: pick(home.map(u => c(u, 'Source')).filter(u => u && u !== own)) ?? pick(home) } }]; }
    if (p.what === 'dock' && k % 60 === 45) return [{ kind: 'setTarget', target: ships.includes('foe0') ? 'foe0' : anyone() }, tap('attack')];
    if (p.what === 'dock') return k % 60 === 0 ? [tap('returnToBay')] : k % 60 === 40 ? [tap('formation')] : [];
    if (p.what === 'bomb') return k === 0 ? [...(odds(0.5) ? [tap('nextSecondary'), hold('fireSecondary', 'start')] : [])] : k === 25 ? [tap('selfDestruct')] : [];
    if (p.what === 'haggle' && k > 8 && ['StellarHaggle', 'FuelHaggle', 'MercyHaggle'].some(x => comps(own).has(x)) && odds(0.05)) return ['LAND', 'peer'];
    if (p.what === 'haggle' && odds(0.6)) return k % 5 === 0 && k < 90 ? [{ kind: 'hail', action: { kind: pick(['requestAssistance', 'lowerPrice', 'lowerPrice', 'lowerPrice', 'lowerPrice', 'bribe']), target: pick([...SPOBS.map(s => `planet ${s[0]}`), 'foe0', 'foe1', ...ships.filter(u => !familyOf(u))]), ...(odds(0.4) ? { channel: int(0, 3) } : {}) } }] : [];
    if (p.what === 'haggle') { const whom = pick([`planet ${pick(SPOBS)[0]}`, anyone(), `planet ${SPOBS[0][0]}`]); return k % 7 === 0 && k < 70 ? [{ kind: 'hail', action: { kind: pick(['requestAssistance', 'lowerPrice', 'lowerPrice', 'bribe']), target: k % 21 ? p.whom ?? whom : (p.whom = whom) } }] : []; }
    if (!ships.includes('common')) return [];
    const mine = c('common', 'PlayerEscort')?.player === n, off = comps('common').has('DisabledComponent'), b = c(own, 'Boarding');
    if (mine) return t % 40 === 10 ? [{ kind: 'setTarget', target: ships.includes('foe0') ? 'foe0' : anyone() }, tap('attack')] : odds(0.1) ? [hold('firePrimary', false)] : [];
    if (b?.target === 'common' && t <= p.answers) return t === p.answers ? [{ kind: 'captureShip', capture: { name: `${n}'s`, ...(odds(0.8) ? { escort: true } : {}) } }] : [];
    if (b?.target === 'common') return b.capture === 'succeeded' ? odds(0.4) ? [{ kind: 'captureShip', capture: { name: 'x', escort: true } }] : [] : k % 3 === 0 ? [tap('plunderCapture')] : [];
    if (k % 4) return [];
    return off ? [hold('firePrimary', false), { kind: 'setTarget', target: 'common' }, tap('board')] : [{ kind: 'setTarget', target: 'common' }, hold('pointTo', 'start'), hold('firePrimary', 'start')];
}
const heard = [];
async function play(before, choose) {
    ({ world } = await buildSceneWorld(structuredClone(scene), 'reduced', [], data)); serializer = world.resources.get(SerializerResource);
    const records = [], watch = new Watch(); let tick = 0; heard.length = 0;
    for (const [event, what] of [[LandEvent, 'landed'], [EscortLandedEvent, 'escortLanded'], [FighterDockedEvent, 'docked'], [GateTransitEvent, 'gate']]) world.events.get(event).subscribe(({ data, entities }) => {
        for (const e of entities ?? []) { const uuid = typeof e === 'string' ? e : e.uuid ?? e[0]; heard.push({ what, uuid, t: tick }); watch.events.push({ t: tick + 1, what, uuid, who: familyOf(uuid) }); }
    });
    look(); watch.look(0);
    for (let t = 0; t < TICKS; t++) {
        now = tick = t; look();
        const fresh = await choose(t), all = [...(before.get(t) ?? []), ...fresh];
        const good = [];
        for (const rec of all) {
            const inputs = [];
            for (const i of rec.inputs) { try { const w = inputThroughWire(structuredClone(i)); if (w._tag === 'Left') unsent.push(`${i.kind}: ${w.left.slice(0, 200)}`); else inputs.push(w.right); } catch (e) { unsent.push(`${i.kind}: ${String(e.message ?? e).slice(0, 200)}`); } }
            if (inputs.length) good.push({ ...rec, inputs });
        }
        // (A peer's records count up, and each has its own number.)
        for (const rec of good) if (rec.peerId !== 'server') { const s = seqs.get(rec.peerId) ?? int(0, 5); rec.seq = s; seqs.set(rec.peerId, s + 1 + (odds(0.1) ? int(1, 90) : 0)); }
        for (const x of good) for (const i of x.inputs) {
            const n = i.kind === 'removePeer' ? ofPeer(i.peerId) : i.kind === 'removeEntity' && shipOf(ofPeer(x.peerId)) === i.uuid ? ofPeer(x.peerId) : undefined, own = n && shipOf(n);
            if (own) {
                if (comps(own).has('Boarding')) count('LEFT with a boarding open'); if (['StellarHaggle', 'FuelHaggle', 'MercyHaggle'].some(k => comps(own).has(k))) count('LEFT with a haggle open');
                if (flockOf(n).some(u => !['none', undefined].includes(c(u, 'PlayerEscort')?.deal?.kind))) count('LEFT with an escort for sale or upgrade'); if (ships.some(u => c(u, 'BayFighterComponent') && c(u, 'PlayerEscort')?.player === n)) count('LEFT with fighters out');
            }
            if (i.kind === 'escortAction' && ['releaseEscort', 'queueSale'].includes(i.action.kind) && c(i.action.target, 'PlayerEscort')?.player === ofPeer(x.peerId)) {
                const what = i.action.kind === 'releaseEscort' ? 'RELEASED' : 'SOLD', u = i.action.target;
                if (ships.some(f => c(f, 'Source') === u && c(f, 'EscortCommand')?.command === 'returnToBay')) count(`${what} while its fighters fly home to it`);
                if (comps(u).has('EscortLanding')) count(`${what} while it lands`); if (c(u, 'EscortCommand')?.command === 'returnToBay') count(`${what} while called home`);
            }
        }
        watch.sent = new Set(good.flatMap(x => x.inputs).filter(i => i.kind === 'removeEntity').map(i => i.uuid));
        if (good.length) { await loadInputRecordsGameData(world, structuredClone(good)); applyPlayerRecords(world, new Map([[t, structuredClone(good)]]), t); records.push(...good); }
        world.step(); look(); watch.look(t + 1);
        for (const e of watch.events.slice(-3)) if (e.uuid && !known.includes(e.uuid)) known.push(e.uuid);
    }
    return { records, events: watch.events };
}
const count = k => { counts[k] = (counts[k] ?? 0) + 1; };
// What a client sends besides, in a room of what clients send alone (drawn apart, so that the deeds above are drawn as ever). Its first record is the relay's, the room's seed and rules (`rollback_relay.ts`, `opening`); then every
// key there is, with those of the menus and of the debug menu; `y` for a stellar, which lets go of the ship first (`touch_gestures.ts`); and what a record says that the deeds leave out: who made the offer that is refused, or
// accepted and ended at once, no name for a prize that flies as an escort (`boarding_plugin.ts`), a bit that a nebula clears.
const PLAIN = !VALUES && !ANYTHING, r2 = draws(seed * 40503 + 9), odds2 = p => r2() < p, pick2 = l => l[Math.floor(r2() * l.length)], offerer2 = () => pick2(ships.filter(u => !comps(u).has('ControlledBy'))) ?? 'nobody';
const press = (...actions) => ({ kind: 'control', events: actions.flatMap(action => [{ action, state: 'start' }, { action, state: false }]) });
function asClients(recs, t, opens) {
    if (!PLAIN) return recs;
    for (const x of recs) for (const i of x.inputs) {
        if (i.kind === 'refuseMission' && odds2(0.6)) i.refused.offeredBy = offerer2();
        if (i.kind === 'acceptMission' && i.accepted.autoAborted) i.accepted.offeredBy ??= offerer2();
        if (i.kind === 'captureShip' && i.capture.escort) i.capture.name = '';
        if (i.kind === 'nebulaExplored' && odds2(0.5)) i.record.bitsCleared = [Math.floor(r2() * 31)];
        if (i.kind === 'removeEntity' && i.uuid === 'singleton') i.uuid = 'nobody'; // (A client takes only ships out of the room, never a part of the system.)
    }
    const more = NAMES.filter(() => t > 3 && odds2(0.04)).map(n => ({ tick: t, peerId: peer(n), inputs: odds2(0.15) ? [{ kind: 'setTarget', target: null }, { kind: 'setPlanetTarget', target: `planet ${pick2(SPOBS)[0]}` }, press('hail')] : [press(pick2(KEYS), ...(odds2(0.2) ? [pick2(KEYS)] : []))] }));
    const either = other => pick2([other, 'novajs']), rules = () => ({ limits: either('original'), wormholes: either('original'), pointDefense: either('original'), massTrick: pick2(['original', 'prevent']) });
    return [...(opens && t === 0 ? [{ tick: t, peerId: 'server', inputs: [{ kind: 'roomSeed', seed: Math.floor(r2() * 2 ** 32) }, { kind: 'roomRules', rules: rules() }] }] : []), ...recs, ...more];
}
const encode = async recs => (await encodeMissionInputs(scene, { records: recs })).records;
function goes(n, t, how = pick(LEAVES)) {
    const packed = how === 'lands' ? pack(n)?.slice(0, 1) : pack(n); if (!packed || away.has(n)) return [];
    away.set(n, { at: t + pick([0, 1, 2, 3, 8, 30, 60]), packed, how });
    count(`leaves:${how}`);
    return how === 'removePeer' ? [{ tick: t, peerId: 'server', inputs: [{ kind: 'removePeer', peerId: peer(n) }] }] : [{ tick: t, peerId: peer(n), inputs: packed.map(p => ({ kind: 'removeEntity', uuid: p.uuid })) }];
}
function returns(t) {
    const out = [];
    for (const [n, a] of away) if (a.at <= t) {
        away.delete(n); count('comes back');
        const [own, ...rest] = a.packed, extra = odds(0.5) ? deed()[2](n) : [], split = odds(0.4);
        if (odds(0.15)) rest.unshift(own); else out.push({ tick: t, peerId: peer(n), inputs: [own, ...(split ? [] : rest), ...extra] });
        if (split || rest[0] === own) out.push({ tick: t, peerId: peer(n), inputs: rest });
    }
    return out.filter(x => x.inputs.length);
}
const BUSY = 0.045 + r() * 0.05;
const first = await play(new Map(), async t => {
    const out = [];
    out.push(...COMING.get(t) ?? []);
    if (t > 3) for (const n of NAMES) if (odds(BUSY) || t < 12 && odds(0.12)) { const d = deed(); if (shipOf(n) || odds(0.1)) { out.push({ tick: t, peerId: peer(n), inputs: d[2](n) }); if (odds(0.25)) out.at(-1).inputs.push(...deed()[2](n)); } }
    for (const n of NAMES) { const i = plotted(n, t); if (i[0] === 'LAND') out.push(...goes(n, t, i[1] ? 'removePeer' : 'lands')); else if (i.length) out.push({ tick: t, peerId: peer(n), inputs: i }); }
    if (t > 20 && odds(0.008)) out.push(...goes(pick(NAMES), t));
    out.push(...returns(t));
    if (odds(0.004)) out.push({ tick: t, peerId: 'server', inputs: [pick([{ kind: 'roomSpeed', speed: pick([1, 2]) }, { kind: 'roomSeed', seed: int(0, 2 ** 32 - 1) }])] });
    return encode(asClients(out, t, true));
});
// The second time: at the ticks of what was rare, what goes with it.
const RARE = { taken: 6, newShip: 6, changedOwner: 8, letGo: 5, jumpedOut: 7, docked: 7, fighterGone: 4, landed: 7, escortLanded: 7, gate: 8, died: 3, dying: 4, pilotGone: 7, mission: 4, missionShipFreed: 6, haggle: 4, fuse: 5, launched: 2, disabled: 3, repaired: 3, 'jump:spinup': 3, 'jump:accelerating': 4, 'boarding:succeeded': 5, 'boarding:none': 2, deal: 3 };
const WITH = { taken: ['jump', 'land', 'capture', 'missionEnds', 'escortAction', 'LEAVE'], newShip: ['jump', 'land', 'selfDestruct', 'order', 'LEAVE'], changedOwner: ['order', 'refund', 'capture', 'escortAction', 'LEAVE'], letGo: ['order', 'capture', 'refund', 'LEAVE'], jumpedOut: ['capture', 'escortAction', 'missionEnds', 'LEAVE'], docked: ['escortAction', 'capture', 'refund', 'selfDestruct', 'jump', 'LEAVE'], fighterGone: ['escortAction', 'refund', 'LEAVE'],
    escortLanded: ['escortAction', 'LEAVE', 'capture', 'order'], gate: ['capture', 'escortAction', 'missionEnds', 'jump', 'order', 'selfDestruct', 'LEAVE'],
    landed: ['escortAction', 'missionEnds', 'capture', 'LEAVE'], died: ['land', 'board', 'capture', 'missionEnds', 'target'], dying: ['land', 'capture', 'board', 'jump', 'escortAction'], pilotGone: ['capture', 'escortAction', 'board', 'LEAVE'], mission: ['missionEnds', 'capture', 'jump', 'LEAVE'], missionShipFreed: ['capture', 'missionEnds', 'jump'], haggle: ['LEAVE', 'jump', 'hail'], fuse: ['launch', 'order', 'capture', 'land', 'LEAVE'], launched: ['selfDestruct', 'capture', 'LEAVE', 'jump'], deal: ['LEAVE', 'order', 'jump'], 'boarding:succeeded': ['capture', 'capture', 'jump', 'LEAVE'], 'boarding:none': ['LEAVE', 'jump', 'selfDestruct'] };
const plan = new Map(), rare = first.events.filter(e => RARE[e.what] && e.t > 2);
for (let k = int(8, 22); k && rare.length; k--) {
    let x = r() * rare.reduce((s, e) => s + RARE[e.what], 0); const e = rare.find(e => (x -= RARE[e.what]) < 0) ?? rare[0], t = Math.max(0, Math.min(TICKS - 1, e.t - 1 + pick([0, 0, 0, -1, -1, 1, 2, -3])));
    plan.set(t, [...(plan.get(t) ?? []), { e, who: odds(0.7) && NAMES.includes(e.who) ? e.who : pick(NAMES), kinds: WITH[e.what] ?? ['capture', 'escortAction', 'jump', 'LEAVE'] }]);
}
const by = new Map(); for (const x of first.records) by.set(x.tick, [...(by.get(x.tick) ?? []), x]);
seqs.clear(); away.clear(); for (const k of Object.keys(counts)) delete counts[k]; unsent.length = 0;
const bursts = new Map(some(rare.length ? int(2, 5) : 0, () => { const e = pick(rare); return [Math.max(0, Math.min(TICKS - 1, e.t - 1 + pick([0, 0, -1, 1, 5]))), e.uuid]; }).filter(b => b[1]));
const second = await play(by, async t => {
    const out = [];
    for (const { e, who, kinds } of plan.get(t) ?? []) {
        const kind = pick(kinds); count(`${e.what}+${kind}`);
        if (kind === 'LEAVE') { out.push(...goes(who, t)); continue; }
        const inputs = deed([kind])[2](who);
        if (e.uuid && odds(0.6)) for (const i of inputs) { if (i.kind === 'escortAction') i.action.target = e.uuid; if (i.kind === 'setTarget') i.target = e.uuid; if (i.kind === 'refundFighter' && odds(0.5)) i.refund.carrier = e.uuid; }
        out.push({ tick: t, peerId: peer(who), inputs });
        if (odds(0.35)) out.push({ tick: t, peerId: peer(pick(NAMES)), inputs: deed(kinds.filter(k => k !== 'LEAVE'))[2](who) });
    }
    if (bursts.has(t)) { const about = bursts.get(t); count('burst'); for (const n of NAMES) if (odds(0.8)) { const inputs = deed(['capture', 'escortAction', 'escortAction', 'target', 'refund', 'board', 'jump', 'removeOwn', 'missionEnds'])[2](n); for (const i of inputs) { if (i.kind === 'escortAction') i.action.target = about; if (i.kind === 'setTarget') i.target = about; if (i.kind === 'removeEntity') i.uuid = about; if (i.kind === 'refundFighter') i.refund.carrier = about; } out.push({ tick: t, peerId: peer(n), inputs }); } }
    out.push(...returns(t));
    return encode(asClients(out, t));
});
if (process.env.EVENTS) for (const e of second.events) if (e.uuid === process.env.EVENTS) process.stderr.write(`${e.t} ${e.what} ${e.who}\n`);
scene.records = second.records;
fs.writeFileSync(OUT, plainText(scene));
// What met what: two rare things of one family, or of one ship, in one tick, or within twelve.
const GROUP = { taken: 'capture', changedOwner: 'capture', newShip: 'capture', letGo: 'release', deal: 'deal', jumpedOut: 'jumped', 'jump:stopping': 'jump begins', 'jump:aligning': 'jump begins', docked: 'docked', escortLanded: 'escort landed', gate: 'gate', fighterGone: 'fighter gone', landed: 'landed', pilotGone: 'pilot gone', removed: 'removed', dying: 'death', died: 'death', mission: 'mission', missionShipFreed: 'mission ship freed', haggle: 'haggle', fuse: 'self-destruct', launched: 'launch', came: 'came', boardingEnds: 'boarding ends' };
const pairs = {}, span = {}, ev = second.events.filter(e => GROUP[e.what]);
for (const [i, a] of ev.entries()) for (const b of ev.slice(i + 1)) {
    if (b.t - a.t > 12) break;
    if (a.who !== b.who && a.uuid !== b.uuid) continue;
    const k = [GROUP[a.what], GROUP[b.what]].sort().join(' & '); (a.t === b.t ? pairs : span)[k] = ((a.t === b.t ? pairs : span)[k] ?? 0) + 1;
}
const kinds = {}; for (const x of scene.records) for (const i of x.inputs) kinds[i.kind] = (kinds[i.kind] ?? 0) + 1;
// (Which kind of record named which kind of thing.)
const names = {};
if (ANYTHING) for (const x of scene.records) for (const i of x.inputs) for (const u of [i.target, i.action?.target, i.refund?.carrier, i.accepted?.offeredBy, i.kind === 'removeEntity' ? i.uuid : undefined]) {
    if (typeof u === 'string' && /^($|nova:\d+:|planet |singleton|asteroid |room |npc )/.test(u)) { const k = `${i.kind}${i.action ? ` ${i.action.kind}` : ''} > ${u.replace(/^nova:\d+:/, '').replace(/( nova)?:\d+$/, '')}`; names[k] = (names[k] ?? 0) + 1; }
}
const ownsMany = {}; for (const e of second.events) if (['taken', 'changedOwner'].includes(e.what)) ownsMany[e.uuid] = (ownsMany[e.uuid] ?? 0) + 1;
const happened = {}; for (const e of second.events) happened[e.what] = (happened[e.what] ?? 0) + 1;
say(JSON.stringify({ seed, system: SYSTEM, pilots: N, ticks: TICKS, records: scene.records.length, kinds, happened, pairs, span, counts, ...(ANYTHING ? { names } : {}), most: Math.max(0, ...Object.values(ownsMany)), twisted, unsent, hot: [...new Set(second.events.filter(e => RARE[e.what] >= 5).map(e => e.t))] }));
process.exit(0);
