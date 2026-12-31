//! Broken data never panics the engine: a good bundle (or input log) with one
//! thing in it broken is refused at load with an `Err`, or runs.
//!
//! The good bundles are scenes of the synthetic set (`broken_bundles.json`,
//! written by `ts_harness/broken_fixture.mjs`). Every field of theirs is a
//! place to break, a record's id standing for all its kind; each is broken in
//! every way that fits what is there (`breaks`). `cargo test` takes those most
//! likely to matter (`AIMS`), each in several bundles, and of all the rest a
//! seeded sample that has every field name in it once. The whole set, over any bundles:
//!
//!   NOPANIC_DIR=<dir of <scene>/{bundle,inputs}.json> NOPANIC_CASES=all \
//!     cargo test --release -p sim --test broken -- --nocapture
//!
//! In a scene with pilots, half of the broken bundles run with keys pressed on
//! top (`press`): some data is met only when a pilot does the right thing.
//!
//! How the cases are run, and the variables: `nopanic/mod.rs`. Of this file
//! alone are `NOPANIC_DIR`, `NOPANIC_TICKS` (all that the fixture kept, 300
//! of others; what comes later in a log is only loaded) and `NOPANIC_PER_PATH` (1: in how many bundles a field is
//! broken).

use serde_json::{json, Value};
mod fixture;
mod nopanic;

use fixture::{everything, halves, Good};
use nopanic::{one, serve, try_in, var, var_or, Child, Rng};
use sim::inputs::InputLog;
use std::collections::BTreeMap;

// ---- the good ones

fn good() -> Vec<Good> {
    let Some(dir) = var("NOPANIC_DIR") else { return everything() };
    let read = |p: std::path::PathBuf| std::fs::read_to_string(&p).ok().map(|t| serde_json::from_str(&t).unwrap());
    let mut dirs: Vec<_> = std::fs::read_dir(&dir).unwrap().map(|e| e.unwrap().path()).collect();
    dirs.sort();
    dirs.iter().filter_map(|d| Some(Good {
        name: d.file_name()?.to_str()?.to_string(),
        bundle: read(d.join("bundle.json"))?,
        ts: Value::Null,
        inputs: read(d.join("inputs.json"))?,
    })).collect()
}

/// `g`'s inputs with its pilots pressing one key after another, at random, of
/// all those the scene's stage takes, and changing targets. None: no pilots.
fn press(g: &Good) -> Option<Value> {
    fn peers(v: &Value, out: &mut std::collections::BTreeSet<String>) {
        match v {
            Value::Object(o) => for (k, x) in o {
                if let Some(p) = x["peerId"].as_str().filter(|_| k == "ControlledBy") {
                    out.insert(p.to_string());
                }
                peers(x, out);
            },
            // (As a baseline has it.)
            Value::Array(a) if a.first().is_some_and(|k| k == "ControlledBy") => out.extend(a[1]["peerId"].as_str().map(str::to_string)),
            Value::Array(a) => a.iter().for_each(|x| peers(x, out)),
            _ => {}
        }
    }
    let mut who = Default::default();
    peers(&g.bundle, &mut who);
    if who.is_empty() {
        return None;
    }
    let mut s = sim::scene::load_bundle(&g.bundle.to_string()).unwrap();
    let mut takes = |record: &Value| {
        let log = json!({"scene": "", "ships": [], "frames": [], "records": [record]});
        InputLog::from_json(&log.to_string(), &mut s.data).is_ok_and(|l| l.refused().next().is_none())
    };
    let record = |tick: usize, peer: &str, input: Value| json!({"tick": tick, "peerId": peer, "seq": 1e6, "inputs": [input]});
    let press = |a: &str| json!({"kind": "control", "events": [{"action": a, "state": "start"}, {"action": a, "state": false}]});
    let one = who.first().unwrap().clone();
    let keys: Vec<&str> = sim::systems::player::ACTIONS.into_iter().filter(|a| takes(&record(0, &one, press(a)))).collect();
    let ships: Vec<&str> = g.bundle[if g.bundle["baseline"].is_object() { "baseline" } else { "genesis" }]["entities"].as_array().unwrap().iter().filter_map(|e| e["uuid"].as_str()).collect();
    let mut inputs = g.inputs.clone();
    let ticks = inputs["frames"].as_array()?.len();
    let mut rng = Rng(7);
    let records = inputs.as_object_mut().unwrap().entry("records").or_insert(json!([]));
    for peer in &who {
        for tick in (0..ticks).step_by(3) {
            let input = if ships.is_empty() || rng.below(8) > 0 { press(keys[rng.below(keys.len())]) } else {
                json!({"kind": "setTarget", "target": ships[rng.below(ships.len())]})
            };
            records.as_array_mut()?.push(record(tick + 1, peer, input));
        }
    }
    Some(inputs)
}

// ---- breaking them

#[derive(Clone, Debug)]
enum Step {
    Key(String),
    At(usize),
}

fn at<'a>(v: &'a mut Value, path: &[Step]) -> &'a mut Value {
    path.iter().fold(v, |v, s| match s {
        Step::Key(k) => &mut v[k.as_str()],
        Step::At(i) => &mut v[*i],
    })
}

/// Some places of one kind in one bundle: 40 at most, all as likely to be here.
#[derive(Default)]
struct Some40 {
    paths: Vec<Vec<Step>>,
    seen: usize,
}

/// The kinds of a record's field and of a list's entry.
fn field_kind(kind: &str, k: &str) -> String {
    format!("{kind}.{}", if k.contains(':') { "*" } else { k })
}

fn entry_kind(kind: &str, a: &[Value], i: usize) -> String {
    // A pair or a triple's parts differ, and those of a ship's inputs; a
    // list's entries do not.
    if kind == ".frames[][]" || a.len() <= 3 && a.iter().any(|x| std::mem::discriminant(x) != std::mem::discriminant(&a[0])) {
        format!("{kind}[{i}]")
    } else {
        format!("{kind}[]")
    }
}

/// The components of an entity that a record sends, or a baseline, are pairs of a name and what it is (and by which codec): which, and its kind.
fn a_pair(kind: &str, a: &[Value], i: usize) -> Option<String> {
    let name = a.first()?.as_str().filter(|_| i == 1)?;
    Some(format!("{}.{name}", kind.strip_suffix("[]").filter(|k| [".entity.components", ".baseline.entities[].components", ".baseline.singleton"].iter().any(|x| k.ends_with(x)))?))
}

/// Places of `v` by their kind: list positions and record ids left out.
fn places(v: &Value, path: &mut Vec<Step>, kind: &str, rng: &mut Rng, out: &mut BTreeMap<String, Some40>) {
    if !path.is_empty() {
        if !out.contains_key(kind) {
            out.insert(kind.to_string(), Default::default());
        }
        let here = out.get_mut(kind).unwrap();
        here.seen += 1;
        if here.paths.len() < 40 {
            here.paths.push(path.clone());
        } else {
            let k = rng.below(here.seen);
            if k < 40 {
                here.paths[k] = path.clone();
            }
        }
    }
    // (The pair whole, too: that such a component is not there.)
    if let Some(of) = v.as_array().and_then(|a| a_pair(kind, a, 1)) {
        let of = of.replace(".components.", ".components.sent.").replace(".singleton.", ".singleton.sent.");
        out.entry(of).or_default().paths.push(path.clone());
    }
    match v {
        Value::Object(o) => for (k, x) in o {
            path.push(Step::Key(k.clone()));
            places(x, path, &field_kind(kind, k), rng, out);
            path.pop();
        },
        Value::Array(a) => for (i, x) in a.iter().enumerate() {
            path.push(Step::At(i));
            places(x, path, &a_pair(kind, a, i).unwrap_or_else(|| entry_kind(kind, a, i)), rng, out);
            path.pop();
        },
        _ => {}
    }
}

/// The counts of the data that say how often to do something, how much to make or
/// how big a thing is, by the end of their kind, and the most of each the engine
/// takes (NO_PANIC.md). `at_the_caps` holds them to the engine's own.
const CAPS: [(&str, f64); 17] = [
    (".fragmentCount", 256.0),
    (".yieldQuantity", 1024.0),
    (".AsteroidField.targetCount", 1024.0),
    (".submunitions[].count", 1024.0),
    (".escorts[].min", 1024.0),
    (".escorts[].max", 1024.0),
    (".Outfit.*.weapons.*", 64.0),
    // (Of a ship that comes in. One of the room itself may have been given more.)
    (".entity.components.OutfitsStateComponent[][1].count", 100_000.0),
    (".entity.components.WeaponsStateComponent[][1].count", 100_000.0),
    (".grant.count", 32_767.0),
    (".fixedDeltaMs", 1000.0),
    (".idCounter", 4_294_967_295.0),
    (".GameDate.day", 1_000_000.0),
    (".GameDate.month", 1_000_000.0),
    (".GameDate.year", 1_000_000.0),
    // Of inputs:
    (".dateDelta", 1_000_000.0),
    (".outfitsDelta[][1]", 100_000.0),
];

fn cap_of(kind: &str) -> Option<f64> {
    CAPS.iter().find(|c| kind.ends_with(c.0)).map(|c| c.1)
}

/// What the default run breaks whatever the seed: the kinds whose name `at`
/// says yes to, in each of the ways `how`, in so many bundles.
struct Aim {
    at: fn(&str) -> bool,
    how: &'static [&'static str],
    bundles: usize,
    /// And in so many, every number (or component) of that name (and cap) in the bundle at once: what it
    /// says twice has to agree, so that one alone is mostly refused for that.
    everywhere: usize,
}

fn a_component(kind: &str) -> bool {
    let mut names = kind.rsplit('.');
    let name = names.next().unwrap_or("");
    !name.ends_with(']') && matches!(names.next(), Some("components" | "derived" | "sent"))
}

const AIMS: [Aim; 9] = [
    // A ship, a stellar or a template without one of its components; and all there are,
    // of which some come to what needs it.
    Aim { at: a_component, how: &["missing"], bundles: 3, everywhere: usize::MAX },
    Aim { at: |k| cap_of(k).is_some(), how: &["at its cap", "over its cap", "a billion", "large"], bundles: 3, everywhere: usize::MAX },
    // What a ship of the room may have any number of.
    Aim { at: |k| k.ends_with("StateComponent[][1].count"), how: &["a billion", "large"], bundles: 3, everywhere: usize::MAX },
    // What moves, and by how much: past what a tick can reckon with, and nearly.
    Aim { at: |k| ["position.x", "velocity.y", "speed", "acceleration", "turnRate", "mass", "delta_ms", "shotSpeed", "shotDuration", "reload"]
        .iter().any(|x| k.ends_with(x)),
        how: &["huge", "large", "large and negative", "small", "tiny"], bundles: 1, everywhere: 3 },
    // Frames of a sheet that are not there, and sheets without any.
    Aim { at: |k| k.ends_with(".start") || k.ends_with(".length") || k.contains(".spriteSheets."),
        how: &["1000", "zero", "negative", "empty"], bundles: 2, everywhere: 3 },
    // Indices of an input log.
    Aim { at: |k| k == ".frames[][][4]" || k == ".ships[]" || k.ends_with(".tick") || k.ends_with(".target"),
        how: &["1000", "70000", "negative", "dangling", "2^32"], bundles: 3, everywhere: 0 },
    // What makes a wëap or a gövt another kind of thing.
    Aim { at: |k| ["exclusive", "guidance", "submunitions", "startsDisabled", "prefersHypergates", "doesntUseHypergates", "hulk"]
        .iter().any(|x| k.ends_with(x)), how: &["flipped", "another's", "dangling", "missing", "empty"], bundles: 3, everywhere: 0 },
    Aim { at: |k| k.ends_with(".credits"), how: &["zero", "negative", "large", "large and negative", "NaN", "missing"], bundles: 3, everywhere: 0 },
    // Lists that outgrow a table.
    Aim { at: |k| ["OutfitsStateComponent", "WeaponsStateComponent", "Cargo", "DominatedStellars", "submunitions", "escorts",
        "fragments", "demanders", "pending", "route", "live"].iter().any(|x| k.ends_with(x)),
        how: &["40 more", "400 more"], bundles: 2, everywhere: 0 },
];

/// What can be made of a value: a name and the broken one (None: it goes).
/// `cap`: of its kind.
fn breaks(v: &Value, other: &Value, cap: Option<f64>) -> Vec<(&'static str, Option<Value>)> {
    let mut out = vec![("missing", None), ("null", Some(Value::Null))];
    let mut to = |name, x: Value| if x != *v { out.push((name, Some(x))) };
    match v {
        Value::Null => {
            to("a number", json!(1));
            to("a string", json!("nova:128"));
        }
        Value::Bool(b) => {
            to("flipped", json!(!b));
            to("a number", json!(3));
        }
        Value::Number(n) => {
            let n = n.as_f64().unwrap();
            if let Some(cap) = cap {
                to("at its cap", json!(cap as i64));
                to("over its cap", json!(cap as i64 + 1));
            }
            for (name, x) in [("zero", 0.0), ("negative", -n), ("minus one", -1.0), ("a fraction", n + 0.5), ("one", 1.0),
                ("the least", 5e-324), ("tiny", 1e-300), ("small", 1e-50), ("1000", 1000.0), ("70000", 70000.0), ("a billion", 1e9), ("2^32", 4294967296.0),
                // (Next to the largest `sim::intake` lets through.)
                ("large", 9e15), ("large and negative", -9e15), ("huge", 1e300)] {
                // (Whole ones as whole: `as_u64` reads no 1.0.)
                to(name, if x.fract() == 0.0 && x.abs() < 1e16 { json!(x as i64) } else { json!(x) });
            }
            to("NaN", json!("NaN"));
            to("Infinity", json!("Infinity"));
            to("-Infinity", json!("-Infinity"));
            to("a string", json!("x"));
        }
        Value::String(_) => {
            to("empty", json!(""));
            to("dangling", json!("nova:9999"));
            to("a number", json!(7));
        }
        Value::Array(a) => {
            to("empty", json!([]));
            to("an object", json!({}));
            if let Some(last) = a.last() {
                to("shorter", Value::Array(a[..a.len() - 1].to_vec()));
                to("without its first", Value::Array(a[1..].to_vec()));
                to("reversed", Value::Array(a.iter().rev().cloned().collect()));
                let size = last.to_string().len();
                for (name, n) in [("its last twice", 1), ("40 more", 40), ("400 more", 400)] {
                    if n > 1 && n * size > 4 << 20 {
                        continue;
                    }
                    to(name, Value::Array(a.iter().cloned().chain(std::iter::repeat_n(last.clone(), n)).collect()));
                }
            }
        }
        Value::Object(_) => {
            to("empty", json!({}));
            to("a list", json!([]));
        }
    }
    to("another's", other.clone());
    out
}

fn put(root: &mut Value, path: &[Step], to: &Option<Value>) {
    let (last, up) = path.split_last().unwrap();
    match (to, last) {
        (Some(x), _) => *at(root, path) = x.clone(),
        (None, Step::Key(k)) => { at(root, up).as_object_mut().unwrap().remove(k); }
        (None, Step::At(i)) => { at(root, up).as_array_mut().unwrap().remove(*i); }
    }
}

/// (The broken value is made when its turn comes: together they are gigabytes.)
struct Case {
    good: usize,
    name: String,
    path: Vec<Step>,
    other: Vec<Step>,
    how: &'static str,
    cap: Option<f64>,
    everywhere: bool,
    /// `press`: with the keys pressed.
    pressed: bool,
}

/// Every number `key` of `v` with the same cap, or none, `v` being of `kind`. `to` None: every
/// component `key` goes.
fn put_everywhere(v: &mut Value, kind: &str, key: &str, cap: Option<f64>, to: &Option<Value>) {
    if let (Value::Object(o), None, true) = (&mut *v, to, a_component(&field_kind(kind, key))) {
        o.remove(key);
    }
    match v {
        Value::Object(o) => for (k, x) in o {
            let of = field_kind(kind, k);
            if let Some(to) = to.as_ref().filter(|_| k == key && x.is_number() && cap_of(&of) == cap) {
                *x = to.clone();
            }
            put_everywhere(x, &of, key, cap, to);
        },
        Value::Array(a) => for i in 0..a.len() {
            let of = a_pair(kind, a, i).unwrap_or_else(|| entry_kind(kind, a, i));
            put_everywhere(&mut a[i], &of, key, cap, to);
        },
        _ => {}
    }
}

/// The oütfs of `v` change nothing about a ship: its physics are its hull's,
/// however many are aboard. (Or the bundle's own do not add up, and no tick
/// ever sees the many.)
fn weightless(v: &mut Value) {
    match v {
        Value::Object(o) => {
            if let Some(all) = o.get_mut("gameData").and_then(|d| d["Outfit"].as_object_mut()) {
                all.values_mut().for_each(|x| x["physics"] = json!({}));
            }
            if let Some(hull) = o.get("ShipData").map(|d| d["physics"].clone()).filter(|_| o.contains_key("ShipPhysicsComponent")) {
                o.insert("ShipPhysicsComponent".into(), hull);
            }
            o.values_mut().for_each(weightless);
        }
        Value::Array(a) => a.iter_mut().for_each(weightless),
        _ => {}
    }
}

fn get<'a>(v: &'a Value, path: &[Step]) -> &'a Value {
    path.iter().fold(v, |v, s| match s {
        Step::Key(k) => &v[k.as_str()],
        Step::At(i) => &v[*i],
    })
}

impl Case {
    fn broken(&self, whole: &Value) -> Value {
        let to = breaks(get(whole, &self.path), get(whole, &self.other), self.cap).into_iter().find(|b| b.0 == self.how).unwrap().1;
        let mut v = whole.clone();
        match (&to, self.path.last()) {
            (_, Some(Step::Key(k))) if self.everywhere => {
                put_everywhere(&mut v, "", k, self.cap, &to);
                if self.cap == cap_of(".OutfitsStateComponent[][1].count") {
                    weightless(&mut v);
                }
            }
            _ => put(&mut v, &self.path, &to),
        }
        v
    }
}

/// The places of a kind, by the bundles that have it.
type Kinds = BTreeMap<String, Vec<(usize, Vec<Vec<Step>>)>>;

/// What `AIMS` names, and of every break of every kind of place, in the
/// `NOPANIC_PER_PATH` bundles drawn for it, a sample of `NOPANIC_CASES`, or `all`.
fn cases(good: &[Good], of: fn(&Good) -> &Value, press: bool) -> Vec<Case> {
    let mut rng = Rng(var_or("NOPANIC_SEED", 1) as u64);
    let mut kinds = Kinds::new();
    for (g, x) in good.iter().enumerate() {
        let mut here = BTreeMap::new();
        places(of(x), &mut Vec::new(), "", &mut rng, &mut here);
        for (kind, some) in here {
            kinds.entry(kind).or_default().push((g, some.paths));
        }
    }
    let all = var("NOPANIC_CASES").as_deref() == Some("all");
    // The breaks of a kind (those `how` says yes to), in so many bundles.
    let of_kind = |rng: &mut Rng, kind: &str, bundles: usize, how: &dyn Fn(&str) -> bool, everywhere: bool| {
        let mut out = Vec::new();
        let mut here: Vec<_> = kinds[kind].iter().collect();
        for _ in 0..bundles.min(here.len()) {
            let (g, paths) = here.swap_remove(rng.below(here.len()));
            let path = &paths[rng.below(paths.len())];
            let other = &paths[rng.below(paths.len())];
            let whole = of(&good[*g]);
            for (how, _) in breaks(get(whole, path), get(whole, other), cap_of(kind)).into_iter().filter(|b| how(b.0)) {
                let pressed = rng.below(2) == 0 && press;
                // (The ids then begin again, among those the bundle has, as in no room: `a_room_that_runs_out_of_ids`.)
                if how == "at its cap" && kind.ends_with(".idCounter") {
                    continue;
                }
                out.push(Case { good: *g, name: format!("{}: {} {}{}{}", good[*g].name, kind, how,
                    if everywhere { ", everywhere" } else { "" }, if pressed { ", keys pressed" } else { "" }),
                    path: path.clone(), other: other.clone(), how, cap: cap_of(kind), everywhere, pressed });
            }
        }
        out
    };
    let mut out = Vec::new();
    for aim in &AIMS {
        let mut done = std::collections::BTreeSet::new();
        for kind in kinds.keys().filter(|k| (aim.at)(k)) {
            let how = |how: &str| aim.how.contains(&how);
            out.extend(of_kind(&mut rng, kind, aim.bundles, &how, false));
            // (Once per bundle and name: it is all the same which one stood for them.)
            let name = kind.rsplit('.').next().unwrap();
            if !name.ends_with([']', '*']) {
                let all = of_kind(&mut rng, kind, aim.everywhere, &how, true);
                out.extend(all.into_iter().filter(|c| done.insert((c.good, cap_of(kind).map(f64::to_bits), name.to_string(), c.how))));
            }
        }
    }
    let mut rest: Vec<(String, Vec<Case>)> = kinds.keys()
        .map(|k| (k.clone(), of_kind(&mut rng, k, var_or("NOPANIC_PER_PATH", 1), &|_| true, false))).collect();
    if !all {
        // By turns of one per field name (its last two), so that none is left out for
        // another one's hundredth copy.
        let mut names: BTreeMap<String, Vec<Case>> = BTreeMap::new();
        for (kind, cases) in rest.drain(..) {
            let tail = kind.rmatch_indices('.').nth(1).map_or(kind.as_str(), |(i, _)| &kind[i..]);
            names.entry(tail.to_string()).or_default().extend(cases);
        }
        let mut left = var_or("NOPANIC_CASES", if press { 1400 } else { 1000 });
        while left > 0 && !names.is_empty() {
            names.retain(|_, cases| {
                if left > 0 {
                    out.push(cases.swap_remove(rng.below(cases.len())));
                    left -= 1;
                }
                !cases.is_empty()
            });
        }
    }
    out.extend(rest.into_iter().flat_map(|r| r.1));
    if let Some(only) = var("NOPANIC_ONLY") {
        out.retain(|c| c.name.contains(&only));
    }
    // (In no order, so that the slow ones do not come together.)
    for i in 0..out.len() {
        let j = i + rng.below(out.len() - i);
        out.swap(i, j);
    }
    out
}

// ---- running them

/// The child process of the other tests (`nopanic::serve`).
#[test]
#[ignore = "the child process of the others"]
fn child() {
    let ticks = var_or("NOPANIC_TICKS", if var("NOPANIC_DIR").is_some() { 300 } else { usize::MAX });
    serve(move |bundle, inputs| run(bundle, inputs, ticks));
}

/// The tables and the room of `b` apart are the room that it is as a whole, with all its numbers, or are refused for the same reason.
fn as_in_two_texts(b: &Value, whole: &Result<sim::scene::Scene, String>) {
    let (tables, room) = halves(b, "x");
    let game = sim::scene::load_tables(&tables.to_string());
    if let (Err(whole), Err(apart)) = (whole, &game) {
        // (A field broken everywhere may be so in both halves. The whole bundle then has the room's faults as well, and names one number of
        // the two that are no entity's.)
        let numbers = |e: &str| e.contains("no number the simulation can work with");
        assert!(apart.lines().all(|l| whole.lines().any(|w| w == l)) || numbers(whole) && numbers(apart),
            "the tables are refused for another reason than the bundle: {apart}\n{whole}");
        return;
    }
    let apart = game.and_then(|t| sim::scene::load_room(&room.to_string(), &t));
    match (whole, apart) {
        (Ok(whole), Ok(apart)) => {
            assert!(whole.data.for_good_text() == apart.data.for_good_text(), "apart: other data");
            assert_eq!(sim::state::first_difference(&sim::state::text(&whole.world), &sim::state::text(&apart.world)), None, "apart: another room");
        }
        // (Each names the text that it was given, and that is all the difference.)
        (Err(whole), Err(apart)) => assert_eq!(sim::scene::of_the_room(whole), apart, "the room is refused for another reason than the bundle"),
        (whole, apart) => panic!("whole: {:?}, apart: {:?}", whole.as_ref().err(), apart.err()),
    }
}

/// Loads and runs as a room does: inputs, steps, snapshots, digests, a restore.
fn run(bundle: &str, inputs: &str, ticks: usize) -> Result<(), String> {
    let whole = sim::scene::load_bundle(bundle);
    if let Ok(b @ Value::Object(_)) = serde_json::from_str(bundle) {
        as_in_two_texts(&b, &whole);
    }
    let mut s = whole?;
    let log = InputLog::from_json(inputs, &mut s.data)?;
    let n = ticks.min(log.frames.len());
    let mut snap = s.world.snapshot();
    let mut before = s.world.snapshot();
    s.world.outbox.on = true;
    // False: the tick is void, and nothing happened.
    let mut step = |w: &mut sim::world::World, d: &sim::data::Data, t: usize| {
        w.snapshot_into(&mut before);
        w.outbox.out.clear();
        // Now and then it is void whatever it does.
        let planted = t % 16 == 3;
        let at = (planted || t < 2).then(|| sim::digest::digest(w, d));
        for void in [true, false] {
            if void && !planted {
                continue;
            }
            // (What the room cannot take of a tick it goes on without.)
            let mut kept = sim::systems::player::turned_away::Kept::of(w);
            let done = log.check(t).and_then(|_| Ok(log.apply_checked(w, d, t, &mut kept).unwrap_or_else(|why| panic!("{why}"))));
            match done {
                Err(why) => {
                    assert!(!why.is_empty(), "refused without a word");
                    assert!(at.is_none_or(|x| x == sim::digest::digest(w, d)), "a refused input left its traces");
                }
                Ok(dropped) if !dropped.is_empty() => {
                    assert!(dropped.iter().all(|x| !x.why.is_empty()), "dropped without a word");
                    // (But that the room remembers whom it turned away: `Kept`.)
                    let known = std::mem::take(&mut w.turned_away);
                    let state = sim::state::hash(w);
                    w.restore_from(&before);
                    let again = log.without(&dropped).apply(w, d, t).expect("as before");
                    assert!(again.iter().all(|x| x.kind == "missionShip"), "dropped only without the others: {again:?}");
                    w.turned_away.clear();
                    assert_eq!(state, sim::state::hash(w), "a dropped input left its traces");
                    w.turned_away = known;
                }
                Ok(_) => {}
            }
            if void {
                w.fault = Some("planted".into());
            }
            let Err(what) = sim::try_step(w, d, &before) else { return !void };
            // (Which TS throws as well, tick after tick. The rest load should have seen.)
            // (And more shots at once than any room could play: several inputs could have given that many guns.)
            assert!(what == "Divide by zero" || what.contains("shots at one pull of a trigger") || void, "a void tick: {what}");
            let now = sim::digest::digest(w, d);
            assert!(w.outbox.out.is_empty() && at.is_none_or(|x| x == now), "a void tick left its traces");
            w.restore_from(&before);
            assert_eq!(now, sim::digest::digest(w, d), "a void tick left its traces");
        }
        false
    };
    for t in 0..n {
        if !step(&mut s.world, &s.data, t) {
            break;
        }
        if t % 60 == 0 {
            std::hint::black_box((sim::digest::digest(&s.world, &s.data), sim::trace::trace_line(&s.world, &s.data, t as u64)));
            sim::snapshot::verify_roundtrip(&s.world).unwrap_or_else(|e| panic!("roundtrip: {e}"));
        }
        if t == n / 2 {
            s.world.snapshot_into(&mut snap);
        }
    }
    s.world.restore_from(&snap);
    for t in n / 2 + 1..(n / 2 + 31).min(n) {
        step(&mut s.world, &s.data, t);
    }
    Ok(())
}

fn check(good: Vec<Good>, cases: Vec<Case>, in_bundle: bool) {
    let texts: Vec<(String, String)> = good.iter().map(|g| (g.bundle.to_string(), g.inputs.to_string())).collect();
    let pressed: Vec<Option<String>> = good.iter().map(|g| press(g).filter(|_| in_bundle).map(|i| i.to_string())).collect();
    let names = cases.iter().map(|c| c.name.clone()).collect();
    // (Most of what is wrong with an input drops that input alone, as in TS: one log in thirty or so is refused.)
    nopanic::check(if in_bundle { "bundle" } else { "input" }, names, if in_bundle { 20 } else { 60 }, |k| {
        let c = &cases[k];
        let whole = if in_bundle { &good[c.good].bundle } else { &good[c.good].inputs };
        let v = c.broken(whole);
        let (bundle, inputs) = texts[c.good].clone();
        let inputs = pressed[c.good].clone().filter(|_| c.pressed).unwrap_or(inputs);
        if in_bundle { (v.to_string(), inputs) } else { (bundle, v.to_string()) }
    });
}

#[test]
fn the_harness_survives_what_it_looks_for() {
    nopanic::survives();
}

#[test]
fn the_good_ones_run() {
    let _one = one();
    let mut child = Child::new();
    for g in good() {
        assert_eq!(try_in(&mut child, &g.bundle.to_string(), &g.inputs.to_string(), 60), "ran", "{}", g.name);
        if let Some(inputs) = press(&g) {
            assert_eq!(try_in(&mut child, &g.bundle.to_string(), &inputs.to_string(), 60), "ran", "{}, keys pressed", g.name);
        }
    }
}

/// `CAPS` are the engine's: over each of them a good bundle or log that has such a
/// number is refused for it, and at it is not. (Not every bundle: some stages
/// do not read it.)
#[test]
fn at_the_caps() {
    let good = good();
    for (end, cap) in CAPS {
        let (mut at, mut over) = (0, 0);
        for g in &good {
            for in_bundle in [true, false] {
                let whole = if in_bundle { &g.bundle } else { &g.inputs };
                let mut here = BTreeMap::new();
                places(whole, &mut Vec::new(), "", &mut Rng(1), &mut here);
                let paths = here.iter().filter(|(k, _)| k.ends_with(end)).flat_map(|(_, p)| &p.paths);
                let Some(path) = paths.into_iter().find(|p| get(whole, p).is_number()) else { continue };
                let load = |n: f64| {
                    let mut v = whole.clone();
                    put(&mut v, path, &Some(json!(n as i64)));
                    if in_bundle {
                        return sim::scene::load_bundle(&v.to_string()).map(|_| ());
                    }
                    let mut s = sim::scene::load_bundle(&g.bundle.to_string()).unwrap();
                    let log = InputLog::from_json(&v.to_string(), &mut s.data)?;
                    // (An input, or the ship it brings.)
                    let first = log.refused().chain(log.arrivals().filter_map(|a| a.refused.as_deref())).next();
                    first.map_or(Ok(()), |e| Err(e.to_string()))
                };
                if let Err(e) = load(cap + 1.0) {
                    over += 1;
                    // (What it comes to with the rest of the data may be too much.)
                    let words = |e: &str| e.replace(|c: char| c.is_ascii_digit(), "");
                    at += load(cap).err().is_none_or(|x| words(&x) != words(&e)) as usize;
                }
            }
            if at > 0 && over > 0 {
                break;
            }
        }
        assert!(at > 0 && over > 0, "{end}: {cap} is taken in {at} bundles or logs, one more is refused for it in {over}");
    }
}

#[test]
fn a_broken_bundle_is_refused_or_runs() {
    let _one = one();
    let good = good();
    let cases = cases(&good, |g| &g.bundle, true);
    check(good, cases, true);
}

#[test]
fn a_broken_input_is_refused_or_runs() {
    let _one = one();
    let good = good();
    let cases = cases(&good, |g| &g.inputs, false);
    check(good, cases, false);
}
