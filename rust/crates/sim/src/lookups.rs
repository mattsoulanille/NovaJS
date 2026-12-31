//! What a room's host asks of the state between two ticks (communication/simulation_core.ts `SimulationCore`): whose an entity is, a pilot's
//! ships as a record would send them, how many there are, and the digest in its parts. Answered as JSON, in the form of TS's answers
//! (typescript_core.ts); what JSON has no word for is written as snapshot_plugin.ts `toJsonSafe` does. Changes nothing.

use crate::data::Data;
use crate::digest::{self, components as dc, View};
use crate::outbox::Rec;
use crate::reused::PeerNo;
use crate::systems::{missions, player_escorts as pe};
use crate::trace::json_str;
use crate::world::{Uuid, World};

/// peer_identity.ts `entityStamps`: who controls it, then who owns it.
fn stamps<'d>(v: &View<'_, 'd>) -> [Option<&'d str>; 2] {
    let owner = match dc::owned_by(v) {
        Some(o) => Some(o.name(v.data)),
        None => v.st.and_then(|s| s.multiplayer_owner.as_deref()),
    };
    [v.player.and_then(|p| p.peer).map(|p| &v.data.player.peers[p][..]), owner]
}

fn list(items: impl Iterator<Item = String>) -> String {
    format!("[{}]", items.collect::<Vec<_>>().join(","))
}

/// `stampsOf(uuid)`: a list of peer ids, or `null` when there is no such entity.
pub fn stamps_of(w: &World, data: &Data, uuid: &str) -> String {
    let live = data.parse_input_uuid(uuid).and_then(|u| w.get(u)).map(|e| View::entity(w, data, &e.c));
    let v = live.or_else(|| data.static_entities.iter().find(|s| s.uuid == uuid).map(|s| View::stat(data, s)));
    v.map_or("null".into(), |v| list(stamps(&v).into_iter().flatten().map(json_str)))
}

/// Whether peer_departure.ts `inFleet` counts the entity at `i` as one of the peers that `is_peer` names.
fn in_fleet(w: &World, i: usize, owner: Option<&str>, is_peer: &dyn Fn(&str) -> bool, data: &Data) -> bool {
    let is = |p: PeerNo| is_peer(&data.player.peers[p]);
    let ship_of = |u: Uuid| w.get(u).and_then(|e| w.group::<crate::groups::PlayerState>(&e.c)?.peer).is_some_and(is);
    let e = &w.entities[i];
    if ship_of(e.uuid) {
        return true;
    }
    if missions::mission_ship(w, &e.c).is_some() {
        return false;
    }
    let marker = pe::marker_of(w, &e.c);
    marker.is_some_and(|m| ship_of(m.player))
        || owner.is_some_and(is_peer) && (marker.is_some() || pe::link(w, e.uuid).is_some_and(|l| ship_of(l.0)))
}

/// These uuids, as a list.
pub fn uuids(data: &Data, of: &[Uuid]) -> String {
    list(of.iter().map(|&u| json_str(&data.format_uuid(u))))
}

/// `captureOwnFleet(peerIds)`, of a JSON list of them: `[[uuid, {entity, fleet, leftAt}], ..]`, players' ships first, then by uuid. (The component that is
/// a peer's own, and is left out, the engine doesn't have: PEER_LOCAL_COMPONENTS.)
pub fn own_fleet(w: &World, data: &Data, peers: &str) -> Result<String, String> {
    let peers: Vec<String> = serde_json::from_str(peers).map_err(|e| e.to_string())?;
    let is_peer = |p: &str| peers.iter().any(|x| x == p);
    let mut own: Vec<(bool, Uuid, usize, Option<&str>)> = Vec::new();
    for (i, e) in w.entities.iter().enumerate() {
        if e.c.kind == crate::components::Kind::Removed {
            continue;
        }
        let [controller, owner] = stamps(&View::entity(w, data, &e.c));
        if [controller, owner].into_iter().flatten().any(is_peer) && data.format_uuid(e.uuid) != "singleton" {
            own.push((controller.is_none(), e.uuid, i, owner));
        }
    }
    own.sort_by(|a, b| a.0.cmp(&b.0).then_with(|| data.uuid_cmp(a.1, b.1)));
    Ok(list(own.into_iter().map(|(_, uuid, i, owner)| {
        let mut r = Rec::default();
        r.captured(w, data, i, in_fleet(w, i, owner, &is_peer, data));
        format!("[{},{}]", json_str(&data.format_uuid(uuid)), r.json(data))
    })))
}

/// `entityCount`.
pub fn entity_count(w: &World, data: &Data) -> usize {
    w.live().count() + data.static_entities.len()
}

/// `hashes()`: `{tick, hash, entities: [[uuid, hash], ..], resources: [[name, hash], ..]}`.
pub fn hashes(w: &World, data: &Data) -> String {
    let d = digest::digest_full(w, data);
    let pair = |name: &str, h: u32| format!("[{},\"{h:08x}\"]", json_str(name));
    format!("{{\"tick\":{},\"hash\":\"{:08x}\",\"entities\":{},\"resources\":{}}}", w.time.frame as u64, d.hash,
        list(d.entities.iter().map(|(u, h)| pair(u, *h))), list(d.resources.iter().map(|(n, h)| pair(n, *h))))
}

/// `time`: `{time, delta_s, delta_ms, frame}`.
pub fn time(w: &World, data: &Data) -> String {
    let t = &w.time;
    let mut r = Rec::default();
    r.object(|r| [("time", t.time), ("delta_s", t.delta_s), ("delta_ms", t.delta_ms), ("frame", t.frame)].iter().for_each(|(k, n)| r.number(k, *n)));
    r.json(data)
}
