import 'jasmine';
import { OutfitData, getDefaultOutfitData } from 'novadatainterface/outfit_data';
import { ShipData, getDefaultShipData } from 'novadatainterface/ship_data';
import { hirePrice } from './hire_escort.js';
import {
    floorShopPrice, modifiedPrice, stellarShipPrice, techMarkdownPercent,
    UNMODIFIED_PRICE_MOD,
} from './price_mod.js';
import {
    outfitPrice, outfitResaleValue, sellRefund,
} from './outfitter_rules.js';
import {
    ShipPurchaseContext, shipListPrice, shipPurchasePrice, tradeInValue,
} from './shipyard_rules.js';

/**
 * The ränk PriceMod as the shops see it: one price function (price_mod.ts's
 * modifiedPrice) behind the shipyard's ship price and the bar's hire fee —
 * and NOT behind the outfitter, per Matthew's ruling that at Extra Outfits'
 * Spica Shipyard "while ships should be free, building materials and outfits
 * should NOT be". price_mod.ts writes up the plug-in data that settles it.
 */

function ship(price: number, id = 'nova:200'): ShipData {
    return { ...getDefaultShipData(), id, price };
}

function outfit(price: number, id = 'nova:300'): OutfitData {
    return { ...getDefaultOutfitData(), id, price };
}

/** A purchase context flying a worthless hull, so the trade-in is 0. */
function purchaseContext(priceMod?: number): ShipPurchaseContext {
    return {
        currentShip: ship(0, 'nova:199'),
        outfits: new Map(),
        getOutfit: () => undefined,
        credits: 100_000_000,
        priceMod,
    };
}

describe('modifiedPrice', () => {
    it('leaves the list price alone at 100 (and with no modifier)', () => {
        expect(UNMODIFIED_PRICE_MOD).toBe(100);
        expect(modifiedPrice(12_345)).toBe(12_345);
        expect(modifiedPrice(12_345, 100)).toBe(12_345);
    });

    it('halves at 50 and doubles at 200', () => {
        expect(modifiedPrice(12_345, 50)).toBe(6_172); // floored
        expect(modifiedPrice(12_345, 200)).toBe(24_690);
    });

    it('floors to whole credits and never goes negative', () => {
        expect(modifiedPrice(99, 50)).toBe(49);
        expect(modifiedPrice(1, 50)).toBe(0);
        expect(modifiedPrice(0, 50)).toBe(0);
    });

    it('is free once the modifier is small enough to floor to zero', () => {
        // Extra Outfits' four compounding PriceMod-1 Spica ranks.
        const spica = 1e-6;
        expect(modifiedPrice(12_000_000, spica)).toBe(0);
        expect(modifiedPrice(2_000, spica)).toBe(0);
    });
});

describe('the tech-level markdown (reference "Hire fees and the tech-level '
    + 'markdown (hirefee)")', () => {
    it('takes 3% off a hull per level the stellar has above it', () => {
        expect(techMarkdownPercent(1, 5, 12_345)).toBe(88);
        expect(techMarkdownPercent(3, 5, 10_000)).toBe(94);
        expect(techMarkdownPercent(4, 5, 80_000)).toBe(97);
        expect(techMarkdownPercent(5, 5, 250_000)).toBe(100);
        // A SpecialTech hull above the stellar's level: no markup.
        expect(techMarkdownPercent(100, 5, 350_000)).toBe(100);
        // No docked stellar: no markdown.
        expect(techMarkdownPercent(1, undefined, 12_345)).toBe(100);
        // Hulls costing 15 and 7 were not marked down; 150 was.
        expect(techMarkdownPercent(1, 5, 15)).toBe(100);
        expect(techMarkdownPercent(1, 5, 150)).toBe(88);
        // Soth (TechLevel 3): a TechLevel-1 hull at 94%.
        expect(techMarkdownPercent(1, 3, 12_345)).toBe(94);
        // TechLevel 6 (New England, Rebel I) and 7 (Earth): none at all.
        expect(techMarkdownPercent(1, 6, 12_345)).toBe(100);
        expect(techMarkdownPercent(3, 7, 10_000)).toBe(100);
    });

    it('floors to whole credits, tens from 100, three figures from 1,000',
        () => {
            expect(floorShopPrice(66)).toBe(66);
            expect(floorShopPrice(6.6)).toBe(6);
            expect(floorShopPrice(439.56)).toBe(430);
            expect(floorShopPrice(884.4)).toBe(880);
            expect(floorShopPrice(4_695.3)).toBe(4_690);
            expect(floorShopPrice(16_975)).toBe(16_900);
            expect(floorShopPrice(869_136.4)).toBe(869_000);
            expect(floorShopPrice(-5)).toBe(0);
        });

    // Ship Price in New Ireland's shipyard (TechLevel 5): [Cost, shïp
    // TechLevel, price, price with the PriceMod-50 Wild Geese rank].
    const NEW_IRELAND_YARD: [number, number, number | undefined,
        number | undefined][] = [
            [17_500, 4, 16_900, undefined],    // Heavy Shuttle
            [75_000, 4, 72_700, 36_300],       // Heavy Shuttle, used
            [80_000, 4, 77_600, 38_800],       // Viper
            [150_000, 4, 145_000, 72_700],     // Terrapin
            [110_000, 4, undefined, 53_300],   // Terrapin, used
            [350_000, 5, 350_000, 175_000],    // Valkyrie
            [200_000, 5, 200_000, undefined],  // Valkyrie, used (poor)
            [600_000, 5, undefined, 300_000],  // Valkyrie, used (upgraded)
            [60_000, 3, undefined, 28_200],    // Shuttle, used (upgraded)
            [250_000, 5, undefined, 125_000],  // Lightning
            [150_000, 3, 141_000, 70_500],     // Asteroid Miner
            [750_000, 32, undefined, 375_000], // Mod Starbridge (SpecialTech)
            [300_000, 5, 300_000, 150_000],    // Thunderhead
            [987_655, 1, 869_000, 434_000],    // the rig's TechLevel-1 hulls
            [123_456, 1, 108_000, 54_300],
            [99_999, 1, 87_900, 43_900],
            [12_345, 1, 10_800, 5_430],
            [1_005, 1, 880, 440],
            [999, 1, undefined, 430],
            [500, 1, undefined, 220],
            [150, 1, undefined, 66],
            [15, 1, 15, 7],
            [7, 1, 7, undefined],
        ];

    it('prices every hull New Ireland\'s shipyard showed', () => {
        for (const [cost, techLevel, plain, ranked] of NEW_IRELAND_YARD) {
            if (plain !== undefined) {
                expect(stellarShipPrice(cost, techLevel, 5))
                    .withContext(`${cost} TL${techLevel}`).toBe(plain);
            }
            if (ranked !== undefined) {
                expect(stellarShipPrice(cost, techLevel, 5, 50))
                    .withContext(`${cost} TL${techLevel} PriceMod 50`)
                    .toBe(ranked);
            }
        }
    });

    it('marks down only at a stellar of TechLevel 5 or less', () => {
        // [stellar TechLevel, port, HF 987655 / HF 12345 / HF 999 prices].
        const ports: [number, string, number, number, number][] = [
            [3, 'Soth', 928_000, 11_600, 930],
            [5, 'Ryll / Hearth / New Ireland', 869_000, 10_800, 870],
            [6, 'New England / Rebel I', 987_000, 12_300, 990],
            [7, 'Earth', 987_000, 12_300, 990],
        ];
        for (const [level, port, big, mid, small] of ports) {
            expect([987_655, 12_345, 999].map(
                cost => stellarShipPrice(cost, 1, level)))
                .withContext(port).toEqual([big, mid, small]);
        }
    });

    // Reference "The tech-level markdown edge (techedge)": ONE run-only
    // stellar, independent, no SpecialTech, whose TechLevel alone changed
    // between runs, selling the same hulls. [stellar TechLevel, the Ship
    // Price of: T1 100,000 / T1 123,456 / T1 999 / T1 150 / T1 100 / T1 99 /
    // T2 100,000 / T2 54,321 / T3 100,000 / T3 87,654 / T4 100,000 /
    // T5 100,000 (absent where the stellar's level is below the hull's)].
    const TECHEDGE: [number, (number | undefined)[]][] = [
        [3, [94_000, 116_000, 930, 140, 94, 99, 97_000, 52_600, 100_000,
            87_600, undefined, undefined]],
        [4, [91_000, 112_000, 900, 130, 91, 99, 94_000, 51_000, 97_000,
            85_000, 100_000, undefined]],
        [5, [88_000, 108_000, 870, 130, 88, 99, 91_000, 49_400, 94_000,
            82_300, 97_000, 100_000]],
        [6, [100_000, 123_000, 990, 150, 100, 99, 100_000, 54_300, 100_000,
            87_600, 100_000, 100_000]],
        [7, [100_000, 123_000, 990, 150, 100, 99, 100_000, 54_300, 100_000,
            87_600, 100_000, 100_000]],
        [8, [100_000, 123_000, 990, 150, 100, 99, 100_000, 54_300, 100_000,
            87_600, 100_000, 100_000]],
        [10, [100_000, 123_000, 990, 150, 100, 99, 100_000, 54_300, 100_000,
            87_600, 100_000, 100_000]],
    ];
    const TECHEDGE_HULLS: [number, number][] = [[100_000, 1], [123_456, 1],
        [999, 1], [150, 1], [100, 1], [99, 1], [100_000, 2], [54_321, 2],
        [100_000, 3], [87_654, 3], [100_000, 4], [100_000, 5]];

    it('marks down at TechLevel 3, 4 and 5 and never at 6, 7, 8 or 10, on '
        + 'one stellar whose TechLevel alone changed (techedge)', () => {
            for (const [level, prices] of TECHEDGE) {
                TECHEDGE_HULLS.forEach(([cost, hullLevel], i) => {
                    if (prices[i] === undefined) {
                        return;
                    }
                    expect(stellarShipPrice(cost, hullLevel, level))
                        .withContext(`TL${level} port, T${hullLevel} ${cost}`)
                        .toBe(prices[i]!);
                });
            }
            // The cost floor sits exactly at 100: 100 is marked down (88),
            // 99 never is.
            expect(techMarkdownPercent(1, 5, 100)).toBe(88);
            expect(techMarkdownPercent(1, 5, 99)).toBe(100);
        });

    it('floors even a price nothing bends (Earth, no rank)', () => {
        // Earth's shipyard asked these with no markdown and no rank.
        for (const [cost, price] of [[987_655, 987_000], [123_456, 123_000],
            [99_999, 99_900], [12_345, 12_300], [4_995, 4_990],
            [1_005, 1_000], [999, 990], [150, 150], [15, 15]]) {
            expect(stellarShipPrice(cost, 1, undefined))
                .withContext(`${cost}`).toBe(price);
        }
        expect(stellarShipPrice(12_345, 5, 5)).toBe(12_300);
    });

    it('reaches the shipyard\'s asking price and the bar\'s fee', () => {
        const hull: ShipData = { ...ship(12_345), techLevel: 1 };
        expect(shipListPrice(hull, {
            ...purchaseContext(50), stellarTechLevel: 5,
        })).toBe(5_430);
        expect(hirePrice(hull, 50, 5)).toBe(543);
    });
});

describe('the shipyard ship price', () => {
    it('scales the asking price by the PriceMod', () => {
        const target = ship(200_000);
        expect(shipListPrice(target, purchaseContext())).toBe(200_000);
        expect(shipListPrice(target, purchaseContext(50))).toBe(100_000);
        expect(shipListPrice(target, purchaseContext(1e-6))).toBe(0);
    });

    it('charges the modified asking price, and the Buy path and the '
        + 'displayed price are the same function', () => {
            const target = ship(200_000);
            const ctx = purchaseContext(50);
            expect(shipPurchasePrice(target, ctx))
                .toBe(shipListPrice(target, ctx));
            expect(shipPurchasePrice(target, purchaseContext(1e-6))).toBe(0);
        });

    it('scales the trade-in valuation by the PriceMod SQUARED (judgment '
        + 'call 9, measured)', () => {
            const ctx: ShipPurchaseContext = {
                ...purchaseContext(50),
                currentShip: ship(400_000, 'nova:199'),
            };
            // 25% of 400,000 is 100,000; a PriceMod of 50 quarters it.
            expect(tradeInValue(ctx)).toBe(25_000);
            // ... and the trade-in never pays out cash, only offsets.
            expect(shipPurchasePrice(ship(40_000), ctx)).toBe(0);
        });

    it('reproduces the three trade-ins the original offered (hirefee)', () => {
        // The base pilot's Shuttle (Cost 10,000, TechLevel 3) with one
        // Light Blaster (5,000): a 5,000 valuation.
        const blaster = outfit(5_000, 'nova:128');
        const base: ShipPurchaseContext = {
            currentShip: { ...ship(10_000, 'nova:128'), techLevel: 3 },
            outfits: new Map([['nova:128', 1]]),
            getOutfit: () => blaster,
            credits: 900_000,
        };
        expect(tradeInValue(base)).toBe(5_000);
        // New Ireland (TechLevel 5): 0.94 squared.
        expect(tradeInValue({ ...base, stellarTechLevel: 5 })).toBe(4_410);
        // ... with the Knight of Red Branch (PriceMod 50): 0.47 squared.
        expect(tradeInValue({ ...base, stellarTechLevel: 5, priceMod: 50 }))
            .toBe(1_100);
        // Earth with the Federation Commander (PriceMod 85), no markdown.
        expect(tradeInValue({ ...base, priceMod: 85, stellarTechLevel: 7 }))
            .toBe(3_610);
        // No markdown on the Shuttle at Soth (3) or New England (6).
        expect(tradeInValue({ ...base, stellarTechLevel: 3 })).toBe(5_000);
        expect(tradeInValue({ ...base, stellarTechLevel: 6 })).toBe(5_000);
        // techedge's one stellar at TechLevel 4: 0.97 squared (4,704.5).
        expect(tradeInValue({ ...base, stellarTechLevel: 4 })).toBe(4_700);
    });
});

describe('the outfitter item price', () => {
    it('is the oütf Cost as written, with NO PriceMod applied', () => {
        const item = outfit(5_000);
        expect(outfitPrice(item)).toBe(5_000);
        // outfitPrice takes no MODIFIER at all: the only thing a caller can
        // pass besides the outfit is the HULL it goes on, which exists for
        // the oütf 0x0200 ship-mass-proportional rule (a property of the
        // item, not a discount) and leaves an unflagged item's price
        // alone. There is still no argument that bends a price. That is
        // the ruling expressed in the type, not just in the arithmetic.
        expect(outfitPrice.length).toBe(2);
        expect(outfitResaleValue.length).toBe(2);
        expect(sellRefund.length).toBe(3);
        const heavyHull = { ...getDefaultShipData() };
        heavyHull.physics = { ...heavyHull.physics, mass: 10_000 };
        expect(outfitPrice(item, heavyHull)).toBe(5_000);
    });

    it('is unaffected by the ranks that make Spica\'s SHIPS free', () => {
        // Same modifier, same session: the hull goes to zero, the item in
        // the shop next door does not budge. A 7,000,000 cr "Building
        // Materials °10000 tons°" package is exactly the case Matthew ruled
        // on — free materials would break the plug-in's economy loop.
        const spica = 1e-6;
        expect(shipListPrice(ship(12_000_000), purchaseContext(spica)))
            .toBe(0);
        expect(outfitPrice(outfit(7_000_000))).toBe(7_000_000);
        expect(outfitPrice(outfit(2_500))).toBe(2_500);
        expect(outfitPrice(outfit(2_250_000))).toBe(2_250_000);
    });

    it('keeps buy and sell-back symmetric, so a round trip never profits',
        () => {
            // Both ends quote the same unmodified Cost, which is what makes
            // the no-minting invariant hold by construction rather than by
            // two modifiers happening to agree.
            for (const price of [0, 1, 99, 5_000, 7_000_000]) {
                const item = outfit(price);
                expect(outfitResaleValue(item))
                    .toBeLessThanOrEqual(outfitPrice(item));
            }
            expect(outfitResaleValue(outfit(5_000))).toBe(2_500);
            expect(outfitResaleValue(outfit(4_001))).toBe(2_000); // floored
        });

    it('refunds a same-visit purchase at exactly what was paid', () => {
        const item = outfit(5_000);
        expect(sellRefund(item, { owned: 1, countOnEntry: 0, boughtThisVisit: 1 }).credited)
            .toBe(outfitPrice(item));
        expect(sellRefund(item, { owned: 1, countOnEntry: 1, boughtThisVisit: 0 }).credited)
            .toBe(outfitResaleValue(item));
    });
});

describe('the bar hire fee', () => {
    it('is 10% of the MODIFIED ship price', () => {
        const thunderhead = ship(300_000);
        expect(hirePrice(thunderhead)).toBe(30_000);
        expect(hirePrice(thunderhead, 100)).toBe(30_000);
        expect(hirePrice(thunderhead, 50)).toBe(15_000);
    });

    it('is zero when the modified price is zero', () => {
        // Every hull Extra Outfits' Spica Shipyard builds, at the four
        // compounded PriceMod-1 ranks: the player already paid to construct
        // them.
        for (const price of [2_000, 10_000, 350_000, 12_000_000]) {
            expect(hirePrice(ship(price), 1e-6)).toBe(0);
        }
    });
});
