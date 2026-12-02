import 'jasmine';
import { getDefaultTitleScreenData } from 'novadatainterface/title_screen_data';
import * as PIXI from 'pixi.js';
import type { DisplayAssetDataInterface } from '../client/gamedata/display_asset_data.js';
import { SLIDE_ROWS } from './title_rollin.js';
import {
    hotkeyActionFor, shipClassLines, statusLayers, titleButtonSpecs,
    titleSlideRows, titleSpriteTextures,
} from './title_screen.js';

describe('title screen hotkeys', () => {
    it('maps each command letter to its action', () => {
        expect(hotkeyActionFor({ key: 'n' })).toBe('newPilot');
        expect(hotkeyActionFor({ key: 'o' })).toBe('openPilot');
        expect(hotkeyActionFor({ key: 'q' })).toBe('quit');
        expect(hotkeyActionFor({ key: 'e' })).toBe('enterShip');
        expect(hotkeyActionFor({ key: 'p' })).toBe('setPrefs');
        expect(hotkeyActionFor({ key: 'a' })).toBe('about');
        // `x`: the acknowledgements (remeasure rr_title2), no button.
        expect(hotkeyActionFor({ key: 'x' })).toBe('acknowledgements');
    });

    it('is case-insensitive (a capitalized letter still maps)', () => {
        expect(hotkeyActionFor({ key: 'N' })).toBe('newPilot');
        expect(hotkeyActionFor({ key: 'A' })).toBe('about');
    });

    it('ignores non-hotkey keys', () => {
        expect(hotkeyActionFor({ key: 'b' })).toBeUndefined();
        expect(hotkeyActionFor({ key: 'Enter' })).toBeUndefined();
        expect(hotkeyActionFor({ key: 'ArrowUp' })).toBeUndefined();
        expect(hotkeyActionFor({ key: ' ' })).toBeUndefined();
    });

    it('ignores hotkeys while a modifier is held (Cmd/Ctrl/Alt)', () => {
        // e.g. Cmd+Q must remain the browser's quit, not "quit Nova".
        expect(hotkeyActionFor({ key: 'q', metaKey: true })).toBeUndefined();
        expect(hotkeyActionFor({ key: 'n', ctrlKey: true })).toBeUndefined();
        expect(hotkeyActionFor({ key: 'a', altKey: true })).toBeUndefined();
    });
});

describe('title screen ship class lines', () => {
    it('puts the shïp subtitle on a second line, as the original does',
        () => {
            // shïp 129: title_screen.png reads "Heavy Shuttle / Version A".
            expect(shipClassLines('Heavy Shuttle', 'Version A'))
                .toEqual(['Heavy Shuttle', 'Version A']);
        });

    it('drops a name\'s ;comment suffix', () => {
        expect(shipClassLines('Heavy Shuttle;Second-Hand - poor',
            'Version A')).toEqual(['Heavy Shuttle', 'Version A']);
    });

    it('has no second line without a distinct subtitle', () => {
        expect(shipClassLines('Raven', '')).toEqual(['Raven', '']);
        expect(shipClassLines('Raven')).toEqual(['Raven', '']);
        expect(shipClassLines('Raven;Cloaking', 'Raven'))
            .toEqual(['Raven', '']);
    });
});

describe('title screen pilot block layers', () => {
    it('puts labels and indented values on one shared line grid', () => {
        const [labels, values] = statusLayers([
            ['Ship Class:'], ['', 'Heavy Shuttle'], ['', 'Version A'], [''],
            ['Current Date:'], ['', 'Nov. 27th, 1177 NC'],
        ]);
        expect(labels.split('\n'))
            .toEqual(['Ship Class:', '', '', '', 'Current Date:', '']);
        expect(values.split('\n')).toEqual(['', '  Heavy Shuttle',
            '  Version A', '', '', '  Nov. 27th, 1177 NC']);
    });
});

describe('title layout from the data', () => {
    it('keeps the stock buttons, rows and rollover frames', () => {
        const specs = titleButtonSpecs(getDefaultTitleScreenData());
        expect(specs.map(s => [s.label, s.action, s.row, s.rollover,
            s.sprite.image, s.sprite.position.x, s.sprite.position.y])).toEqual([
            ['New Pilot', 'newPilot', 0, 0, 'nova:8050', 349, 400],
            ['Enter Ship', 'enterShip', 0, 3, 'nova:8053', 555, 401],
            ['Open Pilot', 'openPilot', 1, 1, 'nova:8051', 344, 464],
            ['Set Prefs', 'setPrefs', 1, 4, 'nova:8054', 581, 464],
            ['Quit Nova', 'quit', 2, 2, 'nova:8052', 345, 528],
            ['About Nova', 'about', 2, 5, 'nova:8055', 580, 528],
        ]);
        expect(titleSlideRows(getDefaultTitleScreenData())).toEqual([...SLIDE_ROWS]);
    });

    it('moves the buttons and slides where a total conversion puts them', () => {
        // Colosseum: its buttons down the left edge, 2 x 1 slide strips.
        const layout = getDefaultTitleScreenData();
        const ys = [324, 377, 536, 271, 430, 483];
        layout.buttons = layout.buttons.map((b, i) => ({
            ...b, source: 'pict', image: `ctc:${8050 + i}`, frameWidth: 126,
            frameHeight: 27, position: { x: 161, y: ys[i] },
        }));
        layout.slides = layout.slides.map((s, i) => ({
            ...s, frameWidth: 2, frameHeight: 1, rows: 2,
            position: [{ x: 929, y: 85 }, { x: 333, y: 443 }, { x: 333, y: 500 }][i],
        }));
        expect(titleButtonSpecs(layout).map(s =>
            [s.label, s.row, s.sprite.position.y])).toEqual([
            ['New Pilot', 0, 324], ['Enter Ship', 0, 271],
            ['Open Pilot', 1, 377], ['Set Prefs', 1, 430],
            ['Quit Nova', 2, 536], ['About Nova', 2, 483],
        ]);
        expect(titleSlideRows(layout).map(r => [r.frames, r.width, r.height, r.x, r.y]))
            .toEqual([[2, 2, 1, 929, 85], [2, 2, 1, 333, 443], [2, 2, 1, 333, 500]]);
    });

    it('cuts the logo by its spïn, never by the stock frame size', async () => {
        // Colosseum's logo, PICT 8010 478 x 294, spïn 606 478 x 147 1 x 2.
        // Cut as seven stock 654 x 209 frames, five of them were empty and
        // the random frame change blanked the logo again and again.
        const image = { width: 478, height: 294 };
        const strip = new PIXI.Texture(new PIXI.BaseTexture(
            new PIXI.CanvasResource(image as unknown as HTMLCanvasElement)));
        const assets = {
            textureFromPictAsync: async (id: string) => {
                expect(id).toBe('nova:8010');
                return strip;
            },
        } as unknown as DisplayAssetDataInterface;
        const frames = await titleSpriteTextures(assets, {
            source: 'pict', image: 'nova:8010', mask: '', frameWidth: 478,
            frameHeight: 147, columns: 1, rows: 2,
        });
        expect(frames.map(f => [f.frame.x, f.frame.y, f.frame.width, f.frame.height]))
            .toEqual([[0, 0, 478, 147], [0, 147, 478, 147]]);
        expect(await titleSpriteTextures(assets, {
            source: 'none', image: '', mask: '', frameWidth: 0, frameHeight: 0,
            columns: 1, rows: 1,
        })).toEqual([]);
    });

    it('gives a slide the data lacks no frames (its row lands at once)', () => {
        const layout = getDefaultTitleScreenData();
        layout.slides[2] = { ...layout.slides[2], source: 'none', image: '' };
        expect(titleSlideRows(layout)[2].frames).toBe(0);
    });
});
