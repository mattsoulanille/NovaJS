//! The swept test: TS `worldVertices`, `sweptVerticesTime`, `sweptHullTime`
//! and `CIRCLE_POINTS` (collisions_plugin.ts, SWEPT PROJECTILE COLLISIONS).

use super::hull::{PoseBuf, Posed, PosedShape, ShapeKind};
use super::narrow::ShiftedBox;

/// TS `CIRCLE_POINTS`: the unit circle's 16 points from square roots alone.
pub fn circle_points() -> [[f64; 2]; 16] {
    let c45 = core::f64::consts::FRAC_1_SQRT_2; // Math.SQRT1_2
    let c22 = detmath::sqrt((1.0 + c45) / 2.0);
    let s22 = detmath::sqrt((1.0 - c45) / 2.0);
    let quadrant = [[1.0, 0.0], [c22, s22], [c45, c45], [s22, c22]];
    let mut out = [[0.0; 2]; 16];
    let mut n = 0;
    for [sx, sy] in [[1.0f64, 1.0f64], [-1.0, 1.0], [-1.0, -1.0], [1.0, -1.0]] {
        for [x, y] in quadrant {
            out[n] = if sx == sy { [sx * x, sy * y] } else { [sx * y, sy * x] };
            n += 1;
        }
    }
    out
}

/// Scratch for the swept test (TS module-level `sweptA` / `sweptB`), stored
/// SoA so SAT projection loads `xs`/`ys` without per-axis shuffles; odd-length
/// polygons duplicate their last vertex into slot `n` so SIMD loops run with
/// even stride and zero scalar tail.
#[derive(Clone, Debug)]
pub struct SweptBuf {
    ax: Vec<f64>,
    ay: Vec<f64>,
    bx: Vec<f64>,
    by: Vec<f64>,
    circle_x: [f64; 16],
    circle_y: [f64; 16],
}

impl Default for SweptBuf {
    fn default() -> Self {
        let c = circle_points();
        let mut circle_x = [0.0; 16];
        let mut circle_y = [0.0; 16];
        for i in 0..16 {
            circle_x[i] = c[i][0];
            circle_y[i] = c[i][1];
        }
        SweptBuf {
            ax: Vec::new(),
            ay: Vec::new(),
            bx: Vec::new(),
            by: Vec::new(),
            circle_x,
            circle_y,
        }
    }
}

/// TS `worldVertices(shape, out)` into SoA `(ox, oy)`. Returns the true
/// vertex count `n`; `ox.len() == oy.len() == (n + 1) & !1`, with slot `n`
/// duplicating slot `n - 1` when `n` is odd (exact for min/max projection).
#[inline(always)]
pub(crate) fn world_vertices_soa(
    buf: &PoseBuf,
    circle_x: &[f64; 16],
    circle_y: &[f64; 16],
    pos: (f64, f64),
    shape: &PosedShape,
    ox: &mut Vec<f64>,
    oy: &mut Vec<f64>,
) -> usize {
    ox.clear();
    oy.clear();
    #[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
    {
        use core::arch::wasm32::*;
        match shape.kind {
            ShapeKind::Circle { r } => {
                ox.reserve(16);
                oy.reserve(16);
                let cx = f64x2_splat(pos.0 + 0.0);
                let cy = f64x2_splat(pos.1 + 0.0);
                let rv = f64x2_splat(r);
                let dx = ox.spare_capacity_mut().as_mut_ptr() as *mut v128;
                let dy = oy.spare_capacity_mut().as_mut_ptr() as *mut v128;
                debug_assert!(ox.capacity() >= 16 && oy.capacity() >= 16);
                for k in 0..8 {
                    // SAFETY: `circle_x`/`circle_y` have 16 f64s (8 v128s); `ox`/`oy` reserved 16 f64s.
                    unsafe {
                        let px = v128_load(circle_x.as_ptr().add(k * 2) as *const v128);
                        let py = v128_load(circle_y.as_ptr().add(k * 2) as *const v128);
                        v128_store(dx.add(k), f64x2_add(cx, f64x2_mul(rv, px)));
                        v128_store(dy.add(k), f64x2_add(cy, f64x2_mul(rv, py)));
                    }
                }
                // SAFETY: all 16 slots initialized above.
                unsafe {
                    ox.set_len(16);
                    oy.set_len(16);
                }
                return 16;
            }
            ShapeKind::Poly { start, len } => {
                let src = &buf.calc[start as usize..(start + len) as usize];
                let n = src.len();
                let padded = (n + 1) & !1;
                ox.reserve(padded);
                oy.reserve(padded);
                let px_v = f64x2_splat(pos.0);
                let py_v = f64x2_splat(pos.1);
                let dx = ox.spare_capacity_mut().as_mut_ptr() as *mut f64;
                let dy = oy.spare_capacity_mut().as_mut_ptr() as *mut f64;
                debug_assert!(ox.capacity() >= padded && oy.capacity() >= padded);
                let mut i = 0;
                while i + 1 < n {
                    // SAFETY: `i + 1 < n` and `padded >= n`.
                    unsafe {
                        let p0 = v128_load(src.as_ptr().add(i) as *const v128);
                        let p1 = v128_load(src.as_ptr().add(i + 1) as *const v128);
                        let xs = f64x2_add(px_v, i64x2_shuffle::<0, 2>(p0, p1));
                        let ys = f64x2_add(py_v, i64x2_shuffle::<1, 3>(p0, p1));
                        v128_store(dx.add(i) as *mut v128, xs);
                        v128_store(dy.add(i) as *mut v128, ys);
                    }
                    i += 2;
                }
                if i < n {
                    let lx = pos.0 + src[i][0];
                    let ly = pos.1 + src[i][1];
                    // SAFETY: `n` is odd so `i == n - 1` and `i + 1 == padded <= capacity`.
                    unsafe {
                        *dx.add(i) = lx;
                        *dx.add(i + 1) = lx;
                        *dy.add(i) = ly;
                        *dy.add(i + 1) = ly;
                    }
                }
                // SAFETY: all `padded` slots initialized above.
                unsafe {
                    ox.set_len(padded);
                    oy.set_len(padded);
                }
                return n;
            }
        }
    }
    #[cfg(not(all(target_arch = "wasm32", target_feature = "simd128")))]
    match shape.kind {
        ShapeKind::Circle { r } => {
            let cx = pos.0 + 0.0;
            let cy = pos.1 + 0.0;
            ox.extend(circle_x.iter().map(|&x| cx + r * x));
            oy.extend(circle_y.iter().map(|&y| cy + r * y));
            16
        }
        ShapeKind::Poly { start, len } => {
            let src = &buf.calc[start as usize..(start + len) as usize];
            ox.extend(src.iter().map(|p| pos.0 + p[0]));
            oy.extend(src.iter().map(|p| pos.1 + p[1]));
            src.len()
        }
    }
}

/// The least and greatest of the SoA points' projections on `(nx, ny)`.
#[inline(always)]
pub(crate) fn project_soa(xs: &[f64], ys: &[f64], n: usize, nx: f64, ny: f64) -> (f64, f64) {
    #[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
    {
        use core::arch::wasm32::*;
        let _ = n;
        let padded = xs.len();
        debug_assert_eq!(padded, ys.len());
        debug_assert!(padded & 1 == 0);
        let nx2 = f64x2_splat(nx);
        let ny2 = f64x2_splat(ny);
        let mut min_v = f64x2_splat(f64::INFINITY);
        let mut max_v = f64x2_splat(f64::NEG_INFINITY);
        let mut i = 0;
        while i < padded {
            // SAFETY: `padded` is even and `i + 2 <= padded == xs.len() == ys.len()`.
            unsafe {
                let xv = v128_load(xs.as_ptr().add(i) as *const v128);
                let yv = v128_load(ys.as_ptr().add(i) as *const v128);
                let d = f64x2_add(f64x2_mul(xv, nx2), f64x2_mul(yv, ny2));
                min_v = f64x2_pmin(min_v, d);
                max_v = f64x2_pmax(max_v, d);
            }
            i += 2;
        }
        let min_sw = i64x2_shuffle::<1, 0>(min_v, min_v);
        let max_sw = i64x2_shuffle::<1, 0>(max_v, max_v);
        let min = f64x2_extract_lane::<0>(f64x2_pmin(min_v, min_sw));
        let max = f64x2_extract_lane::<0>(f64x2_pmax(max_v, max_sw));
        (min, max)
    }
    #[cfg(not(all(target_arch = "wasm32", target_feature = "simd128")))]
    {
        let mut min = f64::INFINITY;
        let mut max = f64::NEG_INFINITY;
        for i in 0..n {
            let d = xs[i] * nx + ys[i] * ny;
            min = if d < min { d } else { min };
            max = if d > max { d } else { max };
        }
        (min, max)
    }
}

/// TS `sweptVerticesTime(countA, countB, dx, dy)` on SoA vertex buffers.
fn swept_vertices_time_soa(
    ax: &[f64], ay: &[f64], na: usize,
    bx: &[f64], by: &[f64], nb: usize,
    dx: f64, dy: f64,
) -> Option<f64> {
    let mut enter = 0.0f64;
    let mut exit = 1.0f64;
    for (vx, vy, n) in [(ax, ay, na), (bx, by, nb)] {
        if n == 0 {
            continue;
        }
        let mut tox = vx[0];
        let mut toy = vy[0];
        for i in 0..n {
            let fromx = tox;
            let fromy = toy;
            let next = if i + 1 == n { 0 } else { i + 1 };
            tox = vx[next];
            toy = vy[next];
            let nx = toy - fromy;
            let ny = fromx - tox;
            if nx == 0.0 && ny == 0.0 {
                continue;
            }
            let (min_a, max_a) = project_soa(ax, ay, na, nx, ny);
            let (min_b, max_b) = project_soa(bx, by, nb, nx, ny);
            let v = dx * nx + dy * ny;
            let lo = min_a - v;
            let hi = max_a - v;
            if v == 0.0 {
                if lo > max_b || hi < min_b {
                    return None;
                }
                continue;
            }
            let mut t0 = (min_b - hi) / v;
            let mut t1 = (max_b - lo) / v;
            if v < 0.0 {
                core::mem::swap(&mut t0, &mut t1);
            }
            if t0 > enter { enter = t0; }
            if t1 < exit { exit = t1; }
            if enter > exit {
                return None;
            }
        }
    }
    Some(enter)
}

/// TS `sweptHullTime(a, b, dx, dy)`: when (fraction of the tick) hull `a`
/// moving by (dx, dy) relative to `b` first touches it; None if never.
pub fn swept_hull_time(buf: &PoseBuf, sw: &mut SweptBuf, a: &Posed, b: &Posed, dx: f64, dy: f64) -> Option<f64> {
    let mut earliest: Option<f64> = None;
    let SweptBuf { ax, ay, bx, by, circle_x, circle_y } = sw;
    let px = a.x - b.x;
    let py = a.y - b.y;
    for i in 0..a.shapes_len as usize {
        let sa = buf.shape(a, i);
        let a_box = ShiftedBox::new(&sa.bx, px, py, dx, dy);
        let mut na = usize::MAX;
        for j in 0..b.shapes_len as usize {
            let sb = buf.shape(b, j);
            if a_box.apart_from(&sb.bx) {
                continue;
            }
            if na == usize::MAX {
                na = world_vertices_soa(buf, circle_x, circle_y, (a.x, a.y), sa, ax, ay);
            }
            let nb = world_vertices_soa(buf, circle_x, circle_y, (b.x, b.y), sb, bx, by);
            let time = swept_vertices_time_soa(ax, ay, na, bx, by, nb, dx, dy);
            if time == Some(0.0) {
                return Some(0.0);
            }
            if let Some(t) = time {
                if earliest.is_none() || t < earliest.unwrap() {
                    earliest = Some(t);
                }
            }
        }
    }
    earliest
}
