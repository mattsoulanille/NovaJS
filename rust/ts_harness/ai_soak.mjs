// AI soak: random ai-stage scenes from seeds, each run TS (reduced world)
// vs Rust native vs Rust wasm: traces compared bit for bit every tick, the
// whole-state digest every DIGEST_EVERY ticks (default 60) and at the end.
//   node ai_soak.mjs <firstSeed> <count> <npcs> <ticks> [outDir] [--rollback] [--arrivals] [--outfits] [--dense] [--ai2]
// --rollback adds the rollback check (trace and digest, every tick), natively
// and in wasm, and rollbacks over guessed inputs all through the run in wasm,
// from one slot and from a ring (run_wasm.mjs --rollback-many, --rollback-ring).
// Combat-remainder options (default off; any of them runs the combat2
// slice, with the patches of the matching per-feature scene, deep-merged in
// this order): --rockets (rockets_quadrant), --subs (submunitions),
// --ionization, --explosions (ship_explosion), --pd (point_defense), --cloak
// (cloak; plus a quarter of the NPCs become Shrike Ghosts, a fifth of the
// cloak-capable NPCs start cloaked), --beams (beams). The base scene's draws come first, so
// a seed's base layout is the same with or without options. With --arrivals
// they keep the departures and gravity but not the spawner (refused in combat2).
// --arrivals (travel track) runs the travel stage: departures (about half
// the NPCs get a departAt inside the run), the npc spawner topping the
// traffic back up to the scene's NPC count (jump-in arrivals under the
// arrival brake; at 110 the ship cap refuses them), and gravity on 0-2
// planets; about 40% of seeds fly in nova:129, whose hypergate stages gate
// arrivals. The scene draws without it are unchanged.
// --outfits (ship track) runs the ship stage (combat2 + ship and outfit
// state; with --arrivals and the combat2 options too), every ship with a random loadout
// (`randomLoadout`: weapons with ammo or energy, handling / armour / fuel /
// repair / sensor outfits, sometimes low fuel; puppets also cloaks and a
// hold), drawn from its own stream. Off by default: the scenes without it
// are unchanged.
// --refusals (needs --outfits) runs the room under the 'original' engine
// limits (128 shots, 64 beams, a refused shot costs its reload) and adds the
// simultaneous-fire Hail Racks and Fan Lances to about half the ships, with
// too few rounds or too little fuel for some (#479), from its own stream; the
// seed's line then counts the refusal reloads and dry volleys.
// --dense (dense track) packs the NPCs like the bench's dense<N> scenes
// (bench/gen_scenes.mjs makeDenseScene): rows on a tight jittered grid
// (150-210 px by seed), the two big hulls at random with the dense loadouts
// (each mount count varied by seed; a third of the seeds without the shield
// stack, so ships die in the crowd), two or three gövts, always on the ship
// stage. It replaces the scattered layout and the random loadouts; with
// --arrivals the departures, gravity and gate system stay but the spawner
// goes. The combat options, --outfits and --refusals work with it
// (`denseLoadout`): flak on every ship, Stub Guns whose shots split twice on
// most, beams, quadrant guns, cloaks, volley racks and state outfits, inside
// the sim's wëap and oütf caps. A quarter of the seeds still sit on the torus corner. The scenes
// without it are unchanged.
// --ai2 (NPC AI track) runs the ai2 stage on top of whatever scene the other
// options made (ai2SoakScene): AI types 1-4, random gövt flags (retreat at
// 25%, plunder, xenophobic, hypergates, scan masks), hull flags (stand-off,
// swarms, leaves without ammo, AI afterburner, shuttle, cloaking,
// inertialess), stellars that can't be landed on or are armed, and genesis
// state (passing through, holds, helpers, hulks, aggressors, the legacy AI),
// from its own stream. Whatever spawns may prefer hypergates, and some of it,
// from another stream, starts disabled (`addDerelicts`); the seed's line
// counts both (spawn_coverage.mjs). Every fourth seed has AI types that TS's AI does not know
// (`addOddAiTypes`). Off by default: the scenes without it are
// unchanged; the --ai2 scene of a seed is not what it was before spawners had
// derelicts and gates (run a seed noted down before that from its own commit).
// --asteroids and --encounters (track C) run the encounters stage, with any
// of the options above; each draws from its own stream, so the scenes
// without them are unchanged. --asteroids: a rock field of the seed's
// density, strength, fragments and yield, mining beams, rock-hitting fuses and
// scoops aboard (scenes/asteroid_mining.json's patches). --encounters: a
// reinforcement flet, held ships past their departAt, and a spawner with
// lone-lead flets, immune dudes, gated entries and pers (with --dense only
// the flet and the holds: see --dense on the spawner).
// --escorts, --bays (escorts track) run the escorts stage, on top of any
// other options, from their own streams. --escorts: about half the NPCs join
// an earlier one's (or a puppet's) fleet beside it, some at second hand, a
// quarter of those and a few loners under a random escort command.
// --bays: about a third of the ships become carriers with one or both
// synthetic bays and some rounds, some ships mount flak (point defense
// against fighters), and by seed the bays launch with a kick and the skiff
// hull runs away when out of ammo. The seed's line then counts what happened
// (escort_coverage.mjs).
// --real-fleets, --real-weapons (real-fight track) run the escorts stage, on
// top of any other options, from their own streams. --real-fleets: ships that
// lead or follow may cloak and be inertialess (without it the --escorts and
// --bays scenes of --ai2 keep both out of fleets), with devices that drain
// or that cover an area, on more hulls, some engaged at the start.
// --real-weapons: jammable homing missiles with every Seeker bit, jammers,
// sensor interference, submunitions fired at the nearest target, and
// tractors (beams and bolts of negative Impact, some long enough to pull).
// The seed's line then also counts what happened (real_coverage.mjs).
// --player (player track) runs the player stage on top of any other options:
// one or two players' ships with random pilots (player_scene.mjs `random`)
// near the thick of it, from their own stream (`playerSoakScene`). The seed's
// line then counts what happened to them (player_coverage.mjs).
// --voyages (player track) needs --player: its pilots also land, jump, cloak,
// board, hail and leave, others arrive, and the server changes the room
// (player_voyage_soak.mjs).
// --player-escorts (player-escorts track; needs --player) runs the
// player_escorts stage on top of any other options (`playerEscortsSoakScene`,
// from its own stream): the pilots get escorts (hired, captured, crippled,
// with cargo, some flying to a stellar, some whose pilot is gone), ships that
// fly with them under no order, sometimes a Warden with bays, and give
// orders. The seed's line then counts what happened
// (player_escort_coverage.mjs).
// --missions (track M) runs the missions stage on top of any other options
// (missionSoakScene), from its own stream: one to three ships hold a few
// missions, about 40% of the NPCs are ships of those (every goal, aux,
// untethered, sworn to attack their owner, boarded by it, jumping in late, an
// owner who left). The seed's line then counts what the missions did
// (mission_coverage.mjs). With --player the pilots have records, ranks, jünk and
// missions of their own, and send every mission input (pilotSoakScene).
// --barrels, on top of any other options and from its own stream
// (`barrelSoakScene`): two to four barrels for every class of gun on every hull,
// and in the stock loadout, so on every ship that is spawned and every fighter that
// is launched, fixed guns, turrets and point defense from both kinds of mount,
// some of it fast enough to go off in a ship's first tick. The seed's line then
// counts the new ships whose guns went from barrel to barrel (barrel_coverage.mjs).
// --visitors (needs --player), from its own stream (`visitorSoakScene`): one to three more
// pilots come in during the run, each with some of every kind of weapon there is
// (as the other options left them), a bay and its rounds, a jammer, a cloak or a bomb,
// beside a ship to shoot at, and fire all of it in turn; half of them have flak and a
// warship at hand that shoots missiles back. The seed's line then
// counts what pilots who arrived fired (arrival_coverage.mjs).
// --exclusive, on top of any other options and from its own stream
// (`exclusiveSoakScene`): some of the wëaps are exclusive (Flags3 0x0020), a few with
// bursts: always one that every spawned ship and fighter mounts, any others
// (guns, turrets, beams, missiles, flak, bays) by chance. The seed's line then counts
// who fired them (exclusive_coverage.mjs).
// --only-scenes: writes each <outDir>/<name>/scene.json, prints where, and plays nothing (kept_rooms.mjs).
// --bombs, on top of any other options and from its own stream
// (`bombSoakScene`): some of the wëaps are freefall bombs (Guidance 5), dropped
// or lobbed, with a fuse, a blast, bursts, or bombs they split into: always one
// that every spawned ship and fighter mounts, any others (guns, a turret,
// missiles, submunitions) by chance. The seed's line then counts who dropped them
// (bomb_coverage.mjs).
// --lists (needs --missions --player), on top of any other options and from its own stream
// (list_soak.mjs): every pilot's oütfs, wëaps, cargo, stellars, strings and routes are around
// the most a list holds inline and cross it both ways; --tiny-lists: around the 2 of the build of
// rust/tiny.sh. Every soak runs `nova_sim lists` and ends
// with how often each list crossed, in the run and in what was rolled back; `node
// ts_harness/list_soak.mjs <log>...` adds up the logs of several and fails on a 0.
// Needs nova_sim and sim_wasm.wasm built (rust/parity.sh builds both) under
// $CARGO_TARGET_DIR (default /mnt/data/cargo-target/rust-core).
//
// A scene from seed s: `npcs` AI 3 NPCs on the synthetic set (corsair /
// skiff / mote hulls; Concord, Raider and Amber Compact gövts), scattered
// over a square whose size grows with the count, a quarter of scenes
// centred on the torus corner so fights cross the wrap; 0-2 input-driven
// puppet ships (no gövt) among them. Prints one line per seed and a
// summary; exits 1 on any divergence.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { refusalCoverage } from './refusal_coverage.mjs';
import { escortCoverage } from './escort_coverage.mjs';
import { realCoverage } from './real_coverage.mjs';
import { playerCoverage } from './player_coverage.mjs';
import { voyageCoverage, voyageSoakScene } from './player_voyage_soak.mjs';
import { addCrossings, crossingLines, listSoakScene } from './list_soak.mjs';
import { playerEscortCoverage } from './player_escort_coverage.mjs';
import { missionCoverage } from './mission_coverage.mjs';
import { spawnCoverage } from './spawn_coverage.mjs';
import { barrelCoverage } from './barrel_coverage.mjs';
import { arrivalCoverage } from './arrival_coverage.mjs';
import { exclusiveCoverage } from './exclusive_coverage.mjs';
import { bombCoverage } from './bomb_coverage.mjs';
import { DENSE_LOADOUTS } from '../bench/gen_scenes.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const RUST = path.dirname(HERE);
const TARGET = process.env.CARGO_TARGET_DIR ?? '/mnt/data/cargo-target/rust-core';
const NATIVE = path.join(TARGET, 'release', 'nova_sim');
const WASM = path.join(TARGET, 'wasm32-unknown-unknown', 'release', 'sim_wasm.wasm');

// A stale build in the shared default target once made every seed "fail"
// (the old binary knew only two stages). Refuse a binary older than the
// newest Rust source rather than run it.
{
    let newest = 0;
    const walk = d => {
        for (const e of fs.readdirSync(d, { withFileTypes: true })) {
            const p = path.join(d, e.name);
            if (e.isDirectory()) walk(p);
            else if (/\.(rs|toml|json)$/.test(e.name)) newest = Math.max(newest, fs.statSync(p).mtimeMs);
        }
    };
    walk(path.join(RUST, 'crates'));
    newest = Math.max(newest, fs.statSync(path.join(RUST, 'slices.json')).mtimeMs);
    for (const bin of process.argv.includes('--only-scenes') ? [] : [NATIVE, WASM]) {
        if (!fs.existsSync(bin) || fs.statSync(bin).mtimeMs < newest) {
            console.error(`soak: ${bin} is missing or older than the Rust sources; build first (rust/parity.sh, or cargo build --release in $CARGO_TARGET_DIR=${TARGET})`);
            process.exit(2);
        }
    }
}

const args = process.argv.slice(2).filter(a => !a.startsWith('--'));
const rollback = process.argv.includes('--rollback');
const arrivals = process.argv.includes('--arrivals');
const outfits = process.argv.includes('--outfits');
const refusals = process.argv.includes('--refusals');
if (refusals && !outfits) {
    console.error('soak: --refusals needs --outfits (the ship stage)');
    process.exit(2);
}
const dense = process.argv.includes('--dense');
const ai2 = process.argv.includes('--ai2');
const asteroids = process.argv.includes('--asteroids');
const encounters = process.argv.includes('--encounters');
const escorts = process.argv.includes('--escorts');
const bays = process.argv.includes('--bays');
const realFleets = process.argv.includes('--real-fleets');
const realWeapons = process.argv.includes('--real-weapons');
const player = process.argv.includes('--player');
const voyages = process.argv.includes('--voyages');
if (voyages && !player) {
    console.error('soak: --voyages needs --player');
    process.exit(2);
}
const playerEscorts = process.argv.includes('--player-escorts');
if (playerEscorts && !player) {
    console.error('soak: --player-escorts needs --player (whose escorts they are)');
    process.exit(2);
}
const missions = process.argv.includes('--missions');
const barrels = process.argv.includes('--barrels');
const visitors = process.argv.includes('--visitors');
const exclusive = process.argv.includes('--exclusive');
const bombs = process.argv.includes('--bombs');
const tinyLists = process.argv.includes('--tiny-lists'), lists = tinyLists || process.argv.includes('--lists');
if (lists && !(player && missions)) {
    console.error('soak: --lists needs --player and --missions');
    process.exit(2);
}
const [first, count, npcs, ticks] = args.slice(0, 4).map(Number);
const outRoot = args[4] ?? fs.mkdtempSync(path.join(os.tmpdir(), 'ai-soak-'));

function mulberry32(a) {
    return () => {
        a |= 0; a = a + 0x6D2B79F5 | 0;
        let t = Math.imul(a ^ a >>> 15, 1 | a);
        t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
        return ((t ^ t >>> 14) >>> 0) / 4294967296;
    };
}

const HULLS = ['nova:129', 'nova:129', 'nova:128', 'nova:133'];
const GOVTS = ['nova:128', 'nova:128', 'nova:129', 'nova:129', 'nova:130'];

// [oütf, max count, ammo oütf, max rounds]: what a random loadout draws
// from (ship-track content plus the stock projectile weapons). No beams,
// point defense or bays (not ported); cloaks for puppets only (NPC
// cloaking is not ported).
const LOADOUT_POOL = [
    ['nova:128', 4], ['nova:129', 2, 'nova:130', 10], ['nova:132', 2], ['nova:135', 2],
    ['nova:136', 2], ['nova:137', 1], ['nova:170', 3], ['nova:171', 1], ['nova:172', 2],
    ['nova:173', 2], ['nova:174', 1], ['nova:175', 3], ['nova:176', 1, 'nova:177', 8],
];
const PUPPET_POOL = [...LOADOUT_POOL, ['nova:134', 1], ['nova:140', 1]];

/** A random loadout (`outfits`, maybe `fuel`, a puppet's `cargo`) drawn from
 * its own stream, so --outfits leaves the scene's placement untouched. */
export function randomLoadout(r, puppet) {
    const pool = [...(puppet ? PUPPET_POOL : LOADOUT_POOL)];
    const out = [];
    const k = 1 + Math.floor(r() * 5);
    for (let i = 0; i < k && pool.length; i++) {
        const [id, max, ammo, rounds] = pool.splice(Math.floor(r() * pool.length), 1)[0];
        out.push([id, 1 + Math.floor(r() * max)]);
        if (ammo) {
            out.push([ammo, Math.floor(r() * (rounds + 1))]);
        }
    }
    const spec = { outfits: out };
    if (r() < 0.3) {
        spec.fuel = Math.round(r() * 120);
    }
    if (puppet && r() < 0.5) {
        spec.cargo = [['food', 1 + Math.floor(r() * 20)], ['nova:128', Math.floor(r() * 5)]];
    }
    return spec;
}

/** --refusals: the simultaneous-fire weapons on top of a loadout (at most
 * 2 wëaps and 3 oütfs more, inside MOST_WEAPONS / MOST_OUTFITS). */
export function addVolleyWeapons(r, spec) {
    if (r() < 0.5) {
        spec.outfits.push(['nova:178', 4 + Math.floor(r() * 16)], ['nova:179', Math.floor(r() * 160)]);
    }
    if (r() < 0.4) {
        spec.outfits.push(['nova:180', 4 + Math.floor(r() * 16)]);
    }
}

export const COMBAT2_OPTIONS = {
    rockets: 'rockets_quadrant', subs: 'submunitions', ionization: 'ionization',
    explosions: 'ship_explosion', pd: 'point_defense', cloak: 'cloak', beams: 'beams',
};

function mergeInto(a, b) {
    for (const [k, v] of Object.entries(b)) {
        if (v && typeof v === 'object' && !Array.isArray(v) && a[k] && typeof a[k] === 'object'
            && !Array.isArray(a[k])) {
            mergeInto(a[k], v);
        } else {
            a[k] = v;
        }
    }
    return a;
}

/** The combat2 options of `argv` (names from COMBAT2_OPTIONS). */
export function combat2Options(argv) {
    return Object.keys(COMBAT2_OPTIONS).filter(o => argv.includes(`--${o}`));
}

// --arrivals: the spawner's düde entries (stageSpawnDude forms).
const SPAWN_ENTRIES = [
    { weight: 2, dude: 'nova:130' },
    { weight: 2, dude: { aiType: 3, govt: 'nova:128', ships: [{ id: 'nova:129', weight: 2 }, { id: 'nova:128', weight: 1 }] } },
    { weight: 1, dude: { aiType: 3, govt: 'nova:130', ships: [{ id: 'nova:133', weight: 1 }, { id: 'nova:129', weight: 1 }] } },
];
const GRAVITY_PLANETS = ['planet nova:128', 'planet nova:129', 'planet nova:133', 'planet nova:134'];
// About 40% of --arrivals seeds fly in nova:129 instead, whose working
// hypergate (planet nova:130) stages gate arrivals on the spawner.
const GATE_SYSTEM = 'nova:129';
const GATE_STELLAR = 'planet nova:137';
const GATE_GRAVITY_PLANETS = ['planet nova:130', 'planet nova:137'];

export function soakScene(seed, n, nTicks, opts = [], withArrivals = false, withOutfits = false,
    withRefusals = false) {
    const r = mulberry32(seed * 7919 + n);
    const pick = (a) => a[Math.floor(r() * a.length)];
    const span = 600 + 220 * Math.sqrt(n);
    const seam = r() < 0.25;
    const cx = seam ? 10000 : (r() - 0.5) * 4000;
    const cy = seam ? 10000 : (r() - 0.5) * 4000;
    const wrap = (v) => ((v + 10000) % 20000 + 20000) % 20000 - 10000;
    const place = () => ({
        x: Math.round(wrap(cx + (r() - 0.5) * span)),
        y: Math.round(wrap(cy + (r() - 0.5) * span)),
        rotation: Math.round((r() * 2 - 1) * Math.PI * 1000) / 1000,
        vx: Math.round((r() - 0.5) * 60),
        vy: Math.round((r() - 0.5) * 60),
    });
    const puppets = Math.floor(r() * 3);
    const ships = [];
    for (let i = 0; i < puppets; i++) {
        ships.push({ uuid: `ship${i}`, shipId: pick(['nova:128', 'nova:129']), ...place() });
    }
    const list = [];
    for (let i = 0; i < n; i++) {
        list.push({ uuid: `npc${i}`, shipId: pick(HULLS), aiType: 3, govt: pick(GOVTS), ...place() });
    }
    const scene = {
        name: `ai_soak_${seed}_${n}`, system: 'nova:128', slice: 'ai',
        ticks: nTicks, inputSeed: seed, ...(n > 100 ? { overShipCap: true } : {}), ships, npcs: list,
    };
    if (withArrivals) {
        const runMs = nTicks * 1000 / 60;
        for (const npc of list) {
            if (r() < 0.5) {
                npc.departAt = Math.round(500 + r() * runMs * 0.8);
            }
        }
        const gateSystem = r() < 0.4;
        const gravity = {};
        for (const p of gateSystem ? GATE_GRAVITY_PLANETS : GRAVITY_PLANETS) {
            if (r() < 0.25) {
                gravity[p] = 1 + Math.floor(r() * 5);
            }
        }
        Object.assign(scene, {
            name: `travel_soak_${seed}_${n}`, slice: 'travel', gravity,
            ...(gateSystem ? { system: GATE_SYSTEM } : {}),
            spawner: { targetCount: n, entries: SPAWN_ENTRIES },
        });
    }
    if (opts.length) {
        // The combat2 stage refuses the npc spawner (spawned ships would need
        // the combat-remainder components): --arrivals keeps departures,
        // gravity and the gate system only.
        delete scene.spawner;
        scene.slice = 'combat2';
        scene.name = `${withArrivals ? 'travel' : 'ai'}_soak_${seed}_${n}_${opts.join('_')}`;
        const patches = {};
        for (const o of Object.keys(COMBAT2_OPTIONS)) {
            if (opts.includes(o)) {
                const f = path.join(RUST, 'scenes', `${COMBAT2_OPTIONS[o]}.json`);
                mergeInto(patches, JSON.parse(fs.readFileSync(f, 'utf8')).patches ?? {});
            }
        }
        scene.patches = patches;
        if (opts.includes('cloak')) {
            for (const npc of list) {
                if (r() < 0.25) {
                    npc.shipId = 'nova:131';
                }
                // Shrike Ghosts carry the Veil; corsairs the patched Shadow Cloak.
                if ((npc.shipId === 'nova:131' || npc.shipId === 'nova:129') && r() < 0.2) {
                    npc.cloaked = true;
                }
            }
        }
    }
    if (withOutfits) {
        // --outfits: the ship stage (combat2 + ship and outfit state), a
        // random loadout on every genesis ship from its own stream.
        const lr = mulberry32(seed * 104729 + n + 1);
        for (const s of ships) Object.assign(s, randomLoadout(lr, true));
        for (const s of list) Object.assign(s, randomLoadout(lr, false));
        scene.name = `ship_${scene.name}`;
        scene.slice = 'ship';
    }
    if (withRefusals) {
        const vr = mulberry32(seed * 15485863 + n + 2);
        for (const s of [...ships, ...list]) addVolleyWeapons(vr, s);
        scene.name += '_refusals';
        scene.limits = 'original';
        // The original's ship cap (55 but pilots' own) is lower too.
        if (n + puppets > 55) scene.overShipCap = true;
    }
    return scene;
}

/** The oütfs that mount a wëap, and the most a soak ship has of each. */
const WEAPON_OUTFITS = new Set(['128', '129', '131', '132', '133', '138', '143', '144', '145', '146', '147', '149',
    '150', '175', '176', '178', '180'].map(id => `nova:${id}`));
const MOST_WEAPONS = 8, MOST_OUTFITS = 12;
/** What a mission's strings give and take in flight: every oütf. */
const OUTFITS = [...Array.from({ length: 25 }, (_, i) => `nova:${128 + i}`), ...Array.from({ length: 11 }, (_, i) => `nova:${170 + i}`)];
const weaponCount = outfits => outfits.filter(([id]) => WEAPON_OUTFITS.has(id)).length;

/** --dense with combat options, --outfits or --refusals: ship `s`'s dense
 * loadout re-made with what the options ask for. With --bays, room is left for its two bays and
 * their rounds. */
function denseLoadout(r, s, opts, withOutfits, withRefusals) {
    const on = o => opts.includes(o);
    const pick = a => a[Math.floor(r() * a.length)];
    const shield = r() < (on('explosions') ? 0.4 : 0.7);
    const out = s.outfits.filter(([id]) => !['nova:135', 'nova:137', 'nova:133'].includes(id)
        && (id !== 'nova:152' || shield)).map(e => [...e]);
    const add = (id, count, ...rounds) => {
        if (out.some(([o]) => o === id) || weaponCount(out) >= MOST_WEAPONS - 2
            || out.length + 1 + rounds.length > MOST_OUTFITS - 3) return;
        out.push([id, count], ...rounds);
    };
    if (on('pd')) add('nova:133', 1 + Math.floor(r() * 3));
    if (on('subs') && r() < 0.8) add('nova:149', 1 + Math.floor(r() * 3));
    if (withRefusals) {
        const volley = { outfits: [] };
        addVolleyWeapons(r, volley);
        const [rack, shells] = volley.outfits[0]?.[0] === 'nova:178' ? volley.outfits : [];
        if (rack) add(...rack, shells);
        const lance = volley.outfits.find(([id]) => id === 'nova:180');
        if (lance) add(...lance);
    }
    if (on('beams')) add(pick(['nova:131', 'nova:143', 'nova:144', 'nova:145']), 1 + Math.floor(r() * 2));
    if (on('rockets')) add(pick(['nova:146', 'nova:147']), 1 + Math.floor(r() * 2));
    delete s.cloaked;
    if (on('cloak') && r() < 0.3) {
        add(pick(['nova:134', 'nova:140']), 1);
        if (s.aiType !== undefined && r() < 0.5 && out.some(([id]) => id === 'nova:134' || id === 'nova:140')) s.cloaked = true;
    }
    if (withOutfits) {
        for (let k = Math.floor(r() * 3); k > 0; k--) {
            const [id, max] = pick([['nova:135', 2], ['nova:136', 2], ['nova:137', 1], ['nova:170', 3], ['nova:171', 1],
                ['nova:172', 2], ['nova:173', 2], ['nova:174', 1]]);
            add(id, 1 + Math.floor(r() * max));
        }
    }
    s.outfits = out;
}

/** --dense: the soak's scene for `seed`, its NPCs packed into a dense fight. */
export function denseSoakScene(seed, n, nTicks, withArrivals = false, opts = [], withOutfits = false,
    withRefusals = false) {
    const scene = soakScene(seed, n, nTicks, opts, withArrivals, withOutfits, withRefusals);
    const r = mulberry32(seed * 15485863 + n);
    // The crowd sits where the seed's scattered one did (the first NPC's
    // place, or the torus corner).
    const seam = r() < 0.25;
    const { x: x0, y: y0 } = scene.npcs[0];
    const cx = seam ? 10000 : x0, cy = seam ? 10000 : y0;
    const wrap = (v) => ((v + 10000) % 20000 + 20000) % 20000 - 10000;
    const spacing = 150 + Math.floor(r() * 61);
    const mortal = r() < 1 / 3;
    const govts = r() < 0.7 ? ['nova:128', 'nova:129'] : ['nova:128', 'nova:129', 'nova:130'];
    const cols = Math.ceil(Math.sqrt(n));
    const loadouts = {};
    for (const [hull, stock] of Object.entries(DENSE_LOADOUTS)) {
        loadouts[hull] = stock.filter(([id]) => !(mortal && id === 'nova:152'))
            // The missiles keep their stack: a launcher never runs dry here.
            .map(([id, count]) => [id, count > 100 ? count : 1 + Math.floor(r() * (count + 1))]);
    }
    scene.npcs = scene.npcs.map((npc, i) => {
        const shipId = r() < 0.5 ? 'nova:131' : 'nova:130';
        return {
            ...npc,
            shipId,
            govt: govts[Math.floor(r() * govts.length)],
            x: Math.round(wrap(cx + (i % cols - cols / 2) * spacing + (r() - 0.5) * 40)),
            y: Math.round(wrap(cy + (Math.floor(i / cols) - cols / 2) * spacing + (r() - 0.5) * 40)),
            outfits: loadouts[shipId],
        };
    });
    // The input-driven ships fly the same hulls, in the crowd.
    for (const s of scene.ships) {
        Object.assign(s, { shipId: 'nova:131', outfits: loadouts['nova:131'],
            x: Math.round(wrap(cx + (r() - 0.5) * cols * spacing)),
            y: Math.round(wrap(cy + (r() - 0.5) * cols * spacing)) });
    }
    if (opts.length || withOutfits) {
        const lr = mulberry32(seed * 67867979 + n);
        for (const s of [...scene.ships, ...scene.npcs]) denseLoadout(lr, s, opts, withOutfits, withRefusals);
        if (opts.includes('explosions')) {
            mergeInto(scene.patches, { Ship: { 'nova:130': { physics: { mass: 3000 } }, 'nova:131': { physics: { mass: 800 } } } });
        }
    }
    delete scene.spawner;
    scene.name = `dense_${scene.name}`;
    scene.slice = 'ship';
    return scene;
}

const STELLARS = { 'nova:128': ['nova:128', 'nova:129', 'nova:133', 'nova:134'], 'nova:129': ['nova:130', 'nova:137'] };

/** --ai2: turns the soak's scene for `seed` into one of the ai2 stage. */
export function ai2SoakScene(scene, seed, baseSlice = scene.slice) {
    const r = mulberry32(seed * 32452843 + scene.npcs.length);
    const odds = p => r() < p;
    const pick = a => a[Math.floor(r() * a.length)];
    if (!scene.spawner && odds(0.3) && scene.system !== GATE_SYSTEM) {
        // (--asteroids / --encounters patched the system it was in.)
        const sys = scene.patches?.System;
        if (sys?.[scene.system]) {
            sys[GATE_SYSTEM] = sys[scene.system];
            delete sys[scene.system];
        }
        scene.system = GATE_SYSTEM;
        // (... and --arrivals weighted its stellars.)
        if (scene.gravity) {
            const from = Object.keys(scene.gravity);
            scene.gravity = Object.fromEntries(GATE_GRAVITY_PLANETS.slice(0, from.length).map((p, i) => [p, scene.gravity[from[i]]]));
        }
        // (... and the defenders their stellar.)
        for (const n of scene.npcs) if (n.defends) n.defends = GATE_STELLAR;
        const fleets = Object.values(scene.defenseFleets ?? {});
        if (fleets.length) scene.defenseFleets = { [GATE_STELLAR]: fleets[0] };
    }
    const runMs = scene.ticks * 1000 / 60;
    const patches = scene.patches ??= {};
    const govt = {};
    for (const g of ['nova:128', 'nova:129', 'nova:130']) {
        govt[g] = {
            flags: {
                warshipsRetreatAt25: odds(0.4), plundersBeforeDestroying: odds(0.4),
                ...(odds(0.15) ? { xenophobic: true } : {}),
            },
            flags2: { prefersHypergates: odds(0.3), doesntUseHypergates: odds(0.15) },
            ...(odds(0.4) ? { scanMask: 1 + Math.floor(r() * 7) } : {}),
        };
    }
    if (scene.spawner) {
        scene.spawner = { ...scene.spawner, entries: [...scene.spawner.entries,
            { weight: 2, dude: { aiType: 1, govt: 'nova:128', ships: [{ id: 'nova:132', weight: 1 }, { id: 'nova:128', weight: 1 }] } },
            { weight: 2, dude: { aiType: 2, govt: 'nova:130', ships: [{ id: 'nova:129', weight: 1 }] } },
            { weight: 2, dude: { aiType: 4, govt: 'nova:129', ships: [{ id: 'nova:129', weight: 1 }, { id: 'nova:133', weight: 1 }] } }] };
    }
    const ship = {};
    for (const h of ['nova:128', 'nova:129', 'nova:130', 'nova:131', 'nova:132', 'nova:133']) {
        ship[h] = {
            aiFlags: {
                prefersStandoff: odds(0.25), swarms: odds(0.15), runsAwayWhenOutOfAmmo: odds(0.25),
                alwaysHasAfterburner: odds(0.2), shuttlesBetweenStellars: odds(0.15),
                ...(asteroids ? { destroysAsteroids: odds(0.7), scoopsAsteroidDebris: odds(0.7) } : {}),
                ...(odds(h === 'nova:131' ? 0.7 : 0.1) ? { cloak: { whenFlyingAround: odds(0.5),
                    onBurstReload: odds(0.4), whenRunningAway: odds(0.6) } } : {}),
            },
            ...(odds(0.15) ? { physics: { inertialess: true } } : {}),
            crew: Math.floor(r() * 40),
        };
    }
    const planet = {};
    for (const id of STELLARS[scene.system]) {
        planet[id] = {
            ...(odds(0.2) ? { flags: { canLand: false } } : {}),
            ...(odds(0.25) ? { govt: pick(GOVTS) } : {}),
            ...(odds(0.25) ? { weapon: { id: pick(['nova:131', 'nova:137', 'nova:142', 'nova:161']),
                firesOnlyWhenProvoked: odds(0.1) } } : {}),
        };
    }
    mergeInto(patches, { Govt: govt, Ship: ship, Planet: planet,
        Weapon: { 'nova:161': { ammoType: 'unlimited' },
            ...(odds(0.5) ? { 'nova:128': { shotDuration: 2600 } } : {}),
            ...(odds(0.3) ? { 'nova:128': { burstCount: 4, burstReload: 1500 } } : {}) } });
    const names = scene.npcs.map(n => n.uuid);
    for (const n of scene.npcs) {
        const a = r();
        n.aiType = a < 0.45 ? 3 : a < 0.62 ? 1 : a < 0.8 ? 2 : 4;
        if (odds(0.05)) n.govt = null;
        if (baseSlice !== 'ship' && !n.outfits && odds(0.15)) n.shipId = pick(['nova:131', 'nova:132']);
        const st = {};
        if (odds(0.25)) st.passingThrough = true;
        if (odds(0.2)) st.aggressor = pick(names.filter(u => u !== n.uuid));
        // (makeNpcShip's first decisions are staggered; most think early.)
        if (odds(0.7)) st.nextDecision = Math.round(r() * 1500);
        if (Object.keys(st).length) n.npcState = st;
        if (n.departAt === undefined && odds(0.15)) n.departAt = Math.round(500 + r() * runMs * 0.8);
        if (odds(0.08)) n.hold = pick(['shipOffer', 'rescue', 'missionGoal', 'reinforcement', 'defense']);
        if (odds(0.08)) n.assisting = { client: odds(0.1) ? 'nobody' : pick(names.filter(u => u !== n.uuid)),
            ...(odds(0.4) ? { fuelTo: 20 + Math.floor(r() * 100) } : {}) };
        if (odds(0.12)) n.armor = 1;
        else if (odds(0.05)) n.chooseRandomTarget = { interval: 500 + Math.floor(r() * 3000) };
        if (odds(0.05)) n.follow = true;
        if (odds(0.05)) n.shootAll = true;
    }
    scene.slice = 'ai2';
    scene.name = `ai2_${scene.name}`;
    return scene;
}

/** --ai2, of every fourth seed and from its own stream: AI types that TS's AI has no case for (npc_decision.ts: no `default`), of ships that are there,
 * of what spawns, and of the hulls themselves, which a ship flies with whose own is 0 or less, and a hull that its pilot leaves behind. */
export function addOddAiTypes(scene, seed) {
    if (seed % 4 !== 2) return;
    const r = mulberry32(seed * 49979687 + 11), odd = [0, 5, 7, 300, -2, 255, 256, 259, 32767, -32768], pick = () => odd[Math.floor(r() * odd.length)];
    for (const n of scene.npcs) if (n.aiType !== undefined && r() < 0.3) n.aiType = pick();
    for (const { dude } of scene.spawner?.entries ?? []) if (dude?.aiType !== undefined && r() < 0.4) dude.aiType = pick();
    for (const p of scene.spawner?.persEntries ?? []) if (r() < 0.4) p.aiType = pick();
    const hulls = ['nova:128', 'nova:129', 'nova:130', 'nova:131', 'nova:133'].filter(() => r() < 0.5);
    mergeInto(scene.patches ??= {}, { Ship: Object.fromEntries(hulls.map(h => [h, { inherentAI: pick() }])) });
}

/** --ai2, on the finished scene (whatever the other options added) and from
 * its own stream: hulks, ships of a gövt that starts disabled ("Drift Wrecks",
 * and by seed "Free Traders" too), among the ships there at the start and from
 * everything that spawns: the spawner's düdes, flëts and përs, a reinforcement
 * flët, the defence fleets. Some of a mission's rescues are hulks by its goal,
 * as the owner's client makes them. */
export function addDerelicts(scene, seed) {
    const r = mulberry32(seed * 67867967 + scene.npcs.length + 6);
    const odds = p => r() < p;
    const WRECKS = 'nova:131';
    const patches = scene.patches ??= {};
    if (odds(0.15)) mergeInto(patches, { Govt: { 'nova:130': { flags: { startsDisabled: true } } } });
    for (const n of scene.npcs) {
        if (n.govt && !n.shootAll && !n.components && odds(0.05)) n.govt = WRECKS;
    }
    for (const e of scene.spawner?.entries ?? []) {
        if (!odds(0.3)) continue;
        if (e.fleet) e.fleet.govt = WRECKS;
        else if (typeof e.dude === 'object') e.dude.govt = WRECKS;
    }
    for (const p of scene.spawner?.persEntries ?? []) if (odds(0.3)) p.govt = WRECKS;
    for (const f of Object.values(patches.Fleet ?? {})) if (f.govt && odds(0.3)) f.govt = WRECKS;
    // (A gövt of no friends never calls its fleet: "Meridian" is its ally.)
    mergeInto(patches, { Govt: { [WRECKS]: { allies: odds(0.5) ? [1] : [], maxOdds: 50 } } });
    if (scene.stellarDefense && odds(0.3)) {
        for (const d of new Set(Object.values(scene.stellarDefense).map(x => x.dude))) mergeInto(patches, { Dude: { [d]: { govt: WRECKS } } });
    }
    for (const p of [...(scene.players ?? []), ...(scene.arrivals ?? [])]) {
        for (const [, input] of p.inputs ?? []) {
            const e = input.accepted ?? input.refused ?? input.aborted ?? input.record ?? input.capture ?? {};
            for (const s of [...(e.ships ?? []), ...(e.startedMissionShips ?? [])]) if (s.hold === 'rescue' && odds(0.5)) s.hulk = true;
        }
    }
    return scene;
}

/** --asteroids / --encounters on a finished soak scene. */
export function addEncounters(scene, seed, n, withAsteroids, withEncounters, isDense) {
    const patches = scene.patches ??= {};
    scene.slice = 'encounters';
    if (withAsteroids) {
        const r = mulberry32(seed * 32452843 + n + 3);
        const mining = JSON.parse(fs.readFileSync(path.join(RUST, 'scenes', 'asteroid_mining.json'), 'utf8')).patches;
        const { yieldType, debrisAnimation } = mining.Asteroid['nova:128'];
        mergeInto(patches, {
            System: { [scene.system]: { asteroids: 1 + Math.floor(r() * 5), asteroidTypes: ['nova:128'] } },
            Asteroid: { 'nova:128': {
                strength: 5 + Math.floor(r() * 60), mass: r() < 0.2 ? 0 : 10 + Math.floor(r() * 60),
                fragments: r() < 0.7 ? ['nova:128'] : [], fragmentCount: Math.round(r() * 25) / 10,
                ...(r() < 0.7 ? { yieldType, debrisAnimation, yieldQuantity: Math.floor(r() * 9) } : {}),
            } },
            Weapon: { 'nova:135': { asteroidMiner: r() < 0.5 }, 'nova:128': { asteroidMiner: r() < 0.3,
                damage: { knockback: r() < 0.5 ? 15 : 0 } } },
            Outfit: { 'nova:135': { miningScoop: true }, 'nova:136': { miningScoop: r() < 0.5 } },
        });
        // The only rock type breaks into itself: more than one piece each and
        // the crowd's blasts set off a chain reaction (seed 510 at 110 ships
        // had 460k rocks after 311 ticks; seed 942 at 20 ships, with blasts and
        // submunitions, wrote a 5.7 GB trace in 377 ticks). At most one piece
        // each, in every seed; the draw is kept, so nothing else moves.
        const rock = patches.Asteroid['nova:128'];
        rock.fragmentCount = Math.min(rock.fragmentCount, 1);
        if (r() < 0.5) mergeInto(patches, { Weapon: { 'nova:129': { seeker: { passOverAsteroids: true } } } });
        // The fight sits in the field (|x|, |y| < 3000), or its seam does.
        const all = [...scene.npcs, ...scene.ships];
        const { x: x0, y: y0 } = all[0];
        const wrap = v => ((v + 10000) % 20000 + 20000) % 20000 - 10000;
        const at = r() < 0.25 ? 3000 : 0;
        for (const s of all) {
            s.x = Math.round(wrap(s.x - x0 + at));
            s.y = Math.round(wrap(s.y - y0 + at));
        }
        scene.name += '_asteroids';
    }
    if (withEncounters) {
        const r = mulberry32(seed * 49979687 + n + 4);
        const none = [{ id: 'nova:129', min: 0, max: 0 }];
        const govt = () => ['nova:128', 'nova:129', 'nova:130'][Math.floor(r() * 3)];
        const fleet = () => ({ leadShip: r() < 0.7 ? 'nova:129' : 'nova:131', govt: r() < 0.1 ? null : govt(),
            escorts: r() < 0.5 ? none : [] });
        mergeInto(patches, {
            System: { [scene.system]: { reinforcements: { fleet: 'nova:128', delayFrames: 20 + Math.floor(r() * 500),
                regenerationDays: Math.floor(r() * 3) } } },
            Fleet: { 'nova:128': { leadShip: 'nova:129', govt: r() < 0.5 ? 'nova:128' : 'nova:129', escorts: none } },
        });
        for (const s of scene.npcs) {
            if (r() < 0.1) {
                s.hold = r() < 0.5 ? 'reinforcement' : 'shipOffer';
                s.departAt = Math.round(500 + r() * 8000);
            } else if (r() < 0.1) {
                s.leads = true;
            }
            if (r() < 0.05) s.immuneToPlayer = true;
        }
        if (!isDense) {
            const pers = (id, k) => ({ id, name: `Soak ${k}`, subtitle: '', ship: 'nova:129', govt: govt(), aiType: 3,
                chance: 100, ...(r() < 0.5 ? { credits: Math.floor(r() * 5000) } : {}), ...(r() < 0.3 ? { holdsForOffer: true } : {}),
                ...(r() < 0.5 ? { evenShare: true, activeOn: r() < 0.5 ? 'b5' : '!b5' } : {}) });
            const entries = [
                { weight: 2, fleet: fleet() },
                { weight: 1, fleet: fleet(), appearOn: 'b5' }, { weight: 1, fleet: fleet(), appearOn: '!b5' },
                { weight: 1, fleet: fleet(), roamingShare: true }, { weight: 1, fleet: fleet(), roamingShare: true, appearOn: 'b6' },
                { weight: 1, dude: { aiType: 3, govt: govt(), immuneToPlayer: true, booty: Math.floor(r() * 256),
                    ships: [{ id: 'nova:129', weight: 1 }, { id: 'nova:128', weight: 1, appearOn: '!b5' }] } },
            ];
            // (nextSpawn 100: a respawn in the first ticks; one on the genesis step is not a genesis Rust can load.)
            scene.spawner = { targetCount: n + 2, nextSpawn: r() < 0.5 ? 100 : -1, avgShips: n, entries,
                ...(r() < 0.6 ? { spawnBits: r() < 0.5 ? [5] : [5, 6] } : {}),
                persEntries: [pers('nova:128', 1), pers('nova:129', 2), pers('nova:130', 3)] };
            scene.rngSeed = seed;
        }
        // (Launching needs a pilot's demand: these are out already.)
        const planet = scene.system === 'nova:128' ? 'planet nova:128' : undefined;
        if (planet && r() < 0.6) {
            const names = scene.npcs.map(s => s.uuid);
            for (const s of scene.npcs) {
                if (r() >= 0.12) continue;
                s.defends = planet;
                s.hold = 'defense';
                if (r() < 0.7) s.defendsFrom = names[Math.floor(r() * names.length)];
            }
            if (r() < 0.5) scene.defenseFleets = { [planet]: { launched: 2, nextLaunch: 0 } };
        }
        scene.name += '_encounters';
    }
    return scene;
}

/** --escorts / --bays on a finished soak scene. */
export function escortSoakScene(scene, seed, n, withEscorts, withBays) {
    const wrap = (v) => ((v + 10000) % 20000 + 20000) % 20000 - 10000;
    const r = mulberry32(seed * 32452843 + n);
    const pick = (a) => a[Math.floor(r() * a.length)];
    const isAi2 = scene.slice === 'ai2';
    if (withEscorts) {
        // Flets with escorts, where the scene has flets (--encounters).
        const f = mulberry32(seed * 67867967 + n);
        const groups = () => Array.from({ length: 1 + Math.floor(f() * 2) }, () => {
            const min = Math.floor(f() * 3);
            return { id: ['nova:129', 'nova:128', 'nova:133', 'nova:130'][Math.floor(f() * 4)],
                min, max: min + Math.floor(f() * 3) };
        });
        for (const e of scene.spawner?.entries ?? []) if (e.fleet && f() < 0.7) e.fleet.escorts = groups();
        for (const e of Object.values(scene.patches?.Fleet ?? {})) if (f() < 0.7) e.escorts = groups();
        if (withBays && f() < 0.5) {
            for (const e of scene.spawner?.entries ?? []) if (e.fleet && f() < 0.5) e.fleet.leadShip = 'nova:130';
            for (const e of Object.values(scene.patches?.Fleet ?? {})) if (f() < 0.5) e.leadShip = 'nova:130';
        }
        const slots = {};
        const COMMANDS = ['formation', 'attack', 'defend', 'holdPosition', 'returnToBay'];
        scene.npcs.forEach((npc, i) => {
            const leaders = [...scene.ships, ...scene.npcs.slice(Math.max(0, i - 8), i)];
            if (r() < 0.5 && leaders.length) {
                const lead = pick(leaders);
                const slot = slots[lead.uuid] = (slots[lead.uuid] ?? -1) + 1;
                Object.assign(npc, {
                    formation: { leader: lead.uuid, slot }, govt: lead.govt ?? npc.govt,
                    x: Math.round(wrap(lead.x + (r() - 0.5) * 500)),
                    y: Math.round(wrap(lead.y + (r() - 0.5) * 500)),
                });
                if (lead.aiType !== undefined && r() < 0.8) {
                    npc.firingGroup = lead.firingGroup ??= lead.uuid;
                }
            }
            if (r() < (npc.formation ? 0.25 : 0.05)) {
                const command = pick(COMMANDS);
                npc.command = { command };
                if (command === 'attack' && r() < 0.5) npc.command.target = pick(scene.npcs).uuid;
            }
        });
    }
    if (withBays) {
        const b = mulberry32(seed * 49979687 + n);
        const kick = b(), runs = b() < 0.4;
        const swap = runs && !isAi2;
        const patches = scene.patches ??= {};
        if (kick < 0.6) {
            mergeInto(patches, { Weapon: { 'nova:133': { shotSpeed: kick < 0.3 ? 60 : 300 },
                'nova:141': { shotSpeed: kick < 0.15 ? 400 : 90 } } });
        }
        if (runs) {
            // (Before the ai2 stage the fighters' hull only: an NPC of it is refused.)
            mergeInto(patches, { Ship: { 'nova:128': { aiFlags: { runsAwayWhenOutOfAmmo: true },
                outfits: { 'nova:128': 0, 'nova:129': 1, 'nova:130': 1 + Math.floor(b() * 3) } } } });
        }
        // A quarter of the seeds: proximity-fused flak (at its own target, or
        // at anything point defense may hit).
        const fuse = mulberry32(seed * 86028121 + n)();
        if (fuse < 0.25) {
            mergeInto(patches, { Weapon: { 'nova:132': { proxRadius: 30, proxHitAll: fuse < 0.125 } } });
        }
        for (const s of [...scene.ships, ...scene.npcs]) {
            const isNpc = s.aiType !== undefined;
            if (swap && isNpc && s.shipId === 'nova:128') s.shipId = 'nova:129';
            const carrier = b() < 0.35, both = b(), flak = b() < 0.3;
            if (!carrier && !flak) continue;
            if (carrier) s.shipId = 'nova:130';
            s.outfits ??= [['nova:128', 1 + Math.floor(b() * 2)]];
            const has = new Set(s.outfits.map(([id]) => id));
            // Inside MOST_OUTFITS (12): with --outfits --refusals a loadout can already
            // hold 13, and the sim refuses more at load (MOST_WEAPONS likewise). Counts are drawn either way,
            // so the stream doesn't depend on the cap.
            const add = (id, count) => { if (!has.has(id) && s.outfits.length < MOST_OUTFITS
                && !(WEAPON_OUTFITS.has(id) && weaponCount(s.outfits) >= MOST_WEAPONS)) s.outfits.push([id, count]); };
            if (carrier) {
                if (both < 0.75) { add('nova:138', 1 + Math.floor(b() * 2)); add('nova:139', Math.floor(b() * 7)); }
                if (both > 0.6) { add('nova:150', 1); add('nova:151', 1 + Math.floor(b() * 2)); }
            }
            if (flak) add('nova:133', 1 + Math.floor(b() * 2));
        }
        if (swap && scene.spawner) {
            scene.spawner.entries = scene.spawner.entries.filter(({ dude }) => typeof dude !== 'string')
                .map(e => !e.dude ? e : ({ ...e, dude: { ...e.dude, ships: e.dude.ships.map(x => ({ ...x,
                    id: x.id === 'nova:128' ? 'nova:130' : x.id })) } }));
        }
    }
    // Nothing that leads or follows cloaks, and nothing that follows is
    // inertialess: --real-fleets' business, and kept out without it so these
    // scenes stay what they were. In half the seeds the Ghosts stay out of
    // every fleet, and keep their cloak and drive.
    if (isAi2 && !realFleets) {
        const loners = mulberry32(seed * 86028157 + n)() < 0.5;
        const GHOST = 'nova:131';
        if (loners) {
            for (const s of scene.npcs) if (s.shipId === GHOST) { delete s.formation; delete s.command; delete s.firingGroup; }
            for (const s of scene.npcs) {
                if (s.formation && [...scene.npcs, ...scene.ships].find(l => l.uuid === s.formation.leader).shipId === GHOST) {
                    delete s.formation;
                    delete s.firingGroup;
                }
            }
            for (const e of scene.spawner?.entries ?? []) if (e.fleet?.leadShip === GHOST) e.fleet.leadShip = 'nova:129';
        }
        const tame = Object.fromEntries(['nova:128', 'nova:129', 'nova:130', 'nova:131', 'nova:132', 'nova:133']
            .filter(h => !(loners && h === GHOST))
            .map(h => [h, { aiFlags: { cloak: { whenFlyingAround: false, onBurstReload: false, whenRunningAway: false } },
                physics: { inertialess: false } }]));
        const both = mulberry32(seed * 86028157 + n + 1)() < 0.5;
        // (Ghosts are bay fighters too: never inertialess with bays.)
        if (loners && withBays) tame[GHOST] = { physics: { inertialess: false } };
        // A hull no ship of a fleet flies keeps its flags in half the seeds.
        const flown = new Set();
        const byId = new Map([...scene.npcs, ...scene.ships].map(s => [s.uuid, s]));
        for (const s of scene.npcs) {
            if (s.formation) { flown.add(s.shipId); flown.add(byId.get(s.formation.leader).shipId); }
            if (s.command) flown.add(s.shipId);
        }
        for (const e of [...(scene.spawner?.entries ?? []).map(x => x.fleet), ...Object.values(scene.patches?.Fleet ?? {})]) {
            if (e) { flown.add(e.leadShip); for (const g of e.escorts ?? []) flown.add(g.id); }
        }
        if (withBays) for (const h of ['nova:128', 'nova:130', GHOST]) flown.add(h);
        for (const h of Object.keys(tame)) if (both && !flown.has(h)) delete tame[h];
        mergeInto(scene.patches ??= {}, { Ship: tame });
        for (const s of scene.npcs) if (!(loners && s.shipId === GHOST)) delete s.cloaked;
    }
    scene.slice = 'escorts';
    scene.name += `${withEscorts ? '_escorts' : ''}${withBays ? '_bays' : ''}`;
    return scene;
}

/** --real-fleets / --real-weapons on a finished soak scene. */
export function realSoakScene(scene, seed, n, withFleets, withWeapons) {
    const patches = scene.patches ??= {};
    const all = [...scene.ships, ...scene.npcs];
    const add = (s, id, count) => {
        s.outfits ??= [['nova:128', 1]];
        if (!s.outfits.some(([x]) => x === id) && s.outfits.length < MOST_OUTFITS
            && !(WEAPON_OUTFITS.has(id) && weaponCount(s.outfits) >= MOST_WEAPONS)) s.outfits.push([id, count]);
    };
    if (withFleets) {
        const r = mulberry32(seed * 15485867 + n);
        const HULLS = ['nova:128', 'nova:129', 'nova:130', 'nova:131', 'nova:133'];
        const ship = {};
        for (const h of HULLS) {
            const inertialess = r() < 0.35, flying = r() < 0.35, burst = r() < 0.15, running = r() < 0.2;
            ship[h] = { physics: { inertialess }, aiFlags: { cloak: { whenFlyingAround: flying, onBurstReload: burst, whenRunningAway: running } } };
        }
        const device = () => ({ cloak: { areaCloak: r() < 0.5, dropsShieldsOnActivate: r() < 0.3,
            shieldPerSecond: r() < 0.5 ? 0 : Math.floor(r() * 12), fuelPerSecond: r() < 0.6 ? 0 : Math.floor(r() * 15) } });
        mergeInto(patches, { Ship: ship, Outfit: { 'nova:134': device(), 'nova:140': device() } });
        for (const s of all) {
            const roll = r(), on = r();
            if (roll < 0.25) add(s, roll < 0.12 ? 'nova:134' : 'nova:140', 1);
            if (on < 0.2 && s.outfits?.some(([id]) => id === 'nova:134' || id === 'nova:140') && s.aiType !== undefined) s.cloaked = true;
        }
    }
    if (withWeapons) {
        const r = mulberry32(seed * 32452867 + n);
        const vuln = () => [0, 1, 2, 3].map(() => r() < 0.4 ? 0 : 40 + Math.floor(r() * 61));
        const seeker = () => ({ decoyedByAsteroids: r() < 0.5, confusedByInterference: r() < 0.4,
            turnsAwayIfJammed: r() < 0.5, attackParentIfJammed: r() < 0.6, passOverAsteroids: r() < 0.3 });
        const pull = (max) => ({ damage: { knockback: -(3 + Math.floor(r() * max)) } });
        const weapon = { 'nova:129': { jamVulnerabilities: vuln(), seeker: seeker() } };
        // A second homing missile (the Flank Turret's mount), unless the scene made that wëap something else.
        const second = !patches.Weapon?.['nova:138'];
        if (second) weapon['nova:138'] = { guidance: 'guided', shotDuration: 5000, reload: 1200, shotSpeed: 220,
            physics: { speed: 220, turnRate: 1.6 }, jamVulnerabilities: vuln(), seeker: seeker() };
        for (const [id, length] of [['nova:130', 800], ['nova:134', 650], ['nova:136', 600]]) {
            if (r() < 0.6) weapon[id] = { ...pull(30), ...(r() < 0.6 ? { beamAnimation: { length } } : {}) };
        }
        if (r() < 0.3) weapon['nova:137'] = pull(20);
        // Bursts at the nearest target: the scene's own, and the Sentry Turret's.
        for (const w of Object.values(patches.Weapon ?? {})) for (const s of w.submunitions ?? []) if (r() < 0.6) s.fireAtNearest = true;
        if (!patches.Weapon?.['nova:131'] && r() < 0.7) {
            weapon['nova:131'] = { proxRadius: 12, submunitions: [{ id: r() < 0.5 ? 'nova:129' : 'nova:142', count: 1 + Math.floor(r() * 2),
                theta: Math.floor(r() * 60) - 30, limit: 0, fireAtNearest: true, subIfExpire: r() < 0.7 }] };
        }
        const jams = () => [0, 1, 2, 3].map(() => Math.floor(r() * 70));
        mergeInto(patches, { Weapon: weapon, Outfit: { 'nova:141': { jamming: jams() }, 'nova:142': { jamming: jams() } },
            System: { [scene.system]: { interference: r() < 0.3 ? 0 : Math.floor(r() * 120) } } });
        for (const s of all) {
            for (const [id, p, count] of [['nova:141', 0.35, 1], ['nova:142', 0.35, 1], ['nova:131', 0.25, 1], ['nova:143', 0.2, 1],
                ['nova:132', 0.25, 1], ['nova:146', 0.15, 1], ['nova:145', 0.15, 1], ...(second ? [['nova:147', 0.3, 1]] : [])]) {
                if (r() < p) add(s, id, count);
            }
        }
    }
    scene.slice = 'escorts';
    scene.name += `${withFleets ? '_rfleets' : ''}${withWeapons ? '_rweapons' : ''}`;
    return scene;
}

/** --player on a finished soak scene: one or two random pilots in it. */
export function playerSoakScene(scene, seed, n) {
    const r = mulberry32(seed * 15485867 + n);
    const odds = p => r() < p;
    const pick = a => a[Math.floor(r() * a.length)];
    const wrap = v => ((v + 10000) % 20000 + 20000) % 20000 - 10000;
    const patches = scene.patches ??= {};
    // Afterburners, hulls that refuel themselves (or only a player's does
    // not), the plunderers and the police players meet.
    for (const h of ['nova:128', 'nova:129', 'nova:130', 'nova:131']) {
        if (odds(0.7)) mergeInto(patches, { Ship: { [h]: { physics: { afterburner: 10 + Math.floor(r() * 60) } } } });
        if (odds(0.4)) mergeInto(patches, { Ship: { [h]: { physics: { energyRecharge: Math.round(r() * 80) / 10 }, playerFuelRegen: odds(0.4) } } });
    }
    for (const g of ['nova:128', 'nova:129', 'nova:130']) {
        if (odds(0.3)) mergeInto(patches, { Govt: { [g]: { flags: { attacksPlayerIfCriminal: true, ignoredByOtherNosyGovts: odds(0.3), alwaysAttacksPlayer: odds(0.3) } } } });
    }
    if (odds(0.1)) mergeInto(patches, { Outfit: { 'nova:172': { reinforcementInhibitorClass: odds(0.5) ? -1 : 1 } } });
    scene.players = Array.from({ length: odds(0.35) ? 2 : 1 }, (_, k) => {
        const near = pick([...scene.npcs, ...scene.ships]);
        const p = { uuid: `player${k}`, peerId: k ? 'Bea' : 'alice', shipId: pick(['nova:129', 'nova:129', 'nova:128', 'nova:130', 'nova:131']),
            x: Math.round(wrap(near.x + (r() - 0.5) * 900)), y: Math.round(wrap(near.y + (r() - 0.5) * 900)),
            rotation: Math.round(r() * 6283) / 1000, vx: Math.round((r() - 0.5) * 150), vy: Math.round((r() - 0.5) * 150) };
        // Guns, a missile rack, and a few of everything a pilot may mount
        // (turrets, flak, beams): within MOST_WEAPONS / MOST_OUTFITS.
        const loadout = [['nova:128', 1 + Math.floor(r() * 3)]];
        if (odds(0.8)) loadout.push(['nova:129', 1 + Math.floor(r() * 2)], ['nova:130', Math.floor(r() * 30)]);
        for (const id of ['nova:131', 'nova:132', 'nova:133', 'nova:135', 'nova:136', 'nova:137', 'nova:134', 'nova:140', 'nova:172']) {
            if (odds(0.3) && loadout.length < 10 && weaponCount(loadout) < 7) loadout.push([id, 1 + Math.floor(r() * 2)]);
        }
        p.outfits = loadout;
        if (odds(0.5)) p.cargo = [...new Set(Array.from({ length: 4 }, () => `cargo:${Math.floor(r() * 6)}`))]
            .map(key => [key, 1 + Math.floor(r() * 12)]);
        if (odds(0.4)) p.fuel = Math.round(r() * 200);
        // Some are crippled from the start: a hulk for the plunderers.
        if (odds(0.25)) { p.armor = 1; p.shield = 0; }
        const mark = (name, chance, value) => { if (odds(chance)) (p.pilot ??= {})[name] = value(); };
        mark('Credits', 0.8, () => ({ credits: Math.floor(r() * 50000) }));
        mark('TurretAim', 0.6, () => ({ accurate: odds(0.5) }));
        mark('StrictPlay', 0.3, () => ({}));
        mark('NoRespawn', 0.15, () => ({}));
        p.random = { fire: 0.4 + r() * 0.5, analog: r() < 0.3 ? 1 : 0.05, relay: r() * 0.1 };
        return p;
    });
    // A few NPCs come for a player from the start.
    for (const s of scene.npcs) if (odds(0.12)) (s.npcState ??= {}).aggressor = pick(scene.players).uuid;
    scene.slice = 'player';
    scene.inputSeed ??= seed;
    scene.name += '_player';
    return scene;
}

/** --player-escorts on a finished --player scene: the pilots' flocks. */
export function playerEscortsSoakScene(scene, seed, n) {
    const r = mulberry32(seed * 179424673 + n);
    const odds = p => r() < p;
    const pick = a => a[Math.floor(r() * a.length)];
    const wrap = v => ((v + 10000) % 20000 + 20000) % 20000 - 10000;
    const patches = scene.patches ??= {};
    const add = (s, id, count) => {
        s.outfits ??= [['nova:128', 1]];
        if (!s.outfits.some(([x]) => x === id) && s.outfits.length < MOST_OUTFITS
            && !(WEAPON_OUTFITS.has(id) && weaponCount(s.outfits) >= MOST_WEAPONS)) s.outfits.push([id, count]);
    };
    const bays = s => {
        s.shipId = 'nova:130';
        const which = r();
        if (which < 0.75) { add(s, 'nova:138', 1 + Math.floor(r() * 2)); add(s, 'nova:139', 1 + Math.floor(r() * 6)); }
        if (which > 0.5) { add(s, 'nova:150', 1); add(s, 'nova:151', 1 + Math.floor(r() * 3)); }
    };
    // Which orders reach whom (escortCategoryOf).
    for (const h of ['nova:128', 'nova:129', 'nova:130', 'nova:131', 'nova:132', 'nova:133']) {
        const type = Math.floor(r() * 5) - 1;
        if (odds(0.5)) mergeInto(patches, { Ship: { [h]: { escortType: type } } });
    }
    const free = scene.npcs.filter(s => !s.formation && s.shipId);
    const take = () => free.length ? free.splice(Math.floor(r() * free.length), 1)[0] : undefined;
    const beside = (s, at) => {
        s.x = Math.round(wrap(at.x + (r() - 0.5) * 700));
        s.y = Math.round(wrap(at.y + (r() - 0.5) * 700));
    };
    for (const p of scene.players) {
        p.random.orders = 40 + Math.floor(r() * 260);
        if (odds(0.5)) bays(p);
        let slot = 0;
        for (let k = 2 + Math.floor(r() * 5); k > 0; k--) {
            const s = take();
            if (!s) break;
            for (const key of ['command', 'firingGroup']) delete s[key];
            beside(s, p);
            // A hired escort has no gövt and no AI of its own (AI 0).
            if (odds(0.8)) { s.aiType = 0; s.govt = null; }
            Object.assign(s, { hiredBy: p.uuid, slot: slot++, owner: p.peerId });
            if (odds(0.35)) {
                s.shipId = pick(['nova:128', 'nova:132', 'nova:133']);
                s.cargo = [...new Set(Array.from({ length: 3 }, () => `cargo:${Math.floor(r() * 6)}`))]
                    .map(key => [key, 1 + Math.floor(r() * 6)]);
            } else if (odds(0.2)) bays(s);
            if (odds(0.25)) { s.armor = 1 + Math.floor(r() * 60); s.shield = 0; }
            const marker = { player: p.uuid, parent: p.uuid, provenance: odds(0.25) ? 'captured' : 'hired',
                deal: odds(0.8) ? { kind: 'none' } : odds(0.5) ? { kind: 'sale' } : { kind: 'upgrade', toShip: 'nova:130' } };
            const components = { PlayerEscort: marker };
            if (odds(0.1)) marker.ammoStock = [['nova:130', 1 + Math.floor(r() * 9)]];
            if (odds(0.1)) marker.detached = true;
            const away = r();
            if (away < 0.12) {
                // Left behind: its pilot landed (EscortLanding), or left.
                Object.assign(components, { FormationComponent: null, EscortCommand: null });
                if (away < 0.09) {
                    beside(s, { x: p.x + 1500, y: p.y - 1500 });
                    components.EscortLanding = { planet: pick(['planet nova:128', 'planet nova:129', 'planet nova:nowhere']) };
                }
                if (away < 0.04) {
                    components.FiringGroup = null;
                    components.PlayerEscort = { ...marker, player: 'gone0', parent: 'gone0', detached: true };
                }
            }
            s.components = components;
        }
        // ... and ships that fly with the pilot in their own mind.
        for (let k = Math.floor(r() * 3); k > 0; k--) {
            const s = take();
            if (!s) break;
            delete s.command;
            beside(s, p);
            Object.assign(s, { formation: { leader: p.uuid, slot: slot++ }, firingGroup: p.uuid });
            if (odds(0.5)) s.govt = null;
        }
    }
    scene.slice = 'player_escorts';
    scene.name += '_pescorts';
    return scene;
}

/** --missions on a finished soak scene (missions_scene.mjs's spec keys). */
export function missionSoakScene(scene, seed, n) {
    const r = mulberry32(seed * 86028121 + 7 * n + 3);
    const pick = (a) => a[Math.floor(r() * a.length)];
    const all = [...scene.ships, ...scene.npcs];
    const owners = [];
    for (let k = 1 + Math.floor(r() * 3); k > 0; k--) {
        const o = r() < 0.6 && scene.ships.length ? pick(scene.ships) : pick(all);
        if (!owners.includes(o)) owners.push(o);
    }
    for (const o of owners) {
        o.missions = Array.from({ length: 1 + Math.floor(r() * 4) }, (_, i) => {
            const m = { id: `nova:${128 + i}` };
            const goal = pick([0, 0, 1, 1, 2, 3, 4, 5, 6, -1]);
            if (r() < 0.9) {
                m.shipObjective = { goal, total: 1 + Math.floor(r() * 3) };
                if (r() < 0.2) m.shipObjective.behavior = Math.floor(r() * 2);
                if (r() < 0.2) m.shipObjective.live = [[`gone:${i}`, r() < 0.5 ? { disabled: true } : {}]];
            }
            if (r() < 0.5) Object.assign(m, { cargoType: 3, cargoQty: Math.floor(r() * 4), pickupOnBoard: true });
            if (r() < 0.4) {
                m.autoAbortOnBoard = true;
                if (r() < 0.6) m.autoAbortPay = Math.floor(r() * 5000);
                else m.autoAbortTakePercent = Math.floor(r() * 100);
                if (r() < 0.5) m.autoAbortFuel = 100;
            }
            return m;
        });
        if (r() < 0.8) o.credits = Math.floor(r() * 10000);
    }
    for (const npc of scene.npcs) {
        // (Drawn for every NPC, so one ship's kind does not move the next's.)
        const [is, who, which, aux, free, sworn, left, late, boarded, held, named] = Array.from({ length: 11 }, r);
        if (is >= 0.4 || owners.includes(npc)) continue;
        const owner = owners[Math.floor(who * owners.length)];
        const m = owner.missions[Math.floor(which * owner.missions.length)];
        // A mission its owner does not have: gone on the genesis step, so only
        // a ship nothing else in the scene names (a genesis FiringGroup must
        // name someone who is there), and still in hyperspace, so no turret
        // aims at it in that step (the same for WeaponState.target).
        const alone = JSON.stringify(scene).split(`"${npc.uuid}"`).length === 2;
        const gone = which > 0.9 && alone;
        npc.missionShip = { mission: gone ? 'nova:999' : m.id, owner: owner.uuid,
            ...(aux < 0.12 ? { aux: true } : {}), ...(free < 0.1 ? { untethered: true } : {}),
            ...(sworn < 0.35 ? { attacksOwner: true } : {}),
            ...(left < 0.06 ? { owner: 'left', ownerDisconnected: true } : left < 0.12 ? { ownerDisconnected: true } : {}),
            ...(named < 0.3 ? { name: `Marked ${npc.uuid}`, subtitle: 'Wanted' } : {}) };
        if (late < 0.35 || gone) npc.jumpIn = 16 + Math.floor(late / 0.35 * 12000);
        // (Its brain waits with it: a client nobody has is never let go, and refused at load.)
        if (npc.jumpIn && npc.assisting?.client === 'nobody') delete npc.assisting;
        if (boarded < 0.2) npc.boarded = { boarder: owner.uuid, ...(boarded < 0.17 ? { plundered: true } : {}) };
        const goal = m.shipObjective?.goal;
        if (held < 0.4 && npc.hold === undefined) npc.hold = goal === 5 ? 'rescue' : 'missionGoal';
    }
    if (scene.players) pilotSoakScene(scene, seed, n);
    scene.slice = 'missions';
    scene.name += '_missions';
    return scene;
}

/** --missions with --player: what the pilots carry (records, ranks, rating,
 * jünk, missions of their own whose ships are among the NPCs), and mission
 * inputs at random. */
function pilotSoakScene(scene, seed, n) {
    const r = mulberry32(seed * 32452843 + 11 * n + 5);
    const odds = p => r() < p;
    const int = (a, b) => a + Math.floor(r() * (b - a + 1));
    const pick = a => a[Math.floor(r() * a.length)];
    const some = (a, p) => a.filter(() => odds(p));
    const GOVTS = ['nova:128', 'nova:129', 'nova:130', 'nova:131'], RANKS = ['nova:128', 'nova:129', 'nova:130'];
    const patches = scene.patches ??= {};
    const flags = (type, id, key, names, p) => {
        const on = some(names, p);
        if (on.length) mergeInto(patches, { [type]: { [id]: { [key]: Object.fromEntries(on.map(k => [k, true])) } } });
    };
    for (const id of RANKS) {
        flags('Rank', id, 'rankFlags', ['dropIfCrimeAgainstGovt', 'dropIfDestroyGovtOrAllyShip', 'dropOtherRanksWhenDeactivated',
            'dropLowerRanksWhenDeactivated', 'govtShipsWontAttack', 'canAlwaysLandOnGovtStellars', 'canRequestBattleAssistance',
            'freeRefuelAndRepair'], 0.4);
    }
    for (const id of ['nova:128', 'nova:129']) mergeInto(patches, { Junk: { [id]: { multiplies: odds(0.4), decays: odds(0.4), scanMask: int(0, 1) } } });
    for (const id of ['nova:134', 'nova:136', 'nova:137']) if (odds(0.3)) mergeInto(patches, { Outfit: { [id]: { scanMask: 1 } } });
    if (odds(0.3)) mergeInto(patches, { Outfit: { 'nova:136': { iffScramblerClass: int(1, 2) } } });
    for (const g of GOVTS) if (odds(0.4)) mergeInto(patches, { Govt: { [g]: { scanMask: 1, scanFine: pick([0, 500, -10]) } } });
    for (const id of ['nova:128', 'nova:129']) flags('Ship', id, 'aiFlags', ['afterburnerAtAdvancedRating'], 0.4);

    const mission = (id, goal, behavior) => ({ id, ...(goal === undefined ? {} : { shipObjective: { goal, total: int(1, 2), behavior } }),
        ...(odds(0.4) ? { cargoType: int(0, 5), cargoQty: int(0, 3), cargoLoaded: odds(0.5) } : {}),
        ...(odds(0.4) ? { scanMask: int(1, 3), failIfScanned: odds(0.5) } : {}),
        ...(odds(0.4) ? { failIfPlayerDisabledOrDestroyed: true } : {}), ...(odds(0.4) ? { failIfBoardedByPirates: true } : {}) });
    const GOAL = () => (odds(0.2) ? undefined : pick([0, 0, 1, 2, 3, 3, 4, 5, 6, -1]));
    // A ship of mission `m` flown for `p` (an NPC spec's keys).
    const dress = (npc, p, m, slot) => {
        const { goal, behavior } = m.shipObjective ?? {};
        npc.missionShip = { mission: m.id, owner: p.uuid, ...(odds(0.1) ? { aux: true } : {}), ...(behavior === 0 ? { attacksOwner: true } : {}),
            ...(odds(0.3) ? { name: `Wanted ${npc.uuid}` } : {}) };
        if (npc.missionShip.aux) return npc;
        if (goal !== undefined && goal >= 0 && goal !== 6 && goal !== 4) npc.hold = goal === 5 ? 'rescue' : 'missionGoal';
        if (behavior === 0) Object.assign(npc, { target: p.uuid, npcState: { ...npc.npcState, aggressor: p.uuid } });
        else if (behavior === 1 || goal === 3) Object.assign(npc, { formation: { leader: p.uuid, slot }, firingGroup: p.uuid });
        return npc;
    };
    const shipsOf = scene.npcs.filter(s => !s.missionShip && !s.formation && !s.firingGroup && !s.command && !s.hold && !s.missions
        && !s.hiredBy && !s.components);
    // (--player-escorts: jünk in the fleet's holds, which --missions admits.)
    for (const s of scene.npcs) {
        if (s.hiredBy && s.cargo) s.cargo.push(...some(['junk:nova:128', 'junk:nova:129'], 0.4).map(k => [k, int(1, 6)]));
    }
    for (const p of scene.players) {
        const pilot = p.pilot ??= {};
        const mark = (name, chance, value) => { if (odds(chance)) pilot[name] = value(); };
        mark('SystemLegalRecords', 0.85, () => some(GOVTS, 0.5).map(s => [s, int(-60, 30)]));
        mark('CombatRating', 0.8, () => ({ kills: pick([0, 40, 1331, 6000, 12800, 30000]) }));
        mark('ActiveRanksComponent', 0.7, () => some(RANKS, 0.6));
        mark('AggressionSuppressGovtsComponent', 0.3, () => some(GOVTS, 0.4));
        mark('ControlBitsComponent', 0.6, () => pick([[3, 17, 9000], [5], [5, 6, 17]])); // (5, 6: the spawn tables')
        mark('GameDate', 0.7, () => ({ day: int(1, 28), month: int(1, 12), year: int(1177, 1181) }));
        mark('PlayerNames', 0.5, () => ({ pilot: 'P', ship: 'S' }));
        mark('PendingStellarSetStrings', 0.4, () => ({ next: 3, pending: [{ seq: 1, planetId: 'nova:128', kind: 'dominate' }] }));
        if (odds(0.6)) (p.cargo ??= []).push(...some(['junk:nova:128', 'junk:nova:129'], 0.7).map(k => [k, int(1, 6)]));
        if (odds(0.1)) continue;
        p.missions = Array.from({ length: int(0, 4) }, (_, i) => mission(`nova:${128 + i}`, GOAL(), int(-1, 2)));
        let slot = 0;
        for (const m of p.missions.filter(m => m.shipObjective)) {
            for (let k = int(0, 2); k > 0 && shipsOf.length; k--) dress(shipsOf.splice(Math.floor(r() * shipsOf.length), 1)[0], p, m, slot++);
        }
        // (--voyages: the hulk alongside is a mission's.)
        const hulk = scene.npcs.find(s => s.uuid === `hulk${scene.players.indexOf(p)}` && !s.missionShip && !s.components);
        if (hulk && odds(0.6) && p.missions.length < 16) {
            const m = mission('nova:140', pick([2, 5, 5]), -1);
            m.shipObjective.total = 1;
            Object.assign(m, pick([{ pickupOnBoard: true, cargoType: 1, cargoQty: int(0, 3), cargoLoaded: false },
                { autoAbortOnBoard: true, autoAbortPay: int(0, 900), autoAbortFuel: pick([0, 100]) }, {}, { failed: true, failCause: 'lost' }]));
            p.missions.push(m);
            if (shipsOf.includes(hulk)) shipsOf.splice(shipsOf.indexOf(hulk), 1);
            Object.assign(hulk, { missionShip: { mission: m.id, owner: p.uuid }, hold: m.shipObjective.goal === 5 ? 'rescue' : 'missionGoal' });
        }
        // The inputs.
        let ships = 0;
        const bring = m => Array.from({ length: m.shipObjective ? int(0, 2) : 0 }, () => {
            const npc = { uuid: `${p.uuid}-m${ships++}`, shipId: pick(['nova:128', 'nova:129', 'nova:129', 'nova:130', 'nova:131', 'nova:133']), aiType: int(1, 4),
                govt: pick([null, ...GOVTS]), x: p.x + int(-900, 900), y: p.y + int(-900, 900), rotation: int(0, 6), vx: int(-60, 60), vy: 0,
                ...(odds(0.2) ? { armor: 1, shield: 0 } : {}), ...(odds(0.2) ? { immuneToPlayer: true } : {}), ...(odds(0.3) ? { jumpIn: int(1, 5000) } : {}) };
            return dress(npc, p, m, slot++);
        });
        let next = 200;
        const effects = () => {
            const e = {};
            const put = (k, chance, value) => { if (odds(chance)) e[k] = value(); };
            put('creditsDelta', 0.5, () => int(-3000, 3000));
            put('dateDelta', 0.2, () => int(0, 40));
            put('bitsSet', 0.3, () => [int(0, 30)]);
            put('bitsCleared', 0.3, () => [int(0, 30)]);
            put('ranksGranted', 0.2, () => some(RANKS, 0.5));
            put('ranksRevoked', 0.2, () => some(RANKS, 0.5));
            put('suppressGovtsAdded', 0.2, () => some(GOVTS, 0.4));
            put('suppressGovtsRemoved', 0.2, () => some(GOVTS, 0.4));
            put('recordsDelta', 0.3, () => some(GOVTS, 0.5).map(s => [s, int(-60, 60)]));
            put('cargoDelta', 0.3, () => [[pick(['cargo:1', 'junk:nova:128', 'mission:nova:128']), int(-3, 3)]]);
            put('outfitsDelta', 0.25, () => Array.from({ length: int(1, 3) }, () => [pick(OUTFITS), pick([1, 1, 2, -1, -1])]));
            put('missionsEnded', 0.15, () => [`nova:${128 + int(0, 5)}`]);
            if (odds(0.3)) {
                const m = mission(`nova:${next++}`, GOAL(), int(-1, 2));
                e.missionsStarted = [[m.id, m]];
                e.startedMissionShips = bring(m);
            }
            return e;
        };
        const inputs = p.inputs ??= [];
        for (const [, i] of inputs) if (i.kind === 'captureShip') { // (--voyages)
            if (odds(0.5)) Object.assign(i.capture, effects());
            if (odds(0.5)) i.capture = { ...i.capture, name: pick(['Second', '']), escort: false };
        }
        const offerers = [...scene.npcs].map(s => s.uuid);
        for (let t = int(0, 60); t < scene.ticks; t += int(15, 300)) {
            const missionId = `nova:${128 + int(0, 7)}`, kind = r();
            if (kind < 0.35) {
                const m = mission(missionId, GOAL(), int(-1, 2)), autoAborted = odds(0.15), ships = bring(m);
                inputs.push([t, { kind: 'acceptMission', accepted: { missionId, mission: autoAborted ? null : m, ...effects(), ships,
                    ...(autoAborted ? { autoAborted } : {}),
                    ...(autoAborted || odds(0.6) ? { offeredBy: pick(offerers), ...(odds(0.8) ? { offeredByFate: ships.length && odds(0.5) ? 'replace' : 'leave' } : {}) } : {}) } }]);
            } else if (kind < 0.5) inputs.push([t, { kind: 'abortMission', aborted: { missionId, ...effects() } }]);
            else if (kind < 0.6) inputs.push([t, { kind: 'refuseMission', refused: { missionId, ...effects() } }]);
            else if (kind < 0.9) {
                inputs.push([t, { kind: 'missionSetString', record: { missionId, kind: pick(['shipDone', 'failure']), ...effects(),
                    ...(odds(0.5) ? { notices: [{ missionId, missionName: 'M', type: 'failed', text: 'x' }] } : {}) } }]);
            } else if (kind < 0.95) inputs.push([t, { kind: 'nebulaExplored', record: { nebulaId: 'nova:128', bitsSet: [int(31, 40)], bitsCleared: [3] } }]);
            else inputs.push([t, { kind: 'stellarSetString', record: { seq: 1, planetId: 'nova:128', ...effects() } }]);
        }
        // Now and then the last word is a move to another system.
        if (odds(0.12)) inputs.push([int(200, Math.max(200, scene.ticks - 1)), { kind: 'refuseMission', refused: { missionId: 'nova:1', moveToSystem: { systemId: 'nova:129', keepCoordinates: false } } }]);
    }
}

/** --barrels on the finished scene. */
export function barrelSoakScene(scene, seed) {
    const r = mulberry32(seed * 49979693 + scene.npcs.length + 8);
    const int = (a, b) => a + Math.floor(r() * (b - a + 1));
    const patches = scene.patches ??= {};
    // The Flak Point Defense (from turret mounts) and, from gun mounts, the
    // Narrow Turret made another: a tick is 16.7 ms, so one of the two at least goes
    // off in the first tick there is.
    const fast = r() < 0.5, reload = quick => (quick ? int(5, 16) : [17, 34, 267][int(0, 2)]);
    mergeInto(patches, { Weapon: {
        'nova:132': { reload: reload(fast) },
        'nova:139': { guidance: 'pointDefense', exitType: 'gun', reload: reload(!fast), shotDuration: 400, shotSpeed: 600, physics: { speed: 600 } },
        'nova:131': { firesFromClosestToTarget: r() < 0.3 },
    } });
    for (const hull of ['nova:128', 'nova:129', 'nova:130', 'nova:131', 'nova:132', 'nova:133']) {
        // (An unused place is [0, 0, 0], as in the data.)
        const mounts = () => { const n = int(2, 4); return [0, 1, 2, 3].map(k => (k < n ? [int(1, 14) * (k % 2 ? 1 : -1), int(-12, 12), 0] : [0, 0, 0])); };
        const stock = { 'nova:133': int(1, 2), 'nova:148': int(1, 2), 'nova:132': int(1, 2), 'nova:128': int(1, 3) };
        mergeInto(patches, { Ship: { [hull]: {
            animation: { exitPoints: { gun: mounts(), turret: mounts(), guided: mounts() } }, outfits: stock } } });
    }
    for (const w of ['nova:132', 'nova:139', 'nova:135']) {
        if (r() < 0.4) mergeInto(patches, { Weapon: { [w]: { firesFromClosestToTarget: true } } });
    }
    scene.name += '_barrels';
    return scene;
}

/** --visitors on the finished scene. */
export function visitorSoakScene(scene, seed) {
    const r = mulberry32(seed * 67867967 + scene.npcs.length + 5);
    const odds = p => r() < p, int = (a, b) => a + Math.floor(r() * (b - a + 1)), pick = a => a[int(0, a.length - 1)];
    const { ticks } = scene;
    const wrap = v => ((v + 10000) % 20000 + 20000) % 20000 - 10000;
    // (nova:153 and nova:154 do nothing by themselves.)
    mergeInto(scene.patches ??= {}, { Outfit: { 'nova:153': { nonlethalBomb: true }, 'nova:154': { bomb: { desc: null } } } });
    scene.arrivals ??= [];
    for (let k = 0, n = int(1, 3); k < n; k++) {
        const tick = int(20, Math.floor(ticks / 3));
        if (scene.arrivals.some(a => a.tick === tick)) continue;
        // Half of them have flak, and a warship to fight that answers with missiles.
        const rivals = scene.npcs.filter(n => n.aiType === 3 && !n.formation && !n.missionShip && !n.disabled);
        const flak = odds(0.5) && rivals.length > 0, near = pick(flak ? rivals : scene.npcs), outfits = [];
        if (flak) {
            outfits.push(['nova:133', 2], ['nova:135', 3]);
            near.outfits = [...(near.outfits ?? [['nova:128', 1]]).filter(([id]) => id !== 'nova:129' && id !== 'nova:130'), ['nova:129', 2], ['nova:130', 60]];
            mergeInto(scene.patches, { Weapon: { 'nova:129': { guidance: 'guided', vulnerableTo: ['pointDefense'] } } });
        }
        const take = (n, ...all) => { while (n-- > 0 && all.length) outfits.push(...all.splice(int(0, all.length - 1), 1)[0]); };
        take(int(2, 3), [['nova:128', int(1, 3)]], [['nova:132', 1]], [['nova:143', 1]], [['nova:131', 1]], [['nova:146', 1]], [['nova:147', 1]],
            [['nova:148', 1]], [['nova:149', int(1, 2)]], [['nova:144', 1]], ...(flak ? [] : [[['nova:133', int(1, 2)]]]));
        take(1, [['nova:129', 1], ['nova:130', int(5, 30)]], [['nova:176', 1], ['nova:177', int(3, 9)]]);
        take(int(0, 1), [['nova:138', 1], ['nova:139', int(1, 3)]], [['nova:150', 1], ['nova:151', int(1, 2)]]);
        take(int(0, 1), [['nova:141', 1]], [['nova:142', 1]], [['nova:134', 1]]);
        if (odds(0.2)) outfits.push([pick(['nova:153', 'nova:153', 'nova:154']), 1]);
        const keys = [['firePrimary', tick + int(2, 40), ticks], ['pointTo', tick + int(2, 40), ticks]];
        for (let t = tick + int(2, 10); t < ticks; t += int(90, 200)) keys.push(['nextSecondary', t, t + 3], ['fireSecondary', t + 6, t + 80]);
        for (let t = tick + int(100, 400); t < ticks; t += int(200, 500)) keys.push(['nearestTarget', t, t + 3]);
        if (outfits.some(([id]) => id === 'nova:134')) keys.push(['cloak', tick + int(200, 400), tick + 403]);
        scene.arrivals.push({ tick, uuid: `visitor${k}`, peerId: `visitor${k}`, shipId: pick(['nova:128', 'nova:129', 'nova:130', 'nova:131']),
            x: Math.round(wrap(near.x + int(-400, 400))), y: Math.round(wrap(near.y + int(-400, 400))), rotation: int(0, 6283) / 1000,
            vx: int(-50, 50), vy: int(-50, 50), outfits, keys, inputs: [[tick + 1, { kind: 'setTarget', target: near.uuid }]] });
    }
    scene.name += '_visitors';
    return scene;
}

/** --exclusive on the finished scene. */
export function exclusiveSoakScene(scene, seed) {
    const r = mulberry32(seed * 86028121 + scene.npcs.length + 3);
    const int = (a, b) => a + Math.floor(r() * (b - a + 1));
    const patches = scene.patches ??= {};
    const stock = ['nova:128', 'nova:131', 'nova:132', 'nova:139'], sure = stock[int(0, 3)];
    for (const w of [...stock, 'nova:129', 'nova:130', 'nova:133', 'nova:134', 'nova:135', 'nova:137', 'nova:138', 'nova:140', 'nova:141',
        'nova:160', 'nova:161', 'nova:162', 'nova:163']) {
        const odds = r(), burst = r(), reload = int(300, 1500);
        if (w !== sure && odds > 0.2) continue;
        mergeInto(patches, { Weapon: { [w]: { exclusive: true, ...(burst < 0.25 ? { burstCount: int(2, 4), burstReload: reload } : burst < 0.6 ? { reload } : {}) } } });
    }
    // (Every hull that spawns mounts these, whatever the other options left it.)
    if (!barrels) for (const hull of ['nova:128', 'nova:129', 'nova:130', 'nova:131', 'nova:132', 'nova:133']) {
        mergeInto(patches, { Ship: { [hull]: { outfits: { 'nova:128': 1, 'nova:132': 1, 'nova:133': 1, 'nova:148': 1 } } } });
    }
    scene.name += '_exclusive';
    return scene;
}

/** --bombs on the finished scene. */
export function bombSoakScene(scene, seed) {
    const r = mulberry32(seed * 32452843 + scene.npcs.length + 13);
    const odds = p => r() < p, int = (a, b) => a + Math.floor(r() * (b - a + 1)), pick = a => a[int(0, a.length - 1)];
    const patches = scene.patches ??= {}, sure = pick(['nova:128', 'nova:139']);
    for (const w of ['nova:128', 'nova:139', 'nova:129', 'nova:131', 'nova:137', 'nova:138', 'nova:140', 'nova:142', 'nova:143', 'nova:144',
        'nova:160', 'nova:161', 'nova:162']) {
        const speed = pick([0, 30, 150, 150, 400, 750]), chance = r(), child = pick(['nova:142', 'nova:143', 'nova:144']);
        const bomb = { guidance: 'freefallBomb', physics: { speed }, shotSpeed: speed, accuracy: pick([0, 5, 12]), exitType: pick(['center', 'gun', 'guided', 'turret']),
            shotDuration: speed > 200 ? int(500, 1200) : int(1500, 7000), proxRadius: speed ? int(0, 80) : int(80, 200), proxSafety: pick([0, 0, int(100, 900) / 1000]),
            proxHitAll: odds(0.5), blastRadius: pick([0, int(20, 200)]), blastHurtsFiringShip: odds(0.3), detonateWhenShotExpires: odds(0.6),
            firesAtFixedAngle: odds(0.3), firesFromClosestToTarget: odds(0.3), fireWhileCloaked: odds(0.3), vulnerableTo: [], reload: int(500, 1500),
            ...(odds(0.25) ? { burstCount: int(2, 3), burstReload: int(1500, 4000) } : {}) };
        const split = { id: child, count: int(1, 3), theta: pick([25, 180, -60, -10]), limit: 0, fireAtNearest: scene.slice !== 'ai2' && odds(0.3), subIfExpire: odds(0.7) };
        if (w !== sure && chance > 0.25) continue;
        // (The three that are only ever submunitions split no further, but one into itself.)
        const last = ['nova:142', 'nova:143', 'nova:144'].includes(w);
        mergeInto(patches, { Weapon: { [w]: { ...bomb, ...(last ? { submunitions: odds(0.3) ? [{ ...split, id: w, count: 1, limit: 2 }] : [] }
            : odds(0.4) ? { submunitions: [split] } : {}) } } });
    }
    // (Every hull that spawns mounts these, whatever the other options left it.)
    if (!barrels && !exclusive) for (const hull of ['nova:128', 'nova:129', 'nova:130', 'nova:131', 'nova:132', 'nova:133']) {
        mergeInto(patches, { Ship: { [hull]: { outfits: { 'nova:128': 1, 'nova:148': 1 } } } });
    }
    scene.name += '_bombs';
    return scene;
}

function run(cmd, argv) {
    return execFileSync(cmd, argv, { cwd: RUST, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
        maxBuffer: 1 << 26 });
}

let failed = 0;
const crossed = {};
const t0 = Date.now();
for (let seed = first; seed < first + count; seed++) {
    let scene = dense ? denseSoakScene(seed, npcs, ticks, arrivals, combat2Options(process.argv), outfits, refusals)
        : soakScene(seed, npcs, ticks, combat2Options(process.argv), arrivals, outfits, refusals);
    const baseSlice = scene.slice;
    if (asteroids || encounters) addEncounters(scene, seed, npcs, asteroids, encounters, dense);
    if (ai2) ai2SoakScene(scene, seed, baseSlice);
    if (escorts || bays) scene = escortSoakScene(scene, seed, npcs, escorts, bays);
    if (realFleets || realWeapons) realSoakScene(scene, seed, npcs, realFleets, realWeapons);
    if (player) scene = playerSoakScene(scene, seed, npcs);
    if (playerEscorts) scene = playerEscortsSoakScene(scene, seed, npcs);
    if (voyages) voyageSoakScene(scene, seed, npcs, mulberry32, mergeInto);
    if (missions) scene = missionSoakScene(scene, seed, npcs);
    if (ai2) { addDerelicts(scene, seed); addOddAiTypes(scene, seed); }
    if (barrels) barrelSoakScene(scene, seed);
    if (visitors) visitorSoakScene(scene, seed);
    if (exclusive) exclusiveSoakScene(scene, seed);
    if (bombs) bombSoakScene(scene, seed);
    if (lists) listSoakScene(scene, seed, mulberry32, mergeInto, tinyLists);
    const out = path.join(outRoot, scene.name);
    fs.mkdirSync(out, { recursive: true });
    const scenePath = path.join(out, 'scene.json');
    fs.writeFileSync(scenePath, JSON.stringify(scene, null, 1));
    if (process.argv.includes('--only-scenes')) { console.log(scenePath); continue; }
    const inputs = path.join(out, 'inputs.json');
    const ts = Date.now();
    let line = `seed ${seed} (${npcs} npcs + ${scene.ships.length} puppets, ${ticks} ticks): `;
    try {
        run('node', ['ts_harness/record_inputs.mjs', scenePath, inputs]);
        const de = ['--digest-every', process.env.DIGEST_EVERY ?? '60'];
        run('node', ['ts_harness/run_scene.mjs', scenePath, inputs, out, ...de]);
        run(NATIVE, ['run', path.join(out, 'bundle.json'), inputs, path.join(out, 'rust_trace.jsonl'),
            '--digest', path.join(out, 'rust_digest.jsonl'), ...de]);
        run('node', ['ts_harness/run_wasm.mjs', WASM, path.join(out, 'bundle.json'), inputs,
            path.join(out, 'wasm_trace.jsonl'), '--digest', path.join(out, 'wasm_digest.jsonl'), ...de]);
        const a = run('node', ['ts_harness/compare_traces.mjs', path.join(out, 'ts_trace.jsonl'),
            path.join(out, 'rust_trace.jsonl')]).split('\n')[0];
        const b = run('node', ['ts_harness/compare_traces.mjs', path.join(out, 'rust_trace.jsonl'),
            path.join(out, 'wasm_trace.jsonl')]).split('\n')[0];
        const da = run('node', ['ts_harness/compare_digests.mjs', path.join(out, 'ts_digest.jsonl'),
            path.join(out, 'rust_digest.jsonl'), '--allow', NATIVE]).split('\n')[0];
        const db = run('node', ['ts_harness/compare_digests.mjs', path.join(out, 'rust_digest.jsonl'),
            path.join(out, 'wasm_digest.jsonl')]).split('\n')[0];
        // With all flags on (sim::flags) it is the same: one that nobody turned on would show here.
        const all = f => path.join(out, `all_flags.${f}`);
        fs.writeFileSync(all('json'), fs.readFileSync(path.join(out, 'bundle.json'), 'utf8').replace('{', '{"allFlags":true,'));
        run(NATIVE, ['run', all('json'), inputs, all('trace'), '--digest', all('digest'), ...de]);
        run('cmp', [all('trace'), path.join(out, 'rust_trace.jsonl')]);
        run('cmp', [all('digest'), path.join(out, 'rust_digest.jsonl')]);
        for (const f of ['json', 'trace', 'digest']) fs.rmSync(all(f));
        // The ships that TS completed for it, against the engine's derivation.
        const derived = run(NATIVE, ['derive', path.join(out, 'bundle.json')]).match(/^derive: (\d+) ships/m)[1];
        const short = (x) => x.replace(/ (ticks|checkpoints) identical.*/, '');
        line += `native ${short(a)} ticks, ${short(da)} checkpoints; wasm ${short(b)}, ${short(db)}`;
        const ls = run(NATIVE, ['lists', path.join(out, 'bundle.json'), inputs]);
        addCrossings(crossed, 'run', ls);
        line += `; ${ls.split(':')[0]}; ${derived} ships derived, all flags on the same`;
        if (rollback) {
            const c = run(NATIVE, ['rollback', path.join(out, 'bundle.json'), inputs]).trim();
            line += `; ${c.split(':')[0]}`;
            for (const mode of ['--rollback', '--rollback-many', '--rollback-ring']) {
                const said = run('node', ['ts_harness/run_wasm.mjs', WASM, path.join(out, 'bundle.json'), inputs, '-', mode]);
                addCrossings(crossed, 'rolled back', said);
                line += `, ${said.split(':')[0]}`;
            }
        }
        // What happened: ships gone, shots fired (from the TS trace's last line).
        const [firstLine, lastLine] = run('sh', ['-c', 'head -n1 "$0"; tail -n1 "$0"',
            path.join(out, 'ts_trace.jsonl')]).trim().split('\n').map(l => JSON.parse(l));
        const shipsIn = (t) => t.e.filter(e => e.k === 'ship').length;
        const ids = `${shipsIn(firstLine) - shipsIn(lastLine)} ships destroyed, `
            + `${parseInt(lastLine.g.ids, 10)} ids minted`;
        const rc = refusals && await refusalCoverage(path.join(out, 'bundle.json'),
            path.join(out, 'ts_trace.jsonl'));
        const volleys = rc ? `, ${rc.refusalTotal} refusal reloads, ${rc.dryTotal} dry volleys `
            + `(${rc.dryAfter} after a refusal)` : '';
        const ec = (escorts || bays || combat2Options(process.argv).length) && (await escortCoverage(path.join(out, 'ts_trace.jsonl'))).counts;
        const did = ec ? `; ${Object.keys(ec).sort().map(k => `${ec[k]} ${k}`).join(', ')}` : '';
        const rl = (realFleets || realWeapons) && await realCoverage(path.join(out, 'ts_trace.jsonl'));
        const real = rl ? `; real: ${Object.keys(rl).map(k => `${rl[k]} ${k}`).join(', ')}` : '';
        const pc = player ? `; ${await playerCoverage(path.join(out, 'ts_trace.jsonl'), path.join(out, 'ts_digest.jsonl'), scene.players)}` : '';
        const pe = playerEscorts ? await playerEscortCoverage(path.join(out, 'ts_trace.jsonl')) : null;
        const flock = pe ? `; flock: ${Object.keys(pe.counts).sort().map(k => `${pe.counts[k]} ${k}`).join(', ')}` : '';
        const vc = voyages ? `; ${voyageCoverage(path.join(out, 'ts_digest.jsonl'))}` : '';
        const mc = missions ? await missionCoverage(path.join(out, 'ts_trace.jsonl')) : undefined;
        const mdid = mc ? `; missions: ${Object.keys(mc).sort().map(k => `${mc[k]} ${k}`).join(', ')}` : '';
        const sc = ai2 ? await spawnCoverage(path.join(out, 'bundle.json'), path.join(out, 'ts_trace.jsonl')) : undefined;
        const spawned = sc ? `; gates and hulks: ${Object.keys(sc).sort().map(k => `${sc[k]} ${k}`).join(', ') || 'none'}` : '';
        const bc = barrels ? await barrelCoverage(path.join(out, 'bundle.json'), path.join(out, 'ts_trace.jsonl')) : undefined;
        const moved = bc ? `; barrels: ${Object.keys(bc).sort().map(k => `${bc[k]} ${k}`).join(', ') || 'none'}` : '';
        const ac = visitors ? await arrivalCoverage(path.join(out, 'bundle.json'), path.join(out, 'ts_trace.jsonl')) : undefined;
        const came = ac ? `; arrived: ${Object.keys(ac).sort().map(k => `${ac[k]} ${k}`).join(', ') || 'none'}` : '';
        const xc = exclusive ? await exclusiveCoverage(path.join(out, 'bundle.json'), path.join(out, 'ts_trace.jsonl')) : undefined;
        const held = xc ? `; exclusive: ${Object.keys(xc).sort().map(k => `${xc[k]} ${k}`).join(', ') || 'none'}` : '';
        const fc = bombs ? await bombCoverage(path.join(out, 'bundle.json'), path.join(out, 'ts_trace.jsonl')) : undefined;
        const dropped = fc ? `; bombs: ${Object.keys(fc).sort().map(k => `${fc[k]} ${k}`).join(', ') || 'none'}` : '';
        line += ` [${ids}${volleys}${did}${real}${pc}${flock}${vc}${mdid}${spawned}${moved}${came}${held}${dropped}; ${((Date.now() - ts) / 1000).toFixed(1)} s]`;
        fs.rmSync(path.join(out, 'ts_trace.jsonl'));
        fs.rmSync(path.join(out, 'rust_trace.jsonl'));
        fs.rmSync(path.join(out, 'wasm_trace.jsonl'));
        for (const f of ['ts_digest.jsonl', 'rust_digest.jsonl', 'wasm_digest.jsonl']) {
            fs.rmSync(path.join(out, f), { force: true });
        }
    } catch (e) {
        failed++;
        const msg = `${e.stdout ?? ''}${e.stderr ?? ''}`.split('\n').filter(l => l.trim()).slice(0, 4).join(' | ');
        line += `FAIL ${msg || e.message} (kept in ${out})`;
    }
    console.log(line);
}
if (process.argv.includes('--only-scenes')) process.exit(0);
for (const l of crossingLines(crossed)) console.log(l);
console.log(`soak: ${count - failed}/${count} seeds OK (${npcs} npcs x ${ticks} ticks) in ` +
    `${((Date.now() - t0) / 1000).toFixed(0)} s; out ${outRoot}`);
process.exit(failed ? 1 : 0);
