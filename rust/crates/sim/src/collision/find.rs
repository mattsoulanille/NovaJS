//! TS `findCollisions`, `CollisionSystem.step` (minus the World query),
//! `insertHitboxIntoScratch`, `queryHurtboxAgainstHitboxes` and
//! `finalizeChosenPairs` (collisions_plugin.ts).
//!
//! Order independence: the TS collects pairs in a Map keyed by the unordered
//! pair; a later candidate replaces an entry only when its initiator is
//! smaller (`existing.initiator <= initiator` keeps the old one), and the
//! result is sorted by (time, initiator, receiver), a total order over
//! distinct pairs (times are finite: `enter` starts at 0 and only grows by a
//! strict `>`, so never NaN). The answer therefore depends only on the SET of
//! candidates each hurtbox finds, not on grid iteration order: chosen pairs
//! here are kept in a Vec with linear lookup, and the sort is a stable sort
//! with the same comparator.
//!
//! uuid order: TS compares uuid strings with `<` (UTF-16 code units). Ids
//! here are generic; the caller passes `cmp`, which must order ids as the TS
//! uuid STRINGS order (e.g. `Data::uuid_cmp`), not numerically.

use core::cmp::Ordering;

use super::hull::{Hull, HullShape, PoseBuf, Posed};
use super::narrow::{clear_of_beam, collides};
use super::strips::{FoundBuf, Span, Strips};
use super::swept::{swept_hull_time, SweptBuf};
use super::template::HullData;
use super::types::*;
use crate::components::{MovementPhysics, MovementState, MovementType};
use crate::math::Vec2;

/// TS `HitboxCollider`: [hull, uuid, vulnerability, displacement?].
#[derive(Clone, Copy, Debug)]
pub struct HitboxCollider<Id> {
    pub hull: Hull,
    pub id: Id,
    pub vulnerable_to: TypeSet,
    /// None = no displacement (0, 0).
    pub displacement: Option<Vec2>,
}

/// TS `HurtboxCollider`: [hull, uuid, hitter, sweep?]. A Some sweep makes
/// the hurtbox SWEEP (even (0, 0)).
#[derive(Clone, Copy, Debug)]
pub struct HurtboxCollider<Id> {
    pub hull: Hull,
    pub id: Id,
    pub hit_types: TypeSet,
    pub sweep: Option<Vec2>,
}

/// TS `CollisionPair`.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct CollisionPair<Id> {
    pub initiator: Id,
    pub receiver: Id,
    pub impact: Option<Vec2>,
}

#[derive(Clone, Copy, Debug)]
struct ChosenPair<Id> {
    initiator: Id,
    receiver: Id,
    init_at: u32,
    recv_at: u32,
    impact: Option<Vec2>,
    time: f64,
}

/// One ordered `CollisionPair` with the collider row indices (`at`) pushed to
/// `push_hurt` / `push_hit`, avoiding UUID hash lookups in `CollisionSystem`.
#[derive(Clone, Copy, Debug)]
pub struct IndexedPair<Id> {
    pub initiator: Id,
    pub init_at: u32,
    pub receiver: Id,
    pub recv_at: u32,
    pub impact: Option<Vec2>,
}

/// One TS `CollisionEvent` emit: `emit(CollisionEvent, {other, initiator,
/// impact?}, [target])`, in emission order.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct CollisionEmit<Id> {
    pub target: Id,
    pub other: Id,
    pub initiator: bool,
    pub impact: Option<Vec2>,
}

/// One row of the TS `HitboxColliders` query: [HitboxHullComponent, UUID,
/// CollisionVulnerabilityComponent, Optional(MovementState),
/// Optional(MovementPhysics)] (only the read fields).
#[derive(Clone, Copy, Debug)]
pub struct HitboxRow<Id> {
    pub hull: Hull,
    pub id: Id,
    pub vulnerable_to: TypeSet,
    pub motion: Motion,
}

/// One row of the TS `HurtboxColliders` query: [HurtboxHullComponent, UUID,
/// CollisionHitterComponent, Optional(ProjectileComponent),
/// Optional(MovementState), Optional(MovementPhysics)].
#[derive(Clone, Copy, Debug)]
pub struct HurtboxRow<Id> {
    pub hull: Hull,
    pub id: Id,
    pub hit_types: TypeSet,
    /// ProjectileComponent present: the hurtbox sweeps.
    pub projectile: bool,
    pub motion: Motion,
}

impl<Id: Copy> HitboxRow<Id> {
    /// The row's collider in CollisionSystem: always displaced.
    #[inline]
    pub fn collider(&self, delta_s: f64) -> HitboxCollider<Id> {
        let (dx, dy) = self.motion.displacement(delta_s);
        HitboxCollider { hull: self.hull, id: self.id, vulnerable_to: self.vulnerable_to,
            displacement: Some(Vec2::new(dx, dy)) }
    }
}

impl<Id: Copy> HurtboxRow<Id> {
    /// The row's collider in CollisionSystem: only a projectile sweeps.
    #[inline]
    pub fn collider(&self, delta_s: f64) -> HurtboxCollider<Id> {
        let sweep = if self.projectile {
            let (sx, sy) = self.motion.displacement(delta_s);
            Some(Vec2::new(sx, sy))
        } else {
            None
        };
        HurtboxCollider { hull: self.hull, id: self.id, hit_types: self.hit_types, sweep }
    }
}

/// The movement fields CollisionSystem reads: `Some` only when the entity
/// has BOTH MovementState and MovementPhysics.
#[derive(Clone, Copy, Debug, Default)]
pub struct Motion(pub Option<(Vec2, MovementType)>);

impl Motion {
    pub fn of(movement: Option<&MovementState>, physics: Option<&MovementPhysics>) -> Motion {
        match (movement, physics) {
            (Some(m), Some(p)) => Motion(Some((m.velocity, p.movement_type))),
            _ => Motion(None),
        }
    }

    /// CollisionSystem's displacement: `velocity * delta_s` for an INERTIAL
    /// or INERTIALESS collider with a non-zero velocity, else (0, 0).
    #[inline]
    pub fn displacement(self, delta_s: f64) -> (f64, f64) {
        if let Some((v, mt)) = self.0 {
            if mt == MovementType::Inertial || mt == MovementType::Inertialess {
                let vx = v.x;
                let vy = v.y;
                if vx != 0.0 || vy != 0.0 {
                    return (vx * delta_s, vy * delta_s);
                }
            }
        }
        (0.0, 0.0)
    }
}

/// What the pass reads of the colliders by the number (`at`) they were
/// pushed with, only for the few pairs whose boxes overlap: the keys
/// (`HitKey`, `HurtKey`) hold everything the broad phase needs.
pub trait Colliders<Id> {
    fn hit_hull(&self, at: u32) -> &Hull;
    fn hit_id(&self, at: u32) -> Id;
    fn vulnerable_to(&self, at: u32) -> TypeSet;
    fn hurt_hull(&self, at: u32) -> &Hull;
    fn hurt_id(&self, at: u32) -> Id;
    /// Drop this pair before the narrow phase. The implementer guarantees
    /// that its events would change nothing (and that the same two
    /// entities do not also collide the other way round).
    fn skip(&self, _hurt_at: u32, _hit_at: u32) -> bool {
        false
    }
    /// Whether the two entities may also collide the other way round (the
    /// hitter has a hitbox and the hit one a hurtbox).
    fn both_ways(&self, _hurt_at: u32, _hit_at: u32) -> bool {
        true
    }
    /// A number ordering ids as the pass's `cmp` does, if there is one.
    fn order_key(&self, _id: Id) -> Option<u64> {
        None
    }
}

/// The collider lists of `find_collisions`, numbered by position.
struct Lists<'a, Id>(&'a [HitboxCollider<Id>], &'a [HurtboxCollider<Id>]);

impl<Id: Copy> Colliders<Id> for Lists<'_, Id> {
    fn hit_hull(&self, at: u32) -> &Hull { &self.0[at as usize].hull }
    fn hit_id(&self, at: u32) -> Id { self.0[at as usize].id }
    fn vulnerable_to(&self, at: u32) -> TypeSet { self.0[at as usize].vulnerable_to }
    fn hurt_hull(&self, at: u32) -> &Hull { &self.1[at as usize].hull }
    fn hurt_id(&self, at: u32) -> Id { self.1[at as usize].id }
}

/// All per-call scratch of the collision pass (TS module-level `solidGrid`,
/// `pdOnlyGrid`, `hb*` arrays ...). Lives OUTSIDE the World: nothing in it
/// survives a call (`begin` resets it), so it needs no snapshot. Reusing one
/// instance keeps the pass allocation-free once the buffers have grown.
#[derive(Clone, Debug)]
pub struct CollisionScratch<Id> {
    strips: Strips,
    /// Solid hitboxes (`mask != MASK_PD`), numbered `0..hits.len()` directly in `strips`.
    hits: Vec<HitKey>,
    hit_spans: Vec<(Span, Span)>,
    /// Point-defense-only hitboxes (`mask == MASK_PD`), placed in `strips` from
    /// `solid_blocks * BLOCK_BITS` when `!pd_hurts.is_empty()`.
    pd_hits: Vec<HitKey>,
    pd_hit_spans: Vec<(Span, Span)>,
    pd_inserted: bool,
    hurts: Vec<HurtKey>,
    hurt_spans: Vec<(Span, Span)>,
    /// The largest hitbox radius pushed.
    max_radius: f64,
    /// The hurtboxes that hit point defense prey.
    pd_hurts: Vec<u32>,
    /// Scratch spans for the PD hurtboxes pass.
    queries: Vec<(Span, Span)>,
    /// `Strips::query_all`'s scratch.
    found: FoundBuf,
    /// Pairs `(hurt, hit)` whose boxes overlap; `hit & PD_HIT_BIT != 0` indexes `pd_hits`.
    overlaps: Vec<(u32, u32)>,
    /// `hits[i]`'s / `pd_hits[i]`'s posed hull, once a pair needed it.
    hit_posed: Vec<Option<Posed>>,
    pd_hit_posed: Vec<Option<Posed>>,
    /// Geometry & lazy posed hull of each finite non-negative beam among `hurts`.
    beam_geo: Vec<BeamBox>,
    /// Posed geometry, kept across calls as a pose cache
    /// (`PoseBuf::begin_cached_call`).
    pub poses: PoseBuf,
    pub swept: SweptBuf,
    chosen: Vec<ChosenPair<Id>>,
    /// `finalize`'s sort keys of `chosen`: (time, initiator, receiver), index.
    order: Vec<((u64, u64, u64), u32)>,
    pairs: Vec<CollisionPair<Id>>,
}

const PD_HIT_BIT: u32 = 1 << 31;

/// A hitbox as the broad phase sees it (TS `hb*` arrays).
#[derive(Clone, Copy, Debug)]
struct HitKey {
    /// `[min_x, min_y, max_x, max_y]` contiguous for 2x `v128_load` in `boxes_overlap`.
    bx: [f64; 4],
    pos_x: f64,
    pos_y: f64,
    dx: f64,
    dy: f64,
    radius: f64,
    mask: u32,
    at: u32,
    /// A sheet or non-negative circle hull: all of it is within `radius`.
    bounded: bool,
}

/// A hurtbox as the broad phase sees it.
#[derive(Clone, Copy, Debug)]
struct HurtKey {
    /// `[min_x, min_y, max_x, max_y]` swept through, contiguous for `v128_load`.
    bx: [f64; 4],
    x: f64,
    y: f64,
    radius: f64,
    sweep_x: f64,
    sweep_y: f64,
    hit_types: TypeSet,
    at: u32,
    is_swept: bool,
    /// A beam's place in `beam_geo`, else `THIN` or `NOT_A_BEAM`.
    beam: u32,
}

/// Precomputed rotated beam frame for exact oriented-box broadphase rejection
/// and lazy posing (reusing `(sin, cos)` without recomputing `sin_cos`).
#[derive(Clone, Copy, Debug)]
struct BeamBox {
    sin: f64,
    cos: f64,
    width: f64,
    half_w: f64,
    length: f64,
    angle: f64,
    posed: Option<Posed>,
}

const NOT_A_BEAM: u32 = u32::MAX;
/// One polygon with a side of less than a pixel, or less than none. SAT calls it touching a circle far off that lies straight beside its end, where each of its two
/// edges can leave the circle to the other by a rounding: who meets it is what TS's boxes leave over, and they are made here as there, not somewhat larger.
const THIN: u32 = u32::MAX - 1;

impl<Id: Copy> Default for CollisionScratch<Id> {
    fn default() -> Self {
        CollisionScratch {
            strips: Strips::default(),
            hits: Vec::new(),
            hit_spans: Vec::new(),
            pd_hits: Vec::new(),
            pd_hit_spans: Vec::new(),
            pd_inserted: false,
            hurts: Vec::new(),
            hurt_spans: Vec::new(),
            max_radius: 0.0,
            pd_hurts: Vec::new(),
            queries: Vec::new(),
            found: FoundBuf::default(),
            overlaps: Vec::new(),
            hit_posed: Vec::new(),
            pd_hit_posed: Vec::new(),
            beam_geo: Vec::new(),
            poses: PoseBuf::default(),
            swept: SweptBuf::default(),
            chosen: Vec::new(),
            order: Vec::new(),
            pairs: Vec::new(),
        }
    }
}

/// Each pair's two CollisionEvents: the initiator's, then the receiver's.
fn emit_pairs<Id: Copy>(pairs: &[CollisionPair<Id>], out: &mut Vec<CollisionEmit<Id>>) {
    for p in pairs {
        out.push(CollisionEmit { target: p.initiator, other: p.receiver, initiator: true, impact: p.impact });
        out.push(CollisionEmit { target: p.receiver, other: p.initiator, initiator: false, impact: None });
    }
}

/// The TS box test against pre-loaded `h_min`/`h_max` (written as its
/// negation, so a NaN overlaps).
#[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
#[inline(always)]
fn boxes_overlap_v128(h_min: core::arch::wasm32::v128, h_max: core::arch::wasm32::v128, e_bx: &[f64; 4]) -> bool {
    use core::arch::wasm32::*;
    // SAFETY: `e_bx` is `[f64; 4]` (32 contiguous bytes).
    let (e_min, e_max) = unsafe {
        (
            v128_load(e_bx.as_ptr() as *const v128),
            v128_load(e_bx.as_ptr().add(2) as *const v128),
        )
    };
    !v128_any_true(v128_or(f64x2_gt(h_min, e_max), f64x2_lt(h_max, e_min)))
}

#[cfg(not(all(target_arch = "wasm32", target_feature = "simd128")))]
#[inline(always)]
fn boxes_overlap(h: &[f64; 4], e: &[f64; 4]) -> bool {
    !((h[0] > e[2]) | (h[2] < e[0]) | (h[1] > e[3]) | (h[3] < e[1]))
}

/// Whichever of the two this build has (simd_probe).
#[cfg(feature = "simd_probe")]
pub(crate) fn boxes_overlap_probe(h: &[f64; 4], e: &[f64; 4]) -> bool {
    #[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
    {
        use core::arch::wasm32::v128_load;
        // SAFETY: `h` is `[f64; 4]` (32 contiguous bytes).
        let (min, max) = unsafe { (v128_load(h.as_ptr() as *const _), v128_load(h.as_ptr().add(2) as *const _)) };
        boxes_overlap_v128(min, max, e)
    }
    #[cfg(not(all(target_arch = "wasm32", target_feature = "simd128")))]
    boxes_overlap(h, e)
}

const PAD_SCALE: f64 = 1.0 + 1e-9;

impl<Id: Copy + Eq> CollisionScratch<Id> {
    /// TS `findCollisions(hitboxColliders, hurtboxColliders)`; the pairs go to
    /// `out` (cleared first).
    pub fn find_collisions<C: Fn(Id, Id) -> Ordering>(&mut self, hulls: &HullData,
        hitboxes: &[HitboxCollider<Id>], hurtboxes: &[HurtboxCollider<Id>],
        cmp: &C, out: &mut Vec<CollisionPair<Id>>) {
        self.begin();
        for (i, h) in hitboxes.iter().enumerate() {
            let (dx, dy) = match h.displacement { Some(d) => (d.x, d.y), None => (0.0, 0.0) };
            self.push_hit(hulls, i as u32, &h.hull, h.vulnerable_to, dx, dy);
        }
        for (i, h) in hurtboxes.iter().enumerate() {
            self.push_hurt(hulls, i as u32, &h.hull, h.hit_types, h.sweep);
        }
        let mut indexed = Vec::new();
        self.run_indexed_pairs(hulls, &Lists(hitboxes, hurtboxes), cmp, &mut indexed);
        out.clear();
        out.extend(indexed.iter().map(|p| CollisionPair { initiator: p.initiator, receiver: p.receiver, impact: p.impact }));
    }

    /// TS `CollisionSystem.step(hitboxRows, hurtboxRows, time, emit)`: the
    /// CollisionEvent emits go to `out` (cleared first) in TS emission order
    /// (per pair: the initiator's event, then the receiver's).
    pub fn collision_system<C: Fn(Id, Id) -> Ordering>(&mut self, hulls: &HullData,
        hit_rows: &[HitboxRow<Id>], hurt_rows: &[HurtboxRow<Id>], delta_s: f64,
        cmp: &C, out: &mut Vec<CollisionEmit<Id>>) {
        // Same as findCollisions with the displacements CollisionSystem
        // derives (hitboxes: always; hurtboxes: only projectiles sweep).
        let hits: Vec<_> = hit_rows.iter().map(|r| r.collider(delta_s)).collect();
        let hurts: Vec<_> = hurt_rows.iter().map(|r| r.collider(delta_s)).collect();
        let mut pairs = core::mem::take(&mut self.pairs);
        self.find_collisions(hulls, &hits, &hurts, cmp, &mut pairs);
        out.clear();
        emit_pairs(&pairs, out);
        self.pairs = pairs;
    }

    /// The pass on the colliders pushed since `begin`, emitting ordered pairs
    /// with their collider `at` indices directly (zero `emit_pairs` expansion).
    pub fn run_indexed_pairs<C: Fn(Id, Id) -> Ordering, L: Colliders<Id>>(&mut self, hulls: &HullData,
        colliders: &L, cmp: &C, out: &mut Vec<IndexedPair<Id>>) {
        out.clear();
        if (self.hits.is_empty() && self.pd_hits.is_empty()) || self.hurts.is_empty() {
            return;
        }
        self.run_broad_and_narrow(hulls, colliders, cmp);
        sys!("  find.finalize", self.finalize_indexed(colliders, cmp, out));
    }

    /// Starts a pass: forget the colliders of the last one.
    pub fn begin(&mut self) {
        self.hits.clear();
        self.hit_spans.clear();
        self.pd_hits.clear();
        self.pd_hit_spans.clear();
        self.pd_inserted = false;
        self.hurts.clear();
        self.hurt_spans.clear();
        self.pd_hurts.clear();
        self.chosen.clear();
        self.beam_geo.clear();
        self.max_radius = 0.0;
    }

    /// Adds a hitbox (TS `insertHitboxIntoScratch`, minus its grid insert). One
    /// vulnerable to nothing is left out: nothing can hit it.
    #[inline]
    pub fn push_hit(&mut self, hulls: &HullData, at: u32, hull: &Hull, vuln: TypeSet, dx: f64, dy: f64) {
        let mask = vuln.mask();
        if mask == 0 {
            return;
        }
        let r = hull.radius(hulls);
        // useRadiusBroadphase holds for every supported hull.
        let px = hull.pose_x();
        let py = hull.pose_y();
        let r_pad = r * PAD_SCALE + 1e-6;
        let mut min_x = px - r_pad;
        let mut min_y = py - r_pad;
        let mut max_x = px + r_pad;
        let mut max_y = py + r_pad;
        if dx != 0.0 || dy != 0.0 {
            if dx > 0.0 { min_x -= dx; } else { max_x -= dx; }
            if dy > 0.0 { min_y -= dy; } else { max_y -= dy; }
        }
        if !(r <= self.max_radius) {
            self.max_radius = r;
        }
        let hshape = hull.shape();
        let span = (Span::of(min_x, max_x), Span::of(min_y, max_y));
        let key = HitKey { bx: [min_x, min_y, max_x, max_y], pos_x: px, pos_y: py, dx, dy, radius: r, mask, at,
            bounded: matches!(hshape, HullShape::Sheet { .. })
                || matches!(hshape, HullShape::Circle { r } if r >= 0.0) };
        if mask != MASK_PD {
            self.hits.push(key);
            self.hit_spans.push(span);
        } else {
            self.pd_hits.push(key);
            self.pd_hit_spans.push(span);
        }
    }

    /// Adds a hurtbox. One that hits nothing is left out.
    #[inline]
    pub fn push_hurt(&mut self, hulls: &HullData, at: u32, hull: &Hull, hit_types: TypeSet, sweep: Option<Vec2>) {
        if hit_types.mask() == 0 {
            return;
        }
        if hit_types.has_point_defense() {
            self.pd_hurts.push(self.hurts.len() as u32);
        }
        let s = sweep.unwrap_or(Vec2::new(0.0, 0.0));
        let (x, y) = (hull.pose_x(), hull.pose_y());
        let rot = hull.rot_angle();
        let (min_x, max_x, min_y, max_y, radius, beam) = match hull.shape() {
            HullShape::Beam { width, length }
                if width >= 1.0 && length >= 1.0 && width.is_finite() && length.is_finite()
                    && rot.is_finite() && x.is_finite() && y.is_finite() =>
            {
                let angle = rot;
                let (sin, cos) = if angle == 0.0 { (0.0, 1.0) } else { detmath::sin_cos(angle) };
                let hw = width * 0.5;
                let ex = length * sin;
                let ey = -length * cos;
                let px = (hw * cos).abs();
                let py = (hw * sin).abs();
                let pad = (length + hw) * 1e-9 + 1e-5;
                let (bmin_x, bmax_x) = if ex < 0.0 {
                    (x + ex - px - pad, x + px + pad)
                } else {
                    (x - px - pad, x + ex + px + pad)
                };
                let (bmin_y, bmax_y) = if ey < 0.0 {
                    (y + ey - py - pad, y + py + pad)
                } else {
                    (y - py - pad, y + ey + py + pad)
                };
                let min_x = bmin_x - if s.x > 0.0 { s.x } else { 0.0 };
                let max_x = bmax_x - if s.x > 0.0 { 0.0 } else { s.x };
                let min_y = bmin_y - if s.y > 0.0 { s.y } else { 0.0 };
                let max_y = bmax_y - if s.y > 0.0 { 0.0 } else { s.y };
                let radius = hull.radius(hulls);
                let idx = self.beam_geo.len() as u32;
                self.beam_geo.push(BeamBox { sin, cos, width, half_w: hw, length, angle, posed: None });
                (min_x, max_x, min_y, max_y, radius, idx)
            }
            HullShape::Beam { .. } | HullShape::Square { .. } if !matches!(hull.shape(), HullShape::Square { reach } if reach >= 1.0) => {
                let [min_x, min_y, max_x, max_y] = hull.turned_box();
                (min_x + x - if s.x > 0.0 { s.x } else { 0.0 }, max_x + x - if s.x > 0.0 { 0.0 } else { s.x },
                    min_y + y - if s.y > 0.0 { s.y } else { 0.0 }, max_y + y - if s.y > 0.0 { 0.0 } else { s.y }, hull.radius(hulls), THIN)
            }
            _ => {
                let radius = hull.radius(hulls);
                let r_pad = radius * PAD_SCALE + 1e-6;
                // The box, grown back along the sweep (`if s > 0 { min -= s } else
                // { max -= s }`, as selects: the signs are unpredictable).
                let min_x = x - r_pad - if s.x > 0.0 { s.x } else { 0.0 };
                let max_x = x + r_pad - if s.x > 0.0 { 0.0 } else { s.x };
                let min_y = y - r_pad - if s.y > 0.0 { s.y } else { 0.0 };
                let max_y = y + r_pad - if s.y > 0.0 { 0.0 } else { s.y };
                (min_x, max_x, min_y, max_y, radius, NOT_A_BEAM)
            }
        };
        self.hurt_spans.push((Span::of(min_x, max_x), Span::of(min_y, max_y)));
        self.hurts.push(HurtKey { bx: [min_x, min_y, max_x, max_y], x, y, radius,
            sweep_x: s.x, sweep_y: s.y, hit_types, at, is_swept: sweep.is_some(), beam });
    }

    fn run_broad_and_narrow<C: Fn(Id, Id) -> Ordering, L: Colliders<Id>>(&mut self, hulls: &HullData,
        colliders: &L, cmp: &C) {
        let n_solid = self.hits.len();
        let n_pd = self.pd_hits.len();
        self.hit_posed.clear();
        self.hit_posed.resize(n_solid, None);
        self.pd_hit_posed.clear();
        let pd_inserted = !self.pd_hurts.is_empty() && n_pd > 0;
        if pd_inserted {
            self.pd_hit_posed.resize(n_pd, None);
        }
        self.pd_inserted = pd_inserted;
        self.poses.begin_cached_call(hulls);
        sys!("  find.insert", {
            let CollisionScratch { strips, hit_spans, pd_hit_spans, .. } = self;
            let solid_blocks = n_solid.div_ceil(Strips::BLOCK_BITS);
            let pd_base = solid_blocks * Strips::BLOCK_BITS;
            let total_slots = if pd_inserted { pd_base + n_pd } else { n_solid };
            strips.reset(total_slots);
            for (slot, &(sx, sy)) in hit_spans.iter().enumerate() {
                strips.insert(slot as u32, sx, sy);
            }
            if pd_inserted {
                for (i, &(sx, sy)) in pd_hit_spans.iter().enumerate() {
                    strips.insert((pd_base + i) as u32, sx, sy);
                }
            }
        });
        sys!("  find.query", {
            self.find_overlaps();
            self.test_overlaps(hulls, colliders, cmp);
        });
    }

    #[inline]
    fn hitbox_posed(&mut self, hulls: &HullData, is_pd: bool, idx: usize, hull: &Hull) -> Posed {
        let slot = if is_pd { &mut self.pd_hit_posed[idx] } else { &mut self.hit_posed[idx] };
        if let Some(p) = *slot {
            return p;
        }
        let p = self.poses.pose_cached(hull, hulls);
        *slot = Some(p);
        p
    }

    /// The broad phase of TS `queryHurtboxAgainstHitboxes`, for every
    /// hurtbox: `overlaps` gets each pair whose boxes overlap and whose
    /// types may (`test_pair` checks them). Without unpredictable branches:
    /// which boxes overlap follows no pattern, and mispredictions were most
    /// of the query's cost.
    fn find_overlaps(&mut self) {
        let CollisionScratch {
            strips, hits, pd_hits, pd_inserted, hurts, hurt_spans,
            pd_hurts, queries, found, overlaps, ..
        } = self;
        let mut n = 0;
        let solid_blocks = hits.len().div_ceil(Strips::BLOCK_BITS);
        if solid_blocks > 0 {
            strips.query_all(0..solid_blocks, hurt_spans, found, |k, base, mut bits| {
                let h = &hurts[k as usize];
                if overlaps.len() < n + 64 {
                    overlaps.resize(2 * n + 64, (0, 0));
                }
                #[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
                let (h_min, h_max) = {
                    use core::arch::wasm32::v128_load;
                    // SAFETY: `h.bx` is `[f64; 4]` (32 contiguous bytes).
                    unsafe {
                        (
                            v128_load(h.bx.as_ptr() as *const _),
                            v128_load(h.bx.as_ptr().add(2) as *const _),
                        )
                    }
                };
                while bits != 0 {
                    let i = base + bits.trailing_zeros();
                    bits &= bits - 1;
                    overlaps[n] = (k, i);
                    #[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
                    let hit = boxes_overlap_v128(h_min, h_max, &hits[i as usize].bx);
                    #[cfg(not(all(target_arch = "wasm32", target_feature = "simd128")))]
                    let hit = boxes_overlap(&h.bx, &hits[i as usize].bx);
                    n += hit as usize;
                }
            });
        }
        // Most of the hitboxes in a fight are missiles, which most shots
        // cannot hit: only those that can look among them.
        if *pd_inserted {
            let pd_base = (solid_blocks * Strips::BLOCK_BITS) as u32;
            let pd_blocks = pd_hits.len().div_ceil(Strips::BLOCK_BITS);
            queries.clear();
            queries.extend(pd_hurts.iter().map(|&k| hurt_spans[k as usize]));
            strips.query_all(solid_blocks..solid_blocks + pd_blocks, queries, found, |qk, base, mut bits| {
                let k = pd_hurts[qk as usize];
                let h = &hurts[k as usize];
                if overlaps.len() < n + 64 {
                    overlaps.resize(2 * n + 64, (0, 0));
                }
                #[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
                let (h_min, h_max) = {
                    use core::arch::wasm32::v128_load;
                    // SAFETY: `h.bx` is `[f64; 4]` (32 contiguous bytes).
                    unsafe {
                        (
                            v128_load(h.bx.as_ptr() as *const _),
                            v128_load(h.bx.as_ptr().add(2) as *const _),
                        )
                    }
                };
                let pi_base = base - pd_base;
                while bits != 0 {
                    let pi = pi_base + bits.trailing_zeros();
                    bits &= bits - 1;
                    overlaps[n] = (k, pi | PD_HIT_BIT);
                    #[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
                    let hit = boxes_overlap_v128(h_min, h_max, &pd_hits[pi as usize].bx);
                    #[cfg(not(all(target_arch = "wasm32", target_feature = "simd128")))]
                    let hit = boxes_overlap(&h.bx, &pd_hits[pi as usize].bx);
                    n += hit as usize;
                }
            });
        }
        overlaps.truncate(n);
    }

    /// Calls `found` with every hitbox pushed for this pass (its number, place
    /// and hull's radius) whose hull may reach to within `reach` of (x, y),
    /// AROUND the torus (the pass itself does not look across the seam): solid
    /// hitboxes, and when `include_pd` is true also those only point defense
    /// hits (if one of the pass's hurtboxes was such).
    #[inline(always)]
    pub fn hits_near(&self, x: f64, y: f64, reach: f64, hit_mask: u32, include_pd: bool, mut found: impl FnMut(u32, f64, f64, f64)) {
        let solid_blocks = self.hits.len().div_ceil(Strips::BLOCK_BITS);
        let do_pd = include_pd && self.pd_inserted;
        if solid_blocks == 0 && !do_pd {
            return;
        }
        // (Every box reaches at least its hull's radius from its place.)
        let far = reach + self.max_radius;
        let turn = |v: f64| if v + far > 10000.0 { -20000.0 } else if v - far < -10000.0 { 20000.0 } else { 0.0 };
        let span = |v: f64| Span::of(v - reach, v + reach);
        let (tx, ty) = (turn(x), turn(y));
        let emit_solid = |base: u32, mut bits: u64| while bits != 0 {
            let hit = &self.hits[(base + bits.trailing_zeros()) as usize];
            bits &= bits - 1;
            if (hit.mask & hit_mask) != 0 {
                found(hit.at, hit.pos_x, hit.pos_y, hit.radius);
            }
        };
        if tx == 0.0 && ty == 0.0 {
            let (sx, sy) = (span(x), span(y));
            if solid_blocks > 0 {
                self.strips.query_one(sx, sy, 0..solid_blocks, emit_solid);
            }
            if do_pd {
                let pd_base = (solid_blocks * Strips::BLOCK_BITS) as u32;
                let pd_blocks = self.pd_hits.len().div_ceil(Strips::BLOCK_BITS);
                self.strips.query_one(sx, sy, solid_blocks..solid_blocks + pd_blocks, |base, mut bits| {
                    let pi_base = base - pd_base;
                    while bits != 0 {
                        let hit = &self.pd_hits[(pi_base + bits.trailing_zeros()) as usize];
                        bits &= bits - 1;
                        debug_assert!((hit.mask & hit_mask) != 0);
                        found(hit.at, hit.pos_x, hit.pos_y, hit.radius);
                    }
                });
            }
        } else {
            let (xs, ys) = ([span(x), span(x + tx)], [span(y), span(y + ty)]);
            if solid_blocks > 0 {
                self.strips.query(xs, ys, 0..solid_blocks, emit_solid);
            }
            if do_pd {
                let pd_base = (solid_blocks * Strips::BLOCK_BITS) as u32;
                let pd_blocks = self.pd_hits.len().div_ceil(Strips::BLOCK_BITS);
                self.strips.query(xs, ys, solid_blocks..solid_blocks + pd_blocks, |base, mut bits| {
                    let pi_base = base - pd_base;
                    while bits != 0 {
                        let hit = &self.pd_hits[(pi_base + bits.trailing_zeros()) as usize];
                        bits &= bits - 1;
                        debug_assert!((hit.mask & hit_mask) != 0);
                        found(hit.at, hit.pos_x, hit.pos_y, hit.radius);
                    }
                });
            }
        }
    }

    /// The rest of TS `queryHurtboxAgainstHitboxes`: the exact tests of the
    /// pairs whose boxes overlap.
    fn test_overlaps<C: Fn(Id, Id) -> Ordering, L: Colliders<Id>>(&mut self, hulls: &HullData,
        colliders: &L, cmp: &C) {
        let overlaps = core::mem::take(&mut self.overlaps);
        let mut last_hurt = u32::MAX;
        let mut hurt_posed: Option<Posed> = None;
        for &(k, raw_idx) in &overlaps {
            if k != last_hurt {
                last_hurt = k;
                hurt_posed = None;
            }
            self.test_pair(hulls, k as usize, raw_idx, &mut hurt_posed, colliders, cmp);
        }
        self.overlaps = overlaps;
    }

    /// One pair of `test_overlaps`; `hurt_posed` is the hurtbox's posed
    /// hull, once one of its pairs needed it.
    fn test_pair<C: Fn(Id, Id) -> Ordering, L: Colliders<Id>>(&mut self, hulls: &HullData, k: usize,
        raw_idx: u32, hurt_posed: &mut Option<Posed>, colliders: &L, cmp: &C) {
        let is_pd = (raw_idx & PD_HIT_BIT) != 0;
        let idx = (raw_idx & !PD_HIT_BIT) as usize;
        let h = &self.hurts[k];
        let e = if is_pd { &self.pd_hits[idx] } else { &self.hits[idx] };
        let hitter = h.hit_types;
        let common = hitter.mask() & e.mask;
        if common == 0 {
            return;
        }
        let hx = h.x;
        let hy = h.y;
        let hurt_r = h.radius;
        let sweep_x = h.sweep_x;
        let sweep_y = h.sweep_y;
        let at = h.at;
        let is_swept = h.is_swept;
        let beam = h.beam;
        let hit_at = e.at;
        let e_dx = e.dx;
        let e_dy = e.dy;
        let r_sum = hurt_r + e.radius;
        let r_pad = r_sum * PAD_SCALE + 1e-6;
        let r_pad_sq = r_pad * r_pad;
        let cx = hx - e.pos_x;
        let cy = hy - e.pos_y;
        if beam < THIN && !is_swept {
            // Oriented beam rectangle clearance directly from (sin, cos),
            // before reading the receiver or posing the beam polygon.
            if e.bounded {
                let bg = self.beam_geo[beam as usize];
                let ox = -cx;
                let oy = -cy;
                let u = ox * bg.cos + oy * bg.sin;
                let along = ox * bg.sin - oy * bg.cos;
                let r_eff = e.radius * PAD_SCALE + (bg.length + bg.half_w) * 1e-9 + 1e-5;
                let du = u.abs() - bg.half_w;
                let dv = if along < 0.0 { -along } else if along > bg.length { along - bg.length } else { 0.0 };
                if du > r_eff || dv > r_eff {
                    return;
                }
            }
        }
        if beam == THIN && !is_swept {
            let (x, y, r) = (e.pos_x, e.pos_y, e.radius * PAD_SCALE + 1e-6);
            let hp = *hurt_posed.get_or_insert_with(|| self.poses.pose_cached(colliders.hurt_hull(at), hulls));
            if clear_of_beam(&mut self.poses, &hp, x, y, r) {
                return;
            }
        }
        // TS tests the bounding circles of beams too. For convex hulls that
        // only saves work, but a crossed or concave one can "collide" from
        // outside its circle.
        let end_could_touch = !(cx * cx + cy * cy > r_pad_sq);
        if !end_could_touch && !is_swept {
            return;
        }
        let receiver = colliders.hit_id(hit_at);
        let initiator = colliders.hurt_id(at);
        if receiver == initiator {
            return;
        }
        if common & MASK_OTHER != 0 && common & KNOWN_MASK == 0 && !hitter.hits(colliders.vulnerable_to(hit_at)) {
            return;
        }
        if colliders.skip(at, hit_at) {
            return;
        }
        if end_could_touch {
            let hp = *hurt_posed.get_or_insert_with(|| {
                if beam < THIN {
                    let bg = &mut self.beam_geo[beam as usize];
                    *bg.posed.get_or_insert_with(|| {
                        self.poses.pose_beam_sc(colliders.hurt_hull(at), bg.width, bg.length, bg.angle, bg.sin, bg.cos)
                    })
                } else {
                    self.poses.pose_cached(colliders.hurt_hull(at), hulls)
                }
            });
            let op = self.hitbox_posed(hulls, is_pd, idx, colliders.hit_hull(hit_at));
            if collides(&mut self.poses, &hp, &op) {
                // The same two can only have been chosen the other way round:
                // an entity has one hurtbox and one hitbox.
                let both_ways = colliders.both_ways(at, hit_at);
                if both_ways {
                    if let Some(existing) = self.find_chosen(initiator, receiver) {
                        if cmp(existing.initiator, initiator) != Ordering::Greater {
                            return;
                        }
                    }
                }
                let time = if is_swept {
                    swept_hull_time(&self.poses, &mut self.swept, &hp, &op,
                        sweep_x - e_dx, sweep_y - e_dy).unwrap_or(1.0)
                } else {
                    1.0
                };
                self.set_chosen(ChosenPair { initiator, receiver, init_at: at, recv_at: hit_at, impact: None, time }, both_ways);
                return;
            }
        }
        if !is_swept {
            return;
        }
        let dx = sweep_x - e_dx;
        let dy = sweep_y - e_dy;
        if dx == 0.0 && dy == 0.0 {
            return;
        }
        let rx0 = cx - dx;
        let ry0 = cy - dy;
        let d_len_sq = dx * dx + dy * dy;
        let mut t_close = -(rx0 * dx + ry0 * dy) / d_len_sq;
        if t_close < 0.0 {
            t_close = 0.0;
        } else if t_close > 1.0 {
            t_close = 1.0;
        }
        let mx = rx0 + t_close * dx;
        let my = ry0 + t_close * dy;
        if mx * mx + my * my > r_pad_sq {
            return;
        }
        let hp = *hurt_posed.get_or_insert_with(|| self.poses.pose_cached(colliders.hurt_hull(at), hulls));
        let op = self.hitbox_posed(hulls, is_pd, idx, colliders.hit_hull(hit_at));
        let time = match swept_hull_time(&self.poses, &mut self.swept, &hp, &op, dx, dy) {
            Some(t) => t,
            None => return,
        };
        let both_ways = colliders.both_ways(at, hit_at);
        if both_ways {
            if let Some(existing) = self.find_chosen(initiator, receiver) {
                if cmp(existing.initiator, initiator) != Ordering::Greater {
                    return;
                }
            }
        }
        let back = 1.0 - time;
        self.set_chosen(ChosenPair {
            initiator, receiver, init_at: at, recv_at: hit_at, time,
            impact: Some(Vec2::new(hx - back * dx, hy - back * dy)),
        }, both_ways);
    }

    /// The Map entry for the unordered pair {a, b}.
    #[inline]
    fn find_chosen(&self, a: Id, b: Id) -> Option<&ChosenPair<Id>> {
        self.chosen.iter().find(|p| (p.initiator == a && p.receiver == b) || (p.initiator == b && p.receiver == a))
    }

    /// `chosen.set(key, pair)`: replaces in place (Map keeps the key's
    /// position) or appends (always, unless `both_ways`).
    #[inline]
    fn set_chosen(&mut self, pair: ChosenPair<Id>, both_ways: bool) {
        if !both_ways {
            self.chosen.push(pair);
            return;
        }
        let (a, b) = (pair.initiator, pair.receiver);
        if let Some(p) = self.chosen.iter_mut()
            .find(|p| (p.initiator == a && p.receiver == b) || (p.initiator == b && p.receiver == a)) {
            *p = pair;
        } else {
            self.chosen.push(pair);
        }
    }

    /// TS `finalizeChosenPairs`.
    fn finalize_indexed<C: Fn(Id, Id) -> Ordering, L: Colliders<Id>>(&mut self, colliders: &L, cmp: &C,
        out: &mut Vec<IndexedPair<Id>>) {
        if self.chosen.is_empty() {
            return;
        }
        // The comparison below as one of numbers: a time is never negative
        // or NaN (`+ 0.0` makes a -0 a 0), so its bits order as it does.
        self.order.clear();
        for (i, p) in self.chosen.iter().enumerate() {
            let (Some(a), Some(b), true) = (colliders.order_key(p.initiator), colliders.order_key(p.receiver), p.time >= 0.0)
                else { break };
            self.order.push((((p.time + 0.0).to_bits(), a, b), i as u32));
        }
        if self.order.len() == self.chosen.len() {
            self.order.sort_unstable();
            out.extend(self.order.iter().map(|&(_, i)| {
                let p = &self.chosen[i as usize];
                IndexedPair { initiator: p.initiator, init_at: p.init_at, receiver: p.receiver, recv_at: p.recv_at, impact: p.impact }
            }));
            return;
        }
        // Distinct pairs never compare equal, so an unstable sort (no
        // allocation) orders them exactly as the TS stable sort does.
        self.chosen.sort_unstable_by(|p, q| {
            if p.time != q.time {
                if p.time - q.time < 0.0 { Ordering::Less } else { Ordering::Greater }
            } else {
                cmp(p.initiator, q.initiator).then_with(|| cmp(p.receiver, q.receiver))
            }
        });
        out.extend(self.chosen.iter().map(|p| IndexedPair {
            initiator: p.initiator, init_at: p.init_at, receiver: p.receiver, recv_at: p.recv_at, impact: p.impact,
        }));
    }
}
