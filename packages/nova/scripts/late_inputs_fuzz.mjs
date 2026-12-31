#!/usr/bin/env node
// A seeded fuzzer for the settle window (#362): the real relay, archive and
// bridge hosts in one process on a VIRTUAL clock (timers, performance.now and
// Date.now included), over links that delay, jitter and stall.
//
//   node scripts/late_inputs_fuzz.mjs <fromSeed> <toSeed> [--out=<dir>]
//        [--mutate=settledPast|earlySettled|dropOne|keepUnsettled] [--twice]
//        [--verbose] [--direct=on|off]
//   node scripts/late_inputs_fuzz.mjs --scenario=<file.json> [--verbose]
//   node scripts/late_inputs_fuzz.mjs --cases
//        (every shrunk failure in late_inputs_fuzz_cases/, all fixed since)
//   node scripts/late_inputs_fuzz.mjs --shrink=<file.json> [--kind=<failure>] [--out=<dir>]
//   (--mode=churn|speed|resync|join|twox|server leans the seeds; --trace
//   prints messages; --dist=<a built dist/src> fuzzes another build)
//   (--cores gives what each player got once more to two bridge hosts, one on
//   each simulation core, and compares all they do (core_comparison.ts): the
//   TypeScript core with itself, or with --cores=<module.mjs> with the one that
//   its makeCore(world, options, gameData) makes, on a world of its own; the
//   module exports givesStates = false if that core has no checkpoint states)
//
// Three seeds in four also give the players DIRECT CONNECTIONS (#420,
// communication/direct_inputs.ts; --direct=on gives them to all, off to
// none): copies of their records straight to each other, over a link that
// delays, loses, repeats and reorders them, and may die half way. There some
// stays end with the socket dying, so that what was sent last never reaches
// the relay while its direct copies do. (--mutate=keepUnsettled keeps such
// copies in the timeline, and must fail.)
//
// After each seed: every world against a clean replay of the whole log, the
// archive's hashes against that replay, every record sent in the log exactly
// once, and nothing moved, held or rebuilt for a peer whose link stayed inside
// the window. A failing scenario is written to <out>/fail_<seed>.json.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const dist = path.resolve(process.argv.find(arg => arg.startsWith('--dist='))
    ?.slice('--dist='.length) ?? path.join(here, '../dist/src'));
const load = file => import(pathToFileURL(path.join(dist, file)).href);

// ---------------------------------------------------------------- the clock
const real = {
    setImmediate: globalThis.setImmediate,
    log: console.log.bind(console),
};
class Heap {
    items = [];
    push(item) {
        const a = this.items;
        a.push(item);
        let i = a.length - 1;
        while (i > 0) {
            const p = (i - 1) >> 1;
            if (before(a[p], a[i])) { break; }
            [a[p], a[i]] = [a[i], a[p]];
            i = p;
        }
    }
    pop() {
        const a = this.items;
        const top = a[0];
        const last = a.pop();
        if (a.length > 0) {
            a[0] = last;
            let i = 0;
            for (;;) {
                const l = 2 * i + 1, r = l + 1;
                let m = i;
                if (l < a.length && before(a[l], a[m])) { m = l; }
                if (r < a.length && before(a[r], a[m])) { m = r; }
                if (m === i) { break; }
                [a[m], a[i]] = [a[i], a[m]];
                i = m;
            }
        }
        return top;
    }
    get top() { return this.items[0]; }
}
const before = (a, b) => a.due < b.due || (a.due === b.due && a.seq < b.seq);

const clock = {
    now: 1000, seq: 0, heap: new Heap(), zeroTimerMs: 0,
    reset() {
        this.now = 1000; this.seq = 0; this.heap = new Heap();
        this.zeroTimerMs = 0;
    },
    at(due, fn) {
        const event = { due: Math.max(due, this.now), seq: this.seq++, fn };
        this.heap.push(event);
        return event;
    },
};
globalThis.setTimeout = (fn, ms = 0, ...args) => {
    const delay = Math.max(0, Number(ms) || 0);
    const event = clock.at(clock.now + (delay === 0 ? clock.zeroTimerMs : delay),
        () => fn(...args));
    event.unref = event.ref = () => event;
    return event;
};
globalThis.setInterval = (fn, ms = 0, ...args) => {
    const every = Math.max(1, Number(ms) || 0);
    const handle = { cancelled: false, unref: () => handle, ref: () => handle };
    const tick = () => {
        if (handle.cancelled) { return; }
        handle.event = clock.at(clock.now + every, tick);
        fn(...args);
    };
    handle.event = clock.at(clock.now + every, tick);
    return handle;
};
globalThis.clearTimeout = globalThis.clearInterval = handle => {
    if (handle && typeof handle === 'object') {
        handle.cancelled = true;
        handle.fn = () => { };
        if (handle.event) { handle.event.fn = () => { }; }
    }
};
Object.defineProperty(globalThis.performance, 'now',
    { value: () => clock.now, configurable: true, writable: true });
Date.now = () => 1_800_000_000_000 + Math.floor(clock.now);
const vsleep = ms => new Promise(resolve => clock.at(clock.now + ms, resolve));

// --------------------------------------------------------------- the modules
const { Angle } = await import('nova_ecs/datatypes/angle');
const { Position } = await import('nova_ecs/datatypes/position');
const { Vector } = await import('nova_ecs/datatypes/vector');
const { MockCommunicator } = await import('nova_ecs/plugins/mock_communicator');
const { MovementStateComponent } = await import('nova_ecs/plugins/movement_plugin');
const { CommunicatorResource, MultiplayerData } =
    await import('nova_ecs/plugins/multiplayer_plugin');
const { SerializerResource } = await import('nova_ecs/plugins/serializer_plugin');
const { TimeResource } = await import('nova_ecs/plugins/time_plugin');
const { advanceSimulationDebt } = await load('client/frame_pump.js');
const { makeSystem, SIMULATION_STEP_MS } = await load('nova_plugin/make_system.js');
const { ControlledByComponent } = await load('nova_plugin/player/index.js');
const { makeShip } = await load('nova_plugin/ship/index.js');
const { makeNpc } = await load('nova_plugin/npc/npc_plugin.js');
const { hashSimulationState } = await load('nova_plugin/simulation_digest.js');
const { DeathAIComponent } = await load('nova_plugin/npc/index.js');
const { completeEntity } = await load('nova_plugin/spawn/index.js');
const { unwrapRollbackMessage, wrapRollbackMessage } =
    await load('communication/rollback_protocol.js');
const { RollbackRelay } = await load('communication/rollback_relay.js');
const { RoomArchive } = await load('communication/room_archive.js');
const { SimulationBridgeHost } = await load('communication/simulation_bridge_host.js');
const { Subject } = await import('rxjs');
const { applyInputRecords, loadInputRecordsGameData } =
    await load('communication/simulation_input.js');
const { getSyntheticGameData } = await load('communication/simulation_test_fixture.js');
const comparison = process.argv.some(arg => /^--cores(=|$)/.test(arg))
    ? { ...await load('communication/core_comparison.js'),
        ...await load('communication/typescript_core.js') } : undefined;

const args = Object.fromEntries(process.argv.slice(2)
    .filter(arg => arg.startsWith('--'))
    .map(arg => { const [k, v] = arg.slice(2).split('='); return [k, v ?? true]; }));
const positional = process.argv.slice(2).filter(arg => !arg.startsWith('--'));
const outDir = args.out ?? path.join(os.tmpdir(), 'late_inputs_fuzz');
const verbose = !!args.verbose;

// --------------------------------------------------------------- randomness
function rng(seed) {
    let a = seed >>> 0;
    const next = () => {
        a = (a + 0x6D2B79F5) >>> 0;
        let t = a;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    next.int = (lo, hi) => lo + Math.floor(next() * (hi - lo + 1));
    next.pick = list => list[Math.floor(next() * list.length)];
    next.chance = p => next() < p;
    return next;
}

const KEYS = ['turnLeft', 'turnRight', 'accelerate', 'firePrimary'];
const WINDOW_MS = 1000;

// -------------------------------------------------------------- a scenario
const PROFILES = {
    // [delay range, jitter range, stalls a minute, stall ms range]
    good: { delay: [3, 60], jitter: [0, 15], stallsPerMin: 4, stall: [50, 300] },
    window: { delay: [15, 120], jitter: [0, 40], stallsPerMin: 10, stall: [200, 800] },
    edge: { delay: [20, 150], jitter: [0, 60], stallsPerMin: 8, stall: [850, 1150] },
    bad: { delay: [30, 400], jitter: [0, 150], stallsPerMin: 12, stall: [1200, 3200] },
    awful: { delay: [100, 700], jitter: [0, 300], stallsPerMin: 8, stall: [2000, 7000] },
};

// Modes lean a scenario toward one kind of trouble:
//   churn: short stays, quick returns on the same socket
//   speed: votes that flip the room's speed every second or two
//   resync: forced resyncs every few seconds
//   join: slow game data, joins all the time
//   twox: everyone votes 2x from the start, and stays there
//   server: the server's own event loop stalls (its clock then jumps, and
//     what came in meanwhile is handled after the jump)
const MODE = typeof args.mode === 'string' ? args.mode : 'mixed';
function makeScenario(seed, mode = MODE) {
    const r = rng(seed * 7919 + 13);
    const durationMs = r.int(20, 45) * 1000;
    const count = r.int(2, 5);
    const scenario = {
        seed, durationMs,
        archiveAsync: r.chance(0.5),
        staleToNew: r.chance(0.5),
        zeroTimerMs: r.pick([0, 0, 0, 1, 4, 15, 40]),
        intervalTicks: r.pick([300, 600, 1800]),
        speedVoteRefillMs: r.pick([0, 0, 1000]),
        peers: [], ops: [],
    };
    const ops = scenario.ops;
    for (let i = 0; i < count; i++) {
        const uuid = 'p' + i;
        const profileName = r.pick(['good', 'window', 'window', 'edge', 'edge', 'bad', 'bad', 'awful']);
        const profile = PROFILES[profileName];
        const peer = {
            uuid, profile: profileName,
            upMs: r.int(...profile.delay), downMs: r.int(...profile.delay),
            jitterMs: r.int(...profile.jitter),
            frames: r.pick(['steady', 'steady', 'jittery', 'half', 'slow']),
            slowDataMs: r.chance(mode === 'join' ? 0.8 : 0.25)
                ? r.pick([5, 30, 120, 400, 1500]) : 0,
            keysPerSec: r.pick([1, 3, 6, 12]),
        };
        scenario.peers.push(peer);
        // Its sessions: in, maybe out, maybe back on the same socket...
        let t = i === 0 ? 0 : i === 1 ? r.int(0, 3000) : r.int(0, durationMs * 0.6);
        let session = 0;
        while (t < durationMs - 3000) {
            const stays = r.chance(mode === 'churn' || mode === 'join' ? 0.1 : 0.55)
                ? durationMs
                : t + r.int(1500, mode === 'churn' || mode === 'join' ? 6000 : 20_000);
            ops.push({ at: t, kind: 'enter', peer: uuid,
                vote: r.chance(mode === 'twox' ? 1 : 0.3) });
            const until = Math.min(stays, durationMs);
            // keys
            for (let k = t + 300; k < until;
                k += -Math.log(1 - r()) * 1000 / peer.keysPerSec) {
                ops.push(r.chance(0.2)
                    ? { at: Math.round(k), kind: 'tap', peer: uuid, action: r.pick(KEYS) }
                    : { at: Math.round(k), kind: 'key', peer: uuid, action: r.pick(KEYS) });
            }
            // stalls
            for (let k = t; k < until;
                k += -Math.log(1 - r()) * 60_000 / profile.stallsPerMin) {
                if (k === t) { continue; }
                ops.push({ at: Math.round(k), kind: 'stall', peer: uuid,
                    way: r.pick(['up', 'down', 'both', 'both']),
                    forMs: r.int(...profile.stall) });
            }
            // hitches
            for (let k = t; k < until; k += -Math.log(1 - r()) * 25_000) {
                if (k === t) { continue; }
                ops.push({ at: Math.round(k), kind: 'hitch', peer: uuid,
                    forMs: r.pick([40, 80, 150, 300, 600, 1200]) });
            }
            // votes
            for (let k = t; k < until && mode !== 'twox';
                k += -Math.log(1 - r()) * (mode === 'speed' ? 2500 : 12_000)) {
                if (k === t) { continue; }
                ops.push({ at: Math.round(k), kind: 'vote', peer: uuid,
                    wantFast: r.chance(0.6), inSpace: r.chance(0.85) });
            }
            // resyncs
            if (mode === 'resync') {
                for (let k = t + 1500; k < until; k += r.int(800, 5000)) {
                    ops.push({ at: k, kind: 'resync', peer: uuid });
                }
            } else if (r.chance(0.3)) {
                ops.push({ at: r.int(t + 1000, Math.max(t + 1001, until)),
                    kind: 'resync', peer: uuid });
            }
            // ships in and out
            for (let k = t + 1000, n = 0; k < until;
                k += -Math.log(1 - r()) * 15_000, n++) {
                if (n === 0) { continue; }
                const entity = `x ${uuid} ${session} ${n}`;
                ops.push({ at: Math.round(k), kind: 'insert', peer: uuid, entity,
                    ship: r.int(0, 5), npc: r.chance(0.5),
                    x: r.int(-400, 400), y: r.int(-400, 400) });
                if (r.chance(0.6)) {
                    ops.push({ at: Math.round(k + r.int(200, 8000)),
                        kind: 'remove', peer: uuid, entity });
                }
            }
            if (stays >= durationMs) { break; }
            ops.push({ at: stays, kind: 'leave', peer: uuid });
            session++;
            if (!r.chance(mode === 'churn' || mode === 'join' ? 0.95 : 0.7)) { break; }
            t = stays + r.pick([0, 50, 300, 1200, 4000]) + r.int(0, 200);
        }
    }
    // Everyone for 2x, now and then, so that the room does change speed.
    for (let k = mode === 'twox' ? 500 : r.int(2000, 8000); k < durationMs;
        k += mode === 'speed' ? r.int(1500, 4000) : r.int(5000, 15_000)) {
        for (const peer of scenario.peers) {
            ops.push({ at: k + r.int(0, 400), kind: 'vote', peer: peer.uuid,
                wantFast: true, inSpace: true });
        }
    }
    if (mode === 'server') {
        const stalls = rng(seed * 104729 + 7);
        for (let k = stalls.int(1000, 6000); k < durationMs; k += stalls.int(1500, 9000)) {
            ops.push({ at: k, kind: 'serverStall',
                forMs: stalls.pick([60, 150, 300, 500, 700, 900, 1100, 1500, 2500]) });
        }
    }
    ops.sort((a, b) => a.at - b.at);
    scenario.ops = ops.filter(op => op.at < durationMs);
    // The direct connections, from a generator of their own: the scenario is
    // the same with and without them.
    const d = rng(seed * 15485863 + 29);
    const direct = {
        delayMs: d.pick([1, 1, 3, 10, 30, 80]),
        jitterMs: d.pick([0, 2, 20, 120, 400]),
        loss: d.pick([0, 0, 0.05, 0.3, 0.7]),
        duplicate: d.pick([0, 0.05, 0.3]),
        ...(d.chance(0.4) ? { diesAtMs: d.int(3000, durationMs) } : {}),
    };
    const cuts = scenario.ops.filter(op => op.kind === 'leave' && d.chance(0.5));
    if (args.direct === 'on' || (args.direct !== 'off' && d.chance(0.75))) {
        scenario.direct = direct;
        for (const op of cuts) {
            op.cut = true;
        }
    }
    return scenario;
}

// ------------------------------------------------------------ the mutations
// (To show that the checks can fail: each breaks one rule on purpose.)
const originalHandle = RollbackRelay.prototype.handleMessage;
const originalWithdraw = SimulationBridgeHost.prototype.withdrawSettled;
function installMutation(name) {
    RollbackRelay.prototype.handleMessage = originalHandle;
    // A direct copy the relay never logged on its tick stays in the timeline.
    SimulationBridgeHost.prototype.withdrawSettled = name === 'keepUnsettled'
        ? () => { } : originalWithdraw;
    if (name === 'settledPast') {
        // The relay logs up to 45 ticks into the settled past.
        RollbackRelay.prototype.handleMessage = function (source, message) {
            const rollback = unwrapRollbackMessage(message);
            if (rollback?.kind !== 'inputs') {
                return originalHandle.call(this, source, message);
            }
            const settled = this.settledTick;
            this.settledTick = Math.max(0, settled - 45);
            try {
                return originalHandle.call(this, source, message);
            } finally {
                this.settledTick = settled;
            }
        };
    }
}

// ------------------------------------------------------------------ a room
const frame = world => world.resources.get(TimeResource).frame;
function digest(world) {
    const hashed = hashSimulationState(world);
    return JSON.stringify([frame(world), hashed.hash,
        [...hashed.entities].sort(([a], [b]) => a < b ? -1 : 1)]);
}

function slowGameData(shared, session) {
    // The shared (warm) data, but this peer's ships take a while, the first
    // time each is asked for (a cold cache).
    const loaded = new Set();
    const slowShip = new Proxy(shared.data.Ship, {
        get(target, prop, receiver) {
            if (prop === 'get') {
                return async (...a) => {
                    const ship = await target.get(...a);
                    if (session.slowDataMs > 0 && !loaded.has(a[0])) {
                        await vsleep(session.slowDataMs);
                        loaded.add(a[0]);
                    }
                    return ship;
                };
            }
            const value = Reflect.get(target, prop, target);
            return typeof value === 'function' ? value.bind(target) : value;
        },
    });
    const data = new Proxy(shared.data, {
        get(target, prop) {
            return prop === 'Ship' ? slowShip : Reflect.get(target, prop, target);
        },
    });
    return new Proxy(shared, {
        get(target, prop) {
            if (prop === 'data') { return data; }
            const value = Reflect.get(target, prop, target);
            return typeof value === 'function' ? value.bind(target) : value;
        },
    });
}

async function runScenario(scenario, { mutate } = {}) {
    clock.reset();
    clock.zeroTimerMs = scenario.zeroTimerMs ?? 0;
    installMutation(mutate);
    const failures = [];
    const fail = (kind, detail) => {
        if (!failures.some(f => f.kind === kind)) {
            failures.push({ kind, detail: String(detail).slice(0, 600) });
        }
    };
    const errors = [];
    const savedConsole = { log: console.log, warn: console.warn, error: console.error };
    console.log = () => { };
    console.warn = () => { };
    console.error = (...a) => { errors.push(a.map(String).join(' ').slice(0, 300)); };
    const onRejection = error => fail('unhandledRejection', error?.stack ?? error);
    process.on('unhandledRejection', onRejection);

    const gameData = await getSyntheticGameData();
    const shipIds = [...(await gameData.ids).Ship].sort();
    const server = new MockCommunicator('server');
    const members = new Set();
    /** uuid -> its current session. */
    const sessions = new Map();
    const allSessions = [];
    const links = new Map(scenario.peers.map(peer => [peer.uuid, {
        peer, lastDue: { up: 0, down: 0 }, stalledUntil: { up: 0, down: 0 },
        jitter: rng(scenario.seed * 31 + peer.uuid.charCodeAt(1)),
        frames: rng(scenario.seed * 57 + peer.uuid.charCodeAt(1)),
    }]));
    const desyncs = [];
    const speeds = new Set();
    let archive;
    // The server's event loop, when it stalls: none of its timers fires and
    // nothing that came in is handled until it goes on.
    let serverBusyUntil = 0, maxServerStall = 0;
    const relay = new RollbackRelay(server, {
        roomSeed: 7,
        every: (ms, fire) => {
            let stopped = false;
            const fired = () => {
                if (stopped) { return; }
                if (clock.now < serverBusyUntil) {
                    clock.at(serverBusyUntil, fired);
                    return;
                }
                clock.at(clock.now + ms, fired);
                fire();
            };
            clock.at(clock.now + ms, fired);
            return () => { stopped = true; };
        },
        referenceHash: tick => archive.hashAt(tick),
        baseline: () => archive.latest,
        freshBaseline: () => archive.captureState(),
        onDesync: info => desyncs.push(info),
        speedVoteRefillMs: scenario.speedVoteRefillMs ?? 0,
    });
    const logged = [...relay.inputLog];
    archive = new RoomArchive(relay,
        async () => makeSystem('nova:128', gameData, 'node'),
        { autoUpdate: false, intervalTicks: scenario.intervalTicks ?? 600,
            name: 'fuzz' });
    let dropped = false;
    let lastSettled = 0;
    const serverInbox = [];
    const drainServer = () => {
        if (clock.now < serverBusyUntil) {
            clock.at(serverBusyUntil, drainServer);
            return;
        }
        while (serverInbox.length > 0 && clock.now >= serverBusyUntil) {
            serverInbox.shift()();
        }
        if (serverInbox.length > 0) {
            clock.at(serverBusyUntil, drainServer);
        }
    };
    const serverDo = fn => {
        // (In the order it came in, whatever stalls follow one another.)
        if (clock.now < serverBusyUntil || serverInbox.length > 0) {
            serverInbox.push(fn);
            if (serverInbox.length === 1) {
                clock.at(serverBusyUntil, drainServer);
            }
        } else {
            fn();
        }
    };

    // --trace: every message but the clock's, as it arrives.
    const trace = (way, uuid, message) => {
        const rollback = unwrapRollbackMessage(message);
        if (args.trace === 'hash' && rollback?.kind === 'stateHash') {
            real.log(`${Math.round(clock.now - 1000)} ${uuid} hash ${rollback.tick} `
                + `${rollback.hash.slice(0, 8)} (relay ${relay.tick}/${relay.settledTick}`
                + ` archive ${archive.hashAt(rollback.tick)?.slice(0, 8)})`);
        }
        if (!args.trace || !rollback || rollback.kind === 'tickSync'
            || rollback.kind === 'stateHash' || rollback.kind === 'inputLog'
            || rollback.kind === 'inputLogRequest') {
            return;
        }
        const what = rollback.kind === 'inputs'
            ? `${rollback.record.peerId} seq ${rollback.record.seq} tick `
            + `${rollback.record.tick} ${rollback.record.inputs.map(i => i.kind)}`
            : rollback.kind === 'catchUp'
                ? `tick ${rollback.tick} settled ${rollback.settled} baseline `
                + `${rollback.baseline?.tick} records ${rollback.records.map(r =>
                    `${r.peerId}#${r.seq}@${r.tick}`).join(' ')}`
                : rollback.kind === 'desync' ? `tick ${rollback.tick}` : '';
        real.log(`${Math.round(clock.now - 1000)} ${way} ${uuid} `
            + `${rollback.kind} ${what} (relay ${relay.tick}/${relay.settledTick})`);
    };
    const publishMembers = () => {
        const all = new Set(['server', ...members]);
        server.peers.current.next(all);
        for (const session of sessions.values()) {
            session.comm.peers.current.next(all);
        }
    };
    function send(uuid, way, session, deliver) {
        const link = links.get(uuid);
        const start = Math.max(clock.now, link.stalledUntil[way]);
        const delay = (way === 'up' ? link.peer.upMs : link.peer.downMs)
            + link.jitter() * link.peer.jitterMs;
        const due = Math.max(link.lastDue[way], start + delay);
        link.lastDue[way] = due;
        if (session) {
            session.maxLatency[way] = Math.max(session.maxLatency[way], due - clock.now);
        }
        clock.at(due, way === 'up' ? () => serverDo(deliver) : deliver);
        return due - clock.now;
    }
    const directRandom = rng(scenario.seed * 131 + 5);
    const directCounts = { sent: 0, delivered: 0 };
    /** A session's copy for the others: unordered, unreliable. */
    function sendDirect(from, bytes) {
        const direct = scenario.direct;
        if (!direct || from.left || clock.now - 1000 >= (direct.diesAtMs ?? Infinity)) {
            return;
        }
        directCounts.sent++;
        for (const to of sessions.values()) {
            if (to === from || to.left || directRandom.chance(direct.loss)) {
                continue;
            }
            const copies = directRandom.chance(direct.duplicate) ? 2 : 1;
            for (let i = 0; i < copies; i++) {
                clock.at(clock.now + direct.delayMs + directRandom() * direct.jitterMs,
                    () => deliverDirect(to, from.uuid, bytes));
            }
        }
    }
    function deliverDirect(to, source, bytes) {
        if (to.left) {
            return;
        }
        if (clock.now < to.busyUntil) {
            whenFree(to, () => deliverDirect(to, source, bytes));
            return;
        }
        directCounts.delivered++;
        to.direct.next({ source, bytes: bytes.slice() });
    }
    /** After its worker's long step, in the order things came. */
    function whenFree(session, deliver) {
        const at = session.busyUntil;
        session.busyQueue.push(deliver);
        if (session.busyQueue.length === 1) {
            clock.at(at, () => {
                const queue = session.busyQueue;
                session.busyQueue = [];
                for (const item of queue) { item(); }
            });
        }
    }
    function deliverDown(uuid, sentTo, message, sentAt) {
        const session = scenario.staleToNew ? sessions.get(uuid) : sentTo;
        if (!session || (session.left && !scenario.staleToNew)) {
            return;
        }
        if (clock.now < session.busyUntil) {
            // Its worker is in a long step: the message waits its turn.
            whenFree(session, () => deliverDown(uuid, sentTo, message, sentAt));
            return;
        }
        trace('down', uuid, message);
        noteAnchor(session, message, sentAt);
        session.comm.messages.next({ source: 'server', message });
    }
    /**
     * The excuse a late first catch-up reply earns (anchorDownMs, the
     * healthy check) lasts until the first timely tickSync after it: from
     * then on the peer's clock goes by that, the least delayed of its syncs
     * (#477). What it stamped before then comes back retimed (or held, or
     * rebuilt) within a round trip, which a session that counts as healthy
     * at all makes in under two windows: the events counted by then are the
     * excused ones (excusedCounts).
     */
    function noteAnchor(session, message, sentAt) {
        if (session.anchorDownMs === undefined
            || session.excuseEndedAt !== undefined) {
            return;
        }
        if (message === session.anchorReply) {
            session.anchorDelivered = true;
            return;
        }
        const spec = links.get(session.uuid).peer;
        if (session.anchorDelivered
            && unwrapRollbackMessage(message)?.kind === 'tickSync'
            && clock.now - sentAt
                <= spec.downMs + spec.jitterMs + session.maxHitch) {
            session.excuseEndedAt = clock.now;
            clock.at(clock.now + 2 * WINDOW_MS, () => {
                session.excusedCounts = {
                    ...session.host?.status().rollbackEvents };
            });
        }
    }
    server.sendMessage = (message, destination) => {
        const to = destination === undefined ? [...members]
            : typeof destination === 'string' ? [destination] : [...destination];
        const rollback = unwrapRollbackMessage(message);
        if (rollback?.kind === 'tickSync') {
            if (rollback.settled < lastSettled) {
                fail('settledWentBack', `${lastSettled} -> ${rollback.settled}`);
            }
            lastSettled = rollback.settled;
            if (mutate === 'earlySettled') {
                message = wrapRollbackMessage({ ...rollback, settled: rollback.tick });
            }
        }
        if (rollback?.kind === 'inputs') {
            const record = rollback.record;
            logged.push(structuredClone(record));
            if (mutate !== 'settledPast' && record.tick <= relay.settledTick) {
                fail('loggedInSettledPast',
                    `tick ${record.tick} settled ${relay.settledTick}`);
            }
            if (mutate !== 'settledPast' && record.tick <= archive.committedTick) {
                fail('loggedBehindArchive',
                    `tick ${record.tick} archive ${archive.committedTick}`);
            }
        }
        for (const uuid of to) {
            if (!members.has(uuid) && !sessions.has(uuid)) {
                continue;
            }
            if (mutate === 'dropOne' && !dropped && rollback?.kind === 'inputs'
                && rollback.record.peerId !== uuid && clock.now > 6000
                && rollback.record.inputs.some(input => input.kind !== 'removePeer')) {
                dropped = true;
                continue;
            }
            const sentTo = sessions.get(uuid);
            const copy = structuredClone(message);
            const sentAt = clock.now;
            const took = send(uuid, 'down', sentTo,
                () => deliverDown(uuid, sentTo, copy, sentAt));
            if (rollback?.kind === 'catchUp' && sentTo
                && sentTo.anchorDownMs === undefined) {
                // A session's first catch-up is all its clock has to go by
                // until a timely tickSync comes (noteAnchor; a resync's goes
                // on from the syncs before it).
                sentTo.anchorDownMs = took;
                sentTo.anchorReply = copy;
            }
        }
    };

    async function enter(op) {
        const uuid = op.peer;
        const spec = links.get(uuid).peer;
        const existing = sessions.get(uuid);
        if (existing && !existing.left) {
            return;
        }
        const session = {
            uuid, comm: new MockCommunicator(uuid), ready: false, left: false,
            parked: false, debt: 0, pacing: undefined, sent: [], held: new Set(),
            maxLatency: { up: 0, down: 0 }, maxHitch: 0, busyUntil: 0, busyQueue: [],
            forcedResyncs: 0, slowDataMs: spec.slowDataMs, enteredAt: clock.now,
            entities: new Set(), index: allSessions.length,
            direct: new Subject(), undelivered: new Set(),
            // Back within two seconds of leaving: its first record may be
            // moved after its own removal, which waits for the last record
            // of its stay before (rollback_relay.ts removalTicks).
            quickReturn: existing !== undefined
                && clock.now - existing.leftAt < 2000,
        };
        if (scenario.staleToNew && existing
            && clock.now < existing.busyUntil) {
            // One inbox: the old session and this one share a worker, whose
            // inbox still holds what came for the old session while that
            // worker sits out its long step, and the new session reads all
            // of it before anything that comes after it. Without this the
            // new session read its catch-up first and the old room traffic
            // after it, records the catch-up's baseline already holds (#476:
            // lateRecord and a resync, seeds 7715 --mode=join and 7726
            // --mode=speed). The order is the shared inbox's, not the
            // socket's: the catch-up may come on another connection.
            session.busyUntil = existing.busyUntil;
            session.maxHitch = existing.busyUntil - clock.now;
        }
        sessions.set(uuid, session);
        allSessions.push(session);
        session.comm.sendMessage = message => {
            if (session.left) {
                return;
            }
            const rollback = unwrapRollbackMessage(message);
            const sent = rollback?.kind === 'inputs'
                ? structuredClone(rollback.record) : undefined;
            if (sent) {
                session.sent.push(sent);
                session.undelivered.add(sent);
            }
            const copy = structuredClone(message);
            send(uuid, 'up', session, () => {
                if (session.cut) {
                    // Its socket died with this on the way.
                    return;
                }
                session.undelivered.delete(sent);
                if (members.has(uuid) && session.memberSince !== undefined) {
                    trace('up  ', uuid, copy);
                    server.messages.next({ source: uuid, message: copy });
                }
            });
        };
        // The socket enters the room, then the worker builds its world.
        send(uuid, 'up', session, () => {
            if (session.goneFromServer) { return; }
            session.memberSince = clock.now;
            members.add(uuid);
            publishMembers();
        });
        publishMembers();
        const data = spec.slowDataMs > 0 ? slowGameData(gameData, session) : gameData;
        const world = await makeSystem('nova:128', data, 'worker');
        if (session.left) { return; }
        session.world = world;
        world.resources.set(CommunicatorResource, session.comm);
        // (The recorded host plays on `world` too, by a core that it is given;
        // what it would go on with, if that could not, is another.)
        const hostWorld = comparison
            ? await makeSystem('nova:128', gameData, 'worker') : world;
        if (session.left) { return; }
        hostWorld.resources.set(CommunicatorResource, session.comm);
        const recorder = comparison && new comparison.FeedRecorder(session.comm,
            scenario.direct ? session.direct : undefined, clock.zeroTimerMs);
        const made = new SimulationBridgeHost(hostWorld, data, {
            ...(scenario.direct ? { directLink: {
                send: bytes => sendDirect(session, bytes),
                received: session.direct,
            } } : {}),
            ...(recorder ? { makeCore: options => comparison.holdToSettled(
                recorder.core(new comparison.TypeScriptCore(world, data, options)),
                what => fail('coreContract', `${uuid} ${what}`)) } : {}),
        });
        const host = session.host = recorder ? recorder.watch(made) : made;
        session.feed = recorder?.feed;
        if (op.vote) {
            host.setSpeedVote(true, true);
        }
        const joined = await host.joinRoom(60_000);
        if (session.left) { return; }
        if (!joined) {
            fail('joinFailed', `${uuid} at ${clock.now}`);
            return;
        }
        const ship = makeShip(await gameData.data.Ship.get(shipIds[0]));
        ship.components.set(ControlledByComponent, { peerId: uuid });
        ship.components.set(MultiplayerData, { owner: uuid });
        const movement = ship.components.get(MovementStateComponent);
        const slot = Number(uuid.slice(1)) + 1;
        movement.position = new Position(80 * slot, 50);
        movement.rotation = new Angle(slot);
        movement.velocity = new Vector(0, 0);
        await completeEntity(world, ship);
        if (session.left) { return; }
        await host.addEntity(`ship ${uuid}`,
            world.resources.get(SerializerResource).encode(ship));
        if (session.left) { return; }
        await host.catchUpToRoomClock();
        if (session.left) { return; }
        session.ready = true;
        session.readyAt = clock.now;
        clock.at(clock.now, () => onFrame(session, SIMULATION_STEP_MS));
    }

    function leave(session, cut) {
        if (!session || session.left) {
            return;
        }
        if (cut) {
            // The socket dies: what it sent and has not arrived never does
            // (the server hears of the death when the last of it would have
            // come). Its direct copies are out already.
            session.cut = true;
            session.sent = session.sent.filter(
                record => !session.undelivered.has(record));
        }
        // As a socket closes or the player jumps out: after everything it
        // sent has come through.
        const uuid = session.uuid;
        send(uuid, 'up', session, () => {
            session.goneFromServer = true;
            if (sessions.get(uuid) === session || session.memberSince !== undefined) {
                members.delete(uuid);
                publishMembers();
            }
        });
        session.ready = false;
        session.left = true;
        session.leftAt = clock.now;
    }

    function frameLength(session) {
        const link = links.get(session.uuid);
        const r = link.frames;
        switch (link.peer.frames) {
            case 'jittery': return r.pick([8, 12, 16.667, 16.667, 16.667, 22, 33.333, 50]);
            case 'half': return 33.333;
            case 'slow': return r.pick([16.667, 33.333, 50, 66.667, 100]);
            default: return SIMULATION_STEP_MS;
        }
    }

    function onFrame(session, elapsedMs) {
        if (session.left || session.parked || !session.ready) {
            return;
        }
        const step = advanceSimulationDebt({
            timeDebt: session.debt, elapsedMs, paused: false,
            pendingSteps: 0, pacing: session.pacing,
        });
        session.debt = step.timeDebt;
        if (step.steps > 0) {
            try {
                const { frame: shown } = session.host.stepAndSnapshot(step.steps);
                session.pacing = shown.pacing ?? session.pacing;
                speeds.add(session.pacing?.speed ?? 1);
            } catch (error) {
                fail('stepThrew', error?.stack ?? error);
                session.left = true;
                return;
            }
        }
        let next = frameLength(session);
        if (session.hitchMs) {
            next = session.hitchMs;
            session.maxHitch = Math.max(session.maxHitch, next);
            session.hitchMs = 0;
            session.busyUntil = clock.now + next;
        }
        clock.at(clock.now + next, () => onFrame(session, next));
    }

    async function insert(session, op) {
        const data = await gameData.data.Ship.get(shipIds[op.ship % shipIds.length]);
        const ship = op.npc ? makeNpc(data) : makeShip(data);
        if (args.cores && !op.npc) {
            // (No client sends a ship without one that is nobody's, and the
            // Rust engine takes none.)
            ship.components.set(DeathAIComponent, undefined);
        }
        ship.components.set(MultiplayerData, { owner: session.uuid });
        const movement = ship.components.get(MovementStateComponent);
        movement.position = new Position(op.x, op.y);
        movement.rotation = new Angle(op.x / 100);
        movement.velocity = new Vector(0, 0);
        await completeEntity(session.world, ship);
        if (session.left) { return; }
        await session.host.addEntity(op.entity,
            session.world.resources.get(SerializerResource).encode(ship));
        session.entities.add(op.entity);
    }

    function perform(op) {
        const session = sessions.get(op.peer);
        const live = session && !session.left;
        switch (op.kind) {
            case 'enter':
                enter(op).catch(error => fail('enterThrew', error?.stack ?? error));
                break;
            case 'leave':
                leave(session, op.cut && scenario.direct !== undefined);
                break;
            case 'serverStall':
                serverBusyUntil = Math.max(serverBusyUntil, clock.now + op.forMs);
                maxServerStall = Math.max(maxServerStall, op.forMs);
                break;
            case 'stall': {
                const link = links.get(op.peer);
                for (const way of op.way === 'both' ? ['up', 'down'] : [op.way]) {
                    link.stalledUntil[way] = Math.max(link.stalledUntil[way],
                        clock.now + op.forMs);
                }
                break;
            }
            case 'key':
                if (live && session.ready) {
                    if (session.held.delete(op.action)) {
                        session.host.controlEvents([{ action: op.action, state: false }]);
                    } else {
                        session.held.add(op.action);
                        session.host.controlEvents([{ action: op.action, state: 'start' }]);
                    }
                }
                break;
            case 'tap':
                if (live && session.ready && !session.held.has(op.action)) {
                    session.host.controlEvents([
                        { action: op.action, state: 'start' },
                        { action: op.action, state: false }]);
                }
                break;
            case 'hitch':
                if (live && session.ready) {
                    session.hitchMs = op.forMs;
                }
                break;
            case 'vote':
                if (live && session.host) {
                    session.host.setSpeedVote(op.wantFast, op.inSpace);
                }
                break;
            case 'resync':
                if (live && session.ready) {
                    session.forcedResyncs++;
                    session.host.resync(true)
                        .catch(error => fail('resyncThrew', error?.stack ?? error));
                }
                break;
            case 'insert':
                if (live && session.ready) {
                    insert(session, op)
                        .catch(error => fail('insertThrew', error?.stack ?? error));
                }
                break;
            case 'remove':
                if (live && session.ready && session.entities.has(op.entity)) {
                    session.host.removeEntity(op.entity);
                }
                break;
        }
    }

    // ---- the loop
    let archiving = false;
    let archiveWait;
    const archiveTurn = () => {
        clock.at(clock.now + 1000, archiveTurn);
        if (archiving || clock.now < serverBusyUntil) { return; }
        archiving = true;
        const update = archive.update().catch(error =>
            fail('archiveThrew', error?.stack ?? error))
            .finally(() => { archiving = false; });
        if (!scenario.archiveAsync) {
            archiveWait = update;
        }
    };
    clock.at(1700, archiveTurn);
    for (const op of scenario.ops) {
        clock.at(1000 + op.at, () => perform(op));
    }
    let events = 0;
    async function run(untilMs) {
        while (clock.heap.top && clock.heap.top.due <= untilMs) {
            const event = clock.heap.pop();
            clock.now = event.due;
            event.fn();
            events++;
            if (archiveWait) {
                await archiveWait;
                archiveWait = undefined;
            }
            // One turn of the real event loop for whatever the event set
            // off, and as many more as real file reads take: those take no
            // virtual time, or no run would repeat (slow loads are
            // modelled, by slowDataMs).
            do {
                await new Promise(resolve => real.setImmediate(resolve));
            } while (process._getActiveRequests().length > 0);
        }
        clock.now = Math.max(clock.now, untilMs);
    }

    let result;
    try {
        const end = 1000 + scenario.durationMs;
        await run(end);
        // No more inputs; every stall ends; let everything come through.
        const unstalled = Math.max(clock.now, serverBusyUntil, ...[...links.values()].flatMap(link =>
            [link.stalledUntil.up, link.stalledUntil.down,
                link.lastDue.up, link.lastDue.down]));
        await run(unstalled + 6000);
        // (And every rebuild under way: a bad link's takes a while.)
        const rebuilding = () => [...sessions.values()].some(session =>
            !session.left && (!session.ready
                || session.host.resyncing || session.host.joinInFlight));
        for (let i = 0; i < 90 && rebuilding(); i++) {
            await run(clock.now + 2000);
        }
        const live = [...sessions.values()].filter(session => !session.left);
        for (const session of live) {
            if (!session.ready) {
                fail('neverReady', `${session.uuid} entered at ${session.enteredAt}`);
            }
        }
        const parked = live.filter(session => session.ready);
        if (parked.length > 0) {
            const parkAt = Math.max(...parked.map(s => frame(s.world))) + 1;
            for (const session of parked) {
                session.parked = true;
                const status = session.host.status();
                if (status.desyncCount !== 0) {
                    fail('desyncCount', `${session.uuid} ${status.desyncCount}`);
                }
                if (status.resyncFailed) {
                    fail('resyncFailed', session.uuid);
                }
                for (let i = 0; frame(session.world) < parkAt && i < 2000; i++) {
                    session.host.step();
                }
                if (frame(session.world) !== parkAt) {
                    fail('cannotPark', `${session.uuid} at ${frame(session.world)} `
                        + `of ${parkAt}: ${JSON.stringify(status.rollbackEvents)}`);
                }
            }
            await run(clock.now + 4000);
            for (const session of parked) {
                session.host.step(0);
            }
            await run(clock.now + 500);
            const digests = new Map(parked.map(s => [s.uuid, digest(s.world)]));
            // The log itself, replayed from genesis up to the same tick.
            const replay = await makeSystem('nova:128', gameData, 'node');
            await loadInputRecordsGameData(replay, logged);
            const byTick = new Map();
            for (const record of logged) {
                byTick.set(record.tick, [...byTick.get(record.tick) ?? [], record]);
            }
            let archiveChecked = 0;
            while (frame(replay) < parkAt) {
                const at = frame(replay) + 1;
                const records = byTick.get(at);
                if (records) {
                    applyInputRecords(replay, records);
                }
                replay.step();
                if (at % 60 === 0 && archive.hashAt(at) !== undefined) {
                    archiveChecked++;
                    if (archive.hashAt(at) !== hashSimulationState(replay).hash) {
                        fail('archiveHash', `tick ${at}`);
                    }
                }
            }
            const truth = digest(replay);
            for (const [uuid, own] of digests) {
                if (own !== truth) {
                    const a = JSON.parse(own), b = JSON.parse(truth);
                    const theirs = new Map(b[2]);
                    const differing = a[2].filter(([id, hash]) => theirs.get(id) !== hash)
                        .map(([id]) => id);
                    const mine = new Set(a[2].map(([id]) => id));
                    const missing = b[2].filter(([id]) => !mine.has(id)).map(([id]) => id);
                    fail('worldDiffers', `${uuid} frame ${a[0]}/${b[0]} differing `
                        + `${JSON.stringify(differing.slice(0, 6))} missing `
                        + `${JSON.stringify(missing.slice(0, 6))}`);
                }
            }
            if (archiveChecked === 0) {
                fail('archiveNeverChecked', '');
            }
            for (const session of parked) {
                if (session.host.provisional.size > 0) {
                    fail('provisionalLeft', `${session.uuid} `
                        + `${[...session.host.provisional.keys()].slice(0, 4)}`);
                }
            }
        }
        if (desyncs.length > 0) {
            fail('relayDesync', JSON.stringify(desyncs.map(d =>
                ({ tick: d.tick, convicted: d.convicted, settled: d.settledTick,
                    archiveOutvoted: d.archiveOutvoted })).slice(0, 3)));
        }
        // Every record sent is in the log once, as sent, in order.
        for (const { uuid } of scenario.peers) {
            const sent = allSessions.filter(s => s.uuid === uuid).flatMap(s => s.sent);
            const own = logged.filter(record => record.peerId === uuid);
            const key = record => `${record.seq}:${JSON.stringify(record.inputs)}`;
            const a = sent.map(key), b = own.map(key);
            if (a.length !== b.length || a.some((k, i) => k !== b[i])) {
                const at = a.findIndex((k, i) => k !== b[i]);
                fail('notOnce', `${uuid}: sent ${a.length}, logged ${b.length}, first `
                    + `difference at ${at}: ${a[at]?.slice(0, 80)} / ${b[at]?.slice(0, 80)}`);
            }
        }
        for (const { uuid } of scenario.peers) {
            // (Per session: a new one counts from 0 again, after a removal.)
            let last = -Infinity;
            for (const record of logged) {
                if (record.peerId === uuid) {
                    if (record.tick < last) {
                        fail('ticksGoBack', `${uuid} seq ${record.seq} tick `
                            + `${record.tick} after ${last}`);
                    }
                    last = record.tick;
                }
            }
        }
        // The healthy: nothing moved, held or rebuilt.
        const stats = { sessions: [] };
        for (const session of allSessions) {
            if (!session.host) { continue; }
            const spec = links.get(session.uuid).peer;
            const allCounts = session.host.status().rollbackEvents ?? {};
            // The steady way down, as the peer's clock goes by the least
            // delayed of its syncs; but a session's first catch-up reply is
            // the only sync it has when it stamps its entry, and a stall it
            // waited in puts every early stamp that far behind the room
            // (#472, seed 7313 --mode=resync: a 684 ms stall down, then 316
            // ms up, 1.09 s in all). That is excused only until the first
            // timely tickSync after it (noteAnchor, #477): what is counted
            // after the excuse runs out must be as clean as anyone's.
            const steady = session.maxLatency.up + spec.downMs + spec.jitterMs
                + session.maxHitch;
            const anchored = session.maxLatency.up
                + Math.max(spec.downMs, session.anchorDownMs ?? 0)
                + spec.jitterMs + session.maxHitch;
            const healthy = steady <= WINDOW_MS - 150
                && session.maxLatency.down <= WINDOW_MS - 150;
            const excused = healthy && anchored > WINDOW_MS - 150;
            const before = excused ? session.excusedCounts ?? allCounts : {};
            const counts = Object.fromEntries(Object.entries(allCounts)
                .map(([event, n]) => [event, n - (before[event] ?? 0)]));
            const entry = {
                uuid: session.uuid, healthy,
                ...(excused ? { excusedUntil: session.excuseEndedAt === undefined
                    ? 'end' : Math.round(session.excuseEndedAt + 2 * WINDOW_MS) } : {}),
                up: Math.round(session.maxLatency.up),
                down: Math.round(session.maxLatency.down), hitch: session.maxHitch,
                entered: session.enteredAt, readyAt: session.readyAt,
                firstSent: session.sent[0]?.tick, lastSent: session.sent.at(-1)?.tick,
                sent: session.sent.length, counts,
                depth: session.host.perfCounters().rollbackMaxDepth,
            };
            stats.sessions.push(entry);
            if (healthy) {
                for (const event of ['retimed', 'holdForRelay', 'lateRecord',
                    'retimeTooOld', 'rollbackTooOld', 'echoMissing', 'stagingFailed']) {
                    // (A hold while another player's ship loads slowly is
                    // the design: nothing steps past what is not staged. So
                    // is one while the server itself says nothing.)
                    if ((event === 'holdForRelay' && (session.slowDataMs > 0
                            || maxServerStall > WINDOW_MS - 150))
                        || (event === 'retimed' && session.quickReturn)) {
                        continue;
                    }
                    if ((counts[event] ?? 0) > 0) {
                        fail(`healthy:${event}`, JSON.stringify(entry));
                    }
                }
                if ((counts.resync ?? 0) > session.forcedResyncs) {
                    fail('healthy:resync', JSON.stringify(entry));
                }
            }
            for (const event of ['retimeTooOld', 'rollbackTooOld', 'echoMissing']) {
                if ((allCounts[event] ?? 0) > 0) {
                    stats[event] = (stats[event] ?? 0) + allCounts[event];
                }
            }
        }
        if (scenario.direct) {
            const total = event => allSessions.reduce((sum, session) => sum
                + (session.host?.status().rollbackEvents?.[event] ?? 0), 0);
            stats.direct = `${directCounts.delivered}/${total('directApplied')}`
                + `c${total('directConfirmed')}m${total('directReplaced')}`
                + `w${total('directWithdrawn')}`;
        }
        stats.records = logged.length;
        stats.speeds = [...speeds].sort().join('/');
        stats.events = events;
        stats.endTick = relay.tick;
        stats.errors = errors.length;
        result = { failures, stats, errors: errors.slice(0, 5), logged,
            feeds: allSessions.filter(session => session.feed)
                .map(({ uuid, feed }) => ({ uuid, feed })) };
    } catch (error) {
        fail('harnessThrew', error?.stack ?? error);
        result = { failures, stats: {}, errors: errors.slice(0, 5), logged };
    } finally {
        archive.close();
        relay.close();
        process.off('unhandledRejection', onRejection);
        Object.assign(console, savedConsole);
        // Whatever of this run still waits on a timer waits for ever.
        clock.reset();
    }
    return result;
}

/** What each player of a run was given, on two cores (--cores). */
async function compareCores({ failures, feeds = [] }) {
    const gameData = await getSyntheticGameData();
    const module = typeof args.cores === 'string'
        ? await import(pathToFileURL(path.resolve(args.cores)).href) : {};
    let ticks = 0, frames = 0, events = 0, exact = 0;
    for (const { uuid, feed } of feeds) {
        // Half way, what no room asks for by itself: every entity in full, and
        // the states of the last checkpoints.
        const middle = feed.entries.length >> 1;
        const next = feed.entries[middle] ?? { at: feed.start };
        const { at, uuid: id, together } = next;
        feed.entries.splice(middle, 0,
            { at, uuid: id, together, kind: 'call', method: 'resetSync', args: [] },
            { at, uuid: id, together: true, kind: 'message', source: 'server',
                message: wrapRollbackMessage({ kind: 'desyncDumpRequest' }) });
        next.together = true;
        const play = ({ makeCore, prepareCore } = {}) => comparison.playFeed(feed, {
            makeWorld: () => makeSystem('nova:128', gameData, 'worker'), gameData,
            states: module.givesStates !== false,
            ...(makeCore ? { makeCore: (world, options) =>
                makeCore(world, options, gameData) } : {}),
            ...(prepareCore ? { prepareCore: world => prepareCore(world, gameData) } : {}),
        });
        const a = await play(), b = await play(module);
        ticks += a.counts.step ?? 0;
        frames += a.counts.frame ?? 0;
        events += a.counts.event ?? 0;
        const difference = comparison.firstDifference(a, b);
        if (difference) {
            failures.push({ kind: 'coresDiffer', detail: `${uuid} ${difference}` });
        }
        for (const { counts, rows } of [a, b]) {
            if (counts.CONTRACT) {
                failures.push({ kind: 'coreContract', detail: `${uuid} played again: `
                    + rows.find(row => row.what === 'CONTRACT').value });
            }
        }
        const stray = comparison.strayed(feed, a);
        if (stray) {
            failures.push({ kind: 'replayStrayed',
                detail: `${uuid} did not play as recorded: ${stray}` });
        } else {
            exact++;
        }
    }
    real.log(`   cores: ${feeds.length} players, ${ticks} ticks, ${frames} frames, `
        + `${events} events compared, ${exact} as recorded`);
}

function logDigest(logged) {
    let h = 0;
    for (const record of logged) {
        const s = `${record.peerId}|${record.tick}|${record.seq}|${record.inputs.length}`;
        for (let i = 0; i < s.length; i++) {
            h = (Math.imul(h, 31) + s.charCodeAt(i)) | 0;
        }
    }
    return (h >>> 0).toString(16);
}

function summary(seed, result) {
    const s = result.stats;
    const sessions = (s.sessions ?? []).map(e =>
        `${e.uuid}${e.healthy ? '+' : '-'}${e.sent}`
        + `r${e.counts.retimed ?? 0}h${e.counts.holdForRelay ?? 0}`
        + `y${e.counts.resync ?? 0}d${e.depth}`).join(' ');
    return `seed ${seed} ${result.failures.length ? 'FAIL '
        + result.failures.map(f => f.kind).join(',') : 'ok'} `
        + `records ${s.records} speeds ${s.speeds} tick ${s.endTick} `
        + `log ${logDigest(result.logged)}`
        + `${s.direct ? ` direct ${s.direct}` : ''} | ${sessions}`;
}

// ------------------------------------------------------------- the shrinker
async function shrink(scenario, opts) {
    const first = await runScenario(scenario, opts);
    if (first.failures.length === 0) {
        real.log('does not fail');
        return scenario;
    }
    const want = typeof args.kind === 'string' ? args.kind : first.failures[0].kind;
    if (!first.failures.some(f => f.kind === want)) {
        real.log(`does not fail with ${want}`);
        return scenario;
    }
    real.log(`shrinking for ${want}: ${scenario.ops.length} ops`);
    const fails = async candidate => {
        const result = await runScenario(candidate, opts);
        return result.failures.some(f => f.kind === want);
    };
    let best = scenario;
    // Shorter first.
    for (const cut of [0.5, 0.7, 0.85]) {
        const durationMs = Math.round(best.durationMs * cut);
        const candidate = { ...best, durationMs,
            ops: best.ops.filter(op => op.at < durationMs) };
        if (await fails(candidate)) {
            best = candidate;
            real.log(`  duration ${durationMs}: ${best.ops.length} ops`);
        }
    }
    // Fewer peers.
    for (const peer of [...best.peers].reverse()) {
        if (best.peers.length <= 1) { break; }
        const candidate = { ...best,
            peers: best.peers.filter(p => p.uuid !== peer.uuid),
            ops: best.ops.filter(op => op.peer !== peer.uuid) };
        if (await fails(candidate)) {
            best = candidate;
            real.log(`  without ${peer.uuid}: ${best.ops.length} ops`);
        }
    }
    // Fewer kinds of op.
    for (const kind of ['serverStall', 'insert', 'remove', 'resync', 'vote', 'hitch', 'stall',
        'tap', 'key', 'leave']) {
        const candidate = { ...best, ops: best.ops.filter(op => op.kind !== kind) };
        if (candidate.ops.length < best.ops.length && await fails(candidate)) {
            best = candidate;
            real.log(`  no ${kind}: ${best.ops.length} ops`);
        }
    }
    // Simpler surroundings.
    for (const change of [{ archiveAsync: false }, { staleToNew: false },
        { zeroTimerMs: 0 }, { speedVoteRefillMs: 0 }]) {
        const candidate = { ...best, ...change };
        if (JSON.stringify(candidate) !== JSON.stringify(best) && await fails(candidate)) {
            best = candidate;
            real.log(`  ${JSON.stringify(change)}`);
        }
    }
    for (const peer of best.peers) {
        for (const change of [{ jitterMs: 0 }, { frames: 'steady' }, { slowDataMs: 0 }]) {
            const candidate = { ...best, peers: best.peers.map(p =>
                p.uuid === peer.uuid ? { ...p, ...change } : p) };
            if (JSON.stringify(candidate) !== JSON.stringify(best)
                && await fails(candidate)) {
                best = candidate;
                real.log(`  ${peer.uuid} ${JSON.stringify(change)}`);
            }
        }
    }
    // Delta debugging over the ops.
    let n = 2;
    while (best.ops.length >= 2) {
        const size = Math.ceil(best.ops.length / n);
        let reduced = false;
        for (let i = 0; i < best.ops.length; i += size) {
            const candidate = { ...best,
                ops: [...best.ops.slice(0, i), ...best.ops.slice(i + size)] };
            if (await fails(candidate)) {
                best = candidate;
                n = Math.max(n - 1, 2);
                reduced = true;
                real.log(`  ${best.ops.length} ops`);
                break;
            }
        }
        if (!reduced) {
            if (size <= 1) { break; }
            n = Math.min(best.ops.length, n * 2);
        }
    }
    return best;
}

// --------------------------------------------------------------------- main
fs.mkdirSync(outDir, { recursive: true });
const opts = { mutate: typeof args.mutate === 'string' ? args.mutate : undefined };
// Warm every cache first: a cold one loads from disk, in real time, and a
// run would then depend on what the runs before it had loaded.
{
    const warm = makeScenario(1, 'mixed');
    warm.durationMs = 12_000;
    warm.ops = warm.ops.filter(op => op.at < warm.durationMs && op.peer === 'p0'
        && op.kind !== 'leave' && op.kind !== 'insert');
    for (let i = 0; i < 12; i++) {
        warm.ops.push({ at: 2000 + i * 300, kind: 'insert', peer: 'p0',
            entity: `warm ${i}`, ship: i % 6, npc: i >= 6, x: 100 * i, y: -300 });
    }
    warm.ops.sort((a, b) => a.at - b.at);
    const warmed = await runScenario(warm, {});
    if (warmed.failures.length > 0) {
        real.log('warm-up failed: ' + JSON.stringify(warmed.failures));
    }
}
if (args.shrink) {
    const scenario = JSON.parse(fs.readFileSync(args.shrink, 'utf8'));
    const small = await shrink(scenario, opts);
    const file = path.join(outDir, `shrunk_${scenario.seed}.json`);
    fs.writeFileSync(file, JSON.stringify(small, null, 1));
    const result = await runScenario(small, opts);
    real.log(summary(scenario.seed, result));
    real.log(JSON.stringify(result.failures, null, 1));
    real.log(`written ${file}: ${small.ops.length} ops`);
} else if (args.scenario || args.cases) {
    const cases = path.join(here, 'late_inputs_fuzz_cases');
    const files = args.scenario ? [args.scenario]
        : fs.readdirSync(cases).sort().map(name => path.join(cases, name));
    let failed = 0;
    for (const file of files) {
        const scenario = JSON.parse(fs.readFileSync(file, 'utf8'));
        const result = await runScenario(scenario, opts);
        real.log(`${path.basename(file)}: ${summary(scenario.seed, result)}`);
        if (result.failures.length > 0) {
            failed++;
            real.log(JSON.stringify(result.failures, null, 1));
        }
        if (verbose) {
            real.log(JSON.stringify(result.stats, null, 1));
            real.log(result.errors.join('\n'));
        }
    }
    process.exitCode = failed ? 1 : 0;
} else {
    const from = Number(positional[0] ?? 1), to = Number(positional[1] ?? from);
    let failed = 0;
    for (let seed = from; seed <= to; seed++) {
        const scenario = makeScenario(seed);
        scenario.mode = MODE;
        const started = process.hrtime.bigint();
        const result = await runScenario(scenario, opts);
        if (comparison) {
            await compareCores(result);
        }
        const seconds = Number(process.hrtime.bigint() - started) / 1e9;
        real.log(`${summary(seed, result)} | ${seconds.toFixed(1)}s`);
        if (args.twice) {
            const again = await runScenario(scenario, opts);
            if (logDigest(again.logged) !== logDigest(result.logged)) {
                real.log(`seed ${seed} NOT DETERMINISTIC: ${summary(seed, again)}`);
            }
        }
        if (result.failures.length > 0) {
            failed++;
            for (const failure of result.failures) {
                real.log(`   ${failure.kind}: ${failure.detail}`);
            }
            if (verbose) { real.log(result.errors.join('\n')); }
            fs.writeFileSync(path.join(outDir, `fail_${MODE}_${seed}${opts.mutate
                ? '_' + opts.mutate : ''}.json`), JSON.stringify(scenario, null, 1));
        }
    }
    real.log(`${to - from + 1} seeds, ${failed} failed`);
    process.exitCode = failed ? 1 : 0;
}
process.exit();
