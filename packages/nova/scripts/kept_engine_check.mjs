#!/usr/bin/env node
/**
 * One instance of the Rust engine kept through many changes of system, against
 * a fresh one for each: the state after every tick, frames, events and who died
 * must be the same, and it may not grow.
 *
 *   npx turbo run build --filter=nova && npm run build:rust     (in packages/nova)
 *   node scripts/kept_engine_check.mjs [--systems 200] [--ticks 90] [--seed 50200] [--refuse 10]
 *
 * Each time another system of the synthetic data: every third starts from a
 * baseline of TypeScript's, the rest from their beginning. Pilots with keys at
 * random, some late, so that it goes back; what is settled is forgotten. With
 * --refuse every n-th is left with a refusal (an input that only Rust
 * does not play), after which the instance is dropped and the next one kept.
 */
import path from 'node:path';

const value = (name, or) => process.argv.includes(name) ? Number(process.argv[process.argv.indexOf(name) + 1]) : or;
const systems = value('--systems', 200), ticks = value('--ticks', 90), refuse = value('--refuse', 0);
let state = value('--seed', 50200);
const random = Math.random = () => {
    state = (state + 0x6D2B79F5) | 0;
    let t = Math.imul(state ^ (state >>> 15), state | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
const int = n => Math.floor(random() * n), pick = list => list[int(list.length)];

const from = file => import(path.resolve(import.meta.dirname, '../dist/src', file));
const { getSyntheticGameData } = await from('communication/simulation_test_fixture.js');
const { canonical } = await from('communication/core_comparison.js');
const { TypeScriptCore } = await from('communication/typescript_core.js');
const { makeSystem } = await from('nova_plugin/make_system.js');
const { rustCoreFactory } = await from('rust_engine/rust_core.js');
const { startBuiltEngine } = await from('rust_engine/built_engine.js');
const { makeShip } = await from('nova_plugin/ship/index.js');
const { ControlledByComponent } = await from('nova_plugin/player/index.js');
const { completeEntity } = await from('nova_plugin/spawn/index.js');
const { CommunicatorResource, MultiplayerData } = await import('nova_ecs/plugins/multiplayer_plugin');
const { MockCommunicator } = await import('nova_ecs/plugins/mock_communicator');
const { SerializerResource } = await import('nova_ecs/plugins/serializer_plugin');
const { MovementStateComponent } = await import('nova_ecs/plugins/movement_plugin');
const { Position } = await import('nova_ecs/datatypes/position');
const { Angle } = await import('nova_ecs/datatypes/angle');
const { Vector } = await import('nova_ecs/datatypes/vector');

console.warn = console.error = () => { };
const gameData = await getSyntheticGameData(), ids = await gameData.ids;
const makeWorld = async system => {
    const world = await makeSystem(system, gameData, 'worker');
    world.resources.set(CommunicatorResource, new MockCommunicator('p0'));
    return world;
};
const options = told => ({ capacity: 60, packProjectiles: true, listener: {
    wantsEvents: tick => tick > told.through,
    event: event => told.list.push(['event', event]), died: uuids => told.list.push(['died', uuids]),
    checkpoint: (tick, hash) => told.list.push(['checkpoint', tick, hash]) } });

let kept = await startBuiltEngine(gameData), before, first, rooms = 0, compared = 0, back = 0, instances = 0, baselines = 0, refusals = 0;
const pages = calls => calls.exports.memory.buffer.byteLength / 65536;
for (; rooms < systems; rooms++) {
    const system = pick(ids.System.filter(id => id !== before));
    before = system;
    const world = await makeWorld(system), baseline = rooms % 3 === 2 ? await playedBefore(system) : undefined;
    const fresh = await startBuiltEngine(gameData);
    const toldBy = [{ through: 0, list: [] }, { through: 0, list: [] }];
    const cores = [(await rustCoreFactory(kept, world))(options(toldBy[0])),
        (await rustCoreFactory(fresh, await makeWorld(system)))(options(toldBy[1]))];
    if (cores[0].calls !== first) { first = cores[0].calls; instances++; }
    if (baseline) {
        baselines++;
        cores.forEach(core => core.restoreBaseline(baseline));
    }
    const start = cores[0].tick, log = new Map();
    const put = record => {
        log.set(record.tick, [...log.get(record.tick) ?? [], record]);
        cores.forEach(core => core.setInputs(record.tick, log.get(record.tick)));
    };
    const pilots = 1 + int(3), arrivals = [];
    for (let i = 0; i < pilots; i++) {
        arrivals.push({ tick: start + 1 + int(9), peerId: `p${i}`, seq: 0, inputs: [{ kind: 'addEntity', uuid: `ship ${rooms % 2 ? rooms : ''}p${i}`, entity: await ship(world, `p${i}`) }] });
    }
    await cores[0].staging.records(arrivals);
    arrivals.forEach(put);
    const refused = refuse && rooms % refuse === refuse - 1 ? start + 1 + int(ticks) : Infinity;
    const same = (what, ...both) => {
        const [a, b] = both.map(canonical);
        if (a !== b) { console.log(`FAILED room ${rooms} (${system}), tick ${cores[1].tick}: ${what}\n  kept  ${a.slice(0, 600)}\n  fresh ${b.slice(0, 600)}`); process.exit(1); }
        compared++;
    };
    for (let tick = start + 1; tick <= start + ticks; tick++) {
        if (tick === refused) { put({ tick, peerId: 'p0', seq: tick, inputs: [{ kind: 'analogControl', heading: Infinity, throttle: 1 }] }); }
        if (random() < 0.3) {
            const late = Math.max(start + 1, tick - (random() < 0.4 ? int(20) : 0));
            put({ tick: late, peerId: `p${int(pilots)}`, seq: tick, inputs: [{ kind: 'control', events: [{
                action: pick(['accelerate', 'turnLeft', 'turnRight', 'firePrimary', 'fireSecondary', 'nextTarget', 'afterburner']), state: pick(['start', false]) }] }] });
            if (late < tick) {
                back++;
                same('rollbackTo', ...cores.map(core => core.rollbackTo(late - 1)));
            }
        }
        cores.forEach(core => core.step());
        if (tick % 30 === 0) { cores.forEach(core => core.settled(tick - 25)); }
        toldBy.forEach(told => { told.through = Math.max(told.through, tick); });
        same('refusal', ...cores.map(core => core.refusal));
        if (random() < 0.8 || tick === start + ticks) { same('frame', ...cores.map(core => core.frame())); }
        same('told', ...toldBy.map(({ list }) => list.splice(0)));
        same('state', ...cores.map(core => core.hashes()));
    }
    if (cores[1].refusal) { refusals++; }
    same('entities', ...cores.map(core => core.stampedWith(new Set(['p0', 'p1', 'p2'])).map(uuid => [uuid, core.encodedEntity(uuid)])));
    cores.forEach(core => core.close());
}
console.log(`ok: ${rooms} systems one after another (${baselines} from a baseline, ${refusals} left with a refusal), ${compared} comparisons, back ${back} times, `
    + `${instances} instances kept in turn; the last has ${pages(first) / 16} MB`);

async function ship(world, peerId) {
    const made = makeShip(await gameData.data.Ship.get(pick(ids.Ship)));
    made.components.set(ControlledByComponent, { peerId });
    made.components.set(MultiplayerData, { owner: peerId });
    made.components.set(MovementStateComponent, { accelerating: 0, position: new Position(int(800) - 400, int(800) - 400), rotation: new Angle(int(6)),
        turnBack: false, turning: 0, velocity: new Vector(0, 0) });
    await completeEntity(world, made);
    return structuredClone(world.resources.get(SerializerResource).encode(made));
}

/** A baseline as the server has it, of a room that others have played in. */
async function playedBefore(system) {
    const core = new TypeScriptCore(await makeWorld(system), gameData, options({ through: Infinity, list: [] }));
    await core.fastForward(59 + 60 * int(3));
    core.step();
    const baseline = structuredClone(core.checkpoints().at(-1).encode());
    core.close();
    return baseline;
}
