// Differential test of rust/crates/detmath (+ Position wrap) against the TS
// kernels nova_ecs/deterministic_math.ts: node detmath_diff.mjs <nova_sim> [count]
// Inputs: game-range values, wide-range values, edge cases (+-0, +-Inf, NaN,
// subnormals, multiples of pi/2), for every function the port provides.
import './own_checkout.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import * as dm from 'nova_ecs/deterministic_math';
import { Position } from 'nova_ecs/datatypes/position';
import { hex } from './scene_world.mjs';

const [nativeBin, countArg] = process.argv.slice(2);
const count = Number(countArg ?? 20000);
let seed = 12345;
const rand = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 4294967296; };
const fromHex = h => new Float64Array(new BigUint64Array([BigInt('0x' + h)]).buffer)[0];
const edge = [0, -0, Infinity, -Infinity, NaN, 5e-324, -5e-324, 2.2250738585072014e-308, 1, -1,
    Math.PI, -Math.PI, Math.PI / 2, -Math.PI / 2, Math.PI / 4, 1e-9, 1e300, -1e300, 0.5, 2, 10000, -10000, 20000, -20000.5];
const gens = [() => (rand() - 0.5) * 8, () => (rand() - 0.5) * 2, () => (rand() - 0.5) * 4e4,
    () => fromHex(Math.floor(rand() * 0xffffffff).toString(16).padStart(8, '0') + Math.floor(rand() * 0xffffffff).toString(16).padStart(8, '0'))];
const fns = {
    sin: [dm.sin, 1], cos: [dm.cos, 1], tan: [dm.tan, 1], atan: [dm.atan, 1], atan2: [dm.atan2, 2],
    asin: [dm.asin, 1], acos: [dm.acos, 1], exp: [dm.exp, 1], log: [dm.log, 1], pow: [dm.pow, 2],
    hypot: [dm.hypot, 2], sqrt: [Math.sqrt, 1], floor: [Math.floor, 1], trunc: [Math.trunc, 1],
    wrap: [x => new Position(x, 0).x, 1],
};
const lines = [], expected = [];
for (const [name, [fn, arity]] of Object.entries(fns)) {
    const cases = [];
    for (const a of edge) for (const b of arity === 2 ? edge : [0]) cases.push([a, b]);
    for (let i = 0; i < count; i++) {
        const g = gens[i % gens.length];
        let a = g(), b = g();
        if (name === 'pow' && i % 3 === 0) b = Math.round(b);
        if (name === 'log' || name === 'pow') a = Math.abs(a);
        cases.push([a, b]);
    }
    for (const [a, b] of cases) {
        lines.push(arity === 2 ? `${name} ${hex(a)} ${hex(b)}` : `${name} ${hex(a)}`);
        expected.push(hex(arity === 2 ? fn(a, b) : fn(a)));
    }
}
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'detmath-'));
fs.writeFileSync(path.join(dir, 'in.txt'), lines.join('\n') + '\n');
execFileSync(nativeBin, ['detmath', path.join(dir, 'in.txt'), path.join(dir, 'out.txt')]);
const got = fs.readFileSync(path.join(dir, 'out.txt'), 'utf8').trim().split('\n');
let bad = 0;
for (let i = 0; i < lines.length; i++) {
    // NaN payloads are not compared: JS canonicalizes NaN on observation.
    const nan = h => fromHex(h) !== fromHex(h);
    if (got[i] !== expected[i] && !(nan(got[i]) && nan(expected[i]))) {
        if (bad++ < 10) console.log(`MISMATCH ${lines[i]}: ts=${expected[i]} rust=${got[i]}`);
    }
}
fs.rmSync(dir, { recursive: true });
console.log(bad ? `DETMATH: ${bad}/${lines.length} mismatches` : `DETMATH OK: ${lines.length} cases bit-identical`);
process.exit(bad ? 1 : 0);
