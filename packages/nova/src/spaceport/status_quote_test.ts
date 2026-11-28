import 'jasmine';
import { NovaDataType } from 'novadatainterface/nova_data_interface';
import type {
    DisplayAssetDataInterface, DisplayAssetIds,
} from '../client/gamedata/display_asset_data.js';
import { resolveSetStringSound } from './set_string_requests.js';
import { existingAssetIds, statusQuoteLine } from './status_quote.js';

/**
 * A set string's bare STR# / snd number resolves stock-first, then under
 * its plug-in's prefix; with the served id lists the lookup asks only for
 * ids that exist. arpia's 46 `Q25089`s (its own STR# 25089) used to ask
 * for stock's `nova:25089` first, a 404 every time.
 */
describe('statusQuoteLine / resolveSetStringSound id resolution', () => {
    const TABLES: Record<string, string[]> = {
        'arpia:25089': ['', 'Arpia line'],
        'nova:25040': ['Stock line'],
        'arpia:25040': ['Plug-in line'],
        'nova:25050': ['', '  '],
        'arpia:25050': ['Fallthrough line'],
    };
    const SOUNDS = new Set(['nova:720', 'arpia:5000']);

    function assets(ids?: Promise<DisplayAssetIds>) {
        const asked: string[] = [];
        const displayAssets = {
            ids,
            data: {
                StringTable: {
                    get: async (id: string) => {
                        asked.push(id);
                        if (!TABLES[id]) {
                            throw new Error(`HTTP 404 StringTable/${id}`);
                        }
                        return { id, strings: TABLES[id] };
                    },
                },
                Sound: {
                    get: async (id: string) => {
                        asked.push(id);
                        if (!SOUNDS.has(id)) {
                            throw new Error(`HTTP 404 SoundFile/${id}`);
                        }
                        return {};
                    },
                },
            },
        } as unknown as DisplayAssetDataInterface;
        return { displayAssets, asked };
    }

    const served = (): Promise<DisplayAssetIds> => Promise.resolve({
        [NovaDataType.StringTable]: Object.keys(TABLES),
        [NovaDataType.SoundFile]: [...SOUNDS],
    });

    it('asks only for the plug-in\'s own table when stock has none '
        + '(arpia Q25089)', async () => {
            const { displayAssets, asked } = assets(served());
            expect(await statusQuoteLine(displayAssets, 25089, 'arpia'))
                .toBe('Arpia line');
            expect(asked).toEqual(['arpia:25089']);
        });

    it('keeps the stock-first rule when both define the number',
        async () => {
            const { displayAssets, asked } = assets(served());
            expect(await statusQuoteLine(displayAssets, 25040, 'arpia'))
                .toBe('Stock line');
            expect(asked).toEqual(['nova:25040']);
        });

    it('still falls through a stock table of empty lines to the '
        + 'plug-in\'s', async () => {
            const { displayAssets, asked } = assets(served());
            expect(await statusQuoteLine(displayAssets, 25050, 'arpia'))
                .toBe('Fallthrough line');
            expect(asked).toEqual(['nova:25050', 'arpia:25050']);
        });

    it('asks for nothing when neither defines the number', async () => {
        const { displayAssets, asked } = assets(served());
        expect(await statusQuoteLine(displayAssets, 25999, 'arpia'))
            .toBeUndefined();
        expect(asked).toEqual([]);
    });

    it('asks a stock mission\'s number once', async () => {
        const { displayAssets, asked } = assets(served());
        expect(await statusQuoteLine(displayAssets, 25040, 'nova'))
            .toBe('Stock line');
        expect(asked).toEqual(['nova:25040']);
        expect(await existingAssetIds(displayAssets,
            NovaDataType.StringTable, 25999, 'nova')).toEqual([]);
    });

    it('tries both ids, as before, without id lists', async () => {
        for (const ids of [undefined,
            Promise.reject(new Error('ids failed to load'))]) {
            const { displayAssets, asked } = assets(ids);
            expect(await statusQuoteLine(displayAssets, 25089, 'arpia'))
                .toBe('Arpia line');
            expect(asked).toEqual(['nova:25089', 'arpia:25089']);
        }
    });

    it('resolves a Pxxx sound the same way (arpia P5000)', async () => {
        const { displayAssets, asked } = assets(served());
        expect(await resolveSetStringSound(displayAssets,
            { soundId: 5000, prefix: 'arpia' })).toBe('arpia:5000');
        expect(await resolveSetStringSound(displayAssets,
            { soundId: 720, prefix: 'arpia' })).toBe('nova:720');
        expect(await resolveSetStringSound(displayAssets,
            { soundId: 5001, prefix: 'arpia' })).toBeUndefined();
        expect(asked).toEqual(['arpia:5000', 'nova:720']);
    });
});
