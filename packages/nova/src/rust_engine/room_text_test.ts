import 'jasmine';
import { restoreWireWorldSnapshot, wireSnapshotWorld } from 'nova_ecs/plugins/snapshot_plugin';
import type { SimulationGameDataInterface } from '../client/gamedata/simulation_game_data.js';
import { getSyntheticGameData } from '../communication/simulation_test_fixture.js';
import { deriveEntityComponents } from '../nova_plugin/core/index.js';
import { makeSystem } from '../nova_plugin/make_system.js';
import { loadWireSnapshotGameData } from '../nova_plugin/spawn/index.js';
import { makeRoom, roomText } from './room_text.js';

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
            }
            // The tables' part is not in it: the engine refuses it there.
            expect(room.gameData ?? room.systems ?? room.law).toBeUndefined();
        }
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
});
