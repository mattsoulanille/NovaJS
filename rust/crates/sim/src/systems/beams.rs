//! Beams (combat2 stage): combat/beam_plugin.ts — BeamWeaponEntry (fire,
//! fireFromEntity), BeamResetSystem, BeamSystem, BeamCollisionSystem,
//! BeamDamageSystem — and the beam half of WeaponEntry.fireFromEntity.
//!
//! A beam is a `Kind::Beam` entity: MovementState, CollisionHitter, a
//! HurtboxHull (`HullShape::Beam`, makeBeamHull), Owner/Source/Target,
//! FiringGroup, and its BeamData + BeamState in the ProjectileExtra group
//! (`groups::BeamState`).
//!
//! Refused (panics at load or where reached): a
//! point defense beam striking a ship (hostility.ts isPointDefenseEnemy),
//! a player-controlled firer (ControlledBy; refused at load), and the
//! plunderer's armor floor (as for projectiles: no plunder-capable firer
//! loads).

use crate::collision::hull::{js_round, ShapeKind};
use crate::collision::Hull;
use crate::components::*;
use crate::data::{Data, GuidanceKind, WeaponInfo};
use crate::events::Damaged;
use crate::groups::{BeamState, ExitPointData, ProjectileExtra};
use crate::math::{Angle, Position, Vec2};
use crate::systems::weapons::{apply_exit_point, interval_elapsed, ORIGINAL_FRAME_MS};
use crate::world::{IdKind, Uuid, World};
use detmath as m;
use serde_json::Value;

/// novaparse constants.ts `BEAM_COUNT_RATE`.
pub const BEAM_COUNT_RATE: f64 = 56.0;
/// novaparse constants.ts `NPC_TURRET_BEAM_COUNT_RATE` (FPS).
pub const NPC_TURRET_BEAM_COUNT_RATE: f64 = 30.0;
/// death_plugin.ts `BEAM_KNOCKBACK_TOP_SPEED_FRACTION`.
pub const BEAM_KNOCKBACK_TOP_SPEED_FRACTION: f64 = 0.72;

/// A BeamWeaponData wëap's beam fields (scene.rs parse_weapon).
pub fn parse_beam(w: &Value) -> Result<Option<crate::data::BeamInfo>, String> {
    if w["type"].as_str() != Some("BeamWeaponData") {
        return Ok(None);
    }
    let a = &w["beamAnimation"];
    let n = |v: &Value, what: &str| v.as_f64().ok_or_else(|| format!("beam wëap: no {}", what));
    Ok(Some(crate::data::BeamInfo {
        length: n(&a["length"], "beamAnimation.length")?,
        width: n(&a["width"], "beamAnimation.width")?,
        on_screen_duration: w["onScreenDuration"].as_f64(),
    }))
}

/// Load-time checks for a beam wëap (scene.rs validate_weapon, combat2).
pub fn validate_beam(w: &WeaponInfo) -> Result<(), String> {
    let bad = |what: &str| Err(format!("unsupported in the combat2 stage: beam wëap {} uses {}", w.id, what));
    if !matches!(w.guidance, GuidanceKind::Beam | GuidanceKind::BeamTurret | GuidanceKind::PointDefenseBeam) {
        return bad(&format!("guidance {:?}", w.guidance));
    }
    if w.beam.is_none() { return bad("no beamAnimation"); }
    Ok(())
}

/// beamCountRateFor(guidance, playerControlled).
#[inline]
fn beam_count_rate_for(guidance: GuidanceKind, player_controlled: bool) -> f64 {
    let turreted = guidance == GuidanceKind::BeamTurret || guidance == GuidanceKind::PointDefenseBeam;
    if turreted && !player_controlled { NPC_TURRET_BEAM_COUNT_RATE } else { BEAM_COUNT_RATE }
}

/// beam_plugin.ts `beamShotDuration`.
pub fn beam_shot_duration(w: &WeaponInfo, st: &BeamState) -> f64 {
    let rate = st.count_rate.unwrap_or(BEAM_COUNT_RATE);
    if rate == BEAM_COUNT_RATE { w.shot_duration } else { w.shot_duration * BEAM_COUNT_RATE / rate }
}

/// beam_plugin.ts `beamOnScreenDuration`.
pub fn beam_on_screen_duration(w: &WeaponInfo, st: &BeamState) -> f64 {
    let b = w.beam.expect("beam wëap");
    let parsed = b.on_screen_duration.unwrap_or(w.shot_duration);
    let rate = st.count_rate.unwrap_or(BEAM_COUNT_RATE);
    let on_screen = if rate == BEAM_COUNT_RATE { parsed } else { parsed * BEAM_COUNT_RATE / rate };
    m::js_max(on_screen, ORIGINAL_FRAME_MS)
}

/// `liveTargetMovement`: the target exists and is not exploding.
fn live_target_movement(w: &World, target: Option<Uuid>) -> Option<MovementState> {
    target.and_then(|t| w.get(t)).filter(|t| t.c.exploding.is_none()).and_then(|t| t.c.movement)
}

// ------------------------------------------------------------ firing

/// What a beam of `weapon` has of its data alone.
#[inline(always)]
pub(crate) fn beam_of(weapon: &WeaponInfo) -> Components {
    let b = weapon.beam.expect("beam wëap");
    let mut c = Components::new(Kind::Beam);
    c.hit_types = Some(weapon.hit_types);
    c.hurtbox = Some(Hull::beam(b.width, b.length));
    c
}

/// BeamWeaponEntry.fire -> (spawned uuid and its place, refused: `weapons::fire_from_entity`). `submunition`
/// (a shot's child) has the lower, soft cap.
#[allow(clippy::too_many_arguments)]
pub fn fire(w: &mut World, data: &Data, weapon_idx: u16, position: Position, angle: Angle,
    owner: Option<Uuid>, target: Option<Uuid>, source: Option<Uuid>,
    exit_point_data: Option<ExitPointData>, aim_offset: f64, submunition: bool) -> (Option<(Uuid, usize)>, bool) {
    let weapon = &data.weapons[weapon_idx as usize];
    // spawnAllowed(liveComponentCount(BeamDataComponent), beams, submunition)
    let (alive, caps) = (w.kinds.live_beams as f64, &w.in_force.limits.beams);
    if !(alive < if submunition { caps.soft } else { caps.hard }) {
        return (None, true);
    }
    let mut c = beam_of(weapon);
    c.movement = Some(MovementState::new(
        position,
        Vec2::new(0.0, 0.0),
        angle,
        0.0,
        false,
        0.0,
        TurnTo::Absent,
        None,
        None,
    ));
    c.target = target.map(Some);
    c.owner = owner;
    c.source = source;
    let uuid = w.mint(IdKind::Beam);
    let i = w.insert(uuid, c);
    w.group_or_insert::<ProjectileExtra>(i).beam = Some(BeamState {
        weapon: weapon_idx,
        point_to_target: weapon.guidance == GuidanceKind::BeamTurret
            || weapon.guidance == GuidanceKind::PointDefenseBeam,
        exit_point_data,
        hit_dist: None,
        target_hit: None,
        aim_offset,
        count_rate: None,
    });
    (Some((uuid, i)), false)
}

/// WeaponEntry.fireFromEntity for a beam wëap (BeamWeaponEntry.guidance:
/// zero-order aim), then BeamWeaponEntry.fireFromEntity's Count clock.
pub fn fire_from_entity(w: &mut World, data: &Data, src: usize, weapon_idx: u16,
    local: &mut WeaponLocal, weapon_target: Option<Uuid>) -> (Option<Uuid>, bool) {
    let weapon = &data.weapons[weapon_idx as usize];
    let e = &w.entities[src];
    let (Some(movement), Some(anim)) = (e.c.movement,
        crate::systems::ai2::stellar::firer_animation(data, e.uuid, &e.c)) else {
        return (None, false);
    };
    let uuid = e.uuid;
    let ship = e.c.ship;
    let owner = e.c.owner.unwrap_or(uuid);
    let mut target = weapon_target.or(e.c.target.flatten());
    let govt = e.c.govt;
    let target_movement = live_target_movement(w, target);
    let (exit_point, exit_point_data) = crate::systems::weapons::next_exit_point_data(&movement,
        &data.animations[anim as usize], weapon, local, target_movement.map(|m| m.position));
    let mut angle = movement.rotation;
    if target_movement.is_none() && weapon.guidance == GuidanceKind::BeamTurret {
        return (None, false);
    }
    // blindSpotBlocksQuadrant: beamTurret is turreted guidance.
    if weapon.guidance == GuidanceKind::BeamTurret {
        if let Some(tm) = target_movement {
            let q = crate::systems::weapons::get_quadrant(movement.position, movement.rotation, tm.position);
            let ship_blind = ship.map(|s| data.ship_blind_spots[s as usize]).unwrap_or([false; 3]);
            if ship_blind[q] || weapon.turret_blind_spots[q] {
                return (None, false);
            }
        }
    }
    if weapon.guidance == GuidanceKind::BeamTurret
        || crate::systems::ai2::stellar::fired_by_stellar(w, data, Some(uuid)) {
        if let Some(tm) = target_movement {
            angle = crate::systems::weapons::zero_order_guidance(exit_point, tm.position);
        }
    }
    if weapon.guidance == GuidanceKind::PointDefenseBeam {
        // BeamWeaponEntry.pointDefenseRangeSquared: length².
        let length = weapon.beam.expect("beam wëap").length;
        let Some((prey, pm)) = crate::systems::point_defense::choose_point_defense_target(
            w, data, exit_point, uuid, owner, length * length, length * length) else {
            return (None, false);
        };
        angle = crate::systems::weapons::zero_order_guidance(exit_point, pm.position);
        target = Some(prey);
    }
    let mut aim_offset = 0.0;
    if weapon.guidance != GuidanceKind::PointDefenseBeam {
        aim_offset = crate::systems::weapons::sample_inaccuracy(weapon.accuracy, &mut w.rng);
        angle = angle.add(aim_offset);
    }
    let group = (w.entities[src].c.firing_group, w.entities[src].c.firing_group_govt);
    let rate = beam_count_rate_for(weapon.guidance, w.entities[src].c.player.is_some()); // player-track hook
    let (spawned, refused) = fire(w, data, weapon_idx, exit_point, angle, Some(owner), target,
        Some(uuid), Some(exit_point_data), aim_offset, false);
    if let Some((_, i)) = spawned {
        crate::outbox::sound(w, data, weapon_idx);
        // stampFiringGroup: the firer's FiringGroup (escorts stage), else
        // the owner and the firer's gövt.
        w.entities[i].c.firing_group = Some(group.0.unwrap_or(owner));
        w.entities[i].c.firing_group_govt = group.1.or(govt);
        if rate != BEAM_COUNT_RATE {
            w.group_mut::<ProjectileExtra>(i).expect("beam extra").beam.as_mut()
                .expect("beam state").count_rate = Some(rate);
        }
    }
    (spawned.map(|s| s.0), refused)
}

// ------------------------------------------------------------ systems

#[inline]
fn beam_state(w: &World, c: &Components) -> Option<BeamState> {
    if c.kind != Kind::Beam {
        return None;
    }
    w.group::<ProjectileExtra>(c).and_then(|x| x.beam)
}

#[inline]
fn set_beam_state(w: &mut World, i: usize, st: BeamState) {
    w.group_mut::<ProjectileExtra>(i).expect("beam extra").beam = Some(st);
}

/// TS `BeamResetSystem`.
pub fn beam_reset_system(w: &mut World) {
    if w.kinds.live_beams == 0 {
        return;
    }
    for k in 0..w.kinds.beams.len() {
        let i = w.kinds.beams[k] as usize;
        let Some(mut st) = beam_state(w, &w.entities[i].c) else { continue };
        st.hit_dist = None;
        st.target_hit = None;
        set_beam_state(w, i, st);
    }
}

/// beam_plugin.ts `anchorBeam`.
fn anchor_beam(parent: &MovementState, exit: Option<ExitPointData>) -> (Position, Angle) {
    let mut position = Position::new(parent.position.x(), parent.position.y());
    let rotation = Angle::new(parent.rotation.angle);
    if let Some(x) = exit {
        position = position.add(apply_exit_point(x.position, x.up_compress, x.down_compress,
            parent.rotation));
    }
    (position, rotation)
}

/// beam_plugin.ts `aimBeam`.
fn aim_beam(position: Position, mut rotation: Angle, st: &BeamState, target: Option<Position>) -> Angle {
    if st.point_to_target {
        if let Some(t) = target {
            rotation = crate::systems::weapons::zero_order_guidance(position, t);
        }
    }
    // `if (beamState.aimOffset)`: 0 and NaN skip.
    if st.aim_offset != 0.0 && !st.aim_offset.is_nan() {
        rotation = rotation.add(st.aim_offset);
    }
    rotation
}

/// TS `BeamSystem`.
pub fn beam_system(w: &mut World, data: &Data) {
    if w.kinds.live_beams == 0 {
        return;
    }
    let time = w.time;
    let born = w.entities.len();
    for k in 0..w.kinds.beams.len() {
        let i = w.kinds.beams[k] as usize;
        let Some(st) = beam_state(w, &w.entities[i].c) else { continue };
        let uuid = w.entities[i].uuid;
        let weapon = &data.weapons[st.weapon as usize];
        // CreateTimeArgProvider: set to now when missing.
        let fire_time = *w.entities[i].c.create_time.get_or_insert(time.time);
        if interval_elapsed(time.time - fire_time, beam_on_screen_duration(weapon, &st), time.delta_ms) {
            // BeamWeaponEntry.fireSubs: from the far end of the ray. (The children come after
            // the beams that this pass visits, in TS too: its rows are resolved beforehand.)
            if !weapon.submunitions.is_empty() {
                let ms = w.entities[i].c.movement.expect("beam movement");
                let end = ms.position.add(ms.rotation.unit_vector().scale(weapon.beam.expect("beam wëap").length));
                crate::systems::weapons::fire_subs(w, data, st.weapon, uuid, crate::systems::weapons::ShotEnd::Expired, Some(end));
            }
            crate::systems::combat::delete_entity(w, data, uuid);
            continue;
        }
        let mut anchored = false;
        if let Some(src) = w.entities[i].c.source {
            if let Some(pm) = w.get(src).and_then(|p| p.c.movement) {
                let (p, r) = anchor_beam(&pm, st.exit_point_data);
                let ms = w.entities[i].c.movement.as_mut().expect("beam movement");
                ms.position = p;
                ms.rotation = r;
                anchored = true;
            }
        }
        let mut target_position = None;
        if st.point_to_target {
            let Some(tm) = live_target_movement(w, w.entities[i].c.target.flatten()) else {
                crate::systems::combat::delete_entity(w, data, uuid);
                continue;
            };
            target_position = Some(tm.position);
        }
        if anchored {
            let ms = w.entities[i].c.movement.as_mut().expect("beam movement");
            ms.rotation = aim_beam(ms.position, ms.rotation, &st, target_position);
        }
    }
    crate::systems::combat::hulls_of_new_shots(w, data, born);
}

/// beam_plugin.ts `beamHullHitFraction` against `hull` (posed here, as
/// TS `otherHull.shapes` poses it).
#[cfg(test)]
fn beam_hull_hit_fraction(start: Vec2, end: Vec2, hull: &Hull, data: &Data, aimed_at_hull: bool) -> f64 {
    beam_hull_hit_fraction_bounded(start, end, hull, data, aimed_at_hull, f64::INFINITY)
}

/// `beam_hull_hit_fraction` that may return `f64::INFINITY` (or any value
/// `>= best_t_bound`) whenever no intersection is strictly closer than
/// `best_t_bound` (used by `beam_collision_system_at` once a closer target has
/// already been recorded).
fn beam_hull_hit_fraction_bounded(
    start: Vec2, end: Vec2, hull: &Hull, data: &Data, aimed_at_hull: bool, best_t_bound: f64,
) -> f64 {
    crate::systems::combat::with_pose_cache(&data.hulls, |buf| {
        let posed = buf.pose_cached(hull, &data.hulls);
        let origin_inside = if aimed_at_hull { 0.0 } else { f64::INFINITY };
        let (sx, sy) = (start.x, start.y);
        let dx = end.x - sx;
        let dy = end.y - sy;
        let ox = posed.x;
        let oy = posed.y;
        let lsx = sx - ox;
        let lsy = sy - oy;
        let lex = end.x - ox;
        let ley = end.y - oy;
        let (seg_min_x, seg_max_x) = if lsx <= lex { (lsx, lex) } else if lex < lsx { (lex, lsx) } else { (f64::NAN, f64::NAN) };
        let (seg_min_y, seg_max_y) = if lsy <= ley { (lsy, ley) } else if ley < lsy { (ley, lsy) } else { (f64::NAN, f64::NAN) };
        let adx = dx.abs();
        let ady = dy.abs();
        let ad_sum = adx + ady;
        let line_pad = 1e-5 * ad_sum;
        let base_coord = sx.abs() + sy.abs() + ox.abs() + oy.abs() + 1.0;
        let mut min_t = f64::INFINITY;
        for k in 0..posed.shapes_len as usize {
            let shape = buf.shape(&posed, k);
            match shape.kind {
                ShapeKind::Poly { start, len } => {
                    let bx = shape.bx;
                    // Convex polygon (`bx` finite iff `side != 0`): skip completely if the segment
                    // AABB or infinite ray line clears the polygon's local AABB.
                    if seg_max_x < bx[0] - 1e-6 || seg_min_x > bx[2] + 1e-6
                        || seg_max_y < bx[1] - 1e-6 || seg_min_y > bx[3] + 1e-6
                    {
                        continue;
                    }
                    let origin_in_box = !(lsx < bx[0] - 1e-6 || lsx > bx[2] + 1e-6
                        || lsy < bx[1] - 1e-6 || lsy > bx[3] + 1e-6);
                    let cap = if min_t < best_t_bound { min_t } else { best_t_bound };
                    if !origin_in_box && cap < 1.0 {
                        let c_hi = cap * (1.0 + 1e-9) + 1e-9;
                        if c_hi < 1.0 {
                            let cex = lsx + c_hi * dx;
                            let cey = lsy + c_hi * dy;
                            let (c_min_x, c_max_x) = if lsx <= cex { (lsx, cex) } else { (cex, lsx) };
                            let (c_min_y, c_max_y) = if lsy <= cey { (lsy, cey) } else { (cey, lsy) };
                            if c_max_x < bx[0] - 1e-6 || c_min_x > bx[2] + 1e-6
                                || c_max_y < bx[1] - 1e-6 || c_min_y > bx[3] + 1e-6
                            {
                                continue;
                            }
                        }
                    }
                    let cx = 0.5 * (bx[0] + bx[2]);
                    let cy = 0.5 * (bx[1] + bx[3]);
                    let hx = 0.5 * (bx[2] - bx[0]);
                    let hy = 0.5 * (bx[3] - bx[1]);
                    let extent = hx * ady + hy * adx + line_pad;
                    if extent.is_finite() && ((cx - lsx) * dy - (cy - lsy) * dx).abs() > extent {
                        continue;
                    }
                    let calc = &buf.calc[start as usize..(start + len) as usize];
                    let n = calc.len();
                    if n == 0 {
                        continue;
                    }
                    let first_x = calc[0][0] + ox;
                    let first_y = calc[0][1] + oy;
                    if n >= 3 && origin_in_box {
                        let mut has_positive = false;
                        let mut has_negative = false;
                        let mut inside = true;
                        let mut p1x = first_x;
                        let mut p1y = first_y;
                        for i in 0..n {
                            let (p2x, p2y) = if i + 1 < n {
                                let p2 = calc[i + 1];
                                (p2[0] + ox, p2[1] + oy)
                            } else {
                                (first_x, first_y)
                            };
                            let ex = p2x - p1x;
                            let ey = p2y - p1y;
                            let tx = sx - p1x;
                            let ty = sy - p1y;
                            let cross = ex * ty - ey * tx;
                            if cross > 0.0 {
                                has_positive = true;
                            } else if cross < 0.0 {
                                has_negative = true;
                            }
                            if has_positive && has_negative {
                                inside = false;
                                break;
                            }
                            p1x = p2x;
                            p1y = p2y;
                        }
                        if inside {
                            return origin_inside;
                        }
                    }
                    // Signed ray-line side of each vertex (`side_i == along` for edge `i`):
                    // an edge whose endpoints sit strictly on the same side of the ray line
                    // (beyond floating-point cancellation slack `side_eps`) has `s` outside
                    // `[0, 1]` and skips `denom`/`t_num`/divisions completely (~75% of edges).
                    let box_extent = bx[0].abs() + bx[1].abs() + bx[2].abs() + bx[3].abs();
                    let side_eps = 1e-9 * ad_sum * (base_coord + box_extent);
                    let use_side_prune = side_eps.is_finite();
                    let mut a0x = first_x;
                    let mut a0y = first_y;
                    let mut rx0 = sx - first_x;
                    let mut ry0 = sy - first_y;
                    let first_side = -dy * rx0 + dx * ry0;
                    let mut side0 = first_side;
                    for i in 0..n {
                        let (a1x, a1y, rx1, ry1, side1) = if i + 1 < n {
                            let p2 = calc[i + 1];
                            let x = p2[0] + ox;
                            let y = p2[1] + oy;
                            let rx = sx - x;
                            let ry = sy - y;
                            (x, y, rx, ry, -dy * rx + dx * ry)
                        } else {
                            (first_x, first_y, sx - first_x, sy - first_y, first_side)
                        };
                        let cur_a0x = a0x;
                        let cur_a0y = a0y;
                        let cur_rx = rx0;
                        let cur_ry = ry0;
                        let along = side0;
                        a0x = a1x;
                        a0y = a1y;
                        rx0 = rx1;
                        ry0 = ry1;
                        side0 = side1;
                        if use_side_prune && ((along > side_eps && side1 > side_eps)
                            || (along < -side_eps && side1 < -side_eps))
                        {
                            continue;
                        }
                        let s2x = a1x - cur_a0x;
                        let s2y = a1y - cur_a0y;
                        let denom = -s2x * dy + dx * s2y;
                        let ad = denom.abs();
                        // Reject parallel edges, s outside [0, 1], and t outside [0, cap]
                        // before either division (with 1e-100 / 1e100 underflow guard).
                        if ad == 0.0 || along.abs() > ad {
                            continue;
                        }
                        if ad < 1e100 && ((denom > 0.0 && along < -1e-100) || (denom < 0.0 && along > 1e-100)) {
                            continue;
                        }
                        let t_num = s2x * cur_ry - s2y * cur_rx;
                        if t_num.abs() > ad {
                            continue;
                        }
                        if ad < 1e100 && ((denom > 0.0 && t_num < -1e-100) || (denom < 0.0 && t_num > 1e-100)) {
                            continue;
                        }
                        let cap = if min_t < best_t_bound { min_t } else { best_t_bound };
                        if cap < 1.0 && t_num.abs() > ad * cap * (1.0 + 1e-12) + 1e-100 {
                            continue;
                        }
                        let s = along / denom;
                        let t = t_num / denom;
                        if s >= 0.0 && s <= 1.0 && t >= 0.0 && t <= 1.0 && t < min_t {
                            min_t = t;
                        }
                    }
                }
                ShapeKind::Circle { r } => {
                    // A centered circle: shape.pos is the hull's position.
                    let fx = sx - ox;
                    let fy = sy - oy;
                    let f_dot_f = fx * fx + fy * fy;
                    let r_sq = r * r;
                    if f_dot_f <= r_sq {
                        return origin_inside;
                    }
                    let a = dx * dx + dy * dy;
                    let b = 2.0 * (fx * dx + fy * dy);
                    let q = f_dot_f - r_sq;
                    let discriminant = b * b - 4.0 * a * q;
                    if discriminant >= 0.0 {
                        let sqrt_disc = detmath::sqrt(discriminant);
                        let t1 = (-b - sqrt_disc) / (2.0 * a);
                        let t2 = (-b + sqrt_disc) / (2.0 * a);
                        if t1 >= 0.0 && t1 <= 1.0 && t1 < min_t {
                            min_t = t1;
                        }
                        if t2 >= 0.0 && t2 <= 1.0 && t2 < min_t {
                            min_t = t2;
                        }
                    }
                }
            }
        }
        min_t
    })
}

/// TS `BeamCollisionSystem` (CollisionEvent handler; BeamData, BeamState,
/// MovementState on the target).
pub fn beam_collision_system_at(
    w: &mut World, data: &Data, uuid: Uuid, i: usize,
    other_uuid: Uuid, oi: usize, last_beam: &mut Option<(usize, Position)>,
) {
    let c = &w.entities[i].c;
    let Some(st) = beam_state(w, c) else { return };
    let Some(movement) = c.movement else { return };
    let other = &w.entities[oi].c;
    let weapon = &data.weapons[st.weapon as usize];
    // firingImmune(group ?? owner, victimFiringGroup, ..., 'beam'): no
    // same-govt clause for a beam.
    use crate::systems::combat::{disabled_cancels_immunity, firing_immune, victim_firing_group};
    if firing_immune(c.firing_group.or(c.owner), victim_firing_group(other, other_uuid),
        disabled_cancels_immunity(other_uuid, other.disabled.is_some(), c.source)) {
        return;
    }
    if crate::systems::player::passes_through(w, c.firing_group.or(c.owner), c.source, other, other_uuid) { // player-track hook
        return;
    }
    if weapon.guidance == GuidanceKind::PointDefenseBeam {
        crate::systems::npc::flush_hits(w); // pd_may_damage_at asks who fights whom
        let (c, other) = (&w.entities[i].c, &w.entities[oi].c);
        if !crate::systems::point_defense::pd_may_damage_at(w, data, uuid, c.owner, c.source, other_uuid, other) {
            return;
        }
    }
    let (c, other) = (&w.entities[i].c, &w.entities[oi].c);
    let Some(other_hull) = other.hitbox else { return };
    let length = weapon.beam.expect("beam wëap").length;
    let start = movement.position;
    // Early distance prune: when a closer hit is already recorded and the beam
    // cannot wrap across the +-10000 boundary, any bounded hull whose nearest
    // point is strictly farther than `best` cannot beat `st.hit_dist`.
    if let Some(best) = st.hit_dist {
        if best >= 0.0 && length > 0.0
            && start.v.x.abs() + length < 9999.0 && start.v.y.abs() + length < 9999.0
            && (matches!(other_hull.shape(), crate::collision::HullShape::Sheet { .. })
                || matches!(other_hull.shape(), crate::collision::HullShape::Circle { r } if r >= 0.0))
        {
            let lim = best + other_hull.radius(&data.hulls) * (1.0 + 1e-6) + 1e-3;
            let dx = other_hull.pose_x() - start.v.x;
            let dy = other_hull.pose_y() - start.v.y;
            if dx * dx + dy * dy > lim * lim {
                return;
            }
        }
    }
    let best_t_bound = match st.hit_dist {
        Some(best) if best >= 0.0 && length > 0.0 => (best / length) * (1.0 + 1e-12) + 1e-12,
        _ => f64::INFINITY,
    };
    let end = match *last_beam {
        Some((bi, cached_end)) if bi == i => cached_end,
        _ => {
            let beam_vector = movement.rotation.unit_vector().scale(length);
            let e = start.add(beam_vector);
            *last_beam = Some((i, e));
            e
        }
    };
    let aimed = c.target.flatten() == Some(other_uuid);
    let min_t = beam_hull_hit_fraction_bounded(start.v, end.v, &other_hull, data, aimed, best_t_bound);
    if min_t != f64::INFINITY {
        let distance = min_t * length;
        let mut st = st;
        if st.hit_dist.is_none() || distance < st.hit_dist.unwrap() {
            st.hit_dist = Some(distance);
            st.target_hit = Some(other_uuid);
            set_beam_state(w, i, st);
        }
    }
}

/// TS `BeamDamageSystem`.
pub fn beam_damage_system(w: &mut World, data: &Data) {
    if w.kinds.live_beams == 0 {
        return;
    }
    let time = w.time;
    for k in 0..w.kinds.beams.len() {
        let i = w.kinds.beams[k] as usize;
        let Some(st) = beam_state(w, &w.entities[i].c) else { continue };
        // CreateTimeArgProvider, before the step asks for a hit: it is what
        // stamps a beam that a proximity fuse set free (born after BeamSystem).
        let fire_time = *w.entities[i].c.create_time.get_or_insert(time.time);
        let Some(target_hit) = st.target_hit else { continue };
        let uuid = w.entities[i].uuid;
        let weapon = &data.weapons[st.weapon as usize];
        let shot_duration = beam_shot_duration(weapon, &st);
        let window_ticks = m::js_max(1.0, js_round(shot_duration / time.delta_ms));
        if js_round((time.time - fire_time) / time.delta_ms) >= window_ticks {
            continue;
        }
        let scale = weapon.shot_duration * BEAM_COUNT_RATE / 1000.0 / window_ticks;
        let armor_floor = crate::systems::player::plunder::plunder_armor_floor(w, data, w.entities[i].c.source, target_hit); // player-track hook
        if let Some(ti) = w.index_of(target_hit) {
            crate::systems::combat::now_damaged_at(w, data, target_hit, ti, Some(i), Damaged {
                damage: weapon.damage, damager: uuid, non_lethal: false, scale, beam: true, armor_floor, // player-track hook
            });
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::collision::template::build_template;
    use crate::collision::HullData;

    #[test]
    fn beam_hit_fraction_pruning_matches_reference() {
        let mut rng = detmath::Random::new(91);
        let mut data = Data::default();
        for round in 0..4000 {
            let mut polys = Vec::new();
            for _ in 0..(1 + round % 4) {
                let n = 3 + (rng.next() * 5.0) as usize;
                let cx = (rng.next() - 0.5) * 80.0;
                let cy = (rng.next() - 0.5) * 80.0;
                let mut angs: Vec<f64> = (0..n).map(|_| rng.next() * crate::math::TWO_PI).collect();
                angs.sort_by(|a, b| a.total_cmp(b));
                let rad = 5.0 + rng.next() * 30.0;
                polys.push(angs.into_iter().map(|a| {
                    let (s, c) = detmath::sin_cos(a);
                    [cx + rad * c, cy + rad * s]
                }).collect());
            }
            data.edit().hulls = HullData::new(vec![build_template("s", &[polys])]);
            let mut hull = Hull::sheet(0);
            hull.stamp_pose((rng.next() - 0.5) * 400.0, (rng.next() - 0.5) * 400.0, (rng.next() - 0.5) * crate::math::TWO_PI, 0.0, None);
            let start = Vec2::new((rng.next() - 0.5) * 500.0, (rng.next() - 0.5) * 500.0);
            let end = Vec2::new((rng.next() - 0.5) * 500.0, (rng.next() - 0.5) * 500.0);
            let aimed = round % 2 == 0;
            let got = beam_hull_hit_fraction(start, end, &hull, &data, aimed);
            // Reference: unpruned scan over every polygon.
            let expected = crate::systems::combat::with_pose_cache(&data.hulls, |buf| {
                let posed = buf.pose_cached(&hull, &data.hulls);
                let origin_inside = if aimed { 0.0 } else { f64::INFINITY };
                let (sx, sy) = (start.x, start.y);
                let (dx, dy) = (end.x - sx, end.y - sy);
                let (ox, oy) = (posed.x, posed.y);
                let mut min_t = f64::INFINITY;
                for k in 0..posed.shapes_len as usize {
                    if let ShapeKind::Poly { start, len } = buf.shape(&posed, k).kind {
                        let calc = &buf.calc[start as usize..(start + len) as usize];
                        let n = calc.len();
                        if n >= 3 {
                            let (mut hp, mut hn, mut inside) = (false, false, true);
                            for i in 0..n {
                                let p1 = calc[i];
                                let p2 = calc[if i + 1 == n { 0 } else { i + 1 }];
                                let (p1x, p1y) = (p1[0] + ox, p1[1] + oy);
                                let cross = ((p2[0] + ox) - p1x) * (sy - p1y) - ((p2[1] + oy) - p1y) * (sx - p1x);
                                if cross > 0.0 { hp = true; } else if cross < 0.0 { hn = true; }
                                if hp && hn { inside = false; break; }
                            }
                            if inside { return origin_inside; }
                        }
                        for i in 0..n {
                            let p1 = calc[i];
                            let p2 = calc[if i + 1 == n { 0 } else { i + 1 }];
                            let (a0x, a0y) = (p1[0] + ox, p1[1] + oy);
                            let (s2x, s2y) = ((p2[0] + ox) - a0x, (p2[1] + oy) - a0y);
                            let denom = -s2x * dy + dx * s2y;
                            let (rx, ry) = (sx - a0x, sy - a0y);
                            let s = (-dy * rx + dx * ry) / denom;
                            let t = (s2x * ry - s2y * rx) / denom;
                            if s >= 0.0 && s <= 1.0 && t >= 0.0 && t <= 1.0 && t < min_t {
                                min_t = t;
                            }
                        }
                    }
                }
                min_t
            });
            assert_eq!(got.to_bits(), expected.to_bits(), "round {round}: got {got} expected {expected}");
        }
    }
}
