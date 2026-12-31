//! The legacy marker AI (npc/npc_plugin.ts): ChooseRandomTarget,
//! FollowAndShootAI, ShootAllWeaponsAI, in that order (adjacent in TS).
//! Only a ship that starts with a marker has one (`Ai2Data::legacy`).

use crate::components::{Kind, TurnTo};
use crate::data::{Data, WeaponType};
use crate::groups::ShipStatus;
use crate::systems::cloak::is_targetable;
use crate::world::{Uuid, World};

pub fn legacy_ai(w: &mut World, data: &Data) {
    let now = w.time.time;
    let ships = w.kinds.ships.len();
    // ChooseRandomTarget
    for k in 0..ships {
        let i = w.kinds.ships[k] as usize;
        let c = &w.entities[i].c;
        let Some(mut crt) = super::extra(w, c).and_then(|x| x.choose_random_target) else { continue };
        let Some(target) = c.target else { continue };
        if crt.next_time.unwrap_or(0.0) > now
            && target.and_then(|t| w.get(t)).is_some_and(|t| t.c.disabled.is_none()) {
            continue;
        }
        crt.next_time = Some(now + crt.interval);
        // getValidTargets over TargetsQuery (Without PendingMissionJump:
        // missions-track hook).
        let me = w.entities[i].uuid;
        let valid: Vec<Uuid> = w.kinds.ships.iter().map(|&o| &w.entities[o as usize])
            .filter(|o| o.c.kind != Kind::Removed && o.c.ship.is_some() && o.uuid != me && o.c.disabled.is_none()
                && crate::systems::missions::mission_of(w, &o.c).is_none_or(|m| m.jump.is_none())
                && is_targetable(w.group::<ShipStatus>(&o.c).and_then(|s| s.cloak_active.as_ref()), None))
            .map(|o| o.uuid).collect();
        let chosen = if valid.is_empty() { None } else { Some(valid[w.rng.below(valid.len() as f64) as usize]) };
        w.entities[i].c.target = Some(chosen);
        w.group_mut::<crate::groups::NpcExtra>(i).unwrap().choose_random_target = Some(crt);
    }
    // FollowAndShootAI
    for k in 0..ships {
        let i = w.kinds.ships[k] as usize;
        let c = &w.entities[i].c;
        if super::extra(w, c).is_none_or(|x| x.follow.is_none()) {
            continue;
        }
        let c = &mut w.entities[i].c;
        let (Some(ms), Some(target)) = (c.movement.as_mut(), c.target) else { continue };
        ms.set_turn_to_val(target.map_or(TurnTo::Absent, TurnTo::Target));
        ms.accelerating = 1.0;
    }
    // ShootAllWeaponsAI: a bay launches at a live target only.
    for k in 0..ships {
        let i = w.kinds.ships[k] as usize;
        let c = &w.entities[i].c;
        if super::extra(w, c).is_none_or(|x| x.shoot_all_weapons.is_none()) {
            continue;
        }
        let (Some(slot), Some(target)) = (c.parts, c.target) else { continue };
        let live = target.is_some_and(|t| w.index_of(t).is_some());
        let (p, spill) = w.ship_parts.split(slot);
        let Some(ws) = p.state_mut(spill) else { continue };
        for s in ws.iter_mut().filter(|s| !data.is_missing(s.weapon)) {
            if !live && data.weapons[s.weapon as usize].kind == WeaponType::Bay {
                s.firing = false;
                continue;
            }
            s.target = target;
            s.firing = true;
        }
    }
}
