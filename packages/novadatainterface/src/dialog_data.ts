import { BaseData, getDefaultBaseData } from "./base_data.js";

/** A rectangle in a dialog's own coordinates: left, top, right, bottom. */
export type DialogRect = [left: number, top: number, right: number, bottom: number];

/** One DITL item: where it sits in the dialog and its Mac item type. */
export interface DialogItem {
    /** The item's display rectangle, relative to the dialog's top-left. */
    rect: DialogRect;
    /**
     * The Mac Dialog Manager item type byte (0 a user item, 4 a button,
     * 8 static text, ...; 0x80 set means disabled).
     */
    type: number;
}

/**
 * A classic Mac dialog: a DITL (its item list) with the DLOG of the same
 * id (its window rectangle). EV Nova lays out some of its screens from
 * these, and plug-ins replace them to resize a screen — "Map Size
 * 1920x1200" replaces DITL / DLOG 2000, the star map's, together with the
 * map's frame PICT 8509 (spaceport/map_dialog_layout.ts). The stock
 * game's own dialogs live in the application, not in the Nova Files, so
 * a dialog id exists here only when a data file or plug-in defines it.
 */
export interface DialogData extends BaseData {
    /** The DLOG's width and height; [0, 0] when there is no DLOG. */
    size: [width: number, height: number];
    /** The DITL's items, in item order (item 1 first). */
    items: DialogItem[];
}

export function getDefaultDialogData(): DialogData {
    return {
        ...getDefaultBaseData(),
        size: [0, 0],
        items: [],
    };
}
