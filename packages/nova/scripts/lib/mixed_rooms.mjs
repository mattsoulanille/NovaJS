/**
 * Rooms of mixed engines for late_inputs_fuzz.mjs --engines: who plays on what,
 * who gives up and when, what each takes longer for, and what has to hold.
 *
 * A seed is played three times, on the same virtual clock:
 *
 *   alone  everybody on TypeScript, and nobody gives up (only if somebody does);
 *   like   everybody on TypeScript; who is to give up does so at the same call, on
 *          a TypeScript core that stands where the Rust one would (Imitation), and
 *          goes on on a second one;
 *   mixed  each on the engine drawn for it.
 *
 * Time passes for the clock alone, so `mixed` has to come out as `like` did
 * (compareRuns): every record of both rooms' logs in its order; of each player's
 * stay every checkpoint told, what the host counted of itself (how many rollbacks,
 * holds, resyncs, retimed .. there were: the counters at the end, not each event),
 * when it asked to join, what the page was told of an engine that was left, and its
 * world at the end, if the player was still there. Of everybody on Rust or on both
 * also the hash of the state behind every frame, in every room: a state that is wrong
 * and right again before the next checkpoint shows there and nowhere else. A core that
 * broke has no state in the one frame of it, which both runs must show alike.
 * All three are also held, as every room of late_inputs_fuzz.mjs, against a clean
 * replay of the log by the TypeScript engine: each checkpoint told, the archive's,
 * each last world.
 *
 * So what a give-up does is measured against an imitation, made by the same rule as
 * rust_core.ts and with the same host: what host or rule gets wrong is in both. For
 * that there is `alone`, in which every line goes that went in `like`, at the same time:
 *   - who gave up must have, once they are back, what they have there: money, cargo,
 *     missions, hull, escorts, rounds and fighters (judgeCost). Who is back sooner or later
 *     than there has another fight, though, and may fire, hire and plunder in one of the two
 *     only. So the same is asked of the books of the player's own room too, which is a clean
 *     replay of its log (Books, byTheBooks): each change there must have its reason, and a
 *     ship that is put back must have what it had. What `alone` has otherwise passes only if
 *     the books account for it. Each stay's `cost` in the report says by which of the two it
 *     was judged, or why by none, and `apart` what only the books could say;
 *   - whoever's own line never went takes no room anew for it (heldAgainstAlone);
 *   - how often who gives up goes back into the room is counted, where nothing else asks
 *     for it (judgeEngines, giveUpCost).
 * And every input that somebody was given is in the log, if their line never went
 * (checkGiven).
 *
 * What only these rooms have, and how it comes about:
 *   - Rust starting, giving up: what it may take longer for is drawn, and passes in
 *     all three runs. How long it really takes is measured nowhere here.
 *   - A give-up is made up in the wasm's exports (Tap.armed), except where something comes
 *     that the engine does not take (`strange`: a ship without what every client sends, a
 *     throttle without an end). No client of the game sends either.
 *   - A record seconds after those behind it, and a rollback beyond the ring, are
 *     forced (`late`): no line that keeps its order brings them, as the host steps
 *     no further past what is confirmed than it can go back. For the second it
 *     misreads once where the ring begins (misreadRing).
 *
 * A room in which `alone` fails proves nothing: it is no failure of the engines, but
 * does not count as passed either, and ends the run with an error if KNOWN_ROOMS does not
 * have it. What `like` or `mixed` fail at beyond that, of another ship or player too, is a failure.
 *
 * What is left out:
 *   - What only the display gets (events, sounds, all that a frame has but what a player
 *     owns): a fault in that is not seen here. core_comparison.ts and rust/bench/bridge
 *     compare it.
 *   - `settled` as the call to give up at; an engine that does not take back a tick it
 *     refused (rust/crates/sim_wasm/src/lib.rs tests that); a host and a worker with messages between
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
import { RustCore } from '../../dist/src/rust_engine/rust_core.js';
import { engineCore, WorkerEngine } from '../../dist/src/communication/engine_cores.js';
import { ROLLBACK_HISTORY_CAPACITY } from '../../dist/src/communication/simulation_bridge_host.js';
import { TypeScriptCore } from '../../dist/src/communication/typescript_core.js';
import { PlayerPlunderedEvent } from '../../dist/src/nova_plugin/npc/index.js';
import { ControlBitsComponent } from '../../dist/src/nova_plugin/ncb/index.js';
import { CreditsComponent, MissionsComponent, PlayerEscortComponent, PlayerShipSelector } from '../../dist/src/nova_plugin/player/index.js';
import { BayFighterComponent, CargoComponent, DeathEvent, DisabledComponent, OutfitsStateComponent, ShipComponent } from '../../dist/src/nova_plugin/ship/index.js';

export const SYSTEMS = ['nova:128', 'nova:129'];

/** 1: every checkpoint alike for all who were there. 2: nothing that the room with
 * TypeScript alone would not have had. 3: who gives up goes on, and nobody notices. */
export const POINT = {
    checkpointDiffers: 1, worldDiffers: 1, archiveHash: 1, desyncCount: 1, relayDesync: 1, tooFewCheckpoints: 1,
    logDiffers: 2, hostDiffers: 2, toldDiffers: 2, unforcedRefusal: 2, enginesDiffer: 2, shipLost: 2, notOnce: 2,
    nothingPlayed: 2, resyncFailed: 2, cannotPark: 2, neverReady: 2, stepThrew: 2, provisionalLeft: 2,
    headDiffers: 1, neverSettled: 2, inputLost: 2, deadBack: 2,
    refusalSwallowed: 3, giveUpCost: 3, notOnTypeScript: 3, giveUpLost: 3, othersNotice: 3, notTold: 3,
};

/** Seeds (`<mode> <seed>`, with `first` behind it for --draws=first) at which TypeScript alone
 * fails, and why that is known and nothing for these rooms. Any other ends the run with an error. */
export const KNOWN_ROOMS = {
    'churn 72656': 'deadBack: an escort that died is brought back, by the TypeScript host of main',
    'twox 72631': 'deadBack: an escort that died is brought back, by the TypeScript host of main',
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

/**
 * Adds what the first draw seldom or never brings, from a generator of its own, so that a
 * seed is without it what it was (--draws=first): ships with something to lose and deals that
 * change it, give-ups just behind a deal, in a join, in a resync and without a line, rooms that
 * stay at 1x, and what the Rust engine does not take.
 */
export function drawMore(scenario, r) {
    const { durationMs, ops } = scenario, add = [];
    if (r.chance(0.15)) {
        scenario.ops = ops.filter(({ kind }) => kind !== 'vote');
        for (const op of scenario.ops) { if (op.kind === 'enter') { op.vote = false; } }
    }
    for (const peer of scenario.peers) {
        const { uuid } = peer;
        peer.hull = r.pick([0, 1, 1, 2, 2]);
        peer.deals = r.chance(0.7);
        for (let at = r.int(2500, 6000); peer.deals && at < durationMs; at += r.int(1200, 6000)) {
            add.push({ at, kind: 'deal', peer: uuid, what: r.pick(['plunder', 'plunder', 'plunder', 'fire', 'fire', 'escort', 'mission']) });
        }
        if (peer.engine === 'ts') { continue; }
        if (r.chance(0.6)) {
            const how = r.pick(['no', 'trap', 'trap']), when = r.pick(['deal', 'deal', 'deal', 'soonAfter', 'join', 'resync', 'offline', 'frame']);
            if (when === 'deal' || when === 'soonAfter') { peer.deals = true; }
            peer.givesUp = {
                deal: () => ({ call: 'rollbackTo', when, how, nth: r.pick([1, 1, 2, 4]), after: r.pick([0, 0, 1, 3]) }),
                soonAfter: () => ({ call: 'step', when, how, nth: r.int(1, 60), after: 0 }),
                join: () => ({ call: r.pick(['restoreBaseline', 'fastForward']), when, how, nth: 1, after: r.int(0, 20) }),
                resync: () => ({ call: r.pick(['restoreBaseline', 'fastForward']), when, how, nth: 1, after: r.int(0, 20) }),
                offline: () => ({ call: r.pick(['step', 'step', 'rollbackTo']), when, how, nth: r.int(1, 60), after: 0 }),
                frame: () => ({ call: 'frame', how, nth: r.int(1, 1500), after: 0 }),
            }[when]();
            if (peer.givesUp.call === 'restoreBaseline') { peer.givesUp.after = 0; }
            // (Most lose the line in the resync that the failure brings: only what they take along is left.)
            if (when !== 'offline' && r.chance(0.7)) {
                add.push({ at: 0, kind: 'cutAt', peer: uuid, moment: 'giveUp', inMs: r.pick([0, 0, 5, 30]), ...awayFor(r) });
            }
            if (when === 'offline') { add.push({ at: r.int(4000, durationMs), kind: 'cutNow', peer: uuid, ...awayFor(r), awayMs: r.pick([600, 2000, 6000]) }); }
            if (when === 'resync') { add.push({ at: r.int(4000, durationMs), kind: 'resync', peer: uuid }); }
        }
        if (r.chance(0.3)) {
            add.push({ at: r.int(6000, durationMs), kind: 'late', peer: uuid, forMs: r.pick([7000, 9000, 12_000]), deep: true,
                from: r.pick(scenario.peers.filter(peer => peer.uuid !== uuid)).uuid });
        }
    }
    if (r.chance(0.1)) {
        add.push({ at: r.int(5000, durationMs), kind: 'strange', peer: r.pick(scenario.peers).uuid, what: r.pick(['ship', 'throttle']) });
    }
    scenario.ops = [...scenario.ops, ...add].filter(op => op.at < durationMs).sort((a, b) => a.at - b.at);
}

/** How long a line is away, and when the server hears that it is: at once, later, or
 * only by the new connection or its silence (half open). */
const awayFor = r => ({ awayMs: r.pick([0, 20, 150, 600, 2000, 6000]), heardMs: r.pick([0, 0, 200, 3000, null]) });

/** Who has the fault `plant`, or nobody in this scenario. (One of the host's own is in whoever
 * gives up, `both` too.) */
export const plantedIn = ({ peers }, plant) => peers.find(({ engine, givesUp }) => (engine === 'rust' || engine === 'both' && PLANTS[plant].ofTheHost)
    && (!PLANTS[plant].ofWhoGivesUp || givesUp) && (PLANTS[plant].in?.(givesUp) ?? true))?.uuid;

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
        // (A fault of the host's own is in both runs in which somebody gives up.)
        this.planted = plant && (as === 'mixed' || (as === 'like' && PLANTS[plant].ofTheHost)) ? plantedIn(scenario, plant) : undefined;
    }

    /** What the session's host makes its core with, or nothing for the standard one. */
    async coreFor(session, peer, world, data, onFire, where) {
        const worker = this.workers.get(peer.uuid) ?? { calls: {}, rooms: 0, engine: new WorkerEngine() };
        this.workers.set(peer.uuid, worker);
        const plan = this.as === 'alone' ? undefined : peer.givesUp;
        // (Where something strange comes, whoever is on Rust gives up by itself.)
        const mayQuit = this.as !== 'alone' && (plan || this.scenario.ops.some(({ kind }) => kind === 'strange'));
        if (peer.engine === 'ts' || worker.gaveUp || (this.as !== 'mixed' && !mayQuit)) { return undefined; }
        const taken = makeCore => options => {
            const fault = this.planted === peer.uuid ? PLANTS[this.plant] : undefined;
            const planted = fault && (!fault.onlyKept || session.onKept) ? fault : undefined;
            const core = makeCore(planted?.options?.(options) ?? options);
            const tap = new Tap(planted?.core?.(core) ?? core, core, plan, worker, itself => {
                worker.gaveUp = true;
                onFire(itself);
            }, { depths: this.depths, swallows: planted?.swallows, both: peer.engine === 'both', where: () => where(session), ship: `ship ${peer.uuid}` });
            planted?.broken?.(core.rust ?? core);
            return tap.core;
        };
        const another = async () => {
            const made = await this.makeSystem(session.system, data, 'worker');
            made.resources.set(session.CommunicatorResource, session.comm);
            return made;
        };
        if (this.as !== 'mixed') {
            const own = await another();
            return { makeCore: taken(options => new Imitation(own, data, options, peer.engine === 'both')) };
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

/** As rust_core.ts has it (ANSWERS_EVERY). */
const EVERY = 15;
const NOTHING = () => ({ added: [], changed: [], removed: [] });
const nameOf = ({ name }) => name;

/** An input that TypeScript plays and the Rust engine does not take: its own refusals, of
 * which these rooms have two kinds (late_inputs_fuzz.mjs `strange`). */
const isStrange = ({ inputs }) => inputs.some(({ kind, uuid, throttle }) => kind === 'addEntity' && uuid.startsWith(STRANGE)
    || kind === 'analogControl' && throttle === Infinity);
export const STRANGE = 'strange';

/** Thrown out of the imitation's core before a tick that is not to be played. */
class Stop {
    constructor(own) { this.own = own; }
}

/**
 * A TypeScript core that gives up as RustCore does (rust_core.ts, `leaveWasm`). What a broken
 * wasm's core goes on with are the answers that it took while the engine was whole; so does this:
 * taken every 15 ticks, before a rollback that begins at another tick, and after a deal. After a
 * rollback that failed it stands where that began, and after anything else at the last it has.
 */
class Imitation extends TypeScriptCore {
    constructor(world, data, options, both) {
        const deaths = [];
        super(world, data, { ...options, listener: {
            wantsEvents: tick => options.listener.wantsEvents(tick),
            event: event => options.listener.event(event),
            checkpoint: (tick, hash) => options.listener.checkpoint(tick, hash),
            died: uuids => {
                this.deaths.push(...uuids.map(uuid => [this.playing, uuid]));
                options.listener.died(uuids);
            },
        } });
        Object.assign(this, { deaths, both, kept: [], given: new Map(), records: new Map(), booked: -Infinity, keepFrom: -Infinity });
        const step = world.step.bind(world);
        world.step = () => {
            step();
            this.played(super.tick);
        };
        this.keep();
    }

    makeRollback() {
        const made = super.makeRollback(), { beforeStep } = made.options;
        made.options.beforeStep = tick => {
            this.before?.(tick);
            this.playing = tick;
            beforeStep(tick);
        };
        return made;
    }

    played(tick) {
        this.given.set(tick, this.getInputs(tick));
        // (One long way keeps the last of them alone. Both at once play it in slices, and keep all.)
        if (tick >= this.keepFrom && tick - this.kept.at(-1).tick >= EVERY) { this.keep(); }
    }

    keep() {
        const { kept } = this, tick = super.tick;
        if (tick - (kept.at(-2)?.tick ?? -Infinity) < EVERY) { kept.pop(); }
        kept.push({ tick, time: super.time, entities: new Map([...this.world.entities.keys()].map(uuid => {
            const stamps = super.stampsOf(uuid);
            return [uuid, { stamps, entity: stamps.length > 0 ? structuredClone(super.encodedEntity(uuid)) : undefined }];
        })) });
        while (kept.length > 1 && kept[1].tick <= this.earliestTick) { kept.shift(); }
        this.deaths = this.deaths.filter(([died]) => died > kept[0].tick);
        for (const at of this.records.keys()) { if (at <= kept[0].tick && at <= this.earliestTick) { this.records.delete(at); } }
        for (const at of this.given.keys()) { if (at <= this.earliestTick) { this.given.delete(at); } }
    }

    wentBack(tick) {
        this.kept = this.kept.filter(kept => kept.tick <= tick);
        this.deaths = this.deaths.filter(([died]) => died <= tick);
    }
    keepBooked() {
        if (this.kept.at(-1).tick < this.booked) { this.keep(); }
    }

    setInputs(tick, records) {
        this.records.set(tick, records);
        super.setInputs(tick, records);
    }
    restoreGenesis() {
        super.restoreGenesis();
        this.anew();
    }
    restoreBaseline(snapshot) {
        super.restoreBaseline(snapshot);
        this.anew();
        if (snapshot.entities.some(({ uuid }) => uuid.startsWith(STRANGE))) { throw new Stop(true); }
    }
    anew() {
        this.kept = [];
        this.deaths = [];
        this.given.clear();
        this.records.clear();
        this.booked = -Infinity;
        this.keep();
    }
    rewindTo(tick) {
        if (!super.rewindTo(tick)) { return false; }
        this.wentBack(tick);
        for (const at of this.records.keys()) { if (at > tick) { this.records.delete(at); } }
        return true;
    }
    rollbackTo(tick) {
        const present = super.tick, changed = [];
        for (let at = tick + 1; at <= present; at++) {
            if (this.getInputs(at) !== this.given.get(at)) { changed.push([at, this.given.get(at)]); }
        }
        if (tick < present && this.kept.at(-1).tick !== present) { this.keep(); }
        this.way = { kept: this.kept.at(-1), deaths: this.deaths, changed };
        if (tick >= this.earliestTick && tick <= present) { this.wentBack(tick); }
        const went = super.rollbackTo(tick);
        this.way = undefined;
        this.keepBooked();
        return went;
    }
    async fastForward(tick, yieldEvery) {
        this.keepFrom = this.both ? -Infinity : tick - ROLLBACK_HISTORY_CAPACITY + 1;
        let sincePause = 0;
        const { before } = this;
        this.before = at => {
            if (sincePause === yieldEvery) { sincePause = 0; }
            before?.(at);
            sincePause++;
        };
        try {
            await super.fastForward(tick, yieldEvery);
        } catch (stop) {
            // (Rust pauses after the tick that it did not play as after any other. Both at once
            // play in slices, and pause after one that was to be whole.)
            if (stop instanceof Stop && yieldEvery !== undefined
                && (this.both ? tick - super.tick + sincePause >= yieldEvery : sincePause + 1 === yieldEvery)) { stop.pause = true; }
            throw stop;
        } finally {
            this.before = before;
            this.keepFrom = -Infinity;
        }
    }

    /** Nothing is played any more. `broke`: nor does the engine answer. */
    stop(broke) {
        const { way } = this, { kept, deaths } = way ?? { kept: this.kept.at(-1), deaths: this.deaths };
        this.way = undefined;
        if (!broke && !(way && kept.tick > super.tick)) { return; }
        const had = way?.changed.flatMap(([, records]) => records ?? []) ?? [];
        this.outside = {
            tick: kept.tick, time: kept.time,
            entities: new Map([...kept.entities].filter(([uuid]) => !deaths.some(([died, of]) => of === uuid && died > kept.tick))),
            unplayed: (way?.changed ?? []).filter(([at]) => at <= kept.tick).map(([at]) => (this.getInputs(at) ?? []).filter(record =>
                !had.some(({ peerId, seq }) => peerId === record.peerId && seq === record.seq))).filter(records => records.length > 0),
        };
    }

    get tick() { return this.outside?.tick ?? super.tick; }
    get time() { return this.outside ? this.outside.time && { ...this.outside.time } : super.time; }
    get entityCount() { return this.outside?.entities.size ?? super.entityCount; }
    hashes() { return this.outside ? { tick: this.tick, hash: '', entities: [], resources: [] } : super.hashes(); }
    stampsOf(uuid) { return this.outside ? this.outside.entities.get(uuid)?.stamps : super.stampsOf(uuid); }
    encodedEntity(uuid) { return this.outside ? structuredClone(this.outside.entities.get(uuid)?.entity) : super.encodedEntity(uuid); }
    stampedWith(peers) {
        return this.outside ? [...this.outside.entities].filter(([, { stamps }]) => stamps.some(id => peers.has(id))).map(([uuid]) => uuid)
            : super.stampedWith(peers);
    }
    futureInputs() {
        const { tick, outside } = this;
        return [...outside?.unplayed ?? [], ...[...this.records].filter(([at]) => at > tick).sort(([a], [b]) => a - b).map(([, records]) => records)];
    }
}

/** The ticks, and the calls of each kind, that a player's core gets, and where it gives up:
 * in the wasm, if it has one, or else as Imitation has it. */
class Tap {
    refusal;
    fired = false;
    /** The last tick that had a deal in it (RustCore.books), as the display is told. */
    booked = -Infinity;
    /** The last that the player gained or lost something in was after this one. */
    dealAfter = Infinity;
    framed = 0;
    own = new Set();
    /** Whose each escort is. */
    escorts = new Map();
    constructor(inner, real, plan, worker, onFire, { depths, swallows, both, where, ship }) {
        Object.assign(this, { inner, real, plan, worker, onFire, depths, swallows, both, where, ship });
        this.rust = real.rust ?? real;
        this.calls = this.rust.calls;
        const tap = this;
        this.core = new Proxy(inner, {
            get(target, name) {
                if (name === 'refusal') { return tap.swallows ? undefined : tap.refusal ?? target.refusal; }
                const value = Reflect.get(target, name, target);
                if (typeof value !== 'function') { return value; }
                return CALLS[name] ? (...args) => tap.call(name, value.bind(target), args)
                    : name === 'resetFrames' ? () => { tap.own.clear(); tap.escorts.clear(); return target.resetFrames(); } : value.bind(target);
            },
        });
    }

    /** Whether this is the call to give up at. */
    due(name, args) {
        const { plan, worker } = this;
        if (!plan || worker.gaveUp || worker.over) { return false; }
        const { call, nth, when } = plan;
        if (when === undefined) { return call === name && worker.calls[name] === nth; }
        const there = {
            // Back to before a deal of the player's own: what it brought is in no state of the ring then.
            deal: () => name === 'rollbackTo' && args[0] <= this.dealAfter && this.dealAfter <= this.inner.tick && args[0] >= this.inner.earliestTick
                && this.inner.tick - args[0] > plan.after,
            soonAfter: () => name === 'step' && this.inner.tick - this.dealAfter >= 0 && this.inner.tick - this.dealAfter < 10,
        }[when] ?? (() => name === call && this.where() === when);
        if (!there()) { return false; }
        worker.times = (worker.times ?? 0) + 1;
        return worker.times === (nth ?? 1);
    }

    call(name, play, args) {
        if (this.refusal !== undefined) { return CALLS[name].refused(); }
        const counts = this.worker.calls;
        counts[name] = (counts[name] ?? 0) + 1;
        const due = this.due(name, args);
        if (!this.calls) { return this.noted(name, args, this.imitated(name, play, args, due)); }
        const from = this.inner.tick, result = due ? this.armed(play, args) : play(...args);
        const done = answer => {
            // (It refused by itself.)
            if (this.real.refusal !== undefined) { this.fire(true); }
            return answer;
        };
        if (name === 'rollbackTo' && result !== false && !due) {
            this.depths.set(from - args[0], (this.depths.get(from - args[0]) ?? 0) + 1);
        }
        return this.noted(name, args, result instanceof Promise ? result.then(done) : done(result));
    }

    /** What the core's own frames say of deals. */
    noted(name, args, result) {
        if (name === 'frame' && this.plan) {
            const mark = PlayerShipSelector.name;
            for (const uuid of result.removed) { this.own.delete(uuid); this.escorts.delete(uuid); }
            const escort = (uuid, components) => {
                const value = components.find(([of]) => of === PlayerEscortComponent.name);
                if (value) { this.escorts.set(uuid, value[1].player); }
            };
            for (const [uuid, { components }] of result.added) {
                if (components.some(([of]) => of === mark)) { this.own.add(uuid); }
                escort(uuid, components);
            }
            for (const [uuid, { changed, removed }] of result.changed) {
                if (changed.some(([of]) => of === mark)) { this.own.add(uuid); }
                if (removed.includes(mark)) { this.own.delete(uuid); }
                escort(uuid, changed);
                if (removed.includes(PlayerEscortComponent.name)) { this.escorts.delete(uuid); }
            }
            const has = components => components.some(([of]) => GAINED.has(of));
            if (result.changed.some(([uuid, { changed }]) => this.own.has(uuid) && has(changed))
                || result.added.some(([, { components }]) => components.some(([of, value]) => of === PlayerEscortComponent.name && value.player === this.ship))) {
                this.dealAfter = this.framed;
            }
            this.framed = this.inner.tick;
            // (What counts is the engine's to say. Whether that is enough, judgeCost does.)
            const ownShip = { isMarked: uuid => this.own.has(uuid), isEscort: uuid => this.own.has(this.escorts.get(uuid)) };
            if (RustCore.prototype.books.call({ ownShip }, result)) {
                this.booked = this.inner.tick;
                if (!this.calls && !this.inner.outside) {
                    this.inner.booked = this.booked;
                    this.inner.keepBooked?.();
                }
            }
        } else if (name.startsWith('restore')) {
            this.booked = -Infinity;
            this.dealAfter = Infinity;
        }
        return result;
    }

    /** `itself`: nobody made it up. */
    fire(itself = false) {
        if (this.fired) { return; }
        this.fired = true;
        this.onFire(itself);
    }

    /** The wasm says no, or breaks, after `after` more ticks; at the first thing it is
     * asked that is no tick, if the call plays none. */
    armed(play, args) {
        const { calls, plan: { how, call, after } } = this;
        const exports = calls.exports, instance = calls.instance;
        let ticks = 0, broken = false;
        const steps = PLAYS.includes(call);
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

    /** The same on TypeScript. */
    imitated(name, play, args, due) {
        const { inner, plan: { how, after = 0 } = {} } = this;
        const refuse = own => {
            inner.stop(!own && how === 'trap' || name.startsWith('restore'));
            this.refusal = own ? 'not taken' : 'made up for this check';
            return CALLS[name].refused();
        };
        // (`play` is the planted core's, if there is a fault to find.)
        let ticks = 0;
        inner.before = PLAYS.includes(name) ? tick => {
            if (due && ticks++ >= after) { throw new Stop(false); }
            if (inner.getInputs(tick)?.some(isStrange)) { throw new Stop(true); }
        } : undefined;
        if (due && !PLAYS.includes(name)) {
            if (name === 'restoreBaseline') { play(...args); }
            this.fire();
            return refuse(false);
        }
        const stopped = async stop => {
            if (!stop.own) { this.fire(); }
            const answer = refuse(stop.own);
            if (stop.pause) { await new Promise(resolve => setTimeout(resolve)); }
            this.fire();
            return answer;
        };
        try {
            const result = play(...args);
            return result instanceof Promise ? result.catch(e => {
                if (!(e instanceof Stop)) { throw e; }
                return stopped(e);
            }) : result;
        } catch (e) {
            if (!(e instanceof Stop)) { throw e; }
            if (!e.own) { this.fire(); }
            const answer = refuse(e.own);
            this.fire();
            return answer;
        }
    }
}
/** The calls that play ticks. */
const PLAYS = ['step', 'rollbackTo', 'fastForward'];
/** What changes when the player gains or loses something. */
const GAINED = new Set([CreditsComponent, CargoComponent, ShipComponent, PlayerEscortComponent, OutfitsStateComponent, MissionsComponent].map(nameOf));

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
        for (const [what, kind] of [['told', 'toldDiffers'], ['events', 'hostDiffers'], ['joins', 'hostDiffers'], ['said', 'notTold'], ['heads', 'headDiffers'], ['world', 'worldDiffers']]) {
            const a = one[what], b = two[what], at = first(a, b);
            if (at !== undefined) {
                const last = a.findLastIndex((x, i) => x !== b[i]);
                fail(kind, `${one.name} ${what} ${at}${last > at ? `..${last}` : ''} of ${a.length}/${b.length}: ${a[at]} / ${b[at]}`, one.name);
            }
        }
    }
}

/** The scenario for `alone`: every line goes when it went in `like`. (Those drawn to go
 * as somebody gives up would not, and a line that goes changes the others' room: a vote
 * on its speed goes with it.) */
export const withCuts = (scenario, cuts) => ({ ...scenario,
    ops: [...scenario.ops.filter(({ kind }) => kind !== 'cutAt' && kind !== 'cutNow'), ...cuts].sort((a, b) => a.at - b.at) });

/**
 * What whoever did not give up had of it, held against the room in which nobody does (`alone`).
 * In one room either may have more: with other messages on the lines each has another delay, and
 * a line that goes as a join is answered goes a moment before or after it. But whoever's own line
 * never went takes no room anew, asks for none again and goes back beyond no ring for somebody
 * else's give-up: each such event more than `alone` has is a failure (othersNotice). For the
 * others it is only added up (`here`, `alone`). Those that the scenario asks for are left out.
 */
export function heldAgainstAlone(alone, mixed, cuts, fail) {
    const gaveUp = new Set(mixed.played.filter(({ refusal }) => refusal !== undefined).map(({ peer }) => peer));
    if (gaveUp.size === 0) { return undefined; }
    const lost = new Set(cuts.map(({ peer }) => peer));
    const anew = ({ counts, asked }) => (counts.resync ?? 0) - asked + (counts.joinRetry ?? 0);
    const count = (run, steady) => run.played.filter(({ peer }) => !gaveUp.has(peer) && !(steady && lost.has(peer)))
        .reduce((sum, stay) => sum + anew(stay), 0);
    for (const stay of mixed.played) {
        if (gaveUp.has(stay.peer) || lost.has(stay.peer)) { continue; }
        const own = alone.played.find(({ peer, entered }) => peer === stay.peer && entered === stay.entered);
        if (!own) { fail('othersNotice', `${stay.name} was never there when nobody gave up`, stay.name); continue; }
        for (const [what, of] of [['rooms taken anew', anew], ['desyncs', ({ desyncs }) => desyncs],
            ['rollbacks too far', ({ counts, forcedLate }) => forcedLate > 0 ? 0 : counts.rollbackTooOld ?? 0]]) {
            if (of(stay) > of(own)) { fail('othersNotice', `${stay.name}: ${of(stay)} ${what}, ${of(own)} if nobody gives up`, stay.name); }
        }
    }
    return { here: count(mixed), alone: count(alone), steady: { here: count(mixed, true), alone: count(alone, true) } };
}

/**
 * What a player has to lose, as their own screen shows it: money, cargo, missions, hull,
 * what is mounted and the rounds, and their escorts and fighters. And what it says of the engine.
 */
export class Screen {
    /** What it shows of the player's, from each change on. `anew`: the ship came onto it then. */
    had = [];
    /** The last tick that it showed. */
    tick = 0;
    /** What it was told of an engine that was left, each thing once. */
    said = [];
    entities = new Map();
    constructor(ship, peer) { Object.assign(this, { ship, peer }); }

    show(frame, now, tick) {
        const { added, changed, removed, engineLeft } = frame;
        this.tick = tick;
        const say = engineLeft && `${engineLeft.back ? 'back' : `away${engineLeft.waitingFor ? `, waits for the ${engineLeft.waitingFor}` : ''}`}`
            + `${engineLeft.reason ? '' : ', without a reason'}`;
        if (say && this.said.at(-1) !== say) { this.said.push(say); }
        if (added.length + changed.length + removed.length === 0) { return; }
        for (const uuid of removed) { this.entities.delete(uuid); }
        for (const [uuid, { components }] of added) { this.entities.set(uuid, new Map(components.filter(([name]) => HELD.has(name)))); }
        for (const [uuid, delta] of changed) {
            const entity = this.entities.get(uuid);
            for (const [name, value] of delta.changed) { if (HELD.has(name)) { entity?.set(name, value); } }
            for (const name of delta.removed) { entity?.delete(name); }
        }
        const has = this.now();
        if (this.had.at(-1)?.text !== has.text) { this.had.push({ at: now, tick, anew: added.some(([uuid]) => uuid === this.ship), ...has }); }
    }

    now() {
        const what = whatOf(this.ship, this.entities);
        return { what, text: what ? JSON.stringify(what) : 'gone' };
    }
}
const HELD_TYPES = [ShipComponent, CreditsComponent, CargoComponent, MissionsComponent, ControlBitsComponent, PlayerEscortComponent, OutfitsStateComponent,
    BayFighterComponent];
const HELD = new Set(HELD_TYPES.map(nameOf));
/** What `uuid` has, of the components by name of it and the others. */
function whatOf(uuid, entities) {
    const ship = entities.get(uuid);
    if (!ship) { return undefined; }
    const list = name => [...ship.get(name) ?? []];
    const ofTheirs = [...entities].filter(([, of]) => of.get(PlayerEscortComponent.name)?.player === uuid);
    return {
        hull: ship.get(ShipComponent.name)?.id,
        money: ship.get(CreditsComponent.name)?.credits,
        cargo: JSON.stringify(list(CargoComponent.name).sort()),
        missions: JSON.stringify(list(MissionsComponent.name).map(([id]) => id).sort()),
        bits: JSON.stringify(list(ControlBitsComponent.name).sort()),
        escorts: JSON.stringify(ofTheirs.filter(([, of]) => !of.has(BayFighterComponent.name)).map(([id]) => id).sort()),
        // A round is in the bay or flies, or was shot.
        fighters: ofTheirs.filter(([, of]) => of.has(BayFighterComponent.name)).length,
        outfits: Object.fromEntries(list(OutfitsStateComponent.name).map(([id, { count }]) => [id, count])),
    };
}
/** The same of a ship in its wire form. */
export const whatOfEncoded = (uuid, { components }) => whatOf(uuid, new Map([[uuid, new Map(components)]]));
const roundsOf = ({ outfits, fighters }) => Object.values(outfits).reduce((sum, n) => sum + n, fighters);

/**
 * What a room's log says the players have, tick by tick, as the clean replay of it plays: the
 * ship of each, whether it was put into the room at that tick (`put`), and what pirates took.
 */
export class Books {
    rows = new Map();
    stolen = [];
    /** What went with an escort that was disabled or died, out of the hold that the fleet shares:
     * { tick, ship, tons }. And the escorts there, with what each has in its hold. */
    left = [];
    holds = new Map();
    /** When the hulk of each plundering came into the room. */
    hulks = [];
    /** Each press of the trigger that came into the log. */
    presses = [];
    /** When the room took out a player whose line had gone. */
    dropped = [];
    shipOf = new Map();
    /** When each escort was last there, and last died. */
    seen = new Map();
    died = new Map();
    constructor(ships, world) {
        for (const ship of ships) { this.rows.set(ship, []); }
        const uuidsOf = entities => [...entities ?? []].map(of => typeof of === 'string' ? of : of.uuid);
        world.events.get(PlayerPlunderedEvent).subscribe(({ data, entities }) => { this.stolen.push({ tick: this.tick, ship: uuidsOf(entities)[0], ...data }); });
        world.events.get(DeathEvent).subscribe(({ entities }) => { for (const uuid of uuidsOf(entities)) { this.died.set(uuid, this.tick); } });
    }

    note(world, tick, records) {
        const held = new Map(), holds = new Map();
        for (const [uuid, { components }] of world.entities) {
            const escort = components.has(PlayerEscortComponent);
            if (!escort && !this.rows.has(uuid)) { continue; }
            held.set(uuid, new Map(HELD_TYPES.filter(type => components.has(type)).map(type => [type.name, components.get(type)])));
            if (escort) {
                this.seen.set(uuid, tick);
                holds.set(uuid, { ship: components.get(PlayerEscortComponent).player, off: components.has(DisabledComponent),
                    tons: [...components.get(CargoComponent)?.values() ?? []].reduce((sum, n) => sum + n, 0) });
            }
        }
        for (const [uuid, { ship, off, tons }] of this.holds) {
            const now = holds.get(uuid);
            if (!off && (now ? now.off : this.died.get(uuid) === tick)) { this.left.push({ tick, ship, tons: Math.max(tons, now?.tons ?? 0) }); }
        }
        this.holds = holds;
        for (const { peerId, inputs } of records) {
            for (const input of inputs) {
                if (input.kind === 'removePeer') { this.dropped.push({ tick, ship: this.shipOf.get(input.peerId) }); }
                if (input.kind === 'addEntity' && input.uuid.startsWith('plunder ')) { this.hulks.push({ tick, peerId }); }
                if (input.kind === 'addEntity' && this.rows.has(input.uuid)) { this.shipOf.set(peerId, input.uuid); }
                for (const { action, state } of input.kind === 'control' ? input.events : []) {
                    if (action === 'fireSecondary' && state === 'start') { this.presses.push({ tick, ship: this.shipOf.get(peerId) }); }
                }
            }
        }
        const given = new Set(records.flatMap(({ inputs }) => inputs).filter(({ kind }) => kind === 'addEntity').map(({ uuid }) => uuid));
        for (const [ship, rows] of this.rows) {
            const what = whatOf(ship, held), text = JSON.stringify(what), last = rows.at(-1);
            const put = what !== undefined && (last?.what === undefined || given.has(ship));
            if (put || last?.text !== text) { rows.push({ tick, what, text, put }); }
        }
    }

    /** What was so at some tick from `from` to `to`, oldest first. */
    between(ship, from, to) {
        const rows = this.rows.get(ship) ?? [];
        const first = rows.findLastIndex(({ tick }) => tick <= from);
        return rows.filter(({ tick }, i) => i >= first && tick <= to);
    }
}

const LONG_AWAY_MS = 20_000, JUST_AFTER_MS = 500, JUST_AFTER_TICKS = 30, RELOAD_MS = 500;
/**
 * What a give-up cost the player, in two ways. Once the player is back (`back`), or in the half
 * second after that (the escorts of one who lifts off come a frame behind), each thing they have
 * must be as the one or the other says (the books, where they can say it):
 *   - againstAlone: as the same player has it where nobody gives up and all play on TypeScript;
 *   - byTheBooks: as the room's own log has it. The two rooms go apart for good reasons: who is
 *     back sooner fires, hires and plunders sooner, a pirate finds the ship at another moment.
 * `stay.kept` says that all was there again as it had been; `stay.cost` is for the totals: by which
 * of the two it was judged, or why by none; `stay.apart` is what only the books could say, as `alone`
 * has it otherwise; `stay.by` by which rules of the books it passed, each where it would have failed
 * without that one.
 */
export function judgeCost(stay, alone, fail) {
    const { quit, name } = stay;
    if (!quit) { return; }
    const { at, before, back, after } = quit;
    if (!before?.what) { stay.cost = 'had no ship'; return; }
    if (back === undefined) { stay.cost = 'not back before the end of the stay'; return; }
    const a = againstAlone(stay, alone), b = byTheBooks(stay);
    stay.cost = a.why === undefined ? b.why === undefined ? 'judged both ways' : `judged against alone only: ${b.why}`
        : b.why === undefined ? `judged by the books only: ${a.why}` : `not judged: ${a.why}; ${b.why}`;
    stay.apart = [];
    for (const thing of ['ship', ...THINGS, 'escorts']) {
        const wrong = a[thing], wrongHere = b[thing];
        if (wrong && b.why === undefined && !wrongHere) { stay.apart.push(thing); }
        const said = b.why !== undefined ? wrong : wrongHere;
        if (said) { fail('giveUpLost', `${name} gave up at ${Math.round(at)}, and is back at ${Math.round(back)}: ${thing} ${said}`, `${name} ${thing}`); }
    }
}
const THINGS = ['hull', 'money', 'cargo', 'missions', 'bits', 'rounds'];
const valueOf = (what, thing) => thing === 'rounds' ? roundsOf(what) : what[thing];

/** What is wrong with each thing, or `why` nothing can be said. */
function againstAlone(stay, alone) {
    const { at, before, back, after, landed, died } = stay.quit;
    const own = alone.played.find(({ peer, entered }) => peer === stay.peer && entered === stay.entered);
    if (!own) { return { why: 'never there without give-ups' }; }
    const { had } = own.screen, last = had.findLastIndex(one => one.at <= at);
    // (Somebody else's give-up, or a line, had changed the room before.)
    if (had[last]?.text !== before.text) { return { why: 'had something else before' }; }
    // (Each has met other ships by then.)
    if (back - at > LONG_AWAY_MS) { return { why: 'away for too long to compare' }; }
    const there = had.filter((one, i) => i >= last && one.at <= back);
    if (!after.what) {
        return there.some(({ what }) => !what) || landed || died ? { why: 'landed, or died' } : { ship: 'is none, and there is one if nobody gives up' };
    }
    const whole = there.filter(({ what }) => what).map(({ what }) => what);
    const here = [after.what, ...stay.screen.had.filter(one => one.at > back && one.at <= back + JUST_AFTER_MS && one.what).map(({ what }) => what)];
    const wrong = {};
    for (const thing of [...THINGS, 'escorts']) {
        const values = whole.map(what => valueOf(what, thing)), now = here.map(what => valueOf(what, thing));
        if (thing === 'rounds' ? now.some(n => n >= Math.min(...values) && n <= Math.max(...values)) : now.some(one => values.includes(one))) { continue; }
        wrong[thing] = `are ${now[0]}, and ${[...new Set(values)].join(' or ')} if nobody gives up`;
    }
    return wrong;
}

/** Keeps in `returned` which ships the host brings back at a re-entry though its world saw them
 * die, and whether that was with the line down (SimulationBridgeHost.disconnectFleet). */
export function watchReturns(host, clock, returned) {
    const { diedSinceDisconnect: died, noteConnected } = host, { add, clear } = Set.prototype, when = new Map();
    let up = -Infinity;
    host.noteConnected = function (on, ...rest) {
        up = on ? clock.now : Infinity;
        return noteConnected.call(this, on, ...rest);
    };
    died.add = function (id) {
        // (With the line back the re-entry is still to come, for a moment.)
        if (!this.has(id)) { when.set(id, { id, at: clock.now, late: clock.now > up + 1000 }); }
        return add.call(this, id);
    };
    died.clear = function () {
        for (const id of this) { returned.push({ ...when.get(id), back: clock.now }); }
        clear.call(this);
    };
}

/** Who was brought back though they died long after the line was up again: a known fault of the
 * host. A line that goes while the page is still joining leaves `disconnectFleet` set, as the
 * join goes on without a re-entry, and the next re-entry takes every death since for one of then. */
export const deadBack = played => played.flatMap(({ name, returned }) => returned.filter(({ late }) => late).map(({ id, at, back }) => ({
    kind: 'deadBack', detail: `${name}: ${id} died at ${Math.round(at)} with the line up, and is brought back at ${Math.round(back)}`, of: `${name} ${id}` })));

/**
 * The same by the log of the player's own room. While the ship is in the room, all that happens to
 * it is play, and each change must have its reason there: what a pirate took is known to the
 * credit, each round that is gone needs a press of the trigger in the log, and what comes a deal
 * that the player made, which brings it once. When it is put back it must have what it had as it
 * left the room, or what the player saw it have since. And what the player saw last must have come
 * into the room.
 */
function byTheBooks(stay) {
    const { quit, books, peer, deals, triggers, given } = stay, ship = `ship ${peer}`;
    const { at, before, shown } = quit;
    let { backTick, back } = quit, rows, ends;
    const look = () => {
        rows = books.between(ship, before.tick - JUST_AFTER_TICKS, backTick + JUST_AFTER_TICKS);
        ends = [rows.findLast(({ tick }) => tick <= backTick), ...rows.filter(({ tick }) => tick > backTick)].filter(row => row?.what);
    };
    look();
    // (Their line may go just as they are back: then it is the return after that.)
    const comes = tick => back + (tick - backTick) * 1000 / 60;
    const later = ends.length === 0 && !quit.landed && books.between(ship, backTick, Infinity)
        .find(({ tick, put }) => put && tick > backTick && !(comes(tick) >= stay.leftAt));
    if (later) {
        back = comes(later.tick);
        backTick = later.tick;
        look();
    }
    const rules = stay.by = [], by = { add: rule => { if (!rules.includes(rule)) { rules.push(rule); } return true; } };
    if (later) { by.add('the line went as they were back: judged at the next return'); }
    if (ends.length === 0) {
        if (stay.leftAt !== undefined && books.dropped.some(one => one.ship === ship && one.tick >= before.tick && one.tick <= backTick + JUST_AFTER_TICKS)) {
            return { why: 'the line went as they were back, and they left the system' };
        }
        return quit.landed || books.died.get(ship) >= before.tick ? { why: 'landed, or died' } : { ship: 'is not in the room' };
    }
    const saw = stay.screen.had.filter(one => one.at > at && one.at <= back);
    // (With the line gone the room had taken them out before: what came then was on their screen alone.)
    const out = rows.length > 0 && !rows.findLast(({ tick }) => tick <= before.tick)?.what;
    const wrong = {};
    for (const thing of THINGS) {
        const has = what => valueOf(what, thing), say = (row, what) => { wrong[thing] ??= `${what} at tick ${row.tick}`; };
        if (!rows.some(({ what }) => what && has(what) === has(before.what)) && !given.some(({ what }) => has(what) === has(before.what))) {
            // (The room may have decided the same plundering otherwise than their screen foresaw it. What
            // it came to there has to have its reason like any other. And of a plundering that came into
            // the log later than they saw it nothing may be left.)
            const otherwise = rows.some(({ tick, put, what }, i) => i > 0 && !put && what && rows[i - 1].what
                && Math.abs(tick - before.tick) <= JUST_AFTER_TICKS && has(what) !== has(rows[i - 1].what));
            const late = ['money', 'cargo'].includes(thing) && books.hulks.some(one =>
                books.shipOf.get(one.peerId) === ship && one.tick > before.tick && one.tick <= backTick);
            if (out) { by.add('on their screen alone: the room had no ship of theirs'); }
            else if (otherwise) { by.add('on their screen alone: the room decided it otherwise'); }
            else if (late) { by.add('on their screen alone: the plundering was late in the log'); }
            else { say(before, `${has(before.what)} on the screen and never in the room,`); }
        }
        // (What was done just before they saw it may have come to a later tick.)
        const of = { money: 'plunder', cargo: 'plunder', missions: 'mission', bits: 'mission' }[thing];
        let gains = deals.filter(({ what, when }) => what === of && when > before.at - 1500 && when <= back + JUST_AFTER_MS).length;
        const held = Math.max(0, ...triggers.filter(({ to }) => to > before.at).map(({ from, to }) => Math.min(to, back) - from));
        const shotsBy = tick => books.presses.filter(one => one.ship === ship && one.tick >= before.tick - 2 * JUST_AFTER_TICKS && one.tick <= tick).length
            * (1 + Math.floor(held / RELOAD_MS));
        let shots = 0;
        /** Whether what became of it in the room has its reason. */
        const explained = (was, now, tick) => {
            const here = of => books[of].find(one => one.ship === ship && one.tick === tick), stolen = here('stolen');
            if (thing === 'rounds') { const less = has(was) - has(now); return less > 0 && (shots += less) <= shotsBy(tick) && by.add('a round less: a press of the trigger in the log'); }
            if (thing === 'money' && now.money < was.money) { return was.money - now.money === stolen?.credits && by.add('money less: what a pirate took'); }
            if (thing === 'cargo') {
                // (Each kind for itself: what came in hides nothing that is gone.)
                const then = JSON.parse(was.cargo), since = new Map(JSON.parse(now.cargo));
                const gone = then.reduce((sum, [kind, tons]) => sum + Math.max(0, tons - (since.get(kind) ?? 0)), 0);
                if (gone > (stolen?.tons ?? 0) + (here('left')?.tons ?? 0)) { return false; }
                if (gone > 0) { by.add(gone > (stolen?.tons ?? 0) ? 'cargo less: what an escort had that was disabled or died' : 'cargo less: what a pirate took'); }
                if (gone > 0 && ![...since].some(([kind, tons]) => tons > (new Map(then).get(kind) ?? 0))) { return true; }
            }
            // (A mission more, and none less.)
            if (thing === 'missions' && !JSON.parse(was.missions).every(one => JSON.parse(now.missions).includes(one))) { return false; }
            return --gains >= 0 && by.add(`${thing} more: a deal of theirs`);
        };
        for (const [i, row] of rows.entries()) {
            const was = rows.slice(0, i).findLast(({ what }) => what)?.what;
            if (i === 0 || !row.what || !was || row.tick > backTick && row.put) { continue; }
            if (!row.put) {
                const before = rules.length;
                if (has(was) === has(row.what)) { continue; }
                const reason = explained(was, row.what, row.tick);
                // (What the engine that is left did see done is asked of nobody.)
                if (row.tick <= shown) { rules.length = before; continue; }
                if (!reason) {
                    say(row, `${has(was)} became ${has(row.what)} for no reason`);
                }
                continue;
            }
            if (row.tick <= shown) { continue; }
            // (Its fighters may come a tick or two behind it.)
            const now = [has(row.what)];
            for (const next of thing === 'rounds' ? rows.slice(i + 1) : []) {
                if (next.put || !next.what || next.tick > row.tick + JUST_AFTER_TICKS) { break; }
                if (has(next.what) > now[0]) { now.push(has(next.what)); }
            }
            // (As it changed before their eyes, and not as it came back: that is what is asked here.)
            const fine = [was, before.what].map(has), ofThePage = given.filter(({ when }) => when > before.at && when <= back).map(({ what }) => has(what));
            const passes = () => now.some(value => fine.includes(value));
            let last = before.what, passed = passes();
            if (!passed) {
                fine.push(...ofThePage);
                if (passed = passes()) { by.add('the ship that the page had'); }
            }
            for (const { tick, anew, what } of saw) {
                if (tick < row.tick && what && last && !anew && fine.includes(has(last))) { fine.push(has(what)); }
                last = what;
            }
            if (!passed && (passed = passes())) { by.add('as they saw it change since, with the engine left'); }
            // (How much money and cargo came while they were out of the room is what they saw.)
            const seen = !['money', 'cargo'].includes(thing) || saw.some(({ tick, what }) => tick < row.tick && what && now.includes(has(what)));
            if (!passed && !(!['rounds', 'hull'].includes(thing) && seen && explained(was, row.what, row.tick))) {
                say(row, `put back with ${now[0]}, and not ${[...new Set(fine)].join(' or ')},`);
            }
        }
    }
    // (What they did since their screen last changed, and before they were back, is done too.)
    for (const { when, what, id } of deals) {
        if (when <= before.at || when >= back) { continue; }
        if (what === 'mission' && !ends.some(({ what: { missions } }) => JSON.parse(missions).includes(id))) {
            wrong.missions ??= `taken at ${Math.round(when)}, and ${id} is not there`;
        }
        if (what === 'escort' && !books.seen.has(id)) { wrong.escorts = `hired at ${Math.round(when)}, and ${id} never came`; }
    }
    stay.kept = [...THINGS, 'escorts'].every(thing => valueOf(ends[0].what, thing) === valueOf(before.what, thing));
    const names = what => JSON.parse(what.escorts), now = new Set(ends.flatMap(({ what }) => names(what)));
    const lost = names(before.what).filter(id => {
        // (With their leader, or behind it.)
        if (books.seen.get(id) >= backTick) { if (!now.has(id)) { by.add('an escort that came after its leader'); } return false; }
        // (Dead, and not with a line or a landing.)
        const died = books.died.get(id) ?? -1;
        if (died < before.tick - JUST_AFTER_TICKS || died < (books.seen.get(id) ?? 0)) { return true; }
        by.add('an escort less: it died in the room');
        return false;
    });
    // (Each has the name that it was hired by, and nothing is there twice by one name. One that had
    // died is back only if the host says that it brings it: what dies after the line went.)
    const more = [...now].filter(id => !/^escort p\d \d+$/.test(id)
        || !names(before.what).includes(id) && books.died.get(id) < before.tick - JUST_AFTER_TICKS && !(stay.returned.some(one => one.id === id) && by.add('an escort more: the host says that it brings it back')));
    if (lost.length + more.length > 0) { wrong.escorts ??= `${lost.length ? `lost ${lost}` : ''}${more.length ? ` has ${more} besides` : ''}`; }
    return wrong;
}

// ---------------------------------------------------------------- the faults

const notOf = (records, kind) => records.map(record => record.inputs.some(input => input.kind === kind)
    ? { ...record, inputs: record.inputs.filter(input => input.kind !== kind) } : record);
/** `core` with some methods by others, which get it first. */
const instead = others => core => new Proxy(core, {
    get(target, name) {
        const value = Reflect.get(target, name, target);
        return others[name] ? (...args) => others[name](target, ...args)
            : typeof value === 'function' ? value.bind(target) : value;
    },
});
const withInputs = setInputs => instead({ setInputs });

/** Faults for the checks to find, each in one Rust player, and by which point at least or as what. */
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
    // (Who has other reasons too to take the room anew shows it in the log.)
    resyncTwice: { kinds: ['giveUpCost', 'logDiffers'], ofWhoGivesUp: true },
    /** Keys that turn a ship, in the 20 ticks after a checkpoint, take effect a tick late:
     * the next checkpoint may be right again. */
    turnsLate: { kinds: ['headDiffers'], core: core => {
        const moved = new Map();
        return instead({ setInputs(target, tick, records) {
            const late = tick > 300 && tick % 60 >= 1 && tick % 60 <= 20 ? records.filter(turnsOnly) : [];
            target.setInputs(tick, [...records.filter(record => !late.includes(record)), ...moved.get(tick) ?? []]);
            if (late.length > 0) {
                moved.set(tick + 1, late);
                target.setInputs(tick + 1, [...target.getInputs(tick + 1) ?? [], ...late]);
            }
        } })(core);
    } },
    /** After going back more than 30 ticks the keys of the next three are not played. */
    deepLoses: { kinds: ['headDiffers'], core: core => instead({ rollbackTo(target, to) {
        const from = target.tick, went = target.rollbackTo(to);
        for (let tick = to + 1; went && from - to > 30 && tick <= to + 3; tick++) {
            const records = target.getInputs(tick) ?? [], left = records.filter(({ inputs }) => !inputs.some(({ kind }) => kind === 'control'));
            if (left.length !== records.length) { target.setInputs(tick, left); }
        }
        return went;
    } })(core) },
    /** On an engine kept from the system before, the first keys of anybody are not played. */
    keptLoses: { kinds: ['headDiffers'], onlyKept: true, core: core => {
        let done = false;
        return instead({ setInputs(target, tick, records) {
            const one = done ? undefined : records.find(({ inputs }) => inputs.some(({ kind }) => kind === 'control'));
            done ||= one !== undefined;
            target.setInputs(tick, one ? records.filter(record => record !== one) : records);
        } })(core);
    } },
    /** A broken engine hands over what it had before the rollback's first tick, as before #529. */
    halfDeal: { kinds: ['giveUpLost'], ofWhoGivesUp: true, in: plan => plan?.when === 'deal' && plan.how === 'trap', broken: core => {
        const { leaveWasm } = core;
        core.leaveWasm = function () {
            this.wayLeft = undefined;
            leaveWasm.call(this);
        };
    } },
    /** The server's echoes of a player's records stop near the end (late_inputs_fuzz.mjs). */
    noEcho: { kinds: ['resyncFailed', 'neverSettled'] },
    /** A host waits for the room's word on a record for ever (late_inputs_fuzz.mjs). */
    stuck: { kinds: ['neverSettled'] },
    /** The player never hears that the engine was left (late_inputs_fuzz.mjs). */
    quiet: { kinds: ['notTold'], ofWhoGivesUp: true },
    // Faults of the host's own, whatever engine it leaves (late_inputs_fuzz.mjs): the imitation has them too.
    /** What waits to be sent at a give-up is gone. */
    dropsPending: { kinds: ['inputLost', 'giveUpLost'], ofWhoGivesUp: true, ofTheHost: true },
    /** What a give-up takes along comes back with less, or with more. */
    losesMoney: { ofTheFleet: ship => ({ name: CreditsComponent.name, change: ({ credits }) => ({ credits: credits - 77 }), of: ship }) },
    losesCargo: { ofTheFleet: ship => ({ name: CargoComponent.name, change: cargo => cargo.map(([id, tons], i) => [id, tons - (i === 0 ? 1 : 0)]), of: ship }) },
    losesRound: { ofTheFleet: ship => ({ name: OutfitsStateComponent.name, change: outfits => outfits.map(([id, state], i) => [id, { ...state, count: state.count - (i === outfits.length - 1 ? 1 : 0) }]), of: ship }) },
    losesMission: { ofTheFleet: ship => ({ name: MissionsComponent.name, change: () => [], has: missions => missions.length > 0, of: ship }) },
    /** All cargo goes overboard as the engine gives up. */
    throwsCargo: { kinds: ['giveUpLost'], ofWhoGivesUp: true, ofTheHost: true },
    losesEscort: { ofTheFleet: ship => ({ name: PlayerEscortComponent.name, leaveOut: true, not: ship }) },
    doublesEscort: { ofTheFleet: ship => ({ name: PlayerEscortComponent.name, twice: true, not: ship }) },
    /** Another player takes the room anew for somebody's give-up. */
    othersToo: { kinds: ['othersNotice'], ofWhoGivesUp: true, ofTheHost: true },
    /** Who gave up takes the room once more than it needs to, in the imitation too. */
    bothTwice: { kinds: ['giveUpCost'], ofWhoGivesUp: true, ofTheHost: true },
};
for (const plant of Object.values(PLANTS)) {
    if (plant.ofTheFleet) { Object.assign(plant, { kinds: ['giveUpLost'], ofWhoGivesUp: true, ofTheHost: true }); }
}
const turnsOnly = ({ inputs }) => inputs.length > 0 && inputs.every(input => input.kind === 'control'
    && input.events.every(({ action }) => action === 'turnLeft' || action === 'turnRight'));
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
