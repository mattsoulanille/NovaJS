//! Ionization (combat2 stage). Ports of
//!
//! - ship/ship_plugin.ts `ShipIonizationProvider` (reconcileStat on
//!   ShipPhysics.ionization / deionize) and `ShipIonizationColorProvider`:
//!   every genesis ship already holds both, ShipPhysics never changes in the
//!   stage (no outfit edits), so after genesis both are no-ops; checked;
//! - ship/ionization_plugin.ts `IonizedSystem` (`ionizedNow`), `ionSlowdown`
//!   (`ion_factors`, multiplied in by the travel track's
//!   EffectiveMovementPhysics, crate::systems::travel);
//! - ship/health_plugin.ts `IonizationRecharge` (the uncapped stat step);
//! - ship/shield_flash.ts `shieldFlashOf` (DamageSystem's flash) and
//!   `ShieldFlashEndSystem`.
//!
//! IonizedEvent has no handler in the sim (the ship animation's tint reads
//! IsIonizedComponent), so emitting it is not ported.

use crate::components::*;
use crate::data::Data;
use crate::groups::{ShieldFlash, ShipStatus};
use crate::world::World;
use detmath as m;

/// ionization_plugin.ts `ION_CHARGE_HOLD`.
const ION_CHARGE_HOLD: f64 = 0.7;
/// ionization_plugin.ts `ION_IONIZED_FRACTION`.
const ION_IONIZED_FRACTION: f64 = 1.0 / 3.0;
/// ionization_plugin.ts `ION_TURN_STEP = FPS * Math.PI / 180`.
const ION_TURN_STEP: f64 = 30.0 * m::PI / 180.0;
/// shield_flash.ts `SHIELD_FLASH_LEVELS`.
const SHIELD_FLASH_LEVELS: f64 = 32.0;
/// shield_flash.ts `SHIELD_FLASH_STEP_MS = 1000 / 30`.
const SHIELD_FLASH_STEP_MS: f64 = 1000.0 / 30.0;

/// TS `ShipIonizationProvider` + `ShipIonizationColorProvider`: every ship
/// holds both components from genesis and its bounds never change.
pub fn ship_ionization_providers(w: &World) {
    for e in &w.entities {
        ship_ionization_check(w, &e.c);
    }
}

#[inline(always)]
pub(crate) fn ship_ionization_check(w: &World, c: &crate::components::Components) {
    {
        if c.ship.is_none() {
            return;
        }
        let st = w.group::<ShipStatus>(c);
        let ok = st.is_some_and(|s| {
            s.ionization.is_some() && s.ionization_color.is_some()
        });
        if !ok {
            panic!("unsupported in the combat2 stage: a ship without its Ionization / \
                IonizationColorComponent (only genesis ships are ported)");
        }
    }
}

/// ionization_plugin.ts `ionizedNow`.
fn ionized_now(s: &Stat) -> bool {
    if s.max <= 0.0 {
        return false;
    }
    s.current > s.max * ION_IONIZED_FRACTION
}

/// TS `IonizedSystem` (args: Ionization, Optional IsIonizedComponent).
pub fn ionized_system(w: &mut World) {
    for st in w.ship_status.slots_mut() {
        ionized_at(st);
    }
}

#[inline(always)]
pub(crate) fn ionized_at(st: &mut ShipStatus) {
    let Some(ion) = st.ionization else { return };
    let now = ionized_now(&ion);
    if st.is_ionized == Some(now) {
        return;
    }
    st.is_ionized = Some(now);
    // emit(IonizedEvent): no sim handler.
}

/// TS `IonizationRecharge` (health_plugin rechargeSystem: not
/// disable-suspended, uncapped).
pub fn ionization_recharge(w: &mut World) {
    let delta_s = w.time.delta_s;
    for st in w.ship_status.slots_mut() {
        ionization_recharge_at(st, delta_s);
    }
}

#[inline(always)]
pub(crate) fn ionization_recharge_at(st: &mut ShipStatus, delta_s: f64) {
    {
        let Some(s) = st.ionization.as_mut() else { return };
        if s.recharge == 0.0 && s.current >= s.min && s.current <= s.max {
            return;
        }
        if s.max > 0.0 {
            // Stat.stepUncapped
            let next = s.current + s.recharge * delta_s;
            let ceiling = m::js_max(s.max, s.current);
            s.current = m::js_max(s.min, m::js_min(ceiling, next));
        } else {
            s.current = m::js_max(s.min, m::js_min(s.max, s.current + s.recharge * delta_s));
        }
    }
}

/// ionization_plugin.ts `turnDegreesPerFrame`.
fn turn_degrees_per_frame(turn_rate: f64) -> f64 {
    m::round(turn_rate / ION_TURN_STEP * 1e9) / 1e9
}

/// ionization_plugin.ts `ionSlowdown` → (acceleration, turnRate); the top
/// speed factor is always 1.
pub(crate) fn ion_slowdown(ion: Option<&Stat>, raw_turn_rate: f64) -> (f64, f64) {
    let Some(ion) = ion else { return (1.0, 1.0) };
    if ion.max <= 0.0 || !(ion.current > 0.0) {
        return (1.0, 1.0);
    }
    let q = ion.current / ion.max;
    let acc = 1.0 - m::js_min(q, ION_CHARGE_HOLD);
    let dpf = turn_degrees_per_frame(raw_turn_rate);
    let turn = if !(dpf > 0.0) {
        1.0
    } else {
        let kept = m::floor(dpf * (1.0 - m::js_min(q, ION_CHARGE_HOLD)));
        m::js_max(0.0, kept) / m::js_max(1.0, m::floor(dpf))
    };
    (acc, turn)
}

/// ionization_plugin.ts `ionSlowdown` of entity `i` (acceleration and turn
/// rate factors; the max speed is not cut): EffectiveMovementPhysics
/// (crate::systems::travel) multiplies them in. (1, 1) without a charge.
pub fn ion_factors(w: &World, i: usize, raw_turn_rate: f64) -> (f64, f64) {
    let st = w.group::<ShipStatus>(&w.entities[i].c);
    ion_slowdown(st.and_then(|s| s.ionization.as_ref()), raw_turn_rate)
}

/// shield_flash.ts `shieldFlashOf` for a ship (`ship`: its `ship_ids`
/// index).
pub fn shield_flash_of(data: &Data, ship: Option<u32>, shield: &Stat, time: f64) -> Option<ShieldFlash> {
    let ship = ship?;
    if !data.ship_shield_image[ship as usize] || !(shield.current > 0.0) || !(shield.max > 0.0) {
        return None;
    }
    let level = m::js_min(SHIELD_FLASH_LEVELS,
        m::round(SHIELD_FLASH_LEVELS * shield.current / shield.max));
    if level > 0.0 { Some(ShieldFlash { level, since: time }) } else { None }
}

/// shield_flash.ts `shieldFlashLevel`.
fn shield_flash_level(f: &ShieldFlash, now: f64) -> f64 {
    let age = now - f.since;
    if age < 0.0 {
        return 0.0;
    }
    m::js_max(0.0, f.level - m::floor(age / SHIELD_FLASH_STEP_MS + 1e-6))
}

/// TS `ShieldFlashEndSystem`.
pub fn shield_flash_end_system(w: &mut World) {
    let now = w.time.time;
    for st in w.ship_status.slots_mut() {
        if let Some(f) = st.shield_flash {
            if shield_flash_level(&f, now) <= 0.0 {
                st.shield_flash = None;
            }
        }
    }
}
