/**
 * Mounting the player's own EV Nova folder (docs/byo_data.md): read the
 * folder's layout, list its files, and compute the data fingerprint —
 * reading and hashing only files whose (path, size, modification time) the
 * hash cache does not know, so an unchanged folder mounts without reading
 * a byte of it. Nothing is parsed here; the parse worker does that.
 */
import { BlobDataEntry, BlobDataSource } from 'novaparse/data_source';
import {
    DataFileHasher, fingerprintDataFiles, planDataFiles, sha256Hex,
} from 'novaparse/data_fingerprint';
import type { NovaSubPaths } from 'novaparse/id_space_handler';
import type { DataFingerprintJson } from '../../common/game_data_routes.js';
import {
    DirectoryLike, detectFolderLayout, listFolderFiles, NOVA_FILES, PLUG_INS,
} from './folder_layout.js';
import { hashKey, loadHashes, saveHashes } from './folder_store.js';

export interface MountedFolder {
    /** The picked folder's name. */
    readonly name: string;
    readonly entries: BlobDataEntry[];
    readonly source: BlobDataSource;
    readonly subPaths: NovaSubPaths;
    readonly fingerprint: DataFingerprintJson;
    /** How the folder was read (layout notes), for the player. */
    readonly notes: readonly string[];
    /** Plug-ins this browser cannot read (Mac resource-fork files). */
    readonly unsupported: readonly string[];
    readonly timings: {
        readonly scanMs: number,
        readonly fingerprintMs: number,
        /** Files read and hashed (not in the hash cache). */
        readonly hashedFiles: number,
        readonly hashedBytes: number,
        readonly cachedFiles: number,
    };
}

export async function mountFolder(picked: DirectoryLike): Promise<MountedFolder> {
    const start = performance.now();
    const layout = await detectFolderLayout(picked);
    const entries = await listFolderFiles(layout);
    const source = new BlobDataSource(entries, `your folder "${picked.name}"`);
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
    for (const file of plan) {
        const entry = source.entry(file.path);
        if (entry && file.fork === 'data') {
            const size = entry.data instanceof Blob ? entry.data.size : entry.data.byteLength;
            keys.set(file.path, hashKey(file.relativePath, size, entry.lastModified ?? 0));
        }
    }
    const cached = await loadHashes([...keys.values()]);
    const fresh = new Map<string, string>();
    let hashedFiles = 0;
    let hashedBytes = 0;
    const hasher: DataFileHasher = async file => {
        if (file.fork !== 'data') {
            // A Mac resource-fork plug-in: no bytes this browser can read.
            return undefined;
        }
        const key = keys.get(file.path);
        const entry = source.entry(file.path);
        if (!key || !entry) {
            return undefined;
        }
        const size = Number(key.split('\n')[1]);
        const known = cached.get(key);
        if (known !== undefined) {
            return { size, sha256: known };
        }
        const bytes = await source.readFile(file.path, 'data');
        const sha256 = await sha256Hex(bytes);
        fresh.set(key, sha256);
        hashedFiles++;
        hashedBytes += bytes.byteLength;
        return { size: bytes.byteLength, sha256 };
    };
    const { fingerprint, manifest } = await fingerprintDataFiles(plan, hasher);
    await saveHashes(fresh);
    const done = performance.now();

    return {
        name: picked.name,
        entries,
        source,
        subPaths,
        fingerprint: { fingerprint, files: [...manifest.files] },
        notes: layout.notes,
        unsupported: plan.filter(f => f.fork === 'resource').map(f => f.relativePath),
        timings: {
            scanMs: scanned - start,
            fingerprintMs: done - scanned,
            hashedFiles,
            hashedBytes,
            cachedFiles: plan.length - hashedFiles,
        },
    };
}
