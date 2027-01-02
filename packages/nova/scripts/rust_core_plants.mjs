#!/usr/bin/env node
/**
 * Faults put into what lies between the bridge host and the Rust engine
 * (src/rust_engine, and the worker that puts it to use), one at a time in a
 * copy of the built package: the check that is named with each must notice it,
 * and must pass without it.
 *
 *   npx turbo run build --filter=nova && npm run build:rust     (in packages/nova)
 *   node scripts/rust_core_plants.mjs [--jobs 5] [--check] [part of a fault's name ...]
 *
 * --check: only whether each still has its place in the code. The copies and
 * the logs are in $TMPDIR/rust-core-plants.
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const NOVA = path.resolve(import.meta.dirname, '..');
const OUT = path.join(os.tmpdir(), 'rust-core-plants');
const jasmine = (file, filter) => [path.join(NOVA, '../../node_modules/jasmine/bin/jasmine.js'), '--config=jasmine.json',
    ...filter ? [`--filter=${filter}`] : [], `dist/src/${file}.js`];
const CHECKS = {
    core: jasmine('rust_engine/rust_core_test'),
    // What a player of a room with late records was given, on both cores: state, frames, events after every step.
    fuzz: ['scripts/late_inputs_fuzz.mjs', '50005', '50005', '--cores=scripts/lib/rust_cores.mjs'],
    kept: ['scripts/kept_engine_check.mjs', '--systems', '24', '--refuse', '10'],
    comparing: jasmine('rust_engine/comparing_core_test'),
    broken: jasmine('rust_engine/breakdown_test'),
    guard: jasmine('communication/guarded_core_test'),
    convicted: jasmine('rust_engine/convicted_test'),
    words: jasmine('rust_engine/refusal_words_test'),
    worker: jasmine('communication/browser_worker_entry_test'),
    // One worker from system to system.
    workers: ['scripts/kept_worker_check.mjs', '--bundle', '--changes', '30', '--jobs', '1'],
    growth: ['scripts/kept_worker_check.mjs', '--bundle', '--alone'],
    keeping: jasmine('client/kept_worker_test'),
    left: jasmine('communication/left_system_test'),
    entry: jasmine('client/system_entry_late_failure_test'),
    switch: jasmine('client/engine_switch_test'),
};

const CORE = 'rust_engine/rust_core.js', BOTH = 'rust_engine/comparing_core.js';
const CORES = 'communication/engine_cores.js', WORKER = 'communication/simulation_bridge_browser_worker_entry.js';
const KEPT = 'client/kept_worker.js', ENTRY = 'client/system_entry.js';
const HOST = 'communication/simulation_bridge_host.js', GUARD = 'communication/guarded_core.js';
/** [what is wrong, who notices, file of dist/src, what stands there, what stands there instead] */
const PLANTS = [
    ['a rollback forgets the late record', 'fuzz', CORE, 'if (records === had) {', 'if (records === had || had) {'],
    ['a rollback goes to the state after', 'fuzz', CORE, 'restore(this.ring[at].slot)', 'restore((this.ring[at + 1] ?? this.ring[at]).slot)'],
    ['a rollback keeps the slots of the way it left', 'fuzz', CORE, 'this.freeSlots.push(...this.ring.splice(at + 1).map(({ slot }) => slot));', 'this.ring.splice(at + 1);'],
    ['the ring is one state short', 'fuzz', CORE, 'while (this.ring.length > this.options.capacity)', 'while (this.ring.length > this.options.capacity - 1)'],
    ['the present state\'s slot is forgotten, not the oldest\'s', 'fuzz', CORE, 'forget_unused(oldest.slot)', 'forget_unused(this.ring.at(-1).slot)'],
    ['an event is told twice', 'fuzz', CORE, 'const collecting = live && listener.wantsEvents(tick);', 'const collecting = live;'],
    ['the events from before a fast forward are told after it', 'core', CORE, '> this.eventsDroppedThrough', '> -Infinity'],
    ['who died is told of the ticks with events alone', 'fuzz', CORE, 'if (died !== \'[]\') {', 'if (died !== \'[]\' && collecting) {'],
    ['a checkpoint is told on the way of a fast forward', 'fuzz', CORE, 'if (live && tick % STATE_HASH_INTERVAL', 'if (tick % STATE_HASH_INTERVAL'],
    ['the frame is lost when the engine tells all anew', 'fuzz', CORE, 'frame = { ...this.told.changesTo(added), packedProjectiles };', 'this.told.changesTo(added);'],
    ['what is told anew is not compared with what was told', 'fuzz', CORE, 'if (this.toldAnew) {', 'if (false) {'],
    ['the records of a room from a baseline count from 0', 'fuzz', CORE, 'this.began = this.tick = this.timeNow().frame;', 'this.tick = this.timeNow().frame; this.began = 0;'],
    ['a room that was played counts as untouched', 'core', CORE, 'this.untouched = false;\n        this.giveRecords', 'this.giveRecords'],
    ['the way back forgets the records after it', 'core', CORE, 'rollbackTo(tick) {\n', 'rollbackTo(tick) {\n        this.inputs.rewoundTo(tick);\n'],
    ['the answers of the way that was left are kept', 'core', CORE, 'this.answers = this.answers.filter(answers => answers.tick <= tick);', ''],
    ['who died since the last answers is among them', 'core', CORE, 'if (died > tick) {', 'if (false) {'],
    ['a broken instance is asked again', 'core', CORE, 'if (!this.outside) {', 'if (true) {'],
    ['a broken instance is given to the next session', 'core', CORE, 'if (this.running === calls) {', 'if (false) {'],
    ['a second room goes over the one that is played', 'core', CORE, 'if (started.core) {', 'if (false) {'],
    ['a core is made on the room of another', 'core', CORE, 'if (started.room !== room) {', 'if (false) {'],
    ['a closed core answers from the next room', 'broken', CORE, 'this.leaveWasm();\n        this.ring = [];', 'this.ring = [];'],
    ['who died on a way that was left stays dead', 'core', CORE, 'this.deaths = this.deaths.filter(([died]) => died <= tick);', ''],
    ['a new room keeps the deaths of the last', 'core', CORE, 'this.answers = [];\n        this.deaths = [];', 'this.answers = [];'],
    ['going back for good keeps the records after it', 'core', CORE, 'this.inputs.rewoundTo(tick);', ''],
    ['an untouched room keeps its records', 'core', CORE, 'if (this.untouched) {\n            this.inputs.clear();', 'if (this.untouched) {'],
    ['a fast forward leaves the ring one state short', 'core', CORE, 'tick - this.tick - 1 < capacity', 'tick - this.tick - 1 < capacity - 1'],
    ['the engine is not told to start over when strings run out', 'core', CORE, 'if (this.decoder.stringsRunOut) {', 'if (false) {'],
    ['nothing is ever forgotten in the engine', 'core', CORE, 'oldest.tick >= this.forgotten + FORGET_EVERY', 'false'],
    ['a room that does not load has no answers', 'broken', CORE, 'answers = atFirst();', 'answers = { time: undefined, entities: new Map() };'],
    ['the answers of the way that is left are there while it goes back', 'broken', CORE,
        'this.calls.check(this.calls.exports.restore(this.ring[at].slot));', 'if (this.answers.length > 1) { this.answers.push({ ...this.answers.at(-1), tick }); } this.calls.check(this.calls.exports.restore(this.ring[at].slot));'],
    ['no answers are kept from before the ring', 'broken', CORE, 'answers.length > 1 && answers[1].tick <= earliestTick', 'answers.length > 1 && answers[0].tick < earliestTick'],
    ['the records between those answers and the ring are lost', 'broken', CORE, 'this.inputs.ringFrom(earliest, this.answers[0]?.tick);', 'this.inputs.ringFrom(earliest);'],
    ['a question that breaks the engine throws', 'broken', CORE, 'this.gaveUp(e, \'tick\');\n                this.leaveWasm();', 'throw e;'],
    ['a page that is convicted again stays on Rust', 'convicted', HOST, 'this.core.giveUp?.(DID_NOT_AGREE);', ''],
    ['giving up takes the place of the reason there was', 'convicted', CORE, 'this.refusal ?? (this.refusal = reason);', 'this.refusal = reason;'],
    ['a worker forgets the convictions with the system', 'worker', WORKER, 'makeCore, convictions: this.engine?.convictions,', 'makeCore,'],
    ['the page is not told of the report of a conviction', 'worker', WORKER, 'onLeftConvicted: report => { void engineDifference?.(report); },', ''],
    ['a page is off Rust at the first conviction', 'convicted', 'communication/convictions.js', 'return this.list.length > 1;', 'return true;'],
    ['a conviction is never forgotten', 'convicted', 'communication/convictions.js', 'conviction.at - at < CONVICTION_LASTS_MS', 'true'],
    ['a conviction within the cooldown counts', 'convicted', HOST, '!this.onStandardCore && this.mayResync() && tick', '!this.onStandardCore && tick'],
    ['a conviction of the timeline that was left counts', 'convicted', HOST, ' && tick > this.rebuiltTick', ''],
    ['the host has the core without its guard', 'broken', HOST, 'new GuardedCore(makeCore, coreOptions, () => this.ownPeerIds)', 'makeCore(coreOptions)'],
    ['a new room is not compared at its start', 'comparing', BOTH, 'this.parts[0].from = this.typescript.tick;\n                this.compareState();', 'this.parts[0].from = this.typescript.tick;'],
    ['where they are is not compared', 'comparing', BOTH, 'rust.tick !== typescript.tick || ', ''],
    ['nor how far back they go', 'comparing', BOTH, ' || rust.earliestTick !== typescript.earliestTick', ''],
    ['that one alone went back is not told', 'comparing', BOTH, 'if (rust !== typescript) {\n            this.foundOtherwise', 'if (false) {\n            this.foundOtherwise'],
    ['the history has no end', 'comparing', BOTH, '!long && !full', 'true'],
    ['a part of it begins without the records that are still to come', 'comparing', BOTH, '...recordsAfter(from, last.history), ', ''],
    ['a part of it begins with the player\'s own mark', 'comparing', BOTH, '!PEER_LOCAL_COMPONENTS.has(name)', 'true'],
    ['both engines are asked for, and Rust plays alone', 'worker', CORES, 'request.kind === \'both\'', 'false'],
    ['the worker drops the difference', 'worker', WORKER, 'difference => { void engineDifference?.(difference); }', '() => { }'],
    ['why the engine did not start is not told', 'worker', WORKER, 'engineRefusal = engine.refusal;', ''],
    ['a fast forward goes on in the next room', 'core', CORE, 'while (this.tick < tick && !this.stopped && room === this.loads)', 'while (this.tick < tick && !this.stopped)'],
    ['the own ship is not marked in a frame', 'fuzz', CORE, 'frame = this.ownShip.frame(frame);', ''],
    ['nor in an event', 'core', CORE, 'this.ownShip.event(event)', 'event'],
    ['only the host\'s world is staged', 'comparing', BOTH, 'await Promise.all([stage(this.host), stage(this.beside)]);', 'await stage(this.host);'],
    ['the end of a fast forward is not compared', 'comparing', BOTH, 'throw threw;\n                    }\n                    this.compareState();', 'throw threw;\n                    }'],
    ['nor what a rollback plays again', 'comparing', BOTH, 'act(this.typescript);\n            this.compareTold();', 'act(this.typescript);\n        if (entry[0] === \'rollbackTo\') { this.told.rust.length = this.told.typescript.length = 0; } else { this.compareTold(); }'],
    ['a record is left out of the report', 'comparing', BOTH, 'this.note([\'records\', tick, records]);', ''],
    ['the guard keeps nothing', 'broken', GUARD, 'this.kept = { tick, time, stamps, entities };', ''],
    ['the guard keeps the first alone', 'guard', GUARD, 'tick < kept.tick + KEEP_EVERY', 'true'],
    ['a ship that has just come in is not kept', 'guard', GUARD, ' && !this.changedBy(tick)', ''],
    ['a ship that died is kept', 'guard', GUARD, ' && !this.lost', ''],
    ['the ships of a way that was left are kept', 'guard', GUARD, 'this.keep(this.kept !== undefined && this.kept.tick > tick);', ''],
    ['the records of a way that was left are still to come', 'guard', GUARD, 'if (at > tick) {', 'if (false) {'],
    ['a throw of a fast forward comes out of the guard', 'guard', GUARD, 'await this.core.fastForward(tick, yieldEvery);\n        }\n        catch (e) {\n            this.noted(e);', 'await this.core.fastForward(tick, yieldEvery);\n        }\n        catch (e) {\n            throw e;'],
    ['a core that threw plays on', 'guard', GUARD, 'if (this.threw) {\n            return not;', 'if (false) {\n            return not;'],
    ['the first throw alone is logged', 'guard', GUARD, 'if (!this.logged.has(what)) {', 'if (!this.logged.size) {'],
    ['what the display has is forgotten with the throw', 'guard', GUARD, '[...this.shown]', '[]'],
    ['what the listener throws is the core\'s', 'guard', GUARD, 'this.ofListener = { error }', '(() => { throw error; })()'],
    ['what the listener throws is gone', 'guard', GUARD, 'throw thrown.error;', ''],
    ['what the listener throws comes with a frame', 'guard', GUARD, 'frame.removed.forEach(uuid => this.shown.delete(uuid));', 'frame.removed.forEach(uuid => this.shown.delete(uuid)); this.throwOfListener();'],
    ['a wrong call is told as something in the room', 'core', CORE, 'e instanceof EngineSaysNo && !isWrongCall(e.message)) {\n            console', 'e instanceof EngineSaysNo) {\n            console'],
    ['a wrong call has no words of its own', 'words', 'rust_engine/refusal_words.js', 'if (isWrongCall(why)) {', 'if (false) {'],
    ['a byte order mark is swallowed', 'core', 'rust_engine/frame_message.js', '{ ignoreBOM: true }', '{}'],
    ['a throw while staging comes out', 'guard', GUARD, 'this.asked(() => staging.decodes(entity), true)', 'staging.decodes(entity)'],
    ['that TypeScript threw comes out of the comparison', 'comparing', BOTH, 'this.besideThrew = BESIDE_THREW', '(() => { throw e; })()'],
    ['Rust is blamed for what TypeScript threw', 'comparing', BOTH, 'this.besideThrew = BESIDE_THREW', 'this.besideThrew = \'The Rust engine broke down\''],
    ['a part begins after the ring does', 'comparing', BOTH, 'tick > last.from && tick <= earliestTick', 'tick > last.from && tick <= earliestTick + 120'],
    ['the report is of the newest part', 'comparing', BOTH, 'const [{ baseline, history, from, cutAt }] = this.parts;', 'const { baseline, history, from, cutAt } = this.parts.at(-1);'],
    ['only the newest part is written on', 'comparing', BOTH, 'for (const { history } of this.parts) {', 'for (const { history } of this.parts.slice(-1)) {'],
    ['a new part has records that were taken away', 'comparing', BOTH, 'else if (what === \'rewindTo\') {', 'else if (false) {'],
    ['that Rust forgot is not in the history', 'comparing', BOTH, 'this.note([\'settled\', tick]);', ''],
    ['going back again and again has no end', 'comparing', BOTH, 'last.history.length - last.given >= PART_ENTRIES', 'false'],
    ['that the way is not whole is not told', 'comparing', BOTH, 'const shortened = cutAt !== undefined', 'const shortened = false'],
    ['the system before is not closed', 'workers', WORKER, 'system === undefined || system.host.close()', 'true'],
    ['its core is not', 'workers', HOST, 'this.reinsertions.clear();\n            this.core.close();', 'this.reinsertions.clear();'],
    ['the random numbers go on from system to system', 'workers', 'nova_plugin/make_system.js', 'new Random(fnv1a(systemId))',
        '(globalThis.random ??= new Random(fnv1a(systemId)))'],
    ['what the display was told goes on from system to system', 'workers', CORE, 'this.told = new ToldState();', 'this.told = (RustCore.told ??= new ToldState());'],
    ['each system has an engine of its own', 'workers', WORKER, 'new BrowserSimulationBridgeHost(this.kept)', 'new BrowserSimulationBridgeHost()'],
    ['the channel of a system stays open', 'keeping', KEPT, 'channel.close();\n        this.leaving', 'this.leaving'],
    ['a worker that does not answer is kept', 'keeping', KEPT, 'if (!left) {', 'if (false) {'],
    ['the page gives up though the answer is there', 'keeping', KEPT, 'const LAST_READS = 6;', 'const LAST_READS = 0;'],
    ['its time is counted in many timers', 'keeping', KEPT, 'await new Promise(resolve => setTimeout(resolve, ms));', 'for (let i = 0; i < 6; i++) { await new Promise(resolve => setTimeout(resolve, ms / 6)); }'],
    ['each system leaves 50 kB in the worker', 'growth', WORKER, 'workerLogs.length = 0;', 'workerLogs.length = 0; (this.leaves ??= []).push(Array.from({ length: 6250 }, () => Math.random()));'],
    ['each system leaves 50 kB in the engine', 'growth', CORE, 'this.leaveWasm();\n        this.ring = [];', 'this.calls.exports.alloc(50000); this.leaveWasm();\n        this.ring = [];'],
    ['an engine that did not start is to be had again', 'worker', WORKER, 'this.onEngine = args.engine !== undefined && engineRefusal === undefined;', 'this.onEngine = true;'],
    ['what the page gave to call is not let go of', 'worker', WORKER, 'call?.[Comlink.releaseProxy]?.();', ''],
    ['the players hear from a system that was left', 'entry', ENTRY, 'if (kept && bridge.isClosed) {\n            return;\n        }\n        direct', 'direct'],
    ['a worker is made early for a session that has begun', 'switch', 'client/engine_switch.js', 'this.titleUp = false;\n        this.leaveSession();', 'this.leaveSession();'],
    ['what waits for a room that was left already breaks', 'left', 'communication/rollback_messages.js', 'queueMicrotask(() => { stop(); resolve(undefined); });', 'stop(); resolve(undefined);'],
    ['one that is made early and fails is given to the first system', 'keeping', KEPT, 'if (!ready) {', 'if (false) {'],
    ['a worker is made early for nobody', 'switch', 'client/engine_switch.js', 'if (this.titleUp && ', 'if ('],
    ['two that wait for the worker both get it', 'keeping', KEPT, 'if (this.asked !== asked) {', 'if (false) {'],
    ['an entry that failed ends the worker of the next', 'keeping', KEPT, 'if (worker !== this.running?.worker) {', 'if (false) {'],
    ['a resync that is left goes on', 'left', HOST, 'this.closed = true;\n            this.resyncFailed = true;', 'this.closed = true;'],
    ['what was staged reaches the core that is closed', 'left', HOST, 'if (this.closed) {\n            return false;', 'if (false) {\n            return false;'],
    ['the answer to a join is waited for to the end', 'left', 'communication/worker_room_communicator.js', 'this.messages.complete();', ''],
    ['an engine that refused is handed on', 'left', HOST, 'const sound = this.core.refusal === undefined && ', 'const sound = '],
    ['a fast forward goes on after the comparison is closed', 'comparing', BOTH, 'while (!this.closed && ', 'while ('],
    ['a closed comparison goes on', 'comparing', BOTH, 'if (this.closed) {', 'if (false) {'],
    ['an entry that fails keeps its worker', 'entry', ENTRY, 'scope.onFailure(() => kept.end(worker));', ''],
    ['the next room hears the last worker', 'entry', ENTRY, 'if (kept && bridge.isClosed) {\n            // Of', 'if (false) {\n            // Of'],
    ['the worker outlives the session', 'switch', 'client/engine_switch.js', 'this.leaveSession();\n        this.worker.end();', 'this.leaveSession();'],
    ['and the change to the standard engine', 'switch', 'client/engine_switch.js', 'new worker for each system.)\n        this.worker.end();', 'new worker for each system.)'],
    ['the player reads the engine\'s own words', 'words', 'rust_engine/refusal_words.js', 'return isNew(`Something about ${INPUTS[kind]}`);', 'return why;'],
];

const args = process.argv.slice(2), only = args.includes('--check');
const jobs = args.includes('--jobs') ? Number(args.splice(args.indexOf('--jobs'), 2)[1]) : 5;
const names = args.filter(arg => arg !== '--check');
const plants = PLANTS.filter(([name]) => !names.length || names.some(part => name.includes(part)));
let failed = 0;
const sources = Object.fromEntries(await Promise.all([...new Set(PLANTS.map(([, , file]) => file))].map(async file =>
    [file, await fs.readFile(path.join(NOVA, 'dist/src', file), 'utf8')])));
for (const [name, , file, there] of plants) {
    if (sources[file].split(there).length !== 2) {
        failed++;
        console.log(`FAILED ${name}: its place is in ${file} ${sources[file].split(there).length - 1} times`);
    }
}
if (only || failed) {
    console.log(failed ? `${failed} FAILED` : `ok: ${plants.length} faults have their places`);
    process.exit(failed ? 1 : 0);
}

/** A copy of the package that is this one but for `dist/src`. */
async function copy(at) {
    await fs.rm(at, { recursive: true, force: true });
    const nova = path.join(at, 'packages/nova');
    await fs.mkdir(path.join(nova, 'dist'), { recursive: true });
    await fs.symlink(path.join(NOVA, '../../node_modules'), path.join(at, 'node_modules'));
    for (const name of await fs.readdir(NOVA)) {
        if (!['dist', 'scripts'].includes(name)) {
            await fs.symlink(path.join(NOVA, name), path.join(nova, name));
        }
    }
    await fs.symlink(path.join(NOVA, 'dist/rust'), path.join(nova, 'dist/rust'));
    for (const name of ['scripts', 'dist/src']) {
        await fs.cp(path.join(NOVA, name), path.join(nova, name), { recursive: true, mode: fs.constants.COPYFILE_FICLONE,
            filter: file => !file.endsWith('.map') });
    }
    return nova;
}

async function run(at, check) {
    const log = await fs.open(path.join(at, `${check}.log`), 'w'), nova = path.join(at, 'packages/nova');
    const code = await new Promise(resolve => spawn(process.execPath, CHECKS[check], { cwd: nova,
        stdio: ['ignore', log.fd, log.fd], timeout: 180_000, env: { ...process.env, NOVA_NEEDS_RUST: '1' } })
        .on('close', (code, signal) => resolve(code ?? signal)));
    await log.close();
    return code;
}

const tasks = [...new Set(plants.map(([, check]) => check))].map(check => async () => {
    const at = path.join(OUT, `sound.${check}`);
    await copy(at);
    const code = await run(at, check);
    failed += code !== 0;
    console.log(`${code === 0 ? 'ok' : 'FAILED'} ${check} without a fault: ${code}`);
});
for (const [name, check, file, there, instead] of plants) {
    tasks.push(async () => {
        const at = path.join(OUT, String(PLANTS.findIndex(([is]) => is === name)));
        const target = path.join(await copy(at), 'dist/src', file);
        await fs.writeFile(target, sources[file].replace(there, () => instead));
        const code = await run(at, check);
        // (A time that is over is no answer.)
        const noticed = typeof code === 'number' && code !== 0;
        failed += !noticed;
        console.log(`${noticed ? 'ok' : 'FAILED'} ${check} ${noticed ? 'notices' : `does not notice (${code})`}: ${name}`);
    });
}
await fs.mkdir(OUT, { recursive: true });
await Promise.all(Array.from({ length: jobs }, async () => {
    for (let next = tasks.shift(); next; next = tasks.shift()) { await next(); }
}));
console.log(failed ? `${failed} FAILED (${OUT})` : `ok: ${plants.length} faults, each noticed`);
process.exitCode = failed ? 1 : 0;
