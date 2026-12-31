//! What of a bundle the engine lets pass without reading it (sim::known): every value of every component of every
//! kind of ship, and of the world's own entities, is changed, one at a time. Then the bundle or the input that brings the
//! ship is refused, or the room holds something else; or it is on the list below, which says why that is no loss.

use serde_json::{json, Value};
use sim::known::{Of, PASSES, STEPPED};
use sim::scene::load_bundle;
use sim::systems::player::arrival::{Arrival, By};
use std::collections::BTreeMap;

mod fixture;

/// `v` with the leaf at `path` changed.
fn at<'a>(v: &'a mut Value, path: &[String]) -> &'a mut Value {
    path.iter().fold(v, |v, k| match v {
        Value::Array(a) => &mut a[k.parse::<usize>().unwrap()],
        v => &mut v[k.as_str()],
    })
}
/// Every value in `v`, as (path, its kind, what to make of it): each object also gets a field nobody knows.
fn values(v: &Value, path: &mut Vec<String>, kind: &str, out: &mut Vec<(Vec<String>, String, Value)>) {
    let mut change = |kind: String, v: Value| out.push((path.clone(), kind, v));
    match v {
        Value::Object(o) => {
            let mut more = v.clone();
            more["noSuchField"] = json!(1);
            change(format!("{kind}.*"), more);
            for (k, x) in o {
                path.push(k.clone());
                let id = k.contains(':') || k.bytes().all(|b| b.is_ascii_digit());
                values(x, path, &if id { format!("{kind}.<id>") } else { format!("{kind}.{k}") }, out);
                path.pop();
            }
        }
        Value::Array(a) => for (i, x) in a.iter().enumerate() {
            path.push(i.to_string());
            values(x, path, &format!("{kind}[]"), out);
            path.pop();
        },
        Value::Number(n) => change(kind.to_string(), json!(n.as_f64().unwrap() + 1.0)),
        Value::Bool(b) => change(kind.to_string(), json!(!b)),
        // (Of these it is read whether there is anything to do: what, is the client's.)
        Value::String(s) if ["onDominate", "onRelease"].iter().any(|k| kind.ends_with(k)) => change(kind.to_string(), json!(if s.trim().is_empty() { "b1" } else { " " })),
        Value::String(s) => change(kind.to_string(), json!(if s == "npc" { "ann" } else { "npc" })),
        Value::Null => change(kind.to_string(), json!(1)),
    }
}

/// All that the room holds and the data it reads that of the ships and the world's entities is taken from, whom it does not
/// let in and why; Err: refused, or a ship is not what TypeScript makes of it (`b`'s `tsShips`, no part of a bundle).
fn held(b: &Value) -> Result<String, String> {
    let mut b = b.clone();
    let ts = b.as_object_mut().unwrap().remove("tsShips").unwrap();
    let mut s = load_bundle(&b.to_string())?;
    let r = sim::derive_check::check(&ts, &mut s.data)?;
    if let Some(why) = r.differences.into_iter().next() {
        return Err(why);
    }
    // (As their records would bring them.)
    let mut arrivals = Vec::new();
    for (list, by) in [("added", By::AddEntity), ("missionShips", By::Mission)] {
        for v in ts[list].as_array().into_iter().flatten() {
            sim::intake::check(&v["entity"])?;
            let a = Arrival::read(v["uuid"].as_str().unwrap(), &v["entity"], by, &mut s.data);
            let ship = a.ship.as_ref().map(|w| (sim::state::hash(w), sim::digest::digest(w, &s.data)));
            arrivals.push((ship, a.refused, a.says, a.clock));
        }
    }
    let hash = |w: &sim::world::World| (sim::state::hash(w), sim::digest::digest(w, &s.data));
    // (Without where the harness made it: `spawn::insert_template` puts each where it is to be.)
    let templates: Vec<_> = s.data.travel.spawn.iter().flat_map(|d| &d.templates).map(|t| {
        let c = sim::components::Components { movement: None, ..t.derived };
        format!("{c:?} {:?} {:?} {:?}", sim::groups::Whole(&t.derived_parts, &t.spill), t.status, t.ship_speed)
    }).collect();
    Ok(format!("{:?} {arrivals:?} {templates:?} {:?} {:?} {:?} {:?}", hash(&s.world), r.refused, s.data.travel.planets, s.data.player.stellars, s.data.ai2.stellars))
}

fn whole(g: &fixture::Good) -> Value {
    let mut b = g.bundle.clone();
    b["tsShips"] = g.ts.clone();
    b
}

/// TypeScript and the engine have the same set of ships that can come by themselves: one too many on either side is an error of `nova_sim derive`.
#[test]
fn the_same_ships_can_come() {
    let b = whole(&fixture::good("bombs_spawned"));
    held(&b).unwrap();
    let ts = |b: &Value| b["tsShips"]["spawnTemplates"].as_object().unwrap().clone();
    for key in ts(&b).keys() {
        let mut less = b.clone();
        less["tsShips"]["spawnTemplates"].as_object_mut().unwrap().remove(key);
        let e = held(&less).unwrap_err();
        assert!(e.contains("TypeScript's ships have none for"), "without {key}: {e}");
    }
    let (_, it) = ts(&b).into_iter().next().unwrap();
    let (mut more, stranger) = (b.clone(), "nova:128|nova:130|4");
    assert!(!ts(&b).contains_key(stranger));
    more["tsShips"]["spawnTemplates"][stranger] = it;
    let e = held(&more).unwrap_err();
    assert!(e.contains("the room has none for") && e.contains(stranger), "{e}");
    // (One that the harness asked for beyond the room's is only compared.)
    more["tsShips"]["beyond"] = json!([stranger]);
    let e = held(&more).unwrap_err();
    assert!(!e.contains("has none for"), "{e}");
}

/// What no scene of the fixture has: (scene, whose, component, its value; null: without it).
fn extra() -> Vec<(&'static str, &'static str, &'static str, Value)> {
    vec![("grant_bay", "/statics/1/components", "AnimationComponent", Value::Null),
        ("bombs_spawned", "/tsShips/spawnTemplates/nova:128|nova:129|0/provided", "CloakActiveComponent", json!({ "active": true })),
        ("bombs_spawned", "/tsShips/spawnTemplates/nova:128|nova:129|0/provided", "JumpSequence",
            // (What such a ship begins, at rest in the middle and with its nose at 0: `nova_sim derive` holds it against the engine's own.)
            json!({ "vanish": true, "to": "", "stage": "aligning", "direction": 0, "brake": 30 }))]
}

#[test]
fn every_value_is_read_or_refused() {
    // (Those with pilots first: most of what a spöb's data says is read for them alone.)
    let mut all: Vec<(String, Value)> = fixture::fixture().iter().map(|g| (g.name.clone(), whole(g))).collect();
    for (scene, of, name, v) in extra() {
        let mut b = whole(&fixture::good(scene));
        let comps = b.pointer_mut(of).unwrap().as_object_mut().unwrap();
        let _ = if v.is_null() { comps.remove(name) } else { comps.insert(name.into(), v) };
        all.insert(0, (format!("{scene} with another {name}"), b));
    }
    all.sort_by_key(|(_, b)| b["systems"].is_null());
    let good: Vec<String> = all.iter().map(|(name, b)| held(b).unwrap_or_else(|e| panic!("{name}: {e}"))).collect();
    // Of each kind the first three, each of another scene if there are so many.
    let mut cases: BTreeMap<String, Vec<(usize, Vec<String>, Value)>> = BTreeMap::new();
    let mut left_out = 0;
    for (of, (_, bundle)) in all.iter().enumerate() {
        let mut here = Vec::new();
        let mut s = load_bundle(&bundle.to_string()).unwrap();
        for (list, inner, kind) in [("genesis/entities", "components", "ship"), ("tsShips/added", "derived", "entrant"), ("tsShips/added", "provided", "entrant, stepped"), ("tsShips/missionShips", "components", "mission ship"),
            ("tsShips/added", "entity", "entrant, sent"), ("tsShips/missionShips", "entity", "mission ship, sent"),
            ("statics", "components", "static"), ("tsShips/spawnTemplates", "derived", "spawn template"), ("tsShips/spawnTemplates", "provided", "spawn template, stepped"),
            ("tsShips/fighterTemplates", "derived", "fighter template"), ("tsShips/fighterTemplates", "provided", "fighter template, stepped")] {
            let Some(rows) = bundle.pointer(&format!("/{list}")) else { continue };
            let keys: Vec<String> = match rows {
                Value::Array(a) => (0..a.len()).map(|k| k.to_string()).collect(),
                rows => rows.as_object().into_iter().flat_map(|o| o.keys().cloned()).collect(),
            };
            for k in keys {
                let mut path: Vec<String> = list.split('/').map(str::to_string).chain([k, inner.to_string()]).collect();
                let v = path.iter().fold(bundle, |v, k| match v { Value::Array(a) => &a[k.parse::<usize>().unwrap()], v => &v[k.as_str()] });
                // (An entrant that TS cannot decode.)
                if v.is_null() {
                    continue;
                }
                // (One who is not let in is as good as any other whom the same is wrong with. And a template of a ship that no
                // spawner of the room has, which is here for the check of its derivation alone.)
                let row = path[..path.len() - 1].iter().fold(bundle, |v, k| match v { Value::Array(a) => &a[k.parse::<usize>().unwrap()], v => &v[k.as_str()] });
                let by = if list == "tsShips/added" { By::AddEntity } else { By::Mission };
                if row["entity"].is_object() && Arrival::read("he", &row["entity"], by, &mut s.data).refused.is_some() {
                    continue;
                }
                if list == "tsShips/spawnTemplates" && {
                    let mut b = bundle.clone();
                    b["tsShips"]["spawnTemplates"].as_object_mut().unwrap().remove(&path[2]);
                    held(&b).is_ok()
                } {
                    continue;
                }
                // (As a record has them: pairs of a name and what it is.)
                if inner == "entity" {
                    for (n, c) in v["components"].as_array().into_iter().flatten().enumerate() {
                        let mut path: Vec<String> = path.iter().cloned().chain(["components".into(), n.to_string(), "1".into()]).collect();
                        let mut all = Vec::new();
                        values(&c[1], &mut path, &format!("{kind}.{}", c[0].as_str().unwrap()), &mut all);
                        // (What TS's codec leaves out nobody can read: `nova_sim wire` holds which that is against TS.)
                        let read = |v: &Value| sim::wire::decode(v, &s.data).map(|e| Value::from(e.components).to_string());
                        let good = read(v);
                        all.retain(|(path, _, to)| {
                            let mut e = v.clone();
                            *at(&mut e, &path[3..]) = to.clone();
                            let same = read(&e) == good;
                            left_out += same as usize;
                            !same
                        });
                        here.extend(all);
                    }
                    continue;
                }
                let kind = if !v["ControlledBy"].is_null() && list != "tsShips/added" { "pilot" } else { kind };
                values(v, &mut path, kind, &mut here);
            }
        }
        let mut mine: BTreeMap<String, usize> = BTreeMap::new();
        for (path, kind, v) in here {
            let (n, list) = (mine.entry(kind.clone()).or_default(), cases.entry(kind).or_default());
            if *n < 1 && list.len() < 3 {
                *n += 1;
                list.push((of, path, v));
            }
        }
    }
    let work: Vec<_> = cases.iter().flat_map(|(kind, l)| l.iter().map(move |c| (kind, c))).collect();
    let next = std::sync::atomic::AtomicUsize::new(0);
    let lost = std::sync::Mutex::new(BTreeMap::<&str, Vec<String>>::new());
    std::thread::scope(|s| for _ in 0..6 {
        s.spawn(|| while let Some((kind, (of, path, v))) = work.get(next.fetch_add(1, std::sync::atomic::Ordering::Relaxed)) {
            let mut b = all[*of].1.clone();
            *at(&mut b, path) = v.clone();
            if held(&b).is_ok_and(|h| h == good[*of]) {
                lost.lock().unwrap().entry(kind).or_default().push(format!("{}: {}", all[*of].0, path.join("/")));
            }
        });
    });
    let lost = lost.into_inner().unwrap();
    let stat = |k: &str| sim::known::STATS.iter().fold(k.to_string(), |k, s| k.replacen(&format!(".{s}."), ".Stat.", 1));
    let within = |k: &str, of: &str| k.strip_prefix(of).is_some_and(|r| r.is_empty() || r.starts_with(['.', '[']));
    let mut met = std::collections::BTreeSet::new();
    let mut bad = 0;
    for (k, at) in &lost {
        let (whose, what) = stat(k).split_once('.').map(|(a, b)| (a.to_string(), b.to_string())).unwrap();
        // (Whose first step it is says why: nothing of that comes into a room. An entrant comes in its own scene, whose digest has
        // all of it; of the templates' ships `STEPPED` is all that nobody compares here.)
        if whose == "entrant, stepped" {
            continue;
        }
        // (A room takes this one off as she comes in, and reads `leftAt` alone, as TS does: communication/rollback_protocol.ts.)
        if *k == "entrant, sent.CarriedClock.*" {
            continue;
        }
        let of = match whose.as_str() { "static" => Of::World, "pilot" | "entrant" => Of::Pilots, "spawn template" => Of::SpawnTemplate, _ => Of::Others };
        if let Some(p) = PASSES.iter().position(|p| (p.0 == of || p.0 == Of::All) && within(&what, p.1)) {
            met.insert(("PASSES", p));
        } else if let Some(p) = STEPPED.iter().position(|p| whose.ends_with(", stepped") && within(&what, p.0)) {
            met.insert(("STEPPED", p));
        } else {
            bad += 1;
            println!("LOST {k}  ({} of {}) {}", at.len(), cases[*k].len(), at[0]);
        }
    }
    // (An exception that nothing needs is one that hides the next loss.)
    for (list, n) in [("PASSES", PASSES.len()), ("STEPPED", STEPPED.len())] {
        for k in (0..n).filter(|k| !met.contains(&(list, *k))) {
            bad += 1;
            println!("NOT NEEDED {}", if list == "PASSES" { PASSES[k].1 } else { STEPPED[k].0 });
        }
    }
    println!("{} kinds of values, {} of them excepted; {left_out} values that a record may send and TS leaves out", cases.len(), lost.len());
    assert_eq!(bad, 0);
}
