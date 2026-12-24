import * as t from 'io-ts';
import { ProjectileWeaponData, WeaponData, WeaponDamage } from 'novadatainterface/weapon_data';
import { ArgsToData, Emit, EmitFunction, EmitNow, Entities, GetEntity, GetWorld, RunQuery, RunQueryFunction, UUID } from 'nova_ecs/arg_types';
import { Component } from 'nova_ecs/component';
import { EntityMap } from 'nova_ecs/entity_map';
import { Angle } from 'nova_ecs/datatypes/angle';
import { Position, PositionType, wrapNearestDelta } from 'nova_ecs/datatypes/position';
import { Vector } from 'nova_ecs/datatypes/vector';
import { Entity } from 'nova_ecs/entity';
import { EcsEvent } from 'nova_ecs/events';
import { Optional } from 'nova_ecs/optional';
import { Plugin } from 'nova_ecs/plugin';
import { Query } from 'nova_ecs/query';
import { ReadOnly } from 'nova_ecs/read_only';
import { MovementPhysicsComponent, MovementStateComponent, MovementSystem, MovementType } from 'nova_ecs/plugins/movement_plugin';
import { passthroughType, SerializerResource } from 'nova_ecs/plugins/serializer_plugin';
import { TimeResource, TimeSystem } from 'nova_ecs/plugins/time_plugin';
import { System } from 'nova_ecs/system';
import { SingletonComponent, World } from 'nova_ecs/world';
import SAT from "sat";
import { registerSimulationBridgeEvent } from '../../communication/simulation_bridge_events.js';
import { AnimationComponent } from '../core/index.js';
import { AsteroidComponent } from './asteroid_plugin.js';
import { CloakActiveComponent, CloakScannerComponent, isTargetable } from '../ship/index.js';
import { IdFactoryResource } from '../core/index.js';
import { ProvideFromCache } from '../core/index.js';
import { BlastDamageComponent, BlastIgnoreComponent } from './blast_plugin.js';
import { plunderArmorFloor } from './plunder_spare.js';
import { CollisionSystem, CompositeHull, HitboxHullComponent, HitboxHullProvider, hullFromAnimation, hullRadius, HurtboxHullComponent, poseHullFromMovement, registerConditionalDeriver, UpdateHitboxHullSystem, UpdateHurtboxHullSystem } from '../core/index.js';
import { CollisionEvent, CollisionHitterComponent, CollisionVulnerabilityComponent } from '../core/index.js';
import { CreateTime, EarlyRefusalsResource } from '../core/index.js';
import { DamagedEvent, ZeroArmorEvent } from '../ship/index.js';
import { ExitPointData } from './exit_point.js';
import { spatialBroadphase, ToroidalGrid } from '../core/index.js';
import { FireResult, FireSubs, FireSubsFunction, invalidatePointDefenseIndex, ShipPointDefenseVulnerabilitySystem, SubCounts, WeaponConstructors, WeaponEntry } from './fire_weapon_plugin.js';
import { ShotEnd } from './submunition_rule.js';
import { rocketVelocityStep } from '../core/index.js';
import { engineLimitsOf, liveComponentCount, roomRulesOf, ShotFamilyBudget, spawnAllowed } from '../core/index.js';
import { ActiveSecondaryProvider } from './weapon_plugin.js';
import { BeamCollisionSystem, BeamDamageSystem, BeamSystem } from './beam_plugin.js';
import { KillCreditSystem } from '../reputation/index.js';
import { OwnerComponent, SourceComponent, VulnerableToPD } from '../ship/index.js';
import {
    BLAST_FLOCK_RULE, blastFriendlyFire, disabledCancelsImmunity, FiringGroup,
    FiringGroupComponent, firingImmune, immuneToPlayerPassesThrough,
    victimFiringGroup,
} from '../ship/index.js';
import { pointDefenseFlockFacts, provokeGuidedLock } from './flock.js';
import { SimulationGameDataResource, SystemIdResource } from '../core/index.js';
import { gameDataRefType } from '../core/index.js';
import { isPointDefenseEnemy } from './hostility.js';
import { makeEarlyRefusals, proxSafetyActive, strikesTargetOnly }
    from './early_refusal.js';
import { ShipComponent } from '../ship/index.js';
import { pointDefenseMayDamage } from './point_defense.js';
import { GovtComponent } from '../core/index.js';
import { DisabledComponent } from '../ship/index.js';
import { guidanceAngle, Guidance, GuidanceComponent, MissileGuidanceResource, zeroOrderGuidance } from './guidance.js';
import { confusedTurning, JamDecisionComponent, MissileJammingSystem }
    from './jamming_plugin.js';
import { ArmorComponent, ShieldComponent, ShipZeroArmorSystem } from '../ship/index.js';
import { ProjectileBlastHull, ProjectileComponent, ProjectileDataComponent } from '../core/index.js';
import { SoundEvent } from '../core/index.js';
import { Stat } from '../core/index.js';
import { TargetComponent } from '../ship/index.js';


/**
 * Apply the wëap "Decay" field to a shot's damage based on how long it
 * has been flying. The EVN Bible (wëap Decay) says: "Remove one point of
 * mass & energy damage every time this number of frames goes by" (1 frame
 * = 1/30 sec), with 0 or negative meaning no decay. Both the mass (armor)
 * and energy (shield) damage drop by the same integer amount, clamped at
 * zero; ionization, knockback and the shield-passthrough factor are
 * unchanged (the Bible names only mass & energy damage).
 *
 * Determinism: a pure function of its arguments. `elapsedMs` comes from
 * the sim clock (time.time - createTime), never wall-clock, and the only
 * math is floor/arithmetic — no randomness, no trig — so every peer
 * computes the identical decayed damage for the same flight time.
 */
export function decayDamage(damage: WeaponDamage, decay: number,
    elapsedMs: number): WeaponDamage {
    // `!(decay > 0)` rather than `decay <= 0` so a missing/NaN decay
    // (e.g. a deserialized snapshot from before this field existed,
    // which the passthrough codec would not catch) falls back to "no
    // decay" instead of propagating NaN into the damage numbers — a
    // NaN would desync the deterministic sim.
    if (!(decay > 0)) {
        return damage;
    }
    // 1 frame = 1/30 sec. Convert ms to frames with the same 30/1000
    // factor BeamDamageSystem uses; clamp a negative (impossible in
    // practice — time.time >= createTime — but defensive) to zero so a
    // timing hiccup can never ADD damage.
    const elapsedFrames = Math.max(0, elapsedMs) * 30 / 1000;
    const lost = Math.floor(elapsedFrames / decay);
    if (lost <= 0) {
        return damage;
    }
    return {
        ...damage,
        shield: Math.max(0, damage.shield - lost),
        armor: Math.max(0, damage.armor - lost),
    };
}

/**
 * Tag component attached to projectiles whose weapon has `proxRadius > 0`.
 * Gates ProjectileProximityFuseSystem so unguided/unfused bolts are never
 * visited. Wire-derived from ProjectileDataComponent on snapshot restore.
 */
export const ProxFuseComponent = new Component<true>('ProxFuseComponent');

/**
 * Blast radius stamped onto a projectile blast entity so its circular
 * HurtboxHullComponent can be wire-derived on snapshot restore instead of
 * serializing hull geometry across the wire.
 */
export const BlastRadiusComponent = new Component<number>('BlastRadiusComponent');

class ProjectileWeaponEntry extends WeaponEntry {
    declare data: ProjectileWeaponData;

    override refusalReloads(): boolean {
        return engineLimitsOf(this.entities).shots.refusalReloads;
    }
    private buildProjectile: () => Entity;
    protected pointDefenseRangeSquared: number;

    constructor(data: WeaponData, runQuery: RunQueryFunction) {
        if (data.type !== 'ProjectileWeaponData') {
            throw new Error('Data must be ProjectileWeaponData');
        }
        super(data, runQuery);

        this.pointDefenseRangeSquared = (data.physics.speed * data.shotDuration / 1000) ** 2;

        let hitTypes = new Set(['normal']);
        if (data.guidance === 'pointDefense') {
            hitTypes = new Set(['pointDefense']);
        }
        // wëap Flags2 0x0400: a planet-type shot hits planet-type ships
        // only (and they nothing else); its blast carries the same tag
        // (reference "Planet-type weapons against ships (E4), wave 41").
        if (data.planetType) {
            hitTypes = new Set(['planetType']);
        }

        const sharedHitter = { hitTypes };
        const sharedVulnerability = data.vulnerableTo.length
            ? { vulnerableTo: new Set(data.vulnerableTo) } : undefined;
        const sharedGuidance = data.guidance === 'guided'
            ? { guidance: Guidance.firstOrder } : undefined;
        const hasProxFuse = data.proxRadius > 0;

        // Projectiles are built fresh for every shot. Pooling entity
        // objects would leak state between timelines: the pool is not
        // part of a snapshot, so resimulation would dequeue different
        // objects than the original run did.
        this.buildProjectile = () => {
            const projectile = new Entity(this.data.name)
                .addComponent(ProjectileDataComponent, this.data)
                .addComponent(ProjectileComponent, { id: this.data.id })
                .addComponent(MovementStateComponent, {
                    position: new Position(0, 0),
                    rotation: new Angle(0),
                    velocity: new Vector(0, 0),
                    // A rocket's thrust is ProjectileLifespanSystem's
                    // exponential approach to its Speed, not the generic
                    // accelerate-and-clamp (core/rocket_thrust.ts).
                    accelerating: 0,
                    turning: 0,
                    turnBack: false,
                }).addComponent(MovementPhysicsComponent, {
                    acceleration: this.data.physics.acceleration || 1200,
                    maxVelocity: Infinity,
                    turnRate: this.data.physics.turnRate,
                    movementType: this.data.guidance === 'guided'
                        ? MovementType.INERTIALESS : MovementType.INERTIAL,
                }).addComponent(CollisionHitterComponent, sharedHitter);

            if (sharedVulnerability) {
                projectile.addComponent(
                    CollisionVulnerabilityComponent, sharedVulnerability);
            }
            if (sharedGuidance) {
                projectile.addComponent(GuidanceComponent, sharedGuidance);
            }
            if (hasProxFuse) {
                projectile.addComponent(ProxFuseComponent, true);
            }
            if (this.data.vulnerableTo.includes('pointDefense')) {
                projectile.addComponent(VulnerableToPD, undefined);
                projectile.addComponent(ShieldComponent, new Stat({
                    current: this.data.physics.shield,
                    max: this.data.physics.shield,
                    recharge: this.data.physics.shieldRecharge,
                }));
                projectile.addComponent(ArmorComponent, new Stat({
                    current: this.data.physics.armor,
                    max: this.data.physics.armor,
                    recharge: this.data.physics.armorRecharge,
                }));
            }

            // A shot with a proximity fuse keeps its SPRITE hurtbox
            // (ProjectileHurtboxProvider) for direct hits: the fuse is a
            // separate test with its own reach
            // (ProjectileProximityFuseSystem), and which of the two fires
            // first decides where the shot detonates (both sub: see
            // submunition_rule.ts).

            if (this.data.blastRadius) {
                const blastHull = new CompositeHull([
                    new SAT.Circle(new SAT.Vector(0, 0), this.data.blastRadius)
                ]);
                projectile.components.set(ProjectileBlastHull, blastHull);
            }

            return projectile;
        };
    }

    fire(position: Position, angle: Angle, owner?: string, target?: string,
        source?: string, sourceVelocity?: Vector,
        _exitPointData?: ExitPointData, silent = false, _aimOffset = 0,
        submunition = false): FireResult {
        // The projectile table is full for this kind of spawn: the new
        // shot is refused (engine_limits.ts).
        if (!spawnAllowed(liveComponentCount(this.entities, ProjectileComponent),
            engineLimitsOf(this.entities).shots, submunition)) {
            return null;
        }

        let velocity = new Vector(0, 0);
        if (this.data.guidance !== 'guided' && sourceVelocity) {
            velocity = velocity.add(sourceVelocity);
        }
        if (this.data.guidance !== 'rocket') {
            velocity = velocity.add(angle.getUnitVector()
                .scale(this.data.physics.speed));
        }

        const projectile = this.buildProjectile();

        const movementState = projectile.components.get(MovementStateComponent)!;
        movementState.position = position;
        movementState.rotation = angle;
        movementState.velocity = velocity;
        movementState.turning = 0;
        movementState.turnTo = null;

        projectile.components.delete(CreateTime);
        projectile.components.delete(SubCounts);
        projectile.components.delete(ShotFamilyBudget);

        if (target) {
            projectile.components.set(TargetComponent, { target });
        } else {
            projectile.components.delete(TargetComponent);
        }

        if (source) {
            projectile.components.set(SourceComponent, source);
        } else {
            projectile.components.delete(SourceComponent);
        }

        if (owner) {
            projectile.components.set(OwnerComponent, {owner: owner});
        } else {
            projectile.components.delete(OwnerComponent);
        }

        const armor = projectile.components.get(ArmorComponent);
        if (armor) {
            armor.current = armor.max;
        }

        const shield = projectile.components.get(ShieldComponent);
        if (shield) {
            shield.current = shield.max;
        }

        // Locking a guided missile on is itself the provocation: the
        // target turns hostile to the shooter the moment the missile
        // spawns (see provokeGuidedLock).
        if (this.data.guidance === 'guided' && target) {
            provokeGuidedLock(target, source, owner ?? source ?? target,
                uuid => this.entities.get(uuid), this.time.time);
        }

        this.entities.set(this.ids.next('projectile'), projectile);
        // `silent` is set for every child of a submunition burst after the
        // first, so a dozen-rocket burst is heard once instead of a dozen
        // copies of the same sample on one frame.
        if (this.data.sound && !silent) {
            this.emit(SoundEvent, {
                id: this.data.sound,
                loop: this.data.loopSound,
            });
        }

        return projectile;
    }
}

export const ProjectileExpireEvent = new EcsEvent<undefined>('ProjectileExpire');

/**
 * A projectile's life: it expires (and subs) after its wëap Count, and,
 * until then, a freeflight ROCKET (wëap Guidance 6) works its velocity
 * toward its Speed along its heading, exponentially (core/rocket_thrust.ts,
 * measured in reference "FFP Turret reach (ffpturret)"): from rest it
 * gathers speed, and launched faster than its Speed (a fast launcher, or a
 * rocket submunition carrying its parent's velocity) it slows toward it.
 * The thrust lives here rather than in a system of its own because this one
 * already visits every projectile and reaches the whole world (Entities),
 * so its place in the order is pinned against every other system; a new
 * MovementState writer would have to be pinned against ~120 of them.
 */
const ProjectileLifespanSystem = new System({
    name: 'ProjectileLifespanSystem',
    args: [CreateTime, TimeResource, ProjectileDataComponent, FireSubs,
        Entities, UUID, Emit, ProjectileComponent, MovementStateComponent] as const,
    step(fireTime, time, projectileData, fireSubs, entities, uuid, emit,
        _projectile, movementState) {
        if (time.time - fireTime <= projectileData.shotDuration) {
            if (projectileData.guidance === 'rocket') {
                // Replace (never mutate in place) the velocity vector.
                movementState.velocity = rocketVelocityStep(
                    movementState.velocity, movementState.rotation,
                    projectileData.physics.speed, time.delta_s);
            }
        } else {
            fireSubs(projectileData.id, uuid, 'expired');
            const self = entities.get(uuid);
            if (!self) {
                console.warn(`Missing projectile ${uuid} that is expiring`);
                return;
            }
            entities.delete(uuid);
            emit(ProjectileExpireEvent, undefined, [self]);
        }
    },
    // Determinism rule 4: expiry compares the projectile's fire time
    // against time.time, so this must run after TimeSystem.
    // ShipPointDefenseVulnerabilitySystem is a #237 pin (shared: *):
    // ProjectilePlugin registers after FireWeaponPlugin.
    after: [TimeSystem, ShipPointDefenseVulnerabilitySystem],
    // #237 pin (shared: *): ProjectilePlugin registers before
    // WeaponPlugin. Carried transitively by ProjectileHurtboxProvider
    // until that moved after MovementSystem (swept collisions).
    before: [ActiveSecondaryProvider],
});

export const ProjectileGuidanceSystem = new System({
    name: 'ProjectileGuidanceSystem',
    // Runs after MissileJammingSystem so a newly launched missile's one jam
    // decision (and any retarget) is in place before its first aim.
    after: [MissileJammingSystem],
    args: [MovementStateComponent, TargetComponent,
        Entities, ProjectileDataComponent, ReadOnly(GuidanceComponent),
        MissileGuidanceResource, Optional(JamDecisionComponent),
        Optional(OwnerComponent), Optional(SourceComponent)] as const,
    step(movementState, { target }, entities, projectileData, _guidance,
        guidanceMode, jamDecision, owner, source) {
        const jamSteer = jamDecision?.steer;
        // A jammed plain missile flies dead straight for the rest of its
        // life, along the heading it had at the decision (its launch
        // heading): never steer, and stop any turn in progress.
        if (jamSteer === 'flyStraight') {
            movementState.turnTo = null;
            movementState.turning = 0;
            return;
        }
        // A missile confused by sensor interference (Seeker 0x0008) turns
        // at CONFUSED_TURN_RATE_FACTOR_FITTED (1.8) x its turn rate in one
        // direction for the rest of its life, flying in tight circles,
        // whatever its target does.
        const confused = confusedTurning(jamSteer);
        if (confused !== undefined) {
            movementState.turnTo = null;
            movementState.turning = confused;
            return;
        }
        if (!target) {
            return;
        }
        const targetEntity = entities.get(target);
        const targetMovement = targetEntity?.components.get(MovementStateComponent);

        if (!targetMovement) {
            return;
        }

        // Missile lock vs cloak: a homing missile LOSES its lock while its
        // target is cloaked — it stops homing and flies straight — but
        // REGAINS the lock if that same target decloaks while the missile
        // is still alive. The lock is suspended, not cleared:
        // TargetComponent keeps the target uuid (DropCloakedTargetSystem is
        // ship-only), so homing resumes here the moment the target
        // decloaks.
        //
        // UNLESS the missile's parent can target cloaked ships: a cloak
        // scanner with ModVal 0x0008 ("allow targeting of cloaked ships",
        // isTargetable) on the parent keeps its missiles homing on a
        // cloaked target. Measured on the original
        // (docs/reference_experiments.md, "J wave 6: Seeker 0x0020 under
        // ion fire, and missiles at cloaked targets"): with a 0x000C
        // scanner keeping the Wraith-cloaked target selected, 49 of about
        // 49 missiles homed and hit in two geometries; without one the
        // target dropped to "No Target" and later missiles flew straight.
        // The parent is the ship whose side the missile is on (its
        // OwnerComponent, which fire() sets to the firer when it has no
        // owner of its own), else the entity it was fired from.
        const cloakActive = targetEntity?.components.get(CloakActiveComponent);
        if (cloakActive !== undefined) {
            const parentUuid = owner?.owner ?? source;
            const parentScanner = parentUuid === undefined ? undefined
                : entities.get(parentUuid)?.components.get(CloakScannerComponent);
            if (!isTargetable(cloakActive, parentScanner)) {
                movementState.turnTo = null;
                return;
            }
        }

        // A jammed 'turns away if jammed' missile steers directly away from
        // its target for the rest of its life: the reverse of the straight
        // line to it, whatever the guidance mode.
        if (jamSteer === 'veerAway') {
            movementState.turnTo = zeroOrderGuidance(movementState.position,
                targetMovement.position).add(Math.PI);
            return;
        }

        // 'smart' leads the target (hard to dodge); 'simple' just points at
        // the target's current position (dodgeable by circling). The mode is
        // a room-wide deterministic resource; see guidance.ts.
        movementState.turnTo = guidanceAngle(guidanceMode.mode,
            movementState.position, movementState.velocity,
            targetMovement.position, targetMovement.velocity,
            projectileData.shotSpeed);
    },
    // #237 pin (shared: *): before core's HitboxHullProvider, the first
    // system CollisionsPlugin registers.
    before: [HitboxHullProvider],
});

export const ProjectileCollisionEventType = t.type({
    otherUuid: t.string,
    position: PositionType,
    projectileData: passthroughType<ProjectileWeaponData>('ProjectileCollisionProjectileData'),
});
export const ProjectileCollisionEvent = new EcsEvent<{
    otherUuid: string,
    position: Position,
    projectileData: ProjectileWeaponData,
}>('ProjectileCollision');

registerSimulationBridgeEvent({
    event: ProjectileCollisionEvent,
    includeEntityUuids: false,
});

const ProjectileHurtboxProvider = ProvideFromCache({
    name: "ProjectileHurtboxProvider",
    provided: HurtboxHullComponent,
    // The wëap's own animation (what ProjectileAnimationProvider makes
    // the AnimationComponent from), which a shot has from the moment it
    // is fired; its AnimationComponent comes only on its next tick. On
    // that first tick UpdateHurtboxHullSystem, finding no animation,
    // turns the hull's frame 0 to the shot's heading.
    args: [ProjectileDataComponent, SimulationGameDataResource,
        CollisionHitterComponent, ProjectileComponent] as const,
    factory: (data, gameData) => hullFromAnimation(data.animation, gameData),
    // After MovementSystem and before the hurtbox updater, so a shot
    // fired THIS tick (WeaponsSystem and every fire control run before
    // MovementSystem) has its hurtbox for this tick's CollisionSystem:
    // its swept collision (collisions_plugin.ts, SweptCollider) covers
    // its first tick of flight from the muzzle. Provided before the
    // firing systems, a new shot first collided a tick later, from
    // where its first tick's flight left it, so a fast shot flew
    // through anything within one tick's flight of the muzzle.
    // #237 pins (shared: *): after BeamSystem, itself after BayDockRange
    // and StellarAutoClearanceSystem, the other systems between the move
    // and the hull updaters; before UpdateHitboxHullSystem.
    after: [MovementSystem, BeamSystem],
    before: [UpdateHitboxHullSystem, UpdateHurtboxHullSystem],
});

/**
 * Everything a projectile strike needs to know about the shot, for
 * projectileMayStrike and strike below.
 */
export interface ShotContext {
    uuid: string,
    projectileData: ProjectileWeaponData,
    owner: { owner: string } | undefined,
    firingGroup: FiringGroup | undefined,
    target: { target?: string } | undefined,
    source: string | undefined,
    createTime: number,
    time: { time: number },
    entities: EntityMap,
    world: World,
}

/**
 * Whether the shot may strike `other` at all, by a direct hit or its
 * proximity fuse: the rules every projectile hit passes, in one place so
 * the body (ProjectileCollisionSystem) and the fuse
 * (ProjectileProximityFuseSystem) never disagree. CollisionSystem applies the
 * cheap ones first (early_refusal.ts), which must stay a subset of these.
 */
export function projectileMayStrike(shot: ShotContext, otherUuid: string,
    other: Entity): boolean {
    const { uuid, projectileData, owner, firingGroup, target, source,
        createTime, time, entities, world } = shot;
    // Optional: a test world without game data can't judge hostility
    // and keeps the plain collision rules.
    const gameData = world.resources.get(SimulationGameDataResource);
    // Friendly-fire immunity: don't collide with anything in our
    // firing group — the firer itself, its fleet (leader+escorts),
    // its carrier/fighters — nor, for a projectile, any ship of the
    // firer's own government (SAME_GOVT_FIRING_IMMUNITY) — see
    // firing_group.ts. The owner uuid is the fallback group for weapons
    // that predate group stamping; the predicate never matches when the
    // weapon has neither (an ownerless projectile must not match every
    // group-less entity and pass through e.g. asteroids).
    const victimGroup = victimFiringGroup(
        other.components.get(FiringGroupComponent),
        other.components.get(OwnerComponent)?.owner,
        otherUuid);
    if (firingImmune(firingGroup?.group ?? owner?.owner, victimGroup,
        firingGroup?.govt, other.components.get(GovtComponent)?.id,
        disabledCancelsImmunity(otherUuid,
            other.components.has(DisabledComponent), source),
        'projectile')) {
        return false;
    }
    // düde Flags 0x0100: a player's shot flies through an immune ship and
    // an immune ship's through a player's (ship/immune_to_player.ts). A
    // blast is not a shot and still lands (blast_plugin.ts).
    const shotEntity = entities.get(uuid);
    if (shotEntity && immuneToPlayerPassesThrough(shotEntity, otherUuid, other,
        id => entities.get(id))) {
        return false;
    }

    if (proxSafetyActive(projectileData, createTime, time.time)) {
        // Prox safety is still active: the shot passes through
        // everything, body included, until it runs out (measured on the
        // original: a prox 60 / ProxSafety 30 shot flew through its
        // target untouched; "Submunitions wave 10").
        return false;
    }

    // A guided weapon only hits the ship it is TARGETING (so a
    // homing missile weaves through a furball untouched), unless
    // its wëap sets Flags2 0x0008 "Proximity detonator is triggered
    // by ships other than the target" — parsed as proxHitAll, which
    // is forced true for every non-guided weapon. A decoyed missile
    // whose TargetComponent was retargeted (jamming_plugin) hits
    // its new target through the same rule; a missile whose target
    // cloaked keeps flying with the lock suspended and passes
    // through everything else, which is correct per this rule.
    //
    // An armed STELLAR's shot follows the same rule whatever its
    // guidance: it connects only with the ship it was fired at
    // (stellar_shot.ts: measured for the ships it is not hostile to, a
    // GUESS for an enemy it is not firing at). Its point defense keeps
    // the PD rule below.
    if (strikesTargetOnly(projectileData, owner?.owner, entities)
        && otherUuid !== target?.target) {
        // Asteroids are still fair game for guided weapons unless
        // the Seeker 0x0001 'passes over asteroids' flag is set.
        if (!other.components.has(AsteroidComponent)
            || projectileData.seeker.passOverAsteroids) {
            return false;
        }
    }

    // A POINT DEFENSE round hurts only what the turret would have
    // aimed at — a missile flying at us, a ship hostile to us
    // (point_defense.ts). A stray PD burst crossing a neutral fighter
    // or someone else's missile passes through rather than starting a
    // war (Matthew's ruling).
    if (projectileData.guidance === 'pointDefense' && gameData) {
        const viewerUuid = owner?.owner ?? source ?? uuid;
        const viewerEntity = entities.get(viewerUuid);
        const isShip = other.components.has(ShipComponent);
        const getEntity = (id: string) => entities.get(id);
        const sourceUuid = source ?? viewerUuid;
        const mayDamage = viewerEntity !== undefined
            && pointDefenseMayDamage({
                uuid: otherUuid,
                kind: isShip ? 'fighter' : 'missile',
                owner: other.components.get(OwnerComponent)?.owner
                    ?? otherUuid,
                target: other.components.get(TargetComponent)?.target,
                hostile: isShip && isPointDefenseEnemy(otherUuid, other, {
                    viewerUuid, viewerEntity, entities,
                    gameData, now: time.time,
                    systemId: world.resources.get(SystemIdResource),
                }),
                ...pointDefenseFlockFacts(otherUuid, other, isShip,
                    viewerUuid, sourceUuid,
                    roomRulesOf(entities).pointDefense, getEntity),
            }, { owner: viewerUuid, source: sourceUuid });
        if (!mayDamage) {
            return false;
        }
    }
    return true;
}

/** The shot's damage lands on `otherUuid`, decayed for its flight time. */
function strikeDamage(shot: ShotContext, otherUuid: string, emitNow: EmitFunction) {
    // A plunderer's shot never kills its prize (plunder_spare.ts).
    const armorFloor = plunderArmorFloor(shot.source,
        shot.entities.get(otherUuid), id => shot.entities.get(id),
        shot.world.resources.get(SimulationGameDataResource));
    emitNow(DamagedEvent, {
        damage: decayDamage(shot.projectileData.damage,
            shot.projectileData.decay, shot.time.time - shot.createTime),
        damager: shot.uuid,
        ...(armorFloor === undefined ? {} : { armorFloor }),
    }, [otherUuid]);
}

/**
 * The shot detonates on `otherUuid` (already damaged by strikeDamage):
 * submunitions as `end` and submunitionFires allow, then the shot is gone
 * and its ProjectileCollisionEvent drives the explosion and blast
 * (ProjectileExplodeSystem; the blast spares `otherUuid`, which took the
 * direct damage).
 */
function detonate(shot: ShotContext, self: Entity, otherUuid: string,
    end: ShotEnd, fireSubs: FireSubsFunction, emitNow: EmitFunction) {
    fireSubs(shot.projectileData.id, shot.uuid, end);
    shot.entities.delete(shot.uuid);
    emitNow(ProjectileCollisionEvent, {
        otherUuid,
        position: Position.fromVectorLike(
            self.components.get(MovementStateComponent)?.position ?? new Position(0, 0)
        ),
        projectileData: shot.projectileData,
    }, [self]);
}

export const ProjectileCollisionSystem = new System({
    name: 'ProjectileCollisionSystem',
    events: [CollisionEvent],
    args: [CollisionEvent, Entities, UUID, ProjectileDataComponent,
        Optional(OwnerComponent), Optional(FiringGroupComponent),
        Optional(TargetComponent), FireSubs, TimeResource,
        Optional(CreateTime), EmitNow, GetWorld,
        Optional(SourceComponent)] as const,
    step(collision, entities, uuid, projectileData, owner, firingGroup,
        target, fireSubs, time, stampedCreateTime, emitNow, world, source) {
        const other = entities.get(collision.other);
        if (!other) {
            return;
        }
        // A shot can collide on the tick it is fired (its hurtbox is
        // provided after MovementSystem, for the swept test from its
        // spawn point), before CreateTimeProvider (which runs before the
        // firing systems) has stamped it: it is that tick's shot, age 0.
        // Read, not stamped: a shot that survives keeps the stamp it
        // always got.
        const createTime = stampedCreateTime ?? time.time;
        const shot: ShotContext = {
            uuid, projectileData, owner, firingGroup, target, source,
            createTime, time, entities, world,
        };
        if (!projectileMayStrike(shot, collision.other, other)) {
            return;
        }

        const self = entities.get(uuid);
        if (!self) {
            console.warn(`Missing projectile ${uuid} that is colliding`);
            return;
        }

        if (collision.initiator && collision.impact) {
            // A SWEPT hit (collisions_plugin.ts, SweptCollider): the shot
            // passed through between ticks and ended the tick beyond its
            // target. Put it back where it touched, so its explosion,
            // blast and submunitions start at the hull it hit, not up to
            // a tick's flight past it. A new Position, never an in-place
            // edit (determinism rules).
            const movement = self.components.get(MovementStateComponent);
            if (movement) {
                movement.position = new Position(collision.impact.x,
                    collision.impact.y);
            }
        }

        strikeDamage(shot, collision.other, emitNow);

        if (!collision.initiator) {
            // We are hit by point defense
            return;
        }

        // The shot's sprite touched the body: a DIRECT HIT, which subs
        // only when the wëap has a proximity fuse (ProxRadius > 0, a
        // deliberate NovaJS departure: on the original a direct hit
        // never subs; submunition_rule.ts). CollisionSystem runs before
        // ProjectileProximityFuseSystem, so when the body and the fuse
        // connect on the same tick the body wins: on the original a prox
        // 12 shot fused at the 24 px disc's body distance (19-20 px) hit
        // it without subbing.
        detonate(shot, self, collision.other, 'directHit', fireSubs,
            emitNow);
    },
    // #237 pin (shared: *): among the CollisionEvent handlers, before
    // beam's.
    before: [BeamCollisionSystem],
});

/**
 * How much of the target's radius (hullRadius: its sprite mask's reach
 * from its centre) a proximity fuse adds to wëap ProxRadius: the fuse
 * fires when the shot's centre comes within
 * `ProxRadius + factor * targetRadius` of the target's centre.
 *
 * FITTED to the original (docs/reference_experiments.md, "Submunitions
 * wave 10"): on a 24 px disc (radius 12) the fuse fired about ProxRadius
 * + 7 px out (prox 16 / 20 / 30 / 60 detonated 24 / 27 / 36.5 / ~66 px
 * from the centre), on a 96 px disc (radius 48) about ProxRadius + 30
 * (prox 30 / 60 at 61.7 / 89.5): about two thirds of the extra radius.
 * 2/3 puts the fuse at ProxRadius + 8 and + 32, which every measured
 * detonation sits at or inside (the shots moved 2-6 px a frame, so a
 * detonation reads at or a little inside the true reach), and keeps the
 * body-first outcomes: prox 12 on the small disc (fuse 20, body 19-20:
 * the body won the tie) and prox 20 on the big one (fuse 52, body 54-56).
 * Unmeasured: other target shapes (non-disc ships), so the radius term
 * for an elongated hull is an extrapolation.
 */
export const PROX_FUSE_TARGET_RADIUS_FACTOR_FITTED = 2 / 3;

/** The centre-to-centre distance at which a proximity fuse fires. */
export function proximityFuseReach(proxRadius: number,
    targetRadius: number): number {
    return proxRadius + PROX_FUSE_TARGET_RADIUS_FACTOR_FITTED * targetRadius;
}

const ProximityFuseCandidates = new Query([UUID, MovementStateComponent,
    HitboxHullComponent, CollisionVulnerabilityComponent] as const,
    'ProximityFuseCandidates');

const ProxFusedShots = new Query([ProxFuseComponent, ProjectileDataComponent,
    MovementStateComponent, CollisionHitterComponent, CreateTime, UUID,
    Optional(OwnerComponent), Optional(FiringGroupComponent),
    Optional(TargetComponent), Optional(SourceComponent)] as const,
    'ProxFusedShots');

type ProximityFuseCandidateRow =
    ArgsToData<[typeof ProximityFuseCandidates]>[0][number];

interface SplitProximityIndex {
    solidCandidates: ProximityFuseCandidateRow[];
    solidX: Float64Array;
    solidY: Float64Array;
    solidR: Float64Array;
    solidGrid: ToroidalGrid;
    solidMaxHullRadius: number;
    pdOnlyCandidates: ProximityFuseCandidateRow[];
    pdOnlyX: Float64Array;
    pdOnlyY: Float64Array;
    pdOnlyR: Float64Array;
    pdOnlyGrid: ToroidalGrid;
    pdOnlyMaxHullRadius: number;
    pdOnlyBuilt: boolean;
    near: number[];
    removed: Set<string>;
}

const proximityFuseIndices = new WeakMap<World, SplitProximityIndex>();

function getSplitProximityIndex(world: World): SplitProximityIndex {
    let index = proximityFuseIndices.get(world);
    if (!index) {
        index = {
            solidCandidates: [],
            solidX: new Float64Array(256),
            solidY: new Float64Array(256),
            solidR: new Float64Array(256),
            solidGrid: new ToroidalGrid(100),
            solidMaxHullRadius: 0,
            pdOnlyCandidates: [],
            pdOnlyX: new Float64Array(256),
            pdOnlyY: new Float64Array(256),
            pdOnlyR: new Float64Array(256),
            pdOnlyGrid: new ToroidalGrid(100),
            pdOnlyMaxHullRadius: 0,
            pdOnlyBuilt: false,
            near: [],
            removed: new Set<string>(),
        };
        proximityFuseIndices.set(world, index);
    }
    return index;
}

function isPdOnlyVulnerability(vulnerableTo: ReadonlySet<unknown>): boolean {
    return vulnerableTo.size === 1 && vulnerableTo.has('pointDefense');
}

function populateProximitySolid(
    index: SplitProximityIndex,
    candidates: readonly ProximityFuseCandidateRow[]) {
    index.solidCandidates.length = 0;
    index.solidGrid.clear();
    let solidMax = 0;
    let solidCount = 0;
    for (let i = 0; i < candidates.length; i++) {
        const row = candidates[i];
        const [, otherMovement, hull, vulnerability] = row;
        if (isPdOnlyVulnerability(vulnerability.vulnerableTo)) {
            continue;
        }
        const r = hullRadius(hull);
        const pos = otherMovement.position;
        if (solidCount >= index.solidX.length) {
            const cap = index.solidX.length * 2;
            const nx = new Float64Array(cap); nx.set(index.solidX); index.solidX = nx;
            const ny = new Float64Array(cap); ny.set(index.solidY); index.solidY = ny;
            const nr = new Float64Array(cap); nr.set(index.solidR); index.solidR = nr;
        }
        index.solidCandidates.push(row);
        index.solidX[solidCount] = pos.x;
        index.solidY[solidCount] = pos.y;
        index.solidR[solidCount] = r;
        solidCount++;
        index.solidGrid.insert(pos.x, pos.y);
        if (r > solidMax) solidMax = r;
    }
    index.solidMaxHullRadius = solidMax;
}

function populateProximityPdOnly(
    index: SplitProximityIndex,
    candidates: readonly ProximityFuseCandidateRow[]) {
    index.pdOnlyCandidates.length = 0;
    index.pdOnlyGrid.clear();
    let pdMax = 0;
    let pdCount = 0;
    for (let i = 0; i < candidates.length; i++) {
        const row = candidates[i];
        const [, otherMovement, hull, vulnerability] = row;
        if (!isPdOnlyVulnerability(vulnerability.vulnerableTo)) {
            continue;
        }
        const r = hullRadius(hull);
        const pos = otherMovement.position;
        if (pdCount >= index.pdOnlyX.length) {
            const cap = index.pdOnlyX.length * 2;
            const nx = new Float64Array(cap); nx.set(index.pdOnlyX); index.pdOnlyX = nx;
            const ny = new Float64Array(cap); ny.set(index.pdOnlyY); index.pdOnlyY = ny;
            const nr = new Float64Array(cap); nr.set(index.pdOnlyR); index.pdOnlyR = nr;
        }
        index.pdOnlyCandidates.push(row);
        index.pdOnlyX[pdCount] = pos.x;
        index.pdOnlyY[pdCount] = pos.y;
        index.pdOnlyR[pdCount] = r;
        pdCount++;
        index.pdOnlyGrid.insert(pos.x, pos.y);
        if (r > pdMax) pdMax = r;
    }
    index.pdOnlyMaxHullRadius = pdMax;
    index.pdOnlyBuilt = true;
}

function hitterMatchesVulnerability(
    hitTypes: ReadonlySet<unknown>,
    vulnerableTo: ReadonlySet<unknown>): boolean {
    if (hitTypes.size === 1) {
        if (hitTypes.has('normal')) return vulnerableTo.has('normal');
        if (hitTypes.has('pointDefense')) return vulnerableTo.has('pointDefense');
        if (hitTypes.has('planetType')) return vulnerableTo.has('planetType');
    }
    for (const hitType of hitTypes) {
        if (vulnerableTo.has(hitType)) {
            return true;
        }
    }
    return false;
}

/**
 * A shot's PROXIMITY FUSE (wëap ProxRadius > 0), separate from its body:
 * the shot detonates — damaging the ship that tripped it and firing its
 * submunitions — once its centre comes within proximityFuseReach of
 * something it may strike
 * (projectileMayStrike: the same firing-group / same-govt / guided /
 * point defense / ProxSafety rules as a direct hit). The body
 * (ProjectileCollisionSystem, inside CollisionSystem) is judged first
 * each tick, so this fires only when the fuse beats the body.
 *
 * Several candidates in reach on one tick: the one deepest inside its
 * reach, then the smallest uuid — a total order, so the pick does not
 * depend on query iteration order (determinism).
 */
export const ProjectileProximityFuseSystem = new System({
    name: 'ProjectileProximityFuseSystem',
    args: [SingletonComponent, ProxFusedShots, TimeResource, Entities,
        FireSubs, EmitNow, GetWorld, RunQuery] as const,
    step(_singleton, shots, time, entities, fireSubs, emitNow, world, runQuery) {
        invalidatePointDefenseIndex(world);
        if (shots.length === 0) {
            return;
        }
        // Snapshot the shot rows because detonating a shot mutates `entities`
        // (and could invalidate queries), while we iterate in exact insertion
        // order.
        const shotCount = shots.length;
        const now = time.time;
        let index: SplitProximityIndex | undefined;
        let allCandidates: readonly ProximityFuseCandidateRow[] | undefined;
        let bruteCandidates: readonly ProximityFuseCandidateRow[] | undefined;

        for (let s = 0; s < shotCount; s++) {
            const [, projectileData, movement, hitter, createTime, uuid,
                owner, firingGroup, target, source] = shots[s];
            const proxRadius = projectileData.proxRadius;
            if (!(proxRadius > 0)) {
                continue;
            }
            if (proxSafetyActive(projectileData, createTime, now)) {
                continue; // Cheap early out; projectileMayStrike says the same.
            }
            const x = movement.position.x;
            const y = movement.position.y;
            let bestUuid: string | undefined;
            let bestMargin = Infinity;
            let shotCtx: ShotContext | undefined;

            const testFlat = (
                rows: readonly ProximityFuseCandidateRow[],
                xs: Float64Array,
                ys: Float64Array,
                rs: Float64Array,
                indices: readonly number[],
                removed: ReadonlySet<string>,
            ) => {
                const hitTypes = hitter.hitTypes;
                for (let k = 0; k < indices.length; k++) {
                    const idx = indices[k];
                    const row = rows[idx];
                    const otherUuid = row[0];
                    if (otherUuid === uuid || removed.has(otherUuid)) {
                        continue;
                    }
                    if (!hitterMatchesVulnerability(hitTypes, row[3].vulnerableTo)) {
                        continue;
                    }
                    const dx = wrapNearestDelta(xs[idx] - x);
                    const dy = wrapNearestDelta(ys[idx] - y);
                    const distanceSquared = dx * dx + dy * dy;
                    const reach = proximityFuseReach(proxRadius, rs[idx]);
                    if (distanceSquared > reach * reach) {
                        continue;
                    }
                    const margin = Math.sqrt(distanceSquared) - reach;
                    if (bestUuid !== undefined && (margin > bestMargin
                        || (margin === bestMargin && otherUuid > bestUuid))) {
                        continue;
                    }
                    const other = entities.get(otherUuid);
                    if (!other) {
                        continue;
                    }
                    if (!shotCtx) {
                        shotCtx = {
                            uuid, projectileData, owner, firingGroup, target, source,
                            createTime, time, entities, world,
                        };
                    }
                    if (!projectileMayStrike(shotCtx, otherUuid, other)) {
                        continue;
                    }
                    bestUuid = otherUuid;
                    bestMargin = margin;
                }
            };

            if (spatialBroadphase.enabled) {
                if (!index) {
                    index = getSplitProximityIndex(world);
                    index.removed.clear();
                    index.pdOnlyBuilt = false;
                    allCandidates = runQuery(ProximityFuseCandidates);
                    populateProximitySolid(index, allCandidates);
                }
                const hitsPd = hitter.hitTypes.has('pointDefense');
                const hitsNonPd = !hitsPd || hitter.hitTypes.size > 1;
                if (hitsNonPd && index.solidCandidates.length > 0) {
                    const near = index.solidGrid.near(x, y,
                        proximityFuseReach(proxRadius, index.solidMaxHullRadius),
                        index.near);
                    if (near.length > 0) {
                        testFlat(index.solidCandidates, index.solidX, index.solidY,
                            index.solidR, near, index.removed);
                    }
                }
                if (hitsPd) {
                    if (!index.pdOnlyBuilt) {
                        if (!allCandidates) {
                            allCandidates = runQuery(ProximityFuseCandidates);
                        }
                        populateProximityPdOnly(index, allCandidates);
                    }
                    if (index.pdOnlyCandidates.length > 0) {
                        const near = index.pdOnlyGrid.near(x, y,
                            proximityFuseReach(proxRadius, index.pdOnlyMaxHullRadius),
                            index.near);
                        if (near.length > 0) {
                            testFlat(index.pdOnlyCandidates, index.pdOnlyX, index.pdOnlyY,
                                index.pdOnlyR, near, index.removed);
                        }
                    }
                    if (!hitsNonPd && index.solidCandidates.length > 0) {
                        const near = index.solidGrid.near(x, y,
                            proximityFuseReach(proxRadius, index.solidMaxHullRadius),
                            index.near);
                        if (near.length > 0) {
                            testFlat(index.solidCandidates, index.solidX, index.solidY,
                                index.solidR, near, index.removed);
                        }
                    }
                }
            } else {
                if (!bruteCandidates) {
                    bruteCandidates = runQuery(ProximityFuseCandidates);
                }
                const hitTypes = hitter.hitTypes;
                for (let k = 0; k < bruteCandidates.length; k++) {
                    const [otherUuid, otherMovement, hull, vulnerability] = bruteCandidates[k];
                    if (otherUuid === uuid) {
                        continue;
                    }
                    if (!hitterMatchesVulnerability(hitTypes, vulnerability.vulnerableTo)) {
                        continue;
                    }
                    const dx = wrapNearestDelta(otherMovement.position.x - x);
                    const dy = wrapNearestDelta(otherMovement.position.y - y);
                    const distanceSquared = dx * dx + dy * dy;
                    const reach = proximityFuseReach(proxRadius, hullRadius(hull));
                    if (distanceSquared > reach * reach) {
                        continue;
                    }
                    const margin = Math.sqrt(distanceSquared) - reach;
                    if (bestUuid !== undefined && (margin > bestMargin
                        || (margin === bestMargin && otherUuid > bestUuid))) {
                        continue;
                    }
                    const other = entities.get(otherUuid);
                    if (!other) {
                        continue;
                    }
                    if (!shotCtx) {
                        shotCtx = {
                            uuid, projectileData, owner, firingGroup, target, source,
                            createTime, time, entities, world,
                        };
                    }
                    if (!projectileMayStrike(shotCtx, otherUuid, other)) {
                        continue;
                    }
                    bestUuid = otherUuid;
                    bestMargin = margin;
                }
            }

            if (bestUuid === undefined) {
                continue;
            }
            const self = entities.get(uuid);
            if (!self) {
                continue;
            }
            const targetEntity = entities.get(bestUuid);
            const targetWasAsteroid = targetEntity?.components.has(AsteroidComponent) === true;
            strikeDamage(shotCtx!, bestUuid, emitNow);
            detonate(shotCtx!, self, bestUuid, 'proximity', fireSubs, emitNow);
            if (index) {
                index.removed.add(uuid);
                if (!entities.has(bestUuid)) {
                    index.removed.add(bestUuid);
                    // Only asteroid breakup spawns new HitboxHull entities
                    // mid-tick; refresh the tiny solid grid in that rare case
                    // without rebuilding the large pdOnlyGrid.
                    if (targetWasAsteroid) {
                        allCandidates = runQuery(ProximityFuseCandidates);
                        populateProximitySolid(index, allCandidates);
                    }
                }
            } else {
                bruteCandidates = undefined;
            }
        }
    },
    // After CollisionSystem, whose CollisionEvent handlers judge the body
    // first (a tie goes to the direct hit). #237 pin (shared: *): before
    // BeamDamageSystem, as the projectile collision handler runs before
    // the beam's.
    after: [CollisionSystem],
    before: [BeamDamageSystem],
});

export const ProjectileExplodeEventType = t.intersection([
    t.type({
        position: PositionType,
        projectileData: passthroughType<ProjectileWeaponData>('ProjectileExplodeProjectileData'),
    }),
    t.partial({
        otherUuid: t.string,
    }),
]);
export const ProjectileExplodeEvent = new EcsEvent<{
    otherUuid?: string,
    position: Position,
    projectileData: ProjectileWeaponData,
}>('ProjectileExplodeEvent');

registerSimulationBridgeEvent({
    event: ProjectileExplodeEvent,
    includeEntityUuids: false,
});

const ProjectileExplodeSystem = new System({
    name: 'ProjectileExplodeSystem',
    events: [ProjectileExpireEvent, ProjectileCollisionEvent],
    args: [ProjectileDataComponent, MovementStateComponent, Optional(ProjectileCollisionEvent),
        GetEntity, Emit] as const,
    step(projectileData, movement, collision, self, emit) {
        const position = Position.fromVectorLike(movement.position);
        if (collision) {
            emit(ProjectileExplodeEvent, {
                otherUuid: collision.otherUuid,
                position,
                projectileData,
            }, [self]);
            return;
        }
        if (projectileData.detonateWhenShotExpires) {
            emit(ProjectileExplodeEvent, {
                position,
                projectileData,
            }, [self]);
        }
    }
});

const ProjectileBlastSystem = new System({
    name: 'ProjectileBlastSystem',
    events: [ProjectileExplodeEvent],
    args: [ProjectileDataComponent, ProjectileBlastHull, CollisionHitterComponent,
        MovementStateComponent, Optional(OwnerComponent),
        Optional(FiringGroupComponent), Entities,
        IdFactoryResource, ProjectileExplodeEvent, Optional(CreateTime),
        TimeResource, Optional(SourceComponent)] as const,
    step(projectileData, blastHull, hitter, movement, owner, firingGroup,
        entities, ids, explosion, stampedCreateTime, time, source) {
        // Unstamped: it detonated on the tick it was fired (see
        // ProjectileCollisionSystem).
        const createTime = stampedCreateTime ?? time.time;
        const blastIgnore = new Set<string>();
        if (explosion.otherUuid) {
            // The projectile already damaged this entity, so
            // the blast should ignore it.
            blastIgnore.add(explosion.otherUuid);
        }

        // A blast carries the shot's remaining power at the moment it
        // detonates, so the wëap Decay that erodes the shot in flight
        // erodes the blast too. This runs in the same step (and thus at
        // the same time.time) as the direct ProjectileCollisionSystem
        // hit, so the directly-struck ship and its neighbours in the
        // blast radius take consistently-decayed damage.
        const damage = decayDamage(projectileData.damage, projectileData.decay,
            time.time - createTime);
        const blast = new Entity(`${projectileData.name} Blast`)
            .addComponent(BlastDamageComponent, damage)
            .addComponent(BlastRadiusComponent, projectileData.blastRadius)
            .addComponent(BlastIgnoreComponent, blastIgnore)
            .addComponent(HurtboxHullComponent, blastHull)
            .addComponent(CollisionHitterComponent, hitter)
            .addComponent(MovementStateComponent, {
                position: movement.position,
                accelerating: 0,
                rotation: new Angle(0),
                turning: 0,
                turnBack: false,
                velocity: new Vector(0, 0),
            });
        // Who the blast spares is BLAST_FLOCK_RULE's call (firing_group.ts):
        // under the current rule it inherits the projectile's firing group
        // — sparing the firer AND its fleet/carrier group — unless the
        // weapon's blast hurts the firing ship, in which case it carries
        // no group and hurts everyone, firer included.
        const spared = blastFriendlyFire(BLAST_FLOCK_RULE,
            projectileData.blastHurtsFiringShip,
            firingGroup ?? (owner && { group: owner.owner }), source);
        if (spared.group) {
            blast.components.set(FiringGroupComponent, spared.group);
        }
        if (spared.ignoreFirer !== undefined) {
            blastIgnore.add(spared.ignoreFirer);
        }
        if (source !== undefined) {
            // For BlastCollisionSystem's disabled-firer carve-out.
            blast.components.set(SourceComponent, source);
        }
        entities.set(ids.next('blast'), blast);
    }
});

const ProjectileDeathSystem = new System({
    name: 'ProjectileDeathSystem',
    events: [ZeroArmorEvent],
    args: [Entities, UUID, ZeroArmorEvent, ProjectileComponent] as const,
    step(entities, uuid) {
        entities.delete(uuid);
    },
    // #237 pins (shared: *): among the ZeroArmorEvent handlers, after
    // ship's and before reputation's.
    after: [ShipZeroArmorSystem],
    before: [KillCreditSystem],
});

export const ProjectilePlugin: Plugin = {
    name: 'ProjectilePlugin',
    build(world) {
        const weaponConstructors = world.resources.get(WeaponConstructors);
        if (!weaponConstructors) {
            throw new Error('Expected WeaponConstructors to exist');
        }
        // On the wire as `{id}`, resolved in this world's Weapon data and
        // checked to be a projectile weapon (core/game_data_ref.ts).
        world.resources.get(SerializerResource)?.addComponent(
            ProjectileDataComponent, gameDataRefType<ProjectileWeaponData>(world, 'Weapon',
                'ProjectileData', (data): data is ProjectileWeaponData =>
                    (data as WeaponData).type === 'ProjectileWeaponData'));
        world.resources.get(SerializerResource)?.addComponent(ProjectileComponent, t.intersection([
            t.type({ id: t.string }),
            t.partial({ source: t.string }),
        ]));
        world.resources.get(SerializerResource)?.addEvent(ProjectileCollisionEvent, ProjectileCollisionEventType);
        world.resources.get(SerializerResource)?.addEvent(ProjectileExplodeEvent, ProjectileExplodeEventType);
        weaponConstructors.set('ProjectileWeaponData', ProjectileWeaponEntry);
        world.resources.set(EarlyRefusalsResource,
            makeEarlyRefusals(world.entities));

        registerConditionalDeriver(world, {
            name: 'ProjectileComponentDeriver',
            apply(entity) {
                if (entity.components.has(ProjectileComponent)) {
                    return false;
                }
                const data = entity.components.get(ProjectileDataComponent);
                if (!data) {
                    return false;
                }
                entity.components.set(ProjectileComponent, { id: data.id });
                return true;
            },
        });
        registerConditionalDeriver(world, {
            name: 'GuidanceDeriver',
            apply(entity) {
                if (entity.components.has(GuidanceComponent)) {
                    return false;
                }
                const data = entity.components.get(ProjectileDataComponent);
                if (!data || data.guidance !== 'guided') {
                    return false;
                }
                entity.components.set(GuidanceComponent, { guidance: Guidance.firstOrder });
                return true;
            },
        });
        registerConditionalDeriver(world, {
            name: 'ProjectileMovementPhysicsDeriver',
            apply(entity) {
                if (entity.components.has(MovementPhysicsComponent)) {
                    return false;
                }
                const data = entity.components.get(ProjectileDataComponent);
                if (!data) {
                    return false;
                }
                entity.components.set(MovementPhysicsComponent, {
                    acceleration: data.physics.acceleration || 1200,
                    maxVelocity: Infinity,
                    turnRate: data.physics.turnRate,
                    movementType: data.guidance === 'guided'
                        ? MovementType.INERTIALESS : MovementType.INERTIAL,
                });
                return true;
            },
        });
        registerConditionalDeriver(world, {
            name: 'ProjectileCollisionHitterDeriver',
            apply(entity) {
                if (entity.components.has(CollisionHitterComponent)) {
                    return false;
                }
                const data = entity.components.get(ProjectileDataComponent);
                if (!data) {
                    return false;
                }
                let hitType = 'normal';
                if (data.guidance === 'pointDefense') {
                    hitType = 'pointDefense';
                }
                if (data.planetType) {
                    hitType = 'planetType';
                }
                entity.components.set(CollisionHitterComponent, {
                    hitTypes: new Set([hitType]),
                });
                return true;
            },
        });
        registerConditionalDeriver(world, {
            name: 'ProjectileVulnerabilityDeriver',
            apply(entity) {
                if (entity.components.has(CollisionVulnerabilityComponent)) {
                    return false;
                }
                const data = entity.components.get(ProjectileDataComponent);
                if (!data || !data.vulnerableTo.length) {
                    return false;
                }
                entity.components.set(CollisionVulnerabilityComponent, {
                    vulnerableTo: new Set(data.vulnerableTo),
                });
                return true;
            },
        });
        registerConditionalDeriver(world, {
            name: 'ProjectileVulnerableToPdDeriver',
            apply(entity) {
                if (entity.components.has(VulnerableToPD)) {
                    return false;
                }
                const data = entity.components.get(ProjectileDataComponent);
                if (!data || !data.vulnerableTo.includes('pointDefense')) {
                    return false;
                }
                entity.components.set(VulnerableToPD, undefined);
                return true;
            },
        });
        registerConditionalDeriver(world, {
            name: 'ProjectileShieldDeriver',
            apply(entity) {
                if (entity.components.has(ShieldComponent)) {
                    return false;
                }
                const data = entity.components.get(ProjectileDataComponent);
                if (!data || !data.vulnerableTo.includes('pointDefense')) {
                    return false;
                }
                entity.components.set(ShieldComponent, new Stat({
                    current: data.physics.shield,
                    max: data.physics.shield,
                    recharge: data.physics.shieldRecharge,
                }));
                return true;
            },
        });
        registerConditionalDeriver(world, {
            name: 'ProjectileArmorDeriver',
            apply(entity) {
                if (entity.components.has(ArmorComponent)) {
                    return false;
                }
                const data = entity.components.get(ProjectileDataComponent);
                if (!data || !data.vulnerableTo.includes('pointDefense')) {
                    return false;
                }
                entity.components.set(ArmorComponent, new Stat({
                    current: data.physics.armor,
                    max: data.physics.armor,
                    recharge: data.physics.armorRecharge,
                }));
                return true;
            },
        });
        registerConditionalDeriver(world, {
            name: 'ProjectileAnimationDeriver',
            apply(entity) {
                if (entity.components.has(AnimationComponent)
                    || !entity.components.has(CreateTime)) {
                    return false;
                }
                const data = entity.components.get(ProjectileDataComponent);
                if (!data) {
                    return false;
                }
                entity.components.set(AnimationComponent, data.animation);
                return true;
            },
        });
        registerConditionalDeriver(world, {
            name: 'ProjectileHurtboxDeriver',
            apply(entity, gameData) {
                if (entity.components.has(HurtboxHullComponent)
                    || !entity.components.has(ProjectileComponent)
                    || !entity.components.has(CollisionHitterComponent)) {
                    return false;
                }
                const data = entity.components.get(ProjectileDataComponent);
                if (!data) {
                    return false;
                }
                const hull = hullFromAnimation(data.animation, gameData);
                if (!hull) {
                    return false;
                }
                const movement = entity.components.get(MovementStateComponent);
                if (movement) {
                    poseHullFromMovement(
                        hull, movement, entity.components.get(AnimationComponent));
                }
                entity.components.set(HurtboxHullComponent, hull);
                return true;
            },
        });
        registerConditionalDeriver(world, {
            name: 'ProjectileBlastHullDeriver',
            apply(entity) {
                if (entity.components.has(ProjectileBlastHull)) {
                    return false;
                }
                const data = entity.components.get(ProjectileDataComponent);
                if (!data || !data.blastRadius) {
                    return false;
                }
                entity.components.set(ProjectileBlastHull, new CompositeHull([
                    new SAT.Circle(new SAT.Vector(0, 0), data.blastRadius),
                ]));
                return true;
            },
        });
        registerConditionalDeriver(world, {
            name: 'ProxFuseDeriver',
            apply(entity) {
                if (entity.components.has(ProxFuseComponent)) {
                    return false;
                }
                const data = entity.components.get(ProjectileDataComponent);
                if (!data || !(data.proxRadius > 0)) {
                    return false;
                }
                entity.components.set(ProxFuseComponent, true);
                return true;
            },
        });
        registerConditionalDeriver(world, {
            name: 'BlastHurtboxDeriver',
            apply(entity) {
                if (entity.components.has(HurtboxHullComponent)) {
                    return false;
                }
                const radius = entity.components.get(BlastRadiusComponent);
                if (radius === undefined) {
                    return false;
                }
                const hull = new CompositeHull([
                    new SAT.Circle(new SAT.Vector(0, 0), radius),
                ]);
                const movement = entity.components.get(MovementStateComponent);
                if (movement) {
                    poseHullFromMovement(hull, movement);
                }
                entity.components.set(HurtboxHullComponent, hull);
                return true;
            },
        });

        world.addSystem(ProjectileGuidanceSystem);
        world.addSystem(ProjectileLifespanSystem);
        world.addSystem(ProjectileCollisionSystem);
        world.addSystem(ProjectileProximityFuseSystem);
        world.addSystem(ProjectileDeathSystem);
        world.addSystem(ProjectileHurtboxProvider);
        world.addSystem(ProjectileExplodeSystem);
        world.addSystem(ProjectileBlastSystem);
    }
}
