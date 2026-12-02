import 'jasmine';
import { DialogItem, DialogRect } from 'novadatainterface/dialog_data';
import { getDefaultDialogData } from 'novadatainterface/dialog_data';
import { MockGameData } from 'novadatainterface/mock_game_data';
import { Gettable } from 'novadatainterface/gettable';
import * as PIXI from 'pixi.js';
import { Subject } from 'rxjs';
import { DisplayAssetDataInterface } from '../client/gamedata/display_asset_data.js';
import { SimulationGameDataInterface } from '../client/gamedata/simulation_game_data.js';
import { ControlEvent } from '../nova_plugin/core/index.js';
import { Button } from './button.js';
import { installHeadlessPixi } from './headless_pixi_fixture.js';
import {
    loadMapLayout, mapDialogId, mapLayoutFromDialog, STOCK_MAP_LAYOUT,
} from './map_dialog_layout.js';
import { Starmap } from './starmap.js';

/** A map DITL in the plug-in's item order (map_dialog_layout.ts
 * MAP_DITL_ITEMS), every item a user item. */
function mapItems(r: {
    done: DialogRect, strip: DialogRect, pane: DialogRect,
    zoomOut: DialogRect, zoomIn: DialogRect, column: DialogRect,
    clear: DialogRect, borders: DialogRect, find: DialogRect,
}): DialogItem[] {
    return [r.done, r.strip, r.pane, r.zoomOut, r.zoomIn, r.column,
        [0, 0, 32, 32] as DialogRect, r.clear, r.borders, r.find]
        .map(rect => ({ rect, type: 0 }));
}

/** A row of buttons at `top`, each [left, width]. */
const row = (top: number, left: number, width: number): DialogRect =>
    [left, top, left + width, top + 25];

/** The stock-sized item list the stock layout implies. */
const STOCK_LIKE = mapItems({
    done: row(483, 483, 99), strip: [8, 435, 594, 477],
    pane: [9, 8, 466, 427], zoomOut: row(483, 407, 25),
    zoomIn: row(483, 437, 25), column: [473, 8, 594, 436],
    clear: row(483, 155, 120), borders: row(483, 11, 130),
    find: row(483, 288, 99),
});

/** A 1920x1200 map: the stock widths, the pane stretched to 1717x1107
 * (the shape "Map Size 1920x1200" gives it). */
const BIG = mapItems({
    done: row(1170, 1802, 99), strip: [8, 1123, 1913, 1165],
    pane: [9, 8, 1726, 1115], zoomOut: row(1170, 1667, 25),
    zoomIn: row(1170, 1697, 25), column: [1733, 8, 1913, 1124],
    clear: row(1170, 155, 120), borders: row(1170, 11, 130),
    find: row(1170, 288, 99),
});

describe('the map dialog layout', () => {
    it('lays a stock-sized item list out exactly as the stock map', () => {
        expect(mapLayoutFromDialog({ size: [601, 513], items: STOCK_LIKE }))
            .toEqual(STOCK_MAP_LAYOUT);
    });

    it('follows a bigger dialog\'s items: the pane, column, strip and row',
        () => {
            const layout = mapLayoutFromDialog({ size: [1920, 1200], items: BIG })!;
            // The frame's top-left is (-960, -600).
            expect(layout.pane).toEqual(
                { x: -950, y: -592, width: 1716, height: 1107 });
            expect(layout.buttonY).toBe(570);
            expect(layout.buttons.done).toEqual({ x: 842, width: 73 });
            expect(layout.buttons.borders).toEqual({ x: -949, width: 104 });
            expect(layout.buttons.zoomOut.x).toBe(707);
            expect(layout.buttons.zoomIn.x - layout.buttons.zoomOut.x).toBe(30);
            // The column 4 px into its item and 3 px down, as stock.
            expect(layout.propX).toBe(-960 + 1733 + 4);
            expect(layout.propTop).toBe(-600 + 8 + 3);
            // The strip's text 10 px in and 5 px down, the date 6 px in
            // from its right edge, as stock.
            expect(layout.portsLabelX).toBe(-960 + 8 + 10);
            expect(layout.portsY).toBe(-600 + 1123 + 5);
            expect(layout.hazardsY - layout.portsY).toBe(24);
            expect(layout.dateRightX).toBe(-960 + 1913 - 6);
        });

    it('keeps the stock layout for a dialog that cannot be the map\'s', () => {
        expect(mapLayoutFromDialog({ size: [1920, 1200], items: BIG.slice(0, 9) }))
            .toBeUndefined();
        expect(mapLayoutFromDialog({ size: [0, 0], items: BIG })).toBeUndefined();
    });

    it('takes the last-loaded DITL 2000, whoever wrote it', () => {
        expect(mapDialogId([])).toBeUndefined();
        expect(mapDialogId(['nova:3100', 'Map Size 1920x1200:2000']))
            .toBe('Map Size 1920x1200:2000');
        expect(mapDialogId(['A:2000', 'B:2000', 'B:20000'])).toBe('B:2000');
    });

    it('loads the stock layout when no data file defines the dialog',
        async () => {
            const assets = { data: { Dialog: new Gettable(async () => getDefaultDialogData()) } };
            expect(await loadMapLayout('spec', assets,
                { ids: Promise.resolve({ Dialog: [] }) }))
                .toBe(STOCK_MAP_LAYOUT);
        });
});

/**
 * The star map with "Map Size 1920x1200"'s dialog: its frame is 1920x1200
 * with a poem painted where the pane goes; the map follows the plug-in's
 * items and covers the pane black (reference "Ashen Galaxy star map
 * (ashenmap)").
 */
describe('the star map with a plug-in map dialog', () => {
    beforeAll(() => installHeadlessPixi());

    async function starmap(dialogIds: string[]) {
        const dialog = {
            ...getDefaultDialogData(), id: 'Map Plug:2000',
            size: [1920, 1200] as [number, number], items: BIG,
        };
        const assets = {
            spriteFromPict: () => new PIXI.Sprite(),
            spriteFromPictAsync: async () => new PIXI.Sprite(),
            textureFromPict: () => PIXI.Texture.EMPTY,
            textureFromPictAsync: async () => PIXI.Texture.EMPTY,
            textureFromCicn: async () => PIXI.Texture.EMPTY,
            textureFromPpat: async () => PIXI.Texture.EMPTY,
            data: { Dialog: new Gettable(async () => dialog) },
        } as unknown as DisplayAssetDataInterface;
        const sim = new MockGameData();
        const ids = await sim.ids;
        Object.defineProperty(sim, 'ids', {
            get: () => Promise.resolve({ ...ids, Dialog: dialogIds }),
        });
        const map = new Starmap(assets,
            sim as unknown as SimulationGameDataInterface,
            'nova:128', new Subject<ControlEvent>());
        await map.buildPromise;
        return map as unknown as {
            buttons: Record<string, Button>,
            container: PIXI.Container,
            paneBlack: PIXI.Graphics,
        };
    }

    it('places the row and paints the plug-in\'s pane black, under the map',
        async () => {
            const map = await starmap(['Map Plug:2000']);
            expect(map.buttons.done.container.position)
                .toEqual(jasmine.objectContaining({ x: 842, y: 570 }));
            const rect = map.paneBlack.geometry.graphicsData[0].shape as PIXI.Rectangle;
            expect([rect.x, rect.y, rect.width, rect.height])
                .toEqual([-950, -592, 1716, 1107]);
            expect(map.paneBlack.geometry.graphicsData[0].fillStyle.color).toBe(0);
            // Over the frame (child 0), under the graph and everything else.
            expect(map.container.getChildIndex(map.paneBlack)).toBe(1);
        });

    it('keeps the stock row without one', async () => {
        const map = await starmap([]);
        expect(map.buttons.done.container.position)
            .toEqual(jasmine.objectContaining({
                x: STOCK_MAP_LAYOUT.buttons.done.x, y: STOCK_MAP_LAYOUT.buttonY,
            }));
    });
});
