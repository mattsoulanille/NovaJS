import 'jasmine';
import { ArgTypes, GetEntity, SetComponent, UUID } from './arg_types.js';
import { Component } from './component.js';
import { Entity } from './entity.js';
import { Optional } from './optional.js';
import { Random } from './plugins/random_plugin.js';
import { Query } from './query.js';
import { resultRevision } from './query_cache.js';
import { Resource } from './resource.js';
import { System } from './system.js';
import { Without } from './without.js';
import { World } from './world.js';
import { RunQuery } from './arg_types.js';

/**
 * Query results that are mended where something changed, and not looked up
 * again for every member: whatever happens to a world, a query gives what
 * working it out anew would.
 */

const A = new Component<number>('A');
const B = new Component<number | undefined>('B');
const C = new Component<number>('C');
const R = new Resource<number>('R');
const Rare = new Resource<number>('Rare');

const inner = new Query([UUID, A, Optional(B)] as const, 'inner');
const queries: Record<string, Query<readonly ArgTypes[]>> = {
    one: new Query([UUID, A] as const),
    two: new Query([UUID, A, B] as const),
    optional: new Query([UUID, A, Optional(C), Optional(B)] as const),
    without: new Query([UUID, B, Without(A)] as const),
    every: new Query([UUID, Optional(A)] as const),
    resource: new Query([UUID, C, R, Optional(Rare)] as const),
    entity: new Query([GetEntity, C] as const),
    // (A fallback argument: Optional of a query argument is not a slot.)
    modified: new Query([UUID, A, Optional(SetComponent(B))] as const),
    nested: new Query([UUID, B, inner] as const),
};

/** What a query must give, worked out from the world alone. */
function expected(world: World, name: string): unknown[] {
    const all = [...world.entities.values()];
    const has = (entity: Entity, ...components: Component<any>[]) =>
        components.every(component => entity.components.has(component));
    const get = (entity: Entity, component: Component<any>) =>
        entity.components.get(component);
    const r = world.resources.get(R);
    const rare = world.resources.get(Rare);
    const withA = all.filter(e => has(e, A));
    switch (name) {
        case 'one': return withA.map(e => [e.uuid, get(e, A)]);
        case 'two': return all.filter(e => has(e, A, B))
            .map(e => [e.uuid, get(e, A), get(e, B)]);
        case 'optional': return withA
            .map(e => [e.uuid, get(e, A), get(e, C), get(e, B)]);
        case 'without': return all.filter(e => has(e, B) && !has(e, A))
            .map(e => [e.uuid, get(e, B), undefined]);
        case 'every': return all.map(e => [e.uuid, get(e, A)]);
        case 'resource': return all.filter(e => has(e, C))
            .map(e => [e.uuid, get(e, C), r, rare]);
        case 'entity': return all.filter(e => has(e, C)).map(e => [e, get(e, C)]);
        case 'modified': return withA.map(e => [e.uuid, get(e, A)]);
        default: return all.filter(e => has(e, B)).map(e => [e.uuid, get(e, B),
            withA.map(i => [i.uuid, get(i, A), get(i, B)])]);
    }
}

function same(a: unknown, b: unknown): boolean {
    return Array.isArray(a) && Array.isArray(b)
        ? a.length === b.length && a.every((value, i) => same(value, b[i]))
        : Object.is(a, b);
}

/** One change to the world, of any kind there is. */
function change(world: World, random: Random) {
    const uuid = `e${random.below(40)}`;
    const component = [A, B, C][random.below(3)]!;
    const value = random.below(1000);
    const entity = world.entities.get(uuid);
    switch (random.below(12)) {
        case 0: world.entities.delete(uuid); break;
        case 1: case 2: {
            // A new entity: a new uuid's, or in the place of the one there.
            const fresh = new Entity();
            for (const some of [A, B, C]) {
                if (random.below(2) === 0) {
                    fresh.components.set(some, random.below(1000));
                }
            }
            world.entities.set(uuid, fresh);
            break;
        }
        case 3: if (entity) {
            // Out and in again: it goes to the end.
            world.entities.delete(uuid);
            entity.components.set(component, value);
            world.entities.set(uuid, entity);
        } break;
        case 4: case 5: entity?.components.delete(component); break;
        case 6: if (entity?.components.has(component)) {
            // Out of the query and in again, in its old place.
            entity.components.delete(component);
            entity.components.set(component, value);
        } break;
        case 7: world.resources.set(R, random.below(3)); break;
        case 8: if (random.below(2)) {
            world.resources.set(Rare, value);
        } else {
            world.resources.delete(Rare);
        } break;
        default: entity?.components.set(component, value); break;
    }
}

describe('query results kept by row', () => {
    for (const seed of [1, 2, 3, 4]) {
        it(`are what working them out anew gives (seed ${seed})`, () => {
            const world = new World('rows');
            world.resources.set(R, 0);
            const runQuery = world.resources.get(RunQuery)!;
            const random = new Random(seed);
            // Results handed out earlier, as they were then: they stay so.
            const held: { result: readonly unknown[], was: unknown[] }[] = [];
            for (let i = 0; i < 4000; i++) {
                for (let n = random.below(6); n >= 0; n--) {
                    change(world, random);
                }
                for (const [name, query] of Object.entries(queries)) {
                    if (random.below(3) !== 0) {
                        continue;
                    }
                    const want = expected(world, name);
                    if (random.below(4) === 0) {
                        // One entity's, by itself.
                        const uuid = `e${random.below(40)}`;
                        const entity = world.entities.get(uuid);
                        const got = runQuery(query, uuid);
                        const row = want.filter(result =>
                            (result as unknown[])[0] === (name === 'entity' ? entity : uuid));
                        expect(got.length).toBe(row.length);
                        if (got.length === 1 && name !== 'modified') {
                            expect(same(got[0], row[0])).toBeTrue();
                        }
                        continue;
                    }
                    const got = runQuery(query);
                    const seen = name === 'modified'
                        ? got.map(result => result.slice(0, 2)) : [...got];
                    if (!same(seen, want)) {
                        fail(`${name} differs after change ${i}`);
                        return;
                    }
                    if (name !== 'nested' && random.below(20) === 0 && got.length > 0) {
                        const result = got[random.below(got.length)]!;
                        held.push({ result, was: [...result] });
                    }
                }
            }
            expect(held.length).toBeGreaterThan(20);
            for (const { result, was } of held) {
                expect(same(result, was)).toBeTrue();
            }
        });
    }

    it('are still right after an entity is put under a second uuid', () => {
        const world = new World('rows');
        const runQuery = world.resources.get(RunQuery)!;
        const moved = new Entity().addComponent(A, 1);
        world.entities.set('x', moved);
        world.entities.set('y', new Entity().addComponent(A, 2));
        runQuery(queries.one!);
        world.entities.set('z', moved);
        runQuery(queries.one!);
        moved.components.set(A, 3);
        expect(runQuery(queries.one!).map(([, a]) => a)).toContain(3);
        expect(runQuery(queries.one!).map(([, a]) => a)).not.toContain(1);
    });

    it('let a system change, add and remove what it is running on', () => {
        const world = new World('rows');
        const ran: string[] = [];
        const all = queries.one as Query<readonly [typeof UUID, typeof A]>;
        for (let i = 0; i < 6; i++) {
            world.entities.set(`e${i}`, new Entity().addComponent(A, i));
        }
        world.addSystem(new System({
            name: 'Meddler',
            args: [UUID, A, RunQuery] as const,
            step: (uuid, a, runQuery) => {
                ran.push(`${uuid}:${a}`);
                if (uuid === 'e1') {
                    world.entities.delete('e3');
                    world.entities.get('e4')!.components.set(A, 40);
                    world.entities.set('e6', new Entity().addComponent(A, 6));
                    // The other query is up to date; the system's own list,
                    // already made, goes on as it was.
                    expect(runQuery(all).map(([id, value]) => `${id}:${value}`))
                        .toEqual(['e0:0', 'e1:1', 'e2:2', 'e4:40', 'e5:5', 'e6:6']);
                }
            },
        }));
        world.step();
        expect(ran).toEqual(['e0:0', 'e1:1', 'e2:2', 'e3:3', 'e4:4', 'e5:5']);
        ran.length = 0;
        world.step();
        expect(ran.slice(0, 2)).toEqual(['e0:0', 'e1:1']);
        expect(ran).toEqual(['e0:0', 'e1:1', 'e2:2', 'e4:40', 'e5:5', 'e6:6']);
    });

    it('says when the list a query keeps was written to again', () => {
        const world = new World('rows');
        const all = queries.one as Query<readonly [typeof UUID, typeof A]>;
        const runQuery = world.resources.get(RunQuery)!;
        const entity = new Entity().addComponent(A, 1);
        world.entities.set('e', entity);
        const list = runQuery(all);
        let revision = resultRevision(list);
        expect(revision).toBeDefined();
        const changes = () => {
            expect(runQuery(all)).toBe(list);
            const before = revision;
            revision = resultRevision(list);
            return revision !== before;
        };
        expect(changes()).toBeFalse();
        entity.components.set(B, 1);
        expect(changes()).withContext('not its component').toBeFalse();
        entity.components.set(A, 2);
        expect(changes()).withContext('replaced').toBeTrue();
        expect(changes()).toBeFalse();
        world.entities.set('f', new Entity().addComponent(A, 3));
        expect(changes()).withContext('joined').toBeTrue();
        world.entities.delete('f');
        expect(changes()).withContext('left').toBeTrue();
        entity.components.delete(A);
        expect(changes()).withContext('component gone').toBeTrue();
        expect(resultRevision([])).toBeUndefined();
    });
});
