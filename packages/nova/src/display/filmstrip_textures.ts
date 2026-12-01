import * as PIXI from 'pixi.js';

/**
 * Cuts a vertical filmstrip (frames stacked top to bottom, `frameHeight`
 * apart) into one texture per frame, each frame copied into a BASE
 * TEXTURE OF ITS OWN.
 *
 * Why not sub-textures of the one strip (`new PIXI.Texture(base, rect)`):
 * a sub-texture can sample OUTSIDE its rectangle. The rectangle's bottom
 * edge is v1 = (f + 1) * h / H in the strip. When a sprite's bottom edge
 * lands exactly on a device pixel's centre (a half-pixel origin, a
 * fractional title scale or devicePixelRatio: the title's 1024x768 art at
 * 2.5 dppx puts the slide strips' edges on .5 device pixels), the
 * rasterizer can hand that pixel row to the sprite with v exactly v1, and
 * NEAREST sampling at exactly a texel boundary takes the texel BELOW it:
 * strip row (f + 1) * h, the NEXT frame's first row. That row shows as a
 * one-pixel line across the whole sprite, on just the frames whose
 * neighbour differs (MEASURED on Chrome/ANGLE Metal, Apple M1 Max:
 * bottom edge at device y 1182.5, 808 of 841 pixels in that row were the
 * next strip frame's first row; Matthew's recording shows the same row at
 * both slide-in row boundaries). Nearest filtering alone does not help:
 * the sample is out of the frame, not between texels.
 *
 * A frame with its own base texture has nothing beyond its edges: WebGL's
 * CLAMP_TO_EDGE (PIXI's default wrap mode) turns any sample at or past an
 * edge into the frame's OWN edge row, at every scale, origin and shader
 * precision. Each frame keeps `scaleMode` (NEAREST, as before).
 *
 * Waits for the strip's image to load. Falls back to sub-textures of the
 * strip when it has no drawable image or there is no DOM (the headless
 * specs' stand-in textures), so callers need no second path.
 *
 * @param createCanvas Makes the per-frame canvas (specs pass a fake).
 */
export async function filmstripFrameTextures(strip: PIXI.Texture,
    frames: number, frameWidth: number, frameHeight: number,
    scaleMode: PIXI.SCALE_MODES = PIXI.SCALE_MODES.NEAREST,
    createCanvas: () => HTMLCanvasElement | undefined = defaultCanvas,
): Promise<PIXI.Texture[]> {
    const base = strip.baseTexture;
    await baseLoaded(base);
    const source = (base.resource as { source?: unknown } | undefined)?.source;
    const drawable = base.valid && typeof source === 'object'
        && source !== null;
    const textures: PIXI.Texture[] = [];
    for (let f = 0; f < frames; f++) {
        const canvas = drawable ? createCanvas() : undefined;
        const context = canvas?.getContext('2d');
        if (!canvas || !context) {
            base.scaleMode = scaleMode;
            textures.push(new PIXI.Texture(base, new PIXI.Rectangle(
                0, f * frameHeight, frameWidth, frameHeight)));
            continue;
        }
        canvas.width = frameWidth;
        canvas.height = frameHeight;
        context.drawImage(source as CanvasImageSource,
            0, f * frameHeight, frameWidth, frameHeight,
            0, 0, frameWidth, frameHeight);
        // An explicit CanvasResource rather than PIXI's source sniffing,
        // so a stand-in canvas works too (the specs'). The strip's own
        // resolution: a new BaseTexture otherwise takes
        // PIXI.settings.RESOLUTION, which browser.ts sets to the DISPLAY
        // resolution (2.5 at 2.5 dppx drew every frame at 1/2.5 size).
        textures.push(new PIXI.Texture(new PIXI.BaseTexture(
            new PIXI.CanvasResource(canvas),
            { scaleMode, resolution: base.resolution })));
    }
    return textures;
}

function defaultCanvas(): HTMLCanvasElement | undefined {
    return typeof document === 'undefined'
        || typeof document.createElement !== 'function'
        ? undefined : document.createElement('canvas');
}

/** Resolves once `base` has loaded (or failed: the caller then falls back
 * to sub-textures, which draw nothing, as before). */
function baseLoaded(base: PIXI.BaseTexture): Promise<void> {
    if (base.valid || !base.resource) {
        return Promise.resolve();
    }
    return new Promise(resolve => {
        const done = () => {
            base.off('loaded', done);
            base.off('error', done);
            resolve();
        };
        base.once('loaded', done);
        base.once('error', done);
    });
}
