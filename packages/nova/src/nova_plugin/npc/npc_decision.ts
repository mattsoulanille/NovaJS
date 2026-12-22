import { Entity } from 'nova_ecs/entity';
import { Emit, EmitFunction, Entities, GetEntity, UUID } from 'nova_ecs/arg_types';
import { Position, wrapNearestDelta } from 'nova_ecs/datatypes/position';
import { Vector } from 'nova_ecs/datatypes/vector';
import { EcsEvent } from 'nova_ecs/events';
import { Optional } from 'nova_ecs/optional';
import { MovementState, MovementStateComponent, MovementSystem } from 'nova_ecs/plugins/movement_plugin';
import { Random, RandomResource } from 'nova_ecs/plugins/random_plugin';
import { TimeResource, TimeSystem } from 'nova_ecs/plugins/time_plugin';
import { Query } from 'nova_ecs/query';
import { System } from 'nova_ecs/system';
import { GovtData } from 'novadatainterface/govt_data';
import { PlanetData } from 'novadatainterface/planet_data';
import { SimulationGameDataInterface } from '../../client/gamedata/simulation_game_data.js';
import {
    BoardedComponent, clearPlunderRecord, plunderSpent,
} from '../ship/index.js';
import { CloakActiveComponent, isTargetable } from '../ship/index.js';
import { ExplodingComponent } from '../ship/index.js';
import { DisabledComponent } from '../ship/index.js';
import { EscortCommandComponent } from '../player/index.js';
import {
    AsteroidComponent, DebrisComponent, SimulationGameDataResource,
    SystemIdResource,
} from '../core/index.js';
import { GovtComponent } from '../core/index.js';
import { AssistingComponent } from './hail_component.js';
import { flockPlayer, isAttackingPlayer, isInFlock } from './allegiance.js';
import {
    govtDisposition, govtDispositionTo, effectiveStrength, LegalRecords,
    localLawIn, oddsFavorable, recordsSeenBy,
} from '../reputation/index.js';
import { ShieldComponent } from '../ship/index.js';
import { JumpComponent } from '../travel/index.js';
import { landable } from '../core/index.js';
import { gateUse, isWorkingHypergate } from './npc_hypergate.js';
import { MissionShipComponent, swornFoeOf } from '../player/index.js';
import { AggressionSuppressGovtsComponent } from '../ncb/index.js';
import { NpcComponent, NpcState } from './npc_component.js';
import { FormationComponent } from './npc_formation.js';
import {
    NPC_PLUNDER_SEEK_RANGE, npcPlunderEligible, npcPlunderFinishesHulk,
    npcPlundersHulks,
} from './npc_plunder.js';
import { chooseNearest, playerFirst } from './npc_targeting.js';
import { attacksOnSight, huntsOnSight, isArmed } from './on_sight.js';
import { warshipRetreat } from './npc_retreat.js';
import { ShootAllWeaponsAI } from './npc_plugin.js';
import {
    chooseScanTarget, ContrabandScannedComponent,
} from './contraband_target.js';
import { scansHere } from './contraband.js';
import { PlanetComponent, PlanetDataComponent } from '../travel/index.js';
import { ranksSuppressAggression } from '../ncb/index.js';
import { LegalRecordsComponent } from '../reputation/index.js';
import { ControlledByComponent, PlayerEscortComponent } from '../player/index.js';
import {
    CargoComponent, cargoUsed, OutfitsStateComponent, ShipComponent,
    ShipDataComponent, ShipPhysicsComponent,
} from '../ship/index.js';
import { SystemHoldComponent, waitingForRescue } from './system_hold.js';
import {
    chooseMiningJob, isMinerHull, miningReach, scoopsDebris,
} from './npc_mining.js';
import {
    friendlyStellar, isShuttle, shuttleLaneEnd, shuttleStops,
} from './npc_shuttle.js';
import { outOfAmmo } from './npc_out_of_ammo.js';
import { Target, TargetComponent } from '../ship/index.js';
import { StellarDefender, StellarDefenderComponent } from '../ship/index.js';
import { DefenseFleetComponent } from '../travel/index.js';
import { longestReachOfStates, WeaponsStateComponent } from '../ship/index.js';

/**
 * The NPC think step: owns every mode transition (see the AI overview in
 * npc_ai_plugin.ts). The steering, fire-control and formation systems
 * only execute the mode this system chose, and order themselves after
 * it.
 */

// --- Tuning constants ---

/** Base think interval; divided by the govt's SkillMult/100, so more
 * skilled governments react faster (the natural home for SkillMult
 * until per-ship stat scaling exists). */
export const NPC_DECISION_INTERVAL_MS = 1000;
/** Warship patrol waypoints are drawn within this box half-size —
 * matching the asteroid field, where gameplay happens. */
const PATROL_HALF_SIZE = 2000;
/** A patrol waypoint counts as reached within this distance. */
export const WAYPOINT_RADIUS = 200;
/** Interceptors orbit their home planet at this radius (steered smoothly
 * by npc_steering.ts's steerOrbit). */
export const INTERCEPTOR_ORBIT_RADIUS = 400;
/** Interceptors engage enemies within this range of themselves or
 * their home planet. */
export const INTERCEPTOR_ENGAGE_RANGE = 1800;
/** Warships hunt enemies anywhere in the inhabited field; beyond this
 * they don't see them (keeps fights near the action). */
export const WARSHIP_ENGAGE_RANGE = 6000;
/** NPCs stay in the system between these bounds before jumping out.
 * Unmeasured for ordinary sÿst traffic (reference A-series wave 4 left
 * it open), so kept as it was. Rolled for every NPC, but an AI 1/2
 * TRADER leaves after its one stop instead (reference "Shuttles and T1
 * traders, wave 15"), a SHUTTLE with a two-stop lane never leaves and one
 * with a single stop leaves after it (npc_shuttle.ts), and an AI 4
 * INTERCEPTOR of ordinary traffic never leaves on it (reference "Stock
 * Sol, wave 16": three stayed 21+ minutes while an AI 3 destroyer left
 * within 5; "Stock traffic, wave 17": five more in Arcturus and Tau
 * Ceti), and a MINER with rocks to work never leaves on it (the stock
 * Asteroid Miner stayed 20+ minutes in Sol and Tau Ceti, waves 16-17; it
 * leaves once its hold is full, npc_mining.ts). AI 3 warships go by it. */
export const NPC_DEPART_MIN_MS = 120_000;
export const NPC_DEPART_MAX_MS = 300_000;
/**
 * The departure window of a PASSING-THROUGH ship (NpcState
 * `passingThrough`: a mïsn special ship with ShipGoal -1, ShipBehav -1
 * and AI 1). Reference A-series wave 4: nine of nine such ships left by
 * jumping out about 30-40 s after they appeared, never landing; the
 * window is that measurement. (The original's ships were GONE by then;
 * here the departure decision falls in the window and the outbound
 * flight and jump sequence follow it.)
 */
export const PASS_THROUGH_DEPART_MIN_MS = 30_000;
export const PASS_THROUGH_DEPART_MAX_MS = 40_000;

function randomBetween(random: Random, min: number, max: number): number {
    return min + random.next() * (max - min);
}

/**
 * Draws the sim time at which a freshly spawned NPC will depart: one PRNG
 * draw either way, so a passing-through ship shifts no other NPC's rolls.
 */
export function rollDepartureTime(now: number, random: Random,
    passingThrough = false): number {
    return passingThrough
        ? now + randomBetween(random,
            PASS_THROUGH_DEPART_MIN_MS, PASS_THROUGH_DEPART_MAX_MS)
        : now + randomBetween(random, NPC_DEPART_MIN_MS, NPC_DEPART_MAX_MS);
}

// --- Decision making ---

const PlanetsQuery = new Query(
    [UUID, MovementStateComponent, PlanetComponent,
        PlanetDataComponent] as const);
/** Asteroids and debris boxes, for miners (npc_mining.ts). */
const AsteroidsQuery = new Query(
    [UUID, MovementStateComponent, AsteroidComponent] as const);
const DebrisQuery = new Query(
    [UUID, MovementStateComponent, DebrisComponent] as const);
const NpcTargetsQuery = new Query([UUID, MovementStateComponent, ShipComponent,
    ShipDataComponent, Optional(GovtComponent), Optional(ShieldComponent),
    Optional(CloakActiveComponent), Optional(DisabledComponent),
    Optional(LegalRecordsComponent),
    // The ränk 0x0100 suppression set, baked at grant time: the sim
    // worker never loads Rank data, so the flag cannot be read here.
    Optional(AggressionSuppressGovtsComponent),
    // A contraband detection on this stay in space (contraband_target.ts):
    // the scanning govt's hunters attack the pilot whatever its CrimeTol.
    Optional(ContrabandScannedComponent),
    Optional(ExplodingComponent)] as const);

function lookupGovt(gameData: SimulationGameDataInterface,
    govt: { id: string } | undefined) {
    // getCached is deterministic here because NPC spawning stages every
    // govt it assigns, and player ships have no govt. A ship arriving
    // via wire snapshot goes through loadWireSnapshotGameData, which
    // stages its govt too.
    return govt ? gameData.data.Govt.getCached(govt.id) : undefined;
}

function shieldFraction(shield: { current: number, max: number } | undefined) {
    if (!shield || shield.max <= 0) {
        return 1;
    }
    return Math.max(0, shield.current / shield.max);
}

/** A PlanetsQuery row: [uuid, movement, planet, planetData]. */
export type PlanetEntry = readonly [string, MovementState, unknown, PlanetData];

/**
 * The stellars NPCs treat as landing destinations / patrol homes.
 *
 *  - Wormholes are excluded: they are transit portals, not places a ship
 *    parks (the player can still deliberately fly into one to transit —
 *    that path is AttemptLandingSystem, not the AI).
 *  - Stellars that are not ports are excluded through the SAME predicate
 *    the player's land gate uses (landable.ts). That is what stops traders
 *    from cheerfully hauling cargo to Jupiter and to the destroyed
 *    hypergates of the collapsed network, which they did because nothing
 *    in the AI ever looked at the spöb can-land bit.
 *
 * Filtered the same way on every peer because PlanetDataComponent is
 * genesis state, so the AI stays deterministic; and the filter costs no
 * PRNG draws (pickPlanet always draws exactly once).
 */
export function landingDestinations(planets: PlanetEntry[]): PlanetEntry[] {
    return planets.filter(([, , , data]) =>
        data.gate?.kind !== 'wormhole' && landable(data));
}

/**
 * Where an ordinary AI 1/2 trader may stop: the landing destinations that
 * are not an ENEMY govt's (npc_shuttle.ts's `friendlyStellar`, the rule
 * the shuttles use). Reference "Shuttles and T1 traders, wave 15": 70
 * trader visits fell about evenly on the own govt's two ports and the
 * NEUTRAL govt's port (21 / 25 / 24), none on the enemy's port (listed
 * first) and none on the uninhabited marker (not landable, so already out).
 * Pure over genesis state and the staged govt cache; no PRNG.
 */
export function traderDestinations(planets: PlanetEntry[],
    shipGovt: GovtData | undefined,
    govtOf: (id: string) => GovtData | undefined,
    held = false): PlanetEntry[] {
    const stops = landingDestinations(planets).filter(([, , , data]) =>
        friendlyStellar(shipGovt, data.govt, govtOf));
    // HYPERGATES (npc_hypergate.ts, reference "NPC hypergate traffic, wave
    // 60"): a stop at a working gate is a way OUT (mode 'gate'), so a
    // govt with gövt Flags2 0x0020 never picks one, nor does a ship held
    // in the system; a 0x0040 govt picks nothing else while there is one;
    // a govt with neither flag picks it like any other stop. A gate that
    // is landable but linked nowhere stays an ordinary (parking) stop.
    const use = held ? 'never' : gateUse(shipGovt);
    const gates = stops.filter(([, , , data]) => isWorkingHypergate(data));
    if (use === 'prefer' && gates.length > 0) {
        return gates;
    }
    if (use === 'never') {
        return stops.filter(([, , , data]) => !isWorkingHypergate(data));
    }
    return stops;
}

/** Whether the stop `uuid` among `planets` is a working hypergate, so
 * flying to it is leaving by it (mode 'gate', npc_hypergate.ts). */
function isGateStop(planets: readonly PlanetEntry[],
    uuid: string | undefined): boolean {
    return uuid !== undefined && planets.some(([other, , , data]) =>
        other === uuid && isWorkingHypergate(data));
}

/** Picks the next planet a trader heads for (uuid order for
 * determinism; Random for variety, evenly over the candidates; excludes
 * the one it's at). No draw when there is no choice. */
function pickPlanet(planets: PlanetEntry[],
    random: Random, exclude?: string): string | undefined {
    const ids = planets.map(([uuid]) => uuid).sort()
        .filter(uuid => uuid !== exclude);
    if (ids.length === 0) {
        return undefined;
    }
    return ids[random.below(ids.length)];
}

function nearestPlanet(planets: PlanetEntry[],
    position: Position): string | undefined {
    return chooseNearest(planets.map(([uuid, movement]) => [uuid,
        movement.position.subtract(position).lengthSquared] as const));
}

/**
 * What a trader that has just picked (or failed to pick) a destination
 * does next: fly there, or — with nowhere to go — leave the system.
 *
 * A HELD ship (system_hold.ts) never takes the second branch. With no
 * landable stellar to head for it is left with NO mode at all, so it
 * simply drifts where it is and re-plans on each think until a
 * destination appears or the hold is released. That is the honest
 * outcome: every other trader mode is "go somewhere", and there is
 * nowhere to go. It costs no extra PRNG draw, because pickPlanet only
 * draws when it has candidates — and if it had candidates the ship would
 * be travelling.
 */
function travelOrDepart(destination: string | undefined,
    held: boolean, planets: readonly PlanetEntry[] = []):
    'travel' | 'gate' | 'depart' | undefined {
    if (destination) {
        // A stop at a working hypergate is the way out by it.
        return isGateStop(planets, destination) ? 'gate' : 'travel';
    }
    return held ? undefined : 'depart';
}

/**
 * Whether the LEADER of an NPC fleet (a sÿst / flët spawn's lead, which its
 * escorts hold formation on) is leaving the system: an NPC of ordinary
 * traffic (not a player's escort under command) in 'depart' or already in
 * its jump. Its escorts then leave too, at their next think, instead of
 * staying on their own departure rolls; and while it is NOT leaving, an
 * AI 3 escort does not leave on its own roll either.
 *
 * Reference "Traffic wave 19" (docs/reference_experiments.md): fleets
 * left whole — several whole fleets went inside one 17 s census burst, the
 * system stood empty three times — and an escort outlived its lead by a
 * few seconds (Orange alone at 4.1 min, Red at 6.1 and 8.2, Yellow at
 * 18.2), as escorts that follow their leader out a think later do. With
 * independent 2-5 minute rolls a fleet scattered over minutes. GUESS: an
 * escort may also leave a few seconds BEFORE its lead (6.1: Yellow and
 * Green went first) only through the jump's own timing, not by a roll.
 * A player's ships (the leader of a mission's ShipBehav 1 ship, a carrier
 * of bay fighters) never count: they are not NPC traffic.
 *
 * Nor does a DISABLED leader: it may still be in 'depart' (its brain keeps
 * its mode), but it cannot jump (departByJump), so it is not leaving and
 * its escorts have nothing to follow out. GUESS (unmeasured): what the
 * original's escorts do around a disabled leader; see the reference queue.
 */
export function fleetLeaderLeaving(leader: Entity | undefined): boolean {
    if (!leader || leader.components.has(EscortCommandComponent)
        || leader.components.has(DisabledComponent)) {
        return false;
    }
    const leaderNpc = leader.components.get(NpcComponent);
    return leaderNpc !== undefined && (leaderNpc.mode === 'depart'
        || leaderNpc.mode === 'gate'
        || leader.components.has(JumpComponent));
}

/**
 * Emitted, on the attacker's entity, when NpcDecisionSystem STARTS an
 * attack: it puts an NPC into mode 'attack' on a target it was not
 * already attacking (from any other mode, or 'attack' on another ship).
 * Re-deciding to keep fighting the same ship emits nothing. Read by the
 * reinforcement call (spawn/reinforcements.ts's
 * ReinforcementAttackCallSystem: a ship of the fleet's side that starts
 * attacking a player may call the fleet, reference "R19 arrival centre,
 * wave 26", finding 2). Sim-internal: not bridged, not serialized.
 */
export interface NpcAttackStartEventData {
    attacker: string;
    target: string;
}
export const NpcAttackStartEvent =
    new EcsEvent<NpcAttackStartEventData>('NpcAttackStartEvent');

/**
 * Puts the NPC `uuid` into mode 'attack' on `chosen`, emitting
 * NpcAttackStartEvent when that is a new attack (see the event). Every
 * place NpcDecisionSystem engages goes through here. No PRNG draw.
 */
function engage(uuid: string, npc: NpcState, target: Target,
    chosen: string | undefined, emit: EmitFunction) {
    const starts = chosen !== undefined
        && (npc.mode !== 'attack' || target.target !== chosen);
    npc.mode = 'attack';
    target.target = chosen;
    if (starts) {
        emit(NpcAttackStartEvent, { attacker: uuid, target: chosen },
            [uuid]);
    }
}

/**
 * Whether a ship still hunts its DISABLED enemies, shooting a hulk like any
 * other enemy until it dies, nearest first among them all (MEASURED:
 * reference "Disabled targets: jammers, finishing, boarding (distarget)").
 * On the original an armed AI 3 of the stock Pirate govt (xenophobic,
 * 0x1000), one of the Federation, and AI 4 interceptors of both went on
 * strafing an unarmed, immobile AI 1 trader at the same rate for 11-18 s
 * after it read "Disabled" and destroyed it (five runs) while a live enemy
 * sat 450-600 px away, and only then turned to the live one; a trader that
 * started out DISABLED, nearer than the live enemy, was flown to and
 * destroyed first by both a Federation and a Pirate warship (two runs). No
 * plunder stop for those NPC traders (0x1000 boards a disabled PLAYER
 * instead: NpcDecisionSystem's exception). Not for an unarmed ship (it hunts
 * nobody), nor traders (AI 1 / 2: their aggressor rule is unmeasured
 * here). GUESS: a live enemy NEARER than a hulk is taken first (the
 * nearest-first rule; only hulks nearer than the live enemy were run).
 * Pure.
 */
export function huntsDisabledShips(aiType: number, armed: boolean): boolean {
    return armed && (aiType === 3 || aiType === 4);
}

/** The NpcTargetsQuery row fields the defender brain reads. */
type DefenderTargetRow = readonly [string, MovementState, unknown,
    { readonly untargetable: boolean },
    unknown, unknown, Parameters<typeof isTargetable>[0], unknown, unknown,
    unknown, unknown, unknown];

/**
 * THE BRAIN OF A STELLAR'S DEFENCE SHIP (ship/stellar_defender.ts;
 * encounters/tribute.ts). Matthew's ruling on #353: "Ships should only
 * attack the dominating player and their escorts unless otherwise
 * provoked, even if their govt would make them attack another player",
 * and "an equal (if possible) number of ships should prioritize attacking
 * each player that is dominating the planet".
 *
 *  - Assigned to a demander (`player`): it attacks whoever PROVOKED it
 *    (its recorded aggressor, npc_targeting.ts's provoke: a hit aimed at
 *    it, any hit from a player's side) while that one is a live, visible
 *    target; otherwise the nearest of its own demander and his flock; and
 *    failing those, the nearest of any demander of its stellar and their
 *    flocks. Its government's politics play no part. With nothing to
 *    fight it holds by its stellar.
 *  - Not assigned (the fleet has stood down): it flies home, where the
 *    fleet system lands it.
 *
 * It never departs, flees, patrols, plunders or scans. Synced state only,
 * nearest-first with uuid tie-breaks (chooseNearest); no PRNG draw.
 */
export function defenderDecision(uuid: string, npc: NpcState, target: Target,
    defender: StellarDefender, position: Position,
    ships: readonly DefenderTargetRow[],
    getEntity: (uuid: string) => Entity | undefined, emit: EmitFunction) {
    const holdAtHome = () => {
        target.target = undefined;
        npc.destination = defender.planet;
        if (npc.mode !== 'dwell' && npc.mode !== 'travel') {
            npc.mode = 'travel';
        }
    };
    const player = defender.player;
    if (player === undefined) {
        holdAtHome();
        return;
    }
    const live = new Map<string, number>();
    for (const [other, otherMovement, , otherData, , , cloak, otherDisabled,
        , , , otherExploding] of ships) {
        if (other === uuid || !isTargetable(cloak) || otherData.untargetable
            || otherDisabled !== undefined || otherExploding !== undefined) {
            continue;
        }
        live.set(other, otherMovement.position.subtract(position)
            .lengthSquared);
    }
    const nearest = (side: (other: string) => boolean) => chooseNearest(
        [...live].filter(([other]) => side(other)));
    const sideOf = (root: string) => (other: string) => other === root
        || isInFlock(other, root, getEntity);
    if (npc.aggressor !== undefined && !getEntity(npc.aggressor)) {
        npc.aggressor = undefined;
    }
    let chosen = npc.aggressor !== undefined && live.has(npc.aggressor)
        ? npc.aggressor : nearest(sideOf(player));
    if (chosen === undefined) {
        const demanders = getEntity(defender.planet)
            ?.components.get(DefenseFleetComponent)?.demanders ?? [];
        chosen = nearest(other => demanders.some(demander =>
            sideOf(demander)(other)));
    }
    if (chosen === undefined) {
        holdAtHome();
        return;
    }
    engage(uuid, npc, target, chosen, emit);
}

/**
 * The per-NPC think step. Runs at NPC_DECISION_INTERVAL_MS (scaled by
 * the govt's SkillMult) and owns all mode transitions; the steering
 * system (npc_steering.ts) only executes the current mode.
 */
export const NpcDecisionSystem = new System({
    name: 'NpcDecisionSystem',
    args: [NpcComponent, MovementStateComponent, TargetComponent,
        Optional(GovtComponent), Optional(ShieldComponent),
        ShipDataComponent, Optional(FormationComponent),
        Optional(EscortCommandComponent), Optional(AssistingComponent),
        Optional(JumpComponent), Optional(SystemHoldComponent),
        Optional(WeaponsStateComponent),
        NpcTargetsQuery,
        PlanetsQuery, TimeResource, RandomResource, Entities, UUID,
        SimulationGameDataResource, GetEntity,
        // Miners' rocks and boxes (npc_mining.ts).
        AsteroidsQuery, DebrisQuery,
        // The world's own system: whose law a criminal record is judged
        // by (reference A14, local_law.ts). Optional only so a bare test
        // world still thinks; every makeSystem world sets it.
        Optional(SystemIdResource),
        // NpcAttackStartEvent (engage).
        Emit] as const,
    step(npc, movement, target, govt, shield, shipData, formation,
        escortCommand, assisting, jump, hold, weapons, ships, planets, time,
        random, entities, uuid, gameData, entity, asteroids, debrisBoxes,
        systemId, emit) {
        // Unfinished business here (a refuel offer on the table, a rescue
        // target waiting to be boarded): this ship never DECIDES to leave.
        // See system_hold.ts; the jump exits themselves are gated in
        // NpcSteeringSystem, so a hold added mid-departure still stops it.
        const held = hold !== undefined;
        if (escortCommand) {
            // A player-commanded escort: its brain is the escort
            // command framework (escort_command_plugin), not NPC AI.
            return;
        }
        if (assisting) {
            // A ship coming to the player's aid (hail request-assistance):
            // AssistBehaviorSystem owns its steering until it has helped.
            return;
        }
        if (npc.mode === 'depart') {
            return;
        }
        if (jump) {
            // Already warping out: the decision is made and the ship is
            // committed, so it must not talk itself back into a fight
            // (a warship in 'flee' would otherwise re-target and start
            // shooting from inside its own departure burn).
            //
            // SEQUENCE-NEUTRAL: this bails alongside the 'depart' bail,
            // above every draw site, and costs no draws that would
            // otherwise happen. The only unconditional draw is
            // rollDepartureTime below, and it has provably already
            // happened for any ship that is jumping: 'flee' and 'depart'
            // are only ever set further down this same step, past that
            // line. So no other NPC's roll shifts.
            return;
        }
        if (waitingForRescue(entity)) {
            // A ShipStart-2 rescue ship WAITING for the player (reference
            // "Contraband / rescue / A14, wave 19": "Waiting", sitting
            // still with full shields until boarded). It decides nothing
            // until the retrieval releases it (rescue_board.ts), and holds
            // still (NpcSteeringSystem). GUESS: it does not fight back
            // either (unmeasured). Ahead of every PRNG draw, the same way
            // on every peer.
            npc.mode = undefined;
            return;
        }
        const govtData = lookupGovt(gameData, govt);
        if ((npc.nextDecision ?? 0) > time.time) {
            return;
        }
        const skillMult = Math.max(1, govtData?.skillMult ?? 100);
        npc.nextDecision = time.time
            + NPC_DECISION_INTERVAL_MS * 100 / skillMult;
        // A STELLAR'S DEFENCE SHIP has a brain of its own (defenderDecision):
        // ahead of the departure roll, so it never draws one (it never
        // leaves) and no other NPC's draws shift.
        const defender = entity.components.get(StellarDefenderComponent);
        if (defender) {
            defenderDecision(uuid, npc, target, defender,
                Position.fromVectorLike(movement.position), ships,
                id => entities.get(id), emit);
            return;
        }
        if (npc.departAt === undefined) {
            npc.departAt = rollDepartureTime(time.time, random,
                npc.passingThrough);
        }

        // A FLEET ESCORT LEAVES WITH ITS LEADER (fleetLeaderLeaving). After
        // the roll above, so every NPC's draws stay where they were.
        if (formation && !held
            && fleetLeaderLeaving(entities.get(formation.leader))) {
            // Out the way the leader goes: by its hypergate when it flies
            // into one (npc_hypergate.ts), else by jump.
            const leaderNpc = entities.get(formation.leader)
                ?.components.get(NpcComponent);
            if (leaderNpc?.mode === 'gate' && leaderNpc.destination) {
                npc.mode = 'gate';
                npc.destination = leaderNpc.destination;
            } else {
                npc.mode = 'depart';
            }
            target.target = undefined;
            return;
        }

        // Forget aggressors that no longer exist.
        if (npc.aggressor && !entities.has(npc.aggressor)) {
            npc.aggressor = undefined;
        }

        // THE PLAYER THIS SHIP PROTECTS, if it flies in a player's flock
        // (allegiance.ts's flockPlayer): a mïsn ShipBehav 1 / escort-goal
        // special ship, or a captured leader's fleet escort. The target
        // brackets paint such a ship FRIENDLY ahead of every political tier
        // (hostility.ts's styleForTarget, tier 2), so its own brain must
        // agree, by the same flock walk:
        //  - its OWN SIDE — the player and everything in their flock — is
        //    never a hostile, whatever its government thinks of them. The
        //    "Escort Moash Dignitary" report: the player's legal record with
        //    the Moash was criminal, so the dignitary's warship counted the
        //    player as an enemy and, flying in formation beside them, as
        //    the NEAREST one — and attacked the ship it was escorting.
        //  - nor is it ever an AGGRESSOR to retaliate against. Friendly
        //    fire only connects with a flock member that is disabled
        //    (firing_group.ts's carve-out), and a guided lock on one
        //    provokes nothing (flock.ts), but however the record got there
        //    a protector does not turn on its player.
        //  - and whoever is ATTACKING the player (tier 3 of the same rule,
        //    isAttackingPlayer) is a hostile, so "protect the player" means
        //    defending them, not just holding formation — UNLESS the
        //    attacker flies for the protector's OWN government or one it
        //    counts as an ALLY (govtDisposition 'ally', from the protector's
        //    side). Reference Q3 (docs/reference_experiments.md): on the
        //    original, raiders of the escort's own govt attacked the
        //    criminal player for 70 s and the escort never engaged them; it
        //    defends the player, not against its own government's law.
        //    Allies were NOT measured; they are treated like the own govt
        //    (the Bible: allies "communicate your actions", and nothing else
        //    in a protector's brain ever makes an ally a hostile). Shared
        //    classes alone are not an alliance (Bible, gövt Class1-4).
        // Everything read is synced state and the sim clock; no PRNG draw
        // is added or skipped.
        const getEntity = (id: string) => entities.get(id);
        const protectee = flockPlayer(uuid, getEntity);
        const protecteeEntity =
            protectee !== undefined ? entities.get(protectee) : undefined;
        const ownSide = (other: string) => protectee !== undefined
            && (other === protectee || isInFlock(other, protectee, getEntity));
        const attackingProtectee = (other: string) => {
            if (protectee === undefined || protecteeEntity === undefined) {
                return false;
            }
            const otherEntity = entities.get(other);
            return otherEntity !== undefined && isAttackingPlayer(other,
                otherEntity, protectee, protecteeEntity, time.time);
        };
        if (npc.aggressor !== undefined && ownSide(npc.aggressor)) {
            npc.aggressor = undefined;
        }
        // A bribe (hail beg-for-mercy) buys the briber off for the visit:
        // the briber is skipped as a hostile below and forgotten as an
        // aggressor until they provoke the ship (npc_targeting.ts's
        // provoke). A ship that can leave is sent on its way at the
        // payment (hail_plugin's applyHail), so this matters mostly for
        // one that cannot (reference "A paid ship bribe (A8), wave 37").
        const pacifiedFrom = npc.pacifiedFrom;
        if (pacifiedFrom && npc.aggressor === pacifiedFrom) {
            npc.aggressor = undefined;
        }

        const position = Position.fromVectorLike(movement.position);
        const myStrength = effectiveStrength(
            shipData.strength, shieldFraction(shield));

        // Gather enemies: govt-hostile ships plus the recorded
        // aggressor. Cloaked ships are excluded (invisible to AI).
        // DISABLED ships are hostiles only to an armed warship or
        // interceptor, which shoots them until they die
        // (huntsDisabledShips); every other NPC drops them. EXPLODING ships (ExplodingComponent, the shïp DeathDelay
        // death sequence) are excluded too, matching every other
        // targeting path (ChooseTargetSystem, selectNearestHostile,
        // the escort attack arm): DropExplodingTargetSystem would clear
        // the lock again each tick, so re-choosing a fireball here left
        // the ship idling on a corpse — neither steering nor firing at
        // the next live enemy — for the victim's whole DeathDelay.
        // Ships with legal records (players) are enemies too when this
        // govt enforces the law HERE and their record here is below its
        // crime tolerance (reference A14, local_law.ts): crime has
        // consequences, in the system where it counts.
        //
        // A warship of a PLUNDERING government (gövt Flags 0x1000) judges
        // hulks by its own rule (npc_plunder.ts): it boards a disabled
        // player it does not count as an ally (npcPlunderEligible) rather
        // than shoot him, boards a natural (non-mission) trader-type NPC
        // hulk of any non-ally govt that nobody has boarded yet, and
        // usually captures it (reference npcboard2;
        // npc_plunder_board.ts), and, armed, FINISHES every other non-ally,
        // non-mission hulk, enemy or not (npcPlunderFinishesHulk: a hulk
        // whose boarding is spent, a warship-type one, a robbed player
        // unless it robbed him itself). The
        // exploding skip below runs BEFORE the disabled branch on purpose:
        // a hulk that has begun its death sequence is a corpse, not a
        // prize (DeathEvent deletes it moments later), so it is never a
        // plunder candidate either.
        // Whether this ship has anything to hunt with (on_sight.ts's
        // isArmed, the same reading of its synced weapons + ammo the
        // corners take of it): an unarmed or dry ammo-only warship or
        // interceptor hunts nobody on sight.
        const armed = isArmed(weapons,
            entity.components.get(OutfitsStateComponent));
        const hostiles: Array<readonly [string, number]> = [];
        const plunderable: Array<readonly [string, number]> = [];
        // The PLAYER ships in sight (they carry legal records): the
        // warship and interceptor cases take one that is their ENEMY (a
        // hostile on sight, or a ShipBehav 0 ship's owner) first among
        // their candidates (npc_targeting.ts's playerFirst; isPlayerFoe
        // below). A player who is only its aggressor is not: reference
        // "IFF", wave 12: a neutral AI 3 busy with its enemy kept firing
        // at it while the player shot it (6 s of 1-damage hits).
        const playerShips = new Set<string>();
        // PLAYER ships an interceptor might scan for contraband (case 4,
        // contraband_scan.ts): every live, visible one that is not on this
        // ship's own side and not its briber. Gathered only by an AI 4 of
        // a govt that scans here, so no other NPC pays for it.
        const scanCandidates: Array<readonly [string, number]> = [];
        // Every OTHER (non-player) ship such an interceptor may buzz after
        // its scans (contraband_target.ts's chooseScanTarget).
        const buzzOthers: Array<readonly [string, number]> = [];
        const law = localLawIn(gameData, systemId);
        // A player's records as this govt reads them: none when his IFF
        // scrambler hides a criminal one from it (iff_scrambler.ts).
        const recordsSeen = (otherUuid: string,
            records: LegalRecords | undefined) => records
            && recordsSeenBy(govtData, entities.get(otherUuid), law, gameData);
        const scans = npc.aiType === 4 && scansHere(govtData, law);
        // Only a warship of a plundering government looks at hulks at all,
        // so the extra per-hulk entity lookups below cost nothing for
        // every other NPC in the system.
        const plunders = npcPlundersHulks(npc.aiType,
            govtData?.flags.plundersBeforeDestroying);
        // DISABLED ENEMIES ARE STILL TARGETS for an armed warship or
        // interceptor (huntsDisabledShips): it shoots one until it dies.
        const huntsHulks = huntsDisabledShips(npc.aiType, armed);
        let aggressorEntry: readonly [string, number, number] | undefined;
        // A mïsn ShipBehav 0 special ship's owner ("always attack the
        // player"; swornFoeOf), found in the same pass as the aggressor.
        const sworn = swornFoeOf(entity.components.get(MissionShipComponent));
        let swornEntry: readonly [string, number, number] | undefined;
        for (const [otherUuid, otherMovement, , otherData, otherGovt,
            otherShield, cloak, otherDisabled, otherRecords,
            otherSuppressGovts, otherScanned, otherExploding] of ships) {
            // A shïp Flags2 0x0004 hull is never a target (reference
            // "shïp Flags2 0x0004 'can't be targeted' (A13), wave 41": an
            // enemy AI 3 never fired at one), nor a scan or a prize.
            if (otherUuid === uuid || !isTargetable(cloak)
                || otherExploding !== undefined || otherData.untargetable) {
                continue;
            }
            if (otherUuid === pacifiedFrom) {
                // Bribed to leave this ship alone (reprieve still active).
                continue;
            }
            if (ownSide(otherUuid)) {
                // The player this ship protects, and their flock: never a
                // target, nor (disabled) a prize to plunder.
                continue;
            }
            const distanceSquared = otherMovement.position
                .subtract(position).lengthSquared;
            if (otherRecords !== undefined) {
                playerShips.add(otherUuid);
            }
            if (scans && otherRecords === undefined
                && govtDisposition(govtData, lookupGovt(gameData, otherGovt))
                !== 'ally') {
                // Any other NPC an interceptor may BUZZ (chooseScanTarget),
                // a derelict too: not its own govt's nor an ally's (GUESS).
                buzzOthers.push([otherUuid, distanceSquared] as const);
            }
            if (otherDisabled) {
                if (plunders) {
                    const disposition = govtDispositionTo(govtData,
                        lookupGovt(gameData, otherGovt),
                        recordsSeen(otherUuid, otherRecords), law,
                        ranksSuppressAggression(otherSuppressGovts,
                            govtData?.id), otherScanned?.hostile);
                    const hulk = entities.get(otherUuid);
                    const victim = hulk && {
                        aiType: hulk.components.get(NpcComponent)?.aiType,
                        disabled: true,
                        plunderSpent: plunderSpent(
                            hulk.components.get(BoardedComponent)),
                        missionShip:
                            hulk.components.has(MissionShipComponent),
                        // A player's ship: flown, or holding legal
                        // records as only players' ships do.
                        controlled: otherRecords !== undefined
                            || hulk.components.has(ControlledByComponent),
                        playerEscort:
                            hulk.components.has(PlayerEscortComponent),
                        disposition,
                    };
                    const boarder = {
                        aiType: npc.aiType,
                        plundersBeforeDestroying:
                            govtData?.flags.plundersBeforeDestroying,
                        armed,
                    };
                    // A prize it BOARDS (a disabled player, a natural
                    // trader hulk: reference npcboard2) is never also a
                    // hostile, in seek range or not: it holds its fire on
                    // a hulk it, or a wingmate, is docking on.
                    if (victim && npcPlunderEligible(boarder, victim)) {
                        if (distanceSquared <= NPC_PLUNDER_SEEK_RANGE
                            * NPC_PLUNDER_SEEK_RANGE) {
                            plunderable.push(
                                [otherUuid, distanceSquared] as const);
                        }
                        continue;
                    }
                    // An armed plunderer FINISHES every other non-ally
                    // hulk, its government's enemy or not (reference
                    // "NPC plunder of disabled ships (npcplunder)"): a
                    // mission hulk, a warship-type one, or one whose
                    // boarding is spent (npcboard2, finding 3). A hostile
                    // to it whatever the on-sight rule says, and never its
                    // aggressor or sworn foe.
                    if (victim && npcPlunderFinishesHulk(boarder, victim)) {
                        hostiles.push([otherUuid, distanceSquared] as const);
                        continue;
                    }
                    // Anything else it leaves to the on-sight rule below
                    // (an enemy's live mission ship, say), except a
                    // disabled player, whom it boards rather than shoots
                    // (reference A9, wave 38; npcPlunderSparesVictim).
                    if (!huntsHulks || otherRecords !== undefined) {
                        continue;
                    }
                }
                // An armed warship or interceptor goes on to judge the
                // hulk as a hostile below (huntsDisabledShips); everyone
                // else drops hulks.
                else if (!huntsHulks) {
                    continue;
                }
            }
            if (!otherDisabled && scans && otherRecords !== undefined) {
                scanCandidates.push([otherUuid, distanceSquared] as const);
            }
            const otherStrength = effectiveStrength(
                otherData.strength, shieldFraction(otherShield));
            // A hulk is nobody's aggressor or sworn foe to retaliate
            // against: those are for ships that can still fight.
            if (!otherDisabled && otherUuid === npc.aggressor) {
                aggressorEntry = [otherUuid, distanceSquared, otherStrength];
            }
            if (!otherDisabled && otherUuid === sworn) {
                swornEntry = [otherUuid, distanceSquared, otherStrength];
            }
            // THE ON-SIGHT PREDICATE (on_sight.ts's attacksOnSight): the
            // one the IFF colour reads too (hostility.ts's styleForTarget,
            // tier 4), so a ship the brackets paint red is one this brain
            // hunts and a trader of the same government, painted yellow,
            // is not. Only the hunting cases (3 and 4) read `hostiles`, so
            // gating the list on the AI type changes no decision; it is
            // here so the colour and the brain share one call.
            const otherGovtData = lookupGovt(gameData, otherGovt);
            if (attacksOnSight(npc.aiType, armed, govtData, otherGovtData,
                recordsSeen(otherUuid, otherRecords), law,
                // ränk 0x0100 for THIS ship's government: its holder is not
                // attacked on sight.
                ranksSuppressAggression(otherSuppressGovts, govtData?.id),
                otherScanned?.hostile)
                // Reference A1 (2026-11-30): an armed neutral warship or
                // interceptor attacks a xenophobic (gövt 0x0001) NPC on
                // sight even if that NPC is unarmed and never fired (ARPIA
                // Spaceball arena). Only for non-allies and non-player ships.
                || (huntsOnSight(npc.aiType, armed)
                    && otherRecords === undefined
                    && otherGovtData?.flags.xenophobic === true
                    && govtDisposition(otherGovtData, govtData) === 'enemy'
                    && govtDisposition(govtData, otherGovtData) !== 'ally')
                || (huntsOnSight(npc.aiType, armed)
                    && attackingProtectee(otherUuid)
                    && govtDisposition(govtData, otherGovtData) !== 'ally')) {
                hostiles.push([otherUuid, distanceSquared] as const);
            }
        }

        // OUT OF AMMO (shïp Flags2 0x0080; npc_out_of_ammo.ts, references
        // W1 wave 15 and bayammo): a hull with the flag whose every
        // AMMO-USING weapon draws from an empty magazine (its guns do not
        // count) leaves by the ordinary jump-out, whatever its AI type.
        // Not a ship already fleeing (it is leaving anyway), not a ship
        // protecting a player (it stays with them; unmeasured), and not:
        //  - a mïsn ShipBehav 0 special ship (swornFoeOf): MEASURED
        //    (reference ammohold, finding 2), a stock Fed Patrol Boat with
        //    ShipBehav 0, ShipGoal 0 or -1, never left once its Ravens
        //    were spent (five runs, 230-290 s each): it fought on with its
        //    blasters;
        //  - a ship held for any reason but its mission goal (a shïp
        //    offer, a rescue, a reinforcement fleet, a defence fleet:
        //    unmeasured, they stay). The 'missionGoal' hold does NOT keep
        //    it: MEASURED (ammohold, finding 1), a ShipGoal 0 destroy
        //    target with ShipBehav -1 turned away about 1 s after its
        //    last Raven and jumped out 12 s after its last hit, exactly as
        //    a goal-less mission ship and the system's traffic did. The
        //    hold goes with it (mission_ship_spawn.ts), as it does once the
        //    goal is settled, so the jump exit is not barred either.
        // Synced state and staged caches only; it returns before any
        // draw below, the same way for every peer.
        if (shipData.aiFlags.runsAwayWhenOutOfAmmo
            && (!held || hold?.reason === 'missionGoal')
            && sworn === undefined
            && npc.mode !== 'flee'
            && protectee === undefined && weapons !== undefined
            && outOfAmmo(weapons, entity.components.get(OutfitsStateComponent),
                id => gameData.data.Weapon.getCached(id),
                id => gameData.data.Outfit.getCached(id))) {
            if (held) {
                entity.components.delete(SystemHoldComponent);
            }
            npc.mode = 'depart';
            target.target = undefined;
            delete npc.mineTarget;
            delete npc.scanTarget;
            delete npc.scanSatOn;
            npc.boardTarget = undefined;
            delete npc.boardUntil;
            return;
        }

        // THE SHIPS THIS ONE FIGHTS WHATEVER ITS GOVERNMENT THINKS: its
        // recorded aggressor (who hit it last), and a mïsn ShipBehav 0
        // special ship's owner (swornFoeOf), who stays its foe when another
        // ship's attack, or one on a ship of its own govt
        // (allied_defenders.ts), overwrites the aggressor, and after that
        // attacker is gone. Bible: "Special ships will always attack the
        // player"; the reference raiders still attacked after an in-flight
        // abort (mission_ship_release.ts). Without the owner here a special
        // ship of a govt the player is no enemy of went back to patrolling
        // beside him (Pirate Raid III, swornFoeOf). Warships and
        // interceptors take the nearer of the two; a trader answers its
        // aggressor first, else its owner, as at the spawn. Synced state
        // only; no PRNG draw.
        //
        // An UNARMED warship or interceptor (isArmed; only cases 3 and 4
        // read `retaliation`) fights nobody, not even who shot it:
        // reference "Unarmed on-sight hostiles (unarmed)", run `provoke`:
        // the player shot the unarmed always-hostile disc to 85% shield
        // and its corners stayed yellow for the 70 s after (an attacker's
        // turn red). What it does instead is unmeasured (that disc could
        // not move): it goes on with its business.
        const retaliation: Array<readonly [string, number]> = [];
        if (aggressorEntry && armed) {
            retaliation.push([aggressorEntry[0], aggressorEntry[1]]);
        }
        if (armed && swornEntry && swornEntry[0] !== aggressorEntry?.[0]) {
            retaliation.push([swornEntry[0], swornEntry[1]]);
        }
        const provoker = aggressorEntry ?? swornEntry;
        const isPlayerFoe = (other: string) => playerShips.has(other)
            && (other === swornEntry?.[0]
                || hostiles.some(([u]) => u === other));

        switch (npc.aiType) {
            case 2: // Brave trader: fight back while the odds hold.
                if (provoker) {
                    const [aggressorUuid, aggressorD2, aggressorStrength] =
                        provoker;
                    // "...but runs away when his attacker is out of range"
                    // (Bible AIType 2). Reference "A wave 7: does an AI 2
                    // trader run when its attacker is out of range?": once
                    // the player that had been fighting it flew off past
                    // its guns' reach, it ran directly away and left the
                    // system about 20 s later. "Out of range" is beyond
                    // its LONGEST weapon reach (synced WeaponState.reach),
                    // and only after the attacker has been within it: a
                    // trader provoked from afar closes in to fight first
                    // (waves 2 and 4: tickled from up to 2250 px, it came
                    // in and fought). Unarmed or bay-only, there is no
                    // reach and the rule never fires. Not committed: an
                    // attacker that comes back into reach is fought again.
                    // Synced state and distances only; no PRNG draw.
                    if (npc.reachedAggressor !== undefined
                        && npc.reachedAggressor !== aggressorUuid) {
                        delete npc.reachedAggressor;
                    }
                    const reach = weapons
                        ? longestReachOfStates(weapons) : undefined;
                    const inReach = reach !== undefined
                        && aggressorD2 <= reach * reach;
                    if (inReach) {
                        npc.reachedAggressor = aggressorUuid;
                    }
                    const brokeOff = reach !== undefined && !inReach
                        && npc.reachedAggressor === aggressorUuid;
                    const favorable = oddsFavorable(govtData?.maxOdds ?? 100,
                        myStrength, aggressorStrength);
                    if (favorable && !brokeOff) {
                        engage(uuid, npc, target, aggressorUuid, emit);
                        return;
                    }
                    npc.mode = 'flee';
                    return;
                }
                // Dropped with the aggressor itself, not on every think
                // its entry is missing: a cloaked or disabled attacker
                // drops out of the ships query for a while (and, before
                // npc_targeting.ts's responsibleShip, a submunition left a
                // PROJECTILE uuid here for a moment); neither should cost
                // the trader its record.
                if (npc.reachedAggressor !== undefined
                    && npc.aggressor === undefined) {
                    delete npc.reachedAggressor;
                }
                if (npc.mode === 'attack' || npc.mode === 'flee') {
                    // Attacker gone or lost: back to business.
                    npc.mode = undefined;
                    target.target = undefined;
                }
                break;
            case 1: // Wimpy trader: any aggression means run.
                if (provoker) {
                    npc.mode = 'flee';
                    return;
                }
                if (npc.mode === 'flee') {
                    npc.mode = undefined;
                }
                break;
        }

        switch (npc.aiType) {
            case 1:
            case 2: {
                // A ship only passing through (mission ShipGoal -1, AI 1)
                // goes the moment its short window is up, straight to a
                // jump: it does not finish a trip or a dwell first.
                // Reference A-series wave 4. Reached only when not
                // fleeing (the aggression switch above returns first).
                if (npc.passingThrough && !held
                    && time.time >= npc.departAt) {
                    npc.mode = 'depart';
                    return;
                }
                // MINING (npc_mining.ts; reference N1 wave 13): an AI 1/2
                // hull with Flags3 0x0001 shoots rocks apart and, with
                // Flags3 0x0002 and a scoop, flies over the debris; with
                // nothing to mine it flies the trader loop below. Not
                // while it holds a fleet formation slot (its leader's
                // business comes first). Synced state and staged caches
                // only; no PRNG draw.
                const inFormation =
                    formation !== undefined && entities.has(formation.leader);
                if (!inFormation && isMinerHull(npc.aiType, shipData)
                    && weapons !== undefined
                    && miningReach(weapons) !== undefined) {
                    const scoops = scoopsDebris(shipData,
                        entity.components.get(OutfitsStateComponent),
                        id => gameData.data.Outfit.getCached(id));
                    const cargo = entity.components.get(CargoComponent);
                    const physics =
                        entity.components.get(ShipPhysicsComponent);
                    // A scooping miner with a full hold has nothing left
                    // to mine for: back to the trader loop (GUESS).
                    const full = scoops && cargo !== undefined
                        && physics !== undefined
                        && cargoUsed(cargo) + 1 > physics.freeCargo;
                    const distances = (rows: ReadonlyArray<
                        readonly [string, MovementState, unknown]>) =>
                        rows.map(([other, otherMovement]) => [other,
                            otherMovement.position.subtract(position)
                                .lengthSquared] as const);
                    const job = full ? undefined : chooseMiningJob(npc,
                        distances(asteroids),
                        scoops ? distances(debrisBoxes) : [], scoops);
                    if (job) {
                        // A miner with work to do stays, whatever its
                        // departure roll (still drawn, so no other NPC's
                        // draws shift): the stock Asteroid Miner never
                        // left Sol or Tau Ceti in 20+ minutes (reference
                        // "Stock Sol, wave 16", "Stock traffic, wave 17").
                        // It leaves once its hold is full (`full` above:
                        // the trader loop, one stop and out), which is
                        // how the kit miners' 3-4 minute stays (wave 15)
                        // are read: GUESS, see npc_mining.ts.
                        npc.mode = job.mode;
                        npc.mineTarget = job.target;
                        return;
                    }
                }
                if (npc.mode === 'mine' || npc.mode === 'scoop') {
                    npc.mode = undefined;
                }
                if (npc.mineTarget !== undefined) {
                    delete npc.mineTarget;
                }
                // SHUTTLES (npc_shuttle.ts; reference N2 wave 13, waves
                // 15, 16): a hull with Flags3 0x0002 and no scoop keeps
                // one lane between two of the system's non-enemy
                // stellars, uninhabited ones included, and never leaves;
                // with only one such stellar it stops there once and
                // leaves, with none it leaves at once. Ordinary
                // traders (wave 15) make ONE stop at a non-enemy landable
                // port and then jump out.
                const shuttle = isShuttle(shipData);
                const govtOf = (id: string) => gameData.data.Govt.getCached(id);
                const destinations = shuttle
                    ? shuttleStops(planets, govtData, govtOf)
                    : traderDestinations(planets, govtData, govtOf, held);
                const isStop = (stop: string | undefined) => stop !== undefined
                    && destinations.some(([other]) => other === stop);
                // Planet-to-planet loop.
                if (npc.mode === 'travel' || npc.mode === 'gate') {
                    if (!npc.destination || !entities.has(npc.destination)
                        || (npc.mode === 'gate' && !isStop(npc.destination))) {
                        // Its stop is gone, or a gate it may no longer
                        // take (held here since it set off): re-plan.
                        npc.mode = undefined;
                    }
                } else if (npc.mode === 'dwell') {
                    if (time.time >= (npc.until ?? 0)) {
                        // The loiter is over: this trader has "landed and
                        // departed" as far as this engine models it (dwell
                        // is the documented stand-in for a landing, since a
                        // real one would despawn and respawn the ship), so
                        // its PLUNDER LIFE SEGMENT ends here — Matthew's
                        // ruling that the one-plunder record resets when a
                        // ship lands and departs. It is rare in practice
                        // (a plundered hulk has to be repaired before it
                        // can travel at all) but it is the boundary the
                        // ruling names, and the sibling boundaries live in
                        // jump_plugin, player_escort_plugin and
                        // boarding_plugin's landing reset.
                        clearPlunderRecord(entity);
                        if (shuttle && npc.laneEnd === npc.destination
                            && !held && !npc.passingThrough) {
                            // A lane of ONE stop (the system's only
                            // non-enemy stellar): one visit and out, like
                            // a trader (reference "Shuttles wave 16": 20
                            // tracks, a 5-7 s stop, then over the edge).
                            npc.mode = 'depart';
                            return;
                        } else if (shuttle) {
                            // Back along the lane: the other end becomes
                            // the destination. A shuttle with a two-stop
                            // lane never leaves (waves 15, 16), whatever
                            // its departure time. If the other end is no
                            // longer a stop, re-plan.
                            if (isStop(npc.laneEnd)) {
                                const from = npc.destination;
                                npc.destination = npc.laneEnd;
                                npc.laneEnd = from;
                                npc.mode = 'travel';
                            } else {
                                npc.mode = undefined;
                            }
                        } else if (!held && !npc.passingThrough) {
                            // One stop per visit (wave 15: 70 visits, no
                            // second stop), then out by jump.
                            npc.mode = 'depart';
                            return;
                        } else {
                            // Held here (system_hold.ts), it may not leave;
                            // a ship passing through leaves on its own
                            // clock (above: reference A-series wave 4,
                            // 30-40 s after it appears). Either goes on to
                            // another port meanwhile.
                            npc.destination = pickPlanet(destinations, random,
                                npc.destination);
                            npc.mode = travelOrDepart(npc.destination, held,
                                planets);
                        }
                    }
                }
                if (npc.mode === undefined) {
                    if (shuttle && isStop(npc.destination)
                        && isStop(npc.laneEnd)) {
                        // Back from a flight or a fight: resume the lane.
                        npc.mode = 'travel';
                    } else {
                        npc.destination = pickPlanet(destinations, random);
                        if (shuttle && npc.destination !== undefined) {
                            npc.laneEnd = shuttleLaneEnd(destinations,
                                npc.destination, random);
                        } else if (npc.laneEnd !== undefined) {
                            delete npc.laneEnd;
                        }
                        npc.mode = travelOrDepart(npc.destination, held,
                            planets);
                    }
                }
                break;
            }
            case 3: { // Warship: hunt, else patrol; jump out eventually.
                const engageable = hostiles.filter(([, d2]) =>
                    d2 <= WARSHIP_ENGAGE_RANGE * WARSHIP_ENGAGE_RANGE);
                engageable.push(...retaliation);
                // MaxOdds: an unprovoked hunt starts only while the fight
                // looks favorable (per-pair simplification of the Bible's
                // friends-vs-enemies strength sums; reference wave 32/33:
                // Strength-10 hunters of MaxOdds 100 never went for
                // Strength-500 preys).
                const favorableAgainst = (other: string) => {
                    const entry = ships.find(([u]) => u === other);
                    const strength = entry ? effectiveStrength(
                        entry[3].strength, shieldFraction(entry[5])) : 0;
                    return oddsFavorable(govtData?.maxOdds ?? 100,
                        myStrength, strength);
                };
                const isRetaliation = (other: string | undefined) =>
                    retaliation.some(([u]) => u === other);
                // THE PLAYER FIRST (playerFirst; reference npctarget): a
                // player it would take on (its aggressor or sworn foe, or
                // a hunt the odds allow) outranks every NPC candidate,
                // nearer ones and its own attacker included, at any range
                // it hunts in. Re-judged every think, like the nearest
                // rule it narrows: a player who cloaks or leaves hands the
                // ship back to its NPC fights (the reference's cloaked
                // player). GUESS: a player the odds forbid it to hunt
                // leaves it to its NPC enemies.
                let chosen = chooseNearest(playerFirst(engageable,
                    isPlayerFoe,
                    other => isRetaliation(other) || favorableAgainst(other)));
                let favorable = chosen !== undefined
                    && favorableAgainst(chosen);
                // ...but a warship FIGHTS BACK whatever the odds: its
                // aggressor is engaged even when MaxOdds calls that fight
                // unfavorable (reference "Scourge: an AI 3 of a MaxOdds 0
                // / MaxOdds 1 govt fights back", 2026-11-28: the tickled
                // AI Subject Disc closed in and wore the player's shield
                // down for 2 minutes at both, as at MaxOdds 1000, while a
                // xenophobic MaxOdds 0 one never came at an idle player).
                // When the nearest candidate is an unfavorable hostile, the
                // aggressor is the one taken on. `favorable` stays the odds
                // call, so gövt 0x0010's "losing" (npc_retreat.ts) still
                // reads a too-strong attacker as losing. A ShipBehav 0
                // ship's owner (`retaliation`) is fought the same way: it
                // "will always attack the player".
                if (!favorable && retaliation.length > 0
                    && !isRetaliation(chosen)) {
                    chosen = chooseNearest(
                        playerFirst(retaliation, isPlayerFoe));
                    favorable = chosen !== undefined
                        && favorableAgainst(chosen);
                }
                const retaliating = chosen !== undefined
                    && isRetaliation(chosen);
                // gövt Flags 0x0010: under 25% shield AND losing, one PRNG
                // draw decides jump out or stand off while losing
                // (npc_retreat.ts; the reference showed the shield level
                // alone does not do it, and that the choice is made once,
                // at the crossing). Synced state, the clock, and that
                // one draw per crossing.
                if (govtData?.flags.warshipsRetreatAt25) {
                    const retreat = warshipRetreat(npc, shield, time.time,
                        chosen !== undefined, favorable, random, !held);
                    if (retreat === 'jump') {
                        npc.mode = 'flee';
                        target.target = undefined;
                        return;
                    }
                    if (retreat === 'standoff') {
                        // Still 'attack', so it keeps firing what reaches;
                        // `retreatSince` makes NpcSteeringSystem hold the
                        // stand-off band instead of closing.
                        engage(uuid, npc, target, chosen, emit);
                        return;
                    }
                }
                if (chosen && (favorable || retaliating)) {
                    engage(uuid, npc, target, chosen, emit);
                    return;
                }
                if (npc.mode === 'attack' || npc.mode === 'flee') {
                    npc.mode = undefined;
                    target.target = undefined;
                }
                // PLUNDER RUN (gövt Flags 0x1000): with nothing left to
                // shoot, a warship of a plundering government goes over to
                // a hulk it has a quarrel with and boards it. Ordered
                // AFTER the engagement decision, so a live enemy always
                // wins over a hulk, and BEFORE departure and patrol, so a
                // pirate does not wander off past a prize.
                //
                // STICKY: the ship keeps the hulk it already chose while
                // that hulk is still a candidate, so a long approach is not
                // re-aimed at whatever drifted nearer this second. The
                // fallback picks the nearest, which breaks exact ties by
                // uuid (chooseNearest), so every peer chooses alike.
                if (plunderable.length > 0) {
                    const keep = npc.mode === 'board' && npc.boardTarget
                        !== undefined && plunderable.some(
                            ([u]) => u === npc.boardTarget);
                    if (!keep) {
                        // A fresh approach: no dock carried over from an
                        // earlier run (npc_plunder_board.ts's boardUntil).
                        delete npc.boardUntil;
                    }
                    npc.boardTarget = keep
                        ? npc.boardTarget : chooseNearest(plunderable);
                    npc.mode = 'board';
                    return;
                }
                if (npc.mode === 'board') {
                    // The prize was taken, repaired, destroyed, or drifted
                    // out of range: back to ordinary warship business.
                    npc.mode = undefined;
                    npc.boardTarget = undefined;
                    delete npc.boardUntil;
                }
                // A fleet escort goes when its LEADER goes (above), not on
                // its own roll (fleetLeaderLeaving; reference "Traffic wave
                // 19": fleets left whole).
                const inLiveFleet = formation !== undefined
                    && entities.get(formation.leader)?.components
                        .has(NpcComponent) === true;
                // A warship of a govt that PREFERS hypergates (gövt
                // Flags2 0x0040) leaves by one as soon as it has nothing
                // to fight (reference "NPC hypergate traffic, wave 60":
                // the AI 3 Sigma ships in the system at launch all flew
                // into the gate within 8 s); the rest jump out on their
                // roll.
                if (!held && !inLiveFleet) {
                    const gate = gateUse(govtData) === 'prefer'
                        ? nearestPlanet(traderDestinations(planets, govtData,
                            id => gameData.data.Govt.getCached(id))
                            .filter(([, , , data]) => isWorkingHypergate(data)),
                        position)
                        : undefined;
                    if (gate !== undefined) {
                        npc.mode = 'gate';
                        npc.destination = gate;
                        return;
                    }
                    if (time.time >= npc.departAt) {
                        npc.mode = 'depart';
                        return;
                    }
                }
                if (npc.mode === undefined || npc.mode === 'patrol') {
                    // In formation with a live leader: hold instead of
                    // patrolling on our own.
                    if (formation && entities.has(formation.leader)) {
                        npc.mode = 'patrol';
                        npc.waypoint = undefined;
                        return;
                    }
                    const [x, y] = npc.waypoint ?? [0, 0];
                    const reached = npc.waypoint === undefined
                        || new Vector(wrapNearestDelta(x - position.x),
                            wrapNearestDelta(y - position.y))
                            .lengthSquared < WAYPOINT_RADIUS * WAYPOINT_RADIUS;
                    if (reached) {
                        npc.waypoint = [
                            randomBetween(random,
                                -PATROL_HALF_SIZE, PATROL_HALF_SIZE),
                            randomBetween(random,
                                -PATROL_HALF_SIZE, PATROL_HALF_SIZE)];
                    }
                    npc.mode = 'patrol';
                }
                break;
            }
            case 4: { // Interceptor: orbit home, engage intruders.
                if (!npc.destination || !entities.has(npc.destination)) {
                    npc.destination =
                        nearestPlanet(landingDestinations(planets), position);
                    npc.waypoint = undefined;
                }
                const home = npc.destination
                    ? entities.get(npc.destination)?.components
                        .get(MovementStateComponent)?.position
                    : undefined;
                const engageable = hostiles.filter(([otherUuid, d2]) => {
                    if (d2 <= INTERCEPTOR_ENGAGE_RANGE
                        * INTERCEPTOR_ENGAGE_RANGE) {
                        return true;
                    }
                    if (!home) {
                        return false;
                    }
                    const otherMovement = entities.get(otherUuid)
                        ?.components.get(MovementStateComponent);
                    return otherMovement !== undefined
                        && otherMovement.position.subtract(home).lengthSquared
                        <= INTERCEPTOR_ENGAGE_RANGE * INTERCEPTOR_ENGAGE_RANGE;
                });
                engageable.push(...retaliation);
                // The player first, as a warship (playerFirst; GUESS for
                // an interceptor: the reference measured AI 3 only).
                const chosen = chooseNearest(
                    playerFirst(engageable, isPlayerFoe));
                if (chosen) {
                    delete npc.scanTarget;
                    delete npc.scanSatOn;
                    engage(uuid, npc, target, chosen, emit);
                    return;
                }
                if (npc.mode === 'attack') {
                    npc.mode = undefined;
                    target.target = undefined;
                }
                // CONTRABAND SCAN (Bible AI 4: "buzzes incoming ships to
                // scan them for illegal cargo"; contraband_scan.ts). With
                // nobody to fight, an interceptor of a govt that scans
                // here flies to a player ship it has not scanned this
                // visit (clean or not), or one carrying contraband its
                // last scan did not find; after that it BUZZES ship after
                // ship, NPCs and derelicts included, past the player again
                // and again (reference "Scanner behaviour after a scan
                // (scanhover)"), and only SITS by a scanned player ship when
                // it is the one ship there to buzz (chooseScanTarget,
                // holdingScan; reference "Contraband / W1 / C1, wave 18":
                // four cutters on a lone clean pilot for 8+ minutes).
                // Ordered after the engagement
                // decision (a criminal is attacked, not scanned: the
                // Bible's ScanFine applies only to a pilot "not yet evil
                // enough to attack"; and an enemy, or an aggressor such as
                // a pirate the piracy police witnessed, pulls a sitting
                // interceptor off at once) and before departure, so it
                // does not leave with a scan pending. A clean ship is
                // approached too (reference "A14 / contraband wave 16";
                // wave 11 had read the opposite). The sit does NOT keep a
                // ship that is only passing through (a released mission
                // ship, a përs on its way) past its departure time: it
                // still scans, then leaves on its clock below.
                // A FLEET ESCORT (an AI 4 holding a formation slot on a live
                // leader: a stock Heraan Firebird or Phoenix with its
                // Aurora Cruiser) does NOT scan: it stays in formation
                // (MEASURED, reference "Fleet escort scans, wave 23": a kit
                // fleet's two AI 4 escorts parked 10-60 px from their AI 3
                // lead beside a pilot carrying a ScanMask pod, three
                // visits, no scan and no fine; its leader's business comes
                // first, as it does for a fleet's miner, which does not
                // mine at all). Both controls MEASURED too (reference
                // "Fleet scan controls, wave 24"): a LONE AI 4 of the same
                // govt scanned and fined the pod pilot within 3 s, so the
                // silence was the formation's; and the same fleet under a
                // CrimeTol-10 govt still never scanned (four visits). With
                // its leader gone it is a lone interceptor again and scans
                // (GUESS: no reference run lost a lead).
                // docs/npc_behavior_gaps.md "Contraband scan: guesses to
                // measure" 11.
                const fleetEscort = formation !== undefined
                    && entities.has(formation.leader);
                if (scans && govtData && !fleetEscort) {
                    const hostileSet = new Set(hostiles.map(([u]) => u));
                    const mayHold = held || !npc.passingThrough
                        || time.time < npc.departAt;
                    const choice = chooseScanTarget(npc.scanTarget,
                        npc.scanLast,
                        scanCandidates.filter(([u]) => !hostileSet.has(u)),
                        buzzOthers.filter(([u]) => !hostileSet.has(u)),
                        govtData.scanMask, getEntity, gameData, random,
                        mayHold, npc.scanSatOn);
                    if (choice !== undefined) {
                        npc.mode = 'scan';
                        if (choice.target !== npc.scanTarget) {
                            delete npc.scanSatOn;
                        }
                        npc.scanTarget = choice.target;
                        if (choice.sit) {
                            // A target that is its scanLast is a SIT
                            // (contraband_scan.ts).
                            npc.scanLast = choice.target;
                        }
                        return;
                    }
                }
                if (npc.mode === 'scan') {
                    npc.mode = undefined;
                }
                delete npc.scanTarget;
                // A cutter that has let go of the ship it sat by keeps the
                // mark (scanSatOn names its scanLast), so it does not come
                // back to sit by it (chooseScanTarget).
                if (npc.scanSatOn !== npc.scanLast) {
                    delete npc.scanSatOn;
                }
                // An interceptor of ordinary traffic NEVER LEAVES on its
                // departure roll (reference "Stock Sol, wave 16": the
                // three AI 4 Fed interceptors stayed 21+ minutes, with the
                // shuttles, until the system froze; an AI 3 destroyer
                // left within 5 minutes). Only one with no business here
                // leaves on its clock: a released mission ship
                // (mission_ship_release.ts) or a përs sent on its way
                // after its offer (mission_accept.ts), both
                // `passingThrough`. The roll is still drawn (above), so no
                // other NPC's draws shift.
                if (!held && npc.passingThrough
                    && time.time >= npc.departAt) {
                    npc.mode = 'depart';
                    return;
                }
                npc.mode = 'patrol';
                if (!home) {
                    // No planets: fall back to warship-style waypoints.
                    if (npc.waypoint === undefined) {
                        npc.waypoint = [
                            randomBetween(random,
                                -PATROL_HALF_SIZE, PATROL_HALF_SIZE),
                            randomBetween(random,
                                -PATROL_HALF_SIZE, PATROL_HALF_SIZE)];
                    }
                    break;
                }
                // Orbit the home planet: NpcSteeringSystem flies the circle
                // itself (steerOrbit), so there is no waypoint to hand it.
                // It used to chase a waypoint 45° ahead on the circle,
                // re-aimed each time it came within WAYPOINT_RADIUS:
                // fighter-speed hulls braked for each one and swung their
                // nose about once a second (a Firebird ~135 reversals in
                // 120 s).
                npc.waypoint = undefined;
                break;
            }
        }
    },
    // ShootAllWeaponsAI is a #237 pin (shared: *): NpcAiPlugin registers
    // after NpcPlugin.
    after: [TimeSystem, ShootAllWeaponsAI],
    before: [MovementSystem],
});
