//! The `hail` input: encounters/hail_plugin.ts `applyHail` (help and fuel
//! for sale, bribes for mercy and for a landing, haggling over both, a word
//! to another pilot), encounters/tribute.ts (tribute asked of a stellar and
//! let go) and player/dominated.ts. The prices are reputation/hail.ts's:
//! drawn from hashes of the names involved, never from the world's Random.
//!
//! A pilot's ranks, combat rating and legal records, and what a scan found:
//! crate::systems::reputation. The set strings a tribute owes, once the client
//! answers them (`stellarSetString`): crate::systems::missions::input. Whose
//! escort a hailed ship is: `own_fleet`.

use super::aggression;
use super::nav::{self, STELLAR_CLEARANCE_MS};
use crate::components::*;
use crate::data::Data;
use crate::reused::SpobNo;
use crate::groups::{NpcExtra, PlayerState, TravelState, WorldEntityState};
use crate::systems::ai2::hail::{assist_willingness, AssistNeed, AssistWillingness, HailStance};
use crate::systems::ai2::plunder::{avalanche, hash_string};
use crate::systems::ai2::{self, Assisting};
use crate::spill::{inline, List, PlayerSpill};
use crate::systems::encounters::{demanders, DefenseFleet};
use crate::systems::npc::npc_of;
use crate::systems::{escorts, hostility, reputation as law, travel};
use crate::tables::GameTables;
use crate::world::{Uuid, World};
use detmath as m;
use serde_json::Value;

// ------------------------------------------------------------ state

/// TS `HailAction`.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Action {
    pub kind: ActionKind,
    pub target: Uuid,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum ActionKind {
    RequestAssistance,
    LowerPrice { channel: Option<f64> },
    Bribe { channel: Option<f64> },
    DemandTribute,
    ReleaseTribute,
    Message(Message),
}

/// TS `PlayerHailMessage`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Message { Greetings, Assistance, Mercy }

impl Message {
    const ALL: [(&'static str, Message); 3] =
        [("greetings", Message::Greetings), ("assistance", Message::Assistance), ("mercy", Message::Mercy)];
    pub fn as_str(self) -> &'static str {
        Self::ALL.iter().find(|m| m.1 == self).unwrap().0
    }
    fn parse(v: &Value) -> Option<Message> {
        Self::ALL.iter().find(|m| Some(m.0) == v.as_str()).map(|m| m.1)
    }
}

/// TS `SentHailComponent`.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct SentHail {
    pub to: Uuid,
    pub message: Message,
    pub seq: f64,
    pub at: f64,
}

/// One entry of a hailed ship's FuelHaggleComponent (`channel`: None) or
/// MercyHaggleComponent (Map player -> entry): `World::haggles`.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Haggle {
    /// The ship whose component holds it.
    pub ship: Uuid,
    pub player: Uuid,
    pub channel: Option<f64>,
    pub asks: f64,
    pub countered: bool,
}

/// TS `StellarHaggleComponent`: (`PlayerData::spobs` index, countered,
/// withdrawn), in Map order. It may be empty.
#[derive(Clone, Copy, Default, PartialEq)]
pub struct StellarHaggles {
    pub n: u8,
    pub list: [(SpobNo, bool, bool); StellarHaggles::MAX],
}

/// (The places after `n` hold nothing: number 0 there is no stellar's.)
impl std::fmt::Debug for StellarHaggles {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_list().entries(self.list()).finish()
    }
}

impl StellarHaggles {
    pub const MAX: usize = 16;
    pub fn list(&self) -> &[(SpobNo, bool, bool)] {
        &self.list[..self.n as usize]
    }
    fn set(&mut self, spob: SpobNo, countered: bool, withdrawn: bool) {
        let n = self.n as usize;
        let k = self.list().iter().position(|e| e.0 == spob).unwrap_or(n);
        if k >= Self::MAX {
            return crate::fault::full("stellars haggled with", Self::MAX);
        }
        self.list[k] = (spob, countered, withdrawn);
        self.n = n.max(k + 1) as u8;
    }
    fn delete(&mut self, spob: SpobNo) {
        let n = self.n as usize;
        if let Some(k) = self.list().iter().position(|e| e.0 == spob) {
            self.list.copy_within(k + 1..n, k);
            self.list[n - 1] = Default::default();
            self.n -= 1;
        }
    }
}

/// TS `PendingStellarSetStringsComponent`: `pending` as (seq, stellar,
/// whether it is 'dominate').
#[derive(Debug, Default)]
pub struct OwedStrings {
    pub next: f64,
    pub pending: List<Owed, { inline(32) }>,
}
pub type Owed = (f64, SpobNo, bool);

/// What hails read of a gövt (`GameTables::hail_govts`, parallel to
/// its `govts`).
#[derive(Clone, Copy, Debug, Default)]
pub struct HailGovt {
    freighters_take_bribes: bool,
    warships_take_bribes: bool,
    planets_take_bribes: bool,
    larger_bribes: bool,
    cant_be_hailed: bool,
    no_assist_or_mercy: bool,
    roadside_assistance: bool,
    never_attacks_player: bool,
}

/// A stellar's `domination` strings: whether each has anything to say.
#[derive(Clone, Copy, Debug, Default)]
pub struct Domination {
    /// `stellarTakesDemands`.
    pub takes_demands: bool,
    pub(crate) on_dominate: bool,
    pub(crate) on_release: bool,
}

/// `hail_govts`.
pub(crate) fn load_tables(data: &mut GameTables) {
    data.hail_govts = data.govts.iter().map(|g| {
        let (f, f2) = (&data.game_data["Govt"][&g.id]["flags"], &data.game_data["Govt"][&g.id]["flags2"]);
        HailGovt {
            freighters_take_bribes: f["freightersTakeBribes"] == true,
            warships_take_bribes: f["warshipsTakeBribes"] == true,
            planets_take_bribes: f["planetsTakeBribes"] == true,
            larger_bribes: f["largerBribes"] == true,
            cant_be_hailed: f["cantBeHailed"] == true,
            never_attacks_player: f["neverAttacksPlayer"] == true,
            no_assist_or_mercy: f2["noAssistOrMercy"] == true,
            roadside_assistance: f2["roadsideAssistance"] == true,
        }
    }).collect();
}

/// `PlayerData::planet_spobs`.
pub(crate) fn load(data: &mut Data) {
    let ids: Vec<String> = data.travel.planets.iter().map(|p| p.id.clone()).collect();
    data.player.planet_spobs = ids.iter().map(|id| data.player.spob(id)).collect();
}

/// A stellar's `Domination`, from its PlanetData.
pub(crate) fn domination(pd: &Value) -> Domination {
    let (f, d) = (&pd["flags"], &pd["domination"]);
    let says = |k: &str| d[k].as_str().is_some_and(|s| !s.trim().is_empty());
    Domination {
        // isPort, and no gate
        takes_demands: f["canLand"] == true && f["landOnlyIfDestroyed"] != true && f["uninhabited"] != true
            && !pd["gate"].is_object(),
        on_dominate: says("onDominate"),
        on_release: says("onRelease"),
    }
}

/// `{kind: 'hail', action}`.
pub(crate) fn parse_action(v: &Value, data: &mut Data) -> Result<Action, String> {
    let a = &v["action"];
    // (One that nobody has is not there: nothing happens.)
    let target = data.input_uuid(a["target"].as_str().ok_or("hail: no target")?);
    let channel = || match &a["channel"] {
        Value::Null => Ok(None),
        c => c.as_f64().filter(|c| c.trunc() == *c && c.abs() < 9e15).map(Some)
            .ok_or_else(|| format!("unsupported in the player stage: hail channel {}", c)),
    };
    let kind = match a["kind"].as_str() {
        Some("requestAssistance") => ActionKind::RequestAssistance,
        Some("lowerPrice") => ActionKind::LowerPrice { channel: channel()? },
        Some("bribe") => ActionKind::Bribe { channel: channel()? },
        Some("demandTribute") => ActionKind::DemandTribute,
        Some("releaseTribute") => ActionKind::ReleaseTribute,
        Some("message") => ActionKind::Message(Message::parse(&a["message"])
            .ok_or_else(|| format!("hail: message {}", a["message"]))?),
        _ => return Err(format!("hail: action {}", a["kind"])),
    };
    Ok(Action { kind, target })
}

/// A player's genesis SentHail, SystemVisit, StellarHaggle, GameDate and
/// PendingStellarSetStrings.
pub(crate) fn parse(comps: &Value, name: &str, data: &mut Data, w: &mut World, i: usize) -> Result<(), String> {
    let bad = |what: &str| format!("{}: {} {}", name, what, comps[what]);
    if !super::is_player_genesis(comps) {
        // (Of a ship that was hailed: whom it haggled with. A pilot's refusal list has both.)
        for mercy in [false, true] {
            let what = if mercy { "MercyHaggle" } else { "FuelHaggle" };
            let Some(v) = comps.get(what) else { continue };
            for e in crate::scene::pairs(v, what)? {
                let num = |k: &str| crate::intake::whole(&e[1][k]).ok_or_else(|| bad(what));
                let h = Haggle { ship: w.entities[i].uuid, player: data.input_uuid(e[0].as_str().ok_or_else(|| bad(what))?),
                    channel: if mercy { Some(num("channel")?) } else { None }, asks: num("asks")?,
                    countered: e[1]["countered"].as_bool().ok_or_else(|| bad(what))? };
                w.haggles.push(h);
            }
            if mercy {
                w.group_or_insert::<TravelState>(i).mercy_haggle = Some(true);
            }
        }
        return Ok(());
    }
    if let Some(v) = comps.get("AggressionComponent") {
        super::aggression::parse(v, name, data, w, i)?;
    }
    let mut p = std::mem::replace(w.group_mut::<PlayerState>(i).expect("a player"), crate::groups::Group::EMPTY);
    if let Some(v) = comps.get("SystemVisit") {
        p.system_visit = Some(crate::intake::whole(v).ok_or_else(|| bad("SystemVisit"))?);
    }
    if let Some(v) = comps.get("GameDate") {
        let f = |k: &str| v[k].as_f64().filter(|x| x.trunc() == *x && x.abs() <= crate::systems::reputation::MAX_DAYS).ok_or_else(|| bad("GameDate"));
        p.date = Some([f("year")?, f("month")?, f("day")?]);
    }
    if let Some(v) = comps.get("ReinforcementCalls") {
        let calls = v.as_array().ok_or_else(|| bad("ReinforcementCalls"))?.iter()
            .map(|e| Some((e[0].as_str()?.to_string(), e[1].as_f64()?))).collect::<Option<Vec<_>>>()
            .ok_or_else(|| bad("ReinforcementCalls"))?;
        p.reinforcement_day = calls.iter().find(|c| c.0 == data.player.system_id).map(|c| c.1);
        p.calls = Some(data.player.calls.number(calls));
    }
    if let Some(v) = comps.get("SentHail") {
        let to = v["to"].as_str().ok_or_else(|| bad("SentHail"))?;
        p.sent_hail = Some(SentHail { to: data.parse_input_uuid(to).ok_or_else(|| bad("SentHail"))?,
            message: Message::parse(&v["message"]).ok_or_else(|| bad("SentHail"))?,
            seq: v["seq"].as_f64().ok_or_else(|| bad("SentHail"))?,
            at: v["at"].as_f64().ok_or_else(|| bad("SentHail"))? });
    }
    if let Some(v) = comps.get("StellarHaggle") {
        let mut h = StellarHaggles::default();
        let list = v.as_array().ok_or_else(|| bad("StellarHaggle"))?;
        if list.len() > StellarHaggles::MAX {
            return Err(bad("StellarHaggle"));
        }
        for e in list {
            let k = data.player.spob(e[0].as_str().ok_or_else(|| bad("StellarHaggle"))?);
            h.set(k, e[1]["countered"] == true, e[1]["withdrawn"] == true);
        }
        p.stellar_haggle = Some(h);
    }
    if let Some(v) = comps.get("PendingStellarSetStrings") {
        let mut o = OwedStrings { next: v["next"].as_f64().ok_or_else(|| bad("PendingStellarSetStrings"))?, ..Default::default() };
        for e in v["pending"].as_array().ok_or_else(|| bad("PendingStellarSetStrings"))? {
            let k = data.player.spob(e["planetId"].as_str().ok_or_else(|| bad("PendingStellarSetStrings"))?);
            let seq = e["seq"].as_f64().ok_or_else(|| bad("PendingStellarSetStrings"))?;
            o.pending.push((seq, k, e["kind"] == "dominate"), &mut w.player.spill.owed);
        }
        p.owed_strings = Some(o);
    }
    *w.group_mut::<PlayerState>(i).unwrap() = p;
    Ok(())
}

// ------------------------------------------------------------ the prices

const STEP: f64 = 1000.0;
const LARGER_SHIP_BRIBE: f64 = 20000.0;

fn cash(credits: f64) -> f64 {
    let f = credits.floor();
    // Math.floor(credits) || 0
    m::js_max(0.0, if f.is_nan() { 0.0 } else { f })
}

/// `askingCashCap`.
fn cash_cap(credits: f64) -> f64 {
    STEP * m::js_max(1.0, (cash(credits) / (3.0 * STEP)).floor())
}

/// `:channel`, or nothing.
fn on(channel: Option<f64>) -> String {
    channel.map_or(String::new(), |c| format!(":{}", c as i64)) // (-0 is "0".)
}

/// `fuelSaleTerms(..).base`.
fn terms_base(ship: &str, channel: Option<f64>) -> f64 {
    let h = hash_string(&format!("fuelSale:ask:{}{}", ship, on(channel)));
    let roll = if channel.is_some() { avalanche(h) } else { h };
    let mood = match roll % 4 { 0 => 1.0, 3 => 3.0, _ => 2.0 };
    let step = if roll % 4 == 0 { 0 } else { (roll >> 16) & 1 };
    STEP * (mood + step as f64)
}

/// `bribeGrowth`.
fn growth(credits: f64, target: &str, player: &str, channel: Option<f64>) -> f64 {
    let range = (cash(credits) / 1000.0).floor();
    let draw = avalanche(hash_string(&format!("bribe:grow:{}:{}{}", target, player, on(channel)))) & 0xffff;
    STEP * ((range * draw as f64 / 65536.0).floor() / STEP).floor()
}

/// `shipBribePrice`.
fn ship_bribe(ship: &str, player: &str, credits: f64, larger: bool, channel: Option<f64>) -> f64 {
    let ask = if larger { LARGER_SHIP_BRIBE } else {
        m::js_min(LARGER_SHIP_BRIBE, terms_base(ship, channel) + growth(credits, ship, player, channel))
    };
    m::js_min(ask, cash_cap(credits))
}

/// `planetBribePrice`.
fn planet_bribe(planet: &str, player: &str, credits: f64, larger: bool) -> f64 {
    let ask = (if larger { 4000.0 } else { 3000.0 }) + growth(credits, planet, player, None);
    m::js_min(ask, cash_cap(credits))
}

/// `fuelCounterPrice`.
fn counter(price: f64) -> f64 {
    (price.floor() * 3.0 / 400.0).floor() * 100.0
}

/// `fuelSalePrice` and `mercyPrice` (whose first ask is whole).
fn haggled(base: f64, asks: f64, countered: bool) -> f64 {
    let asking = base + STEP * m::js_max(0.0, m::js_min(1_000_000.0, asks.floor()));
    if countered { counter(asking) } else { asking }
}

/// `lowerFuelPrice` / `lowerMercyPrice`: (asks, countered) after asking for
/// less.
fn lower(asks: f64, countered: bool, gives_in: impl Fn() -> bool) -> (f64, bool) {
    if !countered && gives_in() { (asks, true) } else { (asks + 1.0, false) }
}

// ------------------------------------------------------------ haggles

fn haggle(w: &World, ship: Uuid, player: Uuid, mercy: bool) -> Option<Haggle> {
    w.haggles.iter().find(|h| h.ship == ship && h.player == player && h.channel.is_some() == mercy).copied()
}

/// `setFuelHaggle` / `setMercyHaggle`.
fn set_haggle(w: &mut World, h: Haggle) {
    if h.channel.is_some() {
        let i = w.index_of(h.ship).expect("the hailed ship");
        w.group_or_insert::<TravelState>(i).mercy_haggle = Some(true);
    }
    match w.haggles.iter_mut().find(|o| o.ship == h.ship && o.player == h.player && o.channel.is_some() == h.channel.is_some()) {
        Some(o) => *o = h,
        None => w.haggles.push(h),
    }
}

// ------------------------------------------------------------ applyHail

/// TS `applyHail` for the player's ship at `i`.
pub fn apply_hail(w: &mut World, data: &Data, i: usize, action: &Action) {
    let me = w.entities[i].uuid;
    let Some(ti) = w.index_of(action.target) else { return };
    let planet = w.group::<WorldEntityState>(&w.entities[ti].c).and_then(|g| g.planet);
    if let Some(planet) = planet {
        match action.kind {
            ActionKind::DemandTribute => tribute_demand(w, data, i, ti, planet, law::rating_of(w, Some(me))),
            ActionKind::ReleaseTribute => { release(w, data, i, planet); }
            ActionKind::Bribe { .. } => planet_bribed(w, data, i, action.target, planet),
            ActionKind::LowerPrice { .. } => planet_haggle(w, data, i, action.target, planet),
            _ => {}
        }
        return;
    }
    let c = &w.entities[ti].c;
    if c.ship.is_none() || action.target == me
        || matches!(action.kind, ActionKind::DemandTribute | ActionKind::ReleaseTribute)
        || w.group::<TravelState>(c).and_then(|t| t.jump).is_some_and(|j| j.stage != travel::JumpStage::Arriving)
        || c.exploding.is_some() {
        return;
    }
    if super::controlled(c) {
        if let ActionKind::Message(message) = action.kind {
            let at = w.time.time;
            let p = w.group_mut::<PlayerState>(i).expect("a player");
            let seq = p.sent_hail.map_or(0.0, |s| s.seq) + 1.0;
            p.sent_hail = Some(SentHail { to: action.target, message, seq, at });
        }
        return;
    }
    let peer = w.group::<PlayerState>(&w.entities[i].c).and_then(|p| p.peer);
    if super::own_fleet::anothers(w, data, c, me, peer) {
        return;
    }
    let hostile = hostility::is_iff_hostile(w, data, action.target, c, me, &w.entities[i].c);
    match action.kind {
        ActionKind::Message(_) => {}
        ActionKind::RequestAssistance => assistance(w, data, i, ti, hostile, false),
        ActionKind::LowerPrice { .. } if !hostile => assistance(w, data, i, ti, hostile, true),
        ActionKind::LowerPrice { channel } if hostile => mercy(w, data, i, ti, channel.unwrap_or(0.0), true),
        ActionKind::Bribe { channel } if hostile => mercy(w, data, i, ti, channel.unwrap_or(0.0), false),
        _ => {}
    }
}

fn hail_govt(data: &Data, govt: Option<u16>) -> HailGovt {
    govt.map_or(HailGovt::default(), |g| data.hail_govts[g as usize])
}

/// `shipAnswersHails`.
fn answers(data: &Data, c: &Components) -> bool {
    let g = hail_govt(data, c.govt);
    let ship = c.ship.expect("a ship") as usize;
    let no_greetings = c.govt.is_some_and(|g| data.govts[g as usize].no_distress)
        || data.ship_ai[ship].inherited_no_greetings;
    !(g.cant_be_hailed || data.ship_cant_be_hailed[ship] || (g.no_assist_or_mercy && no_greetings))
}

/// `shipTakesBribes`.
fn takes_bribes(data: &Data, govt: Option<u16>, ai_type: Option<i16>) -> bool {
    let g = hail_govt(data, govt);
    if matches!(ai_type, Some(1 | 2)) { g.freighters_take_bribes } else { g.warships_take_bribes }
}

/// iff_plugin.ts `shipDisposition(..) === 'hostile'` of a ship of `theirs`
/// to the pilot at `i`.
fn hostile_stance(w: &World, data: &Data, theirs: Option<u16>, i: usize) -> bool {
    let Some(g) = theirs else { return false };
    let me = &w.entities[i];
    if data.hail_govts[g as usize].never_attacks_player {
        return false;
    }
    if law::is_wanted(w, data, g, me.uuid, &me.c) { // missions-track hook
        return true;
    }
    let g = &data.govts[g as usize];
    g.always_attacks_player || g.xenophobic
        || me.c.govt.is_some_and(|m| g.enemies.iter().any(|e| data.govts[m as usize].classes.contains(e)))
}

fn credits(w: &World, i: usize) -> Option<f64> {
    w.group::<PlayerState>(&w.entities[i].c).and_then(|p| p.credits)
}

fn pay(w: &mut World, i: usize, amount: f64) {
    *w.group_mut::<PlayerState>(i).unwrap().credits.as_mut().expect("credits") -= amount;
}

/// requestAssistance, and lowerPrice (`less`) for the fuel a ship sells.
fn assistance(w: &mut World, data: &Data, i: usize, ti: usize, iff_hostile: bool, less: bool) {
    let (me, them) = (w.entities[i].uuid, w.entities[ti].uuid);
    let (mc, c) = (&w.entities[i].c, &w.entities[ti].c);
    let g = hail_govt(data, c.govt);
    let (rank_assists, rank_fuels) = law::ranks_help(w, data, me, mc, c.govt); // missions-track hook
    // canRequestAssistance
    if iff_hostile || !answers(data, c) || (g.no_assist_or_mercy && !rank_assists) {
        return;
    }
    // isSomeoneElsesEscort, isOwnBayFighter, isOwnMissionEscort
    let parent = escorts::escort_parent(w, c);
    if parent.is_some_and(|p| p != me) || (parent == Some(me)
        && (c.source.is_some() || crate::systems::missions::mission_ship(w, c).is_some())) { // missions-track hook
        return;
    }
    let fuel = w.parts(mc).and_then(|p| p.fuel);
    let need = if mc.disabled.is_some() {
        AssistNeed::Disabled
    } else if fuel.is_some_and(|f| f.current < f.max && f.current < 100.0) {
        AssistNeed::Fuel
    } else {
        return;
    };
    let npc = npc_of(w, c);
    let extra = ai2::extra(w, c);
    // shipIsFighting
    if extra.is_some_and(|x| x.shoot_all_weapons.is_some())
        || (npc.is_some_and(|n| n.mode == Some(NpcMode::Attack)) && c.target.flatten().is_some()) {
        return;
    }
    let ai_type = npc.map(|n| n.ai_type);
    let stance = if hostile_stance(w, data, c.govt, i) { HailStance::Hostile } else { HailStance::NotHostile };
    let willingness = assist_willingness(stance, takes_bribes(data, c.govt, ai_type), ai_type, rank_assists,
        (rank_fuels && need == AssistNeed::Fuel) || g.roadside_assistance, Some(need));
    let coming = extra.and_then(|x| x.assisting).is_some_and(|a| a.client == me);
    let fuel_to = fuel.map(|f| m::js_min(f.max, ((m::js_max(0.0, f.current) / 100.0).floor() + 1.0) * 100.0));
    let (ship, player) = (data.format_uuid(them), data.format_uuid(me));
    let h = haggle(w, them, me, false).unwrap_or(Haggle { ship: them, player: me, channel: None, asks: 0.0, countered: false });
    let purse = credits(w, i);
    let fuel_price = || {
        let cash = purse.unwrap_or(0.0);
        haggled(m::js_min(terms_base(&ship, None), cash_cap(cash)), h.asks, h.countered)
    };
    if less {
        if willingness == AssistWillingness::SellFuel && !coming && purse.unwrap_or(0.0) >= fuel_price() {
            let (asks, countered) = lower(h.asks, h.countered, || avalanche(hash_string(
                &format!("fuelSale:lower:{}:{}:{}", ship, player, h.asks as i64))) % 4 < 1);
            set_haggle(w, Haggle { asks, countered, ..h });
        }
        return;
    }
    let mut errand = Assisting { client: me, fuel_to: if need == AssistNeed::Fuel { fuel_to } else { None } };
    match willingness {
        AssistWillingness::Unwilling | AssistWillingness::Refuse => return,
        AssistWillingness::ForPay => {
            let Some(cash) = purse.filter(|_| !coming) else { return };
            let amount = ship_bribe(&ship, &player, cash, g.larger_bribes, None);
            if amount <= 0.0 || cash < amount {
                return;
            }
            pay(w, i, amount);
        }
        AssistWillingness::SellFuel => {
            let Some(cash) = purse.filter(|_| !coming) else { return };
            let price = fuel_price();
            if cash < price {
                return;
            }
            pay(w, i, price);
            set_haggle(w, Haggle { asks: h.asks + 1.0, countered: false, ..h });
            errand.fuel_to = fuel_to;
        }
        AssistWillingness::Willing => {}
    }
    w.group_or_insert::<NpcExtra>(ti).assisting = Some(errand);
}

/// A bribe to leave the player alone, or (`less`) a lower one asked for.
fn mercy(w: &mut World, data: &Data, i: usize, ti: usize, channel: f64, less: bool) {
    let (me, them) = (w.entities[i].uuid, w.entities[ti].uuid);
    let c = &w.entities[ti].c;
    if aggression::pacified_from(w, c) == Some(me) {
        return;
    }
    // shipHailResponse(..).canBribe
    let g = hail_govt(data, c.govt);
    if !answers(data, c) || g.no_assist_or_mercy || !takes_bribes(data, c.govt, npc_of(w, c).map(|n| n.ai_type)) {
        return;
    }
    let Some(cash) = credits(w, i) else { return };
    // mercyHaggleOn
    let h = haggle(w, them, me, true).filter(|h| h.channel == Some(channel))
        .unwrap_or(Haggle { ship: them, player: me, channel: Some(channel), asks: 0.0, countered: false });
    let (ship, player) = (data.format_uuid(them), data.format_uuid(me));
    let first = ship_bribe(&ship, &player, cash, g.larger_bribes, Some(channel));
    let amount = haggled(first.floor(), h.asks, h.countered);
    if amount <= 0.0 || cash < amount {
        return;
    }
    if less {
        let (asks, countered) = lower(h.asks, h.countered, || avalanche(hash_string(
            &format!("mercy:lower:{}:{}:{}:{}", ship, player, channel as i64, h.asks as i64))) % 3 == 0);
        set_haggle(w, Haggle { asks, countered, channel: Some(channel), ..h }); // (0 for -0 too.)
        return;
    }
    pay(w, i, amount);
    w.haggles.retain(|h| !(h.ship == them && h.player == me && h.channel.is_some()));
    match npc_of(w, &w.entities[ti].c).copied() {
        Some(mut n) => {
            let mut x = ai2::extra_copy(w, &w.entities[ti].c);
            aggression::let_go(w, ti, &mut n, &mut x, me);
            crate::systems::npc::set_npc(w, ti, n);
            ai2::save_extra(w, ti, &x);
        }
        None => aggression::forget(w, me, them),
    }
}

// ------------------------------------------------------------ a stellar's bribe

/// `planetBribeTerms`: (price, countered, withdrawn).
fn planet_terms(w: &World, data: &Data, i: usize, target: Uuid, planet: u16) -> Option<(f64, bool, bool)> {
    if nav::cleared_but_for_bribes(w, data, i, planet) {
        return None;
    }
    let info = &data.travel.planets[planet as usize];
    let g = hail_govt(data, info.govt);
    // planetTakesBribes (`!planetData.govt`: "" is none here, and none only here: friendlyStellar asks for null)
    if !(info.govt_id.as_deref().is_none_or(str::is_empty) || g.planets_take_bribes || g.larger_bribes) {
        return None;
    }
    let p = w.group::<PlayerState>(&w.entities[i].c)?;
    let cash = p.credits?;
    let spob = data.player.planet_spobs[planet as usize];
    let (countered, withdrawn) = p.stellar_haggle.as_ref()
        .and_then(|h| h.list().iter().find(|e| e.0 == spob)).map_or((false, false), |e| (e.1, e.2));
    let (stellar, player) = (data.format_uuid(target), data.format_uuid(w.entities[i].uuid));
    // planetBribeRefused
    let refuses = || !g.larger_bribes && {
        let visit = p.system_visit.unwrap_or(0.0) as i64;
        let draw = avalanche(hash_string(&format!("bribe:refuse:{}:{}:visit{}", stellar, player, visit))) & 0xffff;
        draw * 4 < 0x10000
    };
    if withdrawn || refuses() {
        return None;
    }
    let price = planet_bribe(&stellar, &player, cash, g.larger_bribes);
    Some((if countered { counter(price) } else { price }, countered, withdrawn))
}

/// `applyPlanetBribe`.
fn planet_bribed(w: &mut World, data: &Data, i: usize, target: Uuid, planet: u16) {
    let Some((amount, ..)) = planet_terms(w, data, i, target, planet) else { return };
    if amount <= 0.0 || credits(w, i).is_none_or(|c| c < amount) {
        return;
    }
    pay(w, i, amount);
    let until = w.time.time + STELLAR_CLEARANCE_MS;
    let spob = data.player.planet_spobs[planet as usize];
    let p = w.group_mut::<PlayerState>(i).unwrap();
    if let Some(h) = p.stellar_haggle.as_mut() {
        h.delete(spob);
    }
    p.bribes.get_or_insert_default().set(planet, until);
    if let Some(t) = p.stellar.as_mut().filter(|t| t.target == Some(target)) {
        t.cleared = Some(target);
        t.cleared_until = Some(until);
        t.requested = None;
    }
}

/// `applyPlanetLowerPrice`.
fn planet_haggle(w: &mut World, data: &Data, i: usize, target: Uuid, planet: u16) {
    let Some((price, countered, withdrawn)) = planet_terms(w, data, i, target, planet) else { return };
    if credits(w, i).is_none_or(|c| c < price) {
        return;
    }
    let me = w.entities[i].uuid;
    let p = w.group_mut::<PlayerState>(i).unwrap();
    // bribeDay
    let day = p.date.map_or(String::new(), |[y, mo, d]| format!("{}-{}-{}", y as i64, mo as i64, d as i64));
    let gives_in = !countered && !withdrawn && avalanche(hash_string(
        &format!("bribe:lower:{}:{}:{}", data.format_uuid(target), data.format_uuid(me), day))) % 4 < 1;
    p.stellar_haggle.get_or_insert_default().set(data.player.planet_spobs[planet as usize], gives_in, !gives_in);
}

// ------------------------------------------------------------ tribute

const TRIBUTE_COMBAT_RATING: f64 = 12800.0;
const DEFENSE_FIRST_LAUNCH_MS: f64 = 1800.0;

/// tribute.ts `chargeDemand`: `kills` murders on the pilot's record with the
/// stellar's gövt. (No rank falls for it.) (missions track)
fn charge(w: &mut World, data: &Data, i: usize, planet: u16, kills: usize) {
    if let Some(govt) = data.travel.planets[planet as usize].govt {
        law::charge_records(w, data, w.entities[i].uuid, govt, &[law::Crime::Kill; 6][..kills]);
        crate::systems::npc::forget_hit_facts();
    }
}

/// tribute.ts `applyTributeDemand` for a pilot of that combat rating.
fn tribute_demand(w: &mut World, data: &Data, i: usize, ti: usize, planet: u16, rating: f64) {
    if !data.player.stellars[planet as usize].domination.takes_demands || dominates(w, data, i, planet) {
        return;
    }
    if rating < TRIBUTE_COMBAT_RATING {
        charge(w, data, i, planet, 1);
        return;
    }
    charge(w, data, i, planet, 6);
    let (me, stellar) = (w.entities[i].uuid, w.entities[ti].uuid);
    if !data.encounters.defense.iter().any(|d| d.planet == stellar) {
        dominate(w, data, i, planet);
        return;
    }
    let first = w.time.time + DEFENSE_FIRST_LAUNCH_MS;
    let g = w.group::<WorldEntityState>(&w.entities[ti].c).expect("a stellar");
    let there = demanders(w, g);
    if there.contains(&me) {
        return;
    }
    // `sortedWith`
    let (mut list, none) = (there.to_vec(), there.is_empty());
    list.push(me);
    list.sort_by(|&a, &b| data.uuid_cmp(a, b));
    let (g, s) = w.group_split::<WorldEntityState>(ti).expect("a stellar");
    if g.defense_fleet.is_none() {
        g.defense_fleet = Some(DefenseFleet { next_launch: first, ..Default::default() });
    }
    let f = g.defense_fleet.as_mut().expect("just made");
    if none {
        f.next_launch = m::js_max(f.next_launch, first);
    }
    f.demanders.set(&list, &mut s.uuids);
}

/// dominated.ts `hasDominated`.
fn dominates(w: &World, data: &Data, i: usize, planet: u16) -> bool {
    w.group::<PlayerState>(&w.entities[i].c).and_then(|p| p.dominated.as_ref())
        .is_some_and(|d| d.of(&w.player.spill.spobs).contains(&data.player.planet_spobs[planet as usize]))
}

/// dominated.ts `dominateStellar`.
pub fn dominate(w: &mut World, data: &Data, i: usize, planet: u16) {
    if dominates(w, data, i, planet) {
        return;
    }
    let spob = data.player.planet_spobs[planet as usize];
    let (p, s) = w.group_split::<PlayerState>(i).expect("a player");
    let own = p.dominated.get_or_insert_default();
    let mut list = own.of(&s.spobs).to_vec();
    list.push(spob);
    // [...new Set()].sort(): by UTF-16 units. (Only an arriving pilot's can be there twice.)
    list.sort_by(|&a, &b| data.player.spobs[a].encode_utf16().cmp(data.player.spobs[b].encode_utf16()));
    list.dedup();
    own.set(&list, &mut s.spobs);
    if data.player.stellars[planet as usize].domination.on_dominate {
        queue(p, s, spob, true);
    }
}

/// tribute.ts `applyTributeRelease`, dominated.ts `releaseStellar`.
fn release(w: &mut World, data: &Data, i: usize, planet: u16) {
    if !dominates(w, data, i, planet) {
        return;
    }
    let spob = data.player.planet_spobs[planet as usize];
    let (p, s) = w.group_split::<PlayerState>(i).expect("a player");
    let own = p.dominated.get_or_insert_default();
    // (A record may have it twice.)
    let rest: Vec<SpobNo> = own.of(&s.spobs).iter().copied().filter(|&x| x != spob).collect();
    own.set(&rest, &mut s.spobs);
    if data.player.stellars[planet as usize].domination.on_release {
        queue(p, s, spob, false);
    }
}

/// dominated.ts `queueStellarSetString`.
fn queue(p: &mut PlayerState, s: &mut PlayerSpill, spob: SpobNo, dominate: bool) {
    let o = p.owed_strings.get_or_insert_default();
    let seq = o.next;
    o.next = seq + 1.0;
    o.pending.push((seq, spob, dominate), &mut s.owed);
}

/// dominated.ts `takeStellarSetString`: whether the pilot at `i` was owed it.
/// (missions track)
pub fn take_owed(w: &mut World, i: usize, seq: f64, spob: SpobNo) -> bool {
    let Some((p, s)) = w.group_split::<PlayerState>(i) else { return false };
    let Some(o) = p.owed_strings.as_mut() else { return false };
    let Some(k) = o.pending.of(&s.owed).iter().position(|e| e.0 == seq && e.1 == spob) else { return false };
    o.pending.remove(k, &mut s.owed);
    true
}

#[cfg(test)]
mod tests {
    use super::*;

    /// reputation/hail_test.ts.
    #[test]
    fn prices() {
        assert_eq!(cash_cap(0.0), 1000.0);
        assert_eq!(cash_cap(9_999.0), 3000.0);
        assert_eq!(counter(4000.0), 3000.0);
        assert_eq!(counter(1000.0), 700.0);
        assert_eq!(haggled(2000.0, 3.0, false), 5000.0);
        assert_eq!(haggled(2000.0, 2.0, true), 3000.0);
        assert_eq!(ship_bribe("a", "b", 1e9, true, None), 20000.0);
        assert_eq!(planet_bribe("a", "b", 3000.0, false), 1000.0);
    }

    #[test]
    fn a_haggled_stellar_goes_and_comes() {
        use crate::reused::SpobNo as No;
        let mut h = StellarHaggles::default();
        h.set(No(3), true, false);
        h.set(No(5), false, true);
        h.set(No(3), false, true);
        assert_eq!(h.list(), &[(No(3), false, true), (No(5), false, true)]);
        h.delete(No(3));
        h.delete(No(9));
        assert_eq!(h.list(), &[(No(5), false, true)]);
        // (What it shows of itself has no word of the places that are free: they would name stellar 0.)
        assert_eq!(format!("{h:?}"), format!("{:?}", h.list()));
    }
}
