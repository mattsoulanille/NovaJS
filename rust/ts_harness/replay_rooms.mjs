#!/usr/bin/env node
// Replays recorded rooms (record_rooms.mjs) in the Rust engine against TS (DESIGN_DERIVE.md section 10,
// "Real client play").
//   node rust/ts_harness/replay_rooms.mjs <nova_sim> <scratch dir> [--baselines N|all] [--parts N] [--keep] [--no-genesis] [--events] <room files...>
//     a JSON line for each start of each room, on stdout; <scratch dir> gets the bundles and inputs
//   node rust/ts_harness/replay_rooms.mjs --report [--require] <file of such lines...>
//
// Input by input: what became of each, applied, dropped or nobody's, and the digest and the keys right after it must be TS's as well, for
// every input there is. So one that the engine lost without a word shows, also where no tick's digest does.
//
// The room is played again in TS from its log, all systems, synthetic set (with the recording's own patches) or the game data that are installed here (real_sessions.mjs), which must give the digests that
// its server recorded. Rust starts with the room as it was after its first tick (what the first pilot joins),
// and once more with each of up to N recorded baselines (what a late joiner gets), and plays the rest of the
// log. Each tick's digest must be TS's.
//
// One reason hides the next, so a room does not end with its first:
//   refused:   what the message names, or the inputs that the engine says it dropped and TS does not, is taken out, and the room tried again; TS then plays the changed log
//   diverged:  Rust starts again with TS's room as it is at the tick that differed (at most `--parts` times)
//
// --events: and from a baseline of TS's room one tick before and one after each of its rare events (RARE below), and from the tick at which such a record came, where it
// came late (`arrived` of the recording). At most four of a kind in a room, spread over it; the row says how many there were.
// --no-genesis: from the baselines alone, for a room whose start is not in its log (scene_room.mjs).
// --keep leaves the bundle and inputs of what Rust could play to the end, as `base`: survey.mjs gives them to the wasm build
// and to the rollback checks.
import './own_checkout.mjs';
import fs from 'node:fs';
import path from 'node:path';
import v8 from 'node:v8';
import { spawnSync } from 'node:child_process';
import { linesOf } from './rerun.mjs';

const args = process.argv.slice(2);
if (args[0] === '--report') {
    const problems = (await import('./report_rooms.mjs')).report(args.slice(1).filter(a => a !== '--require'), args.includes('--require'));
    if (problems.length) console.log(`\n## Not passed\n\n${problems.map(p => `- ${p}`).join('\n')}`);
    process.exit(problems.length ? 1 : 0);
}
const option = (name, otherwise) => { const i = args.indexOf(name); return i < 0 ? otherwise : args.splice(i, 2)[1]; };
const asked = option('--baselines', 1), BASELINES = asked === 'all' ? Infinity : Number(asked), PARTS = Number(option('--parts', 6));
const flag = name => { const i = args.indexOf(name); return i >= 0 && !!args.splice(i, 1); }, KEEP = flag('--keep'), GENESIS = !flag('--no-genesis'), EVENTS = flag('--events');
const [NATIVE, DIR, ...FILES] = args;
if (!FILES.length || !(BASELINES >= 0)) { console.error('usage: replay_rooms.mjs <nova_sim> <scratch dir> [--baselines N|all] [--parts N] <rooms...>'); process.exit(2); }

const { hashSimulationState } = await import('nova/dist/src/nova_plugin/simulation_digest.js');
const { applyInputRecords, applySimulationInputs, InputRefusalResource } = await import('nova/dist/src/communication/simulation_input.js');
const { wireSnapshotWorld } = await import('nova_ecs/plugins/snapshot_plugin');
const { GateTransitEvent, LandEvent } = await import('nova/dist/src/nova_plugin/travel/index.js');
const { ControlledByComponent, findControlledEntity, PlayerEscortComponent } = await import('nova/dist/src/nova_plugin/player/index.js');
const { BayFighterComponent } = await import('nova/dist/src/nova_plugin/escorts/index.js');
const { TimeResource } = await import('nova_ecs/plugins/time_plugin');
const { copyOf, writeBundle, plainText, makeBundle, SLICES } = await import('./scene_world.mjs');
const { stageInputShips } = await import('./missions_scene.mjs');
const { digestFromTokens, digestTokens } = await import('./digest.mjs');
const { crossed } = await import('./wire_baseline.mjs');
const { byHand, byTick, readRoom, useData, worldAt: worldOf } = await import('./room_world.mjs');

const say = console.log;
console.log = console.warn = console.error = console.info = console.debug = () => { };
fs.mkdirSync(DIR, { recursive: true });
let gameData;
const worldAt = (room, start, records) => worldOf(room, start, records, gameData);
const frame = world => world.resources.get(TimeResource).frame;

/** A pilot's keys, as sim::systems::player::input::keys_of has them. */
function keysOf(world, peerId) {
    const found = peerId === undefined ? undefined : findControlledEntity(world, peerId);
    if (!found) return null;
    const of = name => [...found.entity.components].find(([c]) => c.name === name)?.[1];
    const says = v => v === 'start' ? 'start' : v ? 'down' : 'up', stick = of('AnalogControl');
    const all = events => Object.fromEntries([...new Map(events)].map(([k, v]) => [k, says(v)]).sort(([a], [b]) => a < b ? -1 : 1));
    return { keys: all([...of('ShipControlState') ?? []].filter(([, v]) => v)), held: all((of('ShipControlTick')?.held ?? []).map(e => [e.action, e.state])),
        stick: stick ? [stick.heading, stick.throttle] : null };
}
const OF_THE_ROOM = new Set(['addEntity', 'removeEntity', 'removePeer', 'roomSeed', 'roomRules', 'roomSpeed']);
/** applyInputRecords, an input at a time: `told` gets what became of each. */
function applyTold(world, records, told, leftOut) {
    const refused = new Set(), was = world.resources.get(InputRefusalResource);
    world.resources.set(InputRefusalResource, x => { refused.add(x.input); was?.(x); });
    const sorted = [...records].sort((a, b) => (a.peerId ?? '') !== (b.peerId ?? '') ? (a.peerId ?? '') < (b.peerId ?? '') ? -1 : 1 : (a.seq ?? -1) - (b.seq ?? -1));
    for (const r of sorted) for (const [k, input] of r.inputs.entries()) {
        refused.clear();
        const nobody = !OF_THE_ROOM.has(input.kind) && !findControlledEntity(world, r.peerId);
        applySimulationInputs(world, [structuredClone(input)], r.peerId, { tick: r.tick, seq: r.seq });
        told.push({ tick: r.tick, peer: r.peerId ?? '', seq: r.seq ?? null, input: k, kind: input.kind, done: nobody ? 'nobody' : refused.has('addEntity') || input.kind === 'addEntity' && leftOut(r, k, 'addEntity') ? 'dropped' : 'applied',
            digest: hashSimulationState(world).hash, keys: keysOf(world, r.peerId) });
    }
    if (was) world.resources.set(InputRefusalResource, was); else world.resources.delete(InputRefusalResource);
}

/** Plays `world` through tick `to`; `each(world, tick)` after each tick. `patches`: see patchFor. */
function play(world, by, to, each, patches = [], told, leftOut) {
    // (What is taken out was never there: no DeleteEvent is to come of it in TS alone.)
    const patch = () => { for (const p of patches) if (p.at === frame(world)) { p.apply(world); world.clearEventQueue(); } };
    patch();
    while (frame(world) < to) {
        const records = by.get(frame(world) + 1);
        if (records && told) applyTold(world, records, told, leftOut); else if (records) applyInputRecords(world, structuredClone(records));
        world.step();
        patch();
        each?.(world, frame(world));
    }
}

/** What the engine says to bundle and inputs: its digests by tick, the inputs it dropped, and the message it ended with. */
function native(file) {
    const digest = `${file}.digest.jsonl`, rows = `${file}.dropped.jsonl`, each = `${file}.told.jsonl`;
    for (const f of [digest, rows, each]) fs.rmSync(f, { force: true });
    const r = spawnSync(NATIVE, ['run', `${file}.bundle.json`, `${file}.inputs.json`, '/dev/null', '--digest', digest, '--digest-every', '1', '--dropped', rows, '--inputs-told', each],
        { encoding: 'utf8', maxBuffer: 1 << 28 });
    const said = r.status === 0 ? undefined : r.signal ? `killed: ${r.signal}`
        : (r.stderr + r.stdout).trim().split('\n').filter(l => l && !/RUST_BACKTRACE/.test(l)).join(' | ').slice(0, 600);
    const hashes = fs.existsSync(digest) ? linesOf(digest, l => l.endsWith('}') ? JSON.parse(l).hash : undefined).filter(h => h !== undefined) : [];
    const dropped = fs.existsSync(rows) ? fs.readFileSync(rows, 'utf8').split('\n').filter(l => l.endsWith('}')).map(l => JSON.parse(l)) : [];
    const told = fs.existsSync(each) ? fs.readFileSync(each, 'utf8').split('\n').filter(l => l.endsWith('}')).map(l => JSON.parse(l)) : [];
    for (const f of [digest, rows, each]) fs.rmSync(f, { force: true });
    return { said, lines: r.stderr.trim().split('\n'), panic: /panicked|void|killed/.test(said ?? ''), hashes, dropped, told };
}

/** The components whose value differs at `tick` of the replay, [[uuid, component, TS, Rust], ...]. */
function differences(world, file, tick) {
    const r = spawnSync(NATIVE, ['digest-tokens', `${file}.bundle.json`, `${file}.inputs.json`, String(tick)], { encoding: 'utf8', maxBuffer: 1 << 28 });
    if (r.status !== 0) return [['?', 'digest-tokens', '', r.stderr.slice(-300)]];
    const ts = digestTokens(world), rs = JSON.parse(r.stdout), out = [], show = t => JSON.stringify(t);
    for (const a of ts.resources) {
        const b = rs.resources.find(x => x.name === a.name);
        if (show(a.tokens) !== show(b?.tokens)) out.push(['resource', a.name, show(a.tokens), show(b?.tokens)]);
    }
    if (digestFromTokens(ts).hash !== hashSimulationState(world).hash) out.push(['digest', "TS's own tokens do not give its digest", '', '']);
    const of = d => new Map(d.entities.map(e => [e.uuid, e]));
    const [A, B] = [of(ts), of(rs)];
    for (const uuid of new Set([...A.keys(), ...B.keys()])) {
        const a = A.get(uuid), b = B.get(uuid);
        if (!a || !b) { out.push([uuid, 'the entity', a ? 'there' : 'not there', b ? 'there' : 'not there']); continue; }
        if ((a.name ?? null) !== (b.name ?? null)) out.push([uuid, 'its name', String(a.name), String(b.name)]);
        const [ca, cb] = [a, b].map(e => new Map(e.comps.map(c => [c.name, c.tokens])));
        for (const name of new Set([...ca.keys(), ...cb.keys()])) {
            const [x, y] = [ca.get(name), cb.get(name)];
            if (show(x) === show(y)) continue;
            let k = 0;
            while (x && y && k < x.length && show(x[k]) === show(y[k])) k++;
            out.push([uuid, name, x ? show(x.slice(Math.max(0, k - 2), k + 3)) : 'not there', y ? show(y.slice(Math.max(0, k - 2), k + 3)) : 'not there']);
        }
    }
    return out;
}

const componentsOf = input => (input.entity?.components ?? []).map(([name]) => name);

/** Takes out what a refusal names. Returns what it took, or undefined. */
function takeOut(message, records) {
    const inputs = records.flatMap(r => r.inputs);
    const drop = (what, test) => {
        let n = 0;
        for (const r of records) { const kept = r.inputs.filter(i => !test(i)); n += r.inputs.length - kept.length; r.inputs = kept; }
        return n ? { what, inputs: n } : undefined;
    };
    const [, uuid] = message.match(/addEntity of (.+?): /) ?? message.match(/an input that brings (.+?) is refused/) ?? [];
    if (/record \["[^"]+",-0\.0\]/.test(message)) {
        let n = 0;
        for (const i of inputs) for (const [c, v] of i.entity?.components ?? []) {
            if (c === 'SystemLegalRecords' && v.some(r => Object.is(r[1], -0))) { n++; for (const r of v) r[1] += 0; }
        }
        return n ? { what: 'the sign of a record of -0', inputs: n } : undefined;
    }
    // Any other message about a ship: the component it names, else the ship.
    const ships = inputs.filter(i => i.kind === 'addEntity' && (uuid === undefined ? message.includes(i.uuid) : i.uuid === uuid));
    if (ships.length) {
        const named = [...new Set(ships.flatMap(componentsOf))].filter(c => new RegExp(`\\b${c.replace(/Component$/, '')}(Component)?\\b`).test(message));
        if (uuid === undefined && named.length) {
            for (const s of ships) s.entity.components = s.entity.components.filter(([c]) => !named.includes(c));
            return { what: named.join('+'), inputs: ships.length };
        }
        return drop('the ship', i => ships.includes(i));
    }
    const kind = message.match(/input kind "(\w+)"/)?.[1] ?? inputs.map(i => i.kind).find(x => new RegExp(`\\b${x}\\b`).test(message));
    const action = message.match(/control action "(\w+)"/)?.[1];
    if (action) {
        let n = 0;
        for (const i of inputs) if (i.kind === 'control') { const m = i.events.length; i.events = i.events.filter(e => e.action !== action); n += m - i.events.length; }
        return n ? { what: `key ${action}`, inputs: n } : undefined;
    }
    return kind && kind !== 'addEntity' ? drop(`every ${kind}`, i => i.kind === kind) : undefined;
}

/** What a refusal of the room itself (not of an input) names, taken out of TS's room at tick `at`: a reference to
 * something that is gone, else the entity. */
function patchFor(message, world, at) {
    const field = message.match(/(\w+): unknown uuid /)?.[1] ?? message.match(/: NpcState\.(\w+) names unknown/)?.[1];
    if (field) return { at, what: `every ${field} that names what is gone`, apply: w => {
        const forget = (v, depth = 0) => {
            if (v === null || typeof v !== 'object' || depth > 6) return;
            if (v instanceof Map) { for (const x of v.values()) forget(x, depth + 1); return; }
            for (const k of Object.keys(v)) { if (k === field && typeof v[k] === 'string' && !w.entities.has(v[k])) delete v[k]; else forget(v[k], depth + 1); }
        };
        for (const [, e] of w.entities) for (const [, v] of e.components) forget(v);
    } };
    // (Of every entity that has it: the next message would be the same of the next one.)
    const has = message.match(/ has (?:component )?(\w+)/)?.[1];
    if (has) return { at, what: `${has} of every entity`, apply: w => {
        for (const [, e] of w.entities) for (const [c] of [...e.components]) if (c.name === has) e.components.delete(c);
    } };
    // (A component's name of somebody gone: that component, of every entity whose value names nobody here.)
    const names = message.match(/: (\w+)\.\w+ names unknown/)?.[1] ?? (/: turnTo names unknown/.test(message) ? 'turnTo' : undefined);
    if (names === 'turnTo') return { at, what: 'every turnTo that names what is gone', apply: w => {
        for (const [, e] of w.entities) for (const [c, v] of e.components) if (c.name === 'MovementState' && typeof v.turnTo === 'string' && !w.entities.has(v.turnTo)) delete v.turnTo;
    } };
    if (names) return { at, what: `every ${names} that names what is gone`, apply: w => {
        const gone = v => typeof v === 'string' ? /^[0-9a-f]{8}-|:\w+:\d+$| /.test(v) && !w.entities.has(v) : v !== null && typeof v === 'object' && (v instanceof Map ? [...v.values()] : Object.values(v)).some(gone);
        for (const [, e] of w.entities) for (const [c, v] of [...e.components]) if (c.name.replace(/Component$/, '') === names.replace(/Component$/, '') && gone(v)) e.components.delete(c);
    } };
    if (/lacks DeathAIComponent/.test(message)) return { at, what: "every ship that is neither a pilot nor has DeathAIComponent", apply: w => {
        for (const [u, e] of [...w.entities]) { const has = new Set([...e.components.keys()].map(c => c.name)); if (has.has('Ship') && !has.has('ControlledBy') && !has.has('DeathAIComponent')) w.entities.delete(u); }
    } };
    const uuid = [...world.entities.keys()].filter(u => message.includes(u)).sort((a, b) => b.length - a.length)[0];
    return uuid === undefined ? undefined : { at, what: 'the entity', apply: w => w.entities.delete(uuid) };
}

const RARE = { acceptMission: 'mission accepted', refuseMission: 'mission refused', roomSpeed: 'speed changed' };
/** Said over the radio: to a stellar, to a ship, to an escort of one's own. */
const SAID = { demandTribute: 'tribute demanded', releaseTribute: 'tribute let go', queueSale: 'escort to be sold', queueUpgrade: 'escort to be upgraded', releaseEscort: 'escort released', cancelSale: "an escort's deal taken back", cancelUpgrade: "an escort's deal taken back" };
const rareOf = i => {
    if (i.kind === 'captureShip') return `captured as ${i.capture.escort ? 'escort' : 'ship'}`;
    const { kind, target } = i.action ?? {}, port = target?.startsWith('planet ');
    if (i.kind === 'hail' && kind === 'bribe') return port ? 'a port bribed' : 'mercy paid for';
    if (i.kind === 'hail' && kind === 'lowerPrice') return port ? 'a bribe haggled over' : "a ship's price haggled over";
    // (Which kind of stellar it is, the room's data say.)
    if (i.kind === 'addEntity') { const c = new Map(i.entity.components), out = c.has('ControlledBy') && c.get('GateArrival'); return out ? { out: out.destinationSpob } : undefined; }
    return RARE[i.kind] ?? (i.kind === 'hail' || i.kind === 'escortAction' ? SAID[kind] : undefined);
};
const gateKind = spob => gameData.data.Planet.getCached(spob)?.gate?.kind === 'wormhole' ? 'a wormhole' : 'a gate';
/** What happened in the room, by name: counts of the inputs, TS's events, and of entities that ever had a component. */
function census(from = 0) {
    let tick = from, had = new Map();
    const events = [], count = {}, seen = new Set(), flock = new Map(), gone = new Set(), out = new Set(), ORDERS = ['attack', 'defend', 'formation', 'holdPosition', 'returnToBay'], add = (k, n = 1) => { count[k] = (count[k] ?? 0) + n; };
    return { count, events, watch(world) {
        for (const event of [GateTransitEvent, LandEvent]) world.events.get(event).subscribe(() => add(`event ${event.name}`));
        world.events.get(GateTransitEvent).subscribe(() => events.push({ what: 'into a wormhole', tick: tick + 1 }));
        world.events.get(LandEvent).subscribe(e => { if (gameData.data.Planet.getCached(e.id)?.gate) events.push({ what: 'into a gate', tick: tick + 1 }); });
    }, look(world) {
        for (const [uuid, e] of world.entities) for (const [c] of e.components) {
            const k = `${c.name} ${uuid}`;
            if (!seen.has(k)) { seen.add(k); add(`has ${c.name}`); }
        }
    }, step(world, records = []) {
        tick++;
        // The pilots' escorts and fighters, tick by tick: who gets an order, and how each one goes.
        for (const r of records) for (const i of r.inputs) if (i.kind === 'control') for (const e of i.events) {
            if (e.state === 'start' && ORDERS.includes(e.action) && [...flock.values()].some(f => f.peer === r.peerId)) add(`order ${e.action}`);
        }
        for (const [uuid, f] of flock) {
            const e = world.entities.get(uuid);
            if (e) { f.dying ||= [...e.components.keys()].some(c => /Exploding/.test(c.name)); continue; }
            flock.delete(uuid);
            if (f.dying) add('escort lost'); else gone.add({ ...f, by: tick + 300 });
        }
        // What was said over the radio and had its effect: money gone, a stellar taken or its fleet called out, an escort's deal.
        const now = new Map();
        for (const [, e] of world.entities) {
            const peer = e.components.get(ControlledByComponent)?.peerId;
            if (peer === undefined) continue;
            const c = Object.fromEntries([...e.components].map(([k, v]) => [k.name, v]));
            now.set(peer, { credits: c.Credits?.credits, held: c.DominatedStellars?.size ?? c.DominatedStellars?.length ?? 0 });
        }
        for (const r of records) for (const i of r.inputs) if (i.kind === 'hail') {
            const what = rareOf(i), a = had.get(r.peerId), b = now.get(r.peerId);
            if (!a || !b || typeof what !== 'string') continue;
            if (/paid|bribed/.test(what) && b.credits < a.credits) add(`${what}, and the money gone`);
            if (/tribute/.test(what) && b.held !== a.held) add(`${what}, and the stellar ${b.held > a.held ? 'gives in' : 'free'}`);
            if (what === 'tribute demanded' && b.held === a.held) add([...world.entities.get(i.action.target)?.components.keys() ?? []].some(c => c.name === 'DefenseFleet') ? `${what}, and its fleet out` : `${what}, and laughed at`);
        }
        had = now;
        // (Escorts are away some ticks before the pilot they go with.)
        for (const f of gone) {
            const left = !world.entities.has(f.player);
            if (!left && tick < f.by) continue;
            gone.delete(f);
            add(left ? 'escort leaves' : f.fighter ? 'fighter docked' : 'escort gone, its pilot there');
        }
        // (They come together: the first of them is the event.)
        const own = [...world.entities].filter(([uuid, e]) => !seen.has(`own ${uuid}`) && [...e.components.keys()].some(c => c.name === 'MissionShipComponent')).map(([uuid]) => uuid);
        for (const uuid of own) seen.add(`own ${uuid}`);
        if (own.length) events.push({ what: "a mission's own ship", tick });
        for (const [uuid, e] of world.entities) {
            // A pilot's ship that is off: a client is out of the room some ticks before the room itself comes to the end of the jump,
            // so no log shows a FinishJumpEvent of a real client.
            const jump = e.components.has(ControlledByComponent) && [...e.components].find(([c]) => c.name === 'JumpSequence')?.[1];
            if (jump && jump.stage === 'accelerating' && !out.has(uuid)) { out.add(uuid); add('jump out'); if (jump.via?.length) { add('several systems at once'); events.push({ what: 'several systems at once', tick }); } }
            else if (!jump) out.delete(uuid);
            const escort = e.components.get(PlayerEscortComponent);
            if (!escort || flock.has(uuid)) continue;
            flock.set(uuid, { player: escort.player, peer: world.entities.get(escort.player)?.components.get(ControlledByComponent)?.peerId, fighter: e.components.has(BayFighterComponent) });
        }
        for (const [uuid] of flock) if (!seen.has(`hit ${uuid}`) && [...world.entities.get(uuid).components.keys()].some(c => c.name === 'DamageAttribution')) { seen.add(`hit ${uuid}`); add('escort hit'); }
    }, log(records) {
        const here = new Set(), pilots = new Set(), came = new Map();
        for (const r of records) for (const i of r.inputs) {
            add(`input ${i.kind}`);
            if (i.kind === 'control') for (const e of i.events) if (e.state === 'start') add(`key ${e.action}`);
            if (i.kind === 'captureShip') add(`capture ${i.capture.escort ? 'escort' : 'ship'}`);
            const rare = rareOf(i);
            if (rare) events.push({ what: rare, tick: r.tick, ...(r.arrived > r.tick ? { came: r.arrived } : {}) });
            if (i.kind === 'hail') add(`hail ${i.action.kind}`);
            if (i.kind === 'escortAction') add(`escort ${i.action.kind}`);
            if (i.kind !== 'addEntity') continue;
            const names = componentsOf(i);
            add(names.includes('ControlledBy') ? 'pilot enters' : 'other ship enters');
            const way = names.includes('GateArrival') ? 'by gate' : names.includes('JumpSequence') ? 'by jump' : here.has(i.uuid) ? 'by lift-off' : undefined;
            if (names.includes('ControlledBy')) { came.set(i.uuid, way); if (way) add(`pilot ${way}`); }
            else {
                const escort = i.entity.components.find(([n]) => n === 'PlayerEscort')?.[1];
                // (What has a clock of its old room came with its pilot; the rest is new.)
                // (A lift-off carries no clock, but brings the fleet in the pilot's own record.)
                const by = came.get(escort?.player);
                if (by && (names.includes('CarriedClock') || by === 'by lift-off' && r.inputs.some(x => x.uuid === escort.player))) add(`fleet ${by}`);
                if (escort?.provenance) add(`fleet: ${escort.provenance}`);
                if (names.includes('BayFighterComponent')) add('fleet: fighter');
                if (names.includes('MissionShipComponent')) add('fleet: mission ship');
            }
            if (names.includes('ControlledBy')) { if (here.has(i.uuid)) add('pilot comes back'); here.add(i.uuid); pilots.add(r.peerId); }
            for (const [n, v] of i.entity.components) if (!Array.isArray(v) || v.length) add(`brings ${n}`);
        }
        count.pilots = pilots.size;
    } };
}

async function replay(file, start, name) {
    const room = readRoom(file), T0 = start?.tick ?? 0, END = room.endTick;
    gameData = await useData(room.patches, room.set);
    byHand.clear();
    const out = { room: path.basename(file), label: room.label, system: room.room, set: room.set ?? 'synthetic', from: start ? `baseline ${T0}` : 'genesis', ticks: END - T0, reasons: [], first: undefined };
    const all = room.records.map((r, i) => ({ ...r, inputs: [...r.inputs], ...(room.arrived?.[i] != null ? { arrived: room.arrived[i] } : {}) })), scratch = path.join(DIR, name);
    const played = all.filter(r => r.tick > (start?.tick ?? 0));
    let records = structuredClone(played.map(({ arrived, ...r }) => r));
    out.inputs = records.reduce((n, r) => n + r.inputs.length, 0);
    // Ships with neither ControlledBy nor DeathAIComponent, whom play cannot make (DESIGN_BASELINE.md 2.7): in the baseline, and brought by the log.
    const unended = comps => comps.has('Ship') && !comps.has('ControlledBy') && !comps.has('DeathAIComponent');
    out.unended = [start ? v8.deserialize(start.snapshot).entities.map(e => e.components) : [], records.flatMap(r => r.inputs.flatMap(i => i.entity ? [i.entity.components] : []))]
        .map(list => list.filter(c => unended(new Set(c.map(([name]) => name)))).length);
    const counts = census(start?.tick ?? 0);
    counts.log(played);
    // TS, as recorded.
    let world = await worldAt(room, start, records), by = byTick(records), truth = [], told = [], wrong;
    counts.watch(world);
    // Whom TS itself does not let in, the same way as the engine's rows name them.
    /** A scene says that TS leaves this out, which TS does not always tell. */
    const leftOut = (r, input, kind, uuid) => (room.left_out ?? []).find(d => d.tick === r.tick && d.peer === (r.peerId ?? '') && d.input === input && (d.seq === undefined || r.seq === undefined || d.seq === r.seq) && d.kind === kind && (uuid === undefined || (d.uuid ?? null) === uuid));
    let tsDrops = new Set();
    const rowKey = (tick, peer, seq, kind, uuid) => JSON.stringify([tick, peer ?? '', seq ?? null, kind, uuid]);
    const listen = w => w.resources.set(InputRefusalResource, x => tsDrops.add(rowKey(x.tick, x.peerId, x.seq, x.input, x.uuid)));
    listen(world);
    const hashAll = (w, t) => {
        if (t >= T0) truth[t - T0] = hashSimulationState(w).hash;
        if (room.hashes[t] !== undefined && truth[t - T0] !== undefined && room.hashes[t] !== truth[t - T0]) wrong ??= t;
    };
    hashAll(world, T0);
    play(world, by, END, (w, t) => { hashAll(w, t); counts.step(w, by.get(t)); if (t % 5 === 0) counts.look(w); }, [], told, leftOut);
    out.checked = Object.keys(room.hashes).filter(t => t >= T0 && t <= END).length;
    out.counts = counts.count;
    out.events = counts.events.map(e => e.what.out !== undefined ? { ...e, what: `out of ${gateKind(e.what.out)}` } : e).sort((a, b) => a.tick - b.tick);
    const delays = all.filter(r => r.arrived >= r.tick).map(r => r.arrived - r.tick);
    if (delays.length) Object.assign(out, { late: delays.filter(Boolean).length, latest: Math.max(...delays) });
    if (wrong !== undefined) { out.recordedDiffers = wrong; return out; }

    // Rust, from `at`; TS's truth is replayed when the log has changed.
    const scene = { name, system: room.room, slice: 'missions', players: [], ships: [], npcs: [], ...(room.patches ? { patches: room.patches } : {}) };
    const patches = [];
    let at = T0, changed = false;
    for (let parts = 0, tries = 0; at < END && parts < PARTS && tries < 80; tries++) {
        by = byTick(records);
        world = await worldAt(room, start, records);
        play(world, by, at, undefined, patches);
        const sent = records.filter(r => r.tick > at && r.inputs.length);
        const inputs = { scene: name, ships: [], frames: Array.from({ length: END - at }, () => []),
            records: sent.map(r => ({ ...r, tick: r.tick - at - 1 })) };
        const base = `${scratch}_${at}`;
        const reason = (kind, what, more) => { out.first ??= kind; out.reasons.push({ kind, what, at, ...more }); };
        // In mid-play the engine gets what a TS server would send: `baseline`. (And a dump of the TS joiner who has taken it, to be compared with.)
        // (Of the room's own start that is what the recording has, unless something of it was taken out.)
        const sentNow = () => start && at === T0 && !patches.length ? v8.deserialize(start.snapshot) : wireSnapshotWorld(world);
        const baseline = start || at > T0 ? { tick: at, ...crossed(sentNow(), at) } : undefined;
        const bundleOf = async (world, options) => {
            const bundle = copyOf(await makeBundle(scene, world, gameData, structuredClone(inputs), await stageInputShips(scene, world, gameData, structuredClone(inputs)), options));
            bundle.systemOrder = bundle.systemOrder.filter(s => SLICES.missions.includes(s));
            return bundle;
        };
        let bundle;
        try {
            bundle = await bundleOf(world, { baseline });
        } catch (e) { reason('harness', `the bundle cannot be made: ${String(e.message).slice(0, 200)}`); break; }
        writeBundle(`${base}.bundle.json`, bundle);
        fs.writeFileSync(`${base}.inputs.json`, plainText(inputs));
        const r = native(base);
        const refusal = r.said !== undefined && !r.panic;
        if (baseline && at === T0) out.list ??= refusal && r.hashes.length === 0 ? r.lines.filter(l => !/^and \d+ more, and the last:$/.test(l)) : [];
        if (refusal && r.hashes.length === 0) {
            // (A baseline is refused with all its reasons, a line for each: one at a time.)
            const why = r.lines[0].slice(0, 600), took = takeOut(why, records);
            const patch = took ? undefined : patchFor(why, world, at);
            reason('refused', why, { took: took?.what ?? patch?.what, inputs: took?.inputs, genesis: !!patch });
            if (patch) { patches.push(patch); changed = true; continue; }
            if (!took) break;
            changed = true;
            continue;
        }
        if (baseline && !out.same) {
            const joiner = await worldAt(room, { snapshot: v8.serialize(baseline) }, records);
            writeBundle(`${base}.dump.json`, await bundleOf(joiner));
            const s = spawnSync(NATIVE, ['same-room', `${base}.bundle.json`, `${base}.dump.json`], { encoding: 'utf8', maxBuffer: 1 << 28 });
            for (const f of ['json', 'ships.json']) fs.rmSync(`${base}.dump.${f}`, { force: true });
            out.same = s.status === 0 ? 'yes' : 'no';
            if (s.status !== 0) reason('otherwise', `the baseline is not loaded as TS's joiner has it: ${(s.stderr + s.stdout).trim().slice(0, 400)}`, {});
        }
        if (changed) {
            truth = [];
            told = [];
            tsDrops = new Set();
            const w = await worldAt(room, start, records);
            listen(w);
            const hash = (x, t) => { if (t >= T0) truth[t - T0] = hashSimulationState(x).hash; };
            play(w, by, T0, undefined, patches, told, leftOut);
            hash(w, T0);
            if (T0 < END) play(w, by, END, hash, patches.filter(p => p.at > T0), told, leftOut);
            changed = false;
        }
        const d = r.hashes.findIndex((h, i) => h !== truth[at - T0 + i]);
        // The engine said which inputs it dropped (NO_PANIC.md). Those that TS drops itself are right. The others come out of
        // both, each with its reason, also where every digest is alike: what they did may not be hashed, or show only later.
        // What is still unlike then is a difference. (The input of tick index i first shows in digest i + 1.)
        const both = x => tsDrops.has(rowKey(at + 1 + x.tick, x.peer, x.seq, x.kind, x.uuid))
            || !!leftOut({ tick: at + 1 + x.tick, peerId: x.peer, seq: x.seq ?? undefined }, x.input, x.kind, x.uuid);
        const dropped = r.dropped.filter(x => !both(x) && (d < 0 || x.tick < d));
        const inputOf = x => {
            const of = sent.find(s => s.tick - at - 1 === x.tick && (s.peerId ?? '') === x.peer && (x.seq === undefined || s.seq === x.seq));
            if (!of?.inputs[x.input]) throw new Error(`the engine dropped an input that nobody sent: ${JSON.stringify(x)}`);
            return of.inputs[x.input];
        };
        if (dropped.length) {
            const gone = new Set(), why = new Map();
            for (const x of dropped) {
                gone.add(inputOf(x));
                const key = x.why;
                why.set(key, { tick: Math.min(at + 1 + x.tick, why.get(key)?.tick ?? Infinity), took: x.kind, inputs: (why.get(key)?.inputs ?? 0) + 1 });
            }
            for (const s of records) s.inputs = s.inputs.filter(i => !gone.has(i));
            for (const [what, more] of why) reason('refused', what, more);
            changed = true;
            continue;
        }
        // Every input that both had, one by one (up to the tick that differs, which says no more of them).
        const key = x => JSON.stringify([x.tick, x.peer, x.seq ?? null, x.input]), 
            // (The server's records have no number: two of a tick are told apart by their order.)
            byKey = list => { const met = new Map(); return new Map(list.map(([k, x]) => { const n = met.get(k) ?? 0; met.set(k, n + 1); return [`${k} ${n}`, x]; })); },
            theirs = byKey(told.map(x => [key(x), x])), ours = byKey(r.told.map(x => [key({ ...x, tick: at + 1 + x.tick }), x]));
        const upTo = at + (d >= 0 ? d : r.hashes.length ? r.hashes.length - 1 : 0);
        const wrongs = [...theirs].filter(([, x]) => x.tick > at && x.tick <= upTo).map(([k, x]) => {
            const y = ours.get(k), sort = v => JSON.stringify(v, (_, o) => o && typeof o === 'object' && !Array.isArray(o) ? Object.fromEntries(Object.entries(o).sort(([a], [b]) => a < b ? -1 : 1)) : o);
            // (Whom TS does not let remove a thing it only tells the console; that nothing came of it the digest shows.)
            const silent = y && x.kind === 'removeEntity' && x.done === 'applied' && y.done === 'dropped';
            const what = !y ? 'the engine says nothing of it' : y.done !== x.done && !silent ? `${x.done} in TS, ${y.done} in Rust` : sort(y.keys) !== sort(x.keys) ? `the keys after it are ${sort(x.keys)} in TS, ${sort(y.keys)} in Rust`
                : y.digest !== x.digest ? 'the digest right after it is another' : undefined;
            return what && { x, what };
        }).filter(Boolean);
        const more = [...ours].filter(([k]) => !theirs.has(k)).length;
        out.compared = [...theirs.values()].filter(x => x.tick > at && x.tick <= upTo).length;
        // (Those of the start itself are in what the engine starts from.)
        out.before = {};
        for (const x of records) if (x.tick <= at) for (const i of x.inputs) out.before[i.kind] = (out.before[i.kind] ?? 0) + 1;
        if (more) reason('input', `${more} inputs that TS has not`, {});
        // (After the first that did something else, what follows in its tick may differ for that: a tick at a time.)
        const [first] = wrongs;
        if (first) {
            const { x, what } = first, of = records.find(s => s.tick === x.tick && (s.peerId ?? '') === x.peer && (s.seq ?? null) === x.seq);
            reason('input', `${x.kind}: ${what}`, { tick: x.tick, peer: x.peer, inputs: 1, said: JSON.stringify(of.inputs[x.input]).slice(0, 200), base });
            of.inputs.splice(x.input, 1);
            changed = true;
            continue;
        }
        out.dropped = r.dropped.filter(both).length || undefined;
        if (d >= 0) {
            const w = await worldAt(room, start, records);
            play(w, by, at + d, undefined, patches);
            const diff = differences(w, base, d);
            const near = [...(by.get(at + d) ?? [])].flatMap(x => x.inputs.map(i => i.kind === 'control' ? `keys ${i.events.map(e => e.action + (e.state || '-up'))}` : i.kind === 'addEntity' ? `addEntity ${i.uuid}` : JSON.stringify(i).slice(0, 160)));
            // What a ship brought in this tick, and the engine lost: a room without it is played from the start.
            const lost = diff.length && diff.every(([u, c, , b]) => b === 'not there' && (by.get(at + d) ?? []).some(x => x.inputs.some(i => i.uuid === u && componentsOf(i).includes(c))));
            if (lost) {
                let n = 0;
                const names = new Set(diff.map(x => x[1]));
                for (const r of records) for (const i of r.inputs) if (i.kind === 'addEntity' && componentsOf(i).some(c => names.has(c))) { i.entity.components = i.entity.components.filter(([c]) => !names.has(c)); n++; }
                reason('lost', [...names].join(', '), { tick: at + d, inputs: n, took: [...names].join('+'), base });
                changed = true;
                continue;
            }
            reason('diverged', diff.slice(0, 3).map(([u, c, a, b]) => `${c}`).join(', ') || 'only the digest', { tick: at + d, d, diff: diff.slice(0, 12), near, base });
            parts++;
            at += Math.max(1, d); // (TS's room as it is there)
            continue;
        }
        if (r.said !== undefined) {
            const tick = at + r.hashes.length;
            const took = r.panic ? undefined : takeOut(r.said, records);
            reason(r.panic ? 'panicked' : 'refused in play', r.said, { tick, base, took: took?.what, inputs: took?.inputs,
                near: (by.get(tick) ?? []).flatMap(x => x.inputs.map(i => i.kind)) });
            parts++;
            if (took) { changed = true; continue; }
            at = tick;
            continue;
        }
        if (r.hashes.length !== END - at + 1) throw new Error(`the engine gave ${r.hashes.length} digests for ${END - at + 1}`);
        out.matchedTo = END;
        if (!KEEP) for (const f of ['bundle', 'inputs']) fs.rmSync(`${base}.${f}.json`, { force: true });
        else {
            out.base = base;
            // (For bench/bridge/check.mjs: where TS began.)
            if (!changed && !patches.length && at === T0) { fs.writeFileSync(`${base}.start`, v8.serialize(start ?? null)); out.whole = !out.reasons.length; }
        }
        break;
    }
    out.first ??= 'matched';
    if (byHand.size) out.byHand = [...byHand];
    return out;
}

/** Baselines of TS's room at `ticks`, as its server would have captured them. */
async function captured(room, ticks) {
    gameData = await useData(room.patches, room.set);
    const world = await worldAt(room, undefined, room.records), out = [], last = Math.max(...ticks);
    play(world, byTick(room.records), last, (w, t) => { if (ticks.has(t)) out.push({ tick: t, snapshot: v8.serialize(wireSnapshotWorld(w)) }); });
    return out;
}
/** What starts the rare events ask for: tick -> what for. */
function around(events, end) {
    const kinds = new Map(), starts = new Map();
    for (const e of events) kinds.set(e.what, [...kinds.get(e.what) ?? [], e]);
    for (const [what, list] of kinds) for (const e of list.filter((_, i) => list.length <= 4 || [0, 1, 2, 3].some(k => i === Math.round(k * (list.length - 1) / 3)))) {
        for (const [tick, side] of [[e.tick - 1, 'before'], [e.tick + 1, 'after'], ...(e.came ? [[e.came, 'as it came late:']] : [])]) if (tick > 1 && tick < end) starts.set(tick, [...starts.get(tick) ?? [], `${side} ${what}`]);
    }
    return starts;
}

for (const file of FILES) {
    const room = readRoom(file), name = path.basename(file, '.room');
    // (Spread over the recording, the last one first.)
    const b = room.baselines.filter(x => x.tick < room.endTick), picked = BASELINES ? [...new Set(Array.from({ length: Math.min(BASELINES, b.length) }, (_, i) => b[b.length - 1 - Math.floor(i * b.length / Math.min(BASELINES, b.length))]))] : [];
    const starts = [...(GENESIS ? [undefined] : []), ...picked], asked = new Map();
    for (let k = 0; k < starts.length; k++) {
        const start = starts[k], began = Date.now();
        try {
            const r = await replay(file, start, `${name}_${start?.tick ?? 'g'}`);
            if (EVENTS && !start && r.recordedDiffers === undefined) {
                for (const [t, why] of around(r.events, room.endTick)) asked.set(t, why);
                const fresh = new Set([...asked.keys()].filter(t => !picked.some(p => p.tick === t)));
                if (fresh.size) starts.push(...await captured(room, fresh));
            }
            say(JSON.stringify({ ...r, ...(asked.has(start?.tick) ? { around: asked.get(start.tick) } : {}), seconds: Math.round((Date.now() - began) / 1000) }));
        } catch (e) { say(JSON.stringify({ room: path.basename(file), from: start?.tick ?? 'genesis', failed: e.stack.slice(0, 500) })); }
    }
}
process.exit(0);
