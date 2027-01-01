/**
 * ============================================================================
 * The game-data fingerprint (docs/byo_data.md)
 * ============================================================================
 *
 * Two peers can share a multiplayer room only if their simulations load
 * the SAME data. The fingerprint is a digest of what the loader LOADS, not
 * of the files it loads it from, so a Mac resource-fork plug-in, its .ndat
 * copy and its .rez copy (or a top-level `Nuke` and a `Nuke/Nuke.rez`
 * folder) fingerprint alike:
 *
 *   for each plug-in in load order (the Nova Files first, as the plug-in
 *   "nova"; then every Plug-ins entry, a folder's files inside it):
 *       its namespace prefix (as resolved: pluginPrefixFor), and
 *       its resources as loaded: each (type, id, name, SHA-256 of the
 *       data), the plug-in's files merged in load order (a later file's
 *       copy of an id replaces an earlier one's, exactly as the loader's
 *       id space does), sorted by type then id;
 *   fingerprint = the first 32 hex digits of SHA-256 over the plug-ins'
 *       [prefix, digest] pairs in load order.
 *
 * WHY THIS IS THE LOAD. A plug-in's files load contiguously, so the
 * loaded id space is a fold, over the plug-ins in order, of each plug-in's
 * merged resource set (a plug-in id overrides a stock one when the stock
 * one exists, else it lives under the plug-in's prefix). The flag and
 * control-bit namespacing are functions of that id space and the prefix
 * order. So equal [prefix, resources] sequences load equal data; and a
 * change of prefix or of plug-in order changes the sequence, which is
 * exactly when moving a file between folders matters.
 *
 * Only the resource types the loader reads (NovaResourceType) count, and a
 * plug-in that loads nothing (an empty file, a Mac plug-in in a browser,
 * an unreadable entry) is left out: it changes nothing. The loader keeps no
 * resource attributes, so they are not part of it. Title music and race
 * movies (.mp3/.mov) are not game data.
 */
import { parseResourceFork, ResourceMap } from "resource_fork/parse";
import { $enum } from "ts-enum-util";
import { Fork, NovaDataSource } from "./data_source.js";
import {
    DEFAULT_SUB_PATHS, isNotDataName, NovaSubPaths, readdir,
    resolvePluginEntries, comparePluginNames,
} from "./id_space_handler.js";
import { forkFor, looksLikeResourceFile, readFileResources } from "./read_nova_file.js";
import { basenamePath, joinPath, relativePath } from "./posix_path.js";
import {
    DATA_FINGERPRINT_VERSION, DataManifest, PluginContent, PluginSummary,
    ResourceDigest, TypeSummary,
} from "./data_manifest.js";
import { MODEL_RESOURCE, NovaResourceType } from "./resource_parsers/resource_holder_base.js";

export type {
    DataManifest, DataManifestDiff, PluginContent, PluginDifference,
    PluginResources, PluginSummary, ResourceDigest, TypeSummary,
} from "./data_manifest.js";
export {
    DATA_FINGERPRINT_VERSION, describeDataManifestDiff, diffDataManifests,
    pluginLabel,
} from "./data_manifest.js";

/** One file the loader will read, in load order. */
export interface PlannedDataFile {
    /** The path in the source's namespace (what readFile takes). */
    readonly path: string;
    /** '/'-separated, relative to the data root: "Plug-ins/arpia/ARPIA2 - Data 1". */
    readonly relativePath: string;
    readonly fork: Fork;
    /** The namespace the loader reads it under ("nova" for Nova Files). */
    readonly prefix: string;
    /** Set when the entry could not even be stat'ed (it loads nothing). */
    readonly unreadable?: boolean;
}

export interface DataFingerprint {
    readonly fingerprint: string;
    readonly manifest: DataManifest;
    /** Every plug-in's resources, in load order (for resource-level diffs). */
    readonly contents: readonly PluginContent[];
}

/**
 * The files the loader will read under `novaPath`, in the order it reads
 * them, with the prefix each loads under. Rejects like the loader on a
 * missing Nova Files folder and on a plug-in name conflict
 * (PluginPrefixConflictError).
 */
export async function planDataFiles(source: NovaDataSource, novaPath: string,
    { novaFiles, novaPlugins }: NovaSubPaths = DEFAULT_SUB_PATHS):
    Promise<PlannedDataFile[]> {
    const plan: PlannedDataFile[] = [];
    const add = (p: string, prefix: string, unreadable = false) => {
        if (isNotDataName(basenamePath(p))) {
            return;
        }
        plan.push({
            path: p,
            relativePath: relativePath(novaPath, p),
            fork: forkFor(p),
            prefix,
            ...(unreadable ? { unreadable } : {}),
        });
    };

    const novaFilesPath = joinPath(novaPath, novaFiles);
    if (!(await source.isDirectory(novaFilesPath))) {
        throw new Error("Nova Files must be a directory. Got " + novaFilesPath + " instead");
    }
    for (const name of (await readdir(source, novaFilesPath)).sort(comparePluginNames)) {
        const filePath = joinPath(novaFilesPath, name);
        // A folder inside Nova Files is not loaded (IDSpaceHandler.addDirectory).
        if (await source.isDirectory(filePath).catch(() => false)) {
            continue;
        }
        add(filePath, "nova");
    }

    if (novaPlugins === null) {
        return plan;
    }
    const pluginsPath = joinPath(novaPath, novaPlugins);
    for (const entry of await resolvePluginEntries(pluginsPath, source)) {
        if (isNotDataName(entry.name)) {
            continue;
        }
        if (entry.statError !== undefined) {
            add(entry.path, entry.prefix, true);
        } else if (entry.isDirectory) {
            const names = (await readdir(source, entry.path)).sort(comparePluginNames);
            for (const name of names) {
                const filePath = joinPath(entry.path, name);
                // One level only, like IDSpaceHandler.addDirectory.
                if (await source.isDirectory(filePath).catch(() => false)) {
                    continue;
                }
                add(filePath, entry.prefix);
            }
        } else {
            add(entry.path, entry.prefix);
        }
    }
    return plan;
}

/** Hex SHA-256 of `bytes` (WebCrypto: node 19+ and every browser). */
export async function sha256Hex(bytes: ArrayBuffer | ArrayBufferView): Promise<string> {
    const digest = await globalThis.crypto.subtle.digest("SHA-256",
        bytes as unknown as ArrayBuffer);
    return toHex(new Uint8Array(digest));
}

function toHex(bytes: Uint8Array): string {
    let out = "";
    for (const b of bytes) {
        out += b.toString(16).padStart(2, "0");
    }
    return out;
}

/** What the loader reads (readNovaFile): the NovaResourceType types, and the
 * 3D models, which are left out of the fingerprint (buildDataContents). */
const LOADED_TYPES: ReadonlySet<string> =
    new Set([...$enum(NovaResourceType).getValues(), MODEL_RESOURCE]);

/** The resources of one parsed file that the loader reads, digested. */
export async function digestResourceMap(map: ResourceMap): Promise<ResourceDigest[]> {
    const pending: Promise<ResourceDigest>[] = [];
    for (const [type, byId] of Object.entries(map)) {
        if (!LOADED_TYPES.has(type)) {
            continue;
        }
        for (const resource of Object.values(byId)) {
            const data = resource.data;
            if (!data) {
                // A resource the container names but holds no data for:
                // the loader cannot build it either.
                continue;
            }
            pending.push(sha256Hex(new Uint8Array(data.buffer, data.byteOffset,
                data.byteLength)).then(hash =>
                    [type, resource.id, resource.name, hash.slice(0, 16)]));
        }
    }
    return Promise.all(pending);
}

/**
 * How to digest one planned file: by default read it from the source and
 * parse its resource map. A browser passes a cached digester (keyed by
 * path, size and modification time) so an unchanged folder is not re-read.
 * Resolves undefined when the file cannot be read or parsed (the loader
 * skips it).
 */
export type DataFileDigester = (file: PlannedDataFile) =>
    Promise<ResourceDigest[] | undefined>;

export function sourceDigester(source: NovaDataSource): DataFileDigester {
    return async file => {
        try {
            return await digestResourceMap(await readFileResources(source, file.path));
        } catch {
            // The loader skips it too (a Mac plug-in in a browser, a file
            // that is not a plug-in, a broken one).
            return undefined;
        }
    };
}

/**
 * A file's DATA FORK bytes -> its resources, or undefined when the loader
 * would load nothing from them: empty (a Mac plug-in, whose resources a
 * browser cannot read), not a resource file (readFileResources), or
 * unparseable. `path` decides the rule as the loader does (forkFor).
 */
export async function digestFileBytes(bytes: ArrayBuffer, path = "file.rez"):
    Promise<ResourceDigest[] | undefined> {
    if (forkFor(path) !== "data" && (bytes.byteLength === 0 || !looksLikeResourceFile(bytes))) {
        return undefined;
    }
    let map: ResourceMap;
    try {
        map = parseResourceFork(bytes);
    } catch {
        return undefined;
    }
    return digestResourceMap(map);
}

/**
 * Each plug-in's loaded resources, in load order: a plug-in's files merged
 * in load order (later copy of a type+id wins), sorted by type then id,
 * without their 3D models.
 * Plug-ins that load nothing are left out.
 */
export async function buildDataContents(plan: readonly PlannedDataFile[],
    digest: DataFileDigester): Promise<PluginContent[]> {
    const contents: PluginContent[] = [];
    let current: { prefix: string, merged: Map<string, ResourceDigest> } | undefined;
    const flush = () => {
        if (current && current.merged.size > 0) {
            contents.push({
                prefix: current.prefix,
                resources: [...current.merged.values()].sort(compareDigests),
            });
        }
    };
    for (const file of plan) {
        if (!current || current.prefix !== file.prefix) {
            flush();
            current = { prefix: file.prefix, merged: new Map() };
        }
        const resources = file.unreadable ? undefined : await digest(file);
        for (const resource of resources ?? []) {
            if (resource[0] === MODEL_RESOURCE) {
                continue; // Changes nothing the simulation reads.
            }
            current.merged.set(`${resource[0]}\u0000${resource[1]}`, resource);
        }
    }
    flush();
    return contents;
}

function compareDigests(a: ResourceDigest, b: ResourceDigest): number {
    if (a[0] !== b[0]) {
        return a[0] < b[0] ? -1 : 1;
    }
    return a[1] - b[1];
}

async function digestOf(value: unknown, digits: number): Promise<string> {
    return (await sha256Hex(new TextEncoder().encode(JSON.stringify(value))))
        .slice(0, digits);
}

/** The manifest (per-plug-in and per-type digests) and fingerprint of contents. */
export async function summarizeDataContents(contents: readonly PluginContent[]):
    Promise<DataFingerprint> {
    const plugins: PluginSummary[] = [];
    for (const { prefix, resources } of contents) {
        const byType = new Map<string, ResourceDigest[]>();
        for (const resource of resources) {
            const list = byType.get(resource[0]) ?? [];
            list.push(resource);
            byType.set(resource[0], list);
        }
        const types: TypeSummary[] = [];
        for (const [type, list] of [...byType].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)) {
            types.push({ type, count: list.length, digest: await digestOf(list, 16) });
        }
        plugins.push({
            prefix, count: resources.length,
            digest: await digestOf([prefix, resources], 32), types,
        });
    }
    const manifest: DataManifest = { version: DATA_FINGERPRINT_VERSION, plugins };
    return {
        fingerprint: await manifestFingerprint(manifest),
        manifest,
        contents,
    };
}

/** The fingerprint of a manifest: the plug-ins' prefixes and digests, in order. */
export async function manifestFingerprint(manifest: DataManifest): Promise<string> {
    return digestOf([manifest.version,
        manifest.plugins.map(p => [p.prefix, p.digest])], 32);
}

/** Plans, reads, parses and digests everything under `novaPath`. */
export async function computeDataFingerprint(source: NovaDataSource,
    novaPath: string, subPaths: NovaSubPaths = DEFAULT_SUB_PATHS,
    digest: DataFileDigester = sourceDigester(source)): Promise<DataFingerprint> {
    return summarizeDataContents(await buildDataContents(
        await planDataFiles(source, novaPath, subPaths), digest));
}
