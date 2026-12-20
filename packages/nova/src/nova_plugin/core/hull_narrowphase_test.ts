import 'jasmine';
import SAT from 'sat';
import { CompositeHull, sweptHullTime } from './collisions_plugin.js';
import { boxDecides, Shape } from './hull_narrowphase.js';

/**
 * The narrowphase answers exactly as SAT.js and the unculled swept test do:
 * compared here, bit for bit, on random seeded hulls (near misses, touches,
 * shapes inside each other), and on hulls with polygons that are not convex or
 * have no area, where SAT's answer is not the geometric one.
 */

function lcg(seed: number) {
    let state = seed >>> 0;
    return () => {
        state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
        return state / 4294967296;
    };
}
type Points = [number, number][];

/** A convex polygon: points of an ellipse, in order round it. */
function convex(random: () => number): Points {
    const corners = 3 + Math.floor(random() * 6);
    const [cx, cy] = [(random() - 0.5) * 60, (random() - 0.5) * 60];
    const [rx, ry] = [1 + random() * 30, 1 + random() * 30];
    const turns = Array.from({ length: corners },
        () => random() * 2 * Math.PI).sort((a, b) => a - b);
    const way = random() < 0.5 ? 1 : -1;
    return turns.map(t => [cx + rx * Math.cos(way * t), cy + ry * Math.sin(way * t)]);
}

/** What a sprite's mask can decompose into, sound or not. */
function anyPoints(random: () => number): Points {
    const kind = random();
    const at = () => (random() - 0.5) * 50;
    if (kind < 0.6) {
        return convex(random);
    } else if (kind < 0.7) { // Any order: often neither convex nor simple.
        return Array.from({ length: 5 }, () => [at(), at()]);
    } else if (kind < 0.78) { // No area: a segment, there and back.
        const [x, y, dx, dy] = [at(), at(), at(), at()];
        return [[x, y], [x + dx, y + dy], [x + dx / 2, y + dy / 2]];
    } else if (kind < 0.84) { // A single point.
        const [x, y] = [at(), at()];
        return [[x, y], [x, y], [x, y]];
    } else if (kind < 0.92) { // A needle.
        const [x, y] = [at(), at()];
        return [[x, y], [x + 40, y + 1e-3 * random()], [x + 40, y + 0.1 * random()]];
    }
    const [x, y] = [at(), at()]; // A box whose sides meet others' exactly.
    return [[x, y], [x + 8, y], [x + 8, y + 8], [x, y + 8]]
        .map(([a, b]) => [Math.round(a), Math.round(b)]);
}

type Spec = { circle: number } | { points: Points };

function anySpecs(random: () => number): Spec[] {
    return Array.from({ length: 1 + Math.floor(random() * 4) }, () =>
        random() < 0.12 ? { circle: random() * 25 }
            : { points: anyPoints(random) });
}

function shapesOf(specs: readonly Spec[]): Shape[] {
    return specs.map(spec => 'circle' in spec
        ? new SAT.Circle(new SAT.Vector(), spec.circle)
        : new SAT.Polygon(new SAT.Vector(),
            spec.points.map(([x, y]) => new SAT.Vector(x, y))));
}

/** The shapes turned and placed by SAT.js itself. */
function satShapes(specs: readonly Spec[], angle: number, x: number, y: number) {
    const shapes = shapesOf(specs);
    for (const shape of shapes) {
        shape.pos = new SAT.Vector(x, y);
        if (shape instanceof SAT.Polygon) {
            shape.setAngle(angle);
        }
    }
    return shapes;
}

function satCollides(a: Shape[], b: Shape[]) {
    return a.some(p => b.some(q => p instanceof SAT.Polygon
        ? q instanceof SAT.Polygon ? SAT.testPolygonPolygon(p, q)
            : SAT.testPolygonCircle(p, q)
        : q instanceof SAT.Polygon ? SAT.testCirclePolygon(p, q)
            : SAT.testCircleCircle(p, q)));
}

/** One shape in a hull of its own, whose box never decides. */
function undecided(spec: Spec, angle: number, x: number, y: number) {
    const hull = new CompositeHull(shapesOf([spec]), undefined, [false]);
    hull.angle = angle;
    hull.pos = new SAT.Vector(x, y);
    return hull;
}

/** The swept test as it was: every pair of shapes, every edge normal. */
function plainSweptTime(a: readonly CompositeHull[],
    b: readonly CompositeHull[], dx: number, dy: number): number | undefined {
    let earliest: number | undefined;
    for (const p of a) {
        for (const q of b) {
            const time = sweptHullTime(p, q, dx, dy);
            if (time !== undefined
                && (earliest === undefined || time < earliest)) {
                earliest = time;
            }
        }
    }
    return earliest;
}

describe('hull narrowphase', () => {
    it('turns, touches and sweeps exactly as SAT.js and the plain loops do', () => {
        let hits = 0;
        let sweptHits = 0;
        for (let seed = 1; seed <= 40; seed++) {
            const random = lcg(seed);
            const specsA = anySpecs(random);
            const specsB = anySpecs(random);
            const a = new CompositeHull(shapesOf(specsA));
            const b = new CompositeHull(shapesOf(specsB));
            for (let step = 0; step < 150; step++) {
                const turnA = random() < 0.2 ? 0 : random() * 7 - 3.5;
                const turnB = random() < 0.2 ? 0 : random() * 7 - 3.5;
                const ax = Math.round(random() * 2000) / 10;
                const ay = random() * 100;
                const bx = ax + Math.round((random() - 0.5) * 120);
                const by = random() < 0.2 ? ay : ay + (random() - 0.5) * 120;
                a.angle = turnA;
                a.pos = new SAT.Vector(ax, ay);
                b.angle = turnB;
                b.pos = new SAT.Vector(bx, by);
                const satA = satShapes(specsA, turnA, ax, ay);
                const satB = satShapes(specsB, turnB, bx, by);

                // Asked first, before anything brings the edges up to date.
                const touching = a.collides(b);
                expect(touching).toBe(satCollides(satA, satB));
                hits += touching ? 1 : 0;

                const dx = random() < 0.1 ? 0 : (random() - 0.5) * 160;
                const dy = random() < 0.1 ? 0 : (random() - 0.5) * 160;
                const time = sweptHullTime(a, b, dx, dy);
                expect(time).toBe(plainSweptTime(
                    specsA.map(spec => undecided(spec, turnA, ax, ay)),
                    specsB.map(spec => undecided(spec, turnB, bx, by)),
                    dx, dy));
                sweptHits += time === undefined ? 0 : 1;

                for (const [mine, sats] of [[a, satA], [b, satB]] as const) {
                    mine.shapes.forEach((shape, i) => {
                        const sat = sats[i];
                        if (shape instanceof SAT.Polygon
                            && sat instanceof SAT.Polygon) {
                            expect(shape.calcPoints).toEqual(sat.calcPoints);
                            expect(shape.edges).toEqual(sat.edges);
                            expect(shape.normals).toEqual(sat.normals);
                        }
                    });
                }
            }
        }
        // Both answers, often.
        expect(hits).toBeGreaterThan(500);
        expect(hits).toBeLessThan(5500);
        expect(sweptHits).toBeGreaterThan(hits);
        expect(sweptHits).toBeLessThan(5900);
    });

    it('lets a box decide only for a convex shape with blunt corners', () => {
        const decides = (points: Points) =>
            boxDecides(shapesOf([{ points }])[0]);
        expect(decides([[0, 0], [8, 0], [8, 8], [0, 8]])).toBeTrue();
        expect(decides([[0, 8], [8, 8], [8, 0], [0, 0]])).toBeTrue();
        // A corner on a straight side.
        expect(decides([[0, 0], [4, 0], [8, 0], [8, 8], [0, 8]])).toBeTrue();
        expect(decides([[0, 0], [8, 0], [2, 2], [0, 8]])).toBeFalse();
        expect(decides([[0, 0], [8, 8], [8, 0], [0, 8]])).toBeFalse();
        expect(decides([[0, 0], [8, 0], [4, 0]])).toBeFalse();
        expect(decides([[3, 3], [3, 3], [3, 3]])).toBeFalse();
        expect(decides([[0, 0], [40, 0], [40, 0.1]])).toBeFalse();
        // A five-pointed star drawn in one stroke: it turns one way only.
        const star: Points = [0, 2, 4, 1, 3].map(k => [
            Math.cos(k * 2 * Math.PI / 5), Math.sin(k * 2 * Math.PI / 5)]);
        expect(decides(star)).toBeFalse();
    });
});
