//! Resting hull geometry (static `Data`, never snapshotted): TS
//! `getSpriteSheetHullTemplate` + the polygon construction of
//! `buildFrameHullFromTemplate` (collisions_plugin.ts), SAT.js's
//! `Polygon.setPoints` duplicate-point removal, and hull_narrowphase.ts
//! `boxDecides`.
//!
//! The templates come in as data, the sprite sheet's `hulls` (frames of
//! convex polygons, sprite y-down coordinates) exactly as the TS
//! SpriteSheet carries them: from the bundle (`from_json`), or derived from
//! the game data files by the Rust novaparse port (`from_sheets`, via the
//! `scene_hulls` crate).

use serde_json::Value;
use std::sync::atomic::{AtomicU64, Ordering};

/// One convex polygon of a frame, after the template's reversal and y flip
/// and after SAT.js `setPoints` removed consecutive duplicate points: the
/// `points` of the TS `SAT.Polygon`.
#[derive(Clone, Debug)]
pub struct PolyTemplate {
    pub points: Vec<[f64; 2]>,
    /// `polygon_side` of the points: 0 if the polygon's box may not decide.
    pub side: f64,
}

#[derive(Clone, Debug)]
pub struct FrameTemplate {
    pub polys: Vec<PolyTemplate>,
    /// TS `frameBboxes[f]` (minX, minY, maxX, maxY). Only a non-radius
    /// broadphase reads it, which no supported hull uses; kept for fidelity.
    pub bbox: [f64; 4],
}

/// TS `SpriteSheetHullTemplate`, one per sprite sheet.
#[derive(Clone, Debug)]
pub struct HullTemplate {
    /// The sprite sheet id (e.g. "nova:1000").
    pub id: String,
    pub frames: Vec<FrameTemplate>,
    /// `Math.sqrt(max x*x + y*y)` over every template point (before SAT's
    /// duplicate removal, as in TS). A MultiFrameHull's `_cachedRadius`.
    pub radius: f64,
}

/// An animation's frame ranges (TS `animation.images.baseImage.frames`):
/// what MultiFrameHull.ensurePosed reads to pick the frame. Packed to 14 bytes
/// with a `NonZeroU8` flag niche so `Option<AnimFrames>` is also 14 bytes.
#[derive(Clone, Copy, PartialEq)]
pub struct AnimFrames {
    pub normal: FrameRange,
    left: FrameRange,
    right: FrameRange,
    /// Bit 0 = 1 (niche for `Option<AnimFrames>`); bit 1 = left present; bit 2 = right present.
    flags: core::num::NonZeroU8,
}

impl core::fmt::Debug for AnimFrames {
    fn fmt(&self, f: &mut core::fmt::Formatter<'_>) -> core::fmt::Result {
        f.debug_struct("AnimFrames")
            .field("normal", &self.normal)
            .field("left", &self.left())
            .field("right", &self.right())
            .finish()
    }
}

/// Frame indices are small non-negative integers (checked at load), held
/// as u16 to keep `Components` and every hull pose small (snapshot size);
/// `start()`/`length()` give the exact f64 the TS reads.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct FrameRange {
    start: u16,
    length: u16,
}

impl FrameRange {
    const ZERO: FrameRange = FrameRange { start: 0, length: 0 };

    /// Refuses all but integers in 0..=65535 (the f64 -> u16 -> f64 round
    /// trip is then exact).
    pub fn new(start: f64, length: f64) -> Result<FrameRange, String> {
        let exact = |v: f64| v >= 0.0 && v <= 65535.0 && v.fract() == 0.0;
        if !(exact(start) && exact(length)) {
            return Err(format!("unsupported: animation frame range {{start: {}, length: {}}} is not a pair of \
                integers in 0..=65535", start, length));
        }
        Ok(FrameRange { start: start as u16, length: length as u16 })
    }
    #[inline(always)]
    pub fn start(&self) -> f64 {
        self.start as f64
    }
    #[inline(always)]
    pub fn length(&self) -> f64 {
        self.length as f64
    }
    #[inline(always)]
    pub(crate) fn length_u16(&self) -> u16 {
        self.length
    }
    #[inline(always)]
    pub(crate) fn packed_key(&self) -> u32 {
        ((self.start as u32) << 16) | (self.length as u32)
    }
}

impl AnimFrames {
    const HAS_LEFT: u8 = 1 << 1;
    const HAS_RIGHT: u8 = 1 << 2;

    #[inline(always)]
    pub const fn new(normal: FrameRange, left: Option<FrameRange>, right: Option<FrameRange>) -> AnimFrames {
        let mut flags = 1u8;
        let l = match left {
            Some(r) => { flags |= Self::HAS_LEFT; r }
            None => FrameRange::ZERO,
        };
        let r = match right {
            Some(r) => { flags |= Self::HAS_RIGHT; r }
            None => FrameRange::ZERO,
        };
        // SAFETY: bit 0 is set, so `flags` is non-zero.
        AnimFrames { normal, left: l, right: r, flags: unsafe { core::num::NonZeroU8::new_unchecked(flags) } }
    }

    #[inline(always)]
    pub fn left(&self) -> Option<FrameRange> {
        if self.flags.get() & Self::HAS_LEFT != 0 { Some(self.left) } else { None }
    }

    #[inline(always)]
    pub fn right(&self) -> Option<FrameRange> {
        if self.flags.get() & Self::HAS_RIGHT != 0 { Some(self.right) } else { None }
    }

    /// Parses `{normal: {start, length}, left?, right?}`.
    pub fn from_json(v: &Value) -> Result<AnimFrames, String> {
        fn range(v: &Value) -> Result<Option<FrameRange>, String> {
            if v.is_null() {
                return Ok(None);
            }
            let start = v["start"].as_f64().ok_or("frames.start")?;
            let length = v["length"].as_f64().ok_or("frames.length")?;
            FrameRange::new(start, length).map(Some)
        }
        Ok(AnimFrames::new(
            range(&v["normal"])?.ok_or("frames.normal missing")?,
            range(&v["left"])?,
            range(&v["right"])?,
        ))
    }
}

/// All hull templates of a scene, by index (hulls reference them by index).
#[derive(Clone, Debug, Default)]
pub struct HullData {
    pub templates: Templates,
}

/// A bundle's templates, which nothing can change, with an identity: no two
/// sets made in this process have the same (a clone, being equal, keeps it).
/// `PoseBuf` tells by it whose poses it holds. Never simulation state.
#[derive(Clone, Debug)]
pub struct Templates {
    list: Vec<HullTemplate>,
    /// Flat per-template `_cachedRadius` (`radii[i] == list[i].radius`)
    /// so hot `Hull::radius` broadphase lookups stay inside L1D.
    radii: Vec<f64>,
    id: u64,
}

impl Templates {
    pub fn new(list: Vec<HullTemplate>) -> Templates {
        static NEXT: AtomicU64 = AtomicU64::new(1);
        Templates { radii: list.iter().map(|t| t.radius).collect(), list, id: NEXT.fetch_add(1, Ordering::Relaxed) }
    }

    #[inline(always)]
    pub fn radii(&self) -> &[f64] {
        &self.radii
    }

    /// Never 0.
    #[inline]
    pub fn id(&self) -> u64 {
        self.id
    }
}

impl Default for Templates {
    fn default() -> Templates {
        Templates::new(Vec::new())
    }
}

impl std::ops::Deref for Templates {
    type Target = [HullTemplate];
    #[inline(always)]
    fn deref(&self) -> &[HullTemplate] {
        &self.list
    }
}

impl HullData {
    pub fn new(templates: Vec<HullTemplate>) -> HullData {
        HullData { templates: Templates::new(templates) }
    }

    pub fn template_index(&self, sprite_sheet_id: &str) -> Option<u32> {
        self.templates.iter().position(|t| t.id == sprite_sheet_id).map(|i| i as u32)
    }

    /// Whether every heading an animation can show has a frame in sprite sheet
    /// `template`'s hulls (`hull::frame_and_angle_sheet` picks one of a
    /// range's; without an animation, frame 0). TS keeps the hull's last
    /// frame where there is none, and throws for a range of no frames.
    pub fn check_frames(&self, template: u32, anim: Option<AnimFrames>) -> Result<(), String> {
        let t = &self.templates[template as usize];
        let one = FrameRange { start: 0, length: 1 };
        let ranges = anim.map_or([Some(one), None, None], |a| [Some(a.normal), a.left(), a.right()]);
        for r in ranges.into_iter().flatten() {
            if r.length == 0 || r.start as usize + r.length as usize > t.frames.len() {
                return Err(format!("unsupported: animation frames {} to {} of sprite sheet {}, which has hulls for {}",
                    r.start, r.start as usize + r.length as usize, t.id, t.frames.len()));
            }
        }
        Ok(())
    }

    /// Templates from raw hulls (sprite sheet id, frames of polygons of
    /// [x, y]), indexed in the order given: the Rust-derived hull path
    /// (`scene_hulls`), which passes them in `from_json`'s key order.
    pub fn from_sheets(sheets: &[(String, Vec<Vec<Vec<[f64; 2]>>>)]) -> HullData {
        HullData::new(sheets.iter().map(|(id, raw)| build_template(id, raw)).collect())
    }

    /// Parses `{ "<spriteSheetId>": hulls, ... }` (the bundle's
    /// `hulls.spriteSheets` section; hulls = frames of polygons of [x, y]).
    /// Templates are indexed in the object's key order.
    pub fn from_json(v: &Value) -> Result<HullData, String> {
        if v.is_null() {
            return Ok(HullData::default());
        }
        let mut out = Vec::new();
        let obj = v.as_object().ok_or("hulls: expected an object")?;
        for (id, frames) in obj {
            let frames = frames.as_array().ok_or("hulls: frames")?;
            let mut raw: Vec<Vec<Vec<[f64; 2]>>> = Vec::with_capacity(frames.len());
            for frame in frames {
                let mut polys = Vec::new();
                for poly in frame.as_array().ok_or("hulls: polygons")? {
                    let mut pts = Vec::new();
                    for p in poly.as_array().ok_or("hulls: points")? {
                        let x = p[0].as_f64().ok_or("hulls: x")?;
                        let y = p[1].as_f64().ok_or("hulls: y")?;
                        pts.push([x, y]);
                    }
                    polys.push(pts);
                }
                raw.push(polys);
            }
            out.push(build_template(id, &raw));
        }
        Ok(HullData::new(out))
    }
}

/// TS `getSpriteSheetHullTemplate` + the SAT.Polygon construction
/// `buildFrameHullFromTemplate` does on demand (pure, so done up front).
pub fn build_template(id: &str, hulls: &[Vec<Vec<[f64; 2]>>]) -> HullTemplate {
    let mut frames = Vec::with_capacity(hulls.len());
    let mut radius_squared = 0.0f64;
    for frame in hulls {
        let mut polys = Vec::with_capacity(frame.len());
        let mut min_x = f64::INFINITY;
        let mut min_y = f64::INFINITY;
        let mut max_x = f64::NEG_INFINITY;
        let mut max_y = f64::NEG_INFINITY;
        for convex in frame {
            let n = convex.len();
            let mut pts: Vec<[f64; 2]> = Vec::with_capacity(n);
            for i in 0..n {
                let src = convex[n - 1 - i];
                let x = src[0];
                let y = -src[1];
                pts.push([x, y]);
                if x < min_x { min_x = x; }
                if x > max_x { max_x = x; }
                if y < min_y { min_y = y; }
                if y > max_y { max_y = y; }
                let d2 = x * x + y * y;
                if d2 > radius_squared { radius_squared = d2; }
            }
            let points = sat_dedupe(pts);
            let side = polygon_side(&points);
            polys.push(PolyTemplate { points, side });
        }
        let bbox = if !frame.is_empty() { [min_x, min_y, max_x, max_y] } else { [0.0, 0.0, 0.0, 0.0] };
        frames.push(FrameTemplate { polys, bbox });
    }
    HullTemplate { id: id.to_string(), frames, radius: detmath::sqrt(radius_squared) }
}

/// `drop_equal` of a polygon of any number of points.
pub fn sat_dedupe(mut points: Vec<[f64; 2]>) -> Vec<[f64; 2]> {
    let n = drop_equal(&mut points);
    points.truncate(n);
    points
}

/// SAT.js `Polygon.prototype.setPoints` (new polygon), for sprite hulls and
/// beams alike: takes out a point equal to the next one (the last compares
/// with the first), and looks at the same place again after each. The points
/// left are the first ones; how many. The very last is its own next, the SAME
/// object in JS (`p1 !== p2`), and stays: a beam without length and width is
/// a polygon of one point, which touches things.
#[inline]
pub(super) fn drop_equal(points: &mut [[f64; 2]]) -> usize {
    let mut n = points.len();
    let mut i = 0;
    while i < n {
        let next = points[if i + 1 < n { i + 1 } else { 0 }];
        if n > 1 && points[i][0] == next[0] && points[i][1] == next[1] {
            points.copy_within(i + 1..n, i);
            n -= 1;
        } else {
            i += 1;
        }
    }
    n
}

/// JS `Math.sign` for a finite non-zero number (the only case boxDecides
/// calls it with).
#[inline]
fn js_sign(x: f64) -> f64 {
    if x > 0.0 { 1.0 } else if x < 0.0 { -1.0 } else { x }
}

const MIN_CORNER: f64 = 0.01;

/// hull_narrowphase.ts `boxDecides` for a polygon (its `points`).
pub fn box_decides_polygon(points: &[[f64; 2]]) -> bool {
    polygon_side(points) != 0.0
}

/// `boxDecides` with what it finds out: 0 if the box may not decide; else the
/// polygon is convex, and this is the sign of its points' distances along
/// the normals `recalcEdges` gives it (1: they point inwards, -1: outwards).
pub fn polygon_side(points: &[[f64; 2]]) -> f64 {
    let mut corners: Vec<[f64; 2]> = Vec::with_capacity(points.len());
    for &point in points {
        match corners.last() {
            Some(last) if last[0] == point[0] && last[1] == point[1] => {}
            _ => corners.push(point),
        }
    }
    while corners.len() > 1
        && corners[0][0] == corners[corners.len() - 1][0]
        && corners[0][1] == corners[corners.len() - 1][1]
    {
        corners.pop();
    }
    let n = corners.len();
    if n < 3 {
        return 0.0;
    }
    let mut side = 0.0f64;
    for i in 0..n {
        let a = corners[i];
        let b = corners[(i + 1) % n];
        let c = corners[(i + 2) % n];
        let ex = b[0] - a[0];
        let ey = b[1] - a[1];
        let length = detmath::sqrt(ex * ex + ey * ey);
        for p in &corners {
            let distance = ((p[0] - a[0]) * ey - (p[1] - a[1]) * ex) / length;
            if distance.abs() <= 1e-9 {
                continue;
            }
            if !distance.is_finite() || (side != 0.0 && side != js_sign(distance)) {
                return 0.0;
            }
            side = js_sign(distance);
        }
        let fx = c[0] - b[0];
        let fy = c[1] - b[1];
        let next = detmath::sqrt(fx * fx + fy * fy);
        if ex * fx + ey * fy < 0.0 && (ex * fy - ey * fx).abs() < MIN_CORNER * length * next {
            return 0.0;
        }
    }
    side
}

/// hull_narrowphase.ts `boxDecides` for a circle.
#[inline]
pub fn box_decides_circle(r: f64) -> bool {
    r > 0.1
}
