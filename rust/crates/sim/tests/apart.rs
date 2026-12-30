//! The game's tables and a room in two texts: whose data they are of, which key is in which, and what a refused load leaves behind.
//! (That any bundle is in two texts the room it is as a whole: `broken.rs`, `nova_sim apart`.)

mod fixture;

use fixture::{fixture, good, halves};
use serde_json::{json, Value};
use sim::scene::{load_bundle, load_room, load_tables, Scene, TABLE_KEYS};

const SCENE: &str = "mission_accept";

fn why<T>(r: Result<T, String>) -> String {
    r.err().expect("refused")
}
fn all_of(s: &Scene) -> (String, String) {
    (s.data.for_good_text(), sim::state::text(&s.world))
}

/// Two texts that say nothing of their data are not of the same.
#[test]
fn whose_data_it_is() {
    let (tables, room) = halves(&good(SCENE).bundle, "a");
    let game = load_tables(&tables.to_string()).unwrap();
    load_room(&room.to_string(), &game).unwrap();
    for id in [None, Some(json!("")), Some(json!(null)), Some(json!(7)), Some(json!(["a"]))] {
        let with = |v: &Value| {
            let mut v = v.clone();
            v.as_object_mut().unwrap().remove("dataId");
            if let Some(id) = &id { v["dataId"] = id.clone(); }
            v.to_string()
        };
        let says = if id.is_none() { "has no dataId" } else { "which names no data" };
        assert!(why(load_tables(&with(&tables))).contains(says), "tables with {id:?}");
        assert!(why(load_room(&with(&room), &game)).contains(says), "a room with {id:?}");
    }
    let mut other = room.clone();
    other["dataId"] = "b".into();
    assert_eq!(why(load_room(&other.to_string(), &game)), r#"the room is of the data "b", and the tables there are of "a""#);
}

/// What the other half has is never passed over.
#[test]
fn a_key_in_the_wrong_text() {
    let (tables, room) = halves(&good(SCENE).bundle, "a");
    let game = load_tables(&tables.to_string()).unwrap();
    for k in room.as_object().unwrap().keys().map(String::as_str).filter(|k| *k != "dataId").chain(["baseline", "anything"]) {
        let mut t = tables.clone();
        t[k] = room[k].clone();
        assert_eq!(why(load_tables(&t.to_string())), format!("the text of the tables has {k}, which is none of them"));
    }
    for k in TABLE_KEYS {
        let mut r = room.clone();
        r[k] = tables[k].clone();
        assert_eq!(why(load_room(&r.to_string(), &game)), format!("the text of the room has {k}, which is of the tables"));
    }
    // (What is damaged is said by the name of the text that is.)
    let mut r = room.clone();
    r.as_object_mut().unwrap().remove("statics");
    assert!(why(load_room(&r.to_string(), &game)).starts_with("the room's text has no `statics` ("));
    // (Its own words stay as they are.)
    r["rules"]["missileGuidance"] = "the bundle is damaged".into();
    assert!(why(load_room(&r.to_string(), &game)).contains("mode Some(\"the bundle is damaged\")"));
    r["rules"].as_object_mut().unwrap().remove("missileGuidance");
    assert_eq!(why(load_room(&r.to_string(), &game)), "the room's text is damaged: it has no rules.missileGuidance");
    r.as_object_mut().unwrap().remove("rules");
    assert_eq!(why(load_room(&r.to_string(), &game)), "the room's text is damaged: it has no `rules`");
    for text in ["", "{", "5", "[]", "null"] {
        why(load_tables(text));
        why(load_room(text, &game));
    }
}

/// A load that is refused, of tables or of a room, at once or late, leaves nothing for the next one: neither its reason nor anything it made.
#[test]
fn after_a_refused_load() {
    let mut refused = 0;
    for g in fixture() {
        let (tables, room) = halves(&g.bundle, "a");
        let game = load_tables(&tables.to_string()).unwrap();
        let whole = all_of(&load_bundle(&g.bundle.to_string()).unwrap());
        let mut bad_tables = tables.clone();
        // (Read when most is made already; not in every stage.)
        if let Some(junk) = bad_tables["law"]["junk"].as_array_mut() { junk.push(json!({})); }
        let mut late = room.clone();
        let whom = late["genesis"]["entities"].as_array_mut().and_then(|l| l.last_mut()).map(|e| { e["components"]["NoSuchComponent"] = 1.into(); });
        for _ in 0..2 {
            refused += load_tables(&bad_tables.to_string()).is_err_and(|e| e == "law.junk.id") as usize;
            if whom.is_some() { assert!(why(load_room(&late.to_string(), &game)).contains("NoSuchComponent"), "{}", g.name); }
            let s = load_room(&room.to_string(), &game).unwrap();
            assert!(all_of(&s) == whole, "{}: another room", g.name);
            assert_eq!(s.world.fault, None);
        }
    }
    assert!(refused > 10, "{refused}");
}

/// Tables that are there are nobody's to change: rooms of the same scene, each after the other has played, and both at once.
#[test]
fn many_rooms_on_one_set() {
    for g in fixture() {
        let (tables, room) = halves(&g.bundle, "a");
        let (game, inputs) = (load_tables(&tables.to_string()).unwrap(), g.inputs.to_string());
        let play = |mut s: Scene| -> (Vec<u32>, (String, String)) {
            let log = sim::inputs::InputLog::from_json(&inputs, &mut s.data).unwrap();
            let digests = (0..log.frames.len().min(120)).map(|t| {
                log.apply(&mut s.world, &s.data, t).unwrap();
                sim::step_raw(&mut s.world, &s.data);
                sim::digest::digest(&s.world, &s.data)
            }).collect();
            (digests, all_of(&s))
        };
        let want = play(load_bundle(&g.bundle.to_string()).unwrap());
        let kept = load_room(&room.to_string(), &game).unwrap();
        for _ in 0..2 { assert!(play(load_room(&room.to_string(), &game).unwrap()) == want, "{}", g.name); }
        // (And the tables go when the last room does, not before.)
        drop(game);
        assert!(play(kept) == want, "{}: the one that waited", g.name);
    }
}

/// A ship with two wëaps that are not ported is refused for the first that it has mounted, whichever of its oütfs is first: while a room loads
/// an oütf's own verdict is only whether it can be read.
#[test]
fn a_ship_with_two_faults() {
    let mut seen = 0;
    for g in fixture() {
        let (mut tables, mut room) = halves(&g.bundle, "a");
        let mut two = None;
        for e in room["genesis"]["entities"].as_array_mut().unwrap() {
            let ids = |v: &Value| v.as_array().map_or(vec![], |l| l.iter().map(|r| r[0].as_str().unwrap().to_string()).collect::<Vec<_>>());
            let wëaps = ids(&e["components"]["WeaponsStateComponent"]);
            // The oütf that mounts each of the first two, the second's before the first's.
            let (Some(outfits), [a, b, ..]) = (e["components"]["OutfitsStateComponent"].as_array_mut(), &wëaps[..]) else { continue };
            let of = |w: &str, l: &[Value]| l.iter().position(|o| tables["gameData"]["Outfit"][o[0].as_str().unwrap()]["weapons"].get(w).is_some());
            let (Some(i), Some(j)) = (of(a, outfits), of(b, outfits)) else { continue };
            if i < j { outfits.swap(i, j); }
            if i != j { two = Some((e["uuid"].as_str().unwrap().to_string(), a.clone(), b.clone())); break; }
        }
        let Some((who, a, b)) = two else { continue };
        for w in [&a, &b] { tables["gameData"]["Weapon"][w]["guidance"] = "thrown".into(); }
        let said = why(load_room(&room.to_string(), &load_tables(&tables.to_string()).unwrap()));
        // (What else brings the wëap may be refused first.)
        let Some(of_it) = said.lines().find(|l| l.starts_with(&format!("{who}: unsupported"))) else { continue };
        assert!(of_it.contains(&a), "{}: {a}, {b}: {of_it}", g.name);
        seen += 1;
    }
    assert!(seen > 5, "{seen}");
}
