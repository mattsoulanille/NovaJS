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
import { cargoCapacityOf, cargoDisplayOf } from '../display/status_bar_cargo.js';
import { DockedShip } from '../display/docked_ship.js';
import {
    ControlEvent, DEFAULT_ROOM_RULES, MassTrickRule,
} from '../nova_plugin/core/index.js';
import { ActiveRanksComponent, ControlBitsComponent }
    from '../nova_plugin/ncb/index.js';
import {
    CreditsComponent, GameDateComponent, MissionsComponent,
} from '../nova_plugin/player/index.js';
import {
    Cargo, CargoComponent, OutfitsStateComponent, ShipComponent,
} from '../nova_plugin/ship/index.js';
import { sumFleetCargo } from './fleet_cargo.js';
import { installHeadlessPixi } from './headless_pixi_fixture.js';
import { MenuControls } from './menu_controls.js';
import { resetOfferRolls } from './mission_offers.js';
import { Outfitter } from './outfitter.js';
import { CARGO_ABOARD_SELL_REFUSAL } from './outfitter_rules.js';
import { Spaceport } from './spaceport.js';

/**
 * ============================================================================
 * THE MASS TRICK, through the real outfitter
 * ============================================================================
 *
 * Matthew (2026-11-30), on https://evnova.miraheze.org/wiki/Nova:Mass_Trick:
 * "Let's allow this by default, with a setting to prevent it (by refusing
 * the sale of the cargo expansion if it would reduce cargo below 0, I
 * think)." The trick: fill the ship with Cargo Expansions, buy Mass
 * Expansions on the hold they add (each turns 15 t of hold into 10 t of
 * free mass), then sell the Cargo Expansions back: the hold goes negative
 * and the free mass stays.
 *
 * MEASURED on the original (reference "Selling cargo expansions below zero
 * (masstrick)"), stock Starbridge (30 t hold, 66 t free with no Light
 * Blaster) at Earth with four Cargo Expansions (70 t hold) and 20 t of food:
 *  - three Mass Expansions: hold 25, "Free: 5", Available 36 tons;
 *  - a Cargo Expansion sold with the food aboard: ALLOWED (no refusal);
 *    a second one too, and the trade center then read Food "5" in hold,
 *    "Free cargo space: 0 tons": the food over the 5 t hold was destroyed,
 *    unpaid;
 *  - with the hold empty the last two sold, hold -15: the outfitter's
 *    Available read 96 tons (66 + 30), the status bar "Free: 0", the
 *    trade center "Free cargo space: 0 tons" with Buy grey, a further Mass
 *    Expansion's Buy grey with no caption; all the same after a take-off
 *    and a landing.
 *
 * These drive the real Outfitter (headless PIXI) on mock data with those
 * stock figures: Cargo Expansion (oütf 189: Mass 15, +10 t hold, Max 5),
 * Mass Expansion (190: Mass -10, -15 t hold, Max 5), under both values of
 * the room rule `massTrick` (core/room_rules.ts).
 */
describe('the Mass Trick in the outfitter', () => {
    beforeAll(() => installHeadlessPixi());
    afterEach(() => {
        resetOfferRolls();
        while (MenuControls.focused) {
            MenuControls.focused.unbind();
        }
    });

    const PLANET_ID = 'nova:1300';
    const SHIP_ID = 'nova:133';
    const CARGO_EXPANSION = 'nova:189';
    const MASS_EXPANSION = 'nova:190';
    const FOOD = 'cargo:0';
    const INDUSTRIAL = 'cargo:1';

    function outfit(id: string, name: string, item: Partial<OutfitData>,
        physics: Partial<OutfitData['physics']>): OutfitData {
        return {
            ...getDefaultOutfitData(), id, name, pict: '', buyRandom: 100,
            ...item, physics: { freeMass: 0, ...physics },
        };
    }

    const OUTFITS = new Map<string, OutfitData>([
        [CARGO_EXPANSION, outfit(CARGO_EXPANSION, 'Cargo Expansion',
            { max: 5, price: 100_000 }, { freeMass: 15, freeCargo: 10 })],
        [MASS_EXPANSION, outfit(MASS_EXPANSION, 'Mass Expansion',
            { max: 5, price: 175_000 }, { freeMass: -10, freeCargo: -15 })],
    ]);

    function gameData(): SimulationGameDataInterface {
        const data = new MockGameData();
        data.data.Planet.map.set(PLANET_ID, {
            ...getDefaultPlanetData(), id: PLANET_ID, name: 'Kit Earth',
            landingPict: '', landingDesc: '',
            flags: {
                ...getDefaultPlanetData().flags,
                hasShipyard: false, hasOutfitter: true, hasBar: false,
                hasCommodityExchange: false,
            },
        } as PlanetData);
        // The stock Starbridge without its Light Blaster: 66 t free, 30 t
        // of hold.
        data.data.Ship.map.set(SHIP_ID, {
            ...getDefaultShipData(), id: SHIP_ID, name: 'Starbridge',
            price: 1_000_000, pict: '',
            physics: {
                ...getDefaultShipData().physics, freeMass: 66, freeCargo: 30,
            },
        } as ShipData);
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

    /** The reference pilot: four Cargo Expansions and `cargo` aboard. */
    function pilot(cargo: Cargo): Entity {
        return new Entity('pilot')
            .addComponent(ShipComponent, { id: SHIP_ID })
            .addComponent(MultiplayerData, { owner: 'peer-1' })
            .addComponent(CreditsComponent, { credits: 3_000_000 })
            .addComponent(OutfitsStateComponent, new Map([
                [CARGO_EXPANSION, { count: 4 }]]))
            .addComponent(CargoComponent, cargo)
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
        text: { status: PIXI.Text, freeMass: PIXI.Text };
        outfits: Map<string, number>;
    }

    /** Lands under `rule` (unset: the room's default) and opens the
     * outfitter. */
    async function shop(cargo: Cargo, rule?: MassTrickRule) {
        const controlEvents = new Subject<ControlEvent>();
        const data = gameData();
        const spaceport = new Spaceport(displayAssets(), data, PLANET_ID,
            controlEvents);
        await spaceport.buildPromise;
        if (rule) {
            spaceport.setRoomRules({ ...DEFAULT_ROOM_RULES, massTrick: rule });
        }
        const entity = pilot(cargo);
        const docked = new DockedShip(entity, () => { });
        spaceport.setDockedShip(docked);
        void spaceport.show(entity);
        await waitFor(() => spaceport.onMainScreen, 'the spaceport opened');
        controlEvents.next({ action: 'outfitter', state: 'start' });
        await settle();
        await waitFor(() => !spaceport.onMainScreen, 'the outfitter opened');
        const view = (spaceport as unknown as { outfitter: Outfitter })
            .outfitter as unknown as OutfitterView;
        await waitFor(() => view.shipData !== undefined
            && (view.itemGrid?.items.length ?? 0) === OUTFITS.size,
            'the outfitter stocked both');
        const select = (id: string) => {
            const grid = view.itemGrid!;
            grid.selection = grid.items.find(item => item.id === id)!;
            view.refreshTradeState();
        };
        const buy = (id: string) => {
            select(id);
            view.buyOutfit();
        };
        const sell = (id: string) => {
            select(id);
            view.sellOutfit();
        };
        const count = (id: string) => view.outfits.get(id) ?? 0;
        /** The working hold, as the status bar reads it while docked. */
        const hold = () => new Map(docked.component(CargoComponent)!);
        const capacity = () => cargoCapacityOf(SHIP_ID,
            docked.component(OutfitsStateComponent), data)!;
        /** The status bar's "Free:" figure (fleet-wide, here one ship). */
        const free = () => {
            const fleet = sumFleetCargo([{ cargo: hold(), capacity: capacity() }]);
            return cargoDisplayOf(fleet.cargo, fleet.capacity, data,
                { missions: new Map() }).free;
        };
        return { buy, sell, select, count, view, hold, capacity, free };
    }

    it("lets the Cargo Expansions go from under the freight by default, "
        + "destroying what no longer fits (the original's rule)", async () => {
            const { buy, sell, count, view, hold, capacity, free } =
                await shop(new Map([[FOOD, 20]]));
            expect(capacity()).toBe(70);
            expect(free()).toBe(50);
            buy(MASS_EXPANSION);
            buy(MASS_EXPANSION);
            buy(MASS_EXPANSION);
            expect(count(MASS_EXPANSION)).toBe(3);
            expect(capacity()).toBe(25);
            expect(free()).toBe(5);
            // 20 t of food in 25 t: the sale leaves 15 t of hold. Allowed,
            // no alert; the food over it is gone.
            sell(CARGO_EXPANSION);
            expect(view.sellRefusalAlert.shown).toBeFalse();
            expect(count(CARGO_EXPANSION)).toBe(3);
            expect(hold()).toEqual(new Map([[FOOD, 15]]));
            expect(free()).toBe(0);
            sell(CARGO_EXPANSION);
            expect(count(CARGO_EXPANSION)).toBe(2);
            expect(capacity()).toBe(5);
            // The reference's trade center: Food 5 in hold, 0 t free.
            expect(hold()).toEqual(new Map([[FOOD, 5]]));
            expect(free()).toBe(0);
        });

    it('takes the hold below zero with it empty, keeping the free mass '
        + '(the trick itself)', async () => {
            const { buy, sell, select, count, view, hold, capacity, free } =
                await shop(new Map());
            for (let i = 0; i < 3; i++) {
                buy(MASS_EXPANSION);
            }
            // 66 - 4 x 15 + 3 x 10 = 36 t free.
            select(CARGO_EXPANSION);
            expect(view.text.freeMass.text).toContain('36');
            for (let i = 0; i < 4; i++) {
                sell(CARGO_EXPANSION);
                expect(view.sellRefusalAlert.shown).toBeFalse();
            }
            expect(count(CARGO_EXPANSION)).toBe(0);
            expect(count(MASS_EXPANSION)).toBe(3);
            // 30 + 0 - 45: the hold is NEGATIVE, every readout 0.
            expect(capacity()).toBe(-15);
            expect(free()).toBe(0);
            expect(hold()).toEqual(new Map());
            // Available 96 tons (66 + 30), as the reference read it.
            select(CARGO_EXPANSION);
            expect(view.text.freeMass.text).toContain('96');
            // A further Mass Expansion is refused, with no caption (the
            // reference: Buy grey, nothing said).
            select(MASS_EXPANSION);
            expect(view.buttons.buy.state).toBe('grey');
            expect(view.text.status.text).toBe('');
        });

    it('cuts a mixed hold by one fraction and never drops mission cargo',
        async () => {
            const missionKey = 'mission:nova:999';
            const { buy, sell, hold, capacity } = await shop(new Map([
                [FOOD, 10], [INDUSTRIAL, 10], [missionKey, 4]]));
            for (let i = 0; i < 3; i++) {
                buy(MASS_EXPANSION);
            }
            expect(capacity()).toBe(25);
            sell(CARGO_EXPANSION);
            // 15 t of hold, 4 t of it the mission's: 11 t for 20 t of
            // goods, each kept floor(10 x 11 / 20) = 5.
            expect(hold()).toEqual(new Map([
                [FOOD, 5], [INDUSTRIAL, 5], [missionKey, 4]]));
            sell(CARGO_EXPANSION);
            sell(CARGO_EXPANSION);
            // Hold -5: every commodity gone, the mission's tons kept.
            expect(capacity()).toBe(-5);
            expect(hold()).toEqual(new Map([[missionKey, 4]]));
        });

    it("refuses the sale under the room rule massTrick: 'prevent', with "
        + 'freight that would not fit and with the hold going below zero',
        async () => {
            const withFood = await shop(new Map([[FOOD, 20]]), 'prevent');
            for (let i = 0; i < 3; i++) {
                withFood.buy(MASS_EXPANSION);
            }
            withFood.sell(CARGO_EXPANSION);
            expect(withFood.view.sellRefusalAlert.shown).toBeTrue();
            expect(withFood.view.sellRefusalAlert.message)
                .toBe(CARGO_ABOARD_SELL_REFUSAL);
            expect(withFood.count(CARGO_EXPANSION)).toBe(4);
            expect(withFood.hold()).toEqual(new Map([[FOOD, 20]]));
            withFood.view.sellRefusalAlert.confirm();
            await settle();
            while (MenuControls.focused) {
                MenuControls.focused.unbind();
            }

            const empty = await shop(new Map(), 'prevent');
            for (let i = 0; i < 3; i++) {
                empty.buy(MASS_EXPANSION);
            }
            // 25 t of hold: two sales leave 5 t, a third would leave -5.
            empty.sell(CARGO_EXPANSION);
            empty.sell(CARGO_EXPANSION);
            expect(empty.view.sellRefusalAlert.shown).toBeFalse();
            expect(empty.count(CARGO_EXPANSION)).toBe(2);
            expect(empty.capacity()).toBe(5);
            empty.sell(CARGO_EXPANSION);
            expect(empty.view.sellRefusalAlert.shown).toBeTrue();
            expect(empty.view.sellRefusalAlert.message)
                .toBe(CARGO_ABOARD_SELL_REFUSAL);
            expect(empty.count(CARGO_EXPANSION)).toBe(2);
            expect(empty.capacity()).toBe(5);
        });

    it("runs the original's rule when the room names it", async () => {
        const { buy, sell, count, view } =
            await shop(new Map([[FOOD, 20]]), 'original');
        for (let i = 0; i < 3; i++) {
            buy(MASS_EXPANSION);
        }
        sell(CARGO_EXPANSION);
        expect(view.sellRefusalAlert.shown).toBeFalse();
        expect(count(CARGO_EXPANSION)).toBe(3);
    });
});
