//! Port of novaparse ncb_namespace.ts: per-plug-in control-bit namespacing,
//! applied in place to every NCB expression field (and dësc text) before
//! any record is parsed.

use crate::space::Space;
use std::collections::{BTreeMap, BTreeSet, HashMap};

pub const MAX_CONTROL_BIT: u64 = 9999;
pub const FIRST_PRIVATE_PHYSICAL_CONTROL_BIT: u64 = 20000;
pub const BASE_NAMESPACE: &str = "nova";

#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Kind {
    Test,
    Set,
    Desc,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Span {
    pub start: usize,
    pub end: usize,
    pub bit: u64,
}

/// JS `\s` (WhiteSpace + LineTerminator).
pub(crate) fn is_js_space(c: char) -> bool {
    matches!(
        c,
        '\t' | '\n' | '\u{b}' | '\u{c}' | '\r' | ' ' | '\u{a0}' | '\u{1680}' | '\u{2000}'
            ..='\u{200a}' | '\u{2028}' | '\u{2029}' | '\u{202f}' | '\u{205f}' | '\u{3000}' | '\u{feff}'
    )
}

fn digits_value(d: &[char]) -> u64 {
    // parseInt(digits, 10); anything past MAX_CONTROL_BIT is only ever
    // compared against it, so saturating is exact for every use.
    let mut v: u64 = 0;
    for c in d {
        v = v.saturating_mul(10).saturating_add(*c as u64 - '0' as u64);
    }
    v
}

fn digit_run(s: &[char], i: usize) -> usize {
    let mut j = i;
    while j < s.len() && s[j].is_ascii_digit() {
        j += 1;
    }
    j
}

/// One sticky regex step: Some((end, letter, digits_span)) or None.
/// `letter`: None = group did not participate; Some('\0') = matched empty.
type Tok = (usize, Option<char>, Option<(usize, usize)>);

/// TEST_TOKEN = /\s+|[()!&|\[\]=<>]|([bope]?)(\d+)|g/giy
fn test_token(s: &[char], i: usize) -> Option<Tok> {
    let c = s[i];
    if is_js_space(c) {
        let mut j = i;
        while j < s.len() && is_js_space(s[j]) {
            j += 1;
        }
        return Some((j, None, None));
    }
    if "()!&|[]=<>".contains(c) {
        return Some((i + 1, None, None));
    }
    let lc = c.to_ascii_lowercase();
    if "bope".contains(lc) && i + 1 < s.len() && s[i + 1].is_ascii_digit() {
        let j = digit_run(s, i + 1);
        return Some((j, Some(c), Some((i + 1, j))));
    }
    if c.is_ascii_digit() {
        let j = digit_run(s, i);
        return Some((j, Some('\0'), Some((i, j))));
    }
    if lc == 'g' {
        return Some((i + 1, None, None));
    }
    None
}

/// SET_TOKEN = /\s+|([!^]?)b(\d+)|([afsgdmncehklpyuqtx])(\d+)|r\(|\)|[&|]/giy
/// Returns the b-term's digit span as the third element.
fn set_token(s: &[char], i: usize) -> Option<Tok> {
    let c = s[i];
    let at = |k: usize| s.get(k).copied();
    if is_js_space(c) {
        let mut j = i;
        while j < s.len() && is_js_space(s[j]) {
            j += 1;
        }
        return Some((j, None, None));
    }
    let is_b = |k: usize| matches!(at(k), Some('b') | Some('B'));
    let is_d = |k: usize| at(k).map(|c| c.is_ascii_digit()).unwrap_or(false);
    if (c == '!' || c == '^') && is_b(i + 1) && is_d(i + 2) {
        let j = digit_run(s, i + 2);
        return Some((j, None, Some((i + 2, j))));
    }
    if is_b(i) && is_d(i + 1) {
        let j = digit_run(s, i + 1);
        return Some((j, None, Some((i + 1, j))));
    }
    if "afsgdmncehklpyuqtx".contains(c.to_ascii_lowercase()) && is_d(i + 1) {
        let j = digit_run(s, i + 1);
        return Some((j, None, None));
    }
    if (c == 'r' || c == 'R') && at(i + 1) == Some('(') {
        return Some((i + 2, None, None));
    }
    if c == ')' || c == '&' || c == '|' {
        return Some((i + 1, None, None));
    }
    None
}

/// findControlBits (indices are char indices; all MacRoman text is BMP, so
/// they equal the TS UTF-16 indices).
pub fn find_control_bits(s: &[char], kind: Kind) -> Vec<Span> {
    let mut spans = Vec::new();
    if kind == Kind::Desc {
        // /\{\s*!?[bB](\d+)(?=\s*")/g
        let mut i = 0;
        while i < s.len() {
            if s[i] == '{' {
                let mut j = i + 1;
                while j < s.len() && is_js_space(s[j]) {
                    j += 1;
                }
                if j < s.len() && s[j] == '!' {
                    j += 1;
                }
                if j < s.len() && (s[j] == 'b' || s[j] == 'B') && j + 1 < s.len() && s[j + 1].is_ascii_digit() {
                    let ds = j + 1;
                    let de = digit_run(s, ds);
                    let mut k = de;
                    while k < s.len() && is_js_space(s[k]) {
                        k += 1;
                    }
                    if k < s.len() && s[k] == '"' {
                        spans.push(Span { start: ds, end: de, bit: digits_value(&s[ds..de]) });
                        i = de;
                        continue;
                    }
                }
            }
            i += 1;
        }
        return spans;
    }
    let mut index = 0;
    let mut after_comparison = false;
    while index < s.len() {
        let m = if kind == Kind::Test { test_token(s, index) } else { set_token(s, index) };
        let Some((end, letter, digits)) = m else {
            index += 1;
            after_comparison = false;
            continue;
        };
        let text = &s[index..end];
        index = end;
        let mut bit_digits = None;
        if kind == Kind::Test {
            if text.iter().all(|c| is_js_space(*c)) {
                continue;
            }
            let is_count = after_comparison && digits.is_some() && letter == Some('\0');
            after_comparison = text.len() == 1 && "=<>".contains(text[0]);
            if is_count {
                continue;
            }
            if let (Some(d), Some(l)) = (digits, letter) {
                if l == '\0' || l.to_ascii_lowercase() == 'b' {
                    bit_digits = Some(d);
                }
            }
        } else {
            bit_digits = digits;
        }
        if let Some((ds, de)) = bit_digits {
            spans.push(Span { start: ds, end: de, bit: digits_value(&s[ds..de]) });
        }
    }
    spans
}

/// rewriteControlBits
pub fn rewrite_control_bits(expr: &str, kind: Kind, physical: impl Fn(u64) -> Result<u64, String>) -> Result<String, String> {
    let s: Vec<char> = expr.chars().collect();
    let spans = find_control_bits(&s, kind);
    if spans.is_empty() {
        return Ok(expr.to_string());
    }
    let mut out = String::new();
    let mut last = 0;
    for sp in spans {
        let mapped = physical(sp.bit)?;
        if mapped == sp.bit {
            continue;
        }
        out.extend(&s[last..sp.start]);
        out.push_str(&mapped.to_string());
        last = sp.end;
    }
    if last == 0 {
        return Ok(expr.to_string());
    }
    out.extend(&s[last..]);
    Ok(out)
}

/// Every NCB field of every resource (NCB_FIELDS), as (writer prefix, kind, field).
fn for_each_field(space: &mut Space, f: &mut dyn FnMut(&str, Kind, &mut String) -> Result<(), String>) -> Result<(), String> {
    use Kind::*;
    for (_, r) in space.chr.iter_mut() {
        f(&r.meta.writer_prefix, Set, &mut r.r.on_start)?;
    }
    for (_, r) in space.cron.iter_mut() {
        let w = &r.meta.writer_prefix;
        f(w, Test, &mut r.r.enable_on)?;
        f(w, Set, &mut r.r.on_start)?;
        f(w, Set, &mut r.r.on_end)?;
    }
    for (_, r) in space.desc.iter_mut() {
        f(&r.meta.writer_prefix, Desc, &mut r.r.text)?;
    }
    for (_, r) in space.flet.iter_mut() {
        f(&r.meta.writer_prefix, Test, &mut r.r.appear_on)?;
    }
    for (_, r) in space.junk.iter_mut() {
        f(&r.meta.writer_prefix, Test, &mut r.r.buy_on)?;
        f(&r.meta.writer_prefix, Test, &mut r.r.sell_on)?;
    }
    for (_, r) in space.misn.iter_mut() {
        let w = &r.meta.writer_prefix;
        f(w, Test, &mut r.r.avail_bits)?;
        f(w, Set, &mut r.r.on_accept)?;
        f(w, Set, &mut r.r.on_refuse)?;
        f(w, Set, &mut r.r.on_success)?;
        f(w, Set, &mut r.r.on_failure)?;
        f(w, Set, &mut r.r.on_abort)?;
        f(w, Set, &mut r.r.on_ship_done)?;
    }
    for (_, r) in space.nebu.iter_mut() {
        f(&r.meta.writer_prefix, Test, &mut r.r.active_on)?;
        f(&r.meta.writer_prefix, Set, &mut r.r.on_explore)?;
    }
    for (_, r) in space.oops.iter_mut() {
        f(&r.meta.writer_prefix, Test, &mut r.r.activate_on)?;
    }
    for (_, r) in space.outf.iter_mut() {
        let w = &r.meta.writer_prefix;
        f(w, Test, &mut r.r.availability)?;
        f(w, Set, &mut r.r.on_purchase)?;
        f(w, Set, &mut r.r.on_sell)?;
    }
    for (_, r) in space.pers.iter_mut() {
        f(&r.meta.writer_prefix, Test, &mut r.r.active_on)?;
    }
    for (_, r) in space.ship.iter_mut() {
        let w = &r.meta.writer_prefix;
        f(w, Test, &mut r.r.availability_ncb)?;
        f(w, Test, &mut r.r.appear_on)?;
        f(w, Set, &mut r.r.on_purchase)?;
        f(w, Set, &mut r.r.on_capture)?;
        f(w, Set, &mut r.r.on_retire)?;
    }
    for (_, r) in space.spob.iter_mut() {
        let w = &r.meta.writer_prefix;
        f(w, Set, &mut r.r.on_dominate)?;
        f(w, Set, &mut r.r.on_release)?;
        f(w, Set, &mut r.r.on_destroy)?;
        f(w, Set, &mut r.r.on_regen)?;
    }
    for (_, r) in space.syst.iter_mut() {
        f(&r.meta.writer_prefix, Test, &mut r.r.visibility)?;
    }
    Ok(())
}

/// Distinct bits of an expression, in first-appearance order.
fn bits_of(expr: &str, kind: Kind) -> Vec<u64> {
    let s: Vec<char> = expr.chars().collect();
    let mut bits = Vec::new();
    for sp in find_control_bits(&s, kind) {
        if !bits.contains(&sp.bit) {
            bits.push(sp.bit);
        }
    }
    bits
}

/// scanBaseControlBitSet
pub fn scan_base_set(space: &mut Space) -> BTreeSet<u64> {
    let mut set = BTreeSet::new();
    for_each_field(space, &mut |_, kind, v| {
        if !v.is_empty() {
            for b in bits_of(v, kind) {
                if b <= MAX_CONTROL_BIT {
                    set.insert(b);
                }
            }
        }
        Ok(())
    })
    .unwrap();
    set
}

pub struct ControlBitMap {
    base_set: BTreeSet<u64>,
    physical: HashMap<String, BTreeMap<u64, u64>>,
    /// Namespaces with private bits, in allocation order (report.namespaces).
    namespaces: Vec<String>,
    plugin_order: Vec<String>,
}

impl ControlBitMap {
    pub fn physical_bit(&self, namespace: &str, bit: u64) -> Result<u64, String> {
        if self.base_set.contains(&bit) || bit > MAX_CONTROL_BIT || namespace == BASE_NAMESPACE {
            return Ok(bit);
        }
        self.physical.get(namespace).and_then(|t| t.get(&bit)).copied().ok_or_else(|| {
            format!("Control bit {} referenced from namespace '{}' was never allocated", bit, namespace)
        })
    }
}

impl ControlBitMap {
    /// `map.data` (ControlBitNamespaces), the JSON-safe form NovaParse
    /// exposes as `controlBitNamespaces`.
    pub fn data_json(&self) -> crate::json::Json {
        use crate::json::{Json, Obj};
        let nums = |v: &mut dyn Iterator<Item = u64>| Json::Arr(v.map(|b| Json::Num(b as f64)).collect());
        let namespaces = self
            .namespaces
            .iter()
            .map(|n| {
                let bits = self.physical[n].iter().map(|(&b, &p)| nums(&mut [b, p].into_iter())).collect();
                Obj::new().with("namespace", n.as_str()).with("bits", Json::Arr(bits)).into()
            })
            .collect();
        Obj::new()
            .with("baseSet", nums(&mut self.base_set.iter().copied()))
            .with("namespaces", Json::Arr(namespaces))
            .with("pluginOrder", Json::Arr(self.plugin_order.iter().map(|p| Json::from(p.as_str())).collect()))
            .into()
    }
}

/// buildControlBitNamespaceMap
pub fn build_map(space: &mut Space, base_set: BTreeSet<u64>, plugin_order: &[String]) -> ControlBitMap {
    let mut used: HashMap<String, BTreeSet<u64>> = HashMap::new();
    let mut used_order: Vec<String> = Vec::new();
    for_each_field(space, &mut |ns, kind, v| {
        if ns == BASE_NAMESPACE || v.is_empty() {
            return Ok(());
        }
        for b in bits_of(v, kind) {
            if base_set.contains(&b) || b > MAX_CONTROL_BIT {
                continue;
            }
            if !used.contains_key(ns) {
                used_order.push(ns.to_string());
            }
            used.entry(ns.to_string()).or_default().insert(b);
        }
        Ok(())
    })
    .unwrap();
    let mut ordered: Vec<String> = Vec::new();
    let mut seen: BTreeSet<String> = BTreeSet::new();
    seen.insert(BASE_NAMESPACE.to_string());
    for n in plugin_order {
        if seen.insert(n.clone()) {
            ordered.push(n.clone());
        }
    }
    let mut stragglers: Vec<String> = used_order.into_iter().filter(|n| !seen.contains(n)).collect();
    stragglers.sort();
    ordered.extend(stragglers);
    let mut physical = HashMap::new();
    let mut namespaces = Vec::new();
    let mut next = FIRST_PRIVATE_PHYSICAL_CONTROL_BIT;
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
        physical.insert(n.clone(), table);
        namespaces.push(n);
    }
    ControlBitMap { base_set, physical, namespaces, plugin_order: plugin_order.to_vec() }
}

/// applyControlBitNamespaces
pub fn apply(space: &mut Space, map: &ControlBitMap) -> Result<(), String> {
    for_each_field(space, &mut |ns, kind, v| {
        if ns == BASE_NAMESPACE || v.is_empty() {
            return Ok(());
        }
        let rewritten = rewrite_control_bits(v, kind, |b| map.physical_bit(ns, b))?;
        if rewritten != *v {
            *v = rewritten;
        }
        Ok(())
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    fn bits(s: &str, k: Kind) -> Vec<u64> {
        find_control_bits(&s.chars().collect::<Vec<_>>(), k).iter().map(|s| s.bit).collect()
    }
    #[test]
    fn test_expressions() {
        assert_eq!(bits("b1 & (b2 | !b3)", Kind::Test), vec![1, 2, 3]);
        assert_eq!(bits("12 | o128", Kind::Test), vec![12]);
        assert_eq!(bits("( [b1 b2 b3] = 2 )", Kind::Test), vec![1, 2, 3]);
        assert_eq!(bits("[b1 b2] > 1 & b4", Kind::Test), vec![1, 2, 4]);
    }
    #[test]
    fn set_expressions() {
        assert_eq!(bits("b1 !b2 ^b3 G142 R(b4 !b5)", Kind::Set), vec![1, 2, 3, 4, 5]);
        assert_eq!(bits("!x b7", Kind::Set), vec![7]);
    }
    #[test]
    fn desc_expressions() {
        assert_eq!(bits("a {b12 \"yes\" \"no\"} {!B3 \"x\"} {b4 x}", Kind::Desc), vec![12, 3]);
    }
    #[test]
    fn rewrite_only_changed() {
        let r = rewrite_control_bits("b1 & B2", Kind::Test, |b| Ok(if b == 2 { 20000 } else { b })).unwrap();
        assert_eq!(r, "b1 & B20000");
    }
}
