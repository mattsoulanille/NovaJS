//! Port of novaparse flag_namespace.ts: per-plug-in namespacing of the
//! Require/Contribute flag space (physical bits may exceed 64).

use crate::space::Space;
use std::collections::{BTreeMap, BTreeSet, HashMap};

pub const BASE_NAMESPACE: &str = "nova";
pub const FIRST_PRIVATE_PHYSICAL_BIT: u32 = 64;

/// A non-negative bigint as little-endian 64-bit words.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct BigBits(pub Vec<u64>);

impl BigBits {
    pub fn set_bit(&mut self, bit: u32) {
        let w = (bit / 64) as usize;
        if self.0.len() <= w {
            self.0.resize(w + 1, 0);
        }
        self.0[w] |= 1u64 << (bit % 64);
    }
    /// bigint.toString(16)
    pub fn to_hex(&self) -> String {
        let mut words = self.0.clone();
        while words.last() == Some(&0) {
            words.pop();
        }
        if words.is_empty() {
            return "0".into();
        }
        let mut s = format!("{:x}", words.last().unwrap());
        for w in words.iter().rev().skip(1) {
            s.push_str(&format!("{:016x}", w));
        }
        s
    }
    /// bigint.toString() (decimal)
    pub fn to_dec(&self) -> String {
        let mut words: Vec<u64> = self.0.clone();
        while words.last() == Some(&0) {
            words.pop();
        }
        if words.is_empty() {
            return "0".into();
        }
        const CHUNK: u128 = 1_000_000_000_000_000_000; // 10^18
        let mut chunks: Vec<u64> = Vec::new();
        while !words.is_empty() {
            let mut rem: u128 = 0;
            for w in words.iter_mut().rev() {
                let cur = (rem << 64) | (*w as u128);
                *w = (cur / CHUNK) as u64;
                rem = cur % CHUNK;
            }
            chunks.push(rem as u64);
            while words.last() == Some(&0) {
                words.pop();
            }
        }
        let mut s = format!("{}", chunks.last().unwrap());
        for c in chunks.iter().rev().skip(1) {
            s.push_str(&format!("{:018}", c));
        }
        s
    }
    pub fn from_u64(v: u64) -> Self {
        BigBits(vec![v])
    }
}

/// flagBits: positions of the 1-bits, ascending.
pub fn flag_bits(v: u64) -> impl Iterator<Item = u32> {
    (0..64u32).filter(move |i| v >> i & 1 == 1)
}

struct FlagRef<'a> {
    writer_prefix: &'a str,
    contribute: u64,
    require: u64,
}

/// collectFlagResources, in FLAG_RESOURCE_TYPES order.
fn collect(space: &Space) -> Vec<FlagRef<'_>> {
    let mut refs = Vec::new();
    for (_, r) in space.ship.iter() {
        refs.push(FlagRef { writer_prefix: &r.meta.writer_prefix, contribute: r.r.contribute, require: r.r.require });
    }
    for (_, r) in space.outf.iter() {
        refs.push(FlagRef { writer_prefix: &r.meta.writer_prefix, contribute: r.r.contribute, require: r.r.require });
    }
    for (_, r) in space.cron.iter() {
        refs.push(FlagRef { writer_prefix: &r.meta.writer_prefix, contribute: r.r.contribute, require: r.r.require });
    }
    for (_, r) in space.misn.iter() {
        refs.push(FlagRef { writer_prefix: &r.meta.writer_prefix, contribute: 0, require: r.r.require });
    }
    for (_, r) in space.rank.iter() {
        refs.push(FlagRef { writer_prefix: &r.meta.writer_prefix, contribute: r.r.contribute, require: 0 });
    }
    for (_, r) in space.govt.iter() {
        refs.push(FlagRef { writer_prefix: &r.meta.writer_prefix, contribute: 0, require: r.r.require });
    }
    refs
}

/// scanBaseFlagSet
pub fn scan_base_flag_set(space: &Space) -> BTreeSet<u32> {
    let mut bits = BTreeSet::new();
    for f in collect(space) {
        for b in flag_bits(f.contribute | f.require) {
            bits.insert(b);
        }
    }
    bits
}

pub struct FlagMap {
    pub base_set: BTreeSet<u32>,
    physical: HashMap<String, BTreeMap<u32, u32>>,
}

impl FlagMap {
    /// physicalBit (throws, like the TS, for an unallocated pair).
    pub fn physical_bit(&self, namespace: &str, bit: u32) -> Result<u32, String> {
        if self.base_set.contains(&bit) {
            return Ok(bit);
        }
        self.physical.get(namespace).and_then(|t| t.get(&bit)).copied().ok_or_else(|| {
            format!("Flag bit {} referenced from namespace '{}' was never allocated", bit, namespace)
        })
    }
    pub fn resolve(&self, namespace: &str, raw: u64) -> Result<BigBits, String> {
        let mut out = BigBits::default();
        for b in flag_bits(raw) {
            out.set_bit(self.physical_bit(namespace, b)?);
        }
        Ok(out)
    }
}

/// buildFlagNamespaceMap
pub fn build_flag_map(space: &Space, base_set: BTreeSet<u32>, namespace_order: &[String]) -> FlagMap {
    let mut used: HashMap<String, BTreeSet<u32>> = HashMap::new();
    let mut used_order: Vec<String> = Vec::new();
    for f in collect(space) {
        if f.writer_prefix == BASE_NAMESPACE {
            continue;
        }
        for b in flag_bits(f.contribute).chain(flag_bits(f.require)) {
            if base_set.contains(&b) {
                continue;
            }
            if !used.contains_key(f.writer_prefix) {
                used_order.push(f.writer_prefix.to_string());
            }
            used.entry(f.writer_prefix.to_string()).or_default().insert(b);
        }
    }
    let mut ordered: Vec<String> = Vec::new();
    let mut seen: BTreeSet<String> = BTreeSet::new();
    seen.insert(BASE_NAMESPACE.to_string());
    for n in namespace_order {
        if seen.insert(n.clone()) {
            ordered.push(n.clone());
        }
    }
    let mut stragglers: Vec<String> = used_order.into_iter().filter(|n| !seen.contains(n)).collect();
    stragglers.sort(); // JS default sort: UTF-16 code units (== code points for BMP)
    ordered.extend(stragglers);

    let mut physical = HashMap::new();
    let mut next = FIRST_PRIVATE_PHYSICAL_BIT;
    for n in ordered {
        let Some(bits) = used.get(&n) else { continue };
        if bits.is_empty() {
            continue;
        }
        let mut table = BTreeMap::new();
        for &b in bits {
            table.insert(b, next);
            next += 1;
        }
        physical.insert(n, table);
    }
    FlagMap { base_set, physical }
}

#[cfg(test)]
mod dec_tests {
    use super::BigBits;
    #[test]
    fn to_dec() {
        assert_eq!(BigBits(vec![]).to_dec(), "0");
        assert_eq!(BigBits(vec![12345]).to_dec(), "12345");
        assert_eq!(BigBits(vec![u64::MAX]).to_dec(), "18446744073709551615");
        // 2^64 = 18446744073709551616; 2^70 + 5
        assert_eq!(BigBits(vec![0, 1]).to_dec(), "18446744073709551616");
        assert_eq!(BigBits(vec![5, 64]).to_dec(), "1180591620717411303429");
        assert_eq!(BigBits(vec![0, 0, 1]).to_dec(), "340282366920938463463374607431768211456");
    }
}
