// What the wasm engine refuses changes nothing and never traps:
//   node rust/ts_harness/wasm_refusals.mjs <sim_wasm.wasm> <dir with bundle.json, inputs.json and baseline.json> [<seed>]
// (baseline.json: `scene_room.mjs --bundle` of the same scene, a bundle that has a baseline and loads.)
// Every call that cannot be done must return 1 (a pointer: 0) and say why, leave
// the digest as it was, and the room must go on as one that never saw it.
// Then every export there is, thousands of times in an order drawn from <seed>, with whatever
// a caller might pass: none traps, and the instance runs its next room as a new one would.
// An input that no room can take is no such call: it is dropped and named, and the room
// goes on as one that was never sent it.
// (crates/sim/tests/refused.rs has the kinds of input; here is the boundary. For a build
// for rooms, and one with every feature.)
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { plainText, roomText, tablesText } from './bundle_text.mjs';
import { loadWasmEngine } from './wasm_engine.mjs';

const [wasm, dir, seed = 1] = process.argv.slice(2);
const bytes = fs.readFileSync(wasm);
const bundle = fs.readFileSync(path.join(dir, 'bundle.json'), 'utf8');
const inputs = fs.readFileSync(path.join(dir, 'inputs.json'), 'utf8');
/** The bundle in two texts (load_tables, load_room). */
const tables = tablesText(JSON.parse(bundle)), itsRoom = roomText(JSON.parse(bundle));
const enc = new TextEncoder(), dec = new TextDecoder();
const why = x => { const p = x.last_str(), n = x.last_len(); return dec.decode(new Uint8Array(x.memory.buffer, p, n)); };
const pass = (x, call, data) => {
    const p = x.alloc(data.length);
    new Uint8Array(x.memory.buffer).set(data, p);
    const r = x[call](p, data.length);
    x.dealloc(p, data.length);
    return r;
};
const load = async () => {
    const eng = await loadWasmEngine(bytes);
    eng.loadBundle(bundle);
    eng.loadInputs(inputs);
    return eng;
};
const run = (x, from, to) => {
    const out = [];
    for (let t = from; t < to; t++) {
        assert.equal(x.snapshot(7), 0);
        assert.equal(x.apply_recorded(t + 1), 0);
        assert.equal(x.step(), 0, why(x));
        out.push(x.digest());
    }
    return out;
};

// Before there is a bundle.
{
    const x = (await loadWasmEngine(bytes)).exports;
    for (const call of [() => x.step(), () => x.snapshot(0), () => x.restore(0), () => x.apply_recorded(1),
        () => x.apply_player_records(0), () => x.apply_input_buffer(), () => pass(x, 'load_inputs', enc.encode(inputs))]) {
        assert.equal(call(), 1);
        assert.match(why(x), /no bundle/);
    }
    assert.equal(pass(x, 'load_room', enc.encode(itsRoom)), 1);
    assert.match(why(x), /no tables loaded/);
    if (x.bridge_encode) assert.equal(x.bridge_encode(), 0);
    for (const f of ['input_buffer', 'display_state', 'display_len', 'digest', 'dropped_count', 'dropped']) assert.equal(x[f](), 0, f);
    for (const f of ['trace_line', 'digest_line']) assert.equal(x[f](1), 0, f);
}

const x = (await load()).exports, twin = (await load()).exports;
run(x, 0, 60);
const want = run(twin, 0, 200).slice(60);
x.snapshot(0);
const at = x.digest();
const record = input => enc.encode(JSON.stringify({ ships: [], frames: Array(100).fill([]),
    records: [{ tick: 60, peerId: 'p-ann', seq: 1000, inputs: [input] }] }));
/** The room as a baseline that has an entity nobody can read. */
const joins = () => {
    const { genesis: g, statics, order, ...b } = JSON.parse(bundle);
    return JSON.stringify({ ...b, planets: {}, baseline: { tick: g.time.frame, entities: [{ uuid: 'x', components: [['Dance', 1, 'wire']] }], singleton: [], resources: [g.time, g.rng, g.idCounter] } });
};
const refused = {
    'a baseline that is refused': [() => pass(x, 'load_bundle', enc.encode(joins())), /x has Dance, a component that no codec knows/],
    'a log that is no JSON': [() => pass(x, 'load_inputs', enc.encode('{')), /EOF/],
    'a log that is no UTF-8': [() => pass(x, 'load_inputs', Uint8Array.of(0xff, 0xfe)), /utf-8/],
    'a log at no address': [() => x.load_inputs(0, 5), /null/],
    'a bundle that is refused': [() => pass(x, 'load_bundle', enc.encode('{}')), /./],
    'a bundle with a broken number': [() => pass(x, 'load_bundle', enc.encode(bundle.replace(/"fixedDeltaMs":[^,]*/,
        '"fixedDeltaMs":0'))), /a tick of 0 ms/],
    'a room without tables': [() => pass(x, 'load_room', enc.encode(itsRoom)), /no tables loaded/],
    'tables of nobody': [() => pass(x, 'load_tables', enc.encode(tables.replace('"dataId"', '"data"'))), /has no dataId/],
    'a whole bundle for tables': [() => pass(x, 'load_tables', enc.encode(bundle)), /has no dataId/],
    'tables with a room in them': [() => pass(x, 'load_tables', enc.encode(tables.replace('{', '{"baseline":{},'))), /has baseline, which is none of them/],
    'tables that are no JSON': [() => pass(x, 'load_tables', enc.encode(tables.slice(0, -1))), /EOF/],
    'tables at no address': [() => x.load_tables(0, 5), /null/],
    'a room at no address': [() => x.load_room(0, 5), /null/],
    'an empty slot': [() => x.restore(300), /empty/],
    'a slot there is not': [() => x.restore(5000), /slot/],
    'a snapshot to a slot there is not': [() => x.snapshot(512), /slot/],
    'freeing before an empty slot': [() => x.forget_unused(300), /empty/],
    'freeing before a slot there is not': [() => x.forget_unused(5000), /slot/],
    'tick 0': [() => x.apply_recorded(0), /from 1/],
};
const dropped = { 'an unknown input': [{ kind: 'dance' }, /unknown input kind/],
    'an unsupported input': [{ kind: 'captureShip', capture: { name: 'x', dance: 1 } }, /unsupported/] };
for (const [what, [call, says]] of Object.entries(refused)) {
    assert.equal(call(), 1, what);
    assert.match(why(x), says, what);
    assert.equal(x.digest(), at, what);
}
for (const [what, [input, says]] of Object.entries(dropped)) {
    const eng = await load(), y = eng.exports;
    assert.equal(y.dropped_count(), 0);
    assert.deepEqual(eng.dropped(), []);
    run(y, 0, 60);
    assert.equal(pass(y, 'load_inputs', record(input)), 0, what);
    // (The scene's own log is gone with that one: the other room gets an empty one.)
    for (const [call, text] of [['load_bundle', bundle], ['load_inputs', inputs]]) assert.equal(pass(twin, call, enc.encode(text)), 0);
    run(twin, 0, 60);
    assert.equal(pass(twin, 'load_inputs', enc.encode(JSON.stringify({ ships: [], frames: Array(100).fill([]) }))), 0);
    for (let t = 60; t < 100; t++) {
        for (const z of [y, twin]) assert.equal(z.apply_recorded(t + 1), 0, why(z));
        const rows = eng.dropped();
        assert.equal(y.dropped_count(), t === 60 ? 1 : 0, `${what}, tick ${t}`);
        if (rows.length) {
            const [{ why: reason, ...row }] = rows;
            assert.deepEqual(row, { tick: 60, peer: 'p-ann', seq: 1000, input: 0, kind: what === 'an unknown input' ? 'unknown' : input.kind, uuid: null, because_of: null, alone: true });
            assert.match(reason, says, what);
        }
        for (const z of [y, twin]) assert.equal(z.step(), 0, why(z));
        assert.equal(y.digest(), twin.digest(), `${what}, tick ${t}`);
    }
}
// Between a tick's inputs and its step.
assert.equal(x.apply_recorded(61), 0);
assert.equal(x.snapshot(1), 1);
assert.match(why(x), /between/);
assert.equal(x.forget_unused(0), 1);
assert.match(why(x), /forget_unused between/);
for (const call of [() => x.digest(), () => x.digest_line(60)]) {
    assert.equal(call(), 0);
    assert.match(why(x), /digest between/);
}
assert.equal(x.restore(0), 0);
assert.equal(x.digest(), at);
if (!x.raw_steps) for (const f of ['step_raw', 'try_step']) assert.equal(x[f], undefined, `${f} in a build for rooms`);
assert.equal(x.alloc(2 ** 31), 0, 'half of all there is');
assert.equal(x.alloc(0xffff_ffff), 0, 'more than there is');
// (Past the log's end there is nothing to apply.)
const whole = x.state_hash();
assert.equal(x.apply_recorded(1e9), 0);
assert.equal(x.state_hash(), whole);
assert.equal(x.restore(0), 0);
assert.equal(x.digest(), at);
assert.deepEqual(run(x, 60, 200), want, 'forth');
assert.equal(x.restore(0), 0);
assert.equal(x.digest(), at, 'back');
assert.deepEqual(run(x, 60, 200), want, 'and forth again');
// What only earlier ticks name is freed: the room goes on, back to there and on again; before there it cannot go.
{
    const { exports: y } = await load();
    run(y, 0, 60);
    y.snapshot(1);
    run(y, 60, 100);
    y.snapshot(2);
    const at100 = y.digest();
    run(y, 100, 130);
    assert.equal(y.forget_unused(2), 0, why(y));
    assert.equal(y.restore(1), 1);
    assert.match(why(y), /empty/);
    assert.equal(y.apply_recorded(100), 1, 'the inputs of a tick confirmed');
    assert.match(why(y), /confirmed/);
    assert.deepEqual(run(y, 130, 200), want.slice(70), 'on');
    y.snapshot(3);
    assert.equal(y.restore(2), 0, why(y));
    assert.equal(y.digest(), at100, 'back to there');
    // (Inputs since read may have made the state of slot 3: it is of no room any more.)
    assert.equal(y.forget_unused(3), 1);
    assert.match(why(y), /went back/);
    assert.deepEqual(run(y, 100, 200), want.slice(40), 'and on again');
    // A log read again forgets nothing of what is confirmed.
    assert.equal(pass(y, 'load_inputs', enc.encode(inputs)), 0, why(y));
    assert.equal(y.apply_recorded(100), 1, 'confirmed, and a new log');
    assert.match(why(y), /confirmed/);
}
// A state made with inputs of a log that was replaced since is no room's: neither call takes it, and the ring goes on without.
{
    const input = shipName => ({ kind: 'refuseMission', refused: { missionId: 'nova:900', shipName, creditsDelta: shipName.length } });
    const named = (tick, seq, shipName) => ({ tick, peerId: 'p-ann', seq, inputs: [input(shipName)] });
    const early = named(5, 0, 'early'), logs = { none: [early], one: [early, named(20, 1, 'a name')], other: [early, named(20, 1, 'another name')],
        later: [early, named(21, 1, 'a name')], longer: [early, named(20, 1, 'another name'), named(25, 2, 'a third')],
        zero: [early, named(20, 1, '')], minus: [early, named(20, 1, '')], still: [early], turns: [early] };
    // (`minus`: as `zero`, but for the sign of a 0. The last two part in the ships' own inputs, at the same tick.)
    const frames = { still: 0, turns: 1 }, pilot = JSON.parse(bundle).genesis.entities.find(e => e.components.ShipData).uuid;
    const text = log => JSON.stringify({ ships: log in frames ? [pilot] : [], frames: log in frames ? Array.from({ length: 30 }, (_, t) => t < 20 ? [] : [[t === 20 ? frames[log] : 0, 0, 0, 0, -1]]) : [],
        records: logs[log] }).replace('"creditsDelta":0', log === 'minus' ? '"creditsDelta":-0' : '$&');
    const load_ = (y, log) => assert.equal(pass(y, 'load_inputs', enc.encode(text(log))), 0, why(y));
    const go = (y, from, to) => {
        for (let t = from; t < to; t++) {
            assert.equal(y.apply_recorded(t + 1), 0, why(y));
            assert.equal(y.step(), 0, why(y));
        }
    };
    const refuses = (y, call, slot) => {
        const at = y.state_hash();
        assert.equal(y[call](slot), 1, `${call}(${slot})`);
        assert.match(why(y), /replaced/);
        assert.equal(y.state_hash(), at, 'and changes nothing');
    };
    /** The room of `log` alone, from its start: its digests at ticks 20 to 30. */
    const alone = async log => {
        const { exports: y } = await load(), out = [];
        load_(y, log);
        go(y, 0, 20);
        for (let t = 20; t < 30; t++) { out.push(y.digest()); go(y, t, t + 1); }
        return out;
    };
    /** Slot k: the state at tick k. */
    const ring = async log => {
        const { exports: y } = await load();
        load_(y, log);
        for (let t = 0; t < 30; t++) { assert.equal(y.snapshot(t), 0); go(y, t, t + 1); }
        return y;
    };
    for (const [first, ...then] of [['one', 'other'], ['none', 'one'], ['one', 'none'], ['one', 'other', 'one'], ['one', 'none', 'one'], ['one', 'later'], ['one', 'other', 'longer'],
        ['zero', 'minus'], ['still', 'turns'], ['turns', 'none']]) {
        for (const frees of [false, true]) {
            const what = `${first}, ${then}, ${frees}`, y = await ring(first);
            then.forEach(log => load_(y, log));
            const last = then.at(-1);
            if (frees) assert.equal(y.forget_unused(10), 0, why(y));
            for (const k of [21, 22, 29]) {
                for (const call of ['restore', 'forget_unused']) {
                    if (frees) assert.equal(y[call](k), 1, `${what}: ${call}(${k})`); else refuses(y, call, k);
                }
            }
            // (Nor may the world as it is come in by another slot.)
            assert.equal(y.snapshot(40), 0);
            refuses(y, 'restore', 40);
            refuses(y, 'forget_unused', 40);
            // The tick's own state is from before its inputs.
            assert.equal(y.restore(20), 0, `${what}: ${why(y)}`);
            const want = await alone(last), got = [];
            for (let t = 20; t < 30; t++) { assert.equal(y.snapshot(t), 0); got.push(y.digest()); go(y, t, t + 1); }
            assert.deepEqual(got, want, what);
            // And what is made from there is the room's.
            assert.equal(y.restore(25), 0, `${what}: ${why(y)}`);
            assert.equal(y.digest(), want[5]);
            assert.equal(y.forget_unused(20), 0, `${what}: ${why(y)}`);
        }
    }
    // A log that comes between the tick's inputs and its step: they were the old one's.
    const { exports: y } = await load();
    load_(y, 'one');
    go(y, 0, 20);
    assert.equal(y.snapshot(0), 0);
    assert.equal(y.apply_recorded(21), 0);
    load_(y, 'other');
    assert.equal(y.step(), 0);
    assert.equal(y.snapshot(1), 0);
    refuses(y, 'restore', 1);
    assert.equal(y.restore(0), 0, why(y));
}
/** The first entity with each of these lists of components, in the baselines that the tests of the crate break. */
function flown(...lists) {
    const { parts, scenes } = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, '../crates/sim/tests/broken_bundles.json'), 'utf8')), done = [];
    const whole = v => Array.isArray(v) ? v.map(whole) : v && typeof v === 'object' ? '$' in v ? done[v.$] : Object.fromEntries(Object.entries(v).map(([k, x]) => [k, whole(x)])) : v;
    for (const p of parts) done.push(whole(p));
    const all = Object.keys(scenes).filter(s => scenes[s].bundle.baseline).flatMap(s => whole(scenes[s].bundle.baseline).entities).filter(e => e.uuid.startsWith('nova:128:'));
    return lists.map(names => structuredClone(all.find(e => names.every(n => e.components.some(([c]) => c === n)))));
}
/** Baselines with one fault each, of every kind (DESIGN_BASELINE.md 6.4), most of them in the last ship of a big room: as `loads` below. */
function badBaselines(fresh) {
    const whole = JSON.parse(fs.readFileSync(path.join(dir, 'baseline.json'), 'utf8')), all = whole.baseline.entities;
    const has = (e, ...names) => names.every(n => e.components.some(([c]) => c === n));
    const model = all.find(e => has(e, 'Ship', 'NpcComponent') && !['FormationComponent', 'MissionShipComponent', 'PlayerEscortComponent'].some(n => has(e, n)));
    // (In flight, one of each kind, as other rooms had them: tests/broken_bundles.json.)
    const flying = flown(['SubCount'], ['BeamData'], ['BlastRadiusComponent', 'BlastDone'], ['ShipExplosion']);
    all.push(...flying);
    whole.baseline.resources[2] = Math.max(whole.baseline.resources[2], 100000);
    for (let k = 0; k < 90; k++) {
        const e = structuredClone(model);
        e.uuid = `more ${k}`;
        e.components.find(([c]) => c === 'MovementState')[1].position = { x: 3000 + 150 * (k % 10), y: 3000 + 150 * Math.floor(k / 10) };
        all.push(e);
    }
    const big = JSON.stringify(whole);
    assert.equal(pass(fresh, 'load_bundle', enc.encode(big)), 0, `the big baseline is good: ${why(fresh)}`);
    const bad = change => { const b = structuredClone(whole); change(b.baseline, b); return enc.encode(JSON.stringify(b)); };
    const last = b => b.entities.at(-1).components, of = (list, name) => list.find(([c]) => c === name), without = (b, name) => { b.entities.at(-1).components = last(b).filter(([c]) => c !== name); };
    const [shot, beam, blast, burst] = flying.map(e => e.uuid), put = (uuid, name, change) => bad(b => { const c = of(b.entities.find(e => e.uuid === uuid).components, name); c[1] = change(c[1]); }), from = (uuid, ...says) => new RegExp([uuid, ...says].join('.*'));
    return {
        "baseline: a shot under a ship's id": [bad(b => { b.entities.find(e => e.uuid === shot).uuid = 'more shots'; }), /more shots is a shot, and no room calls one so/],
        "baseline: a shot under another's name": [bad(b => { b.entities.find(e => e.uuid === shot).name = 'Beam'; }), from(shot, 'is called')],
        'baseline: a shot of no wëap': [put(shot, 'ProjectileData', () => ({ id: 'nova:9999' })), from(shot, 'ProjectileData')],
        'baseline: a shot that splits half a time': [put(shot, 'SubCount', ([[id]]) => [[id, 0.5]]), from(shot, 'SubCount')],
        'baseline: a beam with a shield': [bad(b => { b.entities.find(e => e.uuid === beam).components.push(['Shield', { current: 1, max: 2, min: 0, recharge: 0 }, 'serializer']); }), from(beam, 'has Shield, which no beam has')],
        'baseline: a beam that ends at a word': [put(beam, 'BeamState', v => ({ ...v, hitDist: 'far' })), from(beam, 'BeamState')],
        'baseline: a blast that is too strong': [put(blast, 'BlastComponent', v => ({ ...v, shield: 98765 })), from(blast, 'blows up like that')],
        'baseline: a blast that passes over two': [put(blast, 'BlastIgnoreComponent', () => ['a', 'b']), from(blast, 'one at most')],
        "baseline: a ship's explosion without a weight": [put(burst, 'ShipExplosion', () => ({})), from(burst, 'ShipExplosion')],
        'baseline: beside a genesis': [bad((b, whole) => { whole.genesis = {}; }), /a baseline and genesis/],
        ...Object.fromEntries(['a text', 5, true, null, []].map(v => [`baseline: is ${JSON.stringify(v)}`, [bad((_, whole) => { whole.baseline = v; }), /entities are no list/]])),
        'baseline: an entity is a number': [bad(b => { b.entities[0] = 5; }), /an entity without uuid/],
        'baseline: the components of its last ship are a flag': [bad(b => { b.entities.at(-1).components = true; }), /more 89: components true/],
        'baseline: no list of entities': [bad(b => { b.entities = {}; }), /entities are no list/],
        'baseline: the clock of another tick': [bad(b => { b.tick++; }), /its clock says/],
        'baseline: a count of ids that is a string': [bad(b => { b.resources[2] = 'x'; }), /count of ids/],
        'baseline: an entity more, that has what no codec knows': [bad(b => { b.entities.push({ uuid: 'zz', name: 'zz', components: [['Dance', 1, 'wire']] }); }), /zz has Dance/],
        'baseline: its last entity twice': [bad(b => { b.entities.push(b.entities.at(-1)); }), /two entities of the uuid more 89/],
        'baseline: the last ship, a component twice': [bad(b => { last(b).push(of(last(b), 'Shield')); }), /more 89 has Shield twice/],
        'baseline: the last ship, a value of another codec': [bad(b => { of(last(b), 'Shield')[2] = 'wire'; }), /more 89 has Shield/],
        'baseline: the last ship, a value that does not decode': [bad(b => { of(last(b), 'Shield')[1] = { current: 'much' }; }), /more 89 has Shield/],
        'baseline: the last ship, a component that is not read': [bad(b => { last(b).push(['SubCount', [['nova:128', 1]], 'wire']); }), /more 89 has SubCount/],
        'baseline: the last ship is none': [bad(b => { without(b, 'Ship'); }), /more 89 has .* and no Ship/],
        // (These two pass `unfold`: the ships' own loader, and what is asked of the room once it is whole.)
        'baseline: the last ship, turning to ""': [bad(b => { of(last(b), 'MovementState')[1].turnTo = ''; }), /more 89 names an entity ""/],
        'baseline: the last ship, no DeathAIComponent': [bad(b => { without(b, 'DeathAIComponent'); }), /more 89: the ship lacks DeathAIComponent/],
        // (What only mid-play has.)
        'baseline: the last ship, a key held by nobody': [bad(b => { last(b).push(['ShipControlState', [], 'wire']); }), /more 89 has ShipControlState/],
        'baseline: the last ship, exploding since a word': [bad(b => { last(b).push(['ShipExplodingComponent', 'now', 'wire']); }), /more 89 has ShipExplodingComponent/],
        'baseline: the last ship, a hitter of any kind': [bad(b => { last(b).push(['CollisionHitter', { hitTypes: ['normal'] }, 'wire']); }), /more 89.*CollisionHitter/],
        'baseline: the last ship, a clock for no wëap': [bad(b => { of(last(b), 'WeaponsComponent')[1].push(['nova:999', { lastFired: 0, burstCount: 0, reloadingBurst: false, wasFiring: false, exitIndex: 0, lastShot: null }]); }), /more 89.*nova:999/],
        'baseline: the last ship, a number too big': [bad(b => { of(last(b), 'Shield')[1].current = 1e300; }), /more 89: .*Shield.current/],
        "baseline: a stellar with another's picture": [bad(b => { of(b.entities.find(e => has(e, 'Planet', 'AnimationComponent')).components, 'AnimationComponent')[1] = { owner: 'ship', id: 'nova:128' }; }), /picture/],
        'baseline: much at once': [bad(b => { b.tick++; b.resources[2] = 'x'; b.entities.unshift({ uuid: 'zz', name: 'zz', components: [['Dance', 1, 'wire']] }); last(b).push(['Waltz', 1, 'wire']); }), /its clock says.*\n.*count of ids.*\nzz has Dance.*\nmore 89 has Waltz/],
    };
}
// A bundle that is refused, at whatever stage of its load, leaves the running room as it was: the world, the ring, the marks on the ring, a tick half
// done, the log, and all the tables. The room is played twice in the same way, once with every such load at each of these moments, once with none.
{
    const whole = JSON.parse(bundle);
    // A big room, so that much is made and the memory has moved by the time the last entity turns out bad.
    const model = whole.genesis.entities.find(e => e.components.NpcComponent && !e.components.FormationComponent);
    for (let k = 0; k < 90; k++) {
        const e = structuredClone(model);
        e.uuid = `more ${k}`;
        e.components.MovementState.position = { x: 3000 + 150 * (k % 10), y: 3000 + 150 * Math.floor(k / 10) };
        whole.genesis.entities.push(e);
        whole.order.push(e.uuid);
    }
    const fresh = (await loadWasmEngine(bytes)).exports, big = JSON.stringify(whole);
    assert.equal(pass(fresh, 'load_bundle', enc.encode(big)), 0, `the big room is good: ${why(fresh)}`);
    const bad = change => { const b = structuredClone(whole); change(b); return enc.encode(JSON.stringify(b)); };
    const last = b => b.genesis.entities.at(-1).components;
    // In the order in which the load comes to them.
    const whole_ = Object.entries({
        'no JSON': [enc.encode(big.slice(0, -1)), /EOF/],
        'an old one': [bad(b => { b.added = []; }), /an old one/],
        'a broken number': [bad(b => { last(b).Shield.current = 1e300; }), new RegExp(`^(error: )?${whole.genesis.entities.at(-1).uuid}: components.Shield.current`)],
        'no hulls': [bad(b => { delete b.hulls.spriteSheets; }), /spriteSheets/],
        'an unknown order of systems': [bad(b => { b.systemOrder = ['x']; }), /./],
        'no random numbers': [bad(b => { b.genesis.rng = []; }), /genesis\.rng/],
        'an entity of no kind, the last': [bad(b => { b.genesis.entities.at(-1).kind = 'moon'; }), /a room is not loaded with/],
        'a component of the last that is not read': [bad(b => { last(b).ShipControlState = []; }), /ShipControlState/],
        'one uuid twice': [bad(b => { b.genesis.entities.at(-1).uuid = b.genesis.entities.at(-2).uuid; }), /two entities/],
        'a stellar with what no stellar has': [bad(b => { b.statics.at(-1).components.RadarTime = 5; }), /RadarTime/],
        'an entity without its place': [bad(b => { b.order.pop(); }), /order/],
        // (What the first step gives it, its shield for one, it may be without.)
        'the last without its repair': [bad(b => { delete last(b).RepairComponent; }), /lacks Repair/],
        // (known::check_ships, the last check there is.)
        'a component of the last that nobody knows': [bad(b => { last(b).Dance = 1; }), /Dance/],
        ...badBaselines(fresh),
    });
    assert.equal(whole_.length, 13 + 36);
    // Each of them in two texts as well: one of the two is refused, and for the same. (Tables that are good are the current ones from then on, beside the running room.)
    const good = enc.encode(tablesText(JSON.parse(bundle))), loads = whole_.map(([name, [text, says]]) => [name, ['load_bundle', text, says]]);
    for (const [name, [text, says]] of whole_) {
        let b;
        try { b = JSON.parse(dec.decode(text)); } catch { continue; }
        // (All said to be of the bundle's data. JSON.stringify has dropped the signs of zeros.)
        const [t, r] = [tablesText(b), roomText(b)].map(t => enc.encode(t.replace(/"dataId":"[^"]*"/, tables.match(/"dataId":"[^"]*"/)[0])));
        const bad = pass(fresh, 'load_tables', t) !== 0;
        assert.equal(bad || pass(fresh, 'load_room', r) !== 0, true, `${name}, in two texts`);
        assert.match(why(fresh), says, `${name}, in two texts`);
        loads.push(bad ? [`${name}: its tables`, ['load_tables', t, says]] : [`${name}: its room`, ['load_room', r, says]]);
    }
    const stillThere = new RegExp(`of the data "another", and the tables there are of "${JSON.parse(tables).dataId}"`);
    const other = change => { const t = JSON.parse(tables); t.dataId = 'another'; change(t); return enc.encode(plainText(t)); };
    loads.push(['a room of other data', ['load_room', enc.encode(itsRoom.replace(/"dataId":"[^"]*"/, '"dataId":"another"')), stillThere]],
        ['a jünk of no name, late among the tables', ['load_tables', other(t => { t.law.junk.push({}); }), /law\.junk\.id/]],
        // (Those were not kept: the running room's own data are still the current ones.)
        ['a room of the tables that were refused', ['load_room', enc.encode(itsRoom.replace(/"dataId":"[^"]*"/, '"dataId":"another"')), stillThere]]);
    // (For the tables: no hulls, the order of the systems, and the jünk.)
    const count = call => loads.filter(l => l[1][0] === call).length;
    assert.deepEqual([count('load_bundle'), count('load_tables'), count('load_room')], [49, 3, 48]);
    const log = JSON.parse(inputs), LATE = 70;
    // What comes late: all that is said at ticks 70 to 75.
    const early = enc.encode(JSON.stringify({ ...log, records: log.records.filter(r => r.tick < LATE || r.tick > LATE + 5) }));
    // (Something at the tick itself; and an input that is dropped, whose row must still be there.)
    log.records.push({ tick: LATE, peerId: 'p-ann', seq: 5000, inputs: [{ kind: 'setTarget', target: 'ben' }] }, { tick: LATE + 9, peerId: 'p-ann', seq: 5001, inputs: [{ kind: 'dance' }] });
    const late = enc.encode(JSON.stringify(log));
    const RING = 24;
    let moments = 0;
    const play = async refuses => {
        const eng = await loadWasmEngine(bytes), y = eng.exports, seen = [], held = new Map();
        // (With tables of its own in the one, and in the other as a whole bundle.)
        if (refuses) { eng.loadTables(tables); eng.loadRoom(itsRoom); } else eng.loadBundle(bundle);
        /** Now, with every load that is refused: what can be asked of the room. */
        const moment = what => {
            if (refuses) {
                // (New tables beside the room, which keeps its own: the same data made anew, by turns with others, of which it is not.)
                if (moments % 2) assert.equal(pass(y, 'load_tables', other(t => { t.gameData.Weapon = {}; t.gameData.Outfit = {}; t.gameData.Ship = {}; })), 0, why(y));
                assert.equal(pass(y, 'load_tables', good), 0, why(y));
                for (const [name, [call, text, says]] of loads) {
                    const [hash, count] = [y.state_hash(), y.dropped_count()];
                    assert.equal(pass(y, call, text), 1, `${what}: ${name}`);
                    assert.match(why(y), says, `${what}: ${name}`);
                    assert.equal(y.state_hash(), hash, `${what}: ${name}: the state`);
                    assert.equal(y.dropped_count(), count, `${what}: ${name}: what was dropped`);
                }
                moments++;
            }
            // (Half a tick has no digest.)
            seen.push([what, y.state_hash(), y.digest(), eng.dropped()]);
        };
        const ask = (call, slot) => {
            const r = y[call](slot);
            seen.push([call, slot, r, r ? why(y) : y.state_hash()]);
            return r;
        };
        const tick = (t, between) => {
            assert.equal(y.snapshot(t % RING), 0, why(y));
            held.set(t, y.state_hash());
            assert.equal(y.apply_recorded(t + 1), 0, why(y));
            between?.();
            assert.equal(y.step(), 0, why(y));
            seen.push([t, y.digest(), eng.dropped()]);
        };
        const back = t => {
            assert.equal(ask('restore', t % RING), 0, `back to ${t}: ${why(y)}`);
            assert.equal(y.state_hash(), held.get(t), `the ring at ${t}`);
        };
        moment('before there is a log');
        assert.equal(pass(y, 'load_inputs', early), 0, why(y));
        for (let t = 0; t < LATE; t++) tick(t, t === 40 ? () => moment("between a tick's inputs and its step") : undefined);
        moment('after a tick');
        // A log that comes between a tick's inputs and its step, and another tick behind it: they are another room's.
        tick(LATE, () => { assert.equal(pass(y, 'load_inputs', late), 0, why(y)); moment('with inputs of a log that was replaced'); });
        assert.equal(y.snapshot((LATE + 1) % RING), 0);
        moment('with a state of a log that was replaced');
        assert.equal(ask('restore', (LATE + 1) % RING), 1, 'made with inputs of a log that was replaced');
        // (The world itself is of that log still: so is what is taken of it now.)
        assert.equal(y.snapshot((LATE + 2) % RING), 0);
        assert.equal(ask('restore', (LATE + 2) % RING), 1, 'taken of a world with inputs of a log that was replaced');
        assert.equal(ask('forget_unused', (LATE + 1) % RING), 1);
        back(LATE);
        for (let t = LATE; t < 100; t++) tick(t, t === LATE + 9 ? () => { assert.equal(y.dropped_count(), 1); moment('with an input dropped'); } : undefined);
        // Every state of the ring, the newest first; then the marks of those that the room went back from.
        for (let t = 99; t > 100 - RING; t--) back(t);
        moment('gone back');
        for (const t of [99, 102 - RING]) assert.equal(ask('forget_unused', t % RING), 1, `the room went back to before ${t}`);
        for (let t = 101 - RING; t < 100; t++) tick(t);
        // On, with rollbacks.
        for (let t = 100; t < 300; t++) {
            tick(t);
            if (t % 9 === 0) {
                const to = t - 1 - t % 7;
                back(to);
                for (let u = to; u <= t; u++) tick(u);
            }
            if (t % 50 === 0) moment(`tick ${t}`);
        }
        assert.equal(ask('forget_unused', 290 % RING), 0, why(y));
        seen.push(eng.stateByName());
        moment('at the end');
        for (let t = 299; t >= 290; t--) back(t);
        if (refuses) {
            // Many in a row (the room goes no further, so what grows is what a refused load leaves behind).
            const size = [];
            for (let k = 0; k < 12; k++) {
                for (const [, [call, text]] of loads) assert.equal(pass(y, call, text), 1);
                size.push(y.memory.buffer.byteLength);
            }
            assert.ok(size.slice(2).every(n => n === size[2]), `the memory grows with every refused load: ${size}`);
            // The next one that is good is what a new engine's is.
            const next = await loadWasmEngine(bytes);
            next.loadBundle(bundle);
            eng.loadRoom(itsRoom);
            assert.equal(eng.stateText(), next.stateText(), 'the next room');
        }
        return seen;
    };
    const [with_, without] = [await play(true), await play(false)];
    for (const [k, s] of without.entries()) assert.deepEqual(with_[k], s, `beside a room that saw no load, entry ${k}`);
    assert.equal(with_.length, without.length);
    console.log(`WASM RUNNING ROOM OK: ${loads.length} refused loads, in one text and in two, at ${moments} moments, ${without.length} answers as without`);
}
// What a display is sent it may read later, whatever the room has let go of meanwhile: its strings too.
if (x.bridge_encode) {
    const room = await load(), y = room.exports;
    run(y, 0, 60);
    const out = y.bridge_encode() >>> 2;
    assert.ok(out, 'bridge_encode gave no message');
    const said = () => {
        const m = new Uint32Array(y.memory.buffer), [at, n] = m.subarray(out, out + 8).slice(6, 8);
        return Array.from({ length: n }, (_, k) => {
            const [p, l] = m.subarray((at >>> 2) + 2 * k);
            return dec.decode(new Uint8Array(y.memory.buffer, p, l).slice());
        });
    };
    const sent = said();
    // They are the right ones: every entity's uuid, and nothing that the bundle or the inputs do not say or the room minted.
    const line = JSON.parse(room.traceLine(60)), said60 = new Set(sent);
    const uuids = [...bundle.matchAll(/"uuid":"([^"\\]*)"/g)].map(m => m[1]).filter(u => JSON.stringify(line).includes(JSON.stringify(u)));
    assert.ok(uuids.length > 5, `${uuids.length} uuids`);
    assert.deepEqual(uuids.filter(u => !said60.has(u)), [], 'uuids that the display was not told');
    // (Two words of the display's own, and the ship's name of the scene, `  New\u202e Name `, as it is taken in.)
    const known = JSON.stringify(line) + bundle + inputs + 'passingThrough observed New Name';
    assert.deepEqual(sent.filter(s => !known.includes(JSON.stringify(s).slice(1, -1)) && !/^(npc|bay):/.test(s)), [], 'strings of nobody');
    for (const load of [[['load_bundle', bundle]], [['load_tables', tables], ['load_room', itsRoom]], [['load_room', itsRoom]]]) {
        for (const [call, text] of [...load, ['load_inputs', inputs]]) assert.equal(pass(y, call, enc.encode(text)), 0, why(y));
        assert.deepEqual(said(), sent);
        // (The next room is told to a display that has seen this one.)
        run(y, 0, 60);
        y.bridge_encode();
    }
}

// ---- every export in every order
let state = Number(seed) >>> 0;
const below = n => { // (mulberry32)
    let z = state = state + 0x6d2b79f5 >>> 0;
    z = Math.imul(z ^ z >>> 15, z | 1);
    z ^= z + Math.imul(z ^ z >>> 7, z | 61);
    return Math.floor((z ^ z >>> 14 >>> 0) / 2 ** 32 * n + n) % n;
};
const one = list => list[below(list.length)];
const held = [];
const texts = [bundle, inputs, tables, itsRoom, '{}', '{', bundle.slice(0, 5000), '', bundle.replace(/"fixedDeltaMs":[^,]*/, '"fixedDeltaMs":0')].map(t => enc.encode(t));
const number = () => one([0, 1, 2, 3, below(200), below(600), 511, 512, 2 ** 31, 2 ** 32 - 1]);
const text = call => () => pass(x, call, below(3) ? texts[{ load_inputs: 1, load_tables: 2, load_room: 3 }[call] ?? 0] : one(texts));
const calls = {
    alloc: () => {
        const n = one([0, 1, 100, 70_000, 2 ** 31, 2 ** 32 - 1]), p = x.alloc(n);
        if (n >= 2 ** 31) assert.equal(p, 0); else held.push([p, n]);
    },
    dealloc: () => x.dealloc(...held.pop() ?? [0, number()]),
    load_bundle: text('load_bundle'),
    load_tables: text('load_tables'),
    load_room: text('load_room'),
    load_inputs: text('load_inputs'),
    ...Object.fromEntries(['load_bundle_derive_hulls', 'load_tables_derive_hulls'].map(f => [f, () => {
        const t = texts[below(texts.length)], p = x.alloc(t.length);
        new Uint8Array(x.memory.buffer).set(t, p);
        x[f](p, t.length, below(2));
        x.dealloc(p, t.length);
    }])),
    add_data_file: () => {
        const [a, b] = [1 + below(40), below(3000)], p = below(9) && x.alloc(a), q = below(9) && x.alloc(b);
        for (const [at, n] of [[p, a], [q, b]]) if (at) new Uint8Array(x.memory.buffer, at, n).fill(65 + below(9));
        assert.equal(x.add_data_file(p, a, q, b), p && q ? 0 : 1);
    },
    state_difference: text('state_difference'),
    stamps_of: text('stamps_of'),
    stamped_with: text('stamped_with'),
    encoded_entity: text('encoded_entity'),
    set_records: text('set_records'),
    input_buffer: () => { const p = x.input_buffer(); if (p) x.apply_input_buffer(); },
    ...Object.fromEntries(['apply_input_buffer', 'step', 'step_raw', 'display_state', 'display_len', 'digest', 'last_str', 'last_len', 'dropped_count', 'dropped',
        'in_use', 'state_hash', 'state_text', 'state_by_name', 'check_lists', 'list_forms', 'bridge_reset', 'bridge_components', 'bridge_encode', 'died', 'entity_count', 'hashes', 'time_now', 'displayed', 'answers', 'apply_as_ts'].map(f => [f, () => x[f]()])),
    ...Object.fromEntries(['apply_recorded', 'apply_player_records', 'check_player_records', 'raw_steps', 'snapshot', 'restore', 'forget_unused', 'trace_line', 'digest_line',
        'bridge_events', 'bridge_events_after'].map(f => [f, () => x[f](number())])),
};
// (Those a room calls all the time, more often than those that begin it.)
const often = ['step', 'step', 'snapshot', 'restore', 'apply_recorded', 'apply_recorded', 'apply_player_records', 'apply_input_buffer', 'step_raw'];
const all = Object.keys(x).filter(f => typeof x[f] === 'function');
for (const f of all) assert.ok(calls[f], `no call of ${f} here`);
const order = [], N = 6000;
for (let i = 0; i < N; i++) {
    const f = below(3) ? one(often.filter(f => x[f])) : one(all);
    // (A load costs more than all the rest.)
    if (/^load_(bundle|tables|room)/.test(f) && below(8)) continue;
    order.push(f);
    try { calls[f](); } catch (e) {
        throw new Error(`seed ${seed}, call ${i}: ${order.slice(-12).join(', ')}: ${e.message}`);
    }
}
for (const load of [[['load_bundle', 0]], [['load_tables', 2], ['load_room', 3]]]) {
    for (const [call, k] of [...load, ['load_inputs', 1]]) assert.equal(pass(x, call, texts[k]), 0, why(x));
    assert.deepEqual(run(x, 0, 200).slice(60), want, 'the next room');
}
console.log(`WASM ORDER OK: ${order.length} calls of ${all.length} exports, seed ${seed}`);
console.log(`WASM REFUSALS OK: ${Object.keys(refused).length} refused, ${Object.keys(dropped).length} dropped, nothing changed`);
