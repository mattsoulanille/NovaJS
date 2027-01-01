import * as PIXI from 'pixi.js';

/**
 * Runs `fit` once the size of `sprite`'s picture is known: now, or when it
 * has loaded (spriteFromPict's textures load asynchronously). Pictures are
 * shared and live as long as the page, and one that has loaded never says
 * so again: a listener added then stays on it for good, and with it the
 * whole dialog that the listener knows.
 */
export function fitWhenLoaded(sprite: PIXI.Sprite, fit: () => void) {
    const { baseTexture } = sprite.texture;
    if (baseTexture.valid) {
        fit();
        return;
    }
    baseTexture.once('loaded', () => {
        if (!sprite.destroyed) {
            fit();
        }
    });
}
