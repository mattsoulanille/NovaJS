// Government territory on the star map (Show Borders): how explored
// systems and the governments that own them become the shaded political
// regions of ui_screenshots/original_macos_screenshots/map/govt_borders.png.
//
// WHO RADIATES:
//
//  * Each explored system with a government and an INHABITED stellar
//    radiates territory.
//  * Only EXPLORED systems claim territory: the unexplored Federation
//    system HJG-0637 sits in a dark channel 25 px from its own blob's edge
//    in govt_borders.png.
//  * And only INHABITED ones — systems holding at least one stellar with
//    spöb Flags 0x0020 clear (landable.ts systemHasInhabitedStellar).
//    HJG-1034 and Procyon are explored Federation systems drawn light grey
//    (landable but uninhabited stellars only), and the capture is dark
//    where only they would reach.
//    Habitation, NOT a port: this is where the border rule parts from the
//    blue-dot rule (starmap_draw.ts systemDotColor, landable.ts isPort).
//    Measured on the original (docs/reference_experiments.md, "M5
//    leftover: which systems radiate borders"): an explored system whose
//    only stellar is inhabited but unlandable (Flags 0x0002) draws a light
//    grey dot yet radiates a full disc; an explored system with no stellar
//    radiates nothing; an unexplored one with a port radiates nothing. In
//    the stock data that corner is the four Wraith systems (sÿst
//    510/521/582/593).
//    A GATE is nobody, though it clears 0x0020: an explored major-govt
//    system whose only stellar is a hypergate radiates nothing (reference
//    "Map borders: who radiates (borders)"). So stock Korell (Vell-os,
//    HG-V0b its only inhabited stellar) draws no border, as the original
//    shows with ARPIA loaded.
//  * Flags2 0x0004 ("this govt's systems don't affect the political
//    boundaries") claims nothing — the caller returns no owner for it.
//
// THE FADE, measured on the original at all seven map zooms (reference
// "Map borders: the fade by zoom (borderfade)": isolated systems of three
// colours, a major and a minor gövt, pairs, a triangle and two-govt
// overlaps, every pixel compared with a borders-off shot). It lives in
// SCREEN pixels: on a map drawn at s screen px per map unit, a system's
// territory reaches R px and has, d px from the system, the strength
//
//     strength(d) = (R² - d²) / (K s),   capped at 1 (full strength),
//
// with R = TERRITORY_RADIUS (61.4) map units x s, cut to whole 2 px blocks
// (the original evaluates the field once per 2 x 2 screen px: 144, 108,
// 80, 60, 46, 34, 24 px at its seven zooms), and K = TERRITORY_FADE
// (5000). A minor gövt has both R and K s halved (MINOR_TERRITORY_SCALE):
// reach 72 ... 12 px. So near the edge the strength climbs 2R / (K s) ~
// 0.025 per px whatever the zoom (a teal level every ~3.3 px, red's every
// ~2.6), while the peak R² / (K s) ~ 0.75 s grows with the zoom: a major
// system reaches full strength at the default zoom and above (1.78 px per
// unit: teal's full #186363 out to 55 px, its faintest level from 105
// px, where the old fit in map units gave 59 and 106), but zoomed
// out it never gets there (1.333: 0.96 of full, teal's #105a63; 1.0: 0.72,
// #10424a; 0.42: 0.27), and a minor peaks at half a major (green level 10
// of 15 at the default zoom, 7 at 1.333, 5 at 1.0). Fitted over 1.5 M
// shaded pixels of seal shots at all seven zooms: 92% exact in every
// channel's 5-bit level, 99.5% within one level (a band edge a pixel off,
// mostly the 2 x 2 blocks); K = 4950 or 5050 drops it to 88-89%.
//  * Full strength is HALF the gövt Color: Federation #2c2caf shades to
//    #101052, and the fade walks down #10104a, #101042, #080839, ... — the
//    values of a 16-bit (5 bits per channel) screen, FLOORED: 0.5 x 175 =
//    87.5 is level 10 = #52, 0.5 x 44 = 22 is level 2 = #10. A strength s
//    scales every channel: level = floor(0.5 x s x channel x 31 / 255).
//  * Where several systems' territory overlaps, a pixel takes the colour
//    of the STRONGEST system there, not the sum, nor each channel's max:
//    the channel between two teal systems 90 units apart is just each
//    one's own falloff, and where a teal and a red territory meet the
//    pixel is all teal or all red (per-channel max would mix them). Within
//    one government that is a union of soft discs; between two it puts the
//    boundary where their strengths meet, UNCAPPED: two majors 70 units
//    apart part on their bisector even where both are at full strength.
//  * MINOR governments (gövt Flags2 0x0002, "considered minor for the
//    purposes of drawing the political boundaries") are drawn at
//    MINOR_TERRITORY_SCALE of the radius, which halves their peak too, and
//    otherwise compete like anyone: a lime minor 50 units from a teal major
//    shows lime around its own system, where it is the stronger, and teal
//    beyond. Inside a major's full-strength territory a minor never wins:
//    govt_borders.png's Nesre Secundus (Roughnecks, the Federation's
//    colour) and Tuatha (Wild Geese, dark green) add nothing visible.
//
// THE RENDERING. The fade is quantized anyway (5-bit levels), so instead of
// rasterizing a field the territory is painted as concentric opaque discs,
// one per colour change (where ANY channel steps a level — green and blue
// of a teal step at slightly different radii), and the "strongest wins"
// rule falls out of the painter's algorithm: every disc of every system is
// painted in order of increasing strength, so each point ends up the colour
// of the strongest level covering it (a system whose territory meets
// another owner's gets extra discs, withBoundarySteps, so the two part in
// a smooth line). Because the fade is in screen pixels,
// the discs depend on the zoom: SystemGraph repaints them whenever the zoom
// changes (panning only moves them). (The original repaints its border
// layer on a zoom step or a Show Borders, but NOT when Find re-centres the
// map: its old borders then stay where they were drawn. Not reproduced.)
import * as PIXI from 'pixi.js';
import { BASE_SCALE } from "./starmap_viewport.js";

/** How far a major system's territory reaches, in map units, before the
 * reach is cut to whole 2 px blocks ({@link territoryReachPx}). */
export const TERRITORY_RADIUS = 61.4;
/** The fade's constant K (see the header): strength (R² - d²) / (K s). */
export const TERRITORY_FADE = 5000;
/** A minor gövt's territory, relative to a major's: its reach and the K
 * it divides by (so its peak is half a major's). */
export const MINOR_TERRITORY_SCALE = 0.5;
/** Full-strength shading as a fraction of the gövt Color. */
export const TERRITORY_STRENGTH = 0.5;

/** Who owns a system's territory. */
export interface TerritoryOwner {
    /** The gövt Color, 0xRRGGBB. */
    color: number;
    /** gövt Flags2 0x0002: drawn at {@link MINOR_TERRITORY_SCALE}. */
    minor: boolean;
}

/** One system's claim, at its laid-out (BASE_SCALE) map position. */
export interface TerritorySite extends TerritoryOwner {
    x: number;
    y: number;
}

/** One opaque disc of the painted territory. */
export interface TerritoryDisc {
    x: number;
    y: number;
    /** Laid-out radius. */
    radius: number;
    color: number;
    /** The disc's territory strength (the paint order): 0..1, or more
     * past full strength where owners meet (withBoundarySteps). */
    strength: number;
    minor: boolean;
}

/** A 0..255 channel value as a 16-bit screen shows it: 5 bits, floored,
 * expanded back the way the Mac does ((v << 3) | (v >> 2)). */
function to5Bit(value: number): number {
    // The epsilon keeps a value that is exactly on a level in real numbers
    // (territoryDiscs asks for exactly level j) from flooring to j - 1
    // when the float arithmetic lands a hair under.
    const level = Math.max(0, Math.min(31,
        Math.floor(value * 31 / 255 + 1e-9)));
    return (level << 3) | (level >> 2);
}

/** A gövt Color scaled by `strength` and quantized to 5 bits/channel. */
export function territoryShade(color: number, strength: number): number {
    const scale = TERRITORY_STRENGTH * strength;
    return to5Bit(((color >> 16) & 0xff) * scale) << 16
        | to5Bit(((color >> 8) & 0xff) * scale) << 8
        | to5Bit((color & 0xff) * scale);
}

/**
 * How far a system's territory reaches on screen, in screen px, at
 * `pxPerUnit` screen px per map unit: {@link TERRITORY_RADIUS} map units,
 * cut to whole 2 px blocks (the original works on a half-resolution grid:
 * its reach is 144, 108, 80, 60, 46, 34 and 24 px at its seven zooms, 72
 * ... 12 for a minor).
 */
export function territoryReachPx(pxPerUnit: number, minor: boolean): number {
    return 2 * Math.floor(TERRITORY_RADIUS * pxPerUnit
        * (minor ? MINOR_TERRITORY_SCALE : 1) / 2);
}

/** The divisor of a system's fade, K s (x {@link MINOR_TERRITORY_SCALE}
 * for a minor), in screen px². */
function fadeDivisor(pxPerUnit: number, minor: boolean): number {
    return TERRITORY_FADE * pxPerUnit * (minor ? MINOR_TERRITORY_SCALE : 1);
}

/**
 * The territory strength (0..1) a system exerts `distancePx` SCREEN px
 * from it when the map draws `pxPerUnit` screen px per map unit:
 * (R² - d²) / (K s), capped at 1 (see the header).
 */
export function territoryStrength(distancePx: number, pxPerUnit: number,
    minor = false): number {
    const reach = territoryReachPx(pxPerUnit, minor);
    if (distancePx >= reach) {
        return 0;
    }
    return Math.min(1, (reach * reach - distancePx * distancePx)
        / fadeDivisor(pxPerUnit, minor));
}

/**
 * The strengths (0..1, ascending) at which some channel of `color`'s shade
 * steps up a 5-bit level: where the painted colour changes. Every channel
 * counts, not just the brightest: ARPIA's #33cdcf has green (0xcd) a hair
 * dimmer than blue (0xcf), so green's levels arrive a hair AFTER blue's.
 * Sampling the shade only at blue's steps caught green one level short in
 * every band, which rimmed the blob in navy (#000008, #000810, ...) where
 * the original's fade stays teal (#000808, #001010, ...: reference
 * borders_original_residio_1130.png).
 */
function shadeSteps(color: number): number[] {
    const steps: number[] = [];
    for (const shift of [16, 8, 0]) {
        // How many 5-bit steps this channel climbs at full strength, as a
        // fraction (the last step may be partial).
        const climb = ((color >> shift) & 0xff) * TERRITORY_STRENGTH * 31 / 255;
        for (let level = 1; level <= Math.floor(climb); level++) {
            steps.push(level / climb);
        }
    }
    steps.sort((a, b) => a - b);
    // Channels whose levels coincide (a grey, or equal channels like the
    // Federation's red and green) need one disc, not two.
    return steps.filter((s, i) => i === 0 || s - steps[i - 1] > 1e-9);
}

/**
 * The discs that paint `sites`' territory at `pxPerUnit` screen px per map
 * unit (BASE_SCALE x the view's zoom), IN PAINT ORDER: from the weakest
 * level to the strongest, whoever's they are. One disc per colour change of
 * a site's fade: it ends where the strength first reaches a channel's next
 * 5-bit level ({@link shadeSteps}), and its colour is the shade at that
 * strength; a level the site's peak (R² / K s) never reaches gets no
 * disc.
 */
export function territoryDiscs(sites: readonly TerritorySite[],
    pxPerUnit: number): TerritoryDisc[] {
    const discs: TerritoryDisc[] = [];
    // Screen px -> laid-out units.
    const toLaidOut = BASE_SCALE / pxPerUnit;
    const reaches = sites.map(site => territoryReachPx(pxPerUnit, site.minor));
    sites.forEach((site, i) => {
        const color = site.color & 0xffffff;
        const reach = reaches[i];
        const divisor = fadeDivisor(pxPerUnit, site.minor);
        const steps = meetsAnotherOwner(sites, reaches, i, pxPerUnit)
            ? withBoundarySteps(shadeSteps(color), reach * reach / divisor)
            : shadeSteps(color);
        for (const strength of steps) {
            // s(d) = strength  <=>  d² = R² - strength K s.
            const squared = reach * reach - strength * divisor;
            if (squared < 0) {
                break;
            }
            discs.push({
                x: site.x,
                y: site.y,
                radius: Math.sqrt(squared) * toLaidOut,
                color: territoryShade(color, Math.min(1, strength)),
                strength,
                minor: site.minor,
            });
        }
    });
    // A disc stands for a band of strengths, so two systems whose discs
    // start at the same strength tie though one is really the stronger
    // there (finer between owners: BOUNDARY_STEPS). A tie goes to the
    // major gövt (its disc is painted last): the original shows no green
    // at all beside the test kit's map hub, where the green minor is
    // weaker everywhere. Array.prototype.sort is stable: other ties keep
    // site order.
    return discs.sort((a, b) => (a.strength - b.strength)
        || (Number(b.minor) - Number(a.minor)));
}

/**
 * Extra strengths at which a system whose territory meets another owner's
 * gets a disc (of its band's colour): the painter compares two owners
 * only where a disc starts, so with discs only at colour changes their
 * boundary would scallop by up to a band (the two fades step at different
 * strengths: teal every 1/12.5, red every 1/15.5) where the original's is
 * a smooth curve. 1/48 keeps it within about a pixel. They go on past
 * full strength (the uncapped (R² - d²) / (K s), up to the peak): where
 * two owners are both at full strength the original still splits them
 * where the uncapped strengths meet — two majors' bisector, straight at
 * every zoom (seal br_fade2 zqtrl at 237 %: x = 437, the midpoint).
 */
const BOUNDARY_STEPS = 48;

/** `steps` (ascending) merged with every 1/{@link BOUNDARY_STEPS} up to
 * `peak`. */
function withBoundarySteps(steps: readonly number[], peak: number): number[] {
    const merged = [...steps];
    for (let k = 1; k / BOUNDARY_STEPS <= peak; k++) {
        merged.push(k / BOUNDARY_STEPS);
    }
    merged.sort((a, b) => a - b);
    return merged.filter((s, i) => i === 0 || s - merged[i - 1] > 1e-9);
}

/** Whether site `i`'s territory reaches into that of a system with a
 * different owner (another colour, or minor against major). */
function meetsAnotherOwner(sites: readonly TerritorySite[],
    reaches: readonly number[], i: number, pxPerUnit: number): boolean {
    const site = sites[i];
    const toPx = pxPerUnit / BASE_SCALE;
    return sites.some((other, j) => j !== i
        && ((other.color & 0xffffff) !== (site.color & 0xffffff)
            || other.minor !== site.minor)
        && Math.hypot(other.x - site.x, other.y - site.y) * toPx
        < reaches[i] + reaches[j]);
}

/**
 * The colour the painted territory shows at a laid-out point (black where
 * none reaches): the last disc in paint order that covers it. What
 * {@link drawTerritory} puts on screen, as data — for specs.
 */
export function territoryColorAt(discs: readonly TerritoryDisc[],
    x: number, y: number): number {
    let color = 0;
    for (const disc of discs) {
        if (Math.hypot(x - disc.x, y - disc.y) <= disc.radius) {
            color = disc.color;
        }
    }
    return color;
}

/** Paints `sites`' territory into `graphics` (cleared first) for a map
 * drawn at `pxPerUnit` screen px per map unit. */
export function drawTerritory(graphics: PIXI.Graphics,
    sites: readonly TerritorySite[], pxPerUnit: number) {
    graphics.clear();
    graphics.lineStyle(0);
    // TERRITORY_DROP_PX, in laid-out units at this scale.
    const drop = TERRITORY_DROP_PX * BASE_SCALE / pxPerUnit;
    for (const disc of territoryDiscs(sites, pxPerUnit)) {
        graphics.beginFill(disc.color);
        graphics.drawCircle(disc.x, disc.y + drop, disc.radius);
        graphics.endFill();
    }
}

/**
 * How far below its system's dot the original centres a territory, in
 * screen px: its blobs sit a pixel low (its half-resolution grid). The
 * seal shots' red blob reaches 140 px above the system and 141 below at
 * 237 %, and NovaJS's crops match 8-11 points more of their pixels
 * exactly shifted down by 1 px (no better by 2, none sideways).
 */
export const TERRITORY_DROP_PX = 1;
