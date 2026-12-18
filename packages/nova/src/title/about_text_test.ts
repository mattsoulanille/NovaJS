import 'jasmine';
import { getDefaultPictData } from 'novadatainterface/pict_data';
import type { DisplayAssetDataInterface } from '../client/gamedata/display_asset_data.js';
import { loadAboutText, loadCreditsLayout, loadNoPilotLine } from './about_text.js';
import { ABOUT_TEXT, fillAboutPlaceholders } from './title_dialogs.js';

describe('about text', () => {
    it('substitutes the registration placeholder', () => {
        expect(fillAboutPlaceholders('Registered to:\n     <REG>\n'))
            .toBe('Registered to:\n     NovaJS (unregistered)\n');
    });

    it('substitutes every occurrence', () => {
        expect(fillAboutPlaceholders('<REG> and <REG>'))
            .not.toContain('<REG>');
    });

    it('leaves text without the placeholder untouched', () => {
        expect(fillAboutPlaceholders('Engine Programming:'))
            .toBe('Engine Programming:');
    });

    it('keeps a usable fallback for data sets with no About dësc', () => {
        expect(ABOUT_TEXT.join('\n')).toContain('Escape Velocity: Nova');
        expect(ABOUT_TEXT.join('\n')).toContain('Ambrosia Software');
    });
});

describe('the title\'s texts out of the game data', () => {
    type Desc = { text: string, graphic: number, graphicId?: string };
    function assets(descs: Record<string, Desc>, asked: string[] = []) {
        return {
            data: {
                Description: {
                    get: async (id: string) => {
                        asked.push(id);
                        if (!descs[id]) {
                            throw new Error(`no ${id}`);
                        }
                        return descs[id];
                    },
                },
                Dialog: {
                    get: async (id: string) => {
                        asked.push(id);
                        return { size: [364, 254], items: [] };
                    },
                },
            },
        } as unknown as DisplayAssetDataInterface;
    }
    const ids = (Description: string[], PictImage: string[], Dialog: string[] = []) =>
        Promise.resolve({ Description, PictImage, Dialog });

    it('joins the stock credits and takes the first picture', async () => {
        expect(await loadAboutText(assets({
            'nova:32767': { text: 'Credits', graphic: 5005, graphicId: 'nova:5005' },
            'nova:32766': { text: 'Thanks', graphic: 5018, graphicId: 'nova:5018' },
        }), ids(['nova:32766', 'nova:32767'], ['nova:5005', 'nova:5018'])))
            .toEqual({ text: 'Credits\n\nThanks', pict: 'nova:5005' });
    });

    it('takes a replaced text\'s picture from its own plug-in (Polycon)', async () => {
        expect((await loadAboutText(assets({
            'nova:32767': { text: 'Polycon', graphic: 7821, graphicId: 'Polycon:7821' },
        }), ids(['nova:32767'], ['Polycon:7821'])))?.pict).toBe('Polycon:7821');
    });

    it('keeps an empty picture pane for a picture the data lacks (White Dwarf), '
        + 'and none where the text names none (EV Classic)', async () => {
        const known = ids(['nova:32767'], []);
        expect((await loadAboutText(assets({
            'nova:32767': { text: 'White Dwarf', graphic: 5005 },
        }), known))?.pict).toBe(getDefaultPictData().id);
        expect((await loadAboutText(assets({
            'nova:32767': { text: 'Classic', graphic: -1 },
        }), known))?.pict).toBeNull();
    });

    it('does not ask for a continuation the data leaves out', async () => {
        const asked: string[] = [];
        await loadAboutText(assets({ 'nova:32767': { text: 'A', graphic: -1 } },
            asked), ids(['nova:32767'], []));
        expect(asked).toEqual(['nova:32767']);
    });

    it('looks for the credits dialog by the last file that has one', async () => {
        const asked: string[] = [];
        await loadCreditsLayout(assets({}, asked),
            ids([], [], ['nova:3003', 'nova:13003', 'skin:3003', 'map:2000']));
        expect(asked).toEqual(['skin:3003']);
        // The stock data has no dialog of its own.
        expect(await loadCreditsLayout(assets({}, asked), ids([], [])))
            .toBeUndefined();
        expect(asked.length).toBe(1);
    });

    it('reads the no-pilot line from STR# 2002', async () => {
        const strings = Array.from({ length: 276 }, () => '');
        const table = (line: string, defined = true) => ({
            ids: Promise.resolve({
                StringTable: defined ? ['nova:2002'] : [], SoundFile: [],
            }),
            data: { StringTable: { get: async () => ({ strings: [...strings.slice(1), line] }) } },
        }) as unknown as DisplayAssetDataInterface;
        expect(await loadNoPilotLine(table('No pilot file detected.')))
            .toBe('No pilot file detected.');
        expect(await loadNoPilotLine(table('unused', false)))
            .toBe('No Pilot File Loaded');
    });
});
