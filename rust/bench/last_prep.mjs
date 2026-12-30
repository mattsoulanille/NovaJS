// What bench/last.sh times, made in Node before any clock runs: node bench/last_prep.mjs <nova_sim> <out dir> <name> <synthetic|stock|installed> <scene.json|hulls:<first>|room:<directory>> [--at 3,300] [--ticks N]
// A process for each room. `hulls:<first>`: the ordinary room, 40 ships of 40 hulls from the <first> on in the data's order, as computer's ships (limits_survey.mjs's room).
// `room:<directory>`: a fight of ordinary play. The rule: the recorded rooms on this data there (record_rooms.mjs) by file name, their recorded baselines by tick; the first that holds 28 to 45 ships and in which
//   at least 100 shots are fired in the 600 ticks that follow when nobody presses a key more. No time is looked at. The room goes on from that baseline, which is its scene's; for_whom.txt says which it was.
// Everything is with the WHOLE game's data. Into <out dir>/<name>:
//   scene.json, inputs.json, seed.json (the data as a page's worker is given them), bundle.json (and tables.json, room.json, the same apart), digests.json (TS's, every 30 ticks)
//   at<tick>.*: what a joiner gets there: .bytes, the game's own message with the baseline and an empty log; .room.json, the room's text with that baseline; .rest.json, that without the baseline;
//   .snapshot.json, the baseline as an object; .digests.json, TS's digest of every 20th tick from there on
// The native engine plays the room first: with another digest than TS's there is nothing to time, and this ends with 1.
// Of real data all of it is LOCAL: only into rust/out.
import '../ts_harness/own_checkout.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const args = process.argv.slice(2), option = (name, or) => { const i = args.indexOf(name); return i < 0 ? or : args.splice(i, 2)[1]; };
const AT = option('--at', '').split(',').filter(Boolean).map(Number), TICKS = Number(option('--ticks', 0)), [NATIVE, OUT, NAME, DATA, FROM] = args;
if (args.length !== 5) { console.error('usage: see the head of last_prep.mjs'); process.exit(2); }
if (DATA !== 'synthetic') process.env.NOVA_LOCAL_DATA = DATA;
const { applyInputs, bundleText, copyOf, makeBundle, plainText, RUST_DIR, sceneGameData, SLICES } = await import('../ts_harness/scene_world.mjs');
const { roomText, TABLE_KEYS, tablesText } = await import('../ts_harness/bundle_text.mjs');
const { hashSimulationState } = await import('nova/dist/src/nova_plugin/simulation_digest.js');
const { SimulationGameData } = await import('nova/dist/src/client/gamedata/simulation_game_data.js');
const { wireSnapshotWorld } = await import('nova_ecs/plugins/snapshot_plugin');
const { benchWorld } = await import('./ts_engine.mjs');
const { weaponsLoaded } = await import('./seeded.mjs');
const { baselineBytes, baselineOf } = await import('./last_ts.mjs');
const DIR = path.resolve(OUT, NAME), at = f => path.join(DIR, f), write = (f, v) => fs.writeFileSync(at(f), typeof v === 'string' || v instanceof Uint8Array ? v : JSON.stringify(v));
if (DATA !== 'synthetic' && !DIR.startsWith(path.join(RUST_DIR, 'out') + path.sep)) throw new Error('real data stays in rust/out');
fs.rmSync(DIR, { recursive: true, force: true });
fs.mkdirSync(DIR, { recursive: true });
const say = console.log;
console.log = console.warn = console.info = console.debug = () => { };

let scene;
if (FROM.startsWith('hulls:')) {
    const ids = await (await sceneGameData({})).ids, first = Number(FROM.slice(6)), govts = [...ids.Govt].sort();
    scene = {
        name: NAME, system: [...ids.System].sort()[0], slice: 'missions', ticks: TICKS || 600, inputSeed: 1, ships: [],
        npcs: [...ids.Ship].sort().slice(first, first + 40).map((shipId, k) => ({ uuid: `npc${k}`, shipId, aiType: 3, govt: govts[k % 2], x: k % 8 * 400, y: Math.floor(k / 8) * 400, rotation: 0, vx: 0, vy: 0 })),
    };
} else if (FROM.startsWith('room:')) {
    const { readRoom } = await import('../ts_harness/room_world.mjs'), { deserialize } = await import('node:v8'), dir = FROM.slice(5), data = await sceneGameData({}), looked = [];
    search: for (const file of fs.readdirSync(dir).filter(f => f.endsWith('.room')).sort()) {
        const room = readRoom(path.join(dir, file));
        if (room.set !== DATA) continue;
        for (const b of room.baselines.toSorted((x, y) => x.tick - y.tick)) {
            const raw = deserialize(b.snapshot), ships = raw.entities.filter(e => e.components.some(([c]) => c === 'Ship')).length;
            if (ships < 28 || ships > 45) continue;
            const { tick, snapshot } = baselineOf(baselineBytes(raw, b.tick)), one = { name: NAME, system: room.room, slice: 'missions', ticks: 600, inputSeed: 1, ships: [], npcs: [], baseline: { tick, snapshot } };
            const { world } = await benchWorld(structuredClone(one), 'full', data), shot = () => [...world.entities].filter(([, e]) => [...e.components.keys()].some(c => c.name === 'ProjectileData')).map(([u]) => u);
            const seen = new Set(shot()), before = seen.size;
            for (let t = 0; t < 600; t++) { world.step(); for (const u of shot()) seen.add(u); }
            looked.push(`${file} at ${tick}: ${ships} ships, ${seen.size - before} shots`);
            if (seen.size - before >= 100) { scene = one; break search; }
        }
    }
    write('for_whom.txt', `${looked.join('\n')}\n`);
    if (!scene) { say(`${NAME}: no such room in ${dir}`); process.exit(1); }
} else scene = { ...JSON.parse(fs.readFileSync(FROM, 'utf8')), slice: 'missions', ...(TICKS ? { ticks: TICKS } : {}) };
const { baseline: _, ...bare } = scene; // (The room as the engine's bundle has it.)
write('scene.json', plainText(scene));
const ran = (cmd, ...a) => { const r = spawnSync(cmd, a, { encoding: 'utf8', maxBuffer: 1 << 28, cwd: RUST_DIR }); if (r.status !== 0) { say(`${NAME}: ${path.basename(a[0])}: ${r.signal ?? r.status}: ${(r.stderr + r.stdout).trim().slice(0, 800)}`); process.exit(1); } };
if (scene.ships.length) ran('node', 'ts_harness/record_inputs.mjs', at('scene.json'), at('inputs.json'));
else {
    if ([...scene.players ?? [], ...scene.arrivals ?? []].some(p => p.keys?.length || p.inputs?.length || 'tick' in p)) throw new Error(`${NAME} has records`);
    write('inputs.json', { ships: [], frames: Array.from({ length: scene.ticks }, () => []) });
}
const inputs = JSON.parse(fs.readFileSync(at('inputs.json'), 'utf8')), gameData = await sceneGameData(scene), hash = world => parseInt(hashSimulationState(world).hash, 16) >>> 0;
{
    const { world } = await benchWorld(structuredClone(scene), 'reduced', gameData), bundle = copyOf(await makeBundle(bare, world, gameData, inputs, [], scene.baseline ? { baseline: { tick: scene.baseline.tick, ...structuredClone(scene.baseline.snapshot) } } : {}));
    if (scene.baseline) bundle.systemOrder = bundle.systemOrder.filter(s => SLICES.missions.includes(s));
    write('bundle.json', bundleText(bundle));
    write('tables.json', tablesText(bundle));
    write('room.json', roomText(bundle));
    const digests = { 0: hash(world) };
    for (let t = 0; t < inputs.frames.length; t++) { applyInputs(world, scene, inputs.frames[t]); world.step(); if ((t + 1) % 30 === 0) digests[t + 1] = hash(world); }
    write('digests.json', digests);
    ran(NATIVE, 'run', at('bundle.json'), at('inputs.json'), '/dev/null', '--digest', at('rust.jsonl'), '--digest-every', '30');
    let compared = 0;
    for (const { tick, hash } of fs.readFileSync(at('rust.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l))) if (tick in digests && ++compared && parseInt(hash, 16) >>> 0 !== digests[tick]) { say(`${NAME}: Rust is not as TS at tick ${tick}`); process.exit(1); }
    if (compared !== Object.keys(digests).length) throw new Error(`${NAME}: ${compared} digests of ${Object.keys(digests).length} compared`);
    fs.rmSync(at('rust.jsonl'));
}
{
    // What TS sends to the screen for ticks 61 to 360, in bytes as V8's structured clone writes them (Chrome doesn't tell its own count): one picture a tick, the first and whole one left out.
    const { TsHost } = await import('./bridge/ts_host.mjs'), { TimeResource } = await import('nova_ecs/plugins/time_plugin'), { serialize } = await import('node:v8');
    const { world } = await benchWorld(structuredClone(scene), 'reduced', gameData), host = new TsHost(world), first = world.resources.get(TimeResource).frame;
    let bytes = 0;
    for (let t = 0; t < 360; t++) {
        if (t === 60) host.frame(first + t);
        host.beforeStep(first + t + 1);
        applyInputs(world, scene, inputs.frames[t]);
        world.step();
        if (t >= 60) bytes += serialize(host.frame(first + t + 1)).length;
    }
    if (hash(world) !== JSON.parse(fs.readFileSync(at('digests.json'), 'utf8'))[360]) throw new Error(`${NAME}: the room of the messages is another`);
    write('messages.json', { ts: bytes / 300 });
}
const said = [], START = (scene.baseline?.tick ?? 1) - 1; // (A scene's world as it is made is of tick 1.)
for (const tick of AT) {
    // (The world as a client has it, with all its systems.)
    const { world } = await benchWorld(structuredClone(scene), 'full', gameData);
    for (let t = 1; t < tick; t++) world.step();
    const bytes = baselineBytes(wireSnapshotWorld(world), START + tick), snapshot = baselineOf(bytes).snapshot, rows = Math.max(1, 480);
    const none = { ships: [], frames: Array.from({ length: rows }, () => []), records: [] }, bundle = copyOf(await makeBundle(bare, world, gameData, none, [], { baseline: { tick: START + tick, ...snapshot } }));
    bundle.systemOrder = bundle.systemOrder.filter(s => SLICES.missions.includes(s));
    if (tablesText(bundle) !== fs.readFileSync(at('tables.json'), 'utf8')) throw new Error(`${NAME}: a joiner's tables are others`);
    const { baseline, ...rest } = JSON.parse(roomText(bundle));
    write(`at${tick}.bytes`, bytes);
    write(`at${tick}.room.json`, roomText(bundle));
    write(`at${tick}.rest.json`, plainText(rest));
    write(`at${tick}.snapshot.json`, plainText(snapshot));
    write(`at${tick}.inputs.json`, none);
    const digests = {};
    for (let t = 0; t <= rows; t++) { if (t % 20 === 0) digests[t] = hash(world); world.step(); }
    write(`at${tick}.digests.json`, digests);
    said.push(`at ${tick} a message of ${(bytes.length / 1024).toFixed(0)} KiB`);
}
// The data as the page's worker is given them: every record that was read above, which with the tables is all there are of most kinds; and what a world made of these asks for beside them.
{
    const data = {}, TYPES = new Set(['Ship', 'Outfit', 'Weapon', 'Planet', 'System', 'Govt', 'Dude', 'Fleet', 'Junk', 'Oops', 'SpriteSheet', 'Asteroid', 'Mission', 'Pers', 'Cron', 'PlayerStart', 'Rank']);
    for (const [type, gettable] of Object.entries(gameData.data)) if (gettable?.gotten && TYPES.has(type)) data[type] = gettable.gotten;
    const seed = { ids: await gameData.ids, data, controlBitNamespaces: await gameData.controlBitNamespaces, settings: {} };
    const copy = JSON.parse(JSON.stringify(seed)), probe = weaponsLoaded(new SimulationGameData('', async (url, init) => {
        const answer = value => ({ ok: true, status: 200, json: async () => value }), m = /^\/settings\/(.*)$/.exec(String(url));
        if (m) return answer(await gameData.getSettings(m[1]));
        if (!String(url).endsWith('/batch')) throw new Error(`the seed is missing ${url}`);
        const out = {};
        for (const [type, ids] of Object.entries(JSON.parse(init.body))) {
            out[type] = {};
            for (const id of ids) try { out[type][id] = { data: (data[type] ??= {})[id] = await gameData.data[type].get(id) }; } catch (e) { out[type][id] = { error: String(e.message ?? e), notFound: true }; }
        }
        return answer(out);
    }, { seed: copy }), copy);
    for (const mode of ['reduced', 'full']) await benchWorld(structuredClone(scene), mode, probe);
    seed.settings = { ...probe.settingsRead };
    write('seed.json', seed);
}
const size = f => `${(fs.statSync(at(f)).size / 2 ** 20).toFixed(1)} MiB`;
say(`${NAME}: Rust as TS over ${inputs.frames.length} ticks; the tables ${size('tables.json')}, the room ${size('room.json')}, TS's data ${size('seed.json')}${said.length ? `; ${said.join('; ')}` : ''}`);
process.exit(0);
