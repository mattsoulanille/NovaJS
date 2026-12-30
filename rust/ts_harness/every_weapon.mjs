#!/usr/bin/env node
// Every wëap of a data set, fired in a room of its own, TS against Rust, and whether each did what it is for.
//   node ts_harness/every_weapon.mjs <nova_sim> <sim_wasm.wasm> <outDir> [--data synthetic|stock|installed] [--jobs <n>] [--only <wëap id>,...]
//       [--rollback] [--hulls <n>] [--keep] [--plant <n>]
// A room: four pilots with the wëap, its rounds and full tanks, each with a hull in reach: small and still, small and coming, large and still, large and
// drifting by; a fifth fires into the void. The distance is of the wëap's own reach; a turret that cannot fire ahead has its target where it can, and one for stellars alone a hull that
// takes such shots. Before a point defense: pilots that fire missiles at it which it may shoot at, and fighters of its enemies. The clock starts late, for a wëap's
// first shot waits for a whole reload since 0. A wëap that no oütf gives gets one here (said so); one that is only a submunition is also seen where it is released.
// Compared: the digest after every tick, TS, native and wasm. --rollback: four ways of going back besides. --hulls: other hulls of the set, by a seed.
// (Fighters are sent to attack.) Told of each: whether it fired, what came of it (shots, beams, fighters, blasts, submunitions) and what it struck; a wëap that did not do its work is listed, with why.
// On the installed data the result is LOCAL ONLY: <outDir> must be in rust/out or a scratch directory. Exit 1: a room that differs, or one that could not be made.
// With --plant (nova_sim of plants.mjs --out): how many rooms show the fault, and nothing is a failure.
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const args = process.argv.slice(2), opt = (name, or) => { const k = args.indexOf(name); return k < 0 ? or : args.splice(k, 2)[1]; }, flag = name => { const k = args.indexOf(name); return k >= 0 && !!args.splice(k, 1); };
const part = opt('--part'), given = [...args], DATA = opt('--data', 'synthetic'), JOBS = Number(opt('--jobs', '4')), ONLY = opt('--only')?.split(','), ROLLBACK = flag('--rollback'), KEEP = flag('--keep'), HULLS = Number(opt('--hulls', '0')), PLANT = opt('--plant');
const [NATIVE, WASM, OUT] = args.map(p => path.resolve(p)), HERE = import.meta.dirname, RUST = path.dirname(HERE);
if (!OUT) { console.error('usage: every_weapon.mjs <nova_sim> <sim_wasm.wasm> <outDir> [...]: see its head'); process.exit(2); }
if (DATA !== 'synthetic') {
    if (OUT.startsWith(path.dirname(RUST)) && !OUT.startsWith(path.join(RUST, 'out'))) { console.error('local data: into rust/out, or out of the repository'); process.exit(2); }
    process.env.NOVA_LOCAL_DATA = DATA;
} else delete process.env.NOVA_LOCAL_DATA;

const count = (l, f) => l.filter(f).length;
if (part === undefined) {
    fs.mkdirSync(OUT, { recursive: true });
    const texts = await Promise.all(Array.from({ length: JOBS }, (_, k) => new Promise(done => {
        const p = spawn(process.execPath, [fileURLToPath(import.meta.url), ...given, '--part', `${k}/${JOBS}`], { stdio: ['ignore', 'pipe', 'inherit'] });
        let text = '';
        p.stdout.on('data', d => { text += d; for (const l of String(d).split('\n')) if (/"bad"/.test(l)) console.log(l.slice(0, 600)); });
        p.on('close', (code, signal) => done({ ok: code === 0, code: signal ?? code, text }));
    })));
    const rows = texts.flatMap(t => t.text.split('\n').filter(l => l.startsWith('{')).map(l => JSON.parse(l))), wanted = Number(/^WANTED (\d+)/m.exec(texts[0].text)?.[1]);
    fs.writeFileSync(path.join(OUT, `every_${DATA}${ROLLBACK ? '_rollback' : ''}${HULLS || ''}.json`), JSON.stringify(rows, null, 1));
    const seen = new Set(rows.flatMap(r => Object.keys(r.made ?? {}).filter(k => !k.endsWith(' blast')))), struck = new Set(rows.flatMap(r => Object.keys(r.hits ?? {})));
    const say = (what, l) => console.log(`${what}: ${l.length}${l.length ? ` (${l.map(r => r.id + (r.why ? ` ${r.why}` : '')).join('; ')})` : ''}`);
    if (PLANT) { console.log(`PLANT ${PLANT} shows in ${count(rows, r => r.bad)} of ${rows.length} rooms`); process.exit(0); }
    console.log(`${DATA}: ${wanted} wëaps, ${rows.length} rooms, ${rows.reduce((n, r) => n + (r.ticks ?? 0), 0)} ticks; ${count(rows, r => r.fired)} fired by a pilot, ${rows.reduce((n, r) => n + (r.shots ?? 0), 0)} shots; ${seen.size} seen in flight, ${struck.size} struck something or their blast did`);
    say('no oütf gives it (one did here)', rows.filter(r => r.granted === false));
    say('NOT FIRED', rows.filter(r => !r.bad && !r.fired));
    say('DID NOT DO ITS WORK', rows.filter(r => !r.bad && r.fired && r.why));
    const bad = count(rows, r => r.bad), lost = texts.filter(t => !t.ok);
    if (lost.length) console.log(`${lost.length} jobs ended early: ${lost.map(t => t.code).join(', ')}`);
    console.log(`EVERY WEAPON ${bad || lost.length || rows.length !== wanted ? 'FAILED' : 'OK'}: ${rows.length - bad} of ${wanted} alike`);
    process.exit(bad || lost.length || rows.length !== wanted ? 1 : 0);
}

const { applyInputs, buildSceneWorld, makeBundle, plainText, sceneGameData, writeBundle } = await import('./scene_world.mjs');
const { recordInputs } = await import('./record_inputs.mjs');
const { applyPlayerRecords, recordsByTick, stageRecords } = await import('./player_scene.mjs');
const { digestLine } = await import('./digest.mjs');
const { draws } = await import('./late_room.mjs');
const { Angle } = await import('nova_ecs/datatypes/angle');
const { TimeResource } = await import('nova_ecs/plugins/time_plugin');

const say = l => fs.writeSync(1, `${l}\n`);
console.log = console.warn = console.info = console.error = () => { };
const game = await sceneGameData({}), ids = await game.ids, all = {};
for (const [type, name] of [['W', 'Weapon'], ['O', 'Outfit'], ['S', 'Ship'], ['Y', 'System'], ['G', 'Govt']]) {
    all[type] = new Map();
    for (const id of ids[name] ?? []) try { all[type].set(id, await game.data[name].get(id)); } catch { /* (a broken record: not to be had in play either) */ }
}
const { W, O, S, Y } = all, list = m => [...m.values()], per = (a, b) => a < b ? -1 : a > b ? 1 : 0;

// ---- what is aboard
const isPd = w => /^pointDefense/.test(w.guidance), plain = o => !o.bomb && !o.nonlethalBomb && !o.cloak?.isCloak && !Object.keys(o.weapons ?? {}).length && !o.ammoFor;
const spare = list(O).filter(plain).reverse(), granted = new Map(), rounds = new Map();
for (const w of W.values()) {
    const by = list(O).filter(o => o.weapons?.[w.id] > 0 && !o.bomb && !o.nonlethalBomb && !o.cloak?.isCloak).sort((a, b) => Object.keys(a.weapons).length - Object.keys(b.weapons).length || per(a.id, b.id))[0];
    let id = by?.id;
    if (!id && spare.length) { id = spare.pop().id; O.get(id).weapons = { [w.id]: 1 }; }
    granted.set(w.id, { id, own: !!by });
    if (w.ammoType?.[0] !== 'weapon' || rounds.has(w.ammoType[1])) continue;
    let ammo = list(O).find(o => o.ammoFor === w.ammoType[1])?.id;
    if (!ammo && spare.length) { ammo = spare.pop().id; O.get(ammo).ammoFor = w.ammoType[1]; }
    rounds.set(w.ammoType[1], ammo);
}
const aboard = (w, n = 1) => [[granted.get(w.id).id, n], ...w.ammoType?.[0] === 'weapon' ? [[rounds.get(w.ammoType[1]), 40]] : []].filter(([id]) => id);

// ---- the hulls
const radius = new Map();
for (const s of S.values()) {
    try {
        const sheet = await game.data.SpriteSheet.get(s.animation.images.baseImage.id);
        radius.set(s.id, Math.max(0, ...sheet.hulls.flat(2).map(([x, y]) => Math.hypot(x, y))));
    } catch { /* (no picture) */ }
}
const rand = draws(HULLS * 40503 + 7), sized = list(S).filter(s => radius.get(s.id) > 3).sort((a, b) => radius.get(a.id) - radius.get(b.id) || per(a.id, b.id));
const near = (l, at) => l[Math.min(l.length - 1, HULLS ? Math.floor(rand() * Math.max(1, l.length / 5)) + (at ? Math.floor(l.length * 0.8) : 0) : at ? l.length - 1 : 0)];
const taking = kind => { const l = sized.filter(s => s.vulnerableTo.includes(kind) && !s.untargetable); return l.length ? [near(l, 0), near(l, 1)] : undefined; };
const targets = taking('normal'), stellar = taking('planetType'), blind = s => Object.values(s.turretBlindSpots ?? {}).some(Boolean);
const firer = sized.filter(s => s.vulnerableTo.includes('normal') && !blind(s) && s.physics.turnRate > 0 && radius.get(s.id) < 120).sort((a, b) => b.physics.energy - a.physics.energy || per(a.id, b.id))[0];
const small = sized.find(s => s.vulnerableTo.includes('normal') && !blind(s) && s.physics.turnRate > 0);
const system = list(Y).filter(y => y.interference === 0).sort((a, b) => a.planets.length - b.planets.length || a.asteroids - b.asteroids || per(a.id, b.id))[0];
// A missile that a point defense may shoot at, from an oütf there is, that reaches.
const reachOf = w => w.type === 'BeamWeaponData' ? w.beamAnimation.length : w.type === 'BayWeaponData' ? 400 : Math.max(Math.abs(w.shotSpeed), w.physics?.speed ?? 0) * w.shotDuration / 1000;
const missile = list(W).filter(w => w.guidance === 'guided' && w.vulnerableTo?.includes('pointDefense') && w.vulnerableTo.length === 1 && granted.get(w.id).own && !w.submunitions.length && !w.planetType && reachOf(w) > 900 && w.shotSpeed > 0 && w.shotSpeed < 600)
    .sort((a, b) => a.reload - b.reload || per(a.id, b.id))[0];
const fighter = sized.find(s => s.vulnerableTo.includes('pointDefense') && !s.untargetable);

function scene(w) {
    const range = reachOf(w), ahead = new Angle(0).getUnitVector(), side = { x: -ahead.y, y: ahead.x }, blinds = w.turretBlindSpots ?? {}, turret = /[tT]urret/.test(w.guidance);
    const way = w.guidance === 'rearQuadrant' || turret && blinds.front && !blinds.rear ? { x: -ahead.x, y: -ahead.y } : turret && blinds.front ? side : ahead;
    const spots = [[-6000, -6000], [6000, -6000], [-6000, 6000], [6000, 6000]], hulls = w.planetType && stellar ? stellar : targets, ammo = aboard(w);
    const flight = w.type === 'BayWeaponData' ? 6000 : Math.min(8000, w.type === 'BeamWeaponData' ? w.shotDuration : Math.max(w.shotDuration, (w.submunitions ?? []).reduce((n, s) => Math.max(n, w.shotDuration + (W.get(s.id)?.shotDuration ?? 0)), 0)));
    const ticks = Math.min(900, Math.round(240 + flight * 60 / 1000)), pilot = (uuid, shipId, x, y, more) => ({ uuid, peerId: `p-${uuid}`, shipId, x, y, rotation: 0, vx: 0, vy: 0, fuel: 1e5, pilot: {}, outfits: [], ...more });
    const secondary = w.fireGroup === 'secondary', keys = [...secondary ? [['nextSecondary', 5, 6]] : [], [secondary ? 'fireSecondary' : 'firePrimary', 8, ticks - 1], ...w.type === 'BayWeaponData' ? [['attack', 100, 101], ['attack', 250, 251]] : []];
    const players = [], npcs = [], aims = [];
    const close = isPd(w) && range < 150;
    spots.forEach(([x, y], k) => {
        const id = `gun${k}`;
        if (isPd(w)) {
            // (One that reaches less far than its ship's hull never sees a missile come: a small ship then, and the fighter right beside it.)
            players.push(pilot(id, close ? small.id : k % 2 ? hulls[1].id : firer.id, x, y, { outfits: ammo }));
            for (let j = 0; j < 3 && missile; j++) {
                const a = 0.4 + j * 2.1 + k, d = 550 + 60 * j;
                players.push(pilot(`foe${k}${j}`, firer.id, x + d * Math.cos(a), y + d * Math.sin(a), { rotation: new Angle(Math.atan2(-Math.cos(a), Math.sin(a))).angle, outfits: aboard(missile, 2),
                    keys: [['nextSecondary', 5, 6], ['fireSecondary', 8, ticks - 1], ['firePrimary', 8, ticks - 1]], inputs: [[2, { kind: 'setTarget', target: id }]] }));
            }
            if (fighter) npcs.push({ uuid: `hawk${k}`, shipId: fighter.id, aiType: 3, govt: null, x: x + (close ? way.x * range * 0.2 : -120), y: y + (close ? way.y * range * 0.2 : 90), rotation: 1, vx: 0, vy: 0, target: id, npcState: { mode: 'attack', aggressor: id }, outfits: [] });
            return;
        }
        const hull = hulls[k >> 1], r = radius.get(hull.id), d = range > 0 ? Math.min(range * 0.45 + r * 0.5, 700 + r * 0.5) : Math.min(8, r * 0.3), at = [x + way.x * d, y + way.y * d], moving = k % 2;
        players.push(pilot(id, firer.id, x, y, { outfits: ammo, keys, inputs: [[2, { kind: 'setTarget', target: `aim${k}` }]] }));
        const v = !moving ? [0, 0] : k === 1 ? [-way.x * 30, -way.y * 30] : [side.x * 25 + 1, side.y * 25];
        aims.push(pilot(`aim${k}`, hull.id, at[0], at[1], { vx: v[0], vy: v[1], rotation: 1.3 * k, keys: moving ? [['turnLeft', 30, 200]] : [] }));
    });
    // (And one into the void: what becomes of a shot that meets nobody.)
    if (!isPd(w)) players.push(pilot('gun4', firer.id, 0, 0, { outfits: ammo, keys }));
    return { name: 'every_weapon', system: system.id, slice: 'missions', ticks, inputSeed: 5 + HULLS, ships: [], npcs, players: [...players, ...aims] };
}

/** What happens in TS's world: who made which shot, and what it struck. */
function watch(world, w) {
    const of = new Map(), made = {}, hits = {}, struck = new Set(), run = world['runEvent'].bind(world), add = (o, k) => { o[k] = (o[k] ?? 0) + 1; };
    let ended = w.id;
    const get = (e, name) => { for (const [c, v] of e.components) if (c.name === name) return v; };
    const look = () => {
        for (const [uuid, e] of world.entities) {
            if (of.has(uuid)) continue;
            const shot = get(e, 'Projectile')?.id ?? get(e, 'BeamData')?.id, bay = get(e, 'BayFighterComponent')?.bayWeaponId, blast = get(e, 'BlastComponent') !== undefined && get(e, 'BlastRadiusComponent') !== undefined;
            const id = shot ?? bay ?? (blast ? `${ended} blast` : undefined);
            of.set(uuid, id);
            if (id) add(made, id);
        }
    };
    world['runEvent'] = event => {
        const name = event.event.name;
        if (name === 'ProjectileExplodeEvent') { look(); ended = event.data.projectileData.id; run(event); look(); return; }
        if (name === 'DamagedEvent') {
            look();
            const id = of.get(event.data.damager)?.replace(' blast', '');
            if (id) { add(hits, id); for (const o of event.entities ?? []) struck.add(typeof o === 'string' ? o.replace(/ .*/, '') : o.uuid); }
        }
        run(event);
    };
    return { look, made, hits, struck };
}

const chain = (id, seen = new Set()) => { for (const s of W.get(id)?.submunitions ?? []) if (!seen.has(s.id)) { seen.add(s.id); chain(s.id, seen); } return seen; };
const harmless = w => w.damage && !w.damage.shield && !w.damage.armor && !w.damage.ionization && !w.damage.knockback;
async function one(w, dir) {
    const at = f => path.join(dir, f), row = { id: w.id, guidance: w.guidance, granted: granted.get(w.id).own };
    if (!granted.get(w.id).id) return { ...row, bad: 'no spare oütf to give it with' };
    const spec = scene(w), inputs = JSON.parse(plainText(await recordInputs(spec))), { world } = await buildSceneWorld(spec, 'reduced', [], game);
    const time = world.resources.get(TimeResource), late = Math.ceil(Math.max(0, w.reload, w.burstReload ?? 0) / (1000 / 60)) + 600;
    time.time += late * (1000 / 60); time.frame += late;
    await stageRecords(world, inputs);
    writeBundle(at('bundle.json'), await makeBundle(spec, world, game, inputs));
    fs.writeFileSync(at('inputs.json'), plainText(inputs));
    if (KEEP) fs.writeFileSync(at('scene.json'), JSON.stringify(spec));
    const seen = watch(world, w), records = recordsByTick(inputs), lines = [digestLine(world, 0)];
    const guns = () => spec.players.filter(p => p.uuid.startsWith('gun')).map(p => world.entities.get(p.uuid)).map(e => e && [...e.components].find(([c]) => c.name === 'WeaponsStateComponent')?.[1].get(w.id)?.lastFired);
    const first = guns(), shots = new Set();
    seen.look();
    for (let t = 0; t < spec.ticks; t++) {
        applyInputs(world, spec, inputs.frames[t]);
        applyPlayerRecords(world, records, t);
        world.step();
        seen.look();
        guns().forEach((f, k) => { if (f !== undefined && f !== first[k]) shots.add(`${k} ${f}`); });
        lines.push(digestLine(world, t + 1));
    }
    fs.writeFileSync(at('ts.jsonl'), lines.map(l => JSON.stringify(l) + '\n').join(''));
    Object.assign(row, { ticks: spec.ticks, shots: shots.size, fired: shots.size > 0 || w.id in seen.made, made: seen.made, hits: seen.hits, struck: [...seen.struck].sort() });
    // What it is for.
    const subs = [...chain(w.id)], did = [];
    if (w.type === 'BayWeaponData') { if (!seen.made[w.id]) did.push('no fighter came out'); else if (!Object.keys(seen.made).some(id => id !== w.id)) did.push('its fighters fired nothing'); }
    else {
        const hit = [w.id, ...subs].some(id => seen.hits[id]);
        const b = w.turretBlindSpots ?? {};
        if (!seen.made[w.id]) did.push(b.front && b.sides && b.rear ? 'blind on every side, as its data says' : 'made no shot');
        if (subs.length && !(w.submunitions ?? []).some(s => seen.made[s.id])) did.push('released nothing');
        if (!hit) did.push(harmless(w) && subs.every(id => harmless(W.get(id))) ? 'struck nothing, and can hurt nothing' : 'struck nothing');
    }
    if (did.length) row.why = did.join(', ');
    // Rust.
    const env = { ...process.env, PLANT: PLANT ?? '0' }, sh = (cmd, ...a) => { const r = spawnSync(cmd, a, { env, encoding: 'utf8', maxBuffer: 1 << 28 }); return r.status === 0 ? undefined : r.signal ?? (r.stderr + r.stdout).trim().split('\n').filter(l => !/^ +at /.test(l)).slice(-5).join(' ').slice(0, 500); };
    const [bundle, into, node] = [at('bundle.json'), at('inputs.json'), process.execPath], h = f => path.join(HERE, f), differ = (a, b) => sh(node, h('compare_digests.mjs'), at(a), at(b), '--allow', NATIVE);
    const steps = [['native', () => sh(NATIVE, 'run', bundle, into, '/dev/null', '--digest', at('rust.jsonl'), '--digest-every', '1')], ['native against TS', () => differ('ts.jsonl', 'rust.jsonl')],
        ...PLANT ? [] : [['the ships of it', () => sh(NATIVE, 'derive', bundle)], ['wasm', () => sh(node, h('run_wasm.mjs'), WASM, bundle, into, '/dev/null', '--digest', at('wasm.jsonl'), '--digest-every', '1')], ['wasm against native', () => differ('rust.jsonl', 'wasm.jsonl')]],
        ...ROLLBACK ? [['rollback', () => sh(NATIVE, 'rollback', bundle, into)], ...['--rollback', '--rollback-many', '--rollback-ring'].map(m => [`wasm ${m}`, () => sh(node, h('run_wasm.mjs'), WASM, bundle, into, '-', m)])] : []];
    for (const [what, step] of steps) { const wrong = step(); if (wrong) return { ...row, bad: `${what}: ${wrong}` }; }
    return row;
}

const [mine, of] = part.split('/').map(Number), wanted = list(W).filter(w => !ONLY || ONLY.includes(w.id));
say(`WANTED ${wanted.length}`);
for (const [k, w] of wanted.entries()) {
    if (k % of !== mine) continue;
    const dir = path.join(OUT, `w${k}`);
    fs.mkdirSync(dir, { recursive: true });
    const row = await one(w, dir).catch(e => ({ id: w.id, bad: `TS: ${String(e.stack ?? e).replace(/file:\S*ts_harness/g, '').slice(0, 300)}` }));
    say(JSON.stringify(row));
    if (!KEEP && !row.bad) fs.rmSync(dir, { recursive: true, force: true });
}
process.exit(0);
