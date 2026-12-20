import 'jasmine';
import { Entity } from 'nova_ecs/entity';
import { Plugin } from 'nova_ecs/plugin';
import { TimePlugin } from 'nova_ecs/plugins/time_plugin';
import { World } from 'nova_ecs/world';
import * as PIXI from 'pixi.js';
import { Subject } from 'rxjs';
import { SYNTHETIC } from 'novaparse/synthetic/universe';
import { DisplayAssetDataInterface } from '../client/gamedata/display_asset_data.js';
import { getSyntheticGameData } from '../communication/simulation_test_fixture.js';
import { CargoComponent, OutfitsStateComponent, ShipComponent } from '../nova_plugin/ship/index.js';
import {
    ControlEvent, ControlsSubject, DisplayAssetDataResource, SimulationGameDataResource,
    SystemIdResource,
} from '../nova_plugin/core/index.js';
import {
    DiscoveryStore, DiscoveryStoreResource, CreditsComponent, GameDateComponent, MissionsComponent,
} from '../nova_plugin/player/index.js';
import { ActiveRanksComponent, ControlBitsComponent } from '../nova_plugin/ncb/index.js';
import { PlanetComponent, PlanetDataComponent } from '../nova_plugin/travel/index.js';
import { installHeadlessPixi } from '../spaceport/headless_pixi_fixture.js';
import { MenuControls } from '../spaceport/menu_controls.js';
import { MissionUniverse } from '../spaceport/mission_universe.js';
import { BoardingDisplayPlugin } from './boarding_plugin.js';
import { CursorPlugin } from './cursor_plugin.js';
import { GateMapPlugin } from './gate_map_plugin.js';
import { HailDialogPlugin, HailDialogResource } from './hail_dialog_plugin.js';
import { MissionInfoPlugin, MissionInfoResource } from './mission_info_plugin.js';
import {
    MissionShipDonePlugin, ShipDonePopupResource,
} from './mission_ship_done_plugin.js';
import { PixiAppResource } from './pixi_app_resource.js';
import { PlanetCornersPlugin } from './planet_corners_plugin.js';
import {
    OpenPlayerInfoResource, PlayerInfoPlugin, PlayerInfoResource,
} from './player_info_plugin.js';
import {
    CentredUiResource, CentreUiSystem, DisplayScaleResource, ResizeEvent,
    ResizeSystem, ScreenSize, WorldScreenSize,
} from './screen_size_plugin.js';
import {
    ShipMissionOfferPlugin, ShipOfferPopupResource,
} from './ship_mission_offer_plugin.js';
import { CameraFocus, Space } from './space_resource.js';
import {
    LeaveSpaceportEvent, OpenSpaceportEvent, SpaceportComponent,
    SpaceportPlugin,
} from './spaceport_plugin.js';
import { Stage } from './stage_resource.js';
import {
    OpenStarmapResource, StarmapPlugin, StarmapResource,
} from './starmap_plugin.js';
import { StatusBarPlugin } from './status_bar.js';
import { StatusMessagePlugin } from './status_message_plugin.js';
import { TargetCornersPlugin } from './target_corners_plugin.js';
import { UiSoundEvent } from './ui_sound.js';

/**
 * ============================================================================
 * THE DISPLAY WORLD'S UI IS BUILT ON DEMAND AND DIES WITH THE WORLD
 * ============================================================================
 *
 * A display world is built at every jump or gate transit and torn down at
 * the next. Two things about what that costs (full-review findings #39 and
 * #40):
 *
 *  1. SPACEPORTS ARE BUILT ONLY WHERE THE PLAYER LANDS. The spaceport plugin
 *     used to `Provide` a full Spaceport — outfitter, shipyard, trade center,
 *     bar, mission board; a couple of thousand PIXI.Text canvases each — for
 *     EVERY stellar in the system the moment the world was built, unlandable
 *     ones (Jupiter, gates, wormholes) included, and destroy the lot at the
 *     next jump. Now one is built on the first landing at a stellar, kept
 *     for a second landing there, and destroyed with the world.
 *
 *  2. EVERY UI OBJECT A PLUGIN BUILDS IS DESTROYED WHEN IT IS REMOVED. Each
 *     PIXI.Text owns a canvas texture registered in PIXI's process-wide
 *     TextureCache (once rendered, a GPU texture too), so a dialog that is
 *     merely `removeChild`ed at teardown leaks its Texts for the rest of the
 *     session — per transit, unbounded. The dialogs, popups, maps, status
 *     bar, status line, corner reticles and cursor all `destroy({ children:
 *     true })` now. Shared textures (PICTs, cicns, spritesheet frames from
 *     the asset cache) are NOT destroyed: Sprite.destroy leaves its texture
 *     alone unless told otherwise, and only Text destroys its own.
 *
 *  3. A SURFACE STILL OPEN WHEN ITS WORLD DIES GIVES THE KEYBOARD BACK. The
 *     landed UI's surfaces share one process-wide focus stack
 *     (MenuControls), and the in-flight 'h'/'i'/'m' handlers stand down
 *     while anything is on it. A hail dialog, an offer popup or a spaceport
 *     that was destroyed with its world but never unbound would therefore
 *     mute those keys for the rest of the session (review finding 2, the
 *     starmap's documented failure). Each is dismissed before it is
 *     destroyed, and — because their show() chains bind after an await —
 *     released for good, so a continuation that outlives the world cannot
 *     put them back.
 *
 * All are pinned by counting PIXI's TextureCache — exactly the thing that
 * leaked — by checking `destroyed` on every object the plugins put under
 * the stage, and by reading the focus stack. Headless: the fixture's stub
 * canvas lets Text exist, and the asset layer hands out empty
 * sprites/textures, so nothing here measures how anything looks.
 *
 * On the SYNTHETIC data set: what the UI builds and frees is a property
 * of the venues, not of which stellars a scenario has, and Port
 * Amberline (an outfitter that greets a fresh pilot with no offers) is
 * the landing the walk below needs.
 */
describe('display world UI lifecycle', () => {
    beforeAll(() => installHeadlessPixi());

    /** How many textures PIXI is holding process-wide. */
    const cachedTextures = () => Object.keys(PIXI.utils.TextureCache).length;

    /** Lets in-flight async builds (data reads, universe loads) finish. */
    async function settle(turns = 40) {
        for (let i = 0; i < turns; i++) {
            await new Promise(resolve => setTimeout(resolve, 0));
        }
    }

    /** Spins the event loop until `ready` holds (or the spec gives up). */
    async function waitFor(ready: () => boolean, what: string) {
        for (let i = 0; i < 2000 && !ready(); i++) {
            await new Promise(resolve => setTimeout(resolve, 0));
        }
        expect(ready()).withContext(what).toBe(true);
    }

    /** Every display object under `root`, depth first. */
    function descendants(root: PIXI.Container): PIXI.DisplayObject[] {
        const out: PIXI.DisplayObject[] = [];
        const walk = (node: PIXI.DisplayObject) => {
            out.push(node);
            for (const child of (node as PIXI.Container).children ?? []) {
                walk(child);
            }
        };
        for (const child of root.children) {
            walk(child);
        }
        return out;
    }

    /**
     * The real game data behind an asset layer that never touches a canvas
     * or the network: PICT/cicn/ppat requests get empty sprites/textures
     * (PIXI.Texture.EMPTY is a shared singleton and is never destroyed by
     * a Sprite's default destroy), and the cursor's spritesheet has no
     * frames, so `Texture.from(url)` — which would try to load an image —
     * is never reached.
     */
    async function assets() {
        const gameData = await getSyntheticGameData();
        const displayAssets = {
            data: {
                ...gameData.data,
                SpriteSheetFrames: { get: async () => ({ frames: {} }) },
                Sound: { get: async () => undefined },
            },
            spriteFromPict: () => new PIXI.Sprite(),
            spriteFromPictAsync: async () => new PIXI.Sprite(),
            textureFromPict: () => PIXI.Texture.EMPTY,
            textureFromPictAsync: async () => PIXI.Texture.EMPTY,
            textureFromCicn: async () => PIXI.Texture.EMPTY,
            textureFromPpat: async () => PIXI.Texture.EMPTY,
        } as unknown as DisplayAssetDataInterface;
        return { gameData, displayAssets };
    }

    /**
     * A display world with everything the UI plugins read, and the two
     * containers they add themselves to (the UI `Stage` and the in-world
     * `Space`), but no renderer: the status bar only keeps the renderer
     * for a target it never gets, and the cursor only asks it to hide the
     * OS pointer.
     */
    async function displayWorld() {
        const { gameData, displayAssets } = await assets();
        const world = new World();
        world.resources.set(SimulationGameDataResource, gameData);
        world.resources.set(DisplayAssetDataResource, displayAssets);
        world.resources.set(ControlsSubject, new Subject<ControlEvent>());
        world.resources.set(SystemIdResource, (await gameData.ids).System[0]);
        // Every transit here enters the first system (Thessaly Reach,
        // nova:128), which StarmapPlugin marks discovered: in a store of
        // this world's own, so nothing reaches the client's record other
        // spec files read.
        world.resources.set(DiscoveryStoreResource, new DiscoveryStore());
        world.resources.set(PixiAppResource, {
            renderer: { events: { cursorStyles: {} } }, view: {},
        } as unknown as PIXI.Application);
        world.resources.set(Stage, new PIXI.Container());
        world.resources.set(Space, new PIXI.Container());
        world.resources.set(ScreenSize, { x: 1920, y: 1080 });
        world.resources.set(DisplayScaleResource, { ui: 1, global: 1 });
        world.resources.set(CameraFocus, { x: 0, y: 0 });
        await world.addPlugin(TimePlugin);
        return world;
    }

    describe('spaceports (review #39)', () => {
        const controls = () => new Subject<ControlEvent>();

        /**
         * The spaceport plugin alone, over a system of `planetIds`, with
         * the overlay openers it hands each spaceport stubbed out.
         */
        async function spaceportWorld(planetIds: string[]) {
            const world = await displayWorld();
            world.resources.set(ControlsSubject, controls());
            world.resources.set(OpenStarmapResource, async () => []);
            world.resources.set(OpenPlayerInfoResource, async () => undefined);
            for (const id of planetIds) {
                world.entities.set(`planet ${id}`,
                    new Entity().addComponent(PlanetComponent, { id }));
            }
            await world.addPlugin(SpaceportPlugin);
            return world;
        }

        const spaceportsOn = (world: World) =>
            world.resources.get(Stage)!.children
                .filter(child => child.name === 'Spaceport').length;

        /** A pilot with enough aboard for the landing bookkeeping. */
        function pilot(shipId: string) {
            return new Entity('pilot')
                .addComponent(ShipComponent, { id: shipId })
                .addComponent(CreditsComponent, { credits: 10_000 })
                .addComponent(OutfitsStateComponent, new Map())
                .addComponent(CargoComponent, new Map())
                .addComponent(ControlBitsComponent, new Set<number>())
                .addComponent(ActiveRanksComponent, new Set<string>())
                .addComponent(MissionsComponent, new Map())
                .addComponent(GameDateComponent,
                    { day: 1, month: 1, year: 1177 });
        }

        it('builds nothing at system entry, one spaceport on the first '
            + 'landing, and frees it with the world', async () => {
                const gameData = await getSyntheticGameData();
                // Stock's five-stellar systems (Sol, Aldebaran, Aurora,
                // K-003) are the worst case; the scenario's stellars cover
                // at least that count, and what matters is that none is
                // built for free.
                const ids = await gameData.ids;
                const planets = Object.values(SYNTHETIC.planets);
                expect(planets.length).toBeGreaterThanOrEqual(5);
                const shipId = ids.Ship[0];
                await MissionUniverse.shared(gameData).load();

                const before = cachedTextures();
                const world = await spaceportWorld(planets);
                world.step();
                await settle();
                // Entering the system built no venue at all: not one
                // Text canvas, not one spaceport frame on the stage.
                expect(spaceportsOn(world)).toBe(0);
                expect(cachedTextures()).toBe(before);

                // Landing at one stellar (the uninhabited moon, named
                // rather than taken by position in the id list) builds
                // ITS spaceport and nobody else's.
                const landedAt = SYNTHETIC.planets.moon;
                let left = 0;
                world.events.get(LeaveSpaceportEvent).subscribe(() => left++);
                world.emit(OpenSpaceportEvent,
                    { planetId: landedAt, ship: pilot(shipId) });
                world.step();
                expect(spaceportsOn(world)).toBe(1);
                const spaceport = world.resources.get(Stage)!.children
                    .find(child => child.name === 'Spaceport')!;
                expect(cachedTextures()).toBeGreaterThan(before);
                const builtForOne = cachedTextures() - before;

                // The landing sequence (mission bookkeeping, the landing
                // popups) has to run out before the spaceport's own keys
                // mean anything; then Leave hands the ship back.
                await settle(100);
                const keys = world.resources.get(ControlsSubject)!;
                await waitFor(() => {
                    keys.next({ action: 'depart', state: 'start' });
                    world.step();
                    return left > 0 && MenuControls.focused === undefined;
                }, 'the spaceport let the pilot leave');

                // A second landing at the same stellar reuses it; landing
                // elsewhere builds a second one.
                world.emit(OpenSpaceportEvent,
                    { planetId: landedAt, ship: pilot(shipId) });
                world.step();
                expect(spaceportsOn(world)).toBe(1);
                await settle(100);
                await waitFor(() => {
                    keys.next({ action: 'depart', state: 'start' });
                    world.step();
                    return left > 1 && MenuControls.focused === undefined;
                }, 'the spaceport let the pilot leave again');
                world.emit(OpenSpaceportEvent,
                    { planetId: SYNTHETIC.planets.vaelGate, ship: pilot(shipId) });
                world.step();
                expect(spaceportsOn(world)).toBe(2);
                expect(cachedTextures() - before)
                    .toBeGreaterThanOrEqual(2 * builtForOne);
                await settle(100);
                await waitFor(() => {
                    keys.next({ action: 'depart', state: 'start' });
                    world.step();
                    return left > 2 && MenuControls.focused === undefined;
                }, 'the second spaceport let the pilot leave');

                // The transit destroys both, canvases and all.
                await world.removePlugin(SpaceportPlugin);
                expect(spaceport.destroyed).toBe(true);
                expect(spaceportsOn(world)).toBe(0);
                expect(cachedTextures()).toBe(before);
            });

        it('loops a Flags2 0x0010 stellar\'s sound for the whole visit, '
            + 'venues included, and until the Leave; plays any other\'s on '
            + 'the main screen only', async () => {
                const gameData = await getSyntheticGameData();
                await MissionUniverse.shared(gameData).load();
                const SOUND = 'test:ambient';
                for (const loopSpaceportSound of [true, false]) {
                    const planetId = SYNTHETIC.planets.moon;
                    const world = await spaceportWorld([planetId]);
                    world.entities.get(`planet ${planetId}`)!.components
                        .set(PlanetDataComponent, {
                            ...await gameData.data.Planet.get(planetId),
                            spaceportSound: SOUND, loopSpaceportSound,
                        });
                    // `looping`: a loop is held, or (no Flags2 0x0010) the
                    // repeating one-shot is wanted; `starts` counts loop
                    // starts and one-shot plays.
                    let looping = false;
                    let starts = 0;
                    world.events.get(UiSoundEvent).subscribe(({ data }) => {
                        if (data.id === SOUND) {
                            const oneShot = !data.loop && !data.stop;
                            starts += oneShot || (data.loop && !looping)
                                ? 1 : 0;
                            looping = !data.stop;
                        }
                    });
                    const keys = world.resources.get(ControlsSubject)!;
                    let left = 0;
                    world.events.get(LeaveSpaceportEvent)
                        .subscribe(() => left++);
                    world.step();
                    expect(looping).withContext('in flight').toBeFalse();

                    world.emit(OpenSpaceportEvent, {
                        planetId, ship: pilot((await gameData.ids).Ship[0]),
                    });
                    world.step();
                    const spaceport = world.entities
                        .get(`planet ${planetId}`)!.components
                        .get(SpaceportComponent)!;
                    await waitFor(() => spaceport.onMainScreen, 'landed');
                    world.step();
                    expect(looping).withContext('landed').toBeTrue();

                    // A dialog or venue takes the keyboard off it.
                    const over = new MenuControls(keys);
                    over.bind();
                    world.step();
                    world.step();
                    expect(looping).withContext('under a venue')
                        .toBe(loopSpaceportSound);
                    over.unbind();
                    world.step();
                    expect(looping).toBeTrue();
                    expect(starts).toBe(loopSpaceportSound ? 1 : 2);

                    await waitFor(() => {
                        keys.next({ action: 'depart', state: 'start' });
                        world.step();
                        return left > 0;
                    }, 'the Leave');
                    world.step();
                    world.step();
                    expect(looping).withContext('left').toBeFalse();
                    await world.removePlugin(SpaceportPlugin);
                }
            });

        it('ignores a landing at a stellar the world does not have',
            async () => {
                const gameData = await getSyntheticGameData();
                const ids = await gameData.ids;
                const world = await spaceportWorld(ids.Planet.slice(0, 2));
                world.emit(OpenSpaceportEvent,
                    { planetId: 'nova:99999', ship: pilot(ids.Ship[0]) });
                world.step();
                expect(spaceportsOn(world)).toBe(0);
                await world.removePlugin(SpaceportPlugin);
            });

        /**
         * Lands a fresh pilot at `planetId` in a world of its own, and
         * returns before a single turn of the event loop: the spaceport
         * is mid-landing (its build and the mission bookkeeping in
         * flight) until the caller settles.
         */
        async function land(gameData: Awaited<ReturnType<
            typeof getSyntheticGameData>>, planetId: string) {
            const world = await spaceportWorld([planetId]);
            const keys = world.resources.get(ControlsSubject)!;
            let left = 0;
            world.events.get(LeaveSpaceportEvent).subscribe(() => left++);
            world.emit(OpenSpaceportEvent,
                { planetId, ship: pilot((await gameData.ids).Ship[0]) });
            world.step();
            const spaceport = world.entities.get(`planet ${planetId}`)!
                .components.get(SpaceportComponent)!;
            return { world, spaceport, keys, left: () => left };
        }

        /**
         * The stellars with an outfitter, in data order. Some of them
         * may greet a fresh pilot with mission offers (stock Earth's
         * intro missions do), which sit on the spaceport as popups until answered
         * and keep it off its main screen; `onOffers` gets those, and the
         * first landing that reaches its main screen ends the walk.
         */
        async function walkOutfitterStellars(
            onMainScreen: (landing: Awaited<ReturnType<typeof land>>)
                => Promise<void>,
            onOffers: (landing: Awaited<ReturnType<typeof land>>)
                => Promise<void>,
            press?: (keys: Subject<ControlEvent>) => void) {
            const gameData = await getSyntheticGameData();
            await MissionUniverse.shared(gameData).load();
            for (const planetId of (await gameData.ids).Planet) {
                if (!(await gameData.data.Planet.get(planetId))
                    .flags.hasOutfitter) {
                    continue;
                }
                const landing = await land(gameData, planetId);
                press?.(landing.keys);
                await settle(100);
                expect(MenuControls.focused)
                    .withContext(`docked at ${planetId}`).toBeDefined();
                if (!landing.spaceport.onMainScreen) {
                    await onOffers(landing);
                    continue;
                }
                await onMainScreen(landing);
                return;
            }
            fail('no outfitter stellar makes a fresh pilot no offers');
        }

        /** The transit: nothing the visit bound may survive it. */
        async function tearDown(landing: Awaited<ReturnType<typeof land>>) {
            await landing.world.removePlugin(SpaceportPlugin);
            expect(MenuControls.focused).toBeUndefined();
            expect(landing.spaceport.container.destroyed).toBe(true);
            // Including after every continuation has run on: a venue's
            // caller re-binds the spaceport's keys once the venue
            // resolves, which used to put the dead spaceport back on the
            // stack a microtask after it was destroyed.
            await settle(100);
            expect(MenuControls.focused).toBeUndefined();
            // And a teardown is not a departure: no relaunch, no
            // "Departed" checkpoint.
            expect(landing.left()).toBe(0);
        }

        it('gives the keyboard back when torn down mid-visit, venue and '
            + 'all, without departing (finding 2)', async () => {
                // The landings that stall on offers are torn down WITH THE
                // OFFER UP; the one that reaches its main screen is torn
                // down with a VENUE up.
                await walkOutfitterStellars(async landing => {
                    const { spaceport, keys } = landing;
                    // Into the outfitter: its keys go over the spaceport's.
                    keys.next({ action: 'outfitter', state: 'start' });
                    await waitFor(() => !spaceport.onMainScreen
                        && MenuControls.focused !== undefined,
                        'the outfitter took the keyboard');
                    // The venue-entry offers (none for this pilot) hold
                    // the keyboard first; let them resolve so it is the
                    // OUTFITTER that is up when the world dies.
                    await settle(100);
                    expect(spaceport.onMainScreen).toBe(false);
                    expect(MenuControls.focused).toBeDefined();
                    await tearDown(landing);
                }, tearDown);
            });

        it('owns the keyboard from the moment of landing, with the venue '
            + 'keys standing down until the stellar is in (finding 4)',
            async () => {
                // A venue key pressed in the gap before the spaceport's
                // build resolves must neither fall through to the
                // in-flight handlers nor open a venue the stellar may not
                // have; pressed again once the spaceport is up, it opens.
                await walkOutfitterStellars(async landing => {
                    const { spaceport, keys } = landing;
                    expect(spaceport.onMainScreen)
                        .withContext('the early press opened nothing')
                        .toBe(true);
                    keys.next({ action: 'outfitter', state: 'start' });
                    await waitFor(() => !spaceport.onMainScreen
                        && MenuControls.focused !== undefined,
                        'the outfitter opened once the stellar was in');
                    await tearDown(landing);
                }, tearDown, keys => {
                    // Synchronously after the landing: the spaceport
                    // already holds the keyboard...
                    expect(MenuControls.focused)
                        .withContext('bound before the build resolved')
                        .toBeDefined();
                    // ...and swallows the venue key.
                    keys.next({ action: 'outfitter', state: 'start' });
                });
            });
    });

    describe('dismissal at teardown (finding 2)', () => {
        it('closes a hail channel still open when its world dies, and one '
            + 'still rendering', async () => {
                const context = {
                    variant: 'ship' as const, heading: 'Pirate Viper',
                    image: null, body: 'Channel open.',
                };
                // Open, bound, then torn down.
                let world = await displayWorld();
                await world.addPlugin(HailDialogPlugin);
                let dialog = world.resources.get(HailDialogResource)!;
                let shown = dialog.show(context);
                await waitFor(() => MenuControls.focused !== undefined,
                    'the hail dialog took the keyboard');
                await world.removePlugin(HailDialogPlugin);
                expect(MenuControls.focused).toBeUndefined();
                expect(dialog.container.destroyed).toBe(true);
                // The caller unwinds, as it does on Close Channel.
                await shown;
                expect(MenuControls.focused).toBeUndefined();

                // Torn down while the frame art is still loading: show()
                // binds only after it has rendered, so the dialog must
                // neither take the keyboard afterwards nor draw into its
                // destroyed container.
                world = await displayWorld();
                await world.addPlugin(HailDialogPlugin);
                dialog = world.resources.get(HailDialogResource)!;
                shown = dialog.show(context);
                await world.removePlugin(HailDialogPlugin);
                await settle();
                expect(MenuControls.focused).toBeUndefined();
                await shown;
                expect(MenuControls.focused).toBeUndefined();
            });

        it('takes down an offer popup still up when its world dies, '
            + 'without answering it', async () => {
                const world = await displayWorld();
                await world.addPlugin(MissionShipDonePlugin);
                const popup = world.resources.get(ShipDonePopupResource)!;
                let answered = false;
                void popup.show('The derelict is yours.', { accept: 'Okay' })
                    .then(() => { answered = true; });
                expect(MenuControls.focused).toBeDefined();
                await world.removePlugin(MissionShipDonePlugin);
                expect(MenuControls.focused).toBeUndefined();
                expect(popup.container.destroyed).toBe(true);
                // A notice's answer is the player's; a teardown gives none.
                await settle();
                expect(answered).toBe(false);
                expect(MenuControls.focused).toBeUndefined();
            });
    });

    describe('in-flight dialogs are centred on the whole viewport', () => {
        /** The in-flight dialogs, and how to reach each one's container. */
        const dialogs: [string, Plugin, (world: World) => PIXI.Container][] = [
            ['ship offer', ShipMissionOfferPlugin,
                w => w.resources.get(ShipOfferPopupResource)!.container],
            ['ship-done text', MissionShipDonePlugin,
                w => w.resources.get(ShipDonePopupResource)!.container],
            ['hail', HailDialogPlugin,
                w => w.resources.get(HailDialogResource)!.container],
            ['mission info', MissionInfoPlugin,
                w => w.resources.get(MissionInfoResource)!.container],
            ['player info', PlayerInfoPlugin,
                w => w.resources.get(PlayerInfoResource)!.container],
            ['starmap', StarmapPlugin,
                w => w.resources.get(StarmapResource)!.container],
        ];

        /**
         * A display world built the way the client builds one: ScreenSize
         * still holds ScreenSizePlugin's CSS-pixel seed while the UI
         * plugins build, and the scale-corrected size arrives afterwards
         * as a ResizeEvent (system_entry → applyDisplayScale).
         */
        async function seededWorld(css: { x: number, y: number }) {
            const world = await displayWorld();
            world.resources.set(ScreenSize, { ...css });
            world.resources.set(WorldScreenSize, { ...css });
            world.resources.set(CentredUiResource, new Set());
            world.addSystem(ResizeSystem);
            world.addSystem(CentreUiSystem);
            for (const [, plugin] of dialogs) {
                await world.addPlugin(plugin);
            }
            return world;
        }

        function resize(world: World, ui: { x: number, y: number }) {
            world.emit(ResizeEvent, { ...ui, worldX: ui.x, worldY: ui.y });
            world.step();
        }

        function expectAllAt(world: World, x: number, y: number,
            when: string) {
            for (const [name, , container] of dialogs) {
                const { position } = container(world);
                expect({ x: position.x, y: position.y })
                    .withContext(`${name} ${when}`).toEqual({ x, y });
            }
        }

        it('follow the first scale-corrected size, not the build-time '
            + 'CSS seed (the boarding mission text sat bottom-right)',
            async () => {
                // Matthew's report: a 2000x1125 window. At UI scale 1.5 the
                // UI-logical viewport is 1333.3x750; the dialogs used to
                // stay at the seed's (1000, 563) UI units, i.e. (1500, 844)
                // on screen — against the status bar.
                const world = await seededWorld({ x: 2000, y: 1125 });
                resize(world, { x: 2000 / 1.5, y: 1125 / 1.5 });
                expectAllAt(world, 667, 375, 'after the first resize');
            });

        it('re-centre when the window resizes, open or not', async () => {
            const world = await seededWorld({ x: 1920, y: 1080 });
            resize(world, { x: 1920, y: 1080 });
            // The original's 1920x1080 captures: every dialog about x 960
            // (the whole screen's centre, not the space view's ~863).
            expectAllAt(world, 960, 540, 'at 1920x1080');

            const popup = world.resources.get(ShipDonePopupResource)!;
            void popup.show('The fighting is still raging outside the '
                + 'door.', { accept: 'Okay' });
            resize(world, { x: 1024, y: 701 });
            // Rounded to a whole pixel (screenCentre): 701 / 2 = 350.5.
            expectAllAt(world, 512, 351, 'after shrinking to 1024x701');
            expect(popup.container.visible).toBe(true);
            popup.dismiss();
        });

        it('stop being centred once their plugin is removed', async () => {
            const world = await seededWorld({ x: 1920, y: 1080 });
            const centred = world.resources.get(CentredUiResource)!;
            expect(centred.size).toBe(dialogs.length);
            for (const [, plugin] of [...dialogs].reverse()) {
                await world.removePlugin(plugin);
            }
            expect(centred.size).toBe(0);
            // A resize after teardown touches no destroyed container.
            expect(() => resize(world, { x: 800, y: 600 })).not.toThrow();
        });
    });

    describe('plugin teardown (review #40)', () => {
        /**
         * The UI plugins that build PIXI objects in build() and used to only
         * detach them in remove(), in display_plugin.ts's build order...
         */
        const uiPlugins = [
            StatusBarPlugin, StatusMessagePlugin, TargetCornersPlugin,
            PlanetCornersPlugin, StarmapPlugin, PlayerInfoPlugin,
            MissionInfoPlugin, ShipMissionOfferPlugin, MissionShipDonePlugin,
            HailDialogPlugin, SpaceportPlugin, BoardingDisplayPlugin,
            GateMapPlugin, CursorPlugin,
        ];
        /** ...and in its remove order. */
        const removeOrder = [
            CursorPlugin, GateMapPlugin, BoardingDisplayPlugin,
            SpaceportPlugin, HailDialogPlugin, MissionShipDonePlugin,
            ShipMissionOfferPlugin, MissionInfoPlugin, PlayerInfoPlugin,
            StarmapPlugin, PlanetCornersPlugin, TargetCornersPlugin,
            StatusBarPlugin, StatusMessagePlugin,
        ];

        /** One system transit's worth of display world: build, then tear
         * down. Returns what was on the stage and in space in between. */
        async function transit() {
            const world = await displayWorld();
            for (const plugin of uiPlugins) {
                await world.addPlugin(plugin);
            }
            await settle();
            const built = [
                ...descendants(world.resources.get(Stage)!),
                ...descendants(world.resources.get(Space)!),
            ];
            for (const plugin of removeOrder) {
                await world.removePlugin(plugin);
            }
            await settle();
            return built;
        }

        it('destroys every object the UI plugins built, so N transits '
            + 'leave PIXI\'s texture cache where it started', async () => {
                const gameData = await getSyntheticGameData();
                // Warm the shared caches (the mission universe, the
                // parsed systems the starmap reads) so the measured
                // transits are not racing their own first data reads.
                await MissionUniverse.shared(gameData).load();
                await transit();

                const before = cachedTextures();
                const transits = 3;
                for (let i = 0; i < transits; i++) {
                    const built = await transit();
                    // Sanity: this really is the UI. Texts are the leak
                    // that mattered, so there had better be plenty.
                    const texts = built.filter(o => o instanceof PIXI.Text);
                    expect(texts.length).withContext('texts built')
                        .toBeGreaterThan(50);
                    const survivors = built.filter(o => !o.destroyed);
                    expect(survivors.length)
                        .withContext('objects not destroyed after '
                            + `transit ${i}: ` + survivors.slice(0, 10)
                                .map(o => `${o.constructor.name}`
                                    + `(${o.name ?? ''})`).join(', '))
                        .toBe(0);
                }
                // Before the fix this grew by every Text the dialogs,
                // maps, status bar and popups had built — per transit.
                expect(cachedTextures() - before)
                    .withContext(`textures leaked over ${transits} transits`)
                    .toBe(0);
            });
    });
});
