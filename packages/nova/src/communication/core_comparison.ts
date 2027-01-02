import { AsyncLocalStorage } from "node:async_hooks";
import { createHash } from "node:crypto";
import { MockCommunicator } from "nova_ecs/plugins/mock_communicator";
import { EncodedEntity } from "nova_ecs/plugins/serializer_plugin";
import { CommunicatorResource } from "nova_ecs/plugins/multiplayer_plugin";
import { TimeResource } from "nova_ecs/plugins/time_plugin";
import { World } from "nova_ecs/world";
import { Subject } from "rxjs";
import { SimulationGameDataInterface } from "../client/gamedata/simulation_game_data.js";
import { PEER_LOCAL_COMPONENTS } from "../nova_plugin/player/index.js";
import { unwrapRollbackMessage } from "./rollback_protocol.js";
import { SimulationBridgeHost } from "./simulation_bridge_host.js";
import {
    CoreOptions, CoreStaging, SimulationCore, SimulationCoreFactory,
} from "./simulation_core.js";
import { SimulationFrame } from "./simulation_frame.js";
import { InputRecord } from "./simulation_input.js";
import { TypeScriptCore } from "./typescript_core.js";

/**
 * TWO CORES, ONE FEED: the real bridge host is given one recorded sequence of
 * room messages and calls (a HostFeed) once with each simulation core
 * (simulation_core.ts), and what it did (a HostTrace) is compared: the digest
 * after every tick, every event, every frame, every message to the room, and
 * every answer of the core that the host asked for. For tests, in Node: the
 * clock, the random numbers and the uuids are its own while a feed plays, so
 * that a core plays it the same way each time.
 *
 * A feed is recorded from a host in a room that really runs (FeedRecorder):
 * core_comparison_test.ts makes one, and `scripts/late_inputs_fuzz.mjs --cores`
 * takes those of every player of its random rooms.
 *
 * A feed plays as it was recorded: with the time that each staging took, and
 * the host's own random numbers. strayed() says if it did not. (Then a
 * comparison is still one of two cores on the same feed.)
 *
 * What it does not see: whether staging loaded what it should (the data are
 * there already), and whether fastForward let other work in.
 */
export interface HostFeed {
    /** When the host was made, by the recording's clock. */
    start: number;
    /** This peer, and the room, as it was made. */
    uuid: string | undefined;
    connected: boolean;
    direct: boolean;
    /** What a timer of 0 ms took there. */
    zeroTimerMs: number;
    entries: FeedEntry[];
    /** The request ids of its joinRequests, in order: the room's replies name
     * them, and the host that plays the feed has others. */
    requests: string[];
    /** What it sent, in order (sentRow). */
    sent: { at: number, message: string }[];
    /** Each call on its core's staging, in order, and when it was done, if it
     * ever was. Missing if the core wasn't given to FeedRecorder.core. */
    staged?: { method: string, done?: number, failed?: string }[];
}

/**
 * `resolved`: how many of the calls before it had their promise resolved by
 * then. It may be what the client waited for to make this one.
 * `together`: it came right after the one before it, with no await between
 * (messages that a link gave at once): the host could do nothing meanwhile.
 */
export type FeedEntry = {
    at: number, uuid: string | undefined, resolved?: number, together?: true,
} & (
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
    'spawnNpcsAcrossSystem', 'rewind', 'resync', 'joinRoom', 'resetSync',
    // (To be asked moves the lead of its clock, RoomClock.pacing.)
    'status',
]);

/** Where a host's own random numbers come from, in all that it does: two
 * players of a room share a clock, and one's must not depend on the other. */
const hostRandom = new AsyncLocalStorage<() => number>();

function randomStream(seed: number): () => number {
    let state = seed >>> 0;
    return () => {
        state = (state + 0x6D2B79F5) >>> 0;
        let t = state;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

const HOST_SEED = 11;

/**
 * `value` as JSON, whatever order its keys were made in.
 *
 * WHICH ORDERS ARE NOT COMPARED, here or where a trace is made of it, and why
 * nothing goes by them:
 *  - The keys of an object. They are read by name everywhere, and the wire
 *    writes them in the order of its schema.
 *  - The `components` of an entity. Whoever takes them in sets each by itself,
 *    and the digest sorts them. The host too finds them by name.
 *  - In a frame which entities changed, which components of one, and what is
 *    removed: the display does each by itself, by uuid and name. (Not so
 *    `added`: it makes the entities in that order, which is compared.)
 *  - The uuids of stampedWith and of displayed(): in any order by the interface.
 *    The host sorts the ships that it makes records of, and makes a set of the others.
 * Every other list is compared as it stands: a map's entries too (the wire has
 * them as a list), the records of a tick, the events, and a frame's shots.
 */
export function canonical(value: unknown): string {
    return JSON.stringify(value, (key, inner: unknown) => {
        if (key === 'components' && Array.isArray(inner)) {
            return byName(inner as [string, ...unknown[]][]);
        }
        if (typeof inner === 'number') {
            // (JSON has none of these.)
            return Object.is(inner, -0) ? '-0' : Number.isFinite(inner) ? inner : String(inner);
        }
        return typeof inner === 'object' && inner !== null && !Array.isArray(inner)
            ? Object.fromEntries(Object.entries(inner)
                .sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)) : inner;
    }) ?? 'undefined';
}

/** Rows by the name they begin with, where their order says nothing (canonical). */
function byName<Row extends readonly [string, ...unknown[]]>(rows: readonly Row[]): Row[] {
    return [...rows].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
}

function digest(value: unknown): string {
    return createHash('sha1').update(canonical(value)).digest('hex').slice(0, 16);
}

/** A message to the room as two hosts can be compared by it: a joinRequest by
 * its number among them, a dump without its states (the row `checkpoints`). */
function sentRow(message: unknown, requests: string[]): unknown {
    const id = joinRequestId(message);
    if (id !== undefined) {
        if (!requests.includes(id)) {
            requests.push(id);
        }
        const { rollback } = message as { rollback: object };
        return { rollback: { ...rollback, request: requests.indexOf(id) } };
    }
    const rollback = unwrapRollbackMessage(message);
    return rollback?.kind === 'desyncDump'
        ? ['desyncDump', rollback.dump.tick, rollback.dump.desyncTick] : message;
}

/** How many ticks lie between two looks at the wire form of all entities. */
const WIRE_FORMS_EVERY = 20;

const STAGING_CALLS = ['baseline', 'records', 'entities', 'setString', 'weapons',
    'npcs'] as const;

/** `core`, whose staging calls go to `call` with what does them. */
function withStaging(core: SimulationCore, call: (method: string,
    act: () => Promise<unknown>) => Promise<unknown>,
    answered: (method: string, result: unknown) => void = () => { }): SimulationCore {
    const inner = core.staging;
    const staging = Object.fromEntries(STAGING_CALLS.map(method => [method,
        (...args: unknown[]) => call(method, () => (inner[method] as
            (...args: unknown[]) => Promise<unknown>).apply(inner, args))]));
    for (const method of ['offOldClock', 'decodes'] as const) {
        staging[method] = (...args: unknown[]) => {
            const result = (inner[method] as (...args: unknown[]) => unknown)
                .apply(inner, args);
            answered(method, result);
            return result as never;
        };
    }
    return new Proxy(core, {
        get(target, property) {
            if (property === 'staging') {
                return staging;
            }
            const value: unknown = Reflect.get(target, property, target);
            return typeof value === 'function'
                ? (...args: unknown[]): unknown => Reflect.apply(value, target, args) : value;
        },
    });
}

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

    constructor(private readonly communicator: Pick<MockCommunicator,
        'uuid' | 'messages' | 'connected' | 'sendMessage'>,
        direct?: Subject<{ source: string, bytes: Uint8Array }>, zeroTimerMs = 0) {
        this.feed = {
            start: performance.now(), uuid: communicator.uuid,
            connected: communicator.connected.value,
            direct: direct !== undefined, zeroTimerMs, entries: [], requests: [], sent: [],
        };
        const random = randomStream(HOST_SEED);
        for (const subject of [communicator.messages, communicator.connected,
            ...direct ? [direct] : []] as Subject<unknown>[]) {
            const next = subject.next.bind(subject);
            subject.next = value => hostRandom.run(random, next, value);
        }
        this.run = act => hostRandom.run(random, act);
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
            this.feed.sent.push({ at: performance.now(),
                message: canonical(sentRow(message, this.feed.requests)) });
            // (What the room makes of it is not the host's doing.)
            hostRandom.exit(() => send.call(communicator, message, destination));
        };
    }

    private readonly run: <Result>(act: () => Result) => Result;

    /** `core`, the host's, with the time that its staging takes recorded. */
    core(core: SimulationCore): SimulationCore {
        const staged = this.feed.staged = [] as NonNullable<HostFeed['staged']>;
        return withStaging(core, async (method, act) => {
            const call: typeof staged[number] = { method };
            staged.push(call);
            try {
                return await act();
            } catch (error) {
                call.failed = String(error);
                throw error;
            } finally {
                call.done = performance.now();
            }
        });
    }

    private add(entry: { kind: 'message', source: string, message: unknown }
        | { kind: 'connected', connected: boolean }
        | { kind: 'direct', source: string, bytes: Uint8Array }
        | { kind: 'call', method: string, args: unknown[] }) {
        this.feed.entries.push({ at: performance.now(),
            uuid: this.communicator.uuid, resolved: this.resolved,
            ...this.sameTurn ? { together: true } : {}, ...entry });
        if (!this.sameTurn) {
            this.sameTurn = true;
            queueMicrotask(() => { this.sameTurn = false; });
        }
    }

    private sameTurn = false;

    private resolved = 0;

    /** `host`, with every call on it recorded (not those it makes itself). */
    watch<Host extends SimulationBridgeHost>(host: Host): Host {
        return new Proxy(host, {
            get: (target, property) => {
                const value: unknown = Reflect.get(target, property, target);
                // (A spec's spy is set on the host itself, and wants to be found.)
                if (typeof value !== 'function' || Object.hasOwn(target, property)) {
                    return value;
                }
                return (...args: unknown[]): unknown => {
                    if (RECORDED_CALLS.has(String(property))) {
                        this.add({ kind: 'call', method: String(property),
                            args: structuredClone(args) });
                    }
                    const result = this.run((): unknown =>
                        Reflect.apply(value, target, args));
                    if (RECORDED_CALLS.has(String(property)) && result instanceof Promise) {
                        const count = () => { this.resolved++; };
                        result.then(count, count);
                    }
                    return result;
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
    private readonly own: () => number;

    constructor(public now: number, seed = 1, private readonly zeroTimerMs = 0) {
        this.own = randomStream(seed);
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
        return (hostRandom.getStore() ?? this.own)();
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
            const wait = Math.max(every ? 1 : 0, Number(ms) || (every ? 0 : this.zeroTimerMs));
            const fire = AsyncLocalStorage.bind(() => {
                if (handle.cancelled) {
                    return;
                }
                if (every) {
                    this.at(this.now + wait, fire);
                }
                fn(...args);
            });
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
 * promise's when it is there), and whose other properties call `read`. */
function tapped(core: SimulationCore,
    before: Record<string, (args: unknown[]) => void>,
    after: Record<string, (result: unknown, args: unknown[]) => void>,
    read: Record<string, (value: unknown) => void> = {}): SimulationCore {
    return new Proxy(core, {
        get(target, property) {
            const value: unknown = Reflect.get(target, property, target);
            const name = String(property);
            if (typeof value !== 'function') {
                read[name]?.(value);
                return value;
            }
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

/** The core, and a row for all that it says, does and answers. */
function watchCore(make: (options: CoreOptions) => SimulationCore, options: CoreOptions,
    row: (what: string, value: unknown) => void, unwanted: () => void, emitted: () => void,
    { tickHashes, states, staged, clock }: { tickHashes: boolean, states: boolean,
        staged: HostFeed['staged'], clock: VirtualClock }): SimulationCore {
    const { listener } = options;
    const contract = (what: string) => row('CONTRACT', what);
    const made = make({
        ...options,
        listener: {
            wantsEvents: tick => {
                const wanted = listener.wantsEvents(tick);
                if (!wanted) {
                    unwanted();
                }
                return wanted;
            },
            event: event => {
                // (Not a row: a core may give it at any time until frame().
                // Those of the host's frames are.)
                emitted();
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
    // Staging takes as long as it took the recorded host.
    let calls = 0;
    const core = withStaging(made, async (method, act) => {
        const plan = staged?.[calls++];
        const done = act().then(result => () => result,
            (error: unknown) => () => { throw error; });
        if (staged && plan?.method !== method) {
            row('strayed', `staging.${method} for ${plan?.method}`);
        } else if (plan && (plan.done === undefined || plan.done > clock.now)) {
            // (Never, if the recording ended first.)
            await new Promise<void>(resolve => {
                if (plan.done !== undefined) {
                    clock.at(plan.done, resolve);
                }
            });
        }
        const result = (await done)();
        if (plan?.failed !== undefined) {
            throw new Error(plan.failed);
        }
        row('staged', [method, digest(result)]);
        return result;
    }, row);

    const hashes = () => {
        const { hash, ...parts } = core.hashes();
        return [hash, digest(parts)];
    };
    const wire = (uuid: string) => {
        const entity = core.encodedEntity(uuid);
        return entity && { ...entity,
            // (An engine may lack those, simulation_core.ts.)
            components: entity.components.filter(([name]) => !PEER_LOCAL_COMPONENTS.has(name)) };
    };
    const play = (what: string) => (result: unknown, args: unknown[]) => {
        row(what, [what === 'step' ? undefined : args[0], result,
            core.tick, core.earliestTick, core.refusal,
            tickHashes ? hashes() : undefined]);
        // Every entity, not only those that the host asks for: a digest leaves
        // out what a record of the ship would be without. (A digest for each
        // component, so that a difference says which.)
        if (tickHashes && core.refusal === undefined && core.tick % WIRE_FORMS_EVERY === 0) {
            row('wire forms', [core.tick, core.hashes().entities.map(([uuid]) => {
                const entity = wire(uuid);
                return [uuid, entity && { ...entity, components: entity.components
                    .map(([name, state]) => [name, digest(state)] as [string, string]) }];
            })]);
        }
    };
    const inputs = new Map<number, unknown>();
    /** The records that each tick was played with. After a refusal in a rollback:
     * on the way that was left. */
    const played = new Map<number, InputRecord[]>();
    let stoodAt = core.tick;
    const plays = (what: string) => (result: unknown, args: unknown[]) => {
        const from = what === 'rollbackTo' ? args[0] as number : stoodAt;
        for (let tick = from + 1; tick <= core.tick && (what !== 'rollbackTo' || result); tick++) {
            played.set(tick, [...inputs.get(tick) as InputRecord[] | undefined ?? []]);
        }
        play(what)(result, args);
    };
    const stands = () => { stoodAt = core.tick; };
    const restored = () => {
        inputs.clear();
        played.clear();
        row('restored', [core.tick, core.earliestTick, core.entityCount, core.refusal, hashes()]);
    };
    row('core', [core.systemId, core.systemOrder, core.tick]);
    return tapped(holdToSettled(core, contract), {
        setInputs: ([tick, records]) => { inputs.set(tick as number, records); },
        step: stands, fastForward: stands,
    }, {
        step: plays('step'), rollbackTo: plays('rollbackTo'), fastForward: plays('fastForward'),
        rewindTo: (result, args) => {
            for (const tick of result ? inputs.keys() : []) {
                if (tick > (args[0] as number)) {
                    inputs.delete(tick);
                    played.delete(tick);
                }
            }
            play('rewindTo')(result, args);
        },
        restoreGenesis: restored, restoreBaseline: restored,
        getInputs: (result, [tick]) => {
            row('getInputs', [tick, (result as unknown[] | undefined)?.length]);
            if (result !== undefined && result !== inputs.get(tick as number)) {
                contract(`getInputs(${String(tick)}) is not the array that was set`);
            }
        },
        stampsOf: (result, [uuid]) => row('stampsOf', [uuid, result]),
        futureInputs: result => {
            const lists = result as InputRecord[][];
            row('futureInputs', lists);
            const later = [...inputs].filter(([tick]) => tick > core.tick)
                .sort(([a], [b]) => a - b);
            // (Before them, of a core that has refused, those records that the state
            // it hands over has not seen: SimulationCore.refusal. One that it has
            // seen would be done twice.)
            const ahead = core.refusal === undefined ? 0 : Math.max(0, lists.length - later.length);
            const had = [...played.values()].flat();
            const unseen = new Set([...inputs].filter(([tick]) => tick <= core.tick).flatMap(([, records]) => records as InputRecord[])
                .filter(record => !had.some(one => one === record
                    || record.seq !== undefined && one.peerId === record.peerId && one.seq === record.seq)));
            if (lists.length !== ahead + later.length
                || lists.slice(ahead).some((list, i) => list !== later[i]![1])
                || lists.slice(0, ahead).some(list => list.some(record => !unseen.has(record)))) {
                contract('futureInputs() are not the arrays that were set');
            }
        },
        stampedWith: (result, [ids]) => row('stampedWith',
            [[...ids as Set<string>], [...result as string[]].sort()]),
        encodedEntity: (_result, [uuid]) => row('encodedEntity', [uuid, wire(uuid as string)]),
        checkpoints: result => {
            if (states) {
                row('checkpoints', (result as ReturnType<SimulationCore['checkpoints']>)
                    .map(({ tick, entityCount, encode }) =>
                        [tick, entityCount, digest(encode())]));
            }
        },
        frame: () => row('displayed', core.displayed().sort()),
    }, {
        time: time => row('time', time),
        entityCount: count => row('entityCount', count),
    });
}

export interface PlayOptions {
    /** A fresh world of the feed's system, as the feed's host had. */
    makeWorld(): Promise<World>;
    gameData: SimulationGameDataInterface;
    /** The core, made on a second such world, its own; the TypeScript one if
     * omitted. */
    makeCore?(world: World, options: CoreOptions): SimulationCore;
    /** Or this, for an engine that takes its time to load the room of `world`. */
    prepareCore?(world: World): Promise<SimulationCoreFactory>;
    /** The digest after every tick, not only at checkpoints. On if omitted. */
    tickHashes?: boolean;
    /** False for an engine that has no checkpoint states to give
     * (SimulationCore.checkpoints): they are left out. Give it to both. */
    states?: boolean;
}

/** Gives `feed` to a new host with that core. */
export async function playFeed(feed: HostFeed,
    { makeWorld, gameData, makeCore, prepareCore, tickHashes = true, states = true }: PlayOptions): Promise<HostTrace> {
    const rows: TraceRow[] = [];
    const counts: Record<string, number> = {};
    const world = await makeWorld(), own = await makeWorld();
    const communicator = new MockCommunicator(feed.uuid);
    communicator.connected.next(feed.connected);
    world.resources.set(CommunicatorResource, communicator);
    own.resources.set(CommunicatorResource, communicator);
    const prepared = await prepareCore?.(own);
    const clock = new VirtualClock(feed.start, 1, feed.zeroTimerMs);
    const restore = await clock.install();
    const random = randomStream(HOST_SEED);
    const savedConsole = { log: console.log, warn: console.warn, error: console.error };
    let core: SimulationCore | undefined;
    let refusedAt: { hostFrame: number | undefined } | undefined;
    try {
        console.log = console.warn = console.error = () => { };
        const direct = new Subject<{ source: string, bytes: Uint8Array }>();
        const row = (what: string, value: unknown) => {
            counts[what] = (counts[what] ?? 0) + 1;
            rows.push({ at: clock.now, tick: core?.tick ?? 0, what,
                value: typeof value === 'string' ? value
                    : canonical(value) });
            if (core?.refusal !== undefined) {
                refusedAt ??= { hostFrame: world.resources.get(TimeResource)?.frame };
            }
        };
        const requests: string[] = [];
        communicator.sendMessage = message => {
            row('sent', canonical(sentRow(message, requests)));
        };
        const factory = makeCore ?? ((its, options) =>
            new TypeScriptCore(its, gameData, options));
        const count = (what: string) => () => { counts[what] = (counts[what] ?? 0) + 1; };
        const host = new SimulationBridgeHost(world, gameData, {
            makeCore: options => core = watchCore(
                inner => prepared?.(inner) ?? factory(own, inner), options, row, count('unwanted'), count('emitted'),
                { tickHashes, states, staged: feed.staged, clock }),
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
                removed: [...rest.removed].sort(),
                changed: byName(rest.changed).map(([uuid, delta]) => [uuid, {
                    ...delta, changed: byName(delta.changed),
                    removed: [...delta.removed].sort() }]),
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
                            result.then(value =>
                                row('resolved', [entry.method, value]), failed)
                                .finally(() => { resolved++; });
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
        let resolved = 0;
        let done = 0;
        for (const [i, entry] of feed.entries.entries()) {
            if (entry.together && i > 0) {
                continue;
            }
            // Not before the entries ahead of it, nor before the calls that
            // had resolved have: a timer of the same moment may do that.
            let tries = 0;
            const attempt = () => {
                if ((i > done || resolved < (entry.resolved ?? 0)) && tries++ < 100) {
                    clock.at(clock.now, attempt);
                    return;
                }
                let next = i;
                do {
                    hostRandom.run(random, perform, feed.entries[next++]!);
                } while (feed.entries[next]?.together);
                done = next;
            };
            clock.at(entry.at, attempt);
        }
        await clock.run((feed.entries.at(-1)?.at ?? feed.start) + 1);
        const { rollbackEvents, desyncCount, joined } = host.status();
        row('status', { rollbackEvents, desyncCount, joined });
        row('hashes', host.entityHashes());
        // (After a refusal the standard core does, for this one.)
        if ((refusedAt ?? { hostFrame: world.resources.get(TimeResource)?.frame }).hostFrame) {
            row('CONTRACT', 'the core has played on the world of the host');
        }
        for (const [event, n] of Object.entries(rollbackEvents ?? {})) {
            counts[`host:${event}`] = n;
        }
        return { rows, counts };
    } finally {
        Object.assign(console, savedConsole);
        restore();
        core?.close();
    }
}

/** The first message that `trace` has otherwise than the host that `feed` was
 * recorded from; undefined if it played as that did. (Dumps are left out: a
 * request for one may have been added to the feed.) */
export function strayed(feed: HostFeed, trace: HostTrace): string | undefined {
    // (A host that its client has left may go on trying to join.)
    const end = feed.entries.at(-1)?.at ?? feed.start;
    const live = feed.sent.filter(({ at, message }) =>
        at <= end && !message.startsWith('["desyncDump"')).map(({ message }) => message);
    const played = trace.rows.filter(({ what, value }) =>
        what === 'sent' && !value.startsWith('["desyncDump"'));
    const at = live.findIndex((message, i) => played[i]?.value !== message);
    const i = at < 0 && played.length > live.length ? live.length : at;
    if (i < 0) {
        return undefined;
    }
    const show = apart(live[i], played[i]?.value);
    return `message ${i} of ${live.length}: ${show(live[i])}\n    played: `
        + show(played[i]?.value);
}

/** What shows two texts from a little before where they part. */
function apart(a?: string, b?: string) {
    const at = a !== undefined && b !== undefined
        ? Math.max(0, [...a].findIndex((char, i) => char !== b[i]) - 60) : 0;
    return (text?: string) => text?.slice(at, at + 240) ?? 'nothing more';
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
        const value = apart(x?.value, y?.value);
        const show = (row?: TraceRow) => row === undefined ? 'nothing more'
            : `${row.what} at tick ${row.tick} (${row.at.toFixed(1)} ms) ${value(row.value)}`;
        return `row ${i}: ${show(x)}\n    against ${show(y)}`;
    }
    return undefined;
}
