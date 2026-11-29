import 'jasmine';
import { Entity } from 'nova_ecs/entity';
import { Plugin } from 'nova_ecs/plugin';
import { TimePlugin } from 'nova_ecs/plugins/time_plugin';
import { World } from 'nova_ecs/world';
import { SYNTHETIC } from 'novaparse/synthetic/universe';
import * as PIXI from 'pixi.js';
import { Subject } from 'rxjs';
import { getSyntheticGameData } from '../communication/simulation_test_fixture.js';
import { PixiAppResource } from '../display/pixi_app_resource.js';
import { DisplayScaleResource, ScreenSize } from '../display/screen_size_plugin.js';
import { CameraFocus, Space } from '../display/space_resource.js';
import { DisplayRoot, Stage } from '../display/stage_resource.js';
import { StarmapPlugin, StarmapResource } from '../display/starmap_plugin.js';
import { SystemBackgroundColorResource } from '../display/system_environment_plugin.js';
import {
    ControlEvent, ControlsSubject, DisplayAssetDataResource,
    SimulationGameDataResource, SystemIdResource,
} from '../nova_plugin/core/index.js';
import { ActiveRanksComponent, ControlBitsComponent } from '../nova_plugin/ncb/index.js';
import {
    DiscoveryStore, DiscoveryStoreResource, GameDateComponent,
    MissionsComponent, PlayerShipSelector,
} from '../nova_plugin/player/index.js';
import { OutfitsStateComponent, ShipComponent } from '../nova_plugin/ship/index.js';
import { installHeadlessPixi } from '../spaceport/headless_pixi_fixture.js';
import { MenuControls } from '../spaceport/menu_controls.js';
import { MissionUniverse } from '../spaceport/mission_universe.js';
import type { DisplayAssetDataInterface } from './gamedata/display_asset_data.js';
import {
    discardDisplayWorld, freezeHeldDisplay, swapDisplayWorlds,
} from './system_entry.js';

/**
 * ============================================================================
 * A DISPLAY WORLD A FAILED TRANSITION BUILT IS NOT LEFT DRAWN AND LISTENING
 * ============================================================================
 *
 * Playtest, 2026-11-28: "it opens two copies [of the map]. The top copy
 * is above other UI elements as expected. The bottom copy is below planets
 * and stars." After hypergate and wormhole hops and a rewind of the pilot.
 *
 * enterSystem builds the destination's display world, puts its root on
 * the app stage, and only publishes it (`arrive`) after the server peer,
 * the insertions and the catch-up. Only a published world was ever torn
 * down, so a transition that failed in between — Escape to the title in
 * the middle of a hypergate/wormhole transit (canExitToTitle allows it,
 * unlike a hyperspace jump), a server-peer timeout, a rejected insertion
 * — left that world on the app stage with every plugin still subscribed
 * to the runtime's ControlsSubject, which lives for the whole page. The
 * next world went on top of it, and `m` opened both worlds' maps: the
 * live one in the live UI layer, the stale one in the stale world's UI
 * layer, under the live world's space layer.
 *
 * The transition now discards the world it built when it fails
 * (discardDisplayWorld, registered as a scope failure cleanup). These
 * pin the mechanism with the real StarmapPlugin: two worlds on one
 * ControlsSubject, as the client has them.
 */
describe('a display world from a failed transition', () => {
    beforeAll(() => installHeadlessPixi());

    afterEach(() => {
        expect(MenuControls.focused).withContext('focus stack at the end')
            .toBeUndefined();
    });

    async function settle(turns = 40) {
        for (let i = 0; i < turns; i++) {
            await new Promise(resolve => setTimeout(resolve, 0));
        }
    }

    async function waitFor(ready: () => boolean, what: string) {
        for (let i = 0; i < 3000 && !ready(); i++) {
            await new Promise(resolve => setTimeout(resolve, 0));
        }
        expect(ready()).withContext(what).toBe(true);
    }

    /** The Display plugin's stand-in: only the star map is under test. */
    const MapOnly: Plugin = {
        name: 'MapOnlyDisplay',
        async build(world) {
            await world.addPlugin(StarmapPlugin);
        },
        async remove(world) {
            await world.removePlugin(StarmapPlugin);
        },
    };

    /**
     * A display world in Thessaly Reach on the page-wide `keys`, its root
     * — `[WorldLayer, Stage]`, as DisplayPlugin builds it — added to
     * `app`'s stage the way enterSystem adds it, with the player's ship.
     */
    async function displayWorld(app: { stage: PIXI.Container },
        keys: Subject<ControlEvent>) {
        const gameData = await getSyntheticGameData();
        await MissionUniverse.shared(gameData).load();
        const displayAssets = {
            data: {
                ...gameData.data,
                SpriteSheetFrames: { get: async () => ({ frames: {} }) },
            },
            spriteFromPict: () => new PIXI.Sprite(),
            spriteFromPictAsync: async () => new PIXI.Sprite(),
            textureFromPict: () => PIXI.Texture.EMPTY,
            textureFromPictAsync: async () => PIXI.Texture.EMPTY,
            textureFromCicn: async () => PIXI.Texture.EMPTY,
            textureFromPpat: async () => PIXI.Texture.EMPTY,
        } as unknown as DisplayAssetDataInterface;
        const world = new World();
        world.resources.set(SimulationGameDataResource, gameData);
        world.resources.set(DisplayAssetDataResource, displayAssets);
        world.resources.set(ControlsSubject, keys);
        world.resources.set(SystemIdResource, SYNTHETIC.systems.thessaly);
        world.resources.set(DiscoveryStoreResource, new DiscoveryStore());
        world.resources.set(PixiAppResource, {
            renderer: { events: { cursorStyles: {} } }, view: {},
        } as unknown as PIXI.Application);
        const root = new PIXI.Container();
        const worldLayer = new PIXI.Container();
        const stage = new PIXI.Container();
        root.addChild(worldLayer, stage);
        world.resources.set(DisplayRoot, root);
        world.resources.set(Stage, stage);
        world.resources.set(Space, worldLayer);
        world.resources.set(ScreenSize, { x: 1920, y: 1080 });
        world.resources.set(DisplayScaleResource, { ui: 1, global: 1 });
        world.resources.set(CameraFocus, { x: 0, y: 0 });
        await world.addPlugin(TimePlugin);
        await world.addPlugin(MapOnly);
        world.entities.set('player', new Entity('pilot')
            .addComponent(PlayerShipSelector, undefined)
            .addComponent(ShipComponent, { id: SYNTHETIC.ships.skiff })
            .addComponent(OutfitsStateComponent, new Map())
            .addComponent(ControlBitsComponent, new Set<number>())
            .addComponent(ActiveRanksComponent, new Set<string>())
            .addComponent(MissionsComponent, new Map())
            .addComponent(GameDateComponent,
                { day: 1, month: 1, year: 1177 }));
        app.stage.addChild(root);
        world.step();
        await settle();
        return world;
    }

    /** Whether `object` is drawn: visible all the way up to `top`. */
    function drawn(object: PIXI.DisplayObject, top: PIXI.Container) {
        for (let node: PIXI.DisplayObject | null = object; node;
            node = node.parent) {
            if (!node.visible) {
                return false;
            }
            if (node === top) {
                return true;
            }
        }
        return false;
    }

    /** Every star map drawn on the app stage right now. */
    function mapsOnScreen(app: { stage: PIXI.Container },
        worlds: World[]) {
        return worlds
            .map(world => world.resources.get(StarmapResource))
            .filter(map => map && !map.container.destroyed
                && drawn(map.container, app.stage));
    }

    function press(keys: Subject<ControlEvent>) {
        keys.next({ action: 'map', state: 'start' });
        keys.next({ action: 'map', state: false });
    }

    it('left on the stage, opened a second map under the live world '
        + '(the playtest\'s two maps)', async () => {
            const app = { stage: new PIXI.Container() };
            const keys = new Subject<ControlEvent>();
            const stale = await displayWorld(app, keys);
            const live = await displayWorld(app, keys);
            const liveMap = live.resources.get(StarmapResource)!;
            const staleMap = stale.resources.get(StarmapResource)!;

            press(keys);
            await waitFor(() => liveMap.container.visible
                && staleMap.container.visible, 'both maps opened');
            expect(mapsOnScreen(app, [stale, live]).length).toBe(2);
            // The stale one is under the live world's whole root — its
            // space layer included — which is what the playtester saw.
            const staleRoot = stale.resources.get(DisplayRoot)!;
            const liveRoot = live.resources.get(DisplayRoot)!;
            expect(app.stage.getChildIndex(staleRoot))
                .toBeLessThan(app.stage.getChildIndex(liveRoot));

            await discardDisplayWorld(app, stale, MapOnly);
            await discardDisplayWorld(app, live, MapOnly);
        });

    it('is discarded: off the stage, and `m` opens exactly one map, the '
        + 'live world\'s', async () => {
            const app = { stage: new PIXI.Container() };
            const keys = new Subject<ControlEvent>();
            const stale = await displayWorld(app, keys);
            const staleMap = stale.resources.get(StarmapResource)!;
            // The failed transition's cleanup.
            await discardDisplayWorld(app, stale, MapOnly);
            expect(app.stage.children).withContext('the stale root')
                .not.toContain(stale.resources.get(DisplayRoot)!);
            expect(staleMap.container.destroyed).toBeTrue();

            // The recovery (or the next session) builds the next world.
            const live = await displayWorld(app, keys);
            const liveMap = live.resources.get(StarmapResource)!;
            press(keys);
            await waitFor(() => liveMap.container.visible,
                'the live map opened');
            await settle();
            expect(mapsOnScreen(app, [stale, live]))
                .toEqual([liveMap]);
            expect(app.stage.children.length).toBe(1);

            // And `m` closes it: nothing else was holding the keyboard.
            press(keys);
            await waitFor(() => !liveMap.container.visible
                && MenuControls.focused === undefined, 'the map closed');
            await discardDisplayWorld(app, live, MapOnly);
        });

    it('can be discarded before its root ever reached the stage (the '
        + 'session ended while it was being built)', async () => {
            const app = { stage: new PIXI.Container() };
            const keys = new Subject<ControlEvent>();
            const world = await displayWorld(app, keys);
            app.stage.removeChild(world.resources.get(DisplayRoot)!);
            await discardDisplayWorld(app, world, MapOnly);
            press(keys);
            await settle();
            expect(MenuControls.focused).toBeUndefined();
            expect(world.resources.get(StarmapResource)).toBeUndefined();
        });

    it('a departing world held on screen through a wormhole lets go of '
        + 'the keyboard: its open map closes and stays shut', async () => {
        // The ship flew into the wormhole with the full map up (the
        // autopilot flies on under it). Held on screen, the map kept the
        // focus stack: Escape closed it rather than leaving for the
        // title, and its keys answered for a world already gone.
        const app = { stage: new PIXI.Container() };
        const keys = new Subject<ControlEvent>();
        const origin = await displayWorld(app, keys);
        const map = origin.resources.get(StarmapResource)!;
        press(keys);
        await waitFor(() => map.container.visible, 'map opened');
        expect(MenuControls.focused).toBeDefined();

        freezeHeldDisplay(origin);
        await settle();

        expect(map.container.visible).toBe(false);
        expect(MenuControls.focused).toBeUndefined();
        const root = origin.resources.get(DisplayRoot)!;
        expect(root.parent).withContext('still drawn').toBe(app.stage);
        expect(root.eventMode).toBe('none');
        // A key that does reach it (the client routes none there during
        // the transit) opens nothing.
        press(keys);
        await settle();
        expect(map.container.visible).toBe(false);
        expect(MenuControls.focused).toBeUndefined();
        await discardDisplayWorld(app, origin, MapOnly);
    });

    it('swaps a held origin display world for the destination without an '
        + 'empty stage, transfers background, and drops origin listeners',
        async () => {
            const app = {
                stage: new PIXI.Container(),
                renderer: {
                    background: { color: 0x000000 },
                    events: { cursorStyles: {} },
                },
                view: {},
            } as unknown as PIXI.Application;
            const keys = new Subject<ControlEvent>();
            const origin = await displayWorld(app, keys);
            const originRoot = origin.resources.get(DisplayRoot)!;
            originRoot.name = 'DisplayRoot';
            origin.resources.set(PixiAppResource, app);
            origin.resources.set(SystemBackgroundColorResource, 0x000000);

            const destination = await displayWorld(app, keys);
            const destRoot = destination.resources.get(DisplayRoot)!;
            destRoot.name = 'DisplayRoot';
            destRoot.visible = false;
            destination.resources.set(PixiAppResource, app);
            destination.resources.set(SystemBackgroundColorResource, 0x191900);

            const visibleRoots = () => app.stage.children.filter(
                c => c.name === 'DisplayRoot' && c.visible);
            expect(visibleRoots()).toEqual([originRoot]);

            await swapDisplayWorlds(app, origin, destination, MapOnly);

            expect(visibleRoots()).toEqual([destRoot]);
            expect(app.stage.children).not.toContain(originRoot);
            expect(app.renderer.background.color).toBe(0x191900);
            expect(origin.entities.has('player')).toBe(false);
            expect(origin.resources.get(StarmapResource)).toBeUndefined();

            // Only the destination's map opens on `m`.
            const destMap = destination.resources.get(StarmapResource)!;
            press(keys);
            await waitFor(() => destMap.container.visible,
                'destination map opened');
            await settle();
            expect(mapsOnScreen(app, [origin, destination])).toEqual([destMap]);

            press(keys);
            await waitFor(() => !destMap.container.visible
                && MenuControls.focused === undefined, 'destination map closed');
            await discardDisplayWorld(app, destination, MapOnly);
        });
});
