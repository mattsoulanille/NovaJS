//! A room whose rules change in a run, for a peer with a bundle from before `rules.limits` (sim::rules).

use serde_json::{json, Value};
use sim::digest::digest;
use sim::inputs::InputLog;
use sim::scene::load_bundle;

mod fixture;

/// `b` as it was written before: the caps of its room's rule alone, and the ships' in `travel`.
fn of_old(b: &Value, limits: &str, point_defense: &str) -> Value {
    let mut b = b.clone();
    let mut table = b["rules"]["limits"][limits].take();
    let ships = table.as_object_mut().unwrap().remove("ships").unwrap();
    table["pointDefense"] = json!(point_defense);
    table["missileGuidance"] = b["rules"]["missileGuidance"].take();
    (b["rules"], b["travel"]) = (table, json!({ "shipCaps": ships }));
    b
}
fn rules(limits: &str, point_defense: &str) -> Value {
    json!({"kind": "roomRules", "rules": {"limits": limits, "wormholes": "novajs", "pointDefense": point_defense, "massTrick": "original"}})
}
/// The digest after each tick; or in which tick it ends and why, with nothing of that tick done.
fn play(b: &Value, inputs: &Value, more: &[(u64, &str, Value)]) -> Result<Vec<u32>, (usize, String)> {
    let mut i = inputs.clone();
    i["records"].as_array_mut().unwrap().extend(more.iter().map(|(t, peer, input)| json!({"tick": t, "peerId": peer, "seq": 5000, "inputs": [input]})));
    let mut s = load_bundle(&b.to_string()).map_err(|e| (0, e))?;
    let log = InputLog::from_json(&i.to_string(), &mut s.data).unwrap();
    (0..200).map(|t| {
        let (before, at) = (s.world.snapshot(), digest(&s.world, &s.data));
        let dropped = log.apply(&mut s.world, &s.data, t).map_err(|e| {
            assert_eq!(digest(&s.world, &s.data), at, "{e}: and yet something is done");
            (t, e)
        })?;
        assert!(dropped.iter().all(|d| d.kind != "roomRules"), "{dropped:?}");
        sim::try_step(&mut s.world, &s.data, &before).unwrap();
        Ok(digest(&s.world, &s.data))
    }).collect()
}

#[test]
fn an_old_bundle_follows_what_it_has() {
    let g = fixture::good("mission_accept");
    let (new, old) = (&g.bundle, of_old(&g.bundle, "novajs", "novajs"));
    let plain = play(new, &g.inputs, &[]).unwrap();
    assert_eq!(play(&old, &g.inputs, &[]).unwrap(), plain);
    // The room's `limits` change. The new bundle has the other table; the old one cannot go on, and says why.
    let limits = [(60, "server", rules("original", "novajs"))];
    let changed = play(new, &g.inputs, &limits).unwrap();
    assert!(changed[..60] == plain[..60] && changed[60] != plain[60]);
    let (tick, why) = play(&old, &g.inputs, &limits).unwrap_err();
    assert!(tick == 60 && why.contains("limits") && why.contains("\"original\""), "{tick}: {why}");
    // A change of `pointDefense` needs no table.
    let pd = [(60, "server", rules("novajs", "original")), (120, "server", rules("novajs", "novajs"))];
    let turned = play(new, &g.inputs, &pd).unwrap();
    assert!(turned != plain && play(&old, &g.inputs, &pd).unwrap() == turned);
    // An ordinary peer sets nothing, and nobody is stuck for it: TS drops it, whatever a bundle has.
    let peer = [(60, "p-ann", rules("original", "original"))];
    assert_eq!(play(new, &g.inputs, &peer).unwrap(), plain);
    assert_eq!(play(&old, &g.inputs, &peer).unwrap(), plain);
}

#[test]
fn an_old_bundle_has_the_caps_of_its_room() {
    let g = fixture::good("cap_refused");
    assert!(g.bundle["statics"].as_array().unwrap().iter().any(|s| s["components"]["RoomRules"]["limits"] == "original"));
    let mut frames = g.inputs.clone();
    frames["records"] = json!([]);
    let plain = play(&g.bundle, &frames, &[]).unwrap();
    assert_eq!(play(&of_old(&g.bundle, "original", "novajs"), &frames, &[]).unwrap(), plain);
    // (Its table is taken for the room's, whichever it was.)
    assert_ne!(play(&of_old(&g.bundle, "novajs", "novajs"), &frames, &[]).unwrap(), plain);
    // Beside both tables an old one is not read.
    let mut both = of_old(&g.bundle, "novajs", "novajs");
    both["rules"]["limits"] = g.bundle["rules"]["limits"].clone();
    assert_eq!(play(&both, &frames, &[]).unwrap(), plain);
    // What the bundle says of the rule against what its room has.
    let (_, why) = play(&of_old(&g.bundle, "original", "original"), &frames, &[]).unwrap_err();
    assert!(why.contains("contradicts itself: rules.pointDefense"), "{why}");
}

/// A joiner's too: its rules are in the baseline.
#[test]
fn an_old_baseline() {
    for g in fixture::joins() {
        let loaded = |b: &Value| load_bundle(&b.to_string()).map(|s| digest(&s.world, &s.data)).unwrap_or_else(|e| panic!("{}: {e}", g.name));
        assert_eq!(loaded(&of_old(&g.bundle, "novajs", "novajs")), loaded(&g.bundle), "{}", g.name);
    }
}

/// The server takes the rules away from a room that began under `original`: it has the defaults then, as in TS (scene `rules_removed`).
#[test]
fn a_room_whose_rules_are_removed() {
    let g = fixture::good("mission_accept");
    let mut new = g.bundle.clone();
    let holder = fixture::good("cap_refused").bundle["statics"].as_array().unwrap().iter().find(|s| s["uuid"] == "room rules").unwrap().clone();
    new["statics"].as_array_mut().unwrap().push(holder);
    new["order"].as_array_mut().unwrap().push(json!("room rules"));
    let removal = json!({"kind": "removeEntity", "uuid": "room rules"});
    let plain = play(&new, &g.inputs, &[]).unwrap();
    let removed = play(&new, &g.inputs, &[(60, "server", removal.clone())]).unwrap();
    assert!(removed[..60] == plain[..60] && removed[60] != plain[60]);
    // (Not a pilot's to remove.)
    assert_eq!(play(&new, &g.inputs, &[(60, "p-ann", removal.clone())]).unwrap(), plain);
    // For an old bundle, which has no table of `novajs`, that step is an error: the world is as before it, and goes on from there without the removal. Then back over it all.
    let mut i = g.inputs.clone();
    let good = i.to_string();
    i["records"].as_array_mut().unwrap().push(json!({"tick": 60, "peerId": "server", "seq": 5000, "inputs": [removal]}));
    let mut s = load_bundle(&of_old(&new, "original", "novajs").to_string()).unwrap();
    let logs = [&i.to_string(), &good].map(|l| InputLog::from_json(l, &mut s.data).unwrap());
    let mut step = |log: &InputLog, t: usize| {
        let before = s.world.snapshot();
        log.apply(&mut s.world, &s.data, t).unwrap();
        let done = sim::try_step(&mut s.world, &s.data, &before);
        (done, digest(&s.world, &s.data), before)
    };
    let mut start = None;
    for t in 0..60 {
        let (done, now, before) = step(&logs[0], t);
        assert_eq!((done, now), (Ok(()), plain[t]));
        start = start.or(Some(before).filter(|_| t == 40));
    }
    let (done, now, _) = step(&logs[0], 60);
    let why = done.unwrap_err();
    assert!(why.contains("\"novajs\"") && now == plain[59], "{why}");
    for t in 60..100 {
        let (done, now, _) = step(&logs[1], t);
        assert_eq!((done, now), (Ok(()), plain[t]));
    }
    s.world.restore_from(&start.unwrap());
    let mut again = Vec::new();
    for t in 40..100 {
        logs[1].apply(&mut s.world, &s.data, t).unwrap();
        sim::step_raw(&mut s.world, &s.data);
        again.push(digest(&s.world, &s.data));
    }
    assert_eq!(again, plain[40..100]);
    // The new one goes back over the removal.
    let mut s = load_bundle(&new.to_string()).unwrap();
    let log = InputLog::from_json(&i.to_string(), &mut s.data).unwrap();
    let mut start = None;
    for t in 0..90 {
        if t == 40 {
            start = Some(s.world.snapshot());
        }
        log.apply(&mut s.world, &s.data, t).unwrap();
        sim::step_raw(&mut s.world, &s.data);
        assert_eq!(digest(&s.world, &s.data), removed[t], "{t}");
    }
    s.world.restore_from(&start.unwrap());
    for t in 40..90 {
        log.apply(&mut s.world, &s.data, t).unwrap();
        sim::step_raw(&mut s.world, &s.data);
        assert_eq!(digest(&s.world, &s.data), removed[t], "again, {t}");
    }
}

/// Whether a refused shot costs the reload is the table's in force. (No scene has 5,120 shots; of the beams there is `beams_novajs`.)
#[test]
fn a_refused_shot_under_novajs() {
    let mut g = fixture::good("cap_refused");
    g.inputs["records"] = json!([]);
    let holder = g.bundle["statics"].as_array_mut().unwrap().iter_mut().find(|s| s["uuid"] == "room rules").unwrap();
    holder["components"]["RoomRules"]["limits"] = json!("novajs");
    let ends = [false, true].map(|costs| {
        let mut b = g.bundle.clone();
        b["rules"]["limits"]["novajs"]["shots"] = json!({"soft": 20, "hard": 20, "refusalReloads": costs});
        play(&b, &g.inputs, &[]).unwrap()
    });
    assert_ne!(ends[0], ends[1]);
}
