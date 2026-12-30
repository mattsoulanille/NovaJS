//! Port of `nova_ecs/src/plugins/random_plugin.ts` `Random` (sfc32 seeded by
//! splitmix32). State is four u32s; `next()` returns the same f64 as the TS.

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Random {
    pub a: u32,
    pub b: u32,
    pub c: u32,
    pub d: u32,
}

impl Random {
    pub fn new(seed: u32) -> Random {
        let mut s = seed;
        let mut splitmix = || {
            s = s.wrapping_add(0x9e3779b9);
            let mut z = s;
            z = (z ^ (z >> 16)).wrapping_mul(0x21f0aaad);
            z = (z ^ (z >> 15)).wrapping_mul(0x735a2d97);
            z ^ (z >> 15)
        };
        let a = splitmix();
        let b = splitmix();
        let c = splitmix();
        let d = splitmix();
        let mut r = Random { a, b, c, d };
        for _ in 0..8 {
            r.next();
        }
        r
    }

    /// Uniform float in [0, 1).
    #[inline]
    pub fn next(&mut self) -> f64 {
        let t = self.a.wrapping_add(self.b);
        self.a = self.b ^ (self.b >> 9);
        self.b = self.c.wrapping_add(self.c << 3);
        self.c = (self.c << 21) | (self.c >> 11);
        self.d = self.d.wrapping_add(1);
        let result = t.wrapping_add(self.d);
        self.c = self.c.wrapping_add(result);
        result as f64 / 4294967296.0
    }

    /// Uniform integer in [0, n) (`Math.floor(next() * n)`).
    #[inline]
    pub fn below(&mut self, n: f64) -> f64 {
        crate::floor(self.next() * n)
    }

    pub fn state(&self) -> [u32; 4] {
        [self.a, self.b, self.c, self.d]
    }

    pub fn set_state(&mut self, s: [u32; 4]) {
        self.a = s[0];
        self.b = s[1];
        self.c = s[2];
        self.d = s[3];
    }
}

/// `fnv1a` from `nova_ecs/src/plugins/world_hash.ts` is what seeds a system's
/// Random (`new Random(fnv1a(systemId))`). See `sim::world` for the port.
#[cfg(test)]
mod tests {
    #[test]
    fn deterministic() {
        let mut a = super::Random::new(1);
        let mut b = super::Random::new(1);
        for _ in 0..100 {
            assert_eq!(a.next().to_bits(), b.next().to_bits());
        }
    }
}
