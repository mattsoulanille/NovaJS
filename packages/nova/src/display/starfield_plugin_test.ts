import 'jasmine';
import { Vector } from 'nova_ecs/datatypes/vector';
import * as PIXI from 'pixi.js';
import { installHeadlessPixi } from '../spaceport/headless_pixi_fixture.js';
import { STAR_DENSITY, STAR_FACTOR_RANGE, Starfield } from './starfield_plugin.js';

/** The visible star sprites attached to the starfield's container. */
function sprites(starfield: Starfield) {
    return starfield.container.children.filter(
        (c): c is PIXI.Sprite => c instanceof PIXI.Sprite && c.visible);
}

/** PIXI.Texture.WHITE is 16 px, so the field has a 17 px margin per side. */
const FUDGE = 17;

/** The original's fullscreen spread: 19.6 stars on 1726x1080. */
const FULLSCREEN_ORIGINAL = 10.5e-6;

describe('Starfield, wrapping (the original; "Fixed starfield" off)', () => {
    beforeAll(() => installHeadlessPixi());

    function make(seed = 'nova:130', density = FULLSCREEN_ORIGINAL,
        positionFactorRange = STAR_FACTOR_RANGE) {
        return new Starfield({
            textures: [PIXI.Texture.WHITE], density, positionFactorRange, seed,
            anchored: false,
        });
    }

    it('holds density x the padded view area stars, whatever the ship does', () => {
        const starfield = make();
        expect(starfield.isAnchored).toBe(false);
        // Nothing before the first resize.
        expect(sprites(starfield).length).toBe(0);

        starfield.resize(1726, 1080);
        const expected = Math.round(FULLSCREEN_ORIGINAL
            * (1726 + 2 * FUDGE) * (1080 + 2 * FUDGE));
        // The fullscreen original: about 20 stars on a 1726x1080 play area.
        expect(expected).toBeGreaterThanOrEqual(18);
        expect(expected).toBeLessThanOrEqual(24);
        for (const ship of [new Vector(0, 0), new Vector(5000, -4000),
            new Vector(-9999, 9999)]) {
            starfield.draw(ship);
            expect(sprites(starfield).length).toBe(expected);
        }
    });

    it('keeps the same first stars when the view grows or shrinks', () => {
        const starfield = make();
        starfield.resize(800, 600);
        const small = starfield.stars.map(s => [s.u, s.v, s.factor]);
        starfield.resize(1920, 1080);
        expect(starfield.stars.length).toBeGreaterThan(small.length);
        expect(starfield.stars.slice(0, small.length)
            .map(s => [s.u, s.v, s.factor])).toEqual(small);
        starfield.resize(800, 600);
        expect(sprites(starfield).length).toBe(small.length);
    });

    it('draws every star on a whole pixel inside the padded view', () => {
        const starfield = make();
        starfield.resize(1280, 800);
        for (const ship of [new Vector(0, 0), new Vector(1234.56, -987.25),
            new Vector(-10000, 3000.5)]) {
            starfield.draw(ship);
            for (const s of sprites(starfield)) {
                expect(Number.isInteger(s.position.x)).toBe(true);
                expect(Number.isInteger(s.position.y)).toBe(true);
                expect(s.position.x).toBeGreaterThanOrEqual(-(1280 + 2 * FUDGE) / 2 - 1);
                expect(s.position.x).toBeLessThan((1280 + 2 * FUDGE) / 2);
                expect(s.position.y).toBeGreaterThanOrEqual(-(800 + 2 * FUDGE) / 2 - 1);
                expect(s.position.y).toBeLessThan((800 + 2 * FUDGE) / 2);
            }
        }
    });

    it('moves each star at (1 - factor) of the ship, and a star that wraps '
        + 'comes back at the opposite edge at a new place along it', () => {
        const starfield = make('nova:131', 30e-6);
        starfield.resize(640, 480);
        const width = 640 + 2 * FUDGE;
        const stars = starfield.stars;
        // Between two wraps (each star at a lap boundary only once in a
        // long while), a small step shifts every star that did not wrap by
        // about -dx * (1 - factor) and leaves its row alone.
        starfield.draw(new Vector(0, 0));
        const at0 = stars.map(s => [s.sprite.position.x, s.sprite.position.y]);
        starfield.draw(new Vector(10, 0));
        let wrapped = 0;
        stars.forEach((s, i) => {
            const dx = s.sprite.position.x - at0[i]![0]!;
            const want = -10 * (1 - s.factor);
            if (Math.abs(dx - want) <= 1) {
                expect(s.sprite.position.y).toBe(at0[i]![1]!);
            } else {
                // Wrapped from the left edge to the right one.
                wrapped++;
                expect(Math.abs(dx - want - width)).toBeLessThanOrEqual(1);
            }
        });
        expect(wrapped).toBeLessThan(stars.length / 4);

        // One star over many laps across the left edge: back on the right
        // edge each time, on rows spread over the field.
        const star = stars[0]!;
        const speed = 1 - star.factor;
        const rows = new Set<number>();
        for (let lap = 0; lap < 20; lap++) {
            starfield.draw(new Vector(lap * width / speed, 0));
            rows.add(star.sprite.position.y);
            expect(Math.abs(star.sprite.position.x)).toBeLessThanOrEqual(width / 2 + 1);
        }
        expect(rows.size).toBeGreaterThan(15);
    });

    it('places the stars by the ship\'s position alone', () => {
        const starfield = make();
        starfield.resize(1280, 800);
        const at = (ship: Vector) => {
            starfield.draw(ship);
            return sprites(starfield).map(s => [s.position.x, s.position.y]);
        };
        const a = at(new Vector(321, -654));
        at(new Vector(9000, 4000));
        at(new Vector(-5000, 12));
        expect(at(new Vector(321, -654))).toEqual(a);
    });

    it('spreads the speeds over the measured 0.65-1.0 of the ship\'s', () => {
        const starfield = make('nova:200', 200e-6);
        starfield.resize(1920, 1080);
        const speeds = starfield.stars.map(s => 1 - s.factor);
        expect(Math.min(...speeds)).toBeGreaterThanOrEqual(0.65);
        expect(Math.max(...speeds)).toBeLessThanOrEqual(1);
        expect(Math.min(...speeds)).toBeLessThan(0.67);
        expect(Math.max(...speeds)).toBeGreaterThan(0.98);
    });

    it('applies dim() to the current stars and to ones a resize adds', () => {
        const starfield = make();
        starfield.resize(800, 600);
        starfield.dim(factor => 0.8 - factor);
        for (const s of starfield.stars) {
            expect(s.sprite.alpha).toBeCloseTo(0.8 - s.factor);
        }
        starfield.resize(1920, 1200);
        starfield.draw(new Vector(6000, 6000));
        for (const s of starfield.stars) {
            expect(s.sprite.alpha).toBeCloseTo(0.8 - s.factor);
        }
        starfield.dim(() => 0.25);
        for (const s of sprites(starfield)) {
            expect(s.alpha).toBeCloseTo(0.25);
        }
    });

    it('produces deterministic star placement for the same seed', () => {
        const a = make('same-seed');
        const b = make('same-seed');
        a.resize(800, 600);
        b.resize(800, 600);
        a.draw(new Vector(123, -456));
        b.draw(new Vector(123, -456));
        const coords = (sf: Starfield) => sprites(sf)
            .map(s => [s.position.x, s.position.y]);
        expect(coords(a)).toEqual(coords(b));
        expect(coords(a).length).toBeGreaterThan(0);
        const c = make('other-seed');
        c.resize(800, 600);
        c.draw(new Vector(123, -456));
        expect(coords(c)).not.toEqual(coords(a));
    });

    it('follows a density change at once', () => {
        const starfield = make();
        starfield.resize(1726, 1080);
        starfield.draw(new Vector(0, 0));
        const before = sprites(starfield).length;
        starfield.setDensity(STAR_DENSITY);
        starfield.draw(new Vector(0, 0));
        expect(sprites(starfield).length).toBe(Math.round(STAR_DENSITY
            * (1726 + 2 * FUDGE) * (1080 + 2 * FUDGE)));
        expect(sprites(starfield).length).toBeGreaterThan(4 * before);
    });
});

describe('Starfield, world-anchored ("Fixed starfield", the default)', () => {
    beforeAll(() => installHeadlessPixi());

    function make(seed = 'nova:130', density = STAR_DENSITY) {
        return new Starfield({
            textures: [PIXI.Texture.WHITE], density,
            positionFactorRange: STAR_FACTOR_RANGE, seed,
        });
    }

    /** Sprite positions after drawing at `ship`, sorted. */
    function at(starfield: Starfield, ship: Vector) {
        starfield.draw(ship);
        return sprites(starfield).map(s => `${s.position.x},${s.position.y}`)
            .sort();
    }

    it('is the default, and is evenly dense at the windowed original\'s '
        + 'density everywhere in the system', () => {
        const starfield = make();
        expect(starfield.isAnchored).toBe(true);
        starfield.resize(1726, 1080);
        const field = (1726 + 2 * FUDGE) * (1080 + 2 * FUDGE);
        const want = STAR_DENSITY * field;
        const counts: number[] = [];
        for (const ship of [new Vector(0, 0), new Vector(5000, -4000),
            new Vector(-9999, 9999), new Vector(9999, 0), new Vector(-3210, -8765)]) {
            starfield.draw(ship);
            counts.push(sprites(starfield).length);
        }
        const mean = counts.reduce((a, b) => a + b, 0) / counts.length;
        expect(mean).toBeGreaterThan(0.85 * want);
        expect(mean).toBeLessThan(1.15 * want);
        for (const n of counts) {
            expect(n).toBeGreaterThan(0.6 * want);
            expect(n).toBeLessThan(1.4 * want);
        }
    });

    it('shows the same stars at the same place: away and back', () => {
        const starfield = make();
        starfield.resize(1280, 800);
        const here = new Vector(1234.5, -987.25);
        const first = at(starfield, here);
        expect(first.length).toBeGreaterThan(20);
        // Fly far away (the cell cache is pruned) and come back.
        for (let x = 0; x < 20000; x += 700) {
            at(starfield, new Vector(here.x + x, here.y - x / 2));
        }
        expect(at(starfield, here)).toEqual(first);
        // A fresh starfield for the same system shows them too.
        const again = make();
        again.resize(1280, 800);
        expect(at(again, here)).toEqual(first);
        // Another system shows others.
        const other = make('nova:131');
        other.resize(1280, 800);
        expect(at(other, here)).not.toEqual(first);
    });

    it('moves each star at (1 - factor) of the ship, on whole pixels, '
        + 'with speeds over the measured 0.65-1.0', () => {
        const starfield = make();
        starfield.resize(1280, 800);
        starfield.draw(new Vector(100, 50));
        const stars = [...starfield.stars];
        const before = stars.map(s => [s.sprite.position.x, s.sprite.position.y]);
        starfield.draw(new Vector(110, 50));
        let moved = 0;
        stars.forEach((s, i) => {
            if (s.sprite.parent !== starfield.container || !s.sprite.visible) {
                return;
            }
            moved++;
            const want = -10 * (1 - s.factor);
            expect(Math.abs(s.sprite.position.x - before[i]![0]! - want))
                .toBeLessThanOrEqual(1);
            expect(s.sprite.position.y).toBe(before[i]![1]!);
            expect(Number.isInteger(s.sprite.position.x)).toBe(true);
        });
        expect(moved).toBeGreaterThan(stars.length * 0.9);
        const speeds = stars.map(s => 1 - s.factor);
        expect(Math.min(...speeds)).toBeGreaterThanOrEqual(0.65);
        expect(Math.max(...speeds)).toBeLessThanOrEqual(1);
    });

    it('only draws stars inside the padded view', () => {
        const starfield = make();
        starfield.resize(1280, 800);
        for (const ship of [new Vector(0, 0), new Vector(-7777, 4321)]) {
            starfield.draw(ship);
            for (const s of sprites(starfield)) {
                expect(Math.abs(s.position.x)).toBeLessThanOrEqual((1280 + 2 * FUDGE) / 2);
                expect(Math.abs(s.position.y)).toBeLessThanOrEqual((800 + 2 * FUDGE) / 2);
            }
        }
    });

    it('applies dim() to the drawn stars and to ones dealt later', () => {
        const starfield = make();
        starfield.resize(800, 600);
        starfield.draw(new Vector(0, 0));
        starfield.dim(() => 0.4);
        for (const s of sprites(starfield)) {
            expect(s.alpha).toBeCloseTo(0.4);
        }
        starfield.draw(new Vector(9000, 9000));
        expect(sprites(starfield).length).toBeGreaterThan(0);
        for (const s of sprites(starfield)) {
            expect(s.alpha).toBeCloseTo(0.4);
        }
    });

    it('follows a density change, still the same stars for that density', () => {
        const starfield = make();
        starfield.resize(1280, 800);
        const here = new Vector(300, 300);
        const dense = at(starfield, here);
        starfield.setDensity(STAR_DENSITY / 4);
        const sparse = at(starfield, here);
        expect(sparse.length).toBeLessThan(dense.length / 2);
        starfield.setDensity(STAR_DENSITY);
        expect(at(starfield, here)).toEqual(dense);
    });

    it('switches to the wrapping field and back', () => {
        const starfield = make();
        starfield.resize(1280, 800);
        const here = new Vector(42, -42);
        const anchored = at(starfield, here);
        starfield.setAnchored(false);
        expect(starfield.isAnchored).toBe(false);
        const wrapping = at(starfield, here);
        expect(wrapping.length).toBe(Math.round(STAR_DENSITY
            * (1280 + 2 * FUDGE) * (800 + 2 * FUDGE)));
        expect(wrapping).not.toEqual(anchored);
        starfield.setAnchored(true);
        expect(at(starfield, here)).toEqual(anchored);
    });
});
