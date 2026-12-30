#!/usr/bin/env node
// How far the game data lets each table of limits.rs go (DESIGN_CAPS.md section 2),
// as TS novaparse loads it: with the plug-ins, and without.
//   node ts_harness/caps_survey.mjs [--no-plugins]
//
// Two figures where they differ: `reached`, what some pilot of this data certainly can have (a
// lower bound, found by buying greedily), and `possible`, which nobody can pass (an upper bound).
// LOCAL ONLY: figures go to the git-ignored rust/out/caps/. Printed is only whether a table
// covers what is possible.
import './own_checkout.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { NovaParse } from 'novaparse';
import { GameDataAggregator } from 'nova/dist/src/server/parsing/game_data_aggregator.js';
import { FilesystemData } from 'nova/dist/src/server/parsing/filesystem_data.js';
import { buildNpcSpawnTables } from 'nova/dist/src/nova_plugin/spawn/npc_spawn_plugin.js';
import { spawnTableBits } from 'nova/dist/src/nova_plugin/spawn/spawn_bits.js';
import { buildSceneWorld, RUST_DIR } from './scene_world.mjs';

const plugins = !process.argv.includes('--no-plugins');
const OUT = path.join(RUST_DIR, 'out/caps');
fs.mkdirSync(OUT, { recursive: true });
const NOVA = path.resolve(RUST_DIR, '../packages/nova');
// (The parser reports overrides by name: not wanted here.)
const say = console.log;
console.log = console.warn = console.error = console.info = () => { };
const parse = new NovaParse(path.join(NOVA, 'Nova_Data'), false, { novaFiles: 'Nova Files', novaPlugins: plugins ? 'Plug-ins' : null });
parse.resourceNotFoundFunction = () => { };
const agg = new GameDataAggregator([new FilesystemData(path.join(NOVA, 'objects')), parse], () => { });
agg.getSettings = async f => JSON.parse(await fs.promises.readFile(path.join(NOVA, 'settings', f), 'utf8'));

const ids = await agg.ids;
const load = async type => new Map((await Promise.all(ids[type].map(async id => {
    try { return [id, await agg.data[type].get(id)]; } catch { return null; }
}))).filter(Boolean));
const [Ship, Outfit, Weapon, Mission, System, Planet] = await Promise.all(['Ship', 'Outfit', 'Weapon', 'Mission', 'System', 'Planet'].map(load));

const rows = [];
/** A table: its size in Rust, what the data makes possible, and what is certainly reached. */
const row = (table, size, possible, reached = possible) => rows.push({ table, size, possible, reached });
const max = ns => ns.reduce((a, b) => Math.max(a, b), 0);

// ---- a pilot's ship. A set string's Gxxx passes every rule of the outfitter, so any oütf can
// come aboard; the reached figures are bought within mass, guns, turrets and what is for sale.
const mounts = id => Object.keys(Outfit.get(id)?.weapons ?? {});
const shops = [...Planet.values()].filter(p => p.flags.hasOutfitter);
const market = [...Outfit].filter(([, o]) => !o.builtIn && shops.some(p => o.techLevel <= p.techLevel || p.specialTech.includes(o.techLevel)));
const buy = (hull, wanted) => {
    let left = hull.physics.freeMass, guns = hull.physics.maxGuns, turrets = hull.physics.maxTurrets;
    const have = new Set();
    const mass = o => o.massScalesWithShipMass && o.physics.freeMass > 0
        ? Math.max(o.physics.freeMass, Math.floor(hull.physics.mass * o.physics.freeMass / 100)) : o.physics.freeMass ?? 0;
    for (const [id, o] of market.filter(([id]) => wanted(id)).sort((a, b) => mass(a[1]) - mass(b[1]))) {
        if (mass(o) > left || o.fixedGun && guns < 1 || o.turret && turrets < 1) continue;
        left -= mass(o); guns -= +o.fixedGun; turrets -= +o.turret;
        have.add(id);
    }
    return have;
};
const hulls = [...Ship.values()];
const armed = [...Outfit.keys()].filter(id => mounts(id).length);
const ammunition = [...Outfit].filter(([, o]) => o.ammoFor).map(([id]) => id);
row('oütf kinds', 32, Outfit.size, max(hulls.map(h => buy(h, () => true).size)));
row('wëap kinds', 16, new Set(armed.flatMap(mounts)).size, max(hulls.map(h => new Set([...buy(h, id => mounts(id).length)].flatMap(mounts)).size)));
row('rounds of a captured ship', 16, ammunition.length, max(hulls.map(h => Object.keys(h.outfits ?? {}).filter(o => Outfit.get(o)?.ammoFor).length)));
// As it leaves the yard: what an inline part has to hold for no NPC to spill.
const stockOutfits = hulls.map(h => Object.entries(h.outfits ?? {}).filter(([, n]) => n > 0).map(([o]) => o));
const spread = ns => Object.fromEntries([...new Set(ns)].sort((a, b) => a - b).map(n => [n, ns.filter(x => x === n).length]));
const asBuilt = { outfits: spread(stockOutfits.map(o => o.length)), weapons: spread(stockOutfits.map(o => new Set(o.flatMap(mounts)).size)) };

const missions = 16; // player_state_plugin.ts MAX_ACTIVE_MISSIONS
const ships = [...Mission.values()].map(m => Math.max(0, m.shipCount)).sort((a, b) => b - a);
row('special ships', 128, ships.slice(0, missions).reduce((a, b) => a + b, 0), ships[0]);
// What one record may bring of them (DESIGN_CAPS.md 5.6): at worst sixteen missions' at once.
row('special ships in one input', 1024, rows.at(-1).possible, ships[0]);
row('cargo', 64, 6 + ids.Junk.length + missions);
row('bombs', 8, [...Outfit.values()].filter(o => o.bomb || o.nonlethalBomb).length);
row('oütfs that feed one wëap', 6, max([...Weapon.keys()].map(w => [...Outfit.values()].filter(o => o.ammoFor === w).length)));
const chain = id => { const seen = new Set(), next = [id]; while (next.length) for (const s of Weapon.get(next.pop())?.submunitions ?? []) if (!seen.has(s.id)) { seen.add(s.id); next.push(s.id); } return seen.size; };
row('submunition kinds', 8, max([...Weapon.keys()].map(chain)));

// ---- stellars and systems
row('stellars of a system (bribes, haggles)', 16, max([...System.values()].map(s => s.planets.length)));
const takes = p => p.flags.canLand && !p.flags.landOnlyIfDestroyed && !p.flags.uninhabited && !p.gate;
row('stellars dominated', 192, new Set([...System.values()].flatMap(s => s.planets)).size,
    [...Planet.values()].filter(p => takes(p) || p.domination?.alwaysDominated).length);
row('... which Hops counts in a u8', 255, rows.at(-1).possible, rows.at(-1).reached);
const from = id => { const at = new Map([[id, 0]]); for (const [k, d] of at) for (const l of System.get(k)?.links ?? []) if (!at.has(l)) at.set(l, d + 1); return max([...at.values()]); };
// (Pins may go back and forth: a route has no longest. Reached: the longest shortest path.)
row('hops of a route', 64, Infinity, max([...System.keys()].map(from)));
const jumpers = [...Outfit.values()].filter(o => o.multiJump > 0);
row('hops of one jump', 64, jumpers.reduce((n, o) => n + o.multiJump * Math.max(1, o.max), 0), max(jumpers.map(o => o.multiJump)));
row('bits of a Require / Contribute mask', 256, max([...Outfit.values(), ...Ship.values(), ...Mission.values(), ...Planet.values(), ...(await load('Rank')).values(), ...(await load('Govt')).values()]
    .flatMap(r => [r.require, r.contribute]).filter(m => typeof m === 'string' && m).map(m => { try { return BigInt(m).toString(2).length; } catch { return 0; } })));
const { world } = await buildSceneWorld({ name: 'room', system: [...ids.System].sort()[0], slice: 'missions', ticks: 1, inputSeed: 1, ships: [], npcs: [] }, 'reduced', [], agg);
const read = [];
for (const [id, s] of System) {
    const t = await buildNpcSpawnTables(world, id, s);
    read.push(spawnTableBits({ entries: t.entries ?? t.npcEntries ?? [], persEntries: t.persEntries }).length);
}
row("control bits a system's spawn tables read", 64, max(read));

fs.writeFileSync(path.join(OUT, `${plugins ? 'installed' : 'stock'}.json`), JSON.stringify({ rows: rows.map(r => ({ ...r, possible: r.possible === Infinity ? 'no bound' : r.possible })), asBuilt }, null, 1));
for (const r of rows) say(`${r.table.padEnd(42)} ${r.possible <= r.size ? 'covered' : r.reached > r.size ? 'NOT COVERED, and reached' : 'NOT COVERED'}`);
