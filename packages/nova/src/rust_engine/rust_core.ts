import type { EncodedEntity } from 'nova_ecs/plugins/serializer_plugin';
import { fromJsonSafe, type WireWorldSnapshot } from 'nova_ecs/plugins/snapshot_plugin';
import { CommunicatorResource } from 'nova_ecs/plugins/multiplayer_plugin';
import type { Time } from 'nova_ecs/plugins/time_plugin';
import type { World } from 'nova_ecs/world';
import type { SimulationGameDataInterface } from '../client/gamedata/simulation_game_data.js';
import { STATE_HASH_INTERVAL } from '../communication/rollback_protocol.js';
import type { SimulationHashes } from '../communication/simulation_bridge_api.js';
import type {
    CoreOptions, CoreStaging, PinnedCheckpoint, SimulationCore, SimulationCoreFactory,
} from '../communication/simulation_core.js';
import type { EntityFrame } from '../communication/simulation_frame.js';
import type { InputRecord } from '../communication/simulation_input.js';
import { systemOrderHash } from '../communication/system_order.js';
import { TypeScriptStaging } from '../communication/typescript_core.js';
import { SimulationGameDataResource, SystemIdResource } from '../nova_plugin/core/index.js';
import { EngineCalls, EngineSaysNo } from './engine_calls.js';
import { recordsJson } from './engine_json.js';
import { engineLoader } from './engine_loader.js';
import { FrameDecoder } from './frame_decoder.js';
import { componentNames, copyMessage } from './frame_message.js';
import { OwnShip } from './own_ship.js';
import { baselineRooms, EngineRoom, makeRoom, RoomBaseline, roomText } from './room_text.js';
import { TickInputs } from './tick_inputs.js';
import { ToldState } from './told_state.js';
import { inPlainWords, whatRustCannotPlay } from './unplayable.js';

/**
 * ============================================================================
 * The Rust engine behind the bridge host's interface (simulation_core.ts)
 * ============================================================================
 *
 *     const engine = await startRustEngine(module, tables);
 *     const makeCore = await rustCoreFactory(engine, world);
 *     new SimulationBridgeHost(world, gameData, { makeCore });
 *
 * Each of the two waits rejects with an EngineRefusal if the engine can't do
 * it: that game, or that system, is then the standard engine's to play. Once
 * the host is made the engine says no by SimulationCore.refusal alone.
 *
 * Who has what: the wasm the room's state, its snapshots by slot and the
 * events that nobody has fetched; this side the ring (which tick is in which
 * slot), the records (TickInputs), and what the display has been told.
 */

/**
 * Why the engine does not play something: `message` is a whole sentence for
 * the player, without the full stop. `detail` is for the log: the engine's own
 * words, if there are any.
 */
export class EngineRefusal extends Error {
    constructor(sentence: string, readonly detail?: string) {
        super(sentence);
        this.name = 'EngineRefusal';
    }
}

const BROKE_DOWN = 'The Rust engine broke down';
const NOT_PLAYED = 'Something happened in this system that the Rust engine does not play';

/** The slots of the wasm (SLOTS, rust/crates/sim_wasm/src/lib.rs). */
const MOST_STATES = 512;

/**
 * How often the engine is told that states are settled, in ticks. It saves
 * memory alone (the names of what is gone, and old records), and each time
 * the engine looks through two whole states and all records it has.
 */
const FORGET_EVERY = 600;

/**
 * How often the answers are kept that the host may need once the wasm is
 * broken (KeptAnswers), in ticks. The host then finds itself that much
 * further back, and nothing that a player put in since is lost.
 */
const ANSWERS_EVERY = 15;

/**
 * The engine with the game's tables, to be kept from system to system. It
 * plays one room at a time: the core of the room before must have been closed
 * (the host does so when it leaves it), or it refuses from then on. If the
 * wasm itself breaks, the next rustCoreFactory starts a new instance.
 */
export interface RustEngine {
    /** Of the tables (game_tables.ts). */
    readonly dataId: string;
}

class StartedEngine implements RustEngine {
    private running?: EngineCalls;
    /** Of the room that is in it. */
    core?: RustCore;

    constructor(private readonly module: WebAssembly.Module, private readonly tables: Uint8Array,
        readonly dataId: string, private readonly weapons: Map<string, string | undefined>,
        calls: EngineCalls) {
        this.running = calls;
    }

    /** An instance that has the tables. */
    async calls(): Promise<EngineCalls> {
        if (!this.running) {
            const calls = new EngineCalls(await WebAssembly.instantiate(this.module, {}));
            engineLoader(calls.instance).loadTables(this.tables);
            this.running = calls;
        }
        return this.running;
    }

    /** Another instance is needed: `calls` broke, or nobody is to use it again. */
    drop(calls: EngineCalls) {
        if (this.running === calls) {
            this.running = undefined;
        }
    }

    inPlainWords(why: string, rarely?: string): string {
        return inPlainWords(why, id => this.weapons.get(id), rarely);
    }
}

/**
 * Starts the engine and looks through the data (whatRustCannotPlay), which
 * needs not be done beside this. `module`: fetch_engine.ts; `tables`: the bytes
 * of /gameData/engineTables.json. Takes 0.1 to 0.3 s without a break: call it
 * in the worker.
 */
export async function startRustEngine(module: WebAssembly.Module, tables: Uint8Array): Promise<RustEngine> {
    let calls: EngineCalls;
    try {
        calls = new EngineCalls(await WebAssembly.instantiate(module, {}));
    } catch (e) {
        throw new EngineRefusal('The Rust engine does not start here', String(e));
    }
    const why = whatRustCannotPlay(engineLoader(calls.instance), tables);
    if (why !== undefined) {
        throw new EngineRefusal(why);
    }
    const read = JSON.parse(new TextDecoder().decode(tables)) as
        { dataId: string, gameData: { Weapon: Record<string, { name?: string }> } };
    return new StartedEngine(module, tables, read.dataId,
        new Map(Object.entries(read.gameData.Weapon).map(([id, { name }]) => [id, name])), calls);
}

/**
 * Loads the room of `world` into the engine, and gives what the host makes its
 * core with, once. `world` is the host's own: what makeSystem made, with its
 * communicator, and never stepped. The engine reads it and leaves it as it is.
 */
export async function rustCoreFactory(engine: RustEngine, world: World): Promise<(options: CoreOptions) => RustCore> {
    const started = engine as StartedEngine;
    const genesis = await makeRoom(world), ofBaseline = await baselineRooms(world);
    let calls: EngineCalls;
    try {
        calls = await started.calls();
    } catch (e) {
        throw new EngineRefusal(BROKE_DOWN, String(e));
    }
    const room = new RustRoom(started, calls, world, genesis, ofBaseline);
    try {
        room.load(room.genesis);
    } catch (e) {
        if (e instanceof EngineSaysNo) {
            throw new EngineRefusal(started.inPlainWords(e.message), e.message);
        }
        started.drop(calls);
        throw new EngineRefusal(BROKE_DOWN, String(e));
    }
    started.core?.givenUp();
    started.core = undefined;
    let made = false;
    return options => {
        if (made) {
            throw new EngineRefusal('The Rust engine can be given to one session alone');
        }
        made = true;
        return new RustCore(room, options);
    };
}

/** What a room is loaded from, and into. */
class RustRoom {
    readonly genesis: string;
    readonly gameData: SimulationGameDataInterface;

    constructor(readonly engine: StartedEngine, readonly calls: EngineCalls, readonly world: World,
        genesis: EngineRoom, private readonly ofBaseline: (baseline: RoomBaseline) => EngineRoom) {
        this.genesis = roomText(engine.dataId, genesis);
        this.gameData = world.resources.get(SimulationGameDataResource)!;
    }

    baseline(snapshot: WireWorldSnapshot): string {
        const clock = snapshot.resources.find(value => typeof value === 'object' && value !== null
            && 'frame' in value) as { frame: number } | undefined;
        if (clock === undefined) {
            throw new EngineSaysNo('a baseline without a clock');
        }
        return roomText(this.engine.dataId, this.ofBaseline({ ...snapshot, tick: clock.frame }));
    }

    load(text: string) {
        this.calls.check(this.calls.given(text, (at, length) =>
            (this.calls.instance.exports as { load_room(at: number, length: number): number })
                .load_room(at, length)));
    }
}

/** What the host may ask of a state (SimulationCore.refusal), taken out of the
 * wasm in time: if that breaks, nothing in it answers any more. */
interface KeptAnswers {
    tick: number;
    time: Time;
    /** `[[uuid, stamps, entity or null], ..]` */
    text: string;
}

interface Answers {
    time: Time;
    entities: Map<string, { stamps: string[], entity: EncodedEntity | null }>;
}

/** The simulation in Rust. */
export class RustCore implements SimulationCore {
    refusal: string | undefined;
    readonly staging: CoreStaging;
    readonly systemId: string | undefined;
    readonly systemOrder: string;
    tick = 0;

    private readonly calls: EngineCalls;
    /** The tick that the room was loaded at: the engine counts the ticks of
     * records from there. */
    private began = 0;
    /** The states there are to go back to, oldest first. */
    private ring: { tick: number, slot: number }[] = [];
    private freeSlots: number[];
    private readonly inputs = new TickInputs();
    /** Of `inputs`, what the engine has for each tick. */
    private readonly given = new Map<number, InputRecord[]>();
    /** The room is at its genesis, and nothing was played on it. */
    private untouched = false;
    private collecting = false;
    /** The events up to this tick go to nobody. */
    private eventsDroppedThrough = -Infinity;
    private forgotten = 0;
    /** The next frame has all of everybody, as the engine tells it when it has
     * forgotten something. */
    private toldAnew = false;
    private readonly told = new ToldState();
    private readonly ownShip = new OwnShip();
    private readonly decoder: FrameDecoder;
    /** Of the present way alone, oldest first. */
    private answers: KeptAnswers[] = [];
    /** Who died, with the tick, as far back as `answers` go. */
    private deaths: [number, string][] = [];
    /** The wasm is broken: only these are left. */
    private outside?: Answers;
    private closed = false;
    /** Counts the rooms that were loaded: a fast forward that let other work
     * in goes on in its own alone. */
    private loads = 0;

    constructor(private readonly room: RustRoom, private readonly options: CoreOptions) {
        const { engine, world, calls } = room;
        if (!options.packProjectiles) {
            throw new EngineRefusal('The Rust engine sends shots to the screen in one way only, and another is asked for');
        }
        if (options.capacity > MOST_STATES - 1) {
            throw new EngineRefusal('The Rust engine keeps fewer states than are asked for');
        }
        this.calls = calls;
        engine.core = this;
        this.staging = new TypeScriptStaging(world, room.gameData);
        this.systemId = world.resources.get(SystemIdResource);
        this.systemOrder = systemOrderHash(world.systemNames);
        // (One more than the ring has: the new state is there before the oldest goes.)
        this.freeSlots = Array.from({ length: options.capacity + 1 }, (_, slot) => slot);
        this.decoder = new FrameDecoder(componentNames(calls.exports),
            id => room.gameData.data.Weapon.getCached(id));
        this.begin(true);
    }

    /** The room as the engine was given it. */
    get genesisText() {
        return this.room.genesis;
    }

    // --------------------------------------------------------------- refusals

    /** Nothing is played any more. */
    private get stopped() {
        return this.refusal !== undefined || this.closed;
    }

    /** Does `act`, unless nothing is played any more; and nothing is from now
     * on if the engine says no in it, or breaks. */
    private playing(act: () => void) {
        if (this.stopped) {
            return;
        }
        try {
            act();
        } catch (e) {
            if (e instanceof EngineSaysNo) {
                console.error(`The Rust engine refuses at tick ${this.tick}: ${e.message}`);
                this.refusal = this.room.engine.inPlainWords(e.message, NOT_PLAYED);
            } else {
                this.broke(e);
            }
        }
    }

    /** What the state answers to `ask`; from `outside` if the wasm is broken. */
    private asked<Answer>(ask: () => Answer, outside: (answers: Answers) => Answer): Answer {
        if (!this.outside) {
            try {
                return ask();
            } catch (e) {
                if (e instanceof EngineSaysNo) {
                    throw e;
                }
                this.broke(e);
            }
        }
        return outside(this.outside!);
    }

    /**
     * The wasm is broken. What it was at is half done in its memory, and it
     * answers nothing: this core goes back to the latest tick whose answers it
     * has, less whoever has died since. The records after that tick are all there.
     */
    private broke(e: unknown) {
        console.error(`The Rust engine broke down after tick ${this.tick}:`, e);
        this.refusal ??= BROKE_DOWN;
        this.room.engine.drop(this.calls);
        const { tick, time, text } = this.answers.at(-1)!;
        const rows = JSON.parse(text) as [string, string[], unknown][];
        this.outside = {
            time,
            entities: new Map(rows.map(([uuid, stamps, entity]) =>
                [uuid, { stamps, entity: fromJsonSafe(entity) as EncodedEntity | null }])),
        };
        for (const [died, uuid] of this.deaths) {
            if (died > tick) {
                this.outside.entities.delete(uuid);
            }
        }
        this.tick = tick;
    }

    /** Another room is in the engine now. */
    givenUp() {
        this.closed = true;
        this.refusal ??= 'The Rust engine is playing another system';
    }

    // -------------------------------------------------------------- the room

    /** A room was loaded: nothing of the one before is left but what the
     * display has. */
    private begin(genesis: boolean) {
        const { capacity } = this.options;
        this.loads++;
        this.untouched = genesis;
        this.collecting = false;
        this.ownShip.newRoom();
        this.eventsDroppedThrough = -Infinity;
        this.inputs.clear();
        this.given.clear();
        this.ring = [];
        this.freeSlots = Array.from({ length: capacity + 1 }, (_, slot) => slot);
        this.answers = [];
        this.deaths = [];
        this.began = this.tick = this.timeNow().frame;
        this.forgotten = this.tick;
        this.keepState();
        this.keepAnswers();
    }

    restoreGenesis() {
        this.playing(() => {
            if (this.untouched) {
                this.inputs.clear();
                return;
            }
            this.room.load(this.room.genesis);
            this.begin(true);
        });
    }

    restoreBaseline(snapshot: WireWorldSnapshot) {
        this.playing(() => {
            this.room.load(this.room.baseline(snapshot));
            this.begin(false);
        });
    }

    settled(tick: number) {
        this.playing(() => {
            const [oldest] = this.ring;
            if (oldest && oldest.tick <= tick && oldest.tick >= this.forgotten + FORGET_EVERY) {
                this.calls.check(this.calls.exports.forget_unused(oldest.slot));
                this.forgotten = oldest.tick;
                this.toldAnew = true;
            }
        });
    }

    // ------------------------------------------------------------- the ticks

    get earliestTick() {
        return this.ring[0]?.tick ?? this.tick;
    }

    getInputs(tick: number) {
        return this.inputs.get(tick);
    }

    setInputs(tick: number, records: InputRecord[]) {
        this.inputs.set(tick, records);
    }

    futureInputs() {
        return this.inputs.futureInputs(this.tick);
    }

    step() {
        this.playing(() => this.play({ keep: true, live: true }));
    }

    rollbackTo(tick: number): boolean {
        const present = this.tick;
        if (!this.goBack(tick)) {
            return false;
        }
        while (this.tick < present && !this.stopped) {
            this.step();
        }
        return !this.stopped;
    }

    rewindTo(tick: number): boolean {
        if (!this.goBack(tick)) {
            return false;
        }
        this.inputs.rewoundTo(tick);
        return true;
    }

    async fastForward(tick: number, yieldEvery?: number) {
        const { capacity } = this.options, room = this.loads;
        let sinceYield = 0;
        while (this.tick < tick && !this.stopped && room === this.loads) {
            this.playing(() => this.play({ keep: tick - this.tick - 1 < capacity, live: false }));
            if (yieldEvery !== undefined && ++sinceYield >= yieldEvery) {
                sinceYield = 0;
                await new Promise(resolve => setTimeout(resolve));
            }
        }
        if (room === this.loads) {
            this.eventsDroppedThrough = this.tick;
        }
    }

    /** The state of `tick` is the present one. False if there is none. */
    private goBack(tick: number): boolean {
        if (this.stopped) {
            return false;
        }
        const at = this.ring.findIndex(state => state.tick === tick);
        if (at < 0) {
            return false;
        }
        if (tick < this.tick) {
            this.playing(() => {
                this.calls.check(this.calls.exports.restore(this.ring[at]!.slot));
                this.tick = tick;
                this.freeSlots.push(...this.ring.splice(at + 1).map(({ slot }) => slot));
                this.answers = this.answers.filter(answers => answers.tick <= tick);
                this.deaths = this.deaths.filter(([died]) => died <= tick);
                if ((this.answers.at(-1)?.tick ?? -Infinity) < this.earliestTick) {
                    this.keepAnswers();
                }
            });
        }
        return !this.stopped;
    }

    /** One tick. `keep`: its state goes into the ring. `live`: not on the way
     * of a fast forward, of which nobody hears an event or a checkpoint. */
    private play({ keep, live }: { keep: boolean, live: boolean }) {
        const { calls: { exports }, options: { listener } } = this;
        const tick = this.tick + 1;
        const collecting = live && listener.wantsEvents(tick);
        if (collecting !== this.collecting) {
            this.calls.check(exports.bridge_events(collecting ? 1 : 0));
            this.collecting = collecting;
        }
        this.untouched = false;
        this.giveRecords(tick);
        if ((this.given.get(tick)?.length ?? 0) > 0) {
            this.calls.check(exports.apply_as_ts());
            if (exports.dropped_count() > 0) {
                console.warn(`Inputs of tick ${tick} are dropped, as by every peer: ${this.calls.text('dropped')}`);
            }
        }
        this.calls.check(exports.step());
        this.tick = tick;
        this.ownShip.stepped(this.room.world.resources.get(CommunicatorResource)?.uuid);
        // (Read before anything else is asked: it is of the last tick alone.)
        const died = this.calls.text('died');
        if (keep) {
            this.keepState();
        }
        const latest = this.answers.at(-1)!.tick;
        if (keep && (tick - latest >= ANSWERS_EVERY || latest < this.earliestTick)) {
            this.keepAnswers();
        }
        if (died !== '[]') {
            for (const uuid of JSON.parse(died) as string[]) {
                this.deaths.push([tick, uuid]);
                listener.died([uuid]);
            }
        }
        if (live && tick % STATE_HASH_INTERVAL === 0) {
            listener.checkpoint(tick, (exports.digest() >>> 0).toString(16).padStart(8, '0'));
        }
    }

    /** The engine has the records of `tick`, the next one, as they are now. It
     * is given each tick's when they are needed, and never before: whatever it
     * played with the old ones lies on a way that was left. */
    private giveRecords(tick: number) {
        const records = this.inputs.get(tick), had = this.given.get(tick);
        if (records === had) {
            return;
        }
        if ((records?.length ?? 0) + (had?.length ?? 0) > 0) {
            let text: string;
            try {
                text = recordsJson((records ?? []).map(record =>
                    ({ ...record, tick: tick - this.began - 1 })));
            } catch (e) {
                throw new EngineSaysNo(String(e));
            }
            this.calls.check(this.calls.given(text, (at, length) =>
                this.calls.exports.set_records(at, length)));
        }
        if (records) {
            this.given.set(tick, records);
        } else {
            this.given.delete(tick);
        }
    }

    private keepState() {
        const slot = this.freeSlots.pop()!;
        this.calls.check(this.calls.exports.snapshot(slot));
        this.ring.push({ tick: this.tick, slot });
        while (this.ring.length > this.options.capacity) {
            this.freeSlots.push(this.ring.shift()!.slot);
        }
        const earliest = this.earliestTick;
        this.inputs.ringFrom(earliest);
        for (const tick of this.given.keys()) {
            if (tick <= earliest) {
                this.given.delete(tick);
            }
        }
    }

    private keepAnswers() {
        const { tick, earliestTick } = this;
        this.answers = this.answers.filter(answers => answers.tick >= earliestTick);
        this.answers.push({ tick, time: this.timeNow(), text: this.calls.text('answers') });
        const [{ tick: oldest }] = this.answers;
        this.deaths = this.deaths.filter(([died]) => died > oldest!);
    }

    // ------------------------------------------------------------- the state

    private timeNow(): Time {
        return fromJsonSafe(JSON.parse(this.calls.text('time_now'))) as Time;
    }

    get time(): Time | undefined {
        return this.asked(() => this.timeNow(), ({ time }) => ({ ...time }));
    }

    get entityCount() {
        return this.asked(() => this.calls.exports.entity_count(), ({ entities }) => entities.size);
    }

    hashes(): SimulationHashes {
        return this.asked(() => JSON.parse(this.calls.text('hashes')) as SimulationHashes,
            // (Nobody compares those of a core that has refused.)
            () => ({ tick: this.tick, hash: '', entities: [], resources: [] }));
    }

    stampsOf(uuid: string): string[] | undefined {
        return this.asked(
            () => (JSON.parse(this.calls.text('stamps_of', uuid)) as string[] | null) ?? undefined,
            ({ entities }) => entities.get(uuid)?.stamps);
    }

    stampedWith(peerIds: ReadonlySet<string>): string[] {
        return this.asked(
            () => JSON.parse(this.calls.text('stamped_with', JSON.stringify([...peerIds]))) as string[],
            ({ entities }) => [...entities].filter(([, { stamps }]) =>
                stamps.some(id => peerIds.has(id))).map(([uuid]) => uuid));
    }

    encodedEntity(uuid: string): EncodedEntity | undefined {
        return this.asked(
            () => (fromJsonSafe(JSON.parse(this.calls.text('encoded_entity', uuid))) as EncodedEntity | null) ?? undefined,
            ({ entities }) => entities.get(uuid)?.entity ?? undefined);
    }

    checkpoints(): PinnedCheckpoint[] {
        return [];
    }

    // ----------------------------------------------------------- the display

    frame(): EntityFrame {
        let frame: EntityFrame = { added: [], changed: [], removed: [] };
        this.playing(() => {
            const { exports } = this.calls;
            if (this.decoder.stringsRunOut) {
                exports.bridge_reset();
            }
            const message = exports.bridge_encode();
            this.calls.check(message === 0 ? 1 : 0);
            const { added, changed, removed, packedProjectiles, events } =
                this.decoder.decode(copyMessage(exports, message));
            if (this.decoder.startedOver) {
                frame = { ...this.told.changesTo(added), packedProjectiles };
            } else {
                let changes = { added, changed, removed };
                if (this.toldAnew) {
                    changes = this.told.unlike(changes);
                }
                this.told.note(changes);
                frame = { ...changes, packedProjectiles };
            }
            this.toldAnew = false;
            frame = this.ownShip.frame(frame);
            for (const event of events) {
                if ((event.tick ?? this.tick) > this.eventsDroppedThrough) {
                    this.options.listener.event(this.ownShip.event(event));
                }
            }
        });
        return frame;
    }

    resetFrames() {
        this.told.clear();
        this.ownShip.clear();
        this.playing(() => this.calls.exports.bridge_reset());
    }

    displayed() {
        return this.told.uuids();
    }

    close() {
        if (this.closed) {
            return;
        }
        this.closed = true;
        const { engine } = this.room;
        if (engine.core === this) {
            engine.core = undefined;
        }
        if (this.refusal !== undefined) {
            // The session goes on on the other engine: this one's memory can go.
            engine.drop(this.calls);
        }
        this.ring = [];
        this.answers = [];
    }
}
