#!/usr/bin/env node
// Every ship there can be, as TypeScript completes it and as the engine does (sim::derive_check):
//   node ts_harness/derive_hulls.mjs <nova_sim> [--data synthetic|stock|plugins] [--jobs N] [--per N] [--out <dir>]
// TS writes both halves (deriveEntityComponents' and one step later) of every shïp, stock, as an NPC, as a
// pilot's, and as a pilot's whose magazines and fuel tanks are listed with none in them; and of a pilot's shïp with each oütf
// on top of its stock, one of it and none of it; `nova_sim derive` compares.
// A shïp TS itself cannot stage is told and left out. One the engine refuses is told with its reason: no difference if
// EXPECTED names the reason, else a failure (that the engine has another derivation than TS is no reason).
// stock, plugins: the local game data, read only. Their output is LOCAL ONLY: rust/out, which is git-ignored.
// Exits with 1 if anything differs, or is refused for any other reason.
import './own_checkout.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url)), RUST = path.dirname(HERE), NOVA = path.join(RUST, '../packages/nova');
const [nova, ...args] = process.argv.slice(2);
const opt = (name, or) => args.includes(name) ? args[args.indexOf(name) + 1] : or;
const DATA = opt('--data', 'synthetic'), JOBS = Number(opt('--jobs', 6)), PER = Number(opt('--per', 40)), PIECE = opt('--piece');
const OUT = path.resolve(opt('--out', path.join(RUST, 'out/derive_hulls', DATA)));

/** What no record of the synthetic data has: a hull only planet wëaps hit, an oütf that weighs a share of the
 * hull's mass (60.2 of the Warden's), and one with a flag. */
const PATCHES = {
    Ship: { 'nova:130': { physics: { mass: 430 } }, 'nova:132': { vulnerableTo: ['planetType'] } },
    Outfit: { 'nova:131': { massScalesWithShipMass: true }, 'nova:174': { physics: { inertialess: true } },
        'nova:128': { weapons: { 'nova:128': 2 } } }, // (none here mounts two of a wëap)
};
/** Why the engine may refuse a shïp, by data set: what it has not ported, or no ship may have. */
const EXPECTED = {
    synthetic: [],
    stock: [],
    plugins: [],
}[DATA];
/** The reason itself, without who and where. */
const reason = l => l.replace(/^.*unsupported in the \w+ stage: /s, '');
async function gameData() {
    if (DATA === 'synthetic') return (await import('./scene_world.mjs')).sceneGameData({ patches: PATCHES });
    const [{ GameDataAggregator }, { FilesystemData }, { NovaParse }] = await Promise.all([
        import('nova/dist/src/server/parsing/game_data_aggregator.js'), import('nova/dist/src/server/parsing/filesystem_data.js'), import('novaparse')]);
    const gd = new GameDataAggregator([new FilesystemData(path.join(NOVA, 'objects')),
        new NovaParse(path.join(NOVA, 'Nova_Data'), false, { novaFiles: 'Nova Files', novaPlugins: DATA === 'plugins' ? 'Plug-ins' : null })], () => { });
    gd.getSettings = async f => JSON.parse(fs.readFileSync(path.join(NOVA, 'settings', f), 'utf8'));
    return gd;
}
const run = (cmd, a) => new Promise(done => {
    const c = spawn(cmd, a, { stdio: ['ignore', 'pipe', 'pipe'] });
    let said = '';
    for (const s of [c.stdout, c.stderr]) s.setEncoding('utf8').on('data', t => { said += t; });
    c.on('close', status => done({ status, said }));
});

if (PIECE === undefined) {
    fs.rmSync(OUT, { recursive: true, force: true });
    fs.mkdirSync(OUT, { recursive: true });
    const ids = await (await gameData()).ids, all = ids.Ship.length * 3 + ids.Outfit.length * 2;
    const pieces = Array.from({ length: Math.ceil(all / PER) }, (_, k) => k), said = [];
    await Promise.all(Array.from({ length: JOBS }, async () => {
        while (pieces.length) {
            const r = await run(process.execPath, [fileURLToPath(import.meta.url), nova, ...args, '--out', OUT, '--piece', String(pieces.shift())]);
            said.push(r.status === 0 ? r.said : `FAILED ${r.said}`);
        }
    }));
    const lines = said.join('').split('\n'), count = w => lines.filter(l => l.startsWith(w));
    const ships = count('derive: ').reduce((n, l) => n + parseInt(l.slice(8)), 0), wanted = count('WANTED ').reduce((n, l) => n + parseInt(l.slice(7)), 0);
    fs.writeFileSync(path.join(OUT, 'said.txt'), lines.join('\n'));
    const refused = count('REFUSED'), unstaged = count('UNSTAGED'), unexpected = refused.filter(l => !EXPECTED.some(e => e.test(reason(l))));
    const bad = count('DIFFERS ').length + count('FAILED').length + unexpected.length;
    for (const l of [...unexpected.map(l => `NOT EXPECTED: ${l}`), ...count('DIFFERS '), ...count('FAILED'), ...refused.filter(l => !unexpected.includes(l)), ...unstaged].slice(0, 40)) console.log(l.slice(0, 600));
    console.log(`DERIVE HULLS ${bad ? 'DIFFER' : 'OK'} (${DATA}): ${all} asked for, ${wanted} staged, ${unstaged.length} TS cannot stage, ${refused.length} refused; `
        + `${ships} ships compared (with their fighters), ${bad} differences or failures: ${path.join(OUT, 'said.txt')}`);
    process.exit(bad || wanted + unstaged.length !== all ? 1 : 0);
}

const { applyShipState, buildSceneWorld, copyOf, makeBundle, writeBundle } = await import('./scene_world.mjs'), { shipsFile } = await import('./bundle_text.mjs');
const { encodeArrivals, stageRecords } = await import('./player_scene.mjs');
console.warn = () => { };
const gd = await gameData(), ids = await gd.ids, build = s => buildSceneWorld(s, 'reduced', [], gd);
const ships = [...ids.Ship].sort(), outfits = [...ids.Outfit].sort();
const all = [...ships.map(id => ({ npc: id })), ...ships.map(id => ({ pilot: id })), ...ships.map(id => ({ pilot: id, empty: true })),
    ...[1, 0].flatMap(n => outfits.map(o => ({ pilot: ships[0], o, n })))];
const room = { name: 'derive_hulls', system: ids.System.includes('nova:128') ? 'nova:128' : ids.System[0], slice: 'missions', ticks: 1, inputSeed: 1, ships: [], players: [], npcs: [] };
const templates = [], records = [];
for (const [k, { npc, pilot, o, n, empty }] of all.slice(PIECE * PER, (Number(PIECE) + 1) * PER).entries()) {
    const uuid = `s${k}`, peerId = `p${k}`;
    try {
        if (npc) {
            // (Whether TS can stage it.)
            await build({ ...room, npcs: [{ uuid, shipId: npc, aiType: 3, govt: null, x: 0, y: 0, rotation: 0, vx: 0, vy: 0 }] });
            templates.push({ id: npc, govt: null, aiType: 3 });
            continue;
        }
        const own = (await gd.data.Ship.get(pilot)).outfits ?? {}, has = Object.entries(o ? { ...own, [o]: n && (own[o] ?? 0) + n } : { ...own });
        for (const x of empty ? has : []) if (!Object.keys((await gd.data.Outfit.get(x[0])).weapons ?? {}).length) x[1] = 0;
        const arrival = { uuid, peerId, shipId: pilot, x: 100, y: 100, rotation: 1, vx: 0, vy: 0, tick: 0, outfits: has };
        const [[, input]] = await encodeArrivals({ ...room, arrivals: [arrival] }, build, applyShipState);
        records.push({ tick: 0, peerId, seq: 0, inputs: [input] });
    } catch (e) {
        console.log(`UNSTAGED ${npc ?? pilot} ${o ?? ''}: ${String(e.message ?? e).slice(0, 200)}`);
    }
}
console.log(`WANTED ${templates.length + records.length}`);
const scene = { ...room, templates }, inputs = { frames: [[]], records };
const { world } = await build(scene);
await stageRecords(world, inputs);
const bundle = copyOf(await makeBundle(scene, world, gd, inputs, []));
/** Compares these ships; those the engine refuses to load are found by halves. */
let n = 0;
// (The others are the room's own: its defence fleet's, say.)
const asked = new Set(templates.map(t => `${t.id}||${t.aiType}`));
async function compare(keys, added) {
    const file = path.join(OUT, `${PIECE}.${n++}.json`), t = Object.entries(bundle.tsShips.spawnTemplates);
    writeBundle(file, { ...bundle, tsShips: { ...bundle.tsShips, added, spawnTemplates: Object.fromEntries(t.filter(([k]) => keys.includes(k) || !asked.has(k))) } });
    const r = await run(nova, ['derive', file]);
    for (const f of [file, shipsFile(file)]) fs.rmSync(f);
    if (r.status < 2) return process.stdout.write(r.said.replaceAll(/^  /gm, 'DIFFERS ').replaceAll(/^NOT EXPECTED: (REFUSED)/gm, '$1'));
    if (keys.length + added.length < 2) return console.log(`REFUSED ${keys[0] ?? `${added[0].derived.Ship.id} ${added[0].uuid}`}: ${r.said.trim()}`);
    const half = l => [l.slice(0, l.length >> 1), l.slice(l.length >> 1)];
    if (keys.length && added.length) { await compare(keys, []); return compare([], added); }
    const [[a, b], [c, d]] = [half(keys), half(added)];
    await compare(a, c);
    await compare(b, d);
}
await compare([...asked], bundle.tsShips.added);
process.exit(0);
