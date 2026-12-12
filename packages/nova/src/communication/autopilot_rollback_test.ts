import 'jasmine';
import { Angle } from 'nova_ecs/datatypes/angle';
import { Position } from 'nova_ecs/datatypes/position';
import { Vector } from 'nova_ecs/datatypes/vector';
import { MockCommunicator } from 'nova_ecs/plugins/mock_communicator';
import { MovementStateComponent } from 'nova_ecs/plugins/movement_plugin';
import { CommunicatorResource } from 'nova_ecs/plugins/multiplayer_plugin';
import { SerializerResource } from 'nova_ecs/plugins/serializer_plugin';
import { TimeResource } from 'nova_ecs/plugins/time_plugin';
import { diffWorldHashes, hashWorld } from 'nova_ecs/plugins/world_hash';
import { World } from 'nova_ecs/world';
import { SYNTHETIC } from 'novaparse/synthetic/universe';
import { makeSystem } from '../nova_plugin/make_system.js';
import {
    AutopilotComponent, ControlledByComponent, PEER_LOCAL_COMPONENTS,
} from '../nova_plugin/player/index.js';
import { makeShip } from '../nova_plugin/ship/index.js';
import { completeEntity } from '../nova_plugin/spawn/index.js';
import { LandEvent } from '../nova_plugin/travel/index.js';
import { RollbackRelay } from './rollback_relay.js';
import { SimulationBridgeClient } from './simulation_bridge_client.js';
import { SimulationBridgeHost } from './simulation_bridge_host.js';
import { getSyntheticGameData } from './simulation_test_fixture.js';

/**
 * The landing autopilot is SIMULATION state (travel/autopilot_plugin.ts):
 * one `autopilot` input record starts it and every peer flies the same
 * flight from it, with no further input from the pilot. A peer that rolls
 * back across the start resimulates the same flight, a late joiner's
 * wire-restored world carries it mid-flight, and every world lands on the
 * same tick.
 */
describe('the landing autopilot in a room', () => {
    let comms: Map<string, MockCommunicator>;
    let relay: RollbackRelay;

    beforeEach(() => {
        comms = new Map([
            ['server', new MockCommunicator('server')],
            ['a', new MockCommunicator('a')],
            ['b', new MockCommunicator('b')],
            ['c', new MockCommunicator('c')],
        ]);
        for (const comm of comms.values()) {
            comm.mockPeers = comms;
            comm.peers.current.next(new Set(comms.keys()));
        }
        relay = new RollbackRelay(comms.get('server')!, { autoClock: false });
    });
    afterEach(() => relay.close());

    const PORT = `planet ${SYNTHETIC.planets.port}`;

    async function makePeer(peerId: string) {
        const gameData = await getSyntheticGameData();
        const world = await makeSystem(SYNTHETIC.systems.thessaly, gameData,
            'worker', { npcs: false });
        world.resources.set(CommunicatorResource, comms.get(peerId)!);
        const host = new SimulationBridgeHost(world, gameData);
        const client = new SimulationBridgeClient(host,
            world.resources.get(SerializerResource)!);
        const landedAt: number[] = [];
        world.events.get(LandEvent).subscribe(() =>
            landedAt.push(frame(world)));
        return { world, host, client, landedAt };
    }

    function frame(world: World) {
        return world.resources.get(TimeResource)!.frame;
    }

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

    it('flies the same flight on every peer from one input, across a '
        + 'rollback and into a late joiner, and lands everywhere on the same '
        + 'tick', async () => {
        const gameData = await getSyntheticGameData();
        const peerA = await makePeer('a');
        const peerB = await makePeer('b');
        type Peer = typeof peerA;

        const centre = peerA.world.entities.get(PORT)!.components
            .get(MovementStateComponent)!.position;
        const skiff = makeShip(
            await gameData.data.Ship.get(SYNTHETIC.ships.skiff));
        skiff.components.set(MovementStateComponent, {
            accelerating: 0,
            position: new Position(centre.x + 1600, centre.y - 700),
            rotation: new Angle(0), turnBack: false, turning: 0,
            velocity: new Vector(40, 0),
        });
        skiff.components.set(ControlledByComponent, { peerId: 'a' });
        await completeEntity(peerA.world, skiff);
        await peerA.client.addEntity('ship a', skiff);

        const step = async (ticks: number, peers: Peer[] = [peerA, peerB]) => {
            for (let i = 0; i < ticks; i++) {
                for (const peer of peers) {
                    peer.host.step();
                }
                relay.advanceTicks(1);
                await settle();
            }
        };
        await step(20);

        // Peer B runs AHEAD of A, so the start lands in its past.
        for (let i = 0; i < 4; i++) {
            peerB.host.step();
        }
        const bLog = (peerB.host as unknown as {
            rollbackLog: { event: string }[],
        }).rollbackLog;
        const rollbacksBefore = bLog.filter(e => e.event === 'rollback').length;
        peerA.client.autopilot(PORT);
        await step(4, [peerA]);
        await step(120);
        expect(bLog.filter(e => e.event === 'rollback').length)
            .withContext('peer B rolled back across the start')
            .toBeGreaterThan(rollbacksBefore);

        const aRecords = () => relay.inputLog.filter(r => r.peerId === 'a');
        const start = aRecords().find(r =>
            r.inputs.some(i => i.kind === 'autopilot'));
        expect(start).withContext('the autopilot record').toBeDefined();

        // Mid-flight: both peers agree, and both are flying it.
        while (frame(peerA.world) !== frame(peerB.world)) {
            (frame(peerA.world) < frame(peerB.world) ? peerA : peerB)
                .host.step();
        }
        for (const peer of [peerA, peerB]) {
            expect(peer.world.entities.get('ship a')!.components
                .get(AutopilotComponent)?.target).toBe(PORT);
        }
        expectSameWorld(peerA.world, peerB.world, 'mid-flight');

        // A late joiner rebuilds the room mid-flight from a wire baseline.
        const peerC = await makePeer('c');
        expect(await peerC.host.joinRoom()).toBeTrue();
        while (frame(peerA.world) !== frame(peerC.world)) {
            (frame(peerA.world) < frame(peerC.world) ? peerA : peerC)
                .host.step();
        }
        expect(peerC.world.entities.get('ship a')!.components
            .get(AutopilotComponent)?.target).toBe(PORT);
        expectSameWorld(peerA.world, peerC.world, 'the late joiner');

        const peers = [peerA, peerB, peerC];
        for (let i = 0; i < 60 * 60 && peers.some(p => p.landedAt.length === 0);
            i++) {
            await step(1, peers);
        }
        for (const peer of peers) {
            expect(peer.landedAt.length).withContext('landed').toBe(1);
        }
        expect(peerB.landedAt[0]).toBe(peerA.landedAt[0]!);
        expect(peerC.landedAt[0]).toBe(peerA.landedAt[0]!);
        // Not one record from the pilot after the start: the simulation
        // flew it.
        expect(aRecords().filter(r => r.tick > start!.tick).length)
            .withContext('records from the pilot while autopiloting')
            .toBe(0);
        while (frame(peerA.world) !== frame(peerB.world)
            || frame(peerA.world) !== frame(peerC.world)) {
            const behind = peers.reduce((min, p) =>
                frame(p.world) < frame(min.world) ? p : min);
            behind.host.step();
        }
        expectSameWorld(peerA.world, peerB.world, 'after the landing (B)');
        expectSameWorld(peerA.world, peerC.world, 'after the landing (C)');
    }, 180_000);
});
