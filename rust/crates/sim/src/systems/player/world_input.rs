//! The inputs that act on the world and not on the sender's ship
//! (communication/simulation_input.ts): `addEntity`, `removeEntity`,
//! `removePeer` (communication/peer_departure.ts), `roomSeed`
//! (spawn/npc_spawn_plugin.ts `applyRoomSeed`), `roomRules`, `roomSpeed`
//! (core/room_rules.ts, core/room_speed.ts).
//!
//! `addEntity` brings a whole encoded entity, `arrival` reads it. A pilot's client sends his own ship so, and with it those
//! of his fleet (client/fleet_insertion.ts): escorts, hires, fighters out of their bays, his missions' ships.

use crate::reused::PeerNo;
use crate::components::*;
use crate::data::Data;
use crate::groups::{NpcExtra, PlayerState, ShipStatus, TravelState, WorldEntityState};
use super::arrival::Arrival;
use crate::systems::player_escorts as pe;
use crate::systems::travel::RoomRules;
use crate::systems::{combat, missions, npc, spawn};
use crate::world::{Uuid, World};
use detmath::Random;

/// Who sent a record.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum From {
    /// A player: `PlayerData::peers`.
    Peer(PeerNo),
    /// The server ('server').
    Server,
    /// Nobody (`peerId` undefined): this world's own host.
    Local,
    /// `peerId` is null: to TS a peer that nobody is.
    Stranger,
}

impl From {
    pub fn peer(self) -> Option<PeerNo> {
        match self {
            From::Peer(p) => Some(p),
            From::Server | From::Local | From::Stranger => None,
        }
    }

    /// Whether an input of `kind` of theirs is the room's own.
    pub(crate) fn sets(self, kind: &str) -> bool {
        match kind {
            "removePeer" => self == From::Server,
            "roomSeed" | "roomRules" | "roomSpeed" => is_host(self),
            _ => false,
        }
    }
}

// ------------------------------------------------------------ applying

/// `ownsEntity(entity, peerId)`.
fn owns(w: &World, data: &Data, i: usize, peer: PeerNo) -> bool {
    // (A player's ship has the same peer for its MultiplayerData owner. The
    // world's own entities are the server's.)
    pe::owned_by(w, data, &w.entities[i].c, peer)
}

/// Forgets what the inputs did so far this tick to the entity's
/// ShipControlTick component.
fn forget_tick(w: &mut World, uuid: Uuid) {
    w.control_ticks.retain(|t| t.uuid != uuid);
}

/// `insertRefusal`: why its sender may not bring the ship `a` in.
pub fn insert_refusal(w: &World, data: &Data, from: From, a: &Arrival) -> Option<String> {
    let held = w.index_of(a.uuid).is_some() && !may_act_on(w, data, from, a.uuid);
    let why = sender_refusal(data, from, a);
    if held && why.as_deref() != Some(NAMES_SINGLETON) { Some(HELD.to_string()) } else { why }
}

/// The part of it that is the same in every room.
pub(super) fn sender_refusal(data: &Data, from: From, a: &Arrival) -> Option<String> {
    let peer = match from {
        From::Peer(p) => Some(p),
        From::Stranger => None,
        // (TS lets the host put anything in the place of anything.)
        From::Server | From::Local => return not_of_the_system(data, a.uuid, "addEntity").err(),
    };
    let other = |says: &&String| peer.is_none_or(|p| data.player.peers[p] != **says);
    if is_singleton(data, a.uuid) {
        Some(NAMES_SINGLETON.to_string())
    } else if let Some(c) = a.says[0].as_ref().filter(other) {
        Some(format!("declares controller {}", c))
    } else {
        a.says[1].as_ref().filter(other).map(|o| format!("declares owner {}", o))
    }
}

/// What is a part of the system (a stellar, the asteroid field, the singleton) stays: no record takes it away or puts another in its place.
/// The one test of all that could: `removeEntity`, an accept with the fate "replace", the host's `addEntity`.
pub fn not_of_the_system(data: &Data, uuid: Uuid, what: &str) -> Result<(), String> {
    match data.player.fixtures.contains(&uuid) {
        true => Err(format!("unsupported in the player stage: {what} of {:?}{PART_OF_THE_SYSTEM}", data.format_uuid(uuid))),
        false => Ok(()),
    }
}

/// `SINGLETON_UUID`.
fn is_singleton(data: &Data, uuid: Uuid) -> bool {
    data.format_uuid(uuid) == "singleton"
}
pub(super) const PART_OF_THE_SYSTEM: &str = ", a part of the system";
const NAMES_SINGLETON: &str = "names the singleton";
const HELD: &str = "the uuid is held by an entity this peer does not own";

pub fn apply_add(w: &mut World, data: &Data, a: &Arrival) {
    let Some(ship) = &a.ship else { return };
    npc::forget_hit_facts();
    forget_tick(w, a.uuid);
    let i = w.insert_copy(a.uuid, ship, 0);
    w.copy_rows(ship);
    if let Some(left_at) = a.clock {
        rebase_clock(w, i, left_at);
    }
    crate::flags::turn_on(w, data, i);
}

/// pilot/transition_prep.ts `rebaseCarriedClock`: the times a ship brings
/// are its old room's.
fn rebase_clock(w: &mut World, i: usize, left_at: Option<f64>) {
    const LAPSED_MS: f64 = 60.0 * 60.0 * 1000.0;
    const SENTINEL_MS: f64 = 1e12;
    let now = w.time.time;
    let retime = |t: &mut f64| {
        if t.is_finite() && t.abs() < SENTINEL_MS {
            *t = match left_at {
                Some(l) => *t - l + now,
                None => now - LAPSED_MS,
            };
        }
    };
    // (Formation's `dockAt` too, in TS: a ship that says one is refused, systems/formation.rs.)
    let uuid = w.entities[i].uuid;
    if let Some(s) = w.pilots.iter_mut().find(|p| p.uuid == uuid).and_then(|p| p.scanned.as_mut()) { // missions-track hook
        retime(&mut s.at);
    }
    if let Some(d) = w.entities[i].c.disabled.as_mut() {
        d.repair_at_mut().iter_mut().for_each(|t| retime(t));
    }
    if let Some(p) = w.group_mut::<PlayerState>(i) {
        p.sent_hail.iter_mut().for_each(|h| retime(&mut h.at));
        p.stellar.iter_mut().flat_map(|t| t.cleared_until.as_mut()).for_each(retime);
    }
    if let Some(t) = w.group_mut::<TravelState>(i) {
        t.jump.iter_mut().flat_map(|j| [j.stage_start.as_mut(), j.depart_at.as_mut()]).flatten().for_each(retime);
        t.hyperspace_arrival.iter_mut().for_each(retime);
    }
    if let Some(n) = w.entities[i].c.parts.and_then(|p| w.ship_parts.get_mut(p).npc.as_mut()) {
        [&mut n.next_decision, &mut n.aggressor_since, &mut n.depart_at].into_iter().flatten().for_each(retime);
    }
    if let Some(x) = w.group_mut::<NpcExtra>(i) {
        // (`leaderCloakedAt` and `leaderBackAt` TS leaves as they are.)
        [&mut x.until, &mut x.board_until, &mut x.damage_load_at, &mut x.retreat_since, &mut x.distress_at,
            &mut x.cloak_switch_at, x.choose_random_target.as_mut().map_or(&mut None, |c| &mut c.next_time)].into_iter().flatten().for_each(retime);
    }
    if let Some(s) = w.group_mut::<ShipStatus>(i) {
        s.cloak_active.iter_mut().flat_map(|c| c.since.as_mut()).for_each(retime);
    }
}

/// Whether `mayActOn` lets a sender do what they like, with anybody's.
pub(super) fn may_act_on_all(from: From) -> bool {
    matches!(from, From::Server | From::Local)
}

/// `mayActOn`. (One who is not here may be anybody's.)
pub(super) fn may_act_on(w: &World, data: &Data, from: From, uuid: Uuid) -> bool {
    match from {
        From::Peer(p) => w.index_of(uuid).is_none_or(|i| owns(w, data, i, p)),
        From::Stranger => false,
        From::Server | From::Local => true,
    }
}

/// `removeEntity`: `mayActOn`, then `entities.delete`.
pub fn apply_remove(w: &mut World, data: &Data, from: From, uuid: Uuid) {
    if w.index_of(uuid).is_some() && may_act_on(w, data, from, uuid) {
        remove(w, data, uuid);
    }
}

fn remove(w: &mut World, data: &Data, uuid: Uuid) {
    npc::forget_hit_facts();
    forget_tick(w, uuid);
    combat::delete_entity(w, data, uuid);
}

/// peer_departure.ts `applyPeerDeparture`: the peer's ships leave, in uuid
/// order, its escorts with them. What else it owned is nobody's then, and its
/// missions' ships know that their pilot is gone.
pub fn apply_remove_peer(w: &mut World, data: &Data, from: From, peer: PeerNo) {
    if from != From::Server {
        return;
    }
    super::turned_away::forget_peer(w, peer);
    let is_theirs = |w: &World, u: Uuid| w.get(u).and_then(|e| w.group::<PlayerState>(&e.c))
        .is_some_and(|p| p.peer == Some(peer));
    let (mut fleet, mut disowned, mut stranded) = (Vec::new(), Vec::new(), Vec::new());
    for &i in &w.kinds.ships {
        let e = &w.entities[i as usize];
        // `inFleet`
        let marker = pe::marker_of(w, &e.c);
        let owned = pe::owned_by(w, data, &e.c, peer);
        let mission = missions::mission_ship(w, &e.c); // missions-track hook
        if mission.is_some_and(|m| is_theirs(w, m.owner)) && !is_theirs(w, e.uuid) {
            stranded.push(i as usize);
        }
        if mission.is_some() && !is_theirs(w, e.uuid) {
            if owned {
                disowned.push(i as usize);
            }
        } else if is_theirs(w, e.uuid) || marker.is_some_and(|m| is_theirs(w, m.player))
            || owned && (marker.is_some() || pe::link(w, e.uuid).is_some_and(|l| is_theirs(w, l.0))) {
            fleet.push(e.uuid);
        } else if owned {
            disowned.push(i as usize);
        }
    }
    // (The stellars are 'server''s, and `inFleet` of none.)
    for k in 0..w.kinds.rest.len() {
        if let Some(g) = w.group_mut::<WorldEntityState>(w.kinds.rest[k] as usize) {
            g.multiplayer_owner = g.multiplayer_owner.filter(|&o| data.travel.names[o as usize] != data.player.peers[peer]);
        }
    }
    for i in disowned {
        // (A fighter too: of a mission's carrier, or of an escort whose player
        // is away, which nothing marks.)
        pe::disown(w, i);
    }
    for i in stranded { // missions-track hook
        w.group_mut::<missions::MissionState>(i).and_then(|m| m.ship.as_mut()).expect("a mission's ship").owner_disconnected = true;
    }
    fleet.sort_by(|a, b| data.uuid_cmp(*a, *b));
    for uuid in fleet {
        remove(w, data, uuid);
    }
}

/// Whether a record of `from` may set the room up.
fn is_host(from: From) -> bool {
    matches!(from, From::Server | From::Local)
}

/// npc_spawn_plugin.ts `applyRoomSeed`: the traffic starts over, from this
/// seed, with the next pilot to enter.
pub fn apply_room_seed(w: &mut World, data: &Data, from: From, seed: u32) {
    if !is_host(from) {
        return;
    }
    w.rng = Random::new(seed);
    let spawner = w.live().find(|e| w.group::<WorldEntityState>(&e.c).is_some_and(|g| g.npc_spawner.is_some()));
    let Some(uuid) = spawner.map(|e| e.uuid) else { return };
    // Every NPC nobody owns. (A fighter from a bay is 'sim''s or a player's, until its player's peer leaves.)
    let npcs: Vec<Uuid> = w.live().filter(|e| w.parts(&e.c).is_some_and(|p| p.npc.is_some())
        && pe::owner_of(w, &e.c).is_none()
        && !pe::sims(w, &e.c)).map(|e| e.uuid).collect();
    for uuid in npcs {
        remove(w, data, uuid);
    }
    let i = w.index_of(uuid).expect("the spawner");
    let sp = w.group_mut::<WorldEntityState>(i).and_then(|g| g.npc_spawner.as_mut()).expect("the spawner");
    *sp = spawn::Spawner {
        target_count: 0.0,
        next_spawn: sp.next_spawn,
        avg_ships: data.player.avg_ships.or(sp.avg_ships).or(Some(0.0)),
        awaiting_entrant: true,
        ..Default::default()
    };
}

/// The entity `uuid` that carries a room setting, made if there is none.
fn setting(w: &mut World, uuid: Uuid, name: u16) -> &mut WorldEntityState {
    let i = w.index_of(uuid).unwrap_or_else(|| w.insert(uuid, Components::new(Kind::World)));
    let g = w.group_or_insert::<WorldEntityState>(i);
    g.name = Some(name);
    g
}

/// `applyRoomRules`. (What they mean is looked up as the next step begins: crate::rules.)
pub fn apply_room_rules(w: &mut World, data: &Data, from: From, rules: RoomRules) {
    if is_host(from) {
        setting(w, data.player.room_rules.expect("interned"), data.player.room_names[0]).room_rules = Some(rules);
    }
}

/// `applyRoomSpeed`.
pub fn apply_room_speed(w: &mut World, data: &Data, from: From, speed: f64) {
    if is_host(from) {
        setting(w, data.player.room_speed.expect("interned"), data.player.room_names[1]).room_speed = Some(speed);
    }
}

