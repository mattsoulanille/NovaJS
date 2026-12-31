#!/usr/bin/env node
// Rooms recorded with an older TypeScript, as today's plays them: node ts_harness/newer_oracle.mjs <out dir> <file.room>...
// The inputs stay as they were sent; today's TS plays them from the start of the log, and its digests and baselines take the place of the recorded ones, at the same ticks.
// So replay_rooms.mjs and real_test.mjs can test Rust against today's TS on real play. (They'd say "TS does not play it as recorded" of the recording itself.)
// Of each room a JSON line: {room, digests, asRecorded: how many are what was recorded, differs: the first tick that isn't, butIdentity: how many are once the stamps are taken off the
// escorts' identities (#500, 19926c6b), beyond: the first tick that isn't even then; or `unusable`: why}. A room that differs beyond plays on differently: its pilots sent what suited another course.
// What it writes of real game data is LOCAL ONLY.
import './own_checkout.mjs';
import fs from 'node:fs';
import path from 'node:path';
import v8 from 'node:v8';
const [OUT, ...FILES] = process.argv.slice(2), say = console.log;
if (!FILES.length) { console.error('usage: newer_oracle.mjs <out dir> <file.room>...'); process.exit(2); }
console.log = console.warn = console.error = console.info = console.debug = () => { };
const { hashSimulationState } = await import('nova/dist/src/nova_plugin/simulation_digest.js');
const { applyInputRecords } = await import('nova/dist/src/communication/simulation_input.js');
const { EscortIdentityComponent } = await import('nova/dist/src/nova_plugin/player/player_escort.js');
const { wireSnapshotWorld } = await import('nova_ecs/plugins/snapshot_plugin');
const { TimeResource } = await import('nova_ecs/plugins/time_plugin');
const { byTick, readRoom, useData, worldAt } = await import('./room_world.mjs');
const { crossed } = await import('./wire_baseline.mjs');

fs.mkdirSync(OUT, { recursive: true });
/** The digest without the stamps: what the older TS had, if nothing else is new. */
function unstamped(world) {
    const had = [];
    for (const [, e] of world.entities) {
        const it = e.components.get(EscortIdentityComponent), bare = it?.id.replace(/@\d+\.[0-9a-f]{32}$/, '');
        if (bare !== it?.id) { had.push([it, it.id]); it.id = bare; }
    }
    const { hash } = hashSimulationState(world);
    for (const [it, id] of had) it.id = id;
    return hash;
}
for (const file of FILES) {
    const room = readRoom(file), row = { room: path.basename(file, '.room'), digests: 0, asRecorded: 0, butIdentity: 0 };
    try {
        const world = await worldAt(room, undefined, room.records, await useData(room.patches, room.set)), by = byTick(room.records), old = room.hashes, at = new Set(room.baselines.map(b => b.tick));
        const frame = () => world.resources.get(TimeResource).frame;
        room.hashes = {}; room.baselines = [];
        while (frame() < room.endTick) {
            const records = by.get(frame() + 1);
            if (records) applyInputRecords(world, structuredClone(records));
            world.step();
            const t = frame();
            if (old[t] !== undefined) {
                const now = room.hashes[t] = hashSimulationState(world).hash;
                row.digests++;
                if (now === old[t]) row.asRecorded++; else row.differs ??= t;
                if (now === old[t] || unstamped(world) === old[t]) row.butIdentity++; else row.beyond ??= t;
            }
            if (at.has(t)) room.baselines.push({ tick: t, snapshot: v8.serialize(crossed(wireSnapshotWorld(world), t)) });
        }
        // (The recording's own: what TS refused may differ now.)
        room.refusals = [];
        fs.writeFileSync(path.join(OUT, path.basename(file)), v8.serialize(room));
    } catch (e) { row.unusable = `${e.stack ?? e}`.slice(0, 600); }
    say(JSON.stringify(row));
}
