import 'jasmine';
import { Entity } from 'nova_ecs/entity';
import { getDefaultOutfitData, OutfitData } from 'novadatainterface/outfit_data';
import { SYNTHETIC } from 'novaparse/synthetic/universe';
import { SimulationGameDataInterface } from '../client/gamedata/simulation_game_data.js';
import { getSyntheticGameData } from '../communication/simulation_test_fixture.js';
import {
    DISCOVERY_LANDED, DISCOVERY_UNKNOWN, DiscoveryStore,
} from '../nova_plugin/player/index.js';
import { OutfitsStateComponent } from '../nova_plugin/ship/index.js';
import { settleCarriedMapOutfits } from './map_outfit.js';

/**
 * A map GRANTED by a set string is applied where the player is and never
 * stays aboard (reference "Kept map outfits (toposense)"): the Vell-os
 * Topographic Sense's crön grants nova:342 every day and ARPIA's
 * Topographic Sensor's grants arpia:492, and on the original each jump's
 * grant mapped the area around the ARRIVAL system and left no map in the
 * pilot's outfits. NovaJS settles the maps aboard just before the ship
 * goes back into a world (client/system_entry.ts at an arrival,
 * client/docking.ts at a lift-off) with settleCarriedMapOutfits.
 *
 * The synthetic universe's links: Thessaly - Kestrel - Vael, and
 * Thessaly - Ossory. It has no ModType 16 item, so the spec adds one
 * (`nova:900`, radius 1, like the toposense rig's TS Map 1) in front of
 * the synthetic data.
 */
describe('settleCarriedMapOutfits (a granted map on arrival)', () => {
    const MAP = 'nova:900';
    const GUN = SYNTHETIC.outfits.blaster;
    const { thessaly, kestrel, ossory, vael } = SYNTHETIC.systems;
    let gameData: SimulationGameDataInterface;

    beforeAll(async () => {
        const synthetic = await getSyntheticGameData();
        const map: OutfitData = {
            ...getDefaultOutfitData(), id: MAP, name: 'Spec Area Map', map: 1,
        };
        const outfits = synthetic.data.Outfit;
        const withMap = Object.create(outfits, {
            get: {
                value: (id: string) => id === MAP
                    ? Promise.resolve(map) : outfits.get(id),
            },
        });
        gameData = Object.create(synthetic, {
            data: { value: Object.create(synthetic.data, { Outfit: { value: withMap } }) },
        });
    });

    function ship(owned: Record<string, number>): Entity {
        const entity = new Entity();
        entity.components.set(OutfitsStateComponent, new Map(
            Object.entries(owned).map(([id, count]) => [id, { count }])) as never);
        return entity;
    }
    function owned(entity: Entity): Record<string, number> {
        return Object.fromEntries([...entity.components.get(
            OutfitsStateComponent) ?? []].map(([id, { count }]) => [id, count]));
    }

    it('explores the map\'s reach around the ARRIVAL system', async () => {
        const store = new DiscoveryStore();
        // Arriving in Kestrel from Thessaly: radius 1 from Kestrel is
        // Thessaly and Vael. Vael is two jumps from the departure, so
        // only an arrival-centred map reaches it (the rig's spur beside
        // each arrival); Ossory, beside the departure, stays unknown.
        const revealed = await settleCarriedMapOutfits(ship({ [MAP]: 1 }),
            kestrel, gameData, store);
        expect(revealed.sort()).toEqual([kestrel, thessaly, vael].sort());
        expect(store.level(vael)).toBe(DISCOVERY_LANDED);
        expect(store.level(thessaly)).toBe(DISCOVERY_LANDED);
        expect(store.level(ossory)).toBe(DISCOVERY_UNKNOWN);
    });

    it('takes every granted map off the ship and keeps the rest', async () => {
        // Several days' grants (a stack an earlier NovaJS piled up too):
        // all applied, none kept, the other outfits untouched.
        const entity = ship({ [MAP]: 3, [GUN]: 2 });
        await settleCarriedMapOutfits(entity, kestrel, gameData,
            new DiscoveryStore());
        expect(owned(entity)).toEqual({ [GUN]: 2 });
    });

    it('does nothing without a map aboard', async () => {
        const store = new DiscoveryStore();
        const entity = ship({ [GUN]: 1 });
        expect(await settleCarriedMapOutfits(entity, kestrel, gameData,
            store)).toEqual([]);
        expect(owned(entity)).toEqual({ [GUN]: 1 });
        expect(await settleCarriedMapOutfits(new Entity(), kestrel,
            gameData, store)).toEqual([]);
        expect(store.level(vael)).toBe(DISCOVERY_UNKNOWN);
    });
});
