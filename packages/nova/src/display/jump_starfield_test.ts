import 'jasmine';
import * as PIXI from 'pixi.js';
import { copyShip } from './jump_starfield.js';

describe('jump starfield copyShip', () => {
    function sprite(blendMode: PIXI.BLEND_MODES, alpha = 1): PIXI.Sprite {
        const s = new PIXI.Sprite(PIXI.Texture.EMPTY);
        s.blendMode = blendMode;
        s.alpha = alpha;
        return s;
    }

    it('copies the hull and then its additive layer (engine glow, lights, '
        + 'weapon flash), which live in a separate container', () => {
        const space = new PIXI.Container();
        const hull = new PIXI.Container();
        const add = new PIXI.Container();
        space.addChild(hull, add);
        hull.position.set(40, 50);
        add.position.set(40, 50);
        hull.addChild(sprite(PIXI.BLEND_MODES.NORMAL));
        add.addChild(sprite(PIXI.BLEND_MODES.ADD, 0.7),
            sprite(PIXI.BLEND_MODES.ADD, 0.3));
        const copy = copyShip(hull, add)!;
        expect(copy.children.length).toBe(3);
        const blends = copy.children.map(c => (c as PIXI.Sprite).blendMode);
        expect(blends).toEqual([PIXI.BLEND_MODES.NORMAL,
            PIXI.BLEND_MODES.ADD, PIXI.BLEND_MODES.ADD]);
        expect(copy.children.map(c => c.alpha)).toEqual([1, 0.7, 0.3]);
        expect(copy.position.x).toBe(40);
        expect(copy.position.y).toBe(50);
    });

    it('copies a single-container graphic as before', () => {
        const space = new PIXI.Container();
        const hull = new PIXI.Container();
        space.addChild(hull);
        hull.addChild(sprite(PIXI.BLEND_MODES.NORMAL),
            sprite(PIXI.BLEND_MODES.ADD));
        expect(copyShip(hull)!.children.length).toBe(2);
        expect(copyShip(undefined)).toBeUndefined();
    });
});
