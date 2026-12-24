import * as t from 'io-ts';
import { Emit, Entities, GetEntity, UUID } from 'nova_ecs/arg_types';
import { EcsEvent } from 'nova_ecs/events';
import { Vector } from 'nova_ecs/datatypes/vector';
import { Optional } from 'nova_ecs/optional';
import { Plugin } from 'nova_ecs/plugin';
import { MovementPhysicsComponent, MovementStateComponent, MovementSystem, MovementType } from 'nova_ecs/plugins/movement_plugin';
import { RandomResource } from 'nova_ecs/plugins/random_plugin';
import { SerializerResource } from 'nova_ecs/plugins/serializer_plugin';
import { TimeResource, TimeSystem } from 'nova_ecs/plugins/time_plugin';
import { System } from 'nova_ecs/system';
import { EffectiveMovementPhysicsSystem, GravitySystem } from '../travel/index.js';
import { BayLaunchBrakeSystem, ReturnAI } from '../escorts/index.js';
import { CloakActiveComponent, CLOAK_OFF_SOUND } from '../ship/index.js';
import { IonizationRechargeSystem, ZeroArmorEvent } from '../ship/index.js';
import { BlastEndSystem } from '../combat/index.js';
import { EscortCommandBehaviorSystem, EscortCommandInputSystem } from '../escorts/index.js';
import { EscortLandingSystem } from '../escorts/index.js';
import { FollowAI } from '../npc/index.js';
import { deriveRepair, DisabledComponent, DisabledState, disabledCoastSpeed, isBelowDisableThreshold, repairedArmor, RepairComponent, rollRepairTime } from '../ship/index.js';
import { registerEntityDeriver } from '../core/index.js';
import { SimulationGameDataResource } from '../core/index.js';
import { ArmorComponent, ExplodingComponent, ShieldComponent } from '../ship/index.js';
import {
    FormationCarrySystem, FormationSystem, NpcAfterburnerSystem, NpcSteeringSystem,
} from '../npc/index.js';
import { OutfitsStateComponent } from '../ship/index.js';
import { ProvideFromCache } from '../core/index.js';
import { ControlledByComponent, PlayerEscortComponent, ShipControlEvent, ShipControlStateComponent } from '../player/index.js';
import { escortDisabledLeavesFleetCargo } from '../ship/index.js';
import { ControlShipSystem } from '../travel/index.js';
import { ShipDataComponent, ShipPhysicsComponent, StellarDefenderComponent } from '../ship/index.js';
import {
    JumpComponent, JumpRouteComponent, JumpSequenceSystem, WARP_UP_SOUND,
} from '../travel/index.js';
import { PlayerSoundEvent } from '../core/index.js';
import { registerSimulationBridgeEvent } from '../../communication/simulation_bridge_events.js';

/**
 * Ship disabling — see disabled_component.ts for the overview, the
 * component, the tuning constants, and the pure transition helpers. This
 * module owns the systems:
 *
 *  - RepairProvider/RepairDeriver: the ModType 49 repair-system
 *    capability, derived from outfits like CloakComponent.
 *  - ShipDisableSystem: the enter/leave transitions (threshold entry,
 *    forced decloak, repair-time roll; self-repair and outside-repair
 *    exit).
 *  - JumpDisableCancelSystem: the disabled-cancels-jump rule — a ship
 *    disabled at any stage of a hyperspace jump stops dead and loses the
 *    jump, for every ship in the game.
 *  - DisabledMovementSystem: erases all steering/thrust the control, AI,
 *    formation, jump, and afterburner systems wrote this tick and slows
 *    the hulk to rest.
 *  - SelfDestructSystem: the player's escape hatch — destroys the ship
 *    through the normal zero-armor death path whether or not disabled.
 *
 * What is deliberately NOT gated here: escort commands (a disabled ship
 * can still direct its escorts, per the Bible) and target cycling.
 * The other suspended capabilities live with their owners: weapon fire
 * (weapon_plugin), cloak toggling (cloak_plugin), shield/armor/fuel
 * recharge (health_plugin), hyperspace jump initiation (jump_plugin),
 * NPC target validity (npc_ai_plugin), running lights and target corners
 * (display).
 */

/**
 * Emitted (targeted at the ship) when a PLAYER-controlled ship becomes
 * disabled, so that player's status line can say "Ship disabled." (stock
 * STR# 2002 0-based 286, verbatim; reference "A disabled player (A10),
 * wave 37", finding 3: printed at the moment of the disable). NPC
 * disables emit nothing (no line names them). Display only: never
 * mutates the simulation.
 *
 * `jumpCollapsed` is set when the disable cuts a hyperspace jump short
 * (JumpDisableCancelSystem drops it on this same tick): the line is then
 * "Ship disabled - hyperspace field collapsed." (stock STR# 2002 0-based
 * 34) in place of "Ship disabled." (reference "Jump phases and fuel (U8),
 * wave 38", finding 4). Bridge events never cross the room protocol.
 */
export interface ShipDisabled {
    jumpCollapsed?: true;
}
export const ShipDisabledEvent = new EcsEvent<ShipDisabled>('ShipDisabledEvent');
export const ShipDisabledEventType = t.partial({
    jumpCollapsed: t.literal(true),
});
registerSimulationBridgeEvent({ event: ShipDisabledEvent });

/**
 * Emitted (targeted at the ship) when a PLAYER-controlled ship repairs
 * itself out of the disabled state — the repair-system outfit (oütf
 * ModType 49), the only self-repair since NovaJS's inherent player
 * repair was removed (Forgejo #383) — so that player's status line can
 * say "Propulsion systems repaired." (stock STR# 2002 0-based 36,
 * verbatim; reference
 * "Wave-37 leftovers, wave 38", A10: printed at the repair, both runs).
 * Not emitted for an outside repair (a hail assist, a capture, a death's
 * refill), nor for an NPC, nor while the ship is dying (no repair happens
 * then at all). Display only: never mutates the simulation.
 */
export const ShipRepairedEvent =
    new EcsEvent<Record<string, never>>('ShipRepairedEvent');
export const ShipRepairedEventType = t.type({});
registerSimulationBridgeEvent({ event: ShipRepairedEvent });

const RepairProvider = ProvideFromCache({
    name: 'RepairProvider',
    provided: RepairComponent,
    update: [OutfitsStateComponent],
    args: [OutfitsStateComponent, SimulationGameDataResource] as const,
    factory: deriveRepair,
    // #237 pin: the pair no longer shares state (the provider declares
    // its write with SetComponent now), but the edge carries the
    // transitive order — DisabledPlugin registers after IonizedPlugin,
    // whose recharge IonizedSystem drags down here.
    after: [IonizationRechargeSystem],
});

/**
 * Enter/leave transitions for the disabled state.
 *
 * Entry (armor at or below the ship's disable threshold): attaches
 * DisabledComponent with the rolled self-repair time and force-decloaks
 * through the same state+sound transition the existing decloak paths use
 * (CloakDrainSystem / CloakDecloakOnHitSystem), exactly once.
 *
 * Exit: self-repair at the rolled time (armor restored to slightly above
 * the threshold — repairedArmor), or any outside cause that lifts armor
 * back above the threshold. Removing the component resumes every gated
 * system at once. A player death/respawn (armor restored to max) exits
 * the same way. Neither exit is taken while the ship is DYING
 * (ExplodingComponent): a wreck stays disabled until its death is handled.
 */
export const ShipDisableSystem = new System({
    name: 'ShipDisableSystem',
    args: [ArmorComponent, ShipDataComponent, RepairComponent, TimeResource,
        RandomResource, Optional(ControlledByComponent),
        Optional(CloakActiveComponent), Optional(ExplodingComponent),
        GetEntity, UUID, Emit, Entities] as const,
    step(armor, shipData, repair, time, random, controlledBy, cloakActive,
        exploding, entity, uuid, emit, entities) {
        const disabled = entity.components.get(DisabledComponent);
        const fraction = shipData.disableArmorFraction;

        if (!disabled) {
            // A stellar's defence ship is never disabled (Matthew's ruling
            // on #353: "Defence fleet ships can not be disabled (they
            // ignore the disabledAt number)"); it fights on until its
            // armor is gone. Its bay fighters are ordinary ships here.
            if (!isBelowDisableThreshold(armor, fraction)
                || entity.components.has(StellarDefenderComponent)) {
                return;
            }
            entity.components.set(DisabledComponent, {
                repairAt: rollRepairTime(time.time, repair.hasRepairSystem,
                    () => random.next()),
            });
            if (controlledBy !== undefined) {
                // A jump still in its origin system collapses this tick
                // (JumpDisableCancelSystem, ordered after this one). At
                // 'arriving' the hop was already flown: no collapse.
                const jump = entity.components.get(JumpComponent);
                emit(ShipDisabledEvent,
                    jump !== undefined && jump.stage !== 'arriving'
                        ? { jumpCollapsed: true } : {},
                    [uuid]);
            }
            // A player's cargo escort leaves the fleet's goods pool as it is
            // disabled, its share rounded up going with it (reference
            // "Fleet cargo ... cargofirst", backlog follow-up, blc_kill).
            const escortOf = entity.components.get(PlayerEscortComponent)
                ?.player;
            if (escortOf !== undefined) {
                escortDisabledLeavesFleetCargo(entities, escortOf, uuid);
            }
            // Disabling drops the cloak through the existing decloak
            // transition (state flip + one cloak-off sound).
            if (cloakActive?.active) {
                cloakActive.active = false;
                emit(PlayerSoundEvent, { id: CLOAK_OFF_SOUND }, [uuid]);
            }
            return;
        }

        // A spawn-disabled hulk keeps full armor yet stays disabled: only
        // an external repair that DELETES the component (boarding) brings
        // it back online, so the threshold rules below don't apply. Any
        // future repair path that should revive hulks (e.g. NPC roadside
        // assistance) must delete DisabledComponent itself — writing
        // armor can never lift a hulk (review note L3).
        if (disabled.hulk) {
            return;
        }

        // A DYING ship never comes back online: not by its repair outfit,
        // not by armor written back above the threshold (a hail assist
        // arriving alongside the wreck), nothing. Its repair time may
        // well fall inside the explosion — a ship disabled 10 s earlier
        // and finished off just before its Repair Droids came due —
        // and before this gate that repair landed mid-explosion: armor
        // to 34%, thrust, turning, fire and recharge back on for the
        // rest of the death sequence, and "Propulsion systems repaired."
        // on a player's status line (Matthew's playtest). The death ends
        // it: an NPC is removed, and a player's respawn refill (armor to
        // max, after ExplodingClearedSystem) lifts the disable through
        // the outside-repair exit below on the next tick.
        if (exploding !== undefined) {
            return;
        }

        // Outside repair (boarding, death-respawn refill, plug effects):
        // armor back above the threshold re-enables the ship.
        if (!isBelowDisableThreshold(armor, fraction)) {
            entity.components.delete(DisabledComponent);
            return;
        }

        // Self-repair (the ModType 49 outfit only; a player without one
        // stays disabled, #383): at the rolled time, restore armor to
        // slightly above the threshold and bring all systems back online.
        if (disabled.repairAt !== null && time.time >= disabled.repairAt) {
            armor.current = repairedArmor(armor.max, fraction);
            entity.components.delete(DisabledComponent);
            if (controlledBy !== undefined) {
                emit(ShipRepairedEvent, {}, [uuid]);
            }
        }
    },
    // RepairProvider is a #237 pin (shared: RepairComponent,
    // OutfitsStateComponent).
    after: [TimeSystem, RepairProvider],
});

/**
 * DISABLED CANCELS THE JUMP. Matthew's ruling, which is the original
 * game's behavior and applies to EVERY ship: "if a ship is disabled during
 * any part of its jump, including accelerating out of the system, it
 * immediately stops (zero velocity) and the jump is cancelled."
 *
 * So: one rule, stated once, for players, escorts, and NPCs alike, at
 * every stage of the sequence.
 *
 *  - THE JUMP IS GONE, not paused. There is no resume: a repaired ship
 *    decides again from scratch — a player presses jump (PlayerJumpControl
 *    polls the held key every tick, so even holding it through the repair
 *    works), an NPC re-enters through its normal AI (npc_ai_plugin's
 *    depart/flee modes call departByJump again), an escort re-enters only
 *    if its player is still mid-jump when it comes back online.
 *  - IT STOPS DEAD. Zero velocity, on the spot — not the gradual coast
 *    DisabledMovementSystem gives an ordinary hulk. The original stops the
 *    ship, and a hyperdrive burn is exactly the case where the difference
 *    shows: a ship two seconds into its departure acceleration is moving
 *    far faster than any sane deceleration would bleed off before it left
 *    the screen. DisabledMovementSystem still runs afterwards and keeps it
 *    at rest.
 *  - THE ROUTE IS PUT BACK, unless the hop was already FLOWN. beginJump
 *    SHIFTS the destination off JumpRouteComponent when it starts, so a
 *    cancelled jump has to unshift it or the repaired ship's next jump
 *    would silently skip a hop and fly somewhere the pilot never chose. The
 *    exception is stage 'arriving', which runs in the destination system:
 *    see the unshift below. Fuel needs no such care: it is only charged at
 *    departure, which never happened.
 *
 * ORDERING is the substance of the rule. `after: [ShipDisableSystem]` sees
 * a ship disabled on THIS tick, and `before: [JumpSequenceSystem]` means
 * the sequence never gets to advance — so a ship disabled on the very tick
 * its departure burn would have ended cannot still warp out. The two edges
 * together are what make "at every stage, including accelerating out"
 * true rather than nearly true.
 *
 * WHY HERE. It needs both ends of that ordering, and this module already
 * owns the disabled state's ordering against every gameplay system it
 * switches off (see DisabledMovementSystem's `after` list, and the
 * JumpSequenceSystem import it already carries). jump_plugin cannot hold
 * it: importing ShipDisableSystem from there would cycle. Its own module
 * would need its own plugin registration for one small system.
 *
 * FOLLOWERS cost nothing here. A ship following this one's jump watches
 * the leader's JumpComponent (JumpSequenceSystem, which runs after this),
 * so cancelling a player's jump cancels their whole flock's on the same
 * tick — "if the parent ship is disabled mid-jump, escorts should not
 * jump" — with no escort knowledge in this module at all.
 */
export const JumpDisableCancelSystem = new System({
    name: 'JumpDisableCancelSystem',
    args: [DisabledComponent, JumpComponent, MovementStateComponent,
        ShipPhysicsComponent, Optional(JumpRouteComponent), GetEntity, UUID,
        Emit] as const,
    step(_disabled, jump, movement, _shipPhysics, jumpRoute, entity, uuid,
        emit) {
        entity.components.delete(JumpComponent);
        // Stopped dead, exactly as the original does.
        movement.velocity = new Vector(0, 0);
        movement.targetSpeed = 0;
        movement.accelerating = 0;
        movement.turning = 0;
        movement.turnTo = null;
        movement.turnBack = false;
        // Give the destination back to the route. A FOLLOWER never took
        // one (beginFollowJump copies the leader's heading and consumes
        // nothing), and a vanishing NPC has no route at all (and names no
        // real destination to give back — see VANISH_DESTINATION).
        //
        // NOT AT STAGE 'arriving'. That stage runs in the DESTINATION
        // system: the hop was flown, and the ship is sitting in it. Giving
        // it back points the route at the system the ship is already in,
        // and the next jump leaves and re-enters it — the pilot enters one
        // system twice along a single route (Matthew's playtest,
        // 2026-08-17). Nothing is lost by keeping it off: the hop is
        // reached, and the rest of the route is untouched.
        // A multi-jump took all its hops, so all of them come back: its
        // destination alone is no link of this system, and
        // JumpRouteReconcileSystem would drop it.
        const hops = [...jump.via ?? [], jump.to];
        if (jump.follows === undefined && !jump.vanish
            && jump.stage !== 'arriving' && jumpRoute
            && !hops.every((hop, i) => jumpRoute.route[i] === hop)) {
            jumpRoute.route.unshift(...hops);
        }
        // Clip the warp-up. It starts on the jump clock (a few frames
        // after a press from rest) and runs to the departure that now
        // will not happen, so without this it rings on over a ship that
        // is dead in space. Before it has started there is nothing to
        // clip, and stopping nothing is harmless. Self-only, like every
        // warp sound: the display plays it for the local player's own ship
        // and nobody else's.
        if (jump.stage !== 'arriving') {
            emit(PlayerSoundEvent, { id: WARP_UP_SOUND, stop: true }, [uuid]);
        }
    },
    // No TimeSystem edge: this reads no clock. The two edges it does
    // declare are the rule (see above), and ShipDisableSystem already
    // carries the ordering against the tick's time advance.
    after: [ShipDisableSystem],
    // BlastEndSystem is a #237 pin (shared: *): DisabledPlugin registers
    // before BlastPlugin.
    before: [JumpSequenceSystem, BlastEndSystem],
});

/**
 * A disabled ship is dead in space: no thrust, no turning. Runs after
 * every system that writes movement intent (player controls, NPC
 * steering, formation keeping, the jump sequence, the afterburner) and
 * erases whatever they wrote, then lets the hulk coast to rest: its speed
 * decays exponentially (disabledCoastSpeed, tau
 * DISABLED_COAST_TIME_CONSTANT_S, measured on the original in reference
 * "A disabled ship's coast, wave 25") and snaps to zero below
 * DISABLED_REST_SPEED. The direction is kept.
 *
 * AN INERTIALESS HULK COASTS THE SAME WAY. MovementSystem flies an
 * inertialess hull toward its heading at `targetSpeed`, which no thrust
 * change touches once the ship is dead (accelerating is zeroed above, and
 * an inertialess hull holds its speed until it brakes). Left alone that
 * pull undid the drag every step: a disabled Hyperioid or Raven kept
 * cruising at its pre-disable speed indefinitely (still 90 / 101 px/s 20 s
 * after the last hit). Its targetSpeed now follows the coasted speed, so
 * the pull has nothing to restore and the hulk comes to rest on the
 * measured coast; a hull repaired mid-coast keeps the speed it has, as an
 * inertialess hull does. GUESS: the coast was measured on an inertial
 * hull only. Inertial hulls never read targetSpeed and are left alone.
 */
export const DisabledMovementSystem = new System({
    name: 'DisabledMovementSystem',
    args: [DisabledComponent, MovementStateComponent, TimeResource,
        Optional(MovementPhysicsComponent)] as const,
    step(_disabled, movement, time, physics) {
        movement.accelerating = 0;
        movement.turning = 0;
        movement.turnBack = false;
        movement.turnTo = null;

        const speed = movement.velocity.length;
        let next = 0;
        if (speed > 0) {
            next = disabledCoastSpeed(speed, time.delta_s);
            // Replace (never mutate in place) the velocity vector.
            movement.velocity = next <= 0
                ? new Vector(0, 0)
                : movement.velocity.scale(next / speed);
        }
        if (physics?.movementType === MovementType.INERTIALESS) {
            movement.targetSpeed = next;
        }
    },
    after: [TimeSystem, ShipDisableSystem, ControlShipSystem,
        JumpSequenceSystem, EffectiveMovementPhysicsSystem,
        NpcSteeringSystem, NpcAfterburnerSystem, FormationSystem,
        FormationCarrySystem, EscortCommandBehaviorSystem,
        EscortLandingSystem, ReturnAI, FollowAI,
        // A hulk in a gravity well is pulled, then coasts (GUESS: not
        // measured on a disabled ship).
        GravitySystem,
        // The launch brake leaves a disabled fighter alone (it would pull
        // the hulk toward its carrier's velocity, disfighter); the edge
        // only keeps the order fixed.
        BayLaunchBrakeSystem],
    before: [MovementSystem],
});

/**
 * The self-destruct keybind (Alt+Shift+Minus): destroys the pilot's own
 * ship through the normal zero-armor death path (ZeroArmorEvent ->
 * exploding -> DeathEvent -> respawn for players). Works whether or not
 * the ship is disabled — it exists as the escape hatch for a disabled
 * ship with no repair coming. Deliberately not gated on
 * DisabledComponent.
 */
export const SelfDestructSystem = new System({
    name: 'SelfDestructSystem',
    events: [ShipControlEvent],
    args: [ShipControlStateComponent, ArmorComponent,
        Optional(ShieldComponent), TimeResource, UUID, Emit] as const,
    step(controlState, armor, shield, time, uuid, emit) {
        if (controlState.get('selfDestruct') !== 'start') {
            return;
        }
        if (shield) {
            shield.current = shield.min;
        }
        armor.current = 0;
        // The same event DamageSystem emits when damage zeroes armor.
        emit(ZeroArmorEvent, time, [uuid]);
    },
    // #237 pin (shared: ShipControlState, Armor, Shield): among the
    // ShipControlEvent handlers, after escorts' command input.
    after: [EscortCommandInputSystem],
});

export const DisabledPlugin: Plugin = {
    name: 'DisabledPlugin',
    build(world) {
        world.addComponent(DisabledComponent);
        world.addComponent(RepairComponent);

        // Real simulation state: rollback snapshots and wire baselines
        // carry it through the default codec path (like NpcComponent).
        world.resources.get(SerializerResource)
            ?.addComponent(DisabledComponent, DisabledState);
        world.resources.get(SerializerResource)
            ?.addEvent(ShipDisabledEvent, ShipDisabledEventType);
        world.resources.get(SerializerResource)
            ?.addEvent(ShipRepairedEvent, ShipRepairedEventType);

        // The repair capability is derived from owned outfits and
        // re-derived wherever a full entity is built (staged insertion,
        // snapshot restore) — the CloakComponent model. It is skipped
        // from snapshots (snapshot_policies.ts).
        registerEntityDeriver(world, {
            name: 'RepairDeriver',
            provided: RepairComponent,
            requires: [OutfitsStateComponent],
            derive: (entity, gameData) => deriveRepair(
                entity.components.get(OutfitsStateComponent)!, gameData),
        });

        world.addSystem(RepairProvider);
        world.addSystem(ShipDisableSystem);
        world.addSystem(JumpDisableCancelSystem);
        world.addSystem(DisabledMovementSystem);
        world.addSystem(SelfDestructSystem);
    },
};
