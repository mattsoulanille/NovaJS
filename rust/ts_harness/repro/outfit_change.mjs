// Shared by the repros here: one synthetic pilot, a control log, and an oütf
// a mission's set string grants in flight. Run after the TypeScript build.
import { buildSceneWorld, componentsOf } from '../scene_world.mjs';
import { applyPlayerRecords, recordsByTick, stageRecords } from '../player_scene.mjs';

export const TICK_MS = 1000 / 60;
/** Synthetic oütfs. */
export const PULSE_BLASTER = 'nova:128', HARRIER_LAUNCHER = 'nova:129', HARRIER_MISSILE = 'nova:130',
    SHADOW_CLOAK = 'nova:134', SHIELD_CAPACITOR = 'nova:135';

export const key = (action, down) => ({ kind: 'control', events: [{ action, state: down ? 'start' : false }] });
/** What the client sends when a mission with a set string that grants an oütf
 * ends in flight. (Aborting is the shortest such record.) */
export const grant = (outfit, count = 1) =>
    ({ kind: 'abortMission', aborted: { missionId: 'nova:128', outfitsDelta: [[outfit, count]] } });

/** Flies `outfits` for `ticks`; `log` is [tick, ...inputs][]. Returns the
 * ticks in which the pilot's ship fired. */
export async function shots({ outfits, log, ticks }) {
    const scene = {
        name: 'repro', system: 'nova:128', slice: 'missions', ticks, inputSeed: 1, ships: [], npcs: [],
        players: [{
            uuid: 'pilot', peerId: 'peer', shipId: 'nova:130', x: 0, y: 0, rotation: 0, vx: 0, vy: 0,
            outfits, missions: [{ id: 'nova:128' }],
        }],
    };
    const inputs = { frames: [], records: log.map(([tick, ...inputs], seq) => ({ tick, peerId: 'peer', seq, inputs })) };
    const { world } = await buildSceneWorld(scene);
    await stageRecords(world, inputs);
    const records = recordsByTick(inputs), fired = [];
    let seen = new Set(world.entities.keys());
    for (let t = 0; t < ticks; t++) {
        applyPlayerRecords(world, records, t);
        world.step();
        const now = new Set(world.entities.keys());
        for (const uuid of now) {
            if (!seen.has(uuid) && 'Projectile' in componentsOf(world.entities.get(uuid))) fired.push(t);
        }
        seen = now;
    }
    return fired;
}

export function check(what, ok) {
    console.log(`${ok ? 'shown' : 'NOT SHOWN'}: ${what}`);
    if (!ok) process.exitCode = 1;
}
