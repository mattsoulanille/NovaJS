import 'jasmine';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { Entity } from 'nova_ecs/entity';
import { MultiplayerData } from 'nova_ecs/plugins/multiplayer_plugin';
import { TradeTier } from 'novadatainterface/planet_data';
import { SYNTHETIC } from 'novaparse/synthetic/universe';
import * as PIXI from 'pixi.js';
import { buildResourceFork } from 'resource_fork/write';
import { Subject } from 'rxjs';
import { DisplayAssetDataInterface } from '../client/gamedata/display_asset_data.js';
import {
    getIntegrationGameData, getSyntheticGameData, makeSyntheticGameData,
    SYNTHETIC_DATA_ROOT,
} from '../communication/simulation_test_fixture.js';
import { ControlEvent } from '../nova_plugin/core/index.js';
import {
    standardTradeGoods, tierPrice, TradeGood,
} from '../nova_plugin/economy/index.js';
import { ActiveRanksComponent, ControlBitsComponent }
    from '../nova_plugin/ncb/index.js';
import {
    CreditsComponent, GameDateComponent, MissionsComponent,
} from '../nova_plugin/player/index.js';
import {
    CargoComponent, OutfitsStateComponent, ShipComponent,
    STANDARD_COMMODITY_BASE_PRICES,
} from '../nova_plugin/ship/index.js';
import { novaDataInstalled, requireNovaData } from '../test_support/nova_data_gate.js';
import { installHeadlessPixi } from './headless_pixi_fixture.js';
import { LandedTransaction } from './landed_transaction.js';
import { MissionUniverse } from './mission_universe.js';
import { TradeCenter } from './trade_center.js';

/**
 * #311: the six standard commodities' base prices are STR# 4004, and a
 * plug-in that replaces that table reprices the exchange. They used to
 * be a constant in the code, so such a plug-in traded at stock prices.
 *
 * The plug-in here is real: a second data file in a Plug-ins folder
 * beside a copy of the synthetic scenario, holding nothing but a STR#
 * 4004, parsed by the same NovaParse the game uses. The REAL TradeCenter
 * is then opened at the scenario's port and its rows read.
 */
describe('the trade center with a plug-in\'s STR# 4004', () => {
    const PORT = SYNTHETIC.planets.port;
    /** Not one of them a stock price. */
    const PLUG_IN_PRICES = [60, 400, 701, 1000, 250, 500];
    let root: string;

    /** A STR# resource: a count, then Pascal strings. */
    function strn(strings: string[]): number[] {
        const bytes = [strings.length >> 8, strings.length & 0xff];
        for (const s of strings) {
            bytes.push(s.length, ...[...s].map(c => c.charCodeAt(0)));
        }
        return bytes;
    }

    /** The synthetic scenario plus a plug-in holding `prices` as STR# 4004. */
    function scenarioWithPrices(prices: string[]) {
        const files = path.join(root, 'Nova Files');
        const plugins = path.join(root, 'Plug-ins');
        fs.mkdirSync(files, { recursive: true });
        fs.mkdirSync(plugins, { recursive: true });
        for (const name of fs.readdirSync(
            path.join(SYNTHETIC_DATA_ROOT, 'Nova Files'))) {
            fs.copyFileSync(path.join(SYNTHETIC_DATA_ROOT, 'Nova Files', name),
                path.join(files, name));
        }
        fs.writeFileSync(path.join(plugins, 'Repriced.ndat'),
            new Uint8Array(buildResourceFork([{
                type: 'STR#', id: 4004, name: 'Cargo prices',
                data: strn(prices),
            }])));
        return makeSyntheticGameData(root);
    }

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

    /** The rows the real trade center shows a pilot landed at the port. */
    async function exchangeRows(
        gameData: ReturnType<typeof makeSyntheticGameData>) {
        const entity = new Entity('pilot')
            .addComponent(ShipComponent, { id: SYNTHETIC.ships.skiff })
            .addComponent(MultiplayerData, { owner: 'peer-1' })
            .addComponent(CreditsComponent, { credits: 100_000 })
            .addComponent(OutfitsStateComponent, new Map())
            .addComponent(CargoComponent, new Map())
            .addComponent(MissionsComponent, new Map())
            .addComponent(ControlBitsComponent, new Set<number>())
            .addComponent(ActiveRanksComponent, new Set<string>())
            .addComponent(GameDateComponent, { day: 1, month: 1, year: 1177 });
        const universe = new MissionUniverse(gameData);
        const transaction = await LandedTransaction.open(entity, gameData,
            universe, PORT);
        const controlEvents = new Subject<ControlEvent>();
        const exchange = new TradeCenter(displayAssets(), gameData,
            controlEvents, PORT);
        await exchange.buildPromise;
        exchange.transaction = transaction;
        const shown = exchange.show(entity);
        for (let i = 0; i < 6000 && !exchange.container.visible; i++) {
            await new Promise(resolve => setTimeout(resolve, 10));
        }
        expect(exchange.container.visible).toBe(true);
        const goods: TradeGood[] = [...(exchange as any).goods];
        const trade = exchange as unknown as { buy(): void };
        // One click on the first row: what the player is charged.
        const before = transaction.state.credits.credits;
        trade.buy();
        const charged = before - transaction.state.credits.credits;
        const bought = transaction.state.cargo.get(goods[0].key) ?? 0;
        controlEvents.next({ action: 'depart', state: 'start' });
        await shown;
        return { goods, charged, bought };
    }

    /** What each standard row should cost, from the port's own tiers. */
    async function expectedPrices(
        gameData: ReturnType<typeof makeSyntheticGameData>,
        prices: readonly number[]) {
        const planet = await gameData.data.Planet.get(PORT);
        const expected: [string, number][] = [];
        planet.tradeTiers.forEach((tier: TradeTier | null, index: number) => {
            if (tier) {
                expected.push([`cargo:${index}`, tierPrice(prices[index], tier)]);
            }
        });
        return expected;
    }

    beforeAll(() => installHeadlessPixi());
    beforeEach(() => {
        root = fs.mkdtempSync(path.join(os.tmpdir(), 'novajs-str4004-'));
    });
    afterEach(() => {
        fs.rmSync(root, { recursive: true, force: true });
    });

    it('parses the plug-in\'s table in place of the scenario\'s own',
        async () => {
            const gameData = scenarioWithPrices(PLUG_IN_PRICES.map(String));
            const start = await gameData.data.PlayerStart.get(
                (await gameData.ids).PlayerStart[0]!);
            expect(start.commodityBasePrices).toEqual(PLUG_IN_PRICES);
            // The names are untouched: the plug-in has no STR# 4000.
            expect(start.cargoNames[0]).toBe('Food');
        }, 120_000);

    it('shows and charges the plug-in\'s prices at the real trade center',
        async () => {
            const gameData = scenarioWithPrices(PLUG_IN_PRICES.map(String));
            const { goods, charged, bought } = await exchangeRows(gameData);
            const standard = goods.filter(g => g.key.startsWith('cargo:'));
            const expected = await expectedPrices(gameData, PLUG_IN_PRICES);
            expect(expected.length).toBeGreaterThan(0);
            expect(standard.map(g => [g.key, g.price])).toEqual(expected);
            // And not one of them is what stock's table would give.
            const stock = await expectedPrices(gameData,
                STANDARD_COMMODITY_BASE_PRICES);
            for (const [index, [, price]] of expected.entries()) {
                expect(price).not.toBe(stock[index][1]);
            }
            expect(bought).toBeGreaterThan(0);
            expect(charged).toBe(bought * goods[0].price);
        }, 120_000);

    it('keeps the scenario\'s price for a commodity a short plug-in '
        + 'table leaves out', async () => {
            // Two strings: food and industrial repriced, the rest stock.
            const gameData = scenarioWithPrices(['60', '400']);
            const start = await gameData.data.PlayerStart.get(
                (await gameData.ids).PlayerStart[0]!);
            expect(start.commodityBasePrices)
                .toEqual([60, 400, 750, 900, 200, 550]);
        }, 120_000);

    it('still trades at the scenario\'s own prices without a plug-in',
        async () => {
            const gameData = await getSyntheticGameData();
            const start = await gameData.data.PlayerStart.get(
                (await gameData.ids).PlayerStart[0]!);
            const { goods } = await exchangeRows(gameData);
            expect(goods.filter(g => g.key.startsWith('cargo:'))
                .map(g => [g.key, g.price]))
                .toEqual(await expectedPrices(gameData,
                    start.commodityBasePrices));
            const planet = await gameData.data.Planet.get(PORT);
            expect(goods.filter(g => g.key.startsWith('cargo:')))
                .toEqual(standardTradeGoods(planet, start.cargoNames));
        }, 120_000);

    describe('against the stock strings', () => {
        beforeEach(requireNovaData);

        it('finds the fallback constant equal to the parsed STR# 4004',
            async () => {
                if (!novaDataInstalled()) {
                    return;
                }
                const gameData = await getIntegrationGameData();
                const start = await gameData.data.PlayerStart.get(
                    (await gameData.ids).PlayerStart[0]!);
                expect(start.commodityBasePrices)
                    .toEqual([75, 350, 750, 900, 200, 550]);
                expect([...STANDARD_COMMODITY_BASE_PRICES])
                    .toEqual(start.commodityBasePrices);
            }, 300_000);
    });
});
