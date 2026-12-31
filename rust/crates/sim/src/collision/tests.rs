//! Unit tests; the bit-exact proof against TS is collision_diff.mjs.

use super::find::*;
use super::hull::{get_frame_and_angle, js_round};
use super::swept::circle_points;
use super::template::*;
use super::*;
use crate::math::{Vec2, TWO_PI};

#[test]
fn js_round_matches_math_round() {
    assert_eq!(js_round(0.49999999999999994), 0.0);
    assert_eq!(js_round(2.5), 3.0);
    assert_eq!(js_round(-2.5), -2.0);
    assert_eq!(js_round(-0.4).to_bits(), (-0.0f64).to_bits());
    assert_eq!(js_round(-0.5).to_bits(), (-0.0f64).to_bits());
    assert_eq!(js_round(-0.6), -1.0);
}

#[test]
fn frame_selection_wraps() {
    let (f, a) = get_frame_and_angle(TWO_PI - 1e-9, 36.0);
    // Rounds up to frame 36 = frame 0, whose partition angle is 0: the
    // local angle stays ~2pi (TS getFrameAndAngle does the same).
    assert_eq!(f, 0.0);
    assert_eq!(a, TWO_PI - 1e-9);
    let (f, _) = get_frame_and_angle(-TWO_PI / 36.0, 36.0);
    assert_eq!(f, 35.0);
}

#[test]
fn sat_removes_consecutive_duplicates() {
    let p = sat_dedupe(vec![[0.0, 0.0], [0.0, 0.0], [1.0, 0.0], [0.0, 0.0]]);
    assert_eq!(p, vec![[0.0, 0.0], [1.0, 0.0]]);
    assert_eq!(sat_dedupe(vec![[2.0, 2.0]]), vec![[2.0, 2.0]]);
    assert_eq!(sat_dedupe(vec![[2.0, 2.0], [2.0, 2.0]]), vec![[2.0, 2.0]]);
    // (Beams, by the same function: with both sizes, without one, without either.)
    assert_eq!([(4.0, 90.0), (0.0, 90.0), (4.0, 0.0), (0.0, 0.0)].map(|(w, l)| crate::collision::hull::beam_points(w, l).1), [4, 2, 2, 1]);
}

#[test]
fn box_decides_needs_convex_area() {
    assert!(box_decides_polygon(&[[0.0, 0.0], [10.0, 0.0], [10.0, 10.0], [0.0, 10.0]]));
    assert!(!box_decides_polygon(&[[0.0, 0.0], [5.0, 0.0], [10.0, 0.0]]));
    assert!(!box_decides_polygon(&[[0.0, 0.0], [10.0, 0.0], [2.0, 2.0], [0.0, 10.0]]));
    assert!(box_decides_circle(0.2) && !box_decides_circle(0.1));
}

#[test]
fn circle_points_signed_zeros() {
    let c = circle_points();
    assert_eq!(c[0], [1.0, 0.0]);
    assert_eq!(c[4][0].to_bits(), (-0.0f64).to_bits());
    assert_eq!(c[4][1], 1.0);
    assert_eq!(c[8], [-1.0, -0.0]);
}

#[test]
fn template_flips_and_reverses() {
    let t = build_template("s", &[vec![vec![[1.0, 2.0], [3.0, 4.0], [5.0, -6.0]]]]);
    assert_eq!(t.frames[0].polys[0].points, vec![[5.0, 6.0], [3.0, -4.0], [1.0, -2.0]]);
    assert_eq!(t.radius, detmath::sqrt(61.0));
    assert_eq!(t.frames[0].bbox, [1.0, -4.0, 5.0, 6.0]);
}

fn circle_at(r: f64, x: f64, y: f64) -> Hull {
    let mut h = Hull::circle(r);
    h.stamp_pose(x, y, 0.0, 0.0, None);
    h
}

#[test]
fn find_collisions_pairs_and_order() {
    let hulls = HullData::default();
    let mut s: CollisionScratch<u32> = CollisionScratch::default();
    let names = ["b", "a", "c"];
    let cmp = |x: u32, y: u32| names[x as usize].cmp(names[y as usize]);
    let a = circle_at(10.0, 0.0, 0.0);
    let b = circle_at(10.0, 15.0, 0.0);
    let hit = |hull, id| HitboxCollider { hull, id, vulnerable_to: TypeSet::NORMAL, displacement: None };
    let hurt = |hull, id| HurtboxCollider { hull, id, hit_types: TypeSet::NORMAL, sweep: None };
    let mut out = Vec::new();
    // Mutual pair: the smaller uuid ("a" = id 1) initiates.
    s.find_collisions(&hulls, &[hit(a, 0), hit(b, 1)], &[hurt(a, 0), hurt(b, 1)], &cmp, &mut out);
    assert_eq!(out, vec![CollisionPair { initiator: 1, receiver: 0, impact: None }]);
    // Never with itself.
    s.find_collisions(&hulls, &[hit(a, 0)], &[hurt(a, 0)], &cmp, &mut out);
    assert!(out.is_empty());
    // A sweep through a target far from its end position: impact set.
    let shot = circle_at(1.0, 100.0, 0.0);
    let swept = HurtboxCollider { hull: shot, id: 2, hit_types: TypeSet::NORMAL, sweep: Some(Vec2::new(200.0, 0.0)) };
    s.find_collisions(&hulls, &[hit(a, 0)], &[swept], &cmp, &mut out);
    assert_eq!(out.len(), 1);
    let imp = out[0].impact.unwrap();
    assert!(imp.x < -9.0 && imp.x > -12.0, "{:?}", imp);
}

#[test]
fn type_masks() {
    let mut custom = Vec::new();
    let t = TypeSet::from_names(&["normal", "zap"], &mut custom);
    assert_eq!(t.mask(), types::MASK_NORMAL | types::MASK_OTHER);
    assert_eq!(TypeSet::from_names(&["zap"], &mut custom).mask(), types::MASK_OTHER);
    assert!(!TypeSet::from_names(&["zip"], &mut custom).hits(TypeSet::from_names(&["zap"], &mut custom)));
    assert_eq!(TypeSet::EMPTY.mask(), 0);
}

/// The flight bundle's hulls section, when a parity run has written it.
/// Ignored by default: it reads generated output, which can be stale from an
/// older build. Run `rust/parity.sh rust/scenes/flight.json` first, then
/// `cargo test -- --ignored`.
#[test]
#[ignore]
fn bundle_hulls_load() {
    let p = concat!(env!("CARGO_MANIFEST_DIR"), "/../../out/flight/bundle.json");
    let Ok(text) = std::fs::read_to_string(p) else { return };
    let scene = crate::scene::load_bundle(&text).unwrap();
    let t = scene.data.hulls.template_index("nova:1000").expect("ship sheet template");
    assert_eq!(scene.data.hulls.templates[t as usize].frames.len(), 36);
}

#[test]
fn own_axes_clear_agrees_with_sat() {
    use super::hull::PoseBuf;
    use super::narrow::{collides, OwnAxes};
    let mut rng = detmath::Random::new(5);
    let (mut cleared, mut touched) = (0, 0);
    for round in 0..20000 {
        // Any polygon, crossed ones too: only the points' distance counts.
        let points: Vec<[f64; 2]> = (0..3 + round % 5).map(|_| [(rng.next() - 0.5) * 60.0, (rng.next() - 0.5) * 60.0]).collect();
        let hulls = HullData::new(vec![build_template("t", &[vec![points]])]);
        let mut buf = PoseBuf::default();
        let mut ship = Hull::sheet(0);
        ship.stamp_pose(0.0, 0.0, 0.0, 0.0, None);
        let width = if round % 7 == 0 { 0.0 } else { rng.next() * 6.0 };
        let mut beam = Hull::beam(width, rng.next() * 200.0);
        beam.stamp_pose((rng.next() - 0.5) * 300.0, (rng.next() - 0.5) * 300.0, (rng.next() - 0.5) * TWO_PI, 0.0, None);
        let (b, s) = (buf.pose(&beam, &hulls), buf.pose(&ship, &hulls));
        let r = ship.radius(&hulls) * (1.0 + 1e-9) + 1e-6;
        let touch = collides(&mut buf, &b, &s);
        if OwnAxes::of(&mut buf, &b).clear(s.x - b.x, s.y - b.y, r) {
            assert!(!touch);
            cleared += 1;
        }
        touched += touch as u32;
    }
    assert!(cleared > 1000 && touched > 1000, "{cleared} {touched}");
}

#[test]
fn beam_tight_box_matches_narrowphase() {
    use super::hull::PoseBuf;
    use super::narrow::collides;
    let mut rng = detmath::Random::new(11);
    let mut scratch: CollisionScratch<u32> = CollisionScratch::default();
    let mut out = Vec::new();
    let cmp = |a: u32, b: u32| a.cmp(&b);
    let (mut hits_n, mut misses_n) = (0u32, 0u32);
    for round in 0..4000 {
        let points: Vec<[f64; 2]> = (0..3 + round % 5)
            .map(|_| [(rng.next() - 0.5) * 60.0, (rng.next() - 0.5) * 60.0])
            .collect();
        let hulls = HullData::new(vec![build_template("t", &[vec![points]])]);
        let mut target = if round % 3 == 0 { Hull::circle(rng.next() * 40.0) } else { Hull::sheet(0) };
        target.stamp_pose((rng.next() - 0.5) * 300.0, (rng.next() - 0.5) * 300.0, (rng.next() - 0.5) * TWO_PI, 0.0, None);
        let width = if round % 7 == 0 { 0.0 } else { rng.next() * 8.0 + 0.01 };
        let length = rng.next() * 250.0 + 0.01;
        let mut beam = Hull::beam(width, length);
        beam.stamp_pose((rng.next() - 0.5) * 300.0, (rng.next() - 0.5) * 300.0, (rng.next() - 0.5) * TWO_PI, 0.0, None);
        let mut buf = PoseBuf::default();
        let (b, t) = (buf.pose(&beam, &hulls), buf.pose(&target, &hulls));
        let expected = collides(&mut buf, &b, &t);
        scratch.find_collisions(
            &hulls,
            &[HitboxCollider { hull: target, id: 0, vulnerable_to: TypeSet::NORMAL, displacement: None }],
            &[HurtboxCollider { hull: beam, id: 1, hit_types: TypeSet::NORMAL, sweep: None }],
            &cmp,
            &mut out,
        );
        assert_eq!(!out.is_empty(), expected, "round {round}");
        if expected { hits_n += 1; } else { misses_n += 1; }
    }
    assert!(hits_n > 200 && misses_n > 2000, "{hits_n} {misses_n}");
}

#[test]
fn unnormalized_reaches_and_poly_circle_box_agree_with_sat() {
    use super::hull::{PoseBuf, ShapeKind};
    use super::narrow::{collides, polygons_touch, test_polygon_circle};
    let mut rng = detmath::Random::new(77);
    let mut touches = 0u32;
    let mut misses = 0u32;
    for round in 0..5000 {
        let make_poly = |rng: &mut detmath::Random, rev: bool| {
            let n = 3 + (rng.next() * 5.0) as usize;
            let mut angles: Vec<f64> = (0..n).map(|_| rng.next() * TWO_PI).collect();
            angles.sort_by(|a, b| a.total_cmp(b));
            if rev { angles.reverse(); }
            let rad = 5.0 + rng.next() * 40.0;
            angles.into_iter().map(|a| {
                let (s, c) = detmath::sin_cos(a);
                [rad * c, rad * s]
            }).collect::<Vec<[f64; 2]>>()
        };
        let p1 = make_poly(&mut rng, round % 5 == 0);
        let p2 = make_poly(&mut rng, round % 7 == 0);
        let hulls = HullData::new(vec![build_template("a", &[vec![p1]]), build_template("b", &[vec![p2]])]);
        let mut h1 = Hull::sheet(0);
        let mut h2 = Hull::sheet(1);
        let scale = if round % 10 == 0 { 5000.0 } else { 120.0 };
        let x0 = (rng.next() - 0.5) * scale;
        let y0 = (rng.next() - 0.5) * scale;
        h1.stamp_pose(x0, y0, (rng.next() - 0.5) * TWO_PI, 0.0, None);
        h2.stamp_pose(x0 + (rng.next() - 0.5) * 100.0, y0 + (rng.next() - 0.5) * 100.0, (rng.next() - 0.5) * TWO_PI, 0.0, None);
        let mut buf = PoseBuf::default();
        let a = buf.pose(&h1, &hulls);
        let b = buf.pose(&h2, &hulls);
        let got = polygons_touch(&mut buf, &a, 0, &b, 0);
        // Reference SAT using unit normals directly.
        buf.need_normals(&a, 0);
        buf.need_normals(&b, 0);
        let (ShapeKind::Poly { start: s1, len: l1 }, ShapeKind::Poly { start: s2, len: l2 }) =
            (buf.shape(&a, 0).kind, buf.shape(&b, 0).kind) else { unreachable!() };
        let (ap, bp) = (&buf.calc[s1 as usize..(s1 + l1) as usize], &buf.calc[s2 as usize..(s2 + l2) as usize]);
        let (an, bn) = (&buf.normals[s1 as usize..(s1 + l1) as usize], &buf.normals[s2 as usize..(s2 + l2) as usize]);
        let sep = |axes: &[[f64; 2]]| axes.iter().any(|ax| {
            let (mut min_a, mut max_a) = (f64::MAX, -f64::MAX);
            for p in ap { let d = p[0] * ax[0] + p[1] * ax[1]; if d < min_a { min_a = d; } if d > max_a { max_a = d; } }
            let (mut min_b, mut max_b) = (f64::MAX, -f64::MAX);
            for p in bp { let d = p[0] * ax[0] + p[1] * ax[1]; if d < min_b { min_b = d; } if d > max_b { max_b = d; } }
            let off = (b.x - a.x) * ax[0] + (b.y - a.y) * ax[1];
            min_a > max_b + off || min_b + off > max_a
        });
        let expected = !sep(an) && !sep(bn);
        assert_eq!(got, expected, "poly-poly round {round}");
        if got { touches += 1; } else { misses += 1; }
        // Also test poly-circle box guard against direct test_polygon_circle.
        let mut hc = Hull::circle(rng.next() * 30.0);
        hc.stamp_pose(x0 + (rng.next() - 0.5) * 120.0, y0 + (rng.next() - 0.5) * 120.0, 0.0, 0.0, None);
        let c = buf.pose(&hc, &hulls);
        let ShapeKind::Circle { r } = buf.shape(&c, 0).kind else { unreachable!() };
        let pc_expected = test_polygon_circle(&buf, (a.x, a.y), (s1, l1), (c.x, c.y), r);
        assert_eq!(collides(&mut buf, &a, &c), pc_expected, "poly-circle round {round}");
        assert_eq!(collides(&mut buf, &c, &a), pc_expected, "circle-poly round {round}");
    }
    assert!(touches > 500 && misses > 500, "{touches} {misses}");
}

/// One scratch (the simulation has one per thread) passed between two bundles
/// whose hulls differ: each sees its own, as with a scratch of its own.
#[test]
fn poses_are_not_shared_between_bundles() {
    let square = |s: f64| HullData::from_sheets(&[("t".into(), vec![vec![vec![[-s, -s], [s, -s], [s, s], [-s, s]]]])]);
    // (The shot is within the reach, 12 sqrt 2, of the small one, so both are posed.)
    let (large, small) = (square(20.0), square(12.0));
    let mut hull = Hull::sheet(0);
    hull.stamp_pose(0.0, 0.0, 0.0, 0.0, None);
    let hits = |s: &mut CollisionScratch<u32>, hulls: &HullData| {
        let ship = HitboxCollider { hull, id: 0, vulnerable_to: TypeSet::NORMAL, displacement: None };
        let shot = HurtboxCollider { hull: circle_at(1.0, 15.0, 0.0), id: 1, hit_types: TypeSet::NORMAL, sweep: None };
        let mut out = Vec::new();
        s.find_collisions(hulls, &[ship], &[shot], &|x: u32, y: u32| x.cmp(&y), &mut out);
        out.len()
    };
    for order in [[&large, &small, &large], [&small, &large, &small]] {
        let mut shared = CollisionScratch::default();
        for hulls in order {
            assert_eq!(hits(&mut shared, hulls), hits(&mut CollisionScratch::default(), hulls));
        }
    }
    assert_eq!((hits(&mut CollisionScratch::default(), &large), hits(&mut CollisionScratch::default(), &small)), (1, 0));
    // A set loaded where a dropped one lay is another set.
    let mut shared = CollisionScratch::default();
    for k in 0..20 {
        let hulls = square(if k % 2 == 0 { 20.0 } else { 12.0 });
        assert_eq!(hits(&mut shared, &hulls), 1 - k % 2);
    }
}

/// A crossed polygon can "collide" with a beam from outside the bounding
/// circles, whose test TS makes first (a miss in TS; collision_diff has no
/// such hulls). By the independent reviewer of the Neon pass.
#[test]
fn a_beam_is_tested_by_its_own_bounding_circle() {
    let points = vec![[17.964335358441595, 21.753840564253373], [-38.03422200631327, 0.0],
        [-20.323048213743398, 33.01533607072482], [-15.533223826610243, -32.21721306267308],
        [25.095125556821642, 20.0], [30.0, 30.0], [-40.0, -3.0404358888746064]];
    let hulls = HullData::new(vec![build_template("t", &[vec![points]])]);
    let mut ship = Hull::sheet(0);
    ship.stamp_pose(0.0, 0.0, -1.1804723414688632, 0.0, None);
    let mut beam = Hull::beam(5.389175016971949, 71.49428571789579);
    beam.stamp_pose(-37.14884119945317, -108.13898107113552, 3.136076951907591, 0.0, None);
    let mut out = Vec::new();
    CollisionScratch::default().find_collisions(&hulls,
        &[HitboxCollider { hull: ship, id: 0, vulnerable_to: TypeSet::NORMAL, displacement: None }],
        &[HurtboxCollider { hull: beam, id: 1, hit_types: TypeSet::NORMAL, sweep: None }],
        &|x: u32, y: u32| x.cmp(&y), &mut out);
    assert!(out.is_empty(), "{out:?}");
}

/// Case 5365 of `collision_diff.mjs 20000 47600 --shapes`: a circle straight beside the end of a beam without width, a beam's length away. SAT calls the two
/// touching, in both engines, since each of the beam's two edges leaves the circle to the other by a rounding; TS's box of the turned beam keeps them apart.
#[test]
fn a_circle_straight_beside_a_beam_without_width() {
    use super::hull::{Hull, PoseBuf};
    use super::narrow::collides;
    let of = f64::from_bits;
    let (mut beam, mut circle) = (Hull::beam(0.0, 128.0), Hull::circle(of(0x4018fa2fcd700000)));
    beam.stamp_pose(of(0xc091cf797f22e010), of(0x40aea9b6c9c44bf0), of(0xbff921fb54442d18), 0.0, None);
    let hulls = HullData::default();
    let met = |circle: Hull| {
        let (mut buf, mut scratch, mut out) = (PoseBuf::default(), CollisionScratch::<u32>::default(), Vec::new());
        let (b, c) = (buf.pose(&beam, &hulls), buf.pose(&circle, &hulls));
        let types = TypeSet::POINT_DEFENSE;
        scratch.find_collisions(&hulls, &[HitboxCollider { hull: circle, id: 1, vulnerable_to: types, displacement: None }],
            &[HurtboxCollider { hull: beam, id: 2, hit_types: types, sweep: None }], &|a: u32, b: u32| a.cmp(&b), &mut out);
        (collides(&mut buf, &b, &c), out.len())
    };
    circle.stamp_pose(of(0xc091cf797f22e010), of(0x40afb633e167e810), 0.0, 0.0, None);
    assert_eq!(met(circle), (true, 0));
    circle.stamp_pose(of(0xc091cf797f22e010), of(0x40aea9b6c9c44bf0) + 6.0, 0.0, 0.0, None);
    assert_eq!(met(circle), (true, 1));
}
