#!/usr/bin/env node
/**
 * Faults put into what lies between the bridge host and the Rust engine
 * (src/rust_engine), one at a time in a copy of the built package: the check
 * that is named with each must notice it, and must pass without it.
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
    // Jumps of a player's own ship: it goes with the event, its mark on it.
    jumps: ['--import=data:text/javascript,process.env.NOVA_SPEC_CORE="replay"', ...jasmine('communication/held_j_route_jump_test')],
    comparing: jasmine('rust_engine/comparing_core_test'),
};

const CORE = 'rust_core.js', BOTH = 'comparing_core.js';
/** [what is wrong, who notices, file of dist/src/rust_engine, what stands there, what stands there instead] */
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
    ['the core of the room before plays on', 'core', CORE, 'started.core?.givenUp();', ''],
    ['a fast forward goes on in the next room', 'core', CORE, 'while (this.tick < tick && !this.stopped && room === this.loads)', 'while (this.tick < tick && !this.stopped)'],
    ['the own ship is not marked in a frame', 'fuzz', CORE, 'frame = this.ownShip.frame(frame);', ''],
    ['nor in an event', 'jumps', CORE, 'this.ownShip.event(event)', 'event'],
    ['only the host\'s world is staged', 'comparing', BOTH, 'await Promise.all([stage(this.host), stage(this.beside)]);', 'await stage(this.host);'],
    ['the end of a fast forward is not compared', 'comparing', BOTH, 'this.typescript.fastForward(next)]);\n                this.compareState();', 'this.typescript.fastForward(next)]);'],
    ['nor what a rollback plays again', 'comparing', BOTH, 'act(this.typescript);\n        this.compareTold();', 'act(this.typescript);\n        if (entry[0] === \'rollbackTo\') { this.told.rust.length = this.told.typescript.length = 0; } else { this.compareTold(); }'],
    ['a record is left out of the report', 'comparing', BOTH, 'this.note([\'records\', tick, records]);', ''],
];

const args = process.argv.slice(2), only = args.includes('--check');
const jobs = args.includes('--jobs') ? Number(args.splice(args.indexOf('--jobs'), 2)[1]) : 5;
const names = args.filter(arg => arg !== '--check');
const plants = PLANTS.filter(([name]) => !names.length || names.some(part => name.includes(part)));
let failed = 0;
const sources = Object.fromEntries(await Promise.all([CORE, BOTH].map(async file =>
    [file, await fs.readFile(path.join(NOVA, 'dist/src/rust_engine', file), 'utf8')])));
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
        const target = path.join(await copy(at), 'dist/src/rust_engine', file);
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
