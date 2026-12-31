import 'jasmine';
import { getSyntheticGameData } from '../communication/simulation_test_fixture.js';
import { makeSystem } from '../nova_plugin/make_system.js';
import { buildSystemOrder, engineSystemOrder } from './system_order.js';

describe('the system order for the Rust engine', () => {
    it('is that of every world of this build', async () => {
        const gameData = await getSyntheticGameData();
        const order = await buildSystemOrder();
        expect(order.length).toBeGreaterThan(100);
        for (const system of (await gameData.ids).System) {
            for (const platform of ['worker', 'node'] as const) {
                const world = await makeSystem(system, gameData, platform);
                expect(engineSystemOrder(world.systemNames))
                    .withContext(`${system} ${platform}`).toEqual(order);
            }
        }
    });

    it('leaves out only systems that there are', async () => {
        const gameData = await getSyntheticGameData();
        const [system] = (await gameData.ids).System;
        const all = (await makeSystem(system!, gameData, 'node')).systemNames;
        // A name in NOT_IN_RUST that no system has would do nothing.
        expect(all.filter(name => !engineSystemOrder(all).includes(name))).toEqual(['ReturnToQueue']);
    });
});
