import 'jasmine';
import { Angle } from 'nova_ecs/datatypes/angle';
import { Position } from 'nova_ecs/datatypes/position';
import { Vector } from 'nova_ecs/datatypes/vector';
import { MovementStateComponent } from 'nova_ecs/plugins/movement_plugin';
import { World } from 'nova_ecs/world';
import { SYNTHETIC } from 'novaparse/synthetic/universe';
import {
    getSyntheticGameData,
} from '../../communication/simulation_test_fixture.js';
import { buildHiredEscort } from '../../client/fleet_insertion.js';
import { MissionUniverse } from '../../spaceport/mission_universe.js';
import { makeSystem } from '../make_system.js';
import { buildMissionShipSpawns } from '../missions/index.js';
import { ControlBitsComponent } from '../ncb/index.js';
import { NpcComponent, SystemHoldComponent } from '../npc/index.js';
import {
    ActiveMission, ControlledByComponent, GOAL_DESTROY, GOAL_ESCORT,
    MissionsComponent, ShipObjective,
} from '../player/index.js';
import { makeShip } from '../ship/index.js';
import { completeEntity } from './index.js';
import { NpcSpawnerComponent, trafficCount } from './npc_spawn_plugin.js';

/**
 * ============================================================================
 * The players' companions take no traffic place (Forgejo #431)
 * ============================================================================
 *
 * Reference "Escorts, mission ships and a system's AvgShips" (wave 56): in
 * an AvgShips-5 system, 240 s per watch, the original let in 33 arrivals
 * with nothing beside the player, 38 with five hired escorts, 37 with five
 * mission ships protecting the player (ShipGoal 3, ShipBehav 1) — and 0
 * with five parked mission ships (ShipGoal 0, ShipBehav -1), 20 with three.
 * Ships that fly WITH a player don't count against AvgShips; other mission
 * ships take a place each.
 *
 * On the synthetic Thessaly Reach (AvgShips 6), with two players in the
 * room, so "a player's" means any player's, not only one.
 */

const THESSALY = SYNTHETIC.systems.thessaly;
const PLAYER_A = 'player-a';
const PLAYER_B = 'player-b';

function objective(goal: number, behavior: number, total: number)
    : ShipObjective {
    return {
        goal,
        systemId: null,
        shipStart: 0,
        behavior,
        dudeId: SYNTHETIC.dudes.patrol,
        total,
        satisfied: 0,
        complete: false,
        failed: false,
        shipDonePending: false,
        live: new Map(),
    };
}

function activeMission(id: string, shipObjective: ShipObjective)
    : ActiveMission {
    return {
        id,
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

/** The system's traffic count as NpcRespawnSystem takes it. */
function traffic(world: World): number {
    const npcs: Array<readonly [unknown, { reason: string } | undefined,
        string]> = [];
    for (const [uuid, entity] of world.entities) {
        const npc = entity.components.get(NpcComponent);
        if (npc) {
            npcs.push([npc, entity.components.get(SystemHoldComponent),
                uuid]);
        }
    }
    return trafficCount(npcs, uuid => world.entities.get(uuid));
}

/** Uuids of the NPCs the count includes: the system's own traffic. */
function trafficShips(world: World): string[] {
    const getEntity = (uuid: string) => world.entities.get(uuid);
    return [...world.entities]
        .filter(([uuid, entity]) => {
            const npc = entity.components.get(NpcComponent);
            return npc !== undefined && trafficCount([[npc,
                entity.components.get(SystemHoldComponent), uuid]],
                getEntity) === 1;
        })
        .map(([uuid]) => uuid);
}

async function addPlayer(world: World, uuid: string, x: number,
    missions: Array<[string, ShipObjective]> = []) {
    const gameData = await getSyntheticGameData();
    const player = makeShip(await gameData.data.Ship.get(
        SYNTHETIC.ships.corsair));
    player.components.set(ControlledByComponent, { peerId: uuid });
    player.components.set(ControlBitsComponent, new Set());
    player.components.set(MissionsComponent, new Map(missions.map(
        ([id, shipObjective]) => [id, activeMission(id, shipObjective)])));
    player.components.set(MovementStateComponent, at(x, 0));
    await completeEntity(world, player);
    world.entities.set(uuid, player);
    return player;
}

async function addEscorts(world: World, playerUuid: string, count: number) {
    const gameData = await getSyntheticGameData();
    const player = world.entities.get(playerUuid)!;
    const hull = await gameData.data.Ship.get(SYNTHETIC.ships.skiff);
    for (let slot = 0; slot < count; slot++) {
        const escort = buildHiredEscort(hull, playerUuid, player, slot,
            playerUuid)!;
        await completeEntity(world, escort);
        world.entities.set(`${playerUuid}-escort-${slot}`, escort);
    }
}

/** The player's mission ships, built by the real system-entry path. */
async function addMissionShips(world: World, playerUuid: string) {
    const gameData = await getSyntheticGameData();
    const universe = MissionUniverse.shared(gameData);
    await universe.load();
    const player = world.entities.get(playerUuid)!;
    const ships = await buildMissionShipSpawns(player, playerUuid, THESSALY,
        gameData, universe, 0, () => 0.5);
    let i = 0;
    for (const ship of ships) {
        ship.components.set(MovementStateComponent, at(i * 80, 300));
        await completeEntity(world, ship);
        world.entities.set(`${playerUuid}-mission-${i++}`, ship);
    }
    return ships.length;
}

async function thessaly() {
    const gameData = await getSyntheticGameData();
    const world = await makeSystem(THESSALY, gameData);
    const spawner = world.entities.get('npc spawner')!
        .components.get(NpcSpawnerComponent)!;
    expect(spawner.targetCount).toBe(6);
    return world;
}

describe('the traffic count and the players\' companions (#431)', () => {
    it('leaves out hired escorts: a full fleet still sees departed '
        + 'traffic replaced', async () => {
        const world = await thessaly();
        await addPlayer(world, PLAYER_A, 0);
        const before = traffic(world);
        expect(before).toBeGreaterThan(0);

        // As many escorts as AvgShips.
        await addEscorts(world, PLAYER_A, 6);
        world.step();
        expect(traffic(world)).toBe(before);

        // Every traffic ship leaves; the replacements come within the
        // respawn delay (at most NPC_RESPAWN_MAX_MS, 10 s), escorts or no.
        for (const uuid of trafficShips(world)) {
            world.entities.delete(uuid);
        }
        expect(traffic(world)).toBe(0);
        let arrived = 0;
        for (let i = 0; i < 15 * 60 && arrived === 0; i++) {
            world.step();
            arrived = traffic(world);
        }
        expect(arrived).toBeGreaterThan(0);
        // The escorts are all still there and none of them counted.
        expect([...world.entities.keys()]
            .filter(uuid => uuid.startsWith(`${PLAYER_A}-escort-`)).length)
            .toBe(6);
    }, 120_000);

    it('leaves out mission ships that protect the player (ShipGoal 3, '
        + 'ShipBehav 1)', async () => {
        const world = await thessaly();
        await addPlayer(world, PLAYER_A, 0, [
            ['test:guard', objective(GOAL_ESCORT, 1, 5)]]);
        const before = traffic(world);
        expect(await addMissionShips(world, PLAYER_A)).toBe(5);
        world.step();
        expect(traffic(world)).toBe(before);
    }, 120_000);

    it('counts parked mission ships (ShipGoal 0, ShipBehav -1), one place '
        + 'each', async () => {
        const world = await thessaly();
        await addPlayer(world, PLAYER_A, 0, [
            ['test:parked', objective(GOAL_DESTROY, -1, 5)]]);
        const before = traffic(world);
        expect(await addMissionShips(world, PLAYER_A)).toBe(5);
        expect(traffic(world)).toBe(before + 5);
    }, 120_000);

    it('leaves out ANOTHER player\'s escorts and protectors too',
        async () => {
            const world = await thessaly();
            await addPlayer(world, PLAYER_A, 0);
            await addPlayer(world, PLAYER_B, 2000, [
                ['test:guard', objective(GOAL_ESCORT, 1, 2)]]);
            const before = traffic(world);
            await addEscorts(world, PLAYER_A, 3);
            await addEscorts(world, PLAYER_B, 4);
            expect(await addMissionShips(world, PLAYER_B)).toBe(2);
            world.step();
            expect(traffic(world)).toBe(before);
        }, 120_000);
});
