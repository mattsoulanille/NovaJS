import { BaseData } from "novadatainterface/base_data";
import { BaseParse } from "./base_parse.js";
import { SpriteSheetData, SpriteSheetFramesData, SpriteSheetImageData, Hull, FrameInfo, ConvexHull, DefaultImageLocation, getDefaultConvexHull } from "novadatainterface/sprite_sheet_data";
import { RledResource } from "../resource_parsers/rled_resource.js";
import type { NovaResources } from "../resource_parsers/resource_holder_base.js";
import { Resource } from "resource_fork/parse";
import { joinPath } from "../posix_path.js";
import { blankRgbaImage, encodePng, RgbaImage } from "../png_encode.js";
import { convexHull, decomposePolygon, Point } from "../hull/convex_decomposition.js";
import { Mask, simplifyPolygon, traceOutline } from "../hull/trace_outline.js";
import {
    HullOverlayMap, overlayFramesForBaseFrame,
} from "./hull_overlay_map.js";


export interface SpriteSheetMulti {
    spriteSheet: SpriteSheetData;
    spriteSheetImage: SpriteSheetImageData;
    spriteSheetFrames: SpriteSheetFramesData;
}

const SHEET_LOOP = 10;

export class DimensionError extends Error { };

/**
 * The packed sheet's geometry: every frame is `singleFrameWidth` x
 * `singleFrameHeight` (the rlëD's own size — a sheet is one resource, so
 * every frame shares it), laid out SHEET_LOOP to a row.
 *
 * The frame height is the frame's HEIGHT. It used to be copied from the
 * width, which is invisible for the square ship sprites but wrong for
 * every non-square rlëD: the stock stations (CC Station nova:2034 is
 * 140x85, Double-Deimos nova:2039 315x200), the hypergates (nova:2063,
 * 53x60), the ground explosion (nova:4006, 50x63). A wide frame in a
 * width x width rect is centred by the sprite anchor (w-h)/2 px above
 * the entity — tens of pixels north of where the ship lands or the
 * shots hit — and a tall one has its bottom rows written past its row
 * block, i.e. cropped (or overwritten by the next row of frames).
 */
export function getWH(frames: Array<RgbaImage>): { singleFrameWidth: number, singleFrameHeight: number, fullPixelWidth: number, fullPixelHeight: number } {
    const singleFrameWidth = frames[0].width;
    const singleFrameHeight = frames[0].height;

    const fullPixelWidth = Math.min(SHEET_LOOP, frames.length) * singleFrameWidth;
    const fullPixelHeight = Math.ceil(frames.length / SHEET_LOOP) * singleFrameHeight;

    return {
        fullPixelHeight,
        fullPixelWidth,
        singleFrameHeight,
        singleFrameWidth
    }
}

/** Packs the frames into one sheet image, SHEET_LOOP frames per row. */
export function buildPNG(frames: Array<RgbaImage>): RgbaImage {
    const { fullPixelHeight, fullPixelWidth, singleFrameHeight, singleFrameWidth } = getWH(frames);

    const outPNG = blankRgbaImage(fullPixelWidth, fullPixelHeight);

    for (let f = 0; f < frames.length; f++) {
        const frame = frames[f];

        // Every frame must fit the row pitch computed from frame 0: a
        // larger one would write into (or past) its neighbours' pixels.
        // An rlëD carries one size for all its frames, so this never
        // fires on decoded game data; it guards the packer's contract.
        if (frame.width != singleFrameWidth || frame.height != singleFrameHeight) {
            throw new DimensionError("Wrong dimensions " + frame.width + " by " + frame.height
                + ". Expected " + singleFrameWidth + " by " + singleFrameHeight + ".");
        }

        const col = f % SHEET_LOOP;
        const row = Math.floor(f / SHEET_LOOP);

        for (let y = 0; y < frame.height; y++) {
            for (let x = 0; x < frame.width; x++) {
                const frameIDX = (frame.width * y + x) << 2;

                const pngIDX = (outPNG.width * y +       // skip to next row of pixels

                    outPNG.width *           // skip to next row of frames
                    singleFrameHeight * row +

                    x +                         // skip to next col of pixels
                    singleFrameWidth * col       // skip to next col of frames
                ) << 2;

                outPNG.data[pngIDX] = frame.data[frameIDX];
                outPNG.data[pngIDX + 1] = frame.data[frameIDX + 1];
                outPNG.data[pngIDX + 2] = frame.data[frameIDX + 2];
                outPNG.data[pngIDX + 3] = frame.data[frameIDX + 3];
                // is there a better way?
            }
        }
    }

    return outPNG;
}


/** A sprite frame's fully-opaque pixels, for hull tracing. */
export function pngMask(png: RgbaImage): Mask {
    return {
        width: png.width,
        height: png.height,
        isFilled: (x, y) => x >= 0 && x < png.width && y >= 0 && y < png.height
            && png.data[(png.width * y + x) * 4 + 3] === 255,
    };
}

/**
 * The opaque pixels of several sprite frames laid on top of each other,
 * each centred in the combined canvas — the same way the display stacks a
 * ship's layers (every sprite in an AnimationGraphic shares one container
 * and is anchored at its own centre).
 *
 * Materialized into a byte array rather than composed as nested
 * predicates because traceOutline probes every pixel several times.
 */
export function unionMask(masks: Mask[]): Mask {
    const width = Math.max(...masks.map(m => m.width));
    const height = Math.max(...masks.map(m => m.height));
    const filled = new Uint8Array(width * height);
    for (const mask of masks) {
        // Integer offsets keep the union deterministic; both of stock
        // Nova's layers are the same even size, so nothing shifts.
        const offsetX = (width - mask.width) >> 1;
        const offsetY = (height - mask.height) >> 1;
        for (let y = 0; y < mask.height; y++) {
            for (let x = 0; x < mask.width; x++) {
                if (mask.isFilled(x, y)) {
                    filled[(y + offsetY) * width + (x + offsetX)] = 1;
                }
            }
        }
    }
    return {
        width, height,
        isFilled: (x, y) => x >= 0 && x < width && y >= 0 && y < height
            && filled[y * width + x] === 1,
    };
}

/**
 * The filled pixels of the mask as points in the hull frame: centred on
 * the mask, y up. Row-major, so the order is a pure function of the mask.
 */
function makeVisibleArray(mask: Mask): Point[] {
    const visibleArray: Point[] = [];
    const originX = mask.width / 2;
    const originY = mask.height / 2;
    for (let y = 0; y < mask.height; y++) {
        for (let x = 0; x < mask.width; x++) {
            if (mask.isFilled(x, y)) {
                visibleArray.push([x - originX, -(y - originY)]);
            }
        }
    }
    return visibleArray;
}

/** Ascending by x, then by y. */
function comparePoints(a: Point, b: Point): number {
    return a[0] - b[0] || a[1] - b[1];
}

/**
 * The convex hull of the mask's filled pixels, or the default box when
 * there are none. The fallback for a sprite whose traced outline cannot
 * be decomposed (makeHull).
 *
 * The vertex order is part of the hashed collision geometry, so it is
 * pinned — see sprite_sheet_stock_identity_test — to: the monotone-chain
 * hull, counterclockwise, starting from the (x, y)-greatest pixel. That
 * holds for EVERY non-empty pixel set (maintainer ruling, tracker #207):
 * a lone pixel is a one-point hull, two pixels (or a collinear run) are
 * the segment between their ends, three make a counterclockwise
 * triangle. Frames with fewer than four opaque pixels — 81 stock frames,
 * sparks and the fade-out tails of explosions — used to be handed back
 * as the pixels themselves in (x, y) order, which hull.js's skip had
 * produced and which for three pixels could be a CLOCKWISE triangle the
 * SAT hit test (which assumes counterclockwise convex polygons) got
 * wrong. Making them real hulls changed the stock digest, and with it
 * PROTOCOL_VERSION (nova's rollback_protocol.ts, 6).
 */
export function makeConvexHull(mask: Mask): ConvexHull {
    const visibleArray = makeVisibleArray(mask);
    if (visibleArray.length === 0) {
        return getDefaultConvexHull();
    }
    if (visibleArray.length === 1) {
        // The monotone chain pops its lone point off both chains; a
        // single pixel is its own hull.
        return visibleArray;
    }
    const hull = convexHull(visibleArray);
    let start = 0;
    for (let i = 1; i < hull.length; i++) {
        if (comparePoints(hull[i], hull[start]) > 0) {
            start = i;
        }
    }
    return [...hull.slice(start), ...hull.slice(0, start)];
}

// Simplification tolerance for the traced pixel outline, in pixels.
const OUTLINE_SIMPLIFY_EPSILON = 1;
// A component may be dented by up to this fraction of the sprite's size
// (with a floor in pixels) before it gets split further.
const CONCAVITY_TOLERANCE_RATIO = 0.05;
const MIN_CONCAVITY_TOLERANCE = 3;
// Keep hitboxes cheap: SAT tests each pair of convex components.
const MAX_HULL_COMPONENTS = 8;

// Approximate convex decomposition (Lien & Amato) of the sprite's pixel
// outline, so concave ships get a hull per protrusion instead of one
// convex hull spanning their notches. Purely deterministic in the sprite
// data; collision geometry must match across clients.
function makeHull(mask: Mask): Hull {
    const outline = traceOutline(mask);
    if (outline) {
        // Same centered, y-up frame as makeVisibleArray.
        const centered = outline.map(([x, y]): Point =>
            [x - mask.width / 2, -(y - mask.height / 2)]);
        const simplified = simplifyPolygon(centered, OUTLINE_SIMPLIFY_EPSILON);
        const tolerance = Math.max(MIN_CONCAVITY_TOLERANCE,
            Math.max(mask.width, mask.height) * CONCAVITY_TOLERANCE_RATIO);
        const components = decomposePolygon(
            simplified, tolerance, MAX_HULL_COMPONENTS);
        if (components.length > 0) {
            return components;
        }
    }
    return [makeConvexHull(mask)];
}

/**
 * One hull per frame of the base sheet, with the shän's always-drawn alt
 * layer (if any) folded in.
 *
 * traceOutline keeps only the LARGEST connected region, so a ship whose
 * base sheet is two disconnected pieces — the Aurora Thunderforge's fore
 * and aft sections — used to get a hull around one piece and nothing
 * else. Unioning the alt drum that visually bridges them also reconnects
 * the silhouette, which is what makes a single traced outline correct
 * again.
 */
export function makeHulls(frames: Array<RgbaImage>,
    overlay?: { frames: Array<RgbaImage>, framesPer: number }): Hull[] {
    if (!overlay || overlay.frames.length === 0) {
        // Byte-for-byte the pre-overlay path: one mask, no compositing.
        return frames.map(frame => makeHull(pngMask(frame)));
    }
    const overlayMasks = overlay.frames.map(pngMask);
    return frames.map((frame, index) => {
        const masks = [pngMask(frame)];
        for (const overlayFrame of overlayFramesForBaseFrame(
            index, overlay.framesPer, overlayMasks.length)) {
            masks.push(overlayMasks[overlayFrame]);
        }
        return makeHull(unionMask(masks));
    });
}

/**
 * The PIXI spritesheet frame table for a packed sheet: one `w x h` rect
 * per frame at its (col, row) slot, with the same geometry buildPNG laid
 * the pixels out in. Only `rled.globalID` is read.
 */
export function buildSpriteSheetFrames(rled: Pick<RledResource, 'globalID'>,
    frames: Array<RgbaImage>): SpriteSheetFramesData {
    const { fullPixelHeight, fullPixelWidth, singleFrameHeight, singleFrameWidth } = getWH(frames);

    const imagePath = joinPath(DefaultImageLocation, rled.globalID + ".png");

    const meta = {
        format: "RGBA8888",
        size: {
            w: fullPixelWidth,
            h: fullPixelHeight
        },
        scale: "1",
        image: imagePath
    }

    const frameInfoObj: { [index: string]: FrameInfo } = {};

    for (let f = 0; f < frames.length; f++) {
        const col = f % SHEET_LOOP;
        const row = Math.floor(f / SHEET_LOOP);

        frameInfoObj[rled.globalID + " " + f + ".png"] = {
            frame: {
                x: col * singleFrameWidth,
                y: row * singleFrameHeight,
                w: singleFrameWidth,
                h: singleFrameHeight
            },
            rotated: false,
            trimmed: false,
            sourceSize: { w: fullPixelWidth, h: fullPixelHeight }
        };
    }

    return {
        frames: frameInfoObj,
        meta
    }
}


/**
 * The pixel work of one sprite sheet: the packed sheet image, the
 * collision hull of every frame (with the hull overlay's frames folded in)
 * and the PIXI frame table. A pure function of the rlëD's pixels, so it
 * can run on any thread and give the same result (the hulls are part of
 * the simulation, rollback_protocol.ts).
 */
export interface SpriteSheetPixels {
    readonly hulls: Hull[];
    readonly image: SpriteSheetImageData;
    readonly frames: SpriteSheetFramesData;
}

/** {@link SpriteSheetPixels} of decoded frames. */
export async function convertSpriteSheet(globalID: string, frames: Array<RgbaImage>,
    overlay?: { frames: Array<RgbaImage>, framesPer: number }): Promise<SpriteSheetPixels> {
    return {
        image: await encodePng(buildPNG(frames)),
        hulls: makeHulls(frames, overlay),
        frames: buildSpriteSheetFrames({ globalID }, frames),
    };
}

/**
 * One sheet's pixel work as data another thread can take: the rlëD's (and
 * its hull overlay's) resource bytes. The browser's bring-your-own-data
 * parse worker hands these to a pool of workers (nova client/byo/
 * sheet_pool.ts): SuperNova Graphics' ships have up to 1296 frames.
 */
export interface SpriteSheetJob {
    readonly globalID: string;
    /** The rlëD resource's data (a copy, so it can be transferred). */
    readonly rled: ArrayBuffer;
    readonly overlay?: { readonly rled: ArrayBuffer, readonly framesPer: number };
}

/** Does a {@link SpriteSheetJob}, on another thread or this one. */
export type SpriteSheetConverter = (job: SpriteSheetJob) => Promise<SpriteSheetPixels>;

function framesOf(rled: ArrayBuffer): Array<RgbaImage> {
    // The decoder reads the resource's data alone (no id space).
    return new RledResource(new Resource("rlëD", 0, "", new DataView(rled)),
        {} as NovaResources).frames;
}

/** Does a {@link SpriteSheetJob} here (what a pool worker runs). */
export function convertSpriteSheetJob(job: SpriteSheetJob): Promise<SpriteSheetPixels> {
    const overlay = job.overlay
        ? { frames: framesOf(job.overlay.rled), framesPer: job.overlay.framesPer }
        : undefined;
    return convertSpriteSheet(job.globalID, framesOf(job.rled), overlay);
}

function copyBytes(view: DataView): ArrayBuffer {
    return view.buffer.slice(view.byteOffset, view.byteOffset + view.byteLength) as ArrayBuffer;
}

function withBase(base: BaseData, pixels: SpriteSheetPixels): SpriteSheetMulti {
    return {
        spriteSheet: { ...base, hulls: pixels.hulls },
        spriteSheetImage: pixels.image,
        spriteSheetFrames: pixels.frames,
    };
}

// Parses SpriteSheet, SpriteSheetImage, and SpriteSheetFrames at the same time
// They are separated from each other due to PIXI.js peculiarities.
export async function SpriteSheetMultiParse(rled: RledResource,
    notFoundFunction: (m: string) => void,
    overlayFrames?: { frames: Array<RgbaImage>, framesPer: number },
): Promise<SpriteSheetMulti> {
    const base: BaseData = await BaseParse(rled, notFoundFunction);
    // `frames` is a getter that re-decodes the whole sheet on every read.
    return withBase(base, await convertSpriteSheet(rled.globalID, rled.frames, overlayFrames));
};

/**
 * SpriteSheetMultiParse bound to the id space's base-image -> alt-image
 * map, so a ship whose hull is split across two sprite layers (the Aurora
 * Thunderforge) gets one collision hull covering both. See
 * hull_overlay_map.ts. With a `converter`, the pixel work goes to it
 * (another thread) as a {@link SpriteSheetJob}, with the same result.
 */
export function SpriteSheetMultiParseClosure(
    overlayMap: Promise<HullOverlayMap>,
    overlayRled: (overlayId: string) => Promise<RledResource | undefined>,
    converter?: SpriteSheetConverter) {
    return async function(rled: RledResource,
        notFoundFunction: (m: string) => void): Promise<SpriteSheetMulti> {
        const entry = (await overlayMap)[rled.globalID];
        let overlay: { rled: RledResource, framesPer: number } | undefined;
        if (entry) {
            const overlayResource = await overlayRled(entry.overlayId);
            if (overlayResource) {
                overlay = { rled: overlayResource, framesPer: entry.framesPer };
            } else {
                notFoundFunction(`rlëD id ${rled.globalID} names hull`
                    + ` overlay ${entry.overlayId}, which is not available.`);
            }
        }
        if (!converter) {
            return SpriteSheetMultiParse(rled, notFoundFunction, overlay
                && { frames: overlay.rled.frames, framesPer: overlay.framesPer });
        }
        const base: BaseData = await BaseParse(rled, notFoundFunction);
        return withBase(base, await converter({
            globalID: rled.globalID,
            rled: copyBytes(rled.data),
            ...(overlay ? {
                overlay: { rled: copyBytes(overlay.rled.data), framesPer: overlay.framesPer },
            } : {}),
        }));
    };
}
