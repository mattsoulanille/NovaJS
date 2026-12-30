//! Who of a fleet falls with whom (DESIGN_DERIVE.md section 6.2): a ship that the engine turns away takes along those
//! that name it as their pilot, leader, carrier or mission's owner. They would be nobody's in the room. A pilot never
//! falls with an escort. Whom TypeScript itself does not let in takes nobody along, as there.
//!
//! The fleet may be spread over several records, so the room remembers whom it turned away
//! (`World::turned_away`), until a ship of that pilot's own comes in, or their peer is gone.

use super::arrival::Arrival;
use super::input::{Input, Record};
use super::world_input;
use crate::data::Data;
use crate::reused::PeerNo;
use crate::systems::{formation, missions, player_escorts as pe};
use crate::world::{Uuid, World};
use std::collections::{HashMap, HashSet, VecDeque};
use std::sync::Arc;

/// A ship that `peer` sent and that is not here.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Row {
    pub peer: PeerNo,
    pub ship: Uuid,
}

/// The rows a peer may have. The oldest goes for one more.
pub const MOST: usize = 2048;

/// The ships that `a` cannot be here without.
fn names(a: &Arrival) -> Vec<Uuid> {
    let Some(w) = a.ship.as_ref().filter(|_| !a.is_pilots()) else { return Vec::new() };
    let e = &w.entities[0];
    let marker = pe::marker_of(w, &e.c);
    [marker.map(|m| m.player), marker.and_then(|m| m.parent), formation::formation_of(w, &e.c).map(|f| f.leader), e.c.source, e.c.owner,
        missions::mission_ship(w, &e.c).map(|m| m.owner)].into_iter().flatten().filter(|u| *u != a.uuid).collect()
}

/// What is to become of the ships that a record brings, by an input's place among the record's: those that it names, that are not here when it comes and
/// that it falls with.
#[derive(Default)]
pub(super) struct Verdict(HashMap<usize, Vec<Uuid>>);

impl Verdict {
    /// The first ship that input `at` falls with. (`w` as it is now: one may have come by a mission after all.)
    pub fn without(&self, w: &World, at: usize) -> Option<Uuid> {
        self.0.get(&at)?.iter().copied().find(|u| w.index_of(*u).is_none())
    }
}

/// What became of a record's ships, once it is applied.
#[derive(Default)]
pub(super) struct Went {
    /// Those that the engine turned away, in its order. (One may be here all the same: it came before.)
    pub away: Vec<Uuid>,
    /// Its pilot is here again: who was away because of the one before is forgotten.
    pub anew: bool,
}

/// An input that names ships: it brings one behind them, or pays for one's fighter.
struct Follower {
    at: usize,
    names: Vec<Uuid>,
    falls: bool,
    /// The ships (their places among `ships`) that it falls for want of.
    without: Vec<usize>,
}

impl Follower {
    fn new(at: usize, names: Vec<Uuid>) -> Follower {
        Follower { at, names, falls: false, without: Vec::new() }
    }
}

/// What a record does with one ship, in its order. (Whom TS itself does not let in is in none.)
enum Event {
    /// Of `followers`.
    Comes { at: usize, follower: usize },
    /// One that the engine itself turns away.
    TurnedAway,
    Goes { at: usize },
}

#[derive(Default)]
struct Ship {
    /// Its peer's or not, in the room before the record.
    here: Option<bool>,
    /// ... and as the record goes on.
    now: Option<bool>,
    /// An earlier record's was turned away.
    away: bool,
    events: Vec<Event>,
    /// Of `followers`, those that name it.
    named: Vec<usize>,
}

impl Ship {
    /// Who of those that name it are without it: it is not here as their input comes, comes in no later one, and was turned
    /// away, by this record or by an earlier one of a pilot who has not come in anew since (`anew`: at which input). (Whom nobody ever sent is no
    /// matter, as in TS.)
    fn missed(&self, followers: &[Follower], anew: usize, mut by: impl FnMut(usize)) {
        let comes = |e: &Event| match *e {
            Event::Comes { at, follower } if !followers[follower].falls => Some(at),
            _ => None,
        };
        let fallen = self.events.iter().any(|e| !matches!(e, Event::Goes { .. }) && comes(e).is_none());
        if !self.away && !fallen {
            return;
        }
        let last = self.events.iter().filter_map(comes).last();
        let (mut here, mut events) = (self.here.is_some(), self.events.iter().peekable());
        for &f in &self.named {
            let at = followers[f].at;
            while let Some(e) = events.next_if(|e| match **e {
                Event::Comes { at: then, .. } | Event::Goes { at: then } => then < at,
                Event::TurnedAway => true,
            }) {
                here = !matches!(e, Event::Goes { .. }) && (here || comes(e).is_some());
            }
            if !here && last.is_none_or(|l| l < at) && (fallen || at < anew) {
                by(f);
            }
        }
    }
}

/// How often the record is gone through with nobody fallen at first. Who falls changes who has a name at a later input, and so whom TS lets in and whom a
/// `removeEntity` takes out: the record is gone through again until the same fall as the time before. That need not come: one's fall may let another
/// in, whose coming holds the first. After so many times those who fell stay fallen, so that each time one more falls or it is the last. Then
/// too nobody comes in without one that the peer sent and the engine turned away.
const ROUNDS: usize = 8;

/// Judges `r` before any of it is applied: each of its inputs by the room as it is when that one comes.
pub(super) fn judge(w: &World, data: &Data, r: &Record) -> Verdict {
    let peer = r.from.peer();
    let (mut ships, mut numbers): (Vec<Ship>, HashMap<Uuid, usize>) = Default::default();
    let mut number = |ships: &mut Vec<Ship>, u: Uuid| *numbers.entry(u).or_insert_with(|| {
        let here = w.index_of(u).map(|_| world_input::may_act_on(w, data, r.from, u));
        ships.push(Ship { here, ..Ship::default() });
        ships.len() - 1
    });
    // What the record does with ships, in its order: takes one out, or brings one. (None of `followers`: the engine itself turns it away.)
    enum Does<'a> { Goes(usize), Brings(usize, &'a Arrival, Option<usize>) }
    let mut does: Vec<(usize, Does)> = Vec::new();
    let mut followers: Vec<Follower> = Vec::new();
    for (at, input) in r.taken().enumerate() {
        let brings: &[Arc<Arrival>] = match input {
            Ok(Input::AddEntity(a)) => std::slice::from_ref(a),
            Ok(Input::RefundFighter(carrier, _)) => {
                followers.push(Follower::new(at, vec![*carrier]));
                &[]
            }
            Ok(Input::RemoveEntity(u)) => {
                does.push((at, Does::Goes(number(&mut ships, *u))));
                &[]
            }
            Ok(_) => &[],
            Err(ships) => ships,
        };
        for a in brings {
            if world_input::sender_refusal(data, r.from, a).is_some() {
                continue;
            }
            let k = number(&mut ships, a.uuid);
            does.push((at, Does::Brings(k, a, a.refused.is_none().then_some(followers.len()))));
            if a.refused.is_none() {
                followers.push(Follower::new(at, names(a)));
            }
        }
    }
    for (f, who) in followers.iter().enumerate() {
        for u in &who.names {
            let k = number(&mut ships, *u);
            ships[k].named.push(f);
        }
    }
    for t in w.turned_away.iter().filter(|t| Some(t.peer) == peer) {
        if let Some(&k) = numbers.get(&t.ship) {
            ships[k].away = true;
        }
    }
    let mut of: Vec<Option<usize>> = vec![None; followers.len()];
    does.iter().for_each(|d| if let Does::Brings(k, _, Some(f)) = d.1 { of[f] = Some(k) });
    let anyones = world_input::may_act_on_all(r.from);
    for round in 0.. {
        for s in &mut ships {
            s.events.clear();
            s.now = s.here;
        }
        let mut anew = usize::MAX;
        for &(at, ref d) in &does {
            match *d {
                Does::Goes(k) if ships[k].now != Some(false) => {
                    ships[k].now = None;
                    ships[k].events.push(Event::Goes { at });
                }
                Does::Goes(_) => {}
                Does::Brings(k, ..) if ships[k].now == Some(false) => {} // (TS does not let it in.)
                Does::Brings(k, _, None) => ships[k].events.push(Event::TurnedAway),
                Does::Brings(k, a, Some(f)) => {
                    ships[k].events.push(Event::Comes { at, follower: f });
                    if !followers[f].falls {
                        ships[k].now = Some(anyones || a.ship.as_ref().is_some_and(|w| peer.is_some_and(|p| pe::owned_by(w, data, &w.entities[0].c, p))));
                    }
                    if a.is_pilots() {
                        anew = anew.min(at);
                    }
                }
            }
        }
        let before: Vec<bool> = followers.iter().map(|f| f.falls).collect();
        if round < ROUNDS {
            followers.iter_mut().for_each(|f| (f.falls, f.without) = (false, Vec::new()));
        }
        // (Down the wings of wings: a ship is looked at again when one of its own falls.)
        let mut todo: VecDeque<usize> = (0..ships.len()).collect();
        let mut waits = vec![true; ships.len()];
        while let Some(k) = todo.pop_front() {
            waits[k] = false;
            let mut fall = Vec::new();
            ships[k].missed(&followers, anew, |f| fall.push(f));
            for f in fall {
                if !followers[f].without.contains(&k) {
                    followers[f].without.push(k);
                }
                if !std::mem::replace(&mut followers[f].falls, true) {
                    if let Some(k) = of[f].filter(|k| !waits[*k]) {
                        waits[k] = true;
                        todo.push_back(k);
                    }
                }
            }
        }
        if followers.iter().map(|f| f.falls).eq(before) {
            break;
        }
    }
    let mut without: HashMap<usize, Vec<Uuid>> = HashMap::new();
    let uuids: HashMap<usize, Uuid> = numbers.iter().map(|(u, k)| (*k, *u)).collect();
    for f in followers.iter().filter(|f| f.falls) {
        let missed: Vec<Uuid> = f.without.iter().map(|k| uuids[k]).collect();
        // (Of several that it is without, the first that it names comes first.)
        without.insert(f.at, f.names.iter().copied().filter(|u| missed.contains(u)).collect());
    }
    Verdict(without)
}

/// Writes down what became of a record's ships of `peer`, once it is applied.
pub(super) fn remember(w: &mut World, peer: Option<PeerNo>, mut v: Went) {
    let Some(peer) = peer else { return };
    // (Only one that is not here. Of several of one name the last counts.)
    let mut new = HashSet::new();
    v.away.reverse();
    v.away.retain(|u| w.index_of(*u).is_none() && new.insert(*u));
    v.away.reverse();
    let mut rows = std::mem::take(&mut w.turned_away);
    rows.retain(|t| t.peer != peer || !v.anew && !new.contains(&t.ship) && w.index_of(t.ship).is_none());
    rows.extend(v.away.into_iter().map(|ship| Row { peer, ship }));
    let mut over = rows.iter().filter(|t| t.peer == peer).count().saturating_sub(MOST);
    rows.retain(|t| {
        let goes = over > 0 && t.peer == peer;
        over -= goes as usize;
        !goes
    });
    w.turned_away = rows;
}

/// Whether `peer` sent `ship` and it was turned away.
pub fn is_away(w: &World, peer: Option<PeerNo>, ship: Uuid) -> bool {
    w.turned_away.iter().any(|t| Some(t.peer) == peer && t.ship == ship) && w.index_of(ship).is_none()
}

/// `removePeer`.
pub fn forget_peer(w: &mut World, peer: PeerNo) {
    w.turned_away.retain(|t| t.peer != peer);
}

/// (A check.) The list as it ought to be, reckoned from what became of each input and from who is here, not as `remember` does.
#[derive(Clone)]
pub struct Kept(Vec<Row>);

/// What became of a record, for `Kept`.
#[derive(Default)]
pub(super) struct Became {
    /// The engine did not let them in, in the order of the record.
    pub away: Vec<Uuid>,
    /// A ship that is its pilot's own came in.
    pub pilot: bool,
    pub brought_any: bool,
    pub gone: Option<PeerNo>,
}

impl Kept {
    pub fn of(w: &World) -> Kept {
        Kept(w.turned_away.clone())
    }

    /// `b` of a record by `peer`, which has been applied.
    pub(super) fn record(&mut self, w: &World, data: &Data, peer: Option<PeerNo>, b: Became) -> Result<(), String> {
        self.0.retain(|t| Some(t.peer) != b.gone);
        if let (Some(peer), true) = (peer, b.brought_any) {
            if b.pilot {
                self.0.retain(|t| t.peer != peer);
            }
            for ship in b.away {
                self.0.retain(|t| *t != Row { peer, ship });
                self.0.push(Row { peer, ship });
            }
            self.0.retain(|t| t.peer != peer || w.index_of(t.ship).is_none());
            while self.0.iter().filter(|t| t.peer == peer).count() > MOST {
                let oldest = self.0.iter().position(|t| t.peer == peer).expect("one of many");
                self.0.remove(oldest);
            }
        }
        let names = |rows: &[Row]| rows.iter().map(|t| format!("{}: {}", data.player.peers[t.peer], data.format_uuid(t.ship))).collect::<Vec<_>>();
        if self.0 == w.turned_away { Ok(()) } else {
            Err(format!("the room counts {:?} as turned away, and it should be {:?}", names(&w.turned_away), names(&self.0)))
        }
    }
}

/// The bundle's `turnedAway`, [[peer, uuid], ...], of a room that others have played in.
pub(crate) fn load(b: &serde_json::Value, w: &mut World, data: &mut Data) -> Result<(), String> {
    for t in b["turnedAway"].as_array().into_iter().flatten() {
        let (Some(peer), Some(ship)) = (t[0].as_str(), t[1].as_str()) else { return Err(format!("turnedAway: {t}")) };
        w.turned_away.push(Row { peer: data.peer(peer), ship: data.input_uuid(ship) });
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_rows_of_a_peer() {
        let mut data = Data::default();
        let peers = ["a", "b"].map(|p| Some(data.peer(p)));
        let ships: Vec<Uuid> = (0..MOST + 3).map(|n| data.input_uuid(&format!("s{n}"))).collect();
        let mut w = World::new(crate::world::Time::default(), 16.0, detmath::Random::new(1), 0, 0);
        let v = |anew: bool, away: &[Uuid]| Went { away: away.to_vec(), anew };
        let of = |w: &World, p: usize| w.turned_away.iter().filter(|t| Some(t.peer) == peers[p]).map(|t| t.ship).collect::<Vec<_>>();
        remember(&mut w, peers[1], v(true, &ships[..2]));
        remember(&mut w, peers[0], v(true, &ships));
        // The oldest of that peer go.
        assert_eq!((of(&w, 0), of(&w, 1)), (ships[3..].to_vec(), ships[..2].to_vec()));
        assert!(is_away(&w, peers[1], ships[0]) && !is_away(&w, peers[0], ships[0]) && !is_away(&w, None, ships[0]));
        // One that is turned away again is the newest, one that came in is none.
        for u in ships[3..5].iter().chain(&ships[8..]) {
            w.insert(*u, crate::components::Components::new(crate::components::Kind::Ship));
        }
        remember(&mut w, peers[0], v(false, &[ships[6], ships[9], ships[6]]));
        assert_eq!(of(&w, 0), [ships[5], ships[7], ships[6]]);
        // The pilot is in: whom this record turned away stays away.
        remember(&mut w, peers[0], v(true, &ships[1..2]));
        assert_eq!((of(&w, 0), of(&w, 1)), (vec![ships[1]], ships[..2].to_vec()));
        remember(&mut w, None, v(true, &ships));
        forget_peer(&mut w, peers[1].unwrap());
        assert_eq!(w.turned_away.len(), 1);
    }
}
