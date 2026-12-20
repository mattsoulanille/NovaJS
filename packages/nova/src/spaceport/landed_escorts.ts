import { Entity } from 'nova_ecs/entity';
import { Angle } from 'nova_ecs/datatypes/angle';
import { Position } from 'nova_ecs/datatypes/position';
import { Vector } from 'nova_ecs/datatypes/vector';
import { MovementStateComponent } from 'nova_ecs/plugins/movement_plugin';
import { MultiplayerData } from 'nova_ecs/plugins/multiplayer_plugin';
import {
    BayFighterComponent, ReturnWhenTargetRemovedComponent,
} from '../nova_plugin/escorts/index.js';
import {
    EscortCommandComponent, durableEscortFields, EscortLandingComponent, PlayerEscortComponent,
} from '../nova_plugin/player/index.js';
import {
    OwnerComponent, SourceComponent,
} from '../nova_plugin/combat/index.js';
import {
    DisabledComponent, FiringGroupComponent, ShipDataComponent, leaveCombat,
} from '../nova_plugin/ship/index.js';
import {
    GateArrivalComponent, JumpComponent,
} from '../nova_plugin/travel/index.js';
import {
    FormationComponent, FormationMember, FormationPlan, formationPlan,
    formationPlanPosition, formationSlotPosition, formationSpacing,
    NpcComponent,
} from '../nova_plugin/npc/index.js';

/**
 * ============================================================================
 * The client's carried-escort roster
 * ============================================================================
 *
 * Escorts that left the simulation to follow their player — landed with
 * them on a planet, or departed with them into hyperspace — are held here
 * as whole serialized entities until the client puts them back
 * (browser.ts). Per-player client state, exactly like the docked player
 * ship itself (display/docked_ship.ts): the DESPAWN is simulation state
 * that every peer performs, but only the owning client keeps the roster,
 * and only it respawns them.
 *
 * Entities, not ship ids. Rebuilding an escort from its ship id would
 * silently discard damage, outfits, cargo, ionization, and — for a
 * launched fighter — its bay identity (OwnerComponent / SourceComponent /
 * ReturnWhenTargetRemovedComponent, and any future BayFighterComponent).
 * Carrying the serialized entity preserves every component the serializer
 * knows about, whether or not this module has heard of it.
 *
 * LANDED FIGHTERS ARE STILL LAUNCHED. Landing does not stow a deployed
 * fighter back into its bay (that is a normal state in the original
 * game): a landed fighter comes back out still deployed, keeps its bay
 * identity, and can still be ordered home with the returnToBay command
 * afterwards. `deployedFightersBySource` is the documented hook for bay
 * ammo accounting: it reports the landed roster's still-deployed fighters
 * per carrier so the outfitter's deployed-count can include them.
 */

export interface CarriedEscort {
    /** The player ship uuid this escort belongs to. */
    player: string;
    /** The uuid the escort had before it left the simulation. */
    uuid: string;
    /** The escort's full entity, as decoded from its carry event. */
    entity: Entity;
    /**
     * The uuid the PLAYER SHIP had when this entry's entity was encoded,
     * when that is not the uuid it will be re-inserted under.
     *
     * Only a SAVE crosses that boundary: within a session the player keeps
     * its uuid across landings and jumps, so a carry event's escort comes
     * back beside the same player it left. A restore re-mints the player,
     * and an escort the player launched from its own bays carries
     * OwnerComponent/SourceComponent naming the PRE-SAVE player — the two
     * references ReturnAI steers at and CollectableEscortAI matches the
     * docking collision against. Recorded here so prepareCarriedEscorts
     * can remap them onto the live player exactly as it remaps a fighter's
     * reference to a carrier that came back in the same batch.
     *
     * Rides the entry rather than being a batch parameter deliberately:
     * restored escorts can be held (a gate arrival, a jump under way) or
     * handed back by a failed transition, and they must still carry the
     * remap whenever they are finally put down.
     */
    priorPlayer?: string;
    /**
     * The spöb global id of the gate this escort comes out of: set when the
     * batch is HELD for the player's gate arrival (system_entry), read when
     * the flush puts it down (see {@link GateEmergence}).
     */
    emergeAtGate?: string;
}

/**
 * Where escorts held for a gate arrival come out. On the original they
 * emerge AT the arrival gate's centre, as the player does, a moment after
 * the player (0.4-1.5 s, staggered), nearly at rest, and fly from there to
 * their formation stations (reference "Hypergate emergence, wave 59"). The
 * flush puts each direct escort of the player whose `emergeAtGate` is
 * `gate` exactly at `position`, facing `rotation`, at rest; FormationSystem
 * takes it from there. The stagger is not modelled: they come out together.
 */
export interface GateEmergence {
    /** The gate's spöb global id (matched against CarriedEscort.emergeAtGate). */
    gate: string;
    /** The gate's centre. */
    position: Position;
    /** The emergence direction (the player's heading as it came out). */
    rotation: Angle;
}

/**
 * ----------------------------------------------------------------------
 * Multi-jumps need no hold
 * ----------------------------------------------------------------------
 *
 * A "multi-jump" outfit (ModType 32) used to auto-continue a routed jump
 * the tick after each arrival, and the batch was held out of every system
 * on the way. A multi-jump is now ONE jump to its last hop
 * (jump_plugin.ts resolveJumpHops): the batch rides it like any other
 * jump and is put down at the destination with the player. What is left
 * here is the gate hold below and the in-flight-jump check of
 * {@link carriedBatchSettled}.
 */

/**
 * Whether the player entity is between jumps — no jump sequence under
 * way — so a held batch may be put back down beside it.
 */
export function playerJumpSettled(player: Entity): boolean {
    return !player.components.has(JumpComponent);
}

/**
 * ----------------------------------------------------------------------
 * Gate arrivals are positioned a tick LATE
 * ----------------------------------------------------------------------
 *
 * A hyperspace jump sets its arrival kinematics at DEPARTURE, in the origin
 * system (JumpSequenceSystem's 'accelerating' case teleports the ship to the
 * far side of the destination before handing it over), so a jumping player
 * entity already carries its destination position/rotation/velocity by the
 * time the client re-inserts a batch around it.
 *
 * A GATE arrival cannot: the exit point is the destination gate's spöb
 * position, which only exists once the destination system world is up, so
 * GateArrivalSystem teleports the ship on its FIRST TICK there. Until that
 * tick the player entity still holds its ORIGIN-system station — so a batch
 * placed on it lands in formation around where the player used to be,
 * arbitrarily far from the gate they just came out of.
 *
 * The fix is a hold: a batch arriving with a gate transit is held on the
 * jump roster, and released once the marker is gone — which is precisely the moment GateArrivalSystem has finished
 * positioning the player. The escorts then come out AT the gate's centre,
 * at rest, and fly to their formation stations (GateEmergence; the rows
 * carry `emergeAtGate`). GateArrivalComponent is serializer-registered (gate_transit_plugin), so
 * the display world the client asks sees it appear and disappear.
 */
export function gateArrivalPending(player: Entity): boolean {
    return player.components.has(GateArrivalComponent);
}

/**
 * Whether a batch arriving with this player entity must be HELD rather
 * than put down beside it: the player has not been placed at its arrival
 * gate yet. Asked of the player entity as it enters a system. (A
 * hyperspace arrival, multi-jump included, never holds: its arrival
 * kinematics were set at departure.)
 */
export function carriedBatchMustHold(player: Entity): boolean {
    return gateArrivalPending(player);
}

/**
 * Whether a held batch may now be put down, asked of the player entity in
 * the world it arrived in: the gate arrival has been positioned AND no
 * jump sequence is under way (the arrival tick's 'arriving' stage
 * included), or the batch takes formation on a station the player is
 * about to leave.
 */
export function carriedBatchSettled(player: Entity): boolean {
    return playerJumpSettled(player) && !gateArrivalPending(player);
}

/**
 * The same-system convergence invariant, as a predicate.
 *
 * `expected` is every escort the player owns (or owned as it left);
 * `inWorld` is what is in the system with them right now; `rosters` are the
 * client's held batches, each of which is on its way back to the player.
 * `stranded` is what is in none of those — an escort that will never rejoin
 * its player without them flying back for it. The invariant is
 * `stranded.length === 0`, with the single deliberate exception of the
 * zero-energy hyperspace-jump exclusion, whose ships the caller leaves out
 * of `expected` (see escortFollows in player_escort_plugin.ts).
 */
export interface EscortAccounting {
    inWorld: string[];
    inRoster: string[];
    stranded: string[];
}

export function escortsAccountedFor(player: string,
    expected: Iterable<string>, inWorld: Iterable<string>,
    rosters: Iterable<readonly CarriedEscort[]>): EscortAccounting {
    const present = new Set(inWorld);
    const held = new Set<string>();
    for (const roster of rosters) {
        for (const carried of roster) {
            if (carried.player === player) {
                held.add(carried.uuid);
            }
        }
    }
    const accounting: EscortAccounting = {
        inWorld: [], inRoster: [], stranded: [],
    };
    for (const uuid of expected) {
        if (present.has(uuid)) {
            accounting.inWorld.push(uuid);
        } else if (held.has(uuid)) {
            accounting.inRoster.push(uuid);
        } else {
            accounting.stranded.push(uuid);
        }
    }
    return accounting;
}

/**
 * Removes and returns the roster entries belonging to `player`, leaving
 * everyone else's entries in place. Mutates `roster` — a jump or a
 * liftoff consumes exactly one player's escorts, and in multiplayer the
 * other peers' carry events are simply not this client's business.
 */
export function takeCarriedEscorts(roster: CarriedEscort[], player: string):
    CarriedEscort[] {
    const taken: CarriedEscort[] = [];
    for (let i = roster.length - 1; i >= 0; i--) {
        if (roster[i].player === player) {
            taken.unshift(...roster.splice(i, 1));
        }
    }
    return taken;
}

/**
 * Both of a player's rosters, drained for a system transition (browser.ts's
 * jumpTo): the escorts already riding a jump, followed by any that had
 * LANDED — the hypergate/wormhole case, where the player docks at the gate
 * holding escorts that were swept up there and transits without ever
 * lifting off into the origin system.
 *
 * NOTHING IS RESTOCKED HERE, and that is the decision this function exists
 * to hold: the free refuel-and-rearm belongs to escorts that visited a
 * port, and passing through a gate is not a visit (escort_restock.ts). The
 * restock lives on the lift-off drains instead.
 *
 * `fromLanded` is the landed half, by identity, so a transition that fails
 * can hand each escort back to the roster it came from —
 * `restoreFailedTransitionBatch`.
 *
 * Both rosters are emptied of everyone else's entries too: this client
 * would never respawn another peer's escorts.
 */
export function takeEscortsForTransition(jumpRoster: CarriedEscort[],
    landedRoster: CarriedEscort[], player: string):
    { batch: CarriedEscort[], fromLanded: CarriedEscort[] } {
    const jumping = takeCarriedEscorts(jumpRoster, player);
    jumpRoster.length = 0;
    const fromLanded = takeCarriedEscorts(landedRoster, player);
    landedRoster.length = 0;
    return { batch: [...jumping, ...fromLanded], fromLanded };
}

/**
 * Sorts a batch a FAILED system transition is handing back into the two
 * rosters it must return to.
 *
 * The never-drop guarantee is absolute: every entry in `batch` comes out
 * in exactly one of the two halves. A landed escort goes back to the
 * LANDED roster rather than being reclassified as mid-jump, so it keeps
 * its landed bookkeeping — the lift-off restock and the landing-order
 * handling that only the landed roster carries.
 *
 * Anything not recognised as having come from the landed roster joins the
 * jump half. That deliberately includes escorts the failed transition
 * PUSHED onto the batch on its way (a save's restored escorts enter
 * exactly this way), which have no landed context to preserve.
 *
 * `held` is what the rosters ALREADY hold: a transition that fails late
 * has put some of the batch back itself — the whole batch when it was
 * held for a gate arrival, and each escort whose own insertion rejected
 * (re-keyed to the uuid it was minted, but the same entity object). Those
 * are already back exactly once, so they are left out here (matched by
 * entity): handing them back again put two rows of one escort on a roster,
 * and the next insertion put both into the world.
 *
 * `reinserted` is roster uuid -> the uuid the escort WENT IN under, for the
 * escorts the failed transition had already inserted when it failed (the
 * world they went into is closed with it). Such a row comes back keyed by
 * that uuid, not the one it was taken under (issue #340):
 * prepareCarriedEscorts rewrote the batch's references to one another — a
 * fighter's PlayerEscort parent, its OwnerComponent and SourceComponent —
 * to the uuids it minted, and the retry's prepareCarriedEscorts remaps
 * from the ROW uuids. Handed back under the old ones, a fighter's
 * references named a carrier no row answered to: it was put on the player
 * instead and could never find its bay again. (The same re-keying
 * insertEscortBatch does for a row whose own insertion rejected.)
 */
export function restoreFailedTransitionBatch(batch: readonly CarriedEscort[],
    fromLanded: readonly CarriedEscort[],
    held: Iterable<CarriedEscort> = [],
    reinserted: ReadonlyMap<string, string> = new Map()):
    { landed: CarriedEscort[], jumping: CarriedEscort[] } {
    const landedSet = new Set(fromLanded);
    const heldEntities = new Set([...held].map(row => row.entity));
    const landed: CarriedEscort[] = [];
    const jumping: CarriedEscort[] = [];
    for (const escort of batch) {
        if (heldEntities.has(escort.entity)) {
            continue;
        }
        const uuid = reinserted.get(escort.uuid);
        (landedSet.has(escort) ? landed : jumping).push(
            uuid === undefined ? escort : { ...escort, uuid });
    }
    return { landed, jumping };
}

/**
 * The still-deployed bay fighters in a roster, grouped by the carrier
 * (SourceComponent) that launched them. The hook for bay ammo accounting:
 * a fighter that landed with the player is still deployed, so an
 * outfitter deployed-count must include it (see the module comment).
 */
export function deployedFightersBySource(roster: readonly CarriedEscort[]):
    Map<string, number> {
    const counts = new Map<string, number>();
    for (const { entity } of roster) {
        if (!entity.components.has(ReturnWhenTargetRemovedComponent)) {
            continue;
        }
        const source = entity.components.get(SourceComponent);
        if (source === undefined) {
            continue;
        }
        counts.set(source, (counts.get(source) ?? 0) + 1);
    }
    return counts;
}

/**
 * The same still-deployed fighters as `deployedFightersBySource`, split by
 * the BAY they were launched from: carrier uuid -> bay weapon id -> count.
 *
 * That is the granularity an ammo ceiling needs. A bay's capacity belongs
 * to the bay weapon, and a deployed fighter occupies a slot in the
 * specific bay it came out of, so a carrier with two different bays must
 * not have one bay's launched fighters charged against the other's.
 *
 * A fighter with no BayFighterComponent cannot be attributed to a bay and
 * is left out: it is state from a build that predates that component (or a
 * collectable escort no bay launched), and guessing a bay for it would
 * wrongly shrink a real bay's ceiling.
 */
export function deployedFightersByBay(
    roster: readonly { entity: Entity }[]):
    Map<string, Map<string, number>> {
    const counts = new Map<string, Map<string, number>>();
    for (const { entity } of roster) {
        if (!entity.components.has(ReturnWhenTargetRemovedComponent)) {
            continue;
        }
        const source = entity.components.get(SourceComponent);
        const bay = entity.components.get(BayFighterComponent)?.bayWeaponId;
        if (source === undefined || bay === undefined) {
            continue;
        }
        const byBay = counts.get(source) ?? new Map<string, number>();
        byBay.set(bay, (byBay.get(bay) ?? 0) + 1);
        counts.set(source, byBay);
    }
    return counts;
}

/** Where a formation leader is, for placing its followers' stations. */
interface Station {
    position: Position;
    rotation: Angle;
    velocity: Vector;
    /** The leader's sprite frame width (ShipData.spriteFrameWidth). */
    frameWidth: number;
}

function stationOf(entity: Entity): Station | undefined {
    const movement = entity.components.get(MovementStateComponent);
    if (!movement) {
        return undefined;
    }
    return {
        position: Position.fromVectorLike(movement.position),
        rotation: Angle.fromAngleLike(movement.rotation),
        velocity: Vector.fromVectorLike(movement.velocity),
        frameWidth: entity.components.get(ShipDataComponent)
            ?.spriteFrameWidth ?? 0,
    };
}

/**
 * How deep a carried batch's carrier chains are followed when placing
 * stations (a fighter on a carrier escort on the player is depth 2). Same
 * bound as the flock walk.
 */
const MAX_CARRY_DEPTH = 8;

/**
 * Places one carried escort on `attachTo`'s station: formation slot,
 * command reset to 'formation' (the explicit boundary reset — see
 * player_escort_plugin's module comment), the player's firing group, and
 * the durable ownership marker.
 *
 * Every other component is left exactly as it came out of the simulation,
 * except that uuid references (a fighter's OwnerComponent /
 * SourceComponent naming its carrier, or naming the player itself across a
 * save restore) are rewritten through `remap` — the batch comes back under
 * fresh uuids, so an un-remapped fighter could never find its bay again.
 *
 * THE UUID-BEARING COMPONENTS ON A CARRIED ESCORT, and what happens to
 * each here:
 *  - FormationComponent.leader     rewritten to `attachTo`.
 *  - PlayerEscortComponent         rewritten to {player, parent}.
 *  - FiringGroupComponent.group    rewritten to the flock root (`player`).
 *  - OwnerComponent.owner          remapped (carrier, or the pre-save
 *    SourceComponent                player — see CarriedEscort.priorPlayer).
 *  - TargetComponent.target        CLEARED, with every weapon's trigger
 *    WeaponsState targets           and aim (leaveCombat): the command is
 *    reset to 'formation', and a trigger still latched from the fight it
 *    left would fire once on the first tick here, before the command
 *    system runs.
 *  - NpcComponent.aggressor        remapped when it names something in the
 *    batch, otherwise LEFT AS IT WAS. An out-of-batch uuid is either still
 *    live (a landed escort relaunching into the system it left) or names
 *    an entity that no longer exists, and its consumers fail open on a
 *    uuid that is not in the entity map.
 *
 * Velocity is copied from the station so a batch arriving from hyperspace
 * coasts in with the player (who arrives at top speed) instead of hanging
 * motionless in front of them.
 *
 * `emerge` puts the escort ON `station.position` instead of a formation
 * slot around it, at rest: an escort coming out of a gate (GateEmergence).
 */
function placeCarriedEscort(escort: CarriedEscort, player: string,
    attachTo: string, station: Station, slot: number,
    remap: ReadonlyMap<string, string>, ownerUuid?: string,
    emerge = false, plan?: FormationPlan): Entity | undefined {
    const movement = escort.entity.components.get(MovementStateComponent);
    if (!movement) {
        return undefined;
    }
    escort.entity.components.set(MovementStateComponent, {
        ...movement,
        // At the spacing of the leader and this hull; FormationSystem
        // settles the formation on its group spacing (the largest frame
        // among the leader and all its escorts) from the first tick.
        position: emerge
            ? new Position(station.position.x, station.position.y)
            : plan
            // The station FormationSystem will hold it on (formationPlan).
            ? formationPlanPosition(plan, station.position, station.rotation,
                slot)
            : formationSlotPosition(station.position, station.rotation,
                slot, formationSpacing(Math.max(station.frameWidth,
                    escort.entity.components.get(ShipDataComponent)
                        ?.spriteFrameWidth ?? 0))),
        rotation: station.rotation,
        velocity: emerge ? new Vector(0, 0) : station.velocity,
        ...(emerge ? { targetSpeed: 0 } : {}),
        accelerating: 0,
        turning: 0,
        turnBack: false,
        turnTo: null,
    });
    escort.entity.components.set(FormationComponent,
        { leader: attachTo, slot });
    escort.entity.components.set(EscortCommandComponent,
        { command: 'formation' });
    // The firing group is the flock ROOT, so it stays the player even for
    // a fighter that re-attaches to its carrier.
    escort.entity.components.set(FiringGroupComponent, { group: player });
    // The marker is REBUILT (the escort comes back under a fresh uuid, on a
    // fresh leader), but the DURABLE facts have to ride through it: how the
    // escort was acquired, and any deal the player queued against it.
    // durableEscortFields is the whitelist every re-stamp site shares —
    // before it, this wrote `{ player, parent }` flat and a captured prize
    // silently became a hire the first time it landed with its player.
    //
    // `detached` is deliberately dropped rather than carried: this IS the
    // re-attachment the flag was waiting for.
    escort.entity.components.set(PlayerEscortComponent, {
        player, parent: attachTo,
        ...durableEscortFields(
            escort.entity.components.get(PlayerEscortComponent)),
    });
    escort.entity.components.delete(EscortLandingComponent);
    // Belt and braces against a warp-out sequence riding back into the
    // world with the escort. The sweep that took it already dropped the
    // JumpComponent (sweepJumpingEscort); this makes it true of every
    // entry however it reached a roster — including one restored from a
    // save written by a build that did not.
    escort.entity.components.delete(JumpComponent);
    const owner = escort.entity.components.get(OwnerComponent);
    const remappedOwner = owner && remap.get(owner.owner);
    if (remappedOwner) {
        escort.entity.components.set(OwnerComponent, { owner: remappedOwner });
    }
    const source = escort.entity.components.get(SourceComponent);
    const remappedSource = source !== undefined
        ? remap.get(source) : undefined;
    if (remappedSource) {
        escort.entity.components.set(SourceComponent, remappedSource);
    }
    // Guns cold and no lock: an escort swept out mid-fight (a gate, a
    // landing, a jump) still holds its latched triggers, and WeaponsSystem
    // runs before the escort command does on the first tick here, so it
    // would fire once into the system it arrives in (leaveCombat; Matthew,
    // 2026-11-30). The command is reset above, so the lock means nothing
    // any more either.
    leaveCombat(escort.entity);
    const npc = escort.entity.components.get(NpcComponent);
    const remappedAggressor = npc?.aggressor !== undefined
        ? remap.get(npc.aggressor) : undefined;
    if (npc && remappedAggressor) {
        escort.entity.components.set(NpcComponent,
            { ...npc, aggressor: remappedAggressor });
    }
    if (ownerUuid !== undefined) {
        escort.entity.components.set(MultiplayerData, { owner: ownerUuid });
    }
    return escort.entity;
}

/**
 * Prepares a single carried escort for re-insertion directly on its
 * player. The batch form below is what the client actually uses; this is
 * the simple case (and the unit under test).
 */
export function prepareCarriedEscort(escort: CarriedEscort,
    leaderUuid: string, leader: Entity, slot: number,
    ownerUuid?: string): Entity | undefined {
    const station = stationOf(leader);
    if (!station) {
        return undefined;
    }
    return placeCarriedEscort(escort, leaderUuid, leaderUuid, station, slot,
        new Map(), ownerUuid);
}

/**
 * `entity` as a member of `leader`'s formation (FormationMember): its slot,
 * whether it is a bay fighter, its hull's frame width. Undefined when it
 * holds no formation on `leader`, or holds no station there because it is
 * DISABLED (npc_formation_system.ts formationMembers).
 */
export function formationMemberOf(entity: Entity, leader: string,
    frameWidthOf: FrameWidthOf = shipDataFrameWidth):
    FormationMember | undefined {
    const formation = entity.components.get(FormationComponent);
    if (formation?.leader !== leader
        || entity.components.has(DisabledComponent)) {
        return undefined;
    }
    return {
        slot: formation.slot,
        fighter: entity.components.has(BayFighterComponent),
        frameWidth: frameWidthOf(entity),
    };
}

/** A ship entity's sprite frame width (ShipData.spriteFrameWidth). */
export type FrameWidthOf = (entity: Entity) => number;

/**
 * The frame width from the entity's own ShipDataComponent, 0 without one.
 * ShipDataComponent is PROVIDED (from ShipComponent's id) when an entity
 * enters a world, so an entity built or decoded outside one (a fresh
 * hire, a carried escort, the player between worlds) may not have it yet:
 * placements that can look the hull up pass a FrameWidthOf that does
 * (client/fleet_insertion.ts resolveFrameWidths).
 */
export function shipDataFrameWidth(entity: Entity): number {
    return entity.components.get(ShipDataComponent)?.spriteFrameWidth ?? 0;
}

/**
 * Prepares a whole carried batch for re-insertion, minting the uuid each
 * escort will be inserted under.
 *
 * The batch is handled as a unit so that a carrier escort and the fighters
 * it had launched come back INTACT: each escort attaches to its recorded
 * parent when that parent is in the same batch (placed first, so its
 * station is known), and to the player otherwise. Their owner/source
 * references are remapped to the batch's new uuids, which keeps
 * return-to-bay working after a landing or a jump, and keeps the
 * one-hop/indirect command split (escort_command_plugin) unchanged.
 *
 * Slots run from `firstSlot` for the player's own followers, and from 0
 * for any carrier in the batch (whose formation is new too).
 *
 * Every escort is put on the station FormationSystem will hold it on
 * (formationPlan): its rank among ALL of its leader's followers, in the
 * layout of their count, at the group's spacing. For the player that is
 * this batch's direct escorts plus `others`: the followers the caller is
 * putting in beside the batch (hires, mission ships) and the ones already
 * flying on the player. Placing by slot number instead filled a triangle
 * row by row, which differs from every count's layout that leaves a cell
 * empty (six escorts left row 2's centre empty and flew out of the
 * arrival triangle to it), and moved each lift-off's batch further out as
 * the client's slot run grew from landing to landing (Matthew,
 * 2026-11-29). The original's escorts sit on their slots from the first
 * frame after a take-off (reference F1c, wave 22: pilot-loaded escorts
 * at 0.5 px).
 *
 * `frameWidthOf` gives each hull's sprite frame for the group spacing (see
 * shipDataFrameWidth).
 *
 * With `emergence`, a direct escort of the player held for that gate
 * arrival (`emergeAtGate === emergence.gate`) comes out AT the gate's
 * centre, at rest, facing the emergence direction (reference wave 59); a
 * fighter it carries takes formation on it there as usual.
 */
export function prepareCarriedEscorts(escorts: readonly CarriedEscort[],
    leaderUuid: string, leader: Entity, firstSlot: number,
    mintUuid: () => string, ownerUuid?: string, emergence?: GateEmergence,
    others: readonly FormationMember[] = [],
    frameWidthOf: FrameWidthOf = shipDataFrameWidth):
    Array<{ uuid: string, entity: Entity }> {
    const leaderStation = stationOf(leader);
    if (!leaderStation) {
        return [];
    }
    const remap = new Map<string, string>();
    // A restored batch's references to the player it was saved beside:
    // the player is re-minted on restore, so its PRE-SAVE uuid resolves to
    // the live leader. Seeded first so a (impossible in practice) clash
    // with an escort's own uuid resolves in the escort's favour.
    for (const escort of escorts) {
        if (escort.priorPlayer !== undefined
            && escort.priorPlayer !== leaderUuid) {
            remap.set(escort.priorPlayer, leaderUuid);
        }
    }
    for (const escort of escorts) {
        remap.set(escort.uuid, mintUuid());
    }

    // Pass 1: who follows whom, and in which slot. A carrier comes before
    // the fighters it carries, so pass 2 knows its station.
    const nextSlot = new Map<string, number>([[leaderUuid, firstSlot]]);
    const assigned = new Set<string>([leaderUuid]);
    const order: Array<{ escort: CarriedEscort, attachTo: string,
        slot: number }> = [];
    const assign = (escort: CarriedEscort, attachTo: string) => {
        const slot = nextSlot.get(attachTo) ?? 0;
        nextSlot.set(attachTo, slot + 1);
        order.push({ escort, attachTo, slot });
        if (escort.entity.components.has(MovementStateComponent)) {
            assigned.add(remap.get(escort.uuid)!);
        }
    };
    let remaining = [...escorts];
    for (let depth = 0; depth < MAX_CARRY_DEPTH && remaining.length > 0;
        depth++) {
        const deferred: CarriedEscort[] = [];
        for (const escort of remaining) {
            const parent = escort.entity.components
                .get(PlayerEscortComponent)?.parent;
            const carrier = parent !== undefined && parent !== escort.uuid
                ? remap.get(parent) : undefined;
            if (carrier === undefined) {
                assign(escort, leaderUuid); // A direct escort of the player.
            } else if (assigned.has(carrier)) {
                assign(escort, carrier);
            } else {
                deferred.push(escort); // Its carrier is not placed yet.
            }
        }
        if (deferred.length === remaining.length) {
            break; // No progress (a carrier cycle): fall through below.
        }
        remaining = deferred;
    }
    // Anything whose carrier never got placed joins the player directly
    // rather than being dropped: ownership is never lost.
    for (const escort of remaining) {
        assign(escort, leaderUuid);
    }

    // Each leader's formation as FormationSystem will see it: the player's
    // takes `others` too; a carrier's is this batch's fighters on it.
    const members = new Map<string, FormationMember[]>(
        [[leaderUuid, [...others]]]);
    for (const { escort, attachTo, slot } of order) {
        if (escort.entity.components.has(DisabledComponent)
            || !escort.entity.components.has(MovementStateComponent)) {
            // Holds no station (formationMembers), or is skipped below.
            continue;
        }
        const list = members.get(attachTo) ?? [];
        list.push({
            slot,
            fighter: escort.entity.components.has(BayFighterComponent),
            frameWidth: frameWidthOf(escort.entity),
        });
        members.set(attachTo, list);
    }
    const frameWidths = new Map<string, number>(
        [[leaderUuid, frameWidthOf(leader)]]);
    for (const { escort } of order) {
        frameWidths.set(remap.get(escort.uuid)!, frameWidthOf(escort.entity));
    }
    const plans = new Map<string, FormationPlan>();
    for (const [leader, list] of members) {
        plans.set(leader, formationPlan(frameWidths.get(leader) ?? 0, list));
    }

    // Pass 2: put each one on its station.
    const stations = new Map<string, Station>([[leaderUuid, leaderStation]]);
    const prepared: Array<{ uuid: string, entity: Entity }> = [];
    for (const { escort, attachTo, slot } of order) {
        const emerge = emergence !== undefined && attachTo === leaderUuid
            && escort.emergeAtGate === emergence.gate;
        const station = emerge
            ? { ...leaderStation, position: emergence.position,
                rotation: emergence.rotation, velocity: new Vector(0, 0) }
            : stations.get(attachTo)!;
        const uuid = remap.get(escort.uuid)!;
        const entity = placeCarriedEscort(escort, leaderUuid, attachTo,
            station, slot, remap, ownerUuid, emerge,
            plans.get(attachTo) ?? formationPlan(0, []));
        if (!entity) {
            console.warn(`Carried escort ${escort.uuid} has no movement `
                + `state; skipped`);
            continue;
        }
        const ownStation = stationOf(entity);
        if (ownStation) {
            stations.set(uuid, ownStation);
        }
        prepared.push({ uuid, entity });
    }
    return prepared;
}
