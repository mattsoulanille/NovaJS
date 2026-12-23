import { isLeft } from 'fp-ts/lib/Either.js';
import * as t from 'io-ts';
import { AsyncSystemResource } from '../async_system.js';
import { Component, UnknownComponent } from '../component.js';
import { Angle } from '../datatypes/angle.js';
import { Position } from '../datatypes/position.js';
import { Vector } from '../datatypes/vector.js';
import { Entity } from '../entity.js';
import { AsyncProviderResource } from '../provide_async.js';
import { Resource } from '../resource.js';
import { DefaultMap } from '../utils.js';
import { World } from '../world.js';
import { MovementState, MovementStateComponent } from './movement_plugin.js';
import { Serializer, SerializerResource } from './serializer_plugin.js';
import { TimeResource } from './time_plugin.js';

/**
 * How a component's data is captured in a snapshot:
 * - codec: io-ts roundtrip through the serializer (correct for class
 *   data like Position; the default for serializer-registered
 *   components).
 * - share: store the reference itself. Only for immutable data (static
 *   game data, derived immutable structures).
 * - clone: custom deep copy, for mutable unregistered data.
 * - skip: not simulation state, or re-derived after restore.
 */
export type ComponentSnapshotPolicy<Data = unknown> =
    | { policy: 'codec' }
    | { policy: 'share' }
    | {
        policy: 'clone',
        clone: (data: Data) => Data,
        /**
         * Optional in-place restore hook for mutable flat-value components
         * (e.g. MovementState, Stat). When an entity already holds `existing`
         * during an in-place rollback restore, copies `saved` fields into
         * `existing` without replacing the component reference or invalidating
         * QueryCache rows. Must NEVER mutate `saved`.
         */
        restoreInPlace?: (existing: Data, saved: Data) => void,
    }
    | {
        /**
         * Compact snapshot representation: `save` captures a minimal immutable
         * value (e.g. a single number for an undamaged Stat, or a string for
         * TargetComponent), `restore` rebuilds `Data` for new entities, and
         * optional `restoreInPlace` updates an existing component in place.
         */
        policy: 'compact',
        save: (data: Data) => unknown,
        restore: (saved: unknown) => Data,
        restoreInPlace?: (existing: Data, saved: unknown) => void,
    }
    | {
        /**
         * Per-entity conditional sharing: shares by reference when `shareIf`
         * holds for the entity's component map, otherwise uses `fallback`.
         */
        policy: 'shareIf',
        shareIf: (entity: Entity) => boolean,
        fallback: ComponentSnapshotPolicy<Data>,
    }
    | {
        policy: 'skip',
        /**
         * For a component that `complete` derives from the entity's other
         * components alone: everything the derivation reads, as a flat list
         * of values (a Map's in its order, since sums of floats depend on
         * it), which also tells an empty one from none. An in-place restore that finds the list as it was when the
         * component was derived keeps the component, instead of dropping it
         * for `complete` to derive the same again. Leave anything out of
         * the list and worlds fork. Components derived from the same inputs
         * should share one function: it then runs once for all of them.
         */
        derivedFrom?: (entity: Entity) => readonly unknown[],
    };

export interface ResourceSnapshotPolicy {
    name: string;
    /** Must return JSON-safe data for wire snapshots. */
    save: () => unknown;
    restore: (saved: unknown) => void;
}

/**
 * How a component crosses the wire in a wire snapshot (see
 * wireSnapshotWorld). Both directions must be exact: a restored world
 * must continue in lockstep with worlds that never left memory.
 */
export interface WireComponentCodec<Data = unknown> {
    /** Must return JSON-safe data. */
    encode: (data: Data) => unknown;
    decode: (encoded: unknown) => Data;
}

export class SnapshotPolicies {
    readonly components = new Map<UnknownComponent, ComponentSnapshotPolicy>();
    readonly resources: ResourceSnapshotPolicy[] = [];
    /** Component names that were skipped without an explicit policy. */
    readonly unhandled = new Set<string>();

    /** Wire codecs for components the serializer does not cover. */
    readonly wireCodecs = new Map<UnknownComponent, WireComponentCodec>();
    /**
     * Components omitted from wire snapshots because the restoring
     * world rebuilds them itself (derived data, per-step scratch
     * recomputed before use, local machinery references).
     */
    readonly wireDerived = new Set<UnknownComponent>();
    /**
     * Per-entity conditional wire-derived predicates: when the predicate
     * returns true for an entity's component presence function, `component`
     * is omitted from wire snapshots and re-derived on restore.
     */
    readonly wireDerivedPredicates = new Map<
        UnknownComponent,
        (hasComponent: (component: UnknownComponent) => boolean,
         getComponent: (component: UnknownComponent) => unknown) => boolean
    >();
    /** Component names wire-skipped without an explicit decision. */
    readonly unhandledWire = new Set<string>();
    /** @internal Monotonic version bumped whenever snapshot policies change. */
    _version = 0;

    set<Data>(component: Component<Data>, policy: ComponentSnapshotPolicy<Data>) {
        this.components.set(component as UnknownComponent,
            policy as ComponentSnapshotPolicy);
        this._version++;
    }

    setWire<Data>(component: Component<Data>, codec: WireComponentCodec<Data>) {
        this.wireCodecs.set(component as UnknownComponent,
            codec as WireComponentCodec);
    }

    setWireDerived(component: Component<unknown>) {
        this.wireDerived.add(component as UnknownComponent);
    }

    setWireDerivedIf(
        component: Component<any>,
        predicate: (hasComponent: (component: UnknownComponent) => boolean,
            getComponent: (component: UnknownComponent) => unknown) => boolean,
    ) {
        this.wireDerivedPredicates.set(component as UnknownComponent, predicate);
    }

    addResource(policy: ResourceSnapshotPolicy) {
        this.resources.push(policy);
    }
}

export const SnapshotPoliciesResource =
    new Resource<SnapshotPolicies>('SnapshotPolicies');

type StoredComponent = [UnknownComponent, unknown, 'value' | 'encoded'];

const objectProto = Object.prototype;
const hasOwn = Object.prototype.hasOwnProperty;
const objectToString = Object.prototype.toString;
/**
 * Prototypes already confirmed to be ordinary user classes (no custom
 * Symbol.toStringTag, not a built-in exotic like Map/Set/Date/RegExp)
 * without a prototype-level toStringTag. Avoids slow Object.prototype.toString
 * calls on hot value classes like Position, Vector, and Angle.
 */
const ordinaryClassProtos = new WeakSet<object>();

/**
 * Module-level reusable cycle-tracking Map for top-level cloneEncoded calls.
 * Cleared in a finally block before returning; a re-entrant call (e.g. from a
 * getter) falls back to allocating a fresh Map.
 */
const reusableSeen = new Map<object, unknown>();
let reusableSeenInUse = false;

/**
 * True for instances of user-defined classes, which structured clone
 * serializes as ordinary objects. Everything with its own class tag
 * (Map, Set, Date, RegExp, errors, buffers and views, boxed primitives,
 * platform objects, anything with a Symbol.toStringTag) is left to
 * structuredClone.
 */
function isOrdinaryClassInstance(value: object, proto: object): boolean {
    if (ordinaryClassProtos.has(proto)) {
        return !hasOwn.call(value, Symbol.toStringTag);
    }
    if (objectToString.call(value) !== '[object Object]') {
        return false;
    }
    if (!(Symbol.toStringTag in proto)) {
        ordinaryClassProtos.add(proto);
    }
    return true;
}

/**
 * Deep-copies serializer-encoded component data with structuredClone's
 * result shape, but without structuredClone's per-call serialization
 * round trip, which dominated the per-tick rollback snapshot (every
 * component of every entity, every tick).
 *
 * Encoded data is JSON-like: primitives, arrays and objects. Objects
 * become plain objects holding their own enumerable string-keyed
 * properties — exactly what structuredClone produces for ordinary
 * objects, including class instances such as Position that identity
 * codecs pass through (their symbol-keyed immerable marker is dropped
 * either way; decode rebuilds the class). Anything structuredClone
 * treats specially (Map, Set, Date, RegExp, ArrayBuffer views, boxed
 * primitives, errors) and anything it rejects (functions) is handed
 * to structuredClone itself, so the result — or the thrown
 * DataCloneError — is the same as before.
 */
export function cloneEncoded<T>(value: T,
    /**
     * Objects already copied in this clone, so a reference shared between
     * two places in the input is shared between the same two places in
     * the copy (and a cycle terminates) — exactly structuredClone's graph
     * semantics, which the fast path must not weaken (review r12 M-1).
     */
    seen?: Map<object, unknown>): T {
    if (typeof value !== 'object' || value === null) {
        if (typeof value === 'function' || typeof value === 'symbol') {
            return structuredClone(value);
        }
        return value;
    }
    if (seen !== undefined) {
        return cloneEncodedInner(value, seen);
    }
    if (!reusableSeenInUse) {
        reusableSeenInUse = true;
        try {
            return cloneEncodedInner(value, reusableSeen);
        } finally {
            reusableSeen.clear();
            reusableSeenInUse = false;
        }
    }
    return cloneEncodedInner(value, new Map());
}

function cloneEncodedInner<T>(value: T, seen: Map<object, unknown>): T {
    if (typeof value !== 'object' || value === null) {
        if (typeof value === 'function' || typeof value === 'symbol') {
            return structuredClone(value);
        }
        return value;
    }
    const already = seen.get(value);
    if (already !== undefined) {
        return already as T;
    }
    if (Array.isArray(value)) {
        const length = value.length;
        // Only dense arrays with no extra properties take the fast path.
        // Avoid Object.keys(value) allocation by counting own keys and
        // checking for holes directly.
        let keyCount = 0;
        for (const key in value) {
            if (hasOwn.call(value, key)) {
                keyCount++;
            }
        }
        if (keyCount !== length) {
            return structuredClone(value);
        }
        for (let i = 0; i < length; i++) {
            if (!(i in value)) {
                return structuredClone(value);
            }
        }
        const copy = new Array(length);
        seen.set(value, copy);
        for (let i = 0; i < length; i++) {
            const item = value[i];
            if (typeof item === 'object' && item !== null) {
                copy[i] = cloneEncodedInner(item, seen);
            } else if (typeof item === 'function' || typeof item === 'symbol') {
                return structuredClone(value);
            } else {
                copy[i] = item;
            }
        }
        return copy as T;
    }
    const proto = Object.getPrototypeOf(value);
    if (proto !== objectProto && proto !== null && !isOrdinaryClassInstance(value, proto)) {
        return structuredClone(value);
    }
    const copy: Record<string, unknown> = {};
    seen.set(value, copy);
    const record = value as Record<string, unknown>;
    for (const key in record) {
        if (hasOwn.call(record, key)) {
            const prop = record[key];
            if (typeof prop === 'object' && prop !== null) {
                copy[key] = cloneEncodedInner(prop, seen);
            } else if (typeof prop === 'function' || typeof prop === 'symbol') {
                return structuredClone(value);
            } else {
                copy[key] = prop;
            }
        }
    }
    return copy as T;
}

const SPEC_CLONE = 0;
const SPEC_COMPACT = 1;
const SPEC_CODEC = 2;

const MOV_STRIDE = 9;
const MOV_FLAG_TURN_BACK = 1;
const MOV_FLAG_TURNTO_NULL = 1 << 1;
const MOV_FLAG_TURNTO_ANGLE = 2 << 1;
const MOV_FLAG_TURNTO_STRING = 3 << 1;
const MOV_FLAG_HAS_EXTRAS = 1 << 3;

interface MovementExtras {
    turnToStr?: string;
    targetSpeed?: number;
    teleportCount?: number;
}

interface MutableSpec {
    readonly component: UnknownComponent;
    readonly kind: number;
    readonly save?: (data: unknown) => unknown;
    readonly restore?: (saved: unknown) => unknown;
    readonly restoreInPlace?: (existing: unknown, saved: unknown) => void;
}

type DerivedFrom = (entity: Entity) => readonly unknown[];
type SkippedComponent = readonly [UnknownComponent, DerivedFrom | undefined];

/** What a restore knows of an entity's derived components (Entity._derivedFrom). */
interface DerivedRecord {
    readonly world: World;
    readonly derivedFrom: DerivedFrom;
    readonly inputs: readonly unknown[];
    /** What was derived from exactly those inputs. */
    readonly values: ReadonlyMap<UnknownComponent, unknown>;
}

interface EntitySnapCache {
    readonly structVersion: number;
    readonly policies: SnapshotPolicies;
    readonly policiesVersion: number;
    readonly serializer: Serializer | undefined;
    readonly serializerSize: number;
    /** Immutable `[component, value]` entries for all `'share'` components. */
    readonly staticEntries: readonly (readonly [UnknownComponent, unknown])[];
    /** Specs for mutable (`'clone'`, `'compact'`, and `'codec'`) components (excluding packed MovementState). */
    readonly mutableSpecs: readonly MutableSpec[];
    /** True if MovementStateComponent is packed into WorldSnapshot.movData. */
    readonly hasPackedMovement: boolean;
    /** The components skipped (explicit `'skip'` or unregistered), with what they are derived from. */
    readonly skipped: readonly SkippedComponent[];
    /** Every captured component; see `capturedComponents`. */
    captured?: ReadonlySet<UnknownComponent>;
    /**
     * Original `entity.components` iteration order for `wireSnapshotOfSnapshot`:
     * `-1` = packed MovementState, `0..staticEntries.length-1` = staticEntries[k],
     * `staticEntries.length + j` = mutableSpecs[j].
     */
    readonly wireOrder: readonly number[];
}

export interface WorldSnapshot {
    readonly count: number;
    /** Alias of `uuids` (length === `count`) for callers checking `snapshot.entities.length`. */
    readonly entities: readonly string[];
    readonly uuids: string[];
    /** Each entity's `insertionOrder` (ascending). */
    readonly orders: number[];
    readonly names: (string | undefined)[];
    readonly caches: EntitySnapCache[];
    readonly movData: Float64Array | undefined;
    readonly movExtras: Map<number, MovementExtras> | undefined;
    readonly m0: unknown[];
    readonly m1: unknown[];
    readonly m2: unknown[];
    readonly mRest: Map<number, unknown[]> | undefined;
    readonly singleton: StoredComponent[];
    readonly resources: unknown[];
}

const CODEC_POLICY: ComponentSnapshotPolicy = { policy: 'codec' };
const SKIP_POLICY: ComponentSnapshotPolicy = { policy: 'skip' };

function packMovementState(
    ms: MovementState,
    movData: Float64Array,
    base: number,
    index: number,
    movExtras: Map<number, MovementExtras> | undefined,
): Map<number, MovementExtras> | undefined {
    movData[base] = ms.position.x;
    movData[base + 1] = ms.position.y;
    movData[base + 2] = ms.velocity.x;
    movData[base + 3] = ms.velocity.y;
    movData[base + 4] = ms.rotation.angle;
    movData[base + 5] = ms.turning;
    movData[base + 6] = ms.accelerating;
    let flags = ms.turnBack ? MOV_FLAG_TURN_BACK : 0;
    const turnTo = ms.turnTo;
    let turnToStr: string | undefined;
    if (turnTo === null) {
        flags |= MOV_FLAG_TURNTO_NULL;
    } else if (turnTo instanceof Angle) {
        flags |= MOV_FLAG_TURNTO_ANGLE;
        movData[base + 8] = turnTo.angle;
    } else if (typeof turnTo === 'string') {
        flags |= MOV_FLAG_TURNTO_STRING;
        turnToStr = turnTo;
    }
    const targetSpeed = ms.targetSpeed;
    const teleportCount = ms.teleportCount;
    if (turnToStr !== undefined || targetSpeed !== undefined || teleportCount !== undefined) {
        flags |= MOV_FLAG_HAS_EXTRAS;
        if (movExtras === undefined) {
            movExtras = new Map<number, MovementExtras>();
        }
        movExtras.set(index, { turnToStr, targetSpeed, teleportCount });
    }
    movData[base + 7] = flags;
    return movExtras;
}

function buildMovementStateFromPacked(
    movData: Float64Array,
    base: number,
    index: number,
    movExtras: Map<number, MovementExtras> | undefined,
): MovementState {
    const flags = movData[base + 7]!;
    const ms: MovementState = {
        position: new Position(movData[base]!, movData[base + 1]!),
        velocity: new Vector(movData[base + 2]!, movData[base + 3]!),
        rotation: new Angle(movData[base + 4]!),
        turning: movData[base + 5]!,
        accelerating: movData[base + 6]!,
        turnBack: (flags & MOV_FLAG_TURN_BACK) !== 0,
    };
    const turnToKind = (flags >> 1) & 3;
    if (turnToKind === 1) {
        ms.turnTo = null;
    } else if (turnToKind === 2) {
        ms.turnTo = new Angle(movData[base + 8]!);
    } else if (turnToKind === 3) {
        ms.turnTo = movExtras!.get(index)!.turnToStr;
    }
    if ((flags & MOV_FLAG_HAS_EXTRAS) !== 0) {
        const ex = movExtras!.get(index)!;
        if (ex.targetSpeed !== undefined) ms.targetSpeed = ex.targetSpeed;
        if (ex.teleportCount !== undefined) ms.teleportCount = ex.teleportCount;
    }
    return ms;
}

function restoreMovementStateInPlaceFromPacked(
    existing: MovementState,
    movData: Float64Array,
    base: number,
    index: number,
    movExtras: Map<number, MovementExtras> | undefined,
): void {
    const px = movData[base]!;
    const py = movData[base + 1]!;
    if (!Object.is(existing.position.x, px) || !Object.is(existing.position.y, py)) {
        existing.position = new Position(px, py);
    }
    const vx = movData[base + 2]!;
    const vy = movData[base + 3]!;
    if (!Object.is(existing.velocity.x, vx) || !Object.is(existing.velocity.y, vy)) {
        existing.velocity = new Vector(vx, vy);
    }
    const rot = movData[base + 4]!;
    if (!Object.is(existing.rotation.angle, rot)) {
        existing.rotation = new Angle(rot);
    }
    existing.turning = movData[base + 5]!;
    existing.accelerating = movData[base + 6]!;
    const flags = movData[base + 7]!;
    existing.turnBack = (flags & MOV_FLAG_TURN_BACK) !== 0;
    const turnToKind = (flags >> 1) & 3;
    if (turnToKind === 0) {
        if (existing.turnTo !== undefined) delete existing.turnTo;
    } else if (turnToKind === 1) {
        existing.turnTo = null;
    } else if (turnToKind === 2) {
        const ttAngle = movData[base + 8]!;
        if (!(existing.turnTo instanceof Angle) || !Object.is(existing.turnTo.angle, ttAngle)) {
            existing.turnTo = new Angle(ttAngle);
        }
    } else {
        existing.turnTo = movExtras!.get(index)!.turnToStr;
    }
    if ((flags & MOV_FLAG_HAS_EXTRAS) !== 0) {
        const ex = movExtras!.get(index)!;
        if (ex.targetSpeed !== undefined) {
            existing.targetSpeed = ex.targetSpeed;
        } else if (existing.targetSpeed !== undefined) {
            delete existing.targetSpeed;
        }
        if (ex.teleportCount !== undefined) {
            existing.teleportCount = ex.teleportCount;
        } else if (existing.teleportCount !== undefined) {
            delete existing.teleportCount;
        }
    } else {
        if (existing.targetSpeed !== undefined) delete existing.targetSpeed;
        if (existing.teleportCount !== undefined) delete existing.teleportCount;
    }
}

function getOrBuildEntitySnapCache(
    serializer: Serializer | undefined,
    entity: Entity,
    policies: SnapshotPolicies,
    serializerSize: number,
): EntitySnapCache {
    const existing = entity._snapCache as EntitySnapCache | undefined;
    if (existing !== undefined
        && existing.structVersion === entity._structVersion
        && existing.policies === policies
        && existing.policiesVersion === policies._version
        && existing.serializer === serializer
        && existing.serializerSize === serializerSize) {
        return existing;
    }

    const staticEntries: [UnknownComponent, unknown][] = [];
    const mutableSpecs: MutableSpec[] = [];
    // Temporary tags in original component insertion order:
    // -1 = packed MovementState, >= 0 = static index, <= -2 = -(mutableIndex + 2)
    const rawOrder: number[] = [];
    let hasPackedMovement = false;
    const skipped: SkippedComponent[] = [];
    const policyMap = policies.components;
    const compTypes = serializer?.componentTypes;

    for (const [component, data] of entity.components) {
        let policy = policyMap.get(component);
        if (policy === undefined) {
            policy = compTypes !== undefined && compTypes.has(component)
                ? CODEC_POLICY : SKIP_POLICY;
        }
        while (policy.policy === 'shareIf') {
            policy = policy.shareIf(entity) ? { policy: 'share' } : policy.fallback;
        }
        if (component === (MovementStateComponent as UnknownComponent)
            && policy.policy === 'clone'
            && policy.restoreInPlace !== undefined) {
            hasPackedMovement = true;
            rawOrder.push(-1);
            continue;
        }
        switch (policy.policy) {
            case 'share':
                rawOrder.push(staticEntries.length);
                staticEntries.push([component, data]);
                break;
            case 'clone':
                rawOrder.push(-(mutableSpecs.length + 2));
                mutableSpecs.push({
                    component,
                    kind: SPEC_CLONE,
                    save: policy.clone,
                    restore: policy.clone,
                    restoreInPlace: policy.restoreInPlace,
                });
                break;
            case 'compact':
                rawOrder.push(-(mutableSpecs.length + 2));
                mutableSpecs.push({
                    component,
                    kind: SPEC_COMPACT,
                    save: policy.save,
                    restore: policy.restore,
                    restoreInPlace: policy.restoreInPlace,
                });
                break;
            case 'codec':
                rawOrder.push(-(mutableSpecs.length + 2));
                mutableSpecs.push({
                    component,
                    kind: SPEC_CODEC,
                });
                break;
            case 'skip':
                skipped.push([component, policy.derivedFrom]);
                if (!policyMap.has(component)) {
                    policies.unhandled.add(component.name);
                }
                break;
        }
    }

    const staticLen = staticEntries.length;
    for (let i = 0; i < rawOrder.length; i++) {
        const tag = rawOrder[i]!;
        if (tag <= -2) {
            rawOrder[i] = staticLen + (-tag - 2);
        }
    }

    const cache: EntitySnapCache = {
        structVersion: entity._structVersion,
        policies,
        policiesVersion: policies._version,
        serializer,
        serializerSize,
        staticEntries,
        mutableSpecs,
        hasPackedMovement,
        skipped,
        wireOrder: rawOrder,
    };
    entity._snapCache = cache;
    return cache;
}

/**
 * The component values an entity's snapshots are taken from, looked up once:
 * replacing one ends the cache's life (`_structVersion`), and so this. Kept
 * by the entity (`_snapLive`), never by a snapshot.
 */
interface LiveComponents {
    readonly cache: EntitySnapCache;
    readonly movement: MovementState | undefined;
    /** Laid out like the cache's `mutableSpecs`. */
    readonly mutable: readonly unknown[];
}

/** For an entity whose cache is up to date. */
function liveComponents(entity: Entity, cache: EntitySnapCache): LiveComponents {
    const existing = entity._snapLive as LiveComponents | undefined;
    if (existing?.cache === cache) {
        return existing;
    }
    const comps = entity.components;
    const live: LiveComponents = {
        cache,
        movement: cache.hasPackedMovement
            ? comps.get(MovementStateComponent) : undefined,
        mutable: cache.mutableSpecs.map(({ component }) => comps.get(component)),
    };
    entity._snapLive = live;
    return live;
}

function captureOneMutable(
    serializer: Serializer | undefined,
    data: unknown,
    spec: MutableSpec,
): unknown {
    if (spec.kind !== SPEC_CODEC) {
        return spec.save!(data);
    }
    return cloneEncoded(serializer!.encodeComponent(spec.component, data));
}

function snapshotComponents(serializer: Serializer | undefined, entity: Entity,
    policies: SnapshotPolicies): StoredComponent[] {
    const stored: StoredComponent[] = [];
    for (const [component, data] of entity.components) {
        let policy = policies.components.get(component);
        if (!policy) {
            policy = serializer?.hasComponent(component)
                ? CODEC_POLICY : SKIP_POLICY;
        }
        while (policy.policy === 'shareIf') {
            policy = policy.shareIf(entity) ? { policy: 'share' } : policy.fallback;
        }
        switch (policy.policy) {
            case 'share':
                stored.push([component, data, 'value']);
                break;
            case 'clone':
                stored.push([component, policy.clone(data), 'value']);
                break;
            case 'compact':
                stored.push([component, policy.restore(policy.save(data)), 'value']);
                break;
            case 'codec':
                // io-ts optimizes all-identity codecs (e.g. VectorLike,
                // passthrough types) to return the live object, and even
                // non-identity codecs can share mutable inner objects.
                // Deep-copy so the snapshot cannot be mutated by
                // continued simulation; decode reconstructs class
                // instances from the plain data.
                stored.push([component, cloneEncoded(
                    serializer!.encodeComponent(component, data)), 'encoded']);
                break;
            case 'skip':
                if (!policies.components.has(component)) {
                    policies.unhandled.add(component.name);
                }
                break;
        }
    }
    return stored;
}

function restoreComponents(serializer: Serializer | undefined, entity: Entity,
    stored: StoredComponent[], policies: SnapshotPolicies) {
    for (let i = 0; i < stored.length; i++) {
        const [component, data, kind] = stored[i]!;
        if (kind === 'encoded') {
            // Clone before decoding: identity codecs return their
            // input, so without this the entity would hold (and
            // mutate) the snapshot's stored data, corrupting it for a
            // second restore of the same snapshot.
            const decoded = serializer!.decodeComponent(
                component.name, cloneEncoded(data));
            if (!decoded || isLeft(decoded)) {
                throw new Error(`Failed to restore component ${component.name}`);
            }
            const value = decoded.right[1];
            if (value === undefined && entity.components.has(component)
                && entity.components.get(component) === undefined) {
                continue;
            }
            entity.components.set(component, value);
            continue;
        }
        let policy = policies.components.get(component);
        while (policy?.policy === 'shareIf') {
            policy = policy.shareIf(entity) ? { policy: 'share' } : policy.fallback;
        }
        if (policy?.policy === 'clone') {
            // Clone again on restore so the snapshot's copy stays
            // pristine for later restores.
            entity.components.set(component, policy.clone(data));
        } else if (policy?.policy === 'compact') {
            entity.components.set(component, policy.restore(policy.save(data)));
        } else {
            if (entity.components.has(component)
                && entity.components.get(component) === data) {
                continue;
            }
            entity.components.set(component, data);
        }
    }
}

/**
 * Whether a restore that replaced `live` with a copy of `saved` would change
 * nothing: the same values, bit for bit, with the same keys in the same
 * order. False for anything but plain data (objects, arrays, Maps, Sets and
 * primitives) that is not the very same object.
 */
export function sameData(live: unknown, saved: unknown): boolean {
    if (Object.is(live, saved)) {
        return true;
    }
    if (typeof live !== 'object' || typeof saved !== 'object'
        || live === null || saved === null) {
        return false;
    }
    const proto = Object.getPrototypeOf(live);
    if (proto !== Object.getPrototypeOf(saved)) {
        return false;
    }
    if (proto === objectProto || proto === null) {
        return sameOwnProperties(live, saved);
    }
    if (proto === Array.prototype) {
        const a = live as unknown[];
        const b = saved as unknown[];
        if (a.length !== b.length) {
            return false;
        }
        for (let i = 0; i < a.length; i++) {
            if (!sameData(a[i], b[i])) {
                return false;
            }
        }
        return true;
    }
    if (proto === Map.prototype || proto === DefaultMap.prototype) {
        const a = live as Map<unknown, unknown>;
        const b = saved as Map<unknown, unknown>;
        if (a.size !== b.size) {
            return false;
        }
        const others = b.entries();
        for (const [key, value] of a) {
            const other = others.next().value!;
            if (!Object.is(key, other[0]) || !sameData(value, other[1])) {
                return false;
            }
        }
        // (A DefaultMap's factory.)
        return proto === Map.prototype || sameOwnProperties(live, saved);
    }
    if (proto === Set.prototype) {
        const a = live as Set<unknown>;
        const b = saved as Set<unknown>;
        if (a.size !== b.size) {
            return false;
        }
        const others = b.values();
        for (const value of a) {
            if (!Object.is(value, others.next().value)) {
                return false;
            }
        }
        return true;
    }
    return false;
}

function sameOwnProperties(live: object, saved: object): boolean {
    const keys = Object.keys(live);
    const others = Object.keys(saved);
    if (keys.length !== others.length) {
        return false;
    }
    for (let i = 0; i < keys.length; i++) {
        const key = keys[i]!;
        if (key !== others[i] || !sameData(
            (live as Record<string, unknown>)[key],
            (saved as Record<string, unknown>)[key])) {
            return false;
        }
    }
    return true;
}

function restoreOneMutable(
    serializer: Serializer | undefined,
    comps: Entity['components'],
    spec: MutableSpec,
    saved: unknown,
    isExisting: boolean,
    /** What an existing entity has now. */
    existing: unknown = isExisting ? comps.get(spec.component) : undefined,
) {
    if (spec.kind !== SPEC_CODEC) {
        if (isExisting) {
            if (existing !== undefined) {
                if (spec.restoreInPlace !== undefined) {
                    spec.restoreInPlace(existing, saved);
                    return;
                }
                if (spec.kind === SPEC_CLONE && sameData(existing, saved)) {
                    return;
                }
            }
        }
        comps.set(spec.component, spec.restore!(saved));
        return;
    }
    const decoded = serializer!.decodeComponent(
        spec.component.name, cloneEncoded(saved));
    if (!decoded || isLeft(decoded)) {
        throw new Error(`Failed to restore component ${spec.component.name}`);
    }
    const value = decoded.right[1];
    if (isExisting && value === undefined && comps.has(spec.component)
        && comps.get(spec.component) === undefined) {
        return;
    }
    comps.set(spec.component, value);
}

function restoreEntityFromSnapAt(
    serializer: Serializer | undefined,
    entity: Entity,
    snapshot: WorldSnapshot,
    idx: number,
    isExisting: boolean,
) {
    const cache = snapshot.caches[idx]!;
    const comps = entity.components;
    const mutableSpecs = cache.mutableSpecs;
    const mLen = mutableSpecs.length;

    // Fast path: surviving in-place entity whose component structure and
    // shared references are untouched. (Its skipped components are for
    // dropUncaptured.)
    if (isExisting
        && entity._snapCache === cache
        && entity._structVersion === cache.structVersion) {
        // (Their references: the restore writes into what they refer to, and
        // replaces each at most once, in its turn.)
        const { movement: existingMs, mutable } = liveComponents(entity, cache);
        if (cache.hasPackedMovement) {
            if (existingMs !== undefined) {
                restoreMovementStateInPlaceFromPacked(
                    existingMs, snapshot.movData!, idx * MOV_STRIDE, idx, snapshot.movExtras);
            } else {
                comps.set(MovementStateComponent, buildMovementStateFromPacked(
                    snapshot.movData!, idx * MOV_STRIDE, idx, snapshot.movExtras));
            }
        }
        if (mLen === 0) {
            return;
        }
        restoreOneMutable(serializer, comps, mutableSpecs[0]!, snapshot.m0[idx], true,
            mutable[0]);
        if (mLen === 1) {
            return;
        }
        restoreOneMutable(serializer, comps, mutableSpecs[1]!, snapshot.m1[idx], true,
            mutable[1]);
        if (mLen === 2) {
            return;
        }
        restoreOneMutable(serializer, comps, mutableSpecs[2]!, snapshot.m2[idx], true,
            mutable[2]);
        if (mLen > 3) {
            const rest = snapshot.mRest!.get(idx)!;
            for (let i = 3; i < mLen; i++) {
                restoreOneMutable(serializer, comps, mutableSpecs[i]!, rest[i - 3], true,
                    mutable[i]);
            }
        }
        return;
    }

    const staticEntries = cache.staticEntries;
    if (isExisting) {
        for (let i = 0; i < staticEntries.length; i++) {
            const entry = staticEntries[i]!;
            const comp = entry[0];
            const val = entry[1];
            if (comps.has(comp) && comps.get(comp) === val) {
                continue;
            }
            comps.set(comp, val);
        }
    } else {
        for (let i = 0; i < staticEntries.length; i++) {
            const entry = staticEntries[i]!;
            comps.set(entry[0], entry[1]);
        }
    }

    if (cache.hasPackedMovement) {
        if (isExisting) {
            const existingMs = comps.get(MovementStateComponent);
            if (existingMs !== undefined) {
                restoreMovementStateInPlaceFromPacked(
                    existingMs, snapshot.movData!, idx * MOV_STRIDE, idx, snapshot.movExtras);
            } else {
                comps.set(MovementStateComponent, buildMovementStateFromPacked(
                    snapshot.movData!, idx * MOV_STRIDE, idx, snapshot.movExtras));
            }
        } else {
            comps.set(MovementStateComponent, buildMovementStateFromPacked(
                snapshot.movData!, idx * MOV_STRIDE, idx, snapshot.movExtras));
        }
    }

    if (mLen === 0) {
        return;
    }
    restoreOneMutable(serializer, comps, mutableSpecs[0]!, snapshot.m0[idx], isExisting);
    if (mLen === 1) {
        return;
    }
    restoreOneMutable(serializer, comps, mutableSpecs[1]!, snapshot.m1[idx], isExisting);
    if (mLen === 2) {
        return;
    }
    restoreOneMutable(serializer, comps, mutableSpecs[2]!, snapshot.m2[idx], isExisting);
    if (mLen > 3) {
        const rest = snapshot.mRest!.get(idx)!;
        for (let i = 3; i < mLen; i++) {
            restoreOneMutable(serializer, comps, mutableSpecs[i]!, rest[i - 3], isExisting);
        }
    }
}

/** Every component an entity's snapshot holds, worked out once per cache. */
function capturedComponents(cache: EntitySnapCache): ReadonlySet<UnknownComponent> {
    let captured = cache.captured as Set<UnknownComponent> | undefined;
    if (captured === undefined) {
        captured = new Set<UnknownComponent>();
        if (cache.hasPackedMovement) {
            captured.add(MovementStateComponent as UnknownComponent);
        }
        for (const [component] of cache.staticEntries) {
            captured.add(component);
        }
        for (const { component } of cache.mutableSpecs) {
            captured.add(component);
        }
        cache.captured = captured;
    }
    return captured;
}

/**
 * Removes the components a restored entity has and its snapshot does not:
 * those it gained since, and the skipped ones, which `complete` then derives
 * anew. A derived one stays if deriving it would only make the same again
 * (its policy's `derivedFrom`), and then the entity keeps its place in every
 * query. Runs once the captured components are back, since those are what it
 * is derived from. True if one with a `derivedFrom` went, so that what the
 * entity's record says is out of date once `complete` has run.
 */
function dropUncaptured(world: World, policies: SnapshotPolicies,
    entity: Entity, cache: EntitySnapCache): boolean {
    const comps = entity.components;
    const record = entity._derivedFrom as DerivedRecord | undefined;
    let inputsChecked = false;
    let sameInputs = false;
    let droppedDerived = false;
    const stillDerived = (component: UnknownComponent,
        derivedFrom: DerivedFrom | undefined): boolean => {
        if (derivedFrom === undefined || record === undefined
            || record.derivedFrom !== derivedFrom || record.world !== world
            // (Something else may have derived it since, from other inputs.)
            || !record.values.has(component)
            || record.values.get(component) !== comps.get(component)) {
            return false;
        }
        if (!inputsChecked) {
            inputsChecked = true;
            sameInputs = sameList(record.inputs, derivedFrom(entity));
        }
        return sameInputs;
    };

    // The skipped components; every other one it gained goes first, or a
    // derived one would be held against inputs the snapshot does not have.
    let skipped = cache.skipped;
    if (entity._snapCache !== cache
        || entity._structVersion !== cache.structVersion) {
        const captured = capturedComponents(cache);
        const derived: SkippedComponent[] = [];
        const others: UnknownComponent[] = [];
        for (const component of comps.keys()) {
            if (captured.has(component)) {
                continue;
            }
            const policy = policies.components.get(component);
            if (policy?.policy === 'skip' && policy.derivedFrom !== undefined) {
                derived.push([component, policy.derivedFrom]);
            } else {
                others.push(component);
            }
        }
        for (let i = 0; i < others.length; i++) {
            comps.delete(others[i]!);
        }
        skipped = derived;
    }
    for (let i = 0; i < skipped.length; i++) {
        const [component, derivedFrom] = skipped[i]!;
        if (!stillDerived(component, derivedFrom)) {
            comps.delete(component);
            droppedDerived ||= derivedFrom !== undefined;
        }
    }
    return droppedDerived;
}

function sameList(a: readonly unknown[], b: readonly unknown[]): boolean {
    if (a.length !== b.length) {
        return false;
    }
    for (let i = 0; i < a.length; i++) {
        if (!Object.is(a[i], b[i])) {
            return false;
        }
    }
    return true;
}

/**
 * Notes what a just restored and completed entity's derived components were
 * derived from: `complete` derived every one it has just now, or
 * dropUncaptured found the inputs of those it kept unchanged.
 */
function recordDerived(world: World, derivedFroms: ReadonlyMap<
    UnknownComponent, DerivedFrom>, entity: Entity) {
    const comps = entity.components;
    let derivedFrom: DerivedFrom | undefined;
    const values = new Map<UnknownComponent, unknown>();
    for (const [component, from] of derivedFroms) {
        if (!comps.has(component)) {
            continue;
        }
        // (One record an entity. Another function's are derived every time.)
        derivedFrom ??= from;
        if (from === derivedFrom) {
            values.set(component, comps.get(component));
        }
    }
    entity._derivedFrom = derivedFrom === undefined ? undefined : {
        world, derivedFrom, inputs: derivedFrom(entity), values,
    } satisfies DerivedRecord;
}

const restoreUuidScratch = new Set<string>();
const restoreAddedScratch = new Map<string, Entity>();

/**
 * Whether snapshotComponents would capture `component` — the policy
 * decision it makes, factored out so restore can tell "absent from the
 * snapshot because it was never captured" from "absent because it did
 * not exist when the snapshot was taken".
 */
function isSnapshotted(world: World, policies: SnapshotPolicies,
    component: UnknownComponent): boolean {
    const policy = policies.components.get(component);
    if (policy) {
        return policy.policy !== 'skip';
    }
    return world.resources.get(SerializerResource)?.hasComponent(component)
        ?? false;
}

/** wireSnapshotComponents' capture decision; see isSnapshotted. */
function isWireSnapshotted(world: World, policies: SnapshotPolicies,
    component: UnknownComponent): boolean {
    if (policies.wireDerived.has(component)) {
        return false;
    }
    return policies.wireCodecs.has(component)
        || (world.resources.get(SerializerResource)?.hasComponent(component)
            ?? false);
}

/**
 * Removes from the singleton every component the snapshot WOULD have
 * captured but does not contain: it was attached after the snapshot
 * was taken, so it is not part of the timeline being restored.
 * Non-singleton entities are rebuilt from scratch; the singleton is the
 * one entity restore mutates in place, and without this it kept
 * post-snapshot components through a rollback (#86).
 *
 * Components the snapshot never captures are deliberately left alone:
 * a 'skip' policy means "not simulation state, keep the live value"
 * (or wire-derived: the restoring world rebuilds it), and an
 * unregistered component has nothing to be restored from.
 */
function pruneSingleton(singleton: Entity,
    present: ReadonlySet<UnknownComponent>,
    captured: (component: UnknownComponent) => boolean) {
    for (const component of [...singleton.components.keys()]) {
        if (!present.has(component) && captured(component)) {
            singleton.components.delete(component);
        }
    }
}

/** The skipped components a restore may keep, and what each is derived from. */
function derivedComponents(policies: SnapshotPolicies): Map<UnknownComponent, DerivedFrom> {
    const derived = new Map<UnknownComponent, DerivedFrom>();
    for (const [component, policy] of policies.components) {
        if (policy.policy === 'skip' && policy.derivedFrom !== undefined) {
            derived.set(component, policy.derivedFrom);
        }
    }
    return derived;
}

/** Worlds already warned about a snapshot taken with queued events. */
const warnedQueuedEventWorlds = new WeakSet<World>();

/**
 * Dev check for the invariant snapshots (and restores) rely on:
 * snapshots are taken between steps, when the event queue is empty.
 * Queued events are NOT captured, and restore discards whatever the
 * restore itself queued (see restoreWorld) — so a snapshot taken with
 * events pending silently loses them across a restore.
 *
 * The one accepted exception is the genesis snapshot of a world that
 * has never stepped (frame 0): entity insertion at world-build time
 * queues AddEvents that the first step will flush. Warning there would
 * fire on every world build and train readers to ignore the check, so
 * the never-stepped case is exempt. Everything else warns, once per
 * world.
 */
function checkEventQueueEmpty(world: World) {
    if (world.queuedEventCount === 0 || warnedQueuedEventWorlds.has(world)) {
        return;
    }
    const frame = world.resources.get(TimeResource)?.frame ?? 0;
    if (frame === 0) {
        return;
    }
    warnedQueuedEventWorlds.add(world);
    console.warn(`Snapshot of ${world} taken with `
        + `${world.queuedEventCount} queued event(s); snapshots should be `
        + `taken between steps (queued events are not captured, and a `
        + `restore discards them)`);
}

/**
 * Captures the simulation state of a world: every entity's components
 * (per the registered policies), the singleton's components, and the
 * registered resources. Entities are recorded in insertion order,
 * which iteration order (and therefore determinism) depends on.
 */
export function snapshotWorld(world: World): WorldSnapshot {
    const policies = world.resources.get(SnapshotPoliciesResource);
    if (!policies) {
        throw new Error('Expected SnapshotPoliciesResource to exist');
    }
    checkEventQueueEmpty(world);

    const serializer = world.resources.get(SerializerResource);
    const serializerSize = serializer?.componentTypes.size ?? 0;
    const expectedCount = world.entities.has('singleton')
        ? world.entities.size - 1 : world.entities.size;
    const uuids = new Array<string>(expectedCount);
    const orders = new Array<number>(expectedCount);
    const names = new Array<string | undefined>(expectedCount);
    const caches = new Array<EntitySnapCache>(expectedCount);
    const m0 = new Array<unknown>(expectedCount);
    const m1 = new Array<unknown>(expectedCount);
    const m2 = new Array<unknown>(expectedCount);
    let movData: Float64Array | undefined;
    let movExtras: Map<number, MovementExtras> | undefined;
    let mRest: Map<number, unknown[]> | undefined;
    let eIdx = 0;
    let singleton: StoredComponent[] = [];
    for (const [uuid, entity] of world.entities) {
        if (uuid === 'singleton') {
            singleton = snapshotComponents(serializer, entity, policies);
            continue;
        }
        const cache = getOrBuildEntitySnapCache(
            serializer, entity, policies, serializerSize);
        const idx = eIdx++;
        uuids[idx] = uuid;
        orders[idx] = entity.insertionOrder;
        names[idx] = entity.name;
        caches[idx] = cache;
        const live = liveComponents(entity, cache);
        if (cache.hasPackedMovement) {
            if (movData === undefined) {
                movData = new Float64Array(expectedCount * MOV_STRIDE);
            }
            movExtras = packMovementState(
                live.movement!, movData, idx * MOV_STRIDE, idx, movExtras);
        }
        const specs = cache.mutableSpecs;
        const len = specs.length;
        if (len > 0) {
            const mutable = live.mutable;
            m0[idx] = captureOneMutable(serializer, mutable[0], specs[0]!);
            if (len > 1) {
                m1[idx] = captureOneMutable(serializer, mutable[1], specs[1]!);
                if (len > 2) {
                    m2[idx] = captureOneMutable(serializer, mutable[2], specs[2]!);
                    if (len > 3) {
                        const rest = new Array<unknown>(len - 3);
                        for (let i = 3; i < len; i++) {
                            rest[i - 3] = captureOneMutable(serializer, mutable[i], specs[i]!);
                        }
                        if (mRest === undefined) {
                            mRest = new Map<number, unknown[]>();
                        }
                        mRest.set(idx, rest);
                    }
                }
            }
        }
    }

    return {
        count: eIdx,
        entities: uuids,
        uuids,
        orders,
        names,
        caches,
        movData,
        movExtras,
        m0,
        m1,
        m2,
        mRest,
        singleton,
        resources: policies.resources.map(resource => resource.save()),
    };
}

/**
 * Resources are restored positionally against the policies order, so a
 * length mismatch means the snapshot came from a differently configured
 * world and restoring it would silently write wrong data into wrong
 * resources. Fail loudly instead: a mismatched snapshot is unusable.
 */
function checkResourceCount(snapshotCount: number, policyCount: number) {
    if (snapshotCount !== policyCount) {
        throw new Error(`Snapshot has ${snapshotCount} resources but the `
            + `world has ${policyCount} resource snapshot policies; `
            + `refusing to restore a mismatched snapshot`);
    }
}

/**
 * Discards the async machinery's in-flight state on restore. AsyncSystem
 * patches, promises and `running` flags — and ProvideAsync's running
 * markers — describe work started on the timeline being abandoned, and
 * none of it is covered by snapshots: left in place, a completion landing
 * after the restore would apply patches computed against the abandoned
 * base onto the restored one, at a tick a forward execution of the
 * restored state would never produce. Clearing the maps orphans the
 * entries the in-flight completion callbacks captured, so when those
 * promises settle they write into unreachable objects and the restored
 * world never sees them; async systems then restart from scratch,
 * exactly as a fresh execution of the restored state would.
 *
 * (Deterministic simulation worlds have no async systems today — the
 * base AsyncSystemPlugin's resource is empty there, making this a no-op
 * on the rollback hot path — but a world that does use one is now safe
 * to snapshot and restore by construction.)
 */
function resetAsyncState(world: World) {
    const asyncSystems = world.resources.get(AsyncSystemResource);
    if (asyncSystems) {
        asyncSystems.systems.clear();
        asyncSystems.pendingPatches.clear();
        asyncSystems.done = Promise.resolve();
    }
    world.resources.get(AsyncProviderResource)?.clear();
}

/**
 * Restores a world to a snapshot's state. `complete` runs on each
 * restored entity, so derived components can be reattached synchronously
 * (no first-step gap during resimulation).
 *
 * An entity the world still has is updated in place, wherever the snapshot
 * has it: nothing it holds is written that is already as it was, and it
 * stays in every query cache. Those that are gone since are built anew and
 * take their old place (`_restoreOrder`), which gives the Map and every query
 * the order a rebuild of the whole world would. No Add, Delete or Change
 * events.
 */
export function restoreWorld(world: World, snapshot: WorldSnapshot,
    complete?: (world: World, entity: Entity) => void) {
    const policies = world.resources.get(SnapshotPoliciesResource);
    if (!policies) {
        throw new Error('Expected SnapshotPoliciesResource to exist');
    }
    checkResourceCount(snapshot.resources.length, policies.resources.length);

    const serializer = world.resources.get(SerializerResource);
    const snapCount = snapshot.count;
    const snapUuidsArr = snapshot.uuids;
    const snapNamesArr = snapshot.names;
    const derivedFroms = derivedComponents(policies);
    for (let i = 0; i < snapCount; i++) {
        restoreUuidScratch.add(snapUuidsArr[i]!);
    }

    world._setRestoring(true);
    try {
        const toDelete: string[] = [];
        for (const uuid of world.entities.keys()) {
            if (uuid !== 'singleton' && !restoreUuidScratch.has(uuid)) {
                toDelete.push(uuid);
            }
        }
        for (let i = 0; i < toDelete.length; i++) {
            world.entities.delete(toDelete[i]!);
        }

        for (let i = 0; i < snapCount; i++) {
            const uuid = snapUuidsArr[i]!;
            const survivor = world.entities.get(uuid);
            const entity = survivor ?? new Entity();
            entity.name = snapNamesArr[i];
            restoreEntityFromSnapAt(serializer, entity, snapshot, i,
                survivor !== undefined);
            let derivesAnew = derivedFroms.size > 0;
            if (survivor !== undefined) {
                derivesAnew = dropUncaptured(world, policies, entity,
                    snapshot.caches[i]!);
            } else {
                restoreAddedScratch.set(uuid, entity);
            }
            complete?.(world, entity);
            if (derivesAnew) {
                recordDerived(world, derivedFroms, entity);
            }
        }
        world.entities._restoreOrder(snapUuidsArr, snapshot.orders,
            restoreAddedScratch);

        const singleton = world.entities.get('singleton');
        if (singleton) {
            pruneSingleton(singleton,
                new Set(snapshot.singleton.map(([component]) => component)),
                component => isSnapshotted(world, policies, component));
            restoreComponents(serializer, singleton, snapshot.singleton, policies);
        }

        policies.resources.forEach((resource, i) => {
            resource.restore(snapshot.resources[i]);
        });
    } finally {
        restoreAddedScratch.clear();
        restoreUuidScratch.clear();
        world._setRestoring(false);
    }

    // Snapshots are taken between steps (empty queue), so restore that invariant.
    world.clearEventQueue();
    resetAsyncState(world);
}

/**
 * JSON cannot represent Infinity, NaN, undefined, or the sign of zero —
 * but encoded game state legitimately contains them (inertialess ships
 * have infinite max velocity; marker components encode to undefined;
 * vector math produces -0 routinely, e.g. `(0).scale(-k)`). Sentinel-
 * wrap them on capture and unwrap on restore, so a JSON roundtrip of a
 * wire snapshot is exact. The walk also detaches the data from live
 * state.
 *
 * -0 is PRESERVED rather than canonicalised (#85): the in-memory
 * rollback snapshot keeps it, so every peer that never left memory
 * holds -0, and `Math.atan2(-0, x < 0)` / `1 / -0` branch differently
 * from +0. A late joiner or resynced peer must hold the same bits.
 * hashWorld distinguishes it for the same reason.
 */
export function toJsonSafe(value: unknown): unknown {
    if (value === undefined) {
        return { $undefined: true };
    }
    if (typeof value === 'number') {
        if (!Number.isFinite(value)) {
            return { $nonfinite: value > 0 ? '+' : value < 0 ? '-' : 'nan' };
        }
        if (Object.is(value, -0)) {
            return { $negzero: true };
        }
    }
    if (Array.isArray(value)) {
        return value.map(toJsonSafe);
    }
    if (value && typeof value === 'object') {
        const safe: Record<string, unknown> = {};
        for (const [key, inner] of Object.entries(value)) {
            safe[key] = toJsonSafe(inner);
        }
        return safe;
    }
    return value;
}

export function fromJsonSafe(value: unknown): unknown {
    if (value && typeof value === 'object') {
        if ('$undefined' in value) {
            return undefined;
        }
        if ('$nonfinite' in value) {
            const kind = (value as { $nonfinite: string }).$nonfinite;
            return kind === '+' ? Infinity : kind === '-' ? -Infinity : NaN;
        }
        if ('$negzero' in value) {
            return -0;
        }
        if (Array.isArray(value)) {
            return value.map(fromJsonSafe);
        }
        const restored: Record<string, unknown> = {};
        for (const [key, inner] of Object.entries(value)) {
            restored[key] = fromJsonSafe(inner);
        }
        return restored;
    }
    return value;
}

/** [componentName, data, how the data was encoded] */
type WireComponent = [string, unknown, 'serializer' | 'wire'];

export interface WireEntity {
    uuid: string;
    name?: string;
    components: WireComponent[];
}

/**
 * A world snapshot that can cross the wire: entirely JSON-safe, unlike
 * WorldSnapshot, which holds live references (shared static data,
 * cloned Maps and Sets). Used wherever a world must be reconstructed
 * remotely from non-genesis state: the server's periodic archive for
 * late joins, desync recovery, and (someday) persistence.
 */
export interface WireWorldSnapshot {
    entities: WireEntity[];
    singleton: WireComponent[];
    resources: unknown[];
}

/**
 * The io-ts codec of a wire snapshot's STRUCTURE: entity/component
 * tuple shapes, not component contents (which the receiving world's
 * serializer decodes with its own codecs on restore). The runtime
 * validation gate for snapshot-bearing messages (nova's
 * rollback_protocol.ts), and what nova's wire-schema derivation walks
 * (io_ts_to_avro.ts): `WireComponentListType` is ONE shared instance,
 * used for both an entity's components and the singleton's, so the
 * derivation recognises the list by identity — exactly as it does the
 * serializer's EncodedComponentList — and types each pair's data with
 * the component's own codec.
 */
export const WireComponentType = t.tuple([
    t.string, t.unknown, t.union([t.literal('serializer'), t.literal('wire')]),
]);

export const WireComponentListType = t.array(WireComponentType);

export const WireEntityType = t.intersection([
    t.type({
        uuid: t.string,
        components: WireComponentListType,
    }),
    t.partial({ name: t.string }),
]);

export const WireWorldSnapshotType: t.Type<WireWorldSnapshot, unknown> = t.type({
    entities: t.array(WireEntityType),
    singleton: WireComponentListType,
    resources: t.array(t.unknown),
});

function isComponentWireDerived(
    policies: SnapshotPolicies,
    component: UnknownComponent,
    hasComponent: (c: UnknownComponent) => boolean,
    getComponent: (c: UnknownComponent) => unknown,
): boolean {
    if (policies.wireDerived.has(component)) {
        return true;
    }
    const predicate = policies.wireDerivedPredicates.get(component);
    return predicate !== undefined && predicate(hasComponent, getComponent);
}

function wireSnapshotComponents(serializer: Serializer | undefined, entity: Entity,
    policies: SnapshotPolicies): WireComponent[] {
    const stored: WireComponent[] = [];
    const comps = entity.components;
    const hasPredicates = policies.wireDerivedPredicates.size > 0;
    const hasComponent = hasPredicates
        ? (c: UnknownComponent) => comps.has(c) : undefined;
    const getComponent = hasPredicates
        ? (c: UnknownComponent) => comps.get(c) : undefined;
    for (const [component, data] of comps) {
        if (policies.wireDerived.has(component)) {
            continue;
        }
        if (hasPredicates) {
            const predicate = policies.wireDerivedPredicates.get(component);
            if (predicate !== undefined && predicate(hasComponent!, getComponent!)) {
                continue;
            }
        }
        // toJsonSafe also detaches the stored data: io-ts identity
        // codecs (and passthrough wire codecs) return live objects,
        // and this snapshot outlives the tick.
        const codec = policies.wireCodecs.get(component);
        if (codec) {
            stored.push([component.name,
                toJsonSafe(codec.encode(data)), 'wire']);
            continue;
        }
        if (serializer?.hasComponent(component)) {
            stored.push([component.name, toJsonSafe(
                serializer.encodeComponent(component, data)), 'serializer']);
            continue;
        }
        if (policies.components.get(component)?.policy === 'skip') {
            // Explicitly not simulation state.
            continue;
        }
        policies.unhandledWire.add(component.name);
    }
    return stored;
}

/**
 * Captures a world's simulation state in JSON-safe form. Components
 * are encoded by an explicit wire codec, by the serializer, or omitted
 * when marked wire-derived (the restoring world rebuilds them).
 * Components with none of these are skipped and recorded in
 * `unhandledWire` — assert it empty in CI: an unhandled component is
 * silently lost state, which desyncs a world restored from this.
 */
export function wireSnapshotWorld(world: World): WireWorldSnapshot {
    const policies = world.resources.get(SnapshotPoliciesResource);
    if (!policies) {
        throw new Error('Expected SnapshotPoliciesResource to exist');
    }
    checkEventQueueEmpty(world);

    const serializer = world.resources.get(SerializerResource);
    const entities: WireEntity[] = [];
    let singleton: WireComponent[] = [];
    for (const [uuid, entity] of world.entities) {
        if (uuid === 'singleton') {
            singleton = wireSnapshotComponents(serializer, entity, policies);
            continue;
        }
        entities.push({
            uuid,
            name: entity.name,
            components: wireSnapshotComponents(serializer, entity, policies),
        });
    }

    return {
        entities,
        singleton,
        resources: policies.resources.map(
            resource => toJsonSafe(resource.save())),
    };
}

function getSnapMutableValueAt(snapshot: WorldSnapshot, idx: number, i: number): unknown {
    if (i === 0) return snapshot.m0[idx];
    if (i === 1) return snapshot.m1[idx];
    if (i === 2) return snapshot.m2[idx];
    return snapshot.mRest!.get(idx)![i - 3];
}

function wireComponentsOfSnapEntityAt(
    world: World,
    snapshot: WorldSnapshot,
    idx: number,
    policies: SnapshotPolicies,
): WireComponent[] {
    const serializer = world.resources.get(SerializerResource);
    const wire: WireComponent[] = [];
    const cache = snapshot.caches[idx]!;
    const { staticEntries, mutableSpecs, hasPackedMovement } = cache;
    const hasPredicates = policies.wireDerivedPredicates.size > 0;
    const packedMs = hasPackedMovement
        ? buildMovementStateFromPacked(snapshot.movData!, idx * MOV_STRIDE, idx, snapshot.movExtras)
        : undefined;
    let valueMap: Map<UnknownComponent, unknown> | undefined;
    const ensureValueMap = () => {
        if (valueMap === undefined) {
            valueMap = new Map<UnknownComponent, unknown>();
            if (hasPackedMovement) {
                valueMap.set(MovementStateComponent as UnknownComponent, packedMs);
            }
            for (let i = 0; i < staticEntries.length; i++) {
                valueMap.set(staticEntries[i]![0], staticEntries[i]![1]);
            }
            for (let i = 0; i < mutableSpecs.length; i++) {
                const spec = mutableSpecs[i]!;
                const raw = getSnapMutableValueAt(snapshot, idx, i);
                valueMap.set(spec.component,
                    spec.kind === SPEC_COMPACT ? spec.restore!(raw) : raw);
            }
        }
        return valueMap;
    };
    const hasComponent = (c: UnknownComponent) => ensureValueMap().has(c);
    const getComponent = (c: UnknownComponent) => ensureValueMap().get(c);

    const emitOne = (component: UnknownComponent, data: unknown, isEncoded: boolean) => {
        if (hasPredicates
            ? isComponentWireDerived(policies, component, hasComponent, getComponent)
            : policies.wireDerived.has(component)) {
            return;
        }
        const codec = policies.wireCodecs.get(component);
        if (codec && !isEncoded) {
            wire.push([component.name, toJsonSafe(codec.encode(data)), 'wire']);
            return;
        }
        if (isEncoded) {
            wire.push([component.name, toJsonSafe(data), 'serializer']);
            return;
        }
        if (serializer?.hasComponent(component)) {
            wire.push([component.name, toJsonSafe(
                serializer.encodeComponent(component, data)), 'serializer']);
            return;
        }
        policies.unhandledWire.add(component.name);
    };

    const wireOrder = cache.wireOrder;
    const staticLen = staticEntries.length;
    for (let i = 0; i < wireOrder.length; i++) {
        const slot = wireOrder[i]!;
        if (slot === -1) {
            emitOne(MovementStateComponent as UnknownComponent, packedMs, false);
        } else if (slot < staticLen) {
            const entry = staticEntries[slot]!;
            emitOne(entry[0], entry[1], false);
        } else {
            const mIdx = slot - staticLen;
            const spec = mutableSpecs[mIdx]!;
            const raw = getSnapMutableValueAt(snapshot, idx, mIdx);
            const val = spec.kind === SPEC_COMPACT ? spec.restore!(raw) : raw;
            emitOne(spec.component, val, spec.kind === SPEC_CODEC);
        }
    }
    return wire;
}

function wireComponentsOfStored(world: World, stored: StoredComponent[],
    policies: SnapshotPolicies): WireComponent[] {
    const serializer = world.resources.get(SerializerResource);
    const wire: WireComponent[] = [];
    const hasPredicates = policies.wireDerivedPredicates.size > 0;
    let valueMap: Map<UnknownComponent, unknown> | undefined;
    const ensureValueMap = () => {
        if (valueMap === undefined) {
            valueMap = new Map(stored.map(([comp, val]) => [comp, val] as const));
        }
        return valueMap;
    };
    const hasComponent = (c: UnknownComponent) => ensureValueMap().has(c);
    const getComponent = (c: UnknownComponent) => ensureValueMap().get(c);
    for (const [component, data, kind] of stored) {
        if (hasPredicates
            ? isComponentWireDerived(policies, component, hasComponent, getComponent)
            : policies.wireDerived.has(component)) {
            continue;
        }
        const codec = policies.wireCodecs.get(component);
        if (codec && kind === 'value') {
            wire.push([component.name,
                toJsonSafe(codec.encode(data)), 'wire']);
            continue;
        }
        if (kind === 'encoded') {
            // Stored form is already the serializer encoding — the
            // same bytes wireSnapshotWorld would produce.
            wire.push([component.name, toJsonSafe(data), 'serializer']);
            continue;
        }
        if (serializer?.hasComponent(component)) {
            wire.push([component.name, toJsonSafe(
                serializer.encodeComponent(component, data)), 'serializer']);
            continue;
        }
        policies.unhandledWire.add(component.name);
    }
    return wire;
}

/**
 * Converts a stored structural snapshot to wire form using the world's
 * policies and serializer, without touching the world's entities. Lets
 * a past state (e.g. a pinned rollback checkpoint) cross the wire
 * without restoring it first — capture stays free until someone
 * actually asks for the wire form.
 *
 * Equivalent to wireSnapshotWorld on a world restored from `snapshot`:
 * structural snapshots store serializer-registered components in their
 * encoded form already, and wire-codec'd components in live form.
 */
export function wireSnapshotOfSnapshot(world: World,
    snapshot: WorldSnapshot): WireWorldSnapshot {
    const policies = world.resources.get(SnapshotPoliciesResource);
    if (!policies) {
        throw new Error('Expected SnapshotPoliciesResource to exist');
    }
    const entities = new Array<WireEntity>(snapshot.count);
    for (let i = 0; i < snapshot.count; i++) {
        const name = snapshot.names[i];
        entities[i] = {
            uuid: snapshot.uuids[i]!,
            ...(name !== undefined ? { name } : {}),
            components: wireComponentsOfSnapEntityAt(world, snapshot, i, policies),
        };
    }
    return {
        entities,
        singleton: wireComponentsOfStored(world, snapshot.singleton, policies),
        resources: snapshot.resources.map(toJsonSafe),
    };
}

function wireCodecsByName(policies: SnapshotPolicies) {
    const byName = new Map<string, [UnknownComponent, WireComponentCodec]>();
    for (const [component, codec] of policies.wireCodecs) {
        byName.set(component.name, [component, codec]);
    }
    return byName;
}

function restoreWireComponents(
    serializer: Serializer | undefined,
    entity: Entity,
    stored: WireComponent[],
    byName: Map<string, [UnknownComponent, WireComponentCodec]>,
) {
    for (let i = 0; i < stored.length; i++) {
        const [name, data, encoding] = stored[i]!;
        // fromJsonSafe rebuilds fresh objects, so the same baseline
        // can be restored more than once (a retried join, a repeated
        // resync) even though passthrough/identity decoders hand
        // their input to the entity.
        if (encoding === 'wire') {
            const wireCodec = byName.get(name);
            if (!wireCodec) {
                throw new Error(`No wire codec registered for ${name}`);
            }
            const [component, codec] = wireCodec;
            entity.components.set(component, codec.decode(fromJsonSafe(data)));
            continue;
        }
        const decoded = serializer?.decodeComponent(name, fromJsonSafe(data));
        if (!decoded || isLeft(decoded)) {
            throw new Error(`Failed to restore wire component ${name}`);
        }
        entity.components.set(decoded.right[0], decoded.right[1]);
    }
}

/** Decodes one wire entity without inserting it into the world. */
export function decodeWireEntity(world: World, wireEntity: WireEntity): Entity {
    const policies = world.resources.get(SnapshotPoliciesResource);
    if (!policies) {
        throw new Error('Expected SnapshotPoliciesResource to exist');
    }
    const entity = new Entity(wireEntity.name);
    restoreWireComponents(
        world.resources.get(SerializerResource),
        entity,
        wireEntity.components,
        wireCodecsByName(policies),
    );
    return entity;
}

/**
 * Restores a world to a wire snapshot's state, replacing its entities.
 * The entities' game data must already be loaded (see the staging
 * helpers in the game layer): `complete` derives the omitted
 * components synchronously from warm caches.
 */
export function restoreWireWorldSnapshot(world: World,
    snapshot: WireWorldSnapshot,
    complete?: (world: World, entity: Entity) => void) {
    const policies = world.resources.get(SnapshotPoliciesResource);
    if (!policies) {
        throw new Error('Expected SnapshotPoliciesResource to exist');
    }
    checkResourceCount(snapshot.resources.length, policies.resources.length);

    const serializer = world.resources.get(SerializerResource);
    const byName = wireCodecsByName(policies);

    world._setRestoring(true);
    try {
        for (const uuid of [...world.entities.keys()]) {
            if (uuid !== 'singleton') {
                world.entities.delete(uuid);
            }
        }

        for (let i = 0; i < snapshot.entities.length; i++) {
            const wireEntity = snapshot.entities[i]!;
            const entity = new Entity(wireEntity.name);
            restoreWireComponents(serializer, entity, wireEntity.components, byName);
            complete?.(world, entity);
            world.entities.set(wireEntity.uuid, entity);
        }

        const singleton = world.entities.get('singleton');
        if (singleton) {
            const present = new Set<UnknownComponent>();
            for (const [name] of snapshot.singleton) {
                const component = byName.get(name)?.[0]
                    ?? serializer?.componentsByName.get(name);
                if (component) {
                    present.add(component);
                }
            }
            pruneSingleton(singleton, present,
                component => isWireSnapshotted(world, policies, component));
            restoreWireComponents(serializer, singleton, snapshot.singleton, byName);
        }

        policies.resources.forEach((resource, i) => {
            resource.restore(fromJsonSafe(snapshot.resources[i]));
        });
    } finally {
        world._setRestoring(false);
    }

    // Same invariant as restoreWorld: snapshots are taken between
    // steps, when the event queue is empty. And the same async reset:
    // in-flight async work belongs to the replaced timeline.
    world.clearEventQueue();
    resetAsyncState(world);
}
