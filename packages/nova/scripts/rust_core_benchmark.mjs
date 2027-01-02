#!/usr/bin/env node
/**
 * What the simulation cores cost in the worker, each driven as the bridge host
 * does it: TypeScript, Rust, and both at once (comparing_core.ts).
 *
 *   npx turbo run build --filter=nova && npm run build:rust     (in packages/nova)
 *   node scripts/rust_core_benchmark.mjs [--ticks 900] [--rooms ordinary,50,110] [--cores typescript,rust,both] [--times 3] [--owned] [--json]
 *
 * Rooms of the synthetic data: `ordinary` is a system with its own traffic and
 * four pilots who fly and shoot; a number, that many armed ships at each other
 * besides, which are nobody's, as the room's own are; with --owned the first
 * pilot has called them all in. (Of whatever has an owner the answers below have
 * the whole state.) Every tick: step, frame, and what the frame takes to be posted
 * (sent) and, on the page, to be had (received). Every sixth another player's
 * key comes ten ticks late, so ten are played again (as with a round trip of
 * 0.3 s); every 60 the room says what is settled. One process for each, one
 * after another, and of --times the quickest. The numbers are of ticks 120 on.
 *
 * Of Rust also: what the engine takes to write the frame and this side to read
 * it, and the answers that are kept outside of it (ANSWERS_EVERY).
 */
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import v8 from 'node:v8';

const args = process.argv.slice(2);
const value = (name, or) => args.includes(name) ? args[args.indexOf(name) + 1] : or;
const ticks = Number(value('--ticks', 900));
const rooms = value('--rooms', 'ordinary,50,110').split(',');
const cores = value('--cores', 'typescript,rust,both').split(',');
const one = value('--one');
if (one) {
    await run(...one.split(','));
} else {
    const rows = [];
    for (const room of rooms) {
        for (const core of cores) {
            const runs = Array.from({ length: Number(value('--times', 3)) }, () => JSON.parse(execFileSync(process.execPath,
                ['--expose-gc', import.meta.filename, '--one', `${room},${core}`, '--ticks', String(ticks), ...args.includes('--owned') ? ['--owned'] : []],
                { encoding: 'utf8', maxBuffer: 1 << 26, stdio: ['ignore', 'pipe', 'ignore'] }).trim().split('\n').at(-1)));
            rows.push(runs.sort((a, b) => a.all.mean - b.all.mean)[0]);
        }
    }
    if (args.includes('--json')) {
        console.log(JSON.stringify(rows, null, 1));
    } else {
        for (const { room, core, ships, parts, all, start, memory } of rows) {
            const ms = of => of && `${of.mean.toFixed(2)} (${of.p95.toFixed(2)}, ${of.max.toFixed(1)})`;
            console.log(`${room.padEnd(9)}${core.padEnd(11)} ships ${ships}  start ${start.toFixed(0)} ms  memory ${memory} MB`
                + `  ms a tick, mean (95%, most): ${ms(all)}`);
            console.log(`    ${Object.entries(parts).map(([name, of]) => `${name} ${ms(of)}${of.n ? ` x${of.n}` : ''}`).join(', ')}`);
        }
    }
}

async function run(room, which) {
    const dist = path.resolve(import.meta.dirname, '../dist/src');
    const from = file => import(path.join(dist, file));
    const [{ getSyntheticGameData }, { makeSystem }, { TypeScriptCore }, { rustCoreFactory }, { comparingCoreFactory }, { startBuiltEngine },
        { CommunicatorResource, MultiplayerData }, { MockCommunicator }, { SerializerResource }, { MovementStateComponent },
        { ControlledByComponent }, { makeShip }, { completeEntity }, { Position }, { Angle }, { Vector }] = await Promise.all([
        from('communication/simulation_test_fixture.js'), from('nova_plugin/make_system.js'), from('communication/typescript_core.js'),
        from('rust_engine/rust_core.js'), from('rust_engine/comparing_core.js'), from('rust_engine/built_engine.js'),
        import('nova_ecs/plugins/multiplayer_plugin'), import('nova_ecs/plugins/mock_communicator'), import('nova_ecs/plugins/serializer_plugin'),
        import('nova_ecs/plugins/movement_plugin'), from('nova_plugin/player/index.js'), from('nova_plugin/ship/index.js'),
        from('nova_plugin/spawn/index.js'), import('nova_ecs/datatypes/position'), import('nova_ecs/datatypes/angle'), import('nova_ecs/datatypes/vector')]);
    let seed = 7;
    Math.random = () => (seed = seed * 48271 % 2147483647) / 2147483647;
    const gameData = await getSyntheticGameData();
    const makeWorld = async () => {
        const world = await makeSystem('nova:128', gameData, 'worker');
        world.resources.set(CommunicatorResource, new MockCommunicator('p0'));
        return world;
    };
    const engine = which === 'typescript' ? undefined : await startBuiltEngine(gameData);
    const world = await makeWorld();
    const options = { capacity: 360, packProjectiles: true, listener: {
        wantsEvents: tick => tick > told, event() { }, died() { }, checkpoint() { } } };
    let told = 0;
    const began = performance.now();
    const core = which === 'typescript' ? new TypeScriptCore(world, gameData, options)
        : which === 'rust' ? (await rustCoreFactory(engine, world))(options)
            : (await comparingCoreFactory(engine, world, makeWorld, ({ report }) => { throw new Error(report.slice(-500)); }))(options);
    const start = performance.now() - began;

    const encode = ship => structuredClone(world.resources.get(SerializerResource).encode(ship));
    const PILOTS = 4, hulls = [...(await gameData.ids).Ship].sort();
    const arrivals = [];
    for (let i = 0; i < PILOTS; i++) {
        const ship = makeShip(await gameData.data.Ship.get(hulls[i % hulls.length]));
        ship.components.set(ControlledByComponent, { peerId: `p${i}` });
        ship.components.set(MultiplayerData, { owner: `p${i}` });
        ship.components.set(MovementStateComponent, { accelerating: 0, position: new Position(200 * i - 300, 50), rotation: new Angle(i),
            turnBack: false, turning: 0, velocity: new Vector(0, 0) });
        await completeEntity(world, ship);
        arrivals.push({ tick: 2, peerId: `p${i}`, seq: 0, inputs: [{ kind: 'addEntity', uuid: `ship p${i}`, entity: encode(ship) }] });
    }
    const armed = Number(room) || 0;
    const npcs = armed ? await core.staging.npcs(Array.from({ length: armed }, (_, i) => hulls[i % hulls.length]), true, () => 'p0') : [];
    if (!args.includes('--owned')) {
        for (const npc of npcs) { npc.components = npc.components.filter(([name]) => name !== MultiplayerData.name); }
    }
    if (armed) {
        arrivals.push({ tick: 3, peerId: 'p0', seq: 1, inputs: npcs.map((entity, i) => ({ kind: 'addEntity', uuid: `armed ${i}`, entity })) });
    }
    await core.staging.records(arrivals);
    const log = new Map();
    const put = record => {
        const list = [...log.get(record.tick) ?? [], record];
        log.set(record.tick, list);
        core.setInputs(record.tick, list);
    };
    arrivals.forEach(put);

    const parts = {}, all = [], timed = (name, act) => {
        const at = performance.now(), result = act(), took = performance.now() - at;
        if (core.tick >= 120) { (parts[name] ??= []).push(took); }
        return result;
    };
    /** Those that `name` of `object` takes, within the others. */
    const within = (object, name, as) => {
        const real = object[name];
        object[name] = function (...args) { return timed(as, () => real.apply(this, args)); };
    };
    const rust = which === 'rust' ? core : which === 'both' ? core.rust : undefined;
    if (rust) {
        within(rust, 'keepAnswers', '(answers)');
        within(rust.decoder, 'decode', '(read frame)');
    }
    const actions = ['accelerate', 'turnLeft', 'firePrimary', 'turnRight'];
    let ships = 0;
    for (let tick = 1; tick <= ticks; tick++) {
        const at = performance.now();
        if (tick % 6 === 0 && tick > 30) {
            const n = tick / 6, late = tick - 10;
            put({ tick: late, peerId: `p${1 + n % (PILOTS - 1)}`, seq: tick, inputs: [{ kind: 'control', events: [
                { action: actions[n % 4], state: n % 8 < 4 ? 'start' : false }] }] });
            timed('ten again', () => core.rollbackTo(late - 1));
        }
        timed('step', () => core.step());
        told = Math.max(told, core.tick);
        if (tick % 60 === 0) { core.settled(tick - 90); }
        const frame = timed('frame', () => core.frame());
        const sent = timed('sent', () => v8.serialize(frame));
        timed('received', () => v8.deserialize(sent));
        if (tick >= 120) { all.push(performance.now() - at); }
        if (core.refusal) { throw new Error(core.refusal); }
        if (tick === Math.floor((ticks + 120) / 2)) {
            ships = core.hashes().entities.filter(([name]) => /^(ship|armed|nova:128:(npc|bay))/.test(name)).length;
        }
    }
    globalThis.gc();
    const sum = list => {
        const sorted = [...list].sort((a, b) => a - b);
        return { n: list.length === all.length ? undefined : list.length, mean: list.reduce((a, b) => a + b, 0) / list.length,
            p95: sorted[Math.floor(sorted.length * 0.95)], max: sorted.at(-1) };
    };
    const wasm = rust ? rust.calls.exports.memory.buffer.byteLength : 0;
    const { heapUsed, arrayBuffers } = process.memoryUsage();
    console.log(JSON.stringify({ room, core: which, ships, start, all: sum(all),
        parts: Object.fromEntries(Object.entries(parts).map(([name, list]) => [name, sum(list)])),
        memory: `${Math.round((heapUsed + arrayBuffers) / 2 ** 20)}${wasm ? ` + wasm ${Math.round(wasm / 2 ** 20)}` : ''}` }));
}
