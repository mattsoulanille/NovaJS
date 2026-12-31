//! What a room makes of records that are odd, each by itself: no other falls with it, however old
//! the room is and whatever this peer has freed (DESIGN_CAPS.md, 5 and 11).

use serde_json::{json, Value};
use sim::digest::digest;
use sim::inputs::InputLog;
use sim::scene::{load_bundle, Scene};
use sim::systems::player::input::Dropped;
use std::ops::Range;

mod fixture;
use fixture::{comp, inputs_of, ship, unfit, without};

fn log(records: Vec<Value>) -> String {
    json!({"ships": [], "frames": [], "records": records}).to_string()
}
fn rec(tick: u64, peer: &str, seq: u64, inputs: Vec<Value>) -> Value {
    json!({"tick": tick, "peerId": peer, "seq": seq, "inputs": inputs})
}
fn effects(v: Value) -> Value {
    let mut r = json!({"missionId": "nova:128"});
    r.as_object_mut().unwrap().extend(v.as_object().unwrap().clone());
    json!({"kind": "refuseMission", "refused": r})
}
fn press() -> Value {
    json!({"kind": "control", "events": [{"action": "accelerate", "state": "start"}]})
}

type Played = (Vec<Dropped>, Vec<u32>);

/// Err: this peer cannot go on; the tick's inputs have changed nothing then.
fn play(s: &mut Scene, log: &InputLog, ticks: Range<usize>) -> Result<Played, String> {
    let (mut rows, mut digests) = (Vec::new(), Vec::new());
    for t in ticks {
        let (before, at) = (s.world.snapshot(), digest(&s.world, &s.data));
        match log.apply(&mut s.world, &s.data, t) {
            Ok(d) => rows.extend(d),
            Err(e) => {
                assert_eq!(digest(&s.world, &s.data), at, "{e}: and yet something of tick {t} is done");
                return Err(e);
            }
        }
        sim::try_step(&mut s.world, &s.data, &before).unwrap();
        digests.push(digest(&s.world, &s.data));
    }
    Ok((rows, digests))
}
/// A new room, from its first tick on.
fn room(b: &Value, i: &str, ticks: usize) -> Result<Played, String> {
    let mut s = load_bundle(&b.to_string()).unwrap();
    let l = InputLog::from_json(i, &mut s.data).unwrap();
    play(&mut s, &l, 0..ticks)
}
/// `(seq, input, kind)` of each.
fn which(rows: &[Dropped]) -> Vec<(Option<i64>, u16, &str)> {
    rows.iter().map(|d| (d.seq, d.input, d.kind)).collect()
}
/// All that the room can free, and that it is all.
fn free(s: &mut Scene, log: &mut InputLog, from: usize) {
    let now = s.world.clone();
    sim::unused::free(&mut s.data, log, from, &now, &now, &());
    assert_eq!(sim::unused::left_over(&s.data, log, &s.world), Vec::<String>::new());
}

/// More kinds of cargo, and ids of stellars, than 16 bits count: in one log, or over the room's life. No record
/// falls for it, and it is the same whether this peer frees them or not.
#[test]
fn no_count_over_the_room_refuses_anything() {
    let g = fixture::good("mission_accept");
    let cargo = |from: usize, by: i32| effects(json!({"cargoDelta": (from..from + 33_000).map(|k| json!([format!("k{k}"), by])).collect::<Vec<_>>()}));
    let ben = |k: u64| rec(10 * k + 1, "p-ben", k, vec![effects(json!({"creditsDelta": 5}))]);
    // (The hold is full of them; with the next record they are gone.)
    let all = vec![rec(1, "p-ann", 0, vec![cargo(0, 1), cargo(33_000, 1)]), ben(0), rec(3, "p-ann", 1, vec![cargo(0, -1), cargo(33_000, -1)])];
    let (rows, whole) = room(&g.bundle, &log(all), 5).unwrap();
    assert_eq!(rows, []);
    let bare = room(&g.bundle, &log(vec![ben(0)]), 5).unwrap().1;
    assert!(whole[1] != bare[1] && whole[4] == bare[4], "the cargo comes, and goes");

    let lives = [false, true].map(|frees| {
        let mut s = load_bundle(&g.bundle.to_string()).unwrap();
        let mut said = Vec::new();
        for k in 0..3 {
            let at = 10 * k as u64;
            let route = |n: usize| json!({"kind": "stellarSetString", "planetUuid": "planet nova:128", "action": "destroy", "stellarId": format!("nova:{}", 70_000 + n)});
            let records = vec![rec(at + 1, "p-ann", 3 * at, vec![cargo(33_000 * k, 1), route(k)]), ben(k as u64), rec(at + 3, "p-ann", 3 * at + 1, vec![cargo(33_000 * k, -1)])];
            let mut l = InputLog::from_json(&log(records), &mut s.data).unwrap();
            said.push(play(&mut s, &l, 10 * k..10 * k + 10).unwrap());
            if frees {
                free(&mut s, &mut l, 10 * k + 10);
            }
        }
        said
    });
    assert_eq!(lives[0], lives[1]);

    // Twenty pilots who dominate 4000 stellars each, none of them this system's.
    let g = fixture::good("pilot_derelicts");
    let mut records = Vec::new();
    for k in 0..20 {
        let mut bea = called(&entrant(&g, "bea"), &format!("bea{k}"));
        let ids: Vec<Value> = (0..4000).map(|n| json!(format!("nova:{}", 100_000 + 4000 * k + n))).collect();
        *comp(&mut bea["entity"], "DominatedStellars") = json!(ids);
        records.push(rec(5, "p-bea", k, vec![bea]));
    }
    assert_eq!(room(&g.bundle, &log(records), 9).unwrap().0, []);
}

/// What no peer's game data have is a drop. (Whatever else a bundle lacks, it does not load: `a_damaged_bundle_drops_nothing`.)
#[test]
fn what_no_peer_has_is_a_drop() {
    let g = fixture::good("mission_accept");
    let gift = |id: &str| log(vec![rec(5, "p-ann", 0, vec![press(), effects(json!({"creditsDelta": 5, "outfitsDelta": [[id, 1]]}))])]);
    // An oütf that nobody has, and the bundle loads without.
    let (id, b) = g.bundle["gameData"]["Outfit"].as_object().unwrap().keys().rev().find_map(|id| {
        let mut b = g.bundle.clone();
        b["gameData"]["Outfit"].as_object_mut().unwrap().remove(id);
        load_bundle(&b.to_string()).ok()?;
        // (One that the engine takes from an input at all.)
        room(&g.bundle, &gift(id), 9).unwrap().0.is_empty().then(|| (id.clone(), b))
    }).unwrap();
    let rows = room(&b, &gift(&id), 9).unwrap().0;
    assert!(which(&rows) == [(Some(0), 1, "refuseMission")] && rows[0].why.contains(&id), "{rows:?}");
}

/// A mission's ship that comes twice, or is there already: TS skips it and does the rest. (Against TS: scenes mission_ship_*.)
#[test]
fn a_ship_that_is_there_is_skipped() {
    let g = fixture::good("pilot_derelicts");
    let mut i = g.inputs.clone();
    let ship = inputs_of(&mut i).find(|i| i["accepted"]["missionId"] == "nova:128").unwrap()["accepted"]["ships"][0].clone();
    let again = |ship: &Value| rec(240, "p-ann", 9000, vec![effects(json!({"creditsDelta": 5, "startedMissionShips": [ship]}))]);
    i["records"].as_array_mut().unwrap().push(again(&ship));
    let once = room(&g.bundle, &i.to_string(), 290).unwrap();
    assert_eq!(once.0, []);
    *i["records"].as_array_mut().unwrap().last_mut().unwrap() = rec(240, "p-ann", 9000, vec![effects(json!({"creditsDelta": 5}))]);
    assert_eq!(room(&g.bundle, &i.to_string(), 290).unwrap(), once, "the rest of the input is done");
}

/// A ship that TS leaves out of an acceptance, for it says it is another pilot's: it alone falls, unfit or not.
#[test]
fn a_ship_left_out_may_be_unfit() {
    let g = fixture::good("pilot_derelicts");
    let ends = [false, true].map(|bad| {
        let mut i = g.inputs.clone();
        let e = ship(&mut i, "ann-m0");
        *comp(e, "MultiplayerData") = json!({"owner": "p-eve"});
        if bad {
            unfit(e);
        }
        let mut s = load_bundle(&g.bundle.to_string()).unwrap();
        let l = InputLog::from_json(&i.to_string(), &mut s.data).unwrap();
        assert_eq!(l.arrivals().filter(|m| m.refused.is_some()).count(), bad as usize);
        play(&mut s, &l, 0..290).unwrap()
    });
    assert_eq!(ends[0], ends[1]);
    let rows = &ends[0].0;
    assert!(which(rows) == [(Some(12), 0, "missionShip")] && rows[0].uuid.as_deref() == Some("ann-m0"), "{rows:?}");
}

/// The first 0 in `v` is -0 then.
fn minus(v: &mut Value, n: &std::cell::Cell<i32>) {
    match v {
        Value::Number(x) if n.get() == 0 && x.as_f64() == Some(0.0) => { *v = json!(-0.0); n.set(1); }
        Value::Array(a) => a.iter_mut().for_each(|v| minus(v, n)),
        Value::Object(o) => o.values_mut().for_each(|v| minus(v, n)),
        _ => {}
    }
}

/// A ship is what its record says; and two texts of which one
/// has -0 for the other's 0 are not one record.
#[test]
fn a_ship_is_as_its_record_sends_it() {
    let g = fixture::good("pilot_derelicts");
    let good = room(&g.bundle, &g.inputs.to_string(), 290).unwrap();
    for uuid in ["bea", "ann-m0"] {
        let sent = |change: &dyn Fn(&mut Value)| {
            let mut i = g.inputs.clone();
            change(ship(&mut i, uuid));
            room(&g.bundle, &i.to_string(), 290).unwrap()
        };
        assert_eq!(sent(&|_| {}), good);
        let moved = sent(&|e| *comp(e, "MovementState") = json!({"accelerating": 0, "position": {"x": 7, "y": 9}, "rotation": {"angle": 1},
            "turnBack": false, "turning": 0, "velocity": {"x": 0, "y": 0}}));
        assert!(moved.0 == good.0 && moved.1 != good.1, "{uuid}");
        if uuid == "bea" {
            // (She holds her fire key, and her guns are not as they would be derived.)
            let firing = sent(&|e| comp(e, "WeaponsStateComponent")[0][1]["firing"] = json!(true));
            assert!(firing.0 == good.0 && firing.1[..40] == good.1[..40] && firing.1[40] != good.1[40]);
        }

        let mut s = load_bundle(&g.bundle.to_string()).unwrap();
        let mut zero = g.inputs.clone();
        let zeros = std::cell::Cell::new(0);
        minus(ship(&mut zero, uuid), &zeros);
        assert_eq!(zeros.get(), 1);
        let [a, b, c] = [&g.inputs, &g.inputs, &zero].map(|i| InputLog::from_json(&i.to_string(), &mut s.data).unwrap());
        assert_eq!((a.parts_from(&b), a.parts_from(&c)), (None, Some(if uuid == "bea" { 40 } else { 200 })), "{uuid}");
    }
}

/// Whatever is missing in a bundle: it does not load, or nothing that happens is another than with the good one. No input
/// is dropped for it, nor does one find out: that a peer's bundle is damaged is known before the peer is in the room.
#[test]
fn a_damaged_bundle_drops_nothing() {
    fn places(v: &Value, at: &str, depth: usize, out: &mut Vec<String>) {
        for (k, x) in v.as_object().into_iter().flatten() {
            let p = format!("{at}/{}", k.replace('~', "~0").replace('/', "~1"));
            // (Of the data and the ships there are other tests.)
            if ["/genesis", "/statics", "/order", "/gameData"].contains(&&p[..]) {
                continue;
            }
            if depth < 4 {
                places(x, &p, depth + 1, out);
            }
            out.push(p);
        }
    }
    let mut met = [0; 2];
    for scene in ["mission_accept", "pilot_derelicts"] {
        let g = fixture::good(scene);
        let good = room(&g.bundle, &g.inputs.to_string(), 210).unwrap();
        let mut all = Vec::new();
        places(&g.bundle, "", 0, &mut all);
        assert!(all.len() > 60, "{}", all.len());
        // (Side by side: each is a load and a run.)
        let next = std::sync::atomic::AtomicUsize::new(0);
        let ends = std::thread::scope(|s| (0..4).map(|_| s.spawn(|| {
            let mut ends = Vec::new();
            while let Some(p) = all.get(next.fetch_add(1, std::sync::atomic::Ordering::Relaxed)) {
                let mut b = g.bundle.clone();
                let (up, k) = p.rsplit_once('/').unwrap();
                let of = if up.is_empty() { &mut b } else { b.pointer_mut(up).unwrap() };
                of.as_object_mut().unwrap().remove(&k.replace("~1", "/").replace("~0", "~")).unwrap();
                ends.push((p, if load_bundle(&b.to_string()).is_err() { 0 } else {
                    let end = room(&b, &g.inputs.to_string(), 210).unwrap_or_else(|e| panic!("{scene}: without {p}: {e}"));
                    assert_eq!(end.0, good.0, "{scene}: without {p}");
                    1
                }));
            }
            ends
        })).collect::<Vec<_>>().into_iter().flat_map(|t| t.join().unwrap()).collect::<Vec<_>>());
        ends.iter().for_each(|e| met[e.1] += 1);
    }
    println!("{} do not load, {} change no input", met[0], met[1]);
    assert!(met.iter().all(|n| *n > 0));
    // These are the whole bundle's, whoever comes: no input has to meet them.
    let g = fixture::good("mission_accept");
    for p in ["/rules/limits", "/rules/limits/original", "/rules/limits/novajs/ships", "/rules/limits/novajs/ships/others", "/rules/limits/original/beams", "/rules/limits/novajs/familyBudget"] {
        let mut b = g.bundle.clone();
        let (up, k) = p.rsplit_once('/').unwrap();
        b.pointer_mut(up).unwrap().as_object_mut().unwrap().remove(k).unwrap();
        assert!(load_bundle(&b.to_string()).err().unwrap().contains("damaged"), "{p}");
    }
}

/// A log is read anew when nothing is left of its ships: they come out the same, and it may give a record a later
/// tick by then. What is confirmed stays so.
#[test]
fn a_ship_let_go_comes_again() {
    let g = fixture::good("pilot_derelicts");
    let moved = |to: u64| {
        let mut i = g.inputs.clone();
        i["records"].as_array_mut().unwrap().iter_mut().filter(|r| r["peerId"] == "p-bea" && r["tick"] == 40).for_each(|r| r["tick"] = json!(to));
        i.to_string()
    };
    let run = |frees: bool| {
        let mut s = load_bundle(&g.bundle.to_string()).unwrap();
        // (She is late: nobody has her ship until 50.)
        let mut l = InputLog::from_json(&moved(60), &mut s.data).unwrap();
        l = l.without(&[Dropped { tick: 60, peer: "p-bea".into(), seq: Some(0), input: 0, kind: "addEntity", uuid: None, because_of: None, why: String::new(), alone: true }]);
        play(&mut s, &l, 0..50).unwrap();
        if frees {
            free_from(&mut s, &mut l, 50);
        }
        let l = InputLog::from_json(&moved(60), &mut s.data).unwrap();
        let end = play(&mut s, &l, 50..290).unwrap();
        if frees {
            assert!(l.apply(&mut s.world, &s.data, 49).unwrap_err().contains("confirmed"));
        }
        assert!(s.world.index_of(s.data.parse_uuid("bea").unwrap()).is_some());
        end
    };
    assert_eq!(run(true), run(false));
}
fn free_from(s: &mut Scene, l: &mut InputLog, from: usize) {
    let now = s.world.clone();
    sim::unused::free(&mut s.data, l, from, &now, &now, &());
}

/// The ships of an input, or of a record, that is refused as it is read go with it.
#[test]
fn nothing_is_left_of_a_refused_input() {
    let g = fixture::good("pilot_derelicts");
    for what in ["good", "input", "record", "entrant", "undecoded"] {
        let mut i = g.inputs.clone();
        match what {
            "input" => inputs_of(&mut i).filter(|x| x["kind"] == "acceptMission").for_each(|x| x["accepted"]["outfitsDelta"] = json!([["nova:9999", 1]])),
            "record" => i["records"].as_array_mut().unwrap().iter_mut().filter(|r| r["inputs"][0]["kind"] == "acceptMission")
                .for_each(|r| r["inputs"].as_array_mut().unwrap().extend(vec![json!({"kind": "jettisonCargo"}); 2048])),
            "entrant" => inputs_of(&mut i).filter(|x| x["kind"] == "addEntity").for_each(|x| unfit(&mut x["entity"])),
            "undecoded" => inputs_of(&mut i).filter(|x| x["kind"] == "addEntity").for_each(|x| *comp(&mut x["entity"], "Credits") = json!(1)),
            _ => {}
        }
        let mut s = load_bundle(&g.bundle.to_string()).unwrap();
        let mut l = InputLog::from_json(&i.to_string(), &mut s.data).unwrap();
        let rows = play(&mut s, &l, 0..290).unwrap().0;
        assert_eq!(rows.is_empty(), what == "good", "{what}: {rows:?}");
        free(&mut s, &mut l, 290);
        assert_eq!(l.arrivals().count(), 0, "{what}");
    }
}

/// Text that no value can be read from is one input's, or one record's.
#[test]
fn odd_text_falls_alone() {
    let g = fixture::good("mission_accept");
    let ben = r#"{"tick":1,"peerId":"p-ben","seq":0,"inputs":[{"kind":"refuseMission","refused":{"missionId":"nova:900","creditsDelta":5}}]}"#;
    let deep = |n: usize| format!(r#"{{"kind":"setTarget","target":{}1{}}}"#, "[".repeat(n), "]".repeat(n));
    let want = |ann: &str| room(&g.bundle, &format!(r#"{{"ships":[],"frames":[],"records":[{{"tick":1,"peerId":"p-ann","seq":0,"inputs":[{ann}]}},{ben}]}}"#), 5).unwrap();
    let good = press().to_string();
    let (alone, with) = (want("").1, want(&good).1);
    assert_ne!(alone, with);
    for (what, raw, whole) in [("a lone surrogate", r#"{"kind":"setTarget","target":"\ud800"}"#.to_string(), false),
        ("in a name", r#"{"kind":"refuseMission","refused":{"missionId":"nova:900","shipName":"\ud83d","creditsDelta":7}}"#.to_string(), false),
        ("a number past all", r#"{"kind":"analogControl","heading":1e400,"throttle":0}"#.to_string(), false),
        ("70 deep", deep(70), true), ("130 deep", deep(130), true), ("100,000 deep", deep(100_000), true)] {
        let (rows, digests) = want(&format!("{raw},{good}"));
        assert_eq!((rows.len(), rows[0].kind == "record", &digests), (1, whole, if whole { &alone } else { &with }), "{what}: {rows:?}");
    }
}

/// Forty thousand names that nobody has heard of, in one log, and a thousand on the bundle's ships: a list that is
/// gone through for each, or a load for each, would take half a minute.
#[test]
fn many_new_names_are_no_work() {
    let g = fixture::good("mission_accept");
    let begun = std::time::Instant::now();
    let names = |r: usize| (0..10_000).map(|k| json!([format!("x{r}.{k}"), 1])).collect::<Vec<_>>();
    let all = (0..10).map(|r| rec(1, "p-ann", r, vec![effects(json!({"cargoDelta": names(r as usize)}))])).collect();
    assert_eq!(room(&g.bundle, &log(all), 3).unwrap().0, []);
    let g = fixture::good("pilot_derelicts");
    let one = ship(&mut g.inputs.clone(), "ann-m0").clone();
    let ships: Vec<Value> = (0..1000).map(|k| {
        let mut e = one.clone();
        *comp(&mut e, "TargetComponent") = json!({"target": format!("nobody{k}")});
        json!({"uuid": format!("new{k}"), "entity": e})
    }).collect();
    let mut s = load_bundle(&g.bundle.to_string()).unwrap();
    let l = InputLog::from_json(&log(vec![rec(1, "p-ann", 0, vec![effects(json!({"startedMissionShips": ships}))])]), &mut s.data).unwrap();
    assert_eq!(l.arrivals().filter(|m| m.ship.is_some()).count(), 1000);
    assert!(begun.elapsed().as_secs_f64() < 8.0, "{:?}", begun.elapsed());
}

/// A drop says where in its record the input is, whatever was dropped before it.
#[test]
fn a_drop_has_its_place_in_the_record() {
    let g = fixture::good("mission_accept");
    let dance = || json!({"kind": "dance"});
    let rows = room(&g.bundle, &log(vec![rec(1, "p-ann", 4, vec![dance(), press(), dance(), press(), dance()])]), 3).unwrap().0;
    assert_eq!(which(&rows), [(Some(4), 0, "unknown"), (Some(4), 2, "unknown"), (Some(4), 4, "unknown")]);
}

/// The input that brings `uuid`.
fn entrant(g: &fixture::Good, uuid: &str) -> Value {
    inputs_of(&mut g.inputs.clone()).find(|i| i["kind"] == "addEntity" && i["uuid"] == uuid).unwrap().clone()
}
fn called(input: &Value, uuid: &str) -> Value {
    let mut i = input.clone();
    i["uuid"] = json!(uuid);
    i
}
fn bad(input: &Value) -> Value {
    let mut i = input.clone();
    unfit(&mut i["entity"]);
    i
}

/// What was for the refused ship of its pilot falls with it: until a good one comes, and in that record only.
#[test]
fn what_falls_with_a_refused_ship() {
    let g = fixture::good("pilot_derelicts");
    let good = entrant(&g, "bea");
    let (bea, two) = (bad(&good), called(&good, "bea2"));
    let one = |records: Vec<Value>| {
        let (rows, d) = room(&g.bundle, &log(records), 9).unwrap();
        (which(&rows).iter().map(|r| (r.0.unwrap(), r.1)).collect::<Vec<_>>(), d)
    };
    // Bad, good, and what is for the good one.
    let (rows, turned) = one(vec![rec(5, "p-bea", 0, vec![bea.clone(), press(), two.clone(), press()])]);
    assert_eq!(rows, [(0, 0), (0, 1)]);
    let (rows, same) = one(vec![rec(5, "p-bea", 0, vec![bea.clone(), two.clone(), press()])]);
    assert_eq!((rows, same), (vec![(0, 0)], turned));
    // The next record of the tick is none of that one's.
    let (rows, _) = one(vec![rec(5, "p-bea", 0, vec![bea.clone(), press()]), rec(5, "p-bea", 1, vec![press()])]);
    assert_eq!(rows, [(0, 0), (0, 1)]);
}

/// TS's own rule is asked first, of one who is unfit as of any other: whose does the entrant say he is?
#[test]
fn an_unfit_entrant_is_first_somebodys() {
    let g = fixture::good("pilot_derelicts");
    for says in ["ControlledBy", "MultiplayerData"] {
        let mut bea = entrant(&g, "bea");
        ["ControlledBy", "MultiplayerData"].iter().filter(|c| **c != says).for_each(|c| without(&mut bea["entity"], c));
        let why = [bea.clone(), bad(&bea)].map(|bea| {
            let rows = room(&g.bundle, &log(vec![rec(5, "p-eve", 0, vec![bea])]), 9).unwrap().0;
            assert_eq!(rows.len(), 1, "{says}");
            rows[0].why.clone()
        });
        assert!(why[0] == why[1] && why[0].starts_with("declares"), "{says}: {why:?}");
    }
}

/// An escort who is refused behind his refused pilot says that too.
#[test]
fn a_refused_escort_names_his_pilot() {
    let g = fixture::good("pilot_derelicts");
    let bea = bad(&entrant(&g, "bea"));
    let mut two = called(&bea, "escort");
    without(&mut two["entity"], "ControlledBy");
    let rows = room(&g.bundle, &log(vec![rec(5, "p-bea", 0, vec![bea, two])]), 9).unwrap().0;
    assert_eq!(rows.iter().map(|d| (d.uuid.as_deref().unwrap(), d.because_of.as_deref())).collect::<Vec<_>>(), [("bea", None), ("escort", Some("bea"))]);
}

/// An event that the display has yet to read names somebody who may be gone since.
#[test]
fn an_event_keeps_whom_it_names() {
    let mut s = load_bundle(&fixture::good("mission_accept").bundle.to_string()).unwrap();
    let mut l = InputLog::from_json(&log(vec![rec(1, "p-ann", 0, vec![json!({"kind": "setTarget", "target": "long gone"})])]), &mut s.data).unwrap();
    let target = s.data.parse_uuid("long gone").unwrap();
    s.world.outbox.out.push((0, sim::outbox::Out::Death { target, time: s.world.time }));
    free_from(&mut s, &mut l, 5);
    assert_eq!(s.data.format_uuid(target), "long gone");
    s.world.outbox.out.clear();
    free_from(&mut s, &mut l, 5);
    assert_eq!(s.data.parse_uuid("long gone"), None);
}

/// What a server sets, this peer cannot go on without: whichever record of the tick it is in, and if that is too long.
#[test]
fn any_record_can_stop_this_peer() {
    let g = fixture::good("mission_accept");
    let speed = |n: i32| json!({"kind": "roomSpeed", "speed": n});
    let ann = || rec(1, "p-ann", 0, vec![press()]);
    for (what, bad) in [("roomSpeed", vec![speed(3)]), ("2049 inputs", [vec![speed(2)], vec![json!({"kind": "jettisonCargo"}); 2048]].concat())] {
        for all in [vec![rec(1, "server", 0, bad.clone())], vec![ann(), rec(1, "server", 0, bad.clone())], vec![rec(1, "server", 0, bad.clone()), rec(1, "server", 1, vec![speed(1)])]] {
            let e = room(&g.bundle, &log(all), 3).unwrap_err();
            assert!(e.contains(what), "{what}: {e}");
        }
    }
    // (A pilot's own is a drop.)
    assert_eq!(room(&g.bundle, &log(vec![rec(1, "p-ann", 0, vec![speed(3)])]), 3).unwrap().0.len(), 1);
}

/// Two records send the same ship, and the second is not here yet when this peer lets go of what is before it: it comes
/// with its own record. The log may be read again with ticks that were confirmed; after each time nothing is left.
#[test]
fn a_ship_comes_with_every_record_that_sends_it() {
    let g = fixture::good("pilot_derelicts");
    let mut i = g.inputs.clone();
    let ship = inputs_of(&mut i).find(|i| i["accepted"]["missionId"] == "nova:128").unwrap()["accepted"]["ships"][0].clone();
    let early = i.to_string();
    i["records"].as_array_mut().unwrap().push(rec(270, "p-ann", 9000, vec![effects(json!({"creditsDelta": 5, "startedMissionShips": [ship]}))]));
    let whole = i.to_string();
    let want = room(&g.bundle, &whole, 290).unwrap();

    let mut s = load_bundle(&g.bundle.to_string()).unwrap();
    let mut got: Played = Default::default();
    let mut on = |s: &mut Scene, l: &InputLog, ticks| {
        let (rows, digests) = play(s, l, ticks).unwrap();
        got.0.extend(rows);
        got.1.extend(digests);
    };
    let mut l = InputLog::from_json(&early, &mut s.data).unwrap();
    let first = i["records"].as_array().unwrap().iter().find(|r| r["inputs"].as_array().unwrap().iter().any(|i| i["accepted"]["missionId"] == "nova:128"))
        .unwrap()["tick"].as_u64().unwrap() as usize;
    let frees = [first + 1, first + 10, 260];
    on(&mut s, &l, 0..frees[0]);
    for (k, at) in frees.into_iter().enumerate() {
        free(&mut s, &mut l, at);
        // (With the ticks that are confirmed, too.)
        l = InputLog::from_json(&early, &mut s.data).unwrap();
        on(&mut s, &l, at..*frees.get(k + 1).unwrap_or(&270));
    }
    l = InputLog::from_json(&whole, &mut s.data).unwrap();
    on(&mut s, &l, 270..290);
    free(&mut s, &mut l, 290);
    assert_eq!(got, want);
}

/// A peer who has left, and whose number this peer has freed, sends an acceptance: what it says of itself is asked by its
/// name, so the same falls for the same reason as where the number was kept.
#[test]
fn a_peer_who_was_forgotten_is_who_it_says() {
    let g = fixture::good("pilot_derelicts");
    let mut i = g.inputs.clone();
    let mut accept = inputs_of(&mut i).find(|i| i["accepted"]["ships"][0]["uuid"] == "ann-m0").unwrap().clone();
    let e = &mut accept["accepted"]["ships"][0]["entity"];
    *comp(e, "MultiplayerData") = json!({"owner": "p-zoe"});
    unfit(e);
    let late = log(vec![rec(2, "p-zoe", 1, vec![press()]), rec(20, "p-zoe", 3, vec![accept])]);
    let early = log(vec![rec(2, "p-zoe", 1, vec![press()])]);
    let ends = [false, true].map(|frees| {
        let mut s = load_bundle(&g.bundle.to_string()).unwrap();
        let mut l = InputLog::from_json(&early, &mut s.data).unwrap();
        play(&mut s, &l, 0..10).unwrap();
        if frees {
            let now = s.world.clone();
            sim::unused::free(&mut s.data, &mut l, 10, &now, &now, &());
        }
        assert_eq!(s.data.player.peers.find("p-zoe").is_none(), frees);
        l = InputLog::from_json(&late, &mut s.data).unwrap();
        play(&mut s, &l, 10..30).unwrap()
    });
    assert_eq!(ends[0], ends[1]);
    assert!(which(&ends[0].0) == [(Some(3), 0, "acceptMission")], "{:?}", ends[0].0);
}

/// A seq is any safe integer. Two of them that 32 bits would not tell apart are two.
#[test]
fn a_seq_is_told_as_it_is() {
    let g = fixture::good("mission_accept");
    let dance = || json!({"kind": "dance"});
    let (a, z) = (1u64 << 32, (1 << 53) - 1);
    let l = log(vec![rec(1, "p-ann", a, vec![dance()]), rec(1, "p-ann", a + 1, vec![press()]), rec(1, "p-ann", z, vec![dance(), press()])]);
    let (rows, digests) = room(&g.bundle, &l, 5).unwrap();
    assert_eq!(which(&rows), [(Some(a as i64), 0, "unknown"), (Some(z as i64), 0, "unknown")]);
    assert!(sim::systems::player::input::to_json(&rows).contains("\"seq\":9007199254740991,"));
    // (`leave_out` finds the one record that it was: the other's first input stays.)
    let mut s = load_bundle(&g.bundle.to_string()).unwrap();
    let l = InputLog::from_json(&l, &mut s.data).unwrap().without(&rows);
    assert_eq!(play(&mut s, &l, 0..5).unwrap(), (vec![], digests));
}
