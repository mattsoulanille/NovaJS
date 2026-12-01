/**
 * The app's own hand-made objects (packages/nova/objects: the target and
 * planet reticle cicns, the civilian status bar, the target corners) as a
 * GameDataInterface, from files embedded in the bring-your-own-data
 * worker's bundle (esbuild.config.js `nova-objects`). The server serves
 * the same files through FilesystemData; they are part of the app, not
 * of anybody's Nova files, so a browser host carries its own copy.
 */
import { GameDataInterface } from 'novadatainterface/game_data_interface';
import { Gettable } from 'novadatainterface/gettable';
import { NovaDataInterface, NovaDataType } from 'novadatainterface/nova_data_interface';
import { NovaIDNotFoundError } from 'novadatainterface/nova_id_not_found_error';
import { getDefaultNovaIDs, NovaIDs } from 'novadatainterface/nova_ids';

/** `<Type>/<id>.<json|png|wav>` -> the file's text (json) or bytes. */
export type EmbeddedObjectFiles = { [relativePath: string]: string | Uint8Array };

export class EmbeddedObjectsData implements GameDataInterface {
    readonly data: NovaDataInterface;
    readonly ids: Promise<NovaIDs>;

    constructor(files: EmbeddedObjectFiles) {
        const byType = new Map<string, Map<string, string | Uint8Array>>();
        for (const [relativePath, contents] of Object.entries(files)) {
            const slash = relativePath.indexOf('/');
            const dot = relativePath.lastIndexOf('.');
            if (slash <= 0 || dot <= slash) {
                continue;
            }
            const type = relativePath.slice(0, slash);
            const id = relativePath.slice(slash + 1, dot);
            let table = byType.get(type);
            if (!table) {
                table = new Map();
                byType.set(type, table);
            }
            table.set(id, contents);
        }
        const data: { [type: string]: Gettable<unknown> } = {};
        for (const type of Object.values(NovaDataType)) {
            const table = byType.get(type);
            data[type] = new Gettable<unknown>(async (id: string) => {
                const contents = table?.get(id);
                if (contents === undefined) {
                    throw new NovaIDNotFoundError(`No ${type} object file for id ${id}`);
                }
                if (typeof contents === 'string') {
                    return JSON.parse(contents);
                }
                return contents.slice().buffer;
            });
        }
        this.data = data as unknown as NovaDataInterface;
        const ids = getDefaultNovaIDs() as unknown as { [type: string]: string[] };
        for (const [type, table] of byType) {
            if (type in ids) {
                ids[type] = [...table.keys()];
            }
        }
        this.ids = Promise.resolve(ids as unknown as NovaIDs);
    }
}
