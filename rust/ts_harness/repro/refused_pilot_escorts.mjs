#!/usr/bin/env node
// What TS does with a pilot's escorts when it refuses the pilot's own ship (insertRefusal,
// communication/simulation_input.ts:534): it takes them in, whatever became of the pilot.
//   node ts_harness/repro/refused_pilot_escorts.mjs [<seconds>]       exit 0: every effect listed was shown
// On the synthetic set, all of TS's systems. The records are the client's own: insertPlayerAndFleet
// (client/fleet_insertion.ts) with two hires, one record per addEntity, some ticks apart. The ship is
// refused because the room holds its uuid for the pilot's old connection, "a-old".
// (EXPLORE=1 prints all that was seen.)
import '../own_checkout.mjs';
import { insertPlayerAndFleet } from 'nova/dist/src/client/fleet_insertion.js';
import { applyInputRecords, InputRefusalResource, loadInputRecordsGameData } from 'nova/dist/src/communication/simulation_input.js';
import { SerializerResource } from 'nova_ecs/plugins/serializer_plugin';
import { applyShipState, buildSceneWorld } from '../scene_world.mjs';
import { insertPlayers } from '../player_scene.mjs';

const say = console.log;
console.log = console.warn = console.error = console.info = console.debug = () => { };
const SECONDS = Number(process.argv[2] ?? 300), ENTERS = 60, LATER = SECONDS * 60, END = LATER + 120;
const HIRES = ['nova:129', 'nova:128'];
const PILOT = { uuid: 'pilot', peerId: 'a', shipId: 'nova:129', x: 0, y: 0, rotation: 0.4, vx: 40, vy: 0, outfits: [['nova:128', 2]] };
// A pirate that goes for whoever is near, for one of the rooms.
const PIRATE = { uuid: 'pirate', shipId: 'nova:129', aiType: 3, govt: 'nova:129', x: 700, y: 300, rotation: 0, vx: 0, vy: 0, outfits: [['nova:128', 2]] };
const scene = (players, npcs = []) => ({ name: 'refused_pilot_escorts', system: 'nova:128', slice: 'missions', ticks: END, inputSeed: 5, ships: [], npcs, players });
const part = (e, name) => { for (const [c, v] of e?.components ?? []) if (c.name === name) return v; };

/** What the client sends as the pilot comes in: [the pilot, hire0, hire1], as addEntity inputs. */
async function fleet() {
    const { world, gameData } = await buildSceneWorld(scene([]), 'full');
    await insertPlayers(world, scene([]), gameData, applyShipState, [PILOT]);
    const player = world.entities.get(PILOT.uuid), sent = [];
    world.entities.delete(PILOT.uuid);
    let n = 0;
    await insertPlayerAndFleet({
        bridge: { addEntity: async (uuid, e) => { sent.push({ kind: 'addEntity', uuid, entity: structuredClone(world.resources.get(SerializerResource).encode(e)) }); } },
        playerUuid: PILOT.uuid, player, ownerUuid: 'a', escorts: [], hires: HIRES.map(shipId => ({ shipId })),
        baseSlot: 0, mintUuid: () => `hire${n++}`, getShip: id => gameData.data.Ship.get(id),
    });
    return sent;
}

const sent = await fleet();
const server = (tick, input) => ({ tick, peerId: 'server', seq: tick, inputs: [input] });
const arrive = tick => sent.map((input, i) => ({ tick: tick + 2 * i, peerId: 'a', seq: tick + i, inputs: [input] }));

/** Runs a room; what is there at a few ticks, and how far each ship flew in between. */
async function run(held, records, npcs) {
    const { world } = await buildSceneWorld(scene(held ? [{ ...PILOT, peerId: 'a-old' }] : [], npcs), 'full');
    await loadInputRecordsGameData(world, records);
    const out = { refused: [], at: {}, flown: {}, threw: undefined };
    world.resources.set(InputRefusalResource, r => out.refused.push(r));
    const by = Map.groupBy(records, r => r.tick), last = {};
    const look = () => Object.fromEntries(['pilot', 'hire0', 'hire1', 'pirate'].filter(u => world.entities.has(u)).map(u => {
        const e = world.entities.get(u), marker = part(e, 'PlayerEscort');
        return [u, { owner: part(e, 'MultiplayerData')?.owner, leader: part(e, 'FormationComponent')?.leader, order: part(e, 'EscortCommand')?.command,
            player: marker?.player, detached: marker?.detached, paid: part(e, 'EscortPayroll'), shield: part(e, 'Shield')?.current }];
    }));
    try {
        for (let tick = 0; tick < END; tick++) {
            // Before the records of the tick: what became of the ones before.
            if ([ENTERS + 60, LATER].includes(tick)) out.at[tick] = look();
            if (by.has(tick)) applyInputRecords(world, by.get(tick));
            world.step();
            for (const u of ['pilot', 'hire0', 'hire1']) {
                const p = part(world.entities.get(u), 'MovementState')?.position;
                if (p && last[u] && tick > ENTERS + 60) out.flown[u] = (out.flown[u] ?? 0) + Math.hypot(p.x - last[u][0], p.y - last[u][1]);
                last[u] = p && [p.x, p.y];
            }
        }
        out.at.end = look();
    } catch (e) { out.threw = e.stack; }
    return out;
}

const leaves = (tick, peerId) => server(tick, { kind: 'removePeer', peerId });
const rooms = {
    // Nobody holds the uuid.
    control: await run(false, arrive(ENTERS)),
    // The old connection's ship stays; then the pilot leaves (the new connection).
    holderStays: await run(true, [...arrive(ENTERS), leaves(LATER, 'a')]),
    // ... then the server notices that the old connection is gone.
    holderLeavesLater: await run(true, [...arrive(ENTERS), leaves(LATER, 'a-old')]),
    // The server notices between the pilot's record and the first escort's.
    holderLeavesBetween: await run(true, [...arrive(ENTERS), leaves(ENTERS + 1, 'a-old'), leaves(LATER, 'a')]),
    // The same, with a pirate about.
    orphansAttacked: await run(true, [...arrive(ENTERS), leaves(ENTERS + 1, 'a-old')], [PIRATE]),
    // As before, and the pilot's ship comes in again under the same uuid.
    pilotReturns: await run(true, [...arrive(ENTERS), leaves(ENTERS + 1, 'a-old'), { tick: LATER, peerId: 'a', seq: LATER, inputs: [sent[0]] }]),
};
if (process.env.EXPLORE) say(JSON.stringify(rooms, null, 1));

let missing = 0;
const check = (room, what, shown) => {
    const o = rooms[room];
    const yes = !o.threw && shown(o, o.at[ENTERS + 60], o.at[LATER], o.at.end);
    if (!yes) missing++;
    say(`${yes ? 'shown ' : 'NOT SHOWN '} ${room}: ${what}${o.threw ? `\n        ${o.threw}` : ''}`);
};
const both = f => ['hire0', 'hire1'].every(f), min = () => `${SECONDS} s later`;
check('control', 'pilot and escorts come in; they follow and are on the pilot\'s payroll', (o, early) => o.refused.length === 0
    && early.pilot.owner === 'a' && early.pilot.paid.length === 2 && both(u => early[u].leader === 'pilot'));
for (const room of ['holderStays', 'holderLeavesLater', 'holderLeavesBetween', 'pilotReturns']) {
    check(room, `the pilot's ship alone is refused ("${rooms[room].refused[0]?.reason}"), both escorts are in`, (o, early) =>
        o.refused.length === 1 && o.refused[0].uuid === 'pilot' && both(u => early[u]?.owner === 'a'));
}
check('holderStays', `the escorts of "a" follow the ship of "a-old", which has them on its payroll, still so ${min()}`, (o, early, late) =>
    [early, late].every(w => w.pilot.owner === 'a-old' && w.pilot.paid?.length === 2 && both(u => w[u].leader === 'pilot')));
check('holderStays', 'they go when "a" leaves', (o, e, l, end) => end.pilot && both(u => !end[u]));
check('holderLeavesLater', 'they go with "a-old", though "a" owns them and is still there', (o, e, late, end) => both(u => late[u] && !end[u]));
check('holderLeavesBetween', `they are orphans: no pilot, no leader, on nobody's payroll, and still there ${min()}`, (o, early, late) =>
    [early, late].every(w => !w.pilot && both(u => w[u].detached && w[u].leader === undefined)));
check('holderLeavesBetween', 'they go when "a" leaves, not before', (o, e, late, end) => both(u => late[u] && !end[u]));
check('holderLeavesBetween', 'they do not move', o => both(u => o.flown[u] < 1) && rooms.control.flown.hire0 > 100);
check('orphansAttacked', 'a pirate destroys both, like any ship', (o, early, late) => both(u => early[u] && !late[u] && rooms.holderLeavesBetween.at[LATER][u]));
check('pilotReturns', 'the ship is let in under the same uuid, and they follow it again and are paid', (o, e, l, end) =>
    end.pilot?.owner === 'a' && end.pilot.paid?.length === 2 && both(u => end[u].leader === 'pilot' && !end[u].detached));
for (const [room, o] of Object.entries(rooms)) say(`       ${room}: flown in ${SECONDS} s: ${['pilot', 'hire0', 'hire1'].map(u => `${u} ${Math.round(o.flown[u] ?? 0)} px`).join(', ')}`);
process.exit(missing ? 1 : 0);
