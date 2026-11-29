import 'jasmine';
import { getDefaultOutfitData, OutfitData } from 'novadatainterface/outfit_data';
import {
    getDefaultShipData, getDefaultShipPhysics, ShipData,
} from 'novadatainterface/ship_data';
import { Entity } from 'nova_ecs/entity';
import { SimulationGameDataInterface } from '../client/gamedata/simulation_game_data.js';
import { Stat } from '../nova_plugin/core/index.js';
import {
    ArmorComponent, deriveShipPhysics, IonizationComponent, OutfitsState,
    OutfitsStateComponent, ShieldComponent, shieldFloor, ShipDataComponent,
    shipArmorBounds, ShipPhysicsComponent, shipShieldBounds,
} from '../nova_plugin/ship/index.js';
import { repairForLiftOff } from './lift_off_repair.js';

/**
 * Matthew's playtest (2026-11-28): "I bought a bunch of matrix steel,
 * pushing my current armor percentage less than 33%. Then, I left the
 * spaceport, but my armor wasn't repaired, so I was immediately
 * disabled." The pad's repair filled the stats to the capacity the ship
 * LANDED with; the providers then raised the max after insertion.
 */
describe('repairForLiftOff', () => {
    const HULL_SHIELD = 1500;
    const HULL_ARMOR = 3000;
    const ARMOR_PLATE: OutfitData = {
        ...getDefaultOutfitData(), id: 'nova:501',
        physics: { freeMass: 0, armor: 1000 },
    };
    const SHIELD_CELL: OutfitData = {
        ...getDefaultOutfitData(), id: 'nova:502',
        physics: { freeMass: 0, shield: 1000 },
    };
    const HULL: ShipData = {
        ...getDefaultShipData(), id: 'nova:710',
        physics: {
            ...getDefaultShipPhysics(), shield: HULL_SHIELD, armor: HULL_ARMOR,
            shieldRecharge: 0, armorRecharge: 0,
        },
    };

    function gameDataOf(outfits: OutfitData[]): SimulationGameDataInterface {
        const byId = new Map(outfits.map(o => [o.id, o]));
        return {
            data: { Outfit: { getCached: (id: string) => byId.get(id) } },
        } as unknown as SimulationGameDataInterface;
    }
    const gameData = gameDataOf([ARMOR_PLATE, SHIELD_CELL]);

    function outfits(armor: number, shield: number): OutfitsState {
        const state: OutfitsState = new Map();
        if (armor) {
            state.set(ARMOR_PLATE.id, { count: armor });
        }
        if (shield) {
            state.set(SHIELD_CELL.id, { count: shield });
        }
        return state;
    }

    /** A docked hull: its stats still hold the capacity it landed with. */
    function dockedHull(owned: OutfitsState, landedWith: OutfitsState,
        shieldNow: number, armorNow: number): Entity {
        const ship = new Entity('player');
        ship.components.set(ShipDataComponent, HULL);
        ship.components.set(OutfitsStateComponent, owned);
        const landed = deriveShipPhysics(HULL, gameData, landedWith)!;
        ship.components.set(ShieldComponent, new Stat({
            ...shipShieldBounds(landed), current: shieldNow }));
        ship.components.set(ArmorComponent, new Stat({
            ...shipArmorBounds(landed), current: armorNow }));
        return ship;
    }

    function readings(ship: Entity) {
        const shield = ship.components.get(ShieldComponent)!;
        const armor = ship.components.get(ArmorComponent)!;
        return {
            shield: [shield.current, shield.max, shield.min],
            armor: [armor.current, armor.max],
        };
    }

    it('lifts a ship that bought armor and shield while full off full '
        + 'against the new capacity', () => {
        // 3000 of 10000 would be 30%: under the 33% disable line.
        const ship = dockedHull(outfits(7, 7), outfits(0, 0),
            HULL_SHIELD, HULL_ARMOR);
        repairForLiftOff(ship, gameData);
        expect(readings(ship)).toEqual({
            shield: [8500, 8500, shieldFloor(8500)],
            armor: [10000, 10000],
        });
    });

    it('lifts a ship that landed damaged and bought armor off full', () => {
        const ship = dockedHull(outfits(7, 0), outfits(0, 0), 0, 2400);
        repairForLiftOff(ship, gameData);
        expect(readings(ship)).toEqual({
            shield: [HULL_SHIELD, HULL_SHIELD, shieldFloor(HULL_SHIELD)],
            armor: [10000, 10000],
        });
    });

    it('fills to the LOWER capacity after a sale', () => {
        const ship = dockedHull(outfits(0, 0), outfits(7, 7), 8500, 10000);
        repairForLiftOff(ship, gameData);
        expect(readings(ship)).toEqual({
            shield: [HULL_SHIELD, HULL_SHIELD, shieldFloor(HULL_SHIELD)],
            armor: [HULL_ARMOR, HULL_ARMOR],
        });
    });

    it('leaves the stats exactly where the providers would put them', () => {
        const ship = dockedHull(outfits(3, 2), outfits(0, 0), 100, 200);
        repairForLiftOff(ship, gameData);
        const physics = deriveShipPhysics(HULL, gameData, outfits(3, 2))!;
        const shield = ship.components.get(ShieldComponent)!;
        const armor = ship.components.get(ArmorComponent)!;
        expect({ max: shield.max, min: shield.min, recharge: shield.recharge })
            .toEqual(shipShieldBounds(physics));
        expect({ max: armor.max, min: armor.min, recharge: armor.recharge })
            .toEqual(shipArmorBounds(physics));
    });

    it('clears ionization', () => {
        const ship = dockedHull(outfits(0, 0), outfits(0, 0), 0, 0);
        ship.components.set(IonizationComponent,
            new Stat({ current: 80, max: 100, min: 0, recharge: -5 }));
        repairForLiftOff(ship, gameData);
        expect(ship.components.get(IonizationComponent)!.current).toBe(0);
    });

    it('drops the stats (the providers rebuild them full) when the '
        + 'physics cannot be derived', () => {
        const ship = dockedHull(outfits(1, 0), outfits(0, 0), 0, 100);
        repairForLiftOff(ship, gameDataOf([]));
        expect(ship.components.has(ShieldComponent)).toBeFalse();
        expect(ship.components.has(ArmorComponent)).toBeFalse();
    });

    it('falls back to the attached physics for a hull with no outfit list',
        () => {
            const ship = dockedHull(outfits(0, 0), outfits(0, 0), 0, 100);
            ship.components.delete(OutfitsStateComponent);
            ship.components.set(ShipPhysicsComponent, HULL.physics);
            repairForLiftOff(ship, gameData);
            expect(readings(ship).armor).toEqual([HULL_ARMOR, HULL_ARMOR]);
        });
});
