import 'jasmine';
import * as PIXI from 'pixi.js';
import {
    getDefaultStringTableData, StringTableData,
} from 'novadatainterface/string_table_data';
import { DisplayAssetDataInterface } from '../client/gamedata/display_asset_data.js';
import {
    getIntegrationGameData, getPluginGameData,
} from '../communication/simulation_test_fixture.js';
import { Button } from './button.js';
import {
    BUTTON_LABELS_TABLE, ButtonLabel, buttonLabel, buttonLabelNow,
    loadButtonLabels, resolveButtonLabel, STOCK_BUTTON_LABELS,
    stockButtonLabel,
} from './button_labels.js';
import { installHeadlessPixi } from './headless_pixi_fixture.js';

/** Display assets whose StringTable is `get`, and whose PICTs are blank. */
function assetsWith(get: (id: string) => Promise<StringTableData>)
    : DisplayAssetDataInterface {
    return {
        data: { StringTable: { get } },
        spriteFromPict: () => new PIXI.Sprite(),
        textureFromPict: () => PIXI.Texture.EMPTY,
        textureFromPictAsync: async () => PIXI.Texture.EMPTY,
    } as unknown as DisplayAssetDataInterface;
}

/** A STR# 150 that is stock but for entry 6 (ARPIA2's spelling). */
function britishTable(): StringTableData {
    const strings = [...STOCK_BUTTON_LABELS];
    strings[ButtonLabel.TradeCenter] = 'Trade Centre';
    return {
        ...getDefaultStringTableData(), id: BUTTON_LABELS_TABLE,
        name: 'button labels', strings,
    };
}

/** Display assets over a real parsed data set's string tables. */
function assetsOver(gameData: { data: { StringTable: {
    get(id: string): Promise<StringTableData> } } })
    : DisplayAssetDataInterface {
    return assetsWith(id => gameData.data.StringTable.get(id));
}

describe('STR# 150 button labels', () => {
    beforeAll(() => installHeadlessPixi());

    it('names every stock caption by its index', () => {
        expect(STOCK_BUTTON_LABELS.length).toBe(61);
        expect(stockButtonLabel(ButtonLabel.Leave)).toBe('Leave');
        expect(stockButtonLabel(ButtonLabel.TradeCenter))
            .toBe('Trade Center');
        expect(stockButtonLabel(ButtonLabel.OfferBribe)).toBe('Offer Bribe');
        expect(stockButtonLabel(ButtonLabel.InfoCargo)).toBe('Cargo');
        expect(stockButtonLabel(ButtonLabel.PlunderCargo)).toBe('Cargo');
        expect(stockButtonLabel(ButtonLabel.JettisonCargo))
            .toBe('Jettison Cargo');
    });

    it('falls back to the stock caption for a missing or blank entry', () => {
        expect(resolveButtonLabel(undefined, ButtonLabel.Done)).toBe('Done');
        expect(resolveButtonLabel(['Go'], ButtonLabel.Done)).toBe('Done');
        expect(resolveButtonLabel(['', '', '', '', '  '], ButtonLabel.Done))
            .toBe('Done');
        expect(resolveButtonLabel(['', '', '', '', 'Fin'], ButtonLabel.Done))
            .toBe('Fin');
    });

    it('keeps the stock captions when the data has no STR# 150', async () => {
        const assets = assetsWith(async () => {
            throw new Error('no such STR#');
        });
        expect(await buttonLabel(assets, ButtonLabel.TradeCenter))
            .toBe('Trade Center');
        expect(buttonLabelNow(assets, ButtonLabel.Recharge))
            .toBe('Recharge');
    });

    it('reads the table once per data set', async () => {
        const get = jasmine.createSpy('get')
            .and.callFake(async () => britishTable());
        const assets = assetsWith(get);
        await loadButtonLabels(assets);
        await loadButtonLabels(assets);
        expect(buttonLabelNow(assets, ButtonLabel.TradeCenter))
            .toBe('Trade Centre');
        expect(get).toHaveBeenCalledOnceWith(BUTTON_LABELS_TABLE);
    });

    it('captions a Button from the data, named by the stock wording',
        async () => {
            const assets = assetsWith(async () => britishTable());
            await loadButtonLabels(assets);
            const button = new Button(assets, ButtonLabel.TradeCenter, 120);
            expect(button.label).toBe('Trade Centre');
            expect(button.container.name).toBe('Button:Trade Center');
            button.setLabel(ButtonLabel.Leave);
            expect(button.label).toBe('Leave');
        });

    it('re-captions a Button built before the table was read', async () => {
        let resolve!: (table: StringTableData) => void;
        const assets = assetsWith(() => new Promise(r => resolve = r));
        const button = new Button(assets, ButtonLabel.TradeCenter, 120);
        expect(button.label).toBe('Trade Center');
        resolve(britishTable());
        await loadButtonLabels(assets);
        await Promise.resolve();
        expect(button.label).toBe('Trade Centre');
    });

    it('does not undo a caption set while the table was being read',
        async () => {
            let resolve!: (table: StringTableData) => void;
            const assets = assetsWith(() => new Promise(r => resolve = r));
            const button = new Button(assets, ButtonLabel.Accept, 120);
            button.setLabel('Go after them');
            resolve(britishTable());
            await loadButtonLabels(assets);
            await Promise.resolve();
            expect(button.label).toBe('Go after them');
        });

    describe('in the real data', () => {
        it('reads "Trade Center" from stock Nova', async () => {
            const assets = assetsOver(await getIntegrationGameData());
            expect(await buttonLabel(assets, ButtonLabel.TradeCenter))
                .toBe('Trade Center');
            // The rest of the list is the stock fallback, word for word.
            await loadButtonLabels(assets);
            for (let i = 0; i < STOCK_BUTTON_LABELS.length; i++) {
                expect(buttonLabelNow(assets, i as never))
                    .withContext(`STR# 150 #${i}`)
                    .toBe(STOCK_BUTTON_LABELS[i]);
            }
        }, 120_000);

        it('reads ARPIA2\'s "Trade Centre" with the plug-in loaded: its '
            + 'STR# 150 replaces the stock list', async () => {
            const gameData = await getPluginGameData('arpia');
            if (!gameData) {
                pending('the arpia plug-in is not installed');
                return;
            }
            const assets = assetsOver(gameData);
            expect(await buttonLabel(assets, ButtonLabel.TradeCenter))
                .toBe('Trade Centre');
            expect(buttonLabelNow(assets, ButtonLabel.Outfitter))
                .toBe('Outfitter');
            const button = new Button(assets, ButtonLabel.TradeCenter, 120);
            expect(button.label).toBe('Trade Centre');
            expect(button.container.name).toBe('Button:Trade Center');
        }, 120_000);
    });
});
