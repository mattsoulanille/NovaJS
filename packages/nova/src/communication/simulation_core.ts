import { EncodedEntity } from "nova_ecs/plugins/serializer_plugin";
import type { WireWorldSnapshot } from "nova_ecs/plugins/snapshot_plugin";
import type { Time } from "nova_ecs/plugins/time_plugin";
import type { SetStringEffects } from "../nova_plugin/missions/index.js";
import type { SimulationHashes } from "./simulation_bridge_api.js";
import type { EncodedSimulationBridgeEvent } from "./simulation_bridge_events.js";
import type { EntityFrame } from "./simulation_frame.js";
import type { InputRecord } from "./simulation_input.js";

/**
 * ============================================================================
 * What the bridge host needs of a simulation
 * ============================================================================
 *
 * SimulationBridgeHost is the netcode: the room's messages and clock, which
 * record belongs on which tick, joins, resyncs, identity. The SimulationCore
 * behind this interface is the engine that plays the ticks. There is one,
 * typescript_core.ts; the interface is what a second one (Rust, in wasm) has
 * to do to stand in its place, and core_comparison.ts holds two of them
 * against each other.
 *
 * Only plain data crosses it: ticks, records, uuids, hashes, entities and
 * snapshots in their wire form, frames. Never a World, an Entity, a component
 * or a snapshot of the engine's own: another engine has none to give.
 *
 * THE RING IS THE CORE'S. The host names ticks (rollbackTo(tick)), not states.
 * The other cut, a core of apply/step/snapshot(slot)/restore(slot) under a
 * tick loop that the engines share, would need both interfaces: the host asks
 * for the same eight things of the loop, and the loop for its own of the
 * engine, a call or more a tick each. It would also have to tell the host of
 * the ticks in between (the event's tick, the checkpoints), which here is the
 * core's own loop. What is written twice is that loop, some 60 lines, and
 * comparing two cores compares those too.
 *
 * EVENTS: the core says on which tick each was emitted, every time the tick is
 * played; the host sees to it that the display gets each once (CoreListener).
 */
export interface SimulationCore extends SimulationTimeline {
    /**
     * Why this core cannot go on, in words for the player; undefined while it
     * can. For an engine that does not know all the data or inputs there are,
     * or that failed. It may come of any call that plays ticks or takes a
     * state in (step, rollbackTo, fastForward, restoreGenesis,
     * restoreBaseline), which then ends early and quietly, without throwing.
     * From then on nothing plays: `tick` stays at the last tick that was
     * played whole (in a rollback, one before the present), those calls do
     * nothing, and what is asked of the state and of the records (stampsOf,
     * stampedWith, encodedEntity, futureInputs, time, displayed) is still
     * answered, for that tick. So the records of the ticks after it stay, in
     * a rollback too: what was put in on those is on its way again
     * (futureInputs), and a ship of this peer that is not is lost. rollbackTo
     * returns false, in the call that refuses too, and so does rewindTo ever
     * after: the host looks at `refusal` before it makes anything of a false.
     *
     * If restoreGenesis or restoreBaseline is what refuses, the core is at the
     * beginning it was to be given: the state of the genesis or of that
     * baseline, and its tick.
     *
     * In a rollback a core does better to stay where it was before it went back
     * (#529): what this peer gained since, whose other half is with somebody else
     * or in the client's books, is in no earlier state. Its `tick` is then of the
     * timeline that was left, and futureInputs has the records up to it that were
     * never played on that one too. Nobody may play on from there.
     *
     * After a refusal in a rollback the display may have seen later ticks than
     * the core has. The host knows which ships the client took out in those, and
     * finds in the records which it put in. What the simulation did is undone,
     * for all entities alike: a ship that died, jumped or went back into its
     * bay since is there, as it was on that tick. It counts only if the
     * connection goes too, before the room is joined again: then this peer's
     * ships go back into the room as they were.
     *
     * Events and deaths of the tick that was not played whole may have been
     * told by then, or not: the display gets none of them. The host drops
     * whatever it was given and has not shown yet, as with every resync.
     *
     * The host goes back into its room on the standard core and closes this
     * one (SimulationBridgeHost.leaveCore).
     *
     * An input that every peer drops (the sender does not own the ship, the
     * game data are bad) is no reason: the core drops it too, says so in the
     * log and goes on.
     *
     * The TypeScript core never refuses.
     */
    readonly refusal: string | undefined;
    /**
     * The room says again that it has something else than this core, which was
     * rebuilt for that before: `refusal` is `reason` from now on, and all is as
     * after any other. Only for a core that plays what the standard one would
     * not: one that TypeScript has confirmed would gain nothing by it.
     */
    giveUp?(reason: string): void;

    /**
     * Gives what is stamped with an id that `isStale` names the id `to`, where
     * it is and in no tick of its own. Only the standard core has it: in a room
     * that would be a change which no record tells the others of, and a host
     * without one is always on the standard core (SimulationCoreFactory).
     */
    restamp?(isStale: (peerId: string) => boolean, to: string): void;

    /** Loading and building, which touch no tick. */
    readonly staging: CoreStaging;

    // ------------------------------------------------------------ the room
    /** The system's id, of which the simulation makes its uuids; undefined in
     * a bare test world. */
    readonly systemId: string | undefined;
    /** systemOrderHash of the systems, as declared on joinRequests (#155):
     * alike for every engine that plays as TypeScript's does. */
    readonly systemOrder: string;

    /**
     * Back to the state the core was made with. All of the abandoned timeline
     * goes: the ring, every record, the pinned checkpoints.
     */
    restoreGenesis(): void;
    /** Takes the server's state in the place of this one; `staging.baseline`
     * was awaited for it. The ring and the records start over. */
    restoreBaseline(snapshot: WireWorldSnapshot): void;
    /**
     * The host has every record there will ever be for ticks at or before
     * `tick`: it rolls back to `tick` or later from now on, and never before.
     * Told after each batch of steps, never of a tick beyond the present one;
     * never told while no relay's clock says so. restoreGenesis and
     * restoreBaseline start this over: nothing is settled after them.
     *
     * It shortens no ring (earliestTick). What a core may forget is what is
     * needed neither by a state it keeps nor by a record that may still come:
     * the numbers of names and things that are gone. In Rust that is
     * sim_wasm's forget_unused(slot), which EMPTIES every older snapshot: so
     * `slot` is that of the ring's oldest state, never that of `tick`, and it
     * is called only when that state's tick is `tick` or earlier.
     */
    settled(tick: number): void;

    // ----------------------------------------------------------- the state
    /** The simulation's time at the present tick, a copy. */
    readonly time: Time | undefined;
    /** How many entities there are. */
    readonly entityCount: number;
    /** The whole-state digest (nova_plugin/simulation_digest.ts), the same
     * number from every engine, and its parts. */
    hashes(): SimulationHashes;
    /** The peer ids an entity is stamped with (peer_identity.ts entityStamps);
     * undefined when there is no such entity. */
    stampsOf(uuid: string): string[] | undefined;
    /** The uuid of every entity that stampsOf gives one of `peerIds` for, in
     * any order, whatever it is (a mission ship, a shot). */
    stampedWith(peerIds: ReadonlySet<string>): string[];
    /**
     * An entity in its wire form at the present tick; undefined when there is
     * no such entity. Exactly what the serializer of the TypeScript engine
     * gives (serializer_plugin.ts encode): every component that has a codec,
     * with all its fields. What is captured of it goes into the room as a
     * record, and every peer and the server make their ship of that: a
     * component that is missing here is missing for all. The host copies what
     * it keeps of it, and changes nothing. It sorts a peer's ships by this
     * alone (captured_fleet.ts), so every engine's are sorted alike. (It
     * leaves out PEER_LOCAL_COMPONENTS itself; an engine may lack those.)
     */
    encodedEntity(uuid: string): EncodedEntity | undefined;
    /** The states pinned at the latest checkpoints, oldest first, for a desync
     * dump. An engine that cannot give them in the wire form has none. */
    checkpoints(): PinnedCheckpoint[];

    // --------------------------------------------------------- the display
    /**
     * What has changed since the last frame, for the display. The events of
     * the ticks played so far have all been given to the listener by the time
     * it returns, and what is emitted before the next tick has no tick. A core
     * that holds events until here keeps to what the host does with those it
     * has been given: those of ticks that rollbackTo or rewindTo goes back
     * over are dropped, and with restoreGenesis, restoreBaseline and
     * fastForward all are.
     */
    frame(): EntityFrame;
    /** The next frame has every entity in full, for a display that has none:
     * `displayed` is empty until then. */
    resetFrames(): void;
    /** The entities the display has by the frames so far: what the first frame
     * of the core that takes over from this one must remove. */
    displayed(): string[];

    /**
     * The host has left this core for another and asks nothing more of it: its
     * memory can go. What it is asked all the same it answers as after a
     * refusal. What staging has begun may still end. (A host that is
     * done with itself doesn't say so: its worker is terminated, and all that
     * is in it goes.)
     */
    close(): void;
}

/** The ticks, and the records on them. */
export interface SimulationTimeline {
    /** The present tick: the last one played. */
    readonly tick: number;
    /**
     * The oldest tick that can be rolled back to: the host goes by it, so it
     * is alike in every core. The ring keeps the states of the latest
     * CoreOptions.capacity ticks, the present one among them, or as many as
     * there are since the last restoreGenesis or restoreBaseline, whose own
     * state is the first. fastForward fills it as steps do. After rewindTo
     * it has what is left, until it is full again.
     */
    readonly earliestTick: number;

    /**
     * The records of a tick, all peers'. They apply when the tick is played;
     * those of a tick already played take effect with the next rollback across
     * it. The core keeps the very array and gives it back, and changes neither
     * it nor a record: the host tells records apart by identity. A tick that
     * is out of the ring's reach has none any more.
     */
    getInputs(tick: number): InputRecord[] | undefined;
    setInputs(tick: number, records: InputRecord[]): void;
    /**
     * The records of each tick after the present one that has any, in the order
     * of the ticks: what is in the room's log for a time that has not come. A
     * list is the very array that was set, and may be empty.
     */
    futureInputs(): InputRecord[][];

    /** Plays the next tick. */
    step(): void;
    /** Goes back to the state at `tick` and plays again to the present, with
     * the records as they are now. False, and nothing done, if the ring does
     * not reach that far. */
    rollbackTo(tick: number): boolean;
    /** Goes back to the state at `tick` and stays: later records are
     * discarded. False as for rollbackTo. */
    rewindTo(tick: number): boolean;
    /**
     * Plays on to `tick` as fast as it can, to catch up with a room. It tells
     * the listener of no checkpoint on the way, and what is emitted after it
     * has no tick. Lets other work in every `yieldEvery` ticks.
     */
    fastForward(tick: number, yieldEvery?: number): Promise<void>;
}

/**
 * What the core tells the host while it plays. Called from within the core's
 * step, rollbackTo and fastForward: the host only takes note.
 */
export interface CoreListener {
    /**
     * Whether events of `tick` are wanted (undefined: emitted between two
     * ticks). The display has those of the ticks it was shown, so when one is
     * played again its events need not even be encoded.
     */
    wantsEvents(tick: number | undefined): boolean;
    /**
     * An event for the display, in the order of emission, with the tick it was
     * emitted on; none of a tick that is not wanted. The host looks at nothing but the tick. Its data are of that
     * tick at the latest when the tick is done (#483).
     */
    event(event: EncodedSimulationBridgeEvent): void;
    /** Ships died (DeathEvent). Told every time the tick is played, wanted
     * events or not. */
    died(uuids: string[]): void;
    /** The digest after a checkpoint's tick (each multiple of
     * STATE_HASH_INTERVAL), every time it is played but by fastForward. */
    checkpoint(tick: number, hash: string): void;
}

/**
 * Loading game data ahead of the tick that needs them, and building encoded
 * entities. It reads the game data and the fixed parts of the system, and
 * changes no state of the simulation. An engine that has all its data from the
 * start can take TypeScriptStaging on the system it was made from.
 *
 * A promise rejects for what is wrong with the data or the network, as the
 * TypeScript core's does: the host then tries again, or rebuilds its room, and
 * in the end gives up. So a core that lacks something that the others know
 * must not reject for that. It stages what it can, and refuses
 * (SimulationCore.refusal) at the tick that needs what it has not.
 */
export interface CoreStaging {
    /** All that a baseline's entities need. */
    baseline(snapshot: WireWorldSnapshot): Promise<void>;
    /** All that applying `records` needs. */
    records(records: InputRecord[]): Promise<void>;
    /** Entities that are about to be inserted. Throws on one that cannot be
     * decoded, naming it as `what`. */
    entities(entities: EncodedEntity[], what: string): Promise<void>;
    /** Whether `entity`, staged, can be decoded: every world drops the
     * insertion of one that cannot. */
    decodes(entity: EncodedEntity): boolean;
    /** What a set string's result names: outfits granted, a change of ship. */
    setString(effects: SetStringEffects): Promise<void>;
    weapons(ids: string[]): Promise<void>;
    /** `entity`, staged, as it goes into a room on another timeline than the
     * one it left at `leftAt` (#501). */
    offOldClock(entity: EncodedEntity, leftAt: number | undefined): EncodedEntity;
    /**
     * Debug: one makeNpc ship per id, loaded and encoded. Each at a random
     * point of the system with `scattered`, else near its center. `owner` is
     * asked for when all are loaded.
     */
    npcs(shipIds: readonly string[], scattered: boolean,
        owner: () => string): Promise<EncodedEntity[]>;
}

export interface PinnedCheckpoint {
    tick: number;
    entityCount: number;
    /** The state in its wire form. Costs, so only what is sent is encoded. */
    encode(): WireWorldSnapshot;
}

export interface CoreOptions {
    listener: CoreListener;
    /** How many past ticks the ring reaches back. */
    capacity: number;
    /** Shots go to the display packed, not as entities. */
    packProjectiles: boolean;
}

/**
 * Makes the core of a host. Throws if the engine cannot take the room: who
 * chose the engine then chooses another.
 *
 * Only for a host in a room. A core that cannot go on is replaced by playing
 * the ROOM's log again; there is nobody to ask for it in a session without
 * one, and whoever makes the host gives that session the standard core (the
 * constructor throws on a world without a communicator). If it turns out
 * later that there is no room to join, the host takes the standard core
 * itself, at tick 0.
 */
export type SimulationCoreFactory = (options: CoreOptions) => SimulationCore;

/** Why a host went on on the standard core although its own could go on: it is
 * in no room, and a core that may have to be replaced needs one. */
export const NO_ROOM = 'There was no room to join';
export const NOT_LET_IN = 'The room did not let you in';
