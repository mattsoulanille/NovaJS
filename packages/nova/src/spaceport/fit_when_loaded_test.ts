import 'jasmine';
import * as PIXI from 'pixi.js';
import { fitWhenLoaded } from './fit_when_loaded.js';

describe('fitWhenLoaded', () => {
    it('fits a loaded picture at once, and leaves no listener on it', () => {
        const base = new PIXI.BaseTexture(undefined, { width: 20, height: 10 });
        const before = base.listenerCount('loaded');
        const sprites = [0, 1, 2].map(
            () => new PIXI.Sprite(new PIXI.Texture(base)));
        const own = base.listenerCount('loaded');
        const fit = jasmine.createSpy('fit');
        for (const sprite of sprites) {
            fitWhenLoaded(sprite, fit);
        }
        expect(fit).toHaveBeenCalledTimes(3);
        expect(base.listenerCount('loaded')).toBe(own);
        expect(own).toBe(before);
    });

    it('fits one that is still loading when it has loaded, once', () => {
        const base = new PIXI.BaseTexture();
        const sprite = new PIXI.Sprite(new PIXI.Texture(base));
        const gone = new PIXI.Sprite(new PIXI.Texture(base));
        const widths: number[] = [];
        const late = jasmine.createSpy('fit of a destroyed sprite');
        fitWhenLoaded(sprite, () => widths.push(sprite.texture.width));
        fitWhenLoaded(gone, late);
        gone.destroy();
        expect(widths).toEqual([]);
        base.setSize(20, 10);
        expect(widths).toEqual([20]);
        expect(late).not.toHaveBeenCalled();
        expect(base.listenerCount('loaded')).toBe(0);
    });
});
