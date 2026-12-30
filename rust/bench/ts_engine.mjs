// Protocol adapter for the TypeScript engine. Imported directly by Node and
// bundled (bench/build_ts_bundle.mjs) for the Chrome worker, so both run the
// same code on the same data path.
//
// The world is the harness world (ts_harness/scene_world.mjs buildSceneWorld:
// 'reduced' = only the slice's systems, the comparable figure; 'full' = all
// systems, NOT comparable), built from a SimulationGameData seeded with the
// whole synthetic set (bench/make_seed.mjs) — the browser worker's data
// class. Snapshot and restore are the engine's own rollback primitives,
// exactly as RollbackSimulation (nova_ecs rollback_plugin.ts), which
// SimulationBridgeHost drives, calls them: snapshotWorld(world) and
// restoreWorld(world, snapshot, deriveEntityComponents).
import '../ts_harness/own_checkout.mjs';
import { buildSceneWorld, applyInputs, mergePatch, reduceWorld, SLICES, traceLine } from '../ts_harness/scene_world.mjs';
import { snapshotWorld, restoreWorld } from 'nova_ecs/plugins/snapshot_plugin';
import { RollbackSimulation } from 'nova_ecs/plugins/rollback_plugin';
import { TimeResource } from 'nova_ecs/plugins/time_plugin';
import { deriveEntityComponents } from 'nova/dist/src/nova_plugin/core/entity_factory.js';
import { SimulationGameData } from 'nova/dist/src/client/gamedata/simulation_game_data.js';
import { ROLLBACK_HISTORY_CAPACITY } from 'nova/dist/src/communication/simulation_bridge_host.js';
import { SLOT_GENESIS } from './protocol.mjs';
import { makeSystem } from 'nova/dist/src/nova_plugin/make_system.js';
import { loadWireSnapshotGameData } from 'nova/dist/src/nova_plugin/spawn/index.js';
import { restoreWireWorldSnapshot } from 'nova_ecs/plugins/snapshot_plugin';
import { weaponsLoaded } from './seeded.mjs';

const noFetch = async url => { throw new Error(`bench seed is missing ${url}`); };

/** The seed's records, with the scene's own `patches` merged in (the seed is
 * the synthetic set's, shared by every scene of a run). */
export function seededGameData(seed, scene) {
    if (scene?.patches) {
        seed = { ...seed, data: structuredClone(seed.data) };
        for (const [type, records] of Object.entries(scene.patches)) {
            for (const [id, patch] of Object.entries(records)) mergePatch(seed.data[type][id], patch);
        }
    }
    return weaponsLoaded(new SimulationGameData('', noFetch, { seed }), seed);
}

/** {world}, a scene's; or, of one with a `baseline`, the room that this baseline is of, as a joiner makes it (last_prep.mjs, `room:`). */
export async function benchWorld(scene, mode, gameData) {
    if (!scene.baseline) return buildSceneWorld(scene, mode, [], gameData);
    const world = await makeSystem(scene.system, gameData, 'worker', { npcs: false }), { snapshot } = structuredClone(scene.baseline);
    if (mode === 'reduced') reduceWorld(world, SLICES[scene.slice]);
    await loadWireSnapshotGameData(world, snapshot);
    restoreWireWorldSnapshot(world, snapshot, deriveEntityComponents);
    return { world };
}

export async function makeTsAdapter(scene, frames, mode, seed) {
    const { world } = await benchWorld(scene, mode, seededGameData(seed, scene));
    const slots = [];
    // The game's ring holds ROLLBACK_HISTORY_CAPACITY snapshots alive, which
    // matters for GC; RollbackSimulation pushes and shifts an array the same way.
    const ring = [];
    const adapter = {
        world,
        hasDisplay: false,
        ringOfObjects: true,
        systemCount: world.systemNames.length,
        snapshot: s => { slots[s] = snapshotWorld(world); },
        restore: s => restoreWorld(world, slots[s], deriveEntityComponents),
        apply: t => applyInputs(world, scene, frames[t]),
        step: () => world.step(),
        ringSnapshot: () => {
            ring.push(snapshotWorld(world));
            while (ring.length > ROLLBACK_HISTORY_CAPACITY) ring.shift();
        },
        // (Its snapshots are new objects each time: a full ring is all there is to fill.)
        ringSlot: s => { ring[s] = snapshotWorld(world); },
        ringStart: () => {},
        display: () => {},
        trace: tick => JSON.stringify(traceLine(world, tick)),
    };
    adapter.snapshot(SLOT_GENESIS);
    return adapter;
}

/**
 * Cross-check of the protocol's TS rollback figure against the real driver:
 * time RollbackSimulation.rollbackTo(p) (restore + K x (applyInputs + step +
 * snapshot), the engine's own loop) at each of the protocol's points, the
 * driver sitting at p + K. Run on a fresh world. Returns every single-rep
 * sample (µs).
 */
export async function rollbackSimulationCheck(scene, frames, mode, seed, k, points, repsPerPoint, now) {
    const { world } = await buildSceneWorld(scene, mode, [], seededGameData(seed, scene));
    const frame0 = world.resources.get(TimeResource).frame;
    const sim = new RollbackSimulation(world, {
        applyInputs: (w, f) => applyInputs(w, scene, f),
        complete: deriveEntityComponents,
        capacity: ROLLBACK_HISTORY_CAPACITY,
    });
    for (let t = 0; t < frames.length; t++) sim.setInputs(frame0 + t + 1, frames[t]);
    const samples = [];
    for (const point of points) {
        while (sim.tick < frame0 + point + k) sim.step();
        for (let r = 0; r < repsPerPoint; r++) {
            const t0 = now();
            if (!sim.rollbackTo(frame0 + point)) throw new Error('rollbackTo failed');
            samples.push((now() - t0) * 1000);
        }
    }
    return samples;
}
