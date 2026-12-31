//! What a room's host asks of the state between two ticks (communication/simulation_core.ts `SimulationCore`): whose an entity is, which are
//! somebody's, one as a record would send it, how many there are, and the digest in its parts. Answered as JSON, in the form of TS's answers
//! (typescript_core.ts); what JSON has no word for is written as snapshot_plugin.ts `toJsonSafe` does. Changes nothing.

use crate::data::Data;
use crate::digest::{self, components as dc, View};
use crate::outbox::Rec;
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

/// These uuids, as a list.
pub fn uuids(data: &Data, of: &[Uuid]) -> String {
    list(of.iter().map(|&u| json_str(&data.format_uuid(u))))
}

/// `stampedWith(peerIds)`, of a JSON list of them: the uuids of all that `stampsOf` gives one of them for, whatever it is.
pub fn stamped_with(w: &World, data: &Data, peers: &str) -> Result<String, String> {
    let peers: Vec<String> = serde_json::from_str(peers).map_err(|e| e.to_string())?;
    let theirs = |v: &View| stamps(v).into_iter().flatten().any(|p| peers.iter().any(|x| x == p));
    let live = w.live().filter(|e| theirs(&View::entity(w, data, &e.c))).map(|e| json_str(&data.format_uuid(e.uuid)));
    Ok(list(live.chain(data.static_entities.iter().filter(|s| theirs(&View::stat(data, s))).map(|s| json_str(&s.uuid)))))
}

/// `encodedEntity(uuid)`: serializer_plugin.ts `encode` of it, every component; or `null` when there is no such entity. (The components in the order of
/// `COMPONENTS`, as in a frame. The one that is a peer's own the engine doesn't have: PEER_LOCAL_COMPONENTS.)
pub fn encoded_entity(w: &World, data: &Data, uuid: &str) -> String {
    let live = data.parse_input_uuid(uuid).and_then(|u| w.get(u)).map(|e| View { uuid: Some(e.uuid), ..View::entity(w, data, &e.c) });
    let v = live.or_else(|| data.static_entities.iter().find(|s| s.uuid == uuid).map(|s| View::stat(data, s)));
    v.map_or("null".into(), |v| {
        let mut r = Rec::default();
        r.encoded(&v, &[]);
        r.json(data)
    })
}

/// All of the above at once, for the host to keep: `[[uuid, stamps, entity], ..]`, `entity` in its wire form if it has a stamp,
/// else `null`. (What a host may still ask when the engine itself has broken down.)
pub fn answers(w: &World, data: &Data) -> String {
    let row = |v: View, uuid: String| {
        let theirs: Vec<String> = stamps(&v).into_iter().flatten().map(json_str).collect();
        let mut r = Rec::default();
        if !theirs.is_empty() {
            r.encoded(&v, &[]);
        }
        format!("[{},{},{}]", json_str(&uuid), list(theirs.iter().cloned()), if theirs.is_empty() { "null".into() } else { r.json(data) })
    };
    list(w.live().map(|e| row(View { uuid: Some(e.uuid), ..View::entity(w, data, &e.c) }, data.format_uuid(e.uuid)))
        .chain(data.static_entities.iter().map(|s| row(View::stat(data, s), s.uuid.clone()))))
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
