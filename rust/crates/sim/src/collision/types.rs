//! Collision type sets (TS `CollisionHitter.hitTypes`,
//! `CollisionVulnerability.vulnerableTo`: `Set<unknown>`) and the fixed-type
//! bitmasks of collisions_plugin.ts (`collisionTypeMask`, `aHitsB`).

use core::num::NonZeroU64;

pub const MASK_NORMAL: u32 = 1 << 0;
pub const MASK_PD: u32 = 1 << 1;
pub const MASK_PLANET_TYPE: u32 = 1 << 2;
pub const MASK_DEBRIS: u32 = 1 << 3;
pub const MASK_RETURN_ESCORTS: u32 = 1 << 4;
pub const MASK_OTHER: u32 = 1 << 5;
pub const KNOWN_MASK: u32 = MASK_NORMAL | MASK_PD | MASK_PLANET_TYPE | MASK_DEBRIS | MASK_RETURN_ESCORTS;

/// The five known type strings, by bit.
pub const KNOWN_TYPES: [&str; 5] = ["normal", "pointDefense", "planetType", "debris", "return_escorts"];

/// Unused bit 7 (known types occupy 0..5, custom types occupy 8..64) is kept
/// set so `TypeSet` is a `NonZeroU64` and `Option<TypeSet>` stays 8 bytes.
const SENTINEL: u64 = 1u64 << 7;

/// A set of collision types. Bits 0..5 are the known types (same bits as
/// the TS masks); any other type is interned (`TypeSet::from_names`) to a
/// bit from 8 up. Set semantics only: TS iterates `hitTypes` in `aHitsB`
/// but only to answer "any in common", so order is unobservable.
#[derive(Clone, Copy, PartialEq, Eq)]
#[repr(transparent)]
pub struct TypeSet(NonZeroU64);

impl Default for TypeSet {
    #[inline(always)]
    fn default() -> TypeSet {
        TypeSet::EMPTY
    }
}

impl core::fmt::Debug for TypeSet {
    fn fmt(&self, f: &mut core::fmt::Formatter<'_>) -> core::fmt::Result {
        f.debug_tuple("TypeSet").field(&self.bits()).finish()
    }
}

impl TypeSet {
    pub const EMPTY: TypeSet = TypeSet::from_bits(0);
    pub const NORMAL: TypeSet = TypeSet::from_bits(MASK_NORMAL as u64);
    pub const POINT_DEFENSE: TypeSet = TypeSet::from_bits(MASK_PD as u64);

    #[inline(always)]
    pub const fn from_bits(bits: u64) -> TypeSet {
        debug_assert!(bits & SENTINEL == 0);
        // SAFETY: `SENTINEL` (bit 7) is non-zero.
        TypeSet(unsafe { NonZeroU64::new_unchecked(bits | SENTINEL) })
    }

    #[inline(always)]
    pub const fn bits(self) -> u64 {
        self.0.get() & !SENTINEL
    }

    #[inline(always)]
    pub const fn union(self, other: TypeSet) -> TypeSet {
        // SAFETY: both `self.0` and `other.0` have `SENTINEL` (bit 7) set, so their OR is non-zero.
        TypeSet(unsafe { NonZeroU64::new_unchecked(self.0.get() | other.0.get()) })
    }

    /// Builds a set from type strings, interning unknown ones in `custom`
    /// (56 distinct custom types have a bit; the callers refuse any).
    pub fn from_names<S: AsRef<str>>(names: &[S], custom: &mut Vec<String>) -> TypeSet {
        let mut bits = 0u64;
        for n in names {
            let n = n.as_ref();
            if let Some(k) = KNOWN_TYPES.iter().position(|t| *t == n) {
                bits |= 1 << k;
            } else {
                let k = match custom.iter().position(|t| t == n) {
                    Some(k) => k,
                    None => { custom.push(n.to_string()); custom.len() - 1 }
                };
                bits |= 1 << (8 + k.min(55));
            }
        }
        TypeSet::from_bits(bits)
    }

    /// The names of those of `KNOWN_TYPES` in it.
    pub fn names(self) -> Vec<&'static str> {
        KNOWN_TYPES.iter().enumerate().filter(|(k, _)| self.bits() & (1 << k) != 0).map(|(_, t)| *t).collect()
    }

    #[inline(always)]
    pub fn has_point_defense(self) -> bool {
        self.0.get() & MASK_PD as u64 != 0
    }

    /// TS `collisionTypeMask(types)`.
    #[inline(always)]
    pub fn mask(self) -> u32 {
        let bits = self.bits();
        let known = (bits as u32) & KNOWN_MASK;
        if bits & !(KNOWN_MASK as u64) != 0 { known | MASK_OTHER } else { known }
    }

    /// TS `aHitsB(a, b)`: some type of `self` (hitTypes) in `b`.
    #[inline(always)]
    pub fn hits(self, b: TypeSet) -> bool {
        ((self.0.get() & b.0.get()) & !SENTINEL) != 0
    }
}
