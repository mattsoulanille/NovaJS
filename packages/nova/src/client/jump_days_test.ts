import 'jasmine';
import { isLeft } from 'fp-ts/lib/Either.js';
import { getDefaultOutfitData, OutfitData } from 'novadatainterface/outfit_data';
import { getDefaultShipData, ShipData } from 'novadatainterface/ship_data';
import { Entity } from 'nova_ecs/entity';
import { SerializerResource } from 'nova_ecs/plugins/serializer_plugin';
import {
    getSyntheticGameData, makeSimulationBridgeHarness,
} from '../communication/simulation_test_fixture.js';
import {
    OutfitsState, OutfitsStateComponent, ShipComponent, ShipPhysicsComponent,
} from '../nova_plugin/ship/index.js';
import { FinishJumpEvent } from '../nova_plugin/travel/index.js';
import type { SimulationGameDataInterface } from './gamedata/simulation_game_data.js';
import { departedShipJumpDays } from './jump_days.js';

/**
 * Days a jump takes the ship FinishJumpEvent carried (jump_days.ts).
 *
 * The bug (Matthew, 2026-11-30): a 650-ton IDA Frigate with Extra Outfits'
 * Sigma Jump Maximizer (oütf 449, ModType 22 ModVal -1) and the good
 * Operations Officer (oütf 509, ModType 22 ModVal -2) still took 3 days a
 * jump. The date advance read the event entity's ShipPhysicsComponent,
 * which never survives the bridge, and fell back to the hull's physics,
 * whose hyperspaceSpeedMod is always 0.
 */
describe('departedShipJumpDays', () => {
    const HULL = 'test:hull';
    const JUMP_MAXIMIZER = 'test:jump-maximizer';
    const OPERATIONS_OFFICER = 'test:operations-officer';

    function hull(mass: number): ShipData {
        const ship = getDefaultShipData();
        ship.id = HULL;
        ship.physics = { ...ship.physics, mass };
        return ship;
    }

    function speedMod(id: string, days: number): OutfitData {
        return {
            ...getDefaultOutfitData(), id,
            physics: { freeMass: 0, hyperspaceSpeedMod: days },
        };
    }

    /** Game data with one hull and the two ModType-22 outfits; the
     * outfits start UNCACHED (getCached misses until get loads them), as
     * a cold main-thread cache would be. */
    function gameData(mass: number): SimulationGameDataInterface {
        const outfits = new Map([
            speedMod(JUMP_MAXIMIZER, -1), speedMod(OPERATIONS_OFFICER, -2),
        ].map(o => [o.id, o]));
        const loaded = new Map<string, OutfitData>();
        return {
            data: {
                Ship: { get: async () => hull(mass) },
                Outfit: {
                    get: async (id: string) => {
                        const outfit = outfits.get(id);
                        if (!outfit) {
                            throw new Error(`no outfit ${id}`);
                        }
                        loaded.set(id, outfit);
                        return outfit;
                    },
                    getCached: (id: string) => loaded.get(id),
                },
            },
        } as unknown as SimulationGameDataInterface;
    }

    /** A departed ship as the event delivers it: ship id and outfits,
     * no ShipPhysicsComponent. */
    function departed(...owned: [string, number][]): Entity {
        const outfits: OutfitsState =
            new Map(owned.map(([id, count]) => [id, { count }]));
        return new Entity('jumper')
            .addComponent(ShipComponent, { id: HULL })
            .addComponent(OutfitsStateComponent, outfits);
    }

    it('applies both outfits\' mods to a heavy hull: 3 - 1 - 2 = 0, '
        + 'floored at 1 day (Matthew\'s IDA Frigate)', async () => {
            expect(await departedShipJumpDays(departed(
                [JUMP_MAXIMIZER, 1], [OPERATIONS_OFFICER, 1]), gameData(650)))
                .toBe(1);
        });

    it('applies one outfit\'s mod: a 200+ ton hull with -1 takes 2 days',
        async () => {
            expect(await departedShipJumpDays(
                departed([JUMP_MAXIMIZER, 1]), gameData(650))).toBe(2);
        });

    it('sums copies: two -1 outfits take a 200+ ton hull to 1 day',
        async () => {
            expect(await departedShipJumpDays(
                departed([JUMP_MAXIMIZER, 2]), gameData(650))).toBe(1);
        });

    it('keeps the Mass bands with no mod (1 / 2 / 3 days)', async () => {
        expect(await departedShipJumpDays(departed(), gameData(99))).toBe(1);
        expect(await departedShipJumpDays(departed(), gameData(100))).toBe(2);
        expect(await departedShipJumpDays(departed(), gameData(650))).toBe(3);
    });

    it('ignores an outfit the ship holds none of', async () => {
        expect(await departedShipJumpDays(
            departed([OPERATIONS_OFFICER, 0]), gameData(650))).toBe(3);
    });

    describe('on the entity FinishJumpEvent actually delivers', () => {
        it('carries the ship id and outfits but not ShipPhysicsComponent, '
            + 'and still counts the outfits', async () => {
                // A real simulation world's serializer, the one that
                // encodes the event in the worker.
                const { world, shipUuid } = await makeSimulationBridgeHarness(
                    getSyntheticGameData());
                const serializer = world.resources.get(SerializerResource)!;
                const ship = world.entities.get(shipUuid)!;
                expect(ship.components.has(ShipPhysicsComponent)).toBeTrue();

                // The jumper, outfitted with the two speed mods.
                const outfitted = new Entity('jumper');
                for (const [component, value] of ship.components) {
                    outfitted.components.set(component, value);
                }
                outfitted.components.set(ShipComponent, { id: HULL });
                outfitted.components.set(OutfitsStateComponent, new Map([
                    [JUMP_MAXIMIZER, { count: 1 }],
                    [OPERATIONS_OFFICER, { count: 1 }],
                ]));

                const decoded = serializer.decodeEvent(FinishJumpEvent,
                    serializer.encodeEvent(FinishJumpEvent, {
                        entity: outfitted, uuid: shipUuid, to: 'test:to',
                    }));
                if (isLeft(decoded)) {
                    fail('FinishJumpEvent did not decode');
                    return;
                }
                const delivered = decoded.right.entity;
                // Why the old read of the component always fell back to
                // the bare hull.
                expect(delivered.components.has(ShipPhysicsComponent))
                    .toBeFalse();
                expect(delivered.components.get(ShipComponent)?.id)
                    .toBe(HULL);
                expect(await departedShipJumpDays(delivered, gameData(650)))
                    .toBe(1);
            });
    });
});
