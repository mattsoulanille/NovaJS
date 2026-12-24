import { Entities, GetEntity, GetWorld, UUID } from 'nova_ecs/arg_types';
import { Entity } from 'nova_ecs/entity';
import { EntityMap } from 'nova_ecs/entity_map';
import { Optional } from 'nova_ecs/optional';
import { Plugin } from 'nova_ecs/plugin';
import {
    MovementPhysicsComponent, MovementStateComponent,
} from 'nova_ecs/plugins/movement_plugin';
import { SerializerResource } from 'nova_ecs/plugins/serializer_plugin';
import { TimeResource, TimeSystem } from 'nova_ecs/plugins/time_plugin';
import { System } from 'nova_ecs/system';
import { deriveEntityComponents } from '../core/index.js';
import { BoardedComponent } from '../ship/index.js';
import { CloakActiveComponent, CloakComponent, isTargetable } from '../ship/index.js';
import { DeathEvent, ExplodingComponent } from '../ship/index.js';
import { DisabledComponent } from '../ship/index.js';
import { CargoComponent, cargoUsed } from '../ship/index.js';
import { FuelComponent } from '../ship/index.js';
import { missionCargoKey } from './mission_cargo.js';
import {
    ShipOfferSpentComponent, ShipOfferSpentType,
} from './mission_accept.js';
import { ArrivalBrakeComponent } from '../travel/index.js';
import {
    MissionShip, MissionShipComponent, MissionShipType,
    PendingMissionJumpComponent, PendingMissionJumpType,
} from '../player/index.js';
import { ShipPhysicsComponent } from '../ship/index.js';
import { SystemHoldComponent } from '../npc/index.js';
import {
    ActiveMission, CreditsComponent, Missions, MissionsComponent,
} from '../player/index.js';
import { DeathAISystem } from '../npc/index.js';
import {
    DefenseFleetSystem, NpcRespawnSystem, ReinforcementArrivalSystem,
} from '../spawn/index.js';
import { AttributionResetSystem } from '../reputation/index.js';
import { MarkPlayerEscortsSystem } from '../escorts/index.js';
import { ShipExplosionBlastSystem } from '../combat/index.js';
import {
    registerShip,
    shipDeparted,
    shipDied,
    shipDisabled,
    shipObserved,
    shipBoarded,
    GOAL_RESCUE,
    ShipObjective,
} from '../player/index.js';

/**
 * ============================================================================
 * Mission special ships in the shared simulation
 * ============================================================================
 *
 * THE MULTIPLAYER DESIGN. A mission belongs to ONE player, but its
 * special ships live in the SHARED deterministic simulation that every
 * peer in the room computes. The split:
 *
 *  - SPAWNING is player-local intent, so it follows the established
 *    pattern for player-initiated sim mutations (hired escorts, the
 *    relaunched player ship): the OWNING player's client builds the
 *    fully-formed ship entities and inserts them through the
 *    input-record addEntity path when the trigger occurs — entering
 *    the mission's resolved ShipSyst (or lifting off into it). The
 *    entities are baked into the record, so the spawn is deterministic
 *    for every peer even though the owner rolled the dude table with
 *    plain randomness. See mission_ship_spawn.ts and browser.ts.
 *
 *  - Each mission ship is tagged with a MissionShipComponent
 *    { mission, owner } so every peer knows whose mission it serves.
 *
 *  - GOAL PROGRESS accrues from shared sim events (deaths, disables,
 *    proximity), evaluated by the systems below identically on every
 *    peer, into the ShipObjective inside the OWNER's MissionsComponent
 *    (which is serializer-registered per-player state riding on the
 *    owner's ship entity). No input records are needed for progress:
 *    determinism makes every peer agree on it.
 *
 *  - DESPAWN. Most mission-ending transitions (complete / fail, and
 *    an abort at the spaceport) happen while the owner is docked — i.e.
 *    while the owner's entity is OUT of the simulation. (An abort IN
 *    FLIGHT is the exception: it keeps the ShipBehav 0 and 1 ships, see
 *    mission_ship_release.ts.) So "delete mission ships whose
 *    owner is absent" subsumes despawn-on-mission-end, despawn when
 *    the owner jumps away (the ships are respawned by the owner's
 *    client in the next system when the mission calls for it), and
 *    despawn on disconnect. The owner's client clears the objective's
 *    `live` roster before re-inserting its ship (mission_ship_spawn),
 *    so stale uuids from a previous system are never mistaken for
 *    in-system departures.
 *
 * Ships that survive a completed goal linger until the mission ends
 * (see mission_ship_state.ts for the Bible reading).
 */

// The tag itself lives in mission_ship_component.ts so that readers far
// below the mission machinery (NPC AI, boarding, the escort cap, the
// display) can depend on it without pulling this module in. Re-exported
// for the callers that reach it through the plugin.
export type { MissionShip };
export { MissionShipComponent, MissionShipType };

/** How close the owner must get to observe a cloak-capable ship
 * (GOAL_OBSERVE); roughly "visible onscreen". Ships that cannot cloak
 * are observed by mere co-presence in the system, per the Bible. */
export const OBSERVE_RANGE = 1500;

/** The owner's ShipObjective for a mission ship, if everything about
 * it still exists. Never for an aux ship (atmosphere, not part of the
 * goal) nor for an `untethered` one: that ship's mission is over (an
 * auto-abort's ambush, or a ship released by an in-flight abort —
 * mission_ship_release.ts), so it is an ordinary ship to every goal and
 * failure check, even should its owner take the same mission again. */
function objectiveOf(missionShip: MissionShip,
    entities: EntityMap): ShipObjective | undefined {
    if (missionShip.aux || missionShip.untethered) {
        return undefined;
    }
    const owner = entities.get(missionShip.owner);
    const missions = owner?.components.get(MissionsComponent);
    return missions?.get(missionShip.mission)?.shipObjective;
}

/**
 * mïsn PickupMode 2 — "Pick up when boarding special ship". Moves the
 * mission's cargo into the OWNER's hold the tick they board this ship.
 *
 * WHY IT IS AUTOMATIC AND NOT A DIALOG BUTTON. The Bible's PickupMode is
 * a property of the mission, not an action the player takes: the cargo is
 * picked up BY boarding. That also makes it robust against every way a
 * boarding can end early — the plunder dialog is never opened on a
 * one-shot capture, and a repelled capture closes it on the same tick —
 * because it keys off the same durable BoardedComponent record the goal
 * credit does, not off a button press.
 *
 * The stock reference is mïsn 832, "Recover Stolen Art": ShipGoal 2,
 * PickupMode 2, CargoType 76 x2, DropOffMode 1. Its QuickBrief is
 * "Disable and board the Leviathan ... pick up the stolen art and then
 * head to <RST> ...", and without this the cargo never loads, so
 * DropOffMode 1 never drops it and the mission cannot be completed.
 *
 * The hold must have room; if it does not, nothing happens and the next
 * tick tries again, so jettisoning something finishes the pickup. The key
 * is missionCargoKey — the single definition the landing path and the
 * player-info cargo list already use, so the tonnage the sim adds is the
 * tonnage the spaceport later drops off.
 *
 * Idempotent on `cargoLoaded`, which is serialized per-mission state, so
 * a re-boarding (impossible today under the one-plunder rule, but not
 * something to depend on) cannot duplicate the cargo.
 */
function pickUpOnBoarding(active: ActiveMission, owner: Entity): void {
    if (!active.pickupOnBoard || active.cargoLoaded || active.cargoType < 0) {
        return;
    }
    if (active.cargoQty <= 0) {
        // A cargo that weighs nothing comes aboard with no hold entry
        // (missions/mission_cargo.ts loadMissionCargo).
        active.cargoLoaded = true;
        return;
    }
    const cargo = owner.components.get(CargoComponent);
    const physics = owner.components.get(ShipPhysicsComponent);
    if (!cargo || !physics) {
        return;
    }
    if (active.cargoQty > physics.freeCargo - cargoUsed(cargo)) {
        return; // No room yet; try again next tick.
    }
    cargo.set(missionCargoKey(active.id), active.cargoQty);
    active.cargoLoaded = true;
}

/**
 * Everything a BOARDING settles on the spot, the first time the mission's
 * owner boards one of its special ships.
 *
 * THE RESCUE ITSELF (mïsn ShipGoal 5, "they start out disabled and stay
 * that way until you board them") — for the one kind of rescue ship that
 * is still BOARDED here: the deferred auto-abort's përs replacement (the
 * Refuel Traders, `autoAbortOnBoard`). Every other live rescue ship is
 * never plundered at all: its board only retrieves the mission cargo and
 * leaves the hulk disabled, as the original does (encounters/
 * rescue_board.ts). For the refuelled trader boarding is the rescue (the
 * gate writes the boarded record with no plunder session: rescue_board.ts
 * boardDeferredRescue), so its hold (and the hulk state of a ship spawned
 * before it WAITED) is lifted here and the ship flies off under its own AI —
 * the only thing that CAN lift it, since ShipDisableSystem refuses to
 * re-enable a `hulk` however healthy its armor is (see makeHulk). Deleting
 * the component is the documented external-repair route that file names.
 *
 * THE DEFERRED AUTO-ABORT (mïsn Flags 0x0001, verbatim): "If the mission
 * is one in which a special ship replaces a përs ship at mission start
 * (such as for a 'rescue disabled ship' mission) and the SpecialShipGoal
 * is 2 or 5 (board or rescue) the mission will auto-abort AFTER THE
 * SPECIAL SHIP IS BOARDED." An ordinary auto-abort mission never becomes
 * active at all (mission_logic's acceptOffer); this kind has to, because
 * its special ship must exist to be found and boarded. `autoAbortOnBoard`
 * is the frozen marker that it is the deferred kind.
 *
 * SPLIT BETWEEN SIM AND CLIENT, along the line every other mission
 * transition already uses. The parts that are pure arithmetic on synced
 * components happen HERE, immediately and visibly on every peer:
 *
 *  - mïsn Flags2 0x0002, "Apply mission Pay on auto-abort" — the Refuel
 *    Trader's 2000 credits, which the trader hands over as they undock;
 *  - mïsn Flags 0x0008, "Mission takes away 100 units of fuel upon
 *    auto-abort" — the fuel you just gave them. Clamped at the tank, and
 *    the mission is not offered below 100 units in the first place (the
 *    same Bible line says so), so the clamp is belt and braces.
 *
 * The parts that need the mission UNIVERSE — running the OnAbort set
 * string, dropping the mission from the list, showing its popup — cannot
 * happen in the sim, which never reads mission game data. They are marked
 * `autoAbortPending`, and the owner's display sends them straight back as
 * an in-flight abort record (display/mission_info_plugin.ts
 * DeferredAutoAbortSystem), so the mission ends at the board, in flight,
 * as on the original (reference "The deferred (përs) auto-abort (R16),
 * wave 43"); the owner's next date advance runs any still pending
 * (mission_session's processInFlightMissions, the fallback).
 *
 * Everything here is guarded on the FIRST boarding, so a re-board (which
 * the one-plunder rule makes impossible today, but which is not something
 * to depend on) cannot pay twice.
 */
function rescueBoarded(active: ActiveMission, owner: Entity,
    ship: Entity): void {
    if (active.shipObjective?.goal === GOAL_RESCUE) {
        // Rescued: it is no longer a hulk, so it flies off — and the
        // in-system hold that kept it here to BE rescued goes with the
        // disable (system_hold.ts). Both are dropped together on purpose:
        // "stays put until refuelled" and "adrift until boarded" are the
        // same fact, and a ship that could move but not leave would be
        // the worst of the two.
        ship.components.delete(DisabledComponent);
        ship.components.delete(SystemHoldComponent);
    }
    if (!active.autoAbortOnBoard || active.autoAbortPending) {
        return;
    }
    active.autoAbortPending = true;
    if (active.autoAbortPay) {
        const credits = owner.components.get(CreditsComponent);
        if (credits) {
            credits.credits += active.autoAbortPay;
        }
    }
    // The same flag's other arithmetic reading: PayVal -40001..-40099
    // takes that percent of the player's cash instead of paying them
    // (mission_logic's autoAbortPayEffects froze the decoded percent).
    // Truncated and clamped exactly as completion's takePercent is.
    if (active.autoAbortTakePercent) {
        const credits = owner.components.get(CreditsComponent);
        if (credits) {
            credits.credits = Math.max(0, credits.credits - Math.trunc(
                credits.credits * active.autoAbortTakePercent / 100));
        }
    }
    if (active.autoAbortFuel) {
        const fuel = owner.components.get(FuelComponent);
        if (fuel) {
            fuel.current = Math.max(0, fuel.current - active.autoAbortFuel);
        }
    }
}

/**
 * Tracks a mission ship in its owner's objective and evaluates the
 * per-ship conditions that come from co-existence in the sim:
 * registration, disabling, boarding, and observation.
 *
 * BOARDING a live mission ship is settled by the boarding gate itself
 * (encounters/rescue_board.ts): the original never plunders one (reference
 * "Boarding live mission ships, wave 61"); its board retrieves the
 * PickupMode-2 cargo (credited there), is the deferred auto-abort rescue
 * (whose durable record is read below), or is a silent board that spends
 * it and credits nothing. A plunder record by the OWNER reaches the goal
 * code below only for the deferred rescue, a failed mission's ship (whose
 * goal is already lost) and the silent board (whose objective flag is
 * already set, so nothing is credited twice or picked up).
 *
 * `boarder === owner` is checked because the durable record names
 * whoever spent the hulk's one plunder, and that can be somebody else: a
 * rival player, or (in principle) an NPC pirate. Only the mission's own
 * player boarding it is progress. NPCs cannot in fact reach a mission
 * ship — gövt Flags 0x1000 plunders "non-mission" enemies only, and
 * npcPlunderEligible enforces that — but the goal must not depend on
 * that flag staying the way it is.
 *
 * GOAL_BOARD and GOAL_RESCUE are both OFFERED now (mission_ship_state's
 * goalSupported), on top of this evaluation: rescue targets spawn as
 * hulks and stay that way until boarded, and board targets stay in the
 * system until they have been (mission_ship_spawn's 'missionGoal' hold).
 */
const MissionShipTrackSystem = new System({
    name: 'MissionShipTrackSystem',
    args: [MissionShipComponent, UUID, Optional(MovementStateComponent),
        Optional(DisabledComponent), Optional(CloakComponent),
        Optional(CloakActiveComponent), Optional(BoardedComponent),
        Optional(ExplodingComponent), GetEntity, Entities,
        Optional(PendingMissionJumpComponent), TimeResource,
        GetWorld] as const,
    step(missionShip, uuid, movement, disabled, cloak, cloakActive, boarded,
        exploding, shipEntity, entities, jump, time, world) {
        const objective = objectiveOf(missionShip, entities);
        // Reserve the roster slot immediately, but don't credit observation
        // or other goals while the ship is still in hyperspace.
        if (objective) {
            registerShip(objective, uuid);
        }
        // Auto-abort ambushes have no objective and still need to arrive.
        if (jump) {
            jump.remainingMs -= time.delta_ms;
            if (jump.remainingMs <= 0) {
                shipEntity.components.delete(PendingMissionJumpComponent);
                shipEntity.components.set(MovementStateComponent,
                    { ...jump.movement });
                // Its hull, which waited for a position (#484): now, as for
                // any ship inserted fully formed, since a restore of this
                // tick derives it at once.
                deriveEntityComponents(world, shipEntity);
                // The arrival brake's starting cap, now: this system is
                // not ordered against EffectiveMovementPhysicsSystem, and
                // a MovementSystem step on the hull's own cap would clip
                // the arrival speed before the brake ever ran.
                const brake = shipEntity.components
                    .get(ArrivalBrakeComponent);
                const physics = shipEntity.components
                    .get(MovementPhysicsComponent);
                if (brake && physics) {
                    physics.maxVelocity = Math.max(physics.maxVelocity,
                        brake.fromSpeed);
                }
                // The batch is in the system (wave 54 / #413): a take-off
                // after a landing here finds it already there instead of
                // jumping it in again (mission_ship_spawn's
                // alreadyHereState). The owner's client clears it at
                // the next system entry by jump or gate.
                if (objective) {
                    objective.arrived = true;
                }
            }
            return;
        }
        if (!objective || !movement) {
            return;
        }
        // A ship DESTROYED outright is not a disabled one. Its armor drops
        // through the disable threshold on the way to zero, so
        // ShipDisableSystem marks the exploding wreck disabled too
        // (disabled_plugin.ts), and crediting that would let a ShipGoal 1
        // ("Disable but don't destroy them") mission be completed by
        // killing every ship — and never fail, since shipDied only fails a
        // ship that was not disabled first. A ship disabled on an earlier
        // tick keeps its credit when it is later destroyed. This system
        // steps before ShipDisableSystem, so a wreck is never seen disabled
        // before ShipZeroArmorSystem (end of the killing tick) has marked it
        // exploding; mission_ship_integration_test's "destroyed outright"
        // spec fails if that order ever flips.
        if (disabled && exploding === undefined) {
            shipDisabled(objective, uuid);
        }
        if (boarded?.plundered && boarded.boarder === missionShip.owner) {
            const first = !objective.live.get(uuid)?.boarded;
            shipBoarded(objective, uuid);
            const owner = entities.get(missionShip.owner);
            const active = owner?.components.get(MissionsComponent)
                ?.get(missionShip.mission);
            if (owner && active) {
                // mïsn PickupMode 2: boarding IS the pickup.
                pickUpOnBoarding(active, owner);
                if (first) {
                    rescueBoarded(active, owner, shipEntity);
                }
            }
        }
        // Observation: no cloak capability = observed by co-presence
        // (the owner inserted us into their own system); cloak-capable
        // ships must be seen up close while visible.
        //
        // "No cloak capability" is `canCloak: false`, NOT a missing
        // component: CloakProvider gives EVERY outfitted ship a
        // CloakComponent, a `canCloak: false` one when it owns no cloaking
        // device. Testing `!cloak` sent every ship down the proximity
        // branch, so an observe target counted only once the player came
        // within OBSERVE_RANGE of it. That stranded Matthew's "Auroran 19:
        // Observe Auroran Border" (nova:676) at 1 of 2: he crossed
        // SPC-1421 near one of the two cloakless Aurora Cruisers, and the
        // other, scattered far off (and since A12 free to leave), never
        // counted. Absent altogether (outfit data not cached yet, or no
        // outfits to derive from), nothing says it can cloak: co-presence.
        if (!cloak?.canCloak) {
            shipObserved(objective, uuid);
        } else if (isTargetable(cloakActive)) {
            const owner = entities.get(missionShip.owner)?.components
                .get(MovementStateComponent);
            if (owner && owner.position.subtract(movement.position)
                .lengthSquared <= OBSERVE_RANGE * OBSERVE_RANGE) {
                shipObserved(objective, uuid);
            }
        }
        // OUTSTANDING business only. A special ship is pinned in the
        // system while its mission still wants something from it
        // (mission_ship_spawn's 'missionGoal' hold); the moment the
        // objective is settled — the sample is aboard, the bounty is
        // collected, the goal has become unachievable — it is an ordinary
        // ship again and may fly off. The other hold reasons are released
        // by their own owners ('rescue' by rescueBoarded above,
        // 'shipOffer' by applyAcceptMission in mission_accept.ts), so only
        // ours is touched here. See system_hold.ts.
        if ((objective.complete || objective.failed)
            && shipEntity.components.get(SystemHoldComponent)?.reason
            === 'missionGoal') {
            shipEntity.components.delete(SystemHoldComponent);
        }
    },
    // NpcRespawnSystem is a #237 pin (shared: *): MissionShipPlugin
    // registers after NpcSpawnPlugin. The reinforcement fleet's arrival
    // (spawn/reinforcements.ts) runs between the two (shared: *).
    after: [TimeSystem, NpcRespawnSystem, ReinforcementArrivalSystem,
        DefenseFleetSystem],
});

/**
 * A mission ship died: goal bookkeeping (destroy/chase-off progress,
 * disable/escort failure). Must run before DeathAISystem deletes the
 * entity, or the departure sweep would misread the death as a
 * jump-out.
 */
const MissionShipDeathSystem = new System({
    name: 'MissionShipDeathSystem',
    events: [DeathEvent],
    args: [DeathEvent, MissionShipComponent, UUID, Entities] as const,
    step(_death, missionShip, uuid, entities) {
        const objective = objectiveOf(missionShip, entities);
        if (objective) {
            shipDied(objective, uuid);
        }
    },
    before: [DeathAISystem],
    // #237 pin (shared: *): among the DeathEvent handlers, after
    // reputation's attribution reset.
    after: [AttributionResetSystem],
});

/**
 * Sweeps each owner's tracked rosters for ships that vanished without
 * a death — NPC jump-outs and flee-departures delete the entity — and
 * credits them as chased off where that's the goal.
 */
const MissionShipDepartureSystem = new System({
    name: 'MissionShipDepartureSystem',
    args: [MissionsComponent, Entities] as const,
    step(missions, entities) {
        for (const active of missions.values()) {
            const objective = active.shipObjective;
            if (!objective || objective.live.size === 0) {
                continue;
            }
            for (const uuid of [...objective.live.keys()]) {
                if (!entities.has(uuid)) {
                    shipDeparted(objective, uuid);
                }
            }
        }
    },
    // MissionShipTrackSystem is a #237 pin (shared: *).
    after: [TimeSystem, MissionShipTrackSystem],
});

/**
 * Deletes mission ships whose owner is gone from the simulation or no
 * longer has the mission (see the despawn design in the module
 * comment).
 *
 * EXCEPT a ship whose owner's PEER left the room (`ownerDisconnected`,
 * stamped by removePeer — communication/peer_departure.ts): the
 * maintainer's ruling keeps every ship of a departed peer but its player
 * and escorts (#354), so it stays, unowned, for as long as its owner is
 * absent. What that changes, all of it deterministic (the flag is synced
 * state): such a ship no longer despawns with its owner's disconnect;
 * while the owner is away its goal tracking is idle (objectiveOf finds no
 * owner, exactly as before), any SystemHold keeps it in the system, and it
 * is otherwise an ordinary unowned ship anybody may fight or board. When
 * the owner's ship is back under the same uuid (a reconnect's re-entry, or
 * a lift-off of the ship it was docked with) the flag is cleared here and
 * the ordinary tether resumes — a mission that ended meanwhile sweeps it
 * on that same tick.
 */
const MissionShipCleanupSystem = new System({
    name: 'MissionShipCleanupSystem',
    args: [MissionShipComponent, UUID, Entities, GetEntity] as const,
    step(missionShip, uuid, entities, shipEntity) {
        const owner = entities.get(missionShip.owner);
        if (!owner) {
            if (missionShip.ownerDisconnected) {
                return;
            }
            entities.delete(uuid);
            return;
        }
        if (missionShip.ownerDisconnected) {
            // The owner is back: the tether resumes (replaced, not
            // mutated in place — snapshots may share the object).
            const { ownerDisconnected: _cleared, ...tethered } = missionShip;
            missionShip = tethered;
            shipEntity.components.set(MissionShipComponent, tethered);
        }
        if (missionShip.untethered) {
            return;
        }
        const missions = owner.components.get(MissionsComponent);
        if (!missions || !missions.has(missionShip.mission)) {
            entities.delete(uuid);
        }
    },
    // MissionShipDepartureSystem is a #237 pin (shared: *).
    after: [TimeSystem, MissionShipDepartureSystem],
});

/**
 * Player-loss mission failure (mïsn Flags2 0x0004,
 * failIfPlayerDisabledOrDestroyed). The disabled and destroyed cases
 * are wired below off the shared DisabledComponent / DeathEvent. The
 * sibling mïsn Flags 0x0020 flag, failIfScanned, is applied by the AI 4
 * contraband scan (npc/contraband_scan.ts), which marks the mission
 * failed the same way.
 *
 * Marks every active mission with the failIfPlayerDisabledOrDestroyed
 * flag as failed. The flag was frozen onto the ActiveMission at accept
 * time, so the sim never needs the mission game data. Returns whether
 * anything changed (so callers can avoid touching the component
 * needlessly). Idempotent: an already-failed mission stays failed.
 */
function failPlayerMissionsOnLoss(missions: Missions): boolean {
    let changed = false;
    for (const active of missions.values()) {
        if (active.failIfPlayerDisabledOrDestroyed && !active.failed) {
            active.failed = true;
            active.failCause = 'lost';
            changed = true;
        }
    }
    return changed;
}

/**
 * Fails the owner's flagged missions when the owner's ship becomes
 * disabled (mïsn Flags2 0x0004). Runs on every peer identically off the
 * shared DisabledComponent; the owner's client then runs the actual
 * OnFailure at once (the `missionSetString` record,
 * mission_set_string_record.ts), the next landing being the fallback
 * (processLanding reads active.failed), as for special-ship goal
 * failures.
 */
const MissionPlayerDisabledSystem = new System({
    name: 'MissionPlayerDisabledSystem',
    args: [MissionsComponent, DisabledComponent] as const,
    step(missions) {
        failPlayerMissionsOnLoss(missions);
    },
    // MissionShipCleanupSystem is a #237 pin (shared: *).
    after: [TimeSystem, MissionShipCleanupSystem],
    // #237 pin (shared: *): MissionShipPlugin registers before
    // PlayerEscortPlugin.
    before: [MarkPlayerEscortsSystem],
});

/**
 * Fails the owner's flagged missions when the owner's ship is destroyed
 * (mïsn Flags2 0x0004). Runs before DeathAISystem deletes the entity so
 * the mission state — which rides on that same entity — is still
 * mutable. (For players the ship isn't deleted; an escape pod respawns
 * it, carrying the now-failed missions to the next landing.)
 */
const MissionPlayerDeathSystem = new System({
    name: 'MissionPlayerDeathSystem',
    events: [DeathEvent],
    args: [DeathEvent, MissionsComponent] as const,
    step(_death, missions) {
        failPlayerMissionsOnLoss(missions);
    },
    // ShipExplosionBlastSystem is a #237 pin (shared: *): MissionShipPlugin
    // registers before ShipExplosionPlugin.
    before: [DeathAISystem, ShipExplosionBlastSystem],
    // #237 pin (shared: *): among the DeathEvent handlers.
    after: [MissionShipDeathSystem],
});

export const MissionShipPlugin: Plugin = {
    name: 'MissionShipPlugin',
    build(world) {
        const serializer = world.resources.get(SerializerResource);
        serializer?.addComponent(MissionShipComponent, MissionShipType);
        serializer?.addComponent(PendingMissionJumpComponent, PendingMissionJumpType);
        // Registered here rather than in a plugin of its own: it is
        // written by applyAcceptMission and READ BY THE DISPLAY (the
        // hail / boarding offer plugins refuse to re-offer from a hull
        // whose offer is spent), and only a registered component crosses
        // the bridge into the display world at all.
        serializer?.addComponent(ShipOfferSpentComponent, ShipOfferSpentType);
        world.addSystem(MissionShipTrackSystem);
        world.addSystem(MissionShipDeathSystem);
        world.addSystem(MissionShipDepartureSystem);
        world.addSystem(MissionShipCleanupSystem);
        world.addSystem(MissionPlayerDisabledSystem);
        world.addSystem(MissionPlayerDeathSystem);
    },
};
