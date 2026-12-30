//! Point defense against missiles and fighters (combat2 stage). Ports of
//!
//! - combat/point_defense.ts `isPointDefenseCandidate`,
//!   `selectPointDefenseTarget` (`outranks`), `pointDefenseMayDamage`;
//! - combat/fire_weapon_plugin.ts `choosePointDefenseTarget` (the spatial
//!   index is an optimisation whose answer does not depend on order: every
//!   PD query of a step runs inside WeaponsSystem, before anything moves,
//!   so a scan of the live VulnerableToPD entities gives the same answer)
//!   and `ShipPointDefenseVulnerabilitySystem`;
//! - combat/flock.ts `pointDefenseCovers`, `pointDefenseInFlock`,
//!   `pointDefenseTargetCovered`; npc/allegiance.ts `flockParent`,
//!   `isInFlock`, `flockRoot`, `sameFlock` (`flockParent`:
//!   crate::systems::hostility).
//!
//! PD-vulnerable SHIPS as prey ('fighter' candidates) take their `hostile`
//! verdict from crate::systems::hostility (hostility.ts
//! `isPointDefenseEnemy`).

use crate::components::{Components, Kind, MovementState};
use crate::data::Data;
use crate::groups::ShipStatus;
use crate::math::Position;
use crate::systems::hostility::{flock_parent, is_point_defense_enemy};
use crate::world::{Uuid, World};

/// npc/allegiance.ts `MAX_FLOCK_DEPTH`. (TS also stops where a walk comes back
/// to a ship it passed; going round until the depth is reached ends the same.)
const MAX_FLOCK_DEPTH: usize = 8;
/// point_defense.ts `POINT_DEFENSE_SHIP_REACH_FACTOR`.
const POINT_DEFENSE_SHIP_REACH_FACTOR: f64 = 1.5;

/// `is_in_flock(w, uuid, root)` where `c` is the live entity `uuid` names
/// (saves the first lookup).
#[inline]
pub fn is_in_flock_of(w: &World, uuid: Uuid, c: &Components, root: Uuid) -> bool {
    if uuid == root {
        return false;
    }
    let mut current = match flock_parent(w, now_there(w, uuid, c)) {
        None => return false,
        Some(p) if p == uuid => return false,
        Some(p) if p == root => return true,
        Some(p) => p,
    };
    for _ in 1..MAX_FLOCK_DEPTH {
        let Some(e) = w.get(current) else { return false };
        match flock_parent(w, &e.c) {
            None => return false,
            Some(p) if p == current => return false,
            Some(p) if p == root => return true,
            Some(p) => current = p,
        }
    }
    false
}

/// allegiance.ts `isInFlock(uuid, root)`.
pub fn is_in_flock(w: &World, uuid: Uuid, root: Uuid) -> bool {
    if uuid == root {
        return false;
    }
    let Some(e) = w.get(uuid) else { return false };
    is_in_flock_of(w, uuid, &e.c, root)
}

/// `flock_root(w, uuid)` when `c` is already fetched for live entity `uuid`
/// (skips the initial `w.get(uuid)` lookup).
#[inline]
pub fn flock_root_of(w: &World, uuid: Uuid, c: &Components) -> Option<Uuid> {
    let mut current = match flock_parent(w, now_there(w, uuid, c)) {
        None => return Some(uuid),
        Some(p) if p == uuid => return Some(uuid),
        Some(p) => p,
    };
    for _ in 1..MAX_FLOCK_DEPTH {
        let Some(e) = w.get(current) else { return Some(current) };
        match flock_parent(w, &e.c) {
            None => return Some(current),
            Some(p) if p == current => return Some(current),
            Some(p) => current = p,
        }
    }
    None
}

/// Computes `(flock_root_of(w, uuid, c), check_player && flock_player_of(w, uuid, c).is_some())`
/// in a single walk up `flock_parent`.
#[inline]
pub fn flock_root_and_player_of(w: &World, uuid: Uuid, c: &Components, check_player: bool) -> (Option<Uuid>, bool) {
    let mut current = match flock_parent(w, c) {
        None => return (Some(uuid), false),
        Some(p) if p == uuid => return (Some(uuid), false),
        Some(p) => p,
    };
    let mut has_player = false;
    for _ in 1..MAX_FLOCK_DEPTH {
        let Some(e) = w.get(current) else { return (Some(current), has_player) };
        if check_player && !has_player && crate::systems::player::controlled(&e.c) {
            has_player = true;
        }
        match flock_parent(w, &e.c) {
            None => return (Some(current), has_player),
            Some(p) if p == current => return (Some(current), has_player),
            Some(p) => current = p,
        }
    }
    if check_player && !has_player {
        if let Some(e) = w.get(current) {
            if crate::systems::player::controlled(&e.c) {
                has_player = true;
            }
        }
    }
    (None, has_player)
}

/// allegiance.ts `flockRoot` (None: a cycle or too deep).
pub fn flock_root(w: &World, uuid: Uuid) -> Option<Uuid> {
    let Some(e) = w.get(uuid) else { return Some(uuid) };
    flock_root_of(w, uuid, &e.c)
}

/// allegiance.ts `sameFlock`.
pub(crate) fn same_flock(w: &World, a: Uuid, b: Uuid) -> bool {
    if a == b {
        return true;
    }
    let root = flock_root(w, a);
    root.is_some() && root == flock_root(w, b)
}

/// flock.ts `pointDefenseCovers` (`rule_novajs`: the room's pointDefense
/// rule is 'novajs').
fn point_defense_covers(w: &World, target: Option<Uuid>, source: Uuid, rule_novajs: bool) -> bool {
    let Some(target) = target else { return false };
    if target == source {
        return false;
    }
    if rule_novajs {
        return same_flock(w, target, source);
    }
    flock_root(w, source) == Some(target)
}

/// A missile's flock facts (flock.ts `pointDefenseFlockFacts`, isShip
/// false): (inFlock, targetCovered).
fn missile_flock_facts(w: &World, uuid: Uuid, c: &Components, viewer: Uuid, source: Uuid)
    -> (bool, bool) {
    let launcher = c.owner;
    let in_flock = is_in_flock_of(w, uuid, c, viewer)
        || (viewer != source && is_in_flock_of(w, uuid, c, source))
        || launcher.is_some_and(|l| l != uuid && same_flock(w, l, source));
    let covered = point_defense_covers(w, c.target.flatten(), source, w.in_force.point_defense_novajs);
    (in_flock, covered)
}

/// point_defense.ts `isPointDefenseCandidate` for a missile.
#[allow(clippy::too_many_arguments)]
fn missile_candidate(uuid: Uuid, d2: f64, owner: Uuid, target: Option<Uuid>,
    facts: impl FnOnce() -> (bool, bool), firer_owner: Uuid, firer_source: Uuid, range2: f64) -> bool {
    if d2 > range2 {
        return false;
    }
    if uuid == firer_source || uuid == firer_owner {
        return false;
    }
    if owner == firer_owner {
        return false;
    }
    let aimed_at_us = target == Some(firer_owner) || target == Some(firer_source);
    if !aimed_at_us {
        let (in_flock, covered) = facts();
        return covered && !in_flock;
    }
    let (in_flock, _) = facts();
    !in_flock
}

/// point_defense.ts `isPointDefenseCandidate` for a fighter within reach
/// (the caller tested the distance): not the turret's own ship or a ship of
/// its owner, not in the flock (flock.ts `pointDefenseInFlock`, isShip), and
/// hostile (fire_weapon_plugin.ts `PointDefensePrey.hostile`; `seen`: the
/// clauses only the turret's choice has, not its round's strike).
/// `vc`: the viewer entity, `entities.get(viewer) ?? firer`.
#[allow(clippy::too_many_arguments)]
fn fighter_candidate(w: &World, data: &Data, uuid: Uuid, c: &Components, viewer: Uuid, source: Uuid,
    vc: &Components, seen: bool) -> bool {
    if uuid == source || uuid == viewer || c.owner.unwrap_or(uuid) == viewer {
        return false;
    }
    if seen && (c.exploding.is_some() || c.disabled.is_some() || data.ship_ai[c.ship.unwrap() as usize].untargetable
        || !crate::systems::cloak::is_targetable(w.group::<ShipStatus>(c).and_then(|s| s.cloak_active.as_ref()),
            w.group::<ShipStatus>(vc).and_then(|s| s.cloak_scanner.as_ref()).map(|s| s.targets_cloaked))) {
        return false;
    }
    if is_in_flock_of(w, uuid, c, viewer) || (viewer != source && is_in_flock_of(w, uuid, c, source)) {
        return false;
    }
    is_point_defense_enemy(w, data, uuid, c, viewer, vc)
}

/// Whether entity `c` carries VulnerableToPD.
fn vulnerable_to_pd(w: &World, data: &Data, c: &Components) -> bool {
    if let Some(wi) = c.projectile {
        return data.weapons[wi as usize].vulnerable_to_pd;
    }
    w.group::<ShipStatus>(c).is_some_and(|s| s.vulnerable_to_pd == Some(true))
}

/// What a turret may shoot at, as `choose_point_defense_target` looks for
/// it: built at a step's first question and extended by what WeaponsSystem
/// spawned since (`begin_step` empties it). Sound because every question of
/// a step is asked inside WeaponsSystem, where nothing moves, dies, changes
/// its lock or its flock: a new entity is no old one's parent. Scratch, not
/// world state.
/// `Prey` direct-mapped per-step cache for `flock_root(w, u)` (valid across
/// all PD queries inside `WeaponsSystem` since flocks never change there).
const ROOT_CACHE_SLOTS: usize = 128;

/// The entity called `uuid`, given what a turret looks at: `c`, or, if that ship has lost its uuid in this tick (`displaced`),
/// the one that has it now. (TS walks a flock by uuids from the start.)
#[inline(always)]
fn now_there<'a>(w: &'a World, uuid: Uuid, c: &'a Components) -> &'a Components {
    if c.kind == Kind::Removed { w.get(uuid).map_or(c, |e| &e.c) } else { c }
}

/// A fighter launched in this step takes the uuid of the ship at `i`, which was `gone`. If a turret has looked for prey already and
/// that ship was some, it stays so for the rest of the step, as it was: the new one has no VulnerableToPD yet, so TS's index
/// (`onCandidateAdded`) does not notice. Who is in whose flock is asked anew (`onLinksChanged`).
pub(crate) fn displaced(uuid: Uuid, i: usize, gone: &Components) {
    PREY.with(|p| {
        let p = &mut *p.borrow_mut();
        if let Some(k) = p.fighters.iter().position(|&f| f as usize == i) {
            p.fighters.remove(k);
            p.gone.push((uuid, *gone));
        }
        p.missiles_seen = 0;
        p.shots.clear();
        p.by_target.clear();
        p.by_root.clear();
        p.forget_roots();
    });
}

struct Prey {
    /// How much of `kinds.missiles` / `kinds.ships` is in.
    missiles_seen: usize,
    ships_seen: usize,
    /// The VulnerableToPD shots that have a target.
    shots: Vec<PreyShot>,
    /// Chains of `shots` by whom they fly at, and (only under the 'novajs'
    /// rule) by that one's flock root: the first of each, by `chain_of`.
    by_target: Vec<u32>,
    by_root: Vec<u32>,
    /// The VulnerableToPD ships.
    fighters: Vec<u32>,
    /// Those that lost their uuid since they were seen (`displaced`).
    gone: Vec<(Uuid, Components)>,
    /// Generation-tagged per-step `flock_root` cache: `(uuid_key, gen, root)`.
    root_gen: u32,
    root_cache: [(u64, u32, Option<Uuid>); ROOT_CACHE_SLOTS],
}

impl Default for Prey {
    fn default() -> Self {
        Prey {
            missiles_seen: 0,
            ships_seen: 0,
            shots: Vec::new(),
            by_target: Vec::new(),
            by_root: Vec::new(),
            fighters: Vec::new(),
            gone: Vec::new(),
            root_gen: 0,
            root_cache: [(0, 0, None); ROOT_CACHE_SLOTS],
        }
    }
}

/// One shot, with the next ones of its two chains (`END`: none).
#[derive(Clone, Copy)]
struct PreyShot {
    at: u32,
    target: Uuid,
    target_root: Option<Uuid>,
    next_by_target: u32,
    next_by_root: u32,
}

const END: u32 = u32::MAX;
const CHAINS: usize = 256;

#[inline]
fn chain_of(u: Uuid) -> usize {
    (u.key().wrapping_mul(0x9e37_79b9_7f4a_7c15) >> 56) as usize
}

thread_local! {
    static PREY: std::cell::RefCell<Prey> = std::cell::RefCell::new(Prey::default());
}

/// WeaponsSystem starts: forget the last step's prey.
pub fn begin_step() {
    PREY.with(|p| {
        let p = &mut *p.borrow_mut();
        p.missiles_seen = 0;
        p.ships_seen = 0;
        p.shots.clear();
        p.by_target.clear();
        p.by_root.clear();
        p.fighters.clear();
        p.gone.clear();
        p.forget_roots();
    });
}

/// `Prey::gone` by this many and on.
const GONE: u32 = 1 << 31;

impl Prey {
    fn forget_roots(&mut self) {
        self.root_gen = self.root_gen.wrapping_add(1);
        if self.root_gen == 0 {
            self.root_cache.fill((0, 0, None));
            self.root_gen = 1;
        }
    }

    /// The prey `i`: a place in the room, or one of `gone`.
    #[inline(always)]
    fn at<'a>(&'a self, w: &'a World, i: u32) -> (Uuid, &'a Components) {
        if i >= GONE {
            let g = &self.gone[(i - GONE) as usize];
            return (g.0, &g.1);
        }
        let e = &w.entities[i as usize];
        (e.uuid, &e.c)
    }

    #[inline(always)]
    fn cached_flock_root(&mut self, w: &World, u: Uuid) -> Option<Uuid> {
        let key = u.key();
        let slot = (key.wrapping_mul(0x9e37_79b9_7f4a_7c15) >> 57) as usize;
        let entry = &mut self.root_cache[slot];
        if entry.1 == self.root_gen && entry.0 == key {
            return entry.2;
        }
        let r = flock_root(w, u);
        *entry = (key, self.root_gen, r);
        r
    }

    fn extend(&mut self, w: &World, data: &Data) {
        if self.by_target.is_empty() {
            self.by_target.resize(CHAINS, END);
            self.by_root.resize(CHAINS, END);
        }
        for &i in &w.kinds.missiles[self.missiles_seen..] {
            let c = &w.entities[i as usize].c;
            if c.movement.is_none() || !vulnerable_to_pd(w, data, c) {
                continue;
            }
            // One that flies at nobody threatens nobody.
            let Some(target) = c.target.flatten() else { continue };
            let k = self.shots.len() as u32;
            let mut shot = PreyShot { at: i, target, target_root: None, next_by_target: END, next_by_root: END };
            shot.next_by_target = std::mem::replace(&mut self.by_target[chain_of(target)], k);
            if w.in_force.point_defense_novajs {
                shot.target_root = self.cached_flock_root(w, target);
                if let Some(r) = shot.target_root {
                    shot.next_by_root = std::mem::replace(&mut self.by_root[chain_of(r)], k);
                }
            }
            self.shots.push(shot);
        }
        self.missiles_seen = w.kinds.missiles.len();
        for &i in &w.kinds.ships[self.ships_seen..] {
            let c = &w.entities[i as usize].c;
            if c.movement.is_some() && vulnerable_to_pd(w, data, c) {
                self.fighters.push(i);
            }
        }
        self.ships_seen = w.kinds.ships.len();
    }

    /// The shots flying at `u`, by their row.
    #[inline]
    fn flying_at(&self, u: Uuid) -> impl Iterator<Item = u32> + '_ {
        let mut k = self.by_target.get(chain_of(u)).copied().unwrap_or(END);
        std::iter::from_fn(move || {
            while k != END {
                let s = &self.shots[k as usize];
                k = s.next_by_target;
                if s.target == u {
                    return Some(s.at);
                }
            }
            None
        })
    }

    /// The shots flying at one whose flock root is `root`, by their row.
    #[inline]
    fn flying_at_flock(&self, root: Uuid) -> impl Iterator<Item = u32> + '_ {
        let mut k = self.by_root.get(chain_of(root)).copied().unwrap_or(END);
        std::iter::from_fn(move || {
            while k != END {
                let s = &self.shots[k as usize];
                k = s.next_by_root;
                if s.target_root == Some(root) {
                    return Some(s.at);
                }
            }
            None
        })
    }
}

/// fire_weapon_plugin.ts `choosePointDefenseTarget(exitPoint, source,
/// ownerUuid)` for a wëap of range² `range2` (`ship_range2` against
/// fighters): the chosen prey's uuid and MovementState. Inside
/// WeaponsSystem only (`Prey`).
pub fn choose_point_defense_target(w: &World, data: &Data, exit_point: Position, source: Uuid,
    owner: Uuid, range2: f64, ship_range2: f64) -> Option<(Uuid, MovementState)> {
    PREY.with(|p| {
        let prey = &mut *p.borrow_mut();
        if prey.missiles_seen < w.kinds.missiles.len() || prey.ships_seen < w.kinds.ships.len() {
            prey.extend(w, data);
        }
        let source_root = if prey.shots.is_empty() { None } else { prey.cached_flock_root(w, source) };
        let prey = &*prey;
        let viewer = owner;
        let distance2 = |c: &Components| c.movement.as_ref().expect("prey moves").position
            .subtract(exit_point.v).v.length_squared();
        // `outranks`: a missile beats a fighter, then nearer, then the
        // smaller uuid (uuid string order). A total order, so the order
        // they are met in decides nothing.
        let mut best: Option<(u32, f64)> = None;
        let outranks = |i: u32, d2: f64, best: &Option<(u32, f64)>| match *best {
            None => true,
            Some((b, bd2)) => if d2 != bd2 { d2 < bd2 } else {
                data.uuid_cmp(prey.at(w, i).0, prey.at(w, b).0) == std::cmp::Ordering::Less
            },
        };
        if !prey.shots.is_empty() {
            // `missile_candidate` refuses every shot but those flying at
            // `owner`, at `source` or at a ship `source` covers
            // (`point_defense_covers`). Meeting one twice changes nothing.
            let mut judge = |i: u32| {
                let e = &w.entities[i as usize];
                let c = &e.c;
                let d2 = distance2(c);
                if d2 > range2 {
                    return;
                }
                if outranks(i, d2, &best) && missile_candidate(e.uuid, d2, c.owner.unwrap_or(e.uuid), c.target.flatten(),
                    || missile_flock_facts(w, e.uuid, c, viewer, source), owner, source, range2) {
                    best = Some((i, d2));
                }
            };
            prey.flying_at(source).for_each(&mut judge);
            if owner != source {
                prey.flying_at(owner).for_each(&mut judge);
            }
            match source_root {
                Some(root) if w.in_force.point_defense_novajs => prey.flying_at_flock(root).for_each(&mut judge),
                Some(root) if root != source && root != owner => prey.flying_at(root).for_each(&mut judge),
                _ => {}
            }
        }
        if best.is_none() && !(prey.fighters.is_empty() && prey.gone.is_empty()) {
            // viewerEntity: the owner, else the firer (fetched once outside the loop).
            let mut vc_opt: Option<&Components> = None;
            for i in prey.fighters.iter().copied().chain((0..prey.gone.len()).map(|k| GONE + k as u32)) {
                let (uuid, c) = prey.at(w, i);
                let d2 = distance2(c);
                if d2 > ship_range2 || !outranks(i, d2, &best) {
                    continue;
                }
                let vc = *vc_opt.get_or_insert_with(|| &w.get(viewer).or_else(|| w.get(source)).expect("the firer").c);
                if fighter_candidate(w, data, uuid, c, viewer, source, vc, true) {
                    best = Some((i, d2));
                }
            }
        }
        best.map(|(i, _)| {
            let (uuid, c) = prey.at(w, i);
            (uuid, c.movement.expect("prey moves"))
        })
    })
}

/// `choose_point_defense_target`'s `ship_range2` for a projectile wëap (a
/// beam's is its range²).
pub fn projectile_ship_range2(range2: f64) -> f64 {
    range2 * (POINT_DEFENSE_SHIP_REACH_FACTOR * POINT_DEFENSE_SHIP_REACH_FACTOR)
}

/// projectile_plugin.ts `projectileMayStrike`'s point defense rule: a PD
/// round hurts only what its turret would have aimed at (`other` already fetched).
pub fn pd_may_damage_at(w: &World, data: &Data, shot_uuid: Uuid, shot_owner: Option<Uuid>,
    shot_source: Option<Uuid>, other_uuid: Uuid, other: &Components) -> bool {
    let viewer = shot_owner.or(shot_source).unwrap_or(shot_uuid);
    let Some(viewer_entity) = w.get(viewer) else { return false };
    let source = shot_source.unwrap_or(viewer);
    if other.ship.is_some() {
        return fighter_candidate(w, data, other_uuid, other, viewer, source, &viewer_entity.c, false);
    }
    let owner = other.owner.unwrap_or(other_uuid);
    // pointDefenseMayDamage: distance 0, range Infinity.
    missile_candidate(other_uuid, 0.0, owner, other.target.flatten(),
        || missile_flock_facts(w, other_uuid, other, viewer, source),
        viewer, source, f64::INFINITY)
}

/// projectile_plugin.ts `projectileMayStrike`'s point defense rule.
pub fn pd_may_damage(w: &World, data: &Data, shot_uuid: Uuid, shot_owner: Option<Uuid>,
    shot_source: Option<Uuid>, other_uuid: Uuid) -> bool {
    let other = &w.get(other_uuid).expect("other exists").c;
    pd_may_damage_at(w, data, shot_uuid, shot_owner, shot_source, other_uuid, other)
}

/// TS `ShipPointDefenseVulnerability` (ShipData): the VulnerableToPD
/// marker on ships whose shïp vulnerableTo includes 'pointDefense'.
pub fn ship_point_defense_vulnerability(w: &mut World, data: &Data) {
    // With no PD-vulnerable shïp in the data, the system only ever removes
    // a marker (`vulnerable` is false for every ship): without a marked
    // ship (ShipStatus::vulnerable_to_pd; free slots are EMPTY) it is a
    // no-op.
    if !data.ship_pd_vulnerable.iter().any(|&v| v)
        && !w.ship_status.slots().iter().any(|s| s.vulnerable_to_pd == Some(true)) {
        return;
    }
    for k in 0..w.kinds.ships.len() {
        let i = w.kinds.ships[k] as usize;
        let Some(ship) = w.entities[i].c.ship else { continue };
        let vulnerable = data.ship_pd_vulnerable[ship as usize];
        let has = w.group::<ShipStatus>(&w.entities[i].c).is_some_and(|s| s.vulnerable_to_pd == Some(true));
        if vulnerable == has {
            continue;
        }
        w.group_or_insert::<ShipStatus>(i).vulnerable_to_pd = if vulnerable { Some(true) } else { None };
    }
}
