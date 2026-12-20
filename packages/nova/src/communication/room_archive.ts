import { TimeResource } from "nova_ecs/plugins/time_plugin";
import { restoreWireWorldSnapshot, WireWorldSnapshot, wireSnapshotWorld } from "nova_ecs/plugins/snapshot_plugin";
import { World } from "nova_ecs/world";
import { deriveEntityComponents } from "../nova_plugin/core/index.js";
import { hashSimulationState } from "../nova_plugin/simulation_digest.js";
import { loadWireSnapshotGameData } from "../nova_plugin/spawn/index.js";
import { ArchiveBaseline, STATE_HASH_INTERVAL } from "./rollback_protocol.js";
import { RollbackRelay } from "./rollback_relay.js";
import { applyInputRecords, InputRecord, InputRefusal, InputRefusalResource, loadInputRecordsGameData } from "./simulation_input.js";

/** How often the archive captures a baseline: 30 seconds at 60Hz. */
const ARCHIVE_INTERVAL_TICKS = 1800;
/** How often the archive sim catches up to the relay's settled tick. */
const UPDATE_INTERVAL_MS = 1000;
/**
 * Maximum ticks stepped synchronously per turn in `update()` before
 * yielding back to the event loop. The archive shares the server's one
 * event loop with every room's relay: a busy system at 2x (the
 * 2026-11-27 nova:129 archive, 262 entities: 1.2-1.9 ms a tick on an M1
 * Max, 120 ticks per update) otherwise blocks it for 150-550 ms each
 * second, and the relay's clock, tickSyncs and socket relaying all wait.
 */
const ARCHIVE_CHUNK_TICKS = 10;
/**
 * Failed ticks (or failed baseline restores) a quarantined archive
 * tolerates before it gives up. A deterministic throw fails the same
 * tick on every rebuild, so retrying past a few attempts only loops.
 */
const MAX_ARCHIVE_FAILURES = 3;

function yieldToEventLoop(): Promise<void> {
    if (typeof setImmediate === 'function') {
        return new Promise(resolve => setImmediate(resolve));
    }
    return new Promise(resolve => setTimeout(resolve, 0));
}

/**
 * The server's periodic snapshot archive for one room: a trailing
 * simulation of the room's deterministic world, wire-snapshotted every
 * interval so joiners (and desync resyncs) reconstruct from a recent
 * baseline instead of replaying the whole log from genesis — which
 * also lets the relay trim the log behind the newest baseline,
 * bounding both costs for long-lived rooms.
 *
 * The archive never rolls back: it steps only to the relay's SETTLED
 * tick (rollback_relay.ts SETTLE_WINDOW_MS), after which every record is
 * logged, so the inputs it applies are final. Trailing the clock (rather
 * than pacing ahead like a player) costs nothing — the archive has no
 * inputs of its own — but a joiner's replay of the log since.
 *
 * A tick that throws (a system, or applying its records) leaves the
 * live world part-way through that tick, and a world stepped on from
 * there is not the log's simulation (#396). The archive's cursor is
 * therefore its own committed tick, advanced only once a whole tick
 * has completed, never the world's clock (which TimeSystem advances
 * mid-step). On a throw the archive is quarantined at once: no fresh
 * captures, no baselines, no checkpoint votes. Joiners meanwhile get
 * `latest`, the last committed baseline, plus the log after it — the
 * ordinary join path, kept valid because the log is trimmed only when
 * a baseline is published. The next update rebuilds a fresh world from
 * `latest` (or genesis, before the first baseline) and replays the
 * retained log through the normal stepping loop; refusals already
 * reported are not reported again. MAX_ARCHIVE_FAILURES failures
 * without a recovery and it gives up: it stays quarantined and stops
 * stepping, so a deterministic throw costs a few log lines, not a loop.
 */
export class RoomArchive {
    /** The newest baseline; wire it to the relay's `baseline` option. */
    latest?: ArchiveBaseline;
    /**
     * The baseline before `latest`, retained for desync incident
     * records: the divergence window a conviction implies can begin
     * before `latest` (a baseline can be captured mid-window), and
     * offline analysis must replay from a baseline at or before the
     * window's first checkpoint.
     */
    previous?: ArchiveBaseline;
    private world?: World;
    private lastBaselineTick = 0;
    private updating = false;
    private closed = false;
    /**
     * The last tick whose step completed: the archive's cursor. Ahead
     * of it, the world's clock may stand one tick on (a throw after
     * TimeSystem) over state no one should see.
     */
    private committedTick = 0;
    /**
     * Set from a failed tick until a rebuilt world has caught up:
     * `failures` counts failed ticks and restores since the last
     * healthy update.
     */
    private quarantine?: { failedTick: number, failures: number };
    /** Quarantined for good: MAX_ARCHIVE_FAILURES failures in a row. */
    private gaveUp = false;
    /**
     * Refusal reports are side effects of applying records, and a
     * rebuild applies the retained records again: every refusal at or
     * before this tick has been reported (the tick's records were all
     * applied), and `refusalsInTick` holds those already reported for
     * the tick after it, in case a throw cut its records short.
     */
    private refusalsReportedThrough = 0;
    private refusalsInTick = { tick: 0, keys: new Set<string>() };
    /**
     * The archive's simulation digests (nova_plugin/simulation_digest.ts:
     * entities plus time, RNG and id counter) at recent checkpoint
     * ticks, comparable with the checkpoint hashes peers send. The
     * archive is the log's true simulation, so these break desync
     * votes: with two disagreeing peers, majority alone cannot tell
     * which one diverged.
     */
    private recentHashes = new Map<number, string>();
    /**
     * Per-entity hashes at the same checkpoints, for incident records:
     * when the *archive* is the diverged party (it happens — a lagging
     * client's retime storms provoked it repeatedly), the combined
     * hash alone cannot name which entity its live world got wrong.
     */
    private recentEntityHashes = new Map<number, [string, string][]>();
    /**
     * Per-resource hashes (time, random, idFactory) at the same
     * checkpoints: a digest that differs while every entity matches is
     * a resource divergence, and these name which one.
     */
    private recentResourceHashes = new Map<number, [string, string][]>();
    private updateInterval?: ReturnType<typeof setInterval>;

    constructor(
        private relay: RollbackRelay,
        private makeWorld: () => Promise<World>,
        { intervalTicks = ARCHIVE_INTERVAL_TICKS, autoUpdate = true, name }: {
            intervalTicks?: number,
            autoUpdate?: boolean,
            /** Label for log lines (e.g. the room's system id). */
            name?: string,
        } = {}) {
        this.intervalTicks = intervalTicks;
        this.name = name;
        if (autoUpdate) {
            this.updateInterval = setInterval(() => {
                // A rejected update (a genesis load that outlived its
                // retries, a record this world cannot stage, a plug-in
                // system that throws on construction) must not escape
                // as an unhandled rejection: under Node's default
                // --unhandled-rejections=throw that exits the server
                // process, taking every room's relay with it. Report it
                // and keep the interval alive; the next update retries
                // from the same tick — `this.world` stays unset until
                // makeWorld succeeds, so construction is attempted again
                // from scratch. (A throw mid-tick does not land here:
                // update() quarantines and rebuilds, see the class doc.)
                this.update().catch(error => {
                    console.error(`Archive ${this.name ?? 'room'} update `
                        + `failed at tick ${this.tick}: ${error}`);
                });
            }, UPDATE_INTERVAL_MS);
        }
    }
    private readonly intervalTicks: number;
    private readonly name?: string;

    /** The last whole tick the archive simulated (its committed cursor). */
    get tick(): number {
        return this.committedTick;
    }

    /** True from a failed tick until a rebuild has caught up (or forever,
     * once it gave up): no captures, baselines or votes meanwhile. */
    get quarantined(): boolean {
        return this.quarantine !== undefined;
    }

    /** True once the archive stopped retrying (see MAX_ARCHIVE_FAILURES). */
    get gaveUpRecovery(): boolean {
        return this.gaveUp;
    }

    /**
     * The archive's hash at a checkpoint tick, if still retained — and
     * none while quarantined: its vote waits (the relay holds the
     * reports) until a rebuilt world has re-hashed the ticks.
     */
    hashAt(tick: number): string | undefined {
        if (this.quarantine) {
            return undefined;
        }
        return this.recentHashes.get(tick);
    }

    /** Per-entity hashes at a retained checkpoint, for incident records. */
    entityHashesAt(tick: number): [string, string][] | undefined {
        return this.recentEntityHashes.get(tick);
    }

    /** Per-resource hashes at a retained checkpoint, for incident records. */
    resourceHashesAt(tick: number): [string, string][] | undefined {
        return this.recentResourceHashes.get(tick);
    }

    /**
     * The live world's full wire state right now: incident records
     * (component-level archive evidence) and `fresh` join baselines
     * for cheap resyncs both use it. Memoized per tick — several
     * peers resyncing after one desync broadcast all arrive within
     * the same archive step. None while quarantined: the live world may
     * be part-way through a tick (a joiner then gets `latest`).
     */
    private lastCapture?: { tick: number, snapshot: WireWorldSnapshot };
    captureState(): { tick: number, snapshot: WireWorldSnapshot } | undefined {
        if (!this.world || this.quarantine) {
            return undefined;
        }
        if (this.lastCapture?.tick !== this.tick) {
            this.lastCapture = {
                tick: this.tick,
                snapshot: wireSnapshotWorld(this.world),
            };
        }
        return this.lastCapture;
    }

    /** The trailing sim itself, for tests and diagnostics. */
    get archiveWorld(): World | undefined {
        return this.world;
    }

    /** Retained baselines, oldest first, for desync incident records. */
    baselines(): ArchiveBaseline[] {
        return [this.previous, this.latest]
            .filter((b): b is ArchiveBaseline => b !== undefined);
    }

    /**
     * Steps the archive sim up to the relay's settled tick, applying
     * the logged inputs, and captures a baseline when the interval has
     * elapsed. Reentrancy-guarded: updates skip while one is running.
     *
     * Stepped in chunks of ARCHIVE_CHUNK_TICKS with a yield to the event
     * loop between them, which changes nothing about the world it
     * computes: the target and the records to apply are fixed before
     * the first step, and a record the relay logs during a yield, however
     * late, goes after the relay's settled tick, which never runs backwards
     * and already stood at `target` — it belongs to a later update. A
     * captureState() or hashAt() served mid-update sees the world
     * between two whole ticks, as at the end of any update.
     *
     * A tick that throws quarantines the archive (see the class doc);
     * the update then resolves, and the next one rebuilds and replays.
     */
    async update(): Promise<void> {
        if (this.updating || this.closed || this.gaveUp) {
            return;
        }
        this.updating = true;
        try {
            if (!this.world) {
                const world = await this.makeWorld();
                if (this.closed) {
                    return;
                }
                this.install(world);
            } else if (this.quarantine) {
                if (!await this.rebuild()) {
                    return;
                }
            }
            const world = this.world!;
            const target = this.relay.settledTick;
            if (this.committedTick < target) {
                const pending = this.relay.inputLog.filter(record =>
                    record.tick > this.committedTick && record.tick <= target);
                // Insertions replayed here were staged by their
                // originating peer, not by this world: stage them now
                // so applying them is synchronous.
                await loadInputRecordsGameData(world, pending);
                if (this.closed) {
                    return;
                }
                const byTick = new Map<number, InputRecord[]>();
                for (const record of pending) {
                    let list = byTick.get(record.tick);
                    if (!list) {
                        list = [];
                        byTick.set(record.tick, list);
                    }
                    list.push(record);
                }
                let steppedInChunk = 0;
                while (this.committedTick < target) {
                    const next = this.committedTick + 1;
                    try {
                        const records = byTick.get(next);
                        if (records) {
                            applyInputRecords(world, records);
                            this.refusalsReportedThrough =
                                Math.max(this.refusalsReportedThrough, next);
                        }
                        world.step();
                        const frame = world.resources.get(TimeResource)?.frame;
                        if (frame !== next) {
                            throw new Error(`the step left the clock at ${frame}`);
                        }
                    } catch (error) {
                        this.fail(next, error);
                        return;
                    }
                    this.committedTick = next;
                    if (this.lastCapture && this.lastCapture.tick !== this.tick) {
                        this.lastCapture = undefined;
                    }
                    if (this.tick % STATE_HASH_INTERVAL === 0) {
                        const hashed = hashSimulationState(world);
                        this.recentHashes.set(this.tick, hashed.hash);
                        this.recentEntityHashes.set(this.tick,
                            [...hashed.entities]);
                        this.recentResourceHashes.set(this.tick,
                            [...hashed.resources]);
                        // 40 checkpoints = 2400 ticks (~40s at 1x, ~20s at
                        // 2x), well past the relay's 10s wall-time sweep
                        // window at either speed (#371 R1).
                        const cutoff = this.tick - STATE_HASH_INTERVAL * 40;
                        for (const tick of this.recentHashes.keys()) {
                            if (tick >= cutoff) {
                                break;
                            }
                            this.recentHashes.delete(tick);
                            this.recentEntityHashes.delete(tick);
                            this.recentResourceHashes.delete(tick);
                        }
                    }
                    if (++steppedInChunk >= ARCHIVE_CHUNK_TICKS
                        && this.tick < target) {
                        steppedInChunk = 0;
                        await yieldToEventLoop();
                        if (this.closed) {
                            return;
                        }
                    }
                }
            }
            if (this.quarantine) {
                // The rebuilt world has stepped whole ticks up to the
                // relay's settled tick, past the failed one: it is the log's
                // simulation again.
                console.log(`Archive ${this.name ?? 'room'} recovered: `
                    + `the rebuilt world passed failed tick `
                    + `${this.quarantine.failedTick} and reached tick `
                    + `${this.tick}`);
                this.quarantine = undefined;
            }
            if (this.tick - this.lastBaselineTick >= this.intervalTicks) {
                // Reuse captureState() so a joiner requesting a fresh baseline
                // at this same tick shares the snapshot without re-running
                // wireSnapshotWorld synchronously.
                const baseline = this.captureState()!;
                this.previous = this.latest;
                this.latest = baseline;
                this.lastBaselineTick = this.tick;
                // Joiners reconstruct from `latest`, but desync
                // incident records replay from `previous`: trim only
                // behind it, keeping one interval of extra log. (A
                // rebuild starts from `latest` too, so it needs only
                // the log after it.)
                this.relay.trimLog(this.previous?.tick ?? 0);
                console.log(`Archived ${this.name ?? 'room'} at tick ${this.tick}`);
            }
        } finally {
            this.updating = false;
        }
    }

    /** Makes `world` the archive's live world, at its own clock's tick. */
    private install(world: World) {
        // The archive applies every logged record exactly once, in log
        // order: the one world whose authorisation drops are reported,
        // so the relay can tell the sender (#354).
        world.resources.set(InputRefusalResource,
            refusal => this.reportRefusal(refusal));
        this.world = world;
        this.committedTick = world.resources.get(TimeResource)?.frame ?? 0;
        this.lastCapture = undefined;
    }

    /**
     * Reports a refusal unless it was reported before: a rebuild
     * re-applies records whose refusals the relay already told their
     * senders about.
     */
    private reportRefusal(refusal: InputRefusal) {
        if (refusal.tick !== undefined) {
            if (refusal.tick <= this.refusalsReportedThrough) {
                return;
            }
            if (this.refusalsInTick.tick !== refusal.tick) {
                this.refusalsInTick = { tick: refusal.tick, keys: new Set() };
            }
            const key = JSON.stringify([refusal.peerId, refusal.seq ?? null,
                refusal.uuid, refusal.input]);
            if (this.refusalsInTick.keys.has(key)) {
                return;
            }
            this.refusalsInTick.keys.add(key);
        }
        this.relay.reportRefusal(refusal);
    }

    /**
     * Quarantines the archive after `failedTick` failed part-way (or a
     * rebuild's restore failed: `what` says which), or gives up once
     * failures without a recovery reach the cap.
     */
    private fail(failedTick: number, error: unknown,
        what = `tick ${failedTick}`) {
        const failures = (this.quarantine?.failures ?? 0) + 1;
        this.quarantine = { failedTick, failures };
        this.lastCapture = undefined;
        const label = `Archive ${this.name ?? 'room'}`;
        const from = this.latest
            ? `the baseline at tick ${this.latest.tick}` : 'genesis';
        if (failures >= MAX_ARCHIVE_FAILURES) {
            this.gaveUp = true;
            if (this.updateInterval !== undefined) {
                clearInterval(this.updateInterval);
            }
            console.error(`${label} gave up: ${what} failed, `
                + `${failures} failures without a recovery. It stays `
                + `quarantined at committed tick ${this.committedTick} (no `
                + `fresh baselines or checkpoint votes); joiners reconstruct `
                + `from ${from}: ${error}`, error);
        } else {
            console.error(`${label} quarantined: ${what} failed `
                + `after committed tick ${this.committedTick} (failure `
                + `${failures}/${MAX_ARCHIVE_FAILURES}); rebuilding from `
                + `${from} on the next update: ${error}`, error);
        }
    }

    /**
     * Replaces the quarantined world with a fresh one at `latest`, the
     * last committed baseline (genesis before the first: the log is
     * trimmed only behind published baselines), the way a joiner
     * reconstructs; the stepping loop then replays the retained log
     * from there. False if the archive closed meanwhile or the restore
     * failed (quarantined again). A makeWorld or staging rejection is a
     * load failure, not a simulation one: it propagates, and the next
     * update tries again, uncounted.
     */
    private async rebuild(): Promise<boolean> {
        const baseline = this.latest;
        const world = await this.makeWorld();
        if (this.closed) {
            return false;
        }
        if (baseline) {
            await loadWireSnapshotGameData(world, baseline.snapshot);
            if (this.closed) {
                return false;
            }
            try {
                restoreWireWorldSnapshot(world, baseline.snapshot,
                    deriveEntityComponents);
                const frame = world.resources.get(TimeResource)?.frame;
                if (frame !== baseline.tick) {
                    throw new Error(`the baseline restored the clock to ${frame}`);
                }
            } catch (error) {
                this.fail(this.quarantine!.failedTick, error,
                    `restoring the baseline at tick ${baseline.tick}`);
                return false;
            }
        }
        this.install(world);
        // The rebuilt world re-hashes every checkpoint after its start
        // (and keeps the retained hashes in tick order for pruning).
        for (const tick of [...this.recentHashes.keys()]) {
            if (tick > this.committedTick) {
                this.recentHashes.delete(tick);
                this.recentEntityHashes.delete(tick);
                this.recentResourceHashes.delete(tick);
            }
        }
        const quarantine = this.quarantine!;
        const replaying = this.relay.inputLog.filter(record =>
            record.tick > this.committedTick).length;
        console.log(`Archive ${this.name ?? 'room'} rebuilding from `
            + `${baseline ? `the baseline at tick ${baseline.tick}` : 'genesis'}`
            + ` after failed tick ${quarantine.failedTick} (failure `
            + `${quarantine.failures}/${MAX_ARCHIVE_FAILURES}): replaying `
            + `${replaying} retained records`);
        return true;
    }

    close() {
        this.closed = true;
        if (this.updateInterval !== undefined) {
            clearInterval(this.updateInterval);
        }
    }
}
