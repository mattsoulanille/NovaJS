/**
 * ============================================================================
 * The game-data fingerprint (docs/byo_data.md)
 * ============================================================================
 *
 * Two peers can share a multiplayer room only if their simulations load
 * the SAME data: the same bytes, in the same files, read in the same
 * order (the order decides which plug-in's override wins and how the
 * plug-in flag and control bits are namespaced). The fingerprint is a
 * digest of exactly that:
 *
 *   manifest = every file the loader reads, IN LOAD ORDER — the Nova
 *              Files, then each Plug-ins entry (a folder's files inside
 *              it) — as [path relative to the data root, byte size,
 *              SHA-256 of the bytes the loader reads]
 *   fingerprint = the first 32 hex digits of SHA-256 over the manifest's
 *              canonical JSON
 *
 * "The bytes the loader reads" is the data fork for a .ndat / .npif /
 * .rez file and the resource fork otherwise (read_nova_file.ts forkFor).
 * A file the source cannot read (a Mac resource-fork plug-in in a
 * browser, an unstat-able entry) is listed by name, flagged unreadable,
 * with no hash: it loads nothing, but two folders that differ only in it
 * still differ. The title music and race movies (.mp3 / .mov) are not
 * game data and are left out, exactly as the loader leaves them out.
 *
 * The plan below walks the folders the way IDSpaceHandler does (same
 * dotfile filter, same comparePluginNames sort, same plug-in folder rule)
 * and data_fingerprint_test.ts pins the plan's order to the order the
 * loader actually read in. The server computes the fingerprint over its
 * Nova_Data with the node source; a browser computes it over the picked
 * folder; equal files give equal fingerprints.
 */
import { Fork, NovaDataSource } from "./data_source.js";
import {
    DEFAULT_SUB_PATHS, NOT_DATA_EXTENSIONS, NovaSubPaths, readdir,
    resolvePluginEntries, comparePluginNames,
} from "./id_space_handler.js";
import { forkFor } from "./read_nova_file.js";
import { extnamePath, joinPath, relativePath } from "./posix_path.js";

/** Bumped if the manifest's meaning ever changes. */
export const DATA_FINGERPRINT_VERSION = 1;

/** One file the loader will read, in load order. */
export interface PlannedDataFile {
    /** The path in the source's namespace (what readFile takes). */
    readonly path: string;
    /** '/'-separated, relative to the data root: "Plug-ins/arpia/ARPIA2 - Data 1". */
    readonly relativePath: string;
    readonly fork: Fork;
    /** Set when the entry could not even be stat'ed (it loads nothing). */
    readonly unreadable?: boolean;
}

/** One manifest line. */
export interface DataManifestFile {
    readonly path: string;
    readonly size: number;
    /** Hex SHA-256 of the bytes the loader reads; absent when unreadable. */
    readonly sha256?: string;
}

export interface DataManifest {
    readonly version: number;
    readonly files: readonly DataManifestFile[];
}

export interface DataFingerprint {
    readonly fingerprint: string;
    readonly manifest: DataManifest;
}

/**
 * The files the loader will read under `novaPath`, in the order it reads
 * them. Rejects like the loader on a missing Nova Files folder and on a
 * plug-in name conflict (PluginPrefixConflictError).
 */
export async function planDataFiles(source: NovaDataSource, novaPath: string,
    { novaFiles, novaPlugins }: NovaSubPaths = DEFAULT_SUB_PATHS):
    Promise<PlannedDataFile[]> {
    const plan: PlannedDataFile[] = [];
    const add = (p: string, unreadable = false) => {
        if (NOT_DATA_EXTENSIONS.has(extnamePath(p).toLowerCase())) {
            return;
        }
        plan.push({
            path: p,
            relativePath: relativePath(novaPath, p),
            fork: forkFor(p),
            ...(unreadable ? { unreadable } : {}),
        });
    };

    const novaFilesPath = joinPath(novaPath, novaFiles);
    if (!(await source.isDirectory(novaFilesPath))) {
        throw new Error("Nova Files must be a directory. Got " + novaFilesPath + " instead");
    }
    for (const name of (await readdir(source, novaFilesPath)).sort(comparePluginNames)) {
        add(joinPath(novaFilesPath, name));
    }

    if (novaPlugins === null) {
        return plan;
    }
    const pluginsPath = joinPath(novaPath, novaPlugins);
    for (const entry of await resolvePluginEntries(pluginsPath, source)) {
        if (entry.statError !== undefined) {
            add(entry.path, true);
        } else if (entry.isDirectory) {
            const names = (await readdir(source, entry.path)).sort(comparePluginNames);
            for (const name of names) {
                const filePath = joinPath(entry.path, name);
                // One level only, like IDSpaceHandler.addDirectory.
                if (await source.isDirectory(filePath).catch(() => false)) {
                    continue;
                }
                add(filePath);
            }
        } else {
            add(entry.path);
        }
    }
    return plan;
}

/** Hex SHA-256 of `bytes` (WebCrypto: node 19+ and every browser). */
export async function sha256Hex(bytes: ArrayBuffer | Uint8Array): Promise<string> {
    const digest = await globalThis.crypto.subtle.digest("SHA-256",
        bytes as unknown as ArrayBuffer);
    return [...new Uint8Array(digest)]
        .map(b => b.toString(16).padStart(2, "0")).join("");
}

/**
 * How to hash one planned file: by default read it from the source and
 * hash the bytes. A browser passes a cached hasher (keyed by name, size
 * and modification time) so an unchanged folder is not re-read.
 * Resolves undefined when the file cannot be read.
 */
export type DataFileHasher = (file: PlannedDataFile) =>
    Promise<{ size: number, sha256: string } | undefined>;

export function sourceHasher(source: NovaDataSource): DataFileHasher {
    return async file => {
        let bytes: ArrayBuffer;
        try {
            bytes = await source.readFile(file.path, file.fork);
        } catch {
            return undefined;
        }
        return { size: bytes.byteLength, sha256: await sha256Hex(bytes) };
    };
}

/** The manifest and fingerprint of a planned file list. */
export async function fingerprintDataFiles(plan: readonly PlannedDataFile[],
    hash: DataFileHasher): Promise<DataFingerprint> {
    const files: DataManifestFile[] = [];
    for (const file of plan) {
        const hashed = file.unreadable ? undefined : await hash(file);
        files.push(hashed
            ? { path: file.relativePath, size: hashed.size, sha256: hashed.sha256 }
            : { path: file.relativePath, size: 0 });
    }
    const manifest: DataManifest = { version: DATA_FINGERPRINT_VERSION, files };
    return { fingerprint: await manifestFingerprint(manifest), manifest };
}

/** The fingerprint of a manifest: order-sensitive, canonical. */
export async function manifestFingerprint(manifest: DataManifest): Promise<string> {
    const canonical = JSON.stringify([manifest.version,
        manifest.files.map(f => [f.path, f.size, f.sha256 ?? null])]);
    return (await sha256Hex(new TextEncoder().encode(canonical))).slice(0, 32);
}

/** Plans, reads and hashes everything under `novaPath`. */
export async function computeDataFingerprint(source: NovaDataSource,
    novaPath: string, subPaths: NovaSubPaths = DEFAULT_SUB_PATHS,
    hash: DataFileHasher = sourceHasher(source)): Promise<DataFingerprint> {
    return fingerprintDataFiles(
        await planDataFiles(source, novaPath, subPaths), hash);
}

/** How two manifests differ, by file path. */
export interface DataManifestDiff {
    /** In both, with different bytes. */
    readonly changed: readonly string[];
    /** Only in `mine`. */
    readonly onlyMine: readonly string[];
    /** Only in `theirs`. */
    readonly onlyTheirs: readonly string[];
    /** Same files, same bytes, read in a different order. */
    readonly reordered: boolean;
}

export function diffDataManifests(mine: DataManifest, theirs: DataManifest):
    DataManifestDiff {
    const theirsByPath = new Map(theirs.files.map(f => [f.path, f]));
    const mineByPath = new Map(mine.files.map(f => [f.path, f]));
    const changed: string[] = [];
    const onlyMine: string[] = [];
    for (const file of mine.files) {
        const other = theirsByPath.get(file.path);
        if (!other) {
            onlyMine.push(file.path);
        } else if (other.sha256 !== file.sha256 || other.size !== file.size) {
            changed.push(file.path);
        }
    }
    const onlyTheirs = theirs.files.filter(f => !mineByPath.has(f.path))
        .map(f => f.path);
    const reordered = changed.length === 0 && onlyMine.length === 0
        && onlyTheirs.length === 0
        && mine.files.some((f, i) => theirs.files[i]?.path !== f.path);
    return { changed, onlyMine, onlyTheirs, reordered };
}

/**
 * A readable account of a diff, one line per group, for the player:
 *   Different version: Plug-ins/Nuke.rez
 *   Only you have: Plug-ins/Star Wars Mod.rez
 *   Only the room has: Plug-ins/arpia/ARPIA2 - Data 1.rez
 * `limit` caps the names listed per group ("... and 3 more").
 */
export function describeDataManifestDiff(diff: DataManifestDiff,
    { mine = "you", theirs = "the room", limit = 8 }:
        { mine?: string, theirs?: string, limit?: number } = {}): string[] {
    const list = (names: readonly string[]) =>
        names.slice(0, limit).join(", ")
        + (names.length > limit ? `, and ${names.length - limit} more` : "");
    const lines: string[] = [];
    if (diff.changed.length > 0) {
        lines.push(`Different version: ${list(diff.changed)}`);
    }
    if (diff.onlyMine.length > 0) {
        lines.push(`Only ${mine} ${mine === "you" ? "have" : "has"}: ${list(diff.onlyMine)}`);
    }
    if (diff.onlyTheirs.length > 0) {
        lines.push(`Only ${theirs} has: ${list(diff.onlyTheirs)}`);
    }
    if (diff.reordered) {
        lines.push("The same files, loaded in a different order.");
    }
    return lines;
}
