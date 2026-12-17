import 'jasmine';
import { Angle } from 'nova_ecs/datatypes/angle';
import { Position } from 'nova_ecs/datatypes/position';
import { Vector } from 'nova_ecs/datatypes/vector';
import { MovementStateComponent } from 'nova_ecs/plugins/movement_plugin';
import { SerializerResource } from 'nova_ecs/plugins/serializer_plugin';
import {
    restoreWireWorldSnapshot, restoreWorld, snapshotWorld, wireSnapshotWorld,
    WireWorldSnapshot,
} from 'nova_ecs/plugins/snapshot_plugin';
import { hashWorld } from 'nova_ecs/plugins/world_hash';
import { World } from 'nova_ecs/world';
import { SYNTHETIC } from 'novaparse/synthetic/universe';
import { DeltaFrameEncoder, EntityFrame } from '../../communication/simulation_frame.js';
import {
    getSyntheticGameData,
} from '../../communication/simulation_test_fixture.js';
import { MissionUniverse } from '../../spaceport/mission_universe.js';
import { applySetTarget, styleForTarget } from '../combat/index.js';
import { deriveEntityComponents, SystemIdResource } from '../core/index.js';
import { ControlBitsComponent } from '../ncb/index.js';
import { NpcComponent } from '../npc/index.js';
import {
    ActiveMission, ControlledByComponent, GOAL_DESTROY,
    MissionsComponent,
    MissionShipComponent, PendingMissionJumpComponent, ShipObjective,
    swornFoeOf,
} from '../player/index.js';
import { LegalRecordsComponent } from '../reputation/index.js';
import { completeEntity } from '../spawn/index.js';
import { makeShip, TargetComponent } from '../ship/index.js';
import { makeSystem, SIMULATION_STEP_MS } from '../make_system.js';
import { buildMissionShipSpawns } from './mission_ship_spawn.js';

/**
 * ============================================================================
 * A ShipBehav 0 special ship keeps attacking the player
 * ============================================================================
 *
 * Matthew's playtest report (2026-11-29, his pilot Cade Connelly): "The
 * Free Traders (pirates) on Pirate Hunt III on arpia have become passive
 * to me and are no longer attacking." That is ARPIA mïsn 935, "Pirate Raid
 * III": ten düde 203 "Pirates" (AI 3, gövt 169, the Free Traders) in
 * Altair, ShipGoal 0 (destroy), ShipBehav 0 ("Special ships will always
 * attack the player", Bible). His record with the Free Traders is good, so
 * their government gives them no reason to attack him: only the ShipBehav
 * does.
 *
 * The spawn put the owner in each ship's NpcComponent.aggressor, and that
 * was all of "always". The field is "who hit me last": in Altair the Fed
 * warships fight the pirates, a Fed hit on one pirate made the Fed ship
 * the aggressor of all ten at once (allied_defenders.ts: a govt's warships
 * defend its own ships), and once that warship was gone the field was
 * cleared and nothing pointed them back at the player. They patrolled
 * beside him with neutral brackets. Reproduced headless from his pilot:
 * the ten went from "attack the player" to a Fed warship's aggressor
 * within 3 s, then to patrol.
 *
 * The same scenario on the checked-in synthetic data: a Concord of Meridian
 * patrol cruiser (düde "Meridian Patrol", AI 3) as a ShipBehav 0 destroy
 * target for a player with a CLEAN Meridian record, and an inert hull
 * standing in for the ship that pulled it into another fight.
 */

const PLAYER = 'player-uuid';
const RIVAL = 'rival-uuid';
const SPECIAL = 'special-uuid';
/** Several think intervals (NPC_DECISION_INTERVAL_MS 1 s). */
const STEPS = 300;

function objective(behavior: number): ShipObjective {
    return {
        goal: GOAL_DESTROY,
        systemId: null,
        shipStart: 0,
        behavior,
        dudeId: SYNTHETIC.dudes.patrol,
        total: 1,
        satisfied: 0,
        complete: false,
        failed: false,
        shipDonePending: false,
        live: new Map(),
    };
}

function activeMission(shipObjective: ShipObjective): ActiveMission {
    return {
        id: 'test:raid',
        acceptedDay: 0,
        acceptedAt: SYNTHETIC.planets.port,
        travelPlanet: null,
        returnPlanet: null,
        cargoType: -1,
        cargoQty: 0,
        cargoLoaded: false,
        travelDone: false,
        deadlineDay: null,
        shipObjective,
    };
}

function at(x: number, y: number) {
    return {
        accelerating: 0,
        position: new Position(x, y),
        rotation: new Angle(0),
        turnBack: false,
        turning: 0,
        velocity: new Vector(0, 0),
    };
}

/**
 * Thessaly Reach with no ambient traffic: the player (a clean record with
 * Meridian: no enemy of its warships), the mission's special ship built by
 * the real spawn path at `specialAt`, and — when `rivalAt` is given — an
 * inert, govt-less hull, the ship the special ship is made to fight.
 */
async function scenario(options: {
    behavior: number,
    specialAt: [number, number] | 'jump',
    rivalAt?: [number, number],
}): Promise<World> {
    const gameData = await getSyntheticGameData();
    const universe = MissionUniverse.shared(gameData);
    await universe.load();
    const world = await makeSystem(SYNTHETIC.systems.thessaly, gameData,
        undefined, { npcs: false });

    const player = makeShip(await gameData.data.Ship.get(
        SYNTHETIC.ships.skiff));
    player.components.set(ControlledByComponent, { peerId: 'peer' });
    player.components.set(ControlBitsComponent, new Set());
    player.components.set(LegalRecordsComponent,
        new Map([[SYNTHETIC.govts.meridian, 0]]));
    const raid = objective(options.behavior);
    if (options.specialAt === 'jump') {
        raid.shipStart = 1;
    }
    player.components.set(MissionsComponent, new Map([
        ['test:raid', activeMission(raid)]]));
    player.components.set(MovementStateComponent, at(0, 0));

    const ships = await buildMissionShipSpawns(player, PLAYER,
        SYNTHETIC.systems.thessaly, gameData, universe, 0, () => 0.5);
    expect(ships.length).toBe(1);
    await completeEntity(world, player);
    world.entities.set(PLAYER, player);
    const ship = ships[0];
    if (options.specialAt !== 'jump') {
        ship.components.set(MovementStateComponent, at(...options.specialAt));
    }
    await completeEntity(world, ship);
    world.entities.set(SPECIAL, ship);

    if (options.rivalAt) {
        const rival = makeShip(await gameData.data.Ship.get(
            SYNTHETIC.ships.corsair));
        rival.components.set(MovementStateComponent, at(...options.rivalAt));
        await completeEntity(world, rival);
        world.entities.set(RIVAL, rival);
    }
    return world;
}

/** What another ship's attack (or allied_defenders.ts) does to it: the
 * rival becomes its aggressor. */
function pullOntoRival(world: World) {
    const npc = world.entities.get(SPECIAL)!.components.get(NpcComponent)!;
    npc.aggressor = RIVAL;
    npc.aggressorSince = 0;
}

function run(world: World, steps = STEPS) {
    for (let i = 0; i < steps; i++) {
        world.step();
    }
}

function attacking(world: World): string | undefined {
    const ship = world.entities.get(SPECIAL)!;
    return ship.components.get(NpcComponent)!.mode === 'attack'
        ? ship.components.get(TargetComponent)?.target : undefined;
}

/**
 * Runs `steps` and reports whether the special ship attacked `whom` at any
 * point. (Not just at the end: the synthetic player's skiff does not last
 * long under a patrol cruiser's guns, and a disabled ship is dropped as a
 * target.)
 */
function attacksDuring(world: World, whom: string, steps = STEPS): boolean {
    let attacked = false;
    for (let i = 0; i < steps; i++) {
        world.step();
        attacked ||= attacking(world) === whom;
    }
    return attacked;
}

/** The tick the special ship, still in hyperspace, arrives on, counted
 * from now: MissionShipTrackSystem's own countdown of its drawn delay. */
function jumpInTicks(world: World): number {
    let left = world.entities.get(SPECIAL)!.components
        .get(PendingMissionJumpComponent)!.remainingMs;
    let ticks = 0;
    while (left > 0) {
        left -= SIMULATION_STEP_MS;
        ticks++;
    }
    return ticks;
}

async function brackets(world: World) {
    const gameData = await getSyntheticGameData();
    return styleForTarget(SPECIAL, world.entities.get(SPECIAL)!, PLAYER,
        world.entities.get(PLAYER)!, gameData,
        uuid => world.entities.get(uuid), 0,
        world.resources.get(SystemIdResource));
}

describe('a ShipBehav 0 ("always attack the player") special ship', () => {
    it('can only be targeted after jumping in, including on replay', async () => {
        const world = await scenario({ behavior: 0, specialAt: 'jump' });
        const ticks = jumpInTicks(world);
        const half = Math.floor(ticks / 2);
        run(world, half);
        const halfway = snapshotWorld(world);
        const arrive = () => {
            const target = () => world.entities.get(PLAYER)!.components
                .get(TargetComponent)?.target;
            run(world, ticks - half - 1);
            applySetTarget(world, 'peer', SPECIAL);
            expect(target()).not.toBe(SPECIAL);
            expect(attacking(world)).toBeUndefined();
            run(world, 1);
            applySetTarget(world, 'peer', SPECIAL);
            expect(target()).toBe(SPECIAL);
            run(world, 10);
            expect(attacking(world)).toBe(PLAYER);
            return hashWorld(world).hash;
        };
        const first = arrive();
        restoreWorld(world, halfway, deriveEntityComponents);
        expect(arrive()).toBe(first);
    });

    it('is sworn to its owner and attacks a player its government has no '
        + 'quarrel with', async () => {
            const world = await scenario(
                { behavior: 0, specialAt: [0, 400] });
            const tag = world.entities.get(SPECIAL)!.components
                .get(MissionShipComponent);
            expect(tag?.attacksOwner).toBeTrue();
            expect(swornFoeOf(tag)).toBe(PLAYER);
            expect(attacksDuring(world, PLAYER)).toBeTrue();
        });

    it('goes back to the player once the ship that pulled it into another '
        + 'fight is gone (Pirate Raid III)', async () => {
            // The rival is nearer than the player, so it is fought first.
            const world = await scenario({
                behavior: 0, specialAt: [0, 1200], rivalAt: [0, 1500],
            });
            pullOntoRival(world);
            run(world, 90);
            expect(attacking(world)).withContext('fights the rival first')
                .toBe(RIVAL);
            world.entities.delete(RIVAL);
            // Before the fix: the aggressor forgotten, it patrolled.
            expect(attacksDuring(world, PLAYER)).toBeTrue();
            expect(world.entities.get(SPECIAL)!.components
                .get(NpcComponent)!.aggressor).toBeUndefined();
        });

    it('takes on the player when the player is nearer than the ship it '
        + 'was pulled onto', async () => {
            const world = await scenario({
                behavior: 0, specialAt: [0, 400], rivalAt: [0, 4000],
            });
            pullOntoRival(world);
            expect(attacksDuring(world, PLAYER)).toBeTrue();
            expect(attacking(world)).not.toBe(RIVAL);
        });

    it('reads hostile to its owner while it fights another ship',
        async () => {
            const world = await scenario({
                behavior: 0, specialAt: [0, 1200], rivalAt: [0, 1500],
            });
            pullOntoRival(world);
            run(world, 90);
            expect(attacking(world)).toBe(RIVAL);
            expect(await brackets(world)).toBe('hostile');
        });

    it('control: the same ship with ShipBehav -1 leaves the clean player '
        + 'alone and reads neutral', async () => {
            const world = await scenario(
                { behavior: -1, specialAt: [0, 400] });
            expect(swornFoeOf(world.entities.get(SPECIAL)!.components
                .get(MissionShipComponent))).toBeUndefined();
            expect(attacksDuring(world, PLAYER)).toBeFalse();
            expect(await brackets(world)).toBe('neutral');
        });
});

describe('a ShipStart 1 special ship in hyperspace', () => {
    it('reaches the display only on its arrival tick, and then in full',
        async () => {
            // The display draws a graphic at the origin until a position
            // moves it, so a pending ship it held stood at (0, 0) — on
            // the player at a session start — for the whole delay.
            const world = await scenario({ behavior: 0, specialAt: 'jump' });
            const serializer = world.resources.get(SerializerResource)!;
            const encoder = new DeltaFrameEncoder();
            const sent = (frame: EntityFrame) => [
                ...frame.added.map(([uuid]) => uuid),
                ...frame.changed.map(([uuid]) => uuid)];
            const first = encoder.encode(world, serializer);
            expect(sent(first)).toContain(PLAYER);
            expect(sent(first)).not.toContain(SPECIAL);
            const ticks = jumpInTicks(world);
            for (let i = 0; i < ticks - 1; i++) {
                world.step();
                expect(sent(encoder.encode(world, serializer)))
                    .withContext(`tick ${i + 1}`).not.toContain(SPECIAL);
            }
            world.step();
            const arrival = encoder.encode(world, serializer);
            const added = new Map(arrival.added);
            const names = added.get(SPECIAL)?.components
                .map(([name]) => name);
            expect(names).toContain(MovementStateComponent.name);
            expect(names).toContain(MissionShipComponent.name);
            expect(names).not.toContain(PendingMissionJumpComponent.name);
        });

    it('arrives on the same tick for a late joiner restored mid-delay',
        async () => {
            const world = await scenario({ behavior: 0, specialAt: 'jump' });
            const half = Math.floor(jumpInTicks(world) / 2);
            run(world, half);
            const onTheWire = JSON.parse(JSON.stringify(
                wireSnapshotWorld(world))) as WireWorldSnapshot;
            const joiner = await scenario({ behavior: 0, specialAt: 'jump' });
            restoreWireWorldSnapshot(joiner, onTheWire, deriveEntityComponents);
            expect(joiner.entities.get(SPECIAL)!.components
                .get(PendingMissionJumpComponent)?.remainingMs)
                .toBe(world.entities.get(SPECIAL)!.components
                    .get(PendingMissionJumpComponent)?.remainingMs);
            const rest = jumpInTicks(world);
            run(world, rest - 1);
            run(joiner, rest - 1);
            expect(joiner.entities.get(SPECIAL)!.components
                .has(MovementStateComponent)).toBeFalse();
            run(world, 1);
            run(joiner, 1);
            expect(joiner.entities.get(SPECIAL)!.components
                .has(MovementStateComponent)).toBeTrue();
            run(world, 10);
            run(joiner, 10);
            expect(hashWorld(joiner).hash).toBe(hashWorld(world).hash);
        });
});
