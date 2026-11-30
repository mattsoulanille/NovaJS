import 'jasmine';
import {
    getDefaultShipData, getDefaultShipPhysics, ShipData,
} from 'novadatainterface/ship_data';
import { Angle } from 'nova_ecs/datatypes/angle';
import { Position } from 'nova_ecs/datatypes/position';
import { Vector } from 'nova_ecs/datatypes/vector';
import { Entity } from 'nova_ecs/entity';
import {
    MovementPhysicsComponent, MovementPlugin, MovementStateComponent,
    MovementType,
} from 'nova_ecs/plugins/movement_plugin';
import { TimePlugin, useFixedTimestep } from 'nova_ecs/plugins/time_plugin';
import { World } from 'nova_ecs/world';
import { SIMULATION_STEP_MS } from '../nova_plugin/make_system.js';
import {
    FORMATION_COUNT_LAYOUTS, FormationCell, FormationComponent,
    FormationSystem, formationSpacing,
} from '../nova_plugin/npc/index.js';
import {
    BayFighterComponent, DisabledComponent, ShipComponent, ShipDataComponent,
    ShipPhysicsComponent,
} from '../nova_plugin/ship/index.js';
import { CarriedEscort } from '../spaceport/landed_escorts.js';
import { FleetBridge, insertPlayerAndFleet } from './fleet_insertion.js';
import { FleetLedger, liveFormationMembers } from './fleet_ledger.js';

/**
 * ============================================================================
 * A fleet put into the world comes out ON the stations FormationSystem holds
 * it on (Matthew, 2026-11-29)
 * ============================================================================
 *
 * "Escort positions when jumping in seem to follow pascal's triangle
 * exactly, while the actual positions they're supposed to end up at
 * sometimes have holes in the triangle." Six escorts jumped in on a filled
 * triangle (rows of 2, 3, 1: the arrival placed slot n on rank n of the
 * count-less fill) and then flew to the measured 6-layout, which leaves row
 * 2's centre EMPTY (reference F1c, wave 22). The original's escorts sit on
 * their slots from the first frame after a take-off (F1c: pilot-loaded
 * escorts to 0.5 px), so the arrival must use the layout of the count.
 *
 * "Every time I land and depart, my escorts spawn farther away from me
 * (until I jump somewhere else)": the client's slot run grows from
 * lift-off to lift-off (FleetLedger's slot floor, reset only by a fresh
 * world), and slot n was placed on rank n, a row further out each time.
 * Placed by RANK among the live followers, the slot numbers no longer
 * matter.
 */

const PLAYER = 'player';
const DISC = 24;

function hull(spriteFrameWidth: number): ShipData {
    return {
        ...getDefaultShipData(),
        spriteFrameWidth,
        physics: {
            ...getDefaultShipPhysics(), speed: 300, acceleration: 300,
            turnRate: Math.PI,
        },
    };
}

function ship(data: ShipData, position: Position, rotation = 0): Entity {
    const entity = new Entity();
    entity.components.set(ShipDataComponent, data);
    entity.components.set(ShipPhysicsComponent, data.physics);
    entity.components.set(MovementPhysicsComponent, {
        acceleration: data.physics.acceleration,
        maxVelocity: data.physics.speed,
        movementType: MovementType.INERTIAL,
        turnRate: data.physics.turnRate,
    });
    entity.components.set(MovementStateComponent, {
        accelerating: 0, position, rotation: new Angle(rotation),
        turnBack: false, turning: 0, velocity: new Vector(0, 0),
    });
    return entity;
}

/** A world running FormationSystem, the player at `at` facing `rotation`. */
async function arrivalWorld(at: Position, rotation: number) {
    const world = new World('escort arrival slots test');
    await world.addPlugin(TimePlugin);
    useFixedTimestep(world, SIMULATION_STEP_MS);
    await world.addPlugin(MovementPlugin);
    world.addComponent(FormationComponent);
    world.addComponent(ShipDataComponent);
    world.addComponent(ShipPhysicsComponent);
    world.addComponent(BayFighterComponent);
    world.addComponent(DisabledComponent);
    world.addSystem(FormationSystem);
    const player = ship(hull(DISC), at, rotation);
    const bridge: FleetBridge = {
        async addEntity(uuid, entity) {
            world.entities.set(uuid, entity);
        },
    };
    return { world, player, bridge };
}

/** Six carried 24 px disc escorts, as a roster hands them over. */
function carried(count: number): CarriedEscort[] {
    return Array.from({ length: count }, (_, i) => ({
        player: PLAYER, uuid: `old-${i}`,
        entity: ship(hull(DISC), new Position(5000, 5000)),
    }));
}

function minter() {
    let n = 0;
    return () => `escort-${n++}`;
}

/** Every follower of the player in `world`, uuid -> position. */
function followers(world: World): Map<string, Position> {
    const out = new Map<string, Position>();
    for (const [uuid, entity] of world.entities) {
        if (entity.components.get(FormationComponent)?.leader === PLAYER) {
            out.set(uuid, Position.fromVectorLike(
                entity.components.get(MovementStateComponent)!.position));
        }
    }
    return out;
}

/**
 * Each follower's lattice cell [rows astern, steps right] relative to the
 * player at `at` facing `rotation`, rounded (spacing `a`), sorted.
 */
function cells(world: World, at: Position, rotation: number, a: number):
    string[] {
    const u = new Angle(rotation).getUnitVector();
    const p = new Vector(-u.y, u.x);
    return [...followers(world).values()].map(position => {
        const d = position.subtract(at);
        const back = -(d.x * u.x + d.y * u.y) / a;
        const right = (d.x * p.x + d.y * p.y) / a;
        expect(Math.abs(back - Math.round(back))).toBeLessThan(1e-6);
        expect(Math.abs(right - Math.round(right))).toBeLessThan(1e-6);
        return `${Math.round(back)},${Math.round(right) + 0}`;
    }).sort();
}

function layoutCells(count: number): string[] {
    return (FORMATION_COUNT_LAYOUTS.get(count) as FormationCell[])
        .map(([back, right]) => `${back},${right}`).sort();
}

function stepSeconds(world: World, seconds: number) {
    for (let i = 0; i < seconds * 1000 / SIMULATION_STEP_MS; i++) {
        world.step();
    }
}

/** How far each follower moved between two snapshots (px). */
function moved(before: Map<string, Position>, after: Map<string, Position>) {
    return [...before].map(([uuid, from]) =>
        after.get(uuid)!.subtract(from).length);
}

describe('escort arrival slots', () => {
    const at = new Position(1000, -400);
    const rotation = 2.2;
    const a = formationSpacing(DISC);

    it('puts six escorts jumping in on the 6-layout, row 2\'s centre empty, '
        + 'and FormationSystem never moves them', async () => {
            const { world, player, bridge } = await arrivalWorld(at, rotation);
            await insertPlayerAndFleet({
                bridge, playerUuid: PLAYER, player, escorts: carried(6),
                baseSlot: 0, mintUuid: minter(),
                getShip: async () => hull(DISC),
            });
            expect(cells(world, at, rotation, a)).toEqual(layoutCells(6));
            expect(cells(world, at, rotation, a)).not.toContain('2,0');
            const before = followers(world);
            stepSeconds(world, 3);
            for (const distance of moved(before, followers(world))) {
                expect(distance).toBeLessThan(1e-6);
            }
        });

    it('shares one layout between carried escorts, hires and a follower '
        + 'already flying', async () => {
            const { world, player, bridge } = await arrivalWorld(at, rotation);
            // One escort that never landed, still on its slot 0 station
            // of a one-escort formation.
            const flying = ship(hull(DISC), at);
            flying.components.set(FormationComponent,
                { leader: PLAYER, slot: 0 });
            world.entities.set('flying', flying);
            await insertPlayerAndFleet({
                bridge, playerUuid: PLAYER, player, escorts: carried(3),
                hires: [{ shipId: 'disc', cargo: new Map() },
                    { shipId: 'disc', cargo: new Map() }],
                baseSlot: 1, mintUuid: minter(),
                getShip: async () => hull(DISC),
                liveFollowers: await liveFormationMembers(world, PLAYER),
            });
            // Six followers: the five inserted ones on ranks 1-5 of the
            // 6-layout (the flying one keeps rank 0 and flies to it).
            const layout = FORMATION_COUNT_LAYOUTS.get(6)!;
            const inserted = cells(world, at, rotation, a)
                .filter(cell => cell !== '0,0');
            expect(inserted).toEqual(layout.slice(1)
                .map(([back, right]) => `${back},${right}`).sort());
        });

    it('spaces the group on hulls it has to look up (no ShipData yet)',
        async () => {
            const { world, player, bridge } = await arrivalWorld(at, rotation);
            // A carried escort and a hire whose 96 px hulls are only known
            // by id: ShipDataComponent is provided once in a world.
            const big = hull(96);
            const bare = carried(1).map(row => ({ ...row, uuid: 'old-bare' }));
            bare[0].entity.components.delete(ShipDataComponent);
            bare[0].entity.components.set(ShipComponent, { id: 'big' });
            await insertPlayerAndFleet({
                bridge, playerUuid: PLAYER, player,
                escorts: [...carried(4), ...bare],
                hires: [{ shipId: 'big', cargo: new Map() }],
                baseSlot: 0, mintUuid: minter(),
                getShip: async id => id === 'big' ? big : hull(DISC),
            });
            expect(cells(world, at, rotation, formationSpacing(96)))
                .toEqual(layoutCells(6));
        });

    it('five lift-offs put the escorts at the same distances', async () => {
        const fleet = new FleetLedger();
        let first: number[] | undefined;
        for (let liftOff = 0; liftOff < 5; liftOff++) {
            // The planet: the same world each time, the escorts gone
            // (landed), the slot floor kept by the ledger.
            const { world, player, bridge } = await arrivalWorld(at, rotation);
            const base = fleet.nextClientSlot(world, PLAYER);
            fleet.noteSlotsUsed(PLAYER, base + 6);
            await insertPlayerAndFleet({
                bridge, playerUuid: PLAYER, player, escorts: carried(6),
                baseSlot: base, mintUuid: minter(),
                getShip: async () => hull(DISC),
                liveFollowers: await liveFormationMembers(world, PLAYER),
            });
            const distances = [...followers(world).values()]
                .map(position => position.subtract(at).length)
                .sort((x, y) => x - y);
            if (liftOff > 0) {
                // The slot run did grow...
                expect(base).toBe(6 * liftOff);
            }
            // ...and the stations did not.
            first ??= distances;
            expect(distances).toEqual(first);
            expect(cells(world, at, rotation, a)).toEqual(layoutCells(6));
        }
    });
});
