import { PlanetData } from "novadatainterface/planet_data";
import { StatusBarData } from "novadatainterface/status_bar_data";
import { Entities, GetEntity, UUID } from "nova_ecs/arg_types";
import { Component } from "nova_ecs/component";
import { Position, wrapNearestDelta } from "nova_ecs/datatypes/position";
import { Vector } from "nova_ecs/datatypes/vector";
import { Optional } from "nova_ecs/optional";
import { MovementState, MovementStateComponent } from "nova_ecs/plugins/movement_plugin";
import {
    TimeResource, TimeScaleResource, TimeSystem,
} from "nova_ecs/plugins/time_plugin";
import { Query } from "nova_ecs/query";
import { System } from "nova_ecs/system";
import * as PIXI from "pixi.js";
import {
    CloakActiveComponent, CloakActiveState, CloakCapability, CloakComponent, deriveCloakScanner,
    DisabledComponent, OutfitsStateComponent, sumOutfitField, ShipDataComponent, TargetComponent,
} from '../nova_plugin/ship/index.js';
import {
    SimulationGameDataResource, SystemIdResource, landable,
} from '../nova_plugin/core/index.js';
import {
    deriveIff, planetBlipColor, planetDisposition, shipBlipColor,
    Disposition, LegalRecordsComponent, TargetCornerStyle,
} from '../nova_plugin/reputation/index.js';
import { ActiveRanksComponent } from "../nova_plugin/ncb/index.js";
import { styleForTarget } from "../nova_plugin/combat/index.js";
import { PlanetComponent, PlanetDataComponent, stellarClearanceFor, StellarBribesComponent } from "../nova_plugin/travel/index.js";
import { DominatedComponent, PlayerShipSelector, MissionsComponent } from '../nova_plugin/player/index.js';
import { SimulationTimeResource } from "./simulation_time.js";
import { StatusBarResource } from "./status_bar_resource.js";
import { MurkOutfitSystem } from "./system_environment_plugin.js";
import { DrawStatusBarTarget } from "./status_bar_target.js";


/**
 * The radar's ONE clock (#358). The original redraws its radar at 4 Hz:
 * in three 60 fps recordings of it (Windows build, 1432 / 3134 / 1733
 * frames) the radar's pixels change only every 15.0 frames — mean period
 * 251.1 / 249.7 / 250.0 ms — blip positions, the centre arrow, the target
 * blip's flash and the sensor static alike, and nothing on it (the player's
 * dot included) changes in between. Everything the radar shows therefore
 * steps on this quantum of REAL time (radarRealTime), never per display
 * frame and never Date.now. Maintainer ruling 2026-10-03: "We can match the
 * 4 per second update frequency."
 *
 * The quantum is REAL time at every game speed: Matthew, 2026-11-29, on the
 * original, "the radar update frequency stays constant between 1x and 2x
 * speed. 2x doesn't make it update twice as many times per real second."
 * So the target flash and the centre arrow's blink, which go one refresh
 * on / one off, keep their 500 ms real period at 2x as well.
 */
export const RADAR_REFRESH_MS = 250;

/** Which radar refresh `time` (real ms, radarRealTime) falls in. */
export function radarRefreshIndex(time: number): number {
    return Math.floor(time / RADAR_REFRESH_MS);
}

/** The radar's real-time clock: unscaled ms since the radar first stepped. */
export interface RadarRealClock {
    /** Real ms accumulated so far. */
    real: number;
    /** The display clock (TimeResource.time) when `real` was last advanced. */
    lastDisplayTime: number | undefined;
}

/**
 * Advances the radar's real-time clock to the display world's clock reading
 * `displayTime` and returns the real ms so far.
 *
 * The display world's TimeResource is the wall clock SCALED by the room's
 * speed (TimeScaleResource: 2 at 2x, #371 R2), so it runs twice as fast as
 * real time at 2x. Dividing each frame's advance by the scale in force for
 * that frame recovers the real elapsed time: TimeSystem adds exactly
 * rawWallDelta * scale, and applyDisplaySpeed changes the scale only between
 * steps, so this step's TimeSystem and this system read the same scale.
 * Deriving it from the display clock (rather than a second Date read) keeps
 * one time source for the display world, so jasmine's mockDate and the
 * specs that set TimeResource directly drive the radar as before. Display
 * only: nothing here reaches the sim or the wire.
 */
export function radarRealTime(clock: RadarRealClock, displayTime: number,
    scale: number): number {
    if (clock.lastDisplayTime !== undefined) {
        const delta = displayTime - clock.lastDisplayTime;
        // A clock that steps backwards (a reset) or a nonsense scale adds
        // nothing rather than rewinding the radar.
        if (delta > 0 && scale > 0) {
            clock.real += delta / scale;
        }
    }
    clock.lastDisplayTime = displayTime;
    return clock.real;
}

/**
 * Whether the radar's blinking elements — the system-centre arrow and the
 * selected target's white flash — are ON in this refresh: one refresh on,
 * one off. The recordings show exactly that: the arrow is drawn for 15
 * frames and absent for 15 (250 ms / 250 ms, a 500 ms period, over ~47
 * blinks), and a targeted blip alternates white / grey on consecutive
 * refreshes. The two were never recorded together, so their relative phase
 * is unmeasured; they share this one.
 */
export function radarBlinkOn(refresh: number): boolean {
    return ((refresh % 2) + 2) % 2 === 0;
}

/** One radar pixel, in radar-local pixel coordinates. */
export type RadarPixel = readonly [number, number];

/**
 * The system-centre arrow's geometry, as fractions of the radar's
 * half-size (min(width, height) / 2), fitted to 22 arrow-visible frames of
 * the original at bearings from -171° to -125° (radar 176 px, half-size 88;
 * the recording is at 2x, one radar pixel = 2x2 capture pixels):
 *  - the shaft is RADIAL — the tail sits on the centre->tip line to within
 *    a pixel at every bearing — and starts a gap out from the player's dot:
 *    tail radius 26.97 ± 0.32 px (27 / 88), tip radius 50.96 ± 0.29 px
 *    (51 / 88);
 *  - the head is an OPEN chevron: two one-pixel strokes back from the tip,
 *    each about 5 px long (endpoints 4-6 px out, pixel rounding) at about
 *    45° either side of the shaft (measured 35-55°);
 *  - every stroke is one radar pixel wide, in the same grey as the ship
 *    blips and stellar rings (capture value 118 vs blips 119-120; the
 *    player's dot reads 249), i.e. the ïntf's dimRadar.
 * Scaled by the radar's size so a non-stock ïntf radar (#205) keeps the
 * proportions.
 */
export const CENTER_ARROW_TAIL = 27 / 88;
export const CENTER_ARROW_TIP = 51 / 88;
export const CENTER_ARROW_HEAD = 5 / 88;

/** The pixels of a one-pixel line between two integer points (Bresenham). */
export function linePixels(x0: number, y0: number, x1: number,
    y1: number): RadarPixel[] {
    const pixels: RadarPixel[] = [];
    const dx = Math.abs(x1 - x0);
    const dy = -Math.abs(y1 - y0);
    const sx = x0 < x1 ? 1 : -1;
    const sy = y0 < y1 ? 1 : -1;
    let err = dx + dy;
    let x = x0;
    let y = y0;
    for (;;) {
        pixels.push([x, y]);
        if (x === x1 && y === y1) {
            return pixels;
        }
        const e2 = 2 * err;
        if (e2 >= dy) {
            err += dy;
            x += sx;
        }
        if (e2 <= dx) {
            err += dx;
            y += sy;
        }
    }
}

/**
 * The radar pixel the player's own dot occupies: the radar's centre,
 * snapped down to a whole pixel (88, 88 on the stock 176 x 176 radar).
 */
export function radarCenterPixel(radarSize: readonly [number, number]):
    RadarPixel {
    return [Math.floor(radarSize[0] / 2), Math.floor(radarSize[1] / 2)];
}

/**
 * The system-centre arrow as whole radar pixels: a radial shaft from
 * CENTER_ARROW_TAIL to CENTER_ARROW_TIP of the radar's half-size along
 * (dx, dy) — the direction to the system centre — and an open two-stroke
 * head. Every endpoint is rounded to a pixel and every stroke rasterised
 * one pixel wide, so the arrow is crisp at any bearing (no anti-aliased
 * half-pixel lines). Empty for a zero direction.
 */
export function centerArrowPixels(dx: number, dy: number,
    radarSize: readonly [number, number]): RadarPixel[] {
    const len = Math.hypot(dx, dy);
    if (!(len > 0)) {
        return [];
    }
    const ux = dx / len;
    const uy = dy / len;
    const [cx, cy] = radarCenterPixel(radarSize);
    const half = Math.min(radarSize[0], radarSize[1]) / 2;
    const at = (r: number) => [Math.round(cx + ux * r * half),
        Math.round(cy + uy * r * half)] as const;
    const [tailX, tailY] = at(CENTER_ARROW_TAIL);
    const [tipX, tipY] = at(CENTER_ARROW_TIP);
    // The head strokes run back from the tip at 45° either side of the
    // shaft: the backward unit vector (-ux, -uy) rotated by ±45°.
    const head = CENTER_ARROW_HEAD * half;
    const s = Math.SQRT1_2;
    const bx = -ux;
    const by = -uy;
    const strokes = [
        [(bx - by) * s, (bx + by) * s],
        [(bx + by) * s, (by - bx) * s],
    ];
    const seen = new Set<string>();
    const pixels: RadarPixel[] = [];
    const add = (line: RadarPixel[]) => {
        for (const p of line) {
            const key = `${p[0]},${p[1]}`;
            if (!seen.has(key)) {
                seen.add(key);
                pixels.push(p);
            }
        }
    };
    add(linePixels(tailX, tailY, tipX, tipY));
    for (const [hx, hy] of strokes) {
        add(linePixels(tipX, tipY, Math.round(tipX + hx * head),
            Math.round(tipY + hy * head)));
    }
    return pixels;
}

/**
 * How far from the SYSTEM CENTRE, px, the player must be before the
 * centre arrow shows: a CIRCLE, not the radar's per-axis span. Reference
 * "The centre arrow's onset (K8 leftover), wave 44": static starts showed
 * the arrow at (2650, 0) and at (2000, 2000) (2,828 px out, 2,000 on each
 * axis) and not at (2400, 0) nor (1700, 1700) (2,404 px out), so the gate
 * is the distance and the onset lies between 2,404 and 2,650 px, well
 * inside the radar's edge. "The centre arrow's onset radius (K8
 * leftover), wave 45" narrowed it: no arrow at rest on (2450 / 2500 /
 * 2550 / 2600, 0), so the onset is 2,601-2,650 px. GUESS 2,625, the middle
 * of that bracket (was 2,500, a GUESS inside 2,404-2,650). Was an
 * either-axis gate at 84 / 88 of the radar's half-span (2,864 px; wave
 * 43's one flight).
 */
export const CENTER_ARROW_RADIUS = 2625;

/**
 * Whether the radar draws its system-centre arrow (blink aside): whenever
 * the system centre (0, 0) is more than CENTER_ARROW_RADIUS away,
 * WHATEVER stellars are on the radar (wave 43, K8: on a port 4,000 px from
 * an empty centre the arrow showed from the first frame, the port's dot
 * under the player's; flying out of a crowded system it appeared while
 * markers and a planet were still on the radar). `toCenter` is the
 * toroidal-nearest offset from the player to the centre. The radius is in
 * world px, not a share of the radar's span (GUESS: only the stock
 * status bar was measured). Squared, so no square root.
 */
export function centerArrowShown(toCenter: { x: number, y: number }):
    boolean {
    return toCenter.x * toCenter.x + toCenter.y * toCenter.y
        > CENTER_ARROW_RADIUS * CENTER_ARROW_RADIUS;
}

/**
 * A ship blip's size in radar pixels. Without a density scanner (oütf
 * ModType 13 — stock Gravimetric Sensors nova:184, Physical Sense
 * nova:252) every ship is one pixel. With one, the Bible's shïp Mass
 * table applies: "1-99 ... small blip on density scanner", "100-199" and
 * "200 and up ... large blip". The recordings agree: without add-ons every
 * tracked ship is 1 px; with Gravimetric Sensors most are 2 x 2 and a few
 * stay 1 px (the two clips show different ships, so the 100-ton threshold
 * is the Bible's, not fitted).
 */
export const DENSITY_SCANNER_LARGE_MASS = 100;
export function shipBlipSize(mass: number | undefined,
    densityScanner: boolean): number {
    return densityScanner && (mass ?? 0) >= DENSITY_SCANNER_LARGE_MASS
        ? 2 : 1;
}

/**
 * How a stellar shows on the radar. The original draws planet-sized
 * planets as a hollow ring, and small planets, EVERY STATION and every
 * wormhole as a filled 2 x 2 dot, both centred on the stellar's radar
 * pixel.
 *
 * MEASURED (reference "K8 stellar radar shape, wave 22", three runs on the
 * original): a stellar flagged a station (spöb Flags 0x0010, "Stellar is a
 * station instead of a planet") is a dot WHATEVER its size: the working
 * hypergate HG-Secundus (flags 0x11, 150 x 150 spïn 2001), Spacedock V
 * (120 px) and kit stations of 72, 104 and 150 px, while the same 104 and
 * 150 px arts as plain planets are rings. A planet goes by size: 72, 87
 * and 88 px planets were dots, 96, 104 and 150 px planets rings. The
 * earlier evidence agrees: Kiniké (112) a ring and Kolan (48) a dot on
 * original_macos_screenshots/space/in_space_2.png; Jupiter (325) and Earth
 * (150) rings, Europa (40) and Mars (48) dots on in_space.png; the Windows
 * recordings' 120 px planet a ring beside the unlandable 53 x 60 gate art
 * (spïn 2063) as a 2 x 2 dot.
 *
 * STELLAR_RING_MIN_SIZE is 96, the smallest measured ring. GUESS: the
 * cut-off lies somewhere in 89-96 px, and a 89-95 px planet is a dot
 * here. No stock stellar has a frame in that gap (the stock sizes jump
 * from 88 to 96), so only a plug-in's art can fall in it.
 *
 * A WORMHOLE (spöb Flags2 0x2000, PlanetData.gate 'wormhole') is a dot
 * too, whatever its size. MEASURED (reference "K8 wormhole on the radar,
 * wave 23"): Enlightenment's (spöb 470, flags 0x21 — land + uninhabited, no
 * station bit — 104 px, over the ring threshold) is a 2 x 2 #808080 dot.
 * So size alone does not decide.
 *
 * WHY THE WORMHOLE FLAG AND NOT 0x0020, which the reference section
 * proposed ("a dot when the stellar is a station OR uninhabited"): Jupiter
 * (spöb 159, 325 px) carries 0x0020 too — and 0x0001 clear — yet it is a
 * RING on the original's in_space.png. So "uninhabited" alone is refuted.
 * The rival "landable AND uninhabited" is refuted too: MEASURED (reference
 * "Hypergates and the radar, wave 24") Spica (spöb 172, Flags 0x21, land +
 * uninhabited, a 120 px planet) is a hollow 4 x 4 RING on the original's
 * radar. So the wormhole flag is the dot's cause. Stock effect: the 24
 * wormholes (23 named "Wormhole" plus "Link", nova:514), all 104 px, ring
 * -> dot.
 *
 * The colour of the dot is not decided here: without IFF every stellar the
 * player may land on is the status bar's dimRadar grey (stock #808080, the
 * measured colour), as rings are; with IFF a wormhole is 'neutral' (landing
 * clearance ignores an uninhabited stellar) and draws yellow — unmeasured
 * for a wormhole (iff_plugin's planetBlipColor).
 *
 * The size is the larger side of the stellar's sprite frame
 * (stellarRadarSize); an unknown size draws a planet as a ring.
 */
export const STELLAR_RING_MIN_SIZE = 96;
export type StellarRadarShape = 'ring' | 'dot';
export function stellarRadarShape(size: number | undefined,
    isStation: boolean, isWormhole = false): StellarRadarShape {
    if (isStation || isWormhole) {
        return 'dot';
    }
    return size !== undefined && size < STELLAR_RING_MIN_SIZE ? 'dot' : 'ring';
}

/** {@link stellarRadarShape} of a stellar's data: its station flag, whether
 * it is a wormhole, and its frame. */
export function planetRadarShape(
    planetData: Pick<PlanetData, 'spriteFrameSize' | 'flags'>
        & { gate?: PlanetData['gate'] }):
    StellarRadarShape {
    return stellarRadarShape(stellarRadarSize(planetData.spriteFrameSize),
        planetData.flags?.isStation ?? false,
        planetData.gate?.kind === 'wormhole');
}

/**
 * The stellar ring's pixels relative to the stellar's radar pixel: a 5 x 5
 * square ring with its corners cut, 12 pixels, one pixel thick — the shape
 * on every unobstructed ring in the Windows recordings (hundreds of
 * frames). The Mac capture in_space.png draws Jupiter's ring 6 x 6 with 16
 * pixels instead; the maintainer's recording is the reference here.
 */
export const STELLAR_RING_PIXELS: readonly RadarPixel[] = [
    [-1, -2], [0, -2], [1, -2],
    [-2, -1], [2, -1],
    [-2, 0], [2, 0],
    [-2, 1], [2, 1],
    [-1, 2], [0, 2], [1, 2],
];

/** A filled size x size blip's pixels, top-left at the blip's pixel. */
export function blipPixels(size: number): RadarPixel[] {
    const pixels: RadarPixel[] = [];
    for (let y = 0; y < size; y++) {
        for (let x = 0; x < size; x++) {
            pixels.push([x, y]);
        }
    }
    return pixels;
}

/**
 * The size of a stellar's sprite for stellarRadarShape: the larger side of
 * one frame of its sprite (PlanetData.spriteFrameSize, the rlëD header),
 * the same size the original's landing zone (planet_plugin.ts's
 * landingRange) and target brackets (K10: a square from max(w, h)) are
 * measured from. Undefined for data without a frame size.
 *
 * It used to be the frame-0 collision hull's extent, which equals the
 * frame for every stock stellar but one graphic: the working hypergates'
 * 42-frame spïn 2001 (150 x 150 frames; HG-Secundus and 18 more), whose
 * frame 0 is the folded gate, about 65 x 60 opaque px drawn left of the
 * frame's centre, so its hull measured 82 (those gates are stations, so
 * they are dots either way). The hull was also unknown until the display
 * had fetched the sprite sheet, so every stellar drew as a ring until then.
 *
 * GUESS: that the original's size rule reads the frame size and not the
 * art's opaque extent. Every measured planet (K8's kit planets reuse stock
 * spïns of 72-150 px) has opaque art that fills its frame, so the two
 * readings are not separated.
 */
export function stellarRadarSize(
    spriteFrameSize: readonly number[] | undefined): number | undefined {
    if (!Array.isArray(spriteFrameSize) || spriteFrameSize.length < 2) {
        return undefined;
    }
    return Math.max(spriteFrameSize[0], spriteFrameSize[1]);
}

/**
 * The radar: the player's bright dot, ship and stellar blips, the blinking
 * system-centre arrow, and — under sensor interference — ppat static.
 */
export class RadarPane {
    private radarScale = new Vector(6000, 6000);

    /**
     * The system's sensor interference (0-100), from the sÿst resource. Zero
     * is a clear radar; 100 is a complete sensor blackout. Static per system,
     * so it is read display-side and never affects the simulation.
     */
    systemInterference = 0;
    /**
     * Interference removed by outfits (the "Radar Interference" outfit
     * modifier, EVN Bible / ResForge outf case 24). A radar-interference
     * outfit hook can raise this to clear up the radar; the effective
     * interference is clamped so it never drops below zero.
     */
    interferenceReduction = 0;
    /**
     * The sensor-static pixel patterns (the ppat resources from Nova
     * Graphics 1). Each radar tick is replaced wholesale by one of these,
     * tiled, with probability interference / 100 — matching the original
     * engine's static, rather than per-blip noise.
     */
    staticTextures: PIXI.Texture[] = [];
    /** Per-build: sized to the ïntf's radar area. */
    private staticSprite?: PIXI.TilingSprite;

    /**
     * `graphics`: the blip graphics; class-owned, so it survives an ïntf
     * reload. Injectable only so node specs (no canvas, so no real
     * PIXI.Graphics) can record what the radar fills.
     */
    constructor(private data: StatusBarData,
        readonly graphics: PIXI.Graphics = new PIXI.Graphics()) { }

    /** The effective interference after outfit reductions, clamped 0-100. */
    private get interference(): number {
        return Math.max(0, Math.min(100,
            this.systemInterference - this.interferenceReduction));
    }

    /**
     * A different ïntf: new data area and colours from the next draw on.
     * The static sprite was sized for the old area and is destroyed by
     * StatusBar.reload with the rest of the outgoing tree.
     */
    reset(data: StatusBarData) {
        this.data = data;
        this.staticSprite = undefined;
    }

    build(parent: PIXI.Container) {
        const radar = this.data.dataAreas.radar;
        [this.graphics.position.x, this.graphics.position.y] = radar.position;
        parent.addChild(this.graphics);
        this.staticSprite = new PIXI.TilingSprite(PIXI.Texture.EMPTY,
            radar.size[0], radar.size[1]);
        [this.staticSprite.position.x, this.staticSprite.position.y] =
            radar.position;
        this.staticSprite.visible = false;
        parent.addChild(this.staticSprite);
    }

    drawRadar(source: Position,
        ships: Iterable<readonly [string, MovementState, ...unknown[]]>,
        planets: Iterable<readonly [string, MovementState, PlanetData,
            ...unknown[]]>,
        /**
         * Per-ship blip colour by uuid. When the map is absent or a ship is
         * missing from it, that blip uses the flat dimRadar colour. DrawRadar
         * fills it in for two reasons (iff_plugin's shipBlipColor): a DISABLED
         * ship is always grey, and — when the player owns an IFF outfit
         * (ModType 14) — every ship takes its disposition's colour (EVN Bible:
         * an IFF outfit overrides the radar colours).
         */
        shipColors?: ReadonlyMap<string, number>,
        /**
         * When set, the toroidal-nearest direction from the player to the
         * system centre. The radar draws its thin grey line arrow
         * (centerArrowPixels) pointing that way — the original's cue that
         * the system centre is off the radar. The DrawRadar system passes
         * this only while the arrow should be visible (centerArrowShown,
         * and the refresh is a blink-ON one); otherwise it is omitted.
         */
        centerArrow?: { x: number, y: number } | null,
        /**
         * The uuid of the ship the player has targeted, passed only on
         * blink-ON refreshes: that ship's blip is drawn in the bright radar
         * colour at its normal size, so the selected target flashes on the
         * radar (Matthew's playtest, 2026-08-15; the recordings show it
         * white at the blip's own 1 or 2 px, alternating with its grey on
         * consecutive refreshes).
         */
        flashTarget?: string | null,
        /**
         * Per-stellar blip colour by uuid. Missing entries fall back to the
         * flat dimRadar grey, the same rule ship blips follow. DrawRadar
         * fills it in (iff_plugin's planetBlipColor) for an unlandable
         * stellar (always grey) and, once the player owns an IFF outfit,
         * with the landing-clearance palette; without IFF every landable
         * stellar, inhabited or not, stays grey (Matthew, 2026-11-21).
         */
        planetColors?: ReadonlyMap<string, number>,
        /**
         * Per-ship blip size in pixels by uuid (shipBlipSize); missing
         * entries are 1 px. DrawRadar fills it in only while the player
         * owns a density scanner.
         */
        shipSizes?: ReadonlyMap<string, number>,
        /**
         * Per-stellar radar shape by uuid (stellarRadarShape); missing
         * entries draw the ring.
         */
        planetShapes?: ReadonlyMap<string, StellarRadarShape>) {
        this.graphics.clear();

        // Interference (0-100) makes sensors unreliable: on each radar tick,
        // with probability interference / 100, the whole radar is replaced by
        // one of the ppat static patterns, tiled — the original engine's
        // behavior. At 100 the radar is pure static (a complete sensor
        // blackout); otherwise this tick draws normally.
        if (this.drawSensorStatic()) {
            return;
        }

        this.drawDot(source, this.data.colors.brightRadar, source);

        for (const [uuid, { position }] of ships) {
            const size = shipSizes?.get(uuid) ?? 1;
            const color = uuid === flashTarget
                ? this.data.colors.brightRadar
                : shipColors?.get(uuid) ?? this.data.colors.dimRadar;
            this.drawDot(position, color, source, size);
        }

        for (const [uuid, { position }] of planets) {
            const color = planetColors?.get(uuid)
                ?? this.data.colors.dimRadar;
            if (planetShapes?.get(uuid) === 'dot') {
                this.drawDot(position, color, source, 2);
            } else {
                this.drawPixels(this.radarPixelOf(position, source),
                    STELLAR_RING_PIXELS, color);
            }
        }

        if (centerArrow) {
            this.drawPixels([0, 0], centerArrowPixels(centerArrow.x,
                centerArrow.y, this.data.dataAreas.radar.size),
                this.data.colors.dimRadar);
        }
    }

    /**
     * The whole radar pixel a world position falls on, relative to the
     * player at the radar's centre pixel. Uses the toroidal-nearest delta
     * so an object just across the loop boundary still blips near the
     * player instead of falling off the far edge; snapped down to a pixel
     * so every blip is crisp.
     */
    private radarPixelOf(position: Position, source: Position): RadarPixel {
        const [w, h] = this.data.dataAreas.radar.size;
        const [cx, cy] = radarCenterPixel([w, h]);
        return [
            cx + Math.floor(wrapNearestDelta(position.x - source.x)
                * w / this.radarScale.x),
            cy + Math.floor(wrapNearestDelta(position.y - source.y)
                * h / this.radarScale.y),
        ];
    }

    /**
     * Fills single radar pixels at `origin` + each offset, clipped to the
     * radar area (a ring at the edge shows only its inside part, as the
     * original's does).
     */
    private drawPixels(origin: RadarPixel, pixels: readonly RadarPixel[],
        color: number) {
        const [w, h] = this.data.dataAreas.radar.size;
        this.graphics.beginFill(color);
        for (const [dx, dy] of pixels) {
            const x = origin[0] + dx;
            const y = origin[1] + dy;
            if (x >= 0 && y >= 0 && x < w && y < h) {
                this.graphics.drawRect(x, y, 1, 1);
            }
        }
        this.graphics.endFill();
    }

    /**
     * Probabilistically replaces this radar tick with static. Returns whether
     * it did, in which case no blips should be drawn.
     */
    private drawSensorStatic(): boolean {
        if (!this.staticSprite || this.staticTextures.length === 0 ||
            Math.random() * 100 >= this.interference) {
            if (this.staticSprite) {
                this.staticSprite.visible = false;
            }
            return false;
        }
        this.staticSprite.texture = this.staticTextures[
            Math.floor(Math.random() * this.staticTextures.length)];
        this.staticSprite.visible = true;
        return true;
    }

    /**
     * A size x size filled blip with its top-left on the position's radar
     * pixel (a 1 px ship, a 2 x 2 large ship or small stellar).
     */
    private drawDot(dotPos: Position, color: number, source: Position,
        size = 1) {
        this.drawPixels(this.radarPixelOf(dotPos, source),
            blipPixels(size), color);
    }
}

/**
 * The radar refresh (radarRefreshIndex) DrawRadar last drew, and the real-
 * time clock it counts refreshes on.
 */
const RadarTime = new Component<{ lastRefresh: number }
    & RadarRealClock>('RadarTime');

/**
 * Whether a ship's cloak takes it off the radar: actively cloaked with a
 * device whose 0x0002 "Visible on radar" bit is CLEAR (EVN Bible, oütf
 * ModType 17; CloakData.hidesFromRadar is that bit inverted). Five of
 * the six stock cloaks set the bit — Fed nova:211, Rebel nova:234/347,
 * Wraith nova:266, Cloaking Organ v1.0 nova:268 — so those ships stay
 * blips; only Cloaking Organ v1.1 nova:269 hides.
 *
 * `cloak` is the ship's CloakComponent, which the display derives from
 * its synced outfits (cloak_display_plugin.ts); the sim never sends it,
 * and before that plugin existed it was always undefined here, so the
 * conservative default hid EVERY cloaked ship. The default stays: a
 * cloak whose data has not cached yet hides until it has.
 *
 * A ship cloaked with NO device of its own (an NPC fleet escort under its
 * leader's area cloak, npc/npc_cloak.ts) is off the radar: reference
 * "Escort cloaking (escortcloak)", 2026-11-28, the fleet with an area-
 * cloaked lead showed one blip, the lead's own (its device is visible on
 * radar), where its control run showed the escorts.
 */
export function radarHidesShip(cloakActive: CloakActiveState | undefined,
    cloak: CloakCapability | undefined): boolean {
    return cloakActive?.active === true
        && (cloak?.canCloak === false || (cloak?.hidesFromRadar ?? true));
}

/**
 * The IFF blip disposition for a target-corner style (hostility.ts's
 * styleForTarget). 'disabled' never reaches here in practice — DrawRadar
 * reads DisabledComponent itself and greys the blip first, the same tier
 * the corners check first — but it maps to the neutral fallback so the
 * mapping is total.
 */
export function blipDisposition(style: TargetCornerStyle): Disposition {
    return style === 'disabled' ? 'neutral' : style;
}

export const DrawRadar = new System({
    name: 'DrawRadar',
    args: [Optional(RadarTime), TimeResource, Optional(TimeScaleResource),
        SimulationTimeResource,
        StatusBarResource, MovementStateComponent,
    new Query([UUID, MovementStateComponent, ShipDataComponent,
        Optional(CloakActiveComponent), Optional(CloakComponent),
        Optional(DisabledComponent), GetEntity] as const),
    new Query([UUID, MovementStateComponent, PlanetDataComponent,
        PlanetComponent] as const),
        SimulationGameDataResource, GetEntity, UUID, Entities,
        PlayerShipSelector, Optional(SystemIdResource)] as const,
    step(radarTime, { time }, timeScale, simTime, statusBar, { position },
        ships, planets, gameData, entity, playerUuid, entities, _player,
        systemId) {
        if (!radarTime) {
            radarTime = {
                lastRefresh: NaN, real: 0, lastDisplayTime: undefined,
            };
            entity.components.set(RadarTime, radarTime);
        }
        // One redraw per RADAR_REFRESH_MS quantum of REAL time, on the
        // quantum boundary: everything below — blip positions, sizes, the
        // static roll, the arrow's direction and blink, the target flash —
        // holds still for the whole quantum, as the original's does, and
        // there are four quanta per real second at 1x and 2x alike.
        const refresh = radarRefreshIndex(
            radarRealTime(radarTime, time, timeScale?.scale ?? 1));
        if (refresh !== radarTime.lastRefresh) {
            // Hide ships that are actively cloaked with a radar-hiding
            // cloak (bit 0x0002 "visible on radar" clear), unless the
            // player has a cloak scanner that reveals cloaked ships on
            // radar (ModVal 0x0001). Builds on the merged interference/
            // static radar. The player's own ship is drawn separately
            // from `source`, so it always shows.
            // Like IFF below, the scanner capability is derived here from
            // the player's delta-synced outfits: CloakScannerComponent is a
            // sim-side provider output that never crosses the bridge, so
            // reading it off the mirrored entity always came back empty.
            const scannerOutfits =
                entity.components.get(OutfitsStateComponent);
            const revealsCloaked = scannerOutfits
                ? deriveCloakScanner(scannerOutfits, gameData)
                    ?.revealsOnRadar === true
                : false;
            const visibleShips = revealsCloaked ? ships : ships.filter(
                ([, , , cloakActive, cloak]) =>
                    !radarHidesShip(cloakActive, cloak));

            // IFF (ModType 14): when the player owns an IFF outfit, colour
            // each ship's blip by how it stands toward the player. Without
            // IFF, or before govt data caches, blips stay the flat dim colour.
            // The capability is derived here from the player's (delta-synced)
            // outfits rather than read off a component: the radar runs in the
            // display world, and IffComponent lives only in the sim worker.
            //
            // THE COLOUR IS THE TARGET BRACKETS' (hostility.ts's
            // styleForTarget), read whole, so a blip and the corners around
            // the same ship cannot disagree: own flock green; a ship this
            // player has BOUGHT OFF (beg for mercy) neutral while the
            // reprieve holds (Matthew: "its IFF should become neutral
            // again"); a ship attacking the player red; and otherwise red
            // only for a ship that would attack the player ON SIGHT — a
            // warship or interceptor of a hostile govt, never a trader of
            // one (reference K9; Matthew, 2026-11-23: "IFF bracket colors
            // correspond to hostility regardless of govt's stance").
            // Judged on the MIRRORED SIM CLOCK, which is what stamped
            // the aggression log; this world's TimeResource is wall-clock
            // epoch ms and would call every aggression expired.
            //
            // DISABLED ships (DisabledComponent — real, serializer-registered
            // sim state, so it is here in the display world) are GREY with or
            // without IFF, ahead of hostile red: dead in space is a fact about
            // the ship, not about the pilot, exactly as the gray corner set
            // reads it.
            const playerOutfits = entity.components.get(OutfitsStateComponent);
            const hasIff = playerOutfits
                ? deriveIff(playerOutfits, gameData)?.hasIff === true : false;
            const getEntity = (id: string) => entities.get(id);
            const shipColors = new Map<string, number>();
            for (const [uuid, , , , , disabled, shipEntity] of visibleShips) {
                const color = shipBlipColor(
                    hasIff && disabled === undefined && uuid !== playerUuid
                        ? blipDisposition(styleForTarget(uuid, shipEntity,
                            playerUuid, entity, gameData, getEntity,
                            simTime.time, systemId))
                        : 'neutral',
                    hasIff, disabled !== undefined);
                if (color !== undefined) {
                    shipColors.set(uuid, color);
                }
            }
            // Stellars are coloured by LANDING CLEARANCE: neutral (you may
            // land) yellow, forbidden orange, hostile red — one reading of
            // the ONE clearance predicate the landing gate and the comm
            // dialog use (stellar_clearance.ts), so a blip can never promise
            // a landing the gate refuses — under the same IFF gate as ships
            // (without IFF every landable stellar, inhabited or not, stays
            // the flat dimRadar grey: Matthew, "Inhabited planets should
            // still show up grey until the player has an iff sensor").
            // UNLANDABLE stellars (Jupiter, scenery worlds, dead gates —
            // landable.ts) are GREY with or without IFF: that is a fact
            // about the stellar, not about the pilot.
            const planetRecords = entity.components.get(LegalRecordsComponent);
            const bribes = entity.components.get(StellarBribesComponent);
            const shipData = entity.components.get(ShipDataComponent);
            const planetRanks = entity.components.get(ActiveRanksComponent);
            const planetMissions = entity.components.get(MissionsComponent);
            const planetDominated = entity.components.get(DominatedComponent);
            const planetColors = new Map<string, number>();
            for (const [uuid, , planetData, planet] of planets) {
                const isLandable = landable(planetData);
                const clearance = (hasIff && isLandable)
                    ? stellarClearanceFor({
                        planetData, gameData, records: planetRecords,
                        shipData, outfits: playerOutfits, bribes,
                        ranks: planetRanks, missions: planetMissions,
                        dominated: planetDominated,
                        // Bribe expiries are SIM-clock stamps (0-based
                        // logical time); this world's TimeResource is the
                        // wall clock, ~50 years past every expiry.
                        planetId: planet.id, systemId, now: simTime.time,
                    })
                    : { cleared: true } as const;
                const color = planetBlipColor(
                    planetDisposition(clearance, isLandable), hasIff);
                if (color !== undefined) {
                    planetColors.set(uuid, color);
                }
            }
            // System-center arrow: once the system centre (0, 0) is more
            // than CENTER_ARROW_RADIUS away, the original blinks a thin grey
            // line arrow out from the player's dot toward it — one refresh on, one off
            // (centerArrowPixels) — whatever stellars are still on the
            // radar (centerArrowShown; reference K8, waves 43-44). Blinks on
            // the radar's own refresh clock (radarBlinkOn).
            const toCenter = {
                x: wrapNearestDelta(0 - position.x),
                y: wrapNearestDelta(0 - position.y),
            };
            const blinkOn = radarBlinkOn(refresh);
            const centerArrow = (blinkOn
                && centerArrowShown(toCenter))
                ? toCenter : null;
            // Density scanner (oütf ModType 13): ship blips sized by hull
            // mass. Derived from the player's delta-synced outfits, like
            // IFF above; display-only.
            const densityScanner = playerOutfits
                ? (sumOutfitField(playerOutfits, gameData,
                    o => o.densityScanner ? 1 : 0) ?? 0) > 0
                : false;
            const shipSizes = new Map<string, number>();
            if (densityScanner) {
                for (const [uuid, , shipData] of visibleShips) {
                    shipSizes.set(uuid,
                        shipBlipSize(shipData.physics.mass, true));
                }
            }
            // Planet-sized planets are rings; small planets, every station
            // and every wormhole 2 x 2 dots (planetRadarShape: the spöb's
            // station flag, its gate kind and its sprite frame size, staged
            // with its PlanetData, so known from the first refresh).
            const planetShapes = new Map<string, StellarRadarShape>();
            for (const [uuid, , planetData] of planets) {
                planetShapes.set(uuid, planetRadarShape(planetData));
            }
            // The selected target flashes on blink-ON refreshes.
            const targetUuid = entity.components.get(TargetComponent)?.target;
            statusBar.radar.drawRadar(position, visibleShips, planets, shipColors,
                centerArrow,
                targetUuid && blinkOn ? targetUuid : null,
                planetColors, shipSizes, planetShapes);
            radarTime.lastRefresh = refresh;
        }
    },
    // #156 pin (shared: OutfitsState, ShipControl, SimulationGameData):
    // StatusBarPlugin registers after SystemEnvironmentPlugin.
    // TimeSystem: the refresh clock reads this frame's display time (by
    // name alone, "DrawRadar" sorted before "time" and lagged a frame).
    after: [MurkOutfitSystem, TimeSystem],
});

/**
 * Feeds the interference-mod outfits (oütf ModType 24) into the radar: sums
 * the player ship's owned outfits' interferenceReduction and writes it to the
 * status bar. The Bible: "Subtracts the value in ModVal from the current star
 * system's Interference value when calculating how fuzzy to make the radar."
 * Display-only (interference never affects the simulation), so this reads the
 * player's outfits directly. A stock Sensor Boost (nova:203) clears 20
 * interference; several stack. Runs every step so buying/selling updates it.
 */
export const DrawStatusBarInterference = new System({
    name: 'DrawStatusBarInterference',
    args: [StatusBarResource, OutfitsStateComponent,
        SimulationGameDataResource, PlayerShipSelector] as const,
    step(statusBar, outfits, gameData) {
        const reduction = sumOutfitField(
            outfits, gameData, o => o.interferenceReduction);
        if (reduction !== undefined) {
            statusBar.radar.interferenceReduction = reduction;
        }
    },
    // #156 pin (shared: *): StatusBarPlugin's registration order.
    after: [DrawStatusBarTarget],
});
