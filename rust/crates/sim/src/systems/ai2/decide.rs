//! NpcDecisionSystem's branches for traders, shuttles (AI 1, 2), warships'
//! plunder runs and gates (AI 3) and interceptors (AI 4): the arms of
//! npc_decision.ts that `systems::npc::decide` (the shared scan) hands over
//! to, with npc_shuttle.ts, npc_hypergate.ts and npc_out_of_ammo.ts.

use super::{planets, scan};
use crate::components::*;
use crate::data::*;
use crate::groups::NpcExtra;
use crate::math::{wrap_nearest_delta, Position};
use crate::systems::escorts;
use crate::systems::npc::{self, Disposition};
use crate::systems::travel::PlanetInfo;
use crate::world::{Uuid, World};
use detmath as m;
use std::cmp::Ordering;

const INTERCEPTOR_ENGAGE_RANGE: f64 = 1800.0;
const PASS_THROUGH_DEPART_MIN_MS: f64 = 30_000.0;
const PASS_THROUGH_DEPART_MAX_MS: f64 = 40_000.0;
// npc_shuttle.ts
pub const SHUTTLE_TURN_DISTANCE: f64 = 70.0;

/// What the hostile scan found (`systems::npc::decide`), beyond the
/// hostiles: [uuid, distance squared(, strength)].
#[derive(Clone, Copy, Debug, Default)]
pub struct Found {
    /// The live, undisabled aggressor.
    pub aggressor: Option<(Uuid, f64, f64)>,
    /// The live, undisabled owner a mission's ship is sworn to attack.
    pub sworn: Option<(Uuid, f64, f64)>,
    /// `isArmed`, `myStrength`.
    pub armed: bool,
    pub my_strength: f64,
}

type Stop = (Uuid, Position, u16);

/// npc_decision.ts `rollDepartureTime` for a ship passing through.
pub fn pass_through_departure(w: &mut World) -> f64 {
    w.time.time + npc::random_between(w, PASS_THROUGH_DEPART_MIN_MS, PASS_THROUGH_DEPART_MAX_MS)
}

/// npc_out_of_ammo.ts `outOfAmmo`.
pub fn out_of_ammo(data: &Data, p: &ShipParts, spill: &crate::spill::Spill) -> bool {
    let (Some(ws), Some(outfits)) = (p.state_in(spill), p.outfits_in(spill)) else { return false };
    let mut ammo_weapons = 0;
    let precomputed = data.weapon_ammo_outfits.len() == data.weapons.len();
    for s in ws {
        if s.count > 0.0 && data.is_missing(s.weapon) {
            return false; // (No verdict.)
        }
        if s.count <= 0.0 || data.weapons[s.weapon as usize].kind == WeaponType::Bay {
            continue;
        }
        let AmmoType::Weapon(supply) = &data.weapons[s.weapon as usize].ammo else { continue };
        ammo_weapons += 1;
        if precomputed {
            let ids = &data.weapon_ammo_outfits[s.weapon as usize];
            if outfits.iter().any(|(o, n)| *n > 0.0 && (ids.contains(o) || data.is_made_for(*o, supply))) {
                return false;
            }
        } else if outfits.iter()
            .any(|(o, n)| *n > 0.0 && data.outfits[*o as usize].ammo_for.as_ref() == Some(supply)) {
            return false;
        }
    }
    ammo_weapons > 0
}

// ------------------------------------------------------------ stellars

/// npc_shuttle.ts `friendlyStellar`.
fn friendly_stellar(data: &Data, govt: Option<&GovtInfo>, p: &PlanetInfo) -> bool {
    p.govt_id.is_none()
        || npc::govt_disposition(govt, p.govt.map(|g| &data.govts[g as usize])) != Disposition::Enemy
}

fn info<'a>(data: &'a Data, s: &Stop) -> &'a PlanetInfo {
    &data.travel.planets[s.2 as usize]
}

/// `landingDestinations`.
fn landing_destinations(w: &World, data: &Data) -> Vec<Stop> {
    planets(w).filter(|s| { let p = info(data, s); !p.wormhole && p.landable }).collect()
}

/// `traderDestinations`.
fn trader_destinations(w: &World, data: &Data, govt: Option<&GovtInfo>, held: bool) -> Vec<Stop> {
    let mut stops = landing_destinations(w, data);
    stops.retain(|s| friendly_stellar(data, govt, info(data, s)));
    let never = held || govt.is_some_and(|g| g.no_gates);
    if never {
        stops.retain(|s| !info(data, s).working_gate);
    } else if govt.is_some_and(|g| g.prefers_gates) && stops.iter().any(|s| info(data, s).working_gate) {
        stops.retain(|s| info(data, s).working_gate);
    }
    stops
}

/// npc_shuttle.ts `shuttleStops`.
fn shuttle_stops(w: &World, data: &Data, govt: Option<&GovtInfo>) -> Vec<Stop> {
    planets(w).filter(|s| { let p = info(data, s); !p.gate && friendly_stellar(data, govt, p) }).collect()
}

/// `pickPlanet`: one draw over the uuids in string order.
fn pick_planet(w: &mut World, data: &Data, stops: &[Stop], exclude: Option<Uuid>) -> Option<Uuid> {
    let mut ids: Vec<Uuid> = stops.iter().map(|s| s.0).filter(|u| Some(*u) != exclude).collect();
    ids.sort_by(|a, b| data.uuid_cmp(*a, *b));
    if ids.is_empty() {
        return None;
    }
    Some(ids[w.rng.below(ids.len() as f64) as usize])
}

/// `nearestPlanet`.
fn nearest_planet(data: &Data, stops: &[Stop], position: Position) -> Option<Uuid> {
    let mut best: Option<(Uuid, f64)> = None;
    for s in stops {
        let d2 = s.1.subtract(position.v).v.length_squared();
        if let Some((bu, bd2)) = best {
            if d2 > bd2 || (d2 == bd2 && data.uuid_cmp(s.0, bu) != Ordering::Less) {
                continue;
            }
        }
        best = Some((s.0, d2));
    }
    best.map(|(u, _)| u)
}

/// npc_shuttle.ts `shuttleLaneEnd`.
fn shuttle_lane_end(w: &mut World, data: &Data, stops: &[Stop], from: Uuid) -> Uuid {
    let Some(start) = stops.iter().find(|s| s.0 == from) else { return from };
    let origin = start.1;
    let mut best = f64::INFINITY;
    let mut nearest: Vec<Uuid> = Vec::new();
    for s in stops {
        if s.0 == from {
            continue;
        }
        let dx = wrap_nearest_delta(s.1.x() - origin.x());
        let dy = wrap_nearest_delta(s.1.y() - origin.y());
        let d2 = dx * dx + dy * dy;
        if d2 < best {
            best = d2;
            nearest.clear();
            nearest.push(s.0);
        } else if d2 == best {
            nearest.push(s.0);
        }
    }
    if nearest.is_empty() {
        return from;
    }
    nearest.sort_by(|a, b| data.uuid_cmp(*a, *b));
    if nearest.len() == 1 { nearest[0] } else { nearest[w.rng.below(nearest.len() as f64) as usize] }
}

/// npc_shuttle.ts `shuttleTurnPoint`.
pub fn shuttle_turn_point(stop: Position, lane_end: Option<Position>, ship: Position) -> Position {
    let lane = lane_end.filter(|l| l.subtract(stop.v).v.length_squared() > 0.0);
    let toward = lane.unwrap_or(ship);
    let offset = toward.subtract(stop.v).v;
    let distance = offset.length();
    if distance == 0.0 {
        return stop;
    }
    // `toward === laneEnd` (an object compare: the ship is another object).
    let lane_length = if lane.is_some() { distance } else { f64::INFINITY };
    stop.add(offset.normalize(m::js_min(SHUTTLE_TURN_DISTANCE, lane_length / 2.0)))
}

/// `travelOrDepart`.
fn travel_or_depart(data: &Data, w: &World, destination: Option<Uuid>, held: bool) -> Option<NpcMode> {
    match destination {
        Some(d) => Some(if is_gate_stop(data, w, d) { NpcMode::Gate } else { NpcMode::Travel }),
        None if held => None,
        None => Some(NpcMode::Depart),
    }
}

/// `isGateStop`.
fn is_gate_stop(data: &Data, w: &World, uuid: Uuid) -> bool {
    planets(w).any(|s| s.0 == uuid && info(data, &s).working_gate)
}

// ------------------------------------------------------------ AI 1, 2

/// longestReachOfStates (weapon_range.ts).
fn longest_reach(data: &Data, ws: &[WeaponSlot]) -> Option<f64> {
    let mut longest: Option<f64> = None;
    for s in ws {
        let Some(r) = data.reach_of(s).reach else { continue };
        if s.count > 0.0 && longest.is_none_or(|l| r > l) {
            longest = Some(r);
        }
    }
    longest
}

/// `case 1` / `case 2` of both switches.
pub fn trader(w: &mut World, data: &Data, i: usize, npc: &mut Npc, x: &mut NpcExtra, found: &Found) {
    let now = w.time.time;
    let c = &w.entities[i].c;
    let govt = c.govt.map(|g| &data.govts[g as usize]);
    let ship = &data.ship_ai[c.ship.expect("an NPC is a ship") as usize];
    let held = x.system_hold.is_some();
    let provoker = found.aggressor.or(found.sworn); // missions-track hook
    if npc.ai_type == 2 {
        if let Some((aggressor, d2, strength)) = provoker {
            if x.reached_aggressor.is_some_and(|r| r != aggressor) {
                x.reached_aggressor = None;
            }
            let reach = w.parts(c).and_then(|p| p.state_in(w.spill())).and_then(|ws| longest_reach(data, ws));
            let in_reach = reach.is_some_and(|r| d2 <= r * r);
            if in_reach {
                x.reached_aggressor = Some(aggressor);
            }
            let broke_off = reach.is_some() && !in_reach && x.reached_aggressor == Some(aggressor);
            let favorable = npc::odds_favorable(govt.map_or(100.0, |g| g.max_odds), found.my_strength, strength);
            if favorable && !broke_off {
                npc::engage(w, data, i, npc, aggressor);
                return;
            }
            npc.mode = Some(NpcMode::Flee);
            return;
        }
        if x.reached_aggressor.is_some() && npc.aggressor.is_none() {
            x.reached_aggressor = None;
        }
        if matches!(npc.mode, Some(NpcMode::Attack | NpcMode::Flee)) {
            npc.mode = None;
            w.entities[i].c.target = Some(None);
        }
    } else {
        if provoker.is_some() {
            npc.mode = Some(NpcMode::Flee);
            return;
        }
        if npc.mode == Some(NpcMode::Flee) {
            npc.mode = None;
        }
    }
    let passing = x.passing_through == Some(true);
    if passing && !held && now >= npc.depart_at.unwrap() {
        npc.mode = Some(NpcMode::Depart);
        return;
    }
    // (inFormation: a fleet escort mines nothing. escorts-track hook)
    if ship.destroys_asteroids && !escorts::in_formation(w, &w.entities[i].c) {
        if let Some((mode, target)) = super::mine::choose_job(w, data, i, npc, x) {
            npc.mode = Some(mode);
            x.mine_target = Some(target);
            return;
        }
    }
    if matches!(npc.mode, Some(NpcMode::Mine | NpcMode::Scoop)) {
        npc.mode = None;
    }
    x.mine_target = None;
    let shuttle = ship.shuttles;
    let stops = if shuttle { shuttle_stops(w, data, govt) } else { trader_destinations(w, data, govt, held) };
    let is_stop = |u: Option<Uuid>| u.is_some_and(|u| stops.iter().any(|s| s.0 == u));
    match npc.mode {
        Some(NpcMode::Travel | NpcMode::Gate) => {
            if x.destination.is_none_or(|d| w.index_of(d).is_none())
                || (npc.mode == Some(NpcMode::Gate) && !is_stop(x.destination)) {
                npc.mode = None;
            }
        }
        Some(NpcMode::Dwell) if now >= x.until.unwrap_or(0.0) => {
            x.boarded = None; // clearPlunderRecord
            if shuttle && x.lane_end == x.destination && !held && !passing {
                npc.mode = Some(NpcMode::Depart);
                return;
            } else if shuttle {
                if is_stop(x.lane_end) {
                    std::mem::swap(&mut x.destination, &mut x.lane_end);
                    npc.mode = Some(NpcMode::Travel);
                } else {
                    npc.mode = None;
                }
            } else if !held && !passing {
                npc.mode = Some(NpcMode::Depart);
                return;
            } else {
                x.destination = pick_planet(w, data, &stops, x.destination);
                npc.mode = travel_or_depart(data, w, x.destination, held);
            }
        }
        _ => {}
    }
    if npc.mode.is_none() {
        if shuttle && is_stop(x.destination) && is_stop(x.lane_end) {
            npc.mode = Some(NpcMode::Travel);
        } else {
            x.destination = pick_planet(w, data, &stops, None);
            x.lane_end = match x.destination {
                Some(d) if shuttle => Some(shuttle_lane_end(w, data, &stops, d)),
                _ => None,
            };
            npc.mode = travel_or_depart(data, w, x.destination, held);
        }
    }
}

// ------------------------------------------------------------ AI 3

/// AI 3's gate (a gövt that prefers hypergates): the nearest working one.
pub fn warship_gate(w: &World, data: &Data, govt: Option<&GovtInfo>, position: Position) -> Option<Uuid> {
    if !govt.is_some_and(|g| g.prefers_gates && !g.no_gates) {
        return None;
    }
    let mut stops = trader_destinations(w, data, govt, false);
    stops.retain(|s| info(data, s).working_gate);
    nearest_planet(data, &stops, position)
}

/// AI 3's plunder run, once nothing is left to fight. Returns whether the
/// ship boards (the decision is done).
pub fn plunder_run(data: &Data, npc: &mut Npc, x: &mut NpcExtra, plunderable: &[(Uuid, f64)]) -> bool {
    if !plunderable.is_empty() {
        let keep = npc.mode == Some(NpcMode::Board)
            && x.board_target.is_some_and(|t| plunderable.iter().any(|(u, _)| *u == t));
        if !keep {
            x.board_until = None;
            x.board_target = npc::choose_nearest(data, plunderable);
        }
        npc.mode = Some(NpcMode::Board);
        return true;
    }
    if npc.mode == Some(NpcMode::Board) {
        npc.mode = None;
        x.board_target = None;
        x.board_until = None;
    }
    false
}

// ------------------------------------------------------------ AI 4

/// `case 4`. `hostiles`: the scan's; `buzz`: buzzOthers, `pilots`:
/// scanCandidates (when it scans); `foes`: whom `isPlayerFoe` holds for.
#[allow(clippy::too_many_arguments)]
pub fn interceptor(w: &mut World, data: &Data, i: usize, npc: &mut Npc, x: &mut NpcExtra, found: &Found,
    hostiles: &[(Uuid, f64)], buzz: &[(Uuid, f64)], pilots: &[(Uuid, f64)], foes: &[Uuid], scans: bool) {
    let now = w.time.time;
    let held = x.system_hold.is_some();
    let position = w.entities[i].c.movement.unwrap().position;
    if x.destination.is_none_or(|d| w.index_of(d).is_none()) {
        x.destination = nearest_planet(data, &landing_destinations(w, data), position);
        npc.waypoint = None;
    }
    let home = x.destination.and_then(|d| w.get(d)).and_then(|e| e.c.movement.as_ref()).map(|ms| ms.position);
    let range2 = INTERCEPTOR_ENGAGE_RANGE * INTERCEPTOR_ENGAGE_RANGE;
    let mut engageable: Vec<(Uuid, f64)> = hostiles.iter().copied().filter(|&(u, d2)| {
        d2 <= range2 || home.is_some_and(|h| w.get(u).and_then(|e| e.c.movement.as_ref())
            .is_some_and(|ms| ms.position.subtract(h.v).v.length_squared() <= range2))
    }).collect();
    if found.armed {
        engageable.extend(found.aggressor.map(|(u, d2, _)| (u, d2)));
        // (missions-track hook)
        engageable.extend(found.sworn.filter(|s| found.aggressor.is_none_or(|a| a.0 != s.0)).map(|(u, d2, _)| (u, d2)));
    }
    npc::player_first(&mut engageable, foes, |_| true);
    if let Some(chosen) = npc::choose_nearest(data, &engageable) {
        x.scan_target = None;
        x.scan_sat_on = None;
        npc::engage(w, data, i, npc, chosen);
        return;
    }
    if npc.mode == Some(NpcMode::Attack) {
        npc.mode = None;
        w.entities[i].c.target = Some(None);
    }
    let passing = x.passing_through == Some(true);
    // (fleetEscort: it scans nobody. escorts-track hook)
    if scans && !escorts::in_formation(w, &w.entities[i].c) {
        let civil = |l: &[(Uuid, f64)]| -> Vec<(Uuid, f64)> {
            l.iter().copied().filter(|(u, _)| !hostiles.iter().any(|(h, _)| h == u)).collect()
        };
        let mask = w.entities[i].c.govt.map_or(0, |g| data.govts[g as usize].scan_mask);
        let may_hold = held || !passing || now < npc.depart_at.unwrap();
        let choice = scan::choose_scan_target(w, data, x.scan_target, x.scan_last, &civil(pilots), &civil(buzz), mask,
            may_hold, x.scan_sat_on);
        if let Some((target, sit)) = choice {
            npc.mode = Some(NpcMode::Scan);
            if x.scan_target != Some(target) {
                x.scan_sat_on = None;
            }
            x.scan_target = Some(target);
            if sit {
                x.scan_last = Some(target);
            }
            return;
        }
    }
    if npc.mode == Some(NpcMode::Scan) {
        npc.mode = None;
    }
    x.scan_target = None;
    if x.scan_sat_on != x.scan_last {
        x.scan_sat_on = None;
    }
    if !held && passing && now >= npc.depart_at.unwrap() {
        npc.mode = Some(NpcMode::Depart);
        return;
    }
    npc.mode = Some(NpcMode::Patrol);
    if home.is_none() {
        if npc.waypoint.is_none() {
            npc.waypoint = Some(npc::random_waypoint(w));
        }
        return;
    }
    npc.waypoint = None;
}

// ------------------------------------------------------------ StellarDefender

/// `defenderDecision`: a stellar's defence ship fights its aggressor, else
/// the nearest of its assigned demander and their flock, else those of any
/// demander of its stellar; with nobody to fight it flies home. (Without
/// players the fleet record holds no demanders: crate::systems::encounters.)
pub fn defender(w: &mut World, data: &Data, i: usize, npc: &mut Npc, x: &mut NpcExtra,
    d: crate::systems::encounters::StellarDefender) {
    let uuid = w.entities[i].uuid;
    let position = w.entities[i].c.movement.unwrap().position;
    let chosen = d.player.and_then(|player| {
        let mut live: Vec<(Uuid, f64)> = Vec::new();
        for &oi in &w.kinds.ships {
            let o = &w.entities[oi as usize];
            let (Some(ship), Some(om)) = (o.c.ship, o.c.movement.as_ref()) else { continue };
            if o.uuid == uuid || data.ship_ai[ship as usize].untargetable || o.c.disabled.is_some()
                || o.c.exploding.is_some()
                || !crate::systems::cloak::is_targetable(w.group::<crate::groups::ShipStatus>(&o.c)
                    .and_then(|s| s.cloak_active.as_ref()), None) {
                continue;
            }
            live.push((o.uuid, om.position.subtract(position.v).v.length_squared()));
        }
        if npc.aggressor.is_some_and(|a| w.index_of(a).is_none()) {
            npc.aggressor = None;
        }
        if let Some(a) = npc.aggressor.filter(|a| live.iter().any(|(u, _)| u == a)) {
            return Some(a);
        }
        let of = |root: Uuid| {
            live.iter().copied().filter(|&(u, _)| u == root || npc::is_in_flock(w, u, root)).collect::<Vec<_>>()
        };
        npc::choose_nearest(data, &of(player)).or_else(|| { // player track: any demander of its stellar
            let g = w.get(d.planet).and_then(|e| w.group::<crate::groups::WorldEntityState>(&e.c))?;
            let mut any: Vec<(Uuid, f64)> = Vec::new();
            for &r in crate::systems::encounters::demanders(w, g) {
                any.extend(of(r).into_iter().filter(|(u, _)| !any.iter().any(|a| a.0 == *u)).collect::<Vec<_>>());
            }
            npc::choose_nearest(data, &any)
        })
    });
    if let Some(chosen) = chosen {
        npc::engage(w, data, i, npc, chosen);
        return;
    }
    // holdAtHome
    w.entities[i].c.target = Some(None);
    x.destination = Some(d.planet);
    if !matches!(npc.mode, Some(NpcMode::Dwell | NpcMode::Travel)) {
        npc.mode = Some(NpcMode::Travel);
    }
}

/// `a` before `b` in JS string order.
pub(super) fn before(data: &Data, a: Uuid, b: Uuid) -> bool {
    data.uuid_cmp(a, b) == Ordering::Less
}

#[cfg(test)]
mod tests {
    use super::*;

    /// npc_shuttle_test.ts "turns 70 px along its lane".
    #[test]
    fn turn_point() {
        let stop = Position::new(100.0, 0.0);
        let p = shuttle_turn_point(stop, Some(Position::new(1100.0, 0.0)), Position::new(0.0, 0.0));
        assert_eq!((p.x(), p.y()), (170.0, 0.0));
        // Half a short lane; toward the ship with no lane; the stop itself.
        let p = shuttle_turn_point(stop, Some(Position::new(200.0, 0.0)), Position::new(0.0, 0.0));
        assert_eq!((p.x(), p.y()), (150.0, 0.0));
        let p = shuttle_turn_point(stop, None, Position::new(100.0, 500.0));
        assert_eq!((p.x(), p.y()), (100.0, 70.0));
        assert_eq!(shuttle_turn_point(stop, Some(stop), stop), stop);
    }
}
