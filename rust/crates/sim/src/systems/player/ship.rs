//! What a pilot does with the ship itself: the target keys
//! (combat/target_plugin.ts ChooseTarget), the cloak (ship/cloak_plugin.ts
//! CloakControlSystem), self destruct (encounters/disabled_plugin.ts), the
//! debug keys (pilot/debug_cheat_plugin.ts) and bombs (ship/bomb_plugin.ts).

use super::key;
use crate::components::*;
use crate::data::Data;
use crate::events::Event;
use crate::groups::{CloakActive, PlayerState, ShipStatus};
use crate::systems::point_defense::is_in_flock;
use crate::systems::{cloak, hostility};
use crate::tables::GameTables;
use crate::world::{Uuid, World};
use detmath as m;

const DEBUG_CREDITS_GRANT: f64 = 1_000_000.0;

fn controls(w: &World, uuid: Uuid) -> Option<(usize, super::Controls)> {
    let i = w.index_of(uuid)?;
    Some((i, w.group::<PlayerState>(&w.entities[i].c)?.controls?))
}

/// TS `DebugCheatSystem` (ShipControlEvent handler).
pub fn debug_cheat_system(w: &mut World, uuid: Uuid) {
    let Some((i, keys)) = controls(w, uuid) else { return };
    if keys.started(key::DEBUG_GIVE_CREDITS) {
        if let Some(c) = w.group_mut::<PlayerState>(i).and_then(|p| p.credits.as_mut()) {
            *c += DEBUG_CREDITS_GRANT;
        }
    }
    if keys.started(key::DEBUG_CLEAR_RECORD) { // missions-track hook
        if let Some(r) = w.pilots.iter_mut().find(|p| p.uuid == uuid).and_then(|p| p.records.as_mut()) {
            r.clear();
            crate::systems::npc::forget_hit_facts();
        }
    }
}

/// cloak_plugin.ts `cloakToggleLocked`.
fn toggle_locked(a: Option<&CloakActive>, now: f64) -> bool {
    const CLOAKING_LOCK_MS: f64 = 730.0;
    const DECLOAKING_LOCK_MS: f64 = 1460.0;
    let Some((active, since)) = a.and_then(|a| Some((a.active, a.since?))) else { return false };
    let age = now - since;
    !(age < 0.0) && age < if active { CLOAKING_LOCK_MS } else { DECLOAKING_LOCK_MS }
}

/// TS `CloakControlSystem` (ShipControlEvent handler).
pub fn cloak_control_system(w: &mut World, uuid: Uuid) {
    let Some((i, keys)) = controls(w, uuid) else { return };
    if !keys.started(key::CLOAK) {
        return;
    }
    let now = w.time.time;
    let c = &w.entities[i].c;
    let Some(st) = w.group::<ShipStatus>(c) else { return };
    let Some(cap) = st.cloak.filter(|k| k.can_cloak) else { return };
    let was = st.cloak_active;
    if c.disabled.is_some() || toggle_locked(was.as_ref(), now) {
        return;
    }
    let next = !was.is_some_and(|a| a.active);
    w.group_mut::<ShipStatus>(i).unwrap().cloak_active =
        Some(CloakActive { active: next, held: was.and_then(|a| a.held), since: Some(now) });
    crate::outbox::player_sound(w, uuid, if next { cloak::CLOAK_ON_SOUND } else { cloak::CLOAK_OFF_SOUND });
    if next && cap.drops_shields_on_activate {
        if let Some(s) = w.entities[i].c.shield.as_mut() {
            s.current = s.min;
        }
    }
}

/// TS `ChooseTargetSystem` (ShipControlEvent handler).
pub fn choose_target_system(w: &mut World, data: &Data, uuid: Uuid) {
    let Some((me, keys)) = controls(w, uuid) else { return };
    if !keys.started(key::ESCORT_TARGET | key::NEAREST_TARGET | key::NEXT_TARGET) {
        return;
    }
    let c = &w.entities[me].c;
    let (Some(target), Some(index)) = (c.target, w.group::<PlayerState>(c).and_then(|p| p.target_index)) else { return };
    let Some(ms) = c.movement.as_ref() else { return };
    let scanner = w.group::<ShipStatus>(c).and_then(|s| s.cloak_scanner).map(|s| s.targets_cloaked);
    // TargetsQuery: ships that have moved in, in entity order.
    let ships: Vec<usize> = w.kinds.ships.iter().map(|&i| i as usize)
        .filter(|&i| w.entities[i].c.kind == Kind::Ship && w.entities[i].c.movement.is_some()).collect();
    let selectable = |i: usize| {
        let e = &w.entities[i];
        cloak::is_targetable(cloak::cloak_of(w, e.uuid), scanner) && e.c.exploding.is_none()
    };
    let untargetable = |i: usize| w.entities[i].c.ship.is_some_and(|s| data.ship_ai[s as usize].untargetable);
    let own = |i: usize| {
        let e = &w.entities[i];
        e.c.disabled.is_none() && (e.c.owner == Some(uuid) || is_in_flock(w, e.uuid, uuid))
    };
    if keys.started(key::ESCORT_TARGET) {
        let mut flock: Vec<Uuid> = ships.iter().filter(|&&i| selectable(i) && is_in_flock(w, w.entities[i].uuid, uuid))
            .map(|&i| w.entities[i].uuid).collect();
        if flock.is_empty() {
            return;
        }
        flock.sort_by(|&a, &b| data.uuid_cmp(a, b));
        let current = target.and_then(|t| flock.iter().position(|&u| u == t)).map_or(-1, |i| i as i64);
        let next = (current + 2) % (flock.len() as i64 + 1) - 1;
        w.entities[me].c.target = Some(if next < 0 { None } else { Some(flock[next as usize]) });
        return;
    }
    if keys.started(key::NEAREST_TARGET) {
        // hostility.ts selectNearestHostile
        let mut best: Option<(Uuid, f64)> = None;
        for &i in &ships {
            let e = &w.entities[i];
            if i == me || own(i) || !selectable(i) || untargetable(i)
                || !hostility::is_hostile_target(w, data, e.uuid, &e.c, uuid, c) {
                continue;
            }
            let d = e.c.movement.as_ref().unwrap().position.subtract(ms.position.v).v.length_squared();
            if best.is_none_or(|(u, b)| d < b || (d == b && data.uuid_cmp(e.uuid, u).is_lt())) {
                best = Some((e.uuid, d));
            }
        }
        if let Some((u, _)) = best {
            let at = ships.iter().position(|&i| w.entities[i].uuid == u).unwrap();
            w.group_mut::<PlayerState>(me).unwrap().target_index = Some(at as i32);
            w.entities[me].c.target = Some(Some(u));
        }
        return;
    }
    let advance = |i: i64| (i + 2) % (ships.len() as i64 + 1) - 1;
    let cycleable = |k: usize| ships[k] != me && !own(ships[k]) && selectable(ships[k]) && !untargetable(ships[k]);
    let mut next = advance(index as i64);
    while next != -1 && !cycleable(next as usize) {
        next = advance(next);
    }
    let picked = (next != -1).then(|| w.entities[ships[next as usize]].uuid);
    w.group_mut::<PlayerState>(me).unwrap().target_index = Some(next as i32);
    w.entities[me].c.target = Some(picked);
}

/// TS `SelfDestructSystem` (ShipControlEvent handler).
pub fn self_destruct_system(w: &mut World, uuid: Uuid) {
    let Some((i, keys)) = controls(w, uuid) else { return };
    let time = w.time.time;
    let c = &mut w.entities[i].c;
    let (true, Some(armor)) = (keys.started(key::SELF_DESTRUCT), c.armor.as_mut()) else { return };
    armor.current = 0.0;
    if let Some(s) = c.shield.as_mut() {
        s.current = s.min;
    }
    crate::outbox::emit(w, Event::ZeroArmor { target: uuid, time });
}

// ------------------------------------------------------------ bombs

const BOMB_FUSE_MIN_MS: f64 = 8400.0;
const BOMB_FUSE_MAX_MS: f64 = 10000.0;
const NONLETHAL_BOMB_ARMOR_FRACTION: f64 = 1.0 / 3.0;

/// oütf ModType 47 / 50.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Bomb {
    Lethal,
    Nonlethal,
}

/// TS `BombFusesComponent`: oütf -> ms left, in Map order.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Fuses {
    pub n: u8,
    pub list: [(u16, f64); Fuses::MAX],
}

impl Fuses {
    pub const MAX: usize = 8;
    fn remove(&mut self, at: usize) {
        self.list.copy_within(at + 1..self.n as usize, at);
        self.n -= 1;
        self.list[self.n as usize] = (0, 0.0);
    }
    fn position(&self, id: u16) -> Option<usize> {
        self.list[..self.n as usize].iter().position(|f| f.0 == id)
    }
    pub fn set(&mut self, id: u16, left: f64) {
        match self.position(id) {
            Some(at) => self.list[at].1 = left,
            None => {
                if self.n as usize >= Self::MAX {
                    return crate::fault::full("kinds of bomb aboard", Self::MAX);
                }
                self.list[self.n as usize] = (id, left);
                self.n += 1;
            }
        }
    }
}

/// `GameTables::bombs`.
pub(crate) fn load_bombs(data: &mut GameTables) {
    data.bombs = (0..data.outfits.len()).map(|k| {
        let o = &data.game_data["Outfit"][&data.outfits[k].id];
        if o["bomb"].is_object() { Some(Bomb::Lethal) } else { (o["nonlethalBomb"] == true).then_some(Bomb::Nonlethal) }
    }).collect();
}

/// TS `BombSystem`.
pub fn bomb_system(w: &mut World, data: &Data) {
    if !data.player.any_bombs {
        return;
    }
    for k in 0..w.kinds.ships.len() {
        let i = w.kinds.ships[k] as usize;
        let c = &w.entities[i].c;
        let Some(p) = w.group::<PlayerState>(c) else { continue };
        let (Some(h), Some(_)) = (c.parts, c.armor) else { continue };
        let Some(outfits) = w.ship_parts.get(h).outfits_in(w.spill()) else { continue };
        let mut bombs: Vec<(u16, Bomb)> = outfits.iter().filter(|o| o.1 > 0.0)
            .filter_map(|o| Some((o.0, data.bombs[o.0 as usize]?))).collect();
        if bombs.is_empty() {
            if p.fuses.is_some() {
                w.group_mut::<PlayerState>(i).unwrap().fuses = None;
            }
            continue;
        }
        if c.exploding.is_some() {
            continue;
        }
        let mut fuses = p.fuses.unwrap_or_default();
        while let Some(at) = fuses.list[..fuses.n as usize].iter().position(|f| !bombs.iter().any(|b| b.0 == f.0)) {
            fuses.remove(at);
        }
        bombs.sort_by(|a, b| crate::systems::weapons::js_str_cmp(&data.outfits[a.0 as usize].id, &data.outfits[b.0 as usize].id));
        for (id, bomb) in bombs {
            let left = match fuses.position(id) {
                Some(at) => fuses.list[at].1,
                None => BOMB_FUSE_MIN_MS + w.rng.next() * (BOMB_FUSE_MAX_MS - BOMB_FUSE_MIN_MS),
            } - w.time.delta_ms;
            if left > 0.0 {
                fuses.set(id, left);
                continue;
            }
            if let Some(at) = fuses.position(id) {
                fuses.remove(at);
            }
            // useUpOutfit
            let (parts, spill) = w.ship_parts.split(h);
            let o = parts.outfits.as_mut().unwrap();
            let at = o.of(&spill.counts).iter().position(|s| s.0 == id).unwrap();
            let count = o.of(&spill.counts)[at].1;
            o.remove(at, &mut spill.counts);
            crate::systems::player::outfits::edited(w, data, i, &[(id, -count)], false);
            let c = &mut w.entities[i].c;
            let armor = c.armor.as_mut().unwrap();
            if bomb == Bomb::Nonlethal {
                armor.current = m::js_min(armor.current, armor.max * NONLETHAL_BOMB_ARMOR_FRACTION);
                exploded(w, data, i, id, count, false);
                continue;
            }
            armor.current = 0.0;
            if let Some(s) = c.shield.as_mut() {
                s.current = s.min;
            }
            let (target, time) = (w.entities[i].uuid, w.time.time);
            crate::outbox::emit(w, Event::ZeroArmor { target, time });
            exploded(w, data, i, id, count, true);
            break;
        }
        w.group_mut::<PlayerState>(i).unwrap().fuses = (fuses.n > 0).then_some(fuses);
    }
}

/// The BombExplodedEvent of `count` bombs aboard the ship at `i`.
fn exploded(w: &mut World, data: &Data, i: usize, outfit: u16, count: f64, lethal: bool) {
    let ship = w.entities[i].uuid;
    crate::outbox::tell(w, "BombExplodedEvent", Some(&[ship]), |r, _| {
        r.text("outfit", &data.outfits[outfit as usize].id);
        r.number("count", count);
        r.flag("lethal", lethal);
    });
}
