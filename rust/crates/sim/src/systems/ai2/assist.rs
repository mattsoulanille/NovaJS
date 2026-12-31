//! encounters/hail_plugin.ts AssistBehaviorSystem: a ship that agreed to
//! help flies to its client, then tops up its fuel or repairs it.
//! (The hail itself, which gives a ship its AssistingComponent, is a
//! pilot's action; crate::systems::ai2::hail holds its willingness rule.)

use crate::components::{Kind, Stat};
use crate::data::Data;
use crate::groups::NpcExtra;
use crate::math::{wrap_nearest_delta, Vec2};
use crate::world::World;
use detmath as m;

const ASSIST_ARRIVAL_RANGE: f64 = 100.0;
const ASSIST_STANDOFF: f64 = 70.0;
const ASSIST_FUEL_RATE: f64 = 30.0;
/// ship/disabled_component.ts REPAIR_MARGIN_FRACTION.
const REPAIR_MARGIN_FRACTION: f64 = 0.01;

/// ship/disabled_component.ts `repairedArmor`.
pub fn repaired_armor(max: f64, disable_armor_fraction: f64) -> f64 {
    m::js_min(max, (disable_armor_fraction + REPAIR_MARGIN_FRACTION) * max)
}

/// TS `AssistBehaviorSystem` (args Assisting, MovementState, ...).
pub fn assist_behavior_system(w: &mut World, data: &Data) {
    if !w.npc_extra.slots().iter().any(|x| x.assisting.is_some()) {
        return;
    }
    let delta_s = w.time.delta_s;
    for k in 0..w.kinds.ships.len() {
        let i = w.kinds.ships[k] as usize;
        let c = &w.entities[i].c;
        let Some(a) = super::extra(w, c).and_then(|x| x.assisting) else { continue };
        let Some(ms) = c.movement else { continue };
        if c.kind == Kind::Removed || crate::systems::travel::jumping(w, c) {
            continue;
        }
        let done = |w: &mut World| w.group_mut::<NpcExtra>(i).unwrap().assisting = None;
        let client = w.index_of(a.client);
        let helped = |w: &mut World, repair: bool| {
            let helper = w.entities[i].uuid;
            crate::outbox::tell(w, "AssistCompleteEvent", Some(&[a.client]), |r, _| {
                r.of("helper", helper);
                r.flag("repair", repair);
            });
        };
        let Some((ci, cm)) = client.and_then(|ci| w.entities[ci].c.movement.map(|m| (ci, m))) else {
            done(w);
            continue;
        };
        if w.entities[ci].c.exploding.is_some() {
            done(w);
            continue;
        }
        let to_client = Vec2::new(wrap_nearest_delta(cm.position.x() - ms.position.x()),
            wrap_nearest_delta(cm.position.y() - ms.position.y()));
        if to_client.length() > ASSIST_ARRIVAL_RANGE {
            // steerToward
            let ms = w.entities[i].c.movement.as_mut().unwrap();
            ms.set_turn_to(Some(to_client.angle()));
            ms.turn_back = false;
            ms.accelerating = if to_client.length() > ASSIST_STANDOFF { 1.0 } else { 0.0 };
            continue;
        }
        if let Some(fuel_to) = a.fuel_to {
            let fuel: Option<Stat> = w.parts(&w.entities[ci].c).and_then(|p| p.fuel);
            let target = fuel.map_or(0.0, |f| m::js_min(f.max, fuel_to));
            if let Some(f) = fuel.filter(|f| f.current < target) {
                let ms = w.entities[i].c.movement.as_mut().unwrap();
                ms.set_turn_to(Some(to_client.angle()));
                ms.turn_back = false;
                ms.accelerating = 0.0;
                ms.velocity = Vec2::new(cm.velocity.x, cm.velocity.y);
                let current = m::js_min(target, f.current + ASSIST_FUEL_RATE * delta_s);
                let slot = w.entities[ci].c.parts.unwrap();
                w.ship_parts.get_mut(slot).fuel.as_mut().unwrap().current = current;
                if current < target {
                    continue;
                }
            }
            done(w);
            helped(w, false);
            continue;
        }
        done(w);
        let c = &mut w.entities[ci].c;
        let (Some(armor), Some(ship), Some(_)) = (c.armor.as_mut(), c.ship, c.disabled) else { continue };
        armor.current = m::js_max(armor.current,
            repaired_armor(armor.max, data.ship_disable_fraction[ship as usize]));
        helped(w, true);
    }
}
