//! Who a player's side has fought, and what the NPCs make of it:
//! npc/aggression.ts and combat/aggression_plugin.ts (AggressionComponent),
//! npc/npc_targeting.ts `provoke` (an NPC that let a pilot go),
//! npc/stray_fire.ts, npc/piracy_police.ts.

use super::{is_player_side, plunder};
use crate::components::*;
use crate::data::{Data, GovtInfo};
use crate::events::Damaged;
use crate::groups::{NpcExtra, PlayerState};
use crate::systems::ai2;
use crate::systems::npc::{self, govt_disposition, Disposition};
use crate::systems::point_defense::same_flock;
use crate::world::{Uuid, World};
use detmath as m;
use serde_json::Value;

const AGGRESSION_WINDOW_MS: f64 = 30_000.0;
const AGGRESSION_DAMAGE_THRESHOLD: f64 = 50.0;

/// One entry of a player's AggressionComponent (Map aggressor -> entry).
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Entry {
    /// The player whose component holds it.
    pub victim: Uuid,
    pub aggressor: Uuid,
    pub at: f64,
    pub damage: f64,
    pub hostile: bool,
}

/// The AggressionComponent `v` of the player `w.entities[i]`, called `name`. An aggressor may have left:
/// his entry stays until it lapses.
pub(crate) fn parse(v: &Value, name: &str, data: &Data, w: &mut World, i: usize) -> Result<(), String> {
    let victim = w.entities[i].uuid;
    for e in crate::scene::pairs(v, "AggressionComponent")? {
        let bad = || format!("{}: AggressionComponent {}", name, e);
        let aggressor = e[0].as_str().and_then(|s| data.parse_uuid(s)).ok_or_else(bad)?;
        let num = |k: &str| e[1][k].as_f64().ok_or_else(bad);
        w.aggression.push(Entry { victim, aggressor, at: num("at")?, damage: num("damage")?, hostile: e[1]["hostile"].as_bool().ok_or_else(bad)? });
    }
    w.group_mut::<PlayerState>(i).expect("a player").aggression = Some(true);
    Ok(())
}

/// `isRecentAggressor(player.AggressionComponent, aggressor, now)`.
#[inline]
pub fn is_recent_aggressor(w: &World, player: Uuid, aggressor: Uuid) -> bool {
    let now = w.time.time;
    w.aggression.iter().any(|a| a.victim == player && a.aggressor == aggressor && a.hostile
        && now - a.at < AGGRESSION_WINDOW_MS)
}

/// `applyAggression(victim, aggressor, now, {damage, deliberate})`.
pub fn apply_aggression(w: &mut World, victim: usize, aggressor: Uuid, damage: f64, deliberate: bool) {
    let uuid = w.entities[victim].uuid;
    if w.entities[victim].c.player.is_none() || uuid == aggressor {
        return;
    }
    w.group_mut::<PlayerState>(victim).expect("a player").aggression = Some(true);
    let now = w.time.time;
    let k = w.aggression.iter().position(|a| a.victim == uuid && a.aggressor == aggressor).unwrap_or_else(|| {
        w.aggression.push(Entry { victim: uuid, aggressor, at: now, damage: 0.0, hostile: false });
        w.aggression.len() - 1
    });
    let e = &mut w.aggression[k];
    e.at = now;
    if deliberate {
        e.hostile = true;
    } else if damage > 0.0 {
        e.damage += damage;
        if e.damage >= AGGRESSION_DAMAGE_THRESHOLD {
            e.hostile = true;
        }
    }
}

/// `components.get(AggressionComponent)?.delete(aggressor)` of `player` (the
/// component stays, maybe empty).
pub fn forget(w: &mut World, player: Uuid, aggressor: Uuid) {
    w.aggression.retain(|a| !(a.victim == player && a.aggressor == aggressor));
}

/// The AggressionComponents' part of boarding_plugin.ts
/// `clearHostilityToward`.
pub fn forget_aggressor(w: &mut World, prize: Uuid) {
    w.aggression.retain(|a| a.aggressor != prize || a.victim == prize);
}

/// aggression_plugin.ts `hitDamage`.
pub fn hit_damage(ev: &Damaged) -> f64 {
    m::js_max(0.0, ev.damage.shield * ev.scale) + m::js_max(0.0, ev.damage.armor * ev.scale)
}

/// TS `AggressionDamageSystem` (DamagedEvent handler; Ship, ControlledBy).
pub fn aggression_damage_system(w: &mut World, target: Uuid, ev: &Damaged) {
    let Some(i) = w.index_of(target) else { return };
    if w.entities[i].c.player.is_none() || w.entities[i].c.ship.is_none() {
        return;
    }
    // damagerRoot.
    let Some(aggressor) = w.get(ev.damager).and_then(|e| e.c.firing_group.or(e.c.source)) else { return };
    if same_flock(w, aggressor, target) {
        return;
    }
    let dealt = hit_damage(ev);
    if dealt <= 0.0 {
        return;
    }
    let targeting_us = w.get(aggressor).is_some_and(|e| e.c.target == Some(Some(target)));
    if !targeting_us && !is_player_side(w, aggressor) {
        return;
    }
    apply_aggression(w, i, aggressor, dealt, targeting_us);
}

/// TS `AggressionSweepSystem`.
pub fn aggression_sweep_system(w: &mut World) {
    if !super::any(w) {
        return;
    }
    let now = w.time.time;
    w.aggression.retain(|a| !(now - a.at >= AGGRESSION_WINDOW_MS));
    for k in 0..w.kinds.ships.len() {
        let i = w.kinds.ships[k] as usize;
        let uuid = w.entities[i].uuid;
        if w.group::<PlayerState>(&w.entities[i].c).is_some_and(|p| p.aggression == Some(true))
            && !w.aggression.iter().any(|a| a.victim == uuid) {
            w.group_mut::<PlayerState>(i).unwrap().aggression = None;
        }
    }
}

// ------------------------------------------------------------ pacified NPCs

/// The NPC's `pacifiedFrom`.
#[inline]
pub fn pacified_from(w: &World, c: &Components) -> Option<Uuid> {
    ai2::extra(w, c).and_then(|x| x.pacified_from)
}

/// npc_targeting.ts `provoke` on the NPC `i`, where players are about: one
/// that let `source`'s pilot go takes it up again.
pub fn provoke_at(w: &mut World, i: usize, source: Uuid, now: f64) {
    let Some(p) = pacified_from(w, &w.entities[i].c) else {
        let slot = w.entities[i].c.parts.expect("NPC parts");
        return npc::provoke(w.ship_parts.get_mut(slot).npc.as_mut().expect("an NPC"), source, now);
    };
    let mut n = *npc::npc_of(w, &w.entities[i].c).expect("an NPC");
    // (Not alreadyProvoked: pacifiedFrom is defined.)
    if n.aggressor != Some(source) || n.aggressor_since.is_none() {
        n.aggressor_since = Some(now);
    }
    n.aggressor = Some(source);
    if p == source || super::flock_player(w, source) == Some(p) {
        let mut x = ai2::extra_copy(w, &w.entities[i].c);
        x.pacified_from = None;
        ai2::save_extra(w, i, &x);
        if n.mode == Some(NpcMode::Depart) {
            n.mode = None;
        }
    }
    npc::set_npc(w, i, n);
}

// ------------------------------------------------------------ stray fire

const STRAY_GAP_MS: f64 = 1_200.0;

fn clear_stray(x: &mut NpcExtra) {
    x.stray_from = None;
    x.stray_times = None;
}

/// NpcAggressionSystem's stray clause for the NPC `i`, where players are
/// about: whether the hit provokes it. An aimed one does (and stops the
/// clock); a stray only from a player's side that keeps at it.
pub fn stray_or_aimed(w: &mut World, i: usize, ai_type: i16, source: Uuid, attack: bool, ev: &Damaged) -> bool {
    let from = ai2::extra(w, &w.entities[i].c).and_then(|x| x.stray_from);
    if attack {
        if from == Some(source) {
            let mut x = ai2::extra_copy(w, &w.entities[i].c);
            clear_stray(&mut x);
            ai2::save_extra(w, i, &x);
        }
        return true;
    }
    if !is_player_side(w, source) {
        return false;
    }
    // strayHitDamage, strayProvokes.
    let dealt = m::js_max(m::js_max(0.0, ev.damage.shield * ev.scale), ev.damage.armor * ev.scale);
    if dealt <= 0.0 {
        return false;
    }
    let now = w.time.time;
    let mut x = ai2::extra_copy(w, &w.entities[i].c);
    let start = match x.stray_times {
        Some([start, last]) if from == Some(source) && now - last <= STRAY_GAP_MS => start,
        _ => now,
    };
    let provokes = now - start >= if ai_type == 3 { 3_700.0 } else { 6_500.0 };
    if provokes {
        clear_stray(&mut x);
    } else {
        x.stray_from = Some(source);
        x.stray_times = Some([start, now]);
    }
    ai2::save_extra(w, i, &x);
    provokes
}

// ------------------------------------------------------------ the police

/// piracy_police.ts `policeDefendVictim`.
fn police_defend(police: &GovtInfo, victim: Option<&GovtInfo>, attacker: Option<&GovtInfo>) -> bool {
    if attacker.is_some_and(|a| npc::allied_either_way(police, a)) {
        return false;
    }
    if victim.is_some_and(|v| npc::allied_either_way(police, v)) {
        return true;
    }
    if !police.attacks_player_if_criminal || victim.is_some_and(|v| v.ignored_by_other_nosy) {
        return false;
    }
    govt_disposition(Some(police), victim) != Disposition::Enemy
}

/// `piracyWitnesses`: the police that see a player's side attack `victim`,
/// as entity indices.
pub fn piracy_witnesses(w: &World, data: &Data, victim: Uuid, attacker: Uuid) -> Vec<usize> {
    let Some(ae) = w.get(attacker) else { return Vec::new() };
    let govt = |c: &Components| c.govt.map(|g| &data.govts[g as usize]);
    let (attacker_govt, victim_govt) = (govt(&ae.c), w.get(victim).and_then(|e| govt(&e.c)));
    w.kinds.ships.iter().map(|&i| i as usize).filter(|&i| {
        let e = &w.entities[i];
        npc::npc_of(w, &e.c).is_some_and(|n| n.ai_type == 4) && e.c.movement.is_some() && e.uuid != victim
            && e.uuid != attacker && e.c.disabled.is_none()
            && !crate::systems::escorts::commanded(w, &e.c)
            && govt(&e.c).is_some_and(|p| police_defend(p, victim_govt, attacker_govt))
            && super::flock_player_of(w, e.uuid, &e.c).is_none()
    }).collect()
}

/// let_go.ts `letGo`: NPC `i` is done with `player`. `n`, `x`: its state,
/// which the caller writes back.
pub fn let_go(w: &mut World, i: usize, n: &mut Npc, x: &mut NpcExtra, player: Uuid) {
    npc::forget_hit_facts();
    x.pacified_from = Some(player);
    if n.aggressor.is_some_and(|a| a == player || crate::systems::point_defense::is_in_flock(w, a, player)) {
        n.aggressor = None;
    }
    let c = &mut w.entities[i].c;
    if n.mode == Some(NpcMode::Attack) && c.target == Some(Some(player)) {
        n.mode = None;
        c.target = Some(None);
    }
    if plunder::leaves_when_letting_go(w, i, x) {
        n.mode = Some(NpcMode::Depart);
        let c = &mut w.entities[i].c;
        if c.target.is_some() {
            c.target = Some(None);
        }
        x.board_target = None;
        x.board_until = None;
        x.mine_target = None;
        x.scan_target = None;
        x.scan_sat_on = None;
    }
    let ship = w.entities[i].uuid;
    forget(w, player, ship);
}
