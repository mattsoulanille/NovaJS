import type { EncodedEntity } from "nova_ecs/plugins/serializer_plugin";
import type { WireWorldSnapshot } from "nova_ecs/plugins/snapshot_plugin";
import type { Time } from "nova_ecs/plugins/time_plugin";
import type { CoreOptions, CoreStaging, SimulationCore, SimulationCoreFactory } from "./simulation_core.js";
import type { EntityFrame } from "./simulation_frame.js";
import type { InputRecord, SimulationInput } from "./simulation_input.js";

/** What the player reads of it, as all refusals without the full stop. */
const THREW = 'The Rust engine broke down';
/** How many ticks old the answers for a core that throws may be. */
const KEEP_EVERY = 15;
/** Inputs that make, take or change no ship. */
const STEERING: ReadonlySet<SimulationInput['kind']> = new Set([
    'control', 'analogControl', 'setTurretAim', 'setTarget', 'setPlanetTarget', 'autopilot', 'setJumpRoute']);

/** What the host needs of a state to put this peer's ships back. */
interface Kept {
    tick: number;
    time: Time | undefined;
    /** Of the entities that are this peer's. */
    stamps: Map<string, string[]>;
    entities: Map<string, EncodedEntity>;
}

/**
 * Another engine's core as the host has it. A core never throws, by its
 * interface (SimulationCore.refusal). If one does all the same, that is a
 * refusal: the host leaves it once and goes on on the standard core. Without
 * this the error would come out of every step, and out of the very call that
 * is to bring the room back.
 *
 * From then on it is where the last good capture was made (`keep`), and what
 * the host needs for this peer's ships is answered from that: the connection
 * may go before the room is back, and a ship that nobody finds then is lost.
 * The records after that tick are all still to come, as with any refusal. For
 * the rest it is asked, and where it throws again there is nothing.
 *
 * What the host's own listener throws is no fault of the core's, and the core
 * hears nothing of it: it plays on. The error comes out where it does with
 * the standard core, which is where ticks are played.
 */
export class GuardedCore implements SimulationCore {
    private readonly core: SimulationCore;
    readonly staging: CoreStaging;
    readonly systemId: string | undefined;
    readonly systemOrder: string;
    private threw = false;
    /** What it threw so far: each is logged once. */
    private readonly logged = new Set<string>();
    /** What the listener threw first, until it is out. */
    private ofListener?: { error: unknown };
    private lastTick = 0;
    private kept?: Kept;
    /** One of `kept` has died since. */
    private lost = false;
    /** The records after `kept`, by tick. */
    private readonly since = new Map<number, InputRecord[]>();
    /** What the display has by the frames so far. */
    private readonly shown = new Set<string>();

    /** `own`: the ids by which this peer's ships are known, as they are now. */
    constructor(makeCore: SimulationCoreFactory, options: CoreOptions, private readonly own: () => ReadonlySet<string>) {
        const { listener } = options;
        const core = this.core = makeCore({ ...options, listener: {
            wantsEvents: tick => this.heard(() => listener.wantsEvents(tick)) ?? false,
            event: event => this.heard(() => listener.event(event)),
            died: uuids => {
                this.lost ||= uuids.some(uuid => this.kept?.entities.has(uuid));
                this.heard(() => listener.died(uuids));
            },
            checkpoint: (tick, hash) => this.heard(() => listener.checkpoint(tick, hash)),
        } });
        this.staging = this.guardedStaging(core.staging);
        this.systemId = this.asked(() => core.systemId, undefined);
        this.systemOrder = this.asked(() => core.systemOrder, '');
    }

    private noted(e: unknown) {
        this.threw = true;
        const what = String(e);
        if (!this.logged.has(what)) {
            this.logged.add(what);
            console.error('The simulation core threw:', e);
        }
    }

    private heard<Answer>(tell: () => Answer): Answer | undefined {
        try {
            return tell();
        } catch (error) {
            this.ofListener ??= { error };
            return undefined;
        }
    }

    /** Once a call that plays ticks is done, and only then: all is in order
     * behind it. (Not after a frame, which would be lost. An event that comes
     * with one is one of the ticks before, and its error comes with the next.) */
    private throwOfListener() {
        const thrown = this.ofListener;
        this.ofListener = undefined;
        if (thrown) {
            throw thrown.error;
        }
    }

    private asked<Answer>(ask: () => Answer, nothing: Answer): Answer {
        try {
            return ask();
        } catch (e) {
            this.noted(e);
            return nothing;
        }
    }

    /** What the core answers; once it has thrown, what `kept` does. */
    private known<Answer>(ask: () => Answer, from: (kept: Kept) => Answer, nothing: Answer): Answer {
        const answer = this.threw && this.kept ? nothing : this.asked(ask, nothing);
        return this.threw && this.kept ? from(this.kept) : answer;
    }

    private playing<Result>(play: () => Result, not: Result): Result {
        if (this.threw) {
            return not;
        }
        const result = this.asked(play, not);
        this.keep();
        return result;
    }

    /**
     * Captures this peer's ships now and then: every KEEP_EVERY ticks, once one
     * has died or may have come or gone by a record, and `anew` when what was
     * kept lies on a way that was left.
     */
    private keep(anew = false) {
        if (this.threw) {
            return;
        }
        this.asked(() => {
            const { core, kept } = this;
            if (core.refusal !== undefined) {
                return;
            }
            const { tick } = core;
            if (kept && !anew && !this.lost && tick >= kept.tick && tick < kept.tick + KEEP_EVERY && !this.changedBy(tick)) {
                return;
            }
            const stamps: Kept['stamps'] = new Map(), entities: Kept['entities'] = new Map();
            for (const uuid of core.stampedWith(this.own())) {
                const stamped = core.stampsOf(uuid), entity = core.encodedEntity(uuid);
                if (stamped && entity) {
                    stamps.set(uuid, stamped);
                    entities.set(uuid, structuredClone(entity));
                }
            }
            const { time } = core;
            this.kept = { tick, time, stamps, entities };
            this.lost = false;
            for (const at of this.since.keys()) {
                if (at <= tick) {
                    this.since.delete(at);
                }
            }
        }, undefined);
    }

    /** Whether a record of this peer's that was played since `kept`, up to
     * `tick`, does more than steer. */
    private changedBy(tick: number) {
        const own = this.own();
        for (const [at, records] of this.since) {
            if (at <= tick && records.some(({ peerId, inputs }) => peerId !== undefined && own.has(peerId)
                && inputs.some(({ kind }) => !STEERING.has(kind)))) {
                return true;
            }
        }
        return false;
    }

    /** The way that was played after `tick` is left. */
    private leftAt(tick: number) {
        // (If that throws, the old one stays: rather that than nothing.)
        this.keep(this.kept !== undefined && this.kept.tick > tick);
    }

    /** (It is TypeScript's own, which the standard core has too: what it
     * rejects says nothing of the engine.) */
    private guardedStaging(staging: CoreStaging): CoreStaging {
        return {
            baseline: async snapshot => { await staging.baseline(snapshot); },
            records: async records => { await staging.records(records); },
            entities: async (entities, what) => { await staging.entities(entities, what); },
            setString: async effects => { await staging.setString(effects); },
            weapons: async ids => { await staging.weapons(ids); },
            npcs: async (...args) => await staging.npcs(...args),
            // (Every world drops one that cannot be decoded when it comes to it.)
            decodes: entity => this.asked(() => staging.decodes(entity), true),
            offOldClock: (entity, leftAt) => this.asked(() => staging.offOldClock(entity, leftAt), entity),
        };
    }

    get refusal() {
        const refusal = this.asked(() => this.core.refusal, undefined);
        return refusal ?? (this.threw ? THREW : undefined);
    }

    giveUp(reason: string) {
        if (!this.threw) {
            this.asked(() => this.core.giveUp?.(reason), undefined);
        }
    }

    restoreGenesis() {
        this.restore(() => this.core.restoreGenesis());
    }

    restoreBaseline(snapshot: WireWorldSnapshot) {
        this.restore(() => this.core.restoreBaseline(snapshot));
    }

    /** The room anew. If that throws, this peer's ships are as they were before. */
    private restore(restore: () => void) {
        if (this.threw) {
            return;
        }
        this.asked(restore, undefined);
        if (!this.threw) {
            this.since.clear();
            this.keep(true);
        }
    }

    settled(tick: number) {
        if (!this.threw) {
            this.asked(() => this.core.settled(tick), undefined);
        }
    }

    get tick() {
        return this.lastTick = this.known(() => this.core.tick, ({ tick }) => tick, this.lastTick);
    }

    get earliestTick() {
        return this.known(() => this.core.earliestTick, ({ tick }) => tick, this.lastTick);
    }

    getInputs(tick: number) {
        return this.known(() => this.core.getInputs(tick), () => this.since.get(tick), undefined);
    }

    setInputs(tick: number, records: InputRecord[]) {
        this.since.set(tick, records);
        if (!this.threw) {
            this.asked(() => this.core.setInputs(tick, records), undefined);
        }
    }

    futureInputs() {
        return this.known(() => this.core.futureInputs(), ({ tick }) => [...this.since]
            .filter(([at]) => at > tick).sort(([a], [b]) => a - b).map(([, records]) => records), []);
    }

    step() {
        this.playing(() => this.core.step(), undefined);
        this.throwOfListener();
    }

    rollbackTo(tick: number) {
        const went = this.threw ? false : this.asked(() => this.core.rollbackTo(tick), false);
        if (went) {
            this.leftAt(tick);
        }
        this.throwOfListener();
        return went;
    }

    rewindTo(tick: number) {
        const went = this.threw ? false : this.asked(() => this.core.rewindTo(tick), false);
        if (went) {
            for (const at of this.since.keys()) {
                if (at > tick) {
                    this.since.delete(at);
                }
            }
            this.leftAt(tick);
        }
        return went;
    }

    async fastForward(tick: number, yieldEvery?: number) {
        if (this.threw) {
            return;
        }
        try {
            await this.core.fastForward(tick, yieldEvery);
        } catch (e) {
            this.noted(e);
        }
        this.keep();
        this.throwOfListener();
    }

    get time() {
        return this.known(() => this.core.time, ({ time }) => time && { ...time }, undefined);
    }

    get entityCount() {
        return this.asked(() => this.core.entityCount, 0);
    }

    hashes() {
        return this.asked(() => this.core.hashes(),
            { tick: this.lastTick, hash: '', entities: [], resources: [] });
    }

    stampsOf(uuid: string) {
        return this.known(() => this.core.stampsOf(uuid), ({ stamps }) => stamps.get(uuid), undefined);
    }

    stampedWith(peerIds: ReadonlySet<string>) {
        return this.known(() => this.core.stampedWith(peerIds), ({ stamps }) => [...stamps]
            .filter(([, ids]) => ids.some(id => peerIds.has(id))).map(([uuid]) => uuid), []);
    }

    encodedEntity(uuid: string) {
        return this.known(() => this.core.encodedEntity(uuid), ({ entities }) => entities.get(uuid), undefined);
    }

    checkpoints() {
        return this.asked(() => this.core.checkpoints(), []);
    }

    frame(): EntityFrame {
        const nothing: EntityFrame = { added: [], changed: [], removed: [] };
        const frame = this.threw ? nothing : this.asked(() => this.core.frame(), nothing);
        frame.added.forEach(([uuid]) => this.shown.add(uuid));
        frame.removed.forEach(uuid => this.shown.delete(uuid));
        return frame;
    }

    resetFrames() {
        this.shown.clear();
        this.asked(() => this.core.resetFrames(), undefined);
    }

    displayed() {
        return this.asked(() => this.core.displayed(), [...this.shown]);
    }

    close() {
        this.asked(() => this.core.close(), undefined);
        if (this.ofListener) {
            console.error('What a simulation core told was not taken:', this.ofListener.error);
        }
    }
}
