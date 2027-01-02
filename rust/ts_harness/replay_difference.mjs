// What two engines at once found (packages/nova/src/rust_engine/comparing_core.ts), played again:
//   node ts_harness/replay_difference.mjs <difference.json> [--wasm <engine.wasm>] [--data <module>]
// First as it was: the room or the baseline, then every step, rollback, fast forward and list of records in their order, on both engines, which must
// come to a difference at the same tick. Then straight: each tick once, with the records that it had in the end, comparing after every one. If that
// differs too, the first tick is told with all that differs there; if not, it takes the going back, and the way there is in the file (`history`).
// --wasm: another engine than packages/nova/dist/rust has. --data: a module whose `gameData()` gives the game's data (the synthetic set if left out): the
// report says of which it is. Exit 0: a difference was found again; 1: none; 2: it can't be played.
import './own_checkout.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { MockCommunicator } from 'nova_ecs/plugins/mock_communicator';
import { CommunicatorResource } from 'nova_ecs/plugins/multiplayer_plugin';
import { fromJsonSafe } from 'nova_ecs/plugins/snapshot_plugin';
import { TypeScriptCore } from '../../packages/nova/dist/src/communication/typescript_core.js';
import { SystemIdResource } from '../../packages/nova/dist/src/nova_plugin/core/index.js';
import { makeSystem } from '../../packages/nova/dist/src/nova_plugin/make_system.js';
import { startBuiltEngine, tablesOf } from '../../packages/nova/dist/src/rust_engine/built_engine.js';
import { comparingCoreFactory } from '../../packages/nova/dist/src/rust_engine/comparing_core.js';
import { rustCoreFactory, startRustEngine } from '../../packages/nova/dist/src/rust_engine/rust_core.js';
import { canonical } from '../../packages/nova/dist/src/communication/core_comparison.js';
import { getSyntheticGameData } from '../../packages/nova/dist/src/communication/simulation_test_fixture.js';

const args = process.argv.slice(2), value = name => args.includes(name) ? args.splice(args.indexOf(name), 2)[1] : undefined;
const wasm = value('--wasm'), data = value('--data'), [file] = args;
const cannot = why => { console.error(why); process.exit(2); };
if (!file) cannot('replay_difference.mjs <difference.json> [--wasm <engine.wasm>] [--data <module>]');
const report = JSON.parse(fs.readFileSync(file, 'utf8'));
if (report.format === 'convicted') {
    cannot(`This is the report of a page that its room did not agree with twice (${report.convictions.map(({ systemId, tick }) => `${systemId} at tick ${tick}`).join(', ')}). `
        + 'It says when and where, and has the digests, but not what was played: it can\'t be played again. The server has the states, in its folder `desyncs`.');
}
if (report.format !== 1) cannot(`a report of format ${report.format}: this reads 1`);
const history = fromJsonSafe(report.history), { baseline } = report;
console.log(`${report.systemId}, ${baseline ? 'from a baseline' : 'from its start'}: at tick ${report.tick} Rust had ${report.hash.rust}, TypeScript ${report.hash.typescript}; `
    + `noticed at tick ${report.now.rust.tick}, where ${report.now.differs.join(', ') || 'nothing'} differed`);
if (report.shortened) console.log(report.shortened);

const gameData = data ? await (await import(path.resolve(data))).gameData() : await getSyntheticGameData();
const engine = wasm ? await startRustEngine(await WebAssembly.compile(fs.readFileSync(wasm)), await tablesOf(gameData)) : await startBuiltEngine(gameData);
if (engine.dataId !== report.dataId) cannot(`it was played on other game data (${report.dataId}, this is ${engine.dataId}): --data`);

const { warn, error } = console;
const quiet = async act => {
    console.warn = console.error = () => { };
    try { return await act(); } finally { Object.assign(console, { warn, error }); }
};
/** The report's room had traffic, or not: which of the two makes the same text. */
let npcs;
const world = async () => {
    const made = await makeSystem(report.systemId, gameData, 'worker', { npcs });
    made.resources.set(SystemIdResource, report.systemId);
    made.resources.set(CommunicatorResource, new MockCommunicator('replay'));
    return made;
};
const listener = { wantsEvents: () => false, event() { }, died() { }, checkpoint() { } };
const options = { capacity: report.capacity, packProjectiles: true, listener };
for (npcs of [true, false]) {
    const core = (await rustCoreFactory(engine, await world()))(options), same = core.genesisText === report.room;
    core.close();
    if (same) break;
    if (!npcs) cannot('this checkout makes another room of that system than the report has: play it with the version that wrote it');
}
const records = history.flatMap(([what, , list]) => what === 'records' ? list : []);
const stage = async core => {
    if (baseline) await core.staging.baseline(baseline);
    await core.staging.records(records);
};

/** As it was. */
async function asItWas() {
    let found;
    const core = (await comparingCoreFactory(engine, await world(), world, difference => { found = JSON.parse(difference.report); }))(options);
    await stage(core);
    if (baseline) core.restoreBaseline(baseline);
    for (const [what, n, list] of history) {
        if (core.refusal !== undefined) break;
        if (what === 'step') for (let i = 0; i < n; i++) core.step();
        else if (what === 'records') core.setInputs(n, list);
        else await core[what](n);
    }
    const why = core.refusal;
    core.close();
    return { found, why };
}

/** Each tick once. */
async function straight(last) {
    const rust = (await rustCoreFactory(engine, await world()))(options), typescript = new TypeScriptCore(await world(), gameData, options), both = [rust, typescript];
    await stage(typescript);
    if (baseline) both.forEach(core => core.restoreBaseline(baseline));
    for (const [what, tick, list] of history) if (what === 'records') both.forEach(core => core.setInputs(tick, list));
    for (; ;) {
        const [r, t] = both.map(core => core.hashes());
        if (r.hash !== t.hash) return { tick: t.tick, what: listed([...parts(r, t)]) };
        if (typescript.tick >= last) return undefined;
        both.forEach(core => core.step());
        if (rust.refusal) return { tick: typescript.tick, what: [`    the engine refuses: ${rust.refusal}`] };
    }
    function listed(names) {
        const more = names.length - 12;
        return [...names.slice(0, 12).map(name => `    ${name}${components(name)}`), ...more > 0 ? [`    and ${more} more: ${names.slice(12).join(', ')}`] : []];
    }
    function components(name) {
        const [r, t] = both.map(core => new Map(core.encodedEntity(name)?.components ?? []));
        const other = [...new Set([...r.keys(), ...t.keys()])].filter(c => c !== 'ShipControl' && canonical(r.get(c)) !== canonical(t.get(c)));
        return other.map(c => `\n        ${c}\n            Rust       ${canonical(r.get(c))}\n            TypeScript ${canonical(t.get(c))}`).join('');
    }
}
function parts(...hashes) {
    const [r, t] = hashes.map(({ entities, resources }) => new Map([...entities, ...resources]));
    return new Set([...r.keys(), ...t.keys()].filter(name => r.get(name) !== t.get(name)));
}

const { found, why } = await quiet(asItWas);
console.log(found ? `as it was: a difference at tick ${found.tick} (Rust ${found.hash.rust}, TypeScript ${found.hash.typescript}: `
    + `${JSON.stringify(found.hash) === JSON.stringify(report.hash) && found.tick === report.tick ? 'as reported' : 'NOT the one reported'})`
    : `as it was: no difference${why ? `, but the engine refuses: ${why}` : ''}`);
const first = await quiet(() => straight(report.now.typescript.tick));
console.log(first ? `straight: the first tick that differs is ${first.tick}, in\n${first.what.join('\n')}` : `straight: no difference${found ? '; it takes the going back' : ''}`);
process.exitCode = found || first ? 0 : 1;
