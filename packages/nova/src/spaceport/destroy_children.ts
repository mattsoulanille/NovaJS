import * as PIXI from 'pixi.js';

/**
 * Takes everything out of `container` and destroys it, what it holds
 * included. For contents that are made anew each time they are shown:
 * every PIXI.Text owns a canvas that PIXI's global texture caches hold
 * until the Text is destroyed, so one that is only removed is never freed.
 * A Sprite's texture is the asset cache's and is left alone. Not for a
 * child that is kept and added again.
 */
export function destroyChildren(container: PIXI.Container) {
    for (const child of container.removeChildren()) {
        child.destroy({ children: true });
    }
}
