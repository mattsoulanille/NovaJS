//! Port of the parts of `packages/novaparse` that produce the Ship, Weapon
//! and Outfit records (NovaParse.data.Ship / .Weapon / .Outfit), checked
//! against the TS parser by `rust/ts_harness/parser_diff.mjs`.
//!
//! Pipeline (as in the TS): `loader::load` reads Nova Files then Plug-ins
//! in load order into one id space (IDSpaceHandler), builds the flag and
//! control-bit namespacing and applies the latter; `parse_all` then parses
//! every record (WeaponParse, OutfitParse, ShipParse with NovaParse's
//! ship PICT / weapon-outfit / ammo-outfit indexes) plus the implicit
//! built-in-weapon outfits the ships reference.

pub mod flags;
pub mod hull;
pub mod json;
pub mod loader;
pub mod ncb;
pub mod outfit;
pub mod paths;
pub mod reader;
pub mod records;
pub mod resources;
pub mod rled;
pub mod ship;
pub mod source;
pub mod space;
pub mod sprite_sheet;
pub mod weapon;

use json::{Json, Obj};
use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};

pub use loader::{load, Loaded};
pub use source::{DataSource, FsSource, MemSource};

pub const FPS: f64 = 30.0;

static VERBOSE: AtomicBool = AtomicBool::new(false);

/// Whether resourceIDNotFoundWarn messages are printed (stderr).
pub fn set_verbose(v: bool) {
    VERBOSE.store(v, Ordering::Relaxed);
}

/// resourceIDNotFoundWarn (the non-strict NovaParse the game data uses).
pub(crate) fn not_found(msg: &str) {
    if VERBOSE.load(Ordering::Relaxed) {
        eprintln!("{}", msg);
    }
}

/// BaseParse
pub(crate) fn base_parse(m: &space::Meta) -> Obj {
    Obj::new()
        .with("id", &m.global_id)
        .with("name", &m.name)
        .with("prefix", &m.prefix)
        .with("writerPrefix", &m.writer_prefix)
}

pub type Record = Result<Obj, String>;

/// The record maps, ids in JS default-sort order.
pub struct GameData {
    pub ship: Vec<(String, Record)>,
    pub weapon: Vec<(String, Record)>,
    pub outfit: Vec<(String, Record)>,
    /// The other simulation types (NovaDataType name, records), in
    /// `OTHER_TYPES` order.
    pub others: Vec<(&'static str, Vec<(String, Record)>)>,
    /// NovaParse.controlBitNamespaces (ControlBitNamespaces JSON).
    pub control_bit_namespaces: Json,
    /// SpriteSheet (every rlëD's collision hulls), when asked for
    /// (`parse_all_with`): the costly pixel work.
    pub sprite_sheet: Option<Vec<(String, Record)>>,
}

/// The simulation's record types besides Ship/Weapon/Outfit and
/// SpriteSheet (`GameData::sprite_sheet`), by NovaDataType name.
pub const OTHER_TYPES: &[&str] = &[
    "Asteroid", "Planet", "System", "Govt", "Dude", "Fleet", "Junk", "Oops", "Mission", "Pers", "Cron",
    "PlayerStart", "Rank",
];

fn parse_each<T>(map: &space::OMap<space::Res<T>>, f: impl Fn(&space::Res<T>) -> Record) -> Vec<(String, Record)> {
    js_sorted(map.iter().map(|(gid, r)| (gid.clone(), f(r))).collect())
}

/// Every record of the OTHER_TYPES, as `data.X.get(id)` gives it for each
/// id in `ids.X`.
fn parse_others(l: &Loaded) -> Vec<(&'static str, Vec<(String, Record)>)> {
    let sp = &l.space;
    let fm = &l.flag_map;
    let backlinks = records::make_system_backlink_map(sp);
    vec![
        ("Asteroid", parse_each(&sp.roid, |r| records::asteroid_parse(r, sp))),
        ("Planet", parse_each(&sp.spob, |r| records::planet_parse(r, sp))),
        ("System", parse_each(&sp.syst, |r| records::system_parse(r, sp, &backlinks))),
        ("Govt", parse_each(&sp.govt, |r| records::govt_parse(r, sp, fm))),
        ("Dude", parse_each(&sp.dude, |r| records::dude_parse(r, sp))),
        ("Fleet", parse_each(&sp.flet, |r| records::fleet_parse(r, sp))),
        ("Junk", parse_each(&sp.junk, |r| records::junk_parse(r, sp))),
        ("Oops", parse_each(&sp.oops, |r| records::oops_parse(r, sp))),
        ("Mission", parse_each(&sp.misn, |r| records::misn_parse(r, sp, fm))),
        ("Pers", parse_each(&sp.pers, |r| records::pers_parse(r, sp))),
        ("Cron", parse_each(&sp.cron, |r| records::cron_parse(r, sp, fm))),
        ("PlayerStart", parse_each(&sp.chr, |r| records::char_parse(r, sp))),
        ("Rank", parse_each(&sp.rank, |r| records::rank_parse(r, sp, fm))),
    ]
}

pub(crate) fn js_sorted<T>(mut v: Vec<(String, T)>) -> Vec<(String, T)> {
    v.sort_by(|a, b| a.0.encode_utf16().cmp(b.0.encode_utf16()));
    v
}

/// Every Ship, Weapon and Outfit record, as `data.X.get(id)` gives it for
/// each id in `ids.X`, plus every built-in outfit a ship references.
pub fn parse_all(l: &Loaded) -> GameData {
    parse_all_with(l, false)
}

/// `parse_all`, plus every SpriteSheet record when `sprite_sheets`.
pub fn parse_all_with(l: &Loaded, sprite_sheets: bool) -> GameData {
    let space = &l.space;
    let mut weapons: HashMap<String, Record> = HashMap::new();
    let mut weapon_list = Vec::new();
    for (gid, w) in space.weap.iter() {
        let r = weapon::weapon_parse(w, space);
        weapons.insert(gid.clone(), r.clone());
        weapon_list.push((gid.clone(), r));
    }

    let mut outfit_list: Vec<(String, Record)> = Vec::new();
    for (gid, o) in space.outf.iter() {
        outfit_list.push((gid.clone(), outfit::outfit_parse(o, space, &l.flag_map)));
    }

    // NovaParse.makeWeaponOutfitMap / makeAmmoOutfitMap: they reject (and
    // with them every ship) if any outfit fails to parse.
    let maps: Result<ship::ShipMaps, String> = (|| {
        let mut weapon_outfit: HashMap<String, String> = HashMap::new();
        let mut feeding: Vec<(String, Vec<String>)> = Vec::new();
        for (oid, rec) in &outfit_list {
            let rec = rec.as_ref().map_err(|e| e.clone())?;
            if let Some(Json::Obj(w)) = rec.get("weapons") {
                for (wid, _) in &w.0 {
                    weapon_outfit.entry(wid.clone()).or_insert_with(|| oid.clone());
                }
            }
            if let Some(Json::Str(a)) = rec.get("ammoFor") {
                if !a.is_empty() {
                    match feeding.iter_mut().find(|(k, _)| k == a) {
                        Some((_, v)) => v.push(oid.clone()),
                        None => feeding.push((a.clone(), vec![oid.clone()])),
                    }
                }
            }
        }
        let ammo_outfit = feeding
            .into_iter()
            .map(|(w, ids)| (w, outfit::preferred_ammo_outfit(&ids).unwrap()))
            .collect();
        Ok(ship::ShipMaps {
            pict: ship::make_ship_pict_map(space, false, Some("default")),
            target_pict: ship::make_ship_pict_map(space, true, None),
            weapon_outfit,
            ammo_outfit,
        })
    })();

    let mut ship_list = Vec::new();
    let mut built_in: Vec<String> = Vec::new();
    for (gid, s) in space.ship.iter() {
        let r = match &maps {
            Ok(m) => ship::ship_parse(s, space, m, &l.flag_map),
            Err(e) => Err(e.clone()),
        };
        if let Ok(rec) = &r {
            if let Some(Json::Obj(o)) = rec.get("outfits") {
                for (k, _) in &o.0 {
                    if outfit::built_in_outfit_weapon_id(k).is_some() && !built_in.contains(k) {
                        built_in.push(k.clone());
                    }
                }
            }
            if let Some(Json::Arr(sw)) = rec.get("stockWeapons") {
                for e in sw {
                    if let Json::Obj(e) = e {
                        for key in ["outfit", "fighters"] {
                            if let Some(Json::Str(k)) = e.get(key) {
                                if outfit::built_in_outfit_weapon_id(k).is_some() && !built_in.contains(k) {
                                    built_in.push(k.clone());
                                }
                            }
                        }
                    }
                }
            }
        }
        ship_list.push((gid.clone(), r));
    }

    // NovaParse.makeOutfitGettable for a built-in id: Weapon.get(weaponId),
    // then makeBuiltInWeaponOutfit / makeBuiltInAmmoOutfit.
    for id in built_in {
        let (is_weapon, wid) = outfit::built_in_outfit_weapon_id(&id).unwrap();
        let r = match weapons.get(&wid) {
            None => Err(format!("NovaParse could not find wëap of ID {}.", wid)),
            Some(Err(e)) => Err(e.clone()),
            Some(Ok(w)) => Ok(if is_weapon {
                outfit::make_built_in_weapon_outfit(w)
            } else {
                outfit::make_built_in_ammo_outfit(w)
            }),
        };
        outfit_list.push((id, r));
    }

    GameData {
        ship: js_sorted(ship_list),
        weapon: js_sorted(weapon_list),
        outfit: js_sorted(outfit_list),
        others: parse_others(l),
        control_bit_namespaces: l.control_bits.data_json(),
        sprite_sheet: if sprite_sheets { Some(sprite_sheet::parse_sprite_sheets(space)) } else { None },
    }
}

fn records_json(list: &[(String, Record)]) -> Json {
    let mut o = Obj::new();
    for (id, r) in list {
        match r {
            Ok(rec) => o.0.push((id.clone(), Json::Obj(rec.clone()))),
            Err(e) => o.0.push((id.clone(), Obj::new().with("__error", e.as_str()).into())),
        }
    }
    Json::Obj(o)
}

impl GameData {
    /// `{ Ship: {id: record}, Weapon: {...}, Outfit: {...}, <OTHER_TYPES>...,
    /// controlBitNamespaces }`; a record whose parse failed is
    /// `{"__error": message}`.
    pub fn to_json(&self) -> Json {
        let mut o = Obj::new()
            .with("Ship", records_json(&self.ship))
            .with("Weapon", records_json(&self.weapon))
            .with("Outfit", records_json(&self.outfit));
        for (ty, list) in &self.others {
            o.set(ty, records_json(list));
        }
        if let Some(ss) = &self.sprite_sheet {
            o.set("SpriteSheet", records_json(ss));
        }
        o.set("controlBitNamespaces", self.control_bit_namespaces.clone());
        o.into()
    }
}

/// Load `root` (a Nova_Data-shaped directory) and parse everything.
/// `plugins`: whether to load `root/Plug-ins`.
pub fn parse_dir(source: &dyn DataSource, root: &str, plugins: bool) -> Result<GameData, String> {
    parse_dir_with(source, root, plugins, false)
}

/// `parse_dir`, plus every SpriteSheet record when `sprite_sheets`.
pub fn parse_dir_with(source: &dyn DataSource, root: &str, plugins: bool, sprite_sheets: bool) -> Result<GameData, String> {
    Ok(parse_all_with(&load_dir(source, root, plugins)?, sprite_sheets))
}

/// Load `root` (Nova Files, and Plug-ins when `plugins`) into one id space.
pub fn load_dir(source: &dyn DataSource, root: &str, plugins: bool) -> Result<Loaded, String> {
    load(source, root, "Nova Files", if plugins { Some("Plug-ins") } else { None })
}
