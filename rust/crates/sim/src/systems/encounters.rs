//! The encounters stage (wave 3, track C): the ship stage plus asteroids,
//! debris and scoops (crate::systems::asteroids), reinforcement fleets,
//! stellar defence fleets, junk upkeep, bombs and the spawner's fleets,
//! përs and spawn bits (crate::systems::spawn). This file: the stage's
//! static data and its loader, the world components of the new entities,
//! and the step.

use crate::flags::Flags;
use serde_json::Value;

use crate::components::{Components, NpcMode};
use crate::data::Data;
use crate::groups::{NpcExtra, PlayerState, TravelState, WorldEntityState};
use crate::math::{wrap_nearest_delta, Angle, Position};
use crate::reused::MissionText;
use crate::systems::player::board::BootySpent;
use crate::systems::ai2::{self, HoldReason};
use crate::systems::asteroids::{self, Asteroid, AsteroidInfo, Debris, Tumble};
use crate::systems::npc::{self, npc_of};
use crate::systems::player;
use crate::spill::{inline, List, WorldEntitySpill};
use crate::tables::GameTables;
use crate::world::{IdKind, Uuid, World};

/// The stage's static data (`Data::encounters`); empty in other stages.
#[derive(Debug, Clone)]
pub struct EncounterData {
    /// Every röid the scene can hold (the field's types and their
    /// fragments, closed over fragments).
    pub asteroids: Vec<AsteroidInfo>,
    /// AsteroidField's constant fields: `types` and `targetCount`.
    pub field_types: Vec<u16>,
    pub field_target: f64,
    pub asteroid_ids: IdKind,
    pub debris_ids: IdKind,
    /// The përs the scene can hold (`TravelState::pers`).
    pub pers: Vec<PersInfo>,
    /// TS `ReinforcementFleetResource`; None: the system has none, and
    /// nothing ever calls.
    pub reinforcements: Option<ReinforcementFleet>,
    /// TS `DefenseFleetsResource` (player track).
    pub defense: Vec<StagedDefense>,
}

/// A përs in the world: PersComponent and its BootyComponent.
#[derive(Debug, Clone, PartialEq)]
pub struct PersInfo {
    pub id: String,
    pub name: String,
    pub subtitle: String,
    /// markPersBooty's value.
    pub booty: Value,
}

/// A `PersComponent` of nobody in `EncounterData::pers`, or of one of them with another `Booty`, by the strings of `MissionData`.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Person {
    pub id: MissionText,
    pub name: MissionText,
    pub subtitle: MissionText,
    /// Its `BootyComponent` without the `grant`, as `booty_text` writes it. A pilot can bring one: a save may hold a prize that kept it.
    pub booty: Option<MissionText>,
    /// The `grant`, until somebody has it.
    pub grant: Option<MissionText>,
    /// Who of `EncounterData::pers` has that id, and so does not come while this one is here.
    pub twin: Option<u16>,
}

/// A person's `Booty`, and its `grant` apart, in one form whoever wrote it: `{credits}` and `{outfits, count, chance}`.
fn booty_text(whose: &str, booty: &Value, data: &Data) -> Result<(String, Option<String>), String> {
    let odd = || format!("unsupported: {whose}: Booty {booty} of a përs");
    let only = |v: &Value, keys: &[&str]| v.as_object().is_some_and(|o| o.keys().all(|k| keys.contains(&k.as_str())));
    let credits = booty["credits"].as_f64().filter(|_| only(booty, &["credits", "grant"])).ok_or_else(odd)?;
    let grant = booty.get("grant").map(|g| {
        let (Some(count), Some(chance), true) = (g["count"].as_f64(), g["chance"].as_f64(), only(g, &["outfits", "count", "chance"])) else { return Err(odd()) };
        crate::systems::player::board::grant(whose, g, data)?;
        Ok(serde_json::json!({ "outfits": g["outfits"], "count": count, "chance": chance }).to_string())
    });
    Ok((serde_json::json!({ "credits": credits }).to_string(), grant.transpose()?))
}

/// Its person has lost some of what they had: whoever is one of the cast with what is left of it is written as that, as for who joins now
/// (`parse_genesis_ship`).
pub(crate) fn one_form(t: &mut TravelState, data: &Data) {
    let Some((p, twin)) = t.person.and_then(|p| Some((p, p.twin?))) else { return };
    let (cast, s) = (&data.encounters.pers[twin as usize], |t: MissionText| data.missions.string(t));
    if (s(p.name), s(p.subtitle)) != (&*cast.name, &*cast.subtitle) {
        return;
    }
    let spent = match (p.booty.map(s), p.grant.map(s)) {
        (None, _) => Some(BootySpent::All),
        (Some(booty), grant) => match booty_text(&cast.id, &cast.booty, data) {
            Ok((b, g)) if b == booty && g.as_deref() == grant => None,
            Ok((b, _)) if b == booty && grant.is_none() => Some(BootySpent::Grant),
            _ => return,
        },
    };
    (t.person, t.pers, t.booty_spent) = (None, Some(twin), spent);
}

impl Person {
    /// The value of its `Booty`.
    pub fn booty(&self, data: &Data) -> Option<Value> {
        let read = |t| serde_json::from_str::<Value>(data.missions.string(t)).expect("booty_text wrote it");
        let mut v = read(self.booty?);
        if let Some(g) = self.grant {
            v["grant"] = read(g);
        }
        Some(v)
    }
    /// What oütfs it may give.
    pub fn gifts(&self, data: &Data) -> Vec<u16> {
        self.booty(data).filter(|_| self.grant.is_some()).map_or(Vec::new(), |b| crate::systems::player::board::pers_booty("", &b, data).expect("booty_text saw it").granted().to_vec())
    }
}

/// TS `ReinforcementFleet` (spawn/reinforcements.ts), with what considerCall
/// reads of each gövt and shïp worked out at load.
#[derive(Debug, Clone)]
pub struct ReinforcementFleet {
    /// Its gövt's id and `reinforcementGovtName`.
    pub govt: String,
    pub govt_name: String,
    pub fleet: crate::systems::spawn::FleetEntry,
    pub delay_ms: f64,
    pub interval_days: f64,
    /// The fleet gövt's MaxOdds.
    pub max_odds: f64,
    /// Per `Data::govts` entry: `onFleetSide`, and `govtDisposition(it,
    /// fleet govt) === 'enemy'`.
    pub fleet_side: Vec<bool>,
    pub hostile: Vec<bool>,
    /// Per `Data::ship_ids` entry: hull Speed 0 (never calls).
    pub anchored: Vec<bool>,
    /// Per `Data::outfits` entry: `inhibitsReinforcements` of the fleet's
    /// gövt, aboard a player's ship (player track).
    pub inhibited_by: Vec<bool>,
}

/// TS `StellarDefender`.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct StellarDefender {
    pub planet: Uuid,
    pub player: Option<Uuid>,
}

/// TS `ReinforcementCall`: `arriveAt`, `caller` and `victim` are always set
/// and deleted together.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct ReinforcementCall {
    pub pending: Option<PendingCall>,
    pub npc_called_at: Option<f64>,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct PendingCall {
    pub arrive_at: f64,
    pub caller: Uuid,
    pub victim: Uuid,
}

/// TS `DefenseFleet` (travel/defense_fleet.ts).
#[derive(Debug, Default)]
pub struct DefenseFleet {
    pub demanders: List<Uuid, { inline(16) }>,
    pub launched: f64,
    pub next_launch: f64,
}

impl Default for EncounterData {
    fn default() -> Self {
        EncounterData { asteroids: Vec::new(), field_types: Vec::new(), field_target: 0.0,
            asteroid_ids: IdKind::Entity, debris_ids: IdKind::Entity,
            pers: Vec::new(), reinforcements: None, defense: Vec::new() }
    }
}

/// Genesis components refused on ships in the encounters stage: the ship
/// stage's list minus what this track ports (`parse_genesis_ship`).
pub const UNSUPPORTED_GENESIS_ENCOUNTERS: &[&str] = &[
    "ControlledBy", "Owner",
    "FoldState", "ShipExplodingComponent",
    "DamageAttribution", "Planet",
    "HurtboxHullComponent",
    "Asteroid", "DecoyTargetComponent", "ShipExplosion",
    "FormationComponent", "EscortCommand", "EscortLanding", "AssistingComponent",
    "MissionShipComponent", "PlayerEscort", "SystemLegalRecords",
    "AggressionSuppressGovtsComponent", "ContrabandScanned", "AggressionComponent",
    "Boarded", "Source", "ShootAllWeaponsComponent",
    "HyperspaceArrival", "PendingMissionJump",
    "Boarding", "GateArrival",
    "ShipControlState", "StrictPlay", "ActiveSecondaryWeapon", "AppliedOutfitsComponent",
];

// ------------------------------------------------------------ reinforcements

/// The DamagedEvent handlers after NpcAggressionSystem.
/// `source`: the damager's `responsible_ship`, if the target is an NPC.
pub fn damaged_at(w: &mut World, data: &Data, target: Uuid, ti: usize, ev: crate::events::Damaged, source: Option<Uuid>) {
    if w.entities[ti].c.world_entity.is_some() {
        asteroids::asteroid_damage_system_at(w, data, target, ti, ev);
    }
    if data.encounters.reinforcements.is_some() {
        reinforcement_call_system_at(w, data, target, ti, source);
    }
}

const REINFORCEMENT_TRADER_CALL_RANGE: f64 = 600.0;
const REINFORCEMENT_ARRIVAL_DISTANCE: f64 = 1800.0;
const REINFORCEMENT_NPC_CALL_DAY_MS: f64 = 10.0 * 60.0 * 1000.0;

/// TS `ReinforcementCallSystem` (DamagedEvent handler; NpcComponent on the
/// target), with target index `ti` already resolved.
fn reinforcement_call_system_at(w: &mut World, data: &Data, target: Uuid, ti: usize, source: Option<Uuid>) {
    let Some(source) = source else { return };
    if source == target {
        return;
    }
    if npc_of(w, &w.entities[ti].c).is_none() {
        return;
    }
    if player::is_player_side(w, source) { // player track
        // (A pilot's stray leaves an NPC's earlier provoke of the target pending.)
        npc::flush_hits(w);
        if npc_of(w, &w.entities[ti].c).is_some_and(|n| n.aggressor != Some(source)) {
            return;
        }
    }
    consider_call_at(w, data, target, Some(ti), source, Trigger::Hit);
}

/// TS `ReinforcementAttackCallSystem` (NpcAttackStartEvent handler).
pub fn reinforcement_attack_call_system(w: &mut World, data: &Data, attacker: Uuid, target: Uuid) {
    if data.encounters.reinforcements.is_none() || target == attacker
        || w.get(attacker).is_none_or(|e| npc_of(w, &e.c).is_none()) {
        return;
    }
    if player::any(w) { // player track: an attack on nobody's pilot never calls this way
        consider_call_at(w, data, attacker, None, target, Trigger::Attacker);
    }
    consider_call_at(w, data, target, None, attacker, Trigger::Attacked);
}

/// TS `CallTrigger`. `Hit`: from a DamagedEvent's handler
/// (`npc::hit_strengths` holds).
#[derive(Clone, Copy, PartialEq, Eq)]
enum Trigger {
    Hit,
    /// `side` attacks `opponent`: only a player's side calls it out so.
    Attacker,
    /// `side` is attacked by `opponent`: only an NPC's does.
    Attacked,
}

/// reinforcements.ts `considerCall` and `considerNpcCall`: `side` fights
/// `opponent`. Every test is a pure read.
fn consider_call_at(w: &mut World, data: &Data, side: Uuid, side_i: Option<usize>, opponent: Uuid, trigger: Trigger) {
    let rf = data.encounters.reinforcements.as_ref().unwrap();
    let now = w.time.time;
    let has_players = player::any(w);
    // Fast-reject before looking up `opponent` when no player is present and
    // either no reinforcement singleton exists, a call is already pending, or
    // the NPC cooldown has not elapsed.
    if !has_players {
        let mut avail = false;
        for g in w.world_entity.slots() {
            if let Some(call) = g.reinforcement_call {
                if call.pending.is_none()
                    && !call.npc_called_at.is_some_and(|last| now >= last
                        && !(now - last >= detmath::js_max(1.0, rf.interval_days) * REINFORCEMENT_NPC_CALL_DAY_MS))
                {
                    avail = true;
                }
                break;
            }
        }
        if !avail {
            return;
        }
    }
    let at;
    let on_side = |govt: Option<u16>| govt.is_some_and(|g| rf.fleet_side[g as usize]);
    {
        let s = match side_i {
            Some(si) => &w.entities[si].c,
            None => match w.get(side) { Some(e) => &e.c, None => return },
        };
        let (Some(npc), Some(ship)) = (npc_of(w, s), s.ship) else { return };
        if s.disabled.is_some() || rf.anchored[ship as usize] || !on_side(s.govt) {
            return;
        }
        let Some(o) = w.get(opponent).map(|e| &e.c) else { return };
        // reinforcementCallInRange: a trader calls only from near.
        if npc.ai_type == 1 || npc.ai_type == 2 {
            if let (Some(a), Some(f)) = (s.movement.as_ref(), o.movement.as_ref()) {
                let dx = wrap_nearest_delta(f.position.x() - a.position.x());
                let dy = wrap_nearest_delta(f.position.y() - a.position.y());
                if !(dx * dx + dy * dy <= REINFORCEMENT_TRADER_CALL_RANGE * REINFORCEMENT_TRADER_CALL_RANGE) {
                    return;
                }
            }
        }
        // ---- player track
        if has_players { // player-track hook
            if player::flock_player(w, side).is_some() { // player-track hook
                return;
            }
            let pilot = if player::controlled(o) { Some(opponent) } else { player::flock_player(w, opponent) }; // player-track hook
            if trigger == if pilot.is_some() { Trigger::Attacked } else { Trigger::Attacker } {
                return;
            }
            if let Some(pilot) = pilot {
                if !inhibited(w, rf) {
                    consider_player_call(w, data, side, pilot);
                }
                return;
            }
        }
        // considerNpcCall
        if npc_of(w, o).is_none() || o.ship.is_none() || o.disabled.is_some() || on_side(o.govt) {
            return;
        }
        let Some(call_at) = w.kinds.rest.iter().map(|&i| i as usize).find(|&i|
            w.group::<WorldEntityState>(&w.entities[i].c).is_some_and(|g| g.reinforcement_call.is_some())) else { return };
        at = call_at;
        let call = w.group::<WorldEntityState>(&w.entities[at].c).unwrap().reinforcement_call.unwrap();
        if call.pending.is_some() {
            return;
        }
        // reinforcementNpcCallAvailable
        if call.npc_called_at.is_some_and(|last| now >= last
            && !(now - last >= detmath::js_max(1.0, rf.interval_days) * REINFORCEMENT_NPC_CALL_DAY_MS)) {
            return;
        }
        if player::any(w) && inhibited(w, rf) { // player-track hook (TS asks first; it looks at every ship)
            return;
        }
        // The opponent's side: its gövt if that one is hostile, else itself.
        let hostile_govt = o.govt.filter(|&g| rf.hostile[g as usize]);
        let alone = data.ship_ai[o.ship.unwrap() as usize].strength;
        let summed = if trigger == Trigger::Hit { npc::hit_strengths(w, data, hostile_govt, &rf.fleet_side) } else { None };
        let [friends, enemies] = match summed {
            Some((enemies, friends)) => [friends, if hostile_govt.is_some() { enemies } else { alone }],
            None => {
                let mut ships: Vec<(Uuid, f64, bool)> = Vec::new();
                for &i in &w.kinds.ships {
                    let e = &w.entities[i as usize];
                    let enemy = e.uuid == opponent || (hostile_govt.is_some() && e.c.govt == hostile_govt);
                    if !enemy && !on_side(e.c.govt) {
                        continue;
                    }
                    let Some(ship) = e.c.ship else { continue };
                    if e.c.disabled.is_some() || npc_of(w, &e.c).is_none()
                        || player::flock_player(w, e.uuid).is_some() { // player-track hook
                        continue;
                    }
                    ships.push((e.uuid, data.ship_ai[ship as usize].strength, enemy));
                }
                // The sums, in uuid order: of whole numbers any order gives
                // the same.
                if ships.iter().any(|s| !(s.1.abs() <= 1e9 && s.1.trunc() == s.1)) {
                    ships.sort_by(|a, b| data.uuid_cmp(a.0, b.0));
                }
                [false, true].map(|enemy| ships.iter().filter(|s| s.2 == enemy).fold(0.0, |t, s| t + s.1))
            }
        };
        // reinforcementNpcOddsCall
        if enemies <= 0.0 || !(friends <= 0.0 || enemies * 200.0 > rf.max_odds * friends) {
            return;
        }
    }
    w.group_mut::<WorldEntityState>(at).unwrap().reinforcement_call = Some(ReinforcementCall {
        pending: Some(PendingCall { arrive_at: now + rf.delay_ms, caller: opponent, victim: side }),
        npc_called_at: Some(now),
    });
}

// ---- player track

/// An oütf (even a count of 0) of any player in the system that keeps the
/// fleet's gövt from calling (`inhibitsReinforcements`).
fn inhibited(w: &World, rf: &ReinforcementFleet) -> bool {
    w.kinds.ships.iter().map(|&i| &w.entities[i as usize].c).filter(|c| player::controlled(c)) // player-track hook
        .filter_map(|c| w.parts(c).and_then(|p| p.outfits_in(w.spill())))
        .any(|o| o.iter().any(|s| rf.inhibited_by[s.0 as usize]))
}

/// reinforcements.ts `considerPlayerCall`: the fleet's side calls for `side`
/// against the player `caller`.
fn consider_player_call(w: &mut World, data: &Data, side: Uuid, caller: Uuid) {
    let rf = data.encounters.reinforcements.as_ref().unwrap();
    let Some(ci) = w.index_of(caller) else { return };
    // reinforcementAvailable: one call here per `interval_days` of its calendar.
    let pilot = w.group::<PlayerState>(&w.entities[ci].c);
    let today = pilot.and_then(|p| p.date).map_or(0.0, player::day_number);
    if let Some(last) = pilot.and_then(|p| p.reinforcement_day) {
        if !(today < last) && !(today - last >= detmath::js_max(1.0, rf.interval_days)) {
            return;
        }
    }
    let Some(at) = w.kinds.rest.iter().map(|&i| i as usize).find(|&i|
        w.group::<WorldEntityState>(&w.entities[i].c).is_some_and(|g| g.reinforcement_call.is_some())) else { return };
    let mut call = w.group::<WorldEntityState>(&w.entities[at].c).unwrap().reinforcement_call.unwrap();
    if call.pending.is_some() {
        return;
    }
    // The sums in uuid order (fractions: the order counts).
    let mut ships: Vec<(Uuid, f64, bool)> = Vec::new();
    for &i in &w.kinds.ships {
        let e = &w.entities[i as usize];
        let Some(ship) = e.c.ship.filter(|_| e.c.disabled.is_none()) else { continue };
        let flock = player::flock_player(w, e.uuid); // player-track hook
        let enemy = e.uuid == caller || flock == Some(caller);
        if !enemy && !(npc_of(w, &e.c).is_some() && flock.is_none()
            && e.c.govt.is_some_and(|g| rf.fleet_side[g as usize])) {
            continue;
        }
        ships.push((e.uuid, npc::effective_strength(data.ship_ai[ship as usize].strength,
            npc::shield_fraction(e.c.shield.as_ref())), enemy));
    }
    ships.sort_by(|a, b| data.uuid_cmp(a.0, b.0));
    let [friends, enemies] = [false, true].map(|enemy| ships.iter().filter(|s| s.2 == enemy).fold(0.0, |t, s| t + s.1));
    // reinforcementOddsCall
    if enemies <= 0.0 || !(friends <= 0.0 || enemies / friends * 100.0 > rf.max_odds) {
        return;
    }
    call.pending = Some(PendingCall { arrive_at: w.time.time + rf.delay_ms, caller, victim: side });
    w.group_mut::<WorldEntityState>(at).unwrap().reinforcement_call = Some(call);
    w.group_mut::<PlayerState>(ci).unwrap().reinforcement_day = Some(today); // player-track hook
}

/// TS `ReinforcementArrivalSystem`.
pub(crate) fn reinforcement_arrival_system(w: &mut World, data: &Data) {
    let Some(rf) = data.encounters.reinforcements.as_ref() else { return };
    let now = w.time.time;
    let due = w.kinds.rest.iter().map(|&i| i as usize).find_map(|i|
        w.group::<WorldEntityState>(&w.entities[i].c).and_then(|g| g.reinforcement_call)
            .and_then(|c| c.pending).filter(|p| now >= p.arrive_at).map(|p| (i, p)));
    let Some((at, call)) = due else { return };
    w.group_mut::<WorldEntityState>(at).unwrap().reinforcement_call.as_mut().unwrap().pending = None;
    // victimHasLeft
    if w.get(call.victim).is_none_or(|e| e.c.exploding.is_some()) {
        return;
    }
    let fighting = if player::is_controlled(w, call.caller) { // player track: somebody of the fleet's side is at it
        w.kinds.ships.iter().map(|&i| &w.entities[i as usize].c).any(|c|
            c.govt.is_some_and(|g| rf.fleet_side[g as usize]) && npc_of(w, c).and_then(|n| n.aggressor)
                .is_some_and(|a| a == call.caller || player::flock_player(w, a) == Some(call.caller))) // player-track hook
    } else {
        w.get(call.caller).is_some_and(|e| e.c.disabled.is_none() && e.c.exploding.is_none())
    };
    let sd = data.travel.spawn.as_ref().expect("the reinforcement flët's spawn data");
    // reinforcementArrivalState
    let outward = Angle::new(w.rng.next() * 2.0 * detmath::PI).unit_vector();
    let inward = outward.scale(-1.0);
    let ms = crate::systems::spawn::placed(
        Position::new(0.0 + outward.x * REINFORCEMENT_ARRIVAL_DISTANCE, 0.0 + outward.y * REINFORCEMENT_ARRIVAL_DISTANCE),
        inward.scale(sd.templates[rf.fleet.lead].ship_speed), inward.angle());
    for i in crate::systems::spawn::spawn_fleet(w, data, &rf.fleet, ms, None) {
        w.group_or_insert::<NpcExtra>(i).system_hold = Some(HoldReason::Reinforcement);
        if fighting {
            let slot = w.entities[i].c.parts.expect("a fleet ship's parts");
            let npc = w.ship_parts.get_mut(slot).npc.as_mut().expect("a fleet ship is an NPC");
            npc.aggressor = Some(call.caller);
            npc.aggressor_since = Some(now);
        }
    }
    crate::outbox::tell(w, "ReinforcementArrivalEvent", None, |r, _| {
        r.text("govt", &rf.govt);
        r.text("name", &rf.govt_name);
    });
}

// ------------------------------------------------------------ system holds

/// npc/system_hold.ts `heldInSystem`.
#[inline]
pub fn held(w: &World, c: &Components) -> bool {
    ai2::extra(w, c).is_some_and(|x| x.system_hold.is_some())
}

/// npc_spawn_plugin.ts trafficCount's exclusions.
pub fn not_traffic(w: &World, c: &Components) -> bool {
    matches!(ai2::extra(w, c).and_then(|x| x.system_hold),
        Some(HoldReason::Reinforcement | HoldReason::Defense))
}

// ------------------------------------------------------------ defence fleets

const DEFENSE_LAUNCH_INTERVAL_MS: f64 = 300.0;

/// The players who demand tribute of a stellar, in uuid order (TS keeps
/// `DefenseFleet.demanders` sorted).
pub fn demanders<'a>(w: &'a World, stellar: &'a WorldEntityState) -> &'a [Uuid] {
    stellar.defense_fleet.as_ref().map_or(&[], |f| f.demanders.of(&w.world_entity.spill.uuids))
}

/// TS `StagedDefenseFleet` of a stellar: `count` ships of a düde (`weight`
/// means nothing here).
#[derive(Clone, Debug)]
pub struct StagedDefense {
    pub planet: Uuid,
    pub dude: crate::systems::spawn::SpawnEntry,
    pub count: f64,
}

/// defense_fleet.ts `defendsAgainst`.
pub fn defends_against(w: &World, c: &Components, player: Uuid) -> bool {
    w.group::<TravelState>(c).and_then(|t| t.stellar_defender).and_then(|d| w.get(d.planet))
        .and_then(|e| w.group::<WorldEntityState>(&e.c)).is_some_and(|g| demanders(w, g).contains(&player))
}

/// defense_fleet.ts `stellarHostileTo` of the stellar with that PlanetData.
pub fn demanded_by(w: &World, _data: &Data, planet: u16, player: Uuid) -> bool {
    w.world_entity.slots().iter().any(|g| g.planet_data == Some(planet)
        && demanders(w, g).contains(&player))
}

/// `leastDefended`: the demander the fewest ships fight, the first of them.
fn least_defended(demanders: &[Uuid], assigned: &[Uuid]) -> Uuid {
    let count = |u: Uuid| assigned.iter().filter(|&&a| a == u).count();
    demanders.iter().copied().reduce(|best, u| if count(u) < count(best) { u } else { best }).expect("a demander")
}

/// TS `DefenseFleetSystem`. The fleet of a stellar somebody demands tribute
/// of comes out a ship at a time, up to six a demander, and shares itself
/// out among them; with every ship of it gone the stellar gives in. Once
/// nobody demands it stands down (`standDown`): its live defenders lose
/// their `player`, `launched` follows the ships still out, and the record
/// goes with the last of them. One in mode 'dwell' is home: it lands, and is
/// gone.
pub(crate) fn defense_fleet_system(w: &mut World, data: &Data) {
    if !w.world_entity.slots().iter().any(|g| g.defense_fleet.is_some()) {
        return;
    }
    for r in 0..w.kinds.rest.len() {
        let pi = w.kinds.rest[r] as usize;
        let Some(g) = w.group::<WorldEntityState>(&w.entities[pi].c) else { continue };
        // FleetPlanetsQuery
        let Some(fleet) = &g.defense_fleet else { continue };
        let (mut launched, mut next_launch) = (fleet.launched, fleet.next_launch);
        let mut demanders = demanders(w, g).to_vec();
        let (Some(planet_id), Some(planet_data), Some(ms)) = (g.planet, g.planet_data, w.entities[pi].c.movement.as_ref()) else { continue };
        let at = ms.position;
        let planet = w.entities[pi].uuid;
        // `alive`: (index, its marker), in entity order.
        let mut alive: Vec<(usize, StellarDefender)> = w.kinds.ships.iter().map(|&i| i as usize).filter_map(|i| {
            let c = &w.entities[i].c;
            npc_of(w, c).filter(|_| c.exploding.is_none())?;
            let d = w.group::<TravelState>(c).and_then(|t| t.stellar_defender).filter(|d| d.planet == planet)?;
            Some((i, d))
        }).collect();
        demanders.retain(|&u| player::is_controlled(w, u)); // player-track hook
        if demanders.is_empty() {
            let mut out = 0.0;
            for &(i, d) in &alive {
                w.group_mut::<TravelState>(i).unwrap().stellar_defender = Some(StellarDefender { player: None, ..d });
                if npc_of(w, &w.entities[i].c).unwrap().mode == Some(NpcMode::Dwell) {
                    let uuid = w.entities[i].uuid;
                    crate::systems::combat::delete_entity(w, data, uuid);
                    continue;
                }
                out += 1.0;
            }
            let (g, s) = w.group_split::<WorldEntityState>(pi).unwrap();
            let fleet = g.defense_fleet.as_mut().unwrap();
            fleet.launched = out;
            fleet.demanders.release(&mut s.uuids);
            fleet.demanders = List::EMPTY;
            if out == 0.0 {
                g.defense_fleet = None;
            }
            continue;
        }
        // ---- player track
        // assignDefenders, in uuid order.
        let mut assigned: Vec<Uuid> = alive.iter().filter_map(|a| a.1.player).collect();
        alive.sort_by(|a, b| data.uuid_cmp(w.entities[a.0].uuid, w.entities[b.0].uuid));
        for (i, d) in &mut alive {
            if let Some(p) = d.player {
                if demanders.contains(&p) {
                    continue;
                }
                assigned.remove(assigned.iter().position(|&a| a == p).unwrap());
            }
            let p = least_defended(&demanders, &assigned);
            d.player = Some(p);
            w.group_mut::<TravelState>(*i).unwrap().stellar_defender = Some(*d);
            assigned.push(p);
        }
        let staged = data.encounters.defense.iter().find(|s| s.planet == planet);
        let total = staged.map_or(0.0, |s| s.count);
        if launched >= total && alive.is_empty() {
            for &d in &demanders {
                if let Some(i) = w.index_of(d) {
                    player::hail::dominate(w, data, i, planet_id); // player-track hook
                    crate::outbox::tell(w, "StellarDominatedEvent", Some(&[d]), |r, _| {
                        r.text("planet", &data.travel.planets[planet_data as usize].id);
                        r.flag("station", data.player.stellars[planet_data as usize].is_station);
                    });
                }
            }
            set_fleet(w, pi, &[], 0.0, next_launch);
            continue;
        }
        // defenseWaveCap
        let cap = (6 * demanders.len()).min(18);
        if let Some(staged) = staged.filter(|_| launched < total && alive.len() < cap
            && !(w.time.time < next_launch)) {
            let player = least_defended(&demanders, &assigned);
            if let Some(i) = crate::systems::spawn::launch_defender(w, data, &staged.dude, at) {
                w.group_or_insert::<TravelState>(i).stellar_defender = Some(StellarDefender { planet, player: Some(player) });
                w.group_or_insert::<NpcExtra>(i).system_hold = Some(HoldReason::Defense);
                launched += 1.0;
            }
            next_launch = w.time.time + DEFENSE_LAUNCH_INTERVAL_MS;
        }
        set_fleet(w, pi, &demanders, launched, next_launch);
    }
}

/// `entity.components.set(DefenseFleetComponent, ..)` of a stellar that has one.
fn set_fleet(w: &mut World, pi: usize, demanders: &[Uuid], launched: f64, next_launch: f64) {
    let (g, s) = w.group_split::<WorldEntityState>(pi).unwrap();
    let fleet = g.defense_fleet.as_mut().unwrap();
    fleet.demanders.set(demanders, &mut s.uuids);
    (fleet.launched, fleet.next_launch) = (launched, next_launch);
}

// ------------------------------------------------------------ loading

/// How many pieces a röid breaks into, and boxes it leaves. Each is an entity.
const MAX_FRAGMENTS: f64 = 256.0;
const MAX_YIELD: f64 = 1024.0;
/// What one röid can come to when all that comes of it is broken: röids at
/// once, and boxes in all (`check_breaking`).
const MAX_PIECES: f64 = 1024.0;
const MAX_BOXES: f64 = 16_384.0;
/// Röids the field keeps (TS `MAX_ASTEROIDS_PER_SYSTEM` is less), and the
/// pieces all of them can be in.
const MAX_FIELD: f64 = 1024.0;
const MAX_FIELD_PIECES: f64 = 32_768.0;
/// How often a röid's pieces break into other kinds. (One that breaks into
/// one of its own kind is not limited: there is never more than one.)
const MAX_BREAKS: usize = 64;
/// Pieces a röid may break into of which some come to be röids of its own kind
/// again: such a one grows for as long as somebody shoots. TS plays that, so it
/// loads, and `asteroids::MAX_LIVE` bounds what is there at once.
const MAX_ENDLESS: f64 = 16.0;

/// How many röids each of `all` can be at once if every piece is broken again.
/// Refuses one that comes to more than a tick can go through. One that never
/// stops growing (`MAX_ENDLESS`) counts as one.
fn check_breaking(all: &[AsteroidInfo]) -> Result<Vec<f64>, String> {
    // (`average_plus_minus_half` at its most.)
    let most = |n: f64| detmath::js_max(0.0, asteroids::most_of(n));
    let breaks: Vec<(f64, f64, Vec<u16>)> = all.iter().map(|r| {
        let mut into = r.fragments.clone();
        into.sort_unstable();
        into.dedup();
        (most(r.fragment_count), if r.has_debris { most(r.yield_quantity) } else { 0.0 }, into)
    }).collect();
    // Of the kinds that come to be each other again (and those that come to be
    // themselves), those where one of them breaks into several.
    let into = |k: usize| if breaks[k].0 > 0.0 { &breaks[k].2[..] } else { &[] };
    let circle = circles(all.len(), into);
    let mut grows = vec![false; all.len()];
    for k in (0..all.len()).filter(|&k| breaks[k].0 > 1.0 && into(k).iter().any(|&f| circle[f as usize] == circle[k])) {
        grows[circle[k]] = true;
    }
    let endless: Vec<bool> = circle.iter().map(|&c| grows[c]).collect();
    for ((r, b), _) in all.iter().zip(&breaks).zip(&endless).filter(|x| *x.1) {
        crate::intake::count(b.0, MAX_ENDLESS, &format!("pieces of röid {}, which come to be röids of its kind again", r.id))?;
    }
    let mut now = vec![(1.0, 0.0); all.len()];
    for _ in 0..MAX_BREAKS {
        let next: Vec<(f64, f64)> = breaks.iter().zip(&endless).map(|((count, boxes, into), &endless)| {
            if endless {
                return (1.0, *boxes);
            }
            let of = |f: fn(&(f64, f64)) -> f64| into.iter().map(|&k| f(&now[k as usize])).fold(0.0, f64::max);
            (f64::max(1.0, count * of(|p| p.0)), boxes + count * of(|p| p.1))
        }).collect();
        for (r, &(pieces, boxes)) in all.iter().zip(&next) {
            crate::intake::count(pieces, MAX_PIECES, &format!("pieces of röid {}, broken again and again", r.id))?;
            crate::intake::count(boxes, MAX_BOXES, &format!("boxes from röid {} and its pieces", r.id))?;
        }
        let grew = next.iter().zip(&now).any(|(a, b)| a.0 != b.0);
        now = next;
        if !grew {
            return Ok(now.into_iter().map(|n| n.0).collect());
        }
    }
    Err(format!("unsupported: a röid whose pieces break more than {} times over", MAX_BREAKS))
}

/// Numbers `n` kinds, of which each comes to be those `into` says: two have the same
/// number if each comes to be the other in the end. (Tarjan's strongly connected
/// components, on a stack of its own: memory and time go with the kinds and what is
/// listed, for a bundle may hold 65,535.)
fn circles<'a>(n: usize, into: impl Fn(usize) -> &'a [u16]) -> Vec<usize> {
    const NEW: usize = usize::MAX;
    let (mut order, mut low, mut circle) = (vec![NEW; n], vec![0; n], vec![NEW; n]);
    let (mut open, mut path, mut seen) = (Vec::new(), Vec::new(), 0);
    for start in 0..n {
        if order[start] == NEW {
            path.push((start, 0));
        }
        while let Some((k, next)) = path.last_mut() {
            let k = *k;
            if *next == 0 && order[k] == NEW {
                (order[k], low[k]) = (seen, seen);
                seen += 1;
                open.push(k);
            }
            if let Some(&f) = into(k).get(*next) {
                *next += 1;
                let f = f as usize;
                if order[f] == NEW {
                    path.push((f, 0));
                } else if circle[f] == NEW {
                    low[k] = low[k].min(order[f]);
                }
                continue;
            }
            path.pop();
            if let Some(&(up, _)) = path.last() {
                low[up] = low[up].min(low[k]);
            }
            if low[k] == order[k] {
                while let Some(m) = open.pop() {
                    circle[m] = k;
                    if m == k {
                        break;
                    }
                }
            }
        }
    }
    circle
}

pub(crate) fn num(v: &Value, what: &str) -> Result<f64, String> {
    v.as_f64().ok_or_else(|| format!("encounters: expected a number for {}, got {}", what, v))
}

fn string(v: &Value, what: &str) -> Result<String, String> {
    v.as_str().map(|s| s.to_string()).ok_or_else(|| format!("encounters: expected a string for {}", what))
}

/// What the wëaps and oütfs have to do with rocks.
pub(crate) fn load_tables(data: &mut GameTables) {
    let flag = |v: &Value| v.as_bool().unwrap_or(false);
    let weapons = || data.weapons.iter().map(|w| &data.game_data["Weapon"][&w.id]);
    data.asteroid_miner = weapons().map(|w| flag(&w["asteroidMiner"])).collect();
    data.pass_over_asteroids = weapons().map(|w| flag(&w["seeker"]["passOverAsteroids"])).collect();
    // (oütf `miningScoop`: truthy in TS.)
    data.mining_scoop = data.outfits.iter().map(|o| flag(&data.game_data["Outfit"][&o.id]["miningScoop"])).collect();
}

/// Reads the bundle's `encounters` section (ts_harness/scene_world.mjs
/// `encountersBundle`) into `Data::encounters`. Runs before any entity is
/// parsed.
pub fn load(b: &Value, data: &mut Data) -> Result<(), String> {
    let e = &b["encounters"];
    if !e.is_object() {
        return Err("encounters stage: the bundle has no `encounters` section \
            (re-run ts_harness/run_scene.mjs)".into());
    }
    let mut out = EncounterData {
        asteroid_ids: data.intern_kind("asteroid"),
        debris_ids: data.intern_kind("debris"),
        ..Default::default()
    };
    let rocks = e["asteroids"].as_object().ok_or("encounters.asteroids")?;
    let ids = crate::systems::weapons::js_keys(rocks);
    for id in &ids {
        let r = &rocks[*id];
        let name = string(&r["name"], "röid name")?;
        let mut fragments = Vec::new();
        for f in r["fragments"].as_array().ok_or("röid fragments")? {
            let f = f.as_str().ok_or("röid fragment id")?;
            // (TS skips a fragment whose data is not staged; genesis stages
            // the closure, so the harness lists every one.)
            fragments.push(ids.binary_search_by(|x| crate::systems::weapons::js_str_cmp(x, f)).ok()
                .ok_or_else(|| format!("encounters: röid {} breaks into {}, which is not in the bundle", id, f))? as u16);
        }
        let pair = |v: &Value| -> Result<[String; 2], String> {
            Ok([string(&v["owner"], "animation owner")?, string(&v["id"], "animation id")?])
        };
        let yields = r["yieldType"].as_str().filter(|s| !s.is_empty());
        if yields.is_some_and(|y| y.starts_with("mission:")) {
            return Err(format!("encounters: röid {} yields a mission cargo", id));
        }
        let has_debris = yields.is_some() && !r["debrisRef"].is_null();
        out.asteroids.push(AsteroidInfo {
            id: id.to_string(),
            debris_name: data.travel.name_index(&format!("{} debris", name)),
            name: data.travel.name_index(&name),
            strength: num(&r["strength"], "röid strength")?,
            frame_rate: num(&r["frameRate"], "röid frameRate")?,
            mass: num(&r["mass"], "röid mass")?,
            radius: num(&r["radius"], "röid radius")?,
            fragments,
            fragment_count: crate::intake::count(num(&r["fragmentCount"], "röid fragmentCount")?, MAX_FRAGMENTS, "fragments of a röid")?,
            yield_key: yields.map(|y| crate::systems::ship::cargo_key(data, y)),
            yield_quantity: crate::intake::count(num(&r["yieldQuantity"], "röid yieldQuantity")?, MAX_YIELD, "boxes from a röid")?,
            has_debris,
            animation_ref: pair(&r["animationRef"])?,
            debris_ref: if has_debris { pair(&r["debrisRef"])? } else { Default::default() },
            explosion: r["explosion"].as_str().map(Into::into),
            particles: [num(&r["particles"]["count"], "röid particles.count")?, num(&r["particles"]["color"], "röid particles.color")?],
        });
    }
    check_breaking(&out.asteroids)?;
    data.encounters = out;
    Ok(())
}

/// The përs's index in `EncounterData::pers`. `p`: a PersSpawnEntry.
pub(crate) fn pers_index(data: &mut Data, p: &Value) -> Result<u16, String> {
    // markPersBooty: credits max(0, credits ?? 0), and the staged grant.
    let mut booty = serde_json::Map::new();
    booty.insert("credits".into(), serde_json::json!(detmath::js_max(0.0, p["credits"].as_f64().unwrap_or(0.0))));
    if let Some(g) = p.get("grant") {
        booty.insert("grant".into(), g.clone());
    }
    intern_pers(data, PersInfo { id: string(&p["id"], "përs id")?, name: string(&p["name"], "përs name")?,
        subtitle: string(&p["subtitle"], "përs subtitle")?, booty: Value::Object(booty) })
}

fn intern_pers(data: &mut Data, info: PersInfo) -> Result<u16, String> {
    let all = &mut data.encounters.pers;
    if let Some(i) = all.iter().position(|p| p.id == info.id) {
        if json_text(&all[i]) != json_text(&info) {
            return Err(format!("encounters: përs {} in two versions: {:?} and {:?}", info.id, all[i], info));
        }
        return Ok(i as u16);
    }
    all.push(info);
    Ok((all.len() - 1) as u16)
}

/// Compares numbers by value (150 and 150.0 are the same booty).
fn json_text(p: &PersInfo) -> String {
    format!("{}|{}|{}|{}", p.id, p.name, p.subtitle, said(&p.booty))
}
fn said(booty: &Value) -> String {
    let mut t = crate::digest::TokenSink::default();
    crate::systems::spawn::encode_json(&mut t, booty);
    t.out
}

/// This track's components of a genesis ship (after its ShipParts and Booty
/// were seen; crate::systems::travel::load_genesis_travel).
pub fn parse_genesis_ship(w: &mut World, i: usize, comps: &Value, name: &str, data: &mut Data) -> Result<(), String> {
    if !data.stage.has_encounters() || w.entities[i].c.ship.is_none() {
        return Ok(());
    }
    let uuid_of = |data: &Data, v: &Value, what: &str| -> Result<Uuid, String> {
        let s = string(v, what)?;
        data.parse_uuid(&s).ok_or_else(|| format!("{}: {} names unknown {}", name, what, s))
    };
    // The escorts stage reads any group itself (`escorts::parse_genesis`).
    if let Some(v) = comps.get("FiringGroup").filter(|_| !data.stage.has_escorts()) {
        let group = uuid_of(data, &v["group"], "FiringGroup.group")?;
        if group != w.entities[i].uuid || v.as_object().is_none_or(|o| o.len() != 1) {
            return Err(format!("unsupported in the encounters stage: {} has FiringGroup {} (only a fleet \
                lead's own group is ported)", name, v));
        }
        w.entities[i].c.firing_group = Some(group);
    }
    if let Some(v) = comps.get("SystemHoldComponent") {
        w.group_or_insert::<NpcExtra>(i).system_hold = Some(ai2::parse_hold(v, name)?);
    }
    if comps.get("ImmuneToPlayer").is_some() {
        w.group_or_insert::<TravelState>(i).immune_to_player = Some(true);
        w.flags.on(Flags::IMMUNE);
    }
    if let Some(v) = comps.get("StellarDefender") {
        let planet = uuid_of(data, &v["planet"], "StellarDefender.planet")?;
        // (Whoever it names: `defenderDecision` reads it as a ship's uuid.)
        let player = if v["player"].is_null() { None } else {
            Some(uuid_of(data, &v["player"], "StellarDefender.player")?)
        };
        w.group_or_insert::<TravelState>(i).stellar_defender = Some(StellarDefender { planet, player });
    }
    if let Some(v) = comps.get("PersComponent") {
        let [id, called, subtitle] = ["id", "name", "subtitle"].map(|k| string(&v[k], &format!("{name}: PersComponent.{k}")));
        let (id, called, subtitle) = (id?, called?, subtitle?);
        // (Those of this system's own cast are in the table by now: its spawner is loaded before the ships' rest.)
        // (One person is written in one way, whoever loads it and when: as one of the cast with what is left of what they have, or else as nobody's.)
        let twin = data.encounters.pers.iter().position(|p| p.id == id);
        let booty = comps.get("Booty");
        let spent = twin.map(|p| &data.encounters.pers[p]).filter(|p| (&p.name, &p.subtitle) == (&called, &subtitle)).and_then(|p| {
            // `convertToEscort` deleted it.
            let Some(booty) = booty else { return Some(Some(BootySpent::All)) };
            // The grant goes to who boards it first.
            let mut rest = p.booty.clone();
            rest.as_object_mut().and_then(|o| o.remove("grant"));
            if said(booty) == said(&p.booty) { Some(None) } else { (said(booty) == said(&rest)).then_some(Some(BootySpent::Grant)) }
        });
        let twin = twin.map(|p| p as u16);
        let person = match (spent, booty) {
            (Some(_), _) => None,
            (_, booty) => {
                let texts = booty.map(|b| booty_text(name, b, data)).transpose()?;
                let mut text = |s: &str| data.missions.intern(s);
                Some(Person { id: text(&id), name: text(&called), subtitle: text(&subtitle), booty: texts.as_ref().map(|t| text(&t.0)),
                    grant: texts.as_ref().and_then(|t| t.1.as_ref()).map(|g| text(g)), twin })
            }
        };
        let t = w.group_or_insert::<TravelState>(i);
        match spent {
            Some(spent) => (t.pers, t.booty_spent) = (twin, spent),
            None => t.person = person,
        }
    }
    Ok(())
}

/// Loads the reinforcement fleet, once every entity and spawn table is in.
pub fn finish_load(b: &Value, data: &mut Data) -> Result<(), String> {
    for (planet, f) in b["defenseFleets"].as_object().into_iter().flatten() { // player track
        let dude = crate::systems::spawn::load_defense_dude(&f["dude"], data)?;
        let planet = data.intern(planet);
        data.encounters.defense.push(StagedDefense { planet, dude, count: num(&f["count"], "defence fleet count")? });
    }
    let r = &b["encounters"]["reinforcements"];
    if r.is_null() {
        return Ok(());
    }
    let govt = string(&r["govt"], "reinforcement govt")?;
    let fleet = crate::systems::spawn::load_reinforcement_fleet(&r["fleet"], data)?;
    let fg = data.govts.iter().find(|g| g.id == govt)
        .ok_or_else(|| format!("encounters: unknown reinforcement gövt {}", govt))?;
    // inhibitsReinforcements (player track)
    let inhibited_by = data.outfits.iter().map(|o| data.game_data["Outfit"][&o.id]["reinforcementInhibitorClass"].as_f64()
        .is_some_and(|c| c == -1.0 || fg.classes.contains(&c))).collect();
    let row = &data.game_data["Govt"][&govt];
    let named = |k: &str| row[k].as_str().unwrap_or("");
    let govt_name = match super::contraband::js_trim(named("mediumName")) {
        "" => crate::outbox::display_name(named("name")),
        name => name,
    }.to_string();
    data.encounters.reinforcements = Some(ReinforcementFleet {
        govt,
        govt_name,
        fleet,
        // (reinforcementDelayMs, worked out when the engine staged it.)
        delay_ms: num(&r["delayMs"], "reinforcement delay")?,
        interval_days: num(&r["intervalDays"], "reinforcement interval")?,
        max_odds: fg.max_odds,
        fleet_side: data.govts.iter().map(|g| npc::allied_either_way(g, fg)).collect(),
        hostile: data.govts.iter()
            .map(|g| npc::govt_disposition(Some(g), Some(fg)) == npc::Disposition::Enemy).collect(),
        anchored: data.ship_state.iter().map(|s| s.physics.speed() <= 0.0).collect(),
        inhibited_by,
    });
    Ok(())
}

fn asteroid_index(data: &Data, id: &Value) -> Result<u16, String> {
    let id = id.as_str().ok_or("röid id")?;
    data.encounters.asteroids.iter().position(|a| a.id == id).map(|i| i as u16)
        .ok_or_else(|| format!("encounters: röid {} is not in the bundle's encounters.asteroids", id))
}

/// Parses the encounter components of a world entity (`statics`): true if
/// it took `comps[name]`. `comps` are all the entity's components.
pub fn parse_world_component(name: &str, v: &Value, comps: &serde_json::Map<String, Value>, uuid: &str,
    c: &mut Components, g: &mut WorldEntityState, s: &mut WorldEntitySpill,
    data: &mut Data) -> Result<bool, String> {
    if !data.stage.has_encounters() {
        return Ok(false);
    }
    match name {
        "Asteroid" => {
            let kind = asteroid_index(data, &v["id"])?;
            let health = num(&v["health"], "Asteroid.health")?;
            g.asteroid = Some(Asteroid { kind, health });
            asteroids::asteroid_collider(c, &data.encounters.asteroids[kind as usize]);
        }
        "Debris" => {
            let commodity = v["commodity"].as_str().ok_or("Debris.commodity")?;
            // Which röid it broke off: only its commodity, picture and name
            // matter, so any röid giving the same three will do.
            let ename = g.name;
            let kind = data.encounters.asteroids.iter().position(|a| a.has_debris && Some(a.debris_name) == ename
                && a.yield_key.is_some_and(|k| data.cargo_keys[k] == commodity)
                // (A baseline says whose picture it is.)
                && comps.get("AnimationComponent").and_then(|a| a["id"].as_str().filter(|_| a.get("owner").is_some())).is_none_or(|id| id == a.debris_ref[1]))
                .ok_or_else(|| format!("encounters: debris {} comes from no röid of the bundle", uuid))? as u16;
            g.debris = Some(Debris { kind, expires: num(&v["expires"], "Debris.expires")? });
            asteroids::debris_collider(c);
        }
        "TumbleAnimation" => g.tumble = Some(Tumble { frame_rate: num(&v["frameRate"], "TumbleAnimation.frameRate")?,
            phase: num(&v["phase"], "TumbleAnimation.phase")? }),
        "AsteroidField" => {
            if uuid != "asteroid field" {
                return Err(format!("encounters: an AsteroidField on {}", uuid));
            }
            let mut types = Vec::new();
            for t in v["types"].as_array().ok_or("AsteroidField.types")? {
                types.push(asteroid_index(data, t)?);
            }
            let target = crate::intake::count(num(&v["targetCount"], "AsteroidField.targetCount")?, MAX_FIELD, "röids in the field")?;
            let pieces = check_breaking(&data.encounters.asteroids)?;
            let worst = types.iter().map(|&t| pieces[t as usize]).fold(0.0, f64::max);
            crate::intake::count(target * worst, MAX_FIELD_PIECES, "pieces of the field's röids")?;
            data.encounters.field_types = types;
            data.encounters.field_target = target;
            g.asteroid_field = Some(num(&v["nextRespawn"], "AsteroidField.nextRespawn")?);
        }
        "ReinforcementCall" => {
            let uuid = |k: &str| -> Result<Uuid, String> {
                let s = string(&v[k], k)?;
                data.parse_uuid(&s).ok_or_else(|| format!("ReinforcementCall.{} names unknown {}", k, s))
            };
            let pending = match v["arriveAt"].as_f64() {
                None => None,
                Some(arrive_at) => Some(PendingCall { arrive_at, caller: uuid("caller")?, victim: uuid("victim")? }),
            };
            g.reinforcement_call = Some(ReinforcementCall { pending, npc_called_at: v["npcCalledAt"].as_f64() });
        }
        "DefenseFleet" => {
            let mut demanders: Vec<Uuid> = Vec::new();
            let list = v["demanders"].as_array().ok_or("DefenseFleet.demanders")?;
            for d in list {
                if !data.stage.has_player() {
                    return Err(format!("unsupported in the encounters stage: {} is asked for tribute {} (a \
                        player's demand)", uuid, v));
                }
                let d = string(d, "a demander")?;
                demanders.push(data.parse_uuid(&d).ok_or_else(|| format!("{}: unknown demander {}", uuid, d))?);
            }
            demanders.sort_by(|&a, &b| data.uuid_cmp(a, b));
            demanders.dedup();
            g.defense_fleet = Some(DefenseFleet { demanders: List::from_slice(&demanders, &mut s.uuids), launched: num(&v["launched"], "DefenseFleet.launched")?,
                next_launch: num(&v["nextLaunch"], "DefenseFleet.nextLaunch")? });
        }
        // Implied by the Asteroid / Debris component (made with it, never
        // changed: makeAsteroid, makeDebris), unregistered or a reference.
        "AsteroidData" | "HitboxHullComponent" | "CollisionVulnurability" | "DecoyTargetComponent"
            if comps.contains_key("Asteroid") => {}
        "HurtboxHullComponent" | "CollisionHitter" if comps.contains_key("Debris") => {}
        "AnimationComponent" if comps.contains_key("Asteroid") || comps.contains_key("Debris") => {}
        _ => return Ok(false),
    }
    Ok(true)
}

// ------------------------------------------------------------ step

/// One tick of the encounters stage: the ship stage's step
/// (crate::systems::ship::step) with this track's systems at their TS
/// places (`SYSTEM_ORDER_ENCOUNTERS`).
///
/// - ExplosionAnimationProvider: ExplosionData is on display-side entities
///   only (animation_plugin.ts), never in a simulation world: nothing to do.
/// - The asteroid block runs before `travel_block`, whose first member,
///   ShipCargoProvider, TS runs just before it: that provider reads and
///   writes only a ship's own hold, which no asteroid system touches.
/// - JunkUpkeepSystem and BombSystem act for ControlledBy ships only
///   (refused at load).
pub fn step(w: &mut World, data: &Data) {
    use crate::systems::travel as tr;
    use crate::systems::*;
    sys!("time_system", time::time_system(w));
    sys!("head_providers", providers::head_providers(w, data));
    sys!("planet_providers", tr::planet_providers(w));
    sys!("exploding_finished_system", combat::exploding_finished_system(w));
    sys!("weapons_component_provider", providers::weapons_component_provider(w));
    sys!("ship_point_defense_vulnerability", point_defense::ship_point_defense_vulnerability(w, data));
    sys!("projectile_lifespan_system", projectiles::projectile_lifespan_system(w, data));
    sys!("active_secondary_provider", ship::active_secondary_provider(w));
    sys!("weapons_system", weapons::weapons_system(w, data));
    sys!("outfit_weapon_jamming_providers", ship::outfit_weapon_jamming_providers(w));
    sys!("missile_jamming_system", projectiles::missile_jamming_system(w, data));
    sys!("projectile_guidance_system", projectiles::projectile_guidance_system(w));
    sys!("upkeep_block", ship::upkeep_block(w, data));
    sys!("drop_cloaked_target_system", cloak::drop_cloaked_target_system(w));
    sys!("drop_exploding_target_system", combat::drop_exploding_target_system(w));
    sys!("beam_reset_system", beams::beam_reset_system(w));
    sys!("npc_block", npc::npc_block(w, data));
    sys!("npc_respawn_system", spawn::npc_respawn_system(w, data));
    sys!("reinforcement_arrival_system", reinforcement_arrival_system(w, data));
    sys!("defense_fleet_system", defense_fleet_system(w, data));
    sys!("ionization_disable_block", ship::ionization_disable_block(w, data));
    sys!("jump_disable_cancel_system", tr::jump_disable_cancel_system(w));
    sys!("blast_end_system", combat::blast_end_system(w, data));
    // AsteroidMotionSystem, DebrisMotionSystem, AsteroidRespawnSystem.
    sys!("asteroid_block", asteroids::asteroid_block(w, data));
    sys!("travel_block", tr::travel_block(w, data, true));
    sys!("movement_and_hulls", combat::movement_and_hulls(w, data));
    sys!("beam_system", beams::beam_system(w, data));
    sys!("update_rest_hulls", combat::update_rest_hulls(w));
    sys!("collision_system", combat::collision_system(w, data));
    sys!("projectile_proximity_fuse_system", combat::projectile_proximity_fuse_system(w, data));
    sys!("beam_damage_system", beams::beam_damage_system(w, data));
    sys!("shield_flash_end_system", ionization::shield_flash_end_system(w));
}

#[cfg(test)]
mod tests {
    use super::*;

    fn rock(id: usize, count: f64, into: &[u16], boxes: f64) -> AsteroidInfo {
        AsteroidInfo { id: format!("nova:{id}"), name: 0, debris_name: 0, strength: 1.0, frame_rate: 0.0, mass: 1.0, radius: 1.0,
            fragments: into.to_vec(), fragment_count: count, yield_key: Some(crate::reused::CargoKey(0)), yield_quantity: boxes, has_debris: true,
            animation_ref: Default::default(), debris_ref: Default::default(), explosion: None, particles: [0.0; 2] }
    }

    /// `circles` against its meaning, on small ones; and as deep and wide as a
    /// bundle can list them, which an n by n table would need gigabytes for.
    #[test]
    fn rocks_that_come_to_be_each_other() {
        let mut rng = detmath::Random::new(7);
        for _ in 0..500 {
            let n = 1 + (rng.next() * 9.0) as usize;
            let into: Vec<Vec<u16>> = (0..n).map(|_| (0..(rng.next() * 3.0) as usize).map(|_| (rng.next() * n as f64) as u16).collect()).collect();
            let circle = circles(n, |k| &into[k]);
            let comes = |a: usize, b: usize| {
                let (mut seen, mut next) = (vec![false; n], vec![a]);
                while let Some(k) = next.pop() {
                    if !std::mem::replace(&mut seen[k], true) {
                        next.extend(into[k].iter().map(|&f| f as usize));
                    }
                }
                seen[b]
            };
            for a in 0..n {
                for b in 0..n {
                    assert_eq!(circle[a] == circle[b], comes(a, b) && comes(b, a), "{into:?}: {a}, {b}");
                }
            }
        }
        let n = crate::intake::MAX_LIST;
        // Each into the next one, and the last into the first.
        let round: Vec<AsteroidInfo> = (0..n).map(|k| rock(k, 1.0, &[((k + 1) % n) as u16], 0.0)).collect();
        assert_eq!(check_breaking(&round), Ok(vec![1.0; n]));
        let dust: Vec<AsteroidInfo> = (0..n).map(|k| rock(k, 2.0, &[], 1.0)).collect();
        assert_eq!(check_breaking(&dust), Ok(vec![1.0; n]));
    }

    /// Two röids that give boxes of one name and one commodity: only the picture, which a baseline names, tells whose they are.
    #[test]
    fn whose_box_it_is() {
        let mut data = Data::on(GameTables { stage: crate::data::Stage::Encounters, ..Default::default() });
        data.travel.names.push("a box".into());
        data.cargo_keys.add("food".into());
        for k in 0..2 {
            data.encounters.asteroids.push(AsteroidInfo { debris_ref: ["asteroidDebris".into(), format!("nova:{k}")], ..rock(k, 0.0, &[], 1.0) });
        }
        let box_is = |picture: Value, data: &mut Data| {
            let (mut c, mut g) = (Components::new(crate::components::Kind::World), <WorldEntityState as crate::groups::Group>::EMPTY);
            g.name = Some(0);
            let comps = serde_json::json!({ "Debris": { "commodity": "food", "expires": 5 }, "AnimationComponent": picture });
            parse_world_component("Debris", &comps["Debris"], comps.as_object().unwrap(), "x", &mut c, &mut g, &mut Default::default(), data).map(|_| g.debris.unwrap().kind)
        };
        for k in 0..2 {
            assert_eq!(box_is(serde_json::json!({ "owner": "asteroidDebris", "id": format!("nova:{k}") }), &mut data), Ok(k));
        }
        assert!(box_is(serde_json::json!({ "owner": "asteroidDebris", "id": "nova:2" }), &mut data).unwrap_err().contains("comes from no röid"));
    }

    #[test]
    fn what_a_rock_comes_to() {
        // An average of 2 is 3 at most, one of 1 is 1.
        let big = [rock(0, 2.0, &[1, 2], 0.0), rock(1, 2.0, &[2, 2], 0.0), rock(2, 0.0, &[], 4.0), rock(3, 1.0, &[3], 4.0)];
        assert_eq!(check_breaking(&big), Ok(vec![9.0, 3.0, 1.0, 1.0]));
        // Those that grow for ever: a few at a time.
        assert_eq!(check_breaking(&[rock(0, 2.0, &[0], 0.0), rock(1, 2.0, &[0], 0.0)]), Ok(vec![1.0, 3.0]));
        assert_eq!(check_breaking(&[rock(0, 1.0, &[1], 0.0), rock(1, 2.0, &[0], 0.0)]), Ok(vec![1.0, 1.0]));
        for grows in [vec![rock(0, 12.0, &[0], 0.0)], vec![rock(0, 1.0, &[1], 0.0), rock(1, 12.0, &[0], 0.0)]] {
            assert!(check_breaking(&grows).unwrap_err().contains("of its kind again"));
        }
        assert!(check_breaking(&[rock(0, 60.0, &[1], 0.0), rock(1, 20.0, &[2], 0.0), rock(2, 0.0, &[], 0.0)]).unwrap_err().contains("pieces of röid nova:0"));
        assert!(check_breaking(&[rock(0, 60.0, &[1], 0.0), rock(1, 0.0, &[], 400.0)]).unwrap_err().contains("boxes from röid nova:0"));
        // Pieces of pieces, 1 each, to the 100th.
        let mut long: Vec<_> = (0..100).map(|k| rock(k, 1.0, &[k as u16 + 1], 0.0)).collect();
        long.push(rock(100, 0.0, &[], 0.0));
        assert!(check_breaking(&long).is_ok());
        long[99].fragment_count = 2.0;
        assert!(check_breaking(&long).unwrap_err().contains("times over"));
    }
}
