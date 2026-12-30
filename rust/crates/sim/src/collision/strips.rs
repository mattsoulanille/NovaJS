//! The broad phase of the collision pass: which hitboxes MAY overlap a box.
//!
//! In place of TS `CollisionSpatialGrid` (a flat spatial hash) each axis is
//! cut into strips of `STRIP` px, and each strip holds one bit per hitbox
//! whose interval on that axis reaches it. The hitboxes near a box are the
//! AND of its x strips' bits and its y strips' bits: 64 hitboxes at a time
//! natively, or 128 hitboxes at a time with wasm32 `simd128` (`v128`), no
//! lists to build or walk. Strips are numbered modulo `STRIPS`, so far apart
//! ones may share bits.
//!
//! What a query returns is a SUPERSET of the hitboxes whose boxes overlap
//! the query box, as the TS grid's is: every query is followed by the exact
//! box test (find.rs), whose answer does not depend on the order candidates
//! come in, so only the superset property matters for parity. A box that is
//! not finite, or is wider than every strip, is in all of them.

/// Strip width, px. A box at most this wide touches one strip or two.
pub const STRIP: f64 = 64.0;
const STRIPS: usize = 256;

/// An interval's strips: from `lo`, `more` further ones.
#[derive(Clone, Copy, Debug)]
pub struct Span {
    lo: u8,
    more: u8,
}

impl Span {
    const ALL: Span = Span { lo: 0, more: (STRIPS - 1) as u8 };

    /// The strips of [min, max].
    #[inline(always)]
    pub fn of(min: f64, max: f64) -> Span {
        // Adding an integer larger than any strip number here makes
        // truncation floor (no branch on the sign).
        const BIAS: f64 = 1048576.0; // 2^20
        let lo = min * (1.0 / STRIP) + BIAS;
        let hi = max * (1.0 / STRIP) + BIAS;
        // False for a NaN too.
        if (lo > 0.0) & (hi < 2.0 * BIAS) & (hi - lo < (STRIPS - 1) as f64) & (hi >= lo) {
            // SAFETY: both are finite and in 0..2^21 (just tested). (`as`
            // would saturate and test for NaN again.)
            let (lo, hi) = unsafe { (lo.to_int_unchecked::<i32>(), hi.to_int_unchecked::<i32>()) };
            Span { lo: lo as u8, more: (hi - lo) as u8 }
        } else {
            Span::ALL
        }
    }
}

#[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
mod imp {
    use core::arch::wasm32::*;
    use super::{Span, STRIPS};

    /// Hitboxes per broad-phase block (128 via wasm32 `v128`).
    pub const BLOCK_BITS: usize = 128;

    #[repr(C, align(16))]
    #[derive(Clone, Copy, Debug)]
    struct Pair([u64; 2]);

    impl Pair {
        const ZERO: Pair = Pair([0, 0]);
        #[inline(always)]
        fn load(&self) -> v128 {
            debug_assert!((self as *const Pair as usize) % 16 == 0);
            // SAFETY: `Pair` is 16-byte aligned and 16 bytes wide.
            unsafe { v128_load(self.0.as_ptr() as *const v128) }
        }
    }

    #[derive(Clone, Debug)]
    struct Block {
        x: [Pair; STRIPS],
        y: [Pair; STRIPS],
    }

    #[inline(always)]
    fn set(span: Span, axis: &mut [Pair; STRIPS], lane: usize, bit: u64) {
        axis[span.lo as usize].0[lane] |= bit;
        axis[span.lo.wrapping_add(span.more) as usize].0[lane] |= bit;
        if span.more > 1 {
            for k in 1..span.more {
                axis[span.lo.wrapping_add(k) as usize].0[lane] |= bit;
            }
        }
    }

    #[inline(always)]
    fn get(span: Span, axis: &[Pair; STRIPS]) -> v128 {
        // One or two strips (nearly every shot): without a loop.
        let mut bits = v128_or(
            axis[span.lo as usize].load(),
            axis[span.lo.wrapping_add(span.more) as usize].load(),
        );
        if span.more > 1 {
            for k in 1..span.more {
                bits = v128_or(bits, axis[span.lo.wrapping_add(k) as usize].load());
            }
        }
        bits
    }

    /// Reusable scratch for `Strips::query_all` (parallel arrays avoid 12 B
    /// alignment padding per `(u32, v128)` entry).
    #[derive(Clone, Debug, Default)]
    pub struct FoundBuf {
        k: Vec<u32>,
        bits: Vec<v128>,
    }

    /// The hitboxes, numbered as inserted. Per-call scratch.
    #[derive(Clone, Debug, Default)]
    pub struct Strips {
        blocks: Vec<Block>,
    }

    impl Strips {
        pub const BLOCK_BITS: usize = BLOCK_BITS;

        /// Forgets every hitbox and makes room for the numbers below `n`.
        pub fn reset(&mut self, n: usize) {
            self.blocks.clear();
            self.blocks.resize(
                n.div_ceil(BLOCK_BITS),
                Block { x: [Pair::ZERO; STRIPS], y: [Pair::ZERO; STRIPS] },
            );
        }

        #[inline(always)]
        pub fn insert(&mut self, i: u32, x: Span, y: Span) {
            let block = &mut self.blocks[i as usize / BLOCK_BITS];
            let lane = (i as usize >> 6) & 1;
            let bit = 1u64 << (i & 63);
            set(x, &mut block.x, lane, bit);
            set(y, &mut block.y, lane, bit);
        }

        #[inline(always)]
        fn emit(base: u32, bits: v128, found: &mut impl FnMut(u32, u64)) {
            let lo = u64x2_extract_lane::<0>(bits);
            if lo != 0 {
                found(base, lo);
            }
            let hi = u64x2_extract_lane::<1>(bits);
            if hi != 0 {
                found(base + 64, hi);
            }
        }

        /// `query_all` for one query with a single span on each axis (no torus wrap).
        #[inline(always)]
        pub fn query_one(&self, x: Span, y: Span, blocks: core::ops::Range<usize>, mut found: impl FnMut(u32, u64)) {
            for (b, block) in blocks.clone().zip(&self.blocks[blocks]) {
                let bits = v128_and(get(x, &block.x), get(y, &block.y));
                if v128_any_true(bits) {
                    Self::emit(BLOCK_BITS as u32 * b as u32, bits, &mut found);
                }
            }
        }

        /// `query_all` for one query, a box in the union of two spans on each axis.
        #[inline(always)]
        pub fn query(&self, x: [Span; 2], y: [Span; 2], blocks: core::ops::Range<usize>, mut found: impl FnMut(u32, u64)) {
            for (b, block) in blocks.clone().zip(&self.blocks[blocks]) {
                let bx = v128_or(get(x[0], &block.x), get(x[1], &block.x));
                let by = v128_or(get(y[0], &block.y), get(y[1], &block.y));
                let bits = v128_and(bx, by);
                if v128_any_true(bits) {
                    Self::emit(BLOCK_BITS as u32 * b as u32, bits, &mut found);
                }
            }
        }

        /// For every query (numbered by position) calls `found(query, base,
        /// bits)` for the hitboxes `base + b`, b a set bit of the non-zero
        /// `bits`, in the given blocks; `hits` is scratch.
        #[inline(always)]
        pub fn query_all(
            &self,
            blocks: core::ops::Range<usize>,
            queries: &[(Span, Span)],
            hits: &mut FoundBuf,
            mut found: impl FnMut(u32, u32, u64),
        ) {
            let qlen = queries.len();
            if hits.k.len() < qlen {
                hits.k.resize(qlen, 0);
                hits.bits.resize(qlen, u64x2(0, 0));
            }
            let hk = &mut hits.k[..qlen];
            let hb = &mut hits.bits[..qlen];
            for (b, block) in blocks.clone().zip(&self.blocks[blocks]) {
                // Which queries find something follows no pattern: append
                // without branching on it.
                let mut n = 0;
                for (k, &(x, y)) in queries.iter().enumerate() {
                    let bits = v128_and(get(x, &block.x), get(y, &block.y));
                    hk[n] = k as u32;
                    hb[n] = bits;
                    n += v128_any_true(bits) as usize;
                }
                let base = BLOCK_BITS as u32 * b as u32;
                for idx in 0..n {
                    let k = hk[idx];
                    let bits = hb[idx];
                    let lo = u64x2_extract_lane::<0>(bits);
                    if lo != 0 {
                        found(k, base, lo);
                    }
                    let hi = u64x2_extract_lane::<1>(bits);
                    if hi != 0 {
                        found(k, base + 64, hi);
                    }
                }
            }
        }
    }
}

#[cfg(not(all(target_arch = "wasm32", target_feature = "simd128")))]
mod imp {
    use super::{Span, STRIPS};

    /// Hitboxes per broad-phase block (64 via scalar `u64`).
    pub const BLOCK_BITS: usize = 64;

    #[inline(always)]
    fn set(span: Span, axis: &mut [u64; STRIPS], bit: u64) {
        axis[span.lo as usize] |= bit;
        axis[span.lo.wrapping_add(span.more) as usize] |= bit;
        if span.more > 1 {
            for k in 1..span.more {
                axis[span.lo.wrapping_add(k) as usize] |= bit;
            }
        }
    }

    #[inline(always)]
    fn get(span: Span, axis: &[u64; STRIPS]) -> u64 {
        // One or two strips (nearly every shot): without a loop.
        let mut bits = axis[span.lo as usize] | axis[span.lo.wrapping_add(span.more) as usize];
        if span.more > 1 {
            for k in 1..span.more {
                bits |= axis[span.lo.wrapping_add(k) as usize];
            }
        }
        bits
    }

    /// The strips of 64 hitboxes.
    #[derive(Clone, Debug)]
    struct Block {
        x: [u64; STRIPS],
        y: [u64; STRIPS],
    }

    /// Reusable scratch for `Strips::query_all`.
    #[derive(Clone, Debug, Default)]
    pub struct FoundBuf {
        entries: Vec<(u32, u64)>,
    }

    /// The hitboxes, numbered as inserted. Per-call scratch.
    #[derive(Clone, Debug, Default)]
    pub struct Strips {
        blocks: Vec<Block>,
    }

    impl Strips {
        pub const BLOCK_BITS: usize = BLOCK_BITS;

        /// Forgets every hitbox and makes room for the numbers below `n`.
        pub fn reset(&mut self, n: usize) {
            self.blocks.clear();
            self.blocks.resize(n.div_ceil(BLOCK_BITS), Block { x: [0; STRIPS], y: [0; STRIPS] });
        }

        #[inline(always)]
        pub fn insert(&mut self, i: u32, x: Span, y: Span) {
            let block = &mut self.blocks[i as usize / BLOCK_BITS];
            let bit = 1 << (i % 64);
            set(x, &mut block.x, bit);
            set(y, &mut block.y, bit);
        }

        /// `query_all` for one query with a single span on each axis (no torus wrap).
        #[inline(always)]
        pub fn query_one(&self, x: Span, y: Span, blocks: core::ops::Range<usize>, mut found: impl FnMut(u32, u64)) {
            for (b, block) in blocks.clone().zip(&self.blocks[blocks]) {
                let bits = get(x, &block.x) & get(y, &block.y);
                if bits != 0 {
                    found(BLOCK_BITS as u32 * b as u32, bits);
                }
            }
        }

        /// `query_all` for one query, a box in the union of two spans on each axis.
        #[inline(always)]
        pub fn query(&self, x: [Span; 2], y: [Span; 2], blocks: core::ops::Range<usize>, mut found: impl FnMut(u32, u64)) {
            for b in blocks {
                let block = &self.blocks[b];
                let bits = (get(x[0], &block.x) | get(x[1], &block.x)) & (get(y[0], &block.y) | get(y[1], &block.y));
                if bits != 0 {
                    found(BLOCK_BITS as u32 * b as u32, bits);
                }
            }
        }

        /// For every query (numbered by position) calls `found(query, base,
        /// bits)` for the hitboxes `base + b`, b a set bit of the non-zero
        /// `bits`, in the given blocks; `hits` is scratch.
        #[inline(always)]
        pub fn query_all(
            &self,
            blocks: core::ops::Range<usize>,
            queries: &[(Span, Span)],
            hits: &mut FoundBuf,
            mut found: impl FnMut(u32, u32, u64),
        ) {
            if hits.entries.len() < queries.len() {
                hits.entries.resize(queries.len(), (0, 0));
            }
            let hits = &mut hits.entries[..queries.len()];
            for (b, block) in blocks.clone().zip(&self.blocks[blocks]) {
                // Which queries find something follows no pattern: append
                // without branching on it.
                let mut n = 0;
                for (k, &(x, y)) in queries.iter().enumerate() {
                    let bits = get(x, &block.x) & get(y, &block.y);
                    hits[n] = (k as u32, bits);
                    n += (bits != 0) as usize;
                }
                for &(k, bits) in &hits[..n] {
                    found(k, BLOCK_BITS as u32 * b as u32, bits);
                }
            }
        }
    }
}

pub use imp::{FoundBuf, Strips};

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn finds_every_overlap() {
        let mut rng = detmath::Random::new(9);
        let mut strips = Strips::default();
        let mut scratch = FoundBuf::default();
        for round in 0..200 {
            let n = 1 + round * 3 / 2;
            let mut boxes = |n: usize, size: f64| -> Vec<[f64; 4]> {
                (0..n).map(|k| {
                    let (x, y) = ((rng.next() - 0.5) * 20000.0, (rng.next() - 0.5) * 3000.0);
                    let s = rng.next() * if k % 11 == 0 { 40.0 * size } else { size };
                    match (k + round) % 97 {
                        5 => [f64::NAN, y, f64::NAN, y],
                        6 => [f64::NEG_INFINITY, f64::NEG_INFINITY, f64::INFINITY, f64::INFINITY],
                        7 => [x * 1e6, y, x * 1e6 + 1.0, y + s],
                        8 => [x, y, x, y],
                        _ => [x, y, x + s, y + 0.7 * s],
                    }
                }).collect()
            };
            let hits = boxes(n, 300.0);
            let hurts = boxes(150, 64.0);
            strips.reset(n);
            for (i, h) in hits.iter().enumerate() {
                strips.insert(i as u32, Span::of(h[0], h[2]), Span::of(h[1], h[3]));
            }
            let queries: Vec<_> = hurts.iter().map(|h| (Span::of(h[0], h[2]), Span::of(h[1], h[3]))).collect();
            let mut got = vec![vec![false; n]; hurts.len()];
            strips.query_all(0..n.div_ceil(Strips::BLOCK_BITS), &queries, &mut scratch, |k, base, mut bits| while bits != 0 {
                got[k as usize][(base + bits.trailing_zeros()) as usize] = true;
                bits &= bits - 1;
            });
            for (k, a) in hurts.iter().enumerate() {
                for (i, b) in hits.iter().enumerate() {
                    let apart = a[0] > b[2] || a[2] < b[0] || a[1] > b[3] || a[3] < b[1];
                    assert!(apart || got[k][i], "{a:?} {b:?}");
                }
            }
        }
    }
}
