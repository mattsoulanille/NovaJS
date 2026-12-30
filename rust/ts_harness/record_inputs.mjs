// Records a scene's inputs ONCE: node record_inputs.mjs <scene.json> <out.json>
// Each ship holds an input for a random number of ticks, then re-rolls it
// (a pilot holding keys), from a per-scene seeded PRNG (mulberry32), so the
// file is reproducible. Both engines replay the file; neither regenerates it.
import fs from 'node:fs';
import { applyShipState, buildNpc, buildSceneWorld, plainText } from './scene_world.mjs';
import { readScene } from './visitors.mjs';
import { encodeMissionInputs } from './missions_scene.mjs';
import { encodeArrivals, recordPlayers } from './player_scene.mjs';

function mulberry32(seed) {
    let a = seed >>> 0;
    return () => {
        a = (a + 0x6D2B79F5) >>> 0;
        let t = a;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

// A ship may carry `script: [{from, to, input: [turn, thrust, primary,
// secondary, target]}]`: for ticks from <= t < to the scripted input replaces
// the rolled one (the PRNG stream is consumed exactly as without a script, so
// adding a script never changes the other ships' inputs).
function scripted(ship, t) {
    for (const w of ship.script ?? []) {
        if (t >= w.from && t < w.to) return w.input.slice();
    }
    return undefined;
}

export async function recordInputs(scene) {
    const rand = mulberry32(scene.inputSeed ?? 1);
    const n = scene.ships.length;
    const p = scene.inputProfile ?? {};
    const fireP = p.primary ?? 0.5, secP = p.secondary ?? 0.15, thrustP = p.thrust ?? 0.6;
    const targetP = p.target ?? 0.7;
    const hold = new Array(n).fill(0);
    const cur = Array.from({ length: n }, () => [0, 0, 0, 0, -1]);
    const frames = [];
    for (let t = 0; t < scene.ticks; t++) {
        const frame = [];
        for (let i = 0; i < n; i++) {
            if (hold[i] <= 0) {
                const r = rand();
                const turn = r < 0.3 ? -1 : r < 0.6 ? 1 : 0;
                const thrust = rand() < thrustP ? 1 : 0;
                const primary = rand() < fireP ? 1 : 0;
                const secondary = rand() < secP ? 1 : 0;
                let target = -1;
                if (n > 1 && rand() < targetP) {
                    target = Math.floor(rand() * (n - 1));
                    if (target >= i) target++;
                }
                cur[i] = [turn, thrust, primary, secondary, target];
                hold[i] = 5 + Math.floor(rand() * 55);
            }
            hold[i]--;
            frame.push(scripted(scene.ships[i], t) ?? cur[i].slice());
        }
        frames.push(frame);
    }
    return { scene: scene.name, ships: scene.ships.map(s => s.uuid), frames, ...(scene.dropped ? { dropped: scene.dropped } : {}),
        ...(scene.players?.length || scene.arrivals || scene.records ? { records: recordPlayers(scene, mulberry32,
            await encodeArrivals(scene, buildSceneWorld, applyShipState, buildNpc)) } : {}) };
}

if (import.meta.url === `file://${process.argv[1]}`) {
    const scene = readScene(process.argv[2]);
    fs.writeFileSync(process.argv[3], plainText(await encodeMissionInputs(scene, await recordInputs(scene))));
    console.log(`recorded ${scene.ticks} ticks x ${scene.ships.length} ships -> ${process.argv[3]}`);
    process.exit(0);
}
