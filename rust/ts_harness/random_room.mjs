#!/usr/bin/env node
// A room as no scene has it, for TS against Rust (tiny.sh): node ts_harness/random_room.mjs <seed> <slice: player, player_escorts, missions> <scene.json>
// Three pilots at random controls, whose ships are replaced (addEntity of the same uuid), removed or doubled (a second ship of the same
// peer) on the very tick they get controls, in the same record and in others of that tick; the server's removePeer, with records of that peer behind
// it; pilots who come back. With missions: acceptances and set strings that send ships, some of them more than once, and pilots who come in with a fleet
// (hires, a prize, a carrier and its fighter), in the pilot's record, ahead of it, or in later ones; again when that pilot comes again.
import fs from 'node:fs';
import { draws } from './late_room.mjs';

const [seed, slice, out] = process.argv.slice(2), TICKS = 400;
if (!out || !['player', 'player_escorts', 'missions'].includes(slice)) throw new Error('see the head of this file');
const rand = draws(Number(seed) * 2654435761), pick = l => l[Math.floor(rand() * l.length)], int = (a, b) => a + Math.floor(rand() * (b - a + 1));
const some = (n, f) => Array.from({ length: int(0, n) }, f), escorts = slice !== 'player', missions = slice === 'missions';
const HULLS = ['nova:128', 'nova:129', 'nova:130'], NAMES = ['zed', 'abe', 'mia'], TARGETS = [...NAMES, 'foe0', 'foe1', 'abe2', 'zed0', 'nobody', null];
const KEYS = ['accelerate', 'turnLeft', 'turnRight', 'reverse', 'pointTo', 'firePrimary', 'fireSecondary', 'afterburner', 'nextSecondary',
    'previousSecondary', 'resetSecondary', ...escorts ? ['attack', 'defend', 'formation', 'holdPosition', 'returnToBay', 'escortSelectFighters', 'escortRestrictFire'] : []];

const at = by => ({ x: int(-by, by), y: int(-by, by) });
const fit = () => escorts && rand() < 0.5 ? { shipId: 'nova:130', outfits: [['nova:128', 1], ['nova:138', 1], ['nova:139', int(1, 3)]] } : {};
const ship = (uuid, more) => ({ uuid, peerId: `p-${NAMES.find(n => uuid.includes(n))}`, shipId: pick(HULLS), ...at(800), rotation: rand() * 6, vx: int(-40, 40), vy: int(-40, 40),
    outfits: [['nova:128', int(1, 3)]], ...more });

// (Few of them, and each always the same: so some are sent twice, or are there already.)
const wings = missions ? NAMES.flatMap(owner => [0, 1].map(slot => ({ uuid: `${owner}-wing${slot}`, shipId: 'nova:133', ...at(600), rotation: 0.5, vx: 0, vy: 0, aiType: 3,
    govt: 'nova:128', formation: { leader: owner, slot }, firingGroup: owner, hold: 'missionGoal', npcState: { departAt: 1e15 }, missionShip: { mission: `nova:${900 + slot}`, owner } }))) : [];
const mission = who => {
    const mine = wings.filter(w => w.missionShip.owner === who), k = int(0, 1), id = `nova:${900 + k}`;
    return pick([
        { kind: 'acceptMission', accepted: { missionId: id, mission: { id, shipObjective: { goal: 3, total: 1, behavior: 1 } }, ships: [mine[k]], creditsDelta: int(0, 9) } },
        { kind: 'refuseMission', refused: { missionId: 'nova:910', creditsDelta: int(0, 9), startedMissionShips: [pick(mine)] } },
        { kind: 'abortMission', aborted: { missionId: id, creditsDelta: -int(0, 9) } },
    ]);
};
/** Of the ships that `who` may bring, some: in the record that brings the pilot, before it or behind, or a few ticks after it. */
const fleet = (who, tick) => {
    const owner = `p-${who}`, link = (parent, slot) => ({ FormationComponent: { leader: parent, slot }, EscortCommand: { command: 'formation' }, FiringGroup: { group: who } });
    const all = [
        { uuid: `${who}-hire`, shipId: 'nova:129', hiredBy: who, slot: 0, cargo: [['cargo:1', int(1, 4)]] },
        { uuid: `${who}-prize`, shipId: pick(HULLS), hiredBy: who, slot: 1, components: { PlayerEscort: { player: who, parent: who, provenance: 'captured', deal: { kind: pick(['none', 'sale']) } } } },
        { uuid: `${who}-carrier`, shipId: 'nova:130', hiredBy: who, slot: 2, outfits: [['nova:128', 1], ['nova:138', 1], ['nova:139', 1]] },
        { uuid: `${who}-skiff`, shipId: 'nova:128', launched: true, marks: ['ReturnWhenTargetRemoved'], components: { ...link(`${who}-carrier`, 0),
            PlayerEscort: { player: who, parent: `${who}-carrier`, deal: { kind: 'none' } }, Owner: { owner: `${who}-carrier` }, Source: `${who}-carrier`,
            BayFighterComponent: { bayWeaponId: 'nova:133', ammoOutfit: 'nova:139' } } },
    ].filter(() => rand() < 0.6);
    const when = pick([() => ({}), () => ({ before: true }), () => ({ tick: tick + int(1, 12) }), () => pick([{}, { tick: tick + int(1, 12) }])]);
    return all.map(f => ({ ...at(800), rotation: 0.5, vx: 0, vy: 0, aiType: 0, govt: null, owner, ...f, ...when() }));
};
const input = who => () => missions && rand() < 0.3 ? mission(who) : pick([
    ...Array(2).fill({ kind: 'control', events: Array.from({ length: int(1, 3) }, () => ({ action: pick(KEYS), state: pick(['start', 'start', false, 'repeat']) })) }),
    { kind: 'setTarget', target: pick(TARGETS) },
    { kind: 'analogControl', heading: rand() < 0.3 ? null : rand() * 6 - 3, throttle: rand() < 0.3 ? null : rand() * 2.4 - 1.2 },
    { kind: 'setTurretAim', accurate: rand() < 0.5 },
]);

const players = NAMES.map(n => ship(n, { ...fit(), pilot: escorts ? { Credits: { credits: 900 } } : undefined, random: { relay: 0.15, analog: 0.2, ...escorts ? { orders: 40 } : {} },
    ...missions ? { missions: [] } : {} }));
const arrivals = [], records = [];
for (let k = int(4, 9); k; k--) {
    const tick = int(5, TICKS - 40), who = pick(NAMES), peerId = `p-${who}`, any = n => some(n, input(who)), gone = { kind: 'removeEntity', uuid: who };
    const come = (uuid, before, more = {}) => arrivals.push(ship(uuid, { ...uuid === who ? fit() : {}, tick, with: [before, any(3)], ...missions ? { missions: [], ...uuid === who && rand() < 0.7 ? { fleet: fleet(who, tick) } : {} } : {}, ...more }));
    pick([
        () => come(who, any(3), { steps: pick([0, 0, 3]) }),
        () => come(who, any(3)),
        // (Whichever comes first by its uuid is the one that hears the pilot.)
        () => come(pick([`${who}0`, `${who}2`, `a-${who}`, `zz-${who}`]), any(3)),
        () => records.push({ tick, peerId, seq: 50000 + k, inputs: [...any(2), gone, ...any(2)] }),
        () => records.push({ tick, peerId: 'server', inputs: [{ kind: 'removePeer', peerId }] }),
        () => come(who, [], { leftAt: pick([undefined, null, 1000]) }),
        () => come(who, [...any(2), gone, ...any(2)]),
    ])();
    // More of theirs, or of another's, on that tick: before what the harness numbers from 0, or behind it.
    const more = (who, last) => records.push({ tick, peerId: `p-${who}`, ...last ? { seq: 100000 + records.length } : {}, inputs: [input(who)(), ...some(2, input(who))] });
    if (rand() < 0.6) more(who, rand() < 0.7);
    if (rand() < 0.3) more(pick(NAMES), true);
}
if (missions) NAMES.forEach(who => some(4, () => records.push({ tick: int(5, TICKS - 5), peerId: `p-${who}`, seq: 200000 + records.length, inputs: [mission(who)] })));
const npcs = [0, 1].map(i => ({ uuid: `foe${i}`, shipId: pick(HULLS), ...at(900), rotation: 0.5, vx: 0, vy: 0, aiType: pick([1, 3]), govt: pick(['nova:128', 'nova:129']) }));
if (escorts) for (const who of NAMES) some(2, () => 0).forEach((_, slot) => npcs.push({ uuid: `hired-${who}-${slot}`, shipId: pick(HULLS.slice(0, 2)), ...at(900), rotation: 0, vx: 0, vy: 0,
    aiType: 0, govt: null, hiredBy: who, slot, owner: `p-${who}` }));
fs.writeFileSync(out, JSON.stringify({ name: `random.${slice}.${seed}`, system: 'nova:128', slice, ticks: TICKS, inputSeed: Number(seed), ships: [], players, arrivals, records, npcs }));
