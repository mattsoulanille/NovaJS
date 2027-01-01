#!/usr/bin/env node
// Random values in the game's data: a scene, some values of the records it loads changed to what a data file's 16 bits can say, and TS against Rust in the room.
//   node ts_harness/fuzz_data.mjs <nova_sim> <sim_wasm.wasm (features bridge)> <outDir> --seeds <first>[-<last>] [--jobs <n>] [--k 4] [--ticks <n>] [--types Weapon,Fleet,...] [--share 0.25]
//       [--rollback] [--display] [--joins 0.2] [--rooms 0.2] [--empty | --every-text] [--plant <n>] <scenes...>
// Each seed draws a scene, --k edits (weapons most often, and of them those that somebody in the room has; to --share of the records of systems, stellars, fleets, persons, missions and so on),
// and with --rooms the system, the limits and the room's seed as well. Then: TS and Rust, a digest every 10 ticks. --rollback: wasm and the native rollbacks. --display: each frame
// that the display is told against TS's encoder, with a rollback before each (bench/bridge/check.mjs). --joins: late joiners of that share of the rooms (scene_baselines.mjs).
// --empty: each edit makes a text '' or a number 0, whatever it is: TS counts both as not there in many places (truth_tests.mjs), an Option does not.
// --every-text: no draw: text field after text field of all the records is made '' wherever it is, in each of the scenes in turn; --seeds 0-<n> is a share of them, and the last lines say how many there are.
// What is told of a seed: OK; OK, and the same (the edits changed nothing in the play); refused (Rust says no to the data, for a reason on the list of refused_data.mjs, each counted at the end; any other is a fault); TS throws; or FAILED, whose room is kept.
// Exit 1: a room that differs, a refusal that is not on the list, or a panic. From the final round (Fable), whose rooms these were first. --plant: how many rooms show the fault (nova_sim of plants.mjs --out).
import './own_checkout.mjs';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { needsBridge } from './display.mjs';
import { draws } from './late_room.mjs';
import { allReasons, refusedData } from './refused_data.mjs';
import { copyOf, sceneGameData } from './scene_world.mjs';

const RUST = path.resolve(import.meta.dirname, '..'), argv = process.argv.slice(2), opt = (n, d) => { const i = argv.indexOf(n); return i < 0 ? d : argv.splice(i, 2)[1]; }, flag = n => { const i = argv.indexOf(n); return i >= 0 && !!argv.splice(i, 1); };
const [FIRST, LAST = FIRST] = opt('--seeds', '1').split('-').map(Number), JOBS = Number(opt('--jobs', 4)), K = Number(opt('--k', 4)), TICKS = Number(opt('--ticks', 0)), ONLY = opt('--types')?.split(','), PX = Number(opt('--share', 0.25)), PLANT = opt('--plant');
const DISPLAY = flag('--display'), EVERY_TEXT = flag('--every-text'), EMPTY = flag('--empty'), ROLLBACK = flag('--rollback'), JOINS = Number(opt('--joins', 0)), PSCENE = Number(opt('--rooms', 0)), [NATIVE, WASM, OUT, ...SCENES] = argv.map(a => path.resolve(a));
if (!SCENES.length) { console.error('usage: see the head of fuzz_data.mjs'); process.exit(2); }
if (DISPLAY) needsBridge(WASM);
const say = console.log;
console.log = console.warn = console.info = () => { };

/** A tool of this directory (or a program), in a process of its own: its output, or what it said as it failed. */
const run = (cmd, ...a) => new Promise((done, fail) => {
    const [c, l] = cmd.endsWith('.mjs') ? ['node', [path.join(RUST, cmd), ...a]] : [cmd, a], p = spawn(c, l.map(String), { cwd: RUST, env: { ...process.env, PLANT: PLANT ?? '0' }, timeout: 1_200_000 });
    let text = '';
    for (const o of [p.stdout, p.stderr]) o.setEncoding('utf8').on('data', d => { text += d; });
    p.on('close', (code, signal) => code === 0 ? done(text) : fail(Object.assign(new Error(signal ? `killed: ${signal}` : text.split('\n').filter(l => l.trim() && !/^\s+at |^node:|^Node\.js|^\s*\^|RUST_BACKTRACE/.test(l)).slice(0, 3).join(' | ').slice(0, 700)), { text, signal })));
});

const SKIP = /^(position|size|spriteFrameSize|animationDelay|firstFrame|frameRate|particles|landingPict|barPict|weight$|salary|priceMod|basePrice|payVal|dispWeight|datePostInc|availS|travelStel$|returnStel$|compGovt$|shipSyst$|shipDude$|auxShipDude$|auxShipSyst$|tradeTiers|specialTech|animation|images|pict|infoPict|hireInfoPict|targetPict|desc|price|techLevel|buyRandom|hireRandom|trailParticles|hitParticles|beamAnimation\.(lightning|beamColor|coronaColor|coronaFalloff)|displayWeight|id$|name$|prefix|writerPrefix|contribute|require|sound|loopSound|useFiringAnimation|spriteFrameWidth|length$|falloff|spinFrameInterval|maxAmmo|damage\.ionizationColor|color|scanMask|.*[Ee]xplosion|.*Pict|.*[Vv]oice)/;
// [regex on "Type.path", scale]: value = raw int16 * scale
const SCALES = [[/^Weapon\..*(reload|burstReload)$/, 1000 / 30], [/^Weapon\.shotDuration$/, 1000 / 30], [/^Weapon\.proxSafety$/, 1 / 30],
    [/^Weapon\.shotSpeed$/, 0.3], [/theta$/, 2 * Math.PI / 360], [/^Ship\.deathDelay$/, 1 / 30]];
const NONNEG = /burstCount|decay|accuracy|jamVulnerabilities|inheritedJamming/;

function leaves(o, p, out) {
    for (const [k, v] of Object.entries(o ?? {})) {
        const q = p ? `${p}.${k}` : k;
        if (SKIP.test(q) || SKIP.test(k)) continue;
        if (typeof v === 'number' || typeof v === 'boolean') out.push([q, v]);
        else if (Array.isArray(v)) { if (v.every(x => typeof x === 'number') && v.length && v.length <= 4) out.push([q, v]); else if (k === 'submunitions') out.push([q, v]); }
        else if (v && typeof v === 'object') leaves(v, q, out);
    }
    return out;
}
/** Every text and number of a record, with those that `leaves` skips. (Not its id, which is its key, and not the words of a fixed list: Rust knows no other.) */
function blanks(o, p, out) {
    for (const [k, v] of Object.entries(o ?? {})) {
        const q = p ? `${p}.${k}` : k;
        if (typeof v === 'number' && v || typeof v === 'string' && v) out.push([q, typeof v === 'number' ? 0 : '']);
        else if (v && typeof v === 'object' && !Array.isArray(v)) blanks(v, q, out);
    }
    return out;
}
function setPath(o, p, v) { const ks = p.split('.'); let c = o; for (const k of ks.slice(0, -1)) c = c[k] ??= {}; c[ks.at(-1)] = v; }
function mergeInto(a, b) { for (const [k, v] of Object.entries(b)) { if (v && typeof v === 'object' && !Array.isArray(v) && a[k] && typeof a[k] === 'object' && !Array.isArray(a[k])) mergeInto(a[k], v); else a[k] = v; } return a; }

const usedMemo = new WeakMap();
function used(data, scene) {
    if (usedMemo.has(data)) return usedMemo.get(data);
    const text = JSON.stringify({ ...scene, patches: undefined });
    const outs = new Set(); for (const s of Object.values(data.Ship ?? {})) for (const o of Object.keys(s.outfits ?? {})) outs.add(o);
    for (const o of Object.keys(data.Outfit ?? {})) if (text.includes(`"${o}"`)) outs.add(o);
    const ws = new Set(); for (const o of outs) for (const w of Object.keys(data.Outfit?.[o]?.weapons ?? {})) ws.add(w);
    for (let n = -1; n !== ws.size;) { n = ws.size; for (const w of [...ws]) for (const sub of data.Weapon?.[w]?.submunitions ?? []) ws.add(sub.id); }
    const r = [...ws].filter(w => data.Weapon?.[w]); usedMemo.set(data, r); return r;
}
function mutate(rand, data, scene) {
    const int = (a, b) => a + Math.floor(rand() * (b - a + 1));
    const pick = a => a[int(0, a.length - 1)];
    const raw = (orig) => { // an int16 a data file could hold
        const r = rand();
        if (r < 0.30) return pick([0, 1, -1, 2, 3]);
        if (r < 0.45) return -Math.round(orig) || -5;
        if (r < 0.65) return Math.round(orig) + int(-3, 3);
        if (r < 0.80) return int(-40, 400);
        if (r < 0.90) return pick([32767, -32768, 10000, -10000, 1000, 255, 256, 127, 128]);
        return int(-2000, 2000);
    };
    const xt = Object.keys(extra).filter(t => !ONLY || ONLY.includes(t));
    data = { ...data, ...extra };
    const types = Object.keys(data).filter(t => ['Ship', 'Weapon', 'Outfit', 'Govt'].includes(t) && (!ONLY || ONLY.includes(t)));
    const weapons = Object.keys(data.Weapon ?? {});
    const edits = [];
    const patch = {};
    for (let i = 0; i < K; i++) {
        // weapons twice as often
        const type = xt.length && rand() < PX ? pick(xt) : rand() < 0.45 && types.includes('Weapon') ? 'Weapon' : pick(types);
        const usedW = used(data, scene);
        const id = type === 'Weapon' && usedW.length && rand() < 0.85 ? pick(usedW) : pick(Object.keys(data[type]));
        const rec = data[type][id];
        if (EMPTY) {
            const ls = blanks(rec, '', []).filter(([p]) => !NOT_BLANK.test(p)), texts = ls.filter(l => l[1] === ''), of = rand() < 0.6 && texts.length ? texts : ls;
            if (!of.length) continue;
            const [p, v] = pick(of);
            setPath(patch, `${type}.${id}.${p}`, v);
            edits.push(`${type}.${id}.${p}=${JSON.stringify(v)}`);
            continue;
        }
        const ls = leaves(rec, '', []);
        if (type === 'Ship' && rand() < 0.3 && data.Outfit) { // loadout
            const o = pick(Object.keys(data.Outfit)); const n = pick([0, 1, 1, 2, 3, 8]);
            setPath(patch, `Ship.${id}.outfits`, { ...rec.outfits, ...(patch.Ship?.[id]?.outfits ?? {}), [o]: n });
            edits.push(`Ship.${id}.outfits.${o}=${n}`); continue;
        }
        if (!ls.length) continue;
        const HOT = /^(physics\.|damage\.|reload|shotSpeed|shotDuration|burst|accuracy|prox|blast|submunitions|detonate|oneAmmo|fireSim|exclusive|cantFire|ammoType|jam|seeker|decay|weapons|cloak|maxOdds|skillMult|disableArmor|strength|deathDelay|aiFlags|inherentAI|freeCargo|crew)/;
        const hot = ls.filter(([q]) => HOT.test(q));
        const [p, v] = hot.length && rand() < 0.8 ? pick(hot) : pick(ls);
        const full = `${type}.${p}`;
        let nv;
        if (typeof v === 'boolean') nv = !v;
        else if (p === 'submunitions') {
            if (rec.type !== 'ProjectileWeaponData' && rec.type !== 'BeamWeaponData') continue;
            const projectiles = weapons.filter(w => data.Weapon[w].type === 'ProjectileWeaponData');
            nv = rand() < 0.15 ? [] : [{ id: rand() < 0.2 ? id : pick(rand() < 0.85 ? projectiles : weapons), count: pick([0, 1, 2, 3, -1, -3, 7, 1, 2]), theta: pick([0, 0, 10, -10, 45, -45, 180, -180, 360, 400, -1]) * 2 * Math.PI / 360,
                limit: pick([0, 0, 1, 2, 3, -1]), fireAtNearest: rand() < 0.4, subIfExpire: rand() < 0.6 }];
        } else if (Array.isArray(v)) { nv = v.map(x => rand() < 0.5 ? x : NONNEG.test(p) ? Math.min(100, Math.abs(raw(x))) : raw(x)); }
        else {
            const sc = SCALES.find(([re]) => re.test(full));
            if (sc) nv = raw(v / sc[1]) * sc[1];
            else if (/turnRate$/.test(p)) { nv = v !== 0 && Number.isFinite(v) ? v * pick([0, -1, 2, 0.5, 3, 10, 1 / 3]) : pick([0, 1, -1, 3]) * (Math.PI / 180) * 3; if (!Number.isFinite(nv)) continue; }
            else if (!Number.isInteger(v)) { nv = v * pick([0, -1, 2, 3, 10]); }
            else nv = raw(v);
            if (NONNEG.test(p)) nv = Math.abs(nv);
            if (p === 'damage.passThroughShield') nv = v ? 0 : 1;
            if (Object.is(nv, -0)) nv = 0;
        }
        setPath(patch, `${type}.${id}.${p}`, nv);
        if (type === 'Weapon' && p === 'shotSpeed' && rec.physics) setPath(patch, `Weapon.${id}.physics.speed`, nv);
        if (type === 'Weapon' && p === 'physics.speed') setPath(patch, `Weapon.${id}.shotSpeed`, nv);
        if (type === 'Weapon' && p === 'shotDuration' && rec.type === 'BeamWeaponData') { nv = Math.round(nv * 30 / 1000) * 1000 / 56; setPath(patch, `Weapon.${id}.shotDuration`, nv); setPath(patch, `Weapon.${id}.onScreenDuration`, nv); }
        edits.push(`${full.replace(type, `${type}.${id}`)}=${JSON.stringify(nv)}`);
    }
    return { patch, edits };
}

const NOT_BLANK = /^animation|^(id|type|guidance|ammoType|exitType|fireGroup)$/;
/** Every text field that a record of `data` or `extra` has, by its type. */
function textFields(data) {
    const all = new Set();
    for (const [type, records] of Object.entries({ ...data, ...extra })) for (const r of Object.values(records)) for (const [p, v] of blanks(r, '', [])) if (v === '' && !NOT_BLANK.test(p)) all.add(`${type}|${p}`);
    return [...all].sort();
}
/** Field number `n` of them made '' in every record that has it. */
function emptied(data, n) {
    const [type, p] = textFields(data)[n]?.split('|') ?? [], patch = {};
    if (!type) return;
    let k = 0;
    for (const [id, r] of Object.entries({ ...data, ...extra }[type])) if (blanks(r, '', []).some(b => b[0] === p)) { setPath(patch, `${type}.${id}.${p}`, ''); k++; }
    return { patch, edits: [`${type}.*.${p}="" (${k})`] };
}

const EXTRA = ['Asteroid', 'Planet', 'System', 'Dude', 'Fleet', 'Pers', 'Junk', 'Rank', 'Mission'], game = await sceneGameData({ patches: {} }), ids = await game.ids, extra = {};
for (const t of EXTRA) { extra[t] = {}; for (const id of ids[t]) extra[t][id] = await game.data[t].get(id); }
const lastHash = f => JSON.parse(fs.readFileSync(f, 'utf8').trimEnd().split('\n').at(-1)).hash;
const every = ['--digest-every', 10], tally = new Map(), reasons = new Map(), note = k => tally.set(k, (tally.get(k) ?? 0) + 1), bases = new Map();
/** One room of TS and Rust, in `out`; the digest it ends with. */
async function play(scene, out, stage) {
    const at = f => path.join(out, f);
    fs.mkdirSync(out, { recursive: true });
    fs.writeFileSync(at('scene.json'), JSON.stringify(scene));
    stage('TS');
    await run('ts_harness/record_inputs.mjs', at('scene.json'), at('inputs.json'));
    await run('ts_harness/run_scene.mjs', at('scene.json'), at('inputs.json'), out, ...every, '--no-trace');
    stage('Rust');
    await run(NATIVE, 'run', at('bundle.json'), at('inputs.json'), '/dev/null', '--digest', at('rust_digest.jsonl'), ...every);
    stage('differs');
    await run('ts_harness/compare_digests.mjs', at('ts_digest.jsonl'), at('rust_digest.jsonl'), '--allow', NATIVE);
    return lastHash(at('ts_digest.jsonl'));
}
/** Every reason of a refusal, also those that the engine only counts. */
const reasonsOf = (out, text) => allReasons(text, JSON.parse(fs.readFileSync(path.join(out, 'bundle.json'), 'utf8')), async bundle => {
    const f = path.join(out, 'fewer.json');
    fs.writeFileSync(f, JSON.stringify(bundle));
    return run(NATIVE, 'run', f, path.join(out, 'inputs.json'), '/dev/null').then(() => { throw new Error(`${f}: the engine takes the room without the things that it named`); }, e => e.text);
});
/** The scene as it is: what it loads, and how it ends. */
const baseOf = file => bases.get(file) ?? bases.set(file, (async () => {
    const scene = JSON.parse(fs.readFileSync(file, 'utf8')), out = path.join(OUT, `base_${path.basename(file, '.json')}`);
    if (TICKS && scene.ticks > TICKS) scene.ticks = TICKS;
    const hash = await play(scene, out, () => { }), data = JSON.parse(fs.readFileSync(path.join(out, 'bundle.json'), 'utf8')).gameData;
    fs.rmSync(out, { recursive: true, force: true });
    return { scene, data, hash };
})()).get(file);

let failed = 0, next = FIRST;
async function one(seed) {
    const rand = draws(seed * 7919 + 13), file = SCENES[EVERY_TEXT ? seed % SCENES.length : Math.floor(rand() * SCENES.length)], { scene: base, data, hash } = await baseOf(file), scene = copyOf(base), out = path.join(OUT, `fuzz_${seed}`), at = f => path.join(out, f);
    const drawn = EVERY_TEXT ? emptied(data, Math.floor(seed / SCENES.length)) : mutate(rand, data, scene);
    if (!drawn) return note('past the last field');
    const { patch, edits } = drawn;
    mergeInto(scene.patches ??= {}, patch);
    const system = `nova:${128 + Math.floor(rand() * 5)}`;
    if (rand() < PSCENE && system !== scene.system) { scene.system = system; delete scene.gravity; edits.push(`system=${system}`); }
    if (rand() < PSCENE * 0.6) { scene.limits = 'original'; edits.push('limits=original'); }
    if (rand() < PSCENE && scene.rngSeed !== undefined) edits.push(`rngSeed=${scene.rngSeed = Math.floor(rand() * 1e6)}`);
    scene.name = `fuzz_${seed}`;
    let stage, told, bad = false;
    try {
        const same = await play(scene, out, s => { stage = s; }) === hash, joins = rand() < JOINS;
        if (ROLLBACK) {
            stage = 'wasm';
            await run('ts_harness/run_wasm.mjs', WASM, at('bundle.json'), at('inputs.json'), '/dev/null', '--digest', at('wasm_digest.jsonl'), ...every);
            await run('ts_harness/compare_digests.mjs', at('rust_digest.jsonl'), at('wasm_digest.jsonl'), '--allow', NATIVE);
            stage = 'rollback';
            await run(NATIVE, 'rollback', at('bundle.json'), at('inputs.json'));
        }
        if (DISPLAY && !same) { stage = 'display'; await run('bench/bridge/check.mjs', WASM, out, '--rollback'); note('displays alike'); }
        if (joins && !same) {
            stage = 'joiners';
            // (A room in which only one can join has no two to compare: no fault.)
            await run('ts_harness/scene_baselines.mjs', NATIVE, WASM, at('join'), '--seed', seed, '--count', 2, '--jobs', 1, at('scene.json')).catch(e => {
                const l = e.text.slice(Math.max(0, e.text.indexOf('## Not passed'))).split('\n').filter(l => /^- /.test(l) && !/no two joiners were compared/.test(l));
                if (l.length || e.signal) throw Object.assign(new Error(l.join(' | ').slice(0, 700)), e);
            });
            note('rooms with joiners alike');
        }
        told = same ? 'OK, and the same' : 'OK';
    } catch (e) {
        const why = stage === 'Rust' && !e.signal && !/panick|overflow/.test(e.text) ? refusedData(await reasonsOf(out, e.text), { slice: scene.slice, empty: EMPTY || EVERY_TEXT }) : undefined, refused = why && !why.wrong.length;
        if (refused) for (const name of why.names) reasons.set(name, (reasons.get(name) ?? 0) + 1);
        if (why?.wrong.length) edits.push(`REFUSED FOR WHAT IS ON NO LIST: ${why.wrong.slice(0, 3).join(' | ')}`);
        bad = stage !== 'TS' && !refused;
        told = stage === 'TS' ? 'TS throws' : refused ? 'refused' : `FAILED (${stage})`;
        edits.push(e.message);
    }
    note(told);
    if (bad) failed++;
    if (bad || !told.startsWith('OK')) say(`${told}: seed ${seed}, ${path.basename(file)}: ${edits.join('; ')}`);
    if (!bad || PLANT) fs.rmSync(out, { recursive: true, force: true });
}
await Promise.all(Array.from({ length: JOBS }, async () => { while (next <= LAST) { const seed = next++; await one(seed).catch(e => { failed++; say(`FAILED (the scene as it is): seed ${seed}: ${e.message}`); }); } }));
if (EVERY_TEXT) for (const f of SCENES) say(`${path.basename(f)}: ${textFields((await baseOf(f)).data).length} text fields`);
const what = [...tally].map(([k, n]) => `${k} ${n}`).sort().join(', ');
if (reasons.size) say(`refused, by reason (rooms): ${[...reasons].map(([k, n]) => `${n} x ${k}`).sort().join('; ')}`);
if (PLANT) { say(`PLANT ${PLANT} shows in ${failed} of ${LAST - FIRST + 1} rooms`); process.exit(0); }
say(`FUZZ DATA ${failed ? 'FAILED' : 'OK'}: ${LAST - FIRST + 1} rooms, ${failed} failed: ${what}`);
process.exit(failed ? 1 : 0);
