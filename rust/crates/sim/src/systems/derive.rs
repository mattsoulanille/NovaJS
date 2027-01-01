//! A ship from its hull and its outfits: TS `deriveEntityComponents`
//! (nova_plugin/derive_entity.ts), for every way a ship comes to be or changes.
//!
//! `derive` is pure: the game data and nothing of the room. What it gives owns
//! no list of a pool; whoever writes it sets the ship's own lists to it.

use crate::components::*;
use crate::data::{Data, OutfitPhysicsKey, OutfitShipInfo};
use crate::groups::{FleetState, Group, NpcExtra, PlayerState, ProjectileExtra, ShipStatus, TravelState, WorldEntityState};
use crate::math::{Angle, Position, Vec2};
use crate::spill::{List, Spill};
use crate::systems::escorts::EscortState;
use crate::systems::missions::MissionState;
use crate::systems::player::outfits::{static_of, Mixed};
use crate::systems::player::{self, ActiveSecondary};
use crate::systems::{combat, point_defense, providers, ship};
use crate::tables::GameTables;
use crate::world::World;
use detmath as m;

/// The derived half of a ship.
#[derive(Clone, Debug)]
pub struct Derived {
    pub ship_physics: ShipPhysics,
    pub weapons_state: Vec<WeaponSlot>,
    pub jamming: [f64; 4],
    pub caps: Capabilities,
}

/// TS `deriveEntityComponents` of shïp `hull` with `outfits`, in Map order.
pub fn derive(hull: u32, outfits: &[(u16, f64)], data: &Data) -> Derived {
    derive_with(hull, outfits, data, &data.mixed)
}
fn derive_with(hull: u32, outfits: &[(u16, f64)], data: &GameTables, mixed: &[Mixed]) -> Derived {
    Derived {
        ship_physics: derive_ship_physics(&data.ship_state[hull as usize].physics, outfits, data),
        weapons_state: derive_weapons_state(outfits, data, mixed),
        jamming: derive_jamming(outfits, Some(hull), data),
        caps: derive_capabilities(outfits, data),
    }
}

/// A ship of shïp `hull`, new, with what it is sold with, derived: `makeShip` as whoever puts it in the room finds it. At rest at 0.
pub struct Stocked {
    pub components: Components,
    pub parts: ShipParts,
    /// The lists of its parts that are not inline.
    pub spill: Spill,
    pub status: ship::GenesisStatus,
}

pub fn stocked(hull: u32, data: &GameTables) -> Stocked {
    let outfits = &data.ship_stock[hull as usize];
    // (The data have all that a shïp is sold with.)
    let d = derive_with(hull, outfits, data, &[]);
    let mut spill = Spill::default();
    let still = MovementState::new(Position::new(0.0, 0.0), Vec2::new(0.0, 0.0), Angle::new(0.0), 0.0, false, 0.0, TurnTo::Absent, None, None);
    let parts = ShipParts {
        outfits: Some(List::from_slice(outfits, &mut spill.counts)),
        weapons_state: Some(List::from_slice(&d.weapons_state, &mut spill.weapons)),
        ship_physics: Some(d.ship_physics),
        jamming: Some(d.jamming),
        ..ShipParts::EMPTY
    };
    Stocked { components: Components { ship: Some(hull), movement: Some(still), target: Some(None), death_ai: true, ..Components::new(Kind::Ship) },
        parts, spill, status: d.caps.into() }
}

/// The Provide systems that ask only for a ship (ship_plugin.ts, bay by bay as TS
/// has them): ShipCollisionInteractionProvider, ShipAnimationProvider,
/// ShipTaretComponentProvider, and a pilot's ActiveSecondaryProvider and
/// TargetIndexProvider, which nothing between reads. Each part by itself, if the
/// ship at `i` is without: one that is new to the room has none, one that flew
/// elsewhere has some. The other providers are at their own places.
#[inline(always)]
pub(crate) fn provide_at(w: &mut World, data: &Data, i: usize) {
    let c = &mut w.entities[i].c;
    let Some(hull) = c.ship else { return };
    if c.vulnerable_to.is_none() || c.animation.is_none() || c.target.is_none() {
        let look = &data.ship_look[hull as usize];
        c.vulnerable_to.get_or_insert(look.vulnerable_to);
        if c.animation.is_none() {
            (c.animation, c.anim_frames, c.anim_template) = (Some(look.animation), look.anim_frames, look.anim_template);
        }
        c.target.get_or_insert(None);
    }
    if c.player.is_some() {
        let p = w.group_mut::<PlayerState>(i).expect("a player");
        p.active_secondary.get_or_insert(ActiveSecondary(None));
        p.target_index.get_or_insert(-1);
    }
}

/// The Provide systems on every ship of `w`, in TS's order: what one who came in the last tick has after the next.
/// For the checks: in a room each is at its place in the step.
pub(crate) fn complete(w: &mut World, data: &Data) {
    let stage = data.stage;
    for i in 0..w.entities.len() {
        if w.entities[i].c.ship.is_none() {
            continue;
        }
        provide_at(w, data, i);
        w.entities[i].c.create_time.get_or_insert(w.time.time);
        if stage.has_ship() {
            ship::ship_physics_at(w, data, i);
        }
        providers::ship_movement_physics_at(w, i);
        providers::ship_stat_at(w, i, true);
        providers::ship_stat_at(w, i, false);
        if stage.has_ship() {
            ship::ship_fuel_at(w, data, i);
            ship::ship_ionization_at(w, i);
            ship::ship_movement_state_at(w, i);
            ship::ship_cargo_at(w, i);
        }
        combat::hitbox_at(&mut w.entities[i].c);
    }
    providers::weapons_component_provider(w);
    if stage.has_ship() {
        point_defense::ship_point_defense_vulnerability(w, data);
    }
    if stage.has_player() {
        w.flags = crate::flags::Flags::all(stage);
        player::fold_systems(w, data);
    }
}

/// mission_ship_change.ts `rehullShip`, `deriveEntityComponents`, and `entities.set` at its own uuid: the pilot of the ship at
/// `i` is in one of shïp `hull`, with the outfits, the hold and the course that `i` has now. What is the pilot's stays
/// (`PLAYER_STATE_COMPONENTS`, `FLIGHT_STATE_COMPONENTS`, and those the function names); of the ship nothing does, and what the
/// Provide systems give comes with the next step. Until then it has no stats, and nobody's keys are held.
///
/// Every table is taken apart without `..`: a new field does not compile until somebody says whether it stays.
pub fn rehull(w: &mut World, data: &Data, i: usize, hull: u32) {
    let uuid = w.entities[i].uuid;
    w.free_group::<ProjectileExtra>(i);
    w.free_group::<WorldEntityState>(i);
    w.free_group::<NpcExtra>(i);
    w.free_group::<EscortState>(i);
    let h = match w.entities[i].c.parts {
        Some(h) => h,
        None => w.ship_parts.alloc(ShipParts::EMPTY),
    };
    let Components { kind, ship: _, movement, physics: _, create_time: _, animation: _, target, parts: _, projectile: _, source: _, owner: _,
        firing_group: _, guidance: _, has_prox_fuse: _, jam_decision: _, shield: _, armor: _, disabled: _, exploding: _, death_ai: _,
        hitbox: _, hurtbox: _, vulnerable_to: _, hit_types: _, anim_frames: _, anim_template: _, govt: _, firing_group_govt: _,
        status, extra: _, travel, world_entity: _, npc_extra: _, escort: _, player, mission, fleet } = w.entities[i].c;
    w.entities[i].c = Components { ship: Some(hull), movement, target, parts: Some(h), status, travel, player, mission, fleet, ..Components::new(kind) };

    let (p, spill) = w.ship_parts.split(h);
    let ShipParts { weapons_state, weapons_local, outfits, jamming, npc, ship_physics, fuel, cargo: _ } = p;
    let outfits = outfits.get_or_insert(List::EMPTY);
    let aboard: Vec<(u16, f64)> = outfits.of(&spill.counts).iter().copied().filter(|o| o.1 > 0.0).collect();
    outfits.set(&aboard, &mut spill.counts);
    let d = derive(hull, &aboard, data);
    weapons_state.get_or_insert(List::EMPTY).set(&d.weapons_state, &mut spill.weapons);
    if let Some(mut clocks) = weapons_local.take() {
        clocks.release(&mut spill.locals);
    }
    (*jamming, *npc, *ship_physics, *fuel) = (Some(d.jamming), None, Some(d.ship_physics), None);

    *w.group_or_insert::<ShipStatus>(i) = ShipStatus { repair: Some(d.caps.repair), cloak: Some(d.caps.cloak), cloak_scanner: Some(d.caps.cloak_scanner),
        iff: Some(d.caps.iff), ionization: None, ionization_color: None, is_ionized: None, shield_flash: None, cloak_active: None,
        vulnerable_to_pd: None, attribution: None, fold: None };
    if let Some(t) = w.group_mut::<TravelState>(i) {
        let TravelState { planet_target, jump, gate_arrival, arrival_brake: _, booty_flags: _, pers: _, person: _, immune_to_player: _, stellar_defender: _,
            hyperspace_arrival: _, booty_spent: _, mercy_haggle: _ } = *t;
        *t = TravelState { planet_target, jump, gate_arrival, ..TravelState::EMPTY };
    }
    if let Some(p) = w.group_mut::<PlayerState>(i) {
        let PlayerState { peer: _, turret_aim: _, strict: _, no_respawn: _, credits: _, reinforcement_day: _, calls: _, stellar: _, route: _, jump_via: _,
            bribes: _, dominated: _, fuses: _, stellar_haggle: _, owed_strings: _, system_visit: _, date: _,
            controls, analog, active_secondary, aggression, autopilot, target_index, boarding, sent_hail } = p;
        (*controls, *analog, *active_secondary, *aggression) = (None, None, None, None);
        (*autopilot, *target_index, *boarding, *sent_hail) = (None, None, None, None);
    }
    if let Some((f, pool)) = w.group_split::<FleetState>(i) {
        let FleetState { owner: _, disowned: _, payroll: _, marker, ammo_stock, identity, landing, restrict_turrets } = f;
        if let Some(mut rounds) = ammo_stock.take() {
            rounds.release(&mut pool.counts);
        }
        (*marker, *identity, *landing, *restrict_turrets) = (None, None, None, None);
    }
    if let Some(m) = w.group_mut::<MissionState>(i) {
        let MissionState { credits: _, log: _, ship, jump, offer_spent, clock } = m;
        (*ship, *jump, *offer_spent, *clock) = (None, None, None, None);
    }
    // What the World keeps of the ship by its uuid. (`World::pilots` is all the pilot's.)
    w.haggles.retain(|x| x.ship != uuid);
    w.aggression.retain(|a| a.victim != uuid);
    w.control_ticks.retain(|t| t.uuid != uuid);
    crate::flags::turn_on(w, data, i);
}

/// boarding_plugin.ts `presetCondition`: the derived ship at `i` comes in with these, within its own bounds; its providers fill
/// what is None.
pub(crate) fn preset_condition(w: &mut World, data: &Data, i: usize, shield: Option<f64>, armor: Option<f64>, fuel: Option<f64>) {
    let c = &mut w.entities[i].c;
    let p = w.ship_parts.get_mut(c.parts.expect("derived"));
    let sp = p.ship_physics.as_ref().expect("derived");
    let within = |current: Option<f64>, max: f64, min: f64, recharge: f64|
        current.map(|x| Stat { current: m::js_max(min, m::js_min(max, x)), max, min, recharge });
    c.shield = within(shield, sp.shield(), ship::shield_floor(sp.shield()), sp.shield_recharge());
    c.armor = within(armor, sp.armor(), 0.0, sp.armor_recharge());
    let (max, recharge) = ship::fuel_bounds(data, c.ship.expect("a ship"), sp, c.player.is_some());
    p.fuel = within(fuel, max, 0.0, recharge);
}

/// novadatainterface outfit_data.ts `installedOutfitMass`.
pub fn installed_outfit_mass(o: &OutfitShipInfo, ship_mass: f64) -> f64 {
    let mass = o.free_mass;
    if o.mass_scales && mass > 0.0 {
        return m::js_max(mass, m::floor(ship_mass * mass / 100.0));
    }
    mass
}

/// ship_plugin.ts `deriveShipPhysics` = outfit_plugin.ts
/// `applyOutfitPhysics(shipData.physics, outfits in Map order)`. (Each oütf
/// holds a key once, so the order of an oütf's own keys changes nothing.)
///
/// The one place where the sum is finished: the bundle's ShipPhysics is checked
/// against it, the providers, every outfit change and spent round, NPCs and
/// fighters take theirs from it. Top speed, acceleration and turn rate of the
/// finished sum are at least 0 (`Math.max(0, ...)`: NaN stays NaN, -0 is 0).
pub fn derive_ship_physics(hull: &ShipPhysics, outfits: &[(u16, f64)], data: &GameTables) -> ShipPhysics {
    let hull_mass = hull.num[phys::MASS];
    let mut p = *hull;
    for &(id, count) in outfits {
        if count <= 0.0 {
            continue;
        }
        let o = &data.outfit_ship[id as usize];
        for k in &o.physics {
            match *k {
                OutfitPhysicsKey::FreeMass => {
                    p.num[phys::FREE_MASS] -= installed_outfit_mass(o, hull_mass) * count;
                }
                OutfitPhysicsKey::Num(i, val) => p.num[i] += val * count,
                OutfitPhysicsKey::Flag(i, b) => p.flag[i] = p.flag[i] || b,
            }
        }
    }
    for k in [phys::SPEED, phys::ACCELERATION, phys::TURN_RATE] {
        p.num[k] = m::js_max(0.0, p.num[k]);
    }
    p
}

/// The four outfit-derived capabilities.
#[derive(Clone, Copy, Debug)]
pub struct Capabilities {
    pub repair: bool,
    pub cloak: CloakCapability,
    pub cloak_scanner: CloakScannerCapability,
    pub iff: bool,
}

/// cloak_plugin.ts `minNonzero`.
fn min_nonzero(a: f64, b: f64) -> f64 {
    if a == 0.0 {
        return b;
    }
    if b == 0.0 {
        return a;
    }
    m::js_min(a, b)
}

/// `deriveRepair`, `deriveCloak`, `deriveCloakScanner`, `deriveIff` over the
/// outfits in Map order (owned ones only: count > 0).
pub fn derive_capabilities(outfits: &[(u16, f64)], data: &GameTables) -> Capabilities {
    let mut caps = Capabilities {
        repair: false,
        cloak: CloakCapability::default(),
        cloak_scanner: CloakScannerCapability::default(),
        iff: false,
    };
    for &(id, count) in outfits {
        if count <= 0.0 {
            continue;
        }
        let o = &data.outfit_ship[id as usize];
        caps.repair |= o.repair_system;
        caps.iff |= o.iff;
        if o.cloak.is_cloak {
            let (mc, c) = (caps.cloak, o.cloak);
            caps.cloak = CloakCapability {
                is_cloak: true,
                can_cloak: true,
                faster_fading: mc.faster_fading || c.faster_fading,
                hides_from_radar: mc.hides_from_radar || c.hides_from_radar,
                drops_shields_on_activate: mc.drops_shields_on_activate || c.drops_shields_on_activate,
                deactivates_when_hit: mc.deactivates_when_hit || c.deactivates_when_hit,
                area_cloak: mc.area_cloak || c.area_cloak,
                fuel_per_second: min_nonzero(mc.fuel_per_second, c.fuel_per_second),
                shield_per_second: min_nonzero(mc.shield_per_second, c.shield_per_second),
                raw_mod_val: mc.raw_mod_val | c.raw_mod_val,
            };
        }
        if o.cloak_scanner.is_cloak_scanner {
            let (ms, s) = (caps.cloak_scanner, o.cloak_scanner);
            caps.cloak_scanner = CloakScannerCapability {
                is_cloak_scanner: true,
                has_scanner: true,
                reveals_on_radar: ms.reveals_on_radar || s.reveals_on_radar,
                reveals_on_screen: ms.reveals_on_screen || s.reveals_on_screen,
                targets_untargetable: ms.targets_untargetable || s.targets_untargetable,
                targets_cloaked: ms.targets_cloaked || s.targets_cloaked,
                raw_mod_val: ms.raw_mod_val | s.raw_mod_val,
            };
        }
    }
    caps
}

/// outfit_plugin.ts `deriveWeaponsState`.
pub fn derive_weapons_state(o: &[(u16, f64)], data: &GameTables, mixed: &[Mixed]) -> Vec<WeaponSlot> {
    let mut ws: Vec<WeaponSlot> = Vec::new();
    for &(id, count) in o {
        for &(weapon, each) in &data.outfit_mounts[id as usize].weapons {
            let at = match ws.iter().position(|s| s.weapon == weapon) {
                Some(at) => at,
                None => {
                    let info = &data.weapon_mounts[weapon as usize];
                    ws.push(WeaponSlot { weapon, fire_group: info.fire_group, statics: static_of(weapon, o, data, mixed),
                        ..WeaponSlot::BLANK });
                    ws.len() - 1
                }
            };
            ws[at].count += each * count;
        }
    }
    ws
}

/// jamming_plugin.ts `deriveJamming`.
pub fn derive_jamming(o: &[(u16, f64)], hull: Option<u32>, data: &GameTables) -> [f64; 4] {
    let mut total = [0.0; 4];
    for &(id, count) in o {
        if count > 0.0 {
            for (t, j) in total.iter_mut().zip(data.outfit_mounts[id as usize].jamming) {
                *t += j;
            }
        }
    }
    if let Some(s) = hull {
        for (t, j) in total.iter_mut().zip(data.ship_state[s as usize].inherited_jamming) {
            *t += j;
        }
    }
    total
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cloak_merge_takes_the_cheapest_nonzero_drain() {
        assert_eq!(min_nonzero(0.0, 3.0), 3.0);
        assert_eq!(min_nonzero(5.0, 0.0), 5.0);
        assert_eq!(min_nonzero(5.0, 3.0), 3.0);
    }
}
