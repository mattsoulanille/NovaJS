import 'jasmine';
import * as t from 'io-ts';
import { isLeft, isRight } from 'fp-ts/lib/Either.js';
import { Entity } from 'nova_ecs/entity';
import { resetWarnThrottle } from '../common/log_throttle.js';
import { MockCommunicator } from 'nova_ecs/plugins/mock_communicator';
import { CommunicatorResource, MultiplayerData, MultiplayerDataType } from 'nova_ecs/plugins/multiplayer_plugin';
import { SerializerPlugin, SerializerResource } from 'nova_ecs/plugins/serializer_plugin';
import { World } from 'nova_ecs/world';
import { Component } from 'nova_ecs/component';
import {
    ActiveMissionType, MissionsComponent, ControlledByComponent, ControlledByType,
    ShipControlStateComponent,
} from '../nova_plugin/player/index.js';
import {
    applyInputRecords, InputRecordType, InputRefusal, InputRefusalResource,
    SimulationInput, SimulationInputType,
} from './simulation_input.js';
import { TimeResource } from 'nova_ecs/plugins/time_plugin';
import { NpcComponent, NpcState } from '../nova_plugin/npc/index.js';
import {
    CarriedClockComponent, CarriedClockType,
} from '../nova_plugin/pilot/index.js';

/**
 * ============================================================================
 * Hostile input records
 * ============================================================================
 *
 * The relay stamps a record's peerId with the socket it came from, but
 * the PAYLOAD is the sender's: without authorisation, any peer's record
 * could delete or replace any other peer's ship (removePeer / removeEntity
 * / addEntity on an existing uuid) — deterministically, on every peer,
 * and permanently, since the record is logged and served to every joiner.
 * These specs pin the ownership rule (see simulation_input.ts).
 */

const Foo = new Component<{ x: number }>('Foo');

function makeWorld({ communicator = true } = {}) {
    const world = new World('input auth');
    world.addPlugin(SerializerPlugin);
    const serializer = world.resources.get(SerializerResource)!;
    serializer.addComponent(Foo, t.type({ x: t.number }));
    serializer.addComponent(ControlledByComponent, ControlledByType);
    serializer.addComponent(MultiplayerData, MultiplayerDataType);
    if (communicator) {
        world.resources.set(CommunicatorResource, new MockCommunicator('a'));
    }
    const victim = new Entity('victim ship')
        .addComponent(Foo, { x: 1 })
        .addComponent(ControlledByComponent, { peerId: 'b' })
        .addComponent(MultiplayerData, { owner: 'b' });
    world.entities.set('victim', victim);
    const own = new Entity('own ship')
        .addComponent(Foo, { x: 2 })
        .addComponent(ControlledByComponent, { peerId: 'a' })
        .addComponent(MultiplayerData, { owner: 'a' });
    world.entities.set('own', own);
    const escort = new Entity('escort of b')
        .addComponent(Foo, { x: 3 })
        .addComponent(MultiplayerData, { owner: 'b' });
    world.entities.set('escort', escort);
    return { world, serializer };
}

function apply(world: World, peerId: string | undefined,
    inputs: SimulationInput[]) {
    applyInputRecords(world, [{ peerId, tick: 1, inputs }]);
}

describe('input record authorisation', () => {
    it('removePeer is server-authored: a peer\'s record cannot carry it', () => {
        const { world } = makeWorld();
        apply(world, 'a', [{ kind: 'removePeer', peerId: 'b' }]);
        expect(world.entities.has('victim')).toBeTrue();
        // The relay's own record does what it says.
        apply(world, 'server', [{ kind: 'removePeer', peerId: 'b' }]);
        expect(world.entities.has('victim')).toBeFalse();
        expect(world.entities.has('own')).toBeTrue();
    });

    it('removePeer removes the peer\'s player ship and DISOWNS the rest of what it owned (#354)', () => {
        const { world } = makeWorld();
        apply(world, 'server', [{ kind: 'removePeer', peerId: 'b' }]);
        // b's player ship goes; the ship it merely owned (no escort
        // marker: a mission ship, a spawned NPC) stays, nobody's — the
        // maintainer's ruling. peer_departure_test.ts has the full
        // inventory, escorts and fighters included.
        expect(world.entities.has('victim')).toBeFalse();
        expect(world.entities.has('escort')).toBeTrue();
        expect(world.entities.get('escort')!.components.has(MultiplayerData))
            .toBeFalse();
        expect(world.entities.has('own')).toBeTrue();
        expect(world.entities.get('own')!.components.get(MultiplayerData))
            .toEqual({ owner: 'a' });
    });

    it('reports a refused insertion to the world\'s InputRefusalResource, with its record (#354)', () => {
        const { world, serializer } = makeWorld();
        const refusals: InputRefusal[] = [];
        world.resources.set(InputRefusalResource, refusal => refusals.push(refusal));
        applyInputRecords(world, [{
            peerId: 'a', tick: 7, seq: 3, inputs: [{
                kind: 'addEntity', uuid: 'decoy',
                entity: serializer.encode(new Entity('decoy')
                    .addComponent(MultiplayerData, { owner: 'b' })),
            }, {
                kind: 'addEntity', uuid: 'mine',
                entity: serializer.encode(new Entity('mine')
                    .addComponent(MultiplayerData, { owner: 'a' })),
            }],
        }]);
        expect(refusals).toEqual([{
            peerId: 'a', tick: 7, seq: 3, uuid: 'decoy', input: 'addEntity',
            reason: 'declares owner b',
        }]);
        expect(world.entities.has('mine')).toBeTrue();
        // A world without the resource (every peer's) drops alike, silently.
        const plain = makeWorld();
        apply(plain.world, 'a', [{
            kind: 'addEntity', uuid: 'decoy',
            entity: plain.serializer.encode(new Entity('decoy')
                .addComponent(MultiplayerData, { owner: 'b' })),
        }]);
        expect(plain.world.entities.has('decoy')).toBeFalse();
    });

    it('a world with no communicator still trusts the server\'s uuid '
        + '(the archive sim, offline log replay)', () => {
            const { world } = makeWorld({ communicator: false });
            apply(world, 'a', [{ kind: 'removePeer', peerId: 'b' }]);
            expect(world.entities.has('victim')).toBeTrue();
            apply(world, 'server', [{ kind: 'removePeer', peerId: 'b' }]);
            expect(world.entities.has('victim')).toBeFalse();
        });

    it('removeEntity needs ownership of the target', () => {
        const { world } = makeWorld();
        apply(world, 'a', [{ kind: 'removeEntity', uuid: 'victim' }]);
        apply(world, 'a', [{ kind: 'removeEntity', uuid: 'escort' }]);
        expect(world.entities.has('victim')).toBeTrue();
        expect(world.entities.has('escort')).toBeTrue();
        // Own ship: fine (docking pulls the player's ship out this way).
        apply(world, 'a', [{ kind: 'removeEntity', uuid: 'own' }]);
        expect(world.entities.has('own')).toBeFalse();
        // The owner of an escort (MultiplayerData.owner) may remove it.
        apply(world, 'b', [{ kind: 'removeEntity', uuid: 'escort' }]);
        expect(world.entities.has('escort')).toBeFalse();
    });

    it('addEntity may not overwrite another peer\'s uuid', () => {
        const { world, serializer } = makeWorld();
        const hijacked = new Entity('hijacked')
            .addComponent(Foo, { x: 99 })
            .addComponent(ControlledByComponent, { peerId: 'a' });
        apply(world, 'a', [{
            kind: 'addEntity', uuid: 'victim',
            entity: serializer.encode(hijacked),
        }]);
        expect(world.entities.get('victim')!.components.get(Foo))
            .toEqual({ x: 1 });
        expect(world.entities.get('victim')!.components
            .get(ControlledByComponent)).toEqual({ peerId: 'b' });
    });

    it('a fresh addEntity may not declare another peer as controller or owner',
        () => {
            const { world, serializer } = makeWorld();
            // A second hull answering to b's controls: findControlledEntity
            // takes the first match, so b's steering could land here.
            apply(world, 'a', [{
                kind: 'addEntity', uuid: 'decoy',
                entity: serializer.encode(new Entity('decoy')
                    .addComponent(ControlledByComponent, { peerId: 'b' })),
            }]);
            apply(world, 'a', [{
                kind: 'addEntity', uuid: 'decoy2',
                entity: serializer.encode(new Entity('decoy')
                    .addComponent(MultiplayerData, { owner: 'b' })),
            }]);
            expect(world.entities.has('decoy')).toBeFalse();
            expect(world.entities.has('decoy2')).toBeFalse();
            // Its own, and an unowned (NPC-style) hull: fine.
            apply(world, 'a', [{
                kind: 'addEntity', uuid: 'mine',
                entity: serializer.encode(new Entity('mine')
                    .addComponent(ControlledByComponent, { peerId: 'a' })
                    .addComponent(MultiplayerData, { owner: 'a' })),
            }, {
                kind: 'addEntity', uuid: 'npc',
                entity: serializer.encode(new Entity('npc')
                    .addComponent(Foo, { x: 5 })),
            }]);
            expect(world.entities.has('mine')).toBeTrue();
            expect(world.entities.has('npc')).toBeTrue();
        });

    it('the owner may replace its own entity (the relaunch path)', () => {
        const { world, serializer } = makeWorld();
        apply(world, 'a', [{
            kind: 'addEntity', uuid: 'own',
            entity: serializer.encode(new Entity('refit')
                .addComponent(Foo, { x: 42 })
                .addComponent(ControlledByComponent, { peerId: 'a' })),
        }]);
        expect(world.entities.get('own')!.components.get(Foo))
            .toEqual({ x: 42 });
    });

    it('no peer-authored input may name the singleton', () => {
        const { world, serializer } = makeWorld();
        apply(world, 'a', [
            { kind: 'removeEntity', uuid: 'singleton' },
            {
                kind: 'addEntity', uuid: 'singleton',
                entity: serializer.encode(new Entity('fake singleton')),
            },
        ]);
        expect(world.entities.has('singleton')).toBeTrue();
        expect(world.singletonEntity.name).toBe('singleton');
    });

    it('local play (no peerId) is unrestricted', () => {
        const { world } = makeWorld({ communicator: false });
        apply(world, undefined, [{ kind: 'removeEntity', uuid: 'victim' }]);
        expect(world.entities.has('victim')).toBeFalse();
    });

    it('a mission ship the peer may not insert is dropped from the batch; '
        + 'the rest of the acceptance applies', () => {
            const { world, serializer } = makeWorld();
            world.entities.get('own')!.components
                .set(MissionsComponent, new Map());
            apply(world, 'a', [{
                kind: 'acceptMission',
                accepted: {
                    missionId: 'nova:134',
                    mission: ActiveMissionType.encode({
                        id: 'nova:134', acceptedDay: 0, acceptedAt: 'nova:128',
                        travelPlanet: null, returnPlanet: null,
                        cargoType: -1, cargoQty: 0, cargoLoaded: false,
                        travelDone: false, deadlineDay: null,
                    }),
                    ships: [
                        // b's ship, under a copy answering to a.
                        {
                            uuid: 'victim',
                            entity: serializer.encode(new Entity('x')
                                .addComponent(ControlledByComponent, { peerId: 'a' })),
                        },
                        { uuid: 'fresh', entity: serializer.encode(new Entity('y')) },
                    ],
                },
            }]);
            expect(world.entities.get('victim')!.components.get(Foo))
                .toEqual({ x: 1 });
            expect(world.entities.has('fresh')).toBeTrue();
            expect(world.entities.get('own')!.components
                .get(MissionsComponent)!.has('nova:134')).toBeTrue();
        });
});

describe('malformed inputs', () => {
    it('one throwing input is dropped; the rest of the record applies', () => {
        const { world } = makeWorld();
        const bad = { kind: 'control', events: null } as unknown as SimulationInput;
        expect(() => apply(world, 'a', [
            bad,
            { kind: 'removeEntity', uuid: 'own' },
        ])).not.toThrow();
        expect(world.entities.has('own')).toBeFalse();
    });

    it('a flood of dropped inputs logs a bounded number of lines', () => {
        // A peer streaming records whose inputs are all rejected must
        // not make every world log a line per input at record rate: the
        // drop paths throttle per peer and kind (common/log_throttle.ts),
        // like the relay's. Each dropped input still drops.
        resetWarnThrottle();
        const warn = spyOn(console, 'warn');
        const { world } = makeWorld();
        const throwing = { kind: 'control', events: null } as unknown as SimulationInput;
        const records: Parameters<typeof applyInputRecords>[1] = [];
        for (let tick = 1; tick <= 500; tick++) {
            records.push({
                peerId: 'a', tick, inputs: [
                    throwing,
                    { kind: 'removeEntity', uuid: 'victim' } as SimulationInput,
                    { kind: 'removePeer', peerId: 'b' } as SimulationInput,
                ],
            });
        }
        expect(() => applyInputRecords(world, records)).not.toThrow();
        expect(world.entities.has('victim')).toBeTrue();
        // One line per (peer, kind) per second: three kinds, so three
        // lines, or up to six if the loop straddles a second boundary.
        expect(warn.calls.count()).toBeGreaterThanOrEqual(3);
        expect(warn.calls.count()).toBeLessThanOrEqual(6);
        const kinds = new Set(warn.calls.allArgs().map(([line]) =>
            /Dropping (\S+)/.exec(String(line))?.[1]));
        expect(kinds).toEqual(new Set(['control', 'removeEntity', 'removePeer']));
    });

    it('a control event the wire would refuse is dropped deterministically, '
        + 'not applied', () => {
            // The avro-wire e2e desync: an authoring client sent
            // state:'stop' (not false|'start'|'repeat'), applied it to its
            // own timeline, and had the record refused by the wire codec —
            // a self-inflicted desync the relay convicted. The apply path
            // runs the same predicate the wire does, as a pure function of
            // the payload, so a control input that survives anywhere
            // survives identically everywhere (and the authoring host
            // refuses its own before scheduling — simulation_bridge_host).
            const { world } = makeWorld();
            apply(world, 'a', [{
                kind: 'control',
                events: [
                    { action: 'accelerate', state: 'stop' } as never,
                    { action: 'firePrimary', state: 'start' },
                ],
            }]);
            const own = world.entities.get('own')!;
            const state = own.components.get(ShipControlStateComponent);
            expect(state?.get('accelerate')).toBeUndefined();
            expect(state?.get('firePrimary')).toBeUndefined();
        });

    it('a control input whose events are not an array is dropped, '
        + 'not thrown on', () => {
            const { world } = makeWorld();
            expect(() => apply(world, 'a', [
                { kind: 'control', events: 'start' } as unknown as SimulationInput,
            ])).not.toThrow();
            expect(world.entities.get('own')!.components
                .get(ShipControlStateComponent)).toBeUndefined();
        });

    it('the control drop warning names the offending event', () => {
        // Same as the host's controlEvents warning: the line carries
        // the decode errors (event index, field, value) so a dropped
        // control can be traced to its author's bug.
        resetWarnThrottle();
        const warn = spyOn(console, 'warn');
        const { world } = makeWorld();
        apply(world, 'a', [{
            kind: 'control',
            events: [
                { action: 'firePrimary', state: 'start' },
                { action: 'accelerate', state: 'stop' } as never,
            ],
        }]);
        expect(warn.calls.count()).toBe(1);
        const line = String(warn.calls.mostRecent().args[0]);
        expect(line).toContain('Dropping control input from a');
        expect(line).toContain('1.state');
        expect(line).toContain('stop');
    });

    it('the input codec rejects every shape the relay used to forward', () => {
        for (const input of [
            { kind: 'control' },
            { kind: 'control', events: null },
            { kind: 'control', events: [{ action: 'accelerate' }] },
            { kind: 'analogControl', heading: 'up', throttle: 1 },
            { kind: 'addEntity', uuid: 'x', entity: {} },
            { kind: 'addEntity', uuid: 'x', entity: { components: 'no' } },
            { kind: 'removeEntity' },
            { kind: 'setJumpRoute', route: [1, 2] },
            { kind: 'removePeer', peerId: 7 },
            { kind: 'hail', action: { kind: 'bribe' } },
            { kind: 'acceptMission', accepted: { missionId: 3 } },
            { kind: 'refundFighter', refund: { carrier: 'c' } },
            { kind: 'refundFighter', refund: { carrier: 'c', bayWeaponId: 7 } },
            { kind: 'nebulaExplored', record: { bitsSet: [117] } },
            { kind: 'nebulaExplored', record: { nebulaId: 'n', bitsSet: ['117'] } },
            { kind: 'teleport', to: [0, 0] },
            null, 'inputs', 42,
        ]) {
            expect(isLeft(SimulationInputType.decode(input)))
                .withContext(JSON.stringify(input)).toBeTrue();
        }
    });

    it('the record codec accepts the real shapes, strips junk, and bounds ticks',
        () => {
            const record = {
                peerId: 'a', tick: 5, seq: 2,
                inputs: [
                    { kind: 'control', events: [{ action: 'accelerate', state: 'start' }] },
                    { kind: 'analogControl', heading: null, throttle: 0.5 },
                    { kind: 'setTarget', target: null },
                    { kind: 'removeEntity', uuid: 'x' },
                    { kind: 'setJumpRoute', route: ['nova:130'] },
                    { kind: 'hail', action: { kind: 'bribe', target: 'x' } },
                    { kind: 'escortAction', action: { kind: 'releaseEscort', target: 'e' } },
                    { kind: 'refundFighter', refund: { carrier: 'c', bayWeaponId: 'nova:150' } },
                    { kind: 'nebulaExplored', record: { nebulaId: 'nova:128', bitsSet: [117] } },
                    { kind: 'addEntity', uuid: 'x', entity: { components: [['Foo', { x: 1 }]] } },
                    { kind: 'acceptMission', accepted: { missionId: 'nova:1', mission: null } },
                ],
                junk: 'x'.repeat(1000),
            };
            const decoded = InputRecordType.decode(record);
            expect(isRight(decoded)).toBeTrue();
            if (isRight(decoded)) {
                expect('junk' in decoded.right).toBeFalse();
                expect(decoded.right.inputs.length).toBe(11);
            }
            for (const tick of [-1, 1.5, 1e300, 'x', NaN]) {
                expect(isLeft(InputRecordType.decode({ ...record, tick })))
                    .withContext(`tick ${tick}`).toBeTrue();
            }
            expect(isLeft(InputRecordType.decode({ tick: 1, inputs: null })))
                .toBeTrue();
            expect(isLeft(InputRecordType.decode({ tick: 1 }))).toBeTrue();
        });

    it('an accept record keeps its optional OnAccept side-effect fields '
        + 'through the strict codec', () => {
            // The strict members strip UNKNOWN fields. The three optional
            // fields mission_accept.ts added for an OnAccept that starts
            // or ends sibling missions and touches legal records
            // (missionsStarted / missionsEnded / recordsDelta) are
            // declared on AcceptedMissionType's partial, exactly like
            // outfitsDelta: a relayed record must deliver them intact, or
            // the accepting peer applies the cascade and every other peer
            // does not. Same PROTOCOL_VERSION: additive on the shape.
            const accepted = {
                missionId: 'nova:1014',
                mission: null,
                outfitsDelta: [['nova:300', 1]],
                missionsStarted: [['nova:1015', ActiveMissionType.encode({
                    id: 'nova:1015', acceptedDay: 3, acceptedAt: 'nova:128',
                    travelPlanet: null, returnPlanet: null,
                    cargoType: -1, cargoQty: 0, cargoLoaded: false,
                    travelDone: false, deadlineDay: null,
                })]],
                missionsEnded: ['nova:1013'],
                recordsDelta: [['nova:128', -3]],
            };
            const record = {
                peerId: 'a', tick: 5, seq: 2,
                inputs: [{ kind: 'acceptMission', accepted, extra: 'junk' }],
            };
            const decoded = InputRecordType.decode(record);
            expect(isRight(decoded)).toBeTrue();
            if (isRight(decoded)) {
                const input = decoded.right.inputs[0];
                expect(input.kind).toBe('acceptMission');
                expect('extra' in input).toBeFalse();
                if (input.kind === 'acceptMission') {
                    expect(input.accepted.outfitsDelta).toEqual([['nova:300', 1]]);
                    expect(input.accepted.missionsStarted).toEqual([['nova:1015',
                        ActiveMissionType.encode({
                            id: 'nova:1015', acceptedDay: 3,
                            acceptedAt: 'nova:128', travelPlanet: null,
                            returnPlanet: null, cargoType: -1, cargoQty: 0,
                            cargoLoaded: false, travelDone: false,
                            deadlineDay: null,
                        })]]);
                    expect(input.accepted.missionsEnded).toEqual(['nova:1013']);
                    expect(input.accepted.recordsDelta).toEqual([['nova:128', -3]]);
                }
            }
            // And their shapes are checked, not merely passed through.
            for (const bad of [
                { missionsStarted: [[1015, {}]] },
                { missionsEnded: [1015] },
                { recordsDelta: [['nova:128', 'x']] },
            ]) {
                const inputs = [{ kind: 'acceptMission', accepted: { ...accepted, ...bad } }];
                expect(isLeft(InputRecordType.decode({ ...record, inputs })))
                    .withContext(JSON.stringify(bad)).toBeTrue();
            }
        });

    it('an accept record\'s mission and mission-ship payloads are typed, '
        + 'not opaque', () => {
            // #269: `mission` and `ships[].entity` used to be t.unknown /
            // t.UnknownRecord — opaque on the wire, so a schema'd relay
            // carried them as self-describing blobs and the codec checked
            // nothing. They are typed in their ENCODED form (what the
            // client bakes in and applyAcceptMission decodes), so the
            // codec validates the shape without converting it.
            const mission = ActiveMissionType.encode({
                id: 'nova:134', acceptedDay: 0, acceptedAt: 'nova:128',
                travelPlanet: null, returnPlanet: null,
                cargoType: -1, cargoQty: 0, cargoLoaded: false,
                travelDone: false, deadlineDay: null,
                shipObjective: {
                    goal: 0, systemId: null, shipStart: 1, behavior: 0,
                    dudeId: 'nova:133', total: 4, satisfied: 0,
                    complete: false, failed: false, shipDonePending: false,
                    live: new Map([['ship-1', { disabled: true }]]),
                },
            });
            const accepted = {
                missionId: 'nova:134',
                mission,
                ships: [{ uuid: 's', entity: { components: [['Foo', { x: 1 }]] } }],
            };
            const record = {
                peerId: 'a', tick: 5, seq: 2,
                inputs: [{ kind: 'acceptMission', accepted }],
            };
            const decoded = InputRecordType.decode(record);
            expect(isRight(decoded)).toBeTrue();
            if (isRight(decoded)) {
                const input = decoded.right.inputs[0];
                if (input.kind === 'acceptMission') {
                    // The encoded mission survives verbatim: the field
                    // codec validates, it does not convert (the sim
                    // decodes it itself, and the record must stay
                    // JSON-safe in memory).
                    expect(input.accepted.mission).toEqual(mission);
                }
            }

            // The mission must be an ENCODED ActiveMission: the runtime
            // `map` state (a Map) is not JSON-safe and is rejected.
            const liveMission = ActiveMissionType.decode(mission);
            if (isLeft(liveMission)) {
                throw new Error('fixture failed to decode');
            }
            expect(isLeft(InputRecordType.decode({
                ...record,
                inputs: [{
                    kind: 'acceptMission',
                    accepted: { ...accepted, mission: liveMission.right },
                }],
            }))).withContext('a Map-carrying ActiveMission is not wire-safe').toBeTrue();
            for (const bad of [
                { mission: { nonsense: true } },
                { mission: 7 },
                { ships: [{ uuid: 's' }] },
                { ships: [{ uuid: 's', entity: { components: 'no' } }] },
                { ships: [{ uuid: 7, entity: { components: [] } }] },
            ]) {
                expect(isLeft(InputRecordType.decode({
                    ...record,
                    inputs: [{ kind: 'acceptMission', accepted: { ...accepted, ...bad } }],
                }))).withContext(JSON.stringify(bad)).toBeTrue();
            }
        });
});

/**
 * THE CARRIED CLOCK (pilot/transition_prep.ts): an addEntity record of a
 * ship carried from another world rebases its timers onto this world's
 * clock as it is applied, the same way on every peer and every
 * re-application.
 */
describe('a carried entity\'s insertion', () => {
    function worldAt(time: number) {
        const { world, serializer } = makeWorld();
        serializer.addComponent(NpcComponent, NpcState);
        serializer.addComponent(CarriedClockComponent, CarriedClockType);
        world.resources.set(TimeResource,
            { time, delta_ms: 0, delta_s: 0, frame: 0 });
        return { world, serializer };
    }

    it('keeps each timer\'s remaining duration and leaves no marker in the '
        + 'world', () => {
            const { world, serializer } = worldAt(2_000);
            const carried = new Entity('carried escort')
                .addComponent(MultiplayerData, { owner: 'a' })
                .addComponent(NpcComponent, {
                    aiType: 2, until: 604_000, distressAt: 580_000,
                })
                .addComponent(CarriedClockComponent, { leftAt: 600_000 });
            const record = {
                peerId: 'a', tick: 9, inputs: [{
                    kind: 'addEntity' as const, uuid: 'carried',
                    entity: serializer.encode(carried),
                }],
            };
            const frozen = JSON.stringify(record);
            applyInputRecords(world, [record]);
            const inserted = world.entities.get('carried')!;
            expect(inserted.components.get(NpcComponent))
                .toEqual({ aiType: 2, until: 6_000, distressAt: -18_000 });
            expect(inserted.components.has(CarriedClockComponent))
                .toBeFalse();
            // The record says the same thing afterwards: a resimulation
            // (or the archive) applying it again rebases the same stamps.
            expect(JSON.stringify(record)).toBe(frozen);
            const again = worldAt(2_000);
            applyInputRecords(again.world, [record]);
            expect(again.world.entities.get('carried')!
                .components.get(NpcComponent))
                .toEqual(inserted.components.get(NpcComponent));
        });

    it('leaves an insertion with no marker (a lift-off into the same world) '
        + 'as it was', () => {
            const { world, serializer } = worldAt(2_000);
            apply(world, 'a', [{
                kind: 'addEntity', uuid: 'lifted',
                entity: serializer.encode(new Entity('lifted')
                    .addComponent(MultiplayerData, { owner: 'a' })
                    .addComponent(NpcComponent,
                        { aiType: 2, until: 604_000 })),
            }]);
            expect(world.entities.get('lifted')!.components.get(NpcComponent))
                .toEqual({ aiType: 2, until: 604_000 });
        });
});
