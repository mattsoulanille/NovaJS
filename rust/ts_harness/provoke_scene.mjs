// provoke_scene.mjs <seed> <out.json> [--fuse] [--pd-beam] [--ticks N]
// Scenes for the hit batch (npc.rs `begin_hit_batch`): neutral gövts in flocks
// trade aimed hits, so allied defenders' provokes are pending while the same
// damage phase asks who fights whom. Submunitions fly at the nearest hostile
// and point defense rounds strike ships; --fuse gives those rounds a proximity
// fuse, --pd-beam makes the Needle Beam a point defense beam. By the
// independent reviewer of the Neon pass (scenes/provoke_*.json are its finds).
import fs from 'node:fs';

export default function provokeScene(seed, { ticks = 400, pd = true, subs = true, fuse = false, pdBeam = false } = {}) {
    let a = seed >>> 0; const r = () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
    const pick = x => x[Math.floor(r() * x.length)], G = ['nova:128', 'nova:129', 'nova:130', 'nova:131'];
    const npcs = []; const flocks = 6 + Math.floor(r() * 5);
    for (let f = 0; f < flocks; f++) {
        const g = G[f % 4], n = 1 + Math.floor(r() * 4), cx = (r() - .5) * 700, cy = (r() - .5) * 700;
        for (let k = 0; k < n; k++) npcs.push({ uuid: `f${f}_${k}`, f, shipId: pick(['nova:128', 'nova:129', 'nova:130', 'nova:133']), aiType: pick([3, 3, 4]), govt: r() < .9 ? g : pick(G),
            x: cx + (r() - .5) * 160, y: cy + (r() - .5) * 160, rotation: r() * 6.28, vx: 0, vy: 0, departAt: 600000,
            outfits: [['nova:149', 1 + Math.floor(r() * 2)], ['nova:132', 1 + Math.floor(r() * 2)], ...(r() < .5 && pd ? [['nova:133', 2]] : []), ['nova:135', 6], ...(r() < .3 ? [['nova:143', 1]] : []), ...(pdBeam ? [['nova:144', 2]] : [])],
            ...(k ? { formation: { leader: `f${f}_0`, slot: k - 1 }, firingGroup: `f${f}_0` } : {}) });
    }
    for (const n of npcs) {
        const o = pick(npcs.filter(m => m.f !== n.f));
        n.target = o.uuid; n.npcState = { mode: 'attack', aggressor: r() < .8 ? o.uuid : pick(npcs.filter(m => m.f !== n.f)).uuid, aggressorSince: 0, nextDecision: 100 + Math.floor(r() * 900) };
    }
    for (const n of npcs) delete n.f;
    const calm = { xenophobic: false, alwaysAttacksPlayer: false, warshipsRetreatAt25: false }, govt = {};
    G.forEach((g, i) => { govt[g] = { classes: [i + 1], allies: G.map((_, j) => j + 1).filter(j => j !== i + 1 && r() < .15), enemies: [], maxOdds: 100000, flags: calm }; });
    const near = (id, count, theta) => ({ id, count, theta, limit: 0, fireAtNearest: true, subIfExpire: true });
    const ships = {}; for (const s of ['nova:128', 'nova:129', 'nova:130', 'nova:133']) ships[s] = { vulnerableTo: ['normal', 'pointDefense'], physics: { shield: 400, armor: 400 } };
    return { name: `provoke_${seed}`, system: 'nova:128', slice: 'escorts', ticks, inputSeed: seed, ships: [], npcs,
        patches: { Govt: govt, Ship: ships, Weapon: { 'nova:140': { reload: 300, submunitions: subs ? [near('nova:142', 2, 20), near('nova:128', 1, 0)] : [] }, 'nova:131': { reload: 200, submunitions: subs ? [near('nova:128', 1, 0)] : [] },
            'nova:142': { submunitions: [] },
            ...(fuse ? { 'nova:132': { proxRadius: 30, proxHitAll: true } } : {}),
            ...(pdBeam ? { 'nova:135': { guidance: 'pointDefenseBeam' } } : {}) } } };
}

const [seed, out, ...opts] = process.argv.slice(2);
const at = opts.indexOf('--ticks');
fs.writeFileSync(out, JSON.stringify(provokeScene(Number(seed), { fuse: opts.includes('--fuse'),
    pdBeam: opts.includes('--pd-beam'), ...(at < 0 ? {} : { ticks: Number(opts[at + 1]) }) })));
