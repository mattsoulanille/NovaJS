import 'jasmine';
import { Entity } from 'nova_ecs/entity';
import { SYNTHETIC } from 'novaparse/synthetic/universe';
import * as PIXI from 'pixi.js';
import { Subject } from 'rxjs';
import { DisplayAssetDataInterface } from '../client/gamedata/display_asset_data.js';
import { getSyntheticGameData } from '../communication/simulation_test_fixture.js';
import { GameDataInterface } from 'novadatainterface/game_data_interface';
import { PlanetData } from 'novadatainterface/planet_data';
import { ControlEvent } from '../nova_plugin/core/index.js';
import { BAR_PICT } from './bar.js';
import { Button } from './button.js';
import { installHeadlessPixi } from './headless_pixi_fixture.js';
import { Menu } from './menu.js';
import { MenuControls } from './menu_controls.js';
import { OUTFITTER_PICT } from './outfitter.js';
import { SHIP_INFO_PICT } from './ship_info.js';
import { MISSION_BBS_PICT, SPACEPORT_PICT, Spaceport } from './spaceport.js';
import { TRADE_CENTER_PICT } from './trade_center.js';

/**
 * #373 (Matthew, 2026-11-23: "yes, build a venue only when the stellar has
 * it"): the spaceport constructs the bar, outfitter, shipyard and trade
 * center only where the stellar's spöb flags offer them. Building a venue
 * is what loads its frame art and its data (the shipyard's every shïp,
 * the outfitter's every oütf), so a facility the stellar lacks now costs
 * the landing nothing. The buttons behave as before: a missing facility's
 * button is hidden and its key does nothing.
 */
describe('spaceport venues by facility (#373)', () => {
    beforeAll(() => installHeadlessPixi());

    type Venues = Record<'outfitter' | 'shipyard' | 'bar' | 'tradeCenter'
        | 'missionComputer', Menu<unknown> | undefined>;

    /** Display assets recording every PICT drawn. */
    function recordingAssets(drawn: string[]): DisplayAssetDataInterface {
        const draw = (id: string) => {
            drawn.push(id);
            return new PIXI.Sprite();
        };
        return {
            spriteFromPict: draw,
            spriteFromPictAsync: async (id: string) => draw(id),
            textureFromPict: (id: string) => {
                drawn.push(id);
                return PIXI.Texture.EMPTY;
            },
            textureFromPictAsync: async (id: string) => {
                drawn.push(id);
                return PIXI.Texture.EMPTY;
            },
            textureFromCicn: async () => PIXI.Texture.EMPTY,
            textureFromPpat: async () => PIXI.Texture.EMPTY,
            data: {
                Sound: { get: async () => undefined },
                StringTable: { get: async () => ({ strings: [] }) },
            },
        } as unknown as DisplayAssetDataInterface;
    }

    /**
     * The synthetic data with one stellar's flags and tiers edited (a
     * copy: the cache's PlanetData is shared).
     */
    async function editedData(planetId: string,
        edit: (planet: PlanetData) => PlanetData) {
        const gameData = await getSyntheticGameData();
        const planets = new Proxy(gameData.data.Planet, {
            get(target, key) {
                if (key === 'get') {
                    return async (id: string) => {
                        const planet = await target.get(id);
                        return id === planetId ? edit(planet) : planet;
                    };
                }
                const value = Reflect.get(target, key);
                return typeof value === 'function' ? value.bind(target)
                    : value;
            },
        });
        const data = new Proxy(gameData.data, {
            get: (target, key) => key === 'Planet' ? planets
                : Reflect.get(target, key),
        });
        return new Proxy(gameData, {
            get: (target, key) => key === 'data' ? data
                : Reflect.get(target, key),
        });
    }

    async function build(planetId: string,
        gameDataIn?: GameDataInterface) {
        const gameData = gameDataIn ?? await getSyntheticGameData();
        const drawn: string[] = [];
        const controlEvents = new Subject<ControlEvent>();
        const spaceport = new Spaceport(recordingAssets(drawn), gameData,
            planetId, controlEvents);
        await spaceport.buildPromise;
        const venues = spaceport as unknown as Venues;
        await Promise.all(Object.values(venues).map(venue =>
            venue?.buildPromise));
        const buttons = (spaceport as unknown as
            { buttons: Record<string, Button> }).buttons;
        return { spaceport, venues, drawn, buttons, controlEvents };
    }

    it('builds every venue at a full-service port', async () => {
        const { venues, drawn, buttons } = await build(SYNTHETIC.planets.port);
        for (const name of ['outfitter', 'shipyard', 'bar', 'tradeCenter',
            'missionComputer'] as const) {
            expect(venues[name]).withContext(name).toBeDefined();
        }
        for (const id of [OUTFITTER_PICT, SHIP_INFO_PICT, BAR_PICT,
            TRADE_CENTER_PICT]) {
            expect(drawn).toContain(id);
        }
        for (const name of ['bar', 'tradeCenter', 'outfitter', 'shipyard',
            'missions']) {
            expect(buttons[name].container.visible).withContext(name).toBeTrue();
        }
    });

    it('builds only the bar and the exchange at Coldharbour', async () => {
        const { spaceport, venues, drawn, buttons } =
            await build(SYNTHETIC.planets.coldharbour);
        expect(venues.bar).toBeDefined();
        expect(venues.tradeCenter).toBeDefined();
        expect(venues.missionComputer).toBeDefined();
        expect(venues.outfitter).toBeUndefined();
        expect(venues.shipyard).toBeUndefined();
        // The outfitter's frame (PICT 8502) was never loaded. The
        // shipyard's frame (8501) and its ship-info sheet (8507) are the
        // bar's hire dialog's too (its Info pill opens the sheet).
        expect(drawn).not.toContain(OUTFITTER_PICT);
        expect(drawn).toContain(SHIP_INFO_PICT);
        expect(drawn).toContain(BAR_PICT);
        expect(drawn).toContain(TRADE_CENTER_PICT);
        // The buttons are as they were: the missing facilities' hidden.
        expect(buttons.outfitter.container.visible).toBeFalse();
        expect(buttons.shipyard.container.visible).toBeFalse();
        expect(buttons.bar.container.visible).toBeTrue();
        expect(buttons.tradeCenter.container.visible).toBeTrue();
        // Only the venues that exist are on the spaceport's stage.
        const children = spaceport.container.children;
        expect(children).toContain(venues.bar!.container);
        expect(children).toContain(venues.tradeCenter!.container);
    });

    it('builds no facility venue at an uninhabited moon, only the (hidden) board', async () => {
        const { venues, drawn } = await build(SYNTHETIC.planets.moon);
        expect(venues.outfitter).toBeUndefined();
        expect(venues.shipyard).toBeUndefined();
        expect(venues.bar).toBeUndefined();
        expect(venues.tradeCenter).toBeUndefined();
        expect(venues.missionComputer).toBeDefined();
        expect(drawn).toContain(SPACEPORT_PICT);
        expect(drawn).toContain(MISSION_BBS_PICT);
        for (const id of [OUTFITTER_PICT, SHIP_INFO_PICT, BAR_PICT,
            TRADE_CENTER_PICT]) {
            expect(drawn).not.toContain(id);
        }
    });

    it('hands landing settings pushed before the build to the venues it builds',
        async () => {
            // The first landing at a stellar: the plugin constructs the
            // spaceport and pushes the landing's settings at once, while
            // the stellar's data (and so the venues) is still loading.
            const gameData = await getSyntheticGameData();
            const spaceport = new Spaceport(recordingAssets([]), gameData,
                SYNTHETIC.planets.port, new Subject<ControlEvent>());
            const counts = () => new Map([['nova:999', 1]]);
            const roster = () => [];
            spaceport.setDeployedOutfitCounts(counts);
            spaceport.setLandedEscorts(roster, 'player-uuid');
            await spaceport.buildPromise;
            const venues = spaceport as unknown as Record<string, unknown>;
            const field = (venue: string, name: string) =>
                (venues[venue] as Record<string, unknown>)[name];
            expect(field('tradeCenter', 'landedEscorts')).toBe(roster);
            expect(field('tradeCenter', 'playerUuid')).toBe('player-uuid');
            expect(field('bar', 'playerUuid')).toBe('player-uuid');
            expect(field('outfitter', 'deployedOutfitCounts')).toBe(counts);
            expect(field('shipyard', 'deployedOutfitCounts')).toBe(counts);
        });

    it('ignores the key of a facility the stellar lacks', async () => {
        const { spaceport, controlEvents } =
            await build(SYNTHETIC.planets.coldharbour);
        // Per-landing settings do not trip over the venues that are not
        // there.
        spaceport.setDeployedOutfitCounts(() => new Map());
        spaceport.setLandedEscorts(() => [], 'player-uuid');

        const gameData = await getSyntheticGameData();
        const { makeShip } = await import('../nova_plugin/ship/index.js');
        const entity: Entity = makeShip(
            await gameData.data.Ship.get(SYNTHETIC.ships.warden));
        const departed = spaceport.show(entity);
        for (let i = 0; i < 2000 && !spaceport.onMainScreen; i++) {
            await new Promise(resolve => setTimeout(resolve, 0));
        }
        expect(spaceport.onMainScreen).toBeTrue();
        for (const action of ['shipyard', 'outfitter'] as const) {
            controlEvents.next({ action, state: 'start' });
            for (let i = 0; i < 20; i++) {
                await new Promise(resolve => setTimeout(resolve, 0));
            }
            expect(spaceport.onMainScreen).withContext(action).toBeTrue();
        }
        controlEvents.next({ action: 'depart', state: 'start' });
        expect(await departed).toBe(entity);
        expect(MenuControls.focused).not.toBe(
            (spaceport as unknown as { controls: MenuControls }).controls);
    });

    describe('the Trade Center needs commodity prices (reference "Spaceport '
        + 'venue buttons (K6, #373), wave 36", finding 2)', () => {
        const NONE = [null, null, null, null, null, null];

        it('builds no Trade Center at a port with flag 0x02 and no price '
            + 'tier, and hides its button in its slot', async () => {
            // The moon, given the wave-36 rigs' 0x43 (land, commodities,
            // bar) with every commodity tier zero; no jünk trades there.
            const moon = SYNTHETIC.planets.moon;
            const gameData = await editedData(moon, planet => ({
                ...planet, tradeTiers: [...NONE],
                flags: { ...planet.flags, canLand: true, uninhabited: false,
                    hasCommodityExchange: true, hasBar: true },
            }));
            const { venues, drawn, buttons } = await build(moon, gameData);
            expect(venues.tradeCenter).toBeUndefined();
            expect(drawn).not.toContain(TRADE_CENTER_PICT);
            expect(buttons.tradeCenter.container.visible).toBeFalse();
            expect(buttons.bar.container.visible).toBeTrue();
            expect(venues.bar).toBeDefined();
        });

        it('keeps the Trade Center where a jünk trades with no tier '
            + '(GUESS): Coldharbour, its tiers zeroed, buys Gate Alloy',
            async () => {
                const coldharbour = SYNTHETIC.planets.coldharbour;
                const gameData = await editedData(coldharbour, planet => ({
                    ...planet, tradeTiers: [...NONE],
                }));
                const { venues, buttons } = await build(coldharbour,
                    gameData);
                expect(venues.tradeCenter).toBeDefined();
                expect(buttons.tradeCenter.container.visible).toBeTrue();
            });

        it('needs flag 0x02 too: Refuge sells both jünks without it',
            async () => {
                const { venues, buttons } =
                    await build(SYNTHETIC.planets.refuge);
                expect(venues.tradeCenter).toBeUndefined();
                expect(buttons.tradeCenter.container.visible).toBeFalse();
            });
    });

    it('hides Recharge once it is used, its slot left empty (reference '
        + '"Spaceport venue buttons (K6, #373), wave 36", finding 3)',
        async () => {
            const { spaceport, buttons, controlEvents } =
                await build(SYNTHETIC.planets.port);
            const gameData = await getSyntheticGameData();
            const { makeShip, FuelComponent } =
                await import('../nova_plugin/ship/index.js');
            const { CreditsComponent } =
                await import('../nova_plugin/player/index.js');
            const entity: Entity = makeShip(
                await gameData.data.Ship.get(SYNTHETIC.ships.warden));
            entity.components.set(CreditsComponent, { credits: 10_000 });
            const { Stat } = await import('../nova_plugin/core/index.js');
            entity.components.set(FuelComponent, new Stat(
                { current: 298, max: 300, min: 0, recharge: 0 }));
            const departed = spaceport.show(entity);
            for (let i = 0; i < 2000 && !spaceport.onMainScreen; i++) {
                await new Promise(resolve => setTimeout(resolve, 0));
            }
            expect(buttons.refuel.container.visible).toBeTrue();
            // Captioned "Recharge", as in the original (reference "...
            // (R9) and the Trade Center (K6), wave 37", the refuel
            // button's label).
            expect(buttons.refuel.label).toBe('Recharge');
            const { y } = buttons.refuel.container.position;
            controlEvents.next({ action: 'recharge', state: 'start' });
            const after = entity.components.get(FuelComponent)!;
            expect(after.current).toBe(after.max);
            expect(entity.components.get(CreditsComponent)!.credits)
                .toBeLessThan(10_000);
            expect(buttons.refuel.container.visible).toBeFalse();
            // Leave keeps the fourth right-hand slot below the gap.
            expect(buttons.leave.container.visible).toBeTrue();
            expect(buttons.leave.container.position.y).toBeGreaterThan(y);
            controlEvents.next({ action: 'depart', state: 'start' });
            await departed;
        });

    /**
     * Reference "The spaceport's fuel price (fuelprice)": the stock Shuttle
     * (Fuel 300) landed empty at Earth. With 50 credits Recharge is shown
     * (not greyed) and buys 50 units for the 50 credits, then is gone
     * though the tank is not full; with 0 credits it is never shown.
     */
    describe('Recharge short of credits (fuelprice)', () => {
        async function landWith(credits: number) {
            const built = await build(SYNTHETIC.planets.port);
            const gameData = await getSyntheticGameData();
            const { makeShip, FuelComponent } =
                await import('../nova_plugin/ship/index.js');
            const { CreditsComponent } =
                await import('../nova_plugin/player/index.js');
            const { Stat } = await import('../nova_plugin/core/index.js');
            const entity: Entity = makeShip(
                await gameData.data.Ship.get(SYNTHETIC.ships.warden));
            entity.components.set(CreditsComponent, { credits });
            entity.components.set(FuelComponent, new Stat(
                { current: 0, max: 300, min: 0, recharge: 0 }));
            const departed = built.spaceport.show(entity);
            for (let i = 0; i < 2000 && !built.spaceport.onMainScreen; i++) {
                await new Promise(resolve => setTimeout(resolve, 0));
            }
            return {
                ...built, entity, departed,
                fuel: () => entity.components.get(FuelComponent)!.current,
                credits: () => entity.components.get(CreditsComponent)!.credits,
            };
        }

        it('buys what 50 credits pay for, then hides', async () => {
            const port = await landWith(50);
            expect(port.buttons.refuel.container.visible).toBeTrue();
            expect(port.buttons.refuel.state).toBe('normal');
            port.controlEvents.next({ action: 'recharge', state: 'start' });
            expect(port.fuel()).toBe(50);
            expect(port.credits()).toBe(0);
            expect(port.buttons.refuel.container.visible).toBeFalse();
            port.controlEvents.next({ action: 'depart', state: 'start' });
            await port.departed;
        });

        it('is not shown with 0 credits, and the key buys nothing',
            async () => {
                const port = await landWith(0);
                expect(port.buttons.refuel.container.visible).toBeFalse();
                port.controlEvents.next(
                    { action: 'recharge', state: 'start' });
                expect(port.fuel()).toBe(0);
                expect(port.credits()).toBe(0);
                port.controlEvents.next({ action: 'depart', state: 'start' });
                await port.departed;
            });
    });
    /**
     * Reference "Landing on an uninhabited planet (uninhab)": the original
     * gives an uninhabited stellar (spöb Flags 0x0020) no Mission BBS and
     * no Recharge, whatever its other flags. Stock Hourglass / Chronos
     * (0x21) showed only Leave (Chronos with the tank at 100 of 300; `r`
     * and a click on the BBS's slot did nothing); Hourglass overridden to
     * 0x1000006F showed Bar, Trade Center, Shipyard, Outfitter and Leave.
     */
    describe('an uninhabited stellar (uninhab)', () => {
        async function landAt(planetId: string, gameDataIn?: GameDataInterface,
            fuel = 100) {
            const built = await build(planetId, gameDataIn);
            const gameData = await getSyntheticGameData();
            const { makeShip, FuelComponent } =
                await import('../nova_plugin/ship/index.js');
            const { CreditsComponent } =
                await import('../nova_plugin/player/index.js');
            const { Stat } = await import('../nova_plugin/core/index.js');
            const entity: Entity = makeShip(
                await gameData.data.Ship.get(SYNTHETIC.ships.warden));
            entity.components.set(CreditsComponent, { credits: 10_000 });
            entity.components.set(FuelComponent, new Stat(
                { current: fuel, max: 300, min: 0, recharge: 0 }));
            const departed = built.spaceport.show(entity);
            for (let i = 0; i < 2000 && !built.spaceport.onMainScreen; i++) {
                await new Promise(resolve => setTimeout(resolve, 0));
            }
            return {
                ...built, entity, departed,
                fuel: () => entity.components.get(FuelComponent)!.current,
                credits: () =>
                    entity.components.get(CreditsComponent)!.credits,
            };
        }

        it('shows only Leave at the moon (Flags 0x21), with the tank low',
            async () => {
                const moon = await landAt(SYNTHETIC.planets.moon);
                expect(moon.spaceport.onMainScreen).toBeTrue();
                for (const name of ['bar', 'missions', 'tradeCenter',
                    'shipyard', 'outfitter', 'refuel']) {
                    expect(moon.buttons[name].container.visible)
                        .withContext(name).toBeFalse();
                }
                expect(moon.buttons.leave.container.visible).toBeTrue();
                moon.controlEvents.next({ action: 'depart', state: 'start' });
                await moon.departed;
            });

        it('ignores the Mission BBS and Recharge keys there', async () => {
            const moon = await landAt(SYNTHETIC.planets.moon);
            moon.controlEvents.next({ action: 'missionBBS', state: 'start' });
            for (let i = 0; i < 20; i++) {
                await new Promise(resolve => setTimeout(resolve, 0));
            }
            expect(moon.spaceport.onMainScreen).toBeTrue();
            moon.controlEvents.next({ action: 'recharge', state: 'start' });
            expect(moon.fuel()).toBe(100);
            expect(moon.credits()).toBe(10_000);
            moon.controlEvents.next({ action: 'depart', state: 'start' });
            await moon.departed;
        });

        it('keeps the flagged services but not the BBS or Recharge '
            + '(Hourglass at 0x1000006F)', async () => {
            const moonId = SYNTHETIC.planets.moon;
            const gameData = await editedData(moonId, planet => ({
                ...planet,
                flags: { ...planet.flags, canLand: true, uninhabited: true,
                    hasBar: true, hasOutfitter: true, hasShipyard: true },
            }));
            const moon = await landAt(moonId, gameData);
            for (const name of ['bar', 'shipyard', 'outfitter', 'leave']) {
                expect(moon.buttons[name].container.visible)
                    .withContext(name).toBeTrue();
            }
            expect(moon.venues.bar).toBeDefined();
            expect(moon.buttons.missions.container.visible).toBeFalse();
            expect(moon.buttons.refuel.container.visible).toBeFalse();
            moon.controlEvents.next({ action: 'depart', state: 'start' });
            await moon.departed;
        });

        it('keeps the BBS and Recharge at an inhabited port', async () => {
            const port = await landAt(SYNTHETIC.planets.port);
            expect(port.buttons.missions.container.visible).toBeTrue();
            expect(port.buttons.refuel.container.visible).toBeTrue();
            port.controlEvents.next({ action: 'depart', state: 'start' });
            await port.departed;
        });
    });
});


