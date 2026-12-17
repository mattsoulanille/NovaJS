import 'jasmine';
import { Angle } from 'nova_ecs/datatypes/angle';
import { Position } from 'nova_ecs/datatypes/position';
import { Vector } from 'nova_ecs/datatypes/vector';
import { MovementStateComponent } from 'nova_ecs/plugins/movement_plugin';
import { MultiplayerData } from 'nova_ecs/plugins/multiplayer_plugin';
import { SerializerResource } from 'nova_ecs/plugins/serializer_plugin';
import { v4 } from 'uuid';
import {
    getIntegrationGameData, makeSimulationBridgeHarness,
} from '../../communication/simulation_test_fixture.js';
import { MissionUniverse } from '../../spaceport/mission_universe.js';
import {
    buildDeferredAutoAbort, buildShipMissionAccept, buildShipMissionOffer,
} from '../../spaceport/ship_mission_accept.js';
import { shipOfferConsequence } from '../../spaceport/ship_mission_offer.js';
import { BoardedComponent } from '../ship/index.js';
import { CargoComponent } from '../ship/index.js';
import { DisabledComponent } from '../ship/index.js';
import {
    completeEntity, loadEntityGameData, loadShipGameData,
} from '../spawn/index.js';
import { WeaponEntries } from '../combat/index.js';
import { FuelComponent } from '../ship/index.js';
import { JUMP_DISTANCE } from '../travel/index.js';
import {
    applyAbortMission, applyAcceptMission, ShipOfferSpentComponent,
} from './mission_accept.js';
import { buildAcceptedMissionShips } from './mission_ship_spawn.js';
import { MissionShipComponent } from '../player/index.js';
import { GOAL_RESCUE } from '../player/index.js';
import { ActiveRanksComponent, ControlBitsComponent } from '../ncb/index.js';
import { makeNpcShip } from '../spawn/index.js';
import { NpcComponent } from '../npc/index.js';
import { PersComponent } from '../spawn/index.js';
import {
    CreditsComponent, GameDateComponent, MissionsComponent,
} from '../player/index.js';
import { CombatRatingComponent } from '../reputation/index.js';
import { ShipComponent } from '../ship/index.js';
import { SystemHoldComponent, waitingForRescue } from '../npc/index.js';
import { TargetComponent } from '../ship/index.js';
import { DisplayAssetDataInterface } from '../../client/gamedata/display_asset_data.js';
import { statusQuoteLine } from '../../display/ship_mission_offer_plugin.js';
import { Entity } from 'nova_ecs/entity';
import { PendingMissionJumpComponent } from '../player/index.js';
import { SIMULATION_STEP_MS } from '../make_system.js';

/** The tick a ship still in hyperspace arrives on, counted from now:
 * MissionShipTrackSystem's own countdown of its drawn delay. */
function jumpInTicks(ship: Entity): number {
    let left = ship.components.get(PendingMissionJumpComponent)!.remainingMs;
    let ticks = 0;
    while (left > 0) {
        left -= SIMULATION_STEP_MS;
        ticks++;
    }
    return ticks;
}

/**
 * ============================================================================
 * The whole Refuel Trader loop, in a stepping world
 * ============================================================================
 *
 * Stock mïsn 141 / 650 / 651 / 652 are the missions everything in this
 * feature has to work at once for, so this drives all of it end to end
 * against the real game files and a real simulation world:
 *
 *   hail        a përs (nova:225) flying a Civvies hull in the system
 *   dialog      buildShipMissionOffer resolves mïsn 141 from its
 *               LinkMission (AvailLoc 2)
 *   accept      buildShipMissionAccept bakes the acceptance, and
 *               buildAcceptedMissionShips builds the mission's ONE
 *               special ship at the trader's own position (përs Flags
 *               0x0040, "replace it with this ship while removing this
 *               one from play")
 *   replaced    applyAcceptMission inserts the replacement and deletes
 *               the trader on the SAME tick
 *   waiting     not the Bible's ShipGoal-5 hulk: the original's
 *               replacement reads "Waiting" from the accept on, held still,
 *               and the player's target stays on it (reference "The
 *               Refuel Trader rescue", 2026-11-27)
 *   board       the player boards it (no plunder dialog: rescue_board.ts)
 *   auto-abort  mïsn Flags 0x0001 deferred: Flags2 0x0002 pays the 2000
 *               credits, Flags 0x0008 takes the 100 units of fuel, and
 *               the player-local half is marked pending
 *   flies off   the rescue lifts the disable and the trader goes on its way
 *
 * The display layer between "hail" and "accept" is a popup and a button;
 * everything either side of it is here.
 */

/** The hailed përs, its hull, and the accept record the player's press
 * would produce — the whole of what the display would have done. */
async function hailTheTrader(persId = 'nova:225',
    /** The trader's velocity at the accept (the replacement inherits it). */
    velocity?: Vector) {
    const harness = await makeSimulationBridgeHarness(getIntegrationGameData());
    const { world, shipUuid, systemId } = harness;
    const gameData = await getIntegrationGameData();
    const universe = MissionUniverse.shared(gameData);
    await universe.load();
    const pers = await gameData.data.Pers.get(persId);

    // The trader, flying where the player found it. A real përs hull:
    // PersComponent is what the display reads to know who it is.
    const persShip = await gameData.data.Ship.get(pers.ship);
    const berth = new Position(700, -300);
    const trader = makeNpcShip(persShip, pers.aiType, pers.govt,
        berth, new Angle(0.5), new Vector(0, 0));
    trader.components.set(PersComponent,
        { id: persId, name: pers.name, subtitle: pers.subtitle });
    trader.components.set(MultiplayerData, { owner: 'server' });
    const traderUuid = v4();
    await completeEntity(world, trader);
    world.entities.set(traderUuid, trader);

    // The player, with the state a mission session reads.
    const player = world.entities.get(shipUuid)!;
    player.components.set(GameDateComponent,
        { day: 23, month: 6, year: 1177 });
    player.components.set(CreditsComponent, { credits: 25_000 });
    player.components.set(ControlBitsComponent, new Set());
    player.components.set(ActiveRanksComponent, new Set());
    player.components.set(MissionsComponent, new Map());
    player.components.set(CargoComponent, new Map());
    player.components.set(CombatRatingComponent, { kills: 0 });
    for (let i = 0; i < 30; i++) {
        world.step();
        await new Promise(resolve => setImmediate(resolve));
    }

    const offer = await buildShipMissionOffer(player, pers, 'hail',
        gameData, universe, { systemId });
    if (!offer) {
        throw new Error(`${persId} offered nothing`);
    }
    const consequence = shipOfferConsequence(pers);
    const accept = await buildShipMissionAccept(player, offer, gameData,
        universe, {
        offeredBy: traderUuid, systemId,
        ...(consequence === 'stay' ? {} : { offeredByFate: consequence }),
    });
    if (!accept) {
        throw new Error(`${persId}'s offer could not be accepted`);
    }
    const movement = trader.components.get(MovementStateComponent)!;
    if (velocity) {
        movement.velocity = velocity;
    }
    const ships = await buildAcceptedMissionShips(offer.data.id,
        accept.shipSource, shipUuid, systemId, gameData, universe, {
        replace: {
            position: movement.position,
            rotation: movement.rotation,
            velocity: movement.velocity,
            preferShipId: trader.components.get(ShipComponent)?.id,
        },
    });

    // Staged before they can land, as the host's acceptMission stages
    // them before scheduling (simulation_bridge_host.ts): applying the
    // acceptance must be synchronous on every world, so each ship's
    // game-data closure — and this world's weapon entries — is loaded
    // first. Applying it unstaged is the #279 pattern: the ship arms
    // (and its hull attaches) on whichever tick the shared cache's
    // warmth allows, differently per run.
    for (const ship of ships) {
        await loadEntityGameData(world, ship);
    }

    // What browser.ts does with the pair: encode the ships onto the
    // record so the whole acceptance is one input.
    const serializer = world.resources.get(SerializerResource)!;
    const shipUuids = ships.map(() => v4());
    const record = {
        ...accept.record,
        ships: ships.map((ship, i) => ({
            uuid: shipUuids[i],
            entity: serializer.encode(ship),
        })),
    };

    return {
        world, player, playerUuid: shipUuid, trader, traderUuid,
        berth: movement.position, record, offer, accept,
        shipUuids, gameData,
    };
}

describe('the Refuel Trader, hail to undock (mïsn 141)', () => {
    it('shows an offer whose text is the trader asking for fuel',
        async () => {
            const { offer } = await hailTheTrader();
            expect(offer.data.id).toEqual('nova:141');
            expect(offer.data.offerText)
                .toContain('Can you help me out with enough energy');
            // Invisible (mïsn Flags 0x0400) but it still has its offer
            // text, and it cannot be refused into a mission list — it is
            // the deferred auto-abort kind.
            expect(offer.data.flags.invisible).toBeTrue();
            expect(offer.data.flags.cantRefuse).toBeFalse();
        }, 30_000);

    it('says "Ready for docking" on the status line at the accept '
        + '(OnAccept Q25057; reference "The Refuel Trader rescue", 2026-11-27)',
        async () => {
            const { accept, gameData } = await hailTheTrader();
            // In flight Qxxx has no stellar to leave: only its message.
            expect(accept.statusQuotes)
                .toEqual([{ stringId: 25057, prefix: 'nova' }]);
            const strings = (await gameData.data.StringTable
                .get('nova:25057')).strings;
            const assets = { data: { StringTable: { get: async (id: string) => {
                if (id !== 'nova:25057') {
                    throw new Error(`no ${id}`);
                }
                return { strings };
            } } } } as unknown as DisplayAssetDataInterface;
            expect(await statusQuoteLine(assets, 25057, 'nova'))
                .toEqual('<OSN>: Ready for docking, <PSN>.');
            // A plug-in's own table when stock has none.
            expect(await statusQuoteLine(assets, 999, 'nova')).toBeUndefined();
        }, 30_000);

    it('replaces the trader with a WAITING rescue ship in its own berth, '
        + 'and keeps it targeted (reference "The Refuel Trader rescue", '
        + '2026-11-27)',
        async () => {
            const { world, player, trader, traderUuid, berth, record,
                shipUuids } = await hailTheTrader('nova:225',
                    new Vector(60, -20));
            expect(record.offeredByFate).toEqual('replace');
            expect(record.ships.length).toEqual(1);
            // The player hailed the trader, so it is the player's target.
            player.components.get(TargetComponent)!.target = traderUuid;

            applyAcceptMission(world, undefined, record);

            // The trader is gone from play, in the same apply that put
            // its replacement in: nothing was ever pulled out and put
            // back (Matthew's ruling).
            expect(world.entities.has(traderUuid)).toBeFalse();
            expect(trader.components.has(ShipOfferSpentComponent)).toBeTrue();
            // ...and the player's target moved with it: the original
            // never drops it at the swap.
            expect(player.components.get(TargetComponent)!.target)
                .toEqual(shipUuids[0]);

            const rescue = world.entities.get(shipUuids[0])!;
            expect(rescue).toBeDefined();
            const where = rescue.components.get(MovementStateComponent)!;
            expect(where.position.x).toEqual(berth.x);
            expect(where.position.y).toEqual(berth.y);
            expect(rescue.components.get(MissionShipComponent)?.mission)
                .toEqual('nova:141');
            // ...and it is HELD here until it has been refuelled
            // (Matthew: the ship you must rescue must not leave before
            // you rescue it). See system_hold.ts.
            expect(rescue.components.get(SystemHoldComponent))
                .toEqual({ reason: 'rescue' });

            // WAITING, not adrift: the target pane reads "Waiting" (not
            // "Disabled"), and it comes to a stop where it was.
            for (let i = 0; i < 240; i++) {
                world.step();
                if (i < 30) {
                    await new Promise(resolve => setImmediate(resolve));
                }
            }
            const after = world.entities.get(shipUuids[0])!;
            expect(after.components.has(DisabledComponent)).toBeFalse();
            expect(waitingForRescue(after)).toBeTrue();
            expect(after.components.get(MovementStateComponent)!
                .velocity.length).toBeLessThan(1);
            expect(player.components.get(TargetComponent)!.target)
                .toEqual(shipUuids[0]);
        }, 30_000);

    it('pays, takes the 100 fuel, and lets the trader go when boarded',
        async () => {
            const { world, player, playerUuid, record, shipUuids } =
                await hailTheTrader();
            applyAcceptMission(world, undefined, record);
            for (let i = 0; i < 30; i++) {
                world.step();
                await new Promise(resolve => setImmediate(resolve));
            }
            const active = player.components.get(MissionsComponent)!
                .get('nova:141')!;
            expect(active.shipObjective!.goal).toEqual(GOAL_RESCUE);
            expect(active.autoAbortOnBoard).toBeTrue();

            const fuel = player.components.get(FuelComponent)!;
            fuel.current = fuel.max;
            const fuelBefore = fuel.current;
            const creditsBefore =
                player.components.get(CreditsComponent)!.credits;

            // The boarding itself: the durable record the sim's boarding
            // plugin writes, which is what the mission goal reads.
            world.entities.get(shipUuids[0])!.components
                .set(BoardedComponent,
                    { boarder: playerUuid, plundered: true });
            for (let i = 0; i < 10; i++) {
                world.step();
            }

            // mïsn Flags2 0x0002 "apply mission Pay on auto-abort": 2000.
            expect(player.components.get(CreditsComponent)!.credits)
                .toEqual(creditsBefore + 2000);
            // mïsn Flags 0x0008 "takes away 100 units of fuel": the fuel
            // you just handed over.
            expect(player.components.get(FuelComponent)!.current)
                .toEqual(fuelBefore - 100);
            // The player-local half (OnAbort, dropping the mission, the
            // popup) runs at the next date advance.
            const after = player.components.get(MissionsComponent)!
                .get('nova:141')!;
            expect(after.autoAbortPending).toBeTrue();
            expect(after.shipObjective!.complete).toBeTrue();
            // Rescued: refuelled and on its way, no longer a hulk — and
            // free to leave the system now that it has its fuel, so the
            // in-system hold goes with the disable.
            expect(world.entities.get(shipUuids[0])!
                .components.has(DisabledComponent)).toBeFalse();
            expect(world.entities.get(shipUuids[0])!
                .components.has(SystemHoldComponent)).toBeFalse();
        }, 30_000);

    it('ends the mission at the board, in flight, and leaves the boarded '
        + 'ship in place (reference "The deferred (përs) auto-abort (R16), '
        + 'wave 43")', async () => {
            const { world, player, playerUuid, record, shipUuids, gameData } =
                await hailTheTrader();
            const universe = MissionUniverse.shared(gameData);
            applyAcceptMission(world, undefined, record);
            for (let i = 0; i < 30; i++) {
                world.step();
                await new Promise(resolve => setImmediate(resolve));
            }
            // Not pending before the board: nothing to send.
            expect(await buildDeferredAutoAbort(player, 'nova:141',
                gameData, universe)).toBeNull();
            const dateBefore = { ...player.components.get(GameDateComponent)! };

            world.entities.get(shipUuids[0])!.components
                .set(BoardedComponent,
                    { boarder: playerUuid, plundered: true });
            for (let i = 0; i < 10; i++) {
                world.step();
            }
            expect(player.components.get(MissionsComponent)!
                .get('nova:141')!.autoAbortPending).toBeTrue();

            // The owner's display builds the abort off its mirror and
            // sends it as an in-flight abort record.
            const abort = await buildDeferredAutoAbort(player, 'nova:141',
                gameData, universe);
            expect(abort).not.toBeNull();
            expect(abort!.record.missionId).toEqual('nova:141');
            // Stock mïsn 141 has DatePostInc 0: no date in the record.
            expect(abort!.record.dateDelta).toBeUndefined();
            applyAbortMission(world, undefined, abort!.record);
            expect(player.components.get(MissionsComponent)!.has('nova:141'))
                .toBeFalse();
            expect(player.components.get(GameDateComponent))
                .toEqual(dateBefore);

            // The boarded ship stays, an ordinary ship now (untethered:
            // no longer the mission's), rather than vanishing with it.
            for (let i = 0; i < 10; i++) {
                world.step();
            }
            const rescued = world.entities.get(shipUuids[0]);
            expect(rescued).toBeDefined();
            expect(rescued!.components.get(MissionShipComponent)?.untethered)
                .toBeTrue();
            // A replay is a no-op.
            applyAbortMission(world, undefined, abort!.record);
            expect(world.entities.has(shipUuids[0])).toBeTrue();
        }, 30_000);

    it('will not offer again from a hull whose offer is spent',
        async () => {
            // The display reads the same marker, so the second hail opens
            // the ordinary comm dialog instead.
            const { world, record, trader, traderUuid, gameData } =
                await hailTheTrader();
            // A 'stay' variant of the same record, so the hull survives
            // to be asked twice.
            const { offeredByFate, ...stays } = record;
            void offeredByFate;
            // Stranded until somebody takes the job off her hands — the
            // spawner stamps this on every rescue-offering përs.
            trader.components.set(SystemHoldComponent,
                { reason: 'shipOffer' });
            applyAcceptMission(world, undefined, stays);
            expect(world.entities.has(traderUuid)).toBeTrue();
            expect(trader.components.get(ShipOfferSpentComponent)?.missionId)
                .toEqual('nova:141');
            // The offer is off the table, so the hold is released and the
            // person may go about her business again.
            expect(trader.components.has(SystemHoldComponent)).toBeFalse();
            void gameData;
        }, 30_000);
});

describe('the Derelict Decoy trap, boarded (mïsn 133)', () => {
    it('springs four pirates on the player, with no mission to show for it',
        async () => {
            // përs 156 "Drifting Derelict" offers mïsn 133 when BOARDED
            // (Flags 0x0200). The mission auto-aborts the instant it is
            // accepted, so the player's list never changes — the four
            // ShipDude 133 ("Pirate") ships, ShipBehav 0 ("always attack
            // the player") and ShipStart 1 ("jump in from hyperspace"),
            // are the entire content.
            const harness = await makeSimulationBridgeHarness(getIntegrationGameData());
            const { world, shipUuid, systemId } = harness;
            const gameData = await getIntegrationGameData();
            const universe = MissionUniverse.shared(gameData);
            await universe.load();
            const pers = await gameData.data.Pers.get('nova:156');
            expect(pers.flags.offerMissionOnBoarding).toBeTrue();

            const player = world.entities.get(shipUuid)!;
            player.components.set(GameDateComponent,
                { day: 23, month: 6, year: 1177 });
            player.components.set(CreditsComponent, { credits: 25_000 });
            player.components.set(ControlBitsComponent, new Set());
            player.components.set(ActiveRanksComponent, new Set());
            player.components.set(MissionsComponent, new Map());
            player.components.set(CargoComponent, new Map());
            player.components.set(CombatRatingComponent, { kills: 0 });

            const derelictUuid = v4();
            world.entities.set(derelictUuid, (() => {
                const hull = makeNpcShip(
                    gameData.data.Ship.getCached(pers.ship)!,
                    pers.aiType, pers.govt, new Position(0, 200),
                    new Angle(0), new Vector(0, 0));
                hull.components.set(PersComponent,
                    { id: 'nova:156', name: pers.name, subtitle: '' });
                hull.components.set(DisabledComponent,
                    { repairAt: null, hulk: true });
                hull.components.set(MultiplayerData, { owner: 'server' });
                return hull;
            })());
            await completeEntity(world, world.entities.get(derelictUuid)!);
            for (let i = 0; i < 20; i++) {
                world.step();
                await new Promise(resolve => setImmediate(resolve));
            }

            const offer = await buildShipMissionOffer(player, pers, 'board',
                gameData, universe, { systemId });
            expect(offer).not.toBeNull();
            const accept = await buildShipMissionAccept(player, offer!,
                gameData, universe,
                { offeredBy: derelictUuid, systemId });
            expect(accept!.record.autoAborted).toBeTrue();

            const ships = await buildAcceptedMissionShips('nova:133',
                accept!.shipSource, shipUuid, systemId, gameData, universe);
            expect(ships.length).toEqual(4);
            // Staged before they land, as the host's acceptMission
            // stages them before scheduling (simulation_bridge_host.ts).
            // Inserting them unstaged was the #279 pattern: with the
            // shared cache warm from earlier specs the pirates built
            // their weapon entries on a load-timing-dependent tick, and
            // cold they never armed at all within the steps below.
            for (const ship of ships) {
                await loadEntityGameData(world, ship);
            }
            const serializer = world.resources.get(SerializerResource)!;
            const pirateUuids = ships.map(() => v4());
            applyAcceptMission(world, undefined, {
                ...accept!.record,
                ships: ships.map((ship, i) => ({
                    uuid: pirateUuids[i],
                    entity: serializer.encode(ship),
                })),
            });

            // Synchronously fireable on the tick they land: every weapon
            // of the pirate class has its entry in THIS world already.
            const weaponEntries = world.resources.get(WeaponEntries)!;
            for (const ship of ships) {
                const classId = ship.components.get(ShipComponent)!.id;
                for (const weaponId of await loadShipGameData(gameData, classId)) {
                    expect(weaponEntries.getCached(weaponId))
                        .withContext(`${classId}'s ${weaponId} staged`)
                        .toBeDefined();
                }
            }

            // No mission — it aborted on acceptance — but four pirates,
            // already aggressed at the player who took the bait.
            expect(player.components.get(MissionsComponent)!.size).toEqual(0);
            for (const uuid of pirateUuids) {
                const pirate = world.entities.get(uuid);
                expect(pirate).withContext(uuid).toBeDefined();
                expect(pirate!.components.get(NpcComponent)?.aggressor)
                    .toEqual(shipUuid);
                expect(pirate!.components.get(TargetComponent)?.target)
                    .toEqual(shipUuid);
            }
            // The auto-aborted ambush stays off radar until its delay
            // expires. In particular, the ordinary ship movement provider
            // must not give the pirates random positions on the first tick.
            // Each drew its own delay, and arrives on exactly its own tick.
            const arrivals = new Map(pirateUuids.map(uuid =>
                [uuid, jumpInTicks(world.entities.get(uuid)!)]));
            const last = Math.max(...arrivals.values());
            for (let tick = 1; tick <= last; tick++) {
                world.step();
                for (const [uuid, arrival] of arrivals) {
                    expect(world.entities.get(uuid)!.components
                        .has(MovementStateComponent))
                        .withContext(`${uuid} at tick ${tick}`)
                        .toBe(tick >= arrival);
                }
            }
            // ShipStart 1, "jump in from hyperspace": they arrive at the
            // jump ring and fly in, rather than materialising next to the
            // player. Every one of them is exactly JUMP_DISTANCE plus its
            // own approach margin from the middle (jumpInState), which is
            // well outside the scatter box a ShipStart 0 spawn uses.
            for (const uuid of pirateUuids) {
                const at = world.entities.get(uuid)!
                    .components.get(MovementStateComponent)!.position;
                expect(Math.hypot(at.x, at.y))
                    .withContext(uuid).toBeGreaterThan(JUMP_DISTANCE);
                // ...and heading inward, not drifting.
                const towards = world.entities.get(uuid)!
                    .components.get(MovementStateComponent)!.velocity;
                expect(at.x * towards.x + at.y * towards.y)
                    .withContext(uuid).toBeLessThan(0);
            }
            // And the trap cannot be sprung twice off the same wreck.
            expect(world.entities.get(derelictUuid)!
                .components.has(ShipOfferSpentComponent)).toBeTrue();

            // THE TRAP MUST SURVIVE: the mission auto-aborted at accept and
            // never joins the player's missions, so the ambush must not be
            // swept away by MissionShipCleanupSystem on the next ticks
            // (review r11 HIGH — 4 present after apply, 0 after 10 steps).
            for (let i = 0; i < 20; i++) {
                world.step();
            }
            for (const uuid of pirateUuids) {
                expect(world.entities.get(uuid))
                    .withContext(`${uuid} after 20 steps`).toBeDefined();
            }
        }, 30_000);
});
