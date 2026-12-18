import 'jasmine';
import { MockGameData } from 'novadatainterface/mock_game_data';
import { getDefaultOutfitData, OutfitData } from 'novadatainterface/outfit_data';
import { getDefaultPlanetData, PlanetData } from 'novadatainterface/planet_data';
import { getDefaultShipData, ShipData } from 'novadatainterface/ship_data';
import { getDefaultSpriteSheetData } from 'novadatainterface/sprite_sheet_data';
import { Entity } from 'nova_ecs/entity';
import { MultiplayerData } from 'nova_ecs/plugins/multiplayer_plugin';
import * as PIXI from 'pixi.js';
import { Subject } from 'rxjs';
import { DisplayAssetDataInterface } from '../client/gamedata/display_asset_data.js';
import { SimulationGameDataInterface } from '../client/gamedata/simulation_game_data.js';
import { DockedShip } from '../display/docked_ship.js';
import { ControlEvent } from '../nova_plugin/core/index.js';
import { ActiveRanksComponent, ControlBitsComponent }
    from '../nova_plugin/ncb/index.js';
import {
    CreditsComponent, GameDateComponent, MissionsComponent,
    ShipPaintComponent,
} from '../nova_plugin/player/index.js';
import {
    CargoComponent, OutfitsStateComponent, ShipComponent,
} from '../nova_plugin/ship/index.js';
import { creditBalance } from './credit_commit.js';
import { installHeadlessPixi } from './headless_pixi_fixture.js';
import { MenuControls } from './menu_controls.js';
import { resetOfferRolls } from './mission_offers.js';
import { Outfitter } from './outfitter.js';
import { Spaceport } from './spaceport.js';

/**
 * Paint at the outfitter (oütf ModType 43; reference "Paint, bombs, the
 * nonlethal bomb and the IFF scrambler", wave 55, findings 1-3), through
 * the REAL outfitter (headless PIXI) and a landing's transaction: a paint
 * is charged and used up, sets the ship's colour (the last one bought
 * wins), can be bought again and again, and never can be sold.
 */
describe('buying paint (reference wave 55)', () => {
    beforeAll(() => installHeadlessPixi());
    afterEach(() => {
        resetOfferRolls();
        while (MenuControls.focused) {
            MenuControls.focused.unbind();
        }
    });

    const PLANET_ID = 'nova:1215';
    const SHIP_ID = 'nova:701';
    const [PAINT_A, PAINT_B, SCRAP, GIVER, GIFT] =
        [522, 523, 524, 517, 518].map(id => `nova:${id}`);
    const PRICE = 1_000;
    const START_CREDITS = 1_000_000;

    function outfit(id: string, name: string,
        fields: Partial<OutfitData>): OutfitData {
        return {
            ...getDefaultOutfitData(), id, name, pict: '', price: PRICE,
            max: 1, buyRandom: 100, ...fields,
        };
    }

    const OUTFITS = new Map<string, OutfitData>([
        [PAINT_A, outfit(PAINT_A, 'Paint A',
            { paintColor: 31 << 10 | 16 << 5 | 8 })],
        [PAINT_B, outfit(PAINT_B, 'Paint B',
            { paintColor: 4 << 10 | 28 << 5 | 31, onPurchase: 'b77 G518' })],
        [SCRAP, outfit(SCRAP, 'Paint Scrap', { paintColor: 0 })],
        [GIVER, outfit(GIVER, 'Kit Permit',
            { removeAfterPurchase: true })],
        [GIFT, outfit(GIFT, 'Kit Gift', { max: 9 })],
    ]);

    function gameData(): SimulationGameDataInterface {
        const data = new MockGameData();
        data.data.Planet.map.set(PLANET_ID, {
            ...getDefaultPlanetData(), id: PLANET_ID, name: 'Kit Paint',
            landingPict: '', landingDesc: '',
            flags: {
                ...getDefaultPlanetData().flags,
                hasShipyard: false, hasOutfitter: true, hasBar: false,
                hasCommodityExchange: false,
            },
        } as PlanetData);
        const hull: ShipData = {
            ...getDefaultShipData(), id: SHIP_ID, name: 'Kit Probe A',
            price: 100_000, pict: '',
            physics: {
                ...getDefaultShipData().physics, freeMass: 50, freeCargo: 50,
            },
        };
        data.data.Ship.map.set(SHIP_ID, hull);
        for (const [id, item] of OUTFITS) {
            data.data.Outfit.map.set(id, item);
        }
        data.data.SpriteSheet.map.set('nova:0', getDefaultSpriteSheetData());
        return data as unknown as SimulationGameDataInterface;
    }

    function displayAssets(): DisplayAssetDataInterface {
        return {
            spriteFromPict: () => new PIXI.Sprite(),
            spriteFromPictAsync: async () => new PIXI.Sprite(),
            textureFromPict: () => PIXI.Texture.EMPTY,
            textureFromPictAsync: async () => PIXI.Texture.EMPTY,
            textureFromCicn: async () => PIXI.Texture.EMPTY,
            textureFromPpat: async () => PIXI.Texture.EMPTY,
            data: { Sound: { get: async () => undefined } },
        } as unknown as DisplayAssetDataInterface;
    }

    function pilot(held: Map<string, number>): Entity {
        return new Entity('pilot')
            .addComponent(ShipComponent, { id: SHIP_ID })
            .addComponent(MultiplayerData, { owner: 'peer-1' })
            .addComponent(CreditsComponent, { credits: START_CREDITS })
            .addComponent(OutfitsStateComponent, new Map(
                [...held].map(([id, count]) => [id, { count }])))
            .addComponent(CargoComponent, new Map())
            .addComponent(MissionsComponent, new Map())
            .addComponent(ControlBitsComponent, new Set<number>())
            .addComponent(ActiveRanksComponent, new Set<string>())
            .addComponent(GameDateComponent, { day: 1, month: 1, year: 1177 });
    }

    async function settle() {
        for (let i = 0; i < 20; i++) {
            await new Promise(resolve => setTimeout(resolve, 0));
        }
    }

    async function waitFor(ready: () => boolean, what = 'ready') {
        for (let i = 0; i < 2000 && !ready(); i++) {
            await new Promise(resolve => setTimeout(resolve, 0));
        }
        expect(ready()).withContext(what).toBe(true);
    }

    /** The outfitter's privates these specs drive (the Buy / Sell
     * buttons' own handlers and what they show). */
    interface OutfitterView {
        shipData?: ShipData;
        /** ItemGrid's selection and (private) stocked items. */
        itemGrid?: { selection?: OutfitData, items: OutfitData[] };
        buyOutfit(): void;
        sellOutfit(): void;
        buttons: { buy: { state: string }, sell: { state: string } };
        text: { status: PIXI.Text };
        outfits: Map<string, number>;
        credits: { credits: number };
    }

    /**
     * Lands at the Kit Paint port holding `held`, and opens the
     * outfitter. Returns the shop (select / buy / sell through the grid
     * and the buttons' handlers) and the Leave.
     */
    async function shop(held = new Map<string, number>()) {
        const controlEvents = new Subject<ControlEvent>();
        const spaceport = new Spaceport(displayAssets(), gameData(),
            PLANET_ID, controlEvents);
        await spaceport.buildPromise;
        const entity = pilot(held);
        const dockedShip = new DockedShip(entity, () => { });
        spaceport.setDockedShip(dockedShip);
        const departed = spaceport.show(entity);
        await waitFor(() => spaceport.onMainScreen, 'the spaceport opened');
        const press = async (action: ControlEvent['action']) => {
            controlEvents.next({ action, state: 'start' });
            await settle();
        };
        await press('outfitter');
        await waitFor(() => !spaceport.onMainScreen, 'the outfitter opened');
        const view = (spaceport as unknown as { outfitter: Outfitter })
            .outfitter as unknown as OutfitterView;
        await waitFor(() => view.shipData !== undefined
            && (view.itemGrid?.items.length ?? 0) === OUTFITS.size,
            'the outfitter stocked them all');

        const select = (id: string) => {
            const grid = view.itemGrid!;
            grid.selection = grid.items.find(item => item.id === id)!;
            expect(grid.selection?.id).toBe(id);
        };
        const buy = (id: string) => {
            select(id);
            view.buyOutfit();
        };
        const sell = (id: string) => {
            select(id);
            view.sellOutfit();
        };
        /** The Buy button as the player sees it with `id` selected. */
        const buyButton = (id: string) => {
            select(id);
            (view as unknown as { refreshTradeState(): void })
                .refreshTradeState();
            return { state: view.buttons.buy.state,
                caption: view.text.status.text };
        };
        const sellState = (id: string) => {
            buyButton(id);
            return view.buttons.sell.state;
        };
        const count = (id: string) => view.outfits.get(id) ?? 0;
        const credits = () => view.credits.credits;
        const leave = async () => {
            await press('depart');
            await waitFor(() => spaceport.onMainScreen, 'back on the main screen');
            await press('depart');
            return departed;
        };
        return { buy, sell, buyButton, sellState, count, credits, leave,
            entity };
    }

    it('charges, adds nothing, leaves Buy live and Sell grey, and the last '
        + 'one bought is the colour the ship lifts off in', async () => {
            const { buy, sell, buyButton, sellState, count, credits, leave,
                entity } = await shop();
            buy(PAINT_A);
            expect(count(PAINT_A)).toBe(0);
            expect(credits()).toBe(START_CREDITS - PRICE);
            // Max is 1, and the Buy stays live all the same.
            expect(buyButton(PAINT_A)).toEqual({ state: 'normal', caption: '' });
            expect(sellState(PAINT_A)).toBe('grey');
            buy(PAINT_B);
            buy(PAINT_B);
            expect(count(PAINT_B)).toBe(0);
            expect(credits()).toBe(START_CREDITS - 3 * PRICE);
            // No receipt: a Sell does nothing and refunds nothing.
            sell(PAINT_B);
            expect(credits()).toBe(START_CREDITS - 3 * PRICE);
            // Its OnPurchase ran, once a purchase.
            expect(count(GIFT)).toBe(2);

            await leave();
            expect(entity.components.get(ShipPaintComponent))
                .toEqual({ red: 4, green: 28, blue: 31 });
            expect([...entity.components.get(OutfitsStateComponent)!.keys()])
                .toEqual([GIFT]);
            expect(entity.components.get(ControlBitsComponent)!.has(77))
                .toBeTrue();
            expect(creditBalance(entity)).toBe(START_CREDITS - 3 * PRICE);
        });

    it('leaves a copy already aboard alone (bought before paints worked), '
        + 'and it can still be sold', async () => {
            const { buy, sell, count, credits, leave, entity } =
                await shop(new Map([[PAINT_A, 1]]));
            // Nothing paints for merely being aboard.
            buy(PAINT_B);
            expect(count(PAINT_A)).toBe(1);
            sell(PAINT_A);
            expect(count(PAINT_A)).toBe(0);
            expect(credits()).toBe(START_CREDITS - PRICE + PRICE / 2);
            await leave();
            expect(entity.components.get(ShipPaintComponent))
                .toEqual({ red: 4, green: 28, blue: 31 });
        });

    it('keeps the old paint when none is bought, and takes it off for a '
        + 'paint of 0', async () => {
            const landed = await shop();
            landed.entity.components.set(ShipPaintComponent,
                { red: 1, green: 2, blue: 3 });
            landed.buy(GIVER);
            await landed.leave();
            expect(landed.entity.components.get(ShipPaintComponent))
                .toEqual({ red: 1, green: 2, blue: 3 });

            const again = await shop();
            again.entity.components.set(ShipPaintComponent,
                { red: 1, green: 2, blue: 3 });
            again.buy(PAINT_A);
            again.buy(SCRAP);
            await again.leave();
            expect(again.entity.components.has(ShipPaintComponent))
                .toBeFalse();
        });
});
