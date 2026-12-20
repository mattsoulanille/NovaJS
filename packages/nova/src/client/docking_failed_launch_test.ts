import 'jasmine';
import { MockGameData } from 'novadatainterface/mock_game_data';
import { getDefaultPlanetData } from 'novadatainterface/planet_data';
import { getDefaultShipData } from 'novadatainterface/ship_data';
import { Angle } from 'nova_ecs/datatypes/angle';
import { Position } from 'nova_ecs/datatypes/position';
import { Vector } from 'nova_ecs/datatypes/vector';
import { Entity } from 'nova_ecs/entity';
import { MovementStateComponent } from 'nova_ecs/plugins/movement_plugin';
import { World } from 'nova_ecs/world';
import {
    PlayerEscortComponent, CreditsComponent, NO_DEAL,
    PendingAutoAbortShipsComponent,
} from '../nova_plugin/player/index.js';
import { ShipComponent } from '../nova_plugin/ship/index.js';
import { CarriedEscort } from '../spaceport/landed_escorts.js';
import {
    PendingEscortsComponent, pendingHires, setPendingHireCargo,
} from '../spaceport/pending_escorts.js';
import { ClientStateSlot, LiveSystem, requestLaunch } from './client_state.js';
import { runDockingFrame } from './docking.js';
import { FleetLedger } from './fleet_ledger.js';
import { PlayerPersistence } from './player_save.js';
import type { ClientRuntime } from './runtime.js';

/**
 * A spaceport lift-off that fails, or that is interrupted by a save,
 * loses nothing (issue #341; the hub's review specs R1, R2 and R5 of
 * claude-hub/NovaJS#424, taken over).
 */
describe('a spaceport lift-off that fails loses nothing (issue #341)', () => {
    const SYSTEM = 'nova:128', PLANET = 'nova:128', PLAYER = 'player-uuid';
    const HULL = 'nova:128', ESCORT_SHIP = 'nova:130', HIRE_SHIP = 'nova:131';
    const movement = () => ({
        accelerating: 0, position: new Position(0, 0),
        rotation: new Angle(0), turnBack: false, turning: 0,
        velocity: new Vector(0, 0),
    });

    function bench() {
        const inserted: string[] = [];
        const knobs: {
            ship: (id: string) => Promise<void>, refuse: boolean,
        } = { ship: async () => undefined, refuse: false };
        const bridge = {
            addEntity: async (uuid: string) => {
                if (knobs.refuse) { throw new Error('refused'); }
                inserted.push(uuid);
            },
            removeEntity: async () => undefined,
        };
        const world = new World('display');
        const serializer = { encode: () => ({ components: [] }) };
        const live = { systemId: SYSTEM, world, bridge, serializer } as unknown as LiveSystem;
        const data = new MockGameData();
        data.data.Planet.map.set(PLANET, { ...getDefaultPlanetData(), id: PLANET, name: 'Port' });
        for (const id of [HULL, ESCORT_SHIP, HIRE_SHIP]) {
            data.data.Ship.map.set(id, { ...getDefaultShipData(), id });
        }
        const getShip = data.data.Ship.get.bind(data.data.Ship);
        data.data.Ship.get = async (id: string) => { await knobs.ship(id); return getShip(id); };
        const player = new Entity('player')
            .addComponent(ShipComponent, { id: HULL })
            .addComponent(CreditsComponent, { credits: 1_000 })
            .addComponent(MovementStateComponent, movement());
        player.components.set(PendingEscortsComponent, [HIRE_SHIP]);
        setPendingHireCargo(player, 0, new Map([['cargo:0', 5]]));
        const escort: CarriedEscort = {
            player: PLAYER, uuid: 'escort-1',
            entity: new Entity('escort')
                .addComponent(ShipComponent, { id: ESCORT_SHIP })
                .addComponent(MovementStateComponent, movement())
                .addComponent(PlayerEscortComponent, {
                    player: PLAYER, parent: PLAYER, provenance: 'hired', deal: NO_DEAL,
                }),
        };
        const fleet = new FleetLedger();
        fleet.landed.push(escort);
        const state = new ClientStateSlot({
            kind: 'landed', system: live, ship: { uuid: PLAYER, entity: player, planetId: PLANET },
        });
        state.apply(s => requestLaunch(s, player));
        const runtime = { state, fleet, gameData: data, communicator: { uuid: 'peer-1' } } as unknown as ClientRuntime;
        const saves = new PlayerPersistence(state, fleet, runtime.gameData);
        const frame = () => runDockingFrame(runtime, live).then(() => undefined, e => e as Error);
        return { knobs, inserted, player, fleet, state, saves, frame };
    }

    it('a save taken while a lift-off attempt is waiting on a fetch keeps the escort and the hire', async () => {
        const { knobs, saves, frame } = bench();
        const before = saves.buildSaveData()!;
        expect(before.escorts.length).withContext('before: escorts').toBe(1);
        expect(before.pendingHires?.length).withContext('before: hires').toBe(1);
        let release!: (e: Error) => void;
        knobs.ship = () => new Promise<void>((_r, reject) => { release = reject; });
        const running = frame();
        for (let i = 0; i < 20; i++) { await Promise.resolve(); }
        const during = saves.buildSaveData()!;
        release(new Error('fetch failed'));
        await running;
        const after = saves.buildSaveData()!;
        expect(after.escorts.length).withContext('after: escorts').toBe(1);
        expect(after.pendingHires?.length).withContext('after: hires').toBe(1);
        expect(during.escorts.length).withContext('DURING: escorts').toBe(1);
        expect(during.pendingHires?.length).withContext('DURING: hires').toBe(1);
    });

    it('a hire whose hull data fails to load at lift-off is not lost: the launch fails, and the hire is still pending', async () => {
        const { knobs, player, fleet, state, frame, inserted } = bench();
        knobs.ship = async id => { if (id === HIRE_SHIP) { throw new Error('fetch failed'); } };
        for (let i = 0; i < 1000 && state.state.kind !== 'inSpace'; i++) { await frame(); }
        // The launch was given up with nothing in the world...
        expect(state.state.kind).toBe('landed');
        expect(inserted).toEqual([]);
        // ...and the hire and the escort are where they were.
        expect(pendingHires(player).map(hire => hire.shipId)).toEqual([HIRE_SHIP]);
        expect(fleet.landed.length).toBe(1);
        // Once the data loads, the same Leave puts all three in.
        knobs.ship = async () => undefined;
        state.apply(s => requestLaunch(s, player));
        for (let i = 0; i < 1000 && state.state.kind !== 'inSpace'; i++) { await frame(); }
        expect(state.state.kind).toBe('inSpace');
        expect(inserted.length).withContext('player + escort + hire').toBe(3);
        expect(pendingHires(player)).toEqual([]);
    });

    it('auto-aborted missions\' queued ships survive a failed lift-off', async () => {
        const { knobs, player, frame } = bench();
        player.components.set(PendingAutoAbortShipsComponent, [{
            missionId: 'nova:614', shipObjective: { live: new Map() },
        }] as never);
        knobs.refuse = true;
        const failure = await frame();
        expect(failure?.message).toBe('refused');
        expect(player.components.get(PendingAutoAbortShipsComponent)
            ?.map(batch => batch.missionId)).toEqual(['nova:614']);
    });
});
