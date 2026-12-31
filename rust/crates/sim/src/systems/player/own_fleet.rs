//! Where a pilot's own actions reach its escorts (the player_escorts stage):
//! boarding one of its own (encounters/boarding_plugin.ts BoardingGateSystem's
//! own-escort and bay-capture branches), a prize taken along as an escort
//! (`captureShip`), the escort cap, whom a hailed ship belongs to. What
//! escorts do by themselves is `crate::systems::player_escorts`.

use super::board;
use crate::components::*;
use crate::data::Data;
use crate::groups::{FleetState, NpcExtra, PlayerState, TravelState};
use crate::systems::ai2::{self, assist::repaired_armor, plunder};
use crate::systems::bays::{self, BayFighter};
use crate::systems::escorts::{escort_mut, escort_of, Command, EscortCommand};
use crate::systems::formation::{formation_of, next_formation_slot, Formation};
use crate::systems::npc::is_in_flock;
use crate::systems::player_escorts::{self as pe, Deal, Marker, Provenance};
use crate::systems::weapons::js_str_cmp;
use crate::outbox;
use crate::reused::{Id, PilotText};
use crate::systems::reputation;
use crate::systems::{combat, derive, missions, npc};
use crate::world::{Uuid, World};

/// escort_cap.ts.
const MAX_ESCORTS: usize = 6;

/// `cappedEscortCount(player, {world})`.
fn capped_escorts(w: &World, player: Uuid) -> usize {
    w.kinds.ships.iter().filter(|&&i| {
        let c = &w.entities[i as usize].c;
        pe::marker_of(w, c).is_some_and(|m| m.player == player)
            && !escort_of(w, c).is_some_and(|s| s.bay_fighter.is_some())
            && missions::mission_ship(w, c).is_none() // missions-track hook
    }).count()
}

pub(super) fn room_for_an_escort(w: &World, player: Uuid) -> bool {
    !pe::any(w) || capped_escorts(w, player) < MAX_ESCORTS
}

/// hail_plugin.ts `hailTargetBelongsToAnotherPlayer` for a ship no pilot
/// flies, hailed from the ship `me` of `peer`. (A fighter from an NPC's bay
/// is 'sim''s, and so not another's to a peer of that name.)
pub(crate) fn anothers(w: &World, data: &Data, c: &Components, me: Uuid, peer: Option<crate::reused::PeerNo>) -> bool {
    if pe::marker_of(w, c).is_some_and(|m| m.player != me) {
        return true;
    }
    match pe::owner_of(w, c) {
        Some(o) => Some(o) != peer && data.player.peers[o] != "server",
        None => pe::sims(w, c) && !peer.is_some_and(|p| pe::owned_by(w, data, c, p)),
    }
}

/// `repairHulk`.
fn repair_hulk(w: &mut World, data: &Data, i: usize) {
    let c = &mut w.entities[i].c;
    if let (Some(a), Some(s)) = (c.armor.as_mut(), c.ship) {
        let f = data.ship_disable_fraction[s as usize];
        if combat::is_below_disable_threshold(a, f) {
            a.current = repaired_armor(a.max, f);
        }
    }
    c.disabled = None;
    if let Some(x) = w.group_mut::<NpcExtra>(i) {
        x.hulk = None; // the DisabledComponent's
    }
}

/// `captureBayCandidates` and `chooseCaptureBay`: the wëap of the bay of the
/// ship at `i` that would carry a hull `ship`.
fn capture_bay(w: &World, data: &Data, i: usize, ship: u32) -> Option<u16> {
    let e = &w.entities[i];
    let p = w.parts(&e.c)?;
    let ws = p.state_in(w.spill())?;
    let mut best: Option<u16> = None;
    for s in ws.iter().filter(|s| s.count > 0.0) {
        let Some(bay) = data.bays.get(s.weapon as usize).and_then(|b| b.as_ref()) else { continue };
        if bay.derived.ship != Some(ship) {
            continue;
        }
        let id = data.weapons[s.weapon as usize].id.as_str();
        // `bayCaptureRoom`: the fighters out take their places.
        let held = p.outfits_in(w.spill()).into_iter().flatten()
            .filter(|o| data.outfits[o.0 as usize].ammo_for.as_deref() == Some(id)).fold(0.0, |n, o| n + o.1);
        let deployed = w.kinds.ships.iter().filter(|&&k| {
            let c = &w.entities[k as usize].c;
            c.source == Some(e.uuid) && escort_of(w, c).and_then(|s| s.bay_fighter).is_some_and(|b| b.bay == Id::Here(s.weapon))
        }).count() as f64;
        if bay.max_ammo > 0.0 && held + deployed >= bay.max_ammo * s.count {
            continue;
        }
        if best.is_none_or(|b| js_str_cmp(id, &data.weapons[b as usize].id).is_lt()) {
            best = Some(s.weapon);
        }
    }
    best
}

/// BoardingGateSystem past its checks, before the plunder: the ship at `i`
/// boards one of its own, or what fits its bays. Whether that was it.
pub(super) fn board_own(w: &mut World, data: &Data, i: usize, ti: usize) -> bool {
    let (me, target) = (w.entities[i].uuid, w.entities[ti].uuid);
    let tc = &w.entities[ti].c;
    let bay_fighter = escort_of(w, tc).and_then(|s| s.bay_fighter);
    if bay_fighter.is_some() && tc.source == Some(me) {
        board::match_velocity(w, i, ti);
        bays::dock_fighter(w, data, ti, me);
        w.entities[i].c.target = Some(None);
        return true;
    }
    let bay = tc.ship.filter(|_| board::capturable(data, tc)).and_then(|s| capture_bay(w, data, i, s));
    let (govt, hull) = (tc.govt, tc.ship);
    if let Some(bay) = bay {
        if bays::refund_fighter_to_bay(w, data, i, &BayFighter { bay: Id::Here(bay), ammo_outfit: None, launch_brake: false,
            launch_coast: None }) {
            npc::forget_hit_facts();
            board::match_velocity(w, i, ti);
            combat::delete_entity(w, data, target);
            board::charge_crime(w, data, i, govt);
            plunder::clear_hostility_toward(w, target);
            plunder::reassign_captured_wing(w, data, target);
            w.entities[i].c.target = Some(None);
            outbox::tell(w, "BayCaptureEvent", Some(&[me]), |r, _| r.text("shipId", &data.ship_ids[hull.expect("it fits") as usize]));
            return true;
        }
    }
    let tc = &w.entities[ti].c;
    let marker = pe::marker_of(w, tc);
    // A mission's ship in the flock is no escort. (missions-track hook)
    if (missions::mission_ship(w, tc).is_some() || !is_in_flock(w, target, me)) && marker.is_none_or(|m| m.player != me) {
        return false;
    }
    npc::forget_hit_facts();
    repair_hulk(w, data, ti);
    board::match_velocity(w, i, ti);
    // `escortLeaderFor`
    let usable = |u: &Uuid| *u != target && w.index_of(*u).is_some() && (*u == me || is_in_flock(w, *u, me));
    let formation = formation_of(w, &w.entities[ti].c).copied();
    let leader = formation.map(|f| f.leader).filter(usable)
        .or_else(|| marker.and_then(|m| m.parent).filter(usable)).unwrap_or(me);
    // `reattachEscort`
    let slot = match formation {
        Some(f) if f.leader == leader => f.slot,
        _ => next_formation_slot(w, leader),
    };
    follow(w, ti, leader, slot, me);
    if pe::any(w) {
        let f = pe::fleet_mut(w, ti);
        f.landing = None;
        if let Some(m) = f.marker.as_mut().filter(|m| m.detached == Some(true)) {
            m.detached = Some(false);
        }
    }
    outbox::tell(w, "EscortRepairedEvent", Some(&[me]), |_, _| {});
    true
}

/// Gives the ship at `i` its place, the order to keep it and the firing group
/// of `player`.
fn follow(w: &mut World, i: usize, leader: Uuid, slot: f64, player: Uuid) {
    let s = escort_mut(w, i);
    s.formation = Some(Formation { leader, slot, rcs: None, carried: false, joining: false });
    s.command = Some(EscortCommand::of(Command::Formation));
    let c = &mut w.entities[i].c;
    c.firing_group = Some(player);
    c.firing_group_govt = None;
}

/// `applyCaptureShip`'s gate, of both answers: the prize that the pilot of the ship at `i` has won.
fn prize_of(w: &World, data: &Data, i: usize) -> Option<usize> {
    let b = w.group::<PlayerState>(&w.entities[i].c)?.boarding.filter(|b| b.capture == board::Capture::Succeeded)?;
    w.index_of(b.target).filter(|&ti| board::capturable(data, &w.entities[ti].c))
}

/// `applyCaptureShip` with `escort: true`: the prize a boarder has won flies
/// along, and what its OnCapture has set is done.
pub fn capture_as_escort(w: &mut World, data: &Data, i: usize, effects: Option<&missions::input::Effects>) {
    let Some(ti) = prize_of(w, data, i) else { return };
    convert_to_escort(w, data, ti, i);
    w.group_mut::<PlayerState>(i).unwrap().boarding = None;
    if let Some(e) = effects { // missions-track hook
        missions::input::in_flight(w, data, i, e);
    }
    assigned(w, i, "escort", false);
}

/// The CaptureAssignedEvent of the pilot at `i`.
fn assigned(w: &mut World, i: usize, kept: &str, old_ship_retained: bool) {
    let me = w.entities[i].uuid;
    outbox::tell(w, "CaptureAssignedEvent", Some(&[me]), |r, _| {
        r.text("kept", kept);
        r.flag("oldShipRetained", old_ship_retained);
    });
}

/// `capturedShipName`.
pub(super) fn captured_ship_name(name: &str, data: &mut Data) -> PilotText {
    const READ: usize = 255; // UTF-16 code units
    let mut units = 0;
    let read: String = name.chars().take_while(|c| { units += c.len_utf16(); units <= READ }).collect();
    data.law.intern(&missions::input::sanitize_ship_name(&read))
}

/// `applyCaptureShip` without `escort`, `tradePlacesWithCaptain`: the pilot moves over into the prize, where it lies, and
/// the prize's captain takes the ship at `i`, which becomes the pilot's escort by the PRIZE's uuid. With six escorts it is gone.
pub fn capture_as_ship(w: &mut World, data: &Data, i: usize, name: PilotText, effects: Option<&missions::input::Effects>) {
    let Some(ti) = prize_of(w, data, i) else { return };
    let (me, target) = (w.entities[i].uuid, w.entities[ti].uuid);
    let (old, prize) = (w.entities[i].c, w.entities[ti].c);
    let (Some(old_hull), Some(hull), Some(left), Some(lies)) = (old.ship, prize.ship, old.movement, prize.movement) else { return };
    let owner = w.group::<PlayerState>(&old).and_then(|p| p.peer);
    let aboard = |c: &Components| -> Vec<(u16, f64)> {
        w.parts(c).and_then(|p| p.outfits_in(w.spill())).into_iter().flatten().copied().filter(|o| o.1 > 0.0).collect()
    };
    let fuel = |c: &Components| w.parts(c).and_then(|p| p.fuel).map(|s| s.current);
    let (old_fuel, prize_fuel) = (fuel(&old), fuel(&prize));
    // What stays with the pilot goes over, behind what the prize has.
    let (stays, old_outfits): (Vec<_>, Vec<_>) = aboard(&old).into_iter().partition(|o| data.outfit_ship[o.0 as usize].persistent);
    let mut outfits = aboard(&prize);
    for (id, n) in stays {
        match outfits.iter_mut().find(|o| o.0 == id) {
            Some(o) => o.1 += n,
            None => outfits.push((id, n)),
        }
    }
    // (Of both holds only the missions' cargo is kept.)
    let hold: Vec<_> = w.parts(&old).and_then(|p| p.cargo_in(w.spill())).into_iter().flatten().copied()
        .filter(|c| pe::pool::is_mission(data, c.0)).collect();
    let slot = room_for_an_escort(w, me).then(|| next_formation_slot(w, me));

    npc::forget_hit_facts();
    plunder::clear_hostility_toward(w, target);
    plunder::reassign_captured_wing(w, data, target);

    let c = &mut w.entities[i].c;
    let mut moves = left; // (What the controls drive is the pilot's.)
    (moves.position, moves.velocity, moves.rotation) = (lies.position, lies.velocity, lies.rotation);
    c.movement = Some(moves);
    c.target = Some(None);
    let parts = c.parts.expect("a ship that flies");
    w.set_outfits(parts, &outfits);
    w.set_cargo(parts, &hold);
    derive::rehull(w, data, i, hull);
    reputation::pilot_mut(w, i).names.get_or_insert_default()[1] = Some(name);
    let fraction = data.ship_disable_fraction[hull as usize];
    let most = w.ship_parts.get(parts).ship_physics.expect("derived").armor();
    let armor = prize.armor.map(|a| if combat::is_below_disable_threshold(&a, fraction) { repaired_armor(most, fraction) } else { a.current });
    derive::preset_condition(w, data, i, prize.shield.map(|s| s.current), armor, prize_fuel);

    match slot {
        Some(slot) => {
            // `makeNpcShip`
            let ti = w.insert_or_replace(target, Components { ship: Some(old_hull), target: Some(None), death_ai: true,
                movement: Some(MovementState::new(left.position, left.velocity, left.rotation, 0.0, false, 0.0, TurnTo::Absent, None, None)),
                ..Components::new(Kind::Ship) });
            let d = derive::derive(old_hull, &old_outfits, data);
            let inherent = data.escort_types[old_hull as usize].inherent_ai;
            let (p, spill) = w.group_or_insert_split::<ShipParts>(ti);
            p.outfits.get_or_insert(Outfits::EMPTY).set(&old_outfits, &mut spill.counts);
            p.weapons_state.get_or_insert(crate::spill::List::EMPTY).set(&d.weapons_state, &mut spill.weapons);
            (p.cargo, p.ship_physics, p.jamming) = (Some(Cargo::EMPTY), Some(d.ship_physics), Some(d.jamming));
            p.npc = Some(Npc { ai_type: inherent, mode: None, waypoint: None, next_decision: None, depart_at: None,
                depart_heading: None, aggressor: None, aggressor_since: None });
            crate::systems::ship::insert_status(w, ti, d.caps.into());
            follow(w, ti, me, slot, me);
            captured_by(w, data, ti, me, owner);
            derive::preset_condition(w, data, ti, old.shield.map(|s| s.current), old.armor.map(|a| a.current), old_fuel);
            crate::flags::turn_on(w, data, ti);
        }
        None => { combat::delete_entity(w, data, target); }
    }
    if let Some(e) = effects {
        missions::input::in_flight(w, data, i, e);
    }
    assigned(w, i, "ship", slot.is_some());
}

/// The marker of a ship that the pilot `me`, whose peer is `owner`, has captured, and the rounds it has.
fn captured_by(w: &mut World, data: &Data, ti: usize, me: Uuid, owner: Option<crate::reused::PeerNo>) {
    // `ammoStockOf`
    let mut rounds: Vec<(u16, f64)> = Vec::new();
    if let Some(o) = w.parts(&w.entities[ti].c).and_then(|p| p.outfits_in(w.spill())) {
        rounds.extend(o.iter().copied()
            .filter(|&(id, n)| n > 0.0 && data.outfits[id as usize].ammo_for.as_deref().is_some_and(|a| !a.is_empty())));
        rounds.sort_by(|a, b| js_str_cmp(&data.outfits[a.0 as usize].id, &data.outfits[b.0 as usize].id));
    }
    let (f, s) = w.group_or_insert_split::<FleetState>(ti);
    f.landing = None;
    f.owner = owner;
    f.disowned = None;
    f.marker = Some(Marker { player: me, parent: Some(me), detached: None, provenance: Some(Provenance::Captured),
        deal: Deal::None });
    let rounds: Vec<_> = rounds.into_iter().map(|(o, n)| (Id::Here(o), n)).collect();
    f.ammo_stock.get_or_insert_default().set(&rounds, &mut s.counts);
}

/// `convertToEscort`.
fn convert_to_escort(w: &mut World, data: &Data, ti: usize, i: usize) {
    npc::forget_hit_facts();
    let (me, target) = (w.entities[i].uuid, w.entities[ti].uuid);
    let owner = w.group::<PlayerState>(&w.entities[i].c).and_then(|p| p.peer);
    let slot = next_formation_slot(w, me);
    follow(w, ti, me, slot, me);
    let s = escort_mut(w, ti);
    s.bay_fighter = None;
    s.returning = false;
    let c = &mut w.entities[ti].c;
    c.govt = None;
    c.source = None;
    c.owner = None;
    c.hit_types = None;
    c.hurtbox = None;
    if c.target.is_some() {
        c.target = Some(None);
    }
    if let Some(x) = w.group_mut::<NpcExtra>(ti) {
        x.boarded = None;
        x.system_hold = None;
    }
    if let Some(t) = w.group_mut::<TravelState>(ti) {
        t.booty_flags = None;
        t.booty_spent = t.pers.map(|_| board::BootySpent::All);
        if let Some(p) = &mut t.person {
            (p.booty, p.grant) = (None, None);
        }
        crate::systems::encounters::one_form(t, data);
    }
    captured_by(w, data, ti, me, owner);
    if let Some(mut n) = w.parts(&w.entities[ti].c).and_then(|p| p.npc) {
        n.aggressor = None;
        n.mode = None;
        npc::set_npc(w, ti, n);
    }
    if let Some(m) = w.group_mut::<missions::MissionState>(ti) { // missions-track hook
        // (The entity keeps the name that the mission gave it.)
        let name = m.ship.take().and_then(|s| s.name);
        let s = escort_mut(w, ti);
        s.name = s.name.or(name);
    }
    plunder::clear_hostility_toward(w, target);
    plunder::reassign_captured_wing(w, data, target);
    repair_hulk(w, data, ti);
    debug_assert!(ai2::extra(w, &w.entities[ti].c).is_none_or(|x| x.boarded.is_none()));
}

#[cfg(test)]
mod tests {
    use super::*;

    /// `capturedShipName`: cut before it is cleaned, by UTF-16 code units, then to 31 characters.
    #[test]
    fn a_long_name() {
        let mut data = Data::default();
        let mut named = |s: &str| {
            let n = captured_ship_name(s, &mut data);
            data.law.strings[n].clone()
        };
        assert_eq!(named("  Second \u{7} Wind "), "Second  Wind");
        assert_eq!(named("\u{7}"), "");
        let pad = |n: usize| "\u{7}".repeat(n);
        assert_eq!(named(&format!("{}abcdef", pad(252))), "abc");
        assert_eq!(named(&format!("{}abcdef", pad(255))), "");
        // (One of two units, that would be cut in half, is left out: no client can send its half.)
        assert_eq!(named(&format!("{}\u{1F680}b", pad(253))), "\u{1F680}");
        assert_eq!(named(&"\u{1F680}".repeat(200)), "\u{1F680}".repeat(31));
    }
}
