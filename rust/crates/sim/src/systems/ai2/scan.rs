//! AI 4's contraband scans: npc/contraband_target.ts
//! `chooseScanTarget`, npc/contraband_scan.ts `ContrabandScanSystem`,
//! npc/contraband.ts `scansHere`.
//!
//! Only a pilot (LegalRecordsComponent) is scanned, found out (missions
//! track: crate::systems::contraband) and sat on; over any other ship an
//! interceptor only flies ("buzzes" it).

use super::decide::before;
use crate::components::{Components, Kind, NpcMode};
use crate::data::{Data, GovtInfo};
use crate::groups::{NpcExtra, ShipStatus};
use crate::systems::cloak::is_targetable;
use crate::systems::{contraband, npc, reputation};
use crate::world::{Uuid, World};

const CONTRABAND_SCAN_SEEK_RANGE: f64 = 3000.0;
const CONTRABAND_SCAN_RANGE: f64 = 150.0;
pub const CONTRABAND_BUZZ_RADIUS: f64 = 40.0;
pub const CONTRABAND_SIT_SPEED: f64 = 20.0;
pub const CONTRABAND_SIT_LEASH: f64 = 2.0 * CONTRABAND_SCAN_RANGE;

/// `scansHere` with local_law.ts `enforcesHere`.
pub fn scans_here(data: &Data, govt: Option<&GovtInfo>) -> bool {
    let Some(g) = govt else { return false };
    g.scan_mask & 0xffff != 0 && (g.attacks_player_if_criminal
        || data.ai2.system_owner.is_some_and(|o| npc::allied_either_way(g, &data.govts[o as usize])))
}

/// `buzzable`.
fn buzzable(w: &World, c: &Components) -> bool {
    c.kind != Kind::Removed && c.movement.is_some() && c.exploding.is_none()
        && is_targetable(w.group::<ShipStatus>(c).and_then(|s| s.cloak_active.as_ref()), None)
}

/// `chooseScanTarget`: whom to scan, or the ship to buzz next, and whether to
/// sit on it. One draw when it picks another to buzz.
#[allow(clippy::too_many_arguments)]
pub fn choose_scan_target(w: &mut World, data: &Data, current: Option<Uuid>, last: Option<Uuid>,
    players: &[(Uuid, f64)], others: &[(Uuid, f64)], mask: u32, may_hold: bool, sat_on: Option<Uuid>)
    -> Option<(Uuid, bool)> {
    let seek2 = CONTRABAND_SCAN_SEEK_RANGE * CONTRABAND_SCAN_SEEK_RANGE;
    let all: Vec<Uuid> = players.iter().chain(others)
        .filter(|(u, d2)| *d2 <= seek2 && w.get(*u).is_some_and(|e| buzzable(w, &e.c)))
        .map(|(u, _)| *u).collect();
    let alone = |u: Uuid| all.iter().all(|x| *x == u);
    if !players.is_empty() { // missions track
        let qualifying: Vec<(Uuid, f64)> = players.iter().copied().filter(|&(u, d2)| d2 <= seek2
            && w.get(u).is_some_and(|e| scannable(w, &e.c)
                && needs_scan(w, u, &e.c, &contraband::aboard(w, data, &e.c, mask)))).collect();
        let due = current.filter(|c| qualifying.iter().any(|q| q.0 == *c))
            .or_else(|| npc::choose_nearest(data, &qualifying));
        if let Some(due) = due {
            return Some((due, alone(due)));
        }
    }
    if !may_hold {
        return None;
    }
    let sittable = |w: &World, u: Uuid| players.iter().any(|p| p.0 == u) && w.get(u).is_some_and(|e|
        scannable(w, &e.c) && reputation::pilot_of(w, u, &e.c).is_some_and(|p| p.scanned.is_some()));
    let mut buzz: Vec<Uuid> = all.iter().copied().filter(|u| Some(*u) != last).collect();
    let next = match current.filter(|c| current != last && buzz.contains(c)) {
        None if !buzz.is_empty() => {
            buzz.sort_by(|a, b| data.uuid_cmp(*a, *b));
            Some(buzz[w.rng.below(buzz.len() as f64) as usize])
        }
        kept => kept,
    };
    if let Some(next) = next {
        return Some((next, alone(next) && sittable(w, next)));
    }
    let last = last.filter(|&l| sittable(w, l))?;
    let d2 = players.iter().find(|p| p.0 == last).unwrap().1;
    let sits = if current == Some(last) {
        // !flownOff
        !(sat_on == Some(last) && d2 > CONTRABAND_SIT_LEASH * CONTRABAND_SIT_LEASH)
    } else {
        current.is_none() && sat_on != Some(last)
    };
    sits.then_some((last, true))
}

/// `scannable`.
fn scannable(w: &World, c: &Components) -> bool {
    buzzable(w, c) && c.disabled.is_none()
}

/// `needsScan` of the pilot's ship `u`.
fn needs_scan(w: &World, u: Uuid, c: &Components, findings: &contraband::Findings) -> bool {
    match reputation::pilot_of(w, u, c).and_then(|p| p.scanned.as_ref()) {
        None => true,
        Some(s) => findings.items.iter().any(|i| !s.found.as_ref().is_some_and(|f| f.contains(i))),
    }
}

/// The scan of the pilot's ship at `t` by a ship of `govt`, near enough.
/// (Its ContrabandScanEvent is the display's.)
fn scan_pilot(w: &mut World, data: &Data, t: usize, govt: u16) {
    let e = &w.entities[t];
    if !reputation::has_records(w, e.uuid, &e.c) || !scannable(w, &e.c) {
        return;
    }
    let findings = contraband::aboard(w, data, &e.c, data.govts[govt as usize].scan_mask);
    if needs_scan(w, e.uuid, &e.c, &findings) {
        contraband::found(w, data, t, govt, findings);
    }
}

/// The NPCs in `mode`, by uuid string (JS order), as ContrabandScanSystem
/// and NpcPlunderBoardSystem visit them.
pub(super) fn npcs_in_mode(w: &World, data: &Data, mode: NpcMode) -> Vec<(Uuid, usize)> {
    let mut v: Vec<(Uuid, usize)> = Vec::new();
    for &i in &w.kinds.ships {
        let e = &w.entities[i as usize];
        if w.parts(&e.c).and_then(|p| p.npc.as_ref()).is_some_and(|n| n.mode == Some(mode)) {
            v.push((e.uuid, i as usize));
        }
    }
    v.sort_by(|a, b| if before(data, a.0, b.0) { std::cmp::Ordering::Less } else { std::cmp::Ordering::Greater });
    v
}

/// TS `ContrabandScanSystem`.
pub fn contraband_scan_system(w: &mut World, data: &Data) {
    let now = w.time.time;
    for (_, i) in npcs_in_mode(w, data, NpcMode::Scan) {
        let c = &w.entities[i].c;
        let mut n = w.parts(c).unwrap().npc.unwrap();
        let mut x: NpcExtra = super::extra_copy(w, c);
        let target = x.scan_target.and_then(|t| w.get(t)).filter(|t| buzzable(w, &t.c));
        let (Some(target), Some(_)) = (target, c.govt) else {
            // giveUp
            n.mode = None;
            x.scan_target = None;
            x.scan_sat_on = None;
            npc::set_npc(w, i, n);
            super::save_extra(w, i, &x);
            continue;
        };
        let Some(from) = c.movement.as_ref() else { continue };
        let d2 = from.position.subtract(target.c.movement.as_ref().unwrap().position.v).v.length_squared();
        if d2 > CONTRABAND_SCAN_RANGE * CONTRABAND_SCAN_RANGE {
            continue;
        }
        if !w.pilots.is_empty() { // missions-track hook
            let (t, govt) = (w.index_of(target.uuid).unwrap(), c.govt.unwrap());
            scan_pilot(w, data, t, govt);
        }
        if x.scan_target == x.scan_last {
            x.scan_sat_on = x.scan_target;
        } else if d2 <= CONTRABAND_BUZZ_RADIUS * CONTRABAND_BUZZ_RADIUS {
            x.scan_last = x.scan_target;
            x.scan_target = None;
            x.scan_sat_on = None;
            n.next_decision = Some(now);
            npc::set_npc(w, i, n);
        } else {
            continue;
        }
        super::save_extra(w, i, &x);
    }
}
