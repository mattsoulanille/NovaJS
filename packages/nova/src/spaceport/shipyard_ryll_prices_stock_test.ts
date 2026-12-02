import 'jasmine';
import { OutfitData } from 'novadatainterface/outfit_data';
import { PlanetData } from 'novadatainterface/planet_data';
import { ShipData } from 'novadatainterface/ship_data';
import { getIntegrationGameData } from '../communication/simulation_test_fixture.js';
import { novaDataInstalled, requireNovaData } from '../test_support/nova_data_gate.js';
import {
    shipListPrice, shipPurchasePrice, ShipPurchaseContext, tradeInValue,
} from './shipyard_rules.js';

/**
 * Ryll's shipyard as the original prices it (reference "Ryll shipyard
 * prices (ryllprices)", docs/reference_experiments.md): a fresh stock pilot
 * (the stock Shuttle, nova:128, with its Light Blaster; 25,000 credits) at
 * Ryll (spöb nova:195, TechLevel 5, Federation), no plug-ins, eleven days
 * of shipyard visits on the reference Mac (and Earth, TechLevel 7, three
 * days, as the control). Every Ship Price below was read
 * off the original's price pane; every one is the hull's shïp Cost marked
 * down 3% a level below TechLevel 5 and floored to a shop price
 * (price_mod.ts), the "- used -" hulls (stock shïp 361-372, their own
 * resources with their own Costs) included. The Trade-In was 4,410 against
 * every hull (25% of 10,000 + 50% of the 5,000 blaster, times 0.94
 * squared), so the Final Price is the Ship Price less 4,410.
 *
 * Matthew's 2026-12-01 screenshot of NovaJS's Ryll shipyard showed the same
 * figures (Heavy Shuttle 16,900 / 4,410 / 12,490). What differed was the
 * LIST: the original rolls each hull's BuyRandom every day and hides the
 * ones that fail (9-15 of the 20 hulls showed a day), where NovaJS's roll
 * was switched off (day_roll.ts BUY_RANDOM_DAY_ROLL_ENABLED) and showed
 * all 20. These specs price hulls whatever the day's stock.
 */
describe('Ryll\'s shipyard prices against the original', () => {
    /** spöb nova:195 "Ryll", TechLevel 5. */
    const RYLL = 'nova:195';

    /** shïp id -> the original's Ship Price at Ryll (reference ryllprices). */
    const MEASURED: [string, string, number][] = [
        ['nova:361', 'Shuttle;Second-Hand - poor', 4_690],
        ['nova:362', 'Shuttle;Second-Hand - upgraded', 56_400],
        ['nova:363', 'Heavy Shuttle;Second-Hand - poor', 9_390],
        ['nova:364', 'Heavy Shuttle;Second-Hand - upgrade', 72_700],
        ['nova:129', 'Heavy Shuttle', 16_900],
        ['nova:167', 'Viper', 77_600],
        ['nova:136', 'Terrapin', 145_000],
        ['nova:369', 'Terrapin;Second-Hand - poor', 106_000],
        ['nova:135', 'Lightning', 250_000],
        ['nova:137', 'Valkyrie', 350_000],
        ['nova:371', 'Valkyrie;Second-Hand - poor', 200_000],
        ['nova:379', 'Asteroid Miner', 141_000],
        ['nova:133', 'Starbridge', 600_000],
        ['nova:367', 'Starbridge;Second-Hand - poor', 400_000],
        ['nova:140', 'IDA Frigate', 750_000],
        ['nova:157', 'Thunderhead', 300_000],
    ];

    /** The same at Earth (TechLevel 7: nothing marked down). */
    const EARTH_MEASURED: [string, number][] = [
        ['nova:361', 4_990], ['nova:362', 60_000], ['nova:363', 9_990],
        ['nova:364', 75_000], ['nova:167', 80_000], ['nova:136', 150_000],
        ['nova:369', 110_000], ['nova:370', 400_000], ['nova:135', 250_000],
        ['nova:137', 350_000], ['nova:371', 200_000], ['nova:372', 600_000],
        ['nova:379', 150_000], ['nova:133', 600_000], ['nova:367', 400_000],
        ['nova:140', 750_000], ['nova:157', 300_000],
    ];

    let ryll: PlanetData;
    let shuttle: ShipData;
    let outfits: Map<string, OutfitData>;

    beforeEach(requireNovaData);
    beforeAll(async () => {
        if (!novaDataInstalled()) return; // each spec pends instead
        const gameData = await getIntegrationGameData();
        ryll = await gameData.data.Planet.get(RYLL);
        shuttle = await gameData.data.Ship.get('nova:128');
        outfits = new Map();
        for (const id of Object.keys(shuttle.outfits)) {
            outfits.set(id, await gameData.data.Outfit.get(id));
        }
    }, 240_000);

    function context(stellarTechLevel = ryll.techLevel): ShipPurchaseContext {
        return {
            currentShip: shuttle,
            outfits: new Map(Object.entries(shuttle.outfits)),
            getOutfit: id => outfits.get(id),
            credits: 25_000,
            stellarTechLevel,
        };
    }

    it('is the TechLevel-5 port the rig used', () => {
        expect(ryll.name).toBe('Ryll');
        expect(ryll.techLevel).toBe(5);
        expect(ryll.flags.hasShipyard).toBeTrue();
        expect(shuttle.name).toBe('Shuttle');
        expect(shuttle.price).toBe(10_000);
    });

    it('trades the new pilot\'s Shuttle in for 4,410', () => {
        expect(tradeInValue(context())).toBe(4_410);
    });

    it('asks the Ship Price the original asked for every hull read',
        async () => {
            const gameData = await getIntegrationGameData();
            for (const [id, name, price] of MEASURED) {
                const ship = await gameData.data.Ship.get(id);
                expect(ship.name).withContext(id).toBe(name);
                expect(shipListPrice(ship, context())).withContext(name)
                    .toBe(price);
                expect(shipPurchasePrice(ship, context())).withContext(name)
                    .toBe(price - 4_410);
            }
        });

    it('asks the list Cost at Earth (TechLevel 7), trades in for 5,000 and '
        + 'charges nothing for a used Shuttle cheaper than that', async () => {
        const gameData = await getIntegrationGameData();
        const earth = await gameData.data.Planet.get('nova:128');
        expect(earth.techLevel).toBe(7);
        const atEarth = context(earth.techLevel);
        expect(tradeInValue(atEarth)).toBe(5_000);
        for (const [id, price] of EARTH_MEASURED) {
            const ship = await gameData.data.Ship.get(id);
            expect(shipListPrice(ship, atEarth)).withContext(id).toBe(price);
            expect(shipPurchasePrice(ship, atEarth)).withContext(id)
                .toBe(Math.max(0, price - 5_000));
        }
    });
});
