#!/usr/bin/env node
// Differential test: TS novaparse (through the GameDataAggregator the
// simulation reads) vs the Rust port (`nova_sim parse`), on one
// Nova_Data-shaped root (`Nova Files/` + `Plug-ins/`).
//
//   node rust/ts_harness/parser_diff.mjs <root> [--no-plugins] [--bin <nova_sim>]
//        [--bench N] [--show N] [--keep <dir>] [--wasm <novaparse_wasm.wasm>]
//        [--no-sprite-sheets] [--hull-bench N]
//
// --wasm also runs the wasm32 build of the Rust parser (crates/novaparse_wasm)
// over the same root's data-fork files and requires its JSON to be
// byte-identical to the native binary's.
//
// TS side: exactly makeSyntheticGameData(root) (nova
// communication/simulation_test_fixture.ts) — `new NovaParse(root, false,
// {novaFiles: "Nova Files", novaPlugins: "Plug-ins"})` behind a
// GameDataAggregator whose first source is FilesystemData(objects/), the
// same construction the game server uses (load_nova_parse.ts). With
// --no-plugins, the same with novaPlugins: null. Records: every id of
// ids.X through data.X.get(id) for every type in TYPES, plus every
// implicit built-in-weapon outfit (`<weapon>:builtInWeapon` /
// `:builtInAmmo`) a ship references (not in ids.Outfit, but the simulation
// gets them through data.Outfit.get). Each record is normalised like the
// scene bundle (scene_world.mjs jsonSafe) and as JSON would (keys whose
// value is undefined dropped). A record whose get() rejects is
// {"__error": message} on both sides; only the presence of the error is
// compared. Also NovaParse's controlBitNamespaces (through the aggregator).
//
// Comparison: same id sets; per record, same key sets at every level,
// arrays in order, numbers by Object.is (bit-exact, -0 != 0), strings and
// booleans by ===. Exit status 1 if anything differs. SpriteSheet hulls are
// compared as the TS holds them in memory, -0 included (normaliseSheet).
// --hull-bench N times SpriteSheet hull generation alone, TS vs Rust.

import './own_checkout.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { makeSyntheticGameData } from 'nova/dist/src/communication/simulation_test_fixture.js';
import { GameDataAggregator } from 'nova/dist/src/server/parsing/game_data_aggregator.js';
import { FilesystemData } from 'nova/dist/src/server/parsing/filesystem_data.js';
import { NovaParse } from 'novaparse';
import { jsonSafe } from './scene_world.mjs';

const RUST_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const REPO = path.resolve(RUST_DIR, '..');
// Every record type the simulation reads (nova client/gamedata
// simulation_game_data.ts SimulationGameDataResources). SpriteSheet (the
// rlëD-derived collision hulls) is left out with --no-sprite-sheets.
const BASE_TYPES = ['Ship', 'Weapon', 'Outfit', 'Asteroid', 'Planet', 'System', 'Govt', 'Dude', 'Fleet',
    'Junk', 'Oops', 'Mission', 'Pers', 'Cron', 'PlayerStart', 'Rank'];
let TYPES = [...BASE_TYPES, 'SpriteSheet'];
// The aggregator asks for every hull by itself, and waits for the ships only after the outfits: one that does not load is in its record,
// and must not end this program meanwhile.
process.on('unhandledRejection', e => { if (e?.name !== 'NovaIDNotFoundError' && !/is not defined by any data source/.test(e?.message)) throw e; });
const BUILT_IN = /:builtIn(Weapon|Ammo)$/;

function parseArgs(argv) {
    const o = { root: null, plugins: true, bin: null, bench: 0, show: 5, keep: null, wasm: null, sheets: true, hullBench: 0 };
    for (let i = 0; i < argv.length; i++) {
        const a = argv[i];
        if (a === '--no-plugins') o.plugins = false;
        else if (a === '--bin') o.bin = argv[++i];
        else if (a === '--bench') o.bench = Number(argv[++i]);
        else if (a === '--show') o.show = Number(argv[++i]);
        else if (a === '--keep') o.keep = argv[++i];
        else if (a === '--wasm') o.wasm = argv[++i];
        else if (a === '--no-sprite-sheets') o.sheets = false;
        else if (a === '--hull-bench') o.hullBench = Number(argv[++i]);
        else if (!o.root) o.root = a;
        else throw new Error('unexpected argument ' + a);
    }
    if (!o.root) throw new Error('usage: parser_diff.mjs <root> [--no-plugins] [--bin nova_sim] [--bench N]');
    o.bin ??= path.join(process.env.CARGO_TARGET_DIR ?? path.join(RUST_DIR, 'target'), 'release', 'nova_sim');
    return o;
}

/** The aggregator the simulation reads (see the header). */
function makeGameData(root, plugins) {
    if (plugins) {
        return makeSyntheticGameData(root);
    }
    const novaParse = new NovaParse(root, false, { novaFiles: 'Nova Files', novaPlugins: null });
    return new GameDataAggregator([
        new FilesystemData(path.join(REPO, 'packages', 'nova', 'objects')),
        novaParse,
    ], () => { });
}

/** jsonSafe, then what JSON.stringify/parse does to undefined. */
function normalise(v) {
    return JSON.parse(JSON.stringify(jsonSafe(v, -100)));
}

/**
 * A SpriteSheet record: the base fields normalised as above, the hulls
 * copied as they are. JSON.stringify would turn the hulls' -0 (from
 * `-(y - h / 2)`) into 0, and the simulation reads the hulls in memory,
 * so their sign of zero is compared too (the Rust JSON writes "-0").
 */
function normaliseSheet(v) {
    const { hulls, ...base } = v;
    return { ...normalise(base), hulls: hulls.map(f => f.map(p => p.map(([x, y]) => [x, y]))) };
}

async function getRecord(gameData, type, id, norm = true) {
    try {
        const v = await gameData.data[type].get(id);
        if (!norm) return v;
        return type === 'SpriteSheet' ? normaliseSheet(v) : normalise(v);
    } catch (e) {
        return { __error: String(e?.message ?? e) };
    }
}

/**
 * Load + parse every record; the TS counterpart of `nova_sim parse`.
 * `norm` false skips the JSON normalisation (for timing: the Rust timing
 * excludes serialisation too).
 */
async function tsParse(root, plugins, norm = true) {
    const gameData = makeGameData(root, plugins);
    const ids = await gameData.ids;
    const out = Object.fromEntries(TYPES.map(t => [t, {}]));
    for (const type of TYPES) {
        for (const id of [...ids[type]].sort()) {
            out[type][id] = await getRecord(gameData, type, id, norm);
        }
    }
    const builtIn = new Set();
    for (const ship of Object.values(out.Ship)) {
        if (ship.__error) continue;
        for (const k of Object.keys(ship.outfits ?? {})) if (BUILT_IN.test(k)) builtIn.add(k);
        for (const w of ship.stockWeapons ?? []) {
            for (const k of [w.outfit, w.fighters]) if (typeof k === 'string' && BUILT_IN.test(k)) builtIn.add(k);
        }
    }
    for (const id of [...builtIn].sort()) {
        out.Outfit[id] = await getRecord(gameData, 'Outfit', id, norm);
    }
    const cbn = await gameData.controlBitNamespaces;
    out.controlBitNamespaces = norm ? normalise(cbn) : cbn;
    return out;
}

/** First difference between a (TS) and b (Rust), as a list of findings. */
function diff(a, b, p, out, limit) {
    if (out.length >= limit) return;
    const ta = Array.isArray(a) ? 'array' : a === null ? 'null' : typeof a;
    const tb = Array.isArray(b) ? 'array' : b === null ? 'null' : typeof b;
    if (ta !== tb) {
        out.push({ path: p, ts: a, rust: b });
        return;
    }
    if (ta === 'number') {
        if (!Object.is(a, b)) out.push({ path: p, ts: a, rust: b });
    } else if (ta === 'array') {
        if (a.length !== b.length) out.push({ path: p + '.length', ts: a.length, rust: b.length });
        for (let i = 0; i < Math.min(a.length, b.length); i++) diff(a[i], b[i], `${p}[${i}]`, out, limit);
    } else if (ta === 'object') {
        const ka = Object.keys(a).sort(), kb = Object.keys(b).sort();
        const onlyA = ka.filter(k => !(k in b)), onlyB = kb.filter(k => !(k in a));
        if (onlyA.length || onlyB.length) out.push({ path: p, keysOnlyTs: onlyA, keysOnlyRust: onlyB });
        for (const k of ka) if (k in b) diff(a[k], b[k], `${p}.${k}`, out, limit);
    } else if (a !== b) {
        out.push({ path: p, ts: a, rust: b });
    }
}

function compare(ts, rust, show) {
    const report = {};
    let allSame = true;
    for (const type of TYPES) {
        const t = ts[type], r = rust[type] ?? {};
        const ids = [...new Set([...Object.keys(t), ...Object.keys(r)])].sort();
        const res = { compared: 0, identical: 0, bothFailed: 0, onlyTs: [], onlyRust: [], differing: 0, first: [] };
        for (const id of ids) {
            if (!(id in r)) { res.onlyTs.push(id); continue; }
            if (!(id in t)) { res.onlyRust.push(id); continue; }
            res.compared++;
            const a = t[id], b = r[id];
            if (a.__error !== undefined || b.__error !== undefined) {
                if (a.__error !== undefined && b.__error !== undefined) {
                    res.identical++;
                    res.bothFailed++;
                } else {
                    res.differing++;
                    if (res.first.length < show) res.first.push({ id, ts: a.__error ?? 'ok', rust: b.__error ?? 'ok' });
                }
                continue;
            }
            const d = [];
            diff(a, b, id, d, 5);
            if (d.length === 0) res.identical++;
            else {
                res.differing++;
                if (res.first.length < show) res.first.push(...d.slice(0, 3));
            }
        }
        if (res.differing || res.onlyTs.length || res.onlyRust.length) allSame = false;
        report[type] = res;
    }
    const cbn = [];
    diff(ts.controlBitNamespaces, rust.controlBitNamespaces, 'controlBitNamespaces', cbn, show);
    if (cbn.length) allSame = false;
    report.controlBitNamespaces = cbn;
    return { report, allSame };
}

/** The wasm build over every file under root (data forks); its JSON text. */
async function wasmParse(wasmPath, root, plugins, sheets) {
    const { instance } = await WebAssembly.instantiate(fs.readFileSync(wasmPath), {});
    const e = instance.exports;
    const put = bytes => {
        const p = e.alloc(bytes.length);
        new Uint8Array(e.memory.buffer, p, bytes.length).set(bytes);
        return p;
    };
    const walk = rel => {
        for (const d of fs.readdirSync(path.join(root, rel))) {
            const r = rel ? `${rel}/${d}` : d;
            const full = path.join(root, r);
            if (fs.statSync(full).isDirectory()) walk(r);
            else {
                const pb = Buffer.from(r), db = fs.readFileSync(full);
                if (e.add_file(put(pb), pb.length, put(db), db.length) !== 0) throw new Error('add_file: no room');
            }
        }
    };
    walk('');
    const len = e.parse((plugins ? 1 : 0) | (sheets ? 0 : 2));
    return Buffer.from(new Uint8Array(e.memory.buffer, e.result_ptr(), len)).toString('utf8');
}

function median(xs) {
    const s = [...xs].sort((a, b) => a - b);
    return s[Math.floor(s.length / 2)];
}

async function main() {
    const o = parseArgs(process.argv.slice(2));
    if (!o.sheets) TYPES = BASE_TYPES;
    const root = path.resolve(o.root);
    const tmp = o.keep ?? fs.mkdtempSync(path.join(os.tmpdir(), 'parser_diff-'));
    fs.mkdirSync(tmp, { recursive: true });

    // The TS parser's diagnostics (resourceIDNotFoundWarn, the plug-in
    // logs) go to the console; keep them out of the report.
    const saved = { warn: console.warn, log: console.log, info: console.info, error: console.error };
    const quiet = () => { console.warn = console.log = console.info = console.error = () => { }; };
    const loud = () => Object.assign(console, saved);

    if (!fs.existsSync(o.bin)) {
        console.error(`parser_diff: no Rust binary at ${o.bin}; run \`cargo build --release -p cli\` (with your CARGO_TARGET_DIR) or pass --bin`);
        process.exit(2);
    }
    quiet();
    const ts = await tsParse(root, o.plugins);
    loud();
    const rustOut = path.join(tmp, 'rust.json');
    const args = ['parse', root, rustOut];
    if (!o.plugins) args.push('--no-plugins');
    if (!o.sheets) args.push('--no-sprite-sheets');
    if (o.bench) args.push('--bench', String(o.bench));
    if (o.hullBench) args.push('--hull-bench', String(o.hullBench));
    const rustStdout = execFileSync(o.bin, args, { encoding: 'utf8', maxBuffer: 1 << 26, stdio: ['ignore', 'pipe', 'ignore'] });
    const rustText = fs.readFileSync(rustOut, 'utf8');
    const rust = JSON.parse(rustText);
    if (o.keep) fs.writeFileSync(path.join(tmp, 'ts.json'), JSON.stringify(ts));

    const { report, allSame } = compare(ts, rust, o.show);
    console.log(`parser_diff ${o.root}${o.plugins ? '' : ' (no plug-ins)'}`);
    for (const type of TYPES) {
        const r = report[type];
        console.log(`  ${type}: ${r.identical}/${r.compared} identical`
            + (r.bothFailed ? ` (${r.bothFailed} fail to parse on both sides)` : '')
            + (r.onlyTs.length ? `, ${r.onlyTs.length} only in TS (${r.onlyTs.slice(0, 5).join(', ')})` : '')
            + (r.onlyRust.length ? `, ${r.onlyRust.length} only in Rust (${r.onlyRust.slice(0, 5).join(', ')})` : ''));
        for (const f of r.first) console.log('    ' + JSON.stringify(f).slice(0, 400));
    }
    const cbn = report.controlBitNamespaces;
    const ns = ts.controlBitNamespaces;
    console.log(`  controlBitNamespaces: ${cbn.length ? 'DIFFERS' : 'identical'}`
        + ` (${ns.baseSet.length} base bits, ${ns.namespaces.length} plug-in namespaces)`);
    for (const f of cbn) console.log('    ' + JSON.stringify(f).slice(0, 400));

    if (o.bench) {
        const tsMs = [];
        quiet();
        for (let i = 0; i < o.bench; i++) {
            const t0 = performance.now();
            await tsParse(root, o.plugins, false);
            tsMs.push(performance.now() - t0);
        }
        loud();
        const rustBench = JSON.parse(rustStdout.trim().split('\n').find(l => l.includes('"median_ms"')));
        console.log(`  parse time (load + every record, warm, median of ${o.bench}): `
            + `TS ${median(tsMs).toFixed(1)} ms, Rust native ${rustBench.median_ms.toFixed(1)} ms, `
            + `ratio ${(median(tsMs) / rustBench.median_ms).toFixed(1)}x`);
    }
    if (o.hullBench) {
        // SpriteSheet hull generation alone: data.SpriteSheet.get for every
        // rlëD on a parser whose id space is loaded (and the hull overlay
        // map built) before the clock starts, on a fresh parser each run
        // (the Gettables cache records). Rust: parse_sprite_sheets on an id
        // space loaded once.
        const tsMs = [];
        let sheets = 0;
        quiet();
        for (let i = 0; i < o.hullBench; i++) {
            const gameData = makeGameData(root, o.plugins);
            const ids = [...(await gameData.ids).SpriteSheet].sort();
            await gameData.data.Ship.get([...(await gameData.ids).Ship][0]).catch(() => { });
            const t0 = performance.now();
            for (const id of ids) await gameData.data.SpriteSheet.get(id).catch(() => { });
            tsMs.push(performance.now() - t0);
            sheets = ids.length;
        }
        loud();
        const rustHull = JSON.parse(rustStdout.trim().split('\n').find(l => l.includes('"hull_median_ms"')));
        console.log(`  hull generation (${sheets} sprite sheets, median of ${o.hullBench}): `
            + `TS ${median(tsMs).toFixed(1)} ms, Rust native ${rustHull.hull_median_ms.toFixed(1)} ms `
            + `(${rustHull.sheets} sheets), ratio ${(median(tsMs) / rustHull.hull_median_ms).toFixed(1)}x`);
    }
    let wasmSame = true;
    if (o.wasm) {
        wasmSame = (await wasmParse(o.wasm, root, o.plugins, o.sheets)) === rustText;
        console.log(`  wasm32 build: ${wasmSame ? 'byte-identical to native' : 'DIFFERS from native'}`);
    }
    if (!o.keep) fs.rmSync(tmp, { recursive: true, force: true });
    if (!wasmSame) {
        console.log('PARSER DIFFERS (wasm)');
        process.exit(1);
    }
    console.log(allSame ? 'PARSER IDENTICAL' : 'PARSER DIFFERS');
    process.exit(allSame ? 0 : 1);
}

main().catch(e => { console.error(e); process.exit(2); });
