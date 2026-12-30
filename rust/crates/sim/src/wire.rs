//! An entity as a record sends it (nova_ecs serializer_plugin.ts `Serializer.Entity`), read as TypeScript reads it: what its
//! codecs do not take, nobody takes. `wire_shapes.json` has each component's codec, taken apart (ts_harness/wire_shapes.mjs,
//! which also breaks thousands of entities and holds what this makes of them against what TypeScript does).
//!
//! What comes out is what the loaders read: each component as the world holds it, with the game data in place of its id.

use crate::data::Data;
use crate::intake::same;
use crate::math::{Angle, Position};
use serde_json::{json, Map, Value};
use std::collections::BTreeMap;
use std::sync::OnceLock;

/// An entity that decodes.
pub struct Entity {
    pub name: Option<String>,
    pub components: Map<String, Value>,
}

/// An io-ts codec.
enum Shape {
    Text,
    Number,
    /// A number, or Infinity: `$nonfinite` of a snapshot (snapshot_plugin.ts `toJsonSafe`), "Infinity" of a bundle.
    Reach,
    Flag,
    Null,
    Undefined,
    Anything,
    Marker,
    Position,
    Vector,
    Angle,
    Stat,
    Is(Value),
    Of(Vec<String>),
    Has(Vec<(String, Shape)>),
    May(Vec<(String, Shape)>),
    /// `t.exact`: with the props it knows alone.
    Only(Box<Shape>, Vec<String>),
    All(Vec<Shape>),
    Any(Vec<Shape>),
    List(Box<Shape>),
    Row(Vec<Shape>),
    Map(Box<[Shape; 2]>),
    Set(Box<Shape>),
    Record(Box<[Shape; 2]>),
    /// A row of one of the data's tables, of one type or of any.
    Data(String, Option<String>),
    Animation,
}

impl Shape {
    fn of(v: &Value) -> Shape {
        if let Some(s) = v.as_str() {
            return match s {
                "string" => Shape::Text,
                "number" => Shape::Number,
                "boolean" => Shape::Flag,
                "null" => Shape::Null,
                "undefined" => Shape::Undefined,
                "unknown" => Shape::Anything,
                "marker" => Shape::Marker,
                "position" => Shape::Position,
                "vector" => Shape::Vector,
                "angle" => Shape::Angle,
                "stat" => Shape::Stat,
                _ => panic!("wire_shapes.json: {s}"),
            };
        }
        let (kind, v) = v.as_object().and_then(|o| o.iter().next()).expect("a shape");
        let all = |v: &Value| v.as_array().expect("shapes").iter().map(Shape::of).collect::<Vec<_>>();
        // (A `t.number` takes Infinity. Of a bay that destroys its ship the engine makes one; no other number that crosses is one.)
        let prop = |(k, v): (&String, &Value)| (k.clone(), if k == "suicideReach" { Shape::Reach } else { Shape::of(v) });
        let props = |v: &Value| v.as_object().expect("props").iter().map(prop).collect::<Vec<_>>();
        let two = |v: &Value| Box::new([Shape::of(&v[0]), Shape::of(&v[1])]);
        match &kind[..] {
            "is" => Shape::Is(v.clone()),
            "of" => Shape::Of(v.as_array().expect("names").iter().map(|s| s.as_str().expect("a name").to_string()).collect()),
            "has" => Shape::Has(props(v)),
            "may" => Shape::May(props(v)),
            "only" => {
                let s = Shape::of(v);
                let mut known = Vec::new();
                s.props(&mut known);
                Shape::Only(Box::new(s), known)
            }
            "all" => Shape::All(all(v)),
            "any" => Shape::Any(all(v)),
            "list" => Shape::List(Box::new(Shape::of(v))),
            "row" => Shape::Row(all(v)),
            "map" => Shape::Map(two(v)),
            "set" => Shape::Set(Box::new(Shape::of(v))),
            "record" => Shape::Record(two(v)),
            "data" => {
                let mut of = v.as_str().expect("a table").split(' ').map(str::to_string);
                Shape::Data(of.next().expect("a table"), of.next())
            }
            "animation" => Shape::Animation,
            _ => panic!("wire_shapes.json: {kind}"),
        }
    }

    /// io-ts `getProps`.
    fn props(&self, all: &mut Vec<String>) {
        match self {
            Shape::Has(p) | Shape::May(p) => all.extend(p.iter().map(|p| p.0.clone())),
            Shape::Only(_, p) => all.extend(p.iter().cloned()),
            Shape::All(s) => s.iter().for_each(|s| s.props(all)),
            _ => panic!("wire_shapes.json: `only` of what has no props"),
        }
    }

    /// `validate`: None if it does not take `v`; both None are `undefined`.
    fn take(&self, v: Option<&Value>, data: &Data) -> Option<Option<Value>> {
        let as_is = |yes: bool| yes.then(|| v.cloned());
        let number = |k: &str| v?.as_object()?.get(k)?.as_f64();
        match self {
            Shape::Text => as_is(v.is_some_and(Value::is_string)),
            Shape::Number => as_is(v.is_some_and(Value::is_number)),
            Shape::Reach if v.is_some_and(|v| *v == json!({ "$nonfinite": "+" })) => Some(Some("Infinity".into())),
            Shape::Reach => as_is(v.is_some_and(|v| v.is_number() || v == "Infinity")),
            Shape::Flag => as_is(v.is_some_and(Value::is_boolean)),
            Shape::Null => as_is(v.is_some_and(Value::is_null)),
            Shape::Undefined => as_is(v.is_none()),
            Shape::Anything => as_is(true),
            // (`undefined`, which the loaders know as true.)
            Shape::Marker => v.is_none_or(Value::is_null).then(|| Some(true.into())),
            Shape::Position => {
                let p = Position::new(number("x")?, number("y")?);
                Some(Some(json!({ "x": p.v.x, "y": p.v.y })))
            }
            Shape::Vector => Some(Some(json!({ "x": number("x")?, "y": number("y")? }))),
            Shape::Angle => Some(Some(json!({ "angle": Angle::new(number("angle")?).angle }))),
            Shape::Stat => {
                let [current, max, min, recharge] = [number("current")?, number("max")?, number("min")?, number("recharge")?];
                let boxed = |x: f64| json!({ "wrappedVal": x, "changed": false });
                Some(Some(json!({ "lastSent": 0, "wrappedCurrent": boxed(current), "wrappedRecharge": boxed(recharge), "wrappedMax": boxed(max),
                    "wrappedMin": boxed(min), "current": current, "recharge": recharge, "max": max, "min": min })))
            }
            // (`===`: -0 is 0. TS leaves it -0; of a ship's components MovementPhysics alone has such a number, and the first step makes that anew.)
            Shape::Is(x) => v.filter(|v| *v == x || x.is_number() && v.as_f64() == x.as_f64()).map(|_| Some(x.clone())),
            Shape::Of(names) => as_is(v.and_then(Value::as_str).is_some_and(|s| names.iter().any(|n| n == s))),
            Shape::Has(props) | Shape::May(props) => {
                let was = v?.as_object()?;
                let mut o = Map::new();
                for (k, x) in was.iter().filter(|(k, _)| !props.iter().any(|p| p.0 == **k)) {
                    o.insert(k.clone(), x.clone());
                }
                for (k, s) in props {
                    let was = was.get(k);
                    match s.take(was, data) {
                        Some(Some(new)) => { o.insert(k.clone(), new); }
                        Some(None) => {}
                        None if was.is_none() && matches!(self, Shape::May(_)) => {}
                        None => return None,
                    }
                }
                Some(Some(o.into()))
            }
            Shape::Only(s, known) => {
                let Some(Value::Object(mut o)) = s.take(v, data)? else { return None };
                o.retain(|k, _| known.contains(k));
                Some(Some(o.into()))
            }
            Shape::All(shapes) => {
                let each = shapes.iter().map(|s| s.take(v, data)).collect::<Option<Vec<_>>>()?;
                // `mergeAll`: what one of them made otherwise counts, and one that strips strips nothing of the others'.
                let base = v.and_then(Value::as_object);
                let mut all = Map::new();
                for o in each {
                    let Some(Value::Object(o)) = o else { return Some(o) };
                    for (k, x) in o {
                        if !all.contains_key(&k) || base.and_then(|b| b.get(&k)).is_none_or(|b| !same(b, &x)) {
                            all.insert(k, x);
                        }
                    }
                }
                Some(Some(all.into()))
            }
            Shape::Any(shapes) => shapes.iter().find_map(|s| s.take(v, data)),
            Shape::List(s) => Some(Some(list(s, v?, data)?.into())),
            Shape::Row(shapes) => {
                let a = v?.as_array()?;
                // (Of a JSON list nothing is `undefined` in the middle.)
                Some(Some(shapes.iter().enumerate().map(|(k, s)| Some(s.take(a.get(k), data)?.unwrap_or(Value::Null)))
                    .collect::<Option<Vec<_>>>()?.into()))
            }
            Shape::Map(two) => {
                // (`new Map`: the last of a key counts, in the first one's place.)
                let mut all: Vec<[Value; 2]> = Vec::new();
                let mut at = BTreeMap::new();
                for e in v?.as_array()? {
                    let e = e.as_array()?;
                    let [k, x] = [0, 1].map(|n| two[n].take(e.get(n), data));
                    let (k, x) = (k??, x?.unwrap_or(Value::Null));
                    let n = *at.entry(k.to_string()).or_insert(all.len());
                    if n == all.len() { all.push([k, x]) } else { all[n][1] = x }
                }
                Some(Some(all.into_iter().map(|e| Value::from(e.to_vec())).collect()))
            }
            Shape::Set(s) => {
                let mut had = std::collections::BTreeSet::new();
                // (-0 is 0 in a Set.)
                let key = |x: &Value| if x.as_f64() == Some(0.0) { "0".into() } else { x.to_string() };
                Some(Some(list(s, v?, data)?.into_iter().map(|x| if x.as_f64() == Some(0.0) { 0.into() } else { x })
                    .filter(|x| had.insert(key(x))).collect()))
            }
            Shape::Record(two) => {
                let mut o = Map::new();
                for (k, x) in v?.as_object()? {
                    if two[0].take(Some(&Value::from(&k[..])), data).is_some() {
                        o.insert(k.clone(), two[1].take(Some(x), data)??);
                    }
                }
                Some(Some(o.into()))
            }
            // (No shïp has one of another table: it stays an id, to be refused by its name. One that the table has not does not decode.)
            Shape::Data(table, kind) => {
                let id = v?.as_object()?.get("id")?.as_str()?;
                match &table[..] {
                    "Ship" => Some(Some(data.game_data["Ship"].get(id)?.clone())),
                    "Weapon" if data.game_data["Weapon"].get(id)?["type"].as_str() != kind.as_deref() => None,
                    "Planet" if !data.others.has("Planet", id) => None,
                    _ => Some(Some(json!({ "id": id }))),
                }
            }
            Shape::Animation => {
                let (owner, id) = (v?.as_object()?.get("owner")?.as_str()?, v?.as_object()?.get("id")?.as_str()?);
                let has = match owner {
                    "ship" => return Some(Some(data.game_data["Ship"].get(id)?.get("animation").filter(|a| !a.is_null())?.clone())),
                    "weapon" => data.game_data["Weapon"].get(id)?.get("animation").filter(|a| !a.is_null()).is_some(),
                    "planet" | "asteroid" | "asteroidDebris" => data.others.has(owner, id),
                    _ => false,
                };
                has.then(|| Some(json!({ "owner": owner, "id": id })))
            }
        }
    }
}

fn list(s: &Shape, v: &Value, data: &Data) -> Option<Vec<Value>> {
    v.as_array()?.iter().map(|x| Some(s.take(Some(x), data)?.unwrap_or(Value::Null))).collect()
}

type Shapes = OnceLock<BTreeMap<String, Shape>>;
fn read(text: &str) -> BTreeMap<String, Shape> {
    let v: Value = serde_json::from_str(text).expect("a file of shapes");
    v.as_object().expect("components").iter().map(|(k, v)| (k.clone(), Shape::of(v))).collect()
}

fn shapes() -> &'static BTreeMap<String, Shape> {
    static SHAPES: Shapes = OnceLock::new();
    SHAPES.get_or_init(|| read(include_str!("wire_shapes.json")))
}

/// The components that cross in a snapshot alone, by a codec written by hand (snapshot_policies.ts `setWire`). TS takes what
/// comes of them as it is; these are the types that it gives them.
fn by_hand() -> &'static BTreeMap<String, Shape> {
    static SHAPES: Shapes = OnceLock::new();
    SHAPES.get_or_init(|| read(include_str!("snapshot_shapes.json")))
}

/// A component of a snapshot (`WireComponent`: its name, its value, by which codec), as the loaders have it.
pub fn decode_of_snapshot(name: &str, v: Option<&Value>, how: &str, data: &Data) -> Result<Value, String> {
    let own = by_hand().get(name);
    // (Of these two both know the form, and it is the same.)
    let either = matches!(name, "BayFighterComponent" | "ReturnWhenTargetRemoved");
    let shape = own.or_else(|| shapes().get(name)).ok_or_else(|| format!("{name}, a component that no codec knows"))?;
    if how != if own.is_some() || either { "wire" } else { "serializer" } {
        return Err(format!("{name}, sent by the codec {how:?}, which is not its own"));
    }
    let bad = || {
        let said = v.map_or("undefined".into(), Value::to_string);
        format!("{name} {}, which its codec does not take", said.chars().take(120).collect::<String>())
    };
    // (TS would keep this -0 and hash it, till the next step makes the component anew; the engine has a name for each way to fly. No play makes one.)
    if name == "MovementPhysics" && v.is_some_and(|v| v["movementType"].as_f64().is_some_and(|x| x == 0.0 && x.is_sign_negative())) {
        return Err(bad());
    }
    let x = shape.take(v, data).flatten().ok_or_else(bad)?;
    // (A key twice in a Map: no Map writes that.)
    let keys = |x: &Value| x.as_array().map(|l| l.iter().map(|e| e[0].to_string()).collect::<std::collections::BTreeSet<_>>().len() == l.len());
    if matches!(name, "ShipControlState" | "SubCount" | "WeaponsComponent") && keys(&x) != Some(true) {
        return Err(bad());
    }
    Ok(match name {
        "CollisionHitter" => json!({ "hitTypes": x }),
        "CollisionVulnurability" => json!({ "vulnerableTo": x }),
        _ => x,
    })
}

/// `Serializer.decode`. None: TS drops the input. A component that TS has no codec for it leaves out, and so does this.
pub fn decode(v: &Value, data: &Data) -> Option<Entity> {
    let o = v.as_object()?;
    let name = match o.get("name") {
        None => None,
        Some(n) => Some(n.as_str()?.to_string()),
    };
    // (`EntityState`: a Map, of whose keys the last counts.)
    let mut last = BTreeMap::new();
    for e in o.get("components")?.as_array()? {
        let e = e.as_array()?;
        last.insert(e.first()?.as_str()?, e.get(1));
    }
    let mut components = Map::new();
    for (k, x) in last {
        if let Some(s) = shapes().get(k) {
            components.insert(k.to_string(), s.take(x, data)??);
        }
    }
    Some(Entity { name, components })
}
