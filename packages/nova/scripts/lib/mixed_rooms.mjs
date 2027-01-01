/**
 * Rooms of mixed engines for late_inputs_fuzz.mjs --engines: who plays on what,
 * who gives up and when, what each takes longer for, and what has to hold.
 *
 * A seed is played three times, on the same virtual clock:
 *
 *   alone  everybody on TypeScript, and nobody gives up (only if somebody does);
 *   like   everybody on TypeScript; who is to give up does so at the same call, on
 *          a TypeScript core that then refuses (Tap), for a second one;
 *   mixed  each on the engine drawn for it. The refusals are the wasm's own.
 *
 * Time passes for the clock alone, so `mixed` has to come out as `like` did
 * (compareRuns): every record of both rooms' logs in its order; of each player's
 * stay every checkpoint told, what the host counted of itself (rollbacks, holds,
 * resyncs, retimed ..), when it asked to join, and its world at the end. Both are
 * also held, as every room of late_inputs_fuzz.mjs, against a clean replay of the
 * log by the TypeScript engine: each checkpoint told, the archive's, each last
 * world. `alone` says what a give-up costs the others (othersResyncs): every line
 * that went in `like` goes there at the same time, asked for by the clock. What a
 * player who gives up must do is judged by itself (judgeEngines, giveUpCost).
 *
 * What only these rooms have, and how it comes about:
 *   - Rust starting, giving up: what it may take longer for is drawn, and passes in
 *     all three runs. How long it really takes is measured nowhere here.
 *   - A record seconds after those behind it, and a rollback beyond the ring, are
 *     forced (`late`): no line that keeps its order brings them, as the host steps
 *     no further past what is confirmed than it can go back. For the second it
 *     misreads once where the ring begins (misreadRing).
 *
 * What is left out:
 *   - Anything that TypeScript alone fails at (`standard`) is no failure of the mixed
 *     room, by its kind: it is told, and the comparison with `like` still holds. (But
 *     one in which a run breaks off, or in which nothing was played, has failed.)
 *   - What only the display gets (frames, events, sounds): core_comparison.ts and
 *     rust/bench/bridge compare that. Here only what the host counts of it.
 *   - `settled` as the call to give up at; a host and a worker with messages between
 *     them; real time; a page that is reloaded; a server that starts anew (the two
 *     browser scripts, rust_party_browser.mjs and rust_jumps_browser.mjs, and
 *     reconnect_fuzz.mjs --core=mixed have some of these).
 *   - Real game data, and large fleets: a room has some forty ships.
 *   - Two engines that are wrong in the same way, as TypeScript is the measure.
 *
 * The three points that are proved, and what breaks each, are in POINT.
 */
import { builtEngine } from '../../dist/src/rust_engine/built_engine.js';
import { EngineSaysNo } from '../../dist/src/rust_engine/engine_calls.js';
import { engineCore, WorkerEngine } from '../../dist/src/communication/engine_cores.js';
import { ROLLBACK_HISTORY_CAPACITY } from '../../dist/src/communication/simulation_bridge_host.js';
import { TypeScriptCore } from '../../dist/src/communication/typescript_core.js';

export const SYSTEMS = ['nova:128', 'nova:129'];

/** 1: every checkpoint alike for all who were there. 2: nothing that the room with
 * TypeScript alone would not have had. 3: who gives up goes on, and nobody notices. */
export const POINT = {
    checkpointDiffers: 1, worldDiffers: 1, archiveHash: 1, desyncCount: 1, relayDesync: 1, tooFewCheckpoints: 1,
    logDiffers: 2, hostDiffers: 2, toldDiffers: 2, unforcedRefusal: 2, enginesDiffer: 2, shipLost: 2, notOnce: 2,
    nothingPlayed: 2, resyncFailed: 2, cannotPark: 2, neverReady: 2, stepThrew: 2, provisionalLeft: 2,
    refusalSwallowed: 3, giveUpCost: 3, notOnTypeScript: 3,
};

// ------------------------------------------------------------------ the draws

/** Adds to a scenario what only these rooms have, from a generator of its own. */
export function drawMixed(scenario, r) {
    const { durationMs } = scenario;
    scenario.engines = true;
    for (const peer of scenario.peers) {
        peer.engine = r.pick(['ts', 'ts', 'ts', 'rust', 'rust', 'rust', 'rust', 'both', 'both']);
        // What a slow computer makes of it: a worker that stands still while the
        // engine starts, and while another takes over.
        peer.startMs = r.pick([0, 0, 0, 40, 200, 900, 3000]);
        peer.giveUpMs = r.pick([0, 0, 50, 300, 1500, 5000]);
    }
    if (scenario.peers.every(({ engine }) => engine === 'ts')) {
        r.pick(scenario.peers).engine = 'rust';
    }
    const onRust = scenario.peers.filter(({ engine }) => engine !== 'ts');
    for (const peer of onRust) {
        if (!r.chance(0.4)) { continue; }
        const call = r.pick(['step', 'step', 'step', 'rollbackTo', 'rollbackTo', 'fastForward', 'restoreBaseline', 'frame']);
        peer.givesUp = {
            call,
            how: r.pick(['no', 'trap']),
            nth: { step: r.int(1, 2000), rollbackTo: r.int(1, 25), fastForward: r.int(1, 3),
                restoreBaseline: r.int(1, 3), frame: r.int(1, 1500) }[call],
            // So many ticks are played in the call before it happens.
            after: call === 'rollbackTo' ? r.pick([0, 0, 1, 3, 10]) : call === 'fastForward' ? r.int(0, 80) : 0,
        };
    }
    const ops = scenario.ops;
    for (const { uuid, givesUp } of scenario.peers) {
        /** What the line may go in the middle of. */
        const moments = ['join', 'replay', 'resync', 'resyncReplay', ...givesUp ? ['giveUp', 'giveUp', 'giveUp'] : []];
        let system = SYSTEMS[0];
        for (const op of ops) {
            if (op.peer !== uuid) { continue; }
            // (Most who go out and come back were in the other system for it.)
            if (op.kind === 'enter') {
                if (system !== SYSTEMS[0]) { moments.push('jump'); }
                op.system = system;
            }
            if (op.kind === 'leave' && r.chance(0.6)) { system = SYSTEMS[1 - SYSTEMS.indexOf(system)]; }
        }
        if (r.chance(0.5)) {
            moments.push('landing', 'landing', 'lift', 'lift');
            for (let at = r.int(3000, 9000); at < durationMs; at += r.int(3000, 14_000)) {
                ops.push({ at, kind: 'land', peer: uuid });
                at += r.pick([50, 300, 1500, 4000]);
                ops.push({ at, kind: 'lift', peer: uuid });
            }
        }
        if (r.chance(0.5)) {
            // (The first may wait for the very first join.)
            for (let at = r.pick([0, r.int(4000, 12_000)]); at < durationMs; at += r.int(6000, 20_000)) {
                const moment = r.pick(moments);
                ops.push({ at, kind: 'cutAt', peer: uuid, moment,
                    // (A replay takes no time by this clock: between two of its breaks.)
                    inMs: /replay/i.test(moment) ? 0 : r.pick([0, 0, 5, 30, 120, 400]), ...awayFor(r) });
            }
        } else if (r.chance(0.3)) {
            ops.push({ at: r.int(3000, durationMs), kind: 'cutNow', peer: uuid, ...awayFor(r) });
        }
        for (let at = r.int(3000, 9000); at < durationMs; at += r.int(1500, 9000)) {
            ops.push({ at, kind: 'target', peer: uuid, other: r.pick(scenario.peers).uuid });
            ops.push({ at: at + 50, kind: 'tap', peer: uuid, action: 'fireSecondary' });
        }
        // A worker that stands still for seconds.
        if (r.chance(0.2)) {
            ops.push({ at: r.int(3000, durationMs), kind: 'hitch', peer: uuid, forMs: r.pick([2500, 4000, 8000]) });
        }
        // A line that stays up and lets nothing by for longer than a request for the room waits.
        if (r.chance(0.2)) {
            const waits = ops.filter(({ at, kind, peer }) => at < durationMs && peer === uuid && (kind === 'enter' || kind === 'resync'));
            const at = Math.max(0, r.pick(waits).at - 1), forMs = r.pick([11_000, 21_000, 24_000, 30_000]);
            ops.push({ at, kind: 'stall', peer: uuid, way: r.pick(['up', 'down', 'both']), forMs });
            // (And time to play on after it.)
            scenario.durationMs = Math.max(scenario.durationMs, at + forMs + 8000);
        }
        // A join that loses its line, and loses the next one too.
        if (r.chance(0.12)) {
            const { at } = r.pick(ops.filter(({ kind, peer }) => peer === uuid && kind === 'enter'));
            for (const moment of ['join', r.pick(['join', 'replay'])]) {
                ops.push({ at: Math.max(0, at - 1), kind: 'cutAt', peer: uuid, moment, inMs: r.pick([0, 5, 30, 120]), ...awayFor(r) });
            }
        }
        // A record of another that comes long after what was sent behind it. (No line
        // that keeps its order does that: the host steps no further past what the
        // room has confirmed than it can go back.)
        if (r.chance(0.25)) {
            for (let i = 0; i < 2; i++) {
                ops.push({ at: r.int(6000, durationMs), kind: 'late', peer: uuid, forMs: r.pick([7000, 9000, 12_000]), deep: r.chance(0.5),
                    from: r.pick(scenario.peers.filter(peer => peer.uuid !== uuid)).uuid });
            }
        }
    }
    scenario.ops = ops.filter(op => op.at < durationMs).sort((a, b) => a.at - b.at);
}

/** How long a line is away, and when the server hears that it is: at once, later, or
 * only by the new connection or its silence (half open). */
const awayFor = r => ({ awayMs: r.pick([0, 20, 150, 600, 2000, 6000]), heardMs: r.pick([0, 0, 200, 3000, null]) });

/** Who has the fault `plant`, or nobody in this scenario. */
export const plantedIn = ({ peers }, plant) => peers.find(({ engine, givesUp }) => engine === 'rust'
    && (!PLANTS[plant].ofWhoGivesUp || givesUp))?.uuid;

// -------------------------------------------------------------- the one run

/** The engines of one run of a scenario. `as`: alone, like or mixed. `plant`: a
 * fault in the first Rust player's (PLANTS). */
export class Engines {
    /** Real time that the clock must wait for: a wasm that starts. */
    waiting = 0;
    /** Each player's own worker: its engine, kept from system to system, until it gives up. */
    workers = new Map();
    depths = new Map();
    constructor(as, scenario, { gameData, makeSystem, plant }) {
        Object.assign(this, { as, scenario, gameData, makeSystem, plant });
        this.planted = plant && plantedIn(scenario, plant);
    }

    /** What the session's host makes its core with, or nothing for the standard one. */
    async coreFor(session, peer, world, data, onFire) {
        const worker = this.workers.get(peer.uuid) ?? { calls: {}, rooms: 0, engine: new WorkerEngine() };
        this.workers.set(peer.uuid, worker);
        const plan = this.as === 'alone' ? undefined : peer.givesUp;
        if (peer.engine === 'ts' || worker.gaveUp || (this.as !== 'mixed' && !plan)) { return undefined; }
        const taken = makeCore => options => {
            const planted = this.planted === peer.uuid && PLANTS[this.plant];
            const core = makeCore(planted?.options?.(options) ?? options);
            const tap = new Tap(planted?.core?.(core) ?? core, core, plan, worker, () => {
                worker.gaveUp = true;
                onFire();
            }, { depths: this.depths, swallows: planted?.swallows, both: peer.engine === 'both' });
            return tap.core;
        };
        const another = async () => {
            const made = await this.makeSystem(session.system, data, 'worker');
            made.resources.set(session.CommunicatorResource, session.comm);
            return made;
        };
        if (this.as !== 'mixed') {
            const own = await another();
            return { makeCore: taken(options => new TypeScriptCore(own, data, options)) };
        }
        this.waiting++;
        try {
            const { makeCore, refusal } = await engineCore({ kind: peer.engine, ...await builtEngine(this.gameData) }, world, another,
                ({ tick }) => { session.enginesDiffer = tick; }, undefined, worker.engine);
            if (!makeCore) {
                session.neverTaken = refusal;
                return undefined;
            }
            session.onKept = worker.rooms++ > 0;
            return { makeCore: taken(makeCore) };
        } finally {
            this.waiting--;
        }
    }

    /** From now on nobody gives up. */
    nobodyElse() {
        for (const worker of this.workers.values()) { worker.over = true; }
    }
}

/** As rust_core.ts has it. */
const EVERY = 15;
const NOTHING = () => ({ added: [], changed: [], removed: [] });

/** A core with its calls counted, that gives up at the one it is told to: in the
 * wasm, if it has one, or else by itself as SimulationCore.refusal says. */
class Tap {
    refusal;
    fired = false;
    constructor(inner, real, plan, worker, onFire, { depths, swallows, both }) {
        Object.assign(this, { inner, plan, worker, onFire, depths, swallows, both });
        this.calls = (real.rust ?? real).calls;
        this.rust = real.rust ?? real;
        const tap = this;
        this.core = new Proxy(inner, {
            get(target, name) {
                if (name === 'refusal') { return tap.swallows ? undefined : tap.refusal ?? target.refusal; }
                const value = Reflect.get(target, name, target);
                if (typeof value !== 'function') { return value; }
                return CALLS[name] ? (...args) => tap.call(name, value.bind(target), args) : value.bind(target);
            },
        });
    }

    call(name, play, args) {
        if (this.refusal !== undefined) { return CALLS[name].refused(); }
        const counts = this.worker.calls;
        counts[name] = (counts[name] ?? 0) + 1;
        if (!this.plan || this.worker.gaveUp || this.worker.over || this.plan.call !== name || counts[name] !== this.plan.nth) {
            const from = this.inner.tick, result = this.noting(name, play, args);
            if (name === 'rollbackTo' && result !== false) {
                this.depths.set(from - args[0], (this.depths.get(from - args[0]) ?? 0) + 1);
            }
            return result;
        }
        return this.calls ? this.armed(play, args) : this.feigned(name, play, args);
    }

    /** Which ticks a broken wasm's core would go back to (ANSWERS_EVERY, rust_core.ts). */
    answers = [0];
    noting(name, play, args) {
        if (this.calls || this.plan?.how !== 'trap') { return play(...args); }
        const before = this.inner.tick;
        if (name === 'rollbackTo') { this.answersTo(this.inner.tick, args[0]); }
        const result = play(...args);
        if (name.startsWith('restore')) {
            this.answers = [this.inner.tick];
        } else if (name === 'rollbackTo') {
            if (result === false) { this.answers = this.answers.filter(tick => tick <= before); }
            this.answersTo(before);
        } else if (name === 'step') {
            this.answersTo(this.inner.tick);
        } else if (name === 'fastForward') {
            // (One long way keeps the last of them alone. Both at once play it in slices, and keep all.)
            return result.then(() => this.answersTo(this.inner.tick, undefined,
                this.both ? before : Math.max(before, this.inner.tick - ROLLBACK_HISTORY_CAPACITY + 1)));
        }
        return result;
    }
    /** They were kept on the way to `tick`, from `back` if it went back there; before `from` none were. */
    answersTo(tick, back = Infinity, from = 0) {
        this.answers = this.answers.filter(kept => kept <= back);
        for (;;) {
            const next = Math.max(this.answers.at(-1) + EVERY, from);
            if (next > Math.min(tick, back)) { return; }
            this.answers.push(next);
        }
    }

    /** Goes back to `tick`, and has the records for all later ones still: these go back into the
     * room if the line goes too. */
    goBack(tick) {
        const { inner } = this, present = inner.tick;
        const later = Array.from({ length: present - tick + 1200 }, (_, i) => [tick + 1 + i, inner.getInputs(tick + 1 + i)]);
        if (!inner.rewindTo(tick)) { return false; }
        for (const [at, records] of later) { if (records) { inner.setInputs(at, records); } }
        return true;
    }

    fire() {
        if (this.fired) { return; }
        this.fired = true;
        this.onFire();
    }

    /** The wasm says no, or breaks, after `after` more ticks; at the first thing it is
     * asked that is no tick, if the call plays none. */
    armed(play, args) {
        const { calls, plan: { how, call, after } } = this;
        const exports = calls.exports, instance = calls.instance;
        let ticks = 0, broken = false;
        const steps = ['step', 'rollbackTo', 'fastForward'].includes(call);
        const about = name => (steps ? name === 'step' && ticks++ >= after : name !== 'last_str' && name !== 'last_len') && !this.fired;
        const wrapped = new Proxy({}, {
            get: (_, name) => {
                const value = exports[name];
                return typeof value !== 'function' ? value : (...given) => {
                    if (broken) { throw new WebAssembly.RuntimeError('memory access out of bounds (made up)'); }
                    if (!about(name)) { return value(...given); }
                    this.fire();
                    if (how === 'trap') {
                        broken = true;
                        throw new WebAssembly.RuntimeError('unreachable (made up)');
                    }
                    if (steps) {
                        // (A refused tick is void: the engine is where it was before its inputs.)
                        calls.check(exports.restore(this.rust.ring.at(-1).slot));
                    }
                    throw new EngineSaysNo('made up for this check');
                };
            },
        });
        calls.exports = wrapped;
        calls.instance = { exports: wrapped };
        const done = result => {
            if (!this.fired) {
                // (The call had less to do than that.)
                calls.exports = exports;
                calls.instance = instance;
            }
            return result;
        };
        const result = play(...args);
        return result instanceof Promise ? result.then(done) : done(result);
    }

    feigned(name, play, args) {
        const { plan: { after, how } } = this, { inner } = this;
        const refuse = () => {
            this.fire();
            if (how === 'trap') {
                this.answersTo(inner.tick);
                this.goBack(this.answers.at(-1));
            }
            this.refusal = 'made up for this check';
            return CALLS[name].refused();
        };
        if (name === 'rollbackTo') {
            const [to] = args;
            if (inner.tick - to <= after || !this.goBack(to)) { return this.noting(name, play, args); }
            this.answersTo(to, to);
            for (let i = 0; i < after; i++) { inner.step(); }
        }
        if (name === 'fastForward') {
            const left = args[0] - this.inner.tick;
            return left <= after ? this.noting(name, play, args) : this.noting(name, play, [this.inner.tick + after, args[1]]).then(async () => {
                refuse();
                if (this.both && left >= args[1]) {
                    // (Both at once play in slices, and pause after one that was to be whole.)
                    await new Promise(resolve => setTimeout(resolve));
                }
            });
        }
        if (name === 'restoreBaseline') { this.noting(name, play, args); }
        return refuse();
    }
}

/** What each answers once nothing is played any more. */
const CALLS = {
    step: { refused: () => undefined }, rollbackTo: { refused: () => false }, rewindTo: { refused: () => false },
    fastForward: { refused: () => Promise.resolve() }, restoreBaseline: { refused: () => undefined },
    restoreGenesis: { refused: () => undefined }, frame: { refused: NOTHING }, settled: { refused: () => undefined },
};

// ---------------------------------------------------------------- the checks

const first = (a, b) => {
    const at = a.findIndex((x, i) => x !== b[i]);
    return at < 0 && a.length === b.length ? undefined : at < 0 ? a.length : at;
};

/** A record as text. (The engines list an entity's components in different orders,
 * which no world goes by.) */
const text = record => JSON.stringify(record, (key, value) => key === 'components' && Array.isArray(value)
    ? [...value].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0) : value);

/** What `mixed` has otherwise than `like`, each of which is a failure. */
export function compareRuns(like, mixed, fail) {
    for (const [system, log] of like.logs) {
        const a = log.map(text), b = mixed.logs.get(system).map(text), at = first(a, b);
        if (at !== undefined) { fail('logDiffers', `${system} record ${at} of ${a.length}/${b.length}: ${a[at]?.slice(0, 160)} / ${b[at]?.slice(0, 160)}`); }
    }
    for (const [i, one] of like.played.entries()) {
        const two = mixed.played[i];
        for (const [what, kind] of [['told', 'toldDiffers'], ['events', 'hostDiffers'], ['joins', 'hostDiffers'], ['world', 'worldDiffers']]) {
            const a = one[what], b = two[what], at = first(a, b);
            if (at !== undefined) { fail(kind, `${one.name} ${what} ${at} of ${a.length}/${b.length}: ${a[at]} / ${b[at]}`); }
        }
    }
}

/** The scenario for `alone`: every line goes when it went in `like`. (Those drawn to go
 * as somebody gives up would not, and a line that goes changes the others' room: a vote
 * on its speed goes with it.) */
export const withCuts = (scenario, cuts) => ({ ...scenario,
    ops: [...scenario.ops.filter(({ kind }) => kind !== 'cutAt' && kind !== 'cutNow'), ...cuts].sort((a, b) => a.at - b.at) });

/**
 * How often those who did not give up took the room anew, here and if nobody gives
 * up; without those that the scenario asks for, which one under way swallows.
 * `steady`: only those whose own line never went. In one room either may have more:
 * with other messages on the lines each has another delay, and a line that goes as a
 * join is answered goes a moment before or after it. Each steady one that has more is
 * to be explained (--trace=why). Of the others those of `mixed` have a few more, as its
 * lines are aimed at the middle of a join and those of `alone` go by the clock: the
 * other way round (aimed in `alone`, by the clock in the other) it was `alone` that had
 * them, 165 to 150 in 111 rooms, where it had been 152 to 162.
 */
export function othersResyncs(alone, mixed, cuts) {
    const gaveUp = new Set(mixed.played.filter(({ refusal }) => refusal !== undefined).map(({ peer }) => peer));
    const lost = new Set(cuts.map(({ peer }) => peer));
    const count = (run, steady) => run.played.filter(({ peer }) => !gaveUp.has(peer) && !(steady && lost.has(peer)))
        .reduce((sum, { counts, asked }) => sum + (counts.resync ?? 0) - asked + (counts.joinRetry ?? 0), 0);
    return gaveUp.size > 0 ? { here: count(mixed), alone: count(alone),
        steady: { here: count(mixed, true), alone: count(alone, true) } } : undefined;
}

// ---------------------------------------------------------------- the faults

const notOf = (records, kind) => records.map(record => record.inputs.some(input => input.kind === kind)
    ? { ...record, inputs: record.inputs.filter(input => input.kind !== kind) } : record);
/** `core` with `setInputs` by another. */
const withInputs = set => core => new Proxy(core, {
    get(target, name) {
        const value = Reflect.get(target, name, target);
        return name === 'setInputs' ? (tick, records) => set(target, tick, records)
            : typeof value === 'function' ? value.bind(target) : value;
    },
});

/** Faults for the checks to find, each in one Rust player, and by which point at least. */
export const PLANTS = {
    /** One checkpoint's hash is another. */
    hash: {
        point: 1,
        options: options => {
            let at;
            return { ...options, listener: { ...options.listener,
                checkpoint: (tick, hash) => {
                    // (Told anew with each rollback across it.)
                    at ??= tick >= 600 ? tick : undefined;
                    options.listener.checkpoint(tick, tick === at ? hash.replace(/^./, c => c === '0' ? '1' : '0') : hash);
                } } };
        },
    },
    /** A player's keys take effect a tick late. */
    lateInput: { point: 1 },
    /** A record of another player is not played. */
    dropRecord: { point: 1 },
    /** Who leaves stays. */
    keepsShip: { point: 1, core: withInputs((core, tick, records) => core.setInputs(tick, notOf(records, 'removePeer'))) },
    /** The engine has given up, and its core does not say so. */
    swallowed: { point: 3, swallows: true, ofWhoGivesUp: true },
    /** Who gave up takes the room once more than it needs to. */
    resyncTwice: { point: 3, ofWhoGivesUp: true },
};
for (const [name, put] of [
    ['lateInput', (core, tick, late) => core.setInputs(tick + 1, [...core.getInputs(tick + 1) ?? [], late])],
    ['dropRecord', () => undefined]]) {
    PLANTS[name].core = core => {
        let of, home;
        return withInputs((target, tick, records) => {
            const own = of === undefined ? tick > 600 && records.find(({ inputs }) => inputs.some(({ kind }) => kind === 'control'))
                : tick === home && records.find(({ peerId, seq }) => `${peerId}#${seq}` === of);
            if (!own) { return target.setInputs(tick, records); }
            target.setInputs(tick, records.filter(record => record !== own));
            if (of === undefined) {
                of = `${own.peerId}#${own.seq}`;
                home = tick;
                put(target, tick, own);
            }
        })(core);
    };
}
