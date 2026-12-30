//! NpcSteeringSystem beyond the ai stage's inertial attack / patrol arms:
//! npc_steering.ts's travel, dwell, board, scan, flee, gate and held
//! depart arms, orbits, stand-off and swarm hulls, retreats, and every arm
//! of an inertialess hull (npc/inertialess_steering.ts). Also
//! NpcAfterburnerSystem.
//!
//! A TS `Position`'s add / subtract / scale / normalize wrap, a `Vector`'s
//! do not: each expression below keeps the class the TS has.

use super::{decide, plunder, scan, HoldReason};
use crate::components::*;
use crate::data::*;
use crate::math::{Angle, Position, Vec2};
use crate::systems::npc::{self, pos_normalize, pos_scale, Steer, ATTACK_STANDOFF, WAYPOINT_RADIUS};
use crate::systems::travel::{self, JUMP_DISTANCE, NPC_DEPART_RADIUS};
use crate::world::{Uuid, World};
use detmath as m;

const TRADER_DWELL_MS: f64 = 15_000.0;
const PLANET_ARRIVE_RADIUS: f64 = 90.0;
const PLANET_ARRIVE_SPEED: f64 = 50.0;
const SHUTTLE_DWELL_MS: f64 = 4_000.0;
const SHUTTLE_ONE_STOP_DWELL_MS: f64 = 6_000.0;
const SHUTTLE_ARRIVE_RADIUS: f64 = 30.0;
const SHUTTLE_REST_SPEED: f64 = 0.01;
const GATE_ENTER_RADIUS: f64 = 40.0;
const GATE_ENTER_SPEED: f64 = 80.0;
const STANDOFF_RETREAT_SECONDS: f64 = 3.7;
const STANDOFF_REACH_FRACTION: f64 = 0.9;
const STANDOFF_APPROACH_FRACTION: f64 = 0.7;
const STANDOFF_CREEP_SPEED: f64 = 4.5;
const STANDOFF_CREEP_RANGE: f64 = 1000.0;
const STANDOFF_CLOSING_SPEED: f64 = 20.0;
const STANDOFF_HULL_BAND: f64 = 30.0;
const STANDOFF_HOLD_DEADBAND_TICKS: f64 = 3.0;
const STANDOFF_HOLD_THRUST_TOLERANCE: f64 = 0.2;
const STANDOFF_HOLD_BURN_TOLERANCE: f64 = 0.4;
const STANDOFF_MIN_REACH: f64 = 525.0;
const STANDOFF_SHORT_GUN_FRACTION: f64 = 1.07;
const STANDOFF_RETREAT_MAX: f64 = 1050.0;
const STANDOFF_MIN_TURRET_REACH: f64 = 160.0;
const INTERCEPTOR_ORBIT_RADIUS: f64 = 400.0;
const ORBIT_CORRECTION_DISTANCE: f64 = 200.0;
const ORBIT_MAX_CORRECTION: f64 = 3.0;
const ORBIT_COURSE_GAIN: f64 = 2.0;
const BUZZ_THRUST_TOLERANCE: f64 = 0.6;
const ARRIVE_GOAL_PULL_FRACTION: f64 = 0.25;
const FLEE_JUMP_BLOCK_RANGE: f64 = 500.0;
const FLEE_JUMP_BLOCK_HALF_ANGLE: f64 = m::PI / 3.0;
const INERTIALESS_APPROACH_BRAKE_FRACTION: f64 = 0.5;
const INERTIALESS_APPROACH_TURN_FRACTION: f64 = 0.5;
const CONTRABAND_SIT_RADIUS: f64 = 40.0;
const CONTRABAND_SIT_STOP_SPEED: f64 = 3.0;
const MINE_STANDOFF_FRACTION: f64 = 0.6;
const MINE_HOLD_SPEED: f64 = 30.0;
const SCOOP_ARRIVE_RADIUS: f64 = 10.0;
const SCOOP_ARRIVE_SPEED: f64 = 60.0;
const AI_AFTERBURNER_FACTOR: f64 = 1.6;

/// TS `ArrivePhysics`: the steering physics and `inertialess`.
#[derive(Clone, Copy)]
struct Arrive {
    p: Steer,
    inertialess: bool,
    dt: f64,
}

#[inline]
fn here(ms: &MovementState) -> Angle {
    Angle::new(ms.rotation.angle)
}

#[inline]
fn off(ms: &MovementState, heading: Angle) -> f64 {
    m::abs(ms.rotation.distance_to(heading).angle)
}

// ------------------------------------------------------------ inertialess

/// `inertialessThrottle`.
fn throttle(ms: &MovementState, desired: Vec2, acceleration: f64, dt: f64) -> f64 {
    let forward = ms.rotation.unit_vector();
    let speed = m::js_max(0.0, forward.x * desired.x + forward.y * desired.y);
    let current = ms.target_speed().unwrap_or_else(|| ms.velocity.length());
    let step = acceleration * dt;
    if step > 0.0 { m::js_max(-1.0, m::js_min(1.0, (speed - current) / step)) } else { 0.0 }
}

/// `flyInertialess`.
pub(crate) fn fly(ms: &mut MovementState, desired: Vec2, heading: TurnTo, acceleration: f64, dt: f64) {
    ms.turn_back = false;
    ms.set_turn_to_val(heading);
    ms.accelerating = throttle(ms, desired, acceleration, dt);
}

/// `brakeInertialess`.
pub(crate) fn brake(ms: &mut MovementState, acceleration: f64, dt: f64) {
    let h = here(ms);
    fly(ms, Vec2::new(0.0, 0.0), TurnTo::Angle(h), acceleration, dt);
}

/// `steerInertialessTo` (no standoff, no heading).
fn fly_to(ms: &mut MovementState, goal: Position, a: &Arrive, goal_velocity: Option<Vec2>) {
    fly_to_standoff(ms, goal, &a.p, a.dt, goal_velocity, 0.0, None);
}

/// `steerInertialessTo` with its `standoff` and `heading` (None: absent).
pub(crate) fn fly_to_standoff(ms: &mut MovementState, goal: Position, p: &Steer, dt: f64,
    goal_velocity: Option<Vec2>, standoff: f64, heading: Option<Angle>) {
    let to_goal = goal.subtract(ms.position.v);
    let distance = to_goal.v.length();
    let base = goal_velocity.unwrap_or(Vec2::new(0.0, 0.0));
    if !(distance > 1e-9) {
        let h = heading.unwrap_or_else(|| here(ms));
        fly(ms, base, TurnTo::Angle(h), p.acceleration, dt);
        return;
    }
    // inertialessApproachSpeed(distance - standoff)
    let d = distance - standoff;
    let closing = if !(d > 0.0) { 0.0 } else {
        m::js_min(m::js_min(p.speed,
            m::sqrt(2.0 * INERTIALESS_APPROACH_BRAKE_FRACTION * m::js_max(0.0, p.acceleration) * d)),
            INERTIALESS_APPROACH_TURN_FRACTION * p.turn_rate * d)
    };
    let desired = if closing > 0.0 { base.add(pos_normalize(to_goal, closing).v) } else { base };
    let h = heading.unwrap_or_else(|| to_goal.v.angle());
    fly(ms, desired, TurnTo::Angle(h), p.acceleration, dt);
}

/// `inertialessPhysics(movementPhysics, shipPhysics)`.
pub(crate) fn inertialess_physics(mp: Option<&MovementPhysics>, physics: Option<&ShipPhysics>) -> Option<Steer> {
    match mp {
        Some(p) if p.movement_type == MovementType::Inertialess =>
            Some(Steer { acceleration: p.acceleration, turn_rate: p.turn_rate, speed: p.max_velocity }),
        Some(_) => None,
        None => physics.filter(|p| p.inertialess()).map(raw_steer),
    }
}

/// `{acceleration, turnRate: unchargedTurnRate(turnRate), speed}` of a ShipPhysics.
pub(crate) fn raw_steer(p: &ShipPhysics) -> Steer {
    Steer { acceleration: p.acceleration(), turn_rate: travel::uncharged_turn_rate(p.turn_rate()), speed: p.speed() }
}

// ------------------------------------------------------------ steers

/// `steerArrive`, either kind of hull. Returns arrived.
fn arrive(ms: &mut MovementState, a: &Arrive, goal: Position, radius: f64, speed: f64) -> bool {
    if !a.inertialess {
        return npc::steer_arrive(ms, &a.p, goal, radius, speed);
    }
    // arriveInertialess
    let distance = goal.subtract(ms.position.v).v.length();
    let limited = speed < a.p.speed;
    if distance < radius && (!limited || ms.velocity.length() < speed) {
        if limited {
            brake(ms, a.p.acceleration, a.dt);
        } else {
            ms.accelerating = 0.0;
            ms.turn_back = false;
            let h = here(ms);
            ms.set_turn_to(Some(h));
        }
        return true;
    }
    fly_to(ms, goal, a, None);
    false
}

/// `steerBoard`.
fn board(ms: &mut MovementState, a: &Arrive, prize: &MovementState, docked: bool) {
    if a.inertialess {
        fly_to(ms, prize.position, a, Some(prize.velocity));
        return;
    }
    if docked {
        ms.velocity = prize.velocity;
        ms.accelerating = 0.0;
        ms.turn_back = false;
        let h = here(ms);
        ms.set_turn_to(Some(h));
        return;
    }
    let mut rel = *ms;
    rel.position = ms.position.subtract(prize.position.v);
    rel.velocity = ms.velocity.subtract(prize.velocity);
    npc::steer_arrive(&mut rel, &a.p, Position::new(0.0, 0.0), plunder::NPC_BOARD_REACH,
        plunder::NPC_BOARD_APPROACH_SPEED);
    ms.accelerating = rel.accelerating;
    ms.set_turn_to_val(if rel.turn_back { TurnTo::Angle(rel.velocity.angle().add(m::PI)) } else { rel.turn_to() });
    ms.turn_back = false;
}

/// `steerBuzz`.
fn buzz(ms: &mut MovementState, a: &Arrive, goal: Position) {
    let to_goal = goal.subtract(ms.position.v);
    ms.turn_back = false;
    if to_goal.v.length() < 1e-6 {
        let h = here(ms);
        ms.set_turn_to(Some(h));
        ms.accelerating = 1.0;
        return;
    }
    let mut heading = to_goal.v.angle();
    if !a.inertialess {
        let pull = ARRIVE_GOAL_PULL_FRACTION * a.p.speed;
        let aim = pos_normalize(to_goal, a.p.speed).subtract(ms.velocity).add(pos_normalize(to_goal, pull).v);
        if aim.v.length() > pull / 2.0 {
            heading = aim.v.angle();
        }
    }
    ms.set_turn_to(Some(heading));
    ms.accelerating = if off(ms, heading) < BUZZ_THRUST_TOLERANCE { 1.0 } else { 0.0 };
}

/// `steerOrbit` (`speed`, `acceleration`: the raw ShipPhysics').
fn orbit(ms: &mut MovementState, physics: &ShipPhysics, centre: Position, radius: f64) {
    let from = ms.position.subtract(centre.v).v;
    let distance = from.length();
    let radial = if distance > 1e-9 { from.normalize(1.0) } else { ms.rotation.unit_vector() };
    let tangent = Vec2::new(-radial.y, radial.x);
    let correction = m::js_max(-ORBIT_MAX_CORRECTION, m::js_min(ORBIT_MAX_CORRECTION,
        (distance - radius) / ORBIT_CORRECTION_DISTANCE));
    let course = tangent.subtract(radial.scale(correction)).angle();
    let speed = ms.velocity.length();
    let mut heading = course;
    if speed > 0.1 * physics.speed() && physics.acceleration() > 0.0 {
        let along = ms.velocity.angle();
        let off_course = along.distance_to(course).angle;
        let turn_rate = speed / radius + ORBIT_COURSE_GAIN * off_course;
        let sin_lead = m::js_max(-1.0, m::js_min(1.0, turn_rate * speed / physics.acceleration()));
        heading = along.add(m::asin(sin_lead));
    }
    ms.turn_back = false;
    ms.set_turn_to(Some(heading));
    ms.accelerating = if off(ms, heading) < 0.6 { 1.0 } else { 0.0 };
}

/// `steerStandoff`.
fn standoff(ms: &mut MovementState, a: &Arrive, target: Uuid, enemy: Position, min: f64, max: f64) {
    let from = ms.position.subtract(enemy.v);
    let mid = (min + max) / 2.0;
    let offset = if from.v.length_squared() > 1e-12 { pos_normalize(from, mid).v }
        else { ms.rotation.unit_vector().scale(mid) };
    if arrive(ms, a, enemy.add(offset), (max - min) / 2.0, super::retreat::RETREAT_STANDOFF_HOLD_SPEED) {
        ms.set_turn_to_target(target);
    }
}

/// `steerNoseOnHold`.
fn nose_on_hold(ms: &mut MovementState, target: Uuid, enemy: Position, closing_speed: f64, tick_thrust: f64,
    stop_inward: bool) {
    let to_enemy = enemy.subtract(ms.position.v);
    // `along` is a Position off the enemy, a Vector on top of it.
    let (along, error) = if to_enemy.v.length_squared() > 1e-12 {
        let along = pos_normalize(to_enemy, 1.0);
        (along.v, pos_scale(along, closing_speed).subtract(ms.velocity).v)
    } else {
        let along = ms.rotation.unit_vector();
        (along, along.scale(closing_speed).subtract(ms.velocity))
    };
    let closing = ms.velocity.dot(along);
    ms.turn_back = false;
    if tick_thrust > 0.0 && (error.length() > STANDOFF_HOLD_DEADBAND_TICKS * tick_thrust
        || (stop_inward && closing > closing_speed + tick_thrust / 2.0)) {
        let heading = error.angle();
        ms.set_turn_to(Some(heading));
        ms.accelerating = if off(ms, heading) < STANDOFF_HOLD_BURN_TOLERANCE { 1.0 } else { 0.0 };
        return;
    }
    ms.set_turn_to_target(target);
    ms.accelerating = if tick_thrust > 0.0 && closing + tick_thrust <= closing_speed
        && off(ms, along.angle()) < STANDOFF_HOLD_THRUST_TOLERANCE { 1.0 } else { 0.0 };
}

/// `standoffBand`: (near, far).
fn standoff_band(data: &Data, parts: &ShipParts, spill: &crate::spill::Spill, top_speed: f64, swarms: bool) -> Option<(f64, f64)> {
    let mut longest: Option<bool> = None; // turreted
    let mut reach = 0.0;
    let mut shortest_fixed = f64::INFINITY;
    let slots = parts.state_in(spill).unwrap_or(&[]);
    for s in slots {
        let st = &data.weapon_reach[s.weapon as usize];
        if s.count <= 0.0 || !npc::has_rounds(data, s, parts.outfits_in(spill)) {
            continue;
        }
        if let (false, Some(r)) = (st.turreted, st.reach) {
            if r < shortest_fixed {
                shortest_fixed = r;
            }
        }
        let r = if swarms { st.reach } else { st.sub_reach.or(st.reach) };
        if let Some(r) = r.filter(|r| r.is_finite()) {
            if longest.is_none() || r > reach || (r == reach && !st.turreted) {
                longest = Some(st.turreted);
                reach = r;
            }
        }
    }
    let retreat = m::js_min(STANDOFF_RETREAT_MAX, STANDOFF_RETREAT_SECONDS * m::js_max(0.0, top_speed));
    let Some(turreted) = longest else { return Some((retreat, f64::INFINITY)) };
    if reach < if turreted { STANDOFF_MIN_TURRET_REACH } else { STANDOFF_MIN_REACH } {
        return None;
    }
    let far = STANDOFF_REACH_FRACTION * reach;
    let near = if swarms { m::js_min(retreat, far) } else {
        m::js_min(m::js_min(retreat, STANDOFF_APPROACH_FRACTION * reach), STANDOFF_SHORT_GUN_FRACTION * shortest_fixed)
    };
    Some((near, far))
}

/// The attack arm of a stand-off hull with a band.
#[allow(clippy::too_many_arguments)]
fn hold_band(ms: &mut MovementState, a: &Arrive, target: Uuid, enemy: Position, near: f64, far: f64, swarms: bool,
    tick_acceleration: f64) {
    let to_enemy = enemy.subtract(ms.position.v).v;
    let distance = to_enemy.length();
    let closing_speed = if distance > 1e-6 {
        ms.velocity.x * to_enemy.x / distance + ms.velocity.y * to_enemy.y / distance
    } else { 0.0 };
    const B: f64 = STANDOFF_HULL_BAND;
    if !swarms && distance > near + B && (distance > far + B
        || closing_speed > m::js_min(STANDOFF_CLOSING_SPEED, 0.5 * a.p.speed)) {
        standoff(ms, a, target, enemy, near - B, near + B);
        return;
    }
    let outward = m::js_max(0.0, -closing_speed);
    let stopping = if a.inertialess || !(a.p.turn_rate > 0.0) || !(a.p.acceleration > 0.0) { 0.0 } else {
        outward * m::PI / a.p.turn_rate + outward * outward / (2.0 * a.p.acceleration)
    };
    let inner = near - stopping - B;
    let creeping = swarms && distance > far + B && distance - far <= STANDOFF_CREEP_RANGE;
    if !a.inertialess && distance >= inner && (creeping || distance <= far + B) {
        nose_on_hold(ms, target, enemy, if creeping { STANDOFF_CREEP_SPEED } else { 0.0 }, tick_acceleration * a.dt,
            distance < far - B);
        return;
    }
    if distance >= inner && distance <= far + B {
        let own = ms.position;
        if arrive(ms, a, own, 1.0, 1.0) {
            ms.set_turn_to_target(target);
        }
        return;
    }
    if distance < inner {
        // A plain Vector difference: not wrapped.
        let away = ms.position.v.subtract(enemy.v);
        let heading = if away.length_squared() > 1e-12 { away.angle() } else { here(ms) };
        if a.inertialess {
            fly(ms, heading.unit_vector().scale(a.p.speed), TurnTo::Angle(heading), a.p.acceleration, a.dt);
        } else {
            ms.set_turn_to(Some(heading));
            ms.turn_back = false;
            ms.accelerating = if off(ms, heading) < 0.8 { 1.0 } else { 0.0 };
        }
        return;
    }
    let crawl = swarms && distance > far && distance - far <= STANDOFF_CREEP_RANGE;
    let mut a = *a;
    if crawl {
        a.p.speed = m::js_min(a.p.speed, STANDOFF_CREEP_SPEED);
    }
    standoff(ms, &a, target, enemy, far - B, far + B);
}

// ------------------------------------------------------------ departures

/// npc_departure.ts `chaserBlocksJump`.
fn chaser_blocks_jump(ms: &MovementState, chaser: &MovementState) -> bool {
    let to = chaser.position.subtract(ms.position.v).v;
    if to.length() > FLEE_JUMP_BLOCK_RANGE {
        return false;
    }
    if to.length_squared() < 1e-12 {
        return true;
    }
    let astern = here(ms).add(m::PI);
    m::abs(astern.distance_to(to.angle()).angle) < FLEE_JUMP_BLOCK_HALF_ANGLE
}

/// npc_departure.ts `departByJump`.
fn depart_by_jump(w: &mut World, data: &Data, i: usize, held: bool) -> bool {
    if held || w.entities[i].c.disabled.is_some() {
        return false;
    }
    travel::begin_departure_jump(w, data, i);
    true
}

/// npc_departure.ts `steerOutward`.
fn steer_outward(ms: &mut MovementState, away: Vec2) -> bool {
    if ms.position.v.length() > NPC_DEPART_RADIUS {
        return true;
    }
    let heading = if away.length_squared() > 1e-12 { away.angle() } else { Angle::new(0.0) };
    ms.set_turn_to(Some(heading));
    ms.turn_back = false;
    ms.accelerating = if off(ms, heading) < 0.8 { 1.0 } else { 0.0 };
    false
}

/// `steerMine`.
fn steer_mine(ms: &mut MovementState, a: &Arrive, rock_uuid: Uuid, rock: Position, reach: f64) {
    let from_rock = ms.position.subtract(rock.v);
    if from_rock.v.length() <= reach && ms.velocity.length() <= 2.0 * MINE_HOLD_SPEED {
        if a.inertialess {
            fly(ms, Vec2::new(0.0, 0.0), TurnTo::Target(rock_uuid), a.p.acceleration, a.dt);
            return;
        }
        ms.set_turn_to_target(rock_uuid);
        ms.turn_back = false;
        ms.accelerating = 0.0;
        return;
    }
    let standoff = MINE_STANDOFF_FRACTION * reach;
    // (a Position, or a Vector: Position.add takes either's x and y)
    let offset = if from_rock.v.length_squared() > 1e-12 {
        pos_normalize(from_rock, standoff).v
    } else {
        ms.rotation.unit_vector().scale(standoff)
    };
    if arrive(ms, a, rock.add(offset), standoff / 2.0, MINE_HOLD_SPEED) {
        ms.set_turn_to_target(rock_uuid);
    }
}

// ------------------------------------------------------------ the arms

/// Whether ship `c` in `mode` steers through `special` (every arm
/// `systems::npc::steer` does not have).
#[inline]
pub fn is_special(w: &World, data: &Data, c: &Components, npc: &Npc, physics: &ShipPhysics) -> bool {
    !matches!(npc.mode, None | Some(NpcMode::Attack | NpcMode::Patrol | NpcMode::Depart))
        || npc.ai_type == 4
        || inertialess(c, physics)
        || c.ship.is_some_and(|s| data.ship_ai[s as usize].standoff)
        || super::extra(w, c).is_some_and(|x| x.retreat_since.is_some() || x.system_hold.is_some())
}

/// Whether the hull steers as an inertialess one: `inertialessPhysics`
/// (MovementPhysics' type) or, without MovementPhysics, ShipPhysics'.
#[inline]
fn inertialess(c: &Components, physics: &ShipPhysics) -> bool {
    c.physics.is_some_and(|p| p.movement_type == MovementType::Inertialess) || physics.inertialess()
}

/// NpcSteeringSystem's body on ship `i` once it neither jumps nor lands.
pub fn special(w: &mut World, data: &Data, i: usize, slot: crate::groups::Slot) {
    let now = w.time.time;
    let c = &w.entities[i].c;
    let parts = w.ship_parts.get(slot);
    let mut n = parts.npc.expect("an NPC");
    let physics = parts.ship_physics.as_ref().expect("a ship's ShipPhysics");
    let x_opt = super::extra(w, c);
    let system_hold = x_opt.and_then(|x| x.system_hold);
    let retreat_since = x_opt.and_then(|x| x.retreat_since);
    let destination = x_opt.and_then(|x| x.destination);
    let lane_end = x_opt.and_then(|x| x.lane_end);
    let board_target = x_opt.and_then(|x| x.board_target);
    let board_until = x_opt.and_then(|x| x.board_until);
    let scan_target = x_opt.and_then(|x| x.scan_target);
    let scan_last = x_opt.and_then(|x| x.scan_last);
    let scan_sat_on = x_opt.and_then(|x| x.scan_sat_on);
    let mine_target = x_opt.and_then(|x| x.mine_target);
    let ms0 = c.movement.unwrap();
    let mp = c.physics;
    let disabled = c.disabled.is_some();
    let target = c.target.flatten();
    let held = system_hold.is_some();
    // `inertialess` (inertialessPhysics) and `steering`.
    let phys_inertialess = physics.inertialess();
    let phys_speed = physics.speed();
    let phys_accel = physics.acceleration();
    let mp_inertialess = match &mp {
        Some(p) => p.movement_type == MovementType::Inertialess,
        None => phys_inertialess,
    };
    let raw = raw_steer(physics);
    let a = Arrive {
        p: match &mp {
            Some(p) if mp_inertialess => Steer { acceleration: p.acceleration, turn_rate: p.turn_rate, speed: p.max_velocity },
            _ => raw,
        },
        inertialess: mp_inertialess || phys_inertialess,
        dt: w.time.delta_s,
    };
    let movement_of = |w: &World, u: Option<Uuid>| u.and_then(|u| w.get(u)).and_then(|e| e.c.movement);
    if system_hold == Some(HoldReason::Rescue) && !disabled {
        let ms = w.entities[i].c.movement.as_mut().unwrap();
        arrive(ms, &a, ms0.position, 1.0, 1.0);
        return;
    }
    match n.mode {
        None => {}
        Some(NpcMode::Travel) => {
            let Some(dest_pos) = movement_of(w, destination).map(|m| m.position) else { return };
            let shuttle = lane_end.is_some();
            let goal = if shuttle {
                decide::shuttle_turn_point(dest_pos, movement_of(w, lane_end).map(|m| m.position), ms0.position)
            } else { dest_pos };
            let ms = w.entities[i].c.movement.as_mut().unwrap();
            if arrive(ms, &a, goal, if shuttle { SHUTTLE_ARRIVE_RADIUS } else { PLANET_ARRIVE_RADIUS }, PLANET_ARRIVE_SPEED) {
                n.mode = Some(NpcMode::Dwell);
                let mut x = super::extra_copy(w, &w.entities[i].c);
                x.until = Some(now + if !shuttle { TRADER_DWELL_MS }
                    else if lane_end == destination { SHUTTLE_ONE_STOP_DWELL_MS } else { SHUTTLE_DWELL_MS });
                npc::set_npc(w, i, n);
                super::save_extra(w, i, &x);
            }
        }
        Some(NpcMode::Dwell) => {
            let ms = w.entities[i].c.movement.as_mut().unwrap();
            if mp_inertialess {
                brake(ms, a.p.acceleration, a.dt);
                return;
            }
            ms.set_turn_to(None);
            ms.accelerating = 0.0;
            let speed = ms.velocity.length();
            let shuttle = lane_end.is_some();
            let rest = if shuttle { SHUTTLE_REST_SPEED } else { 10.0 };
            ms.turn_back = speed > rest;
            if speed > rest {
                let reverse = ms.velocity.angle().add(m::PI);
                let thrust = if shuttle && phys_accel > 0.0 && a.dt > 0.0 {
                    m::js_min(1.0, speed / (phys_accel * a.dt))
                } else { 1.0 };
                if off(ms, reverse) < if thrust < 1.0 { 0.1 } else { 0.4 } {
                    ms.accelerating = thrust;
                }
            }
        }
        Some(NpcMode::Patrol) => {
            let home = if n.ai_type == 4 { movement_of(w, destination).map(|m| m.position) } else { None };
            if let Some(home) = home {
                let physics = w.ship_parts.get(slot).ship_physics.unwrap();
                let ms = w.entities[i].c.movement.as_mut().unwrap();
                orbit(ms, &physics, home, INTERCEPTOR_ORBIT_RADIUS);
                return;
            }
            let Some([px, py]) = n.waypoint else { return };
            let ms = w.entities[i].c.movement.as_mut().unwrap();
            arrive(ms, &a, Position::new(px, py), WAYPOINT_RADIUS, a.p.speed);
        }
        Some(NpcMode::Board) => {
            let prize = board_target.and_then(|t| w.get(t)).filter(|e| e.c.disabled.is_some())
                .and_then(|e| e.c.movement);
            let Some(prize) = prize else {
                n.mode = None;
                let mut x = super::extra_copy(w, &w.entities[i].c);
                x.board_target = None;
                x.board_until = None;
                npc::set_npc(w, i, n);
                super::save_extra(w, i, &x);
                return;
            };
            board(w.entities[i].c.movement.as_mut().unwrap(), &a, &prize, board_until.is_some());
        }
        Some(NpcMode::Scan) => {
            let Some(quarry) = movement_of(w, scan_target) else {
                n.mode = None;
                let mut x = super::extra_copy(w, &w.entities[i].c);
                x.scan_target = None;
                x.scan_sat_on = None;
                npc::set_npc(w, i, n);
                super::save_extra(w, i, &x);
                return;
            };
            let ms = w.entities[i].c.movement.as_mut().unwrap();
            if scan_target != scan_last {
                buzz(ms, &a, quarry.position);
                return;
            }
            // Sitting on the target it scanned last (a pilot's, or left so
            // for a tick before the next decision).
            let settled = scan_sat_on == scan_target;
            let mut a = a;
            if settled {
                let d2 = quarry.position.subtract(ms.position.v).v.length_squared();
                if d2 > scan::CONTRABAND_SIT_LEASH * scan::CONTRABAND_SIT_LEASH {
                    arrive(ms, &a, ms0.position, CONTRABAND_SIT_RADIUS, CONTRABAND_SIT_STOP_SPEED);
                    return;
                }
                a.p.speed = m::js_min(a.p.speed, scan::CONTRABAND_SIT_SPEED);
            }
            arrive(ms, &a, quarry.position, CONTRABAND_SIT_RADIUS, CONTRABAND_SIT_STOP_SPEED);
        }
        Some(mode @ (NpcMode::Mine | NpcMode::Scoop)) => {
            let rock = movement_of(w, mine_target).map(|m| m.position);
            let reach = if mode == NpcMode::Mine { super::mine::mining_reach(w, data, i) } else { Some(0.0) };
            let (Some(rock), Some(reach)) = (rock, reach) else {
                n.mode = None;
                let mut x = super::extra_copy(w, &w.entities[i].c);
                x.mine_target = None;
                npc::set_npc(w, i, n);
                super::save_extra(w, i, &x);
                return;
            };
            let ms = w.entities[i].c.movement.as_mut().unwrap();
            if mode == NpcMode::Mine {
                steer_mine(ms, &a, mine_target.unwrap(), rock, reach);
            } else {
                arrive(ms, &a, rock, SCOOP_ARRIVE_RADIUS, SCOOP_ARRIVE_SPEED);
            }
        }
        Some(NpcMode::Attack) => {
            let Some(other) = movement_of(w, target) else { return };
            let target = target.unwrap();
            let hull = data.ship_ai[w.entities[i].c.ship.unwrap() as usize];
            let band = if retreat_since.is_none() && hull.standoff {
                standoff_band(data, w.ship_parts.get(slot), w.spill(), phys_speed, hull.swarms)
            } else { None };
            let ms = w.entities[i].c.movement.as_mut().unwrap();
            if retreat_since.is_some() {
                standoff(ms, &a, target, other.position, super::retreat::RETREAT_STANDOFF_MIN,
                    super::retreat::RETREAT_STANDOFF_MAX);
                return;
            }
            if let Some((near, far)) = band {
                hold_band(ms, &a, target, other.position, near, far, hull.swarms,
                    mp.map_or(a.p.acceleration, |p| p.acceleration));
                return;
            }
            let to = other.position.subtract(ms.position.v).v;
            ms.set_turn_to_target(target);
            ms.turn_back = false;
            ms.accelerating = if to.length() > ATTACK_STANDOFF { 1.0 } else { 0.0 };
        }
        Some(NpcMode::Flee) => {
            let aggressor = movement_of(w, n.aggressor);
            if ms0.position.v.length() > JUMP_DISTANCE && !aggressor.is_some_and(|g| chaser_blocks_jump(&ms0, &g))
                && depart_by_jump(w, data, i, held) {
                return;
            }
            let away = match aggressor {
                Some(g) => ms0.position.subtract(g.position.v).v,
                None => ms0.position.v,
            };
            if steer_outward(w.entities[i].c.movement.as_mut().unwrap(), away) {
                depart_by_jump(w, data, i, held);
            }
        }
        Some(NpcMode::Gate) => {
            let Some(gate) = movement_of(w, destination).filter(|_| !disabled) else { return };
            let ms = w.entities[i].c.movement.as_mut().unwrap();
            if arrive(ms, &a, gate.position, GATE_ENTER_RADIUS, GATE_ENTER_SPEED) {
                let uuid = w.entities[i].uuid;
                crate::systems::combat::delete_entity(w, data, uuid);
            }
        }
        Some(NpcMode::Depart) => {
            if ms0.position.v.length() > JUMP_DISTANCE && depart_by_jump(w, data, i, held) {
                return;
            }
            let away = n.depart_heading.map_or(ms0.position.v, |h| Angle::new(h).unit_vector());
            steer_outward(w.entities[i].c.movement.as_mut().unwrap(), away);
        }
    }
}

// ------------------------------------------------------------ afterburner

/// TS `NpcAfterburnerSystem` on ship `i`, after EffectiveMovementPhysics.
/// `afterburnerAtAdvancedRating` burns against a target of rating
/// ADVANCED_RATING_BURN_MIN. (A player's escort: by that player's.)
#[inline]
pub fn npc_afterburner_at(w: &mut World, data: &Data, i: usize) {
    let c = &w.entities[i].c;
    let Some(p) = w.parts(c) else { return };
    let (Some(n), Some(sp), Some(ship)) = (p.npc.as_ref(), p.ship_physics.as_ref(), c.ship) else { return };
    let ai = &data.ship_ai[ship as usize];
    if !(ai.always_burner || ai.advanced_burner) || c.disabled.is_some() || travel::jumping(w, c) {
        return;
    }
    // A commanded ship burns while its order engages a victim.
    let burns = match crate::systems::escorts::order_engages(w, c) { // escorts-track hook
        Some(engaged) => engaged && (ai.always_burner || crate::systems::reputation::rating_of(w, // missions-track hook
            crate::systems::player_escorts::marker_of(w, c).map(|m| m.player)) >= 1332.0),
        None => n.mode == Some(NpcMode::Attack)
            && (ai.always_burner || crate::systems::reputation::rating_of(w, c.target.flatten()) >= 1332.0)
            && super::extra(w, c).is_none_or(|x| x.retreat_since.is_none()),
    };
    if !burns {
        return;
    }
    let (speed, acceleration, turn_rate) = (sp.speed(), sp.acceleration(), sp.turn_rate());
    let (ion_acc, _) = crate::systems::ionization::ion_factors(w, i, turn_rate);
    let Some(mp) = w.entities[i].c.physics.as_mut() else { return };
    mp.max_velocity = m::js_max(mp.max_velocity, speed * 1.0 * AI_AFTERBURNER_FACTOR);
    mp.acceleration = acceleration * ion_acc * AI_AFTERBURNER_FACTOR;
}

