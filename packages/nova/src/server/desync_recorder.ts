import * as crypto from "crypto";
import { constants as fsConstants } from "fs";
import * as fs from "fs/promises";
import * as path from "path";
import { WireWorldSnapshot } from "nova_ecs/plugins/snapshot_plugin";
import { ArchiveBaseline, DesyncDump, InputRecord } from "../communication/rollback_protocol.js";
import { DesyncInfo } from "../communication/rollback_relay.js";

/** How many incident directories to retain before pruning the oldest. */
const DEFAULT_MAX_INCIDENTS = 50;

/**
 * Minimum spacing between recorded incidents for one room. A peer
 * stuck diverged (e.g. mid-resync on a slow link) is re-convicted
 * every few checkpoints; the first record has all the evidence and
 * the repeats are noise (one Android session wrote 17 directories).
 */
const DEFAULT_ROOM_COOLDOWN_MS = 30_000;

/**
 * Bounds on what peers can make this write. A dump is peer-supplied
 * bytes; without these, every distinct desyncTick a peer chose was
 * another file, as large as the socket frame limit, as fast as it
 * liked. The relay already drops dumps from peers it neither convicted
 * nor asked (rollback_relay.ts); these are the disk-side bounds for
 * the ones that get through.
 */
/** Dump files per incident directory (a stuck peer re-convicted every
 * few checkpoints legitimately writes a few). */
const DEFAULT_MAX_DUMPS_PER_INCIDENT = 8;
/** Bytes per dump: the socket layer's frame limit
 * (socket_channel_server.ts MAX_PAYLOAD_BYTES), restated here so the
 * recorder is safe on its own. */
const DEFAULT_MAX_DUMP_BYTES = 16 * 1024 * 1024;
/** Total dump bytes this recorder will write in its lifetime: the hard
 * disk-fill bound, whatever the incident count. */
const DEFAULT_MAX_TOTAL_DUMP_BYTES = 512 * 1024 * 1024;
/** Maximum bytes for a single server-side incident file (baselines/log/state)
 * so a huge room never triggers OOM or blocks the server indefinitely. */
const DEFAULT_MAX_INCIDENT_FILE_BYTES = 64 * 1024 * 1024;

function yieldToEventLoop(): Promise<void> {
    if (typeof setImmediate === 'function') {
        return new Promise(resolve => setImmediate(resolve));
    }
    return new Promise(resolve => setTimeout(resolve, 0));
}

function safeJsonStringify(value: unknown, space?: number): string | undefined {
    try {
        return JSON.stringify(value, null, space);
    } catch (error) {
        console.error('DesyncRecorder failed to serialize payload:', error);
        return undefined;
    }
}

/**
 * A stable fingerprint of the game data an incident was recorded
 * under. Offline analysis replays incidents against a game-data
 * source; if that source differs from what the live session used
 * (changed plugins, a different parse), every replay conclusion is
 * suspect — the analyzer compares fingerprints and warns loudly.
 */
export function fingerprintGameData(ids: unknown): string {
    return crypto.createHash('sha256')
        .update(JSON.stringify(ids)).digest('hex').slice(0, 16);
}

/** Room ids (nova:130) and peer uuids become filesystem-safe names. */
function sanitize(name: string): string {
    return name.replace(/[^A-Za-z0-9_-]/g, '_');
}

/**
 * Create-or-truncate for writing, refusing (ELOOP) when the file itself
 * is a symlink. O_NOFOLLOW is on Linux and macOS alike; where the
 * platform lacks it (Windows) the directory check below still holds.
 */
const WRITE_NO_FOLLOW = fsConstants.O_WRONLY | fsConstants.O_CREAT
    | fsConstants.O_TRUNC | (fsConstants.O_NOFOLLOW ?? 0);

/**
 * Whether `child` lies strictly inside `parent`. Both must already be
 * realpath'd: comparing a resolved path against a lexical one fails
 * whenever a parent is a symlink (macOS /tmp -> /private/tmp), and
 * comparing two lexical ones misses a symlink that leads outside. The
 * trailing separator keeps `<root>-other` from passing as inside
 * `<root>`.
 */
function isInside(parent: string, child: string): boolean {
    const prefix = parent.endsWith(path.sep) ? parent : parent + path.sep;
    return child.startsWith(prefix);
}

/**
 * The server's black-box recorder for desyncs: each conviction gets a
 * timestamped directory under `desyncs/` holding everything offline
 * analysis (analyze_desync.mjs) needs to name the diverged entity,
 * component, and tick:
 *
 * - desync.json: the verdict — tick, all reported hashes, canonical,
 *   who was convicted, whether the archive itself was outvoted.
 * - baselines.json: the archive's retained wire baselines. Replaying
 *   the oldest over log.json reproduces the server's view of the room
 *   at any tick in the incident window.
 * - log.json: the relay's input log (the room's ground truth).
 * - client_<peer>.json: the convicted peer's uploaded state history
 *   (checkpoint wire snapshots + rollback event log), written when it
 *   arrives — moments after desync.json, since diverged peers upload
 *   before resyncing.
 */
export class DesyncRecorder {
    /** Set by the server once its game data loads (fingerprintGameData);
     * recorded with each incident so offline analysis can detect a
     * data mismatch before trusting a replay. */
    gameDataFingerprint?: string;
    /** Most recent incident directory per room, for filing uploads. */
    private latestIncident = new Map<string, string>();
    /** Wall time of the last recorded incident per room. */
    private lastRecorded = new Map<string, number>();
    /** Serializes writes so pruning never races directory creation. */
    private queue: Promise<void> = Promise.resolve();
    /** Dump files accepted per incident directory. */
    private dumpCounts = new Map<string, number>();
    /** Dump bytes accepted so far, against the lifetime budget. */
    private dumpBytes = 0;

    constructor(
        private root = path.join(process.cwd(), 'desyncs'),
        private maxIncidents = DEFAULT_MAX_INCIDENTS,
        private roomCooldownMs = DEFAULT_ROOM_COOLDOWN_MS,
        private maxDumpsPerIncident = DEFAULT_MAX_DUMPS_PER_INCIDENT,
        private maxDumpBytes = DEFAULT_MAX_DUMP_BYTES,
        private maxTotalDumpBytes = DEFAULT_MAX_TOTAL_DUMP_BYTES,
    ) { }

    /** Chains async work, reporting rather than propagating errors. */
    private enqueue(work: () => Promise<void>) {
        this.queue = this.queue.then(work).catch(error => {
            console.error('DesyncRecorder failed:', error);
        });
    }

    /**
     * Writes `name` into the incident directory `dir`, which must
     * resolve — through any symlinks — to a directory inside the
     * recorder's root. The lexical checks at the call sites stop
     * `..` in peer-supplied names; this stops a directory (or file)
     * that is itself a symlink out of the tree.
     */
    private async writeContained(dir: string, name: string, data: string) {
        await fs.mkdir(dir, { recursive: true });
        const [realRoot, realDir] = await Promise.all([
            fs.realpath(this.root), fs.realpath(dir)]);
        if (!isInside(realRoot, realDir) || path.basename(name) !== name) {
            throw new Error(`Refusing to write ${name}: ${dir} resolves `
                + `to ${realDir}, outside ${realRoot}`);
        }
        await fs.writeFile(path.join(realDir, name), data,
            { flag: WRITE_NO_FOLLOW });
    }

    recordDesync(roomId: string, info: DesyncInfo, context: {
        baselines: ArchiveBaseline[],
        log: readonly InputRecord[],
        /** The archive's per-entity hashes at the convicted tick —
         * names the archive's own diverging entity when the archive
         * is the wrong one. */
        archiveEntityHashes?: [string, string][],
        /** The archive's full live state at recording time: the
         * component-level evidence for live-archive divergence. */
        archiveState?: { tick: number, snapshot: WireWorldSnapshot },
    }) {
        // A room's repeat convictions within the cooldown are the same
        // stuck divergence; the first record holds the evidence.
        const last = this.lastRecorded.get(roomId);
        if (last !== undefined && Date.now() - last < this.roomCooldownMs) {
            console.log(`Desync in ${roomId} at tick ${info.tick} not `
                + `recorded (within the room's incident cooldown)`);
            return;
        }
        this.lastRecorded.set(roomId, Date.now());
        // Shallow-copy the arrays synchronously so later pushes/trims on the
        // live room never mutate what gets written, while deferring heavy
        // JSON.stringify of large snapshots/logs to the async queue with
        // event-loop yields so a huge room never stalls the relay clock.
        const wallTime = new Date().toISOString();
        const baselines = [...context.baselines];
        const log = [...context.log];
        const archiveEntityHashes = context.archiveEntityHashes
            ? [...context.archiveEntityHashes] : undefined;
        const archiveState = context.archiveState;
        const gameDataFingerprint = this.gameDataFingerprint;
        const dir = path.join(this.root,
            `${wallTime.replace(/[:.]/g, '-')}_`
            + `${sanitize(roomId)}_tick${info.tick}`);
        this.latestIncident.set(roomId, dir);
        this.enqueue(async () => {
            const payloads: Array<[string, () => string | undefined]> = [
                ['desync.json', () => safeJsonStringify({
                    roomId,
                    wallTime,
                    ...(gameDataFingerprint
                        ? { gameDataFingerprint } : {}),
                    ...info,
                    ...(archiveEntityHashes
                        ? { archiveEntityHashes } : {}),
                }, 2)],
                ['baselines.json', () => safeJsonStringify(baselines)],
                ['log.json', () => safeJsonStringify(log)],
                ...(archiveState
                    ? [['archive_state.json',
                        () => safeJsonStringify(archiveState)] as [string, () => string | undefined]]
                    : []),
            ];
            for (let i = 0; i < payloads.length; i++) {
                if (i > 0) {
                    await yieldToEventLoop();
                }
                const [name, serialize] = payloads[i]!;
                const data = serialize();
                if (data === undefined) {
                    continue;
                }
                if (data.length > DEFAULT_MAX_INCIDENT_FILE_BYTES) {
                    console.warn(`Skipping oversized ${name} (${data.length} bytes) `
                        + `in desync incident ${dir}`);
                    continue;
                }
                await this.writeContained(dir, name, data);
            }
            console.log(`Recorded desync incident at ${dir}`);
            await this.prune();
        });
    }

    recordClientDump(roomId: string, peerId: string, dump: DesyncDump) {
        // Check lifetime and per-incident caps BEFORE stringifying so a mass
        // desync in a large room does not burn CPU serializing excess dumps.
        if (this.dumpBytes >= this.maxTotalDumpBytes) {
            console.warn(`Dropping desync dump from ${peerId}: the `
                + `recorder's ${this.maxTotalDumpBytes}-byte lifetime dump `
                + 'budget is spent');
            return;
        }
        const existingDir = this.latestIncident.get(roomId);
        const existingCount = existingDir ? (this.dumpCounts.get(existingDir) ?? 0) : 0;
        if (existingDir && existingCount >= this.maxDumpsPerIncident) {
            console.warn(`Dropping desync dump from ${peerId}: ${existingDir} `
                + `already holds ${existingCount} dumps`);
            return;
        }
        const data = safeJsonStringify(dump);
        if (data === undefined) {
            return;
        }
        if (data.length > this.maxDumpBytes) {
            console.warn(`Dropping ${data.length}-byte desync dump from `
                + `${peerId}: over the ${this.maxDumpBytes}-byte cap`);
            return;
        }
        if (this.dumpBytes + data.length > this.maxTotalDumpBytes) {
            console.warn(`Dropping desync dump from ${peerId}: the `
                + `recorder's ${this.maxTotalDumpBytes}-byte lifetime dump `
                + 'budget is spent');
            return;
        }
        // A dump the relay solicited but that arrives after a restart
        // (no incident directory yet) still gets recorded, in its own
        // directory.
        let dir = existingDir;
        if (!dir) {
            dir = path.join(this.root,
                `${new Date().toISOString().replace(/[:.]/g, '-')}_`
                + `${sanitize(roomId)}_dump`);
            this.latestIncident.set(roomId, dir);
        }
        const count = this.dumpCounts.get(dir) ?? 0;
        if (count >= this.maxDumpsPerIncident) {
            console.warn(`Dropping desync dump from ${peerId}: ${dir} `
                + `already holds ${count} dumps`);
            return;
        }
        // Keyed by the dump's own conviction tick: a stuck peer whose
        // repeat convictions fall inside the incident cooldown uploads
        // several dumps into this directory, each describing a
        // different divergence episode — overwriting one file lost all
        // but the last (and that last one postdated the incident's
        // recorded log, making the directory self-inconsistent).
        //
        // The tick is PEER-SUPPLIED. It is typed as a number, but it
        // arrives as JSON, and path.join normalises `..` segments: a
        // string here once wrote `<root>/../../escaped.json`. Only
        // a safe integer may name the file, the joined path is checked
        // against the directory regardless, and the write itself
        // re-checks the directory's resolved path (writeContained).
        const safeTick = (value: unknown) =>
            Number.isSafeInteger(value) ? value as number : undefined;
        const tick = safeTick(dump.desyncTick) ?? safeTick(dump.tick)
            ?? 'invalid';
        const name = `client_${sanitize(peerId)}_tick${tick}.json`;
        const file = path.join(dir, name);
        if (!file.startsWith(dir + path.sep)) {
            console.error(`Refusing to write desync dump outside ${dir}: ${file}`);
            return;
        }
        this.dumpCounts.set(dir, count + 1);
        this.dumpBytes += data.length;
        this.enqueue(async () => {
            await this.writeContained(dir!, name, data);
            console.log(`Recorded desync dump from ${peerId} at ${file}`);
        });
    }

    /** Removes the oldest incident directories beyond the cap. The
     * timestamp prefix makes lexicographic order chronological. */
    private async prune() {
        const entries = (await fs.readdir(this.root, { withFileTypes: true }))
            .filter(entry => entry.isDirectory())
            .map(entry => entry.name)
            .sort();
        for (const name of entries.slice(0,
            Math.max(0, entries.length - this.maxIncidents))) {
            await fs.rm(path.join(this.root, name),
                { recursive: true, force: true });
        }
    }

    /** Resolves when all queued writes have settled (for tests). */
    flush(): Promise<void> {
        return this.queue;
    }
}
