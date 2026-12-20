import SAT from 'sat';

/**
 * The inner loops of hull against hull, written out so that they cost less
 * than SAT.js's and answer EXACTLY as it does: the same operations on the same
 * numbers in the same order, bit for bit (hull_narrowphase_test.ts holds them
 * to SAT.js itself). Collision answers are simulation results, so nothing here
 * may be merely close.
 */

export type Shape = SAT.Polygon | SAT.Circle;

/**
 * SAT.Polygon's setAngle for a whole hull's polygons, except for the edges and
 * normals (recalcEdges): one sine and cosine for all the vertices, where
 * SAT.Vector.rotate takes four for each.
 */
export function turnShapes(shapes: readonly Shape[], angle: number) {
    const cos = angle === 0 ? 1 : Math.cos(angle);
    const sin = angle === 0 ? 0 : Math.sin(angle);
    for (let s = 0; s < shapes.length; s++) {
        const shape = shapes[s];
        if (shape instanceof SAT.Circle) {
            continue;
        }
        shape.angle = angle;
        const { points, calcPoints, offset } = shape;
        for (let i = 0; i < points.length; i++) {
            const x = points[i].x + offset.x;
            const y = points[i].y + offset.y;
            const out = calcPoints[i];
            if (angle !== 0) {
                out.x = x * cos - y * sin;
                out.y = x * sin + y * cos;
            } else {
                out.x = x;
                out.y = y;
            }
        }
    }
}

/** The rest of SAT.Polygon's _recalc, after turnShapes. */
export function recalcEdges(shapes: readonly Shape[]) {
    for (let s = 0; s < shapes.length; s++) {
        const shape = shapes[s];
        if (shape instanceof SAT.Circle) {
            continue;
        }
        const { calcPoints, edges, normals } = shape;
        const count = calcPoints.length;
        for (let i = 0; i < count; i++) {
            const from = calcPoints[i];
            const to = calcPoints[i + 1 < count ? i + 1 : 0];
            const ex = to.x - from.x;
            const ey = to.y - from.y;
            edges[i].x = ex;
            edges[i].y = ey;
            let nx = ey;
            let ny = -ex;
            const length = Math.sqrt(nx * nx + ny * ny);
            if (length > 0) {
                nx = nx / length;
                ny = ny / length;
            }
            normals[i].x = nx;
            normals[i].y = ny;
        }
    }
}

/** Whether one of `axes` (a's or b's normals) separates the two polygons. */
function separates(axes: readonly SAT.Vector[], aPoints: readonly SAT.Vector[],
    bPoints: readonly SAT.Vector[], offsetX: number, offsetY: number) {
    for (let i = 0; i < axes.length; i++) {
        const nx = axes[i].x;
        const ny = axes[i].y;
        let minA = Number.MAX_VALUE;
        let maxA = -Number.MAX_VALUE;
        for (let k = 0; k < aPoints.length; k++) {
            const p = aPoints[k].x * nx + aPoints[k].y * ny;
            if (p < minA) { minA = p; }
            if (p > maxA) { maxA = p; }
        }
        let minB = Number.MAX_VALUE;
        let maxB = -Number.MAX_VALUE;
        for (let k = 0; k < bPoints.length; k++) {
            const p = bPoints[k].x * nx + bPoints[k].y * ny;
            if (p < minB) { minB = p; }
            if (p > maxB) { maxB = p; }
        }
        const offset = offsetX * nx + offsetY * ny;
        if (minA > maxB + offset || minB + offset > maxA) {
            return true;
        }
    }
    return false;
}

/** SAT.testPolygonPolygon(a, b) without a response. */
export function polygonsTouch(a: SAT.Polygon, b: SAT.Polygon): boolean {
    const offsetX = b.pos.x - a.pos.x;
    const offsetY = b.pos.y - a.pos.y;
    return !separates(a.normals, a.calcPoints, b.calcPoints, offsetX, offsetY)
        && !separates(b.normals, a.calcPoints, b.calcPoints, offsetX, offsetY);
}

/**
 * How far apart (px, along an axis) two shapes' boxes must be for the boxes to
 * answer instead of the exact test. See boxDecides.
 */
export const BOX_GAP = 0.01;

/** The least interior angle (radians, about its sine) boxDecides accepts. */
const MIN_CORNER = 0.01;

/**
 * Whether `shape`'s box may settle that it touches nothing: boxes BOX_GAP
 * apart then mean that the exact tests (polygonsTouch and the swept test,
 * which look for a gap along the polygons' EDGE NORMALS only) find a gap too.
 *
 * That is geometry for two convex polygons, but a hull's polygons are data.
 * One that is not convex, or has no area, can have no edge normal along which
 * the gap shows, and SAT then calls it a hit; such a hit is today's result,
 * so such a shape always goes to the exact test. For two that pass, the gap
 * along the best edge normal is at least the distance between them times the
 * sine of half their sharpest corner: BOX_GAP * MIN_CORNER / 2 = 5e-5 px, far
 * above the rounding in either test (about 1e-11 px).
 */
export function boxDecides(shape: Shape): boolean {
    if (shape instanceof SAT.Circle) {
        // (The swept test takes the 16-gon inside it.)
        return shape.r > 0.1;
    }
    const corners: SAT.Vector[] = [];
    for (const point of shape.points) {
        const last = corners[corners.length - 1];
        if (!last || last.x !== point.x || last.y !== point.y) {
            corners.push(point);
        }
    }
    while (corners.length > 1
        && corners[0].x === corners[corners.length - 1].x
        && corners[0].y === corners[corners.length - 1].y) {
        corners.pop();
    }
    const n = corners.length;
    if (n < 3) {
        return false;
    }
    let side = 0;
    for (let i = 0; i < n; i++) {
        const a = corners[i];
        const b = corners[(i + 1) % n];
        const c = corners[(i + 2) % n];
        const ex = b.x - a.x;
        const ey = b.y - a.y;
        const length = Math.sqrt(ex * ex + ey * ey);
        // Every other corner on one and the same side of every edge.
        for (const p of corners) {
            const distance = ((p.x - a.x) * ey - (p.y - a.y) * ex) / length;
            if (Math.abs(distance) <= 1e-9) {
                continue;
            }
            if (!Number.isFinite(distance)
                || (side !== 0 && side !== Math.sign(distance))) {
                return false;
            }
            side = Math.sign(distance);
        }
        // No corner sharper than MIN_CORNER.
        const fx = c.x - b.x;
        const fy = c.y - b.y;
        const next = Math.sqrt(fx * fx + fy * fy);
        if (ex * fx + ey * fy < 0
            && Math.abs(ex * fy - ey * fx) < MIN_CORNER * length * next) {
            return false;
        }
    }
    return side !== 0;
}

/**
 * The shapes' boxes about the hull's position (minX, minY, maxX, maxY each),
 * into `out`. One that may not decide (`decides`) has no bounds: it is never
 * apart from anything.
 */
export function shapeBoxes(shapes: readonly Shape[],
    decides: readonly boolean[], out: Float64Array) {
    for (let s = 0; s < shapes.length; s++) {
        let minX = Infinity;
        let minY = Infinity;
        let maxX = -Infinity;
        let maxY = -Infinity;
        const shape = shapes[s];
        if (!decides[s]) {
            minX = minY = -Infinity;
            maxX = maxY = Infinity;
        } else if (shape instanceof SAT.Circle) {
            const ox = shape.offset?.x ?? 0;
            const oy = shape.offset?.y ?? 0;
            minX = ox - shape.r;
            minY = oy - shape.r;
            maxX = ox + shape.r;
            maxY = oy + shape.r;
        } else {
            const { calcPoints } = shape;
            for (let i = 0; i < calcPoints.length; i++) {
                const { x, y } = calcPoints[i];
                if (x < minX) { minX = x; }
                if (x > maxX) { maxX = x; }
                if (y < minY) { minY = y; }
                if (y > maxY) { maxY = y; }
            }
            if (!(minX <= maxX && minY <= maxY)) { // NaN vertices
                minX = minY = -Infinity;
                maxX = maxY = Infinity;
            }
        }
        out[4 * s] = minX;
        out[4 * s + 1] = minY;
        out[4 * s + 2] = maxX;
        out[4 * s + 3] = maxY;
    }
}
