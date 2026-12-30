#!/usr/bin/env node
// What TS does with a projectile wëap whose graphic (spïn, or its rlëD) the data does not have.
//   node ts_harness/repro/no_sprite_sheet.mjs [<nova_sim>]       exit 0: as described below
// On a copy of the synthetic set in rust/out/repro/no_sheet, without the blaster's (wëap
// nova:128) or without a submunition's sheet. A pilot, an NPC and a parent shot fire it.
// With <nova_sim>, says whether the Rust engine runs the same bundle, and whether it does with the
// hulls it derives from that data itself (which must be TS's, bit for bit).
import '../own_checkout.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { makeSyntheticGameData, SYNTHETIC_DATA_ROOT } from 'nova/dist/src/communication/simulation_test_fixture.js';
import { parseResourceFork } from 'resource_fork/parse';
import { buildResourceFork } from 'resource_fork/write';
import { applyInputs, buildSceneWorld, makeBundle, mergePatch, RUST_DIR, traceLine, writeBundle } from '../scene_world.mjs';
import { applyPlayerRecords, recordsByTick, stageRecords } from '../player_scene.mjs';
import { recordInputs } from '../record_inputs.mjs';

const say = console.log;
console.log = console.warn = console.error = console.info = () => { };
const OUT = path.join(RUST_DIR, 'out/repro/no_sheet'), FILE = 'Nova Files/Synthetic Data.ndat';
const native = process.argv[2];

/** The synthetic set without the resources `drop` picks; its root. */
function without(name, drop) {
    const root = path.join(OUT, name);
    fs.mkdirSync(path.join(root, 'Nova Files'), { recursive: true });
    fs.mkdirSync(path.join(root, 'Plug-ins'), { recursive: true });
    const raw = fs.readFileSync(path.join(SYNTHETIC_DATA_ROOT, FILE));
    const map = parseResourceFork(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.length));
    const all = Object.values(map).flatMap(byId => Object.values(byId));
    const kept = all.filter(r => !drop(r));
    if (kept.length === all.length) throw new Error('nothing dropped');
    fs.writeFileSync(path.join(root, FILE), Buffer.from(buildResourceFork(kept.map(r => ({
        type: r.type, id: r.id, name: r.name, data: new Uint8Array(r.data.buffer, r.data.byteOffset, r.data.byteLength),
    })))));
    return root;
}

const TICKS = 600;
const ship = (uuid, x, y, more) => ({ uuid, shipId: 'nova:129', x, y, rotation: 0, vx: 0, vy: 0, ...more });
const SCENE = {
    name: 'no_sprite_sheet', system: 'nova:128', slice: 'missions', ticks: TICKS, inputSeed: 5, ships: [],
    players: [ship('gun', 0, 150, { peerId: 'a', outfits: [['nova:128', 4]], keys: [['firePrimary', 30, 590]] }),
        ship('shot', 0, 0, { peerId: 'b', outfits: [] })],
    npcs: [ship('foe0', 2000, 2000, { aiType: 3, govt: 'nova:128', outfits: [['nova:128', 4]], target: 'foe1' }),
        ship('foe1', 2000, 2200, { aiType: 3, govt: 'nova:129', outfits: [['nova:128', 4]], target: 'foe0' })],
};
let bad = 0;
const check = (ok, what) => { if (!ok) bad++; say(`${ok ? 'shown ' : 'NOT SHOWN '} ${what}`); };
const part = (e, name) => { for (const [c, v] of e.components) if (c.name === name) return v; };

async function run(what, root, patch) {
    const gameData = makeSyntheticGameData(root);
    for (const [id, p] of Object.entries(patch ?? {})) mergePatch(await gameData.data.Weapon.get(id), p);
    const inputs = await recordInputs(SCENE);
    const { world } = await buildSceneWorld(SCENE, 'reduced', [], gameData);
    await stageRecords(world, inputs);
    const dir = path.join(OUT, what.replace(/\W+/g, '_'));
    fs.mkdirSync(dir, { recursive: true });
    writeBundle(path.join(dir, 'bundle.json'), await makeBundle(SCENE, world, gameData, inputs));
    fs.writeFileSync(path.join(dir, 'inputs.json'), JSON.stringify(inputs));
    const records = recordsByTick(inputs), shots = {}, sheets = {};
    for (const id of ['nova:128', ...Object.keys(patch ?? {}).flatMap(k => (patch[k].submunitions ?? []).map(s => s.id))]) {
        sheets[id] = (await gameData.data.Weapon.get(id)).animation?.images.baseImage.id;
    }
    let threw;
    const trace = [JSON.stringify(traceLine(world, 0))];
    try {
        for (let t = 0; t < TICKS; t++) {
            applyInputs(world, SCENE, inputs.frames[t]);
            applyPlayerRecords(world, records, t);
            world.step();
            trace.push(JSON.stringify(traceLine(world, t + 1)));
            for (const [uuid, e] of world.entities) {
                const id = part(e, 'ProjectileComponent')?.id ?? part(e, 'Projectile')?.id;
                if (!id) continue;
                const s = shots[id] ??= { by: new Set(), n: new Set(), hull: false };
                s.by.add(part(e, 'Source')); s.n.add(uuid);
                for (const [c, v] of e.components) if (/Hurtbox/.test(c.name) && v) s.hull = true;
            }
        }
    } catch (e) { threw = e.stack; }
    let rust;
    if (native) {
        const r = spawnSync(native, ['run', path.join(dir, 'bundle.json'), path.join(dir, 'inputs.json'), path.join(dir, 'trace.jsonl')], { encoding: 'utf8' });
        fs.writeFileSync(path.join(dir, 'ts_trace.jsonl'), trace.join('\n') + '\n');
        const same = () => spawnSync('node', [path.join(RUST_DIR, 'ts_harness/compare_traces.mjs'), path.join(dir, 'ts_trace.jsonl'), path.join(dir, 'trace.jsonl')], { encoding: 'utf8' });
        const first = r.status === 0 && same().stdout.split('\n')[0];
        const bare = JSON.parse(fs.readFileSync(path.join(dir, 'bundle.json')));
        delete bare.hulls.spriteSheets;
        fs.writeFileSync(path.join(dir, 'no_hulls.json'), JSON.stringify(bare, (_, v) => Object.is(v, -0) ? '@-0@' : v).replaceAll('"@-0@"', '-0.0'));
        const hulls = spawnSync(native, ['hulls-check', path.join(dir, 'bundle.json'), root, '--hulls-no-plugins'], { encoding: 'utf8' });
        const own = spawnSync(native, ['run', path.join(dir, 'no_hulls.json'), path.join(dir, 'inputs.json'), path.join(dir, 'trace.jsonl'),
            '--hulls-root', root, '--hulls-no-plugins'], { encoding: 'utf8' });
        check(hulls.status === 0 && own.status === 0 && same().status === 0, `${what}: with the hulls Rust derives, the same: ${(hulls.stdout + hulls.stderr + own.stderr).split('\n')[0]}`);
        rust = r.status === 0 ? `runs it: ${first}` : (r.stderr + r.stdout).split('\n')[0];
    }
    return { threw, shots, sheets, armor: part(world.entities.get('shot') ?? { components: [] }, 'Armor')?.current, rust, gameData };
}

const has = (o, id) => o.shots[id] && [o.shots[id].by.has('gun'), o.shots[id].by.has('foe0') || o.shots[id].by.has('foe1'), o.shots[id].hull].every(Boolean);
const report = (what, o, id) => {
    check(!o.threw, `${what}: nothing throws, neither the load nor a step${o.threw ? `: ${o.threw}` : ''}`);
    check(o.sheets[id] === 'default', `${what}: the parser gives wëap ${id} the sheet "default"`);
    check(has(o, id), `${what}: a pilot's and an NPC's are in flight, with a hurtbox (${o.shots[id]?.n.size ?? 0} shots)`);
    if (o.rust) say(`       ${what}: the Rust engine ${o.rust}`);
};
const control = await run('control', SYNTHETIC_DATA_ROOT);
check(!control.threw && has(control, 'nova:128') && control.armor < 90, `control: with its sheet (${control.shots['nova:128'].n.size} shots, the target at armor ${control.armor})`);
for (const type of ['spïn', 'rlëD']) {
    const o = await run(`no ${type}`, without(type, r => r.type === type && r.id === 3000));
    report(`no ${type}`, o, 'nova:128');
    check(o.armor < 90, `no ${type}: they hit and do damage (the target at armor ${o.armor})`);
    if (type === 'spïn') {
        const sheet = await o.gameData.data.SpriteSheet.get('default');
        check(JSON.stringify(sheet.hulls) === '[[[[-1,-1],[1,-1],[1,1],[-1,1]]]]', 'the sheet "default" is a built-in: one frame, a hull of 2 x 2 pixels');
    }
}
const sub = await run('submunition', without('sub', r => r.type === 'rlëD' && r.id === 3001),
    { 'nova:128': { shotDuration: 300, submunitions: [{ id: 'nova:142', count: 2, theta: 20, limit: 0, fireAtNearest: false, subIfExpire: true }] } });
check(!sub.threw && sub.sheets["nova:142"] === "default" && sub.shots["nova:142"]?.hull && has(sub, "nova:128"), `as a submunition: the same (${sub.shots['nova:142']?.n.size ?? 0} shots)${sub.threw ? `: ${sub.threw}` : ''}`);
if (sub.rust) say(`       as a submunition: the Rust engine ${sub.rust}`);
process.exit(bad ? 1 : 0);
