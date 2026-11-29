import 'jasmine';
import { MockGameData } from 'novadatainterface/mock_game_data';
import { getDefaultOutfitData } from 'novadatainterface/outfit_data';
import { getDefaultShipData, ShipData } from 'novadatainterface/ship_data';
import { Entity } from 'nova_ecs/entity';
import { SimulationGameDataInterface } from '../client/gamedata/simulation_game_data.js';
import { DockedShip } from '../display/docked_ship.js';
import { pendingHireCargoMembers } from '../display/status_bar_cargo.js';
import { TradeGood } from '../nova_plugin/economy/index.js';
import { ControlBitsComponent } from '../nova_plugin/ncb/index.js';
import {
    CreditsComponent, GameDateComponent, MissionsComponent,
} from '../nova_plugin/player/index.js';
import {
    CargoComponent, OutfitsStateComponent, ShipComponent,
} from '../nova_plugin/ship/index.js';
import {
    FleetCargoState, fleetBuyQuantity, fleetFreeSpace, maxFleetBuyQuantity, freeSpaceLines, sumFleetCargo,
} from './fleet_cargo.js';
import { LandedTransaction } from './landed_transaction.js';
import { MissionUniverse } from './mission_universe.js';
import {
    PendingEscortCargoComponent, PendingEscortsComponent, pendingHires,
    restorePendingHires, takePendingHires,
} from './pending_escorts.js';
import { CARRIED_COMPONENTS } from './shipyard_rules.js';

/**
 * ============================================================================
 * A hire's hold joins the fleet AT THE HIRE, not at lift-off
 * ============================================================================
 *
 * Matthew 2026-11-28: "After hiring an escort (e.g. terrapin), its cargo
 * does not get added to my fleet's available cargo until I depart." The
 * hire is only a ship id until the lift-off builds it (pending_escorts.ts),
 * so fleet_cargo.ts used to leave its hold out until the next landing (its
 * old "documented gap"). Now the trade center leases the hires' holds after
 * the landed escorts', the status bar folds them in from the Hire click,
 * the goods wait on PendingEscortCargoComponent, and the lift-off puts them
 * aboard (client/fleet_insertion_test.ts pins that end).
 */

const PLANET = 'nova:128';
const HULL = 'test:hull';         // the player's: AI 1, 20 t
const FREIGHTER = 'test:freighter'; // AI 1, 100 t + a 30 t stock pod
const WARSHIP = 'test:warship';   // AI 3: carries nothing
const POD = 'test:pod';

const SHIPS: ShipData[] = [
    { ...getDefaultShipData(), id: HULL, inherentAI: 1,
        physics: { ...getDefaultShipData().physics, freeCargo: 20 } },
    { ...getDefaultShipData(), id: FREIGHTER, inherentAI: 1,
        outfits: { [POD]: 1 },
        physics: { ...getDefaultShipData().physics, freeCargo: 100 } },
    { ...getDefaultShipData(), id: WARSHIP, inherentAI: 3,
        physics: { ...getDefaultShipData().physics, freeCargo: 60 } },
];

function gameData(): SimulationGameDataInterface {
    const data = new MockGameData();
    for (const ship of SHIPS) {
        data.data.Ship.map.set(ship.id, ship);
    }
    data.data.Outfit.map.set(POD, {
        ...getDefaultOutfitData(), id: POD,
        physics: { ...getDefaultOutfitData().physics, freeCargo: 30 },
    });
    return data as unknown as SimulationGameDataInterface;
}

function pilot(): Entity {
    return new Entity('pilot')
        .addComponent(ShipComponent, { id: HULL })
        .addComponent(CreditsComponent, { credits: 1_000_000 })
        .addComponent(CargoComponent, new Map())
        .addComponent(OutfitsStateComponent, new Map())
        .addComponent(ControlBitsComponent, new Set<number>())
        .addComponent(MissionsComponent, new Map())
        .addComponent(GameDateComponent, { day: 1, month: 1, year: 1177 });
}

const FOOD: TradeGood = {
    key: 'cargo:0', name: 'Food', price: 10, tier: 'med',
    canBuy: true, canSell: true,
} as TradeGood;

async function landing() {
    const data = gameData();
    const entity = pilot();
    const transaction = await LandedTransaction.open(entity, data,
        new MissionUniverse(data), PLANET);
    return { data, entity, transaction };
}

/** Fill the fleet with `good` (an option-click buy of the max; a plain
 * click moves only 10 t since the Trade Center quantities measurement). */
function buyMax(fleet: FleetCargoState, good: TradeGood) {
    return fleetBuyQuantity(fleet, good, maxFleetBuyQuantity(fleet, good));
}

/** The bar: hire `ships`, then Leave (its savepoint released). */
function hireAtBar(transaction: LandedTransaction, ...ships: string[]) {
    const bar = transaction.savepoint('bar');
    transaction.hired.push(...ships);
    transaction.release(bar);
}

/** The trade center's opening, as TradeCenter.show runs it. */
async function tradeVisit(transaction: LandedTransaction) {
    await transaction.refresh();
    const visit = transaction.savepoint('trade center');
    const holds = await transaction.leaseFleetHolds([], 'player');
    const fleet: FleetCargoState = { ship: transaction.state, holds: [...holds] };
    return { visit, fleet };
}

describe('a hire of this landing in the fleet cargo pool', () => {
    it('gives the trade center its stock hold at once, after the hire, '
        + 'and only for a cargo-carrying hull', async () => {
            const { transaction } = await landing();
            hireAtBar(transaction, WARSHIP, FREIGHTER);
            const { fleet } = await tradeVisit(transaction);
            // The warship (AI 3) brings no hold; the freighter brings its
            // 100 t plus its stock pod's 30 t.
            expect(fleet.holds.map(hold => [hold.uuid, hold.capacity]))
                .toEqual([['hire:1', 130]]);
            expect(fleetFreeSpace(fleet)).toBe(150);
            expect(freeSpaceLines(fleet)).toEqual([
                'Free cargo space in your ship: 20 tons',
                'Free cargo space in your fleet: 150 tons',
            ]);
        });

    it('commits what was bought into the hire\'s hold on Done, and the '
        + 'lift-off takes it with the hire', async () => {
            const { entity, transaction } = await landing();
            hireAtBar(transaction, FREIGHTER);
            const { visit, fleet } = await tradeVisit(transaction);
            expect(buyMax(fleet, FOOD)).toBe(150);
            // Still open: nothing on the hull yet.
            expect(entity.components.has(PendingEscortCargoComponent))
                .toBeFalse();
            transaction.release(visit);
            expect(entity.components.get(CargoComponent)!.get('cargo:0'))
                .toBe(20);
            expect(pendingHires(entity)).toEqual([
                { shipId: FREIGHTER, cargo: new Map([['cargo:0', 130]]) },
            ]);
            // A second visit sees the loaded hold and no free space.
            const second = await tradeVisit(transaction);
            expect(fleetFreeSpace(second.fleet)).toBe(0);
            transaction.release(second.visit);

            // The lift-off's pop (client/docking.ts) and its put-back.
            const hires = takePendingHires(entity);
            expect(hires).toEqual([
                { shipId: FREIGHTER, cargo: new Map([['cargo:0', 130]]) },
            ]);
            expect(entity.components.has(PendingEscortsComponent)).toBeFalse();
            expect(entity.components.has(PendingEscortCargoComponent))
                .toBeFalse();
            restorePendingHires(entity, hires);
            expect(pendingHires(entity)).toEqual(hires);
        });

    it('undoes a cancelled visit\'s purchases in the hire\'s hold too',
        async () => {
            const { entity, transaction } = await landing();
            hireAtBar(transaction, FREIGHTER);
            const { visit, fleet } = await tradeVisit(transaction);
            buyMax(fleet, FOOD);
            transaction.rollback(visit);
            expect(pendingHires(entity)[0]!.cargo.size).toBe(0);
            expect(entity.components.get(CargoComponent)!.size).toBe(0);
        });

    it('keeps the hire\'s hold aligned when a later hire is added',
        async () => {
            const { entity, transaction } = await landing();
            hireAtBar(transaction, FREIGHTER);
            const { visit, fleet } = await tradeVisit(transaction);
            buyMax(fleet, FOOD);
            transaction.release(visit);
            hireAtBar(transaction, FREIGHTER);
            expect(pendingHires(entity).map(hire => hire.cargo.get('cargo:0')))
                .toEqual([130, undefined]);
            const again = await tradeVisit(transaction);
            expect(again.fleet.holds.map(hold => hold.uuid))
                .toEqual(['hire:0', 'hire:1']);
            expect(fleetFreeSpace(again.fleet)).toBe(130);
            transaction.release(again.visit);
        });

    it('rides a hull swap with the hires themselves', () => {
        expect(CARRIED_COMPONENTS).toContain(PendingEscortsComponent);
        expect(CARRIED_COMPONENTS).toContain(PendingEscortCargoComponent);
    });

    it('shows in the docked status bar from the Hire click, before the bar '
        + 'is left', async () => {
            const { data, entity, transaction } = await landing();
            // Warm the caches the (synchronous) status bar reads.
            await data.data.Ship.get(FREIGHTER);
            await data.data.Ship.get(WARSHIP);
            await data.data.Outfit.get(POD);
            const docked = new DockedShip(entity);
            docked.transaction = transaction;
            const bar = transaction.savepoint('bar');
            transaction.hired.push(FREIGHTER, WARSHIP);
            const members = pendingHireCargoMembers(docked.pendingHires(),
                data);
            expect(members.map(member => member.capacity)).toEqual([130]);
            const fleet = sumFleetCargo([
                { cargo: entity.components.get(CargoComponent), capacity: 20 },
                ...members,
            ]);
            expect(fleet.capacity).toBe(150);
            transaction.release(bar);
            expect(pendingHireCargoMembers(docked.pendingHires(), data)
                .map(member => member.capacity)).toEqual([130]);
        });
});
