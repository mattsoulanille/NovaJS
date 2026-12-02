import 'jasmine';
import * as PIXI from 'pixi.js';
import { filmstripFrameTextures, spriteGridTextures } from './filmstrip_textures.js';

/**
 * A filmstrip's frames each get a base texture of their own, so a sample
 * at or past a frame's edge clamps to that frame's own edge row instead of
 * reading the neighbouring frame (the title slide-in's one-pixel lines).
 */
describe('filmstripFrameTextures', () => {
    /** A loaded 10 x 30 strip of three 10 x 10 frames. */
    function strip() {
        const image = { width: 10, height: 30 };
        const base = new PIXI.BaseTexture(
            new PIXI.CanvasResource(image as unknown as HTMLCanvasElement));
        return { image, texture: new PIXI.Texture(base) };
    }

    function fakeCanvas(draws: unknown[][]) {
        return () => ({
            width: 0, height: 0,
            getContext: () => ({
                drawImage: (...args: unknown[]) => draws.push(args),
            }),
        }) as unknown as HTMLCanvasElement;
    }

    it('copies each frame into its own base texture', async () => {
        const { image, texture } = strip();
        const draws: unknown[][] = [];
        // browser.ts sets the global default to the display resolution;
        // the frames must keep the strip's (1), not take that.
        const saved = PIXI.settings.RESOLUTION;
        PIXI.settings.RESOLUTION = 2.5;
        let frames: PIXI.Texture[];
        try {
            frames = await filmstripFrameTextures(texture, 3, 10, 10,
                PIXI.SCALE_MODES.NEAREST, fakeCanvas(draws));
        } finally {
            PIXI.settings.RESOLUTION = saved;
        }

        expect(frames.length).toBe(3);
        const bases = new Set(frames.map(f => f.baseTexture));
        expect(bases.size).toBe(3);
        expect(bases.has(texture.baseTexture)).toBeFalse();
        for (const [f, frame] of frames.entries()) {
            // The whole base is the frame: nothing outside it to sample.
            expect(frame.baseTexture.resolution)
                .toBe(texture.baseTexture.resolution);
            expect(frame.width).toBe(10);
            expect(frame.height).toBe(10);
            expect(frame.baseTexture.width).toBe(10);
            expect(frame.baseTexture.height).toBe(10);
            expect(frame.frame).toEqual(new PIXI.Rectangle(0, 0, 10, 10));
            expect(frame.baseTexture.scaleMode)
                .toBe(PIXI.SCALE_MODES.NEAREST);
            // Frame f is strip rows f*10 .. f*10+9.
            expect(draws[f]).toEqual([image, 0, f * 10, 10, 10, 0, 0, 10, 10]);
        }
    });

    it('falls back to sub-textures of the strip without a canvas', async () => {
        const { texture } = strip();
        const frames = await filmstripFrameTextures(texture, 3, 10, 10,
            PIXI.SCALE_MODES.NEAREST, () => undefined);

        expect(frames.map(f => f.baseTexture))
            .toEqual([0, 1, 2].map(() => texture.baseTexture));
        expect(frames.map(f => f.frame.y)).toEqual([0, 10, 20]);
        expect(texture.baseTexture.scaleMode).toBe(PIXI.SCALE_MODES.NEAREST);
    });

    it('reads a spïn grid row by row and applies its mask as alpha',
        async () => {
            // A 20 x 20 picture of four 10 x 10 frames (2 x 2), and a mask
            // that is white on the left half of every frame, grey (128) on
            // the right half.
            const image = { width: 20, height: 20 };
            const maskImage = { width: 20, height: 20 };
            const texture = new PIXI.Texture(new PIXI.BaseTexture(
                new PIXI.CanvasResource(image as unknown as HTMLCanvasElement)));
            const mask = new PIXI.Texture(new PIXI.BaseTexture(
                new PIXI.CanvasResource(maskImage as unknown as HTMLCanvasElement)));
            const draws: unknown[][] = [];
            const results: number[][] = [];
            const canvas = () => {
                let source: unknown;
                const pixels = new Uint8ClampedArray(10 * 10 * 4);
                return {
                    width: 0, height: 0,
                    getContext: () => ({
                        drawImage: (...args: unknown[]) => {
                            draws.push(args);
                            source = args[0];
                            for (let i = 0; i < 100; i++) {
                                const right = i % 10 >= 5;
                                pixels.set(source === maskImage
                                    ? [right ? 128 : 255, 0, 0, 255]
                                    : [9, 9, 9, 255], i * 4);
                            }
                        },
                        getImageData: () => ({ data: pixels }),
                        putImageData: (data: { data: Uint8ClampedArray }) =>
                            results.push([data.data[3], data.data[4 * 7 + 3]]),
                    }),
                } as unknown as HTMLCanvasElement;
            };
            const frames = await spriteGridTextures(texture, {
                columns: 2, rows: 2, frameWidth: 10, frameHeight: 10, mask,
                createCanvas: canvas,
            });
            expect(frames.length).toBe(4);
            // Frame sources: (0,0) (10,0) (0,10) (10,10), each followed by
            // its mask frame from the same place.
            const picks = draws.map(d => [d[0] === maskImage ? 'mask' : 'image', d[1], d[2]]);
            expect(picks).toEqual([
                ['image', 0, 0], ['mask', 0, 0], ['image', 10, 0], ['mask', 10, 0],
                ['image', 0, 10], ['mask', 0, 10], ['image', 10, 10], ['mask', 10, 10],
            ]);
            // White keeps the pixel, grey 128 halves it.
            expect(results).toEqual([[255, 128], [255, 128], [255, 128], [255, 128]]);
        });

    it('falls back for a stand-in texture with no image', async () => {
        const frames = await filmstripFrameTextures(PIXI.Texture.EMPTY, 2,
            10, 10, PIXI.SCALE_MODES.NEAREST,
            () => { throw new Error('no canvas wanted'); });
        expect(frames.length).toBe(2);
        expect(frames.every(f => f.baseTexture === PIXI.Texture.EMPTY.baseTexture))
            .toBeTrue();
    });
});
