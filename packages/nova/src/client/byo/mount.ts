/**
 * Mounting the player's own EV Nova folder (docs/byo_data.md): read the
 * folder's layout, list its files, and compute the data fingerprint (a
 * digest of the resources the loader loads) — reading and digesting only
 * files whose (path, size, modification time) the cache does not know, so
 * an unchanged folder mounts without reading a byte of it. Only resource
 * maps are read here; the parse worker does the parsing.
 */
import { BlobDataEntry, BlobDataSource } from 'novaparse/data_source';
import {
    buildDataContents, DataFileDigester, digestFileBytes, PlannedDataFile, planDataFiles,
    ResourceDigest, sha256Hex, summarizeDataContents,
} from 'novaparse/data_fingerprint';
import { MODEL_RESOURCE, modelNumber } from 'novaparse/plugin_models';
import type { PluginResources } from 'novaparse/data_manifest';
import type { NovaSubPaths } from 'novaparse/id_space_handler';
import type { DataFingerprintJson } from '../../common/game_data_routes.js';
import {
    FolderLayout, FolderLayoutError, listFolderFiles, NOVA_FILES, PLUG_INS,
} from './folder_layout.js';
import { hashKey, loadHashes, saveHashes } from './folder_store.js';

export interface MountedFolder {
    /** The scenario's name (its folder's): also its id for per-scenario pilots. */
    readonly name: string;
    readonly entries: BlobDataEntry[];
    readonly source: BlobDataSource;
    readonly subPaths: NovaSubPaths;
    readonly fingerprint: DataFingerprintJson;
    /**
     * What the service worker keeps the parsed answers under: the
     * fingerprint, and with 3D models also which files those are. They are
     * no part of the fingerprint, as players with different ones share a
     * room, but the answers change with them.
     */
    readonly cacheKey: string;
    /** Each plug-in's loaded resources (to name the ones that differ). */
    readonly contents: PluginResources;
    /** How the folder was read (layout notes), for the player. */
    readonly notes: readonly string[];
    /** Plug-ins this browser cannot read (Mac resource-fork files). */
    readonly unsupported: readonly string[];
    /**
     * Files that are not loaded and need no warning: not game data by name
     * (readmes, pictures, archives), or data that is not EV Nova resources.
     */
    readonly skipped: readonly string[];
    readonly timings: {
        readonly scanMs: number,
        readonly fingerprintMs: number,
        /** Files read and digested (not in the digest cache). */
        readonly hashedFiles: number,
        readonly hashedBytes: number,
        readonly cachedFiles: number,
    };
}

/**
 * A scenario's files, listed and planned, with what the digest cache
 * already knows: everything up to (not including) reading any file.
 */
export interface ListedScenario {
    readonly name: string;
    readonly layout: FolderLayout;
    readonly entries: BlobDataEntry[];
    readonly source: BlobDataSource;
    readonly subPaths: NovaSubPaths;
    readonly plan: readonly PlannedDataFile[];
    /** Planned path -> its digest cache key (path, size, modification time). */
    readonly keys: ReadonlyMap<string, string>;
    readonly sizes: ReadonlyMap<string, number>;
    /** Cache key -> the file's resource digests (JSON), for the keys it knows. */
    readonly cached: ReadonlyMap<string, string>;
    /**
     * Files that must be read to fingerprint the scenario (not in the
     * digest cache): more than none means a cold mount, which will parse
     * too, so boot.ts starts the parse worker at once, alongside.
     */
    readonly uncachedFiles: number;
    readonly scanMs: number;
}

/** Files digested at once while fingerprinting (each is read whole). */
const DIGEST_CONCURRENCY = 4;

/**
 * Lists and plans one scenario (scenario_library.ts layout), and looks its
 * files up in the digest cache; fingerprintScenario finishes the mount.
 */
export async function listScenario(name: string, layout: FolderLayout):
    Promise<ListedScenario> {
    const start = performance.now();
    const entries = await listFolderFiles(layout);
    const source = new BlobDataSource(entries, `your scenario "${name}"`);
    const subPaths: NovaSubPaths = {
        novaFiles: NOVA_FILES,
        // The loader requires a Plug-ins folder when it is named; an
        // empty or absent one is the same as none (and fingerprints the
        // same as the server's empty one).
        novaPlugins: entries.some(e => e.path.startsWith(PLUG_INS + '/'))
            ? PLUG_INS : null,
    };
    const plan = await planDataFiles(source, '', subPaths);
    const keys = new Map<string, string>();
    const sizes = new Map<string, number>();
    for (const file of plan) {
        const entry = source.entry(file.path);
        if (entry) {
            const size = entry.data instanceof Blob ? entry.data.size : entry.data.byteLength;
            sizes.set(file.path, size);
            keys.set(file.path, hashKey(file.relativePath, size, entry.lastModified ?? 0));
        }
    }
    // Game data that is ALL Mac resource-fork files (Ashen Galaxy's Nova
    // Files in its app bundle): nothing a browser can load. Say so here,
    // rather than as whatever the empty data set fails at later.
    const core = plan.filter(f => f.path.startsWith(NOVA_FILES + '/'));
    const macCore = core.filter(f => f.fork === 'resource' && sizes.get(f.path) === 0);
    if (core.length > 0 && macCore.length === core.length) {
        throw new FolderLayoutError(`The game data of "${name}" is in Mac resource-fork `
            + `files (${core.length}, such as "${macCore[0].relativePath.split('/').pop()}"), which a `
            + 'browser cannot read. Convert them to Windows .rez files (for example '
            + 'with plugconvert -rez) and put those in the scenario\'s Nova Files.');
    }
    // The cache holds each file's resource digests (JSON), so a warm
    // mount reads no file at all.
    const cached = await loadHashes([...keys.values()]);
    const uncachedFiles = plan.filter(file => needsReading(file, keys, sizes, cached)).length;
    return {
        name, layout, entries, source, subPaths, plan, keys, sizes, cached,
        uncachedFiles, scanMs: performance.now() - start,
    };
}

/** See {@link MountedFolder.cacheKey}. `packed`: the models inside resource
 * files. */
async function cacheKeyOf(fingerprint: string, entries: readonly BlobDataEntry[],
    packed: readonly string[]): Promise<string> {
    const models = entries
        .filter(({ path }) => modelNumber(path.split('/').pop()!) !== undefined)
        .map(({ path, data, lastModified }) => hashKey(path,
            data instanceof Blob ? data.size : data.byteLength, lastModified ?? 0))
        .concat(packed)
        .sort();
    return models.length === 0 ? fingerprint : `${fingerprint}-${(await sha256Hex(
        new TextEncoder().encode(JSON.stringify(models)))).slice(0, 16)}`;
}

function isMacForkFile(file: PlannedDataFile, sizes: ReadonlyMap<string, number>): boolean {
    // A Mac resource-fork plug-in: no bytes this browser can read.
    return file.fork !== 'data' && sizes.get(file.path) === 0;
}

function needsReading(file: PlannedDataFile, keys: ReadonlyMap<string, string>,
    sizes: ReadonlyMap<string, number>, cached: ReadonlyMap<string, string>): boolean {
    const key = keys.get(file.path);
    return !file.unreadable && !isMacForkFile(file, sizes)
        && key !== undefined && !cached.has(key);
}

/**
 * The data fingerprint of a listed scenario: every file's resource
 * digests, from the digest cache or read and digested now — up to
 * DIGEST_CONCURRENCY files at once (the reads and the SHA-256s overlap),
 * combined in load order, so the value is the same as one at a time.
 */
export async function fingerprintScenario(listed: ListedScenario): Promise<MountedFolder> {
    const start = performance.now();
    const { name, layout, entries, source, subPaths, plan, keys, sizes, cached } = listed;
    const fresh = new Map<string, string>();
    let hashedFiles = 0;
    let hashedBytes = 0;
    const unreadable = new Set<string>();

    const read = async (file: PlannedDataFile): Promise<ResourceDigest[] | undefined> => {
        const bytes = await source.readFile(file.path, 'data');
        // Same rule as the loader (novaparse read_nova_file.ts
        // readFileResources): a data-file extension is read as one; any
        // other file only when its bytes are a resource file.
        const digests = await digestFileBytes(bytes, file.path);
        fresh.set(keys.get(file.path)!, JSON.stringify(digests ?? null));
        hashedFiles++;
        hashedBytes += bytes.byteLength;
        return digests;
    };
    // The reads start in load order, DIGEST_CONCURRENCY at a time.
    const pending = new Map<string, Promise<ResourceDigest[] | undefined>>();
    const toRead = plan.filter(file => needsReading(file, keys, sizes, cached));
    let next = 0;
    let running = 0;
    const startReads = () => {
        while (running < DIGEST_CONCURRENCY && next < toRead.length) {
            const file = toRead[next++];
            running++;
            const digest = read(file);
            pending.set(file.path, digest);
            const finished = () => {
                running--;
                startReads();
            };
            digest.then(finished, finished);
        }
    };
    startReads();

    const packedModels: string[] = [];
    const digester: DataFileDigester = async file => {
        if (isMacForkFile(file, sizes)) {
            return undefined;
        }
        const key = keys.get(file.path);
        if (!key) {
            return undefined;
        }
        const known = cached.get(key);
        const digests = known !== undefined
            ? JSON.parse(known) as ResourceDigest[] | null ?? undefined
            : await pending.get(file.path);
        if (!digests) {
            unreadable.add(file.relativePath);
        }
        for (const model of digests ?? []) {
            if (model[0] === MODEL_RESOURCE) {
                packedModels.push(JSON.stringify([file.relativePath, model]));
            }
        }
        return digests;
    };
    const { fingerprint, manifest, contents } = await summarizeDataContents(
        await buildDataContents(plan, digester));
    await saveHashes(fresh);
    const done = performance.now();

    return {
        name,
        entries,
        source,
        subPaths,
        fingerprint: {
            fingerprint,
            plugins: manifest.plugins.map(p => ({
                prefix: p.prefix, count: p.count, digest: p.digest,
                types: p.types.map(t => ({ ...t })),
            })),
        },
        cacheKey: await cacheKeyOf(fingerprint, entries, packedModels),
        contents: new Map(contents.map(c => [c.prefix, c.resources])),
        notes: layout.notes,
        unsupported: plan.filter(f => isMacForkFile(f, sizes)).map(f => f.relativePath),
        // Not game data: skipped by name (a readme, a picture...), or with
        // bytes that are no resource file, or unparseable.
        skipped: [
            ...entries.map(e => e.path).filter(p => !plan.some(f => f.path === p)
                && modelNumber(p.split('/').pop()!) === undefined),
            ...[...unreadable],
        ],
        timings: {
            scanMs: listed.scanMs,
            fingerprintMs: done - start,
            hashedFiles,
            hashedBytes,
            cachedFiles: plan.length - hashedFiles,
        },
    };
}

