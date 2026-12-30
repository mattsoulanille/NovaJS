import type { AnimationImage, AnimationImageIndex } from "novadatainterface/animation";
import type { ModelClip } from "novadatainterface/model_tags";
import { mod } from "../../util/mod.js";

const TWO_PI = 2 * Math.PI;

/** How far through a model's clip its parts are, from 0 to 1. */
export interface ClipPosition {
    readonly clip: ModelClip;
    readonly phase: number;
}

/** How a model is held for one drawn frame. */
export interface ModelPose {
    /** Radians clockwise from screen up, as a ship's rotation. */
    readonly heading: number;
    /** -1 banking left, 1 banking right, 0 level. */
    readonly bank: -1 | 0 | 1;
    /** How far through its animation clip, from 0 to 1. */
    readonly phase: number;
    /** The clip, for a model with several; else the only one it has. */
    readonly clip?: ModelClip;
}

/**
 * Headings a turning model is drawn at, if its pictures are kept. A sprite
 * shows the nearest one rotated by what is left over: at most 0.75 degrees,
 * so its lighting does not visibly turn with it.
 */
export const MODEL_HEADINGS = 240;

/** The index of the drawn heading nearest to `angle`. */
export function headingIndex(angle: number, headings = MODEL_HEADINGS): number {
    return mod(Math.round(angle / TWO_PI * headings), headings);
}

export function headingAngle(index: number, headings = MODEL_HEADINGS): number {
    return index * TWO_PI / headings;
}

/** `angle` in [-pi, pi). */
export function signedAngle(angle: number): number {
    return mod(angle + Math.PI, TWO_PI) - Math.PI;
}

/** How a ship leans in a sprite sheet's active frame set (one whole turn of
 * headings, picked by ObjectDrawSystem). */
export function bankOfFrameSet(image: AnimationImage,
    set: AnimationImageIndex): ModelPose['bank'] {
    const { left, right } = image.frames;
    return left && set.start === left.start ? -1
        : right && set.start === right.start ? 1 : 0;
}

/**
 * Where a gate's clips are when its sheet has reached frame `at`, a fraction
 * between two of them included. The last `working` frames are the open gate's
 * loop, and those before it its opening.
 */
export function gateClipPosition(at: number, frames: number,
    working: number): ClipPosition {
    const loopStart = Math.max(1, frames - working);
    if (at <= loopStart - 1) {
        return { clip: 'open', phase: Math.max(0, at) / Math.max(1, loopStart - 1) };
    }
    return {
        clip: 'loop',
        phase: Math.min(1, Math.max(0, at - loopStart) / (frames - loopStart)),
    };
}
