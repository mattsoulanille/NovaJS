import 'jasmine';
import { FLEET_NO_CARGO, fleetCargoProse } from './player_info.js';

/**
 * The player-info Cargo page with cargo-carrying escorts along, as the
 * original prints it (reference "Fleet cargo fill and drain order,
 * cargofirst", cf_b: Kit Lancer 200 t + escorts of 50 t and 30 t, 70 t of
 * food in the pool, all of it in the escorts).
 */
describe('the player-info Cargo page with a cargo fleet', () => {
    it('lists the FLEET\'s cargo and its free space, the ship\'s in brackets',
        () => {
            expect(fleetCargoProse(['70 tons of food.'], 210, 200)).toEqual([
                'Current cargo in your fleet:',
                '70 tons of food.',
                'Free cargo space in your fleet: 210 tons '
                + '(200 tons free in your ship)',
            ]);
        });

    it('says so in one line with nothing aboard any of the fleet\'s ships '
        + '(after the jettison)', () => {
            expect(fleetCargoProse(undefined, 280, 200))
                .toEqual([FLEET_NO_CARGO]);
            expect(FLEET_NO_CARGO)
                .toBe("You don't have any cargo aboard your fleet's ships");
        });
});
