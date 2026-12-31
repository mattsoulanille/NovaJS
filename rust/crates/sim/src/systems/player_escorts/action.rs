//! What a pilot does with one of their escorts from the comm dialog (escorts/escort_action.ts `applyEscortAction`),
//! and the round of a fighter that was lost (escorts/bay_plugin.ts `applyRefundFighter`).

use super::*;
use crate::groups::NpcExtra;
use crate::systems::bays::{self, BayFighter};
use crate::systems::missions;

/// `EscortAction` but its target.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Action {
    Release,
    QueueSale,
    CancelSale,
    /// `toShip`: index into `GameTables::deal_ships`; None: no hull here upgrades to it.
    QueueUpgrade(Option<u16>),
    CancelUpgrade,
}

/// `escortAction.action`.
pub fn parse_action(a: &Value, data: &mut Data) -> Result<(Action, Uuid), String> {
    let action = match a["kind"].as_str() {
        Some("releaseEscort") => Action::Release,
        Some("queueSale") => Action::QueueSale,
        Some("cancelSale") => Action::CancelSale,
        Some("queueUpgrade") => Action::QueueUpgrade(data.deal_ship(a["toShip"].as_str().ok_or("escortAction.toShip")?)),
        Some("cancelUpgrade") => Action::CancelUpgrade,
        other => return Err(format!("escortAction: {:?}", other)),
    };
    Ok((action, data.input_uuid(a["target"].as_str().ok_or("escortAction.target")?)))
}

/// `manageableEscort`, and the durable marker says the same.
fn manageable(w: &World, c: &Components, me: Uuid) -> Option<Marker> {
    (c.ship.is_some() && !player::controlled(c) && c.source.is_none() && missions::mission_ship(w, c).is_none()
        && crate::systems::escorts::escort_parent(w, c) == Some(me)).then(|| marker_of(w, c))?.filter(|m| m.player == me)
}

/// `applyEscortAction` of the pilot whose ship is at `i`.
pub fn apply(w: &mut World, data: &Data, i: usize, action: Action, escort: Uuid) {
    let Some(e) = w.index_of(escort) else { return };
    let Some(mut marker) = manageable(w, &w.entities[e].c, w.entities[i].uuid) else { return };
    marker.deal = match (action, marker.deal) {
        (Action::Release, _) => {
            pool::escort_released(w, data, e);
            release(w, data, e);
            return;
        }
        (Action::CancelUpgrade, Deal::Upgrade(_)) | (Action::CancelSale, Deal::Sale) => Deal::None,
        (Action::QueueSale, _) if marker.provenance == Some(Provenance::Captured) => Deal::Sale,
        (Action::QueueUpgrade(Some(to)), _)
            if w.entities[e].c.ship.is_some_and(|s| data.upgrades[s as usize] == Some(to)) => Deal::Upgrade(Id::Here(to)),
        _ => return,
    };
    fleet_mut(w, e).marker = Some(marker);
}

/// `releaseEscort`: the ship at `i` is nobody's and leaves, and what follows it is no player's either.
fn release(w: &mut World, data: &Data, i: usize) {
    npc::forget_hit_facts();
    let_go(w, data, i);
    let mut released = vec![w.entities[i].uuid];
    let mut from = 0;
    while from < released.len() {
        let until = released.len();
        for k in 0..w.entities.len() {
            let e = &w.entities[k];
            if e.c.kind == Kind::Removed || !flock_parent(w, &e.c).is_some_and(|p| released[from..until].contains(&p))
                || released.contains(&e.uuid) {
                continue;
            }
            released.push(e.uuid);
            unmark(w, k);
        }
        from = until;
    }
}

/// `components.delete(PlayerEscortComponent)`.
fn unmark(w: &mut World, i: usize) {
    if let Some(f) = w.group_mut::<FleetState>(i) {
        f.marker = None;
        f.ammo_stock = None;
    }
}

/// `letGo`.
fn let_go(w: &mut World, data: &Data, i: usize) {
    unmark(w, i);
    if let Some(f) = w.group_mut::<FleetState>(i) {
        f.landing = None;
    }
    crate::systems::escorts::leave_formation(w, i);
    escort_mut(w, i).command = None;
    let c = &mut w.entities[i].c;
    c.firing_group = None;
    c.firing_group_govt = None;
    c.govt = None;
    if c.target.is_some() {
        c.target = Some(None);
    }
    let ship = c.ship.expect("an escort's hull");
    if let Some(x) = w.group_mut::<NpcExtra>(i) {
        x.system_hold = None;
        x.destination = None;
        x.board_target = None;
        x.board_until = None;
    }
    let inherent = data.escort_types[ship as usize].inherent_ai;
    let old = w.parts(&w.entities[i].c).and_then(|p| p.npc);
    npc::set_npc(w, i, match old {
        Some(n) => Npc { mode: Some(NpcMode::Depart), aggressor: None, ..n },
        None => Npc { ai_type: inherent, mode: Some(NpcMode::Depart), waypoint: None,
            next_decision: None, depart_at: None, depart_heading: None, aggressor: None, aggressor_since: None },
    });
}

/// `applyRefundFighter` of the pilot whose ship is at `i`. `bay`: None is no wëap of this bundle's, so on no ship here.
pub fn refund(w: &mut World, data: &Data, i: usize, carrier: Uuid, bay: Option<u16>) {
    let (Some(bay), Some(ci)) = (bay, w.index_of(carrier)) else { return };
    let (me, c) = (w.entities[i].uuid, &w.entities[ci].c);
    let mounted = |s: &WeaponSlot| s.weapon == bay && s.count > 0.0;
    if (carrier == me || marker_of(w, c).is_some_and(|m| m.player == me))
        && w.parts(c).and_then(|p| p.state_in(w.spill())).is_some_and(|s| s.iter().any(mounted)) {
        bays::refund_fighter_to_bay(w, data, ci, &BayFighter { bay: Id::Here(bay), ammo_outfit: None, launch_brake: false, launch_coast: None });
    }
}
