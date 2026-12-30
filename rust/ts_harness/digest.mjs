// The whole-state digest on the TS side of the parity harness.
//
// The oracle is nova `hashSimulationState` (simulation_digest.ts), i.e.
// nova_ecs `hashSimulation` over SIMULATION_DIGEST_RESOURCES with
// PEER_LOCAL_COMPONENTS excluded. `digestLine` calls it as is.
//
// For diagnosis this module also re-derives, per entity and component, the
// exact sequence of mixing operations hashWorld performs (a TOKEN stream,
// see below), and checks that hashing those tokens gives the real digest
// bit for bit. Rust (`sim::digest`) emits the same token stream, so a
// mismatch can be narrowed to the component and value that differ
// (`nova_sim digest-tokens`, `compare_digests.mjs --tokens`).
//
// Token stream, one JSON array per op (mirrors world_hash.ts hashValue):
//   ["o"] object begin    ["k", key] key    ["e"] object end
//   ["n", hex16] number (f64 bits)          ["nan"] NaN
//   ["s", str] string     ["t"] true  ["f"] false  ["null"]  ["u"] undefined
//   ["a", len] array begin (elements follow, no end tag)
import './own_checkout.mjs';
import { createRequire } from 'node:module';
import * as t from 'io-ts';
import { hashSimulationState } from 'nova/dist/src/nova_plugin/simulation_digest.js';
import { PEER_LOCAL_COMPONENTS } from 'nova/dist/src/nova_plugin/player/ship_control.js';
import { SIMULATION_DIGEST_RESOURCES } from 'nova/dist/src/nova_plugin/snapshot_policies.js';
import { markerType, SerializerResource, WireShapedType } from 'nova_ecs/plugins/serializer_plugin';
import { MovementPhysicsComponent, MovementStateComponent } from 'nova_ecs/plugins/movement_plugin';
import { Vector, Angle } from 'nova_ecs/datatypes/vector';

// immer as nova_ecs resolves it (drafts are recognised by a global symbol,
// so either copy in the tree would do).
const require_ = createRequire(new URL('../../packages/nova_ecs/package.json', import.meta.url));
const { current, isDraft } = await import(require_.resolve('immer'));

const F64 = new Float64Array(1);
const U64 = new BigUint64Array(F64.buffer);
const hex = x => { F64[0] = x; return U64[0].toString(16).padStart(16, '0'); };
const h8 = n => (n >>> 0).toString(16).padStart(8, '0');

/** The real TS digest of `world`, in the harness's line format. */
export function digestOf(world) {
    const d = hashSimulationState(world);
    return {
        hash: d.hash,
        entityHash: d.entityHash,
        resources: Object.fromEntries(d.resources),
        entities: Object.fromEntries(d.entities),
    };
}

/** Digest checkpoints: genesis, every DIGEST_EVERY ticks, and the last
 * tick (sim::digest::is_checkpoint must agree). */
export const DIGEST_EVERY = 60;
export const isCheckpoint = (tick, last, every = DIGEST_EVERY) => tick % every === 0 || tick === last;
/** `--digest-every N` from argv (the harness scripts' override). */
export const digestEveryArg = () => {
    const i = process.argv.indexOf('--digest-every');
    return i < 0 ? DIGEST_EVERY : Number(process.argv[i + 1]);
};

/** The harness's digest line: the real TS digest, plus `comps`, every
 * hashed component name with the first (sorted) uuid carrying it, so the
 * comparator can refuse a component the Rust digest cannot encode. */
export function digestLine(world, tick) {
    return { tick, ...digestOf(world), comps: hashedComponents(world) };
}

export function hashedComponents(world, exclude = PEER_LOCAL_COMPONENTS) {
    const kinds = componentKinds(world);
    const comps = {};
    for (const uuid of [...world.entities.keys()].sort()) {
        for (const component of world.entities.get(uuid).components.keys()) {
            const meta = kinds.get(component);
            if (meta && !exclude.has(meta.name) && !(meta.name in comps)) comps[meta.name] = uuid;
        }
    }
    return comps;
}

// ------------------------------------------------------------ tokens

/** (Every NaN alike: what its bits are, the processor says.) */
const numTok = v => v !== v ? ['nan'] : ['n', hex(v)];
function tokValue(out, value) {
    if (value === null) { out.push(['null']); return; }
    switch (typeof value) {
        case 'number': out.push(value !== value ? ['nan'] : ['n', hex(value)]); return;
        case 'string': out.push(['s', value]); return;
        case 'boolean': out.push([value ? 't' : 'f']); return;
        case 'undefined': out.push(['u']); return;
        case 'bigint': throw new Error('bigint in digest input');
        case 'object': break;
        default: return; // functions/symbols: hashValue mixes nothing
    }
    if (value instanceof Vector) {
        out.push(['o'], ['k', 'x'], numTok(value.x), ['k', 'y'], numTok(value.y), ['e']);
        return;
    }
    if (value instanceof Angle) {
        out.push(['o'], ['k', 'angle'], numTok(value.angle), ['e']);
        return;
    }
    if (Array.isArray(value)) {
        out.push(['a', value.length]);
        for (const v of value) tokValue(out, v);
        return;
    }
    const plain = Object.getPrototypeOf(value) === Object.prototype;
    const keys = [];
    for (const k in value) {
        if (!plain && !Object.prototype.hasOwnProperty.call(value, k)) continue;
        keys.push(k);
    }
    keys.sort((a, b) => a < b ? -1 : a > b ? 1 : 0);
    out.push(['o']);
    for (const k of keys) {
        if (value[k] === undefined) continue;
        out.push(['k', k]);
        tokValue(out, value[k]);
    }
    out.push(['e']);
}

function isPrimitiveCodec(c) {
    if (c === t.string || c === t.number || c === t.boolean || c === t.null || c === t.undefined
        || c instanceof t.LiteralType || c instanceof t.KeyofType) return true;
    return c instanceof t.UnionType && c.types.every(isPrimitiveCodec);
}

function primitiveRecordKeys(codec) {
    const keys = new Set();
    const collect = c => {
        if (c instanceof t.InterfaceType || c instanceof t.PartialType) {
            for (const k of Object.keys(c.props)) {
                if (!isPrimitiveCodec(c.props[k])) return false;
                keys.add(k);
            }
            return true;
        }
        if (c instanceof t.ExactType || c instanceof t.ReadonlyType) return collect(c.type);
        if (c instanceof t.IntersectionType) return c.types.every(collect);
        return false;
    };
    if (!collect(codec) || keys.size === 0) return undefined;
    return [...keys].sort((a, b) => a < b ? -1 : a > b ? 1 : 0);
}

function isIdentity(c) {
    if (c.encode === t.identity) return true;
    if (c instanceof t.IntersectionType || c instanceof t.UnionType) return c.types.every(isIdentity);
    if (c instanceof t.InterfaceType || c instanceof t.PartialType) return Object.values(c.props).every(isIdentity);
    if (c instanceof t.ExactType || c instanceof t.ReadonlyType) return isIdentity(c.type);
    return false;
}

/** How hashWorld treats each serializer-registered component
 * (world_hash.ts getSerializerHashIndex), by name. */
export function componentKinds(world) {
    const serializer = world.resources.get(SerializerResource);
    const out = new Map();
    for (const [component, codec] of serializer.componentTypes) {
        let kind = 'generic', fixedKeys;
        if (codec === markerType) kind = 'marker';
        else if (codec === t.number || codec === t.string || codec === t.boolean) kind = 'primitive';
        else if (codec instanceof WireShapedType && codec.wireShape.name === 'GameDataRef') kind = 'gameDataRef';
        else if (codec instanceof WireShapedType && codec.name === 'AnimationRef') kind = 'animationRef';
        else if (codec.name === 'Stat') kind = 'stat';
        else if (isIdentity(codec)) {
            if (component === MovementStateComponent) kind = 'movementState';
            else if (component === MovementPhysicsComponent) kind = 'movementPhysics';
            else {
                fixedKeys = primitiveRecordKeys(codec);
                kind = fixedKeys ? 'fixedPrimitives' : 'identity';
            }
        }
        out.set(component, { name: component.name, codec, kind, fixedKeys });
    }
    return out;
}

const raw = d => (typeof d === 'object' && d !== null && isDraft(d)) ? current(d) : d;

function tokComponent(out, meta, data) {
    switch (meta.kind) {
        case 'marker': out.push(['null']); return;
        case 'gameDataRef': out.push(['o'], ['k', 'id'], ['s', data.id], ['e']); return;
        case 'animationRef': {
            const r = meta.codec.encode(data);
            out.push(['o'], ['k', 'id'], ['s', r.id], ['k', 'owner'], ['s', r.owner], ['e']);
            return;
        }
        case 'stat': {
            const s = raw(data);
            out.push(['o']);
            for (const k of ['current', 'max', 'min', 'recharge']) out.push(['k', k], numTok(s[k]));
            out.push(['e']);
            return;
        }
        case 'movementState': {
            const ms = raw(data);
            out.push(['o'], ['k', 'accelerating'], numTok(ms.accelerating));
            out.push(['k', 'position']); tokValue(out, ms.position);
            out.push(['k', 'rotation']); tokValue(out, ms.rotation);
            if (ms.targetSpeed !== undefined) out.push(['k', 'targetSpeed'], numTok(ms.targetSpeed));
            if (ms.teleportCount !== undefined) out.push(['k', 'teleportCount'], numTok(ms.teleportCount));
            out.push(['k', 'turnBack'], [ms.turnBack ? 't' : 'f']);
            if (ms.turnTo !== undefined) { out.push(['k', 'turnTo']); tokValue(out, ms.turnTo); }
            out.push(['k', 'turning'], numTok(ms.turning));
            out.push(['k', 'velocity']); tokValue(out, ms.velocity);
            out.push(['e']);
            return;
        }
        case 'movementPhysics': {
            const mp = raw(data);
            out.push(['o']);
            for (const k of ['acceleration', 'maxVelocity', 'movementType', 'turnRate']) out.push(['k', k], numTok(mp[k]));
            out.push(['e']);
            return;
        }
        case 'fixedPrimitives': {
            const r = raw(data);
            out.push(['o']);
            for (const k of meta.fixedKeys) {
                if (r[k] === undefined) continue;
                out.push(['k', k]);
                tokValue(out, r[k]);
            }
            out.push(['e']);
            return;
        }
        case 'primitive':
        case 'identity': tokValue(out, raw(data)); return;
        default: tokValue(out, meta.codec.encode(raw(data)));
    }
}

/** Per entity (in hashWorld's sorted-uuid order) and per resource, the
 * token stream hashWorld / hashSimulation mixes. */
export function digestTokens(world, exclude = PEER_LOCAL_COMPONENTS) {
    const kinds = componentKinds(world);
    const uuids = [...world.entities.keys()].sort();
    const entities = [];
    for (const uuid of uuids) {
        const entity = world.entities.get(uuid);
        const comps = [];
        for (const [component, data] of entity.components) {
            const meta = kinds.get(component);
            if (!meta || exclude.has(meta.name)) continue;
            const tokens = [];
            tokComponent(tokens, meta, data);
            comps.push({ name: meta.name, kind: meta.kind, tokens });
        }
        // hashWorld orders components by name rank (default sort of names).
        comps.sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
        entities.push({ uuid, name: entity.name, comps });
    }
    const resources = SIMULATION_DIGEST_RESOURCES.map(r => {
        const tokens = [];
        tokValue(tokens, r.read(world));
        return { name: r.name, tokens };
    });
    return { entities, resources };
}

// ------------------------------------------------------- token hashing

const FNV_OFFSET = 0x811c9dc5, FNV_PRIME = 0x01000193;
const TAG = { null: 1, u: 2, f: 3, t: 4, n: 5, nan: 6, s: 7, a: 8, o: 9, e: 10 };
const mix = (h, b) => Math.imul(h ^ b, FNV_PRIME);
const mixU32 = (h, u) => mix(mix(mix(mix(h, u & 0xff), (u >>> 8) & 0xff), (u >>> 16) & 0xff), u >>> 24);
const mixStr = (h, s) => { h = mixU32(h, s.length); for (let i = 0; i < s.length; i++) h = mix(h, s.charCodeAt(i)); return h; };

export function hashTokens(h, tokens) {
    for (const tok of tokens) {
        switch (tok[0]) {
            case 'k': h = mixStr(h, tok[1]); break;
            case 's': h = mixStr(mix(h, TAG.s), tok[1]); break;
            case 'a': h = mixU32(mix(h, TAG.a), tok[1]); break;
            case 'n': {
                h = mix(h, TAG.n);
                const bits = BigInt('0x' + tok[1]);
                for (let i = 0n; i < 64n; i += 8n) h = mix(h, Number((bits >> i) & 0xffn));
                break;
            }
            default: h = mix(h, TAG[tok[0]]);
        }
    }
    return h;
}

/** hashSimulation recomputed from a token dump (the same line format as
 * digestOf). */
export function digestFromTokens({ entities, resources }) {
    const out = { entities: {}, resources: {} };
    let combined = FNV_OFFSET;
    for (const e of entities) {
        let h = FNV_OFFSET;
        h = e.name !== undefined && e.name !== null ? mixStr(mix(h, 0x10), e.name) : mix(h, 0x11);
        h = mixU32(h, e.comps.length);
        for (const c of e.comps) h = hashTokens(mixStr(h, c.name), c.tokens);
        out.entities[e.uuid] = h8(h);
        combined = mixU32(mixStr(combined, e.uuid), h >>> 0);
    }
    out.entityHash = h8(combined);
    let sim = mixU32(FNV_OFFSET, combined >>> 0);
    for (const r of resources) {
        const h = hashTokens(mixStr(FNV_OFFSET, r.name), r.tokens);
        out.resources[r.name] = h8(h);
        sim = mixU32(mixStr(sim, r.name), h >>> 0);
    }
    out.hash = h8(sim);
    return out;
}

/** Throws unless the token re-derivation reproduces the real digest. */
export function checkTokens(world) {
    const real = digestOf(world);
    const mine = digestFromTokens(digestTokens(world));
    if (real.hash !== mine.hash || JSON.stringify(real.entities) !== JSON.stringify(mine.entities)) {
        throw new Error(`token re-derivation disagrees with hashSimulationState: ${real.hash} vs ${mine.hash}`);
    }
}
