import type { EncodedEntity } from 'nova_ecs/plugins/serializer_plugin';
import { CommunicatorResource } from 'nova_ecs/plugins/multiplayer_plugin';
import { toJsonSafe, type WireWorldSnapshot } from 'nova_ecs/plugins/snapshot_plugin';
import type { World } from 'nova_ecs/world';
import type { SimulationHashes } from '../communication/simulation_bridge_api.js';
import type { CoreStaging, SimulationCore, SimulationCoreFactory } from '../communication/simulation_core.js';
import type { InputRecord } from '../communication/simulation_input.js';
import { TypeScriptCore } from '../communication/typescript_core.js';
import { SimulationGameDataResource } from '../nova_plugin/core/index.js';
import { PEER_LOCAL_COMPONENTS } from '../nova_plugin/player/index.js';
import { RustCore, RustEngine, rustCoreFactory } from './rust_core.js';

/**
 * Both engines at once: the player sees Rust's, and TypeScript plays the same
 * records beside it. At the first checkpoint whose hashes differ the core
 * refuses (SimulationCore.refusal), as Rust alone does for what it can't play,
 * and `onDifference` has what is needed to find out why.
 *
 * Compared are the checkpoints that the cores tell of, those that a rollback
 * plays again too, the state where a room begins and where a fast forward ends,
 * which tells of none on its way, and after every call where each is and how far
 * back it can go. What the display is shown is not compared, nor are events:
 * core_comparison.ts does that, for tests.
 */
export interface CoreDifference {
    /** The first checkpoint at which they differed. */
    tick: number;
    /** What to call the file. */
    fileName: string;
    /** A JSON text (DifferenceReport) that rust/ts_harness/replay_difference.mjs plays again. */
    report: string;
}

const PLAYED_OTHERWISE = 'The Rust engine did not play this as the standard engine does';
/** (So that nobody looks for it in Rust.) */
const BESIDE_THREW = 'The standard engine, which plays beside the Rust engine here, broke down';

/** What was done with the cores since the beginning of the report, in order. */
export type HistoryEntry =
    /** The records of a tick were set, or set anew. */
    | ['records', tick: number, records: InputRecord[]]
    | ['step', times: number]
    | ['rollbackTo' | 'rewindTo' | 'fastForward', tick: number]
    | ['settled', tick: number];

export interface DifferenceReport {
    format: 1;
    systemId: string | undefined;
    dataId: string;
    capacity: number;
    /** The room was made with this text (room_text.ts), and then, if there is
     * one, `baseline` was restored: the server's, or a state that both came to
     * later (ComparingCore.partHistory). */
    room: string;
    baseline?: WireWorldSnapshot;
    /** HistoryEntry[], through toJsonSafe. */
    history: unknown;
    /** Only if the history does not go PART_TICKS back: why. */
    shortened?: string;
    /** The checkpoint, or the end of a fast forward, and what each had there. */
    tick: number;
    hash: { rust: string | undefined, typescript: string | undefined };
    /** The parts of both, where the cores were when it was noticed, and which of them differ. */
    now: { rust: SimulationHashes, typescript: SimulationHashes, differs: string[] };
}

/**
 * As rustCoreFactory. `makeWorld` makes another world of the same system, on
 * the same game data, for TypeScript to play on: the host's own stays as it is.
 * `onDifference` is called once at most, from within a call that plays ticks:
 * it only takes note.
 */
export async function comparingCoreFactory(engine: RustEngine, world: World,
    makeWorld: () => Promise<World>,
    onDifference: (difference: CoreDifference) => void): Promise<SimulationCoreFactory> {
    const beside = await makeWorld();
    const gameData = beside.resources.get(SimulationGameDataResource);
    if (beside === world || gameData !== world.resources.get(SimulationGameDataResource)) {
        throw new Error('The world to compare with needs the same game data, and to be another one');
    }
    // (Who this peer is: SetControlledShipSystem asks. The rest is the host's.)
    beside.resources.set(CommunicatorResource, world.resources.get(CommunicatorResource)!);
    const makeRust = await rustCoreFactory(engine, world);
    return options => {
        const toCompare: { rust: Checkpoint[], typescript: Checkpoint[] } = { rust: [], typescript: [] };
        const rust = makeRust({ ...options, listener: {
            wantsEvents: tick => options.listener.wantsEvents(tick),
            event: event => options.listener.event(event),
            died: uuids => options.listener.died(uuids),
            checkpoint: (tick, hash) => {
                toCompare.rust.push([tick, hash]);
                options.listener.checkpoint(tick, hash);
            },
        } });
        const typescript = new TypeScriptCore(beside, gameData!, { ...options, listener: {
            wantsEvents: () => false,
            event: () => { },
            died: () => { },
            checkpoint: (tick, hash) => { toCompare.typescript.push([tick, hash]); },
        } });
        return new ComparingCore(engine.dataId, rust, typescript, toCompare, options.capacity, onDifference);
    };
}

type Checkpoint = [tick: number, hash: string];

/** Stages for both worlds: each has caches of its own (WeaponEntries), and an
 * entry that nobody staged is not the same one. */
class StagingForBoth implements CoreStaging {
    constructor(private readonly host: CoreStaging, private readonly beside: CoreStaging) { }

    private async both(stage: (staging: CoreStaging) => Promise<void>) {
        await Promise.all([stage(this.host), stage(this.beside)]);
    }

    baseline(...args: Parameters<CoreStaging['baseline']>) {
        return this.both(staging => staging.baseline(...args));
    }

    records(...args: Parameters<CoreStaging['records']>) {
        return this.both(staging => staging.records(...args));
    }

    entities(...args: Parameters<CoreStaging['entities']>) {
        return this.both(staging => staging.entities(...args));
    }

    setString(...args: Parameters<CoreStaging['setString']>) {
        return this.both(staging => staging.setString(...args));
    }

    weapons(...args: Parameters<CoreStaging['weapons']>) {
        return this.both(staging => staging.weapons(...args));
    }

    /** (Made once: they are made at random.) */
    async npcs(...args: Parameters<CoreStaging['npcs']>) {
        const npcs = await this.host.npcs(...args);
        await this.beside.entities(npcs, 'an NPC');
        return npcs;
    }

    offOldClock(...args: Parameters<CoreStaging['offOldClock']>) {
        return this.host.offOldClock(...args);
    }

    decodes(...args: Parameters<CoreStaging['decodes']>) {
        return this.host.decodes(...args);
    }
}

/**
 * How long a part of the history is, in ticks. A report has the last one or two
 * parts: all that is kept, or it would grow by megabytes a minute as long as
 * the room is played.
 */
export const PART_TICKS = 1800;
/** And at most how much of it is noted, where much is played without getting on:
 * a room that goes back again and again. */
export const PART_ENTRIES = 20_000;

/** What was played from a state on. */
interface Part {
    /** Its tick. */
    from: number;
    /** That state; none: the room's genesis. */
    baseline?: WireWorldSnapshot;
    history: HistoryEntry[];
    /** How long `history` was to begin with. */
    given: number;
    /** It was begun at this tick for the entries' sake: what was played before
     * is not in it. */
    cutAt?: number;
}

/** The records of each tick after `tick`, as they are once `history` was done. */
function recordsAfter(tick: number, history: readonly HistoryEntry[]): HistoryEntry[] {
    const records = new Map<number, InputRecord[]>();
    for (const [what, at, list] of history) {
        if (what === 'records' && at > tick) {
            records.set(at, list);
        } else if (what === 'rewindTo') {
            for (const later of records.keys()) {
                if (later > at) {
                    records.delete(later);
                }
            }
        }
    }
    return [...records].sort(([a], [b]) => a - b).map(([at, list]) => ['records', at, list]);
}

class ComparingCore implements SimulationCore {
    /** Its own reason; else Rust's (get refusal). */
    private differs?: string;
    /** TypeScript's threw, and Rust plays alone until the host leaves this one. */
    private besideThrew?: string;
    /** Counts the rooms, as RustCore's own does. */
    private loads = 0;
    /** Nothing is compared any more: Rust may be playing another room. */
    private closed = false;
    /** The last two at most, the older one first: it goes on through both. */
    private parts: Part[];
    readonly staging: CoreStaging;

    constructor(private readonly dataId: string, private readonly rust: RustCore,
        private readonly typescript: TypeScriptCore,
        private readonly told: { rust: Checkpoint[], typescript: Checkpoint[] },
        private readonly capacity: number,
        private readonly onDifference: (difference: CoreDifference) => void) {
        this.staging = new StagingForBoth(rust.staging, typescript.staging);
        this.parts = [{ from: typescript.tick, history: [], given: 0 }];
        this.beside(() => this.compareState());
    }

    get refusal() { return this.differs ?? this.besideThrew ?? this.rust.refusal; }
    get systemId() { return this.rust.systemId; }
    get systemOrder() { return this.rust.systemOrder; }

    // ----------------------------------------------------------- comparing

    /** What TypeScript's does and is compared with. It may throw, where Rust's
     * may not: that is told as what it is, and Rust's answers go on. */
    private beside(act: () => void) {
        if (this.closed) {
            return;
        }
        try {
            act();
        } catch (e) {
            console.error('The standard engine threw beside the Rust engine:', e);
            this.besideThrew ??= BESIDE_THREW;
        }
    }

    /** `act` with Rust and then with TypeScript, which are where the other is
     * before and after it. False if that is not so any more. */
    private both(entry: HistoryEntry, act: (core: SimulationCore) => unknown): boolean {
        if (this.refusal !== undefined) {
            return false;
        }
        this.note(entry);
        act(this.rust);
        if (this.refusal !== undefined) {
            return false;
        }
        this.beside(() => {
            act(this.typescript);
            this.compareTold();
            this.compareReach();
            this.partHistory();
        });
        return this.refusal === undefined;
    }

    private note(entry: HistoryEntry) {
        for (const { history } of this.parts) {
            const last = history.at(-1);
            if (entry[0] === 'step' && last?.[0] === 'step') {
                last[1]++;
            } else {
                // (Of its own: a `step` is counted on.)
                history.push([...entry]);
            }
        }
    }

    /**
     * Begins another part of the history when the last one is long enough, and
     * drops all but these two. It begins at a checkpoint at which both were
     * alike and which nothing goes back before any more: the ring begins there
     * or later. From there to the present it has the records as they are now,
     * and not the way that was played, which the part before has.
     *
     * If there is too much in the last one before such a checkpoint is there,
     * the next begins where that one did.
     */
    private partHistory() {
        const { tick, earliestTick } = this.typescript, last = this.parts.at(-1)!;
        const long = tick >= last.from + PART_TICKS, full = last.history.length - last.given >= PART_ENTRIES;
        if (this.refusal !== undefined || !long && !full) {
            return;
        }
        const state = this.typescript.checkpoints().filter(({ tick }) =>
            tick > last.from && tick <= earliestTick).at(-1);
        if (!state && !full) {
            return;
        }
        const from = state?.tick ?? last.from, baseline = state?.encode() ?? last.baseline;
        if (state) {
            // As the server's are: no engine is given a mark that the peer makes itself.
            for (const entity of baseline!.entities) {
                entity.components = entity.components.filter(([name]) => !PEER_LOCAL_COMPONENTS.has(name));
            }
        }
        const history: HistoryEntry[] = [...recordsAfter(from, last.history), ['step', tick - from]];
        this.parts = [last, { from, ...(baseline ? { baseline } : {}), history, given: history.length,
            ...(long ? {} : { cutAt: tick }) }];
    }

    /** The checkpoints that each has told of since the last time. */
    private compareTold() {
        const { rust, typescript } = this.told;
        for (let i = 0; i < Math.max(rust.length, typescript.length); i++) {
            const r = rust[i], t = typescript[i];
            if (r?.[0] !== t?.[0] || r?.[1] !== t?.[1]) {
                this.found((t ?? r)![0], r?.[1], t?.[1]);
                break;
            }
        }
        rust.length = typescript.length = 0;
    }

    /** What each is at, where no checkpoint tells. */
    private compareState() {
        if (this.refusal !== undefined) {
            return;
        }
        const rust = this.rust.hashes().hash, typescript = this.typescript.hashes().hash;
        if (rust !== typescript) {
            this.found(this.typescript.tick, rust, typescript);
        }
        this.compareReach();
    }

    /** The host asks Rust alone where it is and how far back it can go. */
    private compareReach() {
        const { rust, typescript } = this;
        if (this.refusal === undefined
            && (rust.tick !== typescript.tick || rust.earliestTick !== typescript.earliestTick)) {
            this.foundOtherwise(`Rust is at ${rust.tick} and goes back to ${rust.earliestTick}, `
                + `TypeScript is at ${typescript.tick} and goes back to ${typescript.earliestTick}`);
        }
    }

    /** They differ in something else than a digest. */
    private foundOtherwise(how: string) {
        console.error(`The engines differ: ${how}`);
        this.found(this.typescript.tick, this.rust.hashes().hash, this.typescript.hashes().hash);
    }

    /** As `both`, for what says whether it went back. */
    private bothGo(entry: HistoryEntry, go: (core: SimulationCore) => boolean): boolean {
        const went: boolean[] = [];
        if (!this.both(entry, core => { went.push(go(core)); })) {
            return false;
        }
        const [rust, typescript] = went;
        if (rust !== typescript) {
            this.foundOtherwise(`${entry[0]} ${entry[1]} is ${rust} of Rust and ${typescript} of TypeScript`);
            return false;
        }
        return rust!;
    }

    private found(tick: number, rust: string | undefined, typescript: string | undefined) {
        this.differs = PLAYED_OTHERWISE;
        const now = { rust: this.rust.hashes(), typescript: this.typescript.hashes() };
        const parts = ({ entities, resources }: SimulationHashes) => new Map([...entities, ...resources]);
        const r = parts(now.rust), t = parts(now.typescript);
        const differs = [...new Set([...r.keys(), ...t.keys()])].filter(name => r.get(name) !== t.get(name));
        console.error(`The engines differ at tick ${tick}: Rust ${rust}, TypeScript ${typescript}; `
            + `at tick ${this.typescript.tick} in ${differs.slice(0, 20).join(', ') || 'nothing'}`);
        const [{ baseline, history, from, cutAt }] = this.parts as [Part];
        const shortened = cutAt !== undefined && this.typescript.tick < from + PART_TICKS;
        const report: DifferenceReport = {
            format: 1, systemId: this.systemId, dataId: this.dataId, capacity: this.capacity,
            room: this.rust.genesisText,
            ...(baseline ? { baseline } : {}),
            history: toJsonSafe(history),
            ...(shortened ? { shortened: `So much was played without getting on that the way to tick ${cutAt} is left out: `
                + `the history plays to there straight from tick ${from}, with the records as they were then` } : {}),
            tick, hash: { rust, typescript }, now: { ...now, differs },
        };
        this.onDifference({
            tick,
            fileName: `rust_differs_${(this.systemId ?? 'room').replace(/\W+/g, '_')}_${tick}.json`,
            report: JSON.stringify(report),
        });
    }

    // -------------------------------------------------------------- the room

    /** `restore` with both, and what was is forgotten. */
    private load(baseline: WireWorldSnapshot | undefined, restore: (core: SimulationCore) => void) {
        if (this.refusal !== undefined) {
            return;
        }
        this.loads++;
        this.parts = [{ from: 0, ...(baseline ? { baseline } : {}), history: [], given: 0 }];
        restore(this.rust);
        if (this.refusal === undefined) {
            this.beside(() => {
                restore(this.typescript);
                this.parts[0]!.from = this.typescript.tick;
                this.compareState();
            });
        }
    }

    restoreGenesis() {
        this.load(undefined, core => core.restoreGenesis());
    }

    restoreBaseline(snapshot: WireWorldSnapshot) {
        this.load(snapshot, core => core.restoreBaseline(snapshot));
    }

    settled(tick: number) {
        if (this.refusal !== undefined) {
            return;
        }
        const { forgotten } = this.rust;
        this.rust.settled(tick);
        this.beside(() => this.typescript.settled());
        // (The host says so after every batch of ticks, and Rust seldom does anything.)
        if (this.rust.forgotten !== forgotten) {
            this.note(['settled', tick]);
        }
    }

    // ------------------------------------------------------------- the ticks

    get tick() { return this.state.tick; }
    get earliestTick() { return this.state.earliestTick; }

    getInputs(tick: number) {
        return this.state.getInputs(tick);
    }

    setInputs(tick: number, records: InputRecord[]) {
        this.rust.setInputs(tick, records);
        this.beside(() => this.typescript.setInputs(tick, records));
        if (this.refusal === undefined) {
            this.note(['records', tick, records]);
        }
    }

    futureInputs() {
        return this.state.futureInputs();
    }

    step() {
        this.both(['step', 1], core => core.step());
    }

    rollbackTo(tick: number): boolean {
        return this.bothGo(['rollbackTo', tick], core => core.rollbackTo(tick));
    }

    rewindTo(tick: number): boolean {
        return this.bothGo(['rewindTo', tick], core => core.rewindTo(tick));
    }

    /** In turns, so that both are at the same tick whenever other work is let
     * in. (Each keeps more states on the way than it would alone; the ring is
     * the same at the end.) */
    async fastForward(tick: number, yieldEvery = Infinity) {
        const room = this.loads;
        while (!this.closed && this.refusal === undefined && room === this.loads && this.tick < tick) {
            const next = Math.min(tick, this.tick + yieldEvery), whole = next === this.tick + yieldEvery;
            this.note(['fastForward', next]);
            // (Neither yields: all of it is done when the call returns.)
            const rust = this.rust.fastForward(next);
            if (this.rust.refusal === undefined) {
                let threw: unknown;
                await Promise.all([rust, (async () => this.typescript.fastForward(next))().catch(e => { threw = e ?? 'nothing'; })]);
                this.beside(() => {
                    if (threw !== undefined) {
                        throw threw;
                    }
                    this.compareState();
                    this.partHistory();
                });
            }
            if (whole) {
                await new Promise(resolve => setTimeout(resolve));
            }
        }
    }

    // ------------------------------------------------------------- the state

    /** Who answers for the state: where they differ, the engine that the room
     * goes by. */
    private get state(): SimulationCore {
        return this.differs === undefined ? this.rust : this.typescript;
    }

    get time() { return this.state.time; }
    get entityCount() { return this.state.entityCount; }

    hashes() {
        return this.state.hashes();
    }

    stampsOf(uuid: string) {
        return this.state.stampsOf(uuid);
    }

    stampedWith(peerIds: ReadonlySet<string>) {
        return this.state.stampedWith(peerIds);
    }

    encodedEntity(uuid: string): EncodedEntity | undefined {
        return this.state.encodedEntity(uuid);
    }

    /** (TypeScript has some, but the player's own engine has none to compare them with.) */
    checkpoints() {
        return this.rust.checkpoints();
    }

    // ----------------------------------------------------------- the display

    frame() {
        return this.rust.frame();
    }

    resetFrames() {
        this.rust.resetFrames();
    }

    displayed() {
        return this.rust.displayed();
    }

    close() {
        this.rust.close();
        this.beside(() => this.typescript.close());
        this.closed = true;
        this.parts = [{ from: 0, history: [], given: 0 }];
    }
}
