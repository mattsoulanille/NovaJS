import { current, isDraft } from 'immer';
import * as t from 'io-ts';
import { UnknownComponent } from '../component.js';
import { Angle, Vector } from '../datatypes/vector.js';
import { World } from '../world.js';
import { MovementPhysics, MovementPhysicsComponent, MovementState, MovementStateComponent } from './movement_plugin.js';
import { markerType, Serializer, SerializerResource, WireShapedType } from './serializer_plugin.js';

const FNV_OFFSET = 0x811c9dc5;
const FNV_PRIME = 0x01000193;

/** FNV-1a 32-bit hash. Not cryptographic; used for state comparison. */
export function fnv1a(text: string, seed = FNV_OFFSET): number {
    let hash = seed;
    for (let i = 0; i < text.length; i++) {
        hash ^= text.charCodeAt(i);
        hash = Math.imul(hash, FNV_PRIME);
    }
    return hash >>> 0;
}

const F64_BUF = new Float64Array(1);
const U32_BUF = new Uint32Array(F64_BUF.buffer);

function mixByte(h: number, b: number): number {
    return Math.imul(h ^ b, FNV_PRIME);
}

function mixUint32(h: number, u: number): number {
    h = Math.imul(h ^ (u & 0xff), FNV_PRIME);
    h = Math.imul(h ^ ((u >>> 8) & 0xff), FNV_PRIME);
    h = Math.imul(h ^ ((u >>> 16) & 0xff), FNV_PRIME);
    return Math.imul(h ^ (u >>> 24), FNV_PRIME);
}

function mixString(h: number, text: string): number {
    const len = text.length;
    h = mixUint32(h, len);
    for (let i = 0; i < len; i++) {
        h = Math.imul(h ^ text.charCodeAt(i), FNV_PRIME);
    }
    return h;
}

// Type tags for streaming structural FNV-1a hashing.
const TAG_NULL = 0x01;
const TAG_UNDEFINED = 0x02;
const TAG_BOOL_FALSE = 0x03;
const TAG_BOOL_TRUE = 0x04;
const TAG_NUMBER = 0x05;
const TAG_NAN = 0x06;
const TAG_STRING = 0x07;
const TAG_ARRAY = 0x08;
const TAG_OBJECT = 0x09;
const TAG_OBJECT_END = 0x0a;
const TAG_BIGINT = 0x0b;

/**
 * In-place insertion sort on small string key arrays (avoids calling
 * Array.prototype.sort / allocating scratch buffers for 3..16 key objects).
 */
function sortKeysInPlace(keys: string[]): void {
    const len = keys.length;
    for (let i = 1; i < len; i++) {
        const key = keys[i]!;
        let j = i - 1;
        while (j >= 0 && keys[j]! > key) {
            keys[j + 1] = keys[j]!;
            j--;
        }
        keys[j + 1] = key;
    }
}

const objectProto = Object.prototype;
const hasOwn = Object.prototype.hasOwnProperty;

/**
 * Depth-indexed reusable key scratch arrays for `hashValue` on objects with
 * 3+ keys, avoiding per-object `Object.keys()` array allocations.
 */
const KEY_SCRATCH: string[][] = [];

function hashNumber(h: number, n: number): number {
    if (n !== n) {
        return Math.imul(h ^ TAG_NAN, FNV_PRIME);
    }
    F64_BUF[0] = n;
    h = Math.imul(h ^ TAG_NUMBER, FNV_PRIME);
    let u = U32_BUF[0]!;
    h = Math.imul(h ^ (u & 0xff), FNV_PRIME);
    h = Math.imul(h ^ ((u >>> 8) & 0xff), FNV_PRIME);
    h = Math.imul(h ^ ((u >>> 16) & 0xff), FNV_PRIME);
    h = Math.imul(h ^ (u >>> 24), FNV_PRIME);
    u = U32_BUF[1]!;
    h = Math.imul(h ^ (u & 0xff), FNV_PRIME);
    h = Math.imul(h ^ ((u >>> 8) & 0xff), FNV_PRIME);
    h = Math.imul(h ^ ((u >>> 16) & 0xff), FNV_PRIME);
    return Math.imul(h ^ (u >>> 24), FNV_PRIME);
}

/**
 * Streams an encoded component value directly into a 32-bit FNV-1a hash
 * without JSON.stringify or temporary sorted-object clones.
 *
 * - Numbers are hashed as exact IEEE-754 64-bit representations via a shared
 *   Float64Array/Uint32Array view, distinguishing -0 from +0 and ±Infinity
 *   from each other while canonicalizing all NaN payloads (#85).
 * - Object keys are hashed in sorted code-unit order and `undefined`-valued
 *   properties are skipped (matching JSON/Avro record semantics so object key
 *   insertion order never affects the hash).
 * - Arrays (including MapType's `[key, value][]` encoding) are hashed in
 *   index order so Map insertion order IS preserved (#188).
 */
function hashValue(h: number, value: unknown, depth = 0): number {
    if (value === null) {
        return Math.imul(h ^ TAG_NULL, FNV_PRIME);
    }
    const type = typeof value;
    if (type === 'number') {
        return hashNumber(h, value as number);
    }
    if (type === 'string') {
        h = Math.imul(h ^ TAG_STRING, FNV_PRIME);
        return mixString(h, value as string);
    }
    if (type === 'boolean') {
        return Math.imul(h ^ (value ? TAG_BOOL_TRUE : TAG_BOOL_FALSE), FNV_PRIME);
    }
    if (type === 'undefined') {
        return Math.imul(h ^ TAG_UNDEFINED, FNV_PRIME);
    }
    if (type === 'bigint') {
        h = Math.imul(h ^ TAG_BIGINT, FNV_PRIME);
        return mixString(h, (value as bigint).toString());
    }
    if (type === 'object') {
        if (value instanceof Vector) {
            h = Math.imul(h ^ TAG_OBJECT, FNV_PRIME);
            h = mixString(h, 'x');
            h = hashNumber(h, value.x);
            h = mixString(h, 'y');
            h = hashNumber(h, value.y);
            return Math.imul(h ^ TAG_OBJECT_END, FNV_PRIME);
        }
        if (value instanceof Angle) {
            h = Math.imul(h ^ TAG_OBJECT, FNV_PRIME);
            h = mixString(h, 'angle');
            h = hashNumber(h, value.angle);
            return Math.imul(h ^ TAG_OBJECT_END, FNV_PRIME);
        }
        if (Array.isArray(value)) {
            const len = value.length;
            h = Math.imul(h ^ TAG_ARRAY, FNV_PRIME);
            h = mixUint32(h, len);
            const nextDepth = depth + 1;
            for (let i = 0; i < len; i++) {
                h = hashValue(h, value[i], nextDepth);
            }
            return h;
        }
        const record = value as Record<string, unknown>;
        const isPlain = Object.getPrototypeOf(record) === objectProto;
        let count = 0;
        let k0 = '';
        let k1 = '';
        let keys: string[] | undefined;
        for (const k in record) {
            if (!isPlain && !hasOwn.call(record, k)) {
                continue;
            }
            if (count === 0) {
                k0 = k;
                count = 1;
            } else if (count === 1) {
                k1 = k;
                count = 2;
            } else {
                if (count === 2) {
                    keys = KEY_SCRATCH[depth];
                    if (keys === undefined) {
                        keys = [];
                        KEY_SCRATCH[depth] = keys;
                    }
                    keys.length = 0;
                    keys.push(k0, k1);
                }
                keys!.push(k);
                count++;
            }
        }
        h = Math.imul(h ^ TAG_OBJECT, FNV_PRIME);
        const nextDepth = depth + 1;
        if (count === 1) {
            const v0 = record[k0];
            if (v0 !== undefined) {
                h = mixString(h, k0);
                h = hashValue(h, v0, nextDepth);
            }
        } else if (count === 2) {
            if (k0 > k1) {
                const tmp = k0;
                k0 = k1;
                k1 = tmp;
            }
            const v0 = record[k0];
            if (v0 !== undefined) {
                h = mixString(h, k0);
                h = hashValue(h, v0, nextDepth);
            }
            const v1 = record[k1];
            if (v1 !== undefined) {
                h = mixString(h, k1);
                h = hashValue(h, v1, nextDepth);
            }
        } else if (count > 2) {
            sortKeysInPlace(keys!);
            for (let i = 0; i < count; i++) {
                const key = keys![i]!;
                const prop = record[key];
                if (prop !== undefined) {
                    h = mixString(h, key);
                    h = hashValue(h, prop, nextDepth);
                }
            }
        }
        return Math.imul(h ^ TAG_OBJECT_END, FNV_PRIME);
    }
    return h;
}

function hashMovementState(h: number, ms: MovementState): number {
    // Keys in exact UTF-16 code-unit order:
    // 'accelerating' < 'position' < 'rotation' < 'targetSpeed' < 'teleportCount'
    // < 'turnBack' < 'turnTo' < 'turning' < 'velocity'
    h = Math.imul(h ^ TAG_OBJECT, FNV_PRIME);
    h = mixString(h, 'accelerating');
    h = hashNumber(h, ms.accelerating);
    h = mixString(h, 'position');
    h = hashValue(h, ms.position, 1);
    h = mixString(h, 'rotation');
    h = hashValue(h, ms.rotation, 1);
    if (ms.targetSpeed !== undefined) {
        h = mixString(h, 'targetSpeed');
        h = hashNumber(h, ms.targetSpeed);
    }
    if (ms.teleportCount !== undefined) {
        h = mixString(h, 'teleportCount');
        h = hashNumber(h, ms.teleportCount);
    }
    h = mixString(h, 'turnBack');
    h = Math.imul(h ^ (ms.turnBack ? TAG_BOOL_TRUE : TAG_BOOL_FALSE), FNV_PRIME);
    if (ms.turnTo !== undefined) {
        h = mixString(h, 'turnTo');
        h = hashValue(h, ms.turnTo, 1);
    }
    h = mixString(h, 'turning');
    h = hashNumber(h, ms.turning);
    h = mixString(h, 'velocity');
    h = hashValue(h, ms.velocity, 1);
    return Math.imul(h ^ TAG_OBJECT_END, FNV_PRIME);
}

function hashMovementPhysics(h: number, mp: MovementPhysics): number {
    // Keys in exact UTF-16 code-unit order:
    // 'acceleration' < 'maxVelocity' < 'movementType' < 'turnRate'
    h = Math.imul(h ^ TAG_OBJECT, FNV_PRIME);
    h = mixString(h, 'acceleration');
    h = hashNumber(h, mp.acceleration);
    h = mixString(h, 'maxVelocity');
    h = hashNumber(h, mp.maxVelocity);
    h = mixString(h, 'movementType');
    h = hashNumber(h, mp.movementType);
    h = mixString(h, 'turnRate');
    h = hashNumber(h, mp.turnRate);
    return Math.imul(h ^ TAG_OBJECT_END, FNV_PRIME);
}

const KIND_GENERIC = 0;
const KIND_IDENTITY = 1;
const KIND_MARKER = 2;
const KIND_MOVEMENT_STATE = 3;
const KIND_MOVEMENT_PHYSICS = 4;
const KIND_GAME_DATA_REF = 5;
const KIND_ANIMATION_REF = 6;
const KIND_STAT = 7;
const KIND_PRIMITIVE = 8;
const KIND_FIXED_PRIMITIVES = 9;

function isPrimitiveCodec(codec: t.Any): boolean {
    if (codec === t.string || codec === t.number || codec === t.boolean
        || codec === t.null || codec === t.undefined
        || codec instanceof t.LiteralType || codec instanceof t.KeyofType) {
        return true;
    }
    if (codec instanceof t.UnionType) {
        const types = codec.types as t.Any[];
        for (let i = 0; i < types.length; i++) {
            if (!isPrimitiveCodec(types[i]!)) {
                return false;
            }
        }
        return true;
    }
    return false;
}

/**
 * Extracts sorted property names for a flat object codec whose properties are
 * all primitive codecs (no nested objects/arrays). Returns undefined if not a
 * flat primitive record codec.
 */
function extractPrimitiveRecordKeys(codec: t.Any): string[] | undefined {
    const keySet = new Set<string>();
    const collect = (c: t.Any): boolean => {
        if (c instanceof t.InterfaceType || c instanceof t.PartialType) {
            const props = c.props as Record<string, t.Any>;
            for (const k in props) {
                if (!hasOwn.call(props, k)) continue;
                if (!isPrimitiveCodec(props[k]!)) return false;
                keySet.add(k);
            }
            return true;
        }
        if (c instanceof t.ExactType || c instanceof t.ReadonlyType) {
            return collect(c.type as t.Any);
        }
        if (c instanceof t.IntersectionType) {
            const types = c.types as t.Any[];
            for (let i = 0; i < types.length; i++) {
                if (!collect(types[i]!)) return false;
            }
            return true;
        }
        return false;
    };
    if (!collect(codec) || keySet.size === 0) {
        return undefined;
    }
    const keys = [...keySet];
    sortKeysInPlace(keys);
    return keys;
}

function hashFixedPrimitives(
    h: number,
    record: Record<string, unknown>,
    keys: readonly string[],
): number {
    h = Math.imul(h ^ TAG_OBJECT, FNV_PRIME);
    for (let i = 0; i < keys.length; i++) {
        const key = keys[i]!;
        const prop = record[key];
        if (prop === undefined) {
            continue;
        }
        h = mixString(h, key);
        if (prop === null) {
            h = Math.imul(h ^ TAG_NULL, FNV_PRIME);
        } else {
            const type = typeof prop;
            if (type === 'string') {
                h = Math.imul(h ^ TAG_STRING, FNV_PRIME);
                h = mixString(h, prop as string);
            } else if (type === 'number') {
                h = hashNumber(h, prop as number);
            } else if (type === 'boolean') {
                h = Math.imul(h ^ (prop ? TAG_BOOL_TRUE : TAG_BOOL_FALSE), FNV_PRIME);
            } else {
                h = hashValue(h, prop, 1);
            }
        }
    }
    return Math.imul(h ^ TAG_OBJECT_END, FNV_PRIME);
}

interface StatLike {
    readonly current: number;
    readonly max: number;
    readonly min: number;
    readonly recharge: number;
}

function hashStat(h: number, s: StatLike): number {
    // Keys in exact UTF-16 code-unit order: 'current' < 'max' < 'min' < 'recharge'
    h = Math.imul(h ^ TAG_OBJECT, FNV_PRIME);
    h = mixString(h, 'current');
    h = hashNumber(h, s.current);
    h = mixString(h, 'max');
    h = hashNumber(h, s.max);
    h = mixString(h, 'min');
    h = hashNumber(h, s.min);
    h = mixString(h, 'recharge');
    h = hashNumber(h, s.recharge);
    return Math.imul(h ^ TAG_OBJECT_END, FNV_PRIME);
}

function hashGameDataRef(h: number, id: string): number {
    h = Math.imul(h ^ TAG_OBJECT, FNV_PRIME);
    h = mixString(h, 'id');
    h = Math.imul(h ^ TAG_STRING, FNV_PRIME);
    h = mixString(h, id);
    return Math.imul(h ^ TAG_OBJECT_END, FNV_PRIME);
}

function hashAnimationRef(h: number, ref: { owner: string, id: string }): number {
    // Keys in exact UTF-16 code-unit order: 'id' < 'owner'
    h = Math.imul(h ^ TAG_OBJECT, FNV_PRIME);
    h = mixString(h, 'id');
    h = Math.imul(h ^ TAG_STRING, FNV_PRIME);
    h = mixString(h, ref.id);
    h = mixString(h, 'owner');
    h = Math.imul(h ^ TAG_STRING, FNV_PRIME);
    h = mixString(h, ref.owner);
    return Math.imul(h ^ TAG_OBJECT_END, FNV_PRIME);
}

/**
 * True when `codec.encode(x)` produces an object/value with the exact same
 * own enumerable string-keyed properties and values as `x`, allowing
 * `hashWorld` to hash `x` directly without allocating intermediate encoded
 * objects (e.g. io-ts `t.intersection` wraps identity sub-codecs in
 * `Object.assign({}, ...)`).
 */
function isEffectivelyIdentity(codec: t.Any): boolean {
    if (codec.encode === t.identity) {
        return true;
    }
    if (codec instanceof t.IntersectionType) {
        const types = codec.types as t.Any[];
        for (let i = 0; i < types.length; i++) {
            if (!isEffectivelyIdentity(types[i]!)) {
                return false;
            }
        }
        return true;
    }
    if (codec instanceof t.InterfaceType || codec instanceof t.PartialType) {
        const props = codec.props as Record<string, t.Any>;
        for (const key in props) {
            if (hasOwn.call(props, key) && !isEffectivelyIdentity(props[key]!)) {
                return false;
            }
        }
        return true;
    }
    if (codec instanceof t.ExactType || codec instanceof t.ReadonlyType) {
        return isEffectivelyIdentity(codec.type as t.Any);
    }
    if (codec instanceof t.UnionType) {
        const types = codec.types as t.Any[];
        for (let i = 0; i < types.length; i++) {
            if (!isEffectivelyIdentity(types[i]!)) {
                return false;
            }
        }
        return true;
    }
    return false;
}

interface ComponentHashMeta {
    readonly component: UnknownComponent;
    readonly name: string;
    readonly rank: number;
    readonly codec: t.Type<any, any, any>;
    readonly kind: number;
    readonly fixedKeys?: readonly string[];
}

interface HashArchetype {
    readonly w0: number;
    readonly w1: number;
    readonly w2: number;
    readonly w3: number;
    readonly extra: readonly number[] | undefined;
    readonly metas: readonly ComponentHashMeta[];
}

interface SerializerHashIndex {
    readonly size: number;
    readonly byComponent: Map<UnknownComponent, ComponentHashMeta>;
    readonly archetypes: HashArchetype[];
}

const serializerHashIndices = new WeakMap<Serializer, SerializerHashIndex>();

function getSerializerHashIndex(serializer: Serializer): SerializerHashIndex {
    const compTypes = serializer.componentTypes;
    const size = compTypes.size;
    const existing = serializerHashIndices.get(serializer);
    if (existing !== undefined && existing.size === size) {
        return existing;
    }
    const entries: [UnknownComponent, t.Type<any, any, any>][] = [...compTypes];
    entries.sort((a, b) => a[0].name < b[0].name ? -1 : a[0].name > b[0].name ? 1 : 0);
    const byComponent = new Map<UnknownComponent, ComponentHashMeta>();
    for (let i = 0; i < entries.length; i++) {
        const [component, codec] = entries[i]!;
        let kind = KIND_GENERIC;
        let fixedKeys: string[] | undefined;
        if (codec === markerType) {
            kind = KIND_MARKER;
        } else if (codec === t.number || codec === t.string || codec === t.boolean) {
            kind = KIND_PRIMITIVE;
        } else if (codec instanceof WireShapedType && codec.wireShape.name === 'GameDataRef') {
            kind = KIND_GAME_DATA_REF;
        } else if (codec instanceof WireShapedType && codec.name === 'AnimationRef') {
            kind = KIND_ANIMATION_REF;
        } else if (codec.name === 'Stat') {
            kind = KIND_STAT;
        } else if (isEffectivelyIdentity(codec)) {
            if (component === (MovementStateComponent as UnknownComponent)) {
                kind = KIND_MOVEMENT_STATE;
            } else if (component === (MovementPhysicsComponent as UnknownComponent)) {
                kind = KIND_MOVEMENT_PHYSICS;
            } else {
                fixedKeys = extractPrimitiveRecordKeys(codec);
                kind = fixedKeys !== undefined ? KIND_FIXED_PRIMITIVES : KIND_IDENTITY;
            }
        }
        byComponent.set(component, {
            component,
            name: component.name,
            rank: i,
            codec,
            kind,
            fixedKeys,
        });
    }
    const index: SerializerHashIndex = { size, byComponent, archetypes: [] };
    serializerHashIndices.set(serializer, index);
    return index;
}

function getArchetypeMetas(
    hashIndex: SerializerHashIndex,
    bits: readonly number[],
    comps: ReadonlyMap<UnknownComponent, unknown>,
): readonly ComponentHashMeta[] {
    let effLen = bits.length;
    while (effLen > 0 && bits[effLen - 1] === 0) {
        effLen--;
    }
    const w0 = effLen > 0 ? bits[0]! : 0;
    const w1 = effLen > 1 ? bits[1]! : 0;
    const w2 = effLen > 2 ? bits[2]! : 0;
    const w3 = effLen > 3 ? bits[3]! : 0;
    const hasExtra = effLen > 4;

    const archetypes = hashIndex.archetypes;
    const aLen = archetypes.length;
    for (let i = 0; i < aLen; i++) {
        const a = archetypes[i]!;
        if (a.w0 === w0 && a.w1 === w1 && a.w2 === w2 && a.w3 === w3) {
            if (!hasExtra && a.extra === undefined) {
                return a.metas;
            }
            if (hasExtra && a.extra !== undefined && a.extra.length === effLen - 4) {
                let match = true;
                for (let j = 4; j < effLen; j++) {
                    if (a.extra[j - 4] !== bits[j]) {
                        match = false;
                        break;
                    }
                }
                if (match) {
                    return a.metas;
                }
            }
        }
    }

    const byComponent = hashIndex.byComponent;
    const metas: ComponentHashMeta[] = [];
    for (const component of comps.keys()) {
        const meta = byComponent.get(component);
        if (meta === undefined) {
            continue;
        }
        const rank = meta.rank;
        let pos = metas.length;
        metas.push(meta);
        while (pos > 0 && metas[pos - 1]!.rank > rank) {
            metas[pos] = metas[pos - 1]!;
            pos--;
        }
        metas[pos] = meta;
    }
    const extra = hasExtra ? bits.slice(4, effLen) : undefined;
    archetypes.push({ w0, w1, w2, w3, extra, metas });
    return metas;
}

export interface WorldHash {
    /** Combined hash of all entities. */
    hash: string;
    /** Per-entity hashes, for diagnosing which entity diverged. */
    entities: Map<string, string>;
}

/**
 * Hashes the serializable state of a world: every entity's
 * serializer-registered components, in a canonical order that does not
 * depend on entity or component insertion order. Two worlds that have
 * simulated the same inputs deterministically hash identically.
 *
 * Entities only: resources (time, RNG state, id counters) are not part
 * of this hash, and neither is entity insertion order. Comparisons of
 * SIMULATION state between peers use hashSimulation below, which
 * combines this hash with an explicit list of deterministic resources.
 */
export function hashWorld(world: World,
    excludeComponents?: ReadonlySet<string>): WorldHash {
    const serializer = world.resources.get(SerializerResource);
    if (!serializer) {
        throw new Error('Expected a serializer resource to hash the world');
    }

    const hashIndex = getSerializerHashIndex(serializer);
    const byComponent = hashIndex.byComponent;
    const entities = new Map<string, string>();
    const entityCount = world.entities.size;
    const uuids = new Array<string>(entityCount);
    let uIdx = 0;
    for (const uuid of world.entities.keys()) {
        uuids[uIdx++] = uuid;
    }
    uuids.sort();

    // Scratch arrays reused when excludeComponents is provided.
    const scratchMetas: ComponentHashMeta[] = [];

    let combined = FNV_OFFSET;
    for (let u = 0; u < entityCount; u++) {
        const uuid = uuids[u]!;
        const entity = world.entities.get(uuid)!;
        const comps = entity.components;

        let metas: readonly ComponentHashMeta[];
        if (excludeComponents === undefined) {
            metas = getArchetypeMetas(hashIndex, entity.componentsBinSet.bits, comps);
        } else {
            scratchMetas.length = 0;
            for (const component of comps.keys()) {
                const meta = byComponent.get(component);
                if (meta === undefined || excludeComponents.has(meta.name)) {
                    continue;
                }
                const rank = meta.rank;
                let pos = scratchMetas.length;
                scratchMetas.push(meta);
                while (pos > 0 && scratchMetas[pos - 1]!.rank > rank) {
                    scratchMetas[pos] = scratchMetas[pos - 1]!;
                    pos--;
                }
                scratchMetas[pos] = meta;
            }
            metas = scratchMetas;
        }

        let h = FNV_OFFSET;
        if (entity.name !== undefined) {
            h = Math.imul(h ^ 0x10, FNV_PRIME);
            h = mixString(h, entity.name);
        } else {
            h = Math.imul(h ^ 0x11, FNV_PRIME);
        }
        const count = metas.length;
        h = mixUint32(h, count);
        for (let i = 0; i < count; i++) {
            const meta = metas[i]!;
            const data = comps.get(meta.component);
            h = mixString(h, meta.name);
            const kind = meta.kind;
            if (kind === KIND_FIXED_PRIMITIVES) {
                const raw = typeof data === 'object' && data !== null && isDraft(data)
                    ? current(data) : data;
                h = hashFixedPrimitives(h, raw as Record<string, unknown>, meta.fixedKeys!);
            } else if (kind === KIND_PRIMITIVE) {
                if (typeof data === 'number') {
                    h = hashNumber(h, data);
                } else if (typeof data === 'string') {
                    h = Math.imul(h ^ TAG_STRING, FNV_PRIME);
                    h = mixString(h, data);
                } else if (typeof data === 'boolean') {
                    h = Math.imul(h ^ (data ? TAG_BOOL_TRUE : TAG_BOOL_FALSE), FNV_PRIME);
                } else {
                    h = hashValue(h, data, 0);
                }
            } else if (kind === KIND_MOVEMENT_STATE) {
                const raw = typeof data === 'object' && data !== null && isDraft(data)
                    ? current(data) : data;
                h = hashMovementState(h, raw as MovementState);
            } else if (kind === KIND_MOVEMENT_PHYSICS) {
                const raw = typeof data === 'object' && data !== null && isDraft(data)
                    ? current(data) : data;
                h = hashMovementPhysics(h, raw as MovementPhysics);
            } else if (kind === KIND_GAME_DATA_REF) {
                h = hashGameDataRef(h, (data as { id: string }).id);
            } else if (kind === KIND_ANIMATION_REF) {
                const ref = meta.codec.encode(data) as { owner: string, id: string };
                h = hashAnimationRef(h, ref);
            } else if (kind === KIND_STAT) {
                const raw = typeof data === 'object' && data !== null && isDraft(data)
                    ? current(data) : data;
                h = hashStat(h, raw as StatLike);
            } else if (kind === KIND_MARKER) {
                h = Math.imul(h ^ TAG_NULL, FNV_PRIME);
            } else if (kind === KIND_IDENTITY) {
                const raw = typeof data === 'object' && data !== null && isDraft(data)
                    ? current(data) : data;
                h = hashValue(h, raw, 0);
            } else {
                const raw = typeof data === 'object' && data !== null && isDraft(data)
                    ? current(data) : data;
                h = hashValue(h, meta.codec.encode(raw), 0);
            }
        }

        const entityHashNum = h >>> 0;
        const entityHash = entityHashNum.toString(16).padStart(8, '0');
        entities.set(uuid, entityHash);
        combined = mixString(combined, uuid);
        combined = mixUint32(combined, entityHashNum);
    }
    return { hash: (combined >>> 0).toString(16).padStart(8, '0'), entities };
}

/**
 * Describes how two world hashes differ: which entities are missing
 * from one side or have different state. Empty if they match.
 */
export function diffWorldHashes(a: WorldHash, b: WorldHash): string[] {
    const differences: string[] = [];
    for (const [uuid, hash] of a.entities) {
        const other = b.entities.get(uuid);
        if (other === undefined) {
            differences.push(`${uuid}: only in first world`);
        } else if (other !== hash) {
            differences.push(`${uuid}: state differs (${hash} vs ${other})`);
        }
    }
    for (const uuid of b.entities.keys()) {
        if (!a.entities.has(uuid)) {
            differences.push(`${uuid}: only in second world`);
        }
    }
    return differences;
}

/**
 * A world resource the simulation digest covers (hashSimulation). `read`
 * returns the resource's state in a plain, JSON-like form, or undefined
 * when the world does not hold the resource. It must return the SAME
 * representation for a live world and for one restored from a snapshot
 * of it, so the natural choice is the rollback snapshot's own `save`.
 */
export interface DigestResource {
    readonly name: string;
    read(world: World): unknown;
}

export interface SimulationHash extends WorldHash {
    /**
     * The simulation digest: the entity hash combined with every listed
     * resource's hash, in list order. Peers compare this one.
     */
    hash: string;
    /** hashWorld's entities-only hash, for telling the two apart. */
    entityHash: string;
    /** Per-resource hashes, in list order, for diagnosing which diverged. */
    resources: Map<string, string>;
}

/**
 * The SIMULATION digest of a world: hashWorld's order-independent entity
 * hash combined with an explicit, ordered list of deterministic resources
 * (the caller's list says which; nothing is picked up implicitly). A
 * divergence in, say, the RNG state shows here at the next digest rather
 * than only once a random draw reaches an entity.
 */
export function hashSimulation(world: World,
    resources: readonly DigestResource[],
    excludeComponents?: ReadonlySet<string>): SimulationHash {
    const entityHashed = hashWorld(world, excludeComponents);
    const resourceHashes = new Map<string, string>();
    let combined = FNV_OFFSET;
    combined = mixUint32(combined, parseInt(entityHashed.hash, 16));
    for (const resource of resources) {
        let h = FNV_OFFSET;
        h = mixString(h, resource.name);
        h = hashValue(h, resource.read(world), 0);
        const resourceHash = h >>> 0;
        resourceHashes.set(resource.name,
            resourceHash.toString(16).padStart(8, '0'));
        combined = mixString(combined, resource.name);
        combined = mixUint32(combined, resourceHash);
    }
    return {
        hash: (combined >>> 0).toString(16).padStart(8, '0'),
        entityHash: entityHashed.hash,
        entities: entityHashed.entities,
        resources: resourceHashes,
    };
}

/**
 * Describes how two simulation digests differ: each resource whose state
 * differs (or that only one side lists), then diffWorldHashes' entity
 * differences. Empty if they match.
 */
export function diffSimulationHashes(a: SimulationHash,
    b: SimulationHash): string[] {
    const differences: string[] = [];
    for (const [name, hash] of a.resources) {
        const other = b.resources.get(name);
        if (other === undefined) {
            differences.push(`resource ${name}: only in first world`);
        } else if (other !== hash) {
            differences.push(`resource ${name}: state differs (${hash} vs ${other})`);
        }
    }
    for (const name of b.resources.keys()) {
        if (!a.resources.has(name)) {
            differences.push(`resource ${name}: only in second world`);
        }
    }
    differences.push(...diffWorldHashes(a, b));
    return differences;
}
