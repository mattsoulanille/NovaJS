//! A pilot's travel: stellar targets, landing clearance and landing
//! (travel/planet_plugin.ts), the landing autopilot (autopilot_plugin.ts),
//! jump routes and the start of a jump (jump_plugin.ts; the sequence itself
//! is `systems::travel::jump_sequence_at`), wormhole departures and gate
//! arrivals (gate_transit_plugin.ts).
//!
//! What leaves the simulation here (landing, a finished jump, a gate
//! transit) is an event for the host: the ship is deleted, or stays until
//! the host's `removeEntity`, and comes back by `addEntity`. The seams are
//! listed in rust/README.md "Player stage".

use super::{key, Analog};
use crate::components::*;
use crate::data::Data;
use crate::events::Event;
use crate::outbox;
use crate::reused::SpobNo;
use crate::groups::{PlayerState, ShipStatus, TravelState, WorldEntityState};
use crate::spill::{inline, List};
use crate::math::{wrap_nearest_delta, Angle, Position, Vec2};
use crate::systems::player_escorts::leave;
use crate::systems::reputation as law;
use crate::systems::weapons::js_keys;
use crate::systems::{ai2, combat, travel};
use crate::tables::GameTables;
use crate::world::{Uuid, World};
use detmath as m;
use serde_json::Value;
use std::collections::BTreeMap;

// ------------------------------------------------------------ state

/// TS `PlanetTargetComponent` of a pilot's ship. (Any other ship's never
/// names a stellar: `TravelState::planet_target` is a marker.)
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct StellarTarget {
    pub target: Option<Uuid>,
    pub cleared: Option<Uuid>,
    pub cleared_until: Option<f64>,
    pub requested: Option<Uuid>,
}

impl StellarTarget {
    /// planet_plugin.ts `selectPlanetTarget`.
    fn select(&mut self, target: Option<Uuid>) {
        self.target = target;
        if self.cleared.is_some() && self.cleared != target {
            self.cleared = None;
            self.cleared_until = None;
        }
        if self.requested.is_some() && self.requested != target {
            self.requested = None;
        }
    }
    fn holds_clearance(&self, now: f64) -> bool {
        self.target.is_some() && self.cleared == self.target && self.cleared_until.is_none_or(|u| now < u)
    }
    fn clearance_lapsed(&self, now: f64) -> bool {
        self.target.is_some() && self.cleared == self.target && self.cleared_until.is_some_and(|u| now >= u)
    }
}

/// TS `AutopilotComponent`.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Autopilot {
    pub target: Uuid,
    pub heading: Option<f64>,
    pub throttle: Option<f64>,
    pub land_in: f64,
}

/// TS `JumpRouteComponent` `.route`: indices into `GameTables::systems`.
pub type Route = List<u16, { inline(128) }>;
/// TS `JumpState.via`.
pub type Via = List<u16, { inline(63) }>;
/// TS `DominatedComponent`.
pub type Dominated = List<SpobNo, { inline(192) }>;

/// TS `GateArrivalComponent`. `destination`: None: the key is absent,
/// Some(None): null.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct GateArrival {
    pub destination: Option<Option<SpobNo>>,
    pub emergence_angle: Option<f64>,
    pub draw: f64,
}

/// TS `WormholeWindowComponent` of a stellar.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct WormholeWindow {
    pub destination: Option<SpobNo>,
    pub draw: f64,
    pub until: f64,
}

/// TS `StellarBribesComponent`: (stellar id, expiry), in Map order; the ids
/// are `Data::travel.planets` indices.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Bribes {
    pub n: u8,
    pub list: [(u16, f64); Bribes::MAX],
}

impl Bribes {
    pub const MAX: usize = 16;
    pub fn get(&self, planet: u16) -> Option<f64> {
        self.list[..self.n as usize].iter().find(|b| b.0 == planet).map(|b| b.1)
    }
    /// `Map.set`.
    pub fn set(&mut self, planet: u16, until: f64) {
        let n = self.n as usize;
        let k = self.list[..n].iter().position(|b| b.0 == planet).unwrap_or(n);
        if k >= Self::MAX {
            return crate::fault::full("stellars bribed", Self::MAX);
        }
        self.list[k] = (planet, until);
        self.n = n.max(k + 1) as u8;
    }
}

// ------------------------------------------------------------ data

/// A sÿst (`GameTables::systems`).
#[derive(Debug, Clone, Default)]
pub struct SystemInfo {
    pub id: String,
    pub links: Vec<u16>,
    pub position: [f64; 2],
    /// Its stellars in the data's order. (None: the data does not say, and no room can be there.)
    pub planets: Option<Vec<String>>,
    /// Its AvgShips.
    pub avg_ships: Option<f64>,
}

/// What the player's systems read of a stellar (`PlayerData::stellars`,
/// parallel to `Data::travel.planets`).
#[derive(Debug, Clone, Default)]
pub struct StellarInfo {
    /// `displayName` of its name: what the display is told of it.
    pub name: String,
    pub is_station: bool,
    pub uninhabited: bool,
    pub min_status: f64,
    /// planet_plugin.ts `stellarLandingRange` / `stellarApproachRange` /
    /// `stellarUsesClearance`.
    pub landing_range: f64,
    pub approach_range: f64,
    pub uses_clearance: bool,
    /// A gate's destinations.
    pub destinations: Vec<SpobNo>,
    /// Its gövt's `require`.
    pub require: Mask,
    pub domination: super::hail::Domination,
}

/// A Require / Contribute mask (TS: a BigInt; each plug-in's flags have bits of
/// their own, so many plug-ins make long ones). Low half first.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Mask([u128; 2]);

impl Mask {
    fn or(self, o: Mask) -> Mask {
        Mask([self.0[0] | o.0[0], self.0[1] | o.0[1]])
    }
    /// `(self & o) === self`.
    fn within(self, o: Mask) -> bool {
        self.or(o) == o
    }
}

/// The hex string of a Require / Contribute mask (`BigInt(s)`). More than 256
/// bits are refused.
pub(crate) fn mask(v: &Value) -> Result<Mask, String> {
    let hex = |h: &str| {
        let h = h.trim_start_matches('0');
        let (high, low) = h.split_at_checked(h.len().saturating_sub(32))?;
        let half = |h: &str| if h.is_empty() { Some(0) } else { u128::from_str_radix(h, 16).ok() };
        Some(Mask([half(low)?, half(high)?]))
    };
    match v {
        Value::Null => Ok(Mask::default()),
        Value::String(s) => s.strip_prefix("0x").map_or_else(|| s.parse().ok().map(|n| Mask([n, 0])), hex)
            .ok_or_else(|| format!("a mask {:?}", s)),
        other => Err(format!("a mask {}", other)),
    }
}

/// FoldStateProvider's hulls: foldRatePerSecond.
pub(crate) fn fold_rate(ship: &Value, what: &str) -> Result<Option<f64>, String> {
    let mode = &ship["animation"]["animationMode"];
    if mode["purpose"] != "folding" || mode["unfoldWhenFiring"] != true {
        return Ok(None);
    }
    let (sets, rate) = (mode["baseSetCount"].as_f64(), mode["setsPerSecond"].as_f64());
    let (sets, rate) = sets.zip(rate).ok_or_else(|| format!("{}: animationMode", what))?;
    Ok(Some(if sets > 1.0 { rate / (sets - 1.0) } else { rate }))
}

/// The galaxy, from the bundle's `systems`; what the oütfs contribute; and what a hold can have of the data itself, the commodities
/// and every jünk there is (a pilot may bring any).
pub(crate) fn load_tables(b: &Value, data: &mut GameTables) -> Result<(), String> {
    let raw = b["systems"].as_object()
        .ok_or("bundle has no `systems` (re-run ts_harness/run_scene.mjs)")?;
    let sorted = js_keys(raw);
    let ids: BTreeMap<&str, u16> = sorted.iter().enumerate().map(|(i, id)| (&id[..], i as u16)).collect();
    let index = |id: &str| ids.get(id).copied();
    for id in sorted {
        let s = &raw[id];
        let links = s["links"].as_array().ok_or("systems: links")?.iter()
            // (A link to a system the data does not have can be no hop: refused as one.)
            .filter_map(|l| index(l.as_str()?)).collect();
        let at = |k: usize| s["position"][k].as_f64().ok_or("systems: position");
        data.systems.push(SystemInfo { id: id.clone(), links, position: [at(0)?, at(1)?], avg_ships: s["avgShips"].as_f64(),
            planets: s["planets"].as_array().map(|a| a.iter().map(|p| p.as_str().unwrap_or("").to_string()).collect()) });
    }
    data.outfit_contribute = data.outfits.iter()
        .map(|o| mask(&data.game_data["Outfit"][&o.id]["contribute"])).collect::<Result<_, _>>()?;
    data.commodities = [0, 1, 2, 3, 4, 5].map(|k| data.cargo_key(&format!("cargo:{}", k)));
    for id in b["junk"].as_object().into_iter().flatten() {
        data.cargo_key(&format!("junk:{}", id.0));
    }
    // cargo.rs: `multiplies !== decays`.
    data.junk_breeds = data.cargo_keys.rows().into_iter().map(|k| {
        let j = &b["junk"][k?.strip_prefix("junk:")?];
        let (multiplies, decays) = (j["multiplies"] == true, j["decays"] == true);
        (multiplies != decays).then_some(multiplies)
    }).collect();
    Ok(())
}

/// `PlayerData`'s travel tables, from the system this is, the statics'
/// PlanetData and the game data.
pub(crate) fn load(b: &Value, data: &mut Data) -> Result<(), String> {
    data.player.room_rules = Some(data.intern(ROOM_RULES));
    data.player.room_speed = Some(data.intern(ROOM_SPEED));
    data.player.room_names = [ROOM_RULES, ROOM_SPEED].map(|n| data.travel.name_index(n));
    for s in b["statics"].as_array().into_iter().flatten() {
        let (uuid, comps) = (data.intern(s["uuid"].as_str().unwrap_or("")), &s["components"]);
        // (Without its rules or its speed a room runs the defaults: `rules::of`, `double_speed`.)
        if ["Asteroid", "Debris", "RoomRules", "RoomSpeed"].iter().all(|c| comps.get(*c).is_none()) {
            data.player.fixtures.push(uuid);
        }
    }
    let here = b["system"].as_str().unwrap_or("");
    data.player.here = data.systems.iter().position(|s| s.id == here).ok_or_else(|| format!("bundle.systems has no {}", here))? as u16;
    let sys = &data.game.clone().systems[data.player.here as usize];
    data.player.avg_ships = sys.avg_ships;
    data.player.hotkeys = sys.planets.as_ref().ok_or("systems: planets")?.iter().map(|p| data.intern(&format!("planet {}", p))).collect();
    // statusGovtOf's gövt's InitialRec.
    let status = b["systemGovt"].as_str().unwrap_or("nova:128");
    data.player.initial_record = data.game_data["Govt"][status]["initialRecord"].as_f64().unwrap_or(0.0);
    data.player.stellars = vec![StellarInfo::default(); data.travel.planets.len()];
    for s in b["statics"].as_array().into_iter().flatten() {
        let pd = &s["components"]["PlanetData"];
        let Some(k) = data.travel.planets.iter().position(|p| Some(p.id.as_str()) == pd["id"].as_str()) else { continue };
        let gate = pd["gate"]["kind"].as_str();
        let width = match &pd["spriteFrameSize"] {
            Value::Array(a) if a.len() >= 2 => a[0].as_f64().ok_or("spriteFrameSize")?,
            _ => 50.0,
        };
        let range = m::trunc(LAND_RANGE_PER_FRAME_WIDTH * width);
        let uninhabited = pd["flags"]["uninhabited"].as_bool() == Some(true);
        let landing_range = if gate == Some("wormhole") { m::js_min(range, WORMHOLE_LAND_RANGE_CAP) } else { range };
        let uses_clearance = match gate { Some(k) => k != "wormhole", None => !uninhabited };
        let mut destinations = Vec::new();
        for d in pd["gate"]["destinations"].as_array().into_iter().flatten() {
            destinations.push(data.player.spob(d.as_str().ok_or("gate destination")?));
        }
        let require = pd["govt"].as_str().map_or(Ok(Mask::default()), |g| mask(&data.game_data["Govt"][g]["require"]))?;
        data.player.stellars[k] = StellarInfo {
            name: outbox::display_name(pd["name"].as_str().unwrap_or("")).into(),
            is_station: pd["flags"]["isStation"].as_bool() == Some(true),
            uninhabited,
            min_status: pd["minStatus"].as_f64().ok_or("PlanetData.minStatus")?,
            landing_range,
            approach_range: if uses_clearance { m::js_min(landing_range, STELLAR_CLEARANCE_RANGE) } else { landing_range },
            uses_clearance,
            destinations,
            require,
            domination: super::hail::domination(pd),
        };
    }
    Ok(())
}

/// scene.rs: the travel state of the genesis ships, once every entity is in.
pub(crate) fn load_genesis(b: &Value, w: &mut World, data: &mut Data) -> Result<(), String> {
    load(b, data)?;
    super::board::load(data)?;
    super::hail::load(data);
    for ent in b["genesis"]["entities"].as_array().into_iter().flatten() {
        let name = ent["uuid"].as_str().unwrap_or("");
        let i = data.parse_uuid(name).and_then(|u| w.index_of(u)).ok_or("genesis entity")?;
        parse(&ent["components"], name, data, w, i)?;
        super::hail::parse(&ent["components"], name, data, w, i)?;
    }
    Ok(())
}

/// What a ship brings of this module's state.
pub(crate) fn parse(comps: &Value, name: &str, data: &mut Data, w: &mut World, i: usize) -> Result<(), String> {
    let uuid = |data: &Data, v: &Value, what: &str| match v {
        Value::Null => Ok(None),
        Value::String(s) => data.parse_uuid(s).map(Some).ok_or_else(|| format!("{}: {} names unknown {}", name, what, s)),
        other => Err(format!("{}: {} {}", name, what, other)),
    };
    if let Some(f) = comps.get("FoldState") {
        w.group_or_insert::<ShipStatus>(i).fold = Some(f["progress"].as_f64().ok_or("FoldState.progress")?);
    }
    if let Some(g) = comps.get("GateArrival") {
        w.group_or_insert::<TravelState>(i).gate_arrival = Some(parse_gate_arrival(g, data)?);
    }
    if let Some(h) = comps.get("HyperspaceArrival") {
        w.group_or_insert::<TravelState>(i).hyperspace_arrival = Some(h["at"].as_f64().ok_or("HyperspaceArrival.at")?);
    }
    if let Some(j) = comps.get("JumpSequence").filter(|j| j["vanish"] != true) {
        w.group_or_insert::<TravelState>(i).jump = Some(travel::Jump {
            to: Some(data.system(j["to"].as_str().unwrap_or(""))?),
            follows: uuid(data, &j["follows"], "JumpSequence.follows")?,
            depart_at: j["departAt"].as_f64(),
            double_speed: j["doubleSpeed"] == true,
            stage: travel::JumpStage::parse(&j["stage"]).ok_or_else(|| format!("{}: JumpSequence.stage", name))?,
            direction: j["direction"].as_f64().ok_or("JumpSequence.direction")?,
            stage_start: j["stageStart"].as_f64(),
            brake: j["brake"].as_f64(),
        });
    }
    let Some(state) = w.group_mut::<PlayerState>(i) else { return Ok(()) };
    let mut state = std::mem::replace(state, crate::groups::Group::EMPTY);
    let p = &mut state;
    if let Some(t) = comps.get("PlanetTargetComponent") {
        p.stellar = Some(StellarTarget {
            target: uuid(data, &t["target"], "PlanetTarget.target")?,
            cleared: uuid(data, &t["cleared"], "PlanetTarget.cleared")?,
            cleared_until: t["clearedUntil"].as_f64(),
            requested: uuid(data, &t["requested"], "PlanetTarget.requested")?,
        });
    }
    if let Some(a) = comps.get("Autopilot") {
        p.autopilot = Some(Autopilot {
            target: uuid(data, &a["target"], "Autopilot.target")?.ok_or("Autopilot.target")?,
            heading: a["heading"].as_f64(),
            throttle: a["throttle"].as_f64(),
            land_in: a["landIn"].as_f64().ok_or("Autopilot.landIn")?,
        });
    }
    if let Some(r) = comps.get("JumpRouteComponent") {
        p.route = Some(List::from_slice(&parse_route(&r["route"], data)?, &mut w.player.spill.ids));
    }
    if let Some(v) = comps.get("JumpSequence").and_then(|j| j.get("via")) {
        let via = crate::intake::stops(v, "JumpSequence.via")?.iter()
            .map(|s| data.system(s.as_str().unwrap_or(""))).collect::<Result<Vec<_>, _>>()?;
        p.jump_via = Some(List::from_slice(&via, &mut w.player.spill.ids));
    }
    if let Some(b) = comps.get("StellarBribes") {
        let mut bribes = Bribes::default();
        for e in b.as_array().ok_or("StellarBribes")? {
            // A bribe elsewhere never matters here, but is hashed.
            let k = data.travel.planets.iter().position(|p| Some(p.id.as_str()) == e[0].as_str())
                .ok_or_else(|| format!("unsupported in the player stage: {} bribed {}, not a stellar of the system", name, e[0]))?;
            if bribes.n as usize == Bribes::MAX {
                return Err(format!("unsupported in the player stage: {} has more than {} bribed stellars", name, Bribes::MAX));
            }
            bribes.list[bribes.n as usize] = (k as u16, e[1].as_f64().ok_or("StellarBribes")?);
            bribes.n += 1;
        }
        p.bribes = Some(bribes);
    }
    if let Some(b) = comps.get("Boarding") {
        p.boarding = Some(super::board::parse(b, name, data)?);
    }
    if let Some(f) = comps.get("BombFuses") {
        let mut fuses = super::ship::Fuses::default();
        let f = f.as_array().ok_or("BombFuses")?;
        if f.len() > super::ship::Fuses::MAX {
            return Err(format!("unsupported in the player stage: {} has {} bomb fuses", name, f.len()));
        }
        for e in f {
            let id = data.outfits.iter().position(|o| Some(o.id.as_str()) == e[0].as_str()).ok_or("BombFuses: oütf")?;
            fuses.set(id as u16, e[1].as_f64().ok_or("BombFuses")?);
        }
        p.fuses = Some(fuses);
        data.player.any_bombs = true; // (BombSystem puts one out whose bomb is gone.)
    }
    if let Some(d) = comps.get("DominatedStellars") {
        let list = crate::intake::stops(d, "DominatedStellars")?.iter()
            .map(|s| data.player.spob(s.as_str().unwrap_or(""))).collect::<Vec<_>>();
        p.dominated = Some(List::from_slice(&list, &mut w.player.spill.spobs));
    }
    *w.group_mut::<PlayerState>(i).unwrap() = state;
    Ok(())
}

pub(crate) fn parse_route(v: &Value, data: &Data) -> Result<Vec<u16>, String> {
    crate::intake::stops(v, "a route")?.iter().map(|s| data.system(s.as_str().unwrap_or(""))).collect()
}

/// A GateArrivalComponent.
pub(crate) fn parse_gate_arrival(v: &Value, data: &mut Data) -> Result<GateArrival, String> {
    Ok(GateArrival {
        destination: match v.get("destinationSpob") {
            None => None,
            Some(Value::Null) => Some(None),
            Some(s) => Some(Some(data.player.spob(s.as_str().ok_or("GateArrival.destinationSpob")?))),
        },
        emergence_angle: v["emergenceAngle"].as_f64(),
        draw: v["randomDraw"].as_f64().ok_or("GateArrival.randomDraw")?,
    })
}

// ------------------------------------------------------------ clearance

const LAND_SPEED_SQUARED: f64 = 400.0;
const LAND_RANGE_PER_FRAME_WIDTH: f64 = 1.75;
const WORMHOLE_LAND_RANGE_CAP: f64 = 212.0;
const HYPERGATE_SELECT_RANGE: f64 = 500.0;
const STELLAR_CLEARANCE_RANGE: f64 = 249.0;
pub const STELLAR_CLEARANCE_MS: f64 = 24400.0;
const MIN_STATUS_IGNORED: f64 = -32767.0;
const MIN_STATUS_NEVER: f64 = 32767.0;

#[inline]
fn landing_distance(dx: f64, dy: f64) -> f64 {
    m::js_max(m::abs(dx), m::abs(dy))
}

/// The pilot's legal record here (system_records.ts `recordIn`): without
/// SystemLegalRecords, the InitialRec of the system's status gövt.
#[inline]
fn record_here(w: &World, data: &Data, i: usize) -> f64 {
    let e = &w.entities[i];
    match law::pilot_of(w, e.uuid, &e.c).and_then(|p| p.records.as_ref()).zip(data.law.here) { // missions-track hook
        Some((records, here)) => law::record_in(data, records, here),
        None => data.player.initial_record,
    }
}

/// planet_plugin.ts `stellarClearanceFor(..).cleared` for the ship at `i`
/// and stellar `planet`: stellar_clearance.ts `stellarClearance`.
pub fn cleared_to_land(w: &World, data: &Data, i: usize, planet: u16) -> bool {
    w.group::<PlayerState>(&w.entities[i].c).and_then(|p| p.bribes).and_then(|b| b.get(planet))
        .is_some_and(|until| until > w.time.time) || cleared_but_for_bribes(w, data, i, planet)
}

/// `cleared_to_land` whatever it has paid.
pub fn cleared_but_for_bribes(w: &World, data: &Data, i: usize, planet: u16) -> bool {
    let c = &w.entities[i].c;
    let s = &data.player.stellars[planet as usize];
    let p = w.group::<PlayerState>(c);
    let dominated = p.and_then(|p| p.dominated.as_ref()).is_some_and(|d| d.of(&w.player.spill.spobs).iter()
        .any(|&k| data.player.spobs[k] == data.travel.planets[planet as usize].id));
    let info = &data.travel.planets[planet as usize];
    if dominated || s.uninhabited || crate::systems::missions::is_destination(w, data, c, &info.id) { // missions-track hook
        return true;
    }
    let min_status_ok = law::ranks_allow_landing(w, data, w.entities[i].uuid, c, info.govt) // missions-track hook
        || s.min_status == MIN_STATUS_IGNORED
        || (s.min_status != MIN_STATUS_NEVER && record_here(w, data, i) >= s.min_status);
    min_status_ok && s.require.within(contribute(w, data, c))
}

/// stellar_clearance.ts `contributeBits` of the hull and its outfits.
fn contribute(w: &World, data: &Data, c: &Components) -> Mask {
    let hull = c.ship.map_or(Mask::default(), |s| data.ship_contribute[s as usize]);
    w.parts(c).and_then(|p| p.outfits_in(w.spill())).into_iter().flatten()
        .filter(|o| !(o.1 <= 0.0)).fold(hull, |b, o| b.or(data.outfit_contribute[o.0 as usize]))
}

// ------------------------------------------------------------ landing

fn stellar_target(w: &World, i: usize) -> StellarTarget {
    w.group::<PlayerState>(&w.entities[i].c).and_then(|p| p.stellar).unwrap_or_default()
}

/// Whether PlanetTargetProvider has seen it (a ship just added: not yet).
fn has_stellar_target(w: &World, i: usize) -> bool {
    w.group::<TravelState>(&w.entities[i].c).is_some_and(|t| t.planet_target.is_some())
}

fn set_stellar_target(w: &mut World, i: usize, t: StellarTarget) {
    w.group_mut::<PlayerState>(i).expect("a player").stellar = Some(t);
}

/// What a press of the landing key comes to.
#[derive(Clone, Copy)]
enum Answer {
    /// LandingBlockedEvent: why, and whether the line names the stellar.
    Blocked(&'static str, bool),
    Cleared { automatic: bool },
    Requested,
    Lands,
}

/// Tells the pilot of `ship` the `answer` of `planet` (LandingBlockedEvent, LandingClearedEvent, LandingRequestEvent).
fn tell_answer(w: &mut World, data: &Data, ship: Uuid, planet: u16, answer: Answer) {
    let (s, info) = (&data.player.stellars[planet as usize], &data.travel.planets[planet as usize]);
    let kind = if info.gate { "hypergate" } else if s.is_station { "station" } else { "planet" };
    let now = w.time.time;
    // A salted hash: every peer and every replay draws the same.
    let draw = |salt: &str| ai2::plunder::avalanche(ai2::plunder::hash_string(
        &format!("{salt}:{}:{}:{now}", info.id, data.format_uuid(ship))));
    match answer {
        Answer::Blocked(reason, named) => outbox::tell(w, "LandingBlockedEvent", Some(&[ship]), |r, _| {
            r.text("reason", reason);
            r.flag("isStation", s.is_station);
            if named {
                r.text("stellarName", &s.name);
            }
            if info.gate {
                r.text("gateKind", if info.wormhole { "wormhole" } else { "hypergate" });
            }
        }),
        Answer::Cleared { automatic } => outbox::tell(w, "LandingClearedEvent", Some(&[ship]), |r, _| {
            r.text("kind", kind);
            if !info.gate {
                r.text("stellarName", &s.name);
                // stellarClearedForm
                let form = match draw("stellarCleared") % 16 { 0..8 => 0.0, 8..13 => 1.0, _ => 2.0 };
                r.number("form", form);
                r.flag("welcome", draw("stellarWelcome") % 16 < 7);
            }
            if automatic {
                r.flag("automatic", true);
            }
        }),
        Answer::Requested => outbox::tell(w, "LandingRequestEvent", Some(&[ship]), |r, _| {
            r.text("kind", kind);
            r.text("stellarName", &s.name);
            r.number("form", (draw("landingRequest") % 4) as f64);
            if info.gate && draw("hypergateOnline") % 17 < 5 {
                r.flag("online", true);
            }
        }),
        Answer::Lands => {}
    }
}

/// TS `AttemptLandingSystem` (ShipControlEvent, and AutopilotLandPressEvent:
/// `autopilot`).
pub fn attempt_landing_system(w: &mut World, data: &Data, uuid: Uuid, autopilot: bool) {
    let Some(i) = w.index_of(uuid) else { return };
    let c = &w.entities[i].c;
    let (Some(p), Some(ms)) = (w.group::<PlayerState>(c), c.movement.as_ref()) else { return };
    let Some(keys) = p.controls else { return };
    if (!keys.started(key::LAND) && !autopilot) || travel::jumping(w, c) || !has_stellar_target(w, i) {
        return;
    }
    let (position, velocity) = (ms.position, ms.velocity);
    let disabled = c.disabled.is_some();
    let now = w.time.time;
    let cloaked = cloak_blocks_pilot(w.group::<ShipStatus>(c).and_then(|s| s.cloak_active.as_ref()), now);
    let mut t = stellar_target(w, i);

    // The selected stellar's answer to a request to land.
    let answer_selection = |w: &World, t: &mut StellarTarget, uuid: Uuid, at: Position, planet: u16| {
        if !cleared_to_land(w, data, i, planet) {
            return Answer::Blocked("denied", true);
        }
        let offset = at.subtract(position.v);
        if landing_distance(offset.x(), offset.y()) <= STELLAR_CLEARANCE_RANGE {
            grant_clearance(t, uuid, now);
            return Answer::Cleared { automatic: false };
        }
        t.cleared = None;
        t.cleared_until = None;
        t.requested = Some(uuid);
        Answer::Requested
    };
    let attempt = |w: &World, t: &mut StellarTarget, uuid: Uuid, at: Position, planet: u16| {
        let s = &data.player.stellars[planet as usize];
        if s.uses_clearance && t.clearance_lapsed(now) {
            return answer_selection(w, t, uuid, at, planet);
        }
        let offset = at.subtract(position.v);
        let distance = landing_distance(offset.x(), offset.y());
        let awaiting = s.uses_clearance && !t.holds_clearance(now);
        let in_zone = if awaiting { distance <= STELLAR_CLEARANCE_RANGE } else { distance < s.landing_range };
        if !in_zone {
            return Answer::Blocked("tooFar", false);
        }
        if !awaiting && velocity.length_squared() >= LAND_SPEED_SQUARED {
            return Answer::Blocked("tooFast", false);
        }
        if !data.travel.planets[planet as usize].landable {
            return Answer::Blocked("unlandable", true);
        }
        if !cleared_to_land(w, data, i, planet) {
            return Answer::Blocked("denied", true);
        }
        if awaiting {
            grant_clearance(t, uuid, now);
            return Answer::Cleared { automatic: false };
        }
        Answer::Lands
    };

    let selected = t.target.and_then(|u| ai2::planets(w).find(|p| p.0 == u));
    let answer = if let Some((stellar, at, planet)) = selected {
        if cloaked {
            Some((stellar, planet, Answer::Blocked("cloaked", false)))
        } else {
            (!disabled).then(|| (stellar, planet, attempt(w, &mut t, stellar, at, planet)))
        }
    } else {
        let mut closest: Option<(Uuid, Position, u16)> = None;
        let mut min = f64::INFINITY;
        for (u, at, planet) in ai2::planets(w) {
            let info = &data.travel.planets[planet as usize];
            if !info.landable {
                continue;
            }
            let d = { let o = at.subtract(position.v); Vec2::new(o.x(), o.y()).length_squared() };
            if info.gate && d >= HYPERGATE_SELECT_RANGE * HYPERGATE_SELECT_RANGE {
                continue;
            }
            if d < min || (d == min && closest.is_some_and(|c| data.uuid_cmp(u, c.0).is_lt())) {
                closest = Some((u, at, planet));
                min = d;
            }
        }
        t.select(closest.map(|c| c.0));
        match closest {
            Some((stellar, at, planet)) if !disabled => Some((stellar, planet, if cloaked {
                Answer::Blocked("cloaked", false)
            } else if !data.player.stellars[planet as usize].uses_clearance {
                attempt(w, &mut t, stellar, at, planet)
            } else {
                answer_selection(w, &mut t, stellar, at, planet)
            })),
            _ => None,
        }
    };
    set_stellar_target(w, i, t);
    match answer {
        Some((stellar, planet, Answer::Lands)) => {
            w.events.push(Event::Land { target: uuid, stellar, planet });
            outbox::tell(w, "LandEvent", Some(&[uuid]), |r, _| {
                r.text("id", &data.travel.planets[planet as usize].id);
                r.of("uuid", stellar);
            });
        }
        Some((_, planet, answer)) => tell_answer(w, data, uuid, planet, answer),
        None => {}
    }
}

/// cloak_plugin.ts `cloakBlocksPilot`.
pub fn cloak_blocks_pilot(a: Option<&crate::groups::CloakActive>, now: f64) -> bool {
    const CLOAK_ENGAGE_MS: f64 = 650.0;
    const CLOAK_DISENGAGE_MS: f64 = 1000.0;
    let Some(a) = a else { return false };
    let Some(since) = a.since else { return a.active };
    let age = now - since;
    if a.active { age >= CLOAK_ENGAGE_MS } else { age < CLOAK_DISENGAGE_MS }
}

/// planet_plugin.ts `grantClearance`.
fn grant_clearance(t: &mut StellarTarget, uuid: Uuid, now: f64) {
    t.cleared = Some(uuid);
    t.requested = None;
    t.cleared_until = Some(now + STELLAR_CLEARANCE_MS);
}

/// TS `StellarAutoClearanceSystem`: a stellar that was asked from afar
/// answers when the ship comes into its zone.
pub fn stellar_auto_clearance_system(w: &mut World, data: &Data) {
    if !super::any(w) {
        return;
    }
    for k in 0..w.kinds.ships.len() {
        let i = w.kinds.ships[k] as usize;
        let c = &w.entities[i].c;
        let Some(mut t) = w.group::<PlayerState>(c).and_then(|p| p.stellar) else { continue };
        let (Some(requested), Some(ms)) = (t.requested, c.movement.as_ref()) else { continue };
        if t.target != Some(requested) {
            t.requested = None;
            set_stellar_target(w, i, t);
            continue;
        }
        let Some((uuid, at, planet)) = ai2::planets(w).find(|p| p.0 == requested) else {
            t.requested = None;
            set_stellar_target(w, i, t);
            continue;
        };
        let offset = at.subtract(ms.position.v);
        if data.player.stellars[planet as usize].uses_clearance
            && landing_distance(offset.x(), offset.y()) <= STELLAR_CLEARANCE_RANGE
            && cleared_to_land(w, data, i, planet) {
            grant_clearance(&mut t, uuid, w.time.time);
            set_stellar_target(w, i, t);
            let ship = w.entities[i].uuid;
            tell_answer(w, data, ship, planet, Answer::Cleared { automatic: true });
        }
    }
}

/// TS `applySetPlanetTarget`.
pub fn apply_set_planet_target(w: &mut World, i: usize, target: Option<Uuid>) {
    if !has_stellar_target(w, i) {
        return;
    }
    if let Some(u) = target {
        if w.get(u).and_then(|e| w.group::<WorldEntityState>(&e.c)).is_none_or(|g| g.planet.is_none()) {
            return;
        }
    }
    let mut t = stellar_target(w, i);
    t.select(target);
    set_stellar_target(w, i, t);
}

/// TS `SelectStellarSystem` (ShipControlEvent handler): the number keys.
pub fn select_stellar_system(w: &mut World, data: &Data, uuid: Uuid) {
    let Some(i) = w.index_of(uuid) else { return };
    let Some(keys) = w.group::<PlayerState>(&w.entities[i].c).and_then(|p| p.controls) else { return };
    if !has_stellar_target(w, i) {
        return;
    }
    let mut t = stellar_target(w, i);
    if keys.started(key::RESET_NAV) {
        t.select(None);
    } else if keys.start & key::SELECT_STELLAR != 0 {
        let k = (keys.start & key::SELECT_STELLAR).trailing_zeros() - key::SELECT_STELLAR.trailing_zeros();
        let wormhole = |u: Uuid| w.get(u).and_then(|e| w.group::<WorldEntityState>(&e.c)?.planet_data)
            .is_some_and(|p| data.travel.planets[p as usize].wormhole);
        match data.player.hotkeys.iter().copied().filter(|&u| !wormhole(u)).nth(k as usize) {
            Some(u) if w.index_of(u).is_some() => t.select(Some(u)),
            _ => return,
        }
    } else {
        return;
    }
    set_stellar_target(w, i, t);
}

// ------------------------------------------------------------ autopilot

const ARRIVE_RANGE_FRACTION: f64 = 0.9;
const ARRIVE_SPEED_SQUARED: f64 = LAND_SPEED_SQUARED / 2.0;
const STOP_MARGIN: f64 = 60.0;
const STOP_MARGIN_RANGE_FRACTION: f64 = 0.6;
const COAST_TOLERANCE: f64 = 4.0;
const PROPORTIONAL_BURN_SECONDS: f64 = 0.2;
const BURN_FACING_TOLERANCE: f64 = 0.5;
const AUTOPILOT_LAND_PRESS_TICKS: f64 = 30.0;
const PI: f64 = std::f64::consts::PI;

fn angle_difference(a: f64, b: f64) -> f64 {
    let mut d = m::js_rem(a - b, 2.0 * PI);
    if d < -PI {
        d += 2.0 * PI;
    } else if d >= PI {
        d -= 2.0 * PI;
    }
    d
}

fn stoppable_speed(acceleration: f64, turn_seconds: f64, distance: f64) -> f64 {
    if acceleration <= 0.0 || distance <= 0.0 {
        return 0.0;
    }
    acceleration * (m::sqrt(turn_seconds * turn_seconds + 2.0 * distance / acceleration) - turn_seconds)
}

/// autopilot_plugin.ts `autopilotSteer`: (heading, throttle, arrived).
fn autopilot_steer(ms: &MovementState, physics: &MovementPhysics, stellar: Position, approach_range: f64)
    -> (Option<f64>, f64, bool) {
    let arrive_distance = ARRIVE_RANGE_FRACTION * approach_range;
    let stop_margin = m::js_min(STOP_MARGIN, STOP_MARGIN_RANGE_FRACTION * approach_range);
    let to_x = wrap_nearest_delta(stellar.x() - ms.position.x());
    let to_y = wrap_nearest_delta(stellar.y() - ms.position.y());
    let distance_squared = to_x * to_x + to_y * to_y;
    let speed_squared = ms.velocity.x * ms.velocity.x + ms.velocity.y * ms.velocity.y;
    if landing_distance(to_x, to_y) < arrive_distance && speed_squared < ARRIVE_SPEED_SQUARED {
        return (None, 0.0, true);
    }
    let distance = m::sqrt(distance_squared);
    let speed = m::sqrt(speed_squared);
    let inertialess = physics.movement_type == MovementType::Inertialess;
    let desired_speed = m::js_min(physics.max_velocity, 0.8 * stoppable_speed(physics.acceleration,
        if inertialess { 0.0 } else { PI / m::js_max(physics.turn_rate, 1e-3) },
        m::js_max(0.0, distance - stop_margin)));
    if inertialess {
        let throttle = m::js_max(-1.0, m::js_min(1.0,
            (desired_speed - speed) / m::js_max(1.0, physics.acceleration * 0.5)));
        return (Some(m::atan2(to_x, -to_y)), throttle, false);
    }
    let desired = |to: f64| if distance > 0.0 { (to / distance) * desired_speed } else { 0.0 };
    let burn_x = desired(to_x) - ms.velocity.x;
    let burn_y = desired(to_y) - ms.velocity.y;
    let burn = m::hypot(burn_x, burn_y);
    if burn < m::js_min(physics.acceleration * 0.05, COAST_TOLERANCE) {
        return (Some(m::atan2(to_x, -to_y)), 0.0, false);
    }
    let burn_heading = m::atan2(burn_x, -burn_y);
    let facing_error = m::abs(angle_difference(burn_heading, ms.rotation.angle));
    let throttle = if facing_error < BURN_FACING_TOLERANCE {
        m::js_min(1.0, burn / m::js_max(1.0, physics.acceleration * PROPORTIONAL_BURN_SECONDS))
    } else {
        0.0
    };
    (Some(burn_heading), throttle, false)
}

/// TS `applyAutopilot`.
pub fn apply_autopilot(w: &mut World, i: usize, target: Option<Uuid>) {
    let stellar = target.filter(|&u| w.get(u).is_some_and(|e| e.c.movement.is_some()
        && w.group::<WorldEntityState>(&e.c).is_some_and(|g| g.planet.is_some())));
    let Some(target) = stellar else {
        w.group_mut::<PlayerState>(i).expect("a player").autopilot = None;
        return;
    };
    apply_set_planet_target(w, i, Some(target));
    let p = w.group_mut::<PlayerState>(i).expect("a player");
    p.autopilot = Some(Autopilot { target, heading: None, throttle: None, land_in: 0.0 });
    p.controls.get_or_insert_default();
}

/// TS `AutopilotSystem`.
pub fn autopilot_system(w: &mut World, data: &Data) {
    if !super::any(w) {
        return;
    }
    for k in 0..w.kinds.ships.len() {
        let i = w.kinds.ships[k] as usize;
        let e = &w.entities[i];
        let (c, uuid) = (&e.c, e.uuid);
        let Some(a) = w.group::<PlayerState>(c).and_then(|p| p.autopilot) else { continue };
        let (Some(ms), Some(physics)) = (c.movement.as_ref(), c.physics.as_ref()) else { continue };
        let stellar = if c.disabled.is_some() || c.exploding.is_some() || travel::jumping(w, c) { None }
            else { ai2::planets(w).find(|p| p.0 == a.target) };
        let Some((_, at, planet)) = stellar else {
            w.events.push(Event::AutopilotEnd { target: uuid });
            continue;
        };
        let (heading, throttle, arrived) =
            autopilot_steer(ms, physics, at, data.player.stellars[planet as usize].approach_range);
        let mut land_in = a.land_in;
        if arrived {
            if land_in <= 0.0 {
                w.events.push(Event::AutopilotLandPress { target: uuid });
                land_in = AUTOPILOT_LAND_PRESS_TICKS;
                if !data.travel.planets[planet as usize].landable {
                    w.events.push(Event::AutopilotEnd { target: uuid });
                }
            } else {
                land_in -= 1.0;
            }
        }
        w.group_mut::<PlayerState>(i).unwrap().autopilot =
            Some(Autopilot { target: a.target, heading, throttle: Some(throttle), land_in });
    }
}

/// The autopilot's stick, as `analogControl`'s.
#[inline]
pub(super) fn autopilot_stick(p: &PlayerState) -> Option<Analog> {
    p.autopilot.map(|a| Analog { heading: a.heading, throttle: a.throttle })
}

/// TS `AutopilotEndSystem`.
pub fn autopilot_end_system(w: &mut World, uuid: Uuid) {
    if let Some(p) = w.index_of(uuid).and_then(|i| w.group_mut::<PlayerState>(i)) {
        p.autopilot = None;
    }
}

/// The LandEvent's handlers: GateDepartureSystem, BoardingLandingResetSystem,
/// AutopilotLandedSystem. (That the ship has landed is the host's to act on:
/// its `removeEntity`.)
pub fn land(w: &mut World, data: &Data, uuid: Uuid, stellar: Uuid, planet: u16) {
    if w.index_of(uuid).is_none() {
        return;
    }
    if data.stage.has_player_escorts() { // player-escorts track
        // EscortLandOrderSystem, EscortFollowGateSystem
        if data.travel.planets[planet as usize].gate {
            leave::follow_gate(w, data, uuid, stellar);
        } else {
            leave::land_order(w, data, uuid, stellar);
        }
    }
    gate_departure_system(w, data, uuid, stellar, planet);
    super::board::landing_reset(w, uuid);
    if let Some(p) = w.index_of(uuid).and_then(|i| w.group::<PlayerState>(&w.entities[i].c)) {
        if p.autopilot.is_some() {
            w.events.push(Event::AutopilotEnd { target: uuid });
        }
    }
}

// ------------------------------------------------------------ gates

const WORMHOLE_WINDOW_MS: f64 = 7000.0;
const GATE_EMERGENCE_SPEED_FRACTION: f64 = 0.5;

/// TS `GateDepartureSystem`: through a wormhole. The ship is gone from the
/// world; the host has it from the GateTransitEvent, `GateArrival` and all.
fn gate_departure_system(w: &mut World, data: &Data, uuid: Uuid, stellar: Uuid, planet: u16) {
    // (`planets.find(planet.id === landed.id)`: the first with that id.)
    let landed = &data.travel.planets[planet as usize];
    if !landed.wormhole {
        return;
    }
    let draw = w.rng.next();
    let now = w.time.time;
    let destinations = &data.player.stellars[planet as usize].destinations;
    let held = if wormholes_original(w, data) { None } else { w.index_of(stellar) };
    let window = held.and_then(|i| w.group::<WorldEntityState>(&w.entities[i].c)?.wormhole_window)
        .filter(|x| now < x.until);
    let (destination, draw) = match window {
        Some(x) => (x.destination, x.draw),
        None => (destinations.get((draw * destinations.len() as f64).floor() as usize).copied(), draw),
    };
    if let Some(i) = held {
        w.group_or_insert::<WorldEntityState>(i).wormhole_window =
            Some(WormholeWindow { destination, draw, until: now + WORMHOLE_WINDOW_MS });
    }
    if let Some(i) = w.index_of(uuid) {
        w.group_or_insert::<TravelState>(i).gate_arrival =
            Some(GateArrival { destination: Some(destination), emergence_angle: landed.emergence_angle, draw });
        leave_combat(w, i);
        outbox::tell(w, "GateTransitEvent", Some(&[uuid]), |r, w| {
            r.entity(w, data, i, &[]);
            r.of("uuid", uuid);
            r.text("fromSpob", &landed.id);
            r.text_or_null("destinationSpob", destination.map(|d| data.player.spobs[d].as_str()));
        });
    }
    combat::delete_entity(w, data, uuid);
}

/// weapons_state.ts `leaveCombat`: no trigger is held any more, and nobody aimed at.
fn leave_combat(w: &mut World, i: usize) {
    let c = &mut w.entities[i].c;
    if matches!(c.target, Some(Some(_))) {
        c.target = Some(None);
    }
    let Some(h) = c.parts else { return };
    let (p, spill) = w.ship_parts.split(h);
    for s in p.state_mut(spill).into_iter().flatten() {
        s.firing = false;
        s.target = None;
    }
}

/// `roomRulesOf(entities).wormholes === 'original'`.
fn wormholes_original(w: &World, data: &Data) -> bool {
    crate::rules::of(w, data).wormholes_original
}

pub const ROOM_RULES: &str = "room rules";
pub const ROOM_SPEED: &str = "room speed";

/// room_speed.ts `roomSpeedOf(entities) === 2`.
pub fn double_speed(w: &World, data: &Data) -> bool {
    data.player.room_speed.and_then(|u| w.get(u)).and_then(|e| w.group::<WorldEntityState>(&e.c)?.room_speed)
        == Some(2.0)
}

/// `RoomSpeedComponentType`.
pub(crate) fn parse_speed(v: &Value) -> Result<f64, String> {
    v["speed"].as_f64().filter(|s| [1.0, 2.0].contains(s)).ok_or_else(|| format!("RoomSpeed.speed {}", v["speed"]))
}

/// The `WormholeWindow` of a stellar with `comps`, as it is held in mid-play. It leads where the wormhole does: those are also
/// the only spöbs whose numbers stay (crate::unused), whatever becomes of the pilots who name others.
pub(crate) fn parse_window(v: &Value, comps: &serde_json::Map<String, Value>, data: &mut Data) -> Result<WormholeWindow, String> {
    let gate = &comps.get("PlanetData").unwrap_or(&Value::Null)["gate"];
    if gate["kind"] != "wormhole" {
        return Err("unsupported: a WormholeWindow, and it is no wormhole".into());
    }
    let ends = gate["destinations"].as_array().map_or(&[][..], Vec::as_slice);
    let to = &v["destinationSpob"];
    let destination = match to {
        Value::Null if ends.is_empty() => None,
        Value::String(id) if ends.contains(to) => Some(data.player.spob(id)),
        _ => return Err(format!("unsupported: WormholeWindow.destinationSpob {to}, where this wormhole does not lead")),
    };
    let number = |k: &str| v[k].as_f64().ok_or_else(|| format!("WormholeWindow.{k} {}", v[k]));
    Ok(WormholeWindow { destination, draw: number("randomDraw")?, until: number("until")? })
}

/// TS `GateArrivalSystem`: a ship that came in with a GateArrival leaves the
/// gate at its destination.
fn gate_arrival_at(w: &mut World, data: &Data, i: usize) {
    let c = &w.entities[i].c;
    let Some(a) = w.group::<TravelState>(c).and_then(|t| t.gate_arrival) else { return };
    if c.movement.is_none() {
        return;
    }
    let speed = travel::ship_phys(w, c).map_or(0.0, |p| p.speed * GATE_EMERGENCE_SPEED_FRACTION);
    let gate = a.destination.flatten().and_then(|d| {
        let id = &data.player.spobs[d];
        ai2::planets(w).find(|p| data.travel.planets[p.2 as usize].id == *id)
    });
    if let Some((_, at, planet)) = gate {
        let angle = match data.travel.planets[planet as usize].emergence_angle.or(a.emergence_angle) {
            Some(d) => Angle::new(d * PI / 180.0),
            None => Angle::new(a.draw * 2.0 * PI - PI),
        };
        let ms = w.entities[i].c.movement.as_mut().unwrap();
        teleport(ms, Position::new(at.x(), at.y()), angle.unit_vector().scale(speed));
        ms.rotation = angle;
        ms.set_target_speed(Some(speed));
    }
    w.group_mut::<TravelState>(i).unwrap().gate_arrival = None;
    let uuid = w.entities[i].uuid;
    outbox::player_sound(w, uuid, "nova:130");
}

/// movement_plugin.ts `teleport`.
pub fn teleport(ms: &mut MovementState, position: Position, velocity: Vec2) {
    ms.position = position;
    ms.velocity = velocity;
    ms.set_teleport_count(Some(ms.teleport_count().unwrap_or(0.0) + 1.0));
}

// ------------------------------------------------------------ jumps

pub const FUEL_PER_JUMP: f64 = 100.0;

/// jump_plugin.ts `hopIsUnflyableFromHere(hop, from)`.
fn unflyable(data: &Data, hop: u16, from: u16) -> bool {
    hop == from || !data.systems[from as usize].links.contains(&hop)
}

/// JumpRouteReconcileSystem, PlayerJumpControl, JumpRouteProvider and
/// GateArrivalSystem, one after the other as TS runs them. Each acts on the
/// visited ship alone, so one pass over the ships is exact.
pub fn nav_block(w: &mut World, data: &Data) {
    if !super::any(w) && !w.travel.slots().iter().any(|t| t.gate_arrival.is_some()) {
        return;
    }
    for k in 0..w.kinds.ships.len() {
        let i = w.kinds.ships[k] as usize;
        if w.entities[i].c.player.is_some() {
            jump_route_reconcile_at(w, data, i);
            player_jump_control_at(w, data, i);
            w.group_mut::<PlayerState>(i).unwrap().route.get_or_insert_default();
        }
        gate_arrival_at(w, data, i);
    }
}

fn jump_route_reconcile_at(w: &mut World, data: &Data, i: usize) {
    if travel::jumping(w, &w.entities[i].c) {
        return;
    }
    let Some((p, s)) = w.group_split::<PlayerState>(i) else { return };
    let Some(route) = p.route.as_mut() else { return };
    let gone = route.of(&s.ids).iter().take_while(|&&h| unflyable(data, h, data.player.here)).count();
    if gone > 0 {
        route.drop_front(gone, &mut s.ids);
    }
}

fn player_jump_control_at(w: &mut World, data: &Data, i: usize) {
    let c = &w.entities[i].c;
    let p = w.group::<PlayerState>(c).expect("a player");
    let (Some(keys), Some(route), Some(ms)) = (p.controls, p.route.as_ref(), c.movement.as_ref()) else { return };
    let Some(parts) = w.parts(c) else { return };
    let (Some(sp), Some(fuel)) = (parts.ship_physics.as_ref(), parts.fuel) else { return };
    if !keys.down(key::HYPERJUMP) {
        return;
    }
    let arrival = w.group::<TravelState>(c).and_then(|t| t.hyperspace_arrival);
    let held_through_arrival = arrival.is_some() && !keys.started(key::HYPERJUMP);
    let radius = jump_radius(sp.num[phys::JUMP_DISTANCE_MOD]);
    let distance = Vec2::new(ms.position.x(), ms.position.y()).length();
    let ready = c.disabled.is_none() && !travel::jumping(w, c) && !route.is_empty()
        && (!(distance < radius) || held_through_arrival) && !(fuel.current < FUEL_PER_JUMP);
    let (multi, slowing) = (sp.num[phys::MULTI_JUMP], !sp.flag[phys::CAN_JUMP_WITHOUT_SLOWING]);
    if arrival.is_some() {
        w.group_mut::<TravelState>(i).unwrap().hyperspace_arrival = None;
    }
    if !ready {
        return;
    }
    let now = w.time.time;
    if let Some(a) = w.group_mut::<ShipStatus>(i).and_then(|s| s.cloak_active.as_mut()).filter(|a| a.active) {
        a.active = false;
        a.since = Some(now);
        let uuid = w.entities[i].uuid;
        outbox::player_sound(w, uuid, crate::systems::cloak::CLOAK_OFF_SOUND);
    }
    // resolveJumpHops
    let mut from = data.player.here;
    let mut n = 0;
    let (p, s) = w.group_split::<PlayerState>(i).expect("a player");
    let route = p.route.as_mut().expect("a route").of(&s.ids);
    for &hop in route {
        if n as f64 >= m::js_max(1.0, multi) || unflyable(data, hop, from) {
            break;
        }
        n += 1;
        from = hop;
    }
    // beginJump
    if n == 0 {
        return;
    }
    let at = |k: u16| data.systems[k as usize].position;
    let (a, b) = (at(data.player.here), at(route[0]));
    let heading = Vec2::new(b[0] - a[0], b[1] - a[1]);
    let direction = if heading.length() == 0.0 { 0.0 } else { heading.angle().angle };
    // (Its `via` went as the last jump ended.)
    let via = route[..n - 1].to_vec();
    if via.is_empty() {
        p.jump_via.take().iter_mut().for_each(|v| v.release(&mut s.ids));
    } else {
        p.jump_via.get_or_insert_default().set(&via, &mut s.ids);
    }
    p.route.as_mut().expect("a route").drop_front(n, &mut s.ids);
    let t = w.group_or_insert::<TravelState>(i);
    t.hyperspace_arrival = None;
    t.jump = Some(travel::Jump {
        stage: if slowing { travel::JumpStage::Stopping } else { travel::JumpStage::Aligning },
        direction,
        stage_start: None,
        brake: None,
        to: Some(from),
        follows: None,
        depart_at: None,
        double_speed: false,
    });
}

/// FighterJumpRecallSystem and EscortFollowJumpBeginSystem, for every player
/// whose own jump is under way: its escorts jump with it.
pub fn escorts_follow_jumps(w: &mut World, data: &Data) {
    let mut jumps: Vec<(Uuid, travel::Jump)> = Vec::new();
    for &i in &w.kinds.ships {
        let e = &w.entities[i as usize];
        if e.c.player.is_some() {
            jumps.extend(w.group::<TravelState>(&e.c).and_then(|t| t.jump)
                .filter(|j| j.to.is_some() && j.follows.is_none()).map(|j| (e.uuid, j)));
        }
    }
    for &(uuid, _) in &jumps {
        leave::recall_fighters(w, data, uuid);
    }
    for &(uuid, jump) in &jumps {
        leave::follow_jump_begin(w, data, uuid, jump.direction, |w, i, f| {
            w.group_or_insert::<TravelState>(i).jump = Some(travel::Jump {
                stage: f.stage,
                direction: f.direction,
                stage_start: None,
                brake: None,
                to: jump.to,
                follows: Some(f.follows),
                depart_at: None,
                double_speed: false,
            });
        });
    }
}

/// jump_readiness.ts `jumpRadiusFor(JUMP_DISTANCE, mod)`.
pub fn jump_radius(jump_distance_mod: f64) -> f64 {
    m::js_max(0.0, travel::JUMP_DISTANCE + jump_distance_mod)
}

/// JumpDisableCancelSystem gives a cancelled jump's hops back: those it
/// passes through, then its destination.
pub fn return_to_route(w: &mut World, i: usize, to: u16) {
    let Some((p, s)) = w.group_split::<PlayerState>(i) else { return };
    let mut hops = Vec::new();
    if let Some(mut via) = p.jump_via.take() {
        hops.extend_from_slice(via.of(&s.ids));
        via.release(&mut s.ids);
    }
    hops.push(to);
    if let Some(r) = p.route.as_mut() {
        if !r.of(&s.ids).starts_with(&hops) {
            r.push_front(&hops, &mut s.ids);
        }
    }
}

/// TS `JumpFromSystem` (InitiateJumpEvent handler): the ship leaves the
/// world, and the host has it from the FinishJumpEvent.
pub fn jump_from_system(w: &mut World, data: &Data, uuid: Uuid) {
    let jump = w.get(uuid).and_then(|e| w.group::<TravelState>(&e.c)?.jump);
    let follower = jump.is_some_and(|j| j.follows.is_some());
    if data.stage.has_player_escorts() { // player-escorts track
        // EscortDepartJumpSystem, EscortFollowJumpSystem
        let to = jump.and_then(|j| j.to).map_or("", |to| &data.systems[to as usize].id);
        if follower {
            leave::depart_jump(w, data, uuid, jump.unwrap().follows.unwrap(), to);
        } else if super::is_controlled(w, uuid) {
            leave::follow_jump(w, data, uuid, to);
        }
    }
    if !follower {
        if let Some((i, to)) = w.index_of(uuid).zip(jump.and_then(|j| j.to)) {
            outbox::tell(w, "FinishJumpEvent", Some(&[uuid]), |r, w| {
                r.entity(w, data, i, &["Boarded"]);
                r.of("uuid", uuid);
                r.text("to", &data.systems[to as usize].id);
            });
        }
        combat::delete_entity(w, data, uuid);
    }
}

/// TS `applySimulationInput` 'setJumpRoute'.
pub fn apply_set_jump_route(w: &mut World, i: usize, route: &[u16]) {
    let Some((p, s)) = w.group_split::<PlayerState>(i) else { return };
    if let Some(r) = p.route.as_mut() {
        r.set(route, &mut s.ids);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn masks_beyond_128_bits() {
        let m = |s: &str| mask(&serde_json::json!(s));
        let bit = |b: usize| m(&format!("0x{:x}{}", 1 << (b % 4), "0".repeat(b / 4))).unwrap();
        assert_eq!(m("0"), Ok(Mask::default()));
        assert_eq!(m("0x0"), Ok(Mask::default()));
        assert_eq!(mask(&Value::Null), Ok(Mask::default()));
        assert_eq!(m("24"), m("0x18"));
        assert_eq!(m(&format!("0x{}18", "0".repeat(80))), m("0x18"));
        let all = [0, 3, 127, 128, 143, 255].map(bit);
        for (k, &a) in all.iter().enumerate() {
            for (j, &b) in all.iter().enumerate() {
                assert_eq!(a.within(b), k == j, "{k} {j}");
            }
            let rest = all.iter().enumerate().filter(|&(j, _)| j != k).fold(Mask::default(), |m, (_, &b)| m.or(b));
            assert!(!a.within(rest) && a.within(rest.or(a)) && Mask::default().within(a));
        }
        assert_eq!(m(&format!("0x{}", "f".repeat(64))).unwrap(), Mask([u128::MAX; 2]));
        for bad in [format!("0x1{}", "0".repeat(64)), "0xg".into(), "0x".to_string() + "é", "".into()] {
            assert!(m(&bad).is_err(), "{bad}");
        }
    }
}
