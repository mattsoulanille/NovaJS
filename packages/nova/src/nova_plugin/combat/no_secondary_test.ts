import 'jasmine';
import { World } from 'nova_ecs/world';
import { SYNTHETIC } from 'novaparse/synthetic/universe';
import { applyInputRecords } from '../../communication/simulation_input.js';
import {
    getSyntheticGameData,
} from '../../communication/simulation_test_fixture.js';
import { ControlAction } from '../core/index.js';
import { makeSystem } from '../make_system.js';
import { ControlledByComponent } from '../player/index.js';
import { makeShip, WeaponsStateComponent } from '../ship/index.js';
import { completeEntity } from '../spawn/index.js';
import { ActiveSecondaryWeapon } from './index.js';

/**
 * #482: with the secondary trigger held, selecting "no secondary" left the
 * old weapon firing until the next control event.
 */
describe('selecting a secondary with its trigger held', () => {
    const SHIP = 'ship';
    const { missile } = SYNTHETIC.weapons;
    let world: World;
    let tick: number;

    beforeEach(async () => {
        const gameData = await getSyntheticGameData();
        world = await makeSystem(SYNTHETIC.systems.thessaly, gameData,
            'node', { npcs: false });
        // Twin blasters (primary) and a missile rack (its one secondary).
        const ship = makeShip(await gameData.data.Ship.get(
            SYNTHETIC.ships.corsair));
        ship.components.set(ControlledByComponent, { peerId: 'a' });
        await completeEntity(world, ship);
        world.entities.set(SHIP, ship);
        tick = 0;
        world.step();
    });

    function control(action: ControlAction, state: 'start' | false) {
        tick++;
        applyInputRecords(world, [{
            tick, peerId: 'a', seq: tick,
            inputs: [{ kind: 'control', events: [{ action, state }] }],
        }]);
        world.step();
    }
    const components = () => world.entities.get(SHIP)!.components;
    const selected = () => components().get(ActiveSecondaryWeapon)!.secondary;
    const firing = () => [...components().get(WeaponsStateComponent)!]
        .filter(([, state]) => state.firing).map(([id]) => id);

    for (const off of ['nextSecondary', 'previousSecondary',
        'resetSecondary'] as const) {
        it(`${off} to "none" stops the old weapon at once`, () => {
            control('nextSecondary', 'start');
            control('nextSecondary', false);
            expect(selected()).toBe(missile);
            control('fireSecondary', 'start');
            expect(firing()).toEqual([missile]);

            control(off, 'start');
            expect(selected()).toBeNull();
            expect(firing()).toEqual([]);
            control(off, false);
            expect(firing()).toEqual([]);
        });
    }

    it('a held trigger fires the weapon switched to', () => {
        control('fireSecondary', 'start');
        expect(selected()).toBeNull();
        expect(firing()).toEqual([]);
        control('nextSecondary', 'start');
        expect(selected()).toBe(missile);
        expect(firing()).toEqual([missile]);
    });

    it('leaves the primary trigger alone', () => {
        control('nextSecondary', 'start');
        control('nextSecondary', false);
        control('fireSecondary', 'start');
        control('firePrimary', 'start');
        control('resetSecondary', 'start');
        expect(firing()).toEqual([SYNTHETIC.weapons.blaster]);
    });
});
