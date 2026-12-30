// Random rooms for shapes at the edge of what a data file can say, synthetic data: blasts with a radius below 0, beams without length, width or
// either, fuses of -1, on hulls from a few px to 1000 across, still and moving, some over the edge of the world, and with rocks.
//   node ts_harness/odd_rooms.mjs --make <seed> <scene.json>
//   node ts_harness/odd_rooms.mjs <nova_sim> <sim_wasm.wasm> <outDir> --seeds <first>[-<last>] [--jobs <n>] [--plants 603,604]
// Each seed: TS and Rust, a digest at every tick; wasm, the same; and three ways of rolling back, native and wasm. One line each; exit 1 if one of them fails.
// --plants: <nova_sim> is a copy with planted faults (plants.mjs --out): each room once more with each of them, and in how many of them it shows.
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { draws } from './late_room.mjs';

const TICKS = 300, args = process.argv.slice(2), here = import.meta.dirname;
const opt = (name, or) => { const k = args.indexOf(name); return k < 0 ? or : args.splice(k, 2)[1]; };

function make(seed) {
    const rand = draws(seed * 2654435761), int = (a, b) => a + Math.floor(rand() * (b - a + 1)), pick = l => l[int(0, l.length - 1)], maybe = p => rand() < p;
    const BLASTS = [-1, -50, -32768, -1, -50, -32768, -int(1, 400), 0, 30], FUSES = [-1, -1, -1, 0, 1, 12, 60, -30], damage = () => ({ shield: pick([2, 10]), armor: pick([2, 10]), knockback: pick([0, 0, 30, -30]) });
    const shot = (guidance, more = {}) => ({ guidance, proxRadius: pick(FUSES), proxHitAll: maybe(0.5), proxSafety: pick([0, 0, 0.2]), blastRadius: pick(BLASTS), blastHurtsFiringShip: maybe(0.3), detonateWhenShotExpires: maybe(0.5),
        shotDuration: int(400, 2500), reload: int(100, 600), damage: damage(), submunitions: maybe(0.3) ? [{ id: 'nova:140', count: int(1, 3), theta: 0.7, limit: 0, fireAtNearest: maybe(0.3), subIfExpire: maybe(0.5) }] : [], ...more });
    const beam = guidance => { const [length, width] = pick([[0, 0], [0, 0], [0, pick([1, 6, 40])], [pick([90, 300, 600]), 0], [int(20, 600), int(1, 9)]]);
        return { guidance, beamAnimation: { length, width }, reload: pick([0, 100, 400]), damage: damage(), ...guidance === 'pointDefenseBeam' ? {} : { ammoType: 'unlimited' } }; };
    const Weapon = {
        'nova:128': shot('unguided'), 'nova:131': shot('turret'), 'nova:137': shot('frontQuadrant'), 'nova:138': shot(pick(['unguided', 'rearQuadrant', 'rocket'])), 'nova:139': shot('turret'), 'nova:129': shot('guided'), 'nova:140': shot('unguided', { submunitions: [] }),
        'nova:130': beam('beam'), 'nova:134': beam('beamTurret'), 'nova:135': beam('beam'), 'nova:136': beam('beamTurret'),
    };
    // Every hull of a sheet the same shape, of its own size: a crowd of convex ones, or one.
    const round = (r, n, x = 0, y = 0) => Array.from({ length: n }, (_, k) => [Math.round(x + r * Math.cos(2 * Math.PI * k / n)), Math.round(y + r * Math.sin(2 * Math.PI * k / n))]);
    const sheet = r => ({ hulls: Array.from({ length: 36 }, () => r < 200 ? [round(r, 8)] : [round(r, 12), round(r / 3, 5, r / 2, r / 4)]) });
    const SpriteSheet = { 'nova:1000': sheet(pick([3, 9, 20])), 'nova:1001': sheet(pick([15, 60, 150])), 'nova:1002': sheet(pick([64, 256, 500])) };
    const GUNS = [128, 131, 132, 143, 144, 145, 146, 147, 148, 149], [cx, cy] = pick([[0, 0], [0, 0], [9990, 0], [-9990, 9990]]), torus = v => v > 10000 ? v - 20000 : v < -10000 ? v + 20000 : v;
    const place = () => ({ x: torus(cx + int(-420, 420)), y: torus(cy + int(-420, 420)), rotation: rand() * 6.28, ...maybe(0.5) ? { vx: 0, vy: 0 } : { vx: int(-90, 90), vy: int(-90, 90) } });
    const outfits = () => [...new Set([pick(GUNS), pick(GUNS), pick(GUNS)])].map(o => [`nova:${o}`, int(1, 2)]).concat(maybe(0.4) ? [['nova:129', 1], ['nova:130', 20]] : []);
    const npcs = Array.from({ length: int(4, 8) }, (_, k) => ({ uuid: `npc${k}`, shipId: `nova:${int(128, 133)}`, aiType: 3, govt: pick(['nova:128', 'nova:129']), ...place(), outfits: outfits() }));
    const players = Array.from({ length: int(1, 3) }, (_, k) => ({ uuid: `p${k}`, peerId: `p-p${k}`, shipId: `nova:${int(128, 132)}`, ...place(), pilot: {}, outfits: outfits(),
        keys: [['nearestTarget', 2, 3], ['firePrimary', 4, int(100, TICKS - 5)], ['nextSecondary', 5, 6], ['fireSecondary', int(8, 100), TICKS - 5], [pick(['turnLeft', 'turnRight']), int(20, 60), int(70, 250)], ...maybe(0.4) ? [['accelerate', int(1, 90), int(100, 280)]] : [], ['nearestTarget', 150, 151]] }));
    return { name: `odd.${seed}`, system: 'nova:130', slice: 'missions', ticks: TICKS, inputSeed: seed, ships: [], npcs, players,
        patches: { SpriteSheet, System: { 'nova:130': { asteroids: pick([0, 6, 14]) } }, Weapon } };
}

if (args[0] === '--make') {
    fs.writeFileSync(args[2], JSON.stringify(make(Number(args[1]))));
    process.exit(0);
}
const [first, last = first] = opt('--seeds').split('-').map(Number), jobs = Number(opt('--jobs', '4')), plants = opt('--plants', '').split(',').filter(Boolean), [nativeIn, wasmIn, out] = args;
const [native, wasm] = [nativeIn, wasmIn].map(p => path.resolve(p));
const sh = (env, cmd, ...a) => new Promise(done => {
    const child = spawn(cmd, a.map(String), { env: { ...process.env, PLANT: '0', ...env } });
    let said = '';
    for (const o of [child.stdout, child.stderr]) o.setEncoding('utf8').on('data', t => { said = (said + t).slice(-20000); });
    child.on('close', (status, signal) => done({ ok: status === 0, said: signal ? `killed: ${signal}` : said }));
});
let failed = 0;
const shown = Object.fromEntries(plants.map(p => [p, 0])), h = name => path.join(here, name);
const one = async seed => {
    const dir = path.join(out, `odd.${seed}`), at = f => path.join(dir, f), [scene, inputs, bundle] = ['scene.json', 'inputs.json', 'bundle.json'].map(at);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(scene, JSON.stringify(make(seed)));
    const digest = (who, env, to) => who === 'rust' ? sh(env, native, 'run', bundle, inputs, '/dev/null', '--digest', at(to), '--digest-every', 1) : sh(env, 'node', h('run_wasm.mjs'), wasm, bundle, inputs, '/dev/null', '--digest', at(to), '--digest-every', 1);
    const same = (a, b) => sh({}, 'node', h('compare_digests.mjs'), at(a), at(b), '--allow', native);
    const steps = [['TS inputs', () => sh({}, 'node', h('record_inputs.mjs'), scene, inputs)], ['TS', () => sh({}, 'node', h('run_scene.mjs'), scene, inputs, dir, '--digest-every', 1, '--no-trace')],
        ['native', () => digest('rust', {}, 'rust')], ['native against TS', () => same('ts_digest.jsonl', 'rust')], ['wasm', () => digest('wasm', {}, 'wasm')], ['wasm against native', () => same('rust', 'wasm')],
        ['rollback', () => sh({}, native, 'rollback', bundle, inputs)], ...['--rollback', '--rollback-many', '--rollback-ring'].map(m => [`wasm ${m}`, () => sh({}, 'node', h('run_wasm.mjs'), wasm, bundle, inputs, '-', m)])];
    for (const [what, step] of steps) {
        const r = await step();
        if (!r.ok) { failed++; console.log(`ODD FAILED odd.${seed}: ${what}: ${r.said.trim().split('\n').filter(l => !/^ +at /.test(l)).slice(-6).join(' ').slice(0, 500)}`); return; }
    }
    const seen = [];
    for (const p of plants) {
        const r = await digest('rust', { PLANT: p }, `p${p}`), equal = r.ok && (await same('ts_digest.jsonl', `p${p}`)).ok;
        if (!equal) { shown[p]++; seen.push(p); }
    }
    console.log(`ODD OK odd.${seed}${seen.length ? `; plants that show: ${seen.join(', ')}` : ''}`);
    fs.rmSync(dir, { recursive: true, force: true });
};
let next = first;
await Promise.all(Array.from({ length: jobs }, async () => { while (next <= last) await one(next++); }));
console.log(`ODD ROOMS ${failed ? 'FAILED' : 'OK'}: ${last - first + 1 - failed} of ${last - first + 1}${plants.length ? `; rooms in which a plant shows: ${Object.entries(shown).map(([p, n]) => `${p}: ${n}`).join(', ')}` : ''}`);
process.exit(failed ? 1 : 0);
