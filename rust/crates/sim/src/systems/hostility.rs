//! Whose enemy a ship is. Ports of combat/hostility.ts
//! (`isPointDefenseEnemy`, `isIffHostile` / `styleForTarget`,
//! `isFightingPlayerFlock`, `onSightDisposition`), npc/on_sight.ts
//! (`onSightAiType`, `attacksOnSight`) and npc/allegiance.ts `flockParent`,
//! `isAttackingPlayer`.
//!
//! In TS a "player" here is just the ship the question is asked for (a
//! turret's owner, an escort's leader). A real pilot's records, ranks and
//! contraband count (`crate::systems::reputation::disposition_to`), and so
//! does its AggressionComponent (`isRecentAggressor`). `defendsAgainst` is
//! false: a defence fleet has no demanders until a player can make one.

use crate::components::{Components, NpcMode, ShipParts};
use crate::data::Data;
use crate::systems::ai2::{extra, waiting_for_rescue};
use crate::systems::escorts::{escort_of, Command};
use crate::systems::player;
use crate::systems::npc::{is_armed, npc_of, Disposition};
use crate::systems::point_defense::{flock_root_of, is_in_flock, is_in_flock_of};
use crate::world::{Uuid, World};

/// allegiance.ts `flockParent`: Formation.leader, else Owner, else
/// FiringGroup, else PlayerEscort.player.
#[inline]
pub fn flock_parent(w: &World, c: &Components) -> Option<Uuid> {
    // Only ships fly formations; most askers are shots.
    if c.ship.is_some() {
        if let Some(f) = crate::systems::formation::formation_of(w, c) {
            return Some(f.leader);
        }
    }
    c.owner.or(c.firing_group)
        .or_else(|| crate::systems::player_escorts::marker_of(w, c).map(|m| m.player)) // player-escorts-track hook
}

/// on_sight.ts `onSightAiType`: the ship's own AI, else its flock root's.
fn on_sight_ai_type(w: &World, uuid: Uuid, c: &Components) -> Option<i16> {
    if let Some(n) = npc_of(w, c) {
        return Some(n.ai_type);
    }
    let root = flock_root_of(w, uuid, c)?;
    if root == uuid {
        return None;
    }
    w.get(root).and_then(|e| npc_of(w, &e.c)).map(|n| n.ai_type)
}

/// hostility.ts `onSightDisposition(...) === 'hostile'` of ship `uuid`
/// toward the ship `other` of gövt `other_govt` (a pilot: with its records,
/// ranks and contraband). Pure, so its three conditions are
/// asked cheapest first.
pub fn attacks_on_sight(w: &World, data: &Data, uuid: Uuid, c: &Components, other: Uuid,
    other_govt: Option<u16>) -> bool {
    // (Only for a pilot: the caller's `other_govt` is not always its own, a
    // commanded ship without a leader asks with none.)
    let disposition = if !w.pilots.is_empty() { // missions-track hook
        match w.get(other).filter(|o| o.c.player.is_some()) {
            Some(o) => crate::systems::reputation::disposition_to(w, data, c.govt, other, &o.c),
            None => data.govt_disp(c.govt, other_govt),
        }
    } else {
        data.govt_disp(c.govt, other_govt)
    };
    disposition == Disposition::Enemy
        && matches!(on_sight_ai_type(w, uuid, c), Some(3 | 4))
        && is_armed(data, w.parts(c).unwrap_or(&ShipParts::EMPTY), w.spill())
}

/// Whether `c` is out to fight what it targets: an NPC in mode 'attack' or
/// an escort ordered to attack or defend (`isAttackingPlayer`'s and
/// `isHostileTo`'s shared clause), or it holds the legacy ShootAllWeapons
/// marker.
fn engaging(w: &World, c: &Components) -> bool {
    npc_of(w, c).is_some_and(|n| n.mode == Some(NpcMode::Attack))
        || escort_of(w, c).and_then(|s| s.command)
            .is_some_and(|x| matches!(x.command, Command::Attack | Command::Defend))
        || extra(w, c).is_some_and(|x| x.shoot_all_weapons.is_some())
}

/// Whether `c` targets one of `foes` and is engaging.
pub fn attacking(w: &World, c: &Components, foes: [Uuid; 2]) -> bool {
    c.target.flatten().is_some_and(|t| foes.contains(&t)) && engaging(w, c)
}

/// hostility.ts `isFightingPlayerFlock`: an NPC attacking the ship of
/// `root`'s flock that provoked it.
pub fn is_fighting_flock(w: &World, c: &Components, root: Uuid) -> bool {
    debug_assert!(!crate::systems::npc::has_pending_hit_batch(), "aggressor read before npc::flush_hits");
    let (Some(n), Some(t)) = (npc_of(w, c), c.target.flatten()) else { return false };
    n.mode == Some(NpcMode::Attack) && n.aggressor == Some(t) && is_in_flock(w, t, root)
}

/// hostility.ts `isIffHostile` (`styleForTarget(...) === 'hostile'`):
/// `target` seen from the seat of `seat`.
pub(crate) fn is_iff_hostile(w: &World, data: &Data, target: Uuid, tc: &Components, seat: Uuid, sc: &Components) -> bool {
    if tc.disabled.is_some() || waiting_for_rescue(tc, extra(w, tc)) || is_in_flock_of(w, target, tc, seat) {
        return false;
    }
    // isPacifiedToward: an npc with Credits may have been let go too.
    if player::aggression::pacified_from(w, tc) == Some(seat) { // player-track hook
        return false;
    }
    if player::any(w) { // player track: isRecentAggressor
        if player::aggression::is_recent_aggressor(w, seat, target) { // player-track hook
            return true;
        }
        if crate::systems::encounters::defends_against(w, tc, seat) { // player-track hook
            return true;
        }
    }
    attacking(w, tc, [seat, seat]) || attacks_on_sight(w, data, target, tc, seat, sc.govt)
        || is_fighting_flock(w, tc, seat)
        || crate::systems::missions::sworn_foe(w, tc) == Some(seat) // missions-track hook
}

/// hostility.ts `isHostileTarget`: a stellar's eye (its enemies on sight) or
/// a ship's.
pub fn is_hostile_target(w: &World, data: &Data, target: Uuid, tc: &Components, viewer: Uuid, vc: &Components) -> bool {
    let stellar = w.group::<crate::groups::WorldEntityState>(vc).and_then(|g| g.planet.and(g.planet_data));
    if let Some(p) = stellar {
        return crate::systems::ai2::stellar::is_stellar_enemy(w, data, target, tc, p);
    }
    is_iff_hostile(w, data, target, tc, viewer, vc)
}

/// hostility.ts `isPointDefenseEnemy`: hostile seen from the turret owner's
/// seat (a stellar's: its own enemies), or (an NPC's turret) the owner seen from the target's.
pub fn is_point_defense_enemy(w: &World, data: &Data, target: Uuid, tc: &Components, viewer: Uuid,
    vc: &Components) -> bool {
    if is_hostile_target(w, data, target, tc, viewer, vc) {
        return true;
    }
    // (No stellar has a brain.)
    if npc_of(w, vc).is_none() || tc.disabled.is_some() {
        return false;
    }
    is_iff_hostile(w, data, viewer, vc, target, tc)
}
