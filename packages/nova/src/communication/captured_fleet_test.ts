import 'jasmine';
import { Entity } from 'nova_ecs/entity';
import { MockCommunicator } from 'nova_ecs/plugins/mock_communicator';
import { CommunicatorResource, MultiplayerData } from 'nova_ecs/plugins/multiplayer_plugin';
import { EncodedEntity, SerializerResource } from 'nova_ecs/plugins/serializer_plugin';
import { World } from 'nova_ecs/world';
import { SYNTHETIC } from 'novaparse/synthetic/universe';
import { makeSystem } from '../nova_plugin/make_system.js';
import { FormationComponent } from '../nova_plugin/npc/index.js';
import {
    ControlledByComponent, MissionShipComponent, NO_DEAL, PlayerEscortComponent,
} from '../nova_plugin/player/index.js';
import {
    FiringGroupComponent, makeShip, OwnerComponent,
} from '../nova_plugin/ship/index.js';
import { completeEntity } from '../nova_plugin/spawn/index.js';
import { fleetAmong } from './captured_fleet.js';
import { classifyPeerDeparture } from './peer_departure.js';
import { entityStamps } from './peer_identity.js';
import { SimulationBridgeHost } from './simulation_bridge_host.js';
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
        const host = new SimulationBridgeHost(world, gameData);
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
});
