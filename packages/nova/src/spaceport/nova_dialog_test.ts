import 'jasmine';
import * as PIXI from 'pixi.js';
import { Subject } from 'rxjs';
import type { DisplayAssetDataInterface } from '../client/gamedata/display_asset_data.js';
import type { ControlEvent } from '../nova_plugin/core/index.js';
import { overrideEnhancements } from '../enhancements.js';
import { AlertConfirmDialog } from './alert_confirm.js';
import { installHeadlessPixi } from './headless_pixi_fixture.js';
import { MenuControls } from './menu_controls.js';
import { OFFER_BUTTON_ANCHORS, POPUP_BUTTON_X, POPUP_WIDTH } from './popup_layout.js';
import { QuantityDialog } from './quantity_dialog.js';

/**
 * The "Nova-style game dialogs" enhancement (enhNovaStyleDialogs, ON by
 * default; Matthew 2026-12-01): the in-game confirm and notice alerts
 * drawn on the game's briefing popup frame with its red buttons. Only the
 * look changes: the same keys answer, the same values come back. Dialogs
 * the player types into stay Mac style, and the outfitter's sell
 * refusals are the game's popup either way (the original's look).
 */
describe('Nova-style game dialogs', () => {
    beforeAll(() => installHeadlessPixi());

    const DISPLAY_ASSETS = {
        spriteFromPict: () => new PIXI.Sprite(),
        spriteFromPictAsync: async () => new PIXI.Sprite(),
        textureFromPict: () => PIXI.Texture.EMPTY,
        textureFromPictAsync: async () => PIXI.Texture.EMPTY,
        data: { Sound: { get: async () => undefined } },
    } as unknown as DisplayAssetDataInterface;

    /** The named buttons drawn under `root`, visible or not. */
    function buttons(root: PIXI.Container): Map<string, PIXI.Container> {
        const found = new Map<string, PIXI.Container>();
        const walk = (c: PIXI.Container) => {
            if (c.name?.startsWith('Button:')) {
                found.set(c.name, c);
            }
            for (const child of c.children) {
                walk(child as PIXI.Container);
            }
        };
        walk(root);
        return found;
    }

    const novaRoot = (alert: AlertConfirmDialog) =>
        alert.container.children.find(
            c => c.name === 'NovaDialog') as PIXI.Container | undefined;

    afterEach(() => {
        overrideEnhancements({});
        while (MenuControls.focused) {
            MenuControls.focused.unbind();
        }
    });

    it('is on by default: a confirm draws in the frame with Cancel and the '
        + 'verb at the offer\'s No / Yes anchors, and answers as before',
        async () => {
            const alert = new AlertConfirmDialog(
                new Subject<ControlEvent>(), 'HangarSellConfirm', undefined,
                false, { displayAssets: DISPLAY_ASSETS });
            const sold = alert.show('Sell Starbridge 469 (Starbridge) for '
                + '150,000 credits?', 'Sell');
            expect(alert.novaStyle).toBeTrue();
            expect(alert.message).toContain('150,000 credits');
            const inNova = buttons(novaRoot(alert)!);
            expect([...inNova.keys()].sort())
                .toEqual(['Button:Cancel', 'Button:Sell']);
            const left = -Math.floor(POPUP_WIDTH / 2);
            expect(inNova.get('Button:Sell')!.position.x)
                .toBe(left + OFFER_BUTTON_ANCHORS.tiled.acceptLeft);
            alert.confirm();
            expect(await sold).toBeTrue();
            // Taken down with the answer.
            expect(alert.novaStyle).toBeFalse();
            expect(novaRoot(alert)).toBeUndefined();
        });

    it('captions the jettison confirm\'s OK as the game\'s Okay', async () => {
        const alert = new AlertConfirmDialog(new Subject<ControlEvent>(),
            'JettisonConfirm', undefined, false,
            { displayAssets: DISPLAY_ASSETS });
        const answer = alert.show('Are you sure you want to jettison your '
            + 'cargo?');
        expect([...buttons(novaRoot(alert)!).keys()].sort())
            .toEqual(['Button:Cancel', 'Button:Okay']);
        alert.cancel();
        expect(await answer).toBeFalse();
    });

    it('turned off, draws the Mac alert again', async () => {
        overrideEnhancements({ enhNovaStyleDialogs: false });
        const alert = new AlertConfirmDialog(new Subject<ControlEvent>(),
            'HangarSellConfirm', undefined, false,
            { displayAssets: DISPLAY_ASSETS });
        const answer = alert.show('Sell it?', 'Sell');
        expect(alert.novaStyle).toBeFalse();
        expect(novaRoot(alert)).toBeUndefined();
        alert.cancel();
        expect(await answer).toBeFalse();
    });

    it('always draws an alert built with look \'nova\' (the outfitter\'s '
        + 'refusals, as the original does), with a lone Okay where a '
        + 'notice\'s goes, toggle or not', async () => {
            for (const on of [true, false]) {
                overrideEnhancements({ enhNovaStyleDialogs: on });
                const alert = new AlertConfirmDialog(
                    new Subject<ControlEvent>(), 'OutfitterSellAlert',
                    undefined, true,
                    { displayAssets: DISPLAY_ASSETS, look: 'nova' });
                const done = alert.show('Can\'t sell that item.', 'Okay');
                expect(alert.novaStyle).withContext(`toggle ${on}`)
                    .toBeTrue();
                const inNova = buttons(novaRoot(alert)!);
                expect([...inNova.keys()]).toEqual(['Button:Okay']);
                expect(inNova.get('Button:Okay')!.position.x)
                    .toBe(-Math.floor(POPUP_WIDTH / 2)
                        + POPUP_BUTTON_X.single);
                alert.confirm();
                expect(await done).toBeTrue();
            }
        });

    it('needs the display assets: without them the alert stays Mac style',
        async () => {
            const alert = new AlertConfirmDialog(
                new Subject<ControlEvent>(), 'JettisonConfirm');
            const answer = alert.show('Jettison?');
            expect(alert.novaStyle).toBeFalse();
            alert.cancel();
            expect(await answer).toBeFalse();
        });

    it('leaves the quantity dialog the Mac one (the player types into it)',
        async () => {
            const dialog = new QuantityDialog(new Subject<ControlEvent>());
            const bought = dialog.show({ verb: 'Buy', initial: 30, max: 30 });
            expect(dialog.container.children.some(
                c => c.name === 'NovaDialog')).toBeFalse();
            expect(buttons(dialog.container).has('Button:Buy')).toBeTrue();
            dialog.cancel();
            expect(await bought).toBeUndefined();
        });
});
