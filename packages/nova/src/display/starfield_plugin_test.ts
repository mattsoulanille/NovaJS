import 'jasmine';
import { Vector } from 'nova_ecs/datatypes/vector';
import * as PIXI from 'pixi.js';
import { installHeadlessPixi } from '../spaceport/headless_pixi_fixture.js';
import { Starfield } from './starfield_plugin.js';

describe('Starfield spatial grid and lazy sprites', () => {
    beforeAll(() => installHeadlessPixi());

    it('draws only stars inside the viewport, lazily materializes sprites, and handles resize', () => {
        const starfield = new Starfield({
            textures: [PIXI.Texture.WHITE],
            density: 0.00002,
            positionFactorRange: [0, 0.5],
            seed: 'nova:162',
        });

        // Construction should not attach any star sprites yet (only the graphics child).
        expect(starfield.container.children.length).toBe(1);

        starfield.resize(1280, 800);
        starfield.draw(new Vector(0, 0));
        const visibleAtOrigin = starfield.container.children.length - 1;
        expect(visibleAtOrigin).toBeGreaterThan(0);
        // Only the viewport's stars are attached, far fewer than the ~8000 total.
        expect(visibleAtOrigin).toBeLessThan(500);

        // Moving across the system swaps which stars are attached.
        starfield.draw(new Vector(5000, -4000));
        const visibleFar = starfield.container.children.length - 1;
        expect(visibleFar).toBeGreaterThan(0);
        expect(visibleFar).toBeLessThan(500);

        // Resizing detaches previous visible stars; next draw re-attaches them cleanly.
        starfield.resize(640, 400);
        expect(starfield.container.children.length).toBe(1);
        starfield.draw(new Vector(0, 0));
        const visibleSmaller = starfield.container.children.length - 1;
        expect(visibleSmaller).toBeGreaterThan(0);
        expect(visibleSmaller).toBeLessThan(visibleAtOrigin);
    });

    it('preserves dim() alpha for both already-visible and lazily created stars', () => {
        const starfield = new Starfield({
            textures: [PIXI.Texture.WHITE],
            density: 0.00002,
            positionFactorRange: [0, 0.5],
            seed: 'nova:155',
        });
        starfield.resize(1280, 800);
        // Dim BEFORE any star sprites have been materialized.
        starfield.dim(factor => 0.8 - 0.6 * factor);

        starfield.draw(new Vector(0, 0));
        const spritesOrigin = starfield.container.children.filter(
            (c): c is PIXI.Sprite => c instanceof PIXI.Sprite);
        expect(spritesOrigin.length).toBeGreaterThan(0);
        for (const sprite of spritesOrigin) {
            expect(sprite.alpha).toBeGreaterThanOrEqual(0.5 - 1e-6);
            expect(sprite.alpha).toBeLessThanOrEqual(0.8 + 1e-6);
        }

        // Scroll to a completely new region (materializing fresh sprites).
        starfield.draw(new Vector(6000, 6000));
        const spritesFar = starfield.container.children.filter(
            (c): c is PIXI.Sprite => c instanceof PIXI.Sprite);
        expect(spritesFar.length).toBeGreaterThan(0);
        for (const sprite of spritesFar) {
            expect(sprite.alpha).toBeGreaterThanOrEqual(0.5 - 1e-6);
            expect(sprite.alpha).toBeLessThanOrEqual(0.8 + 1e-6);
        }

        // Re-dimming updates both already-materialized and future stars.
        starfield.dim(() => 0.25);
        for (const sprite of spritesFar) {
            expect(sprite.alpha).toBeCloseTo(0.25);
        }
        starfield.draw(new Vector(-6000, -6000));
        const spritesOther = starfield.container.children.filter(
            (c): c is PIXI.Sprite => c instanceof PIXI.Sprite);
        expect(spritesOther.length).toBeGreaterThan(0);
        for (const sprite of spritesOther) {
            expect(sprite.alpha).toBeCloseTo(0.25);
        }
    });

    it('produces deterministic star placement for the same seed', () => {
        const a = new Starfield({
            textures: [PIXI.Texture.WHITE],
            density: 0.00001,
            positionFactorRange: [0, 0.5],
            seed: 'same-seed',
        });
        const b = new Starfield({
            textures: [PIXI.Texture.WHITE],
            density: 0.00001,
            positionFactorRange: [0, 0.5],
            seed: 'same-seed',
        });
        a.resize(800, 600);
        b.resize(800, 600);
        a.draw(new Vector(123, -456));
        b.draw(new Vector(123, -456));

        const coords = (sf: Starfield) => sf.container.children
            .filter((c): c is PIXI.Sprite => c instanceof PIXI.Sprite)
            .map(s => [s.position.x, s.position.y]);
        expect(coords(a)).toEqual(coords(b));
        expect(coords(a).length).toBeGreaterThan(0);
    });

    it('attaches exactly the stars a brute-force screen test finds, at the '
        + 'old RBush placement (pos + ship * (factor - 1))', () => {
            const starfield = new Starfield({
                textures: [PIXI.Texture.WHITE],
                density: 0.00002,
                positionFactorRange: [0, 0.5],
                seed: 'nova:130',
            });
            // The stars and the padded screen (resize adds `fudge`, the
            // largest star texture, on every side, as the RBush version
            // did), for the brute force: private on purpose.
            const internals = starfield as unknown as {
                allStars: Array<{ position: Vector, factor: number }>,
                screen: { width: number, height: number },
            };
            const stars = internals.allStars;
            const ships = [
                new Vector(0, 0), new Vector(1234.5, -987.25),
                new Vector(9990, 9990), new Vector(-10000, 3000),
                // Beyond the boundary: the grid's edge cells must cover it.
                new Vector(14000, -12500),
            ];
            for (const [width, height] of [[1280, 800], [640, 400], [1920, 1080]]) {
                starfield.resize(width!, height!);
                expect(internals.screen.width).toBeGreaterThan(width!);
                for (const ship of ships) {
                    starfield.draw(ship);
                    const expected = stars
                        .map(star => [
                            star.position.x + ship.x * (star.factor - 1),
                            star.position.y + ship.y * (star.factor - 1),
                        ] as const)
                        .filter(([x, y]) =>
                            Math.abs(x) <= internals.screen.width / 2
                            && Math.abs(y) <= internals.screen.height / 2)
                        .map(([x, y]) => `${x},${y}`)
                        .sort();
                    const actual = starfield.container.children
                        .filter((c): c is PIXI.Sprite => c instanceof PIXI.Sprite)
                        .map(s => `${s.position.x},${s.position.y}`)
                        .sort();
                    expect(actual).withContext(`${width}x${height} at ${ship.x},${ship.y}`)
                        .toEqual(expected);
                }
            }
        });
});
