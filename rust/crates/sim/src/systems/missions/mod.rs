//! Mission ships in the simulation (the missions stage; rust/README.md
//! "Missions stage"): missions/mission_ship_plugin.ts's
//! `MissionShipTrackSystem`, `MissionShipDepartureSystem`,
//! `MissionShipCleanupSystem` and `MissionShipDeathSystem`.
//!
//! and what loses a pilot a mission: `MissionPlayerDisabledSystem`,
//! `MissionPlayerDeathSystem`, `MissionPlayerPlunderedSystem` (a contraband
//! scan: crate::systems::contraband).
//!
//! What accepting, aborting and landing do to a mission is the owner's
//! client's (missions/mission_logic.ts); it reaches the simulation as input
//! records: `input`.
//!
//! The rest of a mission ship's behaviour is hooks in the systems that ask
//! about it, each marked `missions-track hook`: its sworn foe
//! (`sworn_foe`: npc, ai2::decide, hostility, escorts), a hulk no plunderer
//! boards or finishes (npc), no distress call (npc), an order that ends
//! (escorts) and the legacy AI's targets (ai2::legacy).

pub mod boarding;
pub mod input;
pub(crate) mod state;
pub use state::*;

use crate::intake::nullable;
use crate::reused::CargoKey;
use crate::components::{Cargo, Components};
use crate::spill::MissionSpill;
use crate::components::phys;
use crate::data::Data;
use crate::groups::{NpcExtra, PlayerState, ShipStatus, TravelState};
use crate::systems::ai2::HoldReason;
use crate::systems::cloak::is_targetable;
use crate::systems::{combat, npc, ship};
use crate::world::{Uuid, World};
use detmath as m;
use serde_json::Value;

/// How close the owner must get to observe a cloak-capable ship.
const OBSERVE_RANGE: f64 = 1500.0;

/// Genesis components refused in the missions stage: the escorts stage's
/// list (crate::systems::escorts::UNSUPPORTED_GENESIS_ESCORTS) minus
/// MissionShipComponent, PendingMissionJump, Credits and what the
/// player and player_escorts stages load (FoldState: player::nav::
/// load_genesis; player_escorts::ESCORT_COMPONENTS).
pub const UNSUPPORTED_GENESIS_MISSIONS: &[&str] = &[
    "ControlledBy",
    "Planet",
    "HurtboxHullComponent",
    "Asteroid", "DecoyTargetComponent", "ShipExplosion",
    "SystemLegalRecords",
    "AggressionSuppressGovtsComponent", "ContrabandScanned", "AggressionComponent",
    "Boarding", "GateArrival",
    "ShipControlState", "ShipControl", "StrictPlay", "ActiveSecondaryWeapon", "NoRespawn", "TurretAim",
    "ReinforcementCalls", "AppliedOutfitsComponent",
    "CombatRating", "ActiveRanksComponent", "StellarBribes",
    "EscortOrders", "EscortPayroll",
    // missions stage: what only a player's ship holds
    "ControlBitsComponent", "GameDate", "PendingAutoAbortShips",
    // read from a player's ship alone, and dropped without a word from any other
    "SystemVisit", "SentHail", "StellarHaggle", "JumpRouteComponent", "Autopilot",
    "DominatedStellars", "BombFuses", "PendingStellarSetStrings", "PendingMissionNotices", "PlayerNames",
    "CronStates", "ShipPaint", "StoredShips", "AnalogControl", "WormholeWindow",
];

// ------------------------------------------------------------ load

/// What a player's genesis ship may carry here beyond the player stage's
/// list (crate::systems::player::PLAYER_COMPONENTS), and `reputation::CARRIED`.
const PILOT_COMPONENTS: &[&str] = &["Missions", "SystemLegalRecords", "CombatRating", "ActiveRanksComponent",
    "AggressionSuppressGovtsComponent", "ContrabandScanned", "ControlBitsComponent", "PlayerNames",
    "PendingMissionNotices",
    // (No client sends an accept that names a pilot's ship as the one that made the offer. But the record is taken, and one of them must not
    // close the room for who joins.)
    "ShipOfferSpentComponent"];

/// scene.rs: the genesis refusals of the missions stage.
pub(crate) fn refuse_genesis(comps: &Value, name: &str) -> Result<(), String> {
    let Some(o) = comps.as_object() else { return Ok(()) };
    if crate::systems::player::is_player_genesis(comps) {
        let known = |k: &str| crate::systems::player::PLAYER_COMPONENTS.contains(&k)
            || crate::systems::player_escorts::PLAYER_COMPONENTS.contains(&k)
            || PILOT_COMPONENTS.contains(&k) || crate::systems::reputation::CARRIED.contains(&k);
        return match o.keys().find(|k| !known(k)) {
            Some(k) => Err(format!("unsupported in the missions stage: player {} has {} (its systems are not \
                ported for a player's ship)", name, k)),
            None => Ok(()),
        };
    }
    match UNSUPPORTED_GENESIS_MISSIONS.iter().find(|n| o.contains_key(**n)) {
        Some(n) => Err(format!("unsupported in the missions stage: entity {} has {} (its systems are not \
            in the slice)", name, n)),
        None => Ok(()),
    }
}

/// The keys of `v`, refusing any not in `keys`.
fn only(v: &Value, what: &str, keys: &[&str]) -> Result<(), String> {
    for k in v.as_object().ok_or_else(|| format!("{}: not an object", what))?.keys() {
        if !keys.contains(&k.as_str()) {
            return Err(format!("unsupported in the missions stage: {}.{}", what, k));
        }
    }
    Ok(())
}

/// An absent or `true` flag.
fn mark(v: &Value, what: &str) -> Result<bool, String> {
    match v {
        Value::Null => Ok(false),
        Value::Bool(true) => Ok(true),
        other => Err(format!("unsupported in the missions stage: {} is {}", what, other)),
    }
}

fn num(v: &Value, what: &str) -> Result<f64, String> {
    v.as_f64().ok_or_else(|| format!("{}: expected a number, got {}", what, v))
}
fn text(v: &Value, what: &str) -> Result<String, String> {
    v.as_str().map(str::to_string).ok_or_else(|| format!("{}: expected a string, got {}", what, v))
}
fn flag(v: &Value, what: &str) -> Result<bool, String> {
    v.as_bool().ok_or_else(|| format!("{}: expected a boolean, got {}", what, v))
}
/// An absent (`Null`) or typed value.
fn opt<T>(v: &Value, what: &str, f: impl Fn(&Value, &str) -> Result<T, String>) -> Result<Option<T>, String> {
    if v.is_null() { Ok(None) } else { f(v, what).map(Some) }
}

/// The missions components of genesis entity `idx` (already inserted).
/// Uuids that name nobody (an owner who left, a ship of an earlier system
/// still on the roster) are interned.
pub fn parse_genesis(w: &mut World, idx: usize, comps: &Value, name: &str, data: &mut Data) -> Result<(), String> {
    let mut s = <MissionState as crate::groups::Group>::EMPTY;
    if let Some(v) = comps.get("MissionShipComponent") {
        let what = format!("{} MissionShip", name);
        only(v, &what, &["mission", "owner", "aux", "untethered", "name", "subtitle", "ownerDisconnected",
            "attacksOwner"])?;
        let owner = text(&v["owner"], &what)?;
        s.ship = Some(MissionShip {
            mission: data.missions.intern(&text(&v["mission"], &what)?),
            owner: data.intern(&owner),
            name: opt(&v["name"], &what, text)?.map(|n| data.missions.intern(&n)),
            subtitle: opt(&v["subtitle"], &what, text)?.map(|n| data.missions.intern(&n)),
            aux: mark(&v["aux"], &what)?,
            untethered: mark(&v["untethered"], &what)?,
            owner_disconnected: mark(&v["ownerDisconnected"], &what)?,
            attacks_owner: mark(&v["attacksOwner"], &what)?,
        });
    }
    if let Some(v) = comps.get("PendingMissionJump") {
        let what = format!("{} PendingMissionJump", name);
        only(v, &what, &["remainingMs", "movement"])?;
        if v["movement"]["turnTo"].is_string() {
            return Err(format!("unsupported in the missions stage: {}.movement turns to a target", what));
        }
        if s.ship.is_none() || comps.get("MovementState").is_some() {
            return Err(format!("unsupported in the missions stage: {} on a ship that is no mission's or is \
                already here", what));
        }
        s.jump = Some(PendingJump { remaining_ms: num(&v["remainingMs"], &what)?,
            movement: crate::scene::parse_movement_state(&v["movement"])? });
    } else if s.ship.is_some() && comps.get("MovementState").is_none() {
        return Err(format!("{}: a mission ship with no MovementState and no PendingMissionJump", name));
    }
    // (A player's are the player stage's: `PlayerState::credits`.)
    if let Some(v) = comps.get("Credits").filter(|_| !crate::systems::player::is_player_genesis(comps)) {
        only(v, "Credits", &["credits"])?;
        s.credits = Some(num(&v["credits"], "Credits.credits")?);
    }
    s.offer_spent = offer_spent(comps, data)?;
    if let Some(v) = comps.get("CarriedClock") {
        only(v, "CarriedClock", &["leftAt"])?;
        s.clock = Some(opt(&v["leftAt"], "CarriedClock.leftAt", num)?);
    }
    if let Some(v) = comps.get("Missions") {
        let entries = v.as_array().ok_or_else(|| format!("{}: Missions", name))?;
        if entries.len() > MAX_MISSIONS {
            return Err(format!("unsupported in the missions stage: {} has more than {} missions", name, MAX_MISSIONS));
        }
        let mut missions = Vec::new();
        for e in entries {
            let key = e[0].as_str().ok_or("Missions key")?;
            missions.push(parse_mission(key, &e[1], &format!("{} Missions[{}]", name, key), data)?);
        }
        let log = s.log.insert(MissionLog::EMPTY);
        missions.iter().for_each(|p| log.start(p, &mut w.mission.spill));
    }
    let MissionState { ship, jump, credits, log, offer_spent, clock } = &s;
    if ship.is_some() || jump.is_some() || credits.is_some() || log.is_some() || offer_spent.is_some() || clock.is_some() {
        *w.group_or_insert::<MissionState>(idx) = s;
    }
    if crate::systems::player::is_player_genesis(comps) {
        crate::systems::reputation::parse_genesis(w, idx, comps, name, data)?;
    }
    Ok(())
}

/// `ShipOfferSpentComponent`.
fn offer_spent(comps: &Value, data: &mut Data) -> Result<Option<crate::reused::MissionText>, String> {
    let Some(v) = comps.get(OFFER_SPENT) else { return Ok(None) };
    only(v, OFFER_SPENT, &["missionId"])?;
    Ok(Some(data.missions.intern(&text(&v["missionId"], "ShipOfferSpentComponent.missionId")?)))
}

/// It on what is no ship: an accept marks whatever it names as the one that made the offer, a stellar, a rock, a shot. (No client sends such a one.)
pub(crate) const OFFER_SPENT: &str = "ShipOfferSpentComponent";
pub(crate) fn mark_loaded(w: &mut World, i: usize, comps: &Value, data: &mut Data) -> Result<(), String> {
    if let Some(m) = offer_spent(comps, data)? {
        w.group_or_insert::<MissionState>(i).offer_spent = Some(m);
    }
    Ok(())
}

/// An ActiveMission held or started as `key`.
fn parse_mission(key: &str, v: &Value, what: &str, data: &mut Data) -> Result<Prepared, String> {
    only(v, what, &["id", "acceptedDay", "acceptedAt", "travelPlanet", "returnPlanet", "cargoType", "cargoQty",
        "cargoLoaded", "travelDone", "deadlineDay", "shipObjective", "autoAbortOnBoard", "autoAbortPay",
        "autoAbortTakePercent", "autoAbortFuel", "autoAbortPending", "pickupOnBoard",
        "failIfPlayerDisabledOrDestroyed", "failIfBoardedByPirates", "scanMask", "failIfScanned", "failed",
        "failCause", "shipName", "shipSubtitle"])?;
    if v["id"].as_str() != Some(key) {
        return Err(format!("{}: its id is {}", what, v["id"]));
    }
    let o = &v["shipObjective"];
    let objective = opt(o, what, |o, what| {
        only(o, what, &["goal", "systemId", "shipStart", "behavior", "dudeId", "total", "satisfied", "complete",
            "failed", "shipDonePending", "live", "shipId", "onShipDoneRun", "arrived"])?;
        Ok(ObjectiveDef { goal: num(&o["goal"], what)?, system_id: opt(nullable(o, "systemId", what)?, what, text)?,
            ship_start: num(&o["shipStart"], what)?, behavior: num(&o["behavior"], what)?,
            dude_id: text(&o["dudeId"], what)?, total: num(&o["total"], what)?,
            ship_id: opt(&o["shipId"], what, text)? })
    })?;
    let cargo_key = format!("mission:{}", key); // mission_cargo.ts missionCargoKey
    let def = MissionDef {
        id: data.missions.intern(key),
        cargo_key: ship::cargo_key(data, &cargo_key),
        accepted_day: num(&v["acceptedDay"], what)?,
        accepted_at: text(&v["acceptedAt"], what)?,
        travel_planet: opt(nullable(v, "travelPlanet", what)?, what, text)?,
        return_planet: opt(nullable(v, "returnPlanet", what)?, what, text)?,
        cargo_type: num(&v["cargoType"], what)?,
        cargo_qty: num(&v["cargoQty"], what)?,
        travel_done: flag(&v["travelDone"], what)?,
        deadline_day: opt(nullable(v, "deadlineDay", what)?, what, num)?,
        auto_abort_on_board: opt(&v["autoAbortOnBoard"], what, flag)?,
        auto_abort_pay: opt(&v["autoAbortPay"], what, num)?,
        auto_abort_take_percent: opt(&v["autoAbortTakePercent"], what, num)?,
        auto_abort_fuel: opt(&v["autoAbortFuel"], what, num)?,
        pickup_on_board: opt(&v["pickupOnBoard"], what, flag)?,
        fail_if_lost: opt(&v["failIfPlayerDisabledOrDestroyed"], what, flag)?,
        fail_if_boarded_by_pirates: opt(&v["failIfBoardedByPirates"], what, flag)?,
        scan_mask: opt(&v["scanMask"], what, num)?,
        fail_if_scanned: opt(&v["failIfScanned"], what, flag)?,
        ship_name: opt(&v["shipName"], what, text)?,
        ship_subtitle: opt(&v["shipSubtitle"], what, text)?,
        objective,
    };
    let has = def.objective.is_some();
    let mission = Mission {
        def: data.missions.defs.number(def),
        cargo_loaded: flag(&v["cargoLoaded"], what)?,
        auto_abort_pending: opt(&v["autoAbortPending"], what, flag)?,
        lost: opt(&v["failed"], what, flag)?,
        fail_cause: opt(&v["failCause"], what, |v, what| FailCause::parse(&text(v, what)?)
            .ok_or_else(|| format!("{}: failCause {}", what, v)))?,
        satisfied: if has { num(&o["satisfied"], what)? } else { 0.0 },
        complete: has && flag(&o["complete"], what)?,
        failed: has && flag(&o["failed"], what)?,
        ship_done_pending: has && flag(&o["shipDonePending"], what)?,
        arrived: opt(&o["arrived"], what, flag)?,
        on_ship_done_run: opt(&o["onShipDoneRun"], what, flag)?,
    };
    let mut tracked = Vec::new();
    if has {
        let live = o["live"].as_array().ok_or_else(|| format!("{}: shipObjective.live", what))?;
        for e in live {
            only(&e[1], what, &["observed", "disabled", "boarded"])?;
            tracked.push(Live {
                uuid: data.intern(e[0].as_str().ok_or("shipObjective.live key")?),
                mission: 0,
                observed: mark(&e[1]["observed"], what)?,
                disabled: mark(&e[1]["disabled"], what)?,
                boarded: mark(&e[1]["boarded"], what)?,
            });
        }
    }
    Ok(Prepared { mission, live: tracked })
}

// ------------------------------------------------------------ systems

/// Where `objectiveOf` finds a mission ship's objective: its owner's index
/// and the mission's in the owner's log. Never for an aux or untethered
/// ship.
fn objective_of(w: &World, data: &Data, ship: &MissionShip) -> Option<(usize, usize)> {
    if ship.aux || ship.untethered {
        return None;
    }
    let owner = w.index_of(ship.owner)?;
    let log = mission_of(w, &w.entities[owner].c)?.log.as_ref()?;
    let k = log.find(data, ship.mission)?;
    data.missions.defs[log.missions[k].def].objective.as_ref()?;
    Some((owner, k))
}

/// planet_plugin.ts `isMissionDestination`: whether a mission of the ship
/// with `c` goes to the spöb `planet` or returns there. (For a stellar the
/// pilot has selected: crate::systems::ai2::stellar.)
pub fn is_destination(w: &World, data: &Data, c: &Components, planet: &str) -> bool {
    mission_of(w, c).and_then(|s| s.log.as_ref()).is_some_and(|l| l.missions().iter().any(|m| {
        let d = &data.missions.defs[m.def];
        [&d.travel_planet, &d.return_planet].into_iter().any(|p| p.as_deref() == Some(planet))
    }))
}

/// `has(PendingMissionJumpComponent)`.
pub(crate) fn in_hyperspace(w: &World, c: &Components) -> bool {
    w.group::<MissionState>(c).is_some_and(|s| s.jump.is_some())
}

/// The log of the entity at `i`, which holds one.
fn log_mut(w: &mut World, i: usize) -> &mut MissionLog {
    log_split(w, i).0
}
/// `log_mut`, and where its lists are.
fn log_split(w: &mut World, i: usize) -> (&mut MissionLog, &mut MissionSpill) {
    let (s, spill) = w.group_split::<MissionState>(i).expect("a mission's owner");
    (s.log.as_mut().expect("a mission's owner"), spill)
}

/// TS `MissionShipTrackSystem`.
fn track(w: &mut World, data: &Data) {
    for k in 0..w.kinds.ships.len() {
        let i = w.kinds.ships[k] as usize;
        if w.entities[i].c.mission.is_none() {
            continue;
        }
        let Some(&MissionState { ship: Some(ship), jump, .. }) = mission_of(w, &w.entities[i].c) else { continue };
        let uuid = w.entities[i].uuid;
        let objective = objective_of(w, data, &ship);
        if let Some((o, mi)) = objective {
            let (log, s) = log_split(w, o);
            log.register_ship(mi, uuid, s);
        }
        if let Some(mut jump) = jump {
            jump.remaining_ms -= w.time.delta_ms;
            let arrives = jump.remaining_ms <= 0.0;
            w.group_mut::<MissionState>(i).unwrap().jump = if arrives { None } else { Some(jump) };
            if arrives {
                let brake = w.group::<TravelState>(&w.entities[i].c).and_then(|t| t.arrival_brake);
                let c = &mut w.entities[i].c;
                c.movement = Some(jump.movement);
                if let (Some(brake), Some(physics)) = (brake, c.physics.as_mut()) {
                    physics.max_velocity = m::js_max(physics.max_velocity, brake.from_speed);
                }
                // `deriveEntityComponents`: the hull that waited for a position.
                if c.hitbox.is_none() {
                    combat::hitbox_at(c);
                    if let Some(h) = c.hitbox.as_mut() {
                        crate::collision::hull::pose_hull_from_movement(h, &jump.movement, c.anim_frames);
                    }
                }
                if let Some((o, mi)) = objective {
                    log_mut(w, o).missions[mi].arrived = Some(true);
                }
            }
            continue;
        }
        let c = &w.entities[i].c;
        let (Some((o, mi)), Some(movement)) = (objective, c.movement) else { continue };
        let def = {
            let log = mission_of(w, &w.entities[o].c).unwrap().log.as_ref().unwrap();
            &data.missions.defs[log.missions[mi].def]
        };
        let goal = def.objective.as_ref().unwrap();
        if c.disabled.is_some() && c.exploding.is_none() {
            let (log, s) = log_split(w, o);
            log.ship_disabled(mi, goal, uuid, s);
        }
        let boarded = w.group::<NpcExtra>(&w.entities[i].c).and_then(|x| x.boarded);
        if boarded.is_some_and(|b| b.plundered == Some(true) && b.boarder == ship.owner) {
            let (log, s) = log_split(w, o);
            let first = !log.live_at(mi, uuid, s).is_some_and(|l| log.live.of(&s.live)[l].boarded);
            log.ship_boarded(mi, goal, uuid, s);
            pick_up_on_boarding(w, o, mi, def);
            if first {
                rescue_boarded(w, o, mi, def, goal, i);
            }
        }
        let status = w.group::<ShipStatus>(&w.entities[i].c);
        let seen = if !status.and_then(|s| s.cloak).is_some_and(|c| c.can_cloak) {
            true
        } else {
            is_targetable(status.and_then(|s| s.cloak_active.as_ref()), None)
                && w.entities[o].c.movement.is_some_and(|ms| ms.position.subtract(movement.position.v).v
                    .length_squared() <= OBSERVE_RANGE * OBSERVE_RANGE)
        };
        let (log, s) = log_split(w, o);
        if seen {
            log.ship_observed(mi, goal, uuid, s);
        }
        if log.missions[mi].complete || log.missions[mi].failed {
            if let Some(x) = w.group_mut::<NpcExtra>(i) {
                if x.system_hold == Some(HoldReason::MissionGoal) {
                    x.system_hold = None;
                }
            }
        }
    }
}

/// `pickUpOnBoarding`: mission `mi` of the owner at `o`.
fn pick_up_on_boarding(w: &mut World, o: usize, mi: usize, def: &MissionDef) {
    if def.pickup_on_board != Some(true) || log_mut(w, o).missions[mi].cargo_loaded || def.cargo_type < 0.0 {
        return;
    }
    if def.cargo_qty > 0.0 {
        let Some(h) = w.entities[o].c.parts else { return };
        let (p, spill) = w.ship_parts.split(h);
        let (Some(cargo), Some(physics)) = (p.cargo.as_mut(), p.ship_physics.as_ref()) else { return };
        if def.cargo_qty > physics.num[phys::FREE_CARGO] - cargo_used(cargo.of(&spill.cargo)) {
            return;
        }
        set_cargo(cargo, &mut spill.cargo, def.cargo_key, def.cargo_qty);
    }
    log_mut(w, o).missions[mi].cargo_loaded = true;
}

/// ship/cargo_plugin.ts `cargoUsed`: the hold's tons summed in Map order.
fn cargo_used(cargo: &[(CargoKey, f64)]) -> f64 {
    cargo.iter().fold(0.0, |sum, s| sum + s.1)
}

/// `cargo.set(key, qty)`.
fn set_cargo(cargo: &mut Cargo, pool: &mut crate::spill::Pool<(CargoKey, f64)>, key: CargoKey, qty: f64) {
    if let Some(s) = cargo.edit(pool).iter_mut().find(|s| s.0 == key) {
        s.1 = qty;
        return;
    }
    cargo.push((key, qty), pool);
}

/// `rescueBoarded`: ship `i`, boarded for the first time by its owner.
fn rescue_boarded(w: &mut World, o: usize, mi: usize, def: &MissionDef, goal: &ObjectiveDef, i: usize) {
    if goal.goal == GOAL_RESCUE {
        w.entities[i].c.disabled = None;
        if let Some(x) = w.group_mut::<NpcExtra>(i) {
            x.hulk = None;
            x.system_hold = None;
        }
        npc::forget_hit_facts();
    }
    let s = w.group_mut::<MissionState>(o).expect("a mission's owner");
    let mission = &mut s.log.as_mut().expect("a mission's owner").missions[mi];
    if def.auto_abort_on_board != Some(true) || mission.auto_abort_pending == Some(true) {
        return;
    }
    mission.auto_abort_pending = Some(true);
    // `if (active.autoAbortPay)`: neither absent, 0 nor NaN.
    let given = |x: Option<f64>| x.filter(|x| *x != 0.0 && !x.is_nan());
    if let (Some(pay), Some(credits)) = (given(def.auto_abort_pay), credits_mut(w, o)) {
        *credits += pay;
    }
    if let (Some(percent), Some(credits)) = (given(def.auto_abort_take_percent), credits_mut(w, o)) {
        *credits = m::js_max(0.0, *credits - m::trunc(*credits * percent / 100.0));
    }
    if let Some(amount) = given(def.auto_abort_fuel) {
        let parts = w.entities[o].c.parts;
        if let Some(fuel) = parts.and_then(|h| w.ship_parts.get_mut(h).fuel.as_mut()) {
            fuel.current = m::js_max(0.0, fuel.current - amount);
        }
    }
}

/// `get(CreditsComponent)` of the entity at `i`, to write.
pub(crate) fn credits_mut(w: &mut World, i: usize) -> Option<&mut f64> {
    if w.entities[i].c.player.is_some() {
        return w.group_mut::<PlayerState>(i)?.credits.as_mut();
    }
    w.group_mut::<MissionState>(i)?.credits.as_mut()
}

/// TS `MissionShipDepartureSystem`.
fn departure(w: &mut World, data: &Data) {
    for k in 0..w.kinds.ships.len() {
        let i = w.kinds.ships[k] as usize;
        if !mission_of(w, &w.entities[i].c).is_some_and(|s| s.log.as_ref().is_some_and(|l| !l.live.is_empty())) {
            continue;
        }
        // Mission by mission, each one's entries in order.
        for mi in 0..log_mut(w, i).n as usize {
            let mut l = 0;
            loop {
                let (log, s) = log_split(w, i);
                let Some(&Live { uuid, mission, .. }) = log.live.of(&s.live).get(l) else { break };
                if mission as usize != mi || w.index_of(uuid).is_some() {
                    l += 1;
                    continue;
                }
                let (log, s) = log_split(w, i);
                let def = &data.missions.defs[log.missions[mi].def];
                log.ship_departed(mi, def.objective.as_ref().expect("a tracked ship"), l, s);
            }
        }
    }
}

/// TS `MissionShipCleanupSystem`.
fn cleanup(w: &mut World, data: &Data) {
    for k in 0..w.kinds.ships.len() {
        let i = w.kinds.ships[k] as usize;
        let Some(&ship) = mission_ship(w, &w.entities[i].c) else { continue };
        let uuid = w.entities[i].uuid;
        let Some(owner) = w.index_of(ship.owner) else {
            if !ship.owner_disconnected {
                combat::delete_entity(w, data, uuid);
            }
            continue;
        };
        if ship.owner_disconnected {
            w.group_mut::<MissionState>(i).unwrap().ship.as_mut().unwrap().owner_disconnected = false;
        }
        if ship.untethered {
            continue;
        }
        let has = mission_of(w, &w.entities[owner].c).and_then(|s| s.log.as_ref())
            .is_some_and(|l| l.find(data, ship.mission).is_some());
        if !has {
            combat::delete_entity(w, data, uuid);
        }
    }
}

/// `failPlayerMissionsOnLoss`: the missions the ship at `i` holds that its
/// loss fails.
fn fail_on_loss(w: &mut World, data: &Data, i: usize) {
    let Some(log) = w.group_mut::<MissionState>(i).and_then(|s| s.log.as_mut()) else { return };
    for m in &mut log.missions[..log.n as usize] {
        if data.missions.defs[m.def].fail_if_lost == Some(true) {
            m.fail(FailCause::Lost);
        }
    }
}

/// TS `MissionPlayerDisabledSystem` (args Missions, Disabled).
fn player_disabled(w: &mut World, data: &Data) {
    for k in 0..w.kinds.ships.len() {
        let i = w.kinds.ships[k] as usize;
        if w.entities[i].c.disabled.is_some() && w.entities[i].c.mission.is_some() {
            fail_on_loss(w, data, i);
        }
    }
}

/// TS `MissionShipDeathSystem`, then `MissionPlayerDeathSystem`: DeathEvent
/// handlers, adjacent in TS.
pub fn mission_death_systems(w: &mut World, data: &Data, target: Uuid) {
    mission_ship_death_system(w, data, target);
    if let Some(i) = w.index_of(target) {
        fail_on_loss(w, data, i);
    }
}

/// TS `MissionPlayerPlunderedSystem` (PlayerPlunderedEvent handler): the
/// missions that fail when pirates board their owner.
pub fn mission_player_plundered_system(w: &mut World, data: &Data, target: Uuid) {
    let Some(i) = w.index_of(target) else { return };
    let Some(log) = w.group_mut::<MissionState>(i).and_then(|s| s.log.as_mut()) else { return };
    for m in &mut log.missions[..log.n as usize] {
        if data.missions.defs[m.def].fail_if_boarded_by_pirates == Some(true) {
            m.fail(FailCause::Plundered);
        }
    }
}

/// Whether anybody has any of the stage's components.
#[inline]
pub fn any(w: &World) -> bool {
    !w.mission.slots().is_empty()
}

/// MissionShipTrackSystem, MissionShipDepartureSystem,
/// MissionShipCleanupSystem, MissionPlayerDisabledSystem: adjacent in TS,
/// after DefenseFleetSystem.
#[inline]
pub fn step_systems(w: &mut World, data: &Data) {
    if any(w) {
        track(w, data);
        departure(w, data);
        cleanup(w, data);
        player_disabled(w, data);
    }
}

/// TS `MissionShipDeathSystem` (DeathEvent handler, after
/// AttributionResetSystem, before ShipExplosionBlastSystem).
fn mission_ship_death_system(w: &mut World, data: &Data, target: Uuid) {
    let Some(ship) = w.get(target).and_then(|e| mission_ship(w, &e.c)).copied() else { return };
    if let Some((o, mi)) = objective_of(w, data, &ship) {
        let (log, s) = log_split(w, o);
        let def = &data.missions.defs[log.missions[mi].def];
        log.ship_died(mi, def.objective.as_ref().unwrap(), target, s);
    }
}
