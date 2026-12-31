//! The escorts stage (rust/README.md "Escorts stage"), the union of every
//! track so far: fleets, escort commands and fighter bays on top of the ai2
//! stage. This file holds the
//! stage's step, its genesis parsing and refusals, the hooks npc.rs calls,
//! and the ports of escorts/escort_command_plugin.ts:
//! `EscortCommandPropagationSystem`, `NpcWingCommandSystem`,
//! `OutOfAmmoFighterSystem`, `ReturnHomeSupersededSystem`,
//! `EscortCommandBehaviorSystem`; npc_steering.ts `steerBuzz`,
//! npc_decision.ts `fleetLeaderLeaving`, npc/npc_out_of_ammo.ts.
//! Formations are in crate::systems::formation, bays in
//! crate::systems::bays, hostility in crate::systems::hostility.
//!
//! The player's half (PlayerEscort, ControlledBy, EscortOrders,
//! EscortLanding) is crate::systems::player_escorts, which `step` calls at
//! its places; this stage refuses it at load (`UNSUPPORTED_GENESIS_ESCORTS`)
//! and has nothing for it to visit.

use crate::flags::Flags;
use crate::components::*;
use crate::data::{Data, GuidanceKind, WeaponType};
use crate::math::{wrap_nearest_delta, Angle, Position, Vec2};
use crate::systems::formation::{formation_of, next_formation_slot, Formation, RCS_ACCEL_FRACTION};
use crate::systems::ai2::steer;
use crate::systems::{bays, hostility, npc, player, player_escorts, travel, weapons};
use crate::world::{Uuid, World};
use detmath as m;
use serde_json::Value;

/// TS `EscortCommandState.command`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Command {
    Formation,
    Attack,
    Defend,
    HoldPosition,
    ReturnToBay,
}

impl Command {
    pub fn as_str(self) -> &'static str {
        match self {
            Command::Formation => "formation",
            Command::Attack => "attack",
            Command::Defend => "defend",
            Command::HoldPosition => "holdPosition",
            Command::ReturnToBay => "returnToBay",
        }
    }
}

/// TS `EscortCommandState` ('EscortCommand').
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct EscortCommand {
    pub command: Command,
    pub target: Option<Uuid>,
    /// Present (true) or absent; never false.
    pub untargeted: bool,
    pub named: Option<Uuid>,
}

impl EscortCommand {
    /// `{ command }`.
    pub const fn of(command: Command) -> EscortCommand {
        EscortCommand { command, target: None, untargeted: false, named: None }
    }
    /// Whether FormationSystem flies a ship under this order (formation, or
    /// an attack or defence with nobody to fight).
    #[inline]
    pub fn keeps_formation(&self) -> bool {
        match self.command {
            Command::Formation => true,
            Command::Attack | Command::Defend => self.target.is_none(),
            Command::HoldPosition | Command::ReturnToBay => false,
        }
    }
}

/// The escort components of one ship: a group of its own (crate::groups), which
/// only ships that ever had one of them hold. All-empty is the same as absent.
#[derive(Clone, Copy, Debug, PartialEq, Default)]
pub struct EscortState {
    /// TS `FormationComponent` (npc/npc_formation.ts).
    pub formation: Option<Formation>,
    /// TS `EscortCommandComponent` ('EscortCommand').
    pub command: Option<EscortCommand>,
    /// TS `BayFighterComponent`. Implies ReturnWhenTargetRemoved, which
    /// `fire` sets and reassignCapturedWing removes with it.
    pub bay_fighter: Option<bays::BayFighter>,
    /// TS `ReturnComponent` + `CollectableEscortComponent` (markers, always
    /// set and deleted together).
    pub returning: bool,
    /// Launched from a bay, whatever became of it since: such a ship has no
    /// entity name and keeps its MultiplayerData (`fire`; whose:
    /// player_escorts::is_sims) when it sheds its BayFighterComponent
    /// (reassignCapturedWing).
    pub launched: bool,
    /// The TS entity name, if it is not the one its shïp, its mission or its përs gives it (`scene::own_name`): an escort of
    /// another class now keeps its old one (escort_action.ts `replaceEscortShipClass`), and so does a prize that was a mission's.
    pub name: Option<crate::reused::MissionText>,
    /// The shïp whose AnimationComponent it has, if not its own: the same escort.
    pub look: Option<u32>,
}

/// The shïp whose picture the ship `c` has.
#[inline]
pub fn look_of(w: &World, c: &Components) -> Option<u32> {
    escort_of(w, c).and_then(|s| s.look).or(c.ship)
}

#[inline]
pub fn escort_of<'a>(w: &'a World, c: &Components) -> Option<&'a EscortState> {
    w.group::<EscortState>(c)
}

/// Ship `i`'s escort state to write, made empty if it has none.
#[inline]
pub fn escort_mut(w: &mut World, i: usize) -> &mut EscortState {
    w.group_or_insert::<EscortState>(i)
}

/// Genesis components refused in the escorts stage: the ai2 stage's list
/// (crate::systems::ai2::UNSUPPORTED_GENESIS_AI2) minus FormationComponent
/// and EscortCommand, plus the player's escort state.
pub const UNSUPPORTED_GENESIS_ESCORTS: &[&str] = &[
    "ControlledBy",
    "FoldState", "ShipExplodingComponent", "Planet",
    "HurtboxHullComponent",
    "Asteroid", "DecoyTargetComponent", "ShipExplosion",
    "EscortLanding",
    "MissionShipComponent", "PlayerEscort", "SystemLegalRecords",
    "AggressionSuppressGovtsComponent", "ContrabandScanned", "AggressionComponent",
    "HyperspaceArrival", "PendingMissionJump",
    "Boarding", "GateArrival",
    "ShipControlState", "StrictPlay", "ActiveSecondaryWeapon", "AppliedOutfitsComponent",
    "CombatRating", "ActiveRanksComponent", "Credits", "StellarBribes",
    // escorts stage
    "EscortOrders", "EscortPayroll",
];

// ------------------------------------------------------------ load

/// The escorts components of genesis entity `idx` (already inserted, its
/// ShipStatus filled by combat2::parse_genesis).
pub fn parse_genesis(w: &mut World, idx: usize, comps: &Value, name: &str, called: bool, data: &mut Data)
    -> Result<(), String> {
    let uuid = |v: &Value, what: &str| -> Result<Uuid, String> {
        let s = v.as_str().ok_or_else(|| format!("{}: {}", name, what))?;
        crate::systems::player_escorts::leader_uuid(data, comps, s) // player-escorts-track hook
            .ok_or_else(|| format!("{}: {} names unknown {}", name, what, s))
    };
    let only = |v: &Value, what: &str, keys: &[&str]| -> Result<(), String> {
        for k in v.as_object().ok_or_else(|| format!("{}: {}", name, what))?.keys() {
            if !keys.contains(&k.as_str()) {
                return Err(format!("unsupported in the escorts stage: {} has {}.{}", name, what, k));
            }
        }
        Ok(())
    };
    // An absent or `true` flag (the components never hold a false one).
    let mark = |v: &Value, what: &str| -> Result<bool, String> {
        match v {
            Value::Null => Ok(false),
            Value::Bool(true) => Ok(true),
            other => Err(format!("unsupported in the escorts stage: {} {} is {}", name, what, other)),
        }
    };
    if let Some(v) = comps.get("FiringGroup") {
        only(v, "FiringGroup", &["group", "govt"])?;
        w.entities[idx].c.firing_group = Some(uuid(&v["group"], "FiringGroup.group")?);
        if let Some(g) = v["govt"].as_str() {
            let gi = data.govts.iter().position(|x| x.id == g)
                .ok_or_else(|| format!("{}: FiringGroup.govt names unknown {}", name, g))?;
            w.entities[idx].c.firing_group_govt = Some(gi as u16);
        }
    }
    if let Some(v) = comps.get("FormationComponent") {
        only(v, "Formation", &["leader", "slot", "rcs", "carried", "joining"])?;
        let f = Formation {
            leader: uuid(&v["leader"], "Formation.leader")?,
            slot: v["slot"].as_f64().ok_or("Formation.slot")?,
            rcs: v["rcs"].as_bool(),
            carried: mark(&v["carried"], "Formation.carried")?,
            joining: mark(&v["joining"], "Formation.joining")?,
        };
        if !(f.slot >= 0.0 && f.slot.fract() == 0.0) {
            return Err(format!("unsupported in the escorts stage: {} Formation.slot {}", name, f.slot));
        }
        escort_mut(w, idx).formation = Some(f);
    }
    if let Some(v) = comps.get("EscortCommand") {
        only(v, "EscortCommand", &["command", "target", "untargeted", "named"])?;
        let opt = |k: &str| -> Result<Option<Uuid>, String> {
            if v[k].is_null() { Ok(None) } else { uuid(&v[k], "EscortCommand").map(Some) }
        };
        let command = match v["command"].as_str() {
            Some("formation") => Command::Formation,
            Some("attack") => Command::Attack,
            Some("defend") => Command::Defend,
            Some("holdPosition") => Command::HoldPosition,
            Some("returnToBay") => Command::ReturnToBay,
            other => return Err(format!("{}: EscortCommand {:?}", name, other)),
        };
        let cmd = EscortCommand { command, target: opt("target")?,
            untargeted: mark(&v["untargeted"], "EscortCommand.untargeted")?, named: opt("named")? };
        escort_mut(w, idx).command = Some(cmd);
    }
    crate::systems::bays::parse_genesis(w, idx, comps, name, called, data)
}

// ------------------------------------------------------------ npc.rs hooks

/// Whether the ship flies under an escort command: its brain is
/// `escort_command_behavior`, and every NPC system returns at once.
#[inline]
pub fn commanded(w: &World, c: &Components) -> bool {
    w.flags.has(Flags::ESCORTS) && command_of(w, c).is_some()
}

#[inline]
fn command_of<'a>(w: &'a World, c: &Components) -> Option<&'a EscortCommand> {
    escort_of(w, c).and_then(|s| s.command.as_ref())
}

/// `formation !== undefined && entities.has(formation.leader)`.
#[inline]
pub fn in_formation(w: &World, c: &Components) -> bool {
    w.flags.has(Flags::ESCORTS) && formation_of(w, c).is_some_and(|f| w.index_of(f.leader).is_some())
}

/// npc_decision.ts `inLiveFleet`: the leader is there and is an NPC.
#[inline]
pub fn in_live_fleet(w: &World, c: &Components) -> bool {
    w.flags.has(Flags::ESCORTS) && formation_of(w, c).and_then(|f| w.get(f.leader))
        .is_some_and(|l| npc::npc_of(w, &l.c).is_some())
}

/// How a fleet's leader leaves the system.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Leaving {
    /// By the hypergate it flies to.
    Gate(Uuid),
    Jump,
}

/// npc_decision.ts: how the ship leaves with its leader, if
/// `formation && fleetLeaderLeaving(leader)`.
#[inline]
pub fn fleet_leader_leaving(w: &World, c: &Components) -> Option<Leaving> {
    if !w.flags.has(Flags::ESCORTS) {
        return None;
    }
    let lc = &w.get(formation_of(w, c)?.leader)?.c;
    if command_of(w, lc).is_some() || lc.disabled.is_some() {
        return None;
    }
    match npc::npc_of(w, lc)?.mode {
        Some(NpcMode::Gate) => Some(crate::systems::ai2::extra(w, lc).and_then(|x| x.destination)
            .map_or(Leaving::Jump, Leaving::Gate)),
        Some(NpcMode::Depart) => Some(Leaving::Jump),
        _ => travel::jumping(w, lc).then_some(Leaving::Jump),
    }
}

/// npc_afterburner.ts: for a ship under an escort command, whether that
/// order engages a victim (`commandEngaged`); None without one.
#[inline]
pub fn order_engages(w: &World, c: &Components) -> Option<bool> {
    if !w.flags.has(Flags::ESCORTS) {
        return None;
    }
    command_of(w, c).map(|x| matches!(x.command, Command::Attack | Command::Defend) && x.target.is_some())
}

/// `components.delete(FormationComponent)` on ship `i` (captureHulk).
pub fn leave_formation(w: &mut World, i: usize) {
    if w.flags.has(Flags::ESCORTS) && formation_of(w, &w.entities[i].c).is_some() {
        escort_mut(w, i).formation = None;
    }
}

/// The ships `provoke_leader_fleet` may provoke, as (leader, index): the
/// NPCs flying a formation without an escort command. One event asks after
/// many leaders and changes none of this, so it gathers them once (`out` is
/// cleared first), those of one leader together, in insertion order.
pub fn provokable_followers(w: &World, out: &mut Vec<(Uuid, u32)>) {
    out.clear();
    // (free slots are EMPTY)
    if !w.flags.has(Flags::ESCORTS) || !w.escort.slots().iter().any(|s| s.formation.is_some()) {
        return;
    }
    for &i in &w.kinds.ships {
        let c = &w.entities[i as usize].c;
        let Some(s) = escort_of(w, c) else { continue };
        let Some(f) = s.formation.as_ref() else { continue };
        if s.command.is_none() && npc::npc_of(w, c).is_some() {
            out.push((f.leader, i));
        }
    }
    out.sort_unstable_by_key(|&(leader, i)| (leader.key(), i));
}

/// Where in `followers` (`provokable_followers`) those of `leader` are.
#[inline]
pub fn followers_of(followers: &[(Uuid, u32)], leader: Uuid) -> std::ops::Range<usize> {
    let key = leader.key();
    let start = followers.partition_point(|f| f.0.key() < key);
    let n = followers[start..].iter().take_while(|f| f.0 == leader).count();
    start..start + n
}

/// npc_targeting.ts `provokeLeaderFleet`: the NPC followers of `leader`
/// (without an escort command: `followers_of`) take up its fight with
/// `source`.
#[inline]
pub fn provoke_leader_fleet(w: &mut World, of_leader: &[(Uuid, u32)], source: Uuid, now: f64, pacified: bool) {
    for &(_, i) in of_leader {
        let i = i as usize;
        if w.entities[i].uuid == source {
            continue;
        }
        npc::provoke_ship(w, i, source, now, pacified);
    }
}

// ------------------------------------------------------------ orders

/// escort_command_plugin.ts `escortParent`.
#[inline]
pub(crate) fn escort_parent(w: &World, c: &Components) -> Option<Uuid> {
    formation_of(w, c).map(|f| f.leader).or(c.owner)
        .or_else(|| player_escorts::marker_of(w, c).map(|m| m.parent.unwrap_or(m.player))) // player-escorts-track hook
}

/// escort_command_plugin.ts `carrierEngaged`.
fn carrier_engaged(w: &World, cmd: &EscortCommand) -> bool {
    if !matches!(cmd.command, Command::Attack | Command::Defend) {
        return false;
    }
    cmd.target.and_then(|t| w.get(t)).is_some_and(|v| v.c.movement.is_some()
        && (cmd.command == Command::Attack || v.c.disabled.is_none()) && v.c.exploding.is_none())
}

/// TS `EscortCommandPropagationSystem`: a commanded ship's own escorts take
/// its order. The orders are the ones held when the system starts (its query
/// rows), so an order sinks one level per step.
pub fn escort_command_propagation(w: &mut World) {
    if !w.escort.slots().iter().any(|s| s.command.is_some()) {
        return;
    }
    struct Row {
        i: usize,
        uuid: Uuid,
        command: EscortCommand,
        parent: Option<Uuid>,
    }
    thread_local! {
        static PROP_ROWS: std::cell::RefCell<Vec<Row>> = const { std::cell::RefCell::new(Vec::new()) };
    }
    PROP_ROWS.with(|buf| {
        let rows = &mut *buf.borrow_mut();
        rows.clear();
        for &i in &w.kinds.ships {
            let e = &w.entities[i as usize];
            let Some(command) = command_of(w, &e.c).copied() else { continue };
            rows.push(Row { i: i as usize, uuid: e.uuid, command,
                parent: escort_parent(w, &e.c).filter(|&p| p != e.uuid) });
        }
        if rows.len() < 2 {
            return;
        }
        for row in rows.iter() {
            let mut engaged = None;
            for other in rows.iter().filter(|o| o.parent == Some(row.uuid)) {
                let engaged = *engaged.get_or_insert_with(|| carrier_engaged(w, &row.command));
                let s = escort_mut(w, other.i);
                let bay_wing = s.bay_fighter.is_some();
                if bay_wing && s.returning {
                    continue;
                }
                let desired = if bay_wing && !engaged { EscortCommand::of(Command::ReturnToBay) } else { row.command };
                if other.command != desired {
                    s.command = Some(desired);
                }
            }
        }
    });
}

/// TS `NpcWingCommandSystem`: an NPC carrier's fighters attack what it
/// attacks, keep station while it has nothing to do, and come home when it
/// has other business.
pub fn npc_wing_command(w: &mut World) {
    for k in 0..w.kinds.ships.len() {
        let i = w.kinds.ships[k] as usize;
        let e = &w.entities[i];
        let Some(s) = escort_of(w, &e.c) else { continue };
        let Some(current) = s.command else { continue };
        if s.bay_fighter.is_none() || s.returning
            || player_escorts::marker_of(w, &e.c).is_some() { // player-escorts-track hook
            continue;
        }
        let Some(carrier) = escort_parent(w, &e.c).filter(|&p| p != e.uuid).and_then(|p| w.get(p)) else { continue };
        if command_of(w, &carrier.c).is_some() {
            continue;
        }
        let (Some(npc), Some(target)) = (npc::npc_of(w, &carrier.c), carrier.c.target) else { continue };
        let victim = target.filter(|&t| npc.mode == Some(NpcMode::Attack) && w.index_of(t).is_some());
        let desired = if victim.is_some() {
            EscortCommand { target: victim, ..EscortCommand::of(Command::Attack) }
        } else if matches!(npc.mode, None | Some(NpcMode::Attack)) {
            EscortCommand::of(Command::Formation)
        } else {
            EscortCommand::of(Command::ReturnToBay)
        };
        if current.command != desired.command || current.target != desired.target {
            escort_mut(w, i).command = Some(desired);
        }
    }
}

/// TS `OutOfAmmoFighterSystem`.
pub fn out_of_ammo_fighter(w: &mut World, data: &Data) {
    if !data.ship_runs_away.iter().any(|&r| r) {
        return;
    }
    for k in 0..w.kinds.ships.len() {
        let i = w.kinds.ships[k] as usize;
        let c = &w.entities[i].c;
        let Some(s) = escort_of(w, c) else { continue };
        let Some(cmd) = s.command else { continue };
        if s.bay_fighter.is_none() || cmd.command == Command::ReturnToBay
            || !data.ship_runs_away[c.ship.expect("a fighter's shïp") as usize] {
            continue;
        }
        let Some(p) = w.parts(c) else { continue };
        if crate::systems::ai2::decide::out_of_ammo(data, p, w.spill()) {
            escort_mut(w, i).command = Some(EscortCommand::of(Command::ReturnToBay));
        }
    }
}

/// TS `ReturnHomeSupersededSystem`: a returning fighter given another order
/// rejoins its carrier's formation (in uuid order: each takes the next slot).
pub fn return_home_superseded(w: &mut World, data: &Data) {
    if !w.escort.slots().iter().any(|s| s.returning) {
        return;
    }
    let mut superseded: Vec<(Uuid, usize)> = Vec::new();
    for &i in &w.kinds.ships {
        let e = &w.entities[i as usize];
        let Some(s) = escort_of(w, &e.c) else { continue };
        if s.returning && s.command.is_some_and(|c| c.command != Command::ReturnToBay) {
            superseded.push((e.uuid, i as usize));
        }
    }
    superseded.sort_by(|a, b| data.uuid_cmp(a.0, b.0));
    for (uuid, i) in superseded {
        let c = &w.entities[i].c;
        let leader = bays::fighter_home(w, c).or_else(|| escort_parent(w, c));
        bays::cancel_return_home(w, i);
        let Some(leader) = leader.filter(|&l| l != uuid) else { continue };
        if formation_of(w, &w.entities[i].c).is_some() {
            continue;
        }
        let slot = next_formation_slot(w, leader);
        escort_mut(w, i).formation =
            Some(Formation { leader, slot, rcs: None, carried: false, joining: false });
    }
}

// ------------------------------------------------------------ EscortCommandBehaviorSystem

const DEFEND_RADIUS: f64 = 1000.0;
const ESCORT_RUN_THRUST_TOLERANCE: f64 = 0.25;
const ESCORT_FIRE_RANGE: f64 = 1200.0;
const ESCORT_ATTACK_STANDOFF: f64 = 250.0;
const HOLD_STOPPED_SPEED: f64 = 5.0;
/// npc_steering.ts `ARRIVE_GOAL_PULL_FRACTION`.
const GOAL_PULL_FRACTION: f64 = 0.25;

/// npc_steering.ts `steerBuzz` (inertial): a run straight at `goal`, the
/// sideways drift taken out.
pub fn steer_buzz(ms: &mut MovementState, speed: f64, goal: Position, thrust_tolerance: f64) {
    let to_goal = goal.subtract(ms.position.v);
    ms.turn_back = false;
    if to_goal.v.length() < 1e-6 {
        ms.set_turn_to(Some(Angle::new(ms.rotation.angle)));
        ms.accelerating = 1.0;
        return;
    }
    let mut heading = to_goal.v.angle();
    let pull = GOAL_PULL_FRACTION * speed;
    let aim = npc::pos_normalize(to_goal, speed).subtract(ms.velocity).add(npc::pos_normalize(to_goal, pull).v);
    if aim.v.length() > pull / 2.0 {
        heading = aim.v.angle();
    }
    ms.set_turn_to(Some(heading));
    let misalignment = ms.rotation.distance_to(heading).angle;
    ms.accelerating = if m::abs(misalignment) < thrust_tolerance { 1.0 } else { 0.0 };
}

/// escort_command_plugin.ts `steerHold`. `inertialess`: inertialessPhysics.
fn steer_hold(ms: &mut MovementState, acceleration: f64, delta_s: f64, inertialess: Option<npc::Steer>) {
    if let Some(p) = inertialess {
        steer::brake(ms, p.acceleration, delta_s);
        return;
    }
    let speed = ms.velocity.length();
    ms.set_turn_to(None);
    if speed <= HOLD_STOPPED_SPEED {
        ms.turn_back = false;
        ms.accelerating = 0.0;
        let budget = acceleration * RCS_ACCEL_FRACTION * delta_s;
        ms.velocity = if speed <= budget { Vec2::new(0.0, 0.0) } else { ms.velocity.normalize(speed - budget) };
        return;
    }
    ms.turn_back = true;
    ms.accelerating = 0.0;
    let reverse = ms.velocity.angle().add(m::PI);
    if m::abs(ms.rotation.distance_to(reverse).angle) < 0.4 {
        ms.accelerating = 1.0;
    }
}

/// The escort EscortCommandBehaviorSystem is visiting.
#[derive(Clone, Copy)]
struct Escort {
    i: usize,
    uuid: Uuid,
    /// `escortParent`.
    root: Option<Uuid>,
    /// The root entity's gövt.
    root_govt: Option<u16>,
    position: Position,
}

/// escort_command_plugin.ts `isHostileTo(other, otherUuid, root ?? uuid,
/// uuid)`.
fn is_hostile_to(w: &World, data: &Data, other: Uuid, oc: &Components, me: &Escort) -> bool {
    let root = me.root.unwrap_or(me.uuid);
    if crate::systems::point_defense::is_in_flock(w, other, root) {
        return false;
    }
    // isPacifiedToward: an npc with Credits may have been let go too.
    if player::aggression::pacified_from(w, oc) == Some(root) { // player-track hook
        return false;
    }
    if player::any(w) { // player track: isRecentAggressor
        if player::aggression::is_recent_aggressor(w, root, other) { // player-track hook
            return true;
        }
    }
    hostility::attacks_on_sight(w, data, other, oc, root, me.root_govt)
        || hostility::attacking(w, oc, [root, me.uuid])
        || hostility::is_fighting_flock(w, oc, root)
        || crate::systems::missions::sworn_foe(w, oc) == Some(root) // missions-track hook
}

/// The rows of HostileCandidatesQuery an escort may fight: not itself, its
/// root, disabled or exploding.
fn candidates<'a>(w: &'a World, me: &Escort) -> impl Iterator<Item = (Uuid, &'a Components, Position)> + use<'a> {
    let me = *me;
    w.kinds.ships.iter().filter_map(move |&i| {
        let e = &w.entities[i as usize];
        let ms = e.c.movement.as_ref()?;
        if e.c.ship.is_none() || e.uuid == me.uuid || Some(e.uuid) == me.root || e.c.disabled.is_some()
            || e.c.exploding.is_some() {
            return None;
        }
        Some((e.uuid, &e.c, ms.position))
    })
}

/// escort_command_plugin.ts `nearestHostile`.
fn nearest_hostile(w: &World, data: &Data, me: &Escort, radius: Option<f64>) -> Option<Uuid> {
    let r2 = radius.map(|r| r * r);
    let mut best: Option<(Uuid, f64)> = None;
    for (u, c, p) in candidates(w, me) {
        let d2 = p.subtract(me.position.v).v.length_squared();
        if r2.is_some_and(|r2| d2 > r2) {
            continue;
        }
        if let Some((bu, bd2)) = best {
            if d2 > bd2 || (d2 == bd2 && data.uuid_cmp(u, bu) != std::cmp::Ordering::Less) {
                continue;
            }
        }
        if is_hostile_to(w, data, u, c, me) {
            best = Some((u, d2));
        }
    }
    best.map(|(u, _)| u)
}

/// escort_command_plugin.ts `generalAttackVictim`.
fn general_attack_victim(w: &World, data: &Data, current: Option<Uuid>, me: &Escort) -> Option<Uuid> {
    let engaged = current.filter(|&c| Some(c) != me.root && c != me.uuid).and_then(|c| w.get(c))
        .filter(|e| e.c.movement.is_some() && e.c.exploding.is_none());
    if let Some(e) = engaged {
        if e.c.disabled.is_none() && is_hostile_to(w, data, e.uuid, &e.c, me) {
            return current;
        }
    }
    nearest_hostile(w, data, me, None).or(if engaged.is_some_and(|e| e.c.disabled.is_some()) { current } else { None })
}

fn slots_of(w: &mut World, i: usize) -> &mut [WeaponSlot] {
    let h = w.entities[i].c.parts.expect("escort parts");
    let (p, spill) = w.ship_parts.split(h);
    p.state_mut(spill).expect("escort WeaponsState")
}

fn cease_fire(w: &mut World, i: usize) {
    for s in slots_of(w, i) {
        s.firing = false;
    }
}

/// Engages `victim` (it is there, with a MovementState): `target.target =
/// victim; steerAttack(...); fireAt(victim)`.
fn engage(w: &mut World, data: &Data, me: &Escort, victim: Uuid) {
    let prey = w.get(victim).and_then(|e| e.c.movement).expect("a victim's MovementState");
    let goal = prey.position;
    let dt = w.time.delta_s;
    let c = &mut w.entities[me.i].c;
    c.target = Some(Some(victim));
    let physics = c.parts.and_then(|h| w.ship_parts.get(h).ship_physics.as_ref());
    if let Some(p) = steer::inertialess_physics(c.physics.as_ref(), physics) {
        // One with a suicide wëap flies into its victim.
        let suicide = npc::shortest_suicide_reach(data, slots_of(w, me.i)).is_some();
        let ms = w.entities[me.i].c.movement.as_mut().unwrap();
        let heading = goal.subtract(ms.position.v).v.angle();
        steer::fly_to_standoff(ms, Position::new(goal.x(), goal.y()), &p, dt, Some(prey.velocity),
            if suicide { 0.0 } else { ESCORT_ATTACK_STANDOFF }, Some(heading));
        aim_at(w, data, me, victim, goal);
        return;
    }
    // `movementPhysics?.maxVelocity ?? physics.speed`.
    let speed = match c.physics.as_ref() {
        Some(p) => p.max_velocity,
        None => {
            let h = c.parts.expect("escort parts");
            w.ship_parts.get(h).ship_physics.as_ref().expect("escort ShipPhysics").speed()
        }
    };
    steer_buzz(c.movement.as_mut().unwrap(), speed, Position::new(goal.x(), goal.y()), ESCORT_RUN_THRUST_TOLERANCE);
    aim_at(w, data, me, victim, goal);
}

/// EscortCommandBehaviorSystem's `fireAt(victim)`, who is at `goal`.
fn aim_at(w: &mut World, data: &Data, me: &Escort, victim: Uuid, goal: Position) {
    let d2 = goal.subtract(me.position.v).v.length_squared();
    let in_range = d2 <= ESCORT_FIRE_RANGE * ESCORT_FIRE_RANGE;
    for s in slots_of(w, me.i).iter_mut().filter(|s| !data.is_missing(s.weapon)) {
        s.target = Some(victim);
        s.firing = in_range && npc::suicide_in_reach(data, s, d2);
    }
}

/// escort_command_plugin.ts `formationTurretKind`.
#[derive(Clone, Copy, PartialEq, Eq)]
enum Turret {
    Full,
    Front,
    Rear,
}

/// escort_command_plugin.ts `inFrontQuadrant`.
fn in_front_quadrant(ms: &MovementState, target: Position) -> bool {
    let to = Vec2::new(wrap_nearest_delta(target.x() - ms.position.x()),
        wrap_nearest_delta(target.y() - ms.position.y()));
    if to.length_squared() < 1e-12 {
        return true;
    }
    m::abs(Angle::new(ms.rotation.angle).distance_to(to.angle()).angle) < m::PI / 4.0
}

/// escort_command_plugin.ts `inRearQuadrant`.
fn in_rear_quadrant(ms: &MovementState, target: Position) -> bool {
    if target.subtract(ms.position.v).v.length_squared() < 1e-12 {
        return false;
    }
    weapons::get_quadrant(ms.position, ms.rotation, target) == 2
}

/// The turrets of an escort flying formation: each picks its own victim.
/// (A player's EscortOrders may hold them to the player's own target.)
fn formation_turrets(w: &mut World, data: &Data, me: &Escort) {
    let only = player_escorts::orders::restricted_to(w, me.root); // player-escorts-track hook
    let c = &w.entities[me.i].c;
    let ms = c.movement.unwrap();
    let ship_blind = c.ship.map_or([false; 3], |s| data.ship_blind_spots[s as usize]);
    let n = slots_of(w, me.i).len();
    for k in 0..n {
        let wd = &data.weapons[slots_of(w, me.i)[k].weapon as usize];
        let kind = match (wd.kind, wd.guidance) {
            (WeaponType::Projectile, GuidanceKind::Turret) | (WeaponType::Beam, GuidanceKind::BeamTurret) => Turret::Full,
            (WeaponType::Projectile, GuidanceKind::FrontQuadrant) => Turret::Front,
            (WeaponType::Projectile, GuidanceKind::RearQuadrant) => Turret::Rear,
            _ => {
                slots_of(w, me.i)[k].firing = false;
                continue;
            }
        };
        // quadrantWeaponRange / weaponReach (a turret is no rocket).
        let range = match kind {
            Turret::Full if wd.kind == WeaponType::Beam => wd.beam.expect("beam wëap").length,
            Turret::Full => wd.speed * (wd.shot_duration / 1000.0) + wd.prox_radius,
            _ => wd.speed * wd.shot_duration / 1000.0,
        };
        let range2 = range * range;
        let mut best: Option<(Uuid, f64)> = None;
        for (u, oc, p) in candidates(w, me) {
            if only.is_some_and(|only| Some(u) != only) { // player-escorts-track hook
                continue;
            }
            let d2 = p.subtract(ms.position.v).v.length_squared();
            if d2 > range2 {
                continue;
            }
            if let Some((bu, bd2)) = best {
                if d2 > bd2 || (d2 == bd2 && data.uuid_cmp(u, bu) != std::cmp::Ordering::Less) {
                    continue;
                }
            }
            if kind == Turret::Front && !in_front_quadrant(&ms, p)
                || kind == Turret::Rear && !in_rear_quadrant(&ms, p) {
                continue;
            }
            // blindSpotBlocksFiring: turreted guidance only.
            if kind == Turret::Full {
                let q = weapons::get_quadrant(ms.position, ms.rotation, p);
                if ship_blind[q] || wd.turret_blind_spots[q] {
                    continue;
                }
            }
            if is_hostile_to(w, data, u, oc, me) {
                best = Some((u, d2));
            }
        }
        let chosen = best.map(|(u, _)| u);
        let s = &mut slots_of(w, me.i)[k];
        s.target = chosen.or(s.target);
        s.firing = chosen.is_some();
    }
}

/// TS `EscortCommandBehaviorSystem`: steering and fire control of a ship
/// under an escort command.
pub fn escort_command_behavior(w: &mut World, data: &Data) {
    let delta_s = w.time.delta_s;
    for k in 0..w.kinds.ships.len() {
        let i = w.kinds.ships[k] as usize;
        let e = &w.entities[i];
        let c = &e.c;
        let Some(cmd) = command_of(w, c).copied() else { continue };
        let Some(p) = w.parts(c) else { continue };
        let (Some(ms), Some(_)) = (c.movement.as_ref(), c.target) else { continue };
        let (Some(physics), Some(_)) = (p.ship_physics.as_ref(), p.weapons_state.as_ref()) else { continue };
        if c.disabled.is_some() || travel::jumping(w, c) {
            cease_fire(w, i);
            continue;
        }
        if player_escorts::landing(w, c) { // player-escorts-track hook
            cease_fire(w, i);
            continue;
        }
        let root = escort_parent(w, c);
        let me = Escort { i, uuid: e.uuid, root, root_govt: root.and_then(|r| w.get(r)).and_then(|r| r.c.govt),
            position: ms.position };
        let set = |w: &mut World, cmd: EscortCommand| escort_mut(w, i).command = Some(cmd);
        match cmd.command {
            Command::Attack => {
                let mut cmd = cmd;
                if let (false, Some(t)) = (cmd.untargeted, cmd.target) {
                    let victim = w.get(t).filter(|v| v.c.movement.is_some() && v.c.exploding.is_none());
                    if victim.is_some_and(|v| v.c.disabled.is_none()) {
                        engage(w, data, &me, t);
                        continue;
                    }
                    if victim.is_none() && crate::systems::missions::mission_ship(w, &w.entities[i].c).is_some() {
                        // standDown of a mission's escort. missions-track hook
                        escort_mut(w, i).command = None;
                        w.entities[i].c.target = Some(None);
                        cease_fire(w, i);
                        continue;
                    }
                    cmd.untargeted = true;
                    if victim.is_none() {
                        cmd.target = None;
                    } else {
                        cmd.named = cmd.target;
                    }
                }
                let victim = general_attack_victim(w, data, cmd.target, &me)
                    .filter(|&v| w.get(v).is_some_and(|v| v.c.movement.is_some()));
                cmd.target = victim;
                if let Some(v) = victim {
                    cmd.untargeted = true;
                    set(w, cmd);
                    engage(w, data, &me, v);
                    continue;
                }
                set(w, cmd);
                w.entities[i].c.target = Some(None);
            }
            Command::Defend => {
                let mut cmd = cmd;
                let holds = cmd.target.and_then(|t| w.get(t)).is_some_and(|v| v.c.disabled.is_none()
                    && v.c.exploding.is_none() && is_hostile_to(w, data, v.uuid, &v.c, &me));
                if !holds {
                    cmd.target = nearest_hostile(w, data, &me, Some(DEFEND_RADIUS));
                }
                cmd.target = cmd.target.filter(|&t| w.get(t).is_some_and(|v| v.c.movement.is_some()));
                set(w, cmd);
                if let Some(t) = cmd.target {
                    engage(w, data, &me, t);
                    continue;
                }
                w.entities[i].c.target = Some(None);
            }
            Command::HoldPosition => {
                let acceleration = physics.acceleration();
                let inertialess = steer::inertialess_physics(c.physics.as_ref(), Some(physics));
                steer_hold(w.entities[i].c.movement.as_mut().unwrap(), acceleration, delta_s, inertialess);
                cease_fire(w, i);
                continue;
            }
            Command::ReturnToBay => {
                let s = escort_mut(w, i);
                if s.bay_fighter.is_none() {
                    // standDown: no bay to go to.
                    let mission = crate::systems::missions::mission_ship(w, &w.entities[i].c).is_some();
                    escort_mut(w, i).command = // missions-track hook
                        if mission { None } else { Some(EscortCommand::of(Command::Formation)) };
                    cease_fire(w, i);
                    continue;
                }
                if s.formation.is_none() {
                    continue;
                }
                escort_mut(w, i).formation = None;
                bays::start_return_home(w, i);
                cease_fire(w, i);
                continue;
            }
            Command::Formation => {}
        }
        formation_turrets(w, data, &me);
    }
}

// ------------------------------------------------------------ step

/// One tick of the escorts stage, the union: the ai2 stage's step
/// (crate::systems::ai2::step) with the escort and bay systems at their TS
/// places (`SYSTEM_ORDER_ESCORTS`). A scene that can have neither
/// (`EscortData::any`) runs the ai2 stage's step as it is.
///
/// Three of its fusions meet a new system here:
/// - `npc_block` (decision, steering, fire control in one pass): never used.
///   A follower's decision reads whether its LEADER is departing or jumping,
///   and a fleeing or attacking leader's steering starts or ends such a
///   state in the same tick, so the systems run one after the other
///   (`ai2::npc_passes`), with NpcWingCommand, OutOfAmmoFighter,
///   ReturnHomeSuperseded and EscortCommandBehavior in their place.
/// - `travel_block`: FormationCarrySystem reads the leader's velocity after
///   GravitySystem, so the block is cut there (`travel_block_split`).
/// - `movement_and_hulls`: BayDockRange runs between MovementSystem and the
///   hull poses, and reads neither hulls nor what posing writes; a fighter
///   it docks is gone, posed or not. So after the block is the same.
pub fn step(w: &mut World, data: &Data) {
    use crate::systems::*;
    use crate::systems::travel as tr;
    if !w.flags.has(Flags::ESCORTS) {
        return ai2::step(w, data);
    }
    sys!("time_system", time::time_system(w));
    sys!("head_providers", providers::head_providers(w, data));
    sys!("planet_providers", tr::planet_providers(w));
    sys!("exploding_finished_system", combat::exploding_finished_system(w));
    sys!("weapons_component_provider", providers::weapons_component_provider(w));
    sys!("ship_point_defense_vulnerability", point_defense::ship_point_defense_vulnerability(w, data));
    sys!("projectile_lifespan_system", projectiles::projectile_lifespan_system(w, data));
    if !data.ai2.stellars.is_empty() {
        sys!("stellar_fire_control_system", ai2::stellar::stellar_fire_control_system(w, data));
    }
    sys!("active_secondary_provider", ship::active_secondary_provider(w));
    sys!("fold_systems", player::fold_systems(w, data)); // player-track hook
    sys!("weapons_system", weapons::weapons_system(w, data));
    sys!("outfit_weapon_jamming_providers", ship::outfit_weapon_jamming_providers(w));
    sys!("disable_credit_system", ai2::credit::disable_credit_system(w, data));
    sys!("missile_jamming_system", projectiles::missile_jamming_system(w, data));
    sys!("projectile_guidance_system", projectiles::projectile_guidance_system(w));
    sys!("upkeep_block", ship::upkeep_block(w, data));
    sys!("aggression_sweep_system", player::aggression::aggression_sweep_system(w)); // player-track hook
    sys!("drop_cloaked_target_system", cloak::drop_cloaked_target_system(w));
    sys!("drop_exploding_target_system", combat::drop_exploding_target_system(w));
    sys!("beam_reset_system", beams::beam_reset_system(w));
    sys!("return_to_base", bays::return_to_base(w));
    sys!("return_vulnerability", bays::return_vulnerability(w));
    sys!("orphaned_player_fighter", player_escorts::before_orphans(w, data)); // player-escorts-track hook
    sys!("orphaned_bay_fighter_ai", bays::orphaned_bay_fighter_ai(w));
    sys!("escort_command_propagation", escort_command_propagation(w));
    sys!("nav_block", player::nav::nav_block(w, data)); // player-track hook
    if data.ai2.legacy {
        sys!("legacy_ai", ai2::legacy::legacy_ai(w, data));
    }
    // NpcDecisionSystem ... NpcFireControlSystem.
    sys!("npc_passes", ai2::npc_passes(w, data, |w| {
        npc_wing_command(w);
        out_of_ammo_fighter(w, data);
        return_home_superseded(w, data);
        escort_command_behavior(w, data);
    }));
    sys!("assist_behavior_system", ai2::assist::assist_behavior_system(w, data));
    sys!("npc_respawn_system", spawn::npc_respawn_system(w, data));
    sys!("reinforcement_arrival_system", encounters::reinforcement_arrival_system(w, data));
    sys!("defense_fleet_system", encounters::defense_fleet_system(w, data));
    sys!("mission_ship_systems", missions::step_systems(w, data)); // missions-track hook
    sys!("mark_player_escorts_etc", player_escorts::before_formation(w, data)); // player-escorts-track hook
    sys!("formation_system", formation::formation_system(w, data));
    sys!("escort_landing_system", player_escorts::escort_landing_system(w, data)); // player-escorts-track hook
    sys!("ionization_disable_block", ship::ionization_disable_block(w, data));
    sys!("jump_disable_cancel_system", tr::jump_disable_cancel_system(w));
    sys!("blast_end_system", combat::blast_end_system(w, data));
    sys!("asteroid_block", asteroids::asteroid_block(w, data));
    // ShipCargoProvider, JumpSequenceSystem ... GravitySystem, then these
    // two, then DisabledMovementSystem.
    sys!("autopilot_system", player::nav::autopilot_system(w, data)); // player-track hook
    sys!("control_player_ship", player::control::control_player_ship(w)); // player-track hook
    sys!("travel_block", tr::travel_block_split(w, data, |w| {
        formation::formation_carry_system(w);
        bays::bay_launch_brake_system(w);
    }));
    sys!("movement_and_hulls", combat::movement_and_hulls(w, data));
    sys!("bay_dock_range", bays::bay_dock_range_system(w, data));
    sys!("stellar_auto_clearance_system", player::nav::stellar_auto_clearance_system(w, data)); // player-track hook
    sys!("beam_system", beams::beam_system(w, data));
    sys!("update_rest_hulls", combat::update_rest_hulls(w));
    sys!("collision_system", combat::collision_system(w, data));
    sys!("projectile_proximity_fuse_system", combat::projectile_proximity_fuse_system(w, data));
    sys!("beam_damage_system", beams::beam_damage_system(w, data));
    sys!("shield_flash_end_system", ionization::shield_flash_end_system(w));
}
