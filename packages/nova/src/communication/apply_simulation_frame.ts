import { isLeft } from "fp-ts/lib/Either.js";
import { UnknownComponent } from "nova_ecs/component";
import { Angle } from "nova_ecs/datatypes/angle";
import { Position } from "nova_ecs/datatypes/position";
import { Vector } from "nova_ecs/datatypes/vector";
import { Entity } from "nova_ecs/entity";
import { MovementState, MovementStateComponent } from "nova_ecs/plugins/movement_plugin";
import { Serializer } from "nova_ecs/plugins/serializer_plugin";
import { Time } from "nova_ecs/plugins/time_plugin";
import { World } from "nova_ecs/world";
import { SimulationGameDataInterface } from "../client/gamedata/simulation_game_data.js";
import type { FrameBudget } from "../client/frame_slice.js";
import { SimulationTimeResource } from "../display/simulation_time.js";
import {
    GAME_DATA_REF_COMPONENTS, GameDataRefs, GameDataTable, quickStat, stageGameDataRefs,
    Stat, stat,
} from "../nova_plugin/core/index.js";
import { quickWeaponsState, WeaponsState } from "../nova_plugin/ship/index.js";
import {
    OTHER, PackedChanges, STAT, TARGET_SPEED, TELEPORT_COUNT, TURN_BACK, TURN_TO,
    TURN_TO_ANGLE, TURN_TO_NULL, TURN_TO_STRING,
} from "./packed_changes.js";
import {
    PackedProjectilesPacket, ProjectileRenderStore, ProjectileRenderStoreResource,
} from "./packed_render_frame.js";
import { EntityDelta, SimulationFrame } from "./simulation_frame.js";
import { emitSimulationBridgeEvent } from "./simulation_bridge_events.js";

/**
 * Applies the simulation bridge's delta frames to the display world.
 * Extracted from browser.ts so the frame-application ordering — in
 * particular, that a frame's events are emitted BEFORE its removals
 * are applied — is testable without the whole browser entry point.
 */

/**
 * Which components each display entity currently holds because a frame
 * synced them, so a full resync (frame.added) can delete the ones the
 * new snapshot no longer carries without touching display-only
 * components. Module-level, like the display sync itself: cleared when
 * a new bridge's delta stream starts (see browser.ts).
 */
export const syncedComponents = new Map<string, Set<UnknownComponent>>();

/**
 * Entities whose MovementState an applied frame has OVERWRITTEN since the
 * display world was last stepped.
 *
 * The display world runs the simulation's own MovementSystem on the wall
 * clock so motion keeps flowing across the frames that get no fresh
 * snapshot (display/movement_extrapolation_plugin.ts). A freshly-synced
 * entity must be left alone by that: it is already exactly where the
 * simulation put it, and advancing it draws it one frame PAST that — which
 * is why a projectile appeared a frame's flight clear of the muzzle it left
 * (its first rendered position was spawn + v*dt, while the ship that fired
 * it, being far slower, had barely moved).
 *
 * browser.ts's pumpTick hands this set to MovementTimeLimitResource.skipUuids
 * and CLEARS IT immediately after the step, so it always means "synced since
 * the last step". Module-level for the same reason `syncedComponents` is: the
 * frame application and the display step are different call sites in the
 * browser entry point.
 */
export const movementSyncedSinceStep = new Set<string>();
/** Entities/components already warned about, so decode failures log once. */
export const warnedUnsyncableEntities = new Set<string>();

function applyMovementStateInPlace(existing: MovementState, next: MovementState): void {
    existing.position = next.position;
    existing.velocity = next.velocity;
    existing.rotation = next.rotation;
    existing.turning = next.turning;
    existing.turnBack = next.turnBack;
    existing.accelerating = next.accelerating;
    if (next.turnTo !== undefined) {
        existing.turnTo = next.turnTo;
    } else if ('turnTo' in existing) {
        delete existing.turnTo;
    }
    if (next.targetSpeed !== undefined) {
        existing.targetSpeed = next.targetSpeed;
    } else if ('targetSpeed' in existing) {
        delete existing.targetSpeed;
    }
    if (next.teleportCount !== undefined) {
        existing.teleportCount = next.teleportCount;
    } else if ('teleportCount' in existing) {
        delete existing.teleportCount;
    }
}

/** Puts the movement state on the entity: into the object that it has, if it
 * has one. */
function applyMovement(displayEntity: Entity, x: number, y: number,
    vx: number, vy: number, angle: number, turning: number, turnBack: boolean,
    accelerating: number, turnTo: Angle | string | null | undefined,
    targetSpeed: number | undefined, teleportCount: number | undefined): void {
    const existing = displayEntity.components.get(MovementStateComponent);
    if (existing) {
        existing.position = new Position(x, y);
        existing.velocity = new Vector(vx, vy);
        existing.rotation = new Angle(angle);
        existing.turning = turning;
        existing.turnBack = turnBack;
        existing.accelerating = accelerating;
        if (turnTo !== undefined) {
            existing.turnTo = turnTo;
        } else if ('turnTo' in existing) {
            delete existing.turnTo;
        }
        if (targetSpeed !== undefined) {
            existing.targetSpeed = targetSpeed;
        } else if ('targetSpeed' in existing) {
            delete existing.targetSpeed;
        }
        if (teleportCount !== undefined) {
            existing.teleportCount = teleportCount;
        } else if ('teleportCount' in existing) {
            delete existing.teleportCount;
        }
        return;
    }
    const state: MovementState = {
        position: new Position(x, y),
        velocity: new Vector(vx, vy),
        rotation: new Angle(angle),
        turning,
        turnBack,
        accelerating,
    };
    if (turnTo !== undefined) {
        state.turnTo = turnTo;
    }
    if (targetSpeed !== undefined) {
        state.targetSpeed = targetSpeed;
    }
    if (teleportCount !== undefined) {
        state.teleportCount = teleportCount;
    }
    displayEntity.components.set(MovementStateComponent, state);
}

/**
 * Fast-path decoder for the standard MovementState wire shape: avoids io-ts
 * `t.intersection`/`t.union` allocations on every moving entity every frame,
 * and mutates an existing `MovementState` object in place when present so
 * `displayEntity.components.set` doesn't fire QueryCache invalidations.
 * Returns false if `encoded` does not match the fast shape (caller falls back
 * to `serializer.decodeComponent`).
 */
function tryApplyMovementStateFast(displayEntity: Entity, encoded: unknown): boolean {
    if (typeof encoded !== 'object' || encoded === null) {
        return false;
    }
    const raw = encoded as Record<string, unknown>;
    const pos = raw.position as Record<string, unknown> | null | undefined;
    const vel = raw.velocity as Record<string, unknown> | null | undefined;
    const rot = raw.rotation as Record<string, unknown> | null | undefined;
    if (typeof pos !== 'object' || pos === null
        || typeof pos.x !== 'number' || typeof pos.y !== 'number'
        || typeof vel !== 'object' || vel === null
        || typeof vel.x !== 'number' || typeof vel.y !== 'number'
        || typeof rot !== 'object' || rot === null
        || typeof rot.angle !== 'number'
        || typeof raw.turning !== 'number'
        || typeof raw.turnBack !== 'boolean'
        || typeof raw.accelerating !== 'number') {
        return false;
    }
    const rawTurnTo = raw.turnTo;
    let turnTo: Angle | string | null | undefined;
    if (rawTurnTo === undefined || rawTurnTo === null || typeof rawTurnTo === 'string') {
        turnTo = rawTurnTo;
    } else if (typeof rawTurnTo === 'object'
        && typeof (rawTurnTo as Record<string, unknown>).angle === 'number') {
        turnTo = new Angle((rawTurnTo as { angle: number }).angle);
    } else {
        return false;
    }
    const rawTargetSpeed = raw.targetSpeed;
    if (rawTargetSpeed !== undefined && typeof rawTargetSpeed !== 'number') {
        return false;
    }
    const rawTeleportCount = raw.teleportCount;
    if (rawTeleportCount !== undefined && typeof rawTeleportCount !== 'number') {
        return false;
    }
    applyMovement(displayEntity, pos.x, pos.y, vel.x, vel.y, rot.angle,
        raw.turning, raw.turnBack, raw.accelerating, turnTo, rawTargetSpeed,
        rawTeleportCount);
    return true;
}

function applySimulationTime(displayWorld: World, time: Time): void {
    const existing = displayWorld.resources.get(SimulationTimeResource);
    if (existing) {
        existing.time = time.time;
        existing.delta_ms = time.delta_ms;
        existing.delta_s = time.delta_s;
        existing.frame = time.frame;
    } else {
        displayWorld.resources.set(SimulationTimeResource, {
            time: time.time,
            delta_ms: time.delta_ms,
            delta_s: time.delta_s,
            frame: time.frame,
        });
    }
}

function applyPackedProjectiles(displayWorld: World, packet: PackedProjectilesPacket): void {
    let store = displayWorld.resources.get(ProjectileRenderStoreResource);
    if (!store) {
        store = new ProjectileRenderStore();
        displayWorld.resources.set(ProjectileRenderStoreResource, store);
    }
    store.update(packet);
}

function syncEntityToDisplay(uuid: string, encodedEntity: unknown, serializer: Serializer, displayWorld: World) {
    const decoded = serializer.decode(encodedEntity);
    if (isLeft(decoded)) {
        if (!warnedUnsyncableEntities.has(uuid)) {
            warnedUnsyncableEntities.add(uuid);
            console.warn(
                `Skipping entity ${uuid} because serializer decode failed: `
                + serializer.describeDecodeFailure(encodedEntity, decoded.left)
            );
        }
        return;
    }
    const syncedEntity = decoded.right;

    let displayEntity = displayWorld.entities.get(uuid);
    if (!displayEntity) {
        displayEntity = new Entity(syncedEntity.name);
        displayWorld.entities.set(uuid, displayEntity);
    } else if (displayEntity.name !== syncedEntity.name) {
        displayEntity.name = syncedEntity.name;
    }

    const previousComponents = syncedComponents.get(uuid) ?? new Set<UnknownComponent>();
    const nextComponents = new Set<UnknownComponent>(syncedEntity.components.keys());

    for (const [component, data] of syncedEntity.components) {
        if (component === (MovementStateComponent as UnknownComponent)) {
            const existing = displayEntity.components.get(MovementStateComponent);
            if (existing) {
                applyMovementStateInPlace(existing, data as MovementState);
            } else {
                displayEntity.components.set(component, data);
            }
            movementSyncedSinceStep.add(uuid);
        } else {
            displayEntity.components.set(component, data);
        }
    }

    for (const component of previousComponents) {
        if (!nextComponents.has(component)) {
            displayEntity.components.delete(component);
        }
    }

    syncedComponents.set(uuid, nextComponents);
}

/** The display entity that a delta is for, if the display world has it. */
function changedEntity(uuid: string, displayWorld: World): Entity | undefined {
    const displayEntity = displayWorld.entities.get(uuid);
    if (!displayEntity && !warnedUnsyncableEntities.has(uuid)) {
        warnedUnsyncableEntities.add(uuid);
        console.warn(`Received a delta for entity ${uuid}, which is not in the display world`);
    }
    return displayEntity;
}

function syncedComponentsOf(uuid: string): Set<UnknownComponent> {
    let synced = syncedComponents.get(uuid);
    if (!synced) {
        synced = new Set<UnknownComponent>();
        syncedComponents.set(uuid, synced);
    }
    return synced;
}

const movementComp = MovementStateComponent as UnknownComponent;

/** Whether the serializer has the standard MovementState by that name, which
 * is applied without its codec. */
function hasStandardMovement(serializer: Serializer): boolean {
    return serializer.componentsByName.get('MovementState') === movementComp
        && serializer.componentTypes.get(movementComp) === MovementState;
}

/** What the page has to decode in nearly every frame of a fight, without all
 * that the codec makes on the way. Undefined is for the codec to decide. */
const QUICK_DECODERS = new Map<unknown, (encoded: unknown) => unknown>([
    [stat, quickStat],
    [WeaponsState, quickWeaponsState],
]);

function applyChangedComponent(uuid: string, displayEntity: Entity,
    synced: Set<UnknownComponent>, componentName: string, encoded: unknown,
    serializer: Serializer): void {
    if (componentName === 'MovementState' && hasStandardMovement(serializer)
        && tryApplyMovementStateFast(displayEntity, encoded)) {
        synced.add(movementComp);
        movementSyncedSinceStep.add(uuid);
        return;
    }
    const known = serializer.componentsByName.get(componentName);
    const quick = known
        && QUICK_DECODERS.get(serializer.componentTypes.get(known))?.(encoded);
    if (quick !== undefined) {
        displayEntity.components.set(known!, quick);
        synced.add(known!);
        return;
    }
    const decoded = serializer.decodeComponent(componentName, encoded);
    if (!decoded) {
        return;
    }
    if (isLeft(decoded)) {
        const warnKey = `${uuid} ${componentName}`;
        if (!warnedUnsyncableEntities.has(warnKey)) {
            warnedUnsyncableEntities.add(warnKey);
            console.warn(`Skipping component ${componentName} of entity ${uuid} because decode failed`);
        }
        return;
    }
    const [component, data] = decoded.right;
    if (component === movementComp) {
        const existing = displayEntity.components.get(MovementStateComponent);
        if (existing) {
            applyMovementStateInPlace(existing, data as MovementState);
        } else {
            displayEntity.components.set(component, data);
        }
        movementSyncedSinceStep.add(uuid);
    } else {
        displayEntity.components.set(component, data);
    }
    synced.add(component);
}

function removeComponent(displayEntity: Entity, synced: Set<UnknownComponent>,
    componentName: string, serializer: Serializer): void {
    const component = serializer.componentsByName.get(componentName);
    if (component) {
        displayEntity.components.delete(component);
        synced.delete(component);
    }
}

function applyEntityDelta(uuid: string, delta: EntityDelta, serializer: Serializer, displayWorld: World) {
    const displayEntity = changedEntity(uuid, displayWorld);
    if (!displayEntity) {
        return;
    }
    if (delta.name !== undefined) {
        displayEntity.name = delta.name;
    }
    const synced = syncedComponentsOf(uuid);
    for (const [componentName, encoded] of delta.changed) {
        applyChangedComponent(uuid, displayEntity, synced, componentName, encoded, serializer);
    }
    for (const componentName of delta.removed) {
        removeComponent(displayEntity, synced, componentName, serializer);
    }
}

/** What applyEntityDelta does for each of `changed`, from its packed form
 * (packed_changes.ts). */
function applyPackedChanges({ numbers, others, strings }: PackedChanges,
    serializer: Serializer, displayWorld: World): void {
    const standardMovement = hasStandardMovement(serializer);
    let at = 0, other = 0;
    while (at < numbers.length) {
        const uuid = strings[numbers[at++]!]!;
        const displayEntity = changedEntity(uuid, displayWorld);
        // (One that is not there is walked through all the same.)
        const synced = displayEntity && syncedComponentsOf(uuid);
        if (numbers[at++] === 1) {
            const name = strings[numbers[at++]!]!;
            if (displayEntity) {
                displayEntity.name = name;
            }
        }
        const changed = numbers[at++]!, removed = numbers[at++]!;
        for (let i = 0; i < changed; i++) {
            const kind = numbers[at++];
            if (kind === OTHER) {
                const [name, encoded] = others[other++]!;
                if (synced) {
                    applyChangedComponent(uuid, displayEntity, synced, name, encoded, serializer);
                }
            } else if (kind === STAT) {
                const name = strings[numbers[at]!]!;
                const component = serializer.componentsByName.get(name);
                if (synced) {
                    const value = {
                        current: numbers[at + 1]!, recharge: numbers[at + 2]!,
                        max: numbers[at + 3]!, min: numbers[at + 4]!,
                    };
                    if (component && serializer.componentTypes.get(component) === stat) {
                        displayEntity.components.set(component, new Stat(value));
                        synced.add(component);
                    } else {
                        applyChangedComponent(uuid, displayEntity, synced, name, value, serializer);
                    }
                }
                at += 5;
            } else {
                const flags = numbers[at]!, from = at + 1;
                at += 8;
                let turnTo: Angle | string | null | undefined;
                switch (flags & TURN_TO) {
                    case TURN_TO_NULL: turnTo = null; break;
                    case TURN_TO_STRING: turnTo = strings[numbers[at++]!]!; break;
                    case TURN_TO_ANGLE: turnTo = new Angle(numbers[at++]!); break;
                }
                const targetSpeed = flags & TARGET_SPEED ? numbers[at++] : undefined;
                const teleportCount = flags & TELEPORT_COUNT ? numbers[at++] : undefined;
                if (!synced) {
                    continue;
                }
                const x = numbers[from]!, y = numbers[from + 1]!,
                    vx = numbers[from + 2]!, vy = numbers[from + 3]!,
                    angle = numbers[from + 4]!, turning = numbers[from + 5]!,
                    accelerating = numbers[from + 6]!, turnBack = (flags & TURN_BACK) !== 0;
                if (standardMovement) {
                    applyMovement(displayEntity, x, y, vx, vy, angle, turning,
                        turnBack, accelerating, turnTo, targetSpeed, teleportCount);
                    synced.add(movementComp);
                    movementSyncedSinceStep.add(uuid);
                } else {
                    applyChangedComponent(uuid, displayEntity, synced, 'MovementState', {
                        position: { x, y }, velocity: { x: vx, y: vy }, rotation: { angle },
                        turning, turnBack, accelerating,
                        ...(turnTo !== undefined ? { turnTo } : {}),
                        ...(targetSpeed !== undefined ? { targetSpeed } : {}),
                        ...(teleportCount !== undefined ? { teleportCount } : {}),
                    }, serializer);
                }
            }
        }
        for (let i = 0; i < removed; i++) {
            const name = strings[numbers[at++]!]!;
            if (synced) {
                removeComponent(displayEntity, synced, name, serializer);
            }
        }
    }
}

/** The entities that the display loses with this frame. */
function removedBy({ removed, added, complete }: SimulationFrame): string[] {
    if (!complete) {
        return removed;
    }
    const there = new Set(added.map(([uuid]) => uuid));
    return [...syncedComponents.keys()].filter(uuid => !there.has(uuid));
}

const ANIMATION_OWNER_TABLES: Record<string, GameDataTable> = {
    ship: 'Ship',
    planet: 'Planet',
    weapon: 'Weapon',
    asteroid: 'Asteroid',
    asteroidDebris: 'Asteroid',
};

const RESOLVED_VOID: Promise<void> = Promise.resolve();

function collectUncachedRefs(
    gameData: SimulationGameDataInterface,
    components: readonly (readonly [string, unknown, ...unknown[]])[],
    into: GameDataRefs | undefined,
): GameDataRefs | undefined {
    for (let i = 0; i < components.length; i++) {
        const entry = components[i]!;
        const kind = GAME_DATA_REF_COMPONENTS.get(entry[0]);
        if (kind === undefined) {
            continue;
        }
        const encoded = entry[1];
        if (typeof encoded !== 'object' || encoded === null) {
            continue;
        }
        let table: GameDataTable | undefined;
        let id: unknown;
        if (kind === 'animation') {
            const ref = encoded as { owner?: string, id?: unknown };
            table = ref.owner !== undefined ? ANIMATION_OWNER_TABLES[ref.owner] : undefined;
            id = ref.id;
        } else {
            table = kind;
            id = (encoded as { id?: unknown }).id;
        }
        if (table === undefined || typeof id !== 'string') {
            continue;
        }
        const cache = gameData.data?.[table];
        if (!cache || (typeof cache.getCached === 'function' && cache.getCached(id) !== undefined)) {
            continue;
        }
        if (!into) {
            into = new Map();
        }
        let ids = into.get(table);
        if (!ids) {
            ids = new Set();
            into.set(table, ids);
        }
        ids.add(id);
    }
    return into;
}

/**
 * Loads the game data a frame's components REFER to (ShipData & co.
 * cross as ids: nova_plugin/core/game_data_ref.ts) into the display's
 * own `gameData` caches, so `applySimulationFrame` decodes them
 * synchronously. The worker staged them for its world; the display's
 * cache is its own. Call before every apply — a cache miss at apply
 * time drops the component with a warning.
 */
export function stageSimulationFrameGameData(gameData: SimulationGameDataInterface,
    frame: SimulationFrame): Promise<void> {
    let refs: GameDataRefs | undefined;
    for (let i = 0; i < frame.added.length; i++) {
        refs = collectUncachedRefs(gameData, frame.added[i]![1].components, refs);
    }
    for (let i = 0; i < frame.changed.length; i++) {
        refs = collectUncachedRefs(gameData, frame.changed[i]![1].changed, refs);
    }
    if (frame.packedChanges) {
        refs = collectUncachedRefs(gameData, frame.packedChanges.others, refs);
    }
    if (frame.packedProjectiles) {
        const weaponCache = gameData.data?.Weapon;
        if (weaponCache) {
            const weaponIds = frame.packedProjectiles.weaponIds;
            for (let i = 0; i < weaponIds.length; i++) {
                const id = weaponIds[i]!;
                if (typeof weaponCache.getCached === 'function'
                    && weaponCache.getCached(id) !== undefined) {
                    continue;
                }
                if (!refs) {
                    refs = new Map();
                }
                let ids = refs.get('Weapon');
                if (!ids) {
                    ids = new Set();
                    refs.set('Weapon', ids);
                }
                ids.add(id);
            }
        }
    }
    if (!refs) {
        return RESOLVED_VOID;
    }
    return stageGameDataRefs(gameData, refs);
}

export function applySimulationFrame(frame: SimulationFrame,
    serializer: Serializer, displayWorld: World,
    { emitEvents = false, onRemove }: {
        emitEvents?: boolean,
        /**
         * Told of each entity the frame removes, with the display entity
         * as it stands, AFTER the frame's events have been emitted and
         * BEFORE it is deleted — so a subscriber that filed a carry or
         * noted a death for that uuid has already run (the client's
         * lost-escort bookkeeping, FleetLedger.noteRemoved). Not called
         * for a uuid the display world does not hold.
         */
        onRemove?: (uuid: string, entity: Entity) => void,
    } = {}) {
    for (const [uuid, entity] of frame.added) {
        syncEntityToDisplay(uuid, entity, serializer, displayWorld);
    }
    for (const [uuid, delta] of frame.changed) {
        applyEntityDelta(uuid, delta, serializer, displayWorld);
    }
    if (frame.packedChanges) {
        applyPackedChanges(frame.packedChanges, serializer, displayWorld);
    }
    // The frame's events are emitted BEFORE its removals are applied:
    // the simulation emitted them during the tick, while the entities
    // they target still existed, so an event subscriber that looks its
    // target up in the display world must still find it. Removing
    // first silently dropped every event that targeted an entity
    // removed in the same frame — the NPC-death footgun that
    // ShipDeletedFinalExplosionSystem (display/explosion_plugin.ts)
    // works around. That DeleteEvent path stays, belt and braces:
    // event-listening display SYSTEMS (as opposed to subscribers)
    // resolve their target uuids later, at the display world's next
    // flush, by which point the entity is gone either way. Note the
    // host never puts a changed-delta and a removal for the same uuid
    // in one frame (snapshot() diffs the final state), so applying
    // removals after events reorders nothing else.
    //
    // Callers that do not forward events (the jump-arrival initial
    // frame in browser.ts) leave emitEvents off, exactly as before.
    if (emitEvents) {
        for (const event of frame.events) {
            emitSimulationBridgeEvent(event, serializer, displayWorld);
        }
    }
    for (const uuid of removedBy(frame)) {
        if (onRemove) {
            const entity = displayWorld.entities.get(uuid);
            if (entity) {
                onRemove(uuid, entity);
            }
        }
        syncedComponents.delete(uuid);
        displayWorld.entities.delete(uuid);
    }

    if (frame.packedProjectiles) {
        applyPackedProjectiles(displayWorld, frame.packedProjectiles);
    }

    // The simulation's time (frame.time) is NOT copied into the display
    // world's TimeResource: the simulation runs on fixed, 0-based
    // logical time, while the display world keeps wall-clock time for
    // smooth rendering. It is mirrored under a separate resource for
    // display systems that compare against sim-clock timestamps on
    // components (e.g. debris expiry).
    if (frame.time) {
        applySimulationTime(displayWorld, frame.time);
    }
}

/**
 * Time-sliced variant of {@link applySimulationFrame} for applying a fresh
 * system's initial snapshot (`emitEvents: false`) while the hyperspace
 * starfield is animating above it. Checks `budget.yieldIfOver()` every few
 * decoded entities so large initial snapshots do not cause a single-frame stall
 * on slower CPUs.
 */
export async function applySimulationFrameSliced(
    frame: SimulationFrame,
    serializer: Serializer,
    displayWorld: World,
    budget: FrameBudget,
): Promise<void> {
    const CHECK_EVERY = 4;
    let processed = 0;
    for (const [uuid, entity] of frame.added) {
        syncEntityToDisplay(uuid, entity, serializer, displayWorld);
        if (++processed % CHECK_EVERY === 0) {
            await budget.yieldIfOver();
        }
    }
    for (const [uuid, delta] of frame.changed) {
        applyEntityDelta(uuid, delta, serializer, displayWorld);
        if (++processed % CHECK_EVERY === 0) {
            await budget.yieldIfOver();
        }
    }
    if (frame.packedChanges) {
        // (A first snapshot has everything in `added`.)
        applyPackedChanges(frame.packedChanges, serializer, displayWorld);
    }
    for (const uuid of removedBy(frame)) {
        syncedComponents.delete(uuid);
        displayWorld.entities.delete(uuid);
    }
    if (frame.packedProjectiles) {
        applyPackedProjectiles(displayWorld, frame.packedProjectiles);
    }
    if (frame.time) {
        applySimulationTime(displayWorld, frame.time);
    }
}
