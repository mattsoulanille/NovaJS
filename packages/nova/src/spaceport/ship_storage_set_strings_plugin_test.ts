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
    sellStored, setStoredShips, StorageLookups, storedShipsOf, swapWithStored,
} from './ship_storage.js';
import {
    purchaseBitSets, runShipSwapSetStrings, runShipTradeSetStrings,
    runStoredShipSaleSetStrings, TradeSetStringLookups,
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
 *
 * Selling a STORED ship runs its full OnRetire, then the flown hull's
 * OnPurchase bit sets again (runStoredShipSaleSetStrings), because hulls
 * share bits: ten Hayai variants (446, 448-451, 501, 503-506) all set and
 * clear b20206, which the Hayai Blaster (oütf 496) is sold under, and
 * Subarashii 420 shares b20219 with its `;sp` twin 500.
 */
describe('ship storage set strings against ARPIA', () => {
    const ILLYANA = 'arpia:458';
    const TOKEN_ILLYANA = 'arpia:415';
    const SUBARASHII = 'arpia:459';
    const BLASTER = 'arpia:517';
    const BAY_TOKEN = 'arpia:520';
    const HAYAI = 'arpia:446';
    const HAYAI_TWIN = 'arpia:448';
    const HAYAI_BLASTER = 'arpia:496';
    const SUBARASHII_420 = 'arpia:420';
    const SUBARASHII_SP = 'arpia:500';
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
        for (const id of [ILLYANA, TOKEN_ILLYANA, SUBARASHII, HAYAI,
            HAYAI_TWIN, SUBARASHII_420, SUBARASHII_SP]) {
            ships.set(id, await gameData.data.Ship.get(id));
        }
        const ids = new Set([BLASTER, BAY_TOKEN, HAYAI_BLASTER]);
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

    /** Whether the outfitter would offer the Subarashii Blaster (or
     * `outfit`). */
    function blasterOffered(entity: Entity, outfit = BLASTER): boolean {
        return availabilityTest(outfits.get(outfit)!, {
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

    /** The hangar's Sell of stored ship 0, strings and all. */
    function sell(hull: Entity): Entity {
        const sold = ships.get(storedShipsOf(hull)[0].ship)!;
        const next = sellStored(hull, 0, lookups).hull;
        runStoredShipSaleSetStrings(next, sold,
            ships.get(next.components.get(ShipComponent)!.id), strings);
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

    it('selling a stored Hayai while flying another keeps the shared bit '
        + 'and the Hayai Blaster', () => {
            const [bit] = purchaseBitSets(ships.get(HAYAI)!);
            expect(bit).toBeDefined();
            expect(purchaseBitSets(ships.get(HAYAI_TWIN)!)).toEqual([bit]);
            expect(ships.get(HAYAI_TWIN)!.onRetire).toMatch(/!b/i);
            const hayai = bought(HAYAI, HAYAI_TWIN);
            expect(hayai.components.get(ControlBitsComponent)!.has(bit))
                .toBeTrue();
            expect(blasterOffered(hayai, HAYAI_BLASTER)).toBeTrue();

            const after = sell(hayai);
            expect(storedShipsOf(after)).toEqual([]);
            expect(after.components.get(ShipComponent)!.id).toBe(HAYAI);
            expect(after.components.get(ControlBitsComponent)!.has(bit))
                .toBeTrue();
            expect(blasterOffered(after, HAYAI_BLASTER)).toBeTrue();
            expect(counts(after)).toEqual(counts(hayai));
        });

    it('selling the stored Subarashii;sp while flying Subarashii 420 '
        + 'keeps b20219 and the Subarashii Blaster', () => {
            const subarashii = bought(SUBARASHII_420, SUBARASHII_SP);
            expect(blasterOffered(subarashii)).toBeTrue();
            const after = sell(subarashii);
            expect(blasterOffered(after)).toBeTrue();
            // The flown hull's d517 d517 g517 did not run again.
            expect(counts(after)).toEqual(counts(subarashii));
        });

    it('selling a stored Subarashii while flying a Hayai clears the '
        + 'Subarashii\'s bit', () => {
            const hayai = bought(HAYAI, SUBARASHII_420);
            // As if it had flown the Subarashii first: both bits set.
            runShipTradeSetStrings(hayai, undefined, {
                ...ships.get(SUBARASHII_420)!,
                onPurchase: purchaseBitSets(ships.get(SUBARASHII_420)!)
                    .map(bit => `b${bit}`).join(' '),
            }, strings);
            expect(blasterOffered(hayai)).toBeTrue();
            const after = sell(hayai);
            expect(blasterOffered(after)).toBeFalse();
            expect(blasterOffered(after, HAYAI_BLASTER)).toBeTrue();
        });
});
