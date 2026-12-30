// Random rooms for the rocks near a fuse (near_check.mjs), synthetic data: many rocks that break into others, and fuses of very different length.
//   node ts_harness/near_rooms.mjs --make <seed> <scene.json>
//   node ts_harness/near_rooms.mjs <check wasm>[,<another>...] <outDir> --seeds <first>[-<last>] [--jobs <n>]
// Each seed: the room in TS (a digest at every 10th tick), then near_check.mjs with each wasm. Exit 1 if one of them fails.
// (Rocks are at most 3000 from the middle, the edge of the world is at 10000: a rock is in reach over the edge only for a fuse of 7000 and more. There is a gun with one.)
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { draws } from './late_room.mjs';

const TICKS = 420, args = process.argv.slice(2), here = import.meta.dirname;
const opt = (name, or) => { const k = args.indexOf(name); return k < 0 ? or : args.splice(k, 2)[1]; };

function make(seed) {
    const rand = draws(seed * 2654435761), int = (a, b) => a + Math.floor(rand() * (b - a + 1)), pick = l => l[int(0, l.length - 1)], maybe = p => rand() < p;
    const shot = (prox, more) => ({ guidance: 'unguided', proxRadius: prox, proxHitAll: false, proxSafety: pick([0, 0, 0.1, 0.4]), shotDuration: int(600, 5000), reload: int(150, 900),
        physics: { speed: int(100, 700) }, damage: { armor: pick([1, 8, 40]), shield: 0 }, ...more });
    // The guns, by oütf: short fuses, middle ones, long ones, and the one that reaches over the edge.
    const Weapon = {
        'nova:128': shot(int(4, 25)), 'nova:131': shot(int(10, 60)), 'nova:137': shot(int(60, 250)),
        'nova:138': shot(int(300, 900), { proxSafety: 0, reload: int(700, 2500) }), 'nova:139': shot(int(1200, 3500), { proxSafety: pick([0, 0, 0.3]), reload: int(1500, 5000) }),
        'nova:140': shot(int(7300, 9000), { proxSafety: pick([0.2, 0.5, 1]), shotDuration: 3000, reload: int(1200, 4000) }),
    };
    // A short one that lets go long ones, whether it strikes or runs out.
    if (maybe(0.7)) Weapon['nova:137'].submunitions = [{ id: pick(['nova:138', 'nova:139']), count: int(1, 3), theta: int(10, 90), limit: 0, fireAtNearest: false, subIfExpire: true }];
    // One that strikes whatever comes near, or one that flies past rocks: neither may count, or it asks nothing.
    if (maybe(0.3)) Weapon['nova:131'].proxHitAll = true;
    if (maybe(0.2)) Weapon['nova:128'].passOverAsteroids = true;
    const GUNS = { short: ['nova:128', 'nova:132'], late: ['nova:147', 'nova:148'], sub: 'nova:146', far: 'nova:149' };
    const pilot = (k, at, outfits, more = {}) => ({ uuid: `p${k}`, peerId: `p-p${k}`, shipId: 'nova:128', rotation: rand() * 6, vx: int(-60, 60), vy: int(-60, 60), pilot: {}, ...at, outfits, ...more,
        keys: [...Array.from({ length: int(3, 7) }, () => { const t = int(2, TICKS - 30); return ['firePrimary', t, t + int(10, 90)]; }), [pick(['turnLeft', 'turnRight']), int(1, 60), int(200, 2 * TICKS)], ...maybe(0.5) ? [['accelerate', int(1, 200), int(200, TICKS)]] : []] });
    const field = () => ({ x: int(-2600, 2600), y: int(-2600, 2600) });
    const edge = () => { const far = pick([-1, 1]) * int(9700, 9990), along = int(-2800, 2800), x = maybe(0.5); return x ? { x: far, y: along, rotation: far > 0 ? 1.57 : 4.71 } : { x: along, y: far, rotation: far > 0 ? 3.14 : 0 }; };
    const players = [], n = int(2, 4);
    for (let k = 0; k < n; k++) players.push(pilot(k, field(), [[pick(GUNS.short), 1], ...maybe(0.5) ? [[GUNS.sub, 1]] : []]));
    // Their long guns come in flight, by a record.
    for (const p of players) if (maybe(0.6)) p.inputs = [[int(40, TICKS - 60), { kind: 'refuseMission', refused: { missionId: 'nova:900', outfitsDelta: [[pick(GUNS.late), 1]] } }]];
    players.push(pilot(n, field(), [[GUNS.sub, 1], [pick(GUNS.late), 1]]), pilot(n + 1, edge(), [[pick(GUNS.short), 1], [GUNS.far, 1]]));
    return { name: `near.${seed}`, system: 'nova:130', slice: 'missions', ticks: TICKS, inputSeed: seed, ships: [], npcs: [], players,
        patches: { System: { 'nova:130': { asteroids: pick([1, 3, 6, 8]) } }, Asteroid: { 'nova:128': { strength: int(3, 40), fragments: ['nova:128'], fragmentCount: pick([1.5, 2, 2.5]) } }, Weapon } };
}

if (args[0] === '--make') {
    fs.writeFileSync(args[2], JSON.stringify(make(Number(args[1]))));
    process.exit(0);
}
const [first, last = first] = opt('--seeds').split('-').map(Number), jobs = Number(opt('--jobs', '4')), [wasms, out] = args;
const sh = (...a) => new Promise(done => {
    const child = spawn('node', a.map(String));
    let said = '';
    for (const o of [child.stdout, child.stderr]) o.setEncoding('utf8').on('data', t => { said += t; });
    child.on('close', status => done({ status, said }));
});
let failed = 0;
const one = async seed => {
    const dir = path.join(out, `near.${seed}`), scene = path.join(dir, 'scene.json'), inputs = path.join(dir, 'inputs.json');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(scene, JSON.stringify(make(seed)));
    for (const a of [['record_inputs.mjs', scene, inputs], ['run_scene.mjs', scene, inputs, dir, '--digest-every', '10', '--no-trace']]) {
        const r = await sh(path.join(here, a[0]), ...a.slice(1));
        if (r.status !== 0) { failed++; console.log(`NEAR FAILED near.${seed}: TS: ${r.said.trim().split('\n').slice(-3).join(' ').slice(0, 300)}`); return; }
    }
    for (const wasm of wasms.split(',')) {
        const r = await sh(path.join(here, 'near_check.mjs'), wasm, path.join(dir, 'bundle.json'), inputs, '--name', `near.${seed}`, '--ts', path.join(dir, 'ts_digest.jsonl'));
        failed += r.status !== 0;
        console.log(`${path.basename(wasm)}: ${r.said.split('\n').find(l => l.startsWith('NEAR')) ?? `NEAR FAILED near.${seed}: ${r.said.trim().split('\n').filter(l => !/^ +at /.test(l)).slice(0, 5).join(' ').slice(0, 400)}`}`);
    }
    fs.rmSync(dir, { recursive: true, force: true });
};
let next = first;
await Promise.all(Array.from({ length: jobs }, async () => { while (next <= last) await one(next++); }));
process.exit(failed ? 1 : 0);
