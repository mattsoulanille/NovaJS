import 'jasmine';
import { Angle } from 'nova_ecs/datatypes/angle';
import { Entity } from 'nova_ecs/entity';
import { MovementStateComponent } from 'nova_ecs/plugins/movement_plugin';
import { Random, RandomResource } from 'nova_ecs/plugins/random_plugin';
import { World } from 'nova_ecs/world';
import { SYNTHETIC } from 'novaparse/synthetic/universe';
import {
    getSyntheticGameData,
} from '../../communication/simulation_test_fixture.js';
import { GovtComponent, IdFactoryResource } from '../core/index.js';
import { makeSystem } from '../make_system.js';
import { FormationComponent, NpcComponent } from '../npc/index.js';
import {
    DisabledComponent, getShipMovementPhysics, ShipDataComponent,
    ShipPhysicsComponent,
} from '../ship/index.js';
import { ArrivalBrakeComponent } from '../travel/index.js';
import {
    alreadyThereState, buildNpcSpawnTables, DERELICT_SPAWN_HALF_SIZE,
    INITIAL_SPAWN_HALF_SIZE, NpcSpawnTables, PersComponent,
    spawnListedPersons, spawnNpc,
} from './index.js';

/**
 * ============================================================================
 * The ships already in a system when a player enters it (#412)
 * ============================================================================
 *
 * Reference "Ordinary hyperspace arrivals (Forgejo #412, wave 55)", "Already
 * there at the player's entry" (finding 6): 27 ships in 8 entries were
 * spread evenly with x and y each within 775 px of the system centre,
 * moving at their cruise. They had not jumped in.
 *
 * Before the fix the starting population was scattered over +-2,000 px at
 * rest. Derelicts (a starts-disabled govt) were not measured and stay as
 * they were: +-2,000 px, at rest.
 */

interface Rig {
    world: World;
    tables: NpcSpawnTables;
}

async function rig(system: string): Promise<Rig> {
    const gameData = await getSyntheticGameData();
    const world = await makeSystem(system, gameData, undefined,
        { npcs: false });
    const tables = await buildNpcSpawnTables(world, system,
        await gameData.data.System.get(system));
    return { world, tables };
}

/** Starting-population draws (spawnNpc, not at the edge) until `count`
 * NPCs are in; the ships, in insertion order. */
async function populate({ world, tables }: Rig, count: number):
    Promise<Entity[]> {
    const gameData = await getSyntheticGameData();
    const before = new Set(world.entities.keys());
    const ships = () => [...world.entities]
        .filter(([uuid, entity]) => !before.has(uuid)
            && entity.components.has(NpcComponent))
        .map(([, entity]) => entity);
    for (let guard = 0; ships().length < count && guard < 1000; guard++) {
        spawnNpc(world, gameData, world.resources.get(IdFactoryResource)!,
            world.resources.get(RandomResource)!, tables.entries, false, []);
    }
    return ships();
}

const movement = (ship: Entity) => ship.components.get(MovementStateComponent)!;
const cruise = (ship: Entity) => getShipMovementPhysics(
    ship.components.get(ShipPhysicsComponent)!).maxVelocity;

describe('the ships already there when a player enters (#412)', () => {
    it('are spread evenly inside +-800 px of the centre, each moving at its '
        + 'own cruise the way it faces', async () => {
            expect(INITIAL_SPAWN_HALF_SIZE).toBe(800);
            const thessaly = await rig(SYNTHETIC.systems.thessaly);
            // (Under the room's ship cap.)
            const ships = (await populate(thessaly, 80))
                .filter(ship => !ship.components.has(FormationComponent));
            expect(ships.length).toBeGreaterThan(50);
            const quadrants = [0, 0, 0, 0];
            const headings = new Set<number>();
            const speeds = new Set<number>();
            let widest = 0;
            for (const ship of ships) {
                const { position, velocity, rotation } = movement(ship);
                expect(Math.abs(position.x))
                    .toBeLessThanOrEqual(INITIAL_SPAWN_HALF_SIZE);
                expect(Math.abs(position.y))
                    .toBeLessThanOrEqual(INITIAL_SPAWN_HALF_SIZE);
                widest = Math.max(widest, Math.abs(position.x),
                    Math.abs(position.y));
                quadrants[(position.x < 0 ? 0 : 1) + (position.y < 0 ? 0 : 2)]++;
                // At its cruise, flying where it points; no arrival brake:
                // it did not jump in.
                const top = cruise(ship);
                expect(top).toBeGreaterThan(0);
                expect(velocity.length).toBeCloseTo(top, 6);
                expect(velocity.x).toBeCloseTo(
                    rotation.getUnitVector().x * top, 6);
                expect(velocity.y).toBeCloseTo(
                    rotation.getUnitVector().y * top, 6);
                expect(ship.components.has(ArrivalBrakeComponent)).toBeFalse();
                headings.add(Math.floor(
                    (Math.atan2(velocity.y, velocity.x) + Math.PI)
                    / (Math.PI / 4)) % 8);
                speeds.add(top);
            }
            // All of the square is used, on every side, at every heading.
            expect(widest).toBeGreaterThan(INITIAL_SPAWN_HALF_SIZE - 60);
            for (const count of quadrants) {
                expect(count).toBeGreaterThan(ships.length / 8);
            }
            expect(headings.size).toBe(8);
            // A slow hull and a fast one, each at its own speed.
            expect(speeds.size).toBeGreaterThan(1);
        });

    it('are still at their cruise a tick later (nothing clips or brakes '
        + 'them)', async () => {
            const thessaly = await rig(SYNTHETIC.systems.thessaly);
            const ships = (await populate(thessaly, 6))
                .filter(ship => !ship.components.has(FormationComponent));
            const before = ships.map(ship => movement(ship).velocity.length);
            thessaly.world.step();
            ships.forEach((ship, i) => {
                expect(movement(ship).velocity.length)
                    .withContext(String(ship.name)).toBeGreaterThan(before[i] * 0.9);
                expect(movement(ship).velocity.length)
                    .withContext(String(ship.name)).toBeLessThan(before[i] + 1e-6);
            });
        });

    it('a flët is under way as one group: the escorts in their slots at '
        + "the lead's velocity", async () => {
            const kestrel = await rig(SYNTHETIC.systems.kestrel);
            const ships = await populate(
                { world: kestrel.world, tables: {
                    entries: kestrel.tables.entries
                        .filter(entry => entry.fleet),
                    persEntries: [],
                } }, 6);
            const escorts = ships.filter(ship =>
                ship.components.has(FormationComponent));
            expect(escorts.length).toBeGreaterThan(0);
            for (const escort of escorts) {
                const lead = kestrel.world.entities.get(
                    escort.components.get(FormationComponent)!.leader)!;
                expect(Math.abs(movement(lead).position.x))
                    .toBeLessThanOrEqual(INITIAL_SPAWN_HALF_SIZE);
                expect(movement(lead).velocity.length)
                    .toBeCloseTo(cruise(lead), 6);
                expect(movement(escort).velocity.x)
                    .toBe(movement(lead).velocity.x);
                expect(movement(escort).velocity.y)
                    .toBe(movement(lead).velocity.y);
            }
        });

    it('takes the same three draws as the old scatter: x, y, heading',
        async () => {
            const gameData = await getSyntheticGameData();
            const shipData = await gameData.data.Ship.get(
                SYNTHETIC.ships.skiff!);
            const random = new Random(412);
            const reference = new Random(412);
            for (let i = 0; i < 50; i++) {
                const state = alreadyThereState(gameData,
                    SYNTHETIC.govts.meridian!, shipData, random);
                expect(state.position.x).toBe(
                    (reference.next() * 2 - 1) * INITIAL_SPAWN_HALF_SIZE);
                expect(state.position.y).toBe(
                    (reference.next() * 2 - 1) * INITIAL_SPAWN_HALF_SIZE);
                const heading = new Angle(reference.next() * 2 * Math.PI)
                    .getUnitVector();
                expect(state.rotation.getUnitVector().x)
                    .toBeCloseTo(heading.x, 9);
                expect(state.rotation.getUnitVector().y)
                    .toBeCloseTo(heading.y, 9);
                expect(state.velocity.length)
                    .toBeCloseTo(shipData.physics.speed, 6);
            }
            expect(random.next()).toBe(reference.next());
        });

    it('a derelict (a starts-disabled govt) stays at rest, over the '
        + '+-2,000 px it always had', async () => {
            expect(DERELICT_SPAWN_HALF_SIZE).toBe(2000);
            const gameData = await getSyntheticGameData();
            // Staged, as a spawn table's govts are.
            await gameData.data.Govt.get(SYNTHETIC.govts.wrecks!);
            const shipData = await gameData.data.Ship.get(
                SYNTHETIC.ships.hulk!);
            const random = new Random(7);
            const reference = new Random(7);
            let widest = 0;
            for (let i = 0; i < 200; i++) {
                const state = alreadyThereState(gameData,
                    SYNTHETIC.govts.wrecks!, shipData, random);
                expect(state.velocity.length).toBe(0);
                // The same three draws, over the wider square.
                expect(state.position.x).toBe(
                    (reference.next() * 2 - 1) * DERELICT_SPAWN_HALF_SIZE);
                expect(state.position.y).toBe(
                    (reference.next() * 2 - 1) * DERELICT_SPAWN_HALF_SIZE);
                reference.next();
                widest = Math.max(widest, Math.abs(state.position.x),
                    Math.abs(state.position.y));
            }
            expect(random.next()).toBe(reference.next());
            expect(widest).toBeGreaterThan(INITIAL_SPAWN_HALF_SIZE + 1000);

            // And through the real spawn path: Ossory's listed wreck.
            const ossory = await rig(SYNTHETIC.systems.ossory);
            let wreck: Entity | undefined;
            for (let seed = 1; seed < 400 && !wreck; seed++) {
                spawnListedPersons(ossory.world, gameData,
                    ossory.world.resources.get(IdFactoryResource)!,
                    new Random(seed), ossory.tables.persEntries);
                wreck = [...ossory.world.entities.values()].find(entity =>
                    entity.components.has(PersComponent)
                    && entity.components.get(GovtComponent)?.id
                    === SYNTHETIC.govts.wrecks);
            }
            expect(wreck).toBeDefined();
            expect(wreck!.components.has(DisabledComponent)).toBeTrue();
            expect(movement(wreck!).velocity.length).toBe(0);
            ossory.world.step();
            expect(movement(wreck!).velocity.length).toBe(0);
            expect(wreck!.components.get(ShipDataComponent)).toBeDefined();
        });
});
