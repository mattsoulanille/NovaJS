import { Entities, GetEntity, GetWorld, UUID } from 'nova_ecs/arg_types';
import { Optional } from 'nova_ecs/optional';
import {
    MovementPhysicsComponent, MovementStateComponent, MovementSystem,
} from 'nova_ecs/plugins/movement_plugin';
import { TimeResource, TimeSystem } from 'nova_ecs/plugins/time_plugin';
import { Query } from 'nova_ecs/query';
import { ShipData } from 'novadatainterface/ship_data';
import { System } from 'nova_ecs/system';
import { World } from 'nova_ecs/world';
import {
    BayFighterComponent, CloakActiveComponent, CloakComponent,
    DisabledComponent, isCloaked,
} from '../ship/index.js';
import { EscortCommandComponent } from '../player/index.js';
import {
    EffectiveMovementPhysicsSystem, GravitySystem, JumpComponent,
} from '../travel/index.js';
import { NpcAfterburnerSystem } from './npc_afterburner.js';
import { NpcComponent } from './npc_component.js';
import { NpcDecisionSystem } from './npc_decision.js';
import {
    Formation, FormationComponent, formationJoinSpeedCap, formationRanks,
    formationSpacing, offFormationBusiness, steerFormation,
} from './npc_formation.js';
import { EscortLandingComponent } from '../player/index.js';
import { lostLeaderGoal, steerLostLeaderHold } from './lost_leader.js';
import { inertialessPhysics } from './inertialess_steering.js';
import { ShipDataComponent, ShipPhysicsComponent, unchargedTurnRate } from '../ship/index.js';

/**
 * Station-keeping for ships holding a formation slot (the geometry and the
 * follower controller are in npc_formation.ts).
 */

/** Every formation member, with its hull's data for the group spacing
 * (ShipData.spriteFrameWidth), whether it is a bay fighter (they rank
 * behind the hired escorts, reference F1c) and whether it is disabled
 * (it holds no station while it is: formationMembers). */
export const AllFormationsQuery = new Query(
    [FormationComponent, Optional(ShipDataComponent),
        Optional(BayFighterComponent), Optional(DisabledComponent)] as const);

/**
 * The followers of `leader` that hold a station in its formation: every
 * formation on it EXCEPT the disabled ones (Matthew, 2026-11-27: "Ships
 * that are disabled should no longer take a 'slot' in the escort formation
 * (until they're repaired)"). A disabled follower drifts where it was hit
 * (FormationSystem's own bail), so keeping its rank left a hole in the V
 * that the others flew round; dropped from the ranks, the count and the
 * group spacing, the rest close up on the next tick to the smaller
 * count's layout.
 *
 * It KEEPS its FormationComponent and its persistent slot number, so
 * nextFormationSlot (a max over every formation, disabled or not) never
 * hands that number to a newcomer, and when it is repaired it ranks again
 * by that same slot and the group re-flows back to the order it had. Every
 * repair path just deletes DisabledComponent, so none needs to know about
 * formations: the ModType 49 self-repair timer and armor restored from
 * outside (disabled_plugin), a boarding repair or capture (boarding_plugin),
 * a landed restock (escort_restock), an escort upgrade's hull swap
 * (escort_action). Deterministic: a filter on synced components, then
 * formationRanks' tie-free sort.
 */
export function formationMembers(
    allFormations: ReadonlyArray<readonly [Formation, ShipData | undefined,
        unknown, unknown]>, leader: string) {
    return allFormations.filter(([other, , , disabled]) =>
        other.leader === leader && disabled === undefined);
}

interface FormationGroupInfo {
    rankBySlot: Map<number, number>;
    count: number;
    maxSiblingFrameWidth: number;
}

interface FormationGroupCache {
    serial: number;
    allFormations: unknown;
    byLeader: Map<string, FormationGroupInfo>;
}

const formationGroupCaches = new WeakMap<World, FormationGroupCache>();

function formationGroupFor(
    world: World,
    allFormations: ReadonlyArray<readonly [Formation, ShipData | undefined,
        unknown, unknown]>,
    leader: string): FormationGroupInfo | undefined {
    let cache = formationGroupCaches.get(world);
    if (!cache || cache.serial !== world.stepSerial
        || cache.allFormations !== allFormations) {
        const grouped = new Map<string, {
            entries: Array<readonly [number, boolean]>;
            maxSiblingFrameWidth: number;
        }>();
        for (let i = 0; i < allFormations.length; i++) {
            const [other, shipData, fighter, disabled] = allFormations[i];
            if (disabled !== undefined) {
                continue;
            }
            let bucket = grouped.get(other.leader);
            if (!bucket) {
                bucket = { entries: [], maxSiblingFrameWidth: 0 };
                grouped.set(other.leader, bucket);
            }
            bucket.entries.push([other.slot, fighter !== undefined]);
            const w = shipData?.spriteFrameWidth ?? 0;
            if (w > bucket.maxSiblingFrameWidth) {
                bucket.maxSiblingFrameWidth = w;
            }
        }
        const byLeader = new Map<string, FormationGroupInfo>();
        for (const [leaderId, bucket] of grouped) {
            const ranked = formationRanks(bucket.entries);
            const rankBySlot = new Map<number, number>();
            for (let i = 0; i < ranked.length; i++) {
                rankBySlot.set(ranked[i], i);
            }
            byLeader.set(leaderId, {
                rankBySlot,
                count: ranked.length,
                maxSiblingFrameWidth: bucket.maxSiblingFrameWidth,
            });
        }
        cache = { serial: world.stepSerial, allFormations, byLeader };
        formationGroupCaches.set(world, cache);
    }
    return cache.byLeader.get(leader);
}

export const FormationSystem = new System({
    name: 'FormationSystem',
    args: [FormationComponent, MovementStateComponent, ShipPhysicsComponent,
        Optional(NpcComponent), Optional(EscortCommandComponent),
        Optional(EscortLandingComponent), Optional(JumpComponent),
        Optional(DisabledComponent), Optional(MovementPhysicsComponent),
        AllFormationsQuery, TimeResource, Entities, GetEntity, GetWorld, UUID] as const,
    step(formation, movement, physics, npc, escortCommand, landing, jump,
        disabled, movementPhysics, allFormations, time, entities, entity, world) {
        // The carry holds only on a tick steerFormation carries it: every
        // other path (the bails below, the lost leader) leaves it off.
        const wasCarried = formation.carried === true;
        delete formation.carried;
        // A launched bay fighter's join (formationJoinSpeedCap) lasts only
        // while it keeps station and is not yet carried: every bail below
        // (and the lost leader) ends it for good.
        const wasJoining = formation.joining === true;
        delete formation.joining;
        if (disabled) {
            // A hulk drifts. DisabledMovementSystem runs after this one and
            // erases steering intent, but the RCS regime writes
            // movement.velocity DIRECTLY — and all that erasure does to a
            // direct velocity write is bleed a little of it off (the
            // coast's drag, disabledCoastSpeed), which is exactly the
            // station-keeping nudge again next tick. So a disabled escort held its slot,
            // matching its leader's course while dead in space. Ordering
            // cannot fix that (same reason the jump bail below exists); the
            // gate has to be here, before anything is written.
            return;
        }
        if (landing) {
            // Following the player down to a planet: EscortLandingSystem
            // owns this ship's steering until it lands.
            return;
        }
        if (jump) {
            // Committed to a hyperspace jump — an escort warping out with
            // its player, or a formation leader of its own doing so.
            // JumpSequenceSystem owns the steering until the ship leaves.
            // Station-keeping must not run alongside it: the RCS regime
            // nudges velocity DIRECTLY, so ordering alone would not stop a
            // ship that is supposed to be holding still for its spin-up
            // from creeping toward its slot. Same bail NpcSteeringSystem
            // takes, for the same reason.
            return;
        }
        // Engaged escorts fight (or go plundering; a fleet escort never
        // scans, npc_decision.ts case 4); FormationSystem only holds
        // station. The same list as
        // NpcSteeringSystem's (offFormationBusiness).
        if (npc && !escortCommand && offFormationBusiness(npc.mode)) {
            return;
        }
        // Player-commanded escorts: station-keep only while the
        // command is formation (or defend with no intruder engaged, or
        // attack given with no target) — the command behavior system
        // steers everything else.
        if (escortCommand && !(escortCommand.command === 'formation'
            || ((escortCommand.command === 'defend'
                || escortCommand.command === 'attack')
                && escortCommand.target === undefined))) {
            return;
        }
        const leaderEntity = entities.get(formation.leader);
        const leader = leaderEntity?.components.get(MovementStateComponent);
        if (!leader) {
            // Leader gone: escorts revert to their own AI (the
            // decision system re-plans since mode stays whatever it
            // was); bay fighters are handed back to bay_plugin, which
            // watches for this.
            entity.components.delete(FormationComponent);
            return;
        }
        // The ship's persistent slot number is only an ORDER; its
        // station comes from its rank among the live same-leader
        // followers: hired escorts first, then bay fighters, each by slot
        // (formationRanks, reference F1c). Deterministic (sorting synced
        // values) and cheap (formations are tiny); an escort leaving
        // moves the ones behind it up and re-flows the group to the new
        // count's layout.
        // Disabled followers hold no station (formationMembers): this one
        // returned above, and its disabled siblings do not count.
        const group = formationGroupFor(world, allFormations, formation.leader);
        const rank = group?.rankBySlot.get(formation.slot) ?? -1;
        const siblingCount = group?.count ?? 0;
        // The step of the V scales with the LARGEST sprite frame among
        // the leader and every ship in its formation (reference F1b), so
        // it is recomputed from the live group: an escort joining or
        // leaving re-spaces everyone. Max over synced hull ids, so order
        // independent and the same on every peer.
        const frameWidth = Math.max(
            leaderEntity?.components.get(ShipDataComponent)?.spriteFrameWidth ?? 0,
            group?.maxSiblingFrameWidth ?? 0);
        // Base acceleration and turn rate (not the per-tick effective
        // physics): afterburners must not boost the RCS budget. The
        // turn is the uncharged whole-degree one the hull flies by
        // (unchargedTurnRate, E6B wave 52), not the raw Turn.
        // The follower count goes along for the count-dependent layouts
        // (FORMATION_COUNT_LAYOUTS). Every ship holding a formation on
        // this leader counts, bay fighters and escorts alike: the original
        // flies them as one formation (F1c; its fighters hold their slots
        // about 7 px more loosely, which is not modelled).
        // The effective movement physics go along too: an INERTIALESS
        // hull is flown by a controller of its own (heading plus throttle,
        // steerInertialessFormation), which converts a speed change into a
        // throttle with the acceleration the integrator will apply.
        // A follower with no cloaking device loses a cloaked leader and
        // hops after it (npc/lost_leader.ts): it flies to and holds a point
        // instead of its station.
        if (npc) {
            const own = entity.components;
            const goal = lostLeaderGoal(npc, time.time,
                own.get(CloakComponent)?.canCloak !== true
                && !isCloaked(own.get(CloakActiveComponent))
                && npc.areaCloak !== true,
                isCloaked(leaderEntity?.components.get(CloakActiveComponent)),
                movement, leader, physics.acceleration);
            if (goal) {
                const inertialess = inertialessPhysics(movementPhysics,
                    physics);
                steerLostLeaderHold(movement, inertialess
                    ? { ...inertialess, inertialess: true }
                    : {
                        acceleration: physics.acceleration,
                        turnRate: unchargedTurnRate(physics.turnRate),
                        speed: physics.speed,
                    }, goal, time.delta_s);
                return;
            }
        }
        // A follower carried last tick stays carried while it holds the
        // conditions (steerFormation; FormationCarrySystem lifts its top
        // speed).
        if (wasCarried) {
            formation.carried = true;
        }
        if (wasJoining && !wasCarried) {
            formation.joining = true;
        }
        steerFormation(movement, leader, formation,
            physics.acceleration, time.delta_s,
            rank < 0 ? formation.slot : rank,
            unchargedTurnRate(physics.turnRate),
            formationSpacing(frameWidth), siblingCount,
            movementPhysics);
        if (formation.carried) {
            delete formation.joining;
        }
    },
    after: [TimeSystem, NpcDecisionSystem],
    before: [MovementSystem],
});

/**
 * Lifts the top speed of a follower CARRIED on its station this tick
 * (Formation.carried, set by FormationSystem's steerFormation; reference
 * fastlead) to its velocity, the leader's, so MovementSystem's clamp does
 * not pull a slow hull off the slot of a fast leader. Dropped from the
 * carry, it falls back to its own cap (EffectiveMovementPhysicsSystem
 * bleeds the overspeed off). A bay fighter still JOINING after its launch
 * (Formation.joining) gets its own top speed on top of its carrier's speed
 * instead (formationJoinSpeedCap; reference fighterjoin), so the speed it
 * inherited at the launch is not bled off before it reaches its slot.
 * Deterministic: synced components only (the leader's velocity is read,
 * never written). Runs after the per-tick physics writers it
 * overrides (shared: MovementPhysics); FormationSystem itself cannot,
 * since escort landing (after it) feeds the ionization that the physics
 * writer reads.
 */
export const FormationCarrySystem = new System({
    name: 'FormationCarrySystem',
    args: [FormationComponent, MovementStateComponent,
        MovementPhysicsComponent, Optional(ShipPhysicsComponent),
        Entities] as const,
    step(formation, movement, movementPhysics, shipPhysics, entities) {
        if (formation.carried) {
            movementPhysics.maxVelocity = Math.max(
                movementPhysics.maxVelocity, movement.velocity.length);
        } else if (formation.joining) {
            // A launched bay fighter still joining flies in its carrier's
            // frame: its own top speed on top of the carrier's.
            const leader = entities.get(formation.leader)?.components
                .get(MovementStateComponent);
            if (leader) {
                movementPhysics.maxVelocity = formationJoinSpeedCap(
                    movementPhysics.maxVelocity, leader.velocity.length,
                    shipPhysics?.speed ?? movementPhysics.maxVelocity);
            }
        }
    },
    // (shared: MovementPhysics) GravitySystem also writes the velocity;
    // BayLaunchBrakeSystem and DisabledMovementSystem pin themselves after
    // this one.
    after: [FormationSystem, EffectiveMovementPhysicsSystem,
        NpcAfterburnerSystem, GravitySystem],
    before: [MovementSystem],
});
