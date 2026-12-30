#!/usr/bin/env node
// What a TS baseline does not carry (DESIGN_BASELINE.md): a room that kept running against a joiner, in TS alone.
//   node rust/ts_harness/joiner_state.mjs [--baselines N] [--ticks N] [--plant <component>] <room files of record_rooms.mjs, or scenes...>
//
// The room is played from its log to a baseline's tick. A second world is made from that baseline as a late joiner makes its own
// (the bytes of the game's codec, loadWireSnapshotGameData, restoreWireWorldSnapshot). Then EVERY component and resource of the two is compared, hashed or
// not, and the order in which systems go over the entities: at once, a tick later, and after --ticks
// ticks of the same log. --plant leaves a component out of the baselines, which must show.
// A scene (rust/scenes/*.json) has the rare states that play seldom has: a baseline every 7 ticks is compared at once, --baselines of
// them are played on, and so is one in which something differs (five for each thing), the digest compared at every tick. A line for each thing that differs, with an example, and in how many of its cases the digest differed.
import './own_checkout.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import v8 from 'node:v8';
import { spawnSync } from 'node:child_process';

const args = process.argv.slice(2);
const option = (name, otherwise) => { const i = args.indexOf(name); return i < 0 ? otherwise : Number(args.splice(i, 2)[1]); };
const plant = args.indexOf('--plant'), PLANT = plant < 0 ? undefined : args.splice(plant, 2)[1];
const BASELINES = option('--baselines', 2), TICKS = option('--ticks', 300);

const { makeSystem } = await import('nova/dist/src/nova_plugin/make_system.js');
const { deriveEntityComponents } = await import('nova/dist/src/nova_plugin/core/entity_factory.js');
const { loadWireSnapshotGameData } = await import('nova/dist/src/nova_plugin/spawn/index.js');
const { hashSimulationState } = await import('nova/dist/src/nova_plugin/simulation_digest.js');
const { applyInputRecords, loadInputRecordsGameData } = await import('nova/dist/src/communication/simulation_input.js');
const { restoreWireWorldSnapshot, SnapshotPoliciesResource, wireSnapshotWorld } = await import('nova_ecs/plugins/snapshot_plugin');
const { SerializerResource } = await import('nova_ecs/plugins/serializer_plugin');
const { TimeResource } = await import('nova_ecs/plugins/time_plugin');
const { applyInputs, buildSceneWorld, sceneGameData } = await import('./scene_world.mjs');
const { applyPlayerRecords, loadPlayerData, recordsByTick, stageRecords } = await import('./player_scene.mjs');
const { stageInputShips } = await import('./missions_scene.mjs');
const { liveWireCodec, WireMessageType } = await import('nova/dist/src/communication/wire_schemas.js');
const { decodeWireOrThrow } = await import('nova/dist/src/communication/wire_codec.js');
const { MessageType } = await import('nova/dist/src/communication/communicator_message.js');
const say = console.log;
console.log = console.warn = console.error = console.info = console.debug = () => { };

const frame = world => world.resources.get(TimeResource).frame;
/** Every place where two values differ, [{at, a, b}]; at most `MOST` of a value. */
const MOST = 40;
function unlike(a, b, at = '', out = [], seen = new Map()) {
    const add = (a, b, where = at) => { if (out.length < MOST) out.push({ at: where, a, b }); return out; };
    if (Object.is(a, b) || out.length >= MOST) return out;
    if (typeof a !== typeof b || a === null || b === null || typeof a !== 'object') return typeof a === 'function' && typeof b === 'function' ? out : add(show(a), show(b));
    if (seen.get(a) === b) return out;
    seen.set(a, b);
    if (a instanceof Map && b instanceof Map) {
        const [ka, kb] = [[...a.keys()], [...b.keys()]];
        for (const k of ka) if (!b.has(k)) add(show(k), 'no such key', `${at}{key}`);
        for (const k of kb) if (!a.has(k)) add('no such key', show(k), `${at}{key}`);
        const both = ka.filter(k => b.has(k));
        for (const k of both) unlike(a.get(k), b.get(k), `${at}{}`, out, seen);
        const other = kb.filter(k => a.has(k));
        return both.every((k, i) => Object.is(k, other[i])) ? out : add(show(both), show(other), `${at}{order}`);
    }
    if (a instanceof Set && b instanceof Set) {
        const [va, vb] = [[...a], [...b]];
        if (va.length !== vb.length) return add(show(va), show(vb), `${at}{size}`);
        for (const [i, v] of va.entries()) unlike(v, vb[i], `${at}{}`, out, seen);
        return out;
    }
    if (Array.isArray(a) && Array.isArray(b) && a.length !== b.length) return add(show(a), show(b), `${at}.length`);
    for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) {
        const to = Array.isArray(a) ? `${at}[]` : `${at}.${k}`;
        if (k in a !== k in b) { if ((k in a ? a : b)[k] !== undefined) add(k in a ? show(a[k]) : 'absent', k in b ? show(b[k]) : 'absent', to); } else unlike(a[k], b[k], to, out, seen);
    }
    return out;
}
/** What may differ, and why that is nothing. Anything else is told. */
const HARMLESS = [
    [/^(Shield|Armor|Fuel|Ionization)\.(wrapped\w+\.changed|lastSent)/, 'whether a delta was sent since: for the display, nothing in a step reads it'],
    [/^(HitboxHullComponent|HurtboxHullComponent|ProjectileBlastHull)[.{]/, 'the pose of a hull: each step sets it from the movement before anything collides'],
    [/^resource (Entities|GetWorld|SingletonEntity|ControlsObservable|Controls|Keyboard|WallClockAnchor|Platform|Stats|InputRefusal)\b/, 'the machinery of this one world'],
    [/_derivedVersion|_structVersion|_derivedWorld|insertionOrder|_version/, 'counters of the caches'],
];
const show = v => { try { return (typeof v === 'object' && v !== null ? JSON.stringify(v instanceof Map || v instanceof Set ? [...v] : v) : Object.is(v, -0) ? '-0' : String(v)).slice(0, 90); } catch { return '?'; } };

const kindOf = e => { const n = new Set([...e.components.keys()].map(c => c.name)); return n.has('ControlledBy') ? 'pilot' : n.has('Ship') ? 'ship' : n.has('ProjectileDataComponent') || n.has('ProjectileData') ? 'projectile' : n.has('BeamState') ? 'beam' : n.has('AsteroidComponent') ? 'asteroid' : n.has('Planet') ? 'stellar' : 'other'; };
const found = new Map();
const harmless = new Map();
function note(when, what, detail, seenByDigest, room, tick) {
    const why = HARMLESS.find(([x]) => x.test(what));
    if (why) { harmless.set(why[1], (harmless.get(why[1]) ?? 0) + 1); return; }
    const key = `${when} | ${what}`;
    const f = found.get(key) ?? { rooms: new Set(), times: 0, digest: 0, example: { ...detail, room, tick } };
    f.rooms.add(`${room}@${tick}`); f.times++; f.digest += seenByDigest;
    found.set(key, f);
}
function compare(when, live, joiner, room, tick) {
    const digest = hashSimulationState(live).hash !== hashSimulationState(joiner).hash;
    const told = new Set(), n = (what, d) => { if (!HARMLESS.some(([x]) => x.test(what))) told.add(what); note(when, what, d, digest, room, tick); };
    if (digest) n('THE DIGEST', {});
    const serializer = live.resources.get(SerializerResource), hashed = c => serializer.hasComponent(c) ? 'hashed' : 'not hashed';
    const [ka, kb] = [[...live.entities.keys()], [...joiner.entities.keys()]];
    for (const k of ka) if (!joiner.entities.has(k)) n('an entity of the room alone', { at: k });
    for (const k of kb) if (!live.entities.has(k)) n('an entity of the joiner alone', { at: k });
    if (ka.filter(k => k !== 'singleton').some((k, i) => k !== kb.filter(x => x !== 'singleton')[i])) n('the order of the entities', {});
    for (const [uuid, e] of live.entities) {
        const j = joiner.entities.get(uuid);
        if (!j) continue;
        if (e.name !== j.name) n('the name of an entity', { a: String(e.name), b: String(j.name) });
        const kind = uuid === 'singleton' ? 'singleton' : kindOf(e);
        for (const [c, v] of e.components) {
            if (!j.components.has(c)) { n(`${c.name} (${hashed(c)}) of a ${kind}: the room alone`, { a: show(v) }); continue; }
            for (const d of unlike(v, j.components.get(c))) n(`${c.name}${d.at} (${hashed(c)}) of a ${kind}`, d);
        }
        for (const [c, v] of j.components) if (!e.components.has(c)) n(`${c.name} (${hashed(c)}) of a ${kind}: the joiner alone`, { b: show(v) });
    }
    for (const [r, v] of live.resources) {
        if (/GameData|Serializer|SnapshotPolicies|Derivers|Communicator|Multiplayer/.test(r.name ?? '')) continue;
        if (!joiner.resources.has(r)) { n(`resource ${r.name}: the room alone`, { a: show(v) }); continue; }
        if (HARMLESS.some(([x]) => x.test(`resource ${r.name}`))) continue;
        for (const d of unlike(v, joiner.resources.get(r))) {
            if (r.name === 'Random' && Number(d.a) >>> 0 === Number(d.b) >>> 0) continue; // (the same 32 bits, with and without a sign)
            n(`resource ${r.name}${d.at}`, d);
        }
    }
    // A query gives its entities by `insertionOrder` (query_cache.ts), whatever their place in the world's map.
    const inOrder = w => [...w.entities.values()].filter(e => e.uuid !== 'singleton' && live.entities.has(e.uuid) && joiner.entities.has(e.uuid)).sort((x, y) => x.insertionOrder - y.insertionOrder).map(e => e.uuid);
    const [oa, ob] = [inOrder(live), inOrder(joiner)], at = oa.findIndex((u, i) => u !== ob[i]);
    if (at >= 0) n('the order in which systems go over the entities', { a: show(oa.slice(at, at + 3)), b: show(ob.slice(at, at + 3)) });
    return told;
}

/** A baseline as the joiner has it: over the wire, in the bytes of the game's own codec. (PLANT: without that component.) */
function crossed(snapshot, tick) {
    if (PLANT) for (const e of snapshot.entities) e.components = e.components.filter(([c]) => c !== PLANT);
    const codec = liveWireCodec(), rollback = { kind: 'catchUp', tick, settled: tick, records: [], baseline: { tick, snapshot } };
    const said = WireMessageType.encode({ message: { type: MessageType.message, message: { room: 'x', message: { rollback } } } });
    return decodeWireOrThrow(codec, WireMessageType, codec.encode(said)).message.message.message.rollback.baseline.snapshot;
}

async function sceneRun(file) {
    const scene = JSON.parse(fs.readFileSync(file, 'utf8'));
    // (The option writes into PlanetData, which crosses by reference: a joiner has the data's. So into the data with it.)
    for (const [planet, gravity] of Object.entries(scene.gravity ?? {})) { const id = planet.replace(/^planet /, ''), p = (scene.patches ??= {}).Planet ??= {}; p[id] = { ...p[id], gravity }; }
    delete scene.gravity;
    const name = path.basename(file, '.json'), to = path.join(os.tmpdir(), `joiner_${process.pid}_${name}.json`);
    const made = spawnSync(process.execPath, [path.join(import.meta.dirname, 'record_inputs.mjs'), file, to], { encoding: 'utf8' });
    if (made.status !== 0) throw new Error(`record_inputs: ${made.stderr.slice(-300)}`);
    const inputs = JSON.parse(fs.readFileSync(to, 'utf8')), records = recordsByTick(inputs), n = inputs.frames.length;
    fs.rmSync(to);
    const make = async () => {
        const { world, gameData } = await buildSceneWorld(scene, 'full', []);
        await stageRecords(world, inputs);
        await stageInputShips(scene, world, gameData, inputs);
        return world;
    };
    const live = await make(), joiner = await make(), later = [], followed = new Map();
    const step = (w, t) => { applyInputs(w, scene, inputs.frames[t]); applyPlayerRecords(w, records, t); w.step(); };
    const from = new Set(Array.from({ length: BASELINES }, (_, i) => 7 * Math.floor((i + 0.5) * n / BASELINES / 7)));
    for (let t = 0; t <= n; t++) {
        if (t && t % 7 === 0) {
            const wire = v8.serialize(crossed(wireSnapshotWorld(live), frame(live)));
            for (const c of live.resources.get(SnapshotPoliciesResource).unhandledWire) note('at once', `${c}: the wire has no way for it`, {}, false, name, t);
            const join = w => restoreWireWorldSnapshot(w, v8.deserialize(wire), deriveEntityComponents);
            join(joiner);
            const told = [...compare('at once', live, joiner, name, t)].filter(w => (followed.get(w) ?? 0) < 5);
            for (const w of told) followed.set(w, (followed.get(w) ?? 0) + 1);
            note('compared', 'baselines of scenes, at once', {}, false, name, t);
            if (from.has(t) || told.length) { const w = await make(); join(w); later.push({ w, at: t, told }); }
        }
        if (t === n) break;
        step(live, t);
        for (const l of later) {
            if (l.done || t < l.at) continue;
            step(l.w, t);
            if (l.split === undefined && hashSimulationState(live).hash !== hashSimulationState(l.w).hash) {
                l.split = t + 1;
                note('THE DIGESTS PART', l.told.join(' + ') || 'nothing was seen before', { after: `${t + 1 - l.at} ticks` }, true, name, l.at);
            }
            if (t + 1 === l.at + 1) compare('1 tick later', live, l.w, name, l.at);
            else if (t + 1 === Math.min(n, l.at + TICKS)) { compare('later', live, l.w, name, l.at); note('compared', 'baselines of scenes, played on', {}, false, name, l.at); l.done = true; }
        }
    }
}

const sets = new Map();
for (const file of args) {
    if (file.endsWith('.json')) {
        try { await sceneRun(file); } catch (e) { note('NOT RUN', `${path.basename(file)}: ${String(e.message).slice(0, 200)}`, {}, false, file, 0); }
        continue;
    }
    const room = v8.deserialize(fs.readFileSync(file)), name = path.basename(file, '.room');
    if (!room.room.includes(':')) room.room = 'nova:128';
    const key = JSON.stringify(room.patches ?? null);
    if (!sets.has(key)) { const g = await sceneGameData({ slice: 'missions', patches: room.patches }); await loadPlayerData(g); sets.set(key, g); }
    const by = new Map();
    for (const r of room.records) by.set(r.tick, [...by.get(r.tick) ?? [], r]);
    const step = w => { const r = by.get(frame(w) + 1); if (r) applyInputRecords(w, structuredClone(r)); w.step(); };
    const all = room.baselines.filter(b => b.tick < room.endTick), some = all.filter((_, i) => i % Math.max(1, Math.floor(all.length / BASELINES)) === 0).slice(-BASELINES);
    for (const { tick, snapshot } of some) {
        const live = await makeSystem(room.room, sets.get(key), 'node'), joiner = await makeSystem(room.room, sets.get(key), 'node');
        // (A joiner is given, and stages, only what comes behind its baseline.)
        await loadInputRecordsGameData(live, structuredClone(room.records));
        await loadInputRecordsGameData(joiner, structuredClone(room.records.filter(r => r.tick > tick)));
        while (frame(live) < tick) step(live);
        const wire = crossed(v8.deserialize(snapshot), tick);
        await loadWireSnapshotGameData(joiner, wire);
        restoreWireWorldSnapshot(joiner, wire, deriveEntityComponents);
        for (const c of live.resources.get(SnapshotPoliciesResource).unhandledWire) note('at once', `${c}: the wire has no way for it`, {}, false, name, tick);
        compare('at once', live, joiner, name, tick);
        step(live); step(joiner);
        compare('1 tick later', live, joiner, name, tick);
        let split;
        while (frame(live) < Math.min(tick + TICKS, room.endTick)) {
            step(live); step(joiner);
            if (split === undefined && frame(live) % 10 === 0 && hashSimulationState(live).hash !== hashSimulationState(joiner).hash) split = frame(live);
        }
        if (split !== undefined) note('later', `the digest parts, first seen ${split - tick} ticks after`, {}, true, name, tick);
        compare('later', live, joiner, name, tick);
        note('compared', 'baselines', {}, false, name, tick);
    }
}
for (const [k, f] of [...found].sort()) say(JSON.stringify({ what: k, starts: f.rooms.size, times: f.times, digest: f.digest, example: f.example }));
for (const [why, times] of harmless) say(JSON.stringify({ harmless: why, times }));
process.exit(0);
