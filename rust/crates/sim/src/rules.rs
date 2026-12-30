//! The limits a room runs under (TS core/engine_limits.ts `ENGINE_LIMITS`, `engineLimitsOf`) and
//! the rule that picks them (core/room_rules.ts `roomRulesOf`).
//!
//! The numbers are the bundle's (`rules.limits`, both tables as TS has them): TS says to change them in its own
//! table, so there is no copy here. Which of the two is in force is the room's, and may change in a run. A bundle
//! from before `rules.limits` has one table alone, of the rule its room had when it was made.

use crate::data::Data;
use crate::groups::WorldEntityState;
use crate::systems::travel::RoomRules;
use crate::world::World;
use serde_json::Value;

/// `SpawnCaps`.
#[derive(Debug, Clone, Copy, Default, PartialEq)]
pub struct Caps {
    pub soft: f64,
    pub hard: f64,
    pub refusal_reloads: bool,
}

/// `EngineLimits`.
#[derive(Debug, Clone, Copy, Default, PartialEq)]
pub struct EngineLimits {
    pub shots: Caps,
    pub beams: Caps,
    /// Infinity: the submunitions of a shot are not counted.
    pub family_budget: f64,
    pub ships_total: usize,
    pub ships_others: usize,
}

/// What the rules mean for this step, looked up once as it begins (`refresh`): nothing sets them within a step.
#[derive(Debug, Clone, Copy, Default)]
pub struct InForce {
    pub limits: EngineLimits,
    pub point_defense_novajs: bool,
}

/// The bundle's tables by rule: `novajs`, `original`.
pub type Tables = [Option<EngineLimits>; 2];

fn name(original: bool) -> &'static str {
    if original { "original" } else { RoomRules::OTHER }
}

/// A limit: a number from 0 up, or "Infinity".
///
/// Plain JSON writes Infinity as null, and null is what is not there. Of the two only one can be meant, and it is not said which: refused.
fn limit(v: &Value, what: &str) -> Result<f64, String> {
    if v.is_null() {
        return Err(format!("the bundle is damaged: it has no {what} (Infinity is written \"Infinity\", never null)"));
    }
    crate::scene::special_num(v).ok().filter(|n| *n >= 0.0).ok_or_else(|| format!("the bundle is damaged: {what} is {v}"))
}

fn caps(v: &Value, what: &str) -> Result<Caps, String> {
    Ok(Caps {
        soft: limit(&v["soft"], &format!("{what}.soft"))?,
        hard: limit(&v["hard"], &format!("{what}.hard"))?,
        refusal_reloads: v["refusalReloads"].as_bool().ok_or_else(|| format!("the bundle is damaged: it has no {what}.refusalReloads"))?,
    })
}

/// One table: `shots`, `beams` and `familyBudget` of `v`, and `ships`. `at` and `ships_at` say where they are in the bundle.
fn table(v: &Value, at: &str, ships: &Value, ships_at: &str) -> Result<EngineLimits, String> {
    let ships = |k: &str| crate::intake::cap(&ships[k], &format!("{ships_at}.{k}")).map_err(|e| format!("the bundle is damaged: {e}"));
    Ok(EngineLimits {
        shots: caps(&v["shots"], &format!("{at}.shots"))?,
        beams: caps(&v["beams"], &format!("{at}.beams"))?,
        family_budget: limit(&v["familyBudget"], &format!("{at}.familyBudget"))?,
        ships_total: ships("total")?,
        ships_others: ships("others")?,
    })
}

/// `data.limits` and `data.rules` of bundle `b`, whose statics are the room's as it is loaded.
pub(crate) fn load(b: &Value, data: &mut Data) -> Result<(), String> {
    let holder = b["statics"].as_array().into_iter().flatten().find(|s| s["uuid"] == crate::systems::player::nav::ROOM_RULES);
    if let Some(r) = holder.and_then(|s| s["components"].get("RoomRules")) {
        data.rules = RoomRules::parse(r)?;
    }
    let rules = &b["rules"];
    // It was written of the same room, beside the rules' own entity.
    if let Some(pd) = rules["pointDefense"].as_str().filter(|pd| *pd != name(data.rules.point_defense_original)) {
        return Err(format!("the bundle contradicts itself: rules.pointDefense is {pd:?}, and its room has {:?}",
            name(data.rules.point_defense_original)));
    }
    if let Some(both) = rules.get("limits") {
        for original in [false, true] {
            let (at, v) = (format!("rules.limits.{}", name(original)), &both[name(original)]);
            data.limits[original as usize] = Some(table(v, &at, &v["ships"], &format!("{at}.ships"))?);
        }
    } else {
        data.limits[data.rules.limits_original as usize] = Some(table(rules, "rules", &b["travel"]["shipCaps"], "travel.shipCaps")?);
    }
    Ok(())
}

/// Whether this peer can follow a room that sets `rules`. If not, no other peer is to blame: its own bundle lacks what they have.
pub(crate) fn check(rules: &RoomRules, data: &Data) -> Result<(), String> {
    if data.limits[rules.limits_original as usize].is_none() {
        return Err(format!("the room sets its `limits` to {:?}, and the bundle, an old one, has the table of {:?} alone \
            (make it anew: ts_harness/run_scene.mjs)", name(rules.limits_original), name(!rules.limits_original)));
    }
    Ok(())
}

/// `roomRulesOf(entities)`: the live rules, or what a room without any runs.
pub(crate) fn of(w: &World, data: &Data) -> RoomRules {
    // (Before the player stage nothing can change them.)
    let Some(uuid) = data.player.room_rules else { return data.rules };
    w.get(uuid).and_then(|e| w.group::<WorldEntityState>(&e.c)?.room_rules).unwrap_or(RoomRules::DEFAULT)
}

/// As a step begins: `w.in_force`.
pub(crate) fn refresh(w: &mut World, data: &Data) {
    let rules = of(w, data);
    match data.limits[rules.limits_original as usize] {
        Some(limits) => w.in_force = InForce { limits, point_defense_novajs: !rules.point_defense_original },
        // (`check` has refused the input. What is left is a room whose rules somebody took away.)
        None => crate::fault::note(|| check(&rules, data).expect_err("no table")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn table_of(budget: Value) -> Value {
        json!({"shots": {"soft": 1, "hard": 2, "refusalReloads": true}, "beams": {"soft": 3, "hard": 4, "refusalReloads": false},
            "familyBudget": budget, "ships": {"others": 5, "total": 6}})
    }

    fn loaded(rules: Value) -> Result<Tables, String> {
        let mut data = Data::default();
        load(&json!({"rules": rules, "travel": {"shipCaps": {"others": 7, "total": 8}}}), &mut data).map(|_| data.limits)
    }

    /// Infinity is not null: neither is taken for the other, in either kind of bundle.
    #[test]
    fn infinity_is_not_nothing() {
        let both = |b: Value| loaded(json!({"limits": {"original": table_of(b), "novajs": table_of(json!(9))}}));
        let [novajs, original] = both(json!("Infinity")).unwrap().map(Option::unwrap);
        assert_eq!((novajs.family_budget, original.family_budget), (9.0, f64::INFINITY));
        assert_eq!((original.ships_others, original.ships_total), (5, 6));
        let old = loaded(table_of(json!("Infinity"))).unwrap();
        assert_eq!((old[0].unwrap().family_budget, old[0].unwrap().ships_total, old[1]), (f64::INFINITY, 8, None));
        // (As plain JSON would have it, and what is no limit at all.)
        for (v, says) in [(Value::Null, "never null"), (json!("NaN"), "is \"NaN\""), (json!(-1), "is -1"), (json!("many"), "is \"many\"")] {
            let e = both(v.clone()).unwrap_err();
            assert!(e.contains("rules.limits.original.familyBudget") && e.contains(says), "{e}");
            let e = loaded(table_of(v)).unwrap_err();
            assert!(e.contains("rules.familyBudget") && e.contains(says), "{e}");
        }
        assert!(both(json!(1)).is_ok() && loaded(json!({"limits": {"original": table_of(json!(1))}})).is_err());
    }
}
