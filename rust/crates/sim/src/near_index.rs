//! "Which of these points may be within reach of here" for the systems that
//! ask it hundreds of times a step: the proximity fuses (ships, rocks,
//! point defense prey) and the missiles that rocks draw off course.
//!
//! In place of nova core/toroidal_grid.ts `ToroidalGrid`. Each axis of the
//! torus is cut into `COLS` columns, each with one bit per item, set in
//! every column that the item's reach touches. The items near a point are
//! the AND of its x column's bits and its y column's: two loads per 64
//! items (or 128 items via wasm32 `simd128`), no lists to build or walk and
//! no search radius per question (an item with a long reach does not make
//! every other one a candidate).
//!
//! The answer is a SUPERSET of the items whose reach the point is in, in
//! ascending order. Every caller follows it with its exact test and takes
//! the best by a total order, so neither the extra items nor their order
//! show. Pure per-call scratch, no simulation state.

const COLS: usize = 128;
const WORLD_SIZE: f64 = 20000.0;
const PER_PX: f64 = COLS as f64 / WORLD_SIZE;
/// Added to a coordinate before it is cut into columns: whole turns of the
/// torus, so that truncation is floor for every coordinate within reach of it.
const BIAS: f64 = 2.0 * WORLD_SIZE;

/// The column of a coordinate within 1.5 `WORLD_SIZE` of the middle, before it
/// is wrapped around the torus.
#[inline(always)]
fn column(v: f64) -> usize {
    debug_assert!(v.abs() <= 1.5 * WORLD_SIZE);
    // SAFETY: finite and in 0..256. (`as` would saturate and test for NaN.)
    unsafe { ((v + BIAS) * PER_PX).to_int_unchecked::<i32>() as usize }
}

#[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
mod imp {
    use core::arch::wasm32::*;
    use super::{column, COLS, WORLD_SIZE};

    const BLOCK_BITS: usize = 128;

    #[repr(C, align(16))]
    #[derive(Clone, Copy)]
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

    #[derive(Clone)]
    struct Block {
        x: [Pair; COLS],
        y: [Pair; COLS],
    }

    #[derive(Default)]
    pub struct NearIndex {
        blocks: Vec<Block>,
        n: u32,
    }

    impl NearIndex {
        pub fn clear(&mut self) {
            self.blocks.clear();
            self.n = 0;
        }

        #[inline]
        pub fn is_empty(&self) -> bool {
            self.n == 0
        }

        pub fn insert(&mut self, x: f64, y: f64, reach: f64) {
            let idx = self.n as usize;
            let b = idx / BLOCK_BITS;
            let lane = (idx >> 6) & 1;
            let bit = 1u64 << (idx & 63);
            self.n += 1;
            if b == self.blocks.len() {
                self.blocks.push(Block { x: [Pair::ZERO; COLS], y: [Pair::ZERO; COLS] });
            }
            let r = reach + 1.0;
            let block = &mut self.blocks[b];
            let placed = x.abs() <= WORLD_SIZE && y.abs() <= WORLD_SIZE
                && r >= 0.0 && r < WORLD_SIZE / 2.0 - 2.0 * WORLD_SIZE / COLS as f64;
            for (v, axis) in [(x, &mut block.x), (y, &mut block.y)] {
                if placed {
                    for c in column(v - r)..=column(v + r) {
                        axis[c % COLS].0[lane] |= bit;
                    }
                } else {
                    axis.iter_mut().for_each(|c| c.0[lane] |= bit);
                }
            }
        }

        #[inline(always)]
        pub fn near(&self, x: f64, y: f64, mut found: impl FnMut(usize)) {
            if self.n == 0 {
                return;
            }
            if !(x.abs() <= WORLD_SIZE && y.abs() <= WORLD_SIZE) {
                (0..self.n as usize).for_each(found);
                return;
            }
            let (cx, cy) = (column(x) % COLS, column(y) % COLS);
            for (b, block) in self.blocks.iter().enumerate() {
                let bits = v128_and(block.x[cx].load(), block.y[cy].load());
                if v128_any_true(bits) {
                    let base = BLOCK_BITS * b;
                    let mut lo = u64x2_extract_lane::<0>(bits);
                    while lo != 0 {
                        found(base + lo.trailing_zeros() as usize);
                        lo &= lo - 1;
                    }
                    let mut hi = u64x2_extract_lane::<1>(bits);
                    while hi != 0 {
                        found(base + 64 + hi.trailing_zeros() as usize);
                        hi &= hi - 1;
                    }
                }
            }
        }
    }
}

#[cfg(not(all(target_arch = "wasm32", target_feature = "simd128")))]
mod imp {
    use super::{column, COLS, WORLD_SIZE};

    #[derive(Clone)]
    struct Block {
        x: [u64; COLS],
        y: [u64; COLS],
    }

    #[derive(Default)]
    pub struct NearIndex {
        blocks: Vec<Block>,
        n: u32,
    }

    impl NearIndex {
        pub fn clear(&mut self) {
            self.blocks.clear();
            self.n = 0;
        }

        #[inline]
        pub fn is_empty(&self) -> bool {
            self.n == 0
        }

        /// Adds an item (they are numbered 0, 1, 2, ...) that points up to
        /// `reach` away on each axis, around the torus, must find. One at no
        /// finite place is found from everywhere (its distance is NaN, which no
        /// `distance > reach` test refuses).
        pub fn insert(&mut self, x: f64, y: f64, reach: f64) {
            let (b, bit) = (self.n as usize / 64, 1u64 << (self.n % 64));
            self.n += 1;
            if b == self.blocks.len() {
                self.blocks.push(Block { x: [0; COLS], y: [0; COLS] });
            }
            // (A px more than any rounding of the columns' edges.)
            let r = reach + 1.0;
            let block = &mut self.blocks[b];
            let placed = x.abs() <= WORLD_SIZE && y.abs() <= WORLD_SIZE
                && r >= 0.0 && r < WORLD_SIZE / 2.0 - 2.0 * WORLD_SIZE / COLS as f64;
            for (v, axis) in [(x, &mut block.x), (y, &mut block.y)] {
                if placed {
                    for c in column(v - r)..=column(v + r) {
                        axis[c % COLS] |= bit;
                    }
                } else {
                    axis.iter_mut().for_each(|c| *c |= bit);
                }
            }
        }

        /// Calls `found` with the number of every item whose reach (x, y) may be
        /// in, ascending.
        #[inline(always)]
        pub fn near(&self, x: f64, y: f64, mut found: impl FnMut(usize)) {
            if self.n == 0 {
                return;
            }
            if !(x.abs() <= WORLD_SIZE && y.abs() <= WORLD_SIZE) {
                (0..self.n as usize).for_each(found);
                return;
            }
            let (cx, cy) = (column(x) % COLS, column(y) % COLS);
            for (b, block) in self.blocks.iter().enumerate() {
                let mut bits = block.x[cx] & block.y[cy];
                while bits != 0 {
                    found(64 * b + bits.trailing_zeros() as usize);
                    bits &= bits - 1;
                }
            }
        }
    }
}

pub use imp::NearIndex;

#[cfg(test)]
mod tests {
    use super::*;
    use crate::math::wrap_nearest_delta;

    #[test]
    fn near_is_a_superset_in_order() {
        let mut rng = detmath::Random::new(7);
        for round in 0..40 {
            let mut index = NearIndex::default();
            index.insert(1.0, 1.0, 1.0);
            index.clear();
            // Spread out, or packed around the torus's corner.
            let side = if round % 2 == 0 { 20000.0 } else { 900.0 };
            let mut coordinate = |k: usize| match (k + round) % 41 {
                3 => 10000.0,
                4 => -10000.0,
                5 => f64::NAN,
                6 => f64::INFINITY,
                _ => crate::math::wrap(10000.0 + (rng.next() - 0.5) * side),
            };
            let points: Vec<[f64; 2]> = (0..300).map(|k| [coordinate(k), coordinate(7 * k + 1)]).collect();
            let reach = |k: usize| match k % 50 {
                9 => 0.0,
                10 => 12000.0,
                11 => 9600.0,
                k => k as f64 * 7.0,
            };
            for (k, p) in points.iter().enumerate() {
                index.insert(p[0], p[1], reach(k));
            }
            for q in &points {
                let mut found = Vec::new();
                index.near(q[0], q[1], |k| found.push(k));
                assert!(found.windows(2).all(|w| w[0] < w[1]) && found.iter().all(|&k| k < points.len()));
                for (k, p) in points.iter().enumerate() {
                    let (dx, dy) = (wrap_nearest_delta(p[0] - q[0]), wrap_nearest_delta(p[1] - q[1]));
                    if !(dx * dx + dy * dy > reach(k) * reach(k)) {
                        assert!(found.contains(&k), "{q:?} {p:?} {}", reach(k));
                    }
                }
            }
        }
    }
}
