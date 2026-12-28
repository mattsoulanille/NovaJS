import type { AnimationImage, AnimationImageIndex } from "novadatainterface/animation";
import type { ModelClip } from "novadatainterface/model_tags";
import { mod } from "../../util/mod.js";

const TWO_PI = 2 * Math.PI;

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
 * Headings a turning model is drawn at. A sprite shows the nearest one
 * rotated by what is left over: at most 0.75 degrees, so its lighting does
 * not visibly turn with it.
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

/**
 * The bank and animation phase that a sprite sheet's active frame set
 * (one whole turn of headings, picked by the ship animation systems)
 * stands for. A banking ship's sets are level, left and right; any other
 * ship's are the steps of an animation, which play the model's clip once
 * through from the first set to the last.
 */
export function poseOfFrameSet(image: AnimationImage, set: AnimationImageIndex,
    sheetFrames: number): Pick<ModelPose, 'bank' | 'phase'> {
    const { left, right } = image.frames;
    if (left || right) {
        const bank = set.start === left?.start ? -1
            : set.start === right?.start ? 1 : 0;
        return { bank, phase: 0 };
    }
    const sets = Math.max(1, Math.floor(sheetFrames / set.length));
    return { bank: 0, phase: Math.floor(set.start / set.length) / sets };
}

/**
 * How far through `clip` a sheet's set (or a gate's frame) number `set` of
 * `sets` is. A loop's last set is one step short of the start again; a fold
 * or an opening ends on its last.
 */
export function phaseOfSet(clip: ModelClip, set: number, sets: number): number {
    return clip === 'loop' ? set / sets : sets > 1 ? set / (sets - 1) : 0;
}
