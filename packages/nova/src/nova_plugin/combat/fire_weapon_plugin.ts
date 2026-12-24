import * as t from 'io-ts';
import { Animation } from 'novadatainterface/animation';
import { Gettable } from 'novadatainterface/gettable';
import { isNovaIDNotFoundError } from 'novadatainterface/nova_id_not_found_error';
import { WeaponData } from 'novadatainterface/weapon_data';
import { ArgsToData, Emit, EmitFunction, Entities, GetEntity, GetWorld, RunQuery, RunQueryFunction, UUID } from 'nova_ecs/arg_types';
import { Component, UnknownComponent } from 'nova_ecs/component';
import { Angle } from 'nova_ecs/datatypes/angle';
import { Random, RandomResource } from 'nova_ecs/plugins/random_plugin';
import { Position } from 'nova_ecs/datatypes/position';
import { Vector } from 'nova_ecs/datatypes/vector';
import { Entity } from 'nova_ecs/entity';
import { IdFactory, IdFactoryResource, IndexList, spatialBroadphase, StagedWeaponIds, ToroidalGrid } from '../core/index.js';
import { EntityMap, EntityMapWithEvents } from 'nova_ecs/entity_map';
import { Optional } from 'nova_ecs/optional';
import { Plugin } from 'nova_ecs/plugin';
import { DeltaResource } from 'nova_ecs/plugins/delta_plugin';
import { MovementState, MovementStateComponent } from 'nova_ecs/plugins/movement_plugin';
import { markerType, SerializerResource } from 'nova_ecs/plugins/serializer_plugin';
import { Time, TimeResource } from 'nova_ecs/plugins/time_plugin';
import { Provide } from 'nova_ecs/provide';
import { Query } from 'nova_ecs/query';
import { Resource } from 'nova_ecs/resource';
import { System } from 'nova_ecs/system';
import { DefaultMap } from 'nova_ecs/utils';
import { SingletonComponent, World } from 'nova_ecs/world';
import { SimulationGameDataInterface } from '../../client/gamedata/simulation_game_data.js';
// FIRST among the local imports, and deliberately: the leaf module that
// holds OwnerComponent/SourceComponent/VulnerableToPD, which everything
// below (hostility, flock, ship_plugin and their dependencies) also
// wants. See weapon_components.ts for why they do not live here.
import {
    OwnerComponent, OwnerComponentType, SourceComponent, VulnerableToPD,
} from '../ship/index.js';
import { AnimationComponent, ProjectileComponent } from '../core/index.js';
import {
    blindSpotBlocksQuadrant, getQuadrant,
} from './blind_spots.js';
import { CloakActiveComponent, CloakScannerComponent, isTargetable } from '../ship/index.js';
import { ImmuneToPlayerComponent } from '../ship/index.js';
import { PlanetComponent } from '../travel/index.js';
import { ExplodingComponent, ExplodingFinishedSystem } from '../ship/index.js';
import { DisabledComponent } from '../ship/index.js';
import { applyExitPoint, closestExitPointIndex, ExitPointData, getExitPointData } from './exit_point.js';
import { FiringGroup, FiringGroupComponent } from '../ship/index.js';
import { flockRoot, FormationComponent } from '../npc/index.js';
import { PlayerEscortComponent } from '../player/index.js';
import { isInFlock, pointDefenseCovers, pointDefenseInFlock, pointDefenseTargetCovered } from './flock.js';
import { SimulationGameDataResource, SystemIdResource } from '../core/index.js';
import { GovtComponent } from '../core/index.js';
import { firstOrderLead, firstOrderWithFallback } from './guidance.js';
import { isHostileTarget, isPointDefenseEnemy } from './hostility.js';
import { POINT_DEFENSE_SHIP_REACH_FACTOR, PointDefenseCandidate, PointDefenseKind, selectPointDefenseTarget } from './point_defense.js';
import { certainlyBeyond } from '../core/index.js';
import { ShipComponent, ShipDataComponent, ShipDataProvider } from '../ship/index.js';
import { TargetComponent } from '../ship/index.js';
import { WeaponsStateComponent } from '../ship/index.js';
import { aimsTurretsAccurately } from '../player/index.js';
import { burstSize, ShotEnd, submunitionFires } from './submunition_rule.js';
import { engineLimitsOf, PointDefenseRule, roomRulesOf, ShotFamilyBudget, splitFamilyBudget } from '../core/index.js';

// Re-exported so the ~40 existing importers of these three keep working.
export { OwnerComponent, SourceComponent, VulnerableToPD };
export type { OwnerComponentType };

export const WeaponConstructors = new Resource<Map<WeaponData['type'],
    { new(data: WeaponData, runQuery: RunQueryFunction): WeaponEntry }>>('WeaponConstructors');

export const WeaponEntries = new Resource<Gettable<WeaponEntry | undefined>>('WeaponEntries');

/**
 * Fires weapon `id`'s submunitions from the shot `source`, which ended as
 * `end` says; whether each submunition entry fires at all is
 * submunitionFires' call (submunition_rule.ts).
 */
export type FireSubsFunction = (id: string, source: string, end: ShotEnd) => Entity[];
export const FireSubs = new Resource<FireSubsFunction>('FireSubs');

export const SubCounts = new Component<DefaultMap<string, number>>('SubCount');

export interface WeaponLocalState {
    lastFired: number,
    burstCount: number,
    reloadingBurst: boolean,
    wasFiring: boolean,
    exitIndex: number,
    /**
     * The uuid of the last entity this weapon spawned (the last of a
     * simultaneous volley), for wëap Flags3 0x0004 "can't fire another
     * shot of this type until the previous one expires or hits
     * something". Optional (absent until the first shot) so the default
     * state, older snapshots and the wire shape are unchanged.
     */
    lastShot?: string,
}
type WeaponsLocalState = DefaultMap<string, WeaponLocalState>;
export const WeaponsComponent = new Component<WeaponsLocalState>('WeaponsComponent')
export function defaultWeaponLocalState(): WeaponLocalState {
    return {
        lastFired: 0,
        burstCount: 0,
        reloadingBurst: false,
        wasFiring: false,
        exitIndex: 0,
    };
}
// Tracker issue: the local weapon state map is only rebuilt when
// WeaponsStateComponent is REASSIGNED (Provide change detection); an
// in-place change to the set or count of weapons leaves it stale. See
// bay_plugin.ts for why consumeAmmo deliberately relies on that.
export const WeaponsComponentProvider = Provide({
    name: "WeaponsComponentProvider",
    provided: WeaponsComponent,
    update: [WeaponsStateComponent],
    args: [WeaponsStateComponent] as const,
    factory() {
        return new DefaultMap(defaultWeaponLocalState);
    },
    // #237 pin: the pair no longer shares state (the provider declares
    // its write with SetComponent now), but the edge carries the
    // transitive order — FireWeaponPlugin registers after DeathPlugin.
    after: [ExplodingFinishedSystem],
});

/**
 * Picks the exit point this shot leaves the ship from, and advances the
 * weapon's round-robin cursor.
 *
 * Normally a ship cycles through the exit points of the weapon's
 * `exitType` one shot at a time. A weapon with wëap Flags3 0x0010
 * (`firesFromClosestToTarget` — the Ion Cannons) instead fires from
 * whichever exit point is closest to the target, when it has one; with
 * no target it falls back to the round-robin cursor.
 *
 * `targetPosition` is the firer's current target's position, or
 * undefined when it has none. All of this is simulation state (the
 * spawned shot's position), so the choice is pure geometry over
 * replicated state — see closestExitPointIndex.
 *
 * Seam: a point-defense weapon picks its own victim later in
 * fireFromEntity, so a PD weapon carrying the flag would aim from the
 * exit point nearest the ship's SELECTED target rather than the PD
 * victim. No stock weapon is both (only the two Ion Cannons set the
 * flag, and they are beamTurrets), and the selected target is
 * replicated either way, so this stays deterministic.
 */
export function getNextExitpoint(sourceMovement: MovementState, sourceAnimation: Animation,
    weapon: WeaponData, localState: WeaponLocalState,
    targetPosition?: Position) {
    let exitPoint = sourceMovement.position;
    let exitPointData: ExitPointData = {
        position: [0, 0, 0],
        upCompress: [0, 0],
        downCompress: [0, 0],
    }
    if (weapon.exitType !== "center") {
        const exitPoints = sourceAnimation.exitPoints;
        const offset = exitPoints[weapon.exitType];
        // A shän can define no exit points at all for this weapon's
        // class, in which case there is nothing to pick from and the
        // shot leaves from the ship's centre. Skipping the whole block
        // (rather than falling through it) is what keeps `% 0` from
        // writing NaN into exitIndex: that cursor is replicated,
        // wire-serialized state, and JSON turns NaN into null, so a
        // peer restoring the snapshot would not agree with the
        // incumbents about it.
        if (offset.length > 0) {
            if (weapon.firesFromClosestToTarget && targetPosition) {
                localState.exitIndex = closestExitPointIndex(
                    offset, exitPoints, sourceMovement.position,
                    sourceMovement.rotation, targetPosition);
            } else {
                localState.exitIndex =
                    ((localState.exitIndex ?? 0) + 1) % offset.length;
            }

            exitPointData = getExitPointData(sourceAnimation, weapon, localState);
            exitPoint = exitPoint.add(
                applyExitPoint(exitPointData, sourceMovement.rotation)
            ) as Position;
        }
    }

    return { exitPoint, exitPointData };
}

/**
 * The movement state of a target that can still be aimed at, or
 * undefined when there is nothing left to aim at.
 *
 * A TargetComponent holds a uuid, and that uuid outlives what it names.
 * The target's entity can be deleted mid-tick (it jumped out, was
 * captured, was cleaned up by its own death AI) while every
 * TargetComponent naming it still says so: DeleteEvent is QUEUED, so
 * TargetRemovedSystem does not clear those references until the current
 * event finishes, and a rollback restore drops the queued DeleteEvent
 * entirely (World.clearEventQueue). An exploding target is the same
 * situation a beat earlier — it still exists, with a position, but it is
 * a fireball rather than something to shoot at, and every lock on it
 * breaks (DropExplodingTargetSystem) on a tick boundary that firing code
 * must not straddle.
 *
 * Resolving through here rather than trusting the uuid means aiming
 * asks "is there something there?" instead of "was there something
 * there?". Deterministic: entity existence, ExplodingComponent and
 * MovementStateComponent are all replicated simulation state, so every
 * peer answers this identically for a given tick.
 */
export function liveTargetMovement(entities: EntityMap,
    target: string | undefined): MovementState | undefined {
    if (target === undefined) {
        return undefined;
    }
    const entity = entities.get(target);
    if (!entity || entity.components.has(ExplodingComponent)) {
        return undefined;
    }
    return entity.components.get(MovementStateComponent);
}

export function sampleInaccuracy(accuracy: number, random: Random) {
    return 2 * (random.next() - 0.5) * accuracy * (2 * Math.PI / 360);
}

/**
 * Returns evenly spaced angles centered around zero with a given spacing
 * inbetween.
 */
export function getEvenlySpacedAngles(spacing: number, count: number) {
    const angles: Angle[] = [];
    let offset: number;
    if (count % 2 === 1) {
        angles.push(new Angle(0));
        offset = spacing;
        count--;
    } else {
        offset = spacing / 2;
    }

    for (let i = 0; i < count / 2; i++) {
        const angle = i * spacing + offset;
        angles.push(new Angle(angle));
        angles.push(new Angle(-angle));
    }
    return angles;
}

function getRandomInCone(angle: number, count: number, random: Random) {
    const angles: Angle[] = [];
    for (let i = 0; i < count; i++) {
        angles[i] = new Angle((2 * random.next() - 1) * angle);
    }
    return angles;
}

const FireFromEntityQuery = new Query([Optional(WeaponsComponent),
    Entities, MovementStateComponent, AnimationComponent, UUID,
Optional(OwnerComponent), Optional(TargetComponent),
// The firer's ship class, for its shïp-level turret blind spots. Optional
// because plenty of things fire without being ships (projectiles that
// submunition, bay fighters before ShipDataProvider has run); those simply
// have no ship-level blind spots.
Optional(ShipDataComponent), GetEntity] as const, 'FireFromEntityQuery');

const SubsQuery = new Query([WeaponEntries, MovementStateComponent, Optional(SubCounts),
    Optional(OwnerComponent), Optional(TargetComponent), GetEntity] as const);

const ConstructorQuery = new Query([Entities, Emit, WeaponEntries,
    RandomResource, IdFactoryResource, TimeResource,
    SimulationGameDataResource, Optional(SystemIdResource),
    GetWorld, SingletonComponent] as const);

const PointDefenseQuery = new Query([MovementStateComponent, Optional(OwnerComponent),
    UUID, Optional(TargetComponent), GetEntity, VulnerableToPD] as const);

const SubTargetShipsQuery = new Query([UUID, ShipComponent,
    MovementStateComponent, GetEntity] as const, 'SubTargetShipsQuery');

type PointDefenseRow = ArgsToData<[typeof PointDefenseQuery]>[0][number];

interface PointDefenseIndex {
    serial: number;
    dirty: boolean;
    rows: PointDefenseRow[];
    seen: Set<string>;
    /** Every row still holds its entity's live TargetComponent. */
    targetsCurrent: boolean;
    /** The rows by place, but for those from `placed` on (placeRows). */
    grid: ToroidalGrid;
    placed: number;
    near: IndexList;
    readonly prey: PreyByTarget;
}

/**
 * The index's rows as one system's run finds them (World.systemRun): the
 * missiles by whom they fly at, those ships by flock, and the ships by place.
 * A turret in a brawl has hundreds of missiles in reach and may shoot only the
 * few flying at a ship it covers.
 *
 * Both targets and flock links can change in place or by replacement when
 * another system has its turn, hence one run. Within the run (WeaponsSystem's)
 * new shots are added as they come, and a change to one of the flock chains
 * starts it over (onLinksChanged).
 */
interface PreyByTarget {
    run: number;
    /** How many of the index's rows are in here. */
    count: number;
    readonly missiles: Map<string, PointDefenseRow[]>;
    /** flockRoot -> its ships that are flown at. */
    readonly flocks: Map<string, string[]>;
    /** Whoever those flock chains lead through, in the world or not. */
    readonly links: Set<string>;
    readonly ships: PointDefenseRow[];
    readonly shipGrid: ToroidalGrid;
}

/** Puts the rows that are not yet in the index's grid there. */
function placeRows(index: PointDefenseIndex) {
    for (; index.placed < index.rows.length; index.placed++) {
        const { x, y } = index.rows[index.placed][0].position;
        index.grid.insert(x, y);
    }
}

/** The index's rows by target, or undefined where that cannot be kept. */
function preyByTarget(index: PointDefenseIndex, world: World,
    getEntity: (uuid: string) => Entity | undefined)
    : PreyByTarget | undefined {
    const run = world.systemRun;
    if (run === 0 || !index.targetsCurrent) {
        return undefined;
    }
    const { prey, rows } = index;
    if (prey.run !== run) {
        prey.run = run;
        prey.count = 0;
        prey.missiles.clear();
        prey.flocks.clear();
        prey.links.clear();
        prey.ships.length = 0;
        prey.shipGrid.clear();
    }
    for (; prey.count < rows.length; prey.count++) {
        const row = rows[prey.count];
        if (row[4].components.has(ShipComponent)) {
            prey.ships.push(row);
            prey.shipGrid.insert(row[0].position.x, row[0].position.y);
            continue;
        }
        const target = row[3]?.target;
        if (target === undefined) {
            continue; // Flying at nobody: no prey (isPointDefenseCandidate).
        }
        const missiles = prey.missiles.get(target);
        if (missiles) {
            missiles.push(row);
            continue;
        }
        prey.missiles.set(target, [row]);
        const root = flockRoot(target, uuid => {
            prey.links.add(uuid);
            return getEntity(uuid);
        });
        if (root !== undefined) {
            const flock = prey.flocks.get(root);
            if (flock) {
                flock.push(target);
            } else {
                prey.flocks.set(root, [target]);
            }
        }
    }
    return prey;
}

/** The components flockParent (npc/allegiance.ts) follows. */
function isFlockLink(component: UnknownComponent) {
    return component === FormationComponent || component === OwnerComponent
        || component === FiringGroupComponent
        || component === PlayerEscortComponent;
}

const pointDefenseIndices = new WeakMap<World, PointDefenseIndex>();

/**
 * Marks the per-world point-defense spatial index dirty after movement has
 * updated positions in place (so any out-of-step fireFromEntity calls before
 * the next world.step() see the moved positions).
 */
export function invalidatePointDefenseIndex(world: World) {
    const index = pointDefenseIndices.get(world);
    if (index) {
        index.dirty = true;
    }
}

function getPointDefenseIndex(
    world: World,
    entities: EntityMap,
    runQuery: RunQueryFunction): PointDefenseIndex {
    let index = pointDefenseIndices.get(world);
    if (!index) {
        index = {
            serial: -1,
            dirty: true,
            rows: [],
            seen: new Set<string>(),
            targetsCurrent: true,
            grid: new ToroidalGrid(250),
            placed: 0,
            near: new IndexList(),
            prey: {
                run: 0, count: 0, missiles: new Map(), flocks: new Map(),
                links: new Set(), ships: [], shipGrid: new ToroidalGrid(250),
            },
        };
        pointDefenseIndices.set(world, index);
        const tracked = index;
        if (entities instanceof EntityMapWithEvents) {
            const onCandidateAdded = (uuid: string, entity: Entity) => {
                if (tracked.serial !== world.stepSerial || tracked.dirty) {
                    return;
                }
                if (!entity.components.has(VulnerableToPD)) {
                    return;
                }
                if (tracked.seen.has(uuid)) {
                    tracked.dirty = true;
                    return;
                }
                const movement = entity.components.get(MovementStateComponent);
                if (!movement) {
                    return;
                }
                tracked.seen.add(uuid);
                tracked.rows.push([
                    movement,
                    entity.components.get(OwnerComponent),
                    uuid,
                    entity.components.get(TargetComponent),
                    entity,
                    undefined,
                ]);
            };
            const onLinksChanged = (uuid: string) => {
                if (tracked.prey.links.has(uuid)) {
                    tracked.prey.run = 0;
                }
            };
            const onTargetReplaced = (uuid: string) => {
                if (tracked.seen.has(uuid)) {
                    tracked.targetsCurrent = false;
                }
            };
            entities.events.delete.subscribe(deleted => {
                for (const [uuid] of deleted) {
                    onLinksChanged(uuid);
                }
            });
            entities.events.setAlways.subscribe(([uuid, entity]) => {
                onLinksChanged(uuid);
                onCandidateAdded(uuid, entity);
            });
            entities.events.addComponent.subscribe(([uuid, entity, comp]) => {
                if (comp === VulnerableToPD || comp === MovementStateComponent) {
                    onCandidateAdded(uuid, entity);
                } else if (comp === TargetComponent) {
                    onTargetReplaced(uuid);
                }
            });
            entities.events.changeComponentAlways.subscribe(([uuid, entity, comp]) => {
                if (isFlockLink(comp)) {
                    onLinksChanged(uuid);
                }
                if (tracked.serial !== world.stepSerial || tracked.dirty) {
                    return;
                }
                if (comp === VulnerableToPD) {
                    onCandidateAdded(uuid, entity);
                } else if (comp === MovementStateComponent
                    && entity.components.has(VulnerableToPD)) {
                    tracked.dirty = true;
                } else if (comp === TargetComponent) {
                    onTargetReplaced(uuid);
                }
            });
            entities.events.deleteComponent.subscribe(([uuid, , comp]) => {
                if (isFlockLink(comp)) {
                    onLinksChanged(uuid);
                }
                if (tracked.serial === world.stepSerial && !tracked.dirty
                    && (comp === VulnerableToPD || comp === MovementStateComponent)
                    && tracked.seen.has(uuid)) {
                    tracked.dirty = true;
                } else if (comp === TargetComponent) {
                    onTargetReplaced(uuid);
                }
            });
        }
    }
    if (index.serial !== world.stepSerial || index.dirty) {
        const queried = runQuery(PointDefenseQuery);
        index.rows.length = 0;
        index.seen.clear();
        index.grid.clear();
        index.placed = 0;
        index.prey.run = 0;
        for (let i = 0; i < queried.length; i++) {
            const row = queried[i];
            index.rows.push(row);
            index.seen.add(row[2]);
        }
        index.serial = world.stepSerial;
        index.dirty = false;
        index.targetsCurrent = true;
    }
    return index;
}

/** The turret's side of every question a PointDefensePrey answers. */
interface PointDefenseViewer {
    viewerUuid: string;
    viewerEntity: Entity;
    source: string;
    entities: EntityMap;
    getEntity: (uuid: string) => Entity | undefined;
    coverRule: PointDefenseRule;
    gameData: SimulationGameDataInterface;
    now: number;
    systemId: string | undefined;
}

/**
 * Something PD-vulnerable in a turret's reach. The facts that cost something
 * (the flock walks, the hostility verdict) are worked out when the choice asks
 * for them, which for most of what is in reach it never does: it is farther
 * than prey already found, or a missile flying at somebody else. Each is a pure
 * function of the world, which does not change during a choice.
 */
class PointDefensePrey implements PointDefenseCandidate {
    readonly uuid: string;
    readonly movement: MovementState;
    readonly kind: PointDefenseKind;
    readonly owner: string;
    readonly target: string | undefined;
    private readonly entity: Entity;

    constructor(row: PointDefenseRow, readonly distanceSquared: number,
        private readonly viewer: PointDefenseViewer) {
        const [movement, owner, uuid, target, entity] = row;
        this.movement = movement;
        this.uuid = uuid;
        this.entity = entity;
        this.kind = entity.components.has(ShipComponent)
            ? 'fighter' : 'missile';
        this.owner = owner?.owner ?? uuid;
        this.target = target?.target;
    }

    // inFlock is checked for MISSILES too, and deliberately: a shot fired by
    // our escort carries that escort as its owner, so only the flock walk (not
    // the owner comparison) recognises it as ours.
    get inFlock() {
        const { viewerUuid, source, getEntity } = this.viewer;
        return pointDefenseInFlock(this.uuid, this.entity,
            this.kind === 'fighter', viewerUuid, source, getEntity);
    }

    get targetCovered() {
        const { source, coverRule, getEntity } = this.viewer;
        return pointDefenseTargetCovered(this.entity, this.kind === 'fighter',
            source, coverRule, getEntity);
    }

    get hostile() {
        if (this.kind !== 'fighter') {
            return false;
        }
        // The same three filters the nearest-hostile scan applies
        // (hostility.ts): a hulk in its death throes, a ship dead in space,
        // and a ship this one cannot see are not targets. Without them a
        // hostile wreck's stale 'attack' posture could keep a turret firing
        // into it. And shïp Flags2 0x0004 (A13 wave 41; GUESS for PD).
        const { components } = this.entity;
        return !components.has(ExplodingComponent)
            && !components.has(DisabledComponent)
            && isTargetable(components.get(CloakActiveComponent),
                this.viewer.viewerEntity.components.get(CloakScannerComponent))
            && !components.get(ShipDataComponent)?.untargetable
            && isPointDefenseEnemy(this.uuid, this.entity, this.viewer);
    }
}

/**
 * Attaches (and removes) the point defense marker on SHIPS, from the
 * ship class's own data.
 *
 * A step system rather than a Provide or an entity deriver because the
 * marker is a MARKER: its data is `undefined`, which both of those
 * mechanisms read as "not derivable yet". It also has to cope with
 * entities that never pass through staging — a bay fighter is built by
 * BayWeaponEntry.fire and dropped straight into the entity map, so the
 * provider systems are the only thing that ever completes it, and bay
 * fighters are the main reason this feature exists.
 *
 * DETERMINISM: reads only ShipDataComponent, which is derived from
 * synced game data on every peer, and writes an idempotent marker. No
 * PRNG, no clock, no dependence on iteration order. Ordered after
 * ShipDataProvider so a freshly inserted ship is marked on the same tick
 * its data lands rather than the one after.
 */
export const ShipPointDefenseVulnerabilitySystem = new System({
    name: 'ShipPointDefenseVulnerability',
    // WeaponsComponentProvider is a #237 pin (shared: WeaponsComponent,
    // WeaponsStateComponent).
    after: [ShipDataProvider, WeaponsComponentProvider],
    args: [ShipDataComponent, GetEntity] as const,
    step(shipData, entity) {
        const vulnerable = shipData.vulnerableTo.includes('pointDefense');
        if (vulnerable === entity.components.has(VulnerableToPD)) {
            return;
        }
        if (vulnerable) {
            entity.components.set(VulnerableToPD, undefined);
        } else {
            entity.components.delete(VulnerableToPD);
        }
    },
});

/**
 * What came of firing a weapon: the shot, `null` when the room's engine
 * limits refused it (a full shot or beam table, core/engine_limits.ts), or
 * `undefined` when there was nothing to fire (no target, a blind sector).
 * The firing loop (weapon_plugin.ts) needs the difference: a refusal may
 * cost a reload (refusalReloads). It is returned, never kept on the
 * WeaponEntry: every ship mounting the weapon shares that object, and no
 * snapshot covers it (#479).
 */
export type FireResult = Entity | null | undefined;

export abstract class WeaponEntry {
    protected entities: EntityMap;
    protected emit: EmitFunction;
    protected random: Random;
    protected ids: IdFactory;
    /**
     * The world's live simulation clock. Held as a reference, exactly
     * like `entities` and `random` above: TimeSystem mutates the Time
     * object in place and the snapshot policy restores it with
     * Object.assign, so the identity never changes and this always
     * reads the CURRENT tick. Weapon spawning needs it because locking
     * a guided missile on a ship is a timestamped act of war
     * (provokeGuidedLock).
     */
    protected time: Time;
    /**
     * The simulation's game data, held for the same reason `time` is:
     * point defense now has to ask the one hostility rule (hostility.ts)
     * whether a PD-vulnerable SHIP in reach is an enemy, and that rule
     * reads government data.
     */
    protected gameData: SimulationGameDataInterface;
    /**
     * The world's own system, for the same hostility question: a criminal
     * record is judged by the law of the system it is in (reference A14,
     * reputation/local_law.ts). Constant for the world's lifetime.
     */
    protected systemId: string | undefined;
    protected world: World;
    protected abstract pointDefenseRangeSquared: number;

    /** Whether a cap refusal of this weapon's shot costs a reload. */
    refusalReloads(): boolean {
        return false;
    }
    constructor(public data: WeaponData, protected runQuery: RunQueryFunction) {
        let weaponEntries: Gettable<WeaponEntry | undefined>;
        [this.entities, this.emit, weaponEntries, this.random, this.ids,
            this.time, this.gameData, this.systemId, this.world] =
            runQuery(ConstructorQuery)[0];
        if ('submunitions' in this.data) {
            for (const sub of this.data.submunitions) {
                weaponEntries.get(sub.id);
            }
        }
    }

    /**
     * Where an aimed shot points at `target`: the exact intercept
     * (firstOrderWithFallback) for the quadrant turrets' in-arc aim and
     * projectile point defence, the FIRST-ORDER lead (firstOrderLead) for
     * a projectile turret (wëap Guidance 4), MEASURED (reference "A
     * turret's lead, and a lead into a blind sector (the T leftover),
     * wave 50"; only the Guidance-4 turret was flown, so the others keep
     * the intercept). `accurate` (a player's own ship with the
     * Enhancements toggle "Accurate turret aim" on, player/turret_aim.ts
     * aimsTurretsAccurately) keeps that turret on the exact intercept:
     * Matthew's ruling, the original's turrets are rather inaccurate.
     * BeamWeaponEntry points every beam straight at its target instead.
     */
    protected guidance(exitPoint: Position, source: MovementState,
        target: MovementState, accurate = false) {
        if (this.data.guidance === 'turret' && !accurate) {
            return firstOrderLead(exitPoint, source.velocity, target.position,
                target.velocity, this.data.shotSpeed);
        }
        return firstOrderWithFallback(exitPoint, source.velocity, target.position,
            target.velocity, this.data.shotSpeed);
    }

    /**
     * Spawns one shot. `silent` suppresses this shot's firing sound
     * without changing anything else about it — see fireSubs, which uses
     * it so a submunition burst is heard once rather than once per child.
     * Purely an output concern: SoundEvent carries no simulation state,
     * so silencing a shot cannot move the sim.
     *
     * `aimOffset` is the inaccuracy already folded into `angle`, in
     * radians, for shots that are re-aimed after they spawn: a beam is
     * rebuilt from its firing ship every tick and must keep the SAME
     * error it left with (EVN Bible: inaccuracy is the error "as it
     * leaves the ship"), so BeamWeaponEntry stores it. Projectiles carry
     * their heading and ignore it.
     *
     * `submunition` says the shot is a child of another shot (fireSubs)
     * rather than fired directly from a ship (fireFromEntity): under the
     * NovaJS engine limits a submunition is refused at the lower, soft
     * cap (engine_limits.ts). Returns null for a refused shot.
     */
    abstract fire(position: Position, angle: Angle, owner?: string,
        target?: string, source?: string, sourceVelocity?: Vector,
        exitPointData?: ExitPointData, silent?: boolean,
        aimOffset?: number, submunition?: boolean): FireResult;

    /**
     * Stamps a spawned weapon entity (projectile, beam, bay fighter,
     * submunition) with the firer's firing group so its hits are
     * filtered by the friendly-fire pair predicate (see
     * firing_group.ts). The group is the firer's own group when it has
     * one (fleet members, bay fighters, parent projectiles), else the
     * firer's owner-chain root; the govt rides along for the same-govt
     * immunity clause (projectiles only, SAME_GOVT_FIRING_IMMUNITY).
     */
    protected stampFiringGroup(spawned: Entity, firer: Entity,
        ownerUuid: string) {
        const inherited = firer.components.get(FiringGroupComponent);
        const group = inherited?.group ?? ownerUuid;
        const govt = inherited?.govt
            ?? firer.components.get(GovtComponent)?.id;
        const firingGroup: FiringGroup =
            govt === undefined ? { group } : { group, govt };
        spawned.components.set(FiringGroupComponent, firingGroup);
    }

    /**
     * What this point defense turret shoots at THIS instant, out of the
     * live world: the Bible's "incoming guided weapons and nearby ships"
     * (wëap Guidance 9/10, ~:3103), missiles first.
     *
     * This half gathers facts; point_defense.ts makes the choice (and is
     * unit-tested on its own). The split is what keeps the priority and
     * tie-breaking rules readable and testable without a world.
     *
     * WHOSE ENEMIES the turret fights: its OWNER's. A bay fighter's or a
     * hired escort's turret judges hostility from the point of view of
     * the ship it belongs to, so an escort's point defense engages the
     * enemies its master is at war with rather than the (usually empty)
     * politics of a hireling. An independent NPC owns itself and so
     * judges for itself, from both seats (hostility.ts
     * isPointDefenseEnemy): the player it hunts on sight is its enemy
     * even though nothing about the player says so (reference
     * "pdships").
     *
     * WHOM it covers besides its own ship (a missile aimed at its flock's
     * leader, or at any flock-mate) is the room's `pointDefense` rule
     * (flock.ts pointDefenseCovers, reference "pdcover").
     *
     * Cost: hostility is asked only about SHIPS that are already inside
     * the turret's reach — a handful of entities on a busy tick, and
     * zero on a quiet one. Distance is measured first for exactly that
     * reason.
     */
    private choosePointDefenseTarget(exitPoint: Position, source: string,
        ownerUuid: string, firer: Entity) {
        const { entities } = this;
        const viewerUuid = ownerUuid ?? source;
        const rangeSquared = this.pointDefenseRangeSquared;
        // A projectile turret engages a SHIP a little past its reach
        // (point_defense.ts POINT_DEFENSE_SHIP_REACH_FACTOR, reference
        // pdrange); the gathering below covers that farther range.
        const shipRangeSquared = this.data.type === 'ProjectileWeaponData'
            ? rangeSquared * POINT_DEFENSE_SHIP_REACH_FACTOR ** 2
            : rangeSquared;
        const gatherSquared = Math.max(rangeSquared, shipRangeSquared);
        const range = Math.sqrt(gatherSquared);
        const getEntity = (uuid: string) => entities.get(uuid);
        // Whom this turret covers besides its own ship (room rule).
        const coverRule = roomRulesOf(entities).pointDefense;
        // Nothing below writes anything, so what is in reach can be gathered
        // first and its facts worked out only as the choice asks for them.
        const prey: PointDefensePrey[] = [];
        let viewer: PointDefenseViewer | undefined;
        const gather = (row: PointDefenseRow, indexed: boolean) => {
            // Far candidates are rejected without building the offset;
            // the exact test below decides the rest.
            const position = row[0].position;
            if (certainlyBeyond(position.x, exitPoint.x, range)
                || certainlyBeyond(position.y, exitPoint.y, range)) {
                return;
            }
            const distanceSquared = position.subtract(exitPoint).lengthSquared;
            if (distanceSquared > gatherSquared
                || (indexed && !entities.has(row[2]))) {
                return;
            }
            viewer ??= {
                viewerUuid,
                viewerEntity: entities.get(viewerUuid) ?? firer,
                source, entities, getEntity, coverRule,
                gameData: this.gameData,
                now: this.time.time,
                systemId: this.systemId,
            };
            prey.push(new PointDefensePrey(row, distanceSquared, viewer));
        };
        // (selectPointDefenseTarget's answer does not depend on order.)
        if (spatialBroadphase.enabled) {
            const index = getPointDefenseIndex(
                this.world, entities, this.runQuery);
            const { rows, near } = index;
            if (rows.length === 0) {
                return undefined;
            }
            const byTarget = preyByTarget(index, this.world, getEntity);
            if (byTarget) {
                // Missiles flying at the turret's owner, its own ship and the
                // ships it covers (isPointDefenseCandidate wants no others).
                // Whom it covers is of its flock, under either rule.
                const gatherAt = (target: string) => {
                    for (const row of byTarget.missiles.get(target) ?? []) {
                        gather(row, true);
                    }
                };
                gatherAt(viewerUuid);
                if (source !== viewerUuid) {
                    gatherAt(source);
                }
                const root = flockRoot(source, getEntity);
                for (const target of root === undefined ? []
                    : byTarget.flocks.get(root) ?? []) {
                    if (target !== viewerUuid && target !== source
                        && pointDefenseCovers(target, source, coverRule,
                            getEntity)) {
                        gatherAt(target);
                    }
                }
                byTarget.shipGrid.near(
                    exitPoint.x, exitPoint.y, range, near, false);
                for (let k = 0; k < near.length; k++) {
                    gather(byTarget.ships[near.items[k]], true);
                }
            } else {
                placeRows(index);
                index.grid.near(exitPoint.x, exitPoint.y, range, near, false);
                for (let k = 0; k < near.length; k++) {
                    gather(rows[near.items[k]], true);
                }
            }
        } else {
            for (const row of this.runQuery(PointDefenseQuery)) {
                gather(row, false);
            }
        }
        if (prey.length === 0) {
            return undefined;
        }
        return selectPointDefenseTarget(prey, {
            owner: viewerUuid,
            source,
            rangeSquared,
            shipRangeSquared,
        });
    }

    /**
     * `weaponTarget` is the target the firing AI chose for THIS weapon
     * (its synced WeaponState.target), when it chose one. It takes
     * precedence over the ship's own TargetComponent lock for aiming:
     * the two only differ for an escort flying formation, whose
     * front-quadrant turrets each pick their own victim
     * (escort_command_plugin's formation rule) while the ship holds no
     * lock at all. Aiming off the empty lock is what sent those shots
     * straight out of the nose ("fires straight ahead if no target",
     * EVN Bible wëap Guidance 7) instead of at the chosen hostile.
     * WeaponsSystem passes it for AI ships only; a pilot aims with the
     * ship's lock, which is what they selected.
     */
    fireFromEntity(source: string, inaccuracy = true,
        weaponTarget?: string): FireResult {
        // A per-entity runQuery is answered from nova_ecs's query cache
        // (QueryCacheEntry.getResultForEntity), so this is cheap per shot.
        const results = this.runQuery(FireFromEntityQuery, source);
        if (!results[0]) {
            return undefined;
        }
        let [weapons, entities, movement, animation, uuid, owner, targetVal,
            shipData, entity] = results[0];
        if (!owner) {
            owner = {owner: uuid};
        }
        let target = weaponTarget ?? targetVal?.target;
        if (!weapons) {
            weapons = new DefaultMap(() => ({
                lastFired: 0,
                burstCount: 0,
                reloadingBurst: false,
                wasFiring: false,
                exitIndex: 0,
            }));
            entity.components.set(WeaponsComponent, weapons);
        }

        const weapon = weapons.get(this.data.id);

        // Resolved BEFORE the exit point is chosen: a weapon with wëap
        // Flags3 0x0010 fires from the exit point nearest the target.
        const targetMovement = liveTargetMovement(entities, target);

        const { exitPoint, exitPointData } = getNextExitpoint(
            movement, animation, this.data, weapon, targetMovement?.position);

        let angle = movement.rotation;
        if ('guidance' in this.data) {
            // Gated on the target STILL BEING THERE, not on the target
            // uuid being set. A turret aims with targetMovement below and
            // silently keeps `angle` — the ship's own heading — when it
            // resolves to nothing, so a lock naming a destroyed ship used
            // to fire one full-strength shot straight out of the nose:
            // visible, and damaging whatever happened to be in front.
            // Nothing to aim at means nothing fires, exactly as if the
            // ship had never had a target.
            if (!targetMovement && (this.data.guidance === 'beamTurret'
                || this.data.guidance === 'turret')) {
                return undefined;
            }

            if (this.data.guidance === 'rearQuadrant') {
                angle = angle.add(Math.PI);
            }

            const quadrant = targetMovement
                ? getQuadrant(movement.position, movement.rotation,
                    targetMovement.position)
                : undefined;

            // Blind spots (wëap Flags 0x1000/0x2000/0x4000 OR'ed with
            // the firing ship's shïp Flags 0x1000/0x2000/0x4000).
            //
            // Deliberately gated on WHERE THE TARGET IS and nothing
            // else — see blind_spots.ts. The check sits BEFORE the
            // aiming below rather than after it because the aimed angle
            // is not what the rule tests: a rear-blind turret leading a
            // target off its bow fires happily even when the lead angle
            // swings behind the beam. MEASURED (reference "A turret's
            // lead, and a lead into a blind sector (the T leftover), wave
            // 50", finding 2): the rear-blind Kit Fast Blind Ring fired
            // with its aim 20 deg into the rear sector while the target
            // sat at -128 / -134 deg, and held fire once the target
            // passed about 135.
            //
            // The turret holds fire. Returning here rather than clearing
            // `firing` means the weapon burns no ammo and its reload clock
            // does not restart (WeaponsSystem only stamps those when a
            // shot comes back), so the turret is ready the instant the
            // target crosses back into a live sector.
            //
            // A quadrant gun (guidance 7/8) ignores the blind-spot bits
            // (isTurretedGuidance, measured): it aims at a target inside
            // its ±45° arc and otherwise "fires straight ahead if no
            // target" (EVN Bible wëap Guidance 7, ~:3100), out of the nose
            // for 7 and the tail for 8. Matthew's playtest report
            // (2026-11-26): "Railguns should still fire (straight forward)
            // if the target is not within their firing arc" — the stock
            // Fixed Railguns (nova:156-158) are guidance 7 on rear-blind
            // hulls (the Aurora Cruisers nova:154/247-255, the
            // Thunderforge nova:380), where a target astern once silenced
            // them.
            if (blindSpotBlocksQuadrant({
                guidance: this.data.guidance,
                weaponBlindSpots: this.data.turretBlindSpots,
                shipBlindSpots: shipData?.turretBlindSpots,
                targetQuadrant: quadrant,
            })) {
                return undefined;
            }

            // A STELLAR has no nose to point (combat/stellar_weapon.ts):
            // whatever its weapon's guidance, it is aimed at the target
            // like a turret. GUESS: no stock stellar mounts anything but
            // turrets and guided missiles (the Bible allows "projectile or
            // missile" weapons); a missile launched at its target homes in
            // from there.
            const stellar = entity.components.has(PlanetComponent);
            if ((this.data.guidance === quadrant
                || this.data.guidance === 'turret'
                || this.data.guidance === 'beamTurret' || stellar)
                && targetMovement) {
                angle = this.guidance(exitPoint, movement, targetMovement,
                    aimsTurretsAccurately(entity));
            }

            if (this.data.guidance === 'pointDefense' ||
                this.data.guidance === 'pointDefenseBeam') {
                const chosen = this.choosePointDefenseTarget(
                    exitPoint, source, owner.owner, entity);
                if (!chosen) {
                    return undefined;
                }
                angle = this.guidance(exitPoint, movement, chosen.movement);
                target = chosen.uuid;
            }
        }

        // The weapon's error as it leaves the ship (wëap Inaccuracy,
        // ~:3137-3143): "ignored for guidance-10 point defense beams",
        // so those draw nothing and aim true. A NEGATIVE Inaccuracy on an
        // unguided gun ("fires to the side by this angle") fires STRAIGHT
        // too: MEASURED (reference "Negative Inaccuracy (E2), wave 40"),
        // an Inaccuracy -30 gun on the Shuttle shän's ±3 px exits put
        // every shot within a degree of the heading, one gun or two. What
        // makes the Bible's side angle appear is not known (GUESS: some
        // other field), so until a rig shows it there is no side angle
        // and no spread. Everything else gets the uniform random error.
        // Which branch a weapon takes is a property of its synced data,
        // so every peer draws the PRNG the same number of times.
        let aimOffset = 0;
        const firesStraight = this.data.guidance === 'pointDefenseBeam'
            || (this.data.firesAtFixedAngle
                && this.data.guidance === 'unguided');
        if (inaccuracy && !firesStraight) {
            aimOffset = sampleInaccuracy(this.data.accuracy, this.random);
            angle = angle.add(aimOffset);
        }

        const spawned = this.fire(exitPoint, angle, owner.owner ?? source,
            target, source, movement.velocity, exitPointData, false,
            aimOffset);
        if (spawned) {
            this.stampFiringGroup(spawned, entity, owner.owner);
        }
        return spawned;
    }

    /**
     * The nearest valid target for a wëap Flags2 0x0010 burst (fireSubs),
     * from `origin` (where the parent shot ends): a ship that is not the
     * owner nor in its flock, not exploding, disabled, cloaked from the
     * owner or shïp-untargetable, and either the parent shot's own target
     * or a ship the owner would call hostile (hostility.ts, the 'r' key's
     * rule, from the owner's point of view). GUESS: "valid" is the Bible's
     * word, unmeasured; this is the point-defense turret's reading of it.
     * Nearest by distance, ties to the smaller uuid, so every peer picks
     * the same ship whatever the entity order.
     */
    private nearestValidSubTarget(origin: Position, ownerUuid: string,
        parentTarget: string | undefined, shot: Entity):
        { uuid: string, bearing: Angle } | undefined {
        const viewerEntity = this.entities.get(ownerUuid) ?? shot;
        const myScanner = viewerEntity.components.get(CloakScannerComponent);
        const getEntity = (uuid: string) => this.entities.get(uuid);
        let best: { uuid: string, offset: Vector, d2: number } | undefined;
        for (const [uuid, , movement, entity] of this.runQuery(SubTargetShipsQuery)) {
            if (uuid === ownerUuid) {
                continue;
            }
            if (entity.components.has(ExplodingComponent)
                || entity.components.has(DisabledComponent)
                || !isTargetable(entity.components.get(CloakActiveComponent),
                    myScanner)
                || entity.components.get(ShipDataComponent)?.untargetable
                || isInFlock(uuid, ownerUuid, getEntity)) {
                continue;
            }
            const offset = movement.position.subtract(origin);
            const d2 = offset.lengthSquared;
            if (best && (d2 > best.d2 || (d2 === best.d2 && uuid > best.uuid))) {
                continue;
            }
            if (uuid !== parentTarget && !isHostileTarget(uuid, entity, {
                viewerUuid: ownerUuid,
                viewerEntity,
                entities: this.entities,
                gameData: this.gameData,
                now: this.time.time,
                systemId: this.systemId,
            })) {
                continue;
            }
            best = { uuid, offset, d2 };
        }
        if (!best) {
            return undefined;
        }
        return {
            uuid: best.uuid,
            bearing: best.d2 > 0 ? best.offset.angle
                : Angle.fromAngleLike(shot.components
                    .get(MovementStateComponent)?.rotation ?? new Angle(0)),
        };
    }

    fireSubs(source: string, end: ShotEnd, position?: Position): Entity[] {
        let [weaponEntries, movement, subCounts, owner, target, sourceEntity]
            = this.runQuery(SubsQuery, source)[0];
        if (!('submunitions' in this.data)) {
            return [];
        }
        if (!owner) {
            owner = {owner: source};
            // Does this really need to be set?
            sourceEntity.components.set(OwnerComponent, owner);
        }
        if (!subCounts) {
            subCounts = new DefaultMap(() => 0);
            // Does this really need to be set?
            sourceEntity.components.set(SubCounts, subCounts);
        }

        // The family budget (engine_limits.ts ShotFamilyBudget): the
        // spawns this shot's descendants may still make. A directly fired
        // shot carries none and has the room's whole budget; under a rule
        // without one (Infinity) nothing is counted or stamped.
        const familyBudget = engineLimitsOf(this.entities).familyBudget;
        const budgeted = Number.isFinite(familyBudget);
        let budget = budgeted
            ? sourceEntity.components.get(ShotFamilyBudget) ?? familyBudget
            : Infinity;
        // A shot whose burst is ONE child (its data allows no more on
        // this end) is only being replaced: it dies as the child spawns
        // (every caller deletes it right after), so the family does not
        // grow and the child is free, inheriting the whole share. The
        // self-replacing chains plug-ins build walls and fields from
        // (Alternate Missles' Hex wall: one copy of itself a frame,
        // SubLimit 375, 24 at once) would otherwise burn the budget one
        // spawn a frame and vanish after a handful of generations. Any
        // burst of two or more pays for every child, so growth still
        // stops at the budget (engine_limits.ts).
        const replacement = burstSize(this.data, end) === 1;

        const subs: Entity[] = [];
        for (const sub of this.data.submunitions) {
            // wëap SubLimit (EVN Bible ~:3280-3284): "If you have defined
            // a recursively-submunitioning weapon (i.e. one which splits
            // into more copies of itself) this field will allow you to
            // limit the number of recursive splits that happen. This
            // field is ignored if the weapon is not recursively
            // submunitioning." So it applies ONLY when the sub is this
            // very weapon — arpia's "Explosion" (sub limit -1, the usual
            // unused value) is not recursive and must sub regardless —
            // and it counts SPLITS: subCounts holds how many ancestors
            // of this shot were themselves spawned as this sub, i.e.
            // which generation this shot is, and a limit of L allows
            // generations 0..L-1 to split, L splits in all. A recursive
            // weapon with a limit of 0 or less makes no recursive splits
            // at all: an unbounded chain of copies is an entity explosion
            // nobody asks for, and every recursive weapon in the stock
            // data and 27 plug-ins carries a positive limit (2..375).
            if (sub.id === this.data.id
                && subCounts.get(sub.id) >= Math.max(sub.limit, 0)) {
                continue;
            }

            const angles = sub.theta < 0
                ? getEvenlySpacedAngles(Math.abs(sub.theta), sub.count)
                : getRandomInCone(sub.theta, sub.count, this.random);

            const subWeapon = weaponEntries.getCached(sub.id);
            if (!subWeapon) {
                continue;
            }
            // A direct hit subs only with wëap ProxRadius > 0 (a NovaJS
            // departure); an expiry only without wëap Flags2 0x0020
            // (submunition_rule.ts).
            if (!submunitionFires(this.data, sub, end)) {
                continue;
            }

            // One firing sound for the whole burst, not one per child: a
            // wëap that submunitions into a dozen rockets stacked a dozen
            // copies of the same sample on the same frame, which is just
            // loud. Tracked per SUBMUNITION ENTRY rather than per
            // fireSubs call so a projectile that subs into two different
            // weapons still plays each of their sounds once; and kept as
            // a local, so a sub that itself submunitions gets its own
            // fresh tracker and each generation is heard once.
            //
            // Deliberately NOT hoisted to "once per weapon per frame":
            // a burst weapon firing N shots over N frames must still be
            // heard N times, and each of those is a separate fire call.
            let soundPlayed = false;
            // wëap Flags2 0x0010 (EVN Bible ~:3297, "Submunitions fire
            // toward nearest valid target"): the burst is launched at the
            // nearest valid target instead of along the parent shot's
            // heading, and locks onto it. The stock Krypt Pod's Nanites
            // need it: the parent turret shot leaves with 180 degrees of
            // inaccuracy, so its guided nanite would otherwise start out
            // pointing anywhere (Matthew, 2026-11-28: "supposed to start
            // facing towards the player"). Without a valid target, as
            // without the flag: the parent's heading and target.
            const origin = position ?? movement.position;
            const nearest = sub.fireAtNearest
                ? this.nearestValidSubTarget(origin, owner.owner ?? source,
                    target?.target, sourceEntity)
                : undefined;
            const baseHeading = nearest
                ? nearest.bearing : Angle.fromAngleLike(movement.rotation);
            const subTarget = nearest ? nearest.uuid : target?.target;
            // The launch velocity (reference "FFP Turret reach
            // (ffpturret)"): a freeflight ROCKET sub (wëap Guidance 6)
            // starts with its parent shot's whole velocity, which already
            // carries the firing ship's (a bolt keeps all of it, wave 50),
            // and then works toward its own Speed along its heading like
            // any rocket (ProjectileLifespanSystem, core/rocket_thrust.ts). So
            // ForceField Weapons' FFP Turret, a 1-frame 450 px/s turret
            // bolt that subs into a Speed-0 rocket mine, throws the mine
            // about 160 px before it comes to rest, as on the original;
            // without it the mine sat 15 px from the ship. Every other sub
            // (unguided, turret, ...) starts with its own Speed only and
            // none of the parent's: an unguided Speed-0 sub of a 90 px/s
            // parent stayed where the parent died, a Speed-60 one flew at
            // 60 px/s. A guided sub flies at its own speed whatever it is
            // given (fire). A beam parent (a NovaJS extension) has no
            // velocity of its own to give.
            const launchVelocity = subWeapon.data.type === 'ProjectileWeaponData'
                && subWeapon.data.guidance === 'rocket'
                && sourceEntity.components.has(ProjectileComponent)
                ? movement.velocity : undefined;
            for (let i = 0; i < sub.count && (replacement || budget > 0);
                i++) {
                const angle = angles[i] || new Angle(0);
                const subEntity = subWeapon.fire(origin,
                    baseHeading.add(angle), owner.owner,
                    subTarget, source, launchVelocity, undefined,
                    /* silent */ soundPlayed, undefined,
                    /* submunition */ true);
                if (subEntity) {
                    if (!replacement) {
                        budget--;
                    }
                    // Keyed off an actual spawn, so a first child that
                    // fails to spawn does not swallow the burst's sound.
                    soundPlayed = true;
                    subs.push(subEntity);
                    this.stampFiringGroup(subEntity, sourceEntity,
                        owner.owner);
                    const newCounts = new DefaultMap(() => 0, subCounts);
                    newCounts.set(sub.id, newCounts.get(sub.id) + 1);
                    subEntity.components.set(SubCounts, newCounts);
                }
            }
        }
        if (budgeted) {
            // What is left goes to the children, evenly. The source is
            // left as it was: a shot subs once, as it dies (and a source
            // that is not a shot, as in specs, is never budgeted).
            const shares = splitFamilyBudget(budget, subs.length);
            for (let i = 0; i < subs.length; i++) {
                subs[i].components.set(ShotFamilyBudget, shares[i]);
            }
        }
        return subs;
    }
}

export const FireWeaponPlugin: Plugin = {
    name: 'FireWeaponPlugin',
    build(world) {
        const gameData = world.resources.get(SimulationGameDataResource);
        if (!gameData) {
            throw new Error('Expected SimulationGameDataResource to exist');
        }

        const runQuery = world.resources.get(RunQuery);
        if (!runQuery) {
            throw new Error('Expected RunQuery to exist');
        }

        const deltaMaker = world.resources.get(DeltaResource);
        if (!deltaMaker) {
            throw new Error('Expected DeltaMaker to exist');
        }
        deltaMaker.addComponent(OwnerComponent, {
            componentType: OwnerComponentType,
        });

        // Firing groups are simulation state (weapon hits depend on
        // them), so they are serializer-registered: hashed for desync
        // detection, snapshotted for rollback, carried on the wire.
        deltaMaker.addComponent(FiringGroupComponent, {
            componentType: FiringGroup,
        });

        // A shot's share of its family's spawn budget (engine_limits.ts)
        // decides whether its children appear: simulation state, so
        // registered (hashed, snapshotted, on the wire) like the above.
        deltaMaker.addComponent(ShotFamilyBudget, {
            componentType: t.number,
        });

        // SourceComponent must be serializer-registered to reach the
        // DISPLAY world at all. SimulationBridgeHost.snapshot() encodes
        // only the components the serializer knows
        // (`serializer.hasComponent`), so an unregistered component is
        // silently dropped from every simulation frame — and a display
        // system that queries it then matches NOTHING, with no error
        // anywhere. This is the same class of bug CreateTime had (see
        // create_time.ts); here it broke two display consumers:
        //   - hail_dialog_plugin's bay-fighter test
        //     (`components.has(SourceComponent)`) was always false, so a
        //     player-launched bay fighter was mislabelled "Hired Escort:"
        //     with escort-management buttons it has no state for.
        //   - ship_animation_plugin's ActiveBeamsQuery
        //     ([SourceComponent, BeamDataComponent]) could never match,
        //     so a ship's weapon glow dropped as soon as the fire key was
        //     released instead of lasting the beam's shot duration.
        // It is NOT registered through deltaMaker: DeltaMaker's default
        // delta path drafts component data with immer, which needs an
        // objectish value, and this component holds a bare string.
        // Serializer registration is all the bridge (and the wire/hash
        // paths) needs.
        //
        // Registration does not change rollback-snapshot or wire-snapshot
        // behaviour: configureSnapshotPolicies sets SourceComponent's
        // policy ('share') and wire codec (passthroughWire<string>())
        // explicitly, and explicit entries are consulted BEFORE the
        // serializer-registered default (snapshot_plugin's
        // snapshotComponents / wireSnapshotComponents).
        //
        // The serializer resource is guaranteed here: DeltaResource above
        // is required, and DeltaPlugin builds SerializerPlugin.
        const serializer = world.resources.get(SerializerResource);
        if (!serializer) {
            throw new Error('Expected a serializer to register SourceComponent');
        }
        serializer.addComponent(SourceComponent, t.string);

        // VulnerableToPD is registered the same way, and for the same
        // reason: a MARKER's data is `undefined`, and DeltaMaker's
        // default delta path calls immer's createDraft on every
        // registered component's data, which throws on anything that is
        // not objectish. That never bit while only PROJECTILES carried
        // the marker (projectiles hold no MultiplayerData, so they never
        // reach DeltaMaker.getDelta); the moment ships carry it — which
        // is the whole point of shïp Flags2 0x0008 — every delta-synced
        // ship went through that path.
        //
        // Nothing is lost by not sending it. The marker is DERIVED, not
        // authored: from the ship class's data on every peer every step
        // (ShipPointDefenseVulnerabilitySystem) and from the weapon's
        // data at spawn for projectiles, both off synced game data. And
        // serializer registration is what the wire-snapshot, rollback
        // and desync-hash paths actually consult.
        serializer.addComponent(VulnerableToPD, markerType);
        // düde Flags 0x0100 (ship/immune_to_player.ts): AUTHORED, not
        // derived (the düde is gone once the ship spawns), so it rides
        // snapshots and insertion records like the ship's government.
        // Never delta-registered: it never changes after the spawn.
        serializer.addComponent(ImmuneToPlayerComponent, markerType);

        world.addSystem(WeaponsComponentProvider);
        // Marks PD-vulnerable ship classes (shïp Flags2 0x0008) so point
        // defense turrets can see the "nearby ships" half of their prey.
        world.addSystem(ShipPointDefenseVulnerabilitySystem);
        world.addComponent(VulnerableToPD);
        world.addComponent(ImmuneToPlayerComponent);
        world.addComponent(WeaponsComponent);
        world.addComponent(OwnerComponent);
        world.addComponent(SourceComponent);
        world.addComponent(FiringGroupComponent);
        world.resources.set(WeaponConstructors, new Map());
        const weaponConstructors = world.resources.get(WeaponConstructors)!;

        // Dev-build diagnostic for the unstaged-closure pattern (#279,
        // the class behind #240): an entry built straight from `get`
        // carries only its wëap, so a bay launches fighters whose hull
        // sprite sheet lands on a load-timing-dependent tick and a
        // projectile's shot sprite can miss the first frames. Whether
        // that bites depends on the SHARED game-data cache's warmth —
        // which is why a spec doing this passed or failed with whatever
        // ran before it. The staging contract (loadWeaponsGameData and
        // kin) records the ids it covered in StagedWeaponIds — a
        // makeSystem resource, so worlds that never stage anything (the
        // ship builder, the display world) leave it unset and are never
        // warned about. In a staging world, a get on an id nothing
        // staged is warned about in development builds and left alone
        // in production ones: the check must not touch sim behaviour.
        const stagedWeaponIds = world.resources.get(StagedWeaponIds);
        const warnOnUnstaged = (id: string) => {
            if (stagedWeaponIds === undefined
                || process.env.NODE_ENV === 'production'
                || stagedWeaponIds.has(id)) {
                return;
            }
            console.warn(`WeaponEntries.get('${id}') built an entry for a `
                + 'weapon whose closure this world never staged: a bay '
                + 'launches fighters whose hull sprite sheet is not '
                + 'cached, and a projectile\'s shot sprite can miss its '
                + 'first frames. Stage it first (loadWeaponsGameData, '
                + 'loadEntityGameData, loadOutfitsGameData) and read the '
                + 'entry with getCached.');
        };

        const weaponEntries = new Gettable<WeaponEntry | undefined>(async id => {
            warnOnUnstaged(id);
            // A dangling wëap reference (a plug-in ship or outfit naming a
            // weapon it never shipped) has no entry, so it never fires;
            // see entity_data_loader's loadIfDefined. Other failures
            // propagate.
            const data = await gameData.data.Weapon.get(id).catch(e => {
                if (isNovaIDNotFoundError(e)) {
                    return undefined;
                }
                throw e;
            });
            if (!data) {
                return undefined;
            }
            const construct = weaponConstructors.get(data.type);
            if (!construct) {
                return undefined;
            }
            return new construct(data, runQuery);
        });
        world.resources.set(WeaponEntries, weaponEntries);

        world.resources.set(FireSubs, (id: string, source: string,
            end: ShotEnd) => {
            const weaponEntry = weaponEntries.getCached(id);
            if (!weaponEntry) {
                return [];
            }
            return weaponEntry.fireSubs(source, end);
        });
    }
}
