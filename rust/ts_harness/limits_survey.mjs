#!/usr/bin/env node
// Every bound the Rust side puts on what data may say (NO_PANIC.md, "Counts and
// sizes"), against the largest value in the local game data, as TS novaparse
// loads it: with the plug-ins, and without.
//   node ts_harness/limits_survey.mjs [--no-plugins] [--rooms <nova_sim> [<an older nova_sim>]]
// --rooms also puts every hull of the data into rooms of 40 ships, whose bundle
// holds every record there is, and has the engine load them and run 3 ticks. A
// room it refuses (a feature not ported) is tried in the first system, and with half
// its ships at a time, until the hulls it refuses are alone. A room the older engine
// takes and this one refuses is a failure.
//
// LOCAL ONLY: the maxima go to the git-ignored rust/out/limits/. Printed is, per
// bound, "at least Nx" with N rounded down to 1, 2, 3, 5 or 10 of a power of ten.
// Exit 1 if a real value is over a bound. What only a pilot who collects the most of
// everything comes to (`together`) is said and no failure: it is refused, with a reason.
import './own_checkout.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { NovaParse } from 'novaparse';
import { GameDataAggregator } from 'nova/dist/src/server/parsing/game_data_aggregator.js';
import { FilesystemData } from 'nova/dist/src/server/parsing/filesystem_data.js';
import { buildSceneWorld, bundleText, copyOf, jsonSafe, makeBundle, RUST_DIR } from './scene_world.mjs';

const args = process.argv.slice(2);
const plugins = !args.includes('--no-plugins');
const engines = args.includes('--rooms') ? args.slice(args.indexOf('--rooms') + 1).filter(a => !a.startsWith('--')) : [];
const OUT = path.join(RUST_DIR, 'out/limits', plugins ? 'installed' : 'stock');
fs.mkdirSync(OUT, { recursive: true });
const NOVA = path.resolve(RUST_DIR, '../packages/nova');

// (The parser reports overrides by name: not wanted here.)
const say = console.log;
console.log = console.warn = console.error = console.info = () => { };

const parse = new NovaParse(path.join(NOVA, 'Nova_Data'), false, { novaFiles: 'Nova Files', novaPlugins: plugins ? 'Plug-ins' : null });
parse.resourceNotFoundFunction = () => { };
const agg = new GameDataAggregator([new FilesystemData(path.join(NOVA, 'objects')), parse], () => { });
agg.getSettings = async f => JSON.parse(await fs.promises.readFile(path.join(NOVA, 'settings', f), 'utf8'));

// The bounds, read from the source, so that this cannot go stale. `T::MAX`: of `impl T`.
const constant = (file, name) => {
    const [, type, own] = /^(?:(\w+)::)?(\w+)$/.exec(name);
    const text = fs.readFileSync(path.join(RUST_DIR, 'crates', file), 'utf8');
    const m = new RegExp(`const ${own}: \\w+ = (?:inline\\()?([^;)]+)\\)?;`).exec(type ? text.slice(text.indexOf(`impl ${type} {`)) : text);
    if (!m) throw new Error(`${file} has no ${name}`);
    const [a, shift] = m[1].replace(/_/g, '').split('<<').map(Number);
    return shift === undefined ? a : a * 2 ** shift;
};
const bounds = {};
/** `n`, one real value under a bound; `least`: the bound is a smallest. */
function see(what, file, name, n, where, least = false, together = false) {
    const b = bounds[what] ??= { limit: constant(file, name), least, together, real: undefined, where: undefined, seen: 0 };
    b.seen++;
    if (typeof n !== 'number' || Number.isNaN(n)) throw new Error(`${what}: ${n} in ${where}`);
    if (b.real === undefined || (least ? n < b.real : n > b.real)) Object.assign(b, { real: n, where });
}

const INTAKE = 'sim/src/intake.rs', SCENE = 'sim/src/scene.rs';
/** What intake::check walks. */
function walk(v, where) {
    if (typeof v === 'number') {
        see('a number, at most', INTAKE, 'MAX_NUMBER', Math.abs(v), where);
        if (v !== 0) see('a number but 0, at least', INTAKE, 'MIN_NUMBER', Math.abs(v), where, true);
    } else if (v && typeof v === 'object') {
        const keys = Object.keys(v);
        see('entries of a list or record', INTAKE, 'MAX_LIST', keys.length, where);
        for (const k of keys) walk(v[k], `${where}.${k}`);
    }
}

// ---------------------------------------------------------------- records
const TYPES = ['Ship', 'Weapon', 'Outfit', 'Asteroid', 'Planet', 'System', 'Govt', 'Dude', 'Fleet', 'Junk', 'Oops',
    'Mission', 'Pers', 'Cron', 'PlayerStart', 'Rank', 'SpriteSheet'];
const ids = await agg.ids;
const failed = {}, roids = new Map(), records = { Ship: new Map(), Outfit: new Map(), Weapon: new Map(), System: new Map() };
for (const type of TYPES) {
    see('entries of a list or record', INTAKE, 'MAX_LIST', ids[type].length, `every ${type}`);
    for (const id of ids[type]) {
        let r;
        try { r = jsonSafe(await agg.data[type].get(id)); } catch (e) { (failed[type] ??= []).push(`${id}: ${e.message}`); continue; }
        const at = `${type}.${id}`;
        walk(r, at);
        records[type]?.set(id, r);
        const owned = (n, k) => see('of an oütf or wëap aboard', INTAKE, 'MAX_OWNED', n, `${at}.${k}`);
        if (type === 'Ship') for (const [k, n] of Object.entries(r.outfits ?? {})) owned(n, k);
        if (type === 'Outfit') {
            owned(r.max, 'max');
            for (const [k, n] of Object.entries(r.weapons ?? {})) see('mounts one oütf gives', 'sim/src/systems/player/outfits.rs', 'MAX_MOUNTS', n, `${at}.${k}`);
        }
        if (type === 'Weapon') {
            see('kinds of submunition', SCENE, 'MAX_SUBMUNITION_KINDS', r.submunitions?.length ?? 0, at);
            for (const s of r.submunitions ?? []) see('submunitions at once', SCENE, 'MAX_SUBMUNITIONS', s.count, at);
        }
        if (type === 'Asteroid') {
            see('fragments of a röid', 'sim/src/systems/encounters.rs', 'MAX_FRAGMENTS', r.fragmentCount, at);
            see('boxes from a röid', 'sim/src/systems/encounters.rs', 'MAX_YIELD', r.yieldQuantity, at);
        }
        if (type === 'Asteroid') roids.set(id, r);
        // (An empty group counts as one.)
        if (type === 'Fleet') see('escorts of a flët', 'sim/src/systems/spawn.rs', 'MAX_FLEET_ESCORTS', r.escorts.reduce((n, e) => n + Math.max(e.min, e.max, 1), 0), at);
        if (type === 'Pers') {
            see("of an oütf in a përs' grant", 'sim/src/systems/player/board.rs', 'MAX_GRANT', r.grantCount, at);
            for (const w of r.weapons) for (const k of ['count', 'ammo']) if (w[k] !== undefined) owned(w[k], `weapons.${k}`);
        }
        const days = (n, k) => see('days of a date or a step', 'sim/src/systems/reputation.rs', 'MAX_DAYS', Math.abs(n), `${at}.${k}`);
        if (type === 'Mission') { days(r.datePostInc, 'datePostInc'); days(r.timeLimit, 'timeLimit'); }
        if (type === 'Cron') for (const [k, v] of Object.entries(r)) if (typeof v === 'number') days(v, k);
        if (type === 'PlayerStart') for (const [k, v] of Object.entries(r.date)) days(v, k);
    }
}

// What one röid can come to (encounters.rs `check_breaking`).
{
    const FILE = 'sim/src/systems/encounters.rs', TS_FIELD = 256; // asteroid_plugin.ts MAX_ASTEROIDS_PER_SYSTEM
    // (Math.round of anything under one and a half times the average.)
    const most = n => Math.max(0, Math.round(n * (1.5 - 2 ** -32)));
    let now = new Map([...roids.keys()].map(id => [id, [1, 0]])), breaks = 0;
    for (let grew = true; grew && breaks <= constant(FILE, 'MAX_BREAKS'); breaks++) {
        grew = false;
        now = new Map([...roids].map(([id, r]) => {
            const of = k => most(r.fragmentCount) * Math.max(0, ...r.fragments.map(f => now.get(f)?.[k] ?? 0));
            const n = [Math.max(1, of(0)), (r.yieldType ? most(r.yieldQuantity) : 0) + of(1)];
            grew ||= n[0] !== now.get(id)[0];
            return [id, n];
        }));
    }
    // (Some that break into several of their own kind would load, a few at a time:
    // MAX_ENDLESS. Here they show as over the bounds, so that somebody looks.)
    see("breaks of a röid's pieces", FILE, 'MAX_BREAKS', breaks, 'all');
    for (const [id, [pieces, boxes]] of now) {
        see('pieces of a röid', FILE, 'MAX_PIECES', pieces, id);
        see('boxes from a röid and its pieces', FILE, 'MAX_BOXES', boxes, id);
        see("pieces of a field's röids", FILE, 'MAX_FIELD_PIECES', pieces * TS_FIELD, id);
    }
}

// ---------------------------------------------------------------- tables (limits.rs)
{
    // (What spills has no limit. That every hull fits inline as it comes is for speed: an NPC's never spill.)
    const PARTS = 'sim/src/components.rs';
    const { Ship, Outfit, Weapon, System } = records;
    const mounts = outfits => new Set([...outfits].flatMap(o => Object.keys(Outfit.get(o)?.weapons ?? {})));
    for (const [id, system] of System) {
        const stellars = system.planets.length;
        see('stellars of a system: bribes', 'sim/src/systems/player/nav.rs', 'Bribes::MAX', stellars, id);
        see('stellars of a system: haggles', 'sim/src/systems/player/hail.rs', 'StellarHaggles::MAX', stellars, id);
    }
    for (const [id, s] of Ship) {
        const own = new Set(Object.entries(s.outfits ?? {}).filter(([, n]) => n > 0).map(([o]) => o));
        see('kinds of oütf a hull comes with, inline', PARTS, 'INLINE_OUTFITS', own.size, id);
        see('kinds of wëap a hull comes with, inline', PARTS, 'INLINE_WEAPONS', mounts(own).size, id);
    }
    for (const id of Weapon.keys()) {
        const seen = new Set(), next = [id];
        while (next.length) for (const s of Weapon.get(next.pop())?.submunitions ?? []) if (!seen.has(s.id)) { seen.add(s.id); next.push(s.id); }
        see("kinds in a wëap's submunition chains", 'sim/src/groups.rs', 'MAX_SUB_KINDS', seen.size, id);
    }
    see('kinds of bomb', 'sim/src/systems/player/ship.rs', 'Fuses::MAX', [...Outfit.values()].filter(o => o.bomb || o.nonlethalBomb).length, 'all');
}

// ---------------------------------------------------------------- rlëD
const space = await parse.idSpace;
if (space instanceof Error) throw space;
for (const [id, r] of Object.entries(space['rlëD'])) {
    const [w, h] = r.size, n = r.numberOfFrames;
    const RLED = 'novaparse/src/rled.rs';
    see("pixels of a rlëD's frame", RLED, 'MAX_FRAME_PIXELS', w * h, id);
    see("frames of a rlëD", RLED, 'MAX_FRAMES', n, id);
    // (drawn is what the header says, or fewer: a run past the frame's end is dropped)
    see("pixels of a rlëD's frames", RLED, 'MAX_SHEET_PIXELS', w * h * n, id);
}

// ---------------------------------------------------------------- rooms
const rooms = [];
if (engines.length) {
    const hulls = [...ids.Ship].sort(), PER = 40;
    const systems = [...ids.System].sort();
    let kept = false;
    const todo = [], file = path.join(OUT, 'bundle.json'), inputs = path.join(OUT, 'inputs.json');
    fs.writeFileSync(inputs, JSON.stringify({ ships: [], frames: [[], [], []] }));
    for (let i = 0; i < hulls.length; i += PER) todo.push({ hulls: hulls.slice(i, i + PER), system: systems[todo.length % systems.length] });
    for (const room of todo) {
        const some = room.hulls;
        try {
            const scene = {
                name: 'room', system: room.system, slice: 'missions', ticks: 3, inputSeed: 1, ships: [],
                npcs: some.map((shipId, k) => ({
                    uuid: `npc${k}`, shipId, aiType: 3, govt: [...ids.Govt].sort()[k % 2], x: (k % 8) * 400, y: Math.floor(k / 8) * 400,
                    rotation: 0, vx: 0, vy: 0,
                })),
            };
            const { world } = await buildSceneWorld(scene, 'reduced', [], agg);
            const bundle = copyOf(await makeBundle(scene, world, agg));
            walk(bundle, 'bundle');
            see('fixedDeltaMs', SCENE, 'MAX_DELTA_MS', bundle.fixedDeltaMs, 'bundle');
            for (const e of bundle.genesis.entities) {
                for (const [k, s] of e.components.WeaponsStateComponent ?? []) see('of an oütf or wëap aboard', INTAKE, 'MAX_OWNED', s.count, `${e.uuid}.${k}`);
            }
            const load = hulls => {
                const gone = new Set(some.flatMap((h, k) => hulls.includes(h) ? [] : [`npc${k}`]));
                fs.writeFileSync(file, JSON.stringify({ ...bundle, order: bundle.order.filter(u => !gone.has(u)),
                    genesis: { ...bundle.genesis, entities: bundle.genesis.entities.filter(e => !gone.has(e.uuid)) } }));
                const said = engines.map(bin => {
                    const r = spawnSync(bin, ['run', file, inputs, path.join(OUT, 'trace.jsonl')], { encoding: 'utf8', maxBuffer: 1 << 26 });
                    return r.status === 0 ? 'ok' : (r.stderr + r.stdout).split('\n').filter(l => l.trim())[0] ?? `exit ${r.status}`;
                });
                rooms.push({ system: room.system, hulls, engines: said });
                // (for bench/load_cost.sh)
                if (said[0] === 'ok' && hulls.length === PER && !kept) kept = !fs.copyFileSync(file, path.join(OUT, 'room.json'));
                return said[0] === 'ok';
            };
            const split = hulls => {
                if (load(hulls) || hulls.length === 1) return;
                const half = Math.ceil(hulls.length / 2);
                split(hulls.slice(0, half));
                split(hulls.slice(half));
            };
            if (room.system === systems[0]) split(some);
            else if (!load(some)) todo.push({ hulls: some, system: systems[0] });
        } catch (e) {
            rooms.push({ ...room, ts: String(e.stack ?? e) });
        }
    }
}

// ---------------------------------------------------------------- report
fs.writeFileSync(path.join(OUT, 'maxima.json'), JSON.stringify({ bounds, rooms, failed }, null, 1));
let bad = 0;
const floor = x => {
    const p = 10 ** Math.floor(Math.log10(x)), d = x / p;
    return (d >= 5 ? 5 : d >= 3 ? 3 : d >= 2 ? 2 : 1) * p;
};
for (const [what, { limit, real, least, seen, together }] of Object.entries(bounds)) {
    const times = least ? real / limit : real > 0 ? limit / real : Infinity;
    if (!(times >= 1) && !together) bad++;
    const n = times === Infinity ? 'nothing above 0' : times >= 1000 ? 'at least 1000x' : times >= 1 ? `at least ${floor(times)}x` : together ? 'can come to more' : 'OVER THE BOUND';
    say(`${what.padEnd(32)} ${String(limit).padEnd(18)} ${n}   (${seen} values)`);
}
if (rooms.length) {
    const ran = new Set(rooms.flatMap(r => !r.ts && r.engines[0] === 'ok' ? r.hulls : [])).size;
    const worse = rooms.filter(r => !r.ts && r.engines[0] !== 'ok' && r.engines[1] === 'ok').length;
    bad += worse;
    say(`rooms: ${ran === ids.Ship.length ? 'every hull' : 'not every hull (see maxima.json)'} loaded and run; `
        + `rooms the older engine takes and this one refuses: ${worse}`);
}
say(bad ? 'FAILED' : 'OK');
process.exitCode = bad ? 1 : 0;
