#!/usr/bin/env node
// What TS's decoder takes of each component (its io-ts codec, taken apart), as the engine reads it (sim::wire):
//   node rust/ts_harness/wire_shapes.mjs            writes crates/sim/src/wire_shapes.json
//   node rust/ts_harness/wire_shapes.mjs --check    exit 1 if that is not what TS has now
//   node rust/ts_harness/wire_shapes.mjs --try <nova_sim> [seed]   thousands of entities, broken in every way: both must
//                                                   take the same of them, and make the same of each
//
// (What refers to another table than the shïps' is no ship's: the engine reads whether it is there, and refuses it by its name.)
//
// A shape: "string" "number" "boolean" "null" "undefined" "unknown" "marker" "position" "vector" "angle" "stat" |
//   {is: literal} {of: [names]} {has: {props}} {may: {props}} {only: shape} {all: [shapes]} {any: [shapes]} {list: shape}
//   {row: [shapes]} {map: [key, value]} {set: shape} {record: [key, value]} {data: "table" or "table type"} {animation: true}
import './own_checkout.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { buildSceneWorld, componentsOf, readJson, RUST_DIR } from './scene_world.mjs';
import { componentKinds } from './digest.mjs';
import { animationRef } from 'nova/dist/src/nova_plugin/core/game_data_ref.js';
import { SerializerResource } from 'nova_ecs/plugins/serializer_plugin';

const FILE = path.join(RUST_DIR, 'crates/sim/src/wire_shapes.json');
const PLAIN = { StringType: 'string', NumberType: 'number', BooleanType: 'boolean', NullType: 'null', UndefinedType: 'undefined', UnknownType: 'unknown' };
/** Those that are a function each: known by name, and by what they were when this was written. */
const OWN = { Position: 'position', Vector: 'vector', Angle: 'angle', Stat: 'stat', marker: 'marker' };
const DATA = { ShipDataRef: 'Ship', PlanetDataRef: 'Planet', ProjectileDataRef: 'Weapon ProjectileWeaponData', BeamDataRef: 'Weapon BeamWeaponData' };

function shapeOf(c, at) {
    const all = o => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, shapeOf(v, `${at}.${k}`)]));
    switch (c._tag) {
        case 'StringType': case 'NumberType': case 'BooleanType': case 'NullType': case 'UndefinedType': case 'UnknownType': return PLAIN[c._tag];
        case 'LiteralType': return { is: c.value };
        case 'KeyofType': return { of: Object.keys(c.keys) };
        case 'InterfaceType': return { has: all(c.props) };
        case 'PartialType': return { may: all(c.props) };
        case 'ExactType': return { only: shapeOf(c.type, at) };
        case 'ReadonlyType': return shapeOf(c.type, at);
        case 'IntersectionType': return { all: c.types.map(t => shapeOf(t, at)) };
        case 'UnionType': return { any: c.types.map(t => shapeOf(t, at)) };
        case 'ArrayType': case 'ReadonlyArrayType': return { list: shapeOf(c.type, `${at}[]`) };
        case 'TupleType': return { row: c.types.map((t, i) => shapeOf(t, `${at}[${i}]`)) };
        case 'NovaMapType': return { map: [shapeOf(c.domain, at), shapeOf(c.codomain, `${at}[]`)] };
        case 'NovaSetType': return { set: shapeOf(c.type, `${at}[]`) };
        case 'DictionaryType': return { record: [shapeOf(c.domain, at), shapeOf(c.codomain, `${at}[]`)] };
        case 'OpenEnumType': return 'string';
        case 'WireShapedType':
            if (c.name === 'AnimationRef') return { animation: true };
            if (DATA[c.name]) return { data: DATA[c.name] };
            break;
        case undefined: if (OWN[c.name]) return OWN[c.name];
    }
    throw new Error(`${at}: a codec that is not known here: ${c._tag} ${c.name}`);
}

const { world, gameData } = await buildSceneWorld(readJson(path.join(RUST_DIR, 'scenes/arrive_fleet.json')));
const shapes = Object.fromEntries([...componentKinds(world).values()].map(k => [k.name, shapeOf(k.codec, k.name)]).sort((a, b) => a[0] < b[0] ? -1 : 1));
const text = `{\n${Object.entries(shapes).map(([k, v]) => `${JSON.stringify(k)}: ${JSON.stringify(v)}`).join(',\n')}\n}\n`;
if (process.argv[2] === '--check') {
    const same = fs.readFileSync(FILE, 'utf8') === text;
    console.log(same ? `WIRE SHAPES OK (${Object.keys(shapes).length} components)` : 'WIRE SHAPES DIFFER from what TS has: node rust/ts_harness/wire_shapes.mjs, and look at the difference');
    process.exit(same ? 0 : 1);
}
if (process.argv[2] === '--try') {
    const { makeBundle, bundleText } = await import('./scene_world.mjs'), { stageRecords } = await import('./player_scene.mjs');
    const nova = path.resolve(process.argv[3]), out = fs.mkdtempSync(path.join(process.env.TMPDIR ?? '/tmp', 'wire-'));
    let seed = Number(process.argv[4] ?? 1);
    const below = n => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return Math.floor(seed / 2 ** 32 * n); };
    const scene = readJson(path.join(RUST_DIR, 'scenes/arrive_fleet.json')), good = [];
    for (const name of ['arrive_fleet', 'arrive_past', 'arrive_hit']) {
        const to = path.join(out, `${name}.json`);
        const r = spawnSync(process.execPath, [path.join(import.meta.dirname, 'record_inputs.mjs'), path.join(RUST_DIR, `scenes/${name}.json`), to], { encoding: 'utf8' });
        if (r.status) throw new Error(r.stderr.slice(-400));
        good.push(...readJson(to).records.flatMap(r => r.inputs).filter(i => i.kind === 'addEntity').map(i => i.entity));
    }
    await stageRecords(world, { records: [{ inputs: good.map((entity, k) => ({ kind: 'addEntity', uuid: `e${k}`, entity })) }] });
    for (const type of ['Planet', 'Weapon', 'Asteroid']) for (const id of (await gameData.ids)[type]) await gameData.data[type].get(id);
    // Every component there is, as something that its shape takes. (A shape's `may` half of the time.)
    const some = s => {
        if (typeof s === 'string') return { string: ['a', '', 'nova:128', '-0'][below(4)], number: [0, 1, -0.5, 1e300, 12345.678][below(5)], boolean: !below(2), null: null,
            unknown: [1, 'x', null][below(3)], marker: null, undefined: undefined, position: { x: 20001 - below(40000), y: 3, z: 1 }, vector: { x: 1.5, y: -2, z: 1 },
            angle: { angle: below(20) - 10.5, more: 1 }, stat: { current: 1, max: 2, min: 0, recharge: 0.5, more: 1 } }[s];
        const [[k, v]] = Object.entries(s), props = p => Object.fromEntries(p.map(([k, v]) => [k, some(v)]).filter(p => p[1] !== undefined));
        switch (k) {
            case 'is': return v === 0 && below(2) ? -0 : v;
            case 'of': return v[below(v.length)];
            case 'has': return { ...props(Object.entries(v)), ...below(4) ? {} : { more: 1 } };
            case 'may': return props(Object.entries(v).filter(() => below(2)));
            case 'only': return { ...some(v), ...below(2) ? {} : { more: 1 } };
            case 'all': return Object.assign({}, ...v.map(some));
            case 'any': return some(v[below(v.length)]);
            case 'list': case 'set': return Array.from({ length: below(4) }, () => some(v));
            case 'row': return [...v.map(some), ...below(4) ? [] : [7]];
            case 'map': return Array.from({ length: below(4) }, () => v.map(some));
            case 'record': return Object.fromEntries(Array.from({ length: below(3) }, () => [String(some(v[0])), some(v[1])]));
            case 'data': return { id: ['nova:128', 'nova:130', 'nova:131', 'none'][below(4)], more: 1 };
            case 'animation': return { owner: ['ship', 'ship', 'ship', 'planet', 'weapon', 'asteroid', 'asteroidDebris', 'nobody'][below(8)], id: ['nova:128', 'nova:130', 'none'][below(3)] };
        }
    };
    const junk = [null, 0, -1, 1.5, 'x', '', true, false, [], {}, [[]], [['a', 1]], { id: 'nova:128' }, { x: 1, y: 2 }, { angle: 1 }];
    /** One value somewhere in `v` made another, taken away, or doubled. */
    const breakOne = v => {
        const at = [];
        (function walk(o) { if (o && typeof o === 'object') for (const k of Object.keys(o)) { at.push([o, k]); walk(o[k]); } })(v);
        if (!at.length) return;
        const [o, k] = at[below(at.length)];
        switch (below(4)) {
            case 0: if (Array.isArray(o)) o.splice(k, 1); else delete o[k]; break;
            case 1: if (Array.isArray(o)) o.push(structuredClone(o[k])); else o.more = 1; break;
            default: o[k] = structuredClone(junk[below(junk.length)]);
        }
    };
    const all = [...good];
    for (let k = 0; k < 6; k++) for (const [name, s] of Object.entries(shapes)) all.push({ name: 'x', components: [[name, some(s) ?? null], ['NoSuchComponent', 1]] });
    for (const e of [...all]) for (let k = 0; k < (e.components.length > 3 ? 60 : 4); k++) { const b = structuredClone(e); for (let n = 0; n <= below(2); n++) breakOne(b); all.push(b); }
    // (JSON.stringify writes no -0; a record's text may have one.)
    const lines = all.map(e => JSON.stringify(e, (_, v) => Object.is(v, -0) ? '-0?' : v).replaceAll('"-0?"', '-0'));
    fs.writeFileSync(path.join(out, 'entities'), lines.join('\n') + '\n');
    fs.writeFileSync(path.join(out, 'bundle.json'), bundleText(await makeBundle(scene, world, gameData)));
    const ours = spawnSync(nova, ['wire', path.join(out, 'bundle.json'), path.join(out, 'entities')], { encoding: 'utf8', maxBuffer: 2 ** 31 - 1 });
    if (ours.status) throw new Error(`${ours.stderr}`);
    const got = ours.stdout.trim().split('\n'), sort = v => JSON.stringify(v, (_, o) => o && typeof o === 'object' && !Array.isArray(o) ? Object.fromEntries(Object.entries(o).sort((a, b) => a[0] < b[0] ? -1 : 1)) : o);
    const serializer = world.resources.get(SerializerResource);
    // (Of the data that is no shïp's the engine keeps the id.)
    const refs = e => {
        const all = componentsOf(e), look = [...e.components].find(([c]) => c.name === 'AnimationComponent')?.[1], ref = look && animationRef(world, look);
        for (const k of ['PlanetData', 'ProjectileData', 'BeamData']) if (all[k]) all[k] = { id: all[k].id };
        if (ref && ref.owner !== 'ship') all.AnimationComponent = ref;
        return all;
    };
    let taken = 0, bad = 0;
    for (const [k, l] of lines.entries()) {
        const d = serializer.decode(JSON.parse(l)), ts = d._tag === 'Left' ? null : { name: d.right.name ?? null, components: refs(d.right) };
        if (ts) taken++;
        const [a, b] = [sort(ts), sort(JSON.parse(got[k]))];
        if (a !== b && ++bad <= 8) { const i = [...a].findIndex((c, i) => c !== b[i]); console.log(`${l.slice(0, 300)}\n  TS   ...${a.slice(Math.max(0, i - 60), i + 120)}\n  Rust ...${b.slice(Math.max(0, i - 60), i + 120)}`); }
    }
    fs.rmSync(out, { recursive: true });
    console.log(bad ? `DECODES UNLIKE: ${bad} of ${lines.length}` : `DECODES ALIKE: ${lines.length} entities, of which TS takes ${taken}`);
    process.exit(bad ? 1 : 0);
}
fs.writeFileSync(FILE, text);
console.log(`${Object.keys(shapes).length} components`);
process.exit(0);
