/**
 * The browser entry point: WIRING ONLY.
 *
 * Constructs the page-lifetime services (the PIXI app, the game data,
 * the socket channel and its rooms, the display scale), builds the
 * client runtime (client/runtime.ts) around the client state machine
 * (client/client_state.ts), installs the console handles, and hands
 * off: to the title flow (title/title_flow.ts) on a bare load, or
 * straight into a game session (client/game_session.ts) on a deep link.
 *
 * Everything that used to be game logic here now lives under client/:
 *   client_state.ts   where the player is, as one value, and the named
 *                     transitions between the states
 *   system_entry.ts   entering a system (world + worker + room + fleet)
 *   transit.ts        jumps, gates, wormholes, and the recoveries
 *   docking.ts        spaceport / hypergate docks and lift-offs
 *   frame_pump.ts     the per-frame simulation round trip
 *   player_save.ts    saves and pilot-history checkpoints
 *   player_start.ts   the player ship at session start
 *   fleet_ledger.ts   the escort rosters and the fleet flushes
 *   game_session.ts   startGame / teardownGame and the input wiring
 */
import { sound as pixiSoundLibrary } from "@pixi/sound";
import { isLeft } from "fp-ts/lib/Either.js";
import { World } from "nova_ecs/world";
import * as PIXI from "pixi.js";
import { Subject } from "rxjs";
import { CapsLockTracker } from "./client/caps_lock.js";
import { ClientStateSlot } from "./client/client_state.js";
import { engineNotice } from "./client/engine_notice.js";
import { askedEngine, EngineSwitch, engineUnfit, loadEngine } from "./client/engine_switch.js";
import { FleetLedger } from "./client/fleet_ledger.js";
import { simulationControl } from "./client/frame_pump.js";
import {
    installEscapeKeyLock, installFullscreenShortcut,
} from "./client/fullscreen.js";
import { startGame } from "./client/game_session.js";
import type { PlayerStartOptions } from "./client/player_start.js";
import { DisplayAssetData } from "./client/gamedata/display_asset_data.js";
import { SimulationGameData } from "./client/gamedata/simulation_game_data.js";
import { isMuted } from "./client/mute.js";
import { PlayerPersistence } from "./client/player_save.js";
import { currentPilotStore } from "./client/pilot_store.js";
import { installBrowserPilotStore } from "./client/pilot_store_browser.js";
import { ClientRuntime } from "./client/runtime.js";
import { watchTransitWait } from "./client/server_wait.js";
import {
    SERVER_WAIT_FRAME, SERVER_WAIT_PICTS, showServerWait,
} from "./client/server_wait_notice.js";
import { SessionTransitions } from "./client/session_transitions.js";
import { makeSimulationWorker } from "./client/system_entry.js";
import { installVersionCheck } from "./client/version_reload.js";
import { CommunicatorClient } from "./communication/communicator_client.js";
import { MultiRoom } from "./communication/multi_room_communicator.js";
import { SocketChannelClient } from "./communication/socket_channel_client.js";
import { defaultWireSendPolicy } from "./communication/wire_send_policy.js";
import { defaultByo, defaultPerfStats, readClientConfig } from "./common/client_config.js";
import { BUILD_VERSION } from "./common/generated_build_version.js";
import { DEBUG_FLAGS } from "./debug_flags.js";
import {
    applyRendererScale, clampScale, computeScaleLayout, describeDisplayScale,
    refreshTextResolution, ScalableView, ScaleInputs,
    setDefaultTextResolution, stepScale,
} from "./display/display_scale.js";
import {
    DisplayScaleResource, ResizeEvent,
} from "./display/screen_size_plugin.js";
import { installMaxBlend } from "./display/max_blend.js";
import { installNoLigatures } from "./display/no_ligatures.js";
import {
    debugButtonsShown, overrideDebugButtonsShown,
} from "./display/debug_buttons_setting.js";
import {
    allChancesPass, fateSetting, FateSetting, overrideAllChances, overrideFate,
} from "./spaceport/debug_odds_setting.js";
import {
    overrideStarDensity, starDensityPerMp,
} from "./display/star_density_setting.js";
import { disablePixiAccessibility } from "./display/pixi_accessibility.js";
import { Stage } from "./display/stage_resource.js";
import { showStatusMessage } from "./display/status_message_plugin.js";
import { ControlEvent, Controls, SavedControls } from './nova_plugin/core/index.js';
import { loadDiscoveryStacks } from "./nova_plugin/player/index.js";
import { GateDestinationResolver } from "./nova_plugin/travel/index.js";
import {
    DisplaySettings, loadDisplaySettings, mergeControls, saveDisplaySettings,
} from "./title/client_prefs.js";
import {
    applyActivePilot, loadPilotControls, loadPilotSettings, setPilotScenario,
} from "./title/pilot_registry.js";
import {
    currentEnhancements, Enhancements, overrideEnhancements,
    setEnhancementsSource,
} from "./enhancements.js";
import { runTitle } from "./title/title_flow.js";
import { loadButtonLabels } from "./spaceport/button_labels.js";
import { liveSystem } from "./client/client_state.js";
import { installModelLibrary, sharedModelLibrary } from "./display/models/model_library.js";
import { sharedSmoothRotationScheduler } from "./display/smooth_rotation.js";
import "./window_hooks.js";
import { startLocalRelay } from "./client/byo/local_relay.js";
import { showDataNotice } from "./client/byo/data_notice.js";
import { unregisterServiceWorkers } from "./client/byo/service_worker_cleanup.js";
import { RoomKeys } from "./client/room_keys.js";


// Pilots are kept per scenario (title/pilot_registry.ts): the mounted
// folder's scenario, or none (the server's data). Before anything reads a
// pilot.
setPilotScenario(window.novaBoot?.local?.scenarioId);

const simulationGameData = new SimulationGameData();
const gateDestinationResolver = new GateDestinationResolver(simulationGameData);
const displayAssetData = new DisplayAssetData(simulationGameData.ids);
// The buttons' captions (STR# 150, a plug-in's override included), read
// now so every dialog built later is captioned from the data at once
// (spaceport/button_labels.ts).
void loadButtonLabels(displayAssetData);
window.simulationGameData = simulationGameData;
// Exploring one copy of a stacked system explores them all (discovery.ts
// systemStacks): the pilot's record reads through the galaxy's stacks.
// Read after the preload, off the title's critical path. (Main-thread
// cache only: a system entry's worker seed takes just the ids it lists.)
void simulationGameData.loaded.then(() =>
    loadDiscoveryStacks(simulationGameData)).catch(e =>
    console.warn('Failed to read the stacked systems:', e));
window.displayAssetData = displayAssetData;
window.PIXI = PIXI;
// Playing on the player's own folder, every texture must be fetched by THIS
// page: PIXI's default loads images in blob-URL workers, whose requests the
// service worker cannot tell apart from another tab's (docs/byo_data.md).
if (window.novaBoot?.local) {
    PIXI.Assets.setPreferences({ preferWorkers: false });
}
// Debug switches (see debug_flags.ts): e.g. `debugFlags.tradeOverride`.
window.debugFlags = DEBUG_FLAGS;

// ── Display scaling ────────────────────────────────────────────────────
// The whole story is in display/display_scale.ts. In short: the GLOBAL
// scale rides on the renderer's RESOLUTION (a crisp zoom rather than an
// upsampled one), the UI scale is a transform on the UI layers only, and
// text is rasterized at devicePixelRatio x global x ui so glyphs land one
// texel per physical pixel at any combination. Both scales default to 1,
// which reproduces the pre-setting rendering exactly.
let displaySettings = loadDisplaySettings();

function currentScaleInputs(): ScaleInputs {
    return {
        devicePixelRatio: window.devicePixelRatio || 1,
        cssWidth: window.innerWidth,
        cssHeight: window.innerHeight,
        globalScale: displaySettings.globalScale,
        uiScale: displaySettings.uiScale,
    };
}

let scaleLayout = computeScaleLayout(currentScaleInputs());
window.novaScaleLayout = () => scaleLayout;

PIXI.settings.RESOLUTION = scaleLayout.resolution;
PIXI.settings.SCALE_MODE = PIXI.SCALE_MODES.LINEAR;
setDefaultTextResolution(scaleLayout.textResolution);
// The original's bitmap fonts have no "fi"/"fl" ligatures; ours must not
// either (display/no_ligatures.ts). Before any text is drawn.
installNoLigatures();

// TODO: Using WebGL 1 (instead of 2) seems to make the game smoother, but
// this will likely change in the future.
//PIXI.settings.PREFER_ENV = PIXI.ENV.WEBGL2;
// Tab is a game key; PIXI's AccessibilityManager would turn the first Tab
// into a transparent overlay that eats clicks until the mouse moves
// (display/pixi_accessibility.ts). Before the renderer exists.
disablePixiAccessibility();
const app = new PIXI.Application({
    width: scaleLayout.worldWidth,
    height: scaleLayout.worldHeight,
    autoDensity: true
});
// The star map's nebulae combine with Show Borders by a per-channel max
// (display/max_blend.ts, spaceport/starmap_nebulae.ts).
if (!installMaxBlend(app.renderer)) {
    console.warn('No MAX blend equation: nebulae draw over Show Borders.');
}

// 3D models from the plug-ins, where there are any (display/models).
installModelLibrary(app.renderer, displayAssetData).catch(e =>
    console.warn('No 3D models:', e));

window.app = app;
document.body.appendChild(app.view as any);

/**
 * The title screen's own UI layer: the title art, the About popup and the
 * rollback panel. The display world's UI lives in its `Stage` container
 * (see stage_resource.ts); the title has no display world, so it gets a
 * container of its own to carry the same UI scale.
 *
 * Added to `app.stage` first, so a game world's `DisplayRoot` draws over
 * it. It is empty whenever the game is running.
 */
const titleUiLayer = new PIXI.Container();
titleUiLayer.name = 'TitleUiLayer';
app.stage.addChild(titleUiLayer);

/**
 * Things that have to re-lay-out when the window resizes or a scale
 * changes: the title's letterboxing, the About box's centring. The game's
 * own layers are driven by ResizeEvent instead.
 */
const displayScaleListeners = new Set<() => void>();
/** Registers one; returns the unregister. */
const onDisplayScale = (listener: () => void) => {
    displayScaleListeners.add(listener);
    return () => { displayScaleListeners.delete(listener); };
};

// ── The client state machine and its runtime ───────────────────────────
const state = new ClientStateSlot();
window.novaClientState = () => state.state;
const fleet = new FleetLedger();
const saves = new PlayerPersistence(state, fleet, simulationGameData);

/**
 * Recomputes the layout from the window + the current preferences and
 * pushes it everywhere: the renderer, the UI layers' transforms, every
 * live `PIXI.Text`, and the display world's size resources.
 *
 * Called on window resize, on a page-zoom-driven devicePixelRatio change,
 * and whenever the player moves either scale.
 */
function applyDisplayScale(target?: World): void {
    // `target` is for the one caller that runs BEFORE the state machine
    // has been moved to the world it just built (the system entry):
    // everyone else means the live display world.
    const scaled = target ?? liveSystem(state.state)?.world;
    scaleLayout = computeScaleLayout(currentScaleInputs());
    applyRendererScale(
        app.renderer as unknown as ScalableView, scaleLayout);
    setDefaultTextResolution(scaleLayout.textResolution);
    refreshTextResolution(app.stage, scaleLayout.textResolution);
    titleUiLayer.scale.set(scaleLayout.uiScale);
    scaled?.resources.get(Stage)?.scale.set(scaleLayout.uiScale);
    const scaleResource = scaled?.resources.get(DisplayScaleResource);
    if (scaleResource) {
        scaleResource.ui = scaleLayout.uiScale;
        scaleResource.global = displaySettings.globalScale;
    }
    scaled?.emit(ResizeEvent, {
        x: scaleLayout.uiWidth, y: scaleLayout.uiHeight,
        worldX: scaleLayout.worldWidth, worldY: scaleLayout.worldHeight,
    });
    for (const listener of displayScaleListeners) {
        try {
            listener();
        } catch (e) {
            console.warn('Display scale listener failed:', e);
        }
    }
}

/** The live display-scale preferences (read by the preferences UI). */
function getDisplaySettings(): DisplaySettings {
    return { ...displaySettings };
}

/**
 * Sets and persists the display scales, applying them immediately. The
 * settings are machine-local (localStorage, never the pilot save), so
 * nothing here touches the simulation or the netcode.
 */
function setDisplaySettings(next: Partial<DisplaySettings>): DisplaySettings {
    displaySettings = {
        uiScale: clampScale(next.uiScale ?? displaySettings.uiScale),
        globalScale: clampScale(next.globalScale ?? displaySettings.globalScale),
    };
    saveDisplaySettings(displaySettings);
    applyDisplayScale();
    return { ...displaySettings };
}
window.novaDisplayScale = { get: getDisplaySettings, set: setDisplaySettings };
// Smooth ship rotation (display/smooth_rotation.ts): `novaSmoothRotation
// .stats()` shows how far the in-betweens are and what they cost.
window.novaSmoothRotation = {
    stats: () => sharedSmoothRotationScheduler()?.stats(),
    scheduler: () => sharedSmoothRotationScheduler(),
};

// 3D models (display/models): `novaModels()?.stats()` shows which are loaded
// and what their pictures take up.
window.novaModels = sharedModelLibrary;

// The NovaJS Enhancements toggles (enhancements.ts) read the ACTIVE
// pilot's settings; the registry clears their cache on every write, so a
// Preferences OK or a pilot switch applies at once. Console / harness:
// `novaSettings.enhancements` reads them all, and assigning a partial
// record overrides them for this session only (never persisted).
setEnhancementsSource(() => loadPilotSettings());
Object.defineProperty((window.novaSettings ??= {}), 'enhancements', {
    get: (): Enhancements => currentEnhancements(),
    set: (next: Partial<Enhancements>) => overrideEnhancements(next ?? {}),
    configurable: true,
});
// "Show debug buttons" (display/debug_buttons_setting.ts), saved per
// browser from Preferences > Display. Console / harness:
// `novaSettings.debugButtons = true` shows the status bar's debug buttons
// for this session only (never persisted); `= undefined` drops that.
Object.defineProperty(window.novaSettings, 'debugButtons', {
    get: (): boolean => debugButtonsShown(),
    set: (next: boolean | undefined) => overrideDebugButtonsShown(
        next === undefined ? undefined : Boolean(next)),
    configurable: true,
});
// The debug odds (spaceport/debug_odds_setting.ts), saved per browser
// from Preferences > Display. Console / harness:
// `novaSettings.allChances = true` passes every shop, hire and
// mission-offer roll, and `novaSettings.fate = 'first' | 'second' |
// 'random'` steers R(a b) and alternative missions, for this session only
// (never persisted); `= undefined` drops either override.
Object.defineProperty(window.novaSettings, 'allChances', {
    get: (): boolean => allChancesPass(),
    set: (next: boolean | undefined) => overrideAllChances(
        next === undefined ? undefined : Boolean(next)),
    configurable: true,
});
Object.defineProperty(window.novaSettings, 'fate', {
    get: (): FateSetting => fateSetting(),
    set: (next: FateSetting | undefined) => overrideFate(
        next === 'first' || next === 'second' || next === 'random'
            ? next : undefined),
    configurable: true,
});
// "Star density" (display/star_density_setting.ts), stars per megapixel,
// saved per browser from Preferences > Display. Console / harness:
// `novaSettings.starDensity = 100` sets it for this session only (never
// persisted, clamped to the slider's 10-150); `= undefined` drops that.
Object.defineProperty(window.novaSettings, 'starDensity', {
    get: (): number => starDensityPerMp(),
    set: (next: number | undefined) => overrideStarDensity(
        next === undefined ? undefined : Number(next)),
    configurable: true,
});

/**
 * The in-flight scale hotkeys ('[' / ']' for the UI, '-' / '=' for
 * everything, '\' to reset), so the scale can be tuned while looking at
 * the thing being scaled instead of from the title screen.
 *
 * Client-local like `fullscreen`: the actions exist in controls.ts only
 * so they can be bound and rebound, and the simulation has no handler for
 * them. Returns true when the event was a scale action.
 */
function applyScaleControl(event: ControlEvent): boolean {
    if (event.state !== 'start') {
        return false;
    }
    let next: Partial<DisplaySettings>;
    switch (event.action) {
        case 'uiScaleUp':
            next = { uiScale: stepScale(displaySettings.uiScale, 1) };
            break;
        case 'uiScaleDown':
            next = { uiScale: stepScale(displaySettings.uiScale, -1) };
            break;
        case 'globalScaleUp':
            next = { globalScale: stepScale(displaySettings.globalScale, 1) };
            break;
        case 'globalScaleDown':
            next = { globalScale: stepScale(displaySettings.globalScale, -1) };
            break;
        case 'resetScale':
            next = { uiScale: 1, globalScale: 1 };
            break;
        default:
            return false;
    }
    const applied = setDisplaySettings(next);
    const world = liveSystem(state.state)?.world;
    if (world) {
        showStatusMessage(world, describeDisplayScale(applied));
    }
    return true;
}

// Page zoom does not fire `resize` reliably on its own, but it always
// moves devicePixelRatio -- a media query pinned to the CURRENT ratio
// stops matching the moment it changes. One-shot listeners, re-armed each
// time, since the query itself has to be rebuilt around the new ratio.
function watchDevicePixelRatio(): void {
    const query = window.matchMedia?.(
        `(resolution: ${window.devicePixelRatio}dppx)`);
    if (!query) {
        return;
    }
    const onChange = () => {
        query.removeEventListener('change', onChange);
        applyDisplayScale();
        watchDevicePixelRatio();
    };
    query.addEventListener('change', onChange);
}

// The canvas is created before any display world exists (applyDisplayScale
// reads the state), so the first layout pass and the resize/zoom watchers
// are armed here.
applyDisplayScale();
watchDevicePixelRatio();
window.addEventListener('resize', () => applyDisplayScale());

// ── The socket, the rooms, the version handshake ───────────────────────
// Every peer in a room must be running the same build of NovaJS --
// nothing in the netcode reconciles two builds, so a stale bundle
// desyncs on contact. `installVersionCheck` runs the `/version` preflight
// (non-blocking; see its doc), and the callback it returns reacts to the
// server refusing this socket outright, which is the actual enforcement.
// Both routes end in at most ONE automatic reload.
const { onVersionMismatch, onAdmitted } = installVersionCheck(BUILD_VERSION);
// The wire send policy (strict in development, recover in production) is
// the SERVER's: it announced it in this page (common/client_config.ts),
// so `npm run start:prod` switches both ends. A page without one (an
// older server, a static host) falls back to this bundle's own NODE_ENV.
const clientConfig = readClientConfig(document);
const wireSendPolicy = clientConfig?.wireSendPolicy ?? defaultWireSendPolicy();
console.log(`wire send policy: ${wireSendPolicy} `
    + `(${clientConfig ? 'announced by the server' : 'this bundle\'s default'})`);
// Performance stats are the server's call too: a production server has
// no route for them, and says so here, so even a development bundle it
// serves never samples (client/game_session.ts) or offers the preference.
const perfStats = clientConfig?.perfStats ?? defaultPerfStats();
// So are the bring-your-own-files features (docs/byo_data.md "The byo
// flag"): off, as on novajs.net, this page started without the boot bundle
// (index.html), and a service worker an earlier flag-on build left on this
// origin is unregistered so it stops controlling the site's pages.
if (!(clientConfig?.byo ?? defaultByo())) {
    void unregisterServiceWorkers();
}
// No server (the installed app opened offline, or `?localRelay`): the
// page runs the relay itself (client/byo/local_relay.ts, docs/byo_data.md).
const channel = window.novaBoot?.offline
    ? startLocalRelay()
    : new SocketChannelClient({
        buildVersion: BUILD_VERSION,
        onVersionMismatch,
        sendPolicy: wireSendPolicy,
    });
// `connected` flips true on the first message the server sends, which it
// only sends to a client it has ADMITTED -- and it only admits matching
// builds. So this is positive proof the versions agree, and it resets the
// one-automatic-reload guard without depending on the `/version` route.
channel.connected.subscribe(connected => {
    if (connected) {
        onAdmitted();
    }
});
const communicator = new CommunicatorClient(channel);
window.communicator = communicator;
const multiRoom = new MultiRoom(communicator);
window.multiRoom = multiRoom;

const capsLock = new CapsLockTracker();
capsLock.install(window, document);

/** `?engine=rust` or `?engine=both` (docs/rust_engine.md). */
function engineAskedFor(): Pick<ClientRuntime, 'engine'> {
    const kind = askedEngine(new URLSearchParams(window.location.search));
    return kind === undefined ? {} : {
        engine: new EngineSwitch(kind, {
            unfit: () => engineUnfit({
                ownFiles: Boolean(window.novaBoot?.local || window.novaBoot?.offline),
                projectileEntities: DEBUG_FLAGS.projectileEntities,
            }),
            load: loadEngine,
            view: engineNotice(),
            store: currentPilotStore,
            makeWorker: makeSimulationWorker,
            showLine: (world, text) => {
                if (liveSystem(state.state)?.world === world) {
                    showStatusMessage(world, text);
                }
            },
        }),
    };
}

const runtime: ClientRuntime = {
    app, gameData: simulationGameData, displayAssetData, communicator,
    multiRoom, gateDestinations: gateDestinationResolver,
    controlsSubject: new Subject<ControlEvent>(),
    transitions: new SessionTransitions(),
    state, fleet, saves, capsLock,
    perfStats,
    applyDisplayScale,
    autopilot: undefined,
    // Which room each system entry joins: a room running other game
    // files is not this player's (client/room_keys.ts, docs/byo_data.md).
    roomKeys: new RoomKeys(simulationGameData.getDataDeclaration(), showDataNotice,
        undefined, () => window.novaBoot?.local?.mount.contents),
    ...engineAskedFor(),
};
window.novaSim = simulationControl;
// Harness handle: which room each system entry joined (room_keys.ts).
window.novaRoomKeys = runtime.roomKeys;

// The touch controls hide under the spaceport UI: the `nova-docked` body
// class follows the state machine — on while docked at a spaceport, off
// the moment the player hits Depart (the launch is one frame away), off
// through every transit and at the title.
state.subscribe(next => {
    document.body.classList.toggle('nova-docked',
        next.kind === 'landed' && next.launching === undefined);
});

/** Loads pictures ahead of their use. One that fails is tried again later. */
const loadPicts = (ids: readonly string[]) => {
    for (const id of ids) {
        displayAssetData.prefetchPict(id).catch(() => { });
    }
};
/** Puts "Waiting for the server…" up, over whatever is on the stage. */
const showWaitingForServer = (leave: (() => void) | undefined) => {
    const shown = showServerWait({
        displayAssets: displayAssetData, stage: app.stage, keys: document,
        layout: () => ({
            width: scaleLayout.uiWidth, height: scaleLayout.uiHeight,
            scale: scaleLayout.uiScale,
        }),
        onDisplayScale,
    }, leave);
    // They come from the server that is being waited for. A picture that
    // fails stays broken for the rest of the page, in every box that shows
    // it, unless the prefetch takes it out of the cache again.
    loadPicts(SERVER_WAIT_PICTS);
    return shown;
};
watchTransitWait(state, communicator.connected, showWaitingForServer);

// ── Controls ───────────────────────────────────────────────────────────
let controls: Controls | undefined;

/**
 * Decodes the served controls.json with the active pilot's rebindings
 * layered over it. Throws if the result is not a valid control map.
 */
function buildControls(baseControlsJson: Record<string, unknown>): Controls {
    const merged = mergeControls(baseControlsJson, loadPilotControls());
    const decoded = SavedControls.pipe(Controls).decode(merged);
    if (isLeft(decoded)) {
        console.error(decoded.left);
        throw new Error("Failed to parse controls");
    }
    return decoded.right;
}

/**
 * Re-reads the active pilot's bindings into the live `controls` map.
 *
 * The key handler reads this map on every event, so a rebinding applies
 * immediately — no reload, and no need to leave and re-enter the game.
 * Called at game entry, after the Preferences dialog commits, and
 * whenever the active pilot changes.
 */
async function applyControls(): Promise<void> {
    try {
        const controlsJson =
            await simulationGameData.getSettings?.('controls.json');
        if (controlsJson) {
            controls = buildControls(controlsJson as Record<string, unknown>);
        }
    } catch (e) {
        console.warn('Failed to apply control bindings:', e);
    }
}

/**
 * Enters the game with the active pilot's bindings loaded. `options` come
 * from the title (Load Anyway on the missing-content notice, #131).
 * `fromTitle`: there is a title to go back to while the entry waits for the
 * server. A deep link has none, and is only told what it waits for.
 */
async function enterGame(options?: PlayerStartOptions, fromTitle = false):
    Promise<() => Promise<void>> {
    // Before there is anything to wait for (showWaitingForServer).
    loadPicts(SERVER_WAIT_FRAME);
    const controlsJson = await simulationGameData.getSettings?.('controls.json');
    if (!controlsJson) {
        throw new Error("Expected controls settings to exist");
    }
    // Layer the ACTIVE PILOT's "Set Prefs" rebindings (stored in the pilot
    // registry; the served controls.json is read-only) over the defaults
    // before decoding.
    controls = buildControls(controlsJson as Record<string, unknown>);
    return startGame(runtime, {
        controls: () => controls,
        applyScaleControl,
        globalScale: () => displaySettings.globalScale,
        serverWait: { show: showWaitingForServer, canLeave: fromTitle },
    }, options);
}

// `?mute` silences everything played through the pixi sound layer
// (UI beeps, weapons, ambient) in addition to the title music gated
// in the title flow — one switch for preview panels and automated loads.
if (isMuted()) {
    pixiSoundLibrary.volumeAll = 0;
}

// A bare load shows the title screen first. A deep-link that names a
// ship / system / chär (used by tests, the visual-compare harness, and
// shareable URLs), or an explicit ?enter, skips straight into the game.
const entryQuery = new URLSearchParams(window.location.search);
const autoEnter = ['enter', 'ship', 'system', 'char']
    .some(param => entryQuery.has(param));

/**
 * The rest of page start, after the pilot store is open: every pilot's
 * save, history and discovery record is read from it, so nothing below
 * may run before it has loaded (and, on the first load after the move,
 * copied the pilots out of localStorage) — client/pilot_store.ts.
 */
async function startPage(): Promise<void> {
    await installBrowserPilotStore();

    // Point the save layer at the active pilot BEFORE anything reads a save.
    // On first run this migrates the legacy single slot into the registry as
    // the first pilot, keeping its save exactly where it already is.
    applyActivePilot();

    // Fullscreen (Option+Return / Alt+Enter) answers on every screen, the
    // title included, so the bindings are read now rather than at game entry.
    installFullscreenShortcut(document, () => controls);
    // ...and in fullscreen, Escape reaches the game (Chromium's Keyboard Lock;
    // a held Escape still leaves fullscreen there): client/fullscreen.ts.
    installEscapeKeyLock();
    void applyControls();

    if (autoEnter) {
        enterGame().catch((e) => {
            console.error('Failed to start game:', e);
        });
    } else {
        runTitle(runtime, {
            titleUiLayer,
            uiSize: () => ({ width: scaleLayout.uiWidth, height: scaleLayout.uiHeight }),
            onDisplayScale,
            startGame: options => enterGame(options, true),
            applyControls,
            displayScale: { get: getDisplaySettings, set: setDisplaySettings },
        }).catch((e) => {
            console.error('Title screen failed; entering game directly.', e);
            void enterGame();
        });
    }
}

void startPage();
