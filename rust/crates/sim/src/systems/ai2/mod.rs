//! The ai2 stage: the full NPC AI (rust/README.md "Ai2 stage"), on top of
//! the encounters stage. The decision, steering, aggression and fire-control
//! systems themselves stay in `systems::npc` (one function for every
//! stage); this module holds what their ai2 branches call and the systems
//! the earlier stages leave out:
//!
//! - `decide`: a stellar's defenders, AI types 1, 2 (traders, shuttles) and
//!   4 (interceptors), hypergate use, out of ammo (npc/npc_decision.ts,
//!   npc_shuttle.ts, npc_hypergate.ts, npc_out_of_ammo.ts);
//! - `mine`: miner hulls (npc/npc_mining.ts);
//! - `retreat`: gövt Flags 0x0010, heavy fire (npc/npc_retreat.ts);
//! - `steer`: inertialess hulls, stand-off / swarm hulls, landing, dwelling,
//!   boarding, scanning, fleeing, orbiting, gates (npc/npc_steering.ts,
//!   inertialess_steering.ts, npc_departure.ts), NpcAfterburnerSystem;
//! - `cloak`: updateNpcCloak without a formation (npc/npc_cloak.ts);
//! - `plunder`: NpcPlunderBoardSystem, the capture of a hulk,
//!   NpcHulkCapturedSystem;
//! - `scan`: AI 4's scan targets and ContrabandScanSystem;
//! - `credit`: DamageAttribution, KillCredit, DisableCredit,
//!   AttributionReset (reputation/reputation_plugin.ts);
//! - `assist`: AssistBehaviorSystem; `hail`: assistWillingness (#478);
//! - `legacy`: ChooseRandomTarget, FollowAndShootAI, ShootAllWeaponsAI;
//! - `stellar`: StellarFireControlSystem and the armed stellars.
//!
//! The player branches of all of these are refused at load (no ship may
//! hold ControlledBy, legal records, a rating, ranks, credits, missions).
//! Systems of the stage that can therefore do nothing: AggressionDamageSystem
//! (needs ControlledBy), AggressionSweepSystem (AggressionComponent: only on
//! ControlledBy ships), StellarAutoClearanceSystem (a stellar a pilot asked
//! to land on), NpcWingCommand (EscortCommand; the escorts stage);
//! TargetIndexProvider provides an unregistered UI index, not held here.

pub mod assist;
pub mod cloak;
pub mod credit;
pub mod decide;
pub mod hail;
pub mod legacy;
pub mod mine;
pub mod plunder;
pub mod retreat;
pub mod scan;
pub mod steer;
pub mod stellar;

use crate::flags::Flags;
use crate::components::*;
use crate::data::*;
use crate::groups::{Group, NpcExtra};
use crate::world::{Uuid, World};
use serde_json::Value;

// ------------------------------------------------------------ components

/// TS `BoardedState` (ship/boarding_component.ts), as an NPC's plunder run
/// writes it (cargoTaken, creditsTaken, fuelTaken, ammoTaken are a pilot's:
/// refused at genesis).
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Boarded {
    pub boarder: Uuid,
    pub active: Option<bool>,
    pub plundered: Option<bool>,
    // ---- player track
    pub taken: Taken,
}

/// `cargoTaken`, `creditsTaken`, `fuelTaken`, `ammoTaken` of a boarding: the
/// ones that are true (Boarded, like the TS, never holds a false one).
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Taken(pub u8);

impl Taken {
    pub const CARGO: u8 = 1;
    pub const CREDITS: u8 = 2;
    pub const FUEL: u8 = 4;
    pub const AMMO: u8 = 8;
    pub const KEYS: [(&'static str, u8); 4] = [("ammoTaken", 8), ("cargoTaken", 1), ("creditsTaken", 2), ("fuelTaken", 4)];
    pub fn has(self, item: u8) -> bool {
        self.0 & item != 0
    }
    pub fn add(&mut self, item: u8) {
        self.0 |= item;
    }
    /// `all`: every key is there, true or false.
    pub fn parse(v: &Value, name: &str, all: bool) -> Result<Taken, String> {
        let mut t = Taken(0);
        for (k, item) in Taken::KEYS {
            match v[k].as_bool() {
                Some(true) => t.add(item),
                Some(false) if all => {}
                None if !all => {}
                _ => return Err(format!("unsupported: {} has {} {}", name, k, v[k])),
            }
        }
        Ok(t)
    }
}

/// TS `AssistingComponent` (encounters/hail_plugin.ts).
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Assisting {
    pub client: Uuid,
    pub fuel_to: Option<f64>,
}

/// TS `SystemHoldReason` (npc/system_hold.ts).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum HoldReason { ShipOffer, Rescue, MissionGoal, Reinforcement, Defense }

impl HoldReason {
    const ALL: [HoldReason; 5] = [HoldReason::ShipOffer, HoldReason::Rescue, HoldReason::MissionGoal,
        HoldReason::Reinforcement, HoldReason::Defense];
    pub fn as_str(self) -> &'static str {
        match self {
            HoldReason::ShipOffer => "shipOffer",
            HoldReason::Rescue => "rescue",
            HoldReason::MissionGoal => "missionGoal",
            HoldReason::Reinforcement => "reinforcement",
            HoldReason::Defense => "defense",
        }
    }
}

/// TS `ChooseRandomTargetComponent` (npc/npc_plugin.ts).
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct ChooseRandomTarget {
    pub interval: f64,
    pub next_time: Option<f64>,
}

// ------------------------------------------------------------ static data

/// The stage's static data (`Data::ai2`): what of it the scene can use at
/// all. `false` / empty in the other stages.
#[derive(Debug, Default)]
pub struct Ai2Data {
    /// The system's gövt (localLaw's `owner`), None: independent.
    pub system_owner: Option<u16>,
    /// Some ship starts with a legacy marker AI component.
    pub legacy: bool,
    /// The armed stellars, in entity order (crate::systems::ai2::stellar).
    pub stellars: Vec<stellar::ArmedStellar>,
}

/// Genesis components refused in the ai2 stage: the ship stage's
/// (crate::systems::ship::UNSUPPORTED_GENESIS_SHIP) minus what this stage
/// ports (DamageAttribution, AssistingComponent, SystemHoldComponent,
/// Boarded, ShootAllWeaponsComponent), plus the pilot-only components its
/// systems' player branches read (TS component names).
pub const UNSUPPORTED_GENESIS_AI2: &[&str] = &[
    "ControlledBy", "Owner",
    "FoldState", "ShipExplodingComponent", "Planet",
    "HurtboxHullComponent",
    "Asteroid", "DecoyTargetComponent", "ShipExplosion",
    "FormationComponent", "EscortCommand", "EscortLanding",
    "MissionShipComponent", "PlayerEscort", "SystemLegalRecords",
    "AggressionSuppressGovtsComponent", "ContrabandScanned", "AggressionComponent",
    "Source", "HyperspaceArrival", "PendingMissionJump",
    "Boarding", "GateArrival",
    "ShipControlState", "StrictPlay", "ActiveSecondaryWeapon", "AppliedOutfitsComponent",
    // ai2 stage: pilots' state
    "CombatRating",      // rating kills, the advanced-rating afterburner
    "ActiveRanksComponent", // chargeCrime
    "Credits",           // a pilot's hulk being plundered
    "StellarBribes",     // isStellarEnemy
    "BayFighterComponent",
];

/// The NpcState keys of `NpcExtra` (npc::parse_genesis lets them pass in
/// this stage; `finish_load` parses them).
pub const EXTRA_NPC_KEYS: &[&str] = &[
    "destination", "laneEnd", "until", "boardTarget", "boardUntil", "scanTarget", "scanLast", "scanSatOn",
    "mineTarget", "pacifiedFrom", "strayFrom", "strayStart", "strayLast",
    "damageLoad", "damageLoadAt", "retreatSince", "retreatJump", "reachedAggressor", "passingThrough",
    "distressAt", "cloakSwitchAt", "areaCloak", "leaderWasCloaked",
    "leaderCloakedAt", "lostGoalX", "lostGoalY", "leaderBackAt",
];

// ------------------------------------------------------------ loading

fn uuid_of(data: &Data, v: &Value, what: &str) -> Result<Option<Uuid>, String> {
    match v {
        Value::Null => Ok(None),
        Value::String(s) => data.parse_uuid(s).map(Some).ok_or_else(|| format!("{} names unknown {}", what, s)),
        other => Err(format!("{}: {}", what, other)),
    }
}

/// A genesis SystemHoldComponent's reason (encounters and ai2 stages).
pub(crate) fn parse_hold(v: &Value, name: &str) -> Result<HoldReason, String> {
    HoldReason::ALL.into_iter().find(|k| v["reason"].as_str() == Some(k.as_str()))
        .ok_or_else(|| format!("unsupported: {} has SystemHold {}", name, v))
}

/// The ai2 components of a genesis ship.
fn parse_extra(comps: &Value, name: &str, data: &Data) -> Result<NpcExtra, String> {
    let mut x = NpcExtra::EMPTY;
    if let Some(n) = comps.get("NpcComponent") {
        let u = |k: &str| uuid_of(data, &n[k], &format!("{}: NpcState.{}", name, k));
        x.destination = u("destination")?;
        x.lane_end = u("laneEnd")?;
        x.until = n["until"].as_f64();
        x.board_target = u("boardTarget")?;
        x.board_until = n["boardUntil"].as_f64();
        x.scan_target = u("scanTarget")?;
        x.scan_last = u("scanLast")?;
        x.scan_sat_on = u("scanSatOn")?;
        x.mine_target = u("mineTarget")?;
        x.damage_load = n["damageLoad"].as_f64();
        x.damage_load_at = n["damageLoadAt"].as_f64();
        x.retreat_since = n["retreatSince"].as_f64();
        x.retreat_jump = n["retreatJump"].as_bool();
        x.reached_aggressor = u("reachedAggressor")?;
        x.passing_through = n["passingThrough"].as_bool();
        x.distress_at = n["distressAt"].as_f64();
        x.cloak_switch_at = n["cloakSwitchAt"].as_f64();
        x.area_cloak = n["areaCloak"].as_bool();
        x.leader_was_cloaked = n["leaderWasCloaked"].as_bool();
        x.leader_cloaked_at = n["leaderCloakedAt"].as_f64();
        x.lost_goal = match (n["lostGoalX"].as_f64(), n["lostGoalY"].as_f64()) {
            (Some(gx), Some(gy)) => Some([gx, gy]),
            (None, None) => None,
            _ => return Err("unsupported: NpcComponent with only one of lostGoalX / lostGoalY".into()),
        };
        x.leader_back_at = n["leaderBackAt"].as_f64();
        x.pacified_from = u("pacifiedFrom")?;
        x.stray_from = u("strayFrom")?;
        x.stray_times = match (n["strayStart"].as_f64(), n["strayLast"].as_f64()) {
            (Some(start), Some(last)) if x.stray_from.is_some() => Some([start, last]),
            (None, None) if x.stray_from.is_none() => None,
            _ => return Err(format!("unsupported: {name} has only some of strayFrom, strayStart and strayLast")),
        };
    }
    if let Some(b) = comps.get("Boarded") {
        for k in b.as_object().ok_or("Boarded")?.keys() {
            if !matches!(k.as_str(), "boarder" | "active" | "plundered") && !Taken::KEYS.iter().any(|t| t.0 == k) {
                return Err(format!("unsupported in the ai2 stage: {} has Boarded.{} (a pilot's boarding)", name, k));
            }
        }
        x.boarded = Some(Boarded {
            boarder: uuid_of(data, &b["boarder"], "Boarded.boarder")?.ok_or("Boarded.boarder")?,
            active: b["active"].as_bool(),
            plundered: b["plundered"].as_bool(),
            taken: Taken::parse(b, name, false)?,
        });
    }
    if let Some(a) = comps.get("AssistingComponent") {
        x.assisting = Some(Assisting {
            client: uuid_of(data, &a["client"], "AssistingComponent.client")?.ok_or("Assisting.client")?,
            fuel_to: a["fuelTo"].as_f64(),
        });
    }
    if let Some(h) = comps.get("SystemHoldComponent") {
        x.system_hold = Some(parse_hold(h, name)?);
    }
    if let Some(c) = comps.get("ChooseRandomTargetComponent") {
        x.choose_random_target = Some(ChooseRandomTarget {
            interval: c["interval"].as_f64().ok_or("ChooseRandomTarget.interval")?,
            next_time: c["nextTime"].as_f64(),
        });
    }
    x.hulk = comps.get("DisabledComponent").and_then(|d| d["hulk"].as_bool());
    x.follow = comps.get("FollowComponent").map(|_| true);
    x.shoot_all_weapons = comps.get("ShootAllWeaponsComponent").map(|_| true);
    Ok(x)
}

/// The ai2 state of entity `i` of `w`, a ship with `comps`.
pub(crate) fn load_extra(comps: &Value, name: &str, i: usize, w: &mut World, data: &mut Data) -> Result<(), String> {
    let x = parse_extra(comps, name, data)?;
    data.ai2.legacy |= x.choose_random_target.is_some() || x.follow.is_some() || x.shoot_all_weapons.is_some();
    if x != NpcExtra::EMPTY {
        *w.group_or_insert::<NpcExtra>(i) = x;
    }
    if let Some(v) = comps.get("DamageAttribution") {
        let a = credit::Attribution::parse(v, name, data)?;
        w.group_or_insert::<crate::groups::ShipStatus>(i).attribution = Some(a);
    }
    Ok(())
}

/// Parses the genesis ships' ai2 state and works out what of the stage the
/// scene can use (`Ai2Data`). Called once every entity is loaded.
pub fn finish_load(b: &Value, w: &mut World, data: &mut Data) -> Result<(), String> {
    let genesis = b["genesis"]["entities"].as_array().ok_or("genesis.entities")?;
    let mut out = Ai2Data::default();
    let read = |ent: &Value, w: &mut World, data: &mut Data| -> Result<(), String> {
        let name = ent["uuid"].as_str().unwrap_or("");
        let i = w.index_of(data.named(name)).ok_or("genesis entity")?;
        load_extra(&ent["components"], name, i, w, data)
    };
    for ent in genesis {
        read(ent, w, data)?;
    }
    // SystemInterferenceResource (only a missile that interference confuses reads it).
    data.interference = match b["systemInterference"].as_f64() {
        Some(x) => x,
        None if data.weapons.iter().any(|w| w.seeker.confused_by_interference) =>
            return Err("bundle has no `systemInterference` (re-run ts_harness/run_scene.mjs)".into()),
        None => 0.0,
    };
    let owner = &b["systemGovt"];
    if !owner.is_null() {
        let id = owner.as_str().ok_or("systemGovt")?;
        out.system_owner = data.govts.iter().position(|g| g.id == id).map(|i| i as u16);
    }
    // friendlyStellar, isStellarEnemy: the stellars' gövts.
    let game = &data.game;
    for p in data.travel.planets.iter_mut() {
        if let Some(id) = &p.govt_id {
            p.govt = game.govts.iter().position(|g| g.id == *id).map(|i| i as u16);
            if p.govt.is_none() && game.game_data["Govt"].get(id).is_some() {
                return Err(format!("spöb gövt {} is in the game data but not in Data::govts", id));
            }
        }
    }
    // (Any NPC may scan, one that an input brings too.)
    if b.get("systemGovt").is_none() {
        return Err("bundle has no `systemGovt` (re-run ts_harness/run_scene.mjs)".into());
    }
    stellar::check_order(w, data)?;
    out.stellars = std::mem::take(&mut data.ai2.stellars);
    out.legacy = data.ai2.legacy;
    data.ai2 = out;
    Ok(())
}

// ------------------------------------------------------------ access

#[inline(always)]
pub(crate) fn extra<'a>(w: &'a World, c: &Components) -> Option<&'a NpcExtra> {
    w.group::<NpcExtra>(c)
}

/// The ship's NpcExtra by value (EMPTY without one).
#[inline]
pub(crate) fn extra_copy(w: &World, c: &Components) -> NpcExtra {
    extra(w, c).copied().unwrap_or(NpcExtra::EMPTY)
}

/// Writes ship `i`'s NpcExtra back; an EMPTY one allocates nothing.
#[inline]
pub(crate) fn save_extra(w: &mut World, i: usize, x: &NpcExtra) {
    if w.entities[i].c.npc_extra.is_some() || *x != NpcExtra::EMPTY {
        *w.group_or_insert::<NpcExtra>(i) = *x;
    }
}

/// npc/system_hold.ts `waitingForRescue`.
#[inline]
pub(crate) fn waiting_for_rescue(c: &Components, x: Option<&NpcExtra>) -> bool {
    x.is_some_and(|x| x.system_hold == Some(HoldReason::Rescue)) && c.disabled.is_none()
}

/// The stellars as npc_decision.ts's PlanetsQuery sees them, in entity
/// order: [uuid, position, its `Data::travel.planets` index].
pub(crate) fn planets(w: &World) -> impl Iterator<Item = (Uuid, crate::math::Position, u16)> + '_ {
    w.kinds.rest.iter().filter_map(move |&i| {
        let e = &w.entities[i as usize];
        let g = w.group::<crate::groups::WorldEntityState>(&e.c)?;
        Some((e.uuid, e.c.movement.as_ref()?.position, g.planet.and(g.planet_data)?))
    })
}

// ------------------------------------------------------------ step

/// NpcDecisionSystem, NpcSteeringSystem, NpcPlunderBoardSystem,
/// ContrabandScanSystem and NpcFireControlSystem one after the other, as TS
/// runs them (`Ai2Data::split`; else npc::npc_block fuses the ones that can
/// act). `after_steering`: the escorts stage's systems between
/// NpcSteeringSystem and NpcPlunderBoardSystem (nothing in this stage).
#[inline]
pub fn npc_passes(w: &mut World, data: &Data, after_steering: impl FnOnce(&mut World)) {
    use crate::systems::npc;
    npc::with_decide_scratch(|sc| {
        for k in 0..w.kinds.ships.len() {
            let i = w.kinds.ships[k] as usize;
            if let Some(slot) = npc::npc_slot(w, i) {
                npc::decide_if_due(w, data, i, slot, sc);
            }
        }
    });
    for k in 0..w.kinds.ships.len() {
        let i = w.kinds.ships[k] as usize;
        if w.flags.has(Flags::CLOAKS) && npc::npc_row(w, i).is_some() {
            cloak::update_npc_cloak(w, data, i);
        }
        if crate::systems::player_escorts::landing(w, &w.entities[i].c) { // player-escorts-track hook
            continue;
        }
        if let Some(slot) = npc::npc_slot(w, i) {
            npc::steer_only(w, data, i, slot);
        }
    }
    after_steering(w);
    plunder::npc_plunder_board_system(w, data);
    scan::contraband_scan_system(w, data);
    for k in 0..w.kinds.ships.len() {
        let i = w.kinds.ships[k] as usize;
        if let Some(slot) = npc::npc_slot(w, i) {
            let to_target = npc::attack_vector(w, i, slot);
            npc::fire_control(w, data, i, slot, to_target);
        }
    }
}

/// The ai2 stage's step: the ship stage's (crate::systems::ship::step) with
/// the AI systems at their TS places (`SYSTEM_ORDER_AI2`). The event-only
/// ones (AttributionReset, DamageAttribution, AggressionDamage,
/// NpcHulkCaptured, KillCredit) run from systems::combat's dispatchers.
pub fn step(w: &mut World, data: &Data) {
    use crate::systems::*;
    use crate::systems::travel as tr;
    sys!("time_system", time::time_system(w));
    sys!("head_providers", providers::head_providers(w, data));
    sys!("planet_providers", tr::planet_providers(w));
    sys!("exploding_finished_system", combat::exploding_finished_system(w));
    sys!("weapons_component_provider", providers::weapons_component_provider(w));
    sys!("ship_point_defense_vulnerability", point_defense::ship_point_defense_vulnerability(w, data));
    sys!("projectile_lifespan_system", projectiles::projectile_lifespan_system(w, data));
    if !data.ai2.stellars.is_empty() {
        sys!("stellar_fire_control_system", stellar::stellar_fire_control_system(w, data));
    }
    sys!("active_secondary_provider", ship::active_secondary_provider(w));
    sys!("fold_systems", player::fold_systems(w, data)); // player-track hook
    sys!("weapons_system", weapons::weapons_system(w, data));
    // OutfitWeaponProvider, DisableCreditSystem, JammingProvider: the two
    // providers only assert, so the credit pass may follow both.
    sys!("outfit_weapon_jamming_providers", ship::outfit_weapon_jamming_providers(w));
    sys!("disable_credit_system", credit::disable_credit_system(w, data));
    sys!("missile_jamming_system", projectiles::missile_jamming_system(w, data));
    sys!("projectile_guidance_system", projectiles::projectile_guidance_system(w));
    sys!("upkeep_block", ship::upkeep_block(w, data));
    sys!("aggression_sweep_system", player::aggression::aggression_sweep_system(w)); // player-track hook
    // TargetIndexProvider: see the module doc.
    sys!("drop_cloaked_target_system", self::cloak_target(w));
    sys!("drop_exploding_target_system", combat::drop_exploding_target_system(w));
    sys!("beam_reset_system", beams::beam_reset_system(w));
    sys!("nav_block", player::nav::nav_block(w, data)); // player-track hook
    if data.ai2.legacy {
        sys!("legacy_ai", legacy::legacy_ai(w, data));
    }
    // NpcDecisionSystem ... NpcFireControlSystem.
    sys!("npc_block", if w.flags.has(Flags::SPLIT) { npc_passes(w, data, |_| {}) } else { npc::npc_block(w, data) });
    sys!("assist_behavior_system", assist::assist_behavior_system(w, data));
    sys!("npc_respawn_system", spawn::npc_respawn_system(w, data));
    sys!("reinforcement_arrival_system", encounters::reinforcement_arrival_system(w, data));
    sys!("defense_fleet_system", encounters::defense_fleet_system(w, data));
    sys!("mission_ship_systems", missions::step_systems(w, data)); // missions-track hook
    sys!("ionization_disable_block", ship::ionization_disable_block(w, data));
    sys!("jump_disable_cancel_system", tr::jump_disable_cancel_system(w));
    sys!("blast_end_system", combat::blast_end_system(w, data));
    // AsteroidMotionSystem, DebrisMotionSystem, AsteroidRespawnSystem.
    sys!("asteroid_block", asteroids::asteroid_block(w, data));
    // ... EffectiveMovementPhysics, NpcAfterburnerSystem, GravitySystem, ...
    sys!("autopilot_system", player::nav::autopilot_system(w, data)); // player-track hook
    sys!("control_player_ship", player::control::control_player_ship(w)); // player-track hook
    sys!("travel_block", tr::travel_block(w, data, true));
    sys!("movement_and_hulls", combat::movement_and_hulls(w, data));
    sys!("stellar_auto_clearance_system", player::nav::stellar_auto_clearance_system(w, data)); // player-track hook
    sys!("beam_system", beams::beam_system(w, data));
    sys!("update_rest_hulls", combat::update_rest_hulls(w));
    sys!("collision_system", combat::collision_system(w, data));
    sys!("projectile_proximity_fuse_system", combat::projectile_proximity_fuse_system(w, data));
    sys!("beam_damage_system", beams::beam_damage_system(w, data));
    sys!("shield_flash_end_system", ionization::shield_flash_end_system(w));
}

/// DropCloakedTarget (systems::cloak).
#[inline(always)]
fn cloak_target(w: &mut World) {
    crate::systems::cloak::drop_cloaked_target_system(w);
}
