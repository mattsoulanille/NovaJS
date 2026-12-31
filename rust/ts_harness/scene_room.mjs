#!/usr/bin/env node
// A scene as a recorded room, for replay_rooms.mjs: node ts_harness/scene_room.mjs <scene.json> <out.room> [--seed N] [--count 3] [--at 5,90] [--ids N] [--bundle <file>]
// TS plays the scene with all systems, whatever slice it is of, by its records alone (a puppet stands still), and gives its digest of every tick
// and what a late joiner gets, in the bytes of the game's own codec: at `--count` ticks drawn from the seed and the scene's name, or `--at` these.
// Ticks are those of the room's clock: the scene's genesis is 1, and 0 of one that is `fresh` (scene_world.mjs unstepped).
// --at ships: right after the first input of each kind that brings a ship, takes one away or changes one (`changes`), and right before it.
// --at flying: at each moment of flying.mjs that the scene has (a shot launched, about to hit, its firer gone ...), one of the ticks that have it, drawn from the seed; `moments` in the room says which.
//   TS plays the scene once more for that, first.
// --at births: `--count` of the ticks in which a ship comes by itself (from a bay, a fleet, the traffic), and as many in which a shot, a beam or a blast does; drawn from the seed.
// --ids N: at the first of these ticks the room's count of ids goes back to N, or to right behind the last id that no ship has (what no server sends:
// systems/limits.rs): as if the room had been opened anew and all its ships brought there. Whatever it then makes may take the id of a ship that is here.
// --bundle: the first of them as the engine is given it, too.
// --parts <file>, in place of the room: what the scene ever has in it (room_parts.mjs), for load_coverage.mjs: {ticks: [[tick, parts at its end], ...]}, of
// every tick with a part that no tick before it had, and `known`: every component that a snapshot can have, and what its codec knows.
import './own_checkout.mjs';
import fs from 'node:fs';
import path from 'node:path';
import v8 from 'node:v8';

const args = process.argv.slice(2), option = (name, or) => { const i = args.indexOf(name); return i < 0 ? or : args.splice(i, 2)[1]; };
const SEED = Number(option('--seed', 1)), COUNT = Number(option('--count', 3)), WHEN = option('--at'), AT = ['ships', 'flying', 'births'].includes(WHEN) ? [] : WHEN?.split(',').map(Number), BUNDLE = option('--bundle'), IDS = option('--ids'), PARTS = option('--parts'), [FILE, OUT] = args;
if (!(OUT ?? PARTS) || args.length > 2) { console.error('usage: scene_room.mjs <scene.json> <out.room> [--seed N] [--count N] [--at ticks] [--bundle file]'); process.exit(2); }
const say = console.log;
console.log = console.warn = console.info = console.debug = () => { };
const { hashSimulationState } = await import('nova/dist/src/nova_plugin/simulation_digest.js');
const { applyInputRecords } = await import('nova/dist/src/communication/simulation_input.js');
const { SnapshotPoliciesResource, wireSnapshotWorld } = await import('nova_ecs/plugins/snapshot_plugin');
const { IdFactoryResource } = await import('nova/dist/src/nova_plugin/core/index.js');
const { TimeResource } = await import('nova_ecs/plugins/time_plugin');
const { stellarTakesDemands } = await import('nova/dist/src/nova_plugin/travel/index.js');
const { buildSceneWorld, copyOf, makeBundle, planetsOf, SLICES, unstepped, writeBundle } = await import('./scene_world.mjs');
const { crossed } = await import('./wire_baseline.mjs');
const { withoutDropped } = await import('./dropped.mjs');
const { dataMark } = await import('./room_world.mjs');
const { readScene } = await import('./visitors.mjs');
const { recordInputs } = await import('./record_inputs.mjs');
const { encodeMissionInputs, stageInputShips } = await import('./missions_scene.mjs');
const { stageRecords } = await import('./player_scene.mjs');
const { fieldsOf, kindsOf, knownTo, partsOf, partsOfSnapshot } = await import('./room_parts.mjs');

/** A number in [0, 1), of the seed, the name and `k`. */
function draw(name, k) {
    let h = 2166136261 ^ SEED;
    for (const c of `${name} ${k}`) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
    h = Math.imul(h ^ h >>> 15, 0x2c1b3c6d);
    return ((h ^ h >>> 13) >>> 0) / 2 ** 32;
}

/** The shïps that a scene's own spawner may bring: those a joiner has staged by the tables of the system. */
const shipsOf = spawner => [...new Set([...(spawner?.entries ?? []).flatMap(e => [...(e.dude?.ships ?? []).map(s => s.id), ...e.fleet ? [e.fleet.leadShip, ...(e.fleet.escorts ?? []).map(s => s.id)] : []]), ...(spawner?.persEntries ?? []).map(p => p.ship)])].sort();
const scene = readScene(FILE), name = path.basename(FILE, '.json');
// (The option writes into PlanetData, which crosses by its id: into the data with it.)
for (const [planet, gravity] of Object.entries(scene.gravity ?? {})) { const id = planet.replace(/^planet /, ''), p = (scene.patches ??= {}).Planet ??= {}; p[id] = { ...p[id], gravity }; }
delete scene.gravity;
// (Nor would a joiner know of a defence fleet that the scene alone has.)
for (const [id, defense] of Object.entries(scene.stellarDefense ?? {})) { const p = (scene.patches ??= {}).Planet ??= {}; p[id] = { ...p[id], defense }; }
scene.slice = 'missions';
scene.players ??= [];
// (Without those inputs that TS too must not be given: dropped.mjs.)
const inputs = withoutDropped(await encodeMissionInputs(scene, await recordInputs(structuredClone(scene))));
// (Nor does TS give a stellar that takes no demands a fleet, whatever its data have: a joiner has none there, so nobody has.)
if (scene.stellarDefense) {
    const { gameData } = await buildSceneWorld({ ...structuredClone(scene), ships: [], players: [], npcs: [], spawner: undefined, defenseFleets: undefined, stellarDefense: undefined });
    for (const id of Object.keys(scene.stellarDefense)) if (!stellarTakesDemands(await gameData.data.Planet.get(id))) delete scene.stellarDefense[id];
}
async function build(data) {
    const { world, gameData } = await buildSceneWorld(structuredClone(scene), 'full', [], data);
    await stageRecords(world, inputs);
    await stageInputShips(scene, world, gameData, inputs);
    return { world, gameData };
}
const { world, gameData } = await build();
// (A record of tick index t is applied in the step from t + 1 to t + 2, where the room begins at 1.)
const B = unstepped(scene) ? 0 : 1, records = (inputs.records ?? []).map(r => ({ ...r, tick: r.tick + B + 1 })), end = inputs.frames.length + B, hashes = {}, baselines = [];
const ticks = new Set(PARTS ? [] : AT ?? []);
// (`--count` of them that differ: two draws may give one tick, and then no two joiners could be compared. A short scene has no more than it has.)
if (!PARTS && !AT) for (let k = 0; ticks.size < Math.min(COUNT, end - B); k++) ticks.add(B + Math.floor(draw(name, k) * (end - B)));
/** What an input does to ships: its kind, and which of these it carries; undefined if it does nothing to them. */
function changes(input) {
    const has = (v, k) => typeof v === 'object' && v !== null && (k in v && (typeof v[k] !== 'object' || v[k] !== null && Object.keys(v[k]).length > 0) || Object.values(v).some(x => has(x, k)));
    const carries = input.kind === 'addEntity' ? [] : ['shipChange', 'ships', 'outfitsDelta'].filter(k => has(input, k));
    return carries.length || ['addEntity', 'removeEntity', 'removePeer', 'captureShip', 'escortAction', 'refundFighter'].includes(input.kind) ? [input.kind, ...carries].join('+') : undefined;
}
if (WHEN === 'ships' && !PARTS) {
    const met = new Set();
    for (const r of records) for (const what of r.inputs.map(changes)) if (what && !met.has(what) && r.tick <= end) { met.add(what); for (const t of [r.tick - 1, r.tick]) if (t >= B && t < end) ticks.add(t); }
    say(`${name}: ${[...met].join(', ') || 'no ship comes, goes or changes by an input'}`);
}
/** The world after its next tick, with the records of that. */
function goOn(world) {
    const now = records.filter(r => r.tick === world.resources.get(TimeResource).frame + 1);
    if (now.length) applyInputRecords(world, structuredClone(now));
    world.step();
}
const frame = () => world.resources.get(TimeResource).frame;
/** tick -> which moments of flying.mjs it was taken for. */
const moments = {};
if (WHEN === 'flying' && !PARTS) {
    const { MOMENTS, Moments } = await import('./flying.mjs'), { world: first } = await build(gameData), at = new Map();
    const watch = new Moments(first, (t, what) => { if (t >= B && t < end) at.set(what, (at.get(what) ?? new Set()).add(t)); });
    for (let t = B; t < end; t++) { watch.look(t); goOn(first); }
    for (const what of at.keys()) if (!MOMENTS.includes(what)) throw new Error(`flying.mjs says ${what}, which is none of MOMENTS`);
    // (The rare ones first; a tick that is taken already will do for the others.)
    for (const [what, there] of [...at].sort((a, b) => a[1].size - b[1].size)) {
        const l = [...there], t = l.find(t => ticks.has(t)) ?? l[Math.floor(draw(`${name} ${what}`, 0) * l.length)];
        ticks.add(t);
        (moments[t] ??= []).push(what);
    }
}
if (WHEN === 'births' && !PARTS) {
    const { world: first } = await build(gameData), ships = [], others = [];
    let before = new Set(first.entities.keys());
    for (let t = B; t < end; t++) {
        const born = [...first.entities].filter(([u]) => !before.has(u)), ship = born.some(([, e]) => [...e.components.keys()].some(c => c.name === 'Ship'));
        if (born.length && t > B) (ship ? ships : others).push(t);
        before = new Set(first.entities.keys());
        goOn(first);
    }
    for (const [what, l] of [['ship', ships], ['other', others]]) for (let k = 0; k < COUNT && l.length; k++) ticks.add(l[Math.floor(draw(`${name} born ${what}`, k) * l.length)]);
}
if (frame() !== B) throw new Error(`the scene starts at tick ${frame()}`);
// (A puppet is no ship that TS makes: it has neither NpcComponent nor ControlledBy.)
const spobs = PARTS ? await planetsOf(world, gameData) : undefined;
// (What is born in a tick lacks what the next one gives it: so that one is looked at too.)
let again = false;
const had = new Set(), puppets = new Set(scene.ships.map(s => s.uuid)), seen = new Set(), news = [];
/** (To send a room takes long, so only one that has an entity unlike all before.) */
function lookFor(t) {
    const after = again;
    let odd = again;
    again = false;
    for (const [uuid, e] of world.entities) {
        if (puppets.has(uuid)) continue;
        const c = Object.fromEntries([...e.components].map(([k, v]) => [k.name, v])), looks = `${kindsOf(uuid, c, spobs)}|${partsOf(c)}|${fieldsOf(c)}`;
        if (!seen.has(looks)) { seen.add(looks); odd = true; }
    }
    if (!odd) return;
    const snapshot = crossed(wireSnapshotWorld(world), t), here = partsOfSnapshot([{ uuid: 'singleton', components: snapshot.singleton }, ...snapshot.entities].filter(e => !puppets.has(e.uuid)), spobs);
    const fresh = [...here].some(p => !had.has(p));
    if (fresh || after) { news.push([t, [...here]]); again = fresh; for (const p of here) had.add(p); }
}
for (;;) {
    const t = frame();
    if (PARTS) lookFor(t);
    if (ticks.has(t)) {
        if (IDS !== undefined && !baselines.length) {
            const others = [...world.entities.keys()].map(u => u.match(/:(?!npc:|bay:)([A-Za-z]+):(\d+)$/)).filter(m => m && !m.input.includes(':bay:')).map(m => Number(m[2]) + 1);
            world.resources.get(IdFactoryResource).setState(Math.min(world.resources.get(IdFactoryResource).getState(), Math.max(Number(IDS), ...others)));
        }
        const snapshot = crossed(wireSnapshotWorld(world), t);
        baselines.push({ tick: t, snapshot: v8.serialize(snapshot) });
        if (BUNDLE && baselines.length === 1) {
            const bundle = copyOf(await makeBundle(scene, world, gameData, structuredClone(inputs), await stageInputShips(scene, world, gameData, structuredClone(inputs)), { baseline: { tick: t, ...snapshot } }));
            bundle.systemOrder = bundle.systemOrder.filter(s => SLICES.missions.includes(s));
            writeBundle(BUNDLE, bundle);
        }
    }
    if (t > B && !PARTS) hashes[t] = hashSimulationState(world).hash;
    if (t === end) break;
    goOn(world);
}
const lost = [...world.resources.get(SnapshotPoliciesResource).unhandledWire];
if (lost.length) throw new Error(`the wire has no way for ${lost.join(', ')}`);
if (PARTS) {
    const { componentKinds } = await import('./digest.mjs');
    const shapes = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, '../crates/sim/src/snapshot_shapes.json'))), codecs = [...componentKinds(world).values()];
    const fields = v => v.all ? v.all.flatMap(fields) : Object.keys({ ...v.has, ...v.may });
    fs.writeFileSync(PARTS, JSON.stringify({ ticks: news, known: [...new Set([...codecs.flatMap(k => [k.name, ...knownTo(k.name, k.codec)]),
        ...Object.entries(shapes).flatMap(([name, v]) => [name, ...fields(v).map(f => `.${name}.${f}`)])])].sort() }));
}
else fs.writeFileSync(OUT, v8.serialize({ label: 'scene', scene: name, ...(process.env.NOVA_LOCAL_DATA ? { set: process.env.NOVA_LOCAL_DATA } : {}), data: await dataMark(gameData, scene.system), tables: shipsOf(scene.spawner), room: scene.system, endTick: end, records, hashes, baselines, moments, refusals: [], patches: scene.patches,
    // (What TS leaves out as well, and does not always say: dropped.mjs.)
    // (`input` counts those before it that are taken out of the record.)
    left_out: (inputs.dropped ?? []).filter(d => d.ts).map(d => ({ ...d, tick: d.tick + B + 1,
        input: d.input - inputs.dropped.filter(o => !o.ts && o.tick === d.tick && o.peer === d.peer && o.seq === d.seq && o.input < d.input).length })) }));
say(`${name}: ${end} ticks, baselines of ${baselines.map(b => b.tick).join(', ')}`);
process.exit(0);
