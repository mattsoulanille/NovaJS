//! What a pilot's client tells the simulation of its missions: the
//! `acceptMission`, `refuseMission`, `abortMission`, `missionSetString`,
//! `nebulaExplored` and `stellarSetString` input records
//! (missions/mission_accept.ts, mission_set_string_record.ts,
//! nebula_explored_record.ts, encounters/tribute.ts
//! `applyStellarSetString`), the ships they bring, and
//! mission_ship_release.ts and MissionSystemMove (mission_ship_change.ts).
//!
//! The client has resolved the control strings: a record carries their
//! effects as deltas. A special ship comes as its encoded entity (crate::systems::player::arrival).

use crate::reused::{CargoKey, Id, MissionText, NoticeNo, PilotText, SpobNo};
use super::state::*;
use super::{log_mut, log_split, num, opt, parse_mission, text};
use crate::data::Data;
use crate::events::Event;
use crate::groups::{NpcExtra, PlayerState};
use crate::spill::{List, Pool};
use crate::systems::ai2::HoldReason;
use crate::systems::escorts::EscortState;
use crate::systems::reputation::{self as law, pilot_mut, set_edit};
use crate::systems::{combat, npc, ship};
use crate::systems::player::arrival::{Arrival, By};
use crate::systems::player::world_input::not_of_the_system;
use crate::world::{Uuid, World};
use detmath as m;
use serde_json::Value;
use std::sync::Arc;

/// mission_ship_release.ts.
const ABORTED_ESCORT_DEPART_MS: f64 = 11_000.0;
const BEHAV_PROTECT_PLAYER: f64 = 1.0;
/// player_names.ts MAX_PLAYER_NAME_LENGTH.
const MAX_SHIP_NAME: usize = 31;

/// The input kinds of this module.
pub const KINDS: [&str; 6] = ["acceptMission", "refuseMission", "abortMission", "missionSetString", "nebulaExplored",
    "stellarSetString"];

/// `offeredByFate`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Fate { Replace, Leave }

/// TS `SetStringEffects`. (An absent list or delta does nothing.)
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Effects {
    ended: Vec<MissionText>,
    pub(crate) started: Vec<(MissionText, Prepared)>,
    credits: f64,
    date: f64,
    bits_set: Vec<u32>,
    bits_cleared: Vec<u32>,
    ranks_granted: Vec<Id>,
    ranks_revoked: Vec<Id>,
    suppress_added: Vec<u16>,
    suppress_removed: Vec<u16>,
    records: Vec<(Id, f64)>,
    pub(crate) cargo: Vec<(CargoKey, f64)>,
    pub(crate) outfits: Vec<(u16, f64)>,
    /// `shipChange`: the shïp that the pilot is in from now on, with what outfits that leaves.
    hull: Option<u32>,
    /// Sanitized (`LawData::strings`).
    ship_name: Option<PilotText>,
    /// `moveToSystem`: the system's id, and `keepCoordinates`.
    moves: Option<(Box<str>, bool)>,
    pub(crate) ships: Vec<Arc<Arrival>>,
}

/// One record. Missions are `MissionData::strings` indices.
#[derive(Clone, Debug, PartialEq)]
pub enum MissionInput {
    Accept { id: MissionText, mission: Option<Prepared>, auto_aborted: bool, offered_by: Option<Uuid>, fate: Option<Fate>,
        effects: Effects, ships: Vec<Arc<Arrival>> },
    Refuse(Effects),
    Abort { id: MissionText, effects: Effects },
    SetString { id: MissionText, ship_done: bool, notices: Vec<NoticeNo>, effects: Effects },
    Nebula(Effects),
    Stellar { seq: f64, planet: SpobNo, effects: Effects },
}

impl Effects {
    /// The ships it brings.
    pub(crate) fn ships(&self) -> &[Arc<Arrival>] {
        &self.ships
    }
}

impl MissionInput {
    /// An acceptance's own ships.
    pub(crate) fn accepted_ships(&self) -> &[Arc<Arrival>] {
        if let MissionInput::Accept { ships, .. } = self { ships } else { &[] }
    }

    pub(crate) fn effects(&self) -> &Effects {
        match self {
            MissionInput::Accept { effects, .. } | MissionInput::Refuse(effects) | MissionInput::Abort { effects, .. }
            | MissionInput::SetString { effects, .. } | MissionInput::Nebula(effects)
            | MissionInput::Stellar { effects, .. } => effects,
        }
    }
}

// ------------------------------------------------------------ parsing

const EFFECTS: &[&str] = &["creditsDelta", "dateDelta", "bitsSet", "bitsCleared", "ranksGranted", "ranksRevoked",
    "suppressGovtsAdded", "suppressGovtsRemoved", "outfitsDelta", "cargoDelta", "missionsStarted", "missionsEnded",
    "startedMissionShips", "recordsDelta", "shipChange", "moveToSystem", "shipName"];

fn only(v: &Value, what: &str, own: &[&str], effects: bool) -> Result<(), String> {
    for k in v.as_object().ok_or_else(|| format!("{}: not an object", what))?.keys() {
        if !own.contains(&k.as_str()) && !(effects && EFFECTS.contains(&k.as_str())) {
            return Err(format!("unsupported in the missions stage: {}.{}", what, k));
        }
    }
    Ok(())
}

/// The input of kind `kind`, one of `KINDS`.
pub fn parse(kind: &str, v: &Value, data: &mut Data) -> Result<MissionInput, String> {
    if !data.stage.has_missions() {
        return Err(format!("unsupported in the {} stage: input kind {:?} (missions stage only)", data.stage.name(), kind));
    }
    let id = |v: &Value, data: &mut Data| Ok::<MissionText, String>(data.missions.intern(&text(&v["missionId"], kind)?));
    match kind {
        "acceptMission" => {
            let v = &v["accepted"];
            only(v, kind, &["missionId", "mission", "autoAborted", "offeredBy", "offeredByFate", "ships"], true)?;
            let key = text(&v["missionId"], kind)?;
            let auto_aborted = v["autoAborted"].as_bool() == Some(true);
            if crate::intake::nullable(v, "mission", kind)?.is_null() && !auto_aborted {
                return Err(format!("{}: {} has no mission", kind, key).into());
            }
            let id = id(v, data)?;
            let offered_by = opt(&v["offeredBy"], kind, text)?.map(|x| data.input_uuid(&x));
            if let Some(o) = offered_by.filter(|_| v["offeredByFate"] == "replace") {
                not_of_the_system(data, o, "acceptMission in the place")?;
            }
            let effects = effects(v, kind, data)?;
            Ok(MissionInput::Accept {
                id,
                mission: opt(&v["mission"], kind, |x, _| Ok(x.clone()))?
                    .map(|x| parse_mission(&key, &x, &format!("{} {}", kind, key), data)).transpose()?,
                auto_aborted,
                offered_by,
                fate: opt(&v["offeredByFate"], kind, |x, w| match x.as_str() {
                    Some("replace") => Ok(Fate::Replace),
                    Some("leave") => Ok(Fate::Leave),
                    _ => Err(format!("{}: offeredByFate {}", w, x)),
                })?,
                ships: ships(&v["ships"], kind, data)?,
                effects,
            })
        }
        "refuseMission" => {
            let v = &v["refused"];
            only(v, kind, &["missionId", "offeredBy"], true)?;
            Ok(MissionInput::Refuse(effects(v, kind, data)?))
        }
        "abortMission" => {
            let v = &v["aborted"];
            only(v, kind, &["missionId"], true)?;
            Ok(MissionInput::Abort { id: id(v, data)?, effects: effects(v, kind, data)? })
        }
        "missionSetString" => {
            let v = &v["record"];
            only(v, kind, &["missionId", "kind", "notices"], true)?;
            let ship_done = match v["kind"].as_str() {
                Some("shipDone") => true,
                Some("failure") => false,
                _ => return Err(format!("{}: kind {}", kind, v["kind"]).into()),
            };
            Ok(MissionInput::SetString { id: id(v, data)?, ship_done,
                notices: v["notices"].as_array().into_iter().flatten().map(|n| law::intern_notice(data, n)).collect(),
                effects: effects(v, kind, data)? })
        }
        "nebulaExplored" => {
            let v = &v["record"];
            only(v, kind, &["nebulaId", "bitsSet", "bitsCleared"], false)?;
            Ok(MissionInput::Nebula(effects(v, kind, data)?))
        }
        "stellarSetString" => {
            let v = &v["record"];
            only(v, kind, &["seq", "planetId"], true)?;
            Ok(MissionInput::Stellar { seq: num(&v["seq"], kind)?, planet: data.player.spob(&text(&v["planetId"], kind)?),
                effects: effects(v, kind, data)? })
        }
        k => Err(format!("unknown mission input {:?}", k).into()),
    }
}

/// A list of AcceptedMissionShips.
fn ships(v: &Value, what: &str, data: &mut Data) -> Result<Vec<Arc<Arrival>>, String> {
    v.as_array().into_iter().flatten().map(|s| {
        let uuid = s["uuid"].as_str().ok_or_else(|| format!("{}: a ship without uuid", what))?;
        Ok(Arrival::read(uuid, &s["entity"], By::Mission, data).into())
    }).collect()
}

fn rows<'a>(v: &'a Value, k: &str) -> impl Iterator<Item = &'a Value> {
    v[k].as_array().into_iter().flatten()
}

/// The effects in a record of another module, whose own keys are `own`.
pub fn parse_effects(v: &Value, what: &str, own: &[&str], data: &mut Data) -> Result<Effects, String> {
    only(v, what, own, true)?;
    effects(v, what, data)
}

fn effects(v: &Value, what: &str, data: &mut Data) -> Result<Effects, String> {
    let mut e = effects_alone(v, what, data)?;
    e.ships = ships(&v["startedMissionShips"], what, data)?;
    Ok(e)
}

fn effects_alone(v: &Value, what: &str, data: &mut Data) -> Result<Effects, String> {
    let bad = |k: &str, x: &Value| format!("unsupported in the missions stage: {}.{} {}", what, k, x);
    // (`rows` would take a list that is none for an empty one.)
    let lists = ["bitsSet", "bitsCleared", "ranksGranted", "ranksRevoked", "suppressGovtsAdded", "suppressGovtsRemoved", "recordsDelta", "cargoDelta",
        "outfitsDelta", "missionsEnded", "missionsStarted", "startedMissionShips"];
    if let Some(k) = lists.iter().find(|k| !(v[**k].is_null() || v[**k].is_array())) {
        return Err(bad(k, &v[*k]));
    }
    let ships: usize = ["ships", "startedMissionShips"].iter().map(|k| v[k].as_array().map_or(0, |s| s.len())).sum();
    if ships > crate::intake::MAX_SPECIAL_SHIPS {
        return Err(format!("unsupported: {}: {} special ships, at most {}", what, ships, crate::intake::MAX_SPECIAL_SHIPS));
    }
    // (A shïp that is not in the data changes nothing, and the rest is done: applyShipChange.)
    let hull = opt(&v["shipChange"], what, |x, w| text(&x["shipId"], w))?.and_then(|id| data.ship_at(&id));
    if let Some(why) = hull.and_then(|h| data.hull_support[h].as_ref()) {
        return Err(why.clone());
    }
    let mut e = Effects {
        credits: opt(&v["creditsDelta"], what, num)?.unwrap_or(0.0),
        date: opt(&v["dateDelta"], what, num)?.unwrap_or(0.0),
        moves: opt(&v["moveToSystem"], what, |x, w| Ok((text(&x["systemId"], w)?.into(), x["keepCoordinates"].as_bool() == Some(true))))?,
        hull: hull.map(|h| h as u32),
        ..Default::default()
    };
    if e.date.fract() != 0.0 || e.date.abs() > law::MAX_DAYS {
        return Err(bad("dateDelta", &v["dateDelta"]));
    }
    for (k, into) in [("bitsSet", &mut e.bits_set), ("bitsCleared", &mut e.bits_cleared)] {
        for b in rows(v, k) {
            into.push(law::bit_of(b).ok_or_else(|| bad(k, b))?);
        }
    }
    for (k, into) in [("ranksGranted", &mut e.ranks_granted), ("ranksRevoked", &mut e.ranks_revoked)] {
        for r in rows(v, k) {
            into.push(r.as_str().map(|r| data.id(data.rank(r), r)).ok_or_else(|| bad(k, r))?);
        }
    }
    for (k, into) in [("suppressGovtsAdded", &mut e.suppress_added), ("suppressGovtsRemoved", &mut e.suppress_removed)] {
        for g in rows(v, k) {
            into.push(law::govt_of(data, g).ok_or_else(|| bad(k, g))?);
        }
    }
    for r in rows(v, "recordsDelta") {
        let sys = r[0].as_str().map(|s| data.id(data.law_system(s), s));
        let delta = r[1].as_f64().filter(|x| x.fract() == 0.0 && x.abs() < 1e9);
        let (Some(sys), Some(delta)) = (sys, delta) else { return Err(bad("recordsDelta", r)) };
        e.records.push((sys, delta));
    }
    for r in rows(v, "cargoDelta") {
        e.cargo.push((ship::cargo_key(data, &text(&r[0], what)?), num(&r[1], what)?));
    }
    for r in rows(v, "outfitsDelta") {
        let o = r[0].as_str().and_then(|o| data.outfit_index(o)).ok_or_else(|| bad("outfitsDelta", r))?;
        let delta = num(&r[1], what)?;
        crate::intake::count(delta.abs(), crate::intake::MAX_OWNED, "of an oütf at once")?;
        // (Taking away what is not ported does nothing, as in TS.)
        if let Some(why) = data.outfit_verdicts()[o as usize].as_ref().filter(|_| delta > 0.0) {
            return Err(format!("{}: {}", bad("outfitsDelta", r), why));
        }
        if delta > 0.0 {
            crate::systems::player::outfits::bring(data, o)?;
        }
        e.outfits.push((o, delta));
    }
    for r in rows(v, "missionsEnded") {
        e.ended.push(data.missions.intern(&text(r, what)?));
    }
    for r in rows(v, "missionsStarted") {
        let key = text(&r[0], what)?;
        let p = parse_mission(&key, &r[1], &format!("{}.missionsStarted {}", what, key), data)?;
        e.started.push((data.missions.intern(&key), p));
    }
    if let Some(n) = opt(&v["shipName"], what, text)? {
        e.ship_name = Some(data.law.intern(&sanitize_ship_name(&n)));
    }
    Ok(e)
}

/// player_names.ts `sanitizeShipName`.
pub(crate) fn sanitize_ship_name(raw: &str) -> String {
    let stripped = |c: &char| !matches!(*c, '\u{0}'..='\u{1f}' | '\u{7f}'..='\u{9f}' | '\u{200e}' | '\u{200f}'
        | '\u{2028}' | '\u{2029}' | '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}' | '\u{feff}');
    // (What trim() takes off beyond Rust's White_Space, U+FEFF, is stripped;
    // what it leaves, U+0085, is too.)
    let cleaned: String = raw.chars().filter(stripped).collect();
    cleaned.trim().chars().take(MAX_SHIP_NAME).collect::<String>().trim().to_string()
}

// ------------------------------------------------------------ applying

/// Applies `input` to the ship at `i`, its peer's. `barred`: which ships of an acceptance
/// the peer may not bring in.
pub fn apply(w: &mut World, data: &Data, i: usize, input: &MissionInput, barred: &[usize]) {
    let uuid = w.entities[i].uuid;
    match input {
        MissionInput::Accept { id, mission, auto_aborted, offered_by, fate, effects, ships } => {
            let Some(log) = log_of(w, i) else { return };
            if log.find(data, *id).is_some() {
                return;
            }
            let offering = offered_by.and_then(|o| w.index_of(o));
            if offering.is_some_and(|o| mission_of(w, &w.entities[o].c).is_some_and(|s| s.offer_spent.is_some())) {
                return;
            }
            if *auto_aborted {
                if offering.is_none() {
                    return;
                }
            } else {
                let (log, s) = log_split(w, i);
                if log.n as usize >= MAX_MISSIONS {
                    return;
                }
                log.start(mission.as_ref().expect("an accepted mission"), s);
            }
            list_deltas(w, data, i, effects);
            if let Some(o) = offering {
                w.group_or_insert::<MissionState>(o).offer_spent = Some(*id);
                if let Some(x) = w.group_mut::<NpcExtra>(o) {
                    x.system_hold = None;
                }
            }
            apply_effects(w, data, uuid, effects);
            let ships: Vec<&Arc<Arrival>> = ships.iter().enumerate().filter(|s| !barred.contains(&s.0)).map(|s| s.1).collect();
            for s in &ships {
                // (Over one of theirs that has its uuid.)
                let Some(k) = insert_ship(w, data, s) else { continue };
                if *auto_aborted {
                    if let Some(ship) = w.group_mut::<MissionState>(k).and_then(|m| m.ship.as_mut()) {
                        ship.untethered = true;
                    }
                }
            }
            if let (Some(o), Some(fate)) = (*offered_by, *fate) {
                offering_ship_fate(w, data, o, fate, ships.first().map(|s| s.uuid));
            }
        }
        MissionInput::Refuse(e) | MissionInput::Nebula(e) => in_flight(w, data, i, e),
        MissionInput::Abort { id, effects } => {
            if end_mission(w, data, i, *id, |_| true) {
                in_flight(w, data, i, effects);
            }
        }
        MissionInput::SetString { id, ship_done, notices, effects } => {
            let ran = if *ship_done {
                let Some(k) = log_of(w, i).and_then(|l| l.find(data, *id)) else { return };
                let mission = &mut log_mut(w, i).missions[k];
                let owed = ship_done_owed(mission);
                if owed {
                    mission.on_ship_done_run = Some(true);
                }
                owed
            } else {
                end_mission(w, data, i, *id, failure_owed)
            };
            if !ran {
                return;
            }
            if !notices.is_empty() {
                pilot_mut(w, i).notices.get_or_insert_default().extend(notices);
            }
            in_flight(w, data, i, effects);
        }
        MissionInput::Stellar { seq, planet, effects } => {
            if crate::systems::player::hail::take_owed(w, i, *seq, *planet) {
                in_flight(w, data, i, effects);
            }
        }
    }
}

/// `get(MissionsComponent)` of the entity at `i`.
fn log_of(w: &World, i: usize) -> Option<&MissionLog> {
    mission_of(w, &w.entities[i].c)?.log.as_ref()
}

/// `shipDoneOwed`. (Its fields are false without an objective.)
fn ship_done_owed(m: &Mission) -> bool {
    m.ship_done_pending && m.on_ship_done_run != Some(true) && m.auto_abort_pending != Some(true)
}
/// `failureOwed`.
fn failure_owed(m: &Mission) -> bool {
    (m.lost == Some(true) || m.failed) && m.auto_abort_pending != Some(true) && !ship_done_owed(m)
}

/// Ends mission `id` of the ship at `i`, if it holds it and `may`: its ships
/// are let go. Returns whether it did.
fn end_mission(w: &mut World, data: &Data, i: usize, id: MissionText, may: fn(&Mission) -> bool) -> bool {
    let Some(log) = log_of(w, i) else { return false };
    let Some(k) = log.find(data, id).filter(|&k| may(&log.missions[k])) else { return false };
    let objective = data.missions.defs[log.missions[k].def].objective.as_ref();
    release_ships(w, w.entities[i].uuid, id, objective.map(|o| o.behavior));
    let (log, s) = log_split(w, i);
    log.remove(k, s);
    true
}

/// `applyMissionListDeltas` on the ship at `i`, which holds a log.
fn list_deltas(w: &mut World, data: &Data, i: usize, e: &Effects) {
    let (log, s) = log_split(w, i);
    for &id in &e.ended {
        if let Some(k) = log.find(data, id) {
            log.remove(k, s);
        }
    }
    for (id, p) in &e.started {
        if log.find(data, *id).is_none() && (log.n as usize) < MAX_MISSIONS {
            log.start(p, s);
        }
    }
}

/// `applyInFlightSetString`.
pub fn in_flight(w: &mut World, data: &Data, i: usize, e: &Effects) {
    if log_of(w, i).is_some() {
        list_deltas(w, data, i, e);
    }
    let uuid = w.entities[i].uuid;
    apply_effects(w, data, uuid, e);
}

/// `applySetStringEffects`.
fn apply_effects(w: &mut World, data: &Data, uuid: Uuid, e: &Effects) {
    let i = w.index_of(uuid).expect("a pilot's ship");
    if e.credits != 0.0 {
        if let Some(c) = super::credits_mut(w, i) {
            *c = m::js_max(0.0, *c + e.credits);
        }
    }
    if let Some(d) = w.group_mut::<PlayerState>(i).and_then(|p| p.date.as_mut()).filter(|_| e.date > 0.0) {
        *d = law::add_days(*d, e.date);
    }
    if let Some(p) = w.pilots.iter_mut().find(|p| p.uuid == uuid) {
        if let Some(bits) = p.bits.as_mut() {
            set_edit(bits, &e.bits_set, &e.bits_cleared);
        }
        if let Some(ranks) = p.ranks.as_mut() {
            set_edit(ranks, &e.ranks_granted, &e.ranks_revoked);
        }
    }
    if !e.suppress_added.is_empty() || !e.suppress_removed.is_empty() {
        let s = pilot_mut(w, i).suppress.get_or_insert_default();
        set_edit(s, &e.suppress_added, &e.suppress_removed);
    }
    if !e.records.is_empty() {
        let r = pilot_mut(w, i).records.get_or_insert_default();
        e.records.iter().for_each(|&(sys, delta)| law::add_record(data, r, sys, delta));
    }
    if let Some(h) = w.entities[i].c.parts {
        let (p, spill) = w.ship_parts.split(h);
        if let Some(c) = p.cargo.as_mut() {
            add_all(c, &mut spill.cargo, &e.cargo);
        }
        if let Some(o) = p.outfits.as_mut().filter(|_| !e.outfits.is_empty()) {
            add_all(o, &mut spill.counts, &e.outfits);
            crate::systems::player::outfits::edited(w, data, i, &e.outfits, false);
        }
    }
    if let Some(hull) = e.hull {
        crate::systems::derive::rehull(w, data, i, hull);
    }
    if let Some(name) = e.ship_name {
        pilot_mut(w, i).names.get_or_insert_default()[1] = Some(name);
    }
    if let Some((to, keep_coordinates)) = &e.moves {
        w.events.push(Event::SystemMove { target: uuid, to: to.clone(), keep_coordinates: *keep_coordinates });
    }
    // insertStartedMissionShips
    for s in &e.ships {
        let mission = s.ship.as_ref().and_then(|w| mission_ship(w, &w.entities[0].c)).map(|m| m.mission);
        let held = mission.is_some_and(|m| log_of(w, i).is_some_and(|l| l.find(data, m).is_some()));
        if held && w.index_of(s.uuid).is_none() {
            insert_ship(w, data, s);
        }
    }
    // A record, a rank or a loadout an NPC goes by may have changed.
    npc::forget_hit_facts();
}

/// `add_to` of each, however many there are: TS has a map, a list would be gone through for each of them.
fn add_all<K: Copy + Ord, const N: usize>(l: &mut List<(K, f64), N>, pool: &mut Pool<(K, f64)>, deltas: &[(K, f64)]) where (K, f64): crate::spill::Item {
    if deltas.len() <= 8 {
        return deltas.iter().for_each(|&(key, delta)| add_to(l, pool, key, delta));
    }
    // (A map keeps the place of a key that is set again, and one deleted and set again goes to the end.)
    let mut rows: Vec<Option<(K, f64)>> = l.of(pool).iter().copied().map(Some).collect();
    let mut at: std::collections::BTreeMap<K, usize> = rows.iter().flatten().enumerate().map(|(k, r)| (r.0, k)).collect();
    for &(key, delta) in deltas {
        let k = at.get(&key).copied();
        let left = k.and_then(|k| rows[k]).map_or(0.0, |r| r.1) + delta;
        match k {
            Some(k) if left > 0.0 => rows[k] = Some((key, left)),
            Some(k) => { rows[k] = None; at.remove(&key); }
            None if left > 0.0 => { at.insert(key, rows.len()); rows.push(Some((key, left))); }
            None => {}
        }
    }
    let rows: Vec<(K, f64)> = rows.into_iter().flatten().collect();
    l.set(&rows, pool);
}

/// `left = (get(key) ?? 0) + delta; left > 0 ? set(key, left) : delete(key)`.
fn add_to<K: Copy + PartialEq, const N: usize>(l: &mut List<(K, f64), N>, pool: &mut Pool<(K, f64)>, key: K, delta: f64) where (K, f64): crate::spill::Item {
    let slots = l.edit(pool);
    let at = slots.iter().position(|s| s.0 == key);
    let left = at.map_or(0.0, |k| slots[k].1) + delta;
    match at {
        Some(k) if left > 0.0 => slots[k].1 = left,
        Some(k) => l.remove(k, pool),
        None if left > 0.0 => l.push((key, left), pool),
        None => {}
    }
}

/// `applyOfferingShipFate`.
fn offering_ship_fate(w: &mut World, data: &Data, offering: Uuid, fate: Fate, first: Option<Uuid>) {
    let Some(o) = w.index_of(offering) else { return };
    match fate {
        Fate::Replace => {
            let Some(r) = first.filter(|&r| w.index_of(r).is_some()) else { return };
            for e in w.entities.iter_mut().filter(|e| e.c.target == Some(Some(offering))) {
                e.c.target = Some(Some(r));
            }
            combat::delete_entity(w, data, offering);
        }
        Fate::Leave => {
            let Some(n) = w.entities[o].c.parts.and_then(|h| w.ship_parts.get_mut(h).npc.as_mut()) else { return };
            n.depart_at = Some(0.0);
            w.group_or_insert::<NpcExtra>(o).passing_through = Some(true);
        }
    }
}

/// `releaseAbortedMissionShips`: the special ships of `owner`'s mission go
/// their own way.
fn release_ships(w: &mut World, owner: Uuid, mission: MissionText, behavior: Option<f64>) {
    let now = w.time.time;
    for k in 0..w.kinds.ships.len() {
        let i = w.kinds.ships[k] as usize;
        let Some(ship) = w.group_mut::<MissionState>(i).and_then(|s| s.ship.as_mut()) else { continue };
        if ship.aux || ship.untethered || ship.owner != owner || ship.mission != mission {
            continue;
        }
        ship.untethered = true;
        if let Some(x) = w.group_mut::<NpcExtra>(i) {
            if matches!(x.system_hold, Some(HoldReason::MissionGoal | HoldReason::Rescue)) {
                x.system_hold = None;
            }
        }
        if behavior != Some(BEHAV_PROTECT_PLAYER) {
            continue;
        }
        if let Some(s) = w.group_mut::<EscortState>(i) {
            s.formation = None;
        }
        let c = &mut w.entities[i].c;
        c.firing_group = None;
        c.firing_group_govt = None;
        if c.target.is_some() {
            c.target = Some(None);
        }
        let Some(n) = c.parts.and_then(|h| w.ship_parts.get_mut(h).npc.as_mut()) else { continue };
        n.mode = None;
        n.aggressor = None;
        n.waypoint = None;
        n.depart_at = Some(now + ABORTED_ESCORT_DEPART_MS);
        let x = w.group_or_insert::<NpcExtra>(i);
        x.destination = None;
        x.board_target = None;
        x.board_until = None;
        x.passing_through = Some(true);
    }
    npc::forget_hit_facts();
}

/// The staged ship `s`, put in the world as it is, in the place of whoever has its uuid. Its index, unless TS cannot decode it.
fn insert_ship(w: &mut World, data: &Data, s: &Arrival) -> Option<usize> {
    let from = s.ship.as_ref()?;
    npc::forget_hit_facts();
    // (The ShipControlTick of the one before.)
    w.control_ticks.retain(|t| t.uuid != s.uuid);
    let i = w.insert_copy(s.uuid, from, 0);
    crate::flags::turn_on(w, data, i);
    Some(i)
}

/// TS `MissionSystemMove` (MissionSystemMoveRequestEvent handler): the ship
/// leaves this world. Its client takes it to the other one
/// (MissionSystemMoveEvent); its mission's ships stay
/// behind, and MissionShipCleanup removes them.
pub fn system_move(w: &mut World, data: &Data, uuid: Uuid, to: &str, keep_coordinates: bool) {
    use crate::systems::player_escorts::leave::{sweep, sweepable_escorts, Transition};
    if w.index_of(uuid).is_none() {
        return;
    }
    for (escort, _) in sweepable_escorts(w, data, uuid, Transition::Gate) {
        sweep(w, data, escort, uuid, to);
    }
    // Its ShipControlTick goes with it.
    w.control_ticks.retain(|t| t.uuid != uuid);
    let i = w.index_of(uuid).expect("it is here");
    crate::outbox::tell(w, "MissionSystemMoveEvent", Some(&[uuid]), |r, w| {
        r.entity(w, data, i, &["JumpSequence", "PlanetTargetComponent", "TargetComponent"]);
        r.of("uuid", uuid);
        r.text("systemId", to);
        r.flag("keepCoordinates", keep_coordinates);
    });
    combat::delete_entity(w, data, uuid);
}

#[cfg(test)]
mod tests {
    use super::*;

    /// player_names_test.ts.
    #[test]
    fn ship_names() {
        assert_eq!(sanitize_ship_name("  a\u{202e}b\n "), "ab");
        assert_eq!(sanitize_ship_name(&"x".repeat(40)).len(), 31);
        assert_eq!(sanitize_ship_name("\t \u{3000}"), "");
        assert_eq!(sanitize_ship_name(&format!("{} y", "x".repeat(30))), "x".repeat(30));
    }

    #[test]
    fn holds_keep_their_order() {
        // (Two inline, so that it crosses both ways.)
        let (mut l, mut p) = (List::<_, 2>::EMPTY, Pool::default());
        for (k, d) in [(3, 2.0), (1, 5.0), (3, -1.0), (7, -4.0), (3, -9.0), (2, 1.0)] {
            add_to(&mut l, &mut p, k, d);
        }
        assert_eq!((l.of(&p), p.used()), (&[(1, 5.0), (2, 1.0)][..], 0));
        for (k, d) in [(4, 1.0), (5, 1.0)] {
            add_to(&mut l, &mut p, k, d);
        }
        assert_eq!((l.of(&p), p.used()), (&[(1, 5.0), (2, 1.0), (4, 1.0), (5, 1.0)][..], 1));
        add_to(&mut l, &mut p, 1, -5.0);
        add_to(&mut l, &mut p, 4, -1.0);
        assert_eq!((l.of(&p), p.used()), (&[(2, 1.0), (5, 1.0)][..], 0));
    }

    use crate::components::{Components, Kind, ShipParts};
    use crate::data::{OutfitInfo, OutfitShipInfo};

    /// One oütf per combination of what `outfitsEdited` looks at (bit 0 a
    /// capability, 1 weapons, 2 a jammer, 3 ammunition).
    fn outfits() -> Data {
        let mut data = crate::tables::GameTables::default();
        let mut records = serde_json::Map::new();
        for k in 0..16u16 {
            let id = format!("nova:{}", 128 + k);
            records.insert(id.clone(), serde_json::json!({}));
            data.outfits.push(OutfitInfo { id, ammo_for: (k & 8 != 0).then(|| "nova:128".into()) });
            data.outfit_ship.push(OutfitShipInfo { gives_capability: k & 1 != 0, has_weapons: k & 2 != 0,
                jams: k & 4 != 0, ..Default::default() });
        }
        data.outfit_support = vec![None; 16];
        data.game_data = serde_json::json!({ "Outfit": records });
        Data::on(data)
    }

    /// A pilot's ship with `aboard` of oütf `k` (0: none).
    fn pilot(k: u16, aboard: f64) -> World {
        let time = crate::world::Time { time: 0.0, delta_s: 0.0, delta_ms: 0.0, frame: 0.0 };
        let mut w = World::new(time, 16.0, m::Random::new(1), 0, 0);
        let o = List::from_slice(&[(k, aboard)][..(aboard > 0.0) as usize], &mut w.ship_parts.spill.counts);
        let i = w.insert_with_parts(Uuid::Genesis(0), Components::new(Kind::Ship),
            ShipParts { outfits: Some(o), ..ShipParts::EMPTY });
        w.group_or_insert::<PlayerState>(i).peer = Some(crate::reused::PeerNo(0));
        w
    }

    fn reassigns(w: &World) -> bool {
        w.events.iter().any(|e| matches!(e, Event::OutfitsChanged { .. }))
    }

    /// Any oütf may come and go by a record, and what `outfitsEdited` would
    /// reassign the loadout for is queued ahead of the step.
    #[test]
    fn a_record_queues_an_outfit_change_when_ts_reassigns_the_loadout() {
        let mut data = outfits();
        for k in 0..16u16 {
            for (aboard, delta) in [(0.0, 1.0), (1.0, 1.0), (1.0, -1.0), (2.0, -1.0)] {
                let e = serde_json::json!({ "outfitsDelta": [[format!("nova:{}", 128 + k), delta]] });
                let e = effects(&e, "abortMission", &mut data).unwrap();
                let mut w = pilot(k, aboard);
                apply_effects(&mut w, &data, Uuid::Genesis(0), &e);
                assert_eq!(reassigns(&w), k & 14 != 0 || k == 1 && (aboard == 0.0 || aboard + delta == 0.0), "kind {}", k);
            }
        }
    }

    /// An oütf that is not ported may not come. To take one away does nothing, as in TS.
    #[test]
    fn an_outfit_that_is_not_ported_does_not_come() {
        let mut data = outfits();
        data.edit().outfit_support[2] = Some("unsupported: a wëap".into());
        let e = |by: f64| serde_json::json!({ "outfitsDelta": [["nova:128", 1], ["nova:130", by]] });
        assert!(effects(&e(1.0), "abortMission", &mut data).is_err_and(|e| format!("{:?}", e).contains("unsupported: a wëap")));
        assert_eq!(effects(&e(-1.0), "abortMission", &mut data).unwrap().outfits, [(0, 1.0), (2, -1.0)]);
    }

    /// Many at once are as one after the other, order and all.
    #[test]
    fn many_deltas_are_each_of_them() {
        let mut n = 1u32;
        let mut next = |of: u32| { n = n.wrapping_mul(1_103_515_245).wrapping_add(12_345); (n >> 16) % of };
        for round in 0..200 {
            let held: Vec<(u16, f64)> = (0..round % 7).map(|k| (k as u16 * 3, 2.0)).collect();
            let deltas: Vec<(u16, f64)> = (0..9 + next(40)).map(|_| (next(20) as u16, f64::from(next(9)) - 4.0)).collect();
            let (mut p, mut q) = (Pool::default(), Pool::default());
            let (mut one, mut all) = (List::<_, 2>::from_slice(&held, &mut p), List::<_, 2>::from_slice(&held, &mut q));
            deltas.iter().for_each(|&(k, d)| add_to(&mut one, &mut p, k, d));
            add_all(&mut all, &mut q, &deltas);
            assert_eq!((one.of(&p), p.used()), (all.of(&q), q.used()), "{held:?} {deltas:?}");
            let (add, del): (Vec<(u16, f64)>, Vec<(u16, f64)>) = deltas.iter().partition(|d| d.1 > 0.0);
            let (add, del): (Vec<u16>, Vec<u16>) = (add.iter().map(|d| d.0).collect(), del.iter().map(|d| d.0).collect());
            let (mut one, mut all) = (held.iter().map(|h| h.0).collect::<Vec<_>>(), held.iter().map(|h| h.0).collect::<Vec<_>>());
            add.iter().for_each(|x| law::set_add(&mut one, *x));
            del.iter().for_each(|x| { law::set_remove(&mut one, x); });
            law::set_edit(&mut all, &add, &del);
            assert_eq!(one, all, "{add:?} {del:?}");
        }
    }
}
