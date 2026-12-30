//! Bit-exact port of `packages/nova_ecs/src/deterministic_math.ts` (the
//! fdlibm-style kernels the TypeScript simulation installs over `Math`), plus
//! the JS number helpers the simulation relies on and the seeded `Random`
//! (`nova_ecs/src/plugins/random_plugin.ts`).
//!
//! Rules: only IEEE-exact operations (+ - * / sqrt, floor, trunc, fmod) are
//! used, never the platform libm, so native x86_64 and wasm32 produce the same
//! bits as V8 running the TypeScript kernels. `differential` tests in
//! `rust/ts_harness/detmath_diff.mjs` check this against the TS module.

pub mod random;
pub use random::Random;

pub const PI: f64 = 3.141592653589793;
const PI_LO: f64 = 1.2246467991473531772e-16;

const S1: f64 = -1.66666666666666324348e-01;
const S2: f64 = 8.33333333332248946124e-03;
const S3: f64 = -1.98412698298579493134e-04;
const S4: f64 = 2.75573137070700676789e-06;
const S5: f64 = -2.50507602534068634195e-08;
const S6: f64 = 1.58969099521155010221e-10;

const C1: f64 = 4.16666666666666019037e-02;
const C2: f64 = -1.38888888888741095749e-03;
const C3: f64 = 2.48015872894767294178e-05;
const C4: f64 = -2.75573143513906633035e-07;
const C5: f64 = 2.08757232129817482790e-09;
const C6: f64 = -1.13596475577881948265e-11;

const INV_PIO2: f64 = 6.36619772367581382433e-01;
const PIO2_1: f64 = 1.57079632673412561417e+00;
const PIO2_1T: f64 = 6.07710050650619224932e-11;

/// `Math.floor` (exact; compiles to roundsd / f64.floor, never libm).
#[inline(always)]
pub fn floor(x: f64) -> f64 {
    // wasm32: the f64.floor instruction (exact). Elsewhere exactly via
    // trunc semantics (the default x86_64 target has no roundsd and would
    // call libm's floor).
    #[cfg(target_arch = "wasm32")]
    {
        x.floor()
    }
    #[cfg(not(target_arch = "wasm32"))]
    {
        let t = trunc(x);
        if t > x { t - 1.0 } else { t }
    }
}

/// `Math.round`: the nearest integer, halves toward +Infinity, -0 for
/// x in [-0.5, -0] (exact: `x - floor(x)` is exact for |x| < 2^52, and
/// beyond that x is already an integer).
#[inline]
pub fn round(x: f64) -> f64 {
    if !x.is_finite() {
        return x;
    }
    let f = floor(x);
    let r = if x - f >= 0.5 { f + 1.0 } else { f };
    if r == 0.0 && (x < 0.0 || (x == 0.0 && x.is_sign_negative())) { -0.0 } else { r }
}

/// `Math.trunc`.
#[inline(always)]
pub fn trunc(x: f64) -> f64 {
    #[cfg(target_arch = "wasm32")]
    {
        x.trunc()
    }
    #[cfg(not(target_arch = "wasm32"))]
    {
        if !x.is_finite() || x == 0.0 {
            return x;
        }
        let bits = x.to_bits();
        let exp = ((bits >> 52) & 0x7ff) as i32 - 1023;
        if exp < 0 {
            // |x| < 1: +-0 with x's sign.
            return f64::from_bits(bits & 0x8000_0000_0000_0000);
        }
        if exp >= 52 {
            return x;
        }
        let mask: u64 = (1u64 << (52 - exp)) - 1;
        f64::from_bits(bits & !mask)
    }
}

/// `Math.sqrt` (IEEE correctly rounded; `f64::sqrt` lowers to the
/// llvm.sqrt intrinsic = sqrtsd on x86_64 and f64.sqrt on wasm, never libm).
#[inline(always)]
pub fn sqrt(x: f64) -> f64 {
    x.sqrt()
}

/// `Math.abs`.
#[inline(always)]
pub fn abs(x: f64) -> f64 {
    x.abs()
}

/// JS `%` on numbers (C fmod: exact).
///
/// Fast paths, bit-identical to fmod (whose result is always exact): for
/// finite `b` and `|a| < |b|` the result is `a`; for `|b| <= |a| < 2|b|` it
/// is `a - |b|` with `a`'s sign, which is exact by Sterbenz's lemma (the
/// operands are within a factor of 2), and has `a`'s sign or is +-0 like
/// fmod (a zero difference only when `|a| = |b|`, where fmod gives +-0 with
/// `a`'s sign: handled by `copysign`). Everything else (NaN, infinities,
/// larger quotients) goes to `%` (fmod).
#[inline(always)]
pub fn js_rem(a: f64, b: f64) -> f64 {
    let (aa, ab) = (a.abs(), b.abs());
    if ab < f64::INFINITY {
        if aa < ab {
            return a;
        }
        if aa < 2.0 * ab {
            return (aa - ab).copysign(a);
        }
    }
    js_rem_slow(a, b)
}

#[cold]
#[inline(never)]
fn js_rem_slow(a: f64, b: f64) -> f64 {
    a % b
}

/// `Math.min(a, b)` with JS semantics (NaN propagates, -0 < +0).
#[inline(always)]
pub fn js_min(a: f64, b: f64) -> f64 {
    #[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
    {
        // Wasm f64x2.min / f64.min has exact JS Math.min semantics (NaN
        // propagates, -0 < +0), and LLVM folds this to a single `f64.min`.
        use core::arch::wasm32::{f64x2_extract_lane, f64x2_min, f64x2_splat};
        f64x2_extract_lane::<0>(f64x2_min(f64x2_splat(a), f64x2_splat(b)))
    }
    #[cfg(not(all(target_arch = "wasm32", target_feature = "simd128")))]
    {
        if a < b {
            a
        } else if b < a {
            b
        } else if a == b {
            if a == 0.0 && b.is_sign_negative() { b } else { a }
        } else {
            f64::NAN
        }
    }
}

/// `Math.max(a, b)` with JS semantics.
#[inline(always)]
pub fn js_max(a: f64, b: f64) -> f64 {
    #[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
    {
        // Wasm f64x2.max / f64.max has exact JS Math.max semantics (NaN
        // propagates, -0 < +0), and LLVM folds this to a single `f64.max`.
        use core::arch::wasm32::{f64x2_extract_lane, f64x2_max, f64x2_splat};
        f64x2_extract_lane::<0>(f64x2_max(f64x2_splat(a), f64x2_splat(b)))
    }
    #[cfg(not(all(target_arch = "wasm32", target_feature = "simd128")))]
    {
        if a > b {
            a
        } else if b > a {
            b
        } else if a == b {
            if a == 0.0 && a.is_sign_negative() { b } else { a }
        } else {
            f64::NAN
        }
    }
}

/// ECMAScript ToInt32 (used by `x | 0`, `x & 3`, ...).
#[inline(always)]
pub fn to_int32(x: f64) -> i32 {
    // In range: truncation toward zero is the whole conversion (exact).
    if x.abs() < 2147483648.0 {
        return x as i32;
    }
    to_int32_slow_impl(x)
}

#[cold]
#[inline(never)]
fn to_int32_slow_impl(x: f64) -> i32 {
    if !x.is_finite() || x == 0.0 {
        return 0;
    }
    let t = trunc(x);
    let m = js_rem(t, 4294967296.0);
    let m = if m < 0.0 { m + 4294967296.0 } else { m };
    (m as u64 as u32) as i32
}

/// ECMAScript ToUint32 (`x >>> 0`).
#[inline(always)]
pub fn to_uint32(x: f64) -> u32 {
    to_int32(x) as u32
}

#[inline(always)]
fn kernel_sin(x: f64) -> f64 {
    let z = x * x;
    let r = S2 + z * (S3 + z * (S4 + z * (S5 + z * S6)));
    x + (z * x) * (S1 + z * r)
}

#[inline(always)]
fn kernel_cos(x: f64) -> f64 {
    let z = x * x;
    let r = z * (C1 + z * (C2 + z * (C3 + z * (C4 + z * (C5 + z * C6)))));
    let hz = 0.5 * z;
    let w = 1.0 - hz;
    w + (((1.0 - w) - hz) + (z * r))
}

pub fn sin(x: f64) -> f64 {
    if !(x.abs() < f64::INFINITY) {
        return f64::NAN;
    }
    let n = floor(x * INV_PIO2 + 0.5);
    let r = (x - n * PIO2_1) - n * PIO2_1T;
    match to_int32(n) & 3 {
        0 => kernel_sin(r),
        1 => kernel_cos(r),
        2 => -kernel_sin(r),
        _ => -kernel_cos(r),
    }
}

pub fn cos(x: f64) -> f64 {
    if !(x.abs() < f64::INFINITY) {
        return f64::NAN;
    }
    let n = floor(x * INV_PIO2 + 0.5);
    let r = (x - n * PIO2_1) - n * PIO2_1T;
    match to_int32(n) & 3 {
        0 => kernel_cos(r),
        1 => -kernel_sin(r),
        2 => -kernel_cos(r),
        _ => kernel_sin(r),
    }
}

/// `(sin(x), cos(x))`, each with the bits of its own function above: one
/// argument reduction serves both.
#[inline]
pub fn sin_cos(x: f64) -> (f64, f64) {
    if !(x.abs() < f64::INFINITY) {
        return (f64::NAN, f64::NAN);
    }
    let n = floor(x * INV_PIO2 + 0.5);
    let r = (x - n * PIO2_1) - n * PIO2_1T;
    let (s, c) = (kernel_sin(r), kernel_cos(r));
    match to_int32(n) & 3 {
        0 => (s, c),
        1 => (c, -s),
        2 => (-s, -c),
        _ => (-c, s),
    }
}

pub fn tan(x: f64) -> f64 {
    let (s, c) = sin_cos(x);
    s / c
}

const AT: [f64; 11] = [
    3.33333333333329318027e-01, -1.99999999998764832476e-01,
    1.42857142725034663711e-01, -1.11111104054623557880e-01,
    9.09088713343650656196e-02, -7.69187620504482999495e-02,
    6.66107313738753120669e-02, -5.83357013379057348645e-02,
    4.97687799461593236017e-02, -3.65315727442169155270e-02,
    1.62858201153657823623e-02,
];
const ATAN_HI: [f64; 4] = [
    4.63647609000806093515e-01, 7.85398163397448278999e-01,
    9.82793723247329054082e-01, 1.57079632679489655800e+00,
];
const ATAN_LO: [f64; 4] = [
    2.26987774529616870924e-17, 3.06161699786838301793e-17,
    1.39033110312309984516e-17, 6.12323399573676603587e-17,
];

pub fn atan(x: f64) -> f64 {
    if x.is_nan() {
        return f64::NAN;
    }
    if !x.is_finite() {
        return if x > 0.0 { ATAN_HI[3] } else { -ATAN_HI[3] };
    }
    let negative = x < 0.0;
    let mut t = if negative { -x } else { x };
    let id: i32;
    if t < 0.4375 {
        if t < 1e-9 {
            return x;
        }
        id = -1;
    } else if t < 0.6875 {
        id = 0;
        t = (2.0 * t - 1.0) / (2.0 + t);
    } else if t < 1.1875 {
        id = 1;
        t = (t - 1.0) / (t + 1.0);
    } else if t < 2.4375 {
        id = 2;
        t = (t - 1.5) / (1.0 + 1.5 * t);
    } else {
        id = 3;
        t = -1.0 / t;
    }
    let z = t * t;
    let w = z * z;
    let s1 = z * (AT[0] + w * (AT[2] + w * (AT[4] + w * (AT[6] + w * (AT[8] + w * AT[10])))));
    let s2 = w * (AT[1] + w * (AT[3] + w * (AT[5] + w * (AT[7] + w * AT[9]))));
    let result = if id < 0 {
        t - t * (s1 + s2)
    } else {
        let i = id as usize;
        ATAN_HI[i] - ((t * (s1 + s2) - ATAN_LO[i]) - t)
    };
    if negative { -result } else { result }
}

pub fn atan2(y: f64, x: f64) -> f64 {
    if x.is_nan() || y.is_nan() {
        return f64::NAN;
    }
    if x > 0.0 {
        return atan(y / x);
    }
    if x == 0.0 {
        if y > 0.0 {
            return ATAN_HI[3];
        }
        if y < 0.0 {
            return -ATAN_HI[3];
        }
        return if x.is_sign_negative() {
            if y.is_sign_negative() { -PI } else { PI }
        } else {
            y
        };
    }
    if y == 0.0 {
        return if y.is_sign_negative() { -PI } else { PI };
    }
    if y > 0.0 {
        return PI - (atan(y / -x) - PI_LO);
    }
    -PI + (atan(-y / -x) - PI_LO)
}

pub fn asin(x: f64) -> f64 {
    if x.is_nan() || x < -1.0 || x > 1.0 {
        return f64::NAN;
    }
    atan2(x, sqrt((1.0 - x) * (1.0 + x)))
}

pub fn acos(x: f64) -> f64 {
    if x.is_nan() || x < -1.0 || x > 1.0 {
        return f64::NAN;
    }
    atan2(sqrt((1.0 - x) * (1.0 + x)), x)
}

#[inline(always)]
fn high_word(x: f64) -> u32 {
    (x.to_bits() >> 32) as u32
}

#[inline(always)]
fn set_high_word(x: f64, high: u32) -> f64 {
    f64::from_bits((x.to_bits() & 0xffff_ffff) | ((high as u64) << 32))
}

const TWO_1023: f64 = 8.98846567431158e+307;
const TWO_M1022: f64 = 2.2250738585072014e-308;

fn scalbn(mut x: f64, mut k: i32) -> f64 {
    if x == 0.0 || !x.is_finite() {
        return x;
    }
    while k > 1023 {
        x *= TWO_1023;
        k -= 1023;
        if !x.is_finite() {
            return x;
        }
    }
    while k < -1022 {
        x *= TWO_M1022;
        k += 1022;
        if x == 0.0 {
            return x;
        }
    }
    // JS: setUint32(0, (k + 1023) << 20); setUint32(4, 0).
    let hi = (((k + 1023) as i32) << 20) as u32;
    x * f64::from_bits((hi as u64) << 32)
}

const EXP_P1: f64 = 1.66666666666666019037e-01;
const EXP_P2: f64 = -2.77777777770155933842e-03;
const EXP_P3: f64 = 6.61375632143793436117e-05;
const EXP_P4: f64 = -1.65339022054652515390e-06;
const EXP_P5: f64 = 4.13813679705723846039e-08;
const LN2_HI: f64 = 6.93147180369123816490e-01;
const LN2_LO: f64 = 1.90821492927058770002e-10;
const INV_LN2: f64 = 1.44269504088896338700e+00;
const EXP_OVERFLOW: f64 = 7.09782712893383973096e+02;
const EXP_UNDERFLOW: f64 = -7.45133219101941108420e+02;

pub fn exp(mut x: f64) -> f64 {
    if x.is_nan() {
        return f64::NAN;
    }
    if x > EXP_OVERFLOW {
        return f64::INFINITY;
    }
    if x < EXP_UNDERFLOW {
        return 0.0;
    }
    let mut hi = 0.0;
    let mut lo = 0.0;
    let mut k: f64 = 0.0;
    let abs_x = if x < 0.0 { -x } else { x };
    if abs_x > 0.5 * LN2_HI {
        if abs_x < 1.5 * LN2_HI {
            k = if x < 0.0 { -1.0 } else { 1.0 };
            hi = x - k * LN2_HI;
            lo = k * LN2_LO;
        } else {
            k = trunc(INV_LN2 * x + if x < 0.0 { -0.5 } else { 0.5 });
            hi = x - k * LN2_HI;
            lo = k * LN2_LO;
        }
        x = hi - lo;
    } else if abs_x < 3.725290298461914e-09 {
        return 1.0 + x;
    }
    let t = x * x;
    let c = x - t * (EXP_P1 + t * (EXP_P2 + t * (EXP_P3 + t * (EXP_P4 + t * EXP_P5))));
    if k == 0.0 {
        return 1.0 - ((x * c) / (c - 2.0) - x);
    }
    let y = 1.0 - ((lo - (x * c) / (2.0 - c)) - hi);
    scalbn(y, k as i32)
}

const LG1: f64 = 6.666666666666735130e-01;
const LG2: f64 = 3.999999999940941908e-01;
const LG3: f64 = 2.857142874366239149e-01;
const LG4: f64 = 2.222219843214978396e-01;
const LG5: f64 = 1.818357216161805012e-01;
const LG6: f64 = 1.531383769920937332e-01;
const LG7: f64 = 1.479819860511658591e-01;

pub fn log(mut x: f64) -> f64 {
    if x.is_nan() || x < 0.0 {
        return f64::NAN;
    }
    if x == 0.0 {
        return f64::NEG_INFINITY;
    }
    if !x.is_finite() {
        return x;
    }
    let mut k: i32 = 0;
    // JS highWord returns an unsigned 32-bit value; `hx >> 20` is a signed
    // shift on ToInt32(hx), but x > 0 here so the sign bit is clear.
    let mut hx = high_word(x) as i32;
    if hx < 0x00100000 {
        k -= 54;
        x *= 18014398509481984.0;
        hx = high_word(x) as i32;
    }
    k += (hx >> 20) - 1023;
    hx &= 0x000fffff;
    let i = (hx + 0x95f64) & 0x100000;
    x = set_high_word(x, (hx | (i ^ 0x3ff00000)) as u32);
    k += i >> 20;
    let f = x - 1.0;
    let kf = k as f64;
    if f == 0.0 {
        return if k == 0 { 0.0 } else { kf * LN2_HI + kf * LN2_LO };
    }
    let s = f / (2.0 + f);
    let z = s * s;
    let w = z * z;
    let t1 = w * (LG2 + w * (LG4 + w * LG6));
    let t2 = z * (LG1 + w * (LG3 + w * (LG5 + w * LG7)));
    let r = t1 + t2;
    let hfsq = 0.5 * f * f;
    if k == 0 {
        return f - (hfsq - s * (hfsq + r));
    }
    kf * LN2_HI - ((hfsq - (s * (hfsq + r) + kf * LN2_LO)) - f)
}

fn is_integer(y: f64) -> bool {
    y.is_finite() && trunc(y) == y
}

pub fn pow(x: f64, y: f64) -> f64 {
    if y == 0.0 {
        return 1.0;
    }
    if x.is_nan() || y.is_nan() {
        return f64::NAN;
    }
    if is_integer(y) && abs(y) <= 1024.0 {
        let mut base = if y < 0.0 { 1.0 / x } else { x };
        let mut n = if y < 0.0 { -y } else { y };
        let mut result = 1.0;
        while n > 0.0 {
            if js_rem(n, 2.0) == 1.0 {
                result *= base;
            }
            base *= base;
            n = floor(n / 2.0);
        }
        return result;
    }
    if x < 0.0 {
        return f64::NAN;
    }
    if y == 0.5 {
        return sqrt(x);
    }
    if y == -0.5 {
        return 1.0 / sqrt(x);
    }
    if x == 0.0 {
        return if y > 0.0 { 0.0 } else { f64::INFINITY };
    }
    if !x.is_finite() {
        return if y > 0.0 { f64::INFINITY } else { 0.0 };
    }
    if !y.is_finite() {
        let ax = abs(x);
        if ax == 1.0 {
            return f64::NAN;
        }
        return if (ax > 1.0) == (y > 0.0) { f64::INFINITY } else { 0.0 };
    }
    exp(y * log(x))
}

/// Two-argument `Math.hypot`.
pub fn hypot(x: f64, y: f64) -> f64 {
    if x.is_infinite() || y.is_infinite() {
        return f64::INFINITY;
    }
    if x.is_nan() || y.is_nan() {
        return f64::NAN;
    }
    let ax = abs(x);
    let ay = abs(y);
    let max = if ax > ay { ax } else { ay };
    if max == 0.0 {
        return 0.0;
    }
    let sx = x / max;
    let sy = y / max;
    max * sqrt(sx * sx + sy * sy)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn to_int32_slow(x: f64) -> i32 {
        if !x.is_finite() || x == 0.0 {
            return 0;
        }
        let m = trunc(x) % 4294967296.0;
        let m = if m < 0.0 { m + 4294967296.0 } else { m };
        (m as u64 as u32) as i32
    }

    #[test]
    fn round_matches_js_math_round() {
        // (x, Math.round(x)) as V8 gives them.
        let cases: [(f64, f64); 12] = [(0.5, 1.0), (-0.5, -0.0), (2.5, 3.0), (-2.5, -2.0), (1.4999999999999998, 1.0),
            (0.49999999999999994, 0.0), (-0.4, -0.0), (4503599627370495.5, 4503599627370496.0),
            (-4503599627370495.5, -4503599627370495.0), (1e300, 1e300), (2.0000000001, 2.0),
            (-7.6, -8.0)];
        for (x, want) in cases {
            let got = round(x);
            assert_eq!(got.to_bits(), want.to_bits(), "round({x}) = {got}, want {want}");
        }
        assert!(round(f64::NAN).is_nan());
        assert_eq!(round(f64::INFINITY), f64::INFINITY);
    }

    #[test]
    fn rem_and_int32_fast_paths_match_fmod() {
        let mut r = crate::Random::new(12345);
        let specials = [0.0, -0.0, 1.0, -1.0, 2.0, 1e-300, 5e-324, f64::MAX, f64::MIN_POSITIVE,
            f64::INFINITY, f64::NEG_INFINITY, f64::NAN, 2e4, -2e4, 1e4, 4e4, 3.0e4, PI, 2.0 * PI,
            2147483647.5, 2147483648.0, -2147483648.0, -2147483648.5, 4294967296.0];
        let mut xs: Vec<f64> = specials.to_vec();
        for _ in 0..200000 {
            let scale = [1.0, 10.0, 1e4, 2e4, 4e4, 1e9, 3e9, 1e20][(r.next() * 8.0) as usize];
            let v = (r.next() - 0.5) * 2.0 * scale;
            xs.push(v);
            xs.push(f64::from_bits(v.to_bits() + 1));
        }
        let bs = [2e4, 2.0 * PI, 1.0, 3.0, 36.0, 4294967296.0, -2e4, 0.0, -0.0, f64::INFINITY,
            f64::NAN, 1e-310, f64::MAX];
        for &a in &xs {
            for &b in bs.iter().chain(xs[..30].iter()) {
                let (f, s) = (js_rem(a, b), a % b);
                assert!(f.to_bits() == s.to_bits() || (f.is_nan() && s.is_nan()), "{a} % {b}: {f} vs {s}");
            }
            assert_eq!(to_int32(a), to_int32_slow(a), "to_int32({a})");
        }
        // a within [b, 2b) and its edges, both signs
        for &b in &[2e4, 2.0 * PI, 3.0, 1e-300] {
            for k in 0..20000 {
                let a = b + (k as f64) * b / 20000.0;
                for a in [a, -a, f64::from_bits(a.to_bits() - 1), 2.0 * b, f64::from_bits((2.0 * b).to_bits() - 1)] {
                    let (f, s) = (js_rem(a, b), a % b);
                    assert_eq!(f.to_bits(), s.to_bits(), "{a} % {b}");
                    let (f, s) = (js_rem(a, -b), a % -b);
                    assert_eq!(f.to_bits(), s.to_bits(), "{a} % -{b}");
                }
            }
        }
    }

    #[test]
    fn js_min_max_edge_cases() {
        let vals = [0.0, -0.0, 1.0, -1.0, f64::INFINITY, f64::NEG_INFINITY, f64::NAN, f64::MAX, -f64::MAX];
        let ref_min = |a: f64, b: f64| {
            if a.is_nan() || b.is_nan() { return f64::NAN; }
            if a == 0.0 && b == 0.0 { return if a.is_sign_negative() { a } else { b }; }
            if a < b { a } else { b }
        };
        let ref_max = |a: f64, b: f64| {
            if a.is_nan() || b.is_nan() { return f64::NAN; }
            if a == 0.0 && b == 0.0 { return if a.is_sign_negative() { b } else { a }; }
            if a > b { a } else { b }
        };
        for &a in &vals {
            for &b in &vals {
                let (gm, em) = (js_min(a, b), ref_min(a, b));
                assert!(gm.to_bits() == em.to_bits() || (gm.is_nan() && em.is_nan()), "min({a}, {b}): {gm} vs {em}");
                let (gx, ex) = (js_max(a, b), ref_max(a, b));
                assert!(gx.to_bits() == ex.to_bits() || (gx.is_nan() && ex.is_nan()), "max({a}, {b}): {gx} vs {ex}");
            }
        }
    }

    #[test]
    fn basics() {
        assert_eq!(floor(-0.5), -1.0);
        assert_eq!(floor(2.0), 2.0);
        assert_eq!(trunc(-1.7), -1.0);
        assert_eq!(to_int32(4294967297.0), 1);
        assert_eq!(to_int32(-1.0), -1);
        assert_eq!(pow(2.0, 10.0), 1024.0);
        assert!((sin(1.0) - 0.8414709848078965).abs() < 1e-15);
        assert!((atan2(1.0, 1.0) - PI / 4.0).abs() < 1e-15);
        assert_eq!(sqrt(4.0), 2.0);
    }
}
