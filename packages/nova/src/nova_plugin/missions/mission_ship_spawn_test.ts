import 'jasmine';
import { getDefaultDudeData } from 'novadatainterface/dude_data';
import { getDefaultGovtData } from 'novadatainterface/govt_data';
import { getDefaultMissionData, MissionData } from 'novadatainterface/mission_data';
import { getDefaultShipData } from 'novadatainterface/ship_data';
import { getDefaultPlanetData } from 'novadatainterface/planet_data';
import { getDefaultSystemData } from 'novadatainterface/system_data';
import { MockGameData } from 'novadatainterface/mock_game_data';
import { Entity } from 'nova_ecs/entity';
import { DisabledComponent } from '../ship/index.js';
import { countsTowardEscortCap, MAX_ESCORTS } from '../escorts/index.js';
import { FiringGroupComponent } from '../ship/index.js';
import { EscortPayrollComponent } from '../player/index.js';
import { ArmorComponent } from '../ship/index.js';
import {
    MISSION_JUMP_IN_DELAY_MS, MissionShipComponent,
    PendingMissionJumpComponent,
} from '../player/index.js';
import {
    ArrivalBrakeComponent, HYPERSPACE_ARRIVAL_BRAKE_MS,
    HYPERSPACE_ARRIVAL_DISTANCE, HYPERSPACE_ARRIVAL_SPEED,
} from '../travel/index.js';
import { ShipComponent } from '../ship/index.js';
import { Angle } from 'nova_ecs/datatypes/angle';
import { Position } from 'nova_ecs/datatypes/position';
import { Vector } from 'nova_ecs/datatypes/vector';
import { ControlBitsComponent } from '../ncb/index.js';
import {
    buildAcceptedMissionShips,
    buildMissionShipSpawns,
    liveMissionShips,
    MISSION_ALREADY_HERE_DISTANCE,
    MISSION_ARRIVAL_BEARING_JITTER,
    MISSION_ARRIVAL_SPREAD,
    MISSION_SCATTER_HALF_SIZE,
    MISSION_SHIP_NO_DEPART_MS,
    MissionShipUniverse,
} from './mission_ship_spawn.js';
import {
    GOAL_BOARD,
    GOAL_CHASE_OFF,
    GOAL_DESTROY,
    GOAL_DISABLE,
    GOAL_ESCORT,
    GOAL_NONE,
    GOAL_OBSERVE,
    GOAL_RESCUE,
    registerShip,
    shipDied,
    ShipObjective,
} from '../player/index.js';
import { SystemHoldComponent, waitingForRescue } from '../npc/index.js';
import { MovementStateComponent } from 'nova_ecs/plugins/movement_plugin';
import {
    FormationComponent, formationSlotPosition, formationSpacing, NpcComponent,
} from '../npc/index.js';
import {
    ActiveMission, MissionsComponent, PendingAutoAbortShipsComponent,
} from '../player/index.js';
import { TargetComponent } from '../ship/index.js';

const MISSION_ID = 'nova:500';
const OWNER = 'owner-uuid';
const DUDE = 'nova:240';
const SHIP = 'nova:300';

function makeGameData(): MockGameData {
    const gameData = new MockGameData();
    gameData.data.Dude.map.set(DUDE, {
        ...getDefaultDudeData(),
        id: DUDE,
        aiType: 3,
        govt: 'nova:200',
        ships: [{ id: SHIP, weight: 100 }],
    });
    gameData.data.Ship.map.set(SHIP, {
        ...getDefaultShipData(),
        id: SHIP,
        name: 'Test Raider',
    });
    return gameData;
}

function makeUniverse(mission?: MissionData): MissionShipUniverse {
    return {
        getMission: id => mission?.id === id ? mission : undefined,
        systemIdOfPlanet: () => undefined,
        getGovt: () => undefined,
        getSystemInfo: id => ({ id, govt: null, links: [] }),
    };
}

function makeObjective(overrides: Partial<ShipObjective>): ShipObjective {
    return {
        goal: GOAL_DESTROY,
        systemId: 'nova:128',
        shipStart: 0,
        behavior: -1,
        dudeId: DUDE,
        total: 3,
        satisfied: 0,
        complete: false,
        failed: false,
        shipDonePending: false,
        live: new Map(),
        ...overrides,
    };
}

function makePlayer(objective?: ShipObjective,
    mission?: MissionData, shipName?: string,
    shipSubtitle?: string): Entity {
    const active: ActiveMission = {
        id: mission?.id ?? MISSION_ID,
        acceptedDay: 0,
        acceptedAt: 'nova:128',
        travelPlanet: null,
        returnPlanet: null,
        cargoType: -1,
        cargoQty: 0,
        cargoLoaded: false,
        travelDone: false,
        deadlineDay: null,
        ...(objective ? { shipObjective: objective } : {}),
        ...(shipName ? { shipName } : {}),
        ...(shipSubtitle ? { shipSubtitle } : {}),
    };
    const player = new Entity('player');
    player.components.set(MissionsComponent,
        new Map([[active.id, active]]));
    return player;
}

describe('buildMissionShipSpawns', () => {
    describe('an auto-aborted mission\'s pending ships '
        + '(PendingAutoAbortShips)', () => {
            /** A docked pilot with no missions and one queued batch. */
            function playerWithBatch(systemId: string | null) {
                const player = new Entity('player');
                player.components.set(MissionsComponent, new Map());
                player.components.set(PendingAutoAbortShipsComponent, [{
                    missionId: MISSION_ID,
                    shipObjective: makeObjective({ systemId, total: 2 }),
                    travelPlanet: null, returnPlanet: null,
                    shipName: 'Secession TF',
                }]);
                return player;
            }

            it('spawns them at the lift-off, untethered, and takes the batch '
                + 'off the entity', async () => {
                    // ShipSyst -6 (null): wherever the owner is.
                    const player = playerWithBatch(null);
                    const ships = await buildMissionShipSpawns(player, OWNER,
                        'nova:128', makeGameData(), makeUniverse());
                    expect(ships.length).toBe(2);
                    for (const ship of ships) {
                        expect(ship.components.get(MissionShipComponent))
                            .toEqual({
                                mission: MISSION_ID, owner: OWNER,
                                untethered: true, name: 'Secession TF',
                            });
                    }
                    // Drained BEFORE the entity is encoded into its
                    // insertion record: it must not reach a peer, and a
                    // second entry must not spawn the squad again.
                    expect(player.components.has(PendingAutoAbortShipsComponent))
                        .toBe(false);
                    expect((await buildMissionShipSpawns(player, OWNER,
                        'nova:128', makeGameData(), makeUniverse())).length)
                        .toBe(0);
                });

            it('drops a batch bound for another system (the ruling)',
                async () => {
                    const player = playerWithBatch('nova:129');
                    const ships = await buildMissionShipSpawns(player, OWNER,
                        'nova:128', makeGameData(), makeUniverse());
                    expect(ships.length).toBe(0);
                    expect(player.components.has(PendingAutoAbortShipsComponent))
                        .toBe(false);
                });
        });

    it('reserves delayed jump-ins against a second lift-off', async () => {
        const player = makePlayer(makeObjective({ shipStart: 1, total: 1 }));
        const ships = await buildMissionShipSpawns(player, OWNER,
            'nova:128', makeGameData(), makeUniverse());
        expect(ships[0].components.has(PendingMissionJumpComponent)).toBeTrue();
        expect(ships[0].components.has(MovementStateComponent)).toBeFalse();
        const live = liveMissionShips([['incoming', ships[0]]], OWNER);
        expect(await buildMissionShipSpawns(player, OWNER, 'nova:128',
            makeGameData(), makeUniverse(), 0, Math.random, live)).toEqual([]);
    });

    it('draws a delayed jump-in\'s delay from the spawn\'s random, within '
        + 'MISSION_JUMP_IN_DELAY_MS', async () => {
            const delayWith = async (draw: number) => {
                const player = makePlayer(
                    makeObjective({ shipStart: 1, total: 1 }));
                const [ship] = await buildMissionShipSpawns(player, OWNER,
                    'nova:128', makeGameData(), makeUniverse(), 0,
                    () => draw);
                return ship.components.get(PendingMissionJumpComponent)!
                    .remainingMs;
            };
            const { min, max } = MISSION_JUMP_IN_DELAY_MS;
            expect(await delayWith(0)).toBe(min);
            expect(await delayWith(0.5)).toBe(Math.round((min + max) / 2));
            expect(await delayWith(0.9999999)).toBe(max);
        });

    it('spawns the remaining ships in the objective system', async () => {
        const objective = makeObjective({ satisfied: 1 });
        const player = makePlayer(objective);
        const ships = await buildMissionShipSpawns(player, OWNER,
            'nova:128', makeGameData(), makeUniverse());
        expect(ships.length).toBe(2);
        for (const ship of ships) {
            expect(ship.components.get(MissionShipComponent)).toEqual({
                mission: MISSION_ID,
                owner: OWNER,
            });
            // Goal targets must not auto-depart.
            expect(ship.components.get(NpcComponent)?.departAt)
                .toBe(MISSION_SHIP_NO_DEPART_MS);
            // ...and must not leave by any of the routes the timer does
            // not govern either (system_hold.ts). A suppressed departAt
            // alone let "Take Hyperioid Sample"'s board target leave one
            // tick after it spawned, because a trader with no stellar to
            // fly to departs without ever consulting the timer.
            expect(ship.components.get(SystemHoldComponent))
                .toEqual({ reason: 'missionGoal' });
        }
    });

    it('holds every goal but chase-off, observe and none in the system',
        async () => {
        for (const goal of [GOAL_DESTROY, GOAL_DISABLE,
            GOAL_BOARD, GOAL_ESCORT]) {
            const player = makePlayer(makeObjective({ goal, total: 1 }));
            const [ship] = await buildMissionShipSpawns(player, OWNER,
                'nova:128', makeGameData(), makeUniverse());
            expect(ship.components.get(SystemHoldComponent))
                .withContext(`goal ${goal}`)
                .toEqual({ reason: 'missionGoal' });
        }
    });

    it('does not hold a GOAL_NONE ship: nothing would ever release it', async () => {
        // Ambushers and scenery have no goal, so `complete` never flips
        // for them and a hold would outlive the whole mission (review r14
        // M2). They behave like any other ship of their düde.
        const player = makePlayer(makeObjective({ goal: GOAL_NONE, total: 1 }));
        const [ship] = await buildMissionShipSpawns(player, OWNER,
            'nova:128', makeGameData(), makeUniverse());
        expect(ship.components.has(SystemHoldComponent)).toBeFalse();
    });

    describe('a goal-less AI 1 special ship only passes through '
        + '(reference A-series wave 4)', () => {
            function trader(gameData: MockGameData, aiType: number) {
                gameData.data.Dude.map.set(DUDE, {
                    ...gameData.data.Dude.map.get(DUDE)!, aiType,
                });
                return gameData;
            }

            it('marks ShipGoal -1, ShipBehav -1, AI 1', async () => {
                const player = makePlayer(
                    makeObjective({ goal: GOAL_NONE, total: 1 }));
                const [ship] = await buildMissionShipSpawns(player, OWNER,
                    'nova:128', trader(makeGameData(), 1), makeUniverse());
                const npc = ship.components.get(NpcComponent)!;
                expect(npc.passingThrough).toBeTrue();
                // The window is rolled at its first think, like every
                // other ship's departure.
                expect(npc.departAt).toBeUndefined();
            });

            for (const [label, aiType, goal, behavior] of [
                ['a warship (AI 3)', 3, GOAL_NONE, -1],
                ['a brave trader (AI 2)', 2, GOAL_NONE, -1],
                ['a ship with a goal', 1, GOAL_DESTROY, -1],
                ['a ship that attacks the player (ShipBehav 0)', 1,
                    GOAL_NONE, 0],
                ['a ship that protects the player (ShipBehav 1)', 1,
                    GOAL_NONE, 1],
            ] as const) {
                it(`but not ${label}`, async () => {
                    const player = makePlayer(makeObjective(
                        { goal, behavior, total: 1 }));
                    const [ship] = await buildMissionShipSpawns(player,
                        OWNER, 'nova:128', trader(makeGameData(), aiType),
                        makeUniverse());
                    expect(ship.components.get(NpcComponent)
                        ?.passingThrough).toBeUndefined();
                });
            }
        });

    it('holds a rescue target for its OWN more specific reason', async () => {
        // A rescue target is held because it is adrift waiting to be
        // refuelled, and rescueBoarded releases it by that name.
        const player = makePlayer(makeObjective(
            { goal: GOAL_RESCUE, total: 1 }));
        const [ship] = await buildMissionShipSpawns(player, OWNER,
            'nova:128', makeGameData(), makeUniverse());
        expect(ship.components.get(SystemHoldComponent))
            .toEqual({ reason: 'rescue' });
        // ShipStart 0: adrift, a hulk.
        expect(ship.components.get(DisabledComponent)?.hulk).toBeTrue();
        expect(waitingForRescue(ship)).toBeFalse();
    });

    it('a ShipStart-2 rescue ship spawns LIVE and WAITING, full shields, '
        + 'held (reference Contraband / rescue / A14, wave 19, finding 4)',
        async () => {
            const player = makePlayer(makeObjective(
                { goal: GOAL_RESCUE, total: 1, shipStart: 2 }));
            const [ship] = await buildMissionShipSpawns(player, OWNER,
                'nova:128', makeGameData(), makeUniverse());
            expect(ship.components.has(DisabledComponent)).toBeFalse();
            expect(ship.components.get(SystemHoldComponent))
                .toEqual({ reason: 'rescue' });
            expect(waitingForRescue(ship)).toBeTrue();
            const velocity = ship.components.get(MovementStateComponent)!
                .velocity;
            expect(velocity.x).toBe(0);
            expect(velocity.y).toBe(0);
            // Any other goal with ShipStart 2 is not held as a rescue.
            const [other] = await buildMissionShipSpawns(
                makePlayer(makeObjective({ total: 1, shipStart: 2 })), OWNER,
                'nova:128', makeGameData(), makeUniverse());
            expect(waitingForRescue(other)).toBeFalse();
        });

    describe('ShipStart -1..-16 ("appear on top of this nav default")',
        () => {
            /** A system whose nav defaults 1 and 2 stand apart. */
            function navGameData(): MockGameData {
                const gameData = makeGameData();
                gameData.data.System.map.set('nova:128', {
                    ...getDefaultSystemData(),
                    id: 'nova:128',
                    planets: ['nova:700', 'nova:701'],
                });
                gameData.data.Planet.map.set('nova:700', {
                    ...getDefaultPlanetData(), id: 'nova:700',
                    position: [-292, -222],
                });
                gameData.data.Planet.map.set('nova:701', {
                    ...getDefaultPlanetData(), id: 'nova:701',
                    position: [750, 781],
                });
                return gameData;
            }

            it('puts the ship ON the nav default, at rest (reference '
                + '"Ship explosion reach, wave 29": ShipStart -2 hulks sat '
                + 'on nav default 2)', async () => {
                    for (const [shipStart, at] of [[-1, [-292, -222]],
                        [-2, [750, 781]]] as const) {
                        const [ship] = await buildMissionShipSpawns(
                            makePlayer(makeObjective({ total: 1, shipStart })),
                            OWNER, 'nova:128', navGameData(), makeUniverse());
                        const movement =
                            ship.components.get(MovementStateComponent)!;
                        expect([movement.position.x, movement.position.y])
                            .toEqual([...at]);
                        expect([movement.velocity.x, movement.velocity.y])
                            .toEqual([0, 0]);
                    }
                });

            it('scatters a ship whose nav default the system lacks, as '
                + 'ShipStart 0', async () => {
                    const [ship] = await buildMissionShipSpawns(
                        makePlayer(makeObjective({ total: 1, shipStart: -3 })),
                        OWNER, 'nova:128', navGameData(), makeUniverse());
                    expect(ship).toBeDefined();
                    const position =
                        ship.components.get(MovementStateComponent)!.position;
                    expect([position.x, position.y]).not.toEqual([-292, -222]);
                    expect([position.x, position.y]).not.toEqual([750, 781]);
                });
        });

    it('spawns in a STACKED DUPLICATE of the frozen objective system '
        + '(mïsn 737 frozen to nova:765 while the player enters nova:308)',
        async () => {
            const objective = makeObjective({ systemId: 'nova:765' });
            const player = makePlayer(objective);
            const universe = {
                ...makeUniverse(),
                sameSystem: (a: string, b: string) => a === b
                    || new Set([a, b]).size === 2
                    && ['nova:308', 'nova:765'].includes(a)
                    && ['nova:308', 'nova:765'].includes(b),
            };
            const ships = await buildMissionShipSpawns(player, OWNER,
                'nova:308', makeGameData(), universe);
            expect(ships.length).toBe(3);
            // And still not in an unrelated system.
            const elsewhere = await buildMissionShipSpawns(
                makePlayer(makeObjective({ systemId: 'nova:765' })), OWNER,
                'nova:130', makeGameData(), universe);
            expect(elsewhere.length).toBe(0);
        });

    it('spawns a derelict-govt mission ship disabled with full stats '
        + '(the Kontik probe\'s Aurora Cruiser)', async () => {
        const objective = makeObjective({ satisfied: 1 });
        const player = makePlayer(objective);
        const gameData = makeGameData();
        gameData.data.Govt.map.set('nova:200', {
            ...getDefaultGovtData(),
            id: 'nova:200',
            flags: {
                ...getDefaultGovtData().flags,
                startsDisabled: true,
            },
        });
        const ships = await buildMissionShipSpawns(player, OWNER,
            'nova:128', gameData, makeUniverse());
        expect(ships.length).toBeGreaterThan(0);
        for (const ship of ships) {
            const disabled = ship.components.get(DisabledComponent);
            expect(disabled).toBeDefined();
            expect(disabled!.repairAt).toBeNull();
            expect(disabled!.hulk).toBeTrue();
            const armor = ship.components.get(ArmorComponent);
            expect(armor!.current).toBe(armor!.max);
        }
    });

    it('leaves an ordinary-govt mission ship enabled', async () => {
        const player = makePlayer(makeObjective({ satisfied: 1 }));
        const ships = await buildMissionShipSpawns(player, OWNER,
            'nova:128', makeGameData(), makeUniverse());
        expect(ships.length).toBeGreaterThan(0);
        for (const ship of ships) {
            expect(ship.components.get(DisabledComponent)).toBeUndefined();
        }
    });

    it('spawns nothing in a non-matching system', async () => {
        const player = makePlayer(makeObjective({}));
        const ships = await buildMissionShipSpawns(player, OWNER,
            'nova:129', makeGameData(), makeUniverse());
        expect(ships.length).toBe(0);
    });

    it('builds nothing for an entity with no missions component: the '
        + 'enterSystem call is safe for any entity', async () => {
        // browser.ts's enterSystem calls prepareMissionShips without a
        // PlayerShipSelector guard (every jumpTo entity IS the player's
        // ship); this is the fallback that would make a non-player entity
        // harmless anyway (review of PR #145, finding 1).
        const nobody = new Entity('not a player');
        const ships = await buildMissionShipSpawns(nobody, OWNER,
            'nova:128', makeGameData(), makeUniverse());
        expect(ships).toEqual([]);
    });

    it('spawns follow-the-player objectives in any system', async () => {
        const player = makePlayer(makeObjective({ systemId: null }));
        const ships = await buildMissionShipSpawns(player, OWNER,
            'nova:129', makeGameData(), makeUniverse());
        expect(ships.length).toBe(3);
    });

    it('clears the stale live roster on the player entity', async () => {
        const objective = makeObjective({
            live: new Map([['stale-uuid', {}]]),
        });
        const player = makePlayer(objective);
        await buildMissionShipSpawns(player, OWNER, 'nova:128',
            makeGameData(), makeUniverse());
        const committed = player.components.get(MissionsComponent)!
            .get(MISSION_ID)!.shipObjective!;
        expect(committed.live.size).toBe(0);
    });

    /**
     * Lost versus destroyed (maintainer ruling #148): a ship missing
     * without a death is part of the shortfall and comes back; a ship
     * the goal banked as destroyed stays destroyed.
     */
    describe('a mission ship lost to an insertion failure or a desync', () => {
        it('respawns on re-entry: the roster named it, the world has it '
            + 'not, and the goal banked nothing', async () => {
                // Three ships were tracked; the world is fresh (a jump
                // back in) and holds none of them. Nothing was satisfied,
                // so all three come back.
                const objective = makeObjective({
                    live: new Map([['lost-1', {}], ['lost-2', {}], ['lost-3', {}]]),
                });
                const player = makePlayer(objective);
                const ships = await buildMissionShipSpawns(player, OWNER,
                    'nova:128', makeGameData(), makeUniverse());
                expect(ships.length).toBe(3);
            });

        it('respawns at a lift-off in the SAME system: only the shortfall '
            + 'against what the world still holds', async () => {
                const objective = makeObjective({
                    live: new Map([['still-here', {}], ['lost', {}]]),
                });
                const player = makePlayer(objective);
                const world = new Map<string, Entity>([['still-here',
                    new Entity('kept').addComponent(MissionShipComponent,
                        { mission: MISSION_ID, owner: OWNER })]]);
                const ships = await buildMissionShipSpawns(player, OWNER,
                    'nova:128', makeGameData(), makeUniverse(), 0,
                    Math.random, liveMissionShips(world, OWNER));
                // Three wanted, one demonstrably here: two spawn — the
                // lost one and the one that never spawned. The kept
                // one's roster entry survives, the lost one's goes.
                expect(ships.length).toBe(2);
                const committed = player.components.get(MissionsComponent)!
                    .get(MISSION_ID)!.shipObjective!;
                expect([...committed.live.keys()]).toEqual(['still-here']);
            });
    });

    describe('a mission ship that was DESTROYED stays destroyed', () => {
        it('is not respawned by a destroy goal that banked its death',
            async () => {
                // shipDied on a destroy goal: satisfied++ and the roster
                // entry gone — the machinery's own record of a death.
                const objective = makeObjective({ goal: GOAL_DESTROY });
                registerShip(objective, 'doomed');
                registerShip(objective, 'lost');
                shipDied(objective, 'doomed');
                const player = makePlayer(objective);
                const ships = await buildMissionShipSpawns(player, OWNER,
                    'nova:128', makeGameData(), makeUniverse());
                // Three wanted, one destroyed for good: the lost one and
                // the never-spawned one come back, the dead one does not.
                expect(ships.length).toBe(2);
            });

        it('is not respawned by an ESCORT goal, which the death failed',
            async () => {
                const objective = makeObjective({ goal: GOAL_ESCORT });
                registerShip(objective, 'charge');
                shipDied(objective, 'charge');
                expect(objective.failed).toBeTrue();
                const player = makePlayer(objective);
                const ships = await buildMissionShipSpawns(player, OWNER,
                    'nova:128', makeGameData(), makeUniverse());
                expect(ships.length).toBe(0);
            });
    });

    it('spawns nothing for complete or failed objectives', async () => {
        const done = makePlayer(makeObjective(
            { satisfied: 3, complete: true }));
        expect((await buildMissionShipSpawns(done, OWNER, 'nova:128',
            makeGameData(), makeUniverse())).length).toBe(0);
        const failed = makePlayer(makeObjective({ failed: true }));
        expect((await buildMissionShipSpawns(failed, OWNER, 'nova:128',
            makeGameData(), makeUniverse())).length).toBe(0);
    });

    it('aggresses ShipBehav-0 ships at the owner', async () => {
        const player = makePlayer(makeObjective({ behavior: 0, total: 1 }));
        const [ship] = await buildMissionShipSpawns(player, OWNER,
            'nova:128', makeGameData(), makeUniverse());
        expect(ship.components.get(NpcComponent)?.aggressor).toBe(OWNER);
        expect(ship.components.get(TargetComponent)?.target).toBe(OWNER);
    });

    it('forms escort-goal ships on the owner', async () => {
        const player = makePlayer(makeObjective(
            { goal: GOAL_ESCORT, total: 2 }));
        const ships = await buildMissionShipSpawns(player, OWNER,
            'nova:128', makeGameData(), makeUniverse(), 5);
        expect(ships.length).toBe(2);
        expect(ships.map(s => s.components.get(FormationComponent)))
            .toEqual([
                { leader: OWNER, slot: 5 },
                { leader: OWNER, slot: 6 },
            ]);
        for (const ship of ships) {
            expect(ship.components.get(FiringGroupComponent))
                .toEqual({ group: OWNER });
        }
    });

    it('forms mission escorts on an owner already at the escort cap (#161)',
        async () => {
            // Six hired escorts on the payroll: the bar would refuse a
            // seventh hire, but a mission's escorts are not the player's
            // hires — they join, all of them, and are not counted.
            const player = makePlayer(makeObjective(
                { behavior: 1, total: 3 }));
            player.components.set(EscortPayrollComponent,
                Array(MAX_ESCORTS).fill(SHIP));
            const ships = await buildMissionShipSpawns(player, OWNER,
                'nova:128', makeGameData(), makeUniverse(), 6);
            expect(ships.length).toBe(3);
            for (const ship of ships) {
                expect(ship.components.get(FormationComponent)?.leader)
                    .toBe(OWNER);
                expect(ship.components.has(MissionShipComponent)).toBeTrue();
                expect(countsTowardEscortCap(ship)).toBeFalse();
            }
        });

    it('does not hold an observe target: it leaves with its goal open '
        + '(reference "A mission ship with an outstanding goal (A12), wave '
        + '41")', async () => {
            const player = makePlayer(makeObjective(
                { goal: GOAL_OBSERVE, total: 1 }));
            const [ship] = await buildMissionShipSpawns(player, OWNER,
                'nova:128', makeGameData(), makeUniverse());
            expect(ship.components.get(NpcComponent)?.departAt)
                .not.toBe(MISSION_SHIP_NO_DEPART_MS);
            expect(ship.components.get(SystemHoldComponent)).toBeUndefined();
        });

    it('keeps natural departure timers on chase-off targets', async () => {
        const player = makePlayer(makeObjective(
            { goal: GOAL_CHASE_OFF, total: 1 }));
        const [ship] = await buildMissionShipSpawns(player, OWNER,
            'nova:128', makeGameData(), makeUniverse());
        expect(ship.components.get(NpcComponent)?.departAt).toBeUndefined();
        // ...and no hold either: ShipGoal 6 is satisfied by scaring them
        // into jumping out, so leaving is the whole point of them.
        expect(ship.components.get(SystemHoldComponent)).toBeUndefined();
    });

    it('names ships from the mission ShipNameID list', async () => {
        const mission: MissionData = {
            ...getDefaultMissionData(),
            id: MISSION_ID,
            shipNames: ['Doomblade'],
        };
        const player = makePlayer(makeObjective({ total: 1 }), mission);
        const [ship] = await buildMissionShipSpawns(player, OWNER,
            'nova:128', makeGameData(), makeUniverse(mission));
        expect(ship.name).toBe('Doomblade');
    });

    it('uses the name picked at accept, so the ships agree with <SN>',
        async () => {
            // The accepted mission froze "Blood Honor" out of the
            // ShipNameID list (STR# nova:25000, "Auroran Warships");
            // the spawn must not re-roll a different one.
            const mission: MissionData = {
                ...getDefaultMissionData(),
                id: MISSION_ID,
                shipNames: ['Dechanik', 'Blood Honor', 'Doomblade'],
            };
            const player = makePlayer(makeObjective({ total: 3 }), mission,
                'Blood Honor');
            const ships = await buildMissionShipSpawns(player, OWNER,
                'nova:128', makeGameData(), makeUniverse(mission));
            expect(ships.length).toBe(3);
            // One name per mission, shared by all its special ships: the
            // Bible's ShipNameID is singular about the name and plural
            // about the ships, and <SN> is singular.
            expect(ships.map(s => s.name))
                .toEqual(['Blood Honor', 'Blood Honor', 'Blood Honor']);
        });

    /**
     * The regression this file exists to guard: the name used to live
     * ONLY on Entity.name, which the EVN Bible would call a debugging
     * label — it is not serializer-registered, so it never crossed into
     * the display world and the target pane / hail dialog kept showing
     * the bare ship class. The displayed name must ride the
     * serializer-registered MissionShipComponent.
     */
    it('carries the accepted name on the synced MissionShipComponent',
        async () => {
            const mission: MissionData = {
                ...getDefaultMissionData(),
                id: MISSION_ID,
                shipNames: ['Dechanik', 'Blood Honor', 'Doomblade'],
                shipSubtitles: ['Bounty Target'],
            };
            const player = makePlayer(makeObjective({ total: 2 }), mission,
                'Blood Honor', 'Bounty Target');
            const ships = await buildMissionShipSpawns(player, OWNER,
                'nova:128', makeGameData(), makeUniverse(mission));
            expect(ships.length).toBe(2);
            for (const ship of ships) {
                expect(ship.components.get(MissionShipComponent)).toEqual({
                    mission: MISSION_ID,
                    owner: OWNER,
                    name: 'Blood Honor',
                    subtitle: 'Bounty Target',
                });
            }
        });

    /**
     * Re-entering the system respawns the mission's ships from the same
     * frozen ActiveMission, so the bounty target you chased into the
     * next system and back is still the same named ship — the multi-hop
     * case. Nothing is re-rolled per spawn (or per client).
     */
    /**
     * mïsn Flags 0x0800: "The special ships' type will be selected at
     * mission start and then kept the same whenever the special ships for
     * that mission are created, until the mission ends" (EVN Bible) —
     * stock's bounty targets and the six house duels, whose "opponent"
     * used to change hull between systems (#106).
     */
    describe('the frozen ship type (Flags 0x0800)', () => {
        const OTHER_SHIP = 'nova:301';
        function twoClassGameData(): MockGameData {
            const gameData = makeGameData();
            gameData.data.Dude.map.get(DUDE)!.ships = [
                { id: SHIP, weight: 50 }, { id: OTHER_SHIP, weight: 50 },
            ];
            gameData.data.Ship.map.set(OTHER_SHIP, {
                ...getDefaultShipData(), id: OTHER_SHIP, name: 'Other',
            });
            return gameData;
        }
        // pickWeighted: a draw of 0.1 lands on the first class, 0.9 on
        // the second (equal weights).
        const FIRST = () => 0.1;
        const SECOND = () => 0.9;
        const classesOf = (ships: Entity[]) => new Set(ships.map(
            ship => ship.components.get(ShipComponent)?.id));

        it('draws the class once and keeps it across system entries',
            async () => {
                const mission: MissionData = {
                    ...getDefaultMissionData(), id: MISSION_ID,
                    flags: { ...getDefaultMissionData().flags,
                        freezeShipTypesAtStart: true },
                };
                const objective = makeObjective({ total: 3 });
                const player = makePlayer(objective, mission);
                const gameData = twoClassGameData();
                const first = await buildMissionShipSpawns(player, OWNER,
                    'nova:128', gameData, makeUniverse(mission), 0, FIRST);
                expect(first.length).toBe(3);
                expect(classesOf(first)).toEqual(new Set([SHIP]));
                expect(objective.shipId).toBe(SHIP);
                // Re-entry with a draw that would otherwise pick the other
                // class every time.
                objective.live = new Map();
                const again = await buildMissionShipSpawns(player, OWNER,
                    'nova:128', gameData, makeUniverse(mission), 0, SECOND);
                expect(classesOf(again)).toEqual(new Set([SHIP]));
            });

        it('re-rolls on every entry without the flag, as before', async () => {
            const mission: MissionData = {
                ...getDefaultMissionData(), id: MISSION_ID,
            };
            const objective = makeObjective({ total: 2 });
            const player = makePlayer(objective, mission);
            const gameData = twoClassGameData();
            const first = await buildMissionShipSpawns(player, OWNER,
                'nova:128', gameData, makeUniverse(mission), 0, FIRST);
            expect(classesOf(first)).toEqual(new Set([SHIP]));
            objective.live = new Map();
            const again = await buildMissionShipSpawns(player, OWNER,
                'nova:128', gameData, makeUniverse(mission), 0, SECOND);
            expect(classesOf(again)).toEqual(new Set([OTHER_SHIP]));
            expect(objective.shipId).toBeUndefined();
        });
    });

    describe('shïp AppearOn on the düde draw (#140)', () => {
        // "Ships of this type will not show up in dude resources if this
        // expression evaluates to false." (EVN Bible, shïp AppearOn.)
        // Gated on the OWNER's bits: the ships are built on the owner's
        // client and ride its own input record.
        const GATED = 'nova:302';
        const STORY_BIT = 102;
        function gatedGameData(appearOn: string,
            ships = [{ id: SHIP, weight: 50 }, { id: GATED, weight: 50 }]):
            MockGameData {
            const gameData = makeGameData();
            gameData.data.Dude.map.get(DUDE)!.ships = ships;
            gameData.data.Ship.map.set(GATED, {
                ...getDefaultShipData(), id: GATED, name: 'Story Variant',
                appearOn,
            });
            return gameData;
        }
        // pickWeighted over the two equal classes: 0.9 lands on the
        // second (GATED); over SHIP alone every draw is SHIP.
        const SECOND = () => 0.9;
        const classesOf = (ships: Entity[]) => new Set(ships.map(
            ship => ship.components.get(ShipComponent)?.id));
        function playerWithBits(bits: number[], mission?: MissionData) {
            const player = makePlayer(makeObjective({ total: 3 }), mission);
            player.components.set(ControlBitsComponent, new Set(bits));
            return player;
        }

        it('leaves out a class whose AppearOn fails under the owner\'s bits',
            async () => {
                const ships = await buildMissionShipSpawns(playerWithBits([]),
                    OWNER, 'nova:128', gatedGameData(`b${STORY_BIT}`),
                    makeUniverse(), 0, SECOND);
                expect(ships.length).toBe(3);
                expect(classesOf(ships)).toEqual(new Set([SHIP]));
            });

        it('draws it once the owner has the bit', async () => {
            const ships = await buildMissionShipSpawns(
                playerWithBits([STORY_BIT]), OWNER, 'nova:128',
                gatedGameData(`b${STORY_BIT}`), makeUniverse(), 0, SECOND);
            expect(classesOf(ships)).toEqual(new Set([GATED]));
        });

        it('reads a negated test the other way (the stock `!b333` hulls)',
            async () => {
                const gameData = gatedGameData(`!b${STORY_BIT}`);
                expect(classesOf(await buildMissionShipSpawns(
                    playerWithBits([]), OWNER, 'nova:128', gameData,
                    makeUniverse(), 0, SECOND))).toEqual(new Set([GATED]));
                expect(classesOf(await buildMissionShipSpawns(
                    playerWithBits([STORY_BIT]), OWNER, 'nova:128', gameData,
                    makeUniverse(), 0, SECOND))).toEqual(new Set([SHIP]));
            });

        it('treats an unparseable AppearOn as false', async () => {
            const ships = await buildMissionShipSpawns(playerWithBits([]),
                OWNER, 'nova:128', gatedGameData('b102 &'),
                makeUniverse(), 0, SECOND);
            expect(classesOf(ships)).toEqual(new Set([SHIP]));
        });

        it('falls back to the whole düde when the bits admit no class, so '
            + 'the goal still has ships', async () => {
                const ships = await buildMissionShipSpawns(playerWithBits([]),
                    OWNER, 'nova:128', gatedGameData(`b${STORY_BIT}`,
                        [{ id: GATED, weight: 100 }]),
                    makeUniverse(), 0, SECOND);
                expect(ships.length).toBe(3);
                expect(classesOf(ships)).toEqual(new Set([GATED]));
            });

        it('gates the aux ships too', async () => {
            const mission: MissionData = {
                ...getDefaultMissionData(), id: MISSION_ID,
                auxShipCount: 2, auxShipDude: 240, auxShipDudeId: DUDE,
                auxShipSyst: -1,
            };
            const player = makePlayer(undefined, mission);
            player.components.set(ControlBitsComponent, new Set());
            const ships = await buildMissionShipSpawns(player, OWNER,
                'nova:129', gatedGameData(`b${STORY_BIT}`), makeUniverse(mission),
                0, SECOND);
            expect(ships.length).toBe(2);
            expect(classesOf(ships)).toEqual(new Set([SHIP]));
        });

        it('freezes (Flags 0x0800) a class the bits admit', async () => {
            const mission: MissionData = {
                ...getDefaultMissionData(), id: MISSION_ID,
                flags: { ...getDefaultMissionData().flags,
                    freezeShipTypesAtStart: true },
            };
            const player = playerWithBits([], mission);
            await buildMissionShipSpawns(player, OWNER, 'nova:128',
                gatedGameData(`b${STORY_BIT}`), makeUniverse(mission), 0,
                SECOND);
            expect(player.components.get(MissionsComponent)!.get(MISSION_ID)!
                .shipObjective!.shipId).toBe(SHIP);
        });

        it('keeps a përs replacement\'s own class even when it is gated out '
            + '(the hull never morphs)', async () => {
                const mission: MissionData = {
                    ...getDefaultMissionData(), id: MISSION_ID,
                };
                const objective = makeObjective({ total: 1 });
                const ships = await buildAcceptedMissionShips(MISSION_ID, {
                    shipObjective: objective,
                    travelPlanet: null, returnPlanet: null,
                }, OWNER, 'nova:128', gatedGameData(`b${STORY_BIT}`),
                makeUniverse(mission), {
                    random: () => 0.1,
                    bits: new Set(),
                    replace: {
                        position: new Position(0, 0),
                        rotation: new Angle(0),
                        velocity: new Vector(0, 0),
                        preferShipId: GATED,
                    },
                });
                expect(classesOf(ships)).toEqual(new Set([GATED]));
            });
    });

    it('respawns the same name on every system entry', async () => {
        const mission: MissionData = {
            ...getDefaultMissionData(),
            id: MISSION_ID,
            shipNames: ['Dechanik', 'Blood Honor', 'Doomblade'],
        };
        const player = makePlayer(makeObjective({ total: 1 }), mission,
            'Blood Honor');
        const names = new Set<string | undefined>();
        for (let i = 0; i < 5; i++) {
            const [ship] = await buildMissionShipSpawns(player, OWNER,
                'nova:128', makeGameData(), makeUniverse(mission));
            names.add(ship.components.get(MissionShipComponent)?.name);
        }
        expect([...names]).toEqual(['Blood Honor']);
    });

    /**
     * The Bible on aux ships: they "cannot be given specific
     * instructions, and no goals can be set for them", and ShipNameID /
     * ShipSubtitle are documented against "the special ships". So the
     * mission's escort of atmosphere ships stays anonymous even while
     * its special ship is named.
     */
    it('does not name aux ships', async () => {
        const mission: MissionData = {
            ...getDefaultMissionData(),
            id: MISSION_ID,
            shipNames: ['Blood Honor'],
            shipSubtitles: ['Bounty Target'],
            auxShipCount: 2,
            auxShipDude: 240,
            auxShipDudeId: DUDE,
            auxShipSyst: -1,
        };
        const player = makePlayer(undefined, mission, 'Blood Honor',
            'Bounty Target');
        const ships = await buildMissionShipSpawns(player, OWNER,
            'nova:128', makeGameData(), makeUniverse(mission));
        expect(ships.length).toBe(2);
        for (const ship of ships) {
            const missionShip = ship.components.get(MissionShipComponent)!;
            expect(missionShip.aux).toBeTrue();
            expect(missionShip.name).toBeUndefined();
            expect(missionShip.subtitle).toBeUndefined();
        }
    });

    it('leaves ships unnamed when the mission has no ShipNameID list',
        async () => {
            const mission: MissionData = {
                ...getDefaultMissionData(),
                id: MISSION_ID,
                shipNames: [],
            };
            const player = makePlayer(makeObjective({ total: 1 }), mission);
            const [ship] = await buildMissionShipSpawns(player, OWNER,
                'nova:128', makeGameData(), makeUniverse(mission));
            // makeNpcShip's default: the ship type's own name.
            expect(ship.name).toBe('Test Raider');
        });

    it('spawns aux ships wherever the player goes', async () => {
        const mission: MissionData = {
            ...getDefaultMissionData(),
            id: MISSION_ID,
            auxShipCount: 2,
            auxShipDude: 240,
            auxShipDudeId: DUDE,
            auxShipSyst: -1,
        };
        const player = makePlayer(undefined, mission);
        const ships = await buildMissionShipSpawns(player, OWNER,
            'nova:129', makeGameData(), makeUniverse(mission));
        expect(ships.length).toBe(2);
        for (const ship of ships) {
            expect(ship.components.get(MissionShipComponent)).toEqual({
                mission: MISSION_ID,
                owner: OWNER,
                aux: true,
            });
            // Aux ships keep natural AI and departure behavior. The
            // Bible: "Auxiliary ships cannot be given specific
            // instructions, and no goals can be set for them; they simply
            // are 'normal' ships ... for the purpose of adding
            // atmosphere". Nothing is outstanding, so nothing holds them.
            expect(ship.components.get(NpcComponent)?.departAt)
                .toBeUndefined();
            expect(ship.components.get(SystemHoldComponent)).toBeUndefined();
        }
    });
});

/**
 * Matthew 2026-11-28: a mission's escort "appears somewhere in the system"
 * after each jump. The original brings a following (ShipSyst -6) escort in
 * WITH the player, on the player's arrival lane (reference "Mission escorts
 * across a jump, missionescort"); NovaJS puts it on its formation station
 * around the player's arrival, as it does the carried hired escorts.
 */
describe('buildMissionShipSpawns: a following escort jumps in with the '
    + 'player', () => {
        const arrival = {
            position: new Position(-1350, 40),
            rotation: new Angle(0),
            velocity: new Vector(300, 0),
            frameWidth: 48,
        };

        async function spawnWith(objective: Partial<ShipObjective>,
            withArrival = true) {
            const player = makePlayer(makeObjective({
                systemId: null, total: 1, ...objective,
            }));
            return buildMissionShipSpawns(player, OWNER, 'nova:129',
                makeGameData(), makeUniverse(), 2, () => 0.5, undefined,
                withArrival ? arrival : undefined);
        }

        function stateOf(ship: Entity) {
            return ship.components.get(MovementStateComponent)!;
        }

        it('puts a ShipBehav-1 escort that does not appear randomly '
            + '(ShipStart 1, -2) on its formation station, coasting at the '
            + 'player\'s arrival velocity', async () => {
                for (const shipStart of [1, -2]) {
                    const [ship] = await spawnWith({
                        goal: GOAL_ESCORT, behavior: 1, shipStart,
                    });
                    const expected = formationSlotPosition(arrival.position,
                        arrival.rotation, 2, formationSpacing(48));
                    const state = stateOf(ship);
                    expect(state.position.x).toBeCloseTo(expected.x, 6);
                    expect(state.position.y).toBeCloseTo(expected.y, 6);
                    expect(state.velocity.x).toBe(300);
                    expect(state.velocity.y).toBe(0);
                    expect(state.rotation.angle).toBe(0);
                    expect(ship.components.get(FormationComponent))
                        .toEqual({ leader: OWNER, slot: 2 });
                }
            });

        it('places it as before with no arrival (a lift-off, a gate)',
            async () => {
                const [withArrival] = await spawnWith(
                    { goal: GOAL_ESCORT, behavior: 1, shipStart: -2 });
                const [without] = await spawnWith(
                    { goal: GOAL_ESCORT, behavior: 1, shipStart: -2 }, false);
                expect(stateOf(without).position.x)
                    .not.toBeCloseTo(stateOf(withArrival).position.x, 0);
                expect(stateOf(without).velocity.x).toBe(0);
            });

        it('lets a ShipStart 0 escort appear randomly, as the original\'s '
            + 'did (about 1,500 px ahead of the arriving player)', async () => {
                const [withArrival] = await spawnWith(
                    { goal: GOAL_ESCORT, behavior: 1, shipStart: 0 });
                const [without] = await spawnWith(
                    { goal: GOAL_ESCORT, behavior: 1, shipStart: 0 }, false);
                expect(stateOf(withArrival).position.x)
                    .toBe(stateOf(without).position.x);
                expect(stateOf(withArrival).velocity.x).toBe(0);
            });

        it('brings it out of the arrival gate with the player, whatever '
            + 'its ShipStart, on the gate\'s centre, at rest, facing the '
            + 'emergence direction '
            + '(reference "Mission escorts through gates and wormholes, '
            + 'mescgate")', async () => {
                const gate = {
                    position: new Position(400, -250),
                    rotation: new Angle(2),
                    velocity: new Vector(0, 0),
                    frameWidth: 48,
                    gate: true as const,
                };
                // ShipStart 0 too: no random place after a gate (measured).
                for (const shipStart of [1, 0, 2, -2]) {
                    const player = makePlayer(makeObjective({
                        systemId: null, total: 1, goal: GOAL_ESCORT,
                        behavior: 1, shipStart,
                    }));
                    const [ship] = await buildMissionShipSpawns(player, OWNER,
                        'nova:129', makeGameData(), makeUniverse(), 2,
                        () => 0.5, undefined, gate);
                    const state = stateOf(ship);
                    expect(state.position.x).toBe(400);
                    expect(state.position.y).toBe(-250);
                    expect(state.velocity.x).toBe(0);
                    expect(state.velocity.y).toBe(0);
                    expect(state.rotation.angle).toBeCloseTo(2, 9);
                    expect(ship.components.get(FormationComponent))
                        .toEqual({ leader: OWNER, slot: 2 });
                }
            });

        it('leaves a mission ship that does not FOLLOW the player, or does '
            + 'not fly in formation, to its ShipStart', async () => {
                const [fixedSystem] = await spawnWith({
                    goal: GOAL_ESCORT, behavior: 1, shipStart: -2,
                    systemId: 'nova:129',
                });
                const [hunter] = await spawnWith({
                    goal: GOAL_DESTROY, behavior: 0, shipStart: 0,
                });
                for (const ship of [fixedSystem, hunter]) {
                    expect(stateOf(ship).velocity.x).toBe(0);
                }
            });
    });

describe('buildMissionShipSpawns: a ShipStart 1 batch (reference wave 54, '
    + '#412 / #413)', () => {
    /** A deterministic, varied random source (a plain LCG). */
    function seeded(seed: number): () => number {
        let x = seed;
        return () => {
            x = (x * 1103515245 + 12345) % 2147483648;
            return x / 2147483648;
        };
    }
    function pending(ship: Entity) {
        return ship.components.get(PendingMissionJumpComponent)!;
    }
    /** Degrees clockwise from up, as the reference's bearings are. */
    function bearingDeg(x: number, y: number): number {
        return ((Math.atan2(x, -y) * 180 / Math.PI) + 360) % 360;
    }
    function batch(objective: Partial<ShipObjective>, random: () => number,
        live?: Parameters<typeof buildMissionShipSpawns>[7],
        arrival?: Parameters<typeof buildMissionShipSpawns>[8],
        newVisit?: boolean) {
        const shipObjective = makeObjective(
            { shipStart: 1, total: 4, ...objective });
        const player = makePlayer(shipObjective);
        player.components.set(MovementStateComponent, {
            position: new Position(500, -300), velocity: new Vector(0, 0),
            rotation: new Angle(0), turning: 0, turnBack: false,
            accelerating: 0,
        });
        return {
            shipObjective,
            ships: buildMissionShipSpawns(player, OWNER, 'nova:128',
                makeGameData(), makeUniverse(), 0, random, live, arrival,
                newVisit),
        };
    }
    /** The owner jumped in heading due east, i.e. from the west. */
    const fromTheWest = {
        position: new Position(-1150, 0), rotation: new Angle(Math.PI / 2),
        velocity: new Vector(135, 0), frameWidth: 0, hyperspace: true,
    } as const;

    it('draws ONE delay for the whole batch, within '
        + 'MISSION_JUMP_IN_DELAY_MS', async () => {
            const seen = new Set<number>();
            for (let seed = 1; seed <= 25; seed++) {
                const ships = await batch({}, seeded(seed)).ships;
                expect(ships.length).toBe(4);
                const delays = new Set(
                    ships.map(ship => pending(ship).remainingMs));
                expect(delays.size).withContext(`seed ${seed}`).toBe(1);
                const [delay] = delays;
                expect(delay).toBeGreaterThanOrEqual(
                    MISSION_JUMP_IN_DELAY_MS.min);
                expect(delay).toBeLessThanOrEqual(
                    MISSION_JUMP_IN_DELAY_MS.max);
                seen.add(delay);
            }
            // Random, not fixed.
            expect(seen.size).toBeGreaterThan(10);
        });

    it('brings the batch in together about 2,000 px from the system '
        + 'centre, flying straight at it at HYPERSPACE_ARRIVAL_SPEED, braking',
        async () => {
            for (let seed = 1; seed <= 25; seed++) {
                const ships = await batch({}, seeded(seed)).ships;
                const at = ships.map(ship => pending(ship).movement);
                for (const [index, movement] of at.entries()) {
                    const context = `seed ${seed} ship ${index}`;
                    const { x, y } = movement.position;
                    const out = Math.hypot(x, y);
                    expect(out).withContext(context).toBeGreaterThanOrEqual(
                        HYPERSPACE_ARRIVAL_DISTANCE.min);
                    expect(out).withContext(context).toBeLessThanOrEqual(
                        Math.hypot(HYPERSPACE_ARRIVAL_DISTANCE.max,
                            MISSION_ARRIVAL_SPREAD));
                    const { velocity } = movement;
                    expect(velocity.length).withContext(context)
                        .toBeCloseTo(HYPERSPACE_ARRIVAL_SPEED, 6);
                    // Straight at the centre, nose first.
                    expect((velocity.x * x + velocity.y * y)
                        / (velocity.length * out)).toBeCloseTo(-1, 9);
                    expect(movement.rotation.distanceTo(
                        velocity.angle).angle).toBeCloseTo(0, 9);
                    expect(ships[index].components.get(
                        ArrivalBrakeComponent)).toEqual({
                            fromSpeed: HYPERSPACE_ARRIVAL_SPEED,
                            remainingMs: HYPERSPACE_ARRIVAL_BRAKE_MS,
                        });
                }
                // Within about 300 px of each other.
                for (const a of at) {
                    for (const b of at) {
                        expect(Math.hypot(a.position.x - b.position.x,
                            a.position.y - b.position.y))
                            .toBeLessThanOrEqual(
                                2 * MISSION_ARRIVAL_SPREAD + 1e-6);
                    }
                }
            }
        });

    it('comes in from any bearing after a lift-off (the player\'s place '
        + 'does not matter)', async () => {
            const quadrants = new Set<number>();
            for (let seed = 1; seed <= 40; seed++) {
                const [ship] = await batch({ total: 1 }, seeded(seed),
                    liveMissionShips([], OWNER)).ships;
                const { x, y } = pending(ship).movement.position;
                quadrants.add(Math.floor(bearingDeg(x, y) / 90));
            }
            expect(quadrants.size).toBe(4);
        });

    it('comes in from the side the player came from after a hyperspace '
        + 'jump', async () => {
            const [straight] = await batch({ total: 1 }, () => 0.5,
                undefined, fromTheWest).ships;
            const middle = pending(straight).movement.position;
            expect(middle.x).toBeCloseTo(-(HYPERSPACE_ARRIVAL_DISTANCE.min
                + HYPERSPACE_ARRIVAL_DISTANCE.max) / 2, 6);
            expect(middle.y).toBeCloseTo(0, 6);
            const lateral = Math.atan2(MISSION_ARRIVAL_SPREAD,
                HYPERSPACE_ARRIVAL_DISTANCE.min) * 180 / Math.PI;
            for (let seed = 1; seed <= 25; seed++) {
                for (const ship of await batch({}, seeded(seed),
                    undefined, fromTheWest).ships) {
                    const { x, y } = pending(ship).movement.position;
                    expect(Math.abs(bearingDeg(x, y) - 270))
                        .toBeLessThanOrEqual(
                            MISSION_ARRIVAL_BEARING_JITTER * 180 / Math.PI
                            + lateral + 1e-6);
                }
            }
        });

    it('marks no arrival itself: the simulation does, on the arrival tick',
        async () => {
            const { shipObjective, ships } = batch({}, seeded(3));
            await ships;
            expect(shipObjective.arrived).toBeUndefined();
        });

    it('is found already there on a take-off after it arrived: at once, '
        + 'near the player, at rest (#413)', async () => {
            for (let seed = 1; seed <= 25; seed++) {
                const { shipObjective, ships: built } = batch(
                    { arrived: true }, seeded(seed),
                    liveMissionShips([], OWNER));
                const ships = await built;
                expect(ships.length).toBe(4);
                expect(shipObjective.arrived).toBeTrue();
                for (const ship of ships) {
                    expect(ship.components.has(PendingMissionJumpComponent))
                        .toBeFalse();
                    expect(ship.components.has(ArrivalBrakeComponent))
                        .toBeFalse();
                    const movement =
                        ship.components.get(MovementStateComponent)!;
                    const near = Math.hypot(movement.position.x - 500,
                        movement.position.y + 300);
                    expect(near).toBeGreaterThanOrEqual(
                        MISSION_ALREADY_HERE_DISTANCE.min);
                    expect(near).toBeLessThanOrEqual(
                        MISSION_ALREADY_HERE_DISTANCE.max);
                    expect(movement.velocity.length).toBe(0);
                }
            }
        });

    it('jumps in on a take-off before it ever arrived', async () => {
        const ships = await batch({}, seeded(5),
            liveMissionShips([], OWNER)).ships;
        for (const ship of ships) {
            expect(ship.components.has(PendingMissionJumpComponent))
                .toBeTrue();
        }
    });

    it('jumps in again on every jump into the system: the arrival is '
        + 'forgotten', async () => {
            const { shipObjective, ships: built } = batch({ arrived: true },
                seeded(7), undefined, fromTheWest);
            const ships = await built;
            expect(shipObjective.arrived).toBeUndefined();
            expect(ships.length).toBe(4);
            for (const ship of ships) {
                expect(ship.components.has(PendingMissionJumpComponent))
                    .toBeTrue();
            }
        });

    it('forgets the arrival on a jump even into a system it does not '
        + 'spawn in', async () => {
            const { shipObjective, ships } = batch(
                { arrived: true, systemId: 'nova:129' }, seeded(7));
            expect(await ships).toEqual([]);
            expect(shipObjective.arrived).toBeUndefined();
        });

    it('is found already there at the session start of a pilot saved after '
        + 'it arrived (newVisit false)', async () => {
            const { shipObjective, ships } = batch({ arrived: true },
                seeded(9), undefined, undefined, false);
            for (const ship of await ships) {
                expect(ship.components.has(PendingMissionJumpComponent))
                    .toBeFalse();
            }
            expect(shipObjective.arrived).toBeTrue();
        });
});

describe("a mission's randomly placed ships (ShipStart 0 and 2)", () => {
    it('keep their own, unmeasured, +-2,000 px square: #412 narrowed the '
        + "traffic's starting scatter only", () => {
            // Reference wave 55 measured ordinary traffic, not these.
            expect(MISSION_SCATTER_HALF_SIZE).toBe(2000);
        });
});
