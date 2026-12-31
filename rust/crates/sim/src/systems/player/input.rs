//! The players' input stream: `inputs.json`'s `records` (rust/README.md
//! "Player scenes and inputs"), the engine's own InputRecords
//! (communication/simulation_input.ts), and what applying one does before
//! the step: `applyControlEvents`, `applyAnalogControl`
//! (ship/ship_control.ts), `applySetTarget` (combat/target_plugin.ts),
//! `applySetTurretAim`.
//!
//! An input that no room can take is dropped by itself, as TS drops one that
//! throws, and reported (`Dropped`). Whether it is depends on the record and the game
//! data, or as in TS on the room's state, and on nothing that only one peer has. DESIGN_CAPS.md section 5.

use super::arrival::{Arrival, By};
use super::{nav, own_fleet, turned_away};
use super::world_input::{self, From};
use super::{find_controlled, key, Analog, ControlTick, HeldKeys, KeyState, ACTIONS};
use crate::data::Data;
use crate::events::Event;
use crate::groups::{PlayerState, ShipStatus};
use crate::reused::{Id, PeerNo, PilotText};
use crate::systems::cloak;
use crate::world::{Uuid, World};
use crate::intake::nullable;
use detmath as m;
use serde_json::value::RawValue;
use serde_json::Value;
use std::hash::{Hash, Hasher};
use std::sync::Arc;

/// Every `SimulationInput` kind the engine knows. The ones without an
/// `Input` are refused at load, by name.
const KINDS: [&str; 24] = ["control", "analogControl", "setTarget", "setPlanetTarget", "autopilot", "setTurretAim",
    "jettisonCargo", "hail", "acceptMission", "refuseMission", "abortMission", "captureShip", "stellarSetString",
    "missionSetString", "nebulaExplored", "escortAction", "refundFighter", "addEntity", "removeEntity",
    "setJumpRoute", "removePeer", "roomSeed", "roomRules", "roomSpeed"];

/// A ported `SimulationInput`.
#[derive(Clone, Debug, PartialEq)]
pub enum Input {
    /// `control`: (action bit, state) in order.
    Control(Vec<(u128, KeyState)>),
    AnalogControl(Analog),
    SetTarget(Option<Uuid>),
    SetTurretAim(bool),
    /// A mission record (crate::systems::missions::input). missions-track hook
    Mission(Box<crate::systems::missions::input::MissionInput>),
    SetPlanetTarget(Option<Uuid>),
    Autopilot(Option<Uuid>),
    SetJumpRoute(Vec<u16>),
    JettisonCargo,
    Hail(super::hail::Action),
    /// `captureShip` with `escort: true` (own_fleet.rs).
    /// With what its OnCapture does (missions track).
    CaptureAsEscort(Option<Box<crate::systems::missions::input::Effects>>),
    /// `captureShip` without: the pilot moves over into the prize, by this name. With what the
    /// OnRetire and the OnCapture do.
    CaptureAsShip(PilotText, Option<Box<crate::systems::missions::input::Effects>>),
    EscortAction(crate::systems::player_escorts::action::Action, Uuid),
    /// `refundFighter`: the carrier, and the bay's wëap (None: none of this bundle's).
    RefundFighter(Uuid, Id),
    // ---- on the world (world_input.rs)
    AddEntity(Arc<Arrival>),
    RemoveEntity(Uuid),
    RemovePeer(PeerNo),
    RoomSeed(u32),
    RoomRules(crate::systems::travel::RoomRules),
    RoomSpeed(f64),
}

impl Input {
    /// Whether it acts on the sender's ship.
    fn is_ships(&self) -> bool {
        !matches!(self, Input::AddEntity(_) | Input::RemoveEntity(_) | Input::RemovePeer(_) | Input::RoomSeed(_)
            | Input::RoomRules(_) | Input::RoomSpeed(_))
    }
}

/// An input that was not applied, and why. (Its names are strings: those only it
/// brought are forgotten.)
#[derive(Clone, Debug, PartialEq, serde::Serialize)]
pub struct Dropped {
    pub tick: u64,
    /// Empty: no peer's, the host's own.
    pub peer: String,
    /// The record's, any safe integer. None: it has none, or what is none (no room sends that).
    pub seq: Option<i64>,
    /// Its position in the record.
    pub input: u16,
    /// "record": all of the record's inputs, as there are too many. "missionShip": this
    /// ship alone of an `acceptMission` (TS reports it so).
    pub kind: &'static str,
    /// The ship that may not come in.
    pub uuid: Option<String>,
    /// The refused ship of its pilot, brought by the same record, that it was for.
    pub because_of: Option<String>,
    pub why: String,
    /// TypeScript does not drop it, and from here on this room is another than TypeScript's; or it is what TypeScript drops as well, and
    /// nobody looked: a control whose action is unknown (the wire's codec lets none through). False: TypeScript surely drops it.
    pub alone: bool,
}

/// A JSON list of them.
pub fn to_json(dropped: &[Dropped]) -> String {
    serde_json::to_string(dropped).expect("strings and numbers")
}

/// One InputRecord.
#[derive(Clone, Debug, PartialEq)]
pub struct Record {
    pub from: From,
    peer: String,
    seq: Option<i64>,
    inputs: Vec<Held>,
    /// The hash of its inputs' text: what is read from two may compare equal (0 and -0) and not do the same.
    text: u64,
}

impl Record {
    pub(crate) fn refused(&self) -> impl Iterator<Item = &str> {
        self.inputs.iter().filter_map(|h| h.input.as_ref().err()).map(|r| r.why.as_str())
    }

    pub(crate) fn arrivals(&self) -> impl Iterator<Item = &Arrival> {
        self.taken().flat_map(|i| match i {
            Ok(Input::AddEntity(a)) => vec![a],
            Ok(Input::Mission(m)) => m.accepted_ships().iter().chain(m.effects().ships()).collect(),
            Ok(Input::CaptureAsEscort(Some(e)) | Input::CaptureAsShip(_, Some(e))) => e.ships().iter().collect(),
            Ok(_) => Vec::new(),
            Err(brings) => brings.iter().collect(),
        }).map(|a| &**a)
    }

    /// Whether it brings any, good or bad.
    fn has_ships(&self) -> bool {
        self.taken().any(|i| match i {
            Ok(input) => matches!(input, Input::AddEntity(_)),
            Err(brings) => !brings.is_empty(),
        })
    }

    /// Its inputs, and of each that is dropped whatever the room is, the ships it brings.
    pub(super) fn taken(&self) -> impl Iterator<Item = Result<&Input, &[Arc<Arrival>]>> {
        self.inputs.iter().map(|h| h.input.as_ref().map_err(|r| &r.brings[..]))
    }

    pub(crate) fn leave_out(&mut self, d: &Dropped) {
        // (Of an acceptance that is short of one ship, the rest is applied.)
        if (self.peer == d.peer, self.seq) == (true, d.seq) && d.kind != "missionShip" {
            self.inputs.retain(|h| h.at != d.input);
        }
    }
}

/// An input, or why it is dropped, and its place in the record.
#[derive(Clone, Debug, PartialEq)]
struct Held {
    at: u16,
    kind: &'static str,
    input: Result<Input, Refusal>,
}

const UNDECODED: &str = "addEntity: its entity does not decode";

#[derive(Clone, Debug, PartialEq)]
struct Refusal {
    uuid: Option<String>,
    why: String,
    /// The ships it would have brought, but for one that does not decode: TS drops that too.
    brings: Vec<Arc<Arrival>>,
}

/// What a log has for one tick.
#[derive(Clone, Debug, PartialEq)]
pub struct Tick {
    pub tick: u64,
    pub records: Vec<Record>,
    /// Why this peer cannot go on with this tick: the room itself (the relay) sets something that the engine cannot follow.
    pub stuck: Option<String>,
}

/// The records of a log by tick, only the ticks that have some, in order.
pub type ByTick = Vec<Tick>;

/// An InputRecord as its host wrote it down.
#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct Raw<'a> {
    #[serde(borrow)]
    tick: Option<&'a RawValue>,
    #[serde(borrow, default, deserialize_with = "there")]
    peer_id: Option<&'a RawValue>,
    #[serde(borrow)]
    seq: Option<&'a RawValue>,
    #[serde(borrow)]
    inputs: Option<&'a RawValue>,
}

/// `null` too is a value.
fn there<'a, D: serde::Deserializer<'a>>(d: D) -> Result<Option<&'a RawValue>, D::Error> {
    serde::Deserialize::deserialize(d).map(Some)
}

/// `records`, grouped by tick: a tick's list is what step tick -> tick + 1
/// applies, in applyInputRecords' order (peer id, then seq).
///
/// Each input is read by itself: what is no value to serde (a number past every f64, half a surrogate pair)
/// falls alone.
pub fn load(records: &[&RawValue], data: &mut Data) -> Result<ByTick, String> {
    let mut rows: Vec<(u64, Vec<u16>, f64, Record, Option<String>)> = Vec::new();
    for r in records {
        let r: Raw = serde_json::from_str(r.get()).map_err(|e| format!("records: {}", e))?;
        let tick: u64 = r.tick.and_then(|t| serde_json::from_str(t.get()).ok()).ok_or("records: a record without a tick")?;
        let what = |s: &str| format!("records, tick {}: {}", tick, s);
        let read = |raw: &RawValue| serde_json::from_str::<Value>(raw.get());
        let mut text = std::hash::DefaultHasher::new();
        r.inputs.map(RawValue::get).hash(&mut text);
        let inputs: Vec<&RawValue> = r.inputs.and_then(|i| serde_json::from_str(i.get()).ok()).ok_or_else(|| what("no inputs"))?;
        // (What such an input is, all the same.)
        let (inputs, unread): (Vec<Value>, Vec<Option<String>>) = inputs.into_iter().map(|raw| match read(raw) {
            Ok(v) => (v, None),
            // (Not where in the text: every peer has its own.)
            Err(_) => (crate::intake::readable(raw.get()), Some("half a surrogate pair, or a number past every f64".to_string())),
        }).unzip();
        let peer = r.peer_id.map(|p| read(p).unwrap_or_else(|_| crate::intake::readable(p.get())));
        let (peer, from) = match &peer {
            None => ("", From::Local),
            // (Not `undefined`, to TS: a peer that nobody is.)
            Some(Value::Null) => ("", From::Stranger),
            Some(p) => {
                let peer = p.as_str().ok_or_else(|| what("peerId"))?;
                // (Whether anything here is theirs is seen when the record is applied.)
                (peer, if peer == SERVER { From::Server } else { From::Peer(data.peer(peer)) })
            }
        };
        let seq = r.seq.and_then(|s| read(s).ok()?.as_f64());
        let mut record = Record { from, peer: peer.to_string(), seq: seq.filter(|s| s.fract() == 0.0 && s.abs() < 2f64.powi(53)).map(|s| s as i64),
            inputs: Vec::new(), text: text.finish() };
        let mut stuck = None;
        if let Err(why) = crate::intake::check_record(&inputs) {
            if inputs.iter().any(|v| v["kind"].as_str().is_some_and(|k| from.sets(k))) {
                stuck = Some(format!("tick {}: {}", tick, why));
            }
            let brings = inputs.iter().filter_map(|v| unread_ship(v, &why, data)).collect();
            record.inputs.push(Held { at: 0, kind: "record", input: Err(Refusal { uuid: None, why, brings }) });
        } else {
            record.inputs.reserve_exact(inputs.len());
            for (at, (v, unread)) in inputs.iter().zip(unread).enumerate() {
                let kind = KINDS.iter().find(|k| v["kind"] == **k).copied().unwrap_or("unknown");
                let before = data.interned();
                let fit = unread.map_or(Ok(()), Err).and_then(|_| crate::intake::check(v));
                let brings = fit.as_ref().err().and_then(|why| unread_ship(v, why, data));
                let mut input = fit.and_then(|_| parse(v, data));
                if from == From::Local && matches!(&input, Ok(i) if i.is_ships()) {
                    // The local player's ship: an entity with PlayerShipSelector.
                    input = Err("unsupported: a record without peerId for the local player's ship".into());
                }
                // (Asked only of who can set them: TS drops a peer's, whatever they are.)
                if let Some(Input::RoomRules(rules)) = input.as_ref().ok().filter(|_| from.sets(kind)) {
                    input = crate::rules::check(rules, data).map(|()| Input::RoomRules(*rules)).map_err(Into::into);
                }
                let input = input.or_else(|why| {
                    if brings.is_none() {
                        data.forget_after(&before);
                    }
                    // (A room's own setting is never dropped: the others follow it.)
                    if from.sets(kind) {
                        stuck.get_or_insert_with(|| format!("tick {}: {}", tick, why));
                    }
                    Err(Refusal { uuid: v["uuid"].as_str().map(|s| s.to_string()), why, brings: brings.into_iter().collect() })
                });
                record.inputs.push(Held { at: at as u16, kind, input });
            }
        }
        rows.push((tick, peer.encode_utf16().collect(), seq.unwrap_or(-1.0), record, stuck));
    }
    rows.sort_by(|a, b| a.0.cmp(&b.0).then_with(|| a.1.cmp(&b.1)).then_with(|| a.2.partial_cmp(&b.2).expect("JSON has no NaN"))); // (-0 is 0)
    let mut by_tick = ByTick::new();
    for (tick, _, _, r, stuck) in rows {
        if by_tick.last().is_none_or(|t| t.tick != tick) {
            by_tick.push(Tick { tick, records: Vec::new(), stuck: None });
        }
        let t = by_tick.last_mut().expect("just pushed");
        t.records.push(r);
        t.stuck = t.stuck.take().or(stuck);
    }
    data.index_uuid_order_if_none(); // missions-track hook: a mission's `live` may name one
    Ok(by_tick)
}

/// The ship of `v`, an input that is refused for `why` before it is read, if it is one that TS would bring in.
fn unread_ship(v: &Value, why: &str, data: &mut Data) -> Option<Arc<Arrival>> {
    let uuid = v["uuid"].as_str().filter(|_| v["kind"] == "addEntity" && data.stage.has_player())?;
    Some(Arrival::unread(uuid, &v["entity"], why, data)).filter(|a| !a.is_undecoded()).map(Arc::new)
}

/// `DEFAULT_SERVER_PEERS`.
const SERVER: &str = "server";

/// The `state` of a control event.
pub(super) fn key_state(v: &Value) -> Result<KeyState, String> {
    Ok(match v {
        Value::Bool(false) => KeyState::Up,
        Value::Bool(true) => KeyState::Down,
        Value::String(s) if s == "start" => KeyState::Start,
        Value::String(s) if s == "repeat" => KeyState::Down,
        other => return Err(format!("control event state {}", other)),
    })
}

/// An input as TS's wire codec hands it on (`SimulationInputType`): every record has been through that, the peer's own as well
/// (`SimulationBridgeHost.schedule`), so one of another type is none that TS has ever applied. Here it is refused and falls,
/// never read as something else. (`null` is what JSON may write for a field that is not there.)
fn parse(v: &Value, data: &mut Data) -> Result<Input, String> {
    let kind = v["kind"].as_str().ok_or("an input without a kind")?;
    match kind {
        "control" => {
            let events = v["events"].as_array().ok_or("control without events")?;
            events.iter().map(|e| {
                let name = e["action"].as_str().ok_or("a control event without an action")?;
                let bit = ACTIONS.iter().position(|a| *a == name)
                    .ok_or_else(|| format!("unknown control action {:?}", name))?;
                let handled = key::HANDLED | if data.stage.has_player_escorts() { key::ORDERS } else { 0 }; // player-escorts-track hook
                if handled & (1 << bit) == 0 {
                    return Err(format!("unsupported in the {} stage: control action {:?}", data.stage.name(), name));
                }
                let state = key_state(&e["state"])?;
                Ok((1u128 << bit, state))
            }).collect::<Result<Vec<_>, String>>().map(Input::Control)
        }
        "analogControl" => {
            // Null, or not a finite number (which JSON cannot say): null.
            let number = |k: &str| match nullable(v, k, kind)? {
                Value::Null => Ok(None),
                x => x.as_f64().map(Some).ok_or_else(|| format!("analogControl.{}", k)),
            };
            let (heading, throttle) = (number("heading")?.filter(|x| x.is_finite()), number("throttle")?.filter(|x| x.is_finite()));
            let throttle = throttle
                .map(|t| m::js_max(-1.0, m::js_min(1.0, t)));
            Ok(Input::AnalogControl(Analog { heading, throttle }))
        }
        "setTarget" => match nullable(v, "target", kind)? {
            Value::Null => Ok(Input::SetTarget(None)),
            // (A uuid nobody ever has is a target that is not there. missions-track hook)
            Value::String(s) => Ok(Input::SetTarget(Some(data.input_uuid(s)))),
            other => Err(format!("setTarget: {}", other).into()),
        },
        "setPlanetTarget" | "autopilot" => {
            let target = match nullable(v, "target", kind)? {
                Value::Null => None,
                Value::String(s) => Some(data.input_uuid(s)),
                other => return Err(format!("{}: {}", kind, other).into()),
            };
            Ok(if kind == "autopilot" { Input::Autopilot(target) } else { Input::SetPlanetTarget(target) })
        }
        "setJumpRoute" => nav::parse_route(&v["route"], data).map(Input::SetJumpRoute),
        "jettisonCargo" => Ok(Input::JettisonCargo),
        "hail" => super::hail::parse_action(v, data).map(Input::Hail),
        "captureShip" => {
            let c = v["capture"].as_object().ok_or("captureShip.capture")?;
            let escort = match c.get("escort") {
                None | Some(Value::Null) => false,
                Some(e) => e.as_bool().ok_or("captureShip.escort")?,
            };
            if !escort && !data.stage.has_missions() {
                return Err(format!("unsupported in the {} stage: captureShip without `escort` (missions stage only)", data.stage.name()).into());
            }
            if !data.stage.has_player_escorts() {
                return Err(format!("unsupported in the {} stage: captureShip (its escort: the player_escorts stage)",
                    data.stage.name()).into());
            }
            let effects = match c.keys().find(|k| !["name", "escort"].contains(&k.as_str())) { // missions-track hook
                None => None,
                Some(k) if !data.stage.has_missions() =>
                    return Err(format!("unsupported in the {} stage: captureShip with {} (missions stage only)", data.stage.name(), k).into()),
                Some(_) => Some(Box::new(crate::systems::missions::input::parse_effects(&v["capture"], kind, &["name", "escort"], data)?)),
            };
            Ok(if escort { Input::CaptureAsEscort(effects) } else {
                Input::CaptureAsShip(own_fleet::captured_ship_name(c.get("name").and_then(|n| n.as_str()).ok_or("captureShip.name")?, data), effects)
            })
        }
        "escortAction" if data.stage.has_player_escorts() => crate::systems::player_escorts::action::parse_action(&v["action"], data)
            .map(|(a, escort)| Input::EscortAction(a, escort)),
        "refundFighter" if data.stage.has_player_escorts() => {
            let r = &v["refund"];
            let bay = r["bayWeaponId"].as_str().ok_or("refundFighter.bayWeaponId")?;
            let bay = data.id(data.weapon_index(bay), bay);
            Ok(Input::RefundFighter(data.input_uuid(r["carrier"].as_str().ok_or("refundFighter.carrier")?), bay))
        }
        "setTurretAim" => v["accurate"].as_bool().map(Input::SetTurretAim).ok_or("setTurretAim.accurate".into()),
        k if crate::systems::missions::input::KINDS.contains(&k) => // missions-track hook
            crate::systems::missions::input::parse(k, v, data).map(|x| Input::Mission(Box::new(x))),
        "addEntity" if data.stage.has_player() => {
            let a = Arrival::read(v["uuid"].as_str().ok_or("addEntity.uuid")?, &v["entity"], By::AddEntity, data);
            if a.is_undecoded() { Err(UNDECODED.into()) } else { Ok(Input::AddEntity(a.into())) }
        }
        "removeEntity" => {
            // (One who is not here: he may come yet, by a record further on in the log.)
            let uuid = data.input_uuid(v["uuid"].as_str().ok_or("removeEntity.uuid")?);
            super::world_input::not_of_the_system(data, uuid, "removeEntity")?;
            Ok(Input::RemoveEntity(uuid))
        }
        "removePeer" => {
            let peer = v["peerId"].as_str().ok_or("removePeer.peerId")?;
            Ok(Input::RemovePeer(data.peer(peer)))
        }
        "roomSeed" => {
            let seed = v["seed"].as_f64().filter(|s| *s >= 0.0 && s.fract() == 0.0).ok_or("roomSeed.seed")?;
            Ok(Input::RoomSeed(m::to_int32(seed) as u32)) // new Random(seed): seed >>> 0
        }
        "roomRules" => {
            Ok(Input::RoomRules(crate::systems::travel::RoomRules::parse(&v["rules"])?))
        }
        "roomSpeed" => v["speed"].as_f64().filter(|s| [1.0, 2.0].contains(s)).map(Input::RoomSpeed)
            .ok_or("roomSpeed.speed".into()),
        k if KINDS.contains(&k) => Err(format!("unsupported in the {} stage: input kind {:?}", data.stage.name(), k).into()),
        k => Err(format!("unknown input kind {:?}", k).into()),
    }
}

/// The engine's own reason not to take `input`: it brings a ship that mounts what is not
/// ported (scene::check_weapons), an entrant or a ship of a mission.
/// (Not one that TS leaves out: of the accepted those `barred`, of the others one who is there already.)
fn refusal(w: &World, data: &Data, input: &Input, barred: &[(usize, String)]) -> Option<Refusal> {
    let of = |uuid: Uuid, why: &str| Refusal { uuid: Some(data.format_uuid(uuid)), why: why.to_string(), brings: Vec::new() };
    let (accepted, started): (&[Arc<Arrival>], &[Arc<Arrival>]) = match input {
        Input::AddEntity(a) => return a.refused.as_ref().map(|why| of(a.uuid, why)),
        Input::Mission(m) => (m.accepted_ships(), m.effects().ships()),
        Input::CaptureAsEscort(Some(e)) | Input::CaptureAsShip(_, Some(e)) => (&[], e.ships()),
        _ => return None,
    };
    accepted.iter().enumerate().filter(|s| barred.iter().all(|b| b.0 != s.0)).map(|s| s.1)
        .chain(started.iter().filter(|s| w.index_of(s.uuid).is_none()))
        .find_map(|s| Some(of(s.uuid, s.refused.as_ref()?)))
}

/// The ships of `input` that TS cannot decode: it leaves them out. (One who is there already it does not look at.)
fn undecoded(w: &World, input: &Input) -> Vec<Uuid> {
    let (accepted, started): (&[Arc<Arrival>], &[Arc<Arrival>]) = match input {
        Input::Mission(m) => (m.accepted_ships(), m.effects().ships()),
        Input::CaptureAsEscort(Some(e)) | Input::CaptureAsShip(_, Some(e)) => (&[], e.ships()),
        _ => (&[], &[]),
    };
    accepted.iter().chain(started.iter().filter(|s| w.index_of(s.uuid).is_none()))
        .filter(|s| s.is_undecoded()).map(|s| s.uuid).collect()
}

/// `applyInputRecords(world, records)`: tick `tick`'s, before its step. Each input is
/// applied whole or, for a reason that every peer finds, not at all: those are returned.
///
/// What a record does with its pilot's ship after it has brought that ship falls
/// with it (`because_of`). What it did before was meant for the ship that was there.
/// Where TS itself refuses the ship, nothing falls, as in TS.
pub(crate) fn apply_records(w: &mut World, data: &Data, tick: u64, records: &[Record], mut seen: impl FnMut(&World, Seen)) -> Vec<Dropped> {
    // (Left by another room's inputs, or by this one's before it went back.)
    crate::systems::npc::forget_hit_facts();
    let mut dropped = Vec::new();
    for r in records {
        // The refused ship of the record's pilot.
        let mut refused: Option<String> = None;
        let verdict = r.has_ships().then(|| turned_away::judge(w, data, r));
        let mut went = turned_away::Went::default();
        for (at, h) in r.inputs.iter().enumerate() {
            let without = verdict.as_ref().map(|v| v.without(w, at));
            let done = apply_one(w, data, tick, r, h, without, &mut refused, &mut went, &mut dropped);
            seen(w, Seen { tick, peer: &r.peer, seq: r.seq, input: h.at, kind: h.kind, done });
        }
        if verdict.is_some() {
            turned_away::remember(w, r.from.peer(), went);
        }
    }
    dropped
}

/// (A check.) `apply_records`, record by record: after each the room keeps in mind whom it should (`turned_away::Kept`).
pub(crate) fn apply_checked(w: &mut World, data: &Data, tick: u64, records: &[Record], kept: &mut turned_away::Kept) -> Result<Vec<Dropped>, String> {
    let mut all = Vec::new();
    for r in records {
        let brought = |h: &Held| -> Vec<Arc<Arrival>> {
            match &h.input { Ok(Input::AddEntity(a)) => vec![a.clone()], Ok(_) => Vec::new(), Err(r) => r.brings.clone() }
        };
        // (Whom TS does not let in, by the room as it is then, is no matter.)
        let let_in = |w: &World, k: usize| -> Vec<Arc<Arrival>> {
            r.inputs.get(k).into_iter().flat_map(brought).filter(|a| world_input::insert_refusal(w, data, r.from, a).is_none()).collect()
        };
        let mut b = turned_away::Became { brought_any: r.inputs.iter().any(|h| !brought(h).is_empty()), ..Default::default() };
        let (mut ships, mut done) = (vec![let_in(w, 0)], Vec::new());
        let dropped = apply_records(w, data, tick, std::slice::from_ref(r), |w, s| {
            done.push(s.done);
            ships.push(let_in(w, done.len()));
        });
        for ((h, ships), done) in r.inputs.iter().zip(ships).zip(done) {
            match done {
                Done::Dropped => b.away.extend(ships.iter().map(|a| a.uuid)),
                _ => b.pilot |= ships.iter().any(|a| a.is_pilots()),
            }
            if let (Ok(Input::RemovePeer(p)), From::Server) = (&h.input, r.from) {
                b.gone = Some(*p);
            }
        }
        kept.record(w, data, r.from.peer(), b).map_err(|why| format!("tick {tick}: {why}"))?;
        all.extend(dropped);
    }
    Ok(all)
}

/// What became of an input, told for each one that there is (ts_harness/replay_rooms.mjs holds it against TS).
#[derive(Clone, Copy, Debug, PartialEq, serde::Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Done {
    Applied,
    /// Not taken: it is in the list of the dropped.
    Dropped,
    /// It acts on its sender's ship, who has none.
    Nobody,
}

#[derive(Clone, Copy, Debug, serde::Serialize)]
pub struct Seen<'a> {
    pub tick: u64,
    pub peer: &'a str,
    pub seq: Option<i64>,
    pub input: u16,
    pub kind: &'static str,
    pub done: Done,
}

/// The keys that the ship of `peer` holds, those that wait for the step's end (`HeldKeys`), and its stick, for `Seen`'s
/// reader: neither trace nor digest has them. Null: it has no ship.
pub fn keys_of(w: &World, data: &Data, peer: &str) -> Value {
    let Some(i) = data.player.peers.find(peer).and_then(|p| find_controlled(w, p)) else { return Value::Null };
    let p = w.group::<PlayerState>(&w.entities[i].c).expect("a player");
    let of = |k: &super::Controls, mask: u128| ACTIONS.iter().enumerate().filter(|(b, _)| mask & 1 << b != 0)
        .map(|(b, a)| (a.to_string(), if k.started(1 << b) { "start" } else if k.down(1 << b) { "down" } else { "up" }.into()))
        .collect::<serde_json::Map<String, Value>>();
    let held = w.control_ticks.iter().find(|t| t.uuid == w.entities[i].uuid).map(|t| of(&t.held.keys, t.held.mask)).unwrap_or_default();
    serde_json::json!({ "keys": p.controls.map(|k| of(&k, k.down)).unwrap_or_default(), "held": held, "stick": p.analog.map(|a| [a.heading, a.throttle]) })
}

fn apply_one(w: &mut World, data: &Data, tick: u64, r: &Record, h: &Held, without: Option<Option<Uuid>>, refused: &mut Option<String>, went: &mut turned_away::Went, dropped: &mut Vec<Dropped>) -> Done {
    let mut drop = |h: &Held, kind, uuid, because_of, why, alone| dropped.push(Dropped { tick, peer: r.peer.clone(), seq: r.seq,
        input: h.at, kind, uuid, because_of, why, alone });
    let input = match &h.input {
        Ok(input) => input,
        Err(Refusal { uuid, why, brings }) => {
            let let_in = || brings.iter().filter(|a| world_input::insert_refusal(w, data, r.from, a).is_none());
            let own = let_in().any(|a| a.is_pilots());
            went.away.extend(let_in().map(|a| a.uuid));
            let because_of = if own || brings.is_empty() { None } else { refused.clone() };
            if own {
                *refused = uuid.clone().or(Some(String::new()));
            }
            // (A ship that TS does not let in either: nobody misses it. Of a record that is dropped whole TS applies the rest.)
            // (Nor an entity that does not decode. And `mayActOn`: a part of the system is nobody's, so TS itself lets no peer take it away.)
            let of_ts = match h.kind {
                "addEntity" => why == UNDECODED,
                "removeEntity" => why.ends_with(world_input::PART_OF_THE_SYSTEM) && !world_input::may_act_on_all(r.from),
                _ => false,
            };
            let alone = !of_ts && (h.kind == "record" || world_input::may_act_on_all(r.from) || brings.is_empty() || let_in().next().is_some());
            drop(h, h.kind, uuid.clone(), because_of, why.clone(), alone);
            return Done::Dropped;
        }
    };
    // TS's own rule comes first: whom it does not let in it drops alone.
    if let Input::AddEntity(a) = input {
        if let Some(why) = world_input::insert_refusal(w, data, r.from, a) {
            // (Of the host's it is no rule of TS's: a part of the system stays here alone.)
            drop(h, h.kind, Some(data.format_uuid(a.uuid)), None, why, world_input::may_act_on_all(r.from));
            return Done::Dropped;
        }
        if a.is_pilots() {
            *refused = None;
        }
    }
    // (`authorizeMissionShips`: before anything of the acceptance.)
    let accepted = if let Input::Mission(m) = input { m.accepted_ships() } else { &[] };
    let barred: Vec<(usize, String)> = accepted.iter().enumerate()
        // (Not one that does not decode: that is left to the acceptance.)
        .filter(|s| !s.1.is_undecoded())
        .filter_map(|(k, s)| Some((k, world_input::insert_refusal(w, data, r.from, s)?))).collect();
    if let Some(Refusal { uuid, why, .. }) = refusal(w, data, input, &barred) {
        let mut because_of = None;
        if let Input::AddEntity(a) = input {
            // (One that is nobody's own is an escort.)
            if a.is_pilots() { *refused = uuid.clone(); } else { because_of = refused.clone(); }
            went.away.push(a.uuid);
        }
        let alone = !matches!(input, Input::AddEntity(a) if a.is_undecoded());
        drop(h, h.kind, uuid, because_of, why, alone);
        return Done::Dropped;
    }
    if let (true, Some(ship)) = (input.is_ships(), &*refused) {
        drop(h, h.kind, None, Some(ship.clone()), format!("its pilot's ship {} is refused", ship), true);
        return Done::Dropped;
    }
    let gone = match input {
        Input::AddEntity(a) => without.flatten().map(|u| (Some(a.uuid), u)),
        // (`without`: what `turned_away::judge` says of a record that brings ships.)
        Input::RefundFighter(carrier, _) => without.unwrap_or_else(|| turned_away::is_away(w, r.from.peer(), *carrier).then_some(*carrier))
            .map(|u| (None, u)),
        _ => None,
    };
    if let Some((ship, away)) = gone {
        went.away.extend(ship);
        let away = data.format_uuid(away);
        let why = format!("{} it is for is turned away", away);
        drop(h, h.kind, ship.map(|s| data.format_uuid(s)), Some(away), why, true);
        return Done::Dropped;
    }
    let (barred, whys): (Vec<usize>, Vec<String>) = barred.into_iter().unzip();
    for (k, why) in barred.iter().zip(whys) {
        drop(h, "missionShip", Some(data.format_uuid(accepted[*k].uuid)), None, why, false);
    }
    for ship in undecoded(w, input) {
        drop(h, "missionShip", Some(data.format_uuid(ship)), None, "its entity does not decode".into(), false);
    }
    match input {
        Input::AddEntity(a) => {
            went.anew |= a.is_pilots();
            world_input::apply_add(w, data, a);
        }
        Input::RemoveEntity(u) => world_input::apply_remove(w, data, r.from, *u),
        Input::RemovePeer(p) => world_input::apply_remove_peer(w, data, r.from, *p),
        Input::RoomSeed(s) => world_input::apply_room_seed(w, data, r.from, *s),
        Input::RoomRules(rules) => world_input::apply_room_rules(w, data, r.from, *rules),
        Input::RoomSpeed(s) => world_input::apply_room_speed(w, data, r.from, *s),
        _ => {}
    }
    let otherwise = if input.is_ships() { Done::Nobody } else { Done::Applied };
    let From::Peer(peer) = r.from else { return otherwise };
    // Looked up per input, as the TS does. (None: the ship is gone.)
    let Some(i) = find_controlled(w, peer).filter(|_| input.is_ships()) else { return otherwise };
    match input {
        Input::Control(events) => apply_control_events(w, i, events),
        Input::AnalogControl(a) => {
            let p = w.group_mut::<PlayerState>(i).expect("a player");
            p.analog = Some(*a);
            p.autopilot = None;
            p.controls.get_or_insert_default();
        }
        Input::SetTarget(t) => apply_set_target(w, data, i, *t),
        Input::SetPlanetTarget(t) => nav::apply_set_planet_target(w, i, *t),
        Input::Autopilot(t) => nav::apply_autopilot(w, i, *t),
        Input::SetJumpRoute(r) => nav::apply_set_jump_route(w, i, r),
        Input::JettisonCargo => super::cargo::jettison(w, data, i),
        Input::CaptureAsEscort(e) => own_fleet::capture_as_escort(w, data, i, e.as_deref()),
        Input::CaptureAsShip(name, e) => own_fleet::capture_as_ship(w, data, i, *name, e.as_deref()),
        Input::Hail(a) => super::hail::apply_hail(w, data, i, a),
        Input::EscortAction(a, escort) => crate::systems::player_escorts::action::apply(w, data, i, *a, *escort),
        Input::RefundFighter(carrier, bay) => crate::systems::player_escorts::action::refund(w, data, i, *carrier, *bay),
        Input::SetTurretAim(accurate) =>
            w.group_mut::<PlayerState>(i).expect("a player").turret_aim = Some(*accurate),
        Input::Mission(x) => crate::systems::missions::input::apply(w, data, i, x, &barred), // missions-track hook
        _ => unreachable!("not a ship's"),
    }
    Done::Applied
}

/// ship_control.ts `applyControlEvents`: presses and releases land at once,
/// but from the first action touched twice in a tick on they are held back
/// to the step's end (`HeldKeys`), so a tap is seen pressed.
fn apply_control_events(w: &mut World, i: usize, events: &[(u128, KeyState)]) {
    let uuid = w.entities[i].uuid;
    let p = w.group_mut::<PlayerState>(i).expect("a player");
    if events.iter().any(|e| e.0 & key::CANCELS_AUTOPILOT != 0) {
        p.autopilot = None;
    }
    let controls = p.controls.get_or_insert_default();
    let mut state = *controls;
    let t = match w.control_ticks.iter().position(|t| t.uuid == uuid) {
        Some(t) => t,
        None => {
            state.decay();
            // Its ShipControlEvent and ControlTickEvent: `player::step`.
            w.events.push(Event::InputControl { target: uuid });
            w.control_ticks.push(ControlTick { uuid, pressed: 0, held: HeldKeys::default() });
            w.control_ticks.len() - 1
        }
    };
    let tick = &mut w.control_ticks[t];
    for &(k, s) in events {
        if tick.held.mask != 0 || tick.pressed & k != 0 {
            tick.held.mask |= k;
            tick.held.keys.set(k, s);
            continue;
        }
        state.set(k, s);
        if s != KeyState::Up {
            tick.pressed |= k;
        }
    }
    *w.group_mut::<PlayerState>(i).expect("a player").controls.as_mut().unwrap() = state;
}

/// target_plugin.ts `applySetTarget`.
fn apply_set_target(w: &mut World, data: &Data, i: usize, target: Option<Uuid>) {
    let me = &w.entities[i];
    if me.c.target.is_none() {
        return;
    }
    if let Some(t) = target {
        let Some(e) = w.get(t) else { return };
        let Some(ship) = e.c.ship.filter(|_| t != me.uuid && e.c.exploding.is_none()) else { return };
        if crate::systems::missions::in_hyperspace(w, &e.c) || data.ship_ai[ship as usize].untargetable // missions-track hook
            || !cloak::is_targetable(cloak::cloak_of(w, t),
                w.group::<ShipStatus>(&me.c).and_then(|s| s.cloak_scanner).map(|s| s.targets_cloaked)) {
            return;
        }
    }
    w.entities[i].c.target = Some(target);
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::components::{Components, Kind};
    use crate::systems::npc::hit_facts_known;
    use crate::world::Time;

    /// What another room of the thread, or this one before a restore, gathered
    /// about its ships is not what this one's inputs go by.
    #[test]
    fn inputs_forget_the_hit_facts_of_before() {
        hit_facts_known(Some(true));
        apply_records(&mut world(), &Data::default(), 0, &[], |_, _| {});
        assert!(!hit_facts_known(None));
    }

    fn world() -> World {
        let time = Time { time: 0.0, delta_s: 0.0, delta_ms: 0.0, frame: 0.0 };
        let mut w = World::new(time, 16.0, detmath::Random::new(1), 0, 0);
        let i = w.insert(Uuid::Genesis(0), Components::new(Kind::Ship));
        w.group_or_insert::<PlayerState>(i).peer = Some(crate::reused::PeerNo(0));
        w
    }

    /// ship_control_test.ts: a tap within one tick is seen pressed for it,
    /// and released behind it.
    #[test]
    fn a_tap_is_held_to_the_end_of_the_step() {
        let mut w = world();
        let k = key::FIRE_PRIMARY;
        apply_control_events(&mut w, 0, &[(k, KeyState::Start), (k, KeyState::Up), (key::REVERSE, KeyState::Start)]);
        let c = w.group::<PlayerState>(&w.entities[0].c).unwrap().controls.unwrap();
        assert!(c.down(k) && c.started(k) && !c.down(key::REVERSE));
        let held = w.control_ticks[0].held;
        assert_eq!(held.mask, k | key::REVERSE);
        super::super::control::apply_held_control_events(&mut w, Uuid::Genesis(0), &held);
        let c = w.group::<PlayerState>(&w.entities[0].c).unwrap().controls.unwrap();
        assert!(!c.down(k) && c.started(key::REVERSE));
    }
}
