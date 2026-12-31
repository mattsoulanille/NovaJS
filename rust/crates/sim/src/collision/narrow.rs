//! Narrowphase: TS `Hull.collides` and `boxesApart` (collisions_plugin.ts),
//! hull_narrowphase.ts `polygonsTouch`, and SAT.js 0.9 `testPolygonCircle`,
//! `testCirclePolygon`, `testCircleCircle` (no Response), operation for
//! operation.

use super::hull::{edge, PoseBuf, Posed, ShapeKind};

/// hull_narrowphase.ts `BOX_GAP`.
pub const BOX_GAP: f64 = 0.01;

/// Pre-shifted shape `a` bounding box for repeated `boxes_apart` tests
/// against every shape `j` of `b` (hoists `ba + (a.pos - b.pos) - sweep`
/// outside the inner `j` loop).
#[derive(Clone, Copy)]
pub(crate) struct ShiftedBox {
    #[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
    a_min: core::arch::wasm32::v128,
    #[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
    a_max: core::arch::wasm32::v128,
    #[cfg(not(all(target_arch = "wasm32", target_feature = "simd128")))]
    a_min: [f64; 2],
    #[cfg(not(all(target_arch = "wasm32", target_feature = "simd128")))]
    a_max: [f64; 2],
}

impl ShiftedBox {
    #[inline(always)]
    pub(crate) fn new(ba: &[f64; 4], x: f64, y: f64, dx: f64, dy: f64) -> ShiftedBox {
        #[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
        {
            use core::arch::wasm32::*;
            let pos = f64x2(x, y);
            // SAFETY: `ba` is `[f64; 4]` (32 contiguous bytes); `v128_load` supports arbitrary alignment.
            let (ba_min, ba_max) = unsafe {
                (
                    v128_load(ba.as_ptr() as *const v128),
                    v128_load(ba.as_ptr().add(2) as *const v128),
                )
            };
            let mut a_min = f64x2_add(ba_min, pos);
            let mut a_max = f64x2_add(ba_max, pos);
            if dx != 0.0 || dy != 0.0 {
                let zero = f64x2_splat(0.0);
                let d = f64x2(dx, dy);
                a_min = f64x2_sub(a_min, v128_bitselect(d, zero, f64x2_gt(d, zero)));
                a_max = f64x2_sub(a_max, v128_bitselect(d, zero, f64x2_lt(d, zero)));
            }
            ShiftedBox { a_min, a_max }
        }
        #[cfg(not(all(target_arch = "wasm32", target_feature = "simd128")))]
        {
            let a_min = [
                ba[0] + x - (if dx > 0.0 { dx } else { 0.0 }),
                ba[1] + y - (if dy > 0.0 { dy } else { 0.0 }),
            ];
            let a_max = [
                ba[2] + x - (if dx < 0.0 { dx } else { 0.0 }),
                ba[3] + y - (if dy < 0.0 { dy } else { 0.0 }),
            ];
            ShiftedBox { a_min, a_max }
        }
    }

    #[inline(always)]
    pub(crate) fn apart_from(&self, bb: &[f64; 4]) -> bool {
        #[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
        {
            use core::arch::wasm32::*;
            let gap = f64x2_splat(BOX_GAP);
            // SAFETY: `bb` is `[f64; 4]` (32 contiguous bytes).
            let (bb_min, bb_max) = unsafe {
                (
                    v128_load(bb.as_ptr() as *const v128),
                    v128_load(bb.as_ptr().add(2) as *const v128),
                )
            };
            v128_any_true(v128_or(
                f64x2_gt(self.a_min, f64x2_add(bb_max, gap)),
                f64x2_lt(self.a_max, f64x2_sub(bb_min, gap)),
            ))
        }
        #[cfg(not(all(target_arch = "wasm32", target_feature = "simd128")))]
        {
            self.a_min[0] > bb[2] + BOX_GAP
                || self.a_max[0] < bb[0] - BOX_GAP
                || self.a_min[1] > bb[3] + BOX_GAP
                || self.a_max[1] < bb[1] - BOX_GAP
        }
    }
}

/// TS `boxesApart(a, i, b, j, dx, dy)`.
#[inline]
pub fn boxes_apart(buf: &PoseBuf, a: &Posed, i: usize, b: &Posed, j: usize, dx: f64, dy: f64) -> bool {
    ShiftedBox::new(&buf.shape(a, i).bx, a.x - b.x, a.y - b.y, dx, dy).apart_from(&buf.shape(b, j).bx)
}

/// hull_narrowphase.ts `separates`.
#[inline]
fn separates(axes: &[[f64; 2]], a_pts: &[[f64; 2]], b_pts: &[[f64; 2]], ox: f64, oy: f64) -> bool {
    for axis in axes {
        let nx = axis[0];
        let ny = axis[1];
        let mut min_a = f64::MAX;
        let mut max_a = -f64::MAX;
        for p in a_pts {
            let d = p[0] * nx + p[1] * ny;
            if d < min_a { min_a = d; }
            if d > max_a { max_a = d; }
        }
        let mut min_b = f64::MAX;
        let mut max_b = -f64::MAX;
        for p in b_pts {
            let d = p[0] * nx + p[1] * ny;
            if d < min_b { min_b = d; }
            if d > max_b { max_b = d; }
        }
        let offset = ox * nx + oy * ny;
        if min_a > max_b + offset || min_b + offset > max_a {
            return true;
        }
    }
    false
}

/// Unnormalized inward-edge separation / containment test for convex polygons
/// (no `sqrt` and no `need_normals`). For edge `at -> next` with vector
/// `(ex, ey)`, the unnormalized inward normal is `(side * ey, -side * ex)` of
/// length `L = sqrt(ex^2 + ey^2)`, where `L <= |ex| + |ey| <= sqrt(2) * L`.
/// Scaling the margin by `|ex| + |ey|` ensures every decided result has true
/// unit-normal depth strictly beyond `±(1e-5 + 1e-9 * (|ox| + |oy|))`, well
/// clear of rounding differences vs `separates`; ambiguous, degenerate or
/// non-finite cases return `None` and fall back to `need_normals` + `separates`.
#[inline(always)]
pub(crate) fn reaches_in_raw(a: &[[f64; 2]], side: f64, b: &[[f64; 2]], ox: f64, oy: f64) -> Option<bool> {
    let n = a.len();
    if n == 0 || b.is_empty() {
        return None;
    }
    let scale = 1e-5 + 1e-9 * (ox.abs() + oy.abs());
    let mut sure = true;
    let mut at = a[0];
    for i in 0..n {
        let next = a[if i + 1 < n { i + 1 } else { 0 }];
        let ex = next[0] - at[0];
        let ey = next[1] - at[1];
        let margin = scale * (ex.abs() + ey.abs());
        if !(margin > 0.0 && margin.is_finite()) {
            return None;
        }
        let nx = side * ey;
        let ny = -side * ex;
        #[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
        let deepest = {
            use core::arch::wasm32::*;
            let m = b.len();
            let mut j;
            let mut acc = if m >= 2 {
                let nx2 = f64x2_splat(nx);
                let ny2 = f64x2_splat(ny);
                // SAFETY: `b[0]` and `b[1]` are in bounds (`m >= 2`), each 16 bytes.
                let mut best = unsafe {
                    let p0 = v128_load(b.as_ptr() as *const v128);
                    let p1 = v128_load(b.as_ptr().add(1) as *const v128);
                    let xs = i64x2_shuffle::<0, 2>(p0, p1);
                    let ys = i64x2_shuffle::<1, 3>(p0, p1);
                    f64x2_add(f64x2_mul(xs, nx2), f64x2_mul(ys, ny2))
                };
                j = 2;
                while j + 1 < m {
                    // SAFETY: `j + 1 < m`.
                    unsafe {
                        let p0 = v128_load(b.as_ptr().add(j) as *const v128);
                        let p1 = v128_load(b.as_ptr().add(j + 1) as *const v128);
                        let xs = i64x2_shuffle::<0, 2>(p0, p1);
                        let ys = i64x2_shuffle::<1, 3>(p0, p1);
                        let d = f64x2_add(f64x2_mul(xs, nx2), f64x2_mul(ys, ny2));
                        best = f64x2_pmax(best, d);
                    }
                    j += 2;
                }
                let swapped = i64x2_shuffle::<1, 0>(best, best);
                f64x2_extract_lane::<0>(f64x2_pmax(best, swapped))
            } else {
                j = 1;
                b[0][0] * nx + b[0][1] * ny
            };
            if j < m {
                let d = b[j][0] * nx + b[j][1] * ny;
                acc = if d > acc { d } else { acc };
            }
            acc
        };
        #[cfg(not(all(target_arch = "wasm32", target_feature = "simd128")))]
        let deepest = {
            let mut deepest = b[0][0] * nx + b[0][1] * ny;
            for p in &b[1..] {
                let d = p[0] * nx + p[1] * ny;
                deepest = if d > deepest { d } else { deepest };
            }
            deepest
        };
        let depth = deepest + (ox - at[0]) * nx + (oy - at[1]) * ny;
        if !depth.is_finite() {
            return None;
        }
        if depth < -margin {
            return Some(false);
        }
        sure &= depth > margin;
        at = next;
    }
    if sure { Some(true) } else { None }
}

/// Fast path of `polygons_touch` taking shared `&PoseBuf` so callers can keep
/// shape slices and shifted boxes live across iterations without reborrowing.
#[inline(always)]
fn polygons_touch_fast(
    calc: &[[f64; 2]],
    s1: u32, l1: u32, side_a: f64,
    s2: u32, l2: u32, side_b: f64,
    ox: f64, oy: f64,
) -> Option<bool> {
    if side_a != 0.0 && side_b != 0.0 {
        let a_pts = &calc[s1 as usize..(s1 + l1) as usize];
        let b_pts = &calc[s2 as usize..(s2 + l2) as usize];
        match reaches_in_raw(a_pts, side_a, b_pts, ox, oy) {
            Some(false) => return Some(false),
            sure => match reaches_in_raw(b_pts, side_b, a_pts, -ox, -oy) {
                Some(false) => return Some(false),
                Some(true) if sure.is_some() => return Some(true),
                _ => {}
            },
        }
    }
    None
}

/// hull_narrowphase.ts `polygonsTouch` of the `i`th shape of `a` and the
/// `j`th of `b`, both polygons (= SAT.testPolygonPolygon).
///
/// Two convex polygons are apart exactly when an edge of one has the other
/// beyond it: an edge of either is a face of their Minkowski difference. So
/// if neither test below is close, SAT finds (with its projections of both
/// onto each axis, both ways) the same: an axis with a gap of more than the
/// margin, or, with the difference reaching further than the margin around the
/// origin, an overlap of more than it on every axis.
#[inline]
pub fn polygons_touch(buf: &mut PoseBuf, a: &Posed, i: usize, b: &Posed, j: usize) -> bool {
    let (sa, sb) = (*buf.shape(a, i), *buf.shape(b, j));
    let (ShapeKind::Poly { start: s1, len: l1 }, ShapeKind::Poly { start: s2, len: l2 }) = (sa.kind, sb.kind) else {
        unreachable!("polygons");
    };
    let ox = b.x - a.x;
    let oy = b.y - a.y;
    if let Some(hit) = polygons_touch_fast(&buf.calc, s1, l1, sa.side, s2, l2, sb.side, ox, oy) {
        return hit;
    }
    polygons_touch_slow(buf, a, i, b, j, s1 as usize..(s1 + l1) as usize, s2 as usize..(s2 + l2) as usize, ox, oy)
}

#[cold]
#[inline(never)]
#[allow(clippy::too_many_arguments)]
fn polygons_touch_slow(buf: &mut PoseBuf, a: &Posed, i: usize, b: &Posed, j: usize,
    ar: core::ops::Range<usize>, br: core::ops::Range<usize>, ox: f64, oy: f64) -> bool {
    buf.need_normals(a, i);
    buf.need_normals(b, j);
    let a_pts = &buf.calc[ar.clone()];
    let b_pts = &buf.calc[br.clone()];
    let (an, bn) = (&buf.normals[ar], &buf.normals[br]);
    !separates(an, a_pts, b_pts, ox, oy) && !separates(bn, a_pts, b_pts, ox, oy)
}

/// `isBeam && clearOfBeam(x, y, radius)`: whether the circle about (x, y) lies beyond one of the two sides' axes of `a`, one polygon of four corners.
pub(crate) fn clear_of_beam(buf: &mut PoseBuf, a: &Posed, x: f64, y: f64, radius: f64) -> bool {
    let ShapeKind::Poly { start, len: 4 } = buf.shape(a, 0).kind else { return false };
    buf.need_normals(a, 0);
    let (points, start) = (&buf.calc, start as usize);
    buf.normals[start..start + 2].iter().any(|&[nx, ny]| {
        let (mut min, mut max) = (f64::INFINITY, f64::NEG_INFINITY);
        for p in &points[start..start + 4] {
            let p = (p[0] + a.x) * nx + (p[1] + a.y) * ny;
            if p < min { min = p; }
            if p > max { max = p; }
        }
        let p = x * nx + y * ny;
        p - radius > max || p + radius < min
    })
}

/// The axes of a hull of one polygon, with how far it reaches along each.
#[derive(Clone, Copy, Debug)]
pub struct OwnAxes {
    /// [axis x, axis y, min, max]
    axes: [[f64; 4]; OwnAxes::MOST],
    n: usize,
}

impl OwnAxes {
    /// (a beam's hull has no more points)
    const MOST: usize = 5;

    /// `a`'s, none if it is no single polygon of few points.
    pub fn of(buf: &mut PoseBuf, a: &Posed) -> OwnAxes {
        let mut out = OwnAxes { axes: [[0.0; 4]; OwnAxes::MOST], n: 0 };
        if a.shapes_len != 1 {
            return out;
        }
        let ShapeKind::Poly { start, len } = buf.shape(a, 0).kind else { return out };
        if len as usize > OwnAxes::MOST {
            return out;
        }
        buf.need_normals(a, 0);
        let range = start as usize..(start + len) as usize;
        let points = &buf.calc[range.clone()];
        for n in &buf.normals[range] {
            let (mut min, mut max) = (f64::MAX, -f64::MAX);
            for p in points {
                let d = p[0] * n[0] + p[1] * n[1];
                if d < min { min = d; }
                if d > max { max = d; }
            }
            out.axes[out.n] = [n[0], n[1], min, max];
            out.n += 1;
        }
        out
    }

    /// Whether one of them keeps the hull apart from every polygon whose
    /// points lie within `r` of (ox, oy) (relative to the hull), so that
    /// `polygons_touch` of the hull and any of them is false. `r` carries a
    /// pad well over the roundings of either.
    #[inline]
    pub fn clear(&self, ox: f64, oy: f64, r: f64) -> bool {
        self.axes[..self.n].iter().any(|&[x, y, min, max]| {
            let at = ox * x + oy * y;
            at - r > max || at + r < min
        })
    }
}

const LEFT: i32 = -1;
const MIDDLE: i32 = 0;
const RIGHT: i32 = 1;

/// SAT.js `voronoiRegion(line, point)`.
#[inline]
fn voronoi_region(line: [f64; 2], point: [f64; 2]) -> i32 {
    let len2 = line[0] * line[0] + line[1] * line[1];
    let dp = point[0] * line[0] + point[1] * line[1];
    if dp < 0.0 { LEFT } else if dp > len2 { RIGHT } else { MIDDLE }
}

/// SAT.js `testPolygonCircle(polygon, circle)` without a response. The
/// circle's offset is (0, 0) (centered circles only).
pub fn test_polygon_circle(buf: &PoseBuf, ppos: (f64, f64), poly: (u32, u32), cpos: (f64, f64), radius: f64) -> bool {
    // copy(circle.pos).add(circle.offset).sub(polygon.pos)
    let circle_pos = [(cpos.0 + 0.0) - ppos.0, (cpos.1 + 0.0) - ppos.1];
    let start = poly.0 as usize;
    let len = poly.1 as usize;
    let points = &buf.calc[start..start + len];
    for i in 0..len {
        let next = if i == len - 1 { 0 } else { i + 1 };
        let prev = if i == 0 { len - 1 } else { i - 1 };
        let line = edge(points, i);
        let mut point = [circle_pos[0] - points[i][0], circle_pos[1] - points[i][1]];
        let region = voronoi_region(line, point);
        if region == LEFT {
            let line = edge(points, prev);
            let point2 = [circle_pos[0] - points[prev][0], circle_pos[1] - points[prev][1]];
            if voronoi_region(line, point2) == RIGHT {
                let dist = detmath::sqrt(point[0] * point[0] + point[1] * point[1]);
                if dist > radius {
                    return false;
                }
            }
        } else if region == RIGHT {
            let line = edge(points, next);
            point = [circle_pos[0] - points[next][0], circle_pos[1] - points[next][1]];
            if voronoi_region(line, point) == LEFT {
                let dist = detmath::sqrt(point[0] * point[0] + point[1] * point[1]);
                if dist > radius {
                    return false;
                }
            }
        } else {
            // edge.perp().normalize()
            let mut nx = line[1];
            let mut ny = -line[0];
            let d = detmath::sqrt(nx * nx + ny * ny);
            if d > 0.0 {
                nx = nx / d;
                ny = ny / d;
            }
            let dist = point[0] * nx + point[1] * ny;
            let dist_abs = dist.abs();
            if dist > 0.0 && dist_abs > radius {
                return false;
            }
        }
    }
    true
}

/// SAT.js `testCircleCircle(a, b)` without a response (offsets (0, 0)).
#[inline]
pub fn test_circle_circle(apos: (f64, f64), ar: f64, bpos: (f64, f64), br: f64) -> bool {
    let dx = ((bpos.0 + 0.0) - apos.0) - 0.0;
    let dy = ((bpos.1 + 0.0) - apos.1) - 0.0;
    let total = ar + br;
    let total_sq = total * total;
    let dist_sq = dx * dx + dy * dy;
    !(dist_sq > total_sq)
}

/// TS `Hull.collides(other)`: any shape of `a` touching any shape of `b`, at
/// their end positions.
pub fn collides(buf: &mut PoseBuf, a: &Posed, b: &Posed) -> bool {
    let apos = (a.x, a.y);
    let bpos = (b.x, b.y);
    let dx = a.x - b.x;
    let dy = a.y - b.y;
    let ox = b.x - a.x;
    let oy = b.y - a.y;
    for i in 0..a.shapes_len as usize {
        let sa = *buf.shape(a, i);
        let a_box = ShiftedBox::new(&sa.bx, dx, dy, 0.0, 0.0);
        for j in 0..b.shapes_len as usize {
            let sb = *buf.shape(b, j);
            match (sa.kind, sb.kind) {
                (ShapeKind::Poly { start: s1, len: l1 }, ShapeKind::Poly { start: s2, len: l2 }) => {
                    if !a_box.apart_from(&sb.bx) {
                        let hit = match polygons_touch_fast(&buf.calc, s1, l1, sa.side, s2, l2, sb.side, ox, oy) {
                            Some(res) => res,
                            None => polygons_touch_slow(
                                buf, a, i, b, j,
                                s1 as usize..(s1 + l1) as usize,
                                s2 as usize..(s2 + l2) as usize,
                                ox, oy,
                            ),
                        };
                        if hit {
                            return true;
                        }
                    }
                }
                (ShapeKind::Poly { start, len }, ShapeKind::Circle { r }) => {
                    if !(sa.side < 0.0 && a_box.apart_from(&sb.bx))
                        && test_polygon_circle(buf, apos, (start, len), bpos, r) {
                        return true;
                    }
                }
                (ShapeKind::Circle { r }, ShapeKind::Poly { start, len }) => {
                    // testCirclePolygon = testPolygonCircle(polygon, circle).
                    if !(sb.side < 0.0 && a_box.apart_from(&sb.bx))
                        && test_polygon_circle(buf, bpos, (start, len), apos, r) {
                        return true;
                    }
                }
                (ShapeKind::Circle { r: ra }, ShapeKind::Circle { r: rb }) => {
                    if test_circle_circle(apos, ra, bpos, rb) {
                        return true;
                    }
                }
            }
        }
    }
    false
}
