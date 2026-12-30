// `scene.visitors` {count, every, stay}: that many different pilots, one each `every` ticks from tick 10 on, who stay
// `stay` ticks or a little longer, each with a peer id, a uuid, names and missions of their own (scene
// caps_visitors, DESIGN_CAPS.md 11.5). `readScene` turns them into `arrivals` and `records`.
//
// Each launches a fighter, shoots, accepts a mission with a named ship and gives it a new name for his own ship. Every
// third demands tribute; every fourth is removed by the server in the middle of it, with shots and fighter in the
// air, the others leave; every tenth is one who was here before. Some name a fighter of a pilot who is yet to come,
// and all one who hit them in another room, the same one again much later.
// Every fifth's mission has no ship and no cargo, so that only his log names it.
// Every third brings a fleet, a hire with a bay and the fighter that belongs there, already in space, and leaves with his peer, as a client does that goes
// on to another room. Half of them send another hire behind, with a wëap that is not ported, and then its wing, and ask for the wing's
// price: all three are dropped, by a room that remembers that hire until its pilot's peer is gone.
// Every fourth gets a new hull in flight, with the new name. Every fourth comes with a session on a hulk of his own, moves over into it under a new name,
// and leaves with his peer: the hull he came in is his escort by then, under the hulk's uuid.
// Whatever a pilot leaves behind (his fighter, his mission's ship), the server removes a little later.

import { readJson } from './scene_world.mjs';

const ACE = { kills: 30000 };
const STAYS_BEHIND = 40;
/** An oütf whose wëap is not ported, with the scene's patch. */
const BAD = { outfit: 'nova:149', weapon: 'nova:140' };

/** An escort `uuid` of the pilot `player`, whom `parent` leads. */
const escort = (uuid, peerId, player, parent, more, own = {}) => ({ uuid, rotation: 0.5, vx: 0, vy: 0, aiType: 0, govt: null, owner: peerId, ...more,
    components: { PlayerEscort: { player, parent, ...own.PlayerEscort, deal: { kind: 'none' } }, FormationComponent: { leader: parent, slot: own.slot ?? 0 }, ...own.components } });
const hire = (uuid, peerId, player, slot, more) => escort(uuid, peerId, player, player, { shipId: 'nova:130', hiredBy: player, slot, ...more },
    { PlayerEscort: { provenance: 'hired' }, slot });
/** One that `carrier`'s bay has launched. */
const wing = (uuid, peerId, player, carrier, more) => escort(uuid, peerId, player, carrier, { shipId: 'nova:128', launched: true, marks: ['ReturnWhenTargetRemoved'], ...more },
    { components: { EscortCommand: { command: 'formation' }, FiringGroup: { group: player }, Owner: { owner: carrier }, Source: carrier,
        BayFighterComponent: { bayWeaponId: 'nova:133', ammoOutfit: 'nova:139' } } });

export function readScene(path) {
    const scene = readJson(path);
    if (!scene.visitors) return scene;
    const { count, every, stay } = scene.visitors;
    const arrivals = [], records = [], dropped = [];
    for (let k = 0; k < count; k++) {
        // (He who was here before has long left.)
        const who = k % 10 === 9 && k * every > 4 * (stay + STAYS_BEHIND) ? k - Math.ceil(2 * (stay + STAYS_BEHIND) / every) : k;
        const tick = 10 + k * every, gone = tick + stay + 7 * (k % 3), uuid = `v${who}`, peerId = `visitor ${who}`;
        const missionId = `nova:${k % 2 || k % 5 === 4 ? 1000 + k : 128 + k % 9}`, ship = `v${who}'s wing ${k}`;
        const by = 2 * Math.PI * (k % 13) / 13, x = Math.round(700 * Math.cos(by)), y = Math.round(700 * Math.sin(by));
        const bay = [['nova:128', 1], ['nova:138', 1], ['nova:139', 1]], mate = `${uuid}'s hire`, bad = `${uuid}'s other`, late = `${bad}'s wing`;
        const fleet = k % 3 === 1 ? [hire(mate, peerId, uuid, 0, { x: x - 60, y, outfits: bay }), wing(`${mate}'s wing`, peerId, uuid, mate, { x, y: y + 60 })] : [];
        const falls = k % 6 === 4, moves = k % 4 === 1, leaves = k % 4 === 2 || moves || fleet.length > 0;
        const prize = `${uuid}'s prize ${k}`;
        if (falls) {
            fleet.push(hire(bad, peerId, uuid, 1, { x: x + 60, y, tick: tick + 11, outfits: [...bay, [BAD.outfit, 1]] }),
                wing(late, peerId, uuid, bad, { x: x + 60, y: y + 60, tick: tick + 12 }));
            const row = (at, kind, why, more) => ({ tick: tick + at, peer: peerId, input: 0, kind, why, ...more });
            dropped.push(row(11, 'addEntity', BAD.weapon, { uuid: bad }), row(12, 'addEntity', 'is turned away', { uuid: late, because_of: bad }),
                row(21, 'refundFighter', 'is turned away', { because_of: bad }));
        }
        if (moves) fleet.push({ uuid: prize, shipId: 'nova:129', x: x - 40, y: y - 40, rotation: 0.5, vx: 0, vy: 0, aiType: 3, govt: 'nova:130', owner: peerId, shield: 0, armor: 1 });
        const notice = { missionId, missionName: `Errand ${k}`, type: 'shipDone', text: `Well done, ${uuid}` };
        arrivals.push({ uuid, peerId, tick, shipId: 'nova:130', x, y, rotation: 0.5, vx: 0, vy: 0,
            outfits: [['nova:128', 2], ['nova:138', 1], ['nova:139', 2]], missions: [], ...fleet.length ? { fleet } : {},
            pilot: { Credits: { credits: 100 + k },
                ...moves ? { Boarding: { target: prize, creditsAvailable: 50, ammoAvailable: 0, captureOdds: 75, cargoTaken: false, creditsTaken: false, fuelTaken: false, ammoTaken: false,
                    capture: 'succeeded', crimeApplied: true } } : {}, CombatRating: ACE, PlayerNames: { pilot: `Pilot ${who}`, ship: `Skiff ${k}` },
                PendingMissionNotices: [{ ...notice, text: `Welcome, ${uuid}` }], ReinforcementCalls: [['nova:128', 4 + k]],
                // (Who hit him last is of the room he left. All who know one of these are gone before the next who does.)
                DamageAttribution: { root: `far away ${k % 40}`, disabledAtHit: false },
                CronStates: [['nova:128', { phase: 'idle', phaseStart: k, nextEligible: k + 30 }]] },
            keys: [['nextSecondary', 2, 3], ['fireSecondary', 4, 20], ['firePrimary', 8, 60], ['pointTo', 8, 80], ['accelerate', 10, 40],
                ['returnToBay', 60, 63]]
                .map(([key, from, to]) => [key, tick + from, tick + to]),
            inputs: [
                [tick + 5, { kind: 'setTarget', target: k % 5 === 1 ? `nova:128:bay:visitor ${k + 3}:${k}` : k ? `v${k - 1}` : null }],
                ...(k % 3 === 0 ? [[tick + 6, { kind: 'hail', action: { kind: 'demandTribute', target: 'planet nova:128' } }]] : []),
                [tick + 9, { kind: 'acceptMission', accepted: { missionId, creditsDelta: 5, cargoDelta: k % 5 === 4 ? [] : [[`mission:${missionId}`, 2]],
                    mission: { id: missionId, acceptedDay: k, acceptedAt: `port ${k}`, shipName: `Heron ${k}`,
                        shipObjective: { goal: 3, total: 1, behavior: 1 } },
                    ships: k % 5 === 4 ? [] : [{ uuid: ship, shipId: 'nova:133', x: x + 90, y, rotation: 0.5, vx: 0, vy: 0, aiType: 3, govt: 'nova:128',
                        formation: { leader: uuid, slot: 0 }, firingGroup: uuid, hold: 'missionGoal', npcState: { departAt: 1e15 },
                        missionShip: { mission: missionId, owner: uuid, name: `Heron ${k}`, subtitle: `of ${uuid}` } }] } }],
                ...(falls ? [[tick + 21, { kind: 'refundFighter', refund: { carrier: bad, bayWeaponId: 'nova:133' } }]] : []),
                [tick + 30, { kind: 'nebulaExplored', record: { nebulaId: 'nova:128', bitsSet: [k % 64], bitsCleared: [] } }],
                [tick + 50, { kind: 'refuseMission', refused: { missionId: 'nova:900', shipName: `Skiff ${k} the second`,
                    ...k % 4 === 0 ? { shipChange: { shipId: k % 8 ? 'nova:129' : 'nova:131' } } : {} } }],
                ...(moves ? [[tick + 70, { kind: 'captureShip', capture: { name: `Prize ${k}` } }]] : []),
                ...(k % 2 ? [[gone - 9, { kind: 'abortMission', aborted: { missionId, creditsDelta: -5 } }]] : []),
                ...(!leaves ? [[gone, { kind: 'removeEntity', uuid }]] : []),
            ] });
        records.push({ tick: gone + STAYS_BEHIND, peerId: 'server', seq: 2 * k, inputs: [{ kind: 'removeEntity', uuid: ship }] });
        if (leaves) records.push({ tick: gone, peerId: 'server', seq: 2 * k + 1, inputs: [{ kind: 'removePeer', peerId }] });
    }
    return { ...scene, ticks: 10 + count * every + stay + 2 * STAYS_BEHIND, arrivals: [...scene.arrivals ?? [], ...arrivals],
        records: [...scene.records ?? [], ...records], dropped: [...scene.dropped ?? [], ...dropped] };
}
