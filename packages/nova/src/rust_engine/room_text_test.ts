import 'jasmine';
import { restoreWireWorldSnapshot, wireSnapshotWorld } from 'nova_ecs/plugins/snapshot_plugin';
import type { SimulationGameDataInterface } from '../client/gamedata/simulation_game_data.js';
import { getSyntheticGameData } from '../communication/simulation_test_fixture.js';
import { deriveEntityComponents } from '../nova_plugin/core/index.js';
import { makeSystem } from '../nova_plugin/make_system.js';
import { loadWireSnapshotGameData, reinforcementDelayMs } from '../nova_plugin/spawn/index.js';
import { alteredGameData } from '../test_support/altered_game_data.js';
import { misread } from '../test_support/engine_text.js';
import { baselineRooms, makeRoom, roomText } from './room_text.js';

interface Row { uuid: string; kind?: string; name?: string; components: Record<string, unknown> }

describe('a room for the Rust engine', () => {
    let gameData: SimulationGameDataInterface;
    beforeAll(async () => { gameData = await getSyntheticGameData(); });

    it('is everything in a world, each entity once and in its order', async () => {
        for (const system of (await gameData.ids).System) {
            const world = await makeSystem(system, gameData, 'node');
            for (let i = 0; i < 20; i++) {
                world.step();
            }
            const room = JSON.parse(roomText('the tables', await makeRoom(world)));
            expect(room.dataId).toBe('the tables');
            expect(room.system).toBe(system);
            expect(room.order).toEqual([...world.entities.keys()]);
            const rows = [...room.genesis.entities, ...room.statics] as Row[];
            expect(rows.map(row => row.uuid).sort()).toEqual([...room.order].sort());
            for (const { uuid, kind, components } of rows) {
                const entity = world.entities.get(uuid)!;
                // (A marker's value is undefined, which JSON would drop.)
                expect(Object.keys(components).sort())
                    .toEqual([...entity.components.keys()].map(component => component.name).sort());
                expect(kind === 'ship').withContext(uuid).toBe('Ship' in components);
                for (const [component, value] of entity.components) {
                    // (A box adrift has its picture as the wire does.)
                    if (component.name !== 'AnimationComponent' || !('Debris' in components)) {
                        expect(misread(components[component.name], value === undefined ? true : value))
                            .withContext(`${uuid} ${component.name}`).toBeUndefined();
                    }
                }
            }
            // The tables' part is not in it: the engine refuses it there.
            expect(room.gameData ?? room.systems ?? room.law).toBeUndefined();
        }
    });

    it("has the system's own: its interference, govt, defence fleets, reinforcements and rocks", async () => {
        // Of data with all of them in one system.
        const altered = alteredGameData(gameData, {
            Planet: { 'nova:128': planet => ({ ...planet, defense: { dude: 'nova:128', count: 7 } }) },
            System: { 'nova:128': system => ({ ...system, interference: 35, asteroids: 3, asteroidTypes: ['nova:128'],
                reinforcements: { fleet: 'nova:128', delayFrames: 90, regenerationDays: 4 } }) },
            Fleet: { 'nova:128': fleet => ({ ...fleet, govt: 'nova:129' }) },
        });
        const system = await altered.data.System.get('nova:128');
        const room = JSON.parse(roomText('x', await makeRoom(await makeSystem('nova:128', altered, 'node'))));
        expect(room.systemInterference).toBe(35);
        expect(room.systemGovt).toBe(system.govt);
        const dude = await altered.data.Dude.get('nova:128');
        expect(Object.keys(room.defenseFleets)).toEqual(['planet nova:128']);
        const defense = room.defenseFleets['planet nova:128'];
        expect(defense.count).toBe(7);
        expect(defense.dude.govt).toBe(dude.govt);
        expect(defense.dude.ships.map((ship: { id: string }) => ship.id)).toEqual(
            dude.ships.filter(ship => ship.weight > 0).map(ship => ship.id));
        const { fleet, ...call } = room.encounters.reinforcements;
        expect(call).toEqual({ govt: 'nova:129', delayMs: reinforcementDelayMs(90), intervalDays: 4 });
        expect(fleet.leadShip).toBe((await altered.data.Fleet.get('nova:128')).leadShip);
        const rock = await altered.data.Asteroid.get('nova:128');
        expect(room.encounters.asteroids['nova:128']).toEqual(
            jasmine.objectContaining({ name: rock.name, strength: rock.strength, mass: rock.mass, yieldQuantity: rock.yieldQuantity }));

        const plain = await makeRoom(await makeSystem('nova:131', gameData, 'node'));
        expect(plain['systemInterference']).toBe(0);
        expect(plain['defenseFleets']).toEqual({});
        expect((plain['encounters'] as object)).not.toEqual(jasmine.objectContaining({ reinforcements: jasmine.anything() }));
    });

    it('reads a world and changes nothing of it', async () => {
        const [system] = (await gameData.ids).System;
        const world = await makeSystem(system!, gameData, 'node');
        const other = await makeSystem(system!, gameData, 'node');
        await makeRoom(world);
        for (let i = 0; i < 60; i++) {
            world.step();
            other.step();
        }
        expect(wireSnapshotWorld(world)).toEqual(wireSnapshotWorld(other));
    });

    it("is a server's snapshot for one who joins, with the rows of its spöbs", async () => {
        const [system] = (await gameData.ids).System;
        const server = await makeSystem(system!, gameData, 'node');
        for (let i = 0; i < 20; i++) {
            server.step();
        }
        const snapshot = wireSnapshotWorld(server);
        const world = await makeSystem(system!, gameData, 'node');
        await loadWireSnapshotGameData(world, snapshot);
        restoreWireWorldSnapshot(world, snapshot, deriveEntityComponents);

        const room = await makeRoom(world, { name: 'mine', baseline: { tick: 20, ...snapshot } });
        expect(room['scene']).toBe('mine');
        expect(room['baseline']).toEqual({ tick: 20, ...snapshot });
        expect(room['genesis'] ?? room['statics'] ?? room['order']).toBeUndefined();
        const { planets } = await gameData.data.System.get(system!);
        expect(Object.keys(room['planets'] as object).sort()).toEqual([...planets].sort());
    });

    it('is the same for a snapshot that no world restored', async () => {
        for (const system of (await gameData.ids).System) {
            const rooms = await baselineRooms(await makeSystem(system, gameData, 'node'));
            const server = await makeSystem(system, gameData, 'node');
            for (const steps of [0, 40, 600]) {
                for (let i = 0; i < steps; i++) {
                    server.step();
                }
                const snapshot = wireSnapshotWorld(server);
                const world = await makeSystem(system, gameData, 'node');
                await loadWireSnapshotGameData(world, snapshot);
                restoreWireWorldSnapshot(world, snapshot, deriveEntityComponents);
                const baseline = { tick: steps, ...snapshot };
                const restored = roomText('x', await makeRoom(world, { baseline }));
                expect(JSON.parse(roomText('x', rooms(baseline)))).withContext(system).toEqual(JSON.parse(restored));
            }
        }
    });
});
