//! Ports of `nova_ecs/src/datatypes/vector.ts` (`Vector`, `Angle`; `Position`
//! is a `Vector`). Operation order is kept exactly as in the TS so results are
//! bit-identical; every transcendental goes through `detmath`.

use detmath as m;

pub const TWO_PI: f64 = 2.0 * m::PI;

#[derive(Clone, Copy, Debug, PartialEq, Default)]
pub struct Vec2 {
    pub x: f64,
    pub y: f64,
}

impl Vec2 {
    #[inline(always)]
    pub const fn new(x: f64, y: f64) -> Vec2 {
        Vec2 { x, y }
    }
    #[inline(always)]
    pub fn add(self, o: Vec2) -> Vec2 {
        Vec2::new(self.x + o.x, self.y + o.y)
    }
    #[inline(always)]
    pub fn subtract(self, o: Vec2) -> Vec2 {
        Vec2::new(self.x - o.x, self.y - o.y)
    }
    #[inline(always)]
    pub fn dot(self, o: Vec2) -> f64 {
        self.x * o.x + self.y * o.y
    }
    #[inline(always)]
    pub fn scale(self, s: f64) -> Vec2 {
        Vec2::new(self.x * s, self.y * s)
    }
    /// `x ** 2 + y ** 2` (V8 computes `x ** 2` as `x * x`).
    #[inline(always)]
    pub fn length_squared(self) -> f64 {
        self.x * self.x + self.y * self.y
    }
    #[inline(always)]
    pub fn length(self) -> f64 {
        m::sqrt(self.length_squared())
    }
    /// TS `normalize(targetLength)`: throws on a zero vector, which
    /// ends the tick; here the tick is void too (`crate::fault`).
    #[inline(always)]
    pub fn normalize(self, target_length: f64) -> Vec2 {
        let length = self.length();
        if length == 0.0 {
            crate::fault::divide_by_zero();
            return self;
        }
        let ratio = target_length / length;
        self.scale(ratio)
    }
    #[inline(always)]
    pub fn shorten_to_length(self, c: f64) -> Vec2 {
        let length = self.length();
        if length > c {
            if length == 0.0 {
                crate::fault::divide_by_zero();
                return self;
            }
            return self.scale(c / length);
        }
        self
    }
    pub fn rotate(self, radians: f64) -> Vec2 {
        let (sin, cos) = m::sin_cos(radians);
        let x = cos * self.x - sin * self.y;
        let y = sin * self.x + cos * self.y;
        Vec2::new(x, y)
    }
    /// TS `get angle()`: `new Angle(Math.atan2(this.x, -this.y))`.
    #[inline(always)]
    pub fn angle(self) -> Angle {
        Angle::new(m::atan2(self.x, -self.y))
    }
}

/// An angle kept in [-PI, PI), with the TS fast path: an in-range value is
/// returned untouched (load-bearing for bit-exactness, see vector.ts).
#[derive(Clone, Copy, Debug, PartialEq, Default)]
pub struct Angle {
    pub angle: f64,
}

impl Angle {
    #[inline(always)]
    pub fn new(angle: f64) -> Angle {
        Angle { angle: Angle::modulo(angle) }
    }
    #[inline(always)]
    fn modulo(val: f64) -> f64 {
        if val >= -m::PI && val < m::PI {
            return val;
        }
        // For |val| < 2 PI (a sum or difference of two angles) the inner `%`
        // is `val`, and the outer one takes off 2 PI or nothing: the exact
        // subtraction `js_rem` would do, without its branches.
        let s = val + TWO_PI;
        let v = if m::abs(val) < TWO_PI && s < 2.0 * TWO_PI {
            s - if s >= TWO_PI { TWO_PI } else { 0.0 }
        } else {
            m::js_rem(m::js_rem(val, TWO_PI) + TWO_PI, TWO_PI)
        };
        v - if v >= m::PI { TWO_PI } else { 0.0 }
    }
    #[inline(always)]
    pub fn add(self, other: f64) -> Angle {
        Angle::new(self.angle + other)
    }
    #[inline(always)]
    pub fn add_angle(self, other: Angle) -> Angle {
        Angle::new(self.angle + other.angle)
    }
    #[inline(always)]
    pub fn subtract_angle(self, other: Angle) -> Angle {
        Angle::new(self.angle - other.angle)
    }
    /// `distanceTo(other)` = `other.subtract(this)`.
    #[inline(always)]
    pub fn distance_to(self, other: Angle) -> Angle {
        other.subtract_angle(self)
    }
    #[inline(always)]
    pub fn unit_vector(self) -> Vec2 {
        let (sin, cos) = m::sin_cos(self.angle);
        Vec2::new(sin, -cos)
    }
}

/// How far `turn_estimate` may be off.
pub const TURN_ESTIMATE_ERROR: f64 = 0.005;

/// About `from.distance_to(to.angle()).angle`, the signed turn from a heading
/// to a direction, within `TURN_ESTIMATE_ERROR` (modulo a whole turn: near
/// +-PI the sign may differ). A third of the exact value's cost; for a
/// comparison with a threshold further away than the error it decides the
/// same. NaN (every comparison false) when either is not finite or `to` is 0.
#[inline(always)]
pub fn turn_estimate(from: Angle, to: Vec2) -> f64 {
    // atan2(to.x, -to.y) by its octant's polynomial (error < 0.0039).
    let (y, x) = (to.x, -to.y);
    let (ay, ax) = (m::abs(y), m::abs(x));
    let steep = ay > ax;
    let z = if steep { ax / ay } else { ay / ax };
    let a = z * (m::PI / 4.0 + 0.273 * (1.0 - z));
    let a = if steep { m::PI / 2.0 - a } else { a };
    let a = if x < 0.0 { m::PI - a } else { a };
    let d = a.copysign(y) - from.angle;
    let d = d - if d >= m::PI { TWO_PI } else { 0.0 };
    d + if d < -m::PI { TWO_PI } else { 0.0 }
}

/// nova_ecs datatypes/position.ts `BOUNDARY`: the system is a torus of side
/// 2 * BOUNDARY px.
const BOUNDARY: f64 = 10000.0;
const WORLD_SIZE: f64 = BOUNDARY * 2.0;

/// position.ts `mod` (mod.ts): `((a % b) + b) % b`.
#[inline(always)]
pub fn js_mod(a: f64, b: f64) -> f64 {
    m::js_rem(m::js_rem(a, b) + b, b)
}

/// position.ts `wrap`. NOT the identity for in-range values: `(n + 1e4) mod
/// 2e4 - 1e4` rounds n to the precision of numbers near 1e4. The TS applies
/// it in EVERY `new Position(...)` — including the result of `add`/
/// `subtract` on a Position (its `factory`) — so every port must too.
#[inline(always)]
pub fn wrap(n: f64) -> f64 {
    // -BOUNDARY <= n < 3 BOUNDARY (nearly every n): `js_mod(n + BOUNDARY)`
    // subtracts the size once or not at all in its inner `%`, and once in
    // its outer one, both exactly.
    if n >= -BOUNDARY && n < 3.0 * BOUNDARY {
        let a = n + BOUNDARY;
        let s = (a - if a >= WORLD_SIZE { WORLD_SIZE } else { 0.0 }) + WORLD_SIZE;
        if s < 2.0 * WORLD_SIZE {
            return (s - WORLD_SIZE) - BOUNDARY;
        }
    }
    wrap_any(n)
}

/// `wrap` as the TS writes it.
#[inline(never)]
fn wrap_any(n: f64) -> f64 {
    let wrapped = js_mod(n + BOUNDARY, WORLD_SIZE) - BOUNDARY;
    if n < -BOUNDARY {
        js_mod(wrapped + BOUNDARY, WORLD_SIZE) - BOUNDARY
    } else {
        wrapped
    }
}

/// position.ts `wrapNearestDelta`.
#[inline(always)]
pub fn wrap_nearest_delta(delta: f64) -> f64 {
    if delta > BOUNDARY {
        delta - WORLD_SIZE
    } else if delta < -BOUNDARY {
        delta + WORLD_SIZE
    } else {
        delta
    }
}

/// A TS `Position`: a Vector whose constructor wraps both coordinates. Its
/// `add`/`subtract` return Positions (wrapped) exactly like the TS
/// `factory` override; use `.v` to get the plain Vec2 when the TS has a
/// plain Vector.
#[derive(Clone, Copy, Debug, PartialEq, Default)]
pub struct Position {
    pub v: Vec2,
}

impl Position {
    /// `new Position(x, y)` (wraps).
    #[inline(always)]
    pub fn new(x: f64, y: f64) -> Position {
        Position { v: Vec2::new(wrap(x), wrap(y)) }
    }
    #[inline(always)]
    pub fn x(&self) -> f64 {
        self.v.x
    }
    #[inline(always)]
    pub fn y(&self) -> f64 {
        self.v.y
    }
    /// `position.add(other)` -> Position (wrapped).
    #[inline(always)]
    pub fn add(self, o: Vec2) -> Position {
        Position::new(self.v.x + o.x, self.v.y + o.y)
    }
    /// `position.subtract(other)` -> Position (wrapped). Note the TS result
    /// is still a Position, so e.g. `target.subtract(me).angle` wraps the
    /// difference first.
    #[inline(always)]
    pub fn subtract(self, o: Vec2) -> Position {
        Position::new(self.v.x - o.x, self.v.y - o.y)
    }
    /// position.ts `getClosestRelativeTo`.
    pub fn closest_relative_to(self, other: Position) -> Position {
        let rel = self.v.subtract(other.v);
        let x_off = if rel.x > BOUNDARY { 1.0 } else if rel.x < -BOUNDARY { -1.0 } else { 0.0 };
        let y_off = if rel.y > BOUNDARY { 1.0 } else if rel.y < -BOUNDARY { -1.0 } else { 0.0 };
        Position::new(self.v.x + x_off * (BOUNDARY * 2.0), self.v.y + y_off * (BOUNDARY * 2.0))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// TS throws "Divide by zero" as it shortens a vector of no length to one
    /// below 0: a tick that does is void.
    #[test]
    fn a_division_by_zero_is_noted() {
        Vec2::new(0.0, 0.0).shorten_to_length(5.0);
        assert_eq!(crate::fault::take(), None);
        Vec2::new(0.0, 0.0).shorten_to_length(-5.0);
        assert_eq!(crate::fault::take(), Some("Divide by zero".into()));
    }

    /// `Angle::modulo` as the TS writes it.
    fn modulo_any(val: f64) -> f64 {
        if val >= -m::PI && val < m::PI {
            return val;
        }
        let v = js_mod(val, TWO_PI);
        if v >= m::PI { v - TWO_PI } else { v }
    }

    #[test]
    fn turn_estimate_is_close() {
        let mut rng = m::Random::new(57);
        for _ in 0..500_000 {
            let to = Vec2::new((rng.next() - 0.5) * 2e4, (rng.next() - 0.5) * 2e4);
            let from = Angle::new((rng.next() - 0.5) * TWO_PI);
            let d = turn_estimate(from, to) - from.distance_to(to.angle()).angle;
            let off = m::abs(Angle::new(d).angle);
            assert!(off < TURN_ESTIMATE_ERROR, "{to:?} {from:?}: off by {off}");
        }
    }

    #[test]
    fn shorten_to_length_matches_normalize() {
        let mut rng = m::Random::new(58);
        let reference = |v: Vec2, c: f64| if v.length() > c { v.normalize(c) } else { v };
        for _ in 0..100_000 {
            let v = Vec2::new((rng.next() - 0.5) * 2e3, (rng.next() - 0.5) * 2e3);
            let c = rng.next() * 1e3;
            let got = v.shorten_to_length(c);
            let exp = reference(v, c);
            assert_eq!((got.x.to_bits(), got.y.to_bits()), (exp.x.to_bits(), exp.y.to_bits()));
        }
        for &(v, c) in &[
            (Vec2::new(0.0, 0.0), 0.0),
            (Vec2::new(-0.0, 0.0), 1.0),
            (Vec2::new(3.0, 4.0), 5.0),
            (Vec2::new(3.0, 4.0), 4.999999999999999),
            (Vec2::new(f64::NAN, 1.0), 1.0),
            (Vec2::new(1.0, 2.0), f64::NAN),
        ] {
            let got = v.shorten_to_length(c);
            let exp = reference(v, c);
            assert_eq!((got.x.to_bits(), got.y.to_bits()), (exp.x.to_bits(), exp.y.to_bits()));
        }
    }

    #[test]
    fn fast_paths_have_the_ts_bits() {
        let check = |n: f64| {
            assert_eq!(wrap(n).to_bits(), wrap_any(n).to_bits(), "wrap({n:e})");
            assert_eq!(Angle::modulo(n).to_bits(), modulo_any(n).to_bits(), "modulo({n:e})");
        };
        // Around every value a branch turns on, a few ulps to each side.
        for edge in [0.0, 5e-324, 1e-13, BOUNDARY, 2.0 * BOUNDARY, 3.0 * BOUNDARY, 4.0 * BOUNDARY, 5.0 * BOUNDARY,
            m::PI, TWO_PI, 1.5 * TWO_PI, 2.0 * TWO_PI, 3.0 * TWO_PI] {
            for d in -40i64..=40 {
                let x = f64::from_bits((edge.to_bits() as i64 + d).max(0) as u64);
                check(x);
                check(-x);
            }
        }
        let mut rng = m::Random::new(56);
        for _ in 0..200_000 {
            let u = rng.next() - 0.5;
            check(u * 30.0);
            check(u * 9.0e4);
        }
    }
}
