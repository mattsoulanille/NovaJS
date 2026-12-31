//! What a player's controls do: ship/ship_control.ts
//! (ApplyHeldControlEventsSystem), combat/weapon_plugin.ts
//! ControlPlayerWeapons, travel/ship_controller_plugin.ts ControlPlayerShip,
//! the afterburner of travel/afterburner_plugin.ts, and
//! ship/death_plugin.ts PlayerDeathSystem.

use super::{key, Analog, Controls, HeldKeys};
use crate::components::*;
use crate::data::Data;
use crate::events::Event;
use crate::groups::{PlayerState, ShipStatus, TravelState};
use crate::math::{Angle, Position};
use crate::systems::combat;
use crate::world::{Uuid, World};
use detmath as m;

pub const AFTERBURNER_FACTOR: f64 = 1.8;
pub const AFTERBURNER_THRUST_FACTOR: f64 = 5.4;
pub const STRICT_PLAY_SPEED_FACTOR: f64 = 2.0 / 3.0;

/// TS `ApplyHeldControlEventsSystem` (HeldControlEvent handler).
pub fn apply_held_control_events(w: &mut World, uuid: Uuid, held: &HeldKeys) {
    let Some(i) = w.index_of(uuid) else { return };
    let Some(c) = w.group_mut::<PlayerState>(i).and_then(|p| p.controls.as_mut()) else { return };
    c.decay();
    *c = Controls { down: c.down & !held.mask | held.keys.down, start: held.keys.start };
    w.events.push(Event::ShipControl { target: uuid });
}

/// TS `ControlPlayerWeapons` (ShipControlEvent handler; args
/// ShipControlState, WeaponsState, WeaponsComponent, ActiveSecondaryWeapon).
pub fn control_player_weapons(w: &mut World, data: &Data, uuid: Uuid) {
    let Some(i) = w.index_of(uuid) else { return };
    let (Some(ph), Some(h)) = (w.entities[i].c.player, w.entities[i].c.parts) else { return };
    let World { player, ship_parts, .. } = w;
    let p = player.get_mut(ph);
    let (parts, spill) = ship_parts.split(h);
    let (Some(keys), Some(active)) = (p.controls, p.active_secondary.as_mut()) else { return };
    if parts.weapons_local.is_none() {
        return;
    }
    let Some(slots) = parts.state_mut(spill) else { return };
    let mut n = 1; // [undefined, ...the secondaries]
    let mut index = if active.0.is_some() { -1i64 } else { 0 };
    for s in slots.iter_mut() {
        s.firing = false;
        if s.fire_group == FireGroup::Secondary {
            if Some(s.weapon) == active.0 {
                index = n;
            }
            n += 1;
        }
    }
    let mut changed = true;
    if keys.started(key::RESET_SECONDARY) {
        index = 0;
    } else if keys.started(key::PREVIOUS_SECONDARY) {
        index -= 1;
    } else if keys.started(key::NEXT_SECONDARY) {
        index += 1;
    } else {
        changed = false;
    }
    let index = index.rem_euclid(n);
    active.0 = None;
    if index > 0 {
        // The weapon selected now; with none selected nothing secondary fires.
        let s = slots.iter_mut().filter(|s| s.fire_group == FireGroup::Secondary)
            .nth(index as usize - 1).expect("counted");
        active.0 = Some(s.weapon);
        s.firing = keys.down(key::FIRE_SECONDARY);
    }
    let secondary = active.0;
    let firing = keys.down(key::FIRE_PRIMARY);
    for s in slots.iter_mut().filter(|s| s.fire_group == FireGroup::Primary) {
        s.firing = firing;
    }
    if changed {
        crate::outbox::tell(w, "ChangeSecondaryEvent", Some(&[uuid]), |r, _|
            r.text_or_null("secondary", secondary.map(|s| data.weapons[s as usize].id.as_str())));
    }
}

/// TS `ControlPlayerShip` (args ShipControlState, MovementState,
/// MovementPhysics, TargetComponent).
pub fn control_player_ship(w: &mut World) {
    if !super::any(w) {
        return;
    }
    for k in 0..w.kinds.ships.len() {
        let i = w.kinds.ships[k] as usize;
        let c = &w.entities[i].c;
        let Some(p) = w.group::<PlayerState>(c) else { continue };
        let (Some(keys), analog) = (p.controls, p.analog) else { continue };
        let autopilot = super::nav::autopilot_stick(p);
        let planet: Option<Uuid> = p.stellar.and_then(|t| t.target);
        let c = &mut w.entities[i].c;
        let (Some(ms), Some(physics), Some(target)) = (c.movement.as_mut(), c.physics.as_ref(), c.target) else {
            continue;
        };
        let inertial = physics.movement_type == MovementType::Inertial;
        ms.accelerating = if keys.down(key::ACCELERATE) { 1.0 } else { 0.0 };
        ms.turning = (if keys.down(key::TURN_LEFT) { -1.0 } else { 0.0 })
            + (if keys.down(key::TURN_RIGHT) { 1.0 } else { 0.0 });
        ms.set_turn_to(None);
        if keys.down(key::POINT_TO) {
            if let Some(t) = target.or(planet) {
                ms.set_turn_to_target(t);
            }
        }
        let reverse = keys.down(key::REVERSE);
        ms.turn_back = inertial && reverse;
        if !inertial && reverse {
            ms.accelerating += -1.0;
        }
        if let Some(a) = analog {
            apply_analog_steering(ms, inertial, &a);
        }
        if let Some(a) = autopilot {
            apply_analog_steering(ms, inertial, &a);
        }
    }
}

/// ship_controller_plugin.ts `applyAnalogSteering`.
fn apply_analog_steering(ms: &mut MovementState, inertial: bool, a: &Analog) {
    if let Some(t) = a.throttle {
        ms.accelerating = if inertial { m::js_max(0.0, t) } else { t };
    }
    if let Some(h) = a.heading {
        // (`new Angle` wraps; an Angle that already equals it is kept.)
        ms.set_turn_to(Some(Angle::new(h)));
        ms.turn_back = false;
    }
}

/// EffectiveMovementPhysics' part for a ship of a player: the afterburner
/// (burns its fuel, holds the throttle) and strict play. Returns (strict,
/// boost, thrust); all 1 for anyone else.
#[inline(always)]
pub fn burn(w: &mut World, i: usize, afterburner: f64, delta_s: f64) -> (f64, f64, f64) {
    let c = &w.entities[i].c;
    match c.player {
        None => (1.0, 1.0, 1.0),
        Some(ph) => burn_player(w, i, ph, afterburner, delta_s),
    }
}

#[inline(never)]
fn burn_player(w: &mut World, i: usize, ph: crate::groups::Slot, afterburner: f64, delta_s: f64) -> (f64, f64, f64) {
    let jumping = w.group::<TravelState>(&w.entities[i].c).is_some_and(|t| t.jump.is_some());
    let World { player, ship_parts, entities, .. } = w;
    let p = player.get(ph);
    let c = &mut entities[i].c;
    let strict = if p.strict == Some(true) { STRICT_PLAY_SPEED_FACTOR } else { 1.0 };
    if !jumping && c.disabled.is_none() && p.controls.is_some_and(|k| k.down(key::AFTERBURNER)) && afterburner > 0.0 {
        let fuel = c.parts.and_then(|h| ship_parts.get_mut(h).fuel.as_mut()).filter(|f| f.current > 0.0);
        if let Some(f) = fuel {
            f.current = m::js_max(f.min, f.current - afterburner * delta_s);
            c.movement.as_mut().expect("a ship's MovementState").accelerating = 1.0;
            return (strict, AFTERBURNER_FACTOR, AFTERBURNER_THRUST_FACTOR);
        }
    }
    (strict, 1.0, 1.0)
}

/// TS `PlayerDeathSystem` (DeathEvent handler; ControlledBy, MovementState):
/// back to full health at the system's centre, or gone if the pilot plays
/// without respawns.
pub fn player_death_system(w: &mut World, data: &Data, uuid: Uuid) {
    let Some(i) = w.index_of(uuid) else { return };
    let Some(p) = w.group::<PlayerState>(&w.entities[i].c) else { return };
    let ends = p.no_respawn == Some(true);
    if w.entities[i].c.movement.is_none() {
        return;
    }
    if ends {
        combat::delete_entity(w, data, uuid);
        return;
    }
    if let Some(st) = w.group_mut::<ShipStatus>(i) {
        if let Some(ion) = st.ionization.as_mut() {
            ion.current = 0.0;
        }
    }
    let c = &mut w.entities[i].c;
    for s in [c.shield.as_mut(), c.armor.as_mut()].into_iter().flatten() {
        s.current = s.max;
    }
    let ms = c.movement.as_mut().unwrap();
    ms.position = Position::new(0.0, 0.0);
    ms.set_teleport_count(Some(ms.teleport_count().unwrap_or(0.0) + 1.0));
}
