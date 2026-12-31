//! Compact rollback snapshots: the World packed into a byte buffer.
//!
//! The live World keeps its fast fixed-size layout (`Entity` with a fat
//! `Components` struct of Options, `ShipParts` with inline arrays). A
//! snapshot stores only what is present AND not derivable:
//!
//! - per entity a presence mask and the present components; per ship only
//!   its `n` used weapon / outfit slots;
//! - a **twin**: the previous entity in the snapshot with the same shïp (or
//!   the same wëap, for a shot; `Twins`). What never changes after a ship
//!   or shot is made (physics, animation, outfits, stat bounds,
//!   capabilities) is nearly always bit-equal to the twin's: then one mask
//!   bit is stored and decode copies it from the twin, already decoded;
//! - a sheet hull whose pose is the one `pose_hull_from_movement` stamps
//!   from the entity's own movement and animation: one bit, and decode
//!   calls that function;
//! - common values (turning 0/1/-1, a full stat, an owner equal to the
//!   source, ...) as flag bits.
//!
//! Every shortcut is taken only when encode has checked, BIT for bit
//! (`Same`, -0 and NaN included), that decode's reconstruction gives the
//! live value; anything else is copied in raw. The ring's snapshots are
//! cold memory, so their size is most of their cost (rust/bench/README.md
//! "The perf56 pass").
//!
//! **Exact.** Decode reproduces the World bit for bit: every component's
//! value, the group tables with their free slots and free lists, time,
//! RNG, id counter, insertion counter. `verify_roundtrip` checks it field
//! by field through `Debug` (the rollback command runs it every tick).
//!
//! **Adding a component** (the porter's checklist in rust/README.md): the
//! encoder destructures `Entity`, `Components`, `ShipParts` and every struct
//! it packs field by field WITHOUT `..`, so a new field does not compile
//! until it has a mask bit and a `put_opt!` line here, plus the matching
//! `opt!` line in `get_entity`. Components must stay `Copy` with no
//! pointers (raw ones are copied as bytes).

use crate::collision::{pose_hull_from_movement, AnimFrames, Hull, TypeSet};
use crate::components::*;
use crate::systems::escorts::EscortState;
use crate::systems::missions::MissionState;
use crate::groups::*;
use crate::spill::{Item, List, Pool, Spill};
use crate::world::{Entity, Time, Uuid, World};
use detmath::Random;
use std::mem::{size_of, MaybeUninit};

/// One rollback snapshot. Reuse it: `World::snapshot_into` overwrites it
/// in place, growing the buffer only when the world got bigger.
#[derive(Clone, Debug, Default)]
pub struct Snapshot {
    /// `MaybeUninit` because components are copied in raw (padding bytes
    /// included, which are uninitialised); only `decode` reads it.
    buf: Vec<MaybeUninit<u8>>,
}

impl Snapshot {
    pub fn new() -> Snapshot {
        Snapshot { buf: Vec::new() }
    }
    /// Bytes in use.
    pub fn len(&self) -> usize {
        self.buf.len()
    }
    pub fn is_empty(&self) -> bool {
        self.buf.is_empty()
    }
    /// Bytes allocated.
    pub fn capacity(&self) -> usize {
        self.buf.capacity()
    }
    /// A snapshot of about `len` bytes comes next: room for it at once, and what this one held is given up. Without that a new
    /// one grows from nothing in some 45 steps for 110 KiB, and each may copy what is there. (A little more than `len`, as
    /// a fight grows: a 32nd, which is what `Wr::grow` leaves over on the average; and at least `PAD`: the writer wants
    /// room for the most that a group can take, also for the last one.)
    pub fn make_room(&mut self, len: usize) {
        if self.buf.capacity() < len {
            // (Freed first: a Vec that grows would keep both, and copy.)
            self.buf = Vec::new();
            // (Only a guess: if there is no room for it, the snapshot takes what it needs as it goes.)
            let _ = self.buf.try_reserve_exact(len.saturating_add((len / 32).max(PAD)));
        }
    }
}

/// Upper bound of one entity's inline encoding (header + inline fields,
/// before its groups) and of any single checked decode chunk. Groups check
/// their own bounds (small ones once against `PAD`, large ones per chunk or
/// per field, variable lists via `Wr::more`/`Rd::more`). Keeping `PAD` small
/// avoids ~8 KB of dead uninitialised tail per snapshot across 360 ring slots.
pub(crate) const PAD: usize = 1280;
const _: () = {
    assert!(128 + size_of::<Entity>() <= PAD, "Entity inline encoding exceeds PAD");
    assert!(2 + 1 + INLINE_WEAPONS * (1 + size_of::<WeaponSlot>()) <= PAD, "WeaponsState exceeds PAD");
    assert!(1 + INLINE_WEAPONS * (1 + size_of::<WeaponLocal>()) <= PAD, "WeaponsLocal exceeds PAD");
    assert!(1 + INLINE_OUTFITS * size_of::<(u16, f64)>() + size_of::<[f64; 4]>() + size_of::<Npc>()
        + size_of::<ShipPhysics>() + 1 + size_of::<Stat>() <= PAD, "ShipParts mid-section exceeds PAD");
    assert!(1 + INLINE_CARGO * size_of::<(u16, f64)>() <= PAD, "Cargo exceeds PAD");
};

// ------------------------------------------------------------------ writer

/// Snapshot writer (opaque outside the crate; groups encode through it).
/// The write position is a plain pointer into `v`'s allocation (every write
/// would otherwise reload it through the Vec); `finish` sets the Vec's
/// length.
pub struct Wr<'a> {
    /// `start <= at <= end`: `v`'s buffer, the write position, its end.
    start: *mut MaybeUninit<u8>,
    at: *mut MaybeUninit<u8>,
    end: *mut MaybeUninit<u8>,
    v: &'a mut Vec<MaybeUninit<u8>>,
}

impl<'a> Wr<'a> {
    /// Writes over `v` from its start.
    fn new(v: &'a mut Vec<MaybeUninit<u8>>) -> Wr<'a> {
        v.clear();
        let range = v.spare_capacity_mut().as_mut_ptr_range();
        // (`MaybeUninit<MaybeUninit<u8>>`: the same bytes.)
        Wr { start: range.start.cast(), at: range.start.cast(), end: range.end.cast(), v }
    }
    /// Bytes written.
    #[inline(always)]
    fn len(&self) -> usize {
        // SAFETY: both point into the same allocation, `at` not before `start`.
        unsafe { self.at.offset_from(self.start) as usize }
    }
    #[inline(always)]
    fn room(&self) -> usize {
        // SAFETY: as in `len`.
        unsafe { self.end.offset_from(self.at) as usize }
    }
    /// Makes room for `n` more bytes. Growth is bounded like
    /// `world::copy_vec`: by `len / 16`, not doubling, so 360 ring slots do
    /// not sit ~50% empty.
    #[inline(always)]
    pub(crate) fn ensure(&mut self, n: usize) {
        if self.room() < n {
            let (start, at, end) = Self::grow(self.v, self.len(), n);
            (self.start, self.at, self.end) = (start, at, end);
        }
    }
    /// Variable-length payload of `n` bytes comes next that `PAD` does not
    /// count: room for it and for a following `PAD` chunk. Its reader calls
    /// `Rd::more` with the same `n`.
    #[inline]
    pub(crate) fn more(&mut self, n: usize) {
        self.ensure(n + PAD);
    }
    /// (By value, so that a `Wr` can live in registers.)
    #[cold]
    #[inline(never)]
    fn grow(v: &mut Vec<MaybeUninit<u8>>, len: usize, n: usize)
        -> (*mut MaybeUninit<u8>, *mut MaybeUninit<u8>, *mut MaybeUninit<u8>) {
        // SAFETY: `len` bytes are written (and MaybeUninit needs no init);
        // the Vec's length must cover them for `reserve_exact` to keep them.
        unsafe { v.set_len(len) };
        v.reserve_exact(n.max(len / 16));
        let start = v.as_mut_ptr();
        // SAFETY: within the allocation.
        unsafe { (start, start.add(len), start.add(v.capacity())) }
    }
    /// Ends the snapshot with `pad` uninitialised bytes.
    fn finish(mut self, pad: usize) {
        self.ensure(pad);
        let len = self.len() + pad;
        // SAFETY: reserved above; MaybeUninit bytes need no initialisation.
        unsafe { self.v.set_len(len) };
    }
    /// Appends the raw bytes of `x` (a whole component: one copy instead of
    /// one per field; padding comes along, uninitialised).
    #[inline(always)]
    pub(crate) fn raw<T: Copy>(&mut self, x: &T) {
        let n = size_of::<T>();
        debug_assert!(self.room() >= n);
        // SAFETY: `ensure` reserved room (`PAD`, or a group's own);
        // the destination is MaybeUninit, so copying padding is fine.
        unsafe {
            std::ptr::copy_nonoverlapping(x as *const T as *const MaybeUninit<u8>, self.at, n);
            self.at = self.at.add(n);
        }
    }
    #[inline(always)]
    fn u8(&mut self, x: u8) {
        self.raw(&x);
    }
    #[inline(always)]
    fn u32(&mut self, x: u32) {
        self.raw(&x);
    }
    /// Leaves room for a `T` and returns its position (`patch`).
    #[inline(always)]
    pub(crate) fn reserve<T: Copy>(&mut self) -> usize {
        let at = self.len();
        debug_assert!(self.room() >= size_of::<T>());
        // SAFETY: `ensure` reserved room, as for `raw`.
        self.at = unsafe { self.at.add(size_of::<T>()) };
        at
    }
    #[inline(always)]
    pub(crate) fn patch<T: Copy>(&mut self, at: usize, x: T) {
        debug_assert!(at + size_of::<T>() <= self.len());
        // SAFETY: `at` is a slot `reserve` left below `len`.
        unsafe { std::ptr::write_unaligned(self.start.add(at) as *mut T, x) };
    }
}

// ------------------------------------------------------------------ reader

/// Snapshot reader (opaque outside the crate).
pub struct Rd<'a> {
    b: &'a [MaybeUninit<u8>],
    p: usize,
}

impl<'a> Rd<'a> {
    /// Checks that at least `PAD` bytes remain in the buffer (every valid
    /// snapshot ends with `PAD` trailing bytes, so this always holds at any
    /// valid read cursor and lets the next `<= PAD`-byte chunk read unchecked).
    #[inline(always)]
    pub(crate) fn check_pad(&self) {
        assert!(self.p + PAD <= self.b.len(), "corrupt snapshot");
    }
    /// Variable-length payload of `n` bytes that `Wr::more` made room for
    /// comes next; after them at least `PAD` bytes still remain.
    #[inline]
    pub(crate) fn more(&self, n: usize) {
        assert!(self.p + n + PAD <= self.b.len(), "corrupt snapshot");
    }
    /// Reads back a `T` that `Wr::raw` wrote at this position.
    #[inline(always)]
    pub(crate) fn raw<T: Copy>(&mut self) -> T {
        debug_assert!(self.p + size_of::<T>() <= self.b.len());
        // SAFETY: in bounds (the header is followed by the padding, all
        // else is checked by `check_pad` or `more`), and these bytes are a `T`
        // that `Wr::raw` copied in (the codec reads in the order it wrote).
        let x = unsafe { std::ptr::read_unaligned(self.b.as_ptr().add(self.p) as *const T) };
        self.p += size_of::<T>();
        x
    }
    #[inline(always)]
    fn u8(&mut self) -> u8 {
        self.raw()
    }
    #[inline(always)]
    fn u32(&mut self) -> u32 {
        self.raw()
    }
}

// ------------------------------------------------------------------ equality

/// Bit-for-bit equality (f64 by its bits: -0 is not 0, a NaN is itself).
/// `true` lets encode store a "same as the twin's" bit instead of the
/// value. The default never does.
pub trait Same {
    #[inline(always)]
    fn same(&self, _other: &Self) -> bool {
        false
    }
}

impl Same for f64 {
    #[inline(always)]
    fn same(&self, o: &f64) -> bool { self.to_bits() == o.to_bits() }
}
macro_rules! same_by_eq { ($($t:ty),*) => { $(impl Same for $t {
    #[inline(always)]
    fn same(&self, o: &$t) -> bool { self == o }
})* } }
same_by_eq!(bool, u16, u32, i32, AnimFrames, TypeSet, MovementType, FireGroup, Uuid, crate::reused::PeerNo, crate::reused::CallsNo);
impl<T: Same, const N: usize> Same for [T; N] {
    #[inline(always)]
    fn same(&self, o: &[T; N]) -> bool {
        // Not short-circuiting: a vectorizable loop over plain values.
        self.iter().zip(o).fold(true, |acc, (a, b)| acc & a.same(b))
    }
}
impl<T: Same> Same for Option<T> {
    #[inline(always)]
    fn same(&self, o: &Option<T>) -> bool {
        match (self, o) {
            (None, None) => true,
            (Some(a), Some(b)) => a.same(b),
            _ => false,
        }
    }
}
/// `Same` of a struct: every field (destructured without `..`).
macro_rules! same_struct { ($t:ident { $($f:ident),* }) => { impl Same for $t {
    #[inline]
    fn same(&self, o: &$t) -> bool {
        let $t { $($f),* } = self;
        $( $f.same(&o.$f) )&&*
    }
} } }
same_struct!(Stat { current, recharge, max, min });
same_struct!(MovementPhysics { max_velocity, turn_rate, acceleration, movement_type });
same_struct!(ShipPhysics { num, flag });
same_struct!(CloakCapability { is_cloak, can_cloak, faster_fading, hides_from_radar, drops_shields_on_activate,
    deactivates_when_hit, area_cloak, fuel_per_second, shield_per_second, raw_mod_val });
same_struct!(CloakScannerCapability { is_cloak_scanner, has_scanner, reveals_on_radar, reveals_on_screen,
    targets_untargetable, targets_cloaked, raw_mod_val });

/// The previous entity with the same shïp or wëap, by a small direct-mapped
/// table of entity indices. Encode and decode run the same lookups over the
/// same entities, so the twin is not stored.
struct Twins([u32; 128]);

impl Twins {
    fn new() -> Twins {
        Twins([u32::MAX; 128])
    }
    /// The twin of entity `i` (`None`: the first of its kind), which
    /// becomes the next one's.
    #[inline(always)]
    fn next(&mut self, i: usize, ship: Option<u32>, projectile: Option<u16>) -> Option<usize> {
        let k = match (projectile, ship) {
            (Some(p), _) => 64 | (p & 63) as usize,
            (None, Some(s)) => (s & 63) as usize,
            (None, None) => return None,
        };
        let t = std::mem::replace(&mut self.0[k], i as u32);
        if t == u32::MAX { None } else { Some(t as usize) }
    }
}

// ------------------------------------------------------------------ packed components

/// A control value: 0 = +0.0, 1 = 1.0, 2 = -1.0, 3 = another (raw f64).
#[inline(always)]
fn control_code(x: f64) -> u16 {
    if x.to_bits() == 0 { 0 } else if x == 1.0 { 1 } else if x == -1.0 { 2 } else { 3 }
}
#[inline(always)]
fn get_control(r: &mut Rd, code: u16) -> f64 {
    match code & 3 {
        0 => 0.0,
        1 => 1.0,
        2 => -1.0,
        _ => r.raw(),
    }
}

#[inline(always)]
pub(crate) fn put_movement(w: &mut Wr, m: &MovementState) {
    let (tc, ac) = (control_code(m.turning), control_code(m.accelerating));
    let vel_zero = (m.velocity.x.to_bits() | m.velocity.y.to_bits()) == 0;
    // `packed_flags >> 1` holds bits [0..2]=turn_to kind, [2]=has_ts, [3]=has_tc,
    // matching snapshot bits [5..7]=kind, [7]=has_ts, [8]=has_tc directly.
    let sf = (m.packed_flags() >> 1) as u16;
    w.raw(&(tc | ac << 2 | (m.turn_back as u16) << 4 | sf << 5 | (vel_zero as u16) << 9));
    w.raw(&m.position);
    if !vel_zero { w.raw(&m.velocity); }
    w.raw(&m.rotation);
    if tc == 3 { w.raw(&m.turning); }
    if ac == 3 { w.raw(&m.accelerating); }
    // `sf & 2 != 0` iff kind is Angle(2) or Target(3): both store an 8-byte payload.
    if sf & 2 != 0 { w.raw(&m.turn_to_raw()); }
    if sf & 4 != 0 { w.raw(&m.target_speed_raw()); }
    if sf & 8 != 0 { w.raw(&m.teleport_count_raw()); }
}

#[inline(always)]
pub(crate) fn get_movement(r: &mut Rd) -> MovementState {
    let f: u16 = r.raw();
    let position = r.raw();
    let velocity = if f & 1 << 9 != 0 { crate::math::Vec2::new(0.0, 0.0) } else { r.raw() };
    let rotation = r.raw();
    let turning = get_control(r, f);
    let accelerating = get_control(r, f >> 2);
    let turn_to_raw = if f & 1 << 6 != 0 { r.raw() } else { 0 };
    let target_speed_raw = if f & 1 << 7 != 0 { r.raw() } else { 0.0 };
    let teleport_count_raw = if f & 1 << 8 != 0 { r.raw() } else { 0.0 };
    let flags = 1u8 | (((f >> 5) & 0x0f) as u8) << 1;
    MovementState::from_packed(
        position, velocity, rotation, turning, accelerating,
        turn_to_raw, target_speed_raw, teleport_count_raw,
        f & 1 << 4 != 0, flags,
    )
}

/// A Stat: whether its bounds are the twin's, and whether it is full.
#[inline(always)]
fn put_stat(w: &mut Wr, s: &Stat, twin: Option<&Stat>) {
    let Stat { current, recharge, max, min } = s;
    let bounds = twin.is_some_and(|t| recharge.same(&t.recharge) && max.same(&t.max) && min.same(&t.min));
    let full = current.same(max);
    w.u8(bounds as u8 | (full as u8) << 1);
    if !full {
        w.raw(current);
    }
    if !bounds {
        w.raw(&[*recharge, *max, *min]);
    }
}
#[inline(always)]
fn get_stat(r: &mut Rd, twin: Option<&Stat>) -> Stat {
    let f = r.u8();
    let current: f64 = if f & 2 == 0 { r.raw() } else { 0.0 };
    let [recharge, max, min] = if f & 1 == 0 {
        r.raw::<[f64; 3]>()
    } else {
        let t = twin.expect("corrupt snapshot: a stat without its twin");
        [t.recharge, t.max, t.min]
    };
    Stat { current: if f & 2 == 0 { current } else { max }, recharge, max, min }
}

#[inline]
fn put_weapon_slot(w: &mut Wr, s: &WeaponSlot, twin: Option<&WeaponSlot>) {
    let WeaponSlot { weapon, count, firing, fire_group, last_fired, statics, target } = s;
    let same = twin.is_some_and(|t| weapon == &t.weapon && count.same(&t.count) && fire_group == &t.fire_group
        && statics == &t.statics);
    w.u8(same as u8 | (*firing as u8) << 1 | (last_fired.is_some() as u8) << 2 | (target.is_some() as u8) << 3);
    if !same {
        w.raw(weapon);
        w.raw(count);
        w.raw(fire_group);
        w.raw(statics);
    }
    if let Some(x) = last_fired { w.raw(x); }
    if let Some(x) = target { w.raw(x); }
}
#[inline]
fn get_weapon_slot(r: &mut Rd, twin: Option<&WeaponSlot>) -> WeaponSlot {
    let f = r.u8();
    let mut s = if f & 1 != 0 {
        *twin.expect("corrupt snapshot: a weapon without its twin")
    } else {
        WeaponSlot { weapon: r.raw(), count: r.raw(), fire_group: r.raw(), statics: r.raw(),
            firing: false, last_fired: None, target: None }
    };
    s.firing = f & 2 != 0;
    s.last_fired = if f & 4 != 0 { Some(r.raw()) } else { None };
    s.target = if f & 8 != 0 { Some(r.raw()) } else { None };
    s
}

/// `state`: the weapon's WeaponSlot (its `lastFired` is usually this one's).
#[inline]
fn put_weapon_local(w: &mut Wr, s: &WeaponLocal, state: Option<&WeaponSlot>) {
    let WeaponLocal { last_fired, burst_count, reloading_burst, was_firing, exit_index, last_shot, absent } = s;
    let same = state.and_then(|t| t.last_fired).is_some_and(|t| t.same(last_fired));
    let (b, x) = (burst_count.to_bits() != 0, exit_index.to_bits() != 0);
    w.u8(same as u8 | (b as u8) << 1 | (*reloading_burst as u8) << 2 | (*was_firing as u8) << 3 | (x as u8) << 4
        | (last_shot.is_some() as u8) << 5 | (*absent as u8) << 6);
    if !same { w.raw(last_fired); }
    if b { w.raw(burst_count); }
    if x { w.raw(exit_index); }
    if let Some(u) = last_shot { w.raw(u); }
}
#[inline]
fn get_weapon_local(r: &mut Rd, state: Option<&WeaponSlot>) -> WeaponLocal {
    let f = r.u8();
    WeaponLocal {
        last_fired: if f & 1 != 0 { state.and_then(|t| t.last_fired).expect("corrupt snapshot") } else { r.raw() },
        burst_count: if f & 2 != 0 { r.raw() } else { 0.0 },
        reloading_burst: f & 4 != 0,
        was_firing: f & 8 != 0,
        exit_index: if f & 16 != 0 { r.raw() } else { 0.0 },
        last_shot: if f & 32 != 0 { Some(r.raw()) } else { None },
        absent: f & 64 != 0,
    }
}

#[inline]
fn put_npc(w: &mut Wr, n: &Npc) {
    let Npc { ai_type, mode, waypoint, next_decision, depart_at, depart_heading, aggressor, aggressor_since } = n;
    w.raw(ai_type);
    w.raw(mode);
    w.u8(waypoint.is_some() as u8 | (next_decision.is_some() as u8) << 1 | (depart_at.is_some() as u8) << 2
        | (depart_heading.is_some() as u8) << 3 | (aggressor.is_some() as u8) << 4
        | (aggressor_since.is_some() as u8) << 5);
    if let Some(x) = waypoint { w.raw(x); }
    if let Some(x) = next_decision { w.raw(x); }
    if let Some(x) = depart_at { w.raw(x); }
    if let Some(x) = depart_heading { w.raw(x); }
    if let Some(x) = aggressor { w.raw(x); }
    if let Some(x) = aggressor_since { w.raw(x); }
}
#[inline]
fn get_npc(r: &mut Rd) -> Npc {
    let ai_type = r.raw();
    let mode = r.raw();
    let f = r.u8();
    macro_rules! o { ($b:expr) => { if f & $b != 0 { Some(r.raw()) } else { None } } }
    Npc { ai_type, mode, waypoint: o!(1), next_decision: o!(2), depart_at: o!(4), depart_heading: o!(8),
        aggressor: o!(16), aggressor_since: o!(32) }
}

// ------------------------------------------------------------------ parts

// Mask bits of ship parts: presence, then "same as the twin's".
const P_STATE: u16 = 1;
const P_LOCAL: u16 = 1 << 1;
const P_OUTFITS: u16 = 1 << 2;
const P_JAMMING: u16 = 1 << 3;
const P_NPC: u16 = 1 << 4;
const P_PHYSICS: u16 = 1 << 5;
const P_FUEL: u16 = 1 << 6;
const P_CARGO: u16 = 1 << 7;
const P_SAME_OUTFITS: u16 = 1 << 8;
const P_SAME_JAMMING: u16 = 1 << 9;
const P_SAME_PHYSICS: u16 = 1 << 10;

/// More than any group with a list in it takes, its inline lists included.
const REST: usize = 6144;
const _: () = {
    assert!(size_of::<ShipParts>() + 256 <= REST);
    assert!(size_of::<PlayerState>() + 256 <= REST);
    assert!(size_of::<FleetState>() + 256 <= REST);
    assert!(size_of::<MissionState>() + 256 <= REST);
    assert!(size_of::<WorldEntityState>() + 256 <= REST);
};

/// A list: its length, then its entries, wherever it has them.
pub(crate) fn put_list<T: Item, const N: usize>(w: &mut Wr, l: &List<T, N>, pool: &Pool<T>) {
    put_len(w, l);
    for x in l.of(pool) {
        w.raw(x);
    }
}
pub(crate) fn get_list<T: Item, const N: usize>(r: &mut Rd, into: &mut List<T, N>, pool: &mut Pool<T>) {
    let n = get_len(r);
    r.more(n * size_of::<T>());
    for x in into.restore(n, pool) {
        *x = r.raw();
    }
}

/// The length of a list, as a u8, or 255 and a u32 if it is spilled or that is too
/// small for it. (Which of the two, a reader need not know.)
#[inline(always)]
fn put_len<T: Item, const N: usize>(w: &mut Wr, l: &List<T, N>) {
    if l.is_spilled() || (N >= 255 && l.len() >= 255) { put_long(w, l.len(), 1 + size_of::<T>()) } else { w.u8(l.len() as u8) }
}
/// Its own room for `n` entries of at most `each` bytes, and again for the rest of the group.
#[cold]
#[inline(never)]
fn put_long(w: &mut Wr, n: usize, each: usize) {
    w.ensure(5 + n * each + REST);
    w.u8(255);
    w.u32(n as u32);
}
#[inline(always)]
fn get_len(r: &mut Rd) -> usize {
    match r.u8() {
        255 => r.u32() as usize,
        n => n as usize,
    }
}

/// Ship parts: only the used entries of each list. One that is spilled is
/// written here all the same, entry by entry; neither it nor what is compared
/// with it is ever "the twin's" (a twin's list counts only if it is inline too).
/// So nothing of the pools is in a snapshot.
#[inline(never)]
pub(crate) fn put_parts(w: &mut Wr, p: &ShipParts, twin: Option<&ShipParts>, spill: &Spill) {
    w.ensure(size_of::<ShipParts>() + 256);
    let ShipParts { weapons_state, weapons_local, outfits, jamming, npc, ship_physics, fuel, cargo } = p;
    let at = w.reserve::<u16>();
    let mut m = 0u16;
    if let Some(l) = weapons_state {
        m |= P_STATE;
        put_len(w, l);
        let tw = twin.filter(|_| !l.is_spilled()).and_then(|t| t.weapons_state.as_ref()?.inline()).unwrap_or(&[]);
        for (k, s) in l.of(&spill.weapons).iter().enumerate() {
            put_weapon_slot(w, s, tw.get(k));
        }
    }
    if let Some(l) = weapons_local {
        m |= P_LOCAL;
        put_len(w, l);
        let st = weapons_state.as_ref().map_or(&[][..], |t| t.of(&spill.weapons));
        for (k, s) in l.of(&spill.locals).iter().enumerate() {
            put_weapon_local(w, s, st.get(k));
        }
    }
    if let Some(l) = outfits {
        m |= P_OUTFITS;
        let same = match (l.inline(), twin.and_then(|t| t.outfits.as_ref()?.inline())) {
            (Some(a), Some(b)) => a.len() == b.len() && a.iter().zip(b).all(|(a, b)| a.0 == b.0 && a.1.same(&b.1)),
            _ => false,
        };
        if same {
            m |= P_SAME_OUTFITS;
        } else {
            put_list(w, l, &spill.counts);
        }
    }
    macro_rules! same_or_raw {
        ($x:expr, $field:ident, $bit:expr, $same:expr) => {
            if let Some(x) = $x {
                m |= $bit;
                if twin.and_then(|t| t.$field.as_ref()).is_some_and(|t| x.same(t)) { m |= $same; } else { w.raw(x); }
            }
        };
    }
    same_or_raw!(jamming, jamming, P_JAMMING, P_SAME_JAMMING);
    if let Some(n) = npc {
        m |= P_NPC;
        put_npc(w, n);
    }
    same_or_raw!(ship_physics, ship_physics, P_PHYSICS, P_SAME_PHYSICS);
    if let Some(f) = fuel {
        m |= P_FUEL;
        put_stat(w, f, twin.and_then(|t| t.fuel.as_ref()));
    }
    if let Some(l) = cargo {
        m |= P_CARGO;
        put_list(w, l, &spill.cargo);
    }
    w.patch(at, m);
}

/// Decodes ship parts into `p` in place. (`List::restore`: `p` is a live slot of
/// this World, or EMPTY, whose lists are blank past their own ends, so only what
/// lies between the two lengths needs blanking.)
#[inline(never)]
pub(crate) fn get_parts(r: &mut Rd, p: &mut ShipParts, twin: Option<&ShipParts>, spill: &mut Spill) {
    r.check_pad();
    let m: u16 = r.raw();
    const NO_TWIN: &str = "corrupt snapshot: parts without their twin";
    // (`check_pad` covers the entries of an inline list; of a long one, each
    // entry needs its own.)
    if m & P_STATE != 0 {
        let n = get_len(r);
        let long = n > INLINE_WEAPONS;
        let tw = twin.filter(|_| !long).and_then(|t| t.weapons_state.as_ref()?.inline()).unwrap_or(&[]);
        for (k, s) in p.weapons_state.get_or_insert(List::EMPTY).restore(n, &mut spill.weapons).iter_mut().enumerate() {
            if long { r.check_pad(); }
            *s = get_weapon_slot(r, tw.get(k));
        }
    } else {
        p.weapons_state = None;
    }
    if m & P_LOCAL != 0 {
        r.check_pad();
        let n = get_len(r);
        let st = p.weapons_state.as_ref().map_or(&[][..], |t| t.of(&spill.weapons));
        for (k, s) in p.weapons_local.get_or_insert(List::EMPTY).restore(n, &mut spill.locals).iter_mut().enumerate() {
            if n > INLINE_WEAPONS { r.check_pad(); }
            *s = get_weapon_local(r, st.get(k));
        }
    } else {
        p.weapons_local = None;
    }
    r.check_pad();
    if m & P_SAME_OUTFITS != 0 {
        let t = twin.and_then(|t| t.outfits.as_ref()?.inline()).expect(NO_TWIN);
        p.outfits.get_or_insert(List::EMPTY).restore(t.len(), &mut spill.counts).copy_from_slice(t);
    } else if m & P_OUTFITS != 0 {
        get_list(r, p.outfits.get_or_insert(List::EMPTY), &mut spill.counts);
    } else {
        p.outfits = None;
    }
    macro_rules! same_or_raw {
        ($field:ident, $bit:expr, $same:expr) => {
            p.$field = if m & $same != 0 {
                Some(twin.and_then(|t| t.$field).expect(NO_TWIN))
            } else if m & $bit != 0 { Some(r.raw()) } else { None };
        };
    }
    same_or_raw!(jamming, P_JAMMING, P_SAME_JAMMING);
    p.npc = if m & P_NPC != 0 { Some(get_npc(r)) } else { None };
    same_or_raw!(ship_physics, P_PHYSICS, P_SAME_PHYSICS);
    p.fuel = if m & P_FUEL != 0 { Some(get_stat(r, twin.and_then(|t| t.fuel.as_ref()))) } else { None };
    if m & P_CARGO != 0 {
        r.check_pad();
        get_list(r, p.cargo.get_or_insert(List::EMPTY), &mut spill.cargo);
    } else {
        p.cargo = None;
    }
}

// ------------------------------------------------------------------ entities

// Presence-mask bits of `Components` (its optional and bool fields and its
// group handles): a u64, bits 41..63 free. Each group present adds its
// handle and its own mask word (README layout section, decision 10).
const B_SHIP: u64 = 1 << 0;
const B_MOVEMENT: u64 = 1 << 1;
const B_PHYSICS: u64 = 1 << 2;
const B_CREATE_TIME: u64 = 1 << 3;
const B_ANIMATION: u64 = 1 << 4;
const B_TARGET: u64 = 1 << 5;
const B_PARTS: u64 = 1 << 6;
const B_PROJECTILE: u64 = 1 << 7;
const B_SOURCE: u64 = 1 << 8;
const B_OWNER: u64 = 1 << 9;
const B_FIRING_GROUP: u64 = 1 << 10;
const B_GUIDANCE: u64 = 1 << 11;
const B_JAM: u64 = 1 << 12;
const B_SHIELD: u64 = 1 << 13;
const B_ARMOR: u64 = 1 << 14;
const B_DISABLED: u64 = 1 << 15;
const B_EXPLODING: u64 = 1 << 16;
const B_DEATH_AI: u64 = 1 << 17;
const B_HITBOX: u64 = 1 << 18;
const B_HURTBOX: u64 = 1 << 19;
const B_VULNERABLE: u64 = 1 << 20;
const B_HIT_TYPES: u64 = 1 << 21;
const B_ANIM_FRAMES: u64 = 1 << 22;
const B_ANIM_TEMPLATE: u64 = 1 << 23;
const B_GOVT: u64 = 1 << 25;
const B_FIRING_GROUP_GOVT: u64 = 1 << 26;
// Group handles (crate::groups): bit set = handle u32 + the group's own
// codec (one mask word per group).
const B_STATUS: u64 = 1 << 27;
const B_EXTRA: u64 = 1 << 28;
const B_TRAVEL: u64 = 1 << 29;
const B_WORLD_ENTITY: u64 = 1 << 30;
// Values not stored (module doc). For the first three the presence bits of
// the fields they stand for are NOT set.
/// physics, animation, vulnerable_to, hit_types, anim_frames and
/// anim_template all equal the twin's, absences included.
const B_SAME_STATIC: u64 = 1 << 31;
/// The hull is `derived_hull` of this entity.
const B_HITBOX_DERIVED: u64 = 1 << 32;
const B_HURTBOX_DERIVED: u64 = 1 << 33;
/// `target` is `Some(None)`.
const B_TARGET_NONE: u64 = 1 << 34;
/// `owner` equals `source` / `firing_group` equals `owner` (all present).
const B_OWNER_IS_SOURCE: u64 = 1 << 35;
const B_GROUP_IS_OWNER: u64 = 1 << 36;
/// `create_time` equals the twin's.
const B_SAME_CREATE_TIME: u64 = 1 << 37;
/// ai2 stage: the `NpcExtra` group handle.
const B_NPC_EXTRA: u64 = 1 << 38;
/// escorts stage: the `EscortState` group handle.
const B_ESCORT: u64 = 1 << 39;
/// player stage: the `PlayerState` group handle.
const B_PLAYER: u64 = 1 << 40;
/// missions stage: the `MissionState` group handle.
const B_MISSION: u64 = 1 << 41;
/// player_escorts stage: the `FleetState` group handle.
const B_FLEET: u64 = 1 << 42;
/// The hurtbox is a beam hull whose pose is derived from movement (stores
/// only `(width, length)` = 16 B instead of the 72 B `Hull`).
const B_HURTBOX_BEAM_DERIVED: u64 = 1 << 43;
/// `Components::has_prox_fuse`.
const B_PROX_FUSE: u64 = 1 << 44;

#[inline(always)]
fn bit(b: bool, m: u64) -> u64 {
    if b { m } else { 0 }
}

/// The hull UpdateHitboxHullSystem / UpdateHurtboxHullSystem leave on an
/// entity with this sheet, movement and animation.
#[inline(always)]
fn derived_hull(template: u32, movement: &MovementState, anim: Option<AnimFrames>) -> Hull {
    let mut h = Hull::sheet(template);
    pose_hull_from_movement(&mut h, movement, anim);
    h
}

/// The beam hull UpdateHurtboxHullSystem leaves on a beam with this
/// `(width, length)` and movement.
#[inline(always)]
fn derived_beam_hull(width: f64, length: f64, movement: &MovementState) -> Hull {
    let mut h = Hull::beam(width, length);
    pose_hull_from_movement(&mut h, movement, None);
    h
}

/// All that the short ways of a shot, in `put_entity` and `get_entity`, write and read. One with anything else goes the long way: an accept may
/// name it as what made the offer (`MissionState::offer_spent`).
const OF_A_SHOT: u64 = B_PROJECTILE | B_MOVEMENT | B_SAME_STATIC | B_PHYSICS | B_VULNERABLE | B_HIT_TYPES | B_ANIM_FRAMES | B_ANIM_TEMPLATE
    | B_SAME_CREATE_TIME | B_CREATE_TIME | B_TARGET | B_TARGET_NONE | B_SOURCE | B_OWNER_IS_SOURCE | B_OWNER | B_GROUP_IS_OWNER | B_FIRING_GROUP
    | B_GUIDANCE | B_PROX_FUSE | B_JAM | B_SHIELD | B_ARMOR | B_HITBOX_DERIVED | B_HITBOX | B_HURTBOX_DERIVED | B_HURTBOX | B_FIRING_GROUP_GOVT
    | B_EXTRA | B_WORLD_ENTITY;
/// The same of its components. (Without `..`: a new field is said here to be of a shot, or not.)
#[inline(always)]
fn no_more_than_a_shot(c: &Components) -> bool {
    let Components { kind: _, movement: _, physics: _, create_time: _, target: _, projectile: _, source: _, owner: _, firing_group: _, guidance: _,
        has_prox_fuse: _, jam_decision: _, shield: _, armor: _, hitbox: _, hurtbox: _, vulnerable_to: _, hit_types: _, anim_frames: _,
        anim_template: _, firing_group_govt: _, extra: _, world_entity: _,
        ship, animation, disabled, exploding, death_ai, govt, parts, status, travel, npc_extra, escort, player, mission, fleet } = c;
    // (`&`: they lie side by side, and a branch for each would cost more.)
    ship.is_none() & animation.is_none() & disabled.is_none() & exploding.is_none() & !*death_ai & govt.is_none() & parts.is_none() & status.is_none()
        & travel.is_none() & npc_extra.is_none() & escort.is_none() & player.is_none() & mission.is_none() & fleet.is_none()
}

/// A step of insertion orders that says: more, a u64, follows.
const FAR: u32 = u32::MAX;

fn put_entity(w: &mut Wr, e: &Entity, twin: Option<&Entity>, last_order: &mut u64, world: &World) {
    // Destructured without `..`: a new field must be added here (and to
    // `get_entity`) before this compiles.
    let Entity { uuid, insertion_order, c } = e;
    let Components {
        kind, ship, movement, physics, create_time, animation, target, parts: parts_slot, projectile,
        source, owner, firing_group, guidance, has_prox_fuse, jam_decision, shield, armor, disabled, exploding,
        death_ai, hitbox, hurtbox, vulnerable_to, hit_types, anim_frames, anim_template,
        govt, firing_group_govt, status, extra, travel, world_entity, npc_extra, escort, player,
        mission, fleet,
    } = c;
    w.ensure(PAD);
    // The mask is filled in as the fields are written, then patched in.
    let at = w.reserve::<u64>();
    w.raw(uuid);
    // Entities are in ascending insertion order: the step from the last one.
    // (One that takes more follows in full: a planet and the first shot after
    // four billion others.)
    let step = *insertion_order - *last_order;
    *last_order = *insertion_order;
    w.u32(step.min(FAR as u64) as u32);
    if step >= FAR as u64 {
        w.raw(&step);
    }
    w.raw(kind);
    let mut mask = bit(*guidance, B_GUIDANCE) | bit(*has_prox_fuse, B_PROX_FUSE) | bit(*death_ai, B_DEATH_AI);
    let tc = twin.map(|t| &t.c);
    macro_rules! put_opt {
        ($field:expr, $bit:expr) => { if let Some(x) = $field { w.raw(x); mask |= $bit; } };
    }
    macro_rules! put_group {
        ($handle:expr, $field:ident, $g:ty, $bit:expr) => {
            if let Some(h) = $handle {
                w.ensure(4);
                w.u32(h.raw());
                let t = <$g as Group>::table(world);
                t.get(*h).put(tc.and_then(|c| c.$field).map(|th| t.get(th)), &t.spill, w);
                mask |= $bit;
            }
        };
    }
    macro_rules! put_hull {
        ($hull:expr, $bit:expr, $derived:expr) => {
            if let Some(h) = $hull {
                let derived = match (movement, anim_template) {
                    (Some(ms), Some(t)) => h.matches_sheet_movement(*t, ms, *anim_frames),
                    _ => false,
                };
                if derived { mask |= $derived; } else { w.raw(h); mask |= $bit; }
            }
        };
    }
    if *kind == Kind::Projectile && no_more_than_a_shot(c) {
        put_opt!(projectile, B_PROJECTILE);
        if let Some(m) = movement {
            put_movement(w, m);
            mask |= B_MOVEMENT;
        }
        if tc.is_some_and(|t| physics.same(&t.physics) && vulnerable_to == &t.vulnerable_to
            && hit_types == &t.hit_types && anim_frames == &t.anim_frames && anim_template == &t.anim_template) {
            mask |= B_SAME_STATIC;
        } else {
            put_opt!(physics, B_PHYSICS);
            put_opt!(vulnerable_to, B_VULNERABLE);
            put_opt!(hit_types, B_HIT_TYPES);
            put_opt!(anim_frames, B_ANIM_FRAMES);
            put_opt!(anim_template, B_ANIM_TEMPLATE);
        }
        if let Some(x) = create_time {
            if tc.and_then(|t| t.create_time).is_some_and(|t| x.same(&t)) {
                mask |= B_SAME_CREATE_TIME;
            } else {
                w.raw(x);
                mask |= B_CREATE_TIME;
            }
        }
        match target {
            None => {}
            Some(None) => mask |= B_TARGET_NONE,
            Some(Some(u)) => { w.raw(u); mask |= B_TARGET; }
        }
        put_opt!(source, B_SOURCE);
        if owner.is_some() && owner == source { mask |= B_OWNER_IS_SOURCE; } else { put_opt!(owner, B_OWNER); }
        if firing_group.is_some() && firing_group == owner { mask |= B_GROUP_IS_OWNER; } else { put_opt!(firing_group, B_FIRING_GROUP); }
        put_opt!(jam_decision, B_JAM);
        if let Some(s) = shield {
            put_stat(w, s, tc.and_then(|t| t.shield.as_ref()));
            mask |= B_SHIELD;
        }
        if let Some(s) = armor {
            put_stat(w, s, tc.and_then(|t| t.armor.as_ref()));
            mask |= B_ARMOR;
        }
        put_hull!(hitbox, B_HITBOX, B_HITBOX_DERIVED);
        put_hull!(hurtbox, B_HURTBOX, B_HURTBOX_DERIVED);
        put_opt!(firing_group_govt, B_FIRING_GROUP_GOVT);
        put_group!(extra, extra, ProjectileExtra, B_EXTRA);
        put_group!(world_entity, world_entity, WorldEntityState, B_WORLD_ENTITY);
        w.patch(at, mask);
        return;
    }
    put_opt!(ship, B_SHIP);
    put_opt!(projectile, B_PROJECTILE);
    if let Some(m) = movement {
        put_movement(w, m);
        mask |= B_MOVEMENT;
    }
    if tc.is_some_and(|t| physics.same(&t.physics) && animation == &t.animation && vulnerable_to == &t.vulnerable_to
        && hit_types == &t.hit_types && anim_frames == &t.anim_frames && anim_template == &t.anim_template) {
        mask |= B_SAME_STATIC;
    } else {
        put_opt!(physics, B_PHYSICS);
        put_opt!(animation, B_ANIMATION);
        put_opt!(vulnerable_to, B_VULNERABLE);
        put_opt!(hit_types, B_HIT_TYPES);
        put_opt!(anim_frames, B_ANIM_FRAMES);
        put_opt!(anim_template, B_ANIM_TEMPLATE);
    }
    if let Some(x) = create_time {
        if tc.and_then(|t| t.create_time).is_some_and(|t| x.same(&t)) {
            mask |= B_SAME_CREATE_TIME;
        } else {
            w.raw(x);
            mask |= B_CREATE_TIME;
        }
    }
    match target {
        None => {}
        Some(None) => mask |= B_TARGET_NONE,
        Some(Some(u)) => {
            w.raw(u);
            mask |= B_TARGET;
        }
    }
    put_opt!(source, B_SOURCE);
    if owner.is_some() && owner == source {
        mask |= B_OWNER_IS_SOURCE;
    } else {
        put_opt!(owner, B_OWNER);
    }
    if firing_group.is_some() && firing_group == owner {
        mask |= B_GROUP_IS_OWNER;
    } else {
        put_opt!(firing_group, B_FIRING_GROUP);
    }
    put_opt!(jam_decision, B_JAM);
    if let Some(s) = shield {
        put_stat(w, s, tc.and_then(|t| t.shield.as_ref()));
        mask |= B_SHIELD;
    }
    if let Some(s) = armor {
        put_stat(w, s, tc.and_then(|t| t.armor.as_ref()));
        mask |= B_ARMOR;
    }
    put_opt!(disabled, B_DISABLED);
    put_opt!(exploding, B_EXPLODING);
    put_hull!(hitbox, B_HITBOX, B_HITBOX_DERIVED);
    if let Some(h) = hurtbox {
        if let (Some(ms), Some(t)) = (movement, anim_template) {
            if h.matches_sheet_movement(*t, ms, *anim_frames) {
                mask |= B_HURTBOX_DERIVED;
            } else if let Some((width, length)) = h.beam_if_matches_movement(ms) {
                w.raw(&[width, length]);
                mask |= B_HURTBOX_BEAM_DERIVED;
            } else {
                w.raw(h);
                mask |= B_HURTBOX;
            }
        } else if let Some(ms) = movement {
            if let Some((width, length)) = h.beam_if_matches_movement(ms) {
                w.raw(&[width, length]);
                mask |= B_HURTBOX_BEAM_DERIVED;
            } else {
                w.raw(h);
                mask |= B_HURTBOX;
            }
        } else {
            w.raw(h);
            mask |= B_HURTBOX;
        }
    }
    put_opt!(govt, B_GOVT);
    put_opt!(firing_group_govt, B_FIRING_GROUP_GOVT);
    // Groups last: every inline field above fits within the initial `w.ensure(PAD)`.
    put_group!(parts_slot, parts, ShipParts, B_PARTS);
    put_group!(status, status, ShipStatus, B_STATUS);
    put_group!(extra, extra, ProjectileExtra, B_EXTRA);
    put_group!(travel, travel, TravelState, B_TRAVEL);
    put_group!(world_entity, world_entity, WorldEntityState, B_WORLD_ENTITY);
    put_group!(npc_extra, npc_extra, NpcExtra, B_NPC_EXTRA);
    put_group!(escort, escort, EscortState, B_ESCORT);
    put_group!(player, player, PlayerState, B_PLAYER);
    put_group!(mission, mission, MissionState, B_MISSION);
    put_group!(fleet, fleet, FleetState, B_FLEET);
    w.patch(at, mask);
}

/// Decodes entity `i` of `entities` in place (every field is written: it
/// may hold any earlier entity); a ship-parts payload goes straight into its
/// slot. In place rather than build-and-push: a 600-byte temporary plus a
/// copy per entity made restore ~25% slower.
#[inline(always)]
fn get_entity(r: &mut Rd, entities: &mut [Entity], i: usize, twins: &mut Twins, last_order: &mut u64,
    w: &mut Tables) {
    r.check_pad();
    let (done, rest) = entities.split_at_mut(i);
    let e = &mut rest[0];
    let m: u64 = r.raw();
    e.uuid = r.raw();
    let step = r.u32();
    *last_order += if step == FAR { r.raw::<u64>() } else { step as u64 };
    e.insertion_order = *last_order;
    let c = &mut e.c;
    let kind = r.raw::<Kind>();
    const NO_TWIN: &str = "corrupt snapshot: an entity without its twin";
    if c.kind == Kind::Projectile && kind == Kind::Projectile && m & !OF_A_SHOT == 0 && no_more_than_a_shot(c) {
        // Fast in-place overwrite of an existing projectile slot: all else
        // is None/false there already, avoiding a full struct zero.
        macro_rules! set_opt {
            ($bit:expr, $field:ident) => { c.$field = if m & $bit != 0 { Some(r.raw()) } else { None }; };
        }
        set_opt!(B_PROJECTILE, projectile);
        let tc = twins.next(i, None, c.projectile).map(|t| &done[t].c);
        c.movement = if m & B_MOVEMENT != 0 { Some(get_movement(r)) } else { None };
        if m & B_SAME_STATIC != 0 {
            let t = tc.expect(NO_TWIN);
            c.physics = t.physics;
            c.vulnerable_to = t.vulnerable_to;
            c.hit_types = t.hit_types;
            c.anim_frames = t.anim_frames;
            c.anim_template = t.anim_template;
        } else {
            set_opt!(B_PHYSICS, physics);
            set_opt!(B_VULNERABLE, vulnerable_to);
            set_opt!(B_HIT_TYPES, hit_types);
            set_opt!(B_ANIM_FRAMES, anim_frames);
            set_opt!(B_ANIM_TEMPLATE, anim_template);
        }
        if m & B_SAME_CREATE_TIME != 0 {
            c.create_time = tc.expect(NO_TWIN).create_time;
        } else {
            set_opt!(B_CREATE_TIME, create_time);
        }
        c.target = if m & B_TARGET != 0 {
            Some(Some(r.raw()))
        } else if m & B_TARGET_NONE != 0 {
            Some(None)
        } else {
            None
        };
        set_opt!(B_SOURCE, source);
        c.owner = if m & B_OWNER_IS_SOURCE != 0 { c.source } else if m & B_OWNER != 0 { Some(r.raw()) } else { None };
        c.firing_group = if m & B_GROUP_IS_OWNER != 0 { c.owner } else if m & B_FIRING_GROUP != 0 { Some(r.raw()) } else { None };
        c.guidance = m & B_GUIDANCE != 0;
        c.has_prox_fuse = m & B_PROX_FUSE != 0;
        set_opt!(B_JAM, jam_decision);
        c.shield = if m & B_SHIELD != 0 { Some(get_stat(r, tc.and_then(|t| t.shield.as_ref()))) } else { None };
        c.armor = if m & B_ARMOR != 0 { Some(get_stat(r, tc.and_then(|t| t.armor.as_ref()))) } else { None };
        c.hitbox = if m & B_HITBOX_DERIVED != 0 {
            let ms = c.movement.as_ref().expect("corrupt snapshot: a derived hull without movement");
            let t = c.anim_template.expect("corrupt snapshot: a derived hull without a template");
            Some(derived_hull(t, ms, c.anim_frames))
        } else if m & B_HITBOX != 0 { Some(r.raw()) } else { None };
        c.hurtbox = if m & B_HURTBOX_DERIVED != 0 {
            let ms = c.movement.as_ref().expect("corrupt snapshot: a derived hull without movement");
            let t = c.anim_template.expect("corrupt snapshot: a derived hull without a template");
            Some(derived_hull(t, ms, c.anim_frames))
        } else if m & B_HURTBOX != 0 { Some(r.raw()) } else { None };
        set_opt!(B_FIRING_GROUP_GOVT, firing_group_govt);
        if m & B_EXTRA != 0 {
            r.check_pad();
            let h = Slot::new(r.u32());
            let (into, twin, none) = w.projectile_extra.pair_mut(h, tc.and_then(|t| t.extra));
            Group::get(r, into, twin, none);
            c.extra = Some(h);
        } else {
            c.extra = None;
        }
        if m & B_WORLD_ENTITY != 0 {
            r.check_pad();
            let h = Slot::new(r.u32());
            let (into, twin, spill) = w.world_entity.pair_mut(h, tc.and_then(|t| t.world_entity));
            Group::get(r, into, twin, spill);
            c.world_entity = Some(h);
        } else {
            c.world_entity = None;
        }
        return;
    }
    // Start from the all-absent template (one struct copy), then write
    // only the present components.
    *c = Components::new(kind);
    macro_rules! opt {
        ($bit:expr, $field:ident) => { if m & $bit != 0 { c.$field = Some(r.raw()); } };
    }
    opt!(B_SHIP, ship);
    opt!(B_PROJECTILE, projectile);
    let tc = twins.next(i, c.ship, c.projectile).map(|t| &done[t].c);
    if m & B_MOVEMENT != 0 {
        c.movement = Some(get_movement(r));
    }
    if m & B_SAME_STATIC != 0 {
        let t = tc.expect(NO_TWIN);
        c.physics = t.physics;
        c.animation = t.animation;
        c.vulnerable_to = t.vulnerable_to;
        c.hit_types = t.hit_types;
        c.anim_frames = t.anim_frames;
        c.anim_template = t.anim_template;
    } else {
        opt!(B_PHYSICS, physics);
        opt!(B_ANIMATION, animation);
        opt!(B_VULNERABLE, vulnerable_to);
        opt!(B_HIT_TYPES, hit_types);
        opt!(B_ANIM_FRAMES, anim_frames);
        opt!(B_ANIM_TEMPLATE, anim_template);
    }
    if m & B_SAME_CREATE_TIME != 0 {
        c.create_time = tc.expect(NO_TWIN).create_time;
    } else {
        opt!(B_CREATE_TIME, create_time);
    }
    if m & B_TARGET != 0 {
        c.target = Some(Some(r.raw()));
    } else if m & B_TARGET_NONE != 0 {
        c.target = Some(None);
    }
    opt!(B_SOURCE, source);
    if m & B_OWNER_IS_SOURCE != 0 {
        c.owner = c.source;
    } else {
        opt!(B_OWNER, owner);
    }
    if m & B_GROUP_IS_OWNER != 0 {
        c.firing_group = c.owner;
    } else {
        opt!(B_FIRING_GROUP, firing_group);
    }
    c.guidance = m & B_GUIDANCE != 0;
    c.has_prox_fuse = m & B_PROX_FUSE != 0;
    opt!(B_JAM, jam_decision);
    if m & B_SHIELD != 0 {
        c.shield = Some(get_stat(r, tc.and_then(|t| t.shield.as_ref())));
    }
    if m & B_ARMOR != 0 {
        c.armor = Some(get_stat(r, tc.and_then(|t| t.armor.as_ref())));
    }
    opt!(B_DISABLED, disabled);
    opt!(B_EXPLODING, exploding);
    c.death_ai = m & B_DEATH_AI != 0;
    if m & B_HITBOX_DERIVED != 0 {
        let ms = c.movement.as_ref().expect("corrupt snapshot: a derived hull without movement");
        let t = c.anim_template.expect("corrupt snapshot: a derived hull without a template");
        c.hitbox = Some(derived_hull(t, ms, c.anim_frames));
    } else {
        opt!(B_HITBOX, hitbox);
    }
    if m & B_HURTBOX_DERIVED != 0 {
        let ms = c.movement.as_ref().expect("corrupt snapshot: a derived hull without movement");
        let t = c.anim_template.expect("corrupt snapshot: a derived hull without a template");
        c.hurtbox = Some(derived_hull(t, ms, c.anim_frames));
    } else if m & B_HURTBOX_BEAM_DERIVED != 0 {
        let [width, length]: [f64; 2] = r.raw();
        let ms = c.movement.as_ref().expect("corrupt snapshot: a derived beam hull without movement");
        c.hurtbox = Some(derived_beam_hull(width, length, ms));
    } else {
        opt!(B_HURTBOX, hurtbox);
    }
    opt!(B_GOVT, govt);
    opt!(B_FIRING_GROUP_GOVT, firing_group_govt);
    macro_rules! group {
        ($bit:expr, $field:ident, $table:ident) => {
            if m & $bit != 0 {
                r.check_pad();
                let h = Slot::new(r.u32());
                let (into, twin, spill) = w.$table.pair_mut(h, tc.and_then(|t| t.$field));
                Group::get(r, into, twin, spill);
                c.$field = Some(h);
            }
        };
    }
    group!(B_PARTS, parts, ship_parts);
    group!(B_STATUS, status, ship_status);
    group!(B_EXTRA, extra, projectile_extra);
    group!(B_TRAVEL, travel, travel);
    group!(B_WORLD_ENTITY, world_entity, world_entity);
    group!(B_NPC_EXTRA, npc_extra, npc_extra);
    group!(B_ESCORT, escort, escort);
    group!(B_PLAYER, player, player);
    group!(B_MISSION, mission, mission);
    group!(B_FLEET, fleet, fleet);
}

/// The World's group tables, borrowed apart from `entities` for decoding.
struct Tables<'a> {
    ship_parts: &'a mut SlotTable<ShipParts>,
    ship_status: &'a mut SlotTable<ShipStatus>,
    projectile_extra: &'a mut SlotTable<ProjectileExtra>,
    travel: &'a mut SlotTable<TravelState>,
    world_entity: &'a mut SlotTable<WorldEntityState>,
    npc_extra: &'a mut SlotTable<NpcExtra>,
    escort: &'a mut SlotTable<EscortState>,
    player: &'a mut SlotTable<PlayerState>,
    mission: &'a mut SlotTable<MissionState>,
    fleet: &'a mut SlotTable<FleetState>,
}

fn put_table<G: Group>(w: &mut Wr, t: &SlotTable<G>) {
    w.ensure(8 + 4 * t.free_list().len());
    w.u32(t.len() as u32);
    w.u32(t.free_list().len() as u32);
    for f in t.free_list() {
        w.u32(f.raw());
    }
}

fn get_table<G: Group>(r: &mut Rd, t: &mut SlotTable<G>) {
    let len = r.u32() as usize;
    let n_free = r.u32() as usize;
    assert!(r.p + 4 * n_free + PAD <= r.b.len(), "corrupt snapshot");
    // Free slots become EMPTY; every used slot is overwritten whole by its
    // entity (each is used by exactly one entity between steps).
    t.restore_shape(len, (0..n_free).map(|_| Slot::new(r.u32())));
}

// ------------------------------------------------------------------ world

/// Encodes `w` into `out` (overwriting it, reusing its allocation).
pub fn encode(w: &World, out: &mut Snapshot) {
    // Destructured without `..`: a new World field must be placed here.
    let World { time, fixed_delta_ms, rng, id_counter, next_insertion, entities, ship_parts, ship_status,
        projectile_extra, travel, world_entity, npc_extra, escort, player, fleet, mission, pilots, flags,
        aggression, haggles, turned_away, control_ticks, uuid_index: _, kinds: _, in_force: _, removed, events, fault: _, outbox: _ } = w;
    assert!(events.is_empty() && control_ticks.is_empty(), "snapshot inside a step");
    debug_assert_eq!(w.check_lists(), Ok(()));
    let mut wr = Wr::new(&mut out.buf);
    wr.ensure(128);
    wr.raw(time);
    wr.raw(fixed_delta_ms);
    wr.raw(rng);
    wr.raw(id_counter);
    wr.raw(next_insertion);
    wr.raw(flags);
    wr.u32(entities.len() as u32 - *removed);
    put_table(&mut wr, ship_parts);
    put_table(&mut wr, ship_status);
    put_table(&mut wr, projectile_extra);
    put_table(&mut wr, travel);
    put_table(&mut wr, world_entity);
    put_table(&mut wr, npc_extra);
    put_table(&mut wr, escort);
    put_table(&mut wr, player);
    put_table(&mut wr, fleet);
    wr.ensure(4 + std::mem::size_of_val(&aggression[..]));
    wr.u32(aggression.len() as u32);
    for a in aggression {
        wr.raw(a);
    }
    wr.ensure(4 + std::mem::size_of_val(&haggles[..]));
    wr.u32(haggles.len() as u32);
    for h in haggles {
        wr.raw(h);
    }
    wr.ensure(4 + std::mem::size_of_val(&turned_away[..]));
    wr.u32(turned_away.len() as u32);
    for t in turned_away {
        wr.raw(t);
    }
    put_table(&mut wr, mission);
    crate::systems::reputation::put_pilots(&mut wr, pilots);
    let mut twins = Twins::new();
    let mut last_order = 0u64;
    for (i, e) in entities.iter().enumerate() {
        if e.c.kind == Kind::Removed {
            continue;
        }
        let twin = twins.next(i, e.c.ship, e.c.projectile).map(|t| &entities[t]);
        put_entity(&mut wr, e, twin, &mut last_order, w);
    }
    // Padding, so the decoder can check bounds once per entity (an entity
    // never takes more than `PAD` before its groups) and read its fields
    // unchecked.
    wr.finish(PAD);
}

/// Restores `w` from `s` exactly, reusing `w`'s allocations, and rebuilds
/// `w.uuid_index` and `w.kinds` in the same entity pass.
pub fn decode(w: &mut World, s: &Snapshot) {
    let mut r = Rd { b: &s.buf, p: 0 };
    assert!(s.buf.len() >= PAD, "empty snapshot");
    w.time = r.raw::<Time>();
    w.fixed_delta_ms = r.raw();
    w.rng = r.raw::<Random>();
    w.id_counter = r.raw();
    w.next_insertion = r.raw();
    w.flags = r.raw();
    let n_entities = r.u32() as usize;
    get_table(&mut r, &mut w.ship_parts);
    get_table(&mut r, &mut w.ship_status);
    get_table(&mut r, &mut w.projectile_extra);
    get_table(&mut r, &mut w.travel);
    get_table(&mut r, &mut w.world_entity);
    get_table(&mut r, &mut w.npc_extra);
    get_table(&mut r, &mut w.escort);
    get_table(&mut r, &mut w.player);
    get_table(&mut r, &mut w.fleet);
    let n = r.u32() as usize;
    assert!(r.p + n * size_of::<crate::systems::player::aggression::Entry>() + PAD <= r.b.len(), "corrupt snapshot");
    w.aggression.clear();
    w.aggression.extend((0..n).map(|_| r.raw::<crate::systems::player::aggression::Entry>()));
    let n = r.u32() as usize;
    assert!(r.p + n * size_of::<crate::systems::player::hail::Haggle>() + PAD <= r.b.len(), "corrupt snapshot");
    w.haggles.clear();
    w.haggles.extend((0..n).map(|_| r.raw::<crate::systems::player::hail::Haggle>()));
    let n = r.u32() as usize;
    assert!(r.p + n * size_of::<crate::systems::player::turned_away::Row>() + PAD <= r.b.len(), "corrupt snapshot");
    w.turned_away.clear();
    w.turned_away.extend((0..n).map(|_| r.raw::<crate::systems::player::turned_away::Row>()));
    get_table(&mut r, &mut w.mission);
    crate::systems::reputation::get_pilots(&mut r, &mut w.pilots);
    // Every field of every entity is overwritten in place; only entities
    // past the current length need initialising first (any value will do).
    if w.entities.len() < n_entities {
        let blank = Entity { uuid: Uuid::Genesis(0), insertion_order: 0, c: Components::new(Kind::Removed) };
        w.entities.resize(n_entities, blank);
    }
    w.entities.truncate(n_entities);
    w.uuid_index.prepare_rebuild(n_entities);
    w.kinds.clear_for_rebuild();
    let mut t = Tables {
        ship_parts: &mut w.ship_parts, ship_status: &mut w.ship_status,
        projectile_extra: &mut w.projectile_extra, travel: &mut w.travel, world_entity: &mut w.world_entity,
        npc_extra: &mut w.npc_extra, escort: &mut w.escort, player: &mut w.player,
        mission: &mut w.mission, fleet: &mut w.fleet,
    };
    let mut twins = Twins::new();
    let mut last_order = 0u64;
    for i in 0..n_entities {
        get_entity(&mut r, &mut w.entities, i, &mut twins, &mut last_order, &mut t);
        let e = &w.entities[i];
        debug_assert!(e.c.kind != Kind::Removed);
        w.uuid_index.insert_unique_unchecked(e.uuid, e.insertion_order, i);
        w.kinds.add(i, &e.c);
    }
    assert!(r.p + PAD == s.buf.len(), "corrupt snapshot: {} trailing bytes", s.buf.len() as isize - r.p as isize);
    w.removed = 0;
    w.events.clear();
    w.control_ticks.clear();
    // (What the inputs or the tick now undone met.)
    w.fault = None;
}

/// Checks that a snapshot of `w` decodes to exactly `w` (every field, via
/// `Debug`, whose f64 output round-trips and tells -0 from 0). For tests
/// and the rollback command; slow.
pub fn verify_roundtrip(w: &World) -> Result<(), String> {
    // A snapshot leaves the tombstones out.
    let mut w = w.clone();
    w.compact();
    let w = &w;
    let mut s = Snapshot::new();
    encode(w, &mut s);
    let mut back = w.clone();
    // Scramble what decode must overwrite, so a field it forgets shows.
    back.entities.clear();
    back.ship_parts.scramble();
    back.ship_status.scramble();
    back.projectile_extra.scramble();
    back.travel.scramble();
    back.world_entity.scramble();
    back.npc_extra.scramble();
    back.escort.scramble();
    back.player.scramble();
    back.fleet.scramble();
    back.aggression.clear();
    back.haggles.clear();
    back.turned_away.clear();
    back.mission.scramble();
    back.pilots.clear();
    back.uuid_index = Default::default();
    back.kinds = Default::default();
    back.flags = Default::default();
    back.rng = Random { a: 0, b: 0, c: 0, d: 0 };
    back.restore_from(&s);
    back.check_lists()?;
    let (a, b) = (format!("{:?}", w), format!("{:?}", back));
    if a != b {
        let i = a.bytes().zip(b.bytes()).position(|(x, y)| x != y).unwrap_or(a.len().min(b.len()));
        let lo = i.saturating_sub(200);
        return Err(format!("snapshot roundtrip differs at byte {}:\n  live:     ...{}\n  restored: ...{}",
            i, &a[lo..(i + 200).min(a.len())], &b[lo..(i + 200).min(b.len())]));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use crate::reused::{CallsNo, CargoKey, DefNo, KindNo, MissionText, PeerNo};
    use super::*;
    use crate::collision::{AnimFrames, FrameRange, Hull, TypeSet};
    use crate::data::Damage;
    use crate::math::{Angle, Position, Vec2};
    use crate::world::IdKind;

    fn movement(x: f64) -> MovementState {
        MovementState::new(Position::new(x, -x), Vec2 { x: -0.0, y: f64::NAN },
            Angle::new(1.25), -1.0, true, 0.5,
            TurnTo::Angle(Angle::new(0.5)), None, Some(2.0))
    }

    /// A world with every component kind, a freed ship-parts slot and
    /// awkward floats; decode(encode(w)) must be w exactly.
    #[test]
    fn roundtrip_exact() {
        let mut w = World::new(Time { time: 1.0, delta_s: 1.0 / 60.0, delta_ms: 16.6, frame: 3.0 }, 16.6,
            Random { a: 1, b: 2, c: 3, d: 4 }, 0, 0);
        let frames = AnimFrames::new(FrameRange::new(0.0, 36.0).unwrap(), Some(FrameRange::new(36.0, 4.0).unwrap()), None);
        let mut ship = Components::new(Kind::Ship);
        ship.ship = Some(3);
        ship.movement = Some(movement(10.0));
        ship.physics = Some(MovementPhysics { max_velocity: 300.0, turn_rate: 2.0, acceleration: 100.0,
            movement_type: MovementType::Inertialess });
        ship.animation = Some(1);
        ship.target = Some(None);
        ship.shield = Some(Stat { current: 5.0, recharge: 0.1, max: 10.0, min: -0.0 });
        ship.armor = Some(Stat { current: 1.0, recharge: 0.0, max: 10.0, min: 0.0 });
        ship.disabled = Some(Disabled::new(None));
        ship.exploding = Some(42.0);
        ship.death_ai = true;
        ship.hitbox = Some(Hull::sheet(2));
        ship.vulnerable_to = Some(TypeSet::from_bits(5));
        ship.anim_frames = Some(frames);
        ship.anim_template = Some(2);
        let mut parts = ShipParts::EMPTY;
        let mut ws = [WeaponSlot::BLANK; 2];
        ws[0] = WeaponSlot { weapon: 4, count: 3.0, firing: true, fire_group: FireGroup::Secondary,
            last_fired: Some(9.5), statics: crate::reused::StaticNo(3), target: Some(Uuid::Genesis(1)) };
        ws[1] = WeaponSlot { weapon: 1, count: f64::INFINITY, firing: false,
            fire_group: FireGroup::Primary, last_fired: None, statics: crate::reused::StaticNo(1), target: None };
        let none = &mut Spill::default();
        parts.weapons_state = Some(List::from_slice(&ws, &mut none.weapons));
        let mut wl = [WeaponLocal::default(); 2];
        wl[1] = WeaponLocal { last_fired: 2.0, burst_count: 1.0, reloading_burst: true, was_firing: true,
            exit_index: 3.0, last_shot: Some(Uuid::minted(IdKind::Other(KindNo(7)), 99)), absent: true };
        parts.weapons_local = Some(List::from_slice(&wl, &mut none.locals));
        parts.outfits = Some(List::from_slice(&[(5, 2.0)], &mut none.counts));
        parts.jamming = Some([0.0, -0.0, 1.5, f64::NAN]);
        parts.npc = Some(Npc { ai_type: 3, mode: Some(NpcMode::Patrol), waypoint: Some([1.0, -0.0]),
            next_decision: Some(12.5), depart_at: None, aggressor: Some(Uuid::Genesis(1)),
            aggressor_since: Some(3.0), depart_heading: Some(-0.0) });
        let mut sp = ShipPhysics { num: [1.5; PHYS_NUM_KEYS.len()], flag: [false; PHYS_FLAG_KEYS.len()] };
        sp.num[3] = -0.0;
        sp.flag[1] = true;
        parts.ship_physics = Some(sp);
        parts.fuel = Some(Stat { current: 12.5, recharge: -0.0, max: 300.0, min: 0.0 });
        parts.cargo = Some(List::from_slice(&[(CargoKey(1), 3.0), (CargoKey(0), -0.0)], &mut none.cargo));
        ship.govt = Some(2);
        w.insert_parts_of(Uuid::Genesis(0), ship, &parts, none);
        let i1 = w.insert_parts_of(Uuid::Genesis(1), ship, &parts, none);
        // Skeleton groups: handles must survive (the payload is a 0 mask).
        w.group_or_insert::<ShipStatus>(i1);
        {
            let st = w.group_or_insert::<ShipStatus>(i1);
            st.repair = Some(true);
            st.iff = Some(false);
            st.cloak = Some(CloakCapability { is_cloak: true, fuel_per_second: 2.0, raw_mod_val: 36,
                ..Default::default() });
            st.cloak_scanner = Some(CloakScannerCapability::default());
            // ai2 stage
            st.attribution = Some(crate::systems::ai2::credit::Attribution { root: Some(Uuid::Genesis(0)),
                kill_credited: Some(false), disabled_at_hit: Some(true), ..Default::default() });
        }
        {
            use crate::systems::ai2::*;
            let x = w.group_or_insert::<NpcExtra>(i1);
            x.destination = Some(Uuid::Genesis(0));
            x.mine_target = Some(Uuid::Genesis(0));
            x.damage_load = Some(-0.0);
            x.retreat_since = Some(f64::NAN);
            x.passing_through = Some(false);
            x.boarded = Some(Boarded { boarder: Uuid::Genesis(0), active: Some(true), plundered: None, taken: Taken(5) });
            x.assisting = Some(Assisting { client: Uuid::Genesis(0), fuel_to: Some(90.0) });
            x.system_hold = Some(HoldReason::Defense);
            x.choose_random_target = Some(ChooseRandomTarget { interval: 900.0, next_time: Some(3.0) });
            x.hulk = Some(true);
            x.pacified_from = Some(Uuid::Genesis(0));
            x.stray_times = Some([2.5, -0.0]);
        }
        {
            use crate::systems::{bays::BayFighter, escorts::*, formation::Formation};
            *w.group_or_insert::<EscortState>(i1) = EscortState {
                formation: Some(Formation { leader: Uuid::Genesis(0), slot: 3.0, rcs: Some(false), carried: true,
                    joining: false }),
                command: Some(EscortCommand { command: Command::ReturnToBay, target: Some(Uuid::Genesis(0)),
                    untargeted: true, named: None }),
                bay_fighter: Some(BayFighter { bay: crate::reused::Id::Here(7), ammo_outfit: Some(crate::reused::Id::Gone(crate::reused::GoneNo(2))), launch_brake: true,
                    launch_coast: Some(-0.0) }),
                returning: true,
                launched: true,
                name: Some(MissionText(4)),
                look: Some(6),
            };
        }
        {
            use crate::systems::ai2::Taken;
            use crate::systems::player::{aggression::Entry, *};
            let s = &mut w.player.spill;
            let (route, via) = (List::from_slice(&[3, 1, 2], &mut s.ids), List::from_slice(&[7], &mut s.ids));
            let pending = List::from_slice(&[(1.0, crate::reused::SpobNo(2), true)], &mut s.owed);
            *w.group_or_insert::<PlayerState>(i1) = PlayerState { peer: Some(PeerNo(1)),
                controls: Some(Controls { down: 5, start: 1 << 90 }),
                analog: Some(Analog { heading: Some(-0.0), throttle: None }),
                active_secondary: Some(ActiveSecondary(Some(crate::reused::Id::Here(4)))), turret_aim: Some(false), strict: Some(true),
                no_respawn: None, credits: Some(12.5), aggression: Some(true), reinforcement_day: Some(0.0),
                stellar: Some(nav::StellarTarget { target: Some(Uuid::Genesis(0)), cleared: None,
                    cleared_until: Some(-0.0), requested: Some(Uuid::Genesis(1)) }),
                autopilot: Some(nav::Autopilot { target: Uuid::Genesis(0), heading: Some(1.0), throttle: None,
                    land_in: 30.0 }),
                route: Some(route), jump_via: Some(via),
                bribes: Some(nav::Bribes { n: 1, list: [(2, 9.0); nav::Bribes::MAX] }),
                sent_hail: Some(hail::SentHail { to: Uuid::Genesis(0), message: hail::Message::Mercy, seq: 2.0, at: -0.0 }),
                stellar_haggle: Some(Default::default()), system_visit: Some(3.0), date: Some([1200.0, 2.0, 29.0]),
                calls: Some(CallsNo(1)),
                owed_strings: Some(hail::OwedStrings { next: 1.0, pending }),
                dominated: Some(Default::default()), target_index: Some(-1),
                fuses: Some(ship::Fuses { n: 2, list: [(1, 5.5); ship::Fuses::MAX] }),
                boarding: Some(board::Boarding { target: Uuid::Genesis(0), credits_available: 1.0, ammo_available: 0.0,
                    capture_odds: 20.0, taken: Taken(3), capture: board::Capture::Failed, crime_applied: true }) };
            *w.group_or_insert::<TravelState>(i1) = TravelState {
                gate_arrival: Some(nav::GateArrival { destination: Some(None), emergence_angle: Some(90.0), draw: 0.5 }),
                hyperspace_arrival: Some(4.0), booty_spent: Some(board::BootySpent::Grant), mercy_haggle: Some(true),
                person: Some(crate::systems::encounters::Person { id: MissionText(1), name: MissionText(2), subtitle: MissionText(3), booty: Some(MissionText(4)),
                    grant: Some(MissionText(5)), twin: Some(6) }),
                ..TravelState::EMPTY };
            for channel in [None, Some(-3.0), Some(-0.0)] {
                w.haggles.push(hail::Haggle { ship: Uuid::Genesis(0), player: Uuid::Genesis(1), channel, asks: 2.0,
                    countered: channel.is_none() });
            }
            for ship in [3, 0] {
                w.turned_away.push(crate::systems::player::turned_away::Row { peer: PeerNo(ship), ship: Uuid::Genesis(ship) });
            }
            for (victim, damage) in [(0, -0.0), (1, 3.5)] {
                w.aggression.push(Entry { victim: Uuid::Genesis(victim), aggressor: Uuid::Genesis(0), at: 7.0, damage,
                    hostile: victim == 1 });
            }
        }
        {
            use crate::systems::missions::*;
            let mut log = MissionLog::EMPTY;
            log.push(Mission { def: DefNo(3), lost: Some(true), fail_cause: Some(crate::systems::missions::FailCause::Scan), on_ship_done_run: Some(false), cargo_loaded: true, auto_abort_pending: Some(false), satisfied: -0.0,
                complete: true, failed: false, ship_done_pending: true, arrived: Some(true) });
            log.live.push(Live { uuid: Uuid::Named(4), mission: 0, observed: true, disabled: false, boarded: true }, &mut w.mission.spill.live);
            *w.group_or_insert::<MissionState>(i1) = MissionState { offer_spent: Some(MissionText(5)),
                ship: Some(MissionShip { mission: MissionText(1), owner: Uuid::Named(2), name: None, subtitle: Some(MissionText(3)), aux: false,
                    untethered: true, owner_disconnected: false, attacks_owner: true }),
                jump: Some(PendingJump { remaining_ms: 12.5, movement: movement(7.0) }),
                credits: Some(-0.0),
                clock: Some(Some(-0.0)),
                log: Some(log),
            };
        }
        {
            use crate::systems::player_escorts::*;
            let s = &mut w.fleet.spill;
            let (stock, payroll) = (List::from_slice(&[(crate::reused::Id::Here(2), 4.0)], &mut s.counts), List::from_slice(&[5, 5, 9], &mut s.ids));
            *w.group_or_insert::<FleetState>(i1) = FleetState {
                marker: Some(Marker { player: Uuid::Genesis(0), parent: None, detached: Some(false),
                    provenance: Some(Provenance::Captured), deal: Deal::Upgrade(crate::reused::Id::Here(3)) }),
                ammo_stock: Some(stock),
                identity: Some(Identity { of: Uuid::Genesis(1), stamp: Some(Stamp { frame: 1 << 40, rng: [0, 1, 2, u32::MAX] }) }), landing: None, owner: Some(PeerNo(1)), disowned: Some(true),
                payroll: Some(payroll), restrict_turrets: Some(false),
            };
        }
        w.group_or_insert::<TravelState>(i1);
        let mut shot = Components::new(Kind::Projectile);
        shot.movement = Some(movement(-3.0));
        shot.create_time = Some(0.0);
        shot.target = Some(Some(Uuid::Genesis(0)));
        shot.projectile = Some(7);
        shot.source = Some(Uuid::Genesis(0));
        shot.owner = Some(Uuid::Genesis(1));
        shot.firing_group = Some(Uuid::Genesis(1));
        shot.guidance = true;
        shot.jam_decision = Some(JamSteer::Track);
        shot.hurtbox = Some(Hull::circle(4.5));
        shot.hit_types = Some(TypeSet::from_bits(1));
        shot.firing_group_govt = Some(2);
        let id = w.mint(IdKind::Projectile);
        let ishot = w.insert(id, shot);
        w.group_or_insert::<ProjectileExtra>(ishot);
        w.group_or_insert::<WorldEntityState>(ishot).room_rules = Some(crate::systems::travel::RoomRules {
            limits_original: true, wormholes_original: false, point_defense_original: true, mass_trick_original: true });
        let mut blast = Components::new(Kind::Blast);
        blast.movement = Some(movement(1.0));
        let id = w.mint(IdKind::ShipExplosion);
        let iblast = w.insert(id, blast);
        w.group_or_insert::<ProjectileExtra>(iblast).blast = Some(Blast { damage: Damage { shield: 1.0, armor: 2.0, ionization: 0.0, ionization_color: 0.0,
            pass_through_shield: 0.5, knockback: -0.0, disable_only: true },
            ignore: Some(Uuid::Genesis(1)), done: Some(false), ship_explosion_mass: Some(30.0), origin: BlastOrigin::Ship(2) });
        // Free the first ship's parts slot: decode must restore the free
        // list and the EMPTY slot.
        w.remove_at(0);
        w.compact();
        assert_eq!(w.ship_parts.free_list(), &[Slot::new(0)]);
        verify_roundtrip(&w).unwrap();
        // And into a world that held something else.
        let s = w.snapshot();
        let mut other = w.clone();
        other.entities.reverse();
        other.ship_parts.alloc(parts);
        other.travel.alloc(TravelState::EMPTY);
        other.restore_from(&s);
        assert_eq!(format!("{:?}", other), format!("{:?}", w));
    }

    /// A ship with lists of these lengths.
    fn with_lists(w: &mut World, k: u32, [state, local, outfits, cargo]: [usize; 4]) {
        let s = &mut w.ship_parts.spill;
        let slot = |k: usize| WeaponSlot { weapon: k as u16 + 1, count: 2.0, firing: true, fire_group: FireGroup::Secondary,
            last_fired: Some(1.0), statics: crate::reused::StaticNo(1), target: Some(Uuid::Genesis(0)) };
        let count = |k: usize| (k as u16, k as f64 + 7.0);
        let parts = ShipParts {
            weapons_state: Some(List::from_slice(&(0..state).map(slot).collect::<Vec<_>>(), &mut s.weapons)),
            weapons_local: Some(List::from_slice(&vec![WeaponLocal { last_fired: 1.0, burst_count: 2.0,
                reloading_burst: true, was_firing: true, exit_index: 1.0, last_shot: None, absent: false }; local], &mut s.locals)),
            outfits: Some(List::from_slice(&(0..outfits).map(count).collect::<Vec<_>>(), &mut s.counts)),
            cargo: Some(List::from_slice(&(0..cargo).map(|k| (CargoKey(k as u32), k as f64 + 7.0)).collect::<Vec<_>>(), &mut s.cargo)),
            ..ShipParts::EMPTY
        };
        let mut c = Components::new(Kind::Ship);
        c.ship = Some(3); // (twins)
        w.insert_with_parts(Uuid::Genesis(k), c, parts);
    }

    /// Room made before changes nothing of a snapshot, and is no more than one takes that grew to it.
    #[test]
    fn room_made_at_once() {
        let mut w = World::new(Time::default(), 16.6, Random { a: 1, b: 2, c: 3, d: 4 }, 0, 0);
        for k in 0..40 {
            with_lists(&mut w, k, [3, 3, 4, 3]);
        }
        let (grown, text) = (w.snapshot(), format!("{w:?}"));
        for old in [Snapshot::new(), World::new(Time::default(), 1.0, Random::new(2), 0, 0).snapshot(), w.snapshot()] {
            let mut s = old;
            let before = s.capacity();
            s.make_room(grown.len());
            let had = s.capacity();
            // (One that is long enough stays.)
            let right = if before >= grown.len() { before..=before } else { grown.len()..=grown.len() + (grown.len() / 32).max(PAD) };
            assert!(right.contains(&had), "{before}, then {had}");
            w.snapshot_into(&mut s);
            assert_eq!(s.len(), grown.len());
            // (A small one may still grow once, by what the writer asks for the ships that come last, and then it has no more than one that grew from nothing.)
            let grew = s.capacity();
            assert!(grew <= had.max(grown.capacity()), "{had}, then {grew}, and {} from nothing", grown.capacity());
            w.snapshot_into(&mut s);
            assert_eq!(s.capacity(), grew);
            let mut back = World::new(Time::default(), 1.0, Random::new(2), 0, 0);
            back.restore_from(&s);
            assert_eq!(format!("{back:?}"), text);
        }
        // Whatever the last one's size was: of nothing yet, of an empty room, far too much, more than there is.
        let empty = World::new(Time::default(), 1.0, Random::new(2), 0, 0);
        for last in [0, 1, empty.snapshot().len(), 4 * grown.len(), usize::MAX] {
            let (mut slot, mut size) = (None, last);
            for (now, len) in [(&w, grown.len()), (&empty, empty.snapshot().len()), (&w, grown.len())] {
                now.snapshot_in(&mut slot, &mut size);
                let mut back = w.clone();
                back.restore_from(slot.as_ref().unwrap());
                assert_eq!((size, back.entities.len()), (len, now.entities.len()), "{last}");
            }
        }
    }

    /// Decode writes only the slots between the destination's and the
    /// snapshot's lengths: restoring a ship with short lists into a parts slot
    /// that held longer ones, inline or not, must still leave blanks past the
    /// end; and the other way round.
    #[test]
    fn restore_over_lists_of_other_lengths() {
        let world = |ships: &[[usize; 4]]| {
            let mut w = World::new(Time::default(), 16.6, Random { a: 1, b: 2, c: 3, d: 4 }, 0, 0);
            for (k, &n) in ships.iter().enumerate() {
                with_lists(&mut w, k as u32, n);
            }
            w
        };
        const FULL: [usize; 4] = [INLINE_WEAPONS, INLINE_WEAPONS, INLINE_OUTFITS, INLINE_CARGO];
        let over = FULL.map(|n| n + 1);
        let far = [300, 300, 300, 300];
        // (The last ones are each other's twins, one of them spilled.)
        let worlds = [world(&[[1, 1, 0, 2]]), world(&[[3, 3, 4, 3]]), world(&[FULL]), world(&[over, [2, 0, 3, 0]]),
            world(&[far, FULL, over]), world(&[FULL, FULL, over, FULL])];
        for a in &worlds {
            assert_eq!(a.check_lists(), Ok(()));
            verify_roundtrip(a).unwrap();
            let s = a.snapshot();
            for b in &worlds {
                let mut other = b.clone();
                other.restore_from(&s);
                assert_eq!(format!("{:?}", other), format!("{:?}", a));
                assert_eq!((other.check_lists(), other.spilled().0), (Ok(()), a.spilled().0));
                let mut copy = b.clone();
                copy.clone_from(a);
                assert_eq!(format!("{:?}", copy), format!("{:?}", a));
            }
        }
        // A ship that goes takes its lists along.
        let mut w = world(&[far, over]);
        w.remove_at(0);
        w.remove_at(1);
        assert_eq!((w.check_lists(), w.spilled().0), (Ok(()), 0));
    }

    /// The same for each list of the player, mission, fleet and world-entity groups.
    #[test]
    fn restore_over_the_other_lists_of_other_lengths() {
        use crate::systems::{encounters::DefenseFleet, missions::*, player::{hail::OwedStrings, nav}, player_escorts};
        let world = |ships: &[[usize; 8]]| {
            let mut w = World::new(Time::default(), 16.6, Random { a: 1, b: 2, c: 3, d: 4 }, 0, 0);
            for (k, &[route, via, dominated, owed, live, payroll, stock, demanders]) in ships.iter().enumerate() {
                let i = w.insert(Uuid::Genesis(k as u32), Components::new(Kind::Ship));
                let ids = |n: usize| (0..n as u16).map(|x| x + 5).collect::<Vec<_>>();
                let (g, s) = w.group_or_insert_split::<PlayerState>(i);
                g.route = Some(List::from_slice(&ids(route), &mut s.ids));
                g.jump_via = Some(List::from_slice(&ids(via), &mut s.ids));
                let owned: Vec<crate::reused::SpobNo> = ids(dominated).into_iter().map(|k| crate::reused::SpobNo(k.into())).collect();
                g.dominated = Some(List::from_slice(&owned, &mut s.spobs));
                let pending: Vec<_> = ids(owed).iter().map(|&x| (x as f64, crate::reused::SpobNo(x.into()), x % 2 == 0)).collect();
                g.owed_strings = Some(OwedStrings { next: 9.0, pending: List::from_slice(&pending, &mut s.owed) });
                let (g, s) = w.group_or_insert_split::<MissionState>(i);
                let log = g.log.insert(MissionLog::EMPTY);
                for u in 0..live {
                    log.register_ship(0, Uuid::Genesis(u as u32 + 1), s);
                }
                let (g, s) = w.group_or_insert_split::<FleetState>(i);
                g.payroll = Some(List::from_slice(&ids(payroll), &mut s.ids));
                g.ammo_stock = Some(List::from_slice(&ids(stock).iter().map(|&x| (crate::reused::Id::Here(x), 1.5)).collect::<Vec<_>>(), &mut s.counts));
                let i = w.insert(Uuid::Named(k as u32), Components::new(Kind::World));
                let (g, s) = w.group_or_insert_split::<WorldEntityState>(i);
                let who: Vec<_> = (0..demanders as u32).map(|x| Uuid::Genesis(x + 1)).collect();
                g.defense_fleet = Some(DefenseFleet { demanders: List::from_slice(&who, &mut s.uuids), launched: 1.0, next_launch: 2.0 });
            }
            w
        };
        const FULL: [usize; 8] = [nav::Route::INLINE, nav::Via::INLINE, nav::Dominated::INLINE, 32, INLINE_LIVE,
            player_escorts::Payroll::INLINE, player_escorts::AmmoStock::INLINE, 16];
        let over = FULL.map(|n| n + 1);
        let worlds = [world(&[[1, 0, 2, 1, 0, 1, 2, 1]]), world(&[FULL]), world(&[over, [2; 8]]), world(&[[700; 8], FULL, over])];
        for a in &worlds {
            assert_eq!(a.check_lists(), Ok(()));
            verify_roundtrip(a).unwrap();
            let s = a.snapshot();
            for b in &worlds {
                let mut other = b.clone();
                other.restore_from(&s);
                assert_eq!(format!("{:?}", other), format!("{:?}", a));
                assert_eq!((other.check_lists(), other.spilled().0), (Ok(()), a.spilled().0));
                assert_eq!(crate::state::hash(&other), crate::state::hash(a));
            }
        }
        let mut w = world(&[[700; 8], over]);
        assert_eq!(w.spilled().0, 16);
        (0..4).for_each(|i| { w.remove_at(i); });
        assert_eq!((w.check_lists(), w.spilled().0), (Ok(()), 0));
    }

    /// missions stage: full mission logs, whose entries MAX_ENTITY_BYTES does
    /// not count, on ship after ship; a buffer that must grow for each.
    #[test]
    fn full_mission_logs() {
        use crate::systems::missions::*;
        let rng = || Random { a: 1, b: 2, c: 3, d: 4 };
        let mut w = World::new(Time::default(), 16.6, rng(), 0, 0);
        for k in 0..6 {
            let i = w.insert(Uuid::Genesis(k), Components::new(Kind::Ship));
            let mut log = MissionLog::EMPTY;
            for d in 0..MAX_MISSIONS {
                log.push(Mission { def: DefNo(d as u32), lost: None, fail_cause: None, on_ship_done_run: None, cargo_loaded: d % 2 == 0, auto_abort_pending: None,
                    satisfied: d as f64, complete: false, failed: true, ship_done_pending: false, arrived: None });
            }
            for u in 0..INLINE_LIVE {
                log.live.push(Live { uuid: Uuid::Genesis(u as u32), mission: (u % MAX_MISSIONS) as u8,
                    observed: true, disabled: false, boarded: u % 3 == 0 }, &mut w.mission.spill.live);
            }
            w.group_or_insert::<MissionState>(i).log = Some(log);
        }
        w.insert(Uuid::Genesis(6), Components::new(Kind::Ship));
        let s = w.snapshot();
        let mut other = World::new(Time::default(), 16.6, rng(), 0, 0);
        other.restore_from(&s);
        assert_eq!(format!("{:?}", other), format!("{:?}", w));
    }

    /// Packed BeamState, derived beam hurtbox, zero-velocity flag (-0.0 vs
    /// +0.0), and fast in-place Kind::Projectile overwrite in both directions.
    #[test]
    fn packed_beams_and_projectile_overwrite_exact() {
        let rng = || Random { a: 7, b: 8, c: 9, d: 10 };
        let mut w1 = World::new(Time::default(), 16.6, rng(), 0, 0);
        // Plain projectile (few fields)
        let mut plain = Components::new(Kind::Projectile);
        plain.projectile = Some(2);
        plain.movement = Some(MovementState::new(
            Position::new(1.0, 2.0), Vec2::new(0.0, 0.0),
            Angle::new(0.5), 0.0, false, 0.0,
            TurnTo::Null, None, None,
        ));
        plain.hurtbox = Some(Hull::circle(3.0));
        let pid = w1.mint(IdKind::Projectile);
        w1.insert(pid, plain);
        // Beams with varied BeamState + derived and non-derived hurtboxes + (-0.0, 0.0) velocity
        for k in 0..4u16 {
            let mut bm = Components::new(Kind::Beam);
            let vel = if k == 0 { Vec2::new(0.0, 0.0) } else if k == 1 { Vec2::new(-0.0, 0.0) } else { Vec2::new(1.0, -0.0) };
            let ms = MovementState::new(
                Position::new(k as f64 * 10.0, -5.0), vel,
                Angle::new(0.25 * k as f64), 0.0, false, 0.0,
                TurnTo::Absent, None, None,
            );
            bm.movement = Some(ms);
            let mut h = Hull::beam(4.0, 200.0);
            if k < 3 { pose_hull_from_movement(&mut h, &ms, None); }
            bm.hurtbox = Some(h);
            bm.hit_types = Some(TypeSet::from_bits(3));
            let bid = w1.mint(IdKind::Beam);
            let bi = w1.insert(bid, bm);
            w1.group_or_insert::<ProjectileExtra>(bi).beam = Some(BeamState {
                weapon: k,
                point_to_target: k % 2 == 0,
                exit_point_data: match k {
                    0 => Some(ExitPointData { position: [1.0, -2.0, 0.0], up_compress: [100.0, 100.0], down_compress: [100.0, 100.0] }),
                    1 => Some(ExitPointData { position: [0.0, 0.0, -0.0], up_compress: [0.0, 0.0], down_compress: [0.0, 0.0] }),
                    2 => Some(ExitPointData { position: [3.0, 4.0, 5.0], up_compress: [80.0, 60.0], down_compress: [80.0, 60.0] }),
                    _ => Some(ExitPointData { position: [-1.0, 2.0, -3.0], up_compress: [90.0, 80.0], down_compress: [70.0, 60.0] }),
                },
                hit_dist: (k % 2 == 1).then_some(42.5),
                target_hit: (k == 2).then_some(Uuid::Genesis(0)),
                aim_offset: match k { 0 => 0.0, 1 => -0.0, _ => 0.125 },
                count_rate: match k { 0 => None, 1 => Some(30.0), 2 => Some(56.0), _ => Some(-0.0) },
            });
        }
        verify_roundtrip(&w1).unwrap();

        // Rich projectile (shield, armor, hitbox, sub_counts, family_budget, tractor_pulls, world_entity)
        let mut w2 = World::new(Time::default(), 16.6, rng(), 0, 0);
        let mut rich = Components::new(Kind::Projectile);
        rich.projectile = Some(2);
        rich.movement = Some(movement(5.0));
        rich.physics = Some(MovementPhysics { max_velocity: 400.0, turn_rate: 3.0, acceleration: 200.0,
            movement_type: MovementType::Inertial });
        rich.create_time = Some(100.0);
        rich.target = Some(Some(Uuid::Genesis(0)));
        rich.source = Some(Uuid::Genesis(1));
        rich.owner = Some(Uuid::Genesis(1));
        rich.firing_group = Some(Uuid::Genesis(2));
        rich.guidance = true;
        rich.has_prox_fuse = true;
        rich.jam_decision = Some(JamSteer::VeerAway);
        rich.shield = Some(Stat { current: 5.0, recharge: 0.0, max: 10.0, min: -0.0 });
        rich.armor = Some(Stat { current: 2.0, recharge: 0.0, max: 5.0, min: 0.0 });
        rich.hitbox = Some(Hull::circle(5.0));
        rich.hurtbox = Some(Hull::circle(6.0));
        rich.vulnerable_to = Some(TypeSet::from_bits(2));
        rich.hit_types = Some(TypeSet::from_bits(1));
        rich.firing_group_govt = Some(4);
        let rid = w2.mint(IdKind::Projectile);
        let ri = w2.insert(rid, rich);
        let x = w2.group_or_insert::<ProjectileExtra>(ri);
        x.sub_counts = Some(SubCounts::default().incremented(3).incremented(5));
        x.family_budget = Some(12.0);
        x.tractor_pulls = Some(true);
        w2.group_or_insert::<WorldEntityState>(ri).room_speed = Some(1.5);
        verify_roundtrip(&w2).unwrap();

        // Overwrite rich -> plain and plain -> rich in place (exercises Kind::Projectile fast path).
        let (s1, s2) = (w1.snapshot(), w2.snapshot());
        let mut dst = w2.clone();
        dst.restore_from(&s1);
        assert_eq!(format!("{:?}", dst), format!("{:?}", w1));
        dst.restore_from(&s2);
        assert_eq!(format!("{:?}", dst), format!("{:?}", w2));
    }
}
