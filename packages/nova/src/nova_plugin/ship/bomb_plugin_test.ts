import 'jasmine';
import { MockGameData } from 'novadatainterface/mock_game_data';
import { getDefaultOutfitData, OutfitData } from 'novadatainterface/outfit_data';
import { getDefaultShipData } from 'novadatainterface/ship_data';
import { Entity } from 'nova_ecs/entity';
import { RandomResource } from 'nova_ecs/plugins/random_plugin';
import { TimeResource } from 'nova_ecs/plugins/time_plugin';
import { World } from 'nova_ecs/world';
import { makeSystem } from '../make_system.js';
import { rehullShip } from '../missions/index.js';
import { extractSaveData } from '../pilot/index.js';
import {
    ControlledByComponent, NoRespawnComponent,
} from '../player/index.js';
import { completeEntity } from '../spawn/index.js';
import {
    ArmorComponent, BOMB_FUSE_MAX_MS, BOMB_FUSE_MIN_MS, BombExploded,
    BombExplodedEvent, bombFuse, BombFusesComponent, clearBombFuses,
    DeathEvent, DisabledComponent, ExplodingComponent, makeShip,
    OutfitsStateComponent, ShieldComponent, ShipPhysicsComponent,
} from './index.js';

/**
 * Bombs aboard the player's ship (oütf ModTypes 47 / 50; reference "Paint,
 * bombs, the nonlethal bomb and the IFF scrambler", wave 55, findings 4-5),
 * in a real simulation world.
 */
describe('bombs aboard the player (wave 55)', () => {
    const HULL = 'test:hull';
    const [BOMB, FIZZ, SCRAP] = ['test:bomb', 'test:fizz', 'test:scrap'];
    const ME = 'me';

    async function makeWorld() {
        const gameData = new MockGameData();
        gameData.data.Ship.map.set(HULL, {
            ...getDefaultShipData(), id: HULL, deathDelay: 1,
            physics: {
                ...getDefaultShipData().physics,
                shield: 3000, armor: 3000, shieldRecharge: 0,
                armorRecharge: 0, freeMass: 50,
            },
        });
        const outfit = (id: string, fields: Partial<OutfitData>) =>
            gameData.data.Outfit.map.set(id,
                { ...getDefaultOutfitData(), id, name: id, ...fields });
        outfit(BOMB, { bomb: { desc: 'test:4792' } });
        outfit(FIZZ, {
            nonlethalBomb: { explosion: 'test:139' },
            physics: { freeMass: 2 },
        });
        outfit(SCRAP, {});
        const world = await makeSystem('test:system', gameData, undefined,
            { npcs: false });
        const events: BombExploded[] = [];
        const deaths: string[] = [];
        world.events.get(BombExplodedEvent)
            .subscribe(({ data }) => { events.push(data); });
        world.events.get(DeathEvent).subscribe(({ entities }) => {
            deaths.push(...(entities ?? []).map(e =>
                typeof e === 'string' ? e : e.uuid));
        });
        async function fly(uuid: string, held: [string, number][],
            player = true, configure: (ship: Entity) => void = () => { }) {
            const ship = makeShip(await gameData.data.Ship.get(HULL));
            if (player) {
                ship.components.set(ControlledByComponent, { peerId: uuid });
            }
            ship.components.set(OutfitsStateComponent, new Map(
                held.map(([id, count]) => [id, { count }])));
            configure(ship);
            await completeEntity(world, ship);
            world.entities.set(uuid, ship);
            return ship;
        }
        return { world, gameData, fly, events, deaths };
    }

    const clock = (world: World) => world.resources.get(TimeResource)!.time;
    /** Steps until `done` (at most 15 s); returns the ms it took. */
    function stepUntil(world: World, done: () => boolean, limit = 15_000) {
        const from = clock(world);
        while (!done() && clock(world) - from < limit) {
            world.step();
        }
        return clock(world) - from;
    }
    const count = (world: World, uuid: string, id: string) =>
        world.entities.get(uuid)?.components.get(OutfitsStateComponent)
            ?.get(id)?.count ?? 0;

    it('the fuse covers the measured 8.4-10.0 s, uniformly (GUESS)', () => {
        expect(bombFuse(0)).toBe(BOMB_FUSE_MIN_MS);
        expect(bombFuse(0.5)).toBe(9200);
        expect(BOMB_FUSE_MIN_MS).toBe(8400);
        expect(BOMB_FUSE_MAX_MS).toBe(10_000);
    });

    it('a bomb destroys the ship 8.4-10 s into the flight, by the ordinary '
        + 'death; a ship that respawns has none left', async () => {
            const { world, fly, events, deaths } = await makeWorld();
            await fly(ME, [[BOMB, 1], [SCRAP, 3]]);
            const took = stepUntil(world, () => events.length > 0);
            expect(took).toBeGreaterThanOrEqual(BOMB_FUSE_MIN_MS);
            expect(took).toBeLessThanOrEqual(BOMB_FUSE_MAX_MS + 100);
            expect(events).toEqual([{ outfit: BOMB, count: 1, lethal: true }]);
            const ship = world.entities.get(ME)!;
            expect(ship.components.get(ArmorComponent)!.current).toBe(0);
            expect(deaths).toEqual([]);
            world.step();
            expect(ship.components.has(ExplodingComponent)).toBeTrue();
            const dying = stepUntil(world, () => deaths.length > 0);
            expect(dying).toBeGreaterThan(800);
            expect(deaths).toEqual([ME]);
            world.step();
            // Respawned whole (NovaJS's default), the bomb used up and the
            // rest of the outfits kept.
            expect(ship.components.get(ArmorComponent)!.current).toBe(3000);
            expect(count(world, ME, BOMB)).toBe(0);
            expect(count(world, ME, SCRAP)).toBe(3);
            expect(ship.components.has(BombFusesComponent)).toBeFalse();
            stepUntil(world, () => events.length > 1, 12_000);
            expect(events.length).toBe(1);
            expect(deaths.length).toBe(1);
        });

    it('ends the game of a pilot who does not respawn, as any death does',
        async () => {
            const { world, fly, deaths } = await makeWorld();
            await fly(ME, [[BOMB, 1]], true,
                ship => ship.components.set(NoRespawnComponent, {}));
            stepUntil(world, () => deaths.length > 0);
            world.step();
            expect(world.entities.has(ME)).toBeFalse();
        });

    it('a nonlethal one cuts the armor to a third, leaves the shield and '
        + 'uses up every copy, without disabling the ship', async () => {
            const { world, fly, events } = await makeWorld();
            const ship = await fly(ME, [[FIZZ, 20], [SCRAP, 1]]);
            expect(ship.components.get(ShipPhysicsComponent)!.freeMass)
                .toBe(10);
            const took = stepUntil(world, () => events.length > 0);
            expect(took).toBeGreaterThanOrEqual(BOMB_FUSE_MIN_MS);
            expect(took).toBeLessThanOrEqual(BOMB_FUSE_MAX_MS + 100);
            expect(events)
                .toEqual([{ outfit: FIZZ, count: 20, lethal: false }]);
            expect(ship.components.get(ArmorComponent)!.current).toBe(1000);
            expect(ship.components.get(ShieldComponent)!.current).toBe(3000);
            expect(count(world, ME, FIZZ)).toBe(0);
            expect(count(world, ME, SCRAP)).toBe(1);
            // Its mass went with it.
            expect(ship.components.get(ShipPhysicsComponent)!.freeMass)
                .toBe(50);
            stepUntil(world, () => events.length > 1, 12_000);
            expect(events.length).toBe(1);
            expect(ship.components.has(DisabledComponent)).toBeFalse();
            expect(ship.components.has(ExplodingComponent)).toBeFalse();
            // What a save in flight writes.
            expect(extractSaveData(ship, 'test:system')!.outfits)
                .toEqual([[SCRAP, 1]]);
        });

    it('a nonlethal one never raises an armor already under a third',
        async () => {
            const { world, fly, events } = await makeWorld();
            const ship = await fly(ME, [[FIZZ, 1]]);
            world.step();
            ship.components.get(ArmorComponent)!.current = 400;
            stepUntil(world, () => events.length > 0);
            expect(ship.components.get(ArmorComponent)!.current).toBe(400);
        });

    it('does nothing aboard an NPC', async () => {
        const { world, fly, events } = await makeWorld();
        const npc = await fly('npc', [[BOMB, 1], [FIZZ, 1]], false);
        stepUntil(world, () => events.length > 0);
        expect(events).toEqual([]);
        expect(npc.components.has(BombFusesComponent)).toBeFalse();
        expect(count(world, 'npc', BOMB)).toBe(1);
    });

    it('draws from the sim\'s Random once a kind, only with one aboard',
        async () => {
            const draws = async (held: [string, number][]) => {
                const { world, fly } = await makeWorld();
                await fly(ME, held);
                const random = world.resources.get(RandomResource)!;
                let drawn = 0;
                const next = random.next.bind(random);
                random.next = () => { drawn++; return next(); };
                for (let i = 0; i < 60; i++) {
                    world.step();
                }
                return drawn;
            };
            const base = await draws([[SCRAP, 5]]);
            expect(await draws([[FIZZ, 20]]) - base).toBe(1);
            expect(await draws([[BOMB, 1], [FIZZ, 2]]) - base).toBe(2);
        });

    it('burns on across a jump or a change of hull; a landing starts it '
        + 'anew, and a bomb gone from the ship takes its fuse with it',
        async () => {
            const { world, fly, gameData } = await makeWorld();
            const ship = await fly(ME, [[BOMB, 1]]);
            for (let i = 0; i < 120; i++) {
                world.step();
            }
            const left = ship.components.get(BombFusesComponent)!.get(BOMB)!;
            expect(left).toBeLessThan(BOMB_FUSE_MAX_MS - 1900);
            expect(left).toBeGreaterThan(BOMB_FUSE_MIN_MS - 2200);

            const hull = await gameData.data.Ship.get(HULL);
            expect(rehullShip(ship, hull, new Map([[BOMB, { count: 1 }]]))
                .components.get(BombFusesComponent)!.get(BOMB)).toBe(left);

            clearBombFuses(ship);
            world.step();
            expect(ship.components.get(BombFusesComponent)!.get(BOMB))
                .toBeGreaterThan(BOMB_FUSE_MIN_MS - 100);

            ship.components.get(OutfitsStateComponent)!.delete(BOMB);
            world.step();
            expect(ship.components.has(BombFusesComponent)).toBeFalse();
        });
});
