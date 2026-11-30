import 'jasmine';
import { MockGameData } from 'novadatainterface/mock_game_data';
import { getDefaultShipData } from 'novadatainterface/ship_data';
import { Angle } from 'nova_ecs/datatypes/angle';
import { Position } from 'nova_ecs/datatypes/position';
import { Vector } from 'nova_ecs/datatypes/vector';
import { Entity } from 'nova_ecs/entity';
import { MovementStateComponent } from 'nova_ecs/plugins/movement_plugin';
import { TimeResource } from 'nova_ecs/plugins/time_plugin';
import { makeSystem } from '../make_system.js';
import { FormationComponent, NpcComponent } from '../npc/index.js';
import {
    ControlledByComponent, CreditsComponent, EscortCommandComponent,
    NO_DEAL, PlayerEscortComponent,
} from '../player/index.js';
import {
    applyJettisonCargo, ArmorComponent, Cargo, CargoComponent, DeathEvent,
    DisabledComponent, escortLeavesFleetCargo, FiringGroupComponent, makeShip,
    ShipDataComponent, shipCarriesFleetCargo, SourceComponent,
} from '../ship/index.js';
import { completeEntity } from '../spawn/index.js';
import { applyEscortAction } from './escort_action.js';

/**
 * The player's cargo fleet IN FLIGHT (ship/fleet_holds.ts,
 * escorts/fleet_cargo_members.ts): an escort that leaves takes its
 * proportional share of the pool (MEASURED for a release, reference "Fleet
 * cargo fill and drain order, cargofirst"), and Jettison empties the whole
 * pool (MEASURED docked, cf_b). The rig is the reference's: a 200 t player
 * hull with hired cargo escorts (InherentAI 1) of 50 t (red) and 30 t
 * (blue).
 */
const PEER = 'test peer';
const PLAYER = 'player';
const RED = 'red';
const BLUE = 'blue';
const LANCER = 'test:lancer';
const RED_SHIP = 'test:red';
const BLUE_SHIP = 'test:blue';
const FIGHTER_SHIP = 'test:fighter';
const FOOD = 'cargo:0';
const IND = 'cargo:1';
const MED = 'cargo:2';

async function makeFleet(start: { ship: [string, number][],
    red: [string, number][], blue: [string, number][] }) {
    const gameData = new MockGameData();
    const base = getDefaultShipData();
    const hull = (id: string, inherentAI: number, freeCargo: number) => {
        gameData.data.Ship.map.set(id, {
            ...base, id, inherentAI,
            physics: { ...base.physics, freeCargo },
        });
    };
    hull(LANCER, 3, 200);
    hull(RED_SHIP, 1, 50);
    hull(BLUE_SHIP, 1, 30);
    hull(FIGHTER_SHIP, 1, 40);
    for (const id of [LANCER, RED_SHIP, BLUE_SHIP, FIGHTER_SHIP]) {
        await gameData.data.Ship.get(id);
    }
    const world = await makeSystem('test:system', gameData, undefined,
        { npcs: false });

    async function addShip(uuid: string, shipId: string, cargo: Cargo,
        setup: (ship: Entity) => void, x: number) {
        const ship = makeShip(gameData.data.Ship.map.get(shipId)!);
        ship.components.set(MovementStateComponent, {
            accelerating: 0, position: new Position(x, 2_000),
            rotation: new Angle(0), turnBack: false, turning: 0,
            velocity: new Vector(0, 0),
        });
        setup(ship);
        await completeEntity(world, ship);
        ship.components.set(CargoComponent, cargo);
        world.entities.set(uuid, ship);
        return ship;
    }
    const escortSetup = (ship: Entity) => {
        ship.components.set(FormationComponent, { leader: PLAYER, slot: 0 });
        ship.components.set(EscortCommandComponent, { command: 'formation' });
        ship.components.set(FiringGroupComponent, { group: PLAYER });
        ship.components.set(PlayerEscortComponent,
            { player: PLAYER, parent: PLAYER, provenance: 'hired', deal: NO_DEAL });
        ship.components.set(NpcComponent, { aiType: 1, mode: 'travel' });
    };
    await addShip(PLAYER, LANCER, new Map(start.ship), ship => {
        ship.components.set(ControlledByComponent, { peerId: PEER });
        ship.components.set(CreditsComponent, { credits: 1_000_000 });
    }, 0);
    await addShip(RED, RED_SHIP, new Map(start.red), escortSetup, 100);
    await addShip(BLUE, BLUE_SHIP, new Map(start.blue), escortSetup, 200);
    const cargoOf = (uuid: string) =>
        world.entities.get(uuid)?.components.get(CargoComponent);
    /** The fleet's goods, summed over the player and its escorts. */
    const pool = (...uuids: string[]) => {
        const total = new Map<string, number>();
        for (const uuid of uuids) {
            for (const [key, tons] of cargoOf(uuid) ?? []) {
                total.set(key, (total.get(key) ?? 0) + tons);
            }
        }
        return total;
    };
    return { world, gameData, addShip, escortSetup, cargoOf, pool };
}

describe('an escort leaving the cargo fleet in flight', () => {
    it('takes only its share when RELEASED: 70 t food in a 280 t fleet, the '
        + '50 t red released, 58 t stay (cf_a)', async () => {
            const { world, cargoOf, pool } = await makeFleet({
                ship: [], red: [[FOOD, 50]], blue: [[FOOD, 20]],
            });
            applyEscortAction(world, PEER,
                { kind: 'releaseEscort', target: RED });
            expect(pool(PLAYER, BLUE)).toEqual(new Map([[FOOD, 58]]));
            // Escorts first: blue full, the overflow in the player's hold.
            expect(cargoOf(BLUE)).toEqual(new Map([[FOOD, 30]]));
            expect(cargoOf(PLAYER)).toEqual(new Map([[FOOD, 28]]));
            // The released ship leaves carrying the share it took.
            expect(cargoOf(RED)).toEqual(new Map([[FOOD, 12]]));
            expect(world.entities.get(RED)!.components
                .has(PlayerEscortComponent)).toBeFalse();
        });

    it('takes floor(held x hold / fleet) of EACH good: red then blue, '
        + '21 / 14 / 35 -> 18 / 12 / 29 -> 16 / 11 / 26 (cf_c)', async () => {
            const { world, pool } = await makeFleet({
                ship: [],
                red: [[FOOD, 21], [IND, 14], [MED, 15]],
                blue: [[MED, 20]],
            });
            applyEscortAction(world, PEER,
                { kind: 'releaseEscort', target: RED });
            expect(pool(PLAYER, BLUE)).toEqual(
                new Map([[FOOD, 18], [IND, 12], [MED, 29]]));
            applyEscortAction(world, PEER,
                { kind: 'releaseEscort', target: BLUE });
            expect(pool(PLAYER)).toEqual(
                new Map([[FOOD, 16], [IND, 11], [MED, 26]]));
        });

    it('loses the share rounded UP when DESTROYED (blc_kill: 21 / 14 / 35 '
        + '-> 17 / 11 / 28)', async () => {
        const { world, pool } = await makeFleet({
            ship: [], red: [[FOOD, 21], [IND, 14], [MED, 15]],
            blue: [[MED, 20]],
        });
        const time = world.resources.get(TimeResource)!;
        world.emit(DeathEvent, { ...time }, [RED]);
        world.step();
        expect(pool(PLAYER, BLUE)).toEqual(
            new Map([[FOOD, 17], [IND, 11], [MED, 28]]));
    });

    it('loses it at the DISABLE, not the explosion (blc_kill: the HUD read '
        + '17 / 11 / 28, Free 174, on the disabling hit)', async () => {
        const { world, pool, cargoOf } = await makeFleet({
            ship: [], red: [[FOOD, 21], [IND, 14], [MED, 15]],
            blue: [[MED, 20]],
        });
        world.step();
        // Nothing has left yet.
        expect(pool(PLAYER, RED, BLUE)).toEqual(
            new Map([[FOOD, 21], [IND, 14], [MED, 35]]));
        const red = world.entities.get(RED)!;
        red.components.get(ArmorComponent)!.current = 1;
        world.step();
        expect(red.components.has(DisabledComponent)).toBeTrue();
        expect(pool(PLAYER, BLUE)).toEqual(
            new Map([[FOOD, 17], [IND, 11], [MED, 28]]));
        // The disabled hold carries the share it lost, and is out of the
        // fleet: no longer a freighter of the player's.
        expect(cargoOf(RED)).toEqual(new Map([[FOOD, 4], [IND, 3], [MED, 7]]));
        expect(shipCarriesFleetCargo(red,
            red.components.get(ShipDataComponent))).toBeFalse();
        // Its death later moves nothing more, nor does a release.
        const time = world.resources.get(TimeResource)!;
        world.emit(DeathEvent, { ...time }, [RED]);
        world.step();
        escortLeavesFleetCargo(world.entities, PLAYER, RED);
        expect(pool(PLAYER, BLUE)).toEqual(
            new Map([[FOOD, 17], [IND, 11], [MED, 28]]));
    });

    it('a RELEASE of the same escort keeps 18 / 12 / 29 (cf_c)', async () => {
        const { world, pool } = await makeFleet({
            ship: [], red: [[FOOD, 21], [IND, 14], [MED, 15]],
            blue: [[MED, 20]],
        });
        escortLeavesFleetCargo(world.entities, PLAYER, RED);
        expect(pool(PLAYER, BLUE)).toEqual(
            new Map([[FOOD, 18], [IND, 12], [MED, 29]]));
    });

    it('leaves mission cargo in the player\'s hold alone', async () => {
        const { world, cargoOf } = await makeFleet({
            ship: [['mission:nova:700', 40]], red: [[FOOD, 50]],
            blue: [[FOOD, 20]],
        });
        escortLeavesFleetCargo(world.entities, PLAYER, RED);
        expect(cargoOf(PLAYER)!.get('mission:nova:700')).toBe(40);
    });

    it('ignores a bay fighter, which is not a freighter', async () => {
        const { world, addShip, escortSetup, pool } = await makeFleet({
            ship: [], red: [[FOOD, 50]], blue: [[FOOD, 20]],
        });
        await addShip('fighter', FIGHTER_SHIP, new Map(), ship => {
            escortSetup(ship);
            ship.components.set(SourceComponent, PLAYER);
        }, 300);
        escortLeavesFleetCargo(world.entities, PLAYER, 'fighter');
        expect(pool(PLAYER, RED, BLUE)).toEqual(new Map([[FOOD, 70]]));
        // ...and its hold does not take any of the share either.
        escortLeavesFleetCargo(world.entities, PLAYER, RED);
        expect(pool(PLAYER, BLUE)).toEqual(new Map([[FOOD, 58]]));
    });
});

describe('jettisoning cargo in flight with cargo escorts', () => {
    it('empties the whole pool, the escorts\' share too (cf_b)', async () => {
        const { world, cargoOf } = await makeFleet({
            ship: [], red: [[FOOD, 50]], blue: [[FOOD, 20]],
        });
        applyJettisonCargo(world, PEER);
        for (const uuid of [PLAYER, RED, BLUE]) {
            expect(cargoOf(uuid)).toEqual(new Map());
        }
        // The escorts stay hired.
        expect(world.entities.get(RED)!.components
            .get(PlayerEscortComponent)?.player).toBe(PLAYER);
    });
});
