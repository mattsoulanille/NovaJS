import { MovementPhysicsComponent, MovementStateComponent } from "nova_ecs/plugins/movement_plugin";
import { MultiplayerData } from "nova_ecs/plugins/multiplayer_plugin";
import { RandomResource } from "nova_ecs/plugins/random_plugin";
import { SnapshotPolicies, SnapshotPoliciesResource } from "nova_ecs/plugins/snapshot_plugin";
import { TimeResource } from "nova_ecs/plugins/time_plugin";
import { DefaultMap } from "nova_ecs/utils";
import { World } from "nova_ecs/world";
import {
    AnimationComponent, AsteroidComponent, CollisionHitterComponent,
    CollisionVulnerabilityComponent, ControlState, CreateTime, DebrisComponent,
    decodeHull, encodeHull, GovtComponent, HitboxHullComponent,
    HurtboxHullComponent, IdFactoryResource, ProjectileBlastHull,
    ProjectileComponent, ProjectileDataComponent, ShotFamilyBudget, Stat,
    TumbleAnimationComponent,
} from "./core/index.js";
import {
    AsteroidDataComponent, BlastDoneComponent, DecoyTargetComponent,
    defaultWeaponLocalState, GuidanceComponent, JamDecisionComponent,
    JammingComponent, SubCounts, TargetIndexComponent,
    WeaponsComponent,
} from "./combat/index.js";
import {
    ArmorComponent, BlastDamageComponent, BlastIgnoreComponent,
    Cargo, CargoComponent, CloakComponent, CloakScannerComponent,
    ExplodingComponent, FiringGroupComponent, FuelComponent,
    ImmuneToPlayerComponent,
    IonizationColorComponent, IonizationComponent, IsIonizedComponent,
    OutfitsState, OutfitsStateComponent, OwnerComponent, RepairComponent,
    ShieldComponent, ShipComponent, ShipDataComponent, ShipExplosionComponent,
    ShipPhysicsComponent, SourceComponent, TargetComponent,
    VulnerableToPD, WeaponsState, WeaponsStateComponent,
} from "./ship/index.js";
import { IffComponent } from "./reputation/index.js";
import {
    AnalogControlComponent, EscortCommandComponent, ShipControlStateComponent,
} from "./player/index.js";
import {
    PlanetComponent, PlanetDataComponent, PlanetTargetComponent,
} from "./travel/index.js";
import { BayFighterComponent, ReturnWhenTargetRemovedComponent } from "./escorts/index.js";
import {
    ChooseRandomTargetComponent, DeathAIComponent, FollowComponent,
    FormationComponent, NpcComponent, ShootAllWeaponsComponent,
} from "./npc/index.js";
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

    // Re-derived from ship data and outfits at restore.
    policies.set(ShipPhysicsComponent, { policy: 'skip' });
    // The cloak CAPABILITY is derived from owned outfits and re-derived
    // at restore by CloakDeriver (like ship physics / weapons), so it is
    // skipped from snapshots. The cloak ACTIVE toggle
    // (CloakActiveComponent) is real sim state and is serializer/delta-
    // registered, so it is handled by the default codec path.
    policies.set(CloakComponent, { policy: 'skip' });
    // The cloak-scanner capability is likewise derived from outfits.
    policies.set(CloakScannerComponent, { policy: 'skip' });
    // The IFF capability is derived from owned outfits and re-derived at
    // restore by IffDeriver, exactly like the cloak capability.
    policies.set(IffComponent, { policy: 'skip' });
    // The ModType 49 repair-system capability is likewise derived from
    // outfits (RepairDeriver). The disabled STATE (DisabledComponent) is
    // real sim state and serializer-registered, so it takes the default
    // codec path.
    policies.set(RepairComponent, { policy: 'skip' });

    // Enum-valued; effectively immutable.
    policies.set(GuidanceComponent, { policy: 'share' });
    policies.set(SingletonComponent, { policy: 'share' });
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
    policies.set(CollisionHitterComponent, {
        policy: 'clone',
        clone: hitter => ({ hitTypes: new Set(hitter.hitTypes) }),
    });
    policies.set(CollisionVulnerabilityComponent, {
        policy: 'clone',
        clone: vulnerability => ({ vulnerableTo: new Set(vulnerability.vulnerableTo) }),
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
    const cloneStat = {
        policy: 'clone' as const,
        clone: (s: Stat) => new Stat({
            current: s.current,
            max: s.max,
            min: s.min,
            recharge: s.recharge,
        }),
    };
    // Position, Vector, and Angle are immutable value objects (readonly
    // coordinates/angle, never mutated in place), so a shallow copy of
    // MovementState detaches the record while preserving bit-exact values
    // (including -0 and non-finite numbers) with zero codec overhead.
    policies.set(MovementStateComponent, shallowClone);
    policies.set(MovementPhysicsComponent, shallowClone);
    policies.set(ShieldComponent, cloneStat);
    policies.set(ArmorComponent, cloneStat);
    policies.set(FuelComponent, cloneStat);
    policies.set(IonizationComponent, cloneStat);
    policies.set(VulnerableToPD, { policy: 'share' });
    policies.set(IsIonizedComponent, { policy: 'share' });
    policies.set(IonizationColorComponent, shallowClone);
    // Immutable after creation (never mutated in place): sharing avoids
    // both rollback clone churn and DeltaFrameEncoder re-encoding/diffing.
    policies.set(TumbleAnimationComponent, { policy: 'share' });
    policies.set(ProjectileComponent, { policy: 'share' });
    policies.set(FiringGroupComponent, { policy: 'share' });
    policies.set(OwnerComponent, { policy: 'share' });
    policies.set(AsteroidComponent, shallowClone);
    policies.set(DebrisComponent, shallowClone);
    policies.set(TargetComponent, shallowClone);
    policies.set(PlanetTargetComponent, shallowClone);
    policies.set(JamDecisionComponent, shallowClone);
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

    // --- Wire snapshots (server archive, late join, desync resync) ---
    // Serializer-registered components cross the wire through their
    // codecs automatically. The rest either get an explicit JSON-safe
    // wire codec here, or are marked wire-derived: the restoring world
    // rebuilds them (per-step scratch recomputed before use, local
    // machinery, or completeEntity-derived data).
    // Hulls cross the wire as resting geometry (see encodeHull).
    const hullWire = {
        encode: encodeHull,
        decode: (encoded: unknown) =>
            decodeHull(encoded as Parameters<typeof decodeHull>[0]),
    };
    policies.setWire(HitboxHullComponent, hullWire);
    policies.setWire(HurtboxHullComponent, hullWire);
    policies.setWire(ProjectileBlastHull, hullWire);
    // The queue is this world's own pool machinery.
    policies.setWireDerived(ReturnToQueueComponent);
    // Static shared röid data; the restoring world re-derives it from
    // AsteroidComponent (see AsteroidDataDeriver).
    policies.setWireDerived(AsteroidDataComponent);
    // The restoring world's singleton already carries its marker.
    policies.setWireDerived(SingletonComponent);

    // Plain JSON-safe values.
    policies.setWire(CreateTime, passthroughWire<number>());
    policies.setWire(SourceComponent, passthroughWire<string>());
    policies.setWire(BlastDamageComponent, passthroughWire());
    policies.setWire(GuidanceComponent, passthroughWire());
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

    // Simulation-state resources.
    const time = world.resources.get(TimeResource);
    if (time) {
        policies.addResource({
            name: 'time',
            save: () => ({ ...time }),
            restore: saved => Object.assign(time, saved),
        });
    }
    const random = world.resources.get(RandomResource);
    if (random) {
        policies.addResource({
            name: 'random',
            save: () => random.getState(),
            restore: saved => random.setState(saved as ReturnType<typeof random.getState>),
        });
    }
    const idFactory = world.resources.get(IdFactoryResource);
    if (idFactory) {
        policies.addResource({
            name: 'idFactory',
            save: () => idFactory.getState(),
            restore: saved => idFactory.setState(saved as number),
        });
    }
}
