import 'jasmine';
import { Position } from 'nova_ecs/datatypes/position';
import { MovementStateComponent } from 'nova_ecs/plugins/movement_plugin';
import { Serializer, SerializerResource } from 'nova_ecs/plugins/serializer_plugin';
import { World } from 'nova_ecs/world';
import { makeSystem } from '../nova_plugin/make_system.js';
import { ShieldComponent, WeaponsStateComponent } from '../nova_plugin/ship/index.js';
import { applySimulationFrame, movementSyncedSinceStep } from './apply_simulation_frame.js';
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
        const arrive = (sent: SimulationFrame) => receiver.receive(structuredClone(packer.pack(sent)));
        const same = () => {
            const shown = [plain, packed].map(world => [...world.entities].map(([uuid, entity]) =>
                [uuid, entity.name, [...entity.components].map(([{ name }, data]) => [name, data])]));
            expect(shown[1]).toEqual(shown[0]);
        };
        return {
            plain, packed, arrive, same,
            show(sent: SimulationFrame) {
                applySimulationFrame(structuredClone(sent), serializer, plain);
                const arrived = arrive(sent);
                applySimulationFrame(arrived, serializer, packed);
                same();
                return arrived;
            },
        };
    }

    it('show what the changes themselves do, whatever they are', () => {
        const { show, packed } = pages();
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
        expect(movementSyncedSinceStep.has('a')).toBeTrue();
        show(frame([
            ['a', { name: 'another', changed: [['WeaponsStateComponent', armed.slice(1)], ['Shield', full]], removed: ['Armor', 'no such'] }],
            ['b', { changed: [], removed: ['Shield', 'WeaponsStateComponent'] }],
        ]));
        expect(packed.entities.get('a')!.name).toBe('another');
        expect(packed.entities.get('b')!.components.has(ShieldComponent)).toBeFalse();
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
        const said = warn.calls.allArgs().map(String);
        expect(said.filter(text => text.includes('nobody')).length).toBe(1);
        expect(said.filter(text => text.includes('decode failed')).length).toBe(3);
    });

    it('can be applied later, after the table of strings has begun anew', () => {
        const { arrive, show, plain, packed, same } = pages();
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
            applySimulationFrame(one, serializer, plain);
            applySimulationFrame(arrived[i]!, serializer, packed);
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

    it('are none in a frame without changes', () => {
        const empty = frame([], ['a']);
        expect(new ChangesPacker().pack(empty)).toBe(empty);
    });
});
