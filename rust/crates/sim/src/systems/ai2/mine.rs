//! npc/npc_mining.ts: AI 1 / 2 miner hulls (shïp Flags3 0x0001, 0x0002)
//! shoot rocks apart and scoop the debris. Their steering is in `steer`
//! (`steerMine`, 'scoop'), the scooping itself ScoopSystem's
//! (crate::systems::asteroids). No draw anywhere. A formation slot stops
//! mining (`escorts::in_formation`).

use crate::components::*;
use crate::data::*;
use crate::groups::{NpcExtra, WorldEntityState};
use crate::systems::npc;
use crate::world::{Uuid, World};
use detmath as m;

const MINER_ROCK_SEEK_RANGE: f64 = 3000.0;
const MINER_DEBRIS_SEEK_RANGE: f64 = 800.0;
const MINE_AIM_TOLERANCE: f64 = 0.25;

/// `miningReach`: the shortest reach mounted.
pub fn mining_reach(w: &World, data: &Data, i: usize) -> Option<f64> {
    let ws = w.parts(&w.entities[i].c)?.state_in(w.spill())?;
    let mut shortest: Option<f64> = None;
    for s in ws {
        let Some(r) = reach(data, s.weapon) else { continue };
        if s.count > 0.0 && shortest.is_none_or(|l| r < l) {
            shortest = Some(r);
        }
    }
    shortest
}

/// `WeaponState.reach`.
fn reach(data: &Data, weapon: u16) -> Option<f64> {
    data.weapon_reach[weapon as usize].reach
}

/// The decision's mining branch for a miner hull (`chooseMiningJob`).
pub fn choose_job(w: &World, data: &Data, i: usize, npc: &Npc, x: &NpcExtra) -> Option<(NpcMode, Uuid)> {
    mining_reach(w, data, i)?;
    let c = &w.entities[i].c;
    let p = w.parts(c)?;
    let scoops = data.ship_ai[c.ship? as usize].scoops_debris && p.outfits_in(w.spill()).is_some_and(|o|
        o.iter().any(|&(o, count)| count > 0.0 && data.mining_scoop[o as usize]));
    if scoops {
        if let (Some(cargo), Some(physics)) = (p.cargo_in(w.spill()), p.ship_physics.as_ref()) {
            let used = cargo.iter().fold(0.0, |sum, s| sum + s.1);
            if used + 1.0 > physics.num[phys::FREE_CARGO] {
                return None;
            }
        }
    }
    let position = c.movement.as_ref()?.position;
    let pick = |mode: NpcMode, range: f64, is: &dyn Fn(&WorldEntityState) -> bool| -> Option<(NpcMode, Uuid)> {
        let mut rows: Vec<(Uuid, f64)> = Vec::new();
        for &k in &w.kinds.rest {
            let e = &w.entities[k as usize];
            let Some(ms) = e.c.movement.as_ref() else { continue };
            if !w.group::<WorldEntityState>(&e.c).is_some_and(is) {
                continue;
            }
            let d2 = ms.position.subtract(position.v).v.length_squared();
            if d2 <= range * range {
                rows.push((e.uuid, d2));
            }
        }
        let kept = x.mine_target.filter(|t| npc.mode == Some(mode) && rows.iter().any(|(u, _)| u == t));
        kept.or_else(|| npc::choose_nearest(data, &rows)).map(|t| (mode, t))
    };
    let debris = if scoops {
        pick(NpcMode::Scoop, MINER_DEBRIS_SEEK_RANGE, &|g| g.debris.is_some())
    } else { None };
    debris.or_else(|| pick(NpcMode::Mine, MINER_ROCK_SEEK_RANGE, &|g| g.asteroid.is_some()))
}

/// NpcFireControlSystem's `fireAtRock` for ship `i` in mode 'mine'.
pub fn fire_at_rock(w: &mut World, data: &Data, i: usize, slot: crate::groups::Slot) {
    let c = &w.entities[i].c;
    let rock_uuid = w.group::<NpcExtra>(c).and_then(|x| x.mine_target);
    let ms = c.movement.as_ref().unwrap();
    let to_rock = rock_uuid.and_then(|u| w.get(u)).and_then(|e| e.c.movement.as_ref())
        .map(|r| r.position.subtract(ms.position.v).v);
    let d2 = to_rock.map_or(f64::INFINITY, |t| t.length_squared());
    let aimed = to_rock.is_some_and(|t| d2 > 0.0
        && m::abs(ms.rotation.distance_to(t.angle()).angle) <= MINE_AIM_TOLERANCE);
    let (p, spill) = w.ship_parts.split(slot);
    let Some(slots) = p.state_mut(spill) else { return };
    let miner = |s: &WeaponSlot| data.asteroid_miner[s.weapon as usize];
    let miner_only = slots.iter().any(|s| s.count > 0.0 && miner(s));
    for s in slots {
        let wd = &data.weapons[s.weapon as usize];
        let aims_with_hull = matches!(wd.guidance, GuidanceKind::Unguided | GuidanceKind::Beam);
        // minesWith
        let mines = wd.kind != WeaponType::Bay && (aims_with_hull || matches!(wd.guidance,
            GuidanceKind::Turret | GuidanceKind::BeamTurret | GuidanceKind::FrontQuadrant))
            && (!miner_only || miner(s));
        s.firing = to_rock.is_some() && s.count > 0.0 && mines && (aimed || !aims_with_hull)
            && reach(data, s.weapon).is_some_and(|r| !(d2 > r * r));
        if s.firing {
            s.target = rock_uuid;
        }
    }
}
