#!/usr/bin/env node
// TypeScript's word on a room, tick by tick, for kept_rooms.mjs:
//   node ts_harness/kept_ref.mjs <scene.json> <out dir>                     (bundle.json, inputs.json, ref.v8)
//   node ts_harness/kept_ref.mjs --room <recording> <base> <out dir>        (a joiner: <base>.start/.bundle.json/.inputs.json of replay_rooms.mjs --keep)
//   ... --show <tick> [<uuid>]    prints what the display must hold then, in place of all that
// ref.v8: per tick the digest, what a display that starts NOW is told (a new DeltaFrameEncoder each tick, so nothing depends on a history), and the events
// of that tick. Entities in the world's order: [uuid, hash of its name and components].
import './own_checkout.mjs';
import fs from 'node:fs';
import path from 'node:path';
import v8 from 'node:v8';
import { createHash } from 'node:crypto';
import { applyInputs, buildSceneWorld, makeBundle, writeBundle } from './scene_world.mjs';
import { readScene } from './visitors.mjs';
import { recordInputs } from './record_inputs.mjs';
import { encodeMissionInputs, stageInputShips } from './missions_scene.mjs';
import { applyPlayerRecords, recordsByTick, stageRecords } from './player_scene.mjs';
import { withoutDropped } from './dropped.mjs';
import { DeltaFrameEncoder } from 'nova/dist/src/communication/simulation_frame.js';
import { getRegisteredSimulationBridgeEvents } from 'nova/dist/src/communication/simulation_bridge_events.js';
import { applyInputRecords } from 'nova/dist/src/communication/simulation_input.js';
import { hashSimulationState } from 'nova/dist/src/nova_plugin/simulation_digest.js';
import { SerializerResource } from 'nova_ecs/plugins/serializer_plugin';
import { TimeResource } from 'nova_ecs/plugins/time_plugin';

/** As JSON has it, keys sorted: -0 is 0, no number is null, an undefined key is none. */
export function canon(v) {
    if (v === undefined || v === null) return 'null';
    if (typeof v === 'number') return Number.isFinite(v) ? String(v + 0) : 'null';
    if (typeof v !== 'object') return JSON.stringify(v);
    if (ArrayBuffer.isView(v)) v = Array.from(v);
    if (Array.isArray(v)) return `[${v.map(canon).join()}]`;
    return `{${Object.keys(v).filter(k => v[k] !== undefined).sort().map(k => `${JSON.stringify(k)}:${canon(v[k])}`).join()}}`;
}
export const sha = t => createHash('sha1').update(t).digest('base64').slice(0, 12);
export const entityText = (name, components) => canon([name ?? null, [...components].map(([k, v]) => [k, v === undefined ? '@undef' : v]).sort((a, b) => (a[0] < b[0] ? -1 : 1))]);
/** (Of a shot's wëap the bridge tells the id. A whole ship's components come in the engine's order.) */
export const eventText = ({ name, data, tick, entityUuids }) => canon([name, tick, entityUuids ?? null,
    data?.projectileData !== undefined ? { ...data, projectileData: typeof data.projectileData === 'string' ? data.projectileData : data.projectileData.id }
        : data?.entity?.components ? { ...data, entity: { ...data.entity, components: [...data.entity.components].sort((a, b) => (a[0] < b[0] ? -1 : 1)) } } : data]);
export const shotsText = p => canon([p.count, p.missileCount, p.weaponIds, [...p.data]]);
const timeText = t => canon([t.time, t.delta_s, t.delta_ms, t.frame]);
export { timeText };

async function main() {
    const args = process.argv.slice(2), cut = (name, n) => { const i = args.indexOf(name); return i < 0 ? undefined : args.splice(i, n + 1).slice(1); };
    const most = Number(cut('--ticks', 1)?.[0] ?? Infinity), show = (() => { const i = args.indexOf('--show'); return i < 0 ? undefined : args.splice(i).slice(1); })(), recording = cut('--room', 1)?.[0];
    let world, play, n, out;
    const say = console.log;
    if (recording) {
        const { byTick, readRoom, useData, worldAt } = await import('./room_world.mjs');
        const [base, dir] = args;
        out = dir;
        const room = readRoom(recording), start = v8.deserialize(fs.readFileSync(`${base}.start`)) ?? undefined, gameData = await useData(room.patches, room.set);
        const records = room.records.filter(r => r.tick > (start?.tick ?? 0)), by = byTick(records), T0 = start?.tick ?? 0;
        world = await worldAt(room, start, records, gameData);
        const apply = t => { const now = by.get(t); if (now) applyInputRecords(world, structuredClone(now)); };
        const frame = () => world.resources.get(TimeResource).frame;
        while (frame() < T0) { apply(frame() + 1); world.step(); }
        play = t => apply(T0 + t + 1);
        const inputs = JSON.parse(fs.readFileSync(`${base}.inputs.json`, 'utf8'));
        n = inputs.frames.length;
        fs.mkdirSync(out, { recursive: true });
        for (const f of ['bundle', 'inputs']) fs.copyFileSync(`${base}.${f}.json`, path.join(out, `${f}.json`));
    } else {
        const [file, dir] = args, scene = readScene(file);
        out = dir;
        fs.mkdirSync(out, { recursive: true });
        const inputs = JSON.parse(fs.readFileSync(path.join(out, 'inputs.json'), 'utf8'));
        const built = await buildSceneWorld(scene);
        world = built.world;
        await stageRecords(world, inputs);
        const ships = await stageInputShips(scene, world, built.gameData, inputs);
        if (!show) writeBundle(path.join(out, 'bundle.json'), await makeBundle(scene, world, built.gameData, inputs, ships));
        const records = recordsByTick(withoutDropped(inputs));
        play = t => { applyInputs(world, scene, inputs.frames[t]); applyPlayerRecords(world, records, t); };
        n = inputs.frames.length;
    }
    const serializer = world.resources.get(SerializerResource), known = new Map(), ticks = [];
    let events = [];
    for (const r of getRegisteredSimulationBridgeEvents()) world.events.get(r.event).subscribe(({ data, entities }) => {
        const entityUuids = r.includeEntityUuids ? entities?.map(e => typeof e === 'string' ? e : e.uuid) : undefined;
        // (The two that carry the Time resource itself say the time as it is after the step, and so does the tick; all else is as it is now.)
        const d = serializer.encodeEvent(r.event, data), time = world.resources.get(TimeResource), now = d === time ? undefined : JSON.parse(eventText({ name: r.name, data: d, entityUuids }));
        events.push(() => (now ? canon(now.with(1, time.frame)) : eventText({ name: r.name, data: { ...time }, tick: time.frame, entityUuids })));
    });
    const hash = text => { let h = known.get(text); if (!h) { if (known.size > 5e4) known.clear(); known.set(text, h = sha(text)); } return h; };
    const look = () => {
        const f = new DeltaFrameEncoder({ packProjectiles: true }).encode(world, serializer);
        const all = f.added.map(([u, e]) => [u, entityText(e.name, e.components)]);
        const row = { digest: parseInt(hashSimulationState(world).hash, 16), entities: all.map(([u, t]) => [u, hash(t)]), shots: sha(shotsText(f.packedProjectiles)),
            nShots: f.packedProjectiles.count, time: timeText(world.resources.get(TimeResource)), events: events.map(e => e()), total: world.entities.size };
        if (show && +show[0] === ticks.length) { for (const [u, t] of all) if (!show[1] || u === show[1]) say(u, t); say(shotsText(f.packedProjectiles)); say(row.events.join('\n')); process.exit(0); }
        events = [];
        ticks.push(row);
    };
    n = Math.min(n, most);
    look();
    for (let t = 0; t < n; t++) { play(t); world.step(); look(); }
    fs.writeFileSync(path.join(out, 'ref.v8'), v8.serialize(ticks));
    say(`${path.basename(out)}: ${n} ticks, at most ${Math.max(...ticks.map(t => t.total))} entities`);
    process.exit(0);
}
if (process.argv[1] === import.meta.filename) await main();
