//! Armed stellars (spöb Weapon): combat/stellar_weapon.ts
//! StellarFireControlSystem, combat/stellar_enemy.ts `isStellarEnemy` (the
//! NPC half: a pilot's records, bribes and demands of tribute need
//! ControlledBy, refused at load), combat/stellar_shot.ts `firedByStellar`.
//!
//! A stellar's weapon lives in its world entity's `ShipParts`
//! (WeaponsState / WeaponsComponent, as makePlanet gives it) and fires
//! through systems::weapons::weapons_system, which visits the armed
//! stellars before the ships: TS entity order, checked at load. A point
//! defense wëap picks its own prey there (systems::point_defense), missiles
//! by the room's rule and ships by `is_stellar_enemy`.

use crate::components::*;
use crate::data::*;
use crate::groups::{ShipStatus, WorldEntityState};
use crate::systems::npc::{self, Disposition};
use crate::systems::weapons::ROCKET_APPROACH_RATE_PER_S;
use crate::world::{Uuid, World};
use detmath as m;
use serde_json::Value;

/// One armed stellar.
#[derive(Debug, Clone, Copy)]
pub struct ArmedStellar {
    pub uuid: Uuid,
    /// `Data::travel.planets` index.
    pub planet: u16,
    /// Its AnimationComponent's exit points (`Data::animations`), which
    /// fireFromEntity asks for; not held as `Components::animation`.
    pub animation: u16,
}

/// core/rocket_thrust.ts `rocketFlightDistance` from rest.
fn rocket_flight_distance(speed: f64, duration_s: f64) -> f64 {
    let k = ROCKET_APPROACH_RATE_PER_S;
    speed * duration_s + (0.0 - speed) / k * (1.0 - m::exp(-k * duration_s))
}

/// ship/weapon_range.ts `weaponReach`.
fn weapon_reach(w: &WeaponInfo) -> f64 {
    if let Some(b) = &w.beam {
        return b.length;
    }
    let duration_s = w.shot_duration / 1000.0;
    let flight = if w.guidance == GuidanceKind::Rocket {
        rocket_flight_distance(w.speed, duration_s)
    } else {
        w.speed * duration_s
    };
    flight + w.prox_radius
}

/// Whether entity `owner` is a stellar (`firedByStellar`).
#[inline]
pub(crate) fn fired_by_stellar(w: &World, data: &Data, owner: Option<Uuid>) -> bool {
    !data.ai2.stellars.is_empty()
        && owner.and_then(|o| w.get(o))
            .and_then(|e| w.group::<WorldEntityState>(&e.c))
            .is_some_and(|g| g.planet.is_some())
}

/// What fireFromEntity's AnimationComponent argument is for firer `src`.
#[inline]
pub(crate) fn firer_animation(data: &Data, uuid: Uuid, c: &Components) -> Option<u16> {
    c.animation.or_else(|| data.ai2.stellars.iter().find(|s| s.uuid == uuid).map(|s| s.animation))
}

/// A world entity's weapon components (travel::load_world_entities).
pub fn load_weapon(comps: &serde_json::Map<String, Value>, name: &str, uuid: Uuid, planet: Option<u16>,
    data: &mut Data) -> Result<ShipParts, String> {
    let mut parts = ShipParts::EMPTY;
    let planet = planet.ok_or_else(|| format!("unsupported: {} is armed but no planet", name))?;
    // (Before the room's first step it has neither this nor a WeaponsComponent. Nothing asks for them until they are there.)
    let stepped = comps.contains_key("ProjectileFireTime");
    let anim = comps.get("AnimationComponent").or_else(|| comps.get("PlanetData").map(|d| &d["animation"]).filter(|a| !stepped && a.is_object()))
        .ok_or_else(|| format!("{}: an armed stellar without AnimationComponent", name))?;
    let all = Value::Object(comps.clone());
    crate::intake::check_owned(&all)?;
    crate::scene::parse_weapons(&all, name, data, &mut parts, true)?;
    let ws = parts.state_in(&data.spill).map(|ws| ws.to_vec()).ok_or_else(|| format!("{}: WeaponsComponent without WeaponsState", name))?;
    if stepped && parts.weapons_local.is_none() {
        return Err(format!("{}: WeaponsState without WeaponsComponent", name));
    }
    for s in &ws {
        crate::scene::validate_weapon_tree(data, s.weapon)?;
    }
    let animation = crate::scene::intern_exit_points(&anim["exitPoints"], &mut data.animations)
        .map_err(|e| format!("{name}: AnimationComponent.{e}"))?;
    data.ai2.stellars.push(ArmedStellar { uuid, planet, animation });
    Ok(parts)
}

/// WeaponsSystem visits the armed stellars, then the ships.
pub fn check_order(w: &World, data: &Data) -> Result<(), String> {
    let first_ship = w.entities.iter().position(|e| e.c.kind == Kind::Ship).unwrap_or(usize::MAX);
    let mut last = 0;
    for s in &data.ai2.stellars {
        let i = w.index_of(s.uuid).ok_or("armed stellar")?;
        if i > first_ship || i < last {
            return Err(format!("unsupported in the ai2 stage: armed stellar {} comes after a ship in entity order",
                data.format_uuid(s.uuid)));
        }
        last = i;
    }
    Ok(())
}

/// `isStellarEnemy`.
pub(crate) fn is_stellar_enemy(w: &World, data: &Data, uuid: Uuid, c: &Components, p: u16) -> bool {
    let planet = &data.travel.planets[p as usize];
    if !crate::systems::player::any(w) && planet.fires_only_when_provoked { // player-track hook
        return false;
    }
    if crate::systems::player::any(w) { // player track: a pilot's ship, or one of its flock, by the pilot's standing
        let root = npc::flock_root(w, uuid).unwrap_or(uuid);
        if let Some(r) = w.get(root).filter(|r| r.c.player.is_some()) { // player-track hook
            if crate::systems::encounters::demanded_by(w, data, p, root) { // stellarHostileTo
                return true;
            }
            let pilot = w.group::<crate::groups::PlayerState>(&r.c);
            let bribed = pilot.and_then(|s| s.bribes).and_then(|b| b.get(p));
            if planet.fires_only_when_provoked || bribed.is_some_and(|until| until > w.time.time) {
                return false;
            }
            // ---- missions track: the stellar it means to land on for a
            // mission; its standing.
            let selected = pilot.and_then(|s| s.stellar).and_then(|t| t.target);
            if selected.is_some_and(|s| w.index_of(s).is_some() && w.group::<crate::groups::WorldEntityState>(
                &w.get(s).unwrap().c).and_then(|g| g.planet) == Some(p as u16))
                && crate::systems::missions::is_destination(w, data, &r.c, &planet.id) {
                return false;
            }
            return crate::systems::reputation::disposition_to(w, data, planet.govt, root, &r.c) == Disposition::Enemy;
        }
        if planet.fires_only_when_provoked {
            return false;
        }
    }
    if data.govt_disp(planet.govt, c.govt) == Disposition::Enemy {
        return true;
    }
    // onSightAiType: its own brain, else its flock root's.
    let ai = npc::npc_of(w, c).or_else(|| {
        let root = npc::flock_root(w, uuid).filter(|r| *r != uuid)?;
        npc::npc_of(w, &w.get(root)?.c)
    }).map(|n| n.ai_type);
    ai.is_some_and(|a| a == 3 || a == 4) && data.govt_disp(c.govt, planet.govt) == Disposition::Enemy
}

/// TS `StellarFireControlSystem`.
pub fn stellar_fire_control_system(w: &mut World, data: &Data) {
    for s in &data.ai2.stellars {
        let Some(si) = w.index_of(s.uuid) else { continue };
        let Some(slot) = w.entities[si].c.parts else { continue };
        let Some(position) = w.entities[si].c.movement.map(|m| m.position) else { continue };
        let n = w.ship_parts.get(slot).weapons_state.as_ref().map_or(0, |ws| ws.len());
        for k in 0..n {
            let weapon = w.ship_parts.get(slot).state_in(w.spill()).unwrap()[k].weapon;
            let wd = &data.weapons[weapon as usize];
            if matches!(wd.guidance, GuidanceKind::PointDefense | GuidanceKind::PointDefenseBeam) {
                let (p, spill) = w.ship_parts.split(slot);
                let st = &mut p.state_mut(spill).unwrap()[k];
                (st.firing, st.target) = (false, None);
                continue;
            }
            let reach = weapon_reach(wd);
            let mut best: Option<(Uuid, f64)> = None;
            for &i in &w.kinds.ships {
                let e = &w.entities[i as usize];
                let c = &e.c;
                let (Some(ship), Some(ms)) = (c.ship, c.movement.as_ref()) else { continue };
                let d2 = ms.position.subtract(position.v).v.length_squared();
                if d2 > reach * reach {
                    continue;
                }
                if best.is_some_and(|(b, bd2)| d2 > bd2 || (d2 == bd2 && data.uuid_cmp(e.uuid, b).is_gt())) {
                    continue;
                }
                if c.disabled.is_some() || c.exploding.is_some()
                    || !crate::systems::cloak::is_targetable(
                        w.group::<ShipStatus>(c).and_then(|s| s.cloak_active.as_ref()), None)
                    || data.ship_ai[ship as usize].untargetable
                    || !is_stellar_enemy(w, data, e.uuid, c, s.planet) {
                    continue;
                }
                best = Some((e.uuid, d2));
            }
            let (p, spill) = w.ship_parts.split(slot);
            let st = &mut p.state_mut(spill).unwrap()[k];
            st.firing = best.is_some();
            st.target = best.map(|b| b.0);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rocket_flight() {
        // rocket_thrust.ts: a rocket from rest covers less than speed x life.
        let d = rocket_flight_distance(300.0, 2.0);
        assert!(d > 0.0 && d < 600.0);
        assert_eq!(rocket_flight_distance(300.0, 0.0), 0.0);
    }
}
