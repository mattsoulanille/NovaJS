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
    buildDataContents, DataFileDigester, digestFileBytes, planDataFiles,
    ResourceDigest, summarizeDataContents,
} from 'novaparse/data_fingerprint';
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

/** Lists, plans and fingerprints one scenario (scenario_library.ts layout). */
export async function mountScenario(name: string, layout: FolderLayout):
    Promise<MountedFolder> {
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
    const scanned = performance.now();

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
    const fresh = new Map<string, string>();
    let hashedFiles = 0;
    let hashedBytes = 0;
    const unreadable = new Set<string>();
    const digester: DataFileDigester = async file => {
        if (file.fork !== 'data' && sizes.get(file.path) === 0) {
            // A Mac resource-fork plug-in: no bytes this browser can read.
            return undefined;
        }
        const key = keys.get(file.path);
        if (!key) {
            return undefined;
        }
        const known = cached.get(key);
        if (known !== undefined) {
            const digests = JSON.parse(known) as ResourceDigest[] | null ?? undefined;
            if (!digests) {
                unreadable.add(file.relativePath);
            }
            return digests;
        }
        const bytes = await source.readFile(file.path, 'data');
        // Same rule as the loader (novaparse read_nova_file.ts
        // readFileResources): a data-file extension is read as one; any
        // other file only when its bytes are a resource file.
        const digests = await digestFileBytes(bytes, file.path);
        if (!digests) {
            unreadable.add(file.relativePath);
        }
        fresh.set(key, JSON.stringify(digests ?? null));
        hashedFiles++;
        hashedBytes += bytes.byteLength;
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
        contents: new Map(contents.map(c => [c.prefix, c.resources])),
        notes: layout.notes,
        unsupported: plan.filter(f => f.fork === 'resource' && sizes.get(f.path) === 0)
            .map(f => f.relativePath),
        // Not game data: skipped by name (a readme, a picture...), or with
        // bytes that are no resource file, or unparseable.
        skipped: [
            ...entries.map(e => e.path).filter(p => !plan.some(f => f.path === p)),
            ...[...unreadable],
        ],
        timings: {
            scanMs: scanned - start,
            fingerprintMs: done - scanned,
            hashedFiles,
            hashedBytes,
            cachedFiles: plan.length - hashedFiles,
        },
    };
}
