//! A baseline: the room as TypeScript sends it to who joins in mid-play (nova_ecs `wireSnapshotWorld`; DESIGN_BASELINE.md).
//!
//! It is made into what a genesis bundle says of a room (`genesis`, `statics`, `order`), and loaded as one, with three differences.
//! It has shots, beams and blasts, which no genesis has (`flying`).
//! It is read as a record's ship is: each value by the codec that TS has for it (crate::wire). And it lacks what a joiner derives
//! himself (core/entity_factory.ts `deriveEntityComponents`): of the room's things here, of the ships in `scene::load_into`.
//!
//! Nothing that is wrong with one of its entities ends the load at once: it goes on through all of them, and gives every reason.

use crate::data::Data;
use crate::wire;
use serde_json::{json, Map, Value};
use std::collections::BTreeSet;

/// (`<Room>`.entities has it apart.)
const SINGLETON: &str = "singleton";
/// Reasons that a refusal writes out.
const SAID: usize = 200;

/// Reasons, a line for each. (The last one is what ended the load: it is always told.)
pub fn all(mut wrong: Vec<String>) -> String {
    let more = wrong.len().saturating_sub(SAID);
    if more > 0 {
        let last = wrong.pop().expect("more than SAID");
        wrong.truncate(SAID - 1);
        wrong.extend([format!("and {more} more, and the last:"), last]);
    }
    wrong.join("\n")
}

/// `fromJsonSafe` (snapshot_plugin.ts), in place. Whether there is anything: false is `undefined`. What is no finite number stays the
/// object it is sent as, which no shape takes for a number.
fn plain(v: &mut Value) -> bool {
    match v {
        Value::Object(o) if o.contains_key("$undefined") => return false,
        Value::Object(o) if o.contains_key("$negzero") => *v = json!(-0.0),
        Value::Object(o) => o.retain(|_, x| plain(x)),
        Value::Array(a) => for x in a {
            if !plain(x) {
                *x = Value::Null;
            }
        },
        _ => {}
    }
    true
}

/// The kinds of entity that the room's things are not, by the component that only they have (scene_world.mjs `kindOf`).
const KINDS: [(&str, &str); 5] = [("Ship", "ship"), ("ProjectileData", "projectile"), ("BeamData", "beam"), ("BlastComponent", "blast"), ("ShipExplosion", "blast")];

/// An entity's components, decoded; what is wrong with them goes into `wrong`.
fn components(who: &str, list: Value, data: &Data, wrong: &mut Vec<String>) -> Map<String, Value> {
    let mut out = Map::new();
    let Value::Array(list) = list else {
        wrong.push(format!("{who}: components {list}"));
        return out;
    };
    for mut e in list {
        let Some([Value::String(name), v, Value::String(how)]) = e.as_array_mut().map(Vec::as_mut_slice) else {
            wrong.push(format!("{who}: a component that is not [name, value, codec]"));
            continue;
        };
        let v = plain(v).then_some(&*v);
        match wire::decode_of_snapshot(name, v, how, data) {
            Ok(_) if out.contains_key(name) => wrong.push(format!("{who} has {name} twice")),
            Ok(v) => { out.insert(std::mem::take(name), v); }
            Err(why) => wrong.push(format!("{who} has {why}")),
        }
    }
    out
}

/// An object of these fields. (`json!` copies what it is given.)
fn object<const N: usize>(fields: [(&str, Value); N]) -> Value {
    Value::Object(fields.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

/// core/collisions_plugin.ts `HitboxHullSpriteDeriver`: which hull it is the picture says. (Its place every step sets.)
fn derive_ship(c: &mut Map<String, Value>, data: &Data) {
    let sheet = c.get("AnimationComponent").and_then(|a| a["images"]["baseImage"]["id"].as_str());
    if sheet.is_some_and(|s| data.hulls.template_index(s).is_some()) && c.contains_key("MovementState") && c.contains_key("CollisionVulnurability") {
        c.insert("HitboxHullComponent".into(), true.into());
    }
}

/// `PlanetDataDeriver`, or the `{id}` that a snapshot has of it: the row of `planets`, the bundle's spöbs of this room.
/// So of the picture, of which a snapshot says whose it is: its own spöb's (`PlanetAnimationProvider`), which an armed stellar fires from.
fn derive_planet(c: &mut Map<String, Value>, planets: &Value) -> Result<(), String> {
    let id = |k: &str| c.get(k).map(|v| v["id"].clone());
    let Some(Value::String(id)) = id("PlanetData").or(id("Planet")) else { return Ok(()) };
    let row = planets.get(&id).ok_or_else(|| format!("the spöb {id}, which is not among the bundle's `planets`"))?;
    c.insert("PlanetData".into(), row.clone());
    if let Some(picture) = c.get_mut("AnimationComponent") {
        if *picture != json!({ "owner": "planet", "id": id }) || row["animation"].is_null() {
            return Err(format!("AnimationComponent {picture}, which is not the picture of its spöb {id}"));
        }
        *picture = row["animation"].clone();
    }
    Ok(())
}

/// Ends a load whose reasons are `wrong`, if there are any: with the last one, which `scene::load_into` puts behind the others.
pub(crate) fn end(wrong: &mut Vec<String>) -> Result<(), String> {
    wrong.pop().map_or(Ok(()), Err)
}

/// SIMULATION_RESOURCES (snapshot_policies.ts), in its order: the clock, the random state, the count of ids. In place of one that is wrong
/// stands a good one, so that the load comes to the entities and says what is wrong with them too.
fn resources(base: &Value, wrong: &mut Vec<String>) -> [Value; 3] {
    let mut out = [json!({ "time": 0, "delta_s": 0, "delta_ms": 0, "frame": 0 }), json!([0, 0, 0, 0]), json!(0)];
    let tick = base["tick"].as_u64();
    if tick.is_none() {
        wrong.push(format!("the baseline's tick {} is no whole number", base["tick"]));
    }
    let Some([time, random, ids]) = base["resources"].as_array().map(Vec::as_slice) else {
        wrong.push("the baseline's resources are not the clock, the random state and the count of ids".into());
        return out;
    };
    let mut time = time.clone();
    if !plain(&mut time) {
        time = Value::Null;
    }
    let u32s = |v: &Value| v.as_u64().is_some_and(|n| u32::try_from(n).is_ok());
    match ["time", "delta_s", "delta_ms", "frame"].iter().find(|k| !time[**k].is_number()) {
        Some(k) => wrong.push(format!("the baseline's clock: its {k} is {}", time[*k])),
        None if tick.is_some_and(|t| time["frame"].as_f64() != Some(t as f64)) =>
            wrong.push(format!("the baseline is damaged: it is of tick {}, and its clock says {}", base["tick"], time["frame"])),
        None => out[0] = time,
    }
    match random.as_array() {
        Some(r) if r.len() == 4 && r.iter().all(u32s) => out[1] = random.clone(),
        _ => wrong.push(format!("the baseline's random state is not four whole numbers up to {}", u32::MAX)),
    }
    match u32s(ids) {
        true => out[2] = ids.clone(),
        false => wrong.push(format!("the baseline's count of ids is no whole number up to {}", u32::MAX)),
    }
    out
}

/// Every ship has some of these, and none of the room's things has any. So with them it is the `Ship` that is missing.
const OF_SHIPS: [&str; 5] = ["ControlledBy", "NpcComponent", "Shield", "Armor", "OutfitsStateComponent"];

/// Puts `genesis`, `flying`, `statics` and `order` into `b` in place of its `baseline`, if it has one. Its tables are in `data`.
/// What is wrong goes into `wrong`, and an entity with something wrong is left out.
pub(crate) fn unfold(b: &mut Value, data: &Data, wrong: &mut Vec<String>) -> Result<(), String> {
    let Some(mut base) = b.get_mut("baseline").map(Value::take) else { return Ok(()) };
    b.as_object_mut().expect("a bundle").remove("baseline");
    if !data.stage.has_missions() {
        return Err(format!("unsupported in the {} stage: a baseline", data.stage.name()));
    }
    let [time, random, ids] = resources(&base, wrong);
    let (mut ships, mut flying, mut statics) = (Vec::new(), Vec::new(), Vec::new());
    let mut order = vec![Value::from(SINGLETON)];
    let mut had = BTreeSet::from([SINGLETON.to_string()]);
    let mut own = components(SINGLETON, base.get_mut("singleton").map_or(Value::Null, Value::take), data, wrong);
    own.insert("SingletonComponent".into(), true.into());
    statics.push(object([("uuid", SINGLETON.into()), ("name", SINGLETON.into()), ("components", own.into())]));

    // (By `get_mut`: an index into a `&mut Value` that is no object is a panic.)
    let entities = base.get_mut("entities").and_then(Value::as_array_mut).ok_or("the baseline's entities are no list")?;
    if entities.len() > crate::intake::MAX_LIST {
        return Err(format!("unsupported: a baseline of {} entities, at most {}", entities.len(), crate::intake::MAX_LIST));
    }
    for e in entities {
        let Some(uuid) = e["uuid"].as_str().map(str::to_string) else {
            wrong.push("the baseline has an entity without uuid".into());
            continue;
        };
        let uuid = &uuid[..];
        if !had.insert(uuid.to_string()) {
            wrong.push(format!("the baseline has two entities of the uuid {uuid}"));
            continue;
        }
        let before = wrong.len();
        if !matches!(e["name"], Value::Null | Value::String(_)) {
            wrong.push(format!("{uuid}: the name {}", e["name"]));
        }
        let mut c = components(uuid, e["components"].take(), data, wrong);
        let kind = KINDS.iter().find(|k| c.contains_key(k.0)).map(|k| k.1);
        match kind {
            Some("ship") => {
                derive_ship(&mut c, data);
                wrong.extend(c.keys().filter(|k| crate::known::REFUSED.contains(&k.as_str())).map(|k| format!("unsupported: entity {uuid} has {k}, a component the engine does not support")));
            }
            // (systems/in_flight.rs)
            Some(_) => {}
            None => {
                let of_ships: Vec<&str> = OF_SHIPS.into_iter().filter(|k| c.contains_key(*k)).collect();
                if !of_ships.is_empty() {
                    wrong.push(format!("unsupported: entity {uuid} has {} and no Ship", of_ships.join(", ")));
                } else if let Err(why) = crate::systems::travel::one_thing(uuid, &c) {
                    wrong.push(why);
                } else if let Err(why) = derive_planet(&mut c, &b["planets"]) {
                    wrong.push(format!("{uuid} has {why}"));
                }
            }
        }
        if wrong.len() > before {
            continue;
        }
        order.push(uuid.into());
        let e = object([("uuid", uuid.into()), ("kind", kind.into()), ("name", e["name"].take()), ("components", c.into())]);
        match kind {
            Some("ship") => ships.push(e),
            Some(_) => flying.push(e),
            None => statics.push(e),
        }
    }
    b["genesis"] = object([("time", time), ("rng", random), ("idCounter", ids), ("entities", ships.into())]);
    b["flying"] = flying.into();
    b["statics"] = statics.into();
    b["order"] = order.into();
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A value of each component that a codec written by hand reads, and TS takes unread: its name, what is right, what is not.
    /// (`$` stands for what has no JSON.)
    fn values() -> Vec<(&'static str, Value, Vec<Value>)> {
        let nan = json!({ "$nonfinite": "NaN" });
        let weapon = json!({ "lastFired": 1, "burstCount": 0, "reloadingBurst": false, "wasFiring": true, "exitIndex": 2 });
        let blast = json!({ "shield": 1, "armor": 2, "ionization": 0, "ionizationColor": 0, "passThroughShield": 0, "knockback": 3 });
        vec![
            ("AnalogControl", json!({ "heading": null, "throttle": 0.5 }), vec![json!({ "throttle": 1 }), json!({ "heading": 1 }), json!({ "heading": "1", "throttle": 1 }), json!({ "heading": nan, "throttle": 1 })]),
            ("BlastComponent", blast.clone(), vec![without(&blast, "shield"), with(&blast, "armor", json!("2")), with(&blast, "knockback", nan.clone()), with(&blast, "disableOnly", json!(1))]),
            ("BlastDone", json!({ "done": false }), vec![json!({}), json!({ "done": 0 })]),
            ("BlastIgnoreComponent", json!(["a", "b"]), vec![json!([1]), json!({ "0": "a" }), json!("a")]),
            ("BlastRadiusComponent", json!(12.5), vec![json!("12"), nan.clone(), json!(null)]),
            ("CollisionHitter", json!(["normal"]), vec![json!([null]), json!({ "hitTypes": ["normal"] })]),
            ("CollisionVulnurability", json!(["normal", "pointDefense"]), vec![json!([["normal"]]), json!({ "vulnerableTo": [] })]),
            ("DecoyTargetComponent", json!({ "weight": 1 }), vec![json!({}), json!({ "weight": true })]),
            ("ShipControlState", json!([["accelerate", "start"], ["reverse", false], ["fire", "repeat"]]), vec![json!([["accelerate", "stop"]]), json!([["accelerate"]]), json!([[1, true]]),
                json!([["accelerate", true], ["accelerate", false]]), json!({ "accelerate": true })]),
            ("ShipExplodingComponent", json!(1234.5), vec![json!(false), nan.clone()]),
            ("ShipExplosion", json!({ "mass": 40 }), vec![json!({}), json!({ "mass": null })]),
            ("SubCount", json!([["nova:200", 2]]), vec![json!([["nova:200", "2"]]), json!([["nova:200", 1], ["nova:200", 2]]), json!([[200, 2]])]),
            ("TargetIndexComponent", json!({ "index": -1 }), vec![json!({}), json!({ "index": "0" })]),
            ("WeaponsComponent", json!([["nova:128", weapon]]), vec![json!([["nova:128"]]), json!([["nova:128", without(&weapon, "exitIndex")]]), json!([["nova:128", with(&weapon, "wasFiring", json!(1))]]),
                json!([["nova:128", with(&weapon, "lastShot", json!(7))]]), json!([["nova:128", weapon], ["nova:128", weapon]]), json!({ "nova:128": weapon })]),
        ]
    }
    fn with(v: &Value, k: &str, x: Value) -> Value {
        let mut v = v.clone();
        v[k] = x;
        v
    }
    fn without(v: &Value, k: &str) -> Value {
        let mut v = v.clone();
        v.as_object_mut().expect("an object").remove(k);
        v
    }

    #[test]
    fn what_ts_takes_unread_is_read_here() {
        let data = Data::default();
        let file: Value = serde_json::from_str(include_str!("snapshot_shapes.json")).expect("shapes");
        let all = values();
        assert_eq!(all.iter().map(|v| v.0).collect::<BTreeSet<_>>(), file.as_object().expect("shapes").keys().map(|k| &k[..]).collect());
        for (name, right, wrong) in all {
            let of = |v: &Value, how: &str| {
                let mut said = Vec::new();
                let c = components("x", json!([[name, v, how]]), &data, &mut said);
                (c.len(), said)
            };
            assert_eq!(of(&right, "wire"), (1, vec![]), "{name}");
            // Whatever else comes of it: a refusal, which names the entity and the component.
            for v in wrong.iter().chain(&[json!(null), json!({ "$undefined": true })]) {
                let (n, said) = of(v, "wire");
                assert!(n == 0 && said.len() == 1 && said[0].starts_with(&format!("x has {name} ")), "{name} {v}: {said:?}");
            }
            assert!(of(&right, "serializer").1[0].contains("not its own"), "{name}");
        }
    }

    #[test]
    fn a_way_to_fly_is_never_minus_nothing() {
        let data = Data::default();
        for (n, taken) in [(json!(0), true), (json!({ "$negzero": true }), false)] {
            let mut wrong = Vec::new();
            let v = json!({ "maxVelocity": 1, "turnRate": 1, "acceleration": 1, "movementType": n });
            assert_eq!(components("x", json!([["MovementPhysics", v, "serializer"]]), &data, &mut wrong).len() == 1, taken, "{wrong:?}");
        }
    }

    #[test]
    fn a_list_of_components_is_read_whole() {
        let data = Data::default();
        let mut wrong = Vec::new();
        let done = json!(["BlastDone", { "done": true }, "wire"]);
        let c = components("x", json!([["Nothing", 1, "wire"], done, done, ["BlastDone", 1], { "a": 1 }]), &data, &mut wrong);
        assert_eq!(c.len(), 1);
        assert_eq!(wrong, ["x has Nothing, a component that no codec knows", "x has BlastDone twice", "x: a component that is not [name, value, codec]", "x: a component that is not [name, value, codec]"]);
        components("y", json!({}), &data, &mut wrong);
        assert_eq!(wrong.last().map(|s| &s[..]), Some("y: components {}"));
    }

    /// A baseline of two entities that are no ships, and what `unfold` makes of it once `change` has been at it.
    fn unfolded(change: impl FnOnce(&mut Value)) -> (Value, Vec<String>) {
        let of = |uuid: &str| json!({ "uuid": uuid, "name": "n", "components": [["ProjectileFireTime", { "$negzero": true }, "serializer"], ["DecoyTargetComponent", { "weight": 1 }, "wire"]] });
        let mut b = json!({ "planets": { "nova:7": { "id": "nova:7", "animation": { "exitPoints": 1 } }, "nova:8": { "id": "nova:8" } }, "baseline": { "tick": 7, "entities": [of("z"), of("a")], "singleton": [],
            "resources": [{ "frame": 7, "time": 116.5, "delta_ms": 16.5, "delta_s": 0.0165 }, [1, 2, 3, 4], 9] } });
        change(&mut b["baseline"]);
        let data = Data::on(crate::tables::GameTables { stage: crate::data::Stage::Missions, ..Default::default() });
        let mut wrong = Vec::new();
        if let Err(why) = unfold(&mut b, &data, &mut wrong) {
            wrong.push(why);
        }
        (b, wrong)
    }

    #[test]
    fn a_baseline_becomes_what_genesis_says() {
        let (b, said) = unfolded(|_| ());
        assert_eq!(said, [""; 0]);
        assert_eq!(b["order"], json!(["singleton", "z", "a"]));
        assert_eq!(b["genesis"], json!({ "time": { "frame": 7, "time": 116.5, "delta_ms": 16.5, "delta_s": 0.0165 }, "rng": [1, 2, 3, 4], "idCounter": 9, "entities": [] }));
        assert_eq!(b["statics"].as_array().map(Vec::len), Some(3));
        let zero = b["statics"][1]["components"]["ProjectileFireTime"].as_f64().expect("a number");
        assert!(zero == 0.0 && zero.is_sign_negative());
        assert!(b.get("baseline").is_none());
    }

    #[test]
    fn a_damaged_baseline_is_refused_by_what_is_wrong() {
        type Change = fn(&mut Value);
        let alone: [(Change, &str); 14] = [
            (|b| b["tick"] = json!(8), "it is of tick 8, and its clock says 7"),
            (|b| b["tick"] = json!(-1), "the baseline's tick -1 is no"),
            (|b| b["resources"][0] = json!(null), "the baseline's clock: its time is null"),
            (|b| b["resources"][0]["delta_s"] = json!({ "$nonfinite": "NaN" }), "the baseline's clock: its delta_s is"),
            (|b| b["resources"][1] = json!([1, 2, 3]), "random state is not four"),
            (|b| b["resources"][1] = json!([1, 2, 3, 4, 5]), "random state is not four"),
            (|b| b["resources"][1][3] = json!(-1), "random state is not four"),
            (|b| b["resources"][2] = json!("9"), "count of ids is no"),
            (|b| b["resources"][2] = json!(1u64 << 32), "count of ids is no"),
            (|b| b["resources"].as_array_mut().expect("three").truncate(2), "the baseline's resources are not"),
            (|b| b["entities"] = json!({}), "the baseline's entities are no list"),
            (|b| b["entities"][0]["uuid"] = json!(5), "an entity without uuid"),
            (|b| b["entities"] = vec![json!({}); crate::intake::MAX_LIST + 1].into(), "at most"),
            (|b| b["entities"][0]["components"] = json!([["Shield", { "current": 1, "recharge": 1, "min": 0, "max": 1, "changed": false }, "serializer"]]), " and no Ship"),
        ];
        for (change, why) in alone {
            let said = unfolded(change).1;
            assert!(said.len() == 1 && said[0].contains(why), "{why}: {said:?}");
        }
        // Everything that is wrong, in one go.
        let (b, said) = unfolded(|b| {
            let mut z = b["entities"][0].clone();
            b["entities"].as_array_mut().expect("entities").push(z.clone());
            z["uuid"] = json!("y");
            z["name"] = json!(3);
            z["components"] = json!([["Dance", 1, "serializer"], ["BlastDone", { "done": true }, "wire"]]);
            b["entities"].as_array_mut().expect("entities").extend([z, json!({ "uuid": "p", "components": [["Planet", { "id": "nova:1" }, "serializer"]] })]);
            b["singleton"] = json!([["Waltz", 1, "wire"]]);
            b["resources"] = json!([{}, [], null]);
        });
        for (why, line) in ["its time is null", "random state", "count of ids", "singleton has Waltz", "two entities of the uuid z", "y: the name 3", "y has Dance", "p has "].iter().zip(&said) {
            assert!(line.contains(why), "{why}: {said:#?}");
        }
        assert_eq!(said.len(), 8, "{said:#?}");
        assert_eq!(b["order"], json!(["singleton", "z", "a"]));
    }

    /// (That an armed one fires from it as in TS: the baselines of the scenes `ai2_stellar_guns` and `player_tribute`.)
    #[test]
    fn a_stellar_has_the_picture_of_its_own_spob() {
        let planets = json!({ "nova:7": { "id": "nova:7", "animation": { "exitPoints": 1 } }, "nova:8": { "id": "nova:8" } });
        let of = |id: &str, picture: Value| {
            let mut c = json!({ "Planet": { "id": id }, "AnimationComponent": picture }).as_object().expect("components").clone();
            derive_planet(&mut c, &planets).map(|()| c["AnimationComponent"].clone())
        };
        assert_eq!(of("nova:7", json!({ "owner": "planet", "id": "nova:7" })), Ok(json!({ "exitPoints": 1 })));
        for (id, picture) in [("nova:7", json!({ "owner": "planet", "id": "nova:8" })), ("nova:7", json!({ "owner": "ship", "id": "nova:7" })), ("nova:8", json!({ "owner": "planet", "id": "nova:8" })), ("nova:7", json!(null))] {
            let said = of(id, picture).expect_err("another's");
            assert!(said.contains("not the picture of its spöb"), "{said}");
        }
    }

    #[test]
    fn a_long_list_of_reasons_is_cut() {
        let said = all((0..SAID + 7).map(|n| n.to_string()).collect());
        assert_eq!(said.lines().skip(SAID - 2).collect::<Vec<_>>(), ["198", "and 7 more, and the last:", "206"]);
    }
}
