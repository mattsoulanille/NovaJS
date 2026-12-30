//! The good scenes of the tests that break them.
#![allow(dead_code)] // (not every test needs all of it)

use serde_json::{json, Value};

/// A scene's bundle and inputs, and the ships that TypeScript made for it (`sim::derive_check`).
pub struct Good {
    pub name: String,
    pub bundle: Value,
    pub ts: Value,
    pub inputs: Value,
}

/// The scenes from their start.
pub fn fixture() -> Vec<Good> {
    everything().into_iter().filter(|g| g.bundle["genesis"].is_object()).collect()
}
/// What late joiners get.
pub fn joins() -> Vec<Good> {
    everything().into_iter().filter(|g| g.bundle["baseline"].is_object()).collect()
}

/// `broken_bundles.json`: each scene's `Good`, in which {"$": n} is
/// the nth of `parts` (and in a part, an earlier one).
pub fn everything() -> Vec<Good> {
    fn whole(v: &Value, parts: &[Value]) -> Value {
        match v {
            Value::Array(a) => a.iter().map(|x| whole(x, parts)).collect(),
            Value::Object(o) => match o.get("$") {
                Some(i) => parts[i.as_u64().unwrap() as usize].clone(),
                None => Value::Object(o.iter().map(|(k, x)| (k.clone(), whole(x, parts))).collect()),
            },
            _ => v.clone(),
        }
    }
    let f: Value = serde_json::from_str(include_str!("../broken_bundles.json")).unwrap();
    let mut parts = Vec::new();
    for p in f["parts"].as_array().unwrap() {
        parts.push(whole(p, &parts));
    }
    f["scenes"].as_object().unwrap().iter().map(|(name, s)| Good {
        name: name.clone(),
        bundle: whole(&s["bundle"], &parts),
        ts: whole(&s["tsShips"], &parts),
        inputs: whole(&s["inputs"], &parts),
    }).collect()
}

/// A bundle in two texts, its tables and its room (`sim::scene::load_tables`, `load_room`), both of the data `id`.
pub fn halves(bundle: &Value, id: &str) -> (Value, Value) {
    let mut room = bundle.clone();
    let mut tables = sim::scene::take_tables(&mut room);
    (tables["dataId"], room["dataId"]) = (id.into(), id.into());
    (tables, room)
}

pub fn good(name: &str) -> Good {
    everything().into_iter().find(|g| g.name == name).unwrap()
}

pub fn records(inputs: &mut Value) -> &mut Vec<Value> {
    inputs["records"].as_array_mut().unwrap()
}
pub fn inputs_of(inputs: &mut Value) -> impl Iterator<Item = &mut Value> {
    records(inputs).iter_mut().flat_map(|r| r["inputs"].as_array_mut().unwrap())
}

/// Each ship that `inputs` bring, in order: its uuid and the entity as it is sent.
pub fn ships(inputs: &mut Value) -> Vec<(String, &mut Value)> {
    inputs_of(inputs).flat_map(|i| {
        if i["kind"] == "addEntity" {
            return vec![i];
        }
        let o = i.as_object_mut().unwrap();
        o.values_mut().filter_map(Value::as_object_mut)
            .flat_map(|e| e.iter_mut().filter(|(k, _)| ["ships", "startedMissionShips"].contains(&k.as_str())).map(|(_, l)| l))
            .flat_map(|l| l.as_array_mut().unwrap()).collect()
    }).map(|s| (s["uuid"].as_str().unwrap().to_string(), &mut s["entity"])).collect()
}
/// The first of them called `uuid`.
pub fn ship<'a>(inputs: &'a mut Value, uuid: &str) -> &'a mut Value {
    ships(inputs).into_iter().find(|s| s.0 == uuid).unwrap_or_else(|| panic!("no {uuid}")).1
}

/// A component of an entity as a record sends it; null, and then sent, if it is without.
pub fn comp<'a>(entity: &'a mut Value, name: &str) -> &'a mut Value {
    let all = entity["components"].as_array_mut().unwrap();
    let at = all.iter().position(|c| c[0] == name).unwrap_or_else(|| {
        all.push(json!([name, null]));
        all.len() - 1
    });
    &mut all[at][1]
}
pub fn without(entity: &mut Value, name: &str) {
    entity["components"].as_array_mut().unwrap().retain(|c| c[0] != name);
}
/// A component that TS takes and the engine refuses.
pub const UNFIT: &str = "ShipControl";
/// The engine does not let it in: `UNFIT` is what its reason names.
pub fn unfit(entity: &mut Value) {
    *comp(entity, UNFIT) = Value::Null;
}
