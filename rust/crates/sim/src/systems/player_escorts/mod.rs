//! The escorts of players (wave 4, track E; rust/README.md "Player escorts
//! stage"): the `player_escorts` stage's own systems, on top of the `player`
//! stage. Ports of player/player_escort.ts, escorts/player_escort_plugin.ts,
//! bay_plugin.ts `OrphanedPlayerFighterSystem`.
//!
//! - here: what an escort carries, its loading, MarkPlayerEscorts,
//!   EscortPayroll, EscortIdentity, EscortReattach, EscortLanding,
//!   OrphanedPlayerFighter;
//! - `orders`: EscortCommandInput, a player's orders;
//! - `pool`: the fleet's cargo (one pool, in the freighters first);
//! - `leave`: what an escort does when its player jumps, lands or takes a
//!   gate (player/nav.rs calls it).
//!
//! Every hook in another module asks `any(w)` first: a world in which nobody
//! has escorts pays a length test.

pub mod action;
pub mod leave;
pub mod orders;
pub mod pool;

use crate::reused::{Id, PeerNo};
use crate::spill::{inline, List};
use crate::components::*;
use crate::data::Data;
use crate::groups::FleetState;
use crate::math::{Angle, Position, Vec2};
use crate::systems::ai2::steer;
use crate::systems::escorts::{escort_mut, escort_of, Command, EscortCommand};
use crate::systems::formation::{formation_of, next_formation_slot, Formation, RCS_ACCEL_FRACTION};
use crate::systems::hostility::{self, flock_parent};
use crate::systems::{combat, npc, player, weapons};
use crate::world::{Uuid, World};
use detmath as m;
use serde_json::Value;

/// TS `PlayerEscort` ('PlayerEscort') but its ammoStock.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Marker {
    pub player: Uuid,
    pub parent: Option<Uuid>,
    /// Absent, true and false differ (it is hashed).
    pub detached: Option<bool>,
    pub provenance: Option<Provenance>,
    pub deal: Deal,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Provenance {
    Hired,
    Captured,
}

/// TS `EscortDeal`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Deal {
    None,
    /// `toShip`: index into `GameTables::deal_ships`.
    Upgrade(Id),
    Sale,
}

/// `PlayerEscort.ammoStock`: oütf indices and counts, in order.
pub type AmmoStock = List<(Id, f64), { inline(16) }>;
/// TS `EscortPayroll`: indices into `Data::ship_ids`, in the ids' order.
pub type Payroll = List<u16, { inline(192) }>;

/// Whether any ship holds a `FleetState`: a player's escort, or a player who
/// has or had one.
#[inline(always)]
pub fn any(w: &World) -> bool {
    !w.fleet.slots().is_empty()
}

#[inline(always)]
pub fn fleet_of<'a>(w: &'a World, c: &Components) -> Option<&'a FleetState> {
    w.group::<FleetState>(c)
}

#[inline]
pub(crate) fn fleet_mut(w: &mut World, i: usize) -> &mut FleetState {
    w.group_or_insert::<FleetState>(i)
}

/// The ship's PlayerEscortComponent.
#[inline(always)]
pub fn marker_of(w: &World, c: &Components) -> Option<Marker> {
    fleet_of(w, c).and_then(|f| f.marker)
}

/// `EscortLandingComponent`: it flies to a stellar its player landed on.
#[inline(always)]
pub fn landing(w: &World, c: &Components) -> bool {
    fleet_of(w, c).is_some_and(|f| f.landing.is_some())
}

/// `MultiplayerData.owner` as a peer index: a player's own ship, or an
/// escort's.
pub fn owner_of(w: &World, c: &Components) -> Option<PeerNo> {
    match w.group::<crate::groups::PlayerState>(c) {
        Some(p) => p.peer,
        None => fleet_of(w, c).and_then(|f| f.owner),
    }
}

/// Whose a fighter is whose carrier is nobody's (bay_plugin.ts `fire`). TS holds it beside the names of peers, so a peer of this name
/// owns every such fighter; and the fighters of that peer are held as those are (`set_owner`, `load_genesis`).
pub(crate) const SIMS: &str = "sim";

/// `MultiplayerData.owner === peer`, of a ship.
pub(crate) fn owned_by(w: &World, data: &Data, c: &Components, peer: PeerNo) -> bool {
    owner_of(w, c).map_or_else(|| data.player.peers[peer] == SIMS && sims(w, c), |o| o == peer)
}

/// Whether `MultiplayerData` is `{owner: 'sim'}`: a fighter launched by a
/// carrier that had none, unless a pilot captured it (`owner`) or its pilot's
/// peer left (`disowned`: the component is gone).
pub fn is_sims(launched: bool, f: Option<&FleetState>) -> bool {
    launched && f.is_none_or(|f| f.owner.is_none() && f.disowned.is_none())
}

/// `is_sims` of a ship no pilot flies.
pub fn sims(w: &World, c: &Components) -> bool {
    is_sims(escort_of(w, c).is_some_and(|s| s.launched), fleet_of(w, c))
}

/// peer_departure.ts: `components.delete(MultiplayerData)`.
pub(crate) fn disown(w: &mut World, i: usize) {
    let f = fleet_mut(w, i);
    f.owner = None;
    f.disowned = Some(true);
}

/// Gives ship `i`, just launched, its carrier's MultiplayerData owner (None:
/// 'sim').
pub(crate) fn set_owner(w: &mut World, data: &Data, i: usize, owner: Option<PeerNo>) {
    if owner.is_some_and(|o| data.player.peers[o] != SIMS) {
        fleet_mut(w, i).owner = owner;
    }
}

/// `entities.get(formation.leader)?.components.has(ControlledByComponent)`.
pub(crate) fn leader_is_player(w: &World, c: &Components) -> bool {
    player::any(w) && formation_of(w, c).is_some_and(|f| player::is_controlled(w, f.leader))
}

/// allegiance.ts `isAttackingPlayer`.
pub(crate) fn attacks_player(w: &World, uuid: Uuid, c: &Components, player: Uuid) -> bool {
    hostility::attacking(w, c, [player, player]) || player::aggression::is_recent_aggressor(w, player, uuid)
}

/// allegiance.ts MAX_FLOCK_DEPTH.
pub(crate) const MAX_FLOCK_DEPTH: usize = 8;

/// `has(MissionShipComponent)`: never a player's own, whatever it flies
/// with. (missions track)
#[inline]
fn of_mission(w: &World, c: &Components) -> bool {
    crate::systems::missions::mission_ship(w, c).is_some()
}

/// player_escort_plugin.ts `playerEscortLink`: (player, parent), with `c`
/// already fetched.
pub fn link_of(w: &World, uuid: Uuid, c: &Components) -> Option<(Uuid, Uuid)> {
    let parent = flock_parent(w, c).filter(|&p| p != uuid)?;
    let mut visited: [Option<Uuid>; MAX_FLOCK_DEPTH] = [None; MAX_FLOCK_DEPTH];
    let mut current = parent;
    for depth in 0..MAX_FLOCK_DEPTH {
        if current == uuid || visited[..depth].contains(&Some(current)) {
            return None;
        }
        visited[depth] = Some(current);
        let c = &w.get(current)?.c;
        if of_mission(w, c) { // missions-track hook: a mission ship's wing is its own
            return None;
        }
        if player::controlled(c) {
            return Some((current, parent));
        }
        current = flock_parent(w, c)?;
    }
    None
}

/// player_escort_plugin.ts `playerEscortLink`: (player, parent).
pub fn link(w: &World, uuid: Uuid) -> Option<(Uuid, Uuid)> {
    link_of(w, uuid, &w.get(uuid)?.c)
}

/// `{...link, ...carriedEscortFields(existing)}`.
fn marked(link: (Uuid, Uuid), existing: Option<Marker>) -> Marker {
    Marker {
        player: link.0,
        parent: Some(link.1),
        detached: existing.and_then(|e| e.detached).filter(|&d| d),
        provenance: existing.and_then(|e| e.provenance),
        deal: existing.map_or(Deal::None, |e| e.deal),
    }
}

// ------------------------------------------------------------ systems

/// OrphanedPlayerFighter ... at its place before OrphanedBayFighterAI.
pub fn before_orphans(w: &mut World, data: &Data) {
    if any(w) {
        orphaned_player_fighter(w, data);
    }
}

/// MarkPlayerEscorts, EscortPayroll, EscortIdentity, FighterJumpRecall,
/// EscortFollowJumpBegin (`leave`), EscortReattach.
pub fn before_formation(w: &mut World, data: &Data) {
    if !data.stage.has_player_escorts() || !(player::any(w) || any(w)) {
        return;
    }
    mark_player_escorts(w);
    if !any(w) {
        return;
    }
    escort_payroll(w, data);
    escort_identity(w, data);
    player::nav::escorts_follow_jumps(w, data); // player-track hook
    escort_reattach(w, data);
}

/// TS `MarkPlayerEscortsSystem`.
fn mark_player_escorts(w: &mut World) {
    if !player::any(w) {
        return;
    }
    for k in 0..w.kinds.ships.len() {
        let i = w.kinds.ships[k] as usize;
        let e = &w.entities[i];
        if e.c.kind != Kind::Ship || player::controlled(&e.c) || of_mission(w, &e.c) { // missions-track hook
            continue;
        }
        let Some(link) = link_of(w, e.uuid, &e.c) else { continue };
        let existing = marker_of(w, &e.c);
        if existing.is_some_and(|m| m.player == link.0 && m.parent == Some(link.1)) {
            continue;
        }
        fleet_mut(w, i).marker = Some(marked(link, existing));
    }
}

/// `drawsEscortWage`.
fn draws_wage(w: &World, c: &Components, m: &Marker, player: Uuid) -> bool {
    m.player == player && m.provenance != Some(Provenance::Captured) && !of_mission(w, c) // missions-track hook
        && !escort_of(w, c).is_some_and(|s| s.bay_fighter.is_some())
}

/// TS `EscortPayrollSystem`.
fn escort_payroll(w: &mut World, data: &Data) {
    for k in 0..w.kinds.ships.len() {
        let i = w.kinds.ships[k] as usize;
        let e = &w.entities[i];
        if !player::controlled(&e.c) {
            continue;
        }
        let mut p: Vec<u16> = Vec::new();
        for &j in &w.kinds.ships {
            let c = &w.entities[j as usize].c;
            let Some(m) = marker_of(w, c) else { continue };
            if draws_wage(w, c, &m, e.uuid) {
                p.push(c.ship.expect("an escort's shïp") as u16);
            }
        }
        // Equal ids are the same shïp: which of them comes first never shows.
        p.sort_unstable_by(|&a, &b|
            weapons::js_str_cmp(&data.ship_ids[a as usize], &data.ship_ids[b as usize]));
        let previous = fleet_of(w, &e.c).and_then(|f| f.payroll.as_ref());
        if previous.map_or(p.is_empty(), |old| old.of(&w.fleet.spill.ids) == p) {
            continue;
        }
        let (f, s) = w.group_or_insert_split::<FleetState>(i);
        f.payroll.get_or_insert_default().set(&p, &mut s.ids);
    }
}

/// TS `EscortIdentity.id` (player/player_escort.ts, `newEscortIdentity`): the uuid that the escort was first seen under and,
/// if that has a ':' (a room gave it, and a later room of the system gives it again), the frame and the generator's
/// state of then. A text, and no uuid. It stays with the escort for good, through other rooms and saves.
///
/// Two are equal if and only if their texts are: `of` is always that text's one `Uuid`, and `parse` splits what `new` joins.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Identity {
    pub of: Uuid,
    pub stamp: Option<Stamp>,
}

/// `@<frame>.<a><b><c><d>`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Stamp {
    pub frame: u64,
    pub rng: [u32; 4],
}

impl Stamp {
    /// '@', as many digits as a u64 has, '.' and four words of 8.
    pub const LEN: usize = 54;

    pub fn text<'a>(&self, buf: &'a mut [u8; Stamp::LEN]) -> &'a str {
        use std::io::Write;
        let [a, b, c, d] = self.rng;
        let mut rest = &mut buf[..];
        write!(rest, "@{}.{a:08x}{b:08x}{c:08x}{d:08x}", self.frame).expect("LEN holds it");
        let n = Stamp::LEN - rest.len();
        std::str::from_utf8(&buf[..n]).expect("ascii")
    }

    /// Only of a text that `text` writes: another one is no stamp, but part of the uuid.
    fn parse(s: &str) -> Option<Stamp> {
        let (frame, rng) = s.split_once('.')?;
        if rng.len() != 32 || !rng.is_ascii() {
            return None;
        }
        let word = |k: usize| u32::from_str_radix(&rng[8 * k..8 * k + 8], 16).ok();
        let stamp = Stamp { frame: frame.parse().ok()?, rng: [word(0)?, word(1)?, word(2)?, word(3)?] };
        (&stamp.text(&mut [0; Stamp::LEN])[1..] == s).then_some(stamp)
    }
}

impl Identity {
    /// `newEscortIdentity(uuid, frame, random)`.
    fn new(data: &Data, uuid: Uuid, frame: f64, rng: &detmath::Random) -> Identity {
        let mut digits = [0u8; 10];
        let minted = crate::digest::uuid_parts(data, uuid, &mut digits).iter().any(|p| p.contains(':'));
        Identity { of: uuid, stamp: minted.then(|| Stamp { frame: frame as u64, rng: [rng.a, rng.b, rng.c, rng.d] }) }
    }

    /// What a record or a bundle says. (`of` may be in no room: it is a name then.)
    fn parse(s: &str, data: &mut Data) -> Identity {
        match s.rsplit_once('@').filter(|(of, _)| of.contains(':')).and_then(|(of, stamp)| Some((of, Stamp::parse(stamp)?))) {
            Some((of, stamp)) => Identity { of: any_uuid(of, data), stamp: Some(stamp) },
            None => Identity { of: any_uuid(s, data), stamp: None },
        }
    }

    pub fn text(&self, data: &Data) -> String {
        let mut s = data.format_uuid(self.of);
        if let Some(stamp) = &self.stamp {
            s.push_str(stamp.text(&mut [0; Stamp::LEN]));
        }
        s
    }
}

/// `isOriginalOf(identity, uuid)`: a bare one is of before the rule, or of a uuid that no room gives.
fn is_original_of(identity: &str, uuid: &str) -> bool {
    identity.strip_prefix(uuid).is_some_and(|rest| rest.is_empty() || rest.starts_with('@'))
}

/// TS `EscortIdentitySystem`: every escort without one gets its identity as it is first seen,
/// and one of two with the same (a rejoined one's old copy) goes.
fn escort_identity(w: &mut World, data: &Data) {
    struct Row {
        uuid: Uuid,
        id: Identity,
        owner: Option<u32>,
    }
    thread_local! {
        static ID_ROWS: std::cell::RefCell<Vec<Row>> = const { std::cell::RefCell::new(Vec::new()) };
    }
    ID_ROWS.with(|buf| {
        let rows = &mut *buf.borrow_mut();
        rows.clear();
        let mut copies = false;
        for k in 0..w.kinds.ships.len() {
            let i = w.kinds.ships[k] as usize;
            let e = &w.entities[i];
            let (uuid, c) = (e.uuid, &e.c);
            if marker_of(w, c).is_none() || player::controlled(c) {
                continue;
            }
            // The owner's NAME is the key's first half: '' without one, 'sim' of
            // an NPC carrier's fighter.
            // (A peer may be called either.)
            let owner = match owner_of(w, c) {
                Some(o) if data.player.peers[o] == SIMS => Some(0),
                Some(o) if data.player.peers[o].is_empty() => None,
                Some(o) => Some(o.0 as u32 + 1),
                None => sims(w, c).then_some(0),
            };
            let id = match fleet_of(w, &w.entities[i].c).and_then(|f| f.identity) {
                Some(id) => id,
                None => {
                    // (`random.getState()`: read, not drawn from.)
                    let id = Identity::new(data, uuid, w.time.frame, &w.rng);
                    fleet_mut(w, i).identity = Some(id);
                    id
                }
            };
            copies |= rows.iter().any(|r| r.id == id && r.owner == owner);
            rows.push(Row { uuid, id, owner });
        }
        if !copies {
            return;
        }
        // copies.values(): the keys in the order they first came up.
        for k in 0..rows.len() {
            let same = |r: &Row| r.id == rows[k].id && r.owner == rows[k].owner;
            if rows[..k].iter().any(same) || rows[k..].iter().filter(|r| same(r)).count() < 2 {
                continue;
            }
            let uuids: Vec<Uuid> = rows[k..].iter().filter(|r| same(r)).map(|r| r.uuid).collect();
            let id = rows[k].id.text(data);
            let keep = uuids.iter().find(|&&u| is_original_of(&id, &data.format_uuid(u)))
                .unwrap_or_else(|| uuids.iter().min_by(|a, b| data.uuid_cmp(**a, **b)).unwrap());
            let keep = *keep;
            for u in uuids.into_iter().filter(|&u| u != keep) {
                combat::delete_entity(w, data, u);
            }
        }
    });
}

/// The ships with a marker (and what `also` asks), in uuid order.
fn marked_ships(w: &World, data: &Data, also: impl Fn(&Components, &Marker) -> bool) -> Vec<(Uuid, usize)> {
    let mut rows: Vec<(Uuid, usize)> = w.kinds.ships.iter().filter_map(|&i| {
        let e = &w.entities[i as usize];
        marker_of(w, &e.c).filter(|m| also(&e.c, m)).map(|_| (e.uuid, i as usize))
    }).collect();
    rows.sort_by(|a, b| data.uuid_cmp(a.0, b.0));
    rows
}

/// TS `EscortReattachSystem`: an escort whose player went away (it jumped,
/// landed or died without a respawn) takes its place again when that player
/// is back.
fn escort_reattach(w: &mut World, data: &Data) {
    let detach = |w: &World, m: &Marker| w.index_of(m.player).is_none() && m.detached != Some(true);
    let attach = |w: &World, m: &Marker| w.index_of(m.player).is_some() && m.detached == Some(true);
    for (uuid, i) in marked_ships(w, data, |_, m| detach(w, m) || attach(w, m)) {
        let mut m = marker_of(w, &w.entities[i].c).unwrap();
        if detach(w, &m) {
            m.detached = Some(true);
            fleet_mut(w, i).marker = Some(m);
            continue;
        }
        m.detached = Some(false);
        let f = fleet_mut(w, i);
        f.marker = Some(m);
        let s = escort_of(w, &w.entities[i].c);
        if s.and_then(|s| s.command).is_some_and(|c| c.command == Command::ReturnToBay) {
            fleet_mut(w, i).landing = None;
            continue;
        }
        let leader = m.parent.filter(|&p| p != uuid && w.index_of(p).is_some()).unwrap_or(m.player);
        if leader == uuid {
            continue;
        }
        let slot = match formation_of(w, &w.entities[i].c) {
            Some(f) if f.leader == leader => f.slot,
            _ => next_formation_slot(w, leader),
        };
        let s = escort_mut(w, i);
        s.formation = Some(Formation { leader, slot, rcs: None, carried: false, joining: false });
        s.command = Some(EscortCommand::of(Command::Formation));
        let c = &mut w.entities[i].c;
        c.firing_group = Some(m.player);
        c.firing_group_govt = None;
        fleet_mut(w, i).landing = None;
    }
}

/// TS `OrphanedPlayerFighterSystem`: a fighter launched by a player's escort
/// that is gone becomes the player's own.
fn orphaned_player_fighter(w: &mut World, data: &Data) {
    let orphans = marked_ships(w, data, |c, m| {
        let bay = escort_of(w, c).is_some_and(|s| s.bay_fighter.is_some());
        bay && c.source.is_some_and(|s| s != m.player && w.index_of(s).is_none())
            && w.index_of(m.player).is_some() && (m.parent != Some(m.player) || c.owner != Some(m.player))
    });
    for (uuid, i) in orphans {
        if w.entities[i].c.source == Some(uuid) {
            continue;
        }
        let m = marker_of(w, &w.entities[i].c).unwrap();
        w.entities[i].c.owner = Some(m.player);
        fleet_mut(w, i).marker = Some(Marker { parent: Some(m.player), ..m });
        let s = escort_of(w, &w.entities[i].c).unwrap();
        if s.returning || s.formation.is_some_and(|f| f.leader == m.player) {
            continue;
        }
        let slot = next_formation_slot(w, m.player);
        escort_mut(w, i).formation =
            Some(Formation { leader: m.player, slot, rcs: None, carried: false, joining: false });
    }
}

// ------------------------------------------------------------ EscortLandingSystem

const LAND_DISTANCE_SQUARED: f64 = 90_000.0;
const LAND_SPEED_SQUARED: f64 = 10_000.0;
const APPROACH_GAIN: f64 = 1.2;
const APPROACH_BRAKE_FRACTION: f64 = 0.5;
const APPROACH_RCS_SPEED: f64 = 60.0;

/// player_escort_plugin.ts `steerToStellar` (an inertial hull).
fn steer_to_stellar(ms: &mut MovementState, target: Position, acceleration: f64, max_velocity: f64, delta_s: f64) {
    let error = target.subtract(ms.position.v);
    let distance = error.v.length();
    let speed = m::js_min(m::js_min(max_velocity, distance * APPROACH_GAIN),
        m::sqrt(2.0 * APPROACH_BRAKE_FRACTION * acceleration * distance));
    // The `error.normalize` branch is a Position: its differences wrap.
    let far = distance > 1e-9;
    let correction = if far { npc::pos_normalize(error, speed).subtract(ms.velocity).v } else {
        Vec2::new(0.0, 0.0).subtract(ms.velocity)
    };
    let magnitude = correction.length();
    let budget = acceleration * RCS_ACCEL_FRACTION * delta_s;
    if magnitude < m::js_max(budget, APPROACH_RCS_SPEED) {
        let nudge = if magnitude <= budget { correction } else if far {
            npc::pos_normalize(Position { v: correction }, budget).v // ... and so does its scaling
        } else {
            correction.normalize(budget)
        };
        ms.velocity = ms.velocity.add(nudge);
        ms.accelerating = 0.0;
        ms.turn_back = false;
        ms.set_turn_to(far.then(|| error.v.angle()));
        return;
    }
    let heading: Angle = correction.angle();
    ms.set_turn_to(Some(heading));
    ms.turn_back = false;
    ms.accelerating = if m::abs(ms.rotation.distance_to(heading).angle) < 0.7 { 1.0 } else { 0.0 };
}

/// TS `EscortLandingSystem`: an escort that was disabled when its player
/// landed follows it down once it can.
pub fn escort_landing_system(w: &mut World, data: &Data) {
    if !any(w) {
        return;
    }
    let delta_s = w.time.delta_s;
    for k in 0..w.kinds.ships.len() {
        let i = w.kinds.ships[k] as usize;
        let e = &w.entities[i];
        let c = &e.c;
        let Some(f) = fleet_of(w, c) else { continue };
        let (Some(planet), Some(m), Some(ms)) = (f.landing, f.marker, c.movement) else { continue };
        let Some(physics) = w.parts(c).and_then(|p| p.ship_physics.as_ref()) else { continue };
        let Some(target) = w.get(planet).and_then(|p| p.c.movement).map(|p| p.position) else {
            fleet_mut(w, i).landing = None;
            continue;
        };
        let d2 = target.subtract(ms.position.v).v.length_squared();
        if d2 <= LAND_DISTANCE_SQUARED && ms.velocity.length_squared() <= LAND_SPEED_SQUARED {
            let uuid = e.uuid;
            leave::landed(w, data, uuid, m.player, planet, &["Boarded", "EscortLanding"]);
            continue;
        }
        let inertialess = steer::inertialess_physics(c.physics.as_ref(), Some(physics));
        let (acceleration, speed) = (physics.acceleration(), physics.speed());
        let ms = w.entities[i].c.movement.as_mut().unwrap();
        match inertialess {
            Some(p) => steer::fly_to_standoff(ms, target, &p, delta_s, None, 0.0, None),
            None => steer_to_stellar(ms, target, acceleration, speed, delta_s),
        }
    }
}

// ------------------------------------------------------------ loading

/// Components of the escorts of players that the earlier stages refuse.
pub(crate) const ESCORT_COMPONENTS: &[&str] = &["PlayerEscort", "EscortIdentity", "EscortLanding"];
/// ... and of a player's own ship. (A player set upon in the genesis tick
/// has called for help already.)
pub(crate) const PLAYER_COMPONENTS: &[&str] = &["EscortOrders", "EscortPayroll", "ReinforcementCalls"];

/// A uuid of a genesis component: an entity there, one the run will mint
/// (`nova:128:bay:alice:3`), or somebody who is not here (a player gone).
fn any_uuid(s: &str, data: &mut Data) -> Uuid {
    if let Some(u) = data.parse_input_uuid(s) {
        return u;
    }
    if let Some((kind, _)) = s.strip_prefix(&format!("{}:", data.instance)).and_then(|r| r.rsplit_once(':')) {
        if kind.starts_with("bay:") {
            data.intern_kind(kind);
            if let Some(u) = data.parse_input_uuid(s) {
                return u;
            }
        }
    }
    data.intern(s)
}

fn names_leaders(data: &Data, comps: &Value) -> bool {
    data.stage.has_player_escorts() && ["PlayerEscort", "EscortIdentity"].iter().any(|c| comps.get(*c).is_some())
}

/// An escort's player may be away in the genesis, its firing group and its
/// formation still naming it: those uuids become known names.
pub(crate) fn note_leaders(comps: &Value, data: &mut Data) {
    if !names_leaders(data, comps) {
        return;
    }
    for (component, field) in [("FiringGroup", "group"), ("FormationComponent", "leader"), ("EscortCommand", "target")] {
        if let Some(u) = comps.get(component).and_then(|v| v[field].as_str()) {
            any_uuid(u, data);
        }
    }
}

/// The uuid a leader field of an entity with `comps` names (`note_leaders`
/// has run); None: nobody the scene can have.
pub(crate) fn leader_uuid(data: &Data, comps: &Value, s: &str) -> Option<Uuid> {
    match names_leaders(data, comps) {
        true => data.parse_input_uuid(s),
        false => data.parse_uuid(s),
    }
}

/// The FleetState of genesis entity `i`.
pub(crate) fn parse_genesis(w: &mut World, i: usize, comps: &Value, name: &str, data: &mut Data)
    -> Result<(), String> {
    let bad = |what: String| Err(format!("unsupported in the player_escorts stage: {}: {}", name, what));
    let mut f = <FleetState as crate::groups::Group>::EMPTY;
    f.disowned = fleet_of(w, &w.entities[i].c).and_then(|f| f.disowned); // (bays::parse_genesis)
    let mut there = f.disowned.is_some();
    if let Some(v) = comps.get("PlayerEscort") {
        there = true;
        let deal = match v["deal"]["kind"].as_str() {
            Some("none") => Deal::None,
            Some("sale") => Deal::Sale,
            Some("upgrade") => {
                let to = v["deal"]["toShip"].as_str().ok_or("deal.toShip")?;
                // (Of a game with more plug-ins it may be one that is not here. It is the spaceport that asks for it.)
                Deal::Upgrade(data.id(data.deal_ship(to), to))
            },
            other => return bad(format!("PlayerEscort.deal {:?}", other)),
        };
        f.marker = Some(Marker {
            player: any_uuid(v["player"].as_str().ok_or("PlayerEscort.player")?, data),
            parent: v["parent"].as_str().map(|p| any_uuid(p, data)),
            detached: v["detached"].as_bool(),
            provenance: match v["provenance"].as_str() {
                None => None,
                Some("hired") => Some(Provenance::Hired),
                Some("captured") => Some(Provenance::Captured),
                Some(other) => return bad(format!("PlayerEscort.provenance {:?}", other)),
            },
            deal,
        });
        // (Only a port loads rounds by it, and sends the ship anew. So none of `GameTables::made_from` is `outfits::bring`ed for it.)
        if let Some(a) = v["ammoStock"].as_array() {
            let rounds = a.iter().map(|x| {
                let id = x[0].as_str().ok_or("ammoStock id")?;
                Ok((data.id(data.outfit_index(id), id), x[1].as_f64().ok_or("ammoStock count")?))
            }).collect::<Result<Vec<_>, String>>()?;
            f.ammo_stock = Some(List::from_slice(&rounds, &mut w.fleet.spill.counts));
        }
    }
    if let Some(v) = comps.get("EscortIdentity") {
        there = true;
        f.identity = Some(Identity::parse(v["id"].as_str().ok_or("EscortIdentity.id")?, data));
    }
    if let Some(v) = comps.get("EscortLanding") {
        there = true;
        f.landing = Some(any_uuid(v["planet"].as_str().ok_or("EscortLanding.planet")?, data));
    }
    if !player::is_player_genesis(comps) {
        if let Some(o) = comps.get("MultiplayerData").and_then(|v| v["owner"].as_str()) {
            // (bay_plugin.ts `fire`: a carrier without one. `is_sims`.)
            if o != SIMS || !escort_of(w, &w.entities[i].c).is_some_and(|s| s.launched) {
                there = true;
                f.owner = Some(data.peer(o));
            }
        }
    }
    if let Some(v) = comps.get("EscortPayroll") {
        there = true;
        let a = v.as_array().ok_or("EscortPayroll")?;
        let ids = a.iter().map(|id| Ok(crate::scene::ship_index(data, id.as_str().ok_or("EscortPayroll id")?)? as u16))
            .collect::<Result<Vec<_>, String>>()?;
        f.payroll = Some(List::from_slice(&ids, &mut w.fleet.spill.ids));
    }
    if let Some(v) = comps.get("EscortOrders") {
        there = true;
        f.restrict_turrets = Some(v["restrictTurretsToTarget"].as_bool().ok_or("EscortOrders")?);
    }
    if there {
        *fleet_mut(w, i) = f;
    }
    Ok(())
}

/// Refuses mission cargo in the hold of a player's escort (track M).
pub(crate) fn check_hold(w: &World, data: &Data, e: &crate::world::Entity, name: &str) -> Result<(), String> {
    if data.stage.has_missions() || marker_of(w, &e.c).is_none() && player::flock_player(w, e.uuid).is_none() { // missions-track hook
        return Ok(());
    }
    let held = w.parts(&e.c).and_then(|p| p.cargo_in(w.spill()));
    for &(k, _) in held.into_iter().flatten() {
        let k = &data.cargo_keys[k];
        if k.starts_with("mission:") {
            return Err(format!("unsupported in the player_escorts stage: escort {} carries {} (missions)", name, k));
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests;
