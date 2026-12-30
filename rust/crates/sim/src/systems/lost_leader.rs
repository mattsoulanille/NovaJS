//! npc/lost_leader.ts: a formation follower without a cloaking device loses
//! its leader when that cloaks near it, and hops after it: it halts, holds
//! the point, chases the leader whenever it is far enough to be seen, and
//! rejoins a while after it decloaks. FormationSystem calls `hop`.
//!
//! The state is four NpcState keys (`NpcExtra`): leaderCloakedAt,
//! lostGoalX, lostGoalY, leaderBackAt.

use crate::components::*;
use crate::groups::{NpcExtra, ShipStatus};
use crate::math::{Angle, Position, Vec2};
use crate::systems::ai2::{self, steer};
use crate::systems::cloak::is_cloaked;
use crate::systems::npc::{pos_normalize, Steer};
use crate::world::{Uuid, World};
use detmath as m;

const LOST_LEADER_HALT_DELAY_MS: f64 = 1850.0;
const LOST_LEADER_SIGHT_RANGE: f64 = 365.0;
/// escort_cloak.ts ESCORT_CLOAK_OFF_DELAY_MS.
const LOST_LEADER_REJOIN_DELAY_MS: f64 = 1250.0;
const LOST_LEADER_HOLD_RADIUS: f64 = 12.0;
const LOST_LEADER_HOLD_SPEED: f64 = 20.0;
const LOST_LEADER_TRIM_FRACTION: f64 = 0.25;
const LOST_LEADER_BRAKE_FRACTION: f64 = 0.8;
const BURN_ALIGNMENT: f64 = 0.4;

/// TS `LostLeaderGoal`.
#[derive(Clone, Copy, Debug, PartialEq)]
struct Goal {
    x: f64,
    y: f64,
    velocity: Option<Vec2>,
}

/// `clearLostLeader`.
fn clear(x: &mut NpcExtra) {
    x.leader_cloaked_at = None;
    x.lost_goal = None;
    x.leader_back_at = None;
}

/// `chase`.
fn chase(x: &mut NpcExtra, leader: &MovementState) -> Option<Goal> {
    x.lost_goal = Some([leader.position.x(), leader.position.y()]);
    Some(Goal { x: leader.position.x(), y: leader.position.y(), velocity: Some(leader.velocity) })
}

/// `lostLeaderGoal`.
fn goal(x: &mut NpcExtra, now: f64, eligible: bool, leader_cloaked: bool, follower: &MovementState,
    leader: &MovementState, acceleration: f64) -> Option<Goal> {
    if !eligible {
        clear(x);
        return None;
    }
    let point = x.lost_goal.map(|g| (g[0], g[1]));
    let lost = point.is_some();
    let hold = |(x, y): (f64, f64)| Some(Goal { x, y, velocity: None });
    if !leader_cloaked {
        let Some(point) = point else {
            clear(x);
            return None;
        };
        if now - *x.leader_back_at.get_or_insert(now) < LOST_LEADER_REJOIN_DELAY_MS {
            return hold(point);
        }
        clear(x);
        return None;
    }
    x.leader_back_at = None;
    // Plain differences: not across the wrap.
    let dx = leader.position.x() - follower.position.x();
    let dy = leader.position.y() - follower.position.y();
    let sees = dx * dx + dy * dy > LOST_LEADER_SIGHT_RANGE * LOST_LEADER_SIGHT_RANGE;
    if !lost && x.leader_cloaked_at.is_none() {
        x.leader_cloaked_at = Some(now);
    }
    if sees {
        x.leader_cloaked_at = Some(now);
        return if lost { chase(x, leader) } else { None };
    }
    if let Some(at) = x.leader_cloaked_at {
        if now - at < LOST_LEADER_HALT_DELAY_MS {
            return if lost { chase(x, leader) } else { None };
        }
        // The loss: brake to a halt where it is, and hold that point.
        let v = follower.velocity;
        let speed = m::sqrt(v.x * v.x + v.y * v.y);
        let reach = if acceleration > 0.0 { speed / (2.0 * acceleration) } else { 0.0 };
        x.lost_goal = Some([follower.position.x() + v.x * reach, follower.position.y() + v.y * reach]);
        x.leader_cloaked_at = None;
    }
    hold(x.lost_goal.map(|g| (g[0], g[1])).expect("lostGoal"))
}

/// `steerLostLeaderHold`.
fn steer_hold(ms: &mut MovementState, p: &Steer, inertialess: bool, goal: &Goal, dt: f64) {
    let target = Position::new(goal.x, goal.y);
    if inertialess {
        steer::fly_to_standoff(ms, target, p, dt, goal.velocity, 0.0, None);
        return;
    }
    let to_goal = target.subtract(ms.position.v);
    let distance = to_goal.v.length();
    let velocity = ms.velocity;
    let speed = velocity.length();
    let coast = |ms: &mut MovementState| {
        ms.accelerating = 0.0;
        ms.turn_back = false;
        ms.set_turn_to(Some(Angle::new(ms.rotation.angle)));
    };
    if goal.velocity.is_none() && distance <= LOST_LEADER_HOLD_RADIUS && speed < LOST_LEADER_HOLD_SPEED {
        let budget = p.acceleration * LOST_LEADER_TRIM_FRACTION * dt;
        ms.velocity = if speed <= budget { Vec2::new(0.0, 0.0) } else { velocity.subtract(velocity.normalize(budget)) };
        coast(ms);
        return;
    }
    let flip = if p.turn_rate > 0.0 { speed * m::PI / p.turn_rate } else { 0.0 };
    let room = m::js_max(0.0, distance - LOST_LEADER_HOLD_RADIUS / 2.0 - flip);
    let want = m::js_min(p.speed, m::sqrt(2.0 * LOST_LEADER_BRAKE_FRACTION * m::js_max(0.0, p.acceleration) * room));
    // toGoal is a Position, and so are closing, desired and correction
    // unless the leader's velocity (a Vector) comes first.
    let correction = if let Some(v) = goal.velocity {
        let fed = v.add(if distance > 1e-9 { pos_normalize(to_goal, want).v } else { Vec2::new(0.0, 0.0) });
        (if fed.length() > p.speed { fed.normalize(p.speed) } else { fed }).subtract(velocity)
    } else if distance > 1e-9 {
        let fed = pos_normalize(to_goal, want);
        (if fed.v.length() > p.speed { pos_normalize(fed, p.speed) } else { fed }).subtract(velocity).v
    } else {
        Vec2::new(0.0, 0.0).subtract(velocity)
    };
    if correction.length() < p.acceleration * dt {
        coast(ms);
        return;
    }
    let heading = correction.angle();
    ms.turn_back = false;
    ms.set_turn_to(Some(heading));
    let misalignment = ms.rotation.distance_to(heading).angle;
    ms.accelerating = if m::abs(misalignment) < BURN_ALIGNMENT { 1.0 } else { 0.0 };
}

/// FormationSystem's lost-leader part on ship `i`, an NPC following
/// `leader` (which is there, with its MovementState). Whether it was steered:
/// it then keeps no station this tick.
pub fn hop(w: &mut World, i: usize, leader: Uuid, physics: &ShipPhysics) -> bool {
    let c = &w.entities[i].c;
    let status = w.group::<ShipStatus>(c);
    let leader_c = &w.get(leader).expect("a leader").c;
    let x0 = ai2::extra_copy(w, c);
    let mut x = x0;
    let eligible = !status.and_then(|s| s.cloak).is_some_and(|k| k.can_cloak)
        && !is_cloaked(status.and_then(|s| s.cloak_active.as_ref()))
        && x.area_cloak != Some(true);
    let leader_cloaked = is_cloaked(w.group::<ShipStatus>(leader_c).and_then(|s| s.cloak_active.as_ref()));
    let g = goal(&mut x, w.time.time, eligible, leader_cloaked, c.movement.as_ref().unwrap(),
        leader_c.movement.as_ref().unwrap(), physics.acceleration());
    let inertialess = steer::inertialess_physics(c.physics.as_ref(), Some(physics));
    if x != x0 {
        ai2::save_extra(w, i, &x);
    }
    let Some(g) = g else { return false };
    let dt = w.time.delta_s;
    steer_hold(w.entities[i].c.movement.as_mut().unwrap(), &inertialess.unwrap_or_else(|| steer::raw_steer(physics)),
        inertialess.is_some(), &g, dt);
    true
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::groups::Group;

    fn at(x: f64, vx: f64) -> MovementState {
        MovementState::new(Position::new(x, 0.0), Vec2::new(vx, 0.0), Angle::new(0.0),
            0.0, false, 0.0, TurnTo::Absent, None, None)
    }

    /// The hop: in formation for the delay, the halt, the chase, the rejoin.
    #[test]
    fn loses_holds_chases_and_rejoins() {
        let mut x = NpcExtra::EMPTY;
        let follower = at(0.0, 50.0);
        let mut go = |now: f64, cloaked: bool, leader: f64| goal(&mut x, now, true, cloaked, &follower, &at(leader, 90.0), 50.0);
        assert_eq!(go(0.0, false, 100.0), None);
        assert_eq!(go(1000.0, true, 100.0), None);
        assert_eq!(go(2849.0, true, 100.0), None);
        // It stops v^2 / 2a further on.
        let halt = Some(Goal { x: 25.0, y: 0.0, velocity: None });
        assert_eq!(go(2850.0, true, 100.0), halt);
        assert_eq!(go(9000.0, true, 365.0), halt);
        // Seen past 365 px: chased, and for the delay after it was last seen.
        let chase = |x: f64| Some(Goal { x, y: 0.0, velocity: Some(Vec2::new(90.0, 0.0)) });
        assert_eq!(go(9100.0, true, 366.0), chase(366.0));
        assert_eq!(go(9200.0, true, 300.0), chase(300.0));
        assert_eq!(go(10949.0, true, 200.0), chase(200.0));
        assert_eq!(go(10950.0, true, 200.0), halt);
        // Back: it holds the point 1250 ms more.
        assert_eq!(go(11000.0, false, 200.0), halt);
        assert_eq!(go(12249.0, false, 200.0), halt);
        assert_eq!(go(12250.0, false, 200.0), None);
        assert!(x == NpcExtra::EMPTY);
    }

    #[test]
    fn a_leader_far_off_at_the_cloak_is_followed() {
        let mut x = NpcExtra::EMPTY;
        for now in [0.0, 5000.0] {
            assert_eq!(goal(&mut x, now, true, true, &at(0.0, 0.0), &at(400.0, 0.0), 50.0), None);
        }
        assert_eq!(x.leader_cloaked_at, Some(5000.0));
        // An ineligible follower forgets it all.
        assert_eq!(goal(&mut x, 5000.0, false, true, &at(0.0, 0.0), &at(10.0, 0.0), 50.0), None);
        assert!(x == NpcExtra::EMPTY);
    }
}
