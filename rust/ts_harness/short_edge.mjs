#!/usr/bin/env node
// From what length on may an edge of a polygon be too short for Rust's own fast test of two polygons (narrow.rs, `reaches_in_raw`)?
//   node ts_harness/short_edge.mjs <nova_sim> [--cases 20000] [--seed 1]
// The test takes the inward side of each edge from the points at rest. Turned, an edge has the direction that the rounding of its two ends leaves it, which is any
// if it is short enough; then a hull that touches is told apart. TS (SAT.js) asks for no inward side. So a shape with one short edge is put where such an edge would lie
// most, against a box that overlaps it by next to nothing: a side with the short edge in it, a corner cut off by it, a beam that wide, a sliver with one at each end.
// For each size of hull: the longest edge for which the two engines differ. Data has none below 1 px (NO_PANIC.md), and collision_diff.mjs draws none below MIN_EDGE.
// Exit 1: they differ for an edge of MIN_EDGE or more, in a hull of up to 2048 px. And the case that showed it, 23596 of `collision_diff.mjs 30000 9818 --shapes`, as it was: TS says they touch.
import './own_checkout.mjs';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import SAT from 'sat';
import { installDeterministicMath } from 'nova_ecs/deterministic_math';
import { CompositeHull, hullFromAnimation, poseHullFromMovement } from 'nova/dist/src/nova_plugin/core/collisions_plugin.js';
import { draws } from './late_room.mjs';
import { MIN_EDGE } from './min_edge.mjs';
import { hex } from './scene_world.mjs';
installDeterministicMath();

const args = process.argv.slice(2), opt = (n, d) => { const i = args.indexOf(n); return i < 0 ? d : args.splice(i, 2)[1]; };
const CASES = Number(opt('--cases', 20000)), SEED = Number(opt('--seed', 1)), [NATIVE] = args;
if (!NATIVE) { console.error('usage: see the head of short_edge.mjs'); process.exit(2); }
const rand = draws(SEED), pick = l => l[Math.floor(rand() * l.length)], log = (a, b) => Math.exp(Math.log(a) + rand() * Math.log(b / a));

/** [points at rest (y down, as SAT has them), the middle of a box of 20 px that overlaps by `d`] of a shape `size` px long with an edge of `short` px. */
const SHAPES = {
    'in a side': (size, short, d) => { const h = size / 2, s = Math.round(rand() * size - h) / 2; return [[[-h, -h], [h, -h], [h, h], [s + short, h], [s, h], [-h, h]], [pick([-1, 1]) * (h - 5), h + 10 - d]]; },
    'a corner cut off': (size, short, d) => { const h = size / 2; return [[[-h, -h], [h, -h], [h, h - short], [h - short, h], [-h, h]], [pick([-1, 1]) * (h - 5), h + 10 - d]]; },
    'a beam': (size, short, d) => [[[-short / 2, 0], [-short / 2, -size], [short / 2, -size], [short / 2, 0]], [pick([-1, 1]) * (10 + short / 2 - d), -rand() * size]],
    'a sliver': (size, short, d) => { const h = size / 2, t = 8 * rand(); return [[[-h, 0], [-h, -short], [h, t - short], [h, t]], [(rand() - 0.5) * size, t / 2 + 10 + 3 * rand() - d]]; },
};
const BOX = [[-10, -10], [10, -10], [10, 10], [-10, 10]];
/** What TS says of the two at these places, both ways. (A sheet's points are [x, -y], the last first.) */
const say = (a, b) => {
    const [p, q] = [a, b].map(c => { const h = new CompositeHull([new SAT.Polygon(new SAT.Vector(0, 0), c.points.map(([x, y]) => new SAT.Vector(x, y)))]); poseHullFromMovement(h, { position: { x: c.x, y: c.y }, rotation: { angle: c.rot }, turning: 0 }); return h; });
    return `${p.collides(q) ? 'c' : '-'}${q.collides(p) ? 'c' : '-'}`;
};
/** Two hulls at their places, as a case of `nova_sim collision`. */
const caseOf = col => ({ dt: hex(1 / 60), col: col.map(c => ({ r: null, vx: hex(0), vy: hex(0), mv: false, ph: -1, ...c })),
    hit: [[1, 'b', ['normal'], null, null]], hurt: [[0, 'a', ['normal'], null, null, false]], nar: [[0, 0, null, null]] });
/** What Rust says of the two of each case, both ways. */
function play(sheets, anims, cases) {
    const dir = fs.mkdtempSync(path.join(process.env.COLLISION_DIFF_TMP ?? os.tmpdir(), 'short-edge-')), at = f => path.join(dir, f);
    fs.writeFileSync(at('cases.json'), JSON.stringify({ sheets, anims, cases }));
    execFileSync(NATIVE, ['collision', at('cases.json'), at('out.txt')], { stdio: 'inherit' });
    const out = fs.readFileSync(at('out.txt'), 'utf8').trimEnd().split('\n').map(l => l.split('N:')[1].slice(0, 2));
    fs.rmSync(dir, { recursive: true, force: true });
    if (out.length !== cases.length) throw new Error(`${out.length} answers to ${cases.length} cases`);
    return out;
}
function rust(rows) {
    const sheets = {};
    return play(sheets, [], rows.map(({ a, b }, k) => caseOf([a, b].map((c, i) => { sheets[`${k}.${i}`] = [[c.points.map(([x, y]) => [x, -y]).reverse()]]; return { h: `${k}.${i}`, a: -1, x: hex(c.x), y: hex(c.y), rot: hex(c.rot), turn: hex(0) }; }))));
}

let bad = 0;
for (const size of [100, 600, 2048, 32767, 65535]) {
    const rows = Array.from({ length: CASES }, (_, k) => {
        const shape = Object.keys(SHAPES)[k % 4], short = log(1e-14, 1), [points, [mx, my]] = SHAPES[shape](size, short, log(1e-7, 10));
        const rot = rand() * 2 * Math.PI, c = Math.cos(rot), s = Math.sin(rot), x = (rand() - 0.5) * 2000, y = (rand() - 0.5) * 2000;
        return { shape, short, a: { points, x, y, rot }, b: { points: BOX, x: x + mx * c - my * s, y: y + mx * s + my * c, rot } };
    });
    const got = rust(rows), wrong = rows.filter((r, k) => got[k] !== (r.ts = say(r.a, r.b))), touch = rows.filter(r => r.ts === 'cc').length;
    const longest = Object.keys(SHAPES).map(s => [s, wrong.filter(r => r.shape === s).reduce((m, r) => Math.max(m, r.short), 0), wrong.filter(r => r.shape === s).length]);
    console.log(`hulls of ${size} px: ${rows.length} pairs, ${touch} touch, ${wrong.length} differ; the longest edge that did: ${longest.map(([s, m, n]) => `${s} ${n ? `${m.toExponential(1)} px (${n})` : 'none'}`).join(', ')}`);
    if (touch < CASES / 4) { console.log('  too few touch'); bad++; }
    const over = size <= 2048 ? wrong.filter(r => r.short >= MIN_EDGE) : [];
    if (over.length) { bad += over.length; console.log(`  DIFFER at ${MIN_EDGE} px or more: ${JSON.stringify(over[0])}`); }
}
/** Case 23596: the shïp's polygon and the sliver (two points 2e-13 and 4e-13 px beside two others) in the frames that show, at their places. TS says that they touch, Rust that they do not. */
const CASE_23596 = {
    sheets: { ship: { 7: [[-14, 4], [-9, -12], [6, -6], [16, 5], [7, 8], [0, 8]] },
        sliver: { 5: [[135.5471801944077, 211.75388018600643], [135.54718019440816, 211.75388018600643], [-230.94260394573212, 203.80801395513117], [-230.94260394573195, 203.80801395513149]] } },
    anims: [{ normal: { start: 0, length: 36 } }, { normal: { start: 0, length: 36 }, left: { start: 0, length: 18 } }],
    at: [{ h: 'ship', a: 1, x: 'c0c382d1c7923ad4', y: 'c0c3806bbbabc6d4', rot: '3ff3fde2b2400000', turn: 1 }, { h: 'sliver', a: 0, x: 'c0c343f30fbfb59a', y: 'c0c3114d0d4b9028', rot: '3fed8a2dea2168c0', turn: 0 }],
};
{
    const { at, anims } = CASE_23596, number = h => Buffer.from(h, 'hex').readDoubleBE(), sheets = Object.fromEntries(Object.entries(CASE_23596.sheets).map(([k, f]) => [k, Array.from({ length: 36 }, (_, i) => f[i] ? [f[i]] : [])]));
    const [p, q] = at.map(c => { const anim = { images: { baseImage: { id: c.h, frames: anims[c.a] } } }, h = hullFromAnimation(anim, { data: { SpriteSheet: { getCached: id => ({ hulls: sheets[id] }) } } });
        poseHullFromMovement(h, { position: { x: number(c.x), y: number(c.y) }, rotation: { angle: number(c.rot) }, turning: c.turn }, anim); return h; });
    const ts = `${p.collides(q) ? 'c' : '-'}${q.collides(p) ? 'c' : '-'}`, [got] = play(sheets, anims, [caseOf(at.map(c => ({ ...c, turn: hex(c.turn) })))]);
    console.log(`case 23596, whose sliver has edges of 4e-13 px: TS ${ts}, Rust ${got} (the known difference: cc, --)`);
    if (ts !== 'cc' || got !== '--') { bad++; console.log('  it is another now: NO_PANIC.md, "An edge too short to have a side"'); }
}
console.log(bad ? `SHORT EDGE FAILED: ${bad}` : `SHORT EDGE OK: none of ${MIN_EDGE} px or more`);
process.exit(bad ? 1 : 0);
