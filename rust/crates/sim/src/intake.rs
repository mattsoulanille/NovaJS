//! What a bundle's or an input log's JSON may hold at all, checked before
//! anything in it is read: so that no number of it can overflow, vanish or
//! become a NaN in the arithmetic of a tick, and no list outgrow the u16s that
//! number its entries. And `count`, for a number that says how often to do
//! something or how much to make: it is bounded before it is used.
//!
//! JSON has no NaN and no Infinity: where TS data can hold one, the bundle
//! writes it as a string, which only `scene::special_num` reads.

use serde_json::Value;

/// The largest whole number an f64 counts to (2^53). Data stays far below it, and
/// so does the "never" of npc_plugin.ts (1e15 ms).
pub const MAX_NUMBER: f64 = 9_007_199_254_740_992.0;
/// The smallest number that is not 0. Under about 1e-162 a square is 0, and a
/// vector that is not zero has no length.
pub const MIN_NUMBER: f64 = 1e-60;
/// Ids, record tables and the like are numbered in u16s, with one to spare.
pub const MAX_LIST: usize = 65_535;

/// How many of a thing a ship of the data or one that comes in can own, and how many more one input can give. A ship that is
/// in the room may have come to more by several, so its bundle may say any number.
pub const MAX_OWNED: f64 = 100_000.0;

/// `MAX_OWNED`, of the oütfs and the wëaps of a ship that is not in the room yet, whose components are `comps`.
pub(crate) fn check_owned(comps: &Value) -> Result<(), String> {
    for (list, what) in [("OutfitsStateComponent", "of an oütf aboard"), ("WeaponsStateComponent", "of a wëap aboard")] {
        for n in comps[list].as_array().into_iter().flatten().filter_map(|e| e[1]["count"].as_f64()) {
            count(n, MAX_OWNED, what)?;
        }
    }
    Ok(())
}

/// Inputs in one record (relay_input_limits.ts `RELAY_INPUTS_MAX_INPUTS`): what one
/// record can add to the lists that each input of some kind makes longer by one.
pub const MAX_INPUTS: usize = 2048;
/// The size of a record's inputs (`RELAY_INPUTS_MAX_BYTES`): the memory behind all they bring.
pub const MAX_RECORD_BYTES: usize = 4 * 1024 * 1024;
/// How deep its values lie in each other (`exceedsInputByteLimit`).
pub const MAX_DEPTH: usize = 64;
/// Special ships one input brings (ts_harness/caps_survey.mjs says what installed data can ask for).
pub const MAX_SPECIAL_SHIPS: usize = 1024;

/// Hops of a jump route, and stellars a pilot dominates: every snapshot holds them whole. A route
/// is clicked together on the map pin by pin, and a stellar dominated once.
pub const MAX_STOPS: usize = 4096;

/// `list`, the ids of `what`, if there are at most `MAX_STOPS`.
pub fn stops<'a>(list: &'a Value, what: &str) -> Result<&'a [Value], String> {
    let list = list.as_array().ok_or(what)?;
    if list.len() > MAX_STOPS {
        return Err(format!("unsupported: {}: {} entries, at most {}", what, list.len(), MAX_STOPS));
    }
    Ok(list)
}

/// Whether a record's `inputs` are more than the relay lets through
/// (relay_input_limits.ts: the count, and `exceedsInputByteLimit`).
pub fn check_record(inputs: &[Value]) -> Result<(), String> {
    if inputs.len() > MAX_INPUTS {
        return Err(format!("{} inputs in a record, at most {}", inputs.len(), MAX_INPUTS));
    }
    let mut left = MAX_RECORD_BYTES;
    if inputs.iter().any(|v| !fits(v, &mut left, 1)) {
        return Err(format!("a record of more than {} bytes", MAX_RECORD_BYTES));
    }
    Ok(())
}

/// The value of `text`, JSON that serde cannot make one of: half a surrogate pair is U+FFFD (as TextEncoder has it), a
/// number past every f64 is 0, and what lies deeper than a record may is cut off just below. To tell what it is, not for use.
pub fn readable(text: &str) -> Value {
    let (mut out, mut depth, mut rest) = (String::new(), 0, text);
    while let Some(c) = rest.chars().next() {
        let kept = |out: &mut String, s: &str| if depth <= MAX_DEPTH { out.push_str(s) };
        let n = match c {
            '"' => {
                let mut end = 1;
                while rest.as_bytes()[end] != b'"' {
                    end += if rest.as_bytes()[end] == b'\\' { 2 } else { 1 };
                }
                kept(&mut out, &whole_pairs(&rest[..=end]));
                end + 1
            }
            '-' | '0'..='9' => {
                let n = rest.find(|c: char| !matches!(c, '-' | '+' | '.' | 'e' | 'E' | '0'..='9')).unwrap_or(rest.len());
                kept(&mut out, if rest[..n].parse().is_ok_and(f64::is_finite) { &rest[..n] } else { "0" });
                n
            }
            _ => {
                depth -= usize::from(matches!(c, ']' | '}'));
                if depth <= MAX_DEPTH {
                    out.push(c);
                }
                depth += usize::from(matches!(c, '[' | '{'));
                c.len_utf8()
            }
        };
        rest = &rest[n..];
    }
    serde_json::from_str(&out).unwrap_or_default()
}

/// The JSON string `s`, with U+FFFD for each \u escape that is half a pair.
fn whole_pairs(s: &str) -> String {
    let unit = |at: usize| s.get(at..at + 6).filter(|e| e.starts_with("\\u")).and_then(|e| u16::from_str_radix(&e[2..], 16).ok());
    let (mut out, mut k) = (String::new(), 0);
    while k < s.len() {
        let n = match (unit(k), unit(k + 6)) {
            (Some(0xd800..=0xdbff), Some(0xdc00..=0xdfff)) => 12,
            (Some(0xd800..=0xdfff), _) => {
                out.push('\u{fffd}');
                k += 6;
                continue;
            }
            _ if s.as_bytes()[k] == b'\\' => 2,
            _ => s[k..].chars().next().map_or(1, char::len_utf8),
        };
        out.push_str(&s[k..k + n]);
        k += n;
    }
    out
}

/// Takes the size of `v` off `left`; whether there was as much.
fn fits(v: &Value, left: &mut usize, depth: usize) -> bool {
    let mut take = |n: usize| left.checked_sub(n).is_some_and(|l| { *left = l; true });
    depth <= MAX_DEPTH && match v {
        Value::Null | Value::Bool(_) => take(1),
        Value::Number(_) => take(8),
        Value::String(s) => take(s.len()),
        Value::Array(a) => take(2) && a.iter().all(|x| fits(x, left, depth + 1)),
        Value::Object(o) => take(2) && o.iter().all(|(k, x)| {
            left.checked_sub(k.len() + 1).is_some_and(|l| { *left = l; fits(x, left, depth + 1) })
        }),
    }
}

/// Refuses numbers outside what `MAX_NUMBER` and `MIN_NUMBER` say, and lists
/// and records of more than `MAX_LIST` entries.
pub fn check(v: &Value) -> Result<(), String> {
    /// What is wrong with a value, and where: its path backwards, written down
    /// on the way out.
    struct Bad(Vec<String>, String);
    fn walk(v: &Value) -> Result<(), Bad> {
        let bad = |what: String| Err(Bad(Vec::new(), what));
        let at = |k: &dyn ToString, r: Result<(), Bad>| r.map_err(|mut b| {
            b.0.push(k.to_string());
            b
        });
        let long = |n: usize| (n > MAX_LIST).then(|| format!("has {} entries, at most {}", n, MAX_LIST));
        match v {
            Value::Number(n) => {
                let x = n.as_f64().unwrap_or(f64::NAN).abs();
                if !(x == 0.0 || (MIN_NUMBER..=MAX_NUMBER).contains(&x)) {
                    return bad(format!("is {}: no number the simulation can work with", n));
                }
            }
            Value::Array(a) => match long(a.len()) {
                Some(what) => return bad(what),
                None => for (i, x) in a.iter().enumerate() {
                    at(&i, walk(x))?;
                },
            },
            Value::Object(o) => match long(o.len()) {
                Some(what) => return bad(what),
                None => for (k, x) in o {
                    at(k, walk(x))?;
                },
            },
            _ => {}
        }
        Ok(())
    }
    walk(v).map_err(|Bad(mut path, what)| {
        path.reverse();
        format!("{} {}", path.join("."), what)
    })
}

/// `n`, a number of `what`, if it is at most `max`. (One below 0 is TS's
/// "none": its loops do not run.)
pub fn count(n: f64, max: f64, what: &str) -> Result<f64, String> {
    if n <= max {
        Ok(n)
    } else {
        Err(format!("unsupported: {} {}, at most {}", n, what, max))
    }
}

/// A room's cap on ships: past what a u32 counts to there is none (and a
/// 32-bit usize would wrap).
pub fn cap(v: &Value, what: &str) -> Result<usize, String> {
    v.as_u64().map(|n| n.min(u32::MAX as u64) as usize).ok_or_else(|| what.to_string())
}

/// `n` as the u16 that numbers the `n`th `what` (from 0).
pub fn index(n: usize, what: &str) -> Result<u16, String> {
    u16::try_from(n).ok().filter(|&n| n < u16::MAX).ok_or_else(|| format!("unsupported: more than {} {}", MAX_LIST, what))
}

/// Whether they are the same text: -0 is another number than 0.
pub(crate) fn same(a: &Value, b: &Value) -> bool {
    match (a, b) {
        (Value::Number(x), Value::Number(y)) => x == y && x.as_f64().map(f64::to_bits) == y.as_f64().map(f64::to_bits),
        (Value::Array(x), Value::Array(y)) => x.len() == y.len() && x.iter().zip(y).all(|(x, y)| same(x, y)),
        (Value::Object(x), Value::Object(y)) => x.len() == y.len() && x.iter().all(|(k, x)| y.get(k).is_some_and(|y| same(x, y))),
        _ => a == b,
    }
}

/// A whole number that an i64 and an f64 hold alike and JS writes with all its digits: what is to be cast or spelled out.
pub(crate) fn whole(v: &serde_json::Value) -> Option<f64> {
    v.as_f64().filter(|x| x.fract() == 0.0 && x.abs() < 9_007_199_254_740_992.0)
}

/// `v[key]`, a field that TS's codec wants there, `null` or not (`t.union([.., t.null])`): one that is missing is refused, not read as `null`.
pub(crate) fn nullable<'a>(v: &'a serde_json::Value, key: &str, what: &str) -> Result<&'a serde_json::Value, String> {
    v.get(key).ok_or_else(|| format!("{what} without {key}"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn what_no_tick_can_reckon_with() {
        assert_eq!(check(&json!({"a": [0, -1.5, 1e15, 4.6e-17, -0.0], "b": "NaN"})), Ok(()));
        for (v, at) in [(json!({"a": [1, {"b": 1e16}]}), "a.1.b"), (json!([-1e300]), "0"), (json!({"x": 1e-61}), "x"),
            (json!({"x": u64::MAX}), "x")] {
            let e = check(&v).unwrap_err();
            assert!(e.starts_with(&format!("{at} is ")), "{e}");
        }
        assert_eq!(check(&json!({"l": vec![0; MAX_LIST]})), Ok(()));
        assert!(check(&json!({"l": vec![0; MAX_LIST + 1]})).unwrap_err().contains("65536 entries"));
    }

    #[test]
    fn only_a_whole_number_is_cast() {
        for (v, fits) in [(json!(0), true), (json!(-3), true), (json!(1e15), true), (json!(1.5), false), (json!(1e16), false), (json!("1"), false), (Value::Null, false)] {
            assert_eq!(whole(&v).is_some(), fits, "{v}");
        }
    }

    /// Whose an unreadable input is stays right: only what is broken in its text changes.
    #[test]
    fn what_is_broken_in_a_text_is_all_that_changes() {
        assert_eq!(readable(r#"{"uuid":"\ud83d\ude00 \\ud800 \ud800 é","x":[1e400,-0.0,2]}"#).to_string(),
            json!({"uuid": "\u{1f600} \\ud800 \u{fffd} é", "x": [0, -0.0, 2]}).to_string());
    }

    #[test]
    fn the_same_text() {
        let v = json!({"a": [0.0, {"b": 1}], "c": null});
        assert!(same(&v, &v.clone()) && same(&json!(1), &json!(1)));
        for other in [json!({"a": [-0.0, {"b": 1}], "c": null}), json!({"a": [0.0, {"b": 2}], "c": null}), json!({"a": [0.0, {"b": 1}]}),
            json!({"a": [0.0], "c": null}), json!({"a": [0.0, {"b": 1}], "d": null})] {
            assert!(!same(&v, &other) && !same(&other, &v), "{other}");
        }
    }

    #[test]
    fn a_record_is_as_large_as_the_relay_lets_through() {
        let e = |v: Vec<Value>| check_record(&v).unwrap_err();
        assert_eq!(check_record(&vec![json!({}); MAX_INPUTS]), Ok(()));
        assert!(e(vec![json!({}); MAX_INPUTS + 1]).contains("2049 inputs"));
        // {"a": "xx.."}: 2, the key and 1, the string.
        let s = |n: usize| vec![json!({"a": "x".repeat(n)})];
        assert_eq!(check_record(&s(MAX_RECORD_BYTES - 4)), Ok(()));
        assert!(e(s(MAX_RECORD_BYTES - 3)).contains("bytes"));
        let deep = |n: usize| vec![(1..n).fold(json!(1), |v, _| json!([v]))];
        assert_eq!(check_record(&deep(64)), Ok(()));
        assert!(e(deep(65)).contains("bytes"));
    }

    #[test]
    fn a_ship_cap_never_wraps() {
        assert_eq!(cap(&json!(30), "x"), Ok(30));
        assert_eq!(cap(&json!((1u64 << 32) + 1), "x"), Ok(u32::MAX as usize));
        assert_eq!(cap(&json!(-1), "shipCaps"), Err("shipCaps".into()));
    }

    #[test]
    fn a_count_is_bounded() {
        assert_eq!(count(-3.0, 5.0, "x"), Ok(-3.0));
        assert_eq!(count(5.0, 5.0, "x"), Ok(5.0));
        assert!(count(5.5, 5.0, "x").is_err() && count(f64::NAN, 5.0, "x").is_err());
    }
}
