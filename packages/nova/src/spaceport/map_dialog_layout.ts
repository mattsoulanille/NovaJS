// Where the map dialog's (nova:8509 frame) parts sit: the map pane, the
// properties column, the Ports / Hazards / date strip and the button row.
// The star map (starmap.ts) and the hypergate map (gate_map.ts) share it.
//
// The stock game keeps the dialog's item list (DITL / DLOG 2000) in the
// application, not in the Nova Files, so the stock layout is NovaJS's
// measured one (STOCK_MAP_LAYOUT). A plug-in that resizes the map supplies
// its own DITL / DLOG 2000 together with a bigger frame PICT 8509 — "Map
// Size 1920x1200", carried by Ashen Galaxy and Colosseum, has a 1920x1200
// frame with a 1717x1107 pane (and a poem painted where the pane goes,
// which the map covers). Each part then follows its item: see
// mapLayoutFromDialog and docs/reference_experiments.md "Ashen Galaxy star
// map (ashenmap)".
import { DialogData, DialogRect } from "novadatainterface/dialog_data";
import * as PIXI from 'pixi.js';
import { STARMAP_BUTTON_Y, STARMAP_BUTTONS } from "./starmap_button_row.js";
import {
    DATE_RIGHT_X, HAZARDS_VALUE_X, HAZARDS_Y, PORTS_LABEL_X, PORTS_VALUE_X,
    PORTS_Y, PROP_TOP, PROP_X,
} from "./starmap_properties.js";

/** The map dialog's DLOG / DITL resource number. */
export const MAP_DIALOG_NUMBER = 2000;

/**
 * Which served Dialog id is dialog `number`: the stock game's dialogs live
 * in the application, so no stock resource holds the number and a plug-in's
 * DITL 2000 keeps its OWN namespace ("Map Size 1920x1200:2000"), as a
 * plug-in resource that overrides nothing does. The original reads the
 * last-opened file's resource first, so the last such id (ids are served
 * in load order) wins. Undefined when no data file defines one.
 */
export function dataDialogId(dialogIds: readonly string[], number: number)
    : string | undefined {
    const suffix = `:${number}`;
    for (let i = dialogIds.length - 1; i >= 0; i--) {
        if (dialogIds[i].endsWith(suffix)) {
            return dialogIds[i];
        }
    }
    return undefined;
}

/** Which served Dialog id is the map's (dataDialogId). */
export function mapDialogId(dialogIds: readonly string[]): string | undefined {
    return dataDialogId(dialogIds, MAP_DIALOG_NUMBER);
}

/** The stock map frame PICT 8509's size. */
export const STOCK_MAP_FRAME_SIZE = [601, 513] as const;

/** A button's left edge and middle width (Button / ZoomButton). */
export interface MapButtonPlace {
    x: number;
    width: number;
}

export type MapButtonName =
    'borders' | 'clear' | 'find' | 'zoomOut' | 'zoomIn' | 'done';

/**
 * The map dialog's parts in container coordinates (the frame is drawn
 * centred on the container's origin, like every menu's).
 */
export interface MapDialogLayout {
    /** The map pane: top-left and size. */
    pane: { x: number, y: number, width: number, height: number };
    /** The properties column's text: its captions' left edge and the top
     * of its first slot (starmap_properties.ts renderPropertyLines). */
    propX: number;
    propTop: number;
    /** The Ports / Navigation Hazards readouts and the grey date. */
    portsLabelX: number;
    portsValueX: number;
    hazardsValueX: number;
    portsY: number;
    hazardsY: number;
    dateRightX: number;
    /** The hypergate map's centred prompt line (gate_map.ts
     * GATE_MAP_PROMPT): its centre x and its top. */
    promptX: number;
    promptY: number;
    /** The button row's top and each button's place. */
    buttonY: number;
    buttons: Record<MapButtonName, MapButtonPlace>;
}

/**
 * The stock layout, measured against the original's 1920x1080 captures
 * (map/borders_off.png, map_single_jump_route.png,
 * map_open_over_spaceport.png): the 456x419 pane at (-290, -248), the
 * column and strip of starmap_properties.ts, the row of
 * starmap_button_row.ts.
 */
export const STOCK_MAP_LAYOUT: MapDialogLayout = {
    pane: { x: -290, y: -248, width: 456, height: 419 },
    propX: PROP_X,
    propTop: PROP_TOP,
    portsLabelX: PORTS_LABEL_X,
    portsValueX: PORTS_VALUE_X,
    hazardsValueX: HAZARDS_VALUE_X,
    portsY: PORTS_Y,
    hazardsY: HAZARDS_Y,
    dateRightX: DATE_RIGHT_X,
    // About 4 px right of the dialog's centre, 12 px under the Ports row
    // (reference "Gate map, wave 24").
    promptX: 4,
    promptY: PORTS_Y + 12,
    buttonY: STARMAP_BUTTON_Y,
    buttons: STARMAP_BUTTONS,
};

/**
 * Which DITL item (0-based) holds which part. The order is the "Map Size
 * 1920x1200" plug-in's item list, which keeps the stock widths of every
 * button and stretches only the pane, the column and the strip: item 1
 * Done, 2 the Ports / Hazards strip, 3 the map pane, 4 / 5 the - / +
 * discs, 6 the properties column, 8 Clear Route, 9 Show Borders, 10 Find
 * (7 is a disabled 32x32 item parked below the dialog).
 */
export const MAP_DITL_ITEMS = {
    done: 0, strip: 1, pane: 2, zoomOut: 3, zoomIn: 4, column: 5,
    clear: 7, borders: 8, find: 9,
} as const;

/** The fewest items a map DITL must have to be laid out from. */
const MAP_DITL_MIN_ITEMS = 10;

/**
 * The stock dialog's items as the stock layout implies them (frame
 * coordinates, left / top / right / bottom), reconstructed from
 * STOCK_MAP_LAYOUT and the plug-in's item pattern — the stock DITL itself
 * is not in the data. A button's left / top ARE its item's (the frame's
 * top-left is (-floor(w / 2), -floor(h / 2)) in container coordinates, so
 * Done at 183 is item left 483 = 601 - 118, as the plug-in's 1802 = 1920 -
 * 118); its drawn width is the item's (Button's middle width + 26).
 */
const STOCK_ITEMS: Record<'pane' | 'column' | 'strip', DialogRect> = {
    // The pane item starts a pixel left of the drawn pane (the plug-in's
    // is at x 9); the drawn pane is the item less that pixel.
    pane: [9, 8, 466, 427],
    // Beside the pane 7 px over, from the dialog's top inset, as the
    // plug-in's (pane right 1726, column 1733..1913, top 8).
    column: [473, 8, 594, 436],
    // Under the pane 8 px down, 42 tall, inset 8 left / 7 right, as the
    // plug-in's (pane bottom 1115, strip 8..1913 x 1123..1165).
    strip: [8, 435, 594, 477],
};

/** The container coordinates of a dialog's top-left corner. */
function frameOrigin([width, height]: readonly [number, number]) {
    return { x: -Math.floor(width / 2), y: -Math.floor(height / 2) };
}

/**
 * The layout a map DITL / DLOG gives: each part keeps its stock offset
 * from its item's top-left (the date from the strip's right edge, the
 * pane its stock inset at both edges), so an item list sized like the
 * stock one lays out exactly as STOCK_MAP_LAYOUT. Undefined when the
 * dialog cannot be the map's (too few items, no window size), so the
 * stock layout stays.
 */
export function mapLayoutFromDialog(dialog: Pick<DialogData, 'size' | 'items'>)
    : MapDialogLayout | undefined {
    const [width, height] = dialog.size;
    if (width <= 0 || height <= 0 || dialog.items.length < MAP_DITL_MIN_ITEMS) {
        return undefined;
    }
    const origin = frameOrigin(dialog.size);
    const stockOrigin = frameOrigin(STOCK_MAP_FRAME_SIZE);
    const item = (name: keyof typeof MAP_DITL_ITEMS) =>
        dialog.items[MAP_DITL_ITEMS[name]].rect;
    const S = STOCK_MAP_LAYOUT;
    /** A stock x / y measured from the stock item's left / top, moved to
     * the plug-in item's. */
    const fromLeft = (stockX: number, stock: DialogRect, rect: DialogRect) =>
        origin.x + rect[0] + (stockX - stockOrigin.x - stock[0]);
    const fromTop = (stockY: number, stock: DialogRect, rect: DialogRect) =>
        origin.y + rect[1] + (stockY - stockOrigin.y - stock[1]);
    const fromRight = (stockX: number, stock: DialogRect, rect: DialogRect) =>
        origin.x + rect[2] + (stockX - stockOrigin.x - stock[2]);

    const pane = item('pane');
    const column = item('column');
    const strip = item('strip');
    const paneX = fromLeft(S.pane.x, STOCK_ITEMS.pane, pane);
    const paneY = fromTop(S.pane.y, STOCK_ITEMS.pane, pane);
    const stockPaneRight = S.pane.x + S.pane.width;
    const stockPaneBottom = S.pane.y + S.pane.height;
    const paneRight = fromRight(stockPaneRight, STOCK_ITEMS.pane, pane);
    const paneBottom = origin.y + pane[3]
        + (stockPaneBottom - stockOrigin.y - STOCK_ITEMS.pane[3]);
    if (paneRight <= paneX || paneBottom <= paneY) {
        return undefined;
    }
    const button = (name: MapButtonName): MapButtonPlace => {
        const rect = item(name);
        return { x: origin.x + rect[0], width: S.buttons[name].width };
    };
    return {
        pane: { x: paneX, y: paneY, width: paneRight - paneX,
            height: paneBottom - paneY },
        propX: fromLeft(S.propX, STOCK_ITEMS.column, column),
        propTop: fromTop(S.propTop, STOCK_ITEMS.column, column),
        portsLabelX: fromLeft(S.portsLabelX, STOCK_ITEMS.strip, strip),
        portsValueX: fromLeft(S.portsValueX, STOCK_ITEMS.strip, strip),
        hazardsValueX: fromLeft(S.hazardsValueX, STOCK_ITEMS.strip, strip),
        portsY: fromTop(S.portsY, STOCK_ITEMS.strip, strip),
        hazardsY: fromTop(S.hazardsY, STOCK_ITEMS.strip, strip),
        dateRightX: fromRight(S.dateRightX, STOCK_ITEMS.strip, strip),
        // Centred on the strip as the stock prompt is on the stock strip.
        promptX: origin.x + (strip[0] + strip[2]) / 2 + (S.promptX
            - stockOrigin.x - (STOCK_ITEMS.strip[0] + STOCK_ITEMS.strip[2]) / 2),
        promptY: fromTop(S.promptY, STOCK_ITEMS.strip, strip),
        buttonY: origin.y + item('done')[1],
        buttons: {
            borders: button('borders'),
            clear: button('clear'),
            find: button('find'),
            zoomOut: button('zoomOut'),
            zoomIn: button('zoomIn'),
            done: button('done'),
        },
    };
}

/**
 * Fills the map pane black over the frame art. The stock frame's pane is
 * black already; a plug-in frame may paint something there — "Map Size
 * 1920x1200" has a poem in its pane — that the original's map covers.
 */
export function drawMapPane(graphics: PIXI.Graphics,
    { pane }: Pick<MapDialogLayout, 'pane'>) {
    graphics.clear();
    graphics.beginFill(0x000000);
    graphics.drawRect(pane.x, pane.y, pane.width, pane.height);
    graphics.endFill();
}

/**
 * Where a map's graph goes in its dialog's container: right over the
 * pane's black, so under the column, readouts and buttons; just over the
 * frame (as before the black existed) if the black is not in place.
 */
export function mapGraphIndex(container: PIXI.Container,
    paneBlack: PIXI.DisplayObject): number {
    const index = container.children.indexOf(paneBlack);
    return index >= 0 ? index + 1 : Math.min(1, container.children.length);
}

/**
 * The map dialog's layout for this data: a DITL / DLOG 2000 a data file
 * or plug-in defines (mapLayoutFromDialog), else the stock one. A dialog
 * that fails to load or cannot be the map's keeps the stock layout (and
 * says so, as `venue`'s).
 */
export async function loadMapLayout(venue: string,
    displayAssets: { data?: { Dialog?: { get(id: string): Promise<DialogData> } } },
    simulationData: { ids: Promise<{ Dialog?: string[] }> })
    : Promise<MapDialogLayout> {
    const dialogs = displayAssets.data?.Dialog;
    const id = mapDialogId((await simulationData.ids).Dialog ?? []);
    if (!dialogs || id === undefined) {
        return STOCK_MAP_LAYOUT;
    }
    try {
        const layout = mapLayoutFromDialog(await dialogs.get(id));
        if (layout) {
            return layout;
        }
        console.warn(`${venue}: DITL ${id} is not a map dialog; keeping `
            + 'the stock layout');
    } catch (e) {
        console.warn(`${venue}: DITL ${id} failed to load; keeping the `
            + 'stock layout', e);
    }
    return STOCK_MAP_LAYOUT;
}
