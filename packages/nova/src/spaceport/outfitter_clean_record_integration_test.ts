import 'jasmine';
import { GovtData } from 'novadatainterface/govt_data';
import { OutfitData } from 'novadatainterface/outfit_data';
import * as PIXI from 'pixi.js';
import { Subject } from 'rxjs';
import { SYNTHETIC } from 'novaparse/synthetic/universe';
import { DisplayAssetDataInterface } from '../client/gamedata/display_asset_data.js';
import { getSyntheticGameData } from '../communication/simulation_test_fixture.js';
import { CargoComponent, makeShip } from '../nova_plugin/ship/index.js';
import { ControlEvent } from '../nova_plugin/core/index.js';
import { ControlBitsComponent } from '../nova_plugin/ncb/index.js';
import { CreditsComponent } from '../nova_plugin/player/index.js';
import { LegalGeography, LegalRecords } from '../nova_plugin/reputation/index.js';
import { installHeadlessPixi } from './headless_pixi_fixture.js';
import { MissionUniverse } from './mission_universe.js';
import { Outfitter } from './outfitter.js';

/**
 * oütf ModType 21: "clean legal record with the govt given in ModVal, or
 * with all govts if ModVal is -1" (EVN Bible). No stock or bundled outfit
 * uses it, so nothing exercised Outfitter.applyBuy's branch at all (#312).
 *
 * These drive the REAL Outfitter's applyBuy, on the synthetic scenario,
 * with a map of four systems put in place of the scenario's own: one of
 * a stock gövt, one of another stock gövt, one of a plug-in's gövt, and
 * an independent one. The plug-in's gövt number (300) is one stock does
 * not define. A plug-in resource numbered like a stock one IS the stock
 * one (it overrides it and keeps the "nova:" id), so "a plug-in's own
 * gövt 128 beside stock's" cannot exist: resolveNumberedResource is
 * stock-first, and the third spec pins that half.
 */
describe('a ModType 21 outfit bought at the real outfitter', () => {
    beforeAll(() => installHeadlessPixi());

    const STOCK_GOVT = SYNTHETIC.govts.meridian;
    const OTHER_STOCK_GOVT = SYNTHETIC.govts.raiders;
    const PLUG_GOVT = 'plug:300';
    const STOCK_SYSTEM = 'nova:128';
    const OTHER_STOCK_SYSTEM = 'nova:129';
    const PLUG_SYSTEM = 'plug:128';
    const INDEPENDENT_SYSTEM = 'plug:129';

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

    /**
     * An open outfitter whose pilot is wanted (-500) in all four systems,
     * and has a good name (+40) nowhere. Returns the records the shop
     * edits and a way to buy an outfit written by `writer` whose ModVal
     * is `modVal`.
     */
    async function wantedEverywhere() {
        const gameData = await getSyntheticGameData();
        const entity = makeShip(
            await gameData.data.Ship.get(SYNTHETIC.ships.skiff));
        entity.components.set(CreditsComponent, { credits: 100_000 });
        entity.components.set(CargoComponent, new Map());
        entity.components.set(ControlBitsComponent, new Set<number>());
        const outfitter = new Outfitter(displayAssets(), gameData,
            new Subject<ControlEvent>());
        await outfitter.buildPromise;

        const stockGovts: (readonly [string, GovtData])[] =
            (outfitter as any).govts;
        const plugGovt: GovtData = {
            ...stockGovts.find(([id]) => id === STOCK_GOVT)![1],
            id: PLUG_GOVT, name: 'Plug-in League',
        };
        const govts = [...stockGovts, [PLUG_GOVT, plugGovt] as const];
        (outfitter as any).govts = govts;
        const system = (id: string, govt: string | null, x: number) =>
            ({ id, govt, links: [], position: [x, 0] as const });
        const geography = new LegalGeography([
            system(STOCK_SYSTEM, STOCK_GOVT, 0),
            system(OTHER_STOCK_SYSTEM, OTHER_STOCK_GOVT, 10),
            system(PLUG_SYSTEM, PLUG_GOVT, 20),
            system(INDEPENDENT_SYSTEM, null, 30),
        ], govts);
        spyOn(MissionUniverse.shared(gameData), 'legalGeography')
            .and.returnValue(geography);

        const shown = outfitter.show(entity);
        for (let i = 0; i < 6000 && !outfitter.container.visible; i++) {
            await new Promise(resolve => setTimeout(resolve, 10));
        }
        expect(outfitter.container.visible).toBe(true);

        const records: LegalRecords = (outfitter as any).records;
        for (const id of geography.systemIds) {
            records.set(id, -500);
        }
        // A record that is already good, to show a clean never lowers it.
        records.set('plug:130', 40);

        const voucher =
            await gameData.data.Outfit.get(SYNTHETIC.outfits.dockVoucher);
        const buy = (writer: string, modVal: number) => {
            const outfit: OutfitData = {
                ...voucher, name: 'Clean Slate', price: 1000,
                writerPrefix: writer, cleanLegalRecord: modVal,
                // Stays aboard, like any ordinary outfit.
                removeAfterPurchase: false,
            };
            const before = (outfitter as any).credits.credits;
            (outfitter as any).applyBuy(outfit);
            expect(before - (outfitter as any).credits.credits).toBe(1000);
        };
        const close = async () => {
            outfitter.dismiss();
            await shown;
        };
        return { records, buy, close };
    }

    it('cleans the systems of a plug-in\'s own gövt and no others',
        async () => {
            const { records, buy, close } = await wantedEverywhere();
            // 300 is the plug-in's own: stock has no gövt 300. The fixed
            // `nova:` prefix this used to carry found no govt at all.
            buy('plug', 300);
            expect(records.get(PLUG_SYSTEM)).toBe(0);
            expect(records.get(STOCK_SYSTEM)).toBe(-500);
            expect(records.get(OTHER_STOCK_SYSTEM)).toBe(-500);
            expect(records.get(INDEPENDENT_SYSTEM)).toBe(-500);
            expect(records.get('plug:130')).toBe(40);
            await close();
        }, 120_000);

    it('cleans every system, independent ones included, for ModVal -1',
        async () => {
            const { records, buy, close } = await wantedEverywhere();
            buy('plug', -1);
            expect(records.get(PLUG_SYSTEM)).toBe(0);
            expect(records.get(STOCK_SYSTEM)).toBe(0);
            expect(records.get(OTHER_STOCK_SYSTEM)).toBe(0);
            expect(records.get(INDEPENDENT_SYSTEM)).toBe(0);
            expect(records.get('plug:130')).toBe(40);
            await close();
        }, 120_000);

    it('reads a number stock defines as the stock gövt, whoever wrote '
        + 'the outfit', async () => {
            const { records, buy, close } = await wantedEverywhere();
            buy('plug', 128);
            expect(records.get(STOCK_SYSTEM)).toBe(0);
            expect(records.get(OTHER_STOCK_SYSTEM)).toBe(-500);
            expect(records.get(PLUG_SYSTEM)).toBe(-500);
            expect(records.get(INDEPENDENT_SYSTEM)).toBe(-500);
            await close();
        }, 120_000);
});
