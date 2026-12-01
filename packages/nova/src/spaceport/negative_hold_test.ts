import 'jasmine';
import { MockGameData } from 'novadatainterface/mock_game_data';
import { getDefaultOutfitData, OutfitData } from 'novadatainterface/outfit_data';
import { getDefaultShipData, ShipData, ShipPhysics } from 'novadatainterface/ship_data';
import { Entity } from 'nova_ecs/entity';
import { SimulationGameDataInterface } from '../client/gamedata/simulation_game_data.js';
import { cargoDisplayOf } from '../display/status_bar_cargo.js';
import { freeCargoSpace, maxBuyQuantity, TradeGood } from '../nova_plugin/economy/index.js';
import { missionFreeCargoSpace } from '../nova_plugin/missions/index.js';
import {
    addToFlightFleet, addToPool, CargoComponent, flightCargoCapacity,
    flightFleetFree, OutfitsStateComponent, ShipComponent, ShipPhysicsComponent,
} from '../nova_plugin/ship/index.js';
import {
    fleetCapacity, FleetCargoState, fleetFreeSpace, maxFleetBuyQuantity,
    sumFleetCargo,
} from './fleet_cargo.js';
import { computeCargoCapacity } from './mission_session.js';

/**
 * ============================================================================
 * A NEGATIVE HOLD is safe everywhere
 * ============================================================================
 *
 * The Mass Trick (room rule `massTrick: 'original'`, the default; reference
 * "Selling cargo expansions below zero (masstrick)") leaves a hull's hold
 * BELOW ZERO: a stock Starbridge (30 t) with three Mass Expansions (-45 t)
 * holds -15 t. The original then reads 0 everywhere ("Free: 0", "Free
 * cargo space: 0 tons", the trade center's Buy grey) and the free mass
 * stays. Everything that sizes a hold must read such a hold as holding
 * NOTHING, never as a debt against an escort's room or a negative count.
 */
describe('a negative hold', () => {
    const FOOD = 'cargo:0';
    const food: TradeGood = {
        key: FOOD, name: 'Food', tier: 'medium', price: 75,
        canBuy: true, canSell: true,
    } as unknown as TradeGood;

    it('reads 0 t free on the status bar and in the trade center, and buys '
        + 'nothing', () => {
            const data = new MockGameData() as unknown as SimulationGameDataInterface;
            expect(cargoDisplayOf(new Map(), -15, data).free).toBe(0);
            const state = { cargo: new Map(), credits: { credits: 1_000_000 },
                cargoCapacity: -15 };
            expect(freeCargoSpace(state)).toBe(0);
            expect(maxBuyQuantity(state, food)).toBe(0);
        });

    it("never eats into the escorts' room: the fleet's pool, its Free "
        + 'and what it may buy count the hold as none', () => {
            // A -15 t ship with a 50 t cargo escort: 50 t free, not 35.
            expect(sumFleetCargo([{ cargo: new Map(), capacity: -15 },
                { cargo: new Map(), capacity: 50 }]).capacity).toBe(50);
            const fleet: FleetCargoState = {
                ship: { cargo: new Map(), credits: { credits: 1_000_000 },
                    cargoCapacity: -15 },
                holds: [{ uuid: 'escort', capacity: 50, cargo: new Map() }],
            };
            expect(fleetCapacity(fleet)).toBe(50);
            expect(fleetFreeSpace(fleet)).toBe(50);
            expect(maxFleetBuyQuantity(fleet, food)).toBe(50);
            // The pool fills the escort first and puts nothing in the
            // ship's hold below zero.
            const ship = { capacity: -15, cargo: new Map<string, number>() };
            const escort = { capacity: 50, cargo: new Map<string, number>() };
            expect(addToPool(ship, [escort], FOOD, 60)).toBe(50);
            expect(escort.cargo.get(FOOD)).toBe(50);
            expect(ship.cargo.size).toBe(0);
        });

    it('takes no plunder or scooped goods aboard in flight', () => {
        const hull = new Entity('player')
            .addComponent(ShipPhysicsComponent,
                { ...getDefaultShipData().physics, freeCargo: -15 } as ShipPhysics)
            .addComponent(CargoComponent, new Map());
        expect(flightCargoCapacity(hull)).toBe(0);
        const fleet = { ship: { capacity: flightCargoCapacity(hull),
            cargo: hull.components.get(CargoComponent)! }, escorts: [] };
        expect(flightFleetFree(fleet)).toBe(0);
        expect(addToFlightFleet(fleet, FOOD, 10)).toBe(0);
        expect(addToFlightFleet(fleet, 'mission:nova:999', 1)).toBe(0);
        expect(hull.components.get(CargoComponent)!.size).toBe(0);
    });

    it('offers no mission cargo room: the landing session reads the hold '
        + 'as 0 t', async () => {
            const data = new MockGameData();
            data.data.Ship.map.set('nova:133', {
                ...getDefaultShipData(), id: 'nova:133',
                physics: { ...getDefaultShipData().physics, freeCargo: 30 },
            } as ShipData);
            data.data.Outfit.map.set('nova:190', {
                ...getDefaultOutfitData(), id: 'nova:190',
                physics: { freeMass: -10, freeCargo: -15 },
            } as OutfitData);
            const player = new Entity('player')
                .addComponent(ShipComponent, { id: 'nova:133' })
                .addComponent(OutfitsStateComponent,
                    new Map([['nova:190', { count: 3 }]]))
                .addComponent(CargoComponent, new Map());
            const capacity = await computeCargoCapacity(player,
                data as unknown as SimulationGameDataInterface);
            expect(capacity).toBe(0);
            // A 1 t mission cargo does not fit.
            expect(missionFreeCargoSpace({ cargoCapacity: capacity,
                cargo: new Map() } as never)).toBe(0);
        });
});
