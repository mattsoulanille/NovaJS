import 'jasmine';
import { isLeft } from 'fp-ts/lib/Either.js';
import { Angle } from 'nova_ecs/datatypes/angle';
import { Position } from 'nova_ecs/datatypes/position';
import { Vector } from 'nova_ecs/datatypes/vector';
import { Entity } from 'nova_ecs/entity';
import { MovementStateComponent } from 'nova_ecs/plugins/movement_plugin';
import { MultiplayerData } from 'nova_ecs/plugins/multiplayer_plugin';
import { SerializerResource } from 'nova_ecs/plugins/serializer_plugin';
import { World } from 'nova_ecs/world';
import { SYNTHETIC } from 'novaparse/synthetic/universe';
import { getSyntheticGameData } from '../../communication/simulation_test_fixture.js';
import { prepareCarriedEscorts } from '../../spaceport/landed_escorts.js';
import { GovtComponent } from '../core/index.js';
import { makeSystem } from '../make_system.js';
import { FormationComponent, NpcComponent } from '../npc/index.js';
import {
    applyControlEvents, ControlledByComponent, EscortCommandComponent, NO_DEAL,
    PlayerEscortComponent, PlayerShipSelector,
} from '../player/index.js';
import {
    FiringGroupComponent, makeShip, TargetComponent, WeaponsStateComponent,
} from '../ship/index.js';
import { completeEntity } from '../spawn/index.js';
import { GateTransit, GateTransitEvent, LandEvent } from '../travel/index.js';
import { EscortLanded, EscortLandedEvent } from './player_escort_plugin.js';

/**
 * ============================================================================
 * Escorts come out of a gate with their guns cold
 * ============================================================================
 *
 * Matthew (2026-11-30): "Escorts that were firing when I land on a
 * hypergate continue firing for like 1 frame when I exit the hypergate in
 * the new system. I think they shouldn't."
 *
 * The cause: the gate sweep (EscortFollowGateSystem) takes an escort out
 * mid-fight with its `firing` flags still latched, and WeaponsSystem runs
 * before EscortCommandBehaviorSystem, so on its first tick in the new
 * system the escort fired once before its command looked around. The fix
 * (ship/weapons_state.ts leaveCombat) lets go of every trigger and drops
 * the lock wherever a ship comes back in from out of the world: every
 * carried escort (prepareCarriedEscorts — a gate, a landing, a jump, a
 * save), the pilot at a dock (client/docking.ts) and through a wormhole
 * (GateDepartureSystem).
 */

const SKIFF = SYNTHETIC.ships.skiff;
const CORSAIR = SYNTHETIC.ships.corsair;
const RAIDERS = SYNTHETIC.govts.raiders;
const GATE = SYNTHETIC.planets.kestrelGate;
const WORMHOLE = SYNTHETIC.planets.ossoryRift;
const PLAYER = 'player';

type GameData = Awaited<ReturnType<typeof getSyntheticGameData>>;

describe('A ship going through a gate (synthetic data)', () => {
    let gameData: GameData;

    beforeEach(async () => {
        gameData = await getSyntheticGameData();
    });

    async function addShip(world: World, uuid: string, shipId: string,
        x: number, y: number, setup: (ship: Entity) => void = () => { }) {
        const ship = makeShip(await gameData.data.Ship.get(shipId));
        ship.components.set(MultiplayerData, { owner: 'server' });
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

    function addPlayer(world: World) {
        return addShip(world, PLAYER, SKIFF, 0, 0, ship => {
            ship.components.set(PlayerShipSelector, undefined);
            ship.components.set(ControlledByComponent, { peerId: 'p' });
        });
    }

    function weapons(ship: Entity) {
        return [...ship.components.get(WeaponsStateComponent) ?? []]
            .map(([, weapon]) => weapon);
    }

    function steps(world: World, ticks: number) {
        for (let i = 0; i < ticks; i++) {
            world.step();
        }
    }

    /**
     * The player beside the Kestrel Gate with a hired escort (a Skiff with
     * a fixed blaster) on an attack order, shooting at a raider, then
     * landing on the gate. Returns the escort's carry event entity, out
     * through the real event codec as the client receives it.
     */
    async function escortSweptMidFight(): Promise<EscortLanded> {
        const world = await makeSystem(SYNTHETIC.systems.kestrel, gameData,
            undefined, { npcs: false });
        await addPlayer(world);
        const escort = await addShip(world, 'escort', SKIFF, -40, 0, ship => {
            ship.components.set(NpcComponent, { aiType: 3 });
            ship.components.set(TargetComponent, { target: undefined });
            ship.components.set(FormationComponent,
                { leader: PLAYER, slot: 0 });
            ship.components.set(EscortCommandComponent,
                { command: 'attack', untargeted: true });
            ship.components.set(FiringGroupComponent, { group: PLAYER });
            ship.components.set(PlayerEscortComponent, {
                player: PLAYER, parent: PLAYER, provenance: 'hired',
                deal: NO_DEAL,
            });
        });
        await addShip(world, 'raider', CORSAIR, 300, 0, ship => {
            ship.components.set(GovtComponent, { id: RAIDERS });
            ship.components.set(NpcComponent, { aiType: 3 });
            ship.components.set(TargetComponent, { target: undefined });
        });
        // Fighting: it has shot at the raider and its trigger is held.
        for (let i = 0; i < 60 * 10
            && !weapons(escort).some(w => w.firing
                && w.lastFired !== undefined); i++) {
            world.step();
        }
        expect(weapons(escort).some(w => w.firing))
            .withContext('the escort is shooting as the player lands')
            .toBeTrue();

        const swept: EscortLanded[] = [];
        world.events.get(EscortLandedEvent)
            .subscribe(({ data }) => swept.push(data));
        world.emit(LandEvent, { id: GATE, uuid: `planet ${GATE}` }, [PLAYER]);
        world.step();
        expect(swept.map(({ uuid }) => uuid)).toEqual(['escort']);

        const serializer = world.resources.get(SerializerResource)!;
        const decoded = serializer.decodeEvent(EscortLandedEvent,
            structuredClone(serializer.encodeEvent(EscortLandedEvent,
                swept[0])));
        if (isLeft(decoded)) {
            throw new Error('Failed to decode the carry event');
        }
        return decoded.right;
    }

    it('brings its escort out of the far gate without a shot, its trigger '
        + 'let go and no lock on the ship it was fighting', async () => {
            const carried = await escortSweptMidFight();
            // Its latched trigger rides the carry: what used to fire.
            expect(weapons(carried.entity).some(w => w.firing)).toBeTrue();

            const vael = await makeSystem(SYNTHETIC.systems.vael, gameData,
                undefined, { npcs: false });
            const player = await addPlayer(vael);
            // Well into the room's clock, so no reload is what holds it.
            steps(vael, 120);
            const [{ uuid, entity }] = prepareCarriedEscorts([{
                player: PLAYER, uuid: carried.uuid, entity: carried.entity,
            }], PLAYER, player, 0, () => 'escort again');
            await completeEntity(vael, entity);
            vael.entities.set(uuid, entity);
            const before = new Set(vael.entities.keys());
            const lastFired = weapons(entity).map(w => w.lastFired);

            vael.step();

            const appeared = [...vael.entities.keys()]
                .filter(id => !before.has(id));
            expect(appeared).withContext('shots on its first tick')
                .toEqual([]);
            expect(weapons(entity).map(w => w.lastFired)).toEqual(lastFired);
            expect(weapons(entity).some(w => w.firing)).toBeFalse();
            expect(weapons(entity).map(w => w.target))
                .toEqual(weapons(entity).map(() => undefined));
            expect(entity.components.get(TargetComponent)?.target)
                .toBeUndefined();
            expect(entity.components.get(EscortCommandComponent)?.command)
                .toBe('formation');
        });

    it('lets go of the pilot\'s trigger and his lock as a wormhole takes '
        + 'him', async () => {
            const ossory = await makeSystem(SYNTHETIC.systems.ossory,
                gameData, undefined, { npcs: false });
            const player = await addPlayer(ossory);
            await addShip(ossory, 'raider', CORSAIR, 300, 0, ship => {
                ship.components.set(GovtComponent, { id: RAIDERS });
            });
            ossory.step();
            player.components.set(TargetComponent, { target: 'raider' });
            applyControlEvents(ossory, 'p',
                [{ action: 'firePrimary', state: 'start' }]);
            ossory.step();
            expect(weapons(player).some(w => w.firing)).toBeTrue();

            const transits: GateTransit[] = [];
            ossory.events.get(GateTransitEvent)
                .subscribe(({ data }) => transits.push(data));
            ossory.emit(LandEvent, { id: WORMHOLE, uuid: `planet ${WORMHOLE}` },
                [PLAYER]);
            for (let i = 0; i < 10 && transits.length === 0; i++) {
                ossory.step();
            }
            expect(transits.length).toBe(1);
            const carried = transits[0].entity;
            expect(weapons(carried).some(w => w.firing)).toBeFalse();
            expect(carried.components.get(TargetComponent)?.target)
                .toBeUndefined();
        });
});
