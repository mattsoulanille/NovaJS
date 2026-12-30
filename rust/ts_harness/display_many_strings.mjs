#!/usr/bin/env node
// A display that is told as many strings as it may be: node ts_harness/display_many_strings.mjs <sim_wasm.wasm (features bridge)> <dir with bundle.json, inputs.json> [--ticks 200] [--strings 2097152]
// The encoder lets a display hold fewer than 2^21 strings before it must start over (crates/bridge, STRINGS). bench/bridge/decode.mjs keeps the uuids that a room gives under the key
// prefix * 2^32 + n, which is no whole number any more once the prefix's string is the 2^21st or a later one: then two uuids share a key, and one is told as the other. (So it was with 2^22: found
// in the final round, by Opus B, whose script this is.)
// Each round frees a name that nobody has any more (a log that is refused), which makes the encoder tell all strings anew, as whenever a pilot has gone and
// forget_unused was called. At --strings of them, less a hundred for each half of the --ticks and what one message brings, the room is played, and one name more goes after every tick. After each the display
// must hold what one holds that was told of the room from its first tick on by an engine in which nothing was ever freed. When the encoder says that the display is full, that starts over (bridge_reset
// and a new decoder), which must happen once, and before 2^21. Exit code 1: it does not hold the same, or never was full.
import fs from 'node:fs';
import { Display } from './display.mjs';
import { loadWasmEngine } from './wasm_engine.mjs';

const args = process.argv.slice(2), opt = (n, d) => { const i = args.indexOf(n); return i < 0 ? d : Number(args.splice(i, 2)[1]); };
const TICKS = opt('--ticks', 200), STRINGS = opt('--strings', 2 ** 21), [wasm, dir] = args, read = f => fs.readFileSync(`${dir}/${f}.json`, 'utf8');
const module = await WebAssembly.compile(fs.readFileSync(wasm)), room = async () => { const e = await loadWasmEngine(module); e.loadBundle(read('bundle')); e.loadInputs(read('inputs')); return e; };
const e = await room(), other = await room(), inputs = read('inputs'), began = Date.now();
const log = n => JSON.stringify({ ships: [], frames: [], records: [{ tick: 1e9, peerId: `gone ${n}`, seq: 0, inputs: [{ kind: 'setTarget', target: `nobody ${n}` }] }, { tick: 1e9 + 1, peerId: 'x', seq: 1 }] });
const text = d => JSON.stringify([...d.entities].map(([u, { name, components }]) => [u, name, [...components].sort((a, b) => (a[0] < b[0] ? -1 : 1))]).sort((a, b) => (a[0] < b[0] ? -1 : 1)));
let n = 0, wrong, t = 0, d = new Display(e), full = 0, most = 0, each = 0;
const forget = () => { let taken = true; try { e.loadInputs(log(n++)); } catch { taken = false; } if (taken) throw new Error('a log that was to be refused was taken'); };
const tell = () => {
    try { d.tell(); } catch (x) {
        if (!/too many strings/.test(x.message)) throw x;
        full++; most = d.strings;
        e.exports.bridge_reset();
        d = new Display(e);
        d.tell();
    }
};
const fresh = new Display(other);
fresh.tell(); tell();
for (; d.strings < STRINGS - (TICKS / 2 + 2) * each; ) { const was = d.strings; forget(); tell(); each = Math.max(each, d.strings - was); }
const before = d.strings;
e.loadInputs(inputs);
for (; t < TICKS && !wrong; t++) {
    for (const r of [e, other]) { r.applyRecorded(t); r.step(); }
    fresh.tell();
    try { tell(); forget(); e.loadInputs(inputs); tell(); } catch (x) { wrong = x.message; break; }
    if (text(d) !== text(fresh)) {
        const at = [...fresh.entities.keys()].find(u => !d.entities.has(u));
        wrong = at ? `the display has no ${at}; it has ${d.entities.size} entities of ${fresh.entities.size}` : [...d.entities].flatMap(([u, x]) => [...x.components].filter(([c, v]) => JSON.stringify(v) !== JSON.stringify(fresh.entities.get(u)?.components.get(c)))
            .map(([c, v]) => `${u} ${c}: ${JSON.stringify(v)}, must be ${JSON.stringify(fresh.entities.get(u)?.components.get(c))}`))[0].slice(0, 500);
    }
}
if (!wrong && STRINGS === 2 ** 21 && (full !== 1 || most >= 2 ** 21)) wrong = `the display was full ${full} times, with ${most} strings`;
console.log(`${wrong ? 'MISMATCH' : 'OK'}: ${before} strings told (2^21 is ${2 ** 21}) in ${n} messages, then ${t} ticks; full with ${most}, and begun anew; ${((Date.now() - began) / 1000).toFixed(0)} s${wrong ? `: after tick ${t + 1}: ${wrong}` : ''}`);
process.exit(wrong ? 1 : 0);
