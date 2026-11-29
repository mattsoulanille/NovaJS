import 'jasmine';
import * as PIXI from 'pixi.js';
import { Subject } from 'rxjs';
import { DisplayAssetDataInterface } from '../client/gamedata/display_asset_data.js';
import { ControlAction, ControlEvent } from '../nova_plugin/core/index.js';
import { installHeadlessPixi } from '../spaceport/headless_pixi_fixture.js';
import { MenuControls } from '../spaceport/menu_controls.js';
import { PlunderDialog } from './boarding_plugin.js';

/**
 * ============================================================================
 * THE PLUNDER DIALOG'S KEYS
 * ============================================================================
 *
 * Reference "The plunder dialog's keys" (2026-11-28): the original's
 * "Select what to plunder from this ship:" dialog has no keyboard
 * selection. There is no highlight on any button, and Down / Up / Tab /
 * Right / Space / m / c / e change nothing. Return closes it taking
 * nothing, which is what Abort does. NovaJS used to draw a dark-red box
 * on a keyboard-selected row (Energy by default; Matthew: "Energy has a
 * red box around it") and take that row on `a`. Driven through the real
 * (headless) dialog.
 */

/** Everything a button / background asks the asset layer for: blanks. */
const DISPLAY_ASSETS = {
    spriteFromPict: () => new PIXI.Sprite(),
    spriteFromPictAsync: async () => new PIXI.Sprite(),
    textureFromPict: () => PIXI.Texture.EMPTY,
    textureFromPictAsync: async () => PIXI.Texture.EMPTY,
    data: {
        StringTable: { get: async () => { throw new Error('no data'); } },
    },
} as unknown as DisplayAssetDataInterface;

/** Every Graphics in a display tree that fills with the old highlight's
 * dark red. */
function darkRedFills(node: PIXI.Container): number {
    let found = 0;
    for (const child of node.children) {
        if (child instanceof PIXI.Graphics) {
            const data = (child.geometry as unknown as {
                graphicsData: { fillStyle: { color: number, visible: boolean } }[],
            }).graphicsData;
            found += data.filter(d => d.fillStyle.visible
                && d.fillStyle.color === 0x8b0000).length;
        }
        if (child instanceof PIXI.Container) {
            found += darkRedFills(child);
        }
    }
    return found;
}

describe('the plunder dialog\'s keys (reference, 2026-11-28)', () => {
    beforeAll(() => installHeadlessPixi());

    let controls: Subject<ControlEvent>;
    let dialog: PlunderDialog;
    let sent: ControlAction[];

    beforeEach(() => {
        controls = new Subject<ControlEvent>();
        sent = [];
        dialog = new PlunderDialog(DISPLAY_ASSETS, controls,
            action => sent.push(action));
        dialog.open();
    });

    afterEach(() => {
        dialog.close();
        expect(MenuControls.focused).toBeUndefined();
    });

    const press = (action: ControlAction) =>
        controls.next({ action, state: 'start' });

    it('owns the keyboard while it is up', () => {
        expect(MenuControls.focused).toBeDefined();
    });

    it('presses Abort on Return, taking nothing', () => {
        expect(MenuControls.pressDefaultButton({ key: 'Enter' })).toBeTrue();
        expect(sent).toEqual(['plunderDone']);
    });

    it('has no keyboard selection: the arrows and `a` take nothing', () => {
        press('down');
        press('up');
        press('left');
        press('right');
        press('accept');
        expect(sent).toEqual([]);
    });

    it('draws no selection box on any button', () => {
        press('down');
        expect(darkRedFills(dialog.container)).toEqual(0);
    });

    it('still closes on Escape / `d` (depart)', () => {
        press('depart');
        expect(sent).toEqual(['plunderDone']);
    });
});
