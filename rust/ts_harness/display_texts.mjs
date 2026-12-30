#!/usr/bin/env node
// What the display is told of a room as a joiner has it, against the baseline that TS wrote of it, at the far end (bench/bridge/decode.mjs):
//   node ts_harness/display_texts.mjs <sim_wasm.wasm (features bridge)> <baseline bundle.json> [<...> ...] [--any]
//   node ts_harness/display_texts.mjs --one-room <sim_wasm.wasm> <baseline bundle.json> <a later one> [...]     (their .inputs.json beside them)
// Every value that the message has of every entity must be the baseline's: the texts above all. State, digest and trace write their text out at once; the bridge
// notes where a string lies and reads it when all is encoded, so of what is freed meanwhile only the display would have the wrong text. Before the message is read here, all
// that is free in the wasm memory is taken and written over, and the memory grows (what the page held of it before is void then). Twice: the second
// time a display that starts over is told of the same room, with other things where the first message lay.
// And the other way: every entity and every registered component that the baseline has must have been told, but for the singleton, a mission's ship
// that is still in hyperspace (who must not be told), and the components in LEFT_OUT (display.mjs); one of those that is told is a mistake here. Shots go as numbers, in their own lane, and are compared there.
// --one-room: the first of them plays on, the display told of each tick; at the tick of each later baseline, what it holds must be what that one has. So a message after changes is
// compared with TS as well, with nothing freed, which would have all encoded anew.
// Exit code 1 if a value is another, and if none of the rooms has a person whose booty is a grant: that was the string which was gone. --any: rooms without one
// will do. Exit code 2: the build has no bridge.
import fs from 'node:fs';
import { Display, hasBridge, LEFT_OUT, overwrite } from './display.mjs';
import { loadWasmEngine } from './wasm_engine.mjs';

const args = process.argv.slice(2), ANY = args.includes('--any'), ONE_ROOM = args.includes('--one-room'), [wasmPath, ...files] = args.filter(a => !['--any', '--one-room'].includes(a));
if (files.length < (ONE_ROOM ? 2 : 1)) { console.error('usage: see the head of display_texts.mjs'); process.exit(2); }
const wasm = fs.readFileSync(wasmPath), problems = [];
if (!hasBridge(wasm)) {
    console.log('DISPLAY TEXTS NOT CHECKED: this wasm has no bridge (cargo build -p sim_wasm --features bridge)');
    process.exit(2);
}
let values = 0, texts = 0, grants = 0, later = 0, shotsSeen = 0;

/** The first difference of two values, numbers as JSON has them. */
function unlike(told, want, at) {
    if (typeof told === 'string') texts++;
    values++;
    if (want?.$negzero) want = 0;
    // (A snapshot's word for what JSON has no number for: a suicide bay's reach is Infinity.)
    if (want && typeof want === 'object' && '$nonfinite' in want) return told === { '+': Infinity, '-': -Infinity }[want.$nonfinite] || want.$nonfinite === 'nan' && Number.isNaN(told) ? undefined : `${at}: ${told} for ${JSON.stringify(want)}`;
    if (told === want || typeof told === 'number' && (told === Number(want) || !Number.isFinite(told) && (want === null || String(told) === String(want)))) return;
    if (typeof told !== 'object' || typeof want !== 'object' || !told || !want) return `${at}: ${typeof told === 'number' ? told : JSON.stringify(told)} for ${JSON.stringify(want)}`;
    const keys = o => Object.keys(o).filter(k => o[k] !== undefined).sort();
    if (`${keys(told)}` !== `${keys(want)}`) return `${at}: the keys ${keys(told)} for ${keys(want)}`;
    for (const k of keys(told)) { const d = unlike(told[k], want[k], `${at}.${k}`); if (d) return d; }
}

/** simulation_frame.ts skips such a ship. */
const inHyperspace = e => e.components.has('PendingMissionJump');

/** What the display holds against TS's baseline, whose other components are those that TS's display is not told either (scene_room.mjs: 'wire'). */
function compare(display, baseline, where) {
    const there = new Map(baseline.entities.map(e => [e.uuid, { ...e, components: new Map(e.components.filter(c => c[2] === 'serializer' || display.decoder.components.includes(c[0]))) }]));
    const wrong = (uuid, what) => what && problems.push(`${where}: ${JSON.stringify(uuid)}: ${what}`);
    for (const [uuid, { name, components }] of display.entities) {
        const e = there.get(uuid);
        if (!e) { wrong(uuid, 'nobody has that uuid'); continue; }
        if (inHyperspace(e)) { wrong(uuid, 'the display is told of it, and it has not arrived yet'); continue; }
        wrong(uuid, unlike(name, e.name, 'name') ?? [...components].map(([c, v]) => LEFT_OUT.has(c) ? `${c} is told: take it off LEFT_OUT` : e.components.has(c) ? unlike(v, e.components.get(c), c) : `${c}, which it has not`).find(Boolean));
        const untold = [...e.components.keys()].filter(c => !components.has(c) && !LEFT_OUT.has(c));
        wrong(uuid, untold.length && `not told of its ${untold.join(', ')}`);
        grants += !!components.get('Booty')?.grant?.outfits.length;
    }
    const shots = new Map();
    for (const [uuid, e] of there) {
        if (display.entities.has(uuid) || uuid === 'singleton' || inHyperspace(e)) continue;
        if (!e.components.has('ProjectileData')) { wrong(uuid, 'the display is not told of it'); continue; }
        const { position, velocity, rotation } = e.components.get('MovementState'), fired = e.components.get('ProjectileFireTime');
        const row = [position.x, position.y, velocity.x, velocity.y, rotation.angle, fired === undefined ? 0 : display.shots.simTimeMs - fired].map(n => Math.fround(Number(n?.$negzero ? 0 : n)) + 0);
        shots.set((Number(uuid.split(':').pop()) & 0x7fffff) + 1, `${e.components.get('ProjectileData').id} ${row}`);
    }
    const { count, data, weaponIds } = display.shots;
    for (let k = 0; k < count; k++) {
        const d = data.subarray(k * 8, k * 8 + 8), is = shots.get(d[7]), told = `${weaponIds[d[6]]} ${[...d.subarray(0, 6)].map(n => n + 0)}`;
        wrong(`shot ${d[7]}`, told !== is && `the display is told ${told} for ${is}`);
        shots.delete(d[7]);
    }
    for (const [k, is] of shots) wrong(`shot ${k}`, `the display is not told of it: ${is}`);
    shotsSeen += count;
    if (!display.entities.size) problems.push(`${where}: the display is told of nobody`);
}

if (ONE_ROOM) {
    const starts = files.map(f => ({ f, bundle: JSON.parse(fs.readFileSync(f, 'utf8')) })).sort((a, b) => a.bundle.baseline.tick - b.bundle.baseline.tick), [{ f, bundle }, ...rest] = starts;
    const inputs = fs.readFileSync(f.replace(/bundle\.json$/, 'inputs.json'), 'utf8'), eng = await loadWasmEngine(wasm);
    eng.loadBundle(JSON.stringify(bundle));
    eng.loadInputs(inputs);
    const display = new Display(eng), from = bundle.baseline.tick;
    display.tell();
    let at = from;
    for (const { f, bundle } of rest) {
        for (; at < bundle.baseline.tick; at++) { eng.applyRecorded(at - from); eng.step(); display.tell(); }
        compare(display, bundle.baseline, `${f}, told each tick since ${from}`);
        later++;
    }
}
for (const file of ONE_ROOM ? [] : files) {
    const bundle = JSON.parse(fs.readFileSync(file, 'utf8')), eng = await loadWasmEngine(wasm), x = eng.exports;
    eng.loadBundle(JSON.stringify(bundle));
    for (const time of ['first', 'again']) {
        overwrite(x);
        x.bridge_reset();
        const display = new Display(eng);
        display.tell(() => overwrite(x));
        compare(display, bundle.baseline, `${file}, told ${time}`);
    }
}
problems.slice(0, 20).forEach(p => console.log(`DISPLAY TEXTS MISMATCH: ${p}`));
if (!grants && !ANY && !ONE_ROOM) { console.log('DISPLAY TEXTS: no person with a grant in any of these rooms'); process.exit(1); }
if (problems.length) process.exit(1);
console.log(`DISPLAY TEXTS OK: ${ONE_ROOM ? `a room at ${later} later ticks` : `${files.length} rooms`}, ${values} values and ${texts} texts among them as TS wrote them, ${grants} times a person with a grant, ${shotsSeen} shots`);
