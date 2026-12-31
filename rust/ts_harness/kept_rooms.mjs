#!/usr/bin/env node
// One wasm engine kept over many rooms, with a display that hears of them at odd moments:
//   node ts_harness/kept_rooms.mjs <sim_wasm.wasm (features bridge)> <dir of rooms made by kept_ref.mjs> [--seed 1] [--rooms 20] [--ticks 250] [--only a,b] [--seconds 50] [--log]
// Rooms come in a drawn order, on shared tables where they can (load_tables/load_room), else whole. In each, drawn from the seed: rollbacks over true, guessed,
// late and broken inputs, frames that skip ticks, forget_unused before or after a message and twice, bridge_reset, refused loads of every kind, tables changed for
// others, memory written over; and it ends anywhere: at its end, within a tick, on a way that was given up, after something refused.
// After every true tick: the digest is TypeScript's (ref.v8). At every message: what the display holds is what a new DeltaFrameEncoder of TypeScript's tells, the
// events are TypeScript's, nothing is told that did not change. Every few ticks: the state by name is that of an engine that had no other room and never went back.
import './own_checkout.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import v8 from 'node:v8';
import { execFileSync } from 'node:child_process';
import { plainText, roomText, tablesText } from './bundle_text.mjs';
import { loadWasmEngine } from './wasm_engine.mjs';
import { draws } from './late_room.mjs';
import { isOfTs } from './refused_alone.mjs';
import { overwrite } from './display.mjs';
import { FrameDecoder } from 'nova/dist/src/rust_engine/frame_decoder.js';
import { componentNames, copyMessage } from 'nova/dist/src/rust_engine/frame_message.js';
import { canon, entityText, eventText, sha, shotsText, timeText } from './kept_ref.mjs';

const args = process.argv.slice(2), opt = (n, d) => { const i = args.indexOf(n); return i < 0 ? d : args.splice(i, 2)[1]; }, flag = n => { const i = args.indexOf(n); return i >= 0 && !!args.splice(i, 1); };
const SEED = +opt('--seed', 1), ROOMS = +opt('--rooms', 20), TICKS = +opt('--ticks', 250), ONLY = opt('--only'), HOT = flag('--hot'), OF = opt('--of'), SECONDS = +opt('--seconds', 50), LOG = flag('--log'), PLAIN = flag('--plain'), MEMORY = flag('--memory'), FULL = flag('--full');
const [WASM, DIR] = args, wasm = await WebAssembly.compile(fs.readFileSync(WASM)), rand = draws(SEED), began = Date.now();
const odds = p => rand() < p, int = (a, b) => a + Math.floor(rand() * (b - a + 1)), pick = l => l[int(0, l.length - 1)];
const hash = t => createHash('sha1').update(t).digest('base64');

const names = (ONLY ? ONLY.split(',') : fs.readdirSync(DIR)).filter(n => fs.existsSync(path.join(DIR, n, 'ref.v8'))).sort();
const cache = new Map(), groups = new Map();
function room(name) {
    if (cache.has(name)) return cache.get(name);
    const read = f => fs.readFileSync(path.join(DIR, name, f), 'utf8'), whole = read('bundle.json'), bundle = JSON.parse(whole), inputs = JSON.parse(read('inputs.json'));
    const r = { name, whole, bundle, room: roomText(bundle), tables: tablesText(bundle), inputs, ref: v8.deserialize(fs.readFileSync(path.join(DIR, name, 'ref.v8'))), n: 0 };
    r.n = r.ref.length - 1;
    r.written = new Map((inputs.records ?? []).map(x => [x, plainText(x)]));
    r.head = plainText({ ships: inputs.ships, frames: [] }).slice(0, -1);
    r.log = records => `${r.head},"records":[${records.map(x => r.written.get(x) ?? plainText(x)).join()}]}`;
    r.records = inputs.records ?? [];
    r.states = undefined;
    if (cache.size > 40) cache.delete(cache.keys().next().value);
    cache.set(name, r);
    return r;
}
const tick = (e, r, t, frame = r.inputs.frames[t]) => {
    if (r.inputs.ships.length) e.applyFrame(frame);
    return e.exports.apply_player_records(t) ? `stuck: ${e.why()}` : JSON.stringify(e.dropped());
};
/**
 * TS's digest of tick `t`, as the engine has to say it. While a room remembers ships that it turned away the engine mixes them in behind (sim::digest), which TS does not know: so to TS's own hash
 * their list is added here, and nothing of the engine's digest is taken over. The engine of its own must have TS's hash bare, too.
 */
function likeTs(e, r, t) {
    const line = JSON.parse(e.digestLine(t)), ts = r.ref[t].digest >>> 0;
    if (parseInt(line.hash, 16) !== ts) throw new Error(`${r.name}: an engine of its own is not TS's at tick ${t}`);
    if (!line.turnedAway) return;
    const mix = (h, v) => Math.imul(h ^ v, 0x01000193) >>> 0, text = (h, s) => { for (let k = 0; k < 32; k += 8) h = mix(h, s.length >>> k & 255); for (let i = 0; i < s.length; i++) h = mix(h, s.charCodeAt(i)); return h; };
    r.ref[t].digest = line.turnedAway.flat().reduce((h, s) => text(mix(h, 7), s), text(ts, 'turnedAway'));
    if (!r.away) { r.away = true; count['rooms with ships turned away'] = (count['rooms with ships turned away'] ?? 0) + 1; }
}
/** The state by name after each tick, and what each tick's inputs came to, in an engine of its own. */
async function states(r, n) {
    if (r.states) return r.states;
    const e = await loadWasmEngine(wasm), out = [];
    e.loadBundle(r.whole);
    e.loadInputs(r.log(r.records));
    const dropped = [];
    likeTs(e, r, 0);
    out.push({ state: hash(e.stateByName()), said: '' });
    r.hot = new Map(); // tick -> what limit is met or left in it
    let forms = e.listForms(), was = [0, 0];
    const ships = () => { const d = e.displayState(); let k = 0; for (let i = 2; i < d.length; i += 5) k += d[i] === 0; return k; };
    let had = ships();
    const heat = (t, what) => r.hot.set(t, [...(r.hot.get(t) ?? []), what]);
    for (let t = 0; t < n; t++) { const said = tick(e, r, t); dropped.push(...e.dropped()); e.step(); likeTs(e, r, t + 1);
        const now = e.listForms(), beams = r.ref[t + 1].entities.filter(([u]) => u.includes(':beam:')).length, shots = r.ref[t + 1].nShots;
        for (const [k, big] of now) if (big !== (forms.get(k) ?? false)) heat(t, `list ${k.split('\t')[1]} ${big ? 'out' : 'back'}`);
        // (Given up as a whole, as the way of a jump is at its end.)
        for (const [k, big] of forms) if (big && !now.has(k)) heat(t, `list ${k.split('\t')[1]} gone`);
        forms = now;
        const crew = ships();
        for (const cap of [55, 64, 110, 128]) if ((crew >= cap) !== (had >= cap)) heat(t, `ships ${crew >= cap ? 'reach' : 'fall from'} ${cap}`);
        had = crew;
        for (const [k, name, cap, of] of [[0, 'shots', 128, shots], [1, 'beams', 64, beams]]) { if ((of >= cap) !== (was[k] >= cap)) heat(t, `${name} ${of >= cap ? 'at the cap' : 'under it again'}`); was[k] = of; } out.push({ said, state: (t + 1) % 5 === 0 ? hash(e.stateByName()) : undefined }); }
    // Each input that it drops is on the room's list (dropped.mjs), or TS drops it itself (refused_alone.mjs); and none of the list is missing: TS played the room without those.
    const row = d => JSON.stringify([d.tick, d.peer, d.input, d.kind]), less = (r.inputs.dropped ?? []).filter(d => d.tick < n).map(row), some = l => l.slice(0, 3).join(' ') || 'nothing';
    // (Each row of the list is good for one.)
    const more = dropped.filter(d => { const k = less.indexOf(row(d)); if (k >= 0) less.splice(k, 1); return k < 0 && !isOfTs(d); }).map(row);
    if (more.length || less.length) throw new Error(`${r.name}: beside the list an engine of its own drops ${some(more)}; of the list it does not drop ${some(less)}`);
    return r.states = out;
}

class Shown {
    constructor(e) { this.x = e.exports; this.decoder = new FrameDecoder(componentNames(this.x), id => id); this.entities = new Map(); this.over = false; }
    /** The engine forgets what it has told: its next message has everything, and replaces what is here. */
    startOver() { this.x.bridge_reset(); this.over = true; }
    tell(between) {
        const out = this.x.bridge_encode();
        if (out === 0) copyMessage(this.x, out);
        between?.();
        const f = this.decoder.decode(copyMessage(this.x, out)), idle = [];
        for (const u of f.removed) if (!this.entities.delete(u)) throw new Error(`${u} is taken from the display, which does not have it`);
        for (const [u, { name, components }] of f.added) {
            if (this.entities.has(u) && !this.over) throw new Error(`${u} is added, and the display has it`);
            this.entities.set(u, { name, components: new Map(components) });
        }
        for (const [u, c] of f.changed) {
            const e = this.entities.get(u);
            if (!e) throw new Error(`${u} changes, which the display does not have`);
            if ('name' in c) { if (c.name === e.name) idle.push(`${u} its name`); e.name = c.name; }
            for (const [k, v] of c.changed) { if (e.components.has(k) && canon(e.components.get(k)) === canon(v)) idle.push(`${u} ${k}`); e.components.set(k, v); }
            for (const k of c.removed) if (!e.components.delete(k)) throw new Error(`${k} is taken from ${u}, which has none in the display`);
        }
        this.over = false;
        return { ...f, idle };
    }
}

const eng = await loadWasmEngine(wasm), x = eng.exports, count = {}, did = [];
const op = (what, more = '') => { count[what] = (count[what] ?? 0) + 1; did.push(`${what} ${more}`); if (LOG) console.log(what, more); if (did.length > 60) did.shift(); };
class Unlike extends Error { }
const must = (ok, what) => { if (!ok) throw new Unlike(typeof what === 'function' ? what() : what); };
let current = '', shown = new Shown(eng), tablesNow, rooms = 0, ticks = 0, told = 0;
const memory = [];

/** Something refused, whatever runs. */
function refusal(r) {
    const other = room(pick(names)), kind = pick(['json', 'late', 'dataId', 'empty', 'tables', 'whole']);
    const before = x.digest();
    let took = true;
    try {
        if (kind === 'json') eng.loadBundle(r.whole.slice(0, int(1, r.whole.length - 2)));
        else if (kind === 'empty') eng.loadRoom('{}');
        else if (kind === 'tables') eng.loadTables(other.tables.slice(0, -5));
        else if (kind === 'dataId') { if (tablesNow === undefined || r.tables === tablesNow) { eng.loadRoom(roomText({ ...r.bundle }).replace(/"dataId":"./, '"dataId":"x')); } else eng.loadRoom(r.room); }
        else {
            const b = JSON.parse(other.whole), has = b.baseline ?? b.genesis;
            has.entities.push(has.entities[0]); // (There twice: refused at the end of all.)
            if (kind === 'whole' || other.tables !== tablesNow) eng.loadBundle(plainText(b)); else eng.loadRoom(roomText(b));
        }
    } catch (e) { if (e instanceof WebAssembly.RuntimeError) throw e; took = false; }
    op('refused load', kind);
    must(!took, `a load that was to be refused was taken: ${kind}`);
    if (!half) must(x.digest() === before, `the room is another after a load was refused (${kind})`);
}
let half = false, ringNow = 0;

/** A record with something broken in it. */
function broken(rec) {
    const r = structuredClone(rec);
    for (let k = int(1, 3); k > 0; k--) {
        let at = r.inputs, key;
        for (;;) {
            const keys = at !== null && typeof at === 'object' ? Object.keys(at) : [];
            if (!keys.length) break;
            key = pick(keys);
            if (at[key] === null || typeof at[key] !== 'object' || odds(0.15)) break;
            at = at[key];
        }
        if (key === undefined || at === null || typeof at !== 'object') continue;
        const v = at[key], how = int(0, 5);
        if (how === 0) delete at[key];
        else if (how === 1) at[key] = pick([null, -1, 1e300, 0.5, '', 'nova:9999', [], {}, true, 2 ** 31, -0]);
        else if (typeof v === 'number') at[key] = pick([v + 1, -v, v * 1e9, v / 3]);
        else if (typeof v === 'string') at[key] = pick([`${v}x`, v.slice(0, -1), 'constructor', '\u{1f680}'.repeat(300)]);
        else if (Array.isArray(v)) v.push(...structuredClone(v).slice(0, 3));
        else delete at[key];
    }
    if (Array.isArray(r.inputs)) r.inputs = Array.from(r.inputs, x => x ?? {});
    return r;
}

async function play(r) {
    if (ringNow >= 500) count['loaded over a full ring'] = (count['loaded over a full ring'] ?? 0) + 1;
    ringNow = 0;
    const n = Math.min(r.n, TICKS), end = FULL || odds(0.3) ? n : int(1, n), alone = await states(r, n), RING = FULL ? 511 : pick([8, 40, 200, 360, 511]);
    // How it comes in.
    if (odds(0.2)) refusal(r);
    if (r.tables === tablesNow || odds(0.6)) {
        if (r.tables !== tablesNow) { eng.loadTables(r.tables); tablesNow = r.tables; op('tables'); }
        else op('same tables');
        if (odds(0.1)) refusal(r);
        eng.loadRoom(r.room);
    } else { eng.loadBundle(r.whole); op('whole bundle'); }
    op('room', r.name);
    half = false;
    current = r.name;
    // (What the last room kept is nobody's.)
    must(x.restore(int(0, 511)) === 1 && /empty/.test(eng.why()), 'a snapshot of the room before is there');
    must(x.apply_recorded(1) === 1, 'the log of the room before is there');
    eng.loadInputs(r.log(r.records));
    shown = new Shown(eng);
    const forgets = FULL ? 0.001 : pick([0.12, 0.12, 0.005]);
    const FRAMES = pick([0.9, 0.55, 0.3, 0.1]);
    /** What the next message has to tell: [tick, event]. `lastTold`: up to there the display has had them (simulation_bridge_host.ts `eventsForwardedThrough`). */
    let expect = [], freed = false, lastTold = 0, given = false;
    const T0 = JSON.parse(r.ref[0].time)[3], listen = () => eng.call('bridge_events_after', T0 + lastTold);
    /** slot -> tick, of the true states. */
    const held = new Map(), aside = new Set();
    let floor = 0, seenAt = -1;
    const save = t => { eng.call('snapshot', t % RING); held.set(t % RING, t); aside.delete(t % RING); ringNow = held.size; };
    const look = (t, when) => {
        const got = x.digest() >>> 0;
        must(got === r.ref[t].digest, () => `${when}: digest at tick ${t}: TS ${r.ref[t].digest}, wasm ${got}`);
        if (alone[t].state && (t % 25 === 0 || when !== 'on')) must(hash(eng.stateByName()) === alone[t].state, () => `${when}: the state at tick ${t} is not that of an engine of its own`);
    };
    const tell = (t, between) => {
        const anew = freed;
        // (What came and went between two messages, and what was gone and is there again: how often it was so.)
        if (seenAt >= 0 && t - seenAt > 1 && t - seenAt < 60) {
            const a = new Set(r.ref[seenAt].entities.map(e => e[0])), z = new Set(r.ref[t].entities.map(e => e[0])), mid = new Set(), gone = new Set();
            for (let u = seenAt + 1; u < t; u++) { const now = new Set(r.ref[u].entities.map(e => e[0])); for (const e of now) if (!a.has(e) && !z.has(e)) mid.add(e); for (const e of a) if (z.has(e) && !now.has(e)) gone.add(e); }
            for (const [k, m] of [['came and went unseen', mid], ['gone and back unseen', gone]]) if (m.size) count[k] = (count[k] ?? 0) + m.size;
        }
        seenAt = t;
        freed = false;
        const f = shown.tell(between), ref = r.ref[t], evs = f.events.map(eventText);
        told++;
        if (t > lastTold) lastTold = t;
        const want = ref.entities;
        for (const [u, h] of want) {
            const e = shown.entities.get(u);
            must(e, () => `tick ${t}: the display lacks ${u}`);
            const text = entityText(e.name, e.components);
            must(sha(text) === h, () => `tick ${t}: ${u} in the display is not TS's: ${text}\n  TS: ${tsSays(r, t, u)}`);
        }
        must(shown.entities.size === want.length, () => `tick ${t}: the display has ${[...shown.entities.keys()].filter(u => !want.some(w => w[0] === u))} too many`);
        must(sha(shotsText(f.packedProjectiles)) === ref.shots, () => `tick ${t}: the shots: ${shotsText(f.packedProjectiles)}\n  TS: ${tsSays(r, t, 'none')}`);
        must(timeText(f.time) === ref.time, () => `tick ${t}: the time ${timeText(f.time)}, TS ${ref.time}`);
        const place = new Map(want.map(([u], k) => [u, k])), order = f.added.map(([u]) => place.get(u));
        must(order.every((p, k) => !k || order[k - 1] < p), () => `tick ${t}: added in another order than the world's`);
        must(evs.join('\n') === expect.map(e => e[1]).join('\n'), () => `tick ${t}: events\n${evs.join('\n')}\n  TS:\n${expect.map(e => e[1]).join('\n')}`);
        must(anew || !f.idle.length, () => `tick ${t}: told though unchanged: ${f.idle.slice(0, 5)}`);
        count['events'] = (count['events'] ?? 0) + evs.length; count['entities told'] = (count['entities told'] ?? 0) + want.length; count['shots told'] = (count['shots told'] ?? 0) + ref.nShots;
        expect = [];
    };
    const step = t => {
        // Tick t -> t + 1, truly.
        listen();
        let had = 0;
        save(t);
        const said = tick(eng, r, t);
        must(said === alone[t + 1].said, () => `tick ${t}: its inputs: ${said}, alone ${alone[t + 1].said}`);
        if (odds(0.02)) { half = true; refusal(r); half = false; }
        if (odds(0.02)) { had = within(t); op('told within a tick'); }
        eng.step();
        ticks++;
        if (t + 1 > lastTold) expect.push(...r.ref[t + 1].events.slice(had).map(e => [t + 1, e]));
    };
    /** A message between a tick's inputs and its step takes the events that waited, and those of the inputs, which are of no tick yet. How many of these. */
    const within = t => {
        const evs = shown.tell().events, early = evs.filter(e => e.tick === undefined).map(eventText), before = evs.filter(e => e.tick !== undefined).map(eventText);
        const noTick = e => canon(JSON.parse(e).with(1, null));
        must(before.join('\n') === expect.map(e => e[1]).join('\n'), () => `within tick ${t}: events\n${before.join('\n')}\n  TS:\n${expect.map(e => e[1]).join('\n')}`);
        must(early.join('\n') === r.ref[t + 1].events.slice(0, early.length).map(noTick).join('\n'), () => `within tick ${t}: events of its inputs\n${early.join('\n')}\n  TS:\n${r.ref[t + 1].events.join('\n')}`);
        count['events of inputs told before their tick'] = (count['events of inputs told before their tick'] ?? 0) + early.length;
        expect = [];
        return early.length;
    };
    const churn = () => { op('memory written over'); overwrite(x, 1500, m => int(0, m - 1)); };
    look(0, 'at the load');
    if (odds(0.8)) tell(0);
    const forget = now => {
        const from = [...held].filter(([, t]) => t >= floor && t <= now).sort((a, b) => a[1] - b[1]);
        if (!from.length) return;
        const [slot, t] = odds(0.5) ? from.at(-1) : pick(from), no = x.forget_unused(slot);
        if (aside.has(slot)) { must(no === 1, 'forget_unused on a snapshot that the room went back to before'); op('forget refused'); return; }
        must(no === 0, () => `forget_unused of tick ${t}: ${eng.why()}`);
        op('forget', t);
        freed = true;
        for (const [s, u] of [...held]) if (s !== slot && (u < t || aside.has(s))) { held.delete(s); aside.delete(s); must(x.restore(s) === 1, 'an emptied snapshot was restored'); }
        floor = t;
    };
    const back = to => {
        const slot = [...held].find(([, t]) => t === to)[0], wasAside = aside.has(slot);
        eng.call('restore', slot);
        expect = expect.filter(e => e[0] <= to);
        for (const [s, t] of held) if (s !== slot && (wasAside || t > to)) aside.add(s);
        aside.delete(slot);
    };
    let t = 0;
    /** The next tick is void, some times over. No input that the engine takes brings that about, as far as is known: only a scratch build with a switch
     *  `void_next` ("void on demand", noted when the tick's systems have all run) comes here. */
    const voids = () => {
        if (!x.void_next || !odds(0.15)) return;
        for (let k = int(1, 3); k; k--) {
            listen();
            if (odds(0.5)) save(t);
            tick(eng, r, t);
            if (odds(0.2)) { shown.tell(); expect = []; op('told within a tick that is void'); }
            x.void_next();
            must(x.step() === 1, 'a tick that was to be void was done');
            op('VOID');
            look(t, 'after a void tick');
            if (odds(0.3)) forget(t);
            if (odds(0.6)) tell(t);
            if (odds(0.3)) refusal(r);
        }
    };
    while (t < end) {
        voids();
        step(t);
        t++;
        look(t, 'on');
        if (PLAIN) { tell(t); continue; }
        // What happens before the next frame.
        if (odds(forgets)) forget(t);
        if (odds(0.14) && held.size > 1) {
            // Back and on again, on the way that is true or on another.
            const can = [...held.values()].filter(u => u >= floor && u < t).sort((a, b) => b - a), near = can.slice(0, pick([1, 3, 8, 60, 511])), hot = near.filter(u => r.hot.has(u)), to = hot.length && odds(0.4) ? pick(hot) : pick(near);
            if (held.size >= 500) count['back with the ring full'] = (count['back with the ring full'] ?? 0) + 1;
            if (to !== undefined && t - to <= 130) {
                const kind = pick(['true', 'true', 'guess', 'late', 'broken']);
                for (let u = to; u < t; u++) for (const what of r.hot.get(u) ?? []) { const k = `BACK OVER ${what}`; count[k] = (count[k] ?? 0) + 1; }
                if (kind !== 'true') {
                    // From `to` on otherwise; then back there. The display hears some of it.
                    back(to);
                    must((x.digest() >>> 0) === r.ref[to].digest, () => `restored to ${to}`);
                    eng.call('snapshot', 511); // (the anchor: it is no part of the ring)
                    // (The display may hear the events of this way: of those ticks it is then told no others.)
                    const heard = odds(0.5);
                    if (heard) { count['ways given up whose events are heard'] = (count['ways given up whose events are heard'] ?? 0) + 1; listen(); } else x.bridge_events(0);
                    let log = r.records;
                    if (kind === 'late') log = r.records.filter(q => q.tick < to || odds(0.4));
                    if (kind === 'broken') log = r.records.map(q => q.tick >= to && odds(0.6) ? broken(q) : q);
                    let loaded = true;
                    if (log !== r.records) freed = true; // (A log that goes, or is refused, takes its names with it.)
                    if (log !== r.records) { try { eng.loadInputs(r.log(log)); } catch (e) { if (e instanceof WebAssembly.RuntimeError) throw e; loaded = false; op('refused log'); } }
                    const far = Math.min(n, to + int(1, 40));
                    for (let u = to; u < far; u++) {
                        const frames = r.inputs.frames;
                        if (r.inputs.ships.length) eng.applyFrame(kind === 'guess' && odds(0.5) ? frames[int(0, frames.length - 1)] : frames[Math.max(0, to - 1)]);
                        if (kind !== 'guess' || odds(0.5)) x.apply_player_records(u);
                        if (x.step()) op('a void tick', eng.why().slice(0, 80));
                        if (odds(0.2)) { shown.tell(); expect = []; if (heard) { lastTold = Math.max(lastTold, u + 1); listen(); } }
                        if (odds(0.03)) shownForget();
                    }
                    if (odds(0.3)) { shown.tell(); expect = []; op('told of a way given up'); }
                    if (odds(0.1)) refusal(r);
                    if (!FULL && odds(0.08)) { given = true; op('ends on a way given up'); return; }
                    if (log !== r.records && loaded) eng.loadInputs(r.log(r.records));
                    eng.call('restore', 511);
                    // (Every snapshot past it is of the room's way before; the engine calls them aside, or stale if the log differed.)
                    for (const [s, u] of [...held]) if (u > to) { held.delete(s); aside.delete(s); } else if (s !== to % RING) { /* before it: good */ }
                    op(`back over ${kind}`, `${t} to ${to}`);
                } else { back(to); op('back', `${t} to ${to}`); }
                const again = t;
                for (let u = to; u < again; u++) { step(u); look(u + 1, 'again'); if (odds(0.03)) tell(u + 1); }
            }
        }
        if (odds(0.02)) refusal(r);
        if (odds(0.02)) { const o = room(pick(names)); eng.loadTables(o.tables); tablesNow = o.tables; op('tables for others'); look(t, 'other tables'); }
        if (odds(0.02)) { let took = true; try { eng.loadInputs(pick(['', '{', '{"ships":[],"frames":[],"records":[{"tick":1}]}', '[]', r.log([...r.records, { tick: 1e9, peerId: 'nobody', seq: 0 }])])); } catch (e) { if (e instanceof WebAssembly.RuntimeError) throw e; took = false; } must(!took, 'a log that was to be refused'); freed = true; op('refused log'); look(t, 'refused log'); }
        if (odds(0.03)) churn();
        if (odds(0.03)) { if (odds(0.5)) { x.bridge_reset(); shown = new Shown(eng); seenAt = -1; op('bridge_reset'); } else { shown.startOver(); op('bridge_reset for the same display'); } }
        // The frame, or none.
        if (odds(FRAMES)) {
            tell(t, odds(FULL ? 0.001 : 0.1) ? () => { forget(t); churn(); } : undefined);
            if (odds(FULL ? 0.001 : 0.1)) { forget(t); if (odds(0.5)) { forget(t); tell(t); op('forget and told twice in a tick'); } }
        }
    }
    if (given) return;
    tell(t);
    must(x.check_lists() === 0, () => `lists: ${eng.why()}`);
    const how = pick(['end', 'half', 'forget', 'refused', 'log']);
    op('ends', how);
    if (how === 'half' && t < n) { tick(eng, r, t); half = true; }
    if (how === 'forget') { eng.call('snapshot', 3); eng.call('forget_unused', 3); }
    if (how === 'refused') refusal(r);
    function shownForget() { if (RING > 510) return; op('forget refused'); must(x.forget_unused(510) === 1, 'an empty slot'); }
}
function tsSays(r, t, u) {
    const scene = path.join(import.meta.dirname, '../scenes', `${r.name}.json`);
    try { return execFileSync('node', [path.join(import.meta.dirname, 'kept_ref.mjs'), scene, path.join(DIR, r.name), '--show', String(t), u], { encoding: 'utf8' }).trim(); } catch { return '(kept_ref.mjs --show)'; }
}

if (HOT) { // (Only says at which ticks a limit is met: name, then ticks of the room's clock, one of each kind; with --of, all of those whose name has that text.)
    for (const name of names) { const r = room(name); await states(r, r.n); const by = new Map(); for (const [t, l] of r.hot) for (const what of l) by.set(what, [...(by.get(what) ?? []), t]);
        if (OF) { console.log(name, [...by].filter(([k]) => k.includes(OF)).flatMap(([, l]) => l).sort((a, b) => a - b).join() || '-'); continue; }
        console.log(name, [...new Set([...by.values()].map(l => pick(l) + 1 + pick([0, 1, 1])))].filter(t => t < r.n).sort((a, b) => a - b).join() || '-', [...by].map(([k, l]) => `${k.replaceAll(' ', '_')}:${l.length}`).join(' ')); }
    process.exit(0);
}
let failed;
const order = [];
for (; rooms < ROOMS && (Date.now() - began) / 1000 < SECONDS; rooms++) {
    // Mostly one more on the same tables, if there is one near.
    const near = [...cache.values()].filter(r => r.tables === tablesNow).map(r => r.name), name = near.length > 1 && odds(0.5) ? pick(near) : pick(names), r = room(name);
    order.push(name);
    try { await play(r); } catch (e) {
        failed = `room ${rooms} (${name}): ${e.message}${e instanceof Unlike ? '' : `\n${e.stack}`}\n  the last it did: ${did.slice(-25).join('; ')}\n  rooms before: ${order.slice(-6).join(', ')}`;
        break;
    }
    if (MEMORY) memory.push([rooms, (x.memory.buffer.byteLength / 2 ** 20).toFixed(1)]);
}
console.log(`${failed ? 'KEPT MISMATCH' : 'KEPT OK'} seed ${SEED}: ${rooms} rooms, ${ticks} true ticks, ${told} messages compared, ${(x.memory.buffer.byteLength / 2 ** 20).toFixed(1)} MiB${failed ? `\n${failed}` : ''}`);
console.log(`  ${Object.entries(count).filter(([k]) => k !== 'room').map(([k, v]) => `${k} ${v}`).join(', ')}`);
if (MEMORY) console.log(`  MiB: ${memory.filter((_, i) => i % Math.ceil(memory.length / 40) === 0).map(m => m.join(':')).join(' ')}`);
process.exit(failed ? 1 : 0);
