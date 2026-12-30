//! Port of nova_ecs/src/plugins/movement_plugin.ts `MovementSystem` (the
//! simulation branch: no MovementTimeLimitResource).

use crate::components::{MovementPhysics, MovementState, MovementType};
use crate::math::{turn_estimate, Angle, Position, Vec2, TURN_ESTIMATE_ERROR};
use crate::world::{Time, World};
use detmath as m;

pub const INERTIALESS_REALIGN_PER_ACCELERATION: f64 = 2.0;
pub const INERTIALESS_SHED_PER_ACCELERATION: f64 = 4.0;

/// TS `MovementSystem` ('movement'). Args: MovementState, MovementPhysics.
pub fn movement_system(w: &mut World) {
    let time = w.time;
    for i in 0..w.entities.len() {
        movement_at(w, &time, i);
    }
}

/// MovementSystem on entity `i`.
#[inline(always)]
pub(crate) fn movement_at(w: &mut World, time: &Time, i: usize) {
    {
        // `turnTo` naming a target uuid (NpcSteering's attack arm): the
        // target's position as it is NOW, i.e. already moved this tick if
        // it comes earlier in the loop (TS reads `entities.get(turnTo)`
        // mid-loop the same way). A gone target turns nothing.
        let target_pos = match w.entities[i].c.movement.as_ref().and_then(|s| s.turn_to().target()) {
            Some(t) => Some(w.get(t).and_then(|o| o.c.movement).map(|m| m.position)),
            None => None,
        };
        let e = &mut w.entities[i];
        if let (Some(state), Some(physics)) = (e.c.movement.as_mut(), e.c.physics.as_ref()) {
            match target_pos {
                None => integrate(state, physics, time),
                Some(p) => integrate_toward(state, physics, time, p),
            }
        }
    }
}

/// `integrate` for a state whose `turnTo` is a target uuid: `p` is the
/// target's position (None: the target is gone or has no MovementState).
#[inline(always)]
fn integrate_toward(state: &mut MovementState, physics: &MovementPhysics, time: &Time,
    p: Option<Position>) {
    match physics.movement_type {
        MovementType::Inertial => {
            handle_turning_toward(state, physics, time, p);
            inertial_rest(state, physics, time);
        }
        MovementType::Inertialess => {
            handle_turning_toward(state, physics, time, p);
            inertialess_rest(state, physics, time);
        }
        MovementType::Stationary => {}
    }
}

/// handleTurning's target-uuid branch: `angle = otherPosition.subtract(
/// state.position).angle` (a Position: wrapped), when the target exists.
#[inline(always)]
fn handle_turning_toward(state: &mut MovementState, physics: &MovementPhysics, time: &Time,
    p: Option<Position>) {
    if let Some(other) = p {
        let to = other.subtract(state.position.v).v;
        // turnToAngle needs the exact angle only when this step's turn
        // reaches it; far from that, from no turn and from the half turn,
        // where the sign of the difference flips, an estimate picks the same
        // side. (A turn rate may be negative: outfits can take
        // more off it than the ship has.)
        let d = turn_estimate(state.rotation, to);
        let ad = m::abs(d);
        let reach = physics.turn_rate * time.delta_s;
        if ad > if reach > 0.0 { reach } else { 0.0 } + 2.0 * TURN_ESTIMATE_ERROR && ad < m::PI - 2.0 * TURN_ESTIMATE_ERROR {
            state.turning = if d > 0.0 { 1.0 } else { -1.0 };
        } else {
            turn_to_angle(state, physics, time, to.angle());
        }
    }
    if state.turning != 0.0 {
        state.rotation = state.rotation.add(state.turning * physics.turn_rate * time.delta_s);
    }
}

#[inline]
pub fn integrate(state: &mut MovementState, physics: &MovementPhysics, time: &Time) {
    match physics.movement_type {
        MovementType::Inertial => inertial_controls(state, physics, time),
        MovementType::Inertialess => inertialess_controls(state, physics, time),
        MovementType::Stationary => {}
    }
}

#[inline(always)]
fn inertial_controls(state: &mut MovementState, physics: &MovementPhysics, time: &Time) {
    handle_turning(state, physics, time);
    inertial_rest(state, physics, time);
}

/// inertialControls after handleTurning.
#[inline(always)]
fn inertial_rest(state: &mut MovementState, physics: &MovementPhysics, time: &Time) {
    if state.accelerating > 0.0 {
        state.velocity = state.velocity.add(
            state.rotation.unit_vector()
                .normalize(state.accelerating * physics.acceleration * time.delta_s));
    }
    if physics.max_velocity.is_finite() {
        state.velocity = state.velocity.shorten_to_length(physics.max_velocity);
    }
    update_position(state, time);
}

fn inertialess_controls(state: &mut MovementState, physics: &MovementPhysics, time: &Time) {
    handle_turning(state, physics, time);
    inertialess_rest(state, physics, time);
}

/// inertialessControls after handleTurning.
fn inertialess_rest(state: &mut MovementState, physics: &MovementPhysics, time: &Time) {
    let mut target_speed = match state.target_speed() {
        Some(s) => s,
        None => state.velocity.length(),
    };
    target_speed += state.accelerating * physics.acceleration * time.delta_s;
    target_speed = m::js_min(target_speed, physics.max_velocity);
    target_speed = m::js_max(target_speed, 0.0);
    state.set_target_speed(Some(target_speed));

    let target_velocity = state.rotation.unit_vector().scale(target_speed);
    state.velocity = approach_vec(target_velocity, state.velocity,
        physics.acceleration * time.delta_s * INERTIALESS_REALIGN_PER_ACCELERATION);
    let vel_len = state.velocity.length();
    let excess = vel_len - target_speed;
    if excess > 0.0 {
        let limit = m::js_max(
            target_speed,
            vel_len - physics.acceleration * time.delta_s
                * (INERTIALESS_SHED_PER_ACCELERATION - INERTIALESS_REALIGN_PER_ACCELERATION));
        if vel_len > limit {
            if vel_len == 0.0 {
                crate::fault::divide_by_zero();
            } else {
                state.velocity = state.velocity.scale(limit / vel_len);
            }
        }
    }
    update_position(state, time);
}

#[inline(always)]
fn update_position(state: &mut MovementState, time: &Time) {
    state.position = Position::new(
        state.position.x() + state.velocity.x * time.delta_s,
        state.position.y() + state.velocity.y * time.delta_s,
    );
}

#[inline(always)]
fn handle_turning(state: &mut MovementState, physics: &MovementPhysics, time: &Time) {
    if let Some(angle) = state.turn_to().angle() {
        turn_to_angle(state, physics, time, angle);
    } else if state.turn_back {
        if state.velocity.length_squared() > 0.0 {
            let reverse = state.velocity.angle().add(m::PI);
            turn_to_angle(state, physics, time, reverse);
        }
    }
    if state.turning != 0.0 {
        state.rotation = state.rotation.add(state.turning * physics.turn_rate * time.delta_s);
    }
}

/// TS `pow12`: `Math.pow(maxDelta, 1.2)` through a memo (TS: a Map of at
/// most 64 entries, cleared when full). `pow` is pure, so any memo returns
/// the same bits; this one is 64 direct-mapped slots keyed by the f64 bits
/// (O(1) like the Map), outside the World, never snapshotted.
#[inline]
fn pow12(max_delta: f64) -> f64 {
    use std::cell::Cell;
    thread_local! {
        static MEMO: [Cell<(bool, u64, f64)>; 64] = const { [const { Cell::new((false, 0, 0.0)) }; 64] };
    }
    let key = max_delta.to_bits();
    let slot = ((key ^ (key >> 29) ^ (key >> 47)) & 63) as usize;
    MEMO.with(|memo| {
        let (full, k, v) = memo[slot].get();
        if full && k == key {
            return v;
        }
        let v = m::pow(max_delta, 1.2);
        memo[slot].set((true, key, v));
        v
    })
}

pub fn approach_vec(target: Vec2, current: Vec2, max_delta: f64) -> Vec2 {
    if current.x == target.x && current.y == target.y {
        return target;
    }
    let difference = target.subtract(current);
    let d2 = difference.length_squared();
    if d2 < pow12(max_delta) {
        return target;
    }
    let length = m::sqrt(d2);
    if length == 0.0 {
        crate::fault::divide_by_zero();
        return target;
    }
    current.add(difference.scale(1.0 / length).scale(max_delta))
}

#[inline(always)]
fn turn_to_angle(state: &mut MovementState, physics: &MovementPhysics, time: &Time, target: Angle) {
    let difference = state.rotation.distance_to(target);
    if physics.turn_rate * time.delta_s > m::abs(difference.angle) {
        state.turning = 0.0;
        state.rotation = target;
    } else if difference.angle > 0.0 {
        state.turning = 1.0;
    } else {
        state.turning = -1.0;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::components::TurnTo;

    /// The bearing estimate turns a ship as the exact angle does, whatever
    /// its turn rate, a negative one (from outfits) included.
    #[test]
    fn turning_toward_a_target_is_exact() {
        let mut rng = m::Random::new(36);
        let time = Time { time: 0.0, delta_s: 1.0 / 60.0, delta_ms: 1000.0 / 60.0, frame: 0.0 };
        for i in 0..300_000 {
            let turn_rate = [-3.0, -0.5, 0.0, 0.5, 3.0][i % 5];
            let physics = MovementPhysics { max_velocity: 100.0, turn_rate, acceleration: 0.0,
                movement_type: MovementType::Inertial };
            let position = Position::new((rng.next() - 0.5) * 2e4, (rng.next() - 0.5) * 2e4);
            let target = Position::new((rng.next() - 0.5) * 2e4, (rng.next() - 0.5) * 2e4);
            let angle = target.subtract(position.v).v.angle();
            // Mostly next to where the sign flips.
            let off = (rng.next() - 0.5) * [0.03, 0.2, 7.0][i % 3];
            let rotation = angle.add(if i % 2 == 0 { off } else { m::PI + off });
            let mut state = MovementState::new(position, Vec2::new(0.0, 0.0), rotation, 0.0,
                false, 0.0, TurnTo::Angle(angle), None, None);
            let mut toward = state;
            handle_turning(&mut state, &physics, &time);
            handle_turning_toward(&mut toward, &physics, &time, Some(target));
            assert_eq!((state.turning, state.rotation.angle.to_bits()), (toward.turning, toward.rotation.angle.to_bits()),
                "turn rate {turn_rate}, off {off}");
        }
    }
}
