//! Ports of nova combat/weapon_plugin.ts `WeaponsSystem` and the projectile
//! half of firing: combat/fire_weapon_plugin.ts `WeaponEntry.fireFromEntity`
//! (+ getNextExitpoint, combat/exit_point.ts) and combat/projectile_plugin.ts
//! `ProjectileWeaponEntry.fire`.
//!
//! Only the branches the weapons stage supports are ported; a wëap using any
//! other fails to load (scene::validate_weapon), and so does a genesis ship
//! carrying state these branches would read (scene::UNSUPPORTED_GENESIS).
//! What that rules out, per TS branch, is noted inline.

use crate::components::*;
use crate::data::*;
use crate::math::{Angle, Position, Vec2};
use crate::world::{IdKind, Time, Uuid, World};
use detmath as m;
use detmath::Random;

/// The shots at one pull of a trigger: each is drawn for, also when the room lets none of them out. TS takes seconds for so
/// many, each tick; more is a void tick.
const MAX_VOLLEY: f64 = 1e7;

/// weapon_plugin.ts `ORIGINAL_FRAME_MS`.
pub const ORIGINAL_FRAME_MS: f64 = 1000.0 / 30.0;
/// weapon_plugin.ts `FAST_SHIP_TURN_RATE`.
pub const FAST_SHIP_TURN_RATE: f64 = m::PI / 2.0;

/// weapon_plugin.ts `intervalElapsed`.
#[inline]
pub fn interval_elapsed(elapsed_ms: f64, interval_ms: f64, delta_ms: f64) -> bool {
    elapsed_ms >= interval_ms - delta_ms / 2.0
}

/// weapon_plugin.ts `effectiveReload` -> (reloadTime, reloadingBurst).
pub fn effective_reload(w: &WeaponInfo, local: &WeaponLocal, state: &WeaponSlot) -> (f64, bool) {
    let per_shot = if w.fire_simultaneously { w.reload } else { w.reload / state.count };
    if w.burst_count > 0.0 {
        let burst_shots = w.burst_count * if w.fire_simultaneously { 1.0 } else { state.count };
        if local.burst_count >= burst_shots {
            return (m::js_max(w.burst_reload, ORIGINAL_FRAME_MS), true);
        }
    }
    (m::js_max(per_shot, ORIGINAL_FRAME_MS), false)
}

/// weapon_plugin.ts `checkReloaded`.
fn check_reloaded(w: &WeaponInfo, local: &mut WeaponLocal, state: &WeaponSlot, time: &Time) -> bool {
    let (reload_time, reloading_burst) = effective_reload(w, local, state);
    if !interval_elapsed(time.time - local.last_fired, reload_time, time.delta_ms) {
        return false;
    }
    if reloading_burst {
        local.burst_count = 0.0;
        local.reloading_burst = false;
    }
    true
}

/// weapon_plugin.ts `isExclusiveLocking`: whether an exclusive wëap (Flags3
/// 0x0020) is firing or reloading, as the clock `check_reloaded` reads has it.
fn is_exclusive_locking(w: &WeaponInfo, local: &WeaponLocal, state: &WeaponSlot, time: &Time) -> bool {
    w.exclusive && !(local.last_fired <= 0.0)
        && !interval_elapsed(time.time - local.last_fired, effective_reload(w, local, state).0, time.delta_ms)
}

/// weapon_plugin.ts `countAmmo` over the ship's outfits, in Map order.
fn count_ammo(source_weapon: &str, outfits: &[(u16, f64)], data: &Data) -> f64 {
    let mut count = 0.0;
    for &(id, n) in outfits {
        if data.outfits[id as usize].ammo_for.as_deref() == Some(source_weapon) {
            count += n;
        }
    }
    count
}

/// weapon_plugin.ts `hasAmmo` using precomputed `Data::weapon_ammo_outfits`
/// when available.
#[inline]
fn has_ammo_for(weapon_idx: u16, ammo: &AmmoType, outfits: Option<&[(u16, f64)]>, fuel: Option<&Stat>, data: &Data) -> bool {
    match ammo {
        AmmoType::Unlimited => true,
        AmmoType::Energy(cost) => crate::systems::ship::has_energy(fuel, *cost), // ship-track hook
        AmmoType::Weapon(src) => {
            let Some(o) = outfits else { return false };
            if data.weapon_ammo_outfits.len() == data.weapons.len() {
                let ids = &data.weapon_ammo_outfits[weapon_idx as usize];
                if ids.is_empty() {
                    return false;
                }
                if ids.len() == 1 {
                    let target = ids[0];
                    let mut count = 0.0;
                    for &(id, n) in o {
                        if id == target {
                            count += n;
                        }
                    }
                    return count > 0.0;
                }
                let mut count = 0.0;
                for &(id, n) in o {
                    if ids.contains(&id) {
                        count += n;
                    }
                }
                count > 0.0
            } else {
                count_ammo(src, o, data) > 0.0
            }
        }
    }
}

/// weapon_plugin.ts `consumeAmmo` using precomputed `Data::weapon_ammo_outfits`
/// (already sorted in `js_str_cmp` order) when available.
#[inline]
fn consume_ammo_for(weapon_idx: u16, ammo: &AmmoType, outfits: Option<&mut [(u16, f64)]>, fuel: Option<&mut Stat>,
    data: &Data) -> Option<u16> {
    if data.weapon_ammo_outfits.len() != data.weapons.len() {
        return consume_ammo(ammo, outfits, fuel, data);
    }
    match ammo {
        AmmoType::Unlimited => return None,
        AmmoType::Energy(cost) => {
            crate::systems::ship::consume_energy(fuel, *cost); // ship-track hook
            return None;
        }
        AmmoType::Weapon(_) => {}
    }
    let Some(outfits) = outfits else { return None };
    let ids = &data.weapon_ammo_outfits[weapon_idx as usize];
    for &wanted in ids {
        for s in outfits.iter_mut() {
            if s.0 == wanted && s.1 > 0.0 {
                s.1 -= 1.0;
                return Some(s.0);
            }
        }
    }
    None
}

/// weapon_plugin.ts `hasAmmo`.
#[cfg_attr(not(test), allow(dead_code))]
fn has_ammo(ammo: &AmmoType, outfits: Option<&[(u16, f64)]>, fuel: Option<&Stat>, data: &Data) -> bool {
    match ammo {
        AmmoType::Unlimited => true,
        AmmoType::Energy(cost) => crate::systems::ship::has_energy(fuel, *cost), // ship-track hook
        AmmoType::Weapon(src) => outfits.is_some_and(|o| count_ammo(src, o, data) > 0.0),
    }
}

/// JS default `Array.prototype.sort` string order (UTF-16 code units).
pub(crate) fn js_str_cmp(a: &str, b: &str) -> std::cmp::Ordering {
    a.encode_utf16().cmp(b.encode_utf16())
}

/// The keys of an object in that order. (The parser has them in the order of their bytes.)
pub(crate) fn js_keys(o: &serde_json::Map<String, serde_json::Value>) -> Vec<&String> {
    let mut keys: Vec<&String> = o.keys().collect();
    keys.sort_by(|a, b| js_str_cmp(a, b));
    keys
}

/// weapon_plugin.ts `consumeAmmo`: one round from the lowest outfit id with
/// rounds left; returns the oütf spent (index into `Data::outfits`), which
/// the caller follows with `refreshAfterSpend`
/// (crate::systems::ship::refresh_after_spend).
fn consume_ammo(ammo: &AmmoType, outfits: Option<&mut [(u16, f64)]>, fuel: Option<&mut Stat>,
    data: &Data) -> Option<u16> {
    let src = match ammo {
        AmmoType::Unlimited => return None,
        AmmoType::Energy(cost) => {
            crate::systems::ship::consume_energy(fuel, *cost); // ship-track hook
            return None;
        }
        AmmoType::Weapon(src) => src,
    };
    let Some(outfits) = outfits else { return None };
    let mut best: Option<usize> = None;
    for k in 0..outfits.len() {
        let (id, n) = outfits[k];
        if data.outfits[id as usize].ammo_for.as_deref() == Some(src.as_str()) && n > 0.0 {
            let better = match best {
                None => true,
                Some(b) => js_str_cmp(&data.outfits[id as usize].id,
                    &data.outfits[outfits[b].0 as usize].id).is_lt(),
            };
            if better {
                best = Some(k);
            }
        }
    }
    if let Some(k) = best {
        outfits[k].1 -= 1.0;
    }
    best.map(|k| outfits[k].0)
}

/// TS `WeaponsSystem` ('WeaponsSystem'). Args: WeaponsStateComponent,
/// WeaponsComponent (required), the rest optional.
///
/// Branches ruled out at load: FoldState / JumpComponent / CloakActive /
/// IsIonized / ControlledBy on the firer (none of their systems are in the
/// slice; every ship is an AI puppet, so `isAi` is true and `weaponTarget` =
/// WeaponState.target, which nothing sets). DisabledComponent (combat
/// stage) gates the whole ship; ExplodingComponent only matters to
/// destroy-ship wëaps, which fail validation.
///
/// A fighter that a bay launches here may take over the uuid of a ship that has not had its turn yet, or of the
/// carrier itself (`displaced`). TS found who fires when the system began, so the old ship still has its turn, but it
/// fires by uuid, and the new ship has no AnimationComponent in the tick it is made in (`FireFromEntityQuery`): nothing
/// comes out of it, no number is drawn, and what the old ship then has is gone with it.
pub fn weapons_system(w: &mut World, data: &Data) {
    let time = w.time;
    crate::systems::point_defense::begin_step();
    // The ship parts are worked on in place, out of the World for the loop:
    // nothing the loop calls (fire_from_entity, w.insert/mint/get) reads
    // or reallocates `ship_parts`, and nothing removes entities. Two kinds
    // of wëap are the exception, and put them back around their fire call
    // (`fire!`): a bay inserts a ship, and point defense asks who is whose
    // enemy.
    let mut parts = std::mem::take(&mut w.ship_parts);
    // The armed stellars (ai2 stage) come before every ship in entity order.
    let stellars = &data.ai2.stellars;
    DISPLACED.with(|d| d.borrow_mut().clear());
    // (a fighter launched below is no row: the range is fixed here)
    for k in 0..stellars.len() + w.kinds.ships.len() {
        let i = match stellars.get(k) {
            Some(s) => match w.index_of(s.uuid) { Some(i) => i, None => continue },
            None => w.kinds.ships[k - stellars.len()] as usize,
        };
        // (Or a fighter that took its uuid in this step: that one has no weapons_local before the next.)
        let c = &w.entities[i].c;
        let Some(slot) = c.parts else {
            continue;
        };
        // (Its lists that are not inline are out of the World with it.)
        let (p, spill) = parts.split(slot);
        let (Some(state), Some(local)) = (p.weapons_state.as_mut(), p.weapons_local.as_mut()) else {
            continue;
        };
        // A disabled ship fires nothing (gated before the local state is
        // touched). Combat stage only: nothing disables in the others.
        if c.disabled.is_some() {
            continue;
        }
        if c.status.is_some_and(|h| w.ship_status.get(h).fold.is_some_and(|f| f < 1.0)) { // player-track hook
            continue; // foldBlocksFiring
        }
        // The first visit makes the entries (a starts-disabled gövt's ship).
        local.resize(state.len(), &mut spill.locals);
        // One look each at where the lists are, for the whole ship: nothing
        // below makes one longer or shorter.
        let mut ws = state.edit(&mut spill.weapons);
        let mut wl = local.edit(&mut spill.locals);
        let mut outfits = p.outfits.as_mut().map(|o| o.edit(&mut spill.counts));
        let hull = c.ship;
        let is_ai = c.player.is_none(); // player track
        let (mut fuel, mut ship_physics) = (&mut p.fuel, &mut p.ship_physics); // ship-track hook
        let ship_target = c.target.flatten();
        let exploding = c.exploding.is_some();
        // IsIonizedComponent, CloakActiveComponent (combat2 stage).
        let jump_locked = !is_ai && crate::systems::travel::jumping(w, c); // player-track hook
        let ionized = c.status.is_some_and(|h| w.ship_status.get(h).is_ionized == Some(true));
        let cloaked = crate::systems::cloak::is_cloaked(
            c.status.and_then(|h| w.ship_status.get(h).cloak_active.as_ref()));
        // wëap Flags3 0x0020: an exclusive wëap that is firing or reloading
        // keeps the ship's others silent. The first one, by the clocks as they
        // stand here; or, below, one that fires in this pass. (Which of several
        // does not matter: by the same clock each of them is reloading, so
        // `check_reloaded` keeps the one named here from firing as well.)
        let mut exclusive_lock = if data.any_exclusive { (0..ws.len()).find(|&k|
            is_exclusive_locking(&data.weapons[ws[k].weapon as usize], &wl[k], &ws[k], &time))
        } else { None };
        for k in 0..ws.len() {
            let weapon_idx = ws[k].weapon;
            let weapon = &data.weapons[weapon_idx as usize];
            wl[k].absent = false;
            if data.is_missing(weapon_idx) {
                continue;
            }
            if !check_reloaded(weapon, &mut wl[k], &ws[k], &time) {
                continue;
            }
            debug_assert!(exclusive_lock != Some(k), "an exclusive wëap that locks is reloading");
            // isPointDefense (combat2 stage): PD fires on its own.
            let is_pd = weapon.guidance == GuidanceKind::PointDefense
                || weapon.guidance == GuidanceKind::PointDefenseBeam;
            if !(ws[k].firing || is_pd) {
                continue;
            }
            if jump_locked && !is_pd { // player-track hook
                continue;
            }
            if exclusive_lock.is_some_and(|x| x != k) {
                continue;
            }
            // One that takes its ship with it does so once: the trigger is
            // still held while the hull comes apart.
            if weapon.destroy_ship_when_firing && exploding {
                continue;
            }
            // wëap Seeker 0x0020 "Can't fire if ship is ionized" (combat2
            // stage: IsIonizedComponent).
            if weapon.cant_fire_while_ionized
                && ionized {
                continue;
            }
            // wëap Flags2 0x0100 "AI ships won't use this weapon"; an AI is
            // whoever has no ControlledBy.
            if weapon.npc_cant_use && is_ai {
                continue;
            }
            // wëap Flags 0x0008, judged on the ship's selected target.
            if is_ai && weapon.dont_fire_at_fast_ships && weapon.guidance == GuidanceKind::Guided {
                let fast = ship_target
                    .and_then(|t| w.get(t))
                    .and_then(|t| t.c.ship)
                    .is_some_and(|s| data.ship_turn_rates[s as usize] > FAST_SHIP_TURN_RATE);
                if fast {
                    continue;
                }
            }
            // wëap Flags3 0x0004: the last shot still exists.
            if weapon.cant_fire_until_shot_expires {
                if let Some(last) = wl[k].last_shot {
                    if w.index_of(last).is_some() {
                        continue;
                    }
                }
            }
            // A cloaked ship fires only fireWhileCloaked wëaps.
            if cloaked && !weapon.fire_while_cloaked {
                continue;
            }
            let uses_ammo = !weapon.one_ammo_per_burst || wl[k].burst_count == 0.0;
            // Only NPC fire control (ai stage) ever writes it, and nothing
            // clears it on cease-fire: point defense, which fires with the
            // trigger up, does not get it.
            let weapon_target = if is_ai && ws[k].firing { ws[k].target } else { None };

            // fireFromEntity, with the ship parts in the World where the wëap
            // needs them there (see above).
            let is_bay = weapon.kind == crate::data::WeaponType::Bay;
            macro_rules! fire {
                () => {
                    if is_bay || is_pd {
                        let mut local = wl[k];
                        std::mem::swap(&mut w.ship_parts, &mut parts);
                        // Hostility reads the aggressors provokeGuidedLock
                        // has written so far.
                        crate::systems::npc::flush_guided_locks(w);
                        let r = fire_from_entity(w, data, i, weapon_idx, &mut local, weapon_target);
                        std::mem::swap(&mut w.ship_parts, &mut parts);
                        let (p, spill) = parts.split(slot);
                        ws = p.weapons_state.as_mut().unwrap().edit(&mut spill.weapons);
                        wl = p.weapons_local.as_mut().unwrap().edit(&mut spill.locals);
                        outfits = p.outfits.as_mut().map(|o| o.edit(&mut spill.counts));
                        (fuel, ship_physics) = (&mut p.fuel, &mut p.ship_physics);
                        wl[k] = local;
                        r
                    } else {
                        fire_from_entity(w, data, i, weapon_idx, &mut wl[k], weapon_target)
                    }
                };
            }

            let mut fired: Option<Uuid> = None;
            // Whether this ship's last fire call, if it made one, was
            // refused by the room's engine limits.
            let mut refused = false;
            if weapon.fire_simultaneously {
                if ws[k].count > MAX_VOLLEY {
                    crate::fault::full("shots at one pull of a trigger", MAX_VOLLEY as usize);
                    continue;
                }
                let mut n = 0.0;
                while n < ws[k].count {
                    n += 1.0;
                    if uses_ammo && !has_ammo_for(weapon_idx, &weapon.ammo, outfits.as_deref(), fuel.as_ref(), data) {
                        break;
                    }
                    // No early break on a refused shot: every call advances
                    // the exit cursor and draws the inaccuracy roll.
                    let shot;
                    (shot, refused) = fire!();
                    let Some(shot) = shot else { continue };
                    if uses_ammo {
                        let spent = consume_ammo_for(weapon_idx, &weapon.ammo, outfits.as_deref_mut(), fuel.as_mut(), data);
                        if is_bay {
                            crate::systems::bays::note_fighter_ammo(w, shot, spent); // escorts-track hook
                        }
                        if crate::systems::ship::refresh_after_spend(spent, hull, outfits.as_deref(), ship_physics, data) { // ship-track hook
                            w.events.push(crate::events::Event::OutfitsChanged { target: w.entities[i].uuid });
                        }
                    }
                    fired = Some(shot);
                }
            } else {
                if uses_ammo && !has_ammo_for(weapon_idx, &weapon.ammo, outfits.as_deref(), fuel.as_ref(), data) {
                    continue;
                }
                (fired, refused) = fire!();
                if fired.is_some() && uses_ammo {
                    let spent = consume_ammo_for(weapon_idx, &weapon.ammo, outfits.as_deref_mut(), fuel.as_mut(), data);
                    if let (true, Some(shot)) = (is_bay, fired) {
                        crate::systems::bays::note_fighter_ammo(w, shot, spent); // escorts-track hook
                    }
                    if crate::systems::ship::refresh_after_spend(spent, hull, outfits.as_deref(), ship_physics, data) { // ship-track hook
                        w.events.push(crate::events::Event::OutfitsChanged { target: w.entities[i].uuid });
                    }
                }
            }

            if let Some(shot) = fired {
                if weapon.burst_count != 0.0 {
                    wl[k].burst_count += 1.0;
                    wl[k].reloading_burst =
                        effective_reload(weapon, &wl[k], &ws[k]).1;
                }
                wl[k].last_fired = time.time;
                wl[k].last_shot = Some(shot);
                ws[k].last_fired = Some(time.time);
                if weapon.exclusive {
                    exclusive_lock = Some(k);
                }
                // wëap AmmoType -999 (`destroyFiringShip`): the shot is away,
                // and no later wëap of the ship fires. (Each has its entry by
                // now: the look for an exclusive one went over them all, or
                // this one would have been kept silent.)
                if weapon.destroy_ship_when_firing {
                    wl[k..].iter_mut().for_each(|l| l.absent = false);
                    // (Not the armor of a fighter that took the ship's uuid.)
                    if w.entities[i].c.parts == Some(slot) {
                        if let Some(a) = w.entities[i].c.armor.as_mut() {
                            a.current = a.min;
                        }
                    }
                    crate::outbox::emit(w, crate::events::Event::ZeroArmor { target: w.entities[i].uuid, time: time.time });
                    break;
                }
            } else if refused && (if weapon.kind == crate::data::WeaponType::Beam {
                // BeamWeaponEntry.refusalReloads: the beam caps' (combat2).
                w.in_force.limits.beams.refusal_reloads
            } else {
                w.in_force.limits.shots.refusal_reloads
            }) {
                // The room's engine limits refused the shot (a full table),
                // and under this rule a refused shot still costs the weapon
                // its reload, though no ammo.
                wl[k].last_fired = time.time;
            }
        }
    }
    debug_assert!(w.ship_parts.is_empty());
    w.ship_parts = parts;
    for c in DISPLACED.with(|d| std::mem::take(&mut *d.borrow_mut())) {
        w.free_gone(c);
    }
    crate::systems::npc::flush_guided_locks(w);
}

thread_local! {
    static DISPLACED: std::cell::RefCell<Vec<Components>> = const { std::cell::RefCell::new(Vec::new()) };
}

/// A fighter is about to take over the uuid of the ship at `i`: `weapons_system` gets to know, and keeps its groups until it is
/// through: they may be the carrier's own, whose turn goes on, and a turret may still look at the old ship (`point_defense::displaced`).
pub(crate) fn displaced(w: &mut World, i: usize) {
    let gone = w.take_gone(i);
    crate::systems::point_defense::displaced(w.entities[i].uuid, i, &gone);
    DISPLACED.with(|d| d.borrow_mut().push(gone));
}

/// blind_spots.ts `getQuadrant` -> 0 front, 1 sides, 2 rear (the index into
/// a [front, sides, rear] blind spot triple).
pub fn get_quadrant(source: Position, angle: Angle, target: Position) -> usize {
    let angle_to_other = target.subtract(source.v).v.angle();
    let relative_angle = angle.subtract_angle(angle_to_other);
    let abs_angle = m::abs(relative_angle.angle);
    const QUADRANT_HALF_ANGLE: f64 = m::PI / 4.0;
    if abs_angle < QUADRANT_HALF_ANGLE {
        0
    } else if abs_angle > 3.0 * QUADRANT_HALF_ANGLE {
        2
    } else {
        1
    }
}

/// guidance.ts `firstOrderLead`.
pub fn first_order_lead(position: Position, velocity: Vec2, target_position: Position,
    target_velocity: Vec2, shot_speed: f64) -> Angle {
    if !(shot_speed > 0.0) {
        // zeroOrderGuidance
        return target_position.subtract(position.v).v.angle();
    }
    let offset = target_position.subtract(position.v).v;
    let relative = target_velocity.subtract(velocity);
    offset.add(relative.scale(offset.length() / shot_speed)).angle()
}

/// guidance.ts `zeroOrderGuidance`: `targetPosition.subtract(position)`
/// is a Position (wrapped), then its angle.
#[inline]
pub fn zero_order_guidance(position: Position, target_position: Position) -> Angle {
    target_position.subtract(position.v).v.angle()
}

/// guidance.ts `firstOrderGuidance`: the intercept headings, earliest
/// first. `pos` stays a Position through `scale` and `add` (TS `factory`:
/// every step wraps); `vel` is a plain Vector.
pub fn first_order_guidance(position: Position, velocity: Vec2, target_position: Position,
    target_velocity: Vec2, shot_speed: f64) -> ([Angle; 2], usize) {
    let none = ([Angle::new(0.0), Angle::new(0.0)], 0);
    if !(shot_speed > 0.0) {
        return none;
    }
    let inv = 1.0 / shot_speed;
    let d = target_position.subtract(position.v);
    let pos = Position::new(d.v.x * inv, d.v.y * inv);
    let vel = target_velocity.subtract(velocity).scale(inv);
    let a = vel.length_squared() - 1.0;
    let b = 2.0 * pos.v.dot(vel);
    let c = pos.v.length_squared();
    let mut times = [0.0f64; 2];
    let mut n = 0;
    if a == 0.0 {
        if b == 0.0 {
            return none;
        }
        let t = -c / b;
        if t >= 0.0 {
            times[0] = t;
            n = 1;
        }
    } else {
        let det = b * b - 4.0 * a * c;
        if det < 0.0 {
            return none;
        }
        let det_sqrt = m::sqrt(det);
        for t in [(det_sqrt - b) / (2.0 * a), (-det_sqrt - b) / (2.0 * a)] {
            if t >= 0.0 {
                times[n] = t;
                n += 1;
            }
        }
        // `.sort((a, b) => a - b)` of at most two: swapped iff a - b > 0.
        if n == 2 && times[0] - times[1] > 0.0 {
            times.swap(0, 1);
        }
    }
    let mut out = [Angle::new(0.0), Angle::new(0.0)];
    for k in 0..n {
        let s = vel.scale(times[k]);
        out[k] = pos.add(s).v.angle();
    }
    (out, n)
}

/// guidance.ts `firstOrderWithFallback`.
pub fn first_order_with_fallback(position: Position, velocity: Vec2, target_position: Position,
    target_velocity: Vec2, shot_speed: f64) -> Angle {
    let (sol, n) = first_order_guidance(position, velocity, target_position, target_velocity, shot_speed);
    if n > 0 { sol[0] } else { zero_order_guidance(position, target_position) }
}

/// core/rocket_thrust.ts `ROCKET_APPROACH_RATE_PER_S`.
pub const ROCKET_APPROACH_RATE_PER_S: f64 = 2.7;

/// core/rocket_thrust.ts `rocketVelocityStep`.
pub fn rocket_velocity_step(velocity: Vec2, heading: Angle, speed: f64, delta_s: f64) -> Vec2 {
    let target = heading.unit_vector().scale(speed);
    let keep = m::exp(-ROCKET_APPROACH_RATE_PER_S * delta_s);
    target.add(velocity.subtract(target).scale(keep))
}

/// fire_weapon_plugin.ts `sampleInaccuracy`.
#[inline]
pub fn sample_inaccuracy(accuracy: f64, random: &mut Random) -> f64 {
    2.0 * (random.next() - 0.5) * accuracy * (2.0 * m::PI / 360.0)
}

/// `apply_exit_point` with precomputed `(sin, cos)` and active compress pair.
#[inline(always)]
fn apply_exit_point_sc(position: [f64; 3], compress: [f64; 2], sin: f64, cos: f64) -> Vec2 {
    let x = position[0];
    let y = -position[1];
    let rx = cos * x - sin * y;
    let ry = sin * x + cos * y;
    Vec2::new(rx * compress[0] / 100.0, ry * compress[1] / 100.0 - position[2])
}

/// exit_point.ts `applyExitPoint`.
pub fn apply_exit_point(position: [f64; 3], up: [f64; 2], down: [f64; 2], rotation: Angle) -> Vec2 {
    let (sin, cos) = m::sin_cos(rotation.angle);
    let compress = if m::abs(rotation.angle) < m::PI / 2.0 { up } else { down };
    apply_exit_point_sc(position, compress, sin, cos)
}

/// exit_point.ts `closestExitPointIndex`.
fn closest_exit_point_index(list: &ExitList, compress: [f64; 2], sin: f64, cos: f64, source: Position,
    target: Position) -> f64 {
    let mut best = 0usize;
    let mut best_distance = f64::INFINITY;
    for i in 0..list.len {
        let offset = apply_exit_point_sc(list.points[i], compress, sin, cos);
        // Position.add / .subtract return Positions (wrapped).
        let distance = target.subtract(source.add(offset).v).v.length_squared();
        if distance < best_distance {
            best_distance = distance;
            best = i;
        }
    }
    best as f64
}

/// fire_weapon_plugin.ts `getNextExitpoint` (+ exit_point.ts
/// `getExitPointData`): the shot's spawn Position; advances the cursor.
fn next_exit_point(movement: &MovementState, ep: &ExitPoints, weapon: &WeaponInfo,
    local: &mut WeaponLocal, target_position: Option<Position>) -> Position {
    next_exit_point_data(movement, ep, weapon, local, target_position).0
}

/// `getNextExitpoint`'s `{exitPoint, exitPointData}` (exitPointData is
/// zeros when the wëap fires from the center or the shän has no exit
/// points of its class).
pub fn next_exit_point_data(movement: &MovementState, ep: &ExitPoints, weapon: &WeaponInfo,
    local: &mut WeaponLocal, target_position: Option<Position>)
    -> (Position, crate::groups::ExitPointData) {
    let mut data = crate::groups::ExitPointData {
        position: [0.0, 0.0, 0.0], up_compress: [0.0, 0.0], down_compress: [0.0, 0.0],
    };
    let mut exit_point = movement.position;
    if weapon.exit_type != ExitType::Center {
        let list = ep.list(weapon.exit_type);
        if list.len > 0 {
            let (sin, cos) = m::sin_cos(movement.rotation.angle);
            let compress = if m::abs(movement.rotation.angle) < m::PI / 2.0 {
                ep.up_compress
            } else {
                ep.down_compress
            };
            match (weapon.fires_from_closest_to_target, target_position) {
                (true, Some(tp)) => {
                    local.exit_index = closest_exit_point_index(list, compress, sin, cos,
                        movement.position, tp);
                }
                _ => {
                    local.exit_index = m::js_rem(local.exit_index + 1.0, list.len as f64);
                }
            }
            // `positions[exitIndex] ?? [0, 0, 0]`
            let ix = local.exit_index;
            let position = if ix >= 0.0 && ix.fract() == 0.0 && (ix as usize) < list.len {
                list.points[ix as usize]
            } else {
                [0.0, 0.0, 0.0]
            };
            exit_point = exit_point.add(apply_exit_point_sc(position, compress, sin, cos));
            data = crate::groups::ExitPointData {
                position, up_compress: ep.up_compress, down_compress: ep.down_compress,
            };
        }
    }
    (exit_point, data)
}

/// `WeaponEntry.fireFromEntity(source, inaccuracy = true, weaponTarget)` for
/// the firer at `src` -> TS `FireResult` as (spawned uuid, refused):
/// (Some, false) the shot; (None, true) `null`, the room's engine limits
/// refused it; (None, false) `undefined`, nothing to fire at.
///
/// `weapon_target` is what NPC fire control aimed this weapon at (ai stage;
/// None elsewhere), preferred to the firer's TargetComponent lock.
pub fn fire_from_entity(w: &mut World, data: &Data, src: usize, weapon_idx: u16,
    local: &mut WeaponLocal, weapon_target: Option<Uuid>) -> (Option<Uuid>, bool) {
    let weapon = &data.weapons[weapon_idx as usize];
    // BeamWeaponEntry (combat2 stage).
    if weapon.kind == crate::data::WeaponType::Beam {
        return crate::systems::beams::fire_from_entity(w, data, src, weapon_idx, local, weapon_target);
    }
    let e = &w.entities[src];
    // FireFromEntityQuery requires MovementState and AnimationComponent.
    let (Some(movement), Some(anim)) = (e.c.movement,
        crate::systems::ai2::stellar::firer_animation(data, e.uuid, &e.c)) else {
        return (None, false);
    };
    let uuid = e.uuid;
    let ship = e.c.ship;
    let owner = e.c.owner.unwrap_or(uuid);
    let target = weapon_target.or(e.c.target.flatten());
    let govt = e.c.govt;
    // liveTargetMovement: the target entity exists and is not exploding.
    let target_movement = target.and_then(|t| w.get(t))
        .filter(|t| t.c.exploding.is_none())
        .and_then(|t| t.c.movement);
    let exit_point = next_exit_point(&movement, &data.animations[anim as usize], weapon,
        local, target_movement.map(|m| m.position));
    let mut angle = movement.rotation;
    // `'guidance' in this.data`: every projectile wëap.
    // Nothing to aim at: a turret fires nothing (the exit cursor has
    // advanced).
    if target_movement.is_none() && weapon.guidance == GuidanceKind::Turret {
        return (None, false);
    }
    if weapon.guidance == GuidanceKind::RearQuadrant {
        angle = angle.add(m::PI);
    }
    let needs_quadrant = matches!(weapon.guidance,
        GuidanceKind::Turret | GuidanceKind::FrontQuadrant | GuidanceKind::RearQuadrant);
    let quadrant = if needs_quadrant {
        target_movement.map(|tm| get_quadrant(movement.position, movement.rotation, tm.position))
    } else {
        None
    };
    // blindSpotBlocksQuadrant: turreted guidance only (turret; beam turrets
    // are not projectiles); the target's quadrant against the wëap's blind
    // spots OR'ed with the firer's shïp's (ShipDataComponent).
    if weapon.guidance == GuidanceKind::Turret {
        if let Some(q) = quadrant {
            let ship_blind = ship.map(|s| data.ship_blind_spots[s as usize]).unwrap_or([false; 3]);
            if ship_blind[q] || weapon.turret_blind_spots[q] {
                return (None, false);
            }
        }
    }
    // `guidance === quadrant`: a quadrant gun with the target in its own
    // quadrant (0 front, 2 rear) aims at it; out of it, it fires straight.
    let in_own_quadrant = match (weapon.guidance, quadrant) {
        (GuidanceKind::FrontQuadrant, Some(0)) | (GuidanceKind::RearQuadrant, Some(2)) => true,
        _ => false,
    };
    if let Some(tm) = target_movement {
        if weapon.guidance == GuidanceKind::Turret {
            // `this.guidance(...)`: the first-order lead, or the accurate one
            // a player may ask for (aimsTurretsAccurately).
            angle = if crate::systems::player::aims_turrets_accurately(w, &w.entities[src].c) { // player-track hook
                first_order_with_fallback(exit_point, movement.velocity, tm.position, tm.velocity, weapon.shot_speed)
            } else {
                first_order_lead(exit_point, movement.velocity, tm.position, tm.velocity, weapon.shot_speed)
            };
        } else if in_own_quadrant || // A stellar aims whatever its weapon's guidance (ai2 stage).
            crate::systems::ai2::stellar::fired_by_stellar(w, data, Some(uuid)) {
            angle = first_order_with_fallback(exit_point, movement.velocity, tm.position,
                tm.velocity, weapon.shot_speed);
        }
    }
    // Point defense (combat2 stage): its own prey within its own reach
    // (choosePointDefenseTarget), led like any non-turret projectile
    // (firstOrderWithFallback); nothing in reach, nothing fires.
    let mut target = target;
    if weapon.guidance == GuidanceKind::PointDefense {
        // ProjectileWeaponEntry.pointDefenseRangeSquared.
        let reach = weapon.speed * weapon.shot_duration / 1000.0;
        let Some((prey, pm)) = crate::systems::point_defense::choose_point_defense_target(
            w, data, exit_point, uuid, owner, reach * reach,
            crate::systems::point_defense::projectile_ship_range2(reach * reach)) else {
            return (None, false);
        };
        angle = first_order_with_fallback(exit_point, movement.velocity, pm.position, pm.velocity,
            weapon.shot_speed);
        target = Some(prey);
    }
    let fires_straight = weapon.guidance == GuidanceKind::PointDefenseBeam
        || (weapon.fires_at_fixed_angle && weapon.guidance == GuidanceKind::Unguided);
    if !fires_straight {
        let aim_offset = sample_inaccuracy(weapon.accuracy, &mut w.rng);
        angle = angle.add(aim_offset);
    }
    let group = (w.entities[src].c.firing_group, w.entities[src].c.firing_group_govt);
    let (spawned, refused) = if weapon.kind == crate::data::WeaponType::Bay {
        // (It may take the uuid of a ship that is here, and its place.)
        (crate::systems::bays::fire(w, data, src, weapon_idx, exit_point, angle, owner), false) // escorts-track hook
    } else {
        fire_projectile(w, data, weapon_idx, exit_point, angle,
            Some(owner), target, Some(uuid), Some(movement.velocity), false)
    };
    if let Some((_, at)) = spawned {
        crate::outbox::sound(w, data, weapon_idx);
        // stampFiringGroup: the firer's FiringGroup (escorts stage), else
        // the owner and the firer's GovtComponent (ai stage).
        w.entities[at].c.firing_group = Some(group.0.unwrap_or(owner));
        w.entities[at].c.firing_group_govt = group.1.or(govt);
    }
    (spawned.map(|s| s.0), refused)
}

/// projectile_plugin.ts `buildProjectile`: what a shot of `weapon` has of its data alone. (A joiner derives the same for one that is there.)
#[inline(always)]
pub(crate) fn shot_of(weapon: &WeaponInfo, weapon_idx: u16) -> Components {
    let guided = weapon.guidance == GuidanceKind::Guided;
    let mut c = Components::new(Kind::Projectile);
    c.projectile = Some(weapon_idx);
    // `acceleration || 1200`
    let a = weapon.acceleration;
    c.physics = Some(MovementPhysics {
        acceleration: if a != 0.0 && !a.is_nan() { a } else { 1200.0 },
        max_velocity: f64::INFINITY,
        turn_rate: weapon.turn_rate,
        movement_type: if guided { MovementType::Inertialess } else { MovementType::Inertial },
    });
    c.guidance = guided;
    c.has_prox_fuse = weapon.prox_radius > 0.0;
    // CollisionHitter (shared hitTypes) and, for a non-empty vulnerableTo,
    // CollisionVulnerability (read by the combat stage's collisions).
    c.hit_types = Some(weapon.hit_types);
    if weapon.vulnerable_to != crate::collision::TypeSet::EMPTY {
        c.vulnerable_to = Some(weapon.vulnerable_to);
    }
    if weapon.vulnerable_to_pd {
        // Built with current = max, then `current = max` again.
        c.shield = Some(Stat { current: weapon.shield, max: weapon.shield,
            recharge: weapon.shield_recharge, min: 0.0 });
        c.armor = Some(Stat { current: weapon.armor, max: weapon.armor,
            recharge: weapon.armor_recharge, min: 0.0 });
    }
    c
}

/// projectile_plugin.ts `ProjectileWeaponEntry.fire` -> (spawned uuid
/// and its place, refused), see `fire_from_entity`. `submunition`: a child of another shot (fireSubs), refused
/// at the soft cap instead of the hard one.
#[allow(clippy::too_many_arguments)]
pub fn fire_projectile(w: &mut World, data: &Data, weapon_idx: u16, position: Position,
    angle: Angle, owner: Option<Uuid>, target: Option<Uuid>, source: Option<Uuid>,
    source_velocity: Option<Vec2>, submunition: bool) -> (Option<(Uuid, usize)>, bool) {
    let weapon = &data.weapons[weapon_idx as usize];
    // spawnAllowed(liveComponentCount(ProjectileComponent), shots, submunition)
    let alive = w.kinds.live_shots as f64;
    let caps = &w.in_force.limits.shots;
    let cap = if submunition { caps.soft } else { caps.hard };
    if !(alive < cap) {
        return (None, true);
    }
    let mut velocity = Vec2::new(0.0, 0.0);
    if weapon.guidance != GuidanceKind::Guided {
        if let Some(v) = source_velocity {
            velocity = velocity.add(v);
        }
    }
    if weapon.guidance != GuidanceKind::Rocket {
        velocity = velocity.add(angle.unit_vector().scale(weapon.speed));
    }
    let guided = weapon.guidance == GuidanceKind::Guided;
    let mut c = shot_of(weapon, weapon_idx);
    c.movement = Some(MovementState::new(
        position,
        velocity,
        angle,
        0.0,
        false,
        0.0,
        // projectile_plugin.ts fire: `movementState.turnTo = null`.
        TurnTo::Null,
        None,
        None,
    ));
    c.target = target.map(Some);
    c.source = source;
    c.owner = owner;
    // provokeGuidedLock(target, source, owner ?? source ?? target): only
    // writes to a victim with an NpcComponent (ai stage) or a ControlledBy
    // (refused at load).
    if guided {
        if let Some(t) = target {
            let root = owner.or(source).unwrap_or(t);
            crate::systems::npc::provoke_guided_lock(w, t, source, root);
        }
    }
    let uuid = w.mint(IdKind::Projectile);
    let i = w.insert(uuid, c);
    (Some((uuid, i)), false)
}

/// combat/submunition_rule.ts `ShotEnd`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ShotEnd {
    Expired,
    Proximity,
    DirectHit,
}

/// submunition_rule.ts `submunitionFires`.
pub fn submunition_fires(weapon: &WeaponInfo, sub: &Submunition, end: ShotEnd) -> bool {
    match end {
        ShotEnd::DirectHit => weapon.prox_radius > 0.0,
        ShotEnd::Proximity => true,
        ShotEnd::Expired => sub.sub_if_expire,
    }
}

/// submunition_rule.ts `burstSize`.
pub fn burst_size(weapon: &WeaponInfo, end: ShotEnd) -> f64 {
    let mut size = 0.0;
    for sub in &weapon.submunitions {
        if submunition_fires(weapon, sub, end) {
            size += m::js_max(sub.count, 0.0);
        }
    }
    size
}

/// fire_weapon_plugin.ts `getEvenlySpacedAngles` / `getRandomInCone` into
/// `out` (the cone draws `count` times).
fn sub_angles(sub: &Submunition, rng: &mut Random, out: &mut Vec<Angle>) {
    out.clear();
    if sub.theta < 0.0 {
        let spacing = m::abs(sub.theta);
        let mut count = sub.count;
        let offset;
        if m::js_rem(count, 2.0) == 1.0 {
            out.push(Angle::new(0.0));
            offset = spacing;
            count -= 1.0;
        } else {
            offset = spacing / 2.0;
        }
        let mut i = 0.0;
        while i < count / 2.0 {
            let a = i * spacing + offset;
            out.push(Angle::new(a));
            out.push(Angle::new(-a));
            i += 1.0;
        }
    } else {
        let mut i = 0.0;
        while i < sub.count {
            out.push(Angle::new((2.0 * rng.next() - 1.0) * sub.theta));
            i += 1.0;
        }
    }
}

/// engine_limits.ts `splitFamilyBudget`: the share of child `i` of `spawned`.
fn family_share(remaining: f64, spawned: usize, i: usize) -> f64 {
    let share = m::floor(remaining / spawned as f64);
    let extra = remaining - share * spawned as f64;
    share + if (i as f64) < extra { 1.0 } else { 0.0 }
}

/// `nearestValidSubTarget(origin, ownerUuid, parentTarget, shot)`: the ship
/// and the bearing to it. `sc`: the components of the shot `shot`.
fn nearest_valid_sub_target(w: &World, data: &Data, origin: Position, owner: Uuid, parent_target: Option<Uuid>,
    shot: Uuid, sc: &Components) -> Option<(Uuid, Angle)> {
    use crate::groups::ShipStatus;
    let viewer = w.get(owner).map_or(sc, |e| &e.c);
    let scanner = crate::systems::cloak::scanner_of(w, if w.index_of(owner).is_some() { owner } else { shot });
    let mut best: Option<(Uuid, Vec2, f64)> = None;
    for &i in &w.kinds.ships {
        let e = &w.entities[i as usize];
        let (uuid, c) = (e.uuid, &e.c);
        let (Some(ship), Some(ms)) = (c.ship, c.movement.as_ref()) else { continue };
        if uuid == owner || c.exploding.is_some() || c.disabled.is_some() || data.ship_ai[ship as usize].untargetable
            || !crate::systems::cloak::is_targetable(w.group::<ShipStatus>(c).and_then(|s| s.cloak_active.as_ref()), scanner) {
            continue;
        }
        let offset = ms.position.subtract(origin.v).v;
        let d2 = offset.length_squared();
        if best.is_some_and(|(b, _, bd2)| d2 > bd2 || (d2 == bd2 && data.uuid_cmp(uuid, b).is_gt())) {
            continue;
        }
        if crate::systems::point_defense::is_in_flock(w, uuid, owner)
            || (Some(uuid) != parent_target
                && !crate::systems::hostility::is_hostile_target(w, data, uuid, c, owner, viewer)) {
            continue;
        }
        best = Some((uuid, offset, d2));
    }
    best.map(|(u, offset, d2)| (u, if d2 > 0.0 { offset.angle() } else {
        Angle::new(sc.movement.expect("the shot's MovementState").rotation.angle)
    }))
}

/// submunition_rule.ts `submunitionChainEnds`: whether a shot of `weapon` does not release `next` any more, which
/// `released` of its ancestors, itself included, were released as. The NEXT wëap's own SubLimit counts (its first entry's:
/// every entry of a wëap carries the same), and at least 1 unless a wëap releases itself: the first release repeats nothing.
///
/// Loops of wëaps that release each other, and beams with submunitions, are extensions of NovaJS's that stay (Matthew,
/// 2026-12-30), whatever the original does.
fn submunition_chain_ends(weapon: u16, next: u16, next_info: &WeaponInfo, released: u32) -> bool {
    let limit = next_info.submunitions.first().map_or(0.0, |s| s.limit);
    f64::from(released) >= m::js_max(limit, if next == weapon { 0.0 } else { 1.0 })
}

/// `WeaponEntry.fireSubs(source, end, position)` (fire_weapon_plugin.ts) for the
/// wëap `weapon_idx` of the live shot or beam `source`: its submunitions
/// for this end, from `position` or where it is, then the family budget
/// shared among the children.
///
/// The source's own writes (an OwnerComponent when it has none, an empty
/// SubCounts) are not held: a projectile always has its Owner (fire sets
/// it), and SubCounts is unhashed and the source dies right after (every
/// caller deletes it). Guided-lock provocations of guided children are
/// flushed before a search for the nearest target, which reads NpcComponent,
/// and at the end.
pub fn fire_subs(w: &mut World, data: &Data, weapon_idx: u16, source: Uuid, end: ShotEnd, position: Option<Position>) {
    let wd = &data.weapons[weapon_idx as usize];
    if wd.submunitions.is_empty() {
        return; // nothing spawns, nothing drawn (see above for the writes)
    }
    if wd.submunitions.iter().any(|s| s.fire_at_nearest) {
        crate::systems::npc::flush_hits(w); // nearest_valid_sub_target asks who fights whom
    }
    let e = w.get(source).expect("fireSubs: the source exists");
    let c = e.c;
    let movement = c.movement.expect("fireSubs: SubsQuery requires MovementState");
    let origin = position.unwrap_or(movement.position);
    let parent_counts = w.group::<crate::groups::ProjectileExtra>(&c)
        .and_then(|x| x.sub_counts).unwrap_or_default();
    let parent_budget = w.group::<crate::groups::ProjectileExtra>(&c).and_then(|x| x.family_budget);
    let owner = c.owner.unwrap_or(source);
    let target = c.target.flatten();
    let whole = w.in_force.limits.family_budget;
    let budgeted = whole.is_finite();
    let mut budget = if budgeted { parent_budget.unwrap_or(whole) } else { f64::INFINITY };
    let replacement = burst_size(wd, end) == 1.0;
    // stampFiringGroup(child, source, owner): the source's FiringGroup
    // (group, govt) or the owner; a projectile has no GovtComponent.
    let group = c.firing_group.unwrap_or(owner);
    let govt = if c.firing_group.is_some() { c.firing_group_govt } else { c.govt };
    thread_local! {
        static SUB_SCRATCH: std::cell::RefCell<(Vec<Angle>, Vec<(usize, Uuid)>)> =
            const { std::cell::RefCell::new((Vec::new(), Vec::new())) };
    }
    SUB_SCRATCH.with(|sc| {
        let (angles, subs) = &mut *sc.borrow_mut();
        angles.clear();
        subs.clear();
        for sub in &wd.submunitions {
            let sub_weapon = &data.weapons[sub.weapon as usize];
            if submunition_chain_ends(weapon_idx, sub.weapon, sub_weapon, parent_counts.get(sub.weapon)) {
                continue; // (Before anything is drawn.)
            }
            sub_angles(sub, &mut w.rng, angles);
            if !submunition_fires(wd, sub, end) {
                continue;
            }
            // Flags2 0x0010: at the nearest valid target, and locked onto it.
            let nearest = if sub.fire_at_nearest {
                // (TS wrote the locks of an earlier entry's children as they were fired.)
                crate::systems::npc::flush_guided_locks(w);
                nearest_valid_sub_target(w, data, origin, owner, target, source, &c)
            } else { None };
            let base_heading = nearest.map_or(movement.rotation, |n| n.1);
            let sub_target = nearest.map(|n| n.0).or(target);
            let launch_velocity = if sub_weapon.guidance == GuidanceKind::Rocket && c.projectile.is_some() {
                Some(movement.velocity)
            } else {
                None
            };
            let mut i = 0usize;
            let mut heard = false;
            while (i as f64) < sub.count && (replacement || budget > 0.0) {
                let angle = angles.get(i).copied().unwrap_or(Angle::new(0.0));
                let heading = base_heading.add_angle(angle);
                // (A beam: its source, the shot, is gone when BeamSystem looks, so it stays as it is born.)
                let (spawned, _) = if sub_weapon.kind == WeaponType::Beam {
                    crate::systems::beams::fire(w, data, sub.weapon, origin, heading, Some(owner), sub_target,
                        Some(source), None, 0.0, true)
                } else {
                    fire_projectile(w, data, sub.weapon, origin, heading, Some(owner), sub_target, Some(source),
                        launch_velocity, true)
                };
                if let Some((u, k)) = spawned {
                    // (`silent`: a burst is heard once.)
                    if !std::mem::replace(&mut heard, true) {
                        crate::outbox::sound(w, data, sub.weapon);
                    }
                    if !replacement {
                        budget -= 1.0;
                    }
                    w.entities[k].c.firing_group = Some(group);
                    w.entities[k].c.firing_group_govt = govt;
                    w.group_or_insert::<crate::groups::ProjectileExtra>(k).sub_counts =
                        Some(parent_counts.incremented(sub.weapon));
                    subs.push((k, u));
                }
                i += 1;
            }
        }
        if budgeted {
            for (j, &(k, u)) in subs.iter().enumerate() {
                debug_assert!(w.entities[k].uuid == u);
                w.group_or_insert::<crate::groups::ProjectileExtra>(k).family_budget =
                    Some(family_share(budget, subs.len(), j));
            }
        }
    });
    crate::systems::npc::flush_guided_locks(w);
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use crate::scene::validate_weapon;

    pub(crate) fn weapon(id: &str) -> WeaponInfo {
        WeaponInfo {
            id: id.into(), name: id.into(), kind: WeaponType::Projectile, guidance: GuidanceKind::Unguided,
            accuracy: 3.0, ammo: AmmoType::Unlimited, burst_count: 0.0, burst_reload: 0.0,
            reload: 400.0, fire_simultaneously: false, exit_type: ExitType::Gun,
            fires_from_closest_to_target: false, fires_at_fixed_angle: false,
            cant_fire_until_shot_expires: false, npc_cant_use: false,
            dont_fire_at_fast_ships: false, one_ammo_per_burst: false, shot_duration: 1000.0,
            shot_speed: 360.0, speed: 360.0, acceleration: 0.0, turn_rate: 0.0, shield: 0.0,
            shield_recharge: 0.0, armor: 0.0, armor_recharge: 0.0,
            turret_blind_spots: [false; 3], vulnerable_to_pd: false, exclusive: false,
            destroy_ship_when_firing: false, cant_fire_while_ionized: false, fire_while_cloaked: false,
            has_submunitions: false, detonate_when_shot_expires: false, jam_vulnerabilities: [0.0; 4],
            seeker: SeekerFlags::default(), damage: Damage::default(), decay: 0.0, prox_radius: 0.0,
            prox_safety: 0.0, prox_hit_all: true, blast_radius: 0.0,
            blast_hurts_firing_ship: false,
            vulnerable_to: crate::collision::TypeSet::EMPTY,
            hit_types: crate::collision::TypeSet::NORMAL, hull_template: None, anim_frames: None,
            submunitions: Vec::new(), sound: None, loop_sound: None,
            beam: None,
        }
    }

    fn slot(count: f64) -> WeaponSlot {
        WeaponSlot { weapon: 0, count, firing: true, fire_group: FireGroup::Primary, last_fired: None, statics: crate::reused::StaticNo(0), target: None }
    }

    #[test]
    fn the_keys_of_an_object_go_as_in_js() {
        let o = serde_json::json!({"nova:9": 1, "nova:10": 1, "\u{ff61}": 1, "\u{1f600}": 1});
        assert_eq!(js_keys(o.as_object().unwrap()), ["nova:10", "nova:9", "\u{1f600}", "\u{ff61}"]);
        // (And whoever looks a shïp up looks in that order.)
        let d = crate::tables::GameTables { ship_ids: js_keys(o.as_object().unwrap()).into_iter().cloned().collect(), ..Default::default() };
        assert!((0..4).all(|k| d.ship_at(&d.ship_ids[k]) == Some(k)));
    }

    #[test]
    fn interval_elapsed_rounds_to_the_nearest_tick() {
        // weapon_plugin.ts: two accumulated steps read 33.33333333333334
        // against a one-frame reload of 33.333333333333336.
        assert!(interval_elapsed(33.33333333333334, ORIGINAL_FRAME_MS, 1000.0 / 60.0));
        assert!(!interval_elapsed(16.0, ORIGINAL_FRAME_MS, 1000.0 / 60.0));
    }

    #[test]
    fn a_chain_ends_at_the_limit_of_what_it_would_release() {
        let next = |limits: &[f64]| WeaponInfo {
            submunitions: limits.iter().map(|&limit| Submunition { weapon: 7, count: 1.0, theta: 0.0, limit, fire_at_nearest: false, sub_if_expire: true }).collect(),
            ..weapon("next")
        };
        // How often `weapon` may release wëap 1.
        let times = |weapon: u16, limits: &[f64]| (0..99).find(|&n| submunition_chain_ends(weapon, 1, &next(limits), n)).unwrap();
        for (limits, another, itself) in [(&[][..], 1, 0), (&[-1.0], 1, 0), (&[0.0], 1, 0), (&[1.0], 1, 1), (&[3.0], 3, 3), (&[2.0, 9.0], 2, 2), (&[0.0, 9.0], 1, 0)] {
            assert_eq!((times(0, limits), times(1, limits)), (another, itself), "{limits:?}");
        }
    }

    #[test]
    fn effective_reload_shares_and_bursts() {
        let mut w = weapon("w");
        let local = WeaponLocal::default();
        assert_eq!(effective_reload(&w, &local, &slot(2.0)), (200.0, false));
        w.reload = 10.0; // floored at one original frame
        assert_eq!(effective_reload(&w, &local, &slot(1.0)), (ORIGINAL_FRAME_MS, false));
        w.burst_count = 3.0;
        w.burst_reload = 900.0;
        let fired = WeaponLocal { burst_count: 6.0, ..Default::default() };
        assert_eq!(effective_reload(&w, &fired, &slot(2.0)), (900.0, true));
        let short = WeaponLocal { burst_count: 5.0, ..Default::default() };
        assert_eq!(effective_reload(&w, &short, &slot(2.0)).1, false);
    }

    #[test]
    fn an_exclusive_weapon_locks_until_it_could_fire_again() {
        let mut w = weapon("w");
        let mut time = Time { time: 1000.0, delta_ms: 10.0, ..Default::default() };
        let fired = WeaponLocal { last_fired: 1000.0, ..Default::default() };
        assert!(!is_exclusive_locking(&w, &fired, &slot(1.0), &time));
        w.exclusive = true;
        assert!(is_exclusive_locking(&w, &fired, &slot(1.0), &time));
        assert!(!is_exclusive_locking(&w, &WeaponLocal::default(), &slot(1.0), &time), "never fired");
        time.time = 1000.0 + effective_reload(&w, &fired, &slot(1.0)).0;
        assert!(!is_exclusive_locking(&w, &fired, &slot(1.0), &time));
    }

    #[test]
    fn consume_ammo_takes_the_lowest_outfit_id_with_rounds() {
        let data = Data::on(crate::tables::GameTables {
            outfits: vec![
                OutfitInfo { id: "nova:131".into(), ammo_for: Some("nova:129".into()) },
                OutfitInfo { id: "nova:130".into(), ammo_for: Some("nova:129".into()) },
                OutfitInfo { id: "nova:128".into(), ammo_for: None },
            ],
            ..Default::default()
        });
        let mut o = [(2, 1.0), (0, 2.0), (1, 1.0)];
        let ammo = AmmoType::Weapon("nova:129".into());
        assert!(has_ammo(&ammo, Some(&o), None, &data));
        assert_eq!(consume_ammo(&ammo, Some(&mut o), None, &data), Some(1));
        assert_eq!(o[2].1, 0.0); // nova:130 sorts before nova:131
        consume_ammo(&ammo, Some(&mut o), None, &data);
        consume_ammo(&ammo, Some(&mut o), None, &data);
        assert_eq!(o[1].1, 0.0);
        assert!(!has_ammo(&ammo, Some(&o), None, &data));
        assert_eq!(consume_ammo(&ammo, Some(&mut o), None, &data), None);
        assert_eq!(o[0].1, 1.0); // never touched
    }

    #[test]
    fn exit_point_rotates_and_flips_y() {
        let v = apply_exit_point([-4.0, -6.0, 0.0], [100.0, 100.0], [100.0, 100.0], Angle::new(0.0));
        assert_eq!((v.x, v.y), (-4.0, 6.0));
    }

    #[test]
    fn quadrants() {
        let o = Position::new(0.0, 0.0);
        assert_eq!(get_quadrant(o, Angle::new(0.0), Position::new(0.0, -100.0)), 0);
        assert_eq!(get_quadrant(o, Angle::new(0.0), Position::new(100.0, 0.0)), 1);
        assert_eq!(get_quadrant(o, Angle::new(0.0), Position::new(0.0, 100.0)), 2);
    }

    #[test]
    fn beams_are_refused() {
        let mut w = weapon("beam");
        w.kind = WeaponType::Beam;
        assert!(validate_weapon(&w, Stage::Weapons).unwrap_err().contains("unsupported in the weapons stage"));
    }

    #[test]
    fn beams_are_refused_in_combat() {
        let mut w = weapon("beam");
        w.kind = WeaponType::Beam;
        assert!(validate_weapon(&w, Stage::Combat).unwrap_err().contains("unsupported in the combat stage: wëap beam uses weapon type Beam"));
    }

    #[test]
    fn tractor_beams_are_refused_in_combat() {
        let mut w = weapon("tractor");
        w.damage.knockback = -5.0;
        assert!(validate_weapon(&w, Stage::Combat).unwrap_err().contains("unsupported in the combat stage"));
    }

    #[test]
    fn submunitions_are_refused_in_the_weapons_stage() {
        let mut w = weapon("subs");
        w.has_submunitions = true;
        assert!(validate_weapon(&w, Stage::Weapons).unwrap_err().contains("submunitions (combat stages only)"));
    }

    #[test]
    fn jammable_missiles_are_refused() {
        let mut w = weapon("missile");
        w.guidance = GuidanceKind::Guided;
        w.jam_vulnerabilities[2] = 100.0;
        assert!(validate_weapon(&w, Stage::Weapons).unwrap_err().contains("jam vulnerabilities"));
    }

    #[test]
    fn component_sizes() {
        // Snapshot cost: every entity carries the fat Components struct.
        eprintln!("size_of::<Components>() = {}", std::mem::size_of::<Components>());
        use crate::components::*;
        use std::mem::size_of;
        eprintln!("WeaponsState {} WeaponsLocal {} Outfits {} Hull {} AnimFrames {} TypeSet {} Blast {} MovementState {} MovementPhysics {} Stat {}",
            size_of::<Option<WeaponsState>>(), size_of::<Option<WeaponsLocal>>(), size_of::<Option<Outfits>>(),
            size_of::<Option<crate::collision::Hull>>(), size_of::<Option<crate::collision::AnimFrames>>(),
            size_of::<Option<crate::collision::TypeSet>>(), size_of::<Option<Blast>>(),
            size_of::<Option<MovementState>>(), size_of::<Option<MovementPhysics>>(), size_of::<Option<Stat>>());
    }
}
