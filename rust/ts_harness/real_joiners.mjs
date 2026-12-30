#!/usr/bin/env node
// Late joiners of real systems (DESIGN_BASELINE.md 6.2, "real data, local only"): node ts_harness/real_joiners.mjs <nova_sim> <sim_wasm.wasm> [--seed 1] [--systems 12] [--ticks 1200] [--count 2] [--jobs 4] [--no-plugins]
// `--systems` of the systems, drawn by the seed, each with its own traffic, fleets, persons and stellars, and at least 16 ships at a time, in which one pilot sits still. TS plays them; joiners come at
// `--count` ticks at random, and at as many in which a ship was born and in which something it fires was; then at the moments of flying.mjs. Each is what scene_baselines.mjs makes of a scene: the room as TS's joiner has it,
// TS's digest at every tick to the end, wasm, rollbacks, two joiners.
// LOCAL ONLY: everything goes to the git-ignored rust/out/real_joiners/. Printed is how many, and what kinds of refusal; which systems is in there.
// A room that TS cannot build, or that the engine refuses for a wëap or a hull that is not ported (real_rooms.mjs has all of these), is counted. Exit 1 for anything else.
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { run } from './rerun.mjs';

const args = process.argv.slice(2), option = (name, or) => { const i = args.indexOf(name); return i < 0 ? or : args.splice(i, 2)[1]; };
const flag = name => { const i = args.indexOf(name); return i >= 0 && !!args.splice(i, 1); };
const SEED = option('--seed', '1'), SYSTEMS = Number(option('--systems', 12)), TICKS = Number(option('--ticks', 1200)), COUNT = option('--count', '2'), JOBS = option('--jobs', '4'), SET = flag('--no-plugins') ? 'stock' : 'installed', [NATIVE, WASM] = args;
if (args.length !== 2 || !(SYSTEMS >= 1)) { console.error('usage: see the head of real_joiners.mjs'); process.exit(2); }
const RUST = path.dirname(import.meta.dirname), OUT = path.join(RUST, 'out/real_joiners', `${SET}_${SEED}`), say = console.log;
fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(path.join(OUT, 'scenes'), { recursive: true });
console.log = console.warn = console.error = console.info = () => { };
process.env.NOVA_LOCAL_DATA = SET;
const ids = await (await (await import('./local_data.mjs')).localGameData(SET)).ids, by = s => createHash('sha256').update(`${SEED} ${s}`).digest('hex');
const drawn = [...ids.System].map(s => [by(s), s]).sort().slice(0, SYSTEMS).map(x => x[1]), pilotShip = [...ids.Ship].sort()[0];
const scenes = drawn.map((system, k) => {
    const file = path.join(OUT, 'scenes', `real${k}.json`);
    fs.writeFileSync(file, JSON.stringify({ name: `real${k}`, system, slice: 'missions', ticks: TICKS, inputSeed: Number(SEED), ships: [], npcs: [], spawner: { targetCount: 16, entries: [], tables: system },
        players: [{ uuid: 'pilot', peerId: 'p', shipId: pilotShip, x: 0, y: 0, rotation: 0, vx: 0, vy: 0 }] }));
    return file;
});
let bad = false;
for (const at of ['births', 'flying', undefined]) {
    const what = at ?? 'random', { code, text } = await run('node', [path.join(import.meta.dirname, 'scene_baselines.mjs'), NATIVE, WASM, path.join(OUT, what), '--seed', SEED, '--count', COUNT, '--jobs', JOBS, ...(at ? ['--at', at] : []), ...scenes]).done;
    fs.writeFileSync(path.join(OUT, `${what}.txt`), text);
    say(`${what}: exit ${code}; ${text.match(/^Passed: .*/m)?.[0] ?? `see ${path.join(OUT, `${what}.txt`)}`}`);
    bad ||= code !== 0;
}
process.exit(bad ? 1 : 0);
