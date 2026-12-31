//! The combat stage: collisions wired to their consumers. Ports of
//!
//! - core/collisions_plugin.ts: `HitboxProvider`, `UpdateHitboxHullSystem`,
//!   `UpdateHurtboxHullSystem`, `CollisionSystem` (the geometry is
//!   `crate::collision`);
//! - core/animation_plugin.ts `ProjectileAnimationProvider`;
//! - combat/projectile_plugin.ts: `ProjectileHurtboxProvider`,
//!   `ProjectileCollisionSystem` (+ `projectileMayStrike`, `strikeDamage`,
//!   `detonate`, `decayDamage`), `ProjectileProximityFuseSystem`,
//!   `ProjectileExplodeSystem`, `ProjectileBlastSystem`;
//! - combat/blast_plugin.ts: `BlastCollisionSystem`, `BlastEndSystem`;
//! - combat/ship_explosion_plugin.ts `ShipExplosionBlastSystem`;
//! - ship/death_plugin.ts: `DamageSystem`, `KnockbackSystem`,
//!   `ShipZeroArmorSystem`, `ExplodingFinishedSystem`,
//!   `ExplodingClearedSystem`;
//! - ship/health_plugin.ts `ShieldRecharge` / `ArmorRecharge`;
//! - encounters/disabled_plugin.ts: `ShipDisableSystem`,
//!   `DisabledMovementSystem`;
//! - npc/npc_plugin.ts `DeathAISystem`;
//! - combat/target_plugin.ts: `DropExplodingTarget`, `TargetRemovedSystem`;
//! - ship/firing_group.ts `firingImmune`, `disabledCancelsImmunity`,
//!   `victimFiringGroup`, `blastFriendlyFire` ('firerFlagSparesFlock').
//!
//! What the slice never reaches, and why (each is refused at load or shown
//! inert by the genesis checks in `crate::scene`): ionization outside the
//! combat2 stage (no entity has an IonizationComponent there; ion wëaps
//! fail validation; combat2: `systems::ionization`), tractors
//! (negative knockback; the union stage has them: `tractor`), plunderers (`plunderArmorFloor` needs an NpcComponent
//! and GovtComponent on the firer), immune-to-player and stellar shots,
//! point defense, asteroids, submunitions, repair systems, hulks, cloaks,
//! players (ControlledBy) and escorts. ShieldFlash (DamageSystem's shield
//! image) is set in the combat2 stage only (its genesis ships carry the
//! ShipStatus group; `systems::ionization::shield_flash_of`).

use crate::flags::Flags;
use crate::collision::{pose_hull_from_movement, Colliders, CollisionScratch, Hull, Motion, TypeSet};
use crate::components::*;
use crate::data::{Damage, Data};
use crate::events::{Collision, Damaged, Event};
use crate::math::{wrap_nearest_delta, Angle, Position, Vec2};
use crate::world::{IdKind, Uuid, World};
use detmath as m;
use std::cell::RefCell;

// ------------------------------------------------------------ deletion

/// Whether TargetRemovedSystem acts on this entity's deletion: a ship, a
/// decoy, a stellar or a PD-vulnerable shot (VulnerableToPD). Decoys and
/// stellars do not exist in the slice.
fn targetable(c: &Components, data: &Data) -> bool {
    c.ship.is_some()
        // A rock (DecoyTarget): a deleted world entity with a hitbox.
        || (c.kind == Kind::World && c.hitbox.is_some())
        || c.projectile.is_some_and(|w| data.weapons[w as usize].vulnerable_to_pd)
}

/// world.ts `onEntityDeleted`: the DeleteEvent queued for an entity just
/// removed. Only the combat stage has a DeleteEvent handler
/// (TargetRemovedSystem); without one TS queues nothing.
pub fn queue_delete_event(w: &mut World, data: &Data, uuid: Uuid, c: &Components) {
    if data.stage.has_combat() && targetable(c, data) {
        w.events.push(Event::Delete { uuid });
    }
}

/// TS `entities.delete(uuid)`: removes the entity (keeping the others'
/// insertion order) and queues its DeleteEvent. Returns the removed
/// components.
pub fn delete_entity(w: &mut World, data: &Data, uuid: Uuid) -> Option<Components> {
    let i = w.index_of(uuid)?;
    if w.entities[i].c.ship.is_some() {
        crate::systems::npc::flush_and_forget_hit_facts(w);
    }
    let e = w.remove_at(i);
    queue_delete_event(w, data, uuid, &e.c);
    Some(e.c)
}

// ------------------------------------------------------------ firing groups

/// firing_group.ts `firingImmune` without the same-govt clause (kind
/// 'blast', or the group half of 'projectile': see projectile_may_strike).
#[inline]
pub(crate) fn firing_immune(weapon_group: Option<Uuid>, victim_group: Uuid, victim_disabled: bool) -> bool {
    !victim_disabled && weapon_group == Some(victim_group)
}

/// firing_group.ts `disabledCancelsImmunity`.
#[inline]
pub(crate) fn disabled_cancels_immunity(victim: Uuid, victim_disabled: bool, source: Option<Uuid>) -> bool {
    victim_disabled && Some(victim) != source
}

/// firing_group.ts `victimFiringGroup`: `group ?? owner ?? uuid`.
#[inline]
pub(crate) fn victim_firing_group(c: &Components, uuid: Uuid) -> Uuid {
    c.firing_group.or(c.owner).unwrap_or(uuid)
}

// ------------------------------------------------------------ providers

/// TS `ProjectileAnimationProvider` (core/animation_plugin.ts): a
/// projectile lacking an AnimationComponent gets its wëap's animation. A
/// shot fired this tick (WeaponsSystem runs after) gets it next tick.
pub fn projectile_animation_provider(w: &mut World, data: &Data) {
    for &i in &w.kinds.shots {
        projectile_animation_at(&mut w.entities[i as usize].c, data);
    }
}

/// ProjectileAnimationProvider on one shot.
#[inline(always)]
pub(crate) fn projectile_animation_at(c: &mut Components, data: &Data) {
    if let (Some(wi), None) = (c.projectile, c.anim_frames) {
        let wd = &data.weapons[wi as usize];
        let Some(frames) = wd.anim_frames else {
            return crate::fault::note(|| format!("unsupported in the combat stage: wëap {} has no animation frames", wd.id));
        };
        c.anim_frames = Some(frames);
        c.anim_template = wd.hull_template;
    }
}

/// TS `HitboxProvider` (`ProvideFromCache`, factory `hullFromAnimation`):
/// an entity with an AnimationComponent, a CollisionVulnerability and a
/// MovementState (a mission ship in hyperspace has none) but no HitboxHull
/// gets the multi-frame hull of its animation's sprite sheet.
/// Ships have theirs from genesis; PD-vulnerable missiles get theirs on
/// their second tick (after ProjectileAnimationProvider).
#[inline(always)]
pub(crate) fn hitbox_at(c: &mut Components) {
    if c.hitbox.is_none() && c.anim_frames.is_some() && c.vulnerable_to.is_some() && c.movement.is_some() {
        let Some(t) = c.anim_template else {
            return crate::fault::note(|| "HitboxProvider: no hull template for an animation (the sprite sheet is not in \
                the bundle's hulls; TS would throw a CacheMissError)".into());
        };
        c.hitbox = Some(Hull::sheet(t));
    }
}

/// TS `ProjectileHurtboxProvider` on one entity: a projectile
/// (ProjectileData, CollisionHitter, ProjectileComponent) without a
/// HurtboxHull gets its wëap animation's multi-frame hull. Runs after
/// MovementSystem, so a shot fired this tick collides this tick (swept from
/// its muzzle).
#[inline(always)]
pub(crate) fn projectile_hurtbox_at(c: &mut Components, data: &Data) {
    if let (Some(wi), Some(_), None) = (c.projectile, c.hit_types, c.hurtbox) {
        let wd = &data.weapons[wi as usize];
        let Some(t) = wd.hull_template else {
            return crate::fault::note(|| format!("ProjectileHurtboxProvider: wëap {} has no hull template", wd.id));
        };
        c.hurtbox = Some(Hull::sheet(t));
    }
}

/// TS `UpdateHitboxHullSystem` and `UpdateHurtboxHullSystem` on one entity:
/// `poseHullFromMovement(hull, movement, animation)` for each hull of an
/// entity with MovementState.
#[inline(always)]
fn update_hulls_at(c: &mut Components) {
    let Some(ms) = c.movement.as_ref() else { return };
    if let Some(h) = c.hitbox.as_mut() {
        pose_hull_from_movement(h, ms, c.anim_frames);
    }
    if let Some(h) = c.hurtbox.as_mut() {
        pose_hull_from_movement(h, ms, c.anim_frames);
    }
}

/// MovementSystem, then for every ship and shot ProjectileHurtboxProvider,
/// UpdateHitboxHullSystem and UpdateHurtboxHullSystem, in ONE pass. Exact:
/// the last three read and write only the visited entity, whose
/// MovementState is final once MovementSystem has visited it (of the
/// systems between them only BeamSystem writes one, of beams, posed by
/// `update_rest_hulls`), and nothing reads a hull before CollisionSystem.
pub fn movement_and_hulls(w: &mut World, data: &Data) {
    let time = w.time;
    for i in 0..w.entities.len() {
        crate::systems::movement::movement_at(w, &time, i);
        let c = &mut w.entities[i].c;
        if c.kind == Kind::Ship || c.kind == Kind::Projectile {
            projectile_hurtbox_at(c, data);
            update_hulls_at(c);
        }
    }
}

/// What `movement_and_hulls` does for the hull of a shot, for those from place `from` on: BeamSystem's, born after it.
pub(crate) fn hulls_of_new_shots(w: &mut World, data: &Data, from: usize) {
    for e in w.entities[from..].iter_mut().filter(|e| e.c.kind == Kind::Projectile) {
        projectile_hurtbox_at(&mut e.c, data);
        update_hulls_at(&mut e.c);
    }
}

/// The hull updates of the entities `movement_and_hulls` leaves out.
pub fn update_rest_hulls(w: &mut World) {
    for &i in w.kinds.rest.iter().chain(&w.kinds.beams) {
        update_hulls_at(&mut w.entities[i as usize].c);
    }
}

// ------------------------------------------------------------ CollisionSystem

#[derive(Default)]
struct CollisionBuffers {
    scratch: CollisionScratch<Uuid>,
    pairs: Vec<crate::collision::find::IndexedPair<Uuid>>,
    /// How many rows the last pass was given: the rows after them are newer.
    seen: usize,
}

thread_local! {
    /// Per-call scratch (reset by every call, so not world state and not
    /// snapshotted). Thread-local so `step` keeps its signature.
    static BUFFERS: RefCell<CollisionBuffers> = RefCell::new(CollisionBuffers::default());
}

/// TS `CollisionSystem`: every collision pair is found first (rows in
/// insertion order, `crate::collision`), then each CollisionEvent is
/// EMITTED NOW, in order: the initiator's, then the receiver's.
///
/// Most pairs come to nothing: a shot overlapping the ship that fired it, a
/// friend's hull, a ship that is not the guided shot's target
/// (`shot_never_strikes`). Those are dropped before the narrow phase.
pub fn collision_system(w: &mut World, data: &Data) {
    let pairs = BUFFERS.with(|b| {
        let b = &mut *b.borrow_mut();
        let cmp = |a: Uuid, b: Uuid| data.uuid_cmp(a, b);
        let CollisionBuffers { scratch, pairs, seen } = b;
        *seen = w.entities.len();
        let delta_s = w.time.delta_s;
        let entities = &w.entities[..];
        sys!(" collision.find", {
            scratch.begin();
            for (i, e) in entities.iter().enumerate() {
                let c = &e.c;
                let has_hit = c.hitbox.is_some() && c.vulnerable_to.is_some();
                let has_hurt = c.hurtbox.is_some() && c.hit_types.is_some();
                if !has_hit && !has_hurt {
                    continue;
                }
                let is_proj = c.projectile.is_some();
                let disp = if has_hit || is_proj {
                    Motion::of(c.movement.as_ref(), c.physics.as_ref()).displacement(delta_s)
                } else {
                    (0.0, 0.0)
                };
                if has_hit {
                    scratch.push_hit(&data.hulls, i as u32, c.hitbox.as_ref().unwrap(), c.vulnerable_to.unwrap(), disp.0, disp.1);
                }
                if has_hurt {
                    // Only a projectile sweeps.
                    let sweep = if is_proj { Some(Vec2::new(disp.0, disp.1)) } else { None };
                    scratch.push_hurt(&data.hulls, i as u32, c.hurtbox.as_ref().unwrap(), c.hit_types.unwrap(), sweep);
                }
            }
            scratch.run_indexed_pairs(&data.hulls, &Rows { entities, data, now: w.time.time }, &cmp, pairs)
        });
        std::mem::take(pairs)
    });
    let any_returning = w.flags.has(Flags::ESCORTS) && w.escort.slots().iter().any(|s| s.returning);
    let any_debris = data.stage.has_encounters() && !data.encounters.asteroids.is_empty()
        && w.world_entity.slots().iter().any(|g| g.debris.is_some());
    let ship_handles_collision = any_returning || any_debris;
    let mut last_beam: Option<(usize, Position)> = None;
    crate::systems::npc::begin_hit_batch();
    sys!(" collision.handlers", for p in &pairs {
        now_collision_indexed(
            w, data, p.initiator, p.init_at as usize, p.receiver, p.recv_at as usize,
            true, p.impact, any_returning, any_debris, ship_handles_collision, &mut last_beam,
        );
        now_collision_indexed(
            w, data, p.receiver, p.recv_at as usize, p.initiator, p.init_at as usize,
            false, None, any_returning, any_debris, ship_handles_collision, &mut last_beam,
        );
    });
    BUFFERS.with(|b| {
        let mut pairs = pairs;
        pairs.clear();
        b.borrow_mut().pairs = pairs;
    });
}

/// Runs `f` on the posed hulls (of `hulls`) CollisionSystem keeps (a cache: what it
/// posed this step is there), from outside its pass. `f` poses through
/// `pose_cached` and keeps no `Posed`.
pub(crate) fn with_pose_cache<R>(hulls: &crate::collision::HullData, f: impl FnOnce(&mut crate::collision::hull::PoseBuf) -> R) -> R {
    BUFFERS.with(|b| {
        let poses = &mut b.borrow_mut().scratch.poses;
        poses.begin_cached_call(hulls);
        f(poses)
    })
}

/// The bytes of this thread's cache of posed hulls (`PoseBuf::bytes`), for whoever measures what a room holds.
#[doc(hidden)]
pub fn pose_cache_bytes() -> usize {
    BUFFERS.with(|b| b.borrow().scratch.poses.bytes())
}

/// The entities as colliders, numbered by their index.
struct Rows<'a> {
    entities: &'a [crate::world::Entity],
    data: &'a Data,
    now: f64,
}

impl Rows<'_> {
    #[inline(always)]
    fn c(&self, at: u32) -> &Components { &self.entities[at as usize].c }
}

impl Colliders<Uuid> for Rows<'_> {
    fn hit_hull(&self, at: u32) -> &Hull { self.c(at).hitbox.as_ref().expect("a hitbox collider") }
    fn hit_id(&self, at: u32) -> Uuid { self.entities[at as usize].uuid }
    fn vulnerable_to(&self, at: u32) -> TypeSet { self.c(at).vulnerable_to.expect("a hitbox collider") }
    fn hurt_hull(&self, at: u32) -> &Hull { self.c(at).hurtbox.as_ref().expect("a hurtbox collider") }
    fn hurt_id(&self, at: u32) -> Uuid { self.entities[at as usize].uuid }
    fn skip(&self, hurt_at: u32, hit_at: u32) -> bool {
        shot_never_strikes(self.data, self.now, self.c(hurt_at), self.hit_id(hit_at), self.c(hit_at))
    }
    #[inline]
    fn both_ways(&self, hurt_at: u32, hit_at: u32) -> bool {
        self.c(hurt_at).hitbox.is_some() && self.c(hit_at).hurtbox.is_some()
    }
    #[inline]
    fn order_key(&self, id: Uuid) -> Option<u64> { self.data.uuid_key(id) }
}

/// Whether a collision of shot or beam `c` with `other` is certain to do
/// nothing: `projectile_may_strike` / `beam_collision_system` refuses it on
/// grounds no collision handler of this step can change (its clauses below
/// read only the shot's firing group, govt, source, target and age and the
/// ship's identity and whether it is disabled), and `other` is a ship, so
/// its own CollisionEvent has no handler either.
#[inline]
fn shot_never_strikes(data: &Data, now: f64, c: &Components, other_uuid: Uuid, other: &Components) -> bool {
    if other.kind != Kind::Ship || other.hurtbox.is_some() {
        return false;
    }
    // firingImmune: nothing in a hit's handlers disables a ship or changes
    // a firing group.
    let immune = || firing_immune(c.firing_group.or(c.owner), victim_firing_group(other, other_uuid),
        disabled_cancels_immunity(other_uuid, other.disabled.is_some(), c.source));
    let Some(weapon) = c.projectile else {
        // beams.rs `beam_collision_system`'s first test.
        return c.kind == Kind::Beam && immune();
    };
    if (c.firing_group_govt.is_some() && c.firing_group_govt == other.govt) || immune() {
        return true;
    }
    let wd = &data.weapons[weapon as usize];
    (!wd.prox_hit_all && c.target.flatten() != Some(other_uuid))
        || wd.prox_safety * 1000.0 + c.create_time.unwrap_or(now) > now
}

/// Resolves a live entity's index in O(1) using a hint `at` from the same step
/// (before end-of-step compaction, existing indices never move and deleted
/// slots become `Kind::Removed` tombstones), falling back to `w.index_of`.
#[inline(always)]
fn resolve_live(w: &World, uuid: Uuid, hint: usize) -> Option<usize> {
    if let Some(e) = w.entities.get(hint) {
        if e.uuid == uuid {
            return if e.c.kind != Kind::Removed { Some(hint) } else { None };
        }
    }
    w.index_of(uuid)
}

/// EmitNow CollisionEvent at `target` (a uuid string: resolved once; a gone
/// target runs no handler). Handlers in system order:
/// ProjectileCollisionSystem, BeamCollisionSystem (combat2), BlastCollisionSystem. A detonating shot is
/// deleted by the first; TS would still hand the deleted entity to the
/// second, which requires a BlastComponent no shot has, so re-resolving it
/// there (and finding nothing) is the same.
pub fn now_collision(w: &mut World, data: &Data, target: Uuid, ev: Collision) {
    let any_returning = w.flags.has(Flags::ESCORTS);
    let any_debris = data.stage.has_encounters() && !data.encounters.asteroids.is_empty();
    let Some(ti) = w.index_of(target) else { return };
    let oi = w.index_of(ev.other);
    let mut last_beam = None;
    now_collision_dispatch(w, data, target, ti, ev.other, oi, ev.initiator, ev.impact, any_returning, any_debris, &mut last_beam);
}

#[allow(clippy::too_many_arguments)]
#[inline(always)]
fn now_collision_indexed(
    w: &mut World, data: &Data,
    target: Uuid, target_at: usize,
    other: Uuid, other_at: usize,
    initiator: bool, impact: Option<Vec2>,
    any_returning: bool, any_debris: bool, ship_handles_collision: bool,
    last_beam: &mut Option<(usize, Position)>,
) {
    let Some(ti) = resolve_live(w, target, target_at) else { return };
    let kind = w.entities[ti].c.kind;
    if kind == Kind::Ship && !ship_handles_collision {
        return;
    }
    let oi = resolve_live(w, other, other_at);
    now_collision_dispatch(w, data, target, ti, other, oi, initiator, impact, any_returning, any_debris, last_beam);
}

#[allow(clippy::too_many_arguments)]
fn now_collision_dispatch(
    w: &mut World, data: &Data,
    target: Uuid, ti: usize,
    other: Uuid, oi: Option<usize>,
    initiator: bool, impact: Option<Vec2>,
    any_returning: bool, any_debris: bool,
    last_beam: &mut Option<(usize, Position)>,
) {
    // Each collision handler acts on a single entity kind (checked by World::insert):
    // Projectile -> ProjectileCollisionSystem, Beam -> BeamCollisionSystem,
    // Blast -> BlastCollisionSystem, Ship -> CollectableEscortAI + ScoopSystem.
    match w.entities[ti].c.kind {
        Kind::Projectile => if let Some(oi) = oi {
            projectile_collision_system_at(w, data, target, ti, other, oi, initiator, impact);
        },
        Kind::Beam => if data.stage.has_combat2() {
            if let Some(oi) = oi {
                crate::systems::beams::beam_collision_system_at(w, data, target, ti, other, oi, last_beam);
            }
        },
        Kind::Blast => if let Some(oi) = oi {
            blast_collision_system_at(w, data, target, ti, other, oi);
        },
        Kind::Ship => {
            if any_returning && w.entities[ti].c.escort.is_some() {
                crate::systems::bays::collectable_escort_ai(w, data, target, other); // escorts-track hook
            }
            if any_debris && w.entities[ti].c.kind == Kind::Ship {
                crate::systems::asteroids::scoop_system(w, data, target, Collision { other, initiator, impact });
            }
        }
        Kind::World | Kind::Removed => {}
    }
}

// ------------------------------------------------------------ projectile hits

/// projectile_plugin.ts `ShotContext`, the fields the slice reads.
#[derive(Clone, Copy, Debug)]
struct Shot {
    uuid: Uuid,
    weapon: u16,
    owner: Option<Uuid>,
    firing_group: Option<Uuid>,
    /// FiringGroup.govt (ai stage: the firer's GovtComponent).
    firing_group_govt: Option<u16>,
    target: Option<Uuid>,
    source: Option<Uuid>,
    create_time: f64,
}

impl Shot {
    fn of(uuid: Uuid, c: &Components, weapon: u16, create_time: f64) -> Shot {
        Shot { uuid, weapon, owner: c.owner, firing_group: c.firing_group,
            firing_group_govt: c.firing_group_govt, target: c.target.flatten(), source: c.source, create_time }
    }
}

/// projectile_plugin.ts `decayDamage`.
pub fn decay_damage(damage: Damage, decay: f64, elapsed_ms: f64) -> Damage {
    if !(decay > 0.0) {
        return damage;
    }
    let elapsed_frames = m::js_max(0.0, elapsed_ms) * 30.0 / 1000.0;
    let lost = (elapsed_frames / decay).floor();
    if lost <= 0.0 {
        return damage;
    }
    Damage {
        shield: m::js_max(0.0, damage.shield - lost),
        armor: m::js_max(0.0, damage.armor - lost),
        ..damage
    }
}

/// projectile_plugin.ts `projectileMayStrike` (`other` at index `other_i`).
fn projectile_may_strike(w: &World, data: &Data, shot: &Shot, other_uuid: Uuid, other_i: usize) -> bool {
    let other = &w.entities[other_i].c;
    let victim_group = victim_firing_group(other, other_uuid);
    if firing_immune(shot.firing_group.or(shot.owner), victim_group,
        disabled_cancels_immunity(other_uuid, other.disabled.is_some(), shot.source)) {
        return false;
    }
    // The same-govt clause (kind 'projectile': SAME_GOVT_FIRING_IMMUNITY);
    // a disabled victim keeps it. Only the ai stage has GovtComponents.
    if shot.firing_group_govt.is_some() && shot.firing_group_govt == other.govt {
        return false;
    }
    if crate::systems::player::passes_through(w, shot.firing_group.or(shot.owner), shot.source, other, other_uuid) { // player-track hook
        return false;
    }
    let wd = &data.weapons[shot.weapon as usize];
    if wd.prox_safety * 1000.0 + shot.create_time > w.time.time {
        return false;
    }
    let target_only = !wd.prox_hit_all || (wd.guidance != crate::data::GuidanceKind::PointDefense
        && crate::systems::ai2::stellar::fired_by_stellar(w, data, shot.owner));
    if target_only && Some(other_uuid) != shot.target {
        // The asteroid exception: a rock in the way is struck, unless the
        // seeker passes over asteroids (Seeker 0x0001; encounters stage).
        if !data.stage.has_encounters() || data.pass_over_asteroids[shot.weapon as usize]
            || crate::systems::asteroids::asteroid_of(w, other).is_none() {
            return false;
        }
    }
    // The point defense rule (combat2 stage).
    if wd.guidance == crate::data::GuidanceKind::PointDefense {
        return crate::systems::point_defense::pd_may_damage_at(w, data, shot.uuid, shot.owner,
            shot.source, other_uuid, other);
    }
    true
}

/// projectile_plugin.ts `strikeDamage`: EmitNow DamagedEvent at `other`.
fn strike_damage_at(w: &mut World, data: &Data, shot: &Shot, shot_i: usize, other: Uuid, other_i: usize) {
    let wd = &data.weapons[shot.weapon as usize];
    let armor_floor = crate::systems::player::plunder::plunder_armor_floor(w, data, shot.source, other); // player-track hook
    let damage = decay_damage(wd.damage, wd.decay, w.time.time - shot.create_time);
    now_damaged_at(w, data, other, other_i, Some(shot_i), Damaged { damage, damager: shot.uuid, non_lethal: false,
        scale: 1.0, beam: false, armor_floor }); // player-track hook
}

/// projectile_plugin.ts `detonate`: fireSubs (crate::systems::weapons::fire_subs),
/// delete the shot, then EmitNow ProjectileCollisionEvent at the shot's
/// Entity object, whose only handler, ProjectileExplodeSystem (args
/// ProjectileData, MovementState: the deleted shot has both), queues the
/// ProjectileExplodeEvent `{otherUuid, position, projectileData}` at it.
fn detonate(w: &mut World, data: &Data, shot: &Shot, other: Uuid, end: crate::systems::weapons::ShotEnd) {
    crate::systems::weapons::fire_subs(w, data, shot.weapon, shot.uuid, end, None);
    let c = delete_entity(w, data, shot.uuid).expect("detonate: the shot exists");
    debug_assert!(c.movement.is_some());
    crate::outbox::emit(w, Event::ProjectileExplode { shot_uuid: shot.uuid, shot: c, other });
}

/// TS `ProjectileCollisionSystem` (CollisionEvent handler; requires
/// ProjectileDataComponent on the target).
#[allow(clippy::too_many_arguments)]
fn projectile_collision_system_at(
    w: &mut World, data: &Data, uuid: Uuid, i: usize,
    other: Uuid, oi: usize, initiator: bool, impact: Option<Vec2>,
) {
    let e = &w.entities[i];
    let Some(weapon) = e.c.projectile else { return };
    let shot = Shot::of(uuid, &e.c, weapon, e.c.create_time.unwrap_or(w.time.time));
    if data.weapons[weapon as usize].guidance == crate::data::GuidanceKind::PointDefense
        && w.entities[oi].c.ship.is_some() {
        crate::systems::npc::flush_hits(w); // pd_may_damage_at asks who fights whom
    }
    if !projectile_may_strike(w, data, &shot, other, oi) {
        return;
    }
    if initiator {
        if let Some(impact) = impact {
            // A swept hit: the shot goes back to where it touched (a new
            // Position: wraps).
            if let Some(ms) = w.entities[i].c.movement.as_mut() {
                ms.position = Position::new(impact.x, impact.y);
            }
        }
    }
    strike_damage_at(w, data, &shot, i, other, oi);
    if !initiator {
        return;
    }
    detonate(w, data, &shot, other, crate::systems::weapons::ShotEnd::DirectHit);
}

/// projectile_plugin.ts `PROX_FUSE_TARGET_RADIUS_FACTOR_FITTED` (2 / 3).
const PROX_FUSE_TARGET_RADIUS_FACTOR_FITTED: f64 = 2.0 / 3.0;

/// Something a fuse may meet: its index (stable within a step) and what the
/// first tests read of it.
#[derive(Clone, Copy)]
struct ProxCandidate {
    at: u32,
    x: f64,
    y: f64,
    /// The hull's part of `proximityFuseReach`.
    hull_reach: f64,
    vuln: TypeSet,
}

impl ProxCandidate {
    /// The ProximityFuseCandidates row of the entity at `at`, if it is one.
    #[inline(always)]
    fn of(w: &World, data: &Data, at: usize) -> Option<ProxCandidate> {
        let c = &w.entities[at].c;
        let (ms, hull, vuln) = (c.movement.as_ref()?, c.hitbox.as_ref()?, c.vulnerable_to?);
        Some(ProxCandidate { at: at as u32, x: ms.position.x(), y: ms.position.y(),
            hull_reach: PROX_FUSE_TARGET_RADIUS_FACTOR_FITTED * hull.radius(&data.hulls), vuln })
    }
}

/// The asteroids by themselves (TS `SplitProximityIndex.asteroids`), plus
/// direct-mapped target cache and incremental post-collision candidate list.
/// Per-call scratch: not world state.
struct ProxRocks {
    built: bool,
    rocks: Vec<ProxCandidate>,
    near: crate::near_index::NearIndex,
    /// Direct-mapped cache of `ProxCandidate::of(w, data, index_of(t))` keyed
    /// by `(uuid_key, gen)`; invalidated in O(1) by bumping `target_gen`.
    target_gen: u32,
    targets: [(u64, u32, Option<ProxCandidate>); 256],
    /// Entities inserted since `CollisionBuffers::seen` that qualify as
    /// `ProxCandidate` (usually empty unless an asteroid fragmented).
    new_candidates: Vec<ProxCandidate>,
    new_seen: usize,
}

impl Default for ProxRocks {
    fn default() -> Self {
        ProxRocks {
            built: false,
            rocks: Vec::new(),
            near: crate::near_index::NearIndex::default(),
            target_gen: 0,
            targets: [(0, 0, None); 256],
            new_candidates: Vec::new(),
            new_seen: 0,
        }
    }
}

impl ProxRocks {
    #[inline(always)]
    fn bump_target_gen(&mut self) {
        self.target_gen = self.target_gen.wrapping_add(1);
        if self.target_gen == 0 {
            self.targets.fill((0, 0, None));
            self.target_gen = 1;
        }
    }

    #[inline(always)]
    fn lookup_target(&mut self, w: &World, data: &Data, t: Uuid) -> Option<ProxCandidate> {
        let key = t.key();
        let slot = (key.wrapping_mul(0x9e37_79b9_7f4a_7c15) >> 56) as usize;
        let entry = &mut self.targets[slot];
        if entry.1 == self.target_gen && entry.0 == key {
            return entry.2;
        }
        let cand = w.index_of(t).and_then(|at| ProxCandidate::of(w, data, at));
        *entry = (key, self.target_gen, cand);
        cand
    }

    #[inline(always)]
    fn sync_new_candidates(&mut self, w: &World, data: &Data) {
        let n = w.entities.len();
        if self.new_seen < n {
            for at in self.new_seen..n {
                if let Some(c) = ProxCandidate::of(w, data, at) {
                    self.new_candidates.push(c);
                }
            }
            self.new_seen = n;
        }
    }

    fn build(&mut self, w: &World, data: &Data) {
        self.built = true;
        self.rocks.clear();
        self.near.clear();
        // The longest fuse that may ask: of the shots in the room, not of every wëap in the data, where a single long one would put each
        // rock near each shot. The shots still to be asked are all on the list: one made while the system runs is not asked in this
        // tick, and one that is gone (without a `projectile`) never again. This holds as well when the rocks are looked up anew.
        let max_prox = w.kinds.prox_shots.iter()
            .filter_map(|&s| w.entities[s as usize].c.projectile)
            .map(|wi| &data.weapons[wi as usize])
            .filter(|wd| !wd.prox_hit_all)
            .fold(0.0, |max, wd| if wd.prox_radius > max { wd.prox_radius } else { max });
        for &at in &w.kinds.rest {
            if crate::systems::asteroids::asteroid_of(w, &w.entities[at as usize].c).is_none() {
                continue;
            }
            let Some(rock) = ProxCandidate::of(w, data, at as usize) else { continue };
            self.near.insert(rock.x, rock.y, max_prox + rock.hull_reach);
            self.rocks.push(rock);
        }
    }
}

/// The check build (feature `near_check`, ts_harness/near_check.mjs): the rocks that `NearIndex` finds for a fuse and that pass the
/// exact test are those of a plain walk over all rocks of the room, as they are at this moment.
#[cfg(feature = "near_check")]
pub mod near_check {
    use super::*;
    // No game is to run on that build.
    const _: () = assert!(option_env!("NOVA_NEAR_CHECK").is_some(), "near_check is for ts_harness/near_check.mjs, which sets NOVA_NEAR_CHECK");
    thread_local! {
        /// Questions, rocks in the plain walks, rocks shown by the index, rocks in reach, questions with a difference. Then what the
        /// room had for it (of a straight run; after a `restore` the last two are not to be used): rocks in reach over the edge of the
        /// world, rocks broken by a fuse, their fragments, questions in a tick after a rock broke in it, ticks with fuses of two or more
        /// lengths in the air, ticks in which the longest of them is longer than in the tick before, or shorter, shots that flew over the edge.
        pub static COUNTS: std::cell::Cell<[u64; 13]> = const { std::cell::Cell::new([0; 13]) };
        /// The longest fuse of the tick before, whether a rock broke in this one, and where the shots were.
        static BEFORE: RefCell<(f64, bool, Vec<(Uuid, f64, f64)>)> = const { RefCell::new((0.0, false, Vec::new())) };
    }

    fn count(k: usize, more: usize) {
        COUNTS.with(|n| {
            let mut all = n.get();
            all[k] += more as u64;
            n.set(all);
        });
    }

    /// Before any shot of this tick is asked.
    pub(super) fn tick(w: &World, data: &Data) {
        let shots: Vec<(Uuid, f64, f64, f64)> = w.entities.iter().filter_map(|e| {
            let (wd, ms) = (&data.weapons[e.c.projectile? as usize], e.c.movement.as_ref()?);
            (!wd.prox_hit_all && wd.prox_radius > 0.0).then(|| (e.uuid, ms.position.x(), ms.position.y(), wd.prox_radius))
        }).collect();
        let longest = shots.iter().fold(0.0, |max: f64, s| max.max(s.3));
        BEFORE.with(|b| {
            let mut b = b.borrow_mut();
            count(9, shots.iter().any(|s| s.3 != longest) as usize);
            count(10, (b.0 > 0.0 && longest > b.0) as usize);
            count(11, (longest > 0.0 && longest < b.0) as usize);
            count(12, shots.iter().filter(|s| b.2.iter().any(|p| p.0 == s.0 && ((p.1 - s.1).abs() > 10000.0 || (p.2 - s.2).abs() > 10000.0))).count());
            *b = (longest, false, shots.iter().map(|s| (s.0, s.1, s.2)).collect());
        });
    }

    /// A fuse broke a rock; `from`: how many entities there were before.
    pub(super) fn broke(w: &World, from: usize) {
        count(6, 1);
        count(7, w.entities[from..].iter().filter(|e| crate::systems::asteroids::asteroid_of(w, &e.c).is_some()).count());
        BEFORE.with(|b| b.borrow_mut().1 = true);
    }

    pub(super) fn ask(w: &World, data: &Data, rocks: &ProxRocks, fuse: &Fuse) {
        let reached = |c: &ProxCandidate| {
            let (dx, dy) = (wrap_nearest_delta(c.x - fuse.x), wrap_nearest_delta(c.y - fuse.y));
            let reach = fuse.prox_radius + c.hull_reach;
            !(dx * dx + dy * dy > reach * reach) && w.entities[c.at as usize].c.kind != Kind::Removed
        };
        let (mut shown, mut found) = (0, Vec::new());
        rocks.near.near(fuse.x, fuse.y, |k| {
            shown += 1;
            if reached(&rocks.rocks[k]) {
                found.push(rocks.rocks[k].at);
            }
        });
        // (Not by `kinds`, so that a rock missing there would show too.)
        let all: Vec<ProxCandidate> = (0..w.entities.len())
            .filter(|&at| crate::systems::asteroids::asteroid_of(w, &w.entities[at].c).is_some())
            .filter_map(|at| ProxCandidate::of(w, data, at)).collect();
        let plain: Vec<u32> = all.iter().filter(|c| reached(c)).map(|c| c.at).collect();
        found.sort_unstable();
        let over = all.iter().filter(|c| reached(c) && ((c.x - fuse.x).abs() > 10000.0 || (c.y - fuse.y).abs() > 10000.0)).count();
        let after = BEFORE.with(|b| b.borrow().1);
        for (k, more) in [1, all.len(), shown, plain.len(), (found != plain) as usize, over].into_iter().enumerate() {
            count(k, more);
        }
        count(8, after as usize);
    }
}

thread_local! {
    static PROX: RefCell<ProxRocks> = RefCell::new(ProxRocks::default());
}

/// The shot a fuse belongs to, and TS `fuseBest`: the one deepest inside its
/// reach so far.
struct Fuse<'a> {
    w: &'a World,
    data: &'a Data,
    /// The shot's index, wëap and CreateTime (`shot` reads the rest once
    /// something is in reach: for most, nothing is).
    at: usize,
    weapon: u16,
    create_time: f64,
    prox_radius: f64,
    hit_types: TypeSet,
    x: f64,
    y: f64,
    best: Option<(Uuid, f64)>,
}

impl Fuse<'_> {
    fn shot(&self) -> Shot {
        let e = &self.w.entities[self.at];
        Shot::of(e.uuid, &e.c, self.weapon, self.create_time)
    }

    /// TS `fuseConsiders`: makes the candidate the fuse's choice if it is in
    /// reach, may be struck, and beats the choice so far.
    #[inline(always)]
    fn considers(&mut self, c: &ProxCandidate) {
        let dx = wrap_nearest_delta(c.x - self.x);
        let dy = wrap_nearest_delta(c.y - self.y);
        let distance_squared = dx * dx + dy * dy;
        let reach = self.prox_radius + c.hull_reach;
        if distance_squared > reach * reach || !self.hit_types.hits(c.vuln) {
            return;
        }
        // (Gone since the index was built: an earlier shot of this tick's.)
        let e = &self.w.entities[c.at as usize];
        let other = e.uuid;
        if e.c.kind == Kind::Removed || c.at as usize == self.at {
            return;
        }
        let margin = m::sqrt(distance_squared) - reach;
        if let Some((bu, bm)) = self.best {
            if margin > bm || (margin == bm && self.data.uuid_cmp(other, bu) == std::cmp::Ordering::Greater) {
                return;
            }
        }
        if projectile_may_strike(self.w, self.data, &self.shot(), other, c.at as usize) {
            self.best = Some((other, margin));
        }
    }

    #[inline(always)]
    fn considers_at(&mut self, at: usize, other: Uuid, distance_squared: f64, hull_reach: f64, vuln: TypeSet) {
        let reach = self.prox_radius + hull_reach;
        if distance_squared > reach * reach || !self.hit_types.hits(vuln) || at == self.at {
            return;
        }
        let margin = m::sqrt(distance_squared) - reach;
        if let Some((bu, bm)) = self.best {
            if margin > bm || (margin == bm && self.data.uuid_cmp(other, bu) == std::cmp::Ordering::Greater) {
                return;
            }
        }
        if projectile_may_strike(self.w, self.data, &self.shot(), other, at) {
            self.best = Some((other, margin));
        }
    }

    /// `considers` for every ProximityFuseCandidate near the shot. Nothing has
    /// moved since CollisionSystem posed the hitboxes of this step (damage only
    /// changes velocities), so its broad phase knows where they are; what came
    /// into the world since (a rock's fragments) is in `new_candidates`.
    fn considers_colliders(&mut self, scratch: &CollisionScratch<Uuid>, new_candidates: &[ProxCandidate]) {
        let (w, x, y, reach) = (self.w, self.x, self.y, self.prox_radius);
        let hit_mask = self.hit_types.mask();
        let pd = self.hit_types.has_point_defense();
        // The distance first, by the pass's own keys: most of a box's
        // hulls are out of reach, and their rows need not be read.
        // (Written so that a NaN is asked, as `considers` would.)
        let mut near = |at: u32, hx: f64, hy: f64, radius: f64| {
            let (dx, dy) = (wrap_nearest_delta(hx - x), wrap_nearest_delta(hy - y));
            let dist_sq = dx * dx + dy * dy;
            let hull_reach = PROX_FUSE_TARGET_RADIUS_FACTOR_FITTED * radius;
            let far = reach + hull_reach + 1e-6;
            if !(dist_sq > far * far) {
                let e = &w.entities[at as usize];
                let (Some(ms), Some(vuln)) = (e.c.movement.as_ref(), e.c.vulnerable_to) else { return };
                if e.c.hitbox.is_none() {
                    return;
                }
                if ms.position.x().to_bits() == hx.to_bits() && ms.position.y().to_bits() == hy.to_bits() {
                    self.considers_at(at as usize, e.uuid, dist_sq, hull_reach, vuln);
                } else {
                    self.considers(&ProxCandidate {
                        at,
                        x: ms.position.x(),
                        y: ms.position.y(),
                        hull_reach,
                        vuln,
                    });
                }
            }
        };
        scratch.hits_near(x, y, reach, hit_mask, pd, &mut near);
        for c in new_candidates {
            self.considers(c);
        }
    }
}

/// TS `ProjectileProximityFuseSystem` (with `spatialBroadphase.enabled`,
/// its production path).
///
/// Shots: ProxFusedShots = [ProxFuseComponent (wëap proxRadius > 0),
/// ProjectileData, MovementState, CollisionHitter, CreateTime, UUID, ...] in
/// insertion order as the system starts (a shot fired this tick has no
/// CreateTime yet and is not visited). Candidates: ProximityFuseCandidates =
/// [UUID, MovementState, HitboxHull, CollisionVulnerability].
///
/// - A shot that is not `proxHitAll` can only go off at its own target or,
///   unless its seeker passes over them, at a rock (projectileMayStrike), so it
///   asks for nothing else. That is every homing missile: hundreds.
/// - Any other asks for what is "solid" near it, and a point defense round
///   also for what point defense alone hits (vulnerableTo exactly
///   {pointDefense}).
///
/// Nothing moves while the system runs, so positions captured when the rocks
/// are looked up are the live ones. Only a rock breaking up adds candidates:
/// then they are looked up again.
pub fn projectile_proximity_fuse_system(w: &mut World, data: &Data) {
    if w.kinds.prox_shots.is_empty() {
        return;
    }
    PROX.with(|p| {
        BUFFERS.with(|b| {
            let cb = &*b.borrow();
            projectile_proximity_fuse(w, data, &mut p.borrow_mut(), &cb.scratch, cb.seen);
        });
    });
}

fn projectile_proximity_fuse(w: &mut World, data: &Data, rocks: &mut ProxRocks,
    scratch: &CollisionScratch<Uuid>, seen: usize) {
    let now = w.time.time;
    rocks.built = false;
    rocks.bump_target_gen();
    rocks.new_candidates.clear();
    rocks.new_seen = seen;
    let has_rocks = data.stage.has_encounters() && !data.encounters.asteroids.is_empty();
    #[cfg(feature = "near_check")]
    near_check::tick(w, data);
    // (Submunitions fired below are appended, without a CreateTime. A shot
    // gone since the start is a tombstone, without components.)
    for s in 0..w.kinds.prox_shots.len() {
        let i = w.kinds.prox_shots[s] as usize;
        let Some(wi) = w.entities[i].c.projectile else { continue };
        let wd = &data.weapons[wi as usize];
        if wd.guidance == crate::data::GuidanceKind::PointDefense {
            crate::systems::npc::flush_hits(w); // pd_may_damage_at asks who fights whom
        }
        let c = &w.entities[i].c;
        debug_assert!(wd.prox_radius > 0.0);
        let (Some(ms), Some(hit_types), Some(create_time)) = (c.movement.as_ref(), c.hit_types, c.create_time) else {
            continue;
        };
        if wd.prox_safety * 1000.0 + create_time > now {
            continue;
        }
        let mut fuse = Fuse { w, data, at: i, weapon: wi, create_time, prox_radius: wd.prox_radius,
            hit_types, x: ms.position.x(), y: ms.position.y(), best: None };
        if !wd.prox_hit_all {
            if let Some(t) = c.target.flatten() {
                if let Some(cand) = rocks.lookup_target(w, data, t) {
                    fuse.considers(&cand);
                }
            }
            if has_rocks && !data.pass_over_asteroids[wi as usize] {
                if !rocks.built {
                    rocks.build(w, data);
                }
                if !rocks.rocks.is_empty() {
                    // (A rock that is the target was asked already: asking again
                    // changes nothing.)
                    #[cfg(feature = "near_check")]
                    near_check::ask(w, data, rocks, &fuse);
                    rocks.near.near(fuse.x, fuse.y, |k| fuse.considers(&rocks.rocks[k]));
                }
            }
        } else {
            rocks.sync_new_candidates(w, data);
            fuse.considers_colliders(scratch, &rocks.new_candidates);
        }
        let Some((best, _)) = fuse.best else { continue };
        let shot = fuse.shot();
        // Existing entities' positions, hitboxes, and vulnerabilities do not
        // change during proximity detonation (deleted entities become tombstones,
        // which `considers` checks via `e.c.kind == Kind::Removed`), so cached
        // `ProxCandidate` entries stay valid without bumping `target_gen`.
        let best_i = w.index_of(best);
        let was_rock = has_rocks && best_i.is_some_and(|bi|
            crate::systems::asteroids::asteroid_of(w, &w.entities[bi].c).is_some());
        #[cfg(feature = "near_check")]
        let from = w.entities.len();
        if let Some(bi) = best_i {
            strike_damage_at(w, data, &shot, i, best, bi);
        }
        detonate(w, data, &shot, best, crate::systems::weapons::ShotEnd::Proximity);
        if was_rock && w.index_of(best).is_none() {
            // The rock broke up: its fragments are candidates from here on.
            rocks.built = false;
            #[cfg(feature = "near_check")]
            near_check::broke(w, from);
        }
    }
}

/// TS `ProjectileBlastSystem` (ProjectileExplodeEvent handler; requires the
/// shot's ProjectileBlastHull, i.e. a truthy wëap blastRadius, plus
/// CollisionHitter and MovementState): spawns the blast.
fn projectile_blast_system(w: &mut World, data: &Data, shot: &Components, other: Option<Uuid>) {
    let wd = &data.weapons[shot.projectile.expect("a projectile") as usize];
    if !(wd.blast_radius != 0.0 && !wd.blast_radius.is_nan()) {
        return;
    }
    let (Some(hit_types), Some(ms)) = (shot.hit_types, shot.movement) else { return };
    let create_time = shot.create_time.unwrap_or(w.time.time);
    let damage = decay_damage(wd.damage, wd.decay, w.time.time - create_time);
    let mut b = Components::new(Kind::Blast);
    // The shot's ProjectileBlastHull (a centered circle, never posed).
    b.hurtbox = Some(Hull::circle(wd.blast_radius));
    b.hit_types = Some(hit_types);
    b.movement = Some(rest_at(ms.position));
    // blastFriendlyFire('firerFlagSparesFlock', blastHurtsFiringShip,
    // firingGroup ?? (owner && {group: owner}), source).
    let group = shot.firing_group.or(shot.owner);
    if !wd.blast_hurts_firing_ship {
        b.firing_group = group;
        // The shot's own FiringGroup object (govt included, ai stage); the
        // owner fallback has no govt.
        if shot.firing_group.is_some() {
            b.firing_group_govt = shot.firing_group_govt;
        }
    }
    b.source = shot.source;
    let id = w.mint(IdKind::Blast);
    let bi = w.insert(id, b);
    w.group_or_insert::<crate::groups::ProjectileExtra>(bi).blast = Some(Blast { damage, ignore: other,
        done: None, ship_explosion_mass: None,
        origin: BlastOrigin::Weapon(shot.projectile.expect("a projectile")) });
}

/// The MovementState a blast is spawned with: `{position, accelerating: 0,
/// rotation: new Angle(0), turning: 0, turnBack: false, velocity: (0, 0)}`.
fn rest_at(position: Position) -> MovementState {
    MovementState::new(
        position,
        Vec2::new(0.0, 0.0),
        Angle::new(0.0),
        0.0,
        false,
        0.0,
        TurnTo::Absent,
        None,
        None,
    )
}

// ------------------------------------------------------------ blasts

/// ship_explosion.ts `shipExplosionReach`.
pub(crate) fn ship_explosion_reach(mass: f64) -> f64 {
    let tons = if mass > 0.0 { mass } else { 0.0 };
    2.0 * (25.5 + tons * 0.037)
}

/// ship_explosion.ts `shipExplosionDamage`.
pub fn ship_explosion_damage(mass: f64) -> Damage {
    let tons = if mass > 0.0 { mass } else { 0.0 };
    let big = tons >= 100.0;
    let damage = if big { 25.5 + tons * 0.037 } else { 0.0 };
    Damage { shield: damage, armor: damage, ionization: 0.0, ionization_color: f64::from(0xffffff), pass_through_shield: 0.0,
        knockback: if big { 737.0 } else { 0.0 }, disable_only: false }
}

/// TS `BlastCollisionSystem` (CollisionEvent handler; requires a
/// BlastComponent on the target).
fn blast_collision_system_at(w: &mut World, data: &Data, uuid: Uuid, i: usize, other: Uuid, oi: usize) {
    let c = &w.entities[i].c;
    let Some(blast) = w.group::<crate::groups::ProjectileExtra>(c).and_then(|x| x.blast) else { return };
    if blast.ignore == Some(other) {
        return;
    }
    let o = &w.entities[oi].c;
    if let (Some(mass), Some(ms)) = (blast.ship_explosion_mass, c.movement.as_ref()) {
        let Some(at) = o.movement.as_ref().map(|m| m.position) else { return };
        let dx = wrap_nearest_delta(at.x() - ms.position.x());
        let dy = wrap_nearest_delta(at.y() - ms.position.y());
        if !(m::js_max(dx.abs(), dy.abs()) <= ship_explosion_reach(mass)) {
            return;
        }
    }
    // firerHit: FiringGroup.hurtsFirer is never set ('firerFlagSparesFlock').
    if firing_immune(c.firing_group, victim_firing_group(o, other),
        disabled_cancels_immunity(other, o.disabled.is_some(), c.source)) {
        return;
    }
    let armor_floor = crate::systems::player::plunder::plunder_armor_floor(w, data, c.source, other); // player-track hook
    now_damaged_at(w, data, other, oi, Some(i), Damaged { damage: blast.damage, damager: uuid,
        non_lethal: blast.ship_explosion_mass.is_some(), scale: 1.0, beam: false, armor_floor }); // player-track hook
}

/// TS `BlastEndSystem` (args Entities, UUID, ProvideArg(BlastDone),
/// BlastComponent): a blast is deleted on its second visit, so it lives
/// through exactly one CollisionSystem.
pub fn blast_end_system(w: &mut World, data: &Data) {
    // Indices are stable within a step (a deletion leaves a tombstone), and
    // nothing here inserts, so one pass visits exactly the blasts present
    // as the system starts, in insertion order.
    for r in 0..w.kinds.rest.len() {
        let k = w.kinds.rest[r] as usize;
        let uuid = w.entities[k].uuid;
        let Some(b) = w.group_mut::<crate::groups::ProjectileExtra>(k).and_then(|x| x.blast.as_mut()) else { continue };
        // ProvideArg: {done: false} when absent.
        let done = *b.done.get_or_insert(false);
        b.done = Some(true);
        if done {
            delete_entity(w, data, uuid);
        }
    }
}

/// TS `ShipExplosionBlastSystem` (DeathEvent handler; ShipData,
/// MovementState): a blast of shipExplosionDamage(mass) with the square
/// hurtbox of half-side shipExplosionReach(mass) (makeShipExplosionHull,
/// `Hull::square`). Under SHIP_EXPLOSION_DAMAGE_MIN_MASS (100 t) its damage
/// and knockback are 0, but its hits still land (DamageSystem lights a
/// ShieldFlash on a zero hit, combat2 stage).
fn ship_explosion_blast_system(w: &mut World, data: &Data, uuid: Uuid) {
    let Some(e) = w.get(uuid) else { return };
    let (Some(ship), Some(ms)) = (e.c.ship, e.c.movement) else { return };
    let mass = data.ship_mass[ship as usize];
    let damage = ship_explosion_damage(mass);
    let mut b = Components::new(Kind::Blast);
    b.hurtbox = Some(Hull::square(ship_explosion_reach(mass)));
    b.hit_types = Some(TypeSet::NORMAL.union(TypeSet::POINT_DEFENSE));
    b.movement = Some(rest_at(ms.position));
    let id = w.mint(IdKind::ShipExplosion);
    let bi = w.insert(id, b);
    w.group_or_insert::<crate::groups::ProjectileExtra>(bi).blast = Some(Blast { damage, ignore: Some(uuid),
        done: None, ship_explosion_mass: Some(mass), origin: BlastOrigin::Ship(ship) });
}

// ------------------------------------------------------------ damage

/// EmitNow DamagedEvent at `target` (resolved index `ti`, damager index `di`).
/// Handlers in system order: DamageSystem, KnockbackSystem, DamageAttribution,
/// CloakDecloakOnHit, AggressionDamage, NpcAggression, AsteroidDamage,
/// ReinforcementCall.
pub fn now_damaged_at(w: &mut World, data: &Data, target: Uuid, ti: usize, di: Option<usize>, ev: Damaged) {
    debug_assert_eq!(w.index_of(target), Some(ti));
    debug_assert_eq!(w.index_of(ev.damager), di);
    damage_system_at(w, data, target, ti, ev);
    knockback_system_at(w, data, ti, di, ev);
    if data.stage.has_ai2() {
        crate::systems::ai2::credit::damage_attribution_at(w, target, ti, di);
    }
    if data.stage.has_combat2() {
        crate::systems::cloak::cloak_decloak_on_hit_at(w, ti);
    }
    if crate::systems::player::any(w) { // player-track hook
        crate::systems::player::aggression::aggression_damage_system(w, target, &ev); // player-track hook
    }
    // Both ask who is behind a hit on an NPC; the first changes nothing that
    // the answer depends on.
    let source = if data.stage.has_ai() && crate::systems::npc::npc_of(w, &w.entities[ti].c).is_some() {
        di.and_then(|d| crate::systems::npc::responsible_ship(w, &crate::systems::npc::Damager::of(&w.entities[d].c)))
    } else { None };
    if source.is_some() {
        sys!("npc_aggression_system", crate::systems::npc::npc_aggression_at(w, data, target, ti, ev, di, source));
    }
    if data.stage.has_encounters() {
        crate::systems::encounters::damaged_at(w, data, target, ti, ev, source);
    }
}

/// ship_explosion.ts `nonLethalArmorFloor`.
fn non_lethal_armor_floor(max_armor: f64, disable_armor_fraction: f64) -> f64 {
    if !(max_armor > 0.0) {
        return 0.0;
    }
    m::js_min(max_armor, (disable_armor_fraction + 0.01) * max_armor)
}

/// ship_explosion.ts `nonLethalArmor`.
fn non_lethal_armor(current: f64, damage: f64, floor: f64) -> f64 {
    m::js_min(current, m::js_max(floor, current - damage))
}

/// TS `DamageSystem` (args: Optional Shield, Armor, Ionization,
/// IonizationColor, Projectile, ShipData; TimeResource; UUID). `scale` is 1
/// but for beams (BeamDamageSystem, combat2).
fn damage_system_at(w: &mut World, data: &Data, target: Uuid, i: usize, ev: Damaged) {
    let scale = ev.scale;
    let time = w.time.time;
    let ship_status = &mut w.ship_status;
    let c = &mut w.entities[i].c;
    let mut damage = ev.damage;
    let has_shield = c.shield.is_some_and(|s| s.max > 0.0);
    if c.projectile.is_some() && !has_shield {
        damage.armor += damage.shield / 2.0;
    }
    // `damage.ionization !== 0 && ionization` (combat2 stage: the only
    // one whose ships hold an IonizationComponent).
    if damage.ionization != 0.0 {
        if let Some(h) = c.status {
            let st = ship_status.get_mut(h);
            if let Some(ion) = st.ionization.as_mut() {
                ion.current += damage.ionization * scale;
                if st.ionization_color.is_some() && damage.ionization > 0.0 {
                    st.ionization_color = Some(damage.ionization_color);
                }
            }
        }
    }
    if let Some(shield) = c.shield.as_mut() {
        let pass = damage.pass_through_shield;
        if !(pass != 0.0 && !pass.is_nan()) {
            shield.current -= damage.shield * scale;
            if shield.current > 0.0 {
                // ShieldFlash (combat2 stage: shieldFlashOf needs a shïp
                // shieldImage, data.ship_shield_image).
                if data.stage.has_combat2() {
                    if let Some(flash) = crate::systems::ionization::shield_flash_of(data, c.ship, shield, time) {
                        // Every combat2 ship holds a ShipStatus (its
                        // Ionization; ship_ionization_providers checks).
                        let h = c.status.expect("combat2 ship has a ShipStatus");
                        ship_status.get_mut(h).shield_flash = Some(flash);
                    }
                }
                return;
            }
        }
    }
    let ship = c.ship;
    let mut zero = false;
    if let Some(armor) = c.armor.as_mut() {
        if ev.non_lethal {
            if let Some(s) = ship {
                armor.current = non_lethal_armor(armor.current, damage.armor * scale,
                    non_lethal_armor_floor(armor.max, data.ship_disable_fraction[s as usize]));
                return;
            }
        }
        // armorFloor: only of a pilot's ship (player::plunder).
        if ev.armor_floor > 0.0 && !damage.disable_only && ship.is_some() { // player-track hook
            armor.current = non_lethal_armor(armor.current, damage.armor * scale,
                m::js_min(ev.armor_floor, armor.max / 2.0)); // player-track hook
            return;
        }
        let floor = if damage.disable_only { m::js_min(1.0, armor.max / 2.0) } else { 0.0 };
        armor.current = m::js_max(floor, armor.current - damage.armor * scale);
        zero = armor.current == 0.0;
    }
    if zero {
        crate::outbox::emit(w, Event::ZeroArmor { target, time });
    }
}

/// death_plugin.ts `knockedVelocity`.
fn knocked_velocity(velocity: Vec2, impulse: Vec2, top_speed: f64) -> Vec2 {
    let limit = m::js_max(velocity.length(), top_speed);
    velocity.add(impulse).shorten_to_length(limit)
}

const TRACTOR_BRAKE_PER_IMPACT: f64 = 1.6;
const TRACTOR_PULL_RANGE: f64 = 495.0;
const TRACTOR_PULL_PER_IMPACT: f64 = 30.0;

/// KnockbackSystem's tractor branch (a negative Impact): a hull lighter than
/// the firer is pulled to it or braked to its velocity, whichever the shot
/// (`damager`, at `shot_movement`) latched with its first hit.
fn tractor(w: &mut World, data: &Data, ti: usize, di: usize, ev: Damaged, shot_movement: MovementState) {
    // `shipPhysics.mass || 1`, of an entity with a ShipPhysics.
    let mass_of = |c: &Components| c.ship.map(|s| data.ship_mass[s as usize])
        .map(|m| if m != 0.0 && !m.is_nan() { m } else { 1.0 });
    let c = &w.entities[ti].c;
    let (Some(ms), Some(physics)) = (c.movement, c.physics) else { return };
    if physics.movement_type == MovementType::Inertialess {
        return;
    }
    let target_mass = mass_of(c).unwrap_or(1.0);
    let top = w.parts(c).and_then(|p| p.ship_physics.as_ref()).map_or(physics.max_velocity, |p| p.speed());
    let firer = w.entities[di].c.source.and_then(|s| w.get(s))
        .and_then(|e| e.c.movement.map(|m| (m, mass_of(&e.c))));
    let (firer_ms, firer_mass) = firer.unwrap_or((shot_movement, None));
    if firer_mass.is_some_and(|m| !(target_mass < m)) {
        return;
    }
    let scaled = ev.damage.knockback.abs() * ev.scale / target_mass;
    let to_firer = firer_ms.position.subtract(ms.position.v).v;
    let pulls = *w.group_or_insert::<crate::groups::ProjectileExtra>(di).tractor_pulls
        .get_or_insert(to_firer.length_squared() > TRACTOR_PULL_RANGE * TRACTOR_PULL_RANGE);
    let v = ms.velocity;
    let velocity = if pulls {
        if !(to_firer.length_squared() > 0.0) {
            return;
        }
        // pulledVelocity
        let add = to_firer.normalize(scaled * TRACTOR_PULL_PER_IMPACT);
        let axis = |now: f64, add: f64| {
            let limit = m::js_max(m::abs(now), top);
            m::js_min(limit, m::js_max(-limit, now + add))
        };
        Vec2::new(axis(v.x, add.x), axis(v.y, add.y))
    } else {
        // tractoredVelocity
        let toward = firer_ms.velocity;
        let relative = v.subtract(toward);
        let remaining = relative.length() - scaled * TRACTOR_BRAKE_PER_IMPACT;
        if remaining <= 0.0 { toward } else { toward.add(relative.shorten_to_length(remaining)) }
    };
    w.entities[ti].c.movement.as_mut().unwrap().velocity = velocity;
}

/// TS `KnockbackSystem` (requires MovementState and MovementPhysics on the
/// target; reads the damager's MovementState and BlastComponent).
fn knockback_system_at(w: &mut World, data: &Data, ti: usize, di: Option<usize>, ev: Damaged) {
    let kb = ev.damage.knockback;
    if !(kb != 0.0 && !kb.is_nan()) {
        return;
    }
    let Some(di) = di else { return };
    let d = &w.entities[di];
    let Some(other_movement) = d.c.movement else { return };
    if kb < 0.0 {
        return tractor(w, data, ti, di, ev, other_movement);
    }
    let is_blast = d.c.kind == Kind::Blast;
    let c = &mut w.entities[ti].c;
    let (Some(ms), Some(physics)) = (c.movement.as_mut(), c.physics.as_ref()) else { return };
    let mut target_mass = 1.0;
    if let Some(s) = c.ship {
        // `shipPhysics.mass || 1`
        let mass = data.ship_mass[s as usize];
        target_mass = if mass != 0.0 && !mass.is_nan() { mass } else { 1.0 };
    }
    let strength = kb.abs() * ev.scale / target_mass * 30.0;
    // knockbackDirection
    let direction = if !is_blast {
        other_movement.rotation.unit_vector()
    } else {
        let difference = ms.position.subtract(other_movement.position.v).v;
        if difference.length_squared() == 0.0 {
            return;
        }
        difference.normalize(1.0)
    };
    // A beam's push is capped at BEAM_KNOCKBACK_TOP_SPEED_FRACTION of the
    // top speed (combat2).
    let top = if ev.beam {
        physics.max_velocity * crate::systems::beams::BEAM_KNOCKBACK_TOP_SPEED_FRACTION
    } else {
        physics.max_velocity
    };
    ms.velocity = knocked_velocity(ms.velocity, direction.scale(strength), top);
}

// ------------------------------------------------------------ health

/// core/stat.ts `Stat.step(delta)`.
#[inline]
fn stat_step(s: &mut Stat, delta: f64) {
    s.current = m::js_max(s.min, m::js_min(s.max, s.current + s.recharge * delta));
}

/// health_plugin.ts `rechargeSystem` for a disable-suspended stat (Shield,
/// Armor).
#[inline]
fn recharge(s: &mut Stat, suspended: bool, delta_s: f64) {
    if s.recharge == 0.0 && s.current >= s.min && s.current <= s.max {
        return;
    }
    if suspended {
        stat_step(s, 0.0);
        return;
    }
    stat_step(s, delta_s);
}

/// HitboxProvider, ShieldRecharge and ArmorRecharge, adjacent in every
/// combat stage's order, in ONE pass (each reads and writes only the
/// visited entity: see providers::head_providers).
pub fn hitbox_health_block(w: &mut World) {
    let delta_s = w.time.delta_s;
    for &i in w.kinds.ships.iter().chain(&w.kinds.missiles) {
        hitbox_health_at(&mut w.entities[i as usize].c, delta_s);
    }
}

/// `hitbox_health_block` on one entity.
#[inline(always)]
pub(crate) fn hitbox_health_at(c: &mut Components, delta_s: f64) {
    hitbox_at(c);
    let suspended = c.disabled.is_some() || c.exploding.is_some();
    if let Some(s) = c.shield.as_mut() {
        recharge(s, suspended, delta_s);
    }
    if let Some(s) = c.armor.as_mut() {
        recharge(s, suspended, delta_s);
    }
}

// ------------------------------------------------------------ disable

/// disabled_component.ts `isBelowDisableThreshold`.
#[inline]
pub(crate) fn is_below_disable_threshold(armor: &Stat, fraction: f64) -> bool {
    armor.max > 0.0 && armor.current <= fraction * armor.max
}

/// TS `ShipDisableSystem` (Armor, ShipData, RepairComponent: every genesis
/// ship). Entry rolls the repair time (`rollRepairTime`: null without a
/// repair oütf, drawing nothing) and a due repair time self-repairs: the
/// ship track's hooks (crate::systems::ship).
pub fn ship_disable_system(w: &mut World, data: &Data) {
    for k in 0..w.kinds.ships.len() {
        ship_disable_at(w, data, w.kinds.ships[k] as usize);
    }
}

/// ShipDisableSystem on ship `i`.
#[inline(always)]
pub(crate) fn ship_disable_at(w: &mut World, data: &Data, i: usize) {
    let World { entities, ship_status, npc_extra, travel, .. } = w;
    {
        let c = &mut entities[i].c;
        let (Some(ship), Some(armor)) = (c.ship, c.armor.as_ref()) else { return };
        let fraction = data.ship_disable_fraction[ship as usize];
        match c.disabled {
            None => {
                if !is_below_disable_threshold(armor, fraction) {
                    return;
                }
                // A stellar's defence ship is never disabled (encounters).
                if c.travel.is_some_and(|h| travel.get(h).stellar_defender.is_some()) {
                    return;
                }
                c.disabled = Some(Disabled::new(
                    crate::systems::ship::roll_repair_time(ship_status, c, w.time.time, &mut w.rng), // ship-track hook
                ));
                // Disabling drops the cloak (combat2 stage): the state flips,
                // `since` is NOT stamped.
                let cloak = c.status.and_then(|h| ship_status.get_mut(h).cloak_active.as_mut()).filter(|a| a.active);
                let cloaked = cloak.map(|a| a.active = false).is_some();
                let uuid = entities[i].uuid;
                if crate::systems::player::is_controlled(w, uuid) {
                    // A jump that has not left yet collapses (JumpDisableCancelSystem).
                    let jump = w.group::<crate::groups::TravelState>(&w.entities[i].c).and_then(|t| t.jump);
                    crate::outbox::tell(w, "ShipDisabledEvent", Some(&[uuid]), |r, _|
                        if jump.is_some_and(|j| j.stage != crate::systems::travel::JumpStage::Arriving) { r.flag("jumpCollapsed", true) });
                }
                crate::systems::player_escorts::pool::escort_disabled(w, data, i); // player-escorts-track hook
                if cloaked {
                    crate::outbox::player_sound(w, uuid, crate::systems::cloak::CLOAK_OFF_SOUND);
                }
            }
            Some(d) => {
                // `disabled.hulk` (ai2 stage).
                if c.npc_extra.is_some_and(|h| npc_extra.get(h).hulk == Some(true)) {
                    return;
                }
                if c.exploding.is_some() {
                    return;
                }
                if !is_below_disable_threshold(armor, fraction) {
                    c.disabled = None;
                    return;
                }
                if crate::systems::ship::self_repair(c, d, w.time.time, fraction) { // ship-track hook
                    let uuid = entities[i].uuid;
                    if crate::systems::player::is_controlled(w, uuid) {
                        crate::outbox::tell(w, "ShipRepairedEvent", Some(&[uuid]), |_, _| {});
                    }
                }
            }
        }
    }
}

/// disabled_component.ts `DISABLED_COAST_TIME_CONSTANT_S` /
/// `DISABLED_REST_SPEED`.
const DISABLED_COAST_TIME_CONSTANT_S: f64 = 3.74;
const DISABLED_REST_SPEED: f64 = 1.4;

/// TS `DisabledMovementSystem` (DisabledComponent, MovementState; Optional
/// MovementPhysics).
pub fn disabled_movement_system(w: &mut World) {
    let delta_s = w.time.delta_s;
    for &i in &w.kinds.ships {
        disabled_movement_at(&mut w.entities[i as usize].c, delta_s);
    }
}

/// DisabledMovementSystem on one ship.
#[inline(always)]
pub(crate) fn disabled_movement_at(c: &mut Components, delta_s: f64) {
    {
        if c.disabled.is_none() {
            return;
        }
        let Some(ms) = c.movement.as_mut() else { return };
        ms.accelerating = 0.0;
        ms.turning = 0.0;
        ms.turn_back = false;
        ms.set_turn_to(None);
        let speed = ms.velocity.length();
        let mut next = 0.0;
        if speed > 0.0 {
            // disabledCoastSpeed
            let n = speed * m::exp(-delta_s / DISABLED_COAST_TIME_CONSTANT_S);
            next = if n < DISABLED_REST_SPEED { 0.0 } else { n };
            ms.velocity = if next <= 0.0 { Vec2::new(0.0, 0.0) } else { ms.velocity.scale(next / speed) };
        }
        if c.physics.is_some_and(|p| p.movement_type == MovementType::Inertialess) {
            ms.set_target_speed(Some(next));
        }
    }
}

// ------------------------------------------------------------ death

/// TS `ExplodingFinishedSystem`: queues the DeathEvent once the death
/// time has passed.
pub fn exploding_finished_system(w: &mut World) {
    let time = w.time.time;
    for s in 0..w.kinds.ships.len() {
        let k = w.kinds.ships[s] as usize;
        if let Some(end) = w.entities[k].c.exploding {
            if end < time {
                let target = w.entities[k].uuid;
                crate::outbox::emit(w, Event::Death { target, time });
            }
        }
    }
}

/// death_plugin.ts `armorFullyRestored`.
pub(crate) fn armor_fully_restored(armor: Option<Stat>) -> bool {
    armor.is_some_and(|a| a.max > 0.0 && a.current >= a.max)
}

/// TS `ShipZeroArmorSystem` (ZeroArmorEvent handler; ShipData).
fn ship_zero_armor_system(w: &mut World, data: &Data, target: Uuid, time: f64) {
    let e = w.get_mut(target).expect("resolved");
    let c = &mut e.c;
    let Some(ship) = c.ship else { return };
    if c.exploding.is_some() || armor_fully_restored(c.armor) {
        return;
    }
    c.exploding = Some(data.ship_death_delay[ship as usize] * 1000.0 + time);
}

/// TS `DropExplodingTarget` (once per step): every TargetComponent naming
/// an exploding entity is cleared.
pub fn drop_exploding_target_system(w: &mut World) {
    thread_local! {
        static EXPLODING: RefCell<Vec<Uuid>> = const { RefCell::new(Vec::new()) };
    }
    EXPLODING.with(|x| {
        let exploding = &mut *x.borrow_mut();
        exploding.clear();
        exploding.extend(w.kinds.ships.iter().map(|&i| &w.entities[i as usize])
            .filter(|e| e.c.exploding.is_some()).map(|e| e.uuid));
        if exploding.is_empty() {
            return;
        }
        // A bit per exploding ship by its uuid's low bits: nearly every
        // target misses, without a compare per exploding ship.
        let bits = exploding.iter().fold(0u64, |b, u| b | 1 << (u.key() & 63));
        for e in w.entities.iter_mut() {
            if let Some(Some(t)) = e.c.target {
                if bits >> (t.key() & 63) & 1 != 0 && exploding.contains(&t) {
                    e.c.target = Some(None);
                }
            }
        }
    });
}

/// TS `TargetRemovedSystem` (DeleteEvent handler, for a targetable
/// entity): clears every TargetComponent naming it. Its TargetRemovedEvent
/// has no handler in the slice (an emit with no listener queues nothing).
pub(crate) fn target_removed_system(w: &mut World, uuid: Uuid) {
    for e in w.entities.iter_mut() {
        if e.c.target == Some(Some(uuid)) {
            e.c.target = Some(None);
        }
    }
}

// ------------------------------------------------------------ the queue

/// Drains the FIFO event queue (world.ts `flush`, after the StepEvent's
/// systems): each event is handled by its handler systems in system order;
/// events they queue are handled after everything queued before them.
/// Clears every TargetComponent naming any uuid in `deleted` in a single
/// pass over `w.entities` using a 64-bit low-bit filter.
fn flush_target_removed(w: &mut World, deleted: &mut Vec<Uuid>, bloom: &mut u64) {
    if deleted.is_empty() {
        return;
    }
    if deleted.len() == 1 {
        target_removed_system(w, deleted[0]);
    } else {
        let bits = *bloom;
        for e in w.entities.iter_mut() {
            if let Some(Some(t)) = e.c.target {
                if bits >> (t.key() & 63) & 1 != 0 && deleted.contains(&t) {
                    e.c.target = Some(None);
                }
            }
        }
    }
    deleted.clear();
    *bloom = 0;
}

pub fn drain_events(w: &mut World, data: &Data) {
    debug_assert!(!crate::systems::npc::has_pending_hit_batch());
    if w.events.is_empty() {
        return;
    }
    thread_local! {
        static DELETED: RefCell<Vec<Uuid>> = const { RefCell::new(Vec::new()) };
    }
    DELETED.with(|del| {
        let deleted = &mut *del.borrow_mut();
        deleted.clear();
        let mut bloom = 0u64;
        let mut i = 0;
        while i < w.events.len() {
            // Moved out, not cloned (the queue is cleared after the drain; a
            // handled slot is never read again).
            let ev = std::mem::replace(&mut w.events[i], Event::Delete { uuid: Uuid::Genesis(0) });
            i += 1;
            // Events that never inspect `e.c.target` commute with batched
            // `Event::Delete` target clears; flush before any other event.
            match ev {
                Event::ZeroArmor { target, .. } => {
                    // (The event carries the TimeResource itself, so what is read is
                    // the time now: a self destruct is emitted before the step.)
                    let time = w.time.time; // player-track hook
                    if w.index_of(target).is_some() {
                        ship_zero_armor_system(w, data, target, time);
                    }
                    // ProjectileDeathSystem (combat2 stage; ProjectileComponent).
                    if data.stage.has_combat2()
                        && w.get(target).is_some_and(|e| e.c.projectile.is_some()) {
                        delete_entity(w, data, target);
                    }
                    if data.stage.has_ai2() {
                        crate::systems::ai2::credit::kill_credit_system(w, data, target);
                    }
                }
                Event::ProjectileExplode { shot, other, .. } => {
                    projectile_blast_system(w, data, &shot, Some(other));
                }
                // ProjectileExplodeSystem on a ProjectileExpireEvent (only
                // detonate-on-expiry shots are queued): emit the explosion.
                Event::ProjectileExpire { shot_uuid, shot } => {
                    crate::outbox::emit(w, Event::ProjectileExplodeExpired { shot_uuid, shot });
                }
                Event::ProjectileExplodeExpired { shot, .. } => {
                    projectile_blast_system(w, data, &shot, None);
                }
                Event::Delete { uuid } => {
                    bloom |= 1u64 << (uuid.key() & 63);
                    deleted.push(uuid);
                }
                other => {
                    flush_target_removed(w, deleted, &mut bloom);
                    match other {
                        Event::NpcHulkCaptured { prize } => crate::systems::ai2::plunder::npc_hulk_captured_system(w, data, prize),
                        Event::PlayerPlundered { target } => crate::systems::missions::mission_player_plundered_system(w, data, target), // missions-track hook
                        Event::Death { target, .. } => {
                            if w.index_of(target).is_none() {
                                continue;
                            }
                            // ExplodingClearedSystem (GetEntity).
                            w.get_mut(target).unwrap().c.exploding = None;
                            if data.stage.has_ai2() {
                                crate::systems::ai2::credit::attribution_reset_system(w, target);
                            }
                            if crate::systems::missions::any(w) { crate::systems::missions::mission_death_systems(w, data, target); } // missions-track hook
                            ship_explosion_blast_system(w, data, target);
                            crate::systems::player::control::player_death_system(w, data, target); // player-track hook
                            crate::systems::player_escorts::pool::escort_death(w, data, target); // player-escorts-track hook
                            // DeathAISystem (DeathAIComponent).
                            if w.get(target).is_some_and(|e| e.c.death_ai) {
                                delete_entity(w, data, target);
                            }
                        }
                        Event::NpcAttackStart { attacker, target } =>
                            crate::systems::encounters::reinforcement_attack_call_system(w, data, attacker, target),
                        // ---- player track
                        Event::InputControl { .. } | Event::SystemMove { .. } => unreachable!("queued by inputs alone (player::step)"),
                        Event::ShipControl { target } => crate::systems::player::ship_control(w, data, target), // player-track hook
                        Event::HeldControl { target, held } =>
                            crate::systems::player::control::apply_held_control_events(w, target, &held), // player-track hook
                        Event::InitiateJump { target } => crate::systems::player::nav::jump_from_system(w, data, target), // player-track hook
                        Event::Land { target, stellar, planet } =>
                            crate::systems::player::nav::land(w, data, target, stellar, planet), // player-track hook
                        Event::AutopilotLandPress { target } =>
                            crate::systems::player::nav::attempt_landing_system(w, data, target, true), // player-track hook
                        Event::AutopilotEnd { target } => crate::systems::player::nav::autopilot_end_system(w, target), // player-track hook
                        Event::OutfitsChanged { target } => crate::systems::player::outfits::outfits_changed(w, data, target), // player-track hook
                        Event::WeaponsChanged { target } => crate::systems::player::outfits::weapons_changed(w, target), // player-track hook
                        Event::ZeroArmor { .. } | Event::ProjectileExplode { .. } | Event::ProjectileExpire { .. }
                            | Event::ProjectileExplodeExpired { .. } | Event::Delete { .. } => unreachable!(),
                    }
                }
            }
        }
        flush_target_removed(w, deleted, &mut bloom);
    });
    w.events.clear();
}
