import 'jasmine';
import * as t from 'io-ts';
import { ArgTypes, RunQuery, UUID } from '../arg_types.js';
import { Component } from '../component.js';
import { Entity } from '../entity.js';
import { Optional } from '../optional.js';
import { Query } from '../query.js';
import { DefaultMap } from '../utils.js';
import { Without } from '../without.js';
import { World } from '../world.js';
import { Random } from './random_plugin.js';
import { SerializerPlugin, SerializerResource } from './serializer_plugin.js';
import {
    restoreWorld, sameData, SnapshotPolicies, SnapshotPoliciesResource,
    snapshotWorld, WorldSnapshot,
} from './snapshot_plugin.js';

/**
 * restoreWorld updates in place whatever the world still has. These specs
 * hold it to what rebuilding every entity would give: the same entities in
 * the same order, the same data, and every query with the same results in the
 * same order.
 */

const Coded = new Component<{ v: number }>('Coded');
const Shared = new Component<{ tag: string }>('Shared');
const Parts = new Component<Map<string, { count: number }>>('Parts');
const Flat = new Component<{ v: number, w?: number }>('Flat');
const Marker = new Component<undefined>('Marker');
/** Derived from Parts, in their order. */
const Derived = new Component<{ text: string }>('Derived');
/** Derived from Coded, with no `derivedFrom` to say so. */
const AlwaysDerived = new Component<{ twice: number }>('AlwaysDerived');

const QUERIES: Query[] = ([
    [UUID],
    [UUID, Coded],
    [UUID, Shared, Optional(Coded)],
    [UUID, Parts, Derived],
    [UUID, Without(Parts)],
    [UUID, Flat, Optional(Marker), Without(Shared)],
    [UUID, AlwaysDerived, new Query([UUID, Marker] as const)],
] as ArgTypes[][]).map(args => new Query(args));

const partsText = (entity: Entity) =>
    [...entity.components.get(Parts)!].map(([id, { count }]) => id + count).join();

let derivations = 0;
function complete(_world: World, entity: Entity) {
    const { components } = entity;
    if (components.has(Parts) && !components.has(Derived)) {
        derivations++;
        components.set(Derived, { text: partsText(entity) });
    }
    if (components.has(Coded) && !components.has(AlwaysDerived)) {
        components.set(AlwaysDerived, { twice: components.get(Coded)!.v * 2 });
    }
}

function makeWorld(): World {
    const world = new World('restore in place test');
    world.addPlugin(SerializerPlugin);
    world.resources.get(SerializerResource)!
        .addComponent(Coded, t.type({ v: t.number }));
    const policies = new SnapshotPolicies();
    policies.set(Shared, { policy: 'share' });
    policies.set(Marker, { policy: 'share' });
    policies.set(Parts, {
        policy: 'clone',
        clone: parts => new Map([...parts].map(([id, part]) => [id, { ...part }])),
    });
    policies.set(Flat, {
        policy: 'clone',
        clone: flat => ({ ...flat }),
        restoreInPlace: (existing, saved) => {
            existing.v = saved.v;
            if (saved.w === undefined) {
                delete existing.w;
            } else {
                existing.w = saved.w;
            }
        },
    });
    policies.set(Derived, {
        policy: 'skip',
        derivedFrom: entity => [entity.components.has(Parts),
            ...[...entity.components.get(Parts) ?? []]
                .flatMap(([id, { count }]) => [id, count])],
    });
    policies.set(AlwaysDerived, { policy: 'skip' });
    world.resources.set(SnapshotPoliciesResource, policies);
    return world;
}

/** Component data as text, with a Map's and an object's order. */
const text = (value: unknown): string => JSON.stringify(value, (_key, v) =>
    v instanceof Map ? ['Map', ...v] : v) ?? 'undefined';

/** Everything in a world, read without its query caches. */
function describeWorld(world: World): string[] {
    return [...world.entities].map(([uuid, entity]) => [uuid, entity.uuid,
        entity.name, ...[...entity.components].map(([{ name }, data]) =>
            `${name}:${text(data)}`).sort()].join(' '));
}

/** What every query gives, through the caches. */
function queryWorld(world: World): string[] {
    const run = world.resources.get(RunQuery)!;
    return QUERIES.map(query => text(run(query)));
}

/** The same without caches: a world that has never run a query. */
function expectedQueries(world: World): string[] {
    const fresh = makeWorld();
    for (const [uuid, entity] of world.entities) {
        if (uuid === 'singleton') {
            continue;
        }
        const copy = new Entity(entity.name);
        for (const [component, data] of entity.components) {
            copy.components.set(component, data);
        }
        fresh.entities.set(uuid, copy);
    }
    return queryWorld(fresh);
}

function randomEntity(world: World, random: Random): Entity {
    const entity = new Entity(`entity ${random.below(100)}`);
    const { components } = entity;
    if (random.next() < 0.6) components.set(Coded, { v: random.below(5) });
    if (random.next() < 0.5) components.set(Shared, { tag: `t${random.below(3)}` });
    if (random.next() < 0.5) components.set(Flat, { v: random.below(5) });
    if (random.next() < 0.3) components.set(Marker, undefined);
    if (random.next() < 0.5) {
        components.set(Parts, new Map([['a', { count: 1 }], ['b', { count: 2 }]]));
    }
    complete(world, entity);
    return entity;
}

/** One change of the kinds a simulation makes between two ticks. */
function mutate(world: World, random: Random, gone: [string, Entity][],
    nextId: () => number) {
    const uuids = [...world.entities.keys()].filter(uuid => uuid !== 'singleton');
    const uuid = uuids[random.below(Math.max(1, uuids.length))];
    const kind = random.below(12);
    if (uuid === undefined || kind <= 1) {
        world.entities.set(`e${nextId()}`, randomEntity(world, random));
        return;
    }
    const entity = world.entities.get(uuid)!;
    const { components } = entity;
    const parts = components.get(Parts);
    switch (kind) {
        case 2:
        case 3:
            gone.push([uuid, entity]);
            world.entities.delete(uuid);
            return;
        case 4: {
            // One that left comes back, at the end.
            const back = gone.splice(random.below(Math.max(1, gone.length)), 1)[0];
            if (back && !world.entities.has(back[0])) {
                world.entities.set(...back);
            }
            return;
        }
        case 5:
            // Another entity in its place.
            world.entities.set(uuid, randomEntity(world, random));
            return;
        case 6:
            components.delete(AlwaysDerived);
            components.set(Coded, { v: random.below(5) });
            complete(world, entity);
            return;
        case 7:
            components.delete(Coded);
            components.delete(AlwaysDerived);
            return;
        case 8:
            // In place, and what is derived from it follows.
            if (parts) {
                parts.set(['a', 'b', 'c'][random.below(3)],
                    { count: random.below(3) });
                components.delete(Derived);
                complete(world, entity);
            }
            return;
        case 9:
            // The same parts in another order.
            if (parts) {
                components.set(Parts, new Map([...parts].reverse()));
                components.delete(Derived);
                complete(world, entity);
            }
            return;
        case 10:
            if (components.has(Flat)) {
                components.get(Flat)!.v = random.below(5);
                components.get(Flat)!.w = random.below(3);
            }
            return;
        default:
            if (components.has(Marker)) {
                components.delete(Marker);
            } else {
                components.set(Marker, undefined);
            }
    }
}

describe('in-place restore', () => {
    it('gives the world and the query results a rebuild would, whatever happened since', () => {
        let added = 0;
        for (let seed = 1; seed <= 40; seed++) {
            const random = new Random(seed);
            const world = makeWorld();
            const gone: [string, Entity][] = [];
            let id = 0;
            for (let i = 0; i < 12; i++) {
                world.entities.set(`e${id++}`, randomEntity(world, random));
            }
            const ring: { snapshot: WorldSnapshot, described: string[] }[] = [];
            for (let tick = 0; tick < 60; tick++) {
                ring.push({
                    snapshot: snapshotWorld(world), described: describeWorld(world),
                });
                for (let i = random.below(6); i > 0; i--) {
                    mutate(world, random, gone, () => id++);
                }
                // (Some queries' caches fill before the restore, some after.)
                if (random.next() < 0.7) {
                    expect(queryWorld(world)).toEqual(expectedQueries(world));
                }
                if (random.next() < 0.4) {
                    const back = Math.max(0, ring.length - 1 - random.below(6));
                    const { snapshot, described } = ring[back]!;
                    const before = new Set(world.entities.keys());
                    restoreWorld(world, snapshot, complete);
                    added += snapshot.uuids.filter(uuid => !before.has(uuid)).length;
                    const context = `seed ${seed}, tick ${tick}`;
                    expect(describeWorld(world)).withContext(context).toEqual(described);
                    expect(queryWorld(world)).withContext(context)
                        .toEqual(expectedQueries(world));
                    // A cold world builds every entity anew.
                    const cold = makeWorld();
                    restoreWorld(cold, snapshot, complete);
                    expect(describeWorld(cold)).withContext(context).toEqual(described);
                    expect(queryWorld(cold)).withContext(context)
                        .toEqual(queryWorld(world));
                    ring.length = back + 1;
                }
            }
        }
        // Entities that had left did come back.
        expect(added).toBeGreaterThan(100);
    });

    it('takes a snapshot of another world, over entities with other orders', () => {
        const other = makeWorld();
        const world = makeWorld();
        for (const uuid of ['x', 'a', 'b', 'c', 'd']) {
            other.entities.set(uuid, new Entity().addComponent(Coded, { v: 1 }));
        }
        other.entities.delete('x');
        for (const uuid of ['d', 'b', 'y', 'a']) {
            world.entities.set(uuid, new Entity().addComponent(Coded, { v: 2 }));
        }
        queryWorld(world);
        restoreWorld(world, snapshotWorld(other), complete);
        world.entities.set('last', new Entity().addComponent(Coded, { v: 3 }));
        const ids = ['a', 'b', 'c', 'd', 'last'];
        expect([...world.entities.keys()]).toEqual(['singleton', ...ids]);
        expect(world.resources.get(RunQuery)!(new Query([UUID, Coded] as const))
            .map(([uuid]) => uuid)).toEqual(ids);
        expect(queryWorld(world)).toEqual(expectedQueries(world));
    });

    it('derives again only what its inputs changed, or something else replaced', () => {
        const world = makeWorld();
        const make = () => new Entity().addComponent(Parts, new Map(
            [['a', { count: 1 }], ['b', { count: 2 }]]));
        world.entities.set('one', make());
        world.entities.set('two', make());
        for (const entity of world.entities.values()) {
            complete(world, entity);
        }
        const first = snapshotWorld(world);
        const derived = () => world.entities.get('one')!.components.get(Derived);
        const restore = () => {
            derivations = 0;
            restoreWorld(world, first, complete);
            return derivations;
        };
        // What it holds was not derived by a restore: once, to be sure.
        expect(restore()).toBe(2);
        const kept = derived();
        expect(restore()).toBe(0);
        expect(derived()).toBe(kept);

        // An edit of its parts in place that nobody followed up.
        const parts = world.entities.get('one')!.components.get(Parts)!;
        parts.get('a')!.count = 5;
        const second = snapshotWorld(world);
        derivations = 0;
        restoreWorld(world, second, complete);
        expect(derivations).toBe(1);
        expect(derived()).toEqual({ text: 'a5,b2' });
        expect(restore()).toBe(1);
        expect(derived()).toEqual({ text: 'a1,b2' });

        // The right inputs, but another hand wrote the value.
        world.entities.get('one')!.components.set(Derived, { text: 'other' });
        expect(restore()).toBe(1);
        expect(derived()).toEqual({ text: 'a1,b2' });
    });
});

describe('sameData', () => {
    it('tells apart what a copy would change', () => {
        const same: [unknown, unknown][] = [
            [NaN, NaN],
            [{ a: 1, b: [1, { c: 2 }] }, { a: 1, b: [1, { c: 2 }] }],
            [new Map([['a', { n: 1 }]]), new Map([['a', { n: 1 }]])],
            [new Set([1, 2]), new Set([1, 2])],
        ];
        for (const [a, b] of same) {
            expect(sameData(a, b)).withContext(text(a)).toBeTrue();
        }
        const zero = () => 0;
        expect(sameData(new DefaultMap(zero, [['a', 1]]),
            new DefaultMap(zero, [['a', 1]]))).toBeTrue();
        const different: [unknown, unknown][] = [
            [0, -0],
            [{ a: 0 }, { a: -0 }],
            [null, {}],
            [{ a: undefined }, {}],
            [{}, { a: undefined }],
            [{ a: 1, b: 2 }, { b: 2, a: 1 }],
            [[1], [1, 2]],
            [[], {}],
            [new Map([['a', 1], ['b', 2]]), new Map([['b', 2], ['a', 1]])],
            [new Map([['a', { n: 1 }]]), new Map([['a', { n: 2 }]])],
            [new Map([['a', 1]]), new DefaultMap(zero, [['a', 1]])],
            [new DefaultMap(zero, [['a', 1]]), new DefaultMap(() => 0, [['a', 1]])],
            [new Set([1, 2]), new Set([2, 1])],
            // Not plain data: it may hold what cannot be seen.
            [new Date(0), new Date(0)],
        ];
        for (const [a, b] of different) {
            expect(sameData(a, b)).withContext(`${text(a)} ${text(b)}`).toBeFalse();
        }
    });
});
