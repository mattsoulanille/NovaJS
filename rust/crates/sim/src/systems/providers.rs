//! TS `Provide` systems that complete entities missing a component
//! (nova_ecs provide.ts: on a StepEvent a provider visits only entities
//! WITHOUT its component). A session begins with a world that nobody has
//! stepped, and ships come in later: from the player stage on, `head_providers`
//! gives all of it in the first step of each (a stellar's picture: travel.rs). The earlier stages get their
//! rooms after a step of TS and insert no ship, so what is theirs alone
//! here only asserts. A shot lacks its clock in every stage.
//!
//! The `update` re-derivations (a provider re-running when a watched
//! component is reassigned) never trigger in the slice: nothing reassigns
//! ShipData, WeaponsState or OutfitsState (WeaponsSystem's ammo spend edits
//! OutfitsState in place and, for an ammo oütf that grants no capability,
//! does not reassign it: ship/outfit_edits.ts outfitsEdited).

use crate::components::{Components, Kind};
use crate::world::World;

/// TS `ShipMovementPhysicsProvider` (nova ship/ship_plugin.ts): provides
/// MovementPhysics (`getShipMovementPhysics`) from ShipPhysicsComponent for
/// an entity lacking it. No `update`: a re-derived ShipPhysics does not
/// re-provide (EffectiveMovementPhysics, ship stage, follows it instead).
/// Genesis ships hold MovementPhysics and none is inserted mid-run.
pub fn ship_movement_physics_provider(w: &mut World) {
    for i in 0..w.entities.len() {
        ship_movement_physics_at(w, i);
    }
}

/// `ship_movement_physics_provider` on entity `i`.
#[inline(always)]
pub(crate) fn ship_movement_physics_at(w: &mut World, i: usize) {
    let e = &mut w.entities[i];
    if e.c.physics.is_some() {
        return;
    }
    let Some(h) = e.c.parts else { return };
    if let Some(sp) = w.ship_parts.get(h).ship_physics.as_ref() {
        e.c.physics = Some(crate::systems::ship::get_ship_movement_physics(sp));
    }
}

/// TS `ShipAnimationProvider` (ship_plugin.ts): AnimationComponent from
/// ShipData for a ship lacking it.
pub fn ship_animation_provider(w: &mut World) {
    for e in &w.entities {
        ship_animation_check(&e.c);
    }
}

#[inline(always)]
fn ship_animation_check(c: &Components) {
    if c.ship.is_some() && c.animation.is_none() {
        panic!("unsupported in the slice: a ship inserted mid-run (no AnimationComponent)");
    }
}

/// TS `ShipTaretComponentProvider` (sic, ship_plugin.ts): an empty
/// TargetComponent for a ship lacking one.
pub fn ship_target_component_provider(w: &mut World) {
    for e in &w.entities {
        ship_target_component_check(&e.c);
    }
}

#[inline(always)]
fn ship_target_component_check(c: &Components) {
    if c.ship.is_some() && c.target.is_none() {
        panic!("unsupported in the slice: a ship inserted mid-run (no TargetComponent)");
    }
}

/// TS `WeaponsComponentProvider` (combat/fire_weapon_plugin.ts): an empty
/// local weapon state map for an entity with WeaponsState lacking one. (Its keys
/// come at WeaponsSystem's first visit, which passes a disabled ship by.)
pub fn weapons_component_provider(w: &mut World) {
    for p in w.ship_parts.slots_mut() {
        if p.weapons_state.is_some() && p.weapons_local.is_none() {
            p.weapons_local = Some(crate::components::WeaponsLocal::EMPTY);
        }
    }
}

/// TS `OutfitWeaponProvider` (ship/outfit_plugin.ts): WeaponsState from
/// OutfitsState for an entity lacking it.
pub fn outfit_weapon_provider(w: &mut World) {
    for p in w.ship_parts.slots() {
        if p.outfits.is_some() && p.weapons_state.is_none() {
            panic!("unsupported in the slice: OutfitsState without WeaponsState mid-run");
        }
    }
}

/// TS `CreateTimeProvider` (core/create_time.ts): every entity lacking
/// CreateTime gets `time.time`. In the slice that is each projectile, on the
/// tick after it was fired (the provider runs before WeaponsSystem).
pub fn create_time_provider(w: &mut World) {
    let now = w.time.time;
    for e in w.entities.iter_mut() {
        // (A tombstone is not an entity; none exists this early in a step.)
        if e.c.create_time.is_none() && e.c.kind != Kind::Removed {
            e.c.create_time = Some(now);
        }
    }
}

/// TS `ShipCollisionInteractionProvider` (ship/ship_plugin.ts): a ship's
/// CollisionVulnerability from its ShipData. Genesis ships have it, no ship
/// is inserted mid-run and ShipData is never reassigned (its `update`).
pub fn ship_collision_interaction_provider(w: &mut World) {
    for e in &w.entities {
        ship_collision_interaction_check(&e.c);
    }
}

#[inline(always)]
fn ship_collision_interaction_check(c: &Components) {
    if c.ship.is_some() && c.vulnerable_to.is_none() {
        panic!("unsupported in the slice: a ship inserted mid-run (no CollisionVulnerability)");
    }
}

/// TS `ShipShieldProvider` / `ShipArmorProvider` (ship_plugin.ts
/// `shipStatSystem`, args ShipPhysicsComponent): each step, reconciles the
/// ship's Shield / Armor bounds (max, min, recharge) with its
/// ShipPhysicsComponent (`shipShieldBounds` / `shipArmorBounds`) and
/// creates the stat if missing (crate::systems::ship::reconcile_stat).
/// ShipPhysics changes when a spent round carries physics
/// (crate::systems::ship::refresh_after_spend).
pub fn ship_stat_provider(w: &mut World, shield: bool) {
    for i in 0..w.entities.len() {
        ship_stat_at(w, i, shield);
    }
}

/// `ship_stat_provider` on entity `i`.
#[inline(always)]
pub(crate) fn ship_stat_at(w: &mut World, i: usize, shield: bool) {
    let e = &mut w.entities[i];
    let Some(h) = e.c.parts else { return };
    let Some(sp) = w.ship_parts.get(h).ship_physics.as_ref() else { return };
    if shield {
        let max = sp.shield();
        crate::systems::ship::reconcile_stat(&mut e.c.shield, max,
            crate::systems::ship::shield_floor(max), sp.shield_recharge(), sp.shield());
    } else {
        crate::systems::ship::reconcile_stat(&mut e.c.armor, sp.armor(), 0.0,
            sp.armor_recharge(), sp.armor());
    }
}

/// The Provide systems at the head of every combat stage's order, from
/// CreateTimeProvider to ShipTaretComponentProvider, and
/// ProjectileAnimationProvider, which follows them, in ONE pass over the
/// entities (`create_time_provider` ... `ship_target_component_provider`
/// above, those that ask only for a ship as `derive::provide_at`, the ship
/// track's providers). Fusing
/// them is exact: each of them visits the entities in insertion order and
/// reads or writes only the visited entity's own components and groups
/// (plus `Data` and time); none inserts or removes an
/// entity; only ShipMovementStateProvider draws from the RNG. So running
/// them entity by entity, each entity through the systems in system order,
/// gives the same writes and the same draws in the same order as running
/// them system by system (each system's writes to entity `i` are seen by
/// the later systems on `i` exactly as before, and no system reads another
/// entity). Group slots may be allocated in another order across entities,
/// which nothing can observe (crate::groups). A refusal panics either way.
/// Which systems a stage runs is its TS order (`SYSTEM_ORDER_*`):
///
/// | stage | systems |
/// |---|---|
/// | combat, ai | CreateTime, ShipCollisionInteraction, ShipAnimation, ShipMovementPhysics, ShipShield, ShipArmor, ShipTaretComponent |
/// | combat2 | + ShipIonization(+Color) (asserts) before ShipTaretComponent |
/// | ship, ai2 | + ShipData, ShipOutfits, ShipPhysics, ShipFuel, ShipIonization(+Color), ShipMovementState |
pub fn head_providers(w: &mut World, data: &crate::data::Data) {
    use crate::data::Stage;
    use crate::systems::{ionization, ship};
    let stage = data.stage;
    debug_assert!(stage.has_combat());
    let now = w.time.time;
    let ship_track = stage.has_ship();
    let ion_assert = stage == Stage::Combat2;
    // The ships' providers, then CreateTimeProvider on everything else.
    for k in 0..w.kinds.ships.len() {
        let i = w.kinds.ships[k] as usize;
        // CreateTimeProvider (no tombstone exists this early in a step).
        let c = &mut w.entities[i].c;
        if c.create_time.is_none() && c.kind != Kind::Removed {
            c.create_time = Some(now);
        }
        crate::systems::derive::provide_at(w, data, i);
        // ShipDataProvider: a no-op (ship::ship_data_provider).
        if ship_track {
            ship::ship_outfits_check(w, i);
            ship::ship_physics_at(w, data, i);
        }
        ship_movement_physics_at(w, i);
        ship_stat_at(w, i, true);
        ship_stat_at(w, i, false);
        if ship_track {
            ship::ship_fuel_at(w, data, i);
            ship::ship_ionization_at(w, i);
            ship::ship_movement_state_at(w, i);
        }
        if ion_assert {
            ionization::ship_ionization_check(w, &w.entities[i].c);
        }
    }
    for &i in &w.kinds.shots {
        let c = &mut w.entities[i as usize].c;
        c.create_time.get_or_insert(now);
        crate::systems::combat::projectile_animation_at(c, data);
    }
    for &i in w.kinds.rest.iter().chain(&w.kinds.beams) {
        w.entities[i as usize].c.create_time.get_or_insert(now);
    }
}
