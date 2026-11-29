import 'jasmine';
import { getDefaultShipData, ShipData } from 'novadatainterface/ship_data';
import { getDefaultOutfitData, OutfitData } from 'novadatainterface/outfit_data';
import { Entity } from 'nova_ecs/entity';
import { SimulationGameDataInterface } from '../client/gamedata/simulation_game_data.js';
import { ReturnWhenTargetRemovedComponent } from '../nova_plugin/escorts/index.js';
import { CargoComponent, OutfitsStateComponent, ShipComponent } from '../nova_plugin/ship/index.js';
import { MissionShipComponent } from '../nova_plugin/player/index.js';
import { TradeGood } from '../nova_plugin/economy/index.js';
import {
    carriesCargo, collectFleetHolds, commitFleetHolds, FleetCargoState,
    FleetEscortEntry, FleetHold, fleetBuy, fleetBuyQuantity, fleetCapacity,
    fleetCargo, fleetFreeSpace, fleetHeld, fleetSell, fleetSellQuantity,
    freeSpaceLines, hasCargoEscorts, maxFleetBuyQuantity, maxFleetSellQuantity,
    jettisonLandedFleet, quantityColumnHeader, shipFreeSpace, stowFleetCargo,
    stowLandedFleet,
} from './fleet_cargo.js';

const FOOD: TradeGood = {
    key: 'cargo:0', name: 'Food', tier: 'med', price: 75,
    canBuy: true, canSell: true,
};

function state({ shipCargo = [], credits = 1_000_000, shipCapacity = 100,
    holds = [] }: {
        shipCargo?: [string, number][],
        credits?: number,
        shipCapacity?: number,
        holds?: { uuid: string, capacity: number, cargo?: [string, number][] }[],
    } = {}): FleetCargoState {
    return {
        ship: {
            cargo: new Map(shipCargo),
            credits: { credits },
            cargoCapacity: shipCapacity,
        },
        holds: holds.map(hold => ({
            uuid: hold.uuid,
            capacity: hold.capacity,
            cargo: new Map(hold.cargo ?? []),
        })),
    };
}

/** A hold's tons of one key, for readable expectations. */
function held(hold: FleetHold, key = FOOD.key): number {
    return hold.cargo.get(key) ?? 0;
}

describe('carriesCargo (shïp InherentAI)', () => {
    const ship = (inherentAI: number): ShipData =>
        ({ ...getDefaultShipData(), inherentAI });

    it('accepts the two trader brains, per the Bible\'s "only ships with '
        + 'inherent AI of 1 or 2 can be used to carry cargo"', () => {
            expect(carriesCargo(ship(1))).toBeTrue();
            expect(carriesCargo(ship(2))).toBeTrue();
        });

    it('rejects warship and interceptor brains', () => {
        expect(carriesCargo(ship(3))).toBeFalse();
        expect(carriesCargo(ship(4))).toBeFalse();
    });

    it('rejects out-of-range values rather than guessing', () => {
        expect(carriesCargo(ship(0))).toBeFalse();
        expect(carriesCargo(ship(-1))).toBeFalse();
        expect(carriesCargo(ship(5))).toBeFalse();
    });
});

describe('fleet capacity and free space', () => {
    it('is the ship alone with no escorts', () => {
        const fleet = state({ shipCapacity: 40, shipCargo: [['cargo:0', 15]] });
        expect(hasCargoEscorts(fleet)).toBeFalse();
        expect(fleetCapacity(fleet)).toBe(40);
        expect(fleetFreeSpace(fleet)).toBe(25);
        expect(shipFreeSpace(fleet)).toBe(25);
    });

    it('sums the escorts\' holds on top of the ship\'s', () => {
        const fleet = state({
            shipCapacity: 15,
            holds: [
                { uuid: 'a', capacity: 200 },
                { uuid: 'b', capacity: 175 },
            ],
        });
        // The reference pilot: 15 tons in the hull, 390 in the fleet
        // (trade_center/earth_trade_center.png).
        expect(fleetCapacity(fleet)).toBe(390);
        expect(fleetFreeSpace(fleet)).toBe(390);
        expect(shipFreeSpace(fleet)).toBe(15);
    });

    it('never lets a hold\'s free space go negative (an over-full prize)',
        () => {
            const fleet = state({
                shipCapacity: 10,
                holds: [{ uuid: 'a', capacity: 5, cargo: [['cargo:1', 9]] }],
            });
            expect(fleetFreeSpace(fleet)).toBe(10);
        });

    it('reports fleet-wide holdings and a merged manifest', () => {
        const fleet = state({
            shipCargo: [['cargo:0', 4], ['mission:nova:700', 5]],
            holds: [
                { uuid: 'a', capacity: 50, cargo: [['cargo:0', 6]] },
                { uuid: 'b', capacity: 50, cargo: [['junk:nova:128', 3]] },
            ],
        });
        expect(fleetHeld(fleet, 'cargo:0')).toBe(10);
        expect(fleetHeld(fleet, 'junk:nova:128')).toBe(3);
        expect([...fleetCargo(fleet)]).toEqual([
            ['cargo:0', 10], ['mission:nova:700', 5], ['junk:nova:128', 3],
        ]);
    });
});

describe('buying into the fleet', () => {
    // MEASURED (reference "Fleet cargo fill and drain order, cargofirst"):
    // the original's ship line stayed at the whole hull until the escorts
    // were full. Matthew: "fill escorts first to allow space for missions".
    it('fills the escorts first, in hold order, and the player\'s own hold '
        + 'last', () => {
            const fleet = state({
                shipCapacity: 15,
                holds: [
                    { uuid: 'a', capacity: 200 },
                    { uuid: 'b', capacity: 175 },
                ],
            });
            expect(fleetBuyQuantity(fleet, FOOD, 300)).toBe(300);
            expect(fleet.ship.cargo.has('cargo:0')).toBeFalse();
            expect(held(fleet.holds[0]!)).toBe(200);
            expect(held(fleet.holds[1]!)).toBe(100);
            expect(shipFreeSpace(fleet)).toBe(15);
            expect(fleetBuyQuantity(fleet, FOOD, 90)).toBe(90);
            expect(held(fleet.holds[1]!)).toBe(175);
            expect(fleet.ship.cargo.get('cargo:0')).toBe(15);
        });

    // cf_a, click by click: Kit Lancer 200 t + escorts of 50 t and 30 t,
    // 70 t of food to start. Each pair is [ship line, fleet line].
    it('reads the original\'s two free-space lines after every click '
        + '(cf_a)', () => {
            const fleet = state({
                shipCapacity: 200,
                holds: [
                    { uuid: 'red', capacity: 50, cargo: [['cargo:0', 50]] },
                    { uuid: 'blue', capacity: 30, cargo: [['cargo:0', 20]] },
                ],
            });
            const MED: TradeGood = { ...FOOD, key: 'cargo:2', name: 'Medical' };
            const lines = () => [shipFreeSpace(fleet), fleetFreeSpace(fleet)];
            expect(lines()).toEqual([200, 210]);
            const steps: [() => number, number[]][] = [
                [() => fleetBuy(fleet, FOOD), [200, 200]],
                [() => fleetBuy(fleet, FOOD), [190, 190]],
                [() => fleetBuy(fleet, FOOD), [180, 180]],
                [() => fleetBuy(fleet, MED), [170, 170]],
                [() => fleetBuy(fleet, MED), [160, 160]],
                [() => fleetSell(fleet, FOOD), [170, 170]],
                [() => fleetSell(fleet, FOOD), [180, 180]],
                [() => fleetSell(fleet, FOOD), [190, 190]],
                [() => fleetSell(fleet, MED), [200, 200]],
                [() => fleetSell(fleet, MED), [200, 210]],
            ];
            for (const [click, expected] of steps) {
                expect(click()).toBe(10);
                expect(lines()).toEqual(expected);
            }
            expect(freeSpaceLines(fleet)).toEqual([
                'Free cargo space in your ship: 200 tons',
                'Free cargo space in your fleet: 210 tons',
            ]);
        });

    it('leaves the player\'s own hold free for mission cargo while the '
        + 'escorts have room, and stows the ship\'s goods into them '
        + '(stowFleetCargo)', () => {
            const fleet = state({
                shipCapacity: 50,
                shipCargo: [['cargo:0', 40], ['mission:nova:700', 10]],
                holds: [{ uuid: 'a', capacity: 100 }],
            });
            stowFleetCargo(fleet);
            expect(fleet.ship.cargo.get('mission:nova:700')).toBe(10);
            expect(fleet.ship.cargo.has('cargo:0')).toBeFalse();
            expect(held(fleet.holds[0]!)).toBe(40);
            expect(shipFreeSpace(fleet)).toBe(40);
            fleetBuyQuantity(fleet, FOOD, 60);
            expect(shipFreeSpace(fleet)).toBe(40);
        });

    it('offers and buys the whole FLEET\'s room through the quantity '
        + 'dialog, as the reference\'s 390-ton purchase onto a 15-ton hull '
        + 'does', () => {
            const fleet = state({
                shipCapacity: 15, credits: 1_000_000,
                holds: [{ uuid: 'a', capacity: 375 }],
            });
            // The dialog's prefill (buy_quantity.png) and its answer.
            expect(maxFleetBuyQuantity(fleet, FOOD)).toBe(390);
            expect(fleetBuyQuantity(fleet, FOOD, 390)).toBe(390);
            expect(fleetFreeSpace(fleet)).toBe(0);
            expect(shipFreeSpace(fleet)).toBe(0);
            expect(fleetHeld(fleet, FOOD.key)).toBe(390);
        });

    // MEASURED (reference "Trade Center quantities", tq_fleet): 195 t in
    // a 200 t ship plus a 50 t escort; each Buy click moved 10 tons
    // (fleet free 55 -> 45 -> 35 -> 25), the dialog offered 55.
    it('buys 10 tons a click against the FLEET\'s room, past the ship\'s '
        + 'own 5 free tons', () => {
            const fleet = state({
                shipCapacity: 200, shipCargo: [['cargo:0', 195]],
                holds: [{ uuid: 'a', capacity: 50 }],
            });
            expect(maxFleetBuyQuantity(fleet, FOOD)).toBe(55);
            for (const free of [45, 35, 25]) {
                expect(fleetBuy(fleet, FOOD)).toBe(10);
                expect(fleetFreeSpace(fleet)).toBe(free);
            }
            expect(fleetHeld(fleet, FOOD.key)).toBe(225);
        });

    it('is limited by credits, not just space', () => {
        // 600 cr at 75/ton: a click's 10 tons comes to 8.
        const fleet = state({
            shipCapacity: 15, credits: 600,
            holds: [{ uuid: 'a', capacity: 375 }],
        });
        expect(maxFleetBuyQuantity(fleet, FOOD)).toBe(8);
        expect(fleetBuy(fleet, FOOD)).toBe(8);
        expect(fleet.ship.credits.credits).toBe(0);
        expect(fleet.ship.cargo.has('cargo:0')).toBeFalse();
        expect(held(fleet.holds[0]!)).toBe(8);
    });

    it('charges only for the tons that actually fit', () => {
        const fleet = state({ shipCapacity: 5, credits: 10_000 });
        expect(fleetBuyQuantity(fleet, FOOD, 99)).toBe(5);
        expect(fleet.ship.credits.credits).toBe(10_000 - 5 * 75);
    });

    it('refuses a mission-cargo key outright, so nothing can route mission '
        + 'freight onto an escort', () => {
            const fleet = state({
                shipCapacity: 100,
                holds: [{ uuid: 'a', capacity: 100 }],
            });
            const missionGood: TradeGood = {
                ...FOOD, key: 'mission:nova:700', name: 'Probe',
            };
            expect(maxFleetBuyQuantity(fleet, missionGood)).toBe(0);
            expect(fleetBuyQuantity(fleet, missionGood, 10)).toBe(0);
            expect(fleet.holds[0]!.cargo.size).toBe(0);
        });

    it('leaves the player\'s own free space alone once the ship is full — the '
        + 'invariant mission acceptance and the outfitter rely on', () => {
            const fleet = state({
                shipCapacity: 10,
                holds: [{ uuid: 'a', capacity: 500 }],
            });
            fleetBuyQuantity(fleet, FOOD, 510);
            // Fleet space was spent, but the ship-local reading is its own.
            expect(shipFreeSpace(fleet)).toBe(0);
            expect(fleet.ship.cargoCapacity).toBe(10);
            // ...and the escort's tons are not in the ship's hold.
            expect(fleet.ship.cargo.get('cargo:0')).toBe(10);
            expect(held(fleet.holds[0]!)).toBe(500);
        });
});

describe('selling out of the fleet', () => {
    it('draws the fleet-wide total, draining the player\'s ship first so a '
        + 'sale can free space for mission cargo', () => {
            const fleet = state({
                shipCapacity: 15, credits: 0, shipCargo: [['cargo:0', 15]],
                holds: [
                    { uuid: 'a', capacity: 200, cargo: [['cargo:0', 200]] },
                    { uuid: 'b', capacity: 175, cargo: [['cargo:0', 175]] },
                ],
            });
            expect(maxFleetSellQuantity(fleet, FOOD)).toBe(390);
            expect(fleetSellQuantity(fleet, FOOD, 20)).toBe(20);
            expect(fleet.ship.cargo.has('cargo:0')).toBeFalse();
            expect(shipFreeSpace(fleet)).toBe(15);
            // Past the ship's 15, the last-filled escort gives first.
            expect(held(fleet.holds[0]!)).toBe(200);
            expect(held(fleet.holds[1]!)).toBe(170);
            expect(fleet.ship.credits.credits).toBe(20 * 75);
        });

    it('sells 10 tons a click out of the fleet holding (tq_fleet: '
        + '225 -> 215 -> 205), and the last few when fewer are held', () => {
            const fleet = state({
                shipCapacity: 200, shipCargo: [['cargo:0', 200]],
                holds: [{ uuid: 'a', capacity: 50, cargo: [['cargo:0', 25]] }],
            });
            expect(maxFleetSellQuantity(fleet, FOOD)).toBe(225);
            expect(fleetSell(fleet, FOOD)).toBe(10);
            expect(fleetSell(fleet, FOOD)).toBe(10);
            expect(fleetHeld(fleet, FOOD.key)).toBe(205);

            const few = state({
                shipCapacity: 20, shipCargo: [['cargo:0', 1]],
                holds: [{ uuid: 'a', capacity: 50, cargo: [['cargo:0', 3]] }],
            });
            expect(fleetSell(few, FOOD)).toBe(4);
            expect(fleetHeld(few, FOOD.key)).toBe(0);
        });

    it('sells the whole fleet holding through the quantity dialog', () => {
        const fleet = state({
            shipCapacity: 15, credits: 0, shipCargo: [['cargo:0', 15]],
            holds: [{ uuid: 'a', capacity: 375, cargo: [['cargo:0', 375]] }],
        });
        expect(fleetSellQuantity(fleet, FOOD,
            maxFleetSellQuantity(fleet, FOOD))).toBe(390);
        expect(fleetHeld(fleet, FOOD.key)).toBe(0);
        expect(fleet.ship.credits.credits).toBe(390 * 75);
    });

    it('cannot reach cargo the fleet does not have', () => {
        const fleet = state({ holds: [{ uuid: 'a', capacity: 50 }] });
        expect(maxFleetSellQuantity(fleet, FOOD)).toBe(0);
        expect(fleetSellQuantity(fleet, FOOD, 10)).toBe(0);
        expect(fleet.ship.credits.credits).toBe(1_000_000);
    });

    it('re-stows after a sale, so the ship holds only the pool\'s overflow '
        + 'whichever good was sold', () => {
            const MED: TradeGood = { ...FOOD, key: 'cargo:2', name: 'Medical' };
            const fleet = state({
                shipCapacity: 200,
                shipCargo: [['cargo:0', 20], ['cargo:2', 20]],
                holds: [
                    { uuid: 'red', capacity: 50, cargo: [['cargo:0', 50]] },
                    { uuid: 'blue', capacity: 30, cargo: [['cargo:0', 30]] },
                ],
            });
            expect(fleetSellQuantity(fleet, FOOD, 30)).toBe(30);
            // 70 food + 20 medical: 10 t past the escorts' 80.
            expect(shipFreeSpace(fleet)).toBe(190);
            expect(fleetHeld(fleet, MED.key)).toBe(20);
        });
});

describe('the exchange\'s wording (STR# 2002)', () => {
    it('says "In Hold:" and one free-space line with no cargo escorts', () => {
        const fleet = state({ shipCapacity: 40, shipCargo: [['cargo:0', 15]] });
        expect(quantityColumnHeader(fleet)).toBe('In Hold:');
        expect(freeSpaceLines(fleet)).toEqual(['Free cargo space: 25 tons']);
    });

    it('says "In Fleet:" and splits the readout once escorts carry cargo, '
        + 'exactly as earth_trade_center.png reads', () => {
            const fleet = state({
                shipCapacity: 15,
                holds: [{ uuid: 'a', capacity: 375 }],
            });
            expect(quantityColumnHeader(fleet)).toBe('In Fleet:');
            expect(freeSpaceLines(fleet)).toEqual([
                'Free cargo space in your ship: 15 tons',
                'Free cargo space in your fleet: 390 tons',
            ]);
        });

    it('reads 0 / 0 after the reference\'s 390-ton purchase '
        + '(390_medical_supplies.png)', () => {
            const fleet = state({
                shipCapacity: 15,
                holds: [{ uuid: 'a', capacity: 375 }],
            });
            fleetBuyQuantity(fleet, FOOD, 390);
            expect(freeSpaceLines(fleet)).toEqual([
                'Free cargo space in your ship: 0 tons',
                'Free cargo space in your fleet: 0 tons',
            ]);
        });
});

describe('collectFleetHolds', () => {
    const FREIGHTER = 'nova:freighter';
    const WARSHIP = 'nova:warship';
    const EXPANDER = 'nova:expander';

    const ships: Record<string, ShipData> = {
        [FREIGHTER]: {
            ...getDefaultShipData(), inherentAI: 2,
            physics: { ...getDefaultShipData().physics, freeCargo: 100 },
        },
        [WARSHIP]: {
            ...getDefaultShipData(), inherentAI: 3,
            physics: { ...getDefaultShipData().physics, freeCargo: 30 },
        },
    };
    const outfits: Record<string, OutfitData> = {
        [EXPANDER]: {
            ...getDefaultOutfitData(),
            physics: { ...getDefaultOutfitData().physics, freeCargo: 25 },
        },
    };
    const gameData = {
        data: {
            Ship: {
                get: async (id: string) => {
                    const ship = ships[id];
                    if (!ship) {
                        throw new Error(`no ship ${id}`);
                    }
                    return ship;
                },
            },
            Outfit: {
                get: async (id: string) => {
                    const outfit = outfits[id];
                    if (!outfit) {
                        throw new Error(`no outfit ${id}`);
                    }
                    return outfit;
                },
            },
        },
    } as unknown as SimulationGameDataInterface;

    function escort(uuid: string, shipId: string,
        { player = 'player', cargo, fighter = false, missionShip = false,
            expanders = 0 }: {
                player?: string, cargo?: [string, number][],
                fighter?: boolean, missionShip?: boolean, expanders?: number,
            } = {}): FleetEscortEntry {
        const entity = new Entity();
        entity.components.set(ShipComponent, { id: shipId });
        if (cargo) {
            entity.components.set(CargoComponent, new Map(cargo));
        }
        if (fighter) {
            entity.components.set(ReturnWhenTargetRemovedComponent, undefined);
        }
        if (missionShip) {
            entity.components.set(MissionShipComponent,
                { mission: 'nova:700', owner: player });
        }
        if (expanders > 0) {
            entity.components.set(OutfitsStateComponent,
                new Map([[EXPANDER, { count: expanders }]]));
        }
        return { player, uuid, entity };
    }

    it('keeps only the trader-AI escorts and orders them by uuid',
        async () => {
            const holds = await collectFleetHolds([
                escort('b', FREIGHTER),
                escort('c', WARSHIP),
                escort('a', FREIGHTER),
            ], 'player', gameData);
            expect(holds.map(h => h.uuid)).toEqual(['a', 'b']);
            expect(holds.map(h => h.capacity)).toEqual([100, 100]);
        });

    it('collapses a repeated uuid to one hold, so a landing overlap cannot '
        + 'double the fleet\'s capacity', async () => {
            const entry = escort('a', FREIGHTER);
            const holds = await collectFleetHolds([entry, entry], 'player',
                gameData);
            expect(holds.length).toBe(1);
            expect(holds[0]?.capacity).toBe(100);
        });

    it('never counts a bay-launched fighter, whatever its hull\'s AI is',
        async () => {
            const holds = await collectFleetHolds(
                [escort('a', FREIGHTER, { fighter: true })], 'player',
                gameData);
            expect(holds).toEqual([]);
        });

    it('skips mission ships and other players\' escorts', async () => {
        const holds = await collectFleetHolds([
            escort('a', FREIGHTER, { missionShip: true }),
            escort('b', FREIGHTER, { player: 'someone-else' }),
        ], 'player', gameData);
        expect(holds).toEqual([]);
    });

    it('includes the escort\'s own freeCargo outfits in its capacity',
        async () => {
            const holds = await collectFleetHolds(
                [escort('a', FREIGHTER, { expanders: 2 })], 'player', gameData);
            expect(holds[0]?.capacity).toBe(150);
        });

    it('copies the escort\'s existing cargo (a captured freighter arrives '
        + 'loaded) without aliasing the component', async () => {
            const entry = escort('a', FREIGHTER, { cargo: [['cargo:3', 12]] });
            const holds = await collectFleetHolds([entry], 'player', gameData);
            expect([...holds[0]!.cargo]).toEqual([['cargo:3', 12]]);
            holds[0]!.cargo.set('cargo:3', 1);
            expect(entry.entity.components.get(CargoComponent)?.get('cargo:3'))
                .toBe(12);
        });

    it('skips an escort whose ship data will not load rather than inventing '
        + 'capacity for it', async () => {
            const holds = await collectFleetHolds(
                [escort('a', 'nova:missing')], 'player', gameData);
            expect(holds).toEqual([]);
        });

    it('trades every landed escort when the client could not attribute the '
        + 'landing (no player uuid)', async () => {
            const holds = await collectFleetHolds(
                [escort('a', FREIGHTER, { player: 'whoever' })], undefined,
                gameData);
            expect(holds.map(h => h.uuid)).toEqual(['a']);
        });

    // The landing's stow: goods the player's hold carries while a landed
    // escort has room (a hire made last landing lifted off empty) move into
    // the escort before the landing pass and the venues read the ship's
    // free space — the original's pool has them there already.
    it('stows the docked ship\'s goods into the landed escorts\' room as the '
        + 'player lands (stowLandedFleet), mission cargo staying', async () => {
            const ship = new Entity();
            ship.components.set(ShipComponent, { id: FREIGHTER });
            ship.components.set(CargoComponent, new Map([
                ['cargo:0', 80], ['mission:nova:700', 10]]));
            const roster = [escort('a', FREIGHTER, { cargo: [['cargo:1', 50]] }),
                escort('w', WARSHIP)];
            await stowLandedFleet(ship, roster, 'player', gameData);
            expect(ship.components.get(CargoComponent)).toEqual(new Map([
                ['cargo:0', 30], ['mission:nova:700', 10]]));
            expect(roster[0]!.entity.components.get(CargoComponent))
                .toEqual(new Map([['cargo:0', 50], ['cargo:1', 50]]));
            // A warship carries nothing for the fleet.
            expect(roster[1]!.entity.components.has(CargoComponent)).toBeFalse();
        });

    // MEASURED (cf_b): docked, with 70 t aboard two escorts and none in the
    // ship, Jettison Cargo emptied the pool; the escorts stayed.
    it('empties the landed cargo escorts\' holds on a docked jettison '
        + '(jettisonLandedFleet), and nobody else\'s', () => {
            const hull = new Entity();
            const roster = [
                escort('a', FREIGHTER, { cargo: [['cargo:0', 50]] }),
                escort('b', FREIGHTER, { cargo: [['cargo:0', 20]] }),
                escort('o', FREIGHTER,
                    { player: 'other', cargo: [['cargo:0', 9]] }),
            ];
            jettisonLandedFleet(roster, 'player', hull, id => ships[id]);
            expect(roster[0]!.entity.components.get(CargoComponent))
                .toEqual(new Map());
            expect(roster[1]!.entity.components.get(CargoComponent))
                .toEqual(new Map());
            expect(roster[2]!.entity.components.get(CargoComponent))
                .toEqual(new Map([['cargo:0', 9]]));
        });
});

describe('commitFleetHolds', () => {
    function entity(cargo?: [string, number][]): Entity {
        const built = new Entity();
        built.components.set(ShipComponent, { id: 'nova:freighter' });
        if (cargo) {
            built.components.set(CargoComponent, new Map(cargo));
        }
        return built;
    }

    it('writes each working hold back onto its escort so it lifts off (and '
        + 'saves) carrying the goods', () => {
            const target = entity([['cargo:0', 1]]);
            commitFleetHolds([{
                uuid: 'a', capacity: 100, entity: target,
                cargo: new Map([['cargo:0', 40], ['junk:nova:128', 2]]),
            }]);
            expect([...target.components.get(CargoComponent)!]).toEqual([
                ['cargo:0', 40], ['junk:nova:128', 2],
            ]);
        });

    it('drops emptied entries and refuses to write mission cargo onto an '
        + 'escort', () => {
            const target = entity();
            commitFleetHolds([{
                uuid: 'a', capacity: 100, entity: target,
                cargo: new Map([
                    ['cargo:0', 0], ['mission:nova:700', 5], ['cargo:1', 3],
                ]),
            }]);
            expect([...target.components.get(CargoComponent)!])
                .toEqual([['cargo:1', 3]]);
        });

    it('ignores holds with no entity (the unit-test shape)', () => {
        expect(() => commitFleetHolds([{
            uuid: 'a', capacity: 10, cargo: new Map([['cargo:0', 1]]),
        }])).not.toThrow();
    });
});
