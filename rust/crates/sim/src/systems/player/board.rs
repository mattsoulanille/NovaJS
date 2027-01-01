//! Boarding a hulk (encounters/boarding_plugin.ts BoardingGateSystem,
//! BoardingActionSystem; ship/boarding_component.ts, ship/booty.ts): coming
//! alongside, what there is to take, taking it, and the capture roll. What
//! the pilot then does with a prize (`captureShip`): `capture`.
//!
//! A pilot's own escorts, fighters and bays: `own_fleet`; mission ships:
//! crate::systems::missions::boarding. BoardingBlockedEvent,
//! BoardGrantEvent, BoardingRepelledEvent, PlunderSelfDestructEvent and the
//! boarding sound go to the client only.

use super::{cargo, key, outfits};
use crate::components::*;
use crate::data::Data;
use crate::events::Event;
use crate::groups::{NpcExtra, PlayerState, ShipStatus, TravelState};
use crate::outbox;
use crate::systems::missions::boarding;
use crate::systems::player_escorts::pool;
use crate::systems::reputation as law;
use crate::systems::ai2::plunder::{avalanche, capture_odds, hash_string};
use crate::systems::ai2::{self, Boarded, Taken};
use crate::systems::weapons::js_str_cmp;
use crate::world::{Uuid, World};
use detmath as m;
use serde_json::Value;

/// TS `BoardingState`.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Boarding {
    pub target: Uuid,
    pub credits_available: f64,
    pub ammo_available: f64,
    pub capture_odds: f64,
    pub taken: Taken,
    pub capture: Capture,
    pub crime_applied: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Capture { None, Failed, Succeeded, Assigned }

impl Capture {
    pub fn as_str(self) -> &'static str {
        match self {
            Capture::None => "none",
            Capture::Failed => "failed",
            Capture::Succeeded => "succeeded",
            Capture::Assigned => "assigned",
        }
    }
}

/// What a pilot's boarding took of a ship's TS `BootyComponent`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum BootySpent {
    /// The përs's grant is gone, the rest stays.
    Grant,
    /// No BootyComponent any more (a captured ship).
    All,
}

/// TS `Booty`, of a düde ship (`flags`) or a përs (`credits`, `grant`).
#[derive(Debug, Clone, Default)]
pub struct PersBooty {
    pub credits: f64,
    pub grant: Option<Grant>,
    /// The component's value without `grant`.
    pub rest: Value,
}

#[derive(Debug, Clone)]
pub struct Grant {
    pub outfits: Vec<u16>,
    pub count: f64,
    pub chance: f64,
}

impl PersBooty {
    /// The oütfs it can grant.
    pub(crate) fn granted(&self) -> &[u16] {
        self.grant.as_ref().map_or(&[], |g| &g.outfits)
    }
}

/// ShipData fields, by shïp index.
#[derive(Debug, Clone, Default)]
pub struct Hull {
    pub sprite_width: f64,
    pub price: f64,
}

#[derive(Debug, Clone, Default)]
pub struct BoardData {
    /// By `EncounterData::pers` index.
    pub pers: Vec<PersBooty>,
}

/// What a përs gives of an oütf: the game files hold it as 16 bits.
const MAX_GRANT: f64 = 32_767.0;

/// The `grant` that `whose` Booty says. (It is of the data's own oütfs; what a wëap makes of itself no përs gives, and nothing here `outfits::bring`s it.)
pub(crate) fn grant(whose: &str, g: &Value, data: &Data) -> Result<Grant, String> {
    let outfits = g["outfits"].as_array().ok_or("grant.outfits")?.iter()
        .filter_map(|v| v.as_str().ok_or("grant.outfits".to_string()).and_then(|o| data.named_outfit(whose, o)).transpose())
        .map(|o| o.and_then(|o| if data.is_made(o) { Err(crate::tables::lacking(whose, "oütf", &data.outfits[o as usize].id)) } else { Ok(o) }))
        .collect::<Result<_, _>>()?;
    Ok(Grant { outfits, count: crate::intake::count(g["count"].as_f64().ok_or("grant.count")?, MAX_GRANT, "of an oütf in a përs' grant")?,
        chance: g["chance"].as_f64().ok_or("grant.chance")? })
}

pub(crate) fn pers_booty(whose: &str, booty: &Value, data: &Data) -> Result<PersBooty, String> {
    let mut rest = booty.clone();
    let grant = rest.as_object_mut().and_then(|o| o.remove("grant")).map(|g| grant(whose, &g, data)).transpose()?;
    Ok(PersBooty { credits: rest["credits"].as_f64().ok_or_else(|| format!("{whose}: booty"))?, grant, rest })
}

pub(crate) fn load(data: &mut Data) -> Result<(), String> {
    let mut pers = Vec::new();
    for p in &data.encounters.pers {
        pers.push(pers_booty(&format!("përs {}", p.id), &p.booty, data)?);
    }
    data.player.board = BoardData { pers };
    Ok(())
}

/// A ship's Booty.
enum Booty<'a> {
    None,
    Flags(f64),
    /// Whether the grant is gone.
    Pers(std::borrow::Cow<'a, PersBooty>, bool),
}

fn booty_of<'a>(w: &World, data: &'a Data, c: &Components) -> Booty<'a> {
    let Some(t) = w.group::<TravelState>(c) else { return Booty::None };
    if let Some(p) = t.person {
        return p.booty(data).map_or(Booty::None, |b| Booty::Pers(std::borrow::Cow::Owned(pers_booty("", &b, data).expect("booty_text saw it")), false));
    }
    match (t.booty_spent, t.pers, t.booty_flags) {
        (Some(BootySpent::All), ..) => Booty::None,
        (spent, Some(p), _) => Booty::Pers(std::borrow::Cow::Borrowed(&data.player.board.pers[p as usize]), spent.is_some()),
        (_, None, Some(f)) => Booty::Flags(f),
        _ => Booty::None,
    }
}

// ------------------------------------------------------------ coming alongside

const BOARD_RANGE_DEFAULT_SPRITE_WIDTH: f64 = 48.0;
const BOARD_REL_SPEED_SQUARED: f64 = 7.5 * 7.5;
const BOARD_TOO_FAST_REL_SPEED_SQUARED: f64 = 13.5 * 13.5;
const AXIS_ALIGN_TOLERANCE_RAD: f64 = 29.0 * m::PI / 180.0;

fn boarding_range(target_width: f64, boarder_width: f64) -> f64 {
    let width = |x: f64| if x > 0.0 { x } else { BOARD_RANGE_DEFAULT_SPRITE_WIDTH };
    7.0 / 16.0 * width(target_width) + 1.0 / 16.0 * width(boarder_width)
}

/// `matchBoardedVelocity`.
pub(super) fn match_velocity(w: &mut World, i: usize, target: usize) {
    let v = w.entities[target].c.movement.unwrap().velocity;
    let ms = w.entities[i].c.movement.as_mut().unwrap();
    ms.velocity = v;
    if ms.target_speed().is_some() {
        ms.set_target_speed(Some(v.length()));
    }
}

/// `capturable`: no pilot's, no derelict.
pub(super) fn capturable(data: &Data, c: &Components) -> bool {
    !super::controlled(c) && !c.govt.is_some_and(|g| data.govts[g as usize].starts_disabled)
}

/// `boardDraw`'s and `captureOddsDraw`'s hash.
fn draw_bits(data: &Data, what: &str, boarder: Uuid, victim: Uuid, roll: f64) -> u32 {
    let bits = (roll * 4294967296.0).floor() as u32;
    avalanche(hash_string(&format!("{}:{}:{}:{}", what, data.format_uuid(boarder), data.format_uuid(victim), bits)))
}

/// booty.ts `creditBooty`.
fn credit_booty(price: f64, roll: f64) -> f64 {
    let base = (m::js_max(0.0, price) / 40.0 / 250.0).floor() * 250.0;
    let steps = (base / 1000.0).floor();
    let k = if steps > 0.0 { m::js_min(steps - 1.0, m::js_max(0.0, (roll * steps).floor())) } else { 0.0 };
    m::js_max(1000.0, base + k * 1000.0)
}

/// boarding_plugin.ts: the beep of a board.
const BOARD_SOUND: &str = "nova:390";
const DUDE_BOOTY_MONEY: u32 = 0x40;

/// `bootyCredits`.
fn booty_credits(b: &Booty, price: f64, roll: f64) -> f64 {
    match b {
        Booty::Pers(p, _) if p.credits <= 0.0 => 0.0,
        Booty::Pers(p, _) => m::round(p.credits * (1.0 - 0.25 + 2.0 * 0.25 * roll)),
        Booty::Flags(f) if m::to_int32(*f) as u32 & DUDE_BOOTY_MONEY == 0 => 0.0,
        _ => credit_booty(price, roll),
    }
}

/// `bootyCargo`: a commodity and how many tons.
fn booty_cargo(b: &Booty, space: f64, pick: f64, amount: f64) -> Option<(usize, f64)> {
    let Booty::Flags(f) = b else { return None };
    let commodities: Vec<usize> = (0..6).filter(|k| m::to_int32(*f) as u32 >> k & 1 == 1).collect();
    let tons = (m::js_max(0.0, space) * (0.5 + (1.0 - 0.5) * amount)).floor();
    if commodities.is_empty() || tons <= 0.0 {
        return None;
    }
    let n = commodities.len() as f64;
    Some((commodities[m::js_min(n - 1.0, m::js_max(0.0, (pick * n).floor())) as usize], tons))
}

/// `bootyGrant`.
fn booty_grant(g: &Grant, chance: f64, pick: f64, amount: f64) -> Option<(u16, f64)> {
    if g.outfits.is_empty() || g.count <= 0.0 || chance * 100.0 >= g.chance {
        return None;
    }
    let least = (g.count / 2.0).ceil();
    let count = m::js_min(g.count, least + m::js_max(0.0, (amount * (g.count - least + 1.0)).floor()));
    let n = g.outfits.len() as f64;
    let outfit = g.outfits[m::js_min(n - 1.0, m::js_max(0.0, (pick * n).floor())) as usize];
    (count > 0.0).then_some((outfit, count))
}

/// `boarderMarines`: extra crew, odds points.
fn marines(o: Option<&[(u16, f64)]>, data: &Data) -> (f64, f64) {
    let (mut crew, mut points) = (0.0, 0.0);
    for &(id, count) in o.into_iter().flatten() {
        let count = m::js_max(0.0, count.floor());
        let value = data.outfit_mounts[id as usize].marines.trunc();
        if count <= 0.0 || value == 0.0 {
            continue;
        }
        if value > 0.0 {
            crew += value * count;
        } else {
            points += m::js_min(100.0, -value) * count;
        }
    }
    (crew, points)
}

/// `planAmmoPlunder(ammoPlunderInputs(...))`: [oütf, rounds].
fn plan_ammo(boarder: &ShipParts, spill: &crate::spill::Spill, victim: Option<&[(u16, f64)]>, data: &Data) -> Vec<(u16, f64)> {
    let mut plan: Vec<(u16, f64)> = Vec::new();
    let Some(victim) = victim else { return plan };
    let info = |id: u16| &data.outfit_mounts[id as usize];
    let feeds = |id: u16, weapon: u16| info(id).ammo_weapon == Some(weapon);
    let mut theirs: Vec<(u16, f64)> = victim.to_vec();
    theirs.sort_by(|a, b| js_str_cmp(&data.outfits[a.0 as usize].id, &data.outfits[b.0 as usize].id));
    for (id, count) in theirs {
        let available = m::js_max(0.0, count.floor());
        let Some(weapon) = info(id).ammo_weapon.filter(|_| available > 0.0) else { continue };
        let launchers = boarder.state_in(spill).and_then(|ws| ws.iter().find(|s| s.weapon == weapon))
            .map_or(0.0, |s| s.count);
        if launchers <= 0.0 {
            continue;
        }
        let max_ammo = data.weapon_mounts[weapon as usize].max_ammo;
        let capacity = if max_ammo > 0.0 { max_ammo * launchers }
            else if info(id).max > 0.0 { info(id).max } else { f64::INFINITY };
        let mine = boarder.outfits_in(spill).map_or(0.0, |o| o.iter()
            .filter(|s| feeds(s.0, weapon)).fold(0.0, |n, s| n + s.1));
        let committed = plan.iter().filter(|p| feeds(p.0, weapon)).fold(0.0, |n, p| n + p.1);
        let take = m::js_min(available, m::js_max(0.0, capacity - (mine + committed)));
        if take > 0.0 {
            plan.push((id, take));
        }
    }
    plan
}

/// The refusal of a board, told to the pilot of `ship` alone.
fn blocked(w: &mut World, ship: Uuid, reason: &str) {
    outbox::tell(w, "BoardingBlockedEvent", Some(&[ship]), |r, _| r.text("reason", reason));
}

/// TS `BoardingGateSystem` (ShipControlEvent handler).
pub fn boarding_gate_system(w: &mut World, data: &Data, uuid: Uuid) {
    let Some(i) = w.index_of(uuid) else { return };
    let c = &w.entities[i].c;
    let Some(p) = w.group::<PlayerState>(c) else { return };
    if !p.controls.is_some_and(|k| k.started(key::BOARD)) || p.boarding.is_some() {
        return;
    }
    let (Some(me), Some(my_ship), Some(selected)) = (c.movement, c.ship, c.target) else { return };
    let now = w.time.time;
    if super::nav::cloak_blocks_pilot(w.group::<ShipStatus>(c).and_then(|s| s.cloak_active).as_ref(), now) {
        return;
    }
    let Some(target) = selected.filter(|&t| t != uuid) else { return blocked(w, uuid, "noTarget") };
    let Some(ti) = w.index_of(target) else { return blocked(w, uuid, "noTarget") };
    let tc = &w.entities[ti].c;
    // (A Removed entity is not in the uuid index.)
    let (Some(ship), Some(tm)) = (tc.ship, tc.movement) else { return blocked(w, uuid, "noTarget") };
    let boarded = ai2::extra(w, tc).and_then(|x| x.boarded);
    if boarded.is_some_and(|b| b.active == Some(true) && w.get(b.boarder)
        .and_then(|e| w.group::<PlayerState>(&e.c)?.boarding).is_some_and(|s| s.target == target)) {
        return blocked(w, uuid, "notDisabled");
    }
    // ---- missions track: a mission's ship
    let mission = boarding::mission_ship_board(w, data, ti, uuid);
    let waiting_rescue = mission != boarding::Board::Plain && ai2::waiting_for_rescue(tc, ai2::extra(w, tc));
    if boarding::board_spent(w, data, ti) {
        return blocked(w, uuid, "alreadyBoarded");
    }
    let offset = tm.position.subtract(me.position.v).v;
    let hulls = &data.ship_board;
    let diff = m::abs(me.rotation.subtract_angle(tm.rotation).angle);
    let rel_speed = tm.velocity.subtract(me.velocity).length_squared();
    let crew = data.ship_ai[ship as usize].crew;
    // `boardingBlockedReason`
    let reason = if tc.exploding.is_some() {
        "noTarget"
    } else if !(tc.disabled.is_some() || waiting_rescue) {
        "notDisabled"
    } else if crew <= 0.0 {
        "noCrew"
    } else if rel_speed >= BOARD_TOO_FAST_REL_SPEED_SQUARED {
        "tooFast"
    } else if m::js_max(m::abs(offset.x), m::abs(offset.y))
        > boarding_range(hulls[ship as usize].sprite_width, hulls[my_ship as usize].sprite_width)
        || rel_speed >= BOARD_REL_SPEED_SQUARED {
        "tooFar"
    } else if !(diff <= AXIS_ALIGN_TOLERANCE_RAD || diff >= m::PI - AXIS_ALIGN_TOLERANCE_RAD) {
        "notAligned"
    } else {
        ""
    };
    if !reason.is_empty() {
        return blocked(w, uuid, reason);
    }
    // ---- missions track
    match mission {
        boarding::Board::Plain => {}
        boarding::Board::Refuse => return blocked(w, uuid, "alreadyBoarded"),
        boarding::Board::Silent { owner, mission } => {
            boarding::spend_silent(w, ti, owner, mission, uuid);
            return match_velocity(w, i, ti);
        }
        boarding::Board::Retrieve { owner, mission } => {
            let cargo = boarding::retrieve_cargo(w, data, ti, owner, mission);
            match_velocity(w, i, ti);
            return outbox::tell(w, "MissionCargoRetrievedEvent", Some(&[uuid]), |r, _| r.number("cargoType", cargo));
        }
        boarding::Board::Deferred { energy_transfer } => {
            boarding::board_deferred(w, ti, uuid);
            match_velocity(w, i, ti);
            return outbox::tell(w, "RescueBoardedEvent", Some(&[uuid]), |r, _| r.flag("energyTransfer", energy_transfer));
        }
    }
    if super::own_fleet::board_own(w, data, i, ti) {
        return;
    }
    let (c, tc) = (&w.entities[i].c, &w.entities[ti].c);
    let none = ShipParts::EMPTY;
    let parts = w.parts(c).unwrap_or(&none);
    let theirs = w.parts(tc).unwrap_or(&none);
    let ammo_available = plan_ammo(parts, w.spill(), theirs.outfits_in(w.spill()), data).iter().fold(0.0, |n, p| n + p.1);
    if boarded.is_some_and(|b| b.plundered == Some(true)) {
        return blocked(w, uuid, "alreadyBoarded");
    }
    let prior = boarded.map_or(Taken::default(), |b| b.taken);
    let (marine_crew, odds_points) = marines(parts.outfits_in(w.spill()), data);
    let roll = w.rng.next();
    let tc = &w.entities[ti].c;
    let booty = booty_of(w, data, tc);
    let draw = |what: &str| draw_bits(data, &format!("board:{}", what), uuid, target, roll) as f64 / 4294967296.0;
    let hold_size = data.ship_state[ship as usize].physics.num[phys::FREE_CARGO];
    let freight = if prior.has(Taken::CARGO) { None } else {
        booty_cargo(&booty, hold_size, draw("cargo:pick"), draw("cargo:amount"))
    };
    let credits_available = booty_credits(&booty, hulls[ship as usize].price, roll);
    let grant = match &booty {
        Booty::Pers(p, false) => p.grant.as_ref(),
        _ => None,
    };
    if let Some((commodity, tons)) = freight {
        w.group_or_insert::<ShipParts>(ti);
        let h = w.entities[ti].c.parts.unwrap();
        let mut full = w.ship_parts.get(h).cargo_in(w.spill()).map_or_else(Vec::new, |c| c.to_vec());
        let tons = m::js_min(tons, hold_size - cargo::used(&full));
        if tons > 0.0 {
            cargo::add(&mut full, data.commodities[commodity], tons);
            w.set_cargo(h, &full);
        }
    }
    if let Some(g) = grant {
        let t = w.group_mut::<TravelState>(ti).unwrap();
        match &mut t.person {
            Some(p) => {
                p.grant = None;
                crate::systems::encounters::one_form(t, data);
            }
            None => t.booty_spent = Some(BootySpent::Grant),
        }
        let granted = booty_grant(g, draw("grant:chance"), draw("grant:pick"), draw("grant:amount"));
        let h = w.entities[i].c.parts;
        let mine = h.and_then(|h| Some((h, w.ship_parts.get(h).outfits_in(w.spill())?.to_vec())));
        if let (Some((outfit, count)), Some((h, mut o))) = (granted, mine) {
            outfits::add(&mut o, outfit, count);
            w.set_outfits(h, &o);
            outfits::edited(w, data, i, &[(outfit, count)], false);
            outbox::tell(w, "BoardGrantEvent", Some(&[uuid]), |r, _| {
                r.text("outfit", &data.outfits[outfit as usize].id);
                r.number("count", count);
            });
        }
    }
    let my_crew = data.ship_ai[my_ship as usize].crew;
    let attackers = if my_crew > 0.0 { my_crew + marine_crew } else { 0.0 };
    w.group_mut::<PlayerState>(i).unwrap().boarding = Some(Boarding {
        target,
        credits_available,
        ammo_available,
        capture_odds: capture_odds(attackers, crew, draw_bits(data, "capture:odds", uuid, target, roll), odds_points),
        taken: prior,
        capture: Capture::None,
        crime_applied: false,
    });
    w.group_or_insert::<NpcExtra>(ti).boarded =
        Some(Boarded { boarder: uuid, active: Some(true), plundered: Some(true), taken: prior });
    match_velocity(w, i, ti);
    outbox::player_sound(w, uuid, BOARD_SOUND);
}

// ------------------------------------------------------------ aboard

/// `endBoardingSession`.
fn end_session(w: &mut World, i: usize, target: Option<usize>) {
    w.group_mut::<PlayerState>(i).unwrap().boarding = None;
    if let Some(b) = target.and_then(|t| w.group_mut::<NpcExtra>(t)).and_then(|x| x.boarded.as_mut()) {
        b.active = Some(false);
    }
}

/// `applyBoardCrime`: boarding a ship of `govt` goes on the record of the
/// pilot at `i`. (missions track)
pub(super) fn charge_crime(w: &mut World, data: &Data, i: usize, govt: Option<u16>) {
    let e = &w.entities[i];
    if let Some(govt) = govt.filter(|_| law::has_records(w, e.uuid, &e.c)) {
        law::charge_crime(w, data, e.uuid, govt, &[law::Crime::Board]);
        crate::systems::npc::forget_hit_facts();
    }
}

/// BoardingActionSystem's `chargeCrime`: once a session.
fn charge_session(w: &mut World, data: &Data, i: usize, ti: usize, b: &mut Boarding) {
    if !std::mem::replace(&mut b.crime_applied, true) {
        charge_crime(w, data, i, w.entities[ti].c.govt);
    }
}

/// `tripPlunderSelfDestruct`: whether the hulk blows itself up.
fn trips(w: &mut World, ti: usize, chance: f64) -> bool {
    let c = &w.entities[ti].c;
    if super::controlled(c) || crate::systems::missions::mission_ship(w, c).is_some() /* missions-track hook */ || w.rng.next() >= chance {
        return false;
    }
    w.group_or_insert::<ShipStatus>(ti).attribution.get_or_insert_default().kill_credited = Some(true);
    let time = w.time.time;
    let e = &mut w.entities[ti];
    if let Some(s) = e.c.shield.as_mut() {
        s.current = s.min;
    }
    if let Some(a) = e.c.armor.as_mut() {
        a.current = 0.0;
    }
    let target = e.uuid;
    outbox::emit(w, Event::ZeroArmor { target, time });
    true
}

/// TS `BoardingActionSystem` (ShipControlEvent handler).
pub fn boarding_action_system(w: &mut World, data: &Data, uuid: Uuid) {
    let Some(i) = w.index_of(uuid) else { return };
    let c = &w.entities[i].c;
    let Some(p) = w.group::<PlayerState>(c) else { return };
    let (Some(keys), Some(mut b), Some(_)) = (p.controls, p.boarding, p.credits) else { return };
    let Some(parts) = w.parts(c).filter(|_| c.ship.is_some()) else { return };
    let (Some(_), Some(_), Some(_)) = (&parts.cargo, &parts.ship_physics, &parts.fuel) else { return };
    let target = w.index_of(b.target);
    if keys.started(key::PLUNDER_OFFER_ONLY) {
        // `endBoardingForOffer`
        if let Some(t) = target.filter(|&t| w.group::<TravelState>(&w.entities[t].c).is_some_and(|t| t.pers.is_some() || t.person.is_some())
            && w.group::<crate::systems::missions::MissionState>(&w.entities[t].c)
                .is_none_or(|m| m.offer_spent.is_none())) { // missions-track hook
            if let Some(b) = w.group_mut::<NpcExtra>(t).and_then(|x| x.boarded.as_mut()) {
                b.plundered = Some(false);
            }
        }
        end_session(w, i, target);
        return;
    }
    let Some(ti) = target.filter(|&t| !keys.started(key::PLUNDER_DONE) && w.entities[t].c.disabled.is_some()) else {
        end_session(w, i, target);
        return;
    };
    // Each item in turn: what is taken is written before the hulk may blow.
    let save = |w: &mut World, b: &Boarding| w.group_mut::<PlayerState>(i).unwrap().boarding = Some(*b);
    for (press, item, chance) in [(key::PLUNDER_CARGO, Taken::CARGO, 0.85), (key::PLUNDER_CREDITS, Taken::CREDITS, 0.25),
        (key::PLUNDER_FUEL, Taken::FUEL, 0.5), (key::PLUNDER_AMMO, Taken::AMMO, 0.85)] {
        if !keys.started(press) || b.taken.has(item) {
            continue;
        }
        b.taken.add(item);
        // `markBootyTaken`
        w.group_or_insert::<NpcExtra>(ti).boarded.get_or_insert(Boarded { boarder: uuid, active: Some(true),
            plundered: None, taken: Taken::default() }).taken.add(item);
        match item {
            Taken::CARGO => take_cargo(w, data, i, ti),
            Taken::CREDITS => *w.group_mut::<PlayerState>(i).unwrap().credits.as_mut().unwrap() += b.credits_available,
            Taken::FUEL => take_fuel(w, i, ti),
            _ => take_ammo(w, data, i, ti),
        }
        charge_session(w, data, i, ti, &mut b);
        save(w, &b);
        if trips(w, ti, chance) {
            end_session(w, i, Some(ti));
            return outbox::tell(w, "PlunderSelfDestructEvent", Some(&[uuid]), |_, _| {});
        }
    }
    if keys.started(key::PLUNDER_CAPTURE) && b.capture == Capture::None && capturable(data, &w.entities[ti].c)
        && super::own_fleet::room_for_an_escort(w, uuid) {
        charge_session(w, data, i, ti, &mut b);
        if trips(w, ti, 0.1) {
            end_session(w, i, Some(ti));
            return outbox::tell(w, "PlunderSelfDestructEvent", Some(&[uuid]), |_, _| {});
        }
        let won = w.rng.next() < b.capture_odds / 100.0;
        if !won {
            end_session(w, i, Some(ti));
            return outbox::tell(w, "BoardingRepelledEvent", Some(&[uuid]), |_, _| {});
        }
        b.capture = Capture::Succeeded;
        save(w, &b);
    }
}

/// `planCargoPlunder` into the pilot's fleet (its cargo escorts' holds first).
fn take_cargo(w: &mut World, data: &Data, i: usize, ti: usize) {
    let Some(mut fleet) = pool::flight_fleet(w, data, w.entities[i].uuid, None) else { return };
    let Some(th) = w.entities[ti].c.parts else { return };
    let Some(mut theirs) = w.ship_parts.get(th).cargo_in(w.spill()).map(|c| c.to_vec()) else { return };
    let mut remaining = m::js_max(0.0, pool::fleet_free(&fleet.holds).floor());
    let mut keys = theirs.clone();
    keys.sort_by(|a, b| js_str_cmp(&data.cargo_keys[a.0], &data.cargo_keys[b.0]));
    for (key, available) in keys {
        if remaining <= 0.0 {
            break;
        }
        let planned = m::js_min(available, remaining);
        if planned > 0.0 {
            remaining -= planned;
            let tons = pool::add(data, &mut fleet.holds, key, planned);
            if available - tons > 0.0 {
                cargo::set(&mut theirs, key, available - tons);
            } else {
                cargo::take(&mut theirs, key, f64::INFINITY);
            }
        }
    }
    fleet.write_back(w);
    w.set_cargo(th, &theirs);
}

fn take_fuel(w: &mut World, i: usize, ti: usize) {
    let (Some(mh), Some(th)) = (w.entities[i].c.parts, w.entities[ti].c.parts) else { return };
    let Some(theirs) = w.ship_parts.get(th).fuel else { return };
    let mine = w.ship_parts.get_mut(mh).fuel.as_mut().unwrap();
    // `fuelTransferAmount`
    let moved = m::js_max(0.0, m::js_min(theirs.current, mine.max - mine.current));
    mine.current += moved;
    w.ship_parts.get_mut(th).fuel.as_mut().unwrap().current -= moved;
}

fn take_ammo(w: &mut World, data: &Data, i: usize, ti: usize) {
    let (Some(mh), Some(th)) = (w.entities[i].c.parts, w.entities[ti].c.parts) else { return };
    let own = |h| w.ship_parts.get(h).outfits_in(w.spill()).map(|o| o.to_vec());
    let (Some(mut mine), Some(mut theirs)) = (own(mh), own(th)) else { return };
    let mut taken = plan_ammo(w.ship_parts.get(mh), w.spill(), Some(&theirs), data);
    for &(id, rounds) in &taken {
        let left = outfits::count(&theirs, id) - rounds;
        outfits::add(&mut theirs, id, -rounds);
        if left <= 0.0 {
            outfits::remove(&mut theirs, id);
        }
        outfits::add(&mut mine, id, rounds);
    }
    w.set_outfits(mh, &mine);
    w.set_outfits(th, &theirs);
    outfits::edited(w, data, i, &taken, true);
    taken.iter_mut().for_each(|t| t.1 = -t.1);
    outfits::edited(w, data, ti, &taken, true);
}

/// TS `BoardingLandingResetSystem` (LandEvent handler): down on a stellar a
/// ship may be plundered again, and its bribes are spent.
pub fn landing_reset(w: &mut World, uuid: Uuid) {
    let Some(i) = w.index_of(uuid) else { return };
    if let Some(x) = w.group_mut::<NpcExtra>(i) {
        x.boarded = None;
    }
    boarding::end_contraband_hostility(w, i); // missions-track hook
    if let Some(p) = w.group_mut::<PlayerState>(i) {
        p.bribes = None;
    }
}

/// A genesis pilot's BoardingComponent.
pub(crate) fn parse(v: &Value, name: &str, data: &Data) -> Result<Boarding, String> {
    let num = |k: &str| v[k].as_f64().ok_or_else(|| format!("{}: Boarding.{}", name, k));
    Ok(Boarding {
        target: v["target"].as_str().and_then(|s| data.parse_uuid(s)).ok_or_else(|| format!("{}: Boarding.target", name))?,
        credits_available: num("creditsAvailable")?,
        ammo_available: num("ammoAvailable")?,
        capture_odds: num("captureOdds")?,
        taken: Taken::parse(v, name, true)?,
        capture: [Capture::None, Capture::Failed, Capture::Succeeded, Capture::Assigned].into_iter()
            .find(|c| Some(c.as_str()) == v["capture"].as_str()).ok_or_else(|| format!("{}: Boarding.capture", name))?,
        crime_applied: v["crimeApplied"] == true,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    /// boarding_component_test.ts, booty_test.ts.
    #[test]
    fn credits_and_cargo() {
        assert_eq!(credit_booty(0.0, 0.9), 1000.0);
        assert_eq!(credit_booty(1_000_000.0, 0.0), 25_000.0);
        assert_eq!(credit_booty(1_000_000.0, 0.999), 49_000.0);
        assert_eq!(booty_cargo(&Booty::Flags(5.0), 100.0, 0.9, 0.0), Some((2, 50.0)));
        assert_eq!(booty_cargo(&Booty::Flags(64.0), 100.0, 0.9, 0.0), None);
        // (`flags & bit` of JS, whatever number a record has there: all six, and the lowest.)
        assert_eq!(booty_cargo(&Booty::Flags(-1.0), 100.0, 0.99, 0.0), Some((5, 50.0)));
        assert_eq!(booty_cargo(&Booty::Flags(4_294_967_297.0), 100.0, 0.99, 0.0), Some((0, 50.0)));
        assert_eq!(booty_credits(&Booty::Flags(1.0), 1e6, 0.5), 0.0);
        assert_eq!(boarding_range(0.0, 32.0), 23.0);
    }
}
