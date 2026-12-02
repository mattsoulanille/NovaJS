// The map dialog's (nova:8509) bottom button row — Show / Hide Borders,
// Clear Route, Find, the - / + zoom discs and Done — and the view state the
// row drives, shared by the two maps that use the dialog: the star map
// (starmap.ts) and the hypergate map (gate_map.ts). The original draws the
// gate map in the same dialog with the same row (reference "Gate map
// buttons (gatemapui)"), and the two share one zoom and one borders switch.
import { Subject } from "rxjs";
import { DisplayAssetDataInterface } from "../client/gamedata/display_asset_data.js";
import { Button } from "./button.js";
import { ButtonLabel, ButtonLabelIndex } from "./button_labels.js";
import type { MapButtonName, MapDialogLayout } from "./map_dialog_layout.js";
import { DEFAULT_ZOOM } from "./starmap_viewport.js";
import { ZoomButton } from "./starmap_zoom_button.js";
import { SystemGraph } from "./system_graph.js";

// Measured against map_single_jump_route.png at 1920x1080: the reference
// row's red button core spans y=773..783 (center 778); at BUTTON_Y=220 ours
// sat at center 771 with the dialog frame edges exactly aligned, so the row
// moves 7px down.
export const STARMAP_BUTTON_Y = 227;

/**
 * The button row: each button's left edge (Button position) and middle
 * width, dialog-centred. Fitted to map_single_jump_route.png by aligning
 * the rendered caps' left and right edges with the capture's (red cores
 * x 677..792, 828..929 for the greyed Clear Route, 954..1038, 1149..1233);
 * the previous row had every button 4-9 px too narrow and Find/Done 2-6 px
 * off. The zoom buttons are round (starmap_zoom_button.ts): discs centred
 * at x 1080 and 1110. The gate map's row is the same (gatemapui's
 * `06-gatemap_open.png`: the same six buttons at the same places).
 */
export const STARMAP_BUTTONS = {
    borders: { x: -289, width: 104 },
    clear: { x: -145, width: 94 },
    find: { x: -12, width: 73 },
    zoomOut: { x: 107, width: 0 },
    zoomIn: { x: 137, width: 0 },
    done: { x: 183, width: 73 },
} as const;

/** The row's buttons (a type, not an interface, so Menu.addButtons takes
 * it). */
export type StarmapButtons = {
    borders: Button;
    clear: Button;
    find: Button;
    zoomOut: Button;
    zoomIn: Button;
    done: Button;
};

/**
 * The map view the button row drives, kept across showings, across both
 * maps and across display-world rebuilds (the owner decides how long it
 * lives; the plugins share one per page). The original keeps the zoom and
 * the borders switch in its preferences: a zoom or Show Borders on the
 * star map is how the gate map opens, and the gate map's are how the star
 * map opens after it, across a transit (reference "Gate map buttons
 * (gatemapui)").
 */
export interface MapViewState {
    /** The view's zoom (SystemGraph.zoom). */
    zoom: number;
    /** Whether the government borders are drawn. */
    bordersShown: boolean;
    /**
     * Where the view was left: the laid-out map point at its centre
     * (SystemGraph.viewCentre), and the system the player was in. The
     * original keeps its pan across openings and between the two maps
     * (gatemapui) until Space re-centres it or the player arrives in
     * another system (see {@link StarmapButtonRow.place}); undefined, a
     * map opens centred on the current system.
     */
    centre?: MapCentre;
}

/** {@link MapViewState.centre}. */
export interface MapCentre {
    /** The current system when the view was left there. */
    system: string;
    x: number;
    y: number;
}

/**
 * The maps' own sounds (reference "Star map pan, Space and Find sounds
 * (mappan)"), the same on the star map and the hypergate map: Space plays
 * snd 154 "Beep5" whether or not the view was already on the current
 * system; a Find that finds a system plays 154, one that finds none
 * (nothing by that name, or a name only an unexplored system has) 153
 * "Beep4".
 */
export const MAP_SPACE_SOUND = 'nova:154';
/** {@link MAP_SPACE_SOUND}: a Find that found a system. */
export const MAP_FOUND_SOUND = 'nova:154';
/** {@link MAP_SPACE_SOUND}: a Find that found nothing. */
export const MAP_NOT_FOUND_SOUND = 'nova:153';

/** The view a new pilot opens the map at: the original's opening scale,
 * no borders. */
export function defaultMapViewState(): MapViewState {
    return { zoom: DEFAULT_ZOOM, bordersShown: false };
}

/**
 * The row's buttons and the behaviour every map gives them alike: the
 * borders toggle and its label, the zoom steps and the - / + greying, all
 * over whichever graph the map is showing (`graph`) and the shared
 * {@link MapViewState}. What Done, Clear Route and Find do is the map's
 * own: it subscribes to those buttons itself.
 */
export class StarmapButtonRow {
    readonly buttons: StarmapButtons;
    /** The snd ids the map plays ({@link MAP_SPACE_SOUND} and its
     * siblings); the owning plugin plays them as local UI sounds. */
    readonly sound = new Subject<string>();

    constructor(displayAssets: DisplayAssetDataInterface,
        private readonly view: MapViewState,
        private readonly graph: () => SystemGraph | undefined) {
        const layout = STARMAP_BUTTONS;
        const y = STARMAP_BUTTON_Y;
        const labelled = (label: ButtonLabelIndex, { x, width }: { x: number,
            width: number }) =>
            new Button(displayAssets, label, width, { x, y });
        this.buttons = {
            borders: labelled(this.bordersLabel(), layout.borders),
            clear: labelled(ButtonLabel.ClearRoute, layout.clear),
            find: labelled(ButtonLabel.Find, layout.find),
            zoomOut: new ZoomButton(displayAssets, 'minus',
                { x: layout.zoomOut.x, y }),
            zoomIn: new ZoomButton(displayAssets, 'plus',
                { x: layout.zoomIn.x, y }),
            done: labelled(ButtonLabel.Done, layout.done),
        };
        this.buttons.borders.click.subscribe(() => this.toggleBorders());
        this.buttons.zoomOut.click.subscribe(() => this.zoomStep(-1));
        this.buttons.zoomIn.click.subscribe(() => this.zoomStep(1));
    }

    /**
     * Moves the row to a map dialog's layout (map_dialog_layout.ts): a
     * plug-in's DITL 2000 places the buttons; their widths stay the stock
     * ones, as the plug-in's items keep them.
     */
    applyLayout(layout: Pick<MapDialogLayout, 'buttons' | 'buttonY'>) {
        for (const name of Object.keys(this.buttons) as MapButtonName[]) {
            this.buttons[name].container.position.set(
                layout.buttons[name].x, layout.buttonY);
        }
    }

    /** Whether the borders are drawn (the shared view's switch). */
    get bordersShown(): boolean {
        return this.view.bordersShown;
    }

    private bordersLabel(): ButtonLabelIndex {
        return this.view.bordersShown ? ButtonLabel.HideBorders
            : ButtonLabel.ShowBorders;
    }

    /** Show / Hide Borders. */
    toggleBorders() {
        this.view.bordersShown = !this.view.bordersShown;
        this.graph()?.setBordersShown(this.view.bordersShown);
        this.buttons.borders.setLabel(this.bordersLabel());
    }

    /** One zoom step, +1 in and -1 out: the - / + buttons and the `=` /
     * `-` keys (system_graph.ts zoomStep). */
    zoomStep(direction: 1 | -1) {
        this.graph()?.zoomStep(direction);
    }

    /**
     * Follows a NEW graph: its zoom changes are the shared view's and grey
     * the - / + buttons at the original's last levels. Once per graph.
     */
    adopt(graph: SystemGraph) {
        graph.zoomChanged.subscribe(() => {
            this.view.zoom = graph.zoom;
            this.refreshZoomButtons();
        });
        // Where the view is left is the shared view's — but only once the
        // graph has been placed for this showing (place), so taking up the
        // zoom does not overwrite a pan the other map left.
        graph.viewMoved.subscribe(() => {
            if (this.placed === graph) {
                this.rememberCentre(graph);
            }
        });
        this.applyView(graph);
    }

    /** The graph whose moves are the shared view's (see {@link place}). */
    private placed?: SystemGraph;

    private rememberCentre(graph: SystemGraph) {
        const [x, y] = graph.viewCentre;
        this.view.centre = { system: graph.currentSystemId, x, y };
    }

    /**
     * Puts the shared view on `graph` for a showing: the zoom and borders
     * ({@link applyView}) and the pan the last showing of either map left,
     * when the player is still in the system it was left in; otherwise
     * the view centres on the current system (the original's map after a
     * jump). From here on the graph's pans, centrings and zooms are what
     * the next showing opens at.
     */
    place(graph: SystemGraph) {
        this.placed = undefined;
        this.applyView(graph);
        const centre = this.view.centre;
        if (centre && centre.system === graph.currentSystemId) {
            graph.centreOnPoint(centre.x, centre.y);
        } else {
            graph.center();
        }
        this.placed = graph;
        this.rememberCentre(graph);
    }

    /**
     * Puts the shared view on `graph` — its zoom (the view's centre kept)
     * and the borders switch — and the row's labels and greying in step.
     * Every showing, since the other map may have moved the view since.
     */
    applyView(graph: SystemGraph) {
        graph.zoomTo(this.view.zoom);
        graph.setBordersShown(this.view.bordersShown);
        this.buttons.borders.setLabel(this.bordersLabel());
        this.refreshZoomButtons();
    }

    /** Greys the - / + button at the original's last level that way, as
     * the original does (wave 53: "the - button greys out"); smooth zoom
     * keeps both live. */
    refreshZoomButtons() {
        const graph = this.graph();
        this.buttons.zoomIn.state =
            !graph || graph.canZoomStep(1) ? 'normal' : 'grey';
        this.buttons.zoomOut.state =
            !graph || graph.canZoomStep(-1) ? 'normal' : 'grey';
    }
}
