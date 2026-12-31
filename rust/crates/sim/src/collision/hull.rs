//! Hulls: TS `Hull` / `CompositeHull` / `MultiFrameHull` (collisions_plugin.ts)
//! and their posing (`poseHullFromMovement`, `ensurePosed`, `setFrameAndAngle`,
//! hull_narrowphase.ts `turnShapes` / `recalcEdges` / `shapeBoxes`).
//!
//! State split. In TS a hull object carries its stamped pose plus caches
//! (the active frame's rotated SAT polygons, edges, boxes, memo keys). Every
//! cache there is a pure function of (resting geometry, frame, angle,
//! position): `turnShapes` recomputes every vertex from the resting points,
//! `recalcEdges` from those, the boxes likewise, so a cached value always
//! equals a fresh computation. The Rust `Hull` is therefore just the resting
//! geometry reference + the stamped `Pose` (`Copy`, what a World component
//! holds and a snapshot copies); the posed geometry is computed on demand
//! into `PoseBuf`, per-call scratch outside the World.
//!
//! The one TS path that is NOT a pure function of the pose is an
//! out-of-range frame (MultiFrameHull warns and keeps the PREVIOUS frame,
//! so the result depends on history): it panics here.

use super::template::{box_decides_circle, AnimFrames, HullData};
use crate::components::MovementState;
use crate::math::TWO_PI;

/// What a hull is made of.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum HullShape {
    /// `MultiFrameHull.fromTemplate(template)` (hullFromAnimation): ships'
    /// hitboxes and projectiles' hurtboxes. Index into `HullData::templates`.
    Sheet { template: u32 },
    /// `new CompositeHull([new SAT.Circle(new SAT.Vector(0, 0), r)])`: a
    /// centered circle (projectile blasts, BlastHurtboxDeriver).
    Circle { r: f64 },
    /// ship_explosion_plugin.ts `makeShipExplosionHull`: a CompositeHull of
    /// one SAT.Polygon at (0, 0), the axis-aligned square of half-side
    /// `reach` with corners (-r,-r), (r,-r), (r,r), (-r,r) (combat2 stage).
    Square { reach: f64 },
    /// beam_plugin.ts `makeBeamHull`: a CompositeHull of one SAT.Polygon at
    /// (0, 0) with points (-w/2, 0), (-w/2, -length), (w/2, -length),
    /// (w/2, 0) (combat2 stage).
    Beam { width: f64, length: f64 },
}

/// The pose stamped by TS `Hull.stampPose` (`_pendingPosX` ...). A hull that
/// has never been stamped sits at (0, 0), angle 0, frame 0, which
/// `Pose::default()` reproduces (TS `wrappedPos`/`_pos` = (0, 0), angle 0).
#[derive(Clone, Copy, Debug, PartialEq, Default)]
pub struct Pose {
    pub x: f64,
    pub y: f64,
    pub rot_angle: f64,
    /// -1, 0 or 1 (from MovementState.turning; i8 for snapshot size).
    pub turn_sign: i8,
    /// The pose's animation frames (TS passes the AnimationComponent); None
    /// = no animation (frame 0, full angle).
    pub anim: Option<AnimFrames>,
}

#[derive(Clone, Copy, Debug, PartialEq)]
enum HullKind {
    Sheet { template: u32, anim: Option<AnimFrames>, turn_sign: i8 },
    Circle { r: f64, anim: Option<AnimFrames>, turn_sign: i8 },
    Square { reach: f64, anim: Option<AnimFrames>, turn_sign: i8 },
    Beam { width: f64, length: f64, turn_sign: i8 },
}

/// Compact 48-byte hull (`Option<Hull>` is also 48 bytes via `HullKind` niche,
/// down from 72 bytes): `x`/`y`/`rot_angle` (24 B) + `HullKind` (24 B).
#[derive(Clone, Copy, PartialEq)]
pub struct Hull {
    x: f64,
    y: f64,
    rot_angle: f64,
    kind: HullKind,
}

impl core::fmt::Debug for Hull {
    fn fmt(&self, f: &mut core::fmt::Formatter<'_>) -> core::fmt::Result {
        f.debug_struct("Hull")
            .field("shape", &self.shape())
            .field("pose", &self.pose())
            .finish()
    }
}

impl Hull {
    #[inline(always)]
    pub fn sheet(template: u32) -> Hull {
        Hull { x: 0.0, y: 0.0, rot_angle: 0.0, kind: HullKind::Sheet { template, anim: None, turn_sign: 0 } }
    }
    #[inline(always)]
    pub fn circle(r: f64) -> Hull {
        Hull { x: 0.0, y: 0.0, rot_angle: 0.0, kind: HullKind::Circle { r, anim: None, turn_sign: 0 } }
    }
    #[inline(always)]
    pub fn square(reach: f64) -> Hull {
        Hull { x: 0.0, y: 0.0, rot_angle: 0.0, kind: HullKind::Square { reach, anim: None, turn_sign: 0 } }
    }
    #[inline(always)]
    pub fn beam(width: f64, length: f64) -> Hull {
        Hull { x: 0.0, y: 0.0, rot_angle: 0.0, kind: HullKind::Beam { width, length, turn_sign: 0 } }
    }

    #[inline(always)]
    pub fn shape(&self) -> HullShape {
        match self.kind {
            HullKind::Sheet { template, .. } => HullShape::Sheet { template },
            HullKind::Circle { r, .. } => HullShape::Circle { r },
            HullKind::Square { reach, .. } => HullShape::Square { reach },
            HullKind::Beam { width, length, .. } => HullShape::Beam { width, length },
        }
    }

    #[inline(always)]
    pub fn pose(&self) -> Pose {
        let (turn_sign, anim) = match self.kind {
            HullKind::Sheet { anim, turn_sign, .. }
            | HullKind::Circle { anim, turn_sign, .. }
            | HullKind::Square { anim, turn_sign, .. } => (turn_sign, anim),
            HullKind::Beam { turn_sign, .. } => (turn_sign, None),
        };
        Pose { x: self.x, y: self.y, rot_angle: self.rot_angle, turn_sign, anim }
    }

    #[inline(always)]
    pub fn rot_angle(&self) -> f64 {
        self.rot_angle
    }

    /// True iff `self` is a `Sheet { template }` whose stamped pose bit-equals
    /// what `pose_hull_from_movement` stamps from `ms` and `anim`.
    #[inline(always)]
    pub(crate) fn matches_sheet_movement(&self, template: u32, ms: &MovementState, anim: Option<AnimFrames>) -> bool {
        let HullKind::Sheet { template: t, anim: a, turn_sign } = self.kind else { return false };
        let ts: i8 = if ms.turning < 0.0 { -1 } else if ms.turning > 0.0 { 1 } else { 0 };
        t == template
            && turn_sign == ts
            && a == anim
            && self.x.to_bits() == ms.position.x().to_bits()
            && self.y.to_bits() == ms.position.y().to_bits()
            && self.rot_angle.to_bits() == ms.rotation.angle.to_bits()
    }

    /// If `self` is a `Beam { width, length }` whose stamped pose bit-equals
    /// what `pose_hull_from_movement` stamps from `ms`, returns `Some((width, length))`.
    #[inline(always)]
    pub(crate) fn beam_if_matches_movement(&self, ms: &MovementState) -> Option<(f64, f64)> {
        let HullKind::Beam { width, length, turn_sign } = self.kind else { return None };
        let ts: i8 = if ms.turning < 0.0 { -1 } else if ms.turning > 0.0 { 1 } else { 0 };
        if turn_sign == ts
            && self.x.to_bits() == ms.position.x().to_bits()
            && self.y.to_bits() == ms.position.y().to_bits()
            && self.rot_angle.to_bits() == ms.rotation.angle.to_bits()
        {
            Some((width, length))
        } else {
            None
        }
    }

    /// TS `hull._cachedRadius` for the supported hulls (a template's radius,
    /// a centered circle's r; `hullRadius` runs for one below 0).
    #[inline(always)]
    pub fn radius(&self, hulls: &HullData) -> f64 {
        match self.kind {
            HullKind::Sheet { template, .. } => {
                debug_assert_eq!(hulls.templates.radii().len(), hulls.templates.len());
                hulls.templates.radii()[template as usize]
            }
            _ => self.radius_of_shape(),
        }
    }

    #[inline(never)]
    fn radius_of_shape(&self) -> f64 {
        match self.kind {
            HullKind::Sheet { .. } => unreachable!("a sheet's radius is its template's"),
            // `_cachedRadius` is r, which holds if it is `>= 0`; else hullRadius
            // makes it anew: `Math.max(0, r)`.
            HullKind::Circle { r, .. } => if r >= 0.0 { r } else { detmath::js_max(0.0, r) },
            // hullRadius: sqrt of the largest x*x + y*y over the points.
            HullKind::Square { reach, .. } => detmath::sqrt(reach * reach + reach * reach),
            HullKind::Beam { width, length, .. } => {
                let mut r2: f64 = 0.0;
                let (pts, n) = beam_points(width, length);
                for p in &pts[..n] {
                    r2 = detmath::js_max(r2, p[0] * p[0] + p[1] * p[1]);
                }
                detmath::sqrt(r2)
            }
        }
    }

    /// `getRotatedBbox()` of a hull of one polygon: the box of its points at rest (`getBoundingBox`: a corner and a size), turned (`rotateAabb`).
    pub(crate) fn turned_box(&self) -> [f64; 4] {
        let (points, n) = match self.kind {
            HullKind::Square { reach, .. } => square_points(reach),
            HullKind::Beam { width, length, .. } => beam_points(width, length),
            _ => unreachable!("one polygon"),
        };
        let least = |v: &dyn Fn(&[f64; 2]) -> f64| points[..n].iter().map(v).fold(f64::INFINITY, detmath::js_min);
        let most = |v: &dyn Fn(&[f64; 2]) -> f64| points[..n].iter().map(v).fold(f64::NEG_INFINITY, detmath::js_max);
        let (min_x, min_y) = (least(&|p| p[0]), least(&|p| p[1]));
        let (max_x, max_y) = (min_x + (most(&|p| p[0]) - min_x), min_y + (most(&|p| p[1]) - min_y));
        let (sin, cos) = detmath::sin_cos(self.rot_angle);
        let corners = [(min_x, min_y), (min_x, max_y), (max_x, min_y), (max_x, max_y)].map(|(x, y)| (cos * x - sin * y, sin * x + cos * y));
        let (xs, ys) = (corners.map(|c| c.0), corners.map(|c| c.1));
        [xs.into_iter().fold(f64::INFINITY, detmath::js_min), ys.into_iter().fold(f64::INFINITY, detmath::js_min),
            xs.into_iter().fold(f64::NEG_INFINITY, detmath::js_max), ys.into_iter().fold(f64::NEG_INFINITY, detmath::js_max)]
    }

    /// TS `hull.poseX` / `poseY` (the stamped position, posed or not).
    #[inline(always)]
    pub fn pose_x(&self) -> f64 { self.x }
    #[inline(always)]
    pub fn pose_y(&self) -> f64 { self.y }

    /// TS `Hull.stampPose`.
    #[inline(always)]
    pub fn stamp_pose(&mut self, x: f64, y: f64, rot_angle: f64, turn_sign: f64, anim: Option<AnimFrames>) {
        debug_assert!(turn_sign == -1.0 || turn_sign == 0.0 || turn_sign == 1.0);
        let ts = turn_sign as i8;
        self.x = x;
        self.y = y;
        self.rot_angle = rot_angle;
        match &mut self.kind {
            HullKind::Sheet { anim: a, turn_sign: t, .. }
            | HullKind::Circle { anim: a, turn_sign: t, .. }
            | HullKind::Square { anim: a, turn_sign: t, .. } => {
                *a = anim;
                *t = ts;
            }
            HullKind::Beam { turn_sign: t, .. } => {
                *t = ts;
            }
        }
    }
}

/// TS `poseHullFromMovement` (and so the step of UpdateHitboxHullSystem /
/// UpdateHurtboxHullSystem: `poseHullFromMovement(hull, movement, animation)`
/// with the entity's optional AnimationComponent).
#[inline]
pub fn pose_hull_from_movement(hull: &mut Hull, movement: &MovementState, anim: Option<AnimFrames>) {
    let turning = movement.turning;
    hull.stamp_pose(
        movement.position.x(),
        movement.position.y(),
        movement.rotation.angle,
        if turning < 0.0 { -1.0 } else if turning > 0.0 { 1.0 } else { 0.0 },
        anim,
    );
}

/// JS `Math.round`.
#[inline]
pub fn js_round(x: f64) -> f64 {
    if !x.is_finite() || x == 0.0 {
        return x;
    }
    let f = detmath::floor(x);
    let r = if x - f >= 0.5 { f + 1.0 } else { f };
    if r == 0.0 && x < 0.0 { -0.0 } else { r }
}

/// util/get_frame_and_angle.ts `getFrameAndAngle` (util/mod.ts `mod`).
#[inline]
pub fn get_frame_and_angle(angle: f64, frame_count: f64) -> (f64, f64) {
    let r = js_round((angle / TWO_PI) * frame_count);
    let frame = if frame_count > 0.0 && frame_count <= 65536.0 && frame_count.fract() == 0.0
        && r.abs() < frame_count
    {
        if r < 0.0 {
            r + frame_count
        } else if r == 0.0 {
            0.0
        } else {
            r
        }
    } else {
        detmath::js_rem(detmath::js_rem(r, frame_count) + frame_count, frame_count)
    };
    let partition_angle = frame * TWO_PI / frame_count;
    (frame, angle - partition_angle)
}

#[inline(always)]
fn select_frame_range(anim: Option<AnimFrames>, turn_sign: i8) -> Option<super::template::FrameRange> {
    let anim = anim?;
    if turn_sign < 0 {
        Some(anim.left().unwrap_or(anim.normal))
    } else if turn_sign > 0 {
        Some(anim.right().unwrap_or(anim.normal))
    } else {
        Some(anim.normal)
    }
}

#[inline]
fn frame_and_angle_sheet(
    template: u32,
    selected: Option<super::template::FrameRange>,
    rot_angle: f64,
    hulls: &HullData,
) -> (usize, f64) {
    let (frame, angle) = match selected {
        Some(fd) => {
            let fc = fd.length();
            let r = js_round((rot_angle / TWO_PI) * fc);
            let f = if fd.length_u16() > 0 && r.abs() < fc {
                if r < 0.0 {
                    r + fc
                } else if r == 0.0 {
                    0.0
                } else {
                    r
                }
            } else {
                detmath::js_rem(detmath::js_rem(r, fc) + fc, fc)
            };
            let partition_angle = f * TWO_PI / fc;
            (f + fd.start(), rot_angle - partition_angle)
        }
        None => (0.0, rot_angle),
    };
    let count = hulls.templates[template as usize].frames.len();
    // TS: an out-of-range frame warns and keeps the previous frame
    // (history-dependent); NaN throws in buildFrameHullFromTemplate.
    if !(frame >= 0.0 && frame < count as f64) {
        crate::fault::note(|| format!("unsupported: hull frame {} (template {} has {} frames)",
            frame, hulls.templates[template as usize].id, count));
        return (0, angle);
    }
    (frame as usize, angle)
}

/// The active frame and the angle its shapes are turned to: MultiFrameHull
/// `ensurePosed` (for a CompositeHull, frame 0 and the pose angle).
pub fn frame_and_angle(hull: &Hull, hulls: &HullData) -> (usize, f64) {
    match hull.kind {
        HullKind::Circle { .. } | HullKind::Square { .. } | HullKind::Beam { .. } => (0, hull.rot_angle),
        HullKind::Sheet { template, anim, turn_sign } => {
            frame_and_angle_sheet(template, select_frame_range(anim, turn_sign), hull.rot_angle, hulls)
        }
    }
}

/// makeBeamHull's polygon points, as SAT.Polygon keeps them (sat_points).
#[inline]
pub fn beam_points(width: f64, length: f64) -> ([[f64; 2]; 4], usize) {
    sat_points([[-width / 2.0, 0.0], [-width / 2.0, -length], [width / 2.0, -length], [width / 2.0, 0.0]])
}

/// makeShipExplosionHull's polygon points, as SAT.Polygon keeps them.
#[inline]
pub fn square_points(r: f64) -> ([[f64; 2]; 4], usize) {
    sat_points([[-r, -r], [r, -r], [r, r], [-r, r]])
}

/// The points as a SAT.js polygon keeps them (`drop_equal`): a beam without
/// width keeps 2, one without length 2, one without either 1.
pub fn sat_points(mut points: [[f64; 2]; 4]) -> ([[f64; 2]; 4], usize) {
    let n = super::template::drop_equal(&mut points);
    (points, n)
}

/// A posed shape in `PoseBuf`.
#[derive(Clone, Copy, Debug)]
pub enum ShapeKind {
    /// Vertices `calc[start..start + len]` (`normals` the same, once
    /// `PoseBuf::need_normals` made them).
    Poly { start: u32, len: u32 },
    /// A circle centered on the hull's position (offset (0, 0)).
    Circle { r: f64 },
}

#[derive(Clone, Copy, Debug)]
pub struct PosedShape {
    pub kind: ShapeKind,
    /// The shape's box about the hull's position (shapeBoxes; infinite when
    /// it may not decide).
    pub bx: [f64; 4],
    /// The polygon's `polygon_side` (0 for a circle).
    pub side: f64,
    /// Whether its normals are made.
    pub has_normals: bool,
}

/// A posed hull: TS `hull.active()` after `ensurePosed`.
#[derive(Clone, Copy, Debug)]
pub struct Posed {
    pub x: f64,
    pub y: f64,
    pub shapes_start: u32,
    pub shapes_len: u32,
}

/// Scratch holding posed geometry (its allocations are reused). `pose`
/// appends; `clear` empties it. findCollisions keeps it across calls as a
/// cache (`begin_cached_call`, `pose_cached`).
#[derive(Clone, Debug, Default)]
pub struct PoseBuf {
    pub shapes: Vec<PosedShape>,
    pub calc: Vec<[f64; 2]>,
    /// Each vertex's edge's unit normal, where a pair needed them.
    pub normals: Vec<[f64; 2]>,
    /// `pose_cached`'s direct-mapped index (empty until the first cached
    /// call).
    cache: Vec<PoseCacheSlot>,
    /// Whose templates the index is of (`Templates::id`; 0: none yet).
    cache_of: u64,
    /// The last beam's polygon at rest: beams of one wëap come in volleys.
    beam: Option<RestingBeam>,
}

/// `beam_points` of a (width, length) and whether its box decides.
#[derive(Clone, Copy, Debug)]
struct RestingBeam {
    width: f64,
    length: f64,
    points: [[f64; 2]; 4],
    n: usize,
    side: f64,
}

/// A posed sheet hull in the buffer, by its (template, frame, angle bits).
#[derive(Clone, Copy, Debug)]
struct PoseCacheSlot {
    template: u32,
    /// Selected `FrameRange::packed_key()`, or `0` for `anim == None`.
    range_key: u32,
    rot_angle: u64,
    shapes_start: u32,
    shapes_len: u32,
}

const POSE_CACHE_EMPTY: PoseCacheSlot =
    PoseCacheSlot { template: u32::MAX, range_key: 0, rot_angle: 0, shapes_start: 0, shapes_len: 0 };
const POSE_CACHE_SLOTS: usize = 1024;
/// The buffer is emptied (cache and all) at the start of a cached call once
/// it holds more vertices than this (about 0.5 MB without normals).
const POSE_CACHE_MAX_VERTICES: usize = 32768;

impl PoseBuf {
    pub fn clear(&mut self) {
        self.shapes.clear();
        self.calc.clear();
        self.normals.clear();
        for s in self.cache.iter_mut() {
            *s = POSE_CACHE_EMPTY;
        }
    }

    /// What it holds: more the longer it is used, up to `POSE_CACHE_MAX_VERTICES`.
    pub(crate) fn bytes(&self) -> usize {
        fn of<T>(v: &Vec<T>) -> usize {
            v.capacity() * size_of::<T>()
        }
        of(&self.shapes) + of(&self.calc) + of(&self.normals) + of(&self.cache)
    }

    /// Starts a findCollisions call that poses through `pose_cached`. The
    /// posed geometry of a sheet hull is a pure function of (template,
    /// selected FrameRange, rot_angle), so we key the cache BEFORE running
    /// `frame_and_angle` (skipping its divisions and rounding on every hit),
    /// relative to the hull's position. So what earlier calls posed stays
    /// valid and is reused: an
    /// unguided shot never turns, a ship holding its heading keeps its
    /// angle. Only here (never mid-call, while `Posed` handles are held) is
    /// the buffer emptied: when it has grown past its cap, and when it holds
    /// the poses of other `hulls` (another bundle was loaded, or another
    /// world stepped in this thread), whose templates have the same indices.
    pub fn begin_cached_call(&mut self, hulls: &HullData) {
        if self.cache_of != hulls.templates.id() {
            self.cache_of = hulls.templates.id();
            self.clear();
            self.cache.resize(POSE_CACHE_SLOTS, POSE_CACHE_EMPTY);
        } else if self.calc.len() > POSE_CACHE_MAX_VERTICES {
            self.clear();
        }
    }

    /// `pose`, reusing an earlier identical posing of a sheet hull (see
    /// `begin_cached_call`, which must have started the call, with the same
    /// `hulls`).
    pub fn pose_cached(&mut self, hull: &Hull, hulls: &HullData) -> Posed {
        let HullKind::Sheet { template, anim, turn_sign } = hull.kind else {
            return self.pose(hull, hulls);
        };
        debug_assert_eq!(self.cache_of, hulls.templates.id(), "poses of another bundle's hulls");
        let selected = select_frame_range(anim, turn_sign);
        let range_key = match selected {
            Some(fd) => {
                // `length == 0` produces NaN and panics in `frame_and_angle_sheet`;
                // bypass the cache so it never aliases the `anim == None` key `0`.
                if fd.length_u16() == 0 {
                    let (frame, angle) = frame_and_angle_sheet(template, selected, hull.rot_angle, hulls);
                    return self.pose_sheet(hull, hulls, template, frame, angle);
                }
                fd.packed_key()
            }
            None => 0,
        };
        let key = hull.rot_angle.to_bits();
        let h = (template as u64).wrapping_mul(0x9E37_79B9_7F4A_7C15)
            ^ (range_key as u64).wrapping_mul(0xC2B2_AE3D_27D4_EB4F)
            ^ key ^ (key >> 29);
        let slot = ((h ^ (h >> 32)) as usize) & (POSE_CACHE_SLOTS - 1);
        let s = self.cache[slot];
        if s.template == template && s.range_key == range_key && s.rot_angle == key {
            return Posed { x: hull.x, y: hull.y, shapes_start: s.shapes_start, shapes_len: s.shapes_len };
        }
        let (frame, angle) = frame_and_angle_sheet(template, selected, hull.rot_angle, hulls);
        let p = self.pose_sheet(hull, hulls, template, frame, angle);
        self.cache[slot] = PoseCacheSlot { template, range_key, rot_angle: key,
            shapes_start: p.shapes_start, shapes_len: p.shapes_len };
        p
    }

    /// `pose`'s sheet branch, with `frame_and_angle` already computed.
    fn pose_sheet(&mut self, hull: &Hull, hulls: &HullData, template: u32, frame: usize, angle: f64) -> Posed {
        let shapes_start = self.shapes.len() as u32;
        let polys = &hulls.templates[template as usize].frames[frame].polys;
        let (sin, cos) = if angle == 0.0 { (0.0, 1.0) } else { detmath::sin_cos(angle) };
        for poly in polys {
            self.push_poly(&poly.points, poly.side, angle, cos, sin);
        }
        Posed {
            x: hull.x,
            y: hull.y,
            shapes_start,
            shapes_len: self.shapes.len() as u32 - shapes_start,
        }
    }

    #[inline]
    pub fn shape(&self, p: &Posed, i: usize) -> &PosedShape {
        &self.shapes[p.shapes_start as usize + i]
    }

    /// Poses `hull`: the active frame's polygons turned to its angle
    /// (turnShapes: one sin/cos per hull; offset (0, 0) added first, as SAT
    /// does) and each shape's box (shapeBoxes with the template's boxDecides).
    pub fn pose(&mut self, hull: &Hull, hulls: &HullData) -> Posed {
        let shapes_start = self.shapes.len() as u32;
        match hull.kind {
            HullKind::Circle { r, .. } => {
                let bx = if !box_decides_circle(r) {
                    [f64::NEG_INFINITY, f64::NEG_INFINITY, f64::INFINITY, f64::INFINITY]
                } else {
                    // shapeBoxes: `ox - shape.r` with the circle's offset 0.
                    [0.0 - r, 0.0 - r, 0.0 + r, 0.0 + r]
                };
                self.shapes.push(PosedShape { kind: ShapeKind::Circle { r }, bx, side: 0.0, has_normals: false });
            }
            HullKind::Sheet { template, .. } => {
                let (frame, angle) = frame_and_angle(hull, hulls);
                return self.pose_sheet(hull, hulls, template, frame, angle);
            }
            HullKind::Square { reach, .. } => {
                let (_, angle) = frame_and_angle(hull, hulls);
                let (pts, n) = square_points(reach);
                let points = &pts[..n];
                let side = super::template::polygon_side(points);
                let (sin, cos) = if angle == 0.0 { (0.0, 1.0) } else { detmath::sin_cos(angle) };
                self.push_poly(points, side, angle, cos, sin);
            }
            HullKind::Beam { width, length, .. } => {
                let (_, angle) = frame_and_angle(hull, hulls);
                let (sin, cos) = if angle == 0.0 { (0.0, 1.0) } else { detmath::sin_cos(angle) };
                return self.pose_beam_sc(hull, width, length, angle, sin, cos);
            }
        }
        Posed {
            x: hull.x,
            y: hull.y,
            shapes_start,
            shapes_len: self.shapes.len() as u32 - shapes_start,
        }
    }

    /// Poses a `HullShape::Beam` with `(sin, cos)` of `angle` already computed.
    #[inline]
    pub fn pose_beam_sc(&mut self, hull: &Hull, width: f64, length: f64, angle: f64, sin: f64, cos: f64) -> Posed {
        let shapes_start = self.shapes.len() as u32;
        let rest = match self.beam {
            Some(b) if b.width == width && b.length == length => b,
            _ => {
                let (points, n) = beam_points(width, length);
                let side = super::template::polygon_side(&points[..n]);
                *self.beam.insert(RestingBeam { width, length, points, n, side })
            }
        };
        self.push_poly(&rest.points[..rest.n], rest.side, angle, cos, sin);
        Posed {
            x: hull.x,
            y: hull.y,
            shapes_start,
            shapes_len: self.shapes.len() as u32 - shapes_start,
        }
    }

    /// One posed polygon (turnShapes / shapeBoxes); `side`: its
    /// `polygon_side`; `cos`/`sin` of `angle` (1/0 when it is 0).
    #[inline]
    pub(crate) fn push_poly(&mut self, points: &[[f64; 2]], side: f64, angle: f64, cos: f64, sin: f64) {
        let start = self.calc.len();
        #[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
        let bx = {
            use core::arch::wasm32::*;
            let n = points.len();
            self.calc.reserve(n);
            debug_assert!(self.calc.capacity() >= start + n);
            let dst = self.calc.spare_capacity_mut().as_mut_ptr() as *mut v128;
            let zero = f64x2_splat(0.0);
            let mut min_v = f64x2_splat(f64::INFINITY);
            let mut max_v = f64x2_splat(f64::NEG_INFINITY);
            if angle != 0.0 {
                // `x * cos - y * sin` == `x * cos + y * (-sin)` bit-for-bit in IEEE-754.
                let c_s = f64x2(cos, sin);
                let ns_c = f64x2(-sin, cos);
                for (i, p) in points.iter().enumerate() {
                    // SAFETY: `p` is `[f64; 2]` (16 bytes); `dst.add(i)` is within the `n` reserved spare slots.
                    unsafe {
                        let pv = f64x2_add(v128_load(p.as_ptr() as *const v128), zero);
                        let px = i64x2_shuffle::<0, 0>(pv, pv);
                        let py = i64x2_shuffle::<1, 1>(pv, pv);
                        let v = f64x2_add(f64x2_mul(px, c_s), f64x2_mul(py, ns_c));
                        v128_store(dst.add(i), v);
                        min_v = f64x2_pmin(min_v, v);
                        max_v = f64x2_pmax(max_v, v);
                    }
                }
            } else {
                for (i, p) in points.iter().enumerate() {
                    // SAFETY: `p` is `[f64; 2]` (16 bytes); `dst.add(i)` is within the `n` reserved spare slots.
                    unsafe {
                        let v = f64x2_add(v128_load(p.as_ptr() as *const v128), zero);
                        v128_store(dst.add(i), v);
                        min_v = f64x2_pmin(min_v, v);
                        max_v = f64x2_pmax(max_v, v);
                    }
                }
            }
            // SAFETY: all `n` spare slots at `start..start + n` were initialized above.
            unsafe { self.calc.set_len(start + n); }
            let mut bx = [f64::NEG_INFINITY, f64::NEG_INFINITY, f64::INFINITY, f64::INFINITY];
            if side != 0.0 && !v128_any_true(v128_not(f64x2_le(min_v, max_v))) {
                // SAFETY: `bx` is `[f64; 4]` (32 contiguous bytes).
                unsafe {
                    v128_store(bx.as_mut_ptr() as *mut v128, min_v);
                    v128_store(bx.as_mut_ptr().add(2) as *mut v128, max_v);
                }
            }
            bx
        };
        #[cfg(not(all(target_arch = "wasm32", target_feature = "simd128")))]
        let bx = {
            // `points[i].x + offset.x` (offset (0, 0)).
            if angle != 0.0 {
                self.calc.extend(points.iter().map(|p| {
                    let (x, y) = (p[0] + 0.0, p[1] + 0.0);
                    [x * cos - y * sin, x * sin + y * cos]
                }));
            } else {
                self.calc.extend(points.iter().map(|p| [p[0] + 0.0, p[1] + 0.0]));
            }
            let mut bx = [f64::NEG_INFINITY, f64::NEG_INFINITY, f64::INFINITY, f64::INFINITY];
            if side != 0.0 {
                let (mut min, mut max) = ([f64::INFINITY; 2], [f64::NEG_INFINITY; 2]);
                for p in &self.calc[start..] {
                    for k in 0..2 {
                        min[k] = if p[k] < min[k] { p[k] } else { min[k] };
                        max[k] = if p[k] > max[k] { p[k] } else { max[k] };
                    }
                }
                if min[0] <= max[0] && min[1] <= max[1] {
                    bx = [min[0], min[1], max[0], max[1]];
                }
            }
            bx
        };
        self.shapes.push(PosedShape {
            kind: ShapeKind::Poly { start: start as u32, len: points.len() as u32 },
            bx, side, has_normals: false,
        });
    }

    /// Makes the unit normals of the posed hull's `i`th shape, a polygon
    /// (recalcEdges = SAT _recalc). Most polygons are posed only for their
    /// box, a ray or a sweep to be asked of them.
    #[inline]
    pub fn need_normals(&mut self, p: &Posed, i: usize) {
        let shape = &mut self.shapes[p.shapes_start as usize + i];
        if !shape.has_normals {
            shape.has_normals = true;
            if let ShapeKind::Poly { start, len } = shape.kind {
                self.make_normals(start as usize, len as usize);
            }
        }
    }

    #[inline(never)]
    fn make_normals(&mut self, start: usize, len: usize) {
        if self.normals.len() < self.calc.len() {
            self.normals.resize(self.calc.len(), [0.0; 2]);
        }
        let points = &self.calc[start..start + len];
        let normals = &mut self.normals[start..start + len];
        for (i, normal) in normals.iter_mut().enumerate() {
            let [nx, ny] = edge_normal(points, i);
            let length = detmath::sqrt(nx * nx + ny * ny);
            *normal = if length > 0.0 { [nx / length, ny / length] } else { [nx, ny] };
        }
    }
}

/// A polygon's `i`th edge (recalcEdges).
#[inline(always)]
pub fn edge(points: &[[f64; 2]], i: usize) -> [f64; 2] {
    let from = points[i];
    let to = points[if i + 1 < points.len() { i + 1 } else { 0 }];
    [to[0] - from[0], to[1] - from[1]]
}

/// ... and its `perp()`, not yet of length 1.
#[inline(always)]
fn edge_normal(points: &[[f64; 2]], i: usize) -> [f64; 2] {
    let [ex, ey] = edge(points, i);
    [ey, -ex]
}
