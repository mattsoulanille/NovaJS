import "jasmine";
import { getDefaultAnimationImage } from "novadatainterface/animation";
import {
    bankOfFrameSet, gateClipPosition, signedAngle,
} from "./model_pose.js";

describe("model poses", () => {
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
            bankOfFrameSet(image, image.frames[set]!);
        expect([bankOf('left'), bankOf('normal'), bankOf('right')])
            .toEqual([-1, 0, 1]);
        // An animated ship's sets are not leans.
        image.frames = { normal: { start: 0, length: 36 } };
        expect(bankOfFrameSet(image, { start: 36, length: 36 })).toBe(0);
    });

    it("opens a gate over all but its last frames, and loops those", () => {
        const at = (frame: number) => gateClipPosition(frame, 42, 5);
        expect(at(0)).toEqual({ clip: 'open', phase: 0 });
        expect(at(18)).toEqual({ clip: 'open', phase: 0.5 });
        expect(at(36)).toEqual({ clip: 'open', phase: 1 });
        // Between the two it waits at the start of the loop.
        expect(at(36.5)).toEqual({ clip: 'loop', phase: 0 });
        expect(at(37)).toEqual({ clip: 'loop', phase: 0 });
        expect(at(41.5)).toEqual({ clip: 'loop', phase: 0.9 });
        expect(at(42)).toEqual({ clip: 'loop', phase: 1 });
    });
});
