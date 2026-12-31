//! Ships flown by players (wave 4, track P; rust/README.md "Player stage"):
//! the `player` stage's step, its load checks, and who is on a player's side.
//!
//! - `input`: `inputs.json`'s records, what each input does to the ship;
//! - `control`: ShipControlEvent / HeldControlEvent handlers, ControlPlayerShip,
//!   the afterburner, PlayerDeathSystem;
//! - `nav`: stellar targets, landing, the autopilot, jump routes and jumps,
//!   wormholes and gates;
//! - `ship`: the target keys, the cloak, self destruct, bombs; `cargo`: the
//!   hold (jettison, jünk);
//! - `hail`: the hail dialog's actions: help, bribes, haggling, tribute;
//! - `board`: boarding, plundering and taking a hulk; `outfits`: a ship whose
//!   outfits change in flight;
//! - `aggression`: AggressionComponent, pacified NPCs, stray fire, the police;
//! - `world_input`: ships that come and go, the room's seed, rules and speed;
//! - `turned_away`: who of a fleet falls with whom;
//! - `plunder`: what an NPC plunderer spares and takes of a pilot's ship.
//!
//! Every hook in another module asks `any(w)` first: a world without players
//! pays a length test.

pub mod aggression;
pub mod arrival;
pub mod board;
pub mod cargo;
pub mod control;
pub mod hail;
pub mod input;
pub mod nav;
pub mod outfits;
pub mod own_fleet;
pub mod plunder;
pub mod turned_away;
pub mod ship;
pub mod world_input;

use crate::flags::Flags;
use crate::reused::{CallsNo, Id, PeerNo, SpobNo, Table};
use crate::components::*;
use crate::data::{Data, Stage};
use crate::events::Event;
use crate::groups::PlayerState;
use crate::systems::hostility::flock_parent;
use crate::world::{Uuid, World};
use serde_json::Value;

/// controls.ts `ControlAction`, in its order: an action's index is its bit in
/// `Controls`.
pub const ACTIONS: [&str; 79] = [
    "accelerate", "turnRight", "turnLeft", "reverse", "pointTo", "firePrimary", "fireSecondary", "resetSecondary",
    "nextTarget", "friendlyTarget", "escortTarget", "nearestTarget", "nextSecondary", "previousSecondary",
    "afterburner", "cloak", "selfDestruct", "hail", "board", "plunderCargo", "plunderCredits", "plunderFuel",
    "plunderAmmo", "plunderCapture", "plunderDone", "plunderOfferOnly", "debugGiveCredits", "debugClearRecord",
    "escorts", "holdPosition", "attack", "defend", "formation", "returnToBay", "escortRestrictFire",
    "escortSelectFighters", "escortSelectMedium", "escortSelectWarships", "escortSelectFreighters", "map",
    "smallMap", "hyperjump", "resetNav", "selectStellar1", "selectStellar2", "selectStellar3", "selectStellar4",
    "selectStellar5", "selectStellar6", "selectStellar7", "selectStellar8", "selectStellar9", "land", "tradeCenter",
    "shipyard", "outfitter", "missionBBS", "bar", "up", "down", "left", "right", "sell", "buy", "depart", "recharge",
    "hire", "news", "gamble", "accept", "properties", "missions", "fullscreen", "uiScaleUp", "uiScaleDown",
    "globalScaleUp", "globalScaleDown", "resetScale", "toggleFpsMeter",
];

/// The bit of the action named `name` (compile time: an unknown name fails
/// the build).
const fn action(name: &str) -> u128 {
    let mut i = 0;
    while i < ACTIONS.len() {
        let (a, b) = (ACTIONS[i].as_bytes(), name.as_bytes());
        let mut k = 0;
        while k < a.len() && k < b.len() && a[k] == b[k] {
            k += 1;
        }
        if k == a.len() && k == b.len() {
            return 1 << i;
        }
        i += 1;
    }
    panic!("no such ControlAction")
}

/// Action bits (`Controls`).
pub mod key {
    use super::action;
    pub const ACCELERATE: u128 = action("accelerate");
    pub const TURN_RIGHT: u128 = action("turnRight");
    pub const TURN_LEFT: u128 = action("turnLeft");
    pub const REVERSE: u128 = action("reverse");
    pub const POINT_TO: u128 = action("pointTo");
    pub const FIRE_PRIMARY: u128 = action("firePrimary");
    pub const FIRE_SECONDARY: u128 = action("fireSecondary");
    pub const RESET_SECONDARY: u128 = action("resetSecondary");
    pub const NEXT_SECONDARY: u128 = action("nextSecondary");
    pub const PREVIOUS_SECONDARY: u128 = action("previousSecondary");
    pub const AFTERBURNER: u128 = action("afterburner");
    pub const HYPERJUMP: u128 = action("hyperjump");
    pub const RESET_NAV: u128 = action("resetNav");
    pub const LAND: u128 = action("land");
    /// `selectStellar1` .. `selectStellar9`.
    pub const SELECT_STELLAR: u128 = action("selectStellar1") * 0x1ff;
    pub const NEXT_TARGET: u128 = action("nextTarget");
    pub const ESCORT_TARGET: u128 = action("escortTarget");
    pub const NEAREST_TARGET: u128 = action("nearestTarget");
    pub const CLOAK: u128 = action("cloak");
    pub const SELF_DESTRUCT: u128 = action("selfDestruct");
    pub const DEBUG_GIVE_CREDITS: u128 = action("debugGiveCredits");
    pub const DEBUG_CLEAR_RECORD: u128 = action("debugClearRecord");
    /// Actions no simulation system reads: the client acts on them (menus,
    /// dialogs, the map, the display). They are held like any other.
    pub const CLIENTS: u128 = action("friendlyTarget") | action("hail") | action("map") | action("smallMap")
        // From tradeCenter to the end of the list.
        | (action("toggleFpsMeter") * 2 - action("tradeCenter"));
    pub const BOARD: u128 = action("board");
    pub const PLUNDER_CARGO: u128 = action("plunderCargo");
    pub const PLUNDER_CREDITS: u128 = action("plunderCredits");
    pub const PLUNDER_FUEL: u128 = action("plunderFuel");
    pub const PLUNDER_AMMO: u128 = action("plunderAmmo");
    pub const PLUNDER_CAPTURE: u128 = action("plunderCapture");
    pub const PLUNDER_DONE: u128 = action("plunderDone");
    pub const PLUNDER_OFFER_ONLY: u128 = action("plunderOfferOnly");
    /// autopilot_state.ts `AUTOPILOT_CANCEL_ACTIONS`.
    pub const CANCELS_AUTOPILOT: u128 = ACCELERATE | TURN_LEFT | TURN_RIGHT | REVERSE | POINT_TO | LAND | HYPERJUMP
        | AFTERBURNER | BOARD;
    /// The actions this stage handles. Any other is refused at load
    /// (`input::load`): whoever ports a handler adds its bits here.
    pub const HANDLED: u128 = ACCELERATE | TURN_RIGHT | TURN_LEFT | REVERSE | POINT_TO | FIRE_PRIMARY
        | FIRE_SECONDARY | RESET_SECONDARY | NEXT_SECONDARY | PREVIOUS_SECONDARY | AFTERBURNER
        | HYPERJUMP | RESET_NAV | LAND | SELECT_STELLAR | NEXT_TARGET | ESCORT_TARGET | NEAREST_TARGET | CLOAK
        | SELF_DESTRUCT | DEBUG_GIVE_CREDITS | DEBUG_CLEAR_RECORD | CLIENTS
        // board .. plunderOfferOnly
        | (PLUNDER_OFFER_ONLY * 2 - BOARD);
    // ---- player-escorts track
    pub const ATTACK: u128 = action("attack");
    pub const DEFEND: u128 = action("defend");
    pub const FORMATION: u128 = action("formation");
    pub const HOLD_POSITION: u128 = action("holdPosition");
    pub const RETURN_TO_BAY: u128 = action("returnToBay");
    pub const ESCORT_RESTRICT_FIRE: u128 = action("escortRestrictFire");
    pub const ESCORT_SELECT_FIGHTERS: u128 = action("escortSelectFighters");
    pub const ESCORT_SELECT_MEDIUM: u128 = action("escortSelectMedium");
    pub const ESCORT_SELECT_WARSHIPS: u128 = action("escortSelectWarships");
    pub const ESCORT_SELECT_FREIGHTERS: u128 = action("escortSelectFreighters");
    /// ... and the orders the player_escorts stage handles.
    pub const ORDERS: u128 = ATTACK | DEFEND | FORMATION | HOLD_POSITION | RETURN_TO_BAY | ESCORT_RESTRICT_FIRE
        | ESCORT_SELECT_FIGHTERS | ESCORT_SELECT_MEDIUM | ESCORT_SELECT_WARSHIPS | ESCORT_SELECT_FREIGHTERS;
}

/// controls.ts `ControlState` (Map action -> 'start' | 'repeat' | boolean) as
/// two bit sets. A key with any truthy value is `down`; one whose value is
/// 'start' is in `start` too. (Nothing tells 'repeat' from true, or false
/// from absent.)
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Controls {
    pub down: u128,
    pub start: u128,
}

/// A control event's `state`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum KeyState {
    Start,
    /// 'repeat' or true.
    Down,
    Up,
}

impl Controls {
    #[inline]
    pub fn down(&self, k: u128) -> bool {
        self.down & k != 0
    }
    #[inline]
    pub fn started(&self, k: u128) -> bool {
        self.start & k != 0
    }
    /// `state.set(action, value)`.
    #[inline]
    pub fn set(&mut self, k: u128, s: KeyState) {
        self.down &= !k;
        self.start &= !k;
        if s != KeyState::Up {
            self.down |= k;
        }
        if s == KeyState::Start {
            self.start |= k;
        }
    }
    /// The start of ship_control.ts `setControlEvents`: truthy -> true.
    #[inline]
    pub fn decay(&mut self) {
        self.start = 0;
    }
}

/// TS `AnalogControlState`.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Analog {
    pub heading: Option<f64>,
    pub throttle: Option<f64>,
}

/// TS `ActiveSecondaryWeapon.secondary` (null: none): a wëap, which may be one that the data lack, or that the ship has no more.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct ActiveSecondary(pub Option<Id>);

/// ShipControlTick.held: the events held back to the step's end. Applied in
/// order, so only each action's last state matters.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct HeldKeys {
    pub mask: u128,
    pub keys: Controls,
}

/// TS `ShipControlTickComponent` of one ship (`World::control_ticks`).
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct ControlTick {
    pub uuid: Uuid,
    pub pressed: u128,
    pub held: HeldKeys,
}

/// What the stage knows at load.
#[derive(Debug, Clone, Default)]
pub struct PlayerData {
    /// Peer ids (`PlayerState::peer`).
    pub peers: Table<PeerNo, String>,
    /// SystemIdResource (ReinforcementCalls' key).
    pub system_id: String,
    // ---- travel (nav.rs)
    /// Which of `GameTables::systems` this is.
    pub here: u16,
    /// This system's stellars in the data's order (the number keys).
    pub hotkeys: Vec<Uuid>,
    /// The InitialRec of the system's gövt.
    pub initial_record: f64,
    /// By `Data::travel.planets` index.
    pub stellars: Vec<nav::StellarInfo>,
    /// Spöb ids named by gates and pilots (any system's).
    pub spobs: Table<SpobNo, String>,
    /// Whether anybody can have a bomb, or its fuse, aboard (ship.rs).
    pub any_bombs: bool,
    pub board: board::BoardData,
    /// By `Data::travel.planets` index (hail.rs).
    pub planet_spobs: Vec<SpobNo>,
    /// The 'room rules' / 'room speed' entities' uuids.
    pub room_rules: Option<Uuid>,
    pub room_speed: Option<Uuid>,
    /// Their names (`TravelData::names`).
    pub room_names: [u16; 2],
    /// The sÿst's AvgShips.
    pub avg_ships: Option<f64>,
    /// The world's own entities (but its rocks, and its rules and speed, which a host may take away): no input removes them.
    pub fixtures: Vec<Uuid>,
    /// The ReinforcementCalls pilots come with: (system id, day), in Map order.
    pub calls: Table<CallsNo, Vec<(String, f64)>>,
}

impl PlayerData {
    /// The number of a spöb id, which it gets if it is new.
    pub(crate) fn spob(&mut self, id: &str) -> SpobNo {
        self.spobs.number(id.to_string())
    }
}

/// Whether the world holds a player's ship.
#[inline(always)]
pub fn any(w: &World) -> bool {
    !w.player.slots().is_empty()
}

/// `has(ControlledByComponent)`.
#[inline(always)]
pub fn controlled(c: &Components) -> bool {
    c.player.is_some()
}

/// `getEntity(uuid)?.components.has(ControlledByComponent) === true`.
#[inline]
pub fn is_controlled(w: &World, uuid: Uuid) -> bool {
    any(w) && w.get(uuid).is_some_and(|e| controlled(&e.c))
}

/// allegiance.ts `flockPlayer`: the player whose flock `uuid` is in (never a
/// player's own ship).
pub fn flock_player(w: &World, uuid: Uuid) -> Option<Uuid> {
    if !any(w) {
        return None;
    }
    flock_player_of(w, uuid, &w.get(uuid)?.c)
}

/// `flock_player` of the live entity `uuid`, whose components are `c`.
pub fn flock_player_of(w: &World, uuid: Uuid, c: &Components) -> Option<Uuid> {
    // (A walk that comes back to a ship it passed ends as one too deep does:
    // point_defense.rs MAX_FLOCK_DEPTH.)
    let (mut current, mut c) = (uuid, c);
    for _ in 0..8 {
        let parent = flock_parent(w, c).filter(|&p| p != current)?;
        c = &w.get(parent)?.c;
        if controlled(c) {
            return Some(parent);
        }
        current = parent;
    }
    None
}

/// aggression_plugin.ts `isPlayerSide` (npc_targeting.ts `isPlayerSideShip`).
#[inline]
pub fn is_player_side(w: &World, uuid: Uuid) -> bool {
    any(w) && w.get(uuid).is_some_and(|e| controlled(&e.c) || flock_player_of(w, uuid, &e.c).is_some())
}

/// npc_targeting.ts `playerSideAggressor`: whom an NPC blames for a shot of
/// `firer` from a player's side: the ship that launched it if that is still
/// able, else the firer.
pub fn player_side_aggressor(w: &World, firer: Option<Uuid>) -> Option<Uuid> {
    let firer = firer?;
    let carrier = w.get(firer).and_then(|e| e.c.source)
        .filter(|&s| w.get(s).is_some_and(|e| e.c.ship.is_some() && e.c.disabled.is_none()));
    carrier.or(Some(firer))
}

/// ship_control.ts `findControlledEntity`: the first ship of that peer.
pub fn find_controlled(w: &World, peer: PeerNo) -> Option<usize> {
    w.kinds.ships.iter().map(|&i| i as usize).find(|&i| {
        let e = &w.entities[i];
        e.c.kind != Kind::Removed && w.group::<PlayerState>(&e.c).is_some_and(|p| p.peer == Some(peer))
    })
}

/// immune_to_player.ts `immuneToPlayerPassesThrough`, for a weapon entity of
/// `group` (its firing group, else its owner) fired by `source`.
#[inline]
pub fn passes_through(w: &World, group: Option<Uuid>, source: Option<Uuid>, victim: &Components,
    victim_uuid: Uuid) -> bool {
    if !w.flags.has(Flags::IMMUNE) || !any(w) {
        return false;
    }
    passes_through_slow(w, group, source, victim, victim_uuid)
}

#[cold]
#[inline(never)]
fn passes_through_slow(w: &World, group: Option<Uuid>, source: Option<Uuid>, victim: &Components,
    victim_uuid: Uuid) -> bool {
    let immune = |c: &Components| w.group::<crate::groups::TravelState>(c)
        .is_some_and(|t| t.immune_to_player == Some(true));
    let immune_uuid = |u: Option<Uuid>| u.and_then(|u| w.get(u)).is_some_and(|e| immune(&e.c));
    if immune(victim) {
        return group.is_some_and(|g| is_controlled(w, g));
    }
    if immune_uuid(source) || immune_uuid(group) {
        return is_controlled(w, victim.firing_group.or(victim.owner).unwrap_or(victim_uuid));
    }
    false
}

/// turret_aim.ts `aimsTurretsAccurately`: a player's turrets do unless it
/// says otherwise.
#[inline(always)]
pub fn aims_turrets_accurately(w: &World, c: &Components) -> bool {
    w.group::<PlayerState>(c).is_some_and(|p| p.turret_aim.unwrap_or(true))
}

/// player/calendar.ts `dayNumber` of [year, month, day], whole numbers. A month past 12 has 30 days, one before 1 none.
pub fn day_number([year, month, day]: [f64; 3]) -> f64 {
    use crate::systems::reputation::{days_before_year, days_in_month};
    let whole = if month > 13.0 { 13.0 } else { month };
    let before: f64 = (1..13).map(f64::from).take_while(|m| *m < whole).map(|m| days_in_month(m, year)).sum();
    days_before_year(year) + before + (month - whole) * 30.0 + (day - 1.0)
}

// ------------------------------------------------------------ the step

/// One tick of the `player` stage. The events the inputs queued (each
/// player's ShipControlEvent and ControlTickEvent when they first touched its
/// controls, a DeleteEvent per ship they removed) stand ahead of StepEvent, so
/// their handlers run before every step system; what those emit lands behind
/// StepEvent.
/// The rest is the escorts stage's step, with this track's hooks.
pub fn step(w: &mut World, data: &Data) {
    if !w.events.is_empty() {
        for ev in std::mem::take(&mut w.events) {
            match ev {
                // Its ShipControlEvent, then its ControlTickEvent.
                Event::InputControl { target } => {
                    ship_control(w, data, target);
                    // (HoldControlReleasesSystem: no ShipControlTick, no hold.)
                    let Some(k) = w.control_ticks.iter().position(|t| t.uuid == target) else { continue };
                    let held = w.control_ticks.remove(k).held;
                    if held.mask != 0 {
                        // Right behind StepEvent: before anything the step emits.
                        w.events.push(Event::HeldControl { target, held });
                    }
                }
                Event::SystemMove { target, to, keep_coordinates } =>
                    crate::systems::missions::input::system_move(w, data, target, &to, keep_coordinates), // missions-track hook
                Event::Delete { uuid } => crate::systems::combat::target_removed_system(w, uuid),
                // Its WeaponsChanged comes behind StepEvent: the step is still to run on the old clocks.
                Event::OutfitsChanged { target } => outfits::outfits_changed(w, data, target),
                other => unreachable!("an input queued {:?}", other),
            }
        }
        debug_assert!(w.control_ticks.is_empty());
    }
    // SetControlledShipSystem writes the peer-local PlayerShipSelector only,
    // which no simulation system reads (PEER_LOCAL_COMPONENTS).
    crate::systems::escorts::step(w, data);
    cargo::junk_upkeep_system(w, data);
    ship::bomb_system(w, data);
}

/// The ShipControlEvent's handlers, in system order.
pub fn ship_control(w: &mut World, data: &Data, uuid: Uuid) {
    nav::attempt_landing_system(w, data, uuid, false);
    nav::select_stellar_system(w, data, uuid);
    control::control_player_weapons(w, data, uuid);
    ship::debug_cheat_system(w, uuid);
    ship::cloak_control_system(w, uuid);
    ship::choose_target_system(w, data, uuid);
    crate::systems::player_escorts::orders::escort_command_input(w, data, uuid); // player-escorts-track hook
    ship::self_destruct_system(w, uuid);
    board::boarding_gate_system(w, data, uuid);
    board::boarding_action_system(w, data, uuid);
}

/// FoldStateProvider and FoldAdvanceSystem (combat/fold_plugin.ts), before
/// WeaponsSystem: any hull that unfolds to fire.
pub fn fold_systems(w: &mut World, data: &Data) {
    if !w.flags.has(Flags::FOLDS) {
        return;
    }
    let delta_s = w.time.delta_s;
    for k in 0..w.kinds.ships.len() {
        let i = w.kinds.ships[k] as usize;
        let c = &w.entities[i].c;
        let Some(rate) = crate::systems::escorts::look_of(w, c).and_then(|s| data.ship_fold_rate[s as usize]) else { continue };
        let wants = w.parts(c).and_then(|p| p.state_in(w.spill())).map(|ws| ws.iter().any(|s| s.firing));
        let target = if c.disabled.is_none() && wants == Some(true) { 1.0 } else { 0.0 };
        let fold = w.group_or_insert::<crate::groups::ShipStatus>(i).fold.get_or_insert(0.0);
        if wants.is_none() {
            continue;
        }
        let step = rate * delta_s;
        // moveToward
        *fold = if *fold < target { detmath::js_min(target, *fold + step) } else { detmath::js_max(target, *fold - step) };
    }
}

// ------------------------------------------------------------ loading

/// The components a player's genesis ship may carry. Any other is refused by
/// name: some system that reads it for a player is not ported yet.
pub(crate) const PLAYER_COMPONENTS: &[&str] = &[
    "ActiveSecondaryWeapon", "AggressionComponent", "AnalogControl", "AnimationComponent", "Armor", "Autopilot", "Boarded", "Boarding", "BombFuses", "Cargo",
    "CloakActiveComponent", "CloakComponent",
    "CloakScannerComponent", "CollisionVulnurability", "ControlledBy", "Credits", "DamageAttribution",
    "DisabledComponent", "DominatedStellars", "FoldState", "Fuel", "GameDate", "GateArrival", "HitboxHullComponent", "HyperspaceArrival",
    "IffComponent", "Ionization", "IonizationColorComponent",
    "IsIonizedComponent", "JammingComponent", "JumpRouteComponent", "JumpSequence", "MovementPhysics", "MovementState", "MultiplayerData", "NoRespawn",
    "OutfitsStateComponent", "PendingStellarSetStrings", "PlanetTargetComponent", "ProjectileFireTime", "ReinforcementCalls", "RepairComponent", "SentHail", "Shield",
    "ShieldFlash", "Ship", "ShipControlState", "ShipData", "ShipExplodingComponent", "ShipPhysicsComponent", "StellarBribes", "StellarHaggle", "StrictPlay", "SystemVisit", "TargetComponent",
    "TargetIndexComponent", "TurretAim", "VulnerableToPD", "WeaponsComponent", "WeaponsStateComponent",
];

fn has(comps: &Value, name: &str) -> bool {
    comps.get(name).is_some()
}

/// Whether the genesis entity is a player's ship.
pub(crate) fn is_player_genesis(comps: &Value) -> bool {
    has(comps, "ControlledBy")
}

/// scene.rs: the genesis refusals of the player stage.
pub(crate) fn refuse_genesis(comps: &Value, name: &str, stage: Stage) -> Result<(), String> {
    use crate::systems::player_escorts as pe;
    let escorts = stage.has_player_escorts();
    let stage = stage.name();
    let Some(o) = comps.as_object() else { return Ok(()) };
    if is_player_genesis(comps) {
        if let Some(k) = o.keys().find(|k| !PLAYER_COMPONENTS.contains(&k.as_str())
            && !(escorts && pe::PLAYER_COMPONENTS.contains(&k.as_str()))) {
            return Err(format!("unsupported in the {} stage: player {} has {} (its systems are not \
                ported for a player's ship)", stage, name, k));
        }
        return Ok(());
    }
    for n in ["Credits", "ActiveSecondaryWeapon", "StrictPlay", "NoRespawn", "TurretAim", "AggressionComponent",
        "ReinforcementCalls"] {
        if o.contains_key(n) {
            return Err(format!("unsupported in the {} stage: {} has {} without ControlledBy", stage, name, n));
        }
    }
    for n in crate::systems::escorts::UNSUPPORTED_GENESIS_ESCORTS {
        // (FoldState: nav::load_genesis)
        if *n != "FoldState" && o.contains_key(*n) && !(escorts && pe::ESCORT_COMPONENTS.contains(n)) {
            return Err(format!("unsupported in the {} stage: entity {} has {} (its systems are not \
                in the slice)", stage, name, n));
        }
    }
    Ok(())
}

/// `ShipControlState`: the keys as they were told last, those let go too. (Which of them the engine knows, `input::parse` says.)
fn parse_controls(v: &Value, name: &str) -> Result<Controls, String> {
    let mut keys = Controls::default();
    for e in v.as_array().ok_or_else(|| format!("{name}: ShipControlState {v}"))? {
        let k = e[0].as_str().and_then(|a| ACTIONS.iter().position(|b| *b == a)).filter(|k| (key::HANDLED | key::ORDERS) >> k & 1 == 1)
            .ok_or_else(|| format!("unsupported: {name}: ShipControlState of the action {}", e[0]))?;
        keys.set(1 << k, input::key_state(&e[1])?);
    }
    Ok(keys)
}

/// `AnalogControl`.
fn parse_analog(v: &Value, name: &str) -> Result<Analog, String> {
    let of = |k: &str| match &v[k] {
        Value::Null => Ok(None),
        n => n.as_f64().map(Some).ok_or_else(|| format!("{name}: AnalogControl.{k} {n}")),
    };
    Ok(Analog { heading: of("heading")?, throttle: of("throttle")? })
}

/// The PlayerState of a genesis ship with ControlledBy.
pub(crate) fn parse_genesis(w: &mut World, i: usize, comps: &Value, name: &str, data: &mut Data) -> Result<(), String> {
    if !is_player_genesis(comps) {
        return Ok(());
    }
    let peer = comps["ControlledBy"]["peerId"].as_str().ok_or_else(|| format!("{}: ControlledBy.peerId", name))?;
    if comps["MultiplayerData"]["owner"].as_str() != Some(peer) {
        return Err(format!("unsupported in the player stage: player {}'s MultiplayerData.owner is not its peer {}",
            name, peer));
    }
    let index = data.peer(peer);
    let secondary = match comps.get("ActiveSecondaryWeapon").map(|v| &v["secondary"]) {
        // ActiveSecondaryProvider: provided on its first step.
        None => None,
        Some(Value::Null) => Some(ActiveSecondary(None)),
        Some(Value::String(id)) => Some(ActiveSecondary(Some(data.id(data.weapon_index(id), id)))),
        Some(other) => return Err(format!("{}: ActiveSecondaryWeapon {}", name, other)),
    };
    let marker = |n: &str| has(comps, n).then_some(true);
    *w.group_or_insert::<PlayerState>(i) = PlayerState {
        peer: Some(index),
        active_secondary: secondary,
        turret_aim: match comps.get("TurretAim") {
            None => None,
            Some(v) => Some(v["accurate"].as_bool().ok_or_else(|| format!("{}: TurretAim", name))?),
        },
        strict: marker("StrictPlay"),
        // (-1: none. choose_target_system counts on from it.)
        target_index: match comps["TargetIndexComponent"]["index"].as_f64() {
            Some(i) if !(-1.0..=i32::MAX as f64).contains(&i) || i.fract() != 0.0 =>
                return Err(format!("{}: TargetIndexComponent.index {}", name, i)),
            i => i.map(|i| i as i32),
        },
        no_respawn: marker("NoRespawn"),
        credits: match comps.get("Credits") {
            None => None,
            Some(v) => Some(v["credits"].as_f64().ok_or_else(|| format!("{}: Credits", name))?),
        },
        controls: comps.get("ShipControlState").map(|v| parse_controls(v, name)).transpose()?,
        analog: comps.get("AnalogControl").map(|v| parse_analog(v, name)).transpose()?,
        ..<PlayerState as crate::groups::Group>::EMPTY
    };
    Ok(())
}

/// Load-time checks once everything is in place: what a player's presence
/// would make another track's system do that is not ported.
pub(crate) fn check_genesis(w: &World, data: &Data) -> Result<(), String> {
    let bad = |what: String| Err(format!("unsupported in the {} stage: {}", data.stage.name(), what));
    let escorts = data.stage.has_player_escorts(); // player-escorts track
    for e in &w.entities {
        let name = data.format_uuid(e.uuid);
        if e.c.kind != Kind::Ship {
            continue;
        }
        let parts = w.parts(&e.c).unwrap_or(&ShipParts::EMPTY);
        if !controlled(&e.c) {
            // A player's escort, fighter or wing (track E).
            if flock_player(w, e.uuid).is_some() && !escorts {
                return bad(format!("{} is in a player's flock (Formation / Owner / FiringGroup)", name));
            }
            if escorts { // player-escorts track
                crate::systems::player_escorts::check_hold(w, data, e, &name)?;
            }
            continue;
        }
        for (what, there) in [("MovementState", e.c.movement.is_some()), ("MovementPhysics", e.c.physics.is_some()),
            ("ShipPhysicsComponent", parts.ship_physics.is_some()), ("Fuel", parts.fuel.is_some()),
            ("ActiveSecondaryWeapon", w.group::<PlayerState>(&e.c).is_some_and(|p| p.active_secondary.is_some()))] {
            if !there {
                return Err(format!("{}: a player without {} (the slice's providers did not run?)", name, what));
            }
        }
        // The mission cargo rules act on a player's hold only.
        let owned = |k: &str| !data.stage.has_missions() && k.starts_with("mission:"); // missions-track hook
        for &(k, _) in parts.cargo_in(w.spill()).into_iter().flatten() {
            let k = &data.cargo_keys[k];
            if owned(k) {
                return bad(format!("player {} carries {} (missions)", name, k));
            }
        }
        for &(o, _) in parts.outfits_in(w.spill()).into_iter().flatten() {
            // It may scoop what a rock leaves.
            if data.mining_scoop.get(o as usize) == Some(&true) {
                for k in data.encounters.asteroids.iter().filter_map(|a| a.yield_key) {
                    let k = &data.cargo_keys[k];
                    if owned(k) {
                        return bad(format!("player {} can scoop {} (missions)", name, k));
                    }
                }
            }
        }
        for s in parts.state_in(w.spill()).into_iter().flatten() {
            let wd = &data.weapons[s.weapon as usize];
            if wd.kind == crate::data::WeaponType::Bay && !escorts {
                return bad(format!("player {} mounts the fighter bay {} (track E)", name, wd.id));
            }
        }
    }
    outfits::check_genesis(w, data)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_press_is_a_start_for_one_event() {
        let mut c = Controls::default();
        c.set(key::NEXT_SECONDARY, KeyState::Start);
        assert!(c.down(key::NEXT_SECONDARY) && c.started(key::NEXT_SECONDARY));
        c.decay();
        assert!(c.down(key::NEXT_SECONDARY) && !c.started(key::NEXT_SECONDARY));
        c.set(key::NEXT_SECONDARY, KeyState::Up);
        assert_eq!(c, Controls::default());
        c.set(key::NEXT_SECONDARY, KeyState::Start);
        c.set(key::NEXT_SECONDARY, KeyState::Down);
        assert!(!c.started(key::NEXT_SECONDARY));
        assert_eq!(action("toggleFpsMeter"), 1 << 78);
    }
}
