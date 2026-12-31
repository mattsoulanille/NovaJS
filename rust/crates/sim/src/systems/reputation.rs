//! What a pilot's ship carries of its pilot, and what the simulation makes
//! of it (track M; rust/README.md "Missions stage"): the legal records per
//! system, the combat rating, the ranks and the gövts they hold back
//! (reputation/reputation_plugin.ts, system_records.ts, reputation.ts,
//! local_law.ts, govt_disposition.ts, iff_scrambler.ts, ncb/rank_logic.ts,
//! ncb/ncb_plugin.ts), the contraband marker (npc/contraband_target.ts), and
//! the control bits, names and notices the input records write
//! (player/player_state_plugin.ts, player_names.ts). (Its date, bribes and
//! owed stellar strings: `PlayerState`, the player track's.)
//!
//! The state is `World::pilots`, one entry per player's ship that has any of
//! it. Every reader goes through `pilot_of`, which asks for `ControlledBy`
//! first: a ship nobody flies costs a test.

use detmath as m;
use crate::reused::{CargoKey, CarriedNo, Id, MissionText, NoticeNo, PilotText, Table};
use crate::components::Components;
use crate::data::Data;
use crate::snapshot::{Rd, Wr};
use crate::systems::npc::{allied_either_way, Disposition};
use crate::tables::GameTables;
use crate::world::{Uuid, World};
use serde_json::Value;
use std::collections::BTreeMap;

// ------------------------------------------------------------ state

/// One thing an interceptor can find aboard ('outfit:<id>', 'junk:<id>',
/// 'mission:<id>').
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Item {
    /// `Data::outfits` index.
    Outfit(u16),
    /// `Data::cargo_keys` index of the 'junk:<id>' key.
    Junk(CargoKey),
    /// `MissionData::strings` index.
    Mission(MissionText),
}

/// TS `ContrabandScannedComponent`.
#[derive(Clone, Debug, PartialEq)]
pub struct Scanned {
    pub at: f64,
    /// The gövt that found it out.
    pub hostile: Option<u16>,
    /// `found` (absent: `None`).
    pub found: Option<Vec<Item>>,
}

/// The components of the pilot flying `uuid`. `None`: absent. Sets and maps
/// are in insertion order, as the TS's.
#[derive(Clone, Debug, PartialEq)]
pub struct Pilot {
    pub uuid: Uuid,
    /// 'SystemLegalRecords': (`GameTables::law_systems` index, record). One of a sÿst that is not here is only kept. A record may be -0: a new
    /// pilot's is the negative of the chär's status where the gövt's enemies rule.
    pub records: Option<Vec<(Id, f64)>>,
    /// 'CombatRating' `.kills`.
    pub kills: Option<f64>,
    /// 'ActiveRanksComponent': `GameTables::ranks` indices.
    pub ranks: Option<Vec<Id>>,
    /// 'AggressionSuppressGovtsComponent': `Data::govts` indices.
    pub suppress: Option<Vec<u16>>,
    /// 'ContrabandScanned'.
    pub scanned: Option<Scanned>,
    /// 'ControlBitsComponent'.
    pub bits: Option<Vec<u32>>,
    /// 'PlayerNames': pilot, ship (`LawData::strings`).
    pub names: Option<[Option<PilotText>; 2]>,
    /// 'PendingMissionNotices': `LawData::notices` indices.
    pub notices: Option<Vec<NoticeNo>>,
    /// The `CARRIED` components it has: `LawData::carried` indices.
    pub carried: Option<Vec<CarriedNo>>,
}

impl Pilot {
    pub fn new(uuid: Uuid) -> Pilot {
        Pilot { uuid, records: None, kills: None, ranks: None, suppress: None, scanned: None, bits: None, names: None,
            notices: None, carried: None }
    }
}

/// The pilot of the ship `uuid`, whose components are `c`.
#[inline]
pub fn pilot_of<'a>(w: &'a World, uuid: Uuid, c: &Components) -> Option<&'a Pilot> {
    if c.player.is_none() {
        return None;
    }
    w.pilots.iter().find(|p| p.uuid == uuid)
}

/// The pilot of the entity at `i`, made if it has none.
pub fn pilot_mut(w: &mut World, i: usize) -> &mut Pilot {
    let uuid = w.entities[i].uuid;
    let k = w.pilots.iter().position(|p| p.uuid == uuid).unwrap_or_else(|| {
        w.pilots.push(Pilot::new(uuid));
        w.pilots.len() - 1
    });
    &mut w.pilots[k]
}

/// `set.add(x)`.
pub fn set_add<T: PartialEq>(set: &mut Vec<T>, x: T) {
    if !set.contains(&x) {
        set.push(x);
    }
}

/// `add.forEach(x => set.add(x)); del.forEach(x => set.delete(x))`, however long the lists are.
pub fn set_edit<T: Copy + Ord>(set: &mut Vec<T>, add: &[T], del: &[T]) {
    if add.len() + del.len() <= 8 {
        add.iter().for_each(|&x| set_add(set, x));
        del.iter().for_each(|x| { set_remove(set, x); });
        return;
    }
    let mut has: std::collections::BTreeSet<T> = set.iter().copied().collect();
    set.extend(add.iter().filter(|x| has.insert(**x)));
    let del: std::collections::BTreeSet<T> = del.iter().copied().collect();
    set.retain(|x| !del.contains(x));
}

/// `set.delete(x)`.
pub fn set_remove<T: PartialEq>(set: &mut Vec<T>, x: &T) -> bool {
    match set.iter().position(|y| y == x) {
        Some(i) => { set.remove(i); true }
        None => false,
    }
}

// ------------------------------------------------------------ static data

/// The penalties and tolerances of one gövt (parallel to `GameTables::govts`).
#[derive(Clone, Copy, Debug, Default)]
pub struct GovtLaw {
    pub kill: i64,
    pub disable: i64,
    pub board: i64,
    pub smuggle: i64,
    pub scan_fine: f64,
    pub crime_tol: f64,
    pub initial_record: f64,
    pub never_attacks_player: bool,
}

/// A sÿst as the records see it, in id order.
#[derive(Clone, Debug)]
pub struct LawSystem {
    pub id: String,
    pub govt: Option<u16>,
    /// `recordIn` without an entry: the status gövt's initialRecord.
    pub initial_record: f64,
    /// Systems at one position are one place, which has this number.
    pub(crate) place: usize,
    /// Where one can jump from it. (None: the data does not say.)
    pub(crate) links: Option<Vec<u16>>,
}

/// The ränk fields the crimes read.
#[derive(Clone, Debug)]
pub struct Rank {
    pub id: String,
    pub govt: Option<u16>,
    pub weight: f64,
    pub permanent: bool,
    pub wont_attack: bool,
    pub drop_if_crime: bool,
    pub drop_if_destroy: bool,
    pub drop_others: bool,
    pub drop_lower: bool,
    pub battle_assistance: bool,
    pub free_refuel: bool,
    pub always_lands: bool,
}

/// A jünk: its 'junk:<id>' key (`Data::cargo_keys` index) and flags.
#[derive(Clone, Debug, Default)]
pub struct Junk {
    pub key: CargoKey,
    pub scan_mask: u32,
    pub multiplies: bool,
    pub decays: bool,
    /// `junkScanName`.
    pub scan_name: String,
}

/// What a room has of the law (`Data::law`). The rest is the data's (`GameTables::law_systems` and what follows it).
#[derive(Clone, Debug, Default)]
pub struct LawData {
    /// This system's index in `law_systems`.
    pub here: Option<u16>,
    /// `LegalGeography.jumpsFrom(this system)`: (system, jumps).
    pub reach: Vec<(u16, u32)>,
    /// Pilots' names.
    pub strings: Table<PilotText, String>,
    /// PendingMissionNotice values.
    pub notices: Table<NoticeNo, Value>,
    /// Components of the pilots that no system of the slice reads or writes:
    /// (name, JSON) for the digest.
    pub carried: Table<CarriedNo, (&'static str, Value)>,
}

/// Components a pilot carries that nothing here reads or writes: the
/// client's bookkeeping between landings.
pub const CARRIED: &[&str] = &["CronStates", "PendingAutoAbortShips", "ShipPaint", "StoredShips"];

impl LawData {
    pub fn intern(&mut self, s: &str) -> PilotText {
        self.strings.number(s.to_string())
    }
}

fn int(v: &Value, what: &str) -> Result<i64, String> {
    let x = v.as_f64().ok_or_else(|| format!("{}: expected a number, got {}", what, v))?;
    if x.fract() != 0.0 || x.abs() > 1e9 {
        return Err(format!("unsupported in the missions stage: {} is {}", what, x));
    }
    Ok(x as i64)
}

/// The bundle's `law` section.
pub(crate) fn load_tables(b: &Value, data: &mut GameTables) -> Result<(), String> {
    let law = &b["law"];
    let govt = |data: &GameTables, v: &Value, what: &str| -> Result<Option<u16>, String> {
        match v.as_str() {
            None => Ok(None),
            Some(id) => data.govts.iter().position(|g| g.id == id).map(|i| Some(i as u16))
                .ok_or_else(|| format!("{}: unknown gövt {}", what, id)),
        }
    };
    let mut law_govts = Vec::new();
    for g in &data.govts {
        let v = &data.game_data["Govt"][&g.id];
        let n = |k: &str| int(&v[k], &format!("gövt {}.{}", g.id, k));
        law_govts.push(GovtLaw { kill: n("killPenalty")?, disable: n("disablePenalty")?, board: n("boardPenalty")?,
            smuggle: n("smugglePenalty")?, scan_fine: v["scanFine"].as_f64().ok_or("Govt.scanFine")?,
            crime_tol: v["crimeTol"].as_f64().ok_or("Govt.crimeTol")?, initial_record: v["initialRecord"].as_f64().ok_or("Govt.initialRecord")?,
            never_attacks_player: v["flags"]["neverAttacksPlayer"].as_bool() == Some(true) });
    }
    // LegalGeography: by id, systems at one position are one place.
    let mut rows: Vec<(&str, &Value)> = law["systems"].as_array().ok_or("law.systems")?.iter()
        .map(|s| s["id"].as_str().map(|id| (id, s)).ok_or("law.systems.id")).collect::<Result<_, _>>()?;
    rows.sort_by(|a, b| a.0.encode_utf16().cmp(b.0.encode_utf16()));
    let number: BTreeMap<&str, u16> = rows.iter().enumerate().rev().map(|(i, r)| (r.0, i as u16)).collect();
    let independent = data.govts.iter().position(|g| g.id == "nova:128").map(|i| i as u16);
    let mut places: Vec<[u64; 2]> = Vec::new();
    let mut systems = Vec::new();
    for (id, s) in &rows {
        let g = govt(data, &s["govt"], &format!("sÿst {}", id))?;
        let at = [0, 1].map(|k| s["position"][k].as_f64().unwrap_or(f64::NAN) + 0.0).map(f64::to_bits);
        systems.push(LawSystem { id: id.to_string(), govt: g,
            initial_record: g.or(independent).map_or(0.0, |g| law_govts[g as usize].initial_record),
            place: places.iter().position(|p| *p == at).unwrap_or_else(|| { places.push(at); places.len() - 1 }),
            links: s["links"].as_array().map(|l| l.iter().filter_map(|x| number.get(x.as_str()?).copied()).collect()) });
    }
    (data.law_govts, data.law_systems) = (law_govts, systems);
    let mut ranks: Vec<(&str, &Value)> = law["ranks"].as_array().ok_or("law.ranks")?.iter()
        .map(|r| r["id"].as_str().map(|id| (id, r)).ok_or("law.ranks.id")).collect::<Result<_, _>>()?;
    ranks.sort_by(|a, b| a.0.encode_utf16().cmp(b.0.encode_utf16()));
    for (id, r) in ranks {
        let f = |k: &str| r["rankFlags"][k].as_bool() == Some(true);
        let govt = govt(data, &r["affilGovt"], &format!("ränk {}", id))?;
        data.ranks.push(Rank { id: id.to_string(), govt,
            weight: r["weight"].as_f64().ok_or_else(|| format!("ränk {}: weight", id))?, permanent: f("permanent"),
            wont_attack: f("govtShipsWontAttack"), drop_if_crime: f("dropIfCrimeAgainstGovt"),
            drop_if_destroy: f("dropIfDestroyGovtOrAllyShip"), drop_others: f("dropOtherRanksWhenDeactivated"),
            drop_lower: f("dropLowerRanksWhenDeactivated"),
            battle_assistance: f("canRequestBattleAssistance"), free_refuel: f("freeRefuelAndRepair"),
            always_lands: f("canAlwaysLandOnGovtStellars") });
    }
    for o in &data.outfits {
        let v = &data.game_data["Outfit"][&o.id];
        data.outfit_scan.push(m::to_int32(v["scanMask"].as_f64().unwrap_or(0.0)) as u32);
        data.outfit_scrambles.push(v["iffScramblerClass"].as_f64());
    }
    for j in law["junk"].as_array().ok_or("law.junk")? {
        let key = format!("junk:{}", j["id"].as_str().ok_or("law.junk.id")?);
        let mask = m::to_int32(j["scanMask"].as_f64().ok_or("law.junk.scanMask")?) as u32;
        let f = |k: &str| j[k].as_bool() == Some(true);
        let key = data.cargo_key(&key);
        let text = |k: &str| j[k].as_str().ok_or_else(|| format!("law.junk.{k}"));
        let scan_name = super::contraband::scan_name(text("lcName")?, text("name")?);
        data.law_junk.push(Junk { key, scan_mask: mask, scan_name,
            multiplies: f("multiplies"), decays: f("decays") });
    }
    let mut junk = std::mem::take(&mut data.law_junk);
    junk.sort_by_cached_key(|j| data.cargo_keys[j.key].encode_utf16().collect::<Vec<_>>());
    data.law_junk = junk;
    Ok(())
}

/// `LawData::here` and `reach`.
pub(crate) fn load(b: &Value, data: &mut Data) -> Result<(), String> {
    data.law.here = b["system"].as_str().and_then(|id| data.law_system(id));
    let Some(h) = data.law.here else { return Ok(()) };
    // jumpsFrom: breadth first over the places.
    let all = &data.law_systems;
    let mut distance: Vec<Option<u32>> = vec![None; all.len()];
    let mut frontier = vec![all[h as usize].place];
    distance[frontier[0]] = Some(0);
    for n in 1.. {
        let mut next = Vec::new();
        for &p in &frontier {
            for s in all.iter().filter(|s| s.place == p) {
                for &to in s.links.as_ref().ok_or_else(|| format!("sÿst {}: links", s.id))? {
                    let to = all[to as usize].place;
                    if distance[to].is_none() {
                        distance[to] = Some(n);
                        next.push(to);
                    }
                }
            }
        }
        if next.is_empty() {
            break;
        }
        frontier = next;
    }
    data.law.reach = all.iter().enumerate().filter_map(|(k, s)| Some((k as u16, distance[s.place]?))).collect();
    Ok(())
}

// ------------------------------------------------------------ genesis

/// The pilot components of genesis entity `i`, a player's ship.
pub fn parse_genesis(w: &mut World, i: usize, comps: &Value, name: &str, data: &mut Data) -> Result<(), String> {
    let uuid = w.entities[i].uuid;
    let mut p = Pilot::new(uuid);
    let bad = |k: &str, v: &Value| format!("unsupported in the missions stage: {} {} {}", name, k, v);
    let list = |k: &str| -> Result<Option<&Vec<Value>>, String> {
        match comps.get(k) {
            None => Ok(None),
            Some(v) => v.as_array().map(Some).ok_or_else(|| format!("{}: {}", name, k)),
        }
    };
    if let Some(rows) = list("SystemLegalRecords")? {
        p.records = Some(rows.iter().map(|r| {
            let sys = r[0].as_str().map(|s| data.id(data.law_system(s), s)).ok_or_else(|| bad("record", r))?;
            let x = r[1].as_f64().filter(|x| x.fract() == 0.0 && x.abs() <= 32767.0).ok_or_else(|| bad("record", r))?;
            Ok((sys, x))
        }).collect::<Result<_, String>>()?);
    }
    if let Some(v) = comps.get("CombatRating") {
        p.kills = Some(v["kills"].as_f64().ok_or_else(|| bad("CombatRating", v))?);
    }
    if let Some(rows) = list("ActiveRanksComponent")? {
        p.ranks = Some(rows.iter().map(|r| r.as_str().map(|s| data.id(data.rank(s), s)).ok_or_else(|| bad("rank", r)))
            .collect::<Result<_, _>>()?);
    }
    if let Some(rows) = list("AggressionSuppressGovtsComponent")? {
        p.suppress = Some(rows.iter().map(|r| govt_of(data, r).ok_or_else(|| bad("gövt", r))).collect::<Result<_, _>>()?);
    }
    if let Some(rows) = list("ControlBitsComponent")? {
        p.bits = Some(rows.iter().map(|r| bit_of(r).ok_or_else(|| bad("control bit", r))).collect::<Result<_, _>>()?);
    }
    if let Some(v) = comps.get("PlayerNames") {
        p.names = Some([&v["pilot"], &v["ship"]].map(|s| s.as_str().map(|s| data.law.intern(s))));
    }
    if let Some(rows) = list("PendingMissionNotices")? {
        p.notices = Some(rows.iter().map(|r| intern_notice(data, r)).collect());
    }
    if let Some(v) = comps.get("ContrabandScanned") {
        let found = match v.get("found") {
            None => None,
            Some(f) => Some(f.as_array().ok_or_else(|| bad("ContrabandScanned", v))?.iter()
                .map(|s| s.as_str().and_then(|s| item_of(data, s)).ok_or_else(|| bad("ContrabandScanned", s)))
                .collect::<Result<_, _>>()?),
        };
        let hostile = match v.get("hostile") {
            None => None,
            Some(g) => Some(govt_of(data, g).ok_or_else(|| bad("ContrabandScanned", v))?),
        };
        p.scanned = Some(Scanned { at: v["at"].as_f64().ok_or_else(|| bad("ContrabandScanned", v))?, hostile, found });
    }
    for n in CARRIED {
        if let Some(v) = comps.get(*n) {
            p.carried.get_or_insert_default().push(data.law.carried.number((n, v.clone())));
        }
    }
    if p != Pilot::new(uuid) {
        w.pilots.push(p);
    }
    Ok(())
}

pub fn govt_of(data: &Data, v: &Value) -> Option<u16> {
    let id = v.as_str()?;
    data.govts.iter().position(|g| g.id == id).map(|i| i as u16)
}

pub fn bit_of(v: &Value) -> Option<u32> {
    // (Of a JS Set, which has no -0.)
    v.as_f64().filter(|b| b.fract() == 0.0 && (0.0..=u32::MAX as f64).contains(b)).map(|b| b as u32)
}

pub fn intern_notice(data: &mut Data, v: &Value) -> NoticeNo {
    data.law.notices.number(v.clone())
}

/// The item a 'found' key names.
fn item_of(data: &mut Data, key: &str) -> Option<Item> {
    if let Some(id) = key.strip_prefix("outfit:") {
        return data.outfit_index(id).map(Item::Outfit);
    }
    if let Some(id) = key.strip_prefix("mission:") {
        return Some(Item::Mission(data.missions.intern(id)));
    }
    key.starts_with("junk:").then(|| Item::Junk(crate::systems::ship::cargo_key(data, key)))
}

/// The key of an item found aboard.
pub fn item_key(data: &Data, i: Item) -> [&str; 2] {
    match i {
        Item::Outfit(o) => ["outfit:", &data.outfits[o as usize].id],
        Item::Junk(k) => ["", &data.cargo_keys[k]],
        Item::Mission(m) => ["mission:", data.missions.string(m)],
    }
}

// ------------------------------------------------------------ records

/// `recordIn`.
pub fn record_in(data: &Data, records: &[(Id, f64)], sys: u16) -> f64 {
    records.iter().find(|r| r.0 == Id::Here(sys)).map_or(data.law_systems[sys as usize].initial_record, |r| r.1)
}

/// `addRecordIn`. (-0 and 0 are 0, -0 and -0 are -0.)
pub fn add_record(data: &Data, records: &mut Vec<(Id, f64)>, sys: Id, delta: f64) {
    let at = records.iter().position(|r| r.0 == sys);
    // (A sÿst that is not here has no gövt, and begins with 0.)
    let was = at.map_or_else(|| sys.here().map_or(0.0, |k| data.law_systems[k as usize].initial_record), |k| records[k].1);
    let x = detmath::js_max(-32767.0, detmath::js_min(32767.0, was + delta));
    match at {
        Some(k) => records[k].1 = x,
        None => records.push((sys, x)),
    }
}

/// 'kill' | 'disable' | 'board'.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Crime { Kill, Disable, Board }

/// `scaledPenalty`: `trunc(field * 13^jumps / 20^jumps)`, exact.
fn scaled_penalty(field: i64, jumps: u32) -> i64 {
    if jumps == 0 || field == 0 {
        return field;
    }
    // |field| <= 1e9 (`load`) and 0.65^50 * 1e9 < 1.
    if jumps >= 50 {
        return 0;
    }
    let mut n = Big::from(field.unsigned_abs());
    let mut d = Big::from(1);
    for _ in 0..jumps {
        n.mul(13);
        d.mul(20);
    }
    let q = n.div_small(&d) as i64;
    if field < 0 { -q } else { q }
}

/// A 256-bit natural number (little-endian limbs): 1e9 * 13^49 and 20^49
/// fit.
#[derive(Clone, Copy, PartialEq, Eq)]
struct Big([u64; 4]);

impl Big {
    fn from(x: u64) -> Big {
        Big([x, 0, 0, 0])
    }
    fn mul(&mut self, k: u64) {
        let mut carry = 0u128;
        for l in &mut self.0 {
            let x = *l as u128 * k as u128 + carry;
            *l = x as u64;
            carry = x >> 64;
        }
        assert!(carry == 0, "scaledPenalty overflow");
    }
    fn at_least(&self, o: &Big) -> bool {
        self.0.iter().rev().cmp(o.0.iter().rev()).is_ge()
    }
    fn sub(&mut self, o: &Big) {
        let mut borrow = false;
        for (a, b) in self.0.iter_mut().zip(o.0) {
            let (x, p) = a.overflowing_sub(b);
            let (x, q) = x.overflowing_sub(borrow as u64);
            *a = x;
            borrow = p || q;
        }
    }
    /// The quotient by `d`, below 2^31 here.
    fn div_small(mut self, d: &Big) -> u64 {
        let mut q = 0;
        for bit in (0..31).rev() {
            let mut t = *d;
            // (d * 2^bit fits: d < 2^212.)
            t.mul(1 << bit);
            if self.at_least(&t) {
                self.sub(&t);
                q |= 1 << bit;
            }
        }
        q
    }
}

fn field(g: &GovtLaw, c: Crime) -> i64 {
    match c {
        Crime::Kill => g.kill,
        Crime::Disable => g.disable,
        Crime::Board => g.board,
    }
}

/// `crimeRecordChange` in a system of `owner`.
fn crime_record_change(data: &Data, victim: u16, owner: Option<u16>, crimes: &[Crime], jumps: u32) -> i64 {
    let sum = |g: u16, f: fn(i64) -> i64| crimes.iter()
        .map(|&c| f(scaled_penalty(field(&data.law_govts[g as usize], c), jumps))).sum::<i64>();
    let Some(owner) = owner else {
        return -sum(victim, |x| x / 2 / 2);
    };
    if allied_either_way(&data.govts[victim as usize], &data.govts[owner as usize]) {
        return -sum(victim, |x| x);
    }
    sum(owner, |x| x / 2)
}

/// `chargeCrime`: `crimes` against a ship of gövt `victim`, on the ship
/// `root`. Nothing on a ship that is no pilot's.
pub fn charge_crime(w: &mut World, data: &Data, root: Uuid, victim: u16, crimes: &[Crime]) {
    charge_records(w, data, root, victim, crimes);
    let Some(p) = w.pilots.iter_mut().find(|p| p.uuid == root) else { return };
    let Some(ranks) = p.ranks.as_mut().filter(|r| !r.is_empty()) else { return };
    let mut dropped = false;
    for &c in crimes {
        dropped |= revoke_ranks_for_crime(data, ranks, victim, c);
    }
    if dropped {
        p.suppress = Some(suppress_aggression_govts(data, ranks));
    }
}

/// `applyCrime`: `charge_crime` on the records alone.
pub fn charge_records(w: &mut World, data: &Data, root: Uuid, victim: u16, crimes: &[Crime]) {
    let Some(p) = w.pilots.iter_mut().find(|p| p.uuid == root) else { return };
    if let (Some(records), Some(_)) = (p.records.as_mut(), data.law.here) {
        for &(sys, jumps) in &data.law.reach {
            let delta = crime_record_change(data, victim, data.law_systems[sys as usize].govt, crimes, jumps);
            if delta != 0 {
                add_record(data, records, Id::Here(sys), delta as f64);
            }
        }
    }
}

/// rank_logic.ts `revokeRanksForCrime`. Returns whether a rank fell.
fn revoke_ranks_for_crime(data: &Data, active: &mut Vec<Id>, victim: u16, crime: Crime) -> bool {
    // (One that the data lack has no gövt, and no crime touches it.)
    let mut ids: Vec<u16> = active.iter().filter_map(|r| r.here()).collect();
    ids.sort_unstable(); // `GameTables::ranks` is in id order
    let mut any = false;
    for id in ids {
        if !active.contains(&Id::Here(id)) {
            continue;
        }
        let r = &data.ranks[id as usize];
        let Some(g) = r.govt.filter(|_| !r.permanent) else { continue };
        let against_govt = g == victim;
        let against_ally = !against_govt
            && data.govts[g as usize].allies.iter().any(|a| data.govts[victim as usize].classes.contains(a));
        if (r.drop_if_crime && against_govt)
            || (r.drop_if_destroy && crime != Crime::Board && (against_govt || against_ally)) {
            deactivate_rank(data, active, id);
            any = true;
        }
    }
    any
}

/// rank_logic.ts `deactivateRank`, of an active rank.
fn deactivate_rank(data: &Data, active: &mut Vec<Id>, id: u16) {
    set_remove(active, &Id::Here(id));
    let source = &data.ranks[id as usize];
    if !source.drop_others && !source.drop_lower {
        return;
    }
    active.retain(|k| {
        let Some(k) = k.here() else { return true };
        let c = &data.ranks[k as usize];
        let falls = k != id && !c.permanent && source.govt.is_some() && c.govt == source.govt;
        !(falls && (source.drop_others || c.weight < source.weight))
    });
}

/// rank_logic.ts `suppressAggressionGovts`: by weight, then id.
fn suppress_aggression_govts(data: &Data, active: &[Id]) -> Vec<u16> {
    let mut ranks: Vec<u16> = active.iter().filter_map(|r| r.here()).collect();
    ranks.sort_by(|&a, &b| {
        let d = data.ranks[b as usize].weight - data.ranks[a as usize].weight;
        d.partial_cmp(&0.0).unwrap_or(std::cmp::Ordering::Equal).then(a.cmp(&b))
    });
    let mut govts = Vec::new();
    for r in ranks.iter().map(|&r| &data.ranks[r as usize]) {
        if let Some(g) = r.govt.filter(|_| r.wont_attack) {
            set_add(&mut govts, g);
        }
    }
    govts
}

/// KillCreditSystem's part for the pilot `root`: the rating of a ship of
/// this strength.
pub fn credit_kill(w: &mut World, root: Uuid, strength: f64) {
    if let Some(k) = w.pilots.iter_mut().find(|p| p.uuid == root).and_then(|p| p.kills.as_mut()) {
        *k += detmath::js_max(0.0, (strength / 5.0).floor());
    }
}

// ------------------------------------------------------------ dispositions

/// local_law.ts `enforcesHere`.
pub fn enforces_here(data: &Data, me: u16) -> bool {
    data.govts[me as usize].attacks_player_if_criminal
        || data.ai2.system_owner.is_some_and(|o| data.govt_allied(me, o))
}

/// local_law.ts `criminalHere`.
fn criminal_here(data: &Data, me: u16, records: &[(Id, f64)]) -> bool {
    let Some(here) = data.law.here else { return false };
    enforces_here(data, me)
        && record_in(data, records, here) < -detmath::js_max(0.0, data.law_govts[me as usize].crime_tol)
}

/// iff_scrambler.ts `scramblerFools`.
fn scrambler_fools(data: &Data, me: u16, outfits: Option<&[(u16, f64)]>) -> bool {
    outfits.is_some_and(|o| o.iter().any(|&(o, n)| n > 0.0
        && data.outfit_scrambles[o as usize].is_some_and(|c| data.govts[me as usize].classes.contains(&c))))
}

/// govt_disposition.ts `govtDispositionTo` of gövt `me` toward the ship
/// `other`, with its pilot's records as `recordsSeenBy` them, ranks and
/// contraband.
pub(crate) fn disposition_to(w: &World, data: &Data, me: Option<u16>, other: Uuid, oc: &Components) -> Disposition {
    let base = data.govt_disp(me, oc.govt);
    let (Some(me), Some(p)) = (me, pilot_of(w, other, oc)) else { return base };
    if p.suppress.as_ref().is_some_and(|s| s.contains(&me)) {
        return if base == Disposition::Enemy { Disposition::Neutral } else { base };
    }
    if base != Disposition::Enemy && !data.law_govts[me as usize].never_attacks_player
        && is_wanted(w, data, me, other, oc) {
        return Disposition::Enemy;
    }
    base
}

/// Whether gövt `me` has something against the pilot of `other`: its record
/// here (`criminalHere` of what `recordsSeenBy` them) or what a scan found.
pub fn is_wanted(w: &World, data: &Data, me: u16, other: Uuid, oc: &Components) -> bool {
    pilot_of(w, other, oc).is_some_and(|p| p.scanned.as_ref().is_some_and(|s| s.hostile == Some(me))
        || p.records.as_ref().is_some_and(|r| criminal_here(data, me, r)
            && !scrambler_fools(data, me, w.parts(oc).and_then(|p| p.outfits_in(w.spill())))))
}

/// The active ranks of the pilot of `uuid` that have a gövt, with it.
fn active_ranks<'a>(w: &'a World, data: &'a Data, uuid: Uuid, c: &Components) -> impl Iterator<Item = (u16, &'a Rank)> {
    pilot_of(w, uuid, c).and_then(|p| p.ranks.as_ref()).into_iter().flatten()
        .filter_map(|r| r.here()).map(|r| &data.ranks[r as usize]).filter_map(|r| Some((r.govt?, r)))
}

/// `ranksAllowLanding` on a stellar of `govt`.
pub fn ranks_allow_landing(w: &World, data: &Data, uuid: Uuid, c: &Components, govt: Option<u16>) -> bool {
    let Some(govt) = govt else { return false };
    active_ranks(w, data, uuid, c).any(|(g, r)| r.always_lands && (g == govt
        || allied_either_way(&data.govts[g as usize], &data.govts[govt as usize])))
}

/// What the ranks ask of a ship of `govt`: `ranksAllowAssistance`,
/// `ranksGiveFreeFuel`.
pub fn ranks_help(w: &World, data: &Data, uuid: Uuid, c: &Components, govt: Option<u16>) -> (bool, bool) {
    let Some(govt) = govt else { return (false, false) };
    active_ranks(w, data, uuid, c).fold((false, false), |(assists, fuels), (g, r)| (
        assists || (r.battle_assistance && g == govt),
        fuels || (r.free_refuel && (g == govt
            || allied_either_way(&data.govts[g as usize], &data.govts[govt as usize])))))
}

/// CombatRating of the ship `uuid` (0: it has none).
pub fn rating_of(w: &World, uuid: Option<Uuid>) -> f64 {
    uuid.filter(|_| !w.pilots.is_empty()).and_then(|u| w.get(u)).and_then(|e| pilot_of(w, e.uuid, &e.c))
        .and_then(|p| p.kills).unwrap_or(0.0)
}

/// `has(LegalRecordsComponent)`: what an NPC takes for a player's ship.
#[inline]
pub fn has_records(w: &World, uuid: Uuid, c: &Components) -> bool {
    pilot_of(w, uuid, c).is_some_and(|p| p.records.is_some())
}

// ------------------------------------------------------------ calendar.ts

fn leap(y: f64) -> bool {
    (y % 4.0 == 0.0 && y % 100.0 != 0.0) || y % 400.0 == 0.0
}
pub(crate) fn days_in_month(m: f64, y: f64) -> f64 {
    const DAYS: [f64; 12] = [31.0, 28.0, 31.0, 30.0, 31.0, 30.0, 31.0, 31.0, 30.0, 31.0, 30.0, 31.0];
    if m == 2.0 && leap(y) {
        return 29.0;
    }
    if (1.0..=12.0).contains(&m) { DAYS[m as usize - 1] } else { 30.0 }
}
pub(crate) fn days_before_year(y: f64) -> f64 {
    y * 365.0 + ((y + 3.0) / 4.0).floor() - ((y + 99.0) / 100.0).floor() + ((y + 399.0) / 400.0).floor()
}
/// The furthest a date or a step of one may be from 0, years and days alike:
/// far beyond it a day is less than an f64 can add, and `add_days` (TS's too)
/// never ends.
pub const MAX_DAYS: f64 = 1e6;
/// calendar.ts `addDays` ([year, month, day]).
pub fn add_days(date: [f64; 3], days: f64) -> [f64; 3] {
    let n = crate::systems::player::day_number(date) + days;
    let mut year = (n / 146097.0 * 400.0).floor();
    while days_before_year(year + 1.0) <= n {
        year += 1.0;
    }
    while days_before_year(year) > n {
        year -= 1.0;
    }
    let mut left = n - days_before_year(year);
    let mut month = 1.0;
    while left >= days_in_month(month, year) {
        left -= days_in_month(month, year);
        month += 1.0;
    }
    [year, month, left + 1.0]
}

// ------------------------------------------------------------ snapshots

fn put_list<T: Copy>(w: &mut Wr, l: &[T]) {
    w.raw(&(l.len() as u32));
    w.more(std::mem::size_of_val(l));
    for x in l {
        w.raw(x);
    }
}
fn get_list<T: Copy>(r: &mut Rd) -> Vec<T> {
    let n = r.raw::<u32>() as usize;
    r.more(n * size_of::<T>());
    (0..n).map(|_| r.raw()).collect()
}
fn put_opt_list<T: Copy>(w: &mut Wr, l: &Option<Vec<T>>) {
    w.raw(&l.is_some());
    if let Some(l) = l {
        put_list(w, l);
    }
}
fn get_opt_list<T: Copy>(r: &mut Rd) -> Option<Vec<T>> {
    r.raw::<bool>().then(|| get_list(r))
}

/// `World::pilots`. Destructured without `..`: a new field must be written
/// here and read in `get_pilots`.
pub(crate) fn put_pilots(w: &mut Wr, pilots: &[Pilot]) {
    w.more(4);
    w.raw(&(pilots.len() as u32));
    for Pilot { uuid, records, kills, ranks, suppress, scanned, bits, names, notices, carried } in pilots {
        w.more(0);
        w.raw(uuid);
        w.raw(kills);
        w.raw(names);
        put_opt_list(w, records);
        put_opt_list(w, ranks);
        put_opt_list(w, suppress);
        put_opt_list(w, bits);
        put_opt_list(w, notices);
        put_opt_list(w, carried);
        w.raw(&scanned.is_some());
        if let Some(Scanned { at, hostile, found }) = scanned {
            w.raw(at);
            w.raw(hostile);
            put_opt_list(w, found);
        }
    }
    w.more(0);
}

pub(crate) fn get_pilots(r: &mut Rd, into: &mut Vec<Pilot>) {
    into.clear();
    r.more(4);
    for _ in 0..r.raw::<u32>() {
        r.more(0);
        // Struct fields are evaluated in the order written: `put_pilots`'.
        into.push(Pilot {
            uuid: r.raw(), kills: r.raw(), names: r.raw(),
            records: get_opt_list(r), ranks: get_opt_list(r), suppress: get_opt_list(r), bits: get_opt_list(r),
            notices: get_opt_list(r), carried: get_opt_list(r),
            scanned: r.raw::<bool>().then(|| Scanned { at: r.raw(), hostile: r.raw(), found: get_opt_list(r) }),
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// system_records_test.ts: 0.65 a jump, cut to a whole number.
    #[test]
    fn penalties_fall_with_distance() {
        assert_eq!([0, 1, 2, 3].map(|n| scaled_penalty(400, n)), [400, 260, 169, 109]);
        assert_eq!(scaled_penalty(-7, 1), -4);
        assert_eq!(scaled_penalty(32767, 24), (32767.0f64 * 0.65f64.powi(24)) as i64);
        assert_eq!((scaled_penalty(1_000_000_000, 48), scaled_penalty(1_000_000_000, 60)), (1, 0));
    }

    #[test]
    fn days() {
        assert_eq!(add_days([1100.0, 2.0, 28.0], 1.0), [1100.0, 3.0, 1.0]);
        assert_eq!(add_days([1200.0, 2.0, 28.0], 1.0), [1200.0, 2.0, 29.0]);
        assert_eq!(add_days([1177.0, 12.0, 31.0], 1.0), [1178.0, 1.0, 1.0]);
        assert_eq!(add_days([1177.0, 6.0, 5.0], 146097.0), [1577.0, 6.0, 5.0]);
    }
}
