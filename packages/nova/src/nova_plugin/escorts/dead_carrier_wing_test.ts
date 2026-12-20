import 'jasmine';
import { Angle } from 'nova_ecs/datatypes/angle';
import { Position } from 'nova_ecs/datatypes/position';
import { Vector } from 'nova_ecs/datatypes/vector';
import { Entity } from 'nova_ecs/entity';
import { MovementStateComponent } from 'nova_ecs/plugins/movement_plugin';
import { MultiplayerData } from 'nova_ecs/plugins/multiplayer_plugin';
import { World } from 'nova_ecs/world';
import { SYNTHETIC } from 'novaparse/synthetic/universe';
import { getSyntheticGameData } from '../../communication/simulation_test_fixture.js';
import { GovtComponent } from '../core/index.js';
import { makeSystem, SIMULATION_STEP_MS } from '../make_system.js';
import { FormationComponent, NpcComponent } from '../npc/index.js';
import {
    applyControlEvents, ControlledByComponent, EscortCommandComponent, NO_DEAL,
    PlayerEscortComponent,
} from '../player/index.js';
import {
    FiringGroupComponent, makeShip, OutfitsStateComponent, OwnerComponent,
    TargetComponent,
} from '../ship/index.js';
import { completeEntity } from '../spawn/index.js';
import { BayFighterComponent, ReturnComponent } from './bay_plugin.js';
import { escortParent } from './escort_command_plugin.js';

const TICKS_PER_S = 1000 / SIMULATION_STEP_MS;
const PEER = 'dead carrier peer';
const WARDEN = SYNTHETIC.ships.warden;
const CORSAIR = SYNTHETIC.ships.corsair;
const SKIFF = SYNTHETIC.ships.skiff;
const RAIDERS = SYNTHETIC.govts.raiders;

/**
 * ============================================================================
 * A hired carrier dies with its wing out (#430)
 * ============================================================================
 *
 * The player (a Skiff, no bays of its own) hires a Heron Warden, orders it
 * onto a raider, and both of its Skiffs launch. The carrier is then
 * destroyed, and the raider after it. Before the fix the wing kept its
 * dead carrier as its parent: nothing steered it once the fight was over,
 * it flew off in a straight line, and no order reached it.
 *
 * What the fighters do instead is UNMEASURED on the original (nothing in
 * docs/reference_experiments.md covers an escort carrier's death): they
 * become the player's direct escorts, take a formation slot on the player
 * once their fight is over, obey the order keys, and on Alt+C dock at the
 * player's ship credited to nothing (bay_plugin's nested-bay ruling).
 */
describe('A dead carrier escort\'s wing (#430)', () => {
    let world: World;

    async function addShip(gameData: Awaited<ReturnType<
        typeof getSyntheticGameData>>, uuid: string, shipId: string,
        x: number, y: number, setup: (ship: Entity) => void = () => { }) {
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

    beforeEach(async () => {
        const gameData = await getSyntheticGameData();
        world = await makeSystem(SYNTHETIC.systems.thessaly, gameData,
            undefined, { npcs: false });
        await addShip(gameData, 'player', SKIFF, 0, 300, ship => {
            ship.components.set(ControlledByComponent, { peerId: PEER });
        });
        await addShip(gameData, 'raider', CORSAIR, 600, 0, ship => {
            ship.components.set(GovtComponent, { id: RAIDERS });
        });
        await addShip(gameData, 'carrier', WARDEN, 0, 0, ship => {
            ship.components.set(NpcComponent, { aiType: 3 });
            ship.components.set(FormationComponent,
                { leader: 'player', slot: 0 });
            ship.components.set(EscortCommandComponent,
                { command: 'formation' });
            ship.components.set(FiringGroupComponent, { group: 'player' });
            ship.components.set(PlayerEscortComponent, {
                player: 'player', parent: 'player', provenance: 'hired',
                deal: NO_DEAL,
            });
        });
        world.step();
        world.entities.get('player')!.components.get(TargetComponent)!
            .target = 'raider';
        press('attack');
        for (let i = 0; i < 10 * TICKS_PER_S && wings().length < 2; i++) {
            world.step();
        }
        expect(wings().length).withContext('both skiffs out').toBe(2);
    });

    function wings(): [string, Entity][] {
        return [...world.entities].filter(([, entity]) =>
            entity.components.has(BayFighterComponent));
    }

    function press(action: string) {
        applyControlEvents(world, PEER,
            [{ action: action as never, state: 'start' }]);
        world.step();
        applyControlEvents(world, PEER,
            [{ action: action as never, state: false }]);
        world.step();
    }

    function steps(seconds: number) {
        for (let i = 0; i < seconds * TICKS_PER_S; i++) {
            world.step();
        }
    }

    function distanceToPlayer(wing: Entity) {
        return wing.components.get(MovementStateComponent)!.position
            .subtract(world.entities.get('player')!.components
                .get(MovementStateComponent)!.position).length;
    }

    function killCarrierThenRaider() {
        world.entities.delete('carrier');
        steps(1);
        // Still fighting: the raider is alive, and they stay on it.
        for (const [uuid, wing] of wings()) {
            expect(wing.components.get(EscortCommandComponent))
                .withContext(uuid).toEqual(jasmine.objectContaining(
                    { command: 'attack', target: 'raider' }));
        }
        world.entities.delete('raider');
        steps(1);
    }

    it('re-parents the wing to the player and keeps it in formation there',
        () => {
            killCarrierThenRaider();
            const out = wings();
            expect(out.length).toBe(2);
            for (const [uuid, wing] of out) {
                expect(escortParent(wing)).withContext(uuid).toBe('player');
                expect(wing.components.get(OwnerComponent)?.owner)
                    .withContext(uuid).toBe('player');
                expect(wing.components.get(PlayerEscortComponent))
                    .withContext(uuid).toEqual(jasmine.objectContaining(
                        { player: 'player', parent: 'player' }));
                expect(wing.components.get(FormationComponent)?.leader)
                    .withContext(uuid).toBe('player');
            }
            // Distinct slots: they do not stack on one station.
            const slots = out.map(([, wing]) =>
                wing.components.get(FormationComponent)!.slot);
            expect(new Set(slots).size).toBe(2);
            // Thirty seconds on they are still with the player, not
            // thousands of pixels off in a straight line.
            steps(30);
            for (const [uuid, wing] of wings()) {
                expect(distanceToPlayer(wing)).withContext(uuid)
                    .toBeLessThan(400);
                expect(wing.components.get(MovementStateComponent)!
                    .velocity.length).withContext(uuid).toBeLessThan(20);
            }
            expect(wings().length).toBe(2);
        });

    it('obeys hold, formation and attack from the player', async () => {
        killCarrierThenRaider();
        press('holdPosition');
        for (const [uuid, wing] of wings()) {
            expect(wing.components.get(EscortCommandComponent))
                .withContext(uuid).toEqual({ command: 'holdPosition' });
        }
        press('formation');
        for (const [uuid, wing] of wings()) {
            expect(wing.components.get(EscortCommandComponent))
                .withContext(uuid).toEqual({ command: 'formation' });
        }
        // A new hostile, targeted and `f`.
        const gameData = await getSyntheticGameData();
        await addShip(gameData, 'raider2', CORSAIR, -600, 0, ship => {
            ship.components.set(GovtComponent, { id: RAIDERS });
        });
        world.step();
        world.entities.get('player')!.components.get(TargetComponent)!
            .target = 'raider2';
        press('attack');
        for (const [uuid, wing] of wings()) {
            expect(wing.components.get(EscortCommandComponent))
                .withContext(uuid).toEqual(jasmine.objectContaining(
                    { command: 'attack', target: 'raider2' }));
        }
    });

    it('docks at the player\'s ship on Alt+C, credited to nothing', () => {
        killCarrierThenRaider();
        const player = world.entities.get('player')!;
        const outfitsBefore = JSON.stringify(
            [...player.components.get(OutfitsStateComponent) ?? []]);
        press('returnToBay');
        for (const [uuid, wing] of wings()) {
            expect(wing.components.has(ReturnComponent)).withContext(uuid)
                .toBeTrue();
        }
        for (let i = 0; i < 30 * TICKS_PER_S && wings().length > 0; i++) {
            world.step();
        }
        expect(wings().length).withContext('both docked').toBe(0);
        expect(JSON.stringify(
            [...player.components.get(OutfitsStateComponent) ?? []]))
            .toBe(outfitsBefore);
    });
});
