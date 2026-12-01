import 'jasmine';
import * as PIXI from 'pixi.js';
import { filmstripFrameTextures } from './filmstrip_textures.js';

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

    it('falls back for a stand-in texture with no image', async () => {
        const frames = await filmstripFrameTextures(PIXI.Texture.EMPTY, 2,
            10, 10, PIXI.SCALE_MODES.NEAREST,
            () => { throw new Error('no canvas wanted'); });
        expect(frames.length).toBe(2);
        expect(frames.every(f => f.baseTexture === PIXI.Texture.EMPTY.baseTexture))
            .toBeTrue();
    });
});
