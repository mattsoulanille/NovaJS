import 'jasmine';
import { DUDE_BOOTY } from 'novadatainterface/dude_data';
import { Entity } from 'nova_ecs/entity';
import { creditBooty } from './boarding_component.js';
import {
    BootyComponent, bootyCargo, bootyCredits, bootyGrant, markDudeBooty,
    markPersBooty,
} from './booty.js';

/** #305: what a boarded ship yields, from its düde or its përs. */
describe('booty (düde Flags, përs Credits and grants)', () => {
    describe('the money', () => {
        it('is the price rule only for a düde with 0x0040', () => {
            expect(bootyCredits({ flags: DUDE_BOOTY.money }, 750_000, 0.5))
                .toBe(creditBooty(750_000, 0.5));
            expect(bootyCredits({ flags: DUDE_BOOTY.food | DUDE_BOOTY.money },
                50_000, 0)).toBe(1_250);
        });

        it('is nothing for a düde without it (reference wave 24: '
            + '"Credits None")', () => {
            expect(bootyCredits({ flags: 0 }, 750_000, 0.5)).toBe(0);
            expect(bootyCredits({ flags: DUDE_BOOTY.food }, 750_000, 0.5))
                .toBe(0);
        });

        it('is a person\'s Credits +/- 25%, whatever the hull costs', () => {
            expect(bootyCredits({ credits: 4000 }, 750_000, 0)).toBe(3000);
            expect(bootyCredits({ credits: 4000 }, 750_000, 0.5)).toBe(4000);
            expect(bootyCredits({ credits: 4000 }, 750_000, 0.999999))
                .toBe(5000);
            expect(bootyCredits({ credits: 0 }, 750_000, 0.5)).toBe(0);
        });

        it('stays the price rule for a ship with no düde or përs', () => {
            expect(bootyCredits(undefined, 750_000, 0.5))
                .toBe(creditBooty(750_000, 0.5));
        });
    });

    describe('the cargo', () => {
        it('fills the upper half of the hull\'s space with the düde\'s '
            + 'commodity (reference: 25-49 t of food in a 50 t hulk)', () => {
            expect(bootyCargo({ flags: DUDE_BOOTY.food }, 50, 0, 0))
                .toEqual(['cargo:0', 25]);
            expect(bootyCargo({ flags: DUDE_BOOTY.food }, 50, 0, 0.999999))
                .toEqual(['cargo:0', 49]);
            expect(bootyCargo({ flags: DUDE_BOOTY.metal }, 30, 0.9, 0.5))
                .toEqual(['cargo:4', 22]);
        });

        it('draws ONE commodity of a düde that carries several', () => {
            const flags = DUDE_BOOTY.industrial | DUDE_BOOTY.luxury
                | DUDE_BOOTY.equipment | DUDE_BOOTY.money;
            const drawn = new Set<string>();
            for (let i = 0; i < 30; i++) {
                drawn.add(bootyCargo({ flags }, 40, i / 30, 0.5)![0]);
            }
            expect([...drawn].sort())
                .toEqual(['cargo:1', 'cargo:3', 'cargo:5']);
        });

        it('is nothing without a cargo bit, without a hold, for a person '
            + 'and for a ship with no düde', () => {
            expect(bootyCargo({ flags: DUDE_BOOTY.money }, 50, 0.5, 0.5))
                .toBeUndefined();
            expect(bootyCargo({ flags: 0 }, 50, 0.5, 0.5)).toBeUndefined();
            expect(bootyCargo({ flags: DUDE_BOOTY.food }, 0, 0.5, 0.5))
                .toBeUndefined();
            expect(bootyCargo({ credits: 4000 }, 50, 0.5, 0.5))
                .toBeUndefined();
            expect(bootyCargo(undefined, 50, 0.5, 0.5)).toBeUndefined();
        });
    });

    describe('a person\'s grant', () => {
        const grant = (count: number, chance: number, outfits = ['o:1']) =>
            ({ credits: 0, grant: { outfits, count, chance } });

        it('is rolled against GrantProb', () => {
            expect(bootyGrant(grant(1, 50), 0.49, 0, 0))
                .toEqual({ outfit: 'o:1', count: 1 });
            expect(bootyGrant(grant(1, 50), 0.5, 0, 0)).toBeUndefined();
            expect(bootyGrant(grant(1, 100), 0.999999, 0, 0)).toBeDefined();
            expect(bootyGrant(grant(1, 0), 0, 0, 0)).toBeUndefined();
        });

        it('gives between GrantCount / 2 and GrantCount', () => {
            const counts = new Set<number>();
            for (let i = 0; i < 40; i++) {
                counts.add(bootyGrant(grant(4, 100), 0, 0, i / 40)!.count);
            }
            expect([...counts].sort()).toEqual([2, 3, 4]);
            expect(bootyGrant(grant(5, 100), 0, 0, 0)!.count).toBe(3);
            expect(bootyGrant(grant(1, 100), 0, 0, 0.999999)!.count).toBe(1);
        });

        it('chooses one outfit of the class', () => {
            const outfits = ['o:1', 'o:2', 'o:3'];
            const drawn = new Set<string>();
            for (let i = 0; i < 30; i++) {
                drawn.add(bootyGrant(grant(1, 100, outfits), 0, i / 30, 0)!
                    .outfit);
            }
            expect([...drawn].sort()).toEqual(outfits);
        });

        it('is nothing for a ship that has none', () => {
            expect(bootyGrant({ credits: 4000 }, 0, 0, 0)).toBeUndefined();
            expect(bootyGrant({ flags: 0x7f }, 0, 0, 0)).toBeUndefined();
            expect(bootyGrant(undefined, 0, 0, 0)).toBeUndefined();
            expect(bootyGrant(grant(1, 100, []), 0, 0, 0)).toBeUndefined();
        });
    });

    it('stamps a düde\'s booty bits (0 included) and a person\'s share', () => {
        const dudeShip = new Entity();
        // 0x0100 (immune to the player) is not booty.
        markDudeBooty(dudeShip, { booty: 0x0141 });
        expect(dudeShip.components.get(BootyComponent)).toEqual({ flags: 0x41 });
        const plain = new Entity();
        markDudeBooty(plain, {});
        expect(plain.components.get(BootyComponent)).toEqual({ flags: 0 });
        const person = new Entity();
        markPersBooty(person, { credits: -5 });
        expect(person.components.get(BootyComponent)).toEqual({ credits: 0 });
    });
});
