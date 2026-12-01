import 'jasmine';
import { OutfitData } from 'novadatainterface/outfit_data';
import { ShipData } from 'novadatainterface/ship_data';
import { Entity } from 'nova_ecs/entity';
import { getPluginGameData } from '../communication/simulation_test_fixture.js';
import { Stat } from '../nova_plugin/core/index.js';
import { ControlBitsComponent } from '../nova_plugin/ncb/index.js';
import { CreditsComponent, PlayerShipSelector } from '../nova_plugin/player/index.js';
import {
    CargoComponent, FuelComponent, OutfitsStateComponent, ShipComponent,
} from '../nova_plugin/ship/index.js';
import { MissionUniverse } from './mission_universe.js';
import { availabilityTest, OutfitterContext } from './outfitter_rules.js';
import {
    setStoredShips, StorageLookups, storedShipsOf, swapWithStored,
} from './ship_storage.js';
import {
    runShipSwapSetStrings, runShipTradeSetStrings, TradeSetStringLookups,
} from './shipyard_rules.js';

/**
 * ============================================================================
 * A hangar swap's set strings against ARPIA (Matthew 2026-11-30)
 * ============================================================================
 *
 * ARPIA's "flying an X" bits are set by a hull's OnPurchase and cleared by
 * its OnRetire; its Subarashii Blaster (oütf 517) is sold only while one is
 * set (Availability `b20219 | b20220 | b20221`, namespaced at parse). Cade
 * (pilots_debug/Cade_Connelly_bay_launch_sound.plt) flew an Illyana (458)
 * with the Subarashii (459) stored and still saw the Blaster, because a
 * swap ran neither string. A swap now runs both without the operators that
 * add or remove items, and the hulls' OnPurchase strings are full of them:
 *
 *   arpia:458 Illyana     OnPurchase `b8888 b20224`   OnRetire `!b20224`
 *   arpia:459 Subarashii  OnPurchase `b8888 b20220 d517 d517 g517 g517`
 *                         OnRetire   `!b20220`
 *   arpia:415 Illyana     OnPurchase `b8888 b20222 g520 g520` (Bay Tokens)
 */
describe('ship storage set strings against ARPIA', () => {
    const ILLYANA = 'arpia:458';
    const TOKEN_ILLYANA = 'arpia:415';
    const SUBARASHII = 'arpia:459';
    const BLASTER = 'arpia:517';
    const BAY_TOKEN = 'arpia:520';
    const HERE = 'nova:128';

    const ships = new Map<string, ShipData>();
    const outfits = new Map<string, OutfitData>();
    const lookups: StorageLookups = {
        getShip: id => ships.get(id),
        getOutfit: id => outfits.get(id),
    };
    let strings: TradeSetStringLookups = {};
    let loaded = false;

    beforeAll(async () => {
        const gameData = await getPluginGameData('arpia');
        if (!gameData) {
            return;
        }
        const universe = MissionUniverse.shared(gameData);
        await universe.load();
        strings = {
            outfitExists: id => universe.hasOutfit(id),
            getRank: id => universe.getRank(id),
        };
        for (const id of [ILLYANA, TOKEN_ILLYANA, SUBARASHII]) {
            ships.set(id, await gameData.data.Ship.get(id));
        }
        const ids = new Set([BLASTER, BAY_TOKEN]);
        for (const ship of ships.values()) {
            Object.keys(ship.outfits).forEach(id => ids.add(id));
        }
        for (const id of ids) {
            outfits.set(id, await gameData.data.Outfit.get(id));
        }
        loaded = true;
    });
    beforeEach(() => {
        if (!loaded) {
            pending('The arpia plug-in is not installed');
        }
    });

    function counts(entity: Entity): Map<string, number> {
        return new Map([...entity.components.get(OutfitsStateComponent)!]
            .map(([id, { count }]) => [id, count]));
    }

    /** Whether the outfitter would offer the Subarashii Blaster. */
    function blasterOffered(entity: Entity): boolean {
        return availabilityTest(outfits.get(BLASTER)!, {
            shipData: ships.get(entity.components.get(ShipComponent)!.id)!,
            outfits: counts(entity),
            getOutfit: id => outfits.get(id),
            getWeapon: () => undefined,
            bits: entity.components.get(ControlBitsComponent)!,
            credits: 0,
        } as OutfitterContext);
    }

    /** A pilot who BOUGHT `shipId` (its full OnPurchase ran), with
     * `stored` in storage. */
    function bought(shipId: string, stored: string): Entity {
        const ship = ships.get(shipId)!;
        const entity = new Entity('pilot')
            .addComponent(ShipComponent, { id: shipId })
            .addComponent(PlayerShipSelector, undefined)
            .addComponent(CreditsComponent, { credits: 1_000 })
            .addComponent(ControlBitsComponent, new Set<number>())
            .addComponent(OutfitsStateComponent, new Map(Object.entries(
                ship.outfits).map(([id, count]) => [id, { count }])))
            .addComponent(CargoComponent, new Map())
            .addComponent(FuelComponent, new Stat({
                current: 100, max: 100, recharge: 0,
            }));
        runShipTradeSetStrings(entity, undefined, ship, strings);
        const storedShip = ships.get(stored)!;
        setStoredShips(entity, [{
            ship: stored, name: storedShip.name,
            outfits: Object.entries(storedShip.outfits),
            cargo: [], fuel: 100, storedAt: HERE,
        }]);
        return entity;
    }

    /** The hangar's Swap with stored ship 0, strings and all. */
    function swap(hull: Entity): Entity {
        const outgoing = ships.get(hull.components.get(ShipComponent)!.id);
        const incoming = ships.get(storedShipsOf(hull)[0].ship);
        const next = swapWithStored(hull, 0, HERE, lookups);
        runShipSwapSetStrings(next, outgoing, incoming, strings);
        return next;
    }

    it('reads the data the case rests on', () => {
        expect(ships.get(SUBARASHII)!.onPurchase).toMatch(/d517 d517 g517/i);
        expect(ships.get(TOKEN_ILLYANA)!.onPurchase).toMatch(/g520 g520/i);
        expect(outfits.get(BLASTER)!.availability).toMatch(/\|/);
    });

    it('the Blaster leaves with the stored Subarashii and comes back with '
        + 'it, and no swap grants or removes an outfit', () => {
            const subarashii = bought(SUBARASHII, ILLYANA);
            expect(blasterOffered(subarashii)).toBeTrue();
            const blastersAboard = counts(subarashii).get(BLASTER);
            // The purchase ran its items: d517 d517 g517 g517.
            expect(blastersAboard).toBeGreaterThanOrEqual(2);

            const illyana = swap(subarashii);
            expect(illyana.components.get(ShipComponent)!.id).toBe(ILLYANA);
            expect(blasterOffered(illyana)).toBeFalse();
            expect(counts(illyana)).toEqual(new Map(
                Object.entries(ships.get(ILLYANA)!.outfits)));
            expect(new Map(storedShipsOf(illyana)[0].outfits))
                .toEqual(counts(subarashii));

            const back = swap(illyana);
            expect(back.components.get(ShipComponent)!.id).toBe(SUBARASHII);
            expect(blasterOffered(back)).toBeTrue();
            expect(counts(back)).toEqual(counts(subarashii));
        });

    it('a stored Bay-Token Illyana mints no tokens on the way out', () => {
        const subarashii = bought(SUBARASHII, TOKEN_ILLYANA);
        const illyana = swap(subarashii);
        expect(illyana.components.get(ShipComponent)!.id).toBe(TOKEN_ILLYANA);
        expect(counts(illyana).get(BAY_TOKEN) ?? 0)
            .toBe(ships.get(TOKEN_ILLYANA)!.outfits[BAY_TOKEN] ?? 0);
        expect(blasterOffered(illyana)).toBeFalse();
    });
});
