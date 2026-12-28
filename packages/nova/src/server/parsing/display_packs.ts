import * as fs from "fs/promises";
import { NovaDataType } from "novadatainterface/nova_data_interface";
import * as path from "path";
import { FilesystemData } from "./filesystem_data.js";

/**
 * Display packs: folders of replacement art in NovaJS's own formats, beside
 * the "Nova Files" and "Plug-ins" they dress up (docs/display_packs.md).
 *
 *   Display Packs/<pack>/Model/<id>.json
 *   Display Packs/<pack>/ModelFile/<id>.glb
 */
export const DISPLAY_PACKS_DIRECTORY = "Display Packs";

/**
 * The only types read from a pack. They are what the simulation never
 * reads. The data fingerprint that keeps multiplayer peers on the same data
 * covers Nova files alone, so a pack that could redefine a Ship would let
 * two peers fly different ones.
 */
export const DISPLAY_PACK_TYPES: ReadonlySet<string> = new Set([
    NovaDataType.Model, NovaDataType.ModelFile,
]);

/**
 * The packs in `dataPath`, highest priority first. As with plug-ins, the
 * last pack by name wins where two define the same id.
 */
export async function loadDisplayPacks(dataPath: string): Promise<FilesystemData[]> {
    const root = path.join(dataPath, DISPLAY_PACKS_DIRECTORY);
    let names: string[];
    try {
        names = await fs.readdir(root);
    } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== "ENOENT") {
            console.warn(`Display packs were not loaded from ${root}:`, e);
        }
        return [];
    }
    const packs: FilesystemData[] = [];
    for (const name of names.sort().reverse()) {
        const directory = path.join(root, name);
        // stat, not the directory entry's own type: a pack may be a symlink.
        const isDirectory = await fs.stat(directory)
            .then(stat => stat.isDirectory(), () => false);
        if (name.startsWith(".") || !isDirectory) {
            continue;
        }
        const pack = new FilesystemData(directory, DISPLAY_PACK_TYPES);
        const models = (await pack.ids).Model.length;
        console.log(`Display pack "${name}": ${models} models`);
        packs.push(pack);
    }
    return packs;
}
