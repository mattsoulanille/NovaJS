//! Component groups: side tables of components that co-occur on one kind of
//! entity (rust/README.md "State layout for the full simulation",
//! decision 4). A group is a struct of `Option` fields kept in a
//! `SlotTable<G>` in the World and referenced by an `Option<u32>` handle in
//! `Components`. Projectiles do not pay for ship state, ships do not pay
//! for travel state, and each wave-2 track adds fields only to its own
//! group:
//!
//! | group | handle | owner (wave 2) |
//! |---|---|---|
//! | `ShipParts` (components.rs) | `Components::parts` | ship state (fuel, energy, cargo, outfits, ShipPhysics); AI's `npc` lives here already |
//! | `ShipStatus` | `Components::status` | combat remainder (ionization, cloak, PD, bays on the carrier) |
//! | `ProjectileExtra` | `Components::extra` | combat remainder (beams, bay fighters' shot state, PD shots) |
//! | `TravelState` | `Components::travel` | travel and spawn (jumps, arrivals, departures, landing) |
//! | `NpcExtra` | `Components::npc_extra` | full NPC AI (ai2 stage): the rare NpcState keys and AI components |
//! | `EscortState` (systems/escorts.rs) | `Components::escort` | escorts: formation, order, bay fighter state |
//! | `PlayerState` | `Components::player` | player ship: held controls, secondary, turret aim, credits (crate::systems::player) |
//! | `MissionState` (systems/missions/state.rs) | `Components::mission` | missions: a mission ship's tag and jump-in, its owner's missions and credits |
//! | `FleetState` | `Components::fleet` | a player's escorts: marker, identity, landing; payroll and orders (crate::systems::player_escorts) |
//! | `WorldEntityState` | `Components::world_entity` | travel and spawn (planets, spawner, singletons) |
//!
//! **Adding a field to a group** (the generated ones below): add
//! `name: Type,` inside its `opt_group!` block. The field becomes
//! `pub name: Option<Type>`; the snapshot codec (one u32 mask word per
//! group, then each present field copied raw, or a bit when it equals the
//! twin's: crate::snapshot) and `EMPTY` follow from the
//! macro. At most 32 fields per group. `Type` must be `Copy` with no
//! pointers and needs a `Same` impl (`impl Same for Type {}` = always
//! stored raw); or a list with no largest size (`crate::spill::List`, whose
//! entries are stored after their number); or a struct with such a list in it
//! (`owns_by_field!` and `field_by_field!`). Then add a digest encoder reading it through `View` (the
//! group's field is already there) if TS serializer-registers it, and its
//! trace fields.
//!
//! **Allocating a group on an entity:** `World::group_or_insert::<G>(i)`
//! (allocates an all-`None` group on first use) then set the field;
//! `World::group::<G>(&c)` / `World::group_mut::<G>(i)` read and write.
//! `World::remove_at` frees every group of the removed entity. A group
//! whose fields are all `None` is invisible to TS (no component), so it
//! is never freed early; only removal frees it.

use crate::components::{Blast, Components, ShipParts};
use crate::snapshot::{Rd, Same, Wr};
use crate::spill::{owns_by_field, FleetSpill, Has, Item, List, Owns, PlayerSpill, Pools, Spill, WorldEntitySpill};
use crate::systems::bays::BayFighter;
use crate::systems::escorts::{EscortCommand, EscortState};
use crate::systems::formation::Formation;
use crate::world::World;

/// Compact 4-byte handle into a `SlotTable<G>` (`Option<Slot>` is also 4
/// bytes via `NonZeroU32` niche, cutting 40 bytes from every `Components`).
#[derive(Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord)]
#[repr(transparent)]
pub struct Slot(std::num::NonZeroU32);

impl Slot {
    #[inline(always)]
    pub fn new(i: u32) -> Slot {
        Slot(std::num::NonZeroU32::new(i.checked_add(1).expect("slot table overflow")).unwrap())
    }
    #[inline(always)]
    pub const fn raw(self) -> u32 {
        self.0.get() - 1
    }
    #[inline(always)]
    pub const fn index(self) -> usize {
        (self.0.get() - 1) as usize
    }
}

impl std::fmt::Debug for Slot {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        std::fmt::Debug::fmt(&self.raw(), f)
    }
}

/// A side table with a free list: slot handles are `Slot` (`NonZeroU32`). Freed
/// slots hold `G::EMPTY` (the snapshot codec relies on it) and are reused LIFO.
/// Which slot an entity gets is never observable: only its own entity refers to
/// it.
pub struct SlotTable<G: Group> {
    slots: Vec<G>,
    free: Vec<Slot>,
    /// The groups' lists that are too long for them (crate::spill).
    pub spill: G::Pool,
}

impl<G: Group> std::fmt::Debug for SlotTable<G> {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        let slots: Vec<Whole<G>> = self.slots.iter().map(|g| Whole(g, &self.spill)).collect();
        f.debug_struct("SlotTable").field("slots", &slots).field("free", &self.free).finish()
    }
}

/// `Debug` of a group with its lists' contents, wherever these are: the text says neither
/// which list of a pool it is nor that it is in one.
pub struct Whole<'a, G: Group>(pub &'a G, pub &'a G::Pool);

impl<G: Group> std::fmt::Debug for Whole<'_, G> {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        let pretty = f.alternate();
        let text = |x: &dyn std::fmt::Debug| if pretty { format!("{:#?}", x) } else { format!("{:?}", x) };
        let mut s = text(self.0);
        self.0.lists("", self.1, &mut |l| {
            let Some(at) = l.at else { return };
            let there = s.find(&crate::spill::mark(l.of, at)).expect("a list of the group's own");
            // (As if printed there: one level deeper than the line it is in.)
            let line = &s[s[..there].rfind('\n').map_or(0, |n| n + 1)..there];
            let indent = " ".repeat(line.len() - line.trim_start().len());
            let entries = text(l.entries).replace('\n', &format!("\n{}", indent));
            s.replace_range(there..there + crate::spill::mark(l.of, at).len(), &entries);
        });
        f.write_str(&s)
    }
}

impl<G: Group> Default for SlotTable<G> {
    fn default() -> Self {
        SlotTable { slots: Vec::new(), free: Vec::new(), spill: Default::default() }
    }
}

impl<G: Group> Clone for SlotTable<G> {
    fn clone(&self) -> Self {
        let mut t = Self::default();
        t.copy_from(self);
        t
    }
}

impl<G: Group> SlotTable<G> {
    /// Stores `g`, whose lists are in this table's `spill`, in a free slot (or a
    /// new one) and returns its handle.
    pub fn alloc(&mut self, g: G) -> Slot {
        match self.free.pop() {
            Some(s) => {
                self.slots[s.index()] = g;
                s
            }
            None => {
                let s = Slot::new(self.slots.len() as u32);
                self.slots.push(g);
                s
            }
        }
    }
    /// Frees a slot (its content becomes `G::EMPTY`).
    pub fn free(&mut self, h: Slot) {
        self.slots[h.index()].release(&mut self.spill);
        self.slots[h.index()].clear();
        self.free.push(h);
    }
    #[inline]
    pub fn get(&self, h: Slot) -> &G {
        &self.slots[h.index()]
    }
    #[inline]
    pub fn get_mut(&mut self, h: Slot) -> &mut G {
        &mut self.slots[h.index()]
    }
    /// `get_mut`, and where its lists are.
    #[inline(always)]
    pub fn split(&mut self, h: Slot) -> (&mut G, &mut G::Pool) {
        (&mut self.slots[h.index()], &mut self.spill)
    }
    /// Slot `h` to write, with slot `twin` (another one) to read, and the
    /// lists: the snapshot decoder's view.
    #[inline]
    pub(crate) fn pair_mut(&mut self, h: Slot, twin: Option<Slot>) -> (&mut G, Option<&G>, &mut G::Pool) {
        let h = h.index();
        match twin.map(|t| t.index()) {
            None => (&mut self.slots[h], None, &mut self.spill),
            Some(t) if t < h => {
                let (a, b) = self.slots.split_at_mut(h);
                (&mut b[0], Some(&a[t]), &mut self.spill)
            }
            Some(t) => {
                assert!(t != h, "two entities share a group slot");
                let (a, b) = self.slots.split_at_mut(t);
                (&mut a[h], Some(&b[0]), &mut self.spill)
            }
        }
    }
    /// Every slot, free ones (`EMPTY`) included, by handle.
    #[inline]
    pub fn slots(&self) -> &[G] {
        &self.slots
    }
    #[inline]
    pub fn slots_mut(&mut self) -> &mut [G] {
        &mut self.slots
    }
    /// Slots in use.
    #[inline]
    pub fn live(&self) -> usize {
        self.slots.len() - self.free.len()
    }
    /// Slots (used and free).
    #[inline]
    pub fn len(&self) -> usize {
        self.slots.len()
    }
    #[inline]
    pub fn is_empty(&self) -> bool {
        self.slots.is_empty()
    }
    /// The free list, in reuse order (last = next reused).
    #[inline]
    pub fn free_list(&self) -> &[Slot] {
        &self.free
    }
    /// Snapshot restore: `len` slots, this free list (its slots set to
    /// EMPTY); used slots are left for their entities to overwrite.
    /// (Those still hold handles into the old pool: `List::restore`.)
    pub(crate) fn restore_shape(&mut self, len: usize, free: impl Iterator<Item = Slot>) {
        self.spill.reset();
        if self.slots.len() < len {
            self.slots.resize_with(len, || G::EMPTY);
        }
        self.slots.truncate(len);
        self.free.clear();
        self.free.extend(free);
        for &f in &self.free {
            self.slots[f.index()].clear();
        }
    }
    /// `clone_from` with the snapshot ring's bounded growth.
    pub(crate) fn copy_from(&mut self, src: &SlotTable<G>) {
        // (The whole table with all it refers to: each group's one copy.)
        crate::world::copy_raw(&mut self.slots, &src.slots);
        crate::world::copy_vec(&mut self.free, &src.free);
        self.spill.copy_from(&src.spill);
    }
    /// Whether each list in the pools has exactly one owner in the slots, or is free, and each
    /// list the form its length says. May be asked at any time, in the middle of a step too.
    pub fn check_lists(&self) -> Result<(), String> {
        let (mut owners, mut wrong) = (Vec::new(), None);
        for (k, g) in self.slots.iter().enumerate() {
            g.lists("", &self.spill, &mut |l| {
                if let Some(e) = l.wrong {
                    wrong.get_or_insert(format!("slot {}, {}: {}", k, l.name, e));
                }
                owners.extend(l.at.map(|at| (l.of, at)));
            });
        }
        match wrong {
            Some(e) => Err(e),
            None => self.spill.check(&owners),
        }
    }
    /// Whether each slot is one of `used` once, or free once (and holds no list).
    pub(crate) fn check_slots(&self, used: impl Iterator<Item = Slot>) -> Result<(), String> {
        let mut n = vec![0u32; self.slots.len()];
        for h in used.chain(self.free.iter().copied()) {
            *n.get_mut(h.index()).ok_or_else(|| format!("no slot {:?}", h))? += 1;
        }
        if let Some(k) = n.iter().position(|&n| n != 1) {
            return Err(format!("slot {}: {} owners (an entity's, or free)", k, n[k]));
        }
        let mut lists = false;
        for h in &self.free {
            self.slots[h.index()].lists("", &self.spill, &mut |l| lists |= l.len > 0);
        }
        if lists { Err("a free slot holds a list".into()) } else { Ok(()) }
    }
    /// `World::shuffle_lists`.
    pub(crate) fn shuffle_lists(&mut self, k: usize) {
        let mut into = G::Pool::default();
        into.tangle(self.spill.used() + 3 + k % 5);
        // (From some slot on, and round.)
        let n = self.slots.len();
        for i in (0..n).map(|i| (i + k) % n) {
            let own = self.slots[i].dup(&self.spill, &mut into);
            self.slots[i] = own;
        }
        self.spill = into;
    }
    /// Test helper: every slot set to EMPTY (so a decode that forgets one shows).
    pub(crate) fn scramble(&mut self) {
        self.slots.iter_mut().for_each(|s| *s = G::EMPTY);
        self.free.clear();
        self.spill.reset();
    }
}

/// Its bytes may be copied as they are, by code that sees to it that no two of the
/// copies are used as owners: the snapshot codec and a whole table's copy.
/// (`Copy` types own nothing.)
///
/// # Safety
/// No drop glue, and no reference or pointer in it.
pub unsafe trait Raw: Sized {}
unsafe impl<T: Copy> Raw for T {}

/// A component group: its empty value, where its table and handle live, and
/// its snapshot codec.
///
/// Not `Copy` or `Clone` where a group owns lists that may lie outside it
/// (crate::spill): the compiler then names every place that would give one list
/// two owners. A second group with the same contents is a `dup`.
/// (`Owns`; `World::dup_group`.)
pub trait Group: Raw + std::fmt::Debug + Owns<Self::Pool> + 'static {
    /// Where the lists are that are too long for it; `()` for a group without any.
    type Pool: Pools;
    const EMPTY: Self;
    fn table(w: &World) -> &SlotTable<Self>;
    fn table_mut(w: &mut World) -> &mut SlotTable<Self>;
    fn handle(c: &Components) -> Option<Slot>;
    fn handle_mut(c: &mut Components) -> &mut Option<Slot>;
    /// Makes this `EMPTY` (every field None) by writing only the fields'
    /// discriminants: `*self = EMPTY` copies the whole struct (1.4 KB for
    /// ShipParts), payload bytes no reader looks at included.
    fn clear(&mut self);
    /// Snapshot: write the group's present fields, those bit-equal to the
    /// same field of `twin` (the group of an earlier entity, see
    /// crate::snapshot) as one bit each.
    fn put(&self, twin: Option<&Self>, pools: &Self::Pool, w: &mut Wr);
    /// Snapshot: overwrite `into` (any previous content) from `r`; `twin`
    /// is the group `put` saw, already decoded.
    fn get(r: &mut Rd, into: &mut Self, twin: Option<&Self>, pools: &mut Self::Pool);
}

/// A field of an `opt_group!`: how a snapshot holds it.
pub trait Field<P>: Owns<P> {
    /// (`put` ensured `size_of::<Self>()` bytes, or this does.)
    fn put_field(&self, w: &mut Wr, pools: &P);
    fn get_field(r: &mut Rd, into: &mut Option<Self>, pools: &mut P);
    /// `Same::same`. Never of a spilled list.
    fn same_field(&self, twin: &Self) -> bool;
    /// A copy of what is the same as the twin's.
    fn of_twin(&self) -> Self;
}
impl<T: Copy + PartialEq + Same, P> Field<P> for T {
    #[inline(always)]
    fn put_field(&self, w: &mut Wr, _: &P) { w.raw(self) }
    #[inline(always)]
    fn get_field(r: &mut Rd, into: &mut Option<T>, _: &mut P) { *into = Some(r.raw()); }
    #[inline(always)]
    fn same_field(&self, twin: &T) -> bool { self.same(twin) }
    #[inline(always)]
    fn of_twin(&self) -> T { *self }
}
impl<T: Item, const N: usize, P: Has<T>> Field<P> for List<T, N> {
    fn put_field(&self, w: &mut Wr, pools: &P) {
        crate::snapshot::put_list(w, self, pools.pool());
    }
    fn get_field(r: &mut Rd, into: &mut Option<Self>, pools: &mut P) {
        crate::snapshot::get_list(r, into.get_or_insert(List::EMPTY), pools.pool_mut());
    }
    fn same_field(&self, _: &Self) -> bool { false }
    fn of_twin(&self) -> Self { unreachable!("a list is never the twin's") }
}
/// `Field` of a struct with lists: its other fields raw, then the lists. (`Default`: without any.)
macro_rules! field_by_field {
    ($t:ident in $p:ty: $($plain:ident),*; $($list:ident),*) => {
        owns_by_field!($t in $p: $($plain,)* $($list),*);
        impl Field<$p> for $t {
            fn put_field(&self, w: &mut Wr, pools: &$p) {
                let $t { $($plain,)* $($list),* } = self;
                $(w.raw($plain);)*
                $(crate::snapshot::put_list(w, $list, pools.pool());)*
            }
            fn get_field(r: &mut Rd, into: &mut Option<Self>, pools: &mut $p) {
                let $t { $($plain,)* $($list),* } = into.get_or_insert_default();
                $(*$plain = r.raw();)*
                $(crate::snapshot::get_list(r, $list, pools.pool_mut());)*
            }
            fn same_field(&self, _: &Self) -> bool { false }
            fn of_twin(&self) -> Self { unreachable!("it is never the twin's") }
        }
    };
}

// SAFETY: Options of `Raw` types.
unsafe impl Raw for ShipParts {}
impl Group for ShipParts {
    type Pool = Spill;
    const EMPTY: Self = ShipParts::EMPTY;
    fn table(w: &World) -> &SlotTable<Self> { &w.ship_parts }
    fn table_mut(w: &mut World) -> &mut SlotTable<Self> { &mut w.ship_parts }
    fn handle(c: &Components) -> Option<Slot> { c.parts }
    fn handle_mut(c: &mut Components) -> &mut Option<Slot> { &mut c.parts }
    #[inline]
    fn clear(&mut self) {
        // Destructured without `..`: a new field must be cleared here.
        let ShipParts { weapons_state, weapons_local, outfits, jamming, npc, ship_physics, fuel, cargo } = self;
        *weapons_state = None;
        *weapons_local = None;
        *outfits = None;
        *jamming = None;
        *npc = None;
        *ship_physics = None;
        *fuel = None;
        *cargo = None;
    }
    #[inline(never)]
    fn put(&self, twin: Option<&Self>, spill: &Spill, w: &mut Wr) { crate::snapshot::put_parts(w, self, twin, spill) }
    #[inline(never)]
    fn get(r: &mut Rd, into: &mut Self, twin: Option<&Self>, spill: &mut Spill) { crate::snapshot::get_parts(r, into, twin, spill) }
}
owns_by_field!(optional ShipParts in Spill: weapons_state, weapons_local, outfits, jamming, npc, ship_physics, fuel, cargo);

// EscortState's mask bits.
const E_FORMATION: u32 = 1;
const E_RCS: u32 = 1 << 1;
const E_RCS_ON: u32 = 1 << 2;
const E_CARRIED: u32 = 1 << 3;
const E_JOINING: u32 = 1 << 4;
const E_COMMAND: u32 = 1 << 5;
const E_TARGET: u32 = 1 << 6;
const E_UNTARGETED: u32 = 1 << 7;
const E_NAMED: u32 = 1 << 8;
const E_FIGHTER: u32 = 1 << 9;
const E_AMMO: u32 = 1 << 10;
const E_BRAKE: u32 = 1 << 11;
const E_COAST: u32 = 1 << 12;
const E_RETURNING: u32 = 1 << 13;
const E_LAUNCHED: u32 = 1 << 14;
const E_NAME: u32 = 1 << 15;
const E_LOOK: u32 = 1 << 16;

impl Group for EscortState {
    type Pool = ();
    const EMPTY: Self = EscortState { formation: None, command: None, bay_fighter: None, returning: false,
        launched: false, name: None, look: None };
    fn table(w: &World) -> &SlotTable<Self> { &w.escort }
    fn table_mut(w: &mut World) -> &mut SlotTable<Self> { &mut w.escort }
    fn handle(c: &Components) -> Option<Slot> { c.escort }
    fn handle_mut(c: &mut Components) -> &mut Option<Slot> { &mut c.escort }
    #[inline]
    fn clear(&mut self) {
        let EscortState { formation, command, bay_fighter, returning, launched, name, look } = self;
        *formation = None;
        *command = None;
        *bay_fighter = None;
        *returning = false;
        *launched = false;
        *name = None;
        *look = None;
    }
    /// A u32 of what is present and every flag, then the present values.
    /// (No field is worth comparing with the twin's.) Destructured without
    /// `..`: a new field must be written here and read in `get`.
    #[inline(never)]
    fn put(&self, _twin: Option<&Self>, _: &(), w: &mut Wr) {
        const _: () = assert!(std::mem::size_of::<EscortState>() + 16 <= crate::snapshot::PAD);
        w.ensure(crate::snapshot::PAD);
        let EscortState { formation, command, bay_fighter, returning, launched, name, look } = self;
        let at = w.reserve::<u32>();
        let mut m = if *returning { E_RETURNING } else { 0 };
        if *launched { m |= E_LAUNCHED; }
        let mut flag = |on: bool, bit: u32| if on { m |= bit; };
        if let Some(Formation { leader, slot, rcs, carried, joining }) = formation {
            flag(true, E_FORMATION);
            flag(rcs.is_some(), E_RCS);
            flag(*rcs == Some(true), E_RCS_ON);
            flag(*carried, E_CARRIED);
            flag(*joining, E_JOINING);
            w.raw(leader);
            w.raw(slot);
        }
        if let Some(EscortCommand { command, target, untargeted, named }) = command {
            flag(true, E_COMMAND);
            flag(*untargeted, E_UNTARGETED);
            w.raw(command);
            if let Some(t) = target { flag(true, E_TARGET); w.raw(t); }
            if let Some(n) = named { flag(true, E_NAMED); w.raw(n); }
        }
        if let Some(BayFighter { bay, ammo_outfit, launch_brake, launch_coast }) = bay_fighter {
            flag(true, E_FIGHTER);
            flag(*launch_brake, E_BRAKE);
            w.raw(bay);
            if let Some(a) = ammo_outfit { flag(true, E_AMMO); w.raw(a); }
            if let Some(c) = launch_coast { flag(true, E_COAST); w.raw(c); }
        }
        if let Some(n) = name { flag(true, E_NAME); w.raw(n); }
        if let Some(l) = look { flag(true, E_LOOK); w.raw(l); }
        w.patch(at, m);
    }
    #[inline(never)]
    fn get(r: &mut Rd, into: &mut Self, _twin: Option<&Self>, _: &mut ()) {
        r.check_pad();
        let m: u32 = r.raw();
        let on = |bit: u32| m & bit != 0;
        // Struct fields are evaluated in the order written: `put`'s.
        into.formation = if on(E_FORMATION) {
            Some(Formation { leader: r.raw(), slot: r.raw(), rcs: on(E_RCS).then_some(on(E_RCS_ON)),
                carried: on(E_CARRIED), joining: on(E_JOINING) })
        } else { None };
        into.command = if on(E_COMMAND) {
            Some(EscortCommand { command: r.raw(), target: if on(E_TARGET) { Some(r.raw()) } else { None },
                untargeted: on(E_UNTARGETED), named: if on(E_NAMED) { Some(r.raw()) } else { None } })
        } else { None };
        into.bay_fighter = if on(E_FIGHTER) {
            Some(BayFighter { bay: r.raw(), ammo_outfit: if on(E_AMMO) { Some(r.raw()) } else { None },
                launch_brake: on(E_BRAKE), launch_coast: if on(E_COAST) { Some(r.raw()) } else { None } })
        } else { None };
        into.returning = on(E_RETURNING);
        into.launched = on(E_LAUNCHED);
        into.name = if on(E_NAME) { Some(r.raw()) } else { None };
        into.look = if on(E_LOOK) { Some(r.raw()) } else { None };
    }
}

/// Declares a group of optional components: the struct (every field
/// `Option<T>`), `EMPTY`, and its `Group` impl with the snapshot codec (a
/// u32 presence mask, then each present field raw).
macro_rules! opt_group {
    // (Without lists it is `Copy`, which owns nothing.)
    (@owns () $name:ident $($field:ident)*) => {};
    (@owns $pool:ident $name:ident $($field:ident)*) => { owns_by_field!(optional $name in $pool: $($field),*); };
    (
        $(#[$meta:meta])*
        pub struct $name:ident in $table:ident, handle $handle:ident, lists in $pool:tt {
            $( $(#[$fmeta:meta])* $field:ident : $ty:ty, )*
        }
    ) => {
        $(#[$meta])*
        #[derive(Debug)]
        pub struct $name {
            $( $(#[$fmeta])* pub $field: Option<$ty>, )*
        }
        opt_group!(@owns $pool $name $($field)*);
        impl Group for $name {
            type Pool = $pool;
            const EMPTY: Self = $name { $( $field: None, )* };
            fn table(w: &World) -> &SlotTable<Self> { &w.$table }
            fn table_mut(w: &mut World) -> &mut SlotTable<Self> { &mut w.$table }
            fn handle(c: &Components) -> Option<Slot> { c.$handle }
            fn handle_mut(c: &mut Components) -> &mut Option<Slot> { &mut c.$handle }
            #[inline]
            fn clear(&mut self) {
                $( self.$field = None; )*
            }
            #[inline(never)]
            #[allow(unused_mut, unused_assignments, unused_variables)]
            fn put(&self, twin: Option<&Self>, pools: &Self::Pool, w: &mut Wr) {
                w.ensure(std::mem::size_of::<Self>() + 16);
                let at = w.reserve::<[u32; 2]>();
                let (mut mask, mut same) = (0u32, 0u32);
                let mut bit = 1u32;
                $(
                    if let Some(x) = &self.$field {
                        mask |= bit;
                        if twin.and_then(|t| t.$field.as_ref()).is_some_and(|t| Field::<$pool>::same_field(x, t)) {
                            same |= bit;
                        } else {
                            Field::<$pool>::put_field(x, w, pools);
                        }
                    }
                    bit <<= 1;
                )*
                w.patch(at, [mask, same]);
            }
            #[inline(never)]
            #[allow(unused_mut, unused_assignments, unused_variables)]
            fn get(r: &mut Rd, into: &mut Self, twin: Option<&Self>, pools: &mut Self::Pool) {
                const CHECK_EACH: bool = std::mem::size_of::<$name>() + 8 > crate::snapshot::PAD;
                r.check_pad();
                let [mask, same]: [u32; 2] = r.raw();
                let mut bit = 1u32;
                $(
                    if same & bit != 0 {
                        let t = twin.and_then(|t| t.$field.as_ref()).expect("corrupt snapshot: a group without its twin");
                        into.$field = Some(Field::<$pool>::of_twin(t));
                    } else if mask & bit != 0 {
                        if CHECK_EACH { r.check_pad(); }
                        <$ty as Field<$pool>>::get_field(r, &mut into.$field, pools);
                    } else {
                        into.$field = None;
                    }
                    bit <<= 1;
                )*
            }
        }
        const _: () = {
            assert!(<[&str]>::len(&[$(stringify!($field)),*]) <= 32, "a group holds at most 32 fields");
            $( assert!(std::mem::size_of::<$ty>() <= crate::snapshot::PAD, "group field exceeds snapshot PAD"); )*
        };
    };
}

use crate::systems::{encounters::DefenseFleet, player::hail::OwedStrings};
field_by_field!(DefenseFleet in WorldEntitySpill: launched, next_launch; demanders);
field_by_field!(OwedStrings in PlayerSpill: next; pending);

// Group payloads never worth comparing with the twin's (they differ or are
// rare): the snapshot stores them raw.
impl Same for ShieldFlash {}
impl Same for CloakActive {}
impl Same for SubCounts {}
impl Same for BeamState {}
impl Same for crate::systems::travel::PlanetTarget {}
impl Same for crate::systems::travel::Jump {}
impl Same for crate::systems::travel::ArrivalBrake {}
impl Same for crate::systems::spawn::Spawner {}
impl Same for crate::systems::travel::RoomRules {}
// encounters
impl Same for crate::systems::asteroids::Asteroid {}
impl Same for crate::systems::asteroids::Debris {}
impl Same for crate::systems::asteroids::Tumble {}
impl Same for crate::systems::encounters::StellarDefender {}
impl Same for crate::systems::encounters::ReinforcementCall {}

opt_group! {
    /// Ship status components of the combat remainder (README decision 4:
    /// Disabled/Exploding stay in `Components` where they already work;
    /// new ones go here): IsIonized, IonizationColor, CloakActive,
    /// ShieldFlash, DamageAttribution, Booty, FoldState, the derived
    /// Repair/Cloak/CloakScanner/Iff capabilities. Owner: combat remainder.
    #[derive(Clone, Copy, PartialEq)]
    pub struct ShipStatus in ship_status, handle status, lists in () {
        // ---- combat remainder (combat2) ----------------------------------
        /// TS `IonizationComponent` ('Ionization'): an uncapped Stat
        /// (crate::systems::ionization).
        ionization: crate::components::Stat,
        /// TS `IonizationColorComponent` `.color`.
        ionization_color: f64,
        /// TS `IsIonizedComponent` (IonizedSystem's verdict).
        is_ionized: bool,
        /// TS `ShieldFlashComponent` ('ShieldFlash'): {level, since}.
        shield_flash: ShieldFlash,
        /// TS `CloakActiveComponent` ({active, held?, since?}).
        cloak_active: CloakActive,
        /// TS `VulnerableToPD` marker on a SHIP (ShipPointDefenseVulnerability;
        /// shots derive theirs from their wëap). Some(true) = present.
        vulnerable_to_pd: bool,

        // ---- ship track: the outfit-derived capabilities ('skip' snapshot
        // policy in TS: re-derived from the outfits at restore; not
        // hashed). Derived at load (crate::systems::ship::derive_capabilities)
        // and by their providers for a ship that lacks them, and again when
        // OutfitsState is reassigned (player::outfits::outfits_changed).
        /// TS `RepairComponent.hasRepairSystem` (oütf ModType 49).
        repair: bool,
        /// TS `CloakComponent` (CloakCapability: oütf ModType 17, merged).
        cloak: crate::components::CloakCapability,
        /// TS `CloakScannerComponent` (oütf ModType 30, merged).
        cloak_scanner: crate::components::CloakScannerCapability,
        /// TS `IffComponent.hasIff` (oütf ModType 14).
        iff: bool,

        // ---- full NPC AI (ai2 stage)
        /// TS `DamageAttributionComponent` ('DamageAttribution',
        /// reputation/reputation_plugin.ts; crate::systems::ai2::credit).
        attribution: crate::systems::ai2::credit::Attribution,

        // ---- player track
        /// TS `FoldStateComponent` ('FoldState', ship/fold_state.ts)
        /// `.progress`, of a hull that unfolds to fire.
        fold: f64,
    }
}

/// TS `ShieldFlash` (ship/shield_flash.ts).
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct ShieldFlash {
    pub level: f64,
    pub since: f64,
}

/// TS `CloakActiveState` (ship/cloak_plugin.ts).
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct CloakActive {
    pub active: bool,
    pub held: Option<bool>,
    pub since: Option<f64>,
}

/// Weapon-entity components of the combat remainder: BeamState,
/// BeamData refs, ProxFuse, BlastRadius, ShotFamilyBudget, SubCounts,
/// Jamming of shots, DecoyTarget, VulnerableToPD state of PD shots.
/// Owner: combat remainder.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct ProjectileExtra {
    /// TS `SubCounts` ('SubCount', fire_weapon_plugin.ts): how many
    /// ancestors of this shot were spawned as each submunition wëap
    /// (read by fireSubs' recursion limit; not serializer-registered).
    pub sub_counts: Option<SubCounts>,
    /// TS `ShotFamilyBudget` (engine_limits.ts): the spawns this
    /// shot's descendants may still make.
    pub family_budget: Option<f64>,
    /// A beam entity's BeamData (index into `Data::weapons`) and
    /// BeamState (crate::systems::beams).
    pub beam: Option<BeamState>,
    /// TS `TractorShotComponent` ('TractorShot', ship/death_plugin.ts):
    /// whether this tractor shot pulls (else it brakes).
    pub tractor_pulls: Option<bool>,
    /// Blast components (`Kind::Blast` only; moved out of `Components` to
    /// save 104 bytes on every entity).
    pub blast: Option<Blast>,
}

const PE_SUB_COUNTS: u8 = 1 << 0;
const PE_FAMILY_BUDGET: u8 = 1 << 1;
const PE_BEAM: u8 = 1 << 2;
const PE_TRACTOR: u8 = 1 << 3;
const PE_TRACTOR_PULLS: u8 = 1 << 4;
const PE_BLAST: u8 = 1 << 5;

const BM_POINT_TO_TARGET: u16 = 1 << 0;
const BM_EXIT: u16 = 1 << 1;
// bits 2..=3: exit compress encoding (0 = [100,100]/[100,100], 1 = [0,0]/[0,0], 2 = up==down, 3 = raw)
const BM_EXIT_Z_NONZERO: u16 = 1 << 4;
const BM_HIT_DIST: u16 = 1 << 5;
const BM_TARGET_HIT: u16 = 1 << 6;
const BM_AIM_NONZERO: u16 = 1 << 7;
// bits 8..=9: count_rate (0 = None, 1 = Some(30.0), 2 = Some(raw))

#[inline(always)]
fn f64_eq_bits(a: f64, b: f64) -> bool { a.to_bits() == b.to_bits() }

#[inline(always)]
fn pair_eq_bits(a: [f64; 2], b: [f64; 2]) -> bool {
    a[0].to_bits() == b[0].to_bits() && a[1].to_bits() == b[1].to_bits()
}

impl Group for ProjectileExtra {
    type Pool = ();
    const EMPTY: Self = ProjectileExtra { sub_counts: None, family_budget: None, beam: None, tractor_pulls: None, blast: None };
    fn table(w: &World) -> &SlotTable<Self> { &w.projectile_extra }
    fn table_mut(w: &mut World) -> &mut SlotTable<Self> { &mut w.projectile_extra }
    fn handle(c: &Components) -> Option<Slot> { c.extra }
    fn handle_mut(c: &mut Components) -> &mut Option<Slot> { &mut c.extra }
    #[inline]
    fn clear(&mut self) {
        let ProjectileExtra { sub_counts, family_budget, beam, tractor_pulls, blast } = self;
        *sub_counts = None;
        *family_budget = None;
        *beam = None;
        *tractor_pulls = None;
        *blast = None;
    }
    #[inline]
    fn put(&self, _twin: Option<&Self>, _: &(), w: &mut Wr) {
        const _: () = assert!(std::mem::size_of::<ProjectileExtra>() + 16 <= crate::snapshot::PAD);
        w.ensure(crate::snapshot::PAD);
        let ProjectileExtra { sub_counts, family_budget, beam, tractor_pulls, blast } = self;
        let at = w.reserve::<u8>();
        let mut m = 0u8;
        if let Some(SubCounts { n, entries }) = sub_counts {
            debug_assert!(entries[*n as usize..].iter().all(|&e| e == (0, 0)));
            m |= PE_SUB_COUNTS;
            w.raw(n);
            for e in &entries[..*n as usize] {
                w.raw(e);
            }
        }
        if let Some(b) = family_budget {
            m |= PE_FAMILY_BUDGET;
            w.raw(b);
        }
        if let Some(BeamState { weapon, point_to_target, exit_point_data, hit_dist, target_hit,
            aim_offset, count_rate }) = beam {
            m |= PE_BEAM;
            let mut f = if *point_to_target { BM_POINT_TO_TARGET } else { 0 };
            if aim_offset.to_bits() != 0 { f |= BM_AIM_NONZERO; }
            if hit_dist.is_some() { f |= BM_HIT_DIST; }
            if target_hit.is_some() { f |= BM_TARGET_HIT; }
            let cr_code: u16 = match count_rate {
                None => 0,
                Some(r) if f64_eq_bits(*r, crate::systems::beams::NPC_TURRET_BEAM_COUNT_RATE) => 1,
                Some(_) => 2,
            };
            f |= cr_code << 8;
            let mut comp_code = 0u16;
            if let Some(ExitPointData { position, up_compress, down_compress }) = exit_point_data {
                f |= BM_EXIT;
                if position[2].to_bits() != 0 { f |= BM_EXIT_Z_NONZERO; }
                // Check cheapest/most common compress patterns first.
                comp_code = if pair_eq_bits(*up_compress, *down_compress) {
                    if pair_eq_bits(*up_compress, [100.0, 100.0]) {
                        0
                    } else if pair_eq_bits(*up_compress, [0.0, 0.0]) {
                        1
                    } else {
                        2
                    }
                } else {
                    3
                };
                f |= comp_code << 2;
            }
            w.raw(&f);
            w.raw(weapon);
            if let Some(ExitPointData { position, up_compress, down_compress }) = exit_point_data {
                w.raw(&[position[0], position[1]]);
                if f & BM_EXIT_Z_NONZERO != 0 { w.raw(&position[2]); }
                match comp_code {
                    0 | 1 => {}
                    2 => w.raw(up_compress),
                    _ => { w.raw(up_compress); w.raw(down_compress); }
                }
            }
            if let Some(d) = hit_dist { w.raw(d); }
            if let Some(t) = target_hit { w.raw(t); }
            if f & BM_AIM_NONZERO != 0 { w.raw(aim_offset); }
            if cr_code == 2 { w.raw(&count_rate.unwrap()); }
        }
        if let Some(pulls) = tractor_pulls {
            m |= PE_TRACTOR;
            if *pulls { m |= PE_TRACTOR_PULLS; }
        }
        if let Some(b) = blast {
            m |= PE_BLAST;
            w.raw(b);
        }
        w.patch(at, m);
    }
    #[inline(never)]
    fn get(r: &mut Rd, into: &mut Self, _twin: Option<&Self>, _: &mut ()) {
        r.check_pad();
        let m: u8 = r.raw();
        if m & PE_SUB_COUNTS != 0 {
            let n: u8 = r.raw();
            assert!((n as usize) <= SubCounts::MAX_SUB_KINDS, "corrupt snapshot");
            let sc = into.sub_counts.insert(SubCounts::default());
            sc.n = n;
            for e in &mut sc.entries[..n as usize] {
                *e = r.raw();
            }
        } else {
            into.sub_counts = None;
        }
        into.family_budget = if m & PE_FAMILY_BUDGET != 0 { Some(r.raw()) } else { None };
        into.beam = if m & PE_BEAM != 0 {
            let f: u16 = r.raw();
            let weapon: u16 = r.raw();
            let exit_point_data = if f & BM_EXIT != 0 {
                let xy: [f64; 2] = r.raw();
                let z: f64 = if f & BM_EXIT_Z_NONZERO != 0 { r.raw() } else { 0.0 };
                let (up_compress, down_compress) = match (f >> 2) & 3 {
                    0 => ([100.0, 100.0], [100.0, 100.0]),
                    1 => ([0.0, 0.0], [0.0, 0.0]),
                    2 => { let c: [f64; 2] = r.raw(); (c, c) }
                    _ => (r.raw(), r.raw()),
                };
                Some(ExitPointData { position: [xy[0], xy[1], z], up_compress, down_compress })
            } else { None };
            let hit_dist = if f & BM_HIT_DIST != 0 { Some(r.raw()) } else { None };
            let target_hit = if f & BM_TARGET_HIT != 0 { Some(r.raw()) } else { None };
            let aim_offset = if f & BM_AIM_NONZERO != 0 { r.raw() } else { 0.0 };
            let count_rate = match (f >> 8) & 3 {
                0 => None,
                1 => Some(crate::systems::beams::NPC_TURRET_BEAM_COUNT_RATE),
                _ => Some(r.raw()),
            };
            Some(BeamState { weapon, point_to_target: f & BM_POINT_TO_TARGET != 0,
                exit_point_data, hit_dist, target_hit, aim_offset, count_rate })
        } else { None };
        into.tractor_pulls = if m & PE_TRACTOR != 0 { Some(m & PE_TRACTOR_PULLS != 0) } else { None };
        into.blast = if m & PE_BLAST != 0 { Some(r.raw()) } else { None };
    }
}

/// beam_plugin.ts `BeamState` plus the beam's BeamData wëap. Optional TS
/// fields are Options; `aimOffset` is always written by fire.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct BeamState {
    pub weapon: u16,
    pub point_to_target: bool,
    pub exit_point_data: Option<ExitPointData>,
    pub hit_dist: Option<f64>,
    pub target_hit: Option<crate::world::Uuid>,
    pub aim_offset: f64,
    pub count_rate: Option<f64>,
}

/// exit_point.ts `ExitPointData`.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct ExitPointData {
    pub position: [f64; 3],
    pub up_compress: [f64; 2],
    pub down_compress: [f64; 2],
}

/// TS `SubCounts` (a DefaultMap wëap id -> count, default 0): (index into
/// `Data::weapons`, count) in the order of the indices, not the Map's, which
/// tells who was asked for a count of 0 before. Entries a DefaultMap `get` would
/// create with 0 are not held (no reader can tell them apart: the map is
/// neither hashed nor traced). A wëap whose chain can need more than
/// `MAX_SUB_KINDS` distinct ones is refused at load (crate::limits).
#[derive(Clone, Copy, Debug, PartialEq, Default)]
pub struct SubCounts {
    pub n: u8,
    pub entries: [(u16, u32); SubCounts::MAX_SUB_KINDS],
}

impl SubCounts {
    pub const MAX_SUB_KINDS: usize = 8;
    pub fn get(&self, weapon: u16) -> u32 {
        self.entries[..self.n as usize].iter().find(|e| e.0 == weapon).map_or(0, |e| e.1)
    }
    /// `newCounts.set(id, newCounts.get(id) + 1)` on a copy.
    pub fn incremented(&self, weapon: u16) -> SubCounts {
        let mut c = *self;
        let n = c.n as usize;
        let at = c.entries[..n].iter().position(|e| e.0 >= weapon).unwrap_or(n);
        if at < n && c.entries[at].0 == weapon {
            c.entries[at].1 += 1;
        } else if n >= Self::MAX_SUB_KINDS {
            crate::fault::full("distinct wëaps in a submunition chain", Self::MAX_SUB_KINDS);
        } else {
            c.entries.copy_within(at..n, at + 1);
            c.entries[at] = (weapon, 1);
            c.n += 1;
        }
        c
    }
}

opt_group! {
    /// Travel components: Jump, HyperspaceArrival, ArrivalBrake,
    /// PendingMissionJump, Boarding/Boarded, landing state. Owner: travel
    /// and spawn (crate::systems::travel).
    #[derive(Clone, Copy, PartialEq)]
    pub struct TravelState in travel, handle travel, lists in () {
        /// TS `PlanetTargetComponent` (travel/planet_plugin.ts), provided
        /// to every ship by PlanetTargetProvider (travel stage).
        planet_target: crate::systems::travel::PlanetTarget,
        /// TS `JumpComponent` ('JumpSequence', travel/jump_state.ts).
        jump: crate::systems::travel::Jump,
        /// TS `ArrivalBrakeComponent` ('ArrivalBrake',
        /// travel/arrival_brake.ts).
        arrival_brake: crate::systems::travel::ArrivalBrake,
        /// TS `BootyComponent` ('Booty', ship/booty.ts) of a düde ship:
        /// `{flags}` (markDudeBooty, on every spawned düde ship; read only
        /// by plunder, not ported).
        booty_flags: f64,
        // ---- encounters (crate::systems::encounters) ---------------------
        /// TS `PersComponent` (spawn/pers_plugin.ts) and the përs's
        /// `BootyComponent` (markPersBooty): index into `EncounterData::pers`.
        pers: u16,
        /// TS `ImmuneToPlayerComponent` marker (düde Flags 0x0100; acts on
        /// player shots only). Some(true) = present.
        immune_to_player: bool,
        /// TS `StellarDefenderComponent` (ship/stellar_defender.ts).
        stellar_defender: crate::systems::encounters::StellarDefender,
        // ---- player track (a player's ship, and whoever travels with it)
        /// TS `GateArrivalComponent` (travel/gate_transit_plugin.ts).
        gate_arrival: crate::systems::player::nav::GateArrival,
        /// TS `HyperspaceArrivalComponent` (travel/jump_plugin.ts) `.at`.
        hyperspace_arrival: f64,
        /// Its `PersComponent`, in place of `pers`, and what it has: somebody who is not of this system's cast, or has something else.
        person: crate::systems::encounters::Person,
        /// What of its `BootyComponent` (`booty_flags`, `pers`) is gone.
        booty_spent: crate::systems::player::board::BootySpent,
        /// Some(true): it holds a MercyHaggleComponent, whose entries are
        /// `World::haggles`'s (there may be none).
        mercy_haggle: bool,
    }
}

opt_group! {
    /// Components of the world's own entities: Planet, PlanetData ref,
    /// PlanetTarget, AsteroidField, NpcSpawner, RoomRules, RoomSpeed,
    /// singleton markers (planets become live entities here). Owner:
    /// travel and spawn (crate::systems::travel, crate::systems::spawn).
    pub struct WorldEntityState in world_entity, handle world_entity, lists in WorldEntitySpill {
        /// The TS `entity.name`: index into `TravelData::names`.
        name: u16,
        /// TS `PlanetComponent` ('Planet') `.id`: index into
        /// `TravelData::planets`.
        planet: u16,
        /// TS `PlanetDataComponent` ('PlanetData', gameDataRef): index into
        /// `TravelData::planets`.
        planet_data: u16,
        /// TS `AnimationComponent` of a planet (PlanetAnimationProvider:
        /// its spöb's animation, hashed as `{owner: 'planet', id}`): index
        /// into `TravelData::planets`.
        planet_animation: u16,
        /// TS `MultiplayerData` `.owner`: index into `TravelData::names`.
        multiplayer_owner: u16,
        /// TS `SingletonComponent` (a marker; unregistered, not hashed).
        singleton: bool,
        /// TS `NpcSpawnerComponent` ('NpcSpawner', spawn/npc_spawn_plugin.ts).
        npc_spawner: crate::systems::spawn::Spawner,
        /// TS `RoomRulesComponent` ('RoomRules', core/room_rules.ts) of the
        /// 'room rules' entity. What it decides is looked up as a step begins (crate::rules).
        room_rules: crate::systems::travel::RoomRules,
        // ---- encounters (crate::systems::asteroids / encounters) ----------
        /// TS `AsteroidComponent` ('Asteroid').
        asteroid: crate::systems::asteroids::Asteroid,
        /// TS `DebrisComponent` ('Debris').
        debris: crate::systems::asteroids::Debris,
        /// TS `TumbleAnimationComponent` ('TumbleAnimation') of a rock, a
        /// debris box or a stellar.
        tumble: crate::systems::asteroids::Tumble,
        /// TS `AsteroidFieldComponent` ('AsteroidField') `.nextRespawn` (its
        /// constant fields: `EncounterData`).
        asteroid_field: f64,
        /// TS `ReinforcementCallComponent` ('ReinforcementCall') of the
        /// 'reinforcements' entity.
        reinforcement_call: crate::systems::encounters::ReinforcementCall,
        /// TS `DefenseFleetComponent` ('DefenseFleet') of a stellar.
        defense_fleet: crate::systems::encounters::DefenseFleet,
        // ---- player track
        /// TS `RoomSpeedComponent` (core/room_speed.ts) `.speed`.
        room_speed: f64,
        /// TS `WormholeWindowComponent` of a wormhole.
        wormhole_window: crate::systems::player::nav::WormholeWindow,
    }
}
// SAFETY: Options of `Raw` types.
unsafe impl Raw for WorldEntityState {}

// ---- full NPC AI (ai2 stage) ------------------------------------------------
impl Same for crate::systems::ai2::credit::Attribution {}
impl Same for crate::systems::ai2::Boarded {}
impl Same for crate::systems::ai2::Assisting {}
impl Same for crate::systems::ai2::HoldReason {}
impl Same for crate::systems::ai2::ChooseRandomTarget {}

opt_group! {
    /// The NpcState keys only the ai2 stage's branches set (None = the key
    /// is absent; the ones every warship has are `ShipParts::npc`), and the
    /// AI components that go with them. A ship holds the group only once
    /// one of them is set. Owner: full NPC AI (crate::systems::ai2).
    #[derive(Clone, Copy, PartialEq)]
    pub struct NpcExtra in npc_extra, handle npc_extra, lists in () {
        // NpcState (npc/npc_component.ts)
        destination: crate::world::Uuid,
        lane_end: crate::world::Uuid,
        until: f64,
        board_target: crate::world::Uuid,
        board_until: f64,
        scan_target: crate::world::Uuid,
        scan_last: crate::world::Uuid,
        scan_sat_on: crate::world::Uuid,
        mine_target: crate::world::Uuid,
        damage_load: f64,
        damage_load_at: f64,
        retreat_since: f64,
        retreat_jump: bool,
        reached_aggressor: crate::world::Uuid,
        passing_through: bool,
        distress_at: f64,
        cloak_switch_at: f64,
        area_cloak: bool,
        leader_was_cloaked: bool,
        // (real track: npc/lost_leader.ts)
        leader_cloaked_at: f64,
        /// `lostGoalX` / `lostGoalY`: TS sets and clears them together.
        lost_goal: [f64; 2],
        leader_back_at: f64,
        // components
        /// TS `BoardedComponent` ('Boarded', ship/boarding_component.ts).
        boarded: crate::systems::ai2::Boarded,
        /// TS `AssistingComponent` (encounters/hail_plugin.ts).
        assisting: crate::systems::ai2::Assisting,
        /// TS `SystemHoldComponent` (npc/system_hold.ts) `.reason`.
        system_hold: crate::systems::ai2::HoldReason,
        /// TS `ChooseRandomTargetComponent` / `FollowComponent` /
        /// `ShootAllWeaponsComponent` (npc/npc_plugin.ts, the legacy marker
        /// AI; Some(true) = present).
        choose_random_target: crate::systems::ai2::ChooseRandomTarget,
        follow: bool,
        shoot_all_weapons: bool,
        /// `DisabledComponent.hulk` (gövt Flags 0x0800, starts disabled).
        hulk: bool,
        // ---- player track (NpcState again)
        /// `pacifiedFrom`: the player it let go (systems::player::plunder).
        pacified_from: crate::world::Uuid,
        /// `strayFrom` / `strayStart` / `strayLast`: a player's side's stray
        /// fire (systems::player::stray_provokes).
        stray_from: crate::world::Uuid,
        /// [`strayStart`, `strayLast`]: set and cleared together.
        stray_times: [f64; 2],
    }
}

// ---- player track ------------------------------------------------------------
impl Same for crate::systems::player::Controls {}
impl Same for crate::systems::player::Analog {}
impl Same for crate::systems::player::ActiveSecondary {}
impl Same for crate::systems::player::nav::StellarTarget {}
impl Same for crate::systems::player::nav::Autopilot {}
impl Same for crate::systems::player::nav::Bribes {}
impl Same for crate::systems::player::ship::Fuses {}
impl Same for crate::systems::player::board::Boarding {}
impl Same for crate::systems::player::board::BootySpent {}
impl Same for crate::systems::player::nav::GateArrival {}
impl Same for crate::systems::player::nav::WormholeWindow {}
impl Same for crate::systems::encounters::Person {}
impl Same for crate::systems::player::hail::SentHail {}
impl Same for crate::systems::player::hail::StellarHaggles {}

opt_group! {
    /// What only a ship a player flies carries. Holding the group (its
    /// `peer`) IS `has(ControlledBy)`. Owner: player ship and travel
    /// (crate::systems::player). At most 32 fields: escorts' orders and
    /// missions' records get groups of their own.
    pub struct PlayerState in player, handle player, lists in PlayerSpill {
        /// TS `ControlledBy` `.peerId`, which is also its MultiplayerData
        /// `.owner` (checked at load): index into `PlayerData::peers`.
        peer: crate::reused::PeerNo,
        /// TS `ShipControlStateComponent` (unregistered; the held keys).
        controls: crate::systems::player::Controls,
        /// TS `AnalogControlComponent` (unregistered).
        analog: crate::systems::player::Analog,
        /// TS `ActiveSecondaryWeapon`.
        active_secondary: crate::systems::player::ActiveSecondary,
        /// TS `TurretAim` `.accurate`.
        turret_aim: bool,
        /// TS `StrictPlay` / `NoRespawn` markers (Some(true) = present).
        strict: bool,
        no_respawn: bool,
        /// TS `Credits` `.credits`.
        credits: f64,
        /// Some(true): it holds an AggressionComponent, whose entries are
        /// `World::aggression`'s (there may be none until the next sweep).
        aggression: bool,
        /// TS `ReinforcementCalls`: the day of its call in THIS system.
        reinforcement_day: f64,
        /// ... and those it came with, this system's included:
        /// `PlayerData::calls` index.
        calls: crate::reused::CallsNo,
        // ---- travel (crate::systems::player::nav)
        /// TS `PlanetTargetComponent`'s keys (the component is there from
        /// PlanetTargetProvider on: `TravelState::planet_target`). None:
        /// all undefined.
        stellar: crate::systems::player::nav::StellarTarget,
        /// TS `AutopilotComponent`.
        autopilot: crate::systems::player::nav::Autopilot,
        /// TS `JumpRouteComponent` `.route`.
        route: crate::systems::player::nav::Route,
        /// TS `JumpState.via` of its jump (`TravelState::jump`; None: absent).
        jump_via: crate::systems::player::nav::Via,
        /// TS `StellarBribesComponent`.
        bribes: crate::systems::player::nav::Bribes,
        /// TS `DominatedComponent` ('DominatedStellars'): `PlayerData::spobs`.
        dominated: crate::systems::player::nav::Dominated,
        // ---- the ship (crate::systems::player::ship)
        /// TS `TargetIndexComponent` (unregistered) `.index`.
        target_index: i32,
        /// TS `BombFusesComponent`.
        fuses: crate::systems::player::ship::Fuses,
        /// TS `BoardingComponent` (crate::systems::player::board).
        boarding: crate::systems::player::board::Boarding,
        // ---- hails (crate::systems::player::hail)
        /// TS `SentHailComponent`.
        sent_hail: crate::systems::player::hail::SentHail,
        /// TS `StellarHaggleComponent`.
        stellar_haggle: crate::systems::player::hail::StellarHaggles,
        /// TS `PendingStellarSetStringsComponent`.
        owed_strings: crate::systems::player::hail::OwedStrings,
        /// TS `SystemVisitComponent`.
        system_visit: f64,
        /// TS `GameDateComponent`: [year, month, day].
        date: [f64; 3],
    }
}
// SAFETY: Options of `Raw` types.
unsafe impl Raw for PlayerState {}

// ---- player-escorts track ----------------------------------------------------
impl Same for crate::systems::player_escorts::Marker {}

opt_group! {
    /// A player's fleet: what an escort carries, and what the player's ship
    /// does for them. Owner: player escorts (crate::systems::player_escorts).
    pub struct FleetState in fleet, handle fleet, lists in FleetSpill {
        /// TS `PlayerEscort` (player/player_escort.ts) but its ammoStock.
        marker: crate::systems::player_escorts::Marker,
        /// `PlayerEscort.ammoStock`.
        ammo_stock: crate::systems::player_escorts::AmmoStock,
        /// TS `EscortIdentity` `.id`.
        identity: crate::world::Uuid,
        /// TS `EscortLanding` `.planet`.
        landing: crate::world::Uuid,
        /// TS `MultiplayerData` `.owner` of a ship nobody flies: index into
        /// `PlayerData::peers`. (A fighter without one: 'sim'.)
        owner: crate::reused::PeerNo,
        /// Its peer left and `MultiplayerData` was deleted: with no `owner` a
        /// fighter is then nobody's, not 'sim''s (player_escorts::is_sims).
        disowned: bool,
        /// TS `EscortPayroll` of a player's ship.
        payroll: crate::systems::player_escorts::Payroll,
        /// TS `EscortOrders` `.restrictTurretsToTarget` of a player's ship.
        restrict_turrets: bool,
    }
}
// SAFETY: Options of `Raw` types.
unsafe impl Raw for FleetState {}
