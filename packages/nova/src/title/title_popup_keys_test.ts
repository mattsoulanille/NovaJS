import 'jasmine';
import * as PIXI from 'pixi.js';
import { Subject } from 'rxjs';
import type { DisplayAssetDataInterface } from '../client/gamedata/display_asset_data.js';
import { beginPixiTextEntry } from '../input_focus.js';
import type { ControlEvent } from '../nova_plugin/core/index.js';
import { installHeadlessPixi } from '../spaceport/headless_pixi_fixture.js';
import { MenuControls } from '../spaceport/menu_controls.js';
import { OfferPopup, PopupChoice } from '../spaceport/offer_popup.js';
import { titlePopupKeyListener } from './title_popup_keys.js';

/**
 * The title's About box and acknowledgements box (`x`) close on Return,
 * as the original's do (reference "Remeasure: findings that had leaned
 * on the original's code": Return closed the acknowledgements, Escape
 * closed About). Enter is the same key to the browser. A failed entry's
 * two-button notice in the same frame keeps Escape off its choice.
 */
describe('title About box keys', () => {
    beforeAll(() => installHeadlessPixi());

    function displayAssets(): DisplayAssetDataInterface {
        return {
            spriteFromPict: () => new PIXI.Sprite(),
            spriteFromPictAsync: async () => new PIXI.Sprite(),
            textureFromPict: () => PIXI.Texture.EMPTY,
            textureFromPictAsync: async () => PIXI.Texture.EMPTY,
            data: { Sound: { get: async () => undefined } },
        } as unknown as DisplayAssetDataInterface;
    }

    let raised: OfferPopup[] = [];
    afterEach(() => {
        raised.forEach(popup => popup.dismiss());
        raised = [];
        while (MenuControls.focused) {
            MenuControls.focused.unbind();
        }
    });

    /** The title's wiring: one popup, its controls fed by the listener. */
    function raise(buttons: { accept: string, refuse?: string },
        pict: string | null = 'nova:5005', departAccepts = false) {
        const controls = new Subject<ControlEvent>();
        const popup = new OfferPopup(displayAssets(), controls,
            { pageKeys: false });
        raised.push(popup);
        const onKey = titlePopupKeyListener(controls);
        let answer: PopupChoice | undefined;
        const shown = popup.show('ATMOS would like to thank ...', buttons,
            { pict, departAccepts }).then(choice => { answer = choice; });
        const press = (key: string,
            extra: { altKey?: boolean, repeat?: boolean } = {}) => {
            let prevented = false;
            onKey({ key, ...extra, preventDefault: () => { prevented = true; } });
            return prevented;
        };
        return { shown, answer: () => answer, press };
    }

    async function settle() {
        for (let i = 0; i < 10; i++) {
            await new Promise(resolve => setTimeout(resolve, 0));
        }
    }

    it('closes on Return (Okay), consuming the key', async () => {
        const { shown, answer, press } = raise({ accept: 'Okay' });
        expect(press('Enter')).toBeTrue();
        await shown;
        expect(answer()).toBe('accept');
    });

    it('closes on Escape, as its lone Okay would', async () => {
        const { shown, answer, press } = raise({ accept: 'Okay' }, null);
        expect(press('Escape')).toBeTrue();
        await shown;
        expect(answer()).toBe('accept');
    });

    it('ignores Option+Return, key repeats and other keys', async () => {
        const { shown, answer, press } = raise({ accept: 'Okay' });
        expect(press('Enter', { altKey: true })).toBeFalse();
        expect(press('Enter', { repeat: true })).toBeFalse();
        press('Escape', { repeat: true });
        expect(press('a')).toBeFalse();
        expect(press(' ')).toBeFalse();
        expect(press('d')).toBeFalse();
        await settle();
        expect(answer()).toBeUndefined();
        press('Enter');
        await shown;
        expect(answer()).toBe('accept');
    });

    it('ignores Return and Escape while a text field has the keyboard',
        async () => {
            const { shown, answer, press } = raise({ accept: 'Okay' });
            const release = beginPixiTextEntry();
            press('Enter');
            press('Escape');
            release();
            await settle();
            expect(answer()).toBeUndefined();
            press('Escape');
            await shown;
            expect(answer()).toBe('accept');
        });

    it('leaves a two-button notice up on Escape; Return picks Okay',
        async () => {
            const { shown, answer, press } =
                raise({ accept: 'Okay', refuse: 'Load Anyway' }, null);
            press('Escape');
            await settle();
            expect(answer()).toBeUndefined();
            press('Enter');
            await shown;
            expect(answer()).toBe('accept');
        });

    it('presses Cancel on Escape when the notice says Escape may',
        async () => {
            const { shown, answer, press } = raise(
                { accept: 'Cancel', refuse: 'Load Anyway' }, null, true);
            press('Escape');
            await shown;
            expect(answer()).toBe('accept');
        });

    it('stops taking keys once the box is closed', async () => {
        const { shown, answer, press } = raise({ accept: 'Okay' });
        press('Enter');
        await shown;
        expect(MenuControls.focused).toBeUndefined();
        expect(press('Enter')).toBeFalse();
        expect(answer()).toBe('accept');
    });
});
