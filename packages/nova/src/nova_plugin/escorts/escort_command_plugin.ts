import { ShipPhysics } from 'novadatainterface/ship_data';
import { ProjectileWeaponData, WeaponData } from 'novadatainterface/weapon_data';
import { Entities, GetEntity, UUID } from 'nova_ecs/arg_types';
import { Angle } from 'nova_ecs/datatypes/angle';
import { Position, wrapNearestDelta } from 'nova_ecs/datatypes/position';
import { Vector } from 'nova_ecs/datatypes/vector';
import { Entity } from 'nova_ecs/entity';
import { Optional } from 'nova_ecs/optional';
import { Plugin } from 'nova_ecs/plugin';
import {
    MovementPhysics, MovementPhysicsComponent, MovementState,
    MovementStateComponent, MovementSystem,
} from 'nova_ecs/plugins/movement_plugin';
import { SerializerResource } from 'nova_ecs/plugins/serializer_plugin';
import { TimeResource, TimeSystem } from 'nova_ecs/plugins/time_plugin';
import { Query } from 'nova_ecs/query';
import { System } from 'nova_ecs/system';
import { SingletonComponent } from 'nova_ecs/world';
import { SimulationGameDataInterface } from '../../client/gamedata/simulation_game_data.js';
import {
    BayFighterComponent, cancelReturnHome, fighterHome, OrphanedBayFighterSystem,
    ReturnComponent, ReturnWhenTargetRemovedComponent, startReturnHome,
} from './bay_plugin.js';
import { ChooseTargetSystem } from '../combat/index.js';
import { AggressionComponent, isRecentAggressor } from '../combat/index.js';
import { blindSpotBlocksFiring, getQuadrant } from '../combat/index.js';
import { DisabledComponent } from '../ship/index.js';
import {
    attackNamedVictim, ESCORT_CATEGORIES, ESCORT_CATEGORY_SELECTORS, EscortCategory,
    escortCategoryOf,
    EscortCommandComponent, EscortCommandState, EscortOrders, EscortOrdersComponent,
} from '../player/index.js';
import { OwnerComponent } from '../ship/index.js';
import { SimulationGameDataResource, SystemIdResource } from '../core/index.js';
import { ExplodingComponent } from '../ship/index.js';
import { isInFlock } from '../combat/index.js';
import { GovtComponent } from '../core/index.js';
import { AggressionSuppressGovtsComponent } from '../ncb/index.js';
import { ranksSuppressAggression } from '../ncb/index.js';
import { isFightingPlayerFlock, onSightDisposition } from '../combat/index.js';
import { JumpComponent, JumpRouteReconcileSystem } from '../travel/index.js';
import { chooseNearest, FormationComponent, formationsIn, isPacifiedToward, nextFormationSlot, NpcComponent, NpcSteeringSystem, RCS_ACCEL_FRACTION } from '../npc/index.js';
import { contrabandDetectedBy, NpcPlunderBoardSystem, ShootAllWeaponsComponent } from '../npc/index.js';
import {
    brakeInertialess, inertialessPhysics, SteeringPhysics, steerBuzz,
    steerInertialessTo,
} from '../npc/index.js';
import {
    LegalRecordsComponent, LegalRecordsState, LocalLaw, localLawIn,
} from '../reputation/index.js';
import {
    EscortLandingComponent, MissionShip, MissionShipComponent,
    PlayerEscortComponent, swornFoeOf,
} from '../player/index.js';
import { ShipComponent, ShipDataComponent, ShipPhysicsComponent } from '../ship/index.js';
import { ShipControlEvent, ShipControlStateComponent } from '../player/index.js';
import { TargetComponent } from '../ship/index.js';
import {
    shortestSuicideReachOfStates, suicideWeaponInReachState, weaponReach,
} from '../ship/index.js';
import { OutfitsStateComponent, WeaponsStateComponent, WeaponState } from '../ship/index.js';
import { outOfAmmo } from '../npc/index.js';

/**
 * ============================================================================
 * Escort commands (attack / defend / formation / holdPosition / returnToBay)
 * ============================================================================
 *
 * The first four are the original's escort orders (f / d / c / v, and the
 * `e` panel). returnToBay is NovaJS's own (Alt+C, not on the panel): the
 * one way to dock launched bay fighters mid-system, which the landed
 * refund and the escort-rejoin rules depend on. (The original's STR# 2002
 * carries a "Return to Hangar" order string too, so it is not foreign.)
 *
 * Orders go to a CATEGORY (escortCategoryOf: Fighters, Medium Ships,
 * Warships, Freighters) when the record carries that category's selector
 * edge (ESCORT_CATEGORY_SELECTORS), and to every category otherwise.
 *
 * Commands apply to the player's DIRECT escorts only — one parent-link
 * hop: hired escorts holding formation on the player, and fighters
 * launched from the PLAYER's own bays. Fighters launched from an
 * ESCORT's bays are indirect: the player never commands them; their
 * carrier escort mirrors its own command to its wings every tick
 * (EscortCommandPropagationSystem). Transitive flock MEMBERSHIP is
 * flock.ts's isInFlock; this module adds the one-hop-vs-deeper split.
 *
 * Flow: player keypress -> control input record -> ShipControlEvent on
 * the player's ship -> EscortCommandInputSystem writes per-escort
 * EscortCommandComponent state (serializer-registered, so it is
 * hashed, rolls back, and crosses the wire). Any new command
 * interrupts the current one. State resets to 'formation' at the
 * boundaries where escorts are (re)created — jumping into a system and
 * lifting off from a planet both rebuild the escort entities with the
 * default command (bay fighters launch with it; spawnHiredEscorts
 * spawns fresh) — so the reset rule falls out of creation rather than
 * needing a boundary hook.
 *
 * This framework REPLACES the old bay behavior ("launch at the current
 * target and attack it until it dies, then auto-dock"): fighters now
 * launch into formation like every other escort and fight only when
 * commanded; the PLAYER's own fighters dock only on the returnToBay
 * command. A CARRIER ESCORT's wings dock on their own once its fight is
 * over (EscortCommandPropagationSystem, reference EC wave 46).
 *
 * DEFEND ENDPOINT: attack-until-DISABLED. A defend engagement ends the
 * moment the intruder becomes disabled (DisabledComponent), and
 * disabled ships are never picked as intruders — matching the NPC AI's
 * rule that a disabled ship stops being a valid attack target.
 */

// --- Tuning constants ---

/** defend: engage iff-hostile ships that come within this distance of
 * the escort. Matthew wants to tune this. */
export const DEFEND_RADIUS = 1000;
/** An INERTIALESS attacking escort holds this far off its victim
 * (steerAttack; GUESS, unmeasured). An inertial one makes attack runs
 * through it instead (MEASURED, reference unarmedesc). */
export const ESCORT_ATTACK_STANDOFF = 250;
/** An inertial escort on an attack run burns only with its nose within
 * this of the heading it wants (radians): the reference's kit escorts
 * (180°/s) coasted straight for 0.9-1.0 s past the victim before braking
 * on the same line, which a 0.25 rad window gives ((π - 0.25) / π = 0.92
 * s); steerBuzz's own 0.6 rad cut the run ~40 px short. */
export const ESCORT_RUN_THRUST_TOLERANCE = 0.25;
/** Attacking escorts only fire within this range of their victim. */
export const ESCORT_FIRE_RANGE = 1200;
/** holdPosition counts as "stopped" below this speed (px/s); under it
 * the RCS-style damping just pins velocity to zero. */
export const HOLD_STOPPED_SPEED = 5;

/**
 * The one-hop parent link used for command targeting: who this ship
 * directly follows. Formation leader first (hired escorts, idle
 * fighters), else the bay owner (fighters that are mid-fight when the
 * old formation component was replaced), else the DURABLE ownership
 * marker. One HOP only — command addressing is deliberately not
 * transitive (see the module comment).
 *
 * WHY THE DURABLE FALLBACK. Both live links can lapse while the ship is
 * still, unambiguously, the player's: returnToBay deletes the formation
 * link, FormationSystem drops it when the leader is briefly out of the
 * world, and a captured prize has no bay owner at all. When they lapse,
 * every other "is this my escort" predicate (the target-cycle exclusion,
 * the hail dialog, the target pane's label) can answer differently from
 * this one, and the player gets a ship that says it is an escort but
 * takes no orders — the playtest report this fallback closes together
 * with the component scrub in boarding_plugin's convertToEscort.
 *
 * PlayerEscort.parent comes first so the one-hop rule survives: a
 * fighter launched from a CARRIER ESCORT's bays falls back to that
 * carrier (which mirrors its own command down to it), not to the player,
 * so the player still never commands an indirect wing directly. NPC
 * fleets are untouched — nothing outside the player's flock ever carries
 * PlayerEscortComponent.
 */
export function escortParent(entity: Entity): string | undefined {
    const owned = entity.components.get(PlayerEscortComponent);
    return entity.components.get(FormationComponent)?.leader
        ?? entity.components.get(OwnerComponent)?.owner
        ?? owned?.parent ?? owned?.player;
}

const EscortsQuery = new Query([UUID, GetEntity, ShipComponent,
    Optional(FormationComponent), Optional(OwnerComponent),
    Optional(EscortCommandComponent), Optional(MissionShipComponent)] as const);

/**
 * ============================================================================
 * A MISSION'S ESCORT TAKES THE PLAYER'S ORDERS
 * ============================================================================
 *
 * A mïsn ShipBehav-1 (protect the player) / ShipGoal-3 special ship flies in
 * the player's formation, and the original lists it in the escort command
 * panel under its hull's category and obeys the order keys (reference
 * "Mission escorts and bay-fighter hails, missionescort" and "Mission
 * escort orders, missionescort": `v` held it while the player flew off).
 * It is still not the player's escort in any other way (no wage, no
 * Release / Sell, not in the escort cap, the fleet cargo or the pilot's
 * escort list).
 *
 * Without an order it is the mission's PROTECTOR, run by the NPC brain
 * (npc_decision.ts's protectee rules, reference Q2 / Q3): it carries no
 * EscortCommandComponent. An order other than Formation stamps one, which
 * hands it to the escort brain below exactly as a hired escort; Formation
 * (`c`), a Return To Bay it has no bay for, or the end of an attack order
 * (its victim gone) take the component off again, so it goes back to
 * protecting (standDown). The orders arrive as input records like every
 * escort order, so every peer stamps the same component on the same tick.
 */
function commandable(command: EscortCommandState | undefined,
    missionShip: MissionShip | undefined): boolean {
    return command !== undefined
        || (missionShip !== undefined && !missionShip.aux
            && !missionShip.untethered);
}

/**
 * Back to the escort's standing order once an order is done: Formation for
 * the player's own escorts, the mission's protector role (no component)
 * for a mission's escort (see "A MISSION'S ESCORT TAKES THE PLAYER'S
 * ORDERS").
 */
export function standDown(entity: Entity): void {
    if (entity.components.has(MissionShipComponent)) {
        entity.components.delete(EscortCommandComponent);
    } else {
        entity.components.set(EscortCommandComponent, { command: 'formation' });
    }
}

/** The escort's panel category, from its own (synced) hull data. */
export function escortCategoryOfEntity(entity: Entity): EscortCategory {
    return escortCategoryOf(entity.components.get(ShipDataComponent),
        entity.components.has(BayFighterComponent));
}

/**
 * The category an order in this input record is for: the one selector
 * whose 'start' edge rides in the record, else undefined (every category).
 * Only the edge counts — a selector held over from an earlier record (they
 * are never released) says nothing about this order. Two edges at once is
 * not something the panel sends; it is read as "every category" rather
 * than guessing which was meant.
 */
function orderedCategory(controlState: Map<string, unknown>):
    EscortCategory | undefined {
    const selected = ESCORT_CATEGORIES.filter(category =>
        controlState.get(ESCORT_CATEGORY_SELECTORS[category]) === 'start');
    return selected.length === 1 ? selected[0] : undefined;
}

const COMMAND_ACTIONS = ['attack', 'defend', 'formation', 'holdPosition',
    'returnToBay'] as const;
type CommandAction = typeof COMMAND_ACTIONS[number];

/**
 * Applies the player's escort-command keys to their direct escorts.
 * Runs on the commanding ship (the ShipControlEvent target).
 */
export const EscortCommandInputSystem = new System({
    name: 'EscortCommandInput',
    events: [ShipControlEvent],
    args: [ShipControlStateComponent, TargetComponent, UUID, GetEntity,
        EscortsQuery] as const,
    step(controlState, target, uuid, entity, escorts) {
        // The restrict-turrets toggle rides the same input path (see
        // EscortOrdersComponent's rationale in escort_command.ts).
        if (controlState.get('escortRestrictFire') === 'start') {
            const orders = entity.components.get(EscortOrdersComponent);
            entity.components.set(EscortOrdersComponent, {
                restrictTurretsToTarget: !(orders?.restrictTurretsToTarget
                    ?? false),
            });
        }

        let action: CommandAction | undefined;
        for (const candidate of COMMAND_ACTIONS) {
            if (controlState.get(candidate) === 'start') {
                action = candidate;
                break;
            }
        }
        if (!action) {
            return;
        }
        const category = orderedCategory(controlState);
        for (const [, escortEntity, , , , current, missionShip] of escorts) {
            if (!commandable(current, missionShip)) {
                continue; // An ordinary ship, or a mission's other ships.
            }
            // One shared definition of the parent link (escortParent),
            // rather than a second inline copy of the same chain that
            // could drift from it.
            if (escortParent(escortEntity) !== uuid) {
                continue; // Not a DIRECT escort of the commander.
            }
            if (category !== undefined
                && escortCategoryOfEntity(escortEntity) !== category) {
                continue;
            }
            // attack snapshots the player's current target as the victim.
            // With none it is an UNTARGETED attack (`f` with no target,
            // reference fnotarget): the escort goes after the owner's
            // hostiles one after another, and keeps formation while there
            // are none; the order stands (the panel reads Attack,
            // reference E-view). An escort already attacking keeps what it
            // is on (Matthew: "I don't think it changes their target if
            // they're already attacking stuff"; reference fnotarget keep:
            // no status line, so no order changed).
            if (action === 'attack' && target.target === undefined
                && current?.command === 'attack') {
                continue;
            }
            // `f` on the victim its attack order already names is the same
            // order, also after the order handed over at that victim's
            // disable: the escort stays on what it is doing (MEASURED,
            // reference "Repeated targeted f (refsound)": no line, no
            // voice, and escorts that had moved on to another hostile
            // stayed on it).
            if (action === 'attack' && target.target !== undefined
                && current !== undefined
                && attackNamedVictim(current) === target.target) {
                continue;
            }
            const state: EscortCommandState = action === 'attack'
                ? (target.target !== undefined
                    ? { command: 'attack', target: target.target }
                    : { command: 'attack', untargeted: true })
                : { command: action };
            if (missionShip !== undefined && (action === 'formation'
                || action === 'returnToBay')) {
                standDown(escortEntity); // Back to protecting the player.
                continue;
            }
            escortEntity.components.set(EscortCommandComponent, state);
        }
    },
    // #237 pin (shared: *): among the ShipControlEvent handlers, after
    // combat's target cycling.
    after: [ChooseTargetSystem],
});

/**
 * Whether a carrier escort on `command` is in a fight its wings should be
 * out for: an attack or defend order on a victim that is still in the
 * system and not exploding. A defend order's victim is the intruder
 * EscortCommandBehaviorSystem engaged (it clears `target` when there is
 * none, and drops a DISABLED one: defend is attack-until-disabled); an
 * attack order's is the player's pick, and the order outlives the
 * victim's disable, so a disabled attack victim still engages the wings
 * until it dies (MEASURED, reference "The escort carrier's `f` on an
 * intruder (the EC leftover), wave 48": the carrier and its fighters
 * destroyed the disabled disc within 5-13 s, twice). An UNTARGETED attack's
 * victim is the hostile it is engaging (command.target, kept by
 * EscortCommandBehaviorSystem as defend's is). Pure over synced
 * components.
 */
export function carrierEngaged(command: EscortCommandState,
    entities: { get(uuid: string): Entity | undefined }): boolean {
    if ((command.command !== 'attack' && command.command !== 'defend')
        || command.target === undefined) {
        return false;
    }
    const victim = entities.get(command.target);
    return !!victim && victim.components.has(MovementStateComponent)
        && (command.command === 'attack'
            || !victim.components.has(DisabledComponent))
        && !victim.components.has(ExplodingComponent);
}

/**
 * Carrier escorts mirror their own command to their wings (fighters
 * from THEIR bays) every tick: the indirect layer the player never
 * commands directly. Idempotent copy, so ordering within the tick
 * doesn't matter.
 *
 * A CARRIER ESCORT'S WINGS DOCK ON THEIR OWN when its fight is over
 * (MEASURED, reference "The escort carrier's `d` with an intruder, and
 * its fighters' return (EC leftover), wave 46": after `d` the stock Fed
 * Carrier's fighters chased the intruder, and once it was DISABLED two of
 * them flew back to the carrier and vanished into it within about 5-10 s,
 * with no `c`; the carrier kept formation). So while the carrier is not
 * engaged (carrierEngaged: no victim, or the victim disabled, exploding
 * or gone) its bay-launched wings are given 'returnToBay' instead of the
 * mirror, and EscortCommandBehaviorSystem flies them home to dock (each
 * refunding its round to the bay). After `f` the fight is over only when
 * the victim is dead: the attack order outlives the disable, and the
 * original's fighters fired on at the disabled disc until it was
 * destroyed (MEASURED, reference "The escort carrier's `f` on an intruder
 * (the EC leftover), wave 48"). GUESSES: the wings then dock as after `d`
 * (the docking itself was not caught: new traffic drew them on), and the
 * same for every order that is not a fight (formation, hold position).
 * A recall is final, as for an NPC carrier's wings: a wing already
 * flying home (ReturnComponent) is left alone even if the carrier fights
 * again, and the carrier launches afresh, one per reload. The player's
 * OWN bay fighters are not wings of a carrier escort and never come here
 * (the player ship has no EscortCommandComponent): they keep formation
 * until ordered home (reference R6).
 */
const EscortCommandEntitiesQuery = new Query(
    [UUID, GetEntity, EscortCommandComponent] as const,
    'EscortCommandEntities');

const EscortCommandPropagationSystem = new System({
    name: 'EscortCommandPropagation',
    args: [EscortCommandEntitiesQuery, Entities, SingletonComponent] as const,
    step(escorts, entities) {
        if (escorts.length < 2) {
            return;
        }
        // Group escort followers by one-hop parent in a single O(escorts) pass
        // instead of scanning all world entities once per escort (O(E * N)).
        let followersByParent: Map<string, [Entity, EscortCommandState][]> | undefined;
        for (const [uuid, entity, command] of escorts) {
            const parent = escortParent(entity);
            if (!parent || parent === uuid) {
                continue;
            }
            if (!followersByParent) {
                followersByParent = new Map();
            }
            let list = followersByParent.get(parent);
            if (!list) {
                list = [];
                followersByParent.set(parent, list);
            }
            list.push([entity, command]);
        }
        if (!followersByParent) {
            return;
        }
        for (const [uuid, , command] of escorts) {
            const followers = followersByParent.get(uuid);
            if (!followers) {
                continue;
            }
            const engaged = carrierEngaged(command, entities);
            for (const [other, otherCommand] of followers) {
                const bayWing = other.components.has(BayFighterComponent)
                    && other.components.has(ReturnWhenTargetRemovedComponent);
                if (bayWing && other.components.has(ReturnComponent)) {
                    // Already flying home to dock: a recall is final.
                    continue;
                }
                const desired: EscortCommandState = bayWing && !engaged
                    ? { command: 'returnToBay' } : command;
                if (otherCommand.command !== desired.command
                    || otherCommand.target !== desired.target
                    || otherCommand.untargeted !== desired.untargeted
                    || otherCommand.named !== desired.named) {
                    other.components.set(EscortCommandComponent,
                        { ...desired });
                }
            }
        }
    },
    // OrphanedBayFighterSystem and JumpRouteReconcileSystem are #237 pins
    // (shared: *): EscortCommandPlugin registers between BayPlugin and
    // JumpPlugin.
    after: [TimeSystem, OrphanedBayFighterSystem],
    before: [MovementSystem, JumpRouteReconcileSystem],
});

/**
 * NPC CARRIERS command their own wings: the NPC-side counterpart of
 * EscortCommandPropagationSystem.
 *
 * That system covers carriers that are themselves player ESCORTS (they
 * carry EscortCommandComponent and mirror their own command down). An
 * NPC warship has no command to mirror — its intent lives in
 * NpcComponent.mode plus TargetComponent — so without this its fighters
 * would launch into formation and sit there firing only their
 * formation turrets while the carrier fought.
 *
 * The rule is a MIRROR, not a one-shot order at launch, and that single
 * choice covers three of the four cases the feature needs:
 *
 *  - launch: the tick after a fighter appears it is already idle
 *    ('formation'), so it is ordered onto the carrier's victim;
 *  - re-engage: a fighter that killed its victim is reverted to
 *    'formation' by EscortCommandBehaviorSystem, and is re-ordered here
 *    on the next tick while the carrier is still fighting;
 *  - between victims (the carrier still in 'attack', its next victim
 *    not yet picked), the mirror writes 'formation' and the wings fall
 *    back into their slots;
 *  - recovery: once the carrier stops fighting altogether (any mode but
 *    'attack': patrol, travel, flee, depart...; a carrier whose brain
 *    has not chosen a mode yet counts as between victims), the mirror
 *    writes
 *    'returnToBay' and the wings fly home and dock, each refunding its
 *    round to the bay (bay_plugin's BayDockRangeSystem), so a carrier
 *    that fights again later launches them again. A recall is final:
 *    a wing already flying home is left alone even if the carrier turns
 *    back to the fight. (Unmeasured on the original, which the
 *    reference saw launch but not recover; docking is what NovaJS's
 *    bays already do for the player's fighters.)
 *
 * (The last case, carrier death or a carrier that jumps out before its
 * wings dock, is OrphanedBayFighterSystem in bay_plugin: this system
 * stops running the moment the carrier entity is gone.)
 *
 * DETERMINISM: the value written depends only on the carrier's own
 * synced state, never on iteration order, and the write is idempotent
 * (skipped when it would not change anything), so every peer converges
 * on the same commands regardless of entity-map order. It consumes no
 * randomness and no clock.
 *
 * PLAYER-LAUNCHED FIGHTERS ARE NEVER TOUCHED, structurally rather than
 * by convention: this system only visits entities with NpcComponent (a
 * player's ship has none), it bails on carriers that carry an escort
 * command of their own (a hired carrier escort — the propagation system
 * owns those), and it skips any wing marked PlayerEscortComponent,
 * which is stamped whenever the escort chain tops out at a player and
 * is never cleared.
 */
const NpcBayWingsQuery = new Query(
    [UUID, GetEntity, EscortCommandComponent, BayFighterComponent] as const,
    'NpcBayWings');

const NpcWingCommandSystem = new System({
    name: 'NpcWingCommand',
    args: [NpcBayWingsQuery, Entities, SingletonComponent] as const,
    step(bayWings, entities) {
        // Invert the O(NPCs * all_entities) scan: walk only launched bay
        // wings and look up each wing's one-hop carrier in O(1).
        for (const [wingUuid, wing, wingCommand] of bayWings) {
            if (wing.components.has(PlayerEscortComponent)
                || wing.components.has(ReturnComponent)) {
                continue;
            }
            const carrierUuid = escortParent(wing);
            if (!carrierUuid || carrierUuid === wingUuid) {
                continue;
            }
            const carrier = entities.get(carrierUuid);
            if (!carrier || carrier.components.has(EscortCommandComponent)) {
                continue;
            }
            const npc = carrier.components.get(NpcComponent);
            const target = carrier.components.get(TargetComponent);
            if (!npc || !target) {
                continue;
            }
            // Only a live victim counts: a stale uuid would leave the wings
            // chasing a ship that no longer exists. Between victims (still in
            // 'attack', the next one not yet picked) the wings hold formation;
            // once the carrier has moved on to something else (patrol,
            // travel, flee, depart...) they go home to the hangar. A carrier
            // with no mode yet (its brain has not thought) recalls nobody.
            const victim = npc.mode === 'attack' && target.target !== undefined
                && entities.has(target.target) ? target.target : undefined;
            const desired: EscortCommandState = victim !== undefined
                ? { command: 'attack', target: victim }
                : npc.mode === undefined || npc.mode === 'attack'
                    ? { command: 'formation' }
                    : { command: 'returnToBay' };
            if (wingCommand.command !== desired.command
                || wingCommand.target !== desired.target) {
                wing.components.set(EscortCommandComponent, { ...desired });
            }
        }
    },
    // The carrier's mode/target are settled by the NPC decision system
    // (which NpcSteeringSystem already runs after) before the wings are
    // told what to do; EscortCommandBehaviorSystem then executes the
    // commands later in the same tick (it lists this system in its
    // `after`).
    after: [TimeSystem, NpcSteeringSystem],
    before: [MovementSystem],
});

function lookupGovt(gameData: SimulationGameDataInterface,
    govt: { id: string } | undefined) {
    return govt ? gameData.data.Govt.getCached(govt.id) : undefined;
}

/**
 * Everything the escort's hostility question needs about its OWNER, read
 * once per tick in EscortCommandBehaviorSystem and handed to every
 * candidate test. The owner is the point of view: an escort has no
 * politics, no reputation and no grudges of its own — it fights whoever
 * its owner would call hostile.
 */
export interface EscortHostilityContext {
    /** The owner root's government (already staged; see lookupGovt). */
    rootGovt: ReturnType<typeof lookupGovt>;
    gameData: SimulationGameDataInterface;
    /** The owner root, when it is still in this system. */
    rootEntity?: Entity;
    /** The owner's legal records. */
    rootRecords?: LegalRecordsState;
    /** The law in force in this system: whose record makes a govt's
     * hunters hostile to a criminal owner (reference A14, local_law.ts). */
    law: LocalLaw;
    /** The SIMULATION clock, in milliseconds (TimeResource.time). */
    now: number;
    /** Entity lookup, for the own-flock tier (flock.ts's isInFlock). */
    getEntity: (uuid: string) => Entity | undefined;
}

/**
 * Whether `other` is iff-hostile toward the escort's owner root — THE SAME
 * ANSWER the target corners give that owner (hostility.ts's
 * `styleForTarget`), tier for tier, so a ship painted red by the HUD is a
 * ship the owner's escorts engage and a ship painted neutral is one they
 * leave alone:
 *
 *  - OWN FLOCK (tier 2): a ship inside the owner's own flock — a sibling
 *    escort, a bay fighter, anything transitively following them — is
 *    never a target, ahead of everything else, exactly as the corners
 *    paint it friendly ahead of everything else. Not reachable on the
 *    stock paths today (every way a ship joins the player's flock sheds
 *    its GovtComponent: makeNpcShip never sets one, convertToEscort
 *    deletes it, a bay fighter copies a carrier that hasn't got one, and a
 *    captured leader's wing is re-parented straight back OUT of the flock
 *    — see boarding_plugin's reassignCapturedWing), so this is a guard
 *    rather than a fix. It is here because the tier list below is a claim
 *    about agreeing with styleForTarget TIER FOR TIER, and a claim with a
 *    hole in it is worth less than the line of code that closes it; a
 *    plug-in that hands an escort a government would otherwise have the
 *    owner's own wing shooting each other while the HUD painted them all
 *    friendly.
 *  - BOUGHT OFF (tier 2b): a ship the OWNER bribed to leave them alone
 *    (beg for mercy; NpcComponent.pacifiedFrom) is not
 *    hostile to their escorts either, ahead of everything else. Without
 *    this a defending escort — or an opportunistic turret on a formation
 *    one — kept shooting the pirate the player had just paid off, which
 *    voids the reprieve the moment the damage lands (NpcDecisionSystem
 *    drops pacifiedFrom when the briber hurts it) and restarts the fight
 *    the money had ended. Exactly the failure the point-defense prey
 *    filter was fixed for.
 *  - POLITICS (tier 4): hostility.ts's onSightDisposition over the
 *    owner's govt and legal records, with the owner's ränk 0x0100
 *    suppression set folded in the way the corners fold it (the baked
 *    synced component; the sim cannot read ränk data — see
 *    rank_logic.ts). Hostile means the ship would attack the owner ON
 *    SIGHT — an ARMED warship or interceptor of a govt hostile to them —
 *    so a trader of a hostile govt is left alone until it actually
 *    attacks, as reference Q2c's protecting escort left the always-attacks
 *    govt's traders alone, and so is an unarmed warship (reference
 *    "Unarmed on-sight hostiles (unarmed)": an untargeted `f` sent the
 *    escorts after its armed twin only).
 *  - POSTURE (tier 3a): currently attacking the root or the escort itself.
 *    Two ways a ship can be flying an attack: an NPC brain in mode
 *    'attack' (or the legacy dev-enemy ShootAllWeapons marker), and — for
 *    a RIVAL'S ESCORT, which flies on its own owner's escort command and
 *    never on an NpcComponent mode — an EscortCommandComponent of
 *    'attack' or 'defend'. The corners have counted that second reading
 *    since "when an escort is attacking another player (due to 'f' or due
 *    to defending), it should be IFF hostile from that player's
 *    perspective"; without it here, an escort ordered onto us painted red
 *    on the HUD while our own defend/formation brains ignored it until its
 *    first shot landed and tier 3b caught up. Gated on the same target
 *    test as the rest of the posture tier — an escort defending a leader
 *    somewhere else, with no target or another target, is not attacking
 *    US.
 *  - FIGHTING BACK (tier 3c): attacking a ship of the owner's flock that
 *    shot it first (hostility.ts's isFightingPlayerFlock) — a trader one
 *    of the owner's escorts provoked records that escort, not the owner,
 *    as its aggressor (reference "A trader shot by the player's escort,
 *    wave 12").
 *  - SWORN (tier 3): a mïsn ShipBehav 0 special ship of the owner's
 *    mission ("will always attack the player"; swornFoeOf), whoever it is
 *    fighting right now.
 *  - RECENT AGGRESSION (tier 3b): it shot the OWNER, or locked a guided
 *    missile on them, inside the aggression window. This is the tier that
 *    reaches another PLAYER's ship, which has neither a government nor an
 *    NPC brain: without it, 'defend' would stand and watch a rival player
 *    empty their guns into its owner because the attacker's
 *    TargetComponent had already moved on.
 *
 * Pure over synced state and the simulation clock, so every peer agrees.
 *
 * EXPORTED FOR ONE REASON: escort_hostility_agreement_test.ts drives this
 * and `styleForTarget` over the same matrix of states and asserts they
 * agree, which is the only way the tier-for-tier claim above stays true as
 * either side gains a tier. Nothing else outside this module should call
 * it — the escort brains hand it the context they build per tick.
 */
export function isHostileTo(other: Entity, otherUuid: string, rootUuid: string,
    escortUuid: string, ctx: EscortHostilityContext): boolean {
    // The owner's own ships are the owner's, whatever their politics —
    // the corners' tier 2, ahead of everything.
    if (isInFlock(otherUuid, rootUuid, ctx.getEntity)) {
        return false;
    }
    // Bought off by the owner: not a target, whatever the politics say.
    if (isPacifiedToward(other.components.get(NpcComponent), rootUuid)) {
        return false;
    }
    const otherGovt =
        lookupGovt(ctx.gameData, other.components.get(GovtComponent));
    const disposition = onSightDisposition(otherUuid, other, otherGovt,
        ctx.rootGovt, ctx.rootRecords, ctx.law,
        ranksSuppressAggression(ctx.rootEntity?.components
            .get(AggressionSuppressGovtsComponent), otherGovt?.id),
        ctx.getEntity, contrabandDetectedBy(ctx.rootEntity));
    if (disposition === 'hostile') {
        return true;
    }
    const theirTarget = other.components.get(TargetComponent)?.target;
    // A rival's escort flies on ITS owner's escort command, not on an
    // NpcComponent mode, so 'attack'/'defend' is that ship's attack
    // posture — the same reading the corners take (hostility.ts's
    // `escortEngaging`), under the same target gate.
    const theirCommand = other.components
        .get(EscortCommandComponent)?.command;
    const attackingUs = (theirTarget === rootUuid
        || theirTarget === escortUuid)
        && (other.components.get(NpcComponent)?.mode === 'attack'
            || theirCommand === 'attack' || theirCommand === 'defend'
            || other.components.has(ShootAllWeaponsComponent));
    return attackingUs
        || isFightingPlayerFlock(other, rootUuid, ctx.getEntity)
        // A mïsn ShipBehav 0 special ship sworn to attack the owner
        // (swornFoeOf): the corners' tier 3 reads it red throughout.
        || swornFoeOf(other.components.get(MissionShipComponent))
            === rootUuid
        || isRecentAggressor(
            ctx.rootEntity?.components.get(AggressionComponent),
            otherUuid, ctx.now);
}

const HostileCandidatesQuery = new Query(
    [UUID, GetEntity, MovementStateComponent, ShipComponent] as const);

/**
 * The nearest ship iff-hostile to the escort's owner ({@link isHostileTo})
 * within `radius` of the escort (every distance when it is undefined),
 * skipping the escort itself, its owner, and disabled or exploding ships
 * (no longer threats, and never "the nearest hostile" on the HUD either).
 * The scan 'defend' watches its bubble with, and an untargeted attack order
 * picks its next victim with.
 */
function nearestHostile(
    candidates: Iterable<readonly [string, Entity, MovementState, unknown]>,
    position: Position, uuid: string, root: string | undefined,
    hostility: EscortHostilityContext, radius?: number): string | undefined {
    const nearby: Array<readonly [string, number]> = [];
    for (const [otherUuid, other, otherMovement] of candidates) {
        if (otherUuid === uuid || otherUuid === root
            || other.components.has(DisabledComponent)
            || other.components.has(ExplodingComponent)) {
            continue;
        }
        const distanceSquared = otherMovement.position.subtract(position)
            .lengthSquared;
        if (radius !== undefined && distanceSquared > radius * radius) {
            continue;
        }
        if (isHostileTo(other, otherUuid, root ?? uuid, uuid, hostility)) {
            nearby.push([otherUuid, distanceSquared]);
        }
    }
    return chooseNearest(nearby);
}

/**
 * ============================================================================
 * UNTARGETED ATTACK: `f` with nothing targeted
 * ============================================================================
 *
 * Matthew (2026-11-29): "`F` without a target selected should tell escorts
 * to generally go attack things that are iff hostile to the player."
 * The order is still Attack (status line "... will attack.", STR# 2002
 * 153, and the panel's word), an 'attack' command flagged `untargeted`;
 * the hostile being engaged rides in its `target`, as defend's intruder
 * does, so everything that reads "an attack on a live victim" (formation
 * station-keeping, the escort cloak, the AI afterburner, a carrier's
 * wings, an orphaned fighter) reads it the same way:
 *
 *  - an escort keeps the victim it is on while that ship is in the system,
 *    not exploding, not disabled and still hostile;
 *  - otherwise it takes the next one: {@link nearestHostile} over the whole
 *    system, the owner's iff-hostile ships ({@link isHostileTo}: the HUD's
 *    red corners), never a disabled one. GUESS: the nearest to the escort;
 *    the original's first pick between two attackers on screen was the
 *    farther one 4 times in 7, the nearer 3, and changed between
 *    identical runs, so its rule is not the distance (reference
 *    fnotarget);
 *  - a victim it DISABLED is finished only when no other hostile is left
 *    (reference fnotarget keepctl: on to the next hostile at the disable;
 *    EC wave 48: alone, the disabled ship was destroyed); one it left is
 *    not gone back to (GUESS: keepctl's disabled red was destroyed with
 *    the escorts away at the yellow, by fire not identified);
 *  - with none it holds formation, its turrets on the formation rule, and
 *    the order stands (the panel still reads Attack): a hostile that turns
 *    up later is attacked then.
 *
 * A TARGETED attack (`f` on the player's pick) turns into this once its
 * victim is disabled or gone (the attack branch of
 * EscortCommandBehaviorSystem).
 *
 * Pure over synced state; no PRNG, no clock.
 */
function generalAttackVictim(current: string | undefined,
    entities: { get(uuid: string): Entity | undefined },
    candidates: Iterable<readonly [string, Entity, MovementState, unknown]>,
    position: Position, uuid: string, root: string | undefined,
    hostility: EscortHostilityContext): string | undefined {
    const engaged = current === undefined || current === root
        || current === uuid ? undefined : entities.get(current);
    const engagedLive = !!engaged
        && engaged.components.has(MovementStateComponent)
        && !engaged.components.has(ExplodingComponent);
    if (engagedLive && !engaged!.components.has(DisabledComponent)
        && isHostileTo(engaged!, current!, root ?? uuid, uuid, hostility)) {
        return current;
    }
    // The disabled victim it is on is finished only when there is nobody
    // else.
    return nearestHostile(candidates, position, uuid, root, hostility)
        ?? (engagedLive && engaged!.components.has(DisabledComponent)
            ? current : undefined);
}

/**
 * An escort's flight on its victim (attack and defend engagements): ATTACK
 * RUNS straight through it.
 *
 * MEASURED, reference "Unarmed escorts and the attack order (unarmedesc)"
 * (seven runs, every escort kind, armed or not, any InherentAI, the victim
 * armed or unarmed, hostile or neutral, targeted or not, and `d`): every
 * escort flew at the victim at top speed, straight THROUGH it, on out past
 * it, turned, and came back through on the same line, for as long as the
 * order stood; none ever parked beside it. The kit escorts (Speed / Accel
 * 600, Turn 60: 262 px/s, ~100 px/s², 180°/s) on an anchored disc passed
 * within ~15 px of it every ~7.2 s and went out ~585-625 px past it each
 * way; frame by frame (tarmed_a, 21-25 s) a pass was a straight coast
 * for 0.9-1.0 s, while the nose came round (π / turn rate), then a
 * straight burn back that stopped it ~3.4 s after the pass and flew it
 * back through. That is the escort burning only once its nose is (nearly)
 * round: no curl, no stand-off.
 *
 * So an inertial escort flies steerBuzz's buzz at the victim: its velocity
 * steered onto the line to it at its EFFECTIVE top speed (an AI
 * afterburner's included: npc_afterburner.ts raises maxVelocity), and the
 * burn only within ESCORT_RUN_THRUST_TOLERANCE of the heading it wants.
 * The run's length comes out of the hull alone: about speed × π / turn
 * rate of coast plus speed² / (2 × acceleration) of braking past the
 * victim (escort_attack_runs_test.ts: the kit hull ~585 px out, a pass
 * every ~6.85 s). A slow, huge hull (the stock Leviathan: 45 px/s,
 * 9 px/s², 30°/s) makes long, slow runs: before this it held a 250 px
 * standoff and, with its victim already that close, only ever got a
 * moment's burn at the edge of it and crept about at a few px/s (Matthew,
 * 2026-12-03: "escorts with no weapons just do nothing when you tell them
 * to attack another ship ... leviathan").
 *
 * An INERTIALESS escort (`inertialess`: its effective physics) cannot
 * coast: released thrust keeps its speed and the nose on the victim takes
 * it straight in, so it flew through its victim at top speed and orbited
 * it for good. It closes to the standoff with the speed it can brake and
 * turn from, then matches the victim's velocity there, nose (and guns) on
 * it (steerInertialessTo): it holds its range rather than circling. A
 * SUICIDE ship (the Intelligent EMP Torpedo) closes on the victim itself
 * instead: stopping at its warhead's reach it would only creep up on the
 * edge of it and never fire. GUESS: the original's inertialess escorts
 * were not measured (the unarmedesc escorts were all inertial).
 */
function steerAttack(movement: MovementState, target: MovementState,
    weapons: Iterable<readonly [string, WeaponState]>, delta_s: number,
    physics: ShipPhysics, movementPhysics?: MovementPhysics) {
    const inertialess = inertialessPhysics(movementPhysics, physics);
    if (inertialess) {
        const toTarget = target.position.subtract(movement.position);
        const suicide = shortestSuicideReachOfStates(weapons) !== undefined;
        steerInertialessTo(movement,
            Position.fromVectorLike(target.position), inertialess, delta_s, {
                goalVelocity: Vector.fromVectorLike(target.velocity),
                standoff: suicide ? 0 : attackStandoff(weapons),
                heading: toTarget.angle,
            });
        return;
    }
    steerBuzz(movement, {
        acceleration: movementPhysics?.acceleration ?? physics.acceleration,
        turnRate: physics.turnRate,
        speed: movementPhysics?.maxVelocity ?? physics.speed,
    }, Position.fromVectorLike(target.position),
        ESCORT_RUN_THRUST_TOLERANCE);
}

/**
 * How close this escort flies to the ship it is attacking.
 *
 * Ordinarily ESCORT_ATTACK_STANDOFF — a comfortable gunnery range that
 * keeps escorts out of each other's way. A ship carrying a SUICIDE
 * weapon (wëap AmmoType -999) is a different animal: its one shot has a
 * fixed, usually very short reach, and holding station outside that
 * reach means it can never use the only thing it is for. Such a ship
 * closes to the reach of its shortest-ranged suicide weapon instead —
 * which for the Intelligent EMP Torpedo plug-in is what turns a drone
 * that orbits at 250px into one that flies into its victim and detonates.
 *
 * Never LONGER than the ordinary standoff: a suicide weapon that
 * outranges it (a long beam, say) changes nothing about how the ship
 * flies.
 */
function attackStandoff(weapons: Iterable<readonly [string, WeaponState]>): number {
    // From the SYNCED weapon states, never from getCached: the reach was
    // copied out of the weapon data when the states derived (outfit_plugin
    // deriveWeaponsState), so every peer steers by the same number
    // whatever its cache holds (review r13 MEDIUM).
    const reach = shortestSuicideReachOfStates(weapons);
    return reach === undefined
        ? ESCORT_ATTACK_STANDOFF
        : Math.min(ESCORT_ATTACK_STANDOFF, reach);
}

/**
 * holdPosition steering: come to rest relative to the system. Fast:
 * retro turn-and-burn. Slow: RCS-style direct damping (budgeted like
 * formation RCS), so the last few px/s bleed off without the ship
 * spinning around. No anchor: if weapon hits knock the ship around, it
 * stops again WHERE IT IS (per the spec, it does not fly back to the
 * original hold point, and it does not return fire).
 *
 * An INERTIALESS escort (`inertialess`) just throttles to a stop, heading
 * held: the retrograde burn would fly it the other way at the same speed
 * and the damping is undone by its integrator.
 */
function steerHold(movement: MovementState, acceleration: number,
    delta_s: number, inertialess?: SteeringPhysics) {
    if (inertialess) {
        brakeInertialess(movement, inertialess.acceleration, delta_s);
        return;
    }
    const speed = movement.velocity.length;
    movement.turnTo = null;
    if (speed <= HOLD_STOPPED_SPEED) {
        movement.turnBack = false;
        movement.accelerating = 0;
        const budget = acceleration * RCS_ACCEL_FRACTION * delta_s;
        movement.velocity = speed <= budget
            ? new Vector(0, 0)
            : Vector.fromVectorLike(movement.velocity)
                .normalize(speed - budget);
        return;
    }
    movement.turnBack = true;
    movement.accelerating = 0;
    const reverse = movement.velocity.angle.add(Math.PI);
    if (Math.abs(movement.rotation.distanceTo(reverse).angle) < 0.4) {
        movement.accelerating = 1;
    }
}

/** π/4: half-angle of the front quadrant (see frontQuadrant reading). */
const FRONT_QUADRANT_HALF_ANGLE = Math.PI / 4;

/**
 * Whether `target` lies in the ship's FRONT QUADRANT: within ±45° of
 * the ship's facing — the 90° cone centered on its heading. This is
 * the same reading fire_weapon_plugin's getQuadrant uses to aim
 * frontQuadrant-guidance weapons (and the natural reading of the
 * original game's front-quadrant turrets, which can only track targets
 * ahead of the ship).
 */
export function inFrontQuadrant(movement: MovementState,
    targetPosition: { x: number, y: number }): boolean {
    // The shortest way round the toroidal system, as inRearQuadrant's
    // Position arithmetic measures it.
    const toTarget = new Vector(
        wrapNearestDelta(targetPosition.x - movement.position.x),
        wrapNearestDelta(targetPosition.y - movement.position.y));
    if (toTarget.lengthSquared < 1e-12) {
        return true;
    }
    const misalignment = Angle.fromAngleLike(movement.rotation)
        .distanceTo(toTarget.angle).angle;
    return Math.abs(misalignment) < FRONT_QUADRANT_HALF_ANGLE;
}

/**
 * Whether `target` lies in the ship's REAR QUADRANT: within ±45° of the
 * ship's TAIL — the mirror of {@link inFrontQuadrant}. Read through
 * blind_spots.ts's getQuadrant, the very partition fire_weapon_plugin
 * aims rearQuadrant-guidance weapons by, so a victim chosen here is one
 * the turret will aim at rather than fire straight back past (a shot it
 * fires with no target in its quadrant). A ship sitting exactly on the
 * escort is not in it.
 */
export function inRearQuadrant(movement: MovementState,
    targetPosition: { x: number, y: number }): boolean {
    const target = new Position(targetPosition.x, targetPosition.y);
    if (target.subtract(movement.position).lengthSquared < 1e-12) {
        return false;
    }
    return getQuadrant(Position.fromVectorLike(movement.position),
        Angle.fromAngleLike(movement.rotation), target) === 'rearQuadrant';
}

/**
 * The reach of a quadrant turret's shots (front or rear): projectile
 * speed times lifetime (the same math point-defense range uses).
 */
export function quadrantWeaponRange(
    weapon: ProjectileWeaponData): number {
    return weapon.physics.speed * weapon.shotDuration / 1000;
}

/**
 * Which of an escort's weapons fire on their own while it holds its
 * formation slot (see the formation branch of EscortCommandBehaviorSystem),
 * or undefined for one that holds fire there:
 *
 *  - 'full': a FULL turret — wëap guidance 4 "turreted, unguided" and
 *    guidance 3, the turreted beam. Measured on the original
 *    (docs/reference_experiments.md, "E-fight", wave 3): two escorts
 *    with guidance-4 guns stayed in their slots for 95 s while raiders
 *    made passes at the player, and fired bolts from the slot at raiders
 *    200+ px away. Guidance 3 was not measured; it is the beam form of
 *    the same 360° turret, so it is read the same way (the doc's own
 *    proposal).
 *  - 'frontQuadrant': guidance 7, which fires only at a ship in the
 *    escort's front quadrant (inFrontQuadrant). Unmeasured; kept by
 *    symmetry with the rear-quadrant measurement below.
 *  - 'rearQuadrant': guidance 8, which fires only at a ship in the
 *    escort's rear quadrant (inRearQuadrant). Measured on the original
 *    ("E-fight wave 5"): two escorts carrying only rear-quadrant turrets
 *    held their slots (36-39 px all run) and fired at raiders that had
 *    passed through the formation and out behind it, taking a raider's
 *    shield to 74%.
 *
 * Everything else holds fire in formation. Fixed guns (and guided or
 * rocket launchers) because firing them would mean turning the ship off
 * its slot heading: measured in E-fight wave 5, escorts with only fixed
 * guns never fired from the slot in 100 s (the raiders kept 98-100%
 * shield while crossing in front of them) and never turned to bring the
 * guns to bear. Bays never fire on their own (a carrier escort launches
 * only while engaging: fireAt in EscortCommandBehaviorSystem). Point defense has its own
 * system.
 */
export type FormationTurretKind = 'full' | 'frontQuadrant' | 'rearQuadrant';

export function formationTurretKind(weapon: WeaponData | undefined)
    : FormationTurretKind | undefined {
    switch (weapon?.type) {
        case 'ProjectileWeaponData':
            return weapon.guidance === 'turret' ? 'full'
                : weapon.guidance === 'frontQuadrant' ? 'frontQuadrant'
                    : weapon.guidance === 'rearQuadrant' ? 'rearQuadrant'
                        : undefined;
        case 'BeamWeaponData':
            return weapon.guidance === 'beamTurret' ? 'full' : undefined;
        default:
            return undefined;
    }
}

/**
 * ============================================================================
 * A bay fighter out of ammo flies home and docks (shïp Flags2 0x0080)
 * ============================================================================
 *
 * EVN Bible, shïp Flags2 0x0080: "AI ships of this type will run away/dock
 * if out of ammo for all ammo-using weapons". For a bay fighter the "dock"
 * is its carrier's hangar: a fighter of such a hull whose ammo-using
 * weapons are all spent (npc_out_of_ammo.ts's outOfAmmo) is given
 * 'returnToBay', and EscortCommandBehaviorSystem flies it home to dock
 * (ReturnAI, BayDockRangeSystem), refunding its round to the bay. The
 * carrier relaunches it as a fresh hull with its stock loadout (bay_plugin:
 * docking replenishes), no sooner than the bay's reload after the dock
 * (MEASURED for the player's bay, bayammo backlog follow-up), while it
 * still fights. GUESS for an NPC carrier: the follow-up never saw one
 * relaunch a fighter that came home dry (anchored, Speed-2 and traffic
 * carriers alike, 3-5 minutes each), so NovaJS's NPC carriers relaunching
 * one a reload after the dock is still open.
 *
 * MEASURED (reference "Bay fighters out of ammo (bayammo)"): the stock Fed
 * Anaconda (2 Light Blasters, 6 IR missiles) turned for its NPC carrier at
 * its sixth missile and docked; the player's two came home with their
 * target still alive and no order, and came back out with missiles again
 * though the player carried none (the free refill); with 30 rockets added
 * it went home only when those were spent too; without the flag it never
 * did. (Its "a fighting NPC carrier relaunched it, full, again and again"
 * did not hold up: the backlog follow-up's radar reading shows each of
 * those sorties came from a carrier newly arrived by jump.)
 *
 * Every launched fighter of such a hull, whoever's carrier launched it:
 * an NPC carrier's wings (NpcWingCommandSystem's mirror skips a wing
 * already flying home, so the recall sticks), a carrier escort's wings
 * (EscortCommandPropagationSystem, the same), and the player's own
 * fighters. The recall is re-applied every tick while the fighter is dry,
 * so an order given to a dry fighter on its way home (the player's `f`)
 * does not turn it back into the fight. Orphans (no EscortCommand: their
 * carrier is dead, OrphanedBayFighterSystem) are ordinary NPCs and fall
 * under npc_decision.ts's own out-of-ammo rule instead.
 *
 * Runs after the two mirrors and before the behavior system, so a dry
 * wing's mirrored order never reaches the steering. Synced state and the
 * staged weapon / outfit caches only; no PRNG, no clock; the write is
 * idempotent.
 */
export const OutOfAmmoFighterSystem = new System({
    name: 'OutOfAmmoFighter',
    args: [BayFighterComponent, EscortCommandComponent, ShipDataComponent,
        WeaponsStateComponent, Optional(OutfitsStateComponent),
        SimulationGameDataResource, GetEntity] as const,
    step(_bayFighter, command, shipData, weapons, outfits, gameData,
        entity) {
        if (command.command === 'returnToBay'
            || !shipData.aiFlags.runsAwayWhenOutOfAmmo
            || !entity.components.has(ReturnWhenTargetRemovedComponent)) {
            return;
        }
        if (!outOfAmmo(weapons, outfits,
            id => gameData.data.Weapon.getCached(id),
            id => gameData.data.Outfit.getCached(id))) {
            return;
        }
        entity.components.set(EscortCommandComponent,
            { command: 'returnToBay' });
    },
    after: [TimeSystem, EscortCommandPropagationSystem,
        NpcWingCommandSystem],
    before: [MovementSystem],
});

/**
 * ============================================================================
 * A newer order replaces "return to ship"
 * ============================================================================
 *
 * The returnToBay order flies a bay fighter home by taking it off its
 * formation station and stamping the docking flow (startReturnHome:
 * ReturnComponent, which ReturnAI steers by, and the scoop-up plumbing).
 * Those used to outlive the order: a later `c` set the command to
 * 'formation' but left the fighter with no station and ReturnAI still
 * flying it home, and an `f` or `d` fought only until its victim was gone,
 * when the order fell back to 'formation' and the fighter carried on home.
 * Matthew's playtest (2026-11-29): "If the escort has ever been commanded
 * 'return to ship', when told to 'return to formation', it will 'return
 * to ship'. This includes if other commands, like 'fight' or 'defend',
 * were interspersed."
 *
 * So the docking flow lasts exactly as long as the order: a fighter on
 * its way home whose command is no longer 'returnToBay' drops the flow
 * (cancelReturnHome) and is put back on a formation station on the ship
 * it was flying home to (fighterHome: its carrier), at the next free slot
 * (its old one was given up when it left). The order then means what it
 * says: formation keeps the slot, attack and defend fight and come back
 * to the slot after.
 *
 * NOT MEASURABLE on the original: its player cannot order his own
 * fighters home at all (no panel row or key; `c` keeps them out in
 * formation, reference "Escort order status lines (escortorders)"
 * finding 5); returnToBay is NovaJS's own Alt+C. So this follows the
 * report, not a measurement.
 *
 * WHAT STILL GOES HOME regardless of a newer order, because nothing
 * rewrites the command of a fighter already on its way:
 *  - a dry fighter of a 0x0080 hull: OutOfAmmoFighterSystem (MEASURED,
 *    bayammo) re-orders it home every tick, before this system runs, so a
 *    `c` or `f` never turns it back;
 *  - a carrier escort's wings recalled when its fight ended (MEASURED,
 *    reference EC wave 46): the player never commands those directly, and
 *    EscortCommandPropagationSystem leaves a wing on its way home alone
 *    ("a recall is final");
 *  - an NPC carrier's recalled wings (NpcWingCommandSystem, the same).
 *
 * DETERMINISM: one pass per tick on the singleton, in uuid order, for the
 * same reason as EscortReattachSystem: nextFormationSlot takes a max over
 * the live formations and each cancel writes one, so two fighters turned
 * back on the same tick would otherwise get their slots in entity-map
 * order. Synced components only; no PRNG, no clock.
 */
const ReturningEscortsQuery = new Query(
    [UUID, GetEntity, EscortCommandComponent, ReturnComponent] as const,
    'ReturningEscorts');

export const ReturnHomeSupersededSystem = new System({
    name: 'ReturnHomeSuperseded',
    args: [ReturningEscortsQuery, Entities, SingletonComponent] as const,
    step(returning, entities) {
        const superseded = returning
            .filter(([, , command]) => command.command !== 'returnToBay')
            .sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
        for (const [uuid, entity] of superseded) {
            const leader = fighterHome(entity, entities)
                ?? escortParent(entity);
            cancelReturnHome(entity);
            if (leader === undefined || leader === uuid
                || entity.components.has(FormationComponent)) {
                continue;
            }
            entity.components.set(FormationComponent, {
                leader,
                slot: nextFormationSlot(formationsIn(entities), leader),
            });
        }
    },
    after: [TimeSystem, OutOfAmmoFighterSystem],
    before: [MovementSystem],
});

/**
 * Executes each escort's current command every tick: steering, firing,
 * command completion, and the formation-time turret rule
 * ({@link formationTurretKind}). Formation STATION-KEEPING itself stays in FormationSystem
 * (which yields to this system for non-formation commands).
 */
export const EscortCommandBehaviorSystem = new System({
    name: 'EscortCommandBehavior',
    args: [EscortCommandComponent, MovementStateComponent,
        ShipPhysicsComponent, WeaponsStateComponent, TargetComponent,
        UUID, GetEntity, Entities, HostileCandidatesQuery, TimeResource,
        SimulationGameDataResource, Optional(EscortLandingComponent),
        Optional(JumpComponent), Optional(DisabledComponent),
        Optional(SystemIdResource), Optional(MovementPhysicsComponent)] as const,
    step(command, movement, physics, weapons, target, uuid, entity,
        entities, candidates, time, gameData, landing, jump, disabled,
        systemId, movementPhysics) {
        if (disabled) {
            // A hulk drifts and does not shoot. Same reasoning as the jump
            // bail below and as FormationSystem's disabled bail: steerHold
            // nudges velocity DIRECTLY, so DisabledMovementSystem running
            // afterwards cannot undo it, and the latched `firing` flags
            // have to be cleared on the way out.
            for (const [, weapon] of weapons) {
                weapon.firing = false;
            }
            return;
        }
        if (landing) {
            // Following the player down to a planet: EscortLandingSystem
            // owns the steering, and an escort on final approach holds
            // its fire.
            for (const [, weapon] of weapons) {
                weapon.firing = false;
            }
            return;
        }
        if (jump) {
            // Warping out with the player (player_escort_plugin):
            // JumpSequenceSystem owns the steering until the ship leaves,
            // and a ship spinning up its hyperdrive holds its fire. Bailing
            // rather than relying on JumpSequenceSystem to overwrite the
            // steering afterwards, for two reasons: an ordered escort's
            // `firing` flags are latched state this system rewrites every
            // tick (an early return without this would freeze them on),
            // and steerHold nudges velocity directly, which no later
            // override erases.
            for (const [, weapon] of weapons) {
                weapon.firing = false;
            }
            return;
        }
        const ceaseFire = () => {
            for (const [, weapon] of weapons) {
                weapon.firing = false;
            }
        };
        const fireAt = (victim: string) => {
            const victimEntity = entities.get(victim);
            const victimMovement = victimEntity?.components
                .get(MovementStateComponent);
            const distanceSquared = victimMovement === undefined
                ? Infinity
                : victimMovement.position.subtract(movement.position)
                    .lengthSquared;
            const inRange =
                distanceSquared <= ESCORT_FIRE_RANGE * ESCORT_FIRE_RANGE;
            for (const [id, weapon] of weapons) {
                const weaponData = gameData.data.Weapon.getCached(id);
                if (weaponData == null) {
                    continue;
                }
                // BAYS INCLUDED: a carrier escort ENGAGING (an attack
                // order on a live victim, or defend with an intruder)
                // launches its fighters, one per reload while the victim
                // is within ESCORT_FIRE_RANGE, exactly as an NPC carrier
                // in 'attack' does (npc_fire_control's BAYS INCLUDED:
                // the magazine bounds the total, the reload paces it).
                // Its wings take its order through
                // EscortCommandPropagationSystem. This used to `continue`
                // past every bay, and NpcFireControlSystem bails on a
                // commanded escort, so nothing ever pulled a hired or
                // captured carrier's bay trigger: Matthew's "escorts
                // never launch their fighters" (2026-11-26). Unmeasured
                // on the original for an escort; GUESS, the reading most
                // consistent with what is measured: the stock Fed
                // Carrier launches at the ship it fights (B wave 5), the
                // player's own fighters fight only when ordered (R6), and
                // only a mission protector keeps its bays shut (Q4; such
                // ships run the NPC AI and never get here). In formation
                // (below) the hangar stays shut. An attack order's
                // DISABLED victim keeps it open: the order outlives the
                // disable, wings included, until the victim dies
                // (reference EC wave 48; carrierEngaged). A defend order
                // never gets here with a disabled one.
                weapon.target = victim;
                // The flat ESCORT_FIRE_RANGE is fine for a weapon whose
                // wasted shot costs a round of ammo. A SUICIDE weapon
                // (wëap AmmoType -999) spends the ship, so it is held
                // until the shot can actually connect — see
                // weapon_range.ts.
                weapon.firing = inRange
                    && suicideWeaponInReachState(weapon, distanceSquared);
            }
        };
        const root = escortParent(entity);
        const rootEntity = root ? entities.get(root) : undefined;
        const rootGovt = lookupGovt(gameData,
            rootEntity?.components.get(GovtComponent));
        // The owner's legal records: govts hostile to a criminal owner
        // (by the law of THIS system) are hostile to the escort's
        // defend/patrol brain too.
        const rootRecords =
            rootEntity?.components.get(LegalRecordsComponent);
        const hostility: EscortHostilityContext = {
            rootGovt, gameData, rootEntity, rootRecords,
            law: localLawIn(gameData, systemId), now: time.time,
            getEntity: (id: string) => entities.get(id),
        };

        switch (command.command) {
            case 'attack': {
                if (!command.untargeted && command.target !== undefined) {
                    // The player's pick (`f` with a target). Fought while
                    // it is up; once it is DISABLED the escorts go on to
                    // the owner's other hostiles if there are any, and
                    // finish it only when there are none; once it is gone
                    // the order goes on as an untargeted attack (UNTARGETED
                    // ATTACK, above generalAttackVictim). MEASURED,
                    // reference "Untargeted attack order (fnotarget)"
                    // keepctl: the escorts left the red disc the moment it
                    // read "Disabled" for the armed yellow one, which they
                    // destroyed too, the panel still reading Attack; and
                    // "The escort carrier's `f` on an intruder (the EC
                    // leftover), wave 48": alone, a disabled victim was
                    // destroyed within 5-13 s.
                    const victim = entities.get(command.target);
                    const victimMovement = victim?.components
                        .get(MovementStateComponent);
                    const alive = !!victim && !!victimMovement
                        && !victim.components.has(ExplodingComponent);
                    if (alive && !victim!.components.has(DisabledComponent)) {
                        target.target = command.target;
                        steerAttack(movement, victimMovement!, weapons,
                            time.delta_s, physics, movementPhysics);
                        fireAt(command.target);
                        return;
                    }
                    if (!alive && entity.components.has(MissionShipComponent)) {
                        // A mission's escort goes back to protecting the
                        // player (its NPC brain fights the player's
                        // attackers anyway).
                        standDown(entity);
                        target.target = undefined;
                        ceaseFire();
                        return;
                    }
                    command.untargeted = true;
                    if (!alive) {
                        command.target = undefined;
                    } else {
                        // Still the victim this order names: `f` on it
                        // again is the same order (attackNamedVictim).
                        command.named = command.target;
                    }
                }
                // `f` with nothing targeted (or a target disabled or gone,
                // above): go after the owner's iff-hostile ships one after
                // another (UNTARGETED ATTACK, above generalAttackVictim),
                // the one engaged kept in command.target as defend keeps
                // its intruder. With none left, hold formation
                // (FormationSystem's), turrets as in formation below; the
                // order stands.
                const victimUuid = generalAttackVictim(command.target,
                    entities, candidates, movement.position, uuid, root,
                    hostility);
                const victimMovement = victimUuid === undefined
                    ? undefined : entities.get(victimUuid)?.components
                        .get(MovementStateComponent);
                if (victimUuid === undefined || !victimMovement) {
                    command.target = undefined;
                    target.target = undefined;
                    break;
                }
                command.target = victimUuid;
                command.untargeted = true;
                target.target = victimUuid;
                steerAttack(movement, victimMovement, weapons, time.delta_s,
                    physics, movementPhysics);
                fireAt(victimUuid);
                return;
            }
            case 'defend': {
                // Engagement upkeep. Defend is attack-until-DISABLED:
                // a disabled intruder is no longer a threat, so the
                // engagement ends there (matching the NPC AI's rule),
                // not at destruction.
                //
                // An EXPLODING intruder (its DeathDelay death sequence)
                // is gone too, as in the attack arm above and every
                // other targeting path: keeping it engaged would steer
                // at a fireball and latch `firing` on every fixed gun
                // for up to DeathDelay seconds.
                let engaged = command.target !== undefined
                    ? entities.get(command.target) : undefined;
                if (engaged && (engaged.components.has(DisabledComponent)
                    || engaged.components.has(ExplodingComponent)
                    || !isHostileTo(engaged, command.target!, root ?? uuid,
                        uuid, hostility))) {
                    engaged = undefined;
                }
                if (!engaged) {
                    // Watch for intruders inside the defend bubble
                    // (disabled and exploding ships are not intruders).
                    const chosen = nearestHostile(candidates,
                        Position.fromVectorLike(movement.position), uuid,
                        root, hostility, DEFEND_RADIUS);
                    command.target = chosen;
                    engaged = chosen ? entities.get(chosen) : undefined;
                }
                const engagedMovement = engaged?.components
                    .get(MovementStateComponent);
                if (!engaged || !engagedMovement) {
                    // Nothing to fight: FormationSystem keeps station;
                    // turrets stay opportunistic below.
                    command.target = undefined;
                    target.target = undefined;
                    break;
                }
                target.target = command.target;
                steerAttack(movement, engagedMovement, weapons, time.delta_s,
                    physics, movementPhysics);
                fireAt(command.target!);
                return;
            }
            case 'holdPosition': {
                steerHold(movement, physics.acceleration, time.delta_s,
                    inertialessPhysics(movementPhysics, physics));
                ceaseFire();
                return;
            }
            case 'returnToBay': {
                if (!entity.components.has(ReturnWhenTargetRemovedComponent)) {
                    // Not bay-launched: just fall back into formation.
                    standDown(entity);
                    ceaseFire();
                    return;
                }
                if (!entity.components.has(FormationComponent)) {
                    // Already flying home (startReturnHome ran).
                    return;
                }
                entity.components.delete(FormationComponent);
                startReturnHome(entity);
                ceaseFire();
                return;
            }
            case 'formation':
                break;
        }

        // --- Formation (and defend-with-no-intruder, attack-with-no-
        // target): the formation turret rule. The escort keeps its slot
        // (FormationSystem steers; nothing here does) and its TURRETS
        // opportunistically fire at iff-hostile ships in reach: full
        // turrets in any direction, front-quadrant turrets only at a
        // hostile within ±45° of the ship's facing (inFrontQuadrant),
        // rear-quadrant turrets only at one within ±45° of its tail
        // (inRearQuadrant). Every other weapon — fixed guns above all —
        // holds fire, so nothing pulls the escort off its slot. See
        // formationTurretKind
        // for the reference measurement and the per-guidance choices.
        // The player's restrictTurretsToTarget order narrows candidates
        // to their current target.
        const orders = rootEntity?.components.get(EscortOrdersComponent);
        // This escort's OWN ship class, for its shïp-level turret blind
        // spots (the root's are irrelevant — the turrets are here).
        const shipData = entity.components.get(ShipDataComponent);
        const restrictTo = orders?.restrictTurretsToTarget
            ? rootEntity?.components.get(TargetComponent)?.target
            : undefined;
        for (const [id, weapon] of weapons) {
            const weaponData = gameData.data.Weapon.getCached(id);
            const kind = formationTurretKind(weaponData);
            if (weaponData == null || kind === undefined
                || weaponData.type === 'BayWeaponData') {
                weapon.firing = false;
                continue;
            }
            const range = kind !== 'full'
                && weaponData.type === 'ProjectileWeaponData'
                ? quadrantWeaponRange(weaponData)
                : weaponReach(weaponData);
            const inReach: Array<readonly [string, number]> = [];
            for (const [otherUuid, other, otherMovement] of candidates) {
                if (otherUuid === uuid || otherUuid === root
                    // Disabled and exploding ships aren't valid attack
                    // targets.
                    || other.components.has(DisabledComponent)
                    || other.components.has(ExplodingComponent)) {
                    continue;
                }
                if (orders?.restrictTurretsToTarget
                    && otherUuid !== restrictTo) {
                    continue;
                }
                const distanceSquared = otherMovement.position
                    .subtract(movement.position).lengthSquared;
                if (distanceSquared > range * range) {
                    continue;
                }
                if (kind === 'frontQuadrant'
                    && !inFrontQuadrant(movement, otherMovement.position)) {
                    continue;
                }
                if (kind === 'rearQuadrant'
                    && !inRearQuadrant(movement, otherMovement.position)) {
                    continue;
                }
                // Turret blind spots. A candidate this turret may not
                // AIM at (fire_weapon_plugin refuses a full turret's
                // shot, and sends a quadrant turret's straight along its
                // axis instead) must not be CHOSEN here either, or the
                // escort latches `firing` on a target it cannot engage
                // and ignores one it could. Live for full turrets (stock
                // shïp and wëap blind spots exist); for a quadrant
                // turret it bites only when a blind spot covers that
                // turret's own sector (a ship blind astern keeps its
                // rear-quadrant turrets from picking a victim astern),
                // and it keeps the two halves reading the same rule.
                if (blindSpotBlocksFiring({
                    guidance: weaponData.guidance,
                    weaponBlindSpots: weaponData.turretBlindSpots,
                    shipBlindSpots: shipData?.turretBlindSpots,
                    sourcePosition: movement.position,
                    sourceRotation: movement.rotation,
                    targetPosition: otherMovement.position,
                })) {
                    continue;
                }
                if (isHostileTo(other, otherUuid, root ?? uuid, uuid,
                    hostility)) {
                    inReach.push([otherUuid, distanceSquared]);
                }
            }
            const chosen = chooseNearest(inReach);
            // What the turret AIMS at: the escort holds no ship-level
            // lock in formation, so WeaponsSystem hands this per-weapon
            // pick to fireFromEntity (an AI ship's weapon target wins
            // over its TargetComponent while the trigger is held).
            weapon.target = chosen ?? weapon.target;
            weapon.firing = chosen !== undefined;
        }
    },
    after: [TimeSystem, EscortCommandPropagationSystem, NpcWingCommandSystem,
        OutOfAmmoFighterSystem, ReturnHomeSupersededSystem],
    // NpcPlunderBoardSystem is a #237 pin (shared: *).
    before: [MovementSystem, NpcPlunderBoardSystem],
});

export const EscortCommandPlugin: Plugin = {
    name: 'EscortCommandPlugin',
    build(world) {
        const serializer = world.resources.get(SerializerResource);
        serializer?.addComponent(EscortCommandComponent, EscortCommandState);
        serializer?.addComponent(EscortOrdersComponent, EscortOrders);
        world.addSystem(EscortCommandInputSystem);
        world.addSystem(EscortCommandPropagationSystem);
        world.addSystem(NpcWingCommandSystem);
        world.addSystem(OutOfAmmoFighterSystem);
        world.addSystem(ReturnHomeSupersededSystem);
        world.addSystem(EscortCommandBehaviorSystem);
    },
};
