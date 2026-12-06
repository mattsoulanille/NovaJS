// The star map's fixed-size marks: the system rings, the current system's
// centre, the selection brackets, the pinned-waypoint boxes and the name
// labels. The original draws each of these as the same PIXEL pattern
// whatever the zoom (only its top level, 237 %, has bigger ones), while the
// map's positions scale; so NovaJS draws them as nearest-neighbour sprites
// of those exact patterns, counter-scaled against the map container's zoom
// (FixedSizeLayer). Measured: reference "The star map at each zoom level
// (maprings)". A "map px" is one of the original's screen pixels: the
// original was measured in an unscaled window, and NovaJS draws its pane
// at the UI's scale, so a map px is that many device px (MapPixelGrid).
import { SystemData } from "novadatainterface/system_data";
import * as PIXI from 'pixi.js';
import type { PenGrid } from './starmap_draw.js';
import {
    DEFAULT_PX_PER_UNIT, ORIGINAL_MAP_SCALES, scalePos,
} from './starmap_viewport.js';

/**
 * A pixel pattern, one string a row: '#' the mark's colour, 'o' the opaque
 * black interior (it hides the lanes under a ring), anything else clear.
 */
type Pattern = readonly string[];

/**
 * The system ring at every zoom up to 177.7 %: an 8 x 8 px circle, 1 px
 * line, black inside. MEASURED on seal at 42.1, 56.25, 75, 100, 133.3 and
 * 177.7 % (maprings: 16 systems a zoom, every one 8 x 8 and 20 lit px,
 * blue, grey, dim and orange alike), and on every 1920 x 1080 reference
 * shot (map/borders_off.png's Sol at 894..901 x 498..505; the `h`
 * minimap's Tau Ceti in mini_map.png).
 */
const RING_SMALL: Pattern = [
    '..####..',
    '.#oooo#.',
    '#oooooo#',
    '#oooooo#',
    '#oooooo#',
    '#oooooo#',
    '.#oooo#.',
    '..####..',
];

/** The system ring at 237 %, the top zoom: 12 x 12 px with a 2 px line
 * (maprings: 60 lit px, every system of the shot). */
const RING_LARGE: Pattern = [
    '....####....',
    '..########..',
    '.###oooo###.',
    '.##oooooo##.',
    '##oooooooo##',
    '##oooooooo##',
    '##oooooooo##',
    '##oooooooo##',
    '.##oooooo##.',
    '.###oooo###.',
    '..########..',
    '....####....',
];

/** The current system's #00adef centre inside {@link RING_SMALL} (its
 * columns / rows 2-5). */
const CENTRE_SMALL: Pattern = [
    '.##.',
    '####',
    '####',
    '.##.',
];

/** The current system's centre inside {@link RING_LARGE} (columns / rows
 * 3-8). */
const CENTRE_LARGE: Pattern = [
    '.####.',
    '######',
    '######',
    '######',
    '######',
    '.####.',
];

/** The green selection brackets round {@link RING_SMALL}: a 13 x 13 box,
 * four 4 px arms on each side with a 3 px gap mid-side, the corners cut. */
const BRACKET_SMALL: Pattern = [
    '.####...####.',
    '#...........#',
    '#...........#',
    '#...........#',
    '#...........#',
    '.............',
    '.............',
    '.............',
    '#...........#',
    '#...........#',
    '#...........#',
    '#...........#',
    '.####...####.',
];

/** The selection brackets at 237 %: 17 x 17, the same 4 px arms with a
 * 7 px gap. */
const BRACKET_LARGE: Pattern = [
    '.####.......####.',
    '#...............#',
    '#...............#',
    '#...............#',
    '#...............#',
    '.................',
    '.................',
    '.................',
    '.................',
    '.................',
    '.................',
    '.................',
    '#...............#',
    '#...............#',
    '#...............#',
    '#...............#',
    '.####.......####.',
];

/**
 * NovaJS's pinned-waypoint box (no such mark on the original, whose
 * route has no pins: the auto-route enhancement's), a 1 px square just
 * outside the brackets' reach: 11 x 11 round the small ring, 15 x 15 round
 * the large one.
 */
function boxPattern(size: number): Pattern {
    const edge = '#'.repeat(size);
    const side = '#' + '.'.repeat(size - 2) + '#';
    return [edge, ...Array<string>(size - 2).fill(side), edge];
}

/**
 * Where a pattern's top-left pixel sits from the system's laid-out point,
 * in map px ({@link MapPixelGrid}): the ring's centre is the CORNER between its middle pixels
 * (Sol at 177.7 %: x 350..357, centred on 354.0), and the brackets centre
 * on the pixel right / below that corner (348..360).
 */
const PATTERNS = {
    ring: { small: [RING_SMALL, -4], large: [RING_LARGE, -6] },
    centre: { small: [CENTRE_SMALL, -2], large: [CENTRE_LARGE, -3] },
    bracket: { small: [BRACKET_SMALL, -6], large: [BRACKET_LARGE, -8] },
    box: { small: [boxPattern(11), -5], large: [boxPattern(15), -7] },
} as const;

export type MarkKind = keyof typeof PATTERNS;

/**
 * Whether the map draws its LARGE marks at `pxPerUnit` screen px per map
 * unit: the original's 237 % level does (64/27), every other one (up to
 * 16/9) the small ones. With smooth zoom the switch is midway between
 * those two levels.
 */
export function largeMarks(pxPerUnit: number): boolean {
    return pxPerUnit > (16 / 9 + 64 / 27) / 2;
}

/**
 * Whether every explored system's name is drawn at `pxPerUnit`. MEASURED
 * (maprings): at 100 % and above every explored system is labelled; at
 * 75 %, 56.25 % and 42.1 % only the selected one (the brackets'), the
 * current system included (Sol unnamed at 75 % with Spica selected). With
 * smooth zoom the switch is midway between 75 and 100 %.
 */
export function allLabelsShown(pxPerUnit: number): boolean {
    return pxPerUnit >= (3 / 4 + 1) / 2;
}

/**
 * The name label's offset from the system's point, in map px. On the
 * original the first glyph column is 7 px right of the ring's centre and
 * the capitals' top 3 px above it, at every zoom (Sol, Spica and the rest
 * at 177.7 and 237 % alike: the label does not move out with the larger
 * ring). NovaJS's label font leaves a 1 px bearing before its first
 * glyph, so the text starts at 6; centred on the point (the anchor is
 * the label's middle), its capitals' top lands on the original's row
 * (headless crops beside seal's, maprings).
 */
export const LABEL_OFFSET_X = 6;
/** The label's vertical offset (its anchor is its middle). */
export const LABEL_OFFSET_Y = 0;

/**
 * How far above the exact scale the original's system placement acts, as
 * a fraction. MEASURED (maprings, every ring of the seven shots against
 * floor(Sol's + d x scale)): at 177.7 % the exact 16/9 fits every ring,
 * whole products included (Capella, HJG-1034, Galvan, Porto Rillia at
 * -160 / -80 px); at every other level a product that is a WHOLE negative
 * number lands one pixel further left / up (at 100 %, Sanddown 20 units
 * left of Sol at -21 px, Hannaford 14 up at -15, while Spica 70 down is at
 * +70: 103 rings at 100 %, 94 at 75 %, 30 at 56.25 %, 18 at 133.3 %, 5 at
 * 42.1 % only fit this way, none the other way), as if its scale were a
 * hair over the level's. 237 % has no whole products in view (untested;
 * treated like the other levels). NovaJS's own smooth-zoom scales between
 * the levels get none.
 */
export function placementBias(pxPerUnit: number): number {
    const level = ORIGINAL_MAP_SCALES.find(
        scale => Math.abs(scale - pxPerUnit) < 1e-9);
    return level === undefined || level === DEFAULT_PX_PER_UNIT ? 0 : 1e-9;
}

const textureCache = new Map<string, PIXI.Texture>();

/** The nearest-neighbour texture of one mark in one colour. */
export function markTexture(kind: MarkKind, large: boolean,
    color: number): PIXI.Texture {
    const key = `${kind}:${large ? 'L' : 'S'}:${color}`;
    let texture = textureCache.get(key);
    if (!texture) {
        const [pattern] = PATTERNS[kind][large ? 'large' : 'small'];
        texture = patternTexture(pattern, color);
        textureCache.set(key, texture);
    }
    return texture;
}

/** The top-left offset (map px) of a mark's pattern from its system's
 * corner ({@link MapPixelGrid.corner}). */
export function markOffset(kind: MarkKind, large: boolean): number {
    return PATTERNS[kind][large ? 'large' : 'small'][1];
}

/** The lit cells of a pattern, for the specs: [column, row, interior]. */
export function patternCells(kind: MarkKind, large: boolean)
    : [number, number, boolean][] {
    const [pattern] = PATTERNS[kind][large ? 'large' : 'small'];
    const cells: [number, number, boolean][] = [];
    pattern.forEach((row, y) => [...row].forEach((c, x) => {
        if (c === '#' || c === 'o') {
            cells.push([x, y, c === 'o']);
        }
    }));
    return cells;
}

function patternTexture(pattern: Pattern, color: number): PIXI.Texture {
    const height = pattern.length;
    const width = pattern[0]!.length;
    const pixels = new Uint8Array(width * height * 4);
    const r = (color >> 16) & 0xff, g = (color >> 8) & 0xff, b = color & 0xff;
    pattern.forEach((row, y) => [...row].forEach((c, x) => {
        const i = (y * width + x) * 4;
        if (c === '#') {
            pixels.set([r, g, b, 255], i);
        } else if (c === 'o') {
            pixels.set([0, 0, 0, 255], i);
        }
    }));
    // One texel a map pixel, whatever the display: a buffer texture
    // otherwise takes PIXI.settings.RESOLUTION, which browser.ts sets to
    // devicePixelRatio x the global scale, and at 2 the 8 x 8 ring came
    // out a 4 x 4 one, drawn from the corner it should centre on (Matthew,
    // 2026-12-05: "systems are very small and sometimes not properly
    // connected", a Retina screen).
    return PIXI.Texture.fromBuffer(pixels, width, height,
        { scaleMode: PIXI.SCALE_MODES.NEAREST, resolution: 1 });
}

/**
 * Where the map's pane sits on the screen's DEVICE pixels: `scale` device
 * px per pane px (the renderer's resolution, devicePixelRatio x the global
 * scale, times the UI scale and any other scale above the pane) and the
 * pane's top-left in device px.
 */
export interface DeviceFrame {
    readonly scale: number;
    readonly x: number;
    readonly y: number;
}

/** A pane drawn 1:1 at the device's origin: the frame before the first
 * render, and the headless specs'. */
export const UNIT_FRAME: DeviceFrame = { scale: 1, x: 0, y: 0 };

/** Whether two frames place the map's pixels alike. */
export function sameFrame(a: DeviceFrame, b: DeviceFrame | undefined)
    : boolean {
    return b !== undefined && Math.abs(a.scale - b.scale) < 1e-9
        && Math.abs(a.x - b.x) < 1e-6 && Math.abs(a.y - b.y) < 1e-6;
}

/**
 * How many device px wide one map px is in a frame of `scale` device px
 * per pane px: the scale rounded to a whole number, at least 1, so each
 * pixel of a mark's pattern is a whole square of device pixels and the
 * marks and lanes stay as crisp as the original's. The pane's own scale
 * may be fractional (a 125 % or 150 % UI scale); the map's pixels then
 * come out a little smaller or larger than the pane round them (at 1.5,
 * 2 device px, a third larger; at 1.25, 1, a fifth smaller), where a
 * fractional texel would draw some of a ring's lines one device px wide
 * and the rest two. At a whole scale (devicePixelRatio 1 or 2 with the
 * scales at 100 %, or 200 %) the map is the original's, scaled whole.
 */
export function devicePxPerMapPx(scale: number): number {
    return Math.max(1, Math.round(scale));
}

/**
 * The map's pixel grid for one zoom, pan and {@link DeviceFrame}: where
 * the fixed-size marks and the pens' ends go, in the pane (pane px) and in
 * the map container (laid-out units, the container's own coordinates).
 *
 * The rule is the original's (maprings): a system's marks centre on a
 * pixel CORNER, the floor of its pane position, origin + d x scale x
 * (1 + bias) ({@link placementBias}), counted in map px from the pane's
 * top-left, which is first put on a whole device pixel. In a 1:1 frame
 * that is floor(origin + d x k) exactly; in a 2:1 one each map px is a
 * 2 x 2 block of device pixels. Lanes and route lines END on the same
 * corner ({@link end}), so they meet in the ring's middle at every zoom,
 * UI scale and devicePixelRatio.
 */
export class MapPixelGrid implements PenGrid {
    /** Device px per map px ({@link devicePxPerMapPx}). */
    readonly devicePx: number;
    /** One map px in pane px. */
    readonly unit: number;
    /** One map px in laid-out units (the map container's). */
    readonly px: number;
    private readonly k: number;
    /** Map px per pane px. */
    private readonly mapPxPerPanePx: number;
    private readonly originX: number;
    private readonly originY: number;

    /**
     * `zoom` the map container's scale, `origin` its position in the pane
     * (where the laid-out (0, 0) is), `bias` the original's placement
     * bias ({@link placementBias}), `device` where the pane sits on the
     * screen's pixels.
     */
    constructor(readonly zoom = 1,
        origin: { readonly x: number, readonly y: number } = { x: 0, y: 0 },
        bias = 0, readonly device: DeviceFrame = UNIT_FRAME) {
        this.devicePx = devicePxPerMapPx(device.scale);
        this.unit = this.devicePx / device.scale;
        this.px = this.unit / zoom;
        this.k = zoom * (1 + bias);
        this.mapPxPerPanePx = device.scale / this.devicePx;
        this.originX = origin.x;
        this.originY = origin.y;
    }

    /** The pane-px corner the marks of the laid-out point (x, y) centre
     * on. */
    corner(x: number, y: number): [number, number] {
        return [this.axis(this.originX + x * this.k, this.device.x),
            this.axis(this.originY + y * this.k, this.device.y)];
    }

    private axis(pane: number, deviceOrigin: number): number {
        const ratio = this.mapPxPerPanePx;
        const mapPx = Math.floor(ratio === 1 ? pane : pane * ratio);
        const device = Math.round(deviceOrigin) + mapPx * this.devicePx;
        return (device - deviceOrigin) / this.device.scale;
    }

    /** A pane point in laid-out units. */
    private laidOut(paneX: number, paneY: number): [number, number] {
        return [(paneX - this.originX) / this.zoom,
            (paneY - this.originY) / this.zoom];
    }

    /** Where a display object `dx`, `dy` map px from the corner of the
     * laid-out point (x, y) goes, in laid-out units. */
    place(x: number, y: number, dx = 0, dy = 0): [number, number] {
        const [cx, cy] = this.corner(x, y);
        return this.laidOut(cx + dx * this.unit, cy + dy * this.unit);
    }

    /**
     * Where a pen `width` map px wide ends at `system`, in laid-out units:
     * on its corner, so a 2-device-px lane covers the pixel row each side
     * of it, as the ring does; a pen an ODD number of device px wide
     * cannot straddle the corner evenly and goes half a device px right /
     * down, onto the pixels right of / below the corner (the 1 px lanes of
     * the 1:1 original).
     */
    end(system: SystemData, width = 1): [number, number] {
        const [x, y] = scalePos(system.position);
        const [cx, cy] = this.corner(x, y);
        const nudge = (width * this.devicePx) % 2 === 1
            ? 0.5 / this.device.scale : 0;
        return this.laidOut(cx + nudge, cy + nudge);
    }
}

/** One display object kept at a fixed size at a laid-out point. */
interface FixedItem {
    display: PIXI.Container;
    x: number;
    y: number;
    /** Map-px offset from the point's corner, re-read at each layout. */
    offset: () => readonly [number, number];
}

/**
 * Display objects that keep their size in MAP px while the map container
 * they sit in is zoomed: each is scaled by one map px over the zoom and
 * placed at its laid-out point's corner plus a map-px offset
 * ({@link MapPixelGrid}), so a nearest-neighbour pattern lands one texel
 * on each whole block of device pixels (a point half way between two
 * pixels samples every texel edge ambiguously: rows came out doubled and
 * dropped). The corner is the original's: on seal (maprings) each ring's
 * centre corner is the FLOOR of Sol's plus the offset in screen px
 * (Canopus 92.4 px left of Sol at 177.7 %: 93, Alphara 88.9 px right: 88;
 * 15 systems a level, every level). {@link layout} after every zoom AND
 * pan, and whenever the pane moves on the screen's pixels: the snap
 * depends on where the map container and the pane sit.
 */
export class FixedSizeLayer {
    readonly container = new PIXI.Container();
    private readonly items: FixedItem[] = [];
    private grid = new MapPixelGrid();

    /** Adds `display` at laid-out (x, y), `offset` map px from its
     * corner. */
    add(display: PIXI.Container, x: number, y: number,
        offset: () => readonly [number, number] = () => [0, 0]) {
        const item = { display, x, y, offset };
        this.items.push(item);
        this.container.addChild(display);
        this.place(item);
    }

    /** Drops every item (destroying them). */
    clear() {
        this.items.length = 0;
        for (const child of this.container.removeChildren()) {
            child.destroy();
        }
    }

    /** Re-scales and re-places every item on `grid`. */
    layout(grid: MapPixelGrid) {
        this.grid = grid;
        for (const item of this.items) {
            this.place(item);
        }
    }

    private place(item: FixedItem) {
        const [dx, dy] = item.offset();
        item.display.scale.set(this.grid.px);
        item.display.position.set(...this.grid.place(item.x, item.y, dx, dy));
    }
}

/**
 * A container that reports, just before it renders, where it sits on the
 * screen's device pixels ({@link DeviceFrame}) whenever that changed: the
 * first frame it is on screen, a window resize that moves it, a change of
 * the UI or global scale or of devicePixelRatio. `onFrame` may move its
 * children; their transforms are brought up to date before they draw.
 * Renders into a texture (a snapshot of the screen) report nothing.
 */
export class DeviceFrameContainer extends PIXI.Container {
    private frame?: DeviceFrame;

    constructor(private readonly onFrame: (frame: DeviceFrame) => void) {
        super();
    }

    override render(renderer: PIXI.Renderer) {
        if (this.visible && this.renderable && this.worldAlpha > 0
            && !renderer.renderTexture?.current) {
            const t = this.worldTransform;
            const r = renderer.resolution;
            const frame = { scale: t.a * r, x: t.tx * r, y: t.ty * r };
            if (frame.scale > 0 && !sameFrame(frame, this.frame)) {
                this.frame = frame;
                this.onFrame(frame);
                for (const child of this.children) {
                    child.updateTransform();
                }
            }
        }
        super.render(renderer);
    }
}
