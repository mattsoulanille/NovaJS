//! The ai stage: the thin NPC AI slice (rust/README.md "AI slice"). Ports of
//!
//! - npc/npc_decision.ts `NpcDecisionSystem`, its AI 3 (warship) branch:
//!   the think clock (SkillMult), the departure roll, the hostile scan
//!   (govt disposition, the xenophobe clause, disabled ships for an armed
//!   warship, a plunderer's "finish the hulk" rule), the aggressor, MaxOdds,
//!   nearest-first with uuid tie-breaks (`chooseNearest`), engage, patrol
//!   waypoints;
//! - npc/npc_targeting.ts `NpcAggressionSystem` (DamagedEvent): who shot me
//!   (`responsibleShip`, `aimedAt`, `provoke`) and the own-govt / allied
//!   warships that take the attack up (npc/allied_defenders.ts);
//! - npc/npc_steering.ts `NpcSteeringSystem`: the 'attack' arm (no standoff
//!   hull) and the 'patrol' arm (`steerArrive`, inertial hulls);
//! - npc/npc_fire_control.ts `NpcFireControlSystem` (`npcWeaponReaches`,
//!   `npcWeaponBears`);
//! - combat/flock.ts `provokeGuidedLock` (a guided missile's lock makes its
//!   NPC target's firer the aggressor), called from weapons.rs.
//!
//! The flock walks (allegiance.ts) are trivial here: no ship carries
//! FormationComponent, Owner, FiringGroup or PlayerEscort, and nobody is a
//! player (ControlledBy), so a ship's flock root is itself, nothing is a
//! player's side, and `sameFlock(a, b)` is `a === b` (all refused at load).
//!
//! The ai2 stage (crate::systems::ai2) lifts the refusals below and adds the
//! other branches: its `decide`, `steer` and `npc_aggression_system` arms
//! are called from here, behind `Stage::has_ai2`.
//!
//! In the other stages everything else the TS AI does is refused LOUDLY: other AI types (1, 2,
//! 4), modes other than attack/patrol at genesis, standoff/out-of-ammo/
//! afterburner hulls, inertialess hulls, cloaking devices, gövt flags that
//! switch on unported branches (retreat at 25%, hypergate preference), and
//! every branch the AI 3 path could still reach but that is not ported
//! (departure when the roll comes due, a plunder boarding) panics where it
//! would act.

use crate::components::*;
use crate::data::*;
use crate::events::Damaged;
use crate::math::{turn_estimate, wrap_nearest_delta, TURN_ESTIMATE_ERROR, Angle, Position, Vec2};
use crate::systems::escorts; // escorts-track hook
use crate::systems::formation::off_formation_business;
use crate::systems::{player, reputation};
use crate::tables::GameTables;
use crate::world::{Uuid, World};
use detmath as m;
use serde_json::Value;
use std::cmp::Ordering;

/// Genesis components refused in the ai stage: the combat stage's list
/// minus NpcComponent / GovtComponent (now ported), plus every component
/// that would switch on an unported AI branch.
pub const UNSUPPORTED_GENESIS_AI: &[&str] = &[
    "ControlledBy", "Owner", "FiringGroup",
    "DisabledComponent", "FoldState", "ShipExplodingComponent",
    "CloakActiveComponent", "IsIonizedComponent", "JumpSequence",
    "DamageAttribution", "Planet",
    "ImmuneToPlayer", "StellarDefender", "Ionization", "HurtboxHullComponent",
    "Asteroid", "DecoyTargetComponent", "VulnerableToPD", "ShipExplosion",
    // NPC AI branches not in the slice
    "FormationComponent",       // fleets, formations, fleetLeaderLeaving
    "EscortCommand",            // player escorts (their brain is elsewhere)
    "EscortLanding",
    "AssistingComponent",       // hail assistance
    "SystemHoldComponent",      // held ships, rescue waits
    "MissionShipComponent",     // sworn foes, mission behaviours
    "PlayerEscort",             // a player's flock
    "SystemLegalRecords",       // players' records, local law
    "AggressionSuppressGovtsComponent",
    "ContrabandScanned",
    "AggressionComponent",
    "Boarded",                  // plunder records
    "Source",                   // a ship with a SourceComponent: a bay fighter
    "ShootAllWeaponsComponent", // the legacy marker AI
];

// npc_decision.ts tuning constants
const NPC_DECISION_INTERVAL_MS: f64 = 1000.0;
const PATROL_HALF_SIZE: f64 = 2000.0;
pub(crate) const WAYPOINT_RADIUS: f64 = 200.0;
const WARSHIP_ENGAGE_RANGE: f64 = 6000.0;
const NPC_DEPART_MIN_MS: f64 = 120_000.0;
const NPC_DEPART_MAX_MS: f64 = 300_000.0;
// npc_steering.ts
pub(crate) const ATTACK_STANDOFF: f64 = 250.0;
const ARRIVE_SLOW_RADIUS: f64 = 400.0;
const ARRIVE_GOAL_PULL_FRACTION: f64 = 0.25;
const ARRIVE_APPROACH_SPEED_FRACTION: f64 = 0.9;
// npc_fire_control.ts
pub(crate) const NPC_UNBOUNDED_FIRE_RANGE: f64 = 1200.0;
const NPC_FIXED_AIM_TOLERANCE: f64 = 0.25;
// allied_defenders.ts
const ALLIED_DEFENCE_DELAY_MS: f64 = 20_000.0;
// ionization_plugin.ts ION_TURN_STEP = FPS * PI / 180
const ION_TURN_STEP: f64 = 30.0 * m::PI / 180.0;

// ------------------------------------------------------------ load

fn flag(v: &Value) -> bool {
    v.as_bool().unwrap_or(false)
}

fn nums(v: &Value) -> Vec<f64> {
    v.as_array().map(|a| a.iter().filter_map(|x| x.as_f64()).collect()).unwrap_or_default()
}

/// Typed gövt table from the bundle's gameData.Govt (sorted by id).
pub fn load(data: &mut GameTables) -> Result<(), String> {
    let gs = data.game_data["Govt"].as_object().ok_or("ai stage: bundle gameData has no Govt")?;
    for id in crate::systems::weapons::js_keys(gs) {
        let g = &gs[id];
        let f = &g["flags"];
        data.govts.push(GovtInfo {
            id: id.clone(),
            classes: nums(&g["classes"]),
            allies: nums(&g["allies"]),
            enemies: nums(&g["enemies"]),
            max_odds: g["maxOdds"].as_f64().ok_or("Govt.maxOdds")?,
            skill_mult: g["skillMult"].as_f64().ok_or("Govt.skillMult")?,
            xenophobic: flag(&f["xenophobic"]),
            always_attacks_player: flag(&f["alwaysAttacksPlayer"]),
            plunders_before_destroying: flag(&f["plundersBeforeDestroying"]),
            // ai2 stage
            warships_retreat25: flag(&f["warshipsRetreatAt25"]),
            prefers_gates: flag(&g["flags2"]["prefersHypergates"]),
            no_gates: flag(&g["flags2"]["doesntUseHypergates"]),
            starts_disabled: flag(&f["startsDisabled"]),
            no_distress: flag(&g["flags2"]["noDistressMessages"]),
            scan_mask: m::to_int32(g["scanMask"].as_f64().unwrap_or(0.0)) as u32,
            attacks_player_if_criminal: flag(&f["attacksPlayerIfCriminal"]),
            // player track
            ignored_by_other_nosy: flag(&f["ignoredByOtherNosyGovts"]),
        });
    }
    data.build_govt_tables();
    Ok(())
}

/// Refuses the flags that switch on unported branches, for every gövt a genesis
/// entity flies for (before any entity loads).
pub(crate) fn check_govts(data: &Data, genesis: &[Value]) -> Result<(), String> {
    for ent in genesis {
        if let Some(id) = ent["components"]["GovtComponent"]["id"].as_str() {
            let gi = govt_index(data, id).ok_or_else(|| format!("unknown gövt {}", id))?;
            validate_govt(data, gi)?;
        }
    }
    Ok(())
}

fn govt_index(data: &Data, id: &str) -> Option<u16> {
    data.govts.iter().position(|g| g.id == id).map(|i| i as u16)
}

/// The govt flags whose branches are not ported, refused for a govt an NPC
/// flies for.
pub(crate) fn validate_govt(data: &Data, gi: u16) -> Result<(), String> {
    if data.stage.has_ai2() {
        return Ok(()); // all ported
    }
    let id = &data.govts[gi as usize].id;
    let g = &data.game_data["Govt"][id];
    let bad = |what: &str| Err(format!("unsupported in the ai stage: gövt {} sets {} (its AI branch is not ported)", id, what));
    if flag(&g["flags"]["warshipsRetreatAt25"]) { return bad("Flags 0x0010 warships retreat at 25%"); }
    if flag(&g["flags2"]["prefersHypergates"]) { return bad("Flags2 0x0040 prefers hypergates"); }
    if flag(&g["flags"]["startsDisabled"]) { return bad("Flags 0x0800 starts disabled"); }
    Ok(())
}

/// The NPC components of a genesis entity (NpcComponent, GovtComponent,
/// ShipPhysicsComponent, a target-uuid turnTo).
pub fn parse_genesis(comps: &Value, name: &str, c: &mut Components, parts: &mut ShipParts,
    data: &mut Data) -> Result<(), String> {
    if let Some(g) = comps.get("GovtComponent") {
        let id = g["id"].as_str().ok_or("GovtComponent.id")?;
        // (An escort's may be out of a save: a sentence for the player first, as for its oütfs.)
        let whose = if comps.get("PlayerEscort").is_some() { "An escort" } else { "A ship" };
        let gi = govt_index(data, id).ok_or_else(|| format!("{whose} belongs to a government that isn't in this game's data ({name}: unknown gövt {id})"))?;
        c.govt = Some(gi);
    }
    if let Some(t) = comps.get("MovementState").and_then(|m| m["turnTo"].as_str()) {
        let u = data.parse_uuid(t).ok_or_else(|| format!("{}: turnTo names unknown {}", name, t))?;
        c.movement.as_mut().ok_or("MovementState")?.set_turn_to_target(u);
    }
    let Some(n) = comps.get("NpcComponent") else { return Ok(()) };
    let o = n.as_object().ok_or("NpcComponent")?;
    for k in o.keys() {
        match k.as_str() {
            "aiType" | "mode" | "waypoint" | "nextDecision" | "departAt" | "aggressor"
            | "aggressorSince" => {}
            "departHeading" if data.stage.has_travel() => {} // travel-track hook
            // Parsed by crate::systems::ai2::finish_load.
            other if data.stage.has_ai2() && crate::systems::ai2::EXTRA_NPC_KEYS.contains(&other) => {}
            other => return Err(format!("unsupported in the ai stage: {} has NpcState.{} at genesis \
                (its AI branch is not ported)", name, other)),
        }
    }
    let ai_type = ai_type_of(&n["aiType"], &format!("{}: NpcComponent.aiType", name))?;
    let mode = match n["mode"].as_str() {
        None => None,
        Some("attack") => Some(NpcMode::Attack),
        Some("patrol") => Some(NpcMode::Patrol),
        Some("depart") if data.stage.has_travel() => Some(NpcMode::Depart), // travel-track hook
        Some("travel") if data.stage.has_ai2() => Some(NpcMode::Travel),
        Some("dwell") if data.stage.has_ai2() => Some(NpcMode::Dwell),
        Some("flee") if data.stage.has_ai2() => Some(NpcMode::Flee),
        Some("board") if data.stage.has_ai2() => Some(NpcMode::Board),
        Some("scan") if data.stage.has_ai2() => Some(NpcMode::Scan),
        Some("gate") if data.stage.has_ai2() => Some(NpcMode::Gate),
        Some("mine") if data.stage.has_ai2() => Some(NpcMode::Mine),
        Some("scoop") if data.stage.has_ai2() => Some(NpcMode::Scoop),
        Some(other) => return Err(format!("unsupported in the ai stage: {} in NPC mode {:?}", name, other)),
    };
    let waypoint = match &n["waypoint"] {
        Value::Null => None,
        v => Some([v[0].as_f64().ok_or("waypoint")?, v[1].as_f64().ok_or("waypoint")?]),
    };
    let uuid = |k: &str| -> Result<Option<Uuid>, String> {
        match &n[k] {
            Value::Null => Ok(None),
            Value::String(s) => data.parse_uuid(s).map(Some)
                .ok_or_else(|| format!("{}: NpcState.{} names unknown {}", name, k, s)),
            other => Err(format!("{}: NpcState.{} {}", name, k, other)),
        }
    };
    let aggressor = uuid("aggressor")?;
    parts.npc = Some(Npc {
        ai_type,
        mode,
        waypoint,
        next_decision: n["nextDecision"].as_f64(),
        depart_at: n["departAt"].as_f64(),
        depart_heading: n["departHeading"].as_f64(),
        aggressor,
        aggressor_since: n["aggressorSince"].as_f64(),
    });
    let inertialess = match comps.get("ShipPhysicsComponent") {
        None if !data.stage.has_ai2() => return Err(format!("{}: an NPC without ShipPhysicsComponent", name)),
        sp => sp.is_some_and(|sp| flag(&sp["inertialess"])),
    };
    check_ported(data, name, ai_type, &comps.get("ShipData").unwrap_or(&Value::Null)["aiFlags"], inertialess, flag(&comps["CloakComponent"]["canCloak"]))
}

/// An AI type as the files hold it: a whole number of 16 bits. (TS takes any other as well. None can come out of a file.)
pub(crate) fn whole_ai_type(x: f64) -> Option<i16> {
    let n = x as i16;
    (f64::from(n).to_bits() == x.to_bits()).then_some(n)
}

pub(crate) fn ai_type_of(v: &Value, what: &str) -> Result<i16, String> {
    v.as_f64().and_then(whole_ai_type).ok_or_else(|| format!("unsupported: {} {}: no whole number of 16 bits", what, v))
}

/// Refuses an NPC that the stage's AI cannot fly.
pub(crate) fn check_ported(data: &Data, name: &str, ai_type: i16, ai_flags: &Value, inertialess: bool, can_cloak: bool) -> Result<(), String> {
    if ai_type != 3 && !data.stage.has_ai2() {
        return Err(format!("unsupported in the {} stage: {} has AI type {} (before the ai2 stage only AI 3, the warship)", data.stage.name(), name, ai_type));
    }
    // ai2 stage: all ported.
    if !data.stage.has_ai2() {
        if inertialess {
            return Err(format!("unsupported in the ai stage: {} is inertialess (inertialess steering is not \
                ported)", name));
        }
        for k in ["swarms", "prefersStandoff", "runsAwayWhenOutOfAmmo", "alwaysHasAfterburner",
            "afterburnerAtAdvancedRating", "destroysAsteroids", "scoopsAsteroidDebris",
            "shuttlesBetweenStellars"] {
            if flag(&ai_flags[k]) {
                return Err(format!("unsupported in the ai stage: {} hull AI flag {} (not ported)", name, k));
            }
        }
    }
    // combat2: cloaks are ported (crate::systems::cloak; AI cloak flags
    // refused in systems::combat2).
    if can_cloak && !data.stage.has_combat2() {
        return Err(format!("unsupported in the ai stage: {} carries a cloaking device (NPC cloaking is not \
            ported)", name));
    }
    Ok(())
}

/// Load-time checks across the genesis world (every ship has a TargetComponent).
pub fn check_genesis(world: &World, data: &Data) -> Result<(), String> {
    for e in &world.entities {
        if e.c.ship.is_some() && e.c.target.is_none() {
            return Err(format!("{}: a ship without TargetComponent", data.format_uuid(e.uuid)));
        }
    }
    Ok(())
}

/// ShipData.strength / untargetable per shïp index (`finish_load` builds the
/// table once every genesis ship is loaded).
fn ship_ai(data: &Data, ship: u32) -> ShipAiInfo {
    data.ship_ai[ship as usize]
}

// ------------------------------------------------------------ helpers

/// `new Position(p.x * s, p.y * s)`: a Position's `scale` (its factory).
#[inline]
pub(crate) fn pos_scale(p: Position, s: f64) -> Position {
    Position::new(p.v.x * s, p.v.y * s)
}

/// A Position's `normalize(len)` (throws on zero, like Vec2::normalize).
#[inline]
pub(crate) fn pos_normalize(p: Position, len: f64) -> Position {
    let l = p.v.length();
    if l == 0.0 {
        crate::fault::divide_by_zero();
        return p;
    }
    pos_scale(p, len / l)
}

/// govt_disposition.ts `govtDisposition`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Disposition { Ally, Neutral, Enemy }

fn intersects(a: &[f64], b: &[f64]) -> bool {
    a.iter().any(|x| b.contains(x))
}

pub(crate) fn govt_disposition(me: Option<&GovtInfo>, other: Option<&GovtInfo>) -> Disposition {
    let Some(s) = me else { return Disposition::Neutral };
    if let Some(o) = other {
        if o.id == s.id {
            return Disposition::Ally;
        }
        if intersects(&s.allies, &o.classes) {
            return Disposition::Ally;
        }
        if intersects(&s.enemies, &o.classes) {
            return Disposition::Enemy;
        }
    }
    if s.xenophobic {
        return Disposition::Enemy;
    }
    if other.is_none() && s.always_attacks_player {
        return Disposition::Enemy;
    }
    Disposition::Neutral
}

/// local_law.ts `alliedEitherWay`.
pub(crate) fn allied_either_way(a: &GovtInfo, b: &GovtInfo) -> bool {
    a.id == b.id || intersects(&a.allies, &b.classes) || intersects(&b.allies, &a.classes)
}

/// npc_decision.ts `shieldFraction`.
pub(crate) fn shield_fraction(shield: Option<&Stat>) -> f64 {
    match shield {
        Some(s) if s.max > 0.0 => m::js_max(0.0, s.current / s.max),
        _ => 1.0,
    }
}

/// govt_disposition.ts `effectiveStrength`.
pub(crate) fn effective_strength(strength: f64, shield_fraction: f64) -> f64 {
    let clamped = m::js_max(0.0, m::js_min(1.0, shield_fraction));
    strength * (0.3 + 0.7 * clamped)
}

/// govt_disposition.ts `oddsFavorable`.
pub(crate) fn odds_favorable(max_odds: f64, own: f64, enemy: f64) -> bool {
    if own <= 0.0 {
        return false;
    }
    enemy / own * 100.0 <= max_odds
}

/// weapon_range.ts `weaponStateHasRounds`: by the list in its state, which may be of oütfs that it no longer has, or lack one that it has.
pub(crate) fn has_rounds(data: &Data, s: &WeaponSlot, outfits: Option<&[(u16, f64)]>) -> bool {
    let Some(ammo) = &data.weapon_state_statics[s.statics].ammo else { return true };
    let Some(o) = outfits else { return false };
    ammo.iter().any(|id| o.iter().find(|s| s.0 == *id).is_some_and(|s| s.1 > 0.0))
}

/// on_sight.ts `isArmed`.
pub(crate) fn is_armed(data: &Data, p: &ShipParts, spill: &crate::spill::Spill) -> bool {
    let Some(ws) = p.state_in(spill) else { return true };
    for s in ws {
        let r = data.reach_of(s);
        if s.count <= 0.0 || r.reach.is_none() {
            continue;
        }
        if !has_rounds(data, s, p.outfits_in(spill)) {
            continue;
        }
        return true;
    }
    false
}

/// npc_targeting.ts `chooseNearest`: nearest; exact ties go to the
/// smaller uuid STRING.
pub(crate) fn choose_nearest(data: &Data, candidates: &[(Uuid, f64)]) -> Option<Uuid> {
    let mut best: Option<Uuid> = None;
    let mut best_d = f64::INFINITY;
    for &(u, d2) in candidates {
        if d2 < best_d || (d2 == best_d && best.is_some_and(|b| data.uuid_cmp(u, b) == Ordering::Less)) {
            best = Some(u);
            best_d = d2;
        }
    }
    best
}

/// npc_targeting.ts `playerFirst`: only the pilots it takes on, if it does
/// any. `foes`: the ships `isPlayerFoe` holds for.
pub(crate) fn player_first(candidates: &mut Vec<(Uuid, f64)>, foes: &[Uuid], takes_on: impl Fn(Uuid) -> bool) {
    let first = |u: Uuid| foes.contains(&u) && takes_on(u);
    if !foes.is_empty() && candidates.iter().any(|c| first(c.0)) {
        candidates.retain(|c| first(c.0));
    }
}

pub(crate) fn random_between(w: &mut World, min: f64, max: f64) -> f64 {
    min + w.rng.next() * (max - min)
}

/// A patrol waypoint: two draws.
pub(crate) fn random_waypoint(w: &mut World) -> [f64; 2] {
    let a = random_between(w, -PATROL_HALF_SIZE, PATROL_HALF_SIZE);
    let b = random_between(w, -PATROL_HALF_SIZE, PATROL_HALF_SIZE);
    [a, b]
}

/// npc_plunder.ts `npcPlunderEligible` / `npcPlunderFinishesHulk` for a
/// hulk nobody flies and no mission owns (the only hulks the slice has), by
/// a plunderer (`npcPlundersHulks` true). `spent`: plunderSpent (ai2 stage).
/// `controlled`: a player flies it (player track).
fn plunder_eligible(victim_ai: Option<i16>, disposition: Disposition, spent: bool, controlled: bool) -> bool {
    !spent && disposition != Disposition::Ally && (controlled || victim_ai.is_some_and(|a| a == 1 || a == 2))
}

fn plunder_finishes(armed: bool, victim_ai: Option<i16>, disposition: Disposition, spent: bool, controlled: bool) -> bool {
    if !armed || disposition == Disposition::Ally {
        return false;
    }
    if controlled { // player track
        return spent;
    }
    if !spent && victim_ai.is_some_and(|a| a == 1 || a == 2) {
        return false;
    }
    victim_ai.is_none_or(|a| (1..=4).contains(&a))
}

#[inline]
pub(crate) fn npc_of<'a>(w: &'a World, c: &Components) -> Option<&'a Npc> {
    w.parts(c).and_then(|p| p.npc.as_ref())
}

#[inline]
pub(crate) fn set_npc(w: &mut World, i: usize, npc: Npc) {
    let s = w.entities[i].c.parts.expect("NPC parts");
    w.ship_parts.get_mut(s).npc = Some(npc);
}

// ------------------------------------------------------------ NpcDecisionSystem

/// NpcDecisionSystem, NpcSteeringSystem and NpcFireControlSystem, adjacent
/// in every AI stage's order, in ONE pass over the ships. Exact: a ship's
/// steering and fire control write only that ship's MovementState (never its
/// position), JumpComponent and WeaponsState, none of which a later ship's
/// decision, steering or fire control reads of another ship; a decision
/// writes its own NpcComponent and TargetComponent, which nobody else's
/// reads either; and only decisions draw from the RNG, in the same order.
///
/// The ai2 stage's scenes where that does not hold run the systems one
/// after the other instead (`Ai2Data::split`, crate::systems::ai2::npc_passes).
/// Thread-local scratch for `npc::decide` (reused across ticks by `npc_block`
/// and `ai2::npc_passes`; never world state).
pub(crate) fn with_decide_scratch<R>(f: impl FnOnce(&mut DecideScratch) -> R) -> R {
    thread_local! {
        static SCRATCH: std::cell::RefCell<DecideScratch> = std::cell::RefCell::new(DecideScratch::default());
    }
    SCRATCH.with(|s| f(&mut s.borrow_mut()))
}

pub fn npc_block(w: &mut World, data: &Data) {
    with_decide_scratch(|sc| {
        for k in 0..w.kinds.ships.len() {
            let i = w.kinds.ships[k] as usize;
            let Some(slot) = npc_slot(w, i) else { continue };
            decide_if_due(w, data, i, slot, sc);
            let to_target = steer(w, data, i, slot);
            fire_control(w, data, i, slot, to_target);
        }
    });
}

/// `npc_row` of a ship that is not under an escort command: all three
/// systems return at once for one that is.
#[inline(always)]
pub(crate) fn npc_slot(w: &World, i: usize) -> Option<crate::groups::Slot> {
    let slot = npc_row(w, i)?;
    if escorts::commanded(w, &w.entities[i].c) { None } else { Some(slot) } // escorts-track hook
}

/// The parts slot of ship `i` if it is an NPC: the NPC systems take
/// NpcComponent, MovementState and TargetComponent.
#[inline(always)]
pub(crate) fn npc_row(w: &World, i: usize) -> Option<crate::groups::Slot> {
    let c = &w.entities[i].c;
    let slot = c.parts?;
    w.ship_parts.get(slot).npc.as_ref()?;
    if c.movement.is_none() || c.target.is_none() { None } else { Some(slot) }
}

/// What a decision gathers (scratch, reused).
#[derive(Default)]
pub(crate) struct DecideScratch {
    hostiles: Vec<(Uuid, f64)>,
    /// ai2 stage: `plunderable`, `buzzOthers`.
    plunderable: Vec<(Uuid, f64)>,
    buzz: Vec<(Uuid, f64)>,
    /// missions track: `scanCandidates`, and the ships `isPlayerFoe` holds for.
    pilots: Vec<(Uuid, f64)>,
    foes: Vec<Uuid>,
}

/// NpcDecisionSystem on ship `i`, when due (`decide`'s own test, before
/// anything is copied; a rescue hold comes before it, ai2 stage).
#[inline(always)]
pub(crate) fn decide_if_due(w: &mut World, data: &Data, i: usize, slot: crate::groups::Slot, sc: &mut DecideScratch) {
    let npc = w.ship_parts.get(slot).npc.as_ref().expect("an NPC");
    if !(npc.next_decision.unwrap_or(0.0) > w.time.time) {
        let npc = *npc;
        if data.stage.has_encounters() {
            decide_with_extra(w, data, i, npc, sc);
        } else {
            decide(w, data, i, npc, sc, &mut { <crate::groups::NpcExtra as crate::groups::Group>::EMPTY });
        }
    } else if data.stage.has_encounters() && npc.mode.is_some() && npc.mode != Some(NpcMode::Depart) {
        let c = &w.entities[i].c;
        if c.npc_extra.is_some() && !crate::systems::travel::jumping(w, c) {
            rescue_wait(w, i, *npc);
        }
    }
}

/// `if (waitingForRescue(entity)) npc.mode = undefined` (encounters and
/// ai2 stages).
#[inline(never)]
fn rescue_wait(w: &mut World, i: usize, mut npc: Npc) -> bool {
    use crate::systems::ai2;
    let c = &w.entities[i].c;
    let x = ai2::extra(w, c);
    if x.is_some_and(|x| x.assisting.is_some()) || !ai2::waiting_for_rescue(c, x) {
        return false;
    }
    npc.mode = None;
    set_npc(w, i, npc);
    true
}

/// `decide` with the ship's NpcExtra (encounters and ai2 stages).
#[inline(never)]
fn decide_with_extra(w: &mut World, data: &Data, i: usize, npc: Npc, sc: &mut DecideScratch) {
    use crate::systems::ai2;
    let c = &w.entities[i].c;
    let x0 = ai2::extra_copy(w, c);
    // NpcDecisionSystem's bails, in its order.
    if x0.assisting.is_some() || crate::systems::travel::decision_bails(w, c, &npc) || rescue_wait(w, i, npc) {
        return;
    }
    let mut x = x0;
    decide(w, data, i, npc, sc, &mut x);
    if x != x0 {
        ai2::save_extra(w, i, &x);
    }
}

/// TS `NpcDecisionSystem` (args NpcComponent, MovementState, TargetComponent,
/// ShipData required) on ship `i`. `x`: its rarer NpcState keys and hold
/// (ai2 stage; the caller writes them back).
fn decide(w: &mut World, data: &Data, i: usize, mut npc: Npc, sc: &mut DecideScratch,
    x: &mut crate::groups::NpcExtra) {
    let ai2 = data.stage.has_ai2();
    let hostiles = &mut sc.hostiles;
    let now = w.time.time;
    let e = &w.entities[i];
    let uuid = e.uuid;
    let govt = e.c.govt.map(|g| &data.govts[g as usize]);
    // mode 'depart' never exists (deciding it panics); no JumpComponent,
    // escort command, assistance or rescue hold (refused at load).
    if crate::systems::travel::decision_bails(w, &e.c, &npc) { // travel-track hook
        return;
    }
    if npc.next_decision.unwrap_or(0.0) > now {
        return;
    }
    let skill_mult = m::js_max(1.0, govt.map_or(100.0, |g| g.skill_mult));
    npc.next_decision = Some(now + NPC_DECISION_INTERVAL_MS * 100.0 / skill_mult);
    // A stellar's defence ship has a brain of its own, ahead of the
    // departure roll: it draws nothing.
    if data.stage.has_encounters() {
        if let Some(d) = w.group::<crate::groups::TravelState>(&w.entities[i].c).and_then(|t| t.stellar_defender) {
            crate::systems::ai2::decide::defender(w, data, i, &mut npc, x, d);
            set_npc(w, i, npc);
            return;
        }
    }
    // The departure roll: one draw.
    if npc.depart_at.is_none() {
        npc.depart_at = Some(if x.passing_through == Some(true) {
            crate::systems::ai2::decide::pass_through_departure(w)
        } else {
            now + random_between(w, NPC_DEPART_MIN_MS, NPC_DEPART_MAX_MS)
        });
    }
    if let (None, Some(way)) = (x.system_hold, escorts::fleet_leader_leaving(w, &w.entities[i].c)) { // escorts-track hook
        npc.mode = Some(match way {
            escorts::Leaving::Gate(gate) => {
                x.destination = Some(gate);
                NpcMode::Gate
            }
            escorts::Leaving::Jump => NpcMode::Depart,
        });
        w.entities[i].c.target = Some(None);
        set_npc(w, i, npc);
        return;
    }
    // Forget aggressors that no longer exist.
    if let Some(a) = npc.aggressor {
        if w.index_of(a).is_none() {
            npc.aggressor = None;
        }
    }
    // ---- player-escorts track: `protectee`, whose flock this ship is in,
    // and whether a ship is on that side.
    let protectee = player::flock_player(w, uuid);
    let own_side = |w: &World, o: Uuid| protectee.is_some_and(|p| o == p || crate::systems::point_defense::is_in_flock(w, o, p));
    if npc.aggressor.is_some_and(|a| own_side(w, a)) {
        npc.aggressor = None;
    }
    let pilots = !w.pilots.is_empty(); // missions-track hook
    let e = &w.entities[i];
    let movement = e.c.movement.unwrap();
    let position = Position::new(movement.position.x(), movement.position.y());
    let ship = e.c.ship.expect("an NPC is a ship");
    let my_strength = effective_strength(ship_ai(data, ship).strength, shield_fraction(e.c.shield.as_ref()));
    let armed = is_armed(data, w.parts(&e.c).expect("NPC parts"), w.spill());
    hostiles.clear();
    let plunders = govt.is_some_and(|g| g.plunders_before_destroying);
    // npcPlundersHulks: an AI 3 only.
    let plunders = plunders && npc.ai_type == 3;
    // huntsDisabledShips / huntsOnSight: an armed AI 3 or 4.
    let hunts_hulks = armed && matches!(npc.ai_type, 3 | 4);
    let scans = ai2 && npc.ai_type == 4 && crate::systems::ai2::scan::scans_here(data, govt);
    sc.plunderable.clear();
    sc.buzz.clear();
    sc.pilots.clear();
    sc.foes.clear();
    let mut aggressor_entry: Option<(Uuid, f64)> = None;
    // ---- player track: the player it let go is nobody to it.
    if x.pacified_from.is_some() && npc.aggressor == x.pacified_from {
        npc.aggressor = None;
    }
    let sworn = crate::systems::missions::sworn_foe(w, &w.entities[i].c); // missions-track hook
    let mut sworn_entry: Option<(Uuid, f64)> = None;
    let my_govt = e.c.govt;
    for &oi in &w.kinds.ships {
        let o = &w.entities[oi as usize];
        let oc = &o.c;
        // NpcTargetsQuery: UUID, MovementState, Ship, ShipData.
        let (Some(oship), Some(om)) = (oc.ship, oc.movement.as_ref()) else { continue };
        // Every test here is a pure read, so the one that turns most ships
        // down comes first: neither hunted for its gövt (the last test
        // below) nor the aggressor nor a hulk plundering would look at.
        // ---- missions track: a pilot by its standing, and who attacks the
        // player this ship protects.
        let pilot = if pilots { reputation::pilot_of(w, o.uuid, oc) } else { None };
        let records = pilot.is_some_and(|p| p.records.is_some());
        let disp_my_o = data.govt_disp(my_govt, oc.govt);
        let seen = match pilot {
            None => disp_my_o,
            Some(_) => reputation::disposition_to(w, data, my_govt, o.uuid, oc),
        };
        let hunted = hunts_hulks && (seen == Disposition::Enemy
            || (!records && oc.govt.is_some_and(|g| data.govts[g as usize].xenophobic)
                && data.govt_disp(oc.govt, my_govt) == Disposition::Enemy
                && disp_my_o != Disposition::Ally)
            || (protectee.is_some_and(|p| crate::systems::player_escorts::attacks_player(w, o.uuid, oc, p)) // player-escorts-track hook
                && disp_my_o != Disposition::Ally));
        if !hunted && Some(o.uuid) != npc.aggressor && Some(o.uuid) != sworn && !(plunders && oc.disabled.is_some()) && !scans {
            continue;
        }
        // isTargetable(cloak): cloaks are active in the combat2 stage only.
        if o.uuid == uuid || oc.exploding.is_some() || ship_ai(data, oship).untargetable
            || !crate::systems::cloak::is_targetable(w.group::<crate::groups::ShipStatus>(oc)
                .and_then(|s| s.cloak_active.as_ref()), None) {
            continue;
        }
        if Some(o.uuid) == x.pacified_from || own_side(w, o.uuid) { // player track, player-escorts-track hook
            continue;
        }
        let d2 = om.position.subtract(position.v).v.length_squared();
        if scans && !records && disp_my_o != Disposition::Ally {
            sc.buzz.push((o.uuid, d2));
        }
        if oc.disabled.is_some() {
            // (a mission's hulk is nobody's plunder. missions-track hook)
            if plunders && crate::systems::missions::mission_ship(w, oc).is_none() {
                let disposition = seen;
                let victim_ai = npc_of(w, oc).map(|n| n.ai_type);
                let spent = ai2 && crate::systems::ai2::extra(w, oc).and_then(|x| x.boarded)
                    .is_some_and(|b| b.plundered == Some(true));
                // A player's escort is never boarded, only finished.
                let spent = spent || crate::systems::player_escorts::marker_of(w, oc).is_some(); // player-escorts-track hook
                if plunder_eligible(victim_ai, disposition, spent, oc.player.is_some()) { // player-track hook
                    if ai2 {
                        const SEEK: f64 = crate::systems::ai2::plunder::NPC_PLUNDER_SEEK_RANGE;
                        if d2 <= SEEK * SEEK {
                            sc.plunderable.push((o.uuid, d2));
                        }
                        continue;
                    }
                    crate::fault::note(|| format!("unsupported in the ai stage: a plunder boarding (NPC hulk of AI type \
                        {:?})", victim_ai));
                    continue;
                }
                if plunder_finishes(armed, victim_ai, disposition, spent, oc.player.is_some()) { // player-track hook
                    hostiles.push((o.uuid, d2));
                    if records { // a pilot adrift goes first too
                        sc.foes.push(o.uuid);
                    }
                    continue;
                }
                if !hunts_hulks || records {
                    continue;
                }
            } else if !hunts_hulks {
                continue;
            }
        }
        if records {
            if scans && oc.disabled.is_none() {
                sc.pilots.push((o.uuid, d2));
            }
            if hunted || (oc.disabled.is_none() && Some(o.uuid) == sworn) {
                sc.foes.push(o.uuid);
            }
        }
        if oc.disabled.is_none() && Some(o.uuid) == npc.aggressor {
            aggressor_entry = Some((o.uuid, d2));
        }
        if oc.disabled.is_none() && Some(o.uuid) == sworn {
            sworn_entry = Some((o.uuid, d2));
        }
        // attacksOnSight (no legal records, no rank, no contraband) || the
        // reference-A1 xenophobe clause; huntsOnSight(3, armed) = armed.
        if hunted {
            hostiles.push((o.uuid, d2));
        }
    }
    if ai2 {
        let e = &w.entities[i];
        if ship_ai(data, ship).runs_out_of_ammo && npc.mode != Some(NpcMode::Flee) && protectee.is_none() // player-escorts-track hook
            && x.system_hold.is_none_or(|h| h == crate::systems::ai2::HoldReason::MissionGoal)
            && sworn.is_none() // missions-track hook
            && crate::systems::ai2::decide::out_of_ammo(data, w.parts(&e.c).expect("NPC parts"), w.spill()) {
            x.system_hold = None;
            npc.mode = Some(NpcMode::Depart);
            w.entities[i].c.target = Some(None);
            x.mine_target = None;
            x.scan_target = None;
            x.scan_sat_on = None;
            x.board_target = None;
            x.board_until = None;
            set_npc(w, i, npc);
            return;
        }
        if npc.ai_type != 3 {
            use crate::systems::ai2::decide as d;
            let judged = |(u, d2): (Uuid, f64)| {
                let o = &w.get(u).expect("the scan's row").c;
                (u, d2, effective_strength(ship_ai(data, o.ship.unwrap()).strength, shield_fraction(o.shield.as_ref())))
            };
            let found = d::Found { aggressor: aggressor_entry.map(judged), sworn: sworn_entry.map(judged), armed,
                my_strength };
            match npc.ai_type {
                4 => d::interceptor(w, data, i, &mut npc, x, &found, hostiles, &sc.buzz, &sc.pilots, &sc.foes, scans),
                1 | 2 => d::trader(w, data, i, &mut npc, x, &found),
                _ => {} // (No `default` in either switch: it goes on with what it was at.)
            }
            set_npc(w, i, npc);
            return;
        }
    }
    // Retaliation, armed: the aggressor, then a sworn foe that is another.
    let mut retaliation: [Option<(Uuid, f64)>; 2] = [None, None];
    if armed {
        retaliation = [aggressor_entry, sworn_entry.filter(|s| aggressor_entry.is_none_or(|a| a.0 != s.0))];
    }
    let max_odds = govt.map_or(100.0, |g| g.max_odds);
    let favorable_against = |w: &World, other: Uuid| -> bool {
        // ships.find(...): the query rows, every ship. Live uuids are
        // unique (a tombstone has no components), so the first row with
        // that uuid is the live entity's, if it is a row.
        let strength = w.get(other)
            .filter(|o| o.c.ship.is_some() && o.c.movement.is_some())
            .map_or(0.0, |o| effective_strength(ship_ai(data, o.c.ship.unwrap()).strength,
                shield_fraction(o.c.shield.as_ref())));
        odds_favorable(max_odds, my_strength, strength)
    };
    let is_retaliation = |u: Option<Uuid>| retaliation.iter().flatten().any(|r| Some(r.0) == u);
    // case 3: engageable = hostiles within range, then retaliation.
    let range2 = WARSHIP_ENGAGE_RANGE * WARSHIP_ENGAGE_RANGE;
    hostiles.retain(|&(_, d2)| d2 <= range2);
    hostiles.extend(retaliation.iter().flatten());
    player_first(hostiles, &sc.foes, |u| is_retaliation(Some(u)) || favorable_against(w, u));
    let mut chosen = choose_nearest(data, hostiles);
    let mut favorable = chosen.is_some_and(|c| favorable_against(w, c));
    if !favorable && retaliation != [None, None] && !is_retaliation(chosen) {
        hostiles.clear();
        hostiles.extend(retaliation.iter().flatten());
        player_first(hostiles, &sc.foes, |_| true);
        chosen = choose_nearest(data, hostiles);
        favorable = chosen.is_some_and(|c| favorable_against(w, c));
    }
    let retaliating = chosen.is_some() && is_retaliation(chosen);
    if ai2 && govt.is_some_and(|g| g.warships_retreat25) {
        use crate::systems::ai2::retreat::{warship_retreat, Retreat};
        let shield = w.entities[i].c.shield;
        match warship_retreat(&npc, x, shield.as_ref(), now, chosen.is_some(), favorable, &mut w.rng,
            x.system_hold.is_none()) {
            Some(Retreat::Jump) => {
                npc.mode = Some(NpcMode::Flee);
                w.entities[i].c.target = Some(None);
                set_npc(w, i, npc);
                return;
            }
            Some(Retreat::Standoff) => {
                engage(w, data, i, &mut npc, chosen.expect("a stand-off has a threat"));
                set_npc(w, i, npc);
                return;
            }
            None => {}
        }
    }
    if let Some(ch) = chosen {
        if favorable || retaliating {
            engage(w, data, i, &mut npc, ch);
            set_npc(w, i, npc);
            return;
        }
    }
    if npc.mode == Some(NpcMode::Attack) || npc.mode == Some(NpcMode::Flee) {
        npc.mode = None;
        w.entities[i].c.target = Some(None);
    }
    // Plunder run, holds and hypergates: the ai2 stage only (refused in the
    // others, where a boarding panics above).
    let in_live_fleet = escorts::in_live_fleet(w, &w.entities[i].c); // escorts-track hook
    if ai2 {
        if crate::systems::ai2::decide::plunder_run(data, &mut npc, x, &sc.plunderable) {
            set_npc(w, i, npc);
            return;
        }
        if x.system_hold.is_none() && !in_live_fleet {
            if let Some(gate) = crate::systems::ai2::decide::warship_gate(w, data, govt, position) {
                npc.mode = Some(NpcMode::Gate);
                x.destination = Some(gate);
                set_npc(w, i, npc);
                return;
            }
        }
    }
    let held = x.system_hold.is_some() || in_live_fleet;
    if !held && now >= npc.depart_at.unwrap() && data.stage.has_travel() { // travel-track hook
        npc.mode = Some(NpcMode::Depart);
        set_npc(w, i, npc);
        return;
    }
    if !held && now >= npc.depart_at.unwrap() {
        crate::fault::note(|| format!("unsupported in the ai stage: {} decided to depart (time {} >= departAt {}): \
            the departure jump is the travel stage's", data.format_uuid(uuid), now, npc.depart_at.unwrap()));
        return;
    }
    if npc.mode.is_none() || npc.mode == Some(NpcMode::Patrol) {
        if escorts::in_formation(w, &w.entities[i].c) { // escorts-track hook
            npc.mode = Some(NpcMode::Patrol);
            npc.waypoint = None;
            set_npc(w, i, npc);
            return;
        }
        let [x, y] = npc.waypoint.unwrap_or([0.0, 0.0]);
        let reached = npc.waypoint.is_none()
            || Vec2::new(wrap_nearest_delta(x - position.x()), wrap_nearest_delta(y - position.y()))
                .length_squared() < WAYPOINT_RADIUS * WAYPOINT_RADIUS;
        if reached {
            npc.waypoint = Some(random_waypoint(w));
        }
        npc.mode = Some(NpcMode::Patrol);
    }
    set_npc(w, i, npc);
}

/// npc_decision.ts `engage`: every way into mode 'attack'. Its
/// NpcAttackStartEvent (a new attack) has one handler,
/// ReinforcementAttackCallSystem, so it is queued only where a reinforcement
/// fleet is staged.
pub(crate) fn engage(w: &mut World, data: &Data, i: usize, npc: &mut Npc, chosen: Uuid) {
    if data.encounters.reinforcements.is_some()
        && (npc.mode != Some(NpcMode::Attack) || w.entities[i].c.target != Some(Some(chosen))) {
        let attacker = w.entities[i].uuid;
        w.events.push(crate::events::Event::NpcAttackStart { attacker, target: chosen });
    }
    npc.mode = Some(NpcMode::Attack);
    w.entities[i].c.target = Some(Some(chosen));
}

// ------------------------------------------------------------ NpcAggressionSystem

pub(crate) use crate::systems::point_defense::{flock_root, flock_root_and_player_of, flock_root_of, is_in_flock};

/// What the aggression system reads of the damaging entity.
#[derive(Clone, Copy)]
pub(crate) struct Damager {
    source: Option<Uuid>,
    firing_group: Option<Uuid>,
    owner: Option<Uuid>,
    target: Option<Option<Uuid>>,
}

impl Damager {
    #[inline(always)]
    pub(crate) fn of(c: &Components) -> Damager {
        Damager { source: c.source, firing_group: c.firing_group, owner: c.owner, target: c.target }
    }
}

/// npc_targeting.ts `firingShip`.
fn firing_ship(w: &World, damager: &Damager) -> Option<Uuid> {
    let mut source = damager.source;
    for _ in 0..8 {
        let s = source?;
        let e = w.get(s)?;
        let next = e.c.source;
        if e.c.ship.is_some() || next.is_none() {
            return Some(s);
        }
        source = next;
    }
    None
}

/// npc_targeting.ts `responsibleShip`.
pub(crate) fn responsible_ship(w: &World, damager: &Damager) -> Option<Uuid> {
    let active = |u: Option<Uuid>| u.and_then(|u| w.get(u)).is_some_and(|e| e.c.disabled.is_none());
    let group = damager.firing_group;
    let owner = damager.owner;
    let root = if active(group) {
        group
    } else if owner != group && active(owner) {
        owner
    } else {
        None
    };
    match root {
        None => firing_ship(w, damager),
        Some(r) if player::is_player_side(w, r) => // player track
            player::player_side_aggressor(w, firing_ship(w, damager)).or(Some(r)), // player-track hook
        Some(r) => Some(r),
    }
}

/// npc_targeting.ts `aimedAt`, with `responsible`'s components already fetched.
fn aimed_at(w: &World, victim: Uuid, damager: &Damager, responsible_c: Option<&Components>) -> bool {
    let targets = |c: Option<&Components>| c.is_some_and(|c| c.target == Some(Some(victim)));
    if damager.target == Some(Some(victim)) || targets(responsible_c) {
        return true;
    }
    firing_ship(w, damager).is_some_and(|f| targets(w.get(f).map(|e| &e.c)))
}

/// npc_targeting.ts `provoke` of an NPC that let nobody go (`provoke_ship`).
pub(crate) fn provoke(npc: &mut Npc, source: Uuid, now: f64) {
    if npc.aggressor == Some(source) && npc.aggressor_since.is_some() {
        return; // alreadyProvoked
    }
    if npc.aggressor != Some(source) || npc.aggressor_since.is_none() {
        npc.aggressor_since = Some(now);
    }
    npc.aggressor = Some(source);
}

/// npc_targeting.ts `provoke` on the NPC `i`. `pacified`: whether any NPC may
/// have let someone go (`HitFacts::pacified`).
#[inline]
pub(crate) fn provoke_ship(w: &mut World, i: usize, source: Uuid, now: f64, pacified: bool) {
    if pacified { // player track
        return player::aggression::provoke_at(w, i, source, now); // player-track hook
    }
    let slot = w.entities[i].c.parts.expect("NPC parts");
    provoke(w.ship_parts.get_mut(slot).npc.as_mut().expect("an NPC"), source, now);
}

/// TS `NpcAggressionSystem` (DamagedEvent handler; NpcComponent on the
/// target). Emitted-now from DamageSystem's callers, after DamageSystem and
/// KnockbackSystem. `source`: the damager's `responsible_ship`.
pub fn npc_aggression_system(w: &mut World, data: &Data, target: Uuid, ev: Damaged, source: Option<Uuid>) {
    let Some(ti) = w.index_of(target) else { return };
    let di = w.index_of(ev.damager);
    npc_aggression_at(w, data, target, ti, ev, di, source);
}

#[allow(clippy::too_many_arguments)]
pub fn npc_aggression_at(w: &mut World, data: &Data, target: Uuid, ti: usize, ev: Damaged, di: Option<usize>, source: Option<Uuid>) {
    let Some(npc_ai_type) = npc_of(w, &w.entities[ti].c).map(|n| n.ai_type) else { return };
    let now = w.time.time;
    let Some(di) = di else { return };
    let weapon = Damager::of(&w.entities[di].c);
    let Some(source) = source else { return };
    if source == target {
        return;
    }
    let source_i = w.index_of(source);
    let source_root = match source_i {
        Some(si) => flock_root_of(w, source, &w.entities[si].c),
        None => Some(source),
    };
    if source_root.is_some() && source_root == flock_root_of(w, target, &w.entities[ti].c) {
        return;
    }
    let victim_gi = w.entities[ti].c.govt;
    let govt = victim_gi.map(|g| &data.govts[g as usize]);
    if data.stage.has_ai2() && npc_ai_type == 3 && govt.is_some_and(|g| g.warships_retreat25) {
        let e = &w.entities[ti];
        if let Some(max) = e.c.shield.map(|s| s.max).filter(|m| *m > 0.0) {
            let dealt = m::js_max(m::js_max(0.0, ev.damage.shield * ev.scale), ev.damage.armor * ev.scale);
            let mut x = crate::systems::ai2::extra_copy(w, &e.c);
            crate::systems::ai2::retreat::add_damage_load(&mut x, dealt / max, now);
            crate::systems::ai2::save_extra(w, ti, &x);
        }
    }
    let source_c = source_i.map(|si| &w.entities[si].c);
    let shooter_gi = source_c.and_then(|c| c.govt);
    let attack = data.govt_disp(victim_gi, shooter_gi) == Disposition::Enemy
        || aimed_at(w, target, &weapon, source_c);
    let players = player::any(w); // player-track hook
    // A stray from an NPC never provokes; a player's side's may.
    if !(if players { player::aggression::stray_or_aimed(w, ti, npc_ai_type, source, attack, &ev) } else { attack }) { // player-track hook
        return;
    }
    if players && player::is_player_side(w, source) { // player track: the police, and no distress call
        with_hit_facts(w, data, |w, facts| {
            facts.flush_pending(w);
            provoke_ship(w, ti, source, now, true);
            let witnesses = player::aggression::piracy_witnesses(w, data, target, source); // player-track hook
            escorts::provoke_leader_fleet(w, &facts.followers[escorts::followers_of(&facts.followers, target)], source, now, facts.pacified);
            for i in witnesses {
                provoke_ship(w, i, source, now, facts.pacified);
                let uuid = w.entities[i].uuid;
                escorts::provoke_leader_fleet(w, &facts.followers[escorts::followers_of(&facts.followers, uuid)], source, now, facts.pacified);
            }
        });
        return;
    }
    // Not a player's side: the leader's fleet, the allied defenders, then
    // distress calls (AI 1/2 only: ai2 stage).
    with_hit_facts(w, data, |w, facts| {
        if facts.deferring && !facts.pacified {
            if try_defer_aggression(w, data, target, source, source_root, ti, npc_ai_type, victim_gi, shooter_gi, now, players, facts) {
                return;
            }
            facts.flush_pending(w);
        }
        provoke_ship(w, ti, source, now, players || facts.pacified);
        let npc = *npc_of(w, &w.entities[ti].c).expect("an NPC");
        escorts::provoke_leader_fleet(w, &facts.followers[escorts::followers_of(&facts.followers, target)], source, now, facts.pacified);
        allied_defenders_immediate(w, data, target, source, source_root, shooter_gi, &npc, ti, now, facts);
    });
    if matches!(npc_ai_type, 1 | 2) {
        distress_call(w, data, ti, now);
    }
}

/// npc/distress.ts: an attacked trader's call.
fn distress_call(w: &mut World, data: &Data, ti: usize, now: f64) {
    const DISTRESS_CALL_INTERVAL_MS: f64 = 8_000.0;
    let c = &w.entities[ti].c;
    if c.govt.is_some_and(|g| data.govts[g as usize].no_distress)
        || c.ship.is_some_and(|s| ship_ai(data, s).inherited_no_greetings)
        || crate::systems::missions::mission_ship(w, c).is_some() { // missions-track hook
        return;
    }
    let mut x = crate::systems::ai2::extra_copy(w, c);
    if x.distress_at.is_some_and(|at| now - at < DISTRESS_CALL_INTERVAL_MS) {
        return;
    }
    x.distress_at = Some(now);
    crate::systems::ai2::save_extra(w, ti, &x);
    let roll = w.rng.next();
    let uuid = w.entities[ti].uuid;
    crate::outbox::tell(w, "DistressCallEvent", None, |r, _| {
        r.of("ship", uuid);
        r.number("roll", roll);
    });
}

/// Coalesces a sequence of uniform `provoke(npc, source, now)` writes onto
/// every defender (and follower) of one `(govt, is_ai4)` bucket during one
/// step's damage phase (`collision_system`, `projectile_proximity_fuse_system`,
/// `beam_damage_system`), flushing once at the end in ascending `last_seq`
/// order.
///
/// Exactness: for a single timestamp `now`, applying `s_1, ..., s_k` to any
/// NPC with initial `(a0, t0)` produces `aggressor = Some(s_k)` and
/// `aggressor_since = t0` iff `t0.is_some() && a0 == Some(s_k) && all s_j == s_k`,
/// else `Some(now)`. Thus `Single { source }` collapses any repeated identical
/// source and `Multi { source }` collapses any sequence with >=2 distinct
/// sources; across overlapping buckets (cross-bucket followers), flushing in
/// ascending `last_seq` preserves both the final `s_k` and whether any earlier
/// source differed from `s_k`.
#[allow(clippy::too_many_arguments)]
fn try_defer_aggression(
    w: &mut World,
    data: &Data,
    target: Uuid,
    source: Uuid,
    source_root: Option<Uuid>,
    ti: usize,
    npc_ai_type: i16,
    victim_gi: Option<u16>,
    shooter_gi: Option<u16>,
    now: f64,
    players: bool,
    facts: &mut HitFacts,
) -> bool {
    let ti_is_cross_bucket = !facts.cross_bucket_followers.is_empty()
        && facts.cross_bucket_followers.iter().any(|&(idx, _, _)| idx == ti as u32);
    let Some(vg) = victim_gi else {
        let ti_followers = escorts::followers_of(&facts.followers, target);
        if facts.has_pending && (ti_is_cross_bucket || !ti_followers.is_empty()) {
            return false;
        }
        provoke_ship(w, ti, source, now, false);
        escorts::provoke_leader_fleet(w, &facts.followers[ti_followers], source, now, false);
        return true;
    };

    let tc = &w.entities[ti].c;
    let ti_is_defender = (npc_ai_type == 3 || npc_ai_type == 4)
        && tc.disabled.is_none()
        && tc.movement.is_some()
        && !escorts::commanded(w, tc)
        && !(players && player::flock_player_of(w, target, tc).is_some());
    let self_govt_eligible = !shooter_gi.is_some_and(|sg| data.govt_allied(vg, sg));

    let mut has_other_allied_bucket = false;
    let mut ti_bucket: Option<usize> = None;
    for (bi, b) in facts.buckets.iter().enumerate() {
        if b.govt == vg && b.is_ai4 == (npc_ai_type == 4) {
            ti_bucket = Some(bi);
        }
        if b.govt != vg
            && data.govt_allied(b.govt, vg)
            && !shooter_gi.is_some_and(|sg| data.govt_allied(b.govt, sg))
        {
            has_other_allied_bucket = true;
        }
    }

    // When `ti` is a defender in its own eligible bucket `(vg, is_ai4)`, recording
    // `source` on that bucket covers `ti`, `ti`'s followers, and all peers in `(vg, is_ai4)`.
    let ti_covered_by_bucket = ti_is_defender && self_govt_eligible && ti_bucket.is_some();
    let ti_followers = if ti_covered_by_bucket {
        0..0
    } else {
        escorts::followers_of(&facts.followers, target)
    };
    if !ti_covered_by_bucket
        && facts.has_pending
        && (ti_is_defender || ti_is_cross_bucket || !ti_followers.is_empty())
    {
        return false;
    }

    let attacked_for = if has_other_allied_bucket {
        if facts.has_pending && ti_is_cross_bucket {
            return false;
        }
        let ti_npc = npc_of(w, &w.entities[ti].c).expect("an NPC");
        let prev_pending = if ti_is_defender {
            ti_bucket.map_or(PendingProvoke::None, |bi| facts.buckets[bi].pending)
        } else {
            PendingProvoke::None
        };
        let since_after_provoke = match prev_pending {
            PendingProvoke::None => {
                if ti_npc.aggressor == Some(source) && ti_npc.aggressor_since.is_some() {
                    ti_npc.aggressor_since.unwrap()
                } else {
                    now
                }
            }
            PendingProvoke::Single { source: prev, .. } => {
                if prev == source && ti_npc.aggressor == Some(source) && ti_npc.aggressor_since.is_some() {
                    ti_npc.aggressor_since.unwrap()
                } else {
                    now
                }
            }
            PendingProvoke::Multi { .. } => now,
        };
        now - since_after_provoke
    } else {
        0.0
    };

    // Fast path: when `source_root == Some(source)`, its govt is `shooter_gi`.
    let source_root_govt: Option<u16> = match source_root {
        None => None,
        Some(sr) if sr == source => shooter_gi,
        Some(sr) => w.get(sr).and_then(|re| re.c.govt),
    };

    // Pre-check all eligible buckets before mutating anything.
    for b in &facts.buckets {
        let allied_ok = (b.govt == vg || data.govt_allied(b.govt, vg))
            && !shooter_gi.is_some_and(|sg| data.govt_allied(b.govt, sg));
        if !allied_ok {
            continue;
        }
        if b.govt != vg {
            let delay = if b.is_ai4 { 0.0 } else { ALLIED_DEFENCE_DELAY_MS };
            if attacked_for < delay {
                continue;
            }
        }
        if !b.all_roots_same_govt || !b.all_followers_same_govt || source_root_govt == Some(b.govt) {
            return false;
        }
    }

    if !ti_covered_by_bucket {
        provoke_ship(w, ti, source, now, false);
        escorts::provoke_leader_fleet(w, &facts.followers[ti_followers], source, now, false);
    }
    facts.seq += 1;
    let seq = facts.seq;
    facts.pending_now = now;
    for b in &mut facts.buckets {
        let allied_ok = (b.govt == vg || data.govt_allied(b.govt, vg))
            && !shooter_gi.is_some_and(|sg| data.govt_allied(b.govt, sg));
        if !allied_ok {
            continue;
        }
        if b.govt != vg {
            let delay = if b.is_ai4 { 0.0 } else { ALLIED_DEFENCE_DELAY_MS };
            if attacked_for < delay {
                continue;
            }
        }
        b.pending.record(source, seq);
        facts.has_pending = true;
    }
    true
}

/// Immediate fallback for `provokeAll(alliedDefenders(...))` (npc/allied_defenders.ts).
#[allow(clippy::too_many_arguments)]
fn allied_defenders_immediate(w: &mut World, data: &Data, target: Uuid, source: Uuid, source_root: Option<Uuid>,
    shooter_gi: Option<u16>, npc: &Npc, ti: usize, now: f64, facts: &mut HitFacts) {
    let Some(victim_gi) = w.entities[ti].c.govt else { return };
    let attacked_for = now - npc.aggressor_since.unwrap_or(now);
    let HitFacts { defenders, followers, pacified, .. } = facts;
    let pacified = *pacified; // player-track hook
    for d in defenders.iter_mut() {
        let excluded = !data.govt_allied(d.govt, victim_gi)
            || shooter_gi.is_some_and(|ag| data.govt_allied(d.govt, ag));
        if excluded || d.uuid == target || d.uuid == source {
            continue;
        }
        if d.govt != victim_gi && attacked_for < (if d.ai_type == 4 { 0.0 } else { ALLIED_DEFENCE_DELAY_MS }) {
            continue;
        }
        let leads = !d.fleet.is_empty();
        let i = d.at as usize;
        let slot = d.parts_slot;
        let dn = w.ship_parts.get(slot).npc.as_ref().expect("an NPC");
        // `provoke` does nothing to one already provoked by `source`.
        let provoked = dn.aggressor == Some(source) && dn.aggressor_since.is_some()
            && (!pacified || player::aggression::pacified_from(w, &w.entities[i].c).is_none()); // player-track hook
        if provoked && !leads {
            continue;
        }
        let root = *d.root.get_or_insert_with(|| flock_root_of(w, d.uuid, &w.entities[i].c));
        if root.is_some() && root == source_root {
            continue;
        }
        // provokeAll: the defender's own NpcComponent, read fresh.
        provoke_ship(w, i, source, now, pacified);
        if leads {
            escorts::provoke_leader_fleet(w, &followers[d.fleet.clone()], source, now, pacified);
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum PendingProvoke {
    None,
    Single { source: Uuid, last_seq: u32 },
    Multi { source: Uuid, last_seq: u32 },
}

impl PendingProvoke {
    #[inline(always)]
    fn record(&mut self, source: Uuid, seq: u32) {
        *self = match *self {
            PendingProvoke::None => PendingProvoke::Single { source, last_seq: seq },
            PendingProvoke::Single { source: prev, .. } if prev == source => {
                PendingProvoke::Single { source, last_seq: seq }
            }
            PendingProvoke::Single { .. } | PendingProvoke::Multi { .. } => {
                PendingProvoke::Multi { source, last_seq: seq }
            }
        };
    }
    #[inline(always)]
    fn seq(self) -> Option<u32> {
        match self {
            PendingProvoke::None => None,
            PendingProvoke::Single { last_seq, .. } | PendingProvoke::Multi { last_seq, .. } => Some(last_seq),
        }
    }
}

struct DefenderBucket {
    govt: u16,
    is_ai4: bool,
    slots: std::ops::Range<usize>,
    count: usize,
    all_roots_same_govt: bool,
    all_followers_same_govt: bool,
    pending: PendingProvoke,
}

/// What every DamagedEvent asks about all the ships, gathered once for the
/// damage phase of a step (`collision_system`, `projectile_proximity_fuse_system`,
/// `beam_damage_system`). Exact: the handlers of a hit change no ship's gövt,
/// AI, orders, formation, owner, firing group or DisabledComponent, and add no
/// ship; one that docks (`delete_entity`) flushes and drops the facts. Scratch,
/// not world state.
struct HitFacts {
    known: bool,
    deferring: bool,
    has_pending: bool,
    /// Non-same-bucket followers pushed onto a bucket: `(entity_idx, bucket_idx, parts_slot)`.
    cross_bucket_followers: Vec<(u32, u16, crate::groups::Slot)>,
    seq: u32,
    pending_now: f64,
    /// Who may answer an ally's call: the ships with a gövt, a
    /// MovementState and an NpcComponent of AI 3 or 4, not disabled and
    /// under no escort command. Insertion order.
    defenders: Vec<Defender>,
    /// Defenders grouped by `(govt, ai_type == 4)` for O(1) uniform coalescing.
    buckets: Vec<DefenderBucket>,
    /// `parts_slot`s of every defender and non-same-bucket follower per bucket.
    bucket_slots: Vec<crate::groups::Slot>,
    /// `escorts::provokable_followers`.
    followers: Vec<(Uuid, u32)>,
    /// The summed strengths of the able NPC ships by gövt; None when one is
    /// no whole number, whose sum would depend on the order.
    strengths: Option<Vec<f64>>,
    /// Whether any NPC let someone go (`pacifiedFrom`; a hit only ever takes
    /// one back).
    pacified: bool,
}

struct Defender {
    at: u32,
    parts_slot: crate::groups::Slot,
    uuid: Uuid,
    govt: u16,
    ai_type: i16,
    bucket: u16,
    /// The provokable followers it leads, in `HitFacts::followers`.
    fleet: std::ops::Range<usize>,
    /// `flock_root`, once asked.
    root: Option<Option<Uuid>>,
}

thread_local! {
    static HIT_FACTS: std::cell::RefCell<HitFacts> = const { std::cell::RefCell::new(HitFacts {
        known: false, deferring: false, has_pending: false, cross_bucket_followers: Vec::new(),
        seq: 0, pending_now: 0.0,
        defenders: Vec::new(), buckets: Vec::new(), bucket_slots: Vec::new(),
        followers: Vec::new(), strengths: None, pacified: false,
    }) };
}

/// Starts a step's coalesced damage phase (`collision_system` through
/// `beam_damage_system`): invalidates stale facts and enables deferred bucket
/// coalescing until `end_hit_batch`.
pub(crate) fn begin_hit_batch() {
    HIT_FACTS.with(|f| {
        let mut f = f.borrow_mut();
        debug_assert!(!f.has_pending, "pending allied provokes leaked across steps");
        f.known = false;
        f.deferring = true;
        f.has_pending = false;
        f.seq = 0;
    });
}

/// Flushes all coalesced allied-defender provokes and ends the damage phase.
pub(crate) fn end_hit_batch(w: &mut World) {
    HIT_FACTS.with(|f| {
        let mut f = f.borrow_mut();
        if f.has_pending {
            f.flush_pending(w);
        }
        f.deferring = false;
        f.known = false;
    });
}

/// Flushes any pending allied provokes and drops `HitFacts` (called before
/// deleting a ship mid-damage-phase, e.g. a docking bay fighter).
pub(crate) fn flush_and_forget_hit_facts(w: &mut World) {
    HIT_FACTS.with(|f| {
        let mut f = f.borrow_mut();
        if f.has_pending {
            f.flush_pending(w);
        }
        f.known = false;
    });
}

/// Drops cached `HitFacts` outside a damage batch (input/hail/boarding/etc.).
pub(crate) fn forget_hit_facts() {
    HIT_FACTS.with(|f| {
        let mut f = f.borrow_mut();
        debug_assert!(!f.has_pending, "forget_hit_facts called with unflushed pending provokes");
        f.known = false;
    });
}

#[cfg(test)]
pub(crate) fn hit_facts_known(set: Option<bool>) -> bool {
    HIT_FACTS.with(|f| {
        let mut f = f.borrow_mut();
        f.known = set.unwrap_or(f.known);
        f.known
    })
}

/// Writes the allied provokes recorded so far. Whatever reads
/// `npc.aggressor` or `npc.aggressor_since` (the only fields a pending provoke
/// holds back) between `begin_hit_batch` and `end_hit_batch` calls this first:
/// in TS every hit has written them by then.
#[inline]
pub(crate) fn flush_hits(w: &mut World) {
    HIT_FACTS.with(|f| {
        let mut f = f.borrow_mut();
        if f.has_pending {
            f.flush_pending(w);
        }
    });
}

/// For the `debug_assert!`s at those readers. (Borrowed: asked from inside
/// `with_hit_facts`, whose callers flush for themselves.)
pub(crate) fn has_pending_hit_batch() -> bool {
    HIT_FACTS.with(|f| f.try_borrow().is_ok_and(|f| f.has_pending))
}

fn with_hit_facts<R>(w: &mut World, data: &Data, f: impl FnOnce(&mut World, &mut HitFacts) -> R) -> R {
    HIT_FACTS.with(|facts| {
        let facts = &mut *facts.borrow_mut();
        if !facts.known {
            facts.gather(w, data);
        }
        f(w, facts)
    })
}

/// HitFacts.strengths of `with`'s gövt, and of all the gövts `side` holds
/// for but that one. None: sum them yourself.
pub(crate) fn hit_strengths(w: &mut World, data: &Data, with: Option<u16>, side: &[bool]) -> Option<(f64, f64)> {
    with_hit_facts(w, data, |_, facts| {
        let s = facts.strengths.as_ref()?;
        let others = s.iter().zip(side).enumerate()
            .filter(|&(g, (_, on))| *on && Some(g as u16) != with).fold(0.0, |t, (_, (x, _))| t + x);
        Some((with.map_or(0.0, |g| s[g as usize]), others))
    })
}

impl HitFacts {
    fn flush_pending(&mut self, w: &mut World) {
        if !self.has_pending {
            return;
        }
        self.has_pending = false;
        let now = self.pending_now;
        let mut dirty_stack = [0usize; 16];
        let mut dirty_heap: Vec<usize> = Vec::new();
        let mut n_dirty = 0usize;
        for (bi, b) in self.buckets.iter().enumerate() {
            if !matches!(b.pending, PendingProvoke::None) {
                if n_dirty < dirty_stack.len() {
                    dirty_stack[n_dirty] = bi;
                } else {
                    if dirty_heap.is_empty() {
                        dirty_heap.extend_from_slice(&dirty_stack);
                    }
                    dirty_heap.push(bi);
                }
                n_dirty += 1;
            }
        }
        let order: &mut [usize] = if dirty_heap.is_empty() { &mut dirty_stack[..n_dirty] } else { &mut dirty_heap[..] };
        if order.len() > 1 {
            order.sort_unstable_by_key(|&bi| self.buckets[bi].pending.seq().unwrap());
        }
        for &bi in order.iter() {
            let b = &mut self.buckets[bi];
            let pending = std::mem::replace(&mut b.pending, PendingProvoke::None);
            let slots = &self.bucket_slots[b.slots.clone()];
            match pending {
                PendingProvoke::None => {}
                PendingProvoke::Single { source, .. } => {
                    for &slot in slots {
                        let npc = w.ship_parts.get_mut(slot).npc.as_mut().expect("an NPC");
                        provoke(npc, source, now);
                    }
                }
                PendingProvoke::Multi { source, .. } => {
                    for &slot in slots {
                        let npc = w.ship_parts.get_mut(slot).npc.as_mut().expect("an NPC");
                        npc.aggressor = Some(source);
                        npc.aggressor_since = Some(now);
                    }
                }
            }
        }
    }

    fn gather(&mut self, w: &World, data: &Data) {
        self.known = true;
        self.has_pending = false;
        self.cross_bucket_followers.clear();
        self.seq = 0;
        escorts::provokable_followers(w, &mut self.followers); // escorts-track hook
        self.defenders.clear();
        self.buckets.clear();
        self.bucket_slots.clear();
        let need_strengths = data.encounters.reinforcements.is_some();
        let mut strengths = if need_strengths {
            let mut s = self.strengths.take().unwrap_or_default();
            s.clear();
            s.resize(data.govts.len(), 0.0);
            Some(s)
        } else {
            None
        };
        let mut whole = true;
        let players = player::any(w); // player-track hook
        for &at in &w.kinds.ships {
            let e = &w.entities[at as usize];
            let Some(govt) = e.c.govt else { continue };
            if e.c.disabled.is_some() {
                continue;
            }
            let Some(n) = npc_of(w, &e.c) else { continue };
            let (cached_root, in_player_flock) = if players {
                let (r, p) = flock_root_and_player_of(w, e.uuid, &e.c, true);
                (Some(r), p)
            } else {
                (None, false)
            };
            if in_player_flock { // player track: neither defends nor counts
                continue;
            }
            if let Some(s) = strengths.as_mut() {
                if let Some(ship) = e.c.ship {
                    let x = data.ship_ai[ship as usize].strength;
                    whole &= x.abs() <= 1e9 && x.trunc() == x;
                    s[govt as usize] += x;
                }
            }
            if (n.ai_type == 3 || n.ai_type == 4) && e.c.movement.is_some() && !escorts::commanded(w, &e.c) {
                let is_ai4 = n.ai_type == 4;
                let bi = self.buckets.iter().position(|b| b.govt == govt && b.is_ai4 == is_ai4).unwrap_or_else(|| {
                    let bi = self.buckets.len();
                    self.buckets.push(DefenderBucket {
                        govt,
                        is_ai4,
                        slots: 0..0,
                        count: 0,
                        all_roots_same_govt: true,
                        all_followers_same_govt: true,
                        pending: PendingProvoke::None,
                    });
                    bi
                });
                let fleet = escorts::followers_of(&self.followers, e.uuid);
                let root = cached_root.unwrap_or_else(|| flock_root_of(w, e.uuid, &e.c));
                let root_same = match root {
                    Some(r) if r == e.uuid => true,
                    Some(r) => w.get(r).is_some_and(|re| re.c.govt == Some(govt)),
                    None => false,
                };
                let b = &mut self.buckets[bi];
                b.all_roots_same_govt &= root_same;
                b.count += 1;
                for &(_, fi) in &self.followers[fleet.clone()] {
                    let fe = &w.entities[fi as usize];
                    b.all_followers_same_govt &= fe.c.govt == Some(govt);
                    let fe_same_bucket = fe.c.govt == Some(govt)
                        && fe.c.disabled.is_none()
                        && fe.c.movement.is_some()
                        && npc_of(w, &fe.c).is_some_and(|fn_| fn_.ai_type == n.ai_type)
                        && !escorts::commanded(w, &fe.c)
                        && !(players && player::flock_player_of(w, fe.uuid, &fe.c).is_some());
                    if !fe_same_bucket {
                        self.cross_bucket_followers.push((fi, bi as u16, fe.c.parts.expect("follower NPC parts")));
                        b.count += 1;
                    }
                }
                self.defenders.push(Defender {
                    at,
                    parts_slot: e.c.parts.expect("NPC parts"),
                    uuid: e.uuid,
                    govt,
                    ai_type: n.ai_type,
                    bucket: bi as u16,
                    fleet,
                    root: Some(root),
                });
            }
        }
        // Pack bucket_slots contiguously per bucket via prefix sums.
        let mut total = 0usize;
        for b in &mut self.buckets {
            b.slots = total..total;
            total += b.count;
        }
        self.bucket_slots.resize(total, crate::groups::Slot::new(0));
        for d in &self.defenders {
            let b = &mut self.buckets[d.bucket as usize];
            self.bucket_slots[b.slots.end] = d.parts_slot;
            b.slots.end += 1;
        }
        for &(_, bi, slot) in &self.cross_bucket_followers {
            let b = &mut self.buckets[bi as usize];
            self.bucket_slots[b.slots.end] = slot;
            b.slots.end += 1;
        }
        self.strengths = if whole { strengths } else { None };
        self.pacified = w.npc_extra.slots().iter().any(|x| x.pacified_from.is_some());
    }
}

// ------------------------------------------------------------ provokeGuidedLock

thread_local! {
    /// provokeGuidedLock writes made during WeaponsSystem, applied in order
    /// when it ends (`flush_guided_locks`): the ship parts are out of the
    /// World for that loop, and nothing in WeaponsSystem reads NpcComponent,
    /// so deferring the writes to its end changes nothing.
    /// (victim, npc.aggressor, applyAggression's aggressor)
    static PENDING_LOCKS: std::cell::RefCell<Vec<(Uuid, Uuid, Uuid)>> =
        const { std::cell::RefCell::new(Vec::new()) };
}

/// combat/flock.ts `provokeGuidedLock(target, source, ownerRoot, ...)`. The
/// NpcComponent and AggressionComponent writes are queued for `flush_guided_locks`.
pub fn provoke_guided_lock(w: &World, target: Uuid, source: Option<Uuid>, owner_root: Uuid) {
    let Some(victim) = w.get(target) else { return };
    if is_in_flock(w, target, owner_root) {
        return;
    }
    let shooter = source.and_then(|s| w.get(s)).map(|e| e.c);
    let shooter_group = shooter.and_then(|c| c.firing_group).unwrap_or(owner_root);
    let vc = &victim.c;
    let victim_group = vc.firing_group.or(vc.owner).unwrap_or(target);
    if shooter_group == victim_group {
        return; // firingImmune(shooterGroup, victimGroup)
    }
    let aggressor = shooter.and_then(|c| c.firing_group).or(source).unwrap_or(owner_root);
    if vc.parts.is_some() {
        let blamed = if player::is_player_side(w, aggressor) { // player track
            player::player_side_aggressor(w, source).unwrap_or(aggressor) // player-track hook
        } else {
            aggressor
        };
        PENDING_LOCKS.with(|p| p.borrow_mut().push((target, blamed, aggressor)));
    }
}

/// Applies the queued provokeGuidedLock writes, in order:
/// `npc.aggressor = ...; npc.nextDecision = 0`, then applyAggression.
pub fn flush_guided_locks(w: &mut World) {
    PENDING_LOCKS.with(|p| {
        let mut p = p.borrow_mut();
        if p.is_empty() {
            return;
        }
        // `fire_subs` can queue guided locks during a hit batch (from `detonate`):
        // flush any deferred allied-defender provokes BEFORE overwriting
        // `npc.aggressor` / `npc.next_decision`, preserving exact TS order.
        flush_hits(w);
        for (target, blamed, aggressor) in p.drain(..) {
            let Some(i) = w.index_of(target) else { continue };
            if let Some(&npc) = npc_of(w, &w.entities[i].c) {
                let mut npc = npc;
                npc.aggressor = Some(blamed);
                npc.next_decision = Some(0.0);
                set_npc(w, i, npc);
            }
            player::aggression::apply_aggression(w, i, aggressor, 0.0, true); // player-track hook
        }
    });
}

// ------------------------------------------------------------ NpcSteeringSystem

/// ionization_plugin.ts `unchargedTurnRate`. Two divisions and two
/// roundings, asked for every ship every step, of the few turn rates there
/// are: memoised by the rate's bits. Pure, so a memo returns the same bits;
/// it lives outside the World and is never snapshotted.
#[inline]
pub fn uncharged_turn_rate(raw: f64) -> f64 {
    use std::cell::Cell;
    thread_local! {
        // An empty slot is a NaN's entry, and a NaN's result is NaN.
        static MEMO: [Cell<(u64, f64)>; 64] = const { [const { Cell::new((u64::MAX, f64::NAN)) }; 64] };
    }
    let key = raw.to_bits();
    let slot = (key.wrapping_mul(0x9e37_79b9_7f4a_7c15) >> 58) as usize;
    MEMO.with(|memo| {
        let (k, v) = memo[slot].get();
        if k == key {
            return v;
        }
        let v = uncharged_turn_rate_of(raw);
        memo[slot].set((key, v));
        v
    })
}

#[inline(never)]
fn uncharged_turn_rate_of(raw: f64) -> f64 {
    let dpf = m::round(raw / ION_TURN_STEP * 1e9) / 1e9;
    if !(dpf > 0.0) {
        return raw;
    }
    m::js_max(1.0, m::floor(dpf)) * ION_TURN_STEP
}

/// The steering physics (ArrivePhysics) of an inertial hull.
#[derive(Clone, Copy)]
pub(crate) struct Steer {
    pub acceleration: f64,
    pub turn_rate: f64,
    pub speed: f64,
}

/// npc_steering.ts `arriveSlowRadius`.
fn arrive_slow_radius(p: &Steer, arrive_speed: f64) -> f64 {
    if !(p.turn_rate > 0.0) || !(p.acceleration > 0.0) {
        return ARRIVE_SLOW_RADIUS;
    }
    let flip = p.speed * m::PI / p.turn_rate;
    let brake = m::js_max(0.0, p.speed * p.speed - arrive_speed * arrive_speed) / (2.0 * p.acceleration);
    m::js_max(ARRIVE_SLOW_RADIUS, flip + brake)
}

/// npc_steering.ts `steerArrive` (inertial hulls). Returns arrived.
pub(crate) fn steer_arrive(ms: &mut MovementState, p: &Steer, goal: Position, arrive_radius: f64,
    arrive_speed: f64) -> bool {
    let to_goal = goal.subtract(ms.position.v);
    let distance = to_goal.v.length();
    let speed = ms.velocity.length();
    if distance < arrive_radius && speed < arrive_speed {
        ms.accelerating = 0.0;
        ms.set_turn_to(None);
        ms.turn_back = false;
        return true;
    }
    let stop_distance = if p.acceleration > 0.0 { speed * speed / (2.0 * p.acceleration) } else { 0.0 };
    let speed_limited = arrive_speed < p.speed;
    let slow_radius = if speed_limited { arrive_slow_radius(p, arrive_speed) } else { ARRIVE_SLOW_RADIUS };
    if distance < m::js_max(arrive_radius, stop_distance * 1.5)
        || (speed_limited && distance < slow_radius && speed > arrive_speed) {
        ms.set_turn_to(None);
        ms.turn_back = true;
        ms.accelerating = 0.0;
        if speed > arrive_speed * 0.5 {
            let reverse = ms.velocity.angle().add(m::PI);
            let misalignment = ms.rotation.distance_to(reverse).angle;
            if m::abs(misalignment) < 0.4 {
                ms.accelerating = 1.0;
            }
        }
        return false;
    }
    ms.turn_back = false;
    let slowing = speed_limited && distance < slow_radius;
    let cruise_speed = if slowing {
        m::js_min(p.speed, ARRIVE_APPROACH_SPEED_FRACTION * arrive_speed)
    } else {
        p.speed
    };
    let burn = pos_normalize(to_goal, cruise_speed).subtract(ms.velocity);
    let pull = ARRIVE_GOAL_PULL_FRACTION * cruise_speed;
    if slowing && speed >= cruise_speed && burn.v.length() <= pull {
        ms.set_turn_to(Some(Angle::new(ms.rotation.angle)));
        ms.accelerating = 0.0;
        return false;
    }
    let aim = burn.add(pos_normalize(to_goal, pull).v);
    let heading = if aim.v.length() > pull / 2.0 { aim.v.angle() } else { to_goal.v.angle() };
    ms.set_turn_to(Some(heading));
    let misalignment = ms.rotation.distance_to(heading).angle;
    ms.accelerating = if m::abs(misalignment) < 0.6 { 1.0 } else { 0.0 };
    false
}

/// The way from ship `i` to its target if it is attacking one that exists
/// (NpcSteeringSystem and NpcFireControlSystem look it up alike).
#[inline(always)]
pub(crate) fn attack_vector(w: &World, i: usize, slot: crate::groups::Slot) -> Option<Vec2> {
    if w.ship_parts.get(slot).npc.as_ref().expect("an NPC").mode != Some(NpcMode::Attack) {
        return None;
    }
    let c = &w.entities[i].c;
    let position = c.movement.as_ref().unwrap().position;
    c.target.flatten().and_then(|t| w.get(t)).and_then(|o| o.c.movement.as_ref())
        .map(|o| o.position.subtract(position.v).v)
}

/// TS `NpcSteeringSystem` (args NpcComponent, MovementState,
/// ShipPhysicsComponent, TargetComponent required) on ship `i`, whose parts
/// are in `slot`. Returns the way to the target of an attacking ship, for
/// `fire_control`.
#[inline(always)]
pub(crate) fn steer(w: &mut World, data: &Data, i: usize, slot: crate::groups::Slot) -> Option<Vec2> {
    steer_inner(w, data, i, slot, true)
}

/// `steer` when the caller does not need `attack_vector` (`ai2::npc_passes`).
#[inline(always)]
pub(crate) fn steer_only(w: &mut World, data: &Data, i: usize, slot: crate::groups::Slot) {
    let _ = steer_inner(w, data, i, slot, false);
}

#[inline(always)]
fn steer_inner(w: &mut World, data: &Data, i: usize, slot: crate::groups::Slot, want_to_target: bool) -> Option<Vec2> {
    let World { entities, ship_parts, .. } = &*w;
    let c = &entities[i].c;
    let parts = ship_parts.get(slot);
    let npc = parts.npc.as_ref().expect("npc_block: an NPC");
    let mode = npc.mode;
    let ret = |w: &World| if want_to_target { attack_vector(w, i, slot) } else { None };
    // ShipPhysicsComponent (live: a spent round that carries physics
    // re-derives it, crate::systems::ship::refresh_after_spend).
    let Some(physics) = parts.ship_physics.as_ref() else { return ret(w) };
    // updateNpcCloak: ran before this (ai2 stage); in the others no
    // cloaking device, it changes nothing. No landing; a commanded ship never gets here.
    if crate::systems::travel::jumping(w, c) { // travel-track hook
        return ret(w);
    }
    if escorts::in_formation(w, c) && !off_formation_business(mode) // escorts-track hook
        && !crate::systems::ai2::waiting_for_rescue(c, crate::systems::ai2::extra(w, c)) {
        return ret(w);
    }
    if data.stage.has_encounters() && crate::systems::ai2::steer::is_special(w, data, c, npc, physics) {
        crate::systems::ai2::steer::special(w, data, i, slot);
        return ret(w);
    }
    // Inertialess hulls are refused at load (ai2: steered above), and an
    // outfit count only ever goes down mid-run, which cannot grant the flag.
    if physics.inertialess() {
        crate::fault::note(|| "unsupported in the ai stage: an inertialess NPC".into());
        return None;
    }
    match mode {
        None => None,
        Some(NpcMode::Attack) => {
            let Some(to) = attack_vector(w, i, slot) else { return None };
            // retreatSince never set; no standoff hull (refused).
            let c = &mut w.entities[i].c;
            let t = c.target.flatten().unwrap();
            let ms = c.movement.as_mut().unwrap();
            ms.set_turn_to_target(t);
            ms.turn_back = false;
            ms.accelerating = if to.length() > ATTACK_STANDOFF { 1.0 } else { 0.0 };
            if want_to_target { Some(to) } else { None }
        }
        Some(NpcMode::Depart) => {
            crate::systems::travel::steer_depart(w, data, i); // travel-track hook
            None
        }
        Some(NpcMode::Patrol) => {
            // AI 3: no home planet.
            let Some([x, y]) = npc.waypoint else { return None };
            let steering = Steer {
                acceleration: physics.acceleration(),
                turn_rate: uncharged_turn_rate(physics.turn_rate()),
                speed: physics.speed(),
            };
            let ms = w.entities[i].c.movement.as_mut().unwrap();
            steer_arrive(ms, &steering, Position::new(x, y), WAYPOINT_RADIUS, steering.speed);
            None
        }
        Some(_) => unreachable!("an ai2 mode (steered above)"),
    }
}

// ------------------------------------------------------------ NpcFireControlSystem

/// npc_fire_control.ts `npcWeaponBears`'s bearing: |angle from the ship's
/// heading to the target|, or None when the target is on top of the ship
/// (every weapon bears). It depends only on the ship and the target, so
/// fire control computes it once per ship (`Bearing`), not once per mount.
fn target_bearing(rotation: Angle, to_target: Vec2) -> Option<f64> {
    if to_target.length_squared() < 1e-12 {
        return None;
    }
    Some(m::abs(Angle::new(rotation.angle).distance_to(to_target.angle()).angle))
}

/// `target_bearing` for comparisons with the weapons' limits: an estimate,
/// and the exact value once a limit is too close to it.
struct Bearing {
    rotation: Angle,
    to_target: Vec2,
    /// |`turn_estimate`|; NaN until first used, and for a target on top.
    estimate: f64,
    exact: Option<Option<f64>>,
}

impl Bearing {
    /// The bearing, or a value on the same side of `limit`; None: on top.
    #[inline(always)]
    fn against(&mut self, limit: f64) -> Option<f64> {
        if self.estimate.is_nan() && self.to_target.length_squared() >= 1e-12 {
            self.estimate = m::abs(turn_estimate(self.rotation, self.to_target));
        }
        if m::abs(self.estimate - limit) > 2.0 * TURN_ESTIMATE_ERROR {
            return Some(self.estimate);
        }
        let (rotation, to) = (self.rotation, self.to_target);
        *self.exact.get_or_insert_with(|| target_bearing(rotation, to))
    }
}

/// npc_fire_control.ts `npcWeaponBears`.
#[inline(always)]
fn weapon_bears(wd: &WeaponInfo, bearing: &mut Bearing) -> bool {
    match wd.guidance {
        GuidanceKind::Unguided | GuidanceKind::Rocket | GuidanceKind::Beam =>
            bearing.against(NPC_FIXED_AIM_TOLERANCE).is_none_or(|b| b <= NPC_FIXED_AIM_TOLERANCE),
        GuidanceKind::FrontQuadrant => bearing.against(m::PI / 4.0).is_none_or(|b| b < m::PI / 4.0),
        GuidanceKind::RearQuadrant => {
            let limit = 3.0 * (m::PI / 4.0);
            bearing.against(limit).is_none_or(|b| b > limit)
        }
        // (A freefall bomb too, for all that nothing aims it.)
        _ => true,
    }
}

/// ship/weapon_range.ts `WeaponState.suicideReach`: of a wëap that destroys the ship that fires it.
#[inline(always)]
fn suicide_reach(data: &Data, s: &WeaponSlot) -> Option<f64> {
    data.weapon_state_statics[s.statics].suicide_reach
}

/// ship/weapon_range.ts `suicideWeaponInReachState`.
#[inline(always)]
pub(crate) fn suicide_in_reach(data: &Data, s: &WeaponSlot, distance_squared: f64) -> bool {
    suicide_reach(data, s).is_none_or(|r| distance_squared <= r * r)
}

/// ship/weapon_range.ts `shortestSuicideReachOfStates`.
pub(crate) fn shortest_suicide_reach(data: &Data, slots: &[WeaponSlot]) -> Option<f64> {
    slots.iter().filter_map(|s| suicide_reach(data, s)).reduce(|a, b| if b < a { b } else { a })
}

/// TS `NpcFireControlSystem` (args NpcComponent, WeaponsStateComponent,
/// TargetComponent, MovementState required) on ship `i`, whose parts are in
/// `slot`; `to_target`: from `steer` (mode 'attack' only).
#[inline(always)]
pub(crate) fn fire_control(w: &mut World, data: &Data, i: usize, slot: crate::groups::Slot, to_target: Option<Vec2>) {
    let c = &w.entities[i].c;
    // No escort command.
    let jumping = crate::systems::travel::jumping(w, c);
    if !jumping && data.stage.has_ai2() && w.ship_parts.get(slot).npc.as_ref().unwrap().mode == Some(NpcMode::Mine) {
        crate::systems::ai2::mine::fire_at_rock(w, data, i, slot);
        return;
    }
    let to_target = if jumping { None } else { to_target }; // travel-track hook: cease fire
    let rotation = c.movement.as_ref().unwrap().rotation;
    let target = c.target.unwrap();
    // missions track: `protector`, a mission's ship in a player's flock.
    let protector = to_target.is_some() && crate::systems::missions::mission_ship(w, c).is_some()
        && player::flock_player(w, w.entities[i].uuid).is_some();
    let (p, spill) = w.ship_parts.split(slot);
    let Some(slots) = p.state_mut(spill) else { return };
    let Some(to_target) = to_target else {
        for s in slots {
            s.firing = false;
        }
        return;
    };
    let d2 = to_target.length_squared();
    let mut bearing = Bearing { rotation, to_target, estimate: f64::NAN, exact: None };
    for s in slots {
        let reach = player::outfits::npc_fire_reach(&data.reach_of(s));
        if !(d2 <= reach * reach) {
            s.firing = false;
            continue;
        }
        if data.is_missing(s.weapon) {
            continue; // (The trigger stays as it is.)
        }
        if protector && data.weapons[s.weapon as usize].kind == WeaponType::Bay {
            s.firing = false;
            continue;
        }
        s.target = target;
        s.firing = weapon_bears(&data.weapons[s.weapon as usize], &mut bearing) && suicide_in_reach(data, s, d2);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::systems::formation::Formation;
    use crate::world::Time;

    fn test_data() -> Data {
        let mut data = GameTables::default();
        data.stage = Stage::Missions;
        // 4 govts: 0 & 1 allied, 2 enemy of 0/1, 3 neutral/allied with 1 only
        data.govts = vec![
            GovtInfo { id: "g0".into(), classes: vec![1.0], allies: vec![2.0], enemies: vec![3.0], max_odds: 100.0, skill_mult: 100.0, ..Default::default() },
            GovtInfo { id: "g1".into(), classes: vec![2.0], allies: vec![1.0, 4.0], enemies: vec![3.0], max_odds: 100.0, skill_mult: 100.0, ..Default::default() },
            GovtInfo { id: "g2".into(), classes: vec![3.0], allies: vec![], enemies: vec![1.0, 2.0], max_odds: 100.0, skill_mult: 100.0, ..Default::default() },
            GovtInfo { id: "g3".into(), classes: vec![4.0], allies: vec![], enemies: vec![], max_odds: 100.0, skill_mult: 100.0, ..Default::default() },
        ];
        data.build_govt_tables();
        for _ in 0..4 {
            data.ship_ai.push(ShipAiInfo { strength: 10.0, ..Default::default() });
        }
        Data::on(data)
    }

    #[test]
    fn coalesced_aggression_matches_immediate() {
        let data = test_data();
        let mut seed: u64 = 0x5eed_cafe_1234_5678;
        let mut next = || {
            seed = seed.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
            (seed >> 33) as usize
        };
        let now = 50_000.0;
        let n_ships = 24usize;
        for round in 0..1500 {
            let mut w_ref = World::new(Time { time: now, delta_s: 1.0 / 30.0, delta_ms: 1000.0 / 30.0, frame: 1.0 },
                1000.0 / 30.0, detmath::Random::new(1), 1, 1);
            // Spawn n_ships ships with varied govts, AI types, formations, owners, initial aggressors.
            for s in 0..n_ships {
                let u = Uuid::Genesis(s as u32);
                let mut c = Components::new(Kind::Ship);
                c.ship = Some(0);
                c.govt = match next() % 10 {
                    0 => None,
                    k => Some(((k - 1) % 4) as u16),
                };
                c.movement = Some(MovementState::new(
                    Position::new(0.0, 0.0), Vec2::new(0.0, 0.0),
                    Angle::new(0.0), 0.0, false, 0.0,
                    TurnTo::Absent, None, None,
                ));
                c.target = Some(None);
                if next() % 12 == 0 {
                    c.disabled = Some(Disabled::new(None));
                }
                if s > 0 && next() % 7 == 0 {
                    c.owner = Some(Uuid::Genesis((next() % s) as u32));
                }
                let mut parts = ShipParts::EMPTY;
                let ai_type = match next() % 6 {
                    0 => 1,
                    1 => 2,
                    2 | 3 => 3,
                    _ => 4,
                };
                let init_agg = match next() % 5 {
                    0 => None,
                    _ => Some(Uuid::Genesis((next() % n_ships) as u32)),
                };
                let init_since = match next() % 6 {
                    0 => None,
                    1 => Some(now - 25_000.0),
                    2 => Some(now - 5_000.0),
                    3 => Some(now),
                    4 => Some(now + 100.0),
                    _ => Some(f64::NAN),
                };
                parts.npc = Some(Npc {
                    ai_type,
                    mode: Some(NpcMode::Patrol),
                    waypoint: None,
                    next_decision: Some(now + 1000.0),
                    depart_at: Some(now + 100_000.0),
                    depart_heading: None,
                    aggressor: init_agg,
                    aggressor_since: init_since,
                });
                c.parts = Some(w_ref.ship_parts.alloc(parts));
                w_ref.insert(u, c);
                let idx = w_ref.entities.len() - 1;
                if s > 0 && next() % 4 == 0 {
                    let leader = Uuid::Genesis((next() % s) as u32);
                    escorts::escort_mut(&mut w_ref, idx).formation = Some(Formation {
                        leader, slot: 0.0, rcs: None, carried: false, joining: false,
                    });
                }
            }
            // Also spawn a dummy damager projectile entity per ship.
            let mut damagers = Vec::with_capacity(n_ships);
            for s in 0..n_ships {
                let du = Uuid::Genesis((100 + s) as u32);
                let mut dc = Components::new(Kind::Projectile);
                dc.source = Some(Uuid::Genesis(s as u32));
                dc.target = Some(Some(Uuid::Genesis((next() % n_ships) as u32)));
                w_ref.insert(du, dc);
                damagers.push(du);
            }
            let mut w_opt = w_ref.clone();
            // Generate a sequence of hits (plus occasional ship deletions and guided-sub locks).
            let n_hits = 1 + next() % 18;
            let mut ops = Vec::with_capacity(n_hits);
            for _ in 0..n_hits {
                let r = next();
                let kind = if r % 15 == 0 { 1 } else if r % 7 == 1 { 2 } else { 0 };
                let t = next() % n_ships;
                let s = next() % n_ships;
                let aimed = next() % 3 != 0;
                ops.push((kind, t, s, aimed));
            }
            let ev_dmg = Damage { shield: 10.0, armor: 10.0, ..Default::default() };

            // Reference: immediate (deferring = false)
            forget_hit_facts();
            for &(kind, t, s, aimed) in &ops {
                let tu = Uuid::Genesis(t as u32);
                if kind == 1 {
                    crate::systems::combat::delete_entity(&mut w_ref, &data, tu);
                    continue;
                }
                if kind == 2 {
                    let su = Uuid::Genesis(s as u32);
                    provoke_guided_lock(&w_ref, tu, Some(su), su);
                    flush_guided_locks(&mut w_ref);
                    continue;
                }
                let du = damagers[s];
                if let Some(de) = w_ref.get_mut(du) {
                    de.c.target = Some(if aimed { Some(tu) } else { None });
                }
                let ev = Damaged { damage: ev_dmg, damager: du, non_lethal: false, scale: 1.0, beam: false, armor_floor: 0.0 };
                let src = w_ref.get(du).and_then(|d| responsible_ship(&w_ref, &Damager::of(&d.c)));
                npc_aggression_system(&mut w_ref, &data, tu, ev, src);
            }

            // Optimized: coalesced batch
            begin_hit_batch();
            for &(kind, t, s, aimed) in &ops {
                let tu = Uuid::Genesis(t as u32);
                if kind == 1 {
                    crate::systems::combat::delete_entity(&mut w_opt, &data, tu);
                    continue;
                }
                if kind == 2 {
                    let su = Uuid::Genesis(s as u32);
                    provoke_guided_lock(&w_opt, tu, Some(su), su);
                    flush_guided_locks(&mut w_opt);
                    continue;
                }
                let du = damagers[s];
                if let Some(de) = w_opt.get_mut(du) {
                    de.c.target = Some(if aimed { Some(tu) } else { None });
                }
                let ev = Damaged { damage: ev_dmg, damager: du, non_lethal: false, scale: 1.0, beam: false, armor_floor: 0.0 };
                let src = w_opt.get(du).and_then(|d| responsible_ship(&w_opt, &Damager::of(&d.c)));
                npc_aggression_system(&mut w_opt, &data, tu, ev, src);
            }
            end_hit_batch(&mut w_opt);

            for s in 0..n_ships {
                let u = Uuid::Genesis(s as u32);
                let nr = w_ref.get(u).and_then(|e| npc_of(&w_ref, &e.c)).copied();
                let no = w_opt.get(u).and_then(|e| npc_of(&w_opt, &e.c)).copied();
                match (nr, no) {
                    (None, None) => {}
                    (Some(a), Some(b)) => {
                        assert_eq!(a.aggressor, b.aggressor, "round {round} ship {s} aggressor mismatch");
                        assert_eq!(a.aggressor_since.map(f64::to_bits), b.aggressor_since.map(f64::to_bits),
                            "round {round} ship {s} aggressor_since mismatch: {:?} vs {:?}", a.aggressor_since, b.aggressor_since);
                        assert_eq!(a.next_decision.map(f64::to_bits), b.next_decision.map(f64::to_bits),
                            "round {round} ship {s} next_decision mismatch: {:?} vs {:?}", a.next_decision, b.next_decision);
                    }
                    _ => panic!("round {round} ship {s} presence mismatch"),
                }
            }
        }
    }
}
