//! Port of `packages/resource_fork` (read side): Mac resource forks and the
//! `.rez` container, parsed into a [`ResourceMap`] whose iteration order is
//! the JavaScript object-key order the TypeScript parser produces.
//!
//! Every `DataView` access in the TS source is a bounds-checked read that
//! throws `RangeError` when out of range; here each one is a checked read
//! returning [`Error`], so a file the TS rejects is rejected here too.

mod macroman_table;

use std::collections::HashMap;
use std::fmt;
use std::hash::Hash;

#[derive(Debug, Clone, PartialEq)]
pub struct Error(pub String);

impl fmt::Display for Error {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.0)
    }
}

impl std::error::Error for Error {}

fn range_error() -> Error {
    Error("RangeError: Offset is outside the bounds of the DataView".into())
}

/// One resource. `data` is `None` exactly where the TS `Resource.data` is
/// `undefined` (a .rez entry whose index names no data block).
#[derive(Debug, Clone)]
pub struct Resource<'a> {
    pub res_type: String,
    pub id: i16,
    pub name: String,
    pub data: Option<&'a [u8]>,
}

/// TS `ResourceMap`: resource type -> id -> Resource, in JS key order
/// (array-index keys ascending first, then the rest in insertion order;
/// a repeated key keeps its first position and takes the later value).
#[derive(Debug, Default)]
pub struct ResourceMap<'a> {
    pub types: Vec<(String, Vec<Resource<'a>>)>,
}

impl<'a> ResourceMap<'a> {
    /// The resources of `res_type` in `for (const id in map[type])` order.
    pub fn get(&self, res_type: &str) -> Option<&[Resource<'a>]> {
        self.types.iter().find(|(t, _)| t == res_type).map(|(_, v)| v.as_slice())
    }
}

/// JS: is `key` a canonical array index ("0" .. "4294967294")?
pub fn is_array_index(key: &str) -> bool {
    if key.is_empty() || key.len() > 10 || !key.bytes().all(|b| b.is_ascii_digit()) {
        return false;
    }
    if key.len() > 1 && key.starts_with('0') {
        return false;
    }
    key.parse::<u64>().map(|n| n < 4_294_967_295).unwrap_or(false)
}

/// Builder reproducing JS object key semantics for one map level.
struct JsKeyed<K, V> {
    entries: Vec<(K, V)>,
    index: HashMap<K, usize>,
}

impl<K: Eq + Hash + Clone, V> JsKeyed<K, V> {
    fn new() -> Self {
        JsKeyed { entries: Vec::new(), index: HashMap::new() }
    }
    fn set(&mut self, k: K, v: V) {
        if let Some(&i) = self.index.get(&k) {
            self.entries[i].1 = v;
        } else {
            self.index.insert(k.clone(), self.entries.len());
            self.entries.push((k, v));
        }
    }
    fn has(&self, k: &K) -> bool {
        self.index.contains_key(k)
    }
    fn get_mut(&mut self, k: &K) -> Option<&mut V> {
        let i = *self.index.get(k)?;
        Some(&mut self.entries[i].1)
    }
    /// Entries in JS key order; `index_of` gives a key's array index, if it is one.
    fn into_ordered(self, index_of: impl Fn(&K) -> Option<u64>) -> Vec<(K, V)> {
        let mut indexed: Vec<(u64, (K, V))> = Vec::new();
        let mut rest: Vec<(K, V)> = Vec::new();
        for (k, v) in self.entries {
            match index_of(&k) {
                Some(i) => indexed.push((i, (k, v))),
                None => rest.push((k, v)),
            }
        }
        indexed.sort_by_key(|(i, _)| *i);
        let mut out: Vec<(K, V)> = indexed.into_iter().map(|(_, e)| e).collect();
        out.extend(rest);
        out
    }
}

fn type_index(t: &String) -> Option<u64> {
    if is_array_index(t) {
        t.parse().ok()
    } else {
        None
    }
}

fn id_index(id: &i16) -> Option<u64> {
    if *id >= 0 {
        Some(*id as u64)
    } else {
        None
    }
}

/// A DataView: a bounds-checked window onto the file's bytes.
#[derive(Clone, Copy)]
struct View<'a> {
    buf: &'a [u8],
    off: usize,
    len: usize,
}

impl<'a> View<'a> {
    fn whole(buf: &'a [u8]) -> Self {
        View { buf, off: 0, len: buf.len() }
    }
    /// `new DataView(buffer, off, len)`; throws when the window leaves the buffer.
    fn new(buf: &'a [u8], off: i64, len: i64) -> Result<Self, Error> {
        if off < 0 || len < 0 || (off as u64).saturating_add(len as u64) > buf.len() as u64 {
            return Err(range_error());
        }
        Ok(View { buf, off: off as usize, len: len as usize })
    }
    /// `new DataView(buffer, off)` (to the end of the buffer).
    fn to_end(buf: &'a [u8], off: i64) -> Result<Self, Error> {
        if off < 0 || off as u64 > buf.len() as u64 {
            return Err(range_error());
        }
        Ok(View { buf, off: off as usize, len: buf.len() - off as usize })
    }
    fn bytes(&self, at: i64, n: usize) -> Result<&'a [u8], Error> {
        if at < 0 || (at as u64).saturating_add(n as u64) > self.len as u64 {
            return Err(range_error());
        }
        let s = self.off + at as usize;
        Ok(&self.buf[s..s + n])
    }
    fn u8(&self, at: i64) -> Result<u8, Error> {
        Ok(self.bytes(at, 1)?[0])
    }
    fn u16(&self, at: i64) -> Result<u16, Error> {
        let b = self.bytes(at, 2)?;
        Ok(u16::from_be_bytes([b[0], b[1]]))
    }
    fn i16(&self, at: i64) -> Result<i16, Error> {
        Ok(self.u16(at)? as i16)
    }
    fn u32(&self, at: i64) -> Result<u32, Error> {
        let b = self.bytes(at, 4)?;
        Ok(u32::from_be_bytes([b[0], b[1], b[2], b[3]]))
    }
    fn u32_le(&self, at: i64) -> Result<u32, Error> {
        let b = self.bytes(at, 4)?;
        Ok(u32::from_le_bytes([b[0], b[1], b[2], b[3]]))
    }
    fn slice(&self) -> &'a [u8] {
        &self.buf[self.off..self.off + self.len]
    }
}

/// TS `decode_macroman`.
pub fn decode_macroman(bytes: &[u8]) -> String {
    let mut s = String::with_capacity(bytes.len());
    for &b in bytes {
        if b < 0x80 {
            s.push(b as char);
        } else {
            s.push(macroman_table::HIGH[(b - 0x80) as usize]);
        }
    }
    s
}

/// TS `isRez` (throws, like the TS, when the buffer is under 4 bytes).
pub fn is_rez(buf: &[u8]) -> Result<bool, Error> {
    let v = View::whole(buf);
    Ok(v.bytes(0, 4)? == b"BRGR")
}

/// TS `readRez`.
pub fn read_rez(buf: &[u8]) -> Result<ResourceMap<'_>, Error> {
    let v = View::whole(buf);
    let header = v.bytes(0, 4)?;
    let version = v.u32_le(4)?;
    v.u32_le(8)?;
    if version != 1 || header != b"BRGR" {
        return Err(Error("Invalid rez format".into()));
    }
    let first_index = v.u32_le(16)? as i64;
    let num_entries = v.u32_le(20)? as i64;
    let mut pos: i64 = 24;
    let num_resources = num_entries - 1;

    let mut offsets: Vec<u32> = Vec::new();
    let mut resource_data: Vec<&[u8]> = Vec::new();
    for _ in 0..num_entries {
        let offset = v.u32_le(pos)?;
        let size = v.u32_le(pos + 4)?;
        v.u32_le(pos + 8)?;
        pos += 12;
        let res = View::new(buf, offset as i64, size as i64)?;
        offsets.push(offset);
        resource_data.push(res.slice());
    }
    if num_resources < 0 {
        // offsets[-1] is undefined: `.offset` throws a TypeError.
        return Err(Error("TypeError: rez with no entries".into()));
    }
    pos = offsets[num_resources as usize] as i64;
    v.u32(pos)?;
    let num_types = v.u32(pos + 4)? as i64;
    pos += 8;
    pos += 12 * num_types;

    let mut types: JsKeyed<String, JsKeyed<i16, Resource>> = JsKeyed::new();
    for _ in 0..num_resources {
        let index = v.u32(pos)? as i64;
        let tb = v.bytes(pos + 4, 4)?;
        let id = v.i16(pos + 8)?;
        pos += 10;
        let res_type = decode_macroman(tb);
        let mut name_bytes = Vec::new();
        for i in 0..256i64 {
            let val = v.u8(pos)?;
            if val == 0 {
                pos += 256 - i;
                break;
            }
            pos += 1;
            name_bytes.push(val);
        }
        let name = decode_macroman(&name_bytes);
        let k = index - first_index;
        let data = if k >= 0 && (k as usize) < resource_data.len() {
            Some(resource_data[k as usize])
        } else {
            None
        };
        if !types.has(&res_type) {
            types.set(res_type.clone(), JsKeyed::new());
        }
        let list = types.get_mut(&res_type).unwrap();
        list.set(id, Resource { res_type: res_type.clone(), id, name, data });
    }
    Ok(finish(types))
}

fn finish<'a>(types: JsKeyed<String, JsKeyed<i16, Resource<'a>>>) -> ResourceMap<'a> {
    ResourceMap {
        types: types
            .into_ordered(type_index)
            .into_iter()
            .map(|(t, ids)| (t, ids.into_ordered(id_index).into_iter().map(|(_, r)| r).collect()))
            .collect(),
    }
}

/// TS `parseResourceFork`: a classic resource fork (or a data fork holding
/// one), or a .rez container.
pub fn parse_resource_fork(buf: &[u8]) -> Result<ResourceMap<'_>, Error> {
    if is_rez(buf)? {
        return read_rez(buf);
    }
    let dv = View::whole(buf);
    let o_data = dv.u32(0)? as i64;
    let o_map = dv.u32(4)? as i64;
    let l_data = dv.u32(8)? as i64;
    let l_map = dv.u32(12)? as i64;

    if o_data != dv.u32(o_map)? as i64
        || o_map != dv.u32(o_map + 4)? as i64
        || l_data != dv.u32(o_map + 8)? as i64
        || l_map != dv.u32(o_map + 12)? as i64
    {
        return Err(Error("Not a valid resourceFork file".into()));
    }

    let resource_data = View::new(buf, o_data, l_data)?;
    let resource_map = View::new(buf, o_map, l_map)?;

    let o_type_list = resource_map.u16(24)? as i64 + resource_map.off as i64;
    let o_name_list = resource_map.u16(26)? as i64 + resource_map.off as i64;
    let type_list = View::new(buf, o_type_list, o_name_list - o_type_list)?;
    let name_list = View::to_end(buf, o_name_list)?;

    let n_types = (type_list.u16(0)? as i64 + 1) & 0xffff;

    let mut types: JsKeyed<String, JsKeyed<i16, Resource>> = JsKeyed::new();
    for i in 0..n_types {
        let tb = type_list.bytes(2 + 8 * i, 4)?;
        let resource_type = decode_macroman(tb);
        let quantity = type_list.u16(6 + 8 * i)? as i64 + 1;
        let offset = type_list.u16(8 + 8 * i)? as i64;

        if types.has(&resource_type) {
            return Err(Error(format!("Duplicate resource type {}", resource_type)));
        }
        let mut list: JsKeyed<i16, Resource> = JsKeyed::new();

        for j in 0..quantity {
            let res_id = type_list.i16(offset + 12 * j)?;
            let o_name = type_list.u16(offset + 12 * j + 2)?;
            let res_name = if o_name == 0xffff {
                String::new()
            } else {
                let name_len = name_list.u8(o_name as i64)? as i64;
                let mut nb = Vec::with_capacity(name_len as usize);
                for k in 0..name_len {
                    nb.push(name_list.u8(o_name as i64 + 1 + k)?);
                }
                decode_macroman(&nb)
            };
            let tmsb = type_list.u8(offset + 12 * j + 5)? as i64;
            let t = type_list.u16(offset + 12 * j + 6)? as i64;
            let o_rdat = (tmsb << 16) + t;
            let l_rdat = resource_data.u32(o_rdat)? as i64;
            let res_data = View::new(buf, resource_data.off as i64 + o_rdat + 4, l_rdat)?;
            list.set(
                res_id,
                Resource { res_type: resource_type.clone(), id: res_id, name: res_name, data: Some(res_data.slice()) },
            );
        }
        types.set(resource_type, list);
    }
    Ok(finish(types))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn macroman_ascii_and_high() {
        assert_eq!(decode_macroman(b"abc"), "abc");
        assert_eq!(decode_macroman(&[0x80, 0xff]), "\u{c4}\u{2c7}");
    }

    #[test]
    fn array_index_keys() {
        assert!(is_array_index("0"));
        assert!(is_array_index("128"));
        assert!(!is_array_index("01"));
        assert!(!is_array_index("-1"));
        assert!(!is_array_index("shïp"));
        assert!(!is_array_index("4294967295"));
    }

    #[test]
    fn id_order_is_js_key_order() {
        let mut k: JsKeyed<i16, u8> = JsKeyed::new();
        for (id, v) in [(5i16, 0u8), (-3, 1), (2, 2), (-1, 3), (5, 4)] {
            k.set(id, v);
        }
        let o = k.into_ordered(id_index);
        assert_eq!(o, vec![(2, 2), (5, 4), (-3, 1), (-1, 3)]);
    }
}
