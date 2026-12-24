/**
 * Rollbacks of the WHOLE simulation in a fight: `--ships` warships of two
 * sides (their real AI, weapons, bays, missiles; asteroids and all), stepped
 * by the RollbackSimulation the browser's worker uses, with its ring.
 *
 * Times, in ms: forward play (step + snapshot) and its parts; and a rollback
 * of K ticks (restore, then K x inputs + step + snapshot) and its parts, for
 * each `--depths`. Each rollback restores K ticks back on the one timeline,
 * as the live game's do: a restore costs more the more has changed since.
 *
 * With `--ai` the ships are warships with the traffic's own brain (NpcComponent:
 * they take aggressors, defend their allies, steer and hold their fire)
 * rather than the old ones that only shoot at whoever they last chose.
 * `--wings` also makes every third pair of ships leaders, with the others in
 * formation on them, and every second leader an interceptor (AI 4);
 * `--player` marks the first ship as a player's.
 *
 * With `--trace FILE` it times nothing, and writes the simulation hash (and
 * the entities' order) of every tick stepped, resimulated ones included,
 * with inputs that differ on the resimulation, for `--seed`. Two builds that
 * behave alike write the same file.
 *
 * Usage (from packages/nova of a built tree):
 *   node --expose-gc scripts/rollback_benchmark.mjs [--data synthetic|real]
 *       [--ships 50] [--no-traffic] [--ai [--wings] [--player]] [--warmup 400] [--samples 12] [--depths 8,60] [--json]
 *   node scripts/rollback_benchmark.mjs --trace FILE [--seed 1] [--ticks 600]
 * To compare two builds, `rollback_compare.mjs`.
 */
import fs from 'fs';
import path from 'path';
import { performance, PerformanceObserver } from 'perf_hooks';
import { NovaParse } from 'novaparse';
import { MovementStateComponent } from 'nova_ecs/plugins/movement_plugin';
import { MultiplayerData } from 'nova_ecs/plugins/multiplayer_plugin';
import { Random } from 'nova_ecs/plugins/random_plugin';
import { RollbackSimulation } from 'nova_ecs/plugins/rollback_plugin';
import { fnv1a } from 'nova_ecs/plugins/world_hash';
import { Angle } from 'nova_ecs/datatypes/angle';
import { Position } from 'nova_ecs/datatypes/position';
import { Vector } from 'nova_ecs/datatypes/vector';
import { GameDataAggregator } from '../dist/src/server/parsing/game_data_aggregator.js';
import { FilesystemData } from '../dist/src/server/parsing/filesystem_data.js';
import { ROLLBACK_HISTORY_CAPACITY } from '../dist/src/communication/simulation_bridge_host.js';
import { WeaponEntries } from '../dist/src/nova_plugin/combat/index.js';
import { deriveEntityComponents, GovtComponent } from '../dist/src/nova_plugin/core/index.js';
import { makeSystem } from '../dist/src/nova_plugin/make_system.js';
import { FormationComponent, makeNpc } from '../dist/src/nova_plugin/npc/index.js';
import { ControlledByComponent } from '../dist/src/nova_plugin/player/index.js';
import { ArmorComponent, FiringGroupComponent, ShieldComponent, ShipComponent } from '../dist/src/nova_plugin/ship/index.js';
import { hashSimulationState } from '../dist/src/nova_plugin/simulation_digest.js';
import { completeEntity, makeNpcShip } from '../dist/src/nova_plugin/spawn/index.js';

const args = process.argv.slice(2);
function argValue(name, fallback) {
    const i = args.indexOf(name);
    return i >= 0 && args[i + 1] !== undefined ? args[i + 1] : fallback;
}
const DATA = argValue('--data', 'synthetic');
const PRESETS = {
    synthetic: {
        system: 'nova:130', govts: ['nova:128', 'nova:129'],
        ships: ['nova:129', 'nova:130'], missile: 'nova:129',
    },
    real: {
        system: 'nova:130', govts: ['nova:128', 'nova:129'],
        ships: ['nova:164', 'nova:150', 'nova:141'], missile: 'nova:135',
    },
};
const preset = PRESETS[DATA];
const SHIPS = Number(argValue('--ships', '50'));
const WARMUP = Number(argValue('--warmup', '400'));
const SAMPLES = Number(argValue('--samples', '12'));
const DEPTHS = argValue('--depths', '8,60').split(',').map(Number);
const SEED = Number(argValue('--seed', '1'));
const TICKS = Number(argValue('--ticks', '600'));
const TRACE = argValue('--trace');
const WINGS = args.includes('--wings');
const AI = WINGS || args.includes('--ai');

function makeGameData() {
    const root = DATA === 'real' ? path.resolve('Nova_Data')
        : path.resolve('test_fixtures', 'synthetic');
    const novaParse = new NovaParse(root, false,
        { novaFiles: 'Nova Files', novaPlugins: 'Plug-ins' });
    novaParse.resourceNotFoundFunction = () => { };
    const aggregator = new GameDataAggregator(
        [new FilesystemData(path.resolve('objects')), novaParse], () => { });
    aggregator.getSettings = async file => JSON.parse(
        await fs.promises.readFile(path.resolve('settings', file), 'utf8'));
    return aggregator;
}

const gameData = makeGameData();
await gameData.data.Weapon.get(preset.missile);
const world = await makeSystem(preset.system, gameData, 'worker',
    { npcs: !args.includes('--no-traffic') });
const fleet = [];
for (let i = 0; i < SHIPS; i++) {
    const shipData = await gameData.data.Ship.get(
        preset.ships[(i >> 1) % preset.ships.length]);
    const position = new Position((i % 10) * 180 - 900,
        Math.floor(i / 10) * 180 - 900);
    // The leader's index, with wings: the first of three ships of a side.
    const leader = i - (i % 6 & ~1);
    let npc;
    if (AI) {
        npc = makeNpcShip(shipData, WINGS && leader % 12 >= 6 ? 4 : 3,
            preset.govts[i % 2], position, new Angle(0), new Vector(0, 0));
        if (WINGS) {
            npc.components.set(FiringGroupComponent, { group: `fleet-${leader}` });
            if (leader !== i) {
                npc.components.set(FormationComponent, {
                    leader: `fleet-${leader}`, slot: ((i - leader) >> 1) - 1,
                });
            }
        }
    } else {
        npc = makeNpc(shipData);
        npc.components.set(GovtComponent, { id: preset.govts[i % 2] });
    }
    npc.components.set(MultiplayerData, { owner: 'server' });
    if (i === 0 && args.includes('--player')) {
        npc.components.set(ControlledByComponent, { peerId: 'pilot' });
    }
    await completeEntity(world, npc);
    npc.components.set(MovementStateComponent, {
        position, velocity: new Vector(0, 0), rotation: new Angle(0),
        accelerating: 0, turning: 0, turnBack: false,
    });
    world.entities.set(`fleet-${i}`, npc);
    fleet.push(`fleet-${i}`);
}
const weaponEntries = world.resources.get(WeaponEntries);
await weaponEntries.get(preset.missile);

/**
 * A tick's input: a few missiles, and (`mend`) the fleet's shields and armor
 * full again now and then, so that the fight goes on with as many ships.
 */
function applyInputs(world, { seed, mend }) {
    const random = new Random(seed);
    for (let i = random.below(3); i > 0; i--) {
        const from = random.below(SHIPS);
        const to = random.below(SHIPS);
        if ((from ^ to) & 1 && world.entities.has(fleet[from])
            && world.entities.has(fleet[to])) {
            weaponEntries.getCached(preset.missile)
                .fireFromEntity(fleet[from], true, fleet[to]);
        }
    }
    if (mend) {
        for (const uuid of fleet) {
            const components = world.entities.get(uuid)?.components;
            for (const component of [ShieldComponent, ArmorComponent]) {
                const stat = components?.get(component);
                if (stat) {
                    stat.current = stat.max;
                }
            }
        }
    }
}
const inputRandom = new Random(SEED);
const makeInput = tick => ({
    seed: inputRandom.below(1 << 30), mend: !TRACE && tick % 5 === 0,
});
const yieldTask = () => new Promise(resolve => setImmediate(resolve));

if (TRACE) {
    const lines = [];
    const rollback = new RollbackSimulation(world, {
        applyInputs, complete: deriveEntityComponents,
        capacity: ROLLBACK_HISTORY_CAPACITY,
        onStep: tick => lines.push(`${tick} ${hashSimulationState(world).hash} `
            + fnv1a([...world.entities.keys()].join()).toString(16)),
    });
    const random = new Random(SEED + 1000);
    let rollbacks = 0;
    for (let tick = 1; tick <= TICKS; tick++) {
        rollback.setInputs(tick, makeInput(tick));
        rollback.step();
        if (tick % 10 === 0) {
            await yieldTask();
        }
        if (random.next() < 0.06) {
            const depth = 1 + random.below(random.next() < 0.1 ? 90 : 12);
            const to = Math.max(rollback.earliestTick, tick - depth);
            for (let at = to + 1; at <= tick; at++) {
                if (random.next() < 0.3) {
                    rollback.setInputs(at, makeInput(at));
                }
            }
            lines.push(`rollback ${tick} to ${to}`);
            rollback.rollbackTo(to);
            rollbacks++;
        }
    }
    fs.writeFileSync(TRACE, lines.join('\n') + '\n');
    console.log(`${lines.length - rollbacks} ticks, ${rollbacks} rollbacks, `
        + `${world.entities.size} entities: ${fnv1a(lines.join('\n')).toString(16)}`);
    process.exit(0);
}

let gcMs = 0;
const observer = new PerformanceObserver(list => {
    for (const entry of list.getEntries()) {
        gcMs += entry.duration;
    }
});
observer.observe({ type: 'gc' });

// (An own property: every caller's step() goes through it.)
let stepMs = 0;
const worldStep = world.step.bind(world);
world.step = () => {
    const start = performance.now();
    worldStep();
    stepMs += performance.now() - start;
};
let restoredAt;
const rollback = new RollbackSimulation(world, {
    applyInputs, complete: deriveEntityComponents,
    capacity: ROLLBACK_HISTORY_CAPACITY,
    beforeStep: () => { restoredAt ??= performance.now(); },
});
function forward(ticks) {
    for (let i = 0; i < ticks; i++) {
        rollback.setInputs(rollback.tick + 1, makeInput(rollback.tick + 1));
        rollback.step();
    }
}
for (let i = 0; i < WARMUP; i += 10) {
    forward(10);
    await yieldTask();
}

const median = list => [...list].sort((a, b) => a - b)[list.length >> 1];
const samples = { forward: [], forwardStep: [], forwardSnapshot: [] };
const gc = { forward: 0, rollback: 0 };
const total = { forward: 0, rollback: 0 };
const counts = [];
for (const k of DEPTHS) {
    for (const part of ['rollback', 'restore', 'step', 'snapshot']) {
        samples[`${part}${k}`] = [];
    }
}
async function settleGc(kind) {
    await yieldTask();
    await yieldTask();
    gc[kind] += gcMs;
    gcMs = 0;
}
await settleGc('forward');
gc.forward = 0;
const FORWARD = 20;
// (So many, not so long: every build then does the same work.)
for (let sample = 0; sample < SAMPLES; sample++) {
    stepMs = 0;
    let start = performance.now();
    forward(FORWARD);
    let ms = performance.now() - start;
    samples.forward.push(ms / FORWARD);
    samples.forwardStep.push(stepMs / FORWARD);
    samples.forwardSnapshot.push((ms - stepMs) / FORWARD);
    total.forward += ms;
    await settleGc('forward');
    counts.push([world.entities.size, [...world.entities.values()].filter(
        ({ components }) => components.has(ShipComponent)).length]);

    for (const k of DEPTHS) {
        // Shallow rollbacks are quick: more of them, for a steadier median.
        for (let n = Math.max(1, Math.round(30 / k)); n > 0; n--) {
            stepMs = 0;
            restoredAt = undefined;
            start = performance.now();
            rollback.rollbackTo(rollback.tick - k);
            ms = performance.now() - start;
            const restore = restoredAt - start;
            samples[`rollback${k}`].push(ms);
            samples[`restore${k}`].push(restore);
            samples[`step${k}`].push(stepMs / k);
            samples[`snapshot${k}`].push((ms - restore - stepMs) / k);
            total.rollback += ms;
        }
    }
    await settleGc('rollback');
}
observer.disconnect();

const result = Object.fromEntries(Object.entries(samples).map(
    ([name, list]) => [name, +median(list).toFixed(4)]));
result.forwardGc = +(100 * gc.forward / total.forward).toFixed(1);
result.rollbackGc = +(100 * gc.rollback / total.rollback).toFixed(1);
const mean = i => Math.round(counts.reduce((a, c) => a + c[i], 0) / counts.length);
result.entities = mean(0);
result.shipsAlive = mean(1);
if (globalThis.gc) {
    // What the full ring retains.
    while (rollback.tick - rollback.earliestTick < ROLLBACK_HISTORY_CAPACITY - 1) {
        forward(10);
        await yieldTask();
    }
    globalThis.gc();
    result.heapMiB = +((process.memoryUsage().heapUsed
        + process.memoryUsage().arrayBuffers) / 2 ** 20).toFixed(1);
}
if (args.includes('--json')) {
    console.log(JSON.stringify(result));
} else {
    console.table(result);
}
process.exit(0);
