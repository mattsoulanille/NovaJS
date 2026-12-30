#!/usr/bin/env node
// Every real system as a room, into the engine: which of them it refuses at load, and why (DESIGN_DERIVE.md, step 8).
//   node ts_harness/real_rooms.mjs <nova_sim> [--no-plugins] [--jobs N] [--only <sÿst id>]
// A system comes with its own düdes, flëts, përs, defence and reinforcement fleets (buildNpcSpawnTables) and one pilot. For
// each source the hulls that can come from it are listed with their fighters, nested ones too, and which of them mount
// what is not ported. A room that is refused is tried again with wëaps that no longer have what KNOWN names: it must load then, so
// that nothing else hides behind the first reason.
// LOCAL ONLY: ids and figures go to the git-ignored rust/out/real_rooms/. Printed is how many, and the kinds of reason.
// Exit 1 if a room is refused for a reason that is not KNOWN, or TS cannot build it.
import './own_checkout.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url)), RUST = path.dirname(HERE), NOVA = path.join(RUST, '../packages/nova');
const [nova, ...args] = process.argv.slice(2);
const opt = (name, or) => args.includes(name) ? args[args.indexOf(name) + 1] : or;
const SET = args.includes('--no-plugins') ? 'stock' : 'installed', JOBS = Number(opt('--jobs', 6)), PART = opt('--part'), ONLY = opt('--only');
const OUT = path.join(RUST, 'out/real_rooms', SET);
/** What the engine has not ported and a room of the local data has: the flag of a wëap, and what it says of it. Nothing now. */
const KNOWN = {};

if (PART === undefined) {
    fs.rmSync(OUT, { recursive: true, force: true });
    fs.mkdirSync(OUT, { recursive: true });
    const texts = await Promise.all(Array.from({ length: JOBS }, (_, k) => new Promise(done => {
        const p = spawn(process.execPath, [fileURLToPath(import.meta.url), nova, ...args, '--part', `${k}/${JOBS}`], { stdio: ['ignore', 'pipe', 'inherit'] });
        let text = '';
        p.stdout.on('data', d => { text += d; });
        p.on('close', code => done([code, text]));
    })));
    const rows = texts.flatMap(([, t]) => t.split('\n').filter(l => l.startsWith('{')).map(l => JSON.parse(l))).sort((a, b) => a.system < b.system ? -1 : 1);
    const broke = texts.filter(([code]) => code !== 0).length, wanted = Number(/^WANTED (\d+)/m.exec(texts[0][1])?.[1]);
    fs.writeFileSync(path.join(OUT, 'rooms.json'), JSON.stringify(rows, null, 1));
    const by = f => Object.entries(rows.reduce((n, r) => { for (const k of f(r)) n[k] = (n[k] ?? 0) + 1; return n; }, {}));
    const refused = rows.filter(r => r.refused), other = rows.filter(r => r.unbuilt || r.other), lines = [
        `${SET}: ${rows.length} of ${wanted} systems, ${refused.length} refused, ${other.length} for another reason or not built, ${broke} jobs ended early`,
        ...by(r => r.kinds ?? []).map(([k, n]) => `  refused for ${k}: ${n} rooms`),
        ...by(r => [...new Set((r.bad ?? []).map(b => b.source))]).map(([k, n]) => `  by a hull of ${k}: ${n} rooms`)];
    fs.writeFileSync(path.join(OUT, 'summary.txt'), lines.join('\n') + '\n');
    console.log(lines.join('\n'));
    process.exit(broke || other.length || rows.length !== wanted ? 1 : 0);
}

const say = l => process.stdout.write(l + '\n');
console.log = console.warn = console.error = console.info = () => { };
const [{ GameDataAggregator }, { FilesystemData }, { NovaParse }, { buildSceneWorld, bundleText, makeBundle }, { stageRecords }] = await Promise.all([
    import('nova/dist/src/server/parsing/game_data_aggregator.js'), import('nova/dist/src/server/parsing/filesystem_data.js'), import('novaparse'),
    import('./scene_world.mjs'), import('./player_scene.mjs')]);
const { NpcSpawnerComponent } = await import('nova/dist/src/nova_plugin/spawn/npc_spawn_plugin.js');
const { DefenseFleetsResource } = await import('nova/dist/src/nova_plugin/spawn/defense_fleet_system.js');
const { ReinforcementFleetResource } = await import('nova/dist/src/nova_plugin/spawn/reinforcements.js');
const parse = new NovaParse(path.join(NOVA, 'Nova_Data'), false, { novaFiles: 'Nova Files', novaPlugins: SET === 'stock' ? null : 'Plug-ins' });
parse.resourceNotFoundFunction = () => { };
const gd = new GameDataAggregator([new FilesystemData(path.join(NOVA, 'objects')), parse], () => { });
gd.getSettings = async f => JSON.parse(fs.readFileSync(path.join(NOVA, 'settings', f), 'utf8'));
const ids = await gd.ids, all = [...ids.System].sort().filter(s => !ONLY || s === ONLY), [part, parts] = PART.split('/').map(Number);
if (part === 0) say(`WANTED ${all.length}`);
const pilotShip = [...ids.Ship].sort()[0];

const NONE = { scene: 'real', ships: [], frames: [[], []], records: [] };
const memo = new Map();
/** [shïp, wëap, flag] of all that shïp `id` brings: its own, its submunitions', its fighters'. */
async function unported(id) {
    if (memo.has(id)) return memo.get(id);
    const out = [], ships = [id], wëaps = [], seen = new Set();
    memo.set(id, out);
    while (ships.length) {
        const s = ships.pop();
        if (seen.has(s)) continue;
        seen.add(s);
        const ship = await gd.data.Ship.get(s).catch(() => undefined);
        if (!ship) { out.push([s, null, 'no such shïp']); continue; }
        for (const [o, n] of Object.entries(ship.outfits ?? {})) {
            if (n > 0) wëaps.push(...Object.keys((await gd.data.Outfit.get(o).catch(() => ({}))).weapons ?? {}).map(w => [s, w]));
        }
        while (wëaps.length) {
            const [by, w] = wëaps.pop();
            if (seen.has(`${by} ${w}`)) continue;
            seen.add(`${by} ${w}`);
            const weapon = await gd.data.Weapon.get(w).catch(() => undefined);
            if (!weapon) { out.push([by, w, 'no such wëap']); continue; }
            for (const flag of Object.keys(KNOWN)) if (weapon[flag]) out.push([by, w, flag]);
            wëaps.push(...(weapon.submunitions ?? []).map(x => [by, x.id]));
            if (weapon.type === 'BayWeaponData') ships.push(weapon.shipID);
        }
    }
    return out;
}
const load = file => new Promise(done => {
    const p = spawn(nova, ['run', path.join(file, 'bundle.json'), path.join(file, 'inputs.json'), path.join(file, 'trace')], { stdio: ['ignore', 'ignore', 'pipe'] });
    let said = '';
    p.stderr.on('data', d => { said += d; });
    p.on('close', code => done(code === 0 ? undefined : said.trim() || `ended with ${code}`));
});
const dir = path.join(OUT, `part${part}`), reason = l => l.replace(/^.*?unsupported/s, 'unsupported');
fs.mkdirSync(dir, { recursive: true });
fs.writeFileSync(path.join(dir, 'inputs.json'), JSON.stringify(NONE));
for (const system of all.filter((_, k) => k % parts === part)) {
    const row = { system };
    try {
        const scene = { name: 'real', system, slice: 'missions', ticks: 2, inputSeed: 1, ships: [], npcs: [], spawner: { targetCount: 0, entries: [], tables: system },
            players: [{ uuid: 'pilot', peerId: 'p', shipId: pilotShip, x: 0, y: 0, rotation: 0, vx: 0, vy: 0 }] };
        const { world } = await buildSceneWorld(scene, 'reduced', [], gd);
        await stageRecords(world, NONE);
        const spawner = world.entities.get('npc spawner').components.get(NpcSpawnerComponent), sources = [];
        const fleet = (f, what) => { sources.push([what, f.leadShip], ...f.escorts.map(e => [`${what}'s escorts`, e.id])); };
        for (const { dude, fleet: f } of spawner.entries) { for (const { id } of dude?.ships ?? []) sources.push(['düdes', id]); if (f) fleet(f, 'flëts'); }
        for (const p of spawner.persEntries ?? []) sources.push([p.chance > 0 || p.evenShare ? 'përs' : 'përs who never come', p.ship]);
        for (const { dude } of world.resources.get(DefenseFleetsResource)?.values() ?? []) for (const { id } of dude.ships) sources.push(['defence fleets', id]);
        const r = world.resources.get(ReinforcementFleetResource);
        if (r) fleet(r.fleet, 'reinforcements');
        row.hulls = new Set(sources.map(s => s[1])).size;
        row.bad = [];
        for (const [source, id] of sources) for (const [ship, wëap, what] of await unported(id)) row.bad.push({ source, id, ship, wëap, what });
        const bundle = await makeBundle(scene, world, gd, NONE, [], { ships: false }), write = () => fs.writeFileSync(path.join(dir, 'bundle.json'), bundleText(bundle));
        write();
        const said = await load(dir);
        if (said) {
            row.refused = reason(said).slice(0, 400);
            row.kinds = Object.keys(KNOWN).filter(k => row.bad.some(b => b.what === k && !b.source.includes('never')));
            for (const w of Object.values(bundle.gameData.Weapon)) for (const k of Object.keys(KNOWN)) if (w[k]) w[k] = false;
            write();
            const then = await load(dir);
            if (then) row.other = reason(then).slice(0, 400);
            else if (!Object.values(KNOWN).some(k => k.test(said))) row.other = row.refused;
        }
    } catch (e) { row.unbuilt = String(e.stack ?? e).slice(0, 400); }
    say(JSON.stringify(row));
}
fs.rmSync(dir, { recursive: true });
process.exit(0);
