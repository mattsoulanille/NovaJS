//! Collision hulls from sprite masks: a line-by-line port of
//! novaparse `hull/trace_outline.ts`, `hull/convex_decomposition.ts`, the
//! hull half of `parsers/sprite_sheet_multi_parse.ts` (`makeHulls`,
//! `makeHull`, `makeConvexHull`, `unionMask`) and
//! `parsers/hull_overlay_map.ts` `overlayFramesForBaseFrame`.
//!
//! Float geometry: every operation is in the TS order (no fused
//! multiply-add), `Math.hypot` is `detmath::hypot` (equal to V8's
//! two-argument hypot: the Kahan sum of two squares is the plain sum),
//! `Math.min`/`Math.max` keep JS's signed-zero semantics
//! (`detmath::js_min`/`js_max`), and -0 is produced wherever the TS
//! produces it (`-(y - h / 2)`). Sorting uses a stable sort with a
//! comparator equivalent to the TS one, so ties come out in the same
//! order as V8's (or the deterministic installed) stable sort.

use crate::rled::Mask;
use std::cmp::Ordering;

pub type Point = [f64; 2];
/// One convex polygon.
pub type ConvexHull = Vec<Point>;
/// A frame's hull: one or more convex polygons.
pub type Hull = Vec<ConvexHull>;

// ---------------------------------------------------------------------------
// trace_outline.ts

/// `traceOutline`: the boundary of the largest solid region, as pixel
/// corners in image coordinates (y down). None for an empty mask. Err is
/// the TS throw 'Boundary edge loop did not close' (unreachable for a real
/// mask: every traced boundary is a union of closed loops).
pub fn trace_outline(mask: &Mask) -> Result<Option<Vec<Point>>, String> {
    let width = mask.width as i64;
    let height = mask.height as i64;
    let corners_per_row = width + 1;
    // The TS keys two Maps by start corner; only lookups and deletes are
    // made, so dense arrays (-1 = absent) behave the same.
    let n_corners = (corners_per_row * (height + 1)) as usize;
    let mut edges: Vec<i64> = vec![-1; n_corners];
    let mut extra_edges: Vec<i64> = vec![-1; n_corners];
    let add_edge = |edges: &mut Vec<i64>, extra: &mut Vec<i64>, from: i64, to: i64| {
        if edges[from as usize] != -1 {
            extra[from as usize] = to;
        } else {
            edges[from as usize] = to;
        }
    };

    let mut start_corners: Vec<i64> = Vec::new();
    for y in 0..height {
        for x in 0..width {
            if !mask.is_filled(x, y) {
                continue;
            }
            let top_left = y * corners_per_row + x;
            let top_right = top_left + 1;
            let bottom_left = top_left + corners_per_row;
            let bottom_right = bottom_left + 1;
            if !mask.is_filled(x, y - 1) {
                add_edge(&mut edges, &mut extra_edges, top_left, top_right);
                start_corners.push(top_left);
            }
            if !mask.is_filled(x + 1, y) {
                add_edge(&mut edges, &mut extra_edges, top_right, bottom_right);
            }
            if !mask.is_filled(x, y + 1) {
                add_edge(&mut edges, &mut extra_edges, bottom_right, bottom_left);
            }
            if !mask.is_filled(x - 1, y) {
                add_edge(&mut edges, &mut extra_edges, bottom_left, top_left);
            }
        }
    }

    let mut best: Option<Vec<Point>> = None;
    let mut best_area = 0.0f64;
    for &start in &start_corners {
        if edges[start as usize] == -1 && extra_edges[start as usize] == -1 {
            continue;
        }
        let lp = follow_loop(start, corners_per_row, &mut edges, &mut extra_edges)?;
        let area = loop_area(&lp).abs();
        if area > best_area {
            best_area = area;
            best = Some(lp);
        }
    }
    Ok(best)
}

fn follow_loop(start: i64, cpr: i64, edges: &mut [i64], extra_edges: &mut [i64]) -> Result<Vec<Point>, String> {
    let mut lp: Vec<Point> = Vec::new();
    let mut previous: Option<(i64, i64)> = None;
    let mut corner = start;
    loop {
        let point = (corner % cpr, corner / cpr);
        let mut next = edges[corner as usize];
        let extra = extra_edges[corner as usize];
        if next != -1 && extra != -1 {
            if let Some((pdx, pdy)) = previous {
                let right_x = point.0 - pdy;
                let right_y = point.1 + pdx;
                if extra % cpr == right_x && extra / cpr == right_y {
                    next = extra;
                }
            }
        }
        if next == -1 {
            next = extra;
            extra_edges[corner as usize] = -1;
        } else if next == extra {
            extra_edges[corner as usize] = -1;
        } else {
            edges[corner as usize] = -1;
        }
        if next == -1 {
            return Err("Boundary edge loop did not close".into());
        }
        let next_point = (next % cpr, next / cpr);
        let direction = (next_point.0 - point.0, next_point.1 - point.1);
        if previous == Some(direction) {
            lp.pop();
        }
        lp.push([next_point.0 as f64, next_point.1 as f64]);
        previous = Some(direction);
        corner = next;
        if corner == start {
            break;
        }
    }
    Ok(lp)
}

fn loop_area(lp: &[Point]) -> f64 {
    let mut area = 0.0;
    for i in 0..lp.len() {
        let [x0, y0] = lp[i];
        let [x1, y1] = lp[(i + 1) % lp.len()];
        area += x0 * y1 - x1 * y0;
    }
    area / 2.0
}

/// `simplifyPolygon`: Ramer-Douglas-Peucker on a closed polygon.
pub fn simplify_polygon(polygon: &[Point], epsilon: f64) -> Vec<Point> {
    if polygon.len() <= 3 {
        return polygon.to_vec();
    }
    let mut farthest = 1;
    let mut farthest_distance = 0.0;
    for i in 1..polygon.len() {
        let d = detmath::hypot(polygon[i][0] - polygon[0][0], polygon[i][1] - polygon[0][1]);
        if d > farthest_distance {
            farthest_distance = d;
            farthest = i;
        }
    }
    let mut out = simplify_chain(&polygon[..farthest + 1], epsilon);
    let mut tail: Vec<Point> = polygon[farthest..].to_vec();
    tail.push(polygon[0]);
    let second = simplify_chain(&tail, epsilon);
    // `.slice(1, -1)`
    if second.len() > 2 {
        out.extend_from_slice(&second[1..second.len() - 1]);
    }
    out
}

/// The TS recurses into the two halves at the farthest point. Here the chains
/// left to do wait in a list: a long outline would go too deep.
fn simplify_chain(chain: &[Point], epsilon: f64) -> Vec<Point> {
    let mut out: Vec<Point> = chain.first().copied().into_iter().collect();
    let mut left = vec![chain];
    while let Some(c) = left.pop() {
        match farthest_from_chord(c, epsilon) {
            Some(k) => left.extend([&c[k..], &c[..k + 1]]),
            None if c.len() > 1 => out.push(c[c.len() - 1]),
            None => {}
        }
    }
    out
}

/// Where a chain is cut: its point farthest from its ends' chord, None within
/// `epsilon`.
fn farthest_from_chord(chain: &[Point], epsilon: f64) -> Option<usize> {
    if chain.len() <= 2 {
        return None;
    }
    let [start_x, start_y] = chain[0];
    let [end_x, end_y] = chain[chain.len() - 1];
    let chord_x = end_x - start_x;
    let chord_y = end_y - start_y;
    let chord_length = detmath::hypot(chord_x, chord_y);
    let mut farthest = 0;
    let mut farthest_distance = 0.0;
    for (i, &[x, y]) in chain.iter().enumerate().take(chain.len() - 1).skip(1) {
        let d = if chord_length == 0.0 {
            detmath::hypot(x - start_x, y - start_y)
        } else {
            (chord_x * (y - start_y) - chord_y * (x - start_x)).abs() / chord_length
        };
        if d > farthest_distance {
            farthest_distance = d;
            farthest = i;
        }
    }
    (farthest_distance > epsilon).then_some(farthest)
}

// ---------------------------------------------------------------------------
// convex_decomposition.ts

fn signed_area2(polygon: &[Point]) -> f64 {
    let mut area = 0.0;
    for i in 0..polygon.len() {
        let [x0, y0] = polygon[i];
        let [x1, y1] = polygon[(i + 1) % polygon.len()];
        area += x0 * y1 - x1 * y0;
    }
    area
}

#[inline]
fn cross(o: Point, a: Point, b: Point) -> f64 {
    (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0])
}

#[inline]
fn distance(a: Point, b: Point) -> f64 {
    detmath::hypot(a[0] - b[0], a[1] - b[1])
}

fn distance_to_segment(p: Point, a: Point, b: Point) -> f64 {
    let abx = b[0] - a[0];
    let aby = b[1] - a[1];
    let length_squared = abx * abx + aby * aby;
    if length_squared == 0.0 {
        return distance(p, a);
    }
    let mut t = ((p[0] - a[0]) * abx + (p[1] - a[1]) * aby) / length_squared;
    t = detmath::js_max(0.0, detmath::js_min(1.0, t));
    distance(p, [a[0] + t * abx, a[1] + t * aby])
}

/// The JS comparator `d || e` on two differences, as an Ordering: a
/// difference of 0, -0 (or NaN) falls through to the next key.
#[inline]
fn js_diff_order(d: f64) -> Option<Ordering> {
    if d < 0.0 {
        Some(Ordering::Less)
    } else if d > 0.0 {
        Some(Ordering::Greater)
    } else {
        None
    }
}

/// `(a, b) => a[0] - b[0] || a[1] - b[1]`
#[inline]
fn compare_xy(a: Point, b: Point) -> Ordering {
    js_diff_order(a[0] - b[0]).or_else(|| js_diff_order(a[1] - b[1])).unwrap_or(Ordering::Equal)
}

/// `convexHullIndices`: Andrew's monotone chain, collinear points excluded.
fn convex_hull_indices(points: &[Point]) -> Vec<usize> {
    let mut indices: Vec<usize> = (0..points.len()).collect();
    // Stable, like Array.prototype.sort.
    indices.sort_by(|&a, &b| compare_xy(points[a], points[b]));

    let mut lower: Vec<usize> = Vec::new();
    for &i in &indices {
        while lower.len() >= 2
            && cross(points[lower[lower.len() - 2]], points[lower[lower.len() - 1]], points[i]) <= 0.0
        {
            lower.pop();
        }
        lower.push(i);
    }
    let mut upper: Vec<usize> = Vec::new();
    for &i in indices.iter().rev() {
        while upper.len() >= 2
            && cross(points[upper[upper.len() - 2]], points[upper[upper.len() - 1]], points[i]) <= 0.0
        {
            upper.pop();
        }
        upper.push(i);
    }
    lower.pop();
    upper.pop();
    lower.extend(upper);
    lower
}

/// `convexHull`
pub fn convex_hull(points: &[Point]) -> Vec<Point> {
    convex_hull_indices(points).into_iter().map(|i| points[i]).collect()
}

/// `normalize`: counterclockwise, duplicate and collinear vertices removed.
fn normalize(polygon: &[Point]) -> Vec<Point> {
    let mut ccw = polygon.to_vec();
    if signed_area2(polygon) < 0.0 {
        ccw.reverse();
    }
    let mut cleaned: Vec<Point> = Vec::new();
    for point in ccw {
        match cleaned.last() {
            Some(last) if last[0] == point[0] && last[1] == point[1] => {}
            _ => cleaned.push(point),
        }
    }
    if cleaned.len() > 1 {
        let first = cleaned[0];
        let last = cleaned[cleaned.len() - 1];
        if first[0] == last[0] && first[1] == last[1] {
            cleaned.pop();
        }
    }
    let n = cleaned.len();
    let mut result = Vec::new();
    for i in 0..n {
        let prev = cleaned[(i + n - 1) % n];
        let next = cleaned[(i + 1) % n];
        if cross(prev, cleaned[i], next) != 0.0 {
            result.push(cleaned[i]);
        }
    }
    result
}

struct Concavity {
    concavity: f64,
    witness: i64,
    vertex_concavity: Vec<f64>,
}

/// `polygonConcavity`
fn polygon_concavity(polygon: &[Point]) -> Concavity {
    let n = polygon.len();
    let mut vertex_concavity = vec![0.0f64; n];
    if n < 4 {
        return Concavity { concavity: 0.0, witness: -1, vertex_concavity };
    }
    let mut hull_indices = convex_hull_indices(polygon);
    hull_indices.sort();
    let mut concavity = 0.0;
    let mut witness: i64 = -1;
    for h in 0..hull_indices.len() {
        let start = hull_indices[h];
        let end = hull_indices[(h + 1) % hull_indices.len()];
        let bridge_start = polygon[start];
        let bridge_end = polygon[end];
        let mut i = (start + 1) % n;
        while i != end {
            let depth = distance_to_segment(polygon[i], bridge_start, bridge_end);
            vertex_concavity[i] = depth;
            if depth > concavity {
                concavity = depth;
                witness = i as i64;
            }
            i = (i + 1) % n;
        }
    }
    Concavity { concavity, witness, vertex_concavity }
}

fn in_cone(polygon: &[Point], i: usize, p: Point) -> bool {
    let n = polygon.len();
    let prev = polygon[(i + n - 1) % n];
    let at = polygon[i];
    let next = polygon[(i + 1) % n];
    if cross(prev, at, next) > 0.0 {
        return cross(at, p, prev) > 0.0 && cross(at, next, p) > 0.0;
    }
    !(cross(at, p, next) >= 0.0 && cross(at, prev, p) >= 0.0)
}

fn on_segment(p: Point, q: Point, r: Point) -> bool {
    cross(p, q, r) == 0.0
        && detmath::js_min(p[0], q[0]) <= r[0]
        && r[0] <= detmath::js_max(p[0], q[0])
        && detmath::js_min(p[1], q[1]) <= r[1]
        && r[1] <= detmath::js_max(p[1], q[1])
}

fn segments_cross(a: Point, b: Point, c: Point, d: Point) -> bool {
    let d1 = cross(c, d, a);
    let d2 = cross(c, d, b);
    let d3 = cross(a, b, c);
    let d4 = cross(a, b, d);
    if ((d1 > 0.0 && d2 < 0.0) || (d1 < 0.0 && d2 > 0.0)) && ((d3 > 0.0 && d4 < 0.0) || (d3 < 0.0 && d4 > 0.0)) {
        return true;
    }
    on_segment(c, d, a) || on_segment(c, d, b) || on_segment(a, b, c) || on_segment(a, b, d)
}

fn is_diagonal(polygon: &[Point], i: usize, j: usize) -> bool {
    if !in_cone(polygon, i, polygon[j]) || !in_cone(polygon, j, polygon[i]) {
        return false;
    }
    let n = polygon.len();
    for k in 0..n {
        let k_next = (k + 1) % n;
        if k == i || k == j || k_next == i || k_next == j {
            continue;
        }
        if segments_cross(polygon[i], polygon[j], polygon[k], polygon[k_next]) {
            return false;
        }
    }
    true
}

fn split_at_witness(polygon: &[Point], r: usize, vertex_concavity: &[f64]) -> Option<(Vec<Point>, Vec<Point>)> {
    let n = polygon.len();
    let mut best: i64 = -1;
    let mut best_score = f64::NEG_INFINITY;
    let mut best_resolves = false;
    let mut offset = 2;
    while offset + 2 <= n {
        let v = (r + offset) % n;
        offset += 1;
        if !is_diagonal(polygon, r, v) {
            continue;
        }
        let resolves = cross(polygon[v], polygon[r], polygon[(r + 1) % n]) >= 0.0
            && cross(polygon[(r + n - 1) % n], polygon[r], polygon[v]) >= 0.0;
        let score = (1.0 + vertex_concavity[v]) / distance(polygon[r], polygon[v]);
        let take = if resolves != best_resolves { resolves } else { score > best_score };
        if take {
            best = v as i64;
            best_score = score;
            best_resolves = resolves;
        }
    }
    if best == -1 {
        return None;
    }
    let best = best as usize;
    let mut piece_a = Vec::new();
    let mut i = r;
    loop {
        piece_a.push(polygon[i]);
        if i == best {
            break;
        }
        i = (i + 1) % n;
    }
    let mut piece_b = Vec::new();
    let mut i = best;
    loop {
        piece_b.push(polygon[i]);
        if i == r {
            break;
        }
        i = (i + 1) % n;
    }
    Some((piece_a, piece_b))
}

/// `decomposePolygon`
pub fn decompose_polygon(polygon: &[Point], tolerance: f64, max_components: usize) -> Vec<Vec<Point>> {
    let initial = normalize(polygon);
    if initial.len() < 3 {
        return Vec::new();
    }
    struct Component {
        points: Vec<Point>,
        concavity: Concavity,
    }
    let make = |points: Vec<Point>| {
        let concavity = polygon_concavity(&points);
        Component { points, concavity }
    };
    let mut components = vec![make(initial)];
    while components.len() < max_components {
        let mut worst = 0;
        for i in 1..components.len() {
            if components[i].concavity.concavity > components[worst].concavity.concavity {
                worst = i;
            }
        }
        let c = &components[worst];
        if c.concavity.concavity <= tolerance || c.concavity.witness == -1 {
            break;
        }
        let pieces = match split_at_witness(&c.points, c.concavity.witness as usize, &c.concavity.vertex_concavity) {
            Some(p) => p,
            None => break,
        };
        let a = make(pieces.0);
        let b = make(pieces.1);
        components.splice(worst..worst + 1, [a, b]);
    }
    components.into_iter().map(|c| convex_hull(&c.points)).filter(|h| h.len() >= 3).collect()
}

// ---------------------------------------------------------------------------
// sprite_sheet_multi_parse.ts (hulls)

/// `getDefaultConvexHull`
pub fn default_convex_hull() -> ConvexHull {
    vec![[-1.0, -1.0], [1.0, -1.0], [1.0, 1.0], [-1.0, 1.0]]
}

/// `makeVisibleArray`: filled pixels centred on the mask, y up.
fn make_visible_array(mask: &Mask) -> Vec<Point> {
    let mut out = Vec::new();
    let origin_x = mask.width as f64 / 2.0;
    let origin_y = mask.height as f64 / 2.0;
    for y in 0..mask.height {
        for x in 0..mask.width {
            if mask.filled[y * mask.width + x] == 1 {
                out.push([x as f64 - origin_x, -(y as f64 - origin_y)]);
            }
        }
    }
    out
}

/// `makeConvexHull`
pub fn make_convex_hull(mask: &Mask) -> ConvexHull {
    let visible = make_visible_array(mask);
    if visible.is_empty() {
        return default_convex_hull();
    }
    if visible.len() == 1 {
        return visible;
    }
    let hull = convex_hull(&visible);
    let mut start = 0;
    for i in 1..hull.len() {
        if compare_xy(hull[i], hull[start]) == Ordering::Greater {
            start = i;
        }
    }
    let mut out = hull[start..].to_vec();
    out.extend_from_slice(&hull[..start]);
    out
}

const OUTLINE_SIMPLIFY_EPSILON: f64 = 1.0;
const CONCAVITY_TOLERANCE_RATIO: f64 = 0.05;
const MIN_CONCAVITY_TOLERANCE: f64 = 3.0;
const MAX_HULL_COMPONENTS: usize = 8;

/// `makeHull`
pub fn make_hull(mask: &Mask) -> Result<Hull, String> {
    if let Some(outline) = trace_outline(mask)? {
        let w = mask.width as f64;
        let h = mask.height as f64;
        let centered: Vec<Point> = outline.iter().map(|&[x, y]| [x - w / 2.0, -(y - h / 2.0)]).collect();
        let simplified = simplify_polygon(&centered, OUTLINE_SIMPLIFY_EPSILON);
        let tolerance = detmath::js_max(MIN_CONCAVITY_TOLERANCE, detmath::js_max(w, h) * CONCAVITY_TOLERANCE_RATIO);
        let components = decompose_polygon(&simplified, tolerance, MAX_HULL_COMPONENTS);
        if !components.is_empty() {
            return Ok(components);
        }
    }
    Ok(vec![make_convex_hull(mask)])
}

/// `unionMask`: the masks laid on top of each other, each centred.
pub fn union_mask(masks: &[&Mask]) -> Mask {
    let width = masks.iter().map(|m| m.width).max().unwrap();
    let height = masks.iter().map(|m| m.height).max().unwrap();
    let mut out = Mask::blank(width, height);
    for m in masks {
        let ox = (width - m.width) >> 1;
        let oy = (height - m.height) >> 1;
        for y in 0..m.height {
            for x in 0..m.width {
                if m.filled[y * m.width + x] == 1 {
                    out.filled[(y + oy) * width + (x + ox)] = 1;
                }
            }
        }
    }
    out
}

/// `overlayFramesForBaseFrame` (hull_overlay_map.ts)
pub fn overlay_frames_for_base_frame(base_frame: i64, frames_per: i64, overlay_frame_count: i64) -> Vec<usize> {
    if frames_per <= 0 || overlay_frame_count <= 0 {
        return Vec::new();
    }
    let heading = ((base_frame % frames_per) + frames_per) % frames_per;
    let mut out = Vec::new();
    let mut f = heading;
    while f < overlay_frame_count {
        out.push(f as usize);
        f += frames_per;
    }
    out
}

/// `makeHulls`: one hull per base frame, the overlay's frames (if any)
/// unioned in.
pub fn make_hulls(frames: &[Mask], overlay: Option<(&[Mask], i64)>) -> Result<Vec<Hull>, String> {
    match overlay {
        Some((ov, frames_per)) if !ov.is_empty() => frames
            .iter()
            .enumerate()
            .map(|(index, frame)| {
                let mut masks: Vec<&Mask> = vec![frame];
                for f in overlay_frames_for_base_frame(index as i64, frames_per, ov.len() as i64) {
                    masks.push(&ov[f]);
                }
                make_hull(&union_mask(&masks))
            })
            .collect(),
        _ => frames.iter().map(make_hull).collect(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn mask(rows: &[&str]) -> Mask {
        let width = rows[0].len();
        let filled = rows.iter().flat_map(|r| r.bytes().map(|b| (b == b'#') as u8)).collect();
        Mask { width, height: rows.len(), filled }
    }

    #[test]
    fn convex_hull_fallbacks() {
        assert_eq!(make_convex_hull(&mask(&["..", ".."])), default_convex_hull());
        // A lone pixel is its own hull; -0 from -(y - h / 2) is kept.
        let h = make_convex_hull(&mask(&[".#", ".."]));
        assert_eq!(h.len(), 1);
        assert_eq!(h[0], [0.0, 1.0]);
        let h = make_convex_hull(&mask(&["..", ".#"]));
        assert!(h[0][1] == 0.0 && h[0][1].is_sign_negative());
    }

    #[test]
    fn concave_sprite_splits() {
        // A U shape: deep notch, so the decomposition cuts it.
        let mut rows = Vec::new();
        for y in 0..40 {
            rows.push(if y < 30 { "##########..........##########" } else { "##############################" });
        }
        let h = make_hull(&mask(&rows)).unwrap();
        assert!(h.len() >= 2, "{:?}", h);
        for poly in &h {
            assert!(poly.len() >= 3);
            assert!(signed_area2(poly) > 0.0, "counterclockwise");
        }
    }

    #[test]
    fn outline_keeps_the_largest_region() {
        let o = trace_outline(&mask(&["#...", "...#", "..##"])).unwrap().unwrap();
        // Clockwise on screen around the 3-pixel L, unit runs merged.
        assert_eq!(o, vec![[4.0, 1.0], [4.0, 3.0], [2.0, 3.0], [2.0, 2.0], [3.0, 2.0], [3.0, 1.0]]);
        assert!(trace_outline(&mask(&["..", ".."])).unwrap().is_none());
    }

    #[test]
    fn overlay_union_is_centred() {
        // A 2x2 overlay pixel block centred on a 6x6 base frame's gap.
        let base = mask(&["##..##", "##..##", "##..##", "##..##", "##..##", "##..##"]);
        let ov = mask(&["##", "##"]);
        let u = union_mask(&[&base, &ov]);
        assert_eq!(u.filled[2 * 6 + 2], 1);
        assert_eq!(u.filled[3 * 6 + 3], 1);
        assert_eq!(u.filled[2], 0);
        // Base frame 1 with framesPer 2 takes overlay frames 1 and 3.
        let none = Mask::blank(2, 2);
        let hulls = make_hulls(&[base.clone(), base.clone()], Some((&[none.clone(), ov.clone(), none.clone(), none], 2))).unwrap();
        assert_eq!(hulls[0], make_hull(&base).unwrap());
        assert_eq!(hulls[1], make_hull(&u).unwrap());
    }

    #[test]
    fn overlay_frames() {
        assert_eq!(overlay_frames_for_base_frame(3, 4, 12), vec![3, 7, 11]);
        assert_eq!(overlay_frames_for_base_frame(5, 4, 6), vec![1, 5]);
        assert!(overlay_frames_for_base_frame(0, 0, 6).is_empty());
    }
}
