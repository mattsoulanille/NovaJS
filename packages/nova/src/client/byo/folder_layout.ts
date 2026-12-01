/**
 * ============================================================================
 * Finding the Nova files in the folder the player picked (docs/byo_data.md)
 * ============================================================================
 *
 * THE LAYOUT RULE. The original game's folder holds a `Nova Files` folder
 * (the data) and, optionally, a `Plug-ins` folder beside it. The player
 * may pick:
 *
 *   1. that folder (it has a child named "Nova Files", any case)
 *          -> Nova Files from it, Plug-ins from its "Plug-ins" child (any
 *             case) if there is one;
 *   2. the Nova Files folder itself (named "Nova Files", or holding .ndat
 *      files directly)
 *          -> Nova Files only. A browser cannot see a picked folder's
 *             parent, so no plug-ins load; the player is told to pick
 *             the folder above it for them;
 *   3. the folder ABOVE the game's folder (exactly one child folder has a
 *      "Nova Files" child)
 *          -> rule 1 on that child, with a note naming it.
 *
 * Anything else is an error that says what to pick. Inside, the loader's
 * own rules apply unchanged (id_space_handler.ts): Nova Files' files; each
 * Plug-ins file is a plug-in, each Plug-ins folder one plug-in made of the
 * files directly inside it. The files are listed under the CANONICAL names
 * "Nova Files/..." and "Plug-ins/...", whatever case the player's folders
 * use, so the data fingerprint (multiplayer) does not depend on it.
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

function childDirectory(list: readonly (FileLike | DirectoryLike)[], name: string):
    DirectoryLike | undefined {
    const lower = name.toLowerCase();
    return list.find((h): h is DirectoryLike =>
        h.kind === 'directory' && h.name.toLowerCase() === lower);
}

function looksLikeNovaFiles(dir: DirectoryLike,
    list: readonly (FileLike | DirectoryLike)[]): boolean {
    return dir.name.toLowerCase() === NOVA_FILES.toLowerCase()
        || list.some(h => h.kind === 'file' && h.name.toLowerCase().endsWith('.ndat'));
}

/** Applies the layout rule (see the header) to the picked folder. */
export async function detectFolderLayout(picked: DirectoryLike): Promise<FolderLayout> {
    const list = await children(picked);
    const novaFiles = childDirectory(list, NOVA_FILES);
    if (novaFiles) {
        return { novaFiles, plugIns: childDirectory(list, PLUG_INS), notes: [] };
    }
    if (looksLikeNovaFiles(picked, list)) {
        return {
            novaFiles: picked,
            notes: [`You picked the "${picked.name}" folder itself, so no plug-ins `
                + 'are loaded. To load plug-ins too, pick the folder that holds '
                + 'Nova Files and Plug-ins.'],
        };
    }
    const games: DirectoryLike[] = [];
    for (const child of list) {
        if (child.kind !== 'directory') {
            continue;
        }
        const inner = await children(child);
        if (childDirectory(inner, NOVA_FILES)) {
            games.push(child);
        }
    }
    if (games.length === 1) {
        const layout = await detectFolderLayout(games[0]);
        return { ...layout, notes: [`Using "${games[0].name}" inside the folder you picked.`, ...layout.notes] };
    }
    if (games.length > 1) {
        throw new FolderLayoutError(`"${picked.name}" holds more than one EV Nova folder (`
            + games.map(g => `"${g.name}"`).join(', ') + '). Pick the one to play.');
    }
    throw new FolderLayoutError(`There is no Nova Files folder in "${picked.name}". `
        + 'Pick your EV Nova folder: the one that holds Nova Files (and Plug-ins).');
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
                await addFile(child, `${PLUG_INS}/${child.name}`);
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
