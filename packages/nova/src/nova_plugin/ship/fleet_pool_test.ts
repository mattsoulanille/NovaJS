import 'jasmine';
import {
    addToPool, keptAfterLeaving, leavePool, poolGoods, PoolHold,
    removeFromPool, stowPool,
} from './fleet_pool.js';
import { cargoUsed } from './cargo_plugin.js';

/**
 * The fleet's goods as ONE POOL (reference "Fleet cargo fill and drain
 * order, cargofirst", 2026-11-29): the Kit Lancer's 200 t hold plus hired
 * escorts of 50 t (red) and 30 t (blue), every number below read off the
 * original's exchange or a pulled pilot.
 */
const FOOD = 'cargo:0';
const IND = 'cargo:1';
const MED = 'cargo:2';

function hold(capacity: number, cargo: [string, number][] = []): PoolHold {
    return { capacity, cargo: new Map(cargo) };
}

/** The original's "Free cargo space in your ship" for this fleet. */
function shipFree(ship: PoolHold): number {
    return ship.capacity - cargoUsed(ship.cargo);
}

describe('the fleet cargo pool', () => {
    it('fills the escorts first: the ship line stays at the whole hull until '
        + 'the escorts are full (cf_a: 70 -> 80 -> 90 -> 100 t food)', () => {
            const ship = hold(200);
            const escorts = [hold(50), hold(30)];
            expect(addToPool(ship, escorts, FOOD, 70)).toBe(70);
            expect(shipFree(ship)).toBe(200);
            for (const free of [200, 190, 180]) {
                expect(addToPool(ship, escorts, FOOD, 10)).toBe(10);
                expect(shipFree(ship)).toBe(free);
            }
            // Medical lands in the ship: the escorts are full.
            addToPool(ship, escorts, MED, 20);
            expect(shipFree(ship)).toBe(160);
            expect(cargoUsed(escorts[0]!.cargo)).toBe(50);
            expect(cargoUsed(escorts[1]!.cargo)).toBe(30);
        });

    it('gives the ship its space back first and re-stows, whichever good is '
        + 'sold (cf_a: 100 food + 20 medical, selling food 170 / 180 / 190, '
        + 'then medical 200 / 200)', () => {
            const ship = hold(200);
            const escorts = [hold(50), hold(30)];
            addToPool(ship, escorts, FOOD, 100);
            addToPool(ship, escorts, MED, 20);
            for (const free of [170, 180, 190]) {
                expect(removeFromPool(ship, escorts, FOOD, 10)).toBe(10);
                expect(shipFree(ship)).toBe(free);
            }
            for (const free of [200, 200]) {
                expect(removeFromPool(ship, escorts, MED, 10)).toBe(10);
                expect(shipFree(ship)).toBe(free);
            }
            expect(poolGoods(ship, escorts)).toEqual(new Map([[FOOD, 70]]));
        });

    it('never moves mission cargo out of the player\'s hold', () => {
        const ship = hold(100, [['mission:nova:700', 40], [FOOD, 30]]);
        const escorts = [hold(20)];
        stowPool(ship, escorts);
        expect(ship.cargo.get('mission:nova:700')).toBe(40);
        expect(ship.cargo.get(FOOD)).toBe(10);
        expect(escorts[0]!.cargo.get(FOOD)).toBe(20);
        expect(addToPool(ship, escorts, 'mission:nova:701', 5)).toBe(0);
    });

    it('leaves the ship\'s room for mission cargo: goods bought with escorts '
        + 'along take the ship\'s space only past the escorts\'', () => {
            const ship = hold(50);
            const escorts = [hold(100)];
            addToPool(ship, escorts, FOOD, 100);
            // A 50 t mission still fits the player's own hold.
            expect(shipFree(ship)).toBe(50);
        });

    describe('when an escort leaves', () => {
        it('takes floor(held x its hold / the fleet\'s) of each good '
            + '(measured)', () => {
                // cf_a: 70 t food, the 50 t red of 280 released -> 58.
                expect(keptAfterLeaving(70, 50, 280)).toBe(58);
                // cf_c, red first: 21 / 14 / 35 -> 18 / 12 / 29 ...
                expect(keptAfterLeaving(21, 50, 280)).toBe(18);
                expect(keptAfterLeaving(14, 50, 280)).toBe(12);
                expect(keptAfterLeaving(35, 50, 280)).toBe(29);
                // ...then the 30 t blue of 230 -> 16 / 11 / 26.
                expect(keptAfterLeaving(18, 30, 230)).toBe(16);
                expect(keptAfterLeaving(12, 30, 230)).toBe(11);
                expect(keptAfterLeaving(29, 30, 230)).toBe(26);
            });

        it('repacks what is kept escorts-first and leaves the share with the '
            + 'leaver (cf_c end to end)', () => {
                const ship = hold(200);
                const red = hold(50);
                const blue = hold(30);
                addToPool(ship, [red, blue], FOOD, 21);
                addToPool(ship, [red, blue], IND, 14);
                addToPool(ship, [red, blue], MED, 35);

                leavePool(ship, [blue], red);
                expect(poolGoods(ship, [blue])).toEqual(new Map([
                    [FOOD, 18], [IND, 12], [MED, 29]]));
                expect(cargoUsed(blue.cargo)).toBe(30);
                // The trade-1 shot: 171 free in the ship and the fleet.
                expect(shipFree(ship)).toBe(171);
                expect(cargoUsed(red.cargo)).toBe(70 - 59);

                leavePool(ship, [], blue);
                expect(poolGoods(ship, [])).toEqual(new Map([
                    [FOOD, 16], [IND, 11], [MED, 26]]));
                expect(shipFree(ship)).toBe(147);
            });

        it('keeps floor(held x the staying space / the fleet\'s) when the '
            + 'escort is DESTROYED (measured, blc_kill)', () => {
                // 21 / 14 / 35, the 50 t red of 280 destroyed -> 17 / 11 / 28.
                expect(keptAfterLeaving(21, 50, 280, 'lost')).toBe(17);
                expect(keptAfterLeaving(14, 50, 280, 'lost')).toBe(11);
                expect(keptAfterLeaving(35, 50, 280, 'lost')).toBe(28);
                // A whole share: the two rules agree.
                expect(keptAfterLeaving(56, 50, 280, 'lost')).toBe(46);
                expect(keptAfterLeaving(56, 50, 280)).toBe(46);

                const ship = hold(200);
                const red = hold(50);
                const blue = hold(30);
                addToPool(ship, [red, blue], FOOD, 21);
                addToPool(ship, [red, blue], IND, 14);
                addToPool(ship, [red, blue], MED, 35);
                leavePool(ship, [blue], red, 'lost');
                expect(poolGoods(ship, [blue])).toEqual(new Map([
                    [FOOD, 17], [IND, 11], [MED, 28]]));
                // The HUD after the kill: Free 174 (230 - 56).
                expect(shipFree(ship) + 30 - cargoUsed(blue.cargo)).toBe(174);
            });

        it('keeps everything when no hold leaves, nothing when all of it does',
            () => {
                expect(keptAfterLeaving(9, 0, 100)).toBe(9);
                expect(keptAfterLeaving(9, 100, 100)).toBe(0);
                expect(keptAfterLeaving(9, 0, 100, 'lost')).toBe(9);
                expect(keptAfterLeaving(9, 100, 100, 'lost')).toBe(0);
            });
    });
});
