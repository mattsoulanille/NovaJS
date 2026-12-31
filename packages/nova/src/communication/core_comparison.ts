import { MockCommunicator } from "nova_ecs/plugins/mock_communicator";
import { CommunicatorResource } from "nova_ecs/plugins/multiplayer_plugin";
import { World } from "nova_ecs/world";
import { Subject } from "rxjs";
import { SimulationGameDataInterface } from "../client/gamedata/simulation_game_data.js";
import { unwrapRollbackMessage } from "./rollback_protocol.js";
import { SimulationBridgeHost } from "./simulation_bridge_host.js";
import {
    CoreOptions, SimulationCore, SimulationCoreFactory,
} from "./simulation_core.js";
import { SimulationFrame } from "./simulation_frame.js";
import { TypeScriptCore } from "./typescript_core.js";

/**
 * TWO CORES, ONE FEED: the real bridge host is given one recorded sequence of
 * room messages and calls (a HostFeed) once with each simulation core
 * (simulation_core.ts), and what it did (a HostTrace) is compared: the digest
 * after every tick, every event, every frame, every message to the room. For
 * tests, in Node: the clock, the random numbers and the uuids are its own while
 * a feed plays, so that a core plays it the same way each time.
 *
 * A feed is recorded from a host in a room that really runs (FeedRecorder):
 * core_comparison_test.ts makes one, and `scripts/late_inputs_fuzz.mjs --cores`
 * takes those of every player of its random rooms.
 */
export interface HostFeed {
    /** When the host was made, by the recording's clock. */
    start: number;
    /** This peer, and the room, as it was made. */
    uuid: string | undefined;
    connected: boolean;
    direct: boolean;
    entries: FeedEntry[];
    /** The request ids of its joinRequests, in order: the room's replies name
     * them, and the host that plays the feed has others. */
    requests: string[];
}

export type FeedEntry = { at: number, uuid: string | undefined } & (
    { kind: 'message', source: string, message: unknown }
    | { kind: 'connected', connected: boolean }
    | { kind: 'direct', source: string, bytes: Uint8Array }
    | { kind: 'call', method: string, args: unknown[] });

/** One thing that a host did: `what` is compared with `value`. */
export interface TraceRow { at: number, tick: number, what: string, value: string }
export interface HostTrace {
    rows: TraceRow[];
    /** How often each kind of row there is, and each rollback event. */
    counts: Record<string, number>;
}

const RECORDED_CALLS: ReadonlySet<string> = new Set([
    'controlEvents', 'analogControl', 'setTarget', 'setPlanetTarget', 'autopilot',
    'setTurretAim', 'jettisonCargo', 'hail', 'escortAction', 'refundFighter',
    'acceptMission', 'refuseMission', 'abortMission', 'captureShip',
    'stellarSetString', 'missionSetString', 'nebulaExplored', 'step',
    'catchUpToRoomClock', 'snapshot', 'stepAndSnapshot', 'addEntity',
    'removeEntity', 'setPlayerJumpRoute', 'setSpeedVote', 'spawnNpc',
    'spawnNpcsAcrossSystem', 'rewind', 'resync', 'joinRoom',
]);

function joinRequestId(message: unknown): string | undefined {
    const rollback = unwrapRollbackMessage(message);
    return rollback?.kind === 'joinRequest' ? rollback.request : undefined;
}

/**
 * Records what a host is given. Made BEFORE the host, so that it hears each
 * message first; the calls must be made on what `watch` returns.
 */
export class FeedRecorder {
    readonly feed: HostFeed;

    constructor(private readonly communicator: MockCommunicator,
        direct?: Subject<{ source: string, bytes: Uint8Array }>) {
        this.feed = {
            start: performance.now(), uuid: communicator.uuid,
            connected: communicator.connected.value,
            direct: direct !== undefined, entries: [], requests: [],
        };
        communicator.messages.subscribe(({ source, message }) => this.add({
            kind: 'message', source, message: structuredClone(message) }));
        let first = true;
        communicator.connected.subscribe(connected => {
            if (!first) { this.add({ kind: 'connected', connected }); }
            first = false;
        });
        direct?.subscribe(({ source, bytes }) => this.add({
            kind: 'direct', source, bytes: bytes.slice() }));
        const send = communicator.sendMessage;
        communicator.sendMessage = (message, destination) => {
            const id = joinRequestId(message);
            if (id !== undefined && !this.feed.requests.includes(id)) {
                this.feed.requests.push(id);
            }
            send.call(communicator, message, destination);
        };
    }

    private add(entry: { kind: 'message', source: string, message: unknown }
        | { kind: 'connected', connected: boolean }
        | { kind: 'direct', source: string, bytes: Uint8Array }
        | { kind: 'call', method: string, args: unknown[] }) {
        this.feed.entries.push({
            at: performance.now(), uuid: this.communicator.uuid, ...entry });
    }

    /** `host`, with every call on it recorded (not those it makes itself). */
    watch<Host extends SimulationBridgeHost>(host: Host): Host {
        return new Proxy(host, {
            get: (target, property) => {
                const value: unknown = Reflect.get(target, property, target);
                if (typeof value !== 'function') {
                    return value;
                }
                return (...args: unknown[]): unknown => {
                    if (RECORDED_CALLS.has(String(property))) {
                        this.add({ kind: 'call', method: String(property),
                            args: structuredClone(args) });
                    }
                    return Reflect.apply(value, target, args);
                };
            },
        });
    }
}

// (Kept from before anything puts a clock of its own in their place.)
const realSetImmediate = globalThis.setImmediate;

interface TimerEvent { due: number, seq: number, fn: () => void }

/** The timers, performance.now, Date.now, Math.random and the uuids of `uuid`,
 * all from here while installed. */
export class VirtualClock {
    private events: TimerEvent[] = [];
    private seq = 0;
    private state: number;

    constructor(public now: number, seed = 1) {
        this.state = seed >>> 0;
    }

    at(due: number, fn: () => void): TimerEvent {
        const event = { due: Math.max(due, this.now), seq: this.seq++, fn };
        let i = this.events.length;
        while (i > 0 && this.events[i - 1]!.due > event.due) {
            i--;
        }
        this.events.splice(i, 0, event);
        return event;
    }

    private random(): number {
        this.state = (this.state + 0x6D2B79F5) >>> 0;
        let t = this.state;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    }

    private uuid(): string {
        const hex = Array.from({ length: 32 }, (_, i) => i === 12 ? '4'
            : (Math.floor(this.random() * 16) & (i === 16 ? 3 : 15)
                | (i === 16 ? 8 : 0)).toString(16)).join('');
        return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16),
            hex.slice(16, 20), hex.slice(20)].join('-');
    }

    /** Returns what puts everything back. */
    async install(): Promise<() => void> {
        // `uuid` asks this object for each v4, which its exports don't show.
        const { default: native } = await import(new URL('./native.js',
            import.meta.resolve('uuid')).href) as { default: { randomUUID(): string } };
        const saved = {
            setTimeout: globalThis.setTimeout, clearTimeout: globalThis.clearTimeout,
            setInterval: globalThis.setInterval, clearInterval: globalThis.clearInterval,
            random: Math.random, dateNow: Date.now, randomUUID: native.randomUUID,
            now: Object.getOwnPropertyDescriptor(globalThis.performance, 'now'),
        };
        const cancel = (timer: unknown) => {
            if (typeof timer === 'object' && timer !== null) {
                (timer as { cancelled?: boolean }).cancelled = true;
            }
        };
        const timer = (every: boolean) => (fn: (...args: unknown[]) => void,
            ms = 0, ...args: unknown[]) => {
            const handle = { cancelled: false, unref: () => handle, ref: () => handle };
            const wait = Math.max(every ? 1 : 0, Number(ms) || 0);
            const fire = () => {
                if (handle.cancelled) {
                    return;
                }
                if (every) {
                    this.at(this.now + wait, fire);
                }
                fn(...args);
            };
            this.at(this.now + wait, fire);
            return handle;
        };
        Object.assign(globalThis, {
            setTimeout: timer(false), clearTimeout: cancel,
            setInterval: timer(true), clearInterval: cancel,
        });
        Object.defineProperty(globalThis.performance, 'now',
            { value: () => this.now, configurable: true, writable: true });
        Date.now = () => 1_800_000_000_000 + Math.floor(this.now);
        Math.random = () => this.random();
        native.randomUUID = () => this.uuid();
        return () => {
            Object.assign(globalThis, {
                setTimeout: saved.setTimeout, clearTimeout: saved.clearTimeout,
                setInterval: saved.setInterval, clearInterval: saved.clearInterval,
            });
            if (saved.now) {
                Object.defineProperty(globalThis.performance, 'now', saved.now);
            } else {
                // (It was the prototype's.)
                delete (globalThis.performance as { now?: unknown }).now;
            }
            Date.now = saved.dateNow;
            Math.random = saved.random;
            native.randomUUID = saved.randomUUID;
        };
    }

    async run(until: number) {
        while (this.events.length > 0 && this.events[0]!.due <= until) {
            const event = this.events.shift()!;
            this.now = event.due;
            event.fn();
            // Whatever the event set off, file reads included: those take no
            // time here, so a cold cache changes nothing.
            do {
                await new Promise<void>(resolve => { realSetImmediate(resolve); });
            } while ((process as unknown as { _getActiveRequests(): unknown[] })
                ._getActiveRequests().length > 0);
        }
        this.now = Math.max(this.now, until);
    }
}

/** `core`, whose methods call `before` first and `after` with their result (a
 * promise's when it is there). */
function tapped(core: SimulationCore,
    before: Record<string, (args: unknown[]) => void>,
    after: Record<string, (result: unknown, args: unknown[]) => void>): SimulationCore {
    return new Proxy(core, {
        get(target, property) {
            const value: unknown = Reflect.get(target, property, target);
            if (typeof value !== 'function') {
                return value;
            }
            const name = String(property);
            return (...args: unknown[]): unknown => {
                before[name]?.(args);
                const result: unknown = Reflect.apply(value, target, args);
                if (after[name] && result instanceof Promise) {
                    return result.then(() => after[name]!(undefined, args));
                }
                after[name]?.(result, args);
                return result;
            };
        },
    });
}

/**
 * `core`, with the host held to its side of the bargain: `broken` is told when
 * it goes back to before a tick that it called settled (SimulationCore.settled).
 */
export function holdToSettled(core: SimulationCore,
    broken: (what: string) => void): SimulationCore {
    let settled = -Infinity;
    const anew = () => { settled = -Infinity; };
    return tapped(core, {
        restoreGenesis: anew, restoreBaseline: anew,
        settled: ([tick]) => {
            if ((tick as number) > core.tick) {
                broken(`settled(${String(tick)}) at tick ${core.tick}`);
            }
            settled = Math.max(settled, tick as number);
        },
        rollbackTo: ([tick]) => {
            if ((tick as number) < settled) {
                broken(`rollbackTo(${String(tick)}) after settled(${settled})`);
            }
        },
        rewindTo: ([tick]) => { settled = Math.min(settled, tick as number); },
    }, {});
}

/** The core, and a row for all that it says and does. */
function watchCore(make: SimulationCoreFactory, options: CoreOptions,
    row: (what: string, value: unknown) => void, tickHashes: boolean): SimulationCore {
    const { listener } = options;
    const core = make({
        ...options,
        listener: {
            wantsEvents: tick => listener.wantsEvents(tick),
            event: event => {
                row('emitted', [event.tick, event.name, event.entityUuids]);
                listener.event(event);
            },
            died: uuids => {
                row('died', uuids);
                listener.died(uuids);
            },
            checkpoint: (tick, hash) => {
                row('checkpoint', [tick, hash]);
                listener.checkpoint(tick, hash);
            },
        },
    });
    const play = (what: string) => (result: unknown, args: unknown[]) =>
        row(what, [what === 'step' ? undefined : args[0], result,
            core.tick, core.earliestTick, core.refusal,
            tickHashes ? core.hashes().hash : undefined]);
    const restored = () => row('restored', [core.tick, core.hashes().hash]);
    return tapped(holdToSettled(core, what => row('CONTRACT', what)), {}, {
        step: play('step'), rollbackTo: play('rollbackTo'),
        rewindTo: play('rewindTo'), fastForward: play('fastForward'),
        restoreGenesis: restored, restoreBaseline: restored,
    });
}

export interface PlayOptions {
    /** A fresh world of the feed's system, as the feed's host had. */
    makeWorld(): Promise<World>;
    gameData: SimulationGameDataInterface;
    /**
     * The core, made on that world; the TypeScript one if omitted. One of
     * another engine leaves the world at its genesis.
     */
    makeCore?(world: World, options: CoreOptions): SimulationCore;
    /** The digest after every tick, not only at checkpoints. On if omitted. */
    tickHashes?: boolean;
}

/** Gives `feed` to a new host with that core. */
export async function playFeed(feed: HostFeed,
    { makeWorld, gameData, makeCore, tickHashes = true }: PlayOptions): Promise<HostTrace> {
    const rows: TraceRow[] = [];
    const counts: Record<string, number> = {};
    const world = await makeWorld();
    const clock = new VirtualClock(feed.start);
    const restore = await clock.install();
    const savedConsole = { log: console.log, warn: console.warn, error: console.error };
    try {
        console.log = console.warn = console.error = () => { };
        const communicator = new MockCommunicator(feed.uuid);
        communicator.connected.next(feed.connected);
        world.resources.set(CommunicatorResource, communicator);
        const direct = new Subject<{ source: string, bytes: Uint8Array }>();
        let core: SimulationCore | undefined;
        const row = (what: string, value: unknown) => {
            counts[what] = (counts[what] ?? 0) + 1;
            rows.push({ at: clock.now, tick: core?.tick ?? 0, what,
                value: typeof value === 'string' ? value
                    : JSON.stringify(value) ?? 'undefined' });
        };
        const requests: string[] = [];
        communicator.sendMessage = message => {
            const id = joinRequestId(message);
            if (id !== undefined && !requests.includes(id)) {
                requests.push(id);
            }
            const rollback = unwrapRollbackMessage(message);
            // (How much of the past a core can put in a dump is its own.)
            row('sent', rollback?.kind === 'desyncDump'
                ? ['desyncDump', rollback.dump.tick, rollback.dump.desyncTick] : message);
        };
        const factory = makeCore ?? ((own, options) =>
            new TypeScriptCore(own, gameData, options));
        const host = new SimulationBridgeHost(world, gameData, {
            makeCore: options => core = watchCore(
                inner => factory(world, inner), options, row, tickHashes),
            ...(feed.direct ? {
                directLink: {
                    send: (bytes: Uint8Array) => row('sentDirect', [...bytes]),
                    received: direct,
                },
            } : {}),
        });
        const frame = ({ packedProjectiles, ...rest }: SimulationFrame) => {
            for (const event of rest.events) {
                row('event', event);
            }
            row('frame', { ...rest, events: rest.events.length,
                packed: packedProjectiles && { ...packedProjectiles,
                    data: [...packedProjectiles.data] } });
        };
        const perform = (entry: FeedEntry) => {
            communicator.uuid = entry.uuid;
            switch (entry.kind) {
                case 'message': {
                    const message = structuredClone(entry.message);
                    const reply = (message as { rollback?: { kind?: string, request?: string } })
                        ?.rollback;
                    if (reply?.kind === 'catchUp' && reply.request !== undefined) {
                        reply.request = requests[feed.requests.indexOf(reply.request)]
                            ?? reply.request;
                    }
                    communicator.messages.next({ source: entry.source, message });
                    break;
                }
                case 'connected':
                    communicator.connected.next(entry.connected);
                    break;
                case 'direct':
                    direct.next({ source: entry.source, bytes: entry.bytes.slice() });
                    break;
                case 'call': {
                    const failed = (error: unknown) =>
                        row('threw', `${entry.method}: ${String(error)}`);
                    try {
                        const result: unknown = (host as unknown as Record<string,
                            (...args: unknown[]) => unknown>)[entry.method]!(
                                ...structuredClone(entry.args));
                        if (result instanceof Promise) {
                            void result.then(value =>
                                row('resolved', [entry.method, value]), failed);
                        } else if (entry.method === 'snapshot') {
                            frame(result as SimulationFrame);
                        } else if (entry.method === 'stepAndSnapshot') {
                            frame((result as { frame: SimulationFrame }).frame);
                        }
                    } catch (error) {
                        failed(error);
                    }
                }
            }
        };
        for (const entry of feed.entries) {
            clock.at(entry.at, () => perform(entry));
        }
        await clock.run((feed.entries.at(-1)?.at ?? feed.start) + 1);
        const { rollbackEvents, desyncCount, joined } = host.status();
        row('status', { rollbackEvents, desyncCount, joined });
        row('hashes', host.entityHashes());
        for (const [event, n] of Object.entries(rollbackEvents ?? {})) {
            counts[`host:${event}`] = n;
        }
        return { rows, counts };
    } finally {
        Object.assign(console, savedConsole);
        restore();
    }
}

/** What is unlike in two traces of one feed, at its first place; undefined if
 * nothing is. */
export function firstDifference(a: HostTrace, b: HostTrace): string | undefined {
    const length = Math.max(a.rows.length, b.rows.length);
    for (let i = 0; i < length; i++) {
        const x = a.rows[i], y = b.rows[i];
        if (x && y && x.what === y.what && x.value === y.value
            && x.tick === y.tick && x.at === y.at) {
            continue;
        }
        const from = x && y ? Math.max(0, [...x.value].findIndex(
            (char, at) => char !== y.value[at]) - 60) : 0;
        const show = (row?: TraceRow) => row === undefined ? 'nothing more'
            : `${row.what} at tick ${row.tick} (${row.at.toFixed(1)} ms) `
            + row.value.slice(from, from + 240);
        return `row ${i}: ${show(x)}\n    against ${show(y)}`;
    }
    return undefined;
}
