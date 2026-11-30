import 'jasmine';
import { SYNTHETIC } from 'novaparse/synthetic/universe';
import { Angle } from 'nova_ecs/datatypes/angle';
import { Position } from 'nova_ecs/datatypes/position';
import { Vector } from 'nova_ecs/datatypes/vector';
import { Entity } from 'nova_ecs/entity';
import { MovementStateComponent } from 'nova_ecs/plugins/movement_plugin';
import { MultiplayerData } from 'nova_ecs/plugins/multiplayer_plugin';
import { World } from 'nova_ecs/world';
import { getSyntheticGameData } from '../../communication/simulation_test_fixture.js';
import { GovtComponent } from '../core/index.js';
import { makeSystem, SIMULATION_STEP_MS } from '../make_system.js';
import { FormationComponent, NpcComponent } from '../npc/index.js';
import {
    applyControlEvents, ControlledByComponent, EscortCommandComponent,
} from '../player/index.js';
import {
    makeShip, TargetComponent, WeaponsStateComponent,
} from '../ship/index.js';
import { completeEntity } from '../spawn/index.js';
import {
    BayFighterComponent, CollectableEscortComponent, ReturnComponent,
} from './bay_plugin.js';

const TICKS_PER_S = 1000 / SIMULATION_STEP_MS;
const PEER = 'rtsticky peer';

/**
 * The player in a Warden (one bay of Skiffs) with a hired Corsair in
 * formation and both Skiffs launched, parked far enough out that an order
 * home takes many seconds to dock.
 */
async function fleetWorld() {
    const gameData = await getSyntheticGameData();
    const world: World = await makeSystem(SYNTHETIC.systems.thessaly,
        gameData, undefined, { npcs: false });
    async function addShip(uuid: string, shipId: string, x: number, y: number,
        setup: (ship: Entity) => void = () => { }) {
        const ship = makeShip(await gameData.data.Ship.get(shipId));
        ship.components.set(MultiplayerData, { owner: 'server' });
        ship.components.set(TargetComponent, { target: undefined });
        setup(ship);
        await completeEntity(world, ship);
        ship.components.set(MovementStateComponent, {
            position: new Position(x, y), velocity: new Vector(0, 0),
            rotation: new Angle(0), accelerating: 0, turning: 0,
            turnBack: false,
        });
        world.entities.set(uuid, ship);
        return ship;
    }
    const player = await addShip('player', SYNTHETIC.ships.warden, 0, 0,
        ship => ship.components.set(ControlledByComponent, { peerId: PEER }));
    await addShip('hired', SYNTHETIC.ships.corsair, 0, 200, ship => {
        ship.components.set(FormationComponent, { leader: 'player', slot: 0 });
        ship.components.set(EscortCommandComponent, { command: 'formation' });
    });
    world.step();
    const weapons = player.components.get(WeaponsStateComponent)!;
    for (let i = 0; i < 10 * TICKS_PER_S && fighters(world).length < 2;
        i++) {
        for (const [, weapon] of weapons) {
            weapon.firing = true;
        }
        world.step();
    }
    for (const [, weapon] of weapons) {
        weapon.firing = false;
    }
    expect(fighters(world).length).withContext('two Skiffs out').toBe(2);
    for (const [i, [, fighter]] of fighters(world).entries()) {
        const bay = fighter.components.get(BayFighterComponent)!;
        delete bay.launchBrake;
        delete bay.launchCoast;
        const movement = fighter.components.get(MovementStateComponent)!;
        movement.position = new Position(3000 + 200 * i, 3000);
        movement.velocity = new Vector(0, 0);
    }
    world.step();
    return { world, gameData, addShip };
}

function fighters(world: World): Array<[string, Entity]> {
    return [...world.entities].filter(([, entity]) =>
        entity.components.has(BayFighterComponent));
}

function press(world: World, action: string) {
    applyControlEvents(world, PEER,
        [{ action: action as never, state: 'start' }]);
    world.step();
    applyControlEvents(world, PEER,
        [{ action: action as never, state: false }]);
    world.step();
}

function steps(world: World, seconds: number) {
    for (let i = 0; i < seconds * TICKS_PER_S; i++) {
        world.step();
    }
}

function distanceToPlayer(world: World, fighter: Entity) {
    return fighter.components.get(MovementStateComponent)!.position
        .subtract(world.entities.get('player')!.components
            .get(MovementStateComponent)!.position).length;
}

/** A fighter back under the player's formation, not on its way home. */
function expectInFormation(world: World, uuid: string, fighter: Entity) {
    expect(world.entities.has(uuid)).withContext(`${uuid} still out`)
        .toBeTrue();
    expect(fighter.components.has(ReturnComponent))
        .withContext(`${uuid} not flying home`).toBeFalse();
    expect(fighter.components.has(CollectableEscortComponent))
        .withContext(`${uuid} not collectable`).toBeFalse();
    expect(fighter.components.get(FormationComponent)?.leader)
        .withContext(`${uuid} in the player's formation`).toBe('player');
}

describe('Orders after "return to ship" (rtsticky)', () => {
    it('(a) formation turns a fighter flying home back into formation',
        async () => {
            const { world } = await fleetWorld();
            press(world, 'returnToBay');
            steps(world, 1);
            for (const [, fighter] of fighters(world)) {
                expect(fighter.components.has(ReturnComponent)).toBeTrue();
            }
            press(world, 'formation');
            const out = fighters(world);
            expect(out.length).toBe(2);
            for (const [uuid, fighter] of out) {
                expect(fighter.components.get(EscortCommandComponent))
                    .toEqual({ command: 'formation' });
                expectInFormation(world, uuid, fighter);
            }
            // ...and it stays out: it keeps a formation station, never
            // reaching the hull it would dock against.
            steps(world, 15);
            for (const [uuid, fighter] of out) {
                expectInFormation(world, uuid, fighter);
                expect(distanceToPlayer(world, fighter))
                    .toBeGreaterThan(50);
            }
            expect(world.entities.get('hired')!.components
                .get(EscortCommandComponent)!.command).toBe('formation');
            // Ordered home again, they go home and dock.
            press(world, 'returnToBay');
            steps(world, 40);
            expect(fighters(world).length).withContext('both docked')
                .toBe(0);
        });

    it('(b) attack after return to ship fights, and formation after it '
        + 'keeps formation', async () => {
            const { world, addShip } = await fleetWorld();
            await addShip('raider', SYNTHETIC.ships.corsair, 3400, 3400,
                ship => {
                    ship.components.set(GovtComponent,
                        { id: SYNTHETIC.govts.raiders });
                    ship.components.set(NpcComponent, {
                        aiType: 3,
                        nextDecision: Number.MAX_SAFE_INTEGER,
                    });
                });
            press(world, 'returnToBay');
            steps(world, 1);
            world.entities.get('player')!.components
                .set(TargetComponent, { target: 'raider' });
            press(world, 'attack');
            for (const [uuid, fighter] of fighters(world)) {
                expect(fighter.components.get(EscortCommandComponent))
                    .toEqual({ command: 'attack', target: 'raider' });
                expect(fighter.components.has(ReturnComponent))
                    .withContext(`${uuid} not flying home`).toBeFalse();
            }
            // The victim goes: the order stays Attack, as an untargeted one
            // with nobody hostile left (reference "Untargeted attack order
            // (fnotarget)": the panel still read Attack), so the fighters
            // keep formation, not the hangar.
            steps(world, 1);
            world.entities.delete('raider');
            steps(world, 1);
            for (const [uuid, fighter] of fighters(world)) {
                expect(fighter.components.get(EscortCommandComponent))
                    .toEqual(jasmine.objectContaining({ command: 'attack',
                        untargeted: true, target: undefined }));
                expectInFormation(world, uuid, fighter);
            }
            // Defend, then formation.
            press(world, 'defend');
            steps(world, 1);
            press(world, 'formation');
            steps(world, 15);
            expect(fighters(world).length).toBe(2);
            for (const [uuid, fighter] of fighters(world)) {
                expectInFormation(world, uuid, fighter);
            }
        });

    it('(c) fighters that docked and launched again keep formation',
        async () => {
            const { world } = await fleetWorld();
            press(world, 'returnToBay');
            steps(world, 40);
            expect(fighters(world).length).withContext('both docked')
                .toBe(0);
            const weapons = world.entities.get('player')!.components
                .get(WeaponsStateComponent)!;
            for (let i = 0; i < 10 * TICKS_PER_S
                && fighters(world).length < 2; i++) {
                for (const [, weapon] of weapons) {
                    weapon.firing = true;
                }
                world.step();
            }
            for (const [, weapon] of weapons) {
                weapon.firing = false;
            }
            expect(fighters(world).length).withContext('relaunched').toBe(2);
            press(world, 'formation');
            steps(world, 15);
            expect(fighters(world).length).toBe(2);
            for (const [uuid, fighter] of fighters(world)) {
                expectInFormation(world, uuid, fighter);
            }
        });
});
