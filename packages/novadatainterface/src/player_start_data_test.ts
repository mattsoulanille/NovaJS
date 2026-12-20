import 'jasmine';
import {
    DEFAULT_COMMODITY_BASE_PRICES, getDefaultPlayerStartData,
    parseCommodityBasePrices,
} from './player_start_data.js';

describe('parseCommodityBasePrices (STR# 4004, #311)', () => {
    it('reads the six prices as whole credits', () => {
        expect(parseCommodityBasePrices(
            ['60', '400', '700', '1000', '250', '500']))
            .toEqual([60, 400, 700, 1000, 250, 500]);
        expect(parseCommodityBasePrices([' 75 ', '0350']).slice(0, 2))
            .toEqual([75, 350]);
    });

    it('is the stock table when there is no STR# 4004', () => {
        expect(parseCommodityBasePrices(undefined))
            .toEqual([75, 350, 750, 900, 200, 550]);
        expect(parseCommodityBasePrices([]))
            .toEqual([...DEFAULT_COMMODITY_BASE_PRICES]);
        expect(getDefaultPlayerStartData().commodityBasePrices)
            .toEqual([75, 350, 750, 900, 200, 550]);
    });

    it('falls back per commodity for a short or unreadable entry', () => {
        // Three strings: the other three keep their stock prices.
        expect(parseCommodityBasePrices(['10', '20', '30']))
            .toEqual([10, 20, 30, 900, 200, 550]);
        expect(parseCommodityBasePrices(
            ['', 'cheap', '0', '-5', '1,000', '12.5']))
            .toEqual([75, 350, 750, 900, 200, 550]);
    });

    it('ignores strings past the sixth', () => {
        expect(parseCommodityBasePrices(
            ['1', '2', '3', '4', '5', '6', '7', '8']))
            .toEqual([1, 2, 3, 4, 5, 6]);
    });

    it('never hands out the shared stock table itself', () => {
        const prices = parseCommodityBasePrices(undefined);
        prices[0] = 1;
        expect(DEFAULT_COMMODITY_BASE_PRICES[0]).toBe(75);
    });
});
