// node check.mjs <sim_wasm.wasm (features bridge)> <scene dir>... [--every N] [--ticks N] [--rollback] [--scene <scene.json>] [--met <file>] [--room <recording>]
// The wasm bridge against today's, frame by frame: DeltaFrameEncoder and the
// host's event queue over the reduced TS world (ts_host.mjs) must give the
// same SimulationFrame that crates/bridge + frame_decoder.ts give over the wasm
// world. Values are compared exactly (Object.is, but -0 = 0 and NaN = null are
// left to the encoders' own rule: a value neither side resent is not compared).
// The order of a record's components is free (Maps), that of entities is not
// (the display creates its entities in it), nor that of events, each with its tick and the uuids it is for.
// Nothing is left out: whatever only one side tells is a mismatch, and is named: an entity, a component, an event.
// After every frame: which entities the display has (`displayed`, a set). After every tick: who died. At the first, the last and every 50th: what the host asks of the state (sim::lookups), against TypeScriptCore's answers.
// --met: how often each component and event was told goes there; met.mjs adds up those of many scenes and says which no scene had.
// Of a shot's explosion or collision the bridge tells the wëap's id, not its data, which a display has itself: here they are TS's own on both sides, so only the id is compared.
// Players' records are played too, by both. tiny.sh runs it on every scene that it plays, and on four without them.
// --every N: a presented frame every N ticks. --ticks N: no more than that many. --rollback: after every
// tick the wasm world goes back 8 ticks and forward again, before
// the frame is read; the frame must not change, and no event that the display has had may come again.
// Scene dir: holds bundle.json and inputs.json (parity.sh's outDir), or is
// <name> with <name>.json / <name>.inputs.json beside it (bench scenes). The scene is --scene, scene.json in there, or else rust/scenes/<name>.json.
// --room: the dir is the `base` of a row of replay_rooms.mjs --keep, <base>.bundle.json, .inputs.json and .start, of that recording: the world is TS's room, from its start or that baseline.
import '../../ts_harness/own_checkout.mjs';
import fs from 'node:fs';
import path from 'node:path';
import v8 from 'node:v8';
import { applyInputs, buildSceneWorld, readJson, RUST_DIR } from '../../ts_harness/scene_world.mjs';
import { withoutDropped } from '../../ts_harness/dropped.mjs';
import { stageInputShips } from '../../ts_harness/missions_scene.mjs';
import { applyPlayerRecords, recordsByTick, stageRecords } from '../../ts_harness/player_scene.mjs';
import { readScene } from '../../ts_harness/visitors.mjs';
import { loadWasmEngine } from '../../ts_harness/wasm_engine.mjs';
import { SerializerResource } from 'nova_ecs/plugins/serializer_plugin';
import { TimeResource } from 'nova_ecs/plugins/time_plugin';
import { getRegisteredSimulationBridgeEvents } from 'nova/dist/src/communication/simulation_bridge_events.js';
import { byTick, readRoom, useData, worldAt } from '../../ts_harness/room_world.mjs';
import { applyInputRecords } from 'nova/dist/src/communication/simulation_input.js';
import { FrameDecoder } from 'nova/dist/src/rust_engine/frame_decoder.js';
import { componentNames, copyMessage } from 'nova/dist/src/rust_engine/frame_message.js';
import { TypeScriptCore } from 'nova/dist/src/communication/typescript_core.js';
import { fromJsonSafe } from 'nova_ecs/plugins/snapshot_plugin';
import { TsHost } from './ts_host.mjs';

const args = process.argv.slice(2);
const flag = n => { const i = args.indexOf(n); if (i < 0) return false; args.splice(i, 1); return true; };
const opt = (n, d) => { const i = args.indexOf(n); return i < 0 ? d : args.splice(i, 2)[1]; };
const every = Number(opt('--every', 1)), most = Number(opt('--ticks', Infinity)), sceneFile = opt('--scene'), roomFile = opt('--room'), metFile = opt('--met'), rollback = flag('--rollback');
const [wasmPath, ...dirs] = args;
const wasm = fs.readFileSync(wasmPath);
if (!dirs.length || sceneFile && dirs.length > 1) { console.error('usage: see the head of check.mjs'); process.exit(2); }
if (metFile) fs.rmSync(metFile, { force: true });
/** name -> how often both told it: every component that the engine knows, every event that TS registers. */
const met = { components: {}, events: Object.fromEntries(getRegisteredSimulationBridgeEvents().map(r => [r.name, 0])) };
const count = (o, k) => { o[k] = (o[k] ?? 0) + 1; };

/** The first difference between two frame values, or undefined. */
function diff(a, b, at) {
    if (a === b || Object.is(a, b)) return;
    if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return `${at}: ts ${JSON.stringify(a)} wasm ${JSON.stringify(b)}`;
    if (Array.isArray(a) !== Array.isArray(b)) return `${at}: array`;
    if (ArrayBuffer.isView(a) || Array.isArray(a)) {
        if (a.length !== b.length) return `${at}: length ts ${a.length} wasm ${b.length}`;
        for (let i = 0; i < a.length; i++) { const d = diff(a[i], b[i], `${at}[${i}]`); if (d) return d; }
        return;
    }
    const ka = Object.keys(a).filter(k => a[k] !== undefined).sort(), kb = Object.keys(b).filter(k => b[k] !== undefined).sort();
    if (ka.join() !== kb.join()) return `${at}: keys ts ${ka} wasm ${kb}`;
    for (const k of ka) { const d = diff(a[k], b[k], `${at}.${k}`); if (d) return d; }
}
const counted = f => {
    for (const [, e] of f.added) for (const [c] of e.components) count(met.components, c);
    for (const [, d] of f.changed) for (const c of [...d.changed.map(x => x[0]), ...d.removed]) count(met.components, c);
    for (const { name } of f.events) count(met.events, name);
    return f;
};
/** What only one of the two frames tells, by name, or undefined. */
function oneSided(ts, ws) {
    const said = [];
    const only = (a, b, what) => {
        const left = new Map();
        for (const x of a) left.set(x, (left.get(x) ?? 0) + 1);
        for (const x of b) left.set(x, (left.get(x) ?? 0) - 1);
        for (const [x, n] of left) if (n) said.push(`${what(x)}: told by ${n > 0 ? 'TS' : 'the bridge'} alone${Math.abs(n) > 1 ? `, ${Math.abs(n)} times` : ''}`);
    };
    for (const list of ['added', 'changed']) {
        only(ts[list].map(e => e[0]), ws[list].map(e => e[0]), u => `${u} (${list}: ${[...ts[list], ...ws[list]].filter(e => e[0] === u)
            .flatMap(([, e]) => [...(e.components ?? e.changed).map(c => c[0]), ...(e.removed ?? []).map(c => `less ${c}`)])})`);
        const theirs = new Map(ws[list]);
        for (const [u, e] of ts[list]) {
            const w = theirs.get(u);
            if (!w) continue;
            only((e.components ?? e.changed).map(c => c[0]), (w.components ?? w.changed).map(c => c[0]), c => `${c} of ${u}, ${list}`);
            only(e.removed ?? [], w.removed ?? [], c => `that ${u} has no ${c} any more`);
        }
    }
    only(ts.removed, ws.removed, u => `that ${u} is gone`);
    only(ts.events.map(e => e.name), ws.events.map(e => e.name), n => `the event ${n}`);
    return said.length ? `${said.slice(0, 12).join('; ')}${said.length > 12 ? `; and ${said.length - 12} more` : ''}` : undefined;
}
const byName = l => [...l].sort((x, y) => (x[0] < y[0] ? -1 : 1));
/** (An event may carry a whole entity.) */
const whole = d => (d?.entity?.components ? { ...d, entity: { ...d.entity, components: byName(d.entity.components) } } : d);
const norm = f => ({
    ...f,
    added: f.added.map(([u, e]) => [u, { name: e.name, components: byName(e.components) }]),
    changed: f.changed.map(([u, d]) => [u, { ...d, changed: byName(d.changed), removed: [...d.removed].sort() }]),
    removed: [...f.removed].sort(),
    events: f.events.map(e => ({ ...e, data: whole(e.data) })),
    time: { ...f.time },
});

/** The room as replay_rooms.mjs had it when the engine's bundle was made, and what TS plays from there: tick -> records. */
async function roomOf(dir) {
    const room = readRoom(roomFile), start = v8.deserialize(fs.readFileSync(`${dir}.start`)) ?? undefined, gameData = await useData(room.patches, room.set);
    const records = room.records.filter(r => r.tick > (start?.tick ?? 0)), world = await worldAt(room, start, records, gameData), by = byTick(records), T0 = start?.tick ?? 0;
    const apply = t => { const now = by.get(t); if (now) applyInputRecords(world, structuredClone(now)); };
    while (world.resources.get(TimeResource).frame < T0) { apply(world.resources.get(TimeResource).frame + 1); world.step(); }
    return { world, gameData, play: t => apply(T0 + t + 1) };
}

/** What the host asks of the state, of both. */
function lookups(core, eng, world) {
    const ts = core, ask = (name, ...args) => fromJsonSafe(JSON.parse(eng.text(name, ...args)));
    const uuids = [...world.entities.keys()], peers = new Set();
    for (const u of [...uuids, 'nobody at all']) {
        const want = ts.stampsOf(u), got = ask('stamps_of', u);
        want?.forEach(p => peers.add(p));
        const d = diff(want ?? null, got, `stampsOf(${u})`);
        if (d) return d;
    }
    const sorted = h => ({ tick: h.tick, hash: h.hash, entities: byName(h.entities), resources: byName(h.resources) });
    const same = diff(ts.entityCount, eng.exports.entity_count(), 'entityCount') ?? diff(sorted(ts.hashes()), sorted(ask('hashes')), 'hashes') ?? diff(ts.time, ask('time_now'), 'time');
    if (same) return same;
    for (const some of [[], ['a stranger'], ...[...peers].map(p => [p]), [...peers, 'a stranger']]) {
        const want = uuids.filter(u => ts.stampsOf(u).some(p => some.includes(p)));
        const d = diff(want.sort(), ask('stamped_with', JSON.stringify(some)).sort(), `stampedWith(${some})`);
        if (d) return d;
    }
    for (const u of [...uuids, 'nobody at all']) {
        const e = world.entities.get(u), want = e && whole({ entity: world.resources.get(SerializerResource).encode(e) }), got = ask('encoded_entity', u);
        const d = diff(want?.entity ?? null, got && whole({ entity: got }).entity, `encodedEntity(${u})`);
        if (d) return d;
        counts.encoded += want ? 1 : 0;
    }
    counts.asked++;
}

const counts = { frames: 0, records: 0, events: 0, bytes: 0, asked: 0, encoded: 0 };
let failed = 0;
for (const dir of dirs) {
    const name = path.basename(dir);
    const beside = fs.existsSync(`${dir}.inputs.json`);
    const inThere = path.join(dir, 'scene.json');
    const scene = roomFile ? undefined : readScene(sceneFile ?? (beside ? `${dir}.json` : fs.existsSync(inThere) ? inThere : path.join(RUST_DIR, 'scenes', `${name}.json`)));
    const inputsFile = beside ? `${dir}.inputs.json` : path.join(dir, 'inputs.json'), inputs = readJson(inputsFile), frames = inputs.frames.slice(0, most);
    const recorded = roomFile && await roomOf(dir), { world, gameData } = recorded || await buildSceneWorld(scene);
    if (!recorded) { await stageRecords(world, inputs); await stageInputShips(scene, world, gameData, inputs); }
    const records = recorded ? undefined : recordsByTick(withoutDropped(inputs));
    const eng = await loadWasmEngine(wasm);
    eng.loadBundle(fs.readFileSync(recorded ? `${dir}.bundle.json` : path.join(dir, 'bundle.json'), 'utf8'));
    eng.loadInputs(fs.readFileSync(inputsFile, 'utf8')); // (JSON.stringify would make a -0 of it 0.)
    const x = eng.exports;
    for (const c of componentNames(x)) met.components[c] ??= 0;
    eng.call('bridge_events_after', 0);
    const host = new TsHost(world);
    // (So of a shot's explosion or collision the `projectileData` is TS's own on both sides: only its wëap's id is compared.)
    const decoder = new FrameDecoder(componentNames(x), id => gameData.data.Weapon.getCached(id));
    const frame0 = world.resources.get(TimeResource).frame;
    const core = new TypeScriptCore(world, gameData, { listener: { wantsEvents: () => false, event() { }, died() { }, checkpoint() { } }, capacity: 1, packProjectiles: true });
    Object.keys(counts).forEach(k => { counts[k] = 0; });
    let bad;
    const present = tick => {
        const ts = counted(host.frame(frame0 + tick));
        const msg = copyMessage(x, x.bridge_encode());
        const ws = decoder.decode(msg);
        eng.call('bridge_events_after', frame0 + tick);
        bad = oneSided(ts, ws) ?? diff(norm(ts), norm(ws), 'frame')
            ?? diff([...host.encoder.sentUuids()].sort(), JSON.parse(eng.text('displayed')).sort(), 'displayed');
        counts.frames++;
        counts.records += ws.added.length + ws.changed.length + ws.removed.length;
        counts.events += ws.events.length;
        counts.bytes += msg.buffer.byteLength;
        if (bad) bad = `tick ${tick}: ${bad}`;
    };
    present(0);
    const K = 8, dead = [];
    /** Who died in tick t, however often it is played. */
    const died = (t, how) => { const got = eng.text('died'), want = JSON.stringify(dead[t]); if (got !== want && !bad) bad = `tick ${t + 1}: died${how}: ts ${want} wasm ${got}`; };
    bad ??= lookups(core, eng, world);
    for (let t = 0; t < frames.length && !bad; t++) {
        host.beforeStep(frame0 + t + 1);
        if (recorded) recorded.play(t);
        else { applyInputs(world, scene, frames[t]); applyPlayerRecords(world, records, t); }
        world.step();
        host.afterStep();
        dead.push(host.died);
        eng.call('snapshot', t % (K + 1));
        eng.applyRecorded(t);
        eng.call('step');
        died(t, '');
        if (rollback && t >= K) {
            // Back to before tick t+1-K and forward again: the display's
            // events are not collected twice, and the delta must come out the same.
            eng.call('restore', (t + 1 - K) % (K + 1));
            for (let u = t + 1 - K; u <= t; u++) { eng.applyRecorded(u); eng.call('step'); died(u, ', played again'); }
        }
        if ((t + 1) % every === 0 && !bad) present(t + 1);
        if (((t + 1) % 50 === 0 || t + 1 === frames.length) && !bad) { bad = lookups(core, eng, world); if (bad) bad = `tick ${t + 1}: ${bad}`; }
    }
    console.log(`${bad ? 'BRIDGE MISMATCH' : 'BRIDGE OK'} ${name}: ${counts.frames} frames, ${counts.records} entity records, ${counts.events} events, ${counts.encoded} entities encoded in ${counts.asked} lookups, `
        + `${(counts.bytes / counts.frames / 1024).toFixed(1)} KiB/frame${bad ? `\n  ${bad}` : ''}`);
    if (bad) failed++;
}
if (metFile && !failed) {
    fs.writeFileSync(`${metFile}.${process.pid}`, JSON.stringify(met));
    fs.renameSync(`${metFile}.${process.pid}`, metFile);
}
process.exit(failed ? 1 : 0);
