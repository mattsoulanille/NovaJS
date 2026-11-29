import 'jasmine';
import { Entity } from 'nova_ecs/entity';
import { TimePlugin, useFixedTimestep } from 'nova_ecs/plugins/time_plugin';
import { World } from 'nova_ecs/world';
import * as PIXI from 'pixi.js';
import { SimulationGameDataInterface } from '../client/gamedata/simulation_game_data.js';
import { SimulationGameDataResource } from '../nova_plugin/core/index.js';
import { PlayerShipSelector } from '../nova_plugin/player/index.js';
import { ShipComponent } from '../nova_plugin/ship/index.js';
import { FinishJumpEvent } from '../nova_plugin/travel/index.js';
import { installHeadlessPixi } from '../spaceport/headless_pixi_fixture.js';
import {
    addBelowJumpFade, holdStatusBarForDeparture, jumpBarSnapshot,
    JumpFadeOverlay, JumpFadePlugin, jumpFadeCovering, resetJumpFade,
    ScreenRect,
} from './jump_fade_plugin.js';
import { jumpStarfield } from './jump_starfield.js';
import { PixiAppResource } from './pixi_app_resource.js';
import type { StatusBar } from './status_bar.js';
import { DEFAULT_STATUS_BAR_ID } from './status_bar_interface.js';
import { StatusBarResource } from './status_bar_resource.js';

/**
 * The status bar across a hyperspace jump (Matthew's 2026-11-28 report:
 * "The status bar renders shoved off to the right during each jump (and
 * it renders the default civilian one, too)").
 *
 * The bar belongs to the display world. The departing world takes it
 * down, and the destination's root went onto the app stage ABOVE the
 * white-out with a fresh bar at ScreenSizePlugin's window-sized seed x
 * (too far right under any UI or global scale) and the civilian ïntf,
 * for the whole load: the world steps only once it is live. These pin
 * what is on screen where the bar is, frame by frame, from before the
 * departure to after the destination's own bar has taken over: always
 * the same rectangle, always the player's interface, never under the
 * white.
 *
 * Headless: the "bar" is a stand-in container of the real bar's size in
 * a UI layer scaled like the real `Stage`, and generateTexture is a stub
 * (nothing is drawn); what is checked is the scene graph.
 */
describe('the status bar across a jump', () => {
    beforeAll(() => installHeadlessPixi());

    /** ïntf 130 (Federation), what the player's ship calls for. */
    const PLAYER_BAR = 'nova:130';
    const PLAYER_SHIP = 'nova:144';
    const BAR_WIDTH = 194;
    const BAR_HEIGHT = 768;

    const gameData = {
        data: {
            Ship: {
                getCached: (id: string) => id === PLAYER_SHIP
                    ? { interfaceGovt: 'nova:128' } : undefined,
            },
            Govt: {
                getCached: (id: string) => id === 'nova:128'
                    ? { statusBar: PLAYER_BAR } : undefined,
            },
        },
    } as unknown as SimulationGameDataInterface;

    interface Display {
        css: { width: number, height: number };
        /** The global scale (on the renderer) and the UI scale (Stage). */
        global: number;
        ui: number;
    }

    function app(display: Display) {
        const generated: PIXI.Rectangle[] = [];
        const a = {
            stage: new PIXI.Container(),
            // app.screen is world-logical: CSS pixels over the global scale.
            screen: {
                width: display.css.width / display.global,
                height: display.css.height / display.global,
            },
            renderer: {
                resolution: 2 * display.global,
                generateTexture: (_object: PIXI.DisplayObject,
                    options: { region: PIXI.Rectangle }) => {
                    generated.push(options.region.clone());
                    return PIXI.RenderTexture.create({
                        width: options.region.width,
                        height: options.region.height,
                    });
                },
            },
        } as unknown as PIXI.Application;
        return { app: a, generated };
    }

    /** A display world's root, UI layer and bar, as display_plugin and
     * StatusBarPlugin lay them out. */
    function displayWorld(a: PIXI.Application, display: Display,
        bar: { id: string, x: number }) {
        const root = new PIXI.Container();
        const stage = new PIXI.Container();
        stage.scale.set(display.ui);
        root.addChild(stage);
        const container = new PIXI.Container();
        const background = new PIXI.Graphics();
        background.beginFill(0x808080);
        background.drawRect(0, 0, BAR_WIDTH, BAR_HEIGHT);
        background.endFill();
        container.addChild(background);
        container.position.set(bar.x, 0);
        stage.addChild(container);
        const statusBar = {
            container, width: BAR_WIDTH, statusBarId: bar.id,
            reloading: false,
        } as unknown as StatusBar & { statusBarId: string };
        const world = new World();
        world.resources.set(PixiAppResource, a);
        world.resources.set(StatusBarResource, statusBar);
        world.resources.set(SimulationGameDataResource, gameData);
        return { world, root, statusBar };
    }

    async function start(world: World) {
        await world.addPlugin(TimePlugin);
        useFixedTimestep(world, 1000 / 60);
        await world.addPlugin(JumpFadePlugin);
    }

    function player() {
        return new Entity()
            .addComponent(PlayerShipSelector, undefined)
            .addComponent(ShipComponent,
                { id: PLAYER_SHIP } as never);
    }

    /** UI-logical width: what ScreenSize says once the world is resized. */
    const uiWidth = (d: Display) => d.css.width / d.global / d.ui;

    function rectOf(object: PIXI.DisplayObject): ScreenRect {
        const b = object.getBounds();
        return { x: b.x, y: b.y, width: b.width, height: b.height };
    }

    function overlay(a: PIXI.Application) {
        return a.stage.getChildByName('JumpFadeOverlay') as JumpFadeOverlay;
    }

    /**
     * What the player sees where the bar is: the stand-in while it is up
     * (it is the top child), else the live bar, else nothing; and whether
     * white covers any of it.
     */
    function visibleBar(a: PIXI.Application, live?: StatusBar) {
        const snapshot = jumpBarSnapshot(a);
        if (snapshot) {
            expect(a.stage.children[a.stage.children.length - 1])
                .withContext('the stand-in is drawn on top').toBe(snapshot);
            return { rect: rectOf(snapshot), source: 'snapshot' as const };
        }
        if (live && !live.container.destroyed && live.container.parent) {
            return { rect: rectOf(live.container), source: 'live' as const };
        }
        return undefined;
    }

    /** Neither the white nor the hyperspace layer covers the bar. */
    function expectBarUncovered(a: PIXI.Application, rect: ScreenRect) {
        const o = overlay(a);
        const covers: [string, ScreenRect | undefined][] = [];
        if (o?.visible && o.alpha > 0) {
            covers.push(['the white', o.hole]);
        }
        const hyperspace = jumpStarfield(a);
        if (hyperspace) {
            covers.push(['hyperspace', hyperspace.backdrop.hole]);
        }
        for (const [what, hole] of covers) {
            expect(hole).withContext(`${what} goes round the bar`)
                .toBeDefined();
            for (const key of ['x', 'y', 'width', 'height'] as const) {
                expect(hole?.[key])
                    .withContext(`${what} goes round the bar: ${key}`)
                    .toBeCloseTo(rect[key], PRECISION);
            }
        }
    }

    /** Bounds come out of float32 geometry: a thousandth of a pixel. */
    const PRECISION = 3;

    const displays: [string, Display][] = [
        ['1920x1080, no scaling', {
            css: { width: 1920, height: 1080 }, global: 1, ui: 1,
        }],
        ['the report\'s 1512x982 window, UI scale 1.12', {
            css: { width: 1512, height: 982 }, global: 1, ui: 1.12,
        }],
        ['1024x768, global scale 1.25', {
            css: { width: 1024, height: 768 }, global: 1.25, ui: 1,
        }],
        ['2560x1440, global 1.5 and UI 2', {
            css: { width: 2560, height: 1440 }, global: 1.5, ui: 2,
        }],
    ];

    for (const [name, display] of displays) {
        it(`stays put with the player's interface at ${name}`, async () => {
            const { app: a, generated } = app(display);

            // The origin: its bar settled, flush right, the player's ïntf.
            const origin = displayWorld(a, display,
                { id: PLAYER_BAR, x: uiWidth(display) - BAR_WIDTH });
            a.stage.addChild(origin.root);
            await start(origin.world);
            const ship = player();
            origin.world.entities.set('player', ship);
            origin.world.step();
            const home = rectOf(origin.statusBar.container);
            expect(home.x + home.width).toBeCloseTo(a.screen.width, PRECISION);
            expect(home.width).toBeCloseTo(BAR_WIDTH * display.ui, PRECISION);

            const frames: string[] = [];
            const check = (when: string, live?: StatusBar) => {
                const seen = visibleBar(a, live);
                expect(seen).withContext(`${when}: a bar is on screen`)
                    .toBeDefined();
                if (!seen) {
                    return;
                }
                frames.push(`${when}:${seen.source}`);
                expect(seen.rect.x).withContext(`${when}: x`)
                    .toBeCloseTo(home.x, PRECISION);
                expect(seen.rect.width).withContext(`${when}: width`)
                    .toBeCloseTo(home.width, PRECISION);
                expect(seen.rect.y).withContext(`${when}: y`).toBe(home.y);
                if (seen.source === 'live') {
                    expect((live as { statusBarId: string }).statusBarId)
                        .withContext(`${when}: the player's interface`)
                        .toBe(PLAYER_BAR);
                }
                expectBarUncovered(a, seen.rect);
            };
            check('before the departure', origin.statusBar);

            // The departure instant: into hyperspace, and the bar copied
            // as it is.
            origin.world.emit(FinishJumpEvent,
                { entity: ship, uuid: 'player', to: 'nova:129' });
            expect(jumpStarfield(a)).toBeDefined();
            expect(generated.length).toBe(1);
            expect(generated[0].x).toBeCloseTo(home.x, PRECISION);
            check('the departure', origin.statusBar);

            // The departing world keeps stepping without the player for a
            // frame or two, then is taken down with its bar.
            origin.world.entities.delete('player');
            origin.world.step();
            check('after the departure', origin.statusBar);
            a.stage.removeChild(origin.root);
            await origin.world.removePlugin(JumpFadePlugin);
            origin.root.destroy({ children: true });
            check('between the worlds');

            // The destination: its bar at the seed x (the window's CSS
            // width, not the UI-logical one) and the civilian ïntf. The
            // root goes up mid-white, before the world ever steps.
            const destination = displayWorld(a, display,
                {
                    id: DEFAULT_STATUS_BAR_ID,
                    x: display.css.width - BAR_WIDTH,
                });
            await start(destination.world);
            addBelowJumpFade(a, destination.root);
            const order = (child: PIXI.DisplayObject) =>
                a.stage.getChildIndex(child);
            expect(order(destination.root))
                .withContext('the new world draws under the white')
                .toBeLessThan(order(overlay(a)));
            check('the destination loading', destination.statusBar);

            // Live, but the player's ship has not reached it yet.
            destination.world.step();
            check('live, no player yet', destination.statusBar);

            // The player arrives; the bar is still civilian and unresized.
            // This is the one white frame.
            destination.world.entities.set('player', player());
            destination.world.step();
            expect(jumpStarfield(a)).toBeUndefined();
            expect(overlay(a).alpha).toBe(1);
            check('the player arrives', destination.statusBar);

            // Its first ResizeEvent anchors it flush right ...
            destination.statusBar.container.position.x =
                uiWidth(display) - BAR_WIDTH;
            destination.world.step();
            check('resized, still civilian', destination.statusBar);

            // ... and SelectStatusBarInterface swaps in the player's ïntf.
            destination.statusBar.reloading = true;
            destination.world.step();
            check('swapping interfaces', destination.statusBar);
            (destination.statusBar as { statusBarId: string }).statusBarId =
                PLAYER_BAR;
            destination.statusBar.reloading = false;
            destination.world.step();
            check('settled', destination.statusBar);
            expect(jumpBarSnapshot(a))
                .withContext('the stand-in has handed over').toBeUndefined();

            for (let i = 0; i < 20; i++) {
                destination.world.step();
            }
            check('the flash cleared', destination.statusBar);
            expect(overlay(a).visible).toBe(false);

            expect(frames).toEqual([
                'before the departure:live',
                'the departure:snapshot',
                'after the departure:snapshot',
                'between the worlds:snapshot',
                'the destination loading:snapshot',
                'live, no player yet:snapshot',
                'the player arrives:snapshot',
                'resized, still civilian:snapshot',
                'swapping interfaces:snapshot',
                'settled:live',
                'the flash cleared:live',
            ]);
            resetJumpFade(a);
        });
    }

    const plain = displays[1][1];

    it('drops the stand-in after a while if the new bar never settles',
        async () => {
            const { app: a } = app(plain);
            const origin = displayWorld(a, plain,
                { id: PLAYER_BAR, x: uiWidth(plain) - BAR_WIDTH });
            a.stage.addChild(origin.root);
            await start(origin.world);
            origin.world.emit(FinishJumpEvent,
                { entity: player(), uuid: 'player', to: 'nova:129' });
            a.stage.removeChild(origin.root);
            await origin.world.removePlugin(JumpFadePlugin);

            // An interface load that never lands: civilian for good.
            const destination = displayWorld(a, plain,
                { id: DEFAULT_STATUS_BAR_ID, x: uiWidth(plain) - BAR_WIDTH });
            await start(destination.world);
            addBelowJumpFade(a, destination.root);
            destination.world.entities.set('player', player());
            destination.world.step();
            expect(jumpBarSnapshot(a)).toBeDefined();
            for (let i = 0; i < 130; i++) {
                destination.world.step();
            }
            expect(jumpBarSnapshot(a)).withContext('dropped after ~2 s')
                .toBeUndefined();
            resetJumpFade(a);
        });

    it('waits out a slow interface swap, up to a hard cap', async () => {
        const { app: a } = app(plain);
        const origin = displayWorld(a, plain,
            { id: PLAYER_BAR, x: uiWidth(plain) - BAR_WIDTH });
        a.stage.addChild(origin.root);
        await start(origin.world);
        origin.world.emit(FinishJumpEvent,
            { entity: player(), uuid: 'player', to: 'nova:129' });
        a.stage.removeChild(origin.root);
        await origin.world.removePlugin(JumpFadePlugin);

        // The swap to the player's ïntf is in flight and slow (a loaded
        // machine): dropping the stand-in at 2 s would show the civilian
        // bar it is replacing.
        const destination = displayWorld(a, plain,
            { id: DEFAULT_STATUS_BAR_ID, x: uiWidth(plain) - BAR_WIDTH });
        await start(destination.world);
        addBelowJumpFade(a, destination.root);
        destination.world.entities.set('player', player());
        destination.statusBar.reloading = true;
        for (let i = 0; i < 5 * 60; i++) {
            destination.world.step();
        }
        expect(jumpBarSnapshot(a)).withContext('still up after 5 s of swap')
            .toBeDefined();
        // A swap that never settles still lets go eventually.
        for (let i = 0; i < 6 * 60; i++) {
            destination.world.step();
        }
        expect(jumpBarSnapshot(a)).withContext('dropped by the 10 s cap')
            .toBeUndefined();
        resetJumpFade(a);
    });

    it('drops the stand-in at once in a world with no status bar',
        async () => {
            const { app: a } = app(plain);
            const origin = displayWorld(a, plain,
                { id: PLAYER_BAR, x: uiWidth(plain) - BAR_WIDTH });
            a.stage.addChild(origin.root);
            await start(origin.world);
            origin.world.emit(FinishJumpEvent,
                { entity: player(), uuid: 'player', to: 'nova:129' });
            await origin.world.removePlugin(JumpFadePlugin);
            expect(jumpBarSnapshot(a)).toBeDefined();

            const bare = new World();
            bare.resources.set(PixiAppResource, a);
            await start(bare);
            bare.entities.set('player', player());
            bare.step();
            expect(jumpBarSnapshot(a)).toBeUndefined();
            resetJumpFade(a);
        });

    it('goes with the white-out when the session ends mid-jump', async () => {
        const { app: a } = app(plain);
        const origin = displayWorld(a, plain,
            { id: PLAYER_BAR, x: uiWidth(plain) - BAR_WIDTH });
        a.stage.addChild(origin.root);
        await start(origin.world);
        origin.world.emit(FinishJumpEvent,
            { entity: player(), uuid: 'player', to: 'nova:129' });
        const snapshot = jumpBarSnapshot(a);
        expect(snapshot).toBeDefined();
        resetJumpFade(a);
        expect(jumpBarSnapshot(a)).toBeUndefined();
        expect(snapshot!.destroyed).toBe(true);
    });

    it('puts a root added outside a jump on top, as before', () => {
        const { app: a } = app(plain);
        const title = new PIXI.Container();
        a.stage.addChild(title);
        const root = new PIXI.Container();
        addBelowJumpFade(a, root);
        expect(a.stage.children).toEqual([title, root]);
    });

    it('holds the status bar across an uncovered departure (wormhole) without '
        + 'putting up a white cover or hyperspace layer', async () => {
        const { app: a } = app(plain);
        const origin = displayWorld(a, plain,
            { id: PLAYER_BAR, x: uiWidth(plain) - BAR_WIDTH });
        a.stage.addChild(origin.root);
        await start(origin.world);
        origin.world.entities.set('player', player());
        origin.world.step();

        holdStatusBarForDeparture(origin.world);
        expect(jumpBarSnapshot(a)).toBeDefined();
        expect(jumpFadeCovering(a)).toBe(false);
        expect(jumpStarfield(a)).toBeUndefined();
        expect(overlay(a).visible).toBe(false);

        a.stage.removeChild(origin.root);
        await origin.world.removePlugin(JumpFadePlugin);

        const destination = displayWorld(a, plain,
            { id: DEFAULT_STATUS_BAR_ID, x: uiWidth(plain) - BAR_WIDTH });
        await start(destination.world);
        addBelowJumpFade(a, destination.root);
        destination.world.entities.set('player', player());
        destination.statusBar.reloading = true;
        destination.world.step();
        expect(jumpBarSnapshot(a)).toBeDefined();
        expect(jumpFadeCovering(a)).toBe(false);

        (destination.statusBar as { statusBarId: string }).statusBarId =
            PLAYER_BAR;
        destination.statusBar.reloading = false;
        destination.world.step();
        expect(jumpBarSnapshot(a)).toBeUndefined();
        resetJumpFade(a);
    });
});
