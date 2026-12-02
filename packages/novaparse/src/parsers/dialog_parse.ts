import { DialogData, DialogItem } from "novadatainterface/dialog_data";
import { BaseResource } from "../resource_parsers/nova_resource_base.js";
import { BaseParse } from "./base_parse.js";

/**
 * A DITL's items (Inside Macintosh: Macintosh Toolbox Essentials, "The
 * Item List Resource"): a count minus one, then per item a 4-byte
 * placeholder, the display rectangle (top, left, bottom, right), the item
 * type byte, a length byte and that many bytes of data, padded to an even
 * length. A list cut short ends at the last whole item.
 */
export function parseDitlItems(data: DataView): DialogItem[] {
    if (data.byteLength < 2) {
        return [];
    }
    const count = data.getInt16(0) + 1;
    const items: DialogItem[] = [];
    let p = 2;
    for (let i = 0; i < count && p + 14 <= data.byteLength; i++) {
        const top = data.getInt16(p + 4);
        const left = data.getInt16(p + 6);
        const bottom = data.getInt16(p + 8);
        const right = data.getInt16(p + 10);
        const type = data.getUint8(p + 12);
        const length = data.getUint8(p + 13);
        items.push({ rect: [left, top, right, bottom], type });
        p += 14 + length + (length & 1);
    }
    return items;
}

/** A DLOG's window size, from its bounds rectangle (top, left, bottom,
 * right); [0, 0] when the resource is too short. */
export function dlogSize(data: DataView): [number, number] {
    if (data.byteLength < 8) {
        return [0, 0];
    }
    const top = data.getInt16(0);
    const left = data.getInt16(2);
    const bottom = data.getInt16(4);
    const right = data.getInt16(6);
    return [Math.max(0, right - left), Math.max(0, bottom - top)];
}

/**
 * Maps a DITL, with the DLOG of the same id, onto DialogData. The DLOG is
 * looked up in the DITL's OWN id space (the plug-in that wrote the item
 * list resizes the window too: "Map Size 1920x1200" carries both), then
 * the merged one, as the stock game's dialogs carry no data-file DLOG.
 */
export async function DialogParse(ditl: BaseResource,
    notFoundFunction: (m: string) => void): Promise<DialogData> {
    const base = await BaseParse(ditl, notFoundFunction);
    const dlog = ditl.idSpace.DLOG?.[ditl.id];
    return {
        ...base,
        size: dlog ? dlogSize(dlog.data) : [0, 0],
        items: parseDitlItems(ditl.data),
    };
}
