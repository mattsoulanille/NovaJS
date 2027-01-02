import 'jasmine';
import { Position } from 'nova_ecs/datatypes/position';
import { MovementStateComponent } from 'nova_ecs/plugins/movement_plugin';
import { Serializer, SerializerResource } from 'nova_ecs/plugins/serializer_plugin';
import { Entity } from 'nova_ecs/entity';
import { World } from 'nova_ecs/world';
import { SYNTHETIC } from 'novaparse/synthetic/universe';
import { makeSystem } from '../nova_plugin/make_system.js';
import { ShieldComponent, ShipDataComponent, WeaponsStateComponent } from '../nova_plugin/ship/index.js';
import {
    applySimulationFrame, applySimulationFrameSliced, movementSyncedSinceStep,
    stageSimulationFrameGameData, syncedComponents, warnedUnsyncableEntities,
} from './apply_simulation_frame.js';
import { AsyncSimulationBridgeClient } from './async_simulation_bridge_client.js';
import { ChangesPacker, ChangesReceiver } from './packed_changes.js';
import { EntityDelta, SimulationFrame } from './simulation_frame.js';
import { makeSyntheticGameData } from './simulation_test_fixture.js';

const moving = (more = {}) => ({
    position: { x: 12.5, y: -3 }, velocity: { x: -0, y: 1e-12 }, rotation: { angle: 3 },
    turning: -1, turnBack: false, accelerating: 0.25, ...more,
});
const full = { current: 10.125, recharge: 2, max: 30, min: 0 };
const armed = [
    ['nova:128', { count: 2, firing: true, fireGroup: 'primary', reach: 400, lastFired: 1016.5 }],
    ['nova:131', { count: 1, firing: false, target: 'b', turreted: true, ammoOutfits: ['nova:140'] }],
];

describe('the packed changes of a frame', () => {
    let serializer: Serializer;
    beforeAll(async () => {
        const world = await makeSystem('nova:130', makeSyntheticGameData(), 'worker');
        serializer = world.resources.get(SerializerResource)!;
    }, 60_000);

    const frame = (changed: [string, EntityDelta][], added: string[] = []): SimulationFrame => ({
        added: added.map(uuid => [uuid, { name: uuid, components: [
            ['MovementState', moving()], ['Shield', full], ['WeaponsStateComponent', armed],
        ] }]),
        changed, removed: [], events: [],
    });
    const change = (...changed: [string, unknown][]): EntityDelta => ({ changed, removed: [] });

    /** One page that gets its frames as they are, and one that gets them packed. */
    function pages() {
        const packer = new ChangesPacker(), receiver = new ChangesReceiver();
        const plain = new World('plain'), packed = new World('packed');
        const arrive = (sent: SimulationFrame) => {
            const arrived = structuredClone(packer.pack(sent));
            expect(receiver.receive(arrived)).toBeTrue();
            return arrived;
        };
        // What is noted of each (apply_simulation_frame.ts) is the module's: one
        // world's notes would stand in for the other's.
        const notes = new Map([plain, packed].map(world => [world, {
            synced: new Map<string, Set<never>>(), moved: new Set<string>(), warned: new Set<string>(),
        }]));
        const apply = (world: World, frame: SimulationFrame) => {
            const { synced, moved, warned } = notes.get(world)!;
            const all = [[syncedComponents, synced], [movementSyncedSinceStep, moved],
                [warnedUnsyncableEntities, warned]] as [Set<unknown>, Set<unknown>][];
            const fill = (to: Set<unknown> | Map<unknown, unknown>, from: Iterable<unknown>) => {
                const entries = [...from];
                to.clear();
                for (const entry of entries) {
                    if (to instanceof Map) { to.set(...entry as [unknown, unknown]); } else { to.add(entry); }
                }
            };
            for (const [module, own] of all) { fill(module, own); }
            applySimulationFrame(frame, serializer, world);
            for (const [module, own] of all) { fill(own, module); }
        };
        const same = () => {
            const shown = [plain, packed].map(world => [...world.entities].map(([uuid, entity]) =>
                [uuid, entity.name, [...entity.components].map(([{ name }, data]) => [name, data])]));
            expect(shown[1]).toEqual(shown[0]);
            const noted = [plain, packed].map(world => {
                const { synced, moved, warned } = notes.get(world)!;
                return [[...synced].map(([uuid, components]) => [uuid, [...components].map(({ name }: { name: string }) => name)]),
                    [...moved], [...warned]];
            });
            expect(noted[1]).toEqual(noted[0]);
            notes.get(plain)!.moved.clear();
            notes.get(packed)!.moved.clear();
        };
        return {
            plain, packed, arrive, same, apply, notes,
            show(sent: SimulationFrame) {
                apply(plain, structuredClone(sent));
                const arrived = arrive(sent);
                apply(packed, arrived);
                same();
                return arrived;
            },
        };
    }

    it('show what the changes themselves do, whatever they are', () => {
        const { show, packed, notes } = pages();
        show(frame([], ['a', 'b']));
        for (const turnTo of [undefined, null, 'b', { angle: -1 }]) {
            for (const more of [{}, { targetSpeed: 0 }, { teleportCount: 3 }, { targetSpeed: 90.5, teleportCount: 1 }]) {
                const arrived = show(frame([
                    ['a', change(['MovementState', moving({ ...(turnTo === undefined ? {} : { turnTo }), ...more, turnBack: true })], ['Shield', { ...full, current: 9 }])],
                    ['b', change(['Armor', full], ['MovementState', moving(more)])],
                ]));
                expect(arrived.changed).toEqual([]);
                expect(arrived.packedChanges!.others).toEqual([]);
            }
        }
        // A stat that came by itself is the frame's to take away again.
        expect([...notes.get(packed)!.synced.get('b')!].map(({ name }: { name: string }) => name)).toContain('Armor');
        show(frame([
            ['a', { name: 'another', changed: [['WeaponsStateComponent', armed.slice(1)], ['Shield', full]], removed: ['Armor', 'no such'] }],
            ['b', { changed: [], removed: ['Shield', 'WeaponsStateComponent'] }],
        ]));
        expect(packed.entities.get('a')!.name).toBe('another');
        expect(packed.entities.get('b')!.components.has(ShieldComponent)).toBeFalse();
        // One that had none of it before, and whose movement is taken away again.
        show({ ...frame([]), added: [['bare', { name: 'bare', components: [] }]] });
        show(frame([['bare', change(['MovementState', moving()], ['Shield', full])]]));
        expect(packed.entities.get('bare')!.components.has(MovementStateComponent)).toBeTrue();
        show({ ...frame([]), added: [['bare', { name: 'bare', components: [] }]] });
        expect(packed.entities.get('bare')!.components.size).toBe(0);
        // None of these has a place among the numbers.
        show(frame([['a', change(['TargetComponent', { target: 'b' }], ['no such', 1], ['Shield', full])]]));
    });

    it('skip what is not there, and what the codecs refuse, as the changes themselves do', () => {
        const { show } = pages();
        const warn = spyOn(console, 'warn');
        show(frame([], ['skips']));
        show(frame([
            ['nobody', { name: 'x', changed: [['MovementState', moving({ turnTo: 'skips', targetSpeed: 1 })], ['Shield', full], ['WeaponsStateComponent', armed]], removed: ['Armor'] }],
            ['skips', change(['Shield', { current: 1 }], ['WeaponsStateComponent', [['nova:128', { count: 'two' }]]], ['MovementState', { position: { x: 1 } }], ['Armor', full])],
        ]));
        // (Each page says so.)
        const said = warn.calls.allArgs().map(String);
        expect(said.filter(text => text.includes('nobody')).length).toBe(2);
        expect(said.filter(text => text.includes('decode failed')).length).toBe(6);
    });

    it('can be applied later, after the table of strings has begun anew', () => {
        const { arrive, show, apply, plain, packed, same } = pages();
        show(frame([], ['a', 'b']));
        const sent = [frame([['a', change(['MovementState', moving({ turnTo: 'early' })])]])];
        const arrived = [arrive(sent[0]!)];
        // (As many others as it takes, which are on no page.)
        spyOn(console, 'warn');
        const crowd = frame(Array.from({ length: 5000 }, (_, i) => [`other ${i}`, change(['Shield', full])]));
        expect(arrive(crowd).packedChanges!.fresh).toBeUndefined();
        sent.push(frame([['b', change(['MovementState', moving({ turnTo: 'late' })], ['Armor', full])]]));
        arrived.push(arrive(sent[1]!));
        expect(arrived[1]!.packedChanges!.fresh).toBeTrue();
        expect(arrived[1]!.packedChanges!.strings.length).toBe(3);
        sent.push(frame([['a', change(['Armor', full])], ['b', change(['Shield', full])]]));
        arrived.push(arrive(sent[2]!));
        for (const [i, one] of sent.entries()) {
            apply(plain, one);
            apply(packed, arrived[i]!);
            same();
        }
        expect(packed.entities.get('a')!.components.get(MovementStateComponent)!.turnTo).toBe('early');
    });

    it('leave alone what somebody kept of the frame before', () => {
        const { show, packed } = pages();
        show(frame([], ['a']));
        show(frame([['a', change(['MovementState', moving()], ['Shield', full], ['WeaponsStateComponent', armed])]]));
        const { components } = packed.entities.get('a')!;
        const { position } = components.get(MovementStateComponent)!;
        const shield = components.get(ShieldComponent)!, weapons = components.get(WeaponsStateComponent)!;
        const kept = structuredClone([...weapons]);
        show(frame([['a', change(['MovementState', moving({ position: { x: 1, y: 2 } })], ['Shield', { ...full, current: 1 }], ['WeaponsStateComponent', []])]]));
        expect(position).toEqual(new Position(12.5, -3));
        expect(shield.current).toBe(10.125);
        expect([...weapons]).toEqual(kept);
        expect(components.get(ShieldComponent)!.current).toBe(1);
    });

    it('are refused if the frame before them is missing, and taken twice without harm', () => {
        const packer = new ChangesPacker(), receiver = new ChangesReceiver();
        const sent = (uuid: string) => structuredClone(packer.pack(frame([[uuid, change(['Shield', full])]])));
        const first = sent('a'), again = structuredClone(first);
        expect(receiver.receive(first)).toBeTrue();
        const second = sent('b');
        expect(second.packedChanges!.before).toBe(2);
        for (const _ of [1, 2]) {
            expect(receiver.receive(second)).toBeTrue();
            expect(second.packedChanges!.strings).toEqual(['a', 'Shield', 'b']);
        }
        sent('lost');
        const third = sent('c');
        for (const _ of [1, 2]) {
            expect(receiver.receive(third)).toBeFalse();
            expect(third.packedChanges!.strings).toEqual(['c']);
        }
        // (No new name in it, and still not to be read: who knows what the table is.)
        expect(receiver.receive(sent('a'))).toBeFalse();
        packer.beginAnew();
        const fresh = sent('a');
        expect(receiver.receive(fresh)).toBeTrue();
        expect(fresh.packedChanges!.strings).toEqual(['a', 'Shield']);
        const next = sent('d');
        expect(receiver.receive(next)).toBeTrue();
        expect(next.packedChanges!.strings).toEqual(['a', 'Shield', 'd']);
        expect(again.packedChanges!.fresh).toBeTrue();
    });

    describe('through the client', () => {
        const SHIP = SYNTHETIC.ships.warden;
        /** A worker with these frames to give, each as its world is then. */
        function page(frames: SimulationFrame[], whole?: SimulationFrame) {
            const packer = new ChangesPacker();
            const next = () => structuredClone(packer.pack(frames.shift()!));
            const host = {
                snapshot: async () => next(),
                stepAndSnapshot: async () => ({ hostMs: 1, frame: next() }),
                completeSnapshot: whole && (async () => {
                    packer.beginAnew();
                    return structuredClone(whole);
                }),
            };
            const client = new AsyncSimulationBridgeClient(host as never, serializer);
            return { lose: next, client };
        }
        beforeEach(() => {
            syncedComponents.clear();
            movementSyncedSinceStep.clear();
        });

        it('are read from a snapshot and from a step', async () => {
            const { client } = page([frame([], ['a', 'b']),
                frame([['a', change(['Shield', { ...full, current: 1 }])]]),
                frame([['b', change(['Shield', { ...full, current: 2 }])], ['a', change(['Shield', { ...full, current: 3 }])]]),
                frame([['a', change(['Shield', { ...full, current: 4 }])]])]);
            const world = new World('page');
            for (const take of ['snapshot', 'step', 'snapshot', 'step']) {
                applySimulationFrame(take === 'snapshot' ? await client.snapshot()
                    : (await client.stepAndSnapshot()).frame, serializer, world);
            }
            const shield = (uuid: string) => world.entities.get(uuid)!.components.get(ShieldComponent)!.current;
            expect([shield('a'), shield('b')]).toEqual([4, 2]);
        });

        it('have their game data loaded, and are applied in slices', async () => {
            const gameData = makeSyntheticGameData();
            await gameData.ids;
            const { client } = page([frame([], ['a']),
                frame([['a', change(['ShipData', { id: SHIP }], ['Shield', { ...full, current: 5 }])]])]);
            const world = new World('page');
            const budget = { yieldIfOver: async () => undefined } as never;
            await applySimulationFrameSliced(await client.snapshot(), serializer, world, budget);
            const arrived = await client.snapshot();
            expect(arrived.packedChanges).toBeDefined();
            expect(gameData.data.Ship.getCached(SHIP)).toBeUndefined();
            await stageSimulationFrameGameData(gameData, arrived);
            expect(gameData.data.Ship.getCached(SHIP)?.id).toBe(SHIP);
            await applySimulationFrameSliced(arrived, serializer, world, budget);
            expect(world.entities.get('a')!.components.get(ShieldComponent)!.current).toBe(5);
            expect(world.entities.get('a')!.components.has(ShipDataComponent)).toBeTrue();
        });

        it('show every ship as it is, in place of a frame that does not follow on the one before', async () => {
            const said = spyOn(console, 'error');
            const event = (data: string) => [data, {}] as never;
            const shields = (of: number) => ({ ...full, current: of });
            const after = frame([['a', change(['Shield', shields(7)])]]);
            const { client, lose } = page([
                frame([], ['a', 'b', 'gone']),
                frame([['a', change(['Shield', shields(1)])]]),
                // Lost: c comes, gone goes.
                { ...frame([['b', change(['Shield', shields(2)])]], ['c']), removed: ['gone'] },
                { ...frame([['c', change(['Shield', shields(3)])]]), events: [event('refused')] },
                after,
            ], { ...frame([], ['a', 'b', 'c']), complete: true, events: [event('whole')] });
            const world = new World('page');
            world.entities.set('shown only here', new Entity());
            const take = async () => {
                const arrived = (await client.stepAndSnapshot()).frame;
                applySimulationFrame(arrived, serializer, world);
                return arrived;
            };
            await take();
            await take();
            lose();
            const arrived = await take();
            expect(said).toHaveBeenCalledTimes(1);
            expect(arrived.events).toEqual([event('refused'), event('whole')]);
            expect(arrived.packedChanges).toBeUndefined();
            expect([...world.entities.keys()].filter(uuid => uuid !== 'singleton').sort())
                .toEqual(['a', 'b', 'c', 'shown only here']);
            expect(syncedComponents.has('gone')).toBeFalse();
            await take();
            expect(said).toHaveBeenCalledTimes(1);
            expect(world.entities.get('a')!.components.get(ShieldComponent)!.current).toBe(7);
            expect(world.entities.get('c')!.components.get(ShieldComponent)!.current).toBe(full.current);
        });

        it('are never applied if there is nobody to ask for a complete one', async () => {
            spyOn(console, 'error');
            const { client, lose } = page(['a', 'b', 'c'].map(uuid => frame([[uuid, change(['Shield', full])]])));
            await client.snapshot();
            lose();
            await expectAsync(client.snapshot()).toBeRejectedWithError(/no complete frame/);
        });
    });

    it('are none in a frame without changes', () => {
        const empty = frame([], ['a']);
        expect(new ChangesPacker().pack(empty)).toBe(empty);
    });
});
