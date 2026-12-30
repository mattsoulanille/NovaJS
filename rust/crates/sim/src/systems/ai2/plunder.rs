//! An NPC warship's plunder of a hulk (gövt Flags 0x1000):
//! npc/npc_plunder_board.ts NpcPlunderBoardSystem (the dock, the capture
//! roll, `captureHulk`), encounters/boarding_plugin.ts
//! NpcHulkCapturedSystem (`clearHostilityToward`, `reassignCapturedWing`),
//! ship/boarding_component.ts's capture odds. A pilot's hulk (Credits,
//! takeCargo, letGo): crate::systems::player::plunder.

use super::{assist::repaired_armor, scan::npcs_in_mode, Boarded};
use crate::components::*;
use crate::data::Data;
use crate::events::Event;
use crate::groups::{Group, NpcExtra};
use crate::systems::{combat, npc};
use crate::world::{Uuid, World};
use detmath as m;

const NPC_PLUNDER_DOCK_MS: f64 = 5000.0;
pub const NPC_PLUNDER_SEEK_RANGE: f64 = 4000.0;
pub const NPC_BOARD_APPROACH_SPEED: f64 = 32.0;
pub const NPC_BOARD_REACH: f64 = 8.0;
const NPC_BOARD_STOP_SPEED: f64 = 40.0;
const NPC_BOARD_HOLD_REACH: f64 = 2.0 * NPC_BOARD_REACH;

/// `npcBoardArrived` (reach NPC_BOARD_REACH) / `npcBoardDocked`
/// (NPC_BOARD_HOLD_REACH).
fn alongside(boarder: &MovementState, hulk: &MovementState, reach: f64) -> bool {
    hulk.position.subtract(boarder.position.v).v.length_squared() <= reach * reach
        && hulk.velocity.subtract(boarder.velocity).length_squared() <= NPC_BOARD_STOP_SPEED * NPC_BOARD_STOP_SPEED
}

// ------------------------------------------------------------ odds

const CAPTURE_ODDS_BY_CREW_RATIO: [(f64, f64); 11] = [(0.0, 0.0), (0.2, 0.12), (0.25, 0.12), (0.5, 0.165),
    (2.0 / 3.0, 0.18), (1.0, 0.20), (2.0, 0.32), (5.0, 0.60), (6.0, 0.70), (7.0, 0.80), (10.0, 1.10)];
const CAPTURE_CHANCE_MIN: f64 = 0.01;
const CAPTURE_CHANCE_MAX: f64 = 0.75;
const CAPTURE_ODDS_SPREAD_POINTS: f64 = 5.0;

/// `captureOddsCentre`.
fn capture_odds_centre(attacker: f64, defender: f64) -> f64 {
    let t = &CAPTURE_ODDS_BY_CREW_RATIO;
    if attacker <= 0.0 {
        return 0.0;
    }
    if defender <= 0.0 {
        return t[t.len() - 1].1;
    }
    let ratio = attacker / defender;
    for i in 1..t.len() {
        let (r1, odds1) = t[i];
        if ratio <= r1 {
            let (r0, odds0) = t[i - 1];
            return m::js_max(CAPTURE_CHANCE_MIN, odds0 + (odds1 - odds0) * (ratio - r0) / (r1 - r0));
        }
    }
    t[t.len() - 1].1
}

/// `boardCaptureOdds` (no bonus points).
pub fn board_capture_odds(attacker: f64, defender: f64, draw: u32) -> f64 {
    capture_odds(attacker, defender, draw, 0.0)
}

/// `boardCaptureOdds`.
pub fn capture_odds(attacker: f64, defender: f64, draw: u32, bonus: f64) -> f64 { // player-track hook: `bonus`
    let centre = m::round(capture_odds_centre(attacker, defender) * 100.0);
    if centre <= 0.0 {
        return 0.0;
    }
    let floor = m::round(CAPTURE_CHANCE_MIN * 100.0);
    let cap = m::round(CAPTURE_CHANCE_MAX * 100.0);
    let spread = m::js_max(0.0, m::js_min(CAPTURE_ODDS_SPREAD_POINTS, centre - floor));
    let odds = centre - spread + (draw % (2.0 * spread + 1.0) as u32) as f64;
    m::js_min(cap, odds + m::js_max(0.0, bonus.floor()))
}

/// reputation/hail.ts `hashString` (FNV-1a over UTF-16 units).
pub fn hash_string(s: &str) -> u32 {
    s.encode_utf16().fold(0x811c_9dc5u32, |h, u| (h ^ u as u32).wrapping_mul(0x0100_0193))
}

/// reputation/hail.ts `avalanche`.
pub fn avalanche(mut h: u32) -> u32 {
    h ^= h >> 16;
    h = h.wrapping_mul(0x85eb_ca6b);
    h ^= h >> 13;
    h = h.wrapping_mul(0xc2b2_ae35);
    h ^ (h >> 16)
}

/// npc_plunder.ts `npcCaptureOdds`.
fn npc_capture_odds(data: &Data, boarder: Uuid, hulk: Uuid, crew: f64, hulk_crew: f64, roll: f64) -> f64 {
    let bits = (roll * 4294967296.0).floor() as u32;
    let key = format!("npc-capture:odds:{}:{}:{}", data.format_uuid(boarder), data.format_uuid(hulk), bits);
    board_capture_odds(crew, hulk_crew, avalanche(hash_string(&key)))
}

// ------------------------------------------------------------ the boarding

/// TS `NpcPlunderBoardSystem`.
pub fn npc_plunder_board_system(w: &mut World, data: &Data) {
    let now = w.time.time;
    for (uuid, i) in npcs_in_mode(w, data, NpcMode::Board) {
        let c = &w.entities[i].c;
        let n = w.parts(c).unwrap().npc.unwrap();
        let mut x = super::extra_copy(w, c);
        let end = |w: &mut World, mut n: Npc, mut x: NpcExtra| {
            n.mode = None;
            x.board_target = None;
            x.board_until = None;
            npc::set_npc(w, i, n);
            super::save_extra(w, i, &x);
        };
        let prize = x.board_target.and_then(|t| w.index_of(t));
        let (Some(pi), Some(bm)) = (prize, c.movement) else {
            end(w, n, x);
            continue;
        };
        let pc = &w.entities[pi].c;
        let Some(pm) = pc.movement.filter(|_| pc.disabled.is_some()) else {
            end(w, n, x);
            continue;
        };
        if super::extra(w, pc).and_then(|p| p.boarded).is_some_and(|b| b.plundered == Some(true)) {
            end(w, n, x);
            continue;
        }
        let Some(until) = x.board_until else {
            if alongside(&bm, &pm, NPC_BOARD_REACH) {
                x.board_until = Some(now + NPC_PLUNDER_DOCK_MS);
                super::save_extra(w, i, &x);
            }
            continue;
        };
        if !alongside(&bm, &pm, NPC_BOARD_HOLD_REACH) {
            x.board_until = None;
            super::save_extra(w, i, &x);
            continue;
        }
        if now < until {
            continue;
        }
        w.group_or_insert::<NpcExtra>(pi).boarded =
            Some(Boarded { boarder: uuid, active: Some(false), plundered: Some(true), taken: Default::default() });
        let prize_uuid = w.entities[pi].uuid;
        // (Any ship with Credits: an npc that holds missions may have them.)
        if crate::systems::missions::credits_mut(w, pi).is_some() { // player-track, missions-track hook
            let (mut n, mut x) = (n, x);
            n.mode = None;
            x.board_target = None;
            x.board_until = None;
            crate::systems::player::plunder::rob(w, data, i, pi, &mut n, &mut x); // player-track hook
            npc::set_npc(w, i, n);
            super::save_extra(w, i, &x);
            continue;
        }
        let roll = w.rng.next();
        let captor_govt = w.entities[i].c.govt;
        let pc = &w.entities[pi].c;
        let crew = |c: &Components| c.ship.map_or(0.0, |s| data.ship_ai[s as usize].crew);
        // capturable: not a pilot's, not a derelict's (isDerelict).
        let odds = if captor_govt.is_some() && pc.player.is_none() && !pc.govt.is_some_and(|g| data.govts[g as usize].starts_disabled) {
            npc_capture_odds(data, uuid, prize_uuid, crew(&w.entities[i].c), crew(pc), roll)
        } else {
            0.0
        };
        if captor_govt.is_some() && roll * 100.0 < odds {
            capture_hulk(w, data, pi, captor_govt);
            w.events.push(Event::NpcHulkCaptured { prize: prize_uuid });
        }
        end(w, n, x);
    }
}

/// `captureHulk`.
fn capture_hulk(w: &mut World, data: &Data, pi: usize, captor_govt: Option<u16>) {
    let uuid = w.entities[pi].uuid;
    let mut x = super::extra_copy(w, &w.entities[pi].c);
    let old = w.parts(&w.entities[pi].c).and_then(|p| p.npc);
    let c = &mut w.entities[pi].c;
    c.govt = captor_govt;
    if let (Some(a), Some(s)) = (c.armor.as_mut(), c.ship) {
        let f = data.ship_disable_fraction[s as usize];
        if combat::is_below_disable_threshold(a, f) {
            a.current = repaired_armor(a.max, f);
        }
    }
    if let Some(s) = c.shield.as_mut() {
        s.current = m::js_max(s.min, m::js_min(s.max, 0.0));
    }
    c.disabled = None;
    if c.target.is_some() {
        c.target = Some(None);
    }
    // FiringGroupComponent {group: prizeUuid}: no govt.
    c.firing_group = Some(uuid);
    c.firing_group_govt = None;
    crate::systems::escorts::leave_formation(w, pi); // escorts-track hook
    if let Some(old) = old {
        npc::set_npc(w, pi, Npc { ai_type: old.ai_type, mode: None, waypoint: None, next_decision: Some(0.0),
            depart_at: old.depart_at, depart_heading: None, aggressor: None, aggressor_since: None });
        // The fresh NpcState drops every other key; the components stay.
        x = NpcExtra { assisting: x.assisting, choose_random_target: x.choose_random_target, follow: x.follow,
            shoot_all_weapons: x.shoot_all_weapons, ..NpcExtra::EMPTY };
    }
    x.boarded = None;
    x.hulk = None; // the DisabledComponent is gone
    x.system_hold = None;
    super::save_extra(w, pi, &x);
}

/// TS `NpcHulkCapturedSystem` (NpcHulkCapturedEvent handler).
pub fn npc_hulk_captured_system(w: &mut World, data: &Data, prize: Uuid) {
    clear_hostility_toward(w, prize);
    reassign_captured_wing(w, data, prize);
}

/// encounters/boarding_plugin.ts `clearHostilityToward`.
pub(crate) fn clear_hostility_toward(w: &mut World, prize: Uuid) {
    crate::systems::player::aggression::forget_aggressor(w, prize); // player-track hook
    // (In uuid order: each write is to its own ship.)
    for k in 0..w.kinds.ships.len() {
        let i = w.kinds.ships[k] as usize;
        let c = &w.entities[i].c;
        if w.entities[i].uuid == prize || c.kind == Kind::Removed {
            continue;
        }
        let Some(mut n) = w.parts(c).and_then(|p| p.npc) else { continue };
        if n.aggressor == Some(prize) {
            n.aggressor = None;
        }
        if c.target == Some(Some(prize)) {
            w.entities[i].c.target = Some(None);
            if n.mode == Some(NpcMode::Attack) {
                n.mode = None;
            }
            n.next_decision = Some(0.0);
        }
        npc::set_npc(w, i, n);
    }
}

/// `components.set(NpcComponent, fresh)` on ship `i`: every NpcState key only
/// the ai2 stage knows goes with the old state; the AI components stay.
fn fresh_npc(w: &mut World, i: usize, npc: Npc) {
    npc::set_npc(w, i, npc);
    if super::extra(w, &w.entities[i].c).is_some() {
        let x = super::extra_copy(w, &w.entities[i].c);
        super::save_extra(w, i, &NpcExtra { boarded: x.boarded, assisting: x.assisting, system_hold: x.system_hold,
            choose_random_target: x.choose_random_target, follow: x.follow, shoot_all_weapons: x.shoot_all_weapons,
            hulk: x.hulk, ..NpcExtra::EMPTY });
    }
}

/// encounters/boarding_plugin.ts `reassignCapturedWing`: the prize's bay
/// fighters shed their bay and fly out of the system; its wing elects the
/// strongest ship and forms up on it. Ships only: its shots in flight name it
/// too, and keep all of it. (PlayerEscort: refused.)
pub(crate) fn reassign_captured_wing(w: &mut World, data: &Data, prize: Uuid) {
    let mut wing: Vec<usize> = Vec::new();
    let mut fighters: Vec<usize> = Vec::new();
    for &i in &w.kinds.ships {
        let i = i as usize;
        let (uuid, c) = (w.entities[i].uuid, &w.entities[i].c);
        // (MovementPhysics comes with ShipDataComponent, a step after the
        // insertion.)
        if uuid == prize || c.kind == Kind::Removed || c.ship.is_none() || c.physics.is_none()
            || crate::systems::player_escorts::marker_of(w, c).is_some() { // player-escorts-track hook
            continue;
        }
        let e = crate::systems::escorts::escort_of(w, c);
        if e.and_then(|e| e.formation).is_some_and(|f| f.leader == prize) || c.firing_group == Some(prize)
            || c.owner == Some(prize) {
            let fighter = e.is_some_and(|e| e.bay_fighter.is_some()) || c.source == Some(prize);
            (if fighter { &mut fighters } else { &mut wing }).push(i);
        }
    }
    // (Each fighter's writes are to itself: their order cannot matter.)
    for i in fighters {
        let e = crate::systems::escorts::escort_mut(w, i);
        e.bay_fighter = None;
        e.returning = false;
        e.command = None;
        e.formation = None;
        let uuid = w.entities[i].uuid;
        let c = &mut w.entities[i].c;
        c.source = None;
        c.owner = None;
        c.hit_types = None;
        c.hurtbox = None;
        c.firing_group = Some(uuid);
        c.firing_group_govt = None;
        fresh_npc(w, i, Npc { ai_type: 3, mode: Some(NpcMode::Depart), waypoint: None, next_decision: None,
            depart_at: None, depart_heading: None, aggressor: None, aggressor_since: None });
    }
    if wing.is_empty() {
        return;
    }
    wing.sort_by(|&a, &b| data.uuid_cmp(w.entities[a].uuid, w.entities[b].uuid));
    let strength = |w: &World, i: usize| data.ship_ai[w.entities[i].c.ship.unwrap() as usize].strength;
    let mut leader = wing[0];
    for &i in &wing {
        if strength(w, i) > strength(w, leader) {
            leader = i;
        }
    }
    let leader = w.entities[leader].uuid;
    let mut slot = 0.0;
    for i in wing {
        w.entities[i].c.firing_group = Some(leader);
        w.entities[i].c.firing_group_govt = None;
        if w.entities[i].uuid == leader {
            crate::systems::escorts::leave_formation(w, i);
        } else {
            crate::systems::escorts::escort_mut(w, i).formation = Some(crate::systems::formation::Formation {
                leader, slot, rcs: None, carried: false, joining: false });
            slot += 1.0;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// boarding_component_test.ts / npc_plunder_test.ts values.
    #[test]
    fn odds() {
        assert_eq!(board_capture_odds(0.0, 5.0, 3), 0.0);
        assert_eq!(board_capture_odds(10.0, 0.0, 0), 75.0);
        // Even crews: 20 +- 5.
        for d in 0..11 {
            assert_eq!(board_capture_odds(10.0, 10.0, d), 15.0 + d as f64);
        }
        assert_eq!(board_capture_odds(10.0, 10.0, 11), 15.0);
        assert_eq!(hash_string(""), 0x811c_9dc5);
        assert_eq!(hash_string("a"), 0xe40c_292c);
    }
}
