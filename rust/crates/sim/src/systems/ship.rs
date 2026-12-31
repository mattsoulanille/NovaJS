//! Ship and outfit state (rust/README.md "Ship stage"). Ports of
//!
//! - ship/ship_plugin.ts: `deriveShipPhysics` / `refreshShipPhysics` /
//!   `sameShipPhysics`, ShipPhysicsProvider, `reconcileStat` (the Shield /
//!   Armor / Fuel providers' bounds), ShipFuelProvider (`shipFuelBounds`),
//!   ShipMovementStateProvider, `getShipMovementPhysics`;
//! - ship/outfit_plugin.ts `applyOutfitPhysics`, `outfitChangesPhysics`;
//!   novadatainterface `installedOutfitMass`;
//! - ship/outfit_edits.ts `outfitsEdited` (the `rounds` path WeaponsSystem's
//!   ammo spend takes: weapon_plugin.ts `refreshAfterSpend`);
//! - ship/health_plugin.ts FuelRecharge;
//! - combat/weapon_plugin.ts `hasAmmo` / `consumeAmmo`, their energy (fuel)
//!   branch;
//! - travel/afterburner_plugin.ts EffectiveMovementPhysics (`decayedSpeedCap`);
//! - ship/cargo_plugin.ts ShipCargoProvider;
//! - the outfit-derived capabilities: encounters/disabled_plugin.ts
//!   RepairProvider (`deriveRepair`) and the self-repair of
//!   ShipDisableSystem (`rollRepairTime`, `repairedArmor`), ship/cloak_plugin.ts
//!   CloakProvider / CloakScannerProvider (`deriveCloak`,
//!   `deriveCloakScanner`), reputation/iff_plugin.ts IffProvider
//!   (`deriveIff`).
//!
//! What the cloak / IFF capabilities DO (cloaking, cloak scanning, radar
//! colours) is not here: only their derivation from the outfits.
//!
//! Refused loudly: an outfit edit that would reassign OutfitsState (a spent
//! round that takes an oütf granting a capability to or from zero:
//! `outfitsEdited`'s reassign, which re-runs every `update: [OutfitsState]`
//! provider); oütf physics whose value types do not match the hull's;
//! player ships (ControlledBy, afterburners, hull fuel regen), jumps,
//! arrival brakes, strict play, ionization (all refused at genesis).

use crate::reused::CargoKey;
use crate::components::*;
use crate::data::*;
use crate::groups::ShipStatus;
use crate::systems::combat;
use crate::systems::derive::{derive_capabilities, derive_ship_physics, Capabilities};
use crate::tables::GameTables;
use crate::world::World;
use detmath as m;
use detmath::Random;
use serde_json::Value;

/// Genesis components refused in the ship stage: the combat2 stage's list
/// (crate::systems::combat2::UNSUPPORTED_GENESIS_COMBAT2) minus
/// DisabledComponent (a ship disabled on the genesis tick: parse_genesis)
/// and Fuel (ported here), plus what would switch on an unported
/// EffectiveMovementPhysics / ActiveSecondaryProvider branch (TS component
/// names).
pub const UNSUPPORTED_GENESIS_SHIP: &[&str] = &[
    "ControlledBy", "Owner", "FiringGroup",
    "FoldState", "ShipExplodingComponent",
    "DamageAttribution", "Planet",
    "ImmuneToPlayer", "StellarDefender", "HurtboxHullComponent",
    "Asteroid", "DecoyTargetComponent", "ShipExplosion",
    "FormationComponent", "EscortCommand", "EscortLanding", "AssistingComponent",
    "SystemHoldComponent", "MissionShipComponent", "PlayerEscort", "SystemLegalRecords",
    "AggressionSuppressGovtsComponent", "ContrabandScanned", "AggressionComponent",
    "Boarded", "Source", "ShootAllWeaponsComponent",
    "HyperspaceArrival", "PendingMissionJump",
    "Boarding", "GateArrival",
    // ship stage
    "ShipControlState",        // the afterburner (EffectiveMovementPhysics)
    "StrictPlay",              // the strict-play speed cap
    "ActiveSecondaryWeapon",   // a pilot's (ActiveSecondaryProvider)
    "AppliedOutfitsComponent", // a pilot's outfit application
];

// ------------------------------------------------------------ loading

fn num_value(v: &Value, what: &str) -> Result<f64, String> {
    crate::scene::special_num(v).map_err(|e| format!("{}: {}", what, e))
}

/// novadatainterface ShipPhysics from game data / a ShipPhysicsComponent:
/// exactly the 25 keys (any other key, or a missing one, fails the load:
/// applyOutfitPhysics adds to every key the hull HAS).
pub fn parse_ship_physics(v: &Value, what: &str) -> Result<ShipPhysics, String> {
    let o = v.as_object().ok_or_else(|| format!("{}: ShipPhysics is not an object", what))?;
    let mut p = ShipPhysics { num: [0.0; PHYS_NUM_KEYS.len()], flag: [false; PHYS_FLAG_KEYS.len()] };
    for (k, x) in o {
        if let Some(i) = PHYS_NUM_KEYS.iter().position(|n| n == k) {
            p.num[i] = num_value(x, &format!("{}.{}", what, k))?;
        } else if let Some(i) = PHYS_FLAG_KEYS.iter().position(|n| n == k) {
            p.flag[i] = x.as_bool().ok_or_else(|| format!("{}.{}: expected a boolean", what, k))?;
        } else {
            return Err(format!("unsupported: {} has ShipPhysics key {:?} (not ported)", what, k));
        }
    }
    if o.len() != PHYS_NUM_KEYS.len() + PHYS_FLAG_KEYS.len() {
        return Err(format!("{}: ShipPhysics lacks keys (has {:?})", what, o.keys().collect::<Vec<_>>()));
    }
    Ok(p)
}

fn flag(v: &Value) -> bool {
    v.as_bool().unwrap_or(false)
}

fn parse_cloak(v: &Value) -> CloakCapability {
    CloakCapability {
        is_cloak: flag(&v["isCloak"]),
        can_cloak: flag(&v["canCloak"]),
        faster_fading: flag(&v["fasterFading"]),
        hides_from_radar: flag(&v["hidesFromRadar"]),
        drops_shields_on_activate: flag(&v["dropsShieldsOnActivate"]),
        deactivates_when_hit: flag(&v["deactivatesWhenHit"]),
        area_cloak: flag(&v["areaCloak"]),
        fuel_per_second: v["fuelPerSecond"].as_f64().unwrap_or(0.0),
        shield_per_second: v["shieldPerSecond"].as_f64().unwrap_or(0.0),
        raw_mod_val: m::to_int32(v["rawModVal"].as_f64().unwrap_or(0.0)),
    }
}

fn parse_cloak_scanner(v: &Value) -> CloakScannerCapability {
    CloakScannerCapability {
        is_cloak_scanner: flag(&v["isCloakScanner"]),
        has_scanner: flag(&v["hasScanner"]),
        reveals_on_radar: flag(&v["revealsOnRadar"]),
        reveals_on_screen: flag(&v["revealsOnScreen"]),
        targets_untargetable: flag(&v["targetsUntargetable"]),
        targets_cloaked: flag(&v["targetsCloaked"]),
        raw_mod_val: m::to_int32(v["rawModVal"].as_f64().unwrap_or(0.0)),
    }
}

/// The oütf fields the derivations read, per `outfits` entry (called
/// once the outfits are parsed, every stage: WeaponsSystem's ammo spend
/// re-derives ShipPhysics wherever it runs).
pub fn load(data: &mut GameTables) -> Result<(), String> {
    let mut out = Vec::with_capacity(data.outfits.len());
    for o in &data.outfits {
        let od = &data.game_data["Outfit"][&o.id];
        let what = format!("oütf {}", o.id);
        let mut info = OutfitShipInfo::default();
        if let Some(phys) = od["physics"].as_object() {
            for (k, x) in phys {
                // outfitChangesPhysics: any value other than 0 / false /
                // undefined (JSON drops undefined).
                let changes = match x {
                    Value::Bool(b) => *b,
                    Value::Number(_) | Value::String(_) => num_value(x, &format!("{}.{}", what, k))? != 0.0,
                    other => return Err(format!("{}: physics.{} is {} (not ported)", what, k, other)),
                };
                info.changes_physics |= changes;
                // applyOutfitPhysics: only keys the hull's physics has
                // (every hull has all of PHYS_*_KEYS: parse_ship_physics).
                if let Some(i) = PHYS_NUM_KEYS.iter().position(|n| n == k) {
                    let (Value::Number(_) | Value::String(_)) = x else {
                        return Err(format!("unsupported: {} physics.{} is a boolean on a numeric \
                            ShipPhysics key", what, k));
                    };
                    let val = num_value(x, &format!("{}.{}", what, k))?;
                    if i == phys::FREE_MASS {
                        info.free_mass = val;
                        info.physics.push(OutfitPhysicsKey::FreeMass);
                    } else {
                        info.physics.push(OutfitPhysicsKey::Num(i, val));
                    }
                } else if let Some(i) = PHYS_FLAG_KEYS.iter().position(|n| n == k) {
                    let Value::Bool(b) = x else {
                        return Err(format!("unsupported: {} physics.{} is a number on a boolean \
                            ShipPhysics key", what, k));
                    };
                    info.physics.push(OutfitPhysicsKey::Flag(i, *b));
                }
            }
        } else if !od["physics"].is_null() {
            return Err(format!("{}: physics is not an object", what));
        }
        info.mass_scales = flag(&od["massScalesWithShipMass"]);
        info.repair_system = flag(&od["repairSystem"]);
        info.iff = flag(&od["iff"]);
        info.persistent = flag(&od["persistent"]);
        info.cloak = parse_cloak(&od["cloak"]);
        info.cloak_scanner = parse_cloak_scanner(&od["cloakScanner"]);
        info.gives_capability = info.cloak.is_cloak || info.cloak_scanner.is_cloak_scanner
            || info.repair_system || info.iff;
        info.has_weapons = od["weapons"].as_object().is_some_and(|w| !w.is_empty());
        info.jams = od["jamming"].as_array()
            .is_some_and(|a| a.iter().any(|s| s.as_f64() != Some(0.0)));
        out.push(info);
    }
    data.outfit_ship = out;
    Ok(())
}

fn parse_stat(v: &Value, what: &str) -> Result<Stat, String> {
    Ok(Stat {
        current: num_value(&v["current"], &format!("{}.current", what))?,
        recharge: num_value(&v["recharge"], &format!("{}.recharge", what))?,
        max: num_value(&v["max"], &format!("{}.max", what))?,
        min: num_value(&v["min"], &format!("{}.min", what))?,
    })
}

/// A CargoComponent key's index in `Data::cargo_keys` (interned).
pub(crate) fn cargo_key(data: &mut Data, k: &str) -> CargoKey {
    data.cargo_keys.number(k.to_string())
}

/// The outfit-derived capabilities of a genesis entity, set on its
/// ShipStatus group once it is inserted (`insert_status`).
#[derive(Clone, Copy, Debug, Default)]
pub struct GenesisStatus {
    pub(crate) repair: Option<bool>,
    pub(crate) cloak: Option<CloakCapability>,
    cloak_scanner: Option<CloakScannerCapability>,
    iff: Option<bool>,
}

/// The ship-state components of a genesis entity (every stage):
/// ShipPhysicsComponent (checked against the derivation from its hull and
/// outfits), Fuel, Cargo, and the four capabilities (checked against their
/// derivations). In the ship stage also DisabledComponent: a ship the
/// genesis tick's ShipDisableSystem disabled (a scene that starts a hull
/// below its disable threshold), with the repair time it rolled.
pub fn parse_genesis(comps: &Value, name: &str, c: &mut Components, parts: &mut ShipParts,
    data: &mut Data) -> Result<GenesisStatus, String> {
    if let (Some(v), true) = (comps.get("DisabledComponent"), data.stage.has_ship()) {
        let o = v.as_object().ok_or_else(|| format!("{}: DisabledComponent", name))?;
        if o.keys().any(|k| k != "repairAt" && !(k == "hulk" && data.stage.has_ai2())) {
            return Err(format!("unsupported in the ship stage: {} DisabledComponent {} (only repairAt is \
                ported: no hulks)", name, v));
        }
        let repair_at = match &v["repairAt"] {
            Value::Null => None,
            x => Some(num_value(x, &format!("{} DisabledComponent.repairAt", name))?),
        };
        c.disabled = Some(Disabled::new(repair_at));
    }
    if let Some(v) = comps.get("ShipPhysicsComponent") {
        let sp = parse_ship_physics(v, &format!("{} ShipPhysicsComponent", name))?;
        let (Some(ship), Some(outfits)) = (c.ship, parts.outfits_in(&data.spill)) else {
            return Err(format!("{}: ShipPhysicsComponent without Ship/OutfitsState", name));
        };
        let derived = derive_ship_physics(&data.ship_state[ship as usize].physics, outfits, data);
        if !bit_equal(&derived, &sp) {
            return Err(format!("{}: ShipPhysicsComponent {:?} is not the derivation from its hull \
                and outfits {:?}", name, sp, derived));
        }
        parts.ship_physics = Some(sp);
    }
    if let Some(v) = comps.get("Fuel") {
        parts.fuel = Some(parse_stat(v, &format!("{} Fuel", name))?);
    }
    if let Some(v) = comps.get("Cargo") {
        let a = v.as_array().ok_or_else(|| format!("{}: Cargo is not [key, tons] pairs", name))?;
        let mut cargo = Vec::with_capacity(a.len());
        for e in a {
            let k = e[0].as_str().ok_or_else(|| format!("{}: Cargo key", name))?;
            let tons = num_value(&e[1], &format!("{} Cargo {}", name, k))?;
            cargo.push((cargo_key(data, k), tons));
        }
        parts.cargo = Some(Cargo::from_slice(&cargo, &mut data.spill.cargo));
    }
    let mut st = GenesisStatus::default();
    let caps = parts.outfits_in(&data.spill).map(|o| derive_capabilities(o, data));
    let need = |what: &str| -> Result<Capabilities, String> {
        caps.ok_or_else(|| format!("{}: {} without OutfitsState", name, what))
    };
    if let Some(v) = comps.get("RepairComponent") {
        let has = v["hasRepairSystem"].as_bool().ok_or_else(|| format!("{}: RepairComponent", name))?;
        if has != need("RepairComponent")?.repair {
            return Err(format!("{}: RepairComponent is not its outfits' derivation", name));
        }
        st.repair = Some(has);
    }
    if let Some(v) = comps.get("CloakComponent") {
        let cl = parse_cloak(v);
        if cl != need("CloakComponent")?.cloak {
            return Err(format!("{}: CloakComponent {:?} is not its outfits' derivation", name, cl));
        }
        st.cloak = Some(cl);
    }
    if let Some(v) = comps.get("CloakScannerComponent") {
        let cs = parse_cloak_scanner(v);
        if cs != need("CloakScannerComponent")?.cloak_scanner {
            return Err(format!("{}: CloakScannerComponent {:?} is not its outfits' derivation", name, cs));
        }
        st.cloak_scanner = Some(cs);
    }
    if let Some(v) = comps.get("IffComponent") {
        let has = v["hasIff"].as_bool().ok_or_else(|| format!("{}: IffComponent", name))?;
        if has != need("IffComponent")?.iff {
            return Err(format!("{}: IffComponent is not its outfits' derivation", name));
        }
        st.iff = Some(has);
    }
    Ok(st)
}

impl From<Capabilities> for GenesisStatus {
    fn from(c: Capabilities) -> Self {
        GenesisStatus { repair: Some(c.repair), cloak: Some(c.cloak), cloak_scanner: Some(c.cloak_scanner), iff: Some(c.iff) }
    }
}

impl GenesisStatus {
    pub(crate) fn can_cloak(&self) -> bool {
        self.cloak.is_some_and(|c| c.can_cloak)
    }

    /// A ShipStatus with these and nothing else.
    pub(crate) fn status(&self) -> ShipStatus {
        ShipStatus { repair: self.repair, cloak: self.cloak, cloak_scanner: self.cloak_scanner, iff: self.iff, ..crate::groups::Group::EMPTY }
    }
}

/// Sets a genesis entity's capabilities (`parse_genesis`) on its ShipStatus.
pub fn insert_status(w: &mut World, i: usize, st: GenesisStatus) {
    if st.repair.is_none() && st.cloak.is_none() && st.cloak_scanner.is_none() && st.iff.is_none() {
        return;
    }
    let s = w.group_or_insert::<ShipStatus>(i);
    s.repair = st.repair;
    s.cloak = st.cloak;
    s.cloak_scanner = st.cloak_scanner;
    s.iff = st.iff;
}

/// Load-time checks of the ship stage.
pub fn check_genesis(w: &World, data: &Data) -> Result<(), String> {
    for e in &w.entities {
        if e.c.ship.is_none() {
            continue;
        }
        let name = data.format_uuid(e.uuid);
        let p = w.parts(&e.c).unwrap_or(&ShipParts::EMPTY);
        if p.ship_physics.is_none() || p.fuel.is_none() || p.cargo.is_none() || p.outfits.is_none() {
            return Err(format!("{}: genesis ship lacks ShipPhysics/Fuel/Cargo/OutfitsState \
                (the slice's providers did not run?)", name));
        }
        let s = w.group::<ShipStatus>(&e.c).copied().unwrap_or(<ShipStatus as crate::groups::Group>::EMPTY);
        if s.repair.is_none() || s.cloak.is_none() || s.cloak_scanner.is_none() || s.iff.is_none() {
            return Err(format!("{}: genesis ship lacks Repair/Cloak/CloakScanner/Iff", name));
        }
        if p.jamming.is_none() {
            return Err(format!("{}: genesis ship lacks JammingComponent", name));
        }
    }
    Ok(())
}

// ------------------------------------------------------------ derivations

/// Bitwise equality (a genesis check: the bundle's numbers must be exactly
/// the derivation's, -0 and NaN payloads included).
fn bit_equal(a: &ShipPhysics, b: &ShipPhysics) -> bool {
    a.flag == b.flag && a.num.iter().zip(b.num.iter()).all(|(x, y)| x.to_bits() == y.to_bits())
}

/// ship_plugin.ts `sameShipPhysics` (`===` per key: NaN differs, -0 === 0).
fn same_ship_physics(a: &ShipPhysics, b: &ShipPhysics) -> bool {
    a.flag == b.flag && a.num.iter().zip(b.num.iter()).all(|(x, y)| x == y)
}

/// ionization_plugin.ts `unchargedTurnRate` (ship_plugin.ts
/// `getShipMovementPhysics`'s turn rate).
pub use crate::systems::npc::uncharged_turn_rate;

/// ship_plugin.ts `getShipMovementPhysics`.
pub fn get_ship_movement_physics(sp: &ShipPhysics) -> MovementPhysics {
    MovementPhysics {
        acceleration: sp.acceleration(),
        max_velocity: sp.speed(),
        movement_type: if sp.inertialess() { MovementType::Inertialess } else { MovementType::Inertial },
        turn_rate: uncharged_turn_rate(sp.turn_rate()),
    }
}

/// ship_plugin.ts `StatBounds` + `reconcileStat` (not `uncapped`).
pub fn reconcile_stat(stat: &mut Option<Stat>, max: f64, min: f64, recharge: f64, initial: f64) {
    reconcile_stat_u(stat, max, min, recharge, initial, false)
}

/// ship_plugin.ts `reconcileStat` with StatBounds.uncapped.
pub fn reconcile_stat_u(stat: &mut Option<Stat>, max: f64, min: f64, recharge: f64, initial: f64,
    uncapped: bool) {
    let Some(s) = stat.as_mut() else {
        *stat = Some(Stat { current: initial, max, min, recharge });
        return;
    };
    if s.max == max && s.min == min && s.recharge == recharge {
        return;
    }
    s.max = max;
    s.min = min;
    s.recharge = recharge;
    let clamped = m::js_max(min, if uncapped && max > 0.0 { s.current } else { m::js_min(max, s.current) });
    if s.current != clamped {
        s.current = clamped;
    }
}

/// health_plugin.ts `shieldFloor`.
#[inline]
pub fn shield_floor(max_shield: f64) -> f64 {
    -max_shield * 0.05
}

// ------------------------------------------------------------ providers

/// TS `ShipDataProvider`: ShipData from Ship. ShipData is not held (its
/// fields are `Data` tables by shïp index), so a ship always "has" it.
pub fn ship_data_provider(_w: &mut World) {}

/// TS `ShipOutfitsProvider`: OutfitsState from ShipData's stock outfits for
/// a ship lacking it. Every genesis ship holds one (the harness stages its
/// loadout, and a spawned ship's template is checked to hold one).
pub fn ship_outfits_provider(w: &mut World) {
    for i in 0..w.entities.len() {
        ship_outfits_check(w, i);
    }
}

#[inline(always)]
pub(crate) fn ship_outfits_check(w: &World, i: usize) {
    let c = &w.entities[i].c;
    if c.ship.is_some() && w.parts(c).is_none_or(|p| p.outfits.is_none()) {
        panic!("unsupported in the slice: a ship without OutfitsState");
    }
}

/// TS `ShipPhysicsProvider`: ShipPhysicsComponent derived from ShipData and
/// OutfitsState, for a ship lacking it. (Its `update` re-derivation:
/// `player::outfits::outfits_changed`.)
pub fn ship_physics_provider(w: &mut World, data: &Data) {
    for i in 0..w.entities.len() {
        ship_physics_at(w, data, i);
    }
}

#[inline(always)]
pub(crate) fn ship_physics_at(w: &mut World, data: &Data, i: usize) {
    let c = &w.entities[i].c;
    let (Some(ship), Some(h)) = (c.ship, c.parts) else { return };
    let p = w.ship_parts.get(h);
    if p.ship_physics.is_some() {
        return;
    }
    let Some(outfits) = p.outfits_in(w.spill()) else { return };
    let sp = derive_ship_physics(&data.ship_state[ship as usize].physics, outfits, data);
    w.ship_parts.get_mut(h).ship_physics = Some(sp);
}

/// TS `ShipFuelProvider`: reconciles Fuel with `shipFuelBounds` each step
/// (args ShipPhysicsComponent, ShipData, Optional(ControlledBy)).
pub fn ship_fuel_provider(w: &mut World, data: &Data) {
    for i in 0..w.entities.len() {
        ship_fuel_at(w, data, i);
    }
}

/// ship_plugin.ts `shipFuelBounds`: the most, and the recharge. (The least is 0.)
#[inline(always)]
pub(crate) fn fuel_bounds(data: &Data, ship: u32, sp: &ShipPhysics, pilots: bool) -> (f64, f64) {
    let mut hull_regen = 0.0;
    if pilots { // player-track hook: a pilot's hull does not refuel itself
        let s = &data.ship_state[ship as usize];
        hull_regen = if s.player_fuel_regen { 0.0 } else { s.physics.energy_recharge() };
    }
    (sp.energy(), sp.energy_recharge() - hull_regen)
}

#[inline(always)]
pub(crate) fn ship_fuel_at(w: &mut World, data: &Data, i: usize) {
    let e = &w.entities[i];
    let (Some(ship), Some(h)) = (e.c.ship, e.c.parts) else { return };
    let p = w.ship_parts.get_mut(h);
    let Some(sp) = p.ship_physics.as_ref() else { return };
    let (max, recharge) = fuel_bounds(data, ship, sp, e.c.player.is_some());
    reconcile_stat(&mut p.fuel, max, 0.0, recharge, max);
}

/// TS `FuelRecharge` (health_plugin.ts `rechargeSystem(FuelComponent)`, a
/// disable-suspended stat).
pub fn fuel_recharge(w: &mut World) {
    let delta_s = w.time.delta_s;
    for k in 0..w.kinds.ships.len() {
        fuel_recharge_at(w, delta_s, w.kinds.ships[k] as usize);
    }
}

/// FuelRecharge on ship `i`.
#[inline(always)]
fn fuel_recharge_at(w: &mut World, delta_s: f64, i: usize) {
    {
        let e = &w.entities[i];
        let Some(h) = e.c.parts else { return };
        let Some(s) = w.ship_parts.get_mut(h).fuel.as_mut() else { return };
        if s.recharge == 0.0 && s.current >= s.min && s.current <= s.max {
            return;
        }
        let delta = if e.c.disabled.is_some() || e.c.exploding.is_some() { 0.0 } else { delta_s };
        s.current = m::js_max(s.min, m::js_min(s.max, s.current + s.recharge * delta));
    }
}

/// ship_plugin.ts DEFAULT_IONIZE_COLOR.
const DEFAULT_IONIZE_COLOR: f64 = 3457791.0;

/// TS `ShipIonizationProvider` (shipStatSystem: Ionization from ShipPhysics
/// ionization / deionize, uncapped, initial 0) and
/// `ShipIonizationColorProvider` (DEFAULT_IONIZE_COLOR for a ship lacking
/// one), adjacent in the order. The combat2 stage's version
/// (ionization::ship_ionization_providers) only asserts: here outfits
/// change ShipPhysics and spawned ships arrive without them.
pub fn ship_ionization_providers(w: &mut World) {
    // The two providers visit each entity on its own (see
    // providers::head_providers), so one pass does both.
    for i in 0..w.entities.len() {
        ship_ionization_at(w, i);
    }
}

/// ShipIonizationProvider then ShipIonizationColorProvider on entity `i`.
#[inline(always)]
pub(crate) fn ship_ionization_at(w: &mut World, i: usize) {
    let c = &w.entities[i].c;
    if let Some(sp) = w.parts(c).and_then(|p| p.ship_physics.as_ref()) {
        let (ion, deion) = (sp.num[phys::IONIZATION], sp.num[phys::DEIONIZE]);
        let st = w.group_or_insert::<ShipStatus>(i);
        reconcile_stat_u(&mut st.ionization, ion, 0.0, -deion, 0.0, true);
    }
    if w.entities[i].c.ship.is_none() {
        return;
    }
    let st = w.group_or_insert::<ShipStatus>(i);
    if st.ionization_color.is_none() {
        st.ionization_color = Some(DEFAULT_IONIZE_COLOR);
    }
}

/// TS `ShipMovementStateProvider`: a ship without MovementState (and
/// without PendingMissionJump) gets a random spot near the
/// origin (three draws, in this order).
pub fn ship_movement_state_provider(w: &mut World) {
    for i in 0..w.entities.len() {
        ship_movement_state_at(w, i);
    }
}

#[inline(always)]
pub(crate) fn ship_movement_state_at(w: &mut World, i: usize) {
    {
        let c = &w.entities[i].c;
        if c.ship.is_none() || c.movement.is_some() || c.kind == Kind::Removed {
            return;
        }
        if crate::systems::missions::mission_of(w, c).is_some_and(|m| m.jump.is_some()) { // missions-track hook
            return;
        }
        let x = 600.0 * (w.rng.next() - 0.5);
        let y = 600.0 * (w.rng.next() - 0.5);
        let r = w.rng.next() * 2.0 * m::PI;
        w.entities[i].c.movement = Some(MovementState::new(
            crate::math::Position::new(x, y),
            crate::math::Vec2::new(0.0, 0.0),
            crate::math::Angle::new(r),
            0.0,
            false,
            0.0,
            TurnTo::Absent,
            None,
            None,
        ));
    }
}

/// TS `ShipCargoProvider`: an empty hold for a ship lacking one.
pub fn ship_cargo_provider(w: &mut World) {
    for i in 0..w.entities.len() {
        ship_cargo_at(w, i);
    }
}

#[inline(always)]
pub(crate) fn ship_cargo_at(w: &mut World, i: usize) {
    if w.entities[i].c.ship.is_none() {
        return;
    }
    let p = w.group_or_insert::<ShipParts>(i);
    if p.cargo.is_none() {
        p.cargo = Some(Cargo::EMPTY);
    }
}

/// TS `ActiveSecondaryProvider` (args ControlledBy): every player's ship has
/// its ActiveSecondaryWeapon from genesis (checked at load), so it provides
/// nothing.
pub fn active_secondary_provider(_w: &mut World) {}

/// TS `JammingProvider` (combat/jamming_plugin.ts): JammingComponent summed
/// from the outfits for a ship lacking it. Every genesis ship holds one
/// and its `update` (OutfitsState reassigned) is refused.
pub fn jamming_provider(w: &mut World) {
    for p in w.ship_parts.slots() {
        if p.outfits.is_some() && p.jamming.is_none() {
            panic!("unsupported in the slice: OutfitsState without JammingComponent mid-run");
        }
    }
}

/// `providers::outfit_weapon_provider` then `jamming_provider`, adjacent
/// in the order, in one pass over the parts slots (both only assert).
pub fn outfit_weapon_jamming_providers(w: &mut World) {
    for p in w.ship_parts.slots() {
        if p.outfits.is_some() && p.weapons_state.is_none() {
            panic!("unsupported in the slice: OutfitsState without WeaponsState mid-run");
        }
        if p.outfits.is_some() && p.jamming.is_none() {
            panic!("unsupported in the slice: OutfitsState without JammingComponent mid-run");
        }
    }
}

/// Which capability provider (`capability_provider`).
#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Capability {
    Repair,
    Cloak,
    CloakScanner,
    Iff,
}

/// TS `RepairProvider` / `CloakProvider` / `CloakScannerProvider` /
/// `IffProvider`: the capability derived from OutfitsState for an entity
/// lacking it (their `update` needs OutfitsState reassigned: refused).
pub fn capability_provider(w: &mut World, data: &Data, which: Capability) {
    for i in 0..w.entities.len() {
        capability_at(w, data, which, i);
    }
}

#[inline(always)]
fn capability_at(w: &mut World, data: &Data, which: Capability, i: usize) {
    {
        let c = &w.entities[i].c;
        let Some(outfits) = w.parts(c).and_then(|p| p.outfits_in(w.spill())) else { return };
        let has = w.group::<ShipStatus>(c).is_some_and(|s| match which {
            Capability::Repair => s.repair.is_some(),
            Capability::Cloak => s.cloak.is_some(),
            Capability::CloakScanner => s.cloak_scanner.is_some(),
            Capability::Iff => s.iff.is_some(),
        });
        if has {
            return;
        }
        let caps = derive_capabilities(outfits, data);
        let s = w.group_or_insert::<ShipStatus>(i);
        match which {
            Capability::Repair => s.repair = Some(caps.repair),
            Capability::Cloak => s.cloak = Some(caps.cloak),
            Capability::CloakScanner => s.cloak_scanner = Some(caps.cloak_scanner),
            Capability::Iff => s.iff = Some(caps.iff),
        }
    }
}

/// HitboxProvider, ShieldRecharge, ArmorRecharge, FuelRecharge,
/// CloakProvider, CloakScannerProvider, CloakDrainSystem and IffProvider,
/// adjacent in the order, in ONE pass over the ships (the first three also
/// visit the missiles): each reads or writes only the visited entity's own
/// components and groups (the drain reads the capability the providers may
/// just have given that same entity, as before), nothing is inserted,
/// removed, queued or drawn (see providers::head_providers for why that
/// makes fusing exact).
pub fn upkeep_block(w: &mut World, data: &Data) {
    let time = w.time;
    for k in 0..w.kinds.ships.len() {
        let i = w.kinds.ships[k] as usize;
        combat::hitbox_health_at(&mut w.entities[i].c, time.delta_s);
        fuel_recharge_at(w, time.delta_s, i);
        let st = w.group::<ShipStatus>(&w.entities[i].c);
        if st.is_some_and(|s| s.cloak.is_some() && s.cloak_scanner.is_some() && s.iff.is_some()) {
            // Nothing to provide.
            crate::systems::cloak::cloak_drain_at(w, time, i);
        } else {
            capability_at(w, data, Capability::Cloak, i);
            capability_at(w, data, Capability::CloakScanner, i);
            crate::systems::cloak::cloak_drain_at(w, time, i);
            capability_at(w, data, Capability::Iff, i);
        }
    }
    for &i in &w.kinds.missiles {
        combat::hitbox_health_at(&mut w.entities[i as usize].c, time.delta_s);
    }
}

/// IonizedSystem, IonizationRecharge, RepairProvider and ShipDisableSystem,
/// adjacent in the order, in ONE pass: the first two visit ShipStatus slots
/// (each its own slot; a free slot is EMPTY, which both skip), the others
/// the ships. Every used slot belongs to exactly one ship, so visiting each
/// ship's slot, then the ship, is the same work in another order of
/// independent items: nothing reads another slot or ship, nothing is
/// inserted, removed or queued, and only ShipDisableSystem draws.
pub fn ionization_disable_block(w: &mut World, data: &Data) {
    let delta_s = w.time.delta_s;
    for k in 0..w.kinds.ships.len() {
        let i = w.kinds.ships[k] as usize;
        if let Some(h) = w.entities[i].c.status {
            let st = w.ship_status.get_mut(h);
            crate::systems::ionization::ionized_at(st);
            crate::systems::ionization::ionization_recharge_at(st, delta_s);
        }
        capability_at(w, data, Capability::Repair, i);
        combat::ship_disable_at(w, data, i);
    }
}

// EffectiveMovementPhysics: travel::effective_movement_physics (the travel
// track's port, reading the live ShipPhysics through travel::ship_phys).

// ------------------------------------------------------------ hooks

/// weapon_plugin.ts `hasAmmo`, the energy branch.
#[inline]
pub fn has_energy(fuel: Option<&Stat>, cost: f64) -> bool {
    fuel.map_or(0.0, |f| f.current) >= cost
}

/// weapon_plugin.ts `consumeAmmo`, the energy branch (no outfit spent).
#[inline]
pub fn consume_energy(fuel: Option<&mut Stat>, cost: f64) {
    if let Some(f) = fuel {
        f.current = m::js_max(f.min, f.current - cost);
    }
}

/// weapon_plugin.ts `refreshAfterSpend`: a spent round (`spent`, the oütf
/// whose count `consumeAmmo` took down) -> `outfitsEdited(ship, [[id, -1]],
/// {rounds: true})`. As `outfits_edited`.
#[must_use]
pub fn refresh_after_spend(spent: Option<u16>, hull: Option<u32>, outfits: Option<&[(u16, f64)]>,
    ship_physics: &mut Option<ShipPhysics>, data: &Data) -> bool {
    spent.is_some_and(|id| outfits_edited(id, -1.0, hull, outfits, ship_physics, data))
}

/// outfit_edits.ts `outfitsEdited` for one change, `rounds: true`. Whether it reassigns OutfitsState
/// (the first or the last of an oütf that gives a capability): the caller then queues
/// `Event::OutfitsChanged`, and nothing is refreshed here.
#[must_use]
pub(crate) fn outfits_edited(id: u16, delta: f64, hull: Option<u32>, outfits: Option<&[(u16, f64)]>,
    ship_physics: &mut Option<ShipPhysics>, data: &Data) -> bool {
    let Some(o) = outfits else { return false };
    let info = &data.outfit_ship[id as usize];
    let now = o.iter().find(|s| s.0 == id).map_or(0.0, |s| s.1);
    if (now > 0.0) != (now - delta > 0.0) && info.gives_capability {
        return true;
    }
    refresh_ship_physics(&[id], hull, o, ship_physics, data);
    false
}

/// ship_plugin.ts `refreshShipPhysics`.
pub(crate) fn refresh_ship_physics(edited: &[u16], hull: Option<u32>, outfits: &[(u16, f64)],
    ship_physics: &mut Option<ShipPhysics>, data: &Data) {
    if !edited.iter().any(|&id| data.outfit_ship[id as usize].changes_physics) {
        return;
    }
    let (Some(current), Some(ship)) = (ship_physics.as_ref(), hull) else { return };
    let derived = derive_ship_physics(&data.ship_state[ship as usize].physics, outfits, data);
    if same_ship_physics(current, &derived) {
        return;
    }
    *ship_physics = Some(derived);
}

/// disabled_component.ts `rollRepairTime` on ShipDisableSystem's entry:
/// null without a repair system (no draw), else one draw.
pub fn roll_repair_time(status: &crate::groups::SlotTable<ShipStatus>, c: &Components, now: f64,
    rng: &mut Random) -> Option<f64> {
    let has = c.status.and_then(|h| status.get(h).repair)
        .expect("ShipDisableSystem: a ship without RepairComponent");
    if !has {
        return None;
    }
    Some(now + 10_000.0 + rng.next() * (30_000.0 - 10_000.0))
}

/// ShipDisableSystem's self-repair (after the exploding and re-armored
/// checks): `repairAt` due -> armor to `repairedArmor`, Disabled removed.
/// (ShipRepairedEvent goes to pilots only: none.)
/// Whether it did.
pub fn self_repair(c: &mut Components, d: Disabled, now: f64, fraction: f64) -> bool {
    let due = d.repair_at().is_some_and(|at| now >= at);
    if due {
        let a = c.armor.as_mut().expect("ShipDisableSystem: Armor");
        a.current = m::js_min(a.max, (fraction + 0.01) * a.max);
        c.disabled = None;
    }
    due
}

/// The ship stage's step: the combat2 stage's order
/// (combat2::step_combat2) with the ship systems at their TS places
/// (`SYSTEM_ORDER_SHIP`). CloakProvider / CloakScannerProvider are this
/// track's capability providers here (combat2's are asserts).
pub fn step(w: &mut World, data: &Data) {
    use crate::systems::*;
    use crate::systems::travel as tr;
    sys!("time_system", time::time_system(w));
    // CreateTimeProvider ... ProjectileAnimationProvider (15 systems), fused.
    sys!("head_providers", providers::head_providers(w, data));
    sys!("planet_providers", tr::planet_providers(w));
    sys!("exploding_finished_system", combat::exploding_finished_system(w));
    sys!("weapons_component_provider", providers::weapons_component_provider(w));
    sys!("ship_point_defense_vulnerability", point_defense::ship_point_defense_vulnerability(w, data));
    sys!("projectile_lifespan_system", projectiles::projectile_lifespan_system(w, data));
    sys!("active_secondary_provider", active_secondary_provider(w));
    sys!("weapons_system", weapons::weapons_system(w, data));
    // OutfitWeaponProvider and JammingProvider (adjacent; both only assert
    // over the parts slots), in one pass.
    sys!("outfit_weapon_jamming_providers", outfit_weapon_jamming_providers(w));
    sys!("missile_jamming_system", projectiles::missile_jamming_system(w, data));
    sys!("projectile_guidance_system", projectiles::projectile_guidance_system(w));
    // HitboxProvider ... IffProvider (8 systems), fused.
    sys!("upkeep_block", upkeep_block(w, data));
    sys!("drop_cloaked_target_system", cloak::drop_cloaked_target_system(w));
    sys!("drop_exploding_target_system", combat::drop_exploding_target_system(w));
    sys!("beam_reset_system", beams::beam_reset_system(w));
    // NpcDecisionSystem, NpcSteeringSystem, NpcFireControlSystem, fused.
    sys!("npc_block", npc::npc_block(w, data));
    sys!("npc_respawn_system", spawn::npc_respawn_system(w, data));
    // IonizedSystem, IonizationRecharge, RepairProvider, ShipDisableSystem, fused.
    sys!("ionization_disable_block", ionization_disable_block(w, data));
    sys!("jump_disable_cancel_system", tr::jump_disable_cancel_system(w));
    sys!("blast_end_system", combat::blast_end_system(w, data));
    // ShipCargoProvider, JumpSequenceSystem, EffectiveMovementPhysics, GravitySystem,
    // DisabledMovementSystem, fused.
    sys!("travel_block", tr::travel_block(w, data, true));
    // MovementSystem, ProjectileHurtboxProvider, UpdateHitboxHullSystem,
    // UpdateHurtboxHullSystem, fused.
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

    fn hull() -> ShipPhysics {
        let mut p = ShipPhysics { num: [0.0; PHYS_NUM_KEYS.len()], flag: [false; PHYS_FLAG_KEYS.len()] };
        p.num[phys::MASS] = 150.0;
        p.num[phys::FREE_MASS] = 40.0;
        p.num[phys::SPEED] = 300.0;
        p
    }

    fn data(infos: Vec<OutfitShipInfo>) -> Data {
        Data::on(GameTables {
            outfits: infos.iter().enumerate()
                .map(|(i, _)| OutfitInfo { id: format!("nova:{}", 128 + i), ammo_for: None }).collect(),
            outfit_ship: infos,
            ship_state: vec![ShipStateInfo { physics: hull(), player_fuel_regen: false, inherited_jamming: [0.0; 4] }],
            ..Default::default()
        })
    }

    #[test]
    fn derivation_skips_unowned_and_scales_mass() {
        let thruster = OutfitShipInfo { physics: vec![OutfitPhysicsKey::FreeMass,
            OutfitPhysicsKey::Num(phys::SPEED, 18.0), OutfitPhysicsKey::Flag(phys::INERTIALESS, true)],
            free_mass: 9.0, changes_physics: true, ..Default::default() };
        let scaled = OutfitShipInfo { physics: vec![OutfitPhysicsKey::FreeMass], free_mass: 4.0,
            mass_scales: true, changes_physics: true, ..Default::default() };
        let d = data(vec![thruster, scaled]);
        // count 0: nothing, booleans included.
        let p = derive_ship_physics(&hull(), &[(0, 0.0)], &d);
        assert_eq!(p, hull());
        let p = derive_ship_physics(&hull(), &[(0, 2.0), (1, 1.0)], &d);
        assert_eq!(p.speed(), 336.0);
        assert!(p.inertialess());
        // 40 - 9*2 - max(4, floor(150*4/100)=6)
        assert_eq!(p.num[phys::FREE_MASS], 16.0);
    }

    /// Math.max(0, ...) of the finished sum, not of each oütf's share, of these
    /// three and no other.
    #[test]
    fn what_moves_a_ship_is_at_least_0() {
        for k in 0..PHYS_NUM_KEYS.len() {
            let adds = |x: f64| OutfitShipInfo { physics: vec![OutfitPhysicsKey::Num(k, x)], changes_physics: true,
                ..Default::default() };
            let d = data(vec![adds(-1000.0), adds(900.0), adds(f64::NAN), adds(-0.25)]);
            let of = |has: f64, o: &[(u16, f64)]| {
                let mut hull = hull();
                hull.num[k] = has;
                derive_ship_physics(&hull, o, &d).num[k]
            };
            if ![phys::SPEED, phys::ACCELERATION, phys::TURN_RATE].contains(&k) {
                assert_eq!(of(300.0, &[(0, 1.0)]), -700.0, "{}", PHYS_NUM_KEYS[k]);
                continue;
            }
            assert_eq!(of(300.0, &[(0, 1.0)]).to_bits(), 0.0f64.to_bits());
            assert_eq!(of(300.0, &[(0, 1.0), (1, 1.0)]), 200.0, "in between it was below 0");
            assert_eq!(of(300.0, &[(3, 1.0)]), 299.75);
            assert!(of(300.0, &[(2, 1.0)]).is_nan());
            assert_eq!(of(-0.0, &[]).to_bits(), 0.0f64.to_bits());
            assert_eq!(of(-5.0, &[]).to_bits(), 0.0f64.to_bits());
        }
    }

    #[test]
    fn spent_round_rederives_only_when_physics_change() {
        let round = OutfitShipInfo { physics: vec![OutfitPhysicsKey::FreeMass,
            OutfitPhysicsKey::Num(phys::ACCELERATION, 1.0)], free_mass: 3.0, changes_physics: true,
            ..Default::default() };
        let d = data(vec![round]);
        let mut o = [(0, 4.0)];
        let mut sp = Some(derive_ship_physics(&hull(), &o, &d));
        o[0].1 -= 1.0;
        assert!(!refresh_after_spend(Some(0), Some(0), Some(&o), &mut sp, &d));
        assert_eq!(sp.unwrap().acceleration(), 3.0);
        assert_eq!(sp.unwrap().num[phys::FREE_MASS], 31.0);
    }

    #[test]
    fn spending_the_last_capability_round_reassigns_the_loadout() {
        let round = OutfitShipInfo { iff: true, gives_capability: true, ..Default::default() };
        let d = data(vec![round]);
        let spent = |left: f64| refresh_after_spend(Some(0), Some(0), Some(&[(0, left)]), &mut Some(hull()), &d);
        assert_eq!([spent(0.0), spent(1.0)], [true, false]);
        // As it comes back.
        let back = |now: f64| outfits_edited(0, 1.0, Some(0), Some(&[(0, now)]), &mut Some(hull()), &d);
        assert_eq!([back(1.0), back(2.0)], [true, false]);
    }

    #[test]
    fn reconcile_clamps_only_on_a_bounds_change() {
        let mut s = None;
        reconcile_stat(&mut s, 100.0, 0.0, 1.0, 100.0);
        assert_eq!(s.unwrap().current, 100.0);
        s.as_mut().unwrap().current = 150.0; // over max, bounds unchanged: kept
        reconcile_stat(&mut s, 100.0, 0.0, 1.0, 100.0);
        assert_eq!(s.unwrap().current, 150.0);
        reconcile_stat(&mut s, 80.0, 0.0, 1.0, 80.0);
        assert_eq!(s.unwrap().current, 80.0);
    }
}
