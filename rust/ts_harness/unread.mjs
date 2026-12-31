#!/usr/bin/env node
// Does the TypeScript read what the engine lets a bundle say unread (sim::known PASSES)?
//   node rust/ts_harness/unread.mjs [--jobs N] [--also <path>] [scenes...]     (none: all of them)
//
// Every scene is played in TS alone. On every field that is excepted, of every entity of its genesis and of the data
// itself, lies a trap: a read of it in a tick (by a system or an input) is told, with who reads. What a trap cannot be laid
// on, or is read and leads nowhere (NONSENSE), holds nonsense in a second run, whose digests and trace must be the first's.
// Exit 1: something is read, or an exception was in no scene. --also AsteroidData.strength: one more, which must be told;
// with --change: by the second run.
// Then each exception is played once more, in one scene that has it, with a tick that does read it (`broken`): that must be
// told too, or this check would say "unread" of anything.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = import.meta.dirname, args = process.argv.slice(2);
const option = (name, otherwise) => { const i = args.indexOf(name); return i < 0 ? otherwise : args.splice(i, 2)[1]; };
const JOBS = Number(option('--jobs', 6)), ALSO = option('--also'), BREAK = option('--break'), CHILD = args.includes('--child') && !!args.splice(args.indexOf('--child'), 1);
const known = fs.readFileSync(path.join(here, '../crates/sim/src/known.rs'), 'utf8');
// (A template's movement is no matter of who reads it: plant 247.)
const PASSES = [...known.split('pub const PASSES')[1].split('\n];')[0].matchAll(/^    \(Of::(?!SpawnTemplate)\w+, "([^"]+)"/gm)].map(m => m[1]);
if (ALSO) PASSES.push(ALSO);
/** What nonsense a value is made for the second run; undefined: it is taken away. */
const NONSENSE = {
    HitboxHullComponent: hull => { hull.stampPose(1e6, -1e6, 1, 1, undefined); },
    // (Read, for the AsteroidBreakEvent, which is the display's.)
    'AsteroidData.particles': () => ({ count: 77, color: 1 }),
    'AsteroidData.explosion': () => 'nova:1',
    // (Read, for a StatusMessage.)
    'PlanetData.name': () => 'nonsense',
    // (That it is there is read, and `known.rs` compares it.)
    'AsteroidData.debrisAnimation': a => a && { nonsense: true },
};
if (ALSO && args.includes('--change')) NONSENSE[args.splice(args.indexOf('--change'), 1) && ALSO] = v => v + 1;

if (!CHILD) {
    const scenes = args.length ? args : fs.readdirSync(path.join(here, '../scenes')).filter(f => f.endsWith('.json')).map(f => path.join(here, '../scenes', f));
    const rows = [], failed = [];
    const all = async (list, options, told) => Promise.all(Array.from({ length: JOBS }, async () => {
        for (let one; (one = list.shift());) {
            const scene = one.scene ?? one;
            await new Promise(done => {
                // (The largest scenes need more than half of 4 GB, which is what node gives itself where memory is capped.)
                const p = spawn(process.execPath, ['--max-old-space-size=4096', fileURLToPath(import.meta.url), '--child', ...options(one), ...ALSO ? ['--also', ALSO] : [], ...ALSO in NONSENSE ? ['--change'] : [], scene], { stdio: ['ignore', 'pipe', 'pipe'] });
                let said = '', wrong = '';
                p.stdout.on('data', d => { said += d; });
                p.stderr.on('data', d => { wrong += d; });
                p.on('close', (code, signal) => {
                    let row;
                    // (Killed, it has no code; and half a line is no answer.)
                    try { row = code === 0 && JSON.parse(said); } catch { /* told below */ }
                    if (row) told(row, one); else failed.push(`${scene}: ended with ${signal ?? code} after ${said.length} characters: ${wrong.trim().split('\n').slice(-3).join(' ')}`);
                    done();
                });
            });
        }
    }));
    await all(scenes, () => [], (row, scene) => rows.push({ ...row, scene }));
    let bad = failed.length;
    for (const f of failed.splice(0)) console.log(`NOT PLAYED ${f}`);
    for (const p of PASSES) {
        const there = rows.filter(r => r.laid[p]), read = there.filter(r => r.read[p]);
        if (!there.length || read.length) bad++;
        console.log(`${!there.length ? 'NOWHERE' : read.length ? 'READ   ' : 'unread '} ${p}: in ${there.length} scenes${read.length ? `, told in ${read.length}: ${read[0].name}, ${read[0].read[p]}` : ''}`);
    }
    // (In the smallest scene that has it; a hull matters only where something hits.)
    const size = r => fs.statSync(r.scene).size, by = rows.sort((a, b) => size(a) - size(b));
    const broken = PASSES.flatMap(what => by.filter(r => r.laid[what] && (what !== 'HitboxHullComponent' || r.name === 'combat')).slice(0, 1).map(r => ({ what, scene: r.scene })));
    await all(broken, b => ['--break', b.what], (row, b) => {
        if (!row.read[b.what]) { bad++; console.log(`NOT TOLD ${b.what}: a tick of ${row.name} that reads it goes unseen`); }
        else console.log(`told    ${b.what}: broken in ${row.name}: ${row.read[b.what].slice(0, 60)}`);
    });
    for (const f of failed.splice(0)) { bad++; console.log(`FAILED ${f}`); }
    console.log(bad ? `${bad} BAD` : `UNREAD OK (${rows.length} scenes, ${PASSES.length} exceptions)`);
    process.exit(bad ? 1 : 0);
}

const { applyInputs, buildSceneWorld, componentsOf, traceLine } = await import('./scene_world.mjs');
const { applyPlayerRecords, recordsByTick, stageRecords } = await import('./player_scene.mjs');
const { stageInputShips } = await import('./missions_scene.mjs');
const { readScene } = await import('./visitors.mjs');
const { withoutDropped } = await import('./dropped.mjs');
const { digestLine } = await import('./digest.mjs');
const say = console.log, file = args[0], name = path.basename(file, '.json'), laid = {}, read = {};
console.log = console.warn = console.info = console.debug = () => { };
const to = path.join(os.tmpdir(), `unread_${process.pid}_${name}.json`);
const made = spawnSync(process.execPath, [path.join(here, 'record_inputs.mjs'), file, to], { encoding: 'utf8' });
if (made.status !== 0) throw new Error(`record_inputs: ${made.stderr.slice(-300)}`);
const inputs = JSON.parse(fs.readFileSync(to, 'utf8'));
fs.rmSync(to);

let ticking = false;
let first = false;
/** The one reader that the engine has too: in the first step of a room that nobody has stepped, a stellar without an AnimationComponent gets this one (`planet_providers`). */
const OURS = { 'PlanetData.animation': /^(Object\.)?factory \(?planet_plugin\.js/ };
/** --break: what a tick reads of it. A trap needs no more; nonsense must change the tick, as a rule would that goes by it. */
let broken = [];
function readBroken(world) {
    for (const [at, last] of broken) {
        const v = JSON.stringify(at[last]) ?? '';
        if (!(BREAK in NONSENSE)) continue;
        const mover = [...world.entities.values()].flatMap(e => [...e.components]).find(([c]) => c.name === 'MovementState')?.[1];
        if (mover) mover.turning = [...v].reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 1009, 7) / 1009;
    }
}
/** A trap on `of[field]`. */
function trap(of, field, what) {
    if (!of || typeof of !== 'object' || !(field in of) || Object.getOwnPropertyDescriptor(of, field)?.get) return;
    let value = of[field];
    Object.defineProperty(of, field, { configurable: true, enumerable: true, set: v => { value = v; }, get: () => {
        if (ticking && !read[what]) {
            const by = new Error().stack.split('\n').slice(2, 6).map(l => l.trim().replace(/^at /, '').replace(/\(?file:\S*\/(\S+?)\)?$/, '$1')).join(' < ');
            if (!(first && OURS[what]?.test(by))) read[what] = by;
        }
        return value;
    } });
    laid[what] = true;
}
const DATA = [['Planet', 'PlanetData'], ['Asteroid', 'AsteroidData']];
const STATS = ['Shield', 'Armor', 'Fuel', 'Ionization'];
/** On all that is excepted in component `comp` of value `value`; or nonsense in its place. */
function lay(comp, value, nonsense) {
    for (const p of PASSES) {
        const [of, ...way] = p.replaceAll('[]', '').split('.');
        if (!way.length || of !== (STATS.includes(comp) ? 'Stat' : comp)) continue;
        const at = way.slice(0, -1).reduce((v, k) => v?.[k], value), last = way.at(-1);
        if (p === BREAK && at && last in at) broken.push([at, last]);
        if (!(p in NONSENSE)) { if (!nonsense) trap(at, last, p); }
        else if (nonsense && at && last in at) { at[last] = NONSENSE[p](at[last]); laid[p] = true; }
    }
}

async function play(nonsense) {
    broken = [];
    const scene = readScene(file), log = structuredClone(inputs);
    const { world, gameData } = await buildSceneWorld(scene);
    await stageRecords(world, log);
    await stageInputShips(scene, world, gameData, log);
    // (TS finds whose a picture is by the object, `animationRef`, and keeps it: asked before the data get another for the one a box here has.)
    digestLine(world, 0);
    for (const [, entity] of world.entities) {
        for (const [component, value] of entity.components) {
            const comp = component.name;
            if (nonsense && comp in NONSENSE) { laid[comp] = true; NONSENSE[comp](value); }
            // (Of data, below: its component is the data's own.)
            if (!DATA.some(([, d]) => d === comp)) lay(comp, value, nonsense);
        }
    }
    // (Nobody poses a hull any more.)
    if (BREAK === 'HitboxHullComponent') for (const [, e] of world.entities) for (const [c, hull] of e.components) if (c.name === BREAK) hull.stampPose = () => { };
    const seen = new Set();
    for (const [kind, comp] of DATA) {
        const all = ((await gameData.ids)[kind] ?? []).map(id => gameData.data[kind].getCached(id));
        for (const [, e] of world.entities) for (const [c, v] of e.components) if (c.name === comp) all.push(v);
        for (const d of all) if (d && !seen.has(d)) { seen.add(d); lay(comp, d, nonsense); }
    }
    const by = recordsByTick(withoutDropped(log)), out = [];
    for (let t = 0; t < log.frames.length; t++) {
        ticking = !nonsense;
        first = t === 0;
        applyInputs(world, scene, log.frames[t]);
        applyPlayerRecords(world, by, t);
        readBroken(world);
        world.step();
        ticking = false;
        out.push(digestLine(world, t + 1).hash, JSON.stringify(traceLine(world, t + 1)));
    }
    return out;
}
const straight = await play(false), other = await play(true);
const at = straight.findIndex((l, i) => l !== other[i]);
if (at >= 0) for (const n of Object.keys(NONSENSE)) if (laid[n]) read[n] = `tick ${(at >> 1) + 1} is another`;
say(JSON.stringify({ name, laid, read }));
process.exit(0);
