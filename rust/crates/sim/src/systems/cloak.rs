//! Cloaks (combat2 stage). Ports of ship/cloak_plugin.ts:
//!
//! - `CloakProvider` / `CloakScannerProvider`: derived from outfits, which
//!   never change in the stage; every genesis ship holds both (checked), so
//!   they are no-ops. The capability itself is the ship track's
//!   (`ShipStatus` stopgap fields until then);
//! - `CloakDrainSystem` (`applyCloakDrain`, `held` cloaks of escorts too);
//! - `CloakDecloakOnHitSystem` (DamagedEvent handler, `applyDecloakOnHit`);
//! - combat/target_plugin.ts `DropCloakedTargetSystem`;
//! - `isCloaked` / `isTargetable` for the readers elsewhere (weapons,
//!   guidance, ShipDisableSystem, the NPC hostile scan).
//!
//! Not ported: `CloakControlSystem` (the player's toggle: no
//! ShipControlState in the slice, refused at load). NPC cloaking decisions
//! (npc_cloak.ts `updateNpcCloak`) are `ai2::cloak`. PlayerSoundEvent (cloak off) has no sim handler.

use crate::groups::{CloakActive, ShipStatus};
use crate::world::{Uuid, World};
use detmath as m;

/// cloak_plugin.ts: a held cloak drains its resource no lower than this
/// fraction of its maximum.
const ESCORT_CLOAK_DRAIN_FLOOR: f64 = 0.07;

/// cloak_plugin.ts `isCloaked`.
#[inline]
pub fn is_cloaked(a: Option<&CloakActive>) -> bool {
    a.is_some_and(|a| a.active)
}

/// cloak_plugin.ts `isTargetable(targetActive, observerScanner)`;
/// `scanner_targets_cloaked`: the observer's CloakScannerComponent
/// `.targetsCloaked` (None: no scanner component).
#[inline]
pub fn is_targetable(a: Option<&CloakActive>, scanner_targets_cloaked: Option<bool>) -> bool {
    if !is_cloaked(a) {
        return true;
    }
    scanner_targets_cloaked == Some(true)
}

/// The CloakActiveComponent of entity `uuid`, if any.
#[inline]
pub fn cloak_of(w: &World, uuid: Uuid) -> Option<&CloakActive> {
    let e = w.get(uuid)?;
    w.group::<ShipStatus>(&e.c)?.cloak_active.as_ref()
}

/// CloakScannerComponent.targetsCloaked of entity `uuid` (None: absent).
#[inline]
pub fn scanner_of(w: &World, uuid: Uuid) -> Option<bool> {
    let e = w.get(uuid)?;
    w.group::<ShipStatus>(&e.c)?.cloak_scanner.map(|s| s.targets_cloaked)
}

/// TS `CloakProvider` + `CloakScannerProvider`.
pub fn cloak_providers(w: &World) {
    for e in &w.entities {
        if e.c.ship.is_none() {
            continue;
        }
        let ok = w.group::<ShipStatus>(&e.c)
            .is_some_and(|s| s.cloak.is_some() && s.cloak_scanner.is_some());
        if !ok {
            panic!("unsupported in the combat2 stage: a ship without its CloakComponent / \
                CloakScannerComponent (only genesis ships are ported)");
        }
    }
}

/// TS `CloakDrainSystem` (args: CloakActive, Cloak, Time, Optional Shield,
/// Optional Fuel). Fuel is the ship track's (ShipParts::fuel; the ship
/// stage only).
pub fn cloak_drain_system(w: &mut World) {
    let time = w.time;
    for k in 0..w.kinds.ships.len() {
        let i = w.kinds.ships[k] as usize;
        cloak_drain_at(w, time, i);
    }
}

/// cloak_plugin.ts CLOAK_ON_SOUND, CLOAK_OFF_SOUND.
pub const CLOAK_ON_SOUND: &str = "nova:381";
pub const CLOAK_OFF_SOUND: &str = "nova:380";

/// `cloak_drain_system` on entity `i`.
#[inline(always)]
pub(crate) fn cloak_drain_at(w: &mut World, time: crate::world::Time, i: usize) {
    let World { entities, ship_status, ship_parts, .. } = w;
    let e = &mut entities[i];
    let dropped = {
        let Some(h) = e.c.status else { return };
        let st = ship_status.get_mut(h);
        let (Some(active), Some(cloak)) = (st.cloak_active.as_mut(), st.cloak) else { return };
        let was = active.active;
        // applyCloakDrain(active, cloak, delta_s, shield, fuel, held)
        let mut next = active.active;
        if next && active.held == Some(true) {
            let drain_to = |s: Option<&mut crate::components::Stat>, per_second: f64| {
                let Some(s) = s.filter(|_| !(per_second <= 0.0)) else { return };
                let floor = m::js_max(s.min, ESCORT_CLOAK_DRAIN_FLOOR * s.max);
                if s.current > floor {
                    s.current = m::js_max(floor, s.current - per_second * time.delta_s);
                }
            };
            drain_to(e.c.shield.as_mut(), cloak.shield_per_second);
            drain_to(e.c.parts.and_then(|p| ship_parts.get_mut(p).fuel.as_mut()), cloak.fuel_per_second);
        } else if next {
            let mut done = false;
            if cloak.shield_per_second > 0.0 {
                if let Some(shield) = e.c.shield.as_mut() {
                    shield.current -= cloak.shield_per_second * time.delta_s;
                    if shield.current <= shield.min {
                        shield.current = shield.min;
                        next = false;
                        done = true;
                    }
                }
            }
            if !done && cloak.fuel_per_second > 0.0 {
                // ship-track hook: the Optional(FuelComponent) branch
                match e.c.parts.and_then(|p| ship_parts.get_mut(p).fuel.as_mut()) {
                    None => next = false, // `if (!fuel) return false`
                    Some(fuel) => {
                        fuel.current -= cloak.fuel_per_second * time.delta_s;
                        if fuel.current <= fuel.min {
                            fuel.current = fuel.min;
                            next = false;
                        }
                    }
                }
            }
        }
        active.active = next;
        let dropped = was && !active.active;
        if dropped {
            active.since = Some(time.time);
        }
        dropped
    };
    if dropped {
        let uuid = w.entities[i].uuid;
        crate::outbox::player_sound(w, uuid, CLOAK_OFF_SOUND);
    }
}

/// TS `CloakDecloakOnHitSystem` (DamagedEvent at `i`).
pub fn cloak_decloak_on_hit_at(w: &mut World, i: usize) {
    let now = w.time.time;
    let Some(st) = w.group_mut::<ShipStatus>(i) else { return };
    let (Some(active), Some(cloak)) = (st.cloak_active.as_mut(), st.cloak) else { return };
    let was = active.active;
    if active.active && cloak.deactivates_when_hit {
        active.active = false;
    }
    if was && !active.active {
        active.since = Some(now);
        let uuid = w.entities[i].uuid;
        crate::outbox::player_sound(w, uuid, CLOAK_OFF_SOUND);
    }
}

/// Whether any ship currently has an active cloak (free slots are EMPTY).
#[inline]
pub fn any_cloaked(w: &World) -> bool {
    w.ship_status.slots().iter().any(|s| s.cloak_active.as_ref().is_some_and(|a| a.active))
}

/// TS `DropCloakedTarget` (args: TargetComponent, Ship, the cloaked ships,
/// Optional CloakScanner).
pub fn drop_cloaked_target_system(w: &mut World) {
    // Nothing is cloaked (`is_targetable` is true for every uncloaked ship):
    // nothing to drop.
    if !any_cloaked(w) {
        return;
    }
    for k in 0..w.kinds.ships.len() {
        let i = w.kinds.ships[k] as usize;
        let c = &w.entities[i].c;
        if c.ship.is_none() {
            continue;
        }
        let Some(Some(t)) = c.target else { continue };
        let scanner = w.group::<ShipStatus>(c).and_then(|s| s.cloak_scanner).map(|s| s.targets_cloaked);
        // CloakedTargetQuery: entities WITH a CloakActiveComponent.
        let Some(cloak) = cloak_of(w, t) else { continue };
        if !is_targetable(Some(cloak), scanner)
            && !crate::systems::point_defense::is_in_flock(w, t, w.entities[i].uuid) {
            w.entities[i].c.target = Some(None);
        }
    }
}
