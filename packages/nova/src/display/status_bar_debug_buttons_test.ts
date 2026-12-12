import 'jasmine';
import * as PIXI from 'pixi.js';
import { DisplayAssetDataInterface } from '../client/gamedata/display_asset_data.js';
import { getSyntheticGameData } from '../communication/simulation_test_fixture.js';
import { installHeadlessPixi } from '../spaceport/headless_pixi_fixture.js';
import { makeVenueShield } from '../spaceport/modal_shield.js';
import {
    debugButtonsShown, overrideDebugButtonsShown,
} from './debug_buttons_setting.js';
import { StatusBar } from './status_bar.js';
import { DEFAULT_STATUS_BAR_ID } from './status_bar_interface.js';
import { DEBUG_BUTTON_X } from './status_bar_layout.js';

/**
 * "Show debug buttons" (debug_buttons_setting.ts; Matthew 2026-11-28: "a
 * setting that shows / hides these and default them to hidden"): the
 * status bar's "Add Enemy", "Give 1M Credits", "Clear Legal Record" and
 * "Add 25 Enemies" are hidden unless it is on, and a hidden one can be neither seen nor
 * clicked, through a venue's shield or not. The setting is live: the bar
 * follows it without a rebuild.
 *
 * Headless (installHeadlessPixi): the asset layer hands out empty
 * sprites, so the only thing a click can land on is a button's own hit
 * rectangle (or a shield laid over the bar).
 */
describe('status bar debug buttons', () => {
    beforeAll(() => installHeadlessPixi());
    // The override is process-wide: leave it as the next spec expects.
    afterEach(() => overrideDebugButtonsShown(undefined));

    const NAMES = ['Button:Add Enemy', 'Button:Give 1M Credits',
        'Button:Clear Legal Record', 'Button:Add 25 Enemies'];
    /** The buttons' tops in the bar (status_bar.ts). */
    const TOPS = [555, 580, 605, 630];

    async function makeBar() {
        const gameData = await getSyntheticGameData();
        const displayAssets = {
            data: gameData.data,
            spriteFromPict: () => new PIXI.Sprite(),
            spriteFromPictAsync: async () => new PIXI.Sprite(),
            textureFromPict: () => PIXI.Texture.EMPTY,
            textureFromPictAsync: async () => PIXI.Texture.EMPTY,
            textureFromCicn: async () => PIXI.Texture.EMPTY,
            textureFromPpat: async () => PIXI.Texture.EMPTY,
        } as unknown as DisplayAssetDataInterface;
        const data = await gameData.data.StatusBar.get(DEFAULT_STATUS_BAR_ID);
        const bar = new StatusBar(data, displayAssets,
            {} as unknown as PIXI.Renderer);
        await bar.buildPromise;
        const stage = new PIXI.Container();
        stage.addChild(bar.container);
        return { bar, stage, data };
    }

    function buttons(bar: StatusBar): PIXI.DisplayObject[] {
        return NAMES.map(name => {
            const found = bar.container.getChildByName(name);
            expect(found).withContext(name).toBeTruthy();
            return found!;
        });
    }

    /** What a click a few pixels inside each button would hit. */
    function hits(stage: PIXI.Container): (PIXI.DisplayObject | null)[] {
        // getBounds refreshes the world transforms the hit test reads.
        stage.getBounds();
        const boundary = new PIXI.EventBoundary(stage);
        return TOPS.map(top => boundary.hitTest(DEBUG_BUTTON_X + 20, top + 12));
    }

    it('are hidden by default, and a click there finds nothing', async () => {
        expect(debugButtonsShown()).toBeFalse();
        const { bar, stage } = await makeBar();
        expect(bar.debugButtonsVisible).toBeFalse();
        for (const button of buttons(bar)) {
            expect(button.visible).withContext(button.name!).toBeFalse();
        }
        expect(hits(stage)).toEqual(NAMES.map(() => null));
        bar.destroy();
    });

    it('show and take clicks when the setting is on, live', async () => {
        const { bar, stage } = await makeBar();
        overrideDebugButtonsShown(true);
        expect(bar.debugButtonsVisible).toBeTrue();
        expect(hits(stage)).toEqual(buttons(bar));

        overrideDebugButtonsShown(false);
        expect(bar.debugButtonsVisible).toBeFalse();
        expect(hits(stage)).toEqual(NAMES.map(() => null));
        bar.destroy();
    });

    it('are built shown when the setting is already on', async () => {
        overrideDebugButtonsShown(true);
        const { bar, stage } = await makeBar();
        expect(hits(stage)).toEqual(buttons(bar));
        bar.destroy();
    });

    it('keep the setting across an interface swap (reload)', async () => {
        const { bar, stage, data } = await makeBar();
        await bar.reload(data);
        expect(hits(stage)).toEqual(NAMES.map(() => null));
        overrideDebugButtonsShown(true);
        await bar.reload(data);
        expect(hits(stage)).toEqual(buttons(bar));
        bar.destroy();
    });

    it('get a hole in a venue\'s shield only while shown', async () => {
        const { bar, stage } = await makeBar();
        const shield = makeVenueShield();
        stage.addChild(shield);
        expect(hits(stage)).toEqual(NAMES.map(() => shield));
        overrideDebugButtonsShown(true);
        expect(hits(stage)).toEqual(buttons(bar));
        bar.destroy();
    });

    it('stop following the setting once the bar is destroyed', async () => {
        const { bar } = await makeBar();
        const [addEnemy] = buttons(bar);
        bar.destroy();
        overrideDebugButtonsShown(true);
        expect(addEnemy.visible).toBeFalse();
    });
});
