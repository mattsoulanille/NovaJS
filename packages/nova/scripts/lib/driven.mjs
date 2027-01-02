/**
 * A session of the real client that can be played again: what the scripts share
 * that compare the engines in a browser (scripts/rust_driven_browser.mjs).
 *
 * The client, the server and the engines are the build's. Four things that are
 * otherwise of the moment are not:
 *
 *  - The page's and the server's uuids and the page's Math.random come from
 *    counters.
 *  - The room's seed is the server's setting (NOVA_ROOM_SEED), and it changes
 *    its speed on a multiple of SPEED_GRID, and not for a docked ship. It takes records later than it does.
 *  - What this player does reaches the simulation on GRID ticks only: the
 *    simulation worker holds each input until the next one. So a script that
 *    does the same things in the same second does them on the same ticks,
 *    however long the page took over it. Should the page not be done with a slot
 *    when its last tick comes, the worker waits for it (`gate`), as a host waits
 *    for a room that says nothing; the session tells for how long.
 *  - The first inputs in a room (the ship itself) wait for its tick FIRST, since
 *    how long an entry takes differs most.
 *
 * The worker tells the page of each record and of each checkpoint's hash, which
 * is what two sessions are compared by (`compare`): records that differ say that
 * the sessions were not the same, which is no word on the engines.
 *
 * It can also make the Rust engine refuse, or break down, at a tick or on the
 * tick of an input: from within its call `step`, as it does itself.
 */
import fs from 'node:fs';
import path from 'node:path';
import * as esbuild from 'esbuild';
import { inSpace, NOVA, openPage, serve, wait, WORKER } from './rust_switch.mjs';

export const GRID = 60;
export const FIRST = 360;
/** A room's change to twice the speed. */
const SPEED_GRID = 240;
/** The same for a game whose first load may take many seconds: { first } for the
 * worker, { speedGrid } for the server. */
export const BIG_GAME = { first: 960, speedGrid: 720 };
/** How late the server still takes a record on its tick: a second is short on
 * a busy computer. (With more, a client at twice the speed waits for the room.) */
const SETTLE_MS = 2000;

const HOST = real => `
    export * from ${JSON.stringify(real)};
    import { SimulationBridgeHost as Host } from ${JSON.stringify(real)};
    import { unwrapRollbackMessage } from './rollback_protocol.js';
    const { grid, first } = self.drivenPlan;
    const HELM = 2;
    let rooms = 0;
    const turn = (from, to) => Math.atan2(Math.sin(to - from), Math.cos(to - from));
    const heading = (x, y) => Math.atan2(x, -y);
    /** The keys to hold to come to rest on \`to\` with the hull along its, and whether it is. */
    function alongside(me, to) {
        const x = to.position.x - me.position.x, y = to.position.y - me.position.y;
        const vx = me.velocity.x - to.velocity.x, vy = me.velocity.y - to.velocity.y;
        const steer = by => Math.abs(by) < 0.1 ? [] : [by > 0 ? 'turnRight' : 'turnLeft'];
        if (Math.max(Math.abs(x), Math.abs(y)) < 12 && Math.hypot(vx, vy) < 6) {
            const same = turn(me.rotation, to.rotation), other = turn(me.rotation, to.rotation + Math.PI);
            const keys = steer(Math.abs(same) < Math.abs(other) ? same : other);
            return { keys, there: keys.length === 0 };
        }
        // The speed that it should have, less what it has: that is where to burn.
        const away = Math.hypot(x, y) || 1, wanted = Math.min(140, away * 0.45) / away;
        const dx = x * wanted - vx, dy = y * wanted - vy;
        const off = turn(me.rotation, heading(dx, dy));
        return { keys: [...steer(off), ...(Math.abs(off) < 0.25 && Math.hypot(dx, dy) > 4 ? ['accelerate'] : [])] };
    }
    /** The keys to hold to come near \`to\` and shoot at it, which does not fly away. */
    function shoots(me, to) {
        const x = to.position.x - me.position.x, y = to.position.y - me.position.y;
        const off = turn(me.rotation, heading(x, y)), far = Math.hypot(x, y);
        return [...(far > 160 ? alongside(me, to).keys : Math.abs(off) < 0.06 ? [] : [off > 0 ? 'turnRight' : 'turnLeft']),
            ...(Math.abs(off) < 0.15 && far < 260 ? ['firePrimary'] : [])];
    }
    export class SimulationBridgeHost extends Host {
        waiting = [];
        room = ++rooms;
        constructor(world, ...rest) {
            super(world, ...rest);
            self.driven.host = this;
        }
        tell(message) { self.driven.tell({ room: this.room, system: this.core.systemId, ...message }); }
        schedule(input) {
            // The display turns a ship on by the time between two frames, and it is
            // the display's that a docked one lifts off with, and its escorts
            // beside it. And one that came from
            // another room has the time there when the page took it out, and before
            // a gate its place and shield then, to a tick (the arrival gives it a
            // place).
            const arrives = input.kind === 'addEntity' && input.entity.components.some(([name]) => name === 'GateArrival');
            for (const component of input.kind === 'addEntity' ? input.entity.components : []) {
                const [name, value] = component;
                if (name === 'MovementState') {
                    value.rotation.angle = this.docked ? 0 : Math.round(value.rotation.angle * 1e5) / 1e5;
                    for (const axis of ['x', 'y']) { value.position[axis] = arrives ? 0 : Math.round(value.position[axis] * 1e6) / 1e6; }
                }
                if (name === 'Shield' && arrives) { value.current = Math.floor(value.current / 50) * 50; }
                // (A ship bought there has the page's time as that of its last shot.)
                if (name === 'ProjectileFireTime' && this.docked) { component[1] = 0; }
                // (As of the frame in which the page saw that it had landed.)
                if (name === 'AggressionComponent' && this.docked) { value.forEach(([, by]) => { by.at = Math.floor(by.at / 10000) * 10000; }); }
                if (name === 'CarriedClock' && value.leftAt !== undefined) { value.leftAt = Math.floor(value.leftAt / 10000) * 10000; }
            }
            if (input.kind === 'addEntity' && input.entity.components.some(([name]) => name === 'ControlledBy')) { this.own = input.uuid; }
            if (input.kind === 'removeEntity') { this.docked = true; }
            this.tell({ asked: input.kind });
            if (grid > 0 || this.rollback.tick + 1 < self.driven.release) { this.waiting.push(input); } else { super.schedule(input); }
        }
        /** Flies the ship \`self.driven.helm.ship\` alongside \`.to\`, by what the core says of both, and boards it
         * (\`.what\`: 'board'), or only gets there ('reach', until either is gone), or shoots at it until it is gone or disabled ('shoot'). */
        steer() {
            const { helm } = self.driven;
            if (!helm.targeted && helm.what === 'board') {
                helm.targeted = true;
                super.schedule({ kind: 'setTarget', target: helm.to });
            }
            const moving = uuid => {
                const state = new Map(this.core.encodedEntity(uuid)?.components).get('MovementState');
                return state && { ...state, rotation: state.rotation.angle ?? state.rotation };
            };
            const me = moving(helm.ship), to = moving(helm.to);
            // (More would be the end of it, before the page sees that.)
            const spent = helm.what === 'shoot' && this.core.encodedEntity(helm.to)?.components.some(([name]) => /^Disabled/.test(name));
            const { keys, there } = spent ? { keys: [], there: false } : !me || !to ? { keys: [], there: true }
                : helm.what === 'shoot' ? { keys: shoots(me, to), there: false } : alongside(me, to);
            const events = [
                ...[...helm.held].filter(key => !keys.includes(key)).map(action => ({ action, state: false })),
                ...keys.filter(key => !helm.held.has(key)).map(action => ({ action, state: 'start' })),
            ];
            helm.held = new Set(keys);
            if (events.length > 0) { super.schedule({ kind: 'control', events }); }
            if (there) {
                self.driven.helm = undefined;
                if (helm.what === 'board') {
                    super.schedule({ kind: 'control', events: [{ action: 'board', state: 'start' }] });
                    super.schedule({ kind: 'control', events: [{ action: 'board', state: false }] });
                }
                this.tell({ event: 'alongside', tick: this.rollback.tick });
                self.driven.happened('alongside', this.rollback.tick, this.core.systemId);
            }
        }
        earliestStamp(...args) { return grid > 0 ? -Infinity : super.earliestStamp(...args); }
        stepUntimed(count) {
            if (grid === 0) {
                const { cost, release } = self.driven, { tick } = this.rollback, from = performance.now();
                // (What was asked for before is done on that tick.)
                const before = release - 1 - tick;
                if (this.waiting.length > 0 && before < count) {
                    if (before > 0) { super.stepUntimed(before); }
                    this.waiting.splice(0).forEach(input => super.schedule(input));
                    super.stepUntimed(count - Math.max(0, before));
                } else {
                    super.stepUntimed(count);
                }
                const ms = performance.now() - from;
                cost.ticks += Math.max(0, this.rollback.tick - tick);
                cost.ms += ms;
                cost.most = Math.max(cost.most, ms);
                return;
            }
            for (let left = count; left > 0;) {
                const { tick } = this.rollback;
                const next = Math.max(first, (Math.floor(tick / grid) + 1) * grid);
                const { helm } = self.driven;
                const steered = helm && tick >= helm.from && !this.resyncing && !this.joinInFlight;
                const { gate } = self.driven;
                // (The page has a slot to take a ship that has landed out of the room, however late in one it did.)
                const comes = this.waiting.some(({ kind }) => kind === 'removeEntity');
                if (this.landed !== undefined && !comes && tick + 1 >= this.landed || tick >= gate) {
                    self.driven.gatedAt ??= Date.now();
                    return;
                }
                if (self.drivenPlan.parts && tick % grid === grid - 1 && this.toldParts !== tick) {
                    this.toldParts = tick;
                    const { entities, resources } = this.core.hashes();
                    this.tell({ parts: tick, hashes: [...entities, ...resources], ...(this.docked ? {
                        encoded: [...entities].map(([uuid]) => [uuid, this.core.encodedEntity(uuid)]) } : {}) });
                }
                const chunk = Math.min(left, gate - tick, this.landed !== undefined && !comes ? this.landed - 1 - tick : Infinity, Math.max(1, next - 1 - tick), steered ? HELM - tick % HELM : Infinity);
                if (steered && tick % HELM === 0) { this.steer(); }
                if (tick + 1 === next && this.waiting.length > 0 && !this.resyncing && !this.joinInFlight && !(next < this.landed)) {
                    const { waiting } = this;
                    this.landed = undefined;
                    this.waiting = [];
                    waiting.forEach(input => super.schedule(input));
                }
                super.stepUntimed(chunk);
                if (this.rollback.tick !== tick + chunk) { return; }
                left -= chunk;
            }
        }
        publishInputs(record) {
            this.tell({ record: { tick: record.tick, inputs: record.inputs } });
            for (const { kind } of record.inputs) {
                self.driven.saw(kind, record.tick, this.core.systemId);
                self.driven.happened(kind, record.tick, this.core.systemId);
            }
            return super.publishInputs(record);
        }
        logRollbackEvent(event, detail) {
            super.logRollbackEvent(event, detail);
            if (/^retime/.test(event)) { this.tell({ retimed: detail }); }
        }
        publishStateHashes() {
            const before = new Map(this.checkpointHashes);
            super.publishStateHashes();
            for (const [tick, hash] of before) {
                if (!this.checkpointHashes.has(tick)) { this.tell({ checkpoint: tick, hash }); }
            }
        }
        snapshotUntimed() {
            const frame = super.snapshotUntimed();
            for (const { name, tick, entityUuids } of frame.events) {
                if (name === 'LandEvent' && entityUuids?.includes(this.own) && grid > 0) { this.landed = (Math.floor(tick / grid) + 2) * grid; }
                this.tell({ event: name, tick, ...(entityUuids?.includes(this.own) ? { own: true } : {}),
                    ...(/Escort|^Death|Disabled|Docked/.test(name) ? { of: entityUuids } : {}) });
                self.driven.happened(name, tick, this.core.systemId);
                if (name === self.driven.resyncOn) {
                    self.driven.resyncOn = undefined;
                    // (No answer of the room comes: this lasts until the system is left.)
                    const room = this.communicator, hears = room.receiveMessage;
                    room.receiveMessage = (source, message) => {
                        if (unwrapRollbackMessage(message)?.kind !== 'catchUp') { hears.call(room, source, message); }
                    };
                    void this.resync(true);
                }
            }
            return frame;
        }
        async resync(...args) {
            this.tell({ resync: this.rollback.tick, at: Date.now() });
            const done = await super.resync(...args);
            this.tell({ resynced: this.rollback.tick, done, at: Date.now() });
            return done;
        }
    }`;

const CORES = real => `
    export * from ${JSON.stringify(real)};
    import { engineCore as make } from ${JSON.stringify(real)};
    import { EngineSaysNo } from '../rust_engine/engine_calls.js';
    const { refuse } = self.drivenPlan;
    // The exports of each wasm that is started, one of which may break or say no
    // (refuse.call). In one that broke, nothing works any more.
    const instantiate = WebAssembly.instantiate.bind(WebAssembly);
    WebAssembly.instantiate = async (...args) => {
        const { exports: real } = await instantiate(...args);
        let broken = false, said;
        const instance = { exports: {}, breaks: () => { broken = true; } };
        const turn = (name, args) => {
            if (name !== refuse?.call || (refuse.system ?? self.driven.loading) !== self.driven.loading) { return false; }
            // (Before it plays anything it is asked with a room of all that the game has.)
            if (name === 'load_room' && refuse.part !== 'game'
                && new TextDecoder().decode(new Uint8Array(real.memory.buffer, ...args)).includes('"all of the game"')) { return false; }
            return ++self.driven.called === (refuse.nth ?? 1);
        };
        for (const [name, value] of Object.entries(real)) {
            instance.exports[name] = typeof value !== 'function' ? value : (...args) => {
                if (broken) { throw new WebAssembly.RuntimeError('memory access out of bounds (made up)'); }
                if (said !== undefined && name === 'last_str') { return said[0]; }
                if (said !== undefined && name === 'last_len') { return said[1]; }
                if (name !== 'dealloc') { said = undefined; }
                if (!turn(name, args)) { return value(...args); }
                self.driven.tell({ refused: self.driven.host?.rollback.tick ?? 0, how: refuse.how, call: name, at: Date.now() });
                if (refuse.how === 'trap') {
                    broken = true;
                    throw new WebAssembly.RuntimeError('unreachable (made up)');
                }
                const text = new TextEncoder().encode(refuse.says ?? 'made up for this check');
                said = [real.alloc(text.length), text.length];
                new Uint8Array(real.memory.buffer).set(text, said[0]);
                return 1;
            };
        }
        return instance;
    };
    export async function engineCore(...args) {
        self.driven.loading = [...args[1].resources].find(([{ name }]) => name === 'SystemIdResource')?.[1];
        const engine = await make(...args);
        if (!engine.makeCore) { return engine; }
        return { makeCore: options => {
            const core = engine.makeCore(options);
            const rust = core.rust ?? core;
            // The comparison begins another part of its history: how long that took.
            const partHistory = core.partHistory?.bind(core);
            if (partHistory) {
                core.partHistory = () => {
                    const last = core.parts.at(-1), from = performance.now();
                    partHistory();
                    if (core.parts.at(-1) !== last) { self.driven.tell({ part: core.parts.at(-1).from, ms: performance.now() - from, at: Date.now() }); }
                };
            }
            const { calls } = rust;
            // (As they were: an engine that is kept comes here for each system.)
            const exports = calls.undriven ??= calls.exports;
            self.driven.memory = exports.memory;
            let fired = false;
            calls.exports = Object.create(exports, { step: { value: () => {
                if (refuse && !fired && self.driven.refuseAt !== undefined && rust.tick + 1 >= self.driven.refuseAt) {
                    fired = true;
                    self.driven.tell({ refused: rust.tick, how: refuse.how, at: Date.now() });
                    if (refuse.how === 'trap') {
                        calls.instance.breaks();
                        throw new WebAssembly.RuntimeError('unreachable (made up)');
                    }
                    // (A refused tick is void: the engine is where it was before the tick's inputs.)
                    calls.check(exports.restore(rust.ring.at(-1).slot));
                    throw new EngineSaysNo(refuse.says ?? 'made up for this check');
                }
                return exports.step();
            } } });
            return core;
        } };
    }`;

/** What the engine's frames are decoded by, with a fault that no checkpoint knows
 * of: 'velocity' is what a ship had one message earlier, 'disabled' is left out of
 * what is told anew. */
const DECODER = real => `
    export * from '${real}';
    import { FrameDecoder as Real } from '${real}';
    export class FrameDecoder extends Real {
        had = new Map();
        record(added, changed) {
            const before = added.length;
            super.record(added, changed);
            const isNew = added.length > before, [uuid, told] = (isNew ? added : changed).at(-1);
            const list = isNew ? told.components : told.changed;
            if (self.drivenPlan.stale === 'disabled') {
                if (isNew) { told.components = list.filter(([name]) => name !== 'DisabledComponent'); }
                return;
            }
            const movement = list.find(([name]) => name === 'MovementState')?.[1];
            if (movement) {
                const { velocity } = movement;
                movement.velocity = this.had.get(uuid) ?? velocity;
                this.had.set(uuid, velocity);
            }
        }
    }`;

/** The lists, maps, sets and buffers that `roots` lead to by plain fields, and
 * how many entries (bytes, for a buffer) each has: what grows is to have a name.
 * (As text it goes into the page and the worker: it uses nothing from here.) */
export function sizesOf(roots) {
    const found = {}, seen = new Set(), todo = Object.entries(roots).map(([path, value]) => [path, value, 0]);
    for (const [path, value, depth] of todo) {
        if (value === null || typeof value !== 'object' || seen.has(value)
            || typeof Node !== 'undefined' && value instanceof Node) { continue; }
        seen.add(value);
        const size = value.byteLength ?? (Array.isArray(value) ? value.length : value instanceof Map || value instanceof Set ? value.size : undefined);
        if (size !== undefined) {
            if (size >= 8) { found[path] = size; }
            continue;
        }
        if (depth > 7 || todo.length > 100000) { continue; }
        for (const key of Object.getOwnPropertyNames(value)) {
            try { todo.push([`${path}.${key}`, value[key], depth + 1]); } catch { /* A getter that is not ready. */ }
        }
    }
    return found;
}

/** The build's simulation worker, driven as `plan` says: `grid` (0: as the
 * build's), `first`, `refuse` ({ how: 'no' | 'trap', on?: an input's kind, system?, nth?,
 * after?: ticks after it, tick?: or this very tick, call?: or the nth call of
 * that export of the wasm, says?: in these words }), `stale` ('velocity' or
 * 'disabled': see DECODER). */
export async function drivenWorker(plan) {
    const wrapped = new Map([['simulation_bridge_host.js', HOST], ['engine_cores.js', CORES], ...plan.stale ? [['frame_decoder.js', DECODER]] : []]);
    const built = await esbuild.build({
        entryPoints: [path.join(NOVA, 'dist/src/communication/simulation_bridge_browser_worker_entry.js')],
        bundle: true, minify: true, keepNames: true, write: false, logLevel: 'error', format: 'esm', platform: 'browser',
        define: { 'process.env.NODE_ENV': '"production"' },
        plugins: [{ name: 'driven', setup(build) {
            build.onLoad({ filter: /[\\/](simulation_bridge_host|engine_cores|frame_decoder)\.js$/ }, args => {
                if (args.suffix === '?real' || !wrapped.has(path.basename(args.path))) { return undefined; }
                return { contents: wrapped.get(path.basename(args.path))(`./${path.basename(args.path)}?real`),
                    resolveDir: path.dirname(args.path), loader: 'js' };
            });
        } }],
    });
    return `
        self.drivenPlan = ${JSON.stringify({ grid: GRID, first: FIRST, ...plan })};
        {
            const channel = new BroadcastChannel('driven');
            const { refuse } = self.drivenPlan;
            let n = 0;
            crypto.randomUUID = () => '00000000-0000-4000-9000-' + (++n).toString(16).padStart(12, '0');
            const fresh = () => {
                n = 0;
                let seen = 0;
                self.driven = {
                    tell: message => channel.postMessage(message),
                    // Of the calls that may say no.
                    called: 0,
                    // What its steps took, without a grid.
                    cost: { ticks: 0, ms: 0, most: 0 },
                    // The engine's own, where it is Rust.
                    memory: undefined,
                    // The last tick of the slot that the page is in.
                    gate: Infinity,
                    // Without a grid: no input comes before this tick.
                    release: 0,
                    awaits: { what: 'addEntity', ticks: ${2 * GRID} },
                    happened: (what, tick, system) => {
                        const { awaits } = self.driven;
                        if (awaits?.what === what && (awaits.system ?? system) === system) {
                            self.driven.awaits = undefined;
                            self.driven.gate = (Math.floor(tick / ${GRID}) + 1) * ${GRID} - 1 + awaits.ticks;
                        }
                    },
                    saw: (kind, tick, system) => {
                        if (refuse?.tick !== undefined && (refuse.system ?? system) === system) {
                            self.driven.refuseAt = refuse.tick;
                        }
                        if (refuse?.on === kind && (refuse.system ?? system) === system && ++seen === (refuse.nth ?? 1)) {
                            self.driven.refuseAt = tick + (refuse.after ?? 0);
                        }
                    },
                };
            };
            fresh();
            // A worker that is kept (client/kept_worker.ts) begins each system as a
            // new one does.
            self.addEventListener('message', ({ data }) => { if (data?.path?.[0] === 'openSystem') { fresh(); } });
            channel.onmessage = ({ data }) => {
                if (data.gate !== undefined) {
                    if (self.driven.gatedAt) { channel.postMessage({ gated: Date.now() - self.driven.gatedAt }); }
                    self.driven.gatedAt = undefined;
                    self.driven.gate = data.gate;
                    self.driven.awaits = data.awaits;
                }
                if (data.refuseNow) { self.driven.refuseAt = 0; }
                if (data.cost) {
                    channel.postMessage({ cost: self.driven.cost });
                    self.driven.cost = { ticks: 0, ms: 0, most: 0 };
                }
                if (data.resyncOn) { self.driven.resyncOn = data.resyncOn; }
                if (data.resync) { void self.driven.host.resync(true); }
                if (data.where) {
                    const { host } = self.driven;
const moving = new Map(host.core.encodedEntity(host.own)?.components).get('MovementState');
                    channel.postMessage({ where: moving ? { ...moving.position, heading: moving.rotation.angle ?? moving.rotation } : null });
                }
                if (data.memory) { channel.postMessage({ memory: self.driven.memory?.buffer.byteLength ?? 0, system: self.driven.host.core.systemId }); }
                if (data.release !== undefined) { self.driven.release = data.release; }
                if (data.give) { self.driven.host.schedule(data.give); }
                if (data.astray) {
                    // The engine plays a key of this player's that the room never hears of.
                    const { core, communicator } = self.driven.host, tick = core.tick + 1;
                    core.setInputs(tick, [...core.getInputs(tick) ?? [], { peerId: communicator.uuid, tick, inputs: [{ kind: 'control', events: data.astray }] }]);
                }
                if (data.sizes) { channel.postMessage({ sizes: (${sizesOf})({ host: self.driven.host }) }); }
                if (data.spawn) { void self.driven.host.spawnNpcsAcrossSystem(data.spawn); }
                if (data.helm) {
                    const { grid, first } = self.drivenPlan, { tick } = self.driven.host.rollback;
                    self.driven.helm = { ...data.helm, held: new Set(), from: Math.max(first, (Math.floor(tick / grid) + 1) * grid) };
                }
            };
        }
        ${built.outputFiles[0].text}`;
}

/** In the page, before anything of the game's. */
function prepare(player) {
    // (Counted by who asks: some do so once a frame or so.)
    const asked = new Map();
    let drawn = 0;
    const count = () => {
        const by = String(new Error().stack.match(/:\d+:\d+/g)?.slice(2, 6));
        let hash = 0x811c9dc5 + player;
        for (let i = 0; i < by.length; i++) { hash = Math.imul(hash ^ by.charCodeAt(i), 0x1000193) >>> 0; }
        const n = (asked.get(by) ?? 0) + 1;
        asked.set(by, n);
        return [hash, n];
    };
    crypto.randomUUID = () => {
        const [hash, n] = count();
        return `${hash.toString(16).padStart(8, '0')}-0000-4000-8000-${n.toString(16).padStart(12, '0')}`;
    };
    Math.random = () => {
        // (Not by where in the bundle it is: another build is to play the same.
        // And one after another until there is a ship, for the place it gets.)
        const n = window.told.length > 0 ? count()[1] : ++drawn;
        let t = Math.imul(n + player * 1000, 0x6d2b79f5) + 1;
        t = Math.imul(t ^ (t >>> 15), 1 | t);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    // The simulation workers that the page has had, and those that it has.
    window.simulationWorkers = window.liveWorkers = 0;
    const { Worker } = window;
    window.Worker = class extends Worker {
        constructor(url, ...rest) {
            super(url, ...rest);
            if (String(url).includes('simulation_bridge')) {
                this.simulates = true;
                window.simulationWorkers++;
                window.liveWorkers++;
            }
        }
        terminate() {
            if (this.simulates) { window.liveWorkers--; }
            this.simulates = false;
            super.terminate();
        }
    };
    const told = window.told = [];
    const channel = new BroadcastChannel('driven');
    channel.onmessage = ({ data }) => told.push(data);
    // Once what the page has just done has reached the worker.
    window.gate = async (gate, awaits) => {
        for (let i = 0; i < 2; i++) { await new Promise(requestAnimationFrame); }
        channel.postMessage({ gate, awaits });
    };
    window.refuseNow = () => channel.postMessage({ refuseNow: true });
    window.resync = () => channel.postMessage({ resync: true });
    /** ... as soon as the worker tells of this event, and without an end. */
    window.resyncOn = event => channel.postMessage({ resyncOn: event });
    /** Escape, a hundred times a second from that state of the client on, until the
     * title is up: 'jumping' is from the jump's first moment, 'arrived' a second after it. */
    window.escapeFrom = what => new Promise(resolve => {
        const seen = [], until = Date.now() + 70_000;
        let pressing = false, arrived;
        const jumping = () => [...window.displayWorld.entities.values()].some(({ components }) => {
            const has = new Map([...components].map(([{ name }, value]) => [name, value]));
            return has.has('JumpSequence') && has.get('ControlledBy')?.peerId === window.communicator.uuid;
        });
        const timer = setInterval(() => {
            const { kind } = window.novaClientState();
            // (It is at the exit for no more than a moment, if at all.)
            if (seen.at(-1) !== kind && kind !== 'tearingDown') { seen.push(kind); }
            if (kind === 'inSpace' && seen.includes('transit')) { arrived ??= Date.now(); }
            pressing ||= kind === what || what === 'jumping' && kind === 'inSpace' && jumping() || what === 'arrived' && Date.now() - arrived > 1000;
            if (kind === 'title' || Date.now() > until) {
                clearInterval(timer);
                resolve(seen);
            } else if (pressing) {
                document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true }));
            }
        }, 10);
    });
    window.spawn = ships => channel.postMessage({ spawn: ships });
    window.astray = events => channel.postMessage({ astray: events });
    const ask = what => new Promise(resolve => {
        channel.addEventListener('message', function answer({ data }) {
            if (data[what] !== undefined) {
                channel.removeEventListener('message', answer);
                resolve(data[what]);
            }
        });
        channel.postMessage({ [what]: true });
    });
    // The worker's `cost` since it was asked last.
    window.cost = () => ask('cost');
    /** Bytes of the engine's memory (0 for the standard one). */
    window.engineMemory = () => ask('memory');
    /** Without a grid: holds what is asked for from now on until the tick, and does it then. */
    window.release = tick => channel.postMessage({ release: tick });
    /** An input to the host as the page's own would be, without the dialog for it. */
    window.give = input => channel.postMessage({ give: input });
    /** How many entries each list, map and buffer has that the worker's host leads to, by its path. */
    window.workerSizes = () => ask('sizes');
    /** Where the player's ship is, and its heading. (The display has it a little further on.) */
    window.where = () => ask('where');
    window.board = (ship, to, what = 'board') => channel.postMessage({ helm: { ship, to, what } });
    window.simTick = () => {
        for (const [resource, value] of window.displayWorld?.resources ?? []) {
            if (/^SimulationTime/.test(resource.name)) { return value?.frame ?? -1; }
        }
        return -1;
    };
    /** Whether the display leaves the ships where the last frame of the simulation
     * has them, and does not move and turn them on by the page's clock. */
    window.holdDisplay = on => {
        const [, limit] = [...window.displayWorld.resources].find(([{ name }]) => name === 'MovementTimeLimit');
        delete limit.enabled;
        // (The page's pump sets it again for each picture.)
        if (on) { Object.defineProperty(limit, 'enabled', { get: () => false, set() { }, configurable: true }); }
        else { limit.enabled = true; }
    };
    // A page in the background: it says so and gets no frame.
    let hidden = false;
    const held = [], frame = window.requestAnimationFrame.bind(window);
    window.requestAnimationFrame = callback => hidden ? held.push(callback) : frame(callback);
    Object.defineProperty(Document.prototype, 'hidden', { get: () => hidden });
    Object.defineProperty(Document.prototype, 'visibilityState', { get: () => hidden ? 'hidden' : 'visible' });
    window.hide = on => {
        hidden = on;
        document.dispatchEvent(new Event('visibilitychange'));
        if (!on) { held.splice(0).forEach(callback => frame(callback)); }
    };
    // Each frame of the page, and the tick that it showed.
    window.frames_ = [];
    requestAnimationFrame(function frame() {
        window.frames_.push([Date.now(), window.simTick()]);
        requestAnimationFrame(frame);
    });
    // Caps Lock, which a headless browser does not keep.
    window.capsLock = /[?&]twice/.test(location.search);
    const press = setInterval(() => {
        if (window.capsLock) { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Shift', code: 'ShiftRight' })); }
        if (window.novaClientState?.().kind === 'inSpace') { clearInterval(press); }
    }, 20);
    for (const Kind of [KeyboardEvent, MouseEvent]) {
        const real = Kind.prototype.getModifierState;
        Kind.prototype.getModifierState = function (key) {
            return key === 'CapsLock' ? window.capsLock : real.call(this, key);
        };
    }
}

/** A server whose uuids are counted and whose rooms all have the seed, for this
 * computer alone. `data`: the folder of a game to play instead of the made-up one. */
export async function drivenServer(work, port, seed, { data, speedGrid = SPEED_GRID } = {}) {
    const preload = path.join(work.dir, 'counted_uuids.mjs');
    fs.writeFileSync(preload, `
        import crypto from 'node:crypto';
        import { registerHooks, syncBuiltinESMExports } from 'node:module';
        import net from 'node:net';
        import { isMainThread } from 'node:worker_threads';
        if (isMainThread) {
            const { listen } = net.Server.prototype;
            net.Server.prototype.listen = function (port, ...rest) {
                return typeof port === 'object' ? listen.call(this, port, ...rest)
                    : listen.call(this, port, '127.0.0.1', ...rest.filter(arg => typeof arg === 'function'));
            };
            let n = 0;
            crypto.randomUUID = () => '5e14e400-0000-4000-8000-' + (++n).toString(16).padStart(12, '0');
            syncBuiltinESMExports();
            registerHooks({ load(url, context, next) {
                const loaded = next(url, context);
                if (!url.endsWith('/communication/rollback_relay.js')) { return loaded; }
                let source = String(loaded.source);
                for (const [from, to] of [
                    ['const atTick = this.tick + 1;',
                        'const atTick = (Math.floor(this.tick / ${speedGrid}) + 1) * ${speedGrid};'],
                    // (Or a docked ship slows the room at a tick of the moment.)
                    ['totalVoters > 0 && fastVotes === totalVoters ? 2 : 1',
                        '(totalVoters > 0 ? fastVotes === totalVoters : (this.pendingSpeed?.speed ?? this.activeSpeed) === 2) ? 2 : 1'],
                    ['SETTLE_WINDOW_MS = 1000;', 'SETTLE_WINDOW_MS = ${SETTLE_MS};'],
                ]) {
                    if (!source.includes(from)) { throw new Error('the relay is without "' + from + '" now'); }
                    source = source.replace(from, to);
                }
                return { ...loaded, source };
            } });
        }`);
    return await serve(work, port, { env: {
        NOVA_ROOM_SEED: String(seed), NODE_OPTIONS: `--import=${preload}`, ...(data ? { NOVA_DATA_PATH: data } : {}),
    }, data: !data });
}

/** One player on a page of its own. `engine`: 'rust', 'both' or ''. `port`:
 * not the server's, but a proxy's before it. `player`: another number for each
 * in a room, whose uuids are its own. */
export async function drivenSession(browser, server, { engine, worker, query = '', answers = {}, port, player = 0 }) {
    const page = await openPage(await browser.createBrowserContext(), {
        ...answers, [WORKER]: { status: 200, contentType: 'text/javascript', body: worker } });
    const complaints = [];
    page.on('console', message => {
        if (message.type() === 'error' || message.type() === 'warn') {
            complaints.push(`${message.type()}: ${message.text().slice(0, 400)}`);
        }
    });
    await page.evaluateOnNewDocument(prepare, player);
    // (At twice the speed there is half the time for each slot.)
    const speed = query.includes('twice') ? 2 : 1;
    const url = `${port ? `http://127.0.0.1:${port}` : server.url}/?mute=1&nointro${engine ? `&engine=${engine}` : ''}`;
    const session = {
        page, engine, complaints, url,
        async enter(more = query) {
            await page.goto(`${url}&enter${more}`, { waitUntil: 'domcontentloaded' });
            await session.after('addEntity', 2, undefined, 120000);
            await inSpace(page);
        },
        /** Draws only every `n`th frame from now on: all the rest of a frame is done,
         * but drawing without a graphics card takes several processors for each page. */
        draws: n => page.evaluate(n => {
            const { renderer, stage } = window.app, render = renderer.render;
            let i = 0;
            // (To the screen. What is drawn for later is drawn.)
            renderer.render = function (what, options, ...rest) {
                return what === stage && !options?.renderTexture && ++i % n ? undefined : render.call(this, what, options, ...rest);
            };
        }, n),
        tick: () => page.evaluate(() => window.simTick()),
        /** Until the simulation has played `tick` of this room. */
        async until(tick, timeout = 25000) {
            await page.waitForFunction(t => window.simTick() >= t, { timeout, polling: 'raf' }, tick);
        },
        /** The slot (of GRID ticks) that it is by the script. */
        at: 0,
        /** To the beginning of the slot `slots` after the last one. What is done
         * there comes into effect with the next, if it is done in time. */
        async slot(slots = 1) {
            session.at += slots * speed;
            await page.evaluate(gate => window.gate(gate), (session.at + 1) * GRID - 1);
            await session.until(session.at * GRID + 3);
        },
        /** Until the slot is played to its last tick, where the worker waits for
         * the page: what it shows now is the same in every such session. */
        async settle() {
            await session.until((session.at + 1) * GRID - 1);
            await wait(150);
            // (The page takes a while over a ship that has landed.)
            await page.waitForFunction(() => window.novaClientState().kind !== 'landing', { timeout: 20000, polling: 50 });
        },
        /** What `read` gives in the page at the last tick of the next slot, of the
         * ships as the simulation has them on that tick. */
        async exactly(read) {
            await page.evaluate(() => window.holdDisplay(true));
            // (All that move are told of once more in it.)
            await session.slot();
            await session.settle();
            // (What fades by the page's clock comes to its end first. Not by a fixed
            // wait: the server's clock goes on meanwhile.)
            const tick = (session.at + 1) * GRID - 1;
            const [at, what] = await page.evaluate(`(async () => {
                let now, was, alike = 0;
                for (const until = Date.now() + 3000; alike < 5 && Date.now() < until; was = now) {
                    await new Promise(requestAnimationFrame);
                    now = JSON.stringify([window.simTick(), (${read})()]);
                    alike = now === was ? alike + 1 : 0;
                }
                return JSON.parse(now);
            })()`);
            if (at !== tick) { throw new Error(`read at tick ${at}, not at ${tick}`); }
            await page.evaluate(() => window.holdDisplay(false));
            return { tick, what };
        },
        /** Until the page has asked for `kind`, which it may take a while over;
         * for when the worker waits for it. */
        asks: kind => page.waitForFunction(kind => {
            const found = window.told.findLastIndex(m => m.asked === kind);
            return found > (window.told.findLastIndex(m => m.record?.inputs.some(input => input.kind === kind)));
        }, { timeout: 20000, polling: 50 }, kind),
        /** Until the worker has told of `what` once more (in `system`: an escort
         * may enter the one before a slot after its leader), and then on a slot
         * after its tick. */
        async after(what, slots = 2, system = undefined, timeout = 25000) {
            await page.evaluate(awaits => window.gate(Infinity, awaits), { what, system, ticks: slots * speed * GRID });
            const tick = await (await page.waitForFunction((what, system) => {
                const found = window.told.findIndex((m, i) => i >= (window.seen ?? 0) && (system ?? m.system) === m.system && (m.event === what
                    || m.record?.inputs.some(input => input.kind === what)));
                if (found < 0) { return undefined; }
                window.seen = found + 1;
                return String(window.told[found].tick ?? window.told[found].record.tick);
            }, { timeout, polling: 'raf' }, what, system)).jsonValue();
            session.at = Math.floor(Number(tick) / GRID);
            await session.slot(slots);
            return Number(tick);
        },
        /** Takes the room from the server anew, and goes on at a multiple of ten slots after it. */
        async resync() {
            const before = await page.evaluate(() => { window.gate(Infinity); window.resync(); return window.told.length; });
            const tick = await (await page.waitForFunction(before => window.told.findLast((m, i) => i >= before && m.done)?.resynced,
                { timeout: 25000, polling: 'raf' }, before)).jsonValue();
            session.at = (Math.floor(tick / GRID / 10) + 1) * 10;
            await session.slot(0);
        },
        /** In the background for `slots`, and two more to be back; how many
         * checkpoints the worker came to meanwhile. */
        async hidden(slots) {
            await page.evaluate(() => window.gate(Infinity));
            const count = () => page.evaluate(() => window.told.filter(m => m.checkpoint !== undefined).length);
            const before = await count();
            await page.evaluate(() => window.hide(true));
            await wait(slots * GRID * 1000 / 60 / speed);
            const played = await count() - before;
            await page.evaluate(() => window.hide(false));
            await session.slot(slots + 2);
            return played;
        },
        /** The simulation stopped on the first tick of the next slot. */
        async rest() {
            const to = (session.at + 1) * GRID;
            await page.evaluate(() => window.novaSim.pause());
            await page.evaluate(() => window.gate(Infinity));
            await wait(300);
            await page.evaluate(to => window.novaSim.step(to - window.simTick()), to);
            await session.until(to);
            await wait(300);
        },
        async press(...keys) {
            for (const key of keys) { await page.keyboard.press(key); }
        },
        async hold(keys, slots) {
            for (const key of keys) { await page.keyboard.down(key); }
            await session.slot(slots);
            for (const key of keys) { await page.keyboard.up(key); }
        },
        /** Every visible named thing on the stage, with its middle and the named thing it is `on`. */
        stage: pattern => page.evaluate(source => {
            const found = [], wanted = new RegExp(source);
            (function walk(node, on) {
                if (!node.visible && node !== window.app.stage) { return; }
                if (wanted.test(node.name ?? '') || (typeof node.text === 'string' && wanted.test(node.text))) {
                    const { x, y, width, height } = node.getBounds();
                    found.push({ name: node.name, on, text: node.text, x: x + width / 2, y: y + height / 2 });
                }
                node.children?.forEach(child => walk(child, node.name ?? on));
            })(window.app.stage);
            return found;
        }, pattern),
        /** On what is called `name`, or says it. */
        async click(name) {
            for (let i = 0; i < 100; i++) {
                const at = (await session.stage(`^${name.replace(/[()]/g, '\\$&')}$`)).at(-1);
                if (at) {
                    await page.mouse.click(at.x, at.y);
                    return;
                }
                await wait(50);
            }
            throw new Error(`nothing called ${name}`);
        },
        ship: () => page.evaluate(() => {
            for (const [uuid, entity] of window.displayWorld?.entities ?? []) {
                const c = new Map([...entity.components].map(([k, v]) => [k.name, v]));
                if (c.get('ControlledBy')?.peerId === window.communicator.uuid) {
                    return { uuid, names: [...c.keys()] };
                }
            }
            return undefined;
        }),
        /** All that fly, with what a script asks of them. */
        ships: () => page.evaluate(() => [...window.displayWorld?.entities ?? []].flatMap(([uuid, entity]) => {
            const c = new Map([...entity.components].map(([k, v]) => [k.name, v]));
            const at = c.get('MovementState')?.position;
            return !c.has('Ship') || !at ? [] : [{
                uuid, ship: c.get('Ship').id, name: c.get('PersComponent')?.name, x: at.x, y: at.y,
                mine: c.get('ControlledBy')?.peerId === window.communicator.uuid,
                owner: c.get('MultiplayerData')?.owner, govt: c.get('GovtComponent')?.id ?? c.get('Govt')?.id,
                disabled: c.has('DisabledComponent') || c.has('Disabled'), target: c.get('TargetComponent')?.target,
                shield: c.get('Shield')?.current, armor: c.get('Armor')?.current,
            }];
        })),
        /** The rocks and what came out of them: { uuid, x, y, holds: what a box has }. */
        rocks: () => page.evaluate(() => [...window.displayWorld?.entities ?? []].flatMap(([uuid, entity]) => {
            const c = new Map([...entity.components].map(([k, v]) => [k.name, v]));
            const at = c.get('MovementState')?.position, box = c.get('Debris');
            return !at || !box && !c.has('Asteroid') ? [] : [{ uuid, x: at.x, y: at.y, holds: box?.commodity }];
        })),
        /** The planets and stations, and whether a ship can land there as such. */
        stellars: () => page.evaluate(() => [...window.displayWorld?.entities ?? []].flatMap(([uuid, entity]) => {
            const c = new Map([...entity.components].map(([k, v]) => [k.name, v]));
            const at = c.get('MovementState')?.position, data = c.get('PlanetData');
            return !data || !at ? [] : [{ uuid, x: at.x, y: at.y, lands: data.flags?.canLand && !data.flags.uninhabited && !data.gate }];
        })),
        kind: () => page.evaluate(() => window.novaClientState().kind),
        told: () => page.evaluate(() => window.told),
    };
    return session;
}

/**
 * What a refusal cost the player, of the page's `frames` and what the worker
 * told: how long until the standard engine had the room, how long until the
 * picture went on, and the longest time between two frames, all in ms.
 */
export function hitch({ told, frames }) {
    // (An engine that refuses by itself says nothing here: then from the way back on.)
    const refused = told.find(m => m.refused !== undefined) ?? told.find(m => m.resync !== undefined);
    if (!refused) { return undefined; }
    const again = told.find(m => m.resynced !== undefined && m.at >= refused.at);
    let gap = 0;
    frames.forEach(([at], i) => {
        if (i > 0 && at >= refused.at && at < refused.at + 2000) { gap = Math.max(gap, at - frames[i - 1][0]); }
    });
    const shown = frames.findLast(([at]) => at <= refused.at)?.[1];
    const on = frames.find(([at, tick]) => at > refused.at && tick > shown);
    const still = on && on[0] - refused.at;
    return { ...(refused.call ? { call: refused.call } : {}), tick: refused.refused ?? refused.resync, again: again && again.at - refused.at, still, gap };
}

/** What the server noticed: its incident folders, and what it said of any. */
export function incidents(server) {
    const dir = path.join(server.cwd, 'desyncs');
    return [
        ...(fs.existsSync(dir) ? fs.readdirSync(dir) : []),
        ...server.log().split('\n').filter(line => /desync|diverged/i.test(line)).map(line => line.slice(0, 200)),
    ];
}

/** JSON with the keys, and an entity's components, in one order: the engines
 * give them in different ones. */
const plain = (value, left = []) => JSON.stringify(value, (name, v) => left.includes(name) ? undefined
    : name === 'components' && Array.isArray(v) ? [...v].sort(([a], [b]) => a < b ? -1 : 1)
        : v && typeof v === 'object' && !Array.isArray(v)
            ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => a < b ? -1 : 1)) : v);

/** A session by its rooms: the records and the checkpoints' hashes of each. */
function rooms({ told }) {
    const rooms = [];
    for (const { system, record, checkpoint, hash } of told) {
        if (system === undefined) { continue; }
        if (rooms.at(-1)?.system !== system) { rooms.push({ system, records: [], hashes: new Map() }); }
        if (record) { rooms.at(-1).records.push(plain(record)); }
        if (checkpoint !== undefined) { rooms.at(-1).hashes.set(checkpoint, hash); }
    }
    return rooms;
}

/** Two players of one room: [ok, what] of whether each had every checkpoint as the other. */
export function sameRoom(told, others, least = 10) {
    const hashes = new Map(others.filter(m => m.hash).map(m => [m.checkpoint, m.hash]));
    const both = told.filter(m => m.hash && hashes.has(m.checkpoint));
    const differs = both.filter(m => hashes.get(m.checkpoint) !== m.hash).map(m => m.checkpoint);
    return [both.length > least && differs.length === 0, `${both.length} checkpoints as the other player's${
        differs.length ? `, but not ${differs.slice(0, 5)}` : ''}`];
}

/** The pilot's save without what tells the time of day. */
function plainSaves({ saved }) {
    return Object.fromEntries(Object.entries(saved).filter(([key]) => /^novajs:save[^:]*(:discovery)?$/.test(key))
        .map(([key, text]) => [key, plain(JSON.parse(text), ['at', 'savedAt', 'build'])]));
}

/** Whether two sessions were the same: [ok, what] for each thing. */
export function compare(first, second) {
    const found = [], a = rooms(first), b = rooms(second);
    found.push([a.map(r => r.system).join() === b.map(r => r.system).join(),
        `the same systems (${b.map(r => r.system).join(', ')})`]);
    a.forEach((room, i) => {
        const other = b[i];
        if (!other) { return; }
        const at = room.records.findIndex((text, n) => text !== other.records[n]);
        found.push([at < 0 && room.records.length === other.records.length,
            `${room.system}: the same ${room.records.length} records of the player's${at < 0 ? '' : `, until ${
                room.records[at].slice(0, 200)} / ${other.records[at]?.slice(0, 200)}`}`]);
        const both = [...room.hashes.keys()].filter(tick => other.hashes.has(tick));
        const differs = both.filter(tick => room.hashes.get(tick) !== other.hashes.get(tick));
        found.push([both.length > 3 && differs.length === 0, `${room.system}: ${both.length} checkpoints to tick ${
            both.at(-1)} alike${differs.length ? `, but not ${differs.slice(0, 5)}` : ''}`]);
    });
    const saves = [plainSaves(first), plainSaves(second)];
    const keys = Object.keys(saves[0]);
    const other = keys.filter(key => saves[0][key] !== saves[1][key]);
    found.push([keys.length > 0 && other.length === 0,
        `the same save (${keys.join(', ')})${other.length ? `, but not ${other}` : ''}`]);
    return found;
}
