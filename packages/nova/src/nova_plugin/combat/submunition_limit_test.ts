import 'jasmine';
import { MockGameData } from 'novadatainterface/mock_game_data';
import { getDefaultOutfitData } from 'novadatainterface/outfit_data';
import { getDefaultShipData, getDefaultShipPhysics, ShipData } from 'novadatainterface/ship_data';
import {
    BeamWeaponData, getDefaultBeamWeaponData, getDefaultProjectileWeaponData,
    ProjectileWeaponData, SubmunitionType,
} from 'novadatainterface/weapon_data';
import { Angle } from 'nova_ecs/datatypes/angle';
import { Position } from 'nova_ecs/datatypes/position';
import { Vector } from 'nova_ecs/datatypes/vector';
import { MovementStateComponent } from 'nova_ecs/plugins/movement_plugin';
import { World } from 'nova_ecs/world';
import {
    completeEntity, loadWeaponsGameData,
} from '../spawn/index.js';
import { BeamDataComponent } from './beam_plugin.js';
import { WeaponEntries } from './fire_weapon_plugin.js';
import { makeShip } from '../ship/index.js';
import { makeSystem } from '../make_system.js';
import { ProjectileComponent } from '../core/index.js';

/**
 * wëap SubLimit (EVN Bible ~:3280-3284): "If you have defined a
 * recursively-submunitioning weapon (i.e. one which splits into more
 * copies of itself) this field will allow you to limit the number of
 * recursive splits that happen. This field is ignored if the weapon is
 * not recursively submunitioning."
 *
 * The old gate compared every shot's generation against the limit with
 * `>`, so a non-recursive weapon whose SubLimit was left at -1 (arpia's
 * "Explosion") never submunitioned at all, and a recursive weapon with a
 * limit of L split L+1 times.
 */

const SHIP_ID = 'test:ship';
const SHIP_UUID = 'ship';
const PARENT = 'test:parent';
const CHILD = 'test:child';
const RECURSIVE = 'test:recursive';

const SHOT_LIFE_MS = 100;

function weapon(id: string, subs: SubmunitionType[] = []): ProjectileWeaponData {
    return {
        ...getDefaultProjectileWeaponData(),
        id,
        reload: 1000,
        shotDuration: SHOT_LIFE_MS,
        guidance: 'unguided',
        exitType: 'center',
        submunitions: subs,
    };
}

function sub(id: string, count: number, limit: number): SubmunitionType {
    // A negative theta is a starburst (evenly spaced), which keeps the
    // spawn deterministic without a PRNG draw per child.
    return { id, count, theta: -0.3, limit, fireAtNearest: false, subIfExpire: true };
}

function beam(id: string, subs: SubmunitionType[] = []): BeamWeaponData {
    return {
        ...getDefaultBeamWeaponData(),
        id,
        reload: 1000,
        shotDuration: SHOT_LIFE_MS,
        onScreenDuration: SHOT_LIFE_MS,
        exitType: 'center',
        submunitions: subs,
    };
}

async function makeTestWorld(
    weapons: (ProjectileWeaponData | BeamWeaponData)[]) {
    const gameData = new MockGameData();
    for (const data of weapons) {
        gameData.data.Weapon.map.set(data.id, data);
    }
    gameData.data.Outfit.map.set('test:launcher', {
        ...getDefaultOutfitData(),
        id: 'test:launcher',
        weapons: Object.fromEntries(weapons.map(w => [w.id, 1])),
    });
    const shipData: ShipData = {
        ...getDefaultShipData(),
        id: SHIP_ID,
        outfits: { 'test:launcher': 1 },
        physics: { ...getDefaultShipPhysics() },
    };
    gameData.data.Ship.map.set(SHIP_ID, shipData);

    const world = await makeSystem('test:system', gameData);
    const ship = makeShip(shipData);
    await completeEntity(world, ship);
    ship.components.set(MovementStateComponent, {
        position: new Position(0, 0),
        velocity: new Vector(0, 0),
        rotation: new Angle(0),
        accelerating: 0,
        turning: 0,
        turnBack: false,
    });
    world.entities.set(SHIP_UUID, ship);
    await stepWorld(world, 2);

    // Staged, not bare-got: the closure (the sub weapons' shot sprites)
    // must be in the cache too, not just the entries — a bare
    // WeaponEntries.get builds the entry from the wëap alone, the
    // unstaged-closure pattern #279 warns about, which passes or fails
    // with the shared cache's warmth.
    await loadWeaponsGameData(world, weapons.map(data => data.id));
    const entries = world.resources.get(WeaponEntries)!;
    return { world, entries };
}

async function stepWorld(world: World, steps: number) {
    for (let i = 0; i < steps; i++) {
        world.step();
        await new Promise(resolve => setImmediate(resolve));
    }
}

/** Every shot (projectile or beam) of weapon `id` ever seen over `steps` ticks. */
async function spawnedOver(world: World, id: string, steps: number) {
    const seen = new Set<string>();
    for (let i = 0; i < steps; i++) {
        await stepWorld(world, 1);
        for (const [uuid, entity] of world.entities) {
            if (entity.components.get(ProjectileComponent)?.id === id
                || entity.components.get(BeamDataComponent)?.id === id) {
                seen.add(uuid);
            }
        }
    }
    return seen.size;
}

describe('submunition SubLimit (#51)', () => {
    it('ignores the limit for a weapon that is not recursive (-1 = unused)',
        async () => {
            const { world, entries } = await makeTestWorld([
                weapon(PARENT, [sub(CHILD, 3, -1)]),
                weapon(CHILD),
            ]);
            expect(entries.getCached(PARENT)!.fireFromEntity(SHIP_UUID, false))
                .toBeDefined();
            expect(await spawnedOver(world, CHILD, 20)).toEqual(3);
        });

    it('ignores a positive limit for a non-recursive weapon too', async () => {
        // extra-outfits "Blockade Mine": 5 subs, limit 5, not recursive.
        const { world, entries } = await makeTestWorld([
            weapon(PARENT, [sub(CHILD, 5, 5)]),
            weapon(CHILD),
        ]);
        entries.getCached(PARENT)!.fireFromEntity(SHIP_UUID, false);
        expect(await spawnedOver(world, CHILD, 20)).toEqual(5);
    });

    it('allows exactly SubLimit recursive splits', async () => {
        // Cloud Bomb shape: splits in two, limit 2. One shot, then two,
        // then four; the four do not split again: 7 in all (15 with the
        // extra generation the old gate let through).
        const { world, entries } = await makeTestWorld([
            weapon(RECURSIVE, [sub(RECURSIVE, 2, 2)]),
        ]);
        entries.getCached(RECURSIVE)!.fireFromEntity(SHIP_UUID, false);
        expect(await spawnedOver(world, RECURSIVE, 60)).toEqual(7);
    });

    it('makes no recursive splits with a limit of 0', async () => {
        const { world, entries } = await makeTestWorld([
            weapon(RECURSIVE, [sub(RECURSIVE, 2, 0)]),
        ]);
        entries.getCached(RECURSIVE)!.fireFromEntity(SHIP_UUID, false);
        expect(await spawnedOver(world, RECURSIVE, 30)).toEqual(1);
    });

    it('makes no recursive splits with a limit of -1 either', async () => {
        const { world, entries } = await makeTestWorld([
            weapon(RECURSIVE, [sub(RECURSIVE, 2, -1)]),
        ]);
        entries.getCached(RECURSIVE)!.fireFromEntity(SHIP_UUID, false);
        expect(await spawnedOver(world, RECURSIVE, 30)).toEqual(1);
    });
});

// NovaJS extensions of Matthew's, not the original's behaviour. If one of
// these fails because a change matches the original, the change is wrong
// (submunition_rule.ts, "Two extensions that must stay").
describe('submunition SubLimit of weapons that release each other', () => {
    const A = 'test:a';
    const B = 'test:b';
    const C = 'test:c';

    /** Fires `weapons[0]` and counts the shots of each weapon ever seen,
     * and the shots still alive at the end. */
    async function fireChain(weapons: (ProjectileWeaponData | BeamWeaponData)[],
        steps = 150) {
        const { world, entries } = await makeTestWorld(weapons);
        entries.getCached(weapons[0].id)!.fireFromEntity(SHIP_UUID, false);
        const seen = new Map(weapons.map(w => [w.id, new Set<string>()]));
        let alive = 0;
        for (let i = 0; i <= steps; i++) {
            alive = 0;
            for (const [uuid, entity] of world.entities) {
                const id = entity.components.get(ProjectileComponent)?.id
                    ?? entity.components.get(BeamDataComponent)?.id;
                if (id && seen.has(id)) {
                    seen.get(id)!.add(uuid);
                    alive++;
                }
            }
            await stepWorld(world, 1);
        }
        return { shots: weapons.map(w => seen.get(w.id)!.size), alive };
    }

    it('releases each weapon as often as its own limit', async () => {
        // A B A B A, as a weapon releasing itself with a limit of 2 is
        // seen three times.
        expect(await fireChain([
            weapon(A, [sub(B, 1, 2)]), weapon(B, [sub(A, 1, 2)]),
        ])).toEqual({ shots: [3, 2], alive: 0 });
    });

    it('ends at the first weapon past its limit', async () => {
        // A B A, and B has been released once already.
        expect(await fireChain([
            weapon(A, [sub(B, 1, 9)]), weapon(B, [sub(A, 1, 1)]),
        ])).toEqual({ shots: [2, 1], alive: 0 });
        // A B, A, B, and A has been released once already.
        expect(await fireChain([
            weapon(A, [sub(B, 1, 1)]), weapon(B, [sub(A, 1, 9)]),
        ])).toEqual({ shots: [2, 2], alive: 0 });
    });

    it('goes round once with the limits unused', async () => {
        for (const limit of [0, -1]) {
            expect(await fireChain([
                weapon(A, [sub(B, 1, limit)]), weapon(B, [sub(A, 1, limit)]),
            ])).withContext(`limit ${limit}`)
                .toEqual({ shots: [2, 1], alive: 0 });
        }
    });

    it('counts each branch of a loop that multiplies by itself', async () => {
        // 1 A, 2 B, 4 A, 8 B, 16 A.
        expect(await fireChain([
            weapon(A, [sub(B, 2, 2)]), weapon(B, [sub(A, 2, 2)]),
        ])).toEqual({ shots: [21, 10], alive: 0 });
    });

    it('holds for a loop of three', async () => {
        expect(await fireChain([
            weapon(A, [sub(B, 1, 2)]), weapon(B, [sub(C, 1, 2)]),
            weapon(C, [sub(A, 1, 2)]),
        ])).toEqual({ shots: [3, 2, 2], alive: 0 });
    });

    it('holds with a beam in the loop, first or second', async () => {
        expect(await fireChain([
            weapon(A, [sub(B, 1, 2)]), beam(B, [sub(A, 1, 2)]),
        ])).toEqual({ shots: [3, 2], alive: 0 });
        expect(await fireChain([
            beam(A, [sub(B, 1, 2)]), weapon(B, [sub(A, 1, 2)]),
        ])).toEqual({ shots: [3, 2], alive: 0 });
    });

    it('holds for a beam that releases itself', async () => {
        expect(await fireChain([beam(A, [sub(A, 1, 2)])]))
            .toEqual({ shots: [3], alive: 0 });
    });
});
