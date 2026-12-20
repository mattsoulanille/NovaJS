import 'jasmine';
import { Entity } from 'nova_ecs/entity';
import {
    MovementStateComponent, MovementType,
} from 'nova_ecs/plugins/movement_plugin';
import { Random, RandomResource } from 'nova_ecs/plugins/random_plugin';
import {
    restoreWireWorldSnapshot, restoreWorld, snapshotWorld, wireSnapshotWorld,
    WireWorldSnapshot,
} from 'nova_ecs/plugins/snapshot_plugin';
import { hashWorld } from 'nova_ecs/plugins/world_hash';
import { World } from 'nova_ecs/world';
import { SYNTHETIC } from 'novaparse/synthetic/universe';
import {
    getSyntheticGameData,
} from '../../communication/simulation_test_fixture.js';
import { deriveEntityComponents, IdFactoryResource } from '../core/index.js';
import { makeSystem, SIMULATION_STEP_MS } from '../make_system.js';
import { FormationComponent, NpcComponent } from '../npc/index.js';
import {
    getShipMovementPhysics, ShipDataComponent, ShipPhysicsComponent,
} from '../ship/index.js';
import {
    ArrivalBrakeComponent, HYPERSPACE_ARRIVAL_BRAKE_MS,
    HYPERSPACE_ARRIVAL_DISTANCE, HYPERSPACE_ARRIVAL_SPEED, JumpComponent,
} from '../travel/index.js';
import {
    buildNpcSpawnTables, INITIAL_SPAWN_HALF_SIZE, jumpInState, NpcSpawnEntry,
    NpcSpawnTables, PersComponent, PersSpawnEntry, spawnNpc,
} from './index.js';

/**
 * ============================================================================
 * Ordinary NPC traffic jumps in as the original's does (#412)
 * ============================================================================
 *
 * Reference "Ordinary hyperspace arrivals (Forgejo #412, wave 55)", 145
 * arrivals: a düde's ship and a flët come out of hyperspace exactly like a
 * ShipStart 1 mission ship (wave 54), 1,800-2,300 px from the SYSTEM
 * CENTRE, flying straight at it at 1,450 px/s (about 1,000 px/s when first
 * seen), and brake in a straight line to the hull's own cruise in 0.8 s
 * whatever the hull, from a RANDOM bearing; a flët as one group that
 * brakes together.
 *
 * Before the fix jumpInState put them JUMP_DISTANCE (1,000) + 3 s of their
 * own top speed out, at that top speed, with no brake: the synthetic Wren
 * Skiff 1,405 px out at 135 px/s.
 *
 * Thessaly Reach has no hypergate, so every respawn here is a jump-in.
 */

const BRAKE_TICKS = Math.ceil(HYPERSPACE_ARRIVAL_BRAKE_MS / SIMULATION_STEP_MS);

interface Rig {
    world: World;
    /** Thessaly's own tables: düdes (traders and a patrol) and people. */
    thessaly: NpcSpawnTables;
    /** Kestrel Drift's, for its flët (the Raider Wing: a lead and one or
     * two escorts), staged into this world's caches. */
    kestrel: NpcSpawnTables;
}

async function rig(): Promise<Rig> {
    const gameData = await getSyntheticGameData();
    const system = SYNTHETIC.systems.thessaly;
    const world = await makeSystem(system, gameData, undefined,
        { npcs: false });
    const thessaly = await buildNpcSpawnTables(world, system,
        await gameData.data.System.get(system));
    const kestrel = await buildNpcSpawnTables(world,
        SYNTHETIC.systems.kestrel,
        await gameData.data.System.get(SYNTHETIC.systems.kestrel));
    return { world, thessaly, kestrel };
}

/** One respawn draw (spawnNpc at the edge) from `entries` / `persons`;
 * the ships it inserted, in insertion order. */
async function arrive(world: World, entries: readonly NpcSpawnEntry[],
    persons: readonly PersSpawnEntry[] = [],
    random: Random = world.resources.get(RandomResource)!): Promise<Entity[]> {
    const gameData = await getSyntheticGameData();
    const before = new Set(world.entities.keys());
    spawnNpc(world, gameData, world.resources.get(IdFactoryResource)!,
        random, entries, true, persons);
    return [...world.entities].filter(([uuid]) => !before.has(uuid))
        .map(([, entity]) => entity);
}

function run(world: World, steps: number) {
    for (let i = 0; i < steps; i++) {
        world.step();
    }
}

const movement = (ship: Entity) => ship.components.get(MovementStateComponent)!;
const speed = (ship: Entity) => movement(ship).velocity.length;
const fromCentre = (ship: Entity) => movement(ship).position.length;
const cruise = (ship: Entity) => getShipMovementPhysics(
    ship.components.get(ShipPhysicsComponent)!).maxVelocity;

/** Degrees between the ship's velocity and the straight line from where
 * it is to the system centre. */
function offInward(ship: Entity): number {
    const { position, velocity } = movement(ship);
    const cos = -(position.x * velocity.x + position.y * velocity.y)
        / (position.length * velocity.length);
    return Math.acos(Math.min(1, Math.max(-1, cos))) * 180 / Math.PI;
}

function expectHyperspaceArrival(ship: Entity, context: string) {
    expect(fromCentre(ship)).withContext(context)
        .toBeGreaterThanOrEqual(HYPERSPACE_ARRIVAL_DISTANCE.min);
    expect(fromCentre(ship)).withContext(context)
        .toBeLessThanOrEqual(HYPERSPACE_ARRIVAL_DISTANCE.max);
    expect(speed(ship)).withContext(context)
        .toBeCloseTo(HYPERSPACE_ARRIVAL_SPEED, 6);
    expect(offInward(ship)).withContext(context).toBeLessThan(1e-4);
    expect(ship.components.get(ArrivalBrakeComponent)).withContext(context)
        .toEqual({
            fromSpeed: HYPERSPACE_ARRIVAL_SPEED,
            remainingMs: HYPERSPACE_ARRIVAL_BRAKE_MS,
        });
}

describe('an ordinary NPC hyperspace arrival (#412)', () => {
    const dudes = (tables: NpcSpawnTables) =>
        tables.entries.filter(entry => entry.dude);
    const fleets = (tables: NpcSpawnTables) =>
        tables.entries.filter(entry => entry.fleet);

    it('jumpInState: 1,800-2,300 px from the centre at a random bearing, '
        + 'straight at it at the arrival speed, in exactly two draws', () => {
            const random = new Random(412);
            const reference = new Random(412);
            const octants = new Set<number>();
            let nearest = Infinity, farthest = 0;
            for (let i = 0; i < 400; i++) {
                const state = jumpInState(random);
                // The bearing, then the distance.
                const bearing = reference.next() * 2 * Math.PI;
                const distance = HYPERSPACE_ARRIVAL_DISTANCE.min
                    + reference.next() * (HYPERSPACE_ARRIVAL_DISTANCE.max
                        - HYPERSPACE_ARRIVAL_DISTANCE.min);
                expect(state.position.length).toBeCloseTo(distance, 6);
                expect(state.velocity.length)
                    .toBeCloseTo(HYPERSPACE_ARRIVAL_SPEED, 6);
                // Heading for the centre, facing the way it flies.
                expect(state.velocity.x * state.position.y
                    - state.velocity.y * state.position.x).toBeCloseTo(0, 4);
                expect(state.velocity.x * state.position.x
                    + state.velocity.y * state.position.y).toBeLessThan(0);
                expect(state.rotation.getUnitVector().x * state.velocity.x
                    + state.rotation.getUnitVector().y * state.velocity.y)
                    .toBeCloseTo(HYPERSPACE_ARRIVAL_SPEED, 4);
                octants.add(Math.floor(bearing / (Math.PI / 4)));
                nearest = Math.min(nearest, state.position.length);
                farthest = Math.max(farthest, state.position.length);
            }
            // No draw beyond the two.
            expect(random.next()).toBe(reference.next());
            expect(octants.size).toBe(8);
            expect(nearest).toBeLessThan(HYPERSPACE_ARRIVAL_DISTANCE.min + 25);
            expect(farthest)
                .toBeGreaterThan(HYPERSPACE_ARRIVAL_DISTANCE.max - 25);
        });

    it("a düde's ship comes in like a ShipStart 1 mission ship, from any "
        + 'side', async () => {
            const { world, thessaly } = await rig();
            const octants = new Set<number>();
            const classes = new Set<string>();
            for (let i = 0; i < 60; i++) {
                const [ship, ...rest] = await arrive(world, dudes(thessaly));
                expect(rest).toEqual([]);
                expectHyperspaceArrival(ship, `arrival ${i}`);
                const { position } = movement(ship);
                octants.add(Math.floor(
                    (Math.atan2(position.y, position.x) + Math.PI)
                    / (Math.PI / 4)) % 8);
                classes.add(ship.components.get(ShipDataComponent)!.id);
            }
            expect(octants.size).toBe(8);
            // Fast traders and a slow patrol cruiser alike.
            expect(classes.size).toBeGreaterThan(1);
        });

    it('brakes in a straight line to its own cruise in 0.8 s, whatever '
        + 'the hull', async () => {
            const { world, thessaly } = await rig();
            const seen = new Map<string, number>();
            for (let i = 0; i < 12; i++) {
                const [ship] = await arrive(world, dudes(thessaly));
                const top = cruise(ship);
                seen.set(ship.components.get(ShipDataComponent)!.id, top);
                expect(top).toBeLessThan(HYPERSPACE_ARRIVAL_SPEED / 2);
                const start = fromCentre(ship);
                // The spawn tick did not clip it to the hull's own cap.
                run(world, 1);
                expect(speed(ship)).withContext(`first tick, ${ship.name}`)
                    .toBeGreaterThan(HYPERSPACE_ARRIVAL_SPEED * 0.97);
                // Half the excess is gone half way through...
                run(world, BRAKE_TICKS / 2 - 1);
                expect(Math.abs(speed(ship)
                    - (HYPERSPACE_ARRIVAL_SPEED + top) / 2))
                    .withContext(`half way, ${ship.name}`).toBeLessThan(60);
                expect(ship.components.has(ArrivalBrakeComponent)).toBeTrue();
                // ...and it is still flying at the centre, not yet jumping
                // out again.
                expect(offInward(ship)).withContext(`track, ${ship.name}`)
                    .toBeLessThan(10);
                expect(ship.components.has(JumpComponent)).toBeFalse();
                run(world, BRAKE_TICKS / 2 + 1);
                expect(ship.components.has(ArrivalBrakeComponent)).toBeFalse();
                expect(speed(ship)).toBeLessThan(top + 1e-6);
                // What the original's radar shows: about 500-600 px closer
                // once the brake is over (wave 55: 1,916 to about 1,465 in
                // the four refreshes after the first fix, which is itself
                // about 165 px in).
                const travelled = start - fromCentre(ship);
                expect(travelled).withContext(`track, ${ship.name}`)
                    .toBeGreaterThan(0.4 * HYPERSPACE_ARRIVAL_SPEED
                        * HYPERSPACE_ARRIVAL_BRAKE_MS / 1000);
                expect(travelled).withContext(`track, ${ship.name}`)
                    .toBeLessThan(0.5 * (HYPERSPACE_ARRIVAL_SPEED + top)
                        * (HYPERSPACE_ARRIVAL_BRAKE_MS / 1000 + 0.05) + top);
                run(world, 30);
                expect(speed(ship)).toBeLessThan(top + 1e-6);
                for (const uuid of [...world.entities.keys()]) {
                    if (world.entities.get(uuid) === ship) {
                        world.entities.delete(uuid);
                    }
                }
            }
            // A slow and a fast hull were both among them.
            expect(new Set(seen.values()).size).toBeGreaterThan(1);
        });

    it('an inertialess hull brakes the same way', async () => {
        const { world, thessaly } = await rig();
        const [ship] = await arrive(world, dudes(thessaly));
        const data = ship.components.get(ShipDataComponent)!;
        ship.components.set(ShipDataComponent, {
            ...data, physics: { ...data.physics, inertialess: true },
        });
        ship.components.delete(ShipPhysicsComponent);
        run(world, 1);
        expect(getShipMovementPhysics(ship.components
            .get(ShipPhysicsComponent)!).movementType)
            .toBe(MovementType.INERTIALESS);
        expect(speed(ship)).toBeGreaterThan(HYPERSPACE_ARRIVAL_SPEED * 0.97);
        run(world, BRAKE_TICKS / 2 - 1);
        expect(Math.abs(speed(ship)
            - (HYPERSPACE_ARRIVAL_SPEED + cruise(ship)) / 2)).toBeLessThan(60);
        run(world, BRAKE_TICKS / 2 + 1);
        expect(speed(ship)).toBeLessThan(cruise(ship) + 1e-6);
    });

    it('a flët arrives as one group and brakes together', async () => {
        const { world, kestrel } = await rig();
        expect(fleets(kestrel).length).toBeGreaterThan(0);
        const sizes = new Set<number>();
        for (let i = 0; i < 6; i++) {
            const ships = await arrive(world, fleets(kestrel));
            sizes.add(ships.length);
            const [lead, ...escorts] = ships;
            expect(escorts.length).toBeGreaterThan(0);
            expectHyperspaceArrival(lead, `lead ${i}`);
            const apart = (escort: Entity) => Math.hypot(
                movement(escort).position.x - movement(lead).position.x,
                movement(escort).position.y - movement(lead).position.y);
            const spacing = Math.max(...escorts.map(apart));
            // Tight round the lead (wave 55: about one radar px, 31 px;
            // NovaJS's own formation spacing).
            expect(spacing).toBeLessThan(150);
            for (const escort of escorts) {
                expect(escort.components.has(FormationComponent)).toBeTrue();
                expect(movement(escort).velocity.x)
                    .toBe(movement(lead).velocity.x);
                expect(movement(escort).velocity.y)
                    .toBe(movement(lead).velocity.y);
                expect(escort.components.get(ArrivalBrakeComponent)).toEqual(
                    lead.components.get(ArrivalBrakeComponent));
            }
            for (let tick = 0; tick < BRAKE_TICKS + 1; tick++) {
                run(world, 1);
                for (const escort of escorts) {
                    // Still one group, at one speed, all the way down.
                    expect(apart(escort)).withContext(`tick ${tick}`)
                        .toBeLessThan(spacing + 40);
                    expect(Math.abs(speed(escort) - speed(lead)))
                        .withContext(`tick ${tick}`).toBeLessThan(40);
                    expect(escort.components.has(ArrivalBrakeComponent))
                        .toBe(lead.components.has(ArrivalBrakeComponent));
                }
            }
            for (const ship of ships) {
                expect(ship.components.has(ArrivalBrakeComponent)).toBeFalse();
                expect(speed(ship)).toBeLessThan(cruise(ship) + 1e-6);
            }
            for (const [uuid, entity] of [...world.entities]) {
                if (ships.includes(entity)) {
                    world.entities.delete(uuid);
                }
            }
        }
        // One escort and two were both drawn.
        expect(sizes.size).toBeGreaterThan(1);
    });

    it('a named person (përs) jumps in the same way', async () => {
        const { world, thessaly } = await rig();
        expect(thessaly.persEntries.length).toBeGreaterThan(0);
        // The 5% person roll won, for the first person of the table; every
        // later draw is the world's own.
        const real = world.resources.get(RandomResource)!;
        let first = true;
        const rigged = {
            next: () => {
                if (first) {
                    first = false;
                    return 0;
                }
                return real.next();
            },
            below: (n: number) => real.below(n),
        } as unknown as Random;
        const [person, ...rest] = await arrive(world, [],
            thessaly.persEntries, rigged);
        expect(rest).toEqual([]);
        expect(person.components.has(PersComponent)).toBeTrue();
        expectHyperspaceArrival(person, 'përs');
        run(world, BRAKE_TICKS + 1);
        expect(person.components.has(ArrivalBrakeComponent)).toBeFalse();
        expect(speed(person)).toBeLessThan(cruise(person) + 1e-6);
    });

    it('is not what the genesis scatter does: a ship already in the system '
        + 'has no brake and sits inside the scatter square', async () => {
            // The starting scatter is a separate question (#412): this
            // pins that the arrival change left it alone.
            const { world, thessaly } = await rig();
            const gameData = await getSyntheticGameData();
            const before = new Set(world.entities.keys());
            for (let i = 0; i < 20; i++) {
                spawnNpc(world, gameData,
                    world.resources.get(IdFactoryResource)!,
                    world.resources.get(RandomResource)!,
                    thessaly.entries, false, []);
            }
            const ships = [...world.entities].filter(([uuid, entity]) =>
                !before.has(uuid) && entity.components.has(NpcComponent));
            // (A flët draw puts in more than one.)
            expect(ships.length).toBeGreaterThanOrEqual(20);
            for (const [, ship] of ships) {
                expect(ship.components.has(ArrivalBrakeComponent)).toBeFalse();
                expect(speed(ship)).toBe(0);
                expect(Math.abs(movement(ship).position.x))
                    .toBeLessThanOrEqual(INITIAL_SPAWN_HALF_SIZE);
                expect(Math.abs(movement(ship).position.y))
                    .toBeLessThanOrEqual(INITIAL_SPAWN_HALF_SIZE);
            }
        });

    it('brakes the same after a rollback to the middle of the brake, and '
        + 'for a late joiner restored there', async () => {
            const { world, thessaly, kestrel } = await rig();
            await arrive(world, dudes(thessaly));
            await arrive(world, fleets(kestrel));
            run(world, BRAKE_TICKS / 2);
            const braking = snapshotWorld(world);
            const onTheWire = JSON.parse(JSON.stringify(
                wireSnapshotWorld(world))) as WireWorldSnapshot;
            const brakes = () => [...world.entities.values()]
                .filter(entity => entity.components.has(ArrivalBrakeComponent))
                .length;
            expect(brakes()).toBeGreaterThanOrEqual(3);
            run(world, BRAKE_TICKS);
            expect(brakes()).toBe(0);
            const end = hashWorld(world).hash;

            restoreWorld(world, braking, deriveEntityComponents);
            expect(brakes()).toBeGreaterThanOrEqual(3);
            run(world, BRAKE_TICKS);
            expect(hashWorld(world).hash).toBe(end);

            const joiner = (await rig()).world;
            restoreWireWorldSnapshot(joiner, onTheWire,
                deriveEntityComponents);
            run(joiner, BRAKE_TICKS);
            expect(hashWorld(joiner).hash).toBe(end);
        });
});
