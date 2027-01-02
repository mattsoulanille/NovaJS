/**
 * The 3D models plug-ins carry (docs/model_assets.md 2.3, 2.4), as files or
 * as resources:
 *
 *   Plug-ins/<plug-in>/models/<number> <anything>.glb
 *   a glTF resource of that number in one of the plug-in's files
 *
 * A model stands in for a sprite sheet, and has its id. The number is
 * resolved as the plug-in's own rlëDs are: the stock sheet if there is one
 * of that number, else the plug-in's own.
 *
 * Models change nothing the simulation reads, so they are left out of the
 * data fingerprint (buildDataContents).
 */
import { ModelData, ModelFileData, modelDataOf } from "novadatainterface/model_data";
import { checkModel, glbJson } from "novadatainterface/model_tags";
import { NovaIDNotFoundError } from "novadatainterface/nova_id_not_found_error";
import { sha256Hex } from "./data_fingerprint.js";
import type { Fork, NovaDataSource } from "./data_source.js";
import { MODEL_RESOURCE, NovaResources } from "./resource_parsers/resource_holder_base.js";

export { MODEL_RESOURCE };

/** Where a model is inside a file of resources. */
export interface ModelPlace {
    readonly fork: Fork;
    readonly offset: number;
    readonly length: number;
}

/** A plug-in's `models` folder, matched ignoring case. */
export function isModelsFolder(name: string): boolean {
    return name.toLowerCase() === "models";
}

/** The sheet number a model file is named after. */
export function modelNumber(fileName: string): number | undefined {
    const match = /^(\d+)(?: .*)?\.glb$/i.exec(fileName);
    return match ? Number(match[1]) : undefined;
}

/** A model, and the number its plug-in gives it. */
export interface PluginModelFile {
    readonly path: string;
    /** Set for a model that is a resource in the file. */
    readonly place?: ModelPlace;
    readonly number: number;
    /** The plug-in's id namespace. */
    readonly prefix: string;
}

interface Chosen {
    readonly file: PluginModelFile;
    readonly data: ModelData;
}

function nameOf({ path, place, number }: PluginModelFile): string {
    return place ? `${MODEL_RESOURCE} ${number} in ${path}` : path;
}

/** How many hex digits of the rlëD's SHA-256 `nova_sheet_hash` has. */
const HASH_DIGITS = 16;

export class PluginModels {
    /** Sheet id -> the files that would replace it, last loaded first. */
    private readonly bySheet = new Map<string, PluginModelFile[]>();
    private readonly chosen = new Map<string, Promise<Chosen>>();

    /** @param files in load order. */
    constructor(files: readonly PluginModelFile[],
        private readonly global: NovaResources,
        idSpaceOf: (prefix: string) => NovaResources,
        private readonly source: NovaDataSource,
        private readonly warn: (message: string) => void = console.warn) {
        for (const file of files) {
            const sheet = idSpaceOf(file.prefix).rlëD[file.number];
            if (!sheet) {
                warn(`Model ${nameOf(file)} has no sprites: neither the game nor `
                    + `its plug-in has an rlëD ${file.number}`);
                continue;
            }
            const same = this.bySheet.get(sheet.globalID) ?? [];
            const twin = same.find(other => other.prefix === file.prefix);
            if (twin) {
                warn(`Models ${nameOf(twin)} and ${nameOf(file)} have the same number;`
                    + " the second is used");
                same.splice(same.indexOf(twin), 1);
            }
            this.bySheet.set(sheet.globalID, [file, ...same]);
        }
    }

    /** The sheets some plug-in has a model for. Whether it fits the sheet
     * in play is only known once it is asked for. */
    get ids(): string[] {
        return [...this.bySheet.keys()];
    }

    async data(id: string): Promise<ModelData> {
        return (await this.choose(id)).data;
    }

    async file(id: string): Promise<ModelFileData> {
        const { file } = await this.choose(id);
        return this.read(file);
    }

    private read({ path, place }: PluginModelFile): Promise<ArrayBuffer> {
        return place
            ? this.source.readRange(path, place.fork, place.offset, place.length)
            : this.source.readFile(path, "data");
    }

    private choose(id: string): Promise<Chosen> {
        let chosen = this.chosen.get(id);
        if (!chosen) {
            chosen = this.firstFitting(id);
            this.chosen.set(id, chosen);
        }
        return chosen;
    }

    /** The last loaded model made for the very sheet in play. */
    private async firstFitting(id: string): Promise<Chosen> {
        const files = this.bySheet.get(id);
        const sheet = this.global.rlëD[id];
        if (!files || !sheet) {
            throw new NovaIDNotFoundError(`No plug-in has a model for rlëD ${id}`);
        }
        const hash = (await sha256Hex(sheet.data)).slice(0, HASH_DIGITS);
        for (const file of files) {
            const refuse = (why: string) =>
                this.warn(`Model ${nameOf(file)} is not drawn: ${why}`);
            try {
                const bytes = await this.read(file);
                const { errors, tags } = checkModel(
                    glbJson(new Uint8Array(bytes)),
                    { finished: { bytes: bytes.byteLength } });
                if (errors.length) {
                    refuse(errors.join("; "));
                } else if (tags.sheetHash !== hash) {
                    refuse(tags.sheetHash === undefined
                        ? "it was not finished with model_tool.mjs build"
                        : `it was made for other sprites than the rlëD ${id} of `
                        + sheet.writerPrefix);
                } else {
                    return { file, data: modelDataOf(id, sheet.name, tags) };
                }
            } catch (e) {
                refuse(e instanceof Error ? e.message : String(e));
            }
        }
        throw new NovaIDNotFoundError(`No model fits rlëD ${id}`);
    }
}
