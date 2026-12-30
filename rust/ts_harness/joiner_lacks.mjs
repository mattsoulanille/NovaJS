#!/usr/bin/env node
// What a late joiner of TS lacks and its server has: node ts_harness/joiner_lacks.mjs <out.jsonl> <file.room>... (scene_room.mjs or a recording)
// A joiner whose caches are cold (nothing is in them but what TS itself stages) is made from each baseline of the room and plays on by the records.
// Told of each: every read of a cache that missed though the data have it, with the tick and who asked, and the first tick whose digest is not the server's.
// A miss stays one: what it sets loading in the background never lands here, on a real joiner some ticks later. (`recover`, as in production; the default of development throws.)
// If the room has a baseline of that very tick, it is also told what is unlike in it: [entity, component, the server's, the joiner's].
// --stage shots,bays,started: these are staged by hand, to see whether what they lack is all that is wrong: the wëap of every shot, the bay's of every fighter,
// the ships that a set string's mission starts with.
// Not seen: what no room here reads, and what a scene's own data hide (BY_HAND of replay_rooms.mjs; the tables of its spawner are staged here too).
import './own_checkout.mjs';
import fs from 'node:fs';
import path from 'node:path';
import v8 from 'node:v8';

const args = process.argv.slice(2), i = args.indexOf('--stage'), STAGE = i < 0 ? [] : args.splice(i, 2)[1].split(','), [OUT, ...FILES] = args, say = console.log;
if (!FILES.length) { console.error('usage: joiner_lacks.mjs <out.jsonl> <file.room>...'); process.exit(2); }
console.log = console.warn = console.error = console.info = console.debug = () => { };
const { makeSystem } = await import('nova/dist/src/nova_plugin/make_system.js');
const { deriveEntityComponents } = await import('nova/dist/src/nova_plugin/core/entity_factory.js');
const { loadWireSnapshotGameData } = await import('nova/dist/src/nova_plugin/spawn/index.js');
const { loadEntityGameData, loadShipGameData, loadWeaponsGameData } = await import('nova/dist/src/nova_plugin/spawn/entity_data_loader.js');
const { WeaponEntries } = await import('nova/dist/src/nova_plugin/combat/index.js');
const { CacheMissPolicyResource } = await import('nova/dist/src/nova_plugin/core/index.js');
const { hashSimulationState } = await import('nova/dist/src/nova_plugin/simulation_digest.js');
const { applyInputRecords, loadInputRecordsGameData } = await import('nova/dist/src/communication/simulation_input.js');
const { SerializerResource } = await import('nova_ecs/plugins/serializer_plugin');
const { restoreWireWorldSnapshot, wireSnapshotWorld } = await import('nova_ecs/plugins/snapshot_plugin');
const { TimeResource } = await import('nova_ecs/plugins/time_plugin');
const { Gettable } = await import('novadatainterface/gettable');
const { sceneGameData } = await import('./scene_world.mjs');
const { crossed } = await import('./wire_baseline.mjs');

const frame = world => world.resources.get(TimeResource).frame;
/** The same data behind new caches; `miss(table, id)` of each read that finds nothing. */
function cold(source, miss) {
    const data = {};
    for (const [type, table] of Object.entries(source.data)) {
        const own = data[type] = new Gettable(id => table.get(id), () => { });
        spy(own, id => miss(type, id));
    }
    return { ...source, ids: source.ids, data };
}
function spy(table, miss) {
    const read = table.getCached.bind(table);
    table.getCached = id => { const v = read(id); if (v === undefined) miss(id); return v; };
}
/** Who asked, by the innermost places of the plugin. */
const asker = () => new Error().stack.split('\n').filter(l => /nova_plugin/.test(l)).slice(0, 2).map(l => l.replace(/^ *at (?:(\S+) )?.*\/nova_plugin\/(.+?)\.js:\d+:\d+\)?$/, '$1 ($2)')).join(' < ');

/** What is unlike in two snapshots. */
function between(a, b) {
    const say = v => v === undefined ? 'none' : JSON.stringify(v).slice(0, 300), of = s => new Map([{ uuid: 'singleton', components: s.singleton }, ...s.entities].map(e => [e.uuid, new Map(e.components.map(c => [c[0], c[1]]))])), [x, y] = [of(a), of(b)], out = [];
    for (const uuid of new Set([...x.keys(), ...y.keys()])) {
        const [p, q] = [x.get(uuid), y.get(uuid)];
        if (!p || !q) out.push([uuid, 'the entity', p ? 'there' : 'none', q ? 'there' : 'none']);
        else for (const c of new Set([...p.keys(), ...q.keys()])) if (say(p.get(c)) !== say(q.get(c)) || p.has(c) !== q.has(c)) out.push([uuid, c, say(p.get(c)), say(q.get(c))]);
    }
    return out;
}

fs.rmSync(OUT, { force: true });
for (const file of FILES) {
    const room = v8.deserialize(fs.readFileSync(file));
    if (!room.room.includes(':')) room.room = 'nova:128';
    const source = await sceneGameData({ slice: 'missions', patches: room.patches });
    for (const start of room.baselines.filter(b => b.tick < room.endTick)) {
        const lacks = new Map();
        let at = 'at the restore';
        const miss = (table, id) => { const k = `${table} ${id}`; if (!lacks.has(k)) lacks.set(k, { table, id, at, who: asker() }); };
        let on = false;
        const data = cold(source, (t, id) => { if (on) miss(t, id); });
        const world = await makeSystem(room.room, data, 'node');
        world.resources.set(CacheMissPolicyResource, 'recover');
        spy(world.resources.get(WeaponEntries), id => { if (on) miss('WeaponEntries', id); });
        const snapshot = v8.deserialize(start.snapshot), wëaps = new Set();
        for (const id of room.tables ?? []) await loadShipGameData(data, id, wëaps);
        await loadWeaponsGameData(world, wëaps);
        await loadWireSnapshotGameData(world, snapshot);
        const records = room.records.filter(r => r.tick > start.tick);
        await loadInputRecordsGameData(world, structuredClone(records));
        const all = name => snapshot.entities.flatMap(e => e.components.filter(c => c[0] === name).map(c => c[1]));
        if (STAGE.includes('shots')) await loadWeaponsGameData(world, new Set(all('ProjectileData').map(p => p.id)));
        if (STAGE.includes('bays')) await loadWeaponsGameData(world, new Set(all('BayFighterComponent').map(b => b.bayWeaponId)));
        if (STAGE.includes('started')) for (const ship of records.flatMap(r => r.inputs).flatMap(x => Object.values(x).flatMap(v => v?.startedMissionShips ?? []))) {
            const e = world.resources.get(SerializerResource).decode(structuredClone(ship.entity));
            if (e._tag === 'Right') await loadEntityGameData(world, e.right);
        }
        on = true;
        restoreWireWorldSnapshot(world, snapshot, deriveEntityComponents);
        let differs, threw, unlike;
        try {
            while (frame(world) < room.endTick) {
                at = frame(world) + 1;
                const now = records.filter(r => r.tick === at);
                if (now.length) applyInputRecords(world, structuredClone(now));
                world.step();
                if (room.hashes[at] !== undefined && hashSimulationState(world).hash !== room.hashes[at]) {
                    differs = at;
                    const b = room.baselines.find(b => b.tick === at);
                    if (b) unlike = between(v8.deserialize(b.snapshot), crossed(wireSnapshotWorld(world), at));
                    break;
                }
            }
        } catch (e) { threw = `${at}: ${e.message}`.slice(0, 200); }
        on = false;
        const real = [];
        for (const l of lacks.values()) {
            const table = source.data[l.table === 'WeaponEntries' ? 'Weapon' : l.table];
            if (await table.get(l.id).then(() => true, () => false)) real.push(l);
        }
        fs.appendFileSync(OUT, JSON.stringify({ room: path.basename(file, '.room'), from: start.tick, differs, unlike, threw, lacks: real }) + '\n');
    }
}
say(`${OUT}: done`);
process.exit(0);
