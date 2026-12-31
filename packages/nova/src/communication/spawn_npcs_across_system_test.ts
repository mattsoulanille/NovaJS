import 'jasmine';
import { Angle } from 'nova_ecs/datatypes/angle';
import { Position } from 'nova_ecs/datatypes/position';
import { Vector } from 'nova_ecs/datatypes/vector';
import { MockCommunicator } from 'nova_ecs/plugins/mock_communicator';
import { MovementStateComponent } from 'nova_ecs/plugins/movement_plugin';
import {
    CommunicatorResource, MultiplayerData,
} from 'nova_ecs/plugins/multiplayer_plugin';
import { SerializerResource } from 'nova_ecs/plugins/serializer_plugin';
import { TimeResource } from 'nova_ecs/plugins/time_plugin';
import { diffWorldHashes, hashWorld } from 'nova_ecs/plugins/world_hash';
import { World } from 'nova_ecs/world';
import { SYNTHETIC } from 'novaparse/synthetic/universe';
import { ProjectileComponent } from '../nova_plugin/core/index.js';
import { makeSystem } from '../nova_plugin/make_system.js';
import {
    ChooseRandomTargetComponent, FollowComponent, ShootAllWeaponsComponent,
    stellarPositions, systemScatterExtent,
} from '../nova_plugin/npc/index.js';
import {
    ControlledByComponent, PEER_LOCAL_COMPONENTS,
} from '../nova_plugin/player/index.js';
import {
    makeShip, ShieldComponent, TargetComponent,
} from '../nova_plugin/ship/index.js';
import { completeEntity } from '../nova_plugin/spawn/index.js';
import { RollbackRelay } from './rollback_relay.js';
import { SimulationBridgeClient } from './simulation_bridge_client.js';
import { newHost } from './host_for_specs.js';
import { SimulationBridgeHost } from './simulation_bridge_host.js';
import { getSyntheticGameData } from './simulation_test_fixture.js';

/** mulberry32: stands in for Math.random so the spread checks never flake. */
function seeded(seed: number) {
    return () => {
        seed = (seed + 0x6D2B79F5) | 0;
        let t = seed;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

/**
 * The debug "Add 25 Enemies" button (display/status_bar.ts ->
 * SimulationBridgeHost.spawnNpcsAcrossSystem): one bridge call puts 25
 * Add Enemy ships (makeNpc: ChooseRandomTarget + Follow + ShootAllWeapons)
 * at random points over the whole system (scatter_spawn.ts), all in one
 * tick's input record, owned by the presser, identical on every peer, and
 * they go after the ships around them, the player's included.
 */
describe('Add 25 Enemies (spawnNpcsAcrossSystem)', () => {
    let comms: Map<string, MockCommunicator>;
    let relay: RollbackRelay;

    beforeEach(() => {
        comms = new Map([
            ['server', new MockCommunicator('server')],
            ['a', new MockCommunicator('a')],
            ['b', new MockCommunicator('b')],
        ]);
        for (const comm of comms.values()) {
            comm.mockPeers = comms;
            comm.peers.current.next(new Set(comms.keys()));
        }
        relay = new RollbackRelay(comms.get('server')!, { autoClock: false });
    });
    afterEach(() => relay.close());

    async function makePeer(peerId: string) {
        const gameData = await getSyntheticGameData();
        const world = await makeSystem(SYNTHETIC.systems.thessaly, gameData,
            'worker', { npcs: false });
        world.resources.set(CommunicatorResource, comms.get(peerId)!);
        const host = await newHost(world, gameData);
        const client = new SimulationBridgeClient(host,
            world.resources.get(SerializerResource)!);
        return { world, host, client };
    }

    async function settle() {
        for (let i = 0; i < 5; i++) {
            await new Promise(resolve => setImmediate(resolve));
        }
    }

    function enemies(world: World) {
        return [...world.entities].filter(([, entity]) =>
            entity.components.has(ChooseRandomTargetComponent));
    }

    function frame(world: World) {
        return world.resources.get(TimeResource)!.frame;
    }

    it('spawns 25 hostile ships spread over the system, in one tick, on '
        + 'every peer', async () => {
        const gameData = await getSyntheticGameData();
        const peerA = await makePeer('a');
        const peerB = await makePeer('b');
        const peers = [peerA, peerB];

        const player = makeShip(
            await gameData.data.Ship.get(SYNTHETIC.ships.warden));
        player.components.set(MovementStateComponent, {
            accelerating: 0, position: new Position(0, 0),
            rotation: new Angle(0), turnBack: false, turning: 0,
            velocity: new Vector(0, 0),
        });
        player.components.set(ControlledByComponent, { peerId: 'a' });
        await completeEntity(peerA.world, player);
        await peerA.client.addEntity('player a', player);

        const step = async (ticks: number) => {
            for (let i = 0; i < ticks; i++) {
                for (const peer of peers) {
                    peer.host.step();
                }
                relay.advanceTicks(1);
                await settle();
            }
        };
        await step(10);
        expect(peerB.world.entities.has('player a')).toBeTrue();

        // The same hull pool idea as the button: every synthetic hull.
        const hulls = [SYNTHETIC.ships.skiff, SYNTHETIC.ships.corsair,
            SYNTHETIC.ships.warden, SYNTHETIC.ships.ghost];
        const shipIds = Array.from({ length: 25 },
            (_, i) => hulls[i % hulls.length]);
        spyOn(Math, 'random').and.callFake(seeded(2026));
        await peerA.client.spawnNpcsAcrossSystem(shipIds);

        // All 25 arrive together, at one tick.
        const counts: number[] = [];
        for (let i = 0; i < 20 && enemies(peerA.world).length === 0; i++) {
            await step(1);
            counts.push(enemies(peerA.world).length);
        }
        expect(counts.filter(c => c > 0)).toEqual([25]);

        const extent = systemScatterExtent(stellarPositions(peerA.world));
        const spawned = enemies(peerA.world);
        const xs = spawned.map(([, e]) =>
            e.components.get(MovementStateComponent)!.position.x);
        const ys = spawned.map(([, e]) =>
            e.components.get(MovementStateComponent)!.position.y);
        for (const [uuid, entity] of spawned) {
            // Still at (about) where they were put: a tick or two of
            // acceleration moves a ship a few pixels at most.
            const { x, y } = entity.components.get(MovementStateComponent)!.position;
            expect(x).withContext(uuid).toBeGreaterThan(extent.minX - 50);
            expect(x).withContext(uuid).toBeLessThan(extent.maxX + 50);
            expect(y).withContext(uuid).toBeGreaterThan(extent.minY - 50);
            expect(y).withContext(uuid).toBeLessThan(extent.maxY + 50);
            expect(entity.components.get(MultiplayerData)?.owner)
                .withContext(uuid).toBe('a');
            expect(entity.components.has(FollowComponent)).toBeTrue();
            expect(entity.components.has(ShootAllWeaponsComponent)).toBeTrue();
        }
        // Spread over the whole extent, not bunched at the center as Add
        // Enemy's ±300 px are: the ships span most of each axis and fill
        // all four quadrants.
        const width = extent.maxX - extent.minX;
        const height = extent.maxY - extent.minY;
        expect(Math.max(...xs) - Math.min(...xs)).toBeGreaterThan(0.7 * width);
        expect(Math.max(...ys) - Math.min(...ys)).toBeGreaterThan(0.7 * height);
        const midX = (extent.minX + extent.maxX) / 2;
        const midY = (extent.minY + extent.maxY) / 2;
        const quadrants = new Set(xs.map((x, i) =>
            `${x < midX}${ys[i] < midY}`));
        expect(quadrants.size).toBe(4);
        expect(xs.filter(x => Math.abs(x) > 600).length)
            .withContext('most are outside Add Enemy\'s ±300 px')
            .toBeGreaterThan(15);

        // The other peer applied the same insertions: same ships, same
        // places, same world.
        await step(10);
        while (frame(peerA.world) !== frame(peerB.world)) {
            (frame(peerA.world) < frame(peerB.world) ? peerA : peerB)
                .host.step();
        }
        const hashA = hashWorld(peerA.world, PEER_LOCAL_COMPONENTS);
        const hashB = hashWorld(peerB.world, PEER_LOCAL_COMPONENTS);
        if (hashA.hash !== hashB.hash) {
            fail(diffWorldHashes(hashA, hashB).slice(0, 10).join('; '));
        }
        expect(enemies(peerB.world).map(([uuid]) => uuid).sort())
            .toEqual(spawned.map(([uuid]) => uuid).sort());

        // Hostile: every one takes a target among the ships around it,
        // at least one goes for the player, and they open fire.
        const targets = () => enemies(peerA.world).map(([, e]) =>
            e.components.get(TargetComponent)?.target);
        let sawPlayerTargeted = false;
        let sawProjectile = false;
        let sawShieldDamage = false;
        for (let second = 0; second < 40
            && !(sawPlayerTargeted && sawProjectile && sawShieldDamage);
            second++) {
            await step(60);
            sawPlayerTargeted ||= targets().includes('player a');
            sawProjectile ||= [...peerA.world.entities.values()].some(
                e => e.components.has(ProjectileComponent));
            sawShieldDamage ||= [...peerA.world.entities.values()].some(e => {
                const shield = e.components.get(ShieldComponent);
                return shield !== undefined && shield.current < shield.max;
            });
        }
        expect(targets().every(t => t !== undefined))
            .withContext('every enemy has a target').toBeTrue();
        expect(sawPlayerTargeted).withContext('an enemy targets the player')
            .toBeTrue();
        expect(sawProjectile).withContext('they fire').toBeTrue();
        expect(sawShieldDamage).withContext('their fire lands').toBeTrue();
    }, 180_000);
});
