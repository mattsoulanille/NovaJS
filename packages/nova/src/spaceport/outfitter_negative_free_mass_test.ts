import 'jasmine';
import { MockGameData } from 'novadatainterface/mock_game_data';
import { getDefaultOutfitData, OutfitData } from 'novadatainterface/outfit_data';
import { getDefaultPlanetData, PlanetData } from 'novadatainterface/planet_data';
import { getDefaultShipData, ShipData } from 'novadatainterface/ship_data';
import { getDefaultSpriteSheetData } from 'novadatainterface/sprite_sheet_data';
import { getDefaultProjectileWeaponData } from 'novadatainterface/weapon_data';
import { Entity } from 'nova_ecs/entity';
import { MultiplayerData } from 'nova_ecs/plugins/multiplayer_plugin';
import * as PIXI from 'pixi.js';
import { Subject } from 'rxjs';
import { DisplayAssetDataInterface } from '../client/gamedata/display_asset_data.js';
import { SimulationGameDataInterface } from '../client/gamedata/simulation_game_data.js';
import { DockedShip } from '../display/docked_ship.js';
import { overrideEnhancements } from '../enhancements.js';
import { ControlEvent } from '../nova_plugin/core/index.js';
import { ActiveRanksComponent, ControlBitsComponent }
    from '../nova_plugin/ncb/index.js';
import {
    CreditsComponent, GameDateComponent, MissionsComponent,
} from '../nova_plugin/player/index.js';
import {
    CargoComponent, OutfitsStateComponent, ShipComponent,
} from '../nova_plugin/ship/index.js';
import { installHeadlessPixi } from './headless_pixi_fixture.js';
import { MenuControls } from './menu_controls.js';
import { resetOfferRolls } from './mission_offers.js';
import { NO_MASS_EXPANSIONS_CAPTION, Outfitter } from './outfitter.js';
import { NEGATIVE_FREE_MASS_REFUSAL } from './outfitter_rules.js';
import { Spaceport } from './spaceport.js';

/**
 * ============================================================================
 * BUYING ON A NEGATIVE FREE MASS, through the real outfitter
 * ============================================================================
 *
 * Matthew's playtest (2026-11-29): an arpia mission granted two 100mm
 * Fixed Railguns (a `G` set string, which bypasses every shop check) and
 * left his free mass negative; the Mass Retool he owned three of (Max 5)
 * then read "Can't hold any more!" with Buy greyed: the MASS denial, since
 * the Max one reads "Can't have any more!". The original sells an item
 * that weighs nothing or frees mass at any free mass (reference "Buying on
 * a negative free mass (zeromass)": from -24 t a 0 t Gravimetric Sensors
 * and three Mass Expansions, Buy live each time; a 1 t Escape Pod "Can't
 * hold any of this item!" until the third left 6 t). These drive the real
 * Outfitter (headless PIXI) on mock data with the stock items' figures:
 * Mass Retool (oütf 192: Mass -10, 12 t of hold, Max 5), IFF Decoder (185:
 * 0 t), Escape Pod (188: 1 t), 100mm Fixed Railgun (171: 15 t).
 */
describe('the outfitter on a negative free mass', () => {
    beforeAll(() => installHeadlessPixi());
    afterEach(() => {
        overrideEnhancements({});
        resetOfferRolls();
        while (MenuControls.focused) {
            MenuControls.focused.unbind();
        }
    });

    const PLANET_ID = 'nova:1300';
    const SHIP_ID = 'nova:702';
    const RAILGUN = 'nova:171';
    const IFF_DECODER = 'nova:185';
    const ESCAPE_POD = 'nova:188';
    const MASS_RETOOL = 'nova:192';

    function outfit(id: string, name: string, item: Partial<OutfitData>,
        physics: Partial<OutfitData['physics']>): OutfitData {
        return {
            ...getDefaultOutfitData(), id, name, pict: '', price: 1_000,
            buyRandom: 100, ...item,
            physics: { freeMass: 0, ...physics },
        };
    }

    const OUTFITS = new Map<string, OutfitData>([
        [RAILGUN, outfit(RAILGUN, '100mm Fixed Railgun',
            { max: 6, fixedGun: true }, { freeMass: 15 })],
        [IFF_DECODER, outfit(IFF_DECODER, 'IFF Decoder', { max: 1 },
            { freeMass: 0 })],
        [ESCAPE_POD, outfit(ESCAPE_POD, 'Escape Pod', { max: 1 },
            { freeMass: 1 })],
        [MASS_RETOOL, outfit(MASS_RETOOL, 'Mass Retool', { max: 5 },
            { freeMass: -10, freeCargo: -12 })],
    ]);

    function gameData(hullFields: Partial<ShipData> = {}):
        SimulationGameDataInterface {
        const data = new MockGameData();
        data.data.Planet.map.set(PLANET_ID, {
            ...getDefaultPlanetData(), id: PLANET_ID, name: 'Kit Free Mass',
            landingPict: '', landingDesc: '',
            flags: {
                ...getDefaultPlanetData().flags,
                hasShipyard: false, hasOutfitter: true, hasBar: false,
                hasCommodityExchange: false,
            },
        } as PlanetData);
        // 15 t free on the bare hull; four railguns (60 t) and three
        // retools (+30 t) leave -15 t, below what a fourth retool frees.
        const hull: ShipData = {
            ...getDefaultShipData(), id: SHIP_ID, name: 'Kit Overloaded',
            price: 100_000, pict: '',
            physics: {
                ...getDefaultShipData().physics, freeMass: 15,
                freeCargo: 100, maxGuns: 4,
            },
            ...hullFields,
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

    function pilot(): Entity {
        return new Entity('pilot')
            .addComponent(ShipComponent, { id: SHIP_ID })
            .addComponent(MultiplayerData, { owner: 'peer-1' })
            .addComponent(CreditsComponent, { credits: 1_000_000 })
            .addComponent(OutfitsStateComponent, new Map([
                [RAILGUN, { count: 4 }], [MASS_RETOOL, { count: 3 }]]))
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

    interface OutfitterView {
        shipData?: ShipData;
        itemGrid?: { selection?: OutfitData, items: OutfitData[] };
        buyOutfit(): void;
        sellOutfit(): void;
        refreshTradeState(): void;
        sellRefusalAlert: { shown: boolean, message: string, confirm(): void };
        buttons: { buy: { state: string }, sell: { state: string } };
        text: { status: PIXI.Text };
        outfits: Map<string, number>;
    }

    /** Lands holding the overload and opens the outfitter. */
    async function shop(hullFields: Partial<ShipData> = {}) {
        const controlEvents = new Subject<ControlEvent>();
        const spaceport = new Spaceport(displayAssets(), gameData(hullFields),
            PLANET_ID, controlEvents);
        await spaceport.buildPromise;
        const entity = pilot();
        spaceport.setDockedShip(new DockedShip(entity, () => { }));
        void spaceport.show(entity);
        await waitFor(() => spaceport.onMainScreen, 'the spaceport opened');
        controlEvents.next({ action: 'outfitter', state: 'start' });
        await settle();
        await waitFor(() => !spaceport.onMainScreen, 'the outfitter opened');
        const view = (spaceport as unknown as { outfitter: Outfitter })
            .outfitter as unknown as OutfitterView;
        await waitFor(() => view.shipData !== undefined
            && (view.itemGrid?.items.length ?? 0) === OUTFITS.size,
            'the outfitter stocked the four');
        const select = (id: string) => {
            const grid = view.itemGrid!;
            grid.selection = grid.items.find(item => item.id === id)!;
        };
        const buyButton = (id: string) => {
            select(id);
            view.refreshTradeState();
            return { state: view.buttons.buy.state,
                caption: view.text.status.text };
        };
        const buy = (id: string) => {
            select(id);
            view.buyOutfit();
        };
        const sellButton = (id: string) => {
            select(id);
            view.refreshTradeState();
            return { state: view.buttons.sell.state,
                caption: view.text.status.text };
        };
        const sell = (id: string) => {
            select(id);
            view.sellOutfit();
        };
        const count = (id: string) => view.outfits.get(id) ?? 0;
        return { buyButton, buy, sellButton, sell, count, view };
    }

    it('sells the weightless and the mass-freeing item on a negative '
        + 'free mass, and still refuses one with mass', async () => {
            const { buyButton, buy, sellButton, sell, count, view } =
                await shop();
            expect(buyButton(IFF_DECODER))
                .toEqual({ state: 'normal', caption: '' });
            // Reference "Outfitter refusal captions" (2026-11-30): sell
            // refusals never appear in the right info pane; negativeFreeMass
            // keeps Sell enabled and pops a modal "Okay" alert on click.
            expect(buyButton(MASS_RETOOL)).toEqual({ state: 'normal',
                caption: '' });
            expect(sellButton(MASS_RETOOL)).toEqual({ state: 'normal',
                caption: '' });
            sell(MASS_RETOOL);
            expect(view.sellRefusalAlert.shown).toBeTrue();
            expect(view.sellRefusalAlert.message)
                .toBe(NEGATIVE_FREE_MASS_REFUSAL);
            expect(count(MASS_RETOOL)).toBe(3);
            view.sellRefusalAlert.confirm();
            await settle();
            expect(view.sellRefusalAlert.shown).toBeFalse();
            expect(buyButton(ESCAPE_POD)).toEqual({ state: 'grey',
                caption: "Can't hold any of this item!" });

            buy(IFF_DECODER);
            expect(count(IFF_DECODER)).toBe(1);
            // Max 1 now: the Max caption, not the mass one.
            expect(buyButton(IFF_DECODER)).toEqual(
                { state: 'grey', caption: "Can't have any more!" });
            // -15 t + 10 t = -5 t after the fourth retool: the pod
            // (1 t) is still refused on mass.
            buy(MASS_RETOOL);
            expect(count(MASS_RETOOL)).toBe(4);
            expect(buyButton(ESCAPE_POD)).toEqual({ state: 'grey',
                caption: "Can't hold any of this item!" });
            // The fifth retool brings it to +5 t, and the pod fits.
            buy(MASS_RETOOL);
            expect(count(MASS_RETOOL)).toBe(5);
            expect(buyButton(MASS_RETOOL)).toEqual(
                { state: 'grey', caption: "Can't have any more!" });
            expect(buyButton(ESCAPE_POD).state).toBe('normal');
        });

    // BUG_IDA_NEGATIVE_MASS (Matthew, 2026-11-29: "The IDA Frigate Warship
    // seems to have negative mass"): Sigma Expansion's Warship has a
    // negative shïp Holds, which takes no mass expansions, and NovaJS
    // greyed the Mass Retool with the MASS caption beside "Available: 0
    // tons". The original greys it with no caption at all (reference "A
    // mass expansion on a negative-Holds hull (idamass)"); the "Explain
    // refused mass expansions" enhancement (Matthew, 2026-11-29: "Let's add
    // the enhancement"), on by default, says why.
    it('captions a mass expansion on a hull that takes none, with the '
        + 'enhancement on (the default)', async () => {
            const { buyButton } = await shop({ noMassExpansions: true });
            expect(NO_MASS_EXPANSIONS_CAPTION)
                .toBe("Can't take mass expansions!");
            expect(buyButton(MASS_RETOOL)).toEqual(
                { state: 'grey', caption: NO_MASS_EXPANSIONS_CAPTION });
            // The hull's other refusals keep their words.
            expect(buyButton(ESCAPE_POD)).toEqual({ state: 'grey',
                caption: "Can't hold any of this item!" });
            expect(buyButton(IFF_DECODER))
                .toEqual({ state: 'normal', caption: '' });
        });

    it('greys a mass expansion on a hull that takes none with no caption, '
        + 'as the original, with the enhancement off', async () => {
            overrideEnhancements({ enhMassExpansionCaption: false });
            const { buyButton } = await shop({ noMassExpansions: true });
            expect(buyButton(MASS_RETOOL))
                .toEqual({ state: 'grey', caption: '' });
            expect(buyButton(ESCAPE_POD)).toEqual({ state: 'grey',
                caption: "Can't hold any of this item!" });
            expect(buyButton(IFF_DECODER))
                .toEqual({ state: 'normal', caption: '' });
        });

    it('reads the toggle at every refresh: turning it on or off while the '
        + 'outfitter is open changes the caption at the next selection',
        async () => {
            const { buyButton } = await shop({ noMassExpansions: true });
            expect(buyButton(MASS_RETOOL).caption)
                .toBe(NO_MASS_EXPANSIONS_CAPTION);
            overrideEnhancements({ enhMassExpansionCaption: false });
            expect(buyButton(MASS_RETOOL).caption).toBe('');
            overrideEnhancements({});
            expect(buyButton(MASS_RETOOL).caption)
                .toBe(NO_MASS_EXPANSIONS_CAPTION);
        });

    it('never captions a hull that DOES take mass expansions with it',
        async () => {
            const { buyButton } = await shop();
            expect(buyButton(MASS_RETOOL).caption)
                .not.toBe(NO_MASS_EXPANSIONS_CAPTION);
        });

    it('matches reference refusal captions: right pane only for capacity / '
        + 'hardpoints / mass, blank for require / credits / cargo, and modal '
        + 'alert for ammoAboard sell refusal', async () => {
            const BAY_WEAP = 'test:bayweap';
            const BAY_OUTFIT = 'test:bay';
            const FIGHTER_AMMO = 'test:fighter';
            const NO_HP_GUN = 'test:gun';
            const OWNED_GUN = 'test:ownedgun';
            const REQUIRE_ITEM = 'test:req';
            const EXPENSIVE = 'test:pricey';
            const CARGO_RETOOL = 'test:cargoretool';
            const CANT_SELL = 'test:cantsell';
            const LICENSED_FIGHTER = 'test:licensedfighter';

            const data = new MockGameData();
            data.data.Planet.map.set(PLANET_ID, {
                ...getDefaultPlanetData(), id: PLANET_ID, name: 'Test Port',
                landingPict: '', landingDesc: '',
                flags: {
                    ...getDefaultPlanetData().flags,
                    hasShipyard: false, hasOutfitter: true, hasBar: false,
                    hasCommodityExchange: false,
                },
            } as PlanetData);
            data.data.Ship.map.set(SHIP_ID, {
                ...getDefaultShipData(), id: SHIP_ID, name: 'Test Hull',
                price: 100_000, pict: '',
                physics: {
                    ...getDefaultShipData().physics, freeMass: 100,
                    freeCargo: 10, maxGuns: 1, maxTurrets: 0,
                },
            });
            data.data.Weapon.map.set(BAY_WEAP, {
                ...getDefaultProjectileWeaponData(), id: BAY_WEAP, maxAmmo: 3,
            });
            const items: OutfitData[] = [
                outfit(BAY_OUTFIT, 'Test Bay',
                    { max: 2, weapons: { [BAY_WEAP]: 1 } }, { freeMass: 1 }),
                outfit(FIGHTER_AMMO, 'Test Fighter',
                    { max: 10, ammoFor: BAY_WEAP }, { freeMass: 0 }),
                outfit(NO_HP_GUN, 'New Gun',
                    { max: 4, fixedGun: true }, { freeMass: 1 }),
                outfit(OWNED_GUN, 'Owned Gun',
                    { max: 4, fixedGun: true }, { freeMass: 1 }),
                outfit(REQUIRE_ITEM, 'Licensed Item',
                    { max: 1, require: '0000000000000010' }, { freeMass: 0 }),
                outfit(EXPENSIVE, 'Expensive Item',
                    { max: 1, price: 500_000 }, { freeMass: 0 }),
                outfit(CARGO_RETOOL, 'Mass Expansion',
                    { max: 5 }, { freeMass: -10, freeCargo: -10 }),
                outfit(CANT_SELL, 'Permanent Item',
                    { max: 1, cantSell: true }, { freeMass: 0 }),
                outfit(LICENSED_FIGHTER, 'Licensed Fighter',
                    { max: 10, ammoFor: BAY_WEAP, require: '0000000000000010' },
                    { freeMass: 0 }),
            ];
            for (const item of items) {
                data.data.Outfit.map.set(item.id, item);
            }
            data.data.SpriteSheet.map.set('nova:0', getDefaultSpriteSheetData());

            const controlEvents = new Subject<ControlEvent>();
            const spaceport = new Spaceport(displayAssets(),
                data as unknown as SimulationGameDataInterface,
                PLANET_ID, controlEvents);
            await spaceport.buildPromise;
            const entity = new Entity('pilot')
                .addComponent(ShipComponent, { id: SHIP_ID })
                .addComponent(MultiplayerData, { owner: 'peer-1' })
                .addComponent(CreditsComponent, { credits: 10_000 })
                .addComponent(OutfitsStateComponent, new Map([
                    [OWNED_GUN, { count: 1 }],
                    [CANT_SELL, { count: 1 }],
                ]))
                .addComponent(CargoComponent, new Map([['cargo:0', 5]]))
                .addComponent(MissionsComponent, new Map())
                .addComponent(ControlBitsComponent, new Set<number>())
                .addComponent(ActiveRanksComponent, new Set<string>())
                .addComponent(GameDateComponent, { day: 1, month: 1, year: 1177 });
            spaceport.setDockedShip(new DockedShip(entity, () => { }));
            void spaceport.show(entity);
            await waitFor(() => spaceport.onMainScreen, 'spaceport opened');
            controlEvents.next({ action: 'outfitter', state: 'start' });
            await settle();
            await waitFor(() => !spaceport.onMainScreen, 'outfitter opened');
            const view = (spaceport as unknown as { outfitter: Outfitter })
                .outfitter as unknown as OutfitterView;
            await waitFor(() => view.shipData !== undefined
                && (view.itemGrid?.items.length ?? 0) === items.length,
                'outfitter stocked');

            const check = (id: string) => {
                view.itemGrid!.selection =
                    view.itemGrid!.items.find(i => i.id === id)!;
                view.refreshTradeState();
                return {
                    buy: view.buttons.buy.state,
                    sell: view.buttons.sell.state,
                    caption: view.text.status.text,
                };
            };

            // Hardpoints & launcher-ammo show "Can't have any of this item!"
            // at owned === 0 and "Can't have any more!" at owned > 0.
            expect(check(NO_HP_GUN)).toEqual({
                buy: 'grey', sell: 'grey',
                caption: "Can't have any of this item!",
            });
            expect(check(OWNED_GUN)).toEqual({
                buy: 'grey', sell: 'normal',
                caption: "Can't have any more!",
            });
            expect(check(FIGHTER_AMMO)).toEqual({
                buy: 'grey', sell: 'grey',
                caption: "Can't have any of this item!",
            });
            // Finding 2: a fighter with neither its licence nor a bay (the
            // Earth Thunderhead screenshot) is captioned for the missing bay.
            expect(check(LICENSED_FIGHTER)).toEqual({
                buy: 'grey', sell: 'grey',
                caption: "Can't have any of this item!",
            });

            // Require, credits, and cargo-vs-mass-expansion grey Buy with a
            // BLANK right pane.
            expect(check(REQUIRE_ITEM)).toEqual({
                buy: 'grey', sell: 'grey', caption: '',
            });
            expect(check(EXPENSIVE)).toEqual({
                buy: 'grey', sell: 'grey', caption: '',
            });
            expect(check(CARGO_RETOOL)).toEqual({
                buy: 'grey', sell: 'grey', caption: '',
            });
            // cantSell greys Sell with a blank pane.
            expect(check(CANT_SELL)).toEqual({
                buy: 'grey', sell: 'grey', caption: "Can't have any more!",
            });

            // Buy 1 bay and 3 fighters -> launchers full ("Can't have any
            // more!"), and selling the bay leaves Sell enabled with a blank
            // pane and pops a modal "Okay" alert on click.
            view.itemGrid!.selection =
                view.itemGrid!.items.find(i => i.id === BAY_OUTFIT)!;
            view.buyOutfit();
            view.itemGrid!.selection =
                view.itemGrid!.items.find(i => i.id === FIGHTER_AMMO)!;
            view.buyOutfit();
            view.buyOutfit();
            view.buyOutfit();
            expect(check(FIGHTER_AMMO)).toEqual({
                buy: 'grey', sell: 'normal',
                caption: "Can't have any more!",
            });
            expect(check(BAY_OUTFIT)).toEqual({
                buy: 'normal', sell: 'normal', caption: '',
            });
            view.sellOutfit();
            expect(view.sellRefusalAlert.shown).toBeTrue();
            expect(view.sellRefusalAlert.message).toContain('Test Bay');
            expect(view.text.status.text).toBe('');
            view.sellRefusalAlert.confirm();
            await settle();
            expect(view.sellRefusalAlert.shown).toBeFalse();
        });
});
