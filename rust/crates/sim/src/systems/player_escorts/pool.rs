//! A player's fleet carries its trade goods as one pool, in the cargo escorts
//! first (ship/fleet_pool.ts, ship/fleet_holds.ts,
//! escorts/fleet_cargo_members.ts).
//!
//! The holds are copied out, worked on as the TS works on its Maps, and
//! written back.

use crate::reused::CargoKey;
use super::*;
use crate::data::Data;

/// TS `PoolHold`.
#[derive(Clone, Debug, PartialEq)]
pub struct Hold {
    pub capacity: f64,
    pub cargo: Vec<(CargoKey, f64)>,
}

/// Why an escort's share leaves the pool.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum How {
    /// Sent away: only track M's hail does that.
    #[allow(dead_code)]
    Released,
    Lost,
}

/// `cargo.get(key)`.
fn held(c: &[(CargoKey, f64)], key: CargoKey) -> Option<f64> {
    c.iter().find(|s| s.0 == key).map(|s| s.1)
}

/// `cargo.delete(key)`.
fn delete(c: &mut Vec<(CargoKey, f64)>, key: CargoKey) {
    if let Some(at) = c.iter().position(|s| s.0 == key) {
        c.remove(at);
    }
}

/// `addTons`.
pub fn add_tons(c: &mut Vec<(CargoKey, f64)>, key: CargoKey, tons: f64) {
    if !(tons > 0.0) {
        return;
    }
    if let Some(s) = c.iter_mut().find(|s| s.0 == key) {
        s.1 += tons;
        return;
    }
    c.push((key, tons));
}

/// `takeTons`.
fn take_tons(c: &mut Vec<(CargoKey, f64)>, key: CargoKey, tons: f64) -> f64 {
    let have = held(c, key).unwrap_or(0.0);
    let taken = m::js_min(m::js_max(0.0, tons), have);
    if taken <= 0.0 {
        return 0.0;
    }
    if taken >= have {
        delete(c, key);
    } else {
        c.iter_mut().find(|s| s.0 == key).unwrap().1 = have - taken;
    }
    taken
}

/// `cargoUsed`: the tons summed in Map order.
pub fn used(c: &[(CargoKey, f64)]) -> f64 {
    c.iter().fold(0.0, |sum, s| sum + s.1)
}

/// `poolHoldFree`.
fn free(h: &Hold) -> f64 {
    m::js_max(0.0, h.capacity - used(&h.cargo))
}

/// `flightFleetFree`.
pub fn fleet_free(holds: &[Hold]) -> f64 {
    holds.iter().fold(0.0, |n, h| n + free(h))
}

/// `isMissionCargoKey`.
pub fn is_mission(data: &Data, key: CargoKey) -> bool {
    data.cargo_keys[key].starts_with("mission:")
}

/// A player's holds: [0] is its own ship's, the rest its cargo escorts' in
/// uuid order.
pub struct Fleet {
    at: Vec<usize>,
    pub holds: Vec<Hold>,
}

/// `goodsKeys`: sorted, mission cargo left out.
fn goods_keys(data: &Data, c: &[(CargoKey, f64)]) -> Vec<CargoKey> {
    let mut keys: Vec<CargoKey> = c.iter().map(|s| s.0).filter(|&k| !is_mission(data, k)).collect();
    sort_keys(data, &mut keys);
    keys
}

fn sort_keys(data: &Data, keys: &mut [CargoKey]) {
    keys.sort_by(|&a, &b| weapons::js_str_cmp(&data.cargo_keys[a], &data.cargo_keys[b]));
}

/// `stowPool`: the ship's goods move into the escorts' free room.
fn stow_pool(data: &Data, holds: &mut [Hold]) {
    let (ship, escorts) = holds.split_first_mut().expect("the player's hold");
    for key in goods_keys(data, &ship.cargo) {
        for hold in escorts.iter_mut() {
            let room = free(hold);
            if room <= 0.0 {
                continue;
            }
            let tons = take_tons(&mut ship.cargo, key, room);
            add_tons(&mut hold.cargo, key, tons);
            if held(&ship.cargo, key).is_none() {
                break;
            }
        }
    }
}

/// `addToPool` (`addToFlightFleet`): escorts first. The tons that fitted.
pub fn add(data: &Data, holds: &mut [Hold], key: CargoKey, tons: f64) -> f64 {
    let asked = m::js_max(0.0, tons.floor());
    if is_mission(data, key) {
        let into = m::js_min(asked, free(&holds[0]));
        add_tons(&mut holds[0].cargo, key, into);
        return into;
    }
    let mut left = asked;
    for k in (1..holds.len()).chain([0]) {
        if left <= 0.0 {
            break;
        }
        let into = m::js_min(left, free(&holds[k]));
        add_tons(&mut holds[k].cargo, key, into);
        left -= into;
    }
    asked - left
}

/// `removeFromFlightFleet`: the ship's own hold first, then the escorts from
/// the last; what the ship has left then moves out to them.
pub fn remove(data: &Data, holds: &mut [Hold], key: CargoKey, tons: f64) -> f64 {
    let asked = m::js_max(0.0, tons.floor());
    if is_mission(data, key) {
        return take_tons(&mut holds[0].cargo, key, asked);
    }
    let mut left = asked;
    for k in std::iter::once(0).chain((1..holds.len()).rev()) {
        if left <= 0.0 {
            break;
        }
        left -= take_tons(&mut holds[k].cargo, key, left);
    }
    stow_pool(data, holds);
    asked - left
}

/// `flightFleetManifest(...).get(key)`.
pub fn manifest(data: &Data, holds: &[Hold], key: CargoKey) -> Option<f64> {
    let of = if is_mission(data, key) { &holds[..1] } else { holds };
    of.iter().filter_map(|h| held(&h.cargo, key)).filter(|&t| t > 0.0)
        .fold(None, |sum, t| Some(sum.unwrap_or(0.0) + t))
}

/// `poolGoods`: (key, tons) in Map order.
fn pool_goods<'a>(data: &Data, holds: impl Iterator<Item = &'a Hold>) -> Vec<(CargoKey, f64)> {
    let mut total: Vec<(CargoKey, f64)> = Vec::new();
    for h in holds {
        for key in goods_keys(data, &h.cargo) {
            let tons = held(&h.cargo, key).unwrap_or(0.0);
            if !(tons > 0.0) {
                continue;
            }
            match total.iter_mut().find(|t| t.0 == key) {
                Some(t) => t.1 += tons,
                None => total.push((key, tons)),
            }
        }
    }
    total
}

/// `keptAfterLeaving`.
fn kept_after_leaving(held: f64, leaving: f64, total: f64, how: How) -> f64 {
    if total <= 0.0 || leaving <= 0.0 {
        return held;
    }
    if leaving >= total {
        return 0.0;
    }
    match how {
        How::Lost => (held * (total - leaving) / total).floor(),
        How::Released => held - (held * leaving / total).floor(),
    }
}

/// `leavePool(ship, staying, leaving, how)`.
pub fn leave_pool(data: &Data, holds: &mut [Hold], leaving: &mut Hold, how: How) {
    let total = holds.iter().chain([&*leaving]).fold(0.0, |sum, h| sum + h.capacity);
    let goods = pool_goods(data, holds.iter().chain([&*leaving]));
    let mut kept: Vec<(CargoKey, f64)> = goods.iter()
        .map(|&(key, held)| (key, kept_after_leaving(held, leaving.capacity, total, how)))
        .filter(|&(_, tons)| tons > 0.0).collect();
    kept.sort_by(|a, b| weapons::js_str_cmp(&data.cargo_keys[a.0], &data.cargo_keys[b.0]));
    for h in holds.iter_mut() {
        for key in goods_keys(data, &h.cargo) {
            delete(&mut h.cargo, key);
        }
    }
    let mut share: Vec<(CargoKey, f64)> = Vec::new();
    for &(key, tons) in &kept {
        let stowed = add(data, holds, key, tons);
        let held = goods.iter().find(|g| g.0 == key).unwrap().1;
        share.push((key, held - stowed));
    }
    share.extend(goods.iter().filter(|g| !kept.iter().any(|k| k.0 == g.0)));
    share.sort_by(|a, b| weapons::js_str_cmp(&data.cargo_keys[a.0], &data.cargo_keys[b.0]));
    for key in goods_keys(data, &leaving.cargo) {
        delete(&mut leaving.cargo, key);
    }
    for (key, tons) in share {
        add_tons(&mut leaving.cargo, key, tons);
    }
}

// ------------------------------------------------------------ the world's holds

/// `isFreighterHull`: never a bay fighter's, nor a mission's ship.
fn is_freighter(w: &World, data: &Data, c: &Components) -> bool {
    c.source.is_none() && !of_mission(w, c) /* missions-track hook */ && !escort_of(w, c).is_some_and(|s| s.bay_fighter.is_some())
        && c.ship.is_some_and(|s| data.escort_types[s as usize].carries_cargo())
}

/// `flightHold`.
fn hold_of(w: &World, c: &Components) -> Option<Hold> {
    let p = w.parts(c)?;
    let free = p.ship_physics.as_ref().map_or(0.0, |p| p.num[phys::FREE_CARGO]);
    Some(Hold { capacity: m::js_max(0.0, free), cargo: p.cargo_in(w.spill())?.to_vec() })
}

/// `flightFleet`; None when `player` is not here or has no hold.
pub fn flight_fleet(w: &World, data: &Data, player: Uuid, except: Option<Uuid>) -> Option<Fleet> {
    let i = w.index_of(player)?;
    let ship = hold_of(w, &w.entities[i].c)?;
    let mut f = Fleet { at: vec![i], holds: vec![ship] };
    if !any(w) {
        return Some(f);
    }
    for (uuid, i) in marked_ships(w, data, |c, m| m.player == player && c.disabled.is_none() && is_freighter(w, data, c)) {
        if uuid == player || Some(uuid) == except {
            continue;
        }
        if let Some(h) = hold_of(w, &w.entities[i].c) {
            f.at.push(i);
            f.holds.push(h);
        }
    }
    Some(f)
}

impl Fleet {
    pub fn write_back(&self, w: &mut World) {
        for (&i, h) in self.at.iter().zip(&self.holds) {
            set_cargo(w, i, &h.cargo);
        }
    }
}

fn set_cargo(w: &mut World, i: usize, cargo: &[(CargoKey, f64)]) {
    let h = w.entities[i].c.parts.expect("a hold");
    w.set_cargo(h, cargo);
}

/// `flightCargoEscorts` thrown overboard with the ship's own hold
/// (ship/jettison_cargo.ts), if they hold anything or `missions` do;
/// whether there was anything.
pub fn jettison(w: &mut World, data: &Data, player: Uuid, missions: bool) -> bool {
    let Some(mut fleet) = flight_fleet(w, data, player, None) else { return missions };
    if !missions && !fleet.holds.iter().any(|h| h.cargo.iter().any(|s| s.1 > 0.0)) {
        return false;
    }
    for h in &mut fleet.holds {
        h.cargo.clear();
    }
    fleet.write_back(w);
    true
}

/// `leaveFleet(..., how)` for the escort at `i`: its share of the pool
/// goes with it.
fn leave_fleet(w: &mut World, data: &Data, i: usize, how: How) {
    let e = &w.entities[i];
    let Some(marker) = marker_of(w, &e.c) else { return };
    let (Some(mut leaving), Some(mut fleet)) =
        (hold_of(w, &e.c), flight_fleet(w, data, marker.player, Some(e.uuid))) else { return };
    leave_pool(data, &mut fleet.holds, &mut leaving, how);
    fleet.write_back(w);
    set_cargo(w, i, &leaving.cargo);
}

/// `escortDisabledLeavesFleetCargo`: ShipDisableSystem has just disabled the
/// ship at `i`.
pub fn escort_disabled(w: &mut World, data: &Data, i: usize) {
    if any(w) && is_freighter(w, data, &w.entities[i].c) {
        leave_fleet(w, data, i, How::Lost);
    }
}

/// `escortLeavesFleetCargo(..., 'released')` for the escort at `i`.
pub fn escort_released(w: &mut World, data: &Data, i: usize) {
    let c = &w.entities[i].c;
    if c.disabled.is_none() && is_freighter(w, data, c) {
        leave_fleet(w, data, i, How::Released);
    }
}

/// TS `FleetCargoEscortDeathSystem` on `target`'s DeathEvent. (One that was
/// disabled took its share out then.)
pub fn escort_death(w: &mut World, data: &Data, target: Uuid) {
    if !any(w) {
        return;
    }
    let Some(i) = w.index_of(target) else { return };
    let c = &w.entities[i].c;
    if c.disabled.is_none() && is_freighter(w, data, c) {
        leave_fleet(w, data, i, How::Lost);
    }
}

/// `addToFlightFleet(fleet, key, 1) >= 1` for the ship `uuid` that ran over a
/// box of debris (asteroid_plugin.ts ScoopSystem).
pub fn scoop(w: &mut World, data: &Data, uuid: Uuid, key: CargoKey) -> bool {
    let Some(mut fleet) = flight_fleet(w, data, uuid, None) else { return false };
    let into = add(data, &mut fleet.holds, key, 1.0);
    fleet.write_back(w);
    into >= 1.0
}
