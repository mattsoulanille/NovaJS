import 'jasmine';
import { getDefaultJunkData, JunkData } from 'novadatainterface/junk_data';
import { getDefaultShipData } from 'novadatainterface/ship_data';
import { Entity } from 'nova_ecs/entity';
import { TimePlugin, useFixedTimestep } from 'nova_ecs/plugins/time_plugin';
import { World } from 'nova_ecs/world';
import { SimulationGameDataResource } from '../core/index.js';
import { ControlledByComponent } from '../player/index.js';
import { CargoComponent } from './cargo_plugin.js';
import { FlightFleet } from './fleet_holds.js';
import { PoolHold } from './fleet_pool.js';
import {
    JUNK_UPKEEP_EXTRA_DELAY_MS, JUNK_UPKEEP_EXTRA_EVERY,
    JUNK_UPKEEP_INTERVAL_MS, JunkFlags, junkUpkeepStep, junkUpkeepSteps,
    JunkUpkeepPlugin,
} from './junk_upkeep.js';
import { ShipPhysicsComponent } from './ship_plugin.js';

/**
 * jünk Flags 0x0001 (Tribbles) / 0x0002 (Perishable), reference "jünk that
 * multiplies or perishes (Gwaark Bacteria), gwaark" (2026-11-29): a flight
 * clock, one ton per step and per jünk type whatever the amount, both bits
 * cancel, nothing past a full hold.
 */
const TRIBBLES = 'junk:t:tribbles';
const PERISH = 'junk:t:perish';
const SMALL_TRIBBLES = 'junk:t:small-tribbles';
const SMALL_PERISH = 'junk:t:small-perish';
const BOTH = 'junk:t:both';
const PLAIN = 'junk:t:plain';

const FLAGS: Record<string, JunkFlags> = {
    't:tribbles': { multiplies: true, decays: false },
    't:small-tribbles': { multiplies: true, decays: false },
    't:perish': { multiplies: false, decays: true },
    't:small-perish': { multiplies: false, decays: true },
    't:both': { multiplies: true, decays: true },
    't:plain': { multiplies: false, decays: false },
};
const getJunk = (id: string) => FLAGS[id];

function hold(capacity: number, cargo: [string, number][] = []): PoolHold {
    return { capacity, cargo: new Map(cargo) };
}

function fleet(ship: PoolHold, escorts: PoolHold[] = []): FlightFleet {
    return { ship, escorts };
}

describe('junk upkeep (jünk Tribbles / Perishable flags)', () => {
    describe('junkUpkeepSteps', () => {
        it('counts a step at each multiple of the period crossed', () => {
            const p = JUNK_UPKEEP_INTERVAL_MS;
            expect(junkUpkeepSteps(0, 1)).toBe(0);
            expect(junkUpkeepSteps(p - 1, p)).toBe(1);
            expect(junkUpkeepSteps(p, p + 1)).toBe(0);
            expect(junkUpkeepSteps(p - 1, 3 * p)).toBe(3);
            expect(junkUpkeepSteps(5, 5)).toBe(0);
            expect(junkUpkeepSteps(10, 5)).toBe(0);
        });

        it('adds the extra step shortly after every fourth (gw_d: 5 t per '
            + '18.6 s)', () => {
                const p = JUNK_UPKEEP_INTERVAL_MS;
                const every = JUNK_UPKEEP_EXTRA_EVERY * p;
                const extra = every + JUNK_UPKEEP_EXTRA_DELAY_MS;
                expect(junkUpkeepSteps(extra - 1, extra)).toBe(1);
                expect(junkUpkeepSteps(every, extra - 1)).toBe(0);
                // Four periods of flight: 5 tons.
                expect(junkUpkeepSteps(1000, 1000 + every)).toBe(5);
                // gw_d: 25 t over the 20 periods from its first regular
                // step (frame 256) to the extra after its 20th (frame 2927).
                expect(junkUpkeepSteps(p - 1,
                    20 * p + JUNK_UPKEEP_EXTRA_DELAY_MS)).toBe(25);
            });
    });

    describe('junkUpkeepStep', () => {
        it('moves every flagged jünk by ONE ton, whatever the amount (gw_c: '
            + '1000 t and 10 t both +4 / -4)', () => {
                const ship = hold(3500, [[TRIBBLES, 1000], [PERISH, 1000],
                    [SMALL_TRIBBLES, 10], [SMALL_PERISH, 10], [BOTH, 100],
                    [PLAIN, 100]]);
                for (let i = 0; i < 4; i++) {
                    junkUpkeepStep(fleet(ship), getJunk);
                }
                expect(Object.fromEntries(ship.cargo)).toEqual({
                    [TRIBBLES]: 1004, [PERISH]: 996, [SMALL_TRIBBLES]: 14,
                    [SMALL_PERISH]: 6, [BOTH]: 100, [PLAIN]: 100,
                });
            });

        it('drops a perished jünk from the hold at 0 (gw_c: 6 t gone)', () => {
            const ship = hold(100, [[SMALL_PERISH, 1]]);
            expect(junkUpkeepStep(fleet(ship), getJunk)).toBeTrue();
            expect(ship.cargo.has(SMALL_PERISH)).toBeFalse();
            expect(junkUpkeepStep(fleet(ship), getJunk)).toBeFalse();
        });

        it('grows nothing past a full hold', () => {
            const ship = hold(100, [[TRIBBLES, 99], ['cargo:0', 1]]);
            expect(junkUpkeepStep(fleet(ship), getJunk)).toBeFalse();
            expect(ship.cargo.get(TRIBBLES)).toBe(99);
        });

        it('leaves standard and mission cargo, and unknown jünk, alone', () => {
            const ship = hold(100, [['cargo:3', 5], ['mission:m:1', 5],
                ['junk:t:missing', 5]]);
            expect(junkUpkeepStep(fleet(ship), getJunk)).toBeFalse();
            expect(Object.fromEntries(ship.cargo)).toEqual({
                'cargo:3': 5, 'mission:m:1': 5, 'junk:t:missing': 5,
            });
        });

        it('steps the fleet\'s POOL: a grown ton joins an escort with room '
            + 'first', () => {
                const ship = hold(200);
                const escort = hold(50, [[TRIBBLES, 20]]);
                junkUpkeepStep(fleet(ship, [escort]), getJunk);
                expect(escort.cargo.get(TRIBBLES)).toBe(21);
                expect(ship.cargo.has(TRIBBLES)).toBeFalse();
            });

        it('with the escorts full, grows into the ship and perishes from the '
            + 'ship\'s overflow first', () => {
                const ship = hold(200, [[PERISH, 3]]);
                const escort = hold(50, [[TRIBBLES, 40], [PERISH, 10]]);
                junkUpkeepStep(fleet(ship, [escort]), getJunk);
                expect(Object.fromEntries(escort.cargo))
                    .toEqual({ [TRIBBLES]: 40, [PERISH]: 10 });
                expect(Object.fromEntries(ship.cargo))
                    .toEqual({ [PERISH]: 2, [TRIBBLES]: 1 });
            });
    });

    describe('JunkUpkeepSystem', () => {
        function junk(id: string, flags: JunkFlags): JunkData {
            return { ...getDefaultJunkData(), id, ...flags };
        }

        async function makeWorld() {
            const world = new World('junk-upkeep-test');
            await world.addPlugin(TimePlugin);
            useFixedTimestep(world, 1000 / 30);
            const junks: Record<string, JunkData> = {
                't:tribbles': junk('t:tribbles', FLAGS['t:tribbles']),
                't:perish': junk('t:perish', FLAGS['t:perish']),
            };
            world.resources.set(SimulationGameDataResource, {
                data: {
                    Junk: {
                        get: async (id: string) => junks[id],
                        getCached: (id: string) => junks[id],
                    },
                },
            } as never);
            await world.addPlugin(JunkUpkeepPlugin);
            return world;
        }

        function ship(cargo: [string, number][], controlled = true) {
            const entity = new Entity('ship')
                .addComponent(CargoComponent, new Map(cargo))
                .addComponent(ShipPhysicsComponent, {
                    ...getDefaultShipData().physics, freeCargo: 500,
                });
            if (controlled) {
                entity.addComponent(ControlledByComponent, { peerId: 'p' });
            }
            return entity;
        }

        function stepFor(world: World, ms: number) {
            for (let t = 0; t < ms; t += 1000 / 30) {
                world.step();
            }
        }

        it('steps a player\'s hold once per period of flight', async () => {
            const world = await makeWorld();
            world.entities.set('player', ship([[TRIBBLES, 100],
                [PERISH, 100]]));
            // Three regular steps (the fourth's extra is not yet due).
            stepFor(world, 3 * JUNK_UPKEEP_INTERVAL_MS + 100);
            const cargo = world.entities.get('player')!
                .components.get(CargoComponent)!;
            expect(cargo.get(TRIBBLES)).toBe(103);
            expect(cargo.get(PERISH)).toBe(97);
        });

        it('leaves an NPC\'s hold alone', async () => {
            const world = await makeWorld();
            world.entities.set('npc', ship([[TRIBBLES, 100]], false));
            // Three regular steps (the fourth's extra is not yet due).
            stepFor(world, 3 * JUNK_UPKEEP_INTERVAL_MS + 100);
            expect(world.entities.get('npc')!.components.get(CargoComponent)!
                .get(TRIBBLES)).toBe(100);
        });
    });
});
