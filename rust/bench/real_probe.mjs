// What of the full-simulation benchmark's real-data fight does the Rust
// slice refuse?   node real_probe.mjs <nova_sim> [outDir=rust/out/real] [ships=50,110] [time|bench]
//
// Builds scenes on the installed game data (packages/nova/Nova_Data, a local
// link; needs plug-ins or stock, whatever is there) with the harness's own
// path, writes their bundles to the git-ignored outDir, and runs them
// natively. When the engine refuses a scene, it prints why, takes the
// refused feature out of the scene (a weapon's outfits, or a data flag) and
// tries again, until the scene runs; then it checks trace parity against the
// TS engine. `time` then times K=60 rollbacks of the last fight on the TS
// engine (under ts_profile/hook.mjs: per system). `bench` (real_bench.sh) runs
// only the fights, takes nothing out (a refusal or a divergence is exit 1) and
// writes each fight's seed.json: the records its TS world read, for the Chrome
// worker's data class; and bundle.full.json, the fight with the tables of the whole
// game, as a client has them (bundle.json: with the fight's own). Nothing derived from the data may be committed.
//
// REAL_FIGHTS="rdense rwings": which fights (default rdense). rdense<N> is
// the benchmark's `--ai` fight, rwings<N> its `--ai --wings --player` one
// (see `wingsOf` for what of that a scene cannot say).
import '../ts_harness/own_checkout.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { NovaParse } from 'novaparse';
import { GameDataAggregator } from 'nova/dist/src/server/parsing/game_data_aggregator.js';
import { FilesystemData } from 'nova/dist/src/server/parsing/filesystem_data.js';
import { SimulationGameData } from 'nova/dist/src/client/gamedata/simulation_game_data.js';
import { profileWorld } from './ts_profile/profile_scene.mjs';
import { applyInputs, buildSceneWorld, bundleText, makeBundle, RUST_DIR, SLICES, traceLine } from '../ts_harness/scene_world.mjs';

// REAL_SLICE=escorts: another stage to probe (default missions, the last stage:
// the complete simulation, 169 systems).
const SLICE = process.env.REAL_SLICE ?? 'missions';
const STAGES = Object.keys(SLICES).filter(k => k !== '_doc');
const [native, outArg, shipsArg = '50,110', timeArg] = process.argv.slice(2);
const NOVA = path.resolve(RUST_DIR, '../packages/nova');
const OUT = path.resolve(outArg ?? path.join(RUST_DIR, 'out/real'));
if (!OUT.startsWith(path.join(RUST_DIR, 'out') + path.sep)) throw new Error('real data stays in rust/out');
fs.mkdirSync(OUT, { recursive: true });

// (The parser reports every plug-in's overrides, by name: not wanted here.)
const log = console.log;
console.log = console.warn = console.error = console.info = () => { };
const say = s => log(s);

const parse = new NovaParse(path.join(NOVA, 'Nova_Data'), false, { novaFiles: 'Nova Files', novaPlugins: 'Plug-ins' });
parse.resourceNotFoundFunction = () => { };
const agg = new GameDataAggregator([new FilesystemData(path.join(NOVA, 'objects')), parse], () => { });
agg.getSettings = async f => JSON.parse(await fs.promises.readFile(path.join(NOVA, 'settings', f), 'utf8'));

// The benchmark's `real` preset (packages/nova/scripts/rollback_benchmark.mjs).
const PRESET = { system: 'nova:130', govts: ['nova:128', 'nova:129'], ships: ['nova:164', 'nova:150', 'nova:141'] };

const SEED_TYPES = new Set(['Ship', 'Outfit', 'Weapon', 'Planet', 'System', 'Govt', 'Dude', 'Fleet', 'Junk', 'Oops',
    'SpriteSheet', 'Asteroid', 'Mission', 'Pers', 'Cron', 'PlayerStart', 'Rank']);

// The fights by name, and whether they are the --wings --player one (`wingsOf`).
const FIGHTS = { rdense: false, rwings: true };
const fights = (process.env.REAL_FIGHTS ?? 'rdense').split(/\s+/).filter(Boolean);
for (const f of fights) if (!(f in FIGHTS)) throw new Error(`unknown fight ${f}: ${Object.keys(FIGHTS).join(', ')}`);

/** The aggregator with `ids` cut down to what the scene's ships use, so that
 * makeBundle (which writes every record) holds only that. */
async function cut(ships) {
    // The system's reinforcement flët: its ships can come in, so their
    // records are needed too.
    const called = (await agg.data.System.get(PRESET.system)).reinforcements;
    const flet = called ? await agg.data.Fleet.get(called.fleet) : undefined;
    if (flet?.govt) ships = [...new Set([...ships, flet.leadShip, ...flet.escorts.map(e => e.id)])];
    const want = { Ship: new Set(ships), Weapon: new Set(), Outfit: new Set(), Govt: new Set([...PRESET.govts, ...(flet?.govt ? [flet.govt] : [])]) };
    const weapon = async id => {
        if (want.Weapon.has(id)) return;
        want.Weapon.add(id);
        const w = await agg.data.Weapon.get(id);
        for (const s of w.submunitions ?? []) await weapon(s.id);
        // The ammo's outfits.
        if (Array.isArray(w.ammoType) && w.ammoType[0] === 'outfit') want.Outfit.add(w.ammoType[1]);
        // A bay's fighter, with everything aboard.
        if (w.type === 'BayWeaponData') await hull(w.shipID);
    };
    const hulls = new Set();
    const hull = async id => {
        if (hulls.has(id)) return;
        hulls.add(id);
        want.Ship.add(id);
        for (const o of Object.keys((await agg.data.Ship.get(id)).outfits ?? {})) {
            want.Outfit.add(o);
            for (const w of Object.keys((await agg.data.Outfit.get(o)).weapons ?? {})) await weapon(w);
        }
    };
    for (const id of ships) await hull(id);
    // The system's stellars: their weapons and gövts (ai2 stage).
    for (const id of (await agg.data.System.get(PRESET.system)).planets) {
        const p = await agg.data.Planet.get(id);
        if (p.weapon) await weapon(p.weapon.id);
        if (p.govt) want.Govt.add(p.govt);
        // Its defence fleet's dude (player stage on): every hull it can launch.
        if (p.defense && STAGES.indexOf(SLICE) >= STAGES.indexOf('player')) {
            for (const s of (await agg.data.Dude.get(p.defense.dude)).ships ?? []) await hull(s.id);
        }
    }
    // From the player stage on, the bundle holds every sÿst and stëllar of the
    // universe (routes, missions), and they name their gövts: keep them all.
    if (STAGES.indexOf(SLICE) >= STAGES.indexOf('player')) delete want.Govt;
    const ids = { ...await agg.ids, ...Object.fromEntries(Object.entries(want).map(([k, v]) => [k, [...v]])) };
    return new Proxy(agg, { get: (t, k) => k === 'ids' ? Promise.resolve(ids) : typeof t[k] === 'function' ? t[k].bind(t) : t[k] });
}

/**
 * rollback_benchmark.mjs's --wings and --player on its row of ships `npcs`, as
 * {players, npcs}: the first of every three ships of a side leads the other
 * two (formation slots 0 and 1, the leader's firing group), every second pair of
 * wings is interceptors (AI 4, the wing's ships too), and ship 0 is a
 * player's. Same uuids, places and order.
 *
 * Not the benchmark's: its ship 0 is one of the NPCs with ControlledBy added,
 * brain (NpcComponent, DeathAI), gövt and firing group and all, which no game
 * makes and the engine refuses on a player's ship. Here ship 0 is a pilot's ship
 * as the client inserts it, on MultiplayerData {owner: 'pilot'}: it gets no
 * input, so it drifts and does not shoot, and nobody is its gövt's foe. Its wing
 * names it as leader and firing group, so they are its flock all the same.
 */
function wingsOf(npcs) {
    const flying = npcs.map((npc, i) => {
        const leader = i - (i % 6 & ~1);
        return {
            ...npc, owner: 'server', aiType: leader % 12 >= 6 ? 4 : 3, firingGroup: npcs[leader].uuid,
            ...(leader !== i && { formation: { leader: npcs[leader].uuid, slot: ((i - leader) >> 1) - 1 } }),
        };
    });
    const { owner, aiType, firingGroup, govt, ...player } = flying.shift();
    return { players: [{ ...player, peerId: 'pilot' }], npcs: flying };
}

/** What of the records is not as installed, as a scene's `patches`: with these its scene.json is the same fight on all the installed data (load_time_ts.mjs --data installed). What `takeOut` takes out is not in it. */
const changed = { Ship: {} };

async function attempt(name, shipIds, n, outfitsOf, ticks, wings) {
    const scene = {
        name, system: PRESET.system, slice: SLICE, ticks, inputSeed: 1, ships: [],
        npcs: Array.from({ length: n }, (_, i) => ({
            uuid: `npc${i}`, shipId: shipIds[(i >> 1) % shipIds.length], aiType: 3, govt: PRESET.govts[i % 2],
            x: (i % 10) * 180 - 900, y: Math.floor(i / 10) * 180 - 900, rotation: 0, vx: 0, vy: 0,
            outfits: outfitsOf(shipIds[(i >> 1) % shipIds.length]),
        })),
    };
    if (wings) Object.assign(scene, wingsOf(scene.npcs));
    const gameData = await cut(shipIds);
    const { world } = await buildSceneWorld(scene, 'reduced', [], gameData);
    const dir = path.join(OUT, name);
    fs.mkdirSync(dir, { recursive: true });
    const bundle = path.join(dir, 'bundle.json'), inputs = path.join(dir, 'inputs.json');
    fs.writeFileSync(bundle, bundleText(await makeBundle(scene, world, gameData)));
    fs.writeFileSync(path.join(dir, 'scene.json'), JSON.stringify({ ...scene, patches: changed }));
    fs.writeFileSync(inputs, JSON.stringify({ ships: [], frames: Array.from({ length: ticks }, () => []) }));
    const trace = path.join(dir, 'rust_trace.jsonl');
    const r = spawnSync(native, ['run', bundle, inputs, trace], { encoding: 'utf8', maxBuffer: 1 << 26 });
    if (r.status !== 0) {
        const lines = (r.stderr + r.stdout).split('\n').filter(l => l.trim() && !/RUST_BACKTRACE|^thread /.test(l));
        return { refused: lines[0] };
    }
    const mine = fs.openSync(path.join(dir, 'ts_trace.jsonl'), 'w');
    fs.writeSync(mine, JSON.stringify(traceLine(world, 0)) + '\n');
    for (let t = 1; t <= ticks; t++) {
        applyInputs(world, scene, []);
        world.step();
        fs.writeSync(mine, JSON.stringify(traceLine(world, t)) + '\n');
    }
    fs.closeSync(mine);
    const c = spawnSync('node', [path.join(RUST_DIR, 'ts_harness/compare_traces.mjs'), path.join(dir, 'ts_trace.jsonl'), trace], { encoding: 'utf8', maxBuffer: 1 << 26 });
    return {
        parity: (c.stdout + c.stderr).split('\n')[0],
        // A fresh world of the same scene on the same (cut) records.
        time: async () => profileWorld((await buildSceneWorld(scene, 'reduced', [], gameData)).world, scene,
            Array.from({ length: ticks }, () => []), 60, 16),
    };
}

/** Takes what `refused` names out of `load` (hull -> [oütf, count][]) or the
 * in-memory records, and says what it did; undefined if it does not know how. */
async function takeOut(refused, load) {
    let m = /gövt (\S+) sets/.exec(refused);
    if (m) {
        const g = await agg.data.Govt.get(m[1]);
        g.flags.warshipsRetreatAt25 = false;
        g.flags.startsDisabled = false;
        if (g.flags2) g.flags2.prefersHypergates = false;
        return 'cleared the gövt flags';
    }
    m = /hull AI flag (\w+)/.exec(refused);
    if (m) {
        for (const id of PRESET.ships) (await agg.data.Ship.get(id)).aiFlags[m[1]] = false;
        return `cleared ${m[1]} on every hull`;
    }
    if (/PD-vulnerable ship|point defense round striking a ship/.test(refused)) {
        for (const id of PRESET.ships) (await agg.data.Ship.get(id)).vulnerableTo = ['normal'];
        return 'made every hull invulnerable to point defense';
    }
    m = /fighter template (\S+) is inertialess/.exec(refused);
    if (m) {
        const fighter = await agg.data.Ship.get((await agg.data.Weapon.get(m[1])).shipID);
        fighter.physics.inertialess = false;
        for (const o of Object.keys(fighter.outfits ?? {})) {
            if ((await agg.data.Outfit.get(o)).physics?.inertialess) delete fighter.outfits[o];
        }
        return `made the fighter of bay ${m[1]} inertial`;
    }
    m = /spawn template (\S+) is an inertialess escort/.exec(refused);
    if (m) {
        const escort = await agg.data.Ship.get(m[1]);
        escort.physics.inertialess = false;
        for (const o of Object.keys(escort.outfits ?? {})) {
            if ((await agg.data.Outfit.get(o)).physics?.inertialess) delete escort.outfits[o];
        }
        return `made the reinforcement flët's ${m[1]} inertial`;
    }
    if (/is inertialess/.test(refused)) {
        let taken = 0;
        for (const [hull, outfits] of load) {
            (await agg.data.Ship.get(hull)).physics.inertialess = false;
            const keep = [];
            for (const [o, c] of outfits) {
                if ((await agg.data.Outfit.get(o)).physics?.inertialess) taken++; else keep.push([o, c]);
            }
            load.set(hull, keep);
        }
        return `made every hull inertial (${taken} outfits off)`;
    }
    // (A spawn template is named `hull|gövt|AI`: here the reinforcement flët's.)
    if (/component ReinforcementCall|: [^|\s]+\|[^|\s]*\|\d mounts wëap/.test(refused)) {
        const system = await agg.data.System.get(PRESET.system);
        for (const k of Object.keys(system)) if (/reinforcement/i.test(k)) system[k] = null;
        return 'removed the reinforcement fleet';
    }
    if (/component Asteroid/.test(refused)) {
        (await agg.data.System.get(PRESET.system)).asteroids = 0;
        return 'emptied the asteroid field';
    }
    if (/world entity planet \S+ has component TumbleAnimation/.test(refused)) {
        for (const id of (await agg.data.System.get(PRESET.system)).planets) {
            const p = await agg.data.Planet.get(id);
            if (p.gate?.kind === 'wormhole') p.gate = null;
        }
        return 'made the system\'s wormholes plain stellars';
    }
    if (/world entity planet/.test(refused)) {
        for (const id of (await agg.ids).System) {
            if (!(await agg.data.System.get(id)).planets.length) {
                PRESET.system = id;
                return 'moved to a system without stellars';
            }
        }
    }
    m = /wëap (\S+)/.exec(refused);
    if (m) {
        let taken = 0;
        for (const [hull, outfits] of load) {
            const keep = [];
            for (const [o, c] of outfits) {
                const tree = Object.keys((await agg.data.Outfit.get(o)).weapons ?? {});
                for (const w of tree) for (const x of (await agg.data.Weapon.get(w)).submunitions ?? []) if (!tree.includes(x.id)) tree.push(x.id);
                if (tree.includes(m[1])) taken++; else keep.push([o, c]);
            }
            load.set(hull, keep);
        }
        if (taken) return `took wëap ${m[1]} off`;
        // Not aboard the scene's ships: on the reinforcement flët's.
        const called = (await agg.data.System.get(PRESET.system)).reinforcements;
        const flet = called && await agg.data.Fleet.get(called.fleet);
        for (const id of flet ? [flet.leadShip, ...flet.escorts.map(e => e.id)] : []) {
            const outfits = (await agg.data.Ship.get(id)).outfits ?? {};
            for (const o of Object.keys(outfits)) {
                const tree = Object.keys((await agg.data.Outfit.get(o)).weapons ?? {});
                for (const w of tree) for (const x of (await agg.data.Weapon.get(w)).submunitions ?? []) if (!tree.includes(x.id)) tree.push(x.id);
                if (tree.includes(m[1])) { taken++; delete outfits[o]; }
            }
        }
        return taken ? `took wëap ${m[1]} off the reinforcement flët's hulls` : undefined;
    }
    return undefined;
}

/** The records the process's worlds have read so far, changes included, as
 * the seed of a SimulationGameData (make_seed.mjs does it for the synthetic set). */
async function writeSeed(file) {
    const data = {};
    for (const [type, gettable] of Object.entries(agg.data)) {
        if (gettable?.gotten && SEED_TYPES.has(type)) data[type] = gettable.gotten;
    }
    const seed = { ids: await (await cut(PRESET.ships)).ids, data, controlBitNamespaces: await agg.controlBitNamespaces, settings: {} };
    // A world built from the seed says what else it reads: settings, records.
    const probe = new SimulationGameData('', async (url, init) => {
        const answer = value => ({ ok: true, status: 200, json: async () => value });
        const m = /^\/settings\/(.*)$/.exec(String(url));
        if (m) return answer(await agg.getSettings(m[1]));
        if (!String(url).endsWith('/batch')) throw new Error(`the seed is missing ${url}`);
        const out = {};
        for (const [type, ids] of Object.entries(JSON.parse(init.body))) {
            out[type] = {};
            for (const id of ids) {
                try {
                    out[type][id] = { data: (data[type] ??= {})[id] = await agg.data[type].get(id) };
                } catch (e) {
                    out[type][id] = { error: String(e.message ?? e), notFound: true };
                }
            }
        }
        return answer(out);
    }, { seed: JSON.parse(JSON.stringify(seed)) });
    const scene = JSON.parse(fs.readFileSync(path.join(path.dirname(file), 'scene.json'), 'utf8'));
    await buildSceneWorld(scene, 'reduced', [], probe);
    seed.settings = { ...probe.settingsRead };
    fs.writeFileSync(file, JSON.stringify(seed));
}

/** The fight of `dir` with every shïp, wëap, oütf and gövt of the game in its tables. It must play like TS too. */
async function writeFull(dir) {
    const scene = JSON.parse(fs.readFileSync(path.join(dir, 'scene.json'), 'utf8'));
    const { world } = await buildSceneWorld(scene, 'reduced', [], agg);
    const bundle = path.join(dir, 'bundle.full.json'), trace = path.join(dir, 'rust_full_trace.jsonl');
    fs.writeFileSync(bundle, bundleText(await makeBundle(scene, world, agg)));
    const r = spawnSync(native, ['run', bundle, path.join(dir, 'inputs.json'), trace], { encoding: 'utf8', maxBuffer: 1 << 26 });
    if (r.status !== 0) return `REFUSED: ${(r.stderr + r.stdout).split('\n')[0]}`;
    const c = spawnSync('node', [path.join(RUST_DIR, 'ts_harness/compare_traces.mjs'), path.join(dir, 'ts_trace.jsonl'), trace], { encoding: 'utf8', maxBuffer: 1 << 26 });
    fs.rmSync(trace);
    return (c.stdout + c.stderr).split('\n')[0];
}

/** Runs the scene, taking out what is refused until it runs. */
async function settle(name, hulls, n, load, ticks, wings = false) {
    for (let tries = 0; tries < 30; tries++) {
        const r = await attempt(name, hulls, n, h => load.get(h), ticks, wings);
        if (r.parity) {
            say(`   RUNS: ${r.parity}`);
            return r;
        }
        say(`   REFUSED: ${r.refused}`);
        if (BENCH) return false;
        const did = await takeOut(r.refused, load);
        if (!did) {
            say('   (stopping: nothing to take out)');
            return false;
        }
        say(`     -> ${did}`);
    }
    return false;
}

const load = new Map();
const BENCH = timeArg === 'bench';
for (const id of PRESET.ships) {
    const ship = await agg.data.Ship.get(id);
    load.set(id, Object.entries(ship.outfits ?? {}));
    if (BENCH) continue;
    say(`\n== ${id}: mass ${ship.physics.mass}, vulnerable to ${ship.vulnerableTo}`);
    for (const [o] of load.get(id)) {
        for (const w of Object.keys((await agg.data.Outfit.get(o)).weapons ?? {})) {
            const d = await agg.data.Weapon.get(w);
            say(`   ${w}: ${d.type} ${d.guidance}, ammo ${JSON.stringify(d.ammoType)}, `
                + `${(d.submunitions ?? []).length} submunition kinds`);
        }
    }
    await settle(`hull${id.replace(':', '_')}`, [id], 4, load, 300);
}
// The whole fight on what is left, with shields that outlast it (the
// benchmark mends its fleet).
for (const id of PRESET.ships) changed.Ship[id] = { physics: { shield: (await agg.data.Ship.get(id)).physics.shield *= 200 } };
let last;
for (const fight of fights) for (const n of shipsArg.split(',').map(Number)) {
    const name = `${fight}${n}`;
    say(`\n== the fight ${name}, ${n} ships`);
    last = await settle(name, PRESET.ships, n, load, 600, FIGHTS[fight]);
    if (BENCH) {
        if (!last || !last.parity.startsWith('PARITY OK')) process.exit(1);
        await writeSeed(path.join(OUT, name, 'seed.json'));
    }
}
// (After every seed: what is read here is not what a fight's TS world reads.)
if (BENCH) for (const fight of fights) for (const n of shipsArg.split(',').map(Number)) {
    const full = await writeFull(path.join(OUT, `${fight}${n}`));
    say(`   ${fight}${n} with the whole game's tables: ${full}`);
    if (!full.startsWith('PARITY OK')) process.exit(1);
}
if (timeArg === 'time' && last) say(await last.time());
process.exit(0);
