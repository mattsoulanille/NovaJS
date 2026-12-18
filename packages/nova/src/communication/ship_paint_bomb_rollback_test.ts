import 'jasmine';
import { MockGameData } from 'novadatainterface/mock_game_data';
import { getDefaultOutfitData } from 'novadatainterface/outfit_data';
import { getDefaultShipData } from 'novadatainterface/ship_data';
import { MockCommunicator } from 'nova_ecs/plugins/mock_communicator';
import { CommunicatorResource } from 'nova_ecs/plugins/multiplayer_plugin';
import { SerializerResource } from 'nova_ecs/plugins/serializer_plugin';
import { TimeResource } from 'nova_ecs/plugins/time_plugin';
import { diffWorldHashes, hashWorld } from 'nova_ecs/plugins/world_hash';
import { World } from 'nova_ecs/world';
import { makeSystem } from '../nova_plugin/make_system.js';
import {
    ControlledByComponent, PEER_LOCAL_COMPONENTS, ShipPaintComponent,
} from '../nova_plugin/player/index.js';
import {
    ArmorComponent, BombExplodedEvent, BombFusesComponent, makeShip,
    OutfitsStateComponent,
} from '../nova_plugin/ship/index.js';
import { completeEntity } from '../nova_plugin/spawn/index.js';
import { RollbackRelay } from './rollback_relay.js';
import { SimulationBridgeClient } from './simulation_bridge_client.js';
import { SimulationBridgeHost } from './simulation_bridge_host.js';

/**
 * Two pilots in one room, one painted and carrying a nonlethal bomb, the
 * other a bomb: the paint reaches every peer with the insertion record, and
 * the bombs go off on the same tick everywhere, through a rollback across
 * the explosion and for a late joiner whose baseline holds a lit fuse (and
 * the room's RNG, which the fuses were drawn from).
 */
describe('paint and bombs in a room', () => {
    const HULL = 'test:hull';
    const [BOMB, FIZZ] = ['test:bomb', 'test:fizz'];
    let comms: Map<string, MockCommunicator>;
    let relay: RollbackRelay;

    beforeEach(() => {
        comms = new Map(['server', 'a', 'b', 'c']
            .map(id => [id, new MockCommunicator(id)]));
        for (const comm of comms.values()) {
            comm.mockPeers = comms;
            comm.peers.current.next(new Set(comms.keys()));
        }
        relay = new RollbackRelay(comms.get('server')!, { autoClock: false });
    });
    afterEach(() => relay.close());

    function makeGameData() {
        const gameData = new MockGameData();
        gameData.data.Ship.map.set(HULL, {
            ...getDefaultShipData(), id: HULL, deathDelay: 0.5,
            physics: {
                ...getDefaultShipData().physics, shield: 100, armor: 300,
            },
        });
        gameData.data.Outfit.map.set(BOMB, {
            ...getDefaultOutfitData(), id: BOMB, bomb: { desc: null },
        });
        gameData.data.Outfit.map.set(FIZZ, {
            ...getDefaultOutfitData(), id: FIZZ,
            nonlethalBomb: { explosion: null },
        });
        return gameData;
    }

    async function makePeer(peerId: string) {
        const gameData = makeGameData();
        const world = await makeSystem('test:system', gameData, 'node',
            { npcs: false });
        world.resources.set(CommunicatorResource, comms.get(peerId)!);
        const host = new SimulationBridgeHost(world, gameData);
        const client = new SimulationBridgeClient(host,
            world.resources.get(SerializerResource)!);
        const exploded: string[] = [];
        world.events.get(BombExplodedEvent)
            .subscribe(({ data }) => { exploded.push(data.outfit); });
        return { world, host, client, exploded, gameData };
    }
    type Peer = Awaited<ReturnType<typeof makePeer>>;

    const frame = (world: World) => world.resources.get(TimeResource)!.frame;
    async function settle() {
        for (let i = 0; i < 5; i++) {
            await new Promise(resolve => setImmediate(resolve));
        }
    }
    function expectSameWorld(a: World, b: World, what: string) {
        const hashA = hashWorld(a, PEER_LOCAL_COMPONENTS);
        const hashB = hashWorld(b, PEER_LOCAL_COMPONENTS);
        if (hashA.hash !== hashB.hash) {
            fail(`${what}: `
                + diffWorldHashes(hashA, hashB).slice(0, 10).join('; '));
        }
    }
    function align(a: Peer, b: Peer) {
        while (frame(a.world) !== frame(b.world)) {
            (frame(a.world) < frame(b.world) ? a : b).host.step();
        }
    }

    it('agree on every peer, through a rollback and a late join', async () => {
        const peerA = await makePeer('a');
        const peerB = await makePeer('b');
        const pilot = async (peerId: string, outfit: string) => {
            const ship = makeShip(await peerA.gameData.data.Ship.get(HULL));
            ship.components.set(ControlledByComponent, { peerId });
            ship.components.set(OutfitsStateComponent,
                new Map([[outfit, { count: 2 }]]));
            await completeEntity(peerA.world, ship);
            return ship;
        };
        const shipA = await pilot('a', FIZZ);
        shipA.components.set(ShipPaintComponent,
            { red: 4, green: 28, blue: 31 });
        await peerA.client.addEntity('ship a', shipA);
        await peerB.client.addEntity('ship b', await pilot('b', BOMB));

        const step = async (ticks: number, peers: Peer[] = [peerA, peerB]) => {
            for (let i = 0; i < ticks; i++) {
                for (const peer of peers) {
                    peer.host.step();
                }
                relay.advanceTicks(1);
                await settle();
            }
        };
        await step(30);
        expect(peerB.world.entities.get('ship a')!.components
            .get(ShipPaintComponent)).toEqual({ red: 4, green: 28, blue: 31 });
        const fusesOf = (peer: Peer) => ['ship a', 'ship b'].map(id => [
            ...peer.world.entities.get(id)!.components
                .get(BombFusesComponent)!]);
        align(peerA, peerB);
        expect(fusesOf(peerB)).toEqual(fusesOf(peerA));

        // A late joiner, the fuses lit.
        const peerC = await makePeer('c');
        expect(await peerC.host.joinRoom()).toBeTrue();
        align(peerA, peerC);
        expect(fusesOf(peerC)).toEqual(fusesOf(peerA));
        expectSameWorld(peerA.world, peerC.world, 'the late joiner');

        // Up to just before the first of them goes off, then B runs ahead
        // over the explosion while A's input lands in its past.
        const all = [peerA, peerB, peerC];
        while (Math.min(...fusesOf(peerA).map(([[, left]]) => left)) > 100) {
            await step(1, all);
        }
        for (let i = 0; i < 12; i++) {
            peerB.host.step();
        }
        // (How many bombs go off in B's lead is the room seed's business.)
        expect(peerB.exploded.length).withContext('B saw it')
            .toBeGreaterThan(0);
        expect(peerA.exploded).withContext('A not yet').toEqual([]);
        const log = (peerB.host as unknown as {
            rollbackLog: { event: string }[],
        }).rollbackLog;
        const rollbacks = () =>
            log.filter(e => e.event === 'rollback').length;
        const before = rollbacks();
        peerA.client.controlEvents([{ action: 'accelerate', state: 'start' }]);
        await step(6, [peerA, peerC]);
        await step(160, all);
        expect(rollbacks()).withContext('B rolled back over it')
            .toBeGreaterThan(before);

        align(peerA, peerB);
        align(peerA, peerC);
        for (const peer of all) {
            expect(new Set(peer.exploded)).toEqual(new Set([FIZZ, BOMB]));
            const a = peer.world.entities.get('ship a')!.components;
            expect(a.get(OutfitsStateComponent)!.size).toBe(0);
            expect(a.get(ArmorComponent)!.current).toBeCloseTo(100, 6);
            expect(a.has(BombFusesComponent)).toBeFalse();
            expect(peer.world.entities.get('ship b')!.components
                .get(OutfitsStateComponent)!.size).toBe(0);
        }
        expectSameWorld(peerA.world, peerB.world, 'B after its rollback');
        expectSameWorld(peerA.world, peerC.world, 'C after the bombs');
    }, 120_000);
});
