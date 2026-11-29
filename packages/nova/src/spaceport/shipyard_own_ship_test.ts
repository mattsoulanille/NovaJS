import 'jasmine';
import { getDefaultShipData, ShipData } from 'novadatainterface/ship_data';
import { Entity } from 'nova_ecs/entity';
import { MultiplayerData } from 'nova_ecs/plugins/multiplayer_plugin';
import * as PIXI from 'pixi.js';
import { Subject } from 'rxjs';
import { DisplayAssetDataInterface } from '../client/gamedata/display_asset_data.js';
import { SimulationGameDataInterface } from '../client/gamedata/simulation_game_data.js';
import { ControlEvent } from '../nova_plugin/core/index.js';
import { ControlBitsComponent } from '../nova_plugin/ncb/index.js';
import {
    CreditsComponent, PlayerNamesComponent, StoredShipsComponent,
} from '../nova_plugin/player/index.js';
import { OutfitsStateComponent, ShipComponent } from '../nova_plugin/ship/index.js';
import { overrideEnhancements } from '../enhancements.js';
import {
    installModifierTracking, isOptionHeld, noteModifierKeys,
    releaseModifierKeys,
} from '../modifier_keys.js';
import { Button } from './button.js';
import { installHeadlessPixi } from './headless_pixi_fixture.js';
import { KEEP_HINT, OWN_SHIP_HINT, Shipyard } from './shipyard.js';
import { canBuyAndKeep } from './ship_storage.js';
import { canBuyShip, ShipPurchaseContext } from './shipyard_rules.js';

/**
 * Buy Ship on the class the player already flies (BUG_BUY_OWN_SHIP,
 * reference "Buy Ship on the class you fly", 2026-11-28): greyed, as the
 * original greys it, but live while Option is held with ship storage on,
 * when an Option-click buys a second one and stores yours. A sibling hull
 * (the Heavy Shuttle to a Shuttle) is another class.
 */
describe('Buy Ship on the class you fly', () => {
    beforeAll(() => installHeadlessPixi());
    afterEach(() => {
        releaseModifierKeys();
        overrideEnhancements({});
    });

    const OWN = 'nova:128';
    const SIBLING = 'nova:129';

    function ship(id: string, name: string, price: number): ShipData {
        // BuyRandom 100: always for sale (0 hides a hull from the grid).
        return {
            ...getDefaultShipData(), id, name, price, pict: '', buyRandom: 100,
        };
    }
    const ships = new Map([
        [OWN, ship(OWN, 'Shuttle', 10_000)],
        [SIBLING, ship(SIBLING, 'Heavy Shuttle', 40_000)],
    ]);

    describe('the rules', () => {
        const context = (credits: number): ShipPurchaseContext => ({
            currentShip: ships.get(OWN)!, outfits: new Map(),
            getOutfit: () => undefined, credits,
        });

        it('a trade-in refuses your own class, before money or fighters, '
        + 'with no caption (the original shows none)',
            () => {
                expect(canBuyShip(ships.get(OWN)!, context(0)))
                    .toEqual(jasmine.objectContaining(
                        { allowed: false, reason: 'ownShip', message: '' }));
                expect(canBuyShip(ships.get(OWN)!,
                    { ...context(1e9), deployedCounts: new Map([['x', 1]]) }))
                    .toEqual(jasmine.objectContaining({ reason: 'ownShip' }));
            });

        it('a sibling hull is another class', () => {
            expect(canBuyShip(ships.get(SIBLING)!, context(1e9)).allowed)
                .toBeTrue();
        });

        it('a buy-and-keep of your own class is allowed', () => {
            expect(canBuyAndKeep(ships.get(OWN)!, context(10_000)).allowed)
                .toBeTrue();
            expect(canBuyAndKeep(ships.get(OWN)!, context(9_999)))
                .toEqual(jasmine.objectContaining({ reason: 'credits' }));
        });
    });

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
        return {
            ids: Promise.resolve({
                Ship: [...ships.keys()], Outfit: [], Govt: [],
                Weapon: [], Planet: [], System: [], Mission: [], Pers: [],
                Cron: [], Rank: [], Fleet: [], Dude: [], Junk: [],
                Oops: [], Asteroid: [], SpriteSheet: [], PlayerStart: [],
            }),
            data: {
                Ship: {
                    get: async (id: string) => ships.get(id),
                    getCached: (id: string) => ships.get(id),
                },
                Outfit: {
                    get: async () => undefined,
                    getCached: () => undefined,
                },
                Govt: { get: async () => undefined },
            },
        } as unknown as SimulationGameDataInterface;
    }

    function player(credits = 1_000_000): Entity {
        return new Entity()
            .addComponent(ShipComponent, { id: OWN })
            .addComponent(MultiplayerData, { owner: 'peer' })
            .addComponent(CreditsComponent, { credits })
            .addComponent(OutfitsStateComponent, new Map())
            .addComponent(ControlBitsComponent, new Set<number>())
            .addComponent(PlayerNamesComponent,
                { pilot: 'Matt', ship: 'Shuttle 552' });
    }

    async function settle() {
        for (let i = 0; i < 20; i++) {
            await new Promise(resolve => setTimeout(resolve, 0));
        }
    }

    interface Inside {
        buttons: { buy: Button };
        keepHint: PIXI.Text;
        text: { status: PIXI.Text, finalPrice: PIXI.Text, tradeIn: PIXI.Text };
    }

    /** A shipyard showing `entity`, with the `rights`-th hull selected. */
    async function open(entity = player(), rights = 1) {
        const shipyard = new Shipyard(displayAssets(), simulationData(),
            new Subject<ControlEvent>());
        await shipyard.buildPromise;
        const shown = shipyard.show(entity);
        await settle();
        for (let i = 0; i < rights; i++) {
            shipyard.itemGrid!.right();
        }
        await settle();
        const inside = shipyard as unknown as Inside;
        const purchased: Entity[] = [];
        shipyard.onShipPurchased = bought => purchased.push(bought);
        return {
            shipyard, shown, purchased,
            buy: () => inside.buttons.buy.state,
            hint: () => inside.keepHint.visible ? inside.keepHint.text : '',
            status: () => inside.text.status.text,
            /** The price pane's Trade-In and Final Price, '' when blank. */
            quote: () => inside.text.finalPrice.visible
                ? `${inside.text.tradeIn.text} / ${inside.text.finalPrice.text}`
                : '',
        };
    }
    const option = (held: boolean) => noteModifierKeys({ altKey: held });

    it('greys Buy Ship for your class and blanks the price pane, as the '
        + 'original does, with the Option hint', async () => {
        const { shipyard, shown, buy, hint, status, quote } = await open();
        expect(shipyard.itemGrid!.selection?.id).toBe(OWN);
        expect(buy()).toBe('grey');
        expect(status()).toBe('');
        expect(quote()).toBe('');
        expect(hint()).toBe(OWN_SHIP_HINT);
        shipyard.dismiss();
        await shown;
    });

    it('un-greys it LIVE while Option is held, and re-greys it on the '
        + 'release or a window blur', async () => {
            const { shipyard, shown, buy, hint, quote } = await open();
            option(true);
            expect(buy()).toBe('normal');
            expect(hint()).toBe(OWN_SHIP_HINT);
            // Quoted as the buy-and-keep it is: nothing traded in.
            expect(quote()).toBe('0 cr / 10,000 cr');
            option(false);
            expect(buy()).toBe('grey');
            expect(quote()).toBe('');
            option(true);
            expect(buy()).toBe('normal');
            releaseModifierKeys();
            expect(buy()).toBe('grey');
            shipyard.dismiss();
            await shown;
            // Closed: no longer following the key.
            option(true);
            expect(buy()).toBe('grey');
        });

    it('Option-click buys a second one at the full price and stores yours',
        async () => {
            const { shipyard, shown, purchased } = await open();
            option(true);
            const buying = shipyard.buyShip({ option: true, shift: false });
            await settle();
            shipyard.namePrompt.alert.type('Twin');
            shipyard.namePrompt.alert.confirm();
            await buying;
            expect(purchased.length).toBe(1);
            const bought = purchased[0];
            expect(bought.components.get(ShipComponent)?.id).toBe(OWN);
            expect(bought.components.get(PlayerNamesComponent)?.ship)
                .toBe('Twin');
            expect(bought.components.get(CreditsComponent)!.credits)
                .toBe(1_000_000 - 10_000);
            expect(bought.components.get(StoredShipsComponent)
                ?.map(record => [record.ship, record.shipName]))
                .toEqual([[OWN, 'Shuttle 552']]);
            shipyard.dismiss();
            await shown;
        });

    it('a plain click or the keyboard\'s buy (Option let go) buys nothing '
        + 'and opens no prompt', async () => {
            const entity = player();
            const { shipyard, shown, purchased } = await open(entity);
            await shipyard.buyShip({ option: false, shift: false });
            await shipyard.buyShip();
            expect(shipyard.namePrompt.alert.shown).toBeFalse();
            expect(purchased.length).toBe(0);
            shipyard.dismiss();
            const final = await shown;
            expect(final).toBe(entity);
            expect(final.components.get(CreditsComponent)?.credits)
                .toBe(1_000_000);
        });

    it('with Option held but too little for the full price, it stays grey '
        + 'and says why', async () => {
            const { shipyard, shown, buy, hint, status } =
                await open(player(5_000));
            option(true);
            expect(buy()).toBe('grey');
            expect(status())
                .toBe("You can't afford this ship without a trade-in!");
            expect(hint()).toBe('');
            option(false);
            expect(status()).toBe('');
            shipyard.dismiss();
            await shown;
        });

    it('with ship storage OFF it is simply greyed, Option or not, with no '
        + 'hint, and an Option-click buys nothing', async () => {
            overrideEnhancements({ enhShipStorage: false });
            const { shipyard, shown, purchased, buy, hint, quote } =
                await open();
            expect(buy()).toBe('grey');
            expect(hint()).toBe('');
            option(true);
            expect(buy()).toBe('grey');
            expect(quote()).toBe('');
            await shipyard.buyShip({ option: true, shift: false });
            expect(shipyard.namePrompt.alert.shown).toBeFalse();
            expect(purchased.length).toBe(0);
            shipyard.dismiss();
            await shown;
        });

    it('a sibling hull (the Heavy Shuttle to a Shuttle) is live without '
        + 'Option, with the usual keep hint', async () => {
            const { shipyard, shown, buy, hint, quote } =
                await open(player(), 2);
            expect(shipyard.itemGrid!.selection?.id).toBe(SIBLING);
            expect(buy()).toBe('normal');
            expect(hint()).toBe(KEEP_HINT);
            // The ordinary trade-in quote: 25% of the Shuttle back.
            expect(quote()).toBe('2,500 cr / 37,500 cr');
            option(true);
            expect(buy()).toBe('normal');
            // Quoted as the buy-and-keep an Option-click makes.
            expect(quote()).toBe('0 cr / 40,000 cr');
            shipyard.dismiss();
            await shown;
        });

    describe('Option on any other hull (FIX_OPTION_PRICE_QUOTE)', () => {
        it('quotes the buy-and-keep while Option is held, and the trade-in '
            + 'again on the release or a window blur', async () => {
                const { shipyard, shown, buy, hint, status, quote } =
                    await open(player(), 2);
                expect(quote()).toBe('2,500 cr / 37,500 cr');
                option(true);
                expect(quote()).toBe('0 cr / 40,000 cr');
                expect(buy()).toBe('normal');
                expect(status()).toBe('');
                expect(hint()).toBe(KEEP_HINT);
                option(false);
                expect(quote()).toBe('2,500 cr / 37,500 cr');
                option(true);
                releaseModifierKeys();
                expect(quote()).toBe('2,500 cr / 37,500 cr');
                expect(buy()).toBe('normal');
                shipyard.dismiss();
                await shown;
            });

        it('greys Buy Ship while Option is held when only the trade-in is '
            + 'affordable, and says why, as the Option-click refuses',
            async () => {
                // 38,000: the 37,500 trade-in, not the 40,000 full price.
                const entity = player(38_000);
                const { shipyard, shown, purchased, buy, hint, status,
                    quote } = await open(entity, 2);
                expect(buy()).toBe('normal');
                expect(hint()).toBe(KEEP_HINT);
                option(true);
                expect(quote()).toBe('0 cr / 40,000 cr');
                expect(buy()).toBe('grey');
                expect(status())
                    .toBe("You can't afford this ship without a trade-in!");
                expect(hint()).toBe('');
                // What the Option-click does then: nothing bought, no
                // prompt, the same caption.
                await shipyard.buyShip({ option: true, shift: false });
                expect(shipyard.namePrompt.alert.shown).toBeFalse();
                expect(purchased.length).toBe(0);
                expect(status())
                    .toBe("You can't afford this ship without a trade-in!");
                option(false);
                expect(buy()).toBe('normal');
                expect(status()).toBe('');
                expect(quote()).toBe('2,500 cr / 37,500 cr');
                shipyard.dismiss();
                const final = await shown;
                expect(final.components.get(CreditsComponent)?.credits)
                    .toBe(38_000);
            });

        it('an Option-click charges exactly the quoted full price',
            async () => {
                const { shipyard, shown, purchased, quote } =
                    await open(player(), 2);
                option(true);
                expect(quote()).toBe('0 cr / 40,000 cr');
                const buying = shipyard.buyShip({ option: true, shift: false });
                await settle();
                shipyard.namePrompt.alert.type('Heavy');
                shipyard.namePrompt.alert.confirm();
                await buying;
                expect(purchased.length).toBe(1);
                expect(purchased[0].components.get(CreditsComponent)!.credits)
                    .toBe(1_000_000 - 40_000);
                expect(purchased[0].components.get(StoredShipsComponent)
                    ?.map(record => record.ship)).toEqual([OWN]);
                shipyard.dismiss();
                await shown;
            });

        it('the keyboard\'s buy with Option held (Option+B) is the '
            + 'buy-and-keep quoted, and without it the trade-in', async () => {
                const kept = await open(player(), 2);
                option(true);
                const keeping = kept.shipyard.buyShip();
                await settle();
                kept.shipyard.namePrompt.alert.type('Kept');
                kept.shipyard.namePrompt.alert.confirm();
                await keeping;
                expect(kept.purchased[0].components.get(CreditsComponent)!
                    .credits).toBe(1_000_000 - 40_000);
                expect(kept.purchased[0].components.get(StoredShipsComponent)
                    ?.length).toBe(1);
                kept.shipyard.dismiss();
                await kept.shown;

                option(false);
                const traded = await open(player(), 2);
                const trading = traded.shipyard.buyShip();
                await settle();
                traded.shipyard.namePrompt.alert.type('Traded');
                traded.shipyard.namePrompt.alert.confirm();
                await trading;
                expect(traded.purchased[0].components.get(CreditsComponent)!
                    .credits).toBe(1_000_000 - 37_500);
                expect(traded.purchased[0].components
                    .get(StoredShipsComponent)?.length ?? 0).toBe(0);
                traded.shipyard.dismiss();
                await traded.shown;
            });

        it('with ship storage OFF, Option changes nothing', async () => {
            overrideEnhancements({ enhShipStorage: false });
            const { shipyard, shown, buy, status, quote } =
                await open(player(38_000), 2);
            option(true);
            expect(quote()).toBe('2,500 cr / 37,500 cr');
            expect(buy()).toBe('normal');
            expect(status()).toBe('');
            shipyard.dismiss();
            await shown;
        });
    });
});

describe('modifier_keys', () => {
    afterEach(() => releaseModifierKeys());

    function keyEvent(type: string, altKey: boolean): Event {
        const event = new Event(type);
        Object.defineProperty(event, 'altKey', { value: altKey });
        return event;
    }

    it('follows Option on key events and lets go on blur', () => {
        const target = new EventTarget();
        const uninstall = installModifierTracking(
            target as unknown as Window);
        target.dispatchEvent(keyEvent('keydown', true));
        expect(isOptionHeld()).toBeTrue();
        target.dispatchEvent(keyEvent('keyup', false));
        expect(isOptionHeld()).toBeFalse();
        target.dispatchEvent(keyEvent('keydown', true));
        target.dispatchEvent(new Event('blur'));
        expect(isOptionHeld()).toBeFalse();
        // Uninstalled: nothing tracked any more.
        uninstall();
        target.dispatchEvent(keyEvent('keydown', true));
        expect(isOptionHeld()).toBeFalse();
    });

    it('sees a release that a later listener swallows', () => {
        const target = new EventTarget();
        const uninstall = installModifierTracking(
            target as unknown as Window);
        target.dispatchEvent(keyEvent('keydown', true));
        target.addEventListener('keyup',
            event => event.stopImmediatePropagation(), true);
        target.dispatchEvent(keyEvent('keyup', false));
        expect(isOptionHeld()).toBeFalse();
        uninstall();
    });
});
