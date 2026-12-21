import { GovtData } from 'novadatainterface/govt_data';
import { MissionData } from 'novadatainterface/mission_data';
import { Angle } from 'nova_ecs/datatypes/angle';
import { Position } from 'nova_ecs/datatypes/position';
import { Vector } from 'nova_ecs/datatypes/vector';
import { Entity } from 'nova_ecs/entity';
import { SimulationGameDataInterface } from '../../client/gamedata/simulation_game_data.js';
import { FiringGroupComponent, markDudeBooty, markImmuneToPlayer } from '../ship/index.js';
import { auxShipsMatchSystem, SystemInfo } from './mission_ship_logic.js';
import { MovementStateComponent } from 'nova_ecs/plugins/movement_plugin';
import {
    MissionShipComponent, missionJumpInDelayMs, PendingMissionJumpComponent,
} from '../player/index.js';
import {
    beginArrivalBrake, HYPERSPACE_ARRIVAL_DISTANCE, HYPERSPACE_ARRIVAL_SPEED,
} from '../travel/index.js';
import {
    GOAL_CHASE_OFF, GOAL_ESCORT, GOAL_RESCUE, ShipObjective, shipsToSpawn, GOAL_NONE,
    GOAL_OBSERVE } from '../player/index.js';
import {
    FormationComponent, formationSlotPosition, formationSpacing, NpcComponent,
} from '../npc/index.js';
import {
    applyStartsDisabledData,
    makeHulk,
    jumpInState,
    makeNpcShip,
    pickWeighted,
    spawnTestPasses,
} from '../spawn/index.js';
import {
    MissionsComponent, PendingAutoAbortShipsComponent,
} from '../player/index.js';
import { ControlBitsComponent } from '../ncb/index.js';
import { SystemHoldComponent } from '../npc/index.js';
import { TargetComponent } from '../ship/index.js';

/**
 * Builds the mission special/aux ships the owning player's client
 * must insert when its ship enters a system — the player-local half
 * of the multiplayer design documented in mission_ship_plugin.ts.
 *
 * Runs on the OWNER'S CLIENT, before the (docked or jumping) player
 * entity is re-inserted into the simulation: it clears the stale
 * `live` rosters ON THE PLAYER ENTITY (so the mutation rides the
 * player's own insertion record) and returns the fully-formed ship
 * entities for the caller to push through the same input-record
 * addEntity path as hired escorts. Plain randomness (dude table
 * picks, spawn placement) is fine here: the resulting entities are
 * baked into the records, so every peer sees identical ships.
 *
 * mïsn ShipStart placement:
 *  - 1 (jump in from hyperspace): the whole batch jumps in together after
 *    one random delay, about 2,000 px from the system centre, flying in
 *    fast and braking to its cruise (JumpInBatch, measured in wave 54); a
 *    take-off in a system the batch has already arrived in finds it there
 *    at once (alreadyHereState, #413). Following escorts that arrive
 *    with their owner use the owner's arrival instead
 *    (MissionShipArrival).
 *  - 0 (randomly in the system): scattered in the gameplay box.
 *  - 2 (randomly, cloaked): scattered. Cloaking follows the hull's
 *    ordinary NPC rules (no forced initial cloak). A RESCUE ship
 *    (ShipGoal 5) with it starts live and WAITING rather than adrift
 *    (reference "Contraband / rescue / A14, wave 19"; buildShip).
 *  - -1..-16 (on a nav default): ON that sÿst nav default, the
 *    system's Nth stellar (navDefaultPosition), at rest. MEASURED
 *    (reference "Ship explosion reach, wave 29": four ShipStart -2 hulks
 *    sat within 0.4 px of nav default 2's marker, on screen and off).
 *    A system with fewer stellars than that scatters as ShipStart 0
 *    (GUESS: never seen).
 *
 * mïsn ShipBehav:
 *  - 0 (always attack the player): spawns aggressed at the owner, and
 *    the owner stays its standing foe (MissionShipComponent
 *    `attacksOwner`, swornFoeOf): when another ship pulls it into a
 *    fight, it comes back to the player.
 *  - 1 (protect the player): flies in formation on the owner and
 *    shares the owner's firing group (like hired escorts). Escort-goal
 *    ships behave the same way. That puts it in the owner's FLOCK, which
 *    is what its own brain keys on (NpcDecisionSystem, through
 *    npc/allegiance.ts's flockPlayer): it never counts the owner or their
 *    flock as a hostile or an aggressor, whatever its government thinks
 *    of the owner's legal record, and it engages whoever is attacking the
 *    owner (mission_protector_test.ts).
 *  - 2 (destroy enemy stellars): planet bombardment isn't modeled;
 *    standard AI (documented gap).
 *
 * ONE LIVE BATCH PER SYSTEM — mïsn ShipSyst -6, "Whatever system the
 * player is in (i.e. follow him around)". The parenthetical describes the
 * EFFECT, not the mechanism: ShipSyst is a spawn-system SELECTOR, and every
 * other value of it names where the ships appear (-1 the initial system, -3
 * TravelStel's, a specific id, a govt's). -6 names "here, wherever here is"
 * — so the ships keep turning up wherever the player goes because they are
 * SPAWNED THERE, not because they flew there. They are despawned with the
 * system the player leaves (MissionShipCleanupSystem's owner-absence rule)
 * and a fresh batch appears in the one they enter.
 *
 * Two rules keep that to ONE batch, and both are needed because a
 * ShipBehav 1 ship is indistinguishable from a hired escort by every
 * structural test — it flies in formation on the player and shares their
 * firing group, so the escort chain genuinely tops out at the player:
 *
 *  1. A mission ship NEVER RIDES a transition. MarkPlayerEscortsSystem
 *     will not mark one, and sweepableEscorts will not sweep one whatever
 *     markers it wears (player_escort_plugin.ts).
 *  2. The respawn only builds the SHORTFALL against what the system
 *     already holds (LiveMissionShips below), so the entry that does NOT
 *     rebuild the world — a lift-off back into the system just landed in —
 *     cannot lay a second batch on top of the first either.
 *
 * Without them the batch grows by its ShipCount at every hop, which is
 * Matthew's playtest report against "Cause Havoc for Dani" (stock mïsn
 * 665, whose OnAccept `S792` starts the invisible mïsn 792: ShipCount 1,
 * ShipSyst -6, ShipBehav 1 — Karrod's flagship).
 *
 * SPECIAL SHIPS WITH AN OUTSTANDING GOAL DO NOT LEAVE THE SYSTEM. The
 * Bible does not say so in as many words, but ShipGoal 6 does: "Chase
 * them off (either kill them or scare them into jumping out of the
 * system)". A goal that is ABOUT making the ships leave is only a goal at
 * all if the ships of the other goals — destroy, disable, board, escort,
 * observe, rescue — stay put; otherwise every destroy target could
 * quietly satisfy nothing by warping out, and the player would be left
 * hunting a system that no longer contains their quarry.
 *
 * So goal ships other than chase-off targets get BOTH a suppressed
 * departure timer (MISSION_SHIP_NO_DEPART_MS) and a SystemHoldComponent
 * (system_hold.ts, reason 'missionGoal'), which between them close every
 * route a ship has out of a system under its own power. Chase-off targets
 * keep natural timers and flee behavior, since leaving is the point. Aux
 * ships are pure atmosphere and keep ordinary NPC behavior throughout.
 *
 * EXCEPT OBSERVE TARGETS (ShipGoal 4), MEASURED (reference "A mission
 * ship with an outstanding goal (A12), wave 41"): an AI 1 observe target
 * did not wait to be observed. It sat on the port about 18 s after the
 * player's take-off, flew straight out and left the system about 40 s in,
 * the mission still active (its ships come back on the next entry,
 * shipsToSpawn). So an observe target keeps its AI's ordinary departure,
 * like a chase-off one; a mission author keeps it around with its AI type
 * or a ShipBehav. GUESS: the other goals stay held (only observe was
 * measured; destroy / disable / board targets of AI 3/4 hunt or patrol
 * anyway, so the hold matters mostly for AI 1/2 targets).
 *
 * The hold is released — by MissionShipTrackSystem — as soon as the
 * objective is complete or failed, so a boarded sample-carrier or a
 * chased-down bounty is free to go about its business again.
 *
 * NOR DOES THE GOAL KEEP A HULL THAT HAS RUN DRY, MEASURED (reference "A
 * dry standoff hull that is held ... (ammohold)", finding 1): a stock Fed
 * Patrol Boat (shïp Flags2 0x0080, "run away if out of ammo") as a
 * ShipGoal 0 destroy target with ShipBehav -1 turned away about 1 s after
 * its last Raven and jumped out 12 s after its last hit, like a goal-less
 * mission ship and the system's own traffic. So the 0x0080 departure
 * (npc_decision.ts) overrides the 'missionGoal' hold and drops it. What
 * kept a dry Patrol Boat fighting was ShipBehav 0 ("always attack the
 * player"), with or without a goal. The rest of the hold (the trader with
 * nowhere to go, the timer, a flee to the rim) is unchanged: nothing
 * measured contradicts it.
 */

/** mïsn ShipStart 2: "Appear randomly, cloaked" (Bible). A rescue ship
 * with it starts WAITING, not adrift (see buildShip). */
export const SHIP_START_RANDOM_CLOAKED = 2;

/** Sim time (ms) that never arrives: suppresses NPC auto-departure.
 * A large finite number (not Infinity) so it survives JSON codecs. */
export const MISSION_SHIP_NO_DEPART_MS = 1e15;

/** What spawn building needs from the mission universe (implemented
 * by spaceport/mission_universe.ts; narrowed here so the sim-side
 * modules never depend on the spaceport). */
export interface MissionShipUniverse {
    getMission(id: string): MissionData | undefined;
    systemIdOfPlanet(planetId: string, bits: ReadonlySet<number>):
        string | undefined;
    getGovt(id: string): GovtData | undefined;
    getSystemInfo(systemId: string): SystemInfo | undefined;
    /**
     * Whether two system ids are stacked copies of one system (same name
     * and map position under mutually exclusive Visibility), so a ship
     * objective frozen to the copy the player cannot enter still spawns
     * in the copy they do (mïsn 737's Moash fleet, frozen to nova:765
     * while the player flies into nova:308).
     */
    sameSystem?(a: string, b: string): boolean;
}

/**
 * mïsn ShipStart -1..-16 "Appear on top of this nav default": where the
 * sÿst's `navDefault`th stellar (1-based; its Nav Defaults are its
 * stellars in order, sÿst NavDef 1-16, which SystemData.planets keeps)
 * stands. Undefined when the system has no such stellar or its data
 * fails to load; the caller then scatters the ship as ShipStart 0.
 */
export async function navDefaultPosition(
    gameData: SimulationGameDataInterface, systemId: string,
    navDefault: number): Promise<Position | undefined> {
    try {
        const system = await gameData.data.System.get(systemId);
        const planetId = system.planets[navDefault - 1];
        if (planetId === undefined) {
            return undefined;
        }
        const planet = await gameData.data.Planet.get(planetId);
        return new Position(planet.position[0], planet.position[1]);
    } catch (e) {
        console.warn(`Nav default ${navDefault} of ${systemId} failed `
            + 'to load:', e);
        return undefined;
    }
}

/**
 * A mission ship that "appears randomly" (ShipStart 0 and 2, and the
 * fallbacks) is scattered over a square of this half-size round the system
 * centre, px, at rest. NOT MEASURED: it was the traffic's starting scatter
 * too until #412 narrowed that one to the original's 800 px (reference wave
 * 55, which did not look at mission ships), so this keeps its own constant.
 */
export const MISSION_SCATTER_HALF_SIZE = 2000;

function scatter(random: () => number): Position {
    return new Position(
        (random() * 2 - 1) * MISSION_SCATTER_HALF_SIZE,
        (random() * 2 - 1) * MISSION_SCATTER_HALF_SIZE);
}

/**
 * The parts of an ActiveMission the spawn builders read. Structural
 * rather than the io-ts type so the in-flight accept path can hand over
 * the mission it JUST resolved, before it is on any entity.
 */
type MissionShipSource = {
    shipObjective?: ShipObjective,
    shipName?: string,
    shipSubtitle?: string,
    travelPlanet: string | null,
    returnPlanet: string | null,
    /** The deferred auto-abort kind (a përs replacement's rescue, the
     * Refuel Traders): its rescue ship WAITS instead of drifting as a
     * hulk (see buildShip's GOAL_RESCUE branch). */
    autoAbortOnBoard?: boolean,
};

interface SpawnContext {
    gameData: SimulationGameDataInterface;
    universe: MissionShipUniverse;
    ownerUuid: string;
    random(): number;
    /** Next free formation slot on the owner. */
    nextSlot: number;
    /** The owner's control bits, for resolving stellars to the VISIBLE
     * copy of a stacked duplicate system (mission_universe.ts) and for
     * the düde draws' shïp AppearOn (appearingDudeShips). An owner with
     * no ControlBitsComponent holds none: the empty set. */
    bits: ReadonlySet<number>;
    /** The owner's own arrival, when they are jumping in or coming out
     * of a gate (see MissionShipArrival): a following escort comes in with
     * them. */
    arrival?: MissionShipArrival;
    /** The owner is not arriving but LIFTING OFF from here (or their saved
     * pilot starts a session here): where their ship starts. A ShipStart 1
     * batch
     * that has already arrived in this system is placed around it
     * (alreadyHereState). Absent for every other entry. */
    launchFrom?: Position;
}

/**
 * WHERE THE OWNER ARRIVES, for a hyperspace jump into the system: its
 * arrival station (position, heading, velocity, sprite frame width); for
 * a hypergate or wormhole, the arrival gate (`gate`, below).
 *
 * A mission's ESCORT that FOLLOWS the player — ShipSyst -6 ("whatever
 * system the player is in") with ShipBehav 1 (protect the player) or
 * ShipGoal 3 (escort them), so it flies in the player's formation — and
 * that does not "appear randomly" (ShipStart 0 or 2) JUMPS IN WITH THE
 * PLAYER instead of being re-placed by its ShipStart roll (Matthew
 * 2026-11-28: "When jumping to subsequent systems, it's not placed in
 * formation. It appears somewhere in the system currently").
 *
 * MEASURED (reference "Mission escorts across a jump, missionescort"):
 *  - ShipStart 1 ("jump in from hyperspace", ARPIA's Pirate Raid escort):
 *    the original's Kit Escort appeared within 0.5 s of the player, on the
 *    player's own arrival lane, BEHIND the player by about the distance it
 *    had been trailing when the player jumped (about 750 px at the jump,
 *    880 px on arrival, the player's ship racing ahead at full speed), and
 *    flew back into formation;
 *  - ShipStart -2 (nav default 2), held off by a Hold order: it was in the
 *    new system (Tab found it) but NOT at the nav default (on the radar)
 *    nor anywhere on the radar: far off, as the trailing reading predicts
 *    (GUESS: treated like ShipStart 1);
 *  - ShipStart 0 ("appear randomly"): it appeared about 1,500 px AHEAD of
 *    the arriving player, just past the system's centre, and flew to it:
 *    a random place, as at any entry. So ShipStart 0 / 2 keep their roll.
 *
 * NovaJS puts it ON ITS FORMATION STATION around the arrival point,
 * coasting at the player's arrival velocity: exactly how the player's
 * carried hired escorts come in (landed_escorts.ts placeCarriedEscort).
 * The trailing distance is not carried through the jump (a v1 seam the
 * hired escorts share: they too would have been trailing).
 */
export interface MissionShipArrival {
    position: Position;
    rotation: Angle;
    velocity: Vector;
    /** The owner's sprite frame width (formation spacing). */
    frameWidth: number;
    /**
     * The owner came in by HYPERSPACE JUMP, so `rotation` is their arrival
     * heading, away from the system they came from: a ShipStart 1 batch
     * jumps in from that side (drawJumpInBatch). Absent for a gate, a
     * session start or a recovery re-entry, after which its bearing is
     * random, as after a lift-off.
     */
    hyperspace?: true;
    /**
     * The owner comes out of a HYPERGATE or a WORMHOLE: `position` is that
     * gate's centre and `rotation` the emergence direction (see
     * client/system_entry.ts gateEmergenceArrival). The escort comes out
     * of the same gate, ON its centre, at rest, facing that way, and flies
     * to its formation station from there: exactly how the player's held
     * hired escorts come out (landed_escorts.ts GateEmergence, reference
     * "Hypergate emergence, wave 59"). See {@link arrivesWithOwner} for
     * which escorts.
     */
    gate?: true;
}

/**
 * Where a replacement ship is put: the përs hull's own place in the
 * world (përs Flags 0x0040). Passed instead of a ShipStart roll, so the
 * special ship appears exactly where the ship you were talking to was.
 */
export interface ReplacementPlacement {
    position: Position;
    rotation: Angle;
    velocity: Vector;
    /**
     * The përs's own shïp class. The Bible's replacement is a swap of
     * one hull for another, and the stock data is authored so the
     * mission's ShipDude can produce the same class the përs flies — so
     * when it CAN, it does, and the trader you hailed keeps its
     * silhouette instead of turning into a different ship mid-sentence.
     * A dude table that cannot produce it falls back to a normal
     * weighted draw.
     */
    preferShipId?: string;
}

/**
 * mïsn Flags 0x0800: "The special ships' type will be selected at mission
 * start and then kept the same whenever the special ships for that
 * mission are created, until the mission ends. This can be used for
 * (e.g.) 'attack pirate' missions where you want the type of the enemy
 * ship to be random at first but you don't want it to change every time
 * the player lands or re-enters the system." (EVN Bible)
 *
 * One weighted draw from the düde, made the FIRST time the mission's
 * special ships are built and written onto the ShipObjective (an
 * additive `shipId`, on the owner's synced MissionsComponent) so every
 * later system entry — and every peer, which sees only the spawned
 * hulls — gets the same class. "At mission start" is the Bible's word;
 * the accept path has no düde data in hand and nothing can observe the
 * class before the first spawn, so the first spawn is where it is
 * fixed. Missions accepted before this existed carry no `shipId` and are
 * frozen at their next spawn. Stock leans on it: nova:132 "Escort
 * Merchant", the Bounty Hunter targets 258-278, the six duels 759-764
 * (whose "opponent" used to change hull between systems) — 118 stock
 * missions in all. Aux ships are untouched: the flag names the special
 * ships only. Undefined when the düde is unloadable, which buildShip then
 * reports on its own.
 */
async function freezeShipType(ctx: SpawnContext,
    dudeId: string): Promise<string | undefined> {
    try {
        const dude = await ctx.gameData.data.Dude.get(dudeId);
        const ships = await appearingDudeShips(ctx, dude.ships);
        return pickWeighted(ships, { next: ctx.random })?.id;
    } catch {
        return undefined;
    }
}

/**
 * shïp AppearOn on a MISSION'S düde draw (#140). The Bible puts the gate
 * on the ship class, not on where the düde is used: "Ships of this type
 * will not show up in dude resources if this expression evaluates to
 * false." So mïsn ShipDude and AuxShipDude draws are gated exactly like a
 * sÿst DudeTypes draw (npc_spawn_plugin / spawn_bits.ts) — the same test
 * evaluator (spawnTestPasses: control bits only, an unparseable test
 * fails), the same "drop the failing classes, draw from the rest by
 * weight". Stock relies on it: 356 mïsn ShipDude/AuxShipDude references
 * point at a düde holding a gated class — the `!b333` Fed and Auroran
 * capital ships, the Polaris hulls that change with b1301-b1309, the
 * `b8888` advanced pirates.
 *
 * WHOSE BITS. The OWNER'S — the player whose mission it is — not the
 * room's. That is safe for determinism where a system's traffic is not:
 * these ships are built on the owner's client and enter the simulation
 * as finished entities on the owner's own input record (the module
 * comment above), so no peer ever re-evaluates the test. It is also the
 * only sensible reading: the mission, its OnAccept bits and the story
 * beat the variant belongs to are all that player's.
 *
 * A DÜDE THE BITS EMPTY falls back to its full table. The NPC table drops
 * such a düde (its weight goes to the rest of the system's traffic), but a
 * mission has nothing else to spawn — dropping it would leave a destroy or
 * escort goal with no ship to satisfy it. Stock has single-class düdes a
 * mission names (nova:182 / 271 `b1307`, 254 / 243 `!b333`, 268 `!b334`),
 * presumably authored for missions whose bits admit them; the original's
 * answer for a düde the bits empty is unconfirmed (a reference-Mac
 * experiment could settle it).
 *
 * Not gated: a përs replacement's own class (preferShipId — the Bible
 * keeps it "regardless of the probabilities in the düde resource", so the
 * hull you hailed never morphs) and a class frozen by Flags 0x0800 (drawn
 * through this gate at the first spawn, and "kept the same ... until the
 * mission ends").
 */
async function appearingDudeShips<T extends { id: string }>(
    ctx: SpawnContext, ships: readonly T[]): Promise<readonly T[]> {
    // A class whose data will not load cannot be built either way; it
    // is left out here and reported by buildShip if nothing else is left.
    const passes = await Promise.all(ships.map(async ship => {
        try {
            const { appearOn } = await ctx.gameData.data.Ship.get(ship.id);
            return spawnTestPasses(appearOn || undefined, ctx.bits);
        } catch {
            return false;
        }
    }));
    const appearing = ships.filter((_, index) => passes[index]);
    return appearing.length > 0 ? appearing : ships;
}

/** Whether a special ship flies in its owner's formation: ShipBehav 1
 * (protect the player) or ShipGoal 3 (escort them). */
function formsOnOwner(options: { behavior: number, goal: number }): boolean {
    return options.behavior === 1 || options.goal === GOAL_ESCORT;
}

/**
 * Whether a following formation escort with this ShipStart comes in with
 * its owner on `arrival` rather than at its ShipStart roll.
 *
 *  - A hyperspace jump: every ShipStart but the random ones (0, 2), as
 *    measured (MissionShipArrival).
 *  - A hypergate / wormhole (`arrival.gate`): EVERY ShipStart. MEASURED
 *    (reference "Mission escorts through gates and wormholes, mescgate"):
 *    the Kit Escort with ShipStart 1 (Pirate Raid I's) AND with ShipStart 0
 *    (Matthew's ARPIA mïsn 950, Jullin) faded in AT the arrival gate's
 *    centre 0.1-0.75 s after the player, nearly at rest, and flew to
 *    formation, both ways through the gate; the ShipStart 0 one did NOT
 *    get the random place it gets after a jump. ShipStart 2 and the nav
 *    defaults (-1..-16) are not measured (GUESS: the same).
 */
function arrivesWithOwner(arrival: MissionShipArrival,
    shipStart: number): boolean {
    return arrival.gate === true
        || (shipStart !== 0 && shipStart !== SHIP_START_RANDOM_CLOAKED);
}

/**
 * How far a ShipStart 1 batch's bearing after a JUMP strays from the
 * direction of the system the player came from, radians either way.
 * MEASURED (wave 54, finding 4): arrivals into Bravo at 264-275 degrees
 * (the player came from due west), re-entries into Alpha at 85-96 (from
 * due east). Medium confidence: both test systems had one link only, so
 * "the player's origin" and "the linked system" were not told apart;
 * NovaJS uses the player's own arrival heading (MissionShipArrival
 * .hyperspace).
 */
export const MISSION_ARRIVAL_BEARING_JITTER = 6 * Math.PI / 180;

/**
 * How far each ship of a ShipStart 1 batch sits to either side of the
 * batch's arrival lane, px (a uniform draw per ship, across the lane, so
 * the distance from the centre hardly changes). MEASURED loosely (wave
 * 54, finding 2, medium confidence, two runs): all four of a ShipCount 4
 * showed in one radar refresh within about 300 px of each other. GUESS:
 * the shape of the spread.
 */
export const MISSION_ARRIVAL_SPREAD = 150;

/**
 * How far from the player a ShipStart 1 ship is placed on a take-off in a
 * system its batch has already arrived in, px: a uniform draw, at a random
 * bearing, at rest. MEASURED (wave 54, "Later entries without a jump-in"):
 * 141-937 px from the player (348-761 px in the take-offs from the centre
 * port), on the radar in the first space frame, sitting still for 1-1.7 s
 * before it moved off at its cruise. GUESS: the uniform shape and the
 * bearing (where the ship had flown to before the landing was not
 * recorded).
 */
export const MISSION_ALREADY_HERE_DISTANCE = { min: 150, max: 900 } as const;

/**
 * ONE draw for a whole ShipStart 1 batch (wave 54: all of a ShipCount
 * arrive together, from one side): the delay, the bearing from the system
 * centre and the distance out. After a hyperspace jump the bearing is the
 * side the player came from (MissionShipArrival.hyperspace, give or take
 * MISSION_ARRIVAL_BEARING_JITTER); after a lift-off, a gate or a session
 * start, any bearing.
 */
export interface JumpInBatch {
    delayMs: number;
    bearing: Angle;
    distance: number;
}

function drawJumpInBatch(ctx: SpawnContext): JumpInBatch {
    const bearing = ctx.arrival?.hyperspace
        ? ctx.arrival.rotation.add(Math.PI
            + (ctx.random() * 2 - 1) * MISSION_ARRIVAL_BEARING_JITTER)
        : new Angle(ctx.random() * 2 * Math.PI);
    const { min, max } = HYPERSPACE_ARRIVAL_DISTANCE;
    const distance = min + ctx.random() * (max - min);
    return { delayMs: missionJumpInDelayMs(ctx.random), bearing, distance };
}

/**
 * Where one ship of a ShipStart 1 batch comes out of hyperspace: on the
 * batch's lane (its bearing and distance from the system centre), up to
 * MISSION_ARRIVAL_SPREAD to either side, flying straight for the centre at
 * HYPERSPACE_ARRIVAL_SPEED (the arrival brake then takes it down to its
 * cruise: ArrivalBrake).
 */
function jumpInBatchState(batch: JumpInBatch, random: () => number) {
    const out = batch.bearing.getUnitVector();
    const across = (random() * 2 - 1) * MISSION_ARRIVAL_SPREAD;
    const position = new Position(
        out.x * batch.distance - out.y * across,
        out.y * batch.distance + out.x * across);
    const inward = new Vector(-position.x, -position.y).normalize();
    return {
        position,
        rotation: inward.angle,
        velocity: inward.scale(HYPERSPACE_ARRIVAL_SPEED),
    };
}

/**
 * Where a ShipStart 1 ship is on a take-off in a system its batch has
 * already arrived in (#413; ShipObjective.arrived): at rest, at a random
 * bearing MISSION_ALREADY_HERE_DISTANCE from the player's ship.
 */
function alreadyHereState(near: Position, random: () => number) {
    const bearing = new Angle(random() * 2 * Math.PI).getUnitVector();
    const { min, max } = MISSION_ALREADY_HERE_DISTANCE;
    const distance = min + random() * (max - min);
    return {
        position: new Position(near.x + bearing.x * distance,
            near.y + bearing.y * distance),
        rotation: new Angle(random() * 2 * Math.PI),
        velocity: new Vector(0, 0),
    };
}

/** How a ShipStart 1 special ship comes into the system (buildShip). */
type ShipStartOneEntry =
    | { kind: 'jumpIn', batch: JumpInBatch }
    | { kind: 'alreadyHere', near: Position };

/** Builds one mission ship from a dude draw; null if data is missing. */
async function buildShip(ctx: SpawnContext, missionId: string,
    dudeId: string, options: {
        aux: boolean,
        shipStart: number,
        behavior: number,
        goal: number,
        name?: string,
        subtitle?: string,
        replace?: ReplacementPlacement,
        /** The class frozen by mïsn Flags 0x0800 (see freezeShipType). */
        frozenShipId?: string,
        /** The mission is the deferred auto-abort kind (see
         * MissionShipSource.autoAbortOnBoard). */
        autoAbortOnBoard?: boolean,
        /** Its ShipSyst is -6: it follows the player from system to
         * system (see MissionShipArrival). */
        follows?: boolean,
        /** Where its ShipStart -1..-16 nav default stands in the system
         * it spawns in (navDefaultPosition), when it has one. */
        navDefault?: Position,
        /** A ShipStart 1 special ship: its batch's jump-in, or the
         * already-arrived placement (buildShipsForMission). */
        startOne?: ShipStartOneEntry,
    }): Promise<Entity | null> {
    let dude, shipData;
    try {
        dude = await ctx.gameData.data.Dude.get(dudeId);
        // A replacement keeps the përs's own class when the düde can
        // produce it (see ReplacementPlacement.preferShipId); otherwise
        // the class frozen at the mission's first spawn (0x0800); else
        // a fresh draw.
        const producible = dude.ships;
        const prefer = [options.replace?.preferShipId, options.frozenShipId]
            .find(id => id !== undefined
                && producible.some(s => s.id === id));
        const choice = prefer !== undefined
            ? { id: prefer }
            : pickWeighted(await appearingDudeShips(ctx, producible),
                { next: ctx.random });
        if (!choice) {
            return null;
        }
        shipData = await ctx.gameData.data.Ship.get(choice.id);
    } catch (e) {
        console.warn(`Mission ship from düde ${dudeId} failed to load:`, e);
        return null;
    }

    // A following escort jumping in with its owner: its formation station
    // around the owner's arrival (MissionShipArrival). The slot is the one
    // FormationComponent gets below.
    const arrival = ctx.arrival && options.follows && !options.aux
        && !options.replace && formsOnOwner(options)
        && arrivesWithOwner(ctx.arrival, options.shipStart)
        ? ctx.arrival : undefined;
    const state = arrival?.gate
        ? {
            // Out of the gate the owner came through, on its centre, at
            // rest, facing the emergence direction (MissionShipArrival.gate).
            position: new Position(arrival.position.x, arrival.position.y),
            rotation: arrival.rotation,
            velocity: new Vector(0, 0),
        }
        : arrival
        ? {
            position: formationSlotPosition(arrival.position,
                arrival.rotation, ctx.nextSlot, formationSpacing(Math.max(
                    arrival.frameWidth, shipData.spriteFrameWidth ?? 0))),
            rotation: arrival.rotation,
            velocity: arrival.velocity,
        }
        : options.replace
        ? {
            position: options.replace.position,
            rotation: options.replace.rotation,
            velocity: options.replace.velocity,
        }
        : options.shipStart === 1 && options.startOne?.kind === 'jumpIn'
            ? jumpInBatchState(options.startOne.batch, ctx.random)
        : options.shipStart === 1 && options.startOne?.kind === 'alreadyHere'
            ? alreadyHereState(options.startOne.near, ctx.random)
        : options.shipStart === 1
            // An aux ship (AuxShips have no ShipStart): ordinary traffic's
            // jump-in, with its arrival brake (below).
            ? jumpInState({ next: ctx.random })
            : options.shipStart < 0 && options.navDefault
            ? {
                // On top of the nav default, at rest (wave 29's hulks).
                // The heading is still a draw: unmeasured, and a
                // stationary hull's facing is all that is left of it.
                position: options.navDefault,
                rotation: new Angle(ctx.random() * 2 * Math.PI),
                velocity: new Vector(0, 0),
            }
            : {
                position: scatter(ctx.random),
                rotation: new Angle(ctx.random() * 2 * Math.PI),
                velocity: new Vector(0, 0),
            };
    const ship = makeNpcShip(shipData, dude.aiType, dude.govt,
        state.position, state.rotation, state.velocity);
    if (options.shipStart === 1 && !arrival && !options.replace
        && !options.startOne) {
        // It comes in by jumpInState (above): ordinary traffic's arrival,
        // so ordinary traffic's brake (reference wave 55, #412).
        beginArrivalBrake(ship);
    }
    markImmuneToPlayer(ship, dude);
    markDudeBooty(ship, dude);
    if (options.name) {
        // Entity.name is a debugging label; the DISPLAYED name rides the
        // serializer-registered MissionShipComponent below, which is what
        // reaches the target pane and the hail dialog on every client.
        ship.name = options.name;
    }
    ship.components.set(MissionShipComponent, {
        mission: missionId,
        owner: ctx.ownerUuid,
        ...(options.aux ? { aux: true } : {}),
        ...(options.name ? { name: options.name } : {}),
        ...(options.subtitle ? { subtitle: options.subtitle } : {}),
        // ShipBehav 0: the owner is its standing foe (swornFoeOf).
        ...(options.behavior === 0 && !options.aux
            ? { attacksOwner: true } : {}),
    });
    // Derelict-govt (gövt Flags1 0x0800) mission ships spawn disabled
    // like every other spawn path — e.g. the Kontik probe's derelict
    // Aurora Cruiser, which otherwise flies around alive and well. This
    // path builds ships client-side before any provider system runs, so
    // the data-driven variant seeds the stats directly from ShipData.
    let govtData: GovtData | undefined;
    if (dude.govt) {
        try {
            govtData = await ctx.gameData.data.Govt.get(dude.govt);
        } catch {
            // Unknown govt: not a derelict; spawn normally.
        }
    }
    applyStartsDisabledData(ship, govtData, {
        disableArmorFraction: shipData.disableArmorFraction,
        armor: shipData.physics.armor,
        armorRecharge: shipData.physics.armorRecharge,
        shield: shipData.physics.shield,
        shieldRecharge: shipData.physics.shieldRecharge,
    });
    // mïsn ShipGoal 5: "Rescue them (they start out disabled and stay
    // that way until you board them)". Here it is the MISSION rather than
    // the government that makes the ship a hulk, so the same state is
    // applied unconditionally — a rescue target of an ordinary trading
    // govt is still found adrift. Idempotent with the derelict-govt path
    // above, which writes the identical components.
    //
    // EXCEPT A ShipStart 2 ship ("appear randomly, cloaked"), which is
    // LIVE: reference "Contraband / rescue / A14, wave 19", finding 4 —
    // the target panel read "UFS Enterprise, Waiting", the ship sat still
    // about 900 px from the port, undisabled, and after the retrieval
    // showed Shield 100% and flew off; the stock "Rescue Raczak" (nova:394,
    // ShipStart 2) read "Waiting" too (wave 13). So it keeps its full
    // shields and only the hold below, which makes it WAIT (system_hold.ts
    // waitingForRescue: it holds still and decides nothing) until the
    // retrieval releases it (encounters/rescue_board.ts). It spawns
    // scattered like ShipStart 0. Even with a cloaking device the
    // waiting rescue was visible on screen (reference wave 21).
    //
    // AND the deferred auto-abort's ship (a përs replacement: the four
    // stock Refuel Traders), which WAITS too: reference "The deferred
    // (përs) auto-abort (R16), wave 43" — the replacement read "Waiting"
    // the moment the offer was accepted (ShipStart 0, the stock Refuel
    // Traders' value), and "The Refuel Trader rescue" (2026-11-27) on the stock
    // Refuel Trader itself. Keyed on the mission kind as well as on the
    // replacement, so a respawn on re-entering the system waits as well.
    if (options.goal === GOAL_RESCUE) {
        const waits = options.shipStart === SHIP_START_RANDOM_CLOAKED
            || options.replace !== undefined || !!options.autoAbortOnBoard;
        if (!waits) {
            makeHulk(ship, {
                armor: shipData.physics.armor,
                armorRecharge: shipData.physics.armorRecharge,
                shield: shipData.physics.shield,
                shieldRecharge: shipData.physics.shieldRecharge,
            });
        }
        // ...and it STAYS here until it has been rescued (Matthew's
        // ruling: a ship that needs refuelling must not leave before it
        // is refuelled). Belt and braces over the hulk state and the
        // suppressed departure timer below — see system_hold.ts for why
        // the invariant is stated outright rather than inferred from
        // them. Released by MissionShipTrackSystem's rescueBoarded, with
        // the disable it lifts, so the refuelled ship really does fly off.
        ship.components.set(SystemHoldComponent, { reason: 'rescue' });
    }
    if (options.aux) {
        return ship;
    }

    if (options.shipStart === 1 && options.startOne?.kind === 'jumpIn'
        && !arrival && !options.replace) {
        // Bible: "after a short delay": the batch's one random 2.0-4.0 s
        // (MISSION_JUMP_IN_DELAY_MS, wave 54). Then the arrival brake takes
        // it from HYPERSPACE_ARRIVAL_SPEED to its cruise. Aux ships have no
        // ShipStart field.
        ship.components.set(PendingMissionJumpComponent, {
            remainingMs: options.startOne.batch.delayMs,
            movement: ship.components.get(MovementStateComponent)!,
        });
        ship.components.delete(MovementStateComponent);
        beginArrivalBrake(ship);
    }

    const npc = ship.components.get(NpcComponent);
    // GOAL_NONE ships (ambushers, scenery) have no goal to keep them here
    // and nothing that would ever release a hold — they behave like any
    // other ship of their düde (review r14 M2). Chase-off ships must be
    // free to leave: leaving is the goal.
    // Observe targets leave like ordinary traffic (A12 wave 41, above).
    if (options.goal !== GOAL_CHASE_OFF && options.goal !== GOAL_NONE
        && options.goal !== GOAL_OBSERVE) {
        // Goal targets must stick around to be fought/boarded/observed.
        //
        // TWO MECHANISMS, because there are two ways out. Pushing
        // `departAt` past any session stops the TIMER-driven departure
        // ("this ship has been here long enough"), and that is all it
        // stops. The hold stops the ones that are not timer-driven:
        //  - a trader with NOWHERE TO GO. The trader loop's fallback when
        //    it cannot pick a stellar to fly to is to leave the system,
        //    and it takes that branch on its FIRST think. That is the
        //    "Take Hyperioid Sample" bug: More Blasters CHEAT mïsn 1000
        //    puts a brave trader (düde nova:147) in NGC-1317, which has
        //    no stellars at all, so the ship the player has to board
        //    warped out about a sixtieth of a second after it appeared.
        //  - a FLEE that reaches the rim, which jumps out (or, failing
        //    that, despawns) without ever being a departure decision.
        // See system_hold.ts, and mission_ship_hold_integration_test.ts.
        if (npc) {
            npc.departAt = MISSION_SHIP_NO_DEPART_MS;
        }
        // GOAL_RESCUE already carries its own hold (below/above), for its
        // own reason; don't overwrite the more specific one.
        if (options.goal !== GOAL_RESCUE) {
            ship.components.set(SystemHoldComponent,
                { reason: 'missionGoal' });
        }
    }
    // A goal-less special ship with no special behaviour and AI 1 (mïsn
    // ShipGoal -1, ShipBehav -1) has no business in this system: on the
    // original, nine of nine such ships jumped out about 30-40 s after
    // they appeared, never landing (reference A-series wave 4). It rolls
    // that short window instead of the ordinary dwell loop's (see
    // npc_decision.ts PASS_THROUGH_DEPART_*). Aux ships are ordinary
    // traffic and keep the ordinary roll; ordinary sÿst traffic was not
    // measured.
    if (npc && !options.aux && options.goal === GOAL_NONE
        && options.behavior === -1 && npc.aiType === 1) {
        npc.passingThrough = true;
    }
    if (options.behavior === 0 && npc) {
        // Always attack the player: spawn already aggressed. The
        // aggressor is only who hit it LAST, so the standing rule is the
        // component's `attacksOwner` above (NpcDecisionSystem keeps the
        // owner among its targets whoever else it fights meanwhile).
        npc.aggressor = ctx.ownerUuid;
        ship.components.set(TargetComponent, { target: ctx.ownerUuid });
    } else if (formsOnOwner(options)) {
        // Protect the player / escort cargo: formation on the owner,
        // sharing the owner's firing group (like hired escorts).
        ship.components.set(FormationComponent, {
            leader: ctx.ownerUuid,
            slot: ctx.nextSlot++,
        });
        ship.components.set(FiringGroupComponent,
            { group: ctx.ownerUuid });
    }
    return ship;
}

/**
 * The mission ships of `ownerUuid` that are STILL IN THE WORLD the player
 * is (re)entering, counted per mission. Empty for a hyperspace jump or a
 * gate transit, where the destination world is built from scratch; not
 * empty on a lift-off, where the player returns to the very world they
 * landed in and the owner-absence cleanup may not have swept the previous
 * batch out of it yet.
 *
 * THIS IS WHAT MAKES THE RESPAWN IDEMPOTENT, and it is the second half of
 * "one live batch per system" (the first is that mission ships never ride a
 * transition — see sweepableEscorts). Spawning a full ShipCount into a
 * system that already holds the batch is how a mission's escort turns into
 * a fleet: Matthew's "I gain more escorts every time I change systems".
 * Counting what is already there and building only the difference closes
 * that for every route into a system at once, rather than trusting each of
 * them to have emptied the world first.
 */
export interface LiveMissionShips {
    /** Live special (non-aux) ship uuids, per mission id. */
    special: Map<string, Set<string>>;
    /** Live aux ship count, per mission id. */
    aux: Map<string, number>;
}

export function liveMissionShips(entities: Iterable<[string, Entity]>,
    ownerUuid: string): LiveMissionShips {
    const live: LiveMissionShips = { special: new Map(), aux: new Map() };
    for (const [uuid, entity] of entities) {
        const missionShip = entity.components.get(MissionShipComponent);
        // An untethered ship belongs to no live batch: its mission is over
        // (an auto-abort's ambush, or a ship an in-flight abort released,
        // mission_ship_release.ts), so it never stands in for one.
        if (!missionShip || missionShip.owner !== ownerUuid
            || missionShip.untethered) {
            continue;
        }
        if (missionShip.aux) {
            live.aux.set(missionShip.mission,
                (live.aux.get(missionShip.mission) ?? 0) + 1);
        } else {
            const uuids = live.special.get(missionShip.mission)
                ?? new Set<string>();
            uuids.add(uuid);
            live.special.set(missionShip.mission, uuids);
        }
    }
    return live;
}

/**
 * Prepares the mission ships to insert alongside the player entering
 * `systemId`: reconciles the rosters on the player entity's missions
 * (call BEFORE the player entity is encoded into its insertion
 * record) and builds the special/aux ships whose spawn triggers
 * match. `firstSlot` continues the owner's formation slot numbering
 * (after hired escorts).
 *
 * `live` is the batch the world ALREADY holds (see liveMissionShips);
 * omitting it means "a fresh world", which is what a jump or a gate
 * transit hands us.
 *
 * LOST VERSUS DESTROYED (maintainer ruling #148). A special ship that is
 * missing from the world without having died — its insertion never took,
 * a correction or a desync removed it — is simply part of the SHORTFALL
 * this rebuilds: the objective's `live` roster is reconciled against what
 * the world demonstrably holds, and `shipsToSpawn` (total less what the
 * goal has already banked) minus that is built again, at the next
 * lift-off in the same system or the next entry. A ship that was
 * DESTROYED is what the goal's own bookkeeping says it is
 * (mission_ship_state.ts's shipDied): a destroy or chase-off goal banks it
 * as satisfied and never respawns it; a disable-then-board or escort goal
 * fails outright, so nothing respawns; goals that survive the death of an
 * unfinished ship (observe, board, rescue) get the remainder again. That
 * is the "mission says a destroyed ship stays destroyed" the ruling
 * honours — the goal is the mission's say.
 */
export async function buildMissionShipSpawns(playerEntity: Entity,
    ownerUuid: string, systemId: string,
    gameData: SimulationGameDataInterface, universe: MissionShipUniverse,
    firstSlot = 0, random: () => number = Math.random,
    live?: LiveMissionShips,
    /** The owner's arrival by hyperspace, or out of a hypergate or a
     * wormhole (see MissionShipArrival); absent for a lift-off or a
     * session start. */
    arrival?: MissionShipArrival,
    /**
     * This entry starts a NEW VISIT to the system: a jump, a gate, a
     * recovery re-entry. Every ShipStart 1 batch's `arrived` is cleared,
     * so its ships jump in again (wave 54: every jump into the system
     * repeats the jump-in). False for a lift-off (the default when `live`
     * is given) and for the session start (system_entry.ts), which keep
     * it: a take-off finds an arrived batch already there. GUESS for the
     * session start: the original only ever opens a pilot on the port it
     * saved at, so entering the ship is a take-off.
     */
    newVisit: boolean = live === undefined): Promise<Entity[]> {
    const missions = playerEntity.components.get(MissionsComponent)
        ?? new Map();
    // The ships of missions that auto-aborted at accept while docked
    // (PendingAutoAbortShipsComponent): TAKEN off the entity here, before
    // it is encoded into its insertion record, so the batch is spawned
    // once and never reaches a peer.
    const autoAborted =
        playerEntity.components.get(PendingAutoAbortShipsComponent) ?? [];
    playerEntity.components.delete(PendingAutoAbortShipsComponent);
    if (missions.size === 0 && autoAborted.length === 0) {
        return [];
    }
    if (newVisit) {
        for (const active of missions.values()) {
            if (active.shipObjective?.arrived !== undefined) {
                delete active.shipObjective.arrived;
            }
        }
    }
    // A lift-off or a session start: where the owner's ship starts, for a
    // batch that has already arrived here (alreadyHereState).
    const launchFrom = !newVisit
        ? playerEntity.components.get(MovementStateComponent)?.position
            ?? new Position(0, 0)
        : undefined;
    const ctx: SpawnContext = {
        gameData, universe, ownerUuid, random, nextSlot: firstSlot,
        bits: playerEntity.components.get(ControlBitsComponent) ?? new Set(),
        ...(arrival ? { arrival } : {}),
        ...(launchFrom
            ? { launchFrom: Position.fromVectorLike(launchFrom) } : {}),
    };
    const system = universe.getSystemInfo(systemId);
    const ships: Entity[] = [];

    // RULING (the Bible does not say; the simple, bounded reading): an
    // auto-aborted mission's ships are created ONCE, at this system entry,
    // and only if their spawn system is this one (ShipSyst -6, "the
    // system the player is in", always is). A batch bound for a system
    // this is not is dropped rather than carried until the player happens
    // by — the mission that asked for it is already over. They are
    // `untethered` (see MissionShipComponent): tied to the owner's
    // presence, not to a mission the owner will never hold, so the
    // cleanup that deletes a finished mission's ships leaves them be —
    // and so, like every other mission ship, they are swept when the owner
    // leaves the system and do NOT follow across a jump. Stock's
    // enforcement squads (nova:614-629) therefore shadow the player for
    // the rest of this visit, which is what their offer text warns of.
    for (const batch of autoAborted) {
        const spawned = await buildShipsForMission(ctx, batch.missionId,
            batch, systemId, system);
        for (const ship of spawned) {
            const missionShip = ship.components.get(MissionShipComponent);
            if (missionShip) {
                missionShip.untethered = true;
            }
        }
        ships.push(...spawned);
    }

    for (const [missionId, active] of missions) {
        const objective = active.shipObjective;
        const stillHere = live?.special.get(missionId) ?? new Set<string>();
        if (objective) {
            // The previous system's ships are gone (the owner-absence
            // cleanup deleted them); forget their uuids so they are
            // not misread as departures. Ships that are demonstrably
            // still in this world KEEP their entries — with them the
            // per-ship progress flags (observed / disabled / boarded)
            // the goal has already banked against those very hulls.
            objective.live = new Map([...objective.live]
                .filter(([uuid]) => stillHere.has(uuid)));
        }
        ships.push(...await buildShipsForMission(ctx, missionId, active,
            systemId, system, undefined, {
            special: stillHere.size,
            aux: live?.aux.get(missionId) ?? 0,
        }));
    }
    return ships;
}

/**
 * One mission's ships for `systemId`: its special ships (when their
 * resolved spawn system matches) and its aux ships (when their
 * membership rule matches). Shared by the per-system-entry sweep above
 * and the IN-FLIGHT accept path (a mission taken from a ship spawns its
 * ships immediately, into the system the player is already flying in),
 * so both produce identical ships from identical state.
 *
 * Does NOT clear the objective's `live` roster — the sweep above owns
 * that, because it also has to clear rosters for missions whose ships
 * do not spawn here.
 */
async function buildShipsForMission(ctx: SpawnContext, missionId: string,
    active: MissionShipSource,
    systemId: string, system: SystemInfo | undefined,
    replace?: ReplacementPlacement,
    /** What this system already holds of this mission's batch. */
    alreadyHere: { special: number, aux: number }
        = { special: 0, aux: 0 }): Promise<Entity[]> {
    const { universe, random } = ctx;
    const mission = universe.getMission(missionId);
    const objective = active.shipObjective;
    const ships: Entity[] = [];
    if (objective
        && (objective.systemId === null || objective.systemId === systemId
            || (universe.sameSystem?.(objective.systemId, systemId)
                ?? false))) {
        // The mission's special ships all wear the name picked
        // from its ShipNameID STR# list when the mission was
        // accepted (mission_logic.ts), which is also what <SN>
        // expands to — so the target pane and the briefing
        // agree, and re-entering the system respawns the same
        // name. Missions accepted before <SN> existed carry no
        // shipName; they keep the old per-spawn random pick.
        const names = mission?.shipNames ?? [];
        const name = active.shipName
            ?? (names.length > 0
                ? names[Math.floor(random() * names.length)]
                : undefined);
        // The ShipSubtitle sibling, frozen at accept the same way.
        const subtitle = active.shipSubtitle;
        // Only the SHORTFALL: whatever of this batch is already flying
        // here counts towards ShipCount (see LiveMissionShips).
        const count = Math.max(0,
            shipsToSpawn(objective) - alreadyHere.special);
        if (count > 0 && mission?.flags.freezeShipTypesAtStart
            && objective.shipId === undefined) {
            objective.shipId = await freezeShipType(ctx, objective.dudeId);
        }
        // ShipStart -1..-16: the nav default of the system they spawn in.
        const navDefault = count > 0 && objective.shipStart < 0
            ? await navDefaultPosition(ctx.gameData, systemId,
                -objective.shipStart)
            : undefined;
        // ShipStart 1: the batch already here on a take-off (#413), or
        // ONE jump-in draw for all of it (wave 54).
        const startOne: ShipStartOneEntry | undefined =
            count === 0 || objective.shipStart !== 1 ? undefined
            : ctx.launchFrom && objective.arrived
                ? { kind: 'alreadyHere', near: ctx.launchFrom }
                : { kind: 'jumpIn', batch: drawJumpInBatch(ctx) };
        for (let i = count; i > 0; i--) {
            const ship = await buildShip(ctx, missionId, objective.dudeId, {
                aux: false,
                shipStart: objective.shipStart,
                behavior: objective.behavior,
                goal: objective.goal,
                name,
                subtitle,
                frozenShipId: objective.shipId,
                // ShipSyst -6: it follows the player, so on a jump it
                // comes in with them (MissionShipArrival).
                follows: objective.systemId === null,
                ...(navDefault ? { navDefault } : {}),
                ...(startOne ? { startOne } : {}),
                ...(active.autoAbortOnBoard
                    ? { autoAbortOnBoard: true } : {}),
                // A përs replacement is by the Bible's own wording a
                // SINGLE special ship ("with a single special ship");
                // only the first gets the përs's berth, and a
                // (non-stock) multi-ship mission scatters the rest.
                ...(replace && i === count ? { replace } : {}),
            });
            if (ship) {
                ships.push(ship);
            }
        }
    }
    // Aux ships: pure atmosphere, membership-matched per system.
    // Flag 0x0010 (infinite aux ships) is not modeled beyond the
    // once-per-system-entry respawn that naturally happens here.
    if (mission && system && auxShipsMatchSystem(mission, active,
        system, id => universe.systemIdOfPlanet(id, ctx.bits),
        id => universe.getGovt(id))) {
        const auxWanted =
            Math.max(0, mission.auxShipCount - alreadyHere.aux);
        for (let i = 0; i < auxWanted; i++) {
            const ship = await buildShip(ctx, missionId,
                mission.auxShipDudeId!, {
                aux: true, shipStart: 1, behavior: -1, goal: -1,
            });
            if (ship) {
                ships.push(ship);
            }
        }
    }
    return ships;
}

/**
 * The ships a mission accepted IN FLIGHT (from a përs ship — see
 * mission_accept.ts) must spawn right now, in the system the player is
 * already in. The sibling of buildMissionShipSpawns, which handles the
 * ships a mission spawns when its owner ENTERS a system; this is the
 * case where the mission arrives instead of the player.
 *
 * `replace` (përs Flags 0x0040) puts the mission's single special ship
 * at the offering hull's own position; the sim then deletes that hull in
 * the same apply, so it "becomes" the special ship in place.
 *
 * `active` is the ActiveMission the accept resolved, NOT yet on the
 * player entity — the whole batch rides the acceptMission input record
 * with it, so the mission and its ships land on the same tick.
 */
export async function buildAcceptedMissionShips(missionId: string,
    active: MissionShipSource,
    ownerUuid: string, systemId: string,
    gameData: SimulationGameDataInterface, universe: MissionShipUniverse,
    options: {
        replace?: ReplacementPlacement,
        firstSlot?: number,
        random?: () => number,
        /** The player's control bits (visible-copy stellar resolution);
         * absent, the player holds none. */
        bits?: ReadonlySet<number>,
    } = {}): Promise<Entity[]> {
    const ctx: SpawnContext = {
        gameData, universe, ownerUuid,
        random: options.random ?? Math.random,
        nextSlot: options.firstSlot ?? 0,
        bits: options.bits ?? new Set(),
    };
    return buildShipsForMission(ctx, missionId, active, systemId,
        universe.getSystemInfo(systemId), options.replace);
}

/**
 * The ships that come AT ONCE for the missions an in-flight set string
 * started (`missionsStarted` on its record: an OnShipDone's or an in-flight
 * OnAccept's `Sxxx`): those of each started mission whose special ships
 * jump in (ShipStart 1) and whose spawn system is the one the player is
 * flying in. MEASURED (reference "`Sxxx` on a mission that is already
 * active, and when its ships come", Forgejo #303, wave 56): such a fleet
 * came in the same visit, 6-10 s after the kill that started it, and 11 s
 * after an in-flight accept's Yes; a stellar-start (ShipStart -1) fleet
 * only at the next system entry, which the per-entry sweep
 * (buildMissionShipSpawns) already gives it, so it is left out here, as
 * are the other ShipStart values (not measured).
 *
 * `started` holds the record's `[slot key, ActiveMission]` pairs, decoded;
 * `bits` the player's control bits after the string. The ships take one
 * jump-in draw per mission, exactly as at a system entry.
 */
export async function buildStartedMissionShips(
    started: ReadonlyArray<readonly [string, MissionShipSource]>,
    ownerUuid: string, systemId: string,
    gameData: SimulationGameDataInterface, universe: MissionShipUniverse,
    options: {
        random?: () => number,
        bits?: ReadonlySet<number>,
        firstSlot?: number,
    } = {}): Promise<Entity[]> {
    const ships: Entity[] = [];
    const ctx: SpawnContext = {
        gameData, universe, ownerUuid,
        random: options.random ?? Math.random,
        nextSlot: options.firstSlot ?? 0,
        bits: options.bits ?? new Set(),
    };
    const system = universe.getSystemInfo(systemId);
    for (const [key, active] of started) {
        if (active.shipObjective?.shipStart !== 1) {
            continue;
        }
        // Special ships only: aux ships are atmosphere the next entry
        // brings (not measured for an in-flight start).
        ships.push(...await buildShipsForMission(ctx, key,
            { ...active, shipObjective: active.shipObjective },
            systemId, system, undefined, { special: 0, aux: Infinity }));
    }
    return ships;
}
