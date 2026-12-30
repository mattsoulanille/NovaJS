//! npc/npc_cloak.ts `updateNpcCloak`, run at the head of NpcSteeringSystem,
//! and npc/escort_cloak.ts (a formation follower cloaking with its leader).

use crate::flags::Flags;
use super::scan::CONTRABAND_BUZZ_RADIUS;
use crate::components::*;
use crate::data::Data;
use crate::groups::{CloakActive, NpcExtra, ShipStatus};
use crate::systems::cloak::is_cloaked;
use crate::systems::escorts::{escort_of, Command};
use crate::systems::formation::{formation_of, off_formation_business};
use crate::world::World;

const NPC_CLOAK_REVEAL_AFTER_STAY_MS: f64 = 4000.0;
const NPC_CLOAK_RESUME_FRACTION: f64 = 0.5;
const ESCORT_CLOAK_ON_DELAY_MS: f64 = 700.0;
const ESCORT_CLOAK_OFF_DELAY_MS: f64 = 1250.0;
const ESCORT_CLOAK_LEAVE_DELAY_MS: f64 = 370.0;
const ESCORT_CLOAK_RANGE: f64 = 300.0;

/// `escortCloakSwitchDelay`.
fn switch_delay(want: bool, leader_cloaked: bool) -> f64 {
    if want {
        ESCORT_CLOAK_ON_DELAY_MS
    } else if leader_cloaked {
        ESCORT_CLOAK_LEAVE_DELAY_MS
    } else {
        ESCORT_CLOAK_OFF_DELAY_MS
    }
}

/// `stepEscortCloakSwitch`.
fn step_switch(x: &mut NpcExtra, current: bool, want: bool, delay_ms: f64, now: f64) -> bool {
    if want == current {
        x.cloak_switch_at = None;
        return current;
    }
    if now >= *x.cloak_switch_at.get_or_insert(now + delay_ms) {
        x.cloak_switch_at = None;
        return want;
    }
    current
}

/// What `updateNpcCloak` asks of the live leader of a formation follower.
struct Leader {
    cloaked: bool,
    /// Its CloakComponent.areaCloak.
    area: bool,
    /// `escortFollowsLeaderCloak`.
    follows: bool,
}

/// The follower's facts, if `c` has a formation whose leader is there.
fn leader_of(w: &World, c: &Components, mode: Option<NpcMode>) -> Option<Leader> {
    if !w.flags.has(Flags::ESCORTS) {
        return None;
    }
    let lc = &w.get(formation_of(w, c)?.leader)?.c;
    let st = w.group::<ShipStatus>(lc);
    let cloaked = is_cloaked(st.and_then(|s| s.cloak_active.as_ref()));
    let holds = !off_formation_business(mode) && escort_of(w, c).and_then(|s| s.command.as_ref()).is_none_or(|cmd|
        match cmd.command {
            Command::Formation | Command::Defend => true,
            Command::Attack => cmd.target.is_none(),
            Command::HoldPosition | Command::ReturnToBay => false,
        });
    let near = cloaked && holds && lc.movement.as_ref().is_some_and(|l| c.movement.as_ref()
        .is_some_and(|m| m.position.subtract(l.position.v).v.length() <= ESCORT_CLOAK_RANGE));
    Some(Leader { cloaked, area: st.and_then(|s| s.cloak).is_some_and(|k| k.area_cloak), follows: near })
}

/// `npcCloaksWhileFlying`.
fn cloaks_while_flying(n: &Npc, x: &NpcExtra, now: f64, scan_distance: Option<f64>) -> bool {
    let Some(mode) = n.mode else { return false };
    if n.aggressor.is_some() {
        return false;
    }
    if n.ai_type == 3 || n.ai_type == 4 {
        return match mode {
            NpcMode::Scan => !(x.scan_sat_on.is_some() && x.scan_sat_on == x.scan_target)
                && !scan_distance.is_some_and(|d| d <= CONTRABAND_BUZZ_RADIUS),
            NpcMode::Patrol | NpcMode::Depart | NpcMode::Gate => true,
            _ => false,
        };
    }
    if !matches!(n.ai_type, 1 | 2) || !matches!(mode, NpcMode::Travel | NpcMode::Dwell | NpcMode::Depart | NpcMode::Gate) {
        return false;
    }
    match x.until {
        _ if mode == NpcMode::Dwell => true,
        None => true,
        Some(end) => now < end || now >= end + NPC_CLOAK_REVEAL_AFTER_STAY_MS,
    }
}

/// `cloakSustainable`.
fn sustainable(cloak: &CloakCapability, shield: Option<&Stat>, fuel: Option<&Stat>) -> bool {
    let above = |s: Option<&Stat>| s.is_some_and(|s| s.max > 0.0 && s.current > NPC_CLOAK_RESUME_FRACTION * s.max);
    (cloak.fuel_per_second <= 0.0 || above(fuel)) && (cloak.shield_per_second <= 0.0 || above(shield))
}

/// `updateNpcCloak` on ship `i`, an NPC with its TargetComponent (also one
/// under an escort command).
pub fn update_npc_cloak(w: &mut World, data: &Data, i: usize) {
    let now = w.time.time;
    let c = &w.entities[i].c;
    let parts = w.parts(c).expect("NPC parts");
    if parts.ship_physics.is_none() {
        return; // not a row of NpcSteeringSystem
    }
    let mode = parts.npc.as_ref().expect("an NPC").mode;
    let st = w.group::<ShipStatus>(c);
    let cloak = st.and_then(|s| s.cloak).filter(|k| k.can_cloak);
    let current = is_cloaked(st.and_then(|s| s.cloak_active.as_ref()));
    let leader = leader_of(w, c, mode);
    // Fast path: ship has no cloak, is not cloaked, has no cloaked leader, and
    // holds no active cloak-transition fields in NpcExtra -> no-op without
    // copying 240-byte NpcExtra twice.
    if cloak.is_none() && !current && leader.as_ref().is_none_or(|l| !l.cloaked)
        && super::extra(w, c).is_none_or(|x|
            x.area_cloak.is_none() && x.leader_was_cloaked.is_none() && x.cloak_switch_at.is_none())
    {
        return;
    }
    let commanded = w.flags.has(Flags::ESCORTS) && escort_of(w, c).is_some_and(|s| s.command.is_some());
    let disabled = c.disabled.is_some();
    let x0 = super::extra_copy(w, c);
    let mut x = x0;
    let Some(cloak) = cloak else {
        let players_flock = commanded || crate::systems::player_escorts::leader_is_player(w, c); // player-escorts-track hook
        if let (Some(l), false) = (&leader, players_flock) {
            // A fleet escort without a device: its leader's area cloak.
            x.area_cloak = None;
            x.leader_was_cloaked = None;
            let want = l.follows && l.area;
            let next = !disabled && step_switch(&mut x, current, want, switch_delay(want, l.cloaked), now);
            if disabled {
                x.cloak_switch_at = None;
            }
            if x != x0 {
                super::save_extra(w, i, &x);
            }
            if next != current {
                let st = w.group_or_insert::<ShipStatus>(i);
                match st.cloak_active.as_mut() {
                    Some(a) => a.active = next,
                    None => st.cloak_active = Some(CloakActive { active: next, held: None, since: None }),
                }
            }
            return;
        }
        let (cloaked, follows, area) = leader.map_or((false, false, false), |l| (l.cloaked, l.follows, l.area));
        let caught = x.area_cloak == Some(true) || (cloaked && x.leader_was_cloaked != Some(true))
            || x.cloak_switch_at.is_some();
        let want = !disabled && follows && caught && area;
        let shimmering = x.area_cloak == Some(true);
        let shimmer = step_switch(&mut x, shimmering, want, switch_delay(want, cloaked), now);
        x.area_cloak = if shimmer { Some(true) } else { None };
        x.leader_was_cloaked = if cloaked { Some(true) } else { None };
        if x != x0 {
            super::save_extra(w, i, &x);
        }
        return;
    };
    x.area_cloak = None;
    x.leader_was_cloaked = None;
    let hull = &data.ship_ai[c.ship.expect("an NPC is a ship") as usize];
    let next = if let Some(l) = &leader {
        // A 0x0800 hull flies cloaked as an escort.
        let own = hull.cloak_flying && !off_formation_business(mode)
            && !escort_of(w, c).and_then(|s| s.command).is_some_and(|k| k.command == Command::Attack && k.target.is_some());
        let next = if disabled {
            x.cloak_switch_at = None;
            false
        } else {
            let want = l.follows || own;
            step_switch(&mut x, current, want, switch_delay(want, l.cloaked), now)
        };
        if x != x0 {
            super::save_extra(w, i, &x);
        }
        next
    } else {
        x.cloak_switch_at = None;
        if x != x0 {
            super::save_extra(w, i, &x);
        }
        if !(hull.cloak_flying || hull.cloak_burst || hull.cloak_running) || commanded {
            return;
        }
        let c = &w.entities[i].c;
        let n = parts_npc(w, c);
        let scan_distance = if n.mode == Some(NpcMode::Scan) {
            x.scan_target.and_then(|t| w.get(t)).and_then(|t| t.c.movement.as_ref())
                .map(|t| c.movement.as_ref().unwrap().position.subtract(t.position.v).v.length())
        } else { None };
        let wants = (hull.cloak_flying && cloaks_while_flying(&n, &x, now, scan_distance))
            || (hull.cloak_burst && in_burst_reload(w.parts(c).unwrap(), w.spill()))
            || (hull.cloak_running && n.mode == Some(NpcMode::Flee));
        !disabled && wants
            && (current || sustainable(&cloak, c.shield.as_ref(), w.parts(c).and_then(|p| p.fuel.as_ref())))
    };
    let held = if next && leader.is_some() { Some(true) } else { None };
    let st = w.group_mut::<ShipStatus>(i).expect("a cloaking ship's ShipStatus");
    if next == current {
        if let Some(a) = st.cloak_active.as_mut() {
            if (a.held == Some(true)) != held.is_some() {
                a.held = held;
            }
        }
        return;
    }
    match st.cloak_active.as_mut() {
        Some(a) => {
            a.active = next;
            a.held = held;
        }
        None => st.cloak_active = Some(CloakActive { active: next, held, since: None }),
    }
    if next && cloak.drops_shields_on_activate {
        if let Some(s) = w.entities[i].c.shield.as_mut() {
            s.current = s.min;
        }
    }
}

fn parts_npc(w: &World, c: &Components) -> Npc {
    w.parts(c).and_then(|p| p.npc).expect("an NPC")
}

/// combat/fire_weapon_plugin.ts `inBurstReload` (BurstReloadingResource).
fn in_burst_reload(p: &ShipParts, spill: &crate::spill::Spill) -> bool {
    let (Some(ws), Some(wl)) = (p.state_in(spill), p.local_in(spill)) else { return false };
    wl[..wl.len().min(ws.len())].iter().any(|l| l.reloading_burst)
}

