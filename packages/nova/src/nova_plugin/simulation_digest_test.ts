import 'jasmine';
import { CommunicatorResource } from 'nova_ecs/plugins/multiplayer_plugin';
import { RandomResource } from 'nova_ecs/plugins/random_plugin';
import { restoreWireWorldSnapshot, restoreWorld, snapshotWorld, SnapshotPoliciesResource, wireSnapshotWorld, WireWorldSnapshot } from 'nova_ecs/plugins/snapshot_plugin';
import { TimeResource } from 'nova_ecs/plugins/time_plugin';
import { diffSimulationHashes, hashWorld } from 'nova_ecs/plugins/world_hash';
import { World } from 'nova_ecs/world';
import { makeDeterminismWorld } from '../communication/determinism_harness.js';
import { getSyntheticGameData } from '../communication/simulation_test_fixture.js';
import { deriveEntityComponents, IdFactoryResource, PlatformResource } from './core/index.js';
import { PEER_LOCAL_COMPONENTS, PlayerShipSelector } from './player/index.js';
import { hashSimulationState } from './simulation_digest.js';
import { SIMULATION_DIGEST_RESOURCES, SIMULATION_RESOURCES } from './snapshot_policies.js';
import { loadWireSnapshotGameData } from './spawn/index.js';

/** A synthetic system world a few dozen ticks in. */
async function steppedWorld(): Promise<World> {
    const world = await makeDeterminismWorld(2, 'worker', getSyntheticGameData());
    for (let i = 0; i < 30; i++) {
        world.step();
    }
    return world;
}

describe('Simulation digest (#398)', () => {
    it('changes at once when only the RNG advances', async () => {
        const world = await steppedWorld();
        const before = hashSimulationState(world);
        world.resources.get(RandomResource)!.next();
        const after = hashSimulationState(world);

        expect(after.hash).not.toEqual(before.hash);
        expect(after.entityHash).toEqual(before.entityHash);
        // The entities-only hash cannot see it: the gap this closes.
        expect(hashWorld(world, PEER_LOCAL_COMPONENTS).hash)
            .toEqual(before.entityHash);
        expect(diffSimulationHashes(before, after)).toEqual([
            `resource random: state differs (${before.resources.get('random')} `
            + `vs ${after.resources.get('random')})`,
        ]);
    });

    it('changes at once when only the id counter advances', async () => {
        const world = await steppedWorld();
        const before = hashSimulationState(world);
        world.resources.get(IdFactoryResource)!.next('npc');
        const after = hashSimulationState(world);

        expect(after.hash).not.toEqual(before.hash);
        expect(after.entityHash).toEqual(before.entityHash);
        expect(diffSimulationHashes(before, after)).toEqual([
            `resource idFactory: state differs (${before.resources.get('idFactory')} `
            + `vs ${after.resources.get('idFactory')})`,
        ]);
    });

    it('changes when only the clock differs', async () => {
        const world = await steppedWorld();
        const before = hashSimulationState(world);
        world.resources.get(TimeResource)!.time += 1;
        const after = hashSimulationState(world);

        expect(after.hash).not.toEqual(before.hash);
        expect(diffSimulationHashes(before, after).map(d => d.split(':')[0]))
            .toEqual(['resource time']);
    });

    it('is the same after a rollback snapshot round trip', async () => {
        const world = await steppedWorld();
        const checkpoint = snapshotWorld(world);
        const live = hashSimulationState(world);
        // Move every resource on, then come back.
        for (let i = 0; i < 20; i++) {
            world.step();
        }
        world.resources.get(RandomResource)!.next();
        world.resources.get(IdFactoryResource)!.next();
        expect(hashSimulationState(world).hash).not.toEqual(live.hash);

        restoreWorld(world, checkpoint, deriveEntityComponents);
        const restored = hashSimulationState(world);
        expect(diffSimulationHashes(live, restored)).toEqual([]);
        expect(restored.hash).toEqual(live.hash);
    });

    it('is the same in another world restored from a JSON wire snapshot', async () => {
        const source = await steppedWorld();
        const onTheWire = JSON.parse(JSON.stringify(
            wireSnapshotWorld(source))) as WireWorldSnapshot;
        const target = await makeDeterminismWorld(0, 'worker', getSyntheticGameData());
        expect(hashSimulationState(target).hash)
            .not.toEqual(hashSimulationState(source).hash);
        await loadWireSnapshotGameData(target, onTheWire);
        restoreWireWorldSnapshot(target, onTheWire, deriveEntityComponents);

        expect(diffSimulationHashes(hashSimulationState(source),
            hashSimulationState(target))).toEqual([]);
        // And they stay together, resources included.
        for (let i = 0; i < 30; i++) {
            source.step();
            target.step();
        }
        expect(hashSimulationState(target).hash)
            .toEqual(hashSimulationState(source).hash);
    });

    it('ignores peer-local state', async () => {
        const world = await steppedWorld();
        const before = hashSimulationState(world);

        // The local player's marker (PEER_LOCAL_COMPONENTS)...
        const ship = world.entities.get('determinism ship')!;
        expect(ship.components.has(PlayerShipSelector)).toBeTrue();
        ship.components.delete(PlayerShipSelector);
        // ...this peer's identity and its platform (peer-local resources).
        world.resources.set(CommunicatorResource,
            { uuid: 'another peer' } as never);
        world.resources.set(PlatformResource, 'node');

        expect(hashSimulationState(world).hash).toEqual(before.hash);
    });

    it('covers exactly the resources rollback snapshots carry, in one order', async () => {
        const world = await steppedWorld();
        const snapshotted = world.resources.get(SnapshotPoliciesResource)!
            .resources.map(policy => policy.name);
        const listed = SIMULATION_RESOURCES.map(entry => entry.name);
        expect(snapshotted).toEqual(listed);
        expect(SIMULATION_DIGEST_RESOURCES.map(entry => entry.name))
            .toEqual(listed);
        expect([...hashSimulationState(world).resources.keys()])
            .toEqual(listed);
        expect(listed).toEqual(['time', 'random', 'idFactory']);
    });

    it('hashes a resource from its snapshot representation', async () => {
        // The digest reads each resource through the snapshot's own save,
        // so a saved-then-restored value can never digest differently.
        const world = await steppedWorld();
        const policies = world.resources.get(SnapshotPoliciesResource)!;
        for (const [i, digest] of SIMULATION_DIGEST_RESOURCES.entries()) {
            expect(digest.read(world)).toEqual(policies.resources[i]!.save());
        }
    });
});
