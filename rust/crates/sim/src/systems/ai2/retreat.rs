//! npc/npc_retreat.ts: a warship of a gövt with Flags 0x0010 breaks off at
//! 25% shield when it is under heavy fire or outmatched.

use crate::components::{Npc, NpcMode, Stat};
use crate::groups::NpcExtra;
use detmath as m;
use detmath::Random;

const RETREAT_SHIELD_FRACTION: f64 = 0.25;
const HEAVY_FIRE_RATE_PER_S: f64 = 0.06;
const HEAVY_FIRE_LOAD: f64 = 0.10;
const HEAVY_FIRE_RESUME_S: f64 = 4.0;
const HEAVY_FIRE_LOAD_CAP: f64 = HEAVY_FIRE_LOAD + HEAVY_FIRE_RATE_PER_S * HEAVY_FIRE_RESUME_S;
const RETREAT_JUMP_CHANCE_FITTED: f64 = 13.0 / 28.0;
pub const RETREAT_STANDOFF_MIN: f64 = 360.0;
pub const RETREAT_STANDOFF_MAX: f64 = 420.0;
pub const RETREAT_STANDOFF_HOLD_SPEED: f64 = 40.0;
const LEAK_PER_MS: f64 = HEAVY_FIRE_RATE_PER_S / 1000.0;

/// `damageLoadNow`.
fn damage_load_now(x: &NpcExtra, now: f64) -> f64 {
    match (x.damage_load, x.damage_load_at) {
        (Some(load), Some(at)) => m::js_max(0.0, load - LEAK_PER_MS * m::js_max(0.0, now - at)),
        _ => 0.0,
    }
}

/// `addDamageLoad`.
pub fn add_damage_load(x: &mut NpcExtra, fraction: f64, now: f64) {
    x.damage_load = Some(m::js_min(HEAVY_FIRE_LOAD_CAP, damage_load_now(x, now) + m::js_max(0.0, fraction)));
    x.damage_load_at = Some(now);
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Retreat { Jump, Standoff }

/// `warshipRetreat`.
#[allow(clippy::too_many_arguments)]
pub fn warship_retreat(npc: &Npc, x: &mut NpcExtra, shield: Option<&Stat>, now: f64, has_threat: bool,
    favorable: bool, rng: &mut Random, can_leave: bool) -> Option<Retreat> {
    let load = damage_load_now(x, now);
    if load <= 0.0 {
        x.damage_load = None;
        x.damage_load_at = None;
    }
    if can_leave && npc.mode == Some(NpcMode::Flee) && x.retreat_since.is_some() {
        return Some(Retreat::Jump);
    }
    let weak = shield.is_some_and(|s| s.max > 0.0 && s.current < RETREAT_SHIELD_FRACTION * s.max);
    if !weak {
        x.retreat_jump = None;
    }
    let losing = weak && (load > HEAVY_FIRE_LOAD || (has_threat && !favorable));
    if !losing {
        x.retreat_since = None;
        return None;
    }
    x.retreat_since.get_or_insert(now);
    if x.retreat_jump.is_none() {
        x.retreat_jump = Some(rng.next() < RETREAT_JUMP_CHANCE_FITTED);
    }
    if !has_threat {
        return if can_leave { Some(Retreat::Jump) } else { None };
    }
    if can_leave && x.retreat_jump == Some(true) {
        return Some(Retreat::Jump);
    }
    Some(Retreat::Standoff)
}
