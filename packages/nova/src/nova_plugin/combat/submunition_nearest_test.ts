import 'jasmine';
import { getDefaultAnimation, getDefaultAnimationImage } from 'novadatainterface/animation';
import { MockGameData } from 'novadatainterface/mock_game_data';
import { getDefaultShipData, getDefaultShipPhysics, ShipData } from 'novadatainterface/ship_data';
import { getDefaultSpriteSheetData } from 'novadatainterface/sprite_sheet_data';
import {
    getDefaultProjectileWeaponData, ProjectileWeaponData,
} from 'novadatainterface/weapon_data';
import { Angle } from 'nova_ecs/datatypes/angle';
import { Position } from 'nova_ecs/datatypes/position';
import { Vector } from 'nova_ecs/datatypes/vector';
import { Entity } from 'nova_ecs/entity';
import { MovementStateComponent } from 'nova_ecs/plugins/movement_plugin';
import { World } from 'nova_ecs/world';
import { ProjectileComponent } from '../core/index.js';
import { makeSystem } from '../make_system.js';
import { makeShip, TargetComponent } from '../ship/index.js';
import { completeEntity, loadWeaponsGameData } from '../spawn/index.js';
import { WeaponEntries } from './fire_weapon_plugin.js';

/**
 * wëap Flags2 0x0010, "Submunitions fire toward nearest valid target"
 * (EVN Bible ~:3297; SubmunitionType.fireAtNearest). The stock Krypt Pod's
 * Nanites (wëap 163: a turret shot with 180 degrees of inaccuracy) carry
 * it, so its guided nanite (wëap 229) should start out facing its victim
 * whichever way the parent shot was thrown (Matthew, 2026-11-28). Before,
 * every burst inherited the parent's heading.
 */

const SHIP = 'test:ship';
const PARENT = 'test:nanite';
const SUB = 'test:seed';
const SPRITE = 'test:sprite';

function parent(fireAtNearest: boolean): ProjectileWeaponData {
    const base = getDefaultProjectileWeaponData();
    return {
        ...base,
        id: PARENT,
        reload: 1000,
        shotDuration: 500, // expires after 60 px at 120 px/s
        guidance: 'unguided',
        exitType: 'center',
        proxRadius: 0,
        vulnerableTo: [],
        // GuidedTurn 0, like the Nanites: nothing turns the parent toward
        // its target, so without the flag its burst keeps its launch
        // heading.
        physics: { ...base.physics, speed: 120, turnRate: 0 },
        animation: {
            ...getDefaultAnimation(),
            images: { baseImage: { ...getDefaultAnimationImage(), id: SPRITE } },
        },
        submunitions: [{ id: SUB, count: 1, theta: 0, limit: -1,
            fireAtNearest, subIfExpire: true }],
    };
}

function sub(): ProjectileWeaponData {
    const base = getDefaultProjectileWeaponData();
    return {
        ...base,
        id: SUB,
        reload: 1000,
        shotDuration: 5000,
        guidance: 'unguided',
        exitType: 'center',
        proxRadius: 0,
        vulnerableTo: [],
        physics: { ...base.physics, speed: 60 },
        animation: {
            ...getDefaultAnimation(),
            images: { baseImage: { ...getDefaultAnimationImage(), id: SPRITE } },
        },
    };
}

async function makeWorld(fireAtNearest: boolean) {
    const gameData = new MockGameData();
    for (const data of [parent(fireAtNearest), sub()]) {
        gameData.data.Weapon.map.set(data.id, data);
    }
    gameData.data.SpriteSheet.map.set(SPRITE, {
        ...getDefaultSpriteSheetData(), id: SPRITE,
        hulls: [[[[-4, -4], [4, -4], [4, 4], [-4, 4]]]],
    });
    const shipData: ShipData = {
        ...getDefaultShipData(),
        id: SHIP,
        physics: { ...getDefaultShipPhysics(), shield: 30000, armor: 30000 },
        animation: {
            ...getDefaultAnimation(),
            images: { baseImage: { ...getDefaultAnimationImage(), id: SPRITE } },
        },
    };
    gameData.data.Ship.map.set(SHIP, shipData);
    const world = await makeSystem('test:system', gameData);
    async function addShip(uuid: string, x: number, y: number) {
        const ship = makeShip(shipData);
        await completeEntity(world, ship);
        ship.components.set(MovementStateComponent, {
            position: new Position(x, y), velocity: new Vector(0, 0),
            rotation: new Angle(0), accelerating: 0, turning: 0,
            turnBack: false,
        });
        world.entities.set(uuid, ship);
    }
    await loadWeaponsGameData(world, [PARENT, SUB]);
    return { world, addShip };
}

/** Fires the parent NORTH from (300, 0): away from a target at the origin. */
function fireNorth(world: World, target: string) {
    const entry = world.resources.get(WeaponEntries)!.getCached(PARENT)!;
    const shot = entry.fire(new Position(300, 0), new Angle(0), 'shooter',
        target, 'shooter');
    expect(shot).toBeDefined();
}

/** Steps until the first sub exists; returns it. */
function firstSub(world: World): Entity {
    for (let i = 0; i < 200; i++) {
        world.step();
        for (const [, entity] of world.entities) {
            if (entity.components.get(ProjectileComponent)?.id === SUB) {
                return entity;
            }
        }
    }
    throw new Error('no submunition');
}

/** How far (rad) the sub's FLIGHT (velocity) points off `at`. Its
 * rotation alone would not do: ProjectileGuidanceSystem turns any shot
 * with a target to face it, unguided or not. */
function headingError(sub: Entity, at: Position) {
    const movement = sub.components.get(MovementStateComponent)!;
    const bearing = at.subtract(movement.position).angle;
    return Math.abs(Vector.fromVectorLike(movement.velocity).angle
        .distanceTo(bearing).angle);
}

function flightOffNorth(sub: Entity) {
    const movement = sub.components.get(MovementStateComponent)!;
    return Math.abs(Vector.fromVectorLike(movement.velocity).angle
        .distanceTo(new Angle(0)).angle);
}

describe('submunitions with wëap Flags2 0x0010 (fire toward nearest valid '
    + 'target)', () => {
    it('start facing the parent\'s target, not along the parent\'s heading',
        async () => {
            const { world, addShip } = await makeWorld(true);
            await addShip('victim', 0, 0);
            fireNorth(world, 'victim');
            const seed = firstSub(world);
            expect(headingError(seed, new Position(0, 0))).toBeLessThan(0.05);
            expect(seed.components.get(TargetComponent)?.target)
                .toBe('victim');
        });

    it('without the flag keep the parent\'s heading (north) and target',
        async () => {
            const { world, addShip } = await makeWorld(false);
            await addShip('victim', 0, 0);
            fireNorth(world, 'victim');
            const seed = firstSub(world);
            expect(flightOffNorth(seed)).toBeLessThan(0.05);
            expect(seed.components.get(TargetComponent)?.target)
                .toBe('victim');
        });

    it('pass over a nearer ship that is neither the target nor hostile',
        async () => {
            const { world, addShip } = await makeWorld(true);
            await addShip('victim', 0, 0);
            await addShip('bystander', 300, -100);
            fireNorth(world, 'victim');
            const seed = firstSub(world);
            expect(seed.components.get(TargetComponent)?.target)
                .toBe('victim');
            expect(headingError(seed, new Position(0, 0))).toBeLessThan(0.05);
        });

    it('with no valid target at all, keep the parent\'s heading', async () => {
        const { world } = await makeWorld(true);
        fireNorth(world, 'nobody');
        const seed = firstSub(world);
        expect(flightOffNorth(seed)).toBeLessThan(0.05);
    });
});
