import 'jasmine';
import { Entity } from 'nova_ecs/entity';
import { MockCommunicator } from 'nova_ecs/plugins/mock_communicator';
import { MovementStateComponent } from 'nova_ecs/plugins/movement_plugin';
import { CommunicatorResource, MultiplayerData } from 'nova_ecs/plugins/multiplayer_plugin';
import { EncodedEntity, SerializerResource } from 'nova_ecs/plugins/serializer_plugin';
import { TimeResource } from 'nova_ecs/plugins/time_plugin';
import { World } from 'nova_ecs/world';
import { SYNTHETIC } from 'novaparse/synthetic/universe';
import { makeSystem } from '../nova_plugin/make_system.js';
import { FormationComponent } from '../nova_plugin/npc/index.js';
import {
    ControlledByComponent, CreditsComponent, MissionShipComponent, NO_DEAL,
    PlayerEscortComponent,
} from '../nova_plugin/player/index.js';
import {
    FiringGroupComponent, makeShip, OwnerComponent,
} from '../nova_plugin/ship/index.js';
import { completeEntity } from '../nova_plugin/spawn/index.js';
import { fleetAmong } from './captured_fleet.js';
import { classifyPeerDeparture } from './peer_departure.js';
import { entityStamps } from './peer_identity.js';
<<<<<<< HEAD
import { newHost } from './host_for_specs.js';
=======
import { SimulationBridgeHost } from './simulation_bridge_host.js';
import { InputRecord, SimulationInput } from './simulation_input.js';
>>>>>>> forgejo/rust-main-506
import { getSyntheticGameData } from './simulation_test_fixture.js';

describe('the fleet among a peer\'s captured entities', () => {
    let world: World;

    beforeEach(async () => {
        world = await makeSystem(SYNTHETIC.systems.thessaly,
            await getSyntheticGameData(), 'worker', { npcs: false });
    });

    const encode = (entity: Entity): EncodedEntity =>
        world.resources.get(SerializerResource)!.encode(entity);

    it('is what a departure of the peer removes, whoever leads its ships', () => {
        let state = 44500;
        const below = (n: number) => {
            state = (Math.imul(state, 1103515245) + 12345) >>> 0;
            return (state >>> 8) % n;
        };
        let fleets = 0, others = 0, chained = 0;
        for (let round = 0; round < 400; round++) {
            const uuids = [...Array(10).keys()].map(i => `ship ${i}`);
            // (Now and then one that isn't there.)
            const any = () => below(8) === 0 ? 'nobody' : uuids[below(10)]!;
            const peer = () => ['me', 'me before', 'another'][below(3)]!;
            const entities = new Map(uuids.map(uuid => {
                const { components } = new Entity();
                if (below(4) === 0) { components.set(ControlledByComponent, { peerId: peer() }); }
                if (below(2) === 0) { components.set(MultiplayerData, { owner: peer() }); }
                if (below(3) > 0) { components.set(FormationComponent, { leader: any(), slot: 0 }); }
                if (below(4) === 0) { components.set(OwnerComponent, { owner: any() }); }
                if (below(4) === 0) { components.set(FiringGroupComponent, { group: any() }); }
                if (below(8) === 0) {
                    components.set(PlayerEscortComponent, { player: any(), deal: NO_DEAL });
                }
                if (below(8) === 0) {
                    components.set(MissionShipComponent, { mission: 'a mission', owner: any() });
                }
                const entity = new Entity();
                for (const [component, data] of components) {
                    entity.components.set(component, data);
                }
                return [uuid, entity] as const;
            }));
            const isPeer = (id: string) => id.startsWith('me');
            const mine = [...entities].filter(([, entity]) =>
                entityStamps(entity).some(isPeer));
            const wire = new Map([...entities].map(([uuid, entity]) =>
                [uuid, encode(entity)] as const));
            const asked: string[] = [];
            const fleet = fleetAmong(new Map(mine.map(([uuid]) => [uuid, wire.get(uuid)!])),
                uuid => { asked.push(uuid); return wire.get(uuid); }, isPeer);
            const removed = new Set(classifyPeerDeparture(entities, isPeer).fleet);
            for (const [uuid] of mine) {
                expect(fleet.has(uuid)).withContext(`${round} ${uuid}`)
                    .toBe(removed.has(uuid));
                if (removed.has(uuid)) { fleets++; } else { others++; }
            }
            if (asked.some(uuid => wire.has(uuid))) { chained++; }
        }
        // (It was put to the test.)
        expect(Math.min(fleets, others, chained)).toBeGreaterThan(100);
    });

    it('has an escort in the room whose player\'s ship is still to come', async () => {
        const gameData = await getSyntheticGameData();
        world.resources.set(CommunicatorResource, new MockCommunicator('me'));
        const host = await newHost(world, gameData);
        const ship = async () => {
            const made = makeShip((await gameData.data.Ship.get(SYNTHETIC.ships.skiff))!);
            made.components.set(MultiplayerData, { owner: 'me' });
            await completeEntity(world, made);
            return made;
        };
        const player = await ship(), escort = await ship(), carrier = await ship(),
            fighter = await ship(), npc = await ship();
        player.components.set(ControlledByComponent, { peerId: 'me' });
        // (A marker would tell it by itself: these have only their leaders,
        // the fighter one that is nobody's.)
        escort.components.set(FormationComponent, { leader: 'player', slot: 0 });
        carrier.components.delete(MultiplayerData);
        carrier.components.set(FormationComponent, { leader: 'player', slot: 1 });
        fighter.components.set(FormationComponent, { leader: 'carrier', slot: 0 });
        for (const [uuid, entity] of Object.entries({ escort, carrier, fighter, npc })) {
            world.entities.set(uuid, entity);
        }
        const captured = () => Object.fromEntries([...host['captureOwnFleet']()]
            .map(([uuid, { fleet }]) => [uuid, fleet]));
        expect(captured()).toEqual({ escort: false, fighter: false, npc: false });

        const core = host['core'];
        core.setInputs(core.tick + 40, [{
            tick: core.tick + 40, seq: 0, peerId: 'me',
            inputs: [{ kind: 'addEntity', uuid: 'player', entity: encode(player) }],
        }]);
        expect(captured()).toEqual({ player: true, escort: true, fighter: true, npc: false });
        // Players' ships first.
        expect([...host['captureOwnFleet']().keys()][0]).toBe('player');
    });

    describe('with records to come', () => {
        let host: SimulationBridgeHost;
        let seq: number;

        beforeEach(async () => {
            world.resources.set(CommunicatorResource, new MockCommunicator('me'));
            host = new SimulationBridgeHost(world, await getSyntheticGameData());
            seq = 0;
        });

        async function ship(credits = 0, owner = 'me') {
            const gameData = await getSyntheticGameData();
            const made = makeShip((await gameData.data.Ship.get(SYNTHETIC.ships.skiff))!);
            made.components.set(MultiplayerData, { owner });
            made.components.set(CreditsComponent, { credits });
            await completeEntity(world, made);
            return made;
        }

        function comes(inputs: SimulationInput[], { after = 5, peerId = 'me' } = {}) {
            const core = host['core'];
            const tick = core.tick + after;
            const record: InputRecord = { tick, seq: seq++, peerId, inputs };
            core.setInputs(tick, [...core.getInputs(tick) ?? [], record]);
            return record;
        }

        const add = async (uuid: string, credits = 0): Promise<SimulationInput & { kind: 'addEntity' }> =>
            ({ kind: 'addEntity', uuid, entity: encode(await ship(credits)) });
        const remove = (uuid: string): SimulationInput => ({ kind: 'removeEntity', uuid });
        const creditsIn = (entity: EncodedEntity) => entity.components.find(
            ([name]) => name === CreditsComponent.name)?.[1] as { credits: number };
        const creditsOf = (entity: EncodedEntity) => creditsIn(entity).credits;
        const captured = () => Object.fromEntries([...host['captureOwnFleet']()]
            .map(([uuid, { entity }]) => [uuid, creditsOf(entity)]));

        it('has a ship as it goes in, not as the room has it now', async () => {
            world.entities.set('a', await ship(1));
            world.entities.set('b', await ship(2));
            comes([await add('a', 10)]);
            expect(captured()).toEqual({ a: 10, b: 2 });
        });

        it('leaves out what the client has taken out, be it in the room, to '
            + 'come or lifted off and docked again, but not what it put back', async () => {
            const encoded = encode(await ship(2));
            for (const uuid of ['a', 'b', 'c']) { world.entities.set(uuid, await ship(1)); }
            comes([await add('new', 2)]);
            host.removeEntity('a');
            host.removeEntity('new');
            host.removeEntity('b');
            await host.addEntity('b', encoded);
            // A refused core may stay where all of these are still to come.
            comes(host['pendingInputs'].splice(0));
            expect(captured()).toEqual({ b: 2, c: 1 });
        });

        it('leaves another peer\'s records alone', async () => {
            world.entities.set('a', await ship(1));
            comes([await add('a', 10), await add('b', 10)], { peerId: 'another' });
            comes([remove('a')], { peerId: 'another' });
            expect(captured()).toEqual({ a: 1 });
        });

        it('leaves out what waits in the queue to go in', async () => {
            for (const uuid of ['a', 'b', 'c']) { world.entities.set(uuid, await ship(1)); }
            host['pendingInputs'].push(await add('a', 2), await add('new', 2));
            expect(captured()).toEqual({ b: 1, c: 1 });
        });

        it('takes the room\'s copy of a ship whose insertion cannot be '
            + 'decoded, as the room will', async () => {
            const broken = async (uuid: string) => {
                const input = await add(uuid, 5);
                input.entity.components.find(([name]) =>
                    name === MovementStateComponent.name)![1] = { broken: true };
                return input;
            };
            world.entities.set('a', await ship(1));
            comes([await broken('a')]);
            comes([await broken('new')]);
            expect(captured()).toEqual({ a: 1 });
        });

        it('is a copy, and says when it was', async () => {
            world.entities.set('a', await ship(1));
            host.step(3);
            const input = await add('b', 2);
            comes([input]);
            const fleet = host['captureOwnFleet']();
            creditsIn(fleet.get('b')!.entity).credits = 100;
            fleet.get('b')!.entity.components.pop();
            expect(creditsOf(input.entity)).toBe(2);
            expect(captured()).toEqual({ a: 1, b: 2 });
            const { time } = world.resources.get(TimeResource)!;
            expect(time).toBeGreaterThan(0);
            expect([...fleet.values()].map(({ leftAt }) => leftAt)).toEqual([time, time]);
        });

        it('has the client take a prize out by its old id, though the new room '
            + 'has a ship of its own by that', async () => {
            const npc = await ship(1);
            npc.components.delete(MultiplayerData);
            world.entities.set('old', npc);
            host['queuedReinsertions'].set('fresh', { captured: 'old' } as never);
            host.removeEntity('old');
            expect(host['pendingInputs']).toEqual([remove('fresh')]);
        });
    });
});
