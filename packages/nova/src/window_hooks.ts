/**
 * The handles the client hangs on `window` for the browser console and
 * the headless/visual-comparison harnesses (puppeteer drives them by
 * name, so they are part of the test surface, not just conveniences).
 *
 * Typed here, once, so the code that installs them needs no cast. Every
 * one is optional: nothing sets them before the plug-in or session that
 * owns them has built, and none exists at all in workers, on the server,
 * or in the node specs (which is why each installer guards
 * `typeof window`).
 */
import type { Entity } from 'nova_ecs/entity';
import type { Serializer } from 'nova_ecs/plugins/serializer_plugin';
import type { World } from 'nova_ecs/world';
import type * as PIXI from 'pixi.js';
import type { AutopilotClient } from './autopilot.js';
import type { ClientState } from './client/client_state.js';
import type { FleetLedger } from './client/fleet_ledger.js';
import type { LandedUiPrefetch } from './client/landed_ui_prefetch.js';
import type { LostTransferWatch } from './client/lost_transfer.js';
import type { PerfTelemetry } from './client/perf_telemetry.js';
import type { NextHopPrefetch } from './client/next_hop_prefetch.js';
import type { SimulationControl } from './client/frame_pump.js';
import type { DisplayAssetData } from './client/gamedata/display_asset_data.js';
import type { SimulationGameData } from './client/gamedata/simulation_game_data.js';
import type { CommunicatorClient } from './communication/communicator_client.js';
import type { MultiRoom } from './communication/multi_room_communicator.js';
import type { DEBUG_FLAGS } from './debug_flags.js';
import type { ScaleLayout } from './display/display_scale.js';
import type { EscortPanelRow } from './display/escort_panel.js';
import type { GambleDialog } from './spaceport/gamble.js';
import type { IntroScreen } from './title/intro_screen.js';
import type { HailDialog } from './spaceport/hail_dialog.js';
import type { MissionBoard } from './spaceport/mission_board.js';
import type { OfferPopup } from './spaceport/offer_popup.js';
import type { GateMap } from './spaceport/gate_map.js';
import type { Starmap } from './spaceport/starmap.js';
import type { DiscoveryHooks, MiniMapHooks } from './display/starmap_plugin.js';
import type { JumpVisual } from './display/jump_fade_plugin.js';
import type { GpuParticleSystem } from './display/gpu_particles.js';
import type { ModelLibrary } from './display/models/model_library.js';
import type { SmoothRotationScheduler } from './display/smooth_rotation.js';
import type { ControlEvent } from './nova_plugin/core/index.js';
import type { DisplaySettings, FateSetting } from './title/client_prefs.js';
import type { Enhancements } from './enhancements.js';
import type { TitleMusic } from './title/title_music.js';
import type { TitleScreen } from './title/title_screen.js';

/**
 * The live display settings hung on `window.novaSettings`, e.g.
 * `novaSettings.jumpVisual = 'fade'`. The plug-in that owns a setting
 * defines its property (with a getter/setter) when it builds. A new live
 * setting is declared here and only here, so the console surface grows
 * in one place.
 */
export interface LiveSettings {
    /** How a hyperspace jump is drawn (jump_fade_plugin). */
    jumpVisual?: JumpVisual;
    /** The NovaJS Enhancements toggles (enhancements.ts, browser.ts):
     * reads every live value; assigning a partial record overrides them
     * for this session only. */
    enhancements?: Partial<Enhancements>;
    /** Whether the status bar shows its debug buttons
     * (display/debug_buttons_setting.ts): reads the live value;
     * assigning a boolean overrides it for this session only, and
     * `undefined` drops the override. */
    debugButtons?: boolean;
    /** The starfield's stars per megapixel
     * (display/star_density_setting.ts): reads the live value; assigning
     * a number overrides it for this session only (clamped to 10-150),
     * and `undefined` drops the override. */
    starDensity?: number;
    /** The debug "All chances 100%" (spaceport/debug_odds_setting.ts):
     * reads the live value; assigning a boolean overrides it for this
     * session only, and `undefined` drops the override. */
    allChances?: boolean;
    /** The debug "Fate" (spaceport/debug_odds_setting.ts): 'random',
     * 'first' or 'second', for this session only; `undefined` drops it. */
    fate?: FateSetting;
}

declare global {
    interface Window {
        // ── Page-lifetime services (browser.ts) ────────────────────────
        /** The PIXI application. */
        app?: PIXI.Application;
        /** The PIXI namespace, for console poking. */
        PIXI?: typeof PIXI;
        simulationGameData?: SimulationGameData;
        displayAssetData?: DisplayAssetData;
        communicator?: CommunicatorClient;
        multiRoom?: MultiRoom;
        /** The current display-scale layout (display/display_scale.ts). */
        novaScaleLayout?: () => ScaleLayout;
        /** The display-scale preferences, live. */
        /** Smooth ship rotation's in-between cache
         * (display/smooth_rotation.ts): progress and memory, and the
         * scheduler itself for the harnesses. */
        novaModels?: () => ModelLibrary | undefined;
        novaSmoothRotation?: {
            stats(): ReturnType<SmoothRotationScheduler['stats']> | undefined;
            scheduler(): SmoothRotationScheduler | undefined;
        };
        novaDisplayScale?: {
            get(): DisplaySettings,
            set(next: Partial<DisplaySettings>): DisplaySettings,
        };
        /** Debug switches (debug_flags.ts): e.g. `debugFlags.tradeOverride`. */
        debugFlags?: typeof DEBUG_FLAGS;
        /** Debug control over simulation stepping (client/frame_pump.ts). */
        novaSim?: SimulationControl;
        /** Which room each system entry joined (client/room_keys.ts). */
        novaRoomKeys?: import('./client/room_keys.js').RoomKeys;
        /** Where the client is (client/client_state.ts), for the console
         * and the harnesses: `novaClientState().kind`. */
        novaClientState?: () => ClientState;

        // ── The title (title/title_flow.ts) ────────────────────────────
        novaTitle?: TitleScreen;
        novaTitleMusic?: TitleMusic;
        /** A new pilot's intro sequence while it plays (title/
         * intro_screen.ts): `novaIntro.skip()` ends it. */
        novaIntro?: IntroScreen;

        // ── A game session (client/game_session.ts) ────────────────────
        /** The outer NovaPlugin bookkeeping world. */
        world?: World;
        novaAutopilot?: AutopilotClient;
        /** Inject control events directly, bypassing the keyboard. */
        novaControls?: { send(events: ControlEvent[]): void };
        /** Hire escorts onto the player through the bar's spawn path. */
        novaSpawnEscorts?: (shipIds: string[]) => Promise<void>;
        novaEscortRosters?: () => ReturnType<FleetLedger['summary']>;
        /** The watch for the player's ship leaving the world with no
         * event (client/lost_transfer.ts): `novaLostTransfers.missingShip`. */
        novaLostTransfers?: LostTransferWatch;
        /** The escort command panel, `e` (escort_panel_plugin). */
        novaEscortPanel?: {
            readonly open: boolean;
            readonly selectedRow: number;
            /** Original (30 fps) frames since it opened or a row was last
             * selected; it closes itself at 250. */
            readonly framesOpen: number;
            rows(): EscortPanelRow[];
        };
        /** The background landed-UI warm-up (client/landed_ui_prefetch.ts):
         * `await novaLandedUiPrefetch.idle` waits for the current run. */
        novaLandedUiPrefetch?: LandedUiPrefetch;
        /** The performance telemetry (client/perf_telemetry.ts):
         * `novaPerfTelemetry.lastSample`, `await novaPerfTelemetry.flush()`. */
        novaPerfTelemetry?: PerfTelemetry;
        /** The one-jump-ahead warm-up (client/next_hop_prefetch.ts):
         * `await novaNextHopPrefetch.idle` waits for the current run;
         * `.disabled = true` turns it (and the worker seed) off. */
        novaNextHopPrefetch?: NextHopPrefetch;
        novaEscortAudit?: (expected?: string[]) =>
            ReturnType<FleetLedger['audit']>;
        /** Console-callable save / reset (client/player_save.ts). */
        novaSaveNow?: () => void;
        novaResetSave?: () => void;

        // ── The live system (client/system_entry.ts) ───────────────────
        /** The current display world. */
        displayWorld?: World;
        /** The simulation worker. */
        simulationWorker?: Worker;
        /** The simulation serializer (the harness's handle on the synced
         * component singletons). */
        novaSimSerializer?: Serializer;
        /** The player's ship entity (player_ship_plugin, shipyard, ...). */
        myShip?: Entity;

        // ── Display plug-ins ───────────────────────────────────────────
        /** Live display settings (see LiveSettings). */
        novaSettings?: LiveSettings;
        /** The comm dialog (hail_dialog_plugin). */
        novaHailDialog?: HailDialog;
        /** The galaxy map (starmap_plugin). */
        novaStarmap?: Starmap;
        /** The hypergate map (gate_map_plugin). */
        novaGateMap?: GateMap;
        /** The discovery record levers (starmap_plugin). */
        novaDiscovery?: DiscoveryHooks;
        /** The `h` hyperspace minimap (starmap_plugin). */
        novaMiniMap?: MiniMapHooks;
        /** The most recent mission offer popups (offer_popup). */
        novaOfferPopups?: OfferPopup[];
        /** The Mission BBS (or bar board) last opened (mission_board). */
        novaMissionBoard?: MissionBoard;
        /** The bar's racing dialog last opened (gamble). */
        novaGambleDialog?: GambleDialog;
        /** Live particle budget counters (particles_plugin). */
        novaParticleStats?: () => ReturnType<GpuParticleSystem['stats']>;
    }
}
