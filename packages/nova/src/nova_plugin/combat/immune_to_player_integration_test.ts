import 'jasmine';
import { UUID } from 'nova_ecs/arg_types';
import { Angle } from 'nova_ecs/datatypes/angle';
import { Position } from 'nova_ecs/datatypes/position';
import { Vector } from 'nova_ecs/datatypes/vector';
import { Entity } from 'nova_ecs/entity';
import { MovementStateComponent } from 'nova_ecs/plugins/movement_plugin';
import { MultiplayerData } from 'nova_ecs/plugins/multiplayer_plugin';
import { System } from 'nova_ecs/system';
import { World } from 'nova_ecs/world';
import { SYNTHETIC } from 'novaparse/synthetic/universe';
import { getDefaultDudeData } from 'novadatainterface/dude_data';
import { getSyntheticGameData } from '../../communication/simulation_test_fixture.js';
import { makeSystem } from '../make_system.js';
import { ControlledByComponent } from '../player/index.js';
import {
    DamagedEvent, FiringGroupComponent, ImmuneToPlayerComponent, makeShip,
    markImmuneToPlayer, TargetComponent,
} from '../ship/index.js';
import { completeEntity, loadWeaponsGameData } from '../spawn/index.js';
import { WeaponEntries } from './fire_weapon_plugin.js';

/**
 * düde Flags 0x0100 (ship/immune_to_player.ts): "Ships of this dude type
 * can't be hit by the player and their shots can't hit the player". ARPIA's
 * Spaceball interference ships; Matthew: "ships that you can't hit (except
 * via accidental blast damage)".
 *
 * Synthetic data: a player Skiff at the top, an NPC Corsair 150 px below
 * it, and a third Corsair (the backstop) 150 px further down, all facing
 * -y or +y down one line, so a shot that passes the middle ship lands on
 * the next one.
 */

const SKIFF = SYNTHETIC.ships.skiff;
const CORSAIR = SYNTHETIC.ships.corsair;
const BLASTER = SYNTHETIC.weapons.blaster;
const BEAM = SYNTHETIC.weapons.beam;
const FLASHPOINT = SYNTHETIC.weapons.flashpoint;

type GameData = Awaited<ReturnType<typeof getSyntheticGameData>>;

describe('düde Flags 0x0100: ships immune to the player', () => {
    let gameData: GameData;
    let world: World;
    let damaged: Array<{ uuid: string, damager: string }>;

    beforeEach(async () => {
        gameData = await getSyntheticGameData();
        world = await makeSystem(SYNTHETIC.systems.thessaly, gameData,
            undefined, { npcs: false });
        damaged = [];
        world.addSystem(new System({
            name: 'DamageRecorder',
            events: [DamagedEvent],
            args: [DamagedEvent, UUID] as const,
            step({ damager }, uuid) {
                damaged.push({ uuid, damager });
            },
        }));
    });

    async function addShip(uuid: string, shipId: string, y: number,
        facing: 'up' | 'down', setup: (ship: Entity) => void = () => { }) {
        const ship = makeShip(await gameData.data.Ship.get(shipId));
        ship.components.set(MultiplayerData, { owner: 'server' });
        setup(ship);
        await completeEntity(world, ship);
        ship.components.set(MovementStateComponent, {
            position: new Position(1000, y),
            velocity: new Vector(0, 0),
            // Angle 0 faces -y.
            rotation: new Angle(facing === 'up' ? 0 : Math.PI),
            accelerating: 0,
            turning: 0,
            turnBack: false,
        });
        world.entities.set(uuid, ship);
        return ship;
    }

    function step(ticks: number) {
        for (let i = 0; i < ticks; i++) {
            world.step();
        }
    }

    async function fire(weaponId: string, from: string, target?: string) {
        await loadWeaponsGameData(world, [weaponId]);
        world.entities.get(from)!.components.set(TargetComponent, { target });
        const weapon = world.resources.get(WeaponEntries)!.getCached(weaponId);
        const shot = weapon!.fireFromEntity(from, false);
        expect(shot).withContext(`${from} fired ${weaponId}`).toBeDefined();
        return shot!;
    }

    const hitsOn = (uuid: string) => damaged.filter(h => h.uuid === uuid);
    const immune = (ship: Entity) =>
        markImmuneToPlayer(ship, { ...getDefaultDudeData(), immuneToPlayer: true });

    /** The player at the BOTTOM facing up (-y), the middle ship 150 px
     * above him, the backstop 150 px above that. */
    async function playerShootsUp(middleImmune: boolean) {
        await addShip('player', SKIFF, 1000, 'up', ship =>
            ship.components.set(ControlledByComponent, { peerId: 'peer' }));
        await addShip('middle', CORSAIR, 850, 'down',
            middleImmune ? immune : undefined);
        await addShip('backstop', CORSAIR, 700, 'down');
        step(20);
    }

    it('stamps the marker only from a düde that sets the flag', () => {
        const plain = new Entity();
        markImmuneToPlayer(plain, getDefaultDudeData());
        expect(plain.components.has(ImmuneToPlayerComponent)).toBeFalse();
        const flagged = new Entity();
        immune(flagged);
        expect(flagged.components.has(ImmuneToPlayerComponent)).toBeTrue();
    });

    it('lets the player\'s bolt fly THROUGH an immune ship into the one '
        + 'behind it', async () => {
            await playerShootsUp(true);
            await fire(BLASTER, 'player');
            step(90);
            expect(hitsOn('middle').length).toBe(0);
            expect(hitsOn('backstop').length).toBe(1);
        });

    it('control: the same bolt stops on an ordinary ship', async () => {
        await playerShootsUp(false);
        await fire(BLASTER, 'player');
        step(90);
        expect(hitsOn('middle').length).toBe(1);
        expect(hitsOn('backstop').length).toBe(0);
    });

    it('lets the player\'s beam pass through it too', async () => {
        // The Lance Beam reaches 220 px: the line drawn in closer.
        await addShip('player', SKIFF, 1000, 'up', ship =>
            ship.components.set(ControlledByComponent, { peerId: 'peer' }));
        await addShip('middle', CORSAIR, 920, 'down', immune);
        await addShip('backstop', CORSAIR, 840, 'down');
        step(20);
        await fire(BEAM, 'player');
        step(20);
        expect(hitsOn('middle').length).toBe(0);
        expect(hitsOn('backstop').length).toBeGreaterThan(0);
    });

    it('lets the player\'s ESCORT\'s bolt (his firing group) pass through',
        async () => {
            await playerShootsUp(true);
            await addShip('escort', SKIFF, 1050, 'up', ship =>
                ship.components.set(FiringGroupComponent,
                    { group: 'player' }));
            // Out of the player's own way: the escort sits under him.
            world.entities.get('player')!.components
                .get(MovementStateComponent)!.position = new Position(900, 1000);
            step(2);
            await fire(BLASTER, 'escort');
            step(90);
            expect(hitsOn('middle').length).toBe(0);
            expect(hitsOn('backstop').length).toBe(1);
        });

    it('lets an immune ship\'s bolt pass through the player', async () => {
        // The immune ship at the top shoots DOWN through the player into
        // an ordinary ship below him.
        await addShip('shooter', CORSAIR, 700, 'down', immune);
        await addShip('player', SKIFF, 850, 'up', ship =>
            ship.components.set(ControlledByComponent, { peerId: 'peer' }));
        await addShip('backstop', CORSAIR, 1000, 'up');
        step(20);
        await fire(BLASTER, 'shooter');
        step(90);
        expect(hitsOn('player').length).toBe(0);
        expect(hitsOn('backstop').length).toBe(1);
    });

    it('still lets an immune ship\'s shots hit an NPC', async () => {
        await addShip('shooter', CORSAIR, 700, 'down', immune);
        await addShip('npc', CORSAIR, 850, 'up');
        step(20);
        await fire(BLASTER, 'shooter');
        step(90);
        expect(hitsOn('npc').length).toBe(1);
    });

    it('still lets the player\'s BLAST damage it ("except via accidental '
        + 'blast damage")', async () => {
            await playerShootsUp(true);
            // A one-frame shot whose 400 px blast goes off at once.
            await fire(FLASHPOINT, 'player');
            step(10);
            expect(hitsOn('middle').length).toBeGreaterThan(0);
        });
});
