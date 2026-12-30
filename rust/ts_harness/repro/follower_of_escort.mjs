#!/usr/bin/env node
// Whether the client sends a ship that follows an escort and is not one of its bay fighters
// (DESIGN_DERIVE.md section 6.2): prepareCarriedEscorts (spaceport/landed_escorts.ts:631) puts an
// escort back on its PlayerEscort.parent if that is in the batch, and does not ask what it is.
//   node rust/ts_harness/repro/follower_of_escort.mjs       exit 0: all was shown
// The room gives such a ship its marker itself: `follower` only has the formation link. How a room
// comes to that link is not shown here; no path in the simulation was found.
import '../own_checkout.mjs';
import { insertPlayerAndFleet } from 'nova/dist/src/client/fleet_insertion.js';
import { SerializerResource } from 'nova_ecs/plugins/serializer_plugin';
import { buildSceneWorld } from '../scene_world.mjs';

const say = console.log;
console.log = console.warn = console.error = console.info = console.debug = () => { };
const at = (x, y) => ({ x, y, rotation: 0, vx: 0, vy: 0 });
const scene = {
    name: 'follower_of_escort', system: 'nova:128', slice: 'missions', ticks: 60, inputSeed: 5, ships: [],
    players: [{ uuid: 'pilot', peerId: 'a', shipId: 'nova:129', ...at(0, 0) }],
    npcs: [
        { uuid: 'lead', shipId: 'nova:130', aiType: 2, govt: null, ...at(200, 0), hiredBy: 'pilot', slot: 0, owner: 'a' },
        { uuid: 'follower', shipId: 'nova:128', aiType: 2, govt: null, ...at(300, 0), hiredBy: 'pilot', slot: 1, owner: 'a' },
    ],
};
const part = (e, name) => { for (const [c, v] of e?.components ?? []) if (c.name === name) return v; };
const set = (e, name, v) => { for (const [c] of e.components) if (c.name === name) return e.components.set(c, v); throw Error(name); };
let bad = 0;
const check = (what, ok, seen) => { if (!ok) bad++; say(`${ok ? 'shown    ' : 'NOT SHOWN'} ${what} ${JSON.stringify(seen)}`); };

const { world, gameData } = await buildSceneWorld(structuredClone(scene), 'full');
const ship = u => world.entities.get(u);
set(ship('follower'), 'FormationComponent', { leader: 'lead', slot: 0 });
for (let t = 0; t < 60; t++) world.step();
const marker = part(ship('follower'), 'PlayerEscort');
check('the room marks it: its parent is the escort, it is no fighter', marker?.parent === 'lead' && marker.player === 'pilot'
    && !part(ship('follower'), 'BayFighterComponent') && !part(ship('follower'), 'BayFighter'), marker);

// The jump: the client carries both and sends them with the pilot.
const sent = [], serializer = world.resources.get(SerializerResource);
const escorts = ['follower', 'lead'].map(uuid => ({ player: 'pilot', uuid, entity: ship(uuid) }));
const pilot = ship('pilot');
for (const u of ['pilot', 'follower', 'lead']) world.entities.delete(u);
let n = 0;
await insertPlayerAndFleet({
    bridge: { addEntity: async (uuid, e) => { sent.push({ uuid, e: serializer.decode(serializer.encode(e)).right }); } },
    playerUuid: 'pilot', player: pilot, ownerUuid: 'a', escorts, baseSlot: 0, mintUuid: () => `new${n++}`, getShip: id => gameData.data.Ship.get(id),
});
const out = sent.map(({ uuid, e }) => ({ uuid, leader: part(e, 'FormationComponent')?.leader, parent: part(e, 'PlayerEscort')?.parent, group: part(e, 'FiringGroup')?.group ?? part(e, 'FiringGroupComponent')?.group }));
// (`follower` is minted first, `lead` second; the leader is sent first.)
check('the client sends it with that escort as leader and parent, behind it', out.length === 3 && out[1].uuid === 'new1' && out[1].leader === 'pilot'
    && out[2].uuid === 'new0' && out[2].leader === 'new1' && out[2].parent === 'new1', out);
process.exit(bad ? 1 : 0);
