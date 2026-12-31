#!/usr/bin/env node
// Is everything that TS can have in a room also in one that the engine LOADS? A scene that makes a thing in play does not load it: boxes adrift
// were refused at every load for a day, and every scene, soak and recorded room passed (DESIGN_BASELINE.md 7.2).
//   node ts_harness/load_coverage.mjs <nova_sim> <sim_wasm.wasm> <scratch dir> [--jobs 2] [--rooms <dir>] [--sites] [--write] [--table]
//     exit 1: something is made that no load shows, or a reason below holds no more
//
// 1. The places in TS's sources where an entity is made (SITES): one more, or one fewer, and somebody has to say here what it makes.
// 2. TS plays every scene. What is ever in it at the end of a tick, by kind of entity and component (room_parts.mjs), a late joiner may get.
// 3. The engine loads the baselines of load_cover.json as late joiners do, and plays on from each against TS (scene_baselines.mjs). What is in those
//    that it played, once what it refuses is taken out, is shown.
// 4. So each part of 2 must be in 3, each kind also in the genesis of a scene (parity.sh loads those), and each component, each field
//    of one and each value of FIELDS that TS's codecs know in 3 too: also what no scene ever has. Or its reason is below, and is still true.
//
// --rooms   recorded rooms (survey.mjs), a directory or several, with commas: what is in their baselines must be in 3 as well
// --sites   1 alone, which takes no time
// --write   chooses the baselines anew, as few as will do, after 2; then goes on
// --of a,b  these scenes alone: whether what they have at their ticks in load_cover.json is loaded. Never a pass
// --table   prints for each kind the scenes that show it
//
// It does not see: a component that TS can put on a kind of entity, but no scene and no recorded room has there (component_sweep.mjs puts each on a pilot and an NPC, and there alone);
// two parts that are at odds only together; a value, but for FIELDS; what is there within a tick and gone at its end; and that an entity is made by other words than MAKES.
import fs from 'node:fs';
import path from 'node:path';
import v8 from 'node:v8';
import { pool, run } from './rerun.mjs';
import { KINDS, partsOfSnapshot } from './room_parts.mjs';

const RUST = path.resolve(import.meta.dirname, '..'), PACKAGES = path.join(RUST, '../packages'), COVER = path.join(import.meta.dirname, 'load_cover.json');
const args = process.argv.slice(2), option = (name, or) => { const i = args.indexOf(name); return i < 0 ? or : args.splice(i, 2)[1]; };
const flag = name => { const i = args.indexOf(name); return i >= 0 && !!args.splice(i, 1); };
const JOBS = Number(option('--jobs', 2)), OF = option('--of')?.split(','), ROOMS = option('--rooms'), ONLY_SITES = flag('--sites'), WRITE = flag('--write'), TABLE = flag('--table');
const [NATIVE, WASM, DIR] = args, tool = f => path.join(import.meta.dirname, f), problems = [];

/** How an entity is made, or put into a world. */
const MAKES = /\bnew Entity\(|\bentities\.set\(|\bmakeNpcShip\(|\bmakeShip\(|\binsertNpc\(/g;
/** Every file that does: [how often, what]. No kind of KINDS: it is none of a room's own. */
const SITES = {
    'nova_ecs/src/world.ts': [2, 'singleton'],
    'nova_ecs/src/plugins/serializer_plugin.ts': [1, 'decodes one that was made elsewhere'],
    'nova_ecs/src/plugins/snapshot_plugin.ts': [4, 'restores one that was made elsewhere'],
    'nova_ecs/src/plugins/world_hash.ts': [1, 'a Map of hashes'],
    'nova_ecs/src/query_cache.ts': [3, 'a Map of the cache'],
    'nova/src/nova_plugin/make_system.ts': [1, 'stellar'],
    'nova/src/nova_plugin/travel/make_planet.ts': [1, 'stellar', 'armed stellar', 'stellar with a defence fleet', 'hypergate', 'wormhole'],
    'nova/src/nova_plugin/combat/asteroid_plugin.ts': [7, 'asteroid', 'box adrift', 'asteroid field'],
    'nova/src/nova_plugin/combat/beam_plugin.ts': [2, 'beam'],
    'nova/src/nova_plugin/combat/projectile_plugin.ts': [4, 'shot', 'submunition', 'blast'],
    'nova/src/nova_plugin/combat/ship_explosion_plugin.ts': [2, 'blast of a ship'],
    'nova/src/nova_plugin/core/room_rules.ts': [2, 'room rules'],
    'nova/src/nova_plugin/core/room_speed.ts': [2, 'room speed'],
    'nova/src/nova_plugin/spawn/reinforcements.ts': [2, 'reinforcements'],
    'nova/src/nova_plugin/spawn/npc_spawn_plugin.ts': [13, 'NPC spawner', 'NPC', 'person', "a fleet's lead", 'ship in formation on an NPC', 'reinforcement', 'miner', 'hulk'],
    'nova/src/nova_plugin/spawn/defense_fleet_system.ts': [2, "a stellar's defender"],
    'nova/src/nova_plugin/missions/mission_ship_spawn.ts': [1, "a mission's ship"],
    'nova/src/nova_plugin/missions/mission_accept.ts': [2, "a mission's ship"],
    'nova/src/nova_plugin/missions/mission_ship_change.ts': [2, 'pilot'],
    'nova/src/nova_plugin/encounters/boarding_plugin.ts': [3, 'pilot', 'captured escort'],
    'nova/src/nova_plugin/escorts/bay_plugin.ts': [4, "an NPC's fighter", "a player's fighter"],
    // (In play a ship of any kind comes to be these.)
    'nova/src/nova_plugin/ship/make_ship.ts': [1, 'pilot', 'disabled ship', 'exploding ship'],
    'nova/src/nova_plugin/npc/npc_plugin.ts': [1, "a debug button's enemy"],
    // What a client builds, and sends as a record: the first of each in `simulation_input.ts`.
    'nova/src/communication/simulation_input.ts': [1, 'pilot', 'hired escort', 'captured escort', "a player's fighter", "a mission's ship"],
    'nova/src/client/fleet_insertion.ts': [1, 'hired escort'],
    'nova/src/client/player_start.ts': [1, 'pilot'],
    'nova/src/client/game_session.ts': [2, "the client's own, to decode in"],
    'nova/src/client/lost_transfer.ts': [1, "the client's own, to decode in"],
    'nova/src/spaceport/fleet_cargo.ts': [1, 'pilot'],
    'nova/src/spaceport/ship_build_world.ts': [1, 'pilot'],
    'nova/src/spaceport/ship_mission_accept.ts': [1, 'pilot'],
    'nova/src/spaceport/ship_storage.ts': [2, 'pilot'],
    'nova/src/spaceport/shipyard_rules.ts': [1, 'pilot'],
    // Not in a room that anybody plays.
    'nova/src/communication/captured_fleet.ts': [2, "what sorts a peer's fleet, from the wire form: thrown away once sorted"],
    'nova/src/communication/guarded_core.ts': [1, "a Map of a peer's own ships in their wire form, for a core that breaks down"],
    'nova/src/communication/apply_simulation_frame.ts': [2, "the display's"],
    'nova/src/rust_engine/told_state.ts': [1, 'a Map of what the display was told'],
    'nova/src/display/asteroid_display_plugin.ts': [1, "the display's"],
    'nova/src/display/bomb_display_plugin.ts': [1, "the display's"],
    'nova/src/display/cargo_box_plugin.ts': [2, "the display's"],
    'nova/src/display/explosion_plugin.ts': [4, "the display's"],
    'nova/src/communication/determinism_harness.ts': [3, "a harness's"],
    'nova/src/communication/simulation_test_fixture.ts': [2, "a harness's"],
    'nova/src/communication/snapshot_benchmark.ts': [3, "a harness's"],
};

/** Kinds that no genesis has, and why. (Those of a real room are its stellars, rocks, NPCs, spawner, rules and fleet; the scenes put in pilots, escorts and what
 * else an earlier tick can have left. Not what the step itself makes at the end of which the genesis is taken.) */
const NO_GENESIS = {
    'shot': 'nobody has fired yet', 'submunition': 'nor has a shot burst', 'beam': 'nobody has fired yet', 'blast': 'no shot has gone off yet', 'blast of a ship': 'no ship has blown up yet',
    'exploding ship': 'no ship has been destroyed yet', "an NPC's fighter": 'no bay has launched one yet',
    'room speed': 'the relay says it in a record, once there is a vote',
};
/** What TS's codecs know and no scene has: why. */
const GONE = 'gone within the tick in which it comes', CROSSES = 'does not cross: made again from what does';
const NEVER = {
    'GateArrival': `${GONE} (GateArrivalSystem)`, '.GateArrival.destinationSpob': GONE, '.GateArrival.emergenceAngle': GONE, '.GateArrival.randomDraw': GONE,
    'JumpSequence.stage=arriving': `${GONE} (JumpSequenceSystem)`, 'Boarding.capture=failed': `${GONE}: the session ends`, 'Boarding.capture=assigned': `${GONE}: the session ends`,
    'Projectile': `${CROSSES} (ProjectileData)`, '.Projectile.id': CROSSES, '.Projectile.source': CROSSES, 'DecoyTargetComponent': `${CROSSES} (Asteroid)`, '.DecoyTargetComponent.weight': CROSSES,
    'ShipControl': "a peer's own, not of the room", 'AppliedOutfitsComponent': 'nothing makes one', '.FormationComponent.dockAt': 'nothing writes it',
    '.FiringGroup.hurtsFirer': 'only by the rule flockAlwaysSpared, which is not the one in force (combat/blast_plugin.ts)',
};

// ---------------------------------------------------------------- 1
function sites() {
    const found = {}, walk = dir => {
        for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
            const p = path.join(dir, e.name);
            if (e.isDirectory()) { if (!['node_modules', 'dist', 'demo'].includes(e.name)) walk(p); continue; }
            if (!/\.tsx?$/.test(p) || /_test\.tsx?$|\.d\.ts$/.test(p)) continue;
            const text = fs.readFileSync(p, 'utf8').replace(/\/\*[^]*?\*\/|(?<=^|\s)\/\/[^\n]*/g, '');
            const n = [...text.matchAll(MAKES)].filter(m => !/\bfunction $/.test(text.slice(0, m.index))).length;
            if (n) found[path.relative(PACKAGES, p)] = n;
        }
    };
    for (const p of fs.readdirSync(PACKAGES)) if (fs.existsSync(path.join(PACKAGES, p, 'src'))) walk(path.join(PACKAGES, p, 'src'));
    for (const f of new Set([...Object.keys(found), ...Object.keys(SITES)])) {
        const [n, what] = SITES[f] ?? [0, 'nothing that SITES knows'];
        if (n !== (found[f] ?? 0)) problems.push(`${f} makes entities in ${found[f] ?? 0} places, not in ${n} (${what}): say in SITES what it makes`);
    }
    // (A kind has a maker.)
    const made = new Set(Object.values(SITES).flatMap(s => s.slice(1)));
    for (const k of KINDS) if (!made.has(k)) problems.push(`SITES says nowhere who makes "${k}"`);
}
sites();
const end = () => {
    if (problems.length) console.log(`NOT SHOWN AT THE LOAD:\n${problems.map(p => `- ${p}`).join('\n')}`);
    process.exit(problems.length ? 1 : 0);
};
if (ONLY_SITES) { if (!problems.length) console.log(`SITES OK (${Object.values(SITES).reduce((n, s) => n + s[0], 0)} places in ${Object.keys(SITES).length} files)`); end(); }
if (!DIR || args.length > 3) { console.error('usage: see the head of load_coverage.mjs'); process.exit(2); }

// ---------------------------------------------------------------- 2
const readCover = () => JSON.parse(fs.readFileSync(COVER, 'utf8'));
const PARTS = path.join(DIR, 'parts');
fs.mkdirSync(PARTS, { recursive: true });
const scenes = fs.readdirSync(path.join(RUST, 'scenes')).filter(f => f.endsWith('.json')).map(f => path.basename(f, '.json')).filter(s => !OF || OF.includes(s));
const play = scene => ({ go: async () => {
    const out = path.join(PARTS, `${scene}.json`);
    fs.rmSync(out, { force: true });
    const { code, text } = await run('node', [tool('scene_room.mjs'), path.join(RUST, 'scenes', `${scene}.json`), '--parts', out]).done;
    if (code !== 0) problems.push(`${scene}: TS does not play it: ${text.trim().slice(-300)}`);
} });
if (process.env.PARTS_AS_THEY_ARE) console.log('(NO PASS: what the scenes have is from an earlier run)'); else await pool(JOBS, scenes.map(play));
/** What is ever seen: part -> where first; what genesis has: part -> scenes; what TS's codecs know. */
const seen = new Map(), genesis = new Map(), known = new Set(), points = [];
const add = (map, part, scene) => map.get(part)?.add(scene) ?? map.set(part, new Set([scene]));
for (const scene of scenes) {
    const file = path.join(PARTS, `${scene}.json`);
    if (!fs.existsSync(file)) continue;
    const said = JSON.parse(fs.readFileSync(file, 'utf8'));
    said.known.forEach(k => known.add(k));
    const theirs = OF && readCover()[scene];
    if (OF && !theirs) problems.push(`${scene} is not in load_cover.json`);
    for (const [tick, parts] of said.ticks) {
        if (theirs && !theirs.includes(tick)) continue;
        points.push({ scene, tick, parts });
        for (const p of parts) { if (!seen.has(p)) seen.set(p, `the scene ${scene}, tick ${tick}`); if (tick === 1) add(genesis, p, scene); }
    }
}
// (Of the fuzz harness's rooms: a ship without `DeathAIComponent` that is no pilot, which nothing in play makes and no room is loaded with, DESIGN_BASELINE.md 2.6. replay_rooms.mjs takes them out as well.)
const made = c => 'Ship' in c && !('ControlledBy' in c) && !('DeathAIComponent' in c);
for (const dir of ROOMS?.split(',') ?? []) {
    let out = 0;
    for (const f of fs.readdirSync(dir).filter(f => f.endsWith('.room'))) for (const { tick, snapshot } of v8.deserialize(fs.readFileSync(path.join(dir, f))).baselines ?? []) {
        const { singleton, entities } = v8.deserialize(snapshot), real = entities.filter(e => !made(Object.fromEntries(e.components)));
        out += entities.length - real.length;
        for (const p of partsOfSnapshot([{ uuid: 'singleton', components: singleton }, ...real])) if (!seen.has(p)) seen.set(p, `the recorded room ${f}, tick ${tick}`);
    }
    console.log(`${dir}: left out, in all its baselines, ${out} ships without DeathAIComponent that are no pilots'${out ? ' (nothing but the fuzz harness may make them)' : ''}`);
}
const kindOf = part => part.startsWith('.') ? undefined : part.slice(0, part.indexOf(': '));
for (const [p, where] of seen) if (kindOf(p) === '?') { problems.push(`an entity that is none of KINDS: ${where}, with ${p.slice(3)}`); break; }

if (WRITE && OF) throw new Error('--write is of all scenes');
/** Adds to `take`, {scene: ticks}, as few baselines as will do for `parts`, and writes it. */
function choose(parts, take) {
    const left = new Set(parts);
    for (const p of points) p.left = take[p.scene]?.includes(p.tick) ? [] : p.parts.filter(x => left.has(x));
    while (left.size) {
        for (const p of points) p.left = p.left.filter(x => left.has(x));
        const best = points.reduce((a, b) => b.left.length > a.left.length ? b : a);
        if (!best.left.length) break;
        (take[best.scene] ??= []).push(best.tick);
        best.left.forEach(x => left.delete(x));
    }
    if (left.size) console.log(`no scene has, or has loaded: ${[...left].join(', ')}`);
    const lines = Object.keys(take).sort().map(s => `${JSON.stringify(s)}: ${JSON.stringify(take[s].sort((a, b) => a - b))}`);
    fs.writeFileSync(COVER, `{\n${lines.join(',\n')}\n}\n`);
    console.log(`${COVER}: ${Object.values(take).flat().length} baselines of ${lines.length} scenes`);
}
if (WRITE) choose([...seen.keys()], {});

// ---------------------------------------------------------------- 3
let cover = readCover();
const shown = new Map(), held = path.join(DIR, 'loads');
fs.mkdirSync(held, { recursive: true });
const load = list => pool(JOBS, Object.entries(list).filter(([s]) => !OF || OF.includes(s)).map(([scene, ticks]) => ({ go: async () => {
    const dir = path.join(held, scene);
    fs.rmSync(dir, { recursive: true, force: true });
    const { code, text } = await run('node', [tool('scene_baselines.mjs'), NATIVE, WASM, dir, '--at', ticks.join(','), '--jobs', '1', '--measure', '--load-only', path.join(RUST, 'scenes', `${scene}.json`)]).done;
    if (code !== 0) problems.push(`${scene} at ${ticks}: ${text.split('## Not passed').pop().trim().slice(0, 700)}`);
    // (What a puppet has, TS did not give it.)
    const rows = path.join(dir, 'result.jsonl'), puppets = new Set((JSON.parse(fs.readFileSync(path.join(RUST, 'scenes', `${scene}.json`), 'utf8')).ships ?? []).map(s => s.uuid));
    for (const r of fs.existsSync(rows) ? fs.readFileSync(rows, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l)) : []) {
        if (!r.base || r.matchedTo === undefined || r.same !== 'yes') continue;
        const { planets, baseline: { singleton, entities } } = JSON.parse(fs.readFileSync(`${r.base}.bundle.json`, 'utf8'));
        for (const p of partsOfSnapshot([{ uuid: 'singleton', components: singleton }, ...entities.filter(e => !puppets.has(e.uuid))], planets)) add(shown, p, scene);
    }
    fs.rmSync(dir, { recursive: true, force: true });
} })));
await load(cover);
// (Of what is refused with something else, another baseline shows it, or the one after that.)
for (let more = WRITE ? 5 : 0; more > 0; more--) {
    const missing = [...seen.keys()].filter(p => !shown.has(p)), before = cover;
    if (!missing.length) break;
    choose(missing, structuredClone(before));
    cover = readCover();
    await load(Object.fromEntries(Object.entries(cover).map(([s, ticks]) => [s, ticks.filter(t => !before[s]?.includes(t))]).filter(([, ticks]) => ticks.length)));
}

// ---------------------------------------------------------------- 4
for (const [part, where] of seen) {
    if (shown.has(part) || OF && !kindOf(part)) continue; // (A field on no matter what: here it may be a shot's alone.)
    problems.push(`${part}: no baseline of load_cover.json has it (${where})`);
}
if (OF) { if (!problems.length) console.log(`(no pass) what ${OF} has is loaded, by kind and component`); end(); }
const has = (map, kind) => [...map].filter(([p]) => kindOf(p) === kind);
for (const kind of KINDS) {
    const at = has(genesis, kind).length > 0;
    if (!at && !NO_GENESIS[kind]) problems.push(`${kind}: in the genesis of no scene`);
    if (at && NO_GENESIS[kind]) problems.push(`${kind}: is in a genesis; strike it from NO_GENESIS`);
    if (!has(shown, kind).length) problems.push(`${kind}: in no baseline that is loaded`);
}
// (A component, or a value of one, on any kind.)
const anywhere = new Set([...seen.keys()].map(p => p.startsWith('.') ? p : p.slice(p.indexOf(': ') + 2)));
for (const k of known) if (!anywhere.has(k) && !NEVER[k]) problems.push(`${k}: TS knows it, and no scene has it`);
for (const k of Object.keys(NEVER)) if (anywhere.has(k) || !known.has(k)) problems.push(`${k}: a scene has it, or TS does not know it; strike it from NEVER`);
if (TABLE) {
    const some = (map, kind) => { const s = [...new Set(has(map, kind).filter(([p]) => /: (Ship|Planet|MovementState|\w+)$/.test(p)).flatMap(([, x]) => [...x]))]; return s.length ? `${s.slice(0, 2).join(', ')}${s.length > 2 ? ` (${s.length})` : ''}` : undefined; };
    console.log('| Kind | At genesis | In a baseline |\n|---|---|---|');
    for (const kind of KINDS) console.log(`| ${kind} | ${some(genesis, kind) ?? `none: ${NO_GENESIS[kind]}`} | ${some(shown, kind) ?? 'none'} |`);
}
if (!problems.length) console.log(`LOAD COVERAGE OK (${seen.size} parts of ${scenes.length} scenes${ROOMS ? ' and the recorded rooms' : ''}, ${shown.size} in ${Object.values(cover).flat().length} baselines that are loaded, ${Object.keys(NEVER).length} never there)`);
end();
