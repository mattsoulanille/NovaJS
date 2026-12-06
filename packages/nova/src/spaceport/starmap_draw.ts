// How the starmap paints: the colors and line weights measured off the
// original, the shared bitmap label font, and the painters for system dots,
// lanes and the route / destination-picker overlays. (Government territory
// has its own module, starmap_borders.ts.)
// Every painter draws into a caller-supplied PIXI.Graphics at laid-out
// coordinates (starmap_viewport.ts scalePos) and knows nothing about
// which systems exist or which are selected — SystemGraph decides that.
import { SystemData } from "novadatainterface/system_data";
import * as PIXI from 'pixi.js';
import { displayName } from "../nova_plugin/core/index.js";
import { scalePos } from "./starmap_viewport.js";

/**
 * The star map's hyperspace lanes: 1 px #4a4a4a (sampled at 1:1 on
 * ui_screenshots/original_macos_screenshots/map/borders_off.png, 5,783 px
 * of #4a4a4a and none of the 0x666666 NovaJS used to draw; the same on
 * every map/*.png shot and the `h` minimap's mini_map.png; reference "Gate
 * map, wave 27").
 */
export const LANE_COLOR = 0x4a4a4a;
/**
 * The gate map's ordinary hyperspace lanes ON THE ORIGINAL: drawn, but as
 * 1 px #080808, nearly black (measured, reference "Gate map, wave 27": N1 -
 * Kit Gate Lane and N1 - Kit Map Permit on the original's gate map at Kit
 * Gate N1). NovaJS draws them {@link LANE_COLOR} like the star map's unless
 * the player turns the `enhGateMapLanes` enhancement off (gate_map.ts
 * gateMapLaneColor).
 */
export const GATE_MAP_LANE_COLOR = 0x080808;
// System-dot colors, sampled off the original at 1:1 in
// ui_screenshots/original_macos_screenshots/map/govt_borders.png (see
// drawSystem for the rule each one encodes). All four share one black
// interior.
/** An EXPLORED system that has at least one port. */
export const SYSTEM_INHABITED_COLOR = 0x0000ff;
/** An EXPLORED system with no port. */
export const SYSTEM_UNINHABITED_COLOR = 0xc6c6c6;
/** A system the player has never entered — nothing is known about it. */
export const SYSTEM_UNEXPLORED_COLOR = 0x424242;
/** An EXPLORED system whose every port would refuse the player's landing
 * while their record there is NEGATIVE (reference "Map dot colours, wave
 * 23", Kit Map Wanted at -500; wave 24, Kit Map Wanted Planet at -5; 1:1
 * ring pixels). */
export const SYSTEM_REFUSING_COLOR = 0xff0000;
/** An EXPLORED system whose every port would refuse the player's landing
 * while their record there is CLEAN, 0 or above (reference "Map dot
 * colours, wave 24": Kit Map Picky at record 0, and stock Alphara,
 * Gateway, Kerella, Lesten and Rigel for a fresh pilot; 1:1 ring pixels). */
export const SYSTEM_REFUSING_CLEAN_COLOR = 0xff6300;
/**
 * Why a system's every port refuses the player, as the dot tells it: at a
 * CLEAN record (0 or above, orange) or a NEGATIVE one (red). See
 * {@link systemDotColor} rule 3.
 */
export type MapRefusal = 'clean' | 'negative';
export const SYSTEM_INTERIOR_COLOR = 0x000000;
/**
 * The gate map's hypergate lanes (reference "Gate map, wave 24", 1:1 pixels
 * of the original's map at Kit Gate A1): each of the current gate's own
 * links is a #00adef ARROW, a 2 px line from the current system's centre to
 * the destination's, with a barbed head at the destination (each barb about
 * 6.5 px back and 6.5 px across, i.e. 9 px at 45 degrees). The PICKED lane
 * is drawn white with a 3 px pen (the barbs thicken with it). Widths and
 * the barb are map px (the original's screen px) at every zoom, the
 * original's fixed pen.
 */
export const HYPERGATE_LINK_COLOR = 0x00adef;
export const HYPERGATE_PICKED_COLOR = 0xffffff;
const HYPERGATE_LINK_WIDTH_PX = 2;
const HYPERGATE_PICKED_WIDTH_PX = 3;
const HYPERGATE_BARB_PX = 9;
/**
 * The multi-jump route, the STRONGER green (map/notes.txt): #00ff00 drawn
 * with a 2 x 2 px pen UNDER the 1 px lane, so it shows as one green pixel
 * beside the grey one, right of a steep lane and below a shallow one, at
 * every zoom (MEASURED, reference "The star map at each zoom level
 * (maprings)": Sol -> Tau Ceti -> Merrynne at all seven levels, and the
 * `h` minimap's in mini_map.png).
 */
export const ROUTE_MULTI_COLOR = 0x00ff00;
/**
 * The single-jump route, the WEAKER green: 1 px #009c00 drawn ON the lane,
 * replacing its grey, at every zoom (maprings: Sol -> Wolf 359 at 42.1,
 * 100, 177.7 and 237 %; the 1920 x 1080 map_single_jump_route.png and
 * the minimap's mini_map.png have the same 44-45 px of #009c00, which is
 * the 16-bit screen's 5-bit level 19; NovaJS used to draw #00b400).
 */
export const ROUTE_SINGLE_COLOR = 0x009c00;
/**
 * The multi-jump route's first hop on the minimap while a minimap pick is
 * the next jump instead (RouteOverlay.paleFirstHop): a pale grey line on
 * the lane. MEASURED (reference "Map keys, minimap routes and ctrl-clicks
 * (K4, M2, M3), wave 41", frame 1725 of `map_a`): the Hub -> East hop read
 * 182,182,182 beside the 63,63,63 lane where it had been green, the hops
 * past East still 13,255,8.
 */
const MINI_ROUTE_PALE_COLOR = 0xb6b6b6;
/** The selection brackets' and the pinned-waypoint boxes' green. */
export const SELECT_COLOR = 0x00ff00;
/**
 * The filled centre of the CURRENT system's dot: #00adef, sampled on both
 * maps — Sol in govt_borders.png and Tau Ceti in mini_map/mini_map.png
 * (a 4 px disc inside the black interior; 6 px at 237 %:
 * starmap_markers.ts).
 */
export const CURRENT_SYSTEM_CENTER_COLOR = 0x00adef;
const LABEL_FONT_NAME = 'StarmapSystemLabel';
const LABEL_FONT_SIZE = 10;

// Rendering every system name as its own PIXI.Text gives each label a
// distinct texture, which overwhelms the renderer's texture batching (the map
// dropped to ~4 FPS with 631 labels). A shared bitmap font lets all labels
// batch into a single draw call, and generating the glyph atlas once up front
// avoids the multi-hundred-ms rasterization hitch (which stalled the main
// thread long enough to desync the simulation) the first time the map
// rendered.
/** The glyphs the installed label font holds (see installLabelFont). */
let installedLabelChars = new Set<string>();

export function installLabelFont(systems: SystemData[]) {
    // BitmapFont rasterizes glyphs through a DOM canvas. In a headless
    // context (Node unit/integration tests) there's no document, so skip the
    // atlas; label BitmapText is likewise skipped when the font is absent.
    // Clicks resolve from clickTargets' coordinates, not the labels, so
    // hit-testing is unaffected.
    if (typeof document === 'undefined') {
        return;
    }
    const chars = new Set<string>([' ', ...installedLabelChars]);
    for (const system of systems) {
        for (const char of system.name) {
            chars.add(char);
        }
    }
    // Several maps share the one font — the full map and the in-flight
    // minimap can both be up — and uninstalling it destroys the glyph
    // pages every live label points at. So the font only ever GROWS: an
    // install that adds no new glyph is skipped, and one that does keeps
    // every glyph it had.
    if (PIXI.BitmapFont.available[LABEL_FONT_NAME]) {
        if (chars.size === installedLabelChars.size) {
            return;
        }
        PIXI.BitmapFont.uninstall(LABEL_FONT_NAME);
    }
    installedLabelChars = chars;
    PIXI.BitmapFont.from(LABEL_FONT_NAME, {
        fontFamily: 'Geneva',
        fontSize: LABEL_FONT_SIZE,
        fill: 0xffffff,
    }, {
        chars: [...chars],
        // Rasterize at double size so labels stay reasonably crisp when the
        // map is zoomed in.
        resolution: 2,
    });
}

/** Whether the shared label font is installed (it is not in a headless test
 * context, where installLabelFont is a no-op). */
export function labelFontReady(): boolean {
    return !!PIXI.BitmapFont.available[LABEL_FONT_NAME];
}

/** A system's name label in the shared bitmap font, at its own (0, 0);
 * the map places it beside the dot (starmap_markers.ts LABEL_OFFSET_X). */
export function makeSystemLabel(system: SystemData): PIXI.BitmapText {
    const label = new PIXI.BitmapText(displayName(system.name), {
        fontName: LABEL_FONT_NAME,
        fontSize: LABEL_FONT_SIZE,
    });
    label.anchor.set(0, 0.5);
    return label;
}

/**
 * The color of a system's dot on the map. THREE questions, in this order —
 * the first two measured on the original at 1:1 in
 * ui_screenshots/original_macos_screenshots/map/govt_borders.png, whose 40
 * dots were matched back to sÿst ids through the map's own layout:
 *
 *  1. HAS THE PLAYER EXPLORED IT? Every one of the 22 dark grey (#424242)
 *     dots is an unlabeled system, and every labeled system is either blue
 *     or light grey. Unexplored systems are drawn dim whatever is in them:
 *     Sirius (2 ports), Aldebaran (3) and Gefjon (2) are all #424242 there.
 *     This is what keeps a "secret" installation secret — an inhabited
 *     station in a system the player has never entered does not advertise
 *     itself on the map.
 *
 *  2. IS IT INHABITED? An explored system is BLUE iff it contains at least
 *     one PORT — a stellar that is landable (spöb Flags 0x0001) AND not
 *     uninhabited (0x0020 clear); see landable.ts isPort, which is also
 *     what fills the "Ports:" readout. All 15 blue dots have >= 1 port and
 *     all 3 light grey (#c6c6c6) ones have none. Landability alone is NOT
 *     enough: HJG-1034's UHP-0474 and Procyon's UHP-1002 are both landable
 *     but flagged uninhabited, and both systems draw light grey.
 *
 *     A WORKING HYPERGATE IS NOT A SETTLEMENT (reference "Map dot colours,
 *     wave 23"): VNP-001 and VNP-002, whose only stellar is a working gate,
 *     and Vellos (gate + an uninhabited planet) are #c6c6c6, although the
 *     gate is a port in the Ports line. landable.ts systemIsInhabited.
 *
 *  3. DOES IT LET THE PLAYER LAND? An inhabited system whose every port
 *     would refuse the player's landing (the landing-clearance rule of
 *     stellar_clearance.ts: MinStatus, a ränk 0x0200 override, a bribe, a
 *     mission destination; NOT the travel permit, below) is ORANGE,
 *     #ff6300, while the player's record in that system is 0 or above,
 *     and RED, #ff0000, once it is negative. MEASURED (reference "Map dot colours", waves 23
 *     and 24): Kit Map Picky (its only port MinStatus 100) orange at record
 *     0 and red at -500; Kit Map Wanted / Wanted Planet (MinStatus 0) red at
 *     -500 and already at -5 ("No Convictions", far above -CrimeTol, not
 *     hostile); stock Alphara, Gateway, Kerella, Lesten and Rigel orange
 *     for a fresh pilot. So the colour follows the record's SIGN, not
 *     hostility nor the Legal Status word. A mixed system (one port open)
 *     stays blue at any record (measured, Kit Map Mixed at -500 and -5); see
 *     landable.ts systemRefusesLanding. A positive record still below
 *     MinStatus is orange too (measured, reference "Wave-24 leftovers,
 *     wave 25": Kit Map Picky at +50 against MinStatus 100). A TRAVEL
 *     PERMIT refusal does not colour the dot at all (measured, "Map dot
 *     colours, wave 27": Kit Map Permit, gövt Require 0x1 unmet, its only
 *     port MinStatus -32767, stays #0000ff while `l` there says "Landing
 *     request denied."), so the rule asks only the MinStatus / record
 *     test (starmap.ts refusingSystems). A ränk 0x0200 override that lets
 *     the player land un-colours the dot (MEASURED, "Map dot colours,
 *     wave 28": Kit Map Picky's ring went from #ff6300 to #0000ff with
 *     ränk 204, Flags 0x0200, of its owner). GUESS: a bribe or a mission
 *     destination does the same (unmeasured).
 *
 * NOT THE LEGAL STATUS WORD, NOR THE GOVERNMENT'S FLAGS (Matthew's playtest,
 * 2026-11-24: "the system does not like me, but it's still blue instead of
 * orange or red", South Manchester at "Criminal"). A bad record alone does
 * not colour a dot whose ports still let the player land, measured twice:
 *  - CURRENT system, hostile: reference "A14" cell c1 (A14 Own, record -500
 *    against CrimeTol 10, the map reads "Legal Status: Criminal" and the
 *    owner's warships open fire, but its port is MinStatus -32767): the
 *    ring is #0000ff, the centre #00adef
 *    (evidence 20261123-a14/c1/.../01-map.png);
 *  - a NON-current system past tolerance: "A14 wave 15" unowned run, Kit
 *    Spread Unowned selected at "Minor Offender" (record below -CrimeTol):
 *    #0000ff (evidence 20261124-w15/unowned/.../06-map2.png).
 * And a govt hostile by its FLAGS (gövt 0x0004 always-attacks, 0x0001
 * xenophobic) leaves its systems blue (wave 23, Kit Map Attacks / Kit Map
 * Xeno, as neighbours and as the current system).
 *
 * Rule 2's corner — a stellar that is inhabited but NOT landable, as in the
 * four stock Wraith systems (sÿst 510/521/582/593) — was measured on the
 * original with a test system (docs/reference_experiments.md, "M5
 * leftover: which systems radiate borders", sÿst 2156 Map B Unland, spöb
 * Flags 0x0002): its dot is light grey (#c6c6c6), so the dot really is
 * showing ports. Its Show Borders territory is a different question with a
 * different answer — it DOES radiate, because the border asks "is anybody
 * there?" (landable.ts systemHasInhabitedStellar, starmap_borders.ts).
 *
 * WHY 0x0020 AND NOT THE STELLAR'S GOVERNMENT (Matthew, 2026-09-02, "why is
 * Heraan Hiro grey? it has a station with a mission BBS"). Every reference
 * capture is centred on Sol or Kania, so nothing measures the Auroran half of
 * the galaxy, and rule 2 has a rival that the screenshots alone cannot rule
 * out: "landable AND (0x0020 clear OR the stellar has a government)". That
 * rule would flip Heraan Hiro (sÿst 340) blue, because its lone stellar
 * Mortosch (spöb 357, Flags 0x00000031 = land + station + uninhabited, no
 * service bits, TechLevel -1) belongs to gövt 135 Family Heraan.
 *
 * The stock data refutes it anyway, in New Ireland's four-state story arc —
 * one planet, one government, four spöbs the NCB swaps between:
 *
 *   Tuatha nova:185 (!b850)        New Ireland 139  0x1041224f  tech 5
 *   Tuatha nova:762 (b850 & !b851) New Ireland 506  0x10012221  tech 0
 *   Tuatha nova:763 (b851 & !b852) New Ireland 507  0x40201443  tech 5
 *   Tuatha nova:764 (b852)         New Ireland 508  0x1001224f  tech 5
 *
 * gövt 144 throughout; what moves is 0x0020 and the service bits, as the
 * world is devastated and then rebuilt. If a government overrode 0x0020 the
 * depopulated state would still draw blue, and the arc would say nothing.
 * 0x0020 IS the habitation switch, and the government is orthogonal to it.
 *
 * So a landable, uninhabited, serviceless station draws grey even though its
 * spaceport still opens and its Mission BBS still lists work. That is not an
 * inconsistency: no spöb flag governs the Mission BBS at all (the Flags word
 * has bits for the commodity exchange, outfitter, shipyard and bar and none
 * for the mission computer), so the BBS button is unconditional on every
 * landable stellar, and the missions Mortosch offers reach it through
 * AvailStel 10007, "a stellar of gövt 135" — a selector the Bible does not
 * habitation-filter, unlike AvailStel -1 "any inhabited stellar". A BBS with
 * missions on it is therefore no evidence of habitation.
 */
export function systemDotColor(explored: boolean,
    inhabited: boolean, refusal?: MapRefusal): number {
    if (!explored) {
        return SYSTEM_UNEXPLORED_COLOR;
    }
    if (!inhabited) {
        return SYSTEM_UNINHABITED_COLOR;
    }
    switch (refusal) {
        case 'clean':
            return SYSTEM_REFUSING_CLEAN_COLOR;
        case 'negative':
            return SYSTEM_REFUSING_COLOR;
        default:
            return SYSTEM_INHABITED_COLOR;
    }
}

/**
 * Where the map's pens put a system and how wide a map pixel is, in
 * laid-out units: the map's pixel grid (starmap_markers.ts MapPixelGrid),
 * so the lanes and the route lines end on the corner the system's ring
 * centres on.
 */
export interface PenGrid {
    /** The laid-out point a pen `width` map px wide ends on at
     * `system`. */
    end(system: SystemData, width?: number): [number, number];
    /** One map px in laid-out units. */
    readonly px: number;
}

/** Each system's exact laid-out point, one laid-out unit a map px: the
 * pens without a map round them (specs). */
export const EXACT_PENS: PenGrid = {
    end: system => scalePos(system.position),
    px: 1,
};

/** One line from `a`'s centre to `b`'s on `grid`, `width` map px wide,
 * shifted by (`dx`, `dy`) laid-out units. */
export function drawLink(graphics: PIXI.Graphics, a: SystemData, b: SystemData,
    color: number, width: number, grid: PenGrid = EXACT_PENS, dx = 0,
    dy = 0) {
    const [ax, ay] = grid.end(a, width);
    const [bx, by] = grid.end(b, width);
    graphics.lineStyle(width * grid.px, color);
    graphics.moveTo(ax + dx, ay + dy);
    graphics.lineTo(bx + dx, by + dy);
}

/**
 * Draws the hyperspace lanes, 1 map px wide at every zoom as on the
 * original (maprings: a 1 px #4a4a4a line at all seven levels), ring
 * centre to ring centre on `grid`; so the layer is redrawn when the zoom
 * or the pan changes. (The gate map's hypergate arrows are a layer of
 * their own, over the dots: {@link drawGatePickOverlay}.)
 */
export function drawLinks(graphics: PIXI.Graphics,
    links: readonly [SystemData, SystemData][], color = LANE_COLOR,
    grid: PenGrid = EXACT_PENS) {
    graphics.clear();
    for (const [source, dest] of links) {
        drawLink(graphics, source, dest, color, 1, grid);
    }
}

/**
 * The two barb ends of an arrow from `from` to `tip` (laid-out
 * coordinates): `barb` back from the tip, 45 degrees either side of the
 * lane. Pure, for the specs; undefined for a zero-length lane.
 */
export function arrowBarbs(from: readonly [number, number],
    tip: readonly [number, number], barb: number):
    [[number, number], [number, number]] | undefined {
    const dx = tip[0] - from[0];
    const dy = tip[1] - from[1];
    const length = Math.hypot(dx, dy);
    if (length === 0) {
        return undefined;
    }
    // Unit vector pointing BACK along the lane, rotated +-45 degrees.
    const bx = -dx / length;
    const by = -dy / length;
    const c = Math.SQRT1_2 * barb;
    return [
        [tip[0] + c * (bx - by), tip[1] + c * (by + bx)],
        [tip[0] + c * (bx + by), tip[1] + c * (by - bx)],
    ];
}

/** One hypergate arrow `widthPx` map px wide, `from`'s centre to `to`'s on
 * `grid`, head at `to`. */
export function drawGateArrow(g: PIXI.Graphics, from: SystemData,
    to: SystemData, color: number, widthPx: number,
    grid: PenGrid = EXACT_PENS) {
    const px = grid.px;
    const start = grid.end(from, widthPx);
    const tip = grid.end(to, widthPx);
    const barbs = arrowBarbs(start, tip, HYPERGATE_BARB_PX * px);
    if (!barbs) {
        return;
    }
    g.lineStyle(widthPx * px, color);
    g.moveTo(...start);
    g.lineTo(...tip);
    g.moveTo(...barbs[0]);
    g.lineTo(...tip);
    g.lineTo(...barbs[1]);
}

/** What the route overlay shows, already resolved to systems on the map. */
export interface RouteOverlay {
    /** The system the player is in (absent if not on the map). */
    current?: SystemData;
    /** The single-jump destination, if one is set and on the map. */
    single?: SystemData;
    /** The expanded multi-jump route, in order, systems on the map only. */
    multi: SystemData[];
    /** The multi-jump route's first hop is not the next jump (a minimap
     * pick is: route.ts RouteState.singleFirst): that hop is drawn pale,
     * the rest of the route as usual (the minimap only). */
    paleFirstHop?: boolean;
}

/**
 * Draws the route lines in map px on `grid` into two layers: `under`
 * (beneath the lanes) gets the STRONG multi-jump route, a 2 px green pen
 * on the lane shifted half a px right and down, so the lane drawn over it
 * leaves one green pixel beside it as on the original; `over` (above the
 * lanes) gets the WEAK single-jump route, a 1 px #009c00 line on the lane
 * itself. Both lie under the dots, whose black interiors cut them at the
 * rings. The marks round the systems (current centre, brackets, pinned
 * boxes) are starmap_markers.ts sprites.
 */
export function drawRouteOverlay(under: PIXI.Graphics, over: PIXI.Graphics,
    route: RouteOverlay, grid: PenGrid = EXACT_PENS) {
    under.clear();
    over.clear();
    if (route.single && route.current) {
        drawLink(over, route.current, route.single, ROUTE_SINGLE_COLOR, 1,
            grid);
    }
    // On the minimap the route's first hop goes pale while a pick there is
    // the next jump.
    const px = grid.px;
    let prev = route.current;
    route.multi.forEach((system, i) => {
        if (prev) {
            const pale = i === 0 && (route.paleFirstHop ?? false);
            // The lane's own line, half a px over: its ends are the
            // lane's (a 1 px pen's), not a 2 px pen's.
            const [ax, ay] = grid.end(prev, 1);
            const [bx, by] = grid.end(system, 1);
            under.lineStyle(2 * px,
                pale ? MINI_ROUTE_PALE_COLOR : ROUTE_MULTI_COLOR);
            under.moveTo(ax + px / 2, ay + px / 2);
            under.lineTo(bx + px / 2, by + px / 2);
        }
        prev = system;
    });
}

/** What the gate map's overlay shows, resolved to systems on the map. */
export interface GatePickOverlay {
    /** The current gate's lanes, each an arrow (from, to). */
    arrows: readonly [SystemData, SystemData][];
    /** The lanes the pick follows, drawn white over the arrows. */
    route: readonly [SystemData, SystemData][];
}

/**
 * Draws the hypergate map's arrows, ABOVE the dots as the original does
 * (its arrow crosses the destination's ring; reference "Gate map, wave
 * 24"): the cyan arrows and the picked route in white over them, their
 * pens and barbs in map px on `grid` at every zoom, as the original's
 * fixed pen. The current system's centre and the brackets are
 * starmap_markers.ts sprites above them.
 */
export function drawGatePickOverlay(g: PIXI.Graphics,
    overlay: GatePickOverlay, grid: PenGrid = EXACT_PENS) {
    g.clear();
    for (const [from, to] of overlay.arrows) {
        drawGateArrow(g, from, to, HYPERGATE_LINK_COLOR,
            HYPERGATE_LINK_WIDTH_PX, grid);
    }
    for (const [from, to] of overlay.route) {
        drawGateArrow(g, from, to, HYPERGATE_PICKED_COLOR,
            HYPERGATE_PICKED_WIDTH_PX, grid);
    }
}
