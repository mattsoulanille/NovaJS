/**
 * Target-scale benchmark: 50 ships + 5,000 projectiles + 100 beams.
 *
 * Measures every critical hot path:
 *  - Simulation tick (host.step(1), including rollback ring snapshot)
 *  - Bridge delta/frame encoding (host.snapshot())
 *  - 5-tick rollback (rollbackTo + resimulation)
 *  - World state hashing (hashWorld)
 *  - Wire snapshot + Avro encode + gzip compression (bytes & ms)
 *  - Display frame apply (headless displayWorld if --display)
 *
 * Usage (from packages/nova, after `npm run build`):
 *   node scripts/scale_benchmark.mjs [--ships 50] [--projectiles 5000] [--beams 100]
 *       [--steps 60] [--warmup 20] [--systems] [--json]
 */
import fs from 'fs';
import path from 'path';
import zlib from 'zlib';
import { performance, PerformanceObserver } from 'perf_hooks';
import { NovaParse } from 'novaparse';
import { MovementStateComponent } from 'nova_ecs/plugins/movement_plugin';
import { MultiplayerData } from 'nova_ecs/plugins/multiplayer_plugin';
import { hashWorld, fnv1a } from 'nova_ecs/plugins/world_hash';
import { restoreWorld, snapshotWorld, wireSnapshotWorld } from 'nova_ecs/plugins/snapshot_plugin';
import { Angle } from 'nova_ecs/datatypes/angle';
import { Position } from 'nova_ecs/datatypes/position';
import { Vector } from 'nova_ecs/datatypes/vector';
import { GameDataAggregator } from '../dist/src/server/parsing/game_data_aggregator.js';
import { FilesystemData } from '../dist/src/server/parsing/filesystem_data.js';
import { completeEntity, loadWeaponsGameData } from '../dist/src/nova_plugin/spawn/entity_data_loader.js';
import { makeNpc } from '../dist/src/nova_plugin/npc/npc_plugin.js';
import { makeSystem } from '../dist/src/nova_plugin/make_system.js';
import { GovtComponent } from '../dist/src/nova_plugin/core/govt_component.js';
import { ProjectileDataComponent } from '../dist/src/nova_plugin/core/projectile_data.js';
import { BeamDataComponent } from '../dist/src/nova_plugin/combat/beam_plugin.js';
import { applyRoomRules, DEFAULT_ROOM_RULES } from '../dist/src/nova_plugin/core/room_rules.js';
import { ENGINE_LIMITS } from '../dist/src/nova_plugin/core/engine_limits.js';
import { WeaponEntries } from '../dist/src/nova_plugin/combat/fire_weapon_plugin.js';
import { SimulationBridgeHost } from '../dist/src/communication/simulation_bridge_host.js';
import { liveWireCodec, RollbackEnvelopeType } from '../dist/src/communication/wire_schemas.js';
import { RoomMessage } from '../dist/src/communication/multi_room_communicator.js';
import { CommunicatorMessage } from '../dist/src/communication/communicator_message.js';
import { SocketMessage } from '../dist/src/communication/socket_message.js';

const args = process.argv.slice(2);
function argValue(name, fallback) {
    const i = args.indexOf(name);
    return i >= 0 && args[i + 1] !== undefined ? args[i + 1] : fallback;
}

const SHIPS = Number(argValue('--ships', '50'));
const TARGET_PROJECTILES = Number(argValue('--projectiles', '5000'));
const TARGET_BEAMS = Number(argValue('--beams', '100'));
const STEPS = Number(argValue('--steps', '40'));
const WARMUP = Number(argValue('--warmup', '15'));
const PER_SYSTEM = args.includes('--systems');
const JSON_OUT = args.includes('--json');

// Temporarily lift caps in-process to benchmark the 5k projectile / 100 beam target.
ENGINE_LIMITS.novajs.shots.soft = Math.max(ENGINE_LIMITS.novajs.shots.soft, TARGET_PROJECTILES + 500);
ENGINE_LIMITS.novajs.shots.hard = Math.max(ENGINE_LIMITS.novajs.shots.hard, TARGET_PROJECTILES + 1000);
ENGINE_LIMITS.novajs.beams.soft = Math.max(ENGINE_LIMITS.novajs.beams.soft, TARGET_BEAMS + 100);
ENGINE_LIMITS.novajs.beams.hard = Math.max(ENGINE_LIMITS.novajs.beams.hard, TARGET_BEAMS + 200);

const packageRoot = process.cwd();

function makeGameData() {
    const root = path.join(packageRoot, 'test_fixtures', 'synthetic');
    const novaParse = new NovaParse(root, false, {
        novaFiles: 'Nova Files',
        novaPlugins: 'Plug-ins',
    });
    novaParse.resourceNotFoundFunction = () => { };
    const aggregator = new GameDataAggregator([
        new FilesystemData(path.join(packageRoot, 'objects')),
        novaParse,
    ], () => { });
    aggregator.getSettings = async (file) => JSON.parse(
        await fs.promises.readFile(path.join(packageRoot, 'settings', file), 'utf8'));
    return aggregator;
}

function lcg(seed) {
    let state = seed >>> 0;
    return () => {
        state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
        return state / 4294967296;
    };
}

function summarize(samples) {
    const sorted = [...samples].sort((a, b) => a - b);
    const total = samples.reduce((a, b) => a + b, 0);
    const q = (p) => sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))];
    return {
        meanMs: +(total / samples.length).toFixed(3),
        p50Ms: +q(0.5).toFixed(3),
        p95Ms: +q(0.95).toFixed(3),
        maxMs: +sorted[sorted.length - 1].toFixed(3),
    };
}

function instrumentSystems(world) {
    const totals = new Map();
    const stack = [];
    for (const system of world.systems) {
        const step = system.step;
        const name = system.name;
        system.step = function (...stepArgs) {
            const start = performance.now();
            stack.push(0);
            try {
                return step.apply(this, stepArgs);
            } finally {
                const elapsed = performance.now() - start;
                const children = stack.pop();
                if (stack.length) {
                    stack[stack.length - 1] += elapsed;
                }
                const entry = totals.get(name) ?? { self: 0, calls: 0 };
                entry.self += elapsed - children;
                entry.calls++;
                totals.set(name, entry);
            }
        };
    }
    return totals;
}

async function main() {
    const gameData = makeGameData();
    const boltId = 'nova:128';     // Pulse Blaster (unguided)
    const missileId = 'nova:129';  // Harrier Missile (guided + prox fuse)
    const beamId = 'nova:136';     // Wide Lance (beam)
    const pdId = 'nova:132';       // Flak Point Defense

    // Patch shot durations in-memory so projectiles/beams stay alive long enough to sustain 5k / 100
    const boltData = await gameData.data.Weapon.get(boltId);
    boltData.shotDuration = 6000;
    const missileData = await gameData.data.Weapon.get(missileId);
    missileData.shotDuration = 10000;
    missileData.seeker = { ...missileData.seeker, decoyedByAsteroids: true };
    const beamData = await gameData.data.Weapon.get(beamId);
    beamData.shotDuration = 3000;
    await gameData.data.Weapon.get(pdId);

    const world = await makeSystem('nova:130', gameData, 'worker');
    applyRoomRules(world, { ...DEFAULT_ROOM_RULES, limits: 'novajs' });

    const shipIds = ['nova:129', 'nova:130'];
    const govts = ['nova:128', 'nova:129'];
    const factions = [[], []];

    for (let i = 0; i < SHIPS; i++) {
        const side = i % 2;
        const shipId = shipIds[Math.floor(i / 2) % shipIds.length];
        const shipData = await gameData.data.Ship.get(shipId);
        const npc = makeNpc(shipData);
        npc.components.set(MultiplayerData, { owner: 'server' });
        npc.components.set(GovtComponent, { id: govts[side] });
        await completeEntity(world, npc);
        const angle = (i / SHIPS) * Math.PI * 2;
        const radius = 500 + (i % 5) * 180;
        npc.components.set(MovementStateComponent, {
            position: new Position(Math.cos(angle) * radius, Math.sin(angle) * radius),
            velocity: new Vector(0, 0),
            rotation: new Angle(angle + Math.PI),
            accelerating: 0,
            turning: 0,
            turnBack: false,
        });
        const uuid = `ship-${i}`;
        world.entities.set(uuid, npc);
        factions[side].push(uuid);
    }

    const host = new SimulationBridgeHost(world, gameData);
    await loadWeaponsGameData(world, [boltId, missileId, beamId, pdId]);
    const weaponEntries = world.resources.get(WeaponEntries);
    const bolt = weaponEntries.getCached(boltId);
    const missile = weaponEntries.getCached(missileId);
    const beam = weaponEntries.getCached(beamId);
    const pd = weaponEntries.getCached(pdId);
    const random = lcg(424242);

    function countLive() {
        let proj = 0, beams = 0;
        for (const [, entity] of world.entities) {
            if (entity.components.has(ProjectileDataComponent)) proj++;
            else if (entity.components.has(BeamDataComponent)) beams++;
        }
        return { proj, beams };
    }

    function pick(list) {
        for (let tries = 0; tries < 8; tries++) {
            const u = list[Math.floor(random() * list.length)];
            if (world.entities.has(u)) return u;
        }
        return list.find(u => world.entities.has(u));
    }

    function topUp(maxProjPerTick, maxBeamsPerTick) {
        const { proj, beams } = countLive();
        const needProj = Math.min(maxProjPerTick, Math.max(0, TARGET_PROJECTILES - proj));
        for (let i = 0; i < needProj; i++) {
            const side = i & 1;
            const shooter = pick(factions[side]);
            const target = pick(factions[1 - side]);
            if (!shooter || !target) break;
            // 70% unguided bolts, 30% guided missiles (realistic heavy fleet battle)
            if (i % 10 < 3) {
                missile.fireFromEntity(shooter, true, target);
            } else {
                bolt.fireFromEntity(shooter, true, target);
            }
        }
        const needBeams = Math.min(maxBeamsPerTick, Math.max(0, TARGET_BEAMS - beams));
        for (let i = 0; i < needBeams; i++) {
            const side = i & 1;
            const shooter = pick(factions[side]);
            const target = pick(factions[1 - side]);
            if (!shooter || !target) break;
            beam.fireFromEntity(shooter, true, target);
        }
        // Fire PD from 10 ships
        for (let i = 0; i < Math.min(10, factions[0].length); i++) {
            const u = factions[i & 1][i >> 1];
            if (u && world.entities.has(u)) {
                pd.fireFromEntity(u);
            }
        }
    }

    // Ramp up to target entity counts during warmup
    const rampProjPerTick = Math.ceil(TARGET_PROJECTILES / Math.max(1, WARMUP - 3));
    const rampBeamsPerTick = Math.ceil(TARGET_BEAMS / Math.max(1, WARMUP - 3));
    for (let i = 0; i < WARMUP; i++) {
        topUp(rampProjPerTick, rampBeamsPerTick);
        host.step(1);
        host.snapshot();
    }

    let gcCount = 0, gcMs = 0;
    const observer = new PerformanceObserver(list => {
        for (const entry of list.getEntries()) {
            gcCount++;
            gcMs += entry.duration;
        }
    });
    observer.observe({ type: 'gc' });

    const systemTotals = PER_SYSTEM ? instrumentSystems(world) : undefined;
    const stepMs = [];
    const frameMs = [];
    const projCounts = [];
    const beamCounts = [];

    for (let i = 0; i < STEPS; i++) {
        topUp(400, 30);
        const t0 = performance.now();
        host.step(1);
        const t1 = performance.now();
        host.snapshot();
        const t2 = performance.now();
        stepMs.push(t1 - t0);
        frameMs.push(t2 - t1);
        const c = countLive();
        projCounts.push(c.proj);
        beamCounts.push(c.beams);
    }

    // Measure hashWorld
    const h0 = performance.now();
    const hashResult = hashWorld(world);
    const hashMs = +(performance.now() - h0).toFixed(3);

    // Measure snapshotWorld + restoreWorld + 5-tick rollback
    const s0 = performance.now();
    const memSnap = snapshotWorld(world);
    const snapMemMs = +(performance.now() - s0).toFixed(3);

    const rs0 = performance.now();
    restoreWorld(world, memSnap);
    const restoreMemMs = +(performance.now() - rs0).toFixed(3);

    let rollbackMs = null;
    if (host.rollback && host.rollback.tick >= 5) {
        const r0 = performance.now();
        host.rollback.rollbackTo(host.rollback.tick - 5);
        rollbackMs = +(performance.now() - r0).toFixed(3);
    }

    // Measure wireSnapshotWorld + Avro catchUp encode + gzip
    const w0 = performance.now();
    const wireSnap = wireSnapshotWorld(world);
    const wireSnapMs = +(performance.now() - w0).toFixed(3);

    const codec = liveWireCodec();
    const catchUpMsg = SocketMessage.encode({
        message: CommunicatorMessage.encode({
            type: 1,
            source: 'server',
            destination: 'client-1',
            message: RoomMessage.encode({
                room: 'nova:130',
                message: RollbackEnvelopeType.encode({
                    rollback: {
                        kind: 'catchUp',
                        tick: host.rollback?.currentTick ?? 0,
                        baseline: { tick: host.rollback?.currentTick ?? 0, snapshot: wireSnap },
                        records: [],
                    },
                }),
            }),
        }),
    });
    const a0 = performance.now();
    const avroBytes = codec.encode(catchUpMsg);
    const avroMs = +(performance.now() - a0).toFixed(3);
    const g0 = performance.now();
    const gzipBytes = zlib.gzipSync(avroBytes, { level: 1 });
    const gzipMs = +(performance.now() - g0).toFixed(3);

    await new Promise(resolve => setTimeout(resolve, 30));
    observer.disconnect();

    const stats = {
        ships: SHIPS,
        meanProjectiles: Math.round(projCounts.reduce((a, b) => a + b, 0) / projCounts.length),
        meanBeams: Math.round(beamCounts.reduce((a, b) => a + b, 0) / beamCounts.length),
        totalEntities: world.entities.size,
        step: summarize(stepMs),
        snapshot: summarize(frameMs),
        totalTickMeanMs: +(stepMs.reduce((a, b) => a + b, 0) / STEPS + frameMs.reduce((a, b) => a + b, 0) / STEPS).toFixed(3),
        hashMs,
        snapMemMs,
        restoreMemMs,
        rollback5TickMs: rollbackMs,
        wireSnapshotMs: wireSnapMs,
        avroEncodeMs: avroMs,
        avroBytes: avroBytes.byteLength,
        gzipMs,
        gzipBytes: gzipBytes.byteLength,
        gcCount,
        gcMs: +gcMs.toFixed(1),
        endHash: hashResult.hash,
    };

    if (systemTotals) {
        stats.systems = [...systemTotals]
            .sort((p, q) => q[1].self - p[1].self)
            .slice(0, 20)
            .map(([name, { self, calls }]) => ({
                name,
                msPerTick: +(self / STEPS).toFixed(3),
                callsPerTick: +(calls / STEPS).toFixed(1),
            }));
    }

    if (JSON_OUT) {
        console.log(JSON.stringify(stats, null, 2));
        return;
    }

    console.log(`=== Scale Benchmark (${stats.ships} ships, mean ${stats.meanProjectiles} proj, mean ${stats.meanBeams} beams, ${stats.totalEntities} entities) ===`);
    console.log(`  host.step(1):    mean=${stats.step.meanMs}ms  p50=${stats.step.p50Ms}ms  p95=${stats.step.p95Ms}ms  max=${stats.step.maxMs}ms`);
    console.log(`  host.snapshot(): mean=${stats.snapshot.meanMs}ms  p50=${stats.snapshot.p50Ms}ms  p95=${stats.snapshot.p95Ms}ms  max=${stats.snapshot.maxMs}ms`);
    console.log(`  total/tick:      mean=${stats.totalTickMeanMs}ms  (GC: ${stats.gcCount} runs, ${stats.gcMs}ms)`);
    console.log(`  hashWorld():     ${stats.hashMs}ms | snapshotWorld: ${stats.snapMemMs}ms | restoreWorld: ${stats.restoreMemMs}ms`);
    console.log(`  rollback (5t):   ${stats.rollback5TickMs}ms`);
    console.log(`  wireSnapshot:    ${stats.wireSnapshotMs}ms | Avro: ${(stats.avroBytes / 1024).toFixed(1)} KiB (${stats.avroEncodeMs}ms) | gzip-1: ${(stats.gzipBytes / 1024).toFixed(1)} KiB (${stats.gzipMs}ms)`);
    if (stats.systems) {
        console.log('  Top systems (ms/tick, calls/tick):');
        for (const { name, msPerTick, callsPerTick } of stats.systems) {
            console.log(`    ${msPerTick.toFixed(3).padStart(8)}  ${String(callsPerTick).padStart(7)}  ${name}`);
        }
    }
}

await main();
