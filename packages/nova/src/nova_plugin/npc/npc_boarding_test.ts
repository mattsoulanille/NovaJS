import 'jasmine';
import { getDefaultGovtData, GovtData } from 'novadatainterface/govt_data';
import { MockGameData } from 'novadatainterface/mock_game_data';
import { getDefaultShipData, ShipData } from 'novadatainterface/ship_data';
import { Angle } from 'nova_ecs/datatypes/angle';
import { Position } from 'nova_ecs/datatypes/position';
import { Vector } from 'nova_ecs/datatypes/vector';
import { Entity } from 'nova_ecs/entity';
import { MovementStateComponent } from 'nova_ecs/plugins/movement_plugin';
import { World } from 'nova_ecs/world';
import { UUID } from 'nova_ecs/arg_types';
import { System } from 'nova_ecs/system';
import { BoardedComponent, plunderSpent } from '../ship/index.js';
import { ExplodingComponent } from '../ship/index.js';
import { DisabledComponent } from '../ship/index.js';
import { completeEntity } from '../spawn/index.js';
import { GovtComponent } from '../core/index.js';
import { ArmorComponent } from '../ship/index.js';
import { makeShip } from '../ship/index.js';
import { makeSystem } from '../make_system.js';
import { MissionShipComponent, NO_DEAL, PlayerEscortComponent } from '../player/index.js';
import { InitiateJumpEvent } from '../travel/index.js';
import {
    NpcComponent, npcPlunderCargoPlan, npcPlunderCredits,
    NPC_PLUNDER_DOCK_MS, NPC_PLUNDER_TAKES_FROM_PLAYERS,
    PlayerPlunderedEvent,
} from './npc_ai_plugin.js';
import { RandomResource } from 'nova_ecs/plugins/random_plugin';
import { FiringGroupComponent, ShieldComponent } from '../ship/index.js';
import { FormationComponent } from './npc_formation.js';
import { npcCaptureOdds, npcCaptureSucceeds } from './npc_plunder.js';
import { TimeResource } from 'nova_ecs/plugins/time_plugin';
import { CargoComponent } from '../ship/index.js';
import { ActiveMission, CreditsComponent, MissionsComponent } from '../player/index.js';
import { playerPlunderedMessage } from '../../display/status_bar_content.js';
import { ControlledByComponent } from '../player/index.js';
import { Stat } from '../core/index.js';
import { DamagedEvent } from '../ship/index.js';
import { plunderArmorFloor } from '../combat/index.js';
import { SimulationGameDataResource } from '../core/index.js';
import {
    NPC_BOARD_HOLD_REACH, NPC_BOARD_REACH, NPC_PLUNDER_ARMOR_FLOOR,
} from './npc_plunder.js';

/**
 * ============================================================================
 * "Some other pirate got here first": NPC plunder-boarding
 * ============================================================================
 *
 * EVN Bible, gövt Flags 0x1000 (unofficial-corrections edition):
 * "Warships will plunder non-mission, trader-type enemies (including the
 * player) before destroying them". That one sentence is the whole
 * original specification, so these specs pin BOTH the behaviour and the
 * judgment calls it forced (npc_ai_plugin's NPC_PLUNDER_* tunables):
 * warships are AIType 3, trader-type victims are AITypes 1-2, mission
 * ships are exempt, and this engine additionally requires the victim to
 * be a disabled hulk because that is what boarding means here.
 *
 * The NPC takes nothing material. What it does is SPEND the hulk's one
 * plunder (Matthew's one-plunder-per-life-segment ruling), which is what
 * denies it to the player — the gate's refusal is pinned in
 * boarding_plugin_test ("tells the player the ship has already been
 * boarded", stock STR# 2002 index 125).
 */

const WARSHIP_SHIP = 'test:warship';
const TRADER_SHIP = 'test:trader';
const PIRATE_GOVT = 'test:pirates';
const TRADER_GOVT = 'test:traders';
const PIRATE = 'npc:pirate';
const SECOND_PIRATE = 'npc:pirate2';
const HULK = 'npc:hulk';

function govt(id: string, overrides: Partial<GovtData>): GovtData {
    return { ...getDefaultGovtData(), id, ...overrides };
}

interface HulkOptions {
    /** Its NPC brain's AIType; 1 and 2 are the flag's "trader-type". */
    aiType?: number;
    /** Give it a government at all (an ungoverned hulk is nobody's
     * enemy). */
    governed?: boolean;
    /** Tag it as a mission special ship (the flag's "non-mission"). */
    missionShip?: boolean;
    /** Mark it as flown by a peer (ControlledByComponent). */
    controlled?: boolean;
    /** Give it a purse, as a player's ship has. */
    credits?: number;
    /** Leave it flying instead of disabling it. */
    disabled?: boolean;
    /** Make the pirate govt xenophobic (gövt Flags1 0x0001, "warships
     * attack everyone except allies") — how a real pirate govt comes to
     * regard a GOVERNMENTLESS ship, i.e. a player, as an enemy. */
    xenophobicPirate?: boolean;
    /** Pre-spend its plunder record, as if somebody boarded it first. */
    alreadyBoarded?: string;
    /** Put it in its death sequence (ExplodingComponent) as well. */
    exploding?: boolean;
    /** Its cargo hold, as a player's ship carries one. */
    cargo?: [string, number][];
    /** Make it a player's hired escort (PlayerEscortComponent). */
    playerEscort?: boolean;
}

/**
 * A pirate warship and a disabled trader hulk, close enough that the
 * warship can reach it. Both distances are well inside
 * NPC_PLUNDER_SEEK_RANGE.
 */
async function plunderWorld(options: HulkOptions & {
    /** Set the pirate govt's gövt Flags 0x1000 bit. */
    plunders?: boolean;
    /** Give the pirate a warship AI (3) or something else. */
    boarderAiType?: number;
    /** A second pirate, mirrored across the hulk. */
    secondPirate?: boolean;
    /** The warship hull's cargo space (shïp Cargo). */
    pirateHold?: number;
    /** The warship hull's motion, over the default's (300 px/s, 300
     * px/s^2, 180°/s: nimble). */
    piratePhysics?: Partial<ShipData['physics']>;
    /** The warship's velocity as the run starts. */
    pirateVelocity?: Vector;
    /** The hulk's drift as the run starts. */
    hulkVelocity?: Vector;
    /** The warship and trader hulls' crews (shïp Crew; default 0). */
    pirateCrew?: number;
    hulkCrew?: number;
} = {}) {
    const gameData = new MockGameData();
    for (const id of [WARSHIP_SHIP, TRADER_SHIP]) {
        const data = { ...getDefaultShipData(), id };
        if (id === WARSHIP_SHIP && options.pirateHold !== undefined) {
            data.physics = { ...data.physics, freeCargo: options.pirateHold };
        }
        if (id === WARSHIP_SHIP && options.piratePhysics) {
            data.physics = { ...data.physics, ...options.piratePhysics };
        }
        data.crew = (id === WARSHIP_SHIP ? options.pirateCrew
            : options.hulkCrew) ?? data.crew;
        gameData.data.Ship.map.set(id, data);
    }
    gameData.data.Govt.map.set(PIRATE_GOVT, govt(PIRATE_GOVT, {
        classes: [5], enemies: [1],
        flags: {
            ...getDefaultGovtData().flags,
            plundersBeforeDestroying: options.plunders ?? true,
            xenophobic: options.xenophobicPirate ?? false,
        },
    }));
    gameData.data.Govt.map.set(TRADER_GOVT,
        govt(TRADER_GOVT, { classes: [1], enemies: [5] }));
    const world = await makeSystem('test:system', gameData);

    async function addShip(uuid: string, shipId: string,
        position: Position, setup: (ship: Entity) => void,
        velocity = new Vector(0, 0)) {
        const ship = makeShip(gameData.data.Ship.map.get(shipId)!);
        ship.components.set(MovementStateComponent, {
            accelerating: 0, position, rotation: new Angle(0),
            turnBack: false, turning: 0, velocity,
        });
        setup(ship);
        await completeEntity(world, ship);
        world.entities.set(uuid, ship);
        return ship;
    }

    /**
     * Really disables a ship: DisabledComponent is re-derived from armor
     * every tick (ShipDisableSystem), so a hulk has to actually be shot
     * below its threshold and kept there (recharge off).
     */
    function disable(ship: Entity) {
        const physics = gameData.data.Ship.map.get(TRADER_SHIP)!.physics;
        const armor = ship.components.get(ArmorComponent) ?? new Stat({
            current: physics.armor, max: physics.armor, min: 0, recharge: 0,
        });
        armor.current = armor.max * 0.05;
        armor.recharge = 0;
        ship.components.set(ArmorComponent, armor);
        ship.components.set(DisabledComponent, { repairAt: null });
    }

    const hulk = await addShip(HULK, TRADER_SHIP, new Position(600, 0),
        ship => {
            ship.components.set(NpcComponent,
                { aiType: options.aiType ?? 1 });
            if (options.governed ?? true) {
                ship.components.set(GovtComponent, { id: TRADER_GOVT });
            }
            if (options.missionShip) {
                ship.components.set(MissionShipComponent,
                    { mission: 'test:mission', owner: 'some player' });
            }
            if (options.controlled) {
                ship.components.set(ControlledByComponent,
                    { peerId: 'some peer' });
            }
            if (options.alreadyBoarded) {
                ship.components.set(BoardedComponent, {
                    boarder: options.alreadyBoarded, plundered: true,
                });
            }
            if (options.credits !== undefined) {
                ship.components.set(CreditsComponent,
                    { credits: options.credits });
            }
            if (options.playerEscort) {
                ship.components.set(PlayerEscortComponent, {
                    player: 'someone', parent: 'someone',
                    provenance: 'hired', deal: NO_DEAL,
                });
            }
            if (options.cargo) {
                ship.components.set(CargoComponent, new Map(options.cargo));
            }
            if (options.exploding) {
                // Far-future death time: it stays mid-explosion for the
                // whole spec instead of being deleted by DeathEvent.
                ship.components.set(ExplodingComponent, 1e12);
            }
        }, options.hulkVelocity);
    if (options.disabled ?? true) {
        disable(hulk);
    }

    const setUpPirate = (ship: Entity) => {
        ship.components.set(NpcComponent,
            { aiType: options.boarderAiType ?? 3 });
        ship.components.set(GovtComponent, { id: PIRATE_GOVT });
    };
    const pirate = await addShip(PIRATE, WARSHIP_SHIP,
        new Position(0, 0), setUpPirate, options.pirateVelocity);
    if (options.secondPirate) {
        await addShip(SECOND_PIRATE, WARSHIP_SHIP,
            new Position(1200, 0), setUpPirate);
    }
    world.step();
    return { world, gameData, pirate, hulk };
}

/** Steps until the hulk's plunder record is spent, or `maxSteps` pass. */
function runUntilBoarded(world: World, maxSteps = 2000): boolean {
    for (let i = 0; i < maxSteps; i++) {
        world.step();
        if (plunderSpent(world.entities.get(HULK)
            ?.components.get(BoardedComponent))) {
            return true;
        }
    }
    return false;
}

describe('NPC plunder-boarding (gövt Flags 0x1000)', () => {
    it('sends a pirate warship over to a disabled enemy trader',
        async () => {
            const { world, pirate, hulk } = await plunderWorld();
            // It commits to the approach on its very first think.
            expect(pirate.components.get(NpcComponent)?.mode).toEqual('board');
            expect(pirate.components.get(NpcComponent)?.boardTarget)
                .toEqual(HULK);

            expect(runUntilBoarded(world)).toBeTrue();
            const boarded = hulk.components.get(BoardedComponent)!;
            expect(boarded.plundered).toBeTrue();
            expect(boarded.boarder).toEqual(PIRATE);
            // The approach is over; it goes back to ordinary business
            // rather than orbiting a hulk it has already stripped.
            expect(pirate.components.get(NpcComponent)?.mode)
                .not.toEqual('board');
            expect(pirate.components.get(NpcComponent)?.boardTarget)
                .toBeUndefined();
        });

    it('never shoots the hulk: a disabled ship is not a hostile',
        async () => {
            // The plunder run must not be a rebranded attack run — the
            // decision system still drops disabled ships as targets.
            const { world, pirate } = await plunderWorld();
            expect(runUntilBoarded(world)).toBeTrue();
            expect(pirate.components.get(NpcComponent)?.mode)
                .not.toEqual('attack');
        });

    it('leaves the hulk alone without the govt flag', async () => {
        const { world, pirate } = await plunderWorld({ plunders: false });
        expect(pirate.components.get(NpcComponent)?.mode)
            .not.toEqual('board');
        expect(runUntilBoarded(world, 400)).toBeFalse();
    });

    it('is a WARSHIP behaviour: a trader-AI pirate does not board',
        async () => {
            // "Warships will plunder ..." — AIType 3 only. AIType 4, the
            // interceptor, is the Bible's piracy POLICE, so it is left out
            // of NPC_PLUNDER_BOARDER_AI_TYPES on purpose.
            for (const boarderAiType of [1, 2, 4]) {
                const { world, pirate } =
                    await plunderWorld({ boarderAiType });
                expect(pirate.components.get(NpcComponent)?.mode)
                    .withContext(`AIType ${boarderAiType}`)
                    .not.toEqual('board');
                expect(runUntilBoarded(world, 300))
                    .withContext(`AIType ${boarderAiType}`).toBeFalse();
            }
        });

    it('only plunders TRADER-TYPE victims (AITypes 1-2)', async () => {
        // The Bible spells "trader-type" as "Freighters (i.e. AiTypes 1
        // and 2)" everywhere else it needs the idea.
        const trader = await plunderWorld({ aiType: 2 });
        expect(trader.pirate.components.get(NpcComponent)?.mode)
            .toEqual('board');
        const warship = await plunderWorld({ aiType: 3 });
        expect(warship.pirate.components.get(NpcComponent)?.mode)
            .not.toEqual('board');
        expect(runUntilBoarded(warship.world, 300)).toBeFalse();
    });

    it('spares mission special ships ("non-mission")', async () => {
        const { world, pirate } = await plunderWorld({ missionShip: true });
        expect(pirate.components.get(NpcComponent)?.mode)
            .not.toEqual('board');
        expect(runUntilBoarded(world, 400)).toBeFalse();
    });

    it('boards a ship somebody is flying (NPC_PLUNDER_TAKES_FROM_PLAYERS)',
        async () => {
            // The corrected Bible text says the flag includes the player,
            // and Matthew's ruling agrees. What they TAKE off a player is
            // the suite at the bottom of this file.
            expect(NPC_PLUNDER_TAKES_FROM_PLAYERS).toBeTrue();
            const { world, pirate } = await plunderWorld({ controlled: true });
            expect(pirate.components.get(NpcComponent)?.mode).toEqual('board');
            expect(runUntilBoarded(world)).toBeTrue();
        });

    it('boards a NEUTRAL natural hulk too (npcboard2)', async () => {
        // Reference "NPC boarding of natural hulks (npcboard2)": the
        // Association docked on a Pegasus of the neutral Tough Trader
        // govt. (An ungoverned hulk is a neutral one.)
        const { world, pirate } = await plunderWorld({ governed: false });
        expect(pirate.components.get(NpcComponent)?.mode).toEqual('board');
        expect(runUntilBoarded(world)).toBeTrue();
    });

    it('gives up its approach when the player boarded first', async () => {
        // The converse of the denial: the record is one shared fact, so
        // whoever writes it first turns the other away.
        const { world, pirate, hulk } = await plunderWorld();
        expect(pirate.components.get(NpcComponent)?.mode).toEqual('board');

        // The player gets there first, mid-approach.
        hulk.components.set(BoardedComponent,
            { boarder: 'the player', plundered: true });
        for (let i = 0; i < 200
            && pirate.components.get(NpcComponent)?.mode === 'board'; i++) {
            world.step();
        }
        expect(pirate.components.get(NpcComponent)?.mode)
            .not.toEqual('board');
        expect(pirate.components.get(NpcComponent)?.boardTarget)
            .toBeUndefined();
        // And the player's claim is not overwritten.
        expect(hulk.components.get(BoardedComponent)?.boarder)
            .toEqual('the player');
    });

    it('ignores a hulk that has begun its death sequence', async () => {
        // A hulk that is EXPLODING is a corpse, not a prize: DeathEvent
        // deletes it moments later, and the rest of the engine
        // (DropExplodingTargetSystem, fire_weapon_plugin) already treats
        // it as gone. The NPC gather skips exploding ships before the
        // disabled/plunder branch, so no plunder run is ever started.
        const { world, pirate } = await plunderWorld({ exploding: true });
        expect(pirate.components.get(NpcComponent)?.mode)
            .not.toEqual('board');
        expect(pirate.components.get(NpcComponent)?.boardTarget)
            .toBeUndefined();
        expect(runUntilBoarded(world, 300)).toBeFalse();
    });

    it('never sets out for a hulk that is already spent', async () => {
        const { world, pirate } = await plunderWorld(
            { alreadyBoarded: 'somebody else' });
        expect(pirate.components.get(NpcComponent)?.mode)
            .not.toEqual('board');
        expect(runUntilBoarded(world, 300)).toBeTrue(); // still spent
    });

    it('resolves two pirates racing for one hulk by uuid, not by luck',
        async () => {
            // The claim is settled by a single uuid-sorted sweep
            // (NpcPlunderBoardSystem), because a per-entity system would
            // visit the two warships in ENTITY-MAP order — which differs
            // between a peer that built its map by insertion and one
            // restored from a wire snapshot. Whoever wins, exactly one
            // claim is recorded and it is the same one everywhere.
            const { world, hulk } = await plunderWorld({ secondPirate: true });
            expect(runUntilBoarded(world)).toBeTrue();
            const boarder = hulk.components.get(BoardedComponent)!.boarder;
            expect([PIRATE, SECOND_PIRATE]).toContain(boarder);
            // The loser has stood down rather than sitting on 'board'
            // forever waiting for a prize that is gone.
            for (let i = 0; i < 200; i++) {
                world.step();
            }
            for (const uuid of [PIRATE, SECOND_PIRATE]) {
                expect(world.entities.get(uuid)?.components
                    .get(NpcComponent)?.mode)
                    .withContext(uuid).not.toEqual('board');
            }
            // And the claim never changed hands afterwards.
            expect(hulk.components.get(BoardedComponent)?.boarder)
                .toEqual(boarder);
        });
});

/**
 * ============================================================================
 * An NPC CAPTURES the natural hulk it boards (npcboard2)
 * ============================================================================
 *
 * Reference "NPC boarding of natural hulks (npcboard2)": an Association
 * warship docked about 6 s on a disabled Pegasus, and the moment it left
 * the target panel went from "Disabled / Trader" to "Shield 0% / Assoc";
 * the ship flew off with its shield regenerating. A hulk boarded but not
 * captured stayed disabled, unboardable ("You can't board this ship.") and
 * was shot. The odds are the player's (GUESS).
 */
describe('NPC capture of a natural hulk (npcboard2)', () => {
    /**
     * Runs the board with the dock's one seeded draw pinned to `roll`:
     * the PRNG is left alone until the dock has begun, then every draw
     * reads `roll` until the board is over (the capture draw is the one
     * that counts; nothing else draws in this two-ship world meanwhile
     * that the specs read).
     */
    async function boardWith(roll: number,
        options: Parameters<typeof plunderWorld>[0] = {}) {
        const setup = await plunderWorld({
            pirateCrew: 100, hulkCrew: 10, ...options,
        });
        const { world, pirate, hulk } = setup;
        const random = world.resources.get(RandomResource)!;
        for (let i = 0; i < 4000 && pirate.components
            .get(NpcComponent)?.boardUntil === undefined; i++) {
            world.step();
        }
        expect(pirate.components.get(NpcComponent)?.boardUntil)
            .withContext('docked').toBeDefined();
        const spy = spyOn(random, 'next').and.returnValue(roll);
        for (let i = 0; i < 2000 && pirate.components
            .get(NpcComponent)?.mode === 'board'; i++) {
            world.step();
        }
        spy.and.callThrough();
        expect(pirate.components.get(NpcComponent)?.mode)
            .withContext('board over').not.toEqual('board');
        return { ...setup, hulk };
    }

    it('uses the player\'s crew-ratio odds, from one draw (GUESS)', () => {
        // Crew 100 v 10 is ratio 10: 75% on every board, like the
        // player's (boardCaptureOdds).
        for (const roll of [0, 0.3, 0.74, 0.99]) {
            expect(npcCaptureOdds('a', 'b', 100, 10, roll)).toBe(75);
        }
        expect(npcCaptureSucceeds(75, 0.749)).toBeTrue();
        expect(npcCaptureSucceeds(75, 0.75)).toBeFalse();
        // A crewless boarder never captures.
        expect(npcCaptureOdds('a', 'b', 0, 10, 0)).toBe(0);
        expect(npcCaptureSucceeds(0, 0)).toBeFalse();
    });

    it('makes the hulk a ship of the captor\'s govt, flying, shield 0',
        async () => {
            const { world, hulk, pirate } = await boardWith(0);
            expect(hulk.components.get(GovtComponent)?.id)
                .toEqual(PIRATE_GOVT);
            expect(hulk.components.has(DisabledComponent)).toBeFalse();
            // A new life under a new flag: no plunder record.
            expect(hulk.components.has(BoardedComponent)).toBeFalse();
            expect(hulk.components.get(ShieldComponent)?.current)
                .toBeLessThanOrEqual(1);
            // Still a trader (its own AI type), with a fresh brain.
            const npc = hulk.components.get(NpcComponent)!;
            expect(npc.aiType).toBe(1);
            expect(npc.aggressor).toBeUndefined();
            expect(hulk.components.get(FiringGroupComponent)?.group)
                .toEqual(HULK);
            expect(pirate.components.get(NpcComponent)?.boardTarget)
                .toBeUndefined();
            // It stays up, and its shield regenerates.
            for (let i = 0; i < 300; i++) {
                world.step();
            }
            expect(hulk.components.has(DisabledComponent)).toBeFalse();
            expect(hulk.components.get(ShieldComponent)!.current)
                .toBeGreaterThan(0);
            // Nobody boards it now.
            expect(pirate.components.get(NpcComponent)?.mode)
                .not.toEqual('board');
        });

    it('leaves a hulk it failed to capture disabled and SPENT', async () => {
        const { hulk } = await boardWith(0.99);
        expect(hulk.components.get(GovtComponent)?.id).toEqual(TRADER_GOVT);
        expect(hulk.components.has(DisabledComponent)).toBeTrue();
        expect(hulk.components.get(BoardedComponent)).toEqual(
            jasmine.objectContaining({ boarder: PIRATE, plundered: true }));
    });

    it('never captures with a crewless boarder', async () => {
        const { hulk } = await boardWith(0, { pirateCrew: 0 });
        expect(hulk.components.has(DisabledComponent)).toBeTrue();
        expect(plunderSpent(hulk.components.get(BoardedComponent)))
            .toBeTrue();
    });

    it('never boards a player\'s disabled escort', async () => {
        // GUESS (unmeasured): it is finished, not captured out from under
        // its owner, as before npcboard2.
        const { world, pirate } = await plunderWorld({ playerEscort: true });
        expect(pirate.components.get(NpcComponent)?.mode)
            .not.toEqual('board');
        expect(runUntilBoarded(world, 300)).toBeFalse();
    });

    it('drops every lock and grudge on the prize, and leaves its wing '
        + 'behind', async () => {
            const setup = await plunderWorld({ pirateCrew: 100, hulkCrew: 10 });
            const { world, hulk } = setup;
            // A wingman in formation on the hulk, sharing its firing group.
            const wingman = makeShip(setup.gameData.data.Ship.map
                .get(TRADER_SHIP)!);
            wingman.components.set(MovementStateComponent, {
                accelerating: 0, position: new Position(900, 300),
                rotation: new Angle(0), turnBack: false, turning: 0,
                velocity: new Vector(0, 0),
            });
            wingman.components.set(NpcComponent, { aiType: 1 });
            wingman.components.set(GovtComponent, { id: TRADER_GOVT });
            await completeEntity(world, wingman);
            world.entities.set('npc:wingman', wingman);
            const wing = world.entities.get('npc:wingman')!;
            wing.components.set(FormationComponent,
                { leader: HULK, slot: 0 });
            wing.components.set(FiringGroupComponent, { group: HULK });
            // Disabled too, so it is still about when the hulk is taken
            // (a live trader would have jumped out by then).
            const wingMax = setup.gameData.data.Ship.map.get(TRADER_SHIP)!
                .physics.armor;
            wing.components.set(ArmorComponent, new Stat({
                current: wingMax * 0.05, max: wingMax, min: 0, recharge: 0,
            }));
            wing.components.set(DisabledComponent, { repairAt: null });
            wing.components.get(NpcComponent)!.aggressor = HULK;
            hulk.components.get(NpcComponent)!.aggressor = 'npc:wingman';

            const random = world.resources.get(RandomResource)!;
            const pirate = setup.pirate;
            for (let i = 0; i < 4000 && pirate.components
                .get(NpcComponent)?.boardUntil === undefined; i++) {
                world.step();
            }
            spyOn(random, 'next').and.returnValue(0);
            for (let i = 0; i < 2000
                && hulk.components.has(DisabledComponent); i++) {
                world.step();
            }
            expect(hulk.components.get(GovtComponent)?.id)
                .toEqual(PIRATE_GOVT);
            // The wing keeps its govt and stands on its own.
            expect(wing.components.get(GovtComponent)?.id)
                .toEqual(TRADER_GOVT);
            expect(wing.components.has(FormationComponent)).toBeFalse();
            expect(wing.components.get(FiringGroupComponent)?.group)
                .toEqual('npc:wingman');
            expect(wing.components.get(NpcComponent)?.aggressor)
                .toBeUndefined();
            expect(hulk.components.get(NpcComponent)?.aggressor)
                .toBeUndefined();
        });
});

/**
 * ============================================================================
 * Pirates plunder a disabled PLAYER (gövt Flags 0x1000, "including the
 * player")
 * ============================================================================
 *
 * Reference "Pirates and a disabled player (A9), wave 38", seven runs: a
 * 0x1000 warship that has disabled the player comes alongside, sits on him
 * about 5 s, and takes "<N> tons of cargo and <M> credits stolen!" — as
 * much cargo as its own hold takes, costliest first, and 7.5-8.4% of a
 * 50,000 purse — then turns non-hostile toward him and leaves the system.
 */
describe('pirates plundering a disabled player', () => {
    /**
     * A realistic player victim: no government of its own (nothing gives
     * a player ship one), flown by a peer, carrying a purse — and a
     * XENOPHOBIC pirate govt, gövt Flags1 0x0001 "warships attack everyone
     * except allies", which is how a real pirate government comes to
     * regard a governmentless ship as an enemy in the first place.
     */
    const playerWorld = (extra: Parameters<typeof plunderWorld>[0] = {}) =>
        plunderWorld({
            controlled: true, governed: false, xenophobicPirate: true,
            credits: 20_000, ...extra,
        });
    /** What a 20,000 purse can lose: 17-35 steps of 0.3% (60 a step). */
    const TAKES_OF_20K = Array.from({ length: 19 }, (_, i) => (17 + i) * 60);

    it('takes 17-35 steps of 0.3% of the purse (reference "Pirate plunder '
        + 'share (A9), wave 39")', () => {
            // Rolls at the edges and the middle of the 19-step span.
            const takes = [0, 1 / 19 - 1e-9, 1 / 19, 0.5, 0.9999]
                .map(roll => npcPlunderCredits(50_000, roll));
            expect(takes).toEqual([2_550, 2_550, 2_700, 3_900, 5_250]);
            // Every one of the eighteen measured takes is reachable: n
            // steps of 0.3% of its purse.
            for (const [purse, taken] of [[10_000, 1_020], [10_000, 570],
                [50_000, 3_750], [50_000, 4_200], [100_000, 10_500],
                [200_000, 10_200], [1_000_000, 63_000],
                [1_000_000, 105_000], [5_000_000, 345_000]]) {
                const n = Math.round(taken / (purse * 0.003));
                expect(npcPlunderCredits(purse, (n - 17 + 0.5) / 19))
                    .toBe(taken);
            }
            expect(TAKES_OF_20K).toEqual(
                Array.from({ length: 19 }, (_, i) => (i + 0.5) / 19)
                    .map(roll => npcPlunderCredits(20_000, roll)));
        });

    it('never takes more than the player has', () => {
        expect(npcPlunderCredits(0, 0.5)).toEqual(0);
        expect(npcPlunderCredits(-5, 0.5)).toEqual(0);
        expect(npcPlunderCredits(10, 0.99)).toBeLessThanOrEqual(10);
    });

    it('takes whole commodities in a DRAWN order: a start, then the '
        + 'commodity order, wrapping', () => {
        // The three measured takes into a 50 t hold, each with a start
        // that fits it (a9_xp; blc_pirate; blc_order).
        const xp = new Map([['cargo:1', 50], ['cargo:5', 30]]);
        for (const roll of [2 / 6, 3 / 6, 4 / 6, 5 / 6, 0.999]) {
            expect(npcPlunderCargoPlan(xp, 50, roll))
                .toEqual([['cargo:5', 30], ['cargo:1', 20]]);
        }
        expect(npcPlunderCargoPlan(new Map([
            ['cargo:0', 40], ['cargo:5', 40],
        ]), 50, 0)).toEqual([['cargo:0', 40], ['cargo:5', 10]]);
        const order = new Map([['cargo:0', 15], ['cargo:1', 45],
            ['cargo:5', 25]]);
        expect(npcPlunderCargoPlan(order, 50, 1 / 6))
            .toEqual([['cargo:1', 45], ['cargo:5', 5]]);
        // ...and no fixed order: the same goods from another start.
        expect(npcPlunderCargoPlan(xp, 50, 0)).toEqual([['cargo:1', 50]]);
        // All of it when it fits; nothing into a full hold.
        expect(npcPlunderCargoPlan(new Map([['cargo:0', 20]]), 50, 0.5))
            .toEqual([['cargo:0', 20]]);
        expect(npcPlunderCargoPlan(new Map([['cargo:0', 20]]), 0, 0.5))
            .toEqual([]);
        // jünk after the standard goods; mission cargo never.
        expect(npcPlunderCargoPlan(new Map([
            ['mission:test:courier', 5], ['junk:test:1', 4],
            ['cargo:5', 1], ['cargo:2', 1], ['cargo:3', 1],
        ]), 100, 3 / 6)).toEqual([
            ['cargo:3', 1], ['cargo:5', 1], ['cargo:2', 1],
            ['junk:test:1', 4],
        ]);
    });

    it('boards a disabled player and takes the cut, exactly once',
        async () => {
            const { world, pirate, hulk } = await playerWorld();
            expect(pirate.components.get(NpcComponent)?.mode).toEqual('board');

            expect(runUntilBoarded(world)).toBeTrue();
            const credits = hulk.components.get(CreditsComponent)!.credits;
            expect(TAKES_OF_20K).toContain(20_000 - credits);
            expect(hulk.components.get(BoardedComponent)?.boarder)
                .toEqual(PIRATE);

            // EXACTLY ONCE: the durable record is what stops the same
            // pirate — or the next one — coming back for seconds.
            for (let i = 0; i < 300; i++) {
                world.step();
            }
            expect(hulk.components.get(CreditsComponent)!.credits)
                .toEqual(credits);
        });

    it('sits on the player for the dock before the take', async () => {
        const { world, pirate, hulk } = await playerWorld();
        let dockedAt: number | undefined;
        for (let i = 0; i < 2000 && dockedAt === undefined; i++) {
            world.step();
            if (pirate.components.get(NpcComponent)?.boardUntil
                !== undefined) {
                dockedAt = world.resources.get(TimeResource)!.time;
            }
        }
        expect(dockedAt).toBeDefined();
        expect(plunderSpent(hulk.components.get(BoardedComponent)))
            .toBeFalse();
        expect(runUntilBoarded(world)).toBeTrue();
        const tookAt = world.resources.get(TimeResource)!.time;
        expect(tookAt - dockedAt!).toBeGreaterThanOrEqual(NPC_PLUNDER_DOCK_MS);
        expect(tookAt - dockedAt!).toBeLessThan(NPC_PLUNDER_DOCK_MS + 100);
    });

    /**
     * Reference "NPC boarding approach (npcboard)": the original's pirate
     * flies the last stretch in at about 29 px/s, stops dead ON the player
     * (centre on centre) and sits there with no relative motion until the
     * take. The bug (Matthew, 2026-12-01): a stock Manticore cruised in at
     * 59.7 px/s, counted as "alongside" 139 px out, coasted straight over
     * him and took his cash 158 px out on the far side, still moving.
     */
    describe('comes to rest ON the player before the take (npcboard)', () => {
        /** The stock Manticore's motion (nova:146): inertial, 90 px/s,
         * 54 px/s^2, 90°/s. */
        const MANTICORE = {
            speed: 90, acceleration: 54, turnRate: Math.PI / 2,
        };

        /** Steps to the take, watching the pirate against its prize from
         * the second tick of every dock (the first is the arrival itself,
         * when it is still moving in). */
        function watchTheTake(world: World, pirate: Entity, hulk: Entity) {
            let worstDistance = 0;
            let worstSpeed = 0;
            let dockTicks = 0;
            const apart = () => {
                const a = pirate.components.get(MovementStateComponent)!;
                const b = hulk.components.get(MovementStateComponent)!;
                return {
                    distance: b.position.subtract(a.position).length,
                    speed: b.velocity.subtract(a.velocity).length,
                };
            };
            for (let i = 0; i < 6000; i++) {
                world.step();
                if (plunderSpent(hulk.components.get(BoardedComponent))) {
                    return { took: true, ...apart(), worstDistance, worstSpeed };
                }
                const docked = pirate.components.get(NpcComponent)
                    ?.boardUntil !== undefined;
                dockTicks = docked ? dockTicks + 1 : 0;
                if (dockTicks > 1) {
                    const now = apart();
                    worstDistance = Math.max(worstDistance, now.distance);
                    worstSpeed = Math.max(worstSpeed, now.speed);
                }
            }
            return { took: false, ...apart(), worstDistance, worstSpeed };
        }

        it('does not rob him in passing: a Manticore flying in at speed '
            + 'stops on him first', async () => {
                const { world, pirate, hulk } = await playerWorld({
                    piratePhysics: MANTICORE,
                    pirateVelocity: new Vector(90, 0),
                });
                const take = watchTheTake(world, pirate, hulk);
                expect(take.took).toBeTrue();
                expect(take.distance).toBeLessThanOrEqual(NPC_BOARD_REACH);
                expect(take.speed).toBeLessThan(0.5);
                expect(take.worstDistance)
                    .toBeLessThanOrEqual(NPC_BOARD_REACH + 0.5);
                expect(take.worstSpeed).toBeLessThan(0.5);
            });

        it('matches a DRIFTING player\'s velocity and sits on him',
            async () => {
                const { world, pirate, hulk } = await playerWorld({
                    piratePhysics: MANTICORE,
                    pirateVelocity: new Vector(40, -60),
                    hulkVelocity: new Vector(-30, 50),
                });
                const take = watchTheTake(world, pirate, hulk);
                expect(take.took).toBeTrue();
                expect(take.distance).toBeLessThanOrEqual(NPC_BOARD_REACH);
                // Matched to the hulk's velocity each tick BEFORE the
                // hulk's own disabled coast slows it (DisabledMovement-
                // System runs after the steering): a px/s or so behind
                // while the drift dies away, about a pixel all told.
                expect(take.speed).toBeLessThan(2);
                expect(take.worstSpeed).toBeLessThan(2);
                expect(take.worstDistance)
                    .toBeLessThanOrEqual(NPC_BOARD_REACH + 1.5);
            });

        it('also with a nimble hull (the default: 300 px/s)', async () => {
            const { world, pirate, hulk } = await playerWorld({
                pirateVelocity: new Vector(300, 0),
            });
            const take = watchTheTake(world, pirate, hulk);
            expect(take.took).toBeTrue();
            expect(take.distance).toBeLessThanOrEqual(NPC_BOARD_REACH);
            expect(take.speed).toBeLessThan(0.5);
        });

        it('also with an inertialess hull', async () => {
            const { world, pirate, hulk } = await playerWorld({
                piratePhysics: { ...MANTICORE, inertialess: true },
                hulkVelocity: new Vector(0, 20),
            });
            const take = watchTheTake(world, pirate, hulk);
            expect(take.took).toBeTrue();
            expect(take.distance).toBeLessThanOrEqual(NPC_BOARD_HOLD_REACH);
            expect(take.speed).toBeLessThan(5);
        });

        it('starts the dock over when it is knocked off the player',
            async () => {
                const { world, pirate, hulk } = await playerWorld({
                    piratePhysics: MANTICORE,
                });
                const npc = () => pirate.components.get(NpcComponent)!;
                for (let i = 0; i < 6000 && npc().boardUntil === undefined;
                    i++) {
                    world.step();
                }
                expect(npc().boardUntil).toBeDefined();
                // Halfway through the dock the hulk is shoved 100 px off.
                for (let i = 0; i < 150; i++) {
                    world.step();
                }
                const movement = hulk.components.get(MovementStateComponent)!;
                movement.position = new Position(movement.position.x,
                    movement.position.y + 100);
                world.step();
                expect(npc().boardUntil).toBeUndefined();
                expect(plunderSpent(hulk.components.get(BoardedComponent)))
                    .toBeFalse();
                // It flies back on, sits a whole dock again, and only then
                // takes.
                const take = watchTheTake(world, pirate, hulk);
                expect(take.took).toBeTrue();
                expect(take.distance).toBeLessThanOrEqual(NPC_BOARD_REACH);
            });
    });

    it('takes the cargo its hold has room for into its own hold',
        async () => {
            const { world, pirate, hulk } = await playerWorld({
                pirateHold: 50, cargo: [['cargo:1', 50], ['cargo:5', 30]],
            });
            expect(runUntilBoarded(world)).toBeTrue();
            // 50 t, whole commodities from the drawn start: all the
            // industrial (starts 0-1), or the equipment then 20 industrial.
            const left = new Map(hulk.components.get(CargoComponent)!);
            const took = new Map(pirate.components.get(CargoComponent)!);
            expect([
                JSON.stringify([[['cargo:5', 30]], [['cargo:1', 50]]]),
                JSON.stringify([[['cargo:1', 30]],
                    [['cargo:1', 20], ['cargo:5', 30]]]),
            ]).toContain(JSON.stringify([[...left].sort(), [...took].sort()]));
        });

    // The player's goods are one pool that sits in its cargo escorts first
    // (ship/fleet_pool.ts, measured at the exchange), so the pirate's
    // choice is the fleet's manifest; the tons come out of the player's own
    // hold first, then the escorts'. (MEASURED, backlog follow-up to
    // cargofirst: a fleet whose escorts held all its goods still lost 50 t.)
    it('takes from the FLEET\'s pool when the player has cargo escorts',
        async () => {
            const { world, pirate, hulk } = await playerWorld({
                pirateHold: 50, cargo: [['cargo:1', 10]],
            });
            const escort = makeShip({
                ...getDefaultShipData(), id: TRADER_SHIP, inherentAI: 1,
                physics: { ...getDefaultShipData().physics, freeCargo: 60 },
            });
            escort.components.set(MovementStateComponent, {
                accelerating: 0, position: new Position(30_000, 30_000),
                rotation: new Angle(0), turnBack: false, turning: 0,
                velocity: new Vector(0, 0),
            });
            escort.components.set(PlayerEscortComponent, {
                player: HULK, parent: HULK, provenance: 'hired',
                deal: NO_DEAL,
            });
            await completeEntity(world, escort);
            escort.components.set(CargoComponent,
                new Map([['cargo:1', 40], ['cargo:5', 20]]));
            world.entities.set('escort', escort);
            expect(runUntilBoarded(world)).toBeTrue();
            // A full 50 t off the pool (measured, blc_pirate / blc_order),
            // whichever start was drawn: all 50 industrial, or 20
            // equipment then 30 industrial; the ship's own 10 go first.
            const took = new Map(pirate.components.get(CargoComponent)!);
            expect([...took.values()].reduce((a, b) => a + b, 0)).toBe(50);
            expect(hulk.components.get(CargoComponent)!.has('cargo:1'))
                .toBeFalse();
            const left = new Map(escort.components.get(CargoComponent)!);
            expect([
                JSON.stringify([['cargo:5', 20]]),
                JSON.stringify([['cargo:1', 20]]),
            ]).toContain(JSON.stringify([...left].sort()));
        });

    it('tells the player what happened: tons and credits', async () => {
        // No dialog opens, so the event is the only feedback there is.
        const { world, hulk } = await playerWorld({
            pirateHold: 50, cargo: [['cargo:0', 20]],
        });
        const taken: { credits: number, tons: number }[] = [];
        world.addSystem(new System({
            name: 'CollectPlundered',
            events: [PlayerPlunderedEvent],
            args: [PlayerPlunderedEvent, UUID] as const,
            step(plundered, uuid) {
                if (uuid === HULK) {
                    taken.push(plundered);
                }
            },
        }));
        expect(runUntilBoarded(world)).toBeTrue();
        expect(taken.length).toBe(1);
        expect(taken[0].tons).toBe(20);
        expect(TAKES_OF_20K).toContain(taken[0].credits);
        expect(hulk.components.get(CreditsComponent)!.credits)
            .toEqual(20_000 - taken[0].credits);
        expect(playerPlunderedMessage(taken[0].credits, taken[0].tons))
            .toEqual(`20 tons of cargo and ${taken[0].credits
                .toLocaleString('en-US')} credits stolen!`);
    });

    it('then lets the player go: non-hostile toward him, and leaving',
        async () => {
            const { world, pirate, hulk } = await playerWorld();
            expect(runUntilBoarded(world)).toBeTrue();
            const npc = pirate.components.get(NpcComponent)!;
            expect(npc.pacifiedFrom).toEqual(HULK);
            expect(npc.mode).toEqual('depart');
            expect(npc.boardTarget).toBeUndefined();
            expect(npc.boardUntil).toBeUndefined();
            // The player stays disabled and is not attacked again.
            for (let i = 0; i < 300; i++) {
                world.step();
                expect(world.entities.get(PIRATE)?.components
                    .get(NpcComponent)?.mode).not.toEqual('attack');
            }
            expect(hulk.components.has(DisabledComponent)).toBeTrue();
        });

    /**
     * mïsn Flags 0x8000 "Mission will fail if player is boarded by
     * pirates" (EVN Bible) — the Pirate Offshoot string nova:719-726.
     * The plunder-boarding above IS that piracy (#106).
     */
    it('fails the owner\'s 0x8000-flagged missions when pirates board '
        + 'them, and only those', async () => {
            const { world, hulk } = await playerWorld();
            const active = (id: string, flagged: boolean): ActiveMission => ({
                id, acceptedDay: 0, acceptedAt: 'test:planet',
                travelPlanet: null, returnPlanet: null, cargoType: -1,
                cargoQty: 0, cargoLoaded: false, travelDone: false,
                deadlineDay: null,
                ...(flagged ? { failIfBoardedByPirates: true } : {}),
            });
            hulk.components.set(MissionsComponent, new Map([
                ['test:courier', active('test:courier', true)],
                ['test:tour', active('test:tour', false)],
            ]));
            expect(runUntilBoarded(world)).toBeTrue();
            const missions = hulk.components.get(MissionsComponent)!;
            expect(missions.get('test:courier')?.failed).toBeTrue();
            expect(missions.get('test:courier')?.failCause).toBe('plundered');
            expect(missions.get('test:tour')?.failed).toBeUndefined();
            expect(missions.get('test:tour')?.failCause).toBeUndefined();
        });

    it('will not touch a player who is still flying', async () => {
        // The disabled-first rule is this engine's, not the Bible's, and
        // it applies to the player exactly as it does to a hulk.
        const { world, pirate } = await playerWorld({ disabled: false });
        expect(pirate.components.get(NpcComponent)?.mode).not.toEqual('board');
        expect(runUntilBoarded(world, 400)).toBeFalse();
    });

    it('lets the player become plunderable again after a jump', async () => {
        // The player's record resets on the same life-segment boundaries a
        // hulk's does (clearPlunderRecord), so being robbed once is not a
        // permanent immunity either.
        const { world, hulk } = await playerWorld();
        expect(runUntilBoarded(world)).toBeTrue();
        expect(plunderSpent(hulk.components.get(BoardedComponent))).toBeTrue();

        world.emit(InitiateJumpEvent, { to: 'test:elsewhere' }, [HULK]);
        world.step();
        expect(plunderSpent(hulk.components.get(BoardedComponent)))
            .toBeFalse();
    });
});

/**
 * ============================================================================
 * A plunderer's fire never kills its prize (npcPlunderSparesVictim)
 * ============================================================================
 *
 * MEASURED (reference "Plunder overkill (A9)", 2026-11-28): a gövt
 * 0x1000 warship's 3000-damage bolt on a 1500-armor player left him
 * disabled ("Ship disabled.", then plundered). The same gun in a govt
 * without 0x1000 destroyed him with the same first hit.
 */
describe('NPC plunder: overkill is clamped (gövt Flags 0x1000)', () => {
    const SHOT = 'weapon:pirate-shot';
    const overkill = {
        shield: 1e6, armor: 3000, ionization: 0, ionizationColor: 0xffffff,
        passThroughShield: 0, knockback: 0,
    };

    /** One overkill hit from a shot the pirate fired, on a victim at
     * `armor` / 1500. */
    async function overkillHit(options: Parameters<typeof plunderWorld>[0]
        & {
            mission?: boolean,
            /** Hits landing in the same tick, as a volley's bolts do. */
            hits?: number,
            /** Each hit's armor damage (default 3000). */
            armorDamage?: number,
        }, armor = 1500) {
        const { world, hulk } = await plunderWorld({
            disabled: false, xenophobicPirate: true, ...options,
        });
        if (options?.mission) {
            // plunderWorld's missionShip has no live owner, so
            // MissionShipCleanupSystem deletes it; a disconnected owner
            // keeps it in the world.
            hulk.components.set(MissionShipComponent, {
                mission: 'test:mission', owner: 'some player',
                ownerDisconnected: true,
            });
        }
        hulk.components.set(ArmorComponent, new Stat({
            current: armor, max: 1500, min: 0, recharge: 0,
        }));
        // What a projectile, beam or blast of the pirate's puts on the
        // hit (combat/plunder_spare.ts), then DamageSystem applies it.
        const armorFloor = plunderArmorFloor(PIRATE, hulk,
            id => world.entities.get(id),
            world.resources.get(SimulationGameDataResource));
        for (let i = 0; i < (options?.hits ?? 1); i++) {
            world.emit(DamagedEvent, {
                damage: { ...overkill,
                    armor: options?.armorDamage ?? overkill.armor },
                damager: SHOT,
                ...(armorFloor === undefined ? {} : { armorFloor }),
            }, [HULK]);
        }
        world.step();
        return hulk;
    }
    const armorLeft = (hulk: Entity) =>
        hulk.components.get(ArmorComponent)!.current;

    it('leaves a player it would plunder disabled at the floor, not dead',
        async () => {
            const hulk = await overkillHit({ controlled: true });
            expect(armorLeft(hulk)).toEqual(NPC_PLUNDER_ARMOR_FLOOR);
            expect(hulk.components.has(DisabledComponent)).toBeTrue();
            expect(hulk.components.has(ExplodingComponent)).toBeFalse();
        });

    it('destroys him when the govt does not plunder (the control)',
        async () => {
            const hulk = await overkillHit({ controlled: true,
                plunders: false });
            expect(armorLeft(hulk)).toEqual(0);
            expect(hulk.components.has(ExplodingComponent)).toBeTrue();
        });

    // Reference "Disabled targets: jammers, finishing, boarding
    // (distarget)": the stock Pirate govt's AI 3 shot an AI 1 trader
    // through its disable and destroyed it (the earlier GUESS spared it).
    it('does NOT spare a trader-type NPC', async () => {
        for (const aiType of [1, 2]) {
            const hulk = await overkillHit({ aiType });
            expect(armorLeft(hulk)).withContext(`AIType ${aiType}`)
                .toEqual(0);
            expect(hulk.components.has(ExplodingComponent))
                .withContext(`AIType ${aiType}`).toBeTrue();
        }
    });

    it('kills whatever it would not plunder', async () => {
        const cases: [string, Parameters<typeof overkillHit>[0]][] = [
            ['a warship-type NPC victim', { aiType: 3 }],
            ['a mission ship', { mission: true }],
            ['a victim already robbed', { alreadyBoarded: 'npc:earlier' }],
            ['a non-warship firer (AI 4)', { boarderAiType: 4 }],
        ];
        for (const [label, options] of cases) {
            const hulk = await overkillHit(options);
            expect(armorLeft(hulk)).withContext(label).toEqual(0);
            expect(hulk.components.has(ExplodingComponent))
                .withContext(label).toBeTrue();
        }
    });

    it('clamps a hit from above the disable line and a whole volley',
        async () => {
            // MEASURED: two_trp (900 a hit: 1500 -> 600, 40% and still
            // flying, then 600 -> the floor) and volley_trp (four 400
            // bolts landing together on 1500: the floor, not -100).
            const fromForty = await overkillHit({ controlled: true,
                armorDamage: 900 }, 600);
            expect(armorLeft(fromForty)).toEqual(NPC_PLUNDER_ARMOR_FLOOR);
            expect(fromForty.components.has(ExplodingComponent)).toBeFalse();
            const volley = await overkillHit({ controlled: true, hits: 4,
                armorDamage: 400 });
            expect(armorLeft(volley)).toEqual(NPC_PLUNDER_ARMOR_FLOOR);
            expect(volley.components.has(DisabledComponent)).toBeTrue();
            expect(volley.components.has(ExplodingComponent)).toBeFalse();
        });

    it('never heals a hull already below the floor', async () => {
        const hulk = await overkillHit({ controlled: true }, 0.5);
        expect(armorLeft(hulk)).toEqual(0.5);
    });
});
