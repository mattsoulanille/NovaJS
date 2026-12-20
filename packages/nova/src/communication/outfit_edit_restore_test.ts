import 'jasmine';
import { Angle } from 'nova_ecs/datatypes/angle';
import { Position } from 'nova_ecs/datatypes/position';
import { Vector } from 'nova_ecs/datatypes/vector';
import { MovementStateComponent } from 'nova_ecs/plugins/movement_plugin';
import { RollbackSimulation } from 'nova_ecs/plugins/rollback_plugin';
import {
    restoreWireWorldSnapshot, wireSnapshotWorld,
} from 'nova_ecs/plugins/snapshot_plugin';
import { TimeResource } from 'nova_ecs/plugins/time_plugin';
import { World } from 'nova_ecs/world';
import { deriveEntityComponents, staleDerivedComponents } from '../nova_plugin/core/index.js';
import { makeSystem } from '../nova_plugin/make_system.js';
import {
    ActiveMissionType, ControlledByComponent, CreditsComponent,
    MissionsComponent,
} from '../nova_plugin/player/index.js';
import {
    CloakActiveComponent, CloakComponent, deriveCloak, makeShip,
    outfitsEdited, OutfitsState, OutfitsStateComponent, WeaponsStateComponent,
} from '../nova_plugin/ship/index.js';
import { hashSimulationState } from '../nova_plugin/simulation_digest.js';
import { completeEntity, loadWireSnapshotGameData } from '../nova_plugin/spawn/index.js';
import { GameDataAggregator } from '../server/parsing/game_data_aggregator.js';
import {
    applyInputRecords, InputRecord, loadInputRecordsGameData,
} from './simulation_input.js';
import { getSyntheticGameData } from './simulation_test_fixture.js';

/**
 * A ship's cloak, cloak scanner, IFF, repair system and physics are derived
 * from its outfits, and snapshots leave them out (snapshot_policies.ts,
 * 'skip'): a restore derives them from what the ship holds then. A world that
 * never restores (the server's archive) derives them when the outfits are
 * reassigned, so an edit in place that nobody followed up (ship/
 * outfit_edits.ts) left it with the old capability, unseen by the digest until
 * the player cloaked.
 */
describe('a capability derived from outfits, across a restore', () => {
    const PEER = 'a';
    let gameData: GameDataAggregator;
    let systemId: string;
    let shipId: string;
    let cloakOutfit: string;

    beforeAll(async () => {
        gameData = await getSyntheticGameData();
        const ids = await gameData.ids;
        systemId = [...ids.System].sort()[0]!;
        // An outfit that cloaks, and a hull that cannot cloak without it.
        for (const id of [...ids.Outfit].sort()) {
            await gameData.data.Outfit.get(id);
            const one: OutfitsState = new Map([[id, { count: 1 }]]);
            if (deriveCloak(one, gameData)?.canCloak) {
                cloakOutfit = id;
                break;
            }
        }
        for (const id of [...ids.Ship].sort()) {
            const ship = await gameData.data.Ship.get(id);
            const stock: OutfitsState = new Map(Object.entries(ship.outfits)
                .map(([outfit, count]) => [outfit, { count: Number(count) }]));
            if (deriveCloak(stock, gameData)?.canCloak === false) {
                shipId = id;
                break;
            }
        }
        expect(cloakOutfit).withContext('a cloaking outfit').toBeDefined();
        expect(shipId).withContext('a hull with no cloak').toBeDefined();
    });

    async function makePlayerWorld() {
        const world = await makeSystem(systemId, gameData, 'node', { npcs: false });
        const ship = makeShip(await gameData.data.Ship.get(shipId));
        ship.components.set(MovementStateComponent, {
            accelerating: 0, position: new Position(0, 0),
            rotation: new Angle(0), turnBack: false, turning: 0,
            velocity: new Vector(0, 0),
        });
        ship.components.set(ControlledByComponent, { peerId: PEER });
        ship.components.set(MissionsComponent, new Map());
        ship.components.set(CreditsComponent, { credits: 0 });
        await completeEntity(world, ship);
        world.entities.set('player', ship);
        return world;
    }

    /** An in-flight acceptance whose OnAccept grants the cloak (Gxxx),
     * then the cloak key. */
    function records(): InputRecord[] {
        return [{
            peerId: PEER, tick: 6, seq: 1,
            inputs: [{
                kind: 'acceptMission',
                accepted: {
                    missionId: 'nova:134',
                    mission: ActiveMissionType.encode({
                        id: 'nova:134', acceptedDay: 0, acceptedAt: 'nova:128',
                        travelPlanet: null, returnPlanet: null,
                        cargoType: -1, cargoQty: 0, cargoLoaded: false,
                        travelDone: false, deadlineDay: null,
                    }),
                    outfitsDelta: [[cloakOutfit, 1]],
                },
            }],
        }, {
            peerId: PEER, tick: 20, seq: 2,
            inputs: [{
                kind: 'control', events: [
                    { action: 'cloak', state: 'start' },
                    { action: 'cloak', state: false },
                ],
            }],
        }];
    }

    const tickOf = (world: World) => world.resources.get(TimeResource)!.frame;
    const cloakOf = (world: World) => ({
        canCloak: world.entities.get('player')!.components
            .get(CloakComponent)?.canCloak,
        active: world.entities.get('player')!.components
            .get(CloakActiveComponent)?.active ?? false,
    });

    /** The archive: applies the log in order and never restores. */
    async function straight(until: number) {
        const world = await makePlayerWorld();
        const log = records();
        await loadInputRecordsGameData(world, log);
        while (tickOf(world) < until) {
            const now = log.filter(record => record.tick === tickOf(world) + 1);
            if (now.length) {
                applyInputRecords(world, now);
            }
            world.step();
        }
        return world;
    }

    it('a peer that rolled back once after the grant agrees with the archive',
        async () => {
            const archive = await straight(30);

            const world = await makePlayerWorld();
            const log = records();
            await loadInputRecordsGameData(world, log);
            const rollback = new RollbackSimulation<InputRecord[]>(world, {
                applyInputs: applyInputRecords,
                complete: deriveEntityComponents,
            });
            for (const record of log) {
                rollback.setInputs(record.tick, [record]);
            }
            while (rollback.tick < 12) {
                rollback.step();
            }
            // Any rollback onto a tick after the grant: another player's
            // late input, with nothing of this ship's in it.
            expect(rollback.rollbackTo(10)).toBeTrue();
            while (rollback.tick < 30) {
                rollback.step();
            }

            expect(cloakOf(world)).withContext('peer (rolled back) against '
                + 'archive (never restored)').toEqual(cloakOf(archive));
            expect(hashSimulationState(world).hash)
                .withContext('digest at tick 30')
                .toEqual(hashSimulationState(archive).hash);
        });

    it('a joiner restored from the archive\'s baseline agrees with the archive',
        async () => {
            const archive = await straight(12);
            const baseline = JSON.parse(JSON.stringify(
                wireSnapshotWorld(archive))) as ReturnType<typeof wireSnapshotWorld>;

            const joiner = await makeSystem(systemId, gameData, 'node',
                { npcs: false });
            const log = records();
            await loadWireSnapshotGameData(joiner, baseline);
            await loadInputRecordsGameData(joiner, log);
            restoreWireWorldSnapshot(joiner, baseline, deriveEntityComponents);
            for (const world of [archive, joiner]) {
                while (tickOf(world) < 30) {
                    const now = log.filter(
                        record => record.tick === tickOf(world) + 1);
                    if (now.length) {
                        applyInputRecords(world, now);
                    }
                    world.step();
                }
            }
            expect(cloakOf(joiner)).withContext('joiner against archive')
                .toEqual(cloakOf(archive));
            expect(hashSimulationState(joiner).hash)
                .withContext('digest at tick 30')
                .toEqual(hashSimulationState(archive).hash);
        });

    it('is derived anew from an edit in place, whichever outfit it was', async () => {
        const world = await makePlayerWorld();
        world.step();
        const ship = world.entities.get('player')!;
        const ids = await gameData.ids;
        const { getCached } = gameData.data.Outfit;
        for (const id of [...ids.Outfit].sort()) {
            await gameData.data.Outfit.get(id);
            const { weapons } = getCached.call(gameData.data.Outfit, id)!;
            await Promise.all(Object.keys(weapons).map(
                weapon => gameData.data.Weapon.get(weapon)));
            for (const [delta, rounds] of [[2, false], [-1, true], [-1, true],
                [1, true], [-1, false]] as const) {
                const outfits = ship.components.get(OutfitsStateComponent)!;
                const left = (outfits.get(id)?.count ?? 0) + delta;
                outfits.set(id, { count: left });
                outfitsEdited(ship, gameData, [[id, delta]], { rounds });
                world.step();
                expect(staleDerivedComponents(world))
                    .withContext(`${delta} of ${id}`).toEqual([]);
            }
        }
    });

    it('leaves the weapons\' reloads alone when a round is spent', async () => {
        const world = await makePlayerWorld();
        world.step();
        const ship = world.entities.get('player')!;
        const outfits = ship.components.get(OutfitsStateComponent)!;
        const weapons = ship.components.get(WeaponsStateComponent);
        const [id, state] = [...outfits][0]!;
        state.count--;
        outfitsEdited(ship, gameData, [[id, -1]], { rounds: true });
        world.step();
        expect(ship.components.get(WeaponsStateComponent)).toBe(weapons);
    });

    it('and the check finds an edit that nobody followed up', async () => {
        const world = await makePlayerWorld();
        world.step();
        expect(staleDerivedComponents(world)).toEqual([]);
        world.entities.get('player')!.components.get(OutfitsStateComponent)!
            .set(cloakOutfit, { count: 1 });
        world.step();
        expect(staleDerivedComponents(world).join())
            .toContain('player CloakComponent');
    });
});
