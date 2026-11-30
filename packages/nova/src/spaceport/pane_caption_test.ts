import 'jasmine';
import { getDefaultOutfitData } from 'novadatainterface/outfit_data';
import { getDefaultShipData } from 'novadatainterface/ship_data';
import * as PIXI from 'pixi.js';
import { Subject } from 'rxjs';
import { DisplayAssetDataInterface } from '../client/gamedata/display_asset_data.js';
import { SimulationGameDataInterface } from '../client/gamedata/simulation_game_data.js';
import { ControlEvent } from '../nova_plugin/core/index.js';
import { installHeadlessPixi } from './headless_pixi_fixture.js';
import {
    BODY_LINE_HEIGHT, CAPTION_ROW_CLEARANCE, Outfitter, STATUS_WRAP_WIDTH,
} from './outfitter.js';
import { captionFits, captionTop, PaneCaption } from './pane_caption.js';
import { Shipyard, SHIPYARD_CAPTION_ROW } from './shipyard.js';
import { SHOP_DESCRIPTION_PANE } from './scroll_text_pane.js';

/**
 * The shops' denial caption, bottom-anchored (Matthew, 2026-11-30: "You
 * need a launcher for this ammunition." wrapped and its second line was
 * cut by the outfitter info box's bottom edge).
 *
 * Geometry, outfitter (dialog y = screen y - 540 at 1920x1080; a text's
 * ink starts 2 px below its y):
 *
 *   row          y    ink (screen)   source
 *   You Have     69   611-617        outfitter/earth_outfitter_cant_*.png
 *   Available   105   647-653        "
 *   caption     138   680-688        " (one line, every capture)
 *   box rule          694            "
 *
 * A line under the caption row would ink 692-700, across the rule, so a
 * caption of n lines starts at 138 - 12 (n - 1): two at 126, three at 114.
 * A caption keeps a line and a half (18 px) under the lowest readout row,
 * so two lines fit under "Available:"; three or more take the mass rows'
 * place, and under "You Have:" there is room for five.
 */
describe('the shops\' bottom-anchored caption', () => {
    beforeAll(() => installHeadlessPixi());

    const ROW = 138;
    const AVAILABLE = 105;
    const YOU_HAVE = 69;

    it('keeps the measured one-line row and grows upward by whole lines',
        () => {
            expect(BODY_LINE_HEIGHT).toBe(12);
            expect(captionTop(0, ROW, 12)).toBe(ROW);
            expect(captionTop(1, ROW, 12)).toBe(ROW);
            expect(captionTop(2, ROW, 12)).toBe(126);
            expect(captionTop(3, ROW, 12)).toBe(114);
            expect(captionTop(4, ROW, 12)).toBe(102);
        });

    it('keeps every line inside the outfitter box', () => {
        // The last line's ink ends at y + 2 + 8 (a descender), screen 688:
        // under the box's bottom rule at 694 with five rows to spare,
        // where a line BELOW the row would have reached 700.
        const lastLineInkBottom = 540 + ROW + 10;
        expect(lastLineInkBottom).toBeLessThan(694);
        expect(lastLineInkBottom + BODY_LINE_HEIGHT).toBeGreaterThan(694);
    });

    it('fits two lines under the mass rows, and five under "You Have:"',
        () => {
            expect(CAPTION_ROW_CLEARANCE).toBe(18);
            const underMass = AVAILABLE + CAPTION_ROW_CLEARANCE;
            expect(captionFits(2, ROW, 12, underMass)).toBe(true);
            expect(captionFits(3, ROW, 12, underMass)).toBe(false);
            const underCredits = YOU_HAVE + CAPTION_ROW_CLEARANCE;
            expect(captionFits(5, ROW, 12, underCredits)).toBe(true);
            expect(captionFits(6, ROW, 12, underCredits)).toBe(false);
        });

    it('never starts above its ceiling', () => {
        expect(captionTop(7, ROW, 12, 78)).toBe(78);
        expect(captionTop(2, ROW, 12, 78)).toBe(126);
    });

    it('wraps inside the info box\'s black interior', () => {
        // Interior to screen x 1333 (frame from 1334), caption from 1196.
        expect(1196 + STATUS_WRAP_WIDTH - 1).toBe(1333);
    });

    it('sits the shipyard\'s last line one line above its pane\'s foot',
        () => {
            // The pane's last interior row (it runs y -153..116).
            const paneBottom = SHOP_DESCRIPTION_PANE.y
                + SHOP_DESCRIPTION_PANE.height - 1;
            expect(paneBottom).toBe(116);
            // The caption row's line box ends inside the pane; a line
            // under it would not.
            const lineBottom = (top: number) => top + BODY_LINE_HEIGHT - 1;
            expect(lineBottom(SHIPYARD_CAPTION_ROW))
                .toBeLessThanOrEqual(paneBottom);
            expect(lineBottom(SHIPYARD_CAPTION_ROW + BODY_LINE_HEIGHT))
                .toBeGreaterThan(paneBottom);
        });

    describe('PaneCaption', () => {
        // The headless canvas advances every character 6 px, so a 60 px
        // wrap holds ten characters a line.
        const style = { fontSize: 9, lineHeight: 12, wordWrap: true,
            wordWrapWidth: 60 };

        it('re-places itself whenever its text changes', () => {
            const seen: number[] = [];
            const caption = new PaneCaption(style, { lastLineTop: ROW,
                pitch: 12, onLayout: lines => seen.push(lines) });
            expect(caption.name).toBe('StatusCaption');
            expect(caption.y).toBe(ROW);
            expect(caption.lineCount).toBe(0);

            caption.text = 'aaaa bbbb';
            expect(caption.lineCount).toBe(1);
            expect(caption.y).toBe(ROW);
            caption.text = 'aaaa bbbb cccc dddd';
            expect(caption.lineCount).toBe(2);
            expect(caption.y).toBe(126);
            caption.text = 'aaaa bbbb cccc dddd eeee ffff';
            expect(caption.y).toBe(114);
            caption.text = '';
            expect(caption.y).toBe(ROW);
            expect(seen).toEqual([0, 1, 2, 3, 0]);
        });

        it('stops at its ceiling', () => {
            let ceiling = 120;
            const caption = new PaneCaption(style, { lastLineTop: ROW,
                pitch: 12, ceiling: () => ceiling });
            caption.text = 'aaaa bbbb cccc dddd eeee ffff';
            expect(caption.y).toBe(120);
            ceiling = 0;
            caption.relayout();
            expect(caption.y).toBe(114);
        });
    });

    describe('in the real menus', () => {
        function displayAssets(): DisplayAssetDataInterface {
            return {
                spriteFromPict: () => new PIXI.Sprite(),
                spriteFromPictAsync: async () => new PIXI.Sprite(),
                textureFromPict: () => PIXI.Texture.EMPTY,
                textureFromPictAsync: async () => PIXI.Texture.EMPTY,
                textureFromCicn: async () => PIXI.Texture.EMPTY,
                textureFromPpat: async () => PIXI.Texture.EMPTY,
                data: {},
            } as unknown as DisplayAssetDataInterface;
        }

        function simulationData(): SimulationGameDataInterface {
            const ship = { ...getDefaultShipData(), id: 'nova:128', pict: '' };
            const outfit = { ...getDefaultOutfitData(), id: 'nova:200',
                pict: '' };
            return {
                ids: Promise.resolve({
                    Ship: [ship.id], Outfit: [outfit.id], Govt: [],
                    Weapon: [], Planet: [], System: [], Mission: [], Pers: [],
                    Cron: [], Rank: [], Fleet: [], Dude: [], Junk: [],
                    Oops: [], Asteroid: [], SpriteSheet: [], PlayerStart: [],
                }),
                data: {
                    Ship: { get: async () => ship },
                    Outfit: { get: async () => outfit },
                    Govt: { get: async () => undefined },
                },
            } as unknown as SimulationGameDataInterface;
        }

        interface OutfitterView {
            text: Record<'status', PaneCaption>
                & Record<'itemMass' | 'mass' | 'availableMass' | 'freeMass',
                    PIXI.Text>;
            setMassRowsShown(shown: boolean): void;
        }

        /** A caption of `lines` full lines at 138 px (6 px characters). */
        function captionOf(lines: number): string {
            // 138 px holds 23 characters: three five-letter words and
            // their spaces (17) fit, a fourth (23) fits, a fifth does not.
            const line = 'aaaaa bbbbb ccccc ddddd';
            return Array.from({ length: lines }, () => line).join(' ');
        }

        it('lets a three-line outfitter caption take the mass rows\' place',
            async () => {
                const outfitter = new Outfitter(displayAssets(),
                    simulationData(), new Subject<ControlEvent>());
                await outfitter.buildPromise;
                const view = outfitter as unknown as OutfitterView;
                const status = view.text.status;
                const massRows = () => [view.text.itemMass, view.text.mass,
                    view.text.availableMass, view.text.freeMass]
                    .map(row => row.visible);

                view.setMassRowsShown(true);
                status.text = captionOf(1);
                expect(status.lineCount).toBe(1);
                expect(status.y).toBe(ROW);
                expect(massRows()).toEqual([true, true, true, true]);

                status.text = captionOf(2);
                expect(status.lineCount).toBe(2);
                expect(status.y).toBe(126);
                expect(massRows()).toEqual([true, true, true, true]);

                status.text = captionOf(3);
                expect(status.lineCount).toBe(3);
                expect(status.y).toBe(114);
                expect(massRows()).toEqual([false, false, false, false]);

                status.text = captionOf(4);
                expect(status.y).toBe(102);
                expect(massRows()).toEqual([false, false, false, false]);

                // A shorter caption gives the rows back.
                status.text = captionOf(1);
                expect(status.y).toBe(ROW);
                expect(massRows()).toEqual([true, true, true, true]);

                // A weightless item never shows them, whatever the caption.
                view.setMassRowsShown(false);
                expect(massRows()).toEqual([false, false, false, false]);
                status.text = captionOf(5);
                expect(status.y).toBe(90);
                // Past the room, the block stops under "You Have:".
                status.text = captionOf(7);
                expect(status.y).toBe(YOU_HAVE + CAPTION_ROW_CLEARANCE);
            });

        it('anchors the shipyard caption\'s last line on its row', async () => {
            const shipyard = new Shipyard(displayAssets(), simulationData(),
                new Subject<ControlEvent>());
            await shipyard.buildPromise;
            const status = (shipyard as unknown as
                { text: { status: PaneCaption } }).text.status;
            status.text = 'You must recall your fighters before trading in '
                + 'your ship!';
            expect(status.lineCount).toBeGreaterThan(1);
            expect(status.y).toBe(SHIPYARD_CAPTION_ROW
                - (status.lineCount - 1) * BODY_LINE_HEIGHT);
            status.text = '';
            expect(status.y).toBe(SHIPYARD_CAPTION_ROW);
        });
    });
});
