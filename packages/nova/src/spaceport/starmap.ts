// The starmap dialog (nova:8509): the Menu that owns a SystemGraph
// (system_graph.ts) of the player's galaxy, the properties panel beside it
// (starmap_properties.ts), the button row and the keyboard controls, and
// hands the plotted route back to the plugin when the player presses Done.
import { NebulaData } from "novadatainterface/nebula_data";
import { GameDate } from "novadatainterface/player_start_data";
import { SystemData } from "novadatainterface/system_data";
import * as PIXI from 'pixi.js';
import { Observable } from "rxjs";
import { DisplayAssetDataInterface } from "../client/gamedata/display_asset_data.js";
import { SimulationGameDataInterface } from "../client/gamedata/simulation_game_data.js";
import {
    ControlEvent, systemHasInhabitedStellar, systemIsInhabited,
    systemRefusesLanding,
} from '../nova_plugin/core/index.js';
import {
    DISCOVERY_ENTERED, DISCOVERY_LANDED, DiscoveryLevel, Dominated, Missions,
} from "../nova_plugin/player/index.js";
import { MissionMapMark } from "../nova_plugin/missions/index.js";
import { ActiveRanks } from "../nova_plugin/ncb/index.js";
import {
    LegalRecordsState, recordIn, statusGovtOf,
} from "../nova_plugin/reputation/index.js";
import { OutfitsState } from "../nova_plugin/ship/index.js";
import {
    StellarBribes, stellarClearanceWith,
} from "../nova_plugin/travel/index.js";
import { Button } from "./button.js";
import { ButtonLabel, ButtonLabelIndex } from "./button_labels.js";
import { FindDialog } from "./find_dialog.js";
import { Menu } from "./menu.js";
import { MenuControls } from "./menu_controls.js";
import { MissionUniverse } from "./mission_universe.js";
import {
    formatMapDate, JumpArrival, reconcileRouteState, RouteState,
} from "./route.js";
import {
    MISSION_MARK_ACTIVE_CICN, MISSION_MARK_VIEWED_CICN, MissionMarkTextures,
    orangeMarksBeside,
} from "./starmap_marks.js";
import {
    DATE_FONT, DATE_RIGHT_X, HAZARDS_VALUE_X, HAZARDS_Y, PORTS_LABEL_X,
    PORTS_VALUE_X, PORTS_Y, PROP_LABEL_FONT, PROP_VALUE_FONT,
    renderPropertyLines, systemProperties,
} from "./starmap_properties.js";
import {
    DEFAULT_ZOOM,
} from "./starmap_viewport.js";
import { MapRefusal } from "./starmap_draw.js";
import { SystemGraph, SystemGraphOptions } from "./system_graph.js";
import { ZoomButton } from "./starmap_zoom_button.js";
import { visibleNebulae } from "./starmap_nebulae.js";
import { TerritoryOwner } from "./starmap_borders.js";
import { loadEachOrSkip } from "./skip_failed_loads.js";

/**
 * Client-side persistence for the map's route state, owned by the plugin so
 * pinned waypoints and the single-jump pick survive world rebuilds (system
 * transits). Never simulation state: only the effective route (a plain
 * string[] of adjacent hops) reaches the sim, through the same
 * SetJumpRouteEvent -> setPlayerJumpRoute input-record path a plain route
 * always used.
 */
export interface RouteStateStore {
    state: RouteState;
    /**
     * The hyperspace jump that brought the player into this system, not yet
     * applied to `state`: the next reconcile (the full map's open or the
     * `h` minimap's build) drops the pins it reached and clears this. Set
     * by the plugin when the player's ship departs (FinishJumpEvent), and
     * cleared by the next display world if that is not the jump's
     * destination (a jump that failed and recovered to its origin).
     */
    arrival?: JumpArrival;
}

/**
 * The player-side inputs of the landing-clearance rule (stellar_clearance.ts,
 * assembled by stellarClearanceWith) that the map's RED dot reads: the same
 * components the landing gate and the hail dialog read, taken from the
 * landing's working copy while docked (starmap_plugin's playerComponent).
 */
export interface MapClearancePlayer {
    records?: LegalRecordsState;
    shipData?: { contribute?: string };
    outfits?: OutfitsState;
    bribes?: StellarBribes;
    ranks?: ActiveRanks;
    missions?: Missions;
    /** The stellars the player has dominated (DominatedComponent). */
    dominated?: Dominated;
    /** The simulation clock, which bribe expiries are stamped on. */
    now: number;
}

/**
 * The systems the star map draws ORANGE or RED: the explored ones whose
 * every settled port would refuse `player` landing (landable.ts
 * systemRefusesLanding), judged by the SAME clearance assembly the landing
 * gate uses (stellarClearanceWith), each port against the player's record
 * in ITS system — so a neighbour is coloured from afar, as Kit Map Wanted
 * was (reference "Map dot colours, wave 23"). Each maps to the sign of
 * that record (starmap_draw.ts MapRefusal): 'clean' (0 or above, orange)
 * or 'negative' (red), the record read as the sim reads it (recordIn: an
 * absent entry is the status govt's InitialRec). Reference "Map dot
 * colours, wave 24". The gövt Require travel permit is left out: a port
 * that refuses only for a missing permit leaves the dot blue (MEASURED,
 * "Map dot colours, wave 27"), so only the MinStatus / record test colours
 * it. A ränk 0x0200 of the owner un-colours the port it opens: MEASURED
 * ("Map dot colours, wave 28": Kit Map Picky's MinStatus-100 port, orange
 * #ff6300 for a clean pilot, turned #0000ff once offer 958 gave ränk 204
 * Flags 0x0200, and the port then took him). The bribe,
 * mission-destination and domination overrides still un-colour a port they
 * open (GUESS: unmeasured).
 */
export function refusingSystems(systems: readonly SystemData[],
    universe: Pick<MissionUniverse, 'getPlanet' | 'getGovt'
        | 'getSystemInfo' | 'getRank' | 'sameStellar'>,
    player: MapClearancePlayer, explored: (systemId: string) => boolean,
    outfitContribute: (outfitId: string) => string | undefined):
    Map<string, MapRefusal> {
    const lookups = {
        govt: (id: string) => universe.getGovt(id),
        systemGovt: (id: string) => universe.getSystemInfo(id)?.govt,
        outfitContribute,
        rank: (id: string) => universe.getRank(id),
    };
    const refusing = new Map<string, MapRefusal>();
    for (const system of systems) {
        if (!explored(system.id)) {
            continue;
        }
        const refuses = systemRefusesLanding(system.planets,
            id => universe.getPlanet(id),
            planetId => !stellarClearanceWith({
                planetData: universe.getPlanet(planetId)!,
                lookups, records: player.records, shipData: player.shipData,
                outfits: player.outfits, bribes: player.bribes,
                ranks: player.ranks, missions: player.missions,
                dominated: player.dominated,
                sameStellar: (a, b) => universe.sameStellar(a, b),
                planetId, systemId: system.id, now: player.now,
                // A missing travel permit refuses the landing ("Landing
                // request denied.") but leaves the dot BLUE (measured,
                // reference "Map dot colours, wave 27": gövt 298 Kit
                // Permit Owner, Require 0x1, its Kit Map Permit #0000ff).
                ignoreTravelPermit: true,
            }).cleared);
        if (refuses) {
            const record = recordIn(player.records ?? new Map(), system.id,
                universe.getGovt(statusGovtOf(
                    universe.getSystemInfo(system.id)?.govt)));
            refusing.set(system.id, record < 0 ? 'negative' : 'clean');
        }
    }
    return refusing;
}

/** The two questions a player's map asks to colour each dot
 * (starmap_draw.ts systemDotColor): is it inhabited, and does it refuse
 * the player. */
export type MapDotRule =
    Required<Pick<SystemGraphOptions, 'isSystemInhabited' | 'systemRefusal'>>;

/**
 * The dot-colour rule every map of the player's galaxy draws with — the
 * star map, the `h` minimap and the hypergate map alike (the original's
 * gate map draws "an ordinary map dot", reference "Gate map, wave 27"):
 * blue / grey by landable.ts systemIsInhabited over `getPlanet`, orange /
 * red where `refusing` ({@link refusingSystems}) says every port refuses.
 */
export function mapDotRule(
    getPlanet: Parameters<typeof systemIsInhabited>[1],
    refusing: ReadonlyMap<string, MapRefusal>): MapDotRule {
    return {
        isSystemInhabited: system =>
            systemIsInhabited(system.planets, getPlanet),
        systemRefusal: system => refusing.get(system.id),
    };
}

/** Extra per-open context for the starmap (see OpenStarmapResource). */
export interface OpenStarmapOptions {
    /**
     * Destination marks of the mission being viewed in the Mission BBS,
     * shown in green while this map is open.
     */
    viewedMarks?: MissionMapMark[];
    /**
     * The green marks are an ACTIVE mission's (the `i` dialog's
     * selection): their systems are drawn green instead of orange
     * (orangeMarksBeside). False for a Mission BBS listing.
     */
    viewedAreActive?: boolean;
    /**
     * Overrides the plugin's active-mission marks (orange) for this open.
     * Landed screens must pass these: the docked entity — and with it the
     * Missions component — is out of the display world, so the plugin's own
     * lookup comes up empty while a menu has the ship.
     */
    missionMarks?: MissionMapMark[];
    /**
     * The player's calendar date for the gray readout, when the caller has
     * it handy (landed screens; the entity is out of the display world
     * while docked, so the plugin can't always read it itself).
     */
    date?: GameDate;
    /**
     * The player's control bits, for NCB system visibility. Landed screens
     * pass the docked entity's: like the marks and the date, the bits live
     * on an entity that is out of the display world while docked, and a
     * map filtered against the plugin's empty fallback hid every
     * bXXX-gated system and resurrected every !bXXX stacked duplicate
     * (review finding #29). Omitted, the plugin's own lookup is used.
     */
    playerBits?: ReadonlySet<number>;
    /** The player's legal records, for the Legal Status line — passed by
     * landed screens for the same reason as `playerBits`. */
    legalRecords?: LegalRecordsState;
    /**
     * The system the player is in when it is not the one this map's
     * display world is: a landed `Mxxx` / `Nxxx` moves the player AT ONCE
     * while he stays docked, and the map opened from the spaceport then
     * reads "Current System: <the destination>" (MEASURED, reference "M /
     * N without Q while landed (ncbops)"). The map centres, marks and
     * routes from it for this open.
     */
    currentSystemId?: string;
}

// Layout (container-centered like every menu): the nova:8509 dialog frame
// holds the 456x419 map pane at (-290,-248); the properties column sits to
// its right (starmap_properties.ts) and the button row below it, matching
// map_open_over_spaceport.png.
const MAP_POS = { x: -290, y: -248 };
// Measured against map_single_jump_route.png at 1920x1080: the reference
// row's red button core spans y=773..783 (center 778); at BUTTON_Y=220 ours
// sat at center 771 with the dialog frame edges exactly aligned, so the row
// moves 7px down.
const BUTTON_Y = 227;

/**
 * The button row: each button's left edge (Button position) and middle
 * width, dialog-centred. Fitted to map_single_jump_route.png by aligning
 * the rendered caps' left and right edges with the capture's (red cores
 * x 677..792, 828..929 for the greyed Clear Route, 954..1038, 1149..1233);
 * the previous row had every button 4-9 px too narrow and Find/Done 2-6 px
 * off. The zoom buttons are round (starmap_zoom_button.ts): discs centred
 * at x 1080 and 1110.
 */
export const STARMAP_BUTTONS = {
    borders: { x: -289, width: 104 },
    clear: { x: -145, width: 94 },
    find: { x: -12, width: 73 },
    zoomOut: { x: 107, width: 0 },
    zoomIn: { x: 137, width: 0 },
    done: { x: 183, width: 73 },
} as const;

export class Starmap extends Menu<string[] /* route list of systems */> {
    private systemGraph?: SystemGraph;
    private allSystems?: SystemData[];
    /** Every nëbu, drawn under the full map (starmap_nebulae.ts). */
    private nebulae: NebulaData[] = [];
    private graphBitsKey?: string;
    // The original game's mission-mark icons (cicn 15000 orange active /
    // 15001 green BBS-viewed), loaded once in build() and handed to each
    // SystemGraph so the marks render as the real art.
    private missionMarkTextures?: MissionMarkTextures;
    private universe: MissionUniverse;
    private findDialog: FindDialog;
    private buttons: {
        borders: Button, clear: Button, find: Button,
        zoomOut: Button, zoomIn: Button, done: Button,
    };
    private bordersShown = false;
    /** Set by the plugin for the current open (BBS-viewed mission marks,
     * a landed caller's date). */
    openOptions: OpenStarmapOptions = {};

    // The properties readouts.
    private propContainer = new PIXI.Container();
    /** The system the properties column describes (see showProperties). */
    private propertiesSystemId?: string;
    private portsLabel = new PIXI.Text('Ports:', PROP_LABEL_FONT);
    private portsValue = new PIXI.Text('', PROP_VALUE_FONT);
    private hazardsLabel = new PIXI.Text('Navigation Hazards:',
        PROP_LABEL_FONT);
    private hazardsValue = new PIXI.Text('', PROP_VALUE_FONT);
    private dateText = new PIXI.Text('', DATE_FONT);

    /** The player's system: this world's, or an open's override
     * (OpenStarmapOptions.currentSystemId). */
    private get systemId(): string {
        return this.openOptions?.currentSystemId ?? this.homeSystemId;
    }

    constructor(displayAssets: DisplayAssetDataInterface,
        simulationData: SimulationGameDataInterface,
        private homeSystemId: string, controlEvents: Observable<ControlEvent>,
        /** The player's control bits, for NCB system visibility. */
        private getPlayerBits: () => ReadonlySet<number> = () => new Set(),
        /**
         * The player's active-mission map markers (mission_logic
         * missionMapMarks), refreshed each time the map opens. Optional:
         * omit for a marker-free map.
         */
        private getMissionMarks: () => MissionMapMark[] = () => [],
        /** Persistent route state (see RouteStateStore). */
        private routeStore: RouteStateStore = { state: { pinned: [] } },
        /** How much the player knows about a system (discovery.ts). Gates
         * both what the map draws and how much of the properties column is
         * filled in; see showProperties. */
        private discoveryOf: (systemId: string) => DiscoveryLevel =
            () => DISCOVERY_LANDED,
        /** The player's calendar date (in flight). Landed callers pass it
         * through OpenStarmapOptions instead. */
        private getDate: () => GameDate | undefined = () => undefined,
        /** The player's legal records, for the Legal Status line. */
        private getLegalRecords: () => LegalRecordsState | undefined =
            () => undefined,
        /** The player's landing-clearance inputs, for the red dot.
         * Omitted (undefined), no system is drawn red. */
        private getClearancePlayer: () => MapClearancePlayer | undefined =
            () => undefined) {
        super(displayAssets, simulationData, "nova:8509", controlEvents);
        this.container.name = "StarMap";
        this.universe = MissionUniverse.shared(simulationData);
        const layout = STARMAP_BUTTONS;
        const labelled = (label: ButtonLabelIndex, { x, width }: { x: number,
            width: number }) =>
            new Button(displayAssets, label, width, { x, y: BUTTON_Y });
        this.buttons = {
            borders: labelled(ButtonLabel.ShowBorders, layout.borders),
            clear: labelled(ButtonLabel.ClearRoute, layout.clear),
            find: labelled(ButtonLabel.Find, layout.find),
            zoomOut: new ZoomButton(displayAssets, 'minus',
                { x: layout.zoomOut.x, y: BUTTON_Y }),
            zoomIn: new ZoomButton(displayAssets, 'plus',
                { x: layout.zoomIn.x, y: BUTTON_Y }),
            done: labelled(ButtonLabel.Done, layout.done),
        };
        this.addButtons(this.buttons);

        this.buttons.done.click.subscribe(this.done.bind(this));
        this.buttons.borders.click.subscribe(() => this.toggleBorders());
        this.buttons.clear.click.subscribe(() => {
            this.systemGraph?.clearRoute();
        });
        this.buttons.find.click.subscribe(() => void this.openFind());
        this.buttons.zoomOut.click.subscribe(() => this.zoomOut());
        this.buttons.zoomIn.click.subscribe(() => this.zoomIn());

        this.findDialog = new FindDialog(controlEvents);

        this.controls = new MenuControls(controlEvents, {
            depart: this.done.bind(this),
            map: this.done.bind(this),
            // Tab cycles through possible single-jump routes.
            nextTarget: () => this.systemGraph?.cycleSingleRoute(1),
            // Space re-centers the view on the current system.
            firePrimary: () => this.systemGraph?.center(),
            // Arrow keys pan the map (system_graph.ts panStep: 40 px, or
            // the original's 10 map units with smooth zoom off).
            up: () => this.systemGraph?.panStep(0, 1),
            down: () => this.systemGraph?.panStep(0, -1),
            left: () => this.systemGraph?.panStep(1, 0),
            right: () => this.systemGraph?.panStep(-1, 0),
            // `=` and `-` zoom one step, the - / + buttons' step, and `f`
            // opens Find (reference "Map keys, minimap routes and
            // ctrl-clicks (K4, M2, M3), wave 41"). They ride the actions
            // those keys carry by default (settings/controls.json): the
            // display-scale pair, which a focused menu takes over (the
            // scale never sees a press while the map is up), and the
            // escorts' attack order. `+` is shift+`=` and so zooms in too
            // (the original's shift+= was not separable from a clamp).
            globalScaleUp: () => this.zoomIn(),
            globalScaleDown: () => this.zoomOut(),
            attack: () => void this.openFind(),
        });
    }

    /** One zoom step in: the + button and `=` (system_graph.ts zoomStep:
     * smooth, or the original's next level). */
    private zoomIn() {
        this.systemGraph?.zoomStep(1);
    }

    /** One zoom step out: the - button and `-`. */
    private zoomOut() {
        this.systemGraph?.zoomStep(-1);
    }

    /** Greys the - / + button at the original's last level that way, as
     * the original does (wave 53: "the - button greys out"); smooth zoom
     * keeps both live. */
    private refreshZoomButtons() {
        const graph = this.systemGraph;
        this.buttons.zoomIn.state =
            !graph || graph.canZoomStep(1) ? 'normal' : 'grey';
        this.buttons.zoomOut.state =
            !graph || graph.canZoomStep(-1) ? 'normal' : 'grey';
    }

    override async build() {
        await super.build();
        const systemIds = (await this.simulationData.ids).System;
        // A system that fails to load is left off the map (and logged)
        // rather than keeping the whole map shut (#130).
        this.allSystems = await loadEachOrSkip('Starmap', 'system', systemIds,
            s => this.simulationData.data.System.get(s));
        // Planet/govt/system indices for the properties panel and borders.
        // A failed load must not sink buildPromise (which is built once
        // and awaited by every show()): the universe's load is retryable
        // (#66), and show() re-awaits it, so the map that could not open
        // during an outage opens on a later press.
        try {
            await this.universe.load();
        } catch (e) {
            console.warn('Starmap: mission universe failed to load; '
                + 'will retry when the map is next opened:', e);
        }
        // The original's mission-mark icons. Loaded via the same
        // textureFromCicn path the target-corner icons use; the objects/
        // FilesystemData overlay wins over parsed data if it ever provides
        // these ids.
        const [active, viewed] = await Promise.all([
            this.displayAssets.textureFromCicn(MISSION_MARK_ACTIVE_CICN),
            this.displayAssets.textureFromCicn(MISSION_MARK_VIEWED_CICN),
        ]);
        this.missionMarkTextures = { active, viewed };
        this.nebulae = await this.loadNebulae();
        // The map is built in the background with its display world, and
        // that world can be torn down while the loads above are in
        // flight — an exit to the title, or a jump, within a second of
        // arriving. StarmapPlugin.remove destroys the container then, and
        // drawing into it would throw (addChildAt into an emptied
        // container) as an unhandled rejection of buildPromise.
        if (!this.alive) {
            return;
        }
        this.rebuildGraph(this.getPlayerBits());

        this.propContainer.position.set(0, 0);
        this.container.addChild(this.propContainer);
        this.portsLabel.position.set(PORTS_LABEL_X, PORTS_Y);
        this.portsValue.position.set(PORTS_VALUE_X, PORTS_Y);
        this.hazardsLabel.position.set(PORTS_LABEL_X, HAZARDS_Y);
        this.hazardsValue.position.set(HAZARDS_VALUE_X, HAZARDS_Y);
        this.dateText.anchor.x = 1;
        this.dateText.position.set(DATE_RIGHT_X, HAZARDS_Y);
        this.container.addChild(this.portsLabel, this.portsValue,
            this.hazardsLabel, this.hazardsValue, this.dateText);
        this.container.addChild(this.findDialog.container);
    }

    /**
     * Every nëbu the data defines, for the full map's background. A
     * nebula that fails to load is left off (and logged) like a system;
     * a data source with no nebulae at all (an older server, a spec's
     * stand-in assets) just draws none.
     */
    private async loadNebulae(): Promise<NebulaData[]> {
        const nebulae = this.displayAssets.data?.Nebula;
        const ids = (await this.simulationData.ids).Nebula ?? [];
        if (!nebulae || ids.length === 0) {
            return [];
        }
        return loadEachOrSkip('Starmap', 'nebula', ids,
            id => nebulae.get(id));
    }

    /**
     * The nebulae the player sees right now against `bits` (the full map's
     * rule, starmap_nebulae.ts visibleNebulae) — what a nëbu's OnExplore
     * is run for. Empty until the map has loaded.
     */
    visibleNebulae(bits: ReadonlySet<number>): NebulaData[] {
        if (!this.allSystems) {
            return [];
        }
        return visibleNebulae(this.nebulae, this.allSystems, this.systemId,
            bits, id => this.discoveryOf(id));
    }

    /**
     * What every graph of the player's galaxy is built with — the full
     * map's and the in-flight minimap's alike (see {@link miniMapGraph}):
     * NCB visibility, mission marks, discovery, ports and territory.
     */
    private graphOptions(bits: ReadonlySet<number>,
        missionMarks: MissionMapMark[], viewedMarks: MissionMapMark[],
        refusing: ReadonlyMap<string, MapRefusal> = this.refusingSystems())
        : SystemGraphOptions {
        return {
            playerBits: bits,
            missionMarks,
            viewedMarks,
            missionMarkTextures: this.missionMarkTextures,
            territoryOf: system => this.territoryOf(system),
            ...mapDotRule(id => this.universe.getPlanet(id), refusing),
            hasInhabitedStellar: system => systemHasInhabitedStellar(
                system.planets, id => this.universe.getPlanet(id)),
            discoveryOf: id => this.discoveryOf(id),
        };
    }

    /** {@link refusingSystems} for this map's player, right now. */
    private refusingSystems(): Map<string, MapRefusal> {
        const player = this.getClearancePlayer();
        if (!player || !this.allSystems) {
            return new Map();
        }
        return refusingSystems(this.allSystems, this.universe, {
            ...player,
            // A landed caller's records win over the plugin's, as for the
            // Legal Status line.
            records: this.openOptions.legalRecords ?? player.records,
        }, id => this.discoveryOf(id) >= DISCOVERY_ENTERED,
            id => this.simulationData.data.Outfit.getCached(id)?.contribute);
    }

    /**
     * A fresh minimap-mode graph (SystemGraphOptions.miniMap) of the
     * player's galaxy as it stands right now, sized `size` and zoomed by
     * `zoom`, carrying the
     * persisted route state reconciled against the sim's `route` — or
     * undefined if the map's data could not be loaded. For the `h`
     * hyperspace minimap (mini_map.ts), which shares this map's loaded
     * systems, universe and mark icons rather than loading its own.
     */
    async miniMapGraph(size: { x: number, y: number }, zoom: number,
        route: readonly string[]): Promise<SystemGraph | undefined> {
        await this.buildPromise;
        await this.universe.load();
        if (!this.allSystems || !this.alive) {
            return undefined;
        }
        const graph = new SystemGraph(this.allSystems, this.systemId, {
            ...this.graphOptions(this.getPlayerBits(), this.getMissionMarks(),
                []),
            size,
            miniMap: true,
        });
        this.reconcileRoute(graph, route);
        graph.zoomBy(zoom);
        graph.center();
        return graph;
    }

    /**
     * Brings the persisted pins/single up to date with where the player is
     * now (dropping the pins the jump here reached, once), adopting the
     * sim's `route` if the client state was lost, and shows the result on
     * `graph`.
     */
    private reconcileRoute(graph: SystemGraph, route: readonly string[]) {
        const arrival = this.routeStore.arrival;
        this.routeStore.arrival = undefined;
        this.routeStore.state = reconcileRouteState(this.routeStore.state,
            this.systemId, graph.adjacency, route, graph.samePlace,
            arrival && graph.samePlace(
                arrival.hops[arrival.hops.length - 1] ?? arrival.from,
                this.systemId) ? arrival : undefined);
        graph.setRouteState(this.routeStore.state);
    }

    /** (Re)filters the map against the given control bits. */
    private rebuildGraph(bits: ReadonlySet<number>) {
        if (!this.allSystems) {
            return;
        }
        // The active-mission markers can change independently of the bits
        // (accepting/completing a mission), and the BBS-viewed marks change
        // per open, so they're part of the key.
        const viewedMarks = this.openOptions.viewedMarks ?? [];
        const missionMarks = orangeMarksBeside(
            this.openOptions.missionMarks ?? this.getMissionMarks(),
            viewedMarks, this.openOptions.viewedAreActive ?? false);
        const marksKey = [
            ...missionMarks.map(m => `${m.systemId}:${m.kind}`).sort(),
            '#viewed',
            ...viewedMarks.map(m => m.systemId).sort(),
            this.openOptions.viewedAreActive ? 'active' : 'listing',
        ].join('|');
        // Discovery moves while the map is CLOSED (entering a system,
        // landing, buying a map outfit), and it decides which dots exist at
        // all — so it has to be part of the cache key, or a stale graph
        // would keep hiding a system the player has just flown into. One
        // digit per system: cheap to build, exactly precise.
        const discoveryKey = this.allSystems
            .map(s => this.discoveryOf(s.id)).join('');
        // Which systems refuse the player moves with their records, ranks,
        // missions and outfits — all while the map is closed — so the
        // orange / red set (and each one's colour) is part of the key too.
        const refusing = this.refusingSystems();
        const key = this.systemId + '@' + [...bits].sort((a, b) => a - b).join(',')
            + '#' + marksKey + '#' + discoveryKey
            + '#' + [...refusing].map(([id, why]) => `${id}:${why}`)
                .sort().join(',');
        if (this.systemGraph && key === this.graphBitsKey) {
            return;
        }
        // Destroyed, not just removed: the replaced graph (its dot layer
        // alone ~16,000 vertices) otherwise outlived the map (SystemGraph
        // .destroy).
        this.systemGraph?.destroy();
        this.graphBitsKey = key;
        // The regular starmap does NOT show hypergate lanes — the original
        // game only reveals the network on the hypergate transit map
        // (GateMap), which is where the lanes are drawn (via
        // SystemGraphOptions.gateLinks).
        this.systemGraph = new SystemGraph(this.allSystems, this.systemId, {
            ...this.graphOptions(bits, missionMarks, viewedMarks, refusing),
            nebulae: this.nebulae,
            nebulaTexture: id => this.displayAssets.textureFromPict(id),
        });
        // The original's opening scale (starmap_viewport.ts).
        this.systemGraph.zoomBy(DEFAULT_ZOOM);
        this.systemGraph.container.position.set(MAP_POS.x, MAP_POS.y);
        // Keep the graph under the buttons/readouts (they were added to the
        // container first), matching the dialog frame's layering.
        this.container.addChildAt(this.systemGraph.container, 1);
        this.systemGraph.setBordersShown(this.bordersShown);
        this.systemGraph.infoSelection.subscribe(
            id => this.showProperties(id));
        this.systemGraph.routeChanged.subscribe(
            () => this.refreshClearButton());
        this.systemGraph.zoomChanged.subscribe(
            () => this.refreshZoomButtons());
    }

    /**
     * Who a system's Show Borders territory belongs to
     * (starmap_borders.ts): its gövt's Color, and whether that gövt is
     * minor (Flags2 0x0002). A gövt with Flags2 0x0004 ("this govt's
     * systems don't affect the political boundaries") claims none, and
     * neither does an independent system. A gövt whose Color is black
     * paints black: in the stock data every such gövt but one carries
     * 0x0004 anyway, and the exception (gövt 183 "Hypergate") owns no
     * system.
     */
    private territoryOf(system: SystemData): TerritoryOwner | null {
        if (!system.govt) {
            return null;
        }
        const govt = this.universe.getGovt(system.govt);
        if (!govt || govt.flags2.noMapBoundaries) {
            return null;
        }
        return {
            color: govt.color & 0xffffff,
            minor: govt.flags2.minorMapBoundaries,
        };
    }

    private toggleBorders() {
        this.bordersShown = !this.bordersShown;
        this.systemGraph?.setBordersShown(this.bordersShown);
        this.buttons.borders.setLabel(
            this.bordersShown ? ButtonLabel.HideBorders
                : ButtonLabel.ShowBorders);
    }

    private refreshClearButton() {
        this.buttons.clear.state =
            this.systemGraph?.hasRoute ? 'normal' : 'grey';
    }

    private async openFind() {
        if (!this.systemGraph) {
            return;
        }
        const name = await this.findDialog.show();
        if (name) {
            this.systemGraph.findByName(name);
        }
    }

    /**
     * Fills the properties panel for a system (starmap_properties.ts
     * systemProperties): the right-hand column and the Ports / Navigation
     * Hazards readouts.
     *
     * The Legal Status line reads a landed caller's records over the
     * plugin's lookup, for the same reason as the bits (#29).
     */
    private showProperties(systemId: string) {
        this.propertiesSystemId = systemId;
        // Cleared BEFORE the lines are computed (renderPropertyLines clears
        // again, harmlessly): a lookup that throws part-way must leave the
        // column blank, not the previous system's lines, as it always has.
        this.propContainer.removeChildren();
        const { lines, ports, hazards } = systemProperties(
            this.allSystems?.find(s => s.id === systemId),
            systemId === this.systemId, this.discoveryOf(systemId),
            this.universe,
            this.openOptions.legalRecords ?? this.getLegalRecords()
                ?? new Map());
        renderPropertyLines(this.propContainer, lines);
        this.portsValue.text = ports;
        this.hazardsValue.text = hazards;
    }

    /**
     * Re-reads the properties column of the system it is showing — the
     * player's records changed under an open map (the status bar's "Clear
     * Legal Record" while docked, DockedPlayerEditedEvent).
     */
    refreshProperties() {
        if (this.container.visible && this.propertiesSystemId) {
            this.showProperties(this.propertiesSystemId);
        }
    }

    override async show(route: string[]) {
        const ticket = this.takeOpenTicket();
        await this.buildPromise
        // Cheap once loaded (the same resolved promise); after a failed
        // load during build (#66) this is the retry, and a map without
        // its planet/govt/system indices is not shown — the throw reaches
        // the opener, which warns, exactly as a rejected buildPromise did,
        // except that the NEXT open can succeed.
        await this.universe.load();
        if (this.openCancelled(ticket)) {
            // Dismissed (a landing, a teardown) while the data loaded:
            // the route as it was (a copy: the caller edits what it gets).
            this.openOptions = {};
            return [...route];
        }
        // The player's bits may have changed (missions, outfits) since
        // the graph was built; refilter NCB-gated systems. A landed
        // caller's bits win over the plugin's lookup (#29).
        this.rebuildGraph(this.openOptions.playerBits ?? this.getPlayerBits());
        if (!this.systemGraph) {
            throw new Error('Expected system graph to be built')
        }
        this.reconcileRoute(this.systemGraph, route);
        this.systemGraph.center();
        this.refreshClearButton();
        // The enhancement may have been switched since the last showing.
        this.refreshZoomButtons();
        this.showProperties(this.systemId);
        const date = this.openOptions.date ?? this.getDate();
        this.dateText.text = date ? formatMapDate(date) : '';
        try {
            return await super.show(route);
        } finally {
            // Viewed-mission marks only last for the open that set them.
            this.openOptions = {};
        }
    }

    /**
     * Closes the map from outside (a landing, a teardown) — and the Find
     * dialog over it first: left up, it would keep its keys bound and its
     * text entry claimed (input_focus.ts), and every key in the game
     * would be dropped from then on.
     */
    override dismiss() {
        if (this.findDialog.shown) {
            this.findDialog.cancel();
        }
        super.dismiss();
    }

    override done() {
        if (this.systemGraph) {
            // A minimap pick overriding the multi-jump route lasts until
            // here (route.ts settleMiniMapPick).
            this.systemGraph.settleMiniMapPick();
            this.routeStore.state = this.systemGraph.getRouteState();
            this.input = this.systemGraph.getEffectiveRoute();
        }
        super.done();
    }
}
