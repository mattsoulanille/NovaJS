import type { Entity } from 'nova_ecs/entity';
import type { UnknownComponent } from 'nova_ecs/component';
import { Position } from 'nova_ecs/datatypes/position';
import { Vector } from 'nova_ecs/datatypes/vector';
import { Random, RandomResource } from 'nova_ecs/plugins/random_plugin';
import type { WireWorldSnapshot } from 'nova_ecs/plugins/snapshot_plugin';
import { FixedTimestepResource, TimeResource } from 'nova_ecs/plugins/time_plugin';
import type { Resource } from 'nova_ecs/resource';
import type { World } from 'nova_ecs/world';
import type { SimulationGameDataInterface } from '../client/gamedata/simulation_game_data.js';
import {
    AsteroidFieldComponent, makeAsteroid, MissileGuidanceResource, SystemInterferenceResource,
} from '../nova_plugin/combat/index.js';
import {
    AnimationComponent, AsteroidComponent, DebrisComponent, ENGINE_LIMITS,
    HitboxHullComponent, IdFactoryResource, SimulationGameDataResource, SystemIdResource, animationRef,
} from '../nova_plugin/core/index.js';
import {
    classifySpawnTest, DefenseFleetsResource, NpcSpawnerComponent, ReinforcementFleetResource, spawnTableBits,
} from '../nova_plugin/spawn/index.js';
import { PlanetComponent } from '../nova_plugin/travel/index.js';
import { engineJson, jsonSafe } from './engine_json.js';

/**
 * ============================================================================
 * A room, as the Rust engine loads it
 * ============================================================================
 *
 * The second of the engine's two texts (the first: game_tables.ts): one
 * system and what is in it. From a World that makeSystem built, at its start;
 * or from the snapshot a server sent a joiner (`baseline`), and then the
 * World is one that has restored it: the entities are the snapshot's, and of
 * the World only what no snapshot carries is read (rocks' types, the spawn
 * tables' tests, the defence fleets).
 */
export interface RoomBaseline extends WireWorldSnapshot {
    /** The tick whose state it is. */
    tick: number;
}

export interface RoomOptions {
    /** What the engine's messages call the room. */
    name?: string;
    baseline?: RoomBaseline;
}

/** All of a room but the `dataId` of its tables; JSON-safe (engine_json.ts). */
export type EngineRoom = Record<string, unknown>;

/**
 * What an entity is to the engine, by the first component it has of these.
 * Rocks and drifting boxes it knows as well, but loads them with what is of
 * no kind (planets, the spawner, the singleton): `statics`.
 */
const KINDS = new Map([
    ['Ship', 'ship'], ['Projectile', 'projectile'], ['BlastComponent', 'blast'], ['BeamState', 'beam'],
    ['Asteroid', undefined], ['Debris', undefined],
]);

/** The components of an entity by name, in their order. A marker's value is
 * undefined, which JSON would drop: it is written as `true`. */
function componentsOf(world: World, entity: Entity): Record<string, unknown> {
    const components: Record<string, unknown> = {};
    for (const [component, value] of entity.components as Iterable<[UnknownComponent, unknown]>) {
        components[component.name] = value === undefined ? true : jsonSafe(value);
    }
    if (entity.components.has(DebrisComponent) && !kindOf(components)) {
        // The picture of a box adrift as the wire has it, by whose it is:
        // that is how the engine knows its röid.
        components['AnimationComponent'] = debrisPicture(world, entity);
    }
    return components;
}

function kindOf(components: Record<string, unknown>): string | undefined {
    for (const [name, kind] of KINDS) {
        if (name in components) {
            return kind;
        }
    }
    return undefined;
}

function debrisPicture(world: World, entity: Entity) {
    const animation = entity.components.get(AnimationComponent);
    if (!animation) {
        throw new Error(`A box adrift without a picture (${entity.name})`);
    }
    return animationRef(world, animation);
}

/** The röids that the rocks and the boxes adrift of a snapshot are of. */
function asteroidsIn({ entities }: WireWorldSnapshot): string[] {
    return entities.flatMap(({ components }) => {
        const of = (name: string) => (components.find(([its]) => its === name)?.[1] as { id?: string } | undefined)?.id;
        const boxes = components.some(([name]) => name === DebrisComponent.name);
        return [of(AsteroidComponent.name), boxes ? of(AnimationComponent.name) : undefined]
            .filter(id => id !== undefined);
    });
}

/** Every röid the room can hold: its field's types and those of the rocks
 * and boxes in it, and of what they break into. */
function asteroidTypes(world: World, gameData: SimulationGameDataInterface, more: string[] = []) {
    const queue: string[] = [...more];
    for (const entity of world.entities.values()) {
        queue.push(...entity.components.get(AsteroidFieldComponent)?.types ?? []);
        const rock = entity.components.get(AsteroidComponent);
        if (rock) {
            queue.push(rock.id);
        }
        if (entity.components.has(DebrisComponent)) {
            // (The röid itself may be gone, and be none of the field's.)
            queue.push(debrisPicture(world, entity).id);
        }
    }
    const out: Record<string, unknown> = {};
    while (queue.length > 0) {
        const id = queue.pop()!;
        if (id in out) {
            continue;
        }
        const data = gameData.data.Asteroid.getCached(id);
        if (!data) {
            // The simulation reads it with getCached too, and would be as lost.
            throw new Error(`röid ${id} is not staged`);
        }
        // Its size, off a rock that the game itself makes.
        const rock = makeAsteroid(gameData, data, new Random(0), new Position(0, 0), new Vector(0, 0));
        const [circle, ...more] = rock.components.get(HitboxHullComponent)?.shapes ?? [];
        if (more.length > 0 || !circle || !('r' in circle) || typeof circle.r !== 'number') {
            throw new Error(`röid ${id} is not one circle`);
        }
        out[id] = {
            name: data.name, strength: data.strength, frameRate: data.frameRate, mass: data.mass,
            radius: circle.r, fragments: data.fragments, fragmentCount: data.fragmentCount,
            yieldType: data.yieldType, yieldQuantity: data.yieldQuantity,
            animationRef: animationRef(world, data.animation),
            debrisRef: data.debrisAnimation ? animationRef(world, data.debrisAnimation) : null,
            explosion: data.explosion, particles: data.particles,
        };
        queue.push(...data.fragments);
    }
    return out;
}

/** What gates the spawner's traffic: the control bits its tests read, and
 * each test as the game parses it. */
function spawnGates(world: World) {
    const spawner = world.entities.get('npc spawner')?.components.get(NpcSpawnerComponent);
    if (!spawner) {
        return undefined;
    }
    const expressions = [
        ...spawner.entries.flatMap(entry =>
            [entry.appearOn, ...entry.dude?.ships.map(ship => ship.appearOn) ?? []]),
        ...(spawner.persEntries ?? []).map(entry => entry.activeOn),
    ].filter(expression => expression !== undefined);
    return {
        readBits: spawnTableBits(spawner),
        tests: Object.fromEntries(expressions.map(text => {
            // (Of a gated test `bits` as well, which `readBits` sums up.)
            const test = classifySpawnTest(text) as { kind: string, value?: unknown, expression?: unknown };
            return [text, { kind: test.kind, value: test.value, expression: test.expression }];
        })),
    };
}

/** The rows of the spöbs in the room, which a snapshot only names. */
export async function planetsOf(world: World, gameData: SimulationGameDataInterface):
    Promise<Record<string, unknown>> {
    const ids = [...world.entities.values()].flatMap(
        entity => entity.components.get(PlanetComponent)?.id ?? []);
    return Object.fromEntries(await Promise.all(ids.map(
        async id => [id, jsonSafe(await gameData.data.Planet.get(id))] as const)));
}

function genesisOf(world: World) {
    const entities: unknown[] = [];
    const statics: unknown[] = [];
    for (const [uuid, entity] of world.entities) {
        const components = componentsOf(world, entity);
        const kind = kindOf(components);
        if (kind) {
            entities.push({ uuid, kind, name: entity.name, components });
        } else {
            statics.push({ uuid, name: entity.name, components });
        }
    }
    return {
        genesis: {
            time: { ...resource(world, TimeResource) },
            rng: resource(world, RandomResource).getState(),
            idCounter: resource(world, IdFactoryResource).getState(),
            entities,
        },
        statics,
        // The order the game goes through them in, the two lists interleaved.
        order: [...world.entities.keys()],
    };
}

function resource<T>(world: World, key: Resource<T>): T {
    const value = world.resources.get(key);
    if (value === undefined) {
        throw new Error(`Not a world of makeSystem's: it has no ${key.name}`);
    }
    return value;
}

export async function makeRoom(world: World, { name, baseline }: RoomOptions = {}): Promise<EngineRoom> {
    const gameData = resource(world, SimulationGameDataResource);
    const system = resource(world, SystemIdResource);
    const spawn = spawnGates(world);
    const reinforcements = world.resources.get(ReinforcementFleetResource);
    return {
        scene: name ?? system,
        system,
        instance: system,
        fixedDeltaMs: resource(world, FixedTimestepResource).delta_ms,
        ...(baseline
            ? { baseline, planets: await planetsOf(world, gameData) }
            : genesisOf(world)),
        // The sÿst's own, which are the room's and not the tables'.
        systemInterference: resource(world, SystemInterferenceResource).interference,
        systemGovt: (await gameData.data.System.get(system)).govt ?? null,
        encounters: {
            asteroids: asteroidTypes(world, gameData),
            ...(spawn ? { spawn } : {}),
            ...(reinforcements ? {
                reinforcements: {
                    fleet: reinforcements.fleet, govt: reinforcements.govt,
                    delayMs: reinforcements.delayMs, intervalDays: reinforcements.intervalDays,
                },
            } : {}),
        },
        defenseFleets: Object.fromEntries(world.resources.get(DefenseFleetsResource) ?? []),
        rules: {
            // Of every `limits` rule: a room's may change while it runs, and
            // which it is its 'room rules' entity says.
            limits: jsonSafe(ENGINE_LIMITS),
            missileGuidance: resource(world, MissileGuidanceResource).mode,
        },
    };
}

/**
 * What makes a snapshot of the system of `world` into a room, for who keeps
 * `world` as makeSystem made it and restores no snapshot on it: the same room
 * as makeRoom's of a world that has. The röids of the snapshot must be staged
 * (loadWireSnapshotGameData).
 */
export async function baselineRooms(world: World): Promise<(baseline: RoomBaseline) => EngineRoom> {
    const gameData = resource(world, SimulationGameDataResource);
    const none: RoomBaseline = { tick: 0, entities: [], singleton: [], resources: [] };
    const room = await makeRoom(world, { baseline: none });
    return baseline => ({
        ...room, baseline,
        encounters: { ...room['encounters'] as object,
            asteroids: asteroidTypes(world, gameData, asteroidsIn(baseline)) },
    });
}

/** The text of a room for the tables of that `dataId`. */
export function roomText(dataId: string, room: EngineRoom): string {
    return engineJson({ dataId, ...room });
}
