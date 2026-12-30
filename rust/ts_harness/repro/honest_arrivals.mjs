#!/usr/bin/env node
// Whether the engine takes the pilots an honest client brings into a room (DESIGN_DERIVE.md section 6.4).
//   node rust/ts_harness/repro/honest_arrivals.mjs <nova_sim> <scratch dir>
//     (PART=k/n: every n-th case from the k-th on, so that parts can run side by side, each with its own scratch dir. ONLY=text: those whose name has it.)
//     exit 0: the engine takes each and plays it as TS does; 1: it does not; 2: the script itself failed
// Each pilot flies in a room of TS (all systems, synthetic set) and leaves it by a jump, a gate or a landing;
// the client's own code makes the addEntity record of the ship as it left (prepareCarriedEntitiesForFreshWorld,
// insertPlayerAndFleet); a second room gets it at tick 10. (EXPLORE=1: what each ship came with, and what its first step gave it.)
// Some have a fleet (hires, a prize with a wing, their own fighters), missions whose ships wait there, a ship bought or
// changed on the ground, or come out of a saved game, all by the client's own functions. `ground`: what is done to them there,
// `then`: they leave the room they came into again, and come into a third.
import '../own_checkout.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { insertPlayerAndFleet } from 'nova/dist/src/client/fleet_insertion.js';
import { prepareCarriedEntitiesForFreshWorld } from 'nova/dist/src/nova_plugin/pilot/transition_prep.js';
import { clearBombFuses, leaveCombat } from 'nova/dist/src/nova_plugin/ship/index.js';
import { prepareMissionShips } from 'nova/dist/src/client/fleet_ledger.js';
import { buildPurchasedShip, buildChangedShip } from 'nova/dist/src/spaceport/shipyard_rules.js';
import { decodeSave, encodeSave, extractSaveData, extractSavedEscorts, restorePlayerState, restoreSavedEscorts, savedLoadout } from 'nova/dist/src/nova_plugin/pilot/save_game.js';
import { settleEscortDeals } from 'nova/dist/src/spaceport/escort_deals.js';
import { departedByHyperspace, departedByMove } from 'nova/dist/src/client/lost_transfer.js';
import { placeOnFirstStellar } from 'nova/dist/src/client/transit.js';
import { restockCarriedEscorts } from 'nova/dist/src/spaceport/escort_restock.js';
import { repairForLiftOff } from 'nova/dist/src/spaceport/lift_off_repair.js';
import { buyAndKeep, escortToStorage, hullAfterSale, storedToEscort, swapWithEscort, swapWithStored } from 'nova/dist/src/spaceport/ship_storage.js';
import { withEscortDeal } from 'nova/dist/src/nova_plugin/player/index.js';
import { EscortJumpEvent, EscortLandedEvent } from 'nova/dist/src/nova_plugin/escorts/index.js';
import { makeShip } from 'nova/dist/src/nova_plugin/ship/index.js';
import { PEER_LOCAL_COMPONENTS } from 'nova/dist/src/nova_plugin/player/index.js';
import { applyAbortMission, MissionSystemMoveEvent } from 'nova/dist/src/nova_plugin/missions/index.js';
import { advanceEntityDate } from 'nova/dist/src/spaceport/mission_session.js';
import { MissionUniverse } from 'nova/dist/src/spaceport/mission_universe.js';
import { buildCaptureSetStrings, buildMissionAbort } from 'nova/dist/src/spaceport/ship_mission_accept.js';
import { FinishJumpEvent, GateArrivalComponent, GateTransitEvent, LandEvent } from 'nova/dist/src/nova_plugin/travel/index.js';
import { CreditsComponent, PendingAutoAbortShipsComponent } from 'nova/dist/src/nova_plugin/player/index.js';
import { SerializerResource } from 'nova_ecs/plugins/serializer_plugin';
import { TimeResource } from 'nova_ecs/plugins/time_plugin';
import { buildSceneWorld, copyOf, makeBundle, writeBundle } from '../scene_world.mjs';
import { applyPlayerRecords, recordsByTick, stageRecords } from '../player_scene.mjs';
import { recordInputs } from '../record_inputs.mjs';
import { digestOf } from '../digest.mjs';

const [NATIVE, DIR] = process.argv.slice(2);
if (DIR) fs.mkdirSync(DIR, { recursive: true });
if (!NATIVE || !DIR) { console.error('usage: honest_arrivals.mjs <nova_sim> <scratch dir>'); process.exit(2); }
const say = console.log;
console.log = console.warn = console.error = console.info = console.debug = () => { };
process.on('uncaughtException', e => { say(e.stack); process.exit(2); });
process.on('unhandledRejection', e => { say(e?.stack ?? e); process.exit(2); });
const ENTERS = 10, AFTER = 400, at = (x, y, rotation = 0) => ({ x, y, rotation, vx: 0, vy: 0 });
const PATCHES = { Ship: {
    // (What a class runs as a pilot takes one, or moves out of one into a prize: a scoop, a jammer that goes, bits, a mission with ships; another class.)
    'nova:129': { escortUpgradeShip: 'nova:130', escortUpgradeCost: 100, onRetire: 'b9290 D141 G172' },
    'nova:130': { physics: { multiJump: 2, jumpSpeedMult: 0.7 }, onCapture: 'b9288 G171 S132', onRetire: 'b9289', escortUpgradeShip: 'nova:131', escortUpgradeCost: 100 },
    'nova:131': { physics: { canJumpWithoutSlowing: true, jumpDistanceMod: 1000 }, escortUpgradeShip: 'nova:133', onCapture: 'E133' } },
    // (A launcher that a set string's H lets the pilot keep, and a plating that goes with the pilot into any hull.)
    Outfit: { 'nova:156': { marines: 4000 }, 'nova:129': { persistentOnShipChange: true }, 'nova:173': { persistent: true },
        // (A launcher that is its own round: the last shot takes the oütf away, and the wëap stays till something is refitted.)
        'nova:177': { weapons: { 'nova:161': 1 } } },
    Weapon: { 'nova:161': { reload: 30 } },
    // C: the outfits stay; E: the class's own come too; H: only what persists stays. M and N: to another system.
    Mission: { 'nova:134': { onFailure: 'E130 b5' }, 'nova:135': { onAbort: 'C130' }, 'nova:139': { canAbort: true, onAbort: 'C133' }, 'nova:141': { onAbort: 'E129' }, 'nova:142': { onAbort: 'H131' },
        'nova:143': { onAbort: 'H130 M129' }, 'nova:144': { onAbort: 'C131 N129' } } };
const route = (...r) => [[2, { kind: 'setJumpRoute', route: r }]];
const jump = [['hyperjump', 40, 1500]];
const raider = { uuid: 'raider', shipId: 'nova:129', aiType: 3, govt: 'nova:129', ...at(1900, 200), outfits: [['nova:128', 2]] };
const live = [['nova:128:npc:7', {}]];
const LANDS = (tick, spob = 'nova:128') => [[tick, { kind: 'autopilot', target: `planet ${spob}` }]];
/** name, the room left, the pilot, what it leaves by; what stands about; other pilots. */
const CASES = [
    ['jump', 'nova:128', { shipId: 'nova:129', ...at(1700, 0), keys: jump, inputs: route('nova:129') }],
    ['jump, the key still held for the next hop', 'nova:128', { shipId: 'nova:129', ...at(1700, 0), keys: jump, inputs: route('nova:129', 'nova:131') }],
    ['jump, into an enlarged zone', 'nova:128', { shipId: 'nova:131', ...at(2600, 0), keys: jump, inputs: route('nova:129') }],
    ['multi-jump', 'nova:128', { shipId: 'nova:130', ...at(1700, 0), keys: jump, inputs: route('nova:129', 'nova:131') }],
    ['jump out of a fight', 'nova:128', { shipId: 'nova:129', ...at(1700, 0), outfits: [['nova:128', 2]], keys: [['firePrimary', 5, 900], ['hyperjump', 300, 1500]],
        inputs: [...route('nova:129'), [3, { kind: 'setTarget', target: 'raider' }]], pilot: { Credits: { credits: 900 }, SystemLegalRecords: [['nova:128', -5]], CombatRating: { kills: 3 } } }, [raider]],
    ['jump on a mission whose ships fly here', 'nova:128', { shipId: 'nova:129', ...at(1700, 0), keys: jump, inputs: route('nova:129'),
        missions: [{ id: 'nova:128', shipObjective: { goal: 0, total: 1, live } }] }],
    ['wormhole', 'nova:130', { shipId: 'nova:129', ...at(-300, -150), keys: [['land', 5, 8], ['land', 30, 33], ['land', 60, 63], ['land', 90, 93]] }],
    ['wormhole out of a fight', 'nova:130', { shipId: 'nova:129', ...at(-300, -150), inputs: LANDS(200, 'nova:135') }, [{ ...raider, ...at(-100, -150) }]],
    ['landing and lift-off', 'nova:128', { shipId: 'nova:129', ...at(300, -300), inputs: LANDS(5) }],
    ['landing out of a fight, and lift-off', 'nova:128', { shipId: 'nova:129', ...at(600, -500), inputs: LANDS(300) }, [{ ...raider, ...at(800, -500) }]],
    ['jump, after a message to another pilot', 'nova:128', { shipId: 'nova:129', ...at(1700, 0), keys: jump,
        inputs: [...route('nova:129'), [5, { kind: 'hail', action: { kind: 'message', target: 'friend', message: 'greetings' } }]] }, [], [{ uuid: 'friend', peerId: 'c', shipId: 'nova:128', ...at(1500, 300) }]],
    ['jump, by a pilot some other system once sent reinforcements against', 'nova:128', { shipId: 'nova:129', ...at(1700, 0), keys: jump, inputs: route('nova:129'),
        pilot: { ReinforcementCalls: [['nova:131', 4]] } }],
];

const near = (uuid, shipId, slot, more = {}) => ({ uuid, shipId, aiType: 0, govt: null, ...at(0, 0), hiredBy: 'pilot', slot, owner: 'a', ...more });
/** A pilot at `p` with a hire, a prize that carries a wing, and a wing of their own, let out at once. */
const FLEET = (p, more = {}) => [{ shipId: 'nova:130', ...p, outfits: [['nova:128', 2], ['nova:138', 1], ['nova:139', 2]], ...more, keys: [...more.keys ?? [], ['nextSecondary', 3, 6], ['fireSecondary', 30, 140]], inputs: [[4, { kind: 'setTarget', target: 'raider' }], ...more.inputs ?? []] },
    [near('hire', 'nova:129', 0, { ...p, x: p.x - 60, cargo: [['cargo:1', 4]] }),
        near('prize', 'nova:130', 1, { ...p, x: p.x - 60, y: p.y + 80, outfits: [['nova:128', 1], ['nova:138', 1], ['nova:139', 1]], components: { PlayerEscort: { player: 'pilot', parent: 'pilot', provenance: 'captured', deal: { kind: 'none' } } } }),
        { ...raider, ...p, x: p.x + 500, y: p.y + 300 }], [], { escorts: true }];
const TWO = p => [near('hire', 'nova:129', 0, { ...p, x: p.x - 60 }), near('prize', 'nova:131', 1, { ...p, x: p.x - 60, y: p.y + 80 })];
const holds = [{ id: 'nova:128', shipObjective: { goal: 3, total: 2 } }, { id: 'nova:132', shipObjective: { goal: 3, total: 1 } }];
CASES.push(
    ['jump with a fleet', 'nova:128', ...FLEET(at(1700, 0), { keys: jump.map(([k, , to]) => [k, 160, to]), inputs: route('nova:129') })],
    ['wormhole with a fleet', 'nova:130', ...FLEET(at(-300, -150), { inputs: LANDS(200, 'nova:135') })],
    ['landing and lift-off with a fleet, and a new hire', 'nova:128', ...FLEET(at(300, -300), { inputs: LANDS(160) }).slice(0, 3), { hires: [{ shipId: 'nova:129', cargo: new Map([['cargo:2', 3]]) }] }],
    ['jump, to where a mission has ships', 'nova:128', { shipId: 'nova:129', ...at(1700, 0), keys: jump, inputs: route('nova:129'), missions: holds }, [], [], { missions: true }],
    ['landing and lift-off, with a mission that has ships', 'nova:128', { shipId: 'nova:129', ...at(300, -300), inputs: LANDS(5), missions: holds }, [], [], { missions: true }],
    ['landing, and off in a ship just bought', 'nova:128', { shipId: 'nova:129', ...at(300, -300), inputs: LANDS(5) }, TWO(at(300, -300)), [], { swap: (e, get) => bought(e, get) }],
    ['landing, and off in a ship a mission gave', 'nova:128', { shipId: 'nova:129', ...at(300, -300), inputs: LANDS(5) }, [], [], { swap: (e, get) => given(e, get) }],
    ['landing, saved, and out of the save with a fleet', 'nova:128', ...FLEET(at(300, -300), { inputs: LANDS(160) }).slice(0, 3), { saved: true }]);

// What a pilot does on the ground. (An escort's deal is struck in flight; it settles as its pilot leaves.)
// (`afresh`: as the client has it since #490, without what was derived of the old class or outfits, and with the new class's name.)
const upgrade = (n = 1, afresh = false) => async (pilot, escorts, { ships }) => {
    for (let k = 0; k < n; k++) {
        pilot.components.set(CreditsComponent, { credits: 9000 });
        for (const { entity } of escorts) {
            if (part(entity, 'BayFighterComponent')) continue;
            const marker = part(entity, 'PlayerEscort'), toShip = entity.components.get(part(entity, 'ShipData')).escortUpgradeShip;
            entity.components.set(marker, withEscortDeal(entity.components.get(marker), { kind: 'upgrade', toShip }));
        }
        if (!settleEscortDeals(escorts, 'pilot', 9000, id => ships.get(id)).upgraded.length) throw new Error('nobody was upgraded');
        if (afresh) for (const { entity } of escorts) {
            if (part(entity, 'BayFighterComponent')) continue;
            entity.name = entity.components.get(part(entity, 'ShipData')).name;
            for (const name of ['JammingComponent', 'AnimationComponent']) entity.components.delete(part(entity, name));
        }
    }
    return pilot;
};
/** (spaceport.ts, as the outfitter closes; mission_session.ts commitCronOutfits and commit, shipyard_rules.ts runShipTradeSetStrings the same.) */
const refit = (change, afresh = false) => async pilot => {
    const stock = part(pilot, 'OutfitsStateComponent'), had = new Map([...pilot.components.get(stock)].map(([id, { count }]) => [id, count]));
    for (const [id, n] of Object.entries(change)) had.set(id, (had.get(id) ?? 0) + n);
    pilot.components.set(stock, new Map([...had].filter(([, n]) => n > 0).map(([id, count]) => [id, { count }])));
    for (const name of ['WeaponsStateComponent', 'ShipPhysicsComponent', ...afresh ? ['JammingComponent'] : []]) if (part(pilot, name)) pilot.components.delete(part(pilot, name));
    return pilot;
};
const JAMS = { 'nova:141': 1 }, UNJAMS = { 'nova:141': -1 }, armed = [['nova:128', 2], ['nova:129', 1], ['nova:130', 8]];
const up = at(300, -300), DOWN = { shipId: 'nova:129', ...up, inputs: LANDS(5) }, WINGED = FLEET(up, { inputs: LANDS(160) }).slice(0, 3);
const lookups = ({ ships, outfits }) => ({ getShip: id => ships.get(id), getOutfit: id => outfits.get(id) });
CASES.push(
    ['landing, and off with escorts upgraded there', 'nova:128', ...WINGED, { ground: upgrade() }],
    ['landing, and off with escorts upgraded twice there', 'nova:128', DOWN, TWO(up).slice(0, 1), [], { ground: upgrade(2) }],
    ['landing, off with an escort upgraded, landing again, upgraded again', 'nova:128', DOWN, TWO(up).slice(0, 1), [], { ground: upgrade(), then: [{ inputs: LANDS(300), ground: upgrade() }] }],
    ['landing, off with an escort upgraded, and a jump', 'nova:128', DOWN, TWO(up).slice(0, 1), [], { ground: upgrade(), then: [{ keys: [['accelerate', 60, 700], ['hyperjump', 900, 2300]], inputs: route('nova:129') }] }],
    ['landing, a jammer bought', 'nova:128', { ...DOWN, outfits: armed }, [], [], { ground: refit(JAMS) }],
    ['landing, a jammer sold', 'nova:128', { ...DOWN, outfits: [...armed, ['nova:141', 1]] }, [], [], { ground: refit(UNJAMS) }],
    ['landing, a jammer bought, landing again, and it sold', 'nova:128', { ...DOWN, outfits: armed }, [], [], { ground: refit(JAMS), then: [{ inputs: LANDS(300), ground: refit(UNJAMS) }] }],
    ['landing, a jammer bought by a carrier whose fighters are out', 'nova:128', ...WINGED, { ground: refit(JAMS) }],
    ['landing, one hull kept there and another bought, the first sold at the next landing', 'nova:128', { ...DOWN, outfits: [...armed, ['nova:141', 1]] }, [], [], {
        ground: (...a) => keep(...a),
        then: [{ inputs: LANDS(300), // (A sale leaves a jammer aboard: one that stays with its pilot, and that was too heavy to come along.)
            ground: async e => hullAfterSale(e, { value: 100, kept: new Map([['nova:142', 1]]), hold: new Map(), cargoLost: 0 }, []) }] }],
    ['landing, and off with escorts upgraded there, as of #490', 'nova:128', ...WINGED, { ground: upgrade(1, true) }],
    ['landing, a jammer bought, as of #490', 'nova:128', { ...DOWN, outfits: armed }, [], [], { ground: refit(JAMS, true) }],
    ['landing with a prize that was a mission\'s and has its name', 'nova:128', { ...DOWN, outfits: [['nova:156', 1]], pilot: { Credits: { credits: 900 } }, missions: [{ id: 'nova:128', failed: true, failCause: 'lost', shipObjective: { goal: 1, total: 1 } }],
        keys: [['board', 20, 23], ...[40, 60, 80, 100, 120].map(t => ['plunderCapture', t, t + 3])],
        inputs: [[3, { kind: 'setTarget', target: 'ember' }], [200, { kind: 'captureShip', capture: { name: 'Heron', escort: true } }], ...LANDS(300)] },
        [{ uuid: 'ember', shipId: 'nova:129', aiType: 3, govt: 'nova:130', ...up, x: 304, y: -303, shield: 0, armor: 1, missionShip: { mission: 'nova:128', owner: 'pilot', name: 'Ember' }, hold: 'missionGoal' }], [],
        { then: [{ inputs: LANDS(300), ground: upgrade() }] }]);
const keep = async (e, _, t) => buyAndKeep(e, t.ships.get('nova:130'), { credits: 500, outfits: new Map(), currentShip: t.ships.get('nova:129'), getOutfit: id => t.outfits.get(id) }, 'nova:128', lookups(t));
const FULL = { 'nova:135': 2, 'nova:136': 1, 'nova:137': 2, 'nova:173': 1, 'nova:170': 1, 'nova:171': 1, 'nova:140': 1, 'nova:142': 1, 'nova:138': 1, 'nova:139': 1, 'nova:175': 1 };
const chosen = [['nextSecondary', 3, 6], ['fireSecondary', 10, 60], ['firePrimary', 10, 60]];
CASES.push(
    ['landing, everything there is bought', 'nova:128', { ...DOWN, inputs: LANDS(90), keys: chosen, outfits: armed, cargo: [['cargo:1', 3]] }, [raider], [], { ground: refit(FULL) }],
    ['landing, all of it sold, and the launcher that was chosen', 'nova:128', { ...DOWN, inputs: LANDS(90), keys: chosen, outfits: [...armed, ...Object.entries(FULL)], cargo: [['cargo:1', 3]] }, [raider], [],
        { ground: refit({ ...Object.fromEntries(Object.entries(FULL).map(([id, n]) => [id, -n])), 'nova:129': -1, 'nova:128': -2 }) }],
    ['landing, one hull kept there and another bought, then the two swapped, then the other sent along', 'nova:128', { ...DOWN, outfits: [...armed, ['nova:141', 1]] }, [], [], { ground: keep, then: [
        { inputs: LANDS(300), ground: async (e, _, t) => swapWithStored(e, 0, 'nova:128', lookups(t)) },
        { inputs: LANDS(300), ground: async (e, escorts, t) => { escorts.push({ player: 'pilot', uuid: 'stored', entity: storedToEscort(e, 0, 'pilot', lookups(t)) }); return e; } }] }],
    ['landing, the prize swapped with the pilot, then put away and another upgraded', 'nova:128', DOWN, [near('hire', 'nova:129', 0, { ...up, x: 240 }),
        near('prize', 'nova:131', 1, { ...up, x: 240, y: -220, outfits: [['nova:128', 1], ['nova:141', 1]], components: { PlayerEscort: { player: 'pilot', parent: 'pilot', provenance: 'captured', deal: { kind: 'none' } } } })], [], {
        ground: async (e, escorts, t) => { const k = escorts.find(x => x.uuid === 'prize'), two = swapWithEscort(e, k.entity, 'nova:128', 'pilot', lookups(t)); k.entity = two.escort; return two.hull; },
        then: [{ inputs: LANDS(300), ground: async (e, escorts, t) => { const k = escorts.findIndex(x => x.entity.components.get(part(x.entity, 'PlayerEscort')).provenance === 'captured'); escortToStorage(e, escorts[k].entity, 'nova:128', lookups(t)); escorts.splice(k, 1); return upgrade()(e, escorts, t); } }] }],
    // (client/lost_transfer.ts: the room took the ship out, and its event never came. The client goes by its own last copy.)
    ['jump that the client did not hear of', 'nova:128', { shipId: 'nova:129', ...at(1700, 0), outfits: armed, keys: jump, inputs: route('nova:129') }, [], [], { lost: departedByHyperspace }],
    ['sent to another system by a record that the client did not hear of', 'nova:128', { ...DOWN, shipId: 'nova:129', outfits: armed }, [raider], [], { lost: async (e, gameData) => {
        departedByMove(e, 'pilot', { to: 'nova:129' }, {}); await placeOnFirstStellar(e, 'nova:129', gameData); } }],
    // (client/transit.ts leaveGateMap)
    ['a hypergate, by its map', 'nova:128', { ...DOWN, outfits: armed }, [], [], { ground: async (e, escorts, t) => { e.components.set(GateArrivalComponent, { destinationSpob: 'nova:130', emergenceAngle: null, randomDraw: 0.3 }); return e; }, to: 'nova:129' }]);

// A new hull that a mission gives in flight (its client's own record, sent some ticks after the picture it was made from), between two
// systems, on the ground, and as the pilot lifts off; and a prize that becomes the pilot's ship.
const string = (tick, id) => [tick, async (mirror, gameData, systemId) => {
    const made = await buildMissionAbort(mirror, id, gameData, MissionUniverse.shared(gameData), { systemId });
    if (!made?.record.shipChange) throw new Error(`the string of ${id} changes no ship`);
    return { kind: 'abortMission', aborted: made.record };
}];
const FIT = [['nova:128', 2], ['nova:129', 1], ['nova:130', 8], ['nova:141', 1], ['nova:138', 1], ['nova:139', 2], ['nova:173', 1]], busy = [['nextSecondary', 3, 6], ['fireSecondary', 10, 90], ['firePrimary', 10, 90]];
const held = (id, more = {}) => ({ ...DOWN, inputs: LANDS(150), outfits: FIT, cargo: [['cargo:1', 12]], missions: [{ id }], keys: busy, ...more });
const leaves = (id, more = {}) => held(id, { ...at(1700, 0), keys: [...busy, ['hyperjump', 160, 1500]], inputs: route('nova:129'), ...more });
const late = { id: 'nova:134', deadlineDay: -400000 }, days = n => async (e, escorts, t) => {
    await advanceEntityDate(e, n, MissionUniverse.shared(t.gameData), t.gameData, { operators: {} });
    if (e.components.get(part(e, 'Ship')).id !== 'nova:130') throw new Error('the days changed no ship');
    return e;
};
// (A mission that was over as it was accepted on the ground: its string runs as its ships are made, client/fleet_ledger.ts prepareMissionShips.)
const queued = async e => { e.components.set(PendingAutoAbortShipsComponent, [{ missionId: 'nova:142', travelPlanet: null, returnPlanet: null, onAbortPending: true, shipObjective: {
    goal: -1, systemId: null, shipStart: 0, behavior: -1, dudeId: 'nova:128', total: 1, satisfied: 0, complete: false, failed: false, shipDonePending: false, live: new Map() } }]); return e; };
const prize = { uuid: 'ember', shipId: 'nova:130', aiType: 3, govt: 'nova:130', ...up, x: 304, y: -303, shield: 0, armor: 1 };
// (A try that fails is the only one at that hulk. The first of this system fails.)
const dud = p => ({ ...prize, ...p, uuid: 'dud' }), BOARDS = [20, 50].flatMap(t => [['board', t, t + 3], ['plunderCapture', t + 15, t + 18]]);
const TAKES = { ...DOWN, outfits: [['nova:156', 1], ...FIT], pilot: { Credits: { credits: 900 } }, keys: BOARDS,
    inputs: [[3, { kind: 'setTarget', target: 'dud' }], [45, { kind: 'setTarget', target: 'ember' }], [200, { kind: 'captureShip', capture: { name: 'Heron' } }], ...LANDS(300)] };
CASES.push(
    ...[['C', 'nova:135'], ['E', 'nova:141'], ['H', 'nova:142']].flatMap(([k, id]) => [
        [`another hull in flight (${k}), and a landing`, 'nova:128', held(id), [raider], [], { flight: [string(100, id)] }],
        [`another hull in flight (${k}), and a jump`, 'nova:128', leaves(id, k === 'H' ? at(2700, 0) : {}), [], [], { flight: [string(100, id)] }],
        [`another hull in flight (${k}), a landing, and a save`, 'nova:128', held(id), [], [], { flight: [string(100, id)], saved: true }]]),
    ['another hull in flight, while a jump runs up', 'nova:128', leaves('nova:141', { keys: [['hyperjump', 10, 1500]] }), [], [], { flight: [string(20, 'nova:141')] }],
    ['a much smaller hull in flight with a full hold, a fleet beside it', 'nova:128', held('nova:139', { cargo: [['cargo:1', 40], ['mission:nova:139', 9]] }), TWO(up), [], { flight: [string(100, 'nova:139')] }],
    ['another hull in flight, then a jammer bought', 'nova:128', held('nova:142'), [], [], { flight: [string(100, 'nova:142')], ground: refit(JAMS) }],
    ['another hull in flight, then a jammer sold', 'nova:128', held('nova:135'), [], [], { flight: [string(100, 'nova:135')], ground: refit(UNJAMS) }],
    ['another hull in flight, then a jammer sold, as of #490', 'nova:128', held('nova:135'), [], [], { flight: [string(100, 'nova:135')], ground: refit(UNJAMS, true) }],
    ['another hull and another system at once', 'nova:128', held('nova:143'), TWO(up), [], { flight: [string(100, 'nova:143')] }],
    ['another hull and another system at once, at the same place', 'nova:128', held('nova:144'), TWO(up), [], { flight: [string(100, 'nova:144')] }],
    ['another hull and another system at once, that the client did not hear of', 'nova:128', held('nova:143'), [], [], { flight: [string(100, 'nova:143')], lost: async (e, gameData, record) => {
        const to = departedByMove(e, 'pilot', { move: record.aborted.moveToSystem, replay: (w, peer) => applyAbortMission(w, peer, record.aborted) }, { gameData }); await placeOnFirstStellar(to, 'nova:129', gameData); return to; } }],
    ['another hull as the days of a jump pass, with a fleet', 'nova:128', leaves('nova:134', { missions: [late], keys: jump }), TWO(at(1700, 0)), [], { days: days(3) }],
    ['another hull as the day of a landing passes', 'nova:128', held('nova:134', { missions: [late] }), [], [], { ground: days(1) }],
    ['another hull as the day of a landing passes, then a jammer sold', 'nova:128', held('nova:134', { missions: [late] }), [], [], { ground: async (...a) => refit(UNJAMS)(await days(1)(...a)) }],
    ['another hull at the lift-off itself', 'nova:128', held('nova:135', { missions: [] }), [], [], { ground: queued, missions: true, ends: 'nova:131' }],
    ...['keep', 'keepAndGrantDefaults', 'dropAndGrantDefaults'].map(how => [`landing, and off in a ship a mission gave (${how})`, 'nova:128', held('nova:135'), [], [],
        { swap: (old, { ship, outfits }) => buildChangedShip(old, ship('nova:130'), new Map([...old.components.get(part(old, 'OutfitsStateComponent'))].map(([id, { count }]) => [id, count])), id => outfits.get(id), how) }]),
    ['in a prize, the old ship for an escort, and a landing', 'nova:128', TAKES, [prize, dud(prize)], [], { ends: 'nova:130', then: [
        { inputs: LANDS(300), ground: async (e, escorts, t) => { const two = swapWithEscort(e, escorts[0].entity, 'nova:128', 'pilot', lookups(t)); escorts[0].entity = two.escort; return two.hull; } }] }],
    ['in a prize, the old ship for an escort, both refitted', 'nova:128', TAKES, [prize, dud(prize)], [], { ends: 'nova:130', ground: async (e, escorts, t) => upgrade()(await refit(JAMS)(e), escorts, t) }],
    ['in a prize, the old ship for an escort, both refitted, as of #490', 'nova:128', TAKES, [prize, dud(prize)], [], { ends: 'nova:130', ground: async (e, escorts, t) => upgrade(1, true)(await refit(JAMS, true)(e), escorts, t) }],
    ['in a prize, and a jump', 'nova:128', { ...TAKES, ...at(1700, 0), keys: [...TAKES.keys, ['hyperjump', 260, 1500]], inputs: [...TAKES.inputs.slice(0, 3), ...route('nova:129')] }, [{ ...prize, ...at(1704, -3) }, dud(at(1704, -3))], [], { ends: 'nova:130' }],
    ['in a prize, a landing, and a save', 'nova:128', TAKES, [prize, dud(prize)], [], { ends: 'nova:130', saved: true }]);

// The same by the client's own record (display/boarding_plugin.ts useCapturedShip), which comes some ticks after the picture it was made from, with what the two
// classes run; by pilots who have something to leave behind or to take along: a hold, missions with their ships, a wing, fighters in space. (The room is played with one seed after another until the prize is won.)
class NoPrize extends Error { }
const over = (tick, to) => [tick, async (mirror, gameData, systemId) => {
    const ship = id => gameData.data.Ship.get(id), from = mirror.components.get(part(mirror, 'Ship')).id;
    if (mirror.components.get(part(mirror, 'Boarding'))?.capture !== 'succeeded') throw new NoPrize('no prize');
    return { kind: 'captureShip', capture: { name: 'Heron', ...await buildCaptureSetStrings(mirror, await ship(from), await ship(to), gameData, MissionUniverse.shared(gameData), { systemId }) } };
}];
const BOARD = (t = 100) => [['board', t, t + 3], ['plunderCapture', t + 15, t + 18]], takes = (t = 100, target = 'ember') => [t - 5, { kind: 'setTarget', target }];
const laden = (more = {}) => ({ ...DOWN, outfits: [['nova:156', 1], ...FIT], pilot: { Credits: { credits: 900 } }, cargo: [['cargo:1', 12], ['mission:nova:128', 4]], missions: [holds[0]],
    keys: [['nextSecondary', 3, 6], ['nextSecondary', 8, 9], ['fireSecondary', 10, 90], ...BOARD()], inputs: [takes(), ...LANDS(300)], ...more });
const jumps = { ...at(1700, 0), keys: [...laden().keys, ['formation', 200, 200], ['hyperjump', 400, 2300]], inputs: [takes(), ...route('nova:129')] }, there = { ...prize, ...at(1704, -3) };
const FIVE = p => [0, 1, 2, 3, 4].map(k => near(`hire${k}`, ['nova:129', 'nova:128', 'nova:133', 'nova:131', 'nova:128'][k], k, { ...p, x: p.x - 50 - 40 * k, y: p.y + 60 }));
CASES.push(
    ['over into a prize with all they have, and a landing', 'nova:128', laden(), [prize, ...TWO(up)], [], { flight: [over(150, 'nova:130')], ends: 'nova:130', missions: true }],
    ['over into a prize with all they have, a landing, and both refitted', 'nova:128', laden(), [prize, ...TWO(up)], [], { flight: [over(150, 'nova:130')], ends: 'nova:130', missions: true,
        ground: async (e, escorts, t) => upgrade(1, true)(await refit(FULL, true)(e), escorts, t) }],
    ['over into a prize with all they have, and a jump', 'nova:128', laden(jumps), [there, ...TWO(at(1700, 0))], [], { flight: [over(150, 'nova:130')], ends: 'nova:130', missions: true }],
    ['over into a prize with all they have, a landing, and a save', 'nova:128', laden(), [prize, ...TWO(up)], [], { flight: [over(150, 'nova:130')], ends: 'nova:130', missions: true, saved: true }],
    ['over into a prize with five escorts, and a landing', 'nova:128', laden({ keys: BOARD() }), [prize, ...FIVE(up)], [], { flight: [over(150, 'nova:130')], ends: 'nova:130' }],
    ['over into a prize as its fighters are out, wounded, and a landing', 'nova:128', { ...laden({ shield: 3, armor: 40, fuel: 120 }) }, [prize], [], { flight: [over(150, 'nova:130')], ends: 'nova:130' }],
    ['over into a prize whose capture gives another ship', 'nova:128', laden(), [{ ...prize, shipId: 'nova:131' }, ...TWO(up).slice(0, 1)], [], { flight: [over(150, 'nova:131')], ends: 'nova:133' }],
    ['over into a prize that was a mission\'s and had its name', 'nova:128', laden({ missions: [{ id: 'nova:128', failed: true, failCause: 'lost', shipObjective: { goal: 1, total: 1 } }] }),
        [{ ...prize, missionShip: { mission: 'nova:128', owner: 'pilot', name: 'Ember' }, hold: 'missionGoal' }], [], { flight: [over(150, 'nova:130')], ends: 'nova:130' }],
    ['over into one prize and then into another, and a landing', 'nova:128', laden({ keys: [...BOARD(), ...BOARD(300)], inputs: [takes(), takes(300, 'cinder'), ...LANDS(500)] }),
        [{ ...prize, outfits: [['nova:156', 1], ['nova:128', 1]] }, { ...prize, uuid: 'cinder', shipId: 'nova:129', x: 306, y: -297 }], [], { flight: [over(150, 'nova:130'), over(350, 'nova:129')], ends: 'nova:129' }],
    ['over into a prize, a landing, over into another there, and a jump', 'nova:128', laden(), [{ ...prize, outfits: [['nova:156', 1], ['nova:128', 1]] }], [], { flight: [over(150, 'nova:130')], ends: 'nova:130', then: [
        { npcs: at => [{ ...prize, uuid: 'cinder', shipId: 'nova:129', ...at }], keys: [...BOARD(10), ['accelerate', 160, 800], ['hyperjump', 900, 2300]], inputs: [takes(10, 'cinder'), ...route('nova:129')], flight: [over(150, 'nova:129')] }] }]);

// Launchers that are their own rounds: all of them shot off, or some, by the pilot, a hire and a prize with a wing; then away, home, or refitted.
const SELF = [['nova:177', 3], ['nova:128', 2]], shoots = [['nextSecondary', 3, 6], ['fireSecondary', 10, 500], ['firePrimary', 10, 60]];
const fought = p => [near('hire', 'nova:129', 0, { ...p, x: p.x - 60, outfits: SELF }), near('prize', 'nova:130', 1, { ...p, x: p.x - 60, y: p.y + 80, outfits: [['nova:128', 1], ['nova:177', 1], ['nova:138', 1], ['nova:139', 1]],
    components: { PlayerEscort: { player: 'pilot', parent: 'pilot', provenance: 'captured', deal: { kind: 'none' } } } }), { ...raider, ...p, x: p.x + 500, y: p.y + 300, shield: 0, armor: 30 }];
const attacks = [['nearestTarget', 3, 6], ['attack', 10, 10], ...shoots], onward = { keys: [['accelerate', 60, 700], ['hyperjump', 900, 2300]], inputs: route('nova:129') };
CASES.push(
    ['every launcher shot off, then a jump', 'nova:128', { shipId: 'nova:129', ...at(1700, 0), outfits: SELF, keys: [...shoots, ['hyperjump', 600, 2300]], inputs: route('nova:129') }],
    ['some launchers shot off, then a jump', 'nova:128', { shipId: 'nova:129', ...at(1700, 0), outfits: [['nova:177', 9], ['nova:128', 2]], keys: [['nextSecondary', 3, 6], ['fireSecondary', 10, 80], ['hyperjump', 200, 2300]], inputs: route('nova:129') }],
    ['every launcher shot off, landing and lift-off', 'nova:128', { ...DOWN, outfits: SELF, keys: shoots, inputs: LANDS(600) }],
    ['every launcher shot off, landing, and a save', 'nova:128', { ...DOWN, outfits: SELF, keys: shoots, inputs: LANDS(600) }, [], [], { saved: true }],
    ['every launcher shot off, landing, one more bought and a jammer, then a jump', 'nova:128', { ...DOWN, outfits: SELF, keys: shoots, inputs: LANDS(600) }, [], [], { ground: refit({ ...JAMS, 'nova:177': 1 }), then: [onward] }],
    ['every launcher shot off, then another hull in flight, and a landing', 'nova:128', held('nova:135', { outfits: SELF, keys: shoots, inputs: LANDS(700) }), [], [], { flight: [string(600, 'nova:135')] }],
    ['a fleet whose launchers are shot off, then a jump', 'nova:128', { shipId: 'nova:129', ...at(1700, 0), outfits: SELF, keys: [...attacks, ['formation', 700, 700], ['hyperjump', 800, 2300]], inputs: route('nova:129') }, fought(at(1700, 0)), [], { escorts: true }],
    ['a fleet whose launchers are shot off, landing, upgraded, a jump', 'nova:128', { ...DOWN, outfits: SELF, keys: [...attacks, ['formation', 500, 500]], inputs: LANDS(600) }, fought(up), [], { ground: upgrade(), then: [onward] }]);

const names = e => [...e.components].map(([c]) => c.name);
const part = (e, name) => { for (const [c] of e.components) if (c.name === name) return c; };
const bought = (old, { ship, outfits }) => buildPurchasedShip(old, ship('nova:131'), { credits: 500, outfits: new Map(), currentShip: ship('nova:129'), getOutfit: id => outfits.get(id) });
const given = (old, { ship, outfits }) => buildChangedShip(old, ship('nova:130'), new Map([['nova:128', 2]]), id => outfits.get(id), 'H');
const base = { slice: 'missions', inputSeed: 5, ships: [], patches: PATCHES };

/** The pilot's ship as it leaves, and where to. */
async function leave(...how) {
    for (let seed = 1; ; seed++) {
        try { return await leaveOnce(seed, ...how); } catch (e) { if (!(e instanceof NoPrize) || seed > 30) throw e; }
    }
}
async function leaveOnce(seed, from, pilot, npcs = [], others = [], more = {}, came) {
    const scene = { ...base, ...more.flight ? { rngSeed: seed } : {}, name: 'leaves', system: from, ticks: 2400, npcs, players: [...came ? [] : [{ uuid: 'pilot', peerId: 'a', ...pilot }], ...others],
        ...came ? { arrivals: came.map(([uuid, entity], k) => ({ uuid, peerId: 'a', tick: 0, entity, ...k ? {} : pilot })) } : {} };
    const { world, gameData } = await buildSceneWorld(structuredClone(scene), 'full');
    const inputs = await recordInputs(structuredClone(scene)), by = recordsByTick(inputs);
    await stageRecords(world, inputs);
    let left, last;
    let ship = world.entities.get('pilot');
    for (const [event, how] of [[FinishJumpEvent, 'jump'], [GateTransitEvent, 'gate'], [LandEvent, 'land'], [MissionSystemMoveEvent, 'move']]) {
        world.events.get(event).subscribe(e => { if (!left || how === 'gate') left = { how, data: e.data ?? e }; });
    }
    // (client/game_session.ts pushCarried)
    const flock = [];
    for (const event of [EscortJumpEvent, EscortLandedEvent]) {
        world.events.get(event).subscribe(({ data }) => { if (data.player === 'pilot') flock.push({ player: 'pilot', uuid: data.uuid, entity: data.entity }); });
    }
    const mirror = () => { const z = world.resources.get(SerializerResource); return z.decode(JSON.parse(JSON.stringify(z.encode(ship)))).right; };
    let record;
    for (let t = 0; t < scene.ticks && !left; t++) {
        for (const [, make] of (more.flight ?? []).filter(([at]) => at === t)) {
            record = JSON.parse(JSON.stringify(await make(mirror(), gameData, from)));
            const r = { tick: t + 3, peerId: 'a', inputs: [record] };
            await stageRecords(world, { records: [r] });
            by.set(t + 3, [...by.get(t + 3) ?? [], r]);
        }
        applyPlayerRecords(world, by, t); ship = world.entities.get('pilot') ?? ship;
        // (The client's copy is the display's, of the step before.)
        if (more.lost && ship && !record) last = mirror();
        world.step(); }
    if (!left) throw new Error(`${pilot.shipId ?? 'the pilot'} never left ${from}`);
    const { how, data } = left;
    let entity = data.entity ?? ship;
    if (more.lost) {
        entity = last;
        entity = await more.lost(entity, gameData, record) ?? entity;
        prepareCarriedEntitiesForFreshWorld(entity, 'pilot', flock, world.resources.get(TimeResource).time);
    } else if (how !== 'land') {
        if (more.days) entity = await more.days(entity, flock, { gameData }); // (client/transit.ts: ahead of jumpTo)
        if (how === 'move' && !data.keepCoordinates) await placeOnFirstStellar(entity, data.systemId, gameData);
        prepareCarriedEntitiesForFreshWorld(entity, 'pilot', flock, world.resources.get(TimeResource).time);
    } else {
        // client/docking.ts clearTargetsOnLanding (not exported), clearBombFuses
        leaveCombat(entity);
        clearBombFuses(entity);
        const stellar = part(entity, 'PlanetTargetComponent'), autopilot = part(entity, 'Autopilot');
        if (stellar) entity.components.set(stellar, { target: undefined });
        if (autopilot) entity.components.delete(autopilot);
    }
    let to = more.to ?? (how === 'jump' ? data.to : how === 'move' ? data.systemId : more.lost ? 'nova:129' : from);
    if (how === 'gate') {
        // client/transit.ts gateTransit: the exit is settled, and with it the system.
        const c = part(entity, 'GateArrival'), exit = 'nova:131';
        entity.components.set(c, { ...entity.components.get(c), destinationSpob: exit });
        for (const id of (await gameData.ids).System) if ((await gameData.data.System.get(id)).planets.includes(exit)) to = id;
    }
    const sent = [], serializer = world.resources.get(SerializerResource), getShip = id => gameData.data.Ship.get(id);
    let escorts = flock;
    const ships = new Map(), outfits = new Map(), ids = await gameData.ids;
    for (const id of ids.Ship) ships.set(id, await getShip(id));
    for (const id of ids.Outfit) outfits.set(id, await gameData.data.Outfit.get(id));
    // (client/docking.ts liftOff: what was done there, the deals, the restock, the repair)
    if (how === 'land' && more.ground) entity = await more.ground(entity, escorts, { ships, outfits, gameData });
    if (how === 'land') {
        await restockCarriedEscorts(escorts, { getOutfit: async id => outfits.get(id), getWeapon: id => gameData.data.Weapon.get(id), getShip });
        repairForLiftOff(entity, { data: { Ship: { getCached: id => ships.get(id) }, Outfit: { getCached: id => outfits.get(id) } } });
    }
    if (more.swap) {
        entity = more.swap(entity, { ship: id => ships.get(id), outfits });
    }
    if (more.saved) {
        // client/player_save.ts, then client/player_start.ts: another uuid, the escorts under their old ones.
        const save = decodeSave(encodeSave(extractSaveData(entity, to))), wing = JSON.parse(JSON.stringify(extractSavedEscorts(flock, serializer)));
        entity = makeShip(await getShip(save.ship));
        const stock = part(ship, 'OutfitsStateComponent'), loadout = savedLoadout(save);
        if (loadout) entity.components.set(stock, new Map([...loadout].map(([id, v]) => [id, typeof v === 'number' ? { count: v } : v])));
        restorePlayerState(entity, save);
        entity.components.set(part(ship, 'MovementState'), ship.components.get(part(ship, 'MovementState')));
        escorts = restoreSavedEscorts(wing, serializer).map(e => ({ player: 'pilot', ...e, priorPlayer: 'pilot' }));
        prepareCarriedEntitiesForFreshWorld(entity, 'pilot', escorts);
    }
    const missionShips = more.missions ? await prepareMissionShips(gameData, entity, 'pilot', to, escorts.length, how === 'land' ? world : undefined) : [];
    if (more.ends && entity.components.get(part(entity, 'Ship')).id !== more.ends) throw new Error(`not in a ${more.ends}`);
    let minted = 0;
    // (communication/simulation_bridge_host.ts addEntity: in a room the marker of the peer's own ship does not cross the wire.)
    const wire = e => ({ ...e, components: [...e.components].filter(([name]) => !PEER_LOCAL_COMPONENTS.has(name)) });
    await insertPlayerAndFleet({ bridge: { addEntity: async (uuid, e) => { sent.push([uuid, JSON.parse(JSON.stringify(wire(serializer.encode(e))))]); } }, playerUuid: 'pilot', player: entity,
        ownerUuid: 'a', escorts, hires: more.hires, missionShips, baseSlot: 0, mintUuid: () => `new ${minted++}`, getShip });
    const lies = entity.components.get(part(entity, 'MovementState'));
    return { how, to, sent, at: { x: lies.position.x - 3, y: lies.position.y - 3, rotation: lies.rotation.angle, vx: lies.velocity.x, vy: lies.velocity.y }, has: names(entity), fleet: [...escorts.map(e => e.uuid), ...(more.hires ?? []).map(() => 'a hire'), ...missionShips.map(() => "a mission's")] };
}

function native(file) {
    const r = spawnSync(NATIVE, ['run', `${file}.bundle.json`, `${file}.inputs.json`, `${file}.trace.jsonl`, '--digest', `${file}.digest.jsonl`, '--digest-every', '1', '--dropped', `${file}.dropped.jsonl`], { encoding: 'utf8' });
    return r.status === 0 ? undefined : (r.stderr + r.stdout).trim().split('\n').filter(l => l && !/RUST_BACKTRACE/.test(l)).slice(-1)[0];
}

let bad = 0;
const ARRIVALS = [];
const [part0, parts] = (process.env.PART ?? '0/1').split('/').map(Number);
for (const [n, [what, from, pilot, npcs, others, more]] of CASES.entries()) {
    if (n % parts !== part0) continue;
    if (process.env.ONLY && !what.includes(process.env.ONLY)) continue;
    let gone = await leave(from, pilot, npcs, others, more);
    ARRIVALS.push([what, gone]);
    for (const [k, next] of (more?.then ?? []).entries()) {
        const { ground, npcs, flight, ...pilot } = next;
        gone = await leave(gone.to, pilot, npcs?.(gone.at) ?? [], [], { ground, flight }, gone.sent);
        ARRIVALS.push([`${what} (room ${k + 2})`, gone]);
    }
}
for (const [i, [what, gone]] of ARRIVALS.entries()) {
    const scene = { ...base, name: 'arrives', system: gone.to, ticks: ENTERS + AFTER, players: [{ uuid: 'other', peerId: 'b', shipId: 'nova:128', ...at(-600, 400) }], npcs: [],
        arrivals: gone.sent.map(([uuid, entity], k) => ({ uuid, peerId: 'a', tick: ENTERS, entity, ...k ? {} : { keys: [['hyperjump', ENTERS + 2, ENTERS + 60], ['attack', ENTERS + 80, ENTERS + 80], ['accelerate', ENTERS + 100, ENTERS + 200]] } })) };
    const inputs = await recordInputs(structuredClone(scene));
    const { world, gameData } = await buildSceneWorld(structuredClone(scene), 'reduced');
    await stageRecords(world, inputs);
    const bundle = copyOf(await makeBundle(scene, world, gameData, inputs, []));
    const file = path.join(DIR, `arrival${i}`), write = () => writeBundle(`${file}.bundle.json`, bundle);
    fs.writeFileSync(`${file}.scene.json`, JSON.stringify(scene));
    fs.writeFileSync(`${file}.inputs.json`, JSON.stringify(inputs));
    write();
    const added = bundle.tsShips.added[0], fresh = Object.keys(added.provided).filter(k => !(k in added.derived));
    const r = native(file);
    let differs;
    if (!r) {
        const by = recordsByTick(inputs), ts = [digestOf(world).hash];
        for (let t = 0; t < scene.ticks; t++) { applyPlayerRecords(world, by, t); world.step(); ts.push(digestOf(world).hash); }
        for (const l of fs.readFileSync(`${file}.digest.jsonl`, 'utf8').trim().split('\n').map(JSON.parse)) if (differs === undefined && l.hash !== ts[l.tick]) differs = l.tick;
    }
    if (r || differs !== undefined) bad++;
    const lost = r ? [] : fs.readFileSync(`${file}.dropped.jsonl`, 'utf8').trim().split('\n').filter(Boolean);
    if (lost.length) bad++;
    say(`${r || lost.length ? 'REFUSED' : 'taken  '} ${what} (${gone.how} to ${gone.to}${gone.fleet.length ? `, with ${gone.fleet.join(', ')}` : ''})`);
    for (const l of lost) say(`          ${l.slice(0, 300)}`);
    if (r) say(`          ${r}`);
    else say(`          ${differs === undefined ? `digest as TS at every tick` : `FIRST DIFFERENCE at tick ${differs}`}`);
    if (process.env.EXPLORE) say(`          first step gives: ${fresh.join(' ')}\n          it came with: ${gone.has.join(' ')}`);
}
process.exit(bad ? 1 : 0);
