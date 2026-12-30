//! What a pilot's own acts at a ship or its hold do to its missions, for the
//! systems of the player track that let it: boarding a mission's ship
//! (encounters/rescue_board.ts), jettisoning the hold (ship/
//! jettison_cargo.ts), landing (npc/contraband_target.ts
//! `endContrabandHostility`). The callers: crate::systems::player::board and
//! `cargo`.

use super::state::*;
use super::{cargo_used, log_mut, log_split, objective_of, set_cargo};
use crate::components::{phys, NpcMode};
use crate::data::Data;
use crate::groups::NpcExtra;
use crate::systems::ai2::{waiting_for_rescue, Boarded};
use crate::systems::reputation::pilot_mut;
use crate::world::{Uuid, World};

/// TS `MissionShipBoard`. `owner`: the entity of the mission's owner;
/// `mission`: its index in the owner's log.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Board {
    /// No mission's say: an ordinary board.
    Plain,
    /// BoardingBlocked 'alreadyBoarded'.
    Refuse,
    /// Quietly a rescue: `spend_silent`.
    Silent { owner: usize, mission: usize },
    /// An auto-abort's: `board_deferred`.
    Deferred { energy_transfer: bool },
    /// The mission's cargo comes aboard: `retrieve_cargo`.
    Retrieve { owner: usize, mission: usize },
}

/// `missionShipBoard` of the ship at `target` by `boarder`.
pub fn mission_ship_board(w: &World, data: &Data, target: usize, boarder: Uuid) -> Board {
    let e = &w.entities[target];
    let Some(ship) = mission_ship(w, &e.c) else { return Board::Plain };
    let Some((owner, mission)) = objective_of(w, data, ship) else { return Board::Plain };
    let log = mission_of(w, &w.entities[owner].c).and_then(|s| s.log.as_ref()).expect("a mission's owner");
    let m = &log.missions[mission];
    let def = &data.missions.defs[m.def];
    let flags = log.live_at(mission, e.uuid, &w.mission.spill).map(|k| log.live.of(&w.mission.spill.live)[k]);
    if ship.owner != boarder || flags.is_some_and(|f| f.boarded) {
        return Board::Refuse;
    }
    if def.auto_abort_on_board == Some(true) {
        let plundered = w.group::<NpcExtra>(&e.c).and_then(|x| x.boarded).is_some_and(|b| b.plundered == Some(true));
        if m.auto_abort_pending == Some(true) || plundered {
            return Board::Refuse;
        }
        return Board::Deferred { energy_transfer: def.auto_abort_fuel.unwrap_or(0.0) > 0.0 };
    }
    if def.pickup_on_board == Some(true) {
        if m.cargo_loaded {
            return Board::Refuse;
        }
        let parts = w.parts(&w.entities[owner].c);
        let hold = parts.and_then(|p| Some((p.cargo_in(w.spill())?, p.ship_physics.as_ref()?)));
        if def.cargo_qty > 0.0
            && hold.is_none_or(|(c, p)| def.cargo_qty > p.num[phys::FREE_CARGO] - cargo_used(c)) {
            return Board::Refuse;
        }
        return Board::Retrieve { owner, mission };
    }
    if m.failed || m.lost == Some(true) {
        return Board::Plain;
    }
    if flags.is_some() { Board::Silent { owner, mission } } else { Board::Refuse }
}

/// `missionShipBoardSpent` of the ship at `target`.
pub fn board_spent(w: &World, data: &Data, target: usize) -> bool {
    let e = &w.entities[target];
    let Some((owner, k)) = mission_ship(w, &e.c).and_then(|s| objective_of(w, data, s)) else { return false };
    let log = mission_of(w, &w.entities[owner].c).and_then(|s| s.log.as_ref()).expect("a mission's owner");
    log.live_at(k, e.uuid, &w.mission.spill).is_some_and(|l| log.live.of(&w.mission.spill.live)[l].boarded)
}

/// `retrieveRescueCargo` (its MissionCargoRetrievedEvent, the mission's
/// cargo type, is the caller's to show).
pub fn retrieve_cargo(w: &mut World, data: &Data, target: usize, owner: usize, mission: usize) {
    let uuid = w.entities[target].uuid;
    let def = &data.missions.defs[log_mut(w, owner).missions[mission].def];
    if def.cargo_qty > 0.0 {
        let parts = w.entities[owner].c.parts.expect("a hold");
        let (p, spill) = w.ship_parts.split(parts);
        set_cargo(p.cargo.as_mut().expect("a hold"), &mut spill.cargo, def.cargo_key, def.cargo_qty);
    }
    let (log, s) = log_split(w, owner);
    log.missions[mission].cargo_loaded = true;
    log.ship_boarded(mission, def.objective.as_ref().expect("a tracked ship"), uuid, s);
    let c = &w.entities[target].c;
    if waiting_for_rescue(c, w.group::<NpcExtra>(c)) {
        w.group_mut::<NpcExtra>(target).expect("a held ship").system_hold = None;
        if let Some(n) = w.entities[target].c.parts.and_then(|h| w.ship_parts.get_mut(h).npc.as_mut()) {
            n.mode = Some(NpcMode::Depart);
        }
    }
}

/// `spendRescueBoard`.
pub fn spend_silent(w: &mut World, target: usize, owner: usize, mission: usize, boarder: Uuid) {
    let uuid = w.entities[target].uuid;
    let (log, s) = log_split(w, owner);
    if let Some(k) = log.live_at(mission, uuid, s) {
        log.live.edit(&mut s.live)[k].boarded = true;
    }
    let x = w.group_or_insert::<NpcExtra>(target);
    if x.boarded.is_none() {
        x.boarded = Some(Boarded { boarder, active: None, plundered: Some(true), taken: Default::default() });
    }
}

/// `boardDeferredRescue`.
pub fn board_deferred(w: &mut World, target: usize, boarder: Uuid) {
    w.group_or_insert::<NpcExtra>(target).boarded = Some(Boarded { boarder, active: None, plundered: Some(true), taken: Default::default() });
}

/// jettison_cargo.ts: the missions of the ship at `i` whose cargo goes
/// overboard with the hold fail. Whether there was one (`applyJettisonCargo`
/// does something for them even with an empty hold): `aboard` asks first,
/// `jettisoned` does it.
pub fn mission_cargo_aboard(w: &World, data: &Data, i: usize) -> bool {
    mission_of(w, &w.entities[i].c).and_then(|s| s.log.as_ref())
        .is_some_and(|l| l.missions().iter().any(|m| cargo_aboard(data, m)))
}
pub fn jettisoned(w: &mut World, data: &Data, i: usize) -> bool {
    let mut any = false;
    let Some(log) = w.group_mut::<MissionState>(i).and_then(|s| s.log.as_mut()) else { return false };
    for m in &mut log.missions[..log.n as usize] {
        if cargo_aboard(data, m) {
            m.cargo_loaded = false;
            m.fail(FailCause::Jettison);
            any = true;
        }
    }
    any
}
/// `missionCargoAboard`.
fn cargo_aboard(data: &Data, m: &Mission) -> bool {
    data.missions.defs[m.def].cargo_type >= 0.0 && m.cargo_loaded && m.lost != Some(true)
}

/// contraband_target.ts `endContrabandHostility`: the pilot at `i` has
/// landed.
pub fn end_contraband_hostility(w: &mut World, i: usize) {
    let uuid = w.entities[i].uuid;
    if w.pilots.iter().any(|p| p.uuid == uuid && p.scanned.is_some()) {
        pilot_mut(w, i).scanned.as_mut().unwrap().hostile = None;
        crate::systems::npc::forget_hit_facts();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::components::{Cargo, Components, Kind, ShipParts, ShipPhysics};
    use crate::systems::ai2::HoldReason;
    use crate::world::Time;

    const OWNER: Uuid = Uuid::Genesis(0);
    const SHIP: Uuid = Uuid::Genesis(1);

    /// An owner with room for 10 tons and one mission `def`, and its ship.
    fn scene(def: MissionDef) -> (World, Data) {
        let time = Time { time: 0.0, delta_s: 0.0, delta_ms: 0.0, frame: 0.0 };
        let mut w = World::new(time, 16.0, detmath::Random::new(1), 0, 0);
        let mut data = Data::default();
        data.missions.defs.add(MissionDef { objective: Some(ObjectiveDef { goal: GOAL_RESCUE, total: 1.0,
            ..Default::default() }), ..def });
        let mut physics = ShipPhysics { num: [0.0; crate::components::PHYS_NUM_KEYS.len()],
            flag: [false; crate::components::PHYS_FLAG_KEYS.len()] };
        physics.num[phys::FREE_CARGO] = 10.0;
        let i = w.insert_with_parts(OWNER, Components::new(Kind::Ship), ShipParts { cargo: Some(Cargo::EMPTY),
            ship_physics: Some(physics), ..ShipParts::EMPTY });
        let (g, s) = w.group_or_insert_split::<MissionState>(i);
        let log = g.log.insert(MissionLog::EMPTY);
        log.push(Mission { def: crate::reused::DefNo(0), ..MissionLog::BLANK });
        log.register_ship(0, SHIP, s);
        let i = w.insert(SHIP, Components::new(Kind::Ship));
        w.group_or_insert::<MissionState>(i).ship = Some(MissionShip { mission: crate::reused::MissionText(0), owner: OWNER, name: None,
            subtitle: None, aux: false, untethered: false, owner_disconnected: false, attacks_owner: false });
        w.group_or_insert::<NpcExtra>(i).system_hold = Some(HoldReason::Rescue);
        (w, data)
    }
    fn mission(w: &World) -> Mission {
        mission_of(w, &w.entities[0].c).unwrap().log.as_ref().unwrap().missions[0]
    }

    /// rescue_board_test.ts: quietly, once, and only by the owner.
    #[test]
    fn a_silent_rescue_is_spent_once() {
        let (mut w, d) = scene(MissionDef::default());
        assert_eq!(mission_ship_board(&w, &d, 1, SHIP), Board::Refuse);
        assert!(!board_spent(&w, &d, 1));
        assert_eq!(mission_ship_board(&w, &d, 1, OWNER), Board::Silent { owner: 0, mission: 0 });
        spend_silent(&mut w, 1, 0, 0, OWNER);
        assert!(board_spent(&w, &d, 1));
        assert_eq!(mission_ship_board(&w, &d, 1, OWNER), Board::Refuse);
        assert_eq!(mission(&w).satisfied, 0.0);
    }

    #[test]
    fn cargo_is_fetched_if_it_fits() {
        let def = |cargo_qty| MissionDef { pickup_on_board: Some(true), cargo_type: 2.0, cargo_qty, ..Default::default() };
        let (w, d) = scene(def(11.0));
        assert_eq!(mission_ship_board(&w, &d, 1, OWNER), Board::Refuse);
        let (mut w, d) = scene(def(10.0));
        assert_eq!(mission_ship_board(&w, &d, 1, OWNER), Board::Retrieve { owner: 0, mission: 0 });
        retrieve_cargo(&mut w, &d, 1, 0, 0);
        assert!(mission(&w).cargo_loaded && mission(&w).complete);
        assert_eq!(w.group::<NpcExtra>(&w.entities[1].c).unwrap().system_hold, None);
        assert!(mission_cargo_aboard(&w, &d, 0) && jettisoned(&mut w, &d, 0));
        assert_eq!((mission(&w).cargo_loaded, mission(&w).fail_cause), (false, Some(FailCause::Jettison)));
        assert!(!jettisoned(&mut w, &d, 0));
    }

    #[test]
    fn an_auto_abort_defers() {
        let (mut w, d) = scene(MissionDef { auto_abort_on_board: Some(true), auto_abort_fuel: Some(5.0),
            ..Default::default() });
        assert_eq!(mission_ship_board(&w, &d, 1, OWNER), Board::Deferred { energy_transfer: true });
        board_deferred(&mut w, 1, OWNER);
        assert_eq!(mission_ship_board(&w, &d, 1, OWNER), Board::Refuse);
    }
}
