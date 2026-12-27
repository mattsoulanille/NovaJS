import 'jasmine';
import { isLeft } from 'fp-ts/lib/Either.js';
import { Entity } from 'nova_ecs/entity';
import { SerializerResource } from 'nova_ecs/plugins/serializer_plugin';
import { World } from 'nova_ecs/world';
import { applySimulationInputs } from '../../communication/simulation_input.js';
import { getSyntheticGameData } from '../../communication/simulation_test_fixture.js';
import { AnimationComponent, HitboxHullComponent } from '../core/index.js';
import { replaceEscortShipClass } from '../escorts/index.js';
import { makeSystem } from '../make_system.js';
import {
    makeShip, OutfitsStateComponent, ShipPhysicsComponent, WeaponsStateComponent,
} from '../ship/index.js';
import { completeEntity, loadEntityGameData } from '../spawn/index.js';
import { forgetOutfitDerived } from './docked_refit.js';
import { deriveJamming, Jamming, JammingComponent } from './jamming_plugin.js';

/**
 * A ship whose outfits or class change while it is out of the world comes
 * back as what it now is, through the lift-off's own path: encoded, sent as
 * an addEntity input, and inserted.
 */
describe('a ship refitted while docked', () => {
    let world: World;
    let gameData: Awaited<ReturnType<typeof getSyntheticGameData>>;
    let jammer: string;
    /** Two classes, each with a sprite of its own. */
    let small: string;
    let big: string;

    beforeEach(async () => {
        gameData = await getSyntheticGameData();
        const ids = await gameData.ids;
        const outfits = await Promise.all(
            ids.Outfit.map(id => gameData.data.Outfit.get(id)));
        jammer = outfits.find(o => o.jamming.some(strength => strength > 0))!.id;
        const ships = await Promise.all(
            ids.Ship.map(id => gameData.data.Ship.get(id)));
        small = ships[0].id;
        big = ships.find(ship => ship.animation.id !== ships[0].animation.id)!.id;
        world = await makeSystem([...ids.System].sort()[0], gameData, undefined,
            { npcs: false });
    });

    function roundTrip(entity: Entity): Entity {
        const serializer = world.resources.get(SerializerResource)!;
        const decoded = serializer.decode(serializer.encode(entity));
        if (isLeft(decoded)) {
            throw new Error('Failed to decode the ship');
        }
        return decoded.right;
    }

    async function fly(uuid: string, shipId: string,
        outfits: [string, number][]) {
        const ship = makeShip(await gameData.data.Ship.get(shipId));
        ship.components.set(OutfitsStateComponent, new Map(
            outfits.map(([id, count]) => [id, { count }])));
        await completeEntity(world, ship);
        world.entities.set(uuid, ship);
        world.step();
        return ship;
    }

    /** Lands `uuid`: what docks is the display's copy of it. */
    function land(uuid: string): Entity {
        const docked = roundTrip(world.entities.get(uuid)!);
        world.entities.delete(uuid);
        world.step();
        return docked;
    }

    async function liftOff(uuid: string, docked: Entity): Promise<Entity> {
        await loadEntityGameData(world, roundTrip(docked));
        applySimulationInputs(world, [{
            kind: 'addEntity', uuid,
            entity: world.resources.get(SerializerResource)!.encode(docked),
        }]);
        world.step();
        return world.entities.get(uuid)!;
    }

    function jamming(shipId: string, outfits: [string, number][]): Jamming {
        return deriveJamming(new Map(
            outfits.map(([id, count]) => [id, { count }])),
            gameData, shipId)!;
    }

    for (const [what, before, after] of [
        ['bought', 0, 1], ['sold', 1, 0]] as const) {
        it(`jams by its outfits once a jammer is ${what}`, async () => {
            const loadout = (count: number): [string, number][] =>
                count > 0 ? [[jammer, count]] : [];
            expect(jamming(small, loadout(1))).not.toEqual(
                jamming(small, loadout(0)));
            const ship = await fly('ship', small, loadout(before));
            expect(ship.components.get(JammingComponent))
                .toEqual(jamming(small, loadout(before)));

            const docked = land('ship');
            docked.components.set(OutfitsStateComponent, new Map(
                loadout(after).map(([id, count]) => [id, { count }])));
            forgetOutfitDerived(docked);

            const launched = await liftOff('ship', docked);
            expect(launched.components.get(JammingComponent))
                .toEqual(jamming(small, loadout(after)));
        });
    }

    it('is the new class in name, picture, outline and jamming after an '
        + 'escort upgrade', async () => {
            await fly('escort', small, [[jammer, 1]]);
            const docked = land('escort');
            const shipData = await gameData.data.Ship.get(big);
            replaceEscortShipClass(docked, big, shipData);
            const launched = await liftOff('escort', docked);
            // Picture, then the outline cut from it, each come a step after
            // what they are made from.
            world.step();

            const fresh = await fly('fresh', big,
                Object.entries(shipData.outfits));
            world.step();
            expect(launched.name).toBe(fresh.name);
            for (const component of [AnimationComponent, JammingComponent,
                WeaponsStateComponent, ShipPhysicsComponent]) {
                expect(launched.components.get(component as never))
                    .withContext(component.name)
                    .toEqual(fresh.components.get(component as never));
            }
            expect(launched.components.get(AnimationComponent)!.id)
                .toBe(shipData.animation.id);
            expect(launched.components.has(HitboxHullComponent)).toBeTrue();
        });
});
