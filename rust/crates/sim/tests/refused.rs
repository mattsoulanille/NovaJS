//! What the engine refuses while a room runs changes nothing: an input it does
//! not support is dropped by `InputLog::apply`, and reported; a tick it cannot do is an
//! `Err` of `sim::try_step`, a log that is none of `InputLog::from_json`. The room goes on, forth
//! and back, as one that never saw it.

use serde_json::{json, Value};
use sim::data::Data;
use sim::digest::digest;
use sim::inputs::InputLog;
use sim::scene::load_bundle;
use sim::world::World;

mod fixture;
use fixture::{comp, ship, ships};

fn log(records: Value, ticks: usize) -> String {
    json!({"ships": [], "frames": vec![json!([]); ticks], "records": records}).to_string()
}

fn run(w: &mut World, data: &Data, log: &InputLog, ticks: std::ops::Range<usize>) -> Vec<u32> {
    ticks.map(|t| {
        let before = w.snapshot();
        log.apply(w, data, t).unwrap();
        sim::try_step(w, data, &before).unwrap();
        digest(w, data)
    }).collect()
}

/// Whom of the ships that a log brings the engine does not let in, and why.
fn refusals(log: &InputLog) -> Vec<(sim::world::Uuid, String)> {
    log.arrivals().filter_map(|a| Some((a.uuid, a.refused.clone()?))).collect()
}
fn brought(bundle: &Value, inputs: &Value) -> Vec<(sim::world::Uuid, String)> {
    let mut s = load_bundle(&bundle.to_string()).unwrap();
    refusals(&InputLog::from_json(&inputs.to_string(), &mut s.data).unwrap())
}

/// A component with a codec that only a stellar has: no ship may bring one, whoever it is.
#[test]
fn no_ship_is_a_stellar() {
    let g = fixture::good("drop_fleet");
    let named = |inputs: &Value| {
        let mut s = load_bundle(&g.bundle.to_string()).unwrap();
        let log = InputLog::from_json(&inputs.to_string(), &mut s.data).unwrap();
        refusals(&log).into_iter().map(|(u, why)| (s.data.format_uuid(u), why)).collect::<Vec<_>>()
    };
    let already: Vec<_> = named(&g.inputs).into_iter().map(|r| r.0).collect();
    let mut asked = 0;
    for uuid in ships(&mut g.inputs.clone()).into_iter().map(|s| s.0).filter(|u| !already.contains(u)) {
        let mut inputs = g.inputs.clone();
        *comp(ship(&mut inputs, &uuid), "PlanetData") = json!({"id": "nova:128"});
        assert!(named(&inputs).iter().any(|(u, why)| *u == uuid && why.contains(" has PlanetData")), "{uuid}: {:?}", named(&inputs));
        asked += 1;
    }
    assert!(asked > 2, "{asked}");
}

/// What TypeScript takes and no client can send: DESIGN_DERIVE.md section 6.6 says of each from which code that follows. The
/// ship is dropped, by a reason that names it, and never flies without it.
#[test]
fn what_no_client_sends() {
    let g = fixture::good("drop_fleet");
    let escort = "zoes";
    let of = |change: &dyn Fn(&mut Value)| {
        let (mut inputs, mut s) = (g.inputs.clone(), load_bundle(&g.bundle.to_string()).unwrap());
        change(ship(&mut inputs, escort));
        let log = InputLog::from_json(&inputs.to_string(), &mut s.data).unwrap();
        let a = log.arrivals().find(|a| s.data.format_uuid(a.uuid) == escort);
        a.map_or("undecoded".into(), |a| a.refused.clone().unwrap_or_default())
    };
    assert_eq!(of(&|_| {}), "");
    let owner = ship(&mut g.inputs.clone(), escort)["components"].as_array().unwrap().iter().find(|c| c[0] == "MultiplayerData").unwrap()[1]["owner"].clone();
    let set = |name: &'static str, v: Value| move |e: &mut Value| *comp(e, name) = v.clone();
    for (says, change) in [
        ("has ShipData that is not its shïp's", &set("ShipData", json!({"id": "nova:130"})) as &dyn Fn(&mut Value)),
        ("player zoes has DeathAIComponent", &set("ControlledBy", json!({"peerId": owner}))),
        ("ContrabandScanned", &set("ContrabandScanned", json!({"at": 5}))),
        ("TumbleAnimation", &set("TumbleAnimation", json!({"frameRate": 5, "phase": 0}))),
    ] {
        let why = of(change);
        assert!(why.contains(says), "{says}: {why:?}");
    }
    // (But which wëaps it has, and how many of each, is as it was sent: an oütf that is its own rounds is gone with the last shot, and its wëap is not.)
    assert_eq!(of(&|e| { *comp(e, "WeaponsStateComponent") = json!([]); fixture::without(e, "OutfitsStateComponent") }), "");
}

/// What a save names and the data lack (the plug-in is gone, or has changed): the ship flies with it, as TS has it (`ts_harness/missing_ids.mjs`
/// asks all that a client sends). Two things are refused still, and an escort's oütf by words that the player can use.
#[test]
fn what_the_data_lack() {
    let g = fixture::good("drop_fleet");
    let why = |name: &str, v: Value| {
        let (mut inputs, mut s) = (g.inputs.clone(), load_bundle(&g.bundle.to_string()).unwrap());
        let e = ship(&mut inputs, "zoes");
        *comp(e, name) = v;
        // (A fighter has both.)
        if name == "BayFighterComponent" { *comp(e, "ReturnWhenTargetRemoved") = Value::Null; }
        let log = InputLog::from_json(&inputs.to_string(), &mut s.data).unwrap();
        let a = log.arrivals().find(|a| s.data.format_uuid(a.uuid) == "zoes").expect("decoded");
        a.refused.clone().unwrap_or_default()
    };
    let old = comp(ship(&mut g.inputs.clone(), "zoes"), "PlayerEscort").clone();
    let with = |k: &str, v: Value| { let mut m = old.clone(); m[k] = v; m };
    let slot = |id: &str, reach: f64| json!([[id, {"count": 1, "firing": false, "fireGroup": "primary", "reach": reach}]]);
    for (name, v) in [
        ("WeaponsStateComponent", slot("gone:1", 7.0)), ("WeaponsStateComponent", slot("nova:128", 7.0)),
        ("PlayerEscort", with("ammoStock", json!([["gone:1", 3]]))), ("PlayerEscort", with("deal", json!({"kind": "upgrade", "toShip": "gone:1"}))),
        ("BayFighterComponent", json!({"bayWeaponId": "gone:1", "ammoOutfit": "gone:2"})),
    ] {
        assert_eq!(why(name, v.clone()), "", "{name}: {v}");
    }
    let outfit = why("OutfitsStateComponent", json!([["gone:1", {"count": 1}]]));
    assert!(outfit.contains("gone:1") && outfit.starts_with("An escort carries an outfit that isn't in this game's data ("), "{outfit}");
    let govt = why("GovtComponent", json!({"id": "gone:1"}));
    assert!(govt.contains("gövt gone:1") && govt.starts_with("An escort belongs to a government that isn't in this game's data ("), "{govt}");
}

/// In TS the clocks of a ship's wëaps lie in the order they were first asked for, which need not be its WeaponsState's: each is its wëap's by name.
#[test]
fn the_order_of_the_clocks() {
    let (mut asked, mut seen) = (0, false);
    for g in fixture::fixture() {
        let mut b = g.bundle.clone();
        let hash = |b: &Value| sim::state::hash(&load_bundle(&b.to_string()).unwrap().world);
        let mut each = |b: &mut Value, does: &dyn Fn(&mut Vec<Value>)| for e in b["genesis"]["entities"].as_array_mut().unwrap() {
            if let Some(clocks) = e["components"].get_mut("WeaponsComponent").and_then(|c| c.as_array_mut()).filter(|c| c.len() > 1) {
                does(clocks);
                asked += 1;
            }
        };
        let had = hash(&b);
        each(&mut b, &|clocks| for (n, c) in clocks.iter_mut().enumerate() {
            c[1]["lastFired"] = json!(n);
        });
        let differ = hash(&b);
        each(&mut b, &|clocks| clocks.reverse());
        assert_eq!(differ, hash(&b), "{}", g.name);
        seen |= had != differ;
    }
    assert!(asked > 0 && seen, "{asked}");
}

/// A fighter that docks after its bay is gone leaves a clock for it: read, and not kept. Any other clock without its wëap is refused.
#[test]
fn a_clock_of_a_bay_that_is_gone() {
    let mut asked = 0;
    for g in fixture::fixture() {
        let kinds: Vec<(String, bool)> = g.bundle["gameData"]["Weapon"].as_object().into_iter().flatten().map(|(id, w)| (id.clone(), w["type"] == "BayWeaponData")).collect();
        let load = |id: &str, field: &str, v: Value| {
            let mut b = g.bundle.clone();
            let c = b["genesis"]["entities"].as_array_mut().unwrap().iter_mut().map(|e| &mut e["components"]).find(|c| c["WeaponsComponent"].as_array().is_some_and(|c| !c.is_empty()))?;
            if c["WeaponsStateComponent"].as_array().unwrap().iter().any(|w| w[0] == id) {
                return None;
            }
            let mut clock = json!({ "lastFired": 700, "burstCount": 0, "reloadingBurst": false, "wasFiring": false, "exitIndex": 0 });
            clock[field] = v;
            c["WeaponsComponent"].as_array_mut().unwrap().insert(0, json!([id, clock]));
            Some(load_bundle(&b.to_string()).map(|s| sim::state::hash(&s.world)))
        };
        let had = sim::state::hash(&load_bundle(&g.bundle.to_string()).unwrap().world);
        for (id, bay) in kinds {
            let Some(there) = load(&id, "lastFired", json!(700)) else { continue };
            assert_eq!(there.is_ok(), bay, "{}: {id}", g.name);
            if !bay { continue }
            asked += 1;
            assert_eq!(there.unwrap(), had, "{}: {id}", g.name);
            for (field, v) in [("lastFired", json!(null)), ("burstCount", json!(1)), ("reloadingBurst", json!(true)), ("wasFiring", json!(true)), ("exitIndex", json!(2)), ("lastShot", json!("nova:128:bay:x:3"))] {
                assert!(load(&id, field, v).unwrap().is_err(), "{}: {id}, {field}", g.name);
            }
        }
    }
    assert!(asked > 0);
}

/// A number is a number however a record spells it: 0 and -0 are one `movementType`, for the codec's literals too.
#[test]
fn minus_nought_is_nought() {
    let g = fixture::good("player_arrive");
    let state = |v: &str| {
        let (mut inputs, mut s) = (g.inputs.clone(), load_bundle(&g.bundle.to_string()).unwrap());
        *comp(ship(&mut inputs, "fresh"), "MovementPhysics") = json!({"maxVelocity": 300, "turnRate": 2, "acceleration": 300, "movementType": "HERE"});
        let log = InputLog::from_json(&inputs.to_string().replace("\"HERE\"", v), &mut s.data).unwrap();
        let a = log.arrivals().next().map(|a| (a.refused.clone(), a.ship.as_ref().map(sim::state::hash)));
        a.unwrap_or_default()
    };
    let (refused, there) = state("0");
    assert!(refused.is_none() && there.is_some(), "{refused:?}");
    assert_eq!((state("-0"), state("-0.0")), ((None, there), (None, there)));
    assert_eq!(state("3"), (None, None));
}

/// In its first step in the harness's room a template's ship may turn to a röid that nobody else names (a soak's rooms have such
/// NPCs): the check of the engine's derivation reads that half and goes on.
#[test]
fn a_template_that_has_seen_a_rock() {
    let rock = "nova:128:asteroid:7100";
    let mut asked = [0, 0];
    for g in fixture::fixture() {
        let mut ts = g.ts.clone();
        for (k, list) in ["spawnTemplates", "fighterTemplates"].into_iter().enumerate() {
            for t in ts[list].as_object_mut().into_iter().flatten().map(|t| t.1) {
                let c = &mut t["provided"];
                if k == 0 { // (A fighter flies to its carrier.)
                    c["MovementState"]["turnTo"] = json!(rock);
                }
                for w in c["WeaponsStateComponent"].as_array_mut().into_iter().flatten() {
                    w[1]["target"] = json!(rock);
                }
                asked[k] += 1;
            }
        }
        let mut s = load_bundle(&g.bundle.to_string()).unwrap();
        let r = sim::derive_check::check(&ts, &mut s.data).unwrap_or_else(|e| panic!("{}: {e}", g.name));
        assert_eq!(r.differences, [""; 0], "{}", g.name);
    }
    assert!(asked.iter().all(|n| *n > 0), "{asked:?}");
}

/// A scene says of a ship that it is armed otherwise than its oütfs give (`oddCounts`): so it must be in one of its arrivals, and need not in the others.
#[test]
fn who_is_listed_as_oddly_armed() {
    let g = fixture::good("drop_follower");
    let told = |ts: &Value| {
        let mut s = load_bundle(&g.bundle.to_string()).unwrap();
        sim::derive_check::check(ts, &mut s.data).unwrap().differences
    };
    let mut ts = g.ts.clone();
    ts["oddCounts"] = json!(["ann"]);
    let said = told(&ts);
    assert!(said.len() == 1 && said[0].starts_with("ann: oddCounts: "), "{said:?}");
    // The first of her two has one more of a wëap; she comes back as she should be.
    let first = ts["added"].as_array_mut().unwrap().iter_mut().find(|v| v["uuid"] == "ann").unwrap();
    for half in ["derived", "provided"] {
        first[half]["WeaponsStateComponent"][0][1]["count"] = json!(7);
    }
    fixture::comp(&mut first["entity"], "WeaponsStateComponent")[0][1]["count"] = json!(7);
    assert_eq!(told(&ts), [""; 0]);
    // (And nobody may be so without a word.)
    ts["oddCounts"] = json!([]);
    let said = told(&ts);
    assert!(said.len() == 1 && said[0].contains("WeaponsStateComponent"), "{said:?}");
}

/// TypeScript says of an arrival that it is sent with other rounds than its oütfs give (`oddRounds`): so it must be, and nobody else may.
#[test]
fn who_is_said_to_have_other_rounds() {
    let g = fixture::good("drop_follower");
    let told = |said: bool, odd: bool| {
        let mut ts = g.ts.clone();
        let ann = ts["added"].as_array_mut().unwrap().iter_mut().find(|v| v["uuid"] == "ann").unwrap();
        if said {
            ann["oddRounds"] = json!(true);
        }
        if odd {
            let other = |w: &mut Value| w[0][1]["ammoOutfits"] = json!(["nova:128"]);
            for half in ["derived", "provided"] {
                other(&mut ann[half]["WeaponsStateComponent"]);
            }
            other(fixture::comp(&mut ann["entity"], "WeaponsStateComponent"));
        }
        let mut s = load_bundle(&g.bundle.to_string()).unwrap();
        sim::derive_check::check(&ts, &mut s.data).unwrap().differences
    };
    assert_eq!((told(false, false), told(true, true)), (vec![], vec![]));
    for (said, odd, what) in [(false, true, "nova:128"), (true, false, "oddRounds")] {
        let d = told(said, odd);
        assert!(d.len() == 1 && d[0].contains("WeaponsStateComponent") && d[0].contains(what), "{d:?}");
    }
}

/// Rounds that a wëap makes of itself count with those of the data for whoever fires them: where there are too many kinds who brings another is refused, by
/// name, and everybody else comes in as ever. Those that could be made, and nobody has, are nothing to it.
#[test]
fn more_rounds_for_a_weapon_than_it_may_have() {
    let g = fixture::good("drop_follower");
    let brings = |of: usize, rounds: usize| {
        let mut b = g.bundle.clone();
        // (As many wëaps fire the rounds of the launcher.)
        let all = b["gameData"]["Weapon"].as_object_mut().unwrap().iter_mut().filter(|(id, w)| *id != "nova:129" && w["type"] != "BayWeaponData");
        let others: Vec<String> = all.take(of - 1).map(|(id, w)| { w["ammoType"] = json!(["weapon", "nova:129"]); id.clone() }).collect();
        assert_eq!(others.len(), of - 1);
        let mut s = load_bundle(&b.to_string()).unwrap();
        let mut with = |some: &[String]| {
            let mut entity = ann(&g);
            fixture::comp(&mut entity, "OutfitsStateComponent").as_array_mut().unwrap().extend(some.iter().map(|id| json!([format!("{id}:builtInAmmo"), { "count": 1 }])));
            arrival(&entity, &mut s.data).refused
        };
        let why = with(&others[..rounds]);
        // (Whoever comes after is let in, with what is there or with nothing of the kind.)
        assert_eq!((with(&[]), with(&others[..1])), (None, None));
        why
    };
    // (One oütf of the data feeds it: twelve wëaps' sets of eight are 3072.)
    assert_eq!(brings(12, 6), None);
    let why = brings(12, 7).unwrap_or_default();
    assert!(why.contains("8 outfits feed wëap nova:1") && why.contains("among 7 that weapons make"), "{why}");
    assert_eq!(brings(8, 7), None);
    // (No such wëap, no such oütf.)
    let mut s = load_bundle(&g.bundle.to_string()).unwrap();
    let mut entity = ann(&g);
    fixture::comp(&mut entity, "OutfitsStateComponent").as_array_mut().unwrap().push(json!(["gone:129:builtInAmmo", { "count": 1 }]));
    let why = arrival(&entity, &mut s.data).refused.unwrap_or_default();
    assert!(why.contains("isn't in this game's data"), "{why}");
}

fn ann(g: &fixture::Good) -> Value {
    g.ts["added"].as_array().unwrap().iter().find(|v| v["uuid"] == "ann").unwrap()["entity"].clone()
}
fn arrival(entity: &Value, data: &mut Data) -> sim::systems::player::arrival::Arrival {
    sim::systems::player::arrival::Arrival::read("ann", entity, sim::systems::player::arrival::By::AddEntity, data)
}

/// What a wëap makes of itself is made ready when somebody brings it. If that one is refused, or the record, or the log, or what should take the place of a
/// tick's records, nothing of it is left: who brings the same next finds what they would have found.
#[test]
fn who_is_refused_takes_along_what_they_brought() {
    let g = fixture::good("drop_follower");
    let with = |more: &[&str]| {
        let mut e = ann(&g);
        fixture::without(&mut e, "WeaponsStateComponent"); // (Its oütfs arm it, here.)
        fixture::comp(&mut e, "OutfitsStateComponent").as_array_mut().unwrap().extend(more.iter().map(|id| json!([id, { "count": 2 }])));
        e
    };
    let good = with(&["nova:129", "nova:129:builtInAmmo"]);
    let add = |tick: u32, e: &Value| json!({"tick": tick, "peerId": "p-ann", "seq": tick, "inputs": [{"kind": "addEntity", "uuid": "ann", "entity": e}]});
    let gift = json!({"kind": "refuseMission", "refused": {"missionId": "nova:128", "outfitsDelta": [["nova:129:builtInAmmo", 2], ["gone:128", 1]]}});
    let new = || load_bundle(&g.bundle.to_string()).unwrap();
    // What each of its wëaps says of its rounds.
    let rounds = |data: &mut Data| {
        let a = arrival(&good, data);
        let w = a.ship.unwrap_or_else(|| panic!("{:?}", a.refused));
        let slots = w.parts(&w.entities[0].c).unwrap().state_in(w.spill()).unwrap();
        slots.iter().map(|s| (s.weapon, data.weapon_state_statics[s.statics].clone())).collect::<Vec<_>>()
    };
    let want = rounds(&mut new().data);
    assert!(want.iter().any(|s| s.1.ammo_outfits.as_ref().is_some_and(|l| l.contains(&"nova:129:builtInAmmo".to_string()))), "{want:?}");
    type Refused<'a> = &'a dyn Fn(&mut sim::scene::Scene);
    let ways: [(&str, Refused); 5] = [
        ("a ship", &|d| assert!(arrival(&with(&["nova:129", "nova:129:builtInAmmo", "gone:128"]), &mut d.data).refused.is_some())),
        ("a ship after one that came in", &|d| {
            assert_eq!(arrival(&with(&["nova:161:builtInAmmo"]), &mut d.data).refused, None);
            assert!(arrival(&with(&["nova:129:builtInAmmo", "gone:128"]), &mut d.data).refused.is_some());
        }),
        ("a gift", &|d| {
            let l = InputLog::from_json(&log(json!([{"tick": 1, "peerId": "p-ann", "seq": 0, "inputs": [gift]}]), 9), &mut d.data).unwrap();
            assert_eq!(l.apply(&mut d.world, &d.data, 1).unwrap().len(), 1);
        }),
        ("a log", &|d| assert!(InputLog::from_json(&log(json!([add(1, &good), {"inputs": []}]), 9), &mut d.data).is_err())),
        ("a tick", &|d| {
            let mut l = InputLog::from_json(&log(json!([]), 9), &mut d.data).unwrap();
            assert!(l.set_tick(&json!([add(1, &good), {"inputs": []}]).to_string(), 1, &mut d.data).is_err());
        }),
    ];
    for (what, refuse) in ways {
        let mut s = new();
        refuse(&mut s);
        // (Another's rows take the numbers that are free.)
        assert_eq!(arrival(&with(&["nova:130:builtInAmmo", "nova:131:builtInAmmo"]), &mut s.data).refused, None);
        assert_eq!(rounds(&mut s.data), want, "after {what}");
    }
}

/// Something the engine does do, ahead of what it refuses: it must not be done.
/// Submunitions of a wëap that no room takes: of more kinds than a shot counts (`SubCounts::MAX_SUB_KINDS`), or none.
fn nine_kinds(bad: bool) -> Value {
    [128, 129, 131, 137, 138, 139, 142, 143, 144].iter().filter(|_| bad)
        .map(|k| json!({"id": format!("nova:{k}"), "count": 1, "theta": 0, "limit": 0, "fireAtNearest": false, "subIfExpire": true})).collect()
}
fn press() -> Value {
    json!({"kind": "control", "events": [{"action": "accelerate", "state": "start"}]})
}

fn effects(key: &str, v: Value) -> Value {
    json!({"kind": "refuseMission", "refused": {"missionId": "nova:128", "creditsDelta": 5, key: v}})
}

/// What the engine refuses, and a word of why.
struct Refusals {
    /// No log at all.
    logs: Vec<(&'static str, String)>,
    /// One input of a log.
    inputs: Vec<(&'static str, Value)>,
}

fn refused() -> Refusals {
    let live = |n: usize| (0..n).map(|k| json!([format!("nobody {k}"), {"observed": true}])).collect::<Vec<_>>();
    let mission = |k: &str, live: Value| json!([k, {"acceptedDay": 0, "acceptedAt": "planet nova:128", "cargoType": -1,
        "cargoQty": 0, "cargoLoaded": false, "travelDone": false, "id": k, "travelPlanet": null, "returnPlanet": null, "deadlineDay": null,
        "shipObjective": {"goal": 3, "systemId": null, "shipStart": 0,
        "behavior": -1, "dudeId": "nova:128", "total": 2, "satisfied": 0, "complete": false, "failed": false,
        "shipDonePending": false, "live": live}}]);
    let without = |key: &str| {
        let mut m = mission("nova:900", json!([]));
        let whole = &mut m[1];
        let at = if key == "systemId" { &mut whole["shipObjective"] } else { whole };
        at.as_object_mut().unwrap().remove(key).expect(key);
        effects("missionsStarted", json!([m]))
    };
    Refusals {
        logs: vec![
            ("unknown ship uuid", json!({"ships": ["nobody"], "frames": []}).to_string()),
            ("a record without a tick", log(json!([{"inputs": []}]), 9)),
            ("a record without a tick", log(json!([{"tick": -1, "peerId": "p-ann", "seq": 0, "inputs": []}]), 9)),
            ("no inputs", log(json!([{"tick": 1, "peerId": "p-ann", "seq": 0}]), 9)),
            ("inputs for 1 ships", json!({"ships": [], "frames": [[[0, 0, 0, 0, -1]]]}).to_string()),
            ("EOF", "{".into()),
        ],
        inputs: vec![
            ("unknown input kind", json!({"kind": "dance"})),
            ("without a kind", json!({})),
            ("control action", json!({"kind": "control", "events": [{"action": "dance", "state": "start"}]})),
            ("control event state", json!({"kind": "control", "events": [{"action": "accelerate", "state": 7}]})),
            ("route", json!({"kind": "setJumpRoute", "route": ["nova:9999"]})),
            ("a route: 4097 entries", json!({"kind": "setJumpRoute", "route": vec!["nova:128"; 4097]})),
            ("1025 special ships", effects("startedMissionShips", json!(vec![json!({"uuid": "a new one"}); 1025]))),
            ("hail", json!({"kind": "hail", "action": {"kind": "sing", "target": "planet nova:128"}})),
            ("does not decode", json!({"kind": "addEntity", "uuid": "a new one", "entity": {}})),
            ("captureShip.name", json!({"kind": "captureShip", "capture": {"escort": false}})),
            ("captureShip.escort", json!({"kind": "captureShip", "capture": {"name": "x", "escort": 1}})),
            ("captureShip.escort", json!({"kind": "captureShip", "capture": {"name": "x", "escort": "yes"}})),
            ("analogControl.heading", json!({"kind": "analogControl", "heading": "1", "throttle": null})),
            // (`null` says something, and a field that is missing nothing: TS's codec has them all.)
            ("analogControl without heading", json!({"kind": "analogControl", "throttle": 1})),
            ("analogControl without throttle", json!({"kind": "analogControl", "heading": 1})),
            ("setTarget without target", json!({"kind": "setTarget"})),
            ("setPlanetTarget without target", json!({"kind": "setPlanetTarget"})),
            ("autopilot without target", json!({"kind": "autopilot"})),
            ("acceptMission without mission", json!({"kind": "acceptMission", "accepted": {"missionId": "nova:128", "autoAborted": true}})),
            ("without travelPlanet", without("travelPlanet")),
            ("without returnPlanet", without("returnPlanet")),
            ("without deadlineDay", without("deadlineDay")),
            ("without systemId", without("systemId")),
            ("bitsSet", effects("bitsSet", json!(3))),
            ("outfitsDelta", effects("outfitsDelta", json!({"nova:128": 1}))),
            ("startedMissionShips", effects("startedMissionShips", json!("none"))),
            ("captureShip.dance", json!({"kind": "captureShip", "capture": {"name": "x", "dance": 1}})),
            ("removeEntity", json!({"kind": "removeEntity", "uuid": "planet nova:128"})),
            ("roomSpeed", json!({"kind": "roomSpeed", "speed": 3})),
            ("roomSeed", json!({"kind": "roomSeed", "seed": -1})),
            ("refuseMission", effects("shipChange", json!({"shipId": 128}))),
            ("recordsDelta", effects("recordsDelta", json!([[9999, 1]]))),
            ("outfitsDelta", effects("outfitsDelta", json!([["nova:9999", 1]]))),
            ("ranksGranted", effects("ranksGranted", json!([9999]))),
            ("dateDelta", effects("dateDelta", json!(1e9))),
            ("no number the simulation", effects("creditsDelta", json!(1e300))),
            // (Names are interned on the way to finding out.)
            ("nova:901", effects("missionsStarted", json!([mission("nova:900", json!(live(20))),
                ["nova:901", {"id": "nova:901", "acceptedDay": 0, "acceptedAt": ""}]]))),
        ],
    }
}

#[test]
fn a_refused_input_changes_nothing() {
    let g = fixture::good("mission_accept");
    // The room, and one that is never sent what it refuses.
    let (mut s, mut twin) = (load_bundle(&g.bundle.to_string()).unwrap(), load_bundle(&g.bundle.to_string()).unwrap());
    // (What is good of the record is done, before it and behind it.)
    let release = json!({"kind": "control", "events": [{"action": "accelerate", "state": false}]});
    let sent = |some: Vec<Value>| {
        let mut i = g.inputs.clone();
        i["records"].as_array_mut().unwrap().push(json!({"tick": 60, "peerId": "p-ann", "seq": 1000, "inputs": some}));
        i.to_string()
    };
    let same = InputLog::from_json(&sent(vec![press(), release.clone()]), &mut twin.data).unwrap();
    let want: Vec<u32> = run(&mut twin.world, &twin.data, &same, 0..200)[60..].to_vec();
    let good = InputLog::from_json(&g.inputs.to_string(), &mut s.data).unwrap();
    run(&mut s.world, &s.data, &good, 0..60);
    let at = digest(&s.world, &s.data);
    let snap = s.world.snapshot();
    let tables = |d: &Data| (d.names.clone(), d.cargo_keys.clone(), d.law.strings.clone(), d.missions.strings.clone(),
        d.missions.defs.len(), d.player.spobs.clone(), d.uuid_order.is_some());
    let held = tables(&s.data);
    let all = refused();
    for (why, text) in all.logs {
        let e = InputLog::from_json(&text, &mut s.data).err().unwrap_or_else(|| panic!("{why}: not refused"));
        assert!(e.contains(why), "{why}: {e}");
        assert_eq!((digest(&s.world, &s.data), tables(&s.data)), (at, held.clone()), "{why}");
    }
    for (why, input) in &all.inputs {
        let log = InputLog::from_json(&sent(vec![press(), input.clone(), release.clone()]), &mut s.data).unwrap_or_else(|e| panic!("{why}: {e}"));
        assert_eq!(tables(&s.data), held, "{why}");
        for _ in 0..2 {
            assert_eq!(log.check(60), Ok(()), "{why}");
            let d = log.apply(&mut s.world, &s.data, 60).unwrap();
            assert_eq!(d.len(), 1, "{why}: {d:?}");
            let kind = input["kind"].as_str().filter(|k| *k != "dance").unwrap_or("unknown");
            assert_eq!((d[0].tick, d[0].peer.as_str(), d[0].seq, d[0].input, d[0].kind), (60, "p-ann", Some(1000), 1, kind), "{why}");
            assert!(d[0].why.contains(why), "{why}: {}", d[0].why);
            assert_eq!(sim::try_step(&mut s.world, &s.data, &snap), Ok(()));
            assert_eq!(digest(&s.world, &s.data), want[0], "{why}");
            // (Asked again, the answer is the same.)
            s.world.restore_from(&snap);
        }
    }
    // (A frame that would turn a ship: that is not done either.)
    let other = g.bundle["genesis"]["entities"].as_array().unwrap().iter().find(|e| e["components"].get("ControlledBy").is_none()).unwrap();
    let steered = |text: String| {
        let mut i: Value = serde_json::from_str(&text).unwrap();
        (i["ships"], i["frames"]) = (json!([other["uuid"]]), json!(vec![[[1, 1, 1, 1, -1]]; 200]));
        i.to_string()
    };
    // What the server sets, every peer follows: this one cannot go on without it.
    let records = json!([{"tick": 60, "peerId": "p-ann", "seq": 0, "inputs": [press()]},
        {"tick": 60, "peerId": "server", "seq": 0, "inputs": [{"kind": "roomSpeed", "speed": 3}]}]);
    let log = InputLog::from_json(&steered(log(records, 200)), &mut s.data).unwrap();
    let e = log.apply(&mut s.world, &s.data, 60).unwrap_err();
    assert!(e.contains("roomSpeed") && log.check(60) == Err(e.clone()), "{e}");
    assert_eq!((digest(&s.world, &s.data), tables(&s.data)), (at, held.clone()));
    assert_eq!(log.check(61), Ok(()));
    let before = s.world.snapshot();
    assert_eq!(log.apply(&mut s.world, &s.data, 61).unwrap(), vec![]);
    assert_ne!(digest(&s.world, &s.data), at, "the frame steers nobody");
    s.world.restore_from(&before);
    // And without a peer, which is the host's own.
    let log = InputLog::from_json(&self::log(json!([{"tick": 60, "inputs": [press()]}]), 200), &mut s.data).unwrap();
    let d = log.apply(&mut s.world, &s.data, 60).unwrap();
    assert!(d.len() == 1 && d[0].peer.is_empty() && d[0].seq.is_none() && d[0].why.contains("without peerId"), "{d:?}");
    assert_eq!(digest(&s.world, &s.data), at);

    let log = InputLog::from_json(&sent(vec![press(), json!({"kind": "dance"}), release]), &mut s.data).unwrap();
    let go = |s: &mut sim::scene::Scene| (60..200).map(|t| {
        let before = s.world.snapshot();
        let n = log.apply(&mut s.world, &s.data, t).unwrap().len();
        assert_eq!(n, (t == 60) as usize);
        sim::try_step(&mut s.world, &s.data, &before).unwrap();
        digest(&s.world, &s.data)
    }).collect::<Vec<_>>();
    assert_eq!(go(&mut s), want, "forth");
    s.world.restore_from(&snap);
    assert_eq!(digest(&s.world, &s.data), at);
    assert_eq!(go(&mut s), want, "back and forth again");
}

/// A record is refused whole for having too many inputs, or too much in them; the peer's next is not.
#[test]
fn a_record_too_large() {
    let g = fixture::good("mission_accept");
    let ship = g.bundle["genesis"]["entities"].as_array().unwrap().iter().find(|e| e["components"]["ControlledBy"].is_object()).unwrap();
    let peer = ship["components"]["ControlledBy"]["peerId"].clone();
    let big = |bytes: usize| json!({"kind": "refuseMission", "refused": {"missionId": "x".repeat(bytes)}});
    let play = |inputs: Vec<Value>, tick: u64| {
        let mut s = load_bundle(&g.bundle.to_string()).unwrap();
        let route = json!({"kind": "setJumpRoute", "route": vec!["nova:128"; 4096]});
        let log = InputLog::from_json(&log(json!([{"tick": tick, "peerId": peer, "seq": 1, "inputs": inputs},
            {"tick": tick, "peerId": peer, "seq": 2, "inputs": [route, press()]}]), 40), &mut s.data).unwrap();
        let before = s.world.snapshot();
        let dropped: Vec<_> = (0..40).flat_map(|t| {
            let d = log.apply(&mut s.world, &s.data, t).unwrap();
            sim::try_step(&mut s.world, &s.data, &before).unwrap();
            d
        }).collect();
        (dropped, digest(&s.world, &s.data))
    };
    let (none, want) = play(vec![], 5);
    assert_eq!(none, vec![]);
    for (what, inputs) in [("2049 inputs in a record, at most 2048", vec![press(); 2049]), ("more than 4194304 bytes", vec![big(4_200_000), press()])] {
        let (d, end) = play(inputs, 5);
        assert!(d.len() == 1 && (d[0].kind, d[0].seq, d[0].input) == ("record", Some(1), 0) && d[0].why.contains(what), "{d:?}");
        assert_eq!(end, want, "{what}");
    }
    for inputs in [vec![press(); 2048], vec![big(4_100_000)]] {
        assert_eq!(play(inputs, 5).0, vec![]);
    }
    // One that also brings a ship that TS does not let in, another pilot's: TS leaves out that ship and applies the rest, so the
    // engine alone drops this.
    let mut inputs = vec![press(); 2048];
    inputs.push(json!({"kind": "addEntity", "uuid": "others", "entity": {"components": [["ControlledBy", {"peerId": "another"}]]}}));
    let (d, end) = play(inputs, 5);
    assert!(d.len() == 1 && d[0].kind == "record" && d[0].alone, "{d:?}");
    assert_eq!(end, want);
}

/// A void tick is not done, nor the input before it, and the room goes on.
#[test]
fn a_tick_that_cannot_be_done_is_not_done() {
    let mut s = load_bundle(&fixture::good("mission_accept").bundle.to_string()).unwrap();
    let quiet = InputLog::from_json(&log(json!([]), 99), &mut s.data).unwrap();
    let bad = InputLog::from_json(&log(json!([{"tick": 0, "peerId": "p-ann", "seq": 0, "inputs": [
        effects("outfitsDelta", json!([["nova:136", 1]]))]}]), 99), &mut s.data).unwrap();
    run(&mut s.world, &s.data, &quiet, 0..5);
    let (at, before) = (digest(&s.world, &s.data), s.world.snapshot());
    let want = run(&mut s.world, &s.data, &quiet, 5..40);
    s.world.restore_from(&before);
    for _ in 0..3 {
        bad.apply(&mut s.world, &s.data, 0).unwrap();
        assert_ne!(digest(&s.world, &s.data), at, "the input does something");
        s.world.fault = Some("planted".into());
        assert_eq!(sim::try_step(&mut s.world, &s.data, &before), Err("planted".into()));
        assert_eq!(digest(&s.world, &s.data), at);
    }
    assert_eq!(run(&mut s.world, &s.data, &quiet, 5..40), want);
}

/// What the Provide systems give a ship in its next step is given to one that is
/// without it; what only its derivation gives,
/// nobody gives.
#[test]
fn a_ship_is_completed_by_its_next_step() {
    let g = fixture::good("player_tribute");
    let digests = |b: &Value| {
        let mut s = load_bundle(&b.to_string())?;
        let log = InputLog::from_json(&g.inputs.to_string(), &mut s.data)?;
        let to = log.frames.len().min(400);
        Ok::<_, String>(run(&mut s.world, &s.data, &log, 0..to))
    };
    let without = |name: &str| {
        let (mut b, mut n) = (g.bundle.clone(), 0);
        each(&mut b, "components", &mut |c| if !c["Ship"].is_null() && c[name]["target"].is_null()
            && (name != "MovementPhysics" || c["ControlledBy"].is_null()) {
            n += c.as_object_mut().unwrap().remove(name).is_some() as usize;
        });
        assert!(n > 0, "none has {name}");
        b
    };
    let want = digests(&g.bundle).unwrap();
    // (The room's own, of which a pilot's has to be whole.)
    assert!(digests(&without("MovementPhysics")).unwrap() == want);
    let e = digests(&without("ShipPhysicsComponent")).err().expect("without ShipPhysics: loaded");
    assert!(e.contains("ShipPhysics"), "{e}");
}

fn each(v: &mut Value, key: &str, f: &mut dyn FnMut(&mut Value)) {
    match v {
        Value::Object(o) => for (k, x) in o {
            if k == key {
                f(x);
            }
            each(x, key, f);
        },
        Value::Array(a) => a.iter_mut().for_each(|x| each(x, key, f)),
        _ => {}
    }
}

/// Counts that are each in bounds and multiply: a flët of many groups, röids
/// whose pieces break again.
#[test]
fn counts_that_multiply() {
    let fleet = |groups: usize, each_of: i64| {
        let mut b = fixture::good("fleet_reinforcements").bundle;
        let mut n = 0;
        each(&mut b, "escorts", &mut |v| if let Some(Some(mut e)) = v.as_array().map(|a| a.first().cloned()) {
            (e["min"], e["max"]) = (json!(each_of), json!(each_of));
            *v = json!(vec![e; groups]);
            n += 1;
        });
        assert!(n > 0, "no flët");
        load_bundle(&b.to_string())
    };
    assert!(fleet(4, 256).is_ok() && fleet(1024, 1).is_ok());
    for (groups, n) in [(5, 256), (1025, 1), (1025, 0), (65_535, 1024)] {
        let e = fleet(groups, n).err().unwrap_or_else(|| panic!("{groups} groups of {n}: loaded"));
        assert!(e.contains("escorts of a flët"), "{e}");
    }

    let rocks = |fragments: i64, into_itself: bool, field: i64| {
        let mut b = fixture::good("asteroid_mining").bundle;
        let all = b["encounters"]["asteroids"].as_object_mut().unwrap();
        let (id, r) = all.iter_mut().next().unwrap();
        let mut dust = r.clone();
        dust["fragments"] = json!([]);
        r["fragmentCount"] = json!(fragments);
        r["fragments"] = json!([if into_itself { id } else { "nova:999" }]);
        let r = r.clone();
        all.insert("nova:999".into(), dust);
        for rock in b["statics"].as_array_mut().unwrap().iter_mut().filter_map(|s| s["components"].get_mut("AsteroidData")) {
            (rock["fragmentCount"], rock["fragments"]) = (r["fragmentCount"].clone(), r["fragments"].clone());
        }
        each(&mut b, "targetCount", &mut |v| *v = json!(field));
        load_bundle(&b.to_string())
    };
    assert!(rocks(8, false, 256).is_ok() && rocks(256, false, 16).is_ok());
    // One that breaks into one of its kind is never more than one.
    assert!(rocks(1, true, 256).is_ok());
    // Into a few of them: TS plays it, however many that comes to.
    assert!(rocks(4, true, 256).is_ok());
    for (fragments, itself, field, why) in [(12, true, 1, "of its kind again"), (256, false, 1024, "pieces of the field's röids"),
        (1, false, 5000, "röids in the field")] {
        let e = rocks(fragments, itself, field).err().unwrap_or_else(|| panic!("{why}: loaded"));
        assert!(e.contains(why), "{why}: {e}");
    }
}

/// What the game data names and the bundle's maker left out is the bundle's fault: it does not load. It
/// is no reason to drop an input, which the other peers take.
#[test]
fn a_bundle_lacks_what_its_records_name() {
    let good = fixture::good("mission_accept").bundle;
    let of = |good: &Value, change: &dyn Fn(&mut Value)| {
        let mut b = good.clone();
        change(&mut b);
        load_bundle(&b.to_string()).err().unwrap_or_default()
    };
    let without = |change: &dyn Fn(&mut Value)| of(&good, change);
    assert_eq!(without(&|_| {}), "");
    for sheet in good["hulls"]["spriteSheets"].as_object().unwrap().keys() {
        let why = without(&|b| { b["hulls"]["spriteSheets"].as_object_mut().unwrap().remove(sheet); });
        assert!(why.starts_with(&format!("bundle has no hulls of sprite sheet {sheet}, which ")), "{sheet}: {why}");
    }
    for (scene, key, says) in [("mission_accept", "beams", "rules.limits.original.beams"), ("submunitions", "familyBudget", "rules.limits.original.familyBudget")] {
        let good = fixture::good(scene).bundle;
        assert_eq!(of(&good, &|_| {}), "", "{scene}");
        let why = of(&good, &|b| { b["rules"]["limits"]["original"].as_object_mut().unwrap().remove(key); });
        assert!(why.contains(says), "{key}: {why}");
    }
    // (Not that something in it is unsupported: there is nothing.)
    let why = without(&|b| { b.as_object_mut().unwrap().remove("rules"); });
    assert_eq!(why, "the bundle is damaged: it has no `rules`");
    let why = without(&|b| { b["rules"].as_object_mut().unwrap().remove("missileGuidance"); });
    assert_eq!(why, "the bundle is damaged: it has no rules.missileGuidance");
    let why = without(&|b| b["rules"]["missileGuidance"] = json!(1));
    assert_eq!(why, "the bundle is damaged: rules.missileGuidance is 1");
    let why = without(&|b| b["rules"]["missileGuidance"] = json!("smart"));
    assert!(why.starts_with("unsupported in the weapons stage: MissileGuidanceResource mode Some(\"smart\")"), "{why}");
    let why = without(&|b| { b.as_object_mut().unwrap().remove("otherIds"); });
    assert!(why.starts_with("bundle has no `otherIds`"), "{why}");
    let why = without(&|b| { b.as_object_mut().unwrap().remove("outfitOrder"); });
    assert!(why.starts_with("bundle has no `outfitOrder`"), "{why}");
}

/// A shïp, an oütf or a wëap that is not ported or cannot be read refuses no room
/// that it is not brought into, and why is known (`Data::hull_support`, `stock_support`, `outfit_support`):
/// also of a shïp whose bays hold one that is, however deep.
#[test]
fn what_nobody_flies_refuses_nothing() {
    let with = |change: &dyn Fn(&mut Value)| {
        let mut b = fixture::good("mission_accept").bundle;
        let data = &mut b["gameData"];
        for (kind, from, to) in [("Weapon", "nova:128", "nova:900"), ("Weapon", "nova:128", "nova:901"), ("Outfit", "nova:128", "nova:900"),
            ("Outfit", "nova:128", "nova:901"), ("Outfit", "nova:128", "nova:902"), ("Ship", "nova:128", "nova:900"), ("Ship", "nova:128", "nova:901"),
            ("Ship", "nova:128", "nova:902"), ("Ship", "nova:128", "nova:903")] {
            data[kind][to] = data[kind][from].clone();
            data[kind][to]["id"] = json!(to);
        }
        data["Weapon"]["nova:900"]["submunitions"] = nine_kinds(true);
        // 902 carries 901, which carries itself and mounts the wëap.
        let bay = data["Weapon"].as_object().unwrap().values().find(|w| w["type"] == "BayWeaponData").expect("a bay").clone();
        data["Weapon"]["nova:901"] = bay;
        data["Weapon"]["nova:901"]["id"] = json!("nova:901");
        data["Weapon"]["nova:901"]["shipID"] = json!("nova:901");
        data["Outfit"]["nova:900"]["weapons"] = json!({"nova:900": 1});
        data["Outfit"]["nova:901"]["weapons"] = json!({"nova:901": 1});
        data["Outfit"]["nova:902"]["weapons"] = json!({"nova:128": 1000});
        data["Ship"]["nova:900"]["physics"]["turnRate"] = json!(null);
        data["Ship"]["nova:901"]["outfits"] = json!({"nova:901": 1, "nova:900": 1});
        data["Ship"]["nova:902"]["outfits"] = json!({"nova:901": 1});
        data["Ship"]["nova:903"]["outfits"] = json!({"nova:999": 1});
        for (id, order) in [("nova:900", b["outfitOrder"]["nova:128"].clone()), ("nova:901", json!(["nova:901", "nova:900"]))] {
            b["outfitOrder"][id] = order;
        }
        change(&mut b);
        load_bundle(&b.to_string())
    };
    let s = with(&|_| {}).unwrap_or_else(|e| panic!("{e}"));
    let why = |ids: &[String], support: &[Option<String>], id: &str| support[ids.iter().position(|i| i == id).unwrap()].clone();
    let outfits: Vec<String> = s.data.outfits.iter().map(|o| o.id.clone()).collect();
    let mut bad = 0;
    for (ids, support, id, says) in [(&s.data.ship_ids, &s.data.hull_support, "nova:900", "turnRate"),
        (&s.data.ship_ids, &s.data.stock_support, "nova:901", "submunition chains"), (&s.data.ship_ids, &s.data.stock_support, "nova:902", "submunition chains"),
        (&s.data.ship_ids, &s.data.hull_support, "nova:903", "nova:999"), (&outfits, &s.data.outfit_support, "nova:900", "submunition chains"),
        (&outfits, &s.data.outfit_support, "nova:901", "submunition chains"),
        // (What these two wëaps make of themselves. Nobody is refused who has none.)
        (&outfits, &s.data.outfit_support, "nova:900:builtInWeapon", "submunition chains"), (&outfits, &s.data.outfit_support, "nova:901:builtInWeapon", "submunition chains"), (&outfits, &s.data.outfit_support, "nova:902", "at most 64")] {
        let w = why(ids, support, id).unwrap_or_else(|| panic!("{id}: supported"));
        assert!(w.contains(says), "{id}: {w}");
        bad += 1;
    }
    assert_eq!(s.data.hull_support.iter().chain(&s.data.stock_support).chain(&s.data.outfit_support).flatten().count(), bad, "one of the synthetic set's");
    // Flown, they do.
    for id in ["nova:900", "nova:903"] {
        let e = with(&|b| b["genesis"]["entities"][0]["components"]["Ship"]["id"] = json!(id)).err().unwrap_or_else(|| panic!("{id}, flown: loaded"));
        assert!(e.contains(if id == "nova:900" { "turnRate" } else { "nova:999" }), "{e}");
    }
}

/// A mount that cannot be read is in no table but that of the reasons (`Data::outfit_support`), so whoever brings the oütf
/// must ask there, or it comes without its guns and nobody says so: a ship of the room, a spawner's, a përs' gift,
/// a bay's fighter refuse the bundle; an entrant its input. Each says why. Without the guns the same oütf is let in.
#[test]
fn an_outfit_with_too_many_guns() {
    let of = |scene: &str, guns: usize, change: &dyn Fn(&mut Value)| {
        let mut b = fixture::good(scene).bundle;
        let mut o = b["gameData"]["Outfit"]["nova:128"].clone();
        o["id"] = json!("nova:900");
        o["physics"] = json!({});
        o["weapons"] = if guns == 0 { json!({}) } else { json!({"nova:128": guns}) };
        b["gameData"]["Outfit"]["nova:900"] = o;
        change(&mut b);
        load_bundle(&b.to_string())
    };
    fn aboard(c: &mut Value) {
        c["OutfitsStateComponent"].as_array_mut().expect("oütfs").push(json!(["nova:900", {"count": 1}]));
    }
    let ways: [(&str, &str, &dyn Fn(&mut Value)); 4] = [
        ("a ship of the room", "mission_accept", &|b| aboard(&mut b["genesis"]["entities"].as_array_mut().unwrap().iter_mut()
            .find(|e| e["components"]["OutfitsStateComponent"].is_array()).expect("a ship")["components"])),
        // (The lead of its flët: no ship of genesis.)
        ("a spawned one", "pilot_derelicts", &|b| b["gameData"]["Ship"]["nova:130"]["outfits"]["nova:900"] = json!(1)),
        ("a gift", "grant_bay", &|b| b["genesis"]["entities"].as_array_mut().unwrap().iter_mut().find(|e| !e["components"]["Booty"].is_null())
            .expect("a përs")["components"]["Booty"]["grant"]["outfits"] = json!(["nova:900"])),
        ("the fighter of a gift's bay", "grant_bay", &|b| {
            let hull = b["gameData"]["Weapon"]["nova:133"]["shipID"].as_str().expect("a bay").to_string();
            b["gameData"]["Ship"][&hull]["outfits"]["nova:900"] = json!(1);
        }),
    ];
    let mut wrong = vec![];
    for (what, scene, way) in ways {
        if let Err(e) = of(scene, 0, way) {
            wrong.push(format!("{what}, without guns: {e}"));
        }
        match of(scene, 65, way) {
            Err(e) if e.contains("at most 64") => {}
            e => wrong.push(format!("{what}: {:?}", e.err())),
        }
    }
    for guns in [0, 65] {
        let mut s = of("pilot_derelicts", guns, &|_| {}).unwrap_or_else(|e| panic!("{guns}: {e}"));
        let mut i = fixture::good("pilot_derelicts").inputs;
        comp(ship(&mut i, "ann"), "OutfitsStateComponent").as_array_mut().unwrap().push(json!(["nova:900", {"count": 1}]));
        let why = refusals(&InputLog::from_json(&i.to_string(), &mut s.data).unwrap());
        if why.iter().any(|w| w.1.contains("at most 64")) != (guns > 0) || why.len() != (guns > 0) as usize {
            wrong.push(format!("an entrant with {guns}: {why:?}"));
        }
    }
    assert!(wrong.is_empty(), "{}", wrong.join("\n"));
}

/// Several inputs can give a ship more of an oütf than one may, or than a ship may bring: who joins the room then gets a
/// bundle that says so, and it loads. (scenes/outfits_beyond_one_input.json plays it against TypeScript.) Only a trigger that
/// lets off more shots than any room could play is a void tick.
#[test]
fn more_of_an_outfit_than_one_input_gives() {
    let g = fixture::good("pilot_derelicts");
    // One that comes in is not of this room.
    let mut i = g.inputs.clone();
    for (n, list) in [(100_001, "OutfitsStateComponent"), (200_002, "WeaponsStateComponent")] {
        comp(ship(&mut i, "ann"), list).as_array_mut().unwrap().iter_mut().for_each(|r| r[1]["count"] = json!(n));
    }
    let why = brought(&g.bundle, &i);
    assert!(why.len() == 1 && why[0].1.contains("of an oütf aboard, at most 100000"), "{why:?}");
    // What is let off at once.
    let g = fixture::good("submunitions");
    for (n, ok) in [(3.0, true), (1e7 + 1.0, false), (9e15, false)] {
        let mut b = g.bundle.clone();
        for w in b["gameData"]["Weapon"].as_object_mut().unwrap().values_mut() {
            w["fireSimultaneously"] = json!(true);
        }
        for e in b["genesis"]["entities"].as_array_mut().unwrap() {
            for w in e["components"].get_mut("WeaponsStateComponent").and_then(|w| w.as_array_mut()).into_iter().flatten() {
                w[1]["count"] = json!(n);
            }
        }
        let mut s = load_bundle(&b.to_string()).unwrap_or_else(|e| panic!("{n}: {e}"));
        let log = InputLog::from_json(&g.inputs.to_string(), &mut s.data).unwrap();
        let mut said = Ok(());
        for t in 0..60 {
            let before = s.world.snapshot();
            let at = digest(&s.world, &s.data);
            log.apply(&mut s.world, &s.data, t).unwrap();
            said = sim::try_step(&mut s.world, &s.data, &before);
            if said.is_err() {
                assert_eq!(digest(&s.world, &s.data), at);
                break;
            }
        }
        assert_eq!(said.as_ref().is_err_and(|e| e.contains("shots at one pull")), !ok, "{n}: {said:?}");
    }
}

/// Nobody is called "": a ship that names such a one is not let in, and a room that has one does not load.
#[test]
fn a_name_that_is_empty() {
    let g = fixture::good("pilot_derelicts");
    let named = |c: &mut Value, name: &str| {
        c["TargetComponent"] = json!({"target": name});
    };
    for name in ["", "gone"] {
        let mut b = g.bundle.clone();
        named(&mut b["genesis"]["entities"][0]["components"], name);
        assert_eq!(load_bundle(&b.to_string()).is_err_and(|e| e.contains("names an entity \"\"")), name.is_empty(), "{name}");
        let mut i = g.inputs.clone();
        for uuid in ["ann", "ann-m0"] {
            *comp(ship(&mut i, uuid), "TargetComponent") = json!({"target": name});
        }
        let why = brought(&g.bundle, &i);
        assert_eq!(why.len(), if name.is_empty() { 2 } else { 0 }, "{name}: {why:?}");
        assert!(why.iter().all(|w| w.1.contains("names an entity \"\"")), "{why:?}");
    }
    // Nor whose a ship is.
    for (part, says) in [("Owner", json!({"owner": ""})), ("Source", json!("")), ("PlayerEscort", json!({"player": "ann", "parent": "", "deal": {"kind": "none"}})),
        ("PlayerEscort", json!({"player": "", "parent": "ann", "deal": {"kind": "none"}})), ("MissionShipComponent", json!({"mission": "nova:300", "owner": ""}))] {
        let mut i = g.inputs.clone();
        *comp(ship(&mut i, "ann-m0"), part) = says;
        let why = brought(&g.bundle, &i);
        assert!(why.len() == 1 && why[0].1.contains("names an entity \"\""), "{part}: {why:?}");
    }
    // Nor is the ship itself.
    let first = g.bundle["genesis"]["entities"][0]["uuid"].to_string();
    let e = load_bundle(&g.bundle.to_string().replace(&first, "\"\"")).err().unwrap_or_default();
    assert!(e.contains("names an entity \"\""), "{e}");
    let i = serde_json::from_str(&g.inputs.to_string().replace("\"ann-m0\"", "\"\"")).unwrap();
    let why = brought(&g.bundle, &i);
    assert!(why.len() == 1 && why[0].1.contains("names an entity \"\""), "{why:?}");
}

/// The wëap the ship `c` mounts first becomes "nova:900", and the oütf that mounts it one of
/// the same number.
fn mount(data: &mut Value, c: &mut Value) {
    let Some(old) = c["WeaponsStateComponent"][0][0].as_str().map(str::to_string) else { return };
    for row in c.get_mut("OutfitsStateComponent").and_then(|o| o.as_array_mut()).into_iter().flatten() {
        let mut o = data["Outfit"][row[0].as_str().unwrap()].clone();
        let Some(n) = o["weapons"].as_object_mut().and_then(|w| w.remove(&old)) else { continue };
        o["weapons"]["nova:900"] = n;
        o["id"] = json!("nova:900");
        data["Outfit"]["nova:900"] = o;
        row[0] = json!("nova:900");
    }
    for key in ["WeaponsStateComponent", "WeaponsComponent"] {
        for row in c.get_mut(key).and_then(|o| o.as_array_mut()).into_iter().flatten().filter(|r| r[0] == old.as_str()) {
            row[0] = json!("nova:900");
        }
    }
}

/// The components of the ships to mount it, of a bundle.
type Ships = fn(&mut Value) -> Vec<&mut Value>;

/// A wëap that is not ported, on a ship that is not there yet: a spawner's is
/// refused with the bundle, one that an input brings with the input, and the
/// room goes on. (Every way and kind: ts_harness/weapon_refusals.mjs.)
#[test]
fn a_weapon_nobody_has_seen_yet() {
    let g = fixture::good("pilot_derelicts");
    // (`sent`: the ship of a record that mounts it; its entity's components are a list.)
    let with = |bad: bool, find: Ships, sent: Option<(&mut Value, &str)>| {
        let mut b = g.bundle.clone();
        let mut data = b["gameData"].take();
        data["Weapon"]["nova:900"] = data["Weapon"]["nova:128"].clone();
        data["Weapon"]["nova:900"]["id"] = json!("nova:900");
        data["Weapon"]["nova:900"]["submunitions"] = nine_kinds(bad);
        for c in find(&mut b) {
            mount(&mut data, c);
        }
        let mut n = b.to_string().matches("nova:900").count();
        if let Some((inputs, uuid)) = sent {
            let e = ship(inputs, uuid);
            let mut c: Value = e["components"].as_array().unwrap().iter().map(|c| (c[0].as_str().unwrap().to_string(), c[1].clone())).collect();
            if c.get("WeaponsStateComponent").is_none() {
                // (A mission's is sent without what its shïp has: here it says so, but for its guns.)
                let stock = |v: &Value| v["outfits"].as_object().unwrap().iter().map(|(id, n)| json!([id, {"count": n}])).collect::<Value>();
                c["OutfitsStateComponent"] = stock(&data["Ship"][c["Ship"]["id"].as_str().unwrap()]);
                let gun = c["OutfitsStateComponent"].as_array().unwrap().iter()
                    .find_map(|o| data["Outfit"][o[0].as_str().unwrap()]["weapons"].as_object()?.keys().next().cloned()).expect("a gun");
                c["WeaponsStateComponent"] = json!([[gun, {}]]);
                mount(&mut data, &mut c);
                c.as_object_mut().unwrap().remove("WeaponsStateComponent");
            } else {
                mount(&mut data, &mut c);
            }
            e["components"] = c.as_object().unwrap().iter().map(|(k, v)| json!([k, v])).collect();
            n += e.to_string().matches("nova:900").count();
        }
        b["gameData"] = data;
        assert!(b.to_string().matches("nova:900").count() + n > 4, "mounted by none");
        load_bundle(&b.to_string())
    };
    // (Of the lead of its flët, no ship of genesis, the shïp is sold with it.)
    let spawned = |bad: bool| {
        let mut b = g.bundle.clone();
        let data = &mut b["gameData"];
        data["Weapon"]["nova:900"] = data["Weapon"]["nova:128"].clone();
        data["Weapon"]["nova:900"]["submunitions"] = nine_kinds(bad);
        data["Outfit"]["nova:900"] = data["Outfit"]["nova:128"].clone();
        for (kind, id) in [("Weapon", "id"), ("Outfit", "id")] {
            data[kind]["nova:900"][id] = json!("nova:900");
        }
        data["Outfit"]["nova:900"]["weapons"] = json!({"nova:900": 1});
        data["Ship"]["nova:130"]["outfits"]["nova:900"] = json!(1);
        load_bundle(&b.to_string())
    };
    assert!(spawned(false).is_ok(), "{:?}", spawned(false).err());
    let e = spawned(true).err().expect("a spawner's: loaded");
    assert!(e.contains("unsupported") && e.contains("a flët's lead nova:130"), "{e}");

    for (what, uuid) in [("an entrant's", "bea"), ("a mission ship's", "ann-m0")] {
        for bad in [false, true] {
            let mut inputs = g.inputs.clone();
            let mut s = with(bad, |_| Vec::new(), Some((&mut inputs, uuid))).unwrap_or_else(|e| panic!("{what}: {e}"));
            // (A tick has inputs for a puppet too, other ones each: they are done.)
            inputs["ships"] = json!(["v0"]);
            inputs["frames"] = (0..210).map(|t| json!([[1 - t % 3, 1, 0, 0, -1]])).collect();
            let log = InputLog::from_json(&inputs.to_string(), &mut s.data).unwrap();
            let mut refused = 0;
            for t in 0..210 {
                let before = s.world.snapshot();
                for d in log.apply(&mut s.world, &s.data, t).unwrap() {
                    assert!(d.why.contains("unsupported") || d.because_of.is_some(), "{what}: {d:?}");
                    refused += d.because_of.is_none() as usize;
                }
                sim::try_step(&mut s.world, &s.data, &before).unwrap();
            }
            assert_eq!(refused, bad as usize, "{what}");
        }
    }
}

/// Whoever boards a prize that still has its gift, as a save may bring one, gets it: so what it mounts is looked at as the prize comes.
#[test]
fn a_prize_with_a_gift() {
    let g = fixture::good("pilot_derelicts");
    for bad in [false, true] {
        let mut b = g.bundle.clone();
        let data = &mut b["gameData"];
        for (kind, from) in [("Weapon", "nova:128"), ("Outfit", "nova:128")] {
            data[kind]["nova:900"] = data[kind][from].clone();
            data[kind]["nova:900"]["id"] = json!("nova:900");
        }
        data["Weapon"]["nova:900"]["submunitions"] = nine_kinds(bad);
        data["Outfit"]["nova:900"]["weapons"] = json!({"nova:900": 1});
        let mut inputs = g.inputs.clone();
        let c = ship(&mut inputs, "ann-m0")["components"].as_array_mut().unwrap();
        c.push(json!(["PersComponent", { "id": "nova:999", "name": "Somebody Else", "subtitle": "" }]));
        c.push(json!(["Booty", { "credits": 5, "grant": { "outfits": ["nova:900"], "count": 1, "chance": 100 } }]));
        let said = brought(&b, &inputs);
        assert!(if bad { said.len() == 1 && said[0].1.contains("a përs' gift") } else { said.is_empty() }, "{said:?}");
    }
}

/// A prize may have an id that the room has yet to give to traffic or a fighter; one of a shot or a rock no ship ever had (`limits::check_id`).
/// So it is with a ship that a room is loaded with; and no rock may be there before its number.
#[test]
fn an_id_that_no_ship_can_have() {
    let g = fixture::good("pilot_derelicts");
    let system = g.bundle["instance"].as_str().unwrap();
    let named = |v: &Value, from: &str, to: &str| serde_json::from_str::<Value>(&v.to_string().replace(&format!("\"{from}\""), &format!("\"{to}\""))).unwrap();
    let there = g.bundle["genesis"]["entities"].as_array().unwrap().iter().find(|e| e["components"].get("NpcComponent").is_some()).unwrap()["uuid"].as_str().unwrap();
    for (kind, bad) in [("npc", false), ("bay:p-ann", false), ("bay:sim", false), ("projectile", true), ("beam", true), ("blast", true), ("shipExplosion", true),
        ("asteroid", true), ("debris", true), ("entity", true)] {
        let id = format!("{system}:{kind}:70000");
        let said = brought(&g.bundle, &named(&g.inputs, "ann-m0", &id));
        assert!(if bad { said.len() == 1 && said[0].1.contains("has an id that this room gives") } else { said.is_empty() }, "{id}: {said:?}");
        let loaded = load_bundle(&named(&g.bundle, there, &id).to_string()).map(|_| ());
        assert!(if bad { loaded.as_ref().is_err_and(|e| e.contains("has an id that this room gives")) } else { loaded.is_ok() }, "{id}: {loaded:?}");
    }
    // Of another system it is a name like any other.
    assert!(brought(&g.bundle, &named(&g.inputs, "ann-m0", "nova:999:projectile:4")).is_empty());
}

/// A pilot's own ship has none of the ids that the room gives, also none that it gives to a ship: at the load, and by a record.
#[test]
fn a_pilot_under_an_id_of_the_rooms() {
    let named = |v: &Value, from: &str, to: &str| serde_json::from_str::<Value>(&v.to_string().replace(&format!("\"{from}\""), &format!("\"{to}\""))).unwrap();
    let (there, comes) = (fixture::good("mission_accept"), fixture::good("player_arrive"));
    let pilot = |b: &Value| b["genesis"]["entities"].as_array().unwrap().iter().find(|e| e["components"].get("ControlledBy").is_some()).unwrap()["uuid"].as_str().unwrap().to_string();
    for kind in ["npc", "bay:p-ann", "bay:sim"] {
        let id = |b: &Value| format!("{}:{kind}:70000", b["instance"].as_str().unwrap());
        let loaded = load_bundle(&named(&there.bundle, &pilot(&there.bundle), &id(&there.bundle)).to_string()).map(|_| ());
        assert!(loaded.as_ref().is_err_and(|e| e.contains("a pilot is in the ship")), "{kind}: {loaded:?}");
        let said = brought(&comes.bundle, &named(&comes.inputs, "fresh", &id(&comes.bundle)));
        assert!(said.iter().any(|s| s.1.contains("a pilot is in the ship")), "{kind}: {said:?}");
    }
}

/// `n` ships of ann's mission nova:128, each also in its list if `listed`, among what
/// is in `mission_leaves`.
fn special_ships(n: usize, listed: bool) -> (Value, usize) {
    let mut b = fixture::good("mission_leaves").bundle;
    let all = b["genesis"]["entities"].as_array_mut().unwrap();
    let one = all.iter().find(|e| e["uuid"] == "g1").unwrap().clone();
    let ann = all.iter_mut().find(|e| e["uuid"] == "ann").unwrap();
    let missions = ann["components"]["Missions"].as_array_mut().unwrap();
    let count = |m: &Value| m[1]["shipObjective"]["live"].as_array().map_or(0, |l| l.len());
    let had: usize = missions.iter().map(count).sum();
    let live = missions[0][1]["shipObjective"]["live"].as_array_mut().unwrap();
    let names: Vec<Value> = (had..n).map(|k| json!(format!("more{k}"))).collect();
    if listed {
        live.extend(names.iter().map(|u| json!([u, {"observed": true}])));
    }
    for (k, u) in names.iter().enumerate() {
        let mut e = one.clone();
        e["uuid"] = u.clone();
        e["components"]["MovementState"]["position"]["x"] = json!((8000 - 40 * k as i64).rem_euclid(20_000) - 10_000);
        all.push(e);
    }
    b["order"].as_array_mut().unwrap().extend(names);
    (b, had)
}

/// No number of special ships is too many: with the bundle, in the room only or in the
/// missions' lists too, or with an input.
#[test]
fn any_number_of_special_ships() {
    for listed in [true, false] {
        for n in [70, 127, 128, 129, 300] {
            let (b, had) = special_ships(n, listed);
            assert!(had > 0 && had < 60);
            let mut s = load_bundle(&b.to_string()).unwrap_or_else(|e| panic!("{n}, listed: {listed}: {e}"));
            let quiet = InputLog::from_json(&log(json!([]), 99), &mut s.data).unwrap();
            run(&mut s.world, &s.data, &quiet, 0..30);
            // One more mission, which lists two ships that never come.
            let more = json!([["nova:900", {"acceptedDay": 0,
                "acceptedAt": "planet nova:128", "cargoType": -1, "cargoQty": 0, "cargoLoaded": false, "travelDone": false,
                "id": "nova:900", "travelPlanet": null, "returnPlanet": null, "deadlineDay": null,
                "shipObjective": {"goal": 3, "systemId": null, "shipStart": 0, "behavior": -1, "dudeId": "nova:128", "total": 2,
                "satisfied": 0, "complete": false, "failed": false, "shipDonePending": false, "live": [["one more", {}], ["two", {}]]}}]]);
            let more = json!({"ships": [], "frames": [], "records": [{"tick": 0, "peerId": "p-ann", "seq": 1000,
                "inputs": [effects("missionsStarted", more)]}]}).to_string();
            let tracked = |w: &sim::world::World| {
                let ann = w.entities.iter().find_map(|e| w.group::<sim::systems::missions::MissionState>(&e.c)?.log.as_ref());
                ann.unwrap().live.len()
            };
            let (before, there) = (s.world.snapshot(), tracked(&s.world));
            assert_eq!(there, n, "listed: {listed}");
            InputLog::from_json(&more, &mut s.data).unwrap().apply(&mut s.world, &s.data, 0).unwrap();
            assert_eq!((tracked(&s.world), s.world.check_lists()), (n + 2, Ok(())));
            assert_eq!(sim::try_step(&mut s.world, &s.data, &before), Ok(()));
            assert_eq!((tracked(&s.world), s.world.check_lists()), (n, Ok(())), "the two never came, and are gone");
            let want = run(&mut s.world, &s.data, &quiet, 30..60);
            s.world.restore_from(&before);
            InputLog::from_json(&more, &mut s.data).unwrap().apply(&mut s.world, &s.data, 0).unwrap();
            assert_eq!(sim::try_step(&mut s.world, &s.data, &before), Ok(()));
            assert_eq!(run(&mut s.world, &s.data, &quiet, 30..60), want);
        }
    }
}

/// A ship nobody could disable, below the stage whose provider would help.
#[test]
fn a_ship_without_a_repair_system_or_the_lack_of_one() {
    let g = fixture::good("submunitions");
    let ships = g.bundle["genesis"]["entities"].as_array().unwrap().len();
    for k in 0..ships {
        let mut b = g.bundle.clone();
        let c = b["genesis"]["entities"][k]["components"].as_object_mut().unwrap();
        if c.remove("RepairComponent").is_some() {
            let e = load_bundle(&b.to_string()).err().unwrap_or_else(|| panic!("ship {k}: loaded"));
            assert!(e.contains("RepairComponent"), "{e}");
        }
    }
}

/// A component that would be lost without a word is refused by its name (sim::known):
/// on every kind of ship of a bundle, and in a record that sends one its bundle is without.
#[test]
fn what_would_be_lost() {
    let g = fixture::good("pilot_derelicts");
    let lost = [("NoSuchComponent", json!(1)), ("PendingEscorts", json!([]))];
    let refused = |b: &Value, name: &str, whose: &str| {
        let e = load_bundle(&b.to_string()).err().unwrap_or_else(|| panic!("{name} on {whose}: loaded"));
        assert!(e.contains(name) && e.contains("unsupported"), "{name} on {whose}: {e}");
    };
    // (That a good one loads is what all the other tests begin with.)
    let templates = |t: &str| g.ts[t].as_object().unwrap().keys().next().unwrap().clone();
    let (sp, ft) = (templates("spawnTemplates"), templates("fighterTemplates"));
    for (name, value) in &lost {
        let plant = |c: &mut Value| { c.as_object_mut().unwrap().insert(name.to_string(), value.clone()); };
        // What TypeScript made of the ships is for the check of the engine's, which says so.
        for half in ["derived", "provided"] {
            for at in [["spawnTemplates", &sp], ["fighterTemplates", &ft]] {
                let mut ts = g.ts.clone();
                let v = at.iter().fold(&mut ts, |v, k| &mut v[*k]);
                let mut n = 0;
                each(v, half, &mut |c| { plant(c); n += 1; });
                assert!(n > 0, "{at:?} has no {half}");
                let mut s = load_bundle(&g.bundle.to_string()).unwrap();
                let e = sim::derive_check::check(&ts, &mut s.data).err().unwrap_or_else(|| panic!("{name} on {at:?} {half}: passed"));
                assert!(e.contains(name) && e.contains("unsupported"), "{e}");
            }
        }
        let mut b = g.bundle.clone();
        plant(&mut b["genesis"]["entities"].as_array_mut().unwrap().iter_mut().find(|e| !e["components"]["ShipData"].is_null()).unwrap()["components"]);
        refused(&b, name, "a ship of genesis");
    }
    // What a record sends and TS knows, alone falls with its ship.
    for uuid in ["ann", "ann-m0"] {
        let mut i = g.inputs.clone();
        fixture::unfit(ship(&mut i, uuid));
        let why = brought(&g.bundle, &i);
        assert!(why.len() == 1 && why[0].1.contains(fixture::UNFIT) && why[0].1.contains("unsupported"), "{uuid}: {why:?}");
        // (A name TS has no codec for, it leaves out.)
        let mut i = g.inputs.clone();
        *comp(ship(&mut i, uuid), "NoSuchComponent") = json!(1);
        assert_eq!(brought(&g.bundle, &i), [], "{uuid}");
    }
    // And a field of one that is read: `t.exact` leaves out what others would keep.
    let mut i = g.inputs.clone();
    comp(ship(&mut i, "ann"), "Ship")["colour"] = json!("blue");
    let why = brought(&g.bundle, &i);
    assert!(why.len() == 1 && why[0].1.contains("Ship.colour"), "{why:?}");
}

/// Whatever comes without an input is settled at load, by its name: for each source of such ships one shïp that nobody else has,
/// and that is sold with a wëap that is not ported or an oütf that is not in the data, or that is not there itself. So no tick of
/// the room meets one. (Every kind of wëap: ts_harness/weapon_refusals.mjs.)
#[test]
fn whatever_comes_by_itself_is_settled_at_load() {
    let g = fixture::good("pilot_derelicts");
    const HULL: &str = "nova:950";
    /// Another of its kind, like `of`.
    fn like(b: &mut Value, kind: &str, of: &str, id: &str) {
        let mut v = b["gameData"][kind][of].clone();
        assert!(v.is_object(), "no {kind} {of}");
        v["id"] = json!(id);
        b["gameData"][kind][id] = v;
    }
    fn spawner(b: &mut Value) -> &mut Value {
        b["statics"].as_array_mut().unwrap().iter_mut().find_map(|s| s["components"].get_mut("NpcSpawner")).expect("a spawner")
    }
    fn flet(b: &mut Value) -> &mut Value {
        spawner(b)["entries"].as_array_mut().unwrap().iter_mut().find_map(|e| e.get_mut("fleet")).expect("a flët")
    }
    const BAY: &str = "nova:133";
    type Names = fn(&mut Value) -> &mut Value;
    let sources: [(&str, Names); 10] = [
        ("a düde's", |b| &mut spawner(b)["entries"][0]["dude"]["ships"][1]["id"]),
        ("a flët's lead", |b| &mut flet(b)["leadShip"]),
        ("a flët's escort", |b| &mut flet(b)["escorts"][0]["id"]),
        ("a përs'", |b| &mut spawner(b)["persEntries"][1]["ship"]),
        ("a reinforcement flët's lead", |b| &mut b["encounters"]["reinforcements"]["fleet"]["leadShip"]),
        ("a reinforcement flët's escort", |b| &mut b["encounters"]["reinforcements"]["fleet"]["escorts"][0]["id"]),
        ("a defence fleet's", |b| &mut b["defenseFleets"].as_object_mut().unwrap().values_mut().next().expect("a fleet")["dude"]["ships"][0]["id"]),
        // (Of a bay that the shïps of the room have.)
        ("a fighter", |b| &mut b["gameData"]["Weapon"][BAY]["shipID"]),
        ("a fighter's fighter", |b| {
            like(b, "Weapon", BAY, "nova:901");
            like(b, "Outfit", "nova:128", "nova:901");
            b["gameData"]["Outfit"]["nova:901"]["weapons"] = json!({"nova:901": 1});
            let fighter = b["gameData"]["Weapon"][BAY]["shipID"].as_str().unwrap().to_string();
            like(b, "Ship", &fighter, "nova:951");
            b["gameData"]["Ship"]["nova:951"]["outfits"]["nova:901"] = json!(1);
            b["gameData"]["Weapon"][BAY]["shipID"] = json!("nova:951");
            &mut b["gameData"]["Weapon"]["nova:901"]["shipID"]
        }),
        ("a përs' gift", |b| {
            like(b, "Weapon", BAY, "nova:901");
            like(b, "Outfit", "nova:128", "nova:901");
            b["gameData"]["Outfit"]["nova:901"]["weapons"] = json!({"nova:901": 1});
            spawner(b)["persEntries"][1]["grant"] = json!({"outfits": ["nova:901"], "count": 1, "chance": 100});
            &mut b["gameData"]["Weapon"]["nova:901"]["shipID"]
        }),
    ];
    let mut wrong = Vec::new();
    for (k, (whose, names)) in sources.into_iter().enumerate() {
        let with = |change: &dyn Fn(&mut Value)| {
            let mut b = g.bundle.clone();
            let was = names(&mut b).as_str().expect("a shïp").to_string();
            like(&mut b, "Ship", &was, HULL);
            *names(&mut b) = json!(HULL);
            like(&mut b, "Weapon", "nova:128", "nova:900");
            like(&mut b, "Outfit", "nova:128", "nova:900");
            b["gameData"]["Outfit"]["nova:900"]["weapons"] = json!({"nova:900": 1});
            b["gameData"]["Ship"][HULL]["outfits"]["nova:900"] = json!(1);
            change(&mut b);
            // (Those with more than one oütf have an order.)
            for ship in [HULL, "nova:951"] {
                if let Some(o) = b["gameData"]["Ship"][ship]["outfits"].as_object() {
                    b["outfitOrder"][ship] = o.keys().cloned().collect();
                }
            }
            load_bundle(&b.to_string()).err()
        };
        if let Some(e) = with(&|_| {}) {
            wrong.push(format!("{whose}, with nothing wrong: {e}"));
        }
        let bad: [(&str, &dyn Fn(&mut Value)); 7] = [
            ("unsupported", &|b| b["gameData"]["Weapon"]["nova:900"]["submunitions"] = nine_kinds(true)),
            ("oütf nova:999 is not in the data", &|b| b["gameData"]["Ship"][HULL]["outfits"]["nova:999"] = json!(1)),
            ("wëap nova:998 is not in the data", &|b| b["gameData"]["Outfit"]["nova:900"]["weapons"] = json!({"nova:998": 1})),
            ("inherentAI null", &|b| { b["gameData"]["Ship"][HULL].as_object_mut().unwrap().remove("inherentAI"); }),
            ("inherentAI 32768", &|b| b["gameData"]["Ship"][HULL]["inherentAI"] = json!(32768)),
            ("inherentAI 2.5", &|b| b["gameData"]["Ship"][HULL]["inherentAI"] = json!(2.5)),
            ("shïp", &|b| { b["gameData"]["Ship"].as_object_mut().unwrap().remove(HULL); }),
        ];
        for (why, change) in bad {
            match with(change) {
                // (Of those that the room's tables name it says whose.)
                Some(e) if e.contains(why) && (k >= 7 || e.contains(whose)) => {}
                e => wrong.push(format!("{whose}, {why}: {e:?}")),
            }
        }
    }
    // And a ship that is there from the start.
    for bad in [false, true] {
        let mut b = g.bundle.clone();
        let mut data = b["gameData"].take();
        data["Weapon"]["nova:900"] = data["Weapon"]["nova:128"].clone();
        data["Weapon"]["nova:900"]["id"] = json!("nova:900");
        data["Weapon"]["nova:900"]["submunitions"] = nine_kinds(bad);
        mount(&mut data, &mut b["genesis"]["entities"].as_array_mut().unwrap().iter_mut()
            .find(|e| e["components"]["WeaponsStateComponent"].is_array()).expect("a ship")["components"]);
        b["gameData"] = data;
        let e = load_bundle(&b.to_string()).err();
        // (With such submunitions its state, too, is another than TS gives it.)
        if e.as_ref().is_some_and(|e| e.contains("nova:900")) != bad {
            wrong.push(format!("a ship of genesis, {bad}: {e:?}"));
        }
    }
    // (And with an oütf aboard whose wëap the data lack, of which its state says nothing: only the look at what it carries finds that.
    // Where there are pilots their stage looks at this too, so also in a room without that stage.)
    for (scene, lacks) in [("pilot_derelicts", false), ("pilot_derelicts", true), ("submunitions", false), ("submunitions", true)] {
        let mut b = fixture::good(scene).bundle;
        like(&mut b, "Outfit", "nova:128", "nova:900");
        b["gameData"]["Outfit"]["nova:900"]["weapons"] = if lacks { json!({"nova:998": 1}) } else { json!({}) };
        b["gameData"]["Outfit"]["nova:900"]["physics"] = json!({});
        let ship = b["genesis"]["entities"].as_array_mut().unwrap().iter_mut().find(|e| e["components"]["OutfitsStateComponent"].is_array()).expect("a ship");
        let uuid = ship["uuid"].as_str().unwrap().to_string();
        ship["components"]["OutfitsStateComponent"].as_array_mut().unwrap().push(json!(["nova:900", {"count": 1}]));
        let e = load_bundle(&b.to_string()).err();
        if e.as_ref().is_some_and(|e| e.contains(&format!("{uuid}: ")) && e.contains("wëap nova:998 is not in the data")) != lacks || !lacks && e.is_some() {
            wrong.push(format!("a ship of genesis, {scene}, its oütf's wëap missing: {lacks}: {e:?}"));
        }
    }
    assert!(wrong.is_empty(), "{wrong:#?}");
}

/// The AI type of a düde, a përs and an NPC of genesis is what the files can hold, a whole number of 16 bits, or it is refused by name: never cut to
/// something else. (Which it is of those: scenes/ai_types.json.)
#[test]
fn an_ai_type_is_not_cut() {
    let g = fixture::good("pilot_derelicts");
    type Place = fn(&mut Value) -> &mut Value;
    fn spawner(b: &mut Value) -> &mut Value {
        b["statics"].as_array_mut().unwrap().iter_mut().find_map(|s| s["components"].get_mut("NpcSpawner")).expect("a spawner")
    }
    let places: [(&str, Place); 3] = [
        ("a düde", |b| &mut spawner(b)["entries"][0]["dude"]["aiType"]),
        ("a përs", |b| &mut spawner(b)["persEntries"][1]["aiType"]),
        ("an NPC", |b| b["genesis"]["entities"].as_array_mut().unwrap().iter_mut().find_map(|e| e["components"].get_mut("NpcComponent")).map(|n| &mut n["aiType"]).expect("an NPC")),
    ];
    for (whose, at) in places {
        for (v, fits) in [(json!(300), true), (json!(32767), true), (json!(-32768), true), (json!(0), true), (json!(32768), false), (json!(65539), false), (json!(3.5), false), (json!(1e300), false),
            (json!("3"), false), (Value::Null, false)] {
            let mut b = g.bundle.clone();
            *at(&mut b) = v.clone();
            let e = load_bundle(&b.to_string()).err();
            assert_eq!(e.is_none(), fits, "{whose} with {v}: {e:?}");
            assert!(e.is_none_or(|e| e.contains("AI type") || e.contains("aiType")), "{whose} with {v}");
        }
    }
}

/// A box adrift has its hull and what it hits from what it is (combat/asteroid_plugin.ts makeDebris): a room in which it says that it hits something else is refused.
#[test]
fn what_a_box_adrift_hits_is_no_choice() {
    let g = fixture::good("asteroid_mining");
    let rock = g.bundle["encounters"]["asteroids"].as_object().unwrap().values().find(|r| r["yieldType"].as_str().is_some_and(|y| !y.is_empty())).expect("a röid with a yield").clone();
    let load = |hits: Value| {
        let mut b = g.bundle.clone();
        b["statics"].as_array_mut().unwrap().push(json!({ "uuid": "a box", "name": format!("{} debris", rock["name"].as_str().unwrap()), "components": {
            "Debris": { "commodity": rock["yieldType"], "expires": 1e6 }, "AnimationComponent": rock["debrisRef"], "ProjectileFireTime": 1, "CollisionHitter": { "hitTypes": hits },
            "MovementState": { "accelerating": 0, "position": { "x": 900, "y": 900 }, "rotation": { "angle": 0 }, "turnBack": false, "turning": 0, "velocity": { "x": 0, "y": 0 } } } }));
        b["order"].as_array_mut().unwrap().push(json!("a box"));
        load_bundle(&b.to_string()).map(|_| ())
    };
    assert_eq!(load(json!(["debris"])), Ok(()));
    for hits in [json!(["normal"]), json!([]), json!(["debris", "normal"])] {
        let e = load(hits.clone()).unwrap_err();
        assert!(e.contains("a box") && e.contains("CollisionHitter"), "{hits}: {e}");
    }
}

/// Nor is another number that the engine keeps as a whole one, or spells out in the text that a draw is made of.
#[test]
fn what_is_kept_whole_comes_whole() {
    let g = fixture::good("mission_accept");
    type Put = fn(&mut Value, Value);
    fn first<'a>(b: &'a mut Value, with: &str, without: &str) -> &'a mut Value {
        b["genesis"]["entities"].as_array_mut().unwrap().iter_mut().map(|e| &mut e["components"])
            .find(|c| c.get(with).is_some() && c.get(without).is_none()).unwrap_or_else(|| panic!("nobody with {with}"))
    }
    let puts: [(&str, Put); 4] = [
        ("time.frame", |b, v| b["genesis"]["time"]["frame"] = v),
        ("SystemVisit", |b, v| first(b, "ControlledBy", "-")["SystemVisit"] = v),
        ("FuelHaggle", |b, v| first(b, "NpcComponent", "ControlledBy")["FuelHaggle"] = json!([["ann", {"asks": v, "countered": false}]])),
        ("MercyHaggle", |b, v| first(b, "NpcComponent", "ControlledBy")["MercyHaggle"] = json!([["ann", {"asks": 1, "channel": v, "countered": false}]])),
    ];
    for (what, put) in puts {
        for (v, fits) in [(json!(3), true), (json!(1.5), false)] {
            let mut b = g.bundle.clone();
            put(&mut b, v);
            let e = load_bundle(&b.to_string()).err();
            assert!(e.is_none() == fits && e.as_ref().is_none_or(|e| e.contains(what)), "{what}: {e:?}");
        }
    }
}

/// A bundle from before the engine made these ships itself is not half read: it says what it is and what to do.
#[test]
fn an_old_bundle() {
    let g = fixture::good("pilot_derelicts");
    for (at, list) in [("travel", "spawnTemplates"), ("travel", "fighterTemplates"), ("", "added"), ("", "missionShips")] {
        let mut b = g.bundle.clone();
        *(if at.is_empty() { &mut b[list] } else { &mut b[at][list] }) = g.ts[list].clone();
        let e = load_bundle(&b.to_string()).err().unwrap_or_else(|| panic!("with {list}: loaded"));
        assert!(e.contains("an old one") && e.contains(list) && e.contains("split_bundle"), "{e}");
    }
}

/// A room is given in one of two ways, and never in both.
#[test]
fn a_baseline_and_a_genesis() {
    let g = fixture::good("pilot_derelicts");
    for left in ["genesis", "statics", "order"] {
        let mut b = g.bundle.clone();
        b["baseline"] = json!({ "tick": 1, "entities": [], "singleton": [], "resources": [b["genesis"]["time"], b["genesis"]["rng"], b["genesis"]["idCounter"]] });
        for k in ["genesis", "statics", "order"].iter().filter(|k| **k != left) {
            b.as_object_mut().unwrap().remove(*k);
        }
        let e = load_bundle(&b.to_string()).err().unwrap_or_else(|| panic!("with {left}: loaded"));
        assert!(e.contains(&format!("a baseline and {left}")), "{e}");
    }
}

/// TS makes no stellar without its data and no rock without its picture: such a room is refused as it is loaded, and not in its first step.
#[test]
fn a_thing_without_what_it_is_made_with() {
    let said = |scene: &str, kind: &str, gone: &[&str]| {
        let mut b = fixture::good(scene).bundle;
        // (An armed one is refused for its guns' sake.)
        let one = b["statics"].as_array_mut().unwrap().iter_mut().find(|s| s["components"][kind].is_object() && s["components"]["WeaponsStateComponent"].is_null()).unwrap();
        for k in gone { one["components"].as_object_mut().unwrap().remove(*k).unwrap(); }
        load_bundle(&b.to_string()).err().unwrap_or_default()
    };
    let (stepped, unstepped) = (["PlanetData", "AnimationComponent"], ["PlanetData", "AnimationComponent", "ProjectileFireTime"]);
    for gone in [&stepped[..], &unstepped] {
        assert!(said("pilot_derelicts", "Planet", gone).contains("a Planet without PlanetData"), "{gone:?}");
    }
    assert!(said("pilot_derelicts", "Planet", &["PlanetData"]).contains("an AnimationComponent without PlanetData"));
    assert!(said("asteroid_mining", "Asteroid", &["AnimationComponent"]).contains("a rock without AnimationComponent"));
    assert_eq!(said("asteroid_mining", "Asteroid", &[]), "");
    // (A baseline has it as a list.)
    let mut b = fixture::good("join_tractor").bundle;
    let has = |e: &serde_json::Value, k: &str| e["components"].as_array().unwrap().iter().any(|c| c[0] == k);
    let rock = b["baseline"]["entities"].as_array_mut().unwrap().iter_mut().find(|e| has(e, "Asteroid")).unwrap();
    rock["components"].as_array_mut().unwrap().retain(|c| c[0] != "AnimationComponent");
    assert!(load_bundle(&b.to_string()).err().unwrap_or_default().contains("a rock without AnimationComponent"));
}

/// The first step gives a stellar its clock, its picture and the state of its guns, whichever of them it is without.
#[test]
fn a_stellar_that_nobody_has_stepped() {
    let g = fixture::good("pilot_derelicts");
    let planet = g.bundle["statics"].as_array().unwrap().iter().position(|s| s["components"]["PlanetData"].is_object()).unwrap();
    let digests = |gone: &[&str]| {
        let mut b = g.bundle.clone();
        for k in gone { b["statics"][planet]["components"].as_object_mut().unwrap().remove(*k).unwrap(); }
        let mut s = load_bundle(&b.to_string()).unwrap();
        let before = sim::digest::digest(&s.world, &s.data);
        sim::step_raw(&mut s.world, &s.data);
        assert!(s.world.entities.iter().all(|e| e.c.create_time.is_some()));
        (before, sim::digest::digest(&s.world, &s.data))
    };
    let whole = digests(&[]);
    let (before, after) = digests(&["AnimationComponent"]);
    assert!(before != whole.0 && after == whole.1);
    // (Its clock is another then: that of this step.)
    let (before, after) = digests(&["ProjectileFireTime"]);
    assert!(before != whole.0 && after != whole.1);
    assert_eq!(digests(&["AnimationComponent", "ProjectileFireTime"]).1, after);
    // An armed one has no WeaponsComponent before that step, which no digest tells.
    let mut b = fixture::good("player_tribute").bundle.clone();
    let armed = |b: &mut serde_json::Value| b["statics"].as_array_mut().unwrap().iter_mut().filter(|s| s["components"]["WeaponsStateComponent"].is_array()).map(|s| {
        for k in ["AnimationComponent", "ProjectileFireTime", "WeaponsComponent"] { s["components"].as_object_mut().unwrap().remove(k).unwrap(); }
    }).count();
    assert!(armed(&mut b) > 0);
    let mut s = load_bundle(&b.to_string()).unwrap();
    let guns = |w: &sim::world::World| w.entities.iter().filter(|e| e.c.ship.is_none()).filter_map(|e| e.c.parts).map(|h| w.ship_parts.get(h).weapons_local.is_some()).collect::<Vec<_>>();
    let before = guns(&s.world);
    assert!(!before.is_empty() && before.iter().all(|g| !g), "{before:?}");
    sim::step_raw(&mut s.world, &s.data);
    assert!(guns(&s.world).iter().all(|g| *g));
}

/// The whole bundle, or what the load takes apart of it, is a text, a number, a flag, null or a list: refused, as anything else that is wrong. (An index into a
/// `&mut Value` that is no object is a panic.) So of a dump, which has a genesis.
#[test]
fn what_should_be_an_object_and_is_none() {
    let genesis = fixture::good("pilot_derelicts").bundle.clone();
    let mut baseline = genesis.clone();
    baseline["baseline"] = json!({ "tick": genesis["genesis"]["time"]["frame"], "singleton": [], "resources": [genesis["genesis"]["time"], genesis["genesis"]["rng"], genesis["genesis"]["idCounter"]],
        "entities": [{ "uuid": "x", "name": "x", "components": [["DecoyTargetComponent", { "weight": 1 }, "wire"]] }] });
    for k in ["genesis", "statics", "order"] {
        baseline.as_object_mut().unwrap().remove(k);
    }
    let kinds = [json!("text"), json!(5), json!(-0.5), json!(true), json!(false), json!(null), json!([]), json!([1]), json!([["Shield", 1, "wire"]])];
    let (no_list, mut wrong) = ("the baseline's entities are no list", Vec::new());
    for (whole, dump, path, why) in [(&baseline, false, "", "it has no `rules`"), (&baseline, false, "/gameData", ""), (&baseline, false, "/baseline", no_list), (&baseline, false, "/baseline/entities/0", "an entity without uuid"),
        (&baseline, false, "/baseline/entities/0/components", ""), (&baseline, false, "/baseline/singleton", ""),
        (&genesis, false, "", "it has no `rules`"), (&genesis, false, "/genesis", "genesis"), (&genesis, false, "/genesis/entities", ""), (&genesis, false, "/genesis/entities/0", ""), (&genesis, false, "/genesis/entities/0/components", ""),
        (&genesis, true, "", "it has no `rules`"), (&genesis, true, "/gameData", ""), (&genesis, true, "/genesis", "genesis.entities"), (&genesis, true, "/genesis/entities", ""), (&genesis, true, "/genesis/entities/0", ""), (&genesis, true, "/genesis/entities/0/components", "")] {
        for v in &kinds {
            let mut b = whole.clone();
            *b.pointer_mut(path).unwrap() = v.clone();
            let said = if dump { sim::scene::load_dump(&b.to_string()) } else { load_bundle(&b.to_string()) }.err();
            // (No entities at all, or one with nothing, is a room too.)
            if v == &json!([]) && ["/baseline/singleton", "/baseline/entities/0/components", "/genesis/entities"].contains(&path) {
                continue;
            }
            if !said.as_ref().is_some_and(|s| s.contains(why)) {
                wrong.push(format!("{path} {v}, dump {dump}: {}", said.unwrap_or("loaded".into())));
            }
        }
    }
    assert!(wrong.is_empty(), "{}", wrong.join("\n"));
}

/// Whatever ends a load, all that was found wrong with an entity before is told with it.
#[test]
fn every_reason_is_given() {
    let g = fixture::good("pilot_derelicts");
    let mut b = g.bundle.clone();
    b["baseline"] = json!({ "tick": b["genesis"]["time"]["frame"], "singleton": [], "resources": [b["genesis"]["time"], b["genesis"]["rng"], b["genesis"]["idCounter"]],
        "entities": [{ "uuid": "x", "name": "x", "components": [["Dance", 1, "wire"]] }] });
    b["planets"] = json!({});
    b["fixedDeltaMs"] = json!(0);
    for k in ["genesis", "statics", "order"] {
        b.as_object_mut().unwrap().remove(k);
    }
    let said = load_bundle(&b.to_string()).err().expect("loaded");
    assert!(said.lines().count() == 2 && said.starts_with("x has Dance") && said.contains("a tick of 0 ms"), "{said}");
    // (Past the most that is told: what ended it is the last line still.)
    b["baseline"]["entities"] = (0..300).map(|n| json!({ "uuid": format!("x{n}"), "name": "x", "components": [["Dance", 1, "wire"]] })).collect();
    let said = load_bundle(&b.to_string()).err().expect("loaded");
    assert!(said.starts_with("x0 has Dance") && said.contains("\nand 101 more") && said.lines().last().unwrap().contains("a tick of 0 ms"), "{said}");
    // A number that nothing can work with, and by whom.
    for n in [2, 7] {
        b["baseline"]["entities"][n]["components"][0][1] = json!(1e300);
    }
    let said = load_bundle(&b.to_string()).err().expect("loaded");
    assert!(said.lines().count() == 2 && said.starts_with("x2: components.Dance is") && said.lines().last().unwrap().starts_with("x7: components.Dance is"), "{said}");
    // One thing or the other, before a spöb's own are looked up.
    b["baseline"]["entities"] = json!([{ "uuid": "x", "name": "x", "components": [["Planet", { "id": "nova:128" }, "serializer"], ["RoomSpeed", { "speed": 2 }, "serializer"]] }]);
    let said = load_bundle(&b.to_string()).err().expect("loaded");
    assert!(said.contains("Planet and RoomSpeed") && !said.contains("planets"), "{said}");
    // The last check there is, of each ship.
    let mut b = g.bundle.clone();
    let mut n = 0;
    // (Of a pilot it is said earlier, which ends the load before that.)
    for e in b["genesis"]["entities"].as_array_mut().unwrap().iter_mut().filter(|e| e["components"].get("ControlledBy").is_none()) {
        e["components"]["Dance"] = json!(1);
        n += 1;
    }
    let said = load_bundle(&b.to_string()).err().expect("loaded");
    assert!(n > 1 && said.lines().count() == n && said.lines().all(|l| l.contains(" has Dance")), "{said}");
}

/// A room's own thing that is two of them, as no TS makes one.
#[test]
fn one_thing_or_the_other() {
    let g = fixture::good("pilot_derelicts");
    for (name, value) in [("Asteroid", json!({ "health": 5, "id": "nova:128" })), ("ReinforcementCall", json!({ "arriveAt": 900, "caller": "a", "victim": "b" }))] {
        let mut b = g.bundle.clone();
        let stellar = b["statics"].as_array_mut().unwrap().iter_mut().find(|s| s["components"]["Planet"].is_object()).unwrap();
        stellar["components"][name] = value;
        let e = load_bundle(&b.to_string()).err().unwrap_or_else(|| panic!("a stellar with {name}: loaded"));
        assert!(e.contains(&format!("Planet and {name}")), "{e}");
    }
}

/// What the room holds in mid-play and no genesis has: read, or refused if play cannot leave it.
#[test]
fn what_the_room_holds_in_mid_play() {
    let g = fixture::good("pilot_derelicts");
    let load = |change: &dyn Fn(&mut Vec<Value>)| {
        let mut b = g.bundle.clone();
        // (The second of its entries is for whom no pilot can hurt.)
        spawner(b["statics"].as_array_mut().unwrap())["entries"][1]["dude"]["immuneToPlayer"] = json!(true);
        if let Some(order) = b.as_object_mut().unwrap().remove("order") {
            assert!(order.is_array());
        }
        change(b["statics"].as_array_mut().unwrap());
        load_bundle(&b.to_string()).map(|s| sim::digest::digest_tokens(&s.world, &s.data))
    };
    fn spawner(all: &mut [Value]) -> &mut Value {
        all.iter_mut().find_map(|s| s["components"].get_mut("NpcSpawner")).unwrap()
    }
    let speed = |uuid: &str, v: Value| json!({ "uuid": uuid, "name": "room speed", "components": { "RoomSpeed": v } });
    let plain = load(&|_| ()).unwrap();
    assert_ne!(load(&|all| all.push(speed("room speed", json!({ "speed": 2 })))).unwrap(), plain);
    for (uuid, v, why) in [("room speed", json!({ "speed": 3 }), "RoomSpeed.speed 3"), ("another", json!({ "speed": 2 }), "world entity another has RoomSpeed")] {
        let e = load(&|all| all.push(speed(uuid, v.clone()))).expect_err(why);
        assert!(e.contains(why), "{e}");
    }

    // Where a wormhole leads.
    let window = |kind: &str, ends: Value, to: Value| load(&|all| {
        let c = &mut all.iter_mut().find(|s| s["components"]["Planet"].is_object()).unwrap()["components"];
        c["PlanetData"]["gate"] = json!({ "kind": kind, "destinations": ends, "emergenceAngle": null });
        c["WormholeWindow"] = json!({ "destinationSpob": to, "randomDraw": 0.5, "until": 5000 });
    });
    let none = window("wormhole", json!([]), json!(null)).unwrap();
    assert_ne!(window("wormhole", json!(["nova:136", "nova:131"]), json!("nova:131")).unwrap(), none);
    for (kind, ends, to, why) in [("wormhole", json!(["nova:131"]), json!("nova:130"), "does not lead"), ("wormhole", json!(["nova:131"]), json!(null), "does not lead"),
        ("wormhole", json!([]), json!("nova:131"), "does not lead"), ("hypergate", json!(["nova:131"]), json!("nova:131"), "no wormhole")] {
        let e = window(kind, ends, to).expect_err(why);
        assert!(e.starts_with("planet ") && e.contains(why), "{e}");
    }

    // Who is on the way out of a gate: each as the entry says that it was drawn from.
    let staged = |list: Vec<Value>| load(&move |all| spawner(all)["gateArrivals"] = list.clone().into());
    let one = json!({ "gate": "planet nova:129", "emergeAt": 700, "heading": 1.5, "ship": "nova:132", "dude": { "aiType": 1, "govt": "nova:131", "booty": 3 } });
    let two = json!({ "gate": "planet nova:128", "emergeAt": 900, "heading": 2.5, "ship": "nova:129", "dude": { "aiType": 3, "govt": "nova:128", "immuneToPlayer": true } });
    let both = staged(vec![one.clone(), two.clone()]).unwrap();
    assert!(both != plain && both != staged(vec![two.clone(), one.clone()]).unwrap() && both != staged(vec![one.clone()]).unwrap());
    let but = |a: &Value, path: &str, v: Value| {
        let mut a = a.clone();
        *a.pointer_mut(path).unwrap() = v;
        a
    };
    let mut fleet = one.clone();
    fleet["fleet"] = json!({ "leadShip": "nova:132", "escorts": [], "govt": null });
    let mut alone = fleet.clone();
    alone.as_object_mut().unwrap().remove("dude");
    for bad in [but(&one, "/ship", json!("nova:129")), but(&one, "/dude/aiType", json!(2)), but(&one, "/dude/govt", json!(null)), but(&one, "/dude/booty", json!(4)), but(&one, "/dude", json!({ "aiType": 1, "govt": "nova:131" })),
        but(&two, "/dude/immuneToPlayer", json!(false)), but(&two, "/dude", json!({ "aiType": 3, "govt": "nova:128" })), fleet, alone] {
        let e = staged(vec![two.clone(), bad]).expect_err("another's");
        assert!(e.contains("NpcSpawner.gateArrivals") && e.contains("none of the spawner's entries"), "{e}");
    }
    // (Three more can come before the first is out: limits.rs.)
    assert!(staged(vec![one.clone(); 5]).is_ok());
    for n in [6, 8, 9, 300] {
        let e = staged(vec![one.clone(); n]).expect_err("too many");
        assert!(e.contains("gate arrivals staged"), "{n}: {e}");
    }
}

/// What a ship can have in mid-play, and no genesis.
#[test]
fn what_a_ship_has_in_mid_play() {
    let g = fixture::good("mission_accept");
    let load = |uuid: &str, put: &[(&str, Value)]| {
        let mut b = g.bundle.clone();
        let e = b["genesis"]["entities"].as_array_mut().unwrap().iter_mut().find(|e| e["uuid"] == uuid).unwrap();
        for (k, v) in put {
            e["components"][*k] = v.clone();
        }
        load_bundle(&b.to_string())
    };
    let who = |s: &sim::scene::Scene, uuid: &str| s.world.index_of(s.data.parse_uuid(uuid).unwrap()).unwrap();
    // Keys and stick are a pilot's.
    let s = load("ann", &[("ShipControlState", json!([["accelerate", "start"], ["firePrimary", true], ["turnLeft", "repeat"], ["reverse", false]])), ("AnalogControl", json!({ "heading": null, "throttle": 0.5 }))]).unwrap();
    let p = s.world.group::<sim::groups::PlayerState>(&s.world.entities[who(&s, "ann")].c).unwrap();
    use sim::systems::player::key;
    let keys = p.controls.unwrap();
    assert!(keys.started(key::ACCELERATE) && keys.down == key::ACCELERATE | key::FIRE_PRIMARY | key::TURN_LEFT && keys.start == key::ACCELERATE);
    assert_eq!(p.analog.map(|a| (a.heading, a.throttle)), Some((None, Some(0.5))));
    assert!(load("ann", &[("ShipControlState", json!([]))]).is_ok());
    let s = load("n0", &[("ShipExplodingComponent", json!(1234.5)), ("HyperspaceArrival", json!({ "at": 5 })), ("ShipOfferSpentComponent", json!({ "missionId": "nova:140" }))]).unwrap();
    assert_eq!(s.world.entities[who(&s, "n0")].c.exploding, Some(1234.5));
    let home = [("ReturnComponent", json!(true)), ("CollectableEscort", json!(true)), ("CollisionHitter", json!({ "hitTypes": ["return_escorts"] }))];
    // (The hull that hurts is made here; a dump of TS's joiner has it, and must have it of the same ships.)
    for (put, hull) in [(&home[..], true), (&home[..], false), (&home[2..], true), (&home[2..], false)] {
        let mut b = g.bundle.clone();
        let c = &mut b["genesis"]["entities"].as_array_mut().unwrap().iter_mut().find(|e| e["uuid"] == "n0").unwrap()["components"];
        put.iter().for_each(|(k, v)| c[*k] = v.clone());
        if hull {
            c["HurtboxHullComponent"] = json!({});
        }
        let said = sim::scene::load_dump(&b.to_string()).err().unwrap_or_default();
        assert_eq!(said.contains("a HurtboxHullComponent"), hull != (put.len() == 3), "{put:?} {hull}: {said}");
        assert!(load_bundle(&b.to_string()).is_err() == hull);
    }
    // (Flying home no more: it hits nobody, for a hitter without a hull does not.)
    for (put, hull) in [(&home[..], true), (&home[2..], false), (&home[..2], false)] {
        let s = load("n0", put).unwrap();
        assert_eq!(s.world.entities[who(&s, "n0")].c.hurtbox.is_some(), hull, "{put:?}");
    }
    for (uuid, name, v, why) in [("n0", "ShipControlState", json!([]), "has ShipControlState"), ("n0", "AnalogControl", json!({ "heading": 1, "throttle": 1 }), "has AnalogControl"),
        ("ann", "ShipControlState", json!([["dance", true]]), "the action \"dance\""), ("ann", "ShipControlState", json!([["accelerate", "stop"]]), "state \"stop\""),
        ("ann", "AnalogControl", json!({ "heading": "1", "throttle": 1 }), "AnalogControl.heading"), ("ann", "ShipExplodingComponent", json!("now"), "ShipExplodingComponent \"now\""),
        ("ann", "ShipOfferSpentComponent", json!({ "missionId": 1 }), "missionId"), ("n0", "ShipOfferSpentComponent", json!({ "missionId": 1 }), "missionId"),
        ("n0", "CollisionHitter", json!({ "hitTypes": ["normal"] }), "CollisionHitter [\"normal\"]"), ("n0", "HyperspaceArrival", json!({ "at": null }), "HyperspaceArrival.at"),
        ("n0", "PersComponent", json!({ "id": "nova:140", "name": "Oda" }), "PersComponent.subtitle")] {
        let e = load(uuid, &[(name, v)]).err().expect(why);
        assert!(e.contains(why), "{e}");
    }
}

/// What flies as somebody joins: each kind loads, and is as its wëap says; what no play can have made of it is refused, by the entity and the component.
#[test]
fn what_is_in_flight() {
    let all = fixture::joins();
    let find = |has: &[&str], not: &[&str]| all.iter().find_map(|g| {
        let list = g.bundle["baseline"]["entities"].as_array().unwrap();
        let of = |e: &Value, n: &str| e["components"].as_array().unwrap().iter().any(|c| c[0] == n);
        list.iter().position(|e| has.iter().all(|n| of(e, n)) && !not.iter().any(|n| of(e, n))).map(|k| (&g.bundle, k))
    }).unwrap_or_else(|| panic!("nothing with {has:?}"));
    // `change`: (its id, its name, its components).
    let load = |(bundle, k): (&Value, usize), change: &dyn Fn(&mut Value)| {
        let mut b = bundle.clone();
        change(&mut b["baseline"]["entities"][k]);
        load_bundle(&b.to_string()).map(|s| sim::digest::digest_tokens(&s.world, &s.data))
    };
    let without = |e: &mut Value, n: &str| e["components"].as_array_mut().unwrap().retain(|c| c[0] != n);
    fn part<'a>(e: &'a mut Value, n: &str) -> &'a mut Value {
        &mut e["components"].as_array_mut().unwrap().iter_mut().find(|c| c[0] == n).unwrap_or_else(|| panic!("no {n}"))[1]
    }
    let more = |e: &mut Value, n: &str, v: Value, by: &str| e["components"].as_array_mut().unwrap().push(json!([n, v, by]));
    // (The first is of a wëap whose shots point defense does not hit: these have nobody's jamming to look at.)
    let (shot, beam, blast) = (find(&["ProjectileData"], &["SubCount", "JamDecisionComponent"]), find(&["BeamData"], &[]), find(&["BlastRadiusComponent"], &[]));
    let (sub, guided, big, hurt) = (find(&["SubCount"], &[]), find(&["JamDecisionComponent"], &[]), find(&["ShipExplosion"], &[]), find(&["ProjectileData", "Armor"], &[]));
    for at in [shot, beam, blast, sub, guided, big, hurt] {
        load(at, &|_| ()).unwrap();
        // One that nobody calls so; one of an id that another kind has; one twice.
        for (id, why) in [("shot", "no room calls one so"), ("nova:128:npc:60004", "no room calls one so"), ("nova:128:asteroid:60004", "no room calls one so")] {
            let e = load(at, &|e| e["uuid"] = json!(id)).unwrap_err();
            assert!(e.contains(why) && e.contains(id), "{e}");
        }
        assert!(load(at, &|e| e["name"] = json!("Somebody Else's")).unwrap_err().contains("Somebody Else's"));
        assert!(load(at, &|e| without(e, "MovementState")).unwrap_err().contains("MovementState"));
        let e = load(at, &|e| more(e, "Fuel", json!({ "current": 1, "max": 2, "min": 0, "recharge": 0 }), "serializer")).unwrap_err();
        assert!(e.contains("has Fuel, which no "), "{e}");
    }
    // What is sent only of one that was hit; nothing hits this one.
    let stat = json!({ "current": 1, "max": 2, "min": 0, "recharge": 0 });
    let e = load(shot, &|e| more(e, "Shield", stat.clone(), "serializer")).unwrap_err();
    assert!(e.contains("has Shield, and point defense does not hit"), "{e}");
    assert_ne!(load(hurt, &|_| ()).unwrap(), load(hurt, &|e| without(e, "Armor")).unwrap(), "a shot that was hit is made whole");
    // Of another kind of wëap, or of none.
    let gun = |(b, k): (&Value, usize), n: &str| part(&mut b["baseline"]["entities"][k].clone(), n)["id"].clone();
    let e = load(beam, &|e| part(e, "BeamData")["id"] = gun(shot, "ProjectileData")).unwrap_err();
    assert!(e.contains("has BeamData"), "{e}");
    let e = load(shot, &|e| part(e, "ProjectileData")["id"] = json!("nova:9999")).unwrap_err();
    assert!(e.contains("has ProjectileData"), "{e}");
    // A clock that is not there is one of the tick just gone.
    for at in [shot, beam, blast] {
        load(at, &|e| without(e, "ProjectileFireTime")).unwrap();
    }
    assert!(load(guided, &|e| *part(e, "JamDecisionComponent") = json!({ "steer": "home" })).unwrap_err().contains("JamDecisionComponent"));
    // How often each wëap may still split.
    let id = part(&mut sub.0["baseline"]["entities"][sub.1].clone(), "SubCount")[0][0].clone();
    load(sub, &|e| *part(e, "SubCount") = json!([[id, 0]])).unwrap();
    for (v, why) in [(json!([[id, 1], [id, 1]]), "SubCount"), (json!([[id, 0.5]]), "SubCount"), (json!([[id, -1]]), "SubCount"), (json!([["nova:9999", 1]]), "nova:9999")] {
        let e = load(sub, &|e| *part(e, "SubCount") = v.clone()).unwrap_err();
        assert!(e.contains(why), "{v}: {e}");
    }
    let wëaps: Vec<Value> = sub.0["gameData"]["Weapon"].as_object().unwrap().keys().take(9).map(|k| json!([k, 1])).collect();
    assert!(wëaps.len() == 9);
    let e = load(sub, &|e| *part(e, "SubCount") = wëaps.clone().into()).unwrap_err();
    assert!(e.contains("more than 8 wëaps in SubCount"), "{e}");
    // A blast: whose it is, and whom it leaves alone.
    let e = load(blast, &|e| *part(e, "BlastIgnoreComponent") = json!(["a", "b"])).unwrap_err();
    assert!(e.contains("passes over one at most"), "{e}");
    for (at, n, f) in [(blast, "BlastComponent", "shield"), (big, "ShipExplosion", "mass")] {
        let e = load(at, &|e| part(e, n)[f] = json!(98765)).unwrap_err();
        assert!(e.contains("blows up like that"), "{n}.{f}: {e}");
    }
    let e = load(blast, &|e| *part(e, "BlastRadiusComponent") = json!(98765)).unwrap_err();
    assert!(e.contains("blows up like that"), "{e}");
    let e = load(blast, &|e| *part(e, "CollisionHitter") = json!({ "hitTypes": ["dance"] })).unwrap_err();
    assert!(e.contains("CollisionHitter"), "{e}");
    assert!(load(blast, &|e| more(e, "ShipExplosion", json!({ "mass": 5 }), "wire")).is_err());
    // A room begins without any.
    let g = fixture::good("mission_accept");
    let mut b = g.bundle.clone();
    let one = json!({ "uuid": "nova:128:projectile:4", "name": "Pulse Blaster", "kind": "projectile", "components": { "ProjectileData": { "id": "nova:128" } } });
    b["genesis"]["entities"].as_array_mut().unwrap().push(one);
    b["order"].as_array_mut().unwrap().push(json!("nova:128:projectile:4"));
    let e = load_bundle(&b.to_string()).err().unwrap();
    assert!(e.contains("nova:128:projectile:4"), "{e}");
    let mut b = g.bundle.clone();
    b["flying"] = json!([]);
    assert!(load_bundle(&b.to_string()).err().unwrap().contains("what is flying"));
}

/// A person whose ship was taken has no Booty any more, and one that was boarded no gift; another's is no person's of this system.
#[test]
fn what_is_left_of_a_person() {
    let g = fixture::good("pilot_derelicts");
    let mut b = g.bundle.clone();
    let cast = b["statics"].as_array_mut().unwrap().iter_mut().find_map(|s| s["components"].get_mut("NpcSpawner")).unwrap()["persEntries"].as_array_mut().unwrap();
    let one = cast.iter_mut().find(|p| p["chance"].as_f64().unwrap() > 0.0).expect("a person who comes");
    one["credits"] = json!(700);
    one["grant"] = json!({ "outfits": ["nova:128"], "count": 1, "chance": 100 });
    let tag = json!({ "id": one["id"], "name": one["name"], "subtitle": one["subtitle"] });
    let load = |tag: &Value, booty: Option<Value>| {
        let mut b = b.clone();
        let e = &mut b["genesis"]["entities"][0];
        e["name"] = tag["name"].clone();
        e["components"]["PersComponent"] = tag.clone();
        e["components"].as_object_mut().unwrap().remove("Booty");
        if let Some(x) = booty {
            e["components"]["Booty"] = x;
        }
        load_bundle(&b.to_string()).map(|s| digest(&s.world, &s.data))
    };
    let grant = json!({ "outfits": ["nova:128"], "count": 1, "chance": 100 });
    let whole = load(&tag, Some(json!({ "credits": 700, "grant": grant }))).unwrap();
    let spent = load(&tag, Some(json!({ "credits": 700 }))).unwrap();
    let taken = load(&tag, None).unwrap();
    assert!(whole != spent && spent != taken && whole != taken);
    let mut other = tag.clone();
    other["id"] = json!("nova:999");
    other["name"] = json!("Somebody Else");
    assert_ne!(load(&other, None).unwrap(), taken);
    // Another Booty than theirs here, or one of somebody whom nobody here knows: a save brings it, and it is read as it stands.
    let mut seen = std::collections::BTreeSet::new();
    for who in [&tag, &other] {
        for booty in [json!({ "credits": 600 }), json!({ "credits": 0 }), json!({ "credits": 700.5, "grant": { "outfits": ["nova:129"], "count": 1, "chance": 100 } })] {
            assert!(seen.insert(load(who, Some(booty)).unwrap()));
        }
    }
    assert_eq!(load(&other, Some(json!({ "credits": 700 }))).unwrap(), load(&other, Some(json!({ "credits": 700.0 }))).unwrap());
    for booty in [json!({ "flags": 3 }), json!({}), json!({ "credits": 7, "flags": 3 }), json!({ "credits": 7, "grant": {} }), json!({ "credits": 7, "grant": { "outfits": ["nova:129"], "count": 1 } }),
        json!({ "credits": 7, "grant": { "outfits": ["nova:129"], "count": 1e9, "chance": 100 } }), json!({ "credits": 7, "grant": { "outfits": ["nova:7777"], "count": 1, "chance": 100 } })] {
        for who in [&tag, &other] {
            let e = load(who, Some(booty.clone())).expect_err("no person's Booty");
            assert!(e.contains("Booty") || e.contains("grant") || e.contains("nova:7777"), "{e}");
        }
    }
}

/// Several of the ships that inputs bring are bad: just those are refused, each with what is wrong with it
/// alone, and the others come in.
#[test]
fn the_unfit_ships_of_a_log() {
    let g = fixture::good("pilot_derelicts");
    let all: Vec<String> = ships(&mut g.inputs.clone()).into_iter().map(|s| s.0).collect();
    assert!(all.len() >= 6 && all.iter().any(|u| u == "ann-m0"), "{all:?}");
    let mut s = load_bundle(&g.bundle.to_string()).unwrap();
    // (Bit k: the k-th is bad, and how depends on it. A number out of all bounds; an unknown component; no entity.)
    for bad in 0..1usize << all.len().min(7) {
        let mut i = g.inputs.clone();
        for (k, (_, e)) in ships(&mut i).into_iter().enumerate().filter(|(k, _)| bad >> k & 1 == 1) {
            match k % 3 {
                0 => comp(e, "MovementState")["position"]["x"] = json!(1e300),
                1 => fixture::unfit(e),
                _ => *comp(e, "Ship") = json!({"id": "nova:9999"}),
            }
        }
        let l = InputLog::from_json(&i.to_string(), &mut s.data).unwrap();
        // (An input that does not decode, or whose numbers no room takes, has no ship to ask.)
        let of: std::collections::BTreeMap<String, String> = l.arrivals().map(|a| (s.data.format_uuid(a.uuid),
            a.refused.clone().unwrap_or(if a.ship.is_some() { String::new() } else { "undecoded".into() }))).collect();
        for (k, uuid) in all.iter().enumerate() {
            let is_bad = bad >> k & 1 == 1;
            let why = of.get(uuid).map_or("none", |w| w);
            assert_eq!(why.is_empty(), !is_bad, "{bad:b}: {uuid}: {why:?}");
            if is_bad && k % 3 == 1 {
                assert!(why.contains(fixture::UNFIT), "{bad:b}: {uuid}: {why:?}");
            }
        }
        assert_eq!(bad == 0, of.len() == all.len() && of.values().all(|w| w.is_empty()));
    }
    // Such a ship may name whom nobody has or knows yet, whether another ship is unfit or not.
    for unfit in [false, true] {
        let mut i = g.inputs.clone();
        let names = [("cy-m0", "nobody"), ("ann-m0", "nova:128:bay:nobody:7")];
        for (uuid, name) in names {
            let e = ship(&mut i, uuid);
            *comp(e, "FiringGroup") = json!({"group": name});
            *comp(e, "TargetComponent") = json!({"target": name});
        }
        if unfit {
            fixture::unfit(ship(&mut i, "ann"));
        }
        let l = InputLog::from_json(&i.to_string(), &mut s.data).unwrap();
        assert_eq!(refusals(&l).len(), unfit as usize);
        for (uuid, name) in names {
            let a = l.arrivals().find(|a| s.data.format_uuid(a.uuid) == uuid).unwrap();
            assert_eq!(s.data.format_uuid(a.ship.as_ref().unwrap().entities[0].c.target.unwrap().unwrap()), name);
        }
    }
    // So may a ship of genesis: who it names may have left.
    let mut b = g.bundle.clone();
    b["genesis"]["entities"][0]["components"]["TargetComponent"] = json!({"target": "nobody"});
    load_bundle(&b.to_string()).unwrap();
    // A gift that is not ported is the room's fault, though no pilot of genesis could get it.
    let mut b = g.bundle.clone();
    let (mut w, mut o) = (b["gameData"]["Weapon"]["nova:128"].clone(), b["gameData"]["Outfit"]["nova:128"].clone());
    (w["id"], w["submunitions"]) = (json!("nova:900"), nine_kinds(true));
    (o["id"], o["weapons"]) = (json!("nova:900"), json!({"nova:900": 1}));
    (b["gameData"]["Weapon"]["nova:900"], b["gameData"]["Outfit"]["nova:900"]) = (w, o);
    let spawner = b["statics"].as_array_mut().unwrap().iter_mut().find(|s| s["components"]["NpcSpawner"].is_object()).unwrap();
    spawner["components"]["NpcSpawner"]["persEntries"][1]["grant"] = json!({"outfits": ["nova:900"], "count": 1, "chance": 100});
    assert!(load_bundle(&b.to_string()).err().unwrap().contains("gift"));
}

/// Each name the engine has heard of, on a pilot who comes in: refused, by that name or with the input, or harmless,
/// or it does something, or TS too leaves it out. (With good values, and against TypeScript: ts_harness/component_sweep.mjs.)
#[test]
fn every_component_is_read_harmless_or_refused() {
    use sim::known::{Of, PASSES, REFUSED};
    let g = fixture::good("player_arrive");
    let there: Vec<String> = ship(&mut g.inputs.clone(), "fresh")["components"].as_array().unwrap().iter().map(|c| c[0].as_str().unwrap().into()).collect();
    let codecs: Value = serde_json::from_str(include_str!("../src/wire_shapes.json")).unwrap();
    let mut s = load_bundle(&g.bundle.to_string()).unwrap();
    let begin = s.world.snapshot();
    // (The state of the ship as it is loaded, and what the room then does.)
    let mut played = |i: &Value| -> Result<((u64, Option<Option<f64>>), Vec<u32>), String> {
        s.world.restore_from(&begin);
        let log = InputLog::from_json(&i.to_string(), &mut s.data).unwrap();
        let a = log.arrivals().next().ok_or("dropped as it is read")?;
        if let Some(why) = &a.refused {
            return Err(why.clone());
        }
        Ok(((sim::state::hash(a.ship.as_ref().ok_or("undecoded")?), a.clock), run(&mut s.world, &s.data, &log, 0..30)))
    };
    let want = played(&g.inputs).unwrap();
    let harmless = |name: &str| PASSES.iter().any(|p| p.0 == Of::Pilots && p.1 == name);
    let (mut read, mut refused, mut left_out) = (0, 0, 0);
    let names = sim::digest::components::COMPONENTS.iter().chain(REFUSED).copied();
    for name in names.filter(|n| !there.iter().any(|t| t == n)) {
        for value in [json!({}), json!([]), json!(null), json!(true)] {
            let mut i = g.inputs.clone();
            *comp(ship(&mut i, "fresh"), name) = value.clone();
            match played(&i) {
                // (Or by what is wrong with the value.)
                Err(_) => refused += 1,
                Ok(d) if codecs.get(name).is_none() => {
                    assert_eq!(d, want, "{name}");
                    left_out += 1;
                }
                Ok(d) if harmless(name) => assert_eq!(d.1, want.1, "{name}"),
                Ok(d) => {
                    assert_ne!(d.0, want.0, "{name}: {value} is lost");
                    read += 1;
                }
            }
        }
    }
    println!("{read} read, {refused} refused, {left_out} left out");
    assert!(read > 0 && refused > 0 && left_out > 0);
}

/// Two peers whose rooms are alike but not their bundles: one still lists a përs who has left, with gifts of
/// as many wëaps as a ship once could have beside its own, the other röids of kinds that never came. Each takes
/// what the other takes.
#[test]
fn what_only_one_bundle_lists_decides_nothing() {
    let g = fixture::good("player_arrive");
    let guns: Vec<String> = g.bundle["gameData"]["Outfit"].as_object().unwrap().iter()
        .filter(|(_, o)| o["weapons"].as_object().is_some_and(|w| !w.is_empty())).map(|(id, _)| id.clone()).collect();
    let mut with_pers = g.bundle.clone();
    let e = with_pers["genesis"]["entities"].as_array_mut().unwrap().iter_mut().find(|e| e["uuid"] == "npc4").unwrap();
    e["components"]["PersComponent"] = json!({"id": "nova:128", "name": "Oda Finch", "subtitle": ""});
    e["components"]["Booty"] = json!({"credits": 0});
    let plain = with_pers.clone();
    // (All that he can give and a load takes.)
    let mut given: Vec<&String> = Vec::new();
    for gun in &guns {
        let mut b = with_pers.clone();
        let e = b["genesis"]["entities"].as_array_mut().unwrap().iter_mut().find(|e| e["uuid"] == "npc4").unwrap();
        given.push(gun);
        e["components"]["Booty"] = json!({"credits": 0, "grant": {"outfits": given, "count": 1, "chance": 100}});
        if load_bundle(&b.to_string()).is_ok() { with_pers = b; } else { given.pop(); }
    }
    // (The one who comes has a gun of his own.)
    assert!(given.len() >= 16, "{} gifts", given.len());
    let mut with_rocks = plain;
    let mut rock = fixture::good("asteroid_mining").bundle["encounters"]["asteroids"]["nova:128"].clone();
    rock["fragments"] = json!([]);
    for k in 0..80 {
        with_rocks["encounters"]["asteroids"][format!("nova:{}", 900 + k)] = rock.clone();
    }
    // He leaves before anybody comes.
    let mut inputs = g.inputs.clone();
    let all = inputs["records"].as_array_mut().unwrap();
    all.retain(|r| r["tick"].as_u64().unwrap() > 3);
    all.push(json!({"tick": 3, "peerId": "server", "seq": 0, "inputs": [{"kind": "removeEntity", "uuid": "npc4"}]}));
    all.sort_by_key(|r| r["tick"].as_u64());
    let mut said = Vec::new();
    let rooms = [&with_pers, &with_rocks].map(|b| {
        let mut s = load_bundle(&b.to_string()).unwrap();
        let log = InputLog::from_json(&inputs.to_string(), &mut s.data).unwrap();
        let (mut before, mut digests, mut dropped) = (s.world.snapshot(), Vec::new(), Vec::new());
        for t in 0..400 {
            s.world.snapshot_into(&mut before);
            dropped.extend(log.apply(&mut s.world, &s.data, t).unwrap());
            sim::try_step(&mut s.world, &s.data, &before).unwrap();
            digests.push(sim::digest::digest(&s.world, &s.data));
        }
        said.push(format!("{dropped:?}"));
        assert!(s.world.get(s.data.parse_uuid("npc4").unwrap()).is_none());
        assert!(s.world.get(s.data.parse_uuid("fresh").unwrap()).is_some(), "the pilot who came");
        digests
    });
    assert_eq!(said[0], said[1]);
    assert_eq!(rooms[0][3..], rooms[1][3..]);
}

/// What is a part of the system no record takes away, nor puts another in its place: not the pilot's, and not the host's, whom TS lets do anything.
#[test]
fn a_part_of_the_system_stays() {
    let g = fixture::good("drop_fleet");
    let parts: Vec<String> = g.bundle["statics"].as_array().unwrap().iter().filter(|s| ["RoomRules", "RoomSpeed", "Asteroid", "Debris"].iter().all(|c| s["components"].get(*c).is_none()))
        .map(|s| s["uuid"].as_str().unwrap().to_string()).collect();
    assert!(parts.iter().any(|p| p.starts_with("planet ")) && parts.iter().any(|p| p == "singleton"), "{parts:?}");
    let mut any = g.inputs.clone();
    let entity = ship(&mut any, "zoes").clone();
    for part in &parts {
        for (peer, input) in [("p-zoe", json!({"kind": "removeEntity", "uuid": part})), ("server", json!({"kind": "removeEntity", "uuid": part})),
            ("server", json!({"kind": "addEntity", "uuid": part, "entity": entity}))] {
            let mut s = load_bundle(&g.bundle.to_string()).unwrap();
            let log = json!({"scene": "x", "ships": [], "frames": vec![json!([]); 8], "records": [{"tick": 2, "peerId": peer, "seq": 0, "inputs": [input]}]});
            let log = InputLog::from_json(&log.to_string(), &mut s.data).unwrap();
            let (before, mut dropped) = (s.world.get(s.data.parse_uuid(part).unwrap()).is_some(), Vec::new());
            for t in 0..4 {
                dropped.extend(log.apply(&mut s.world, &s.data, t).unwrap());
            }
            assert!(dropped.len() == 1 && dropped[0].why.contains("a part of the system"), "{part}, {peer}, {input}: {dropped:?}");
            // (A pilot may not take away what is not theirs in TS either.)
            assert_eq!(dropped[0].alone, peer == "server", "{part}, {input}");
            let e = s.world.get(s.data.parse_uuid(part).unwrap());
            assert_eq!((e.is_some(), e.is_some_and(|e| e.c.ship.is_some())), (before, false), "{part}");
        }
    }
}
