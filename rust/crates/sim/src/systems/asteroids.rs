//! Asteroids, their debris and the mining scoop (track C, encounters
//! stage). Port of combat/asteroid_plugin.ts: `spawnFieldAsteroid`,
//! `makeAsteroid`, `makeDebris`, `AsteroidMotionSystem`,
//! `DebrisMotionSystem`, `AsteroidRespawnSystem`, `AsteroidDamageSystem`,
//! `ScoopSystem` (an NPC's or puppet's own hold: a player's fleet pool
//! needs ControlledBy / PlayerEscort, refused at load).
//!
//! A rock, a debris box and the 'asteroid field' are `Kind::World`
//! entities: their TS components sit in the `WorldEntityState` group
//! (`asteroid`, `debris`, `tumble`, `asteroid_field`), their hulls and
//! collision types in `Components` like any collider's, so CollisionSystem,
//! the proximity fuse and the hull updates treat them like the rest.
//! `AsteroidBreakEvent` is for the display: nothing in the simulation
//! handles it, so it is told (crate::outbox) and not queued.

use crate::collision::{Hull, TypeSet, KNOWN_TYPES};
use crate::components::*;
use crate::data::Data;
use crate::events::{Collision, Damaged};
use crate::groups::WorldEntityState;
use crate::math::{Angle, Position, Vec2};
use crate::systems::combat;
use crate::world::{Uuid, World};
use detmath as m;
use detmath::Random;

/// `ASTEROID_FIELD_HALF_SIZE`: rocks wrap at the field's edge.
const ASTEROID_FIELD_HALF_SIZE: f64 = 3000.0;
/// Debris wraps with the system (`drift(movement, delta_s, 10000)`).
const DEBRIS_WRAP: f64 = 10000.0;
const RESPAWN_INTERVAL_MS: f64 = 5000.0;
const ASTEROID_MIN_SPEED: f64 = 10.0;
const ASTEROID_MAX_SPEED: f64 = 50.0;
const MAX_ASTEROID_AXIS_SPEED: f64 = 58.0;
const FRAGMENT_MIN_SPEED: f64 = 15.0;
const FRAGMENT_MAX_SPEED: f64 = 60.0;
const DEBRIS_MIN_SPEED: f64 = 2.5;
const DEBRIS_MAX_SPEED: f64 = 10.0;
const DEBRIS_LIFETIME_MS: f64 = 15_000.0;
const DEBRIS_TUMBLE_FRAME_RATE: f64 = 15.0;
const DEBRIS_RADIUS: f64 = 4.0;
/// ship/death_plugin.ts `KNOCKBACK_PER_IMPACT`.
const KNOCKBACK_PER_IMPACT: f64 = 30.0;

/// TS `AsteroidComponent` ('Asteroid'): `{id, health}`.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Asteroid {
    /// Index into `EncounterData::asteroids`.
    pub kind: u16,
    pub health: f64,
}

/// TS `DebrisComponent` ('Debris'): `{commodity, expires}`.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Debris {
    /// The röid it came from (its yieldType is the commodity, its
    /// debrisAnimation the picture): index into `EncounterData::asteroids`.
    pub kind: u16,
    pub expires: f64,
}

/// TS `TumbleAnimationComponent` ('TumbleAnimation').
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Tumble {
    pub frame_rate: f64,
    pub phase: f64,
}

/// A röid (novadatainterface asteroid_data.ts AsteroidData), from the
/// bundle's `encounters.asteroids`.
#[derive(Clone, Debug, Default)]
pub struct AsteroidInfo {
    pub id: String,
    /// The röid's entity name, and its debris' (`TravelData::names`).
    pub name: u16,
    pub debris_name: u16,
    pub strength: f64,
    pub frame_rate: f64,
    pub mass: f64,
    /// `asteroidRadius`: the rock's collision circle.
    pub radius: f64,
    pub fragments: Vec<u16>,
    pub fragment_count: f64,
    /// `yieldType`, as an index into `Data::cargo_keys` (None: null).
    pub yield_key: Option<crate::reused::CargoKey>,
    pub yield_quantity: f64,
    /// Whether it breaks into boxes (`yieldType && debrisAnimation`).
    pub has_debris: bool,
    /// The AnimationComponent references of the rock and its boxes
    /// (`animationRef`: owner, id).
    pub animation_ref: [String; 2],
    pub debris_ref: [String; 2],
    /// `explosion` and `particles` [count, color]: the display's.
    pub explosion: Option<String>,
    pub particles: [f64; 2],
}

/// The rock / debris state of an entity.
#[inline]
pub fn asteroid_of(w: &World, c: &Components) -> Option<Asteroid> {
    w.group::<WorldEntityState>(c).and_then(|g| g.asteroid)
}
#[inline]
fn debris_of(w: &World, c: &Components) -> Option<Debris> {
    w.group::<WorldEntityState>(c).and_then(|g| g.debris)
}

/// Whether any rock is in the world (O(world entities), cheap: the scenes
/// without rocks return at once).
pub fn any_asteroid(w: &World, data: &Data) -> bool {
    !data.encounters.asteroids.is_empty()
        && w.kinds.rest.iter().any(|&i| asteroid_of(w, &w.entities[i as usize].c).is_some())
}

// ------------------------------------------------------------ helpers

fn js_mod(n: f64, k: f64) -> f64 {
    m::js_rem(m::js_rem(n, k) + k, k)
}

/// `drift`: advance and wrap at ±`half` (a new Position).
fn drift(ms: &mut MovementState, delta_s: f64, half: f64) {
    let x = js_mod(ms.position.x() + ms.velocity.x * delta_s + half, 2.0 * half) - half;
    let y = js_mod(ms.position.y() + ms.velocity.y * delta_s + half, 2.0 * half) - half;
    ms.position = Position::new(x, y);
}

fn clamp_axis(v: f64) -> f64 {
    if v > MAX_ASTEROID_AXIS_SPEED {
        MAX_ASTEROID_AXIS_SPEED
    } else if v < -MAX_ASTEROID_AXIS_SPEED {
        -MAX_ASTEROID_AXIS_SPEED
    } else {
        v
    }
}

/// `capAsteroidSpeed`.
fn cap_asteroid_speed(v: Vec2) -> Vec2 {
    Vec2::new(clamp_axis(v.x), clamp_axis(v.y))
}

fn tumble_for(frame_rate: f64, random: &mut Random) -> Tumble {
    let frame_rate = if random.next() < 0.5 { -frame_rate } else { frame_rate };
    Tumble { frame_rate, phase: random.next() }
}

fn random_direction(random: &mut Random) -> Vec2 {
    loop {
        let x = random.next() * 2.0 - 1.0;
        let y = random.next() * 2.0 - 1.0;
        let length_squared = x * x + y * y;
        if length_squared > 1e-6 && length_squared <= 1.0 {
            let length = m::sqrt(length_squared);
            return Vec2::new(x / length, y / length);
        }
    }
}

fn random_between(random: &mut Random, min: f64, max: f64) -> f64 {
    min + random.next() * (max - min)
}

/// The most `average_plus_minus_half` makes of `average` (a draw is a
/// multiple of 2^-32 below 1).
pub fn most_of(average: f64) -> f64 {
    m::round(average * (1.5 - 1.0 / 4_294_967_296.0))
}

fn average_plus_minus_half(average: f64, random: &mut Random) -> f64 {
    m::round(average * (0.5 + random.next()))
}

/// `{position, velocity, rotation: new Angle(0), accelerating: 0,
/// turning: 0, turnBack: false}`.
fn drifting(position: Position, velocity: Vec2) -> MovementState {
    MovementState::new(position, velocity, Angle::new(0.0), 0.0, false, 0.0, TurnTo::Absent, None, None)
}

/// The collision parts `makeAsteroid` gives a rock: its circle, vulnerable
/// to 'normal' (so never to point defense).
pub fn asteroid_collider(c: &mut Components, info: &AsteroidInfo) {
    c.hitbox = Some(Hull::circle(info.radius));
    c.vulnerable_to = Some(TypeSet::NORMAL);
}

/// The collision parts of `makeDebris`: a hurtbox hitting 'debris' (only
/// ships are vulnerable to it).
pub fn debris_collider(c: &mut Components) {
    c.hurtbox = Some(Hull::circle(DEBRIS_RADIUS));
    c.hit_types = Some(TypeSet::from_names(&[KNOWN_TYPES[3]], &mut Vec::new()));
}

/// Röids and boxes at once. No röid that stops breaking gets here (`encounters`
/// `check_breaking`); one that breaks into its own kind might, if it is shot at
/// long enough. The tick is void then: none is dropped where TS keeps it.
const MAX_LIVE: usize = 65_536;

/// Whether `n` more fit, by the entities that are no ship, shot or beam: a few blasts and stellars more.
fn room_for(w: &World, n: f64) -> bool {
    if w.kinds.rest.len() as f64 + n <= MAX_LIVE as f64 {
        return true;
    }
    crate::fault::full("röids and boxes at once", MAX_LIVE);
    false
}

/// `entities.set(ids.next('asteroid'), makeAsteroid(...))`.
fn insert_asteroid(w: &mut World, data: &Data, kind: u16, position: Position, velocity: Vec2) {
    let info = &data.encounters.asteroids[kind as usize];
    let uuid = w.mint(data.encounters.asteroid_ids);
    let tumble = tumble_for(info.frame_rate, &mut w.rng);
    let mut c = Components::new(Kind::World);
    c.movement = Some(drifting(position, cap_asteroid_speed(velocity)));
    asteroid_collider(&mut c, info);
    let i = w.insert(uuid, c);
    let g = w.group_or_insert::<WorldEntityState>(i);
    g.name = Some(info.name);
    g.asteroid = Some(Asteroid { kind, health: info.strength });
    g.tumble = Some(tumble);
}

/// `entities.set(ids.next('debris'), makeDebris(...))`.
fn insert_debris(w: &mut World, data: &Data, kind: u16, position: Position, velocity: Vec2, expires: f64) {
    let uuid = w.mint(data.encounters.debris_ids);
    let tumble = tumble_for(DEBRIS_TUMBLE_FRAME_RATE, &mut w.rng);
    let mut c = Components::new(Kind::World);
    c.movement = Some(drifting(position, velocity));
    debris_collider(&mut c);
    let i = w.insert(uuid, c);
    let g = w.group_or_insert::<WorldEntityState>(i);
    g.name = Some(data.encounters.asteroids[kind as usize].debris_name);
    g.debris = Some(Debris { kind, expires });
    g.tumble = Some(tumble);
}

// ------------------------------------------------------------ systems

/// AsteroidMotionSystem, DebrisMotionSystem, AsteroidRespawnSystem,
/// adjacent in the order.
pub fn asteroid_block(w: &mut World, data: &Data) {
    if data.encounters.asteroids.is_empty() {
        return;
    }
    asteroid_motion_system(w);
    debris_motion_system(w, data);
    asteroid_respawn_system(w, data);
}

fn asteroid_motion_system(w: &mut World) {
    let delta_s = w.time.delta_s;
    for r in 0..w.kinds.rest.len() {
        let i = w.kinds.rest[r] as usize;
        if asteroid_of(w, &w.entities[i].c).is_some() {
            if let Some(ms) = w.entities[i].c.movement.as_mut() {
                drift(ms, delta_s, ASTEROID_FIELD_HALF_SIZE);
            }
        }
    }
}

fn debris_motion_system(w: &mut World, data: &Data) {
    let (now, delta_s) = (w.time.time, w.time.delta_s);
    for r in 0..w.kinds.rest.len() {
        let i = w.kinds.rest[r] as usize;
        let Some(d) = debris_of(w, &w.entities[i].c) else { continue };
        if now > d.expires {
            let uuid = w.entities[i].uuid;
            combat::delete_entity(w, data, uuid);
            continue;
        }
        if let Some(ms) = w.entities[i].c.movement.as_mut() {
            drift(ms, delta_s, DEBRIS_WRAP);
        }
    }
}

/// `spawnFieldAsteroid(..., atEdge = true)` on the field's 5 s clock.
fn asteroid_respawn_system(w: &mut World, data: &Data) {
    let now = w.time.time;
    let mut live = 0.0;
    let mut field = None;
    for &i in &w.kinds.rest {
        let Some(g) = w.group::<WorldEntityState>(&w.entities[i as usize].c) else { continue };
        if g.asteroid.is_some() {
            live += 1.0;
        }
        if let Some(next) = g.asteroid_field {
            field = Some((i as usize, next));
        }
    }
    let Some((at, next_respawn)) = field else { return };
    if now < next_respawn || live >= data.encounters.field_target {
        return;
    }
    w.group_mut::<WorldEntityState>(at).unwrap().asteroid_field = Some(now + RESPAWN_INTERVAL_MS);
    let types = &data.encounters.field_types;
    if types.is_empty() {
        return;
    }
    let half = ASTEROID_FIELD_HALF_SIZE;
    let kind = types[w.rng.below(types.len() as f64) as usize];
    let mut x = random_between(&mut w.rng, -half, half);
    let mut y = random_between(&mut w.rng, -half, half);
    if w.rng.next() < 0.5 {
        x = -half;
    } else {
        y = -half;
    }
    let direction = random_direction(&mut w.rng);
    let velocity = direction.scale(random_between(&mut w.rng, ASTEROID_MIN_SPEED, ASTEROID_MAX_SPEED));
    insert_asteroid(w, data, kind, Position::new(x, y), velocity);
}

/// TS `AsteroidDamageSystem` (DamagedEvent handler, after
/// NpcAggressionSystem; the target exists at `i`).
pub fn asteroid_damage_system_at(w: &mut World, data: &Data, uuid: Uuid, i: usize, ev: Damaged) {
    let Some(asteroid) = asteroid_of(w, &w.entities[i].c) else { return };
    if asteroid.health <= 0.0 {
        return;
    }
    let Some(mut movement) = w.entities[i].c.movement else { return };
    let info = &data.encounters.asteroids[asteroid.kind as usize];
    let damage = ev.damage;
    // DamagerQuery (nothing when the damager is gone).
    let damager = w.get(ev.damager).map(|e| &e.c);
    let weapon = damager.and_then(|c| c.projectile
        .or_else(|| w.group::<crate::groups::ProjectileExtra>(c).and_then(|x| x.beam).map(|b| b.weapon)));
    let mut armor_damage = damage.armor * ev.scale;
    if weapon.is_some_and(|x| data.asteroid_miner[x as usize]) {
        armor_damage *= 10.0;
    }
    let kb = damage.knockback;
    if let (true, Some(from), true) = (kb != 0.0 && !kb.is_nan(), damager.and_then(|c| c.movement), info.mass > 0.0) {
        // knockbackDirection
        let direction = if damager.is_some_and(|c| c.kind == Kind::Blast) {
            let difference = movement.position.subtract(from.position.v).v;
            if difference.length_squared() == 0.0 { None } else { Some(difference.normalize(1.0)) }
        } else {
            Some(from.rotation.unit_vector())
        };
        if let Some(direction) = direction {
            movement.velocity = cap_asteroid_speed(movement.velocity
                .add(direction.scale(kb * ev.scale * KNOCKBACK_PER_IMPACT / info.mass)));
            w.entities[i].c.movement = Some(movement);
        }
    }
    if armor_damage <= 0.0 {
        return;
    }
    let health = asteroid.health - armor_damage;
    w.group_mut::<WorldEntityState>(i).unwrap().asteroid = Some(Asteroid { health, ..asteroid });
    if health > 0.0 {
        return;
    }
    let position = Position::new(movement.position.x(), movement.position.y());
    if !info.fragments.is_empty() {
        let count = average_plus_minus_half(info.fragment_count, &mut w.rng);
        if !room_for(w, count) {
            return;
        }
        let mut k = 0.0;
        while k < count {
            let kind = info.fragments[w.rng.below(info.fragments.len() as f64) as usize];
            let direction = random_direction(&mut w.rng);
            let push = direction.scale(random_between(&mut w.rng, FRAGMENT_MIN_SPEED, FRAGMENT_MAX_SPEED));
            insert_asteroid(w, data, kind, position, movement.velocity.add(push));
            k += 1.0;
        }
    }
    if info.has_debris {
        let count = average_plus_minus_half(info.yield_quantity, &mut w.rng);
        if !room_for(w, count) {
            return;
        }
        let expires = w.time.time + DEBRIS_LIFETIME_MS;
        let mut k = 0.0;
        while k < count {
            let direction = random_direction(&mut w.rng);
            let velocity = direction.scale(random_between(&mut w.rng, DEBRIS_MIN_SPEED, DEBRIS_MAX_SPEED));
            insert_debris(w, data, asteroid.kind, position, velocity, expires);
            k += 1.0;
        }
    }
    combat::delete_entity(w, data, uuid);
    crate::outbox::tell(w, "AsteroidBreakEvent", None, |r, _| {
        r.at("position", position);
        match &info.explosion {
            Some(e) => r.text("explosion", e),
            None => r.nothing("explosion"),
        }
        r.number("particleCount", info.particles[0]);
        r.number("particleColor", info.particles[1]);
        r.number("radius", info.radius);
    });
}

/// TS `ScoopSystem` (CollisionEvent handler, after BlastCollisionSystem):
/// a ship with a mining scoop takes one ton of the box's commodity into its
/// own hold (`flightFleet` of a ship with no PlayerEscorts is the ship
/// alone; `addToPool` on that one hold).
pub fn scoop_system(w: &mut World, data: &Data, uuid: Uuid, ev: Collision) {
    if data.encounters.asteroids.is_empty() {
        return;
    }
    let Some(debris) = w.get(ev.other).and_then(|o| debris_of(w, &o.c)) else { return };
    let Some(i) = w.index_of(uuid) else { return };
    let Some(h) = w.entities[i].c.parts else { return };
    let p = w.ship_parts.get(h);
    let (Some(_), Some(outfits), Some(physics)) =
        (p.cargo.as_ref(), p.outfits_in(w.spill()), p.ship_physics.as_ref()) else { return };
    if !outfits.iter()
        .any(|&(o, count)| count > 0.0 && data.mining_scoop[o as usize]) {
        return;
    }
    let capacity = m::js_max(0.0, physics.num[phys::FREE_CARGO]);
    let key = data.encounters.asteroids[debris.kind as usize].yield_key.expect("debris has a commodity");
    if crate::systems::player_escorts::any(w) { // player-escorts-track hook: the fleet's holds are one
        if !crate::systems::player_escorts::pool::scoop(w, data, uuid, key) { // player-escorts-track hook
            return;
        }
        combat::delete_entity(w, data, ev.other);
        return;
    }
    let (p, spill) = w.ship_parts.split(h);
    let cargo = p.cargo.as_mut().expect("a hold");
    // cargoUsed: the hold's tons summed in Map order.
    let used = cargo.of(&spill.cargo).iter().fold(0.0, |sum, s| sum + s.1);
    let into = m::js_min(1.0, m::js_max(0.0, capacity - used));
    if into > 0.0 {
        if let Some(s) = cargo.edit(&mut spill.cargo).iter_mut().find(|s| s.0 == key) {
            s.1 += into;
        } else {
            cargo.push((key, into), &mut spill.cargo);
        }
    }
    if into < 1.0 {
        return;
    }
    combat::delete_entity(w, data, ev.other);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn röids_and_boxes_at_once() {
        let time = crate::world::Time { time: 0.0, delta_s: 0.0, delta_ms: 0.0, frame: 0.0 };
        let mut w = World::new(time, 16.0, Random::new(1), 0, 0);
        w.kinds.rest.resize(MAX_LIVE - 4, 0);
        assert!(room_for(&w, 4.0) && crate::fault::take().is_none());
        assert!(!room_for(&w, 5.0) && crate::fault::take().is_some());
    }

    #[test]
    fn drift_wraps_at_the_field_edge() {
        let mut ms = drifting(Position::new(2999.0, -2999.0), Vec2::new(120.0, -120.0));
        drift(&mut ms, 0.5, ASTEROID_FIELD_HALF_SIZE);
        assert_eq!((ms.position.x(), ms.position.y()), (-2941.0, 2941.0));
    }

    #[test]
    fn speed_is_capped_per_axis() {
        assert_eq!(cap_asteroid_speed(Vec2::new(70.0, -20.0)), Vec2::new(58.0, -20.0));
        assert_eq!(cap_asteroid_speed(Vec2::new(-1e3, 1e3)), Vec2::new(-58.0, 58.0));
    }
}
