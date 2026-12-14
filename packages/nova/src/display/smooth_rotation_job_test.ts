import 'jasmine';
import { computeGapJob, cutFrame, SheetPixels } from './smooth_rotation_job.js';
import { PixelRect } from './rotation_flow.js';

const FRAMES = 36;
const STEP = 2 * Math.PI / FRAMES;

/** Draws `count` frames of `size` px in a row: frame k is `paint` at
 * heading k * STEP (set s repeats the turn with a different shade). */
function sheet(size: number, sets: number,
    paint: (u: number, v: number, set: number) => [number, number, number, number] | undefined,
): SheetPixels {
    const count = FRAMES * sets;
    const width = size * count;
    const data = new Uint8ClampedArray(width * size * 4);
    const rects: PixelRect[] = [];
    for (let k = 0; k < count; k++) {
        const set = Math.floor(k / FRAMES);
        const angle = (k % FRAMES) * STEP;
        const c = Math.cos(angle), s = Math.sin(angle);
        rects.push({ x: k * size, y: 0, width: size, height: size });
        for (let y = 0; y < size; y++) {
            for (let x = 0; x < size; x++) {
                const px = x + 0.5 - size / 2, py = y + 0.5 - size / 2;
                const rgba = paint(c * px + s * py, -s * px + c * py, set);
                if (rgba) {
                    data.set(rgba, (y * width + k * size + x) * 4);
                }
            }
        }
    }
    return { image: { width, height: size, data }, rects };
}

/** A hull pointing up (-v), with a notch so its heading shows. */
const hull = (u: number, v: number, set: number) =>
    (u / 6) ** 2 + (v / 10) ** 2 <= 1
        ? [120 + 40 * set + (v < -5 ? 100 : 0), 120, 130 + 20 * Math.sign(u), 255] as
            [number, number, number, number]
        : undefined;
/** The engine glow: a bright dot behind the hull, on a bigger frame. */
const glow = (u: number, v: number) =>
    u ** 2 + (v - 12) ** 2 <= 2.5 ** 2
        ? [255, 200, 60, 255] as [number, number, number, number] : undefined;

function centroid(pixels: Uint8Array, rect: PixelRect, frame: number) {
    let sx = 0, sy = 0, n = 0;
    const size = rect.width * rect.height * 4;
    for (let y = 0; y < rect.height; y++) {
        for (let x = 0; x < rect.width; x++) {
            const a = pixels[frame * size + (y * rect.width + x) * 4 + 3];
            sx += (rect.x + x + 0.5) * a;
            sy += (rect.y + y + 0.5) * a;
            n += a;
        }
    }
    return [sx / n, sy / n];
}

describe('computeGapJob', () => {
    const sheets = new Map<string, SheetPixels>([
        ['hull', sheet(24, 2, hull)],
        ['glow', sheet(40, 2, (u, v) => glow(u, v))],
    ]);
    const result = computeGapJob({
        framesPer: FRAMES, steps: 4, gap: 3, flowSheet: 'hull',
        layers: [
            { name: 'baseImage', sheet: 'hull', starts: [0, 36], baseStarts: [0, 36] },
            { name: 'glowImage', sheet: 'glow', starts: [0, 36], baseStarts: [0, 36] },
        ],
    }, sheets);

    it('makes steps - 1 cropped in-betweens per layer and set', () => {
        expect(result.layers.map(l => l.name)).toEqual(['baseImage', 'glowImage']);
        for (const layer of result.layers) {
            expect(layer.entries.map(e => e.start)).toEqual([0, 36]);
            for (const entry of layer.entries) {
                const { rect } = entry;
                expect(rect.width).toBeGreaterThan(0);
                expect(rect.x + rect.width).toBeLessThanOrEqual(entry.frameWidth);
                expect(entry.pixels.length).toBe(rect.width * rect.height * 4 * 3);
            }
        }
        expect(result.layers[1].entries[0].frameWidth).toBe(40);
    });

    it('moves the glow with the hull, a step at a time', () => {
        // The glow dot sits behind the hull: it swings round the centre
        // as the hull turns, so its in-betweens fall in order between the
        // two frames' dots.
        const entry = result.layers[1].entries[0];
        const glowSheet = sheets.get('glow')!;
        const dot = (index: number) => {
            const f = cutFrame(glowSheet, index);
            return centroid(new Uint8Array(f.data.buffer),
                { x: 0, y: 0, width: 40, height: 40 }, 0);
        };
        const from = dot(3);
        const to = dot(4);
        let last = from[0];
        for (let s = 0; s < 3; s++) {
            const [x] = centroid(entry.pixels, entry.rect, s);
            const expected = from[0] + (to[0] - from[0]) * (s + 1) / 4;
            expect(Math.abs(x - expected)).toBeLessThan(0.5);
            expect(Math.sign(x - last)).toBe(Math.sign(to[0] - from[0]));
            last = x;
        }
    });

    it('keeps each set\'s own colours', () => {
        const [set0, set1] = result.layers[0].entries;
        const red = (pixels: Uint8Array) => {
            let sum = 0, n = 0;
            for (let i = 0; i < pixels.length; i += 4) {
                if (pixels[i + 3] === 255) {
                    sum += pixels[i];
                    n++;
                }
            }
            return sum / n;
        };
        expect(red(set1.pixels) - red(set0.pixels)).toBeGreaterThan(30);
    });

    it("warps the nearer frame alone for sources 'nearer'", () => {
        // Frame 4 of the shaded layer is painted white, frame 3 black: the
        // neighbours of gap 3 differ by more than the turn (a part the
        // flow cannot follow). Each 'nearer' in-between keeps the shade of
        // the frame it is warped from; the blend mixes them.
        const shade = sheet(24, 1, (u, v) => (u / 6) ** 2 + (v / 10) ** 2 <= 1
            ? [0, 0, 0, 255] : undefined);
        const r = shade.rects[4];
        const data = shade.image.data;
        for (let y = 0; y < r.height; y++) {
            for (let x = 0; x < r.width; x++) {
                const o = ((r.y + y) * shade.image.width + r.x + x) * 4;
                if (data[o + 3] > 0) {
                    data.fill(255, o, o + 3);
                }
            }
        }
        const shaded = new Map<string, SheetPixels>([
            ['hull', sheet(24, 1, (u, v) => hull(u, v, 0))],
            ['shade', shade],
        ]);
        const greys = (sources?: 'both' | 'nearer') => {
            const entry = computeGapJob({
                framesPer: FRAMES, steps: 4, gap: 3, flowSheet: 'hull',
                layers: [{ name: 'baseImage', sheet: 'shade', starts: [0],
                    baseStarts: [0] }],
                ...(sources ? { sources } : {}),
            }, shaded).layers[0].entries[0];
            const size = entry.rect.width * entry.rect.height * 4;
            return [0, 1, 2].map(s => {
                let sum = 0, n = 0;
                for (let i = s * size; i < (s + 1) * size; i += 4) {
                    if (entry.pixels[i + 3] === 255) {
                        sum += entry.pixels[i];
                        n++;
                    }
                }
                return sum / n;
            });
        };
        const [n1, n2, n3] = greys('nearer');
        expect(n1).toBeLessThan(1);
        expect(n2).toBeLessThan(1);
        expect(n3).toBeGreaterThan(254);
        const [b1, b2, b3] = greys();
        expect(b1).toBeGreaterThan(20);
        expect(b2).toBeGreaterThan(b1);
        expect(b3).toBeLessThan(250);
    });

    it('refuses a job whose sheets were never loaded', () => {
        expect(() => computeGapJob({
            framesPer: FRAMES, steps: 4, gap: 0, flowSheet: 'nope', layers: [],
        }, sheets)).toThrowError(/not loaded/);
    });
});
