/**
 * One unit of smooth-rotation work (smooth_rotation.ts): every in-between
 * frame of ONE heading gap of a ship's graphic, for every layer and every
 * sprite set at once, so the hull, its engine glow, running lights,
 * weapon flash and alt image always switch to their in-betweens on the
 * same display frame and stay aligned.
 *
 * The flow is estimated on the hull (the base layer) only and the same
 * motion is applied to every other layer: a glow or a light has little
 * texture of its own to match, and it must move exactly as the hull it is
 * painted on. Each base set (a spinning Leviathan's ring positions, an
 * Argosy's fold poses) gets its own flow; a layer set the base does not
 * have (an alt image with more sets than the hull) uses base set 0's.
 * A ship whose sets cycle has its in-betweens warped from the nearer frame
 * only (job.sources 'nearer'), so its moving part stays crisp.
 *
 * Pure: frames in, premultiplied bytes out. Runs in the worker
 * (smooth_rotation_worker.ts) and in the node specs.
 */
import {
    estimatePlaneFlow, FlowField, interpolatePlanes, InterpolationSources,
    opaqueBounds, Plane, PixelRect, reframeFlow, RgbaImage, toPlane,
    writePremultipliedBytes,
} from "./rotation_flow.js";

/** A loaded sprite sheet: its pixels (straight alpha) and frame rects. */
export interface SheetPixels {
    readonly image: RgbaImage;
    readonly rects: readonly PixelRect[];
}

export interface GapJobLayer {
    /** The shän layer ('baseImage', 'glowImage', ...). */
    readonly name: string;
    readonly sheet: string;
    /** First frame of each of this layer's sets. */
    readonly starts: readonly number[];
    /** For each start, the base layer set start whose flow it takes. */
    readonly baseStarts: readonly number[];
}

export interface GapJob {
    /** Frames a turn in every set. */
    readonly framesPer: number;
    /** In-between positions a gap is cut into (steps - 1 in-betweens). */
    readonly steps: number;
    /** Which gap: from frame `gap` to `gap + 1` of each set. */
    readonly gap: number;
    /** The sheet the flow is estimated on (the hull). */
    readonly flowSheet: string;
    readonly layers: readonly GapJobLayer[];
    /**
     * Which frames each in-between is made of (rotation_flow.ts
     * InterpolationSources); 'both' when absent. 'nearer' for a ship whose
     * sets cycle (smooth_rotation.ts SmoothRotationOptions).
     */
    readonly sources?: InterpolationSources;
}

export interface GapEntry {
    /** The set start this entry belongs to. */
    readonly start: number;
    /** The full frame size the textures stand for. */
    readonly frameWidth: number;
    readonly frameHeight: number;
    /** Where the stored pixels sit in the frame (empty: all transparent). */
    readonly rect: PixelRect;
    /** steps - 1 frames of rect.width x rect.height premultiplied RGBA,
     * one above the other, the first nearest frame `gap`. */
    readonly pixels: Uint8Array;
}

export interface GapResult {
    readonly layers: ReadonlyArray<{
        readonly name: string;
        readonly entries: readonly GapEntry[];
    }>;
}

/** Frame `index` of a sheet as an RgbaImage (a copy). */
export function cutFrame(sheet: SheetPixels, index: number): RgbaImage {
    const r = sheet.rects[index];
    const src = sheet.image;
    const data = new Uint8ClampedArray(r.width * r.height * 4);
    for (let y = 0; y < r.height; y++) {
        const from = ((r.y + y) * src.width + r.x) * 4;
        data.set(src.data.subarray(from, from + r.width * 4), y * r.width * 4);
    }
    return { width: r.width, height: r.height, data };
}

export function computeGapJob(job: GapJob,
    sheets: ReadonlyMap<string, SheetPixels>): GapResult {
    const flowSheet = sheets.get(job.flowSheet);
    if (!flowSheet) {
        throw new Error(`smooth rotation: sheet ${job.flowSheet} not loaded`);
    }
    const stepAngle = 2 * Math.PI / job.framesPer;
    const next = (job.gap + 1) % job.framesPer;
    const flows = new Map<number, { ab: FlowField, ba: FlowField }>();
    const flowFor = (baseStart: number) => {
        let f = flows.get(baseStart);
        if (!f) {
            const a = toPlane(cutFrame(flowSheet, baseStart + job.gap));
            const b = toPlane(cutFrame(flowSheet, baseStart + next));
            f = {
                ab: estimatePlaneFlow(a, b, { stepAngle }),
                ba: estimatePlaneFlow(b, a, { stepAngle: -stepAngle }),
            };
            flows.set(baseStart, f);
        }
        return f;
    };
    const layers = job.layers.map(layer => {
        const sheet = sheets.get(layer.sheet);
        if (!sheet) {
            throw new Error(`smooth rotation: sheet ${layer.sheet} not loaded`);
        }
        const entries = layer.starts.map((start, k): GapEntry => {
            const a = toPlane(cutFrame(sheet, start + job.gap));
            const b = toPlane(cutFrame(sheet, start + next));
            const flow = flowFor(layer.baseStarts[k]);
            const ab = reframeFlow(flow.ab, a.width, a.height);
            const ba = reframeFlow(flow.ba, a.width, a.height);
            const frames: Plane[] = [];
            for (let s = 1; s < job.steps; s++) {
                frames.push(interpolatePlanes(a, b, ab, ba, s / job.steps,
                    job.sources ?? 'both'));
            }
            const rect = opaqueBounds(frames);
            const size = rect.width * rect.height * 4;
            const pixels = new Uint8Array(size * frames.length);
            frames.forEach((plane, i) =>
                writePremultipliedBytes(plane, rect, pixels, i * size));
            return {
                start, frameWidth: a.width, frameHeight: a.height, rect,
                pixels,
            };
        });
        return { name: layer.name, entries };
    });
    return { layers };
}
