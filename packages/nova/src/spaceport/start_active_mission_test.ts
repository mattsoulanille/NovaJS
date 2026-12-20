import 'jasmine';
import { Angle } from 'nova_ecs/datatypes/angle';
import { Position } from 'nova_ecs/datatypes/position';
import { Vector } from 'nova_ecs/datatypes/vector';
import { MovementStateComponent } from 'nova_ecs/plugins/movement_plugin';
import { MultiplayerData } from 'nova_ecs/plugins/multiplayer_plugin';
import { SerializerResource } from 'nova_ecs/plugins/serializer_plugin';
import { World } from 'nova_ecs/world';
import { MissionData } from 'novadatainterface/mission_data';
import { SYNTHETIC } from 'novaparse/synthetic/universe';
import {
    applyInputRecords, InputRecord, loadInputRecordsGameData, SimulationInput,
} from '../communication/simulation_input.js';
import { getSyntheticGameData } from '../communication/simulation_test_fixture.js';
import { makeSystem } from '../nova_plugin/make_system.js';
import { MissionSetString } from '../nova_plugin/missions/index.js';
import { ActiveRanksComponent, ControlBitsComponent } from '../nova_plugin/ncb/index.js';
import {
    ActiveMission, ControlledByComponent, CreditsComponent, GameDateComponent,
    GOAL_DESTROY, MAX_ACTIVE_MISSIONS, missionCopyKeys, missionDataId,
    MissionShipComponent, MissionsComponent, missionSlotKey,
} from '../nova_plugin/player/index.js';
import { LegalRecordsComponent } from '../nova_plugin/reputation/index.js';
import {
    CargoComponent, makeShip, OutfitsStateComponent,
} from '../nova_plugin/ship/index.js';
import { completeEntity } from '../nova_plugin/spawn/index.js';
import { MissionSession } from './mission_session.js';
import { MissionUniverse } from './mission_universe.js';
import {
    buildInFlightStartedShips, buildMissionSetString,
} from './ship_mission_accept.js';

const COURIER = SYNTHETIC.missions.courier;
const BOUNTY = SYNTHETIC.missions.bounty;
const BOUNTY_NUMBER = BOUNTY.split(':')[1];
const THESSALY = SYNTHETIC.systems.thessaly;

describe('mission slot keys', () => {
    it('keys the first copy by the mission id, then <id>/2, /3, ...', () => {
        const missions = new Map<string, unknown>();
        expect(missionSlotKey(missions, 'nova:891')).toBe('nova:891');
        missions.set('nova:891', 1);
        expect(missionSlotKey(missions, 'nova:891')).toBe('nova:891/2');
        missions.set('nova:891/2', 1);
        missions.set('nova:892', 1);
        expect(missionSlotKey(missions, 'nova:891')).toBe('nova:891/3');
        // A freed slot is taken again, lowest first.
        missions.delete('nova:891');
        expect(missionSlotKey(missions, 'nova:891')).toBe('nova:891');
        expect(missionCopyKeys(missions, 'nova:891')).toEqual(['nova:891/2']);
    });

    it('names the mission data from any copy key', () => {
        expect(missionDataId('nova:891')).toBe('nova:891');
        expect(missionDataId('nova:891/12')).toBe('nova:891');
        expect(missionDataId('Extra Outfits:1026/2')).toBe('Extra Outfits:1026');
        expect(missionDataId('missile things:570')).toBe('missile things:570');
    });
});

/**
 * Reference "`Sxxx` on a mission that is already active, and when its ships
 * come" (Forgejo #437, wave 56): `S` on an active mission starts ANOTHER
 * COPY of it, with ships of its own, until all 16 mission slots are in use,
 * then nothing. Whether `Axxx` removes one copy or all was NOT measured;
 * NovaJS removes all (mission_set_strings.ts).
 */
describe('an Sxxx on a mission that is already active (#437)', () => {
    async function docked() {
        const gameData = await getSyntheticGameData();
        const universe = MissionUniverse.shared(gameData);
        await universe.load();
        const entity = makeShip(await gameData.data.Ship.get(
            SYNTHETIC.ships.skiff));
        entity.components.set(GameDateComponent,
            { day: 3, month: 4, year: 1177 });
        entity.components.set(CreditsComponent, { credits: 1000 });
        entity.components.set(ControlBitsComponent, new Set());
        entity.components.set(ActiveRanksComponent, new Set());
        const session = await MissionSession.create(entity, gameData,
            universe, SYNTHETIC.planets.port);
        return { entity, session, universe };
    }

    it('starts another copy, keyed by its own slot', async () => {
        const { entity, session, universe } = await docked();
        session.runMissionSet(`S${BOUNTY_NUMBER} S${BOUNTY_NUMBER}`, 'nova');
        session.runMissionSet(`S${BOUNTY_NUMBER}`, 'nova');
        session.commit();
        const missions = entity.components.get(MissionsComponent)!;
        expect([...missions.keys()].sort())
            .toEqual([BOUNTY, `${BOUNTY}/2`, `${BOUNTY}/3`]);
        for (const [key, active] of missions) {
            // Each copy names itself, so its ships and cargo are its own.
            expect(active.id).toBe(key);
            // ...and its mission data is the mission's.
            expect(universe.getMission(key)?.id).toBe(BOUNTY);
            expect(active.shipObjective?.total).toBe(2);
        }
    });

    it('stops at the 16-slot cap', async () => {
        const { entity, session } = await docked();
        for (let i = 0; i < MAX_ACTIVE_MISSIONS + 4; i++) {
            session.runMissionSet(`S${BOUNTY_NUMBER}`, 'nova');
        }
        session.commit();
        const missions = entity.components.get(MissionsComponent)!;
        expect(missions.size).toBe(MAX_ACTIVE_MISSIONS);
        expect(missionCopyKeys(missions, BOUNTY).length)
            .toBe(MAX_ACTIVE_MISSIONS);
    });

    it('Axxx aborts every copy (UNMEASURED: one or all)', async () => {
        const { entity, session } = await docked();
        session.runMissionSet(
            `S${BOUNTY_NUMBER} S${BOUNTY_NUMBER} S${BOUNTY_NUMBER}`, 'nova');
        session.runMissionSet(`A${BOUNTY_NUMBER}`, 'nova');
        session.commit();
        expect(entity.components.get(MissionsComponent)!.size).toBe(0);
    });
});

/**
 * Reference wave 56 (Forgejo #303): a mission an `S` starts in flight sends
 * its ships AT ONCE if they jump in (ShipStart 1), by OnShipDone and by an
 * in-flight OnAccept alike, but only at the next system entry if they start
 * on a stellar (ShipStart -1). The OnShipDone road is stepped here in a
 * real world: the record is built from the pilot, its started missions'
 * jump-in ships are built and baked into it, and the apply puts them in.
 */
describe('the ships of a mission an in-flight OnShipDone starts (#303)', () => {
    let shipStart = 1;

    beforeEach(() => {
        shipStart = 1;
        // The courier's OnShipDone starts the bounty; the bounty is the kit
        // pair's shape: ShipSyst -6 (wherever the player is), one ship.
        const original = MissionUniverse.prototype.getMission;
        spyOn(MissionUniverse.prototype, 'getMission').and.callFake(
            function (this: MissionUniverse, id: string) {
                const mission = original.call(this, id);
                if (mission?.id === COURIER) {
                    return { ...mission, onShipDone: `S${BOUNTY_NUMBER}` };
                }
                if (mission?.id === BOUNTY) {
                    return {
                        ...mission, shipSyst: -6, shipSystId: null,
                        shipCount: 1, shipStart,
                    } as MissionData;
                }
                return mission;
            });
    });

    /** The courier with its destroy goal just done (its OnShipDone owed). */
    function courierDone(): ActiveMission {
        return {
            id: COURIER, acceptedDay: 0, acceptedAt: SYNTHETIC.planets.port,
            travelPlanet: SYNTHETIC.planets.moon,
            returnPlanet: SYNTHETIC.planets.port,
            cargoType: -1, cargoQty: 0, cargoLoaded: false, travelDone: false,
            deadlineDay: null,
            shipObjective: {
                goal: GOAL_DESTROY, systemId: null, shipStart: 1,
                behavior: -1, dudeId: SYNTHETIC.dudes.raiders, total: 1,
                satisfied: 1, complete: true, failed: false,
                shipDonePending: true, live: new Map(),
            },
        };
    }

    async function flying(more: [string, ActiveMission][] = []) {
        const gameData = await getSyntheticGameData();
        const world = await makeSystem(THESSALY, gameData, 'node',
            { npcs: false });
        const ship = makeShip(await gameData.data.Ship.get(
            SYNTHETIC.ships.skiff));
        ship.components.set(MovementStateComponent, {
            accelerating: 0, position: new Position(100, 40),
            rotation: new Angle(0.5), turnBack: false, turning: 0,
            velocity: new Vector(0, 0),
        });
        ship.components.set(ControlledByComponent, { peerId: 'a' });
        ship.components.set(MultiplayerData, { owner: 'a' });
        ship.components.set(CreditsComponent, { credits: 9_000 });
        ship.components.set(GameDateComponent,
            { day: 3, month: 4, year: 1177 });
        ship.components.set(MissionsComponent,
            new Map([[COURIER, courierDone()], ...more]));
        ship.components.set(ControlBitsComponent, new Set<number>());
        ship.components.set(ActiveRanksComponent, new Set());
        ship.components.set(CargoComponent, new Map());
        ship.components.set(LegalRecordsComponent, new Map());
        ship.components.set(OutfitsStateComponent, new Map());
        await completeEntity(world, ship);
        world.entities.set('ship a', ship);
        world.step();
        const universe = MissionUniverse.shared(gameData);
        await universe.load();
        return { gameData, universe, world, ship };
    }

    /** Builds the OnShipDone record with its started ships baked in, as
     * display/mission_set_string_plugin.ts and game_session.ts do. */
    async function shipDoneRecord(setup: Awaited<ReturnType<typeof flying>>) {
        const { gameData, universe, world, ship } = setup;
        const record = (await buildMissionSetString(ship,
            { kind: 'shipDone', missionId: COURIER }, gameData, universe,
            { systemId: THESSALY }))!;
        const started = await buildInFlightStartedShips(record, 'ship a',
            THESSALY, gameData, universe, new Set());
        const serializer = world.resources.get(SerializerResource)!;
        const baked: MissionSetString = started.length ? {
            ...record,
            startedMissionShips: started.map((entity, i) => ({
                uuid: `started ${i}`, entity: serializer.encode(entity),
            })),
        } : record;
        return { record: baked, started };
    }

    async function apply(world: World, record: MissionSetString) {
        const input: SimulationInput = { kind: 'missionSetString', record };
        const inputRecord: InputRecord = { peerId: 'a', tick: 1, inputs: [input] };
        await loadInputRecordsGameData(world, [inputRecord]);
        applyInputRecords(world, [inputRecord]);
    }

    function missionShipsOf(world: World, key: string) {
        return [...world.entities.values()].filter(entity =>
            entity.components.get(MissionShipComponent)?.mission === key);
    }

    it('puts a ShipStart 1 fleet in at once', async () => {
        const setup = await flying();
        const { record, started } = await shipDoneRecord(setup);
        expect(record.missionsStarted?.map(([key]) => key)).toEqual([BOUNTY]);
        expect(started.length).toBe(1);
        await apply(setup.world, record);
        expect(setup.ship.components.get(MissionsComponent)!.has(BOUNTY))
            .toBeTrue();
        expect(missionShipsOf(setup.world, BOUNTY).length).toBe(1);
        // A replayed record puts nothing in twice.
        await apply(setup.world, record);
        expect(missionShipsOf(setup.world, BOUNTY).length).toBe(1);
    }, 60_000);

    it('leaves a ShipStart -1 fleet for the next system entry', async () => {
        shipStart = -1;
        const setup = await flying();
        const { record, started } = await shipDoneRecord(setup);
        expect(record.missionsStarted?.map(([key]) => key)).toEqual([BOUNTY]);
        expect(started.length).toBe(0);
        await apply(setup.world, record);
        expect(setup.ship.components.get(MissionsComponent)!.has(BOUNTY))
            .toBeTrue();
        expect(missionShipsOf(setup.world, BOUNTY).length).toBe(0);
    }, 60_000);

    it('gives a copy of an active mission ships of its own (#437)',
        async () => {
            const first: ActiveMission = {
                ...courierDone(), id: BOUNTY,
                shipObjective: {
                    ...courierDone().shipObjective!, satisfied: 0,
                    complete: false, shipDonePending: false,
                },
            };
            const setup = await flying([[BOUNTY, first]]);
            const { record, started } = await shipDoneRecord(setup);
            expect(record.missionsStarted?.map(([key]) => key))
                .toEqual([`${BOUNTY}/2`]);
            expect(started.length).toBe(1);
            await apply(setup.world, record);
            const missions = setup.ship.components.get(MissionsComponent)!;
            expect(missions.get(`${BOUNTY}/2`)?.id).toBe(`${BOUNTY}/2`);
            expect(missions.has(BOUNTY)).toBeTrue();
            expect(missionShipsOf(setup.world, `${BOUNTY}/2`).length).toBe(1);
        }, 60_000);
});
