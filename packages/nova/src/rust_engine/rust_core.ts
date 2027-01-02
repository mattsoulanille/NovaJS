import { type EncodedEntity, SerializerResource } from 'nova_ecs/plugins/serializer_plugin';
import { fromJsonSafe, type WireWorldSnapshot } from 'nova_ecs/plugins/snapshot_plugin';
import { CommunicatorResource } from 'nova_ecs/plugins/multiplayer_plugin';
import { type Time, TimeResource } from 'nova_ecs/plugins/time_plugin';
import type { World } from 'nova_ecs/world';
import type { SimulationGameDataInterface } from '../client/gamedata/simulation_game_data.js';
import { encodedEntityStamps, entityStamps } from '../communication/peer_identity.js';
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
import { ActiveRanksComponent, ControlBitsComponent } from '../nova_plugin/ncb/index.js';
import {
    CreditsComponent, CronStatesComponent, DominatedComponent, GameDateComponent, MissionsComponent, PendingAutoAbortShipsComponent,
    PendingMissionNoticesComponent, PendingStellarSetStringsComponent, PlayerEscortComponent, PlayerNamesComponent,
    ReinforcementCallsComponent, ShipPaintComponent, StoredShipsComponent,
} from '../nova_plugin/player/index.js';
import { CombatRatingComponent, LegalRecordsComponent } from '../nova_plugin/reputation/index.js';
import { BoardingComponent, CargoComponent, OutfitsStateComponent, ShipComponent } from '../nova_plugin/ship/index.js';
import { EngineCalls, EngineSaysNo } from './engine_calls.js';
import { recordsJson } from './engine_json.js';
import { engineLoader } from './engine_loader.js';
import { FrameDecoder } from './frame_decoder.js';
import { componentNames, copyMessage } from './frame_message.js';
import { OwnShip } from './own_ship.js';
import { BROKE_DOWN, EngineRefusal, isWrongCall, playersWords, RefusedPart } from './refusal_words.js';
import { baselineRooms, EngineRoom, makeRoom, RoomBaseline, roomText } from './room_text.js';
import { TickInputs } from './tick_inputs.js';
import { ToldState } from './told_state.js';
import { whatRustCannotPlay } from './unplayable.js';

export { EngineRefusal };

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
 *
 * What must never be done with the engine, by whoever changes this. (It notices
 * some of it, and says so: isWrongCall. The rest is a desync, or worse.)
 * - `load_inputs` and `set_records` in one room: set_records doesn't mark older
 *   snapshots as stale, for it relies on being given the next tick alone.
 * - Records for any tick but the next, or set after a snapshot of a later tick
 *   that is still to be used.
 * - `forget_unused` of any slot but the oldest that will ever be restored; or a
 *   record for a tick at or before it afterwards.
 * - `step` again after a trap, or any question to that instance.
 * - Reading an address after another call: the memory may have moved.
 * - Leaving events on with nobody calling `bridge_encode`: they pile up.
 */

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
 * broken (KeptAnswers), in ticks, if nothing asks for it sooner (rollbackTo,
 * keepBooked). The host then finds itself that much
 * further back, and nothing that a player put in since is lost.
 */
const ANSWERS_EVERY = 15;

/**
 * The engine with the game's tables, to be kept from system to system. It
 * plays one room at a time: while a core of it is not closed (the host does so
 * when it leaves it), rustCoreFactory refuses another. If the wasm itself
 * breaks, the next rustCoreFactory starts a new instance.
 */
export interface RustEngine {
    /** Of the tables (game_tables.ts). */
    readonly dataId: string;
}

class StartedEngine implements RustEngine {
    private running?: EngineCalls;
    /** Plays on it, and was not closed yet. */
    core?: RustCore;
    /** The one that was loaded last. */
    room?: RustRoom;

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

    playersWords(why: string, part: RefusedPart): string {
        return playersWords(why, part, id => this.weapons.get(id));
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
        throw why;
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
    const mustBeFree = () => {
        if (started.core) {
            throw new EngineRefusal(IN_USE);
        }
    };
    mustBeFree();
    const genesis = await makeRoom(world), ofBaseline = await baselineRooms(world);
    let calls: EngineCalls;
    try {
        calls = await started.calls();
    } catch (e) {
        throw new EngineRefusal(BROKE_DOWN, String(e));
    }
    // (Others were let in: one of them may have come first.)
    mustBeFree();
    let room: RustRoom;
    try {
        room = new RustRoom(started, calls, world, genesis, ofBaseline);
        started.room = room;
        room.load(room.genesis);
    } catch (e) {
        if (e instanceof EngineSaysNo && !isWrongCall(e.message)) {
            throw new EngineRefusal(started.playersWords(e.message, 'system'), e.message);
        }
        started.drop(calls);
        throw new EngineRefusal(BROKE_DOWN, String(e));
    }
    let made = false;
    return options => {
        if (started.room !== room) {
            // Another room was loaded since, and nobody had a core of this one.
            throw new EngineRefusal(IN_USE);
        }
        if (made) {
            throw new EngineRefusal('The Rust engine can be given to one session alone');
        }
        made = true;
        return new RustCore(room, options);
    };
}

const IN_USE = 'The Rust engine is playing another system';

/** What a room is loaded from, and into. */
class RustRoom {
    readonly genesis: string;
    readonly gameData: SimulationGameDataInterface;
    readonly componentNames: string[];

    constructor(readonly engine: StartedEngine, readonly calls: EngineCalls, readonly world: World,
        genesis: EngineRoom, private readonly ofBaseline: (baseline: RoomBaseline) => EngineRoom) {
        this.genesis = roomText(engine.dataId, genesis);
        this.gameData = world.resources.get(SimulationGameDataResource)!;
        this.componentNames = componentNames(calls.exports);
    }

    /** What genesis answers, without the wasm: the world is still at it. */
    genesisAnswers(): Answers {
        const { entities, resources } = this.world, serializer = resources.get(SerializerResource);
        const time = resources.get(TimeResource);
        return {
            time: time && { ...time },
            entities: new Map([...entities].map(([uuid, entity]) => {
                const stamps = entityStamps(entity);
                return [uuid, { stamps, entity: stamps.length > 0 && serializer?.encode(entity) || null }];
            })),
        };
    }

    baseline(snapshot: WireWorldSnapshot): string {
        const clock = clockOf(snapshot);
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

function clockOf({ resources }: WireWorldSnapshot): Time | undefined {
    return resources.find(value => typeof value === 'object' && value !== null
        && 'frame' in value) as Time | undefined;
}

/** What a baseline answers, without the wasm. */
function baselineAnswers(snapshot: WireWorldSnapshot): Answers {
    const time = clockOf(snapshot);
    return {
        time: time && fromJsonSafe(time) as Time,
        entities: new Map([...snapshot.entities, { uuid: 'singleton', components: snapshot.singleton }]
            .map(({ uuid, name, components }: WireWorldSnapshot['entities'][number]) => {
                const entity: EncodedEntity = { ...name === undefined ? {} : { name },
                    components: components.filter(([, , encoding]) => encoding === 'serializer')
                        .map(([name, data]) => [name, fromJsonSafe(data)]) };
                return [uuid, { stamps: encodedEntityStamps(entity), entity }];
            })),
    };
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
    time: Time | undefined;
    entities: Map<string, { stamps: string[], entity: EncodedEntity | null }>;
}

/**
 * The way that a rollback left, until it is back at the tick it began at. If the
 * engine gives up before that, this is where the player stood: what they gained
 * since the tick it went back to is in no other state, and it would be lost with
 * the connection.
 */
interface WayLeft {
    kept: KeptAnswers | undefined;
    deaths: readonly [number, string][];
    /** What was played on it in the ticks whose records are others now. */
    changed: [number, InputRecord[] | undefined][];
}

/** What changes in a deal: its other half is with somebody else, or the page
 * has booked it (FleetLedger). (Of what was taken, Boarding has the fuel: how
 * much there is of that changes by itself.) */
const BOOKED = new Set([BoardingComponent, CargoComponent, CreditsComponent, PlayerEscortComponent, ShipComponent]
    .map(({ name }) => name));
/** What a pilot's saved game has of the ship besides (extractSaveData). None of
 * it changes with the time alone. */
const OF_THE_PILOT = new Set([ActiveRanksComponent, CombatRatingComponent, ControlBitsComponent, CronStatesComponent,
    DominatedComponent, GameDateComponent, LegalRecordsComponent, MissionsComponent, OutfitsStateComponent,
    PendingAutoAbortShipsComponent, PendingMissionNoticesComponent, PendingStellarSetStringsComponent, PlayerNamesComponent,
    ReinforcementCallsComponent, ShipPaintComponent, StoredShipsComponent].map(({ name }) => name));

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
    /** The state before which the engine has forgotten what is gone. */
    forgotten = 0;
    /** The next frame has all of everybody, as the engine tells it when it has
     * forgotten something. */
    private toldAnew = false;
    private readonly told = new ToldState();
    private readonly ownShip = new OwnShip();
    private readonly decoder: FrameDecoder;
    /** Of the present way alone, oldest first. The first is of the ring's oldest
     * tick or an earlier one: there are some wherever the core goes back to. */
    private answers: KeptAnswers[] = [];
    /** Who died, with the tick, as far back as `answers` go. */
    private deaths: [number, string][] = [];
    private wayLeft?: WayLeft;
    /** The last tick whose frame had a deal in it. */
    private booked = -Infinity;
    /** Records up to `tick` that the state given in `outside` has not seen. */
    private unplayed: InputRecord[][] = [];
    /** What the room as it was loaded answers, for the time until there are any
     * of the wasm's. */
    private atFirst: () => Answers;
    /** The wasm is broken, or another room's: only these are left. */
    private outside?: () => Answers;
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
        this.staging = new TypeScriptStaging(world, room.gameData);
        this.systemId = world.resources.get(SystemIdResource);
        this.systemOrder = systemOrderHash(world.systemNames);
        // (One more than the ring has: the new state is there before the oldest goes.)
        this.freeSlots = Array.from({ length: options.capacity + 1 }, (_, slot) => slot);
        this.decoder = new FrameDecoder(room.componentNames,
            id => room.gameData.data.Weapon.getCached(id));
        this.atFirst = () => room.genesisAnswers();
        engine.core = this;
        this.begin(true, () => { /* It is in there: rustCoreFactory. */ }, this.atFirst);
    }

    /** The room as the engine was given it. */
    get genesisText() {
        return this.room.genesis;
    }

    // --------------------------------------------------------------- refusals

    giveUp(reason: string) {
        this.refusal ??= reason;
    }

    /** Nothing is played any more. */
    private get stopped() {
        return this.refusal !== undefined || this.closed;
    }

    /** Does `act`, unless nothing is played any more; and nothing is from now
     * on if the engine says no in it, or breaks. */
    private playing(act: () => void, part: RefusedPart = 'tick') {
        if (this.stopped) {
            return;
        }
        try {
            act();
        } catch (e) {
            this.gaveUp(e, part);
        }
    }

    private gaveUp(e: unknown, part: RefusedPart) {
        // (After a wrong call the instance is sound, but not where this side thinks it is.)
        if (e instanceof EngineSaysNo && !isWrongCall(e.message)) {
            console.error(`The Rust engine refuses at tick ${this.tick}: ${e.message}`);
            this.refusal ??= this.room.engine.playersWords(e.message, part);
            if ((this.wayLeft?.kept?.tick ?? -Infinity) > this.tick) {
                this.leaveWasm();
            }
        } else {
            console.error(`The Rust engine broke down after tick ${this.tick}:`, e);
            this.refusal ??= BROKE_DOWN;
            this.room.engine.drop(this.calls);
            this.leaveWasm();
        }
    }

    /** What the state answers to `ask`; from `outside` if the wasm is not to be
     * asked, or does not answer. */
    private asked<Answer>(ask: () => Answer, outside: (answers: Answers) => Answer): Answer {
        if (!this.outside) {
            try {
                return ask();
            } catch (e) {
                this.gaveUp(e, 'tick');
                this.leaveWasm();
            }
        }
        return outside(this.outside!());
    }

    /**
     * The wasm is broken (what it was at is half done in its memory) or has
     * another room, or is on its way back to where a rollback began: this core
     * goes to the latest tick whose answers it has, less whoever has died since.
     * In a rollback those are of the way it left. The records that are not in
     * them are all there.
     */
    private leaveWasm() {
        if (this.outside) {
            return;
        }
        const { atFirst, wayLeft } = this;
        const { kept, deaths } = wayLeft ?? this.latestKept();
        let answers: Answers | undefined;
        if (kept) {
            this.tick = kept.tick;
            this.unplayed = wayLeft ? this.newSince(wayLeft, kept.tick) : [];
            // (Read when somebody asks: of a core that is closed nobody does.)
            this.outside = () => answers ??= read(kept, deaths);
        } else {
            answers = atFirst();
            this.tick = answers.time?.frame ?? this.tick;
            this.outside = () => answers!;
        }
    }

    private latestKept() {
        return { kept: this.answers.at(-1), deaths: this.deaths };
    }

    /** The records up to `tick` that `left` has in none of its ticks: one that
     * the room only moved was played on it. */
    private newSince({ changed }: WayLeft, tick: number): InputRecord[][] {
        const had = changed.flatMap(([, records]) => records ?? []);
        return changed.filter(([at]) => at <= tick).map(([at]) => (this.inputs.get(at) ?? []).filter(record =>
            !had.some(({ peerId, seq }) => peerId === record.peerId && seq === record.seq)))
            .filter(records => records.length > 0);
    }

    // -------------------------------------------------------------- the room

    /**
     * Has `load` put a room into the wasm. Nothing of the one before is left
     * but what the display has, also if that fails: then the core is where the
     * room begins, as the standard one would be, with `atFirst` for answers.
     */
    private begin(genesis: boolean, load: () => void, atFirst: () => Answers) {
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
        this.booked = -Infinity;
        this.atFirst = atFirst;
        try {
            load();
            this.began = this.tick = this.timeNow().frame;
            this.forgotten = this.tick;
            this.keepState();
            this.keepAnswers();
        } catch (e) {
            this.gaveUp(e, 'system');
            // (Also if it only refused: what is in there now is no room.)
            this.leaveWasm();
        }
    }

    restoreGenesis() {
        if (this.stopped) {
            return;
        }
        if (this.untouched) {
            this.inputs.clear();
            return;
        }
        const { room } = this;
        this.begin(true, () => room.load(room.genesis), () => room.genesisAnswers());
    }

    restoreBaseline(snapshot: WireWorldSnapshot) {
        if (this.stopped) {
            return;
        }
        const { room } = this;
        this.begin(false, () => room.load(room.baseline(snapshot)), () => baselineAnswers(snapshot));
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
        return [...this.unplayed, ...this.inputs.futureInputs(this.tick)];
    }

    step() {
        this.playing(() => this.play({ keep: true, live: true }));
    }

    rollbackTo(tick: number): boolean {
        const present = this.tick, { inputs, given } = this;
        const changed: WayLeft['changed'] = [];
        for (let at = tick + 1; at <= present; at++) {
            if (inputs.get(at) !== given.get(at)) {
                changed.push([at, given.get(at)]);
            }
        }
        // The answers of the present tick, while the engine is whole. (If it
        // breaks in this, those are the latest there are that it had before.)
        this.wayLeft = { ...this.latestKept(), changed };
        if (tick < present && this.wayLeft.kept?.tick !== present) {
            this.playing(() => this.keepAnswers());
            this.wayLeft = { ...this.latestKept(), changed };
        }
        const went = this.goBack(tick);
        while (went && this.tick < present && !this.stopped) {
            this.step();
        }
        // (Until these are taken the way that was left is the better one to hand over.)
        this.keepBooked();
        this.wayLeft = undefined;
        return went && !this.stopped;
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
                // (First: if the wasm breaks in this, those of the way that is
                // left are no answers. It was played with other records.)
                this.answers = this.answers.filter(answers => answers.tick <= tick);
                this.deaths = this.deaths.filter(([died]) => died <= tick);
                this.calls.check(this.calls.exports.restore(this.ring[at]!.slot));
                this.tick = tick;
                this.freeSlots.push(...this.ring.splice(at + 1).map(({ slot }) => slot));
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
        if (keep && tick - this.answers.at(-1)!.tick >= ANSWERS_EVERY) {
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
        this.inputs.ringFrom(earliest, this.answers[0]?.tick);
        for (const tick of this.given.keys()) {
            if (tick <= earliest) {
                this.given.delete(tick);
            }
        }
    }

    private keepAnswers() {
        const { tick, answers, earliestTick } = this;
        const now = { tick, time: this.timeNow(), text: this.calls.text('answers') };
        // (Two for every ANSWERS_EVERY ticks at the most, however often a deal comes.)
        if (tick - (answers.at(-2)?.tick ?? -Infinity) < ANSWERS_EVERY) {
            answers.pop();
        }
        answers.push(now);
        while (answers.length > 1 && answers[1]!.tick <= earliestTick) {
            answers.shift();
        }
        const [{ tick: oldest }] = answers as [KeptAnswers];
        this.deaths = this.deaths.filter(([died]) => died > oldest);
    }

    /** Whether `frame` has a deal in it: money, cargo or a hull that changes, an
     * escort (or a fighter) that is new or released, something that this peer's
     * ship spends or is given, or that its pilot has done. */
    private books({ added, changed }: EntityFrame) {
        return added.some(([, { components }]) => components.some(([name]) => name === PlayerEscortComponent.name))
            || changed.some(([uuid, delta]) => {
                const counts = (name: string) => BOOKED.has(name)
                    || OF_THE_PILOT.has(name) && this.ownShip.isMarked(uuid)
                    || name === OutfitsStateComponent.name && this.ownShip.isEscort(uuid);
                return delta.changed.some(([name]) => counts(name)) || delta.removed.some(counts);
            });
    }

    /** No answers are from before the last deal: whoever goes on with them
     * would have half of it. */
    private keepBooked() {
        if (!this.stopped && this.answers.at(-1)!.tick < this.booked) {
            this.playing(() => this.keepAnswers());
        }
    }

    // ------------------------------------------------------------- the state

    private timeNow(): Time {
        return fromJsonSafe(JSON.parse(this.calls.text('time_now'))) as Time;
    }

    get time(): Time | undefined {
        return this.asked(() => this.timeNow(), ({ time }) => time && { ...time });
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
        if (this.books(frame)) {
            this.booked = this.tick;
            this.keepBooked();
        }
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
        engine.core = undefined;
        if (this.refusal !== undefined) {
            // The session goes on on the other engine: this one's memory can go.
            engine.drop(this.calls);
        }
        // (The next room may be loaded at any time.)
        this.leaveWasm();
        this.ring = [];
        this.answers = [];
    }
}

function read({ tick, time, text }: KeptAnswers, deaths: readonly [number, string][]): Answers {
    const rows = JSON.parse(text) as [string, string[], unknown][];
    const entities: Answers['entities'] = new Map(rows.map(([uuid, stamps, entity]) =>
        [uuid, { stamps, entity: fromJsonSafe(entity) as EncodedEntity | null }]));
    for (const [died, uuid] of deaths) {
        if (died > tick) {
            entities.delete(uuid);
        }
    }
    return { time, entities };
}
