/**
 * ============================================================================
 * A scenario's files, as the loader will see them (docs/byo_data.md)
 * ============================================================================
 *
 * Which folders make up a scenario is scenario_library.ts's (the layout
 * rules: a game folder, a library of them, the base Nova Files). Given
 * those folders, this lists their files the way the loader reads a
 * Nova_Data folder (id_space_handler.ts): Nova Files' files; each Plug-ins
 * file is a plug-in, each Plug-ins folder one plug-in made of the files
 * directly inside it. The files are listed under the CANONICAL names
 * "Nova Files/..." and "Plug-ins/...", whatever the player's folders are
 * called ("Plug-Ins", "Nova Plug-ins"), so nothing downstream depends on it.
 *
 * Works on anything shaped like a FileSystemDirectoryHandle, so specs can
 * hand it a fake tree.
 */
import type { BlobDataEntry } from 'novaparse/data_source';

export interface FileLike {
    readonly kind: 'file';
    readonly name: string;
    getFile(): Promise<Blob & { lastModified?: number }>;
}

export interface DirectoryLike {
    readonly kind: 'directory';
    readonly name: string;
    entries(): AsyncIterable<[string, FileLike | DirectoryLike]>;
}

export const NOVA_FILES = 'Nova Files';
export const PLUG_INS = 'Plug-ins';

export class FolderLayoutError extends Error {
    constructor(message: string) {
        super(message);
        this.name = 'FolderLayoutError';
    }
}

export interface FolderLayout {
    readonly novaFiles: DirectoryLike;
    readonly plugIns?: DirectoryLike;
    /**
     * Load the files lying directly in Plug-ins as ONE plug-in of this name
     * (as if they were in a folder "Plug-ins/<name>/"), sharing its ids and
     * Require/Contribute bits. For a game shipped as several plug-in files
     * (Polycon: 12 files whose ships and graphics refer to each other's new
     * ids; scenario_library.ts). Folders in Plug-ins stay their own plug-ins.
     */
    readonly bundleLoosePlugins?: string;
    /** What the player should know about how the folder was read. */
    readonly notes: readonly string[];
}

async function children(dir: DirectoryLike): Promise<(FileLike | DirectoryLike)[]> {
    const out: (FileLike | DirectoryLike)[] = [];
    for await (const [, handle] of dir.entries()) {
        out.push(handle);
    }
    return out;
}

/**
 * Every file the loader may read, as blob-source entries under the
 * canonical folder names (see the header). Dot-files are left out (the
 * loader would skip them); so are folders deeper than the loader looks.
 */
export async function listFolderFiles(layout: FolderLayout): Promise<BlobDataEntry[]> {
    const entries: BlobDataEntry[] = [];
    const addFile = async (handle: FileLike, path: string) => {
        if (handle.name.startsWith('.')) {
            return;
        }
        const file = await handle.getFile();
        entries.push({ path, data: file, lastModified: file.lastModified });
    };
    for (const child of await children(layout.novaFiles)) {
        if (child.kind === 'file') {
            await addFile(child, `${NOVA_FILES}/${child.name}`);
        }
    }
    if (layout.plugIns) {
        for (const child of await children(layout.plugIns)) {
            if (child.name.startsWith('.')) {
                continue;
            }
            if (child.kind === 'file') {
                await addFile(child, layout.bundleLoosePlugins === undefined
                    ? `${PLUG_INS}/${child.name}`
                    : `${PLUG_INS}/${layout.bundleLoosePlugins}/${child.name}`);
            } else {
                for (const inner of await children(child)) {
                    if (inner.kind === 'file') {
                        await addFile(inner, `${PLUG_INS}/${child.name}/${inner.name}`);
                    }
                }
            }
        }
    }
    return entries;
}
