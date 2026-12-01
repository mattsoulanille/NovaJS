import 'jasmine';
import * as PIXI from 'pixi.js';
import { Subject } from 'rxjs';
import type { DisplayAssetDataInterface } from '../client/gamedata/display_asset_data.js';
import type { ControlEvent } from '../nova_plugin/core/index.js';
import { overrideEnhancements } from '../enhancements.js';
import { AlertConfirmDialog } from './alert_confirm.js';
import { installHeadlessPixi } from './headless_pixi_fixture.js';
import { MenuControls } from './menu_controls.js';
import { buildNovaDialog } from './nova_dialog.js';
import { OFFER_BUTTON_ANCHORS, POPUP_BUTTON_X, POPUP_WIDTH } from './popup_layout.js';
import { QuantityDialog } from './quantity_dialog.js';

/**
 * The "Nova-style game dialogs" enhancement (enhNovaStyleDialogs, OFF by
 * default; Matthew 2026-12-01 asked to see it): the in-game alerts and
 * quantity dialogs drawn on the game's briefing popup frame with its red
 * buttons. Only the look changes: the same keys answer, the same values
 * come back.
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

    afterEach(() => {
        overrideEnhancements({});
        while (MenuControls.focused) {
            MenuControls.focused.unbind();
        }
    });

    it('is off by default: the alert stays the Mac one', async () => {
        const alert = new AlertConfirmDialog(new Subject<ControlEvent>(),
            'HangarSellConfirm', undefined, false,
            { displayAssets: DISPLAY_ASSETS });
        const answer = alert.show('Sell it?', 'Sell');
        expect(alert.novaStyle).toBeFalse();
        alert.cancel();
        expect(await answer).toBeFalse();
    });

    it('draws a confirm in the frame with Cancel and the verb at the '
        + 'offer\'s No / Yes anchors, and answers as before', async () => {
            overrideEnhancements({ enhNovaStyleDialogs: true });
            const alert = new AlertConfirmDialog(
                new Subject<ControlEvent>(), 'HangarSellConfirm', undefined,
                false, { displayAssets: DISPLAY_ASSETS });
            const sold = alert.show('Sell Starbridge 469 (Starbridge) for '
                + '150,000 credits?', 'Sell');
            expect(alert.novaStyle).toBeTrue();
            expect(alert.message).toContain('150,000 credits');
            const nova = alert.container.children.find(
                c => c.name === 'NovaDialog') as PIXI.Container;
            const inNova = buttons(nova);
            expect([...inNova.keys()].sort())
                .toEqual(['Button:Cancel', 'Button:Sell']);
            const left = -Math.floor(POPUP_WIDTH / 2);
            expect(inNova.get('Button:Sell')!.position.x)
                .toBe(left + OFFER_BUTTON_ANCHORS.tiled.acceptLeft);
            alert.confirm();
            expect(await sold).toBeTrue();
            // Taken down with the answer.
            expect(alert.novaStyle).toBeFalse();
            expect(alert.container.children.some(
                c => c.name === 'NovaDialog')).toBeFalse();
        });

    it('gives a one-button refusal a lone Okay where a notice\'s goes',
        async () => {
            overrideEnhancements({ enhNovaStyleDialogs: true });
            const alert = new AlertConfirmDialog(
                new Subject<ControlEvent>(), 'OutfitterSellAlert', undefined,
                true, { displayAssets: DISPLAY_ASSETS });
            const done = alert.show('Can\'t sell that item.', 'Okay');
            const nova = alert.container.children.find(
                c => c.name === 'NovaDialog') as PIXI.Container;
            const inNova = buttons(nova);
            expect([...inNova.keys()]).toEqual(['Button:Okay']);
            expect(inNova.get('Button:Okay')!.position.x)
                .toBe(-Math.floor(POPUP_WIDTH / 2) + POPUP_BUTTON_X.single);
            alert.confirm();
            expect(await done).toBeTrue();
        });

    it('always draws an alert built with look \'nova\' (the outfitter\'s '
        + 'refusals, as the original does), the toggle off', async () => {
            const alert = new AlertConfirmDialog(
                new Subject<ControlEvent>(), 'OutfitterSellAlert', undefined,
                true, { displayAssets: DISPLAY_ASSETS, look: 'nova' });
            const done = alert.show('Can\'t sell that item.', 'Okay');
            expect(alert.novaStyle).toBeTrue();
            alert.confirm();
            expect(await done).toBeTrue();
        });

    it('needs the display assets: without them the alert stays Mac style',
        async () => {
            overrideEnhancements({ enhNovaStyleDialogs: true });
            const alert = new AlertConfirmDialog(
                new Subject<ControlEvent>(), 'JettisonConfirm');
            const answer = alert.show('Jettison?');
            expect(alert.novaStyle).toBeFalse();
            alert.cancel();
            expect(await answer).toBeFalse();
        });

    it('runs the quantity field the same in the Nova look', async () => {
        overrideEnhancements({ enhNovaStyleDialogs: true });
        const dialog = new QuantityDialog(new Subject<ControlEvent>(),
            { displayAssets: DISPLAY_ASSETS });
        const bought = dialog.show({ verb: 'Buy', initial: 30, max: 30 });
        expect(dialog.novaStyle).toBeTrue();
        expect(dialog.value).toEqual({ text: '30', selected: true });
        expect(dialog.type('7')).toBeTrue();
        expect(dialog.type('5')).toBeTrue();
        // Clamped to the max as it is typed, as in the Mac look.
        expect(dialog.value).toEqual({ text: '30', selected: false });
        expect(dialog.type('Backspace')).toBeTrue();
        expect(dialog.value.text).toBe('3');
        dialog.confirm();
        expect(await bought).toBe(3);
        expect(dialog.novaStyle).toBeFalse();

        // And the Mac look again once the toggle is off.
        overrideEnhancements({});
        const cancelled = dialog.show({ verb: 'Sell', initial: 2, max: 4 });
        expect(dialog.novaStyle).toBeFalse();
        dialog.cancel();
        expect(await cancelled).toBeUndefined();
    });

    it('centres a field-only dialog\'s row in the frame', () => {
        const parts = buildNovaDialog(DISPLAY_ASSETS, {
            text: '', accept: 'Buy', refuse: 'Cancel',
            field: { label: 'Enter quantity:', width: 64 },
        }, () => undefined, () => undefined);
        const box = parts.field!.box;
        const rowLeft = parts.field!.label.position.x;
        expect(Math.abs((rowLeft + box.right) / 2)).toBeLessThanOrEqual(1);
        expect(box.height).toBe(16);
        parts.root.destroy({ children: true });
    });
});
