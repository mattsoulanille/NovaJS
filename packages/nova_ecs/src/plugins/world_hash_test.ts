import * as t from 'io-ts';
import 'jasmine';
import { Component } from '../component.js';
import { map } from '../datatypes/map.js';
import { Entity } from '../entity.js';
import { World } from '../world.js';
import { SerializerPlugin, SerializerResource } from './serializer_plugin.js';
import { RandomPlugin, RandomResource } from './random_plugin.js';
import { DigestResource, diffSimulationHashes, diffWorldHashes, hashSimulation, hashWorld } from './world_hash.js';

const FooComponent = new Component<{ x: number }>('Foo');
const BarComponent = new Component<{ y: string }>('Bar');

describe('hashWorld', () => {
    function makeWorld() {
        const world = new World();
        world.addPlugin(SerializerPlugin);
        const serializer = world.resources.get(SerializerResource)!;
        serializer.addComponent(FooComponent, t.type({ x: t.number }));
        serializer.addComponent(BarComponent, t.type({ y: t.string }));
        return world;
    }

    it('does not depend on entity or component insertion order', () => {
        const world1 = makeWorld();
        world1.entities.set('a', new Entity('a')
            .addComponent(FooComponent, { x: 1 })
            .addComponent(BarComponent, { y: 'hi' }));
        world1.entities.set('b', new Entity('b').addComponent(FooComponent, { x: 2 }));

        const world2 = makeWorld();
        world2.entities.set('b', new Entity('b').addComponent(FooComponent, { x: 2 }));
        world2.entities.set('a', new Entity('a')
            .addComponent(BarComponent, { y: 'hi' })
            .addComponent(FooComponent, { x: 1 }));

        expect(hashWorld(world1).hash).toEqual(hashWorld(world2).hash);
        expect(diffWorldHashes(hashWorld(world1), hashWorld(world2))).toEqual([]);
    });

    it('does not depend on the key order inside a component', () => {
        // A peer that built `{x, y}` in that order and a peer that
        // restored it from a schema'd wire (Avro records come back in
        // schema order) hold the same state; key order is not state.
        const serializerType = t.type({ x: t.number, y: t.number });
        const PointComponent = new Component<{ x: number, y: number }>('Point');
        const worlds = [{ x: 1, y: 2 }, { y: 2, x: 1 }].map(point => {
            const world = makeWorld();
            world.resources.get(SerializerResource)!
                .addComponent(PointComponent, serializerType);
            world.entities.set('a', new Entity('a').addComponent(PointComponent, point));
            return world;
        });
        expect(Object.keys(worlds[1]!.entities.get('a')!.components.get(PointComponent)!))
            .toEqual(['y', 'x']);
        expect(hashWorld(worlds[0]!).hash).toEqual(hashWorld(worlds[1]!).hash);
    });

    // #188: the key-order insensitivity above is for OBJECT keys, which
    // are not state. A Map's insertion order is — it is the order the
    // simulation iterates (weapons fire in it) — and the map codec's
    // [key, value][] encoding keeps it an ARRAY, so the hash sees it.
    // An object encoding of maps would have the hash sort it away.
    it('depends on the insertion order of a Map component', () => {
        const WeaponsComponent = new Component<Map<string, number>>('Weapons');
        const hashes = [[['a', 1], ['b', 2]], [['b', 2], ['a', 1]]].map(entries => {
            const world = makeWorld();
            world.resources.get(SerializerResource)!
                .addComponent(WeaponsComponent, map(t.string, t.number));
            world.entities.set('ship', new Entity('ship').addComponent(WeaponsComponent,
                new Map(entries as [string, number][])));
            return hashWorld(world).hash;
        });
        expect(hashes[0]).not.toEqual(hashes[1]);
    });

    it('changes when component state changes', () => {
        const world = makeWorld();
        world.entities.set('a', new Entity('a').addComponent(FooComponent, { x: 1 }));
        const before = hashWorld(world);

        world.entities.get('a')!.components.set(FooComponent, { x: 2 });
        const after = hashWorld(world);

        expect(before.hash).not.toEqual(after.hash);
        expect(diffWorldHashes(before, after)).toEqual([
            jasmine.stringContaining('a: state differs'),
        ]);
    });

    // #85: JSON.stringify collapses -0 to 0 and NaN/±Infinity to null,
    // so worlds holding different bits hashed the same. The hash must
    // distinguish exactly what the wire snapshot preserves.
    it('distinguishes -0 from +0 and non-finite values from each other', () => {
        const hashes = [-0, 0, NaN, Infinity, -Infinity].map(x => {
            const world = makeWorld();
            world.entities.set('a', new Entity('a').addComponent(FooComponent, { x }));
            return hashWorld(world).hash;
        });
        expect(new Set(hashes).size).toBe(hashes.length);
    });

    it('reports entities that only exist in one world', () => {
        const world1 = makeWorld();
        world1.entities.set('a', new Entity('a').addComponent(FooComponent, { x: 1 }));
        const world2 = makeWorld();

        expect(diffWorldHashes(hashWorld(world1), hashWorld(world2))).toEqual([
            'a: only in first world',
        ]);
    });

    it('treats omitted optional properties identically to explicit undefined', () => {
        const OptType = t.intersection([
            t.type({ a: t.number }),
            t.partial({ b: t.string }),
        ]);
        const OptComponent = new Component<{ a: number; b?: string }>('Opt');

        const w1 = makeWorld();
        w1.resources.get(SerializerResource)!.addComponent(OptComponent, OptType);
        w1.entities.set('e', new Entity('e').addComponent(OptComponent, { a: 1 }));

        const w2 = makeWorld();
        w2.resources.get(SerializerResource)!.addComponent(OptComponent, OptType);
        w2.entities.set('e', new Entity('e').addComponent(OptComponent, { a: 1, b: undefined }));

        expect(hashWorld(w1).hash).toEqual(hashWorld(w2).hash);
    });
});

describe('hashSimulation', () => {
    const RANDOM: DigestResource = {
        name: 'random',
        read: world => world.resources.get(RandomResource)?.getState(),
    };
    const CONSTANT: DigestResource = { name: 'constant', read: () => 7 };

    function makeWorld() {
        const world = new World();
        world.addPlugin(SerializerPlugin);
        world.addPlugin(RandomPlugin);
        world.resources.get(SerializerResource)!
            .addComponent(FooComponent, t.type({ x: t.number }));
        world.entities.set('a', new Entity('a').addComponent(FooComponent, { x: 1 }));
        return world;
    }

    it('sees a single random draw that hashWorld does not (#398)', () => {
        const world = makeWorld();
        const before = hashSimulation(world, [RANDOM]);
        const entitiesBefore = hashWorld(world).hash;
        world.resources.get(RandomResource)!.next();
        const after = hashSimulation(world, [RANDOM]);

        expect(hashWorld(world).hash).toEqual(entitiesBefore);
        expect(after.entityHash).toEqual(entitiesBefore);
        expect(after.hash).not.toEqual(before.hash);
        expect(diffSimulationHashes(before, after)).toEqual([
            `resource random: state differs (${before.resources.get('random')} `
            + `vs ${after.resources.get('random')})`,
        ]);
    });

    it('reports entity and resource differences separately', () => {
        const a = makeWorld();
        const b = makeWorld();
        expect(diffSimulationHashes(hashSimulation(a, [RANDOM]),
            hashSimulation(b, [RANDOM]))).toEqual([]);
        b.entities.get('a')!.components.set(FooComponent, { x: 2 });
        const differences = diffSimulationHashes(hashSimulation(a, [RANDOM]),
            hashSimulation(b, [RANDOM]));
        expect(differences.length).toBe(1);
        expect(differences[0]).toMatch(/^a: state differs/);
    });

    it('depends on the listed resources and their order only', () => {
        const world = makeWorld();
        const plain = hashSimulation(world, [RANDOM]);
        expect(hashSimulation(world, [RANDOM, CONSTANT]).hash)
            .not.toEqual(plain.hash);
        expect(hashSimulation(world, [CONSTANT, RANDOM]).hash)
            .not.toEqual(hashSimulation(world, [RANDOM, CONSTANT]).hash);
        // A resource the list leaves out is not part of the digest.
        const unlisted = hashSimulation(world, []).hash;
        world.resources.get(RandomResource)!.next();
        expect(hashSimulation(world, []).hash).toEqual(unlisted);
        // A listed resource the world lacks hashes as absent.
        world.resources.delete(RandomResource);
        const absent = hashSimulation(world, [RANDOM]);
        expect(absent.hash).not.toEqual(plain.hash);
        expect(absent.entityHash).toEqual(plain.entityHash);
    });

    it('names a resource only one side lists', () => {
        const world = makeWorld();
        expect(diffSimulationHashes(hashSimulation(world, [RANDOM, CONSTANT]),
            hashSimulation(world, [RANDOM]))).toEqual([
            'resource constant: only in first world',
        ]);
    });
});
