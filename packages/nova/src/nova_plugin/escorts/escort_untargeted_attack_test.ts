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
import { makeSystem } from '../make_system.js';
import { FormationComponent, NpcComponent } from '../npc/index.js';
import {
    applyControlEvents, ControlledByComponent, EscortCommandComponent, NO_DEAL,
    PlayerEscortComponent,
} from '../player/index.js';
import {
    DisabledComponent, FiringGroupComponent, makeShip, TargetComponent,
    WeaponsStateComponent,
} from '../ship/index.js';
import { completeEntity } from '../spawn/index.js';

/**
 * ============================================================================
 * `f` with nothing targeted: the escorts go after the owner's hostiles
 * ============================================================================
 *
 * Matthew (2026-11-29): "`F` without a target selected should tell escorts
 * to generally go attack things that are iff hostile to the player."
 * Reference "Untargeted attack order (fnotarget)": with armed hostiles on
 * screen and nothing targeted, `f` sent both escorts and both bay fighters
 * out within half a second; they destroyed one hostile, then the other,
 * and came back into formation, the panel still reading Attack.
 * (escort_command_plugin.ts, UNTARGETED ATTACK.)
 */

const SKIFF = SYNTHETIC.ships.skiff;
const CORSAIR = SYNTHETIC.ships.corsair;
const RAIDERS = SYNTHETIC.govts.raiders;
const MERIDIAN = SYNTHETIC.govts.meridian;

type GameData = Awaited<ReturnType<typeof getSyntheticGameData>>;

describe('An untargeted attack order (synthetic data)', () => {
    let gameData: GameData;
    let world: World;

    beforeEach(async () => {
        gameData = await getSyntheticGameData();
        world = await makeSystem(SYNTHETIC.systems.thessaly, gameData,
            undefined, { npcs: false });
    });

    async function addShip(uuid: string, shipId: string, x: number, y: number,
        setup: (ship: Entity) => void = () => { }) {
        const ship = makeShip(await gameData.data.Ship.get(shipId));
        ship.components.set(MultiplayerData, { owner: 'server' });
        setup(ship);
        await completeEntity(world, ship);
        ship.components.set(MovementStateComponent, {
            position: new Position(x, y),
            velocity: new Vector(0, 0),
            rotation: new Angle(0),
            accelerating: 0,
            turning: 0,
            turnBack: false,
        });
        world.entities.set(uuid, ship);
        return ship;
    }

    /** The player and one hired escort (a Skiff with a blaster) in
     * formation, on an attack order with no target. */
    async function setUp() {
        await addShip('player', SKIFF, 0, 0, ship => {
            ship.components.set(ControlledByComponent, { peerId: 'p' });
        });
        return addShip('escort', SKIFF, -40, 0, ship => {
            ship.components.set(NpcComponent, { aiType: 3 });
            ship.components.set(TargetComponent, { target: undefined });
            ship.components.set(FormationComponent,
                { leader: 'player', slot: 0 });
            ship.components.set(EscortCommandComponent,
                { command: 'attack', untargeted: true });
            ship.components.set(FiringGroupComponent, { group: 'player' });
            ship.components.set(PlayerEscortComponent, {
                player: 'player', parent: 'player', provenance: 'hired',
                deal: NO_DEAL,
            });
        });
    }

    /** A warship (AI 3) of the always-attacks-player raiders: hostile on
     * sight, red on the HUD. */
    function addRaider(uuid: string, x: number, y: number) {
        return addShip(uuid, CORSAIR, x, y, ship => {
            ship.components.set(GovtComponent, { id: RAIDERS });
            ship.components.set(NpcComponent, { aiType: 3 });
            ship.components.set(TargetComponent, { target: undefined });
        });
    }

    function step(ticks: number) {
        for (let i = 0; i < ticks; i++) {
            world.step();
        }
    }

    function disable(uuid: string) {
        world.entities.get(uuid)!.components.set(DisabledComponent,
            { repairAt: null, hulk: true });
    }

    function engaged(escort: Entity) {
        return escort.components.get(TargetComponent)?.target;
    }

    function firing(escort: Entity) {
        return [...escort.components.get(WeaponsStateComponent) ?? []]
            .some(([, weapon]) => weapon.firing);
    }

    /** The order: still an untargeted Attack, its engagement in
     * `target`. */
    function order(escort: Entity) {
        const command = escort.components.get(EscortCommandComponent)!;
        return { command: command.command, untargeted: command.untargeted,
            target: command.target };
    }

    function distance(a: Entity, b: Entity) {
        return a.components.get(MovementStateComponent)!.position
            .subtract(b.components.get(MovementStateComponent)!.position)
            .length;
    }

    it('engages a hostile ship and fires on it, the order unchanged',
        async () => {
            const escort = await setUp();
            await addRaider('raider', 500, 0);
            step(2);
            expect(engaged(escort)).toBe('raider');
            let fired = false;
            for (let i = 0; i < 60 * 6 && !fired; i++) {
                step(1);
                fired = firing(escort);
            }
            expect(fired).withContext('the escort fired').toBeTrue();
            expect(order(escort)).toEqual(
                { command: 'attack', untargeted: true, target: 'raider' });
        });

    it('leaves a neutral ship alone and keeps formation', async () => {
        const escort = await setUp();
        await addShip('trader', SKIFF, 200, 0, ship => {
            ship.components.set(GovtComponent, { id: MERIDIAN });
            ship.components.set(NpcComponent, { aiType: 1 });
            ship.components.set(TargetComponent, { target: undefined });
        });
        step(180);
        expect(engaged(escort)).toBeUndefined();
        expect(firing(escort)).toBeFalse();
        expect(distance(escort, world.entities.get('player')!))
            .toBeLessThan(150);
        expect(order(escort)).toEqual(
            { command: 'attack', untargeted: true, target: undefined });
    });

    it('goes after a hostile that arrives after the order', async () => {
        const escort = await setUp();
        step(120);
        expect(engaged(escort)).toBeUndefined();
        await addRaider('late', 600, 200);
        step(2);
        expect(engaged(escort)).toBe('late');
    });

    it('stays on its victim while it lives, then takes the next, then '
        + 'formation with the order standing', async () => {
            const escort = await setUp();
            await addRaider('first', 300, 0);
            await addRaider('second', -900, 0);
            step(2);
            expect(engaged(escort)).toBe('first');
            // The other comes right next to the escort: it keeps its
            // victim.
            const escortPosition = escort.components
                .get(MovementStateComponent)!.position;
            world.entities.get('second')!.components
                .get(MovementStateComponent)!.position =
                new Position(escortPosition.x, escortPosition.y + 30);
            step(30);
            expect(engaged(escort)).toBe('first');
            // Gone: the next hostile.
            world.entities.delete('first');
            step(2);
            expect(engaged(escort)).toBe('second');
            world.entities.delete('second');
            step(2);
            expect(engaged(escort)).toBeUndefined();
            expect(order(escort)).toEqual(
                { command: 'attack', untargeted: true, target: undefined });
        });

    it('leaves a victim it disabled for another hostile, and finishes it '
        + 'when it is the only one (reference fnotarget keepctl; EC wave 48)',
    async () => {
        const escort = await setUp();
        await addRaider('first', 300, 0);
        step(2);
        expect(engaged(escort)).toBe('first');
        disable('first');
        step(30);
        expect(engaged(escort)).toBe('first');
        await addRaider('second', -900, 0);
        step(2);
        expect(engaged(escort)).toBe('second');
    });

    it('`f` on a target: on to the other hostiles once it is disabled, '
        + 'then an untargeted attack once it is gone (reference fnotarget '
        + 'keepctl)', async () => {
            const escort = await setUp();
            await addRaider('picked', 300, 0);
            await addRaider('other', -600, 0);
            escort.components.set(EscortCommandComponent,
                { command: 'attack', target: 'picked' });
            step(2);
            expect(engaged(escort)).toBe('picked');
            expect(order(escort)).toEqual(
                { command: 'attack', untargeted: undefined, target: 'picked' });
            disable('picked');
            step(2);
            expect(order(escort)).toEqual(
                { command: 'attack', untargeted: true, target: 'other' });
            world.entities.delete('other');
            world.entities.delete('picked');
            step(2);
            expect(order(escort)).toEqual(
                { command: 'attack', untargeted: true, target: undefined });
        });

    it('`f` again on the disabled victim it named changes nothing, '
        + 'whether the escort finishes it or has moved on (reference '
        + '"Repeated targeted f, refsound")', async () => {
            const escort = await setUp();
            const player = world.entities.get('player')!;
            player.components.set(TargetComponent, { target: 'picked' });
            const pressAttack = () => {
                applyControlEvents(world, 'p',
                    [{ action: 'attack', state: 'start' }]);
                world.step();
                applyControlEvents(world, 'p',
                    [{ action: 'attack', state: false }]);
                world.step();
            };
            await addRaider('picked', 300, 0);
            pressAttack();
            expect(escort.components.get(EscortCommandComponent))
                .toEqual({ command: 'attack', target: 'picked' });
            // Alone, disabled: the escort finishes it; the order names it.
            disable('picked');
            step(2);
            expect(escort.components.get(EscortCommandComponent)).toEqual(
                { command: 'attack', untargeted: true, target: 'picked',
                    named: 'picked' });
            pressAttack();
            expect(escort.components.get(EscortCommandComponent)).toEqual(
                { command: 'attack', untargeted: true, target: 'picked',
                    named: 'picked' });
            // Another hostile: the escort goes for it, and `f` on the
            // disabled victim leaves it there.
            await addRaider('other', -600, 0);
            step(2);
            expect(engaged(escort)).toBe('other');
            pressAttack();
            step(2);
            expect(engaged(escort)).toBe('other');
            expect(escort.components.get(EscortCommandComponent)).toEqual(
                { command: 'attack', untargeted: true, target: 'other',
                    named: 'picked' });
            // A new target is a new order.
            player.components.set(TargetComponent, { target: 'other' });
            pressAttack();
            expect(escort.components.get(EscortCommandComponent))
                .toEqual({ command: 'attack', target: 'other' });
        });

    it('never picks a disabled ship as a new victim', async () => {
        const escort = await setUp();
        await addRaider('hulk', 300, 0);
        world.entities.get('hulk')!.components.set(DisabledComponent,
            { repairAt: null, hulk: true });
        step(30);
        expect(engaged(escort)).toBeUndefined();
    });
});
