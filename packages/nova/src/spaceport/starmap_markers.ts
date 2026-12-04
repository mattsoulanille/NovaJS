// The star map's fixed-size marks: the system rings, the current system's
// centre, the selection brackets, the pinned-waypoint boxes and the name
// labels. The original draws each of these as the same PIXEL pattern
// whatever the zoom (only its top level, 237 %, has bigger ones), while the
// map's positions scale; so NovaJS draws them as nearest-neighbour sprites
// of those exact patterns, counter-scaled against the map container's zoom
// (FixedSizeLayer). Measured: reference "The star map at each zoom level
// (maprings)".
import * as PIXI from 'pixi.js';
import {
    DEFAULT_PX_PER_UNIT, ORIGINAL_MAP_SCALES,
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
 * in screen px: the ring's centre is the CORNER between its middle pixels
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
 * The name label's offset from the system's point, in screen px. On the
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

/** The top-left offset (screen px) of a mark's pattern from its system's
 * point. */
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
    return PIXI.Texture.fromBuffer(pixels, width, height,
        { scaleMode: PIXI.SCALE_MODES.NEAREST });
}

/** One display object kept at a fixed screen size at a laid-out point. */
interface FixedItem {
    display: PIXI.Container;
    x: number;
    y: number;
    /** Screen-px offset from the point, re-read at each layout. */
    offset: () => readonly [number, number];
}

/**
 * Display objects that keep their SCREEN size while the map container they
 * sit in is zoomed: each is scaled by 1 / zoom and placed at its laid-out
 * point plus a screen-px offset, snapped DOWN to a whole pixel of the
 * map's pane, so a nearest-neighbour pattern lands texel for pixel (a point
 * half way between two pixels samples every texel edge ambiguously: rows
 * came out doubled and dropped). Down, as the original places its rings:
 * on seal (maprings) each ring's centre corner is the FLOOR of Sol's plus
 * the offset in screen px (Canopus 92.4 px left of Sol at 177.7 %: 93,
 * Alphara 88.9 px right: 88; 15 systems a level, every level).
 * {@link layout} after every zoom AND pan: the snap depends on where the
 * map container sits.
 */
export class FixedSizeLayer {
    readonly container = new PIXI.Container();
    private readonly items: FixedItem[] = [];
    private zoom = 1;
    private bias = 0;
    private originX = 0;
    private originY = 0;

    /** Adds `display` at laid-out (x, y), `offset` screen px from it. */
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

    /**
     * Re-scales and re-places every item for the map's `zoom`, the map
     * container sitting at `origin` in the pane (its position: where the
     * laid-out (0, 0) is), the original's placement `bias`
     * ({@link placementBias}).
     */
    layout(zoom: number, origin: { x: number, y: number }, bias = 0) {
        this.zoom = zoom;
        this.bias = bias;
        this.originX = origin.x;
        this.originY = origin.y;
        for (const item of this.items) {
            this.place(item);
        }
    }

    private place(item: FixedItem) {
        const [dx, dy] = item.offset();
        const z = this.zoom;
        const k = z * (1 + this.bias);
        const sx = Math.floor(this.originX + item.x * k) + dx;
        const sy = Math.floor(this.originY + item.y * k) + dy;
        item.display.scale.set(1 / z);
        item.display.position.set((sx - this.originX) / z,
            (sy - this.originY) / z);
    }
}
