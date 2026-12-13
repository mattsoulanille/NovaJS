import * as crypto from "crypto";
import { constants as fsConstants } from "fs";
import * as fs from "fs/promises";
import * as path from "path";
import { WireWorldSnapshot } from "nova_ecs/plugins/snapshot_plugin";
import {
    DATA_FINGERPRINT_VERSION, describeDataManifestDiff, diffDataManifests,
} from "novaparse/data_manifest";
import {
    ArchiveBaseline, DataDeclaration, DesyncDump, InputRecord,
} from "../communication/rollback_protocol.js";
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
 * The LEGACY game-data fingerprint: a digest of the id lists alone.
 * Incidents recorded before the content fingerprint carry this (with no
 * `gameDataFingerprintKind`); the analyzer still computes it to read
 * them, but an id-only match proves little: a resource replaced under
 * the same id hashes alike (#407).
 */
export function fingerprintGameData(ids: unknown): string {
    return crypto.createHash('sha256')
        .update(JSON.stringify(ids)).digest('hex').slice(0, 16);
}

/**
 * What `gameDataFingerprintKind` says of a record's fingerprint: the
 * content fingerprint of novaparse data_fingerprint.ts (a digest of the
 * resources the loader loads, in effective order: the value the relay's
 * data gate compares), under its scheme version. A record without the
 * field is an older, id-only one (fingerprintGameData).
 */
export const GAME_DATA_FINGERPRINT_KIND = `content-v${DATA_FINGERPRINT_VERSION}`;

/** The game-data fields of an incident's desync.json. */
export interface IncidentGameData {
    /** The content fingerprint (`gameDataFingerprintKind` set), or in an
     * older record the id-only fingerprintGameData digest. */
    gameDataFingerprint?: string;
    gameDataFingerprintKind?: string;
    /** The per-plug-in digests behind the fingerprint, so a mismatch
     * can name the plug-in and resource types that differ. */
    gameDataPlugins?: DataDeclaration['plugins'];
}

/**
 * How the game data an incident was recorded under compares with what
 * a replay would use now:
 * - match: equal content fingerprints;
 * - mismatch: the data provably differs (its content, or even its ids);
 * - weaker: nothing shows a difference, but the content was not
 *   compared (an id-only record, another fingerprint scheme, or a
 *   server that serves no content fingerprint);
 * - unrecorded: the incident names no game data.
 */
export interface GameDataComparison {
    status: 'match' | 'mismatch' | 'weaker' | 'unrecorded';
    lines: string[];
}

const UNRECORDED = 'The incident records no game-data fingerprint: '
    + 'the replay\'s data is unverified.';

/**
 * Compares an incident's recorded game data with the server's current
 * data (`declaration`: its /gameData/dataFingerprint.json; `ids`: its id
 * lists, for older id-only records). analyze_desync.mjs prints the
 * result before trusting a replay.
 */
export function compareIncidentGameData(record: IncidentGameData,
    server: { declaration?: DataDeclaration, ids?: unknown }): GameDataComparison {
    const recorded = record.gameDataFingerprint;
    const kind = record.gameDataFingerprintKind;
    if (kind === undefined) {
        // An older record: the id-only digest, or a placeholder (a
        // relay-only server wrote 'none (relay-only server)').
        if (!recorded || !/^[0-9a-f]{16}$/.test(recorded)) {
            return { status: 'unrecorded', lines: [UNRECORDED] };
        }
        if (server.ids === undefined) {
            return {
                status: 'weaker', lines: [`The incident has an id-only game-data `
                    + `fingerprint (${recorded}) and the server's ids are unknown: `
                    + `not compared.`],
            };
        }
        const now = fingerprintGameData(server.ids);
        return now === recorded ? {
            status: 'weaker', lines: [`Game data ids match the incident's `
                + `(${recorded}): id-only, content not compared (a resource `
                + `changed under the same id would not show).`],
        } : {
            status: 'mismatch', lines: [`The incident was recorded under game-data `
                + `ids ${recorded}, but the server now serves ids ${now} (an `
                + `id-only record: the resource sets differ).`],
        };
    }
    if (!recorded) {
        return { status: 'unrecorded', lines: [UNRECORDED] };
    }
    if (kind !== GAME_DATA_FINGERPRINT_KIND) {
        return {
            status: 'weaker', lines: [`The incident's game-data fingerprint `
                + `${recorded} is of kind ${kind}, and this build computes `
                + `${GAME_DATA_FINGERPRINT_KIND}: content not compared.`],
        };
    }
    if (!server.declaration) {
        return {
            status: 'weaker', lines: [`The server serves no content fingerprint `
                + `(a relay-only server?): the incident's ${recorded} was not `
                + `compared.`],
        };
    }
    const now = server.declaration.fingerprint;
    if (now === recorded) {
        return {
            status: 'match',
            lines: [`Game data content fingerprint matches the incident's (${recorded}).`],
        };
    }
    const diff = record.gameDataPlugins ? describeDataManifestDiff(diffDataManifests(
        { version: DATA_FINGERPRINT_VERSION, plugins: server.declaration.plugins },
        { version: DATA_FINGERPRINT_VERSION, plugins: record.gameDataPlugins }),
        { mine: 'the server now', theirs: 'the incident' }) : [];
    return {
        status: 'mismatch', lines: [`The incident was recorded under game data `
            + `${recorded}, but the server now serves ${now}.`, ...diff],
    };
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
 *   who was convicted, whether the archive itself was outvoted — and
 *   the content fingerprint of the room's game data (IncidentGameData).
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
    /**
     * The server's own game data (its DataDeclaration: the content
     * fingerprint the relay's data gate pins archived rooms to), set by
     * the server once its data loads. Recorded with an incident whose
     * room is pinned to no data, so offline analysis can detect a data
     * mismatch before trusting a replay. A relay-only server has none.
     */
    gameData?: DataDeclaration;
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
        /** The archive's per-resource hashes (time, random, idFactory)
         * at the convicted tick: a digest that differs while every
         * entity matches is a resource divergence, and these name it. */
        archiveResourceHashes?: [string, string][],
        /** The archive's full live state at recording time: the
         * component-level evidence for live-archive divergence. */
        archiveState?: { tick: number, snapshot: WireWorldSnapshot },
        /** The game data the room is pinned to (RelayRegistry.roomData),
         * if any; otherwise the server's own (`gameData`) is recorded. */
        data?: DataDeclaration,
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
        const archiveResourceHashes = context.archiveResourceHashes
            ? [...context.archiveResourceHashes] : undefined;
        const archiveState = context.archiveState;
        const data = context.data ?? this.gameData;
        const gameData: IncidentGameData = data ? {
            gameDataFingerprint: data.fingerprint,
            gameDataFingerprintKind: GAME_DATA_FINGERPRINT_KIND,
            gameDataPlugins: data.plugins,
        } : {};
        const dir = path.join(this.root,
            `${wallTime.replace(/[:.]/g, '-')}_`
            + `${sanitize(roomId)}_tick${info.tick}`);
        this.latestIncident.set(roomId, dir);
        this.enqueue(async () => {
            const payloads: Array<[string, () => string | undefined]> = [
                ['desync.json', () => safeJsonStringify({
                    roomId,
                    wallTime,
                    ...gameData,
                    ...info,
                    ...(archiveEntityHashes
                        ? { archiveEntityHashes } : {}),
                    ...(archiveResourceHashes
                        ? { archiveResourceHashes } : {}),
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
