// Differential test of rust/crates/sim/src/collision against the TS
// collision code (nova core/collisions_plugin.ts + SAT.js), bit for bit:
//   node collision_diff.mjs <nova_sim> [cases] [seed] [--polygons]
// --polygons (combat2) adds one-polygon CompositeHulls as non-swept
// hurtboxes, the only way the sim uses them: beam rectangles (makeBeamHull)
// and ship-explosion squares (makeShipExplosionHull).
// --shapes (with --polygons' hulls): every size a hull can have, 0 and up:
// circles of radius 0 to 32767, beams of no length, no width or neither, sheets
// 8 and 40 times as big and 20 times as small, hulls of one pixel and of one
// thin line, and polygons whose points are the same, nearly so, or on one
// line (but no two unequal ones closer than MIN_EDGE, 0.001 px: for an edge of
// less than 0.00001 px the engines may differ, and no data has one below 1 px:
// short_edge.mjs, NO_PANIC.md); and places where the broad phases might part: an extent on a
// border of their cells (64 or 128 px) or up to 2e-6 beside it, two hulls just
// touching, one at a beam's end or straight beside it; the edge of the world. --negative: --shapes, and circles
// and beams below 0, which a data file can say too.
//
// Builds reproducible random situations from the synthetic set's real hulls
// (sprite sheets of shïps 128-130 and of the projectiles of wëap 128/129),
// plus centered circles (blast hulls): many poses (positions near the
// +-10000 wrap included, rotations on and around frame boundaries, turning
// for left/right frame sets, no animation), several hitters and hurtboxes,
// varied type masks, velocities aimed through targets for the swept path.
// For every case it calls, on the SAME persistent TS hull objects (so the TS
// pose caches carry over between cases, as in a running world):
//   - findCollisions(hitboxes, hurtboxes) with explicit displacements,
//   - CollisionSystem.step(hitboxRows, hurtboxRows, time, emit),
//   - hull.collides both ways and sweptHullTime for hurtbox x hitbox pairs,
// and compares the outputs (hit/no-hit, time of impact and impact point as
// f64 bit patterns, chosen pairs and their order, emitted events and their
// order) with `nova_sim collision` on the same case file.
import './own_checkout.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import SAT from 'sat';
import { installDeterministicMath } from 'nova_ecs/deterministic_math';
import { Position } from 'nova_ecs/datatypes/position';
import { Angle } from 'nova_ecs/datatypes/angle';
import { getSyntheticGameData } from 'nova/dist/src/communication/simulation_test_fixture.js';
import {
    CollisionSystem, CompositeHull, findCollisions, hullFromAnimation,
    hullRadius, poseHullFromMovement, sweptHullTime,
} from 'nova/dist/src/nova_plugin/core/collisions_plugin.js';
import { MIN_EDGE } from './min_edge.mjs';
import { hex } from './scene_world.mjs';

installDeterministicMath();

const NEGATIVE = process.argv.includes('--negative');
const SHAPES = NEGATIVE || process.argv.includes('--shapes');
const POLYGONS = SHAPES || process.argv.includes('--polygons');
const [nativeBin, countArg, seedArg] = process.argv.slice(2).filter(a => !a.startsWith('--'));
if (!nativeBin) {
    console.error('usage: node collision_diff.mjs <nova_sim> [cases] [seed] [--polygons | --shapes | --negative]');
    process.exit(2);
}
const CASES = Number(countArg ?? 4000);
let seed = Number(seedArg ?? 20261223) >>> 0;
const rand = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 4294967296; };
const pick = a => a[Math.floor(rand() * a.length)];
const TWO_PI = 2 * Math.PI;

// ------------------------------------------------------------ hull data
const gd = await getSyntheticGameData();
const ships = await Promise.all(['nova:128', 'nova:129', 'nova:130'].map(id => gd.data.Ship.get(id)));
const weaps = await Promise.all(['nova:128', 'nova:129'].map(id => gd.data.Weapon.get(id)));
const sheetIds = [...new Set([...ships, ...weaps].map(x => x.animation.images.baseImage.id))];
const sheets = {};
for (const id of sheetIds) sheets[id] = await gd.data.SpriteSheet.get(id);
if (SHAPES) {
    const scaled = (hulls, by) => hulls.map(f => f.map(poly => poly.map(([x, y]) => [x * by, y * by])));
    const all = n => Array.from({ length: 36 }, () => n);
    for (const id of [...sheetIds]) for (const by of [40, 8, 0.05]) sheets[`${id}*${by}`] = { hulls: scaled(sheets[id].hulls, by) };
    sheets.pixel = { hulls: all([[[-0.5, -0.5], [0.5, -0.5], [0.5, 0.5], [-0.5, 0.5]]]) };
    sheets.line = { hulls: all([[[-40, 0], [40, 0], [40, 0.01], [-40, 0.01]]]) };
    sheets.none = { hulls: all([]) };
    // Each frame another polygon that is hardly one: points that are the same
    // or nearly so, some or all of them, or all on one line.
    const at = by => [(rand() - 0.5) * by, (rand() - 0.5) * by], beside = ([x, y], by) => [x + (rand() - 0.5) * by, y + (rand() - 0.5) * by];
    const near = poly => poly.some((p, i) => poly.slice(i + 1).some(q => { const d = Math.hypot(p[0] - q[0], p[1] - q[1]); return d > 0 && d < MIN_EDGE; }));
    const odd = () => {
        for (;;) { const poly = drawn(); if (!near(poly)) return poly; }
    };
    const drawn = () => {
        const size = pick([1, 30, 600]), p = at(size), q = at(size), z = at(size), near = pick([0, 0, 0.005, 0.01, 0.1, 1]), n = 3 + Math.floor(rand() * 4);
        return pick([
            () => Array.from({ length: n }, () => beside(p, near)),
            () => [p, beside(p, near), q, z], () => [p, q, beside(q, near), beside(q, near), z, beside(p, near)], () => [p, beside(p, near), q, beside(q, near)],
            () => Array.from({ length: n }, () => { const t = rand(); return beside([p[0] + t * q[0], p[1] + t * q[1]], near); }),
        ])();
    };
    for (const k of [1, 2, 3]) sheets[`odd${k}`] = { hulls: Array.from({ length: 36 }, () => Array.from({ length: pick([1, 1, 2, 3]) }, odd)) };
    sheetIds.push(...Object.keys(sheets).filter(id => !sheetIds.includes(id)));
    const close = sheetIds.filter(id => sheets[id].hulls.some(f => f.some(near)));
    if (close.length) throw new Error(`points closer than ${MIN_EDGE} px in ${close}`);
}
const fakeGameData = { data: { SpriteSheet: { getCached: id => sheets[id] } } };
const frameCount = id => sheets[id].hulls.length;

// Animations a pose may carry: the real ones, plus frame sets with
// left/right banks (the synthetic set has none) to cover that branch.
const fakeAnim = (id, frames) => ({ images: { baseImage: { id, frames } } });
const anims = [
    ...ships.map(s => s.animation),
    ...weaps.map(w => w.animation),
    fakeAnim('x', { normal: { start: 0, length: 12 }, left: { start: 12, length: 12 }, right: { start: 24, length: 12 } }),
    fakeAnim('x', { normal: { start: 0, length: 36 }, left: { start: 0, length: 18 } }),
    fakeAnim('x', { normal: { start: 18, length: 18 }, right: { start: 0, length: 9 } }),
];
const animsFor = id => anims.map((a, i) => [a, i]).filter(([a]) => {
    const f = a.images.baseImage.frames;
    return [f.normal, f.left, f.right].every(r => !r || r.start + r.length <= frameCount(id));
}).map(([, i]) => i);

// Persistent hull pools per sheet (TS pose caches carry across cases).
const POOL = 6;
const pools = {};
for (const id of sheetIds) {
    pools[id] = [];
    for (let k = 0; k < POOL; k++) pools[id].push(hullFromAnimation(fakeAnim(id, {}), fakeGameData));
}

const TYPE_SETS_HIT = [['normal'], ['normal'], ['normal'], ['normal', 'pointDefense'], ['pointDefense'],
    ['debris'], ['custom_a'], ['normal', 'custom_b'], [], ['planetType', 'return_escorts']];
const TYPE_SETS_HURT = [['normal'], ['normal'], ['normal'], ['pointDefense'], ['pointDefense'], ['debris'],
    ['custom_a'], ['custom_b', 'planetType'], [], ['normal', 'pointDefense'], ['custom_b']];
const UUIDS = ['ship0', 'ship1', 'ship10', 'ship2', 'nova:128:projectile:9', 'nova:128:projectile:10',
    'nova:128:projectile:100', 'nova:128:entity:3', 'nova:128:entity:30', 'nova:128:projectile:7',
    'nova:129:projectile:8', 'A', 'b', 'ship3', 'nova:128:beam:4'];

function angleSample() {
    const r = rand();
    if (r < 0.1) return 0;
    if (r < 0.25) return new Angle(Math.floor(rand() * 36) * TWO_PI / 36).angle;
    if (r < 0.4) return new Angle((Math.floor(rand() * 36) + 0.5) * TWO_PI / 36).angle;
    if (r < 0.45) return new Angle((Math.floor(rand() * 12) + 0.5) * TWO_PI / 12).angle;
    return new Angle(rand() * 20 - 10).angle;
}

function centerSample() {
    const r = rand();
    const edge = () => (rand() < 0.5 ? 1 : -1) * (10000 - rand() * 80);
    if (r < 0.5) return [rand() * 18000 - 9000, rand() * 18000 - 9000];
    if (r < 0.7) return [edge(), rand() * 18000 - 9000];
    if (r < 0.85) return [rand() * 18000 - 9000, edge()];
    return [edge(), edge()];
}

// A size from 0 up (--negative: or below), the odd ones often.
const sizeOf = usual => {
    const r = rand();
    if (NEGATIVE && r < 0.35) return pick([-1, -50, -32768, -0.05, -rand() * 400]);
    return r < 0.55 ? pick([0, 0, 0.1, 0.05, 1e-7, 1e-13, 1, 64, 128, 1000, 32767]) : usual();
};
/** The same for a side of a polygon: 0, or MIN_EDGE at the least. */
const sideOf = usual => { const v = sizeOf(usual); return v && Math.abs(v) < MIN_EDGE ? Math.sign(v) * MIN_EDGE : v; };
const JITTER = [0, 0, 0, 1e-12, -1e-12, 1e-9, -1e-9, 1e-6, -1e-6, 2e-6, -2e-6];
/** Puts one extent of `col` on a border of the cells, or it just touching `other`. */
function toBorder(col, other) {
    const reach = c => Math.max(0, hullRadius(c.hull)), axis = pick(['x', 'y']), across = axis === 'x' ? 'y' : 'x', side = pick([-1, 0, 1]);
    let at;
    if (other && rand() < 0.5) {
        at = other[axis] + (side || 1) * (reach(col) + reach(other)) + pick(JITTER);
        if (rand() < 0.5) col[across] = other[across];
        stats.tangent++;
    } else {
        const cell = pick([64, 128]), pad = pick([0, 0, 1e-6]);
        at = Math.round(col[axis] / cell) * cell - side * (reach(col) + pad) + pick(JITTER);
        stats.borders++;
    }
    const p = new Position(axis === 'x' ? at : col.x, axis === 'y' ? at : col.y);
    col.x = p.x;
    col.y = p.y;
}

/**
 * Puts `other` at an end of the beam `col`: beyond it and nearly touching, or straight beside it, as near or far as the beam is long; and turns it nearly along the beam or across.
 * (Straight beside the end of one without width SAT has two edges, each of which can leave it to the other by a rounding, and calls a circle touching that is far off.)
 */
function toEnd(col, other) {
    if (rand() < 0.5) col.rot = new Angle(Math.floor(rand() * 8) * Math.PI / 4).angle;
    const [, width, length] = col.poly, along = [Math.sin(col.rot), -Math.cos(col.rot)], reach = Math.max(0, hullRadius(other.hull));
    const out = pick([-1, 1]), beside = rand() < 0.5, gap = beside ? pick([0, 0, 1e-13, -1e-13]) : reach * pick([1, 1, 0.98, 0.9, rand() * 3]) + pick([...JITTER, 0.005, 0.02]);
    const off = (beside ? reach + pick([1e-6, 0.01, rand() * Math.abs(length)]) : pick([0, 0, rand() * reach, reach])) * pick([-1, 1]) + pick([0, width / 2, -width / 2]), at = (out > 0 ? length : 0) + out * gap;
    const p = new Position(col.x + along[0] * at - along[1] * off, col.y + along[1] * at + along[0] * off);
    other.x = p.x;
    other.y = p.y;
    if (rand() < 0.7) other.rot = new Angle(col.rot + pick([0, 0, Math.PI / 2, Math.PI, Math.PI / 4]) + pick([0, 1e-15, 1e-12, -1e-12, 1e-9, -1e-7, 1e-5, -1e-3])).angle;
    // (Of types that meet.)
    col.meets = other.meets = true;
    stats.ends++;
}

// ------------------------------------------------------------ cases
const fileCases = [];
const tsOut = [], farOf = [];
const stats = { cases: 0, hits: 0, sweptHits: 0, multiPair: 0, pairs: 0, emits: 0, narrow: 0,
    sweptTimes: 0, endHitsWithSweepTime: 0, circles: 0, wrapCases: 0, borders: 0, tangent: 0, ends: 0,
    asked: 0, narrowOnly: 0, through: { 'radius 0': 0, 'radius over 500': 0, 'over the edge': 0, 'beam of no length or width': 0, 'beam of neither': 0, 'odd polygon': 0, 'below 0': 0 } };

for (let c = 0; c < CASES; c++) {
    const dt = rand() < 0.8 ? 1 / 60 : pick([0.05, 1 / 30, 0.1]);
    const [cx, cy] = centerSample();
    if (Math.abs(cx) > 9900 || Math.abs(cy) > 9900) stats.wrapCases++;
    const spread = 20 + rand() * (rand() < 0.5 ? 120 : 600);
    const n = 2 + Math.floor(rand() * 8);
    const used = new Set();
    const cols = [];
    for (let k = 0; k < n; k++) {
        let hull, h = null, r = null, poly = null;
        if (POLYGONS && rand() < 0.15) {
            // [kind, a, b]: 'beam' width a, length b; 'sq' reach a.
            if (rand() < 0.6) {
                const wide = () => rand() < 0.2 ? 0 : 1 + rand() * 8, long = () => 20 + rand() * (rand() < 0.5 ? 300 : 1200);
                const w = SHAPES ? sideOf(wide) : wide();
                const l = SHAPES ? sideOf(long) : long();
                poly = ['beam', w, l];
                hull = new CompositeHull([new SAT.Polygon(new SAT.Vector(0, 0), [
                    new SAT.Vector(-w / 2, 0), new SAT.Vector(-w / 2, -l),
                    new SAT.Vector(w / 2, -l), new SAT.Vector(w / 2, 0)])]);
            } else {
                const q = 10 + rand() * 400;
                poly = ['sq', q, 0];
                hull = new CompositeHull([new SAT.Polygon(new SAT.Vector(0, 0), [
                    new SAT.Vector(-q, -q), new SAT.Vector(q, -q),
                    new SAT.Vector(q, q), new SAT.Vector(-q, q)])]);
            }
            stats.polygons = (stats.polygons ?? 0) + 1;
        } else if (rand() < 0.18) {
            const usual = () => rand() < 0.1 ? rand() * 0.2 : 2 + rand() * 60;
            r = SHAPES ? sizeOf(usual) : usual();
            hull = new CompositeHull([new SAT.Circle(new SAT.Vector(0, 0), r)]);
            stats.circles++;
        } else {
            let tries = 0;
            do {
                h = pick(sheetIds);
                hull = pick(pools[h]);
            } while (used.has(hull) && ++tries < 50);
            if (used.has(hull)) continue;
            used.add(hull);
        }
        const options = h ? animsFor(h) : [];
        const a = h && rand() < 0.85 ? pick(options) : -1;
        const pos = new Position(cx + (rand() - 0.5) * spread, cy + (rand() - 0.5) * spread);
        const rot = angleSample();
        const turn = pick([-1, 0, 0, 1, 0.5, -0.25]);
        const speed = rand() < 0.15 ? 0 : rand() * (rand() < 0.5 ? 400 : 4000);
        const dir = rand() * TWO_PI;
        const col = { hull, h, r, poly, a, x: pos.x, y: pos.y, rot, turn,
            vx: speed * Math.cos(dir), vy: speed * Math.sin(dir),
            mv: rand() < 0.92, ph: rand() < 0.9 ? pick([0, 0, 1, 2]) : -1 };
        cols.push(col);
    }
    if (cols.length < 2) { c--; continue; }
    // Near-contact mode: put each collider at about the sum of the bounding
    // radii from an earlier one, so shape boundaries decide often.
    const contact = rand() < 0.45;
    if (contact) {
        for (let k = 1; k < cols.length; k++) {
            const target = cols[Math.floor(rand() * k)];
            const d = (hullRadius(cols[k].hull) + hullRadius(target.hull)) * (0.45 + rand() * 0.6);
            const dir = rand() * TWO_PI;
            const p = new Position(target.x + Math.cos(dir) * d, target.y + Math.sin(dir) * d);
            cols[k].x = p.x;
            cols[k].y = p.y;
        }
    }
    // Aim some movers through another collider (swept hits).
    for (const col of cols) {
        if (rand() < (contact ? 0.25 : 0.55)) {
            const target = pick(cols);
            if (target === col) continue;
            const L = 5 + rand() * 250;
            const dir = rand() * TWO_PI;
            const u = rand() * 1.3;
            const p = new Position(target.x + Math.cos(dir) * L * u + (rand() - 0.5) * 30,
                target.y + Math.sin(dir) * L * u + (rand() - 0.5) * 30);
            col.x = p.x;
            col.y = p.y;
            col.vx = Math.cos(dir) * L / dt;
            col.vy = Math.sin(dir) * L / dt;
        }
    }
    if (SHAPES) {
        for (let k = 0; k < cols.length; k++) if (rand() < 0.35) toBorder(cols[k], cols[k - 1]);
        for (const col of cols) if (col.poly?.[0] === 'beam' && rand() < 0.6) {
            const others = cols.filter(c => !c.poly), other = pick(rand() < 0.5 && others.some(c => c.r !== null) ? others.filter(c => c.r !== null) : others);
            if (other) toEnd(col, other);
        }
    }
    for (const col of cols) {
        const anim = col.a >= 0 ? anims[col.a] : undefined;
        poseHullFromMovement(col.hull, {
            position: { x: col.x, y: col.y }, rotation: { angle: col.rot }, turning: col.turn,
        }, anim);
    }
    // Entities: a uuid per collider; some uuids get a second collider (an
    // entity with a hitbox AND a separate hurtbox), some share one hull.
    const uuids = [...UUIDS];
    for (let i = uuids.length - 1; i > 0; i--) {
        const j = Math.floor(rand() * (i + 1));
        [uuids[i], uuids[j]] = [uuids[j], uuids[i]];
    }
    const colUuid = cols.map((_, i) => uuids[i]);
    for (let i = 1; i < cols.length; i++) {
        if (rand() < 0.1) colUuid[i] = colUuid[i - 1];
    }
    const hit = [], hurt = [];
    for (let i = 0; i < cols.length; i++) {
        const col = cols[i];
        const isHit = !col.poly && (rand() < 0.6 || !!col.meets);
        const isHurt = !isHit || rand() < 0.35;
        if (col.poly) {
            hurt.push({ i, uuid: colUuid[i], types: col.meets ? ['normal'] : pick(TYPE_SETS_HURT), sweep: null, proj: false });
            continue;
        }
        if (isHit) {
            const d = rand();
            const disp = d < 0.3 ? null : d < 0.8 ? [col.vx * dt, col.vy * dt] : [(rand() - 0.5) * 50, (rand() - 0.5) * 50];
            hit.push({ i, uuid: colUuid[i], types: col.meets ? ['normal'] : pick(TYPE_SETS_HIT), disp });
        }
        if (isHurt) {
            const d = rand();
            const sweep = d < 0.25 ? null : d < 0.3 ? [0, 0] : [col.vx * dt, col.vy * dt];
            hurt.push({ i, uuid: colUuid[i], types: pick(TYPE_SETS_HURT), sweep, proj: rand() < 0.75 });
        }
    }
    if (!hit.length || !hurt.length) { c--; continue; }
    // A hitbox uuid listed twice would be two rows of one entity: not
    // possible in a world, keep uuids unique per list.
    const uniq = list => list.filter((e, k) => list.findIndex(o => o.uuid === e.uuid) === k);
    const hitU = uniq(hit), hurtU = uniq(hurt);

    // ---- TS oracle
    const parts = [];
    const fc = findCollisions(
        hitU.map(e => e.disp ? [cols[e.i].hull, e.uuid, { vulnerableTo: new Set(e.types) }, { x: e.disp[0], y: e.disp[1] }]
            : [cols[e.i].hull, e.uuid, { vulnerableTo: new Set(e.types) }]),
        hurtU.map(e => e.sweep ? [cols[e.i].hull, e.uuid, { hitTypes: new Set(e.types) }, { x: e.sweep[0], y: e.sweep[1] }]
            : [cols[e.i].hull, e.uuid, { hitTypes: new Set(e.types) }]));
    parts.push('F:' + fc.map(p => `${p.initiator}>${p.receiver}` + (p.impact ? `@${hex(p.impact.x)},${hex(p.impact.y)}` : '')).join(';'));
    stats.pairs += fc.length;
    if (SHAPES) {
        const by = new Map([...hitU.map(e => ['i' + e.uuid, cols[e.i]]), ...hurtU.map(e => ['u' + e.uuid, cols[e.i]])]);
        const through = new Set(fc.map(p => `${p.initiator}>${p.receiver}`));
        for (const p of fc) {
            const two = [by.get('u' + p.initiator), by.get('i' + p.receiver)], is = f => two.some(f), t = stats.through;
            t['radius 0'] += is(c => hullRadius(c.hull) === 0);
            t['radius over 500'] += is(c => hullRadius(c.hull) > 500);
            t['over the edge'] += is(c => Math.abs(c.x) + hullRadius(c.hull) > 10000 || Math.abs(c.y) + hullRadius(c.hull) > 10000);
            t['beam of no length or width'] += is(c => c.poly?.[0] === 'beam' && !(c.poly[1] && c.poly[2]));
            t['beam of neither'] += is(c => c.poly?.[0] === 'beam' && !c.poly[1] && !c.poly[2]);
            t['odd polygon'] += is(c => /^odd|line/.test(c.h ?? ''));
            t['below 0'] += is(c => c.r < 0 || c.poly?.some(v => v < 0));
        }
        for (const a of hurtU) for (const b of hitU) {
            if (a.uuid === b.uuid || !a.types.some(t => b.types.includes(t))) continue;
            stats.asked++;
            // (Shapes that SAT calls touching, which one of the boxes or circles before it keeps apart.)
            if (!through.has(`${a.uuid}>${b.uuid}`) && !through.has(`${b.uuid}>${a.uuid}`) && cols[a.i].hull !== cols[b.i].hull && cols[a.i].hull.collides(cols[b.i].hull)) stats.narrowOnly++;
        }
    }
    if (fc.length >= 2) stats.multiPair++;
    stats.sweptHits += fc.filter(p => p.impact).length;

    const motion = col => [col.mv ? { velocity: { x: col.vx, y: col.vy }, position: { x: col.x, y: col.y } } : undefined,
        col.ph >= 0 ? { movementType: col.ph } : undefined];
    const emits = [];
    CollisionSystem.step(
        hitU.map(e => [cols[e.i].hull, e.uuid, { vulnerableTo: new Set(e.types) }, ...motion(cols[e.i])]),
        hurtU.map(e => [cols[e.i].hull, e.uuid, { hitTypes: new Set(e.types) }, e.proj ? {} : undefined, ...motion(cols[e.i])]),
        { delta_s: dt },
        (event, data, targets) => emits.push(`${targets[0]}<${data.other},${data.initiator ? 'i' : 'r'}`
            + (data.impact ? `@${hex(data.impact.x)},${hex(data.impact.y)}` : '')),
    );
    parts.push('S:' + emits.join(';'));
    stats.emits += emits.length;

    const nar = [];
    const narOut = [];
    // (Neither engine asks `collides` of two hulls whose bounding circles are apart; from there SAT calls a circle and
    // a polygon with next to no width touching, and Rust's boxes say no first.)
    const far = [];
    const apart = (p, q) => Math.hypot(p.x - q.x, p.y - q.y) > (hullRadius(p.hull) + hullRadius(q.hull)) * (1 + 1e-9) + 2e-6;
    for (let a = 0; a < hurtU.length; a++) {
        for (let b = 0; b < hitU.length; b++) {
            const ha = cols[hurtU[a].i].hull, hb = cols[hitU[b].i].hull;
            if (ha === hb) continue;
            if (SHAPES && apart(cols[hurtU[a].i], cols[hitU[b].i])) far.push(nar.length);
            // A polygon hurtbox never sweeps in the sim: collides only.
            if (cols[hurtU[a].i].poly) {
                const c1 = ha.collides(hb), c2 = hb.collides(ha);
                nar.push([a, b, null, null]);
                narOut.push(`${c1 ? 'c' : '-'}${c2 ? 'c' : '-'}`);
                stats.narrow++;
                continue;
            }
            const r = rand();
            const dx = r < 0.6 ? cols[hurtU[a].i].vx * dt - (hitU[b].disp ? hitU[b].disp[0] : 0) : (rand() - 0.5) * 400;
            const dy = r < 0.6 ? cols[hurtU[a].i].vy * dt - (hitU[b].disp ? hitU[b].disp[1] : 0) : (rand() - 0.5) * 400;
            nar.push([a, b, hex(dx), hex(dy)]);
            const c1 = ha.collides(hb), c2 = hb.collides(ha);
            const t = sweptHullTime(ha, hb, dx, dy);
            if (c1) stats.hits++;
            if (t !== undefined) stats.sweptTimes++;
            if (c1 && t !== undefined && t > 0) stats.endHitsWithSweepTime++;
            stats.narrow++;
            narOut.push(`${c1 ? 'c' : '-'}${c2 ? 'c' : '-'}${t === undefined ? 'u' : hex(t)}`);
        }
    }
    parts.push('N:' + narOut.join(';'));
    tsOut.push(parts.join('|'));
    farOf.push(far);
    stats.cases++;

    fileCases.push({
        dt: hex(dt),
        col: cols.map(col => ({ h: col.h, r: col.r === null ? null : hex(col.r),
            ...(col.poly ? { p: [col.poly[0], hex(col.poly[1]), hex(col.poly[2])] } : {}), a: col.a,
            x: hex(col.x), y: hex(col.y), rot: hex(col.rot), turn: hex(col.turn),
            vx: hex(col.vx), vy: hex(col.vy), mv: col.mv, ph: col.ph })),
        hit: hitU.map(e => [e.i, e.uuid, e.types, e.disp ? hex(e.disp[0]) : null, e.disp ? hex(e.disp[1]) : null]),
        hurt: hurtU.map(e => [e.i, e.uuid, e.types, e.sweep ? hex(e.sweep[0]) : null, e.sweep ? hex(e.sweep[1]) : null, e.proj]),
        nar,
    });
}

const dir = fs.mkdtempSync(path.join(process.env.COLLISION_DIFF_TMP ?? os.tmpdir(), 'collision-diff-'));
const casePath = path.join(dir, 'cases.json');
const outPath = path.join(dir, 'rust_out.txt');
fs.writeFileSync(casePath, JSON.stringify({
    sheets: Object.fromEntries(sheetIds.map(id => [id, sheets[id].hulls])),
    anims: anims.map(a => a.images.baseImage.frames),
    cases: fileCases,
}));
execFileSync(nativeBin, ['collision', casePath, outPath], { stdio: 'inherit' });
const rustOut = fs.readFileSync(outPath, 'utf8').split('\n').filter(l => l.length);
let bad = 0;
const near = (line, far) => {
    if (!far.length || !line) return line;
    const [f, s, n] = line.split('|'), each = n.slice(2).split(';');
    for (const k of far) each[k] = '..' + each[k].slice(2);
    return [f, s, 'N:' + each.join(';')].join('|');
};
for (let i = 0; i < tsOut.length; i++) {
    if (near(rustOut[i], farOf[i]) !== near(tsOut[i], farOf[i])) {
        if (bad < 5) {
            console.log(`MISMATCH case ${i}\n  ts:   ${tsOut[i]}\n  rust: ${rustOut[i]}`);
            fs.writeFileSync(path.join(dir, `case_${i}.json`), JSON.stringify(fileCases[i], null, 1));
        }
        bad++;
    }
}
if (rustOut.length !== tsOut.length) {
    console.log(`line count differs: ts ${tsOut.length}, rust ${rustOut.length}`);
    bad++;
}
const s = stats;
console.log(`cases ${s.cases}; findCollisions pairs ${s.pairs} (swept-only hits with impact ${s.sweptHits}); `
    + `multi-pair cases ${s.multiPair}; CollisionSystem emits ${s.emits}; narrowphase pairs ${s.narrow} `
    + `(end-position hits ${s.hits}, swept times ${s.sweptTimes}, end hits with sweep time > 0 ${s.endHitsWithSweepTime}); `
    + `circle hulls ${s.circles}; cases near the wrap ${s.wrapCases}`
    + (SHAPES ? `; pairs that may meet ${s.asked}, through both phases ${s.pairs} (${Object.entries(s.through).map(([k, n]) => `${k} ${n}`).join(', ')}), touching but kept apart before ${s.narrowOnly}; on a border ${s.borders}, just touching ${s.tangent}, at a beam's end ${s.ends}` : '')
    + (POLYGONS ? `; polygon hurtboxes ${s.polygons ?? 0}` : ""));
if (bad) {
    console.log(`COLLISION DIFF FAILED: ${bad} of ${tsOut.length} cases differ (case files in ${dir})`);
    process.exit(1);
}
fs.rmSync(dir, { recursive: true, force: true });
console.log(`COLLISION DIFF OK: all ${tsOut.length} cases identical`);
