//! Seeded inputs for every kernel that has a hand-written simd128 form, for
//! rust/simd_check: the same rounds run in a build with simd128 and in one
//! without, and every answer must have the same bits. Inputs lean on edges
//! (NaN, infinities, signed zeros, touching boxes, the torus seam, odd
//! counts). After the independent review's harness of the Neon pass.

use crate::collision::find::boxes_overlap_probe;
use crate::collision::hull::PoseBuf;
use crate::collision::narrow::{reaches_in_raw, ShiftedBox};
use crate::collision::strips::{Span, Strips};
use crate::collision::swept::{circle_points, project_soa, world_vertices_soa};
use crate::collision::template::build_template;
use crate::collision::{CollisionScratch, Hull, HitboxCollider, HullData, HurtboxCollider, TypeSet};
use crate::math::Vec2;
use crate::near_index::NearIndex;

struct Rng(u64);

impl Rng {
    fn next(&mut self) -> u64 {
        self.0 = self.0.wrapping_add(0x9e37_79b9_7f4a_7c15);
        let z = (self.0 ^ (self.0 >> 30)).wrapping_mul(0xbf58_476d_1ce4_e5b9);
        let z = (z ^ (z >> 27)).wrapping_mul(0x94d0_49bb_1331_11eb);
        z ^ (z >> 31)
    }
    /// [0, 1)
    fn unit(&mut self) -> f64 {
        (self.next() >> 11) as f64 / (1u64 << 53) as f64
    }
    fn below(&mut self, n: usize) -> usize {
        (self.next() % n as u64) as usize
    }
    fn within(&mut self, a: f64) -> f64 {
        (self.unit() - 0.5) * 2.0 * a
    }
    /// Any f64, often an edge one.
    fn edge(&mut self) -> f64 {
        const E: [f64; 20] = [f64::NAN, 0.0, -0.0, f64::INFINITY, f64::NEG_INFINITY, 1.0, -1.0, 1e-5, -1e-5, 0.01,
            -0.01, 1e308, -1e308, 5e-324, -5e-324, 10000.0, -10000.0, 64.0, -64.0, 9999.999999999998];
        match self.below(4) {
            0 => E[self.below(20)],
            1 => (self.below(9) as f64 - 4.0) * 8.0,
            _ => self.within(200.0),
        }
    }
    /// Within ±a, often on a lattice so that things touch exactly.
    fn lattice(&mut self, a: f64) -> f64 {
        if self.below(3) == 0 { (self.below(17) as f64 - 8.0) * a / 8.0 } else { self.within(a) }
    }
    fn angle(&mut self) -> f64 {
        match self.below(4) {
            0 => 0.0,
            1 => (self.below(9) as f64 - 4.0) * core::f64::consts::FRAC_PI_4,
            _ => self.within(3.2),
        }
    }
}

/// One case's answer, hashed (FNV-1a over words). NaNs are all one.
struct Case(u64);

impl Case {
    fn new() -> Case {
        Case(0xcbf2_9ce4_8422_2325)
    }
    fn word(&mut self, x: u64) -> &mut Case {
        self.0 = (self.0 ^ x).wrapping_mul(0x0000_0100_0000_01b3);
        self.0 ^= self.0 >> 29;
        self
    }
    fn num(&mut self, x: f64) -> &mut Case {
        self.word(if x.is_nan() { f64::NAN.to_bits() } else { x.to_bits() })
    }
    fn done(&self, kernel: u64, out: &mut Vec<u64>) {
        out.push(kernel << 56 | self.0 >> 8);
    }
}

#[derive(Default)]
struct Kept {
    strips: Strips,
    near: NearIndex,
    scratch: CollisionScratch<u32>,
}

/// Suite `suite` for `n` rounds. The kernels' numbers are check.mjs `KERNELS`.
pub fn run(seed: u32, suite: u32, n: u32, out: &mut Vec<u64>) {
    let r = &mut Rng(seed as u64 * 7919 + suite as u64);
    // Kept from round to round, as the simulation keeps its own: what one
    // round leaves behind must not show in the next.
    let kept = &mut Kept::default();
    for _ in 0..n {
        match suite {
            0 => min_max(r, out),
            1 => boxes(r, out),
            2 => polygons(r, out),
            3 => index(r, kept, out),
            4 => { let n = 2 + r.below(40); pass(r, kept, n, 90.0, out) }
            _ => { let n = 150 + r.below(400); pass(r, kept, n, 500.0, out) }
        }
    }
}

fn min_max(r: &mut Rng, out: &mut Vec<u64>) {
    let (a, b) = (r.edge(), r.edge());
    Case::new().num(detmath::js_min(a, b)).done(0, out);
    Case::new().num(detmath::js_max(a, b)).done(1, out);
}

fn boxes(r: &mut Rng, out: &mut Vec<u64>) {
    let edge = r.below(2) == 0;
    let a_box = |r: &mut Rng| -> [f64; 4] {
        if edge {
            return [r.edge(), r.edge(), r.edge(), r.edge()];
        }
        let (x, y) = (r.lattice(80.0), r.lattice(80.0));
        [x, y, x + r.lattice(40.0).abs(), y + r.lattice(40.0).abs()]
    };
    let (h, mut e) = (a_box(r), a_box(r));
    if r.below(4) == 0 {
        let k = r.below(4);
        e[k] = h[(k + 2) % 4];
    }
    Case::new().word(boxes_overlap_probe(&h, &e) as u64).done(2, out);
    let (x, y) = if edge { (r.edge(), r.edge()) } else { (r.lattice(40.0), r.lattice(40.0)) };
    let (dx, dy) = match r.below(4) {
        0 => (0.0, 0.0),
        1 => (-0.0, r.edge()),
        2 => (r.edge(), r.edge()),
        _ => (r.lattice(300.0), r.lattice(300.0)),
    };
    if r.below(4) == 0 {
        let k = r.below(2);
        e[k] = h[k + 2] + if k == 0 { x } else { y } + 0.01;
    }
    Case::new().word(ShiftedBox::new(&h, x, y, dx, dy).apart_from(&e) as u64).done(3, out);
}

/// `n` vertices: 0 a convex ring, 1 anything (crossed), 2 edge values.
fn vertices(r: &mut Rng, n: usize, kind: usize) -> Vec<[f64; 2]> {
    match kind {
        0 => {
            let mut angles: Vec<f64> = (0..n).map(|_| r.unit() * 6.283185307179586).collect();
            angles.sort_by(f64::total_cmp);
            if r.below(4) == 0 {
                angles.reverse();
            }
            let radius = 3.0 + r.unit() * 40.0;
            angles.iter().map(|&a| { let (s, c) = detmath::sin_cos(a); [radius * c, radius * s] }).collect()
        }
        1 => (0..n).map(|_| [r.lattice(40.0), r.lattice(40.0)]).collect(),
        _ => (0..n).map(|_| [r.edge(), r.edge()]).collect(),
    }
}

fn polygons(r: &mut Rng, out: &mut Vec<u64>) {
    let kind = r.below(3);
    let (na, nb) = (1 + r.below(18), r.below(19));
    let (a, b) = (vertices(r, na, kind), vertices(r, nb, kind));
    let side = [1.0, -1.0][r.below(2)];
    let (ox, oy) = if kind == 2 { (r.edge(), r.edge()) } else { (r.lattice(60.0), r.lattice(60.0)) };
    // The kernel's inputs are posed vertices, finite and small: past 1e150 a
    // product overflows, and the two forms need not agree on NaNs.
    if a.iter().chain(&b).flatten().chain([&ox, &oy]).all(|v| v.abs() <= 1e150) {
        let answer = reaches_in_raw(&a, side, &b, ox, oy);
        Case::new().word(answer.map_or(2, |x| x as u64)).done(4, out);
    }
    let angle = match r.below(5) { 0 => 0.0, 1 => -0.0, 2 => r.edge(), _ => r.within(7.0) };
    let (sin, cos) = if angle == 0.0 { (0.0, 1.0) } else { detmath::sin_cos(angle) };
    let winding = [0.0, 1.0, -1.0][r.below(3)];
    let mut poses = PoseBuf::default();
    poses.push_poly(&a, winding, angle, cos, sin);
    poses.push_poly(&b, winding, angle, cos, sin);
    let mut case = Case::new();
    case.word(poses.calc.len() as u64);
    poses.calc.iter().flatten().for_each(|&v| { case.num(v); });
    poses.shapes.iter().flat_map(|s| s.bx).for_each(|v| { case.num(v); });
    case.done(5, out);

    let ring = circle_points();
    let (cx, cy) = (ring.map(|p| p[0]), ring.map(|p| p[1]));
    let at = if kind == 2 { (r.edge(), r.edge()) } else { (r.within(10000.0), r.within(10000.0)) };
    let mut shape = poses.shapes[r.below(2)].clone();
    let radius = if kind == 2 { r.edge() } else { r.unit() * 100.0 };
    if r.below(3) == 0 {
        shape.kind = crate::collision::hull::ShapeKind::Circle { r: radius };
    }
    // (The scratch keeps its length from the last shape: any may be stale.)
    let (mut xs, mut ys) = (vec![7.0; r.below(3)], Vec::new());
    let n = world_vertices_soa(&poses, &cx, &cy, at, &shape, &mut xs, &mut ys);
    let mut case = Case::new();
    case.word(n as u64);
    xs[..n].iter().chain(&ys[..n]).for_each(|&v| { case.num(v); });
    case.done(6, out);
    let (nx, ny) = if kind == 2 { (r.edge(), r.edge()) } else { (r.lattice(50.0), r.lattice(50.0)) };
    let (min, max) = project_soa(&xs, &ys, n, nx, ny);
    // Which zero it is may differ; the interval test does not see it.
    Case::new().num(min + 0.0).num(max + 0.0).done(7, out);
}

fn index(r: &mut Rng, kept: &mut Kept, out: &mut Vec<u64>) {
    let count = if r.below(3) == 0 { r.below(10) } else { r.below(420) };
    let span = |r: &mut Rng| -> Span {
        let (a, b) = match r.below(8) {
            0 => (r.edge(), r.edge()),
            1 => { let a = r.within(10000.0); (a, a + r.unit() * 20000.0) }
            2 => { let a = (r.below(300) as f64 - 150.0) * 64.0; (a, a + r.below(3) as f64 * 64.0) }
            _ => { let a = r.within(1500.0); (a, a + r.unit() * 130.0) }
        };
        Span::of(a, b)
    };
    let Kept { strips, near, .. } = kept;
    strips.reset(count);
    for i in 0..count {
        let (x, y) = (span(r), span(r));
        strips.insert(i as u32, x, y);
    }
    let blocks = count.div_ceil(Strips::BLOCK_BITS);
    let queries: Vec<(Span, Span)> = (0..r.below(40)).map(|_| (span(r), span(r))).collect();
    fn each(base: u32, mut bits: u64, mut f: impl FnMut(u32)) {
        while bits != 0 {
            f(base + bits.trailing_zeros());
            bits &= bits - 1;
        }
    }
    // (query_all's order is its own: the blocks are of other sizes.)
    let mut found = Vec::new();
    strips.query_all(0..blocks, &queries, &mut Default::default(), |k, base, bits| each(base, bits, |i| found.push((k, i))));
    found.sort_unstable();
    let mut case = Case::new();
    found.iter().for_each(|&(k, i)| { case.word((k as u64) << 32 | i as u64); });
    case.done(8, out);
    for q in queries.windows(2).take(6) {
        let mut case = Case::new();
        strips.query_one(q[0].0, q[0].1, 0..blocks, |base, bits| each(base, bits, |i| { case.word(i as u64); }));
        case.done(9, out);
        let mut case = Case::new();
        strips.query([q[0].0, q[1].0], [q[0].1, q[1].1], 0..blocks, |base, bits| each(base, bits, |i| { case.word(i as u64); }));
        case.done(10, out);
    }
    let place = |r: &mut Rng| match r.below(20) {
        0 => r.edge(),
        1..=5 => [10000.0, -10000.0, 9999.5, -9950.0][r.below(4)],
        _ => r.within(10000.0),
    };
    for _ in 0..2 {
        near.clear();
        for _ in 0..count {
            let (x, y) = (place(r), place(r));
            let reach = if r.below(20) == 0 { r.edge() } else { r.unit() * 900.0 };
            near.insert(x, y, reach);
        }
    }
    for _ in 0..6 {
        let (x, y) = (place(r), place(r));
        let mut case = Case::new();
        near.near(x, y, |i| { case.word(i as u64); });
        case.done(11, out);
    }
}

/// Sizes at the edges of what a data file can say of a blast or a beam.
const SIZES: [f64; 8] = [0.0, 0.0, -1.0, -50.0, -32768.0, 32767.0, 1.0, 900.0];

/// A whole collision pass over `count` colliders in ±`area` of a corner, and
/// what is near some places in it.
fn pass(r: &mut Rng, kept: &mut Kept, count: usize, area: f64, out: &mut Vec<u64>) {
    let hulls = HullData::new((0..3).map(|_| {
        let polys = (0..1 + r.below(3)).map(|_| {
            let kind = (r.below(6) == 0) as usize;
            let n = 3 + r.below(9);
            vertices(r, n, kind)
        }).collect();
        build_template("t", &[polys])
    }).collect());
    let (cx, cy) = [(0.0, 0.0), (9990.0, 0.0), (9990.0, -9990.0), (-10000.0, 10000.0)][r.below(4)];
    let wrap = |v: f64| if v > 10000.0 { v - 20000.0 } else if v < -10000.0 { v + 20000.0 } else { v };
    let lost = r.below(6) == 0;
    let types = [TypeSet::NORMAL, TypeSet::POINT_DEFENSE, TypeSet::NORMAL.union(TypeSet::POINT_DEFENSE)];
    let (mut hits, mut hurts) = (Vec::new(), Vec::new());
    for id in 0..count as u32 {
        let kind = r.below(8);
        let mut hull = match kind {
            0..=2 => Hull::sheet(r.below(3) as u32),
            3 | 4 => Hull::circle(if r.below(4) == 0 { SIZES[r.below(SIZES.len())] } else { r.lattice(40.0).abs() }),
            5 => Hull::square(r.lattice(40.0).abs()),
            _ => Hull::beam(if r.below(6) == 0 { 0.0 } else { r.unit() * 8.0 }, if r.below(6) == 0 { SIZES[r.below(SIZES.len())] } else { r.unit() * 250.0 }),
        };
        let (mut x, mut angle) = (wrap(cx + r.lattice(area)), r.angle());
        let y = wrap(cy + r.lattice(area));
        if lost && r.below(12) == 0 {
            x = [f64::NAN, f64::INFINITY][r.below(2)];
        }
        if lost && r.below(12) == 0 {
            angle = f64::NAN;
        }
        hull.stamp_pose(x, y, angle, 0.0, None);
        let kinds = types[[0, 0, 0, 1, 2][r.below(5)]];
        let both = r.below(6) == 0;
        let displacement = (r.below(2) == 0).then(|| Vec2::new(r.lattice(10.0), r.lattice(10.0)));
        let sweep = (kind < 6 && r.below(2) == 0).then(|| Vec2::new(r.lattice(60.0), r.lattice(60.0)));
        if kind < 5 && (id % 3 != 0 || both) {
            hits.push(HitboxCollider { hull, id, vulnerable_to: kinds, displacement });
        }
        if id % 3 == 0 || both {
            hurts.push(HurtboxCollider { hull, id, hit_types: kinds, sweep });
        }
    }
    let scratch = &mut kept.scratch;
    let mut pairs = Vec::new();
    scratch.find_collisions(&hulls, &hits, &hurts, &|a: u32, b: u32| a.cmp(&b), &mut pairs);
    let mut case = Case::new();
    for p in &pairs {
        case.word((p.initiator as u64) << 32 | p.receiver as u64);
        match p.impact {
            Some(v) => { case.num(v.x).num(v.y); }
            None => { case.word(1); }
        }
    }
    case.done(12, out);
    for _ in 0..12 {
        let edge = r.below(12) == 0;
        let (x, y) = if edge { (r.edge(), r.edge()) } else { (cx + r.lattice(area), cy + r.lattice(area)) };
        let reach = if edge { r.edge() } else { r.unit() * 120.0 };
        let mask = [1u32, 2, 3, 7][r.below(4)];
        let pd = r.below(2) == 0 && mask & 2 != 0;
        let mut case = Case::new();
        scratch.hits_near(x, y, reach, mask, pd, |i, x, y, reach| { case.word(i as u64).num(x).num(y).num(reach); });
        case.done(13, out);
    }
}
