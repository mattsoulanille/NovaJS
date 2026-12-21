import { ProjectileWeaponData } from "novadatainterface/weapon_data";
import { Entity } from "nova_ecs/entity";
import { MovementPhysics, MovementPhysicsComponent, MovementState, MovementStateComponent } from "nova_ecs/plugins/movement_plugin";
import { MultiplayerData } from "nova_ecs/plugins/multiplayer_plugin";
import { RandomResource, RandomState } from "nova_ecs/plugins/random_plugin";
import { SnapshotPolicies, SnapshotPoliciesResource } from "nova_ecs/plugins/snapshot_plugin";
import { TimeResource } from "nova_ecs/plugins/time_plugin";
import { DigestResource } from "nova_ecs/plugins/world_hash";
import { Resource } from "nova_ecs/resource";
import { DefaultMap } from "nova_ecs/utils";
import { World } from "nova_ecs/world";
import {
    AnimationComponent, AsteroidComponent, CollisionHitterComponent,
    CollisionVulnerabilityComponent, ControlState, CreateTime, DebrisComponent,
    GovtComponent, HitboxHullComponent,
    HurtboxHullComponent, IdFactoryResource, ProjectileBlastHull,
    ProjectileComponent, ProjectileDataComponent, RoomRulesComponent,
    RoomSpeedComponent,
    ShotFamilyBudget, Stat, TumbleAnimationComponent,
} from "./core/index.js";
import {
    ActiveSecondaryWeapon, AsteroidDataComponent, AsteroidFieldComponent,
    BeamDataComponent, BeamStateComponent, BlastDoneComponent,
    BlastRadiusComponent, DecoyTargetComponent, defaultWeaponLocalState,
    GuidanceComponent, JamDecisionComponent, JammingComponent,
    ProxFuseComponent, SubCounts, TargetIndexComponent, WeaponsComponent,
} from "./combat/index.js";
import {
    AppliedOutfitsComponent, ArmorComponent, BlastDamageComponent,
    BlastIgnoreComponent, BoardedComponent, BoardingComponent,
    BootyComponent, Cargo,
    CargoComponent, CloakActiveComponent, CloakComponent,
    CloakScannerComponent, DisabledComponent, ExplodingComponent,
    FiringGroupComponent, FoldStateComponent, FuelComponent,
    ImmuneToPlayerComponent, IonizationColorComponent, IonizationComponent,
    IsIonizedComponent, OutfitsState, OutfitsStateComponent, OwnerComponent,
    RepairComponent, ShieldComponent, ShieldFlashComponent, ShipComponent,
    ShipDataComponent, ShipExplosionComponent, ShipPhysicsComponent,
    SourceComponent,
    StellarDefenderComponent, TargetComponent, VulnerableToPD, WeaponsState,
    WeaponsStateComponent,
} from "./ship/index.js";
import {
    CombatRatingComponent, DamageAttributionComponent, IffComponent,
    LegalRecordsComponent,
} from "./reputation/index.js";
import {
    AnalogControlComponent, ControlledByComponent, CreditsComponent,
    EscortCommandComponent, EscortIdentityComponent, EscortOrdersComponent,
    EscortPayrollComponent, MissionShipComponent,
    PendingMissionJumpComponent, PlayerEscortComponent,
    PlayerShipSelector, ShipControlStateComponent,
} from "./player/index.js";
import {
    ArrivalBrakeComponent, HyperspaceArrivalComponent, JumpComponent, PlanetComponent,
    PlanetDataComponent, PlanetTargetComponent,
} from "./travel/index.js";
import {
    BayFighterComponent, CollectableEscortComponent,
    ReturnComponent, ReturnWhenTargetRemovedComponent,
} from "./escorts/index.js";
import {
    AggressionComponent, ChooseRandomTargetComponent,
    ContrabandScannedComponent, DeathAIComponent, FollowComponent,
    FormationComponent, NpcComponent, ShootAllWeaponsComponent,
    SystemHoldComponent,
} from "./npc/index.js";
import {
    ActiveRanksComponent, AggressionSuppressGovtsComponent,
    ControlBitsComponent,
} from "./ncb/index.js";
import { NpcSpawnerComponent, PersComponent } from "./spawn/index.js";
import { ReturnToQueueComponent } from "./core/index.js";
import { SingletonComponent } from "nova_ecs/world";

/**
 * A wire codec for data that is already JSON-safe. (The snapshot layer
 * clones around encode and decode, so sharing is fine here.)
 */
function passthroughWire<Data = unknown>() {
    return {
        encode: (data: Data) => data as unknown,
        decode: (encoded: unknown) => encoded as Data,
    };
}

/**
 * Everything the derivers of the skipped components read of a ship: its ship
 * data and every outfit's count, in the Map's order (deriveShipPhysics adds
 * floats up in it).
 */
export function outfitDerivationInputs(entity: Entity): unknown[] {
    const outfits = entity.components.get(OutfitsStateComponent);
    const inputs: unknown[] = [
        entity.components.get(ShipDataComponent), outfits !== undefined,
    ];
    if (outfits !== undefined) {
        for (const [id, { count }] of outfits) {
            inputs.push(id, count);
        }
    }
    return inputs;
}

/**
 * Registers how each kind of simulation state is captured in rollback
 * snapshots. Serializer-registered components default to a codec
 * roundtrip and are not listed here; this configures the exceptions:
 * - share: immutable static game data and derived structures that are
 *   recomputed every step before use (hulls).
 * - clone: mutable simulation state that is not serializer-registered.
 * - skip: state re-derived at restore or recomputed before use.
 */
export function configureSnapshotPolicies(world: World) {
    const policies = new SnapshotPolicies();
    world.resources.set(SnapshotPoliciesResource, policies);

    // Immutable static game data: share the reference. (These are
    // serializer-registered, but a codec roundtrip of e.g. full
    // ShipData per snapshot would dominate the cost.)
    policies.set(ShipDataComponent, { policy: 'share' });
    policies.set(PlanetDataComponent, { policy: 'share' });
    policies.set(AsteroidDataComponent, { policy: 'share' });
    policies.set(ProjectileDataComponent, { policy: 'share' });
    policies.set(BeamDataComponent, { policy: 'share' });
    policies.set(AnimationComponent, { policy: 'share' });
    // ExplosionDataComponent has no policy on purpose (ruling #272): no
    // simulation entity carries it — explosions are display-only
    // (core/animation_plugin.ts) — so a snapshot never meets it.
    policies.set(BlastDamageComponent, { policy: 'share' });
    policies.set(SourceComponent, { policy: 'share' });
    // CreateTime's data is a primitive number (CreateTimeProvider stamps
    // time.time at creation, not a reference to the TimeResource
    // object), so 'share' stores it by value and a pinned checkpoint
    // cannot drift with the live clock. The clock itself is detached
    // too: the 'time' resource policy below saves a shallow copy of the
    // flat Time object.
    policies.set(CreateTime, { policy: 'share' });
    // A primitive number too, replaced (never mutated) by fireSubs.
    policies.set(ShotFamilyBudget, { policy: 'share' });

    // Hulls carry per-step scratch state (position, frame), but it is
    // recomputed from movement every step before collisions use it.
    policies.set(HitboxHullComponent, { policy: 'share' });
    policies.set(HurtboxHullComponent, { policy: 'share' });
    policies.set(ProjectileBlastHull, { policy: 'share' });

    // Re-derived from ship data and outfits at restore, unless those are as
    // they were when a restore last derived them (the derivers also read
    // game data, which a world's caches never change).
    const derivedFromOutfits = {
        policy: 'skip' as const,
        derivedFrom: outfitDerivationInputs,
    };
    policies.set(ShipPhysicsComponent, derivedFromOutfits);
    // The cloak CAPABILITY is derived from owned outfits and re-derived
    // at restore by CloakDeriver (like ship physics / weapons), so it is
    // skipped from snapshots. The cloak ACTIVE toggle
    // (CloakActiveComponent) is real sim state and is serializer/delta-
    // registered, so it is handled by the default codec path.
    policies.set(CloakComponent, derivedFromOutfits);
    // The cloak-scanner capability is likewise derived from outfits.
    policies.set(CloakScannerComponent, derivedFromOutfits);
    // The IFF capability is derived from owned outfits and re-derived at
    // restore by IffDeriver, exactly like the cloak capability.
    policies.set(IffComponent, derivedFromOutfits);
    // The ModType 49 repair-system capability is likewise derived from
    // outfits (RepairDeriver). The disabled STATE (DisabledComponent) is
    // real sim state and serializer-registered, so it takes the default
    // codec path.
    policies.set(RepairComponent, derivedFromOutfits);

    // Enum-valued / tag markers; effectively immutable.
    policies.set(GuidanceComponent, { policy: 'share' });
    policies.set(ProxFuseComponent, { policy: 'share' });
    policies.set(BlastRadiusComponent, { policy: 'share' });
    policies.set(SingletonComponent, { policy: 'share' });
    policies.set(AppliedOutfitsComponent, { policy: 'share' });
    policies.set(RoomRulesComponent, { policy: 'share' });
    // Replaced, never mutated (applyRoomSpeed).
    policies.set(RoomSpeedComponent, { policy: 'share' });
    policies.set(PlayerShipSelector, { policy: 'share' });
    policies.set(ReturnComponent, { policy: 'share' });
    policies.set(CollectableEscortComponent, { policy: 'share' });
    // Static decoy weight (asteroids); never mutated.
    policies.set(DecoyTargetComponent, { policy: 'share' });

    policies.set(TargetIndexComponent, {
        policy: 'clone',
        clone: data => ({ ...data }),
    });

    // Mutable unregistered simulation state: explicit clones.
    policies.set(WeaponsComponent, {
        policy: 'clone',
        clone: map => map.cloneWith(state => ({ ...state })),
    });
    policies.set(SubCounts, {
        policy: 'clone',
        clone: map => map.cloneWith(),
    });
    // CollisionHitter.hitTypes is never mutated after construction.
    policies.set(CollisionHitterComponent, { policy: 'share' });
    policies.set(CollisionVulnerabilityComponent, {
        policy: 'shareIf',
        // Projectiles and asteroids never mutate their vulnerability sets;
        // ships do (bay_plugin's ReturnVulnerabilitySystem toggles 'return_escorts').
        shareIf: entity => entity.components.has(ProjectileDataComponent)
            || entity.components.has(AsteroidComponent),
        fallback: {
            policy: 'clone',
            clone: vulnerability => ({ vulnerableTo: new Set(vulnerability.vulnerableTo) }),
        },
    });
    policies.set(BlastIgnoreComponent, {
        policy: 'clone',
        clone: ignore => new Set(ignore),
    });

    // Value-typed and marker components: sharing is copying.
    policies.set(ExplodingComponent, { policy: 'share' });
    policies.set(FollowComponent, { policy: 'share' });
    policies.set(ShootAllWeaponsComponent, { policy: 'share' });
    policies.set(DeathAIComponent, { policy: 'share' });
    policies.set(ImmuneToPlayerComponent, { policy: 'share' });
    // What a boarded ship yields (ship/booty.ts): stamped at the spawn,
    // never edited afterwards.
    policies.set(BootyComponent, { policy: 'share' });
    policies.set(ReturnWhenTargetRemovedComponent, { policy: 'share' });
    // The queue reference is shared machinery, not per-entity state.
    policies.set(ReturnToQueueComponent, { policy: 'share' });

    policies.set(ChooseRandomTargetComponent, {
        policy: 'clone',
        clone: data => ({ ...data }),
    });
    // Which bay launched this fighter. Cloned, not shared: it is an
    // object, and the snapshot must not alias the live world's copy.
    policies.set(BayFighterComponent, {
        policy: 'clone',
        clone: data => ({ ...data }),
    });
    policies.set(BlastDoneComponent, {
        policy: 'clone',
        clone: data => ({ ...data }),
    });
    // The exploding hull's mass, on the blast a ship's final explosion
    // drops (ship_explosion_plugin.ts). Cloned, not shared: it is an
    // object, so the snapshot must not alias the live world's copy.
    policies.set(ShipExplosionComponent, {
        policy: 'clone',
        clone: data => ({ ...data }),
    });
    policies.set(ShipControlStateComponent, {
        policy: 'clone',
        clone: state => new Map(state),
    });
    policies.set(AnalogControlComponent, {
        policy: 'clone',
        clone: data => ({ ...data }),
    });

    // Fast in-memory rollback policies for hot serializer-registered
    // components. Without these, every rollback tick pays an io-ts encode
    // plus cloneEncoded on every entity (and io-ts decode on restore).
    // wireComponentsOfStored still routes 'value' entries through the
    // serializer for wire snapshots, so wire encoding is unchanged.
    const shallowClone = {
        policy: 'clone' as const,
        clone: <T extends object>(data: T): T => ({ ...data }),
    };
    const compactStat = {
        policy: 'compact' as const,
        save: (s: Stat): unknown => {
            const cur = s.current;
            const max = s.max;
            const min = s.min;
            const rech = s.recharge;
            // Undamaged zero-recharge stats (all PD-vulnerable missiles in
            // flight) pack to a single primitive number — zero heap allocations.
            if (cur === max && min === 0 && rech === 0
                && !Object.is(cur, -0) && !Object.is(max, -0)
                && !Object.is(min, -0) && !Object.is(rech, -0)) {
                return max;
            }
            return { current: cur, max, min, recharge: rech };
        },
        restore: (saved: unknown): Stat => {
            if (typeof saved === 'number') {
                return new Stat({ current: saved, max: saved, min: 0, recharge: 0 });
            }
            const o = saved as { current: number, max: number, min: number, recharge: number };
            return new Stat({
                current: o.current,
                max: o.max,
                min: o.min,
                recharge: o.recharge,
            });
        },
        restoreInPlace: (existing: Stat, saved: unknown) => {
            if (typeof saved === 'number') {
                if (existing.current === saved && existing.max === saved
                    && existing.min === 0 && existing.recharge === 0
                    && !Object.is(existing.current, -0) && !Object.is(existing.max, -0)
                    && !Object.is(existing.min, -0) && !Object.is(existing.recharge, -0)) {
                    existing.lastSent = 0;
                    return;
                }
                existing.getDelta();
                existing.applyDelta({ current: saved, max: saved, min: 0, recharge: 0 });
                existing.lastSent = 0;
                return;
            }
            const o = saved as { current: number, max: number, min: number, recharge: number };
            existing.getDelta();
            existing.applyDelta(o);
            existing.lastSent = 0;
        },
    };
    // Position, Vector, and Angle are immutable value objects (readonly
    // coordinates/angle, never mutated in place), so a fast inline copy of
    // MovementState detaches the record while preserving bit-exact values
    // (including -0 and non-finite numbers) with zero codec overhead.
    policies.set(MovementStateComponent, {
        policy: 'clone',
        clone: (s: MovementState): MovementState => {
            if (s.turnTo === undefined && s.targetSpeed === undefined
                && s.teleportCount === undefined) {
                return {
                    position: s.position,
                    velocity: s.velocity,
                    rotation: s.rotation,
                    turning: s.turning,
                    turnBack: s.turnBack,
                    accelerating: s.accelerating,
                };
            }
            const copy: MovementState = {
                position: s.position,
                velocity: s.velocity,
                rotation: s.rotation,
                turning: s.turning,
                turnBack: s.turnBack,
                accelerating: s.accelerating,
            };
            if (s.turnTo !== undefined) copy.turnTo = s.turnTo;
            if (s.targetSpeed !== undefined) copy.targetSpeed = s.targetSpeed;
            if (s.teleportCount !== undefined) copy.teleportCount = s.teleportCount;
            return copy;
        },
        restoreInPlace: (existing: MovementState, saved: MovementState) => {
            existing.position = saved.position;
            existing.velocity = saved.velocity;
            existing.rotation = saved.rotation;
            existing.turning = saved.turning;
            existing.turnBack = saved.turnBack;
            existing.accelerating = saved.accelerating;
            if (saved.turnTo !== undefined) {
                existing.turnTo = saved.turnTo;
            } else if (existing.turnTo !== undefined) {
                delete existing.turnTo;
            }
            if (saved.targetSpeed !== undefined) {
                existing.targetSpeed = saved.targetSpeed;
            } else if (existing.targetSpeed !== undefined) {
                delete existing.targetSpeed;
            }
            if (saved.teleportCount !== undefined) {
                existing.teleportCount = saved.teleportCount;
            } else if (existing.teleportCount !== undefined) {
                delete existing.teleportCount;
            }
        },
    });
    policies.set(MovementPhysicsComponent, {
        policy: 'shareIf',
        // Projectile MovementPhysics is immutable after spawn; ships rewrite
        // theirs every tick in EffectiveMovementPhysicsSystem.
        shareIf: entity => entity.components.has(ProjectileDataComponent),
        fallback: {
            policy: 'clone',
            clone: (p: MovementPhysics): MovementPhysics => ({
                maxVelocity: p.maxVelocity,
                turnRate: p.turnRate,
                acceleration: p.acceleration,
                movementType: p.movementType,
            }),
            restoreInPlace: (existing: MovementPhysics, saved: MovementPhysics) => {
                existing.maxVelocity = saved.maxVelocity;
                existing.turnRate = saved.turnRate;
                existing.acceleration = saved.acceleration;
                existing.movementType = saved.movementType;
            },
        },
    });
    policies.set(ShieldComponent, compactStat);
    policies.set(ArmorComponent, compactStat);
    policies.set(FuelComponent, compactStat);
    policies.set(IonizationComponent, compactStat);
    policies.set(VulnerableToPD, { policy: 'share' });
    policies.set(IsIonizedComponent, { policy: 'share' });
    policies.set(IonizationColorComponent, shallowClone);
    // Always replaced via components.set(), never mutated in place.
    policies.set(ShieldFlashComponent, { policy: 'share' });
    // Immutable after creation (never mutated in place): sharing avoids
    // both rollback clone churn and DeltaFrameEncoder re-encoding/diffing.
    policies.set(TumbleAnimationComponent, { policy: 'share' });
    policies.set(ProjectileComponent, { policy: 'share' });
    policies.set(FiringGroupComponent, { policy: 'share' });
    policies.set(OwnerComponent, { policy: 'share' });
    policies.set(AsteroidComponent, {
        policy: 'clone',
        clone: d => ({ id: d.id, health: d.health }),
        restoreInPlace: (existing, saved) => {
            existing.id = saved.id;
            existing.health = saved.health;
        },
    });
    policies.set(DebrisComponent, shallowClone);
    policies.set(TargetComponent, {
        policy: 'compact',
        save: d => d.target,
        restore: saved => ({ target: saved as string | undefined }),
        restoreInPlace: (existing, saved) => {
            existing.target = saved as string | undefined;
        },
    });
    policies.set(PlanetTargetComponent, shallowClone);
    // JamDecisionComponent is always replaced via components.set(), never
    // mutated in place.
    policies.set(JamDecisionComponent, { policy: 'share' });
    policies.set(JammingComponent, {
        policy: 'clone',
        clone: d => [d[0], d[1], d[2], d[3]] as [number, number, number, number],
    });
    policies.set(GovtComponent, shallowClone);
    policies.set(ShipComponent, shallowClone);
    policies.set(PlanetComponent, shallowClone);
    policies.set(MultiplayerData, shallowClone);
    policies.set(EscortCommandComponent, shallowClone);
    policies.set(FormationComponent, shallowClone);
    policies.set(NpcComponent, {
        policy: 'clone',
        clone: npc => npc.waypoint !== undefined
            ? { ...npc, waypoint: [npc.waypoint[0], npc.waypoint[1]] as [number, number] }
            : { ...npc },
    });
    policies.set(OutfitsStateComponent, {
        policy: 'clone',
        clone: map => {
            const copy: OutfitsState = new Map();
            for (const [id, state] of map) {
                copy.set(id, { ...state });
            }
            return copy;
        },
    });
    policies.set(CargoComponent, {
        policy: 'clone',
        clone: map => new Map(map) as Cargo,
    });
    policies.set(WeaponsStateComponent, {
        policy: 'clone',
        clone: map => {
            const copy: WeaponsState = new Map();
            for (const [id, state] of map) {
                copy.set(id, state.ammoOutfits
                    ? { ...state, ammoOutfits: [...state.ammoOutfits] }
                    : { ...state });
            }
            return copy;
        },
    });
    // Fast in-memory rollback policies for remaining hot beam, ship, and
    // singleton components (avoids slow io-ts encode/decode per tick).
    policies.set(BeamStateComponent, {
        policy: 'clone',
        clone: d => ({ ...d }),
        restoreInPlace: (existing, saved) => {
            existing.pointToTarget = saved.pointToTarget;
            existing.exitPointData = saved.exitPointData;
            existing.hitDist = saved.hitDist;
            existing.targetHit = saved.targetHit;
            existing.aimOffset = saved.aimOffset;
            existing.countRate = saved.countRate;
        },
    });
    policies.set(DisabledComponent, shallowClone);
    policies.set(CloakActiveComponent, shallowClone);
    policies.set(FoldStateComponent, shallowClone);
    policies.set(ActiveSecondaryWeapon, shallowClone);
    policies.set(ControlledByComponent, shallowClone);
    policies.set(DamageAttributionComponent, shallowClone);
    policies.set(MissionShipComponent, shallowClone);
    // The nested movement is immutable until copied onto the arriving ship.
    policies.set(PendingMissionJumpComponent, shallowClone);
    // Two numbers, counted down in place.
    policies.set(ArrivalBrakeComponent, shallowClone);
    policies.set(PlayerEscortComponent, shallowClone);
    policies.set(EscortIdentityComponent, shallowClone);
    policies.set(EscortOrdersComponent, shallowClone);
    policies.set(EscortPayrollComponent, {
        policy: 'clone',
        clone: ships => [...ships],
    });
    policies.set(StellarDefenderComponent, shallowClone);
    policies.set(PersComponent, shallowClone);
    policies.set(JumpComponent, shallowClone);
    policies.set(HyperspaceArrivalComponent, shallowClone);
    policies.set(SystemHoldComponent, shallowClone);
    policies.set(ContrabandScannedComponent, {
        policy: 'clone',
        clone: s => s.found ? { ...s, found: [...s.found] } : { ...s },
    });
    policies.set(BoardedComponent, shallowClone);
    policies.set(BoardingComponent, shallowClone);
    policies.set(CreditsComponent, shallowClone);
    policies.set(CombatRatingComponent, shallowClone);
    policies.set(ControlBitsComponent, {
        policy: 'clone',
        clone: set => new Set(set),
    });
    policies.set(ActiveRanksComponent, {
        policy: 'clone',
        clone: set => new Set(set),
    });
    policies.set(AggressionSuppressGovtsComponent, {
        policy: 'clone',
        clone: set => new Set(set),
    });
    policies.set(LegalRecordsComponent, {
        policy: 'clone',
        clone: map => new Map(map),
    });
    policies.set(AggressionComponent, {
        policy: 'clone',
        clone: map => {
            const copy = new Map();
            for (const [id, entry] of map) {
                copy.set(id, { ...entry });
            }
            return copy;
        },
    });
    policies.set(AsteroidFieldComponent, {
        policy: 'clone',
        clone: field => ({ ...field, types: [...field.types] }),
    });
    policies.set(NpcSpawnerComponent, {
        policy: 'clone',
        // `entries` and `persEntries` are immutable genesis tables; only the
        // mutable fields and arrival queue need copying.
        clone: spawner => ({
            ...spawner,
            ...(spawner.spawnBits ? { spawnBits: [...spawner.spawnBits] } : {}),
            ...(spawner.gateArrivals
                ? { gateArrivals: spawner.gateArrivals.map(a => ({ ...a })) }
                : {}),
        }),
    });

    // --- Wire snapshots (server archive, late join, desync resync) ---
    // Serializer-registered components cross the wire through their
    // codecs automatically. The rest either get an explicit JSON-safe
    // wire codec here, or are marked wire-derived: the restoring world
    // rebuilds them (per-step scratch recomputed before use, local
    // machinery, or completeEntity-derived data).
    // Hulls and conditional projectile tags are deterministically rebuilt
    // on restore by conditional derivers (core/entity_factory.ts), cutting
    // wire snapshot size by ~85%+.
    policies.setWireDerived(HitboxHullComponent);
    policies.setWireDerived(HurtboxHullComponent);
    policies.setWireDerived(ProjectileBlastHull);
    policies.setWireDerived(ProxFuseComponent);
    policies.setWireDerived(ProjectileComponent);
    policies.setWireDerived(GuidanceComponent);
    // The queue is this world's own pool machinery.
    policies.setWireDerived(ReturnToQueueComponent);
    // Static shared röid data; the restoring world re-derives it from
    // AsteroidComponent (see AsteroidDataDeriver).
    policies.setWireDerived(AsteroidDataComponent);
    // The restoring world's singleton already carries its marker.
    policies.setWireDerived(SingletonComponent);
    // Per-entity conditional wire-derived components: omitted on projectiles,
    // beams, and asteroids where they are 100% deterministic functions of
    // ProjectileDataComponent / BeamDataComponent / AsteroidComponent, while
    // preserved on ships, blasts, bay fighters, debris, and custom decoys.
    policies.setWireDerivedIf(MovementPhysicsComponent,
        has => has(ProjectileDataComponent));
    policies.setWireDerivedIf(CollisionHitterComponent,
        has => has(ProjectileDataComponent) || has(BeamDataComponent));
    policies.setWireDerivedIf(CollisionVulnerabilityComponent,
        has => has(ProjectileDataComponent));
    policies.setWireDerivedIf(VulnerableToPD,
        has => has(ProjectileDataComponent));
    policies.setWireDerivedIf(AnimationComponent,
        has => has(ProjectileDataComponent) && has(CreateTime));
    policies.setWireDerivedIf(DecoyTargetComponent,
        has => has(AsteroidComponent));
    // Undamaged PD-vulnerable projectiles carry their stock full Shield/Armor;
    // omit from wire snapshots and re-derive on restore (damaged missiles still
    // cross the wire with their exact remaining health).
    policies.setWireDerivedIf(ShieldComponent, (has, get) => {
        if (!has(ProjectileDataComponent)) return false;
        const data = get(ProjectileDataComponent) as ProjectileWeaponData | undefined;
        const s = get(ShieldComponent) as Stat | undefined;
        if (!data || !s || !data.vulnerableTo.includes('pointDefense')) return false;
        return Object.is(s.current, data.physics.shield)
            && Object.is(s.max, data.physics.shield)
            && Object.is(s.min, 0)
            && Object.is(s.recharge, data.physics.shieldRecharge);
    });
    policies.setWireDerivedIf(ArmorComponent, (has, get) => {
        if (!has(ProjectileDataComponent)) return false;
        const data = get(ProjectileDataComponent) as ProjectileWeaponData | undefined;
        const s = get(ArmorComponent) as Stat | undefined;
        if (!data || !s || !data.vulnerableTo.includes('pointDefense')) return false;
        return Object.is(s.current, data.physics.armor)
            && Object.is(s.max, data.physics.armor)
            && Object.is(s.min, 0)
            && Object.is(s.recharge, data.physics.armorRecharge);
    });

    // Plain JSON-safe values. (CreateTime and SourceComponent are
    // serializer-registered and cross through their typed Avro codecs.)
    policies.setWire(BlastDamageComponent, passthroughWire());
    policies.setWire(BlastRadiusComponent, passthroughWire<number>());
    policies.setWire(DecoyTargetComponent, passthroughWire());
    policies.setWire(ExplodingComponent, passthroughWire<number>());
    policies.setWire(TargetIndexComponent, passthroughWire());
    policies.setWire(BlastDoneComponent, passthroughWire());
    // {mass: number} — already JSON.
    policies.setWire(ShipExplosionComponent, passthroughWire());
    // {bayWeaponId: string} — already JSON.
    policies.setWire(BayFighterComponent, passthroughWire());
    policies.setWire(ReturnWhenTargetRemovedComponent, {
        encode: () => null,
        decode: () => undefined,
    });

    policies.setWire(CollisionHitterComponent, {
        encode: hitter => [...hitter.hitTypes],
        decode: encoded => ({ hitTypes: new Set(encoded as unknown[]) }),
    });
    policies.setWire(CollisionVulnerabilityComponent, {
        encode: vulnerability => [...vulnerability.vulnerableTo],
        decode: encoded => ({ vulnerableTo: new Set(encoded as unknown[]) }),
    });
    policies.setWire(BlastIgnoreComponent, {
        encode: ignore => [...ignore],
        decode: encoded => new Set(encoded as string[]),
    });

    policies.setWire(WeaponsComponent, {
        encode: map => [...map],
        decode: encoded => {
            const map = new DefaultMap<string,
                ReturnType<typeof defaultWeaponLocalState>>(
                    defaultWeaponLocalState);
            for (const [id, state] of encoded as [
                string, ReturnType<typeof defaultWeaponLocalState>][]) {
                map.set(id, state);
            }
            return map;
        },
    });
    policies.setWire(SubCounts, {
        encode: map => [...map],
        decode: encoded => {
            const map = new DefaultMap<string, number>(() => 0);
            for (const [id, count] of encoded as [string, number][]) {
                map.set(id, count);
            }
            return map;
        },
    });
    policies.setWire(ShipControlStateComponent, {
        encode: state => [...state],
        decode: encoded => new Map(encoded as never) as ControlState,
    });
    policies.setWire(AnalogControlComponent, passthroughWire());

    // Simulation-state resources: SIMULATION_RESOURCES, the one list the
    // simulation digest hashes too.
    for (const entry of SIMULATION_RESOURCES) {
        addSimulationResource(policies, world, entry);
    }
}

/**
 * A world resource that is simulation state: rollback snapshots save and
 * restore it, and the simulation digest hashes it. `save` is the ONE
 * representation both use, so a world restored from a snapshot digests
 * exactly like the live world the snapshot came from (restore(save())
 * must make save() return an equal value again).
 */
interface SimulationResourceEntry<Data> {
    name: string;
    resource: Resource<Data>;
    /** A fresh, JSON-safe copy of the resource's state. */
    save(data: Data): unknown;
    restore(data: Data, saved: unknown): void;
}

function simulationResource<Data>(entry: SimulationResourceEntry<Data>) {
    return entry as SimulationResourceEntry<unknown>;
}

/**
 * THE list of world resources that are simulation state, in digest order.
 * Rollback snapshots carry exactly these (configureSnapshotPolicies) and
 * the simulation digest (simulation_digest.ts) hashes exactly these, so a
 * divergence in one shows at the next checkpoint rather than only once it
 * reaches an entity (#398).
 *
 * In:
 * - time: the fixed-timestep clock (time, frame, and the constant deltas).
 *   Every timer and every "now" in the simulation reads it.
 * - random: the sfc32 state. Every random draw of the simulation; a peer
 *   that draws once more than the room is diverged from that moment.
 * - idFactory: the spawn counter. The next minted uuid; a peer that mints
 *   once more names every later spawn differently.
 *
 * Out, deliberately (none of these is saved by rollback snapshots either):
 * - peer-local: CommunicatorResource (this peer's uuid), PlatformResource
 *   ('worker' / 'node' / 'browser' differ between a client and the
 *   archive), ControlsResource and KeyboardResource (local input devices),
 *   InputRefusalResource (the archive's reporting hook), and every display
 *   resource. The entity side's peer-local exclusion is
 *   PEER_LOCAL_COMPONENTS (player/ship_control.ts).
 * - constant per room, fixed at genesis from the system id and the game
 *   data, so the room and the build handshake already pin them:
 *   FixedTimestep, SystemId, MissileGuidance, SystemInterference,
 *   ReinforcementFleet, DefenseFleets, Govts, LegalGeography, the staged
 *   weapon entries and game-data caches.
 * - machinery: SnapshotPolicies, Serializer, EntityDerivers, async
 *   providers, CacheMissPolicy.
 * A new resource the simulation MUTATES belongs in this list (and so in
 * the snapshot); anything else belongs in one of the groups above.
 */
export const SIMULATION_RESOURCES: readonly SimulationResourceEntry<unknown>[] = [
    simulationResource({
        name: 'time',
        resource: TimeResource,
        save: time => ({ ...time }),
        restore: (time, saved) => Object.assign(time, saved),
    }),
    simulationResource({
        name: 'random',
        resource: RandomResource,
        save: random => random.getState(),
        restore: (random, saved) => random.setState(saved as RandomState),
    }),
    simulationResource({
        name: 'idFactory',
        resource: IdFactoryResource,
        save: idFactory => idFactory.getState(),
        restore: (idFactory, saved) => idFactory.setState(saved as number),
    }),
];

function addSimulationResource(policies: SnapshotPolicies, world: World,
    entry: SimulationResourceEntry<unknown>) {
    // Captured once, as before: a world that holds the resource keeps the
    // same instance for its lifetime.
    const data = world.resources.get(entry.resource);
    if (data === undefined) {
        return;
    }
    policies.addResource({
        name: entry.name,
        save: () => entry.save(data),
        restore: saved => entry.restore(data, saved),
    });
}

/**
 * The simulation digest's resource list (nova_ecs hashSimulation):
 * SIMULATION_RESOURCES, read through the same `save` the snapshot uses.
 * A world without one of them hashes it as absent.
 */
export const SIMULATION_DIGEST_RESOURCES: readonly DigestResource[] =
    SIMULATION_RESOURCES.map(entry => ({
        name: entry.name,
        read: (world: World) => {
            const data = world.resources.get(entry.resource);
            return data === undefined ? undefined : entry.save(data);
        },
    }));
