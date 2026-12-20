import 'jasmine';
import { MockGameData } from 'novadatainterface/mock_game_data';
import { getDefaultPlanetData } from 'novadatainterface/planet_data';
import { getDefaultShipData, ShipData } from 'novadatainterface/ship_data';
import { Angle } from 'nova_ecs/datatypes/angle';
import { Position } from 'nova_ecs/datatypes/position';
import { Vector } from 'nova_ecs/datatypes/vector';
import { Entity } from 'nova_ecs/entity';
import { MovementStateComponent } from 'nova_ecs/plugins/movement_plugin';
import { World } from 'nova_ecs/world';
import {
    SimulationBridgeClosedError,
} from '../communication/async_simulation_bridge_client.js';
import { OpenSpaceportEvent } from '../display/spaceport_plugin.js';
import {
    decodeSave, encodeSave, restorePlayerState,
} from '../nova_plugin/pilot/index.js';
import {
    PlayerEscortComponent, CreditsComponent, NO_DEAL,
} from '../nova_plugin/player/index.js';
import {
    PendingEscortsComponent, pendingHires, setPendingHireCargo,
} from '../spaceport/pending_escorts.js';
import {
    ShipComponent, ShipDataComponent, TargetComponent, WeaponsStateComponent,
} from '../nova_plugin/ship/index.js';
import { CarriedEscort } from '../spaceport/landed_escorts.js';
import {
    ClientStateSlot, dockedShip, launchingEntity, LiveSystem, requestLaunch,
} from './client_state.js';
import {
    LAUNCH_ATTEMPTS, LAUNCH_FAILED_NOTICE, runDockingFrame,
} from './docking.js';
import { FleetLedger } from './fleet_ledger.js';
import { PlayerPersistence } from './player_save.js';
import type { ClientRuntime } from './runtime.js';

/**
 * ============================================================================
 * THE DOCKING FRAME AND THE ESCORT DEALS: nothing settles, nothing lifts
 * off, until the spaceport has resolved its Leave
 * ============================================================================
 *
 * Ruling #249: the escort deals the player queued over the comm channel
 * settle in the SPACEPORT'S Leave, which shows the player a report and
 * resolves its show() — and so LeaveSpaceportEvent, and so `launching`
 * — only once that report is closed. The client's docking frame used to
 * settle them itself on every docked frame at a shipyard; it no longer
 * touches them at all. These specs pin the client half of the ordering:
 *
 *   - a frame that runs while the player is landed (the report is up, or
 *     they are still shopping) inserts nothing and settles nothing, at a
 *     shipyard or anywhere else;
 *   - the insertion records are built only once `launching` is set, i.e.
 *     after the spaceport resolved — player first, then the roster.
 *
 * The spaceport half (the report is shown before show() resolves, and
 * the settlement lands on the hull that lifts off) is in
 * spaceport/landed_seams_integration_test.ts.
 */
describe('the docking frame while landed (ruling #249)', () => {
    const SYSTEM = 'nova:128';
    const PLANET = 'nova:128';
    const PLAYER = 'player-uuid';
    const HULL = 'nova:128';
    const ESCORT_SHIP = 'nova:130';

    function movement() {
        return {
            accelerating: 0, position: new Position(0, 0),
            rotation: new Angle(0), turnBack: false, turning: 0,
            velocity: new Vector(0, 0),
        };
    }

    function gameData(): MockGameData {
        const data = new MockGameData();
        data.data.Planet.map.set(PLANET, {
            ...getDefaultPlanetData(), id: PLANET, name: 'Shipyard World',
            flags: { ...getDefaultPlanetData().flags, hasShipyard: true },
        });
        const escortHull: ShipData = {
            ...getDefaultShipData(), id: ESCORT_SHIP, price: 100_000,
            escortSellValue: 40_000,
        };
        data.data.Ship.map.set(HULL, { ...getDefaultShipData(), id: HULL });
        data.data.Ship.map.set(ESCORT_SHIP, escortHull);
        return data;
    }

    /**
     * A client docked at a shipyard with one captured escort on the
     * landed roster and a sale queued against it, over a bridge that
     * records every insertion.
     */
    function bench() {
        const inserted: string[] = [];
        const bridge = {
            addEntity: async (uuid: string) => { inserted.push(uuid); },
            removeEntity: async () => undefined,
        };
        const world = new World('display');
        const live = { systemId: SYSTEM, world, bridge } as unknown as LiveSystem;
        const data = gameData();
        const player = new Entity('player')
            .addComponent(ShipComponent, { id: HULL })
            .addComponent(CreditsComponent, { credits: 1_000 })
            .addComponent(MovementStateComponent, movement());
        const escort: CarriedEscort = {
            player: PLAYER, uuid: 'escort-1',
            entity: new Entity('escort')
                .addComponent(ShipComponent, { id: ESCORT_SHIP })
                .addComponent(ShipDataComponent, data.data.Ship.map.get(ESCORT_SHIP)!)
                .addComponent(MovementStateComponent, movement())
                .addComponent(PlayerEscortComponent, {
                    player: PLAYER, parent: PLAYER, provenance: 'captured',
                    deal: { kind: 'sale' },
                }),
        };
        const fleet = new FleetLedger();
        fleet.landed.push(escort);
        const state = new ClientStateSlot({
            kind: 'landed', system: live,
            ship: { uuid: PLAYER, entity: player, planetId: PLANET },
        });
        const runtime = {
            state, fleet, gameData: data, communicator: { uuid: 'peer-1' },
        } as unknown as ClientRuntime;
        return { runtime, live, inserted, player, escort, fleet, state };
    }

    it('inserts nothing and settles nothing while the player is landed — '
        + 'even at a shipyard, even with a deal queued', async () => {
            const { runtime, live, inserted, player, escort, fleet, state }
                = bench();
            for (let frame = 0; frame < 3; frame++) {
                await runDockingFrame(runtime, live);
            }
            expect(inserted).toEqual([]);
            expect(state.state.kind).toBe('landed');
            // The deal is still queued, the escort still on the roster,
            // and not a credit has moved: settlement is the spaceport's
            // Leave, not the frame loop's.
            expect(fleet.landed).toEqual([escort]);
            expect(escort.entity.components.get(PlayerEscortComponent)!
                .deal).toEqual({ kind: 'sale' });
            expect(player.components.get(CreditsComponent)!.credits)
                .toBe(1_000);
        });

    it('builds the insertion records only once the spaceport has resolved '
        + 'its Leave (`launching` set): player first, then the roster',
        async () => {
            const { runtime, live, inserted, player, fleet, state } = bench();
            // The spaceport's show() resolved (the report was closed):
            // LeaveSpaceportEvent -> requestLaunch.
            state.apply(s => requestLaunch(s, player));
            await runDockingFrame(runtime, live);
            expect(inserted.length).toBe(2);
            expect(inserted[0]).toBe(PLAYER);
            expect(state.state.kind).toBe('inSpace');
            expect(fleet.landed).toEqual([]);
        });
});

describe('docking at a hypergate', () => {
    it('lets go of the pilot\'s trigger and drops his lock, so he does not '
        + 'come out of the far gate shooting', async () => {
            const world = new World('display');
            const live = {
                systemId: 'nova:128', world,
                bridge: { removeEntity: async () => undefined },
            } as unknown as LiveSystem;
            // Space held as he touched the gate; its key-up will reach no
            // ship while he is docked.
            const player = new Entity('player')
                .addComponent(WeaponsStateComponent, new Map([
                    ['nova:128', {
                        count: 1, firing: true, fireGroup: 'primary',
                        target: 'raider',
                    }],
                ]))
                .addComponent(TargetComponent, { target: 'raider' });
            const state = new ClientStateSlot({
                kind: 'gateLanding', system: live,
                ship: {
                    uuid: 'player-uuid', entity: player, planetId: 'nova:130',
                },
            });
            const runtime = {
                state, fleet: new FleetLedger(), gameData: new MockGameData(),
                communicator: { uuid: 'peer-1' },
            } as unknown as ClientRuntime;

            await runDockingFrame(runtime, live);

            expect(state.state.kind).toBe('gateMap');
            expect([...player.components.get(WeaponsStateComponent)!
                .values()]).toEqual(
                [{ count: 1, firing: false, fireGroup: 'primary' }]);
            expect(player.components.get(TargetComponent)?.target)
                .toBeUndefined();
        });
});

/**
 * ============================================================================
 * A LIFT-OFF THAT FAILS LOSES NOTHING, AND DOES NOT RETRY FOR EVER
 * (issue #341)
 * ============================================================================
 *
 * Three things the September never-drop fix (#31) left:
 *
 *  1. The bar's hires were popped off the launching hull and the escorts'
 *     restock awaited BEFORE the launch block's try, so a restock that
 *     rejected (a failed fetch) lost the hires — paid for at the bar.
 *  2. A launch that fails every time was retried on every pump frame, with
 *     the spaceport closed and nothing on screen. It is now tried
 *     LAUNCH_ATTEMPTS times, then abandoned: back to `landed`, and the
 *     spaceport reopens with a notice.
 *  3. The "Departed" checkpoint is a save of the launching hull, and the
 *     save did not carry the hires (`pendingHires` now does).
 */
describe('a spaceport lift-off that fails (issue #341)', () => {
    const SYSTEM = 'nova:128';
    const PLANET = 'nova:128';
    const PLAYER = 'player-uuid';
    const HULL = 'nova:128';
    const ESCORT_SHIP = 'nova:130';
    const HIRE_SHIP = 'nova:131';

    function movement() {
        return {
            accelerating: 0, position: new Position(0, 0),
            rotation: new Angle(0), turnBack: false, turning: 0,
            velocity: new Vector(0, 0),
        };
    }

    /**
     * A pilot docked with one hired escort on the landed roster and two
     * pilots hired at the bar this landing, the second with 5 tons in its
     * hold; the spaceport's Leave has resolved (`launching`). `addEntity`
     * and the escort hull's data can each be made to fail.
     */
    function bench() {
        const inserted: string[] = [];
        const opened: { relaunchNotice?: string, ship: Entity }[] = [];
        const failing = { addEntity: 0, escortHull: 0 };
        const attempts = { addEntity: 0 };
        const bridge = {
            addEntity: async (uuid: string) => {
                attempts.addEntity++;
                if (failing.addEntity > 0) {
                    failing.addEntity--;
                    throw new Error('the host refused the entity');
                }
                inserted.push(uuid);
            },
            removeEntity: async () => undefined,
        };
        const world = new World('display');
        world.events.get(OpenSpaceportEvent).subscribe(({ data }) => {
            opened.push({
                ship: data.ship,
                ...(data.relaunchNotice === undefined ? {}
                    : { relaunchNotice: data.relaunchNotice }),
            });
        });
        const live = { systemId: SYSTEM, world, bridge } as unknown as LiveSystem;
        const data = new MockGameData();
        data.data.Planet.map.set(PLANET, {
            ...getDefaultPlanetData(), id: PLANET, name: 'Port',
        });
        for (const id of [HULL, ESCORT_SHIP, HIRE_SHIP]) {
            data.data.Ship.map.set(id, { ...getDefaultShipData(), id });
        }
        // The landed escort's restock reads its hull's data first
        // (escort_restock.ts stockAmmoOf): the fetch that can fail.
        const getShip = data.data.Ship.get.bind(data.data.Ship);
        data.data.Ship.get = async (id: string) => {
            if (id === ESCORT_SHIP && failing.escortHull > 0) {
                failing.escortHull--;
                throw new Error('fetch failed');
            }
            return getShip(id);
        };
        const player = new Entity('player')
            .addComponent(ShipComponent, { id: HULL })
            .addComponent(CreditsComponent, { credits: 1_000 })
            .addComponent(MovementStateComponent, movement());
        player.components.set(PendingEscortsComponent, [HIRE_SHIP, HIRE_SHIP]);
        setPendingHireCargo(player, 1, new Map([['cargo:0', 5]]));
        const escort: CarriedEscort = {
            player: PLAYER, uuid: 'escort-1',
            entity: new Entity('escort')
                .addComponent(ShipComponent, { id: ESCORT_SHIP })
                .addComponent(MovementStateComponent, movement())
                .addComponent(PlayerEscortComponent, {
                    player: PLAYER, parent: PLAYER, provenance: 'hired',
                    deal: NO_DEAL,
                }),
        };
        const fleet = new FleetLedger();
        fleet.landed.push(escort);
        const docked = { uuid: PLAYER, entity: player, planetId: PLANET };
        const state = new ClientStateSlot({
            kind: 'landed', system: live, ship: docked,
        });
        state.apply(s => requestLaunch(s, player));
        const runtime = {
            state, fleet, gameData: data, communicator: { uuid: 'peer-1' },
        } as unknown as ClientRuntime;
        /** One pump frame's docking half; whether it threw (the pump logs
         * a throw and goes on). */
        const frame = async () => {
            try {
                await runDockingFrame(runtime, live);
                return undefined;
            } catch (e) {
                return e as Error;
            }
        };
        return {
            runtime, live, inserted, opened, failing, attempts, player,
            escort, fleet, state, frame, docked,
        };
    }

    const HIRES = [
        { shipId: HIRE_SHIP, cargo: new Map() },
        { shipId: HIRE_SHIP, cargo: new Map([['cargo:0', 5]]) },
    ];

    it('keeps the landed roster AND the bar\'s hires when the escorts\' '
        + 'restock rejects, and the next attempt launches them all',
        async () => {
            const { frame, failing, player, escort, fleet, state, inserted }
                = bench();
            failing.escortHull = 1;
            const error = await frame();
            expect(error?.message).toBe('fetch failed');
            // Nothing went in, and nothing is gone: the escort is back on
            // the landed roster, the hires and their holds back on the
            // hull, the launch still asked for.
            expect(inserted).toEqual([]);
            expect(fleet.landed).toEqual([escort]);
            expect(pendingHires(player)).toEqual(HIRES);
            expect(state.state.kind).toBe('landed');
            expect(launchingEntity(state.state)).toBe(player);

            // The fetch works the next time: the launch is tried again
            // after its pause and everything lifts off.
            for (let i = 0; i < 200 && state.state.kind !== 'inSpace'; i++) {
                expect(await frame()).toBeUndefined();
            }
            expect(state.state.kind).toBe('inSpace');
            // The player, the landed escort and the two hires.
            expect(inserted.length).toBe(4);
            expect(inserted[0]).toBe(PLAYER);
            expect(fleet.landed).toEqual([]);
            expect(pendingHires(player)).toEqual([]);
        });

    it('stops after LAUNCH_ATTEMPTS when the player\'s insertion always '
        + 'rejects: the player stays docked, nothing is lost, and the '
        + 'spaceport reopens with a notice', async () => {
            const { frame, failing, attempts, player, escort, fleet, state,
                inserted, opened, docked } = bench();
            failing.addEntity = Infinity;
            let thrown = 0;
            // Far more frames than the retries take.
            for (let i = 0; i < 1000; i++) {
                if (await frame()) {
                    thrown++;
                }
            }
            // Tried LAUNCH_ATTEMPTS times in all, not once a frame; the
            // last failure is handled, not thrown at the pump again.
            expect(attempts.addEntity).toBe(LAUNCH_ATTEMPTS);
            expect(thrown).toBe(LAUNCH_ATTEMPTS - 1);
            expect(inserted).toEqual([]);
            // Docked again, with no launch pending...
            expect(state.state.kind).toBe('landed');
            expect(launchingEntity(state.state)).toBeUndefined();
            expect(dockedShip(state.state)).toBe(docked);
            expect(docked.entity).toBe(player);
            // ...holding everything it had...
            expect(fleet.landed).toEqual([escort]);
            expect(pendingHires(player)).toEqual(HIRES);
            // ...and the spaceport is asked to come back up, once, over
            // the same hull, saying why.
            expect(opened).toEqual([
                { ship: player, relaunchNotice: LAUNCH_FAILED_NOTICE },
            ]);

            // The next Leave starts a fresh count, and can succeed.
            failing.addEntity = 0;
            state.apply(s => requestLaunch(s, player));
            expect(await frame()).toBeUndefined();
            expect(state.state.kind).toBe('inSpace');
            expect(inserted.length).toBe(4);
        });

    it('does not count a launch cut short by a closing bridge', async () => {
        const { runtime, live, attempts, state, opened } = bench();
        (live.bridge as unknown as { addEntity: () => Promise<void> })
            .addEntity = async () => {
                attempts.addEntity++;
                throw new SimulationBridgeClosedError();
            };
        // A transition took the bridge: every frame's launch settles with
        // the closed error, which the pump treats as the frame's end.
        for (let i = 0; i < 10; i++) {
            await expectAsync(runDockingFrame(runtime, live))
                .toBeRejectedWithError(SimulationBridgeClosedError);
        }
        expect(attempts.addEntity).toBe(10);
        expect(launchingEntity(state.state)).toBeDefined();
        expect(opened).toEqual([]);
    });

    it('saves the hires in the "Departed" checkpoint\'s save, and a pilot '
        + 'restored from it has them again', () => {
            const { runtime, player, state } = bench();
            // The save the depart checkpoint is built from: the launching
            // hull, in `landed{launching}` (PlayerPersistence).
            const saves = new PlayerPersistence(state, runtime.fleet,
                runtime.gameData);
            (state.state as { system: { serializer: unknown } }).system
                .serializer = {};
            const save = saves.buildSaveData(player)!;
            expect(save.pendingHires).toEqual([
                { ship: HIRE_SHIP, cargo: [] },
                { ship: HIRE_SHIP, cargo: [['cargo:0', 5]] },
            ]);
            // Through storage and back, onto the hull a load builds.
            const decoded = decodeSave(encodeSave(save))!;
            const restored = new Entity('restored')
                .addComponent(ShipComponent, { id: HULL });
            restorePlayerState(restored, decoded);
            expect(pendingHires(restored)).toEqual(HIRES);
            // A save with none leaves none (and clears a stale list).
            const { pendingHires: _none, ...without } = decoded;
            restorePlayerState(restored, without);
            expect(pendingHires(restored)).toEqual([]);
            expect(restored.components.has(PendingEscortsComponent))
                .toBeFalse();
        });
});
