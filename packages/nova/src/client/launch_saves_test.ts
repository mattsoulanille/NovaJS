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
import { EscortIdentityComponent, PlayerEscortComponent, CreditsComponent, NO_DEAL,
    PendingAutoAbortShipsComponent } from '../nova_plugin/player/index.js';
import { OwnerComponent, ShipComponent, SourceComponent } from '../nova_plugin/ship/index.js';
import { PendingEscortsComponent, setPendingHireCargo } from '../spaceport/pending_escorts.js';
import { ClientStateSlot, LiveSystem, requestLaunch } from './client_state.js';
import { runDockingFrame } from './docking.js';
import { FleetLedger } from './fleet_ledger.js';
import { PlayerPersistence } from './player_save.js';
import { preparePlayerStart } from './player_start.js';
import { followSpaceportSystemMove } from './transit.js';
import { SessionTransitions } from './session_transitions.js';
import { encodeSave, SAVE_KEY, saveDefaults } from '../nova_plugin/pilot/index.js';
import { pendingHires } from '../spaceport/pending_escorts.js';
import type { ClientRuntime } from './runtime.js';

/**
 * A save taken at ANY await of a lift-off, or of a landed mission move's
 * restock, writes the whole fleet once (issue #468; the hub's review specs
 * of branch review/batch-a2-specs, taken over). The bench saves at every
 * await point the mocks can see.
 */
describe('a save during a lift-off keeps the fleet (issue #468)', () => {
    const SYSTEM = 'nova:128', PLANET = 'nova:128', PLAYER = 'player-uuid';
    const HULL = 'nova:128', ESCORT = 'nova:130', HIRE = 'nova:131';
    const movement = () => ({
        accelerating: 0, position: new Position(0, 0), rotation: new Angle(0),
        turnBack: false, turning: 0, velocity: new Vector(0, 0),
    });
    interface Seen { at: string, escorts: string[], hires: number, parent?: string, auto: number }

    function bench(kind: 'landed' | 'gateMap', withHire: boolean,
        withQueue = withHire) {
        const seen: Seen[] = [];
        let probe: (at: string) => void = () => undefined;
        const knobs = { refuse: 0, refuseEscorts: false };
        let adds = 0;
        const bridge = {
            addEntity: async (uuid: string) => {
                adds++;
                probe(`add#${adds}${uuid === PLAYER ? ' player' : ''}`);
                await Promise.resolve();
                if (uuid === PLAYER && knobs.refuse > 0) { knobs.refuse--; throw new Error('refused'); }
                if (uuid !== PLAYER && knobs.refuseEscorts) { throw new Error('refused escort'); }
            },
            refundFighter: async () => { probe('refund'); },
            removeEntity: async () => undefined,
        };
        const world = new World('display');
        const serializer = { encode: (e: Entity) => ({ name: e.name, components: [] }) };
        const live = { systemId: SYSTEM, world, bridge, serializer } as unknown as LiveSystem;
        const data = new MockGameData();
        data.data.Planet.map.set(PLANET, { ...getDefaultPlanetData(), id: PLANET, name: 'Port' });
        for (const id of [HULL, ESCORT, HIRE]) {
            data.data.Ship.map.set(id, { ...getDefaultShipData(), id });
        }
        const getShip = data.data.Ship.get.bind(data.data.Ship);
        data.data.Ship.get = async (id: string) => { probe(`get ${id}`); return getShip(id); };
        const player = new Entity('player')
            .addComponent(ShipComponent, { id: HULL })
            .addComponent(CreditsComponent, { credits: 1_000 })
            .addComponent(MovementStateComponent, movement());
        if (withHire) {
            player.components.set(PendingEscortsComponent, [HIRE]);
            setPendingHireCargo(player, 0, new Map([['cargo:0', 5]]));
        }
        if (withQueue) {
            player.components.set(PendingAutoAbortShipsComponent, [{
                missionId: 'nova:614', shipObjective: { live: new Map() } }] as never);
        }
        const escort = (name: string, parent: string) => new Entity(name)
            .addComponent(ShipComponent, { id: ESCORT })
            .addComponent(MovementStateComponent, movement())
            .addComponent(EscortIdentityComponent, { id: `identity-${name}` })
            .addComponent(PlayerEscortComponent, { player: PLAYER, parent, provenance: 'hired', deal: NO_DEAL });
        const carrier = escort('carrier', PLAYER);
        const fighter = escort('fighter', 'carrier-old')
            .addComponent(OwnerComponent, { owner: 'carrier-old' }).addComponent(SourceComponent, 'carrier-old');
        const fleet = new FleetLedger();
        fleet.landed.push({ player: PLAYER, uuid: 'carrier-old', entity: carrier },
            { player: PLAYER, uuid: 'fighter-old', entity: fighter });
        fleet.lostFighters.push({ player: PLAYER, uuid: 'f', carrier: PLAYER, bayWeaponId: 'nova:1' });
        const ship = { uuid: PLAYER, entity: player, planetId: PLANET };
        const state = new ClientStateSlot(kind === 'landed'
            ? { kind, system: live, ship } : { kind, system: live, ship, launching: player } as never);
        if (kind === 'landed') { state.apply(s => requestLaunch(s, player)); }
        const runtime = { state, fleet, gameData: data, communicator: { uuid: 'peer-1' } } as unknown as ClientRuntime;
        const saves = new PlayerPersistence(state, fleet, runtime.gameData);
        probe = at => {
            const save = saves.buildSaveData();
            if (!save) { return; }
            const rows = fleet.escortsToSave(PLAYER, world);
            seen.push({
                at, hires: save.pendingHires?.length ?? 0, auto: save.autoAbortShips.length,
                escorts: save.escorts.map(e => (e.entity as { name?: string }).name!).sort(),
                parent: rows.some(r => r.uuid === fighter.components.get(PlayerEscortComponent)!.parent)
                    ? 'resolves' : 'DANGLING',
            });
        };
        const frame = () => runDockingFrame(runtime, live).then(() => undefined, e => e as Error);
        return { seen, knobs, frame, state, fleet, runtime, player, probe: (at: string) => probe(at) };
    }
    const both = ['carrier', 'fighter'];

    it('spaceport success: the escorts in every save, once', async () => {
        const b = bench('landed', true);
        expect(await b.frame()).toBeUndefined();
        expect(b.state.state.kind).toBe('inSpace');
        expect(b.seen.filter(s => s.escorts.join() !== both.join())).toEqual([]);
    });
    it('spaceport success: the hire in every save, once', async () => {
        const b = bench('landed', true); await b.frame();
        expect(b.seen.filter(s => s.hires !== 1).map(s => s.at)).toEqual([]);
    });
    it('spaceport success: the fighter names a saved carrier in every save', async () => {
        const b = bench('landed', true); await b.frame();
        expect(b.seen.filter(s => s.parent !== 'resolves').map(s => s.at)).toEqual([]);
    });
    it('spaceport: the auto-abort queue in every save before the player is in', async () => {
        const b = bench('landed', true); await b.frame();
        expect(b.seen.filter(s => s.auto !== 1 && !/add#[2-9]|refund/.test(s.at)).map(s => s.at)).toEqual([]);
    });
    it('fail, retry, success: nothing doubled after', async () => {
        const b = bench('landed', true);
        b.knobs.refuse = 1;
        expect((await b.frame())?.message).toBe('refused');
        b.probe('after failure');
        const after = b.seen[b.seen.length - 1];
        expect([after.escorts, after.hires, after.auto]).toEqual([both, 1, 1]);
        for (let i = 0; i < 200 && b.state.state.kind !== 'inSpace'; i++) { await b.frame(); }
        expect(b.state.state.kind).toBe('inSpace');
        expect(b.fleet.escortsToSave(PLAYER, undefined)).toEqual([]);
        expect(b.fleet.heldHires(PLAYER)).toEqual([]);
    });
    it('player in, every escort refused: saves hold each once', async () => {
        const b = bench('landed', true);
        b.knobs.refuseEscorts = true;
        await b.frame();
        const refund = b.seen.find(s => s.at === 'refund')!;
        expect(refund.escorts.filter(n => both.includes(n))).toEqual(both);
        expect(b.fleet.landed.length).toBe(3);
        expect(b.fleet.heldHires(PLAYER)).toEqual([]);
    });
    it('hypergate lift-off: the escorts in every save', async () => {
        const b = bench('gateMap', false);
        await b.frame();
        expect(b.state.state.kind).toBe('inSpace');
        expect(b.seen.filter(s => s.escorts.join() !== both.join()).map(s => s.at)).toEqual([]);
    });

    it('a landed Mxxx move: the escorts in every save during its restock', async () => {
        const b = bench('landed', false);
        const transitions = new SessionTransitions();
        transitions.begin();
        (b.runtime as unknown as { transitions: unknown }).transitions = transitions;
        followSpaceportSystemMove(b.runtime, { entity: b.player, uuid: PLAYER }, {
            systemId: 'nova:999', keepCoordinates: true, statusMessages: [], checkpointLabel: 'x',
        }, () => undefined);
        const bad: Seen[] = b.seen.filter(s => s.escorts.join() !== both.join());
        b.probe('restocking');
        const now = b.seen[b.seen.length - 1];
        void transitions.end();
        expect(bad).toEqual([]);
        expect(now.escorts).toEqual(both);
    });

    it('hypergate lift-off: the fighter names a saved carrier, and the queue is kept', async () => {
        const b = bench('gateMap', false, true);
        await b.frame();
        expect(b.state.state.kind).toBe('inSpace');
        expect(b.seen.filter(s => s.parent !== 'resolves').map(s => s.at)).toEqual([]);
        expect(b.seen.filter(s => s.auto !== 1 && !/add#[2-9]|refund/.test(s.at)).map(s => s.at))
            .toEqual([]);
    });
    it('hypergate lift-off refused: everything back where it was, held once meanwhile', async () => {
        const b = bench('gateMap', false, true);
        b.knobs.refuse = 1;
        expect((await b.frame())?.message).toBe('refused');
        expect(b.seen.filter(s => s.escorts.join() !== both.join() || s.auto !== 1)
            .map(s => s.at)).toEqual([]);
        b.probe('after failure');
        const after = b.seen[b.seen.length - 1];
        expect([after.escorts, after.auto]).toEqual([both, 1]);
        expect(b.state.state.kind).toBe('gateMap');
        expect(b.fleet.landed.length).toBe(2);
        expect(b.player.components.get(PendingAutoAbortShipsComponent)?.length).toBe(1);
        // ...and the retry lifts off with them.
        await b.frame();
        expect(b.state.state.kind).toBe('inSpace');
        expect(b.fleet.landed).toEqual([]);
    });
});
