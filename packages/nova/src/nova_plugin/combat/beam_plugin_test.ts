import "jasmine";
import SAT from "sat";
import { Vector } from 'nova_ecs/datatypes/vector';
import { beamHullHitFraction } from './beam_plugin.js';

// Helper: build a SAT.Polygon from world-space corner points.
function polygon(...corners: [number, number][]): SAT.Polygon {
    return new SAT.Polygon(new SAT.Vector(0, 0),
        corners.map(([x, y]) => new SAT.Vector(x, y)));
}

describe('beamHullHitFraction', () => {
    // A 100-unit beam pointing straight up (in Nova, -y is up / forward).
    // start (0, 0) -> end (0, -100). Fraction * 100 = distance travelled.
    const start = new Vector(0, 0);
    const end = new Vector(0, -100);

    // Reference "Stray shots and hostility (strayshot)" + its backlog
    // follow-up: a beam starting inside a ship passes through it unless it
    // is aimed at that ship.
    describe('origin inside a single convex polygon', () => {
        // A square from (-50,-50) to (50,50) that contains the origin.
        const square = polygon([-50, -50], [50, -50], [50, 50], [-50, 50]);

        it('passes through when not aimed at the hull (Infinity)', () => {
            expect(beamHullHitFraction(start, end, [square])).toBe(Infinity);
        });

        it('hits at the origin (fraction 0) when aimed at the hull', () => {
            expect(beamHullHitFraction(start, end, [square], true)).toBe(0);
        });

        it('works regardless of vertex winding order', () => {
            // Same square but wound the opposite way.
            const wound = polygon([-50, 50], [50, 50], [50, -50], [-50, -50]);
            expect(beamHullHitFraction(start, end, [wound], true)).toBe(0);
            expect(beamHullHitFraction(start, end, [wound])).toBe(Infinity);
        });
    });

    describe('origin inside one component of a multi-polygon (ACD) hull', () => {
        // Two components of one hull. The origin is inside the second one;
        // the beam would cross the first further on.
        const ahead = polygon([-20, -80], [20, -80], [20, -60], [-20, -60]);
        const containsOrigin = polygon([-30, -30], [30, -30], [30, 30], [-30, 30]);

        it('aimed: an immediate hit even with other components ahead', () => {
            expect(beamHullHitFraction(start, end, [ahead, containsOrigin], true))
                .toBe(0);
        });

        it('not aimed: passes through the WHOLE hull, the components ahead '
            + 'included', () => {
            expect(beamHullHitFraction(start, end, [ahead, containsOrigin]))
                .toBe(Infinity);
        });
    });

    describe('origin outside, beam ray crosses the hull', () => {
        it('returns the edge-crossing fraction unchanged', () => {
            // Square from y=-80..-40 (in front of the beam origin). The upward
            // beam enters its near edge at y=-40 => fraction 0.4.
            const square = polygon([-20, -80], [20, -80], [20, -40], [-20, -40]);
            const fraction = beamHullHitFraction(start, end, [square]);
            expect(fraction).toBeCloseTo(0.4, 10);
        });

        it('does not hit a hull entirely off to the side', () => {
            const square = polygon([100, -80], [140, -80], [140, -40], [100, -40]);
            const fraction = beamHullHitFraction(start, end, [square]);
            expect(fraction).toBe(Infinity);
        });
    });

    describe('origin in the concave gap of a decomposed hull', () => {
        it('does NOT immediately hit and proceeds to the far component', () => {
            // A U-shape opening downward (toward the beam origin), decomposed
            // into two vertical rectangles (the prongs) plus a top bar.
            //   left prong:  x in [-40,-20]
            //   right prong: x in [ 20, 40]
            //   top bar:     y in [-100,-80], joining the prongs
            // The origin (0,0) sits in the notch BETWEEN the prongs - outside
            // every convex component. The upward beam passes cleanly between the
            // prongs and hits the underside of the top bar at y=-80 (fraction .8).
            const leftProng = polygon([-40, -80], [-20, -80], [-20, 0], [-40, 0]);
            const rightProng = polygon([20, -80], [40, -80], [40, 0], [20, 0]);
            const topBar = polygon([-40, -100], [40, -100], [40, -80], [-40, -80]);

            const fraction = beamHullHitFraction(start, end,
                [leftProng, rightProng, topBar]);

            // Not an immediate origin hit...
            expect(fraction).toBeGreaterThan(0);
            // ...it reaches the far top bar instead.
            expect(fraction).toBeCloseTo(0.8, 10);
        });
    });

    describe('circle components', () => {
        it('origin inside a circle: a hit at once when aimed, else through',
            () => {
                const circle = new SAT.Circle(new SAT.Vector(0, 0), 50);
                expect(beamHullHitFraction(start, end, [circle], true)).toBe(0);
                expect(beamHullHitFraction(start, end, [circle])).toBe(Infinity);
            });

        it('returns the near-edge crossing when the origin is outside a circle', () => {
            // Circle centred at (0,-60), radius 20 => near edge at y=-40.
            const circle = new SAT.Circle(new SAT.Vector(0, -60), 20);
            const fraction = beamHullHitFraction(start, end, [circle]);
            expect(fraction).toBeCloseTo(0.4, 10);
        });
    });
});
