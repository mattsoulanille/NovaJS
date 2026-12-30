// Writes crates/sim/tests/broken_bundles.json, the good bundles that
// crates/sim/tests/broken.rs breaks:
//   for s in <SCENES>; do rust/parity.sh rust/scenes/$s.json <dir>/$s; done
//   node rust/ts_harness/broken_fixture.mjs --joiners | while read -r scene tick; do
//       node rust/ts_harness/scene_baselines.mjs <nova_sim> <sim_wasm.wasm> <joins>/$scene --at $tick --measure --load-only rust/scenes/$scene.json; done
//   node rust/ts_harness/broken_fixture.mjs <dir> <joins>
// (`node ... --scenes` prints the scenes. Of a joiner's start the last lines of scene_baselines.mjs say that wasm never ran: so it is.) What occurs more than once
// is written once, in `parts`, and is {"$": its index} wherever it occurs (in
// later parts too).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Between them they reach every stage's load, a ship of every kind that comes
// in mid-run, every kind of input, röids that break up, wëaps of every kind
// (submunitions, beams, bays, exclusive ones, freefall bombs and what they
// split into), a përs with a grant, hulks, an npc that is robbed, a fleet that comes in and one turned away.
const SCENES = ['player_flock_land', 'mission_accept', 'mission_leaves', 'mission_abort', 'mission_boarding',
    'mission_accept_jump_in', 'ai2_miners', 'pilot_spawn_bits', 'pilot_records', 'player_arrive', 'player_tribute',
    'player_fold', 'player_latch', 'ship_cloak', 'fleet_reinforcements', 'spawner_pers', 'asteroid_mining', 'submunitions',
    'outfits_many', 'escort_capture', 'player_boarding', 'cap_refused',
    'drop_fleet', 'drop_follower', 'exclusive', 'bombs_spawned', 'player_bombs', 'npc_credits', 'pilot_derelicts', 'grant_bay'];
/** The ticks of the inputs that are kept, and so of a run. (The npc is robbed late.) */
const TICKS = 300, MORE = { npc_credits: 900, drop_fleet: 560 };

/** What late joiners get, {name: [scene, tick]}: between them a pilot, NPCs, escorts and fighters with most of what each can have, and
 * shots, submunitions, beams and both kinds of blasts, some of which have hit, pull, or were hit. */
const JOINERS = { join_ship_change: ['derive_ship_change', 432], join_derelicts: ['pilot_derelicts', 1863], join_beams: ['mission_jump_in', 539], join_tractor: ['real_tractor', 1512],
    join_arsenal: ['arrive_arsenal', 460], join_capture: ['escort_capture', 180] };

if (process.argv[2] === '--joiners') {
    console.log(Object.values(JOINERS).map(j => j.join(' ')).join('\n'));
    process.exit(0);
}
if (process.argv[2] === '--scenes') {
    console.log(SCENES.join(' '));
    process.exit(0);
}
// (JSON.stringify writes -0 as 0; the file only has to be good data.)
const good = {};
for (const name of [...SCENES, ...Object.keys(JOINERS)]) {
    const [scene, tick] = JOINERS[name] ?? [], read = f => JSON.parse(fs.readFileSync(tick ? path.join(process.argv[3], scene, scene, `${scene}_${tick}_${tick}.${f}`) : path.join(process.argv[2], name, f), 'utf8'));
    const inputs = read('inputs.json'), ticks = MORE[name] ?? TICKS;
    inputs.frames = inputs.frames.slice(0, ticks);
    if (inputs.records) {
        inputs.records = inputs.records.filter(r => r.tick < ticks);
    }
    good[name] = { bundle: read('bundle.json'), tsShips: read('bundle.ships.json'), inputs };
}

// How often each list and object occurs, by its text.
const text = new Map();
const times = new Map();
const isTree = v => v !== null && typeof v === 'object';
(function count(v) {
    const t = JSON.stringify(v);
    text.set(v, t);
    times.set(t, (times.get(t) ?? 0) + 1);
    if (times.get(t) === 1) {
        Object.values(v).filter(isTree).forEach(count);
    }
})(good);

const parts = [];
const index = new Map();
const write = v => Array.isArray(v) ? `[${v.map(refer).join()}]`
    : `{${Object.entries(v).map(([k, x]) => `${JSON.stringify(k)}:${refer(x)}`).join()}}`;
function refer(v) {
    if (!isTree(v)) {
        return JSON.stringify(v);
    }
    const t = text.get(v) ?? JSON.stringify(v);
    if (t.length < 24 || times.get(t) === 1) {
        return write(v);
    }
    if (!index.has(t)) {
        const whole = write(v);
        index.set(t, parts.push(whole) - 1);
    }
    return `{"$":${index.get(t)}}`;
}
const scenes = Object.entries(good).map(([n, s]) => `${JSON.stringify(n)}:${write(s)}`);
const out = path.join(path.dirname(fileURLToPath(import.meta.url)), '../crates/sim/tests/broken_bundles.json');
fs.writeFileSync(out, `{"parts":[\n${parts.join(',\n')}\n],"scenes":{\n${scenes.join(',\n')}\n}}\n`);
