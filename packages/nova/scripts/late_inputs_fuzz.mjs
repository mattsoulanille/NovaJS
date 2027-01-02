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
//   prints messages, =all in one line each, the clock's too, =why what each host
//   notes of itself and who asks for its resyncs;
//   --dist=<a built dist/src> fuzzes another build)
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
//   node scripts/late_inputs_fuzz.mjs 72000 72099 --engines
//   node scripts/late_inputs_fuzz.mjs 72000 72009 --engines --plant=hash|all
//   (--engines: rooms of two to six players on TypeScript, on Rust and on both,
//   who land, go to another system and back on the engine they have, lose the line
//   in the middle of it, and give up; each room is held against the same one on
//   TypeScript alone. lib/mixed_rooms.mjs says how. --plant puts a fault into it
//   and passes only if the fault is found (--every: tries all seeds); --draws=first
//   leaves out what was added to the draws later, for the seeds of before; --report=<file> adds a line of JSON for
//   each room, which mixed_rooms_totals.mjs adds up.)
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
const { DeathEvent } = await load('nova_plugin/ship/index.js');
const { completeEntity } = await load('nova_plugin/spawn/index.js');
const { CreditsComponent, MissionsComponent, EscortIdentityComponent, PlayerEscortComponent, NO_DEAL } =
    await load('nova_plugin/player/index.js');
const { CargoComponent, DisabledComponent } = await load('nova_plugin/ship/index.js');
const { FormationComponent } = await load('nova_plugin/npc/index.js');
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
const mixedRooms = args.engines || args.scenario || args.shrink
    ? await import('./lib/mixed_rooms.mjs') : undefined;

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
    const count = r.int(2, args.engines ? 6 : 5);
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
    if (args.engines) {
        mixedRooms.drawMixed(scenario, rng(seed * 32452843 + 17));
        if (args.draws !== 'first') { mixedRooms.drawMore(scenario, rng(seed * 49979687 + 23)); }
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

/** The same of whatever engine a session's host has. */
const tickOf = session => session.feed ? frame(session.world) : session.host.rollback.tick;
function digestOf(session) {
    if (session.feed) { return digest(session.world); }
    const { tick, hash, entities } = session.host.entityHashes();
    return JSON.stringify([tick, hash, [...entities].sort(([a], [b]) => a < b ? -1 : 1)]);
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

async function runScenario(scenario, { mutate, as, plant } = {}) {
    clock.reset();
    clock.zeroTimerMs = scenario.zeroTimerMs ?? 0;
    installMutation(mutate);
    const failures = [];
    // (`of`: who or what it is of. In a room of --engines each is a failure of its own, and
    // what TypeScript alone fails at is told by it.)
    const fail = (kind, detail, of) => {
        if (!failures.some(f => f.kind === kind && (!scenario.engines || f.of === of))) {
            failures.push({ kind, detail: String(detail).slice(0, 600), of });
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
    const engines = scenario.engines && new mixedRooms.Engines(as ?? 'mixed',
        scenario, { gameData, makeSystem, plant });
    /** uuid -> its current session. */
    const sessions = new Map();
    const allSessions = [];
    const links = new Map(scenario.peers.map(peer => [peer.uuid, {
        peer, lastDue: { up: 0, down: 0 }, stalledUntil: { up: 0, down: 0 },
        // Its connection: the name the server knows it by, which is another
        // for each (--engines).
        id: peer.uuid, lines: 0, down: false, late: new Map(),
        jitter: rng(scenario.seed * 31 + peer.uuid.charCodeAt(1)),
        frames: rng(scenario.seed * 57 + peer.uuid.charCodeAt(1)),
    }]));
    const speeds = new Set();
    const moments = {};
    const met = (moment, n = 1) => { moments[moment] = (moments[moment] ?? 0) + n; };
    // The server's event loop, when it stalls: none of its timers fires and
    // nothing that came in is handled until it goes on.
    let serverBusyUntil = 0, maxServerStall = 0, lateUntil = 0;
    const every = (ms, fire) => {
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
    };
    /** A system: its relay, its archive, and who is in it. */
    function openRoom(system) {
        const room = { system, server: new MockCommunicator('server'),
            members: new Set(), desyncs: [], lastSettled: 0 };
        room.relay = new RollbackRelay(room.server, {
            roomSeed: 7,
            every,
            referenceHash: tick => room.archive.hashAt(tick),
            baseline: () => room.archive.latest,
            freshBaseline: () => room.archive.captureState(),
            onDesync: info => room.desyncs.push(info),
            speedVoteRefillMs: scenario.speedVoteRefillMs ?? 0,
        });
        room.logged = [...room.relay.inputLog];
        room.archive = new RoomArchive(room.relay,
            async () => makeSystem(system, gameData, 'node'),
            { autoUpdate: false, intervalTicks: scenario.intervalTicks ?? 600,
                name: 'fuzz' });
        room.server.sendMessage = (message, destination) =>
            roomSends(room, message, destination);
        return room;
    }
    let dropped = false;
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
    const trace = (way, { uuid, room: { relay, archive } }, message) => {
        const rollback = unwrapRollbackMessage(message);
        if (args.trace === 'hash' && rollback?.kind === 'stateHash') {
            real.log(`${Math.round(clock.now - 1000)} ${uuid} hash ${rollback.tick} `
                + `${rollback.hash.slice(0, 8)} (relay ${relay.tick}/${relay.settledTick}`
                + ` archive ${archive.hashAt(rollback.tick)?.slice(0, 8)})`);
        }
        if (args.trace === 'why') { return; }
        if (args.trace === 'all') {
            real.log(`${as} ${(clock.now - 1000).toFixed(3)} ${way} ${uuid} ${rollback?.kind} `
                + `${rollback?.record?.tick ?? rollback?.tick ?? ''}`);
            return;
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
    const publishMembers = room => {
        const all = new Set(['server', ...room.members]);
        room.server.peers.current.next(all);
        for (const session of sessions.values()) {
            if (session.room === room && !links.get(session.uuid).down) {
                session.comm.peers.current.next(all);
            }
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
        const { lines } = link;
        // (What is under way when a line goes never comes.)
        const comes = () => { if (link.lines === lines) { deliver(); } };
        clock.at(due, way === 'up' ? () => serverDo(comes) : comes);
        return due - clock.now;
    }
    const directRandom = rng(scenario.seed * 131 + 5);
    const directCounts = { sent: 0, delivered: 0 };
    /** A session's copy for the others: unordered, unreliable. */
    function sendDirect(from, bytes) {
        const direct = scenario.direct;
        if (!direct || from.left || links.get(from.uuid).down || clock.now - 1000 >= (direct.diesAtMs ?? Infinity)) {
            return;
        }
        directCounts.sent++;
        const source = links.get(from.uuid).id;
        for (const to of sessions.values()) {
            if (to === from || to.left || to.room !== from.room
                || links.get(to.uuid).down || directRandom.chance(direct.loss)) {
                continue;
            }
            const copies = directRandom.chance(direct.duplicate) ? 2 : 1;
            for (let i = 0; i < copies; i++) {
                clock.at(clock.now + direct.delayMs + directRandom() * direct.jitterMs,
                    () => deliverDirect(to, source, bytes));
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
                for (const item of queue) {
                    // (--engines: each has a turn of its own. Which of two that
                    // load something is ready first would go by the number of
                    // promises that the engine's core puts between.)
                    if (engines) { clock.at(clock.now, item); } else { item(); }
                }
            });
        }
    }
    /** What `room` sent to the player's connection `id`. */
    function deliverDown(uuid, sentTo, message, sentAt, room, id) {
        const session = scenario.staleToNew ? sessions.get(uuid) : sentTo;
        if (!session || (session.left && !scenario.staleToNew)
            || session.room !== room || links.get(uuid).id !== id) {
            return;
        }
        if (clock.now < session.busyUntil) {
            // Its worker is in a long step: the message waits its turn.
            whenFree(session, () => deliverDown(uuid, sentTo, message, sentAt, room, id));
            return;
        }
        trace('down', session, message);
        noteAnchor(session, message, sentAt);
        const answered = engines && session.asking
            && unwrapRollbackMessage(message)?.kind === 'catchUp';
        if (answered) {
            session.asking = false;
            session.replaying = true;
            reached(session, session.host?.resyncing ? 'resyncReplay' : 'replay');
        }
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
    /** `host` goes back for `record` however old it is: what its core says to that. (It
     * reads off the ring that it cannot, and never asks.) */
    function misreadRing(host, record) {
        const { integrateRemoteInputs } = host;
        host.integrateRemoteInputs = function () {
            const { core } = this;
            const here = this.remoteInputs.some(({ peerId, seq }) => peerId === record.peerId && seq === record.seq);
            if (!here) { return integrateRemoteInputs.call(this); }
            delete this.integrateRemoteInputs;
            // (Nor does it if it could not take the room anew at once: what else came with the
            // record would be missed until it may, which is what the cooldown is for.)
            if (Date.now() - this.lastResyncTime < this.resyncCooldownMs) { return integrateRemoteInputs.call(this); }
            met('went back further than the ring');
            Object.defineProperty(core, 'earliestTick', { value: -1, configurable: true });
            try {
                integrateRemoteInputs.call(this);
            } finally {
                delete core.earliestTick;
            }
        };
    }
    function roomSends(room, message, destination) {
        const { members, relay, archive } = room;
        const to = destination === undefined ? [...members]
            : typeof destination === 'string' ? [destination] : [...destination];
        const rollback = unwrapRollbackMessage(message);
        if (rollback?.kind === 'tickSync') {
            if (rollback.settled < room.lastSettled) {
                fail('settledWentBack', `${room.lastSettled} -> ${rollback.settled}`);
            }
            room.lastSettled = rollback.settled;
            if (mutate === 'earlySettled') {
                message = wrapRollbackMessage({ ...rollback, settled: rollback.tick });
            }
        }
        if (rollback?.kind === 'inputs') {
            const record = rollback.record;
            room.logged.push(structuredClone(record));
            if (mutate !== 'settledPast' && record.tick <= relay.settledTick) {
                fail('loggedInSettledPast',
                    `tick ${record.tick} settled ${relay.settledTick}`);
            }
            if (mutate !== 'settledPast' && record.tick <= archive.committedTick) {
                fail('loggedBehindArchive',
                    `tick ${record.tick} archive ${archive.committedTick}`);
            }
        }
        for (const id of to) {
            const uuid = id.split('~')[0];
            if ((!members.has(id) && !sessions.has(uuid))
                || links.get(uuid)?.id !== id || links.get(uuid).down) {
                continue;
            }
            if (mutate === 'dropOne' && !dropped && rollback?.kind === 'inputs'
                && rollback.record.peerId !== uuid && clock.now > 6000
                && rollback.record.inputs.some(input => input.kind !== 'removePeer')) {
                dropped = true;
                continue;
            }
            if (plant === 'noEcho' && engines.planted === uuid && clock.now > scenario.durationMs - 4000
                && (rollback?.kind === 'inputs' && rollback.record.peerId === id || rollback?.kind === 'catchUp')) {
                met('PLANT');
                continue;
            }
            const sentTo = sessions.get(uuid);
            const copy = structuredClone(message);
            const sentAt = clock.now;
            // (Not one that has something else of its tick in it: that would be missed.)
            // (Nor once everything is to come through.)
            const late = engines && clock.now < 1000 + scenario.durationMs && rollback?.kind === 'inputs' && rollback.record.inputs.length === 1
                && links.get(uuid).late.get(rollback.record.inputs[0].uuid);
            if (late) {
                const { lines } = links.get(uuid);
                lateUntil = Math.max(lateUntil, clock.now + late.forMs);
                clock.at(clock.now + late.forMs, () => {
                    if (links.get(uuid).lines !== lines || sentTo.left || !sentTo.host) { return; }
                    met(`a record came late${late.deep ? ', and was gone back for' : ''}`);
                    sentTo.forcedLate++;
                    if (late.deep) { misreadRing(sentTo.host, rollback.record); }
                    deliverDown(uuid, sentTo, copy, sentAt, room, id);
                });
                continue;
            }
            const took = send(uuid, 'down', sentTo,
                () => deliverDown(uuid, sentTo, copy, sentAt, room, id));
            if (rollback?.kind === 'catchUp' && sentTo
                && sentTo.anchorDownMs === undefined) {
                // A session's first catch-up is all its clock has to go by
                // until a timely tickSync comes (noteAnchor; a resync's goes
                // on from the syncs before it).
                sentTo.anchorDownMs = took;
                sentTo.anchorReply = copy;
            }
        }
    }
    const rooms = new Map((scenario.engines ? mixedRooms.SYSTEMS : ['nova:128'])
        .map(system => [system, openRoom(system)]));

    // ---- lines that go and come back (--engines)
    /** Every one that went, by the clock. */
    const cuts = [];
    /** Everybody is to come to rest: no line goes any more. */
    let ending = false;
    /**
     * The player's line goes, whatever it is at: nothing under way arrives, the
     * host plays on alone, and after `awayMs` there is a new connection under a new
     * name, as every connection of the game's has one.
     */
    function cut(session, { awayMs, heardMs }) {
        const { uuid } = session;
        const link = links.get(uuid);
        if (link.down || session.left || ending) { return; }
        for (const moment of midstOf(session)) { met(`cut in ${moment}`); }
        met('cuts');
        // (An instant after what it went in the middle of.)
        cuts.push({ at: clock.now - 1000 + 0.001, kind: 'cutNow', peer: uuid, awayMs, heardMs });
        link.down = true;
        link.lines++;
        session.comm.connected.next(false);
        // (Of the system it has just left too.)
        for (const one of allSessions.filter(one => one.uuid === uuid)) {
            one.sent = one.sent.filter(record => !one.undelivered.has(record));
            one.undelivered.clear();
        }
        const old = link.id;
        const gone = () => {
            for (const room of rooms.values()) {
                if (room.members.delete(old)) { publishMembers(room); }
            }
        };
        // (One that nobody hears of answers no ping: the new one may go before it is through.)
        const foundMs = heardMs ?? 10_000;
        lateUntil = Math.max(lateUntil, clock.now + foundMs);
        clock.at(clock.now + foundMs, () => serverDo(gone));
        clock.at(clock.now + awayMs, () => {
            link.id = `${uuid}~${link.lines}`;
            link.lines++;
            link.down = false;
            link.lastDue = { up: clock.now, down: clock.now };
            const { id } = link, here = sessions.get(uuid);
            send(uuid, 'up', here, () => {
                gone();
                here.memberSince = clock.now;
                here.room.members.add(id);
                // (Open once the server has answered; its first frame, before anything of the room, is the id.)
                send(uuid, 'down', here, () => here.comm.connected.next(true));
                send(uuid, 'down', here, () => {
                    if (!here.left) { here.comm.uuid = id; }
                });
                publishMembers(here.room);
            });
        });
    }
    /** What `session` is in the middle of. */
    function midstOf(session) {
        const midst = [];
        const { host } = session;
        const open = entry => entry && (host.unconfirmedRecords.size > 0 || host.pendingInputs.length > 0)
            && clock.now - entry.at < 5000;
        if (open(session.landing)) { midst.push(session.landing.what); }
        if (host?.resyncing) { midst.push(session.asking ? 'resync' : 'resyncReplay'); }
        else if (!session.ready) {
            midst.push(session.asking || !host ? 'join' : 'replay');
            if (session.cameFrom) { midst.push('jump'); }
        }
        if (session.gaveUpAt !== undefined && (!host?.onStandardCore || host.recoveringSince !== undefined)) { midst.push('giveUp'); }
        return midst.length > 0 ? midst : ['flight'];
    }
    /** `session` has come to `moment`: a cut that waits for it is made. */
    function reached(session, moment) {
        met(`reached ${moment}`);
        const { cutsAt } = links.get(session.uuid);
        const at = cutsAt?.findIndex(op => op.moment === moment) ?? -1;
        if (at >= 0) {
            const [op] = cutsAt.splice(at, 1);
            clock.at(clock.now + op.inMs, () => cut(session, op));
        }
    }
    /** For a give-up that waits for it. */
    function whereIs(session) {
        const { host } = session;
        return links.get(session.uuid).down ? 'offline' : host?.resyncing ? 'resync' : !host || host.joinInFlight ? 'join' : 'flight';
    }
    /** What is in an input, as its player's log is to have it: the host writes others' names
     * into some, and puts keys of one moment apart. */
    const keysOf = input => input.kind === 'control' ? input.events.map(({ action, state }) => `${action} ${state}`)
        : [`${input.kind} ${input.uuid ?? ''}`];
    /** What `session` was given to do, each input by its key. */
    function keepGiven(session) {
        const { host, given } = session, { schedule } = host;
        host.schedule = function (input) {
            for (const key of keysOf(input)) { given.set(key, (given.get(key) ?? 0) + 1); }
            return schedule.call(this, input);
        };
    }
    /** Nothing that somebody was given to do is lost on its way to the room, whatever
     * became of their engine: each input is in the log as often as it was given, but for
     * what a stay that was left had still to send. (Of whose line never went. What is
     * under way then is lost, and the ships go back as they were without it.) */
    function checkGiven() {
        for (const { uuid } of scenario.peers) {
            if (cuts.some(({ peer }) => peer === uuid)) { continue; }
            for (const [system, { logged }] of rooms) {
                const stays = allSessions.filter(one => one.uuid === uuid && one.room.system === system && one.host);
                // (Nobody knows what was on its way then.)
                if (stays.length === 0 || stays.some(({ leftOnTheWay }) => leftOnTheWay)) { continue; }
                met(`every input of a player looked for${stays.some(({ gaveUpAt }) => gaveUpAt !== undefined) ? ', who gave up' : ''}`);
                const there = new Map();
                for (const { peerId, inputs } of logged) {
                    if (peerId.split('~')[0] !== uuid) { continue; }
                    for (const key of inputs.flatMap(keysOf)) { there.set(key, (there.get(key) ?? 0) + 1); }
                }
                const short = new Map();
                for (const { given, unsent = [] } of stays) {
                    for (const [key, n] of given) { short.set(key, (short.get(key) ?? 0) + n); }
                    for (const key of unsent.flatMap(keysOf)) { short.set(key, (short.get(key) ?? 0) - 1); }
                }
                for (const [key, n] of short) {
                    if (n > (there.get(key) ?? 0)) { fail('inputLost', `${uuid} in ${system}: ${key} ${n} times, ${there.get(key) ?? 0} in the log`, `${uuid} ${key}`); }
                }
            }
        }
    }
    /** Its core gives up in this very call. */
    function givesUp(session, itself) {
        // (What a system that was left still played counts for nobody.)
        if (session.stock) { return; }
        if (itself) { met('gave up by itself'); }
        session.gaveUpItself = itself;
        session.gaveUpAt = clock.now;
        session.quit = { at: clock.now, before: session.screen?.had.at(-1), shown: session.screen?.tick, landed: session.landed };
        session.gaveUpTick = session.host?.core.tick;
        session.gaveUpIn = session.host?.resyncing ? 'resync'
            : session.host?.joinInFlight || !session.host ? 'join' : 'flight';
        session.gaveUpOffline = links.get(session.uuid).down;
        session.resyncsBefore = session.host?.status().rollbackEvents.resync ?? 0;
        session.joinsBefore = session.joins.length;
        met(`gave up in ${session.gaveUpIn}${session.gaveUpOffline ? ', offline' : ''}`);
        // Its worker stands still while the other engine takes over.
        const { giveUpMs } = links.get(session.uuid).peer;
        if (giveUpMs > 0) {
            session.hitchMs = giveUpMs;
            session.busyUntil = clock.now + giveUpMs;
        }
        reached(session, 'giveUp');
        const ofTheHost = mixedRooms.PLANTS[plant]?.ofTheHost && engines.planted;
        if (!(ofTheHost || engines.planted === session.uuid) || !session.host) { return; }
        const { host } = session;
        if (plant === 'resyncTwice' || plant === 'bothTwice') {
            met('PLANT');
            clock.at(clock.now + 8000, () => { void host.resync(true); });
        }
        if (plant === 'dropsPending') {
            const drop = () => {
                if (host.pendingInputs.length > 0) { met('PLANT'); }
                host.pendingInputs = [];
                // (Until the room is there again: what is pressed in the meantime waits for that.)
                clock.at(clock.now + 50, () => { if (host.resyncing && !session.left) { drop(); } });
            };
            drop();
        }
        if (plant === 'othersToo') {
            const other = [...sessions.values()].find(one => one.room === session.room && one.ready && !one.left
                && one.uuid !== session.uuid && one.gaveUpAt === undefined);
            if (other) {
                met('PLANT');
                clock.at(clock.now + 1000, () => { void other.host.resync(true); });
            }
        }
        if (plant === 'throwsCargo') {
            met('PLANT');
            host.jettisonCargo();
        }
        const fault = mixedRooms.PLANTS[plant]?.ofTheFleet?.(`ship ${session.uuid}`);
        if (fault) {
            const put = host.reinsertBatch;
            host.reinsertBatch = function (batch) {
                // (What is put back later is no cost of this.)
                if (session.quit?.back !== undefined) { return put.call(this, batch); }
                const one = batch.find(({ uuid, captured, entity }) => (fault.of === undefined || captured === fault.of || uuid === fault.of)
                    && captured !== fault.not && entity.components.some(([name, value]) => name === fault.name && (fault.has?.(value) ?? true)));
                if (!one) { return put.call(this, batch); }
                delete host.reinsertBatch;
                met('PLANT');
                if (fault.leaveOut) {
                    this.reinsertions.delete(one.captured);
                    return put.call(this, batch.filter(other => other !== one));
                }
                if (fault.twice) {
                    const id = `${one.captured} again`;
                    this.reinsertions.set(id, this.reinsertions.get(one.captured));
                    // (The room takes no second ship of one identity.)
                    const components = one.entity.components.filter(([name]) => name !== EscortIdentityComponent.name);
                    return put.call(this, [...batch, { ...one, captured: id, uuid: id, entity: { ...one.entity, components } }]);
                }
                const components = one.entity.components.map(([name, data]) => [name, name === fault.name ? fault.change(data) : data]);
                return put.call(this, batch.map(other => other === one ? { ...one, entity: { ...one.entity, components } } : other));
            };
        }
    }

    async function enter(op) {
        const uuid = op.peer;
        const spec = links.get(uuid).peer;
        const existing = sessions.get(uuid);
        if ((existing && !existing.left) || links.get(uuid).down) {
            return;
        }
        const room = rooms.get(op.system ?? 'nova:128');
        const { members, server } = room;
        const session = {
            room, system: room.system, CommunicatorResource, joins: [], told: [],
            cameFrom: existing && existing.room !== room ? existing.system : undefined,
            uuid, comm: new MockCommunicator(links.get(uuid).id), ready: false, left: false,
            parked: false, debt: 0, pacing: undefined, sent: [], held: new Set(),
            maxLatency: { up: 0, down: 0 }, maxHitch: 0, busyUntil: 0, busyQueue: [],
            forcedResyncs: 0, askedResyncs: 0, forcedLate: 0, slowDataMs: spec.slowDataMs, enteredAt: clock.now,
            entities: new Set(), index: allSessions.length, heads: [], deals: [], gaveShip: [], triggers: [],
            ...(engines ? { screen: new mixedRooms.Screen(`ship ${uuid}`, uuid), given: new Map() } : {}),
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
            if (session.left || !session.comm.connected.value) {
                return;
            }
            const rollback = unwrapRollbackMessage(message);
            if (engines && rollback?.kind === 'joinRequest') {
                // (A new line is asked anew.)
                const { lines } = links.get(uuid), again = session.asking && session.askedOn === lines;
                session.asking = true;
                session.askedOn = lines;
                session.joins.push(`${Math.round(clock.now)}`);
                if (!again) { reached(session, session.host?.resyncing ? 'resync' : 'join'); }
                if (!again && session.cameFrom && !session.host?.resyncing) { reached(session, 'jump'); }
            }
            if (rollback?.kind === 'stateHash') {
                session.told.push({ tick: rollback.tick, hash: rollback.hash });
            }
            const sent = rollback?.kind === 'inputs'
                ? structuredClone(rollback.record) : undefined;
            const source = links.get(uuid).id;
            if (sent) {
                sent.sentBy = source;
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
                if (members.has(source) && session.memberSince !== undefined) {
                    trace('up  ', session, copy);
                    server.messages.next({ source, message: copy });
                }
            });
        };
        // The socket enters the room, then the worker builds its world.
        send(uuid, 'up', session, () => {
            if (session.goneFromServer) { return; }
            session.memberSince = clock.now;
            members.add(links.get(uuid).id);
            publishMembers(room);
        });
        publishMembers(room);
        const data = spec.slowDataMs > 0 ? slowGameData(gameData, session) : gameData;
        const world = await makeSystem(room.system, data, 'worker');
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
        // (The engine's start takes the player's time, if that is drawn.)
        const other = await engines?.coreFor(session, spec, world, data,
            itself => givesUp(session, itself), whereIs);
        if (engines && spec.startMs > 0 && spec.engine !== 'ts') {
            await vsleep(spec.startMs);
        }
        if (session.left) { return; }
        const made = new SimulationBridgeHost(hostWorld, data, {
            ...other,
            ...(scenario.direct ? { directLink: {
                send: bytes => sendDirect(session, bytes),
                received: session.direct,
            } } : {}),
            ...(recorder ? { makeCore: options => comparison.holdToSettled(
                recorder.core(new comparison.TypeScriptCore(world, data, options)),
                what => fail('coreContract', `${uuid} ${what}`)) } : {}),
        });
        if (args.trace === 'why') {
            // What each host notes of itself, and who asked for a resync.
            const note = made.logRollbackEvent;
            made.logRollbackEvent = function (event, detail) {
                if (!['holdForRelay', 'retimed', 'rollback'].includes(event)) {
                    real.log(`${as} ${Math.round(clock.now - 1000)} ${uuid} ${event} at ${this.core.tick} ${JSON.stringify(detail) ?? ''} `
                        + (event === 'resync' ? new Error().stack.split('\n').slice(3, 5).map(line => /at (\S+)/.exec(line)?.[1]).join(' < ') : ''));
                }
                return note.call(this, event, detail);
            };
        }
        const host = session.host = recorder ? recorder.watch(made) : made;
        session.feed = recorder?.feed;
        if (engines) { keepGiven(session); mixedRooms.watchReturns(made, clock, session.returned = []); }
        if (plant === 'quiet' && engines.planted === uuid) { host.engineLeft = () => ({}); }
        if (op.vote) {
            host.setSpeedVote(true, true);
        }
        const joined = await (engines ? host.joinRoom() : host.joinRoom(60_000));
        session.replaying = false;
        if (session.left) { return; }
        if (!joined) {
            fail('joinFailed', `${uuid} at ${clock.now}`);
            return;
        }
        await putShip(session);
        if (session.left) { return; }
        await host.catchUpToRoomClock();
        if (session.left) { return; }
        session.ready = true;
        session.readyAt = clock.now;
        session.readyTick = engines && host.core.tick;
        clock.at(clock.now, () => onFrame(session, SIMULATION_STEP_MS));
    }

    /** The player's own ship goes in: on entry, and with each lift-off. */
    async function putShip(session) {
        const { uuid, world, host } = session;
        const { hull } = links.get(uuid).peer;
        const ship = makeShip(await gameData.data.Ship.get(shipIds[hull ?? 0]));
        if (hull !== undefined) {
            ship.components.set(CreditsComponent, { credits: 10_000 });
            ship.components.set(CargoComponent, new Map([['cargo:0', 3]]));
            ship.components.set(MissionsComponent, new Map());
        }
        const peerId = session.comm.uuid;
        ship.components.set(ControlledByComponent, { peerId });
        ship.components.set(MultiplayerData, { owner: peerId });
        const movement = ship.components.get(MovementStateComponent);
        const slot = Number(uuid.slice(1)) + 1;
        movement.position = new Position(80 * slot, 50);
        movement.rotation = new Angle(slot);
        movement.velocity = new Vector(0, 0);
        await completeEntity(world, ship);
        if (session.left) { return; }
        const encoded = world.resources.get(SerializerResource).encode(ship);
        if (engines) { session.gaveShip.push({ when: clock.now, what: mixedRooms.whatOfEncoded(`ship ${uuid}`, encoded) }); }
        await host.addEntity(`ship ${uuid}`, encoded);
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
        const { room } = session;
        const { id } = links.get(uuid);
        send(uuid, 'up', session, () => {
            session.goneFromServer = true;
            if (sessions.get(uuid) === session || session.memberSince !== undefined) {
                room.members.delete(id);
                publishMembers(room);
            }
        });
        session.ready = false;
        session.left = true;
        session.leftAt = clock.now;
        if (engines) {
            if (session.host) {
                const { host } = session;
                session.leftOnTheWay = host.resyncing || host.reinsertions.size > 0 || links.get(uuid).down;
                session.unsent = [...host.pendingInputs, ...host.heldOrders,
                    ...[...session.undelivered].filter(() => cut).flatMap(({ inputs }) => inputs)];
            }
            // As the kept worker does, whose engine the next system gets.
            takeStock(session);
            session.host?.close();
        }
    }
    /** What is to be known of a session at its end. */
    function takeStock(session) {
        const { host } = session;
        if (!host || session.stock) { return; }
        session.stock = { status: host.status(), depth: host.perfCounters().rollbackMaxDepth,
            standard: host.onStandardCore, recovering: host.resyncing || host.joinInFlight !== undefined,
            // (It gave up, and its worker stood still until the end: nobody could do anything about it.)
            noTurn: session.gaveUpAt !== undefined && clock.now < session.busyUntil && host.core.refusal !== undefined };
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

    /** What the player sees in `frame`, and the state behind it. */
    function look(session, frame) {
        const { host, screen, uuid, quit } = session;
        screen.show(frame, clock.now, host.core.tick);
        if (links.get(uuid).peer.engine !== 'ts') {
            const { tick, hash } = host.core.hashes();
            session.heads.push(`${tick}:${hash}`);
        }
        if (!quit) { return; }
        if (frame.events.some(({ name, entityUuids }) => name === DeathEvent.name && entityUuids?.includes(`ship ${uuid}`))) { quit.died = true; }
        quit.landed ||= session.landed;
        // (Back once the ships are, too, if the line went; or there is none any more.)
        // (A picture of a tick before the last one that the player saw lacks what came in between.)
        if (quit.back === undefined && host.core.tick >= (quit.before?.tick ?? 0) && !host.resyncing && !host.joinInFlight && host.reinsertions.size === 0 && !links.get(uuid).down
            && session.comm.uuid === links.get(uuid).id && host.core.refusal === undefined) {
            quit.since ??= clock.now;
            const after = screen.now();
            if (!after.what && clock.now - quit.since < 3000) { return; }
            quit.back = clock.now;
            quit.after = after;
            quit.backTick = host.core.tick;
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
                if (engines) { look(session, shown); }
            } catch (error) {
                fail('stepThrew', error?.stack ?? error);
                session.left = true;
                session.leftAt = clock.now;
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
        if ((args.cores || engines) && !op.npc) {
            // (No client sends a ship without one that is nobody's, and the
            // Rust engine takes none.)
            ship.components.set(DeathAIComponent, undefined);
        }
        ship.components.set(MultiplayerData, { owner: session.comm.uuid });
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

    /** A key goes down, or up. (When the trigger was held says how many rounds may be gone.) */
    function pressed(session, action, down) {
        if (action !== 'fireSecondary') { return; }
        if (down) { session.triggers.push({ from: clock.now, to: Infinity }); return; }
        const last = session.triggers.at(-1);
        if (last) { last.to = Math.min(last.to, clock.now); }
    }

    /** Something that changes what a player has. */
    async function deal(session, { what, at }) {
        const { host, uuid, world, comm } = session, own = `ship ${uuid}`;
        const press = (after, action) => clock.at(clock.now + after, () => {
            if (session.left || !session.ready) { return; }
            host.controlEvents([{ action, state: 'start' }]);
            pressed(session, action, true);
            clock.at(clock.now + 60, () => {
                if (session.left) { return; }
                host.controlEvents([{ action, state: false }]);
                pressed(session, action, false);
            });
        });
        if (what === 'fire') {
            press(0, 'nextSecondary');
            press(150, 'fireSecondary');
            return;
        }
        if (what === 'mission') {
            session.deals.push({ when: clock.now, what, id: 'nova:134' });
            await host.acceptMission({ missionId: 'nova:134', mission: { id: 'nova:134', acceptedDay: 0, acceptedAt: 'nova:128',
                travelPlanet: null, returnPlanet: null, cargoType: -1, cargoQty: 0, cargoLoaded: false, travelDone: false, deadlineDay: null } });
            return;
        }
        // (Beside the ship as it is now, and as fast.)
        const encoded = host.core.encodedEntity(own);
        const movement = encoded && world.resources.get(SerializerResource).decode(structuredClone(encoded)).right?.components.get(MovementStateComponent);
        if (!movement) { return; }
        session.deals.push({ when: clock.now, what, id: `${what} ${uuid} ${at}` });
        const data = await gameData.data.Ship.get(shipIds[what === 'plunder' ? 4 : 0]);
        const ship = what === 'plunder' ? makeNpc(data) : makeShip(data), id = `${what} ${uuid} ${at}`;
        ship.components.set(MultiplayerData, { owner: comm.uuid });
        ship.components.set(MovementStateComponent, { ...ship.components.get(MovementStateComponent),
            position: movement.position, rotation: movement.rotation, velocity: movement.velocity });
        if (what === 'plunder') {
            ship.components.set(CargoComponent, new Map([['cargo:1', 7]]));
            ship.components.set(DisabledComponent, { repairAt: null, hulk: true });
        } else {
            ship.components.set(PlayerEscortComponent, { player: own, parent: own, provenance: 'hired', deal: NO_DEAL });
            ship.components.set(FormationComponent, { leader: own, slot: at % 6 });
            ship.components.set(DeathAIComponent, undefined);
        }
        await completeEntity(world, ship);
        if (session.left) { return; }
        await host.addEntity(id, world.resources.get(SerializerResource).encode(ship));
        if (session.left || what !== 'plunder') { return; }
        clock.at(clock.now + 80, () => { if (!session.left) { host.setTarget(id); } });
        press(180, 'board');
        press(350, 'plunderCredits');
        press(480, 'plunderCargo');
        press(700, 'plunderDone');
    }
    /** What TypeScript plays and the Rust engine does not take: a ship that nobody sends so,
     * or a throttle without an end. */
    async function strange(session, { what, at }) {
        const { host, world, comm } = session;
        if (what === 'throttle') {
            host.analogControl({ heading: 1, throttle: Infinity });
            clock.at(clock.now + 500, () => { if (!session.left) { host.analogControl({ heading: null, throttle: null }); } });
            return;
        }
        const ship = makeShip(await gameData.data.Ship.get(shipIds[0]));
        ship.components.set(MultiplayerData, { owner: comm.uuid });
        const movement = ship.components.get(MovementStateComponent);
        movement.position = new Position(300, -300);
        movement.rotation = new Angle(1);
        movement.velocity = new Vector(0, 0);
        await completeEntity(world, ship);
        if (session.left) { return; }
        await host.addEntity(`${mixedRooms.STRANGE} ${at}`, world.resources.get(SerializerResource).encode(ship));
    }

    function perform(op) {
        const session = sessions.get(op.peer);
        const live = session && !session.left;
        if (op.kind === 'leave' && links.get(op.peer).down) {
            // (Nobody goes anywhere without a line.)
            return;
        }
        switch (op.kind) {
            case 'land':
                if (live && session.ready && !session.landed) {
                    session.landed = true;
                    session.landing = { at: clock.now, what: 'landing' };
                    session.host.removeEntity(`ship ${op.peer}`);
                    met(links.get(op.peer).down ? 'landed offline' : 'landed');
                    reached(session, 'landing');
                }
                break;
            case 'lift':
                if (live && session.ready && session.landed) {
                    session.landed = false;
                    session.landing = { at: clock.now, what: 'lift' };
                    met(links.get(op.peer).down ? 'lifted off offline' : 'lifted off');
                    putShip(session).catch(error => fail('liftThrew', error?.stack ?? error));
                    reached(session, 'lift');
                }
                break;
            case 'deal':
            case 'strange':
                if (live && session.ready && !session.landed && !session.host.resyncing && session.host.core.refusal === undefined) {
                    met(`${op.kind} (${op.what})`);
                    (op.kind === 'deal' ? deal : strange)(session, op).catch(error => fail('dealThrew', error?.stack ?? error));
                }
                break;
            case 'target':
                if (live && session.ready && op.other !== op.peer) {
                    session.host.setTarget(`ship ${op.other}`);
                }
                break;
            case 'late': {
                // (What it says changes no world.)
                const from = sessions.get(op.from);
                if (live && session.ready && from?.ready && !from.left && from.room === session.room) {
                    links.get(op.peer).late.set(`nobody ${op.at}`, op);
                    from.host.removeEntity(`nobody ${op.at}`);
                }
                break;
            }
            case 'cutNow':
                if (live) { cut(session, op); }
                break;
            case 'cutAt': {
                const link = links.get(op.peer);
                link.cutsAt = [...link.cutsAt ?? [], op];
                break;
            }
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
                    pressed(session, op.action, !session.held.has(op.action));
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
                    pressed(session, op.action, true);
                    pressed(session, op.action, false);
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
                    const resyncs = () => session.host.status().rollbackEvents.resync ?? 0;
                    const before = engines ? resyncs() : 0;
                    session.host.resync(true)
                        .catch(error => fail('resyncThrew', error?.stack ?? error));
                    if (engines && resyncs() > before) { session.askedResyncs++; }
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
        const update = Promise.all([...rooms.values()].map(({ archive }) =>
            archive.update().catch(error =>
                fail('archiveThrew', error?.stack ?? error))))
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
            } while (process._getActiveRequests().length > 0 || engines?.waiting > 0);
        }
        clock.now = Math.max(clock.now, untilMs);
    }

    /** What the sessions of a room told the server of their checkpoints, which is
     * to be what the log plays. */
    function checkTold(system, truths) {
        for (const session of allSessions.filter(s => s.room.system === system)) {
            for (const { tick, hash } of session.told) {
                if (!truths.has(tick)) { continue; }
                met('checkpoints compared');
                if (truths.get(tick) !== hash) {
                    fail('checkpointDiffers', `${session.uuid} (${links.get(session.uuid).peer.engine}) `
                        + `in ${system} at tick ${tick}`, session.uuid);
                }
            }
        }
    }
    /** What is to be known of everybody, and what each who gave up must have done
     * (simulation_bridge_host.ts leaveCore): gone back into the room once, in a
     * resync of its own unless it was at one or at its join already. */
    function judgeEngines() {
        const played = allSessions.filter(({ host }) => host).map(session => {
            takeStock(session);
            const { stock: { status, depth, standard, recovering, noTurn }, uuid } = session;
            const { engine } = links.get(uuid).peer;
            const counts = status.rollbackEvents ?? {};
            const name = `${uuid}.${session.index} (${engine}) in ${session.system}`;
            const fired = session.gaveUpAt !== undefined;
            if (fired && noTurn) {
                met('gave up, and left before its next step');
            } else if (fired && !recovering) {
                const resyncs = (counts.resync ?? 0) - session.resyncsBefore;
                if (status.coreRefusal === undefined) {
                    fail('refusalSwallowed', `${name} at ${session.gaveUpAt}`, name);
                } else if (!standard) {
                    fail('notOnTypeScript', name, name);
                }
                // (Whoever's line went, who was asked to, or had inputs come too late
                // has other reasons too.)
                const others = session.forcedResyncs > 0 || ['identityChanged', 'rollbackTooOld',
                    'retimeTooOld', 'lateRecord', 'stagingFailed', 'echoMissing'].some(event => counts[event] > 0);
                const due = session.gaveUpIn === 'flight' ? 1 : 0;
                if (!others && resyncs !== due) {
                    fail('giveUpCost', `${name} gave up in ${session.gaveUpIn}: `
                        + `${resyncs} resyncs, ${due} due`, name);
                }
                if (!others) { met(`give-ups whose cost was checked (${session.gaveUpIn})`); }
            } else if (!fired && status.coreRefusal !== undefined) {
                fail('unforcedRefusal', `${name}: ${status.coreRefusal}`, name);
            }
            if (session.gaveUpItself && !scenario.ops.some(({ kind }) => kind === 'strange')) {
                fail('unforcedRefusal', `${name} by itself: ${status.coreRefusal}`, name);
            }
            const { said } = session.screen;
            if (session.quit?.back !== undefined && said.at(-1) !== 'back') {
                fail('notTold', `${name} is back since ${Math.round(session.quit.back)}, and was told: ${said.join('; ') || 'nothing'}`, name);
            }
            if (session.neverTaken !== undefined) {
                fail('unforcedRefusal', `${name} never taken: ${session.neverTaken}`);
            }
            if (session.enginesDiffer !== undefined) {
                fail('enginesDiffer', `${name} at tick ${session.enginesDiffer}`);
            }
            return { peer: uuid, name, counts, refusal: status.coreRefusal,
                engine, standard, system: session.system, depth, asked: session.askedResyncs, forcedLate: session.forcedLate,
                world: [session.endsAs ?? ''], heads: session.heads, said, screen: session.screen, deals: session.deals, triggers: session.triggers, returned: session.returned ?? [], given: session.gaveShip, books: books.get(session.system),
                quit: session.quit, entered: session.enteredAt, leftAt: session.leftAt, desyncs: status.desyncCount,
                // (From the first frame on, by the engine that it was on.)
                from: session.readyTick, left: session.gaveUpTick,
                resumed: session.onKept === true,
                ticks: status.tick, rollbacks: status.rollbackDepth, joins: session.joins,
                told: session.told.map(({ tick, hash }) => `${tick}:${hash}`),
                events: Object.entries(counts).sort(([a], [b]) => a < b ? -1 : 1)
                    .map(entry => entry.join(' ')) };
        });
        return { played, moments, cuts, depths: [...engines.depths].sort(([a], [b]) => a - b) };
    }

    /** What the log says that the players have, by system (lib/mixed_rooms.mjs). */
    const books = new Map();
    let result;
    try {
        const end = 1000 + scenario.durationMs;
        await run(end);
        // No more inputs; every stall ends; let everything come through.
        // (A line that is away comes back by itself.)
        const unstalled = Math.max(clock.now, serverBusyUntil, lateUntil, ...[...links.values()].flatMap(link =>
            [link.stalledUntil.up, link.stalledUntil.down,
                link.lastDue.up, link.lastDue.down]));
        await run(unstalled + 6000);
        // (And every rebuild under way: a bad link's takes a while.)
        ending = true;
        if (plant === 'stuck' && sessions.get(engines.planted)?.host) {
            Object.defineProperty(sessions.get(engines.planted).host.unconfirmedRecords, 'size', { get: () => 1 });
        }
        const rebuilding = () => [...sessions.values()].some(session =>
            !session.left && (!session.ready || links.get(session.uuid).down
                || (engines && session.comm.uuid !== links.get(session.uuid).id)
                || session.hitchMs > 0 || clock.now < session.busyUntil
                || session.host.resyncing || session.host.joinInFlight));
        /** What the room has yet to confirm of a player's: it may be in the log beyond where all stop. */
        const open = ({ left, ready, host }) => left || !ready ? 0
            : host.pendingInputs.length + host.unconfirmedRecords.size + host.heldOrders.length + host.reinsertions.size;
        const unsettled = () => engines && [...sessions.values()].some(open);
        for (let i = 0; i < 90 && (rebuilding() || unsettled()); i++) {
            await run(clock.now + 2000);
        }
        for (const session of engines ? sessions.values() : []) {
            if (open(session) > 0) {
                const { host, uuid } = session;
                fail('neverSettled', `${uuid}: after three minutes ${host.pendingInputs.length} inputs wait to be sent, `
                    + `${host.unconfirmedRecords.size} for the room's word, ${host.heldOrders.length} for a ship, ${host.reinsertions.size} ships to go back`, uuid);
            }
        }
        // (Nobody gives up in the steps to the last tick: the room is not played on.)
        engines?.nobodyElse();
        const live = [...sessions.values()].filter(session => !session.left);
        for (const session of live) {
            if (!session.ready) {
                fail('neverReady', `${session.uuid} entered at ${session.enteredAt}`);
            }
        }
        for (const { system, archive, logged, ...room } of rooms.values()) {
            const parked = live.filter(session => session.ready
                && session.room.system === system);
            // (Where nobody is left, what they told while they were there, and all that they did.)
            const logTo = engines ? Math.max(0, ...logged.map(({ tick }) => tick), ...allSessions.filter(s => s.room.system === system)
                .flatMap(({ told }) => told.map(({ tick }) => tick))) : 0;
            if (parked.length === 0 && logTo === 0) { continue; }
            // (To the end of the log, too: a record may be for a tick that none has come to.)
            const parkAt = parked.length > 0
                ? Math.max(Math.max(...parked.map(tickOf)) + 1, ...(engines ? logged.map(({ tick }) => tick) : [])) : logTo;
            for (const session of parked) { session.parked = true; }
            for (const session of parked) {
                const status = session.host.status();
                if (status.desyncCount !== 0) {
                    fail('desyncCount', `${session.uuid} ${status.desyncCount}`);
                }
                if (status.resyncFailed) {
                    fail('resyncFailed', session.uuid);
                }
                for (let i = 0; tickOf(session) < parkAt && i < 2000; i++) {
                    session.host.step();
                }
                // (Who is at the end of what it has heard of the room waits for more.)
                for (let wait = 0; tickOf(session) < parkAt && wait < 20; wait++) {
                    await run(clock.now + 500);
                    for (let i = 0; tickOf(session) < parkAt && i < 200; i++) { session.host.step(); }
                }
                if (tickOf(session) !== parkAt) {
                    fail('cannotPark', `${session.uuid} at ${tickOf(session)} `
                        + `of ${parkAt}: ${JSON.stringify(status.rollbackEvents)}`);
                }
            }
            await run(clock.now + 4000);
            for (const session of parked) {
                session.host.step(0);
            }
            await run(clock.now + 500);
            const digests = new Map(parked.map(s => [s.uuid, digestOf(s)]));
            for (const session of parked) { session.endsAs = digests.get(session.uuid); }
            // The log itself, replayed from genesis up to the same tick.
            const replay = await makeSystem(system, gameData, 'node');
            await loadInputRecordsGameData(replay, logged);
            const byTick = new Map();
            for (const record of logged) {
                byTick.set(record.tick, [...byTick.get(record.tick) ?? [], record]);
            }
            let archiveChecked = 0;
            const truths = new Map();
            const died = new Set();
            if (engines) {
                replay.events.get(DeathEvent).subscribe(({ entities: uuids }) => {
                    for (const of of uuids ?? []) { died.add(typeof of === 'string' ? of : of.uuid); }
                });
                books.set(system, new mixedRooms.Books(scenario.peers.map(({ uuid }) => `ship ${uuid}`), replay));
            }
            const book = books.get(system);
            while (frame(replay) < parkAt) {
                const at = frame(replay) + 1;
                const records = byTick.get(at);
                if (records) {
                    applyInputRecords(replay, records);
                }
                if (book) { book.tick = at; }
                replay.step();
                book?.note(replay, at, records ?? []);
                if (engines && at % 60 === 0) {
                    truths.set(at, hashSimulationState(replay).hash);
                }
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
            if (archiveChecked === 0 && parked.length > 0) {
                fail('archiveNeverChecked', '');
            }
            if (engines) {
                checkTold(system, truths);
                for (const { uuid, landed } of parked) {
                    const ship = `ship ${uuid}`;
                    if (!landed && !replay.entities.has(ship) && !died.has(ship)) {
                        fail('shipLost', `${system}: ${ship} is in no world, and never died`, `${system} ${ship} gone`);
                    }
                    if (landed && replay.entities.has(ship)) {
                        fail('shipLost', `${system}: ${ship} has landed, and is there`, `${system} ${ship} there`);
                    }
                }
            }
            for (const session of parked) {
                if (session.host.provisional.size > 0) {
                    fail('provisionalLeft', `${session.uuid} `
                        + `${[...session.host.provisional.keys()].slice(0, 4)}`);
                }
            }
        }
        for (const { system, desyncs } of rooms.values()) {
            if (desyncs.length === 0) { continue; }
            fail('relayDesync', system + JSON.stringify(desyncs.map(d =>
                ({ tick: d.tick, convicted: d.convicted, settled: d.settledTick,
                    archiveOutvoted: d.archiveOutvoted })).slice(0, 3)));
        }
        // Every record sent is in the log once, as sent, in order.
        const ids = new Set([...scenario.peers.map(({ uuid }) => uuid),
            ...allSessions.flatMap(s => s.sent.map(({ sentBy }) => sentBy))]);
        for (const [{ system, logged }, uuid] of [...rooms.values()].flatMap(room =>
            [...ids].map(id => [room, id]))) {
            const sent = allSessions.filter(s => s.room.system === system)
                .flatMap(s => s.sent).filter(({ sentBy }) => sentBy === uuid);
            const own = logged.filter(record => record.peerId === uuid);
            const key = record => `${record.seq}:${JSON.stringify(record.inputs)}`;
            const a = sent.map(key), b = own.map(key);
            if (a.length !== b.length || a.some((k, i) => k !== b[i])) {
                const at = a.findIndex((k, i) => k !== b[i]);
                fail('notOnce', `${uuid}: sent ${a.length}, logged ${b.length}, first `
                    + `difference at ${at}: ${a[at]?.slice(0, 80)} / ${b[at]?.slice(0, 80)}`);
            }
        }
        for (const [{ logged }, uuid] of [...rooms.values()].flatMap(room =>
            [...ids].map(id => [room, id]))) {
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
            if (!session.host || engines) { continue; }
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
        const { relay, logged } = rooms.get('nova:128');
        stats.records = logged.length;
        stats.speeds = [...speeds].sort().join('/');
        stats.events = events;
        stats.endTick = relay.tick;
        stats.errors = errors.length;
        if (engines) {
            checkGiven();
            Object.assign(stats, judgeEngines());
        }
        result = { failures, stats, errors: errors.slice(0, 5), logged,
            logs: new Map([...rooms].map(([system, room]) => [system, room.logged])),
            feeds: allSessions.filter(session => session.feed)
                .map(({ uuid, feed }) => ({ uuid, feed })) };
    } catch (error) {
        fail('harnessThrew', error?.stack ?? error);
        result = { failures, stats: {}, errors: errors.slice(0, 5),
            logged: rooms.get('nova:128').logged };
    } finally {
        for (const { archive, relay } of rooms.values()) {
            archive.close();
            relay.close();
        }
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

/**
 * A scenario of --engines: on TypeScript as it is, on TypeScript with the same
 * players giving up, and on the engines drawn (lib/mixed_rooms.mjs). The failures
 * are those of the last two that the first does not have, of the same ship, player or
 * system (`of`); `standard` has the first one's, which are no fault of an engine or a give-up,
 * but leave the room without a proof: it does not count as passed.
 */
async function runMixed(scenario, opts, measured) {
    const quits = scenario.peers.some(({ givesUp }) => givesUp) || scenario.ops.some(({ kind }) => kind === 'strange');
    // (A fault of the host's own is there wherever somebody gives up.)
    const ofTheHost = mixedRooms.PLANTS[opts.plant]?.ofTheHost;
    const like = (ofTheHost ? undefined : measured?.like)
        ?? await runScenario(scenario, { ...opts, plant: ofTheHost ? opts.plant : undefined, as: 'like' });
    const alone = quits ? measured?.alone && !ofTheHost ? measured.alone
        : await runScenario(mixedRooms.withCuts(scenario, like.stats.cuts ?? []), { ...opts, plant: undefined, as: 'alone' }) : like;
    const mixed = await runScenario(scenario, { ...opts, as: 'mixed' });
    // (A run that broke off or never began says nothing of the engines, and proves nothing.)
    const standard = alone.failures, excused = f => !/Threw$|^never|^joinFailed$/.test(f.kind)
        && standard.some(({ kind, of, detail }) => kind === f.kind && (of ?? detail) === (f.of ?? f.detail));
    const failures = [];
    const fail = (kind, detail, of) => {
        if (!failures.some(f => f.kind === kind && f.of === of)) { failures.push({ kind, detail: String(detail).slice(0, 600), of }); }
    };
    for (const f of mixed.failures) { if (!excused(f)) { fail(f.kind, f.detail, f.of); } }
    for (const f of like.failures) { if (!excused(f)) { fail(f.kind, `(as imitated on TypeScript) ${f.detail}`, f.of); } }
    // (The TypeScript host does this whatever engine it has, and only where the script's lines fall so.)
    const deadBack = [like, alone, mixed].flatMap(({ stats }) => mixedRooms.deadBack(stats.played ?? []));
    for (const f of standard) { if (/Threw$|^never|^joinFailed$/.test(f.kind)) { fail(f.kind, `(with nobody giving up) ${f.detail}`, f.of); } }
    if (mixed.stats.played && like.stats.played && alone.stats.played) {
        const run = ({ logs, stats }) => ({ logs, played: stats.played });
        mixedRooms.compareRuns(run(like), run(mixed), fail);
        mixed.stats.others = mixedRooms.heldAgainstAlone(run(alone), run(mixed), mixed.stats.cuts, fail);
        for (const stay of mixed.stats.played) {
            mixedRooms.judgeCost(stay, run(alone), fail);
        }
    }
    // (Who is never in a system for long may come to no checkpoint.)
    const { played = [], moments } = mixed.stats, heads = played.reduce((n, stay) => n + stay.heads.length, 0);
    if (heads > 0) { moments['frames compared'] = heads; }
    if (!moments?.['checkpoints compared']) {
        if (heads > 0) { moments['rooms without a checkpoint'] = 1; } else { fail('nothingPlayed', `${played.length} stays, nothing compared`); }
    }
    return { ...mixed, failures, standard: [...standard.filter(excused), ...deadBack.filter((f, i) => deadBack.findIndex(({ of }) => of === f.of) === i)], measured: { like, alone } };
}
const runAny = (scenario, opts) => scenario.engines
    ? runMixed(scenario, opts) : runScenario(scenario, opts);

function mixedSummary(seed, { failures, standard, stats: { played = [], moments = {} } }) {
    const sum = of => played.reduce((n, one) => n + (of(one) ?? 0), 0);
    return `seed ${seed} ${failures.length ? 'FAIL ' + failures.map(({ kind }) =>
        `${kind}(${mixedRooms.POINT[kind] ?? '-'})`).join(',') : standard.length ? 'FAILS WITH TYPESCRIPT ALONE TOO' : 'ok'} `
        + `${[...new Map(played.map(({ peer, engine }) => [peer, engine])).values()]} `
        + `${played.length} stays, ${sum(one => one.ticks)} ticks, `
        + `${sum(one => one.rollbacks?.count)} rollbacks to ${Math.max(0, ...played.map(one => one.depth))}, `
        + `${sum(one => one.counts.resync)} resyncs, ${sum(one => one.counts.identityChanged)} back, `
        + `${played.filter(one => one.refusal !== undefined).length} gave up, `
        + `${moments['checkpoints compared'] ?? 0} checkpoints`
        + `${standard.length ? ` [TypeScript alone: ${standard.map(({ kind }) => kind)}]` : ''}`;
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
    if (result.standard) { return mixedSummary(seed, result); }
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
    const first = await runAny(scenario, opts);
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
        const result = await runAny(candidate, opts);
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
        'cutAt', 'cutNow', 'late', 'deal', 'strange', 'target', 'land', 'lift', 'tap', 'key', 'leave']) {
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
        for (const change of [{ jitterMs: 0 }, { frames: 'steady' }, { slowDataMs: 0 },
            ...(best.engines ? [{ givesUp: undefined }, { startMs: 0 }, { giveUpMs: 0 },
                { engine: 'ts' }, { engine: 'rust' }] : [])]) {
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
const opts = { mutate: typeof args.mutate === 'string' ? args.mutate : undefined,
    plant: typeof args.plant === 'string' ? args.plant : undefined };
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
    const result = await runAny(small, opts);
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
        const result = await runAny(scenario, opts);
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
} else if (opts.plant) {
    // Each fault has to be found in one of the seeds, and not without it.
    const names = opts.plant === 'all' ? Object.keys(mixedRooms.PLANTS) : [opts.plant];
    let missed = 0;
    for (const plant of names) {
        let tried = 0, found;
        const { point, kinds } = mixedRooms.PLANTS[plant];
        const isIt = ({ kind }) => kinds ? kinds.includes(kind) : mixedRooms.POINT[kind] === point;
        // (--every: in which of the seeds is it found?)
        for (let seed = Number(positional[0]); seed <= Number(positional[1]) && (!found || args.every); seed++) {
            const scenario = makeScenario(seed);
            if (!mixedRooms.plantedIn(scenario, plant)) { continue; }
            const { failures, measured, stats } = await runMixed(scenario, { plant });
            tried++;
            const clean = failures.some(isIt) && await runMixed(scenario, {},
                mixedRooms.PLANTS[plant].ofTheHost ? { alone: measured.alone } : measured);
            const finds = clean && clean.failures.length === 0 && clean.standard.length === 0;
            if (finds) { found ??= { seed, failures: failures.filter(isIt) }; }
            real.log(`   ${plant}: seed ${seed}${finds ? ' finds it' : ' does not'}`
                + `: ${[...new Set(failures.map(({ kind }) => kind))].join(', ') || 'nothing fails'}`
                + ` (put in ${stats.moments?.PLANT ?? '?'} times; give-ups: ${(stats.played ?? []).flatMap(({ cost, kept }) => cost ? `${cost}${kept ? ', has all it had' : ''}` : []).join('; ') || 'none'})`);
        }
        missed += found ? 0 : 1;
        real.log(`plant ${plant}: ${found ? `found in seed ${found.seed}, the ${tried}. that has it: `
            + found.failures.map(({ kind, detail }) =>
                `\n   point ${mixedRooms.POINT[kind] ?? '-'} ${kind}: ${detail.slice(0, 200)}`).join('')
            : `NOT FOUND in ${tried} rooms that have it`}`);
    }
    process.exitCode = missed ? 1 : 0;
} else {
    const from = Number(positional[0] ?? 1), to = Number(positional[1] ?? from);
    let failed = 0, unproved = 0, listed = 0;
    for (let seed = from; seed <= to; seed++) {
        const scenario = makeScenario(seed);
        scenario.mode = MODE;
        const started = process.hrtime.bigint();
        const result = await runAny(scenario, opts);
        if (comparison) {
            await compareCores(result);
        }
        const seconds = Number(process.hrtime.bigint() - started) / 1e9;
        real.log(`${summary(seed, result)} | ${seconds.toFixed(1)}s`);
        if (args.report) {
            fs.appendFileSync(args.report, JSON.stringify({ seed, mode: MODE, seconds,
                plant: opts.plant, failures: result.failures, standard: result.standard,
                peers: scenario.peers, errors: result.errors, ...result.stats },
                (key, value) => ['world', 'heads', 'screen', 'told', 'books', 'given', 'deals', 'triggers', 'returned'].includes(key) ? undefined : value) + '\n');
        }
        if (result.failures.length === 0 && result.standard?.length > 0) {
            unproved++;
            const why = mixedRooms.KNOWN_ROOMS[`${MODE} ${seed}${args.draws === 'first' ? ' first' : ''}`];
            if (why) { listed++; }
            real.log(`   ${why ? `known: ${why}` : 'not known (KNOWN_ROOMS, lib/mixed_rooms.mjs)'}`);
        }
        for (const failure of result.standard ?? []) {
            real.log(`   TypeScript alone: ${failure.kind}: ${failure.detail}`);
        }
        if (args.twice) {
            const again = await runAny(scenario, opts);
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
    real.log(`${to - from + 1} seeds, ${failed} failed${args.engines
        ? `, ${unproved} that fail with TypeScript alone too (${listed} known)` : ''}`);
    process.exitCode = failed || unproved > listed ? 1 : 0;
}
process.exit();
