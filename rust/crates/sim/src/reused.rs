//! Tables of what a bundle and the records name (uuids, peers, missions, names, notices), whose
//! numbers are used again once nothing refers to them: so no limit depends on how
//! many ever came, only on how many are there (DESIGN_CAPS.md, 11).
//!
//! **What is in use** is asked by printing: each number has a type of its own, whose `Debug`
//! notes it while `mark` runs. What can hold a number (a `World` with all its groups and lists, a
//! read record, what `Data` keeps for good) prints everything it has, by derived `Debug`s and by
//! patterns without `..`; so a new field cannot be forgotten, and `crate::state` already
//! compares worlds by the same text.
//!
//! Not part of the room's agreement: a number is seen by nobody, digest, trace and order go by
//! the strings. Every peer calls `crate::unused::free` when it likes, or never.

use std::cell::RefCell;
use std::fmt::{Debug, Write};
use std::marker::PhantomData;

/// Where the row of a freed number would be seen, if one were still in use somewhere.
const GONE: &str = "\u{0}gone";

/// The numbers of one table.
pub trait Number: Copy {
    /// Its place in `Marks`.
    const TABLE: usize;
    fn of(i: usize) -> Self;
    fn at(self) -> usize;
}

/// What a table holds.
pub trait Row: PartialEq + Debug {
    fn gone() -> Self;
    /// What tells it from any other row: its text. (-0 is another number than 0.)
    fn key(&self) -> String {
        format!("{:?}", self)
    }
}
impl Row for String {
    fn gone() -> String { GONE.into() }
    fn key(&self) -> String { self.clone() }
}
impl Row for serde_json::Value {
    fn gone() -> serde_json::Value { GONE.into() }
}
impl Row for (&'static str, serde_json::Value) {
    fn gone() -> Self { (GONE, GONE.into()) }
}
impl Row for Vec<(String, f64)> {
    fn gone() -> Self { vec![(GONE.into(), f64::NAN)] }
}
impl Row for crate::digest::WeaponStateStatic {
    fn gone() -> Self { Self { ammo_outfits: Some(vec![GONE.into()]), ..Default::default() } }
    /// (`outfits::bring` adds thousands at once, and all alike but for the rounds: those come first, and no number is printed in full.)
    fn key(&self) -> String {
        let Self { reach, sub_reach, suicide_reach, turreted, ammo_outfits, ammo, missing, fire_group } = self;
        let bits = [reach, sub_reach, suicide_reach].map(|r| r.map(f64::to_bits));
        format!("{ammo:?}{ammo_outfits:?}{bits:x?}{turreted:?}{missing:?}{fire_group:?}")
    }
}
impl Row for crate::systems::missions::state::MissionDef {
    fn gone() -> Self { Self { accepted_at: GONE.into(), ..Default::default() } }
}

macro_rules! numbers {
    ($n:literal tables: $($(#[$d:meta])* $name:ident($t:ty) = $k:literal;)*) => {
        /// How many there are.
        pub const TABLES: usize = $n;
        $(
            $(#[$d])*
            #[derive(Clone, Copy, Default, PartialEq, Eq, PartialOrd, Ord, Hash)]
            pub struct $name(pub(crate) $t);
            impl Number for $name {
                const TABLE: usize = $k;
                // (All are u32s: more than that no memory holds.)
                #[inline(always)]
                fn of(i: usize) -> Self { $name(i as $t) }
                #[inline(always)]
                fn at(self) -> usize { self.0 as usize }
            }
            impl Debug for $name {
                fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
                    met(Self::TABLE, self.at());
                    if let Some(s) = text(Self::TABLE, self.at()) {
                        return f.write_str(&s);
                    }
                    write!(f, "{}({})", stringify!($name), self.0)
                }
            }
        )*
    };
}

numbers! { 13 tables:
    /// `Data::names`: a fixed uuid string (`Uuid::Named`).
    NameNo(u32) = 0;
    /// `Data::id_kinds`: a kind of minted uuid (`IdKind::Other`; a `Uuid` has 30 bits for it).
    KindNo(u32) = 1;
    /// `PlayerData::peers`.
    PeerNo(u32) = 2;
    /// `Data::cargo_keys`.
    CargoKey(u32) = 3;
    /// `MissionData::strings`: mission ids, special ships' names and subtitles.
    MissionText(u32) = 4;
    /// `MissionData::defs`.
    DefNo(u32) = 5;
    /// `LawData::strings`: pilots' and their ships' names.
    PilotText(u32) = 6;
    /// `LawData::notices`.
    NoticeNo(u32) = 7;
    /// `LawData::carried`.
    CarriedNo(u32) = 8;
    /// `PlayerData::calls`.
    CallsNo(u32) = 9;
    /// `PlayerData::spobs`: spöb ids named by gates and pilots, any system's.
    SpobNo(u32) = 10;
    /// `Data::lacking`: ids that a pilot brings and the data lack (`Id::Gone`).
    GoneNo(u32) = 11;
    /// `Data::weapon_state_statics`: of the data's wëaps, and of a ship that was armed in another game.
    StaticNo(u32) = 12;
}

/// An id out of a save, for what is only kept and told: the pilot may have been in a game with more
/// plug-ins, and then the data has no such thing. TS keeps the string, and asks for it in vain.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub enum Id {
    /// Its place in the table of the data that it is of.
    Here(u16),
    Gone(GoneNo),
}
impl Id {
    #[inline(always)]
    pub fn here(self) -> Option<u16> {
        match self {
            Id::Here(k) => Some(k),
            Id::Gone(_) => None,
        }
    }
}

thread_local! {
    static SCRAMBLED: std::cell::Cell<bool> = const { std::cell::Cell::new(false) };
}

/// How many numbers a table makes at once when they are scrambled.
pub const BLOCK: usize = 32;

/// For checks: the tables give their numbers backwards, `BLOCK` at a time, from here on (in this thread). No two peers
/// number alike, so a room must be the same however it is done.
pub fn scramble(on: bool) {
    SCRAMBLED.set(on);
}

thread_local! {
    static MET: RefCell<Option<Marks>> = const { RefCell::new(None) };
}

/// Notes that a number is in use, if somebody asks.
#[inline]
pub(crate) fn met(table: usize, i: usize) {
    MET.with(|m| if let Some(m) = m.borrow_mut().as_mut() {
        let l = &mut m.0[table];
        if l.len() <= i {
            l.resize(i + 1, false);
        }
        l[i] = true;
    });
}

/// Whether somebody asks for the numbers in use.
pub(crate) fn marking() -> bool {
    MET.with(|m| m.borrow().is_some())
}

thread_local! {
    static TEXTS: RefCell<Option<Texts>> = const { RefCell::new(None) };
}

/// What each number stands for, by table: two rooms that number differently print alike with it (`crate::state::ByName`).
#[derive(Default)]
pub(crate) struct Texts {
    rows: [Vec<std::rc::Rc<str>>; TABLES],
    /// The uuids that the room was loaded with.
    genesis: Vec<String>,
    /// What the uuids that it gives itself begin with.
    instance: String,
    /// `freed` and `given` of each when it was last read.
    at: [(u64, u64); TABLES],
    /// Rows of a table read before this one, since `begin`, may have become others: this one's may name them.
    changed: bool,
}

impl Texts {
    /// All tables are read again, each after those its rows name.
    pub(crate) fn begin(&mut self) {
        self.changed = false;
    }
    pub(crate) fn uuids(&mut self, instance: &str, names: &[String]) {
        self.instance = instance.to_string();
        if self.genesis != names {
            self.genesis = names.to_vec();
        }
    }
    /// The rows of `t`.
    pub(crate) fn table<N: Number, T: Debug>(&mut self, t: &Table<N, T>) {
        let new = std::mem::replace(&mut self.at[N::TABLE], (t.freed, t.given)) != (t.freed, t.given);
        self.changed |= new && t.freed > 0;
        if self.changed || new || t.rows.len() != self.rows[N::TABLE].len() {
            self.read(N::TABLE, t.rows.len(), self.changed, |i| format!("{:?}", t.rows[i]));
        }
    }
    /// `anew`: all, and not only those that are more than when it was last asked for.
    pub(crate) fn read(&mut self, table: usize, n: usize, anew: bool, row: impl Fn(usize) -> String) {
        let from = if anew { 0 } else { self.rows[table].len().min(n) };
        // (A row may name numbers of the tables done before.)
        let more: Vec<std::rc::Rc<str>> = self.during(|| (from..n).map(|i| row(i).into()).collect());
        self.rows[table].truncate(from);
        self.rows[table].extend(more);
    }
    /// Numbers print as what they stand for while `f` runs.
    pub(crate) fn during<R>(&mut self, f: impl FnOnce() -> R) -> R {
        TEXTS.with(|t| *t.borrow_mut() = Some(std::mem::take(self)));
        let r = f();
        *self = TEXTS.with(|t| t.borrow_mut().take()).expect("just put there");
        r
    }
}

/// What number `i` stands for, while somebody wants that printed.
pub(crate) fn text(table: usize, i: usize) -> Option<std::rc::Rc<str>> {
    TEXTS.with(|t| Some(t.borrow().as_ref()?.rows[table].get(i).cloned().unwrap_or_else(|| format!("no row {i} of table {table}").into())))
}
/// The same of the uuid `Genesis(i)`, as a name prints.
pub(crate) fn genesis(i: usize) -> Option<String> {
    TEXTS.with(|t| Some(format!("{:?}", t.borrow().as_ref()?.genesis.get(i)?)))
}
/// The same of a uuid that the room gave itself, of a `kind` (as its table's row prints, or as it is) and number `n`.
pub(crate) fn minted(kind: &str, n: u64) -> Option<String> {
    TEXTS.with(|t| match &t.borrow().as_ref()?.instance {
        i if i.is_empty() => Some(format!("\"{}:{n}\"", kind.trim_matches('"'))),
        i => Some(format!("\"{i}:{}:{n}\"", kind.trim_matches('"'))),
    })
}
pub(crate) fn by_name() -> bool {
    TEXTS.with(|t| t.borrow().is_some())
}

/// The numbers met, by table.
#[derive(Clone, Debug, Default)]
pub struct Marks([Vec<bool>; TABLES]);

impl Marks {
    /// Adds the numbers in what `print` prints.
    pub fn add(&mut self, what: &dyn Debug) {
        struct Nowhere;
        impl Write for Nowhere {
            fn write_str(&mut self, _: &str) -> std::fmt::Result { Ok(()) }
        }
        MET.with(|m| *m.borrow_mut() = Some(std::mem::take(self)));
        write!(Nowhere, "{:?}", what).expect("nowhere takes everything");
        *self = MET.with(|m| m.borrow_mut().take()).expect("just put there");
    }
    /// Adds `n`.
    pub fn note<N: Number>(&mut self, n: N) {
        let l = &mut self.0[N::TABLE];
        if l.len() <= n.at() {
            l.resize(n.at() + 1, false);
        }
        l[n.at()] = true;
    }
    pub fn has<N: Number>(&self, n: N) -> bool {
        self.0[N::TABLE].get(n.at()) == Some(&true)
    }
    /// Whether none was met but of these tables (`Number::TABLE`).
    pub fn only(&self, tables: &[usize]) -> bool {
        self.0.iter().enumerate().all(|(k, met)| tables.contains(&k) || !met.contains(&true))
    }
    /// Those met of a table.
    pub fn of<N: Number>(&self) -> Vec<N> {
        self.0[N::TABLE].iter().enumerate().filter(|m| *m.1).map(|m| N::of(m.0)).collect()
    }
}

/// Rows by number. A number is given to one row, and stays its until `keep` finds it unused.
#[derive(Clone)]
pub struct Table<N, T> {
    rows: Vec<T>,
    /// The number of each row in use, by `Row::key`: a record of a few megabytes can bring a hundred thousand
    /// strings, and each is looked for.
    index: std::collections::BTreeMap<String, u32>,
    free: Vec<u32>,
    /// The rows added since `begin`, for `forget`.
    new: Vec<u32>,
    /// How many rows were ever freed, and how many added.
    freed: u64,
    given: u64,
    number: PhantomData<N>,
}

impl<N, T> Default for Table<N, T> {
    fn default() -> Self {
        Table { rows: Vec::new(), index: Default::default(), free: Vec::new(), new: Vec::new(), freed: 0, given: 0, number: PhantomData }
    }
}

impl<N, T: Debug> Debug for Table<N, T> {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Table").field("rows", &self.rows).field("free", &self.free).finish()
    }
}

impl<N: Number, T: Row> Table<N, T> {
    /// The number of the row of that `Row::key` (of a string: itself).
    pub fn find(&self, key: &str) -> Option<N> {
        self.index.get(key).map(|&i| N::of(i as usize))
    }
    /// The number of `row`, which is added if it is new.
    pub fn number(&mut self, row: T) -> N {
        let key = row.key();
        self.find(&key).unwrap_or_else(|| self.put(key, row))
    }
    /// Adds a row that is not there.
    pub fn add(&mut self, row: T) -> N {
        self.put(row.key(), row)
    }
    fn put(&mut self, key: String, row: T) -> N {
        if self.free.is_empty() && SCRAMBLED.get() {
            let n = self.rows.len();
            self.rows.extend((0..BLOCK).map(|_| T::gone()));
            self.free.extend((0..BLOCK).map(|k| (n + k) as u32)); // (The last first: backwards.)
        }
        let i = match self.free.pop() {
            Some(i) => {
                self.rows[i as usize] = row;
                i
            }
            None => {
                self.rows.push(row);
                (self.rows.len() - 1) as u32
            }
        };
        let was = self.index.insert(key, i);
        debug_assert!(was.is_none(), "a row that is there");
        self.given += 1;
        self.new.push(i);
        N::of(i as usize)
    }
    /// How many numbers there are, the free ones with them.
    pub fn len(&self) -> usize {
        self.rows.len()
    }
    pub fn is_empty(&self) -> bool {
        self.rows.is_empty()
    }
    /// How many are in use.
    pub fn used(&self) -> usize {
        self.rows.len() - self.free.len()
    }
    /// The rows in use, in the order of their numbers.
    pub fn iter(&self) -> impl Iterator<Item = (N, &T)> {
        let free: std::collections::HashSet<u32> = self.free.iter().copied().collect();
        self.rows.iter().enumerate().filter(move |r| !free.contains(&(r.0 as u32))).map(|r| (N::of(r.0), r.1))
    }
    /// By number: the row, if it is in use.
    pub(crate) fn rows(&self) -> Vec<Option<&T>> {
        let mut rows: Vec<Option<&T>> = self.rows.iter().map(Some).collect();
        self.free.iter().for_each(|&i| rows[i as usize] = None);
        rows
    }

    fn release(&mut self, i: u32) {
        self.freed += 1;
        let row = std::mem::replace(&mut self.rows[i as usize], T::gone());
        self.index.remove(&row.key());
        self.free.push(i);
        while self.rows.len().checked_sub(1).is_some_and(|last| self.free.last() == Some(&(last as u32))) {
            self.free.pop();
            self.rows.pop();
        }
    }
}

/// A table, whatever its rows are: for what is done to all of them (`Data::tables`).
pub(crate) trait Rows {
    fn begin(&mut self);
    fn added(&self) -> usize;
    fn forget(&mut self, n: usize) -> bool;
    fn keep(&mut self, m: &Marks) -> bool;
    fn freed(&self) -> u64;
    fn len(&self) -> usize;
    fn used(&self) -> usize;
}

impl<N: Number, T: Row> Rows for Table<N, T> {
    /// What is added from here on can be taken back.
    fn begin(&mut self) {
        self.new.clear();
    }
    fn added(&self) -> usize {
        self.new.len()
    }
    /// Takes back all but the first `n` added since `begin`. Whether there were any.
    fn forget(&mut self, n: usize) -> bool {
        let some = self.new.len() > n;
        for i in self.new.drain(n.min(self.new.len())..).rev().collect::<Vec<_>>() {
            self.release(i);
        }
        some
    }
    /// Frees what `m` has not met. Whether there was any.
    fn keep(&mut self, m: &Marks) -> bool {
        let mut free = vec![false; self.rows.len()];
        self.free.iter().for_each(|&i| free[i as usize] = true);
        let gone: Vec<u32> = (0..self.rows.len()).rev().filter(|&i| !free[i] && !m.has(N::of(i))).map(|i| i as u32).collect();
        gone.iter().for_each(|&i| self.release(i));
        self.new.clear();
        !gone.is_empty()
    }
    fn freed(&self) -> u64 {
        self.freed
    }
    fn len(&self) -> usize {
        self.rows.len()
    }
    fn used(&self) -> usize {
        self.rows.len() - self.free.len()
    }
}

/// (What a refused log must leave as it was.)
impl<N, T: PartialEq> PartialEq for Table<N, T> {
    fn eq(&self, o: &Self) -> bool {
        self.rows == o.rows && self.free == o.free
    }
}

impl<N: Number, T> std::ops::Index<N> for Table<N, T> {
    type Output = T;
    #[inline(always)]
    fn index(&self, n: N) -> &T {
        &self.rows[n.at()]
    }
}

impl<N: Number, T: Row> FromIterator<T> for Table<N, T> {
    fn from_iter<I: IntoIterator<Item = T>>(rows: I) -> Self {
        let mut t = Table::default();
        rows.into_iter().for_each(|r| { t.number(r); });
        t
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rows_are_one_only_if_they_are_the_same() {
        let mut t = Table::<NoticeNo, serde_json::Value>::default();
        let [zero, minus] = [0.0, -0.0].map(|x| t.number(serde_json::json!({ "x": x })));
        assert!(zero != minus && t.number(serde_json::json!({ "x": -0.0 })) == minus);
        let mut d = Table::<DefNo, crate::systems::missions::state::MissionDef>::default();
        let [zero, minus] = [0.0, -0.0].map(|cargo_qty| d.number(crate::systems::missions::state::MissionDef { cargo_qty, ..Default::default() }));
        assert_ne!(zero, minus);
    }

    #[test]
    fn a_number_is_used_again() {
        let mut t: Table<PeerNo, String> = ["a", "b", "c"].map(String::from).into_iter().collect();
        let [a, b, c] = ["a", "b", "c"].map(|s| t.number(s.into()));
        let mut m = Marks::default();
        m.add(&(Some(a), [c]));
        assert!(m.has(a) && !m.has(b) && m.has(c) && t.keep(&m));
        assert_eq!((t.len(), t.used(), t.iter().map(|r| r.1.as_str()).collect::<Vec<_>>()), (3, 2, vec!["a", "c"]));
        assert_eq!((t.find("b"), t[c].as_str()), (None, "c"));
        t.begin();
        let d = t.number("d".into());
        assert_eq!((d, t.number("c".into()), t.number("e".into()).at()), (b, c, 3));
        assert!(t.forget(1) && !t.forget(1));
        assert_eq!((t.len(), t.used(), &t[d][..]), (3, 3, "d"));
        // What was used last goes, and the table with it.
        assert!(t.keep(&Marks::default()) && t.is_empty() && !t.keep(&Marks::default()));
        // Nobody asks: nothing is noted.
        let _ = format!("{:?}", a);
        assert!(!Marks::default().has(a));
    }

    /// Those who are there are few, however many came: more than a u16 counts to.
    #[test]
    fn a_million_peers() {
        let mut t = Table::<PeerNo, String>::default();
        let mut here = std::collections::VecDeque::new();
        for k in 0..1_000_000 {
            here.push_back((t.add(format!("peer {k}")), k));
            if here.len() > 10 {
                here.pop_front();
            }
            if k % 1000 == 0 {
                let mut m = Marks::default();
                m.add(&here);
                t.keep(&m);
                here.iter().for_each(|(p, k)| assert_eq!(t[*p], format!("peer {k}")));
            }
            assert!(t.len() < 1100, "{}", t.len());
        }
    }
}
