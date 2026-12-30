//! World state: everything a snapshot must capture lives in `World` and is
//! `Clone`. Static game data lives in `crate::data::Data` and is never copied.
//!
//! Entity layout: a `Vec<Entity>` kept in TS `insertionOrder` (= the order the
//! TS EntityMap and every TS query cache visit entities, nova_ecs
//! query_cache.ts `inInsertionOrder`). Removal preserves order. Each entity is
//! a "fat" struct of `Option` components mirroring the TS component set, so a
//! TS system that requires components A and B is ported as "for each entity
//! with A and B, in order".

use crate::reused::{KindNo, NameNo, Number};
use crate::spill::Owns;
use crate::components::*;
use crate::events::Event;
use crate::groups::*;
use crate::snapshot::Snapshot;
use detmath::Random;

/// Entity id. TS uuids are strings; ours are packed into a single 8-byte
/// `NonZeroU64` (`Option<Uuid>` is also 8 bytes via niche optimisation) and
/// formatted on demand (`Data::format_uuid`) to the exact TS string for traces.
///   - `Genesis(i)`: the i-th name in the scene's genesis name table
///     (e.g. "ship0"), fixed for the run.
///   - `Named(i)`: a fixed uuid string that is not a genesis entity's
///     (`npc spawner`, `planet 128`, a mission ship's or a player's uuid):
///     index into `Data::names`, interned at load (`Data::intern`; looked
///     up mid-run with `Data::named`, which panics for a name nobody
///     interned).
///   - `Minted { kind, n }`: an `IdFactory.next(kind)` id
///     `${instance}:${kind}:${n}` (nova core/id_factory.ts).
///
/// Bit layout (top 2 bits are 1, 2, or 3 so the inner value is never 0):
///   - tag 1 (`1 << 62`): `Genesis(i)` with `i` in bits 0..32
///   - tag 2 (`2 << 62`): `Named(i)` with `i` in bits 0..32
///   - tag 3 (`3 << 62`): `Minted { kind, n }` with kind code in bits 32..62, `n` in bits 0..32
#[derive(Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord)]
#[repr(transparent)]
pub struct Uuid(std::num::NonZeroU64);

/// Decoded form of a packed `Uuid`.
#[derive(Clone, Copy, PartialEq, Eq, Hash)]
pub enum UuidKind {
    Genesis(u32),
    Named(u32),
    Minted { kind: IdKind, n: u32 },
}

impl Uuid {
    const TAG_GENESIS: u64 = 1u64 << 62;
    const TAG_NAMED: u64 = 2u64 << 62;
    const TAG_MINTED: u64 = 3u64 << 62;

    #[allow(non_snake_case)]
    #[inline(always)]
    pub const fn Genesis(i: u32) -> Uuid {
        // SAFETY: TAG_GENESIS is non-zero.
        Uuid(unsafe { std::num::NonZeroU64::new_unchecked(Self::TAG_GENESIS | i as u64) })
    }
    #[allow(non_snake_case)]
    #[inline(always)]
    pub const fn Named(i: u32) -> Uuid {
        // SAFETY: TAG_NAMED is non-zero.
        Uuid(unsafe { std::num::NonZeroU64::new_unchecked(Self::TAG_NAMED | i as u64) })
    }
    #[inline(always)]
    pub const fn minted(kind: IdKind, n: u32) -> Uuid {
        let k: u64 = match kind {
            IdKind::Entity => 0,
            IdKind::Projectile => 1,
            IdKind::Beam => 2,
            IdKind::Blast => 3,
            IdKind::ShipExplosion => 4,
            IdKind::Other(x) => 5 + x.0 as u64,
        };
        // SAFETY: TAG_MINTED is non-zero.
        Uuid(unsafe { std::num::NonZeroU64::new_unchecked(Self::TAG_MINTED | (k << 32) | n as u64) })
    }
    #[inline(always)]
    pub const fn kind(self) -> UuidKind {
        let v = self.0.get();
        let low = v as u32;
        match v >> 62 {
            1 => UuidKind::Genesis(low),
            2 => UuidKind::Named(low),
            _ => {
                let k = ((v >> 32) & 0x3FFF_FFFF) as u32;
                let kind = match k {
                    0 => IdKind::Entity,
                    1 => IdKind::Projectile,
                    2 => IdKind::Beam,
                    3 => IdKind::Blast,
                    4 => IdKind::ShipExplosion,
                    x => IdKind::Other(KindNo(x - 5)),
                };
                UuidKind::Minted { kind, n: low }
            }
        }
    }
    /// A unique non-zero u64 for the uuid (the `UuidIndex` key).
    #[inline(always)]
    pub const fn key(self) -> u64 {
        self.0.get()
    }
    /// Reconstructs a `Uuid` from `Uuid::key()`.
    #[inline(always)]
    pub fn from_key(k: u64) -> Uuid {
        debug_assert!(k != 0 && (k >> 62) != 0);
        // SAFETY: `k` came from `Uuid::key()`, which is a `NonZeroU64`.
        Uuid(unsafe { std::num::NonZeroU64::new_unchecked(k) })
    }
}

/// (Its table's number is noted: crate::reused.)
impl std::fmt::Debug for UuidKind {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            // (By name: alike in a room that was loaded with it and in one where it came later.)
            UuidKind::Genesis(i) => match crate::reused::genesis(*i as usize) {
                Some(s) => write!(f, "Named({})", s),
                None => f.debug_tuple("Genesis").field(i).finish(),
            },
            UuidKind::Named(i) => {
                crate::reused::met(NameNo::TABLE, *i as usize);
                match crate::reused::text(NameNo::TABLE, *i as usize) {
                    Some(s) => write!(f, "Named({})", s),
                    None => f.debug_tuple("Named").field(i).finish(),
                }
            }
            UuidKind::Minted { kind, n } if crate::reused::by_name() => {
                // (`KindNo`'s notes itself, and prints its row.)
                let kind = match kind {
                    IdKind::Other(k) => format!("{k:?}"),
                    k => k.as_str().to_string(),
                };
                write!(f, "Named({})", crate::reused::minted(&kind, *n as u64).unwrap_or_default())
            }
            UuidKind::Minted { kind, n } => f.debug_struct("Minted").field("kind", kind).field("n", n).finish(),
        }
    }
}

impl std::fmt::Debug for Uuid {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        std::fmt::Debug::fmt(&self.kind(), f)
    }
}

/// The `kind` strings IdFactory is called with in the slice. Add variants as
/// systems need them; `as_str` must give the exact TS string.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub enum IdKind {
    Entity,
    Projectile,
    Beam,
    /// ProjectileBlastSystem's `ids.next('blast')`.
    Blast,
    /// ShipExplosionBlastSystem's `ids.next('shipExplosion')`.
    ShipExplosion,
    /// Any other kind string (e.g. `bay:<owner>`): index into
    /// `Data::id_kinds`, interned at load (`Data::intern_kind`).
    Other(KindNo),
}

impl IdKind {
    pub fn as_str(self) -> &'static str {
        match self {
            IdKind::Entity => "entity",
            IdKind::Projectile => "projectile",
            IdKind::Beam => "beam",
            IdKind::Blast => "blast",
            IdKind::ShipExplosion => "shipExplosion",
            IdKind::Other(_) => panic!("IdKind::Other is formatted through Data::kind_str"),
        }
    }
}

/// `nova_ecs/src/plugins/time_plugin.ts` `Time` (fixed-timestep branch).
#[derive(Clone, Copy, Debug, PartialEq, Default)]
pub struct Time {
    pub time: f64,
    pub delta_s: f64,
    pub delta_ms: f64,
    pub frame: f64,
}

#[derive(Clone, Copy, Debug)]
pub struct Entity {
    pub uuid: Uuid,
    /// TS `Entity.insertionOrder`; monotonically increasing per insert.
    pub insertion_order: u64,
    pub c: Components,
}

#[derive(Debug)]
pub struct World {
    pub time: Time,
    pub fixed_delta_ms: f64,
    pub rng: Random,
    /// `IdFactory` count.
    pub id_counter: u32,
    /// Next TS insertionOrder to hand out.
    pub next_insertion: u64,
    pub entities: Vec<Entity>,
    /// Component groups (crate::groups), one side table each, referenced
    /// by handles in `Components`.
    pub ship_parts: SlotTable<ShipParts>,
    pub ship_status: SlotTable<ShipStatus>,
    pub projectile_extra: SlotTable<ProjectileExtra>,
    pub travel: SlotTable<TravelState>,
    pub world_entity: SlotTable<WorldEntityState>,
    pub npc_extra: SlotTable<NpcExtra>,
    pub escort: SlotTable<crate::systems::escorts::EscortState>,
    // ---- player track
    pub player: SlotTable<PlayerState>,
    // ---- player-escorts track
    pub fleet: SlotTable<FleetState>,
    /// The entries of every player's AggressionComponent, each player's in
    /// Map order (crate::systems::player::aggression).
    pub aggression: Vec<crate::systems::player::aggression::Entry>,
    /// The FuelHaggle and MercyHaggle components' entries, in Map order
    /// (crate::systems::player::hail).
    pub haggles: Vec<crate::systems::player::hail::Haggle>,
    /// Ships that the engine turned away, in the order it did (crate::systems::player::turned_away).
    pub turned_away: Vec<crate::systems::player::turned_away::Row>,
    /// TS `ShipControlTickComponent`s: the players whose controls this
    /// tick's inputs touched, in the order they did. Filled by
    /// `player::input::apply_records`, emptied as the step starts: like
    /// `events`, always empty between ticks.
    pub control_ticks: Vec<crate::systems::player::ControlTick>,
    // ---- missions track
    pub mission: SlotTable<crate::systems::missions::MissionState>,
    /// What the players' ships carry of their pilots
    /// (crate::systems::reputation), in no order that shows.
    pub pilots: Vec<crate::systems::reputation::Pilot>,
    /// What the room can hold (crate::flags).
    pub flags: crate::flags::Flags,
    /// uuid -> insertion order of the live entities: derived state (not in
    /// snapshots, rebuilt by `restore_from`), see `UuidIndex`.
    pub uuid_index: UuidIndex,
    /// The entities by kind: derived state like `uuid_index`.
    pub kinds: KindIndex,
    /// What the room's rules allow in this step: derived, and made anew as each begins (crate::rules).
    pub in_force: crate::rules::InForce,
    /// Tombstones in `entities` (see `remove_at`, `compact_when_due`).
    pub removed: u32,
    /// Pending events. Always empty between ticks (TS invariant: snapshots
    /// are taken between steps when the queue is empty).
    pub events: Vec<Event>,
    // ---- the room's, not the simulation's: in no snapshot, and in no digest
    /// Why its tick is void, if it is (crate::fault).
    pub fault: Option<String>,
    /// Events for the display (crate::outbox).
    pub outbox: crate::outbox::Outbox,
}

/// uuid -> `insertion_order` for the live entities (TS `world.entities`
/// is a Map by uuid string). An open-addressing table (linear probing,
/// backward-shift deletion) with a fixed hash: never iterated, so its
/// layout is never observable. `World::index_of` looks the insertion order
/// up here, then finds it in `orders`, the insertion orders of `entities`
/// (always ascending: a new or re-inserted uuid is appended with the next
/// order; compaction keeps order). Derived state: kept in step by
/// `insert`/`remove_at`/`compact`, rebuilt by `restore_from`, never
/// snapshotted.
#[derive(Clone, Default)]
pub struct UuidIndex {
    buckets: Vec<Bucket>,
    len: usize,
    /// `entities[i].insertion_order`, by i (tombstones included).
    orders: Vec<u64>,
}

#[derive(Clone, Default)]
struct Bucket {
    /// `Uuid::key` (always non-zero); 0 = empty bucket.
    key: u64,
    order: u64,
    /// The entity's last known index in `entities` (a hint, checked against
    /// `orders` at every use; compaction only ever lowers an index).
    hint: std::cell::Cell<u32>,
}

/// The contents (sorted (key, order) pairs), not the bucket layout,
/// which depends on history: a restored world's rebuilt table holds the
/// same pairs in other buckets (verify_roundtrip compares Debug output).
impl std::fmt::Debug for UuidIndex {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        let mut pairs: Vec<(u64, u64)> = self.buckets.iter().filter(|b| b.key != 0).map(|b| (b.key, b.order)).collect();
        pairs.sort_unstable();
        write!(f, "UuidIndex {{ len: {}, pairs: {:?} }}", self.len, pairs)
    }
}

impl UuidIndex {
    #[inline]
    fn hash(k: u64) -> u64 {
        // Fibonacci hashing: the keys are dense small integers under a few
        // high tag bits.
        k.wrapping_mul(0x9e37_79b9_7f4a_7c15) >> 32
    }
    /// The index in `entities` of the live entity `u`.
    #[inline(always)]
    fn find(&self, u: Uuid) -> Option<usize> {
        if self.buckets.is_empty() {
            return None;
        }
        let k = u.key();
        let m = self.buckets.len() - 1;
        let mut i = Self::hash(k) as usize & m;
        let b = loop {
            let b = &self.buckets[i];
            if b.key == k {
                break b;
            }
            if b.key == 0 {
                return None;
            }
            i = (i + 1) & m;
        };
        let h = b.hint.get() as usize;
        if self.orders.get(h) == Some(&b.order) {
            return Some(h);
        }
        let at = self.search(b.order, h);
        b.hint.set(at as u32);
        Some(at)
    }
    /// Where `order` is in `orders`, from a stale hint: a few entities
    /// before it were removed since, so it is usually a few places down.
    fn search(&self, order: u64, hint: usize) -> usize {
        let mut i = hint.min(self.orders.len());
        for _ in 0..2 * COMPACT_AT {
            if i == 0 {
                break;
            }
            i -= 1;
            if self.orders[i] == order {
                return i;
            }
        }
        self.orders.binary_search(&order).expect("the uuid table names a live entity")
    }
    /// Sets (or replaces) the uuid's insertion order; `at` is its index.
    fn insert(&mut self, u: Uuid, order: u64, at: usize) {
        if (self.len + 1) * 2 > self.buckets.len() {
            self.grow();
        }
        let k = u.key();
        let m = self.buckets.len() - 1;
        let mut i = Self::hash(k) as usize & m;
        while self.buckets[i].key != k {
            if self.buckets[i].key == 0 {
                self.len += 1;
                break;
            }
            i = (i + 1) & m;
        }
        self.buckets[i] = Bucket { key: k, order, hint: std::cell::Cell::new(at as u32) };
    }
    fn remove(&mut self, u: Uuid) {
        if self.buckets.is_empty() {
            return;
        }
        let k = u.key();
        let m = self.buckets.len() - 1;
        let mut i = Self::hash(k) as usize & m;
        loop {
            let bk = self.buckets[i].key;
            if bk == 0 {
                return;
            }
            if bk == k {
                break;
            }
            i = (i + 1) & m;
        }
        // Backward-shift deletion: pull later members of the run into the hole.
        let mut hole = i;
        let mut j = (i + 1) & m;
        loop {
            let bk = self.buckets[j].key;
            if bk == 0 {
                break;
            }
            let home = Self::hash(bk) as usize & m;
            // Movable unless its home lies cyclically in (hole, j].
            let in_range = if hole <= j { home > hole && home <= j } else { home > hole || home <= j };
            if !in_range {
                self.buckets[hole] = self.buckets[j].clone();
                hole = j;
            }
            j = (j + 1) & m;
        }
        self.buckets[hole] = Bucket::default();
        self.len -= 1;
    }
    fn grow(&mut self) {
        let cap = (self.buckets.len() * 2).max(64);
        let old = std::mem::replace(&mut self.buckets, vec![Bucket::default(); cap]);
        let m = cap - 1;
        for b in old {
            if b.key != 0 {
                let mut i = Self::hash(b.key) as usize & m;
                while self.buckets[i].key != 0 {
                    i = (i + 1) & m;
                }
                self.buckets[i] = b;
            }
        }
    }
    /// Prepares the table for rebuilding from `n` live unique entities
    /// (reusing existing allocations while avoiding over-zeroing when the
    /// entity count shrank).
    pub(crate) fn prepare_rebuild(&mut self, n: usize) {
        let want = (n * 2).next_power_of_two().max(64);
        if self.buckets.len() < want {
            self.buckets.resize(want, Bucket::default());
        } else {
            self.buckets.truncate(want);
        }
        self.buckets.fill(Bucket::default());
        self.len = 0;
        self.orders.clear();
        if self.orders.capacity() < n {
            self.orders.reserve(n - self.orders.len());
        }
    }
    /// Inserts one unique live entity during a rebuild (after `prepare_rebuild`).
    #[inline(always)]
    pub(crate) fn insert_unique_unchecked(&mut self, u: Uuid, order: u64, at: usize) {
        self.orders.push(order);
        let k = u.key();
        let m = self.buckets.len() - 1;
        let mut i = Self::hash(k) as usize & m;
        while self.buckets[i].key != 0 {
            i = (i + 1) & m;
        }
        self.buckets[i] = Bucket { key: k, order, hint: std::cell::Cell::new(at as u32) };
        self.len += 1;
    }
    /// Rebuilds the table from the live entities (after a restore).
    pub fn rebuild(&mut self, entities: &[Entity]) {
        self.prepare_rebuild(entities.len());
        for (i, e) in entities.iter().enumerate() {
            if e.c.kind != Kind::Removed {
                self.insert_unique_unchecked(e.uuid, e.insertion_order, i);
            } else {
                self.orders.push(e.insertion_order);
            }
        }
    }
}

/// The indices in `World::entities` of the entities of each kind, in
/// ascending (insertion) order, so a system that acts on ships (or shots)
/// only visits those. Derived state: `insert` appends, `compact` and
/// `restore_from` rebuild, never snapshotted. Removing an entity leaves
/// its index until `compact`: it names a tombstone, which has no
/// components, exactly as in a loop over `entities`.
#[derive(Clone, Debug, Default)]
pub struct KindIndex {
    /// `Kind::Ship`: the only entities with a `ship`, `parts`, `status` or
    /// `travel` (checked by `insert`).
    pub ships: Vec<u32>,
    /// `Kind::Projectile`: the only entities with a `projectile` or
    /// `guidance` (checked by `insert`).
    pub shots: Vec<u32>,
    /// The `shots` that are guided or have a CollisionVulnerability (hence
    /// a hitbox, and Shield and Armor if any shot has them).
    pub missiles: Vec<u32>,
    /// The `shots` whose wëap has `prox_radius > 0.0` (`Components::has_prox_fuse`).
    pub prox_shots: Vec<u32>,
    /// `Kind::Beam`: live and tombstone beam entities in insertion order.
    pub beams: Vec<u32>,
    /// Every other kind: blasts and the world's own entities.
    pub rest: Vec<u32>,
    /// Live shots (`shots` without the tombstones).
    pub live_shots: u32,
    /// Live beams (`beams` without the tombstones).
    pub live_beams: u32,
    /// The tombstones since the last compaction.
    removed: Vec<u32>,
}

impl KindIndex {
    #[inline(always)]
    pub(crate) fn add(&mut self, i: usize, c: &Components) {
        let i = i as u32;
        match c.kind {
            Kind::Ship => self.ships.push(i),
            Kind::Projectile => {
                self.shots.push(i);
                self.live_shots += 1;
                if c.guidance || c.vulnerable_to.is_some() {
                    self.missiles.push(i);
                }
                if c.has_prox_fuse {
                    self.prox_shots.push(i);
                }
            }
            Kind::Beam => {
                self.beams.push(i);
                self.live_beams += 1;
            }
            Kind::Blast | Kind::World => self.rest.push(i),
            Kind::Removed => self.removed.push(i),
        }
    }
    /// Drops the (ascending) `removed` indices from every list and shifts
    /// the later ones down.
    fn drop_removed(&mut self, removed: &[u32]) {
        for list in [&mut self.ships, &mut self.shots, &mut self.missiles, &mut self.prox_shots, &mut self.beams, &mut self.rest] {
            let mut r = 0;
            list.retain_mut(|i| {
                while r < removed.len() && removed[r] < *i {
                    r += 1;
                }
                if r < removed.len() && removed[r] == *i {
                    return false;
                }
                *i -= r as u32;
                true
            });
        }
    }
    pub(crate) fn clear_for_rebuild(&mut self) {
        self.removed.clear();
        self.ships.clear();
        self.shots.clear();
        self.missiles.clear();
        self.prox_shots.clear();
        self.beams.clear();
        self.rest.clear();
        self.live_shots = 0;
        self.live_beams = 0;
    }
    fn rebuild(&mut self, entities: &[Entity]) {
        self.clear_for_rebuild();
        for (i, e) in entities.iter().enumerate() {
            self.add(i, &e.c);
        }
    }
}

/// `World::compact_when_due`.
const COMPACT_AT: u32 = 16;

impl World {
    /// Rebuilds the derived indices (`uuid_index`, `kinds`) from `entities`.
    pub fn reindex(&mut self) {
        self.uuid_index.rebuild(&self.entities);
        self.kinds.rebuild(&self.entities);
    }

    /// An empty world (tables and index empty).
    pub fn new(time: Time, fixed_delta_ms: f64, rng: Random, id_counter: u32, next_insertion: u64) -> World {
        World {
            time, fixed_delta_ms, rng, id_counter, next_insertion,
            entities: Vec::new(),
            ship_parts: SlotTable::default(),
            ship_status: SlotTable::default(),
            projectile_extra: SlotTable::default(),
            travel: SlotTable::default(),
            world_entity: SlotTable::default(),
            npc_extra: SlotTable::default(),
            escort: SlotTable::default(),
            player: SlotTable::default(),
            fleet: SlotTable::default(),
            aggression: Vec::new(),
            haggles: Vec::new(),
            turned_away: Vec::new(),
            control_ticks: Vec::new(),
            mission: SlotTable::default(),
            pilots: Vec::new(),
            flags: Default::default(),
            uuid_index: UuidIndex::default(),
            kinds: KindIndex::default(),
            in_force: Default::default(),
            removed: 0,
            events: Vec::new(),
            fault: None,
            outbox: Default::default(),
        }
    }

    /// Index in `entities` of the live entity with this uuid (TS
    /// `world.entities.get(uuid)`). Never finds a tombstone.
    #[inline(always)]
    pub fn index_of(&self, uuid: Uuid) -> Option<usize> {
        let i = self.uuid_index.find(uuid)?;
        debug_assert!(self.entities[i].c.kind != Kind::Removed && self.entities[i].uuid == uuid);
        Some(i)
    }

    #[inline(always)]
    pub fn get(&self, uuid: Uuid) -> Option<&Entity> {
        self.index_of(uuid).map(|i| &self.entities[i])
    }

    #[inline]
    pub fn get_mut(&mut self, uuid: Uuid) -> Option<&mut Entity> {
        self.index_of(uuid).map(move |i| &mut self.entities[i])
    }

    /// TS `world.entities.set(uuid, entity)` of a uuid no live entity has (new, or
    /// deleted earlier, even in this step): it is appended with the next
    /// insertion order. Returns the entity's index.
    /// (But a uuid that the room gives itself may be there, if a pilot brought it back to a room opened anew. As in TS, what it had is lost.)
    pub fn insert(&mut self, uuid: Uuid, c: Components) -> usize {
        debug_assert!(self.index_of(uuid).is_none() || matches!(uuid.kind(), UuidKind::Minted { .. }), "{:?} is there: insert_or_replace", uuid);
        self.insert_or_replace(uuid, c)
    }

    /// `insert`, or, of a live uuid: `c` REPLACES what is there. It keeps its
    /// position and insertion order (EntityMap.set). All else the old entity
    /// had goes: every group with its lists (oütfs, hold, route, jump, owed
    /// strings, payroll, missions and their ships), and the rows the World keeps
    /// by its uuid (`haggles` of a ship; `aggression` and `pilots` of a pilot).
    /// Whatever is to stay has to be copied out first.
    pub fn insert_or_replace(&mut self, uuid: Uuid, c: Components) -> usize {
        assert!((c.kind == Kind::Ship || (c.ship.is_none() && c.parts.is_none() && c.status.is_none() && c.travel.is_none()
            && c.npc_extra.is_none() && c.escort.is_none() && c.player.is_none() && c.fleet.is_none() && c.mission.is_none()))
            && (c.kind == Kind::Projectile || (c.projectile.is_none() && !c.guidance && !c.has_prox_fuse))
            && (c.kind != Kind::Projectile || (c.animation.is_none() && c.disabled.is_none() && c.exploding.is_none()
                && !c.death_ai && c.govt.is_none())),
            "components of another kind (KindIndex)");
        if let Some(i) = self.index_of(uuid) {
            self.free_groups(i);
            // (A ship for a ship: the lists stay as they are, tombstones too, for a system may be on its way through them.)
            let stays = self.entities[i].c.kind == Kind::Ship && c.kind == Kind::Ship;
            self.entities[i].c = c;
            if !stays {
                self.kinds.rebuild(&self.entities);
            }
            return i;
        }
        let insertion_order = self.next_insertion;
        self.next_insertion += 1;
        self.kinds.add(self.entities.len(), &c);
        self.entities.push(Entity { uuid, insertion_order, c });
        let i = self.entities.len() - 1;
        self.uuid_index.insert(uuid, insertion_order, i);
        self.uuid_index.orders.push(insertion_order);
        i
    }

    /// `insert` for an entity with ship parts (genesis ships): allocates
    /// its `ship_parts` slot.
    /// `parts`: with their lists, if any is too long to be inline, in
    /// `ship_parts.spill` already.
    pub fn insert_with_parts(&mut self, uuid: Uuid, mut c: Components, parts: ShipParts) -> usize {
        debug_assert!(c.parts.is_none());
        if !parts.is_empty() {
            c.parts = Some(self.ship_parts.alloc(parts));
        }
        self.insert(uuid, c)
    }

    /// `insert_with_parts` of a copy of `parts`, whose lists are in `from`.
    pub fn insert_parts_of(&mut self, uuid: Uuid, c: Components, parts: &ShipParts, from: &crate::spill::Spill) -> usize {
        let parts = parts.dup(from, &mut self.ship_parts.spill);
        self.insert_with_parts(uuid, c, parts)
    }

    /// The lists of the ship parts that are not inline.
    #[inline(always)]
    pub fn spill(&self) -> &crate::spill::Spill {
        &self.ship_parts.spill
    }

    /// The entries of ship parts' OutfitsState (or Cargo) become `v`.
    pub fn set_outfits(&mut self, h: Slot, v: &[(u16, f64)]) {
        let (p, s) = self.ship_parts.split(h);
        p.outfits.get_or_insert(crate::components::Outfits::EMPTY).set(v, &mut s.counts);
    }
    pub fn set_cargo(&mut self, h: Slot, v: &[(crate::reused::CargoKey, f64)]) {
        let (p, s) = self.ship_parts.split(h);
        p.cargo.get_or_insert(crate::components::Cargo::EMPTY).set(v, &mut s.cargo);
    }

    /// Whether the pools hold exactly the lists in use: none that nobody owns, none with two
    /// owners, none owned and free, and each list in the form its length says. The owner of a
    /// list is a group, so the same is asked of those: each slot is one entity's, or free and
    /// empty. May be asked at any time: after an input, a step, a restore, or in the middle of
    /// a step (but where a system has taken a table out).
    pub fn check_lists(&self) -> Result<(), String> {
        fn owned<G: Group>(w: &World, table: &SlotTable<G>) -> Result<(), String> {
            table.check_slots(w.entities.iter().filter_map(|e| G::handle(&e.c)))
        }
        macro_rules! tables {
            ($($table:ident),*) => { $(
                self.$table.check_lists().and_then(|_| owned(self, &self.$table)).map_err(|e| format!("{}: {}", stringify!($table), e))?;
            )* };
        }
        tables!(ship_parts, ship_status, projectile_extra, travel, world_entity, npc_extra, escort, player, fleet, mission);
        Ok(())
    }
    /// Shows `see` every list of every group, with its entity.
    pub fn each_list(&self, mut see: impl FnMut(Uuid, crate::spill::Seen)) {
        fn of<G: Group>(w: &World, e: &Entity, see: &mut impl FnMut(Uuid, crate::spill::Seen)) {
            if let Some(g) = w.group::<G>(&e.c) {
                g.lists("", &G::table(w).spill, &mut |l| see(e.uuid, l));
            }
        }
        for e in self.live() {
            of::<ShipParts>(self, e, &mut see);
            of::<WorldEntityState>(self, e, &mut see);
            of::<PlayerState>(self, e, &mut see);
            of::<FleetState>(self, e, &mut see);
            of::<crate::systems::missions::MissionState>(self, e, &mut see);
        }
    }
    /// For tests: every list in another place of new pools, unused lists between them, the
    /// free ones in an odd order. Nobody may see it, now or later.
    pub fn shuffle_lists(&mut self, k: usize) {
        macro_rules! tables {
            ($($table:ident),*) => { $(self.$table.shuffle_lists(k);)* };
        }
        tables!(ship_parts, ship_status, projectile_extra, travel, world_entity, npc_extra, escort, player, fleet, mission);
    }
    /// Lists there are in the pools, and the bytes these take.
    pub fn spilled(&self) -> (usize, usize) {
        macro_rules! tables {
            ($($table:ident),*) => {
                [$((self.$table.spill.used(), self.$table.spill.bytes())),*]
            };
        }
        use crate::spill::Pools;
        tables!(ship_parts, ship_status, projectile_extra, travel, world_entity, npc_extra, escort, player, fleet, mission)
            .into_iter().fold((0, 0), |a, b| (a.0 + b.0, a.1 + b.1))
    }

    /// `group_mut`, and what its lists spill into.
    #[inline]
    pub fn group_split<G: Group>(&mut self, i: usize) -> Option<(&mut G, &mut G::Pool)> {
        let h = G::handle(&self.entities[i].c)?;
        Some(G::table_mut(self).split(h))
    }
    /// `group_or_insert`, and what its lists spill into.
    pub fn group_or_insert_split<G: Group>(&mut self, i: usize) -> (&mut G, &mut G::Pool) {
        self.group_or_insert::<G>(i);
        self.group_split(i).unwrap()
    }

    // ---- player track
    /// `insert_or_replace` of a copy of `from`'s entity at `k`, its groups and lists
    /// included. (Not what `from` keeps by its uuid: `copy_rows`.)
    pub fn insert_copy(&mut self, uuid: Uuid, from: &World, k: usize) -> usize {
        fn copy<G: Group>(w: &mut World, i: usize, from: &World, c: &Components) {
            if let Some(g) = from.group::<G>(c) {
                let own = g.dup(&G::table(from).spill, &mut G::table_mut(w).spill);
                *w.group_or_insert::<G>(i) = own;
            }
        }
        let src = from.entities[k].c;
        let i = self.insert_or_replace(uuid, Components { parts: None, status: None, extra: None, travel: None, world_entity: None,
            npc_extra: None, escort: None, player: None, fleet: None, mission: None, ..src });
        copy::<ShipParts>(self, i, from, &src);
        copy::<ShipStatus>(self, i, from, &src);
        copy::<ProjectileExtra>(self, i, from, &src);
        copy::<TravelState>(self, i, from, &src);
        copy::<WorldEntityState>(self, i, from, &src);
        copy::<NpcExtra>(self, i, from, &src);
        copy::<crate::systems::escorts::EscortState>(self, i, from, &src);
        copy::<PlayerState>(self, i, from, &src);
        copy::<crate::systems::missions::MissionState>(self, i, from, &src); // missions track
        copy::<FleetState>(self, i, from, &src);
        i
    }
    /// What `from` keeps by its entities' uuids, added to what this keeps.
    pub fn copy_rows(&mut self, from: &World) {
        self.pilots.extend_from_slice(&from.pilots); // missions track
        self.aggression.extend_from_slice(&from.aggression);
        self.haggles.extend_from_slice(&from.haggles);
    }

    /// The entity's group `G`, if it has one.
    #[inline]
    pub fn group<G: Group>(&self, c: &Components) -> Option<&G> {
        G::handle(c).map(|h| G::table(self).get(h))
    }

    /// The group `G` of the entity at index `i`, if it has one.
    #[inline]
    pub fn group_mut<G: Group>(&mut self, i: usize) -> Option<&mut G> {
        let h = G::handle(&self.entities[i].c)?;
        Some(G::table_mut(self).get_mut(h))
    }

    /// The group `G` of the entity at index `i`, allocated (all `None`)
    /// on first use.
    pub fn group_or_insert<G: Group>(&mut self, i: usize) -> &mut G {
        let h = match G::handle(&self.entities[i].c) {
            Some(h) => h,
            None => {
                let h = G::table_mut(self).alloc(G::EMPTY);
                *G::handle_mut(&mut self.entities[i].c) = Some(h);
                h
            }
        };
        G::table_mut(self).get_mut(h)
    }

    pub(crate) fn free_group<G: Group>(&mut self, i: usize) {
        if let Some(h) = G::handle_mut(&mut self.entities[i].c).take() {
            G::table_mut(self).free(h);
        }
    }

    /// The components of the ship at `i`, which another one is about to replace, with its groups, which stay as they are until
    /// `free_gone`: a tombstone that can still be read (`Kind::Removed`). It is no pilot's.
    pub(crate) fn take_gone(&mut self, i: usize) -> Components {
        let c = &mut self.entities[i].c;
        debug_assert!(c.kind == Kind::Ship && c.player.is_none(), "a pilot's ship has no id of the room's");
        let gone = Components { kind: Kind::Removed, ..*c };
        (c.parts, c.status, c.extra, c.travel, c.world_entity, c.npc_extra, c.escort, c.fleet, c.mission) = Default::default();
        gone
    }
    pub(crate) fn free_gone(&mut self, mut c: Components) {
        fn free<G: Group>(w: &mut World, c: &mut Components) {
            if let Some(h) = G::handle_mut(c).take() {
                G::table_mut(w).free(h);
            }
        }
        let c = &mut c;
        free::<ShipParts>(self, c);
        free::<ShipStatus>(self, c);
        free::<ProjectileExtra>(self, c);
        free::<TravelState>(self, c);
        free::<WorldEntityState>(self, c);
        free::<NpcExtra>(self, c);
        free::<crate::systems::escorts::EscortState>(self, c);
        free::<FleetState>(self, c);
        free::<crate::systems::missions::MissionState>(self, c);
    }

    /// Frees every group of the entity at `i` (its handles become None).
    fn free_groups(&mut self, i: usize) {
        self.free_group::<ShipParts>(i);
        self.free_group::<ShipStatus>(i);
        self.free_group::<ProjectileExtra>(i);
        self.free_group::<TravelState>(i);
        self.free_group::<WorldEntityState>(i);
        self.free_group::<NpcExtra>(i);
        self.free_group::<crate::systems::escorts::EscortState>(i);
        if !self.haggles.is_empty() { // player track
            let uuid = self.entities[i].uuid;
            self.haggles.retain(|h| h.ship != uuid);
        }
        self.free_group::<FleetState>(i); // player-escorts track
        if self.entities[i].c.player.is_some() { // player track
            let uuid = self.entities[i].uuid;
            self.aggression.retain(|a| a.victim != uuid);
            self.pilots.retain(|p| p.uuid != uuid); // missions track
            self.free_group::<PlayerState>(i);
        }
        self.free_group::<crate::systems::missions::MissionState>(i);
    }

    /// TS `world.entities.delete(uuid)`.
    pub fn remove(&mut self, uuid: Uuid) -> bool {
        if let Some(i) = self.index_of(uuid) {
            self.remove_at(i);
            true
        } else {
            false
        }
    }

    /// Removes the entity at index `i` and frees its groups; the returned
    /// entity's group handles are cleared. The slot becomes a tombstone
    /// (`Kind::Removed`, no components: every system's component filter
    /// skips it, `index_of` does not find it) until `compact` drops it at
    /// the end of the step, so the others keep their order AND their
    /// indices for the rest of the step. (TS deletes from Maps in O(1); an
    /// order-keeping `Vec::remove` moved every later ~760-byte entity, ~1.3
    /// us per removal at 500 entities.)
    pub fn remove_at(&mut self, i: usize) -> Entity {
        debug_assert!(self.entities[i].c.kind != Kind::Removed, "remove of a tombstone");
        self.free_groups(i);
        let slot = &mut self.entities[i];
        let c = std::mem::replace(&mut slot.c, Components::new(Kind::Removed));
        let e = Entity { uuid: slot.uuid, insertion_order: slot.insertion_order, c };
        self.uuid_index.remove(e.uuid);
        self.kinds.removed.push(i as u32);
        self.kinds.live_shots -= (e.c.kind == Kind::Projectile) as u32;
        self.kinds.live_beams -= (e.c.kind == Kind::Beam) as u32;
        self.removed += 1;
        e
    }

    /// The live entities, in insertion order.
    #[inline]
    pub fn live(&self) -> impl Iterator<Item = &Entity> {
        self.entities.iter().filter(|e| e.c.kind != Kind::Removed)
    }

    /// Drops the tombstones once `COMPACT_AT` have gathered. `step` calls it
    /// last, so a world between steps may hold a few: every system skips
    /// them (they have no components), as does what reads a world from
    /// outside (`live`), and a snapshot leaves them out. Moving the rows
    /// down costs the same for one tombstone as for many.
    #[inline]
    pub fn compact_when_due(&mut self) {
        if self.removed >= COMPACT_AT {
            self.compact();
        }
    }

    /// Drops the tombstones (one order-keeping pass). Insertion orders do
    /// not change, so the uuid table stays valid.
    pub fn compact(&mut self) {
        if self.removed > 0 {
            // Move the runs of live entities between tombstones down in one
            // copy each, then shift the kind lists to match.
            self.kinds.removed.sort_unstable();
            let removed = std::mem::take(&mut self.kinds.removed);
            debug_assert_eq!(removed.len(), self.removed as usize);
            let len = self.entities.len();
            for (k, &at) in removed.iter().enumerate() {
                let next = removed.get(k + 1).map_or(len, |&n| n as usize);
                self.entities.copy_within(at as usize + 1..next, at as usize - k);
                self.uuid_index.orders.copy_within(at as usize + 1..next, at as usize - k);
            }
            self.entities.truncate(len - removed.len());
            self.uuid_index.orders.truncate(len - removed.len());
            self.kinds.drop_removed(&removed);
            self.kinds.removed = removed;
            self.kinds.removed.clear();
            self.removed = 0;
        }
    }

    /// The entity's ship parts, if it has any.
    #[inline]
    pub fn parts(&self, c: &Components) -> Option<&ShipParts> {
        self.group::<ShipParts>(c)
    }

    /// `IdFactory.next(kind)`. (After 2^32 ids the count starts over, where TS
    /// goes on: by then nothing is left of what had the first ones.)
    pub fn mint(&mut self, kind: IdKind) -> Uuid {
        let n = self.id_counter;
        self.id_counter = n.wrapping_add(1);
        Uuid::minted(kind, n)
    }

    /// Rollback snapshot: this world packed into `out` (compact: present
    /// components only; `crate::snapshot`), reusing `out`'s buffer.
    #[inline]
    pub fn snapshot_into(&self, out: &mut Snapshot) {
        crate::snapshot::encode(self, out);
    }

    /// One in a slot of a ring, which may be empty: `size` is that of the ring's last one, and then of this one.
    pub fn snapshot_in(&self, slot: &mut Option<Snapshot>, size: &mut usize) {
        let s = slot.get_or_insert_with(Snapshot::new);
        s.make_room(*size);
        self.snapshot_into(s);
        *size = s.len();
    }

    /// A new snapshot of this world.
    pub fn snapshot(&self) -> Snapshot {
        let mut s = Snapshot::new();
        self.snapshot_into(&mut s);
        s
    }

    /// Restore from a snapshot exactly, reusing this world's allocations.
    #[inline]
    pub fn restore_from(&mut self, snap: &Snapshot) {
        crate::snapshot::decode(self, snap);
    }
}

impl Clone for World {
    fn clone(&self) -> World {
        World {
            time: self.time,
            fixed_delta_ms: self.fixed_delta_ms,
            rng: self.rng,
            id_counter: self.id_counter,
            next_insertion: self.next_insertion,
            entities: self.entities.clone(),
            ship_parts: self.ship_parts.clone(),
            ship_status: self.ship_status.clone(),
            projectile_extra: self.projectile_extra.clone(),
            travel: self.travel.clone(),
            world_entity: self.world_entity.clone(),
            npc_extra: self.npc_extra.clone(),
            escort: self.escort.clone(),
            player: self.player.clone(),
            fleet: self.fleet.clone(),
            aggression: self.aggression.clone(),
            haggles: self.haggles.clone(),
            turned_away: self.turned_away.clone(),
            control_ticks: self.control_ticks.clone(),
            mission: self.mission.clone(),
            pilots: self.pilots.clone(),
            flags: self.flags,
            uuid_index: self.uuid_index.clone(),
            kinds: self.kinds.clone(),
            in_force: self.in_force,
            removed: self.removed,
            events: self.events.clone(),
            fault: self.fault.clone(),
            outbox: self.outbox.clone(),
        }
    }
    /// Field-wise so the Vecs reuse their allocations.
    fn clone_from(&mut self, s: &World) {
        self.time = s.time;
        self.fixed_delta_ms = s.fixed_delta_ms;
        self.rng = s.rng;
        self.id_counter = s.id_counter;
        self.next_insertion = s.next_insertion;
        self.flags = s.flags;
        copy_vec(&mut self.entities, &s.entities);
        self.ship_parts.copy_from(&s.ship_parts);
        self.ship_status.copy_from(&s.ship_status);
        self.projectile_extra.copy_from(&s.projectile_extra);
        self.travel.copy_from(&s.travel);
        self.world_entity.copy_from(&s.world_entity);
        self.npc_extra.copy_from(&s.npc_extra);
        self.escort.copy_from(&s.escort);
        self.player.copy_from(&s.player);
        self.fleet.copy_from(&s.fleet);
        copy_vec(&mut self.aggression, &s.aggression);
        copy_vec(&mut self.haggles, &s.haggles);
        copy_vec(&mut self.turned_away, &s.turned_away);
        self.control_ticks.clone_from(&s.control_ticks);
        self.mission.copy_from(&s.mission);
        self.pilots.clone_from(&s.pilots);
        self.uuid_index.clone_from(&s.uuid_index);
        self.kinds.clone_from(&s.kinds);
        self.in_force = s.in_force;
        self.removed = s.removed;
        self.events.clone_from(&s.events);
    }
}

/// `dst.clone_from(src)` for the snapshot ring, with bounded capacity: a
/// destination that must grow is reallocated to `len + len / 16`, not to
/// the doubled capacity `Vec`'s amortized growth gives (which left 360
/// snapshot slots ~60% larger than their contents at 200 ships).
#[inline]
pub(crate) fn copy_vec<T: Copy>(dst: &mut Vec<T>, src: &[T]) {
    if dst.capacity() < src.len() {
        dst.clear();
        dst.reserve_exact(src.len() + src.len() / 16);
    }
    dst.clear();
    dst.extend_from_slice(src);
}

/// `copy_vec` of what is not `Copy`: whoever calls it copies what the elements own too.
#[inline]
pub(crate) fn copy_raw<T: crate::groups::Raw>(dst: &mut Vec<T>, src: &[T]) {
    dst.clear();
    if dst.capacity() < src.len() {
        dst.reserve_exact(src.len() + src.len() / 16);
    }
    // SAFETY: room for `src.len()`, another allocation, and `T: Raw`.
    unsafe {
        std::ptr::copy_nonoverlapping(src.as_ptr(), dst.as_mut_ptr(), src.len());
        dst.set_len(src.len());
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::data::Data;

    fn ship() -> Components {
        Components::new(Kind::Ship)
    }

    fn order(w: &World) -> Vec<Uuid> {
        w.entities.iter().filter(|e| e.c.kind != Kind::Removed).map(|e| e.uuid).collect()
    }

    fn check_lookup(w: &World) {
        for (i, e) in w.entities.iter().enumerate() {
            if e.c.kind == Kind::Removed {
                assert_ne!(w.index_of(e.uuid), Some(i));
            } else {
                assert_eq!(w.index_of(e.uuid), Some(i), "{:?}", e.uuid);
            }
        }
    }

    /// TS EntityMap semantics: insertion order (not uuid order) is query
    /// order; set on a live uuid replaces in place; a deleted uuid set
    /// again is appended with a new insertion order.
    #[test]
    fn uuid_table_keeps_ts_insertion_order() {
        let mut d = Data { instance: "nova:128".into(), genesis_names: vec!["ship0".into(), "ship1".into()],
            ..Default::default() };
        let spawner = d.intern("npc spawner");
        let planet = d.intern("planet 128");
        let bay = d.intern_kind("bay:ship1");
        assert_eq!(d.intern("planet 128"), planet);
        assert_eq!(d.intern("ship1"), Uuid::Genesis(1));
        assert_eq!(d.named("npc spawner"), spawner);
        assert_eq!(d.intern_kind("bay:ship1"), bay);
        assert_eq!(d.intern_kind("projectile"), IdKind::Projectile);

        let mut w = World::new(Time::default(), 1000.0 / 60.0, Random::new(1), 0, 0);
        // Out of uuid order on purpose: minted, named, genesis interleaved.
        let m0 = w.mint(IdKind::Projectile);
        let m1 = w.mint(bay);
        w.insert(planet, ship());
        w.insert(m1, ship());
        w.insert(Uuid::Genesis(1), ship());
        w.insert(spawner, ship());
        w.insert(m0, ship());
        w.insert(Uuid::Genesis(0), ship());
        assert_eq!(order(&w), [planet, m1, Uuid::Genesis(1), spawner, m0, Uuid::Genesis(0)]);
        check_lookup(&w);

        // Replace keeps position and insertion order, frees the old groups.
        let before = w.entities[2].insertion_order;
        let mut c = ship();
        c.parts = Some(w.ship_parts.alloc(ShipParts { jamming: Some([1.0; 4]), ..ShipParts::EMPTY }));
        let i = w.insert_or_replace(Uuid::Genesis(1), c);
        assert_eq!(i, 2);
        assert_eq!(w.entities[2].insertion_order, before);
        let mut c = ship();
        c.exploding = Some(1.0);
        assert_eq!(w.insert_or_replace(Uuid::Genesis(1), c), 2);
        assert_eq!(w.entities[2].c.parts, None);
        assert_eq!(w.ship_parts.free_list(), &[Slot::new(0)]);
        check_lookup(&w);

        // Delete then re-insert (same step): appended with a new order.
        let i = w.index_of(m1).unwrap();
        w.remove_at(i);
        assert_eq!(w.index_of(m1), None);
        check_lookup(&w);
        let j = w.insert(m1, ship());
        assert_eq!(j, w.entities.len() - 1);
        assert_eq!(order(&w), [planet, Uuid::Genesis(1), spawner, m0, Uuid::Genesis(0), m1]);
        check_lookup(&w);
        w.compact();
        check_lookup(&w);

        // Many inserts and removes (table growth, backward-shift delete).
        let mut minted = Vec::new();
        for k in 0..500 {
            let u = w.mint(if k % 3 == 0 { bay } else { IdKind::Blast });
            w.insert(u, ship());
            minted.push(u);
        }
        for (k, u) in minted.iter().enumerate() {
            if k % 2 == 1 {
                w.remove(*u);
            }
        }
        w.compact();
        check_lookup(&w);
        assert_eq!(w.uuid_index.len, w.entities.len());

        // After a restore into a different world, lookups still work.
        let s = w.snapshot();
        let mut other = World::new(Time::default(), 1.0, Random::new(2), 0, 0);
        other.insert(Uuid::Genesis(0), ship());
        other.restore_from(&s);
        check_lookup(&other);
        assert_eq!(order(&other), order(&w));
        for u in &minted {
            assert_eq!(other.index_of(*u), w.index_of(*u));
        }

        // Digest order is uuid STRING order, Named included.
        let mut all: Vec<Uuid> = order(&w);
        all.sort_by(|a, b| d.uuid_cmp(*a, *b));
        let mut strs: Vec<String> = order(&w).iter().map(|u| d.format_uuid(*u)).collect();
        strs.sort();
        assert_eq!(all.iter().map(|u| d.format_uuid(*u)).collect::<Vec<_>>(), strs);
        assert_eq!(d.format_uuid(m1), "nova:128:bay:ship1:1");
        assert_eq!(d.format_uuid(planet), "planet 128");
    }

    /// uuid strings compare like JS strings (UTF-16 code units), also for
    /// characters above U+FFFF.
    #[test]
    fn uuid_cmp_utf16_order() {
        let mut d = Data::default();
        let a = d.intern("\u{FF61}");
        let b = d.intern("\u{1F600}");
        assert!(d.astral_uuids);
        // UTF-8: U+FF61 < U+1F600; UTF-16: 0xFF61 > 0xD83D.
        assert_eq!(d.uuid_cmp(a, b), std::cmp::Ordering::Greater);
    }
}
