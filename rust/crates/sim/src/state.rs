//! The whole state between two ticks, as text and as a hash of it, for the rollback
//! checks: a rerun has to leave the very state the straight run left. Trace and
//! digest say so of what TS shows only; whatever a snapshot loses beyond that shows
//! up in them ticks later, or never.
//!
//! Everything goes through `Debug`, which prints an f64 so that it reads back the same
//! and tells -0 from 0, and nothing is named here twice: `World` is destructured
//! without `..`, and the groups derive `Debug`. So a new field is in it by itself.
//! Left out is what depends on a world's past and nobody can see: tombstones, which
//! slot a group got, the room's own fields.

use std::fmt::{self, Debug, Write};

use crate::components::{Kind, ShipParts};
use crate::groups::{Group, Slot, Whole, *};
use crate::systems::escorts::EscortState;
use crate::systems::missions::MissionState;
use crate::world::{Entity, World};

/// `w` between two ticks. (Only of a compacted one are the texts of equal worlds equal.)
pub(crate) struct State<'a>(pub(crate) &'a World);

impl Debug for State<'_> {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        // Destructured without `..`: a new World field must be placed here.
        let World { time, fixed_delta_ms, rng, id_counter, next_insertion, entities, ship_parts: _, ship_status: _,
            projectile_extra: _, travel: _, world_entity: _, npc_extra: _, escort: _, player: _, fleet: _, mission: _,
            pilots, flags, aggression, haggles, turned_away, control_ticks, uuid_index, kinds, in_force: _, removed: _, events, fault: _, outbox: _ } = self.0;
        f.debug_struct("World")
            .field("time", time)
            .field("fixed_delta_ms", fixed_delta_ms)
            .field("rng", rng)
            .field("id_counter", id_counter)
            .field("next_insertion", next_insertion)
            .field("entities", &Entities(self.0, entities))
            .field("pilots", pilots)
            .field("flags", flags)
            .field("aggression", aggression)
            .field("haggles", haggles)
            .field("turned_away", turned_away)
            .field("control_ticks", control_ticks)
            .field("events", events)
            // (By number, and made of the entities.)
            .field("uuid_index", if crate::reused::by_name() { &"" as &dyn Debug } else { uuid_index })
            .field("kinds", kinds)
            .finish()
    }
}

struct Entities<'a>(&'a World, &'a [Entity]);

impl Debug for Entities<'_> {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let live = self.1.iter().filter(|e| e.c.kind != Kind::Removed);
        f.debug_map().entries(live.map(|e| (Uuid(e.uuid), One(self.0, e)))).finish()
    }
}

/// On one line, so that `first_difference` names it.
struct Uuid(crate::world::Uuid);

impl Debug for Uuid {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{}", format!("{:?}", self.0))
    }
}

/// An entity with its groups where their handles are.
struct One<'a>(&'a World, &'a Entity);

impl Debug for One<'_> {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let mut e = *self.1;
        let mut s = f.debug_struct("Entity");
        macro_rules! groups {
            ($($name:ident: $g:ty),*) => { $(
                if let Some(g) = self.0.group::<$g>(&self.1.c) {
                    s.field(stringify!($name), &Whole(g, &<$g>::table(self.0).spill));
                    // (There; which one it has does not matter.)
                    *<$g>::handle_mut(&mut e.c) = Some(Slot::new(0));
                }
            )* };
        }
        groups!(ship_parts: ShipParts, ship_status: ShipStatus, projectile_extra: ProjectileExtra, travel: TravelState,
            world_entity: WorldEntityState, npc_extra: NpcExtra, escort: EscortState, player: PlayerState, fleet: FleetState,
            mission: MissionState);
        s.field("e", &e).finish()
    }
}

/// FNV-1a of what is written, in 64 bits.
struct Hasher(u64);

impl Write for Hasher {
    fn write_str(&mut self, s: &str) -> fmt::Result {
        for b in s.bytes() {
            self.0 = (self.0 ^ b as u64).wrapping_mul(0x0000_0100_0000_01b3);
        }
        Ok(())
    }
}

fn compacted(w: &World) -> World {
    let mut w = w.clone();
    w.compact();
    w
}

/// Equal for two worlds exactly if everything that a snapshot holds is.
pub fn hash(w: &World) -> u64 {
    let mut h = Hasher(0xcbf2_9ce4_8422_2325);
    write!(h, "{:?}", State(&compacted(w))).unwrap();
    h.0
}

/// `hash` and `text` with every name, peer, mission and notice in place of its number: equal also for two rooms
/// that number them differently (crate::reused), each with a `ByName` of its own.
#[derive(Default)]
pub struct ByName(crate::reused::Texts);

impl ByName {
    fn read(&mut self, d: &crate::data::Data) {
        let t = &mut self.0;
        t.begin();
        t.uuids(&d.instance, &d.genesis_names);
        t.table(&d.names);
        t.table(&d.id_kinds);
        t.table(&d.player.peers);
        t.table(&d.cargo_keys);
        t.table(&d.missions.strings);
        t.table(&d.missions.defs);
        t.table(&d.law.strings);
        t.table(&d.law.notices);
        t.table(&d.law.carried);
        t.table(&d.player.calls);
        t.table(&d.player.spobs);
        t.table(&d.lacking);
        t.table(&d.weapon_state_statics);
    }
    pub fn hash(&mut self, w: &World, d: &crate::data::Data) -> u64 {
        self.read(d);
        let (w, names) = world_names(w, d);
        let mut h = Hasher(self.0.during(|| hash(&w)));
        write!(h, "{names:?}").unwrap();
        h.0
    }
    pub fn text(&mut self, w: &World, d: &crate::data::Data) -> String {
        self.read(d);
        let (w, names) = world_names(w, d);
        self.0.during(|| text(&w)) + &format!("\nnames of world entities: {names:?}")
    }
}

/// `w` with the numbers of its world entities' names counted among those in use, in the order of the texts; and those.
/// (`TravelData::names` is no table of `crate::reused`: it does not grow by more than its bundle holds.)
fn world_names<'d>(w: &World, d: &'d crate::data::Data) -> (World, Vec<&'d str>) {
    let mut w = w.clone();
    let mut used = std::collections::BTreeSet::new();
    let text = |n: u16| d.travel.names[n as usize].as_str();
    for i in 0..w.entities.len() {
        if let Some(g) = w.group::<crate::groups::WorldEntityState>(&w.entities[i].c) {
            used.extend(g.name.iter().chain(&g.multiplayer_owner).map(|&n| text(n)));
        }
    }
    let used: Vec<&str> = used.into_iter().collect();
    for i in 0..w.entities.len() {
        if let Some(g) = w.group_mut::<crate::groups::WorldEntityState>(i) {
            for n in g.name.iter_mut().chain(&mut g.multiplayer_owner) {
                *n = used.binary_search(&text(*n)).expect("just collected") as u16;
            }
        }
    }
    (w, used)
}

/// What `hash` hashes, a line a field.
pub fn text(w: &World) -> String {
    format!("{:#?}", State(&compacted(w)))
}

/// The first field in which two `text`s differ, with what it is a part of.
pub fn first_difference(a: &str, b: &str) -> Option<String> {
    let mut parents: Vec<&str> = Vec::new();
    let (mut a, mut b) = (a.lines(), b.lines());
    loop {
        let (x, y) = (a.next(), b.next());
        if x == y {
            let x = x?;
            // (Four columns a level; a closing bracket is on its parent's.)
            let depth = (x.len() - x.trim_start().len()) / 4;
            parents.truncate(depth);
            parents.push(x.trim());
            continue;
        }
        let (x, y) = (x.unwrap_or("(nothing)"), y.unwrap_or("(nothing)"));
        parents.truncate((x.len() - x.trim_start().len()) / 4);
        // (An opening line says little without the next.)
        let whole = |x: &str, next: Option<&str>| match next {
            Some(n) if x.ends_with(['(', '{', '[']) => format!("{} {} ..", x.trim(), n.trim()),
            _ => x.trim().to_string(),
        };
        let path: Vec<&str> = parents.iter().map(|p| p.trim_end_matches(['{', '(', '[', ' ', ':'])).collect();
        return Some(format!("{} > {} instead of {}", path.join(" > "), whole(y, b.next()), whole(x, a.next())));
    }
}

/// `Debug` of a list kept in an array: its entries, and whatever is not blank past them.
pub(crate) struct Listed<'a, T>(pub &'a [T], pub usize, pub &'a T);

impl<T: Debug + PartialEq> Debug for Listed<'_, T> {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let mut l = f.debug_list();
        l.entries(&self.0[..self.1]);
        for (k, x) in self.0.iter().enumerate().skip(self.1).filter(|x| x.1 != self.2) {
            l.entry(&("not blank past the end", k, x));
        }
        l.finish()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::components::Components;
    use crate::world::{Time, Uuid};

    #[test]
    fn by_name_only_the_names_matter() {
        let room = |order: [&str; 3], here: &str| {
            let mut d = crate::data::Data::default();
            order.iter().for_each(|n| { d.intern(n); });
            let mut w = World::new(Time::default(), 16.0, detmath::Random::new(1), 0, 0);
            w.insert(d.parse_uuid(here).unwrap(), Components::new(Kind::Ship));
            (hash(&w), ByName::default().hash(&w, &d), ByName::default().text(&w, &d))
        };
        let (a, b, c) = (room(["ann", "bea", "cy"], "bea"), room(["cy", "ann", "bea"], "bea"), room(["cy", "bea", "ann"], "ann"));
        assert!(a.0 != b.0 && a.1 == b.1 && a.2 == b.2 && a.2.contains("bea"), "{}", a.2);
        assert!(b.0 == c.0 && b.1 != c.1);
        // Who was there at the load is who came later.
        let mut d = crate::data::Data { genesis_names: vec!["ann".into(), "bea".into()], ..Default::default() };
        let mut w = World::new(Time::default(), 16.0, detmath::Random::new(1), 0, 0);
        w.insert(d.parse_uuid("bea").unwrap(), Components::new(Kind::Ship));
        assert!(w.entities[0].uuid == Uuid::Genesis(1) && ByName::default().text(&w, &d) == a.2);
        d.genesis_names.reverse();
        assert_ne!(ByName::default().text(&w, &d), a.2);
        // And so is one whom the room gave its uuid, in another that was loaded with it.
        let text = |loaded: &[&str]| {
            let mut d = crate::data::Data { instance: "r".into(), genesis_names: loaded.iter().map(|n| n.to_string()).collect(), ..Default::default() };
            let kind = d.intern_kind("npc");
            let mut w = World::new(Time::default(), 16.0, detmath::Random::new(1), 0, 0);
            let u = if loaded.is_empty() { Uuid::minted(kind, 7) } else { Uuid::Genesis(0) };
            w.insert(u, Components::new(Kind::Ship));
            ByName::default().text(&w, &d)
        };
        assert_eq!(text(&[]), text(&["r:npc:7"]));
        assert_ne!(text(&[]), text(&["r:npc:8"]));
        // A number given to another: what it stood for is not remembered.
        let mut d = crate::data::Data::default();
        let mut names = ByName::default();
        let mut one = |d: &mut crate::data::Data, n: &str| {
            let mut w = World::new(Time::default(), 16.0, detmath::Random::new(1), 0, 0);
            w.insert(d.intern(n), Components::new(Kind::Ship));
            let h = (hash(&w), names.hash(&w, d));
            crate::reused::Rows::keep(&mut d.names, &Default::default());
            h
        };
        let (a, b) = (one(&mut d, "ann"), one(&mut d, "bea"));
        assert!(a.0 == b.0 && a.1 != b.1);
    }

    #[test]
    fn says_what_differs_and_not_which_slot() {
        let world = |order: [u32; 2]| {
            let mut w = World::new(Time::default(), 16.0, detmath::Random::new(1), 0, 0);
            // (Handles handed out and given back in another order.)
            let h = [(); 2].map(|_| w.travel.alloc(TravelState::EMPTY));
            for k in order {
                w.travel.free(h[k as usize]);
            }
            for k in 0..2 {
                let i = w.insert(Uuid::Genesis(k), Components::new(Kind::Ship));
                w.group_or_insert::<TravelState>(i).immune_to_player = Some(false);
            }
            w
        };
        let (a, mut b) = (world([0, 1]), world([1, 0]));
        assert_ne!(a.entities[0].c.travel, b.entities[0].c.travel);
        assert_eq!(first_difference(&text(&a), &text(&b)), None);
        assert_eq!(hash(&a), hash(&b));
        b.group_mut::<TravelState>(1).unwrap().immune_to_player = None;
        assert_ne!(hash(&a), hash(&b));
        let d = first_difference(&text(&a), &text(&b)).unwrap();
        assert!(d.contains("Genesis") && d.contains("travel") && d.contains("immune_to_player"), "{d}");
        // A tombstone is nothing; -0 is not 0.
        let mut c = world([0, 1]);
        let i = c.insert(Uuid::Genesis(7), Components::new(Kind::Ship));
        c.remove_at(i);
        c.next_insertion = a.next_insertion;
        assert_eq!(first_difference(&text(&a), &text(&c)), None);
        c.time.time = -0.0;
        assert!(first_difference(&text(&a), &text(&c)).unwrap().contains("time: -0.0"));
    }
}
