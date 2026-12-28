import "jasmine";
import { getDefaultAnimationImage } from "novadatainterface/animation";
import {
    headingAngle, headingIndex, MODEL_HEADINGS, phaseOfSet, poseOfFrameSet,
    signedAngle,
} from "./model_pose.js";

describe("model poses", () => {
    it("draws the nearest heading, wrapping past a full turn", () => {
        const step = 2 * Math.PI / MODEL_HEADINGS;
        expect(headingIndex(0)).toBe(0);
        expect(headingIndex(step * 0.6)).toBe(1);
        expect(headingIndex(-step)).toBe(MODEL_HEADINGS - 1);
        expect(headingIndex(2 * Math.PI - step * 0.4)).toBe(0);
        expect(headingAngle(headingIndex(Math.PI))).toBeCloseTo(Math.PI, 9);
    });

    it("takes the short way round between headings", () => {
        expect(signedAngle(2 * Math.PI - 0.1)).toBeCloseTo(-0.1, 9);
        expect(signedAngle(-2 * Math.PI + 0.1)).toBeCloseTo(0.1, 9);
    });

    it("banks with a banking ship's frame sets", () => {
        const image = getDefaultAnimationImage();
        image.frames = {
            normal: { start: 0, length: 36 },
            left: { start: 36, length: 36 },
            right: { start: 72, length: 36 },
        };
        const bankOf = (set: 'normal' | 'left' | 'right') =>
            poseOfFrameSet(image, image.frames[set]!, 108);
        expect(bankOf('normal')).toEqual({ bank: 0, phase: 0 });
        expect(bankOf('left')).toEqual({ bank: -1, phase: 0 });
        expect(bankOf('right')).toEqual({ bank: 1, phase: 0 });
    });

    it("plays the clip through any other ship's frame sets", () => {
        const image = getDefaultAnimationImage();
        image.frames = { normal: { start: 0, length: 36 } };
        const phases = [0, 36, 72, 108].map(start =>
            poseOfFrameSet(image, { start, length: 36 }, 144).phase);
        expect(phases).toEqual([0, 0.25, 0.5, 0.75]);
    });

    it("ends a fold on its last set but a loop one step short", () => {
        const all = (clip: 'loop' | 'fold') =>
            [0, 1, 2, 3].map(set => phaseOfSet(clip, set, 4));
        expect(all('loop')).toEqual([0, 0.25, 0.5, 0.75]);
        expect(all('fold')).toEqual([0, 1 / 3, 2 / 3, 1]);
        expect(phaseOfSet('fold', 0, 1)).toBe(0);
    });
});
