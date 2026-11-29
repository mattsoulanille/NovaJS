import 'jasmine';
import { getDefaultShipData, ShipData } from 'novadatainterface/ship_data';
import {
    escortDailyFee, escortPayrollFee, escortSellValue, escortUpgradeCost,
    escortUpgradeShip, hirePrice,
} from './escort_fees.js';
import { hirePrice as hirePriceFromBar } from './hire_escort.js';

/**
 * ============================================================================
 * What an escort costs and what it is worth
 * ============================================================================
 *
 * escort_fees.ts owns FOUR numbers, and the point of these specs is that
 * each is exactly one rule, applied on the escort's CURRENT ship class:
 *
 *   hirePrice         a tenth of the stellar's ship price   [the bar]
 *   escortDailyFee    1% of the list Cost, floored          [measured]
 *   escortUpgradeCost shïp EscUpgrdCost, or 0 with no target
 *   escortSellValue   shïp EscSellValue, defaulting to 10% of the cost
 *
 * The Bible gives the last two verbatim; the first two are not in it and are
 * pinned by the original: its captures, and the reference's measurements
 * (reference "Escort wages (R12), wave 37": 1% of the hull's Cost a day,
 * for Costs from 1,000 to 1,000,000; reference "Hire fees and the
 * tech-level markdown (hirefee)": the fee is a tenth of the stellar's
 * marked-down ship price, the wage floors).
 */

function makeShip(ship: Partial<ShipData>): ShipData {
    return { ...getDefaultShipData(), ...ship };
}

describe('escort fees', () => {
    function ship(price: number, id = 'nova:307'): ShipData {
        return { ...getDefaultShipData(), id, price };
    }

    it('charges a day\'s wage of 1% of the list Cost', () => {
        const thunderhead = ship(320_000);
        expect(hirePrice(thunderhead)).toBe(32_000);
        expect(escortDailyFee(thunderhead)).toBe(3_200);
    });

    it('is 1% of the hull price, floored, at every scale', () => {
        // hirefee: Costs 12,345 and 99,999 drew 123 + 999 = 1,122 a day.
        expect(escortDailyFee(ship(12_345))).toBe(123);
        expect(escortDailyFee(ship(99_999))).toBe(999);
        expect(escortDailyFee(ship(9_995))).toBe(99); // a used Heavy Shuttle
        expect(escortDailyFee(ship(12_000_000))).toBe(120_000); // a Leviathan
        expect(escortDailyFee(ship(0))).toBe(0);
    });

    it('does NOT bend the wage by a stellar\'s ränk PriceMod, though the '
        + 'hire fee is bent', () => {
            // A discount is a thing a particular government's shops do; a
            // wage is drawn wherever the flock happens to be, including deep
            // space where no stellar's rules apply. Hiring at Spica's 1%
            // shipyard is cheap, but the pilot still eats.
            const leviathan = ship(12_000_000);
            expect(hirePrice(leviathan, 1)).toBe(12_000);
            expect(escortDailyFee(leviathan)).toBe(120_000);
            // The parameter is there for a caller genuinely quoting a shop
            // price, and then it does apply.
            expect(escortDailyFee(leviathan, 1)).toBe(1_200);
        });

    it('sums the payroll and skips a hull the data set cannot produce', () => {
        const ships = new Map([
            ['nova:307', ship(320_000, 'nova:307')],
            ['nova:335', ship(110_000, 'nova:335')],
        ]);
        expect(escortPayrollFee(['nova:307', 'nova:335'],
            id => ships.get(id))).toBe(3_200 + 1_100);
        // Two of the same class each draw their own wage.
        expect(escortPayrollFee(['nova:307', 'nova:307'],
            id => ships.get(id))).toBe(6_400);
        // Better to undercharge than to invent a fee for an unknown hull.
        expect(escortPayrollFee(['nova:307', 'nova:999'],
            id => ships.get(id))).toBe(3_200);
        expect(escortPayrollFee([], id => ships.get(id))).toBe(0);
    });
});

describe('hirePrice at a stellar (reference "Hire fees and the tech-level '
    + 'markdown (hirefee)")', () => {
    // [Cost, shïp TechLevel, fee at New Ireland (TechLevel 5), fee there
    // with the Knight of Red Branch rank (PriceMod 50) or undefined].
    type Row = [number, number, number | undefined, number | undefined];
    const NEW_IRELAND: Row[] = [
        [10_000, 3, 940, undefined],      // Shuttle
        [4_995, 3, 469, 234],              // Shuttle, used (poor)
        [9_995, 3, undefined, 469],       // Heavy Shuttle, used (poor)
        [2_000, 4, 194, 97],               // Cargo Drone
        [80_000, 4, 7_760, 3_880],         // Viper
        [150_000, 4, 14_500, undefined],   // Terrapin
        [110_000, 4, undefined, 5_330],   // Terrapin, used (poor)
        [400_000, 4, undefined, 19_400],  // Terrapin, used (upgraded)
        [250_000, 5, 25_000, 12_500],      // Lightning
        [350_000, 100, 35_000, undefined], // Wild Geese Lightning (SpecialTech)
        [600_000, 5, undefined, 30_000],  // Starbridge
        [750_000, 5, undefined, 37_500],  // IDA Frigate
        [987_655, 1, 86_900, 43_400],      // the rig's TechLevel-1 hulls
        [123_456, 1, 10_800, 5_430],
        [99_999, 1, 8_790, 4_390],
        [12_349, 1, 1_080, undefined],
        [12_345, 1, 1_080, 543],
        [12_341, 1, 1_080, undefined],
        [1_005, 1, 88, 44],
        [999, 1, undefined, 43],
        [500, 1, undefined, 22],
        [150, 1, undefined, 6],
        [15, 1, 1, 0],
        [7, 1, 0, undefined],
    ];

    it('matches every fee read at New Ireland, with and without the rank',
        () => {
            for (const [price, techLevel, fee, ranked] of NEW_IRELAND) {
                const hull = makeShip({ price, techLevel });
                if (fee !== undefined) {
                    expect(hirePrice(hull, undefined, 5))
                        .withContext(`${price} TL${techLevel}`).toBe(fee);
                }
                if (ranked !== undefined) {
                    expect(hirePrice(hull, 50, 5))
                        .withContext(`${price} TL${techLevel} PriceMod 50`)
                        .toBe(ranked);
                }
            }
        });

    it('is a tenth of the floored Cost where nothing marks it down', () => {
        // Earth, no rank: the fees read there.
        for (const [price, fee] of [[987_655, 98_700], [123_456, 12_300],
            [12_345, 1_230], [1_005, 100], [999, 99], [150, 15], [15, 1],
            [4_995, 499], [9_995, 999], [2_000, 200], [10_000, 1_000]]) {
            expect(hirePrice(makeShip({ price, techLevel: 1 })))
                .withContext(`${price}`).toBe(fee);
        }
    });
});

describe('hirePrice', () => {
    it('charges 10% of the ship price', () => {
        // bar/hire_escort/select_escort.png: a 2,000 cr Cargo Drone is
        // offered at "Hiring Price: 200 cr"; a 300,000 cr Thunderhead
        // hires for 30,000.
        expect(hirePrice(makeShip({ price: 2_000 }))).toBe(200);
        expect(hirePrice(makeShip({ price: 300_000 }))).toBe(30_000);
    });

    it('takes the ränk PriceMod on the ship price first', () => {
        // A discount rank makes hiring the pilot cheaper too, and the
        // Spica Shipyard's compounded 1e-6% makes it free.
        expect(hirePrice(makeShip({ price: 300_000 }), 50)).toBe(15_000);
        expect(hirePrice(makeShip({ price: 12_000_000 }), 1e-6)).toBe(0);
    });

    it('is ONE definition — the bar re-exports this module\'s', () => {
        // hire_escort.ts used to own it; it now re-exports, so the wage,
        // the upgrade cost and the resale value cannot drift from what the
        // player was charged at the bar.
        expect(hirePriceFromBar).toBe(hirePrice);
    });
});

describe('escortDailyFee: 1% of the hull\'s Cost a day (reference "Escort '
    + 'wages (R12), wave 37")', () => {
    it('matches every measured Cost, crew, Strength and mass alike', () => {
        // r12_a / r12_b: Costs 1,000 / 10,000 / 100,000 / 150,000 /
        // 1,000,000 drew 10 / 100 / 1,000 / 1,500 / 10,000 a day; crew 80,
        // Strength 400 and mass 400 changed nothing.
        for (const [price, wage] of [[1_000, 10], [10_000, 100],
            [100_000, 1_000], [150_000, 1_500], [1_000_000, 10_000]]) {
            expect(escortDailyFee(makeShip({ price })))
                .withContext(`${price}`).toBe(wage);
        }
        expect(escortDailyFee(makeShip({ price: 100_000, crew: 80,
            strength: 400 }))).toBe(1_000);
    });
});

describe('escortUpgradeShip / escortUpgradeCost', () => {
    it('offers no upgrade when the class has no UpgradeTo', () => {
        // The parser normalizes both of the Bible's sentinels (0 and -1)
        // to null, so there is one thing to test.
        const ship = makeShip({
            escortUpgradeShip: null, escortUpgradeCost: 50_000,
        });
        expect(escortUpgradeShip(ship)).toBeNull();
        // ...and no price, even though the field carries one.
        expect(escortUpgradeCost(ship)).toBe(0);
    });

    it('charges shïp EscUpgrdCost when there is a target class', () => {
        const ship = makeShip({
            escortUpgradeShip: 'nova:137', escortUpgradeCost: 50_000,
        });
        expect(escortUpgradeShip(ship)).toBe('nova:137');
        expect(escortUpgradeCost(ship)).toBe(50_000);
    });

    it('never pays the player to upgrade', () => {
        // A plug-in authoring a negative cost would otherwise hand out
        // credits on a path that only ever checks "can you afford it".
        expect(escortUpgradeCost(makeShip({
            escortUpgradeShip: 'nova:137', escortUpgradeCost: -5_000,
        }))).toBe(0);
    });
});

describe('escortSellValue', () => {
    it('pays the class\'s own EscSellValue when it is positive', () => {
        expect(escortSellValue(makeShip({
            price: 110_000, escortSellValue: 25_000,
        }))).toBe(25_000);
    });

    it('defaults to 10% of the ship\'s cost when EscSellValue <= 0', () => {
        // EVN Bible shïp EscSellValue: "If you input a number that's less
        // than or equal to zero here, Nova will default to 10% of the
        // ship's original cost."
        expect(escortSellValue(makeShip({
            price: 110_000, escortSellValue: 0,
        }))).toBe(11_000);
        expect(escortSellValue(makeShip({
            price: 110_000, escortSellValue: -1,
        }))).toBe(11_000);
    });

    it('floors the default and never goes negative', () => {
        // A hull the player got for nothing must not sell for a credit.
        expect(escortSellValue(makeShip({ price: 5, escortSellValue: 0 })))
            .toBe(0);
        expect(escortSellValue(makeShip({ price: 0, escortSellValue: 0 })))
            .toBe(0);
        expect(escortSellValue(makeShip({ price: 1_005, escortSellValue: 0 })))
            .toBe(100);
    });
});
