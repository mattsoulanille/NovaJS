import 'jasmine';
import {
    crossfadeFrames, estimateFlow, FlowField, imageDistance, interpolateFrames,
    opaqueBounds, reframeFlow, RgbaImage, rigidRotationDisplacement,
    rotateImage, toPlane, writePremultipliedBytes,
} from './rotation_flow.js';

const SIZE = 48;
const DEG = Math.PI / 180;

/**
 * A synthetic ship frame at `angle` (clockwise, radians), 4x4
 * supersampled: a striped, shaded elliptical hull with a bright nose that
 * TURNS, and a red dot at a fixed place off-centre that does NOT turn —
 * the Pegasus problem in miniature (its saucer stays put from frame to
 * frame while the cockpit turns).
 */
function scene(angle: number, size = SIZE, dot = true): RgbaImage {
    const data = new Uint8ClampedArray(size * size * 4);
    const c = Math.cos(angle);
    const s = Math.sin(angle);
    for (let y = 0; y < size; y++) {
        for (let x = 0; x < size; x++) {
            let r = 0, g = 0, b = 0, a = 0;
            for (let j = 0; j < 4; j++) {
                for (let i = 0; i < 4; i++) {
                    const px = x + (i + 0.5) / 4 - size / 2;
                    const py = y + (j + 0.5) / 4 - size / 2;
                    if (dot && (px - 8) ** 2 + (py + 6) ** 2 <= 4 ** 2) {
                        // A red disc with a white cross through it.
                        const cross = Math.abs(px - 8) < 0.8
                            || Math.abs(py + 6) < 0.8;
                        r += 255; g += cross ? 255 : 40; b += cross ? 255 : 40;
                        a += 1;
                        continue;
                    }
                    // Into the hull's own frame (undo the clockwise turn).
                    const u = c * px + s * py;
                    const v = -s * px + c * py;
                    if ((u / 18) ** 2 + (v / 10) ** 2 <= 1) {
                        const stripe = 0.5 + 0.5 * Math.sin(u * 1.5 + v * 0.7);
                        const nose = u > 10 ? 1 : 0.55;
                        const grey = 255 * (0.25 + 0.6 * stripe) * nose;
                        r += grey; g += grey; b += grey * 0.9 + 20; a += 1;
                    }
                }
            }
            const o = (y * size + x) * 4;
            if (a > 0) {
                data[o] = r / a;
                data[o + 1] = g / a;
                data[o + 2] = b / a;
                data[o + 3] = a / 16 * 255;
            }
        }
    }
    return { width: size, height: size, data };
}

function flowAt(flow: FlowField, x: number, y: number): [number, number] {
    const i = y * flow.width + x;
    return [flow.dx[i], flow.dy[i]];
}

describe('rotation_flow', () => {
    describe('rigidRotationDisplacement', () => {
        it('turns clockwise on screen (y down) for a positive angle', () => {
            // A point straight above the centre moves right.
            const [dx, dy] = rigidRotationDisplacement(48, 48, 10 * DEG,
                23, 3);
            expect(dx).toBeGreaterThan(3);
            expect(Math.abs(dy)).toBeLessThan(1);
        });

        it('leaves the centre where it is', () => {
            const [dx, dy] = rigidRotationDisplacement(48, 48, 0.3, 23.5, 23.5);
            expect(Math.hypot(dx, dy)).toBeLessThan(0.1);
        });
    });

    describe('estimateFlow', () => {
        const a = scene(0);
        const b = scene(10 * DEG);
        const flow = estimateFlow(a, b, { stepAngle: 10 * DEG });

        it('follows the turning hull', () => {
            // A pixel on the hull's tail, away from the fixed dot.
            const x = 24 - 13;
            const y = 24 + 2;
            const [ex, ey] = rigidRotationDisplacement(SIZE, SIZE, 10 * DEG,
                x, y);
            const [fx, fy] = flowAt(flow, x, y);
            expect(Math.hypot(fx - ex, fy - ey)).toBeLessThan(0.75);
        });

        it('keeps the part that does not turn still', () => {
            const [fx, fy] = flowAt(flow, 24 + 8, 24 - 6);
            expect(Math.hypot(fx, fy)).toBeLessThan(0.75);
        });

        it('rejects frames of different sizes', () => {
            expect(() => estimateFlow(a, scene(0, 40), { stepAngle: 0 }))
                .toThrowError(/differ in size/);
        });
    });

    describe('interpolateFrames', () => {
        const a = scene(0);
        const b = scene(10 * DEG);
        const truth = scene(5 * DEG);
        const ab = estimateFlow(a, b, { stepAngle: 10 * DEG });
        const ba = estimateFlow(b, a, { stepAngle: -10 * DEG });
        const mid = interpolateFrames(a, b, ab, ba, 0.5);

        it('makes the half-way frame much closer than rotating the '
            + 'nearer frame or crossfading', () => {
            const flow = imageDistance(mid, truth);
            const residual = imageDistance(rotateImage(a, 5 * DEG), truth);
            const crossfade = imageDistance(crossfadeFrames(a, b, 0.5), truth);
            expect(flow).toBeLessThan(residual * 0.7);
            expect(flow).toBeLessThan(crossfade * 0.7);
        });

        it('leaves the fixed dot where it is (rotating the frame moves '
            + 'it)', () => {
            const box = (img: RgbaImage) => {
                const data = new Uint8ClampedArray(9 * 9 * 4);
                for (let y = 0; y < 9; y++) {
                    for (let x = 0; x < 9; x++) {
                        const s = ((24 - 6 - 4 + y) * SIZE + 24 + 8 - 4 + x) * 4;
                        data.set(img.data.subarray(s, s + 4), (y * 9 + x) * 4);
                    }
                }
                return { width: 9, height: 9, data };
            };
            const flowError = imageDistance(box(mid), box(truth));
            const residualError = imageDistance(
                box(rotateImage(a, 5 * DEG)), box(truth));
            expect(flowError).toBeLessThan(0.04);
            expect(residualError).toBeGreaterThan(flowError * 2);
        });

        it('gives back the frames themselves at t = 0 and t = 1', () => {
            expect(imageDistance(interpolateFrames(a, b, ab, ba, 0), a))
                .toBeLessThan(0.002);
            expect(imageDistance(interpolateFrames(a, b, ab, ba, 1), b))
                .toBeLessThan(0.002);
        });

        describe("with sources 'nearer'", () => {
            // Two frames whose content differs beyond the turn (a spinning
            // ring's phase the flow cannot match, here a colour): blending
            // shows both, the nearer-only in-between shows one.
            const tinted = (img: RgbaImage, red: number): RgbaImage => {
                const data = new Uint8ClampedArray(img.data);
                for (let i = 0; i < data.length; i += 4) {
                    if (data[i + 3] > 0) {
                        data[i] = red;
                    }
                }
                return { width: img.width, height: img.height, data };
            };
            const ta = tinted(a, 0);
            const tb = tinted(b, 255);
            const redOf = (img: RgbaImage) => {
                let sum = 0, n = 0;
                for (let i = 0; i < img.data.length; i += 4) {
                    if (img.data[i + 3] === 255) {
                        sum += img.data[i];
                        n++;
                    }
                }
                return sum / n;
            };

            it('warps the nearer frame alone: no blend of the two', () => {
                expect(redOf(interpolateFrames(ta, tb, ab, ba, 0.25,
                    'nearer'))).toBeLessThan(1);
                expect(redOf(interpolateFrames(ta, tb, ab, ba, 0.5,
                    'nearer'))).toBeLessThan(1);
                expect(redOf(interpolateFrames(ta, tb, ab, ba, 0.75,
                    'nearer'))).toBeGreaterThan(254);
                const blended = redOf(interpolateFrames(ta, tb, ab, ba, 0.5));
                expect(blended).toBeGreaterThan(60);
                expect(blended).toBeLessThan(195);
            });

            it('still turns the picture', () => {
                const near = interpolateFrames(a, b, ab, ba, 0.5, 'nearer');
                expect(imageDistance(near, truth)).toBeLessThan(
                    imageDistance(rotateImage(a, 5 * DEG), truth) * 0.7);
            });

            it("leaves the default ('both') as it was", () => {
                expect(interpolateFrames(a, b, ab, ba, 0.5, 'both').data)
                    .toEqual(mid.data);
            });
        });
    });

    describe('reframeFlow', () => {
        it('carries a flow onto a bigger, centred frame', () => {
            const flow = estimateFlow(scene(0, 32, false),
                scene(10 * DEG, 32, false), { stepAngle: 10 * DEG });
            const big = reframeFlow(flow, 48, 48);
            expect(big.width).toBe(48);
            // Pixel (x, y) of the small frame is (x + 8, y + 8) of the big.
            expect(flowAt(big, 20, 22)[0]).toBeCloseTo(flowAt(flow, 12, 14)[0], 3);
            expect(flowAt(big, 20, 22)[1]).toBeCloseTo(flowAt(flow, 12, 14)[1], 3);
            expect(reframeFlow(flow, 32, 32)).toBe(flow);
        });
    });

    describe('opaqueBounds / writePremultipliedBytes', () => {
        it('crops to what is opaque and stores premultiplied bytes', () => {
            const data = new Uint8ClampedArray(6 * 5 * 4);
            const at = (x: number, y: number) => (y * 6 + x) * 4;
            data.set([200, 100, 50, 128], at(2, 1));
            data.set([10, 20, 30, 255], at(4, 3));
            const plane = toPlane({ width: 6, height: 5, data });
            const rect = opaqueBounds([plane]);
            expect(rect).toEqual({ x: 2, y: 1, width: 3, height: 3 });
            const out = new Uint8Array(rect.width * rect.height * 4);
            writePremultipliedBytes(plane, rect, out, 0);
            expect([...out.subarray(0, 4)]).toEqual([100, 50, 25, 128]);
            expect([...out.subarray(32, 36)]).toEqual([10, 20, 30, 255]);
            expect(opaqueBounds([toPlane({
                width: 2, height: 2, data: new Uint8ClampedArray(16),
            })])).toEqual({ x: 0, y: 0, width: 0, height: 0 });
        });
    });
});
