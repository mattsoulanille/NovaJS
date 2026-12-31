// The encounters stage's part of the scene harness (track C): the bundle's
// `encounters` section (sim::systems::encounters::load). Harness code only;
// it reads the engine's own objects and changes no engine behaviour.
import './own_checkout.mjs';
import { AsteroidFieldComponent, makeAsteroid } from 'nova/dist/src/nova_plugin/combat/asteroid_plugin.js';
import { AnimationComponent, AsteroidComponent, DebrisComponent } from 'nova/dist/src/nova_plugin/core/index.js';
import { DamagedEvent } from 'nova/dist/src/nova_plugin/ship/death_plugin.js';
import { MovementStateComponent } from 'nova_ecs/plugins/movement_plugin';
import { HitboxHullComponent } from 'nova/dist/src/nova_plugin/core/collisions_plugin.js';
import { animationRef } from 'nova/dist/src/nova_plugin/core/game_data_ref.js';
import { ImmuneToPlayerComponent } from 'nova/dist/src/nova_plugin/ship/immune_to_player.js';
import { StellarDefenderComponent } from 'nova/dist/src/nova_plugin/ship/stellar_defender.js';
import { FiringGroupComponent } from 'nova/dist/src/nova_plugin/ship/firing_group.js';
import { TargetComponent } from 'nova/dist/src/nova_plugin/ship/target_component.js';
import { NpcComponent } from 'nova/dist/src/nova_plugin/npc/npc_component.js';
import { SystemHoldComponent } from 'nova/dist/src/nova_plugin/npc/system_hold.js';
import { DefenseFleetsResource } from 'nova/dist/src/nova_plugin/spawn/defense_fleet_system.js'; // player-track hook
import { DefenseFleetComponent } from 'nova/dist/src/nova_plugin/travel/defense_fleet.js';
import { stageFleetSpawn, buildNpcSpawnTables, NpcSpawnerComponent }
    from 'nova/dist/src/nova_plugin/spawn/npc_spawn_plugin.js';
import { REINFORCEMENTS_UUID, ReinforcementCallComponent, ReinforcementFleetResource } from 'nova/dist/src/nova_plugin/spawn/reinforcements.js';
import { classifySpawnTest, spawnTableBits } from 'nova/dist/src/nova_plugin/spawn/spawn_bits.js';
import { Random, RandomResource } from 'nova_ecs/plugins/random_plugin';
import { Position } from 'nova_ecs/datatypes/position';
import { Vector } from 'nova_ecs/datatypes/vector';

/** Trace kinds whose entities the bundle lists as `statics` (world
 * entities), not as genesis entities. */
export const WORLD_TRACE_KINDS = new Set(['asteroid', 'debris']);

/** The picture of a box adrift, as the wire has it: {owner, id}, by which the engine knows its röid. */
export const debrisPicture = (world, entity) => animationRef(world, entity.components.get(AnimationComponent));

/** Every röid the world can hold: the field's types and the live rocks',
 * closed over fragments (genesis stages the same closure). */
async function asteroidsBundle(world, gameData) {
    const queue = [];
    for (const [, entity] of world.entities) {
        queue.push(...entity.components.get(AsteroidFieldComponent)?.types ?? []);
        const rock = entity.components.get(AsteroidComponent);
        if (rock) queue.push(rock.id);
        // (Of a box adrift the röid itself may be gone, and be none of the field's.)
        if (entity.components.has(DebrisComponent)) queue.push(debrisPicture(world, entity).id);
    }
    const out = {};
    while (queue.length) {
        const id = queue.pop();
        if (id in out) continue;
        const data = gameData.data.Asteroid.getCached(id);
        if (!data) throw new Error(`röid ${id} is not staged`);
        // The collision radius, from the rock the engine itself makes.
        const rock = makeAsteroid(gameData, data, new Random(0), new Position(0, 0), new Vector(0, 0));
        const [circle, ...more] = rock.components.get(HitboxHullComponent).shapes;
        if (more.length || typeof circle.r !== 'number') throw new Error(`röid ${id}: not a circle`);
        out[id] = {
            name: data.name, strength: data.strength, frameRate: data.frameRate, mass: data.mass,
            radius: circle.r, fragments: [...data.fragments], fragmentCount: data.fragmentCount,
            yieldType: data.yieldType, yieldQuantity: data.yieldQuantity,
            animationRef: animationRef(world, data.animation),
            debrisRef: data.debrisAnimation ? animationRef(world, data.debrisAnimation) : null,
            explosion: data.explosion, particles: { ...data.particles },
        };
        queue.push(...data.fragments);
    }
    return out;
}

/**
 * The encounters stage's options on an NPC spec:
 *   mode, target, nextDecision   NpcState / TargetComponent, set before the
 *                                genesis step
 *   hold: 'reinforcement' | 'defense' | 'shipOffer'   SystemHoldComponent
 *   defends: planet uuid         StellarDefenderComponent
 *   defendsFrom: ship uuid       ... its `player`, the ship it fights (any ship's
 *                                uuid: no ControlledBy ship exists here)
 *   immuneToPlayer: true         ImmuneToPlayerComponent
 *   leads: true                  a fleet lead (its own FiringGroup)
 */
export function applyEncountersNpc(npc, n) {
    const c = npc.components;
    const state = c.get(NpcComponent);
    if (n.mode !== undefined) state.mode = n.mode;
    if (n.nextDecision !== undefined) state.nextDecision = n.nextDecision;
    if (n.target !== undefined) c.set(TargetComponent, { target: n.target });
    if (n.hold !== undefined) c.set(SystemHoldComponent, { reason: n.hold });
    if (n.defends !== undefined) {
        c.set(StellarDefenderComponent, { planet: n.defends,
            ...(n.defendsFrom !== undefined ? { player: n.defendsFrom } : {}) });
    }
    if (n.immuneToPlayer) c.set(ImmuneToPlayerComponent, undefined);
    if (n.leads) c.set(FiringGroupComponent, { group: n.uuid });
}

/** `scene.defenseFleets`: {planetUuid: {launched, nextLaunch, demanders?}}, a
 * defence fleet that is out (DefenseFleetComponent; `demanders`: players'
 * uuids, sorted; by default nobody demands).
 * `scene.reinforcementCall`: {arriveAt?, caller?, victim?, npcCalledAt?}, what the system's
 * ReinforcementCallComponent holds (a system with a fleet).
 * `scene.rngSeed`: the world's Random seeded anew before the genesis step
 * (a scene that needs a rare roll, like a përs's 5% at most).
 * `scene.brokenRocks`: [{x, y}], the first rocks of the field, put there and hit so hard that TS breaks them in the
 * genesis step: their boxes are adrift at the start (makeDebris is private, so TS makes them itself). */
export function applyEncountersScene(world, scene) {
    if (scene.rngSeed !== undefined) {
        world.resources.get(RandomResource).setState(new Random(scene.rngSeed).getState());
    }
    for (const [uuid, { launched, nextLaunch, demanders = [] }] of Object.entries(scene.defenseFleets ?? {})) {
        world.entities.get(uuid).components.set(DefenseFleetComponent, { demanders, launched, nextLaunch });
    }
    if (scene.reinforcementCall) {
        world.entities.get(REINFORCEMENTS_UUID).components.set(ReinforcementCallComponent, scene.reinforcementCall);
    }
    const rocks = [...world.entities].filter(([, e]) => e.components.has(AsteroidComponent));
    for (const [k, { x, y }] of (scene.brokenRocks ?? []).entries()) {
        const [uuid, rock] = rocks[k];
        rock.components.get(MovementStateComponent).position = new Position(x, y);
        world.emit(DamagedEvent, { damage: { shield: 0, armor: 1e6, ionization: 0, knockback: 0, passThroughShield: 0 }, damager: 'nobody' }, [uuid]);
    }
}

/**
 * The spawner options beyond düdes (scene_world.mjs applyTravelScene):
 * entries with `fleet` (a flët id, staged with stageFleetSpawn, or an
 * inline FleetSpawn), `appearOn`, `roamingShare`; `persEntries`
 * (PersSpawnEntry values), `spawnBits`, `avgShips`, `awaitingEntrant`.
 * `tables: sÿst id` takes the engine's own tables for that system
 * (buildNpcSpawnTables) instead of the scene's entries.
 */
export async function stageSpawnerExtras(world, gameData, spawner, entries) {
    const extras = {};
    if (spawner.tables) {
        const id = spawner.tables;
        const built = await buildNpcSpawnTables(world, id, await gameData.data.System.get(id));
        extras.entries = built.entries;
        extras.persEntries = built.persEntries;
    }
    const stageShip = async (id, govt) => {
        // stageShip is private: a flët of the one ship stages the same.
        await stageFleetSpawn(world, { leadShip: id, escorts: [], govt });
    };
    for (const entry of entries) {
        if (typeof entry.fleet === 'string') {
            entry.fleet = await stageFleetSpawn(world, await gameData.data.Fleet.get(entry.fleet));
        } else if (entry.fleet) {
            for (const id of [entry.fleet.leadShip, ...entry.fleet.escorts.map(e => e.id)]) {
                await stageShip(id, entry.fleet.govt);
            }
        }
    }
    if (spawner.persEntries) {
        for (const p of spawner.persEntries) await stageShip(p.ship, p.govt);
        extras.persEntries = spawner.persEntries;
    }
    for (const k of ['spawnBits', 'avgShips', 'awaitingEntrant']) {
        if (spawner[k] !== undefined) extras[k] = spawner[k];
    }
    return extras;
}

/** What gates the spawner's candidates (sim::systems::spawn::SpawnTests): the
 * control bits its tests read, and every test as the engine parses it. */
function spawnGates(spawner) {
    const all = [...spawner.entries.flatMap(e => [e.appearOn, ...e.dude?.ships.map(s => s.appearOn) ?? []]),
        ...(spawner.persEntries ?? []).map(p => p.activeOn)].filter(x => x !== undefined);
    return { readBits: spawnTableBits(spawner), tests: Object.fromEntries(all.map(x => {
        const { kind, value, expression } = classifySpawnTest(x);
        return [x, { kind, value, expression }];
    })) };
}

/** The ships beyond the düdes' that can spawn here: fleet leads (AI type 0:
 * the hull's own), përs that can come, the reinforcement fleet's lead. */
export function spawnTemplateWants(world, spawner, withEscorts) {
    const wants = [];
    // A fleet's lead, then its escorts (escorts stage: sim::systems::spawn
    // refuses a flët that can have one before that).
    const lead = f => {
        wants.push({ id: f.leadShip, govt: f.govt, aiType: 0 });
        if (withEscorts) for (const { id } of f.escorts) wants.push({ id, govt: f.govt, aiType: 0 });
    };
    if (spawner) {
        for (const { fleet } of spawner.entries) if (fleet) lead(fleet);
        for (const p of spawner.persEntries ?? []) {
            if (p.chance > 0 || p.evenShare) wants.push({ id: p.ship, govt: p.govt, aiType: p.aiType });
        }
    }
    for (const { dude } of world.resources.get(DefenseFleetsResource)?.values() ?? []) { // player-track hook
        for (const { id } of dude.ships) wants.push({ id, govt: dude.govt, aiType: dude.aiType });
    }
    const reinforcements = world.resources.get(ReinforcementFleetResource);
    if (reinforcements) lead(reinforcements.fleet);
    return wants;
}

export async function encountersBundle(world, gameData) {
    const spawner = world.entities.get('npc spawner')?.components.get(NpcSpawnerComponent);
    const r = world.resources.get(ReinforcementFleetResource);
    return {
        asteroids: await asteroidsBundle(world, gameData),
        ...(spawner ? { spawn: spawnGates(spawner) } : {}),
        ...(r ? { reinforcements: { fleet: r.fleet, govt: r.govt, delayMs: r.delayMs, intervalDays: r.intervalDays } } : {}),
    };
}
