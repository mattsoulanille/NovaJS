//! The id space (novaparse resource_holder_base.ts NovaResources plus the
//! IDSpaceHandler proxy semantics), for the resource types this port keeps.

use crate::resources::*;
use std::collections::HashMap;

/// What BaseResource carries besides the typed fields.
#[derive(Debug, Clone)]
pub struct Meta {
    pub id: i16,
    pub name: String,
    pub global_id: String,
    pub prefix: String,
    /// Also the namespace of the id-space proxy the resource was read
    /// through (`resource.idSpace`): local ids it names resolve as
    /// "nova:<n>" if that exists, else "<writer_prefix>:<n>".
    pub writer_prefix: String,
}

#[derive(Debug, Clone)]
pub struct Res<T> {
    pub meta: Meta,
    pub r: T,
}

/// A JS object keyed by global id: insertion order, replace in place.
#[derive(Debug, Clone)]
pub struct OMap<T> {
    pub entries: Vec<(String, T)>,
    index: HashMap<String, usize>,
}

impl<T> Default for OMap<T> {
    fn default() -> Self {
        OMap { entries: Vec::new(), index: HashMap::new() }
    }
}

impl<T> OMap<T> {
    pub fn get(&self, k: &str) -> Option<&T> {
        self.index.get(k).map(|&i| &self.entries[i].1)
    }
    pub fn contains(&self, k: &str) -> bool {
        self.index.contains_key(k)
    }
    pub fn set(&mut self, k: String, v: T) {
        if let Some(&i) = self.index.get(&k) {
            self.entries[i].1 = v;
        } else {
            self.index.insert(k.clone(), self.entries.len());
            self.entries.push((k, v));
        }
    }
    pub fn iter(&self) -> impl Iterator<Item = &(String, T)> {
        self.entries.iter()
    }
    pub fn iter_mut(&mut self) -> impl Iterator<Item = &mut (String, T)> {
        self.entries.iter_mut()
    }
    pub fn len(&self) -> usize {
        self.entries.len()
    }
    pub fn is_empty(&self) -> bool {
        self.entries.is_empty()
    }
}

impl<T> OMap<Res<T>> {
    /// The proxy `get`: `idSpace[type][local]` as seen from namespace `ns`.
    pub fn local(&self, ns: &str, local: i64) -> Option<&Res<T>> {
        if let Some(r) = self.get(&format!("nova:{}", local)) {
            return Some(r);
        }
        self.get(&format!("{}:{}", ns, local))
    }
}

#[derive(Default)]
pub struct Space {
    pub ship: OMap<Res<ShipRes>>,
    pub outf: OMap<Res<OutfRes>>,
    pub weap: OMap<Res<WeapRes>>,
    pub shan: OMap<Res<ShanRes>>,
    pub rled: OMap<Res<RledRes>>,
    pub spin: OMap<Res<SpinRes>>,
    pub boom: OMap<Res<BoomRes>>,
    pub pict: OMap<Res<Opaque>>,
    pub snd: OMap<Res<Opaque>>,
    pub desc: OMap<Res<DescRes>>,
    pub govt: OMap<Res<GovtRes>>,
    pub cron: OMap<Res<CronRes>>,
    pub misn: OMap<Res<MisnRes>>,
    pub rank: OMap<Res<RankRes>>,
    pub chr: OMap<Res<CharRes>>,
    pub flet: OMap<Res<FletRes>>,
    pub junk: OMap<Res<JunkRes>>,
    pub nebu: OMap<Res<NebuRes>>,
    pub oops: OMap<Res<OopsRes>>,
    pub pers: OMap<Res<PersRes>>,
    pub spob: OMap<Res<SpobRes>>,
    pub syst: OMap<Res<SystRes>>,
    pub roid: OMap<Res<RoidRes>>,
    pub dude: OMap<Res<DudeRes>>,
    pub strn: OMap<Res<StrNRes>>,
    pub intf: OMap<Res<IntfRes>>,
}

/// The proxy `set` (IDSpaceHandler.getIDSpaceUnsafe): a resource read from
/// namespace `ns` overrides "nova:<id>" when that exists, else lands at
/// "<ns>:<id>".
pub fn proxy_set<T>(map: &mut OMap<Res<T>>, ns: &str, id: i16, name: &str, r: T) {
    let nova = format!("nova:{}", id);
    let (global_id, prefix) = if map.contains(&nova) { (nova, "nova".to_string()) } else { (format!("{}:{}", ns, id), ns.to_string()) };
    let meta = Meta { id, name: name.to_string(), global_id: global_id.clone(), prefix, writer_prefix: ns.to_string() };
    map.set(global_id, Res { meta, r });
}
