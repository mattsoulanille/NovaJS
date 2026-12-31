//! What reading a log leaves in the tables of names and numbers (crate::reused): each string once, nothing of what is
//! refused, and in whatever order, no room can tell (DESIGN_DERIVE.md, step 5).

use serde_json::{json, Value};
use sim::digest::digest;
use sim::inputs::InputLog;
use sim::scene::{load_bundle, Scene};
use std::ops::Range;

mod fixture;
use fixture::{comp, records, ship, ships};

/// All that a log could leave behind.
fn held(s: &Scene) -> (Vec<(&'static str, usize)>, Vec<(&'static str, usize)>, usize, String) {
    let d = &s.data;
    (d.table_lengths().to_vec(), d.in_use().to_vec(), d.escorts.peer_kinds.len(), d.for_good_text())
}
fn read(s: &mut Scene, inputs: &Value) -> Result<InputLog, String> {
    InputLog::from_json(&inputs.to_string(), &mut s.data)
}
fn play(s: &mut Scene, log: &InputLog, ticks: Range<usize>) -> Vec<(String, u32)> {
    ticks.map(|t| {
        let before = s.world.snapshot();
        let rows = log.apply(&mut s.world, &s.data, t).unwrap();
        sim::try_step(&mut s.world, &s.data, &before).unwrap();
        (format!("{rows:?}"), digest(&s.world, &s.data))
    }).collect()
}

/// A client reads the whole log again whenever a late record comes.
#[test]
fn a_log_read_again_adds_nothing() {
    let mut brought = 0;
    for g in fixture::fixture() {
        let mut s = load_bundle(&g.bundle.to_string()).unwrap();
        let first = read(&mut s, &g.inputs).unwrap();
        let after = held(&s);
        for _ in 0..3 {
            let again = read(&mut s, &g.inputs).unwrap();
            assert_eq!((first.parts_from(&again), held(&s)), (None, after.clone()), "{}", g.name);
        }
        brought += first.arrivals().count();
        // (Nor is it otherwise when the room has been played.)
        play(&mut s, &first, 0..60);
        read(&mut s, &g.inputs).unwrap();
        assert_eq!(held(&s), after, "{}, played", g.name);
    }
    assert!(brought > 40, "{brought}");
}

/// The last record is none: nothing of all before it stays. And of a refused input, nothing but the uuid and the ships that
/// are told of.
#[test]
fn a_refused_log_leaves_nothing() {
    let mut grown = std::collections::BTreeSet::new();
    for g in fixture::fixture() {
        let mut s = load_bundle(&g.bundle.to_string()).unwrap();
        let empty = held(&s);
        let mut i = g.inputs.clone();
        if i["records"].is_null() {
            i["records"] = json!([]);
        }
        // (Names of every table, whatever the scene brings.)
        records(&mut i).push(json!({"tick": 1, "peerId": "somebody new", "seq": 0, "inputs": [
            {"kind": "setTarget", "target": "nobody ever"}, {"kind": "setTarget", "target": "nova:128:bay:nobody ever:7"}, {"kind": "removePeer", "peerId": "another"},
            {"kind": "refuseMission", "refused": {"missionId": "nova:777", "cargoDelta": [["a new kind", 1]], "shipName": "A new name"}}]}));
        // (And of a pilot's.)
        if g.name == "pilot_derelicts" {
            let e = ship(&mut i, "ann");
            *comp(e, "DominatedStellars") = json!(["nova:70001"]);
            *comp(e, "ReinforcementCalls") = json!([["nova:128", 4]]);
            *comp(e, "PlayerNames") = json!({"pilot": "Somebody", "ship": "Else"});
            *comp(e, "PendingMissionNotices") = json!([{"missionId": "nova:778", "missionName": "Errand", "type": "shipDone", "text": "Well done"}]);
            // (What the data lack.)
            *comp(e, "SystemLegalRecords") = json!([["gone:1", 4]]);
            comp(e, "WeaponsStateComponent").as_array_mut().expect("an armed pilot").push(json!(["gone:2", {"count": 1, "firing": false, "fireGroup": "primary", "reach": 7}]));
            *comp(e, "CronStates") = json!([["nova:128", {"phase": "idle", "phaseStart": 1, "nextEligible": 30}]]);
        }
        let mut bad = i.clone();
        records(&mut bad).push(json!({"tick": 2, "peerId": "p-ann", "seq": 0}));
        assert!(read(&mut s, &bad).unwrap_err().contains("no inputs"));
        assert_eq!(held(&s), empty, "{}", g.name);
        // (It is the same as one that never heard of it.)
        let log = read(&mut s, &i).unwrap();
        grown.extend(held(&s).1.iter().zip(&empty.1).filter(|(a, b)| a.1 > b.1).map(|(a, _)| a.0));
        let mut twin = load_bundle(&g.bundle.to_string()).unwrap();
        let of_twin = read(&mut twin, &i).unwrap();
        assert_eq!(held(&s), held(&twin), "{}", g.name);
        assert_eq!(play(&mut s, &log, 0..60), play(&mut twin, &of_twin, 0..60), "{}", g.name);
    }
    // (One that no log here adds to would be left as it is, and nobody would know.)
    let all: std::collections::BTreeSet<_> = load_bundle(&fixture::fixture()[0].bundle.to_string()).unwrap().data.in_use().iter().map(|t| t.0).collect();
    assert_eq!(grown, all);
}

/// Records come over the wire in no order: who is named first gets the lower number, and no number shows.
#[test]
fn records_in_any_order() {
    for name in ["pilot_derelicts", "drop_fleet", "drop_follower", "player_bombs", "mission_accept", "player_tribute", "pilot_spawn_bits"] {
        let g = fixture::good(name);
        let mut i = g.inputs.clone();
        // (Who is removed, and what stellar is spoken of, is first heard of there.)
        let seen = records(&mut i).last().unwrap()["tick"].as_u64().unwrap().min(150);
        records(&mut i).push(json!({"tick": seen, "peerId": "server", "seq": 77, "inputs": [{"kind": "removePeer", "peerId": "p-zed"},
            {"kind": "removeEntity", "uuid": "somebody late"}]}));
        records(&mut i).push(json!({"tick": 3, "peerId": "zz", "seq": 1, "inputs": [{"kind": "stellarSetString", "planetUuid": "planet nova:128",
            "action": "destroy", "stellarId": "nova:70001"}]}));
        let ends = [0, 1, 2].map(|how| {
            let mut i = i.clone();
            match how {
                1 => records(&mut i).reverse(),
                2 => { let n = records(&mut i).len() / 2; records(&mut i).rotate_left(n) }
                _ => {}
            }
            let mut s = load_bundle(&g.bundle.to_string()).unwrap();
            let log = read(&mut s, &i).unwrap();
            play(&mut s, &log, 0..300)
        });
        assert!(ends[0] == ends[1] && ends[0] == ends[2], "{name}");
    }
}

/// A room into which no pilot was born, with a hold of jünk that the bundle has and one that it has not.
#[test]
fn what_only_an_arrival_brings() {
    let g = fixture::good("pilot_derelicts");
    assert!(g.bundle["genesis"]["entities"].as_array().unwrap().iter().all(|e| e["components"]["ControlledBy"].is_null()));
    let with = |cargo: Value| {
        let mut i = g.inputs.clone();
        *comp(ship(&mut i, "ann"), "Cargo") = cargo;
        let mut s = load_bundle(&g.bundle.to_string()).unwrap();
        let log = read(&mut s, &i).unwrap();
        assert!(log.arrivals().all(|a| a.refused.is_none()), "{:?}", log.arrivals().filter_map(|a| a.refused.clone()).collect::<Vec<_>>());
        play(&mut s, &log, 0..300)
    };
    let all = [json!([]), json!([["junk:nova:128", 2]]), json!([["junk:nova:999", 2]]), json!([["junk:nova:999", 2], ["junk:nova:128", 2]])].map(with);
    for (k, a) in all.iter().enumerate() {
        assert!(a.iter().all(|t| t.0 == "[]"));
        assert!(all[..k].iter().all(|b| a[299] != b[299]), "{k}");
    }
}

/// The numbers of those who left go to those who come, and the ships that come are read with them.
#[test]
fn who_comes_gets_the_numbers_of_who_left() {
    let g = fixture::good("drop_fleet");
    let zoe = ["zoe", "zoes"].map(|u| ship(&mut g.inputs.clone(), u).clone());
    let life = |frees: bool| {
        let mut s = load_bundle(&g.bundle.to_string()).unwrap();
        let (mut said, mut most) = (Vec::new(), 0);
        for k in 0..12u64 {
            let (from, n) = (40 * k, k % 5);
            // (Everybody comes back once or twice, when others have their numbers.)
            let (peer, own, hire) = (format!("p-{n}"), format!("pilot {n}"), format!("hire {n}"));
            let (mut a, mut b) = (zoe[0].clone(), zoe[1].clone());
            comp(&mut a, "ControlledBy")["peerId"] = json!(peer);
            for (e, x) in [(&mut a, 60.0), (&mut b, -60.0)] {
                comp(e, "MultiplayerData")["owner"] = json!(peer);
                comp(e, "MovementState")["position"] = json!({"x": x, "y": 300.0 * k as f64});
            }
            let text = b.to_string().replace("\"lost\"", &format!("{own:?}"));
            let b: Value = serde_json::from_str(&text).unwrap();
            assert!(text.contains(&own), "the hire follows nobody: {text}");
            let i = json!({"ships": [], "frames": [], "records": [
                {"tick": from + 1, "peerId": peer, "seq": 0, "inputs": [{"kind": "addEntity", "uuid": own, "entity": a}, {"kind": "addEntity", "uuid": hire, "entity": b}]},
                {"tick": from + 20, "peerId": "server", "seq": k, "inputs": [{"kind": "removeEntity", "uuid": hire}, {"kind": "removePeer", "peerId": peer}]}]});
            let mut log = read(&mut s, &i).unwrap();
            assert_eq!(log.arrivals().filter(|a| a.ship.is_some()).count(), 2);
            said.extend(play(&mut s, &log, from as usize..from as usize + 40));
            if frees {
                let now = s.world.clone();
                sim::unused::free(&mut s.data, &mut log, from as usize + 40, &now, &now, &());
                assert_eq!(sim::unused::left_over(&s.data, &log, &s.world), Vec::<String>::new());
                most = most.max(s.data.table_lengths().iter().find(|t| t.0 == "peers").unwrap().1);
            }
        }
        (said, most)
    };
    let (kept, freed) = (life(false), life(true));
    assert_eq!(kept.0, freed.0);
    assert!(kept.0.iter().all(|t| t.0 == "[]"), "{:?}", kept.0.iter().find(|t| t.0 != "[]"));
    assert!(freed.1 <= 3, "{} peers", freed.1);
}

/// The helper of the tests sees each of them.
#[test]
fn the_ships_of_a_log() {
    let all = |n: &str| ships(&mut fixture::good(n).inputs).into_iter().map(|s| s.0).collect::<Vec<_>>();
    assert_eq!(all("pilot_derelicts").len(), 7);
    assert_eq!(all("mission_accept").len(), 10);
}
