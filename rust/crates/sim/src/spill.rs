//! Lists with no largest size: inline up to `N` entries, whole in a pool beyond
//! (rust/DESIGN_CAPS.md section 3).
//!
//! - All or nothing: a list is inline exactly if it has at most `N` entries. So
//!   its form never depends on what it went through, and every reader gets one
//!   slice (`of`, `edit`) for one branch.
//! - The pools of a table's groups are `SlotTable::spill`: they go wherever the
//!   table goes (`weapons_system` takes it out of the World).
//! - A spilled list has one owner. `List` is not `Copy` or `Clone`, nor is anything
//!   that holds one, so the compiler names every place that would make a second:
//!   a list for another World or another ship is `dup`ed. What it cannot name is a
//!   list assigned over or dropped: `release` it first, or `set` it in place.
//!   `World::check_lists` finds both.
//! - Handles are nobody's business: a snapshot holds contents, trace and digest see
//!   slices, and `groups::Whole` prints a group with its lists' contents.

use crate::components::{ShipParts, WeaponLocal, WeaponSlot};
use crate::groups::{Raw, Slot};
use std::fmt::{self, Debug};
use std::mem::size_of;

/// What a list holds: `BLANK` fills its unused inline slots.
pub trait Item: Copy + Debug + PartialEq + 'static {
    const BLANK: Self;
}
impl Item for crate::reused::SpobNo {
    const BLANK: Self = crate::reused::SpobNo(0);
}
impl Item for u16 {
    const BLANK: u16 = 0;
}
impl Item for crate::world::Uuid {
    const BLANK: Self = crate::world::Uuid::Genesis(0);
}
impl Item for (u16, f64) {
    const BLANK: Self = (0, 0.0);
}
impl Item for (crate::reused::Id, f64) {
    const BLANK: Self = (crate::reused::Id::Here(0), 0.0);
}
impl Item for (crate::reused::CargoKey, f64) {
    const BLANK: Self = (crate::reused::CargoKey(0), 0.0);
}
impl Item for crate::systems::player::hail::Owed {
    const BLANK: Self = (0.0, crate::reused::SpobNo(0), false);
}
impl Item for WeaponSlot {
    const BLANK: Self = WeaponSlot::BLANK;
}
impl Item for WeaponLocal {
    const BLANK: Self = WeaponLocal { last_fired: 0.0, burst_count: 0.0, reloading_burst: false, was_firing: false,
        exit_index: 0.0, last_shot: None, absent: false };
}

/// How many entries are held inline: `n`, but 2 at most in the build that tests the
/// pools (rust/tiny.sh), in which nearly every list outgrows them.
pub const fn inline(n: usize) -> usize {
    if cfg!(feature = "tiny_lists") && n > 2 { 2 } else { n }
}
// No game is to run on that build: its feature alone does not compile.
#[cfg(feature = "tiny_lists")]
const _: () = assert!(option_env!("NOVA_TINY_LISTS").is_some(), "tiny_lists is for rust/tiny.sh, which sets NOVA_TINY_LISTS");

/// The lists of one type that are over their `N`. Freed ones keep their
/// allocation and are used again, last freed first.
pub struct Pool<T> {
    lists: Vec<Vec<T>>,
    free: Vec<Slot>,
}

impl<T> Default for Pool<T> {
    fn default() -> Self {
        Self::NEW
    }
}

impl<T> Pool<T> {
    pub const NEW: Self = Pool { lists: Vec::new(), free: Vec::new() };
}

/// (No contents: whoever owns a list prints it, `SlotTable`'s `Debug`.)
impl<T> Debug for Pool<T> {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("Pool")
    }
}

impl<T: Item> Pool<T> {
    /// An empty list.
    fn take(&mut self) -> Slot {
        self.free.pop().unwrap_or_else(|| {
            self.lists.push(Vec::new());
            Slot::new(self.lists.len() as u32 - 1)
        })
    }
    fn give_back(&mut self, h: Slot) {
        self.lists[h.index()].clear();
        self.free.push(h);
    }
    #[cold]
    #[inline(never)]
    fn list(&self, h: Slot) -> &[T] {
        &self.lists[h.index()]
    }
    #[cold]
    #[inline(never)]
    fn list_mut(&mut self, h: Slot) -> &mut Vec<T> {
        &mut self.lists[h.index()]
    }
    /// Every list free: a restore takes them anew.
    #[inline]
    pub fn reset(&mut self) {
        if self.lists.is_empty() {
            return;
        }
        self.lists.iter_mut().for_each(|l| l.clear());
        self.free.clear();
        self.free.extend((0..self.lists.len() as u32).rev().map(Slot::new));
    }
    /// The same lists under the same handles, for a copy of the whole table.
    #[inline]
    pub fn copy_from(&mut self, src: &Pool<T>) {
        if self.lists.is_empty() && src.lists.is_empty() {
            return;
        }
        self.lists.resize_with(src.lists.len(), Vec::new);
        for (to, from) in self.lists.iter_mut().zip(&src.lists) {
            crate::world::copy_vec(to, from);
        }
        self.free.clone_from(&src.free);
    }
    /// Free lists in front of what comes, in an odd order (`World::shuffle_lists`).
    fn tangle(&mut self, n: usize) {
        let mut all: Vec<Slot> = (0..n).map(|_| self.take()).collect();
        for k in 0..n {
            self.give_back(all.swap_remove(k * 7 % (n - k)));
        }
    }
    /// Lists in use.
    pub fn used(&self) -> usize {
        self.lists.len() - self.free.len()
    }
    /// Bytes allocated.
    pub fn bytes(&self) -> usize {
        self.lists.iter().map(|l| l.capacity() * size_of::<T>()).sum::<usize>()
            + self.lists.capacity() * size_of::<Vec<T>>() + self.free.capacity() * size_of::<Slot>()
    }
    /// `Err` unless each list is owned once or free once. `owners`: a handle for each
    /// owner there is.
    pub fn check(&self, owners: &[Slot]) -> Result<(), String> {
        let (mut owned, mut free) = (vec![0u32; self.lists.len()], vec![0u32; self.lists.len()]);
        for (count, handles) in [(&mut owned, owners), (&mut free, &self.free[..])] {
            for h in handles {
                *count.get_mut(h.index()).ok_or_else(|| format!("no list {:?}", h))? += 1;
            }
        }
        match (0..self.lists.len()).find(|&k| owned[k] + free[k] != 1) {
            None => Ok(()),
            Some(k) => Err(format!("list {}: {} owners, {} times free", k, owned[k], free[k])),
        }
    }
}

/// What a group's lists spill into: `()` for a group without any.
pub trait Pools: Default + 'static {
    fn reset(&mut self);
    fn copy_from(&mut self, src: &Self);
    /// Lists in use.
    fn used(&self) -> usize;
    fn bytes(&self) -> usize;
    fn tangle(&mut self, n: usize);
    /// `Pool::check` of each, with those of `owners` that are of its type.
    fn check(&self, owners: &[(&'static str, Slot)]) -> Result<(), String>;
}
impl Pools for () {
    #[inline(always)]
    fn reset(&mut self) {}
    #[inline(always)]
    fn copy_from(&mut self, _src: &()) {}
    fn used(&self) -> usize { 0 }
    fn bytes(&self) -> usize { 0 }
    fn tangle(&mut self, _: usize) {}
    fn check(&self, owners: &[(&'static str, Slot)]) -> Result<(), String> {
        assert!(owners.is_empty());
        Ok(())
    }
}
/// The pool among these for lists of `T`.
pub trait Has<T>: Pools {
    fn pool(&self) -> &Pool<T>;
    fn pool_mut(&mut self) -> &mut Pool<T>;
}

/// Declares what a table's groups spill into, one pool a type.
macro_rules! pools {
    ($(#[$meta:meta])* $name:ident { $($pool:ident: $t:ty),* }) => {
        $(#[$meta])*
        #[derive(Debug, Default)]
        pub struct $name {
            $(pub $pool: Pool<$t>,)*
        }
        impl $name {
            pub const NEW: Self = $name { $($pool: Pool::NEW),* };
        }
        impl Pools for $name {
            #[inline]
            fn reset(&mut self) { $(self.$pool.reset();)* }
            #[inline]
            fn copy_from(&mut self, src: &Self) { $(self.$pool.copy_from(&src.$pool);)* }
            fn used(&self) -> usize { 0 $(+ self.$pool.used())* }
            fn bytes(&self) -> usize { 0 $(+ self.$pool.bytes())* }
            fn tangle(&mut self, n: usize) { $(self.$pool.tangle(n);)* }
            fn check(&self, owners: &[(&'static str, Slot)]) -> Result<(), String> {
                $(
                    let of: Vec<Slot> = owners.iter().filter(|o| o.0 == std::any::type_name::<$t>()).map(|o| o.1).collect();
                    self.$pool.check(&of).map_err(|e| format!("{}: {}", stringify!($pool), e))?;
                )*
                Ok(())
            }
        }
        $(impl Has<$t> for $name {
            #[inline(always)]
            fn pool(&self) -> &Pool<$t> { &self.$pool }
            #[inline(always)]
            fn pool_mut(&mut self) -> &mut Pool<$t> { &mut self.$pool }
        })*
    };
}

pools! {
    /// Of `ShipParts`: oütfs and cargo, `WeaponsState`, `WeaponsLocal`.
    Spill { counts: (u16, f64), cargo: (crate::reused::CargoKey, f64), weapons: WeaponSlot, locals: WeaponLocal }
}
pools! {
    /// Of `PlayerState`: a route and a jump's hops; the dominated stellars; strings unanswered.
    PlayerSpill { ids: u16, spobs: crate::reused::SpobNo, owed: crate::systems::player::hail::Owed }
}
pools! {
    /// Of `FleetState`: the payroll; a prize's rounds.
    FleetSpill { ids: u16, counts: (crate::reused::Id, f64) }
}
pools! {
    /// Of `MissionState`: the ships a pilot's missions track.
    MissionSpill { live: crate::systems::missions::state::Live }
}
pools! {
    /// Of `WorldEntityState`: who demands tribute of a stellar.
    WorldEntitySpill { uuids: crate::world::Uuid }
}

/// For what has no World (a static entity).
pub static NO_SPILL: Spill = Spill::NEW;

/// A list as `Owns::lists` shows it.
pub struct Seen<'a> {
    pub name: &'static str,
    /// The type of its entries, and so its pool.
    pub of: &'static str,
    /// In the pool, if it is not inline.
    pub at: Option<Slot>,
    pub len: usize,
    /// The most entries it holds inline.
    pub inline: usize,
    pub entries: &'a dyn Debug,
    /// What is wrong with it by itself.
    pub wrong: Option<String>,
}

/// A field of a group, or a group: what lists it owns in the pools `P`. (A `Copy` type owns
/// none; a struct of fields asks each, `owns_by_field`.)
pub trait Owns<P>: Sized {
    /// Gives its lists back. It is overwritten or cleared next.
    fn release(&mut self, pools: &mut P);
    /// Another one with the same contents, whose lists are its own, in `to`.
    fn dup(&self, from: &P, to: &mut P) -> Self;
    /// Shows `see` each of its lists.
    fn lists(&self, name: &'static str, pools: &P, see: &mut dyn FnMut(Seen));
    /// Whether the contents are the same.
    fn equal(&self, pools: &P, o: &Self, o_pools: &P) -> bool;
}
impl<T: Copy + PartialEq, P> Owns<P> for T {
    #[inline(always)]
    fn release(&mut self, _: &mut P) {}
    #[inline(always)]
    fn dup(&self, _: &P, _: &mut P) -> T { *self }
    #[inline(always)]
    fn lists(&self, _: &'static str, _: &P, _: &mut dyn FnMut(Seen)) {}
    #[inline(always)]
    fn equal(&self, _: &P, o: &T, _: &P) -> bool { self == o }
}
/// (Not a blanket for `Option`: it would meet the one above.) An optional field's.
pub(crate) mod optional {
    use super::*;
    #[inline(always)]
    pub fn release<P, T: Owns<P>>(x: &mut Option<T>, pools: &mut P) {
        if let Some(x) = x { x.release(pools); }
    }
    #[inline(always)]
    pub fn dup<P, T: Owns<P>>(x: &Option<T>, from: &P, to: &mut P) -> Option<T> {
        x.as_ref().map(|x| x.dup(from, to))
    }
    #[inline(always)]
    pub fn lists<P, T: Owns<P>>(x: &Option<T>, name: &'static str, pools: &P, see: &mut dyn FnMut(Seen)) {
        if let Some(x) = x { x.lists(name, pools, see); }
    }
    #[inline(always)]
    pub fn equal<P, T: Owns<P>>(x: &Option<T>, pools: &P, o: &Option<T>, o_pools: &P) -> bool {
        match (x, o) {
            (Some(x), Some(o)) => x.equal(pools, o, o_pools),
            (x, o) => x.is_none() && o.is_none(),
        }
    }
}
/// `Owns` of a struct: every field's (destructured without `..`). `optional` for a group, whose
/// fields are Options.
macro_rules! owns_by_field {
    ($t:ident in $p:ty: $($field:ident),*) => {
        impl crate::spill::Owns<$p> for $t {
            #[inline]
            fn release(&mut self, pools: &mut $p) {
                let $t { $($field),* } = self;
                $(crate::spill::Owns::<$p>::release($field, pools);)*
            }
            fn dup(&self, from: &$p, to: &mut $p) -> Self {
                let $t { $($field),* } = self;
                $t { $($field: crate::spill::Owns::<$p>::dup($field, from, to)),* }
            }
            fn lists(&self, _: &'static str, pools: &$p, see: &mut dyn FnMut(crate::spill::Seen)) {
                let $t { $($field),* } = self;
                $(crate::spill::Owns::<$p>::lists($field, stringify!($field), pools, see);)*
            }
            fn equal(&self, pools: &$p, o: &Self, o_pools: &$p) -> bool {
                let $t { $($field),* } = self;
                $(crate::spill::Owns::<$p>::equal($field, pools, &o.$field, o_pools))&&*
            }
        }
    };
    (optional $t:ident in $p:ty: $($field:ident),*) => {
        impl crate::spill::Owns<$p> for $t {
            #[inline]
            fn release(&mut self, pools: &mut $p) {
                let $t { $($field),* } = self;
                $(crate::spill::optional::release($field, pools);)*
            }
            fn dup(&self, from: &$p, to: &mut $p) -> Self {
                let $t { $($field),* } = self;
                $t { $($field: crate::spill::optional::dup($field, from, to)),* }
            }
            fn lists(&self, _: &'static str, pools: &$p, see: &mut dyn FnMut(crate::spill::Seen)) {
                let $t { $($field),* } = self;
                $(crate::spill::optional::lists($field, stringify!($field), pools, see);)*
            }
            fn equal(&self, pools: &$p, o: &Self, o_pools: &$p) -> bool {
                let $t { $($field),* } = self;
                $(crate::spill::optional::equal($field, pools, &o.$field, o_pools))&&*
            }
        }
    };
}
pub(crate) use owns_by_field;

pub struct List<T, const N: usize> {
    n: u32,
    /// The pool's list, exactly if `n > N`; all of `inline` is blank then.
    at: Option<Slot>,
    /// Blank from `n` on.
    inline: [T; N],
}

// SAFETY: a number, a handle and an array of `Copy` values.
unsafe impl<T: Item, const N: usize> Raw for List<T, N> {}

/// `Debug` of a spilled list, for `groups::Whole` to put its entries in place of.
pub(crate) fn mark(of: &str, at: Slot) -> String {
    format!("<spilled {} {:?}>", of, at)
}

impl<T: Item, const N: usize> Debug for List<T, N> {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        if let Some(h) = self.at {
            return f.write_str(&mark(std::any::type_name::<T>(), h));
        }
        crate::state::Listed(&self.inline, self.n as usize, &T::BLANK).fmt(f)
    }
}

impl<T: Item, const N: usize> Default for List<T, N> {
    fn default() -> Self {
        Self::EMPTY
    }
}

impl<T: Item, const N: usize> List<T, N> {
    pub const EMPTY: Self = List { n: 0, at: None, inline: [T::BLANK; N] };
    /// The most entries it holds inline.
    pub const INLINE: usize = N;

    #[inline(always)]
    pub fn len(&self) -> usize {
        self.n as usize
    }
    #[inline(always)]
    pub fn is_empty(&self) -> bool {
        self.n == 0
    }
    #[inline(always)]
    pub fn is_spilled(&self) -> bool {
        self.at.is_some()
    }
    /// Its entries, if they are inline.
    #[inline(always)]
    pub(crate) fn inline(&self) -> Option<&[T]> {
        match self.at {
            None => Some(&self.inline[..self.n as usize]),
            Some(_) => None,
        }
    }
    #[inline(always)]
    pub fn of<'a>(&'a self, pool: &'a Pool<T>) -> &'a [T] {
        match self.at {
            None => &self.inline[..self.n as usize],
            Some(h) => pool.list(h),
        }
    }
    #[inline(always)]
    pub fn edit<'a>(&'a mut self, pool: &'a mut Pool<T>) -> &'a mut [T] {
        match self.at {
            None => &mut self.inline[..self.n as usize],
            Some(h) => pool.list_mut(h),
        }
    }
    /// The only place where a list changes its length, and so its form.
    #[inline(always)]
    pub fn resize(&mut self, n: usize, pool: &mut Pool<T>) {
        if n != self.n as usize {
            self.resize_to(n, pool);
        }
    }
    #[inline(never)]
    fn resize_to(&mut self, n: usize, pool: &mut Pool<T>) {
        let old = self.n as usize;
        match self.at {
            None if n <= N => {
                if n < old {
                    self.inline[n..old].fill(T::BLANK);
                }
            }
            None => {
                let h = pool.take();
                let v = pool.list_mut(h);
                v.extend_from_slice(&self.inline[..old]);
                v.resize(n, T::BLANK);
                self.inline[..old].fill(T::BLANK);
                self.at = Some(h);
            }
            Some(h) if n > N => pool.list_mut(h).resize(n, T::BLANK),
            Some(h) => {
                self.inline[..n].copy_from_slice(&pool.list(h)[..n]);
                pool.give_back(h);
                self.at = None;
            }
        }
        self.n = n as u32;
    }
    pub fn push(&mut self, x: T, pool: &mut Pool<T>) {
        let n = self.len();
        self.resize(n + 1, pool);
        self.edit(pool)[n] = x;
    }
    /// The rest moves up one (`Map.delete`).
    pub fn remove(&mut self, at: usize, pool: &mut Pool<T>) {
        let n = self.len();
        self.edit(pool).copy_within(at + 1.., at);
        self.resize(n - 1, pool);
    }
    /// `splice(0, k)`.
    pub fn drop_front(&mut self, k: usize, pool: &mut Pool<T>) {
        self.edit(pool).copy_within(k.., 0);
        self.resize(self.len() - k, pool);
    }
    /// `unshift(...v)`.
    pub fn push_front(&mut self, v: &[T], pool: &mut Pool<T>) {
        let n = self.len();
        self.resize(n + v.len(), pool);
        let l = self.edit(pool);
        l.copy_within(..n, v.len());
        l[..v.len()].copy_from_slice(v);
    }
    /// The entries of `v` in place of its own.
    pub fn set(&mut self, v: &[T], pool: &mut Pool<T>) {
        self.resize(v.len(), pool);
        self.edit(pool).copy_from_slice(v);
    }
    pub fn from_slice(v: &[T], pool: &mut Pool<T>) -> Self {
        let mut l = Self::EMPTY;
        l.set(v, pool);
        l
    }
    /// A list of its own in `to`, with the entries this one has in `from`.
    pub fn dup(&self, from: &Pool<T>, to: &mut Pool<T>) -> Self {
        match self.at {
            None => List { n: self.n, at: None, inline: self.inline },
            Some(h) => Self::from_slice(from.list(h), to),
        }
    }
    /// Its place in the pool is free again, and it is empty.
    #[inline]
    pub fn release(&mut self, pool: &mut Pool<T>) {
        if let Some(h) = self.at.take() {
            pool.give_back(h);
            self.n = 0;
        }
    }
    /// A restore's, over what its slot last held: `n` entries, for the caller to
    /// fill. (The pool was reset since: what the slot had in it is no list now,
    /// and leaves blanks inline.)
    #[inline(always)]
    pub(crate) fn restore<'a>(&'a mut self, n: usize, pool: &'a mut Pool<T>) -> &'a mut [T] {
        if self.at.is_some() {
            self.at = None;
            self.n = 0;
        }
        if n <= N {
            let old = self.n as usize;
            if old > n {
                self.inline[n..old].fill(T::BLANK);
            }
            self.n = n as u32;
        } else {
            self.resize_to(n, pool);
        }
        self.edit(pool)
    }

    /// Whether it has the form its length says, and blanks where nothing is.
    fn wrong(&self, pool: &Pool<T>) -> Option<String> {
        let n = self.n as usize;
        if (n > N) != self.at.is_some() {
            return Some(format!("{} entries (at most {} inline), spilled: {}", n, N, self.at.is_some()));
        }
        let used = if self.at.is_some() { 0 } else { n };
        if self.inline[used..].iter().any(|x| *x != T::BLANK) {
            return Some("an unused slot that is not blank".into());
        }
        let there = self.at.map(|h| pool.lists.get(h.index()).map(|l| l.len()));
        there.filter(|&t| t != Some(n)).map(|t| format!("{} entries, {:?} in the pool", n, t))
    }
}

impl<T: Item, const N: usize, P: Has<T>> Owns<P> for List<T, N> {
    #[inline]
    fn release(&mut self, pools: &mut P) { List::release(self, pools.pool_mut()) }
    fn dup(&self, from: &P, to: &mut P) -> Self { List::dup(self, from.pool(), to.pool_mut()) }
    fn lists(&self, name: &'static str, pools: &P, see: &mut dyn FnMut(Seen)) {
        let wrong = self.wrong(pools.pool());
        let entries: &[T] = if wrong.is_some() { &[] } else { self.of(pools.pool()) };
        see(Seen { name, of: std::any::type_name::<T>(), at: self.at, len: self.len(), inline: N, entries: &entries, wrong });
    }
    fn equal(&self, pools: &P, o: &Self, o_pools: &P) -> bool { self.of(pools.pool()) == o.of(o_pools.pool()) }
}

impl<const N: usize> List<WeaponLocal, N> {
    /// `DefaultMap.get` of wëap `k` of the `of` there are, by itself: the others that
    /// have no entry get none.
    pub fn entry<'a>(&'a mut self, k: usize, of: usize, pool: &'a mut Pool<WeaponLocal>) -> &'a mut WeaponLocal {
        let n = self.len();
        self.resize(n.max(of), pool);
        let l = self.edit(pool);
        l[n..].iter_mut().for_each(|l| l.absent = true);
        l[k].absent = false;
        &mut l[k]
    }
}

impl ShipParts {
    #[inline(always)]
    pub fn state_in<'a>(&'a self, s: &'a Spill) -> Option<&'a [WeaponSlot]> {
        self.weapons_state.as_ref().map(|l| l.of(&s.weapons))
    }
    #[inline(always)]
    pub fn local_in<'a>(&'a self, s: &'a Spill) -> Option<&'a [WeaponLocal]> {
        self.weapons_local.as_ref().map(|l| l.of(&s.locals))
    }
    #[inline(always)]
    pub fn outfits_in<'a>(&'a self, s: &'a Spill) -> Option<&'a [(u16, f64)]> {
        self.outfits.as_ref().map(|l| l.of(&s.counts))
    }
    #[inline(always)]
    pub fn cargo_in<'a>(&'a self, s: &'a Spill) -> Option<&'a [(crate::reused::CargoKey, f64)]> {
        self.cargo.as_ref().map(|l| l.of(&s.cargo))
    }
    #[inline(always)]
    pub fn state_mut<'a>(&'a mut self, s: &'a mut Spill) -> Option<&'a mut [WeaponSlot]> {
        self.weapons_state.as_mut().map(|l| l.edit(&mut s.weapons))
    }
    /// Its lists go from `from` to `to` with it.
    pub fn moved(mut self, from: &mut Spill, to: &mut Spill) -> ShipParts {
        let own = self.dup(from, to);
        self.release(from);
        own
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    type L = List<(u16, f64), 4>;

    fn fill(l: &mut L, p: &mut Pool<(u16, f64)>, keys: std::ops::Range<u16>) {
        for k in keys {
            l.push((k, k as f64), p);
        }
    }
    fn keys(l: &L, p: &Pool<(u16, f64)>) -> Vec<u16> {
        l.of(p).iter().map(|x| x.0).collect()
    }

    /// Every list there is, and whether each list of the pool has its one owner.
    fn check(p: &Pool<(u16, f64)>, lists: &[&L]) -> Result<(), String> {
        lists.iter().try_for_each(|l| l.wrong(p).map_or(Ok(()), Err))?;
        p.check(&lists.iter().filter_map(|l| l.at).collect::<Vec<_>>())
    }

    #[test]
    fn a_list_crosses_its_size_both_ways() {
        let mut p = Pool::default();
        let mut l = L::EMPTY;
        fill(&mut l, &mut p, 1..5);
        assert!(!l.is_spilled() && p.used() == 0);
        fill(&mut l, &mut p, 5..7);
        assert!(l.is_spilled() && p.used() == 1);
        assert_eq!(keys(&l, &p), [1, 2, 3, 4, 5, 6]);
        l.remove(0, &mut p);
        assert_eq!(keys(&l, &p), [2, 3, 4, 5, 6]);
        l.remove(2, &mut p);
        assert!(!l.is_spilled() && p.used() == 0);
        assert_eq!(keys(&l, &p), [2, 3, 5, 6]);
        l.remove(3, &mut p);
        assert_eq!(l.inline[3], (0, 0.0));
        check(&p, &[&l]).unwrap();
    }

    /// Against a plain Vec, two lists in one pool, under edits drawn at random.
    #[test]
    fn as_a_vec_under_random_edits() {
        let mut r = detmath::Random::new(7);
        let mut p = Pool::default();
        let (mut l, mut v) = ([L::EMPTY, L::EMPTY], [Vec::new(), Vec::new()]);
        let (mut out, mut back) = (0, 0);
        for step in 0..20000 {
            let mut below = |n: usize| (r.next() * n as f64) as usize;
            let k = below(2);
            let (was, x) = (l[k].is_spilled(), (step as u16, step as f64));
            match below(10) {
                0..=2 if v[k].len() < 9 => { l[k].push(x, &mut p); v[k].push(x); }
                3..=5 if !v[k].is_empty() => { let at = below(v[k].len()); l[k].remove(at, &mut p); v[k].remove(at); }
                6 => { let n = below(10); l[k].resize(n, &mut p); v[k].resize(n, (0, 0.0)); }
                7 => {
                    let own = l[1 - k].of(&p).to_vec();
                    l[k].set(&own, &mut p);
                    v[k] = v[1 - k].clone();
                }
                8 => { let at = below(v[k].len() + 1); l[k].drop_front(at, &mut p); v[k].drain(..at); }
                9 if v[k].len() < 9 => { l[k].push_front(&[x, (7, 7.0)], &mut p); v[k].splice(0..0, [x, (7, 7.0)]); }
                _ => {}
            }
            out += (!was && l[k].is_spilled()) as u32;
            back += (was && !l[k].is_spilled()) as u32;
            assert_eq!([l[0].of(&p), l[1].of(&p)], [&v[0][..], &v[1][..]]);
            check(&p, &[&l[0], &l[1]]).unwrap();
        }
        assert!(out > 1000 && back > 1000, "{out} {back}");
    }

    #[test]
    fn lists_are_used_again() {
        let mut p = Pool::default();
        for _ in 0..1000 {
            let (mut a, mut b) = (L::EMPTY, L::EMPTY);
            fill(&mut a, &mut p, 0..9);
            fill(&mut b, &mut p, 10..19);
            let mut from = Pool::default();
            from.copy_from(&p);
            let mut c = a.dup(&from, &mut p);
            assert_eq!(keys(&c, &p), keys(&a, &p));
            check(&p, &[&a, &b, &c]).unwrap();
            [&mut a, &mut b, &mut c].into_iter().for_each(|l| l.release(&mut p));
        }
        assert_eq!((p.lists.len(), p.used()), (3, 0));
    }

    /// The check finds a list with two owners, one with none, and one that is owned and free.
    #[test]
    fn wrong_owners_are_found() {
        let mut p = Pool::default();
        let l = L::from_slice(&[(1, 1.0); 5], &mut p);
        let copy = List { at: l.at, ..L::EMPTY };
        assert!(check(&p, &[&l, &copy]).is_err());
        let copy = List { n: 5, ..copy };
        assert_eq!(check(&p, &[&l]), Ok(()));
        assert!(check(&p, &[&l, &copy]).unwrap_err().contains("2 owners, 0 times free"));
        assert!(check(&p, &[]).unwrap_err().contains("0 owners, 0 times free"));
        p.free.push(l.at.unwrap());
        assert!(check(&p, &[&l]).unwrap_err().contains("1 owners, 1 times free"));
    }

    #[test]
    fn a_restore_takes_lists_anew() {
        let mut p = Pool::default();
        let mut long = L::from_slice(&[(1, 1.0); 5], &mut p);
        p.reset();
        long.restore(2, &mut p).fill((7, 7.0));
        assert_eq!(long.inline, [(7, 7.0), (7, 7.0), (0, 0.0), (0, 0.0)]);
        long.restore(6, &mut p).fill((8, 8.0));
        assert_eq!((long.inline, long.len(), p.used()), ([(0, 0.0); 4], 6, 1));
    }
}
