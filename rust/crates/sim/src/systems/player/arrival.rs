//! A ship that an input brings: a pilot's own, one of his fleet (`addEntity`), or a mission's (`acceptMission`, a control
//! string). It is read from the record itself: decoded as TypeScript decodes it (crate::wire), loaded as a genesis ship is, and
//! what TS derives of a hull and its outfits is derived (crate::systems::derive), at once, for it hangs on nothing in the room.
//! What the Provide systems add is its first step's, in the room.
//!
//! One that does not load is refused, and its input dropped as its tick comes: the record and the game data say so, which every
//! peer has. It belongs to its input and goes with it; reading the same record again makes the same.

use crate::components::{Kind, ShipParts};
use crate::data::Data;
use crate::groups::ShipStatus;
use crate::spill::List;
use crate::systems::{ai2, derive, npc, ship, travel};
use crate::world::{Time, Uuid, World};
use crate::{fault, intake, known, limits, scene, wire};
use detmath::Random;
use serde_json::{json, Value};

/// With neither `ship` nor `refused`, TS cannot decode it.
pub struct Arrival {
    pub uuid: Uuid,
    /// The peers it says are its controller and its owner (ControlledBy, MultiplayerData).
    pub says: [Option<String>; 2],
    /// CarriedClock: Some(leftAt), of a ship that `addEntity` brings. (A mission's keeps it: `MissionState::clock`.)
    pub clock: Option<Option<f64>>,
    /// As it is inserted: a world of this ship.
    pub ship: Option<World>,
    /// Why it may not come in.
    pub refused: Option<String>,
}

/// (Of one text, which `Record` compares.)
impl PartialEq for Arrival {
    fn eq(&self, o: &Arrival) -> bool {
        (self.uuid, &self.says, &self.refused, self.ship.is_some()) == (o.uuid, &o.says, &o.refused, o.ship.is_some())
    }
}

/// Its uuid; and all that it names, if somebody asks what is in use.
impl std::fmt::Debug for Arrival {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{:?}", self.uuid)?;
        match &self.ship {
            Some(w) if crate::reused::marking() => write!(f, "{:?}{:?}", crate::state::State(w), w.outbox),
            _ => Ok(()),
        }
    }
}

/// What brings it.
#[derive(Clone, Copy, PartialEq)]
pub enum By { AddEntity, Mission }

impl Arrival {
    /// Reads `entity`, as a record sends it for `uuid`. (`intake::check` has passed it.)
    pub fn read(uuid: &str, entity: &Value, by: By, data: &mut Data) -> Arrival {
        Arrival::with(uuid, entity, by, data, |name, comps, data| {
            let who = format!("{} {}", if by == By::Mission { "mission ship" } else { "addEntity of" }, uuid);
            if by == By::Mission && (comps.get("MissionShipComponent").is_none() || super::is_player_genesis(&comps)
                || comps.get("MovementPhysics").is_some() || comps.get("Missions").is_some()) {
                return Err(format!("unsupported in the missions stage: {} is no fresh mission ship", who));
            }
            let w = load(uuid, name, comps, &who, data)?;
            check(&w, data)?;
            Ok(w)
        })
    }

    /// One that is refused unread, because of `why`.
    pub fn unread(uuid: &str, entity: &Value, why: &str, data: &mut Data) -> Arrival {
        Arrival::with(uuid, entity, By::AddEntity, data, |_, _, _| Err(why.to_string()))
    }

    fn with(uuid: &str, entity: &Value, by: By, data: &mut Data, load: impl FnOnce(Value, Value, &mut Data) -> Result<World, String>) -> Arrival {
        let Some(e) = wire::decode(entity, data) else {
            return Arrival { uuid: data.input_uuid(uuid), says: [None, None], clock: None, ship: None, refused: None };
        };
        let mut c = e.components;
        let clock = if by == By::AddEntity { c.remove("CarriedClock") } else { None };
        let clock = clock.map(|c| c["leftAt"].as_f64());
        let says = [("ControlledBy", "peerId"), ("MultiplayerData", "owner")]
            .map(|(k, f)| c.get(k).and_then(|v| v[f].as_str()).map(str::to_string));
        let before = data.interned();
        let ship = load(e.name.into(), c.into(), data);
        if ship.is_err() {
            data.forget_after(&before);
        }
        data.strangers.clear();
        let (ship, refused) = match ship {
            Ok(w) => (Some(w), None),
            Err(why) => (None, Some(why)),
        };
        Arrival { uuid: data.input_uuid(uuid), says, clock, ship, refused }
    }

    /// Whether it is a pilot's own ship.
    pub fn is_pilots(&self) -> bool {
        self.says[0].is_some()
    }

    pub fn is_undecoded(&self) -> bool {
        self.ship.is_none() && self.refused.is_none()
    }
}

/// A world of the one ship that `comps` say, which has the entity name `name`: what of the derived half they lack is derived.
pub(crate) fn load(uuid: &str, name: Value, comps: Value, who: &str, data: &mut Data) -> Result<World, String> {
    if comps.get("Ship").is_none() {
        return Err(format!("unsupported in the player stage: {}: no ship", who));
    }
    intake::check_owned(&comps)?;
    scene::check_names_said(uuid, &comps, who)?;
    let id = data.know(uuid);
    scene::know_the_gone(&comps, data);
    fault::begin();
    let mut w = World::new(Time::default(), 1.0, Random::new(0), 0, 0);
    let ent = json!({ "name": name, "components": comps });
    let comps = &ent["components"];
    let read = read(&mut w, id, uuid, &ent, data);
    let lost = fault::take();
    read?;
    if let Some(what) = lost {
        return Err(what);
    }
    known::check_entity(&w, data, id, comps, who)?;
    Ok(w)
}

fn read(w: &mut World, id: Uuid, uuid: &str, ent: &Value, data: &mut Data) -> Result<(), String> {
    scene::load_entity(w, data, id, Kind::Ship, uuid, ent)?;
    derive_rest(w, data, 0);
    let comps = &ent["components"];
    travel::load_genesis_travel_of(comps, uuid, 0, w, data)?;
    super::nav::parse(comps, uuid, data, w, 0)?;
    super::hail::parse(comps, uuid, data, w, 0)?;
    ai2::load_extra(comps, uuid, 0, w, data)
}

/// TS `deriveEntityComponents`, on the ship at `i`: each part that it is without.
pub(crate) fn derive_rest(w: &mut World, data: &Data, i: usize) {
    let hull = w.entities[i].c.ship.expect("a ship");
    let h = w.entities[i].c.parts.unwrap_or_else(|| w.ship_parts.alloc(ShipParts::EMPTY));
    w.entities[i].c.parts = Some(h);
    let (p, spill) = w.ship_parts.split(h);
    if p.outfits.is_none() {
        p.outfits = Some(List::from_slice(&data.ship_stock[hull as usize], &mut spill.counts));
    }
    let d = derive::derive(hull, &p.outfits_in(spill).expect("just there").to_vec(), data);
    if p.weapons_state.is_none() {
        p.weapons_state = Some(List::from_slice(&d.weapons_state, &mut spill.weapons));
    }
    p.ship_physics.get_or_insert(d.ship_physics);
    p.jamming.get_or_insert(d.jamming);
    let s = w.group_or_insert::<ShipStatus>(i);
    s.repair.get_or_insert(d.caps.repair);
    s.cloak.get_or_insert(d.caps.cloak);
    s.cloak_scanner.get_or_insert(d.caps.cloak_scanner);
    s.iff.get_or_insert(d.caps.iff);
}

/// What a genesis ship has to pass, once its providers have run; and that what it mounts is ported.
fn check(w: &World, data: &Data) -> Result<(), String> {
    scene::check_ship_weapons(data, w.parts(&w.entities[0].c).unwrap_or(&ShipParts::EMPTY), w.spill())?;
    let mut whole = w.clone();
    derive::complete(&mut whole, data);
    scene::check_weapons_genesis(&whole, data)?;
    scene::check_combat_genesis(&whole, data)?;
    npc::check_genesis(&whole, data)?;
    crate::systems::bays::check_genesis(&whole, data)?;
    ship::check_genesis(&whole, data)?;
    super::check_genesis(&whole, data)?;
    limits::check_ship(w, data)
}
