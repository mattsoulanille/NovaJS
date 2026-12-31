//! A hold (ship/cargo_plugin.ts, ship/fleet_pool.ts `takeTons` / `addTons`)
//! and what a pilot's own suffers: jettison_cargo.ts, junk_upkeep.ts.
//!
//! The holds of a pilot's cargo escorts are pooled with its own
//! (`flightFleet`, player_escorts/pool.rs). Missions' cargo and its failures:
//! crate::systems::missions::boarding.

use crate::reused::{CargoKey, Number};
use crate::data::Data;
use crate::systems::missions::boarding;
use crate::systems::player_escorts::pool;
use crate::systems::weapons::js_str_cmp;
use crate::world::World;
use detmath as m;

/// cargo_plugin.ts `cargoUsed`.
pub fn used(c: &[(CargoKey, f64)]) -> f64 {
    c.iter().fold(0.0, |sum, s| sum + s.1)
}

/// fleet_pool.ts `poolHoldFree`.
pub fn free(c: &[(CargoKey, f64)], capacity: f64) -> f64 {
    m::js_max(0.0, capacity - used(c))
}

pub fn held(c: &[(CargoKey, f64)], key: CargoKey) -> f64 {
    c.iter().find(|s| s.0 == key).map_or(0.0, |s| s.1)
}

/// `addTons`.
pub fn add(c: &mut Vec<(CargoKey, f64)>, key: CargoKey, tons: f64) {
    if !(tons > 0.0) {
        return;
    }
    if let Some(s) = c.iter_mut().find(|s| s.0 == key) {
        s.1 += tons;
        return;
    }
    c.push((key, 0.0 + tons));
}

/// `Map.set` of a key it holds.
pub fn set(c: &mut [(CargoKey, f64)], key: CargoKey, tons: f64) {
    c.iter_mut().find(|s| s.0 == key).expect("cargo aboard").1 = tons;
}

/// `addToPool` with no escorts' holds: whole tons, as many as fit; how many
/// went in.
pub fn pour(c: &mut Vec<(CargoKey, f64)>, key: CargoKey, tons: f64, capacity: f64) -> f64 {
    let into = m::js_min(m::js_max(0.0, tons.floor()), free(c, capacity));
    add(c, key, into);
    into
}

/// `takeTons`.
pub fn take(c: &mut Vec<(CargoKey, f64)>, key: CargoKey, tons: f64) -> f64 {
    let Some(at) = c.iter().position(|s| s.0 == key) else { return 0.0 };
    let held = c[at].1;
    let taken = m::js_min(m::js_max(0.0, tons), held);
    if taken <= 0.0 {
        return 0.0;
    }
    if taken >= held {
        c.remove(at);
    } else {
        c[at].1 = held - taken;
    }
    taken
}

/// jettison_cargo.ts `applyJettisonCargo`.
pub fn jettison(w: &mut World, data: &Data, i: usize) {
    let uuid = w.entities[i].uuid;
    let missions = boarding::mission_cargo_aboard(w, data, i); // missions-track hook
    if pool::jettison(w, data, uuid, missions) {
        let failed = missions && boarding::jettisoned(w, data, i);
        crate::outbox::tell(w, "CargoJettisonedEvent", Some(&[uuid]), |r, _| r.flag("missionFailed", failed));
    }
}

const JUNK_UPKEEP_INTERVAL_MS: f64 = 4660.0;
const JUNK_UPKEEP_EXTRA_EVERY: f64 = 4.0;
const JUNK_UPKEEP_EXTRA_DELAY_MS: f64 = 480.0;

fn junk_upkeep_steps(previous: f64, now: f64) -> f64 {
    if now <= previous {
        return 0.0;
    }
    let crossings = |previous: f64, now: f64, period: f64, offset: f64| m::js_max(0.0,
        ((now - offset) / period).floor() - ((previous - offset) / period).floor());
    let delay = JUNK_UPKEEP_EXTRA_DELAY_MS;
    crossings(previous, now, JUNK_UPKEEP_INTERVAL_MS, 0.0)
        + crossings(m::js_max(previous, delay), m::js_max(now, delay),
            JUNK_UPKEEP_INTERVAL_MS * JUNK_UPKEEP_EXTRA_EVERY, delay)
}

/// TS `JunkUpkeepSystem`: jünk multiplies or decays in a pilot's hold.
pub fn junk_upkeep_system(w: &mut World, data: &Data) {
    let steps = junk_upkeep_steps(w.time.time - w.time.delta_ms, w.time.time);
    if steps <= 0.0 {
        return;
    }
    for k in 0..w.kinds.ships.len() {
        let e = &w.entities[w.kinds.ships[k] as usize];
        if !super::controlled(&e.c) || w.parts(&e.c).is_none_or(|p| p.ship_physics.is_none()) {
            continue;
        }
        let uuid = e.uuid;
        // (None: no hold.)
        let Some(mut fleet) = pool::flight_fleet(w, data, uuid, None) else { continue };
        let mut at = 0.0;
        while at < steps {
            junk_upkeep_step(&mut fleet.holds, data);
            at += 1.0;
        }
        fleet.write_back(w);
    }
}

/// `junkUpkeepStep` for a pilot's hold and its cargo escorts'.
fn junk_upkeep_step(holds: &mut [pool::Hold], data: &Data) {
    let mut keys: Vec<CargoKey> = holds.iter().flat_map(|h| &h.cargo).filter(|s| s.1 > 0.0)
        .map(|s| s.0).filter(|&k| data.junk_breeds.get(k.at()).is_some_and(|j| j.is_some())).collect();
    keys.sort_unstable_by(|&a, &b| js_str_cmp(&data.cargo_keys[a], &data.cargo_keys[b]));
    keys.dedup();
    for key in keys {
        if data.junk_breeds.get(key.at()) == Some(&Some(true)) {
            pool::add(data, holds, key, 1.0);
        } else {
            pool::remove(data, holds, key, 1.0);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// junk_upkeep_test.ts: a step each 4660 ms, one more 480 ms after each fourth.
    #[test]
    fn steps() {
        assert_eq!(junk_upkeep_steps(4650.0, 4660.0), 1.0);
        assert_eq!(junk_upkeep_steps(4660.0, 4670.0), 0.0);
        assert_eq!(junk_upkeep_steps(0.0, 4.0 * 4660.0 + 480.0), 5.0);
        assert_eq!(junk_upkeep_steps(-20.0, 0.0), 1.0);
    }

    /// In a full hold it shows which jünk goes first: the one with the smaller id, whatever number it has.
    #[test]
    fn junk_goes_by_its_id() {
        let of = |ids: [&str; 2]| {
            let (breeds, rots) = if ids.contains(&"junk:a") { ("junk:a", "junk:b") } else { ("junk:\u{1f600}", "junk:\u{ff61}") };
            let mut d = Data::default();
            for id in ids {
                d.cargo_keys.add(id.to_string());
                d.edit().junk_breeds.push(Some(id == breeds));
            }
            let k = |id: &str| d.cargo_keys.find(id).unwrap();
            let mut holds = [pool::Hold { capacity: 20.0, cargo: vec![(k(breeds), 16.0), (k(rots), 4.0)] }];
            junk_upkeep_step(&mut holds, &d);
            [k(breeds), k(rots)].map(|k| held(&holds[0].cargo, k))
        };
        // (`a` breeds and finds no room; then `b` rots.)
        assert_eq!([of(["junk:a", "junk:b"]), of(["junk:b", "junk:a"])], [[16.0, 3.0]; 2]);
        // (Smaller by its UTF-16, as in JS: its UTF-8 is the greater.)
        assert_eq!([of(["junk:\u{1f600}", "junk:\u{ff61}"]), of(["junk:\u{ff61}", "junk:\u{1f600}"])], [[16.0, 3.0]; 2]);
    }

    #[test]
    fn holds() {
        use CargoKey as K;
        let mut c = Vec::new();
        add(&mut c, K(3), 5.0);
        add(&mut c, K(1), 0.0);
        add(&mut c, K(2), 1.5);
        assert_eq!((c.len(), used(&c), free(&c, 6.0)), (2, 6.5, 0.0));
        assert_eq!(take(&mut c, K(3), 9.0), 5.0);
        assert_eq!((c.len(), held(&c, K(2)), held(&c, K(3))), (1, 1.5, 0.0));
    }
}
