#!/usr/bin/env node
/**
 * One simulation worker through many changes of system, as a page on the Rust
 * engine keeps it (client/kept_worker.ts), against a new worker for each: the
 * first frame, all later ones, what happened in them, and the state must be the
 * same. And it may not grow: at the end it says where its memory settled.
 *
 *   npx turbo run build --filter=nova && npm run build:rust     (in packages/nova)
 *   node scripts/kept_worker_check.mjs [--engine rust|both] [--changes 200] [--seed 66000] [--jobs 3] [--only <n> | --alone] [--bundle]
 *
 * The workers are the build's own bundle (with --bundle, one of dist/src as it
 * is now; with --alone, one worker through all of it, compared with none, which
 * is quicker and enough for the memory) in threads of their own, the synthetic
 * game data come from a server of its own, and this file is the page and the
 * room: it hands out a log that it wrote beforehand, so that both workers play
 * the same ticks whatever the clock says. Each system comes at least once after
 * each other one and after itself. In the systems: a pilot with a fleet who
 * fights, takes a mission, gets ranks and lands just before the end; others who
 * come late, so that it goes back; every third is joined by a baseline.
 *
 * Every fourth change comes in the middle of something: a long run of ticks, a
 * resync that nobody answers, or one whose answer is being replayed. What the
 * page still has for the old system is sent after it, and must do nothing.
 */
import { MessageChannel, Worker } from 'node:worker_threads';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';

const value = (name, or) => process.argv.includes(name) ? process.argv[process.argv.indexOf(name) + 1] : or;
const kind = value('--engine', 'rust'), changes = Number(value('--changes', 200)), SEED = Number(value('--seed', 66000)), jobs = Number(value('--jobs', 3));
const only = process.argv.includes('--alone') ? -1 : value('--only') === undefined ? undefined : Number(value('--only'));
/** What the worker may keep of each system in the second half, in bytes: with
 * 200 changes some 2.5 MB. (The engine takes its memory a MB at a time, so that
 * one late step is no leak; and the modules' caches still fill a little.) */
const LEFT_BY_EACH = 25_000;
/** The draws of the visit after which it is measured: one in which shots burst
 * and land, which is when those modules let go of the worlds before. */
const LIKE = 3;
// (The first: as far as a worker plays that has heard of nothing but the start.)
const WARM = 330, TICKS = WARM + 150, OWN = 'p0';
const NOVA = path.resolve(import.meta.dirname, '..');
const from = file => import(path.join(NOVA, 'dist/src', file));
const real = { ...console };
console.log = console.info = console.warn = console.error = () => { };

const { getSyntheticGameData } = await from('communication/simulation_test_fixture.js');
const { canonical } = await from('communication/core_comparison.js');
const { builtEngineForPage } = await from('rust_engine/built_engine_for_specs.js');
const { KeptWorker } = await from('client/kept_worker.js');
const { MAX_UNCONFIRMED_TICKS } = await from('communication/simulation_bridge_host.js');
const { TypeScriptCore } = await from('communication/typescript_core.js');
const { makeSystem } = await from('nova_plugin/make_system.js');
const { makeNpc } = await from('nova_plugin/npc/npc_plugin.js');
const { ControlledByComponent } = await from('nova_plugin/player/index.js');
const { makeShip } = await from('nova_plugin/ship/index.js');
const { completeEntity } = await from('nova_plugin/spawn/index.js');
const { setupRoutes } = await from('server/setup_routes.js');
const { CommunicatorResource, MultiplayerData } = await import('nova_ecs/plugins/multiplayer_plugin');
const { MockCommunicator } = await import('nova_ecs/plugins/mock_communicator');
const { SerializerResource } = await import('nova_ecs/plugins/serializer_plugin');
const { MovementStateComponent } = await import('nova_ecs/plugins/movement_plugin');
const { Position } = await import('nova_ecs/datatypes/position');
const { Angle } = await import('nova_ecs/datatypes/angle');
const { Vector } = await import('nova_ecs/datatypes/vector');
const Comlink = await import('comlink');

const errors = [];
const fail = (...what) => { real.log("FAILED", ...what, errors.length > 0 ? `\n  the workers said: ${errors.slice(-3).join(" | ")}` : ""); process.exit(1); };
// (A wait for something that never comes says what it was.)
let doing = 'the start', since = Date.now();
const now = what => { doing = what; since = Date.now(); };
setInterval(() => { if (Date.now() - since > 15_000) { fail(`nothing for 15 s since: ${doing}`); } }, 1000).unref();
process.on('unhandledRejection', error => fail('a rejection nobody took:', error?.stack ?? error));

const gameData = await getSyntheticGameData(), ids = await gameData.ids, engine = { kind, ...await builtEngineForPage(gameData) };
const app = express();
setupRoutes(gameData, app, ...['html', 'bundle', 'map', 'worker', 'worker map'].map(name => `/nonexistent/${name}`),
    path.join(NOVA, 'settings'), { wireSendPolicy: 'strict', perfStats: false, byo: false });
const server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
const origin = `http://127.0.0.1:${server.address().port}`;

function draws(seed) {
    let state = Math.imul(seed + 1, 2654435761) | 0;
    const random = () => {
        state = (state + 0x6D2B79F5) | 0;
        let t = Math.imul(state ^ (state >>> 15), state | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    const int = n => Math.floor(random() * n);
    return { random, int, pick: list => list[int(list.length)] };
}

// ------------------------------------------------------------- what is visited

/** Each system after each other one and after itself, once; and on by lot. */
function systemsInTurn() {
    const all = [...ids.System].sort(), { random, pick } = draws(SEED), ways = new Map(all.map(from =>
        [from, all.map(to => [random(), to]).sort().map(([, to]) => to)])), order = [], open = [all[0]];
    // (As many ways lead in as out, everywhere: there is a round trip over all.)
    while (open.length > 0) {
        const to = ways.get(open.at(-1)).pop();
        if (to === undefined) { order.unshift(open.pop()); } else { open.push(to); }
    }
    if (order.length > changes + 1) { fail(`${changes} changes are too few: all ways need ${order.length - 1}`); }
    while (order.length <= changes) { order.push(pick(all)); }
    return order;
}

const worlds = new Map();
/** A world to make ships in. */
async function worldOf(system) {
    if (!worlds.has(system)) {
        const world = await makeSystem(system, gameData, 'worker');
        world.resources.set(CommunicatorResource, new MockCommunicator('server'));
        worlds.set(system, world);
    }
    return worlds.get(system);
}

/** What happens there, by the log of a room: the same each time it is asked.
 * With `like`, as in every visit that has it. */
async function visit(n, system, like) {
    const { random, int, pick } = draws(like ?? SEED * 1000 + n), odd = (like ?? n) % 2, world = await worldOf(system), serializer = world.resources.get(SerializerResource);
    const planets = [...world.entities.keys()].filter(uuid => uuid.startsWith('planet ')), home = world.entities.get(planets[0])?.components.get(MovementStateComponent)?.position;
    const ship = async (id, { owner, pilot, npc, at, more = {} } = {}) => {
        const made = (npc ? makeNpc : makeShip)(await gameData.data.Ship.get(id));
        if (pilot) { made.components.set(ControlledByComponent, { peerId: pilot }); }
        if (owner) { made.components.set(MultiplayerData, { owner }); }
        made.components.set(MovementStateComponent, { accelerating: 0, position: at ?? new Position(int(900) - 450, int(900) - 450), rotation: new Angle(int(6)),
            turnBack: false, turning: 0, velocity: new Vector(0, 0) });
        for (const [name, encoded] of Object.entries(more)) {
            made.components.set(...serializer.decodeComponent(name, encoded).right);
        }
        await completeEntity(world, made);
        return structuredClone(serializer.encode(made));
    };
    const escort = slot => ({ FormationComponent: { leader: 'me', slot }, EscortCommand: { command: 'formation' }, FiringGroup: { group: 'me' },
        PlayerEscort: { player: 'me', parent: 'me', provenance: pick(['hired', 'captured']), deal: { kind: 'none' } } });
    const key = (action, state = 'start') => ({ kind: 'control', events: [{ action, state }] });
    const records = [], seqs = new Map();
    const put = (tick, peerId, ...inputs) => {
        const seq = seqs.get(peerId) ?? 0;
        seqs.set(peerId, seq + 1);
        records.push({ tick, peerId, seq, inputs });
    };
    const mission = { acceptedDay: 0, acceptedAt: 'planet nova:128', travelPlanet: null, returnPlanet: null, cargoType: -1, cargoQty: 0, cargoLoaded: false, travelDone: false, deadlineDay: null,
        id: 'nova:900', shipObjective: { goal: 0, systemId: null, shipStart: 0, behavior: 1, dudeId: 'nova:128', total: 1, satisfied: 0, complete: false, failed: false, shipDonePending: false, live: [] } };
    const begins = 2 + int(6), hull = pick(ids.Ship);
    // (Where it can land, at rest: the key is enough.)
    put(begins, OWN, { kind: 'addEntity', uuid: 'me', entity: await ship(hull, { owner: OWN, pilot: OWN, at: home && new Position(home.x, home.y) }) },
        ...await Promise.all([0, 1, 2].slice(0, int(4)).map(async slot => ({ kind: 'addEntity', uuid: `wing ${slot}`, entity: await ship(pick(ids.Ship), { owner: OWN, npc: true, more: escort(slot) }) }))));
    for (let i = 0; i < 2 + int(3); i++) {
        put(3 + int(40), 'p1', { kind: 'addEntity', uuid: `foe ${i}`, entity: await ship(pick(ids.Ship), { owner: 'p1', npc: true }) });
    }
    put(begins + 2, OWN, { kind: 'acceptMission', accepted: { missionId: 'nova:900', mission, creditsDelta: 500 + n, bitsSet: [int(50), 100 + int(50)], ranksGranted: [pick(ids.Rank)],
        ships: [{ uuid: 'goal', entity: await ship(pick(ids.Ship), { npc: true, more: { MissionShipComponent: { mission: 'nova:900', owner: 'me' } } }) }] } });
    for (let tick = begins + 4; tick < TICKS - 30; tick += 3 + int(20)) {
        put(tick, OWN, key(pick(['accelerate', 'turnLeft', 'turnRight', 'firePrimary', 'firePrimary', 'fireSecondary', 'nextSecondary', 'nearestTarget', 'nextTarget', 'attack', 'defend', 'formation', 'afterburner', 'cloak']), pick(['start', 'start', false])));
    }
    if (random() < 0.5) { put(TICKS - 40, OWN, { kind: 'abortMission', aborted: { missionId: 'nova:900', ranksGranted: [pick(ids.Rank)], creditsDelta: -5 } }); }
    // The landing just before the end: every second time at once, otherwise by the autopilot.
    if (planets.length > 0) {
        if (odd) { put(begins + 1, OWN, { kind: 'setPlanetTarget', target: planets[0] }); }
        for (let tick = TICKS - 24; tick < TICKS; tick += 8) { put(tick, OWN, odd ? key('land') : { kind: 'autopilot', target: planets[0] }); }
    }
    // Those who are heard of late. (In a hull whose data are there: how long it took to get them would count.)
    const late = [];
    for (let i = 0; i < 3; i++) {
        const known = WARM + 20 + 50 * i;
        late.push({ known, record: { tick: known - int(18), peerId: 'p2', seq: i, inputs: i === 0
            ? [{ kind: 'addEntity', uuid: 'late', entity: await ship(hull, { owner: 'p2', pilot: 'p2' }) }] : [key(pick(['accelerate', 'turnLeft', 'firePrimary']))] } });
    }
    records.sort((a, b) => a.tick - b.tick);
    let baseline;
    if (like === undefined && n % 3 === 2) {
        const world = await makeSystem(system, gameData, 'worker');
        world.resources.set(CommunicatorResource, new MockCommunicator('server'));
        const core = new TypeScriptCore(world, gameData, { capacity: 60, packProjectiles: true, listener: { wantsEvents: () => false, event() { }, died() { }, checkpoint() { } } });
        await core.staging.records(records);
        for (const record of records) { core.setInputs(record.tick, [...core.getInputs(record.tick) ?? [], record]); }
        await core.fastForward(59);
        core.step();
        const at = core.checkpoints().at(-1);
        baseline = { tick: at.tick, snapshot: structuredClone(at.encode()) };
        core.close();
    }
    return { n, system, records, late, baseline, timeline: `room ${n}`, disturb: like === undefined && n % 4 === 3 ? ['steps', 'resync', 'replay'][(n >> 2) % 3] : undefined };
}

// ------------------------------------------------------------------- a worker

let bundle = path.join(NOVA, 'dist/src/communication/simulation_bridge_browser_worker_bundle.js');
if (process.argv.includes('--bundle')) {
    const { build } = await import('esbuild');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kept-worker-'));
    process.on('exit', () => fs.rmSync(dir, { recursive: true, force: true }));
    await build({ entryPoints: [bundle.replace('_bundle.js', '_entry.js')], outfile: bundle = path.join(dir, 'worker_bundle.js'),
        bundle: true, format: 'esm', platform: 'browser', logLevel: 'error', define: { 'process.env.NODE_ENV': '"production"' } });
}

/** A thread as the page has a Worker. */
function makeWorker(said) {
    const thread = new Worker(path.join(import.meta.dirname, 'lib/worker_thread_as_browsers.mjs'), { workerData: { origin, seed: SEED, bundle } });
    thread.on('error', error => fail('a worker broke:', error.stack));
    thread.on('message', message => { if (message?.check === 'said' && (message.level === 'error' || /malformed/.test(message.said))) { said.push(message.said); } });
    const listeners = new Map(), worker = {
        postMessage: (message, transfer) => thread.postMessage(message, transfer),
        addEventListener(type, listener) {
            listeners.set(listener, data => (listener.handleEvent ?? listener).call(listener, { type, data }));
            thread.on(type, listeners.get(listener));
        },
        removeEventListener: (type, listener) => thread.off(type, listeners.get(listener)),
        terminate() { worker.ended = true; void thread.terminate(); },
        ask: check => new Promise(resolve => {
            thread.on('message', function answer(message) {
                if (message?.check === check) { thread.off('message', answer); resolve(message); }
            });
            thread.postMessage({ check });
        }),
    };
    return worker;
}

/** What does not go by the clock. */
const ofRoom = ({ pacing, roomSpeed, ...frame }) => frame;

/** Plays a visit through the page's end of the bridge: what it saw of it. */
async function play(kept, { n, system, records, late, baseline, timeline, disturb }, lasts) {
    const { worker, host, client } = await kept.open({});
    const saw = [], wanted = { ships: 0 };
    let answers = true, tick = WARM;
    // As far as the worker may play: it has heard of everything that is later.
    const settled = () => tick - MAX_UNCONFIRMED_TICKS;
    const say = message => host.receiveRoomMessage('server', { rollback: message });
    let sent = 0, asked = 0;
    const known = () => [...records, ...late.filter(({ known }) => known <= tick).map(({ record }) => record)].sort((a, b) => a.tick - b.tick);
    now(`the init of visit ${n}`);
    const init = await host.init({ systemId: system, engine, roomState: { uuid: OWN, peers: new Set([OWN, 'p1', 'p2', 'server']), connected: true, servers: new Set(['server']) } },
        Comlink.proxy(message => {
            sent++;
            const { rollback } = message;
            if (rollback?.kind !== 'joinRequest') { return; }
            asked++;
            if (answers) {
                void say({ kind: 'catchUp', tick, settled: settled(), timeline, request: rollback.request,
                    records: known().filter(record => record.tick > (baseline?.tick ?? -1)), ...baseline ? { baseline } : {} });
            }
        }), Comlink.proxy(() => { }), Comlink.proxy(difference => fail(`visit ${n} (${system}): the engines differ`, difference.report.slice(0, 2000))));
    if (init.engineRefusal !== undefined) { fail(`visit ${n} (${system}): ${init.engineRefusal}`); }
    const see = frame => saw.push(['frame', frame.time?.frame, canonical(ofRoom(frame))]);
    now(`the first frame of visit ${n}`);
    see(await client.snapshot());
    while (tick < TICKS) {
        const next = Math.min(TICKS, tick + 10);
        for (const { known, record } of late) {
            if (known > tick && known <= next) { void say({ kind: 'inputs', record }); }
        }
        tick = next;
        now(`tick ${tick} of visit ${n}`);
        void say({ kind: 'tickSync', tick, settled: settled() });
        await client.status();
        see((await client.stepAndSnapshot(10)).frame);
    }
    saw.push(['state', TICKS, canonical(await client.entityHashes())]);
    const { rollbackEvents, rollbackDepth, coreRefusal } = await client.status();
    if (coreRefusal !== undefined || rollbackEvents.resync) { fail(`visit ${n} (${system}): ${coreRefusal ?? 'a resync that nobody asked for'}`); }
    wanted.back = rollbackDepth.count;
    if (lasts) {
        // The page goes on to the next one in the middle of this.
        const cut = [];
        if (disturb === 'steps') {
            tick += 200;
            void say({ kind: 'tickSync', tick, settled: settled() });
            cut.push(client.stepAndSnapshot(200), client.stepAndSnapshot(5));
        } else if (disturb) {
            answers = disturb === 'replay';
            tick += answers ? 300 : 0;
            cut.push(client.resync(), client.snapshot());
            const before = asked;
            while (asked === before) { await new Promise(resolve => setTimeout(resolve, 1)); }
        }
        const cuts = cut.map(call => call.then(() => 'answered', error => error.name));
        void client.close();
        // (The second may have been answered while the room was asked.)
        const [how = 'SimulationBridgeClosedError'] = await Promise.all(cuts);
        if (how !== 'SimulationBridgeClosedError') { fail(`visit ${n}: what was under way as it left was ${how}`); }
        // Late, and for the old one.
        void say({ kind: 'inputs', record: { tick: tick + 1, peerId: 'p1', seq: 900, inputs: [{ kind: 'removeEntity', uuid: 'me' }] } });
        void host.updateRoomState({ connected: false });
        void host.controlEvents([{ action: 'firePrimary', state: 'start' }]);
        const before = sent;
        return { worker, saw, wanted, quiet: () => { if (disturb !== 'steps' && sent > before + 1) { fail(`visit ${n}: the worker that had left it sent ${sent - before} messages to its room`); } } };
    }
    void client.close();
    return { worker, saw, wanted, quiet() { } };
}

// --------------------------------------------------------------------- the run

const started = Date.now(), turn = systemsInTurn();
// The memory is measured after visits that are all the same one: the standard
// engine's modules still have a world or two of the last systems, large or small.
const visits = turn.flatMap((system, i) => i % 20 === 0 ? [{ system }, { system: turn[0], like: LIKE }] : [{ system }]).map((each, n) => ({ ...each, n }));
const order = visits.map(({ system }) => system);
const happened = new Map();
let comparisons = 0, backs = 0;
const freshOf = new Map(), waiting = [...visits];
/** New workers, one for each visit, beside the kept one. */
async function playFresh() {
    for (let next; (next = waiting.shift());) {
        if (only !== undefined && next.n !== only) { continue; }
        const kept = new KeptWorker(() => makeWorker(errors), 5000);
        next.fresh.resolve((await play(kept, await visit(next.n, next.system, next.like), false)).saw);
        kept.end();
    }
}
for (const each of visits) { each.fresh = Promise.withResolvers(); freshOf.set(each.n, each.fresh.promise); }
const fresh = Promise.all(Array.from({ length: jobs }, playFresh));

let workers = 0, first, last = { quiet() { } };
const kept = new KeptWorker(() => { workers++; return makeWorker(errors); }, 5000), memory = [];
for (const { n, system, like } of visits) {
    const what = await visit(n, system, like), here = await play(kept, what, true);
    last.quiet();
    last = here;
    first ??= here.worker;
    if (here.worker !== first || first.ended) { fail(`visit ${n} (${system}): another worker, the one before was not kept: ${errors.slice(-3).join(' | ')}`); }
    backs += here.wanted.back;
    for (const [, , text] of here.saw) {
        for (const [, name] of text.matchAll(/"name":"(\w+Event)"/g)) { happened.set(name, (happened.get(name) ?? 0) + 1); }
    }
    if (only === undefined || only === n) {
        const then = await freshOf.get(n);
        here.saw.forEach(([of, tick, text], i) => {
            comparisons++;
            const other = then[i]?.[2] ?? '(nothing)';
            if (other !== text) {
                let at = 0;
                while (text[at] === other[at]) { at++; }
                fail(`visit ${n} (${system}, after ${order[n - 1]}), ${of} ${i} at tick ${tick}:\n  kept  ${text.slice(Math.max(0, at - 200), at + 200)}\n  new   ${other.slice(Math.max(0, at - 200), at + 200)}`);
            }
        });
    }
    if (like !== undefined) {
        await kept.leaving;
        memory.push({ n, ...await first.ask('memory') });
    }
}
await fresh;
for (const event of ['LandEvent', 'ProjectileExplodeEvent', 'DeathEvent', 'ShipDisabledEvent']) {
    if (!happened.has(event)) { fail(`no ${event} in any of the systems: this looked at too little`); }
}
const mb = bytes => (bytes / 2 ** 20).toFixed(1);
real.log(memory.map(({ n, wasm, heap, buffers, started }) => `  after ${n}: wasm ${mb(wasm)} MB, heap ${mb(heap)} MB, buffers ${mb(buffers)} MB, ${started} instances`).join('\n'));
const middle = memory.find(({ n }) => n >= visits.length / 2), atEnd = memory.at(-1), systems = atEnd.n - middle.n;
const grown = of => of(atEnd) - of(middle), tooMuch = bytes => bytes > LEFT_BY_EACH * systems;
const engineGrew = grown(({ wasm }) => wasm), scriptGrew = grown(({ heap, buffers }) => heap + buffers);
if (atEnd.started !== 1) { fail(`${atEnd.started} instances of the engine`); }
if (tooMuch(engineGrew)) { fail(`the engine still grows: ${mb(engineGrew)} MB in the last ${systems} systems`); }
if (tooMuch(scriptGrew)) { fail(`what JavaScript keeps still grows: ${mb(scriptGrew)} MB in the last ${systems} systems`); }
real.log(`ok: ${kind}, ${changes} changes of system in one worker (${workers}), ${comparisons} comparisons with new ones, back ${backs} times, in ${Math.round((Date.now() - started) / 1000)} s; `
    + [...happened].sort((a, b) => b[1] - a[1]).map(([name, n]) => `${name.replace('Event', '')} ${n}`).join(', '));
process.exit(0);
