//! Ports of nova combat/projectile_plugin.ts `ProjectileLifespanSystem` and
//! `ProjectileGuidanceSystem` (+ combat/guidance.ts), and of
//! combat/jamming_plugin.ts `MissileJammingSystem` (the decision a guided
//! missile makes once, which draws the shared Random).

use crate::components::*;
use crate::data::*;
use crate::math::{turn_estimate, Angle, Position, TURN_ESTIMATE_ERROR};
use crate::world::{Uuid, World};
use detmath as m;
use std::cell::RefCell;

/// TS `ProjectileLifespanSystem`. Args: CreateTime, ProjectileData,
/// ProjectileComponent, MovementState (required).
///
/// A rocket (guidance 'rocket') thrusts toward its Speed while alive
/// (core/rocket_thrust.ts). On expiry the TS
/// calls `fireSubs(id, uuid, 'expired')` first (crate::systems::weapons::
/// fire_subs), then deletes the shot and emits `ProjectileExpireEvent`
/// (ProjectileExplodeSystem: a detonate-on-expiry wëap explodes).
pub fn projectile_lifespan_system(w: &mut World, data: &Data) {
    let time = w.time;
    // (Children fired below are appended to `shots`: not visited.)
    for k in 0..w.kinds.shots.len() {
        let i = w.kinds.shots[k] as usize;
        let c = &w.entities[i].c;
        let (Some(fire_time), Some(weapon), Some(_)) = (c.create_time, c.projectile, c.movement) else {
            continue;
        };
        let wd = &data.weapons[weapon as usize];
        if time.time - fire_time <= wd.shot_duration {
            if wd.guidance == GuidanceKind::Rocket {
                let ms = w.entities[i].c.movement.as_mut().unwrap();
                ms.velocity = crate::systems::weapons::rocket_velocity_step(ms.velocity, ms.rotation,
                    wd.speed, time.delta_s);
            }
        } else {
            // fireSubs(id, uuid, 'expired') first (children are appended
            // behind; they have no CreateTime yet, so this loop skips them).
            let uuid = w.entities[i].uuid;
            crate::systems::weapons::fire_subs(w, data, weapon, uuid,
                crate::systems::weapons::ShotEnd::Expired, None);
            // entities.delete(uuid): insertion order of the rest is kept;
            // its DeleteEvent is queued (combat stage), then the
            // ProjectileExpireEvent, whose handler (ProjectileExplodeSystem,
            // combat stage) acts only for detonateWhenShotExpires; only
            // those are queued.
            let e = w.remove_at(i);
            crate::systems::combat::queue_delete_event(w, data, e.uuid, &e.c);
            if wd.detonate_when_shot_expires && data.stage.has_combat() {
                w.events.push(crate::events::Event::ProjectileExpire { shot_uuid: e.uuid, shot: e.c });
            }
            // (The slot is a tombstone until the end of the step.)
        }
    }
}

const ATTACK_PARENT_IF_JAMMED_PROBABILITY: f64 = 0.125;
const DECOY_DISTRACTION_RANGE: f64 = 1000.0;
const ASTEROID_DECOY_CAPTURE_RANGE: f64 = 200.0;
const ASTEROID_DECOY_CAPTURE_HALF_ANGLE: f64 = 25.0 * m::PI / 180.0;
const INTERFERENCE_CONFUSION_PER_POINT_FITTED: f64 = 0.0068;
const CONFUSED_TURN_RATE_FACTOR_FITTED: f64 = 1.8;

/// jamming_plugin.ts `percent`.
fn percent(v: f64) -> f64 {
    if v > 0.0 { m::js_min(100.0, v) } else { 0.0 }
}

/// The rocks, for `find_decoy`: gathered at a step's first question.
#[derive(Default)]
struct Decoys {
    built: bool,
    rocks: Vec<(Uuid, Position)>,
    /// Which of them may be within `ASTEROID_DECOY_CAPTURE_RANGE` of a place.
    near: crate::near_index::NearIndex,
}

thread_local! {
    /// Per-call scratch: not world state.
    static DECOYS: RefCell<Decoys> = RefCell::new(Decoys::default());
}

impl Decoys {
    fn ensure(&mut self, w: &World) -> &Decoys {
        if !self.built {
            self.built = true;
            self.rocks.clear();
            self.near.clear();
            for &i in &w.kinds.rest {
                let e = &w.entities[i as usize];
                let (Some(_), Some(ms)) = (crate::systems::asteroids::asteroid_of(w, &e.c), e.c.movement.as_ref()) else {
                    continue;
                };
                self.rocks.push((e.uuid, ms.position));
                self.near.insert(ms.position.x(), ms.position.y(), ASTEROID_DECOY_CAPTURE_RANGE);
            }
        }
        self
    }
}

/// `nearestDecoy` and its `inCone`: the best of the rocks it is shown, within
/// `range` and the capture cone ahead. Every decoy is a rock of weight 1, so
/// that is the nearest, ties to the smaller uuid.
struct DecoySearch<'a> {
    data: &'a Data,
    from: Position,
    heading: Angle,
    range: f64,
    best: Option<(Uuid, f64)>,
}

impl DecoySearch<'_> {
    #[inline(always)]
    fn consider(&mut self, (uuid, position): (Uuid, Position)) {
        let offset = position.subtract(self.from.v).v;
        let d2 = offset.length_squared();
        if d2 > self.range * self.range || self.best.is_some_and(|(b, bd2)|
            d2 > bd2 || (d2 == bd2 && self.data.uuid_cmp(uuid, b).is_gt())) {
            return;
        }
        // inCone. An estimate decides all but the angles next to its edge.
        if !(offset.x == 0.0 && offset.y == 0.0) {
            let off = m::abs(turn_estimate(self.heading, offset)) - ASTEROID_DECOY_CAPTURE_HALF_ANGLE;
            if !(off < -TURN_ESTIMATE_ERROR) && (off > TURN_ESTIMATE_ERROR
                || !(m::abs(self.heading.distance_to(offset.angle()).angle) <= ASTEROID_DECOY_CAPTURE_HALF_ANGLE)) {
                return;
            }
        }
        self.best = Some((uuid, d2));
    }
}

/// TS `MissileJammingSystem` (runs once per step, on the singleton). Visits
/// GuidedMissilesQuery = [MovementState, TargetComponent, ProjectileData,
/// GuidanceComponent, Optional(JamDecision)] in insertion order; a guided
/// missile without a decision makes it (`decideJam`): nothing without a
/// target, else always six draws (four jam rolls, the reaction roll, the
/// interference roll), then the decision. A missile that asteroids decoy
/// (Seeker 0x0002) then locks onto a rock close ahead.
pub fn missile_jamming_system(w: &mut World, data: &Data) {
    DECOYS.with(|d| {
        let d = &mut *d.borrow_mut();
        d.built = false;
        missile_jamming(w, data, d);
    })
}

fn missile_jamming(w: &mut World, data: &Data, decoys: &mut Decoys) {
    let has_rocks = data.stage.has_encounters() && !data.encounters.asteroids.is_empty();
    for k in 0..w.kinds.missiles.len() {
        let i = w.kinds.missiles[k] as usize;
        let c = &w.entities[i].c;
        let (Some(ms), Some(target), Some(weapon), true) = (c.movement.as_ref(), c.target, c.projectile, c.guidance) else {
            continue;
        };
        let wd = &data.weapons[weapon as usize];
        if wd.guidance != GuidanceKind::Guided {
            continue;
        }
        let (position, heading) = (ms.position, ms.rotation);
        if let (None, Some(target)) = (c.jam_decision, target) {
            let steer = decide_jam(w, data, decoys, i, target, wd);
            w.entities[i].c.jam_decision = Some(steer);
        }
        // asteroidCapture
        if !has_rocks || !wd.seeker.decoyed_by_asteroids {
            continue;
        }
        let decoys = decoys.ensure(w);
        if decoys.rocks.is_empty() {
            continue;
        }
        let Some(target) = w.entities[i].c.target.flatten() else { continue };
        // (Most have no rock in their cone: asked first.)
        let mut search = DecoySearch { data, from: position, heading, range: ASTEROID_DECOY_CAPTURE_RANGE, best: None };
        decoys.near.near(position.x(), position.y(), |k| search.consider(decoys.rocks[k]));
        if let Some((rock, _)) = search.best {
            if w.get(target).is_some_and(|t| crate::systems::asteroids::asteroid_of(w, &t.c).is_some()) {
                continue;
            }
            let c = &mut w.entities[i].c;
            c.target = Some(Some(rock));
            c.jam_decision = Some(JamSteer::Track);
        }
    }
}

/// `decideJam` of the missile at `i`, which may give it another target.
fn decide_jam(w: &mut World, data: &Data, decoys: &mut Decoys, i: usize, target: Uuid,
    wd: &WeaponInfo) -> JamSteer {
    let mut rolls = [0.0; 6];
    for r in &mut rolls {
        *r = w.rng.next();
    }
    let seeker = &wd.seeker;
    if seeker.confused_by_interference {
        let p = m::js_min(1.0, INTERFERENCE_CONFUSION_PER_POINT_FITTED * percent(data.interference));
        if rolls[5] < p {
            return if rolls[5] < p / 2.0 { JamSteer::CircleClockwise } else { JamSteer::CircleCounterclockwise };
        }
    }
    // A disabled target's jammers are off.
    let jamming = w.get(target).filter(|t| t.c.disabled.is_none()).and_then(|t| w.parts(&t.c)).and_then(|p| p.jamming)
        .unwrap_or([0.0; 4]);
    let jammed = (0..4).any(|t| {
        let v = percent(wd.jam_vulnerabilities[t]);
        v > 0.0 && percent(jamming[t]) > (100.0 - v) + rolls[t] * v
    });
    if !jammed {
        return JamSteer::Track;
    }
    let c = &w.entities[i].c;
    if seeker.attack_parent_if_jammed && rolls[4] < ATTACK_PARENT_IF_JAMMED_PROBABILITY {
        let Some(parent) = c.source.or(c.owner).filter(|&p| p != w.entities[i].uuid) else { return JamSteer::VeerAway };
        w.entities[i].c.target = Some(Some(parent));
        return JamSteer::Track;
    }
    if seeker.decoyed_by_asteroids {
        let ms = c.movement.unwrap();
        let mut search = DecoySearch { data, from: ms.position, heading: ms.rotation, range: DECOY_DISTRACTION_RANGE,
            best: None };
        decoys.ensure(w).rocks.iter().for_each(|&rock| search.consider(rock));
        if let Some((rock, _)) = search.best {
            w.entities[i].c.target = Some(Some(rock));
            return JamSteer::Track;
        }
    }
    if seeker.turns_away_if_jammed { JamSteer::VeerAway } else { JamSteer::FlyStraight }
}

/// Direct-mapped per-call target cache for `projectile_guidance_system`:
/// missiles don't move targets or change cloak state during the pass, so
/// caching `(uuid_key, gen, pos, cloaked)` avoids repeated `w.get(target)`
/// lookups when hundreds of missiles chase ~100 interleaved ships. Scratch,
/// not world state.
struct GuidanceCache {
    gen: u32,
    slots: [(u64, u32, Option<Position>, bool); 128],
}

impl Default for GuidanceCache {
    fn default() -> Self {
        GuidanceCache { gen: 0, slots: [(0, 0, None, false); 128] }
    }
}

thread_local! {
    static GUIDANCE_CACHE: RefCell<GuidanceCache> = RefCell::new(GuidanceCache::default());
}

/// TS `ProjectileGuidanceSystem`. Args: MovementState, TargetComponent,
/// ProjectileData, GuidanceComponent (required); JamDecision, Owner, Source
/// optional; MissileGuidanceResource 'simple' (checked at load), i.e.
/// `zeroOrderGuidance`: point straight at the target's current position.
///
/// CloakActiveComponent exists in the combat2 stage only.
pub fn projectile_guidance_system(w: &mut World) {
    if w.kinds.missiles.is_empty() {
        return;
    }
    let any_cloaked = crate::systems::cloak::any_cloaked(w);
    GUIDANCE_CACHE.with(|cache| {
        let cache = &mut *cache.borrow_mut();
        cache.gen = cache.gen.wrapping_add(1);
        if cache.gen == 0 {
            cache.slots.fill((0, 0, None, false));
            cache.gen = 1;
        }
        let gen = cache.gen;
        for k in 0..w.kinds.missiles.len() {
            let i = w.kinds.missiles[k] as usize;
            let c = &w.entities[i].c;
            let (Some(movement), Some(target), Some(_), true) = (c.movement.as_ref(), c.target, c.projectile, c.guidance) else {
                continue;
            };
            let steer = c.jam_decision;
            let turning = match steer {
                Some(JamSteer::FlyStraight) => Some(0.0),
                Some(JamSteer::CircleClockwise) => Some(CONFUSED_TURN_RATE_FACTOR_FITTED),
                Some(JamSteer::CircleCounterclockwise) => Some(-CONFUSED_TURN_RATE_FACTOR_FITTED),
                _ => None,
            };
            if let Some(turning) = turning {
                let ms = w.entities[i].c.movement.as_mut().unwrap();
                ms.set_turn_to(None);
                ms.turning = turning;
                continue;
            }
            let Some(target) = target else { continue };
            let key = target.key();
            let slot = (key.wrapping_mul(0x9e37_79b9_7f4a_7c15) >> 57) as usize;
            let entry = &mut cache.slots[slot];
            let (target_position, target_cloaked) = if entry.1 == gen && entry.0 == key {
                (entry.2, entry.3)
            } else {
                let (pos, cloaked) = match w.get(target) {
                    Some(te) => {
                        let pos = te.c.movement.as_ref().map(|m| m.position);
                        let cloaked = any_cloaked && w.group::<crate::groups::ShipStatus>(&te.c)
                            .and_then(|s| s.cloak_active.as_ref())
                            .is_some_and(|a| a.active);
                        (pos, cloaked)
                    }
                    None => (None, false),
                };
                *entry = (key, gen, pos, cloaked);
                (pos, cloaked)
            };
            let Some(target_position) = target_position else { continue };
            // Missile lock vs cloak (combat2 stage): suspended while the target
            // is cloaked, unless the parent (Owner, else Source) has a scanner
            // that targets cloaked ships.
            if target_cloaked {
                let parent = c.owner.or(c.source);
                let scanner = parent.and_then(|p| crate::systems::cloak::scanner_of(w, p));
                if scanner != Some(true) {
                    w.entities[i].c.movement.as_mut().unwrap().set_turn_to(None);
                    continue;
                }
            }
            // guidance.ts zeroOrderGuidance: targetPosition.subtract(position)
            // is a Position (wrapped), then its angle.
            let turn_to = target_position.subtract(movement.position.v).v.angle();
            let turn_to = if steer == Some(JamSteer::VeerAway) { turn_to.add(m::PI) } else { turn_to };
            w.entities[i].c.movement.as_mut().unwrap().set_turn_to(Some(turn_to));
        }
    });
}
