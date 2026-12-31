#!/usr/bin/env node
// Every system as a session begins it: node ts_harness/session_rooms.mjs <nova_sim> <sim_wasm.wasm> <scratch dir> [--set <data>] [--seed N] [--ticks N] [--jobs N] [--draw N] [--count N] [--load-only] [--once]
// <data>: synthetic, installed or stock; the defaults are below.
// The room is what `makeSystem` makes of the system, its own traffic with it, and nobody has stepped it. On its first tick come the relay's opening (rules, and mostly a seed, which gives the room another traffic), a pilot whose record holds every kind of input
// there is, some of which are refused, one with a hire and the hire's fighter in space, and one whom the server puts out again in that tick; more pilots later, all at random controls to the end.
// Each room goes through scene_baselines.mjs: by its log alone, from the baseline of tick 0, from that of tick 1 and `--count` others; the state as TS's joiner has it, TS's digest at every tick, wasm, rollbacks (to the
// first tick too), late records. `--draw`: only so many of the systems, drawn by the seed.
// --once: TS plays each room once, and the engine (native alone) by its log and from the baseline of tick 0, with TS's digest at every tick and the inputs that TS refuses: for hundreds of systems, on one reading of the data in each of the jobs.
// Of installed data nothing is printed but how many, and all goes to the git-ignored rust/out/session_rooms/, whatever the scratch dir.
// It fails if a room is not alike or is refused.
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { isOfTs } from './refused_alone.mjs';
import { pool, run } from './rerun.mjs';

const args = process.argv.slice(2), option = (name, or) => { const i = args.indexOf(name); return i < 0 ? or : args.splice(i, 2)[1]; };
const flag = name => { const i = args.indexOf(name); return i >= 0 && !!args.splice(i, 1); };
const SET = option('--set', 'synthetic'), SEED = Number(option('--seed', 1)), TICKS = Number(option('--ticks', 2000)), JOBS = Number(option('--jobs', 6)), DRAW = Number(option('--draw', 0)), COUNT = Number(option('--count', 1)), LOAD_ONLY = flag('--load-only'), ONCE = flag('--once'), PART = option('--part');
const [NATIVE, WASM, DIR] = args, LOCAL = SET !== 'synthetic';
if (args.length !== 3 || !['synthetic', 'installed', 'stock'].includes(SET)) { console.error('usage: see the head of session_rooms.mjs'); process.exit(2); }
const OUT = LOCAL ? path.join(import.meta.dirname, '../out/session_rooms', `${SET}_${SEED}`) : DIR, say = console.log;
if (PART === undefined) fs.rmSync(path.join(OUT, 'scenes'), { recursive: true, force: true });
fs.mkdirSync(path.join(OUT, 'scenes'), { recursive: true });
if (ONCE && PART === undefined) {
    const parts = await Promise.all(Array.from({ length: JOBS }, (_, k) => run(process.execPath, [import.meta.filename, NATIVE, WASM, DIR, '--set', SET, '--seed', String(SEED), '--ticks', String(TICKS), '--draw', String(DRAW), '--once', '--part', `${k}/${JOBS}`]).done));
    const rows = parts.flatMap(p => p.text.split('\n').filter(l => l.startsWith('{')).map(l => JSON.parse(l))), wanted = Number(parts[0].text.match(/^WANTED (\d+)/m)?.[1]), not = rows.filter(r => !r.ok), broke = parts.filter(p => p.code !== 0);
    fs.writeFileSync(path.join(OUT, 'once.jsonl'), rows.map(r => JSON.stringify(r)).join('\n'));
    for (const p of broke) say(`a job ended early: ${LOCAL ? '' : p.text.slice(-600)}`);
    if (!LOCAL) for (const x of not) say(JSON.stringify(x).slice(0, 900));
    say(`${SET}, seed ${SEED}, once: ${rows.length} of ${wanted} systems of ${TICKS} ticks, ${rows.length - not.length} alike, ${not.length} not${not.length ? ` (${path.join(OUT, 'once.jsonl')})` : ''}; ${rows.reduce((n, r) => n + r.inputs, 0)} inputs, at most ${Math.max(...rows.map(r => r.most))} entities, ${rows.filter(r => r.ships).length} systems with ships at tick 0`);
    process.exit(rows.length !== wanted || not.length || broke.length ? 1 : 0);
}
console.log = console.warn = console.error = console.info = () => { };
if (LOCAL) process.env.NOVA_LOCAL_DATA = SET;
const { buildSceneWorld, plainText, sceneGameData } = await import('./scene_world.mjs'), { makeRoom } = await import('nova/dist/src/rust_engine/room_text.js'), { restoreWorld, snapshotWorld } = await import('nova_ecs/plugins/snapshot_plugin'), { deriveEntityComponents } = await import('nova/dist/src/nova_plugin/core/entity_factory.js'), { draws } = await import('./late_room.mjs');
const data = LOCAL ? await (await import('./local_data.mjs')).localGameData(SET) : await sceneGameData({});
const ids = await data.ids, hashed = s => createHash('sha256').update(`${SEED} ${s}`).digest('hex');
let bad = 0;
const systems = [...ids.System].map(s => [hashed(s), s]).sort().slice(0, DRAW || Infinity).map(x => x[1]);

/** What a pilot may send, one of each kind, most of it without what it needs: her record on the tick in which she comes. */
function everyKind(n, planet, link, npc) {
    const id = 'nova:900', effects = { creditsDelta: 50, bitsSet: [3] };
    return [{ kind: 'setTurretAim', accurate: false }, { kind: 'analogControl', heading: 1, throttle: 1 }, { kind: 'control', events: [{ action: 'nearestTarget', state: 'start' }, { action: 'firePrimary', state: 'start' }, { action: 'nextSecondary', state: 'start' }] },
        { kind: 'setTarget', target: npc }, { kind: 'setPlanetTarget', target: planet }, { kind: 'autopilot', target: planet }, { kind: 'autopilot', target: null }, { kind: 'jettisonCargo' }, { kind: 'setJumpRoute', route: [link] },
        ...[{ kind: 'requestAssistance', target: npc }, { kind: 'message', target: npc, message: 'greetings' }, { kind: 'bribe', target: npc }, { kind: 'lowerPrice', target: planet }, { kind: 'demandTribute', target: planet }, { kind: 'releaseTribute', target: planet }].map(action => ({ kind: 'hail', action })),
        { kind: 'acceptMission', accepted: { missionId: id, mission: { id, shipObjective: { goal: 0, total: 1 } }, ships: [{ uuid: `${n}-goal`, shipId: SHIPS[0], x: 300, y: 200, rotation: 1, vx: 0, vy: 0, aiType: 3, govt: GOVT, missionShip: { mission: id, owner: n }, hold: 'missionGoal' }], ...effects } },
        // (Whose uuid the pilot herself has.)
        { kind: 'acceptMission', accepted: { missionId: 'nova:901', mission: { id: 'nova:901', shipObjective: { goal: 0, total: 1 } }, ships: [{ uuid: n, shipId: SHIPS[0], x: 0, y: 0, rotation: 1, vx: 0, vy: 0, aiType: 3, govt: GOVT, missionShip: { mission: 'nova:901', owner: n } }] } },
        { kind: 'missionSetString', record: { missionId: id, kind: 'shipDone', ...effects } }, { kind: 'abortMission', aborted: { missionId: id, ...effects } }, { kind: 'refuseMission', refused: { missionId: 'nova:902', ...effects } },
        { kind: 'stellarSetString', record: { seq: 0, planetId: planet.replace('planet ', ''), ...effects } }, { kind: 'nebulaExplored', record: { nebulaId: 'nova:128', bitsSet: [5] } }, { kind: 'captureShip', capture: { name: 'Heron', escort: true } },
        { kind: 'escortAction', action: { kind: 'queueSale', target: `${n}-hire` } }, { kind: 'refundFighter', refund: { carrier: n, bayWeaponId: 'nova:133' } }, { kind: 'removeEntity', uuid: 'nobody' }];
}
const keyOf = d => [d.tick, d.peer, d.seq, d.input, d.kind].join();
/** `--once` of a room. */
async function once(scene, file, k) {
    const { bundleText, makeBundle, SLICES } = await import('./scene_world.mjs'), { recordInputs } = await import('./record_inputs.mjs'), { encodeMissionInputs, stageInputShips } = await import('./missions_scene.mjs'), { stageRecords } = await import('./player_scene.mjs');
    const { applyInputRecords } = await import('nova/dist/src/communication/simulation_input.js'), { hashSimulationState } = await import('nova/dist/src/nova_plugin/simulation_digest.js'), { wireSnapshotWorld } = await import('nova_ecs/plugins/snapshot_plugin'), { crossed } = await import('./wire_baseline.mjs');
    const inputs = await encodeMissionInputs(scene, await recordInputs(structuredClone(scene))), { world } = await buildSceneWorld(structuredClone(scene), 'full', [], data), base = file.replace(/\.json$/, '');
    await stageRecords(world, inputs);
    const ships = await stageInputShips(scene, world, data, inputs), out = { system: scene.system, ok: true, inputs: inputs.records.reduce((n, r) => n + r.inputs.length, 0), most: 0, ships: [...world.entities.keys()].some(u => /:npc:\d+$/.test(u)) };
    const files = [];
    for (const [what, baseline] of [['log', undefined], ['baseline', { tick: 0, ...crossed(wireSnapshotWorld(world), 0) }]]) {
        const bundle = await makeBundle(scene, world, data, structuredClone(inputs), structuredClone(ships), { ships: false, baseline });
        bundle.systemOrder = bundle.systemOrder.filter(s => SLICES.missions.includes(s));
        files.push([what, `${base}.${what}.json`]);
        fs.writeFileSync(files.at(-1)[1], bundleText(bundle));
    }
    fs.writeFileSync(`${base}.inputs.json`, plainText(inputs));
    const hashes = [hashSimulationState(world).hash], by = Map.groupBy(inputs.records, r => r.tick);
    for (let t = 0; t < inputs.frames.length; t++) {
        const now = by.get(t);
        if (now) applyInputRecords(world, structuredClone(now));
        world.step();
        hashes.push(hashSimulationState(world).hash);
        out.most = Math.max(out.most, world.entities.size);
    }
    for (const [what, bundle] of files) {
        const { code, text } = await run(NATIVE, ['run', bundle, `${base}.inputs.json`, '/dev/null', '--digest', `${base}.digest`, '--digest-every', '1', '--dropped', `${base}.dropped`]).done;
        const wrong = why => { out.ok = false; (out.why ??= []).push(`${what}: ${why}`); };
        if (code !== 0) { wrong(text.trim().slice(0, 500)); continue; }
        const own = fs.readFileSync(`${base}.digest`, 'utf8').trim().split('\n').map(l => JSON.parse(l).hash), at = hashes.findIndex((h, i) => h !== own[i]);
        if (at >= 0 || own.length !== hashes.length) wrong(`another state at tick ${at}`);
        const ofTs = new Set((inputs.dropped ?? []).filter(d => d.ts).map(keyOf));
        for (const l of fs.readFileSync(`${base}.dropped`, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l))) if (!ofTs.delete(keyOf(l)) && !isOfTs(l)) wrong(`refuses ${l.kind}: ${l.why}`);
        for (const k of ofTs) wrong(`takes what TS refuses: ${k}`);
    }
    if (out.ok) for (const f of [...files.map(f => f[1]), ...['inputs.json', 'digest', 'dropped'].map(x => `${base}.${x}`)]) fs.rmSync(f, { force: true });
    return out;
}
const SHIPS = [...ids.Ship].sort(), GOVT = [...ids.Govt].sort()[0], scenes = [];
const [part, parts] = PART?.split('/').map(Number) ?? [0, 1];
if (part === 0 && PART) say(`WANTED ${systems.length}`);
for (const [k, system] of systems.entries()) {
    if (k % parts !== part) continue;
    const r = draws(SEED * 7919 + k), sys = await data.data.System.get(system), planet = sys.planets[0] ? `planet ${sys.planets[0]}` : 'planet nova:128';
    const pick = l => l[Math.floor(r() * l.length)], int = (a, b) => a + Math.floor(r() * (b - a + 1));
    const flies = by => ({ x: int(-by, by), y: int(-by, by), rotation: int(0, 62) / 10, vx: 0, vy: 0 }), random = { fire: 0.4, target: 0.02, orders: 0.01 };
    const pilot = (uuid, tick, more) => ({ uuid, peerId: `p-${uuid}`, tick, shipId: pick(SHIPS), ...flies(900), pilot: { Credits: { credits: int(0, 9000) }, JumpRouteComponent: { route: sys.links.slice(0, 1) }, SystemLegalRecords: [[system, pick([0, 50, -400])]] }, random, ...more });
    // (A bay and its fighters, where the data are ours. Of others' only what a ship is sold with.)
    const escort = (uuid, player, parent, more) => ({ uuid, shipId: LOCAL ? pick(SHIPS) : 'nova:130', ...flies(900), aiType: 0, govt: null, owner: `p-${player}`, ...more });
    const hire = escort('ben-hire', 'ben', 'ben', { hiredBy: 'ben', slot: 0, ...(LOCAL ? {} : { outfits: [['nova:128', 1], ['nova:138', 1], ['nova:139', 1]] }), components: { PlayerEscort: { player: 'ben', parent: 'ben', provenance: 'hired', deal: { kind: 'none' } }, FormationComponent: { leader: 'ben', slot: 0 } } });
    const wing = escort('ben-wing', 'ben', 'ben-hire', { shipId: 'nova:128', launched: true, marks: ['ReturnWhenTargetRemoved'], components: { PlayerEscort: { player: 'ben', parent: 'ben-hire', deal: { kind: 'none' } }, FormationComponent: { leader: 'ben-hire', slot: 0 },
        EscortCommand: { command: 'formation' }, FiringGroup: { group: 'ben' }, Owner: { owner: 'ben-hire' }, Source: 'ben-hire', BayFighterComponent: { bayWeaponId: 'nova:133', ammoOutfit: 'nova:139' } } });
    const either = other => pick([other, 'novajs']);
    const begin = { system, slice: 'missions', fresh: true, natural: true, ships: [], players: [], npcs: [] }, { world } = await buildSceneWorld(begin, 'full', [], data), npc = [...world.entities.keys()].find(u => /:npc:\d+$/.test(u)) ?? 'nobody';
    // (A session that starts over goes back to that world: `restoreGenesis`, typescript_core.ts. The engine must be given the same room then.)
    // (But for the order of an entity's components, which a restore does not keep, and where a hull was last put, which every step sets anew.)
    const inOrder = room => { for (const e of [...room.genesis.entities, ...room.statics]) e.components = Object.fromEntries(Object.entries(e.components).map(([n, v]) => [n, n === 'HitboxHullComponent' ? true : v]).sort()); return room; };
    const text = async () => plainText(inOrder(await makeRoom(world, { name: system }))), first = await text(), genesis = snapshotWorld(world);
    for (let t = 0; t < 30; t++) world.step();
    if (await text() === first) throw new Error(`${system}: thirty steps change nothing`);
    restoreWorld(world, genesis, deriveEntityComponents);
    if (await text() !== first) { bad++; say(LOCAL ? 'a room that starts over is another' : `${system}: a room that starts over is another`); }
    const scene = { name: `session${k}`, ...begin, ticks: TICKS, inputSeed: SEED * 1000 + k,
        arrivals: [pilot('ann', 0, { with: [[], everyKind('ann', planet, sys.links[0] ?? system, npc)] }), pilot('ben', 0, { steps: int(0, 3), fleet: LOCAL ? [hire] : [hire, wing] }), pilot('cy', 0, { random: undefined }),
            { ...pilot('dee', 0), random: undefined, entity: { name: 'dee', components: [['Ship', 5]] } }, pilot('eve', 1), pilot('fay', int(2, 300))],
        dropped: [{ tick: 0, peer: 'p-dee', seq: 0, input: 0, kind: 'addEntity', uuid: 'dee', why: 'its entity does not decode', ts: true }],
        records: [{ tick: 0, peerId: 'server', inputs: [...(r() < 0.75 ? [{ kind: 'roomSeed', seed: Math.floor(r() * 2 ** 32) }] : []), { kind: 'roomRules', rules: { limits: either('original'), wormholes: either('original'), pointDefense: either('original'), massTrick: pick(['original', 'prevent']) } }] },
            // (After the pilots' of that tick, by the peers' names.)
            { tick: 0, peerId: 'server', seq: 1, inputs: [{ kind: 'removePeer', peerId: 'p-cy' }, { kind: 'removePeer', peerId: 'p-nobody' }] }, { tick: int(1, 40), peerId: 'server', inputs: [{ kind: 'roomSpeed', speed: 2 }] }] };
    const file = path.join(OUT, 'scenes', `${scene.name}.json`);
    fs.writeFileSync(file, JSON.stringify(scene));
    if (ONCE) { say(JSON.stringify(await once(scene, file, k).catch(e => ({ system, ok: false, inputs: 0, most: 0, why: e.stack.slice(0, 500) })))); continue; }
    scenes.push(file);
}
if (ONCE) process.exit(0);
const passed = [], TOOL = path.join(import.meta.dirname, 'scene_baselines.mjs');
await pool(JOBS, scenes.map((scene, k) => ({ go: async () => {
    const name = path.basename(scene, '.json'), r = draws(SEED * 104729 + k), at = [0, 1, ...Array.from({ length: COUNT }, () => 2 + Math.floor(r() * (TICKS - 2)))];
    const { code, text } = await run('node', [TOOL, NATIVE, WASM, path.join(OUT, name), '--seed', String(SEED), '--at', at.join(), '--late', '0.3', '--jobs', '1', ...(LOAD_ONLY ? ['--load-only'] : []), scene]).done;
    fs.writeFileSync(path.join(OUT, `${name}.txt`), text);
    const line = text.match(/^Passed: .*/m)?.[0];
    if (code !== 0 || !line) { bad++; say(LOCAL ? `a room failed: see ${path.join(OUT, `${name}.txt`)}` : `${name} (${systems[k]}): exit ${code}: ${text.slice(Math.max(0, text.indexOf('## Not passed'))).slice(0, 1500)}`); }
    // (The bundles of hundreds of real rooms would fill a disk.)
    else { if (LOCAL) fs.rmSync(path.join(OUT, name), { recursive: true, force: true }); passed.push(line); if (!LOCAL) say(`${name} (${systems[k]}): ${line}`); }
} })));
say(`${SET}, seed ${SEED}: ${scenes.length} systems of ${TICKS} ticks, ${passed.length} passed, ${bad} wrong`);
process.exit(bad ? 1 : 0);
