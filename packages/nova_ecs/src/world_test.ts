import 'jasmine';
import { v4 } from 'uuid';
import { Emit, EmitNow, Entities, GetArg, GetEntity, GetWorld, QueryResults, RunQuery, SetComponent, UUID } from './arg_types.js';
import { Component } from './component.js';
import { Entity } from './entity.js';
import { AddEvent, DeleteEvent, EcsEvent, StepEvent } from './events.js';
import { Optional } from './optional.js';
import { ProvideArg } from './provide_arg.js';
import { Without } from './without.js';
import { Plugin } from './plugin.js';
import { Query } from './query.js';
import { Resource } from './resource.js';
import { System } from './system.js';
import { sortableNameOrder, topologicalSortList } from './utils.js';
import { SingletonComponent, World } from './world.js';

const FOO_COMPONENT = new Component<{ x: number }>('foo');
const BAR_COMPONENT = new Component<{ y: string }>('bar');
const BAZ_RESOURCE = new Resource<{ z: string[] }>('baz');

const FOO_BAR_SYSTEM = new System({
    name: 'foobar',
    args: [FOO_COMPONENT, BAR_COMPONENT, BAZ_RESOURCE] as const,
    step: (foo, bar, baz) => {
        bar.y = bar.y + `${foo.x}`;
        foo.x = bar.y.length;
        baz.z.push(bar.y);
    }
});

class MutableObject {
    constructor(public val: string) { }
}

const MUTABLE_COMPONENT = new Component<MutableObject>('MutableComponent');

describe('world', () => {
    let world: World;
    beforeEach(() => {
        world = new World('test');
    });

    it('keeps silent component insertions in sync with query membership', () => {
        const entity = new Entity().addComponent(FOO_COMPONENT, { x: 1 });
        world.entities.set('foo', entity);
        const withBar = new Query([BAR_COMPONENT]);
        const withoutBar = new Query([FOO_COMPONENT, Without(BAR_COMPONENT)]);
        const added = jasmine.createSpy('added');
        world.entities.events.addComponent.subscribe(added);
        expect(world.queryCount(withBar)).toBe(0);
        expect(world.queryCount(withoutBar)).toBe(1);
        entity.components.set(BAR_COMPONENT, { y: '' }, true);
        expect(added).not.toHaveBeenCalled();
        expect(world.queryCount(withBar)).toBe(1);
        expect(world.queryCount(withoutBar)).toBe(0);
    });

    it('preserves falsy values and marker components in ProvideArg', () => {
        const component = new Component<unknown>('provided');
        const factory = jasmine.createSpy('factory').and.returnValue(42);
        const provider = ProvideArg({ provided: component, args: [] as const, factory });
        const run = world.resources.get(RunQuery)!;
        const query = new Query([FOO_COMPONENT, provider] as const);
        const entity = new Entity().addComponent(FOO_COMPONENT, { x: 1 });
        world.entities.set('foo', entity);
        for (const value of [0, false, '', undefined]) {
            entity.components.set(component, value);
            expect(run(query)[0]![1]).toBe(value);
        }
        expect(factory).not.toHaveBeenCalled();
        entity.components.delete(component);
        expect(run(query)[0]![1]).toBe(42);
    });

    it('isolates step values from eventless queries in either call order', () => {
        const run = world.resources.get(RunQuery)!;
        const seen: unknown[] = [];
        const required = new System({
            name: 'required', args: [StepEvent, SingletonComponent] as const,
            step: value => { seen.push(value); },
        });
        const optional = new System({
            name: 'optional', args: [Optional(StepEvent), SingletonComponent] as const,
            step: value => { seen.push(value); },
        });
        world.addSystem(required);
        world.addSystem(optional);
        expect(run(required.query)).toEqual([]);
        world.step();
        expect(run(optional.query)).toEqual([[undefined, undefined]]);
        expect(run(required.query)).toEqual([]);
        world.step();
        expect(seen).toEqual([true, true, true, true]);
    });

    it('can step an empty world', () => {
        world.step();
    });

    it('throws an error if a system is added before its resources', () => {
        expect(() => world.addSystem(FOO_BAR_SYSTEM))
          .toThrowError('World(test) is missing Resource(baz) needed for System(foobar)');
    });

    it('Optional(resource) yields undefined when the resource is absent (and after it is deleted)', () => {
        const OptionalResource = new Resource<{ v: number }>('OptionalResource');
        const seen: (number | undefined)[] = [];
        world.addSystem(new System({
            name: 'ReadsOptionalResource',
            args: [Optional(OptionalResource), SingletonComponent] as const,
            step: (maybe) => {
                seen.push(maybe?.v);
            },
        }));

        world.step();
        world.resources.set(OptionalResource, { v: 1 });
        world.step();
        world.resources.set(OptionalResource, { v: 2 });
        world.step();
        // The system does not require it, so deleting it is allowed...
        expect(world.resources.delete(OptionalResource)).toBeTrue();
        world.step();

        // ...and the cached step result tracks every set and delete.
        expect(seen).toEqual([undefined, 1, 2, undefined]);
    });

    it('Optional(resource) inside a nested query yields undefined when absent', () => {
        const OptionalResource = new Resource<{ v: number }>('OptionalResource');
        const seen: (number | undefined)[] = [];
        world.addSystem(new System({
            name: 'NestedOptionalResource',
            args: [new Query([FOO_COMPONENT, Optional(OptionalResource)] as const),
                SingletonComponent] as const,
            step: (results) => {
                for (const [, maybe] of results) {
                    seen.push(maybe?.v);
                }
            },
        }));
        world.entities.set(v4(), new Entity().addComponent(FOO_COMPONENT, { x: 1 }));

        world.step();
        world.resources.set(OptionalResource, { v: 7 });
        world.step();
        expect(seen).toEqual([undefined, 7]);
    });

    it('resolves Optional without a query cache entry of its own', () => {
        // Optional's modifier query is [GetArg]: it requires no
        // component, so a cache entry for it would hold every entity
        // and be swept on every entity set and delete (the 2026-11-27
        // lag trace: ~40% of the simulation worker). It must resolve
        // directly, and still track the wrapped component.
        const seen: (number | undefined)[] = [];
        world.addSystem(new System({
            name: 'ReadsOptionalFoo',
            args: [Optional(FOO_COMPONENT), BAR_COMPONENT] as const,
            step: (foo) => {
                seen.push(foo?.x);
            },
        }));
        const queries = (world as unknown as { queries: Map<Query, unknown> }).queries;
        const entity = new Entity().addComponent(BAR_COMPONENT, { y: 'a' });
        world.entities.set('e1', entity);
        world.step();
        entity.components.set(FOO_COMPONENT, { x: 3 });
        world.step();
        world.entities.set('e2', new Entity()
            .addComponent(BAR_COMPONENT, { y: 'b' })
            .addComponent(FOO_COMPONENT, { x: 5 }));
        world.step();
        entity.components.delete(FOO_COMPONENT);
        world.entities.delete('e2');
        world.step();

        expect(seen).toEqual([undefined, 3, 3, 5, undefined]);
        // Resolving Optional (for old and new entities) cached no entry
        // for its [GetArg] modifier query.
        const getArgOnly = [...queries.keys()].filter(query =>
            query.args.length === 1 && query.args[0] === GetArg);
        expect(getArgOnly).toEqual([]);
    });

    it('addSystem rejects a system whose nested query needs a missing resource', () => {
        const NestedResource = new Resource<{ v: number }>('NestedResource');
        const nestedSystem = new System({
            name: 'NestedResourceSystem',
            args: [new Query([FOO_COMPONENT, NestedResource] as const),
                SingletonComponent] as const,
            step: () => { },
        });
        expect(() => world.addSystem(nestedSystem)).toThrowError(
            'World(test) is missing Resource(NestedResource) needed for '
            + 'System(NestedResourceSystem)');

        world.resources.set(NestedResource, { v: 1 });
        world.addSystem(nestedSystem);
        // A resource required through a nested query is required like a
        // direct one: the world refuses to remove it under the system.
        expect(() => world.resources.delete(NestedResource)).toThrowError(
            /Cannot remove resource NestedResource because NestedResourceSystem uses it/);
    });

    it('passes components to a system', () => {
        const stepData: [number, string][] = [];
        const testSystem = new System({
            name: 'TestSystem',
            args: [FOO_COMPONENT, BAR_COMPONENT] as const,
            step: (fooData, barData) => {
                stepData.push([fooData.x, barData.y]);
            }
        });

        world.addSystem(testSystem);
        world.entities.set(v4(), new Entity()
            .addComponent(FOO_COMPONENT, { x: 123 })
            .addComponent(BAR_COMPONENT, { y: 'asdf' })

        );
        world.step();

        expect(stepData).toEqual([[123, 'asdf']]);
    });

    it('passes entities to a system added after the entities', () => {
        const stepData: [number, string][] = [];
        const testSystem = new System({
            name: 'TestSystem',
            args: [FOO_COMPONENT, BAR_COMPONENT] as const,
            step: (fooData, barData) => {
                stepData.push([fooData.x, barData.y]);
            }
        });

        world.entities.set(v4(), new Entity()
            .addComponent(FOO_COMPONENT, { x: 123 })
            .addComponent(BAR_COMPONENT, { y: 'asdf' })
        );
        world.addSystem(testSystem);
        world.step();

        expect(stepData).toEqual([[123, 'asdf']]);
    });

    it('allows systems to modify components', () => {
        const stepData: number[] = [];
        const testSystem = new System({
            name: 'TestSystem',
            args: [FOO_COMPONENT] as const,
            step: (fooData) => {
                fooData.x += 1;
                stepData.push(fooData.x);
            }
        });

        world.addSystem(testSystem);
        world.entities.set(v4(), new Entity()
            .addComponent(FOO_COMPONENT, { x: 0 }));

        world.step();
        world.step();
        world.step();

        expect(stepData).toEqual([1, 2, 3]);
    });

    it('fulfills queries', () => {
        const query = new Query([FOO_COMPONENT, BAR_COMPONENT, UUID] as const, "TestQuery");
        const stepData: [number, string, string][] = [];
        const testSystem = new System({
            name: 'TestSystem',
            args: [query] as const,
            step: (queryData) => {
                for (let [{ x }, { y }, uuid] of queryData) {
                    stepData.push([x, y, uuid]);
                }
            }
        });

        world.addSystem(testSystem);
        world.entities.set(v4(), new Entity()
            .addComponent(FOO_COMPONENT, { x: 0 }));
        world.entities.set('example uuid', new Entity()
            .addComponent(FOO_COMPONENT, { x: 123 })
            .addComponent(BAR_COMPONENT, { y: 'asdf' }));

        world.step();

        // Appears three times because each entity ran the testSystem
        // including the singleton entity.
        expect(stepData).toEqual([
            [123, 'asdf', 'example uuid'],
            [123, 'asdf', 'example uuid'],
            [123, 'asdf', 'example uuid']
        ]);
    });

    it('passes resources to systems', () => {
        const stepData: string[][] = [];
        const testSystem = new System({
            name: 'TestSystem',
            args: [BAZ_RESOURCE, FOO_COMPONENT] as const,
            step: ({ z }) => {
                stepData.push([...z]);
            }
        });

        world.resources.set(BAZ_RESOURCE, { z: ['foo', 'bar'] });
        world.addSystem(testSystem);
        world.entities.set(v4(), new Entity()
            .addComponent(FOO_COMPONENT, { x: 123 }));

        world.step();

        expect(stepData).toEqual([['foo', 'bar']]);
    })

    it('passes uuid to systems', () => {
        const stepData: string[] = [];
        const testSystem = new System({
            name: 'TestSystem',
            args: [UUID, FOO_COMPONENT] as const,
            step: (uuid) => {
                stepData.push(uuid);
            }
        });

        world.resources.set(BAZ_RESOURCE, { z: ['foo', 'bar'] });
        world.addSystem(testSystem);
        world.entities.set('entityUuid', new Entity()
            .addComponent(FOO_COMPONENT, { x: 123 }));

        world.step();

        expect(stepData).toEqual(['entityUuid']);
    });

    it('runs systems in topological order', () => {
        const stepData: string[] = [];

        const secondSystem = new System({
            name: 'SecondSystem',
            args: [BAR_COMPONENT] as const,
            step: (bar) => {
                bar.y = 'second';
                stepData.push(bar.y);
            }
        });
        const firstSystem = new System({
            name: 'FirstSystem',
            args: [BAR_COMPONENT] as const,
            step: (bar) => {
                bar.y = 'first';
                stepData.push(bar.y);
            },
            before: [secondSystem],
        });
        const fourthSystem = new System({
            name: 'FourthSystem',
            args: [BAR_COMPONENT] as const,
            step: (bar) => {
                bar.y = 'fourth';
                stepData.push(bar.y);
            },
        });
        const thirdSystem = new System({
            name: 'ThirdSystem',
            args: [BAR_COMPONENT] as const,
            step: (bar) => {
                bar.y = 'third';
                stepData.push(bar.y);
            },
            after: [secondSystem],
            before: [fourthSystem],
        });

        const world = new World();

        // Add systems in a random order
        let systems = [firstSystem, secondSystem, thirdSystem, fourthSystem];
        while (systems.length > 0) {
            const index = Math.floor(Math.random() * systems.length);
            world.addSystem(systems[index]);
            systems = [...systems.slice(0, index), ...systems.slice(index + 1)];
        }

        world.entities.set(v4(), new Entity()
            .addComponent(BAR_COMPONENT, { y: 'unset' }));

        world.step();

        expect(stepData).toEqual(['first', 'second', 'third', 'fourth']);
    });

    // it('supports referencing systems by name for ordering', () => {
    //     const stepData: string[] = [];

    //     const secondSystem = new System({
    //         name: 'SecondSystem',
    //         args: [BAR_COMPONENT] as const,
    //         step: (bar) => {
    //             bar.y = 'second';
    //             stepData.push(bar.y);
    //         }
    //     });
    //     const firstSystem = new System({
    //         name: 'FirstSystem',
    //         args: [BAR_COMPONENT] as const,
    //         step: (bar) => {
    //             bar.y = 'first';
    //             stepData.push(bar.y);
    //         },
    //         before: ['SecondSystem'],
    //     });
    //     const fourthSystem = new System({
    //         name: 'FourthSystem',
    //         args: [BAR_COMPONENT] as const,
    //         step: (bar) => {
    //             bar.y = 'fourth';
    //             stepData.push(bar.y);
    //         },
    //     });
    //     const thirdSystem = new System({
    //         name: 'ThirdSystem',
    //         args: [BAR_COMPONENT] as const,
    //         step: (bar) => {
    //             bar.y = 'third';
    //             stepData.push(bar.y);
    //         },
    //         after: ['SecondSystem'],
    //         before: ['FourthSystem'],
    //     });

    //     const world = new World();

    //     // Add systems in a random order
    //     let systems = [firstSystem, secondSystem, thirdSystem, fourthSystem];
    //     while (systems.length > 0) {
    //         const index = Math.floor(Math.random() * systems.length);
    //         world.addSystem(systems[index]);
    //         systems = [...systems.slice(0, index), ...systems.slice(index + 1)];
    //     }

    //     world.entities.set(v4(), new Entity()
    //         .addComponent(BAR_COMPONENT, { y: 'unset' }));

    //     world.step();

    //     expect(stepData).toEqual(['first', 'second', 'third', 'fourth']);
    // });

    it('supports optional arguments in systems', () => {
        const stepData: [number, string | undefined][] = [];

        const testSystem = new System({
            name: 'TestSystem',
            args: [FOO_COMPONENT, Optional(BAR_COMPONENT)] as const,
            step: (foo, maybeBar) => {
                stepData.push([foo.x, maybeBar?.y]);
            },
        });

        world.addSystem(testSystem);
        world.entities.set(v4(), new Entity()
            .addComponent(FOO_COMPONENT, { x: 123 })
            .addComponent(BAR_COMPONENT, { y: 'FooBar' }));

        world.entities.set(v4(), new Entity()
            .addComponent(FOO_COMPONENT, { x: 456 }));

        world.step();

        expect(stepData).toContain([123, 'FooBar']);
        expect(stepData).toContain([456, undefined]);
    });

    it('supports optional arguments in queries', () => {
        const query = new Query([FOO_COMPONENT, Optional(BAR_COMPONENT), UUID] as const);
        const stepData: [number, number, string | undefined][] = [];
        const testSystem = new System({
            name: 'TestSystem',
            args: [FOO_COMPONENT, query] as const,
            step: (foo, queryData) => {
                for (let [{ x }, maybeBar] of queryData) {
                    stepData.push([foo.x, x, maybeBar?.y]);
                }
            }
        });

        world.addSystem(testSystem);
        world.entities.set(v4(), new Entity()
            .addComponent(FOO_COMPONENT, { x: 123 }));
        world.entities.set('example uuid', new Entity()
            .addComponent(FOO_COMPONENT, { x: 456 })
            .addComponent(BAR_COMPONENT, { y: 'asdf' }));

        world.step();

        // On each run of testSystem (which runs for both entities), the query
        // iterates over each matching entity, which is why there are four results.
        expect(stepData).toContain([123, 123, undefined]);
        expect(stepData).toContain([123, 456, 'asdf']);
        expect(stepData).toContain([456, 123, undefined]);
        expect(stepData).toContain([456, 456, 'asdf']);
    });

    it('loads plugins', () => {
        const stepData: string[] = [];
        const plugin: Plugin = {
            name: 'Test Plugin',
            build: (world) => {
                world.entities.set(v4(), new Entity()
                    .addComponent(BAR_COMPONENT, { y: 'plugin component' }));
                world.addSystem(new System({
                    name: 'TestSystem',
                    args: [BAR_COMPONENT],
                    step: (bar) => {
                        stepData.push(bar.y);
                    }
                }));
            }
        };

        world.addPlugin(plugin);
        world.step();

        expect(stepData).toEqual(['plugin component']);
    });

    it('removes a plugin', async () => {
        const stepData: string[] = [];
        const testSystem = new System({
            name: 'TestSystem',
            args: [BAR_COMPONENT],
            step: (bar) => {
                stepData.push(bar.y);
            }
        });
        const plugin: Plugin = {
            name: 'Test Plugin',
            build(world) {
                world.entities.set(v4(), new Entity()
                    .addComponent(BAR_COMPONENT, { y: 'plugin component' }));
                world.addSystem(testSystem);
            },
            remove(world) {
                world.removeSystem(testSystem);
            }
        };

        world.addPlugin(plugin);
        world.step();

        expect(stepData).toEqual(['plugin component']);

        await world.removePlugin(plugin);
        expect(world.plugins.has(plugin)).toBeFalse();

        world.step();
        // No additional data is added
        expect(stepData).toEqual(['plugin component']);
    });

    it('supports modifying an existing entity\'s components', () => {
        const barData: string[] = [];
        const fooBarData: [number, string][] = [];
        const barSystem = new System({
            name: 'BarSystem',
            args: [BAR_COMPONENT] as const,
            step: (bar) => {
                barData.push(bar.y);
            }
        });

        const fooBarSystem = new System({
            name: 'FooBarSystem',
            args: [FOO_COMPONENT, BAR_COMPONENT] as const,
            step: (foo, bar) => {
                bar.y = 'changed by foo';
                fooBarData.push([foo.x, bar.y]);
            },
            before: new Set([barSystem])
        });

        world.addSystem(fooBarSystem);
        world.addSystem(barSystem);

        const uuid = v4();
        world.entities.set(uuid, new Entity());
        const entity = world.entities.get(uuid)!;
        world.step();
        entity.components.set(BAR_COMPONENT, { y: 'added bar' });
        world.step();
        entity.components.set(FOO_COMPONENT, { x: 123 });
        world.step();
        entity.components.delete(FOO_COMPONENT);
        world.step();
        entity.components.delete(BAR_COMPONENT);
        world.step();

        expect(barData).toEqual(['added bar', 'changed by foo', 'changed by foo']);
        expect(fooBarData).toEqual([[123, 'changed by foo']])
    });

    it('removes entities', () => {
        const stepData: [string, number][] = [];

        const testSystem = new System({
            name: 'TestSystem',
            args: [BAR_COMPONENT, FOO_COMPONENT] as const,
            step: ({ y }, foo) => {
                foo.x += 1;
                stepData.push([y, foo.x]);
            }
        });

        world.entities.set('e1 uuid', new Entity()
            .addComponent(BAR_COMPONENT, { y: 'e1' })
            .addComponent(FOO_COMPONENT, { x: 0 }));
        world.entities.set(v4(), new Entity()
            .addComponent(BAR_COMPONENT, { y: 'e2' })
            .addComponent(FOO_COMPONENT, { x: 0 }));

        world.addSystem(testSystem);
        world.step();
        const e1 = world.entities.get('e1 uuid');
        const entity = new Entity(e1?.name, e1?.components);
        expect(entity).toBeDefined();
        world.entities.delete('e1 uuid');
        world.step();
        world.entities.set(v4(), entity!);
        world.step();

        expect(stepData).toEqual([
            ['e1', 1],
            ['e2', 1],
            // e1 removed
            ['e2', 2],
            // e1 added back in
            ['e2', 3],
            ['e1', 2]
        ]);
    });

    it('provides a singleton entity', () => {
        const stepData: string[] = [];

        const testSystem = new System({
            name: 'TestSystem',
            args: [BAR_COMPONENT] as const,
            step: ({ y }) => {
                stepData.push(y);
            }
        });

        world.singletonEntity.components.set(BAR_COMPONENT, { y: 'singleton' });
        world.addSystem(testSystem);
        world.step();

        expect(stepData).toEqual(['singleton']);
    });

    it('does not permit the singleton entity to be removed', () => {
        expect(() => world.entities.delete('singleton'))
            .toThrowError('Can not delete the singleton entity');
    });

    it('does not allow systems to have the same name', () => {
        const system1 = new System({
            name: 'TestSystem',
            args: [FOO_COMPONENT],
            step: () => { }
        });

        const system2 = new System({
            name: 'TestSystem',
            args: [FOO_COMPONENT],
            step: () => { }
        });

        world.addSystem(system1);

        expect(() => world.addSystem(system2))
            .toThrowError(`A system with name ${system2.name} already exists`);
    });

    it('does not allow resources to have the same name', () => {
        const resource1 = new Resource('TestResource');
        const resource2 = new Resource('TestResource');

        world.resources.set(resource1, 'foobar');
        expect(() => world.resources.set(resource2, 'foobar'))
            .toThrowError(`A resource with name ${resource2.name} already exists`);
    });

    it('catches component name conflicts when required by systems', () => {
        const component1 = new Component<string>('TestComponent');
        const component2 = new Component<string>('TestComponent');

        const testSystem = new System({
            name: 'TestSystem',
            args: [component1, component2] as const,
            step: () => { }
        });

        expect(() => world.addSystem(testSystem))
            .toThrowError(`A component with name ${component1.name} already exists`);
    });

    it('catches component name conflicts', () => {
        const component1 = new Component<string>('TestComponent');
        const component2 = new Component<string>('TestComponent');

        world.addComponent(component1);

        expect(() => world.addComponent(component2))
            .toThrowError(`A component with name ${component1.name} already exists`);
    });

    // Name conflicts are caught where components are REGISTERED (the two
    // specs above, and Serializer.addComponent, #88), not per entity
    // (#346): a per-entity check would only see a conflict both halves of
    // which sit on one entity, a subset of what registration already
    // rejects, at a cost on every component add and snapshot restore.

    it('provides systems with access to the entity handle', () => {
        const fooValues = new Set<number>();
        const testSystem = new System({
            name: 'TestSystem',
            args: [GetEntity, FOO_COMPONENT] as const,
            step: (entity) => {
                fooValues.add(entity.components.get(FOO_COMPONENT)!.x);
            }
        });

        world.entities.set(v4(), new Entity()
            .addComponent(FOO_COMPONENT, { x: 4 })
        );
        world.entities.set(v4(), new Entity()
            .addComponent(FOO_COMPONENT, { x: 7 })
        );

        world.addSystem(testSystem);
        world.step();

        expect(fooValues).toEqual(new Set([4, 7]));
    });

    it('resolves SetComponent(x) to a setter bound to x alone', () => {
        // The setter takes only the data: the component is fixed by the
        // arg, so a system cannot name some other component and write
        // past what it declared (review of #261).
        const testSystem = new System({
            name: 'TestSystem',
            args: [SetComponent(BAR_COMPONENT), FOO_COMPONENT] as const,
            step: (setBar, foo) => {
                setBar({ y: `foo was ${foo.x}` });
                // Never run: the two-argument form must not compile.
                const _wouldWriteTheWrongComponent = () => {
                    // @ts-expect-error a bound setter names no component.
                    setBar(FOO_COMPONENT, { x: 1 });
                };
            }
        });

        const uuid = v4();
        world.entities.set(uuid, new Entity()
            .addComponent(FOO_COMPONENT, { x: 4 }));

        world.addSystem(testSystem);
        world.step();

        expect(world.entities.get(uuid)!.components.get(BAR_COMPONENT))
            .toEqual({ y: 'foo was 4' });
        expect(world.entities.get(uuid)!.components.get(FOO_COMPONENT))
            .toEqual({ x: 4 });
    });

    it('provides access to components in the entity handle', () => {
        const barData: string[] = [];
        const testSystem = new System({
            name: 'TestSystem',
            args: [GetEntity, FOO_COMPONENT] as const,
            step: (entity) => {
                // Entity is known to have foo. Get bar from it too.
                const data = entity.components.get(BAR_COMPONENT);
                if (data) {
                    barData.push(data.y);
                }
            }
        });

        world.entities.set(v4(), new Entity()
            .addComponent(FOO_COMPONENT, { x: 7 })
            .addComponent(BAR_COMPONENT, { y: 'bar component data' })
        );

        world.addSystem(testSystem);
        world.step();

        expect(barData).toEqual(['bar component data']);
    });

    it('entity handle provides access to components added in the same step', () => {
        const barData: string[] = [];
        const addBarSystem = new System({
            name: 'AddBar',
            args: [GetEntity, FOO_COMPONENT] as const,
            step: (entity) => {
                entity.components.set(BAR_COMPONENT, { y: 'bar component data' });
            }
        });

        const testSystem = new System({
            name: 'TestSystem',
            args: [GetEntity, FOO_COMPONENT] as const,
            step: (entity) => {
                // Entity is known to have foo. Get bar from it too.
                const data = entity.components.get(BAR_COMPONENT);
                if (data) {
                    barData.push(data.y);
                }
            },
            after: [addBarSystem]
        });

        world.entities.set(v4(), new Entity()
            .addComponent(FOO_COMPONENT, { x: 7 })
        );

        world.addSystem(addBarSystem);
        world.addSystem(testSystem);
        world.step();

        expect(barData).toEqual(['bar component data']);
    });

    it('entity handle provides access to entities added in the same step', () => {
        const barData: string[] = [];
        const addEntitySystem = new System({
            name: 'AddEntity',
            args: [Entities, BAR_COMPONENT] as const,
            step: (entities) => {
                entities.set(v4(), new Entity()
                    .addComponent(FOO_COMPONENT, { x: 123 }));
            }
        });

        const testSystem = new System({
            name: 'TestSystem',
            args: [GetEntity, FOO_COMPONENT] as const,
            step: (entity) => {
                entity.components.set(BAR_COMPONENT, { y: 'bar component data' });
                entity.components.delete(FOO_COMPONENT);
                const data = entity.components.get(BAR_COMPONENT);
                if (data) {
                    barData.push(data.y);
                }
            },
            after: [addEntitySystem]
        });

        world.entities.set(v4(), new Entity()
            .addComponent(BAR_COMPONENT, { y: 'not the right bar' })
        );

        world.addSystem(addEntitySystem);
        world.addSystem(testSystem);
        world.step();

        expect(barData).toEqual(['bar component data']);
    });

    it('supports adding a component to an entity within a system', () => {
        const results: Array<[number, string]> = [];
        const fooSystem = new System({
            name: 'FooSystem',
            args: [GetEntity, FOO_COMPONENT] as const,
            step: (entity, foo) => {
                entity.components.set(BAR_COMPONENT, { y: 'added bar' });
                foo.x = 123;
            }
        });

        const reportSystem = new System({
            name: 'ReportSystem',
            args: [FOO_COMPONENT, BAR_COMPONENT] as const,
            step: (foo, bar) => {
                results.push([foo.x, bar.y]);
            },
            after: new Set([fooSystem])
        });

        world.entities.set(v4(), new Entity()
            .addComponent(FOO_COMPONENT, { x: 4 })
        );

        world.addSystem(fooSystem);
        world.addSystem(reportSystem);
        world.step();

        expect(results).toEqual([[123, 'added bar']]);
    });

    it('provides queries with access to the entity handle', () => {
        const names = new Set<string>();
        const testSystem = new System({
            name: 'TestSystem',
            args: [new Query([GetEntity]), FOO_COMPONENT] as const,
            step: (query) => {
                for (const [entity] of query) {
                    if (entity.name) {
                        names.add(entity.name);
                    }
                }
            }
        });

        world.entities.set(v4(), new Entity()
            .addComponent(FOO_COMPONENT, { x: 4 })
            .setName('entity 1')
        );
        world.entities.set(v4(), new Entity()
            .addComponent(BAR_COMPONENT, { y: 'hello' })
            .setName('entity 2')
        );

        world.addSystem(testSystem);
        world.step();

        expect(names).toEqual(new Set(['entity 1', 'entity 2', 'singleton']));
    });

    it('entity handle components are not part of a draft', () => {
        const testSystem = new System({
            name: 'TestSystem',
            args: [BAR_COMPONENT],
            step: (bar) => {
                bar.y = 'changed bar';
            }
        });

        const uuid = v4();
        world.entities.set(uuid, new Entity()
            .addComponent(BAR_COMPONENT, { y: 'not changed' }));

        const handle = world.entities.get(uuid)!;
        world.addSystem(testSystem);
        world.step();

        expect(handle.components.get(BAR_COMPONENT)?.y)
            .toEqual('changed bar');
    });

    it('supports mutable resources', () => {
        const MutableResource = new Resource<MutableObject>('MutableResource');

        const changeResourceSystem = new System({
            name: 'ChangeResourceSystem',
            args: [MutableResource],
            step: (mutableResource) => {
                mutableResource.val = 'changed';
            }
        });

        const resourceVal = new MutableObject('unchanged');
        world.resources.set(MutableResource, resourceVal);
        world.addSystem(changeResourceSystem);

        world.step();

        expect(resourceVal).toEqual(new MutableObject('changed'));
    });

    it('supports mutable components', () => {
        const changeComponentSystem = new System({
            name: 'ChangeComponentSystem',
            args: [MUTABLE_COMPONENT],
            step: (mutableComponent) => {
                mutableComponent.val = 'changed';
            }
        });

        const componentVal = new MutableObject('unchanged');
        world.entities.set('example uuid', new Entity()
            .addComponent(MUTABLE_COMPONENT, componentVal));

        world.addSystem(changeComponentSystem);

        world.step();

        expect(componentVal).toEqual(new MutableObject('changed'));
    });

    it('runs a delete system when an entity is removed', () => {
        const fooDeleted = new Set<number>();
        const barDeleted = new Set<string>();
        const deleteSystem = new System({
            name: 'barDeleted',
            events: [DeleteEvent],
            args: [BAR_COMPONENT, FOO_COMPONENT] as const,
            step: (bar, foo) => {
                barDeleted.add(bar.y);
                fooDeleted.add(foo.x);
            }
        });

        world.addSystem(deleteSystem);
        world.entities.set('entity1', new Entity()
            .addComponent(BAR_COMPONENT, { y: 'no foo' }));

        world.entities.set('entity2', new Entity()
            .addComponent(FOO_COMPONENT, { x: 123 })
            .addComponent(BAR_COMPONENT, { y: 'has foo' }));

        world.entities.set('entity3', new Entity()
            .addComponent(FOO_COMPONENT, { x: 321 }));

        world.step();
        world.step();

        world.entities.delete('entity1');
        world.entities.delete('entity2');
        world.entities.delete('entity3');
        world.step();

        expect(barDeleted).toEqual(new Set(['has foo']));
        expect(fooDeleted).toEqual(new Set([123]));
    });

    it('runs a delete system when an entity is removed by a system', () => {
        const fooDeleted = new Set<number>();
        const barDeleted = new Set<string>();
        const onDeleteSystem = new System({
            name: 'barDeleted',
            events: [DeleteEvent],
            args: [BAR_COMPONENT, FOO_COMPONENT] as const,
            step: (bar, foo) => {
                barDeleted.add(bar.y);
                fooDeleted.add(foo.x);
            }
        });

        const deleteBarEntities = new System({
            name: 'deleteBarEntities',
            args: [Entities, UUID, BAR_COMPONENT] as const,
            step: (entities, uuid) => {
                entities.delete(uuid);
            }
        });

        world.addSystem(onDeleteSystem);
        world.entities.set('entity1', new Entity()
            .addComponent(BAR_COMPONENT, { y: 'no foo' }));

        world.entities.set('entity2', new Entity()
            .addComponent(FOO_COMPONENT, { x: 123 })
            .addComponent(BAR_COMPONENT, { y: 'has foo' }));

        world.entities.set('entity3', new Entity()
            .addComponent(FOO_COMPONENT, { x: 321 }));

        world.step();
        world.step();

        world.addSystem(deleteBarEntities);
        world.step();

        expect(barDeleted).toEqual(new Set(['has foo']));
        expect(fooDeleted).toEqual(new Set([123]));
    });

    it('runs an add system when an entity is added', () => {
        let resultUuid: string | undefined;
        let resultEntity: Entity | undefined;
        const AddSystem = new System({
            name: 'AddSystem',
            events: [AddEvent],
            args: [UUID, GetEntity, AddEvent] as const,
            step(uuid, entity) {
                resultUuid = uuid;
                resultEntity = entity;
            }
        });

        world.addSystem(AddSystem);

        const entity = new Entity()
            .addComponent(FOO_COMPONENT, { x: 123 });

        world.step();
        expect(resultUuid).toBeUndefined();
        expect(resultEntity).toBeUndefined();

        const uuid = "some uuid";

        world.entities.set(uuid, entity);
        expect(resultUuid).toBeUndefined();
        expect(resultEntity).toBeUndefined();

        world.step();
        expect(resultUuid).toBe(uuid);
        expect(resultEntity).toBe(entity);

        const entity2 = new Entity()
            .addComponent(BAR_COMPONENT, { y: 'asdf' });

        world.entities.set(uuid, entity2);
        world.step();
        expect(resultUuid).toBe(uuid);
        expect(resultEntity).toBe(entity2);
    });

    it('runs the correct system if an entity\'s components are changed', () => {
        const foobars: [number, string][] = [];
        const fooBarSystem = new System({
            name: "FooBarSystem",
            args: [FOO_COMPONENT, BAR_COMPONENT] as const,
            step: (foo, bar) => {
                foobars.push([foo.x, bar.y]);
            }
        });

        world.addSystem(fooBarSystem);
        world.entities.set('e', new Entity()
            .addComponent(FOO_COMPONENT, { x: 123 })
            .addComponent(BAR_COMPONENT, { y: 'hello' }));

        const entity = world.entities.get('e')!;

        world.step();
        entity.components.delete(FOO_COMPONENT);
        world.step();
        entity.components.set(FOO_COMPONENT, { x: 456 });
        world.step();

        expect(foobars).toEqual([[123, 'hello'], [456, 'hello']]);
    });

    it('runs systems triggered by events on the next step', () => {
        const AddEvent = new EcsEvent<number>();

        const fooVals: number[] = [];
        const fooSystem = new System({
            name: 'fooSystem',
            events: [AddEvent],
            args: [AddEvent, FOO_COMPONENT] as const,
            step: (add, foo) => {
                foo.x += add;
            }
        });

        const reportSystem = new System({
            name: 'report',
            args: [FOO_COMPONENT],
            step: (foo) => {
                fooVals.push(foo.x);
            }
        });

        world.addSystem(fooSystem);
        world.addSystem(reportSystem);
        world.entities.set('e', new Entity()
            .addComponent(FOO_COMPONENT, { x: 100 }));

        world.step();
        world.emit(AddEvent, 5);
        world.step();
        world.step();
        world.emit(AddEvent, 7);
        world.step();
        world.emit(AddEvent, 9);

        expect(fooVals).toEqual([100, 105, 105, 112]);
    });

    it('allows systems to emit new events', () => {
        const AddEvent = new EcsEvent<number>();

        const fooVals: number[] = [];
        const fooSystem = new System({
            name: 'fooSystem',
            events: [AddEvent],
            args: [AddEvent, FOO_COMPONENT] as const,
            step: (add, foo) => {
                foo.x += add;
            }
        });

        const reportSystem = new System({
            name: 'report',
            args: [FOO_COMPONENT],
            step: (foo) => {
                fooVals.push(foo.x);
            }
        });

        const emitSystem = new System({
            name: 'emitEvent',
            args: [Emit, BAR_COMPONENT] as const,
            step: (emit) => {
                emit(AddEvent, 10);
            }
        });

        world.singletonEntity.components.set(BAR_COMPONENT, { y: '' });
        world.addSystem(fooSystem);
        world.addSystem(reportSystem);
        world.addSystem(emitSystem);
        world.entities.set('e', new Entity()
            .addComponent(FOO_COMPONENT, { x: 100 }));

        world.step();
        world.step();
        world.step();
        world.step();

        // How this works...
        // Step event starts:
        //   emitSystem emits the event to update foo <-------v-- These may be swapped
        //   reportSystem reports the current value of foo <--|
        // Add event starts:
        //   fooSystem adds to foo.
        expect(fooVals).toEqual([100, 110, 120, 130]);
    });

    it('runs systems triggered by emitNow immediately', () => {
        const AddEvent = new EcsEvent<number>();

        const fooVals: number[] = [];
        const fooSystem = new System({
            name: 'fooSystem',
            events: [AddEvent],
            args: [AddEvent, FOO_COMPONENT] as const,
            step: (add, foo) => {
                foo.x += add;
            }
        });

        const emitSystem = new System({
            name: 'emitEvent',
            args: [EmitNow, FOO_COMPONENT, Entities, UUID] as const,
            step: (emitNow, foo, entities, uuid) => {
                emitNow(AddEvent, 10);
                fooVals.push(foo.x);
                entities.delete(uuid);
            }
        });

        world.singletonEntity.components.set(BAR_COMPONENT, { y: '' });
        world.addSystem(fooSystem);
        world.addSystem(emitSystem);
        world.entities.set('e', new Entity()
            .addComponent(FOO_COMPONENT, { x: 100 }));

        world.step();
        expect(fooVals).toEqual([110]);
        expect(world.entities.get('e')).toBeUndefined();
    });


    it('allows a system to be triggered by multiple events', () => {
        const FooEvent = new EcsEvent<number>('FooEvent');
        const BarEvent = new EcsEvent<string>('BarEvent');

        const foos: number[] = [];
        const bars: string[] = [];

        const FooBarSystem = new System({
            name: 'FooBarSystem',
            events: [FooEvent, BarEvent],
            args: [Optional(FooEvent), Optional(BarEvent), SingletonComponent] as const,
            step(foo, bar) {
                if (foo) {
                    foos.push(foo);
                }
                if (bar) {
                    bars.push(bar);
                }
                if (!foo && !bar) {
                    throw new Error('Neither foo nor bar event was defined but system was still run');
                }
            }
        });

        world.addSystem(FooBarSystem);
        world.step();
        world.emit(FooEvent, 123);
        world.step();
        world.emit(BarEvent, 'Hello');
        world.step();
        world.emit(FooEvent, 456);
        world.emit(BarEvent, 'Bye');
        world.step();

        expect(foos).toEqual([123, 456]);
        expect(bars).toEqual(['Hello', 'Bye']);
    });

    it('allows replacing resources', () => {
        const bazes: string[][] = [];
        const getsBaz = new System({
            name: 'GetsBaz',
            args: [BAZ_RESOURCE, SingletonComponent] as const,
            step(baz) {
                bazes.push(baz.z);
            }
        });

        world.resources.set(BAZ_RESOURCE, { z: ['a', 'b'] });
        world.addSystem(getsBaz);
        world.step();

        world.resources.set(BAZ_RESOURCE, { z: ['c', 'd'] });
        world.step();

        expect(bazes).toEqual([
            ['a', 'b'],
            ['c', 'd'],
        ]);
    });

    it('allows event-triggered systems to access resources', () => {
        const bazes: string[][] = [];
        const GetBazEvent = new EcsEvent('GetBazEvent');
        const getsBaz = new System({
            name: 'GetsBaz',
            events: [GetBazEvent],
            args: [BAZ_RESOURCE, SingletonComponent] as const,
            step(baz) {
                bazes.push(baz.z);
            }
        });

        world.resources.set(BAZ_RESOURCE, { z: ['a', 'b'] });
        world.addSystem(getsBaz);
        world.emit(GetBazEvent, undefined);
        world.step();

        world.resources.set(BAZ_RESOURCE, { z: ['fdsa', 'asdf'] });
        world.step();

        world.resources.set(BAZ_RESOURCE, { z: ['c', 'd'] });
        world.emit(GetBazEvent, undefined);
        world.step();

        expect(bazes).toEqual([
            ['a', 'b'],
            ['c', 'd'],
        ]);
    });

    it('does not crash when an event references a non-existant entity', () => {
        const GetBazEvent = new EcsEvent('GetBazEvent');
        world.emit(GetBazEvent, undefined, ['non-existant entity uuid']);
        world.step();
    });

    it('allows getting the world as an argument', () => {
        let gotWorld: World | undefined;
        const getsWorld = new System({
            name: 'GetsWorld',
            args: [GetWorld] as const,
            step(world) {
                gotWorld = world;
            }
        });

        world.addSystem(getsWorld);
        world.step();
        expect(gotWorld).toEqual(world);
    });

    it('runs the correct systems when an entity\'s components change', () => {
        const systemsRun: Set<string>[] = [];
        const fooSystem = new System({
            name: 'FooSystem',
            args: [FOO_COMPONENT] as const,
            step: (foo) => {
                systemsRun[systemsRun.length - 1].add('FooSystem');
                foo.x++;
            }
        });

        const barSystem = new System({
            name: 'BarSystem',
            args: [BAR_COMPONENT] as const,
            step: (bar) => {
                systemsRun[systemsRun.length - 1].add('BarSystem');
                bar.y = bar.y + ' called';
            }
        });

        const fooBarSystem = new System({
            name: 'FooBarSystem',
            args: [FOO_COMPONENT, BAR_COMPONENT] as const,
            step: (foo, bar) => {
                systemsRun[systemsRun.length - 1].add('FooBarSystem');
                foo.x++;
                bar.y = bar.y + ' called';
            }
        });

        world.addSystem(fooSystem);
        world.addSystem(barSystem);
        world.addSystem(fooBarSystem);

        const entity = new Entity();
        world.entities.set('test entity', entity);

        systemsRun.push(new Set());
        world.step();

        entity.components.set(FOO_COMPONENT, { x: 123 });
        systemsRun.push(new Set());
        world.step();

        expect(entity.components.get(FOO_COMPONENT)!.x).toEqual(124);

        entity.components.delete(FOO_COMPONENT);
        entity.components.set(BAR_COMPONENT, { y: 'hello' });
        systemsRun.push(new Set());
        world.step();

        entity.components.set(FOO_COMPONENT, { x: 456 });
        systemsRun.push(new Set());
        world.step();

        expect(systemsRun).toEqual([
            new Set(),
            new Set(['FooSystem']),
            new Set(['BarSystem']),
            new Set(['FooSystem', 'BarSystem', 'FooBarSystem']),
        ]);
    });

    it('handles nested queries correctly', () => {
        const FooQuery = new Query([FOO_COMPONENT] as const);
        const foos: number[][] = [];

        const barSystem = new System({
            name: 'BarSystem',
            args: [FooQuery, BAR_COMPONENT] as const,
            step: (fooQuery) => {
                foos.push(fooQuery.map(([foo]) => foo.x));
            }
        });

        world.addSystem(barSystem);
        const e1 = new Entity()
            .addComponent(BAR_COMPONENT, { y: 'hi' });

        world.entities.set('e1', e1);

        world.step();

        const e2 = new Entity()
            .addComponent(FOO_COMPONENT, { x: 123 });
        world.entities.set('e2', e2);

        world.step();

        expect(foos).toEqual([[], [123]]);
    });

    it('handles replacing components correctly', () => {
        const bars: string[] = [];
        const barSystem = new System({
            name: 'BarSystem',
            args: [BAR_COMPONENT] as const,
            step: ({ y }) => {
                bars.push(y);
            }
        });

        world.addSystem(barSystem);
        const e1 = new Entity()
            .addComponent(BAR_COMPONENT, { y: 'hello' });

        world.entities.set('e1', e1);
        world.step();

        e1.components.set(BAR_COMPONENT, { y: 'bye' });

        world.step();

        expect(bars).toEqual(['hello', 'bye']);
    });

    it('removes a system from the world', () => {
        const foos: number[] = [];
        const bars: string[] = [];

        const fooSystem = new System({
            name: 'FooSystem',
            args: [FOO_COMPONENT] as const,
            step: (foo) => {
                foo.x += 1;
                foos.push(foo.x);
            }
        });

        const barSystem = new System({
            name: 'BarSystem',
            args: [BAR_COMPONENT] as const,
            step: (bar) => {
                bar.y = bar.y + ' asdf';
                bars.push(bar.y);
            }
        });

        const otherBarSystem = new System({
            name: 'BarSystem',
            args: [BAR_COMPONENT] as const,
            step: (bar) => {
                bar.y = bar.y + ' fdsa';
                bars.push(bar.y);
            }
        });

        world.addSystem(fooSystem);
        world.addSystem(barSystem);
        world.entities.set('e1', new Entity()
            .addComponent(FOO_COMPONENT, { x: 123 })
            .addComponent(BAR_COMPONENT, { y: 'asdf' }));

        world.step();

        world.removeSystem(barSystem);
        world.step();
        world.addSystem(otherBarSystem);
        world.step();
        world.removeSystem(barSystem);
        world.step();

        expect(foos).toEqual([124, 125, 126, 127]);
        expect(bars).toEqual(['asdf asdf', 'asdf asdf fdsa',
            'asdf asdf fdsa fdsa']);

        expect(() => {
            world.addSystem(barSystem)
        }).toThrowError(/A system with name/);
    });

    it('removes resources', () => {
        const dependsOnBaz = new System({
            name: 'DependsOnBaz',
            args: [BAZ_RESOURCE] as const,
            step() { }
        });

        world.resources.set(BAZ_RESOURCE, { z: [] });

        expect(world.resources.has(BAZ_RESOURCE)).toBeTrue();

        world.addSystem(dependsOnBaz);
        expect(() => {
            world.resources.delete(BAZ_RESOURCE);
        }).toThrowError(/Cannot remove resource/);

        world.removeSystem(dependsOnBaz);
        expect(world.resources.delete(BAZ_RESOURCE)).toBeTrue();
        expect(world.resources.has(BAZ_RESOURCE)).toBeFalse();
    });

    it('runs queries', () => {
        const fooQuery = new Query([FOO_COMPONENT] as const);
        const barQuery = new Query([BAR_COMPONENT] as const);
        const fooBarQuery = new Query([FOO_COMPONENT, BAR_COMPONENT] as const);

        let fooResults: QueryResults<typeof fooQuery>;
        let barResults: QueryResults<typeof barQuery>;
        let fooBarResults: QueryResults<typeof fooBarQuery>;

        const runQuerySystem = new System({
            name: 'RunQuerySystem',
            args: [RunQuery, SingletonComponent] as const,
            step(runQuery) {
                fooResults = runQuery(fooQuery);
                barResults = runQuery(barQuery);
                fooBarResults = runQuery(fooBarQuery);
            }
        });

        world.addSystem(runQuerySystem);

        world.entities.set('foo', new Entity()
            .addComponent(FOO_COMPONENT, { x: 123 }));

        world.entities.set('bar', new Entity()
            .addComponent(BAR_COMPONENT, { y: 'hello' }));

        world.entities.set('foobar', new Entity()
            .addComponent(FOO_COMPONENT, { x: 456 })
            .addComponent(BAR_COMPONENT, { y: 'bye' }));

        world.step();

        expect(fooResults!).toEqual([
            [{ x: 123 }],
            [{ x: 456 }],
        ]);

        expect(barResults!).toEqual([
            [{ y: 'hello' }],
            [{ y: 'bye' }],
        ]);

        expect(fooBarResults!).toEqual([
            [{ x: 456 }, { y: 'bye' }]
        ]);
    });

    it('runs queries on a single entity', () => {
        const fooQuery = new Query([FOO_COMPONENT] as const);

        let fooResultsOnFoo: QueryResults<typeof fooQuery>;
        let fooResultsOnBar: QueryResults<typeof fooQuery>;
        let fooResultsOnFooBar: QueryResults<typeof fooQuery>;
        let fooResultsOnMissing: QueryResults<typeof fooQuery>;

        const runQuerySystem = new System({
            name: 'RunQuerySystem',
            args: [RunQuery, SingletonComponent] as const,
            step(runQuery) {
                fooResultsOnFoo = runQuery(fooQuery, 'foo');
                fooResultsOnBar = runQuery(fooQuery, 'bar');
                fooResultsOnFooBar = runQuery(fooQuery, 'foobar');
                fooResultsOnMissing = runQuery(fooQuery, 'missing');
            }
        });

        world.addSystem(runQuerySystem);

        world.entities.set('foo', new Entity()
            .addComponent(FOO_COMPONENT, { x: 123 }));

        world.entities.set('bar', new Entity()
            .addComponent(BAR_COMPONENT, { y: 'hello' }));

        world.entities.set('foobar', new Entity()
            .addComponent(FOO_COMPONENT, { x: 456 })
            .addComponent(BAR_COMPONENT, { y: 'bye' }));

        world.step();

        expect(fooResultsOnFoo!).toEqual([[{ x: 123 }]]);
        expect(fooResultsOnBar!).toEqual([]);
        expect(fooResultsOnFooBar!).toEqual([[{ x: 456 }]]);
        expect(fooResultsOnMissing!).toEqual([]);
    });

    it('emits events that occur', () => {
        const addCallback = jasmine.createSpy('addCallback');
        world.events.get(AddEvent).subscribe(addCallback);

        world.entities.set('foo', new Entity()
            .addComponent(FOO_COMPONENT, { x: 123 }));

        world.entities.set('bar', new Entity()
            .addComponent(FOO_COMPONENT, { x: 123 }));

        expect(addCallback).toHaveBeenCalledTimes(2);
    });

    it('re-emits events that are sent into the world', () => {
        const TestEvent = new EcsEvent<string>('TestEvent');
        const testEventCallback = jasmine.createSpy('testEventCallback');
        world.events.get(TestEvent).subscribe(testEventCallback);

        world.emit(TestEvent, 'Hello');
        world.emit(TestEvent, 'world');

        const calls = testEventCallback.calls.all().map(c => c.args);
        expect(calls).toEqual([[
            { event: TestEvent, data: 'Hello', entities: undefined }
        ], [
            { event: TestEvent, data: 'world', entities: undefined }
        ]]);
    });

    it('events can be emitted to a mix of uuids and entities', () => {
        const TestEvent = new EcsEvent<string>('TestEvent');

        const reported: Set<number> = new Set();
        const ReportSystem = new System({
            name: 'ReportSystem',
            events: [TestEvent],
            args: [FOO_COMPONENT] as const,
            step(foo) {
                reported.add(foo.x);
            }
        });
        world.addSystem(ReportSystem);

        const e0 = new Entity().addComponent(FOO_COMPONENT, { x: 0 });
        const e1 = new Entity().addComponent(FOO_COMPONENT, { x: 1 });
        const e2 = new Entity().addComponent(FOO_COMPONENT, { x: 2 });

        world.entities.set('e0', e0);
        world.entities.set('e1', e1);
        world.entities.set('e2', e2);

        world.emit(TestEvent, 'foo', ['e0', e1]);
        world.step();
        expect(reported).toEqual(new Set([0, 1]));

    });

    it('removeAllPlugins() removes all non-base plugins', async () => {
        const stepData: string[] = [];
        const testSystem = new System({
            name: 'TestSystem',
            args: [BAR_COMPONENT],
            step: (bar) => {
                stepData.push(bar.y);
            }
        });
        const plugin: Plugin = {
            name: 'Test Plugin',
            build(world) {
                world.entities.set(v4(), new Entity()
                    .addComponent(BAR_COMPONENT, { y: 'plugin component' }));
                world.addSystem(testSystem);
            },
            remove(world) {
                world.removeSystem(testSystem);
            }
        };

        world.addPlugin(plugin);
        world.step();

        expect(stepData).toEqual(['plugin component']);

        await world.removeAllPlugins();
        expect(world.plugins).toEqual(world.basePlugins);

        world.step();
        // No additional data is added
        expect(stepData).toEqual(['plugin component']);
    });

    it('marks entities with their uuid', () => {
        world.entities.set('foo', new Entity());
        expect(world.entities.get('foo')?.uuid).toEqual('foo');
    });
});

describe('world plugin loading', () => {
    let world: World;
    beforeEach(() => {
        world = new World('plugin test');
    });

    // Collects unhandled promise rejections for the duration of `fn`.
    // Nested `addPlugin` calls are fire-and-forget (`Plugin.build` is
    // synchronous and can not await them), so a nested failure used to
    // surface only as an unhandled rejection, long after the outer
    // `addPlugin` had already resolved successfully.
    async function unhandledRejectionsDuring(fn: () => Promise<void>) {
        const rejections: unknown[] = [];
        const onUnhandled = (reason: unknown) => { rejections.push(reason); };
        process.on('unhandledRejection', onUnhandled);
        try {
            await fn();
            // Let node report any rejection that has no handler.
            await new Promise(resolve => setTimeout(resolve, 10));
        } finally {
            process.off('unhandledRejection', onUnhandled);
        }
        return rejections;
    }

    it('rejects when a nested plugin\'s build throws', async () => {
        const failing: Plugin = {
            name: 'FailingPlugin',
            build() {
                throw new Error('nested build failed');
            }
        };
        const outer: Plugin = {
            name: 'OuterPlugin',
            build(world) {
                // Not awaited. `build` is synchronous, so it can't be.
                world.addPlugin(failing);
            }
        };

        await expectAsync(world.addPlugin(outer))
            .toBeRejectedWithError(/nested build failed/);
    });

    it('rejects when a plugin nested two deep fails', async () => {
        const failing: Plugin = {
            name: 'FailingPlugin',
            build() {
                throw new Error('deeply nested build failed');
            }
        };
        const middle: Plugin = {
            name: 'MiddlePlugin',
            build(world) {
                world.addPlugin(failing);
            }
        };
        const outer: Plugin = {
            name: 'OuterPlugin',
            build(world) {
                world.addPlugin(middle);
            }
        };

        await expectAsync(world.addPlugin(outer))
            .toBeRejectedWithError(/deeply nested build failed/);
    });

    it('rejects when a nested plugin\'s async build rejects', async () => {
        const failing: Plugin = {
            name: 'FailingAsyncPlugin',
            async build() {
                await Promise.resolve();
                throw new Error('nested async build failed');
            }
        };
        const outer: Plugin = {
            name: 'OuterPlugin',
            build(world) {
                world.addPlugin(failing);
            }
        };

        await expectAsync(world.addPlugin(outer))
            .toBeRejectedWithError(/nested async build failed/);
    });

    it('rejects when a nested plugin\'s system is missing a resource', async () => {
        // The shipped bug: a scratch world was missing a resource needed by a
        // system that a nested plugin registers. `addSystem` threw, but the
        // outer `await world.addPlugin(...)` resolved anyway.
        const missingResource = new Resource<{ q: number }>('MissingResource');
        const needsResource = new System({
            name: 'NeedsMissingResource',
            args: [missingResource] as const,
            step: () => { },
        });
        const nested: Plugin = {
            name: 'NestedPlugin',
            build(world) {
                world.addSystem(needsResource);
            }
        };
        const outer: Plugin = {
            name: 'OuterPlugin',
            build(world) {
                world.addPlugin(nested);
            }
        };

        await expectAsync(world.addPlugin(outer))
            .toBeRejectedWithError(/MissingResource/);
    });

    it('reports a nested failure without an extra unhandled rejection',
        async () => {
            const failing: Plugin = {
                name: 'FailingPlugin',
                build() {
                    throw new Error('nested build failed');
                }
            };
            const outer: Plugin = {
                name: 'OuterPlugin',
                build(world) {
                    world.addPlugin(failing);
                }
            };

            const rejections = await unhandledRejectionsDuring(async () => {
                await expectAsync(world.addPlugin(outer)).toBeRejected();
            });

            expect(rejections).toEqual([]);
        });

    it('has every nested plugin\'s systems once it resolves', async () => {
        const stepData: string[] = [];
        const makeSystem = (name: string) => new System({
            name,
            args: [] as const,
            step: () => { stepData.push(name); },
        });

        // An async build defers the rest of its registration to a later
        // microtask, which is what used to race the caller's `step()`.
        const asyncLeaf: Plugin = {
            name: 'AsyncLeafPlugin',
            async build(world) {
                // A macrotask, so this can not resolve in the same microtask
                // drain as the outer `addPlugin`.
                await new Promise(resolve => setTimeout(resolve, 0));
                world.addSystem(makeSystem('asyncLeaf'));
            }
        };
        const nested: Plugin = {
            name: 'NestedPlugin',
            build(world) {
                world.addPlugin(asyncLeaf);
                world.addSystem(makeSystem('nested'));
            }
        };
        const outer: Plugin = {
            name: 'OuterPlugin',
            build(world) {
                world.addPlugin(nested);
                world.addSystem(makeSystem('outer'));
            }
        };

        await world.addPlugin(outer);
        world.step();

        expect(stepData).toContain('outer');
        expect(stepData).toContain('nested');
        expect(stepData).toContain('asyncLeaf');
        expect(world.plugins).toContain(asyncLeaf);
    });

    it('waits for a nested plugin that awaits its own nested plugin',
        async () => {
            const stepData: string[] = [];
            const leaf: Plugin = {
                name: 'LeafPlugin',
                async build(world) {
                    await new Promise(resolve => setTimeout(resolve, 0));
                    world.addSystem(new System({
                        name: 'LeafSystem',
                        args: [] as const,
                        step: () => { stepData.push('leaf'); },
                    }));
                }
            };
            // Awaits its nested plugin, like ShipController does.
            const middle: Plugin = {
                name: 'MiddlePlugin',
                async build(world) {
                    await world.addPlugin(leaf);
                }
            };
            const outer: Plugin = {
                name: 'OuterPlugin',
                build(world) {
                    world.addPlugin(middle);
                }
            };

            await world.addPlugin(outer);
            world.step();

            expect(stepData).toEqual(['leaf']);
        });

    it('does not deadlock on a cyclic plugin graph', async () => {
        const stepData: string[] = [];
        const a: Plugin = {
            name: 'PluginA',
            build(world) {
                world.addPlugin(b);
                world.addSystem(new System({
                    name: 'ASystem',
                    args: [] as const,
                    step: () => { stepData.push('a'); },
                }));
            }
        };
        const b: Plugin = {
            name: 'PluginB',
            build(world) {
                // Back edge to a plugin that is still building.
                world.addPlugin(a);
                world.addSystem(new System({
                    name: 'BSystem',
                    args: [] as const,
                    step: () => { stepData.push('b'); },
                }));
            }
        };

        await world.addPlugin(a);
        world.step();

        expect(stepData).toContain('a');
        expect(stepData).toContain('b');
    });

    it('waits for the other nested plugins when one of them fails',
        async () => {
            let slowFinished = false;
            const slow: Plugin = {
                name: 'SlowPlugin',
                async build() {
                    await new Promise(resolve => setTimeout(resolve, 5));
                    slowFinished = true;
                }
            };
            const failing: Plugin = {
                name: 'FailingPlugin',
                build() {
                    throw new Error('nested build failed');
                }
            };
            const outer: Plugin = {
                name: 'OuterPlugin',
                build(world) {
                    world.addPlugin(failing);
                    world.addPlugin(slow);
                }
            };

            await expectAsync(world.addPlugin(outer)).toBeRejected();
            // A failed load must not leave a plugin still building.
            expect(slowFinished).toBeTrue();
        });

    it('only builds a plugin once when added twice', async () => {
        let builds = 0;
        const plugin: Plugin = {
            name: 'CountedPlugin',
            build() { builds++; }
        };

        await world.addPlugin(plugin);
        await world.addPlugin(plugin);

        expect(builds).toEqual(1);
    });

    it('can remove a plugin that failed to build', async () => {
        const failing: Plugin = {
            name: 'FailingPlugin',
            build() {
                throw new Error('build failed');
            },
            remove() { }
        };

        await expectAsync(world.addPlugin(failing)).toBeRejected();
        await expectAsync(world.removePlugin(failing)).toBeResolvedTo(true);
        expect(world.plugins.has(failing)).toBeFalse();
    });

    it('rejects when re-adding a plugin that failed to build', async () => {
        const failing: Plugin = {
            name: 'FailingPlugin',
            build() {
                throw new Error('build failed');
            }
        };

        await expectAsync(world.addPlugin(failing))
            .toBeRejectedWithError(/build failed/);
        await expectAsync(world.addPlugin(failing))
            .toBeRejectedWithError(/build failed/);
    });

    // #43 / #156: system order is a function of the registered SET and
    // the declared edges: Kahn's sort with unconstrained pairs by name.
    // It used to tie-break by registration order (and before that by
    // the previous sorted output re-sorted with the new node appended,
    // so an unconstrained pair's order could depend on the sort history).
    describe('system order', () => {
        function system(name: string, edges: { before?: System[], after?: System[] } = {}) {
            return new System({
                name, args: [] as const, step: () => { },
                before: edges.before, after: edges.after,
            });
        }

        // The base plugins register systems too; look only at ours.
        const mine = new Set(['A', 'B', 'M', 'N', 'X']);
        const ours = (w: World) => w.systemNames.filter(name => mine.has(name));

        it('equals the name-ordered topological sort of the registration list', () => {
            const a = system('A');
            const x = system('X');
            const b = system('B');
            const n = system('N', { before: [x] });
            const m = system('M', { after: [n] });
            for (const s of [a, x, b, n, m]) {
                world.addSystem(s);
            }
            const expected = topologicalSortList([a, x, b, n, m], sortableNameOrder)
                .map(s => (s as System).name);
            expect(ours(world)).toEqual(expected);
            // N must precede X and M; everything else is by name.
            expect(ours(world)).toEqual(['A', 'B', 'N', 'M', 'X']);
        });

        it('does not depend on registration order, or on removal and re-adding', () => {
            const a = system('A');
            const x = system('X');
            const b = system('B');
            const n = system('N', { before: [x] });
            world.addSystem(a).addSystem(x).addSystem(b).addSystem(n);
            const once = ours(world);
            expect(once).toEqual(['A', 'B', 'N', 'X']);

            const other = new World('other');
            other.addSystem(n).addSystem(b).addSystem(x).addSystem(a);
            expect(ours(other)).toEqual(once);

            world.removeSystem(n);
            expect(ours(world)).toEqual(['A', 'B', 'X']);
            world.addSystem(n);
            expect(ours(world)).toEqual(once);
        });

        it('lazily sorts on step() and still rejects removing a resource used by an added system', () => {
            const R = new Resource<number>('LazySortResource');
            world.resources.set(R, 42);
            const order: string[] = [];
            const b = new System({
                name: 'B', args: [R, SingletonComponent] as const,
                step: () => { order.push('B'); },
            });
            const a = new System({
                name: 'A', args: [SingletonComponent] as const,
                step: () => { order.push('A'); },
                before: [b],
            });
            world.addSystem(b).addSystem(a);
            // Even before step() / systemNames triggers the sort, removing a
            // resource required by an added system must still be refused.
            expect(() => world.resources.delete(R)).toThrowError(
                /Cannot remove resource LazySortResource because B uses it/);
            world.step();
            expect(order).toEqual(['A', 'B']);
            world.removeSystem(b);
            expect(world.resources.delete(R)).toBeTrue();
        });
    });

    // #41: the order a per-entity system visits entities used to be the
    // order in which they GAINED the query's components (a member that
    // left and rejoined moved to the end), while snapshot restore rebuilt
    // it in world order — so a peer that rolled back visited entities in
    // a different order from one that ran straight through.
    describe('per-entity system order', () => {
        const VISIT_SYSTEM = new System({
            name: 'visit',
            args: [UUID, FOO_COMPONENT] as const,
            step: (uuid, foo) => {
                visited.push(uuid);
                foo.x++;
            },
        });
        let visited: string[] = [];
        beforeEach(() => {
            visited = [];
            world.addSystem(VISIT_SYSTEM);
        });

        it('is world insertion order, not component-gain order', () => {
            world.entities.set('a', new Entity().addComponent(FOO_COMPONENT, { x: 0 }));
            world.entities.set('b', new Entity().addComponent(FOO_COMPONENT, { x: 0 }));
            world.step();
            expect(visited).toEqual(['a', 'b']);

            // 'a' leaves the query and rejoins.
            const a = world.entities.get('a')!;
            a.components.delete(FOO_COMPONENT);
            a.components.set(FOO_COMPONENT, { x: 0 });
            visited = [];
            world.step();
            expect(visited).toEqual(['a', 'b']);
            expect([...world.entities.keys()]).toEqual(['singleton', 'a', 'b']);
        });

        it('follows a uuid that is deleted and re-inserted to the end', () => {
            world.entities.set('a', new Entity().addComponent(FOO_COMPONENT, { x: 0 }));
            world.entities.set('b', new Entity().addComponent(FOO_COMPONENT, { x: 0 }));
            world.entities.delete('a');
            world.entities.set('a', new Entity().addComponent(FOO_COMPONENT, { x: 0 }));
            world.step();
            expect(visited).toEqual(['b', 'a']);
            expect([...world.entities.keys()]).toEqual(['singleton', 'b', 'a']);
        });

        it('keeps a replaced entity in its uuid\'s position', () => {
            world.entities.set('a', new Entity().addComponent(FOO_COMPONENT, { x: 0 }));
            world.entities.set('b', new Entity().addComponent(FOO_COMPONENT, { x: 0 }));
            world.entities.set('a', new Entity().addComponent(FOO_COMPONENT, { x: 0 }));
            world.step();
            expect(visited).toEqual(['a', 'b']);
        });

        it('is stable through membership churn of many entities', () => {
            const uuids = ['e0', 'e1', 'e2', 'e3', 'e4', 'e5'];
            for (const uuid of uuids) {
                world.entities.set(uuid, new Entity().addComponent(FOO_COMPONENT, { x: 0 }));
            }
            world.step();
            // Churn in a scrambled order.
            for (const uuid of ['e4', 'e1', 'e5', 'e0']) {
                world.entities.get(uuid)!.components.delete(FOO_COMPONENT);
            }
            for (const uuid of ['e5', 'e0', 'e4', 'e1']) {
                world.entities.get(uuid)!.components.set(FOO_COMPONENT, { x: 0 });
            }
            visited = [];
            world.step();
            expect(visited).toEqual(uuids);
        });
    });
});
