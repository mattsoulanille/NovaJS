//! A fleet some of whom are turned away (DESIGN_DERIVE.md 6.2): what the scenes `drop_*` cannot show against TypeScript,
//! which remembers nobody it turned away.

use serde_json::{json, Value};
use sim::digest::digest;
use sim::inputs::InputLog;
use sim::scene::{load_bundle, Scene};
use sim::systems::player::input::Dropped;
use std::ops::Range;

mod fixture;
use fixture::records;

/// Each tick's rows, as (who, because of whom), and its digest.
type Played = Vec<(Vec<(String, String)>, u32)>;

fn play(s: &mut Scene, log: &InputLog, ticks: Range<usize>) -> Played {
    ticks.map(|t| {
        let before = s.world.snapshot();
        let rows = log.apply(&mut s.world, &s.data, t).unwrap();
        sim::try_step(&mut s.world, &s.data, &before).unwrap();
        (rows.into_iter().map(|d| (d.uuid.unwrap_or(d.kind.into()), d.because_of.unwrap_or_default())).collect(), digest(&s.world, &s.data))
    }).collect()
}
fn room(b: &Value, i: &Value) -> (Scene, InputLog) {
    let mut s = load_bundle(&b.to_string()).unwrap();
    let l = InputLog::from_json(&i.to_string(), &mut s.data).unwrap();
    (s, l)
}
fn away(s: &Scene) -> Vec<[String; 2]> {
    s.world.turned_away.iter().map(|t| [s.data.player.peers[t.peer].to_string(), s.data.format_uuid(t.ship)]).collect()
}

/// Who joins between the refusal of a pilot and the rest of the fleet is told whom the room turned away, and drops the
/// same with the same reasons. Who is not told is out of step, and sees so at once.
#[test]
fn a_late_joiner() {
    let g = fixture::good("drop_fleet");
    // (In the first tick, with which the joiner's bundle begins. It changes nothing in the room but the rows.)
    let mut inputs = g.inputs.clone();
    records(&mut inputs)[0]["tick"] = json!(0);
    let (mut room_, log) = room(&g.bundle, &inputs);
    let want = play(&mut room_, &log, 0..300);
    let rows: Vec<_> = want.iter().flat_map(|w| &w.0).map(|r| r.0.as_str()).collect();
    assert_eq!(rows, ["a hire", "lost", "a wing", "a mission's", "setTarget", "another", "its wing", "refundFighter"]);
    let told = [["p-lost", "a hire"], ["p-lost", "lost"], ["p-lost", "a wing"], ["p-lost", "a mission's"]];

    let mut later = inputs.clone();
    records(&mut later).remove(0);
    let mut b = g.bundle.clone();
    let (mut deaf, log) = room(&b, &later);
    assert!(play(&mut deaf, &log, 0..90).iter().zip(&want).all(|(a, b)| a.1 != b.1));
    assert_eq!(play(&mut deaf, &log, 90..91)[0].0, []);
    b["turnedAway"] = json!(told);
    let (mut joiner, log) = room(&b, &later);
    let got = play(&mut joiner, &log, 0..300);
    assert_eq!(got[1..], want[1..]);
    assert_eq!((&got[0].0, got[0].1), (&vec![], want[0].1));
    assert_eq!(away(&joiner), away(&room_));
    // And no row is left of a peer who left.
    for (s, l) in [(&mut joiner, &log)] {
        play(s, l, 300..301);
        assert_eq!(away(s), [[""; 2]; 0]);
    }
}

/// OPEN, for the wire to decide (DESIGN_BASELINE.md 8): TS's baseline has no place for whom a room turned away. In a room that TS runs there is
/// nobody, and an empty list is right. In a room that Rust runs a joiner who gets no list, as below, lets in whom the others turn away, and is never in
/// step with them again. This test is there so that nobody takes it for solved: with a list on the wire the joiner has to be `a_late_joiner`'s.
#[test]
fn a_joiner_without_the_list_is_out_of_step_for_good() {
    let g = fixture::good("drop_fleet");
    let mut inputs = g.inputs.clone();
    records(&mut inputs)[0]["tick"] = json!(0);
    let (mut room_, log) = room(&g.bundle, &inputs);
    play(&mut room_, &log, 0..1);
    assert!(!away(&room_).is_empty());
    records(&mut inputs).remove(0);
    let (mut joiner, later) = room(&g.bundle, &inputs);
    play(&mut joiner, &later, 0..1);
    // (Its wing comes in as well, and has docked by then.)
    let here = |s: &mut Scene| { let u = s.data.input_uuid("another"); s.world.index_of(u).is_some() };
    let (peers, own) = (play(&mut room_, &log, 1..120), play(&mut joiner, &later, 1..120));
    assert_eq!((here(&mut room_), here(&mut joiner)), (false, true));
    assert!(peers.iter().zip(&own).all(|(a, b)| a.1 != b.1));
    // (Also once the peer is gone and the room's own list with it.)
    let (peers, own) = (play(&mut room_, &log, 120..400), play(&mut joiner, &later, 120..400));
    assert!(away(&room_).is_empty());
    assert!(peers.iter().zip(&own).any(|(a, b)| a.1 != b.1));
}

/// A window that begins between the refused pilot and the escorts, and one whose true inputs bring the pilot in: the
/// rows go back with the room.
#[test]
fn a_pilot_who_was_there_after_all() {
    let g = fixture::good("drop_fleet");
    let mut truth = g.inputs.clone();
    let all = records(&mut truth);
    let mut good = all.iter().find(|r| r["tick"] == 500).unwrap().clone();
    all.retain(|r| r["tick"].as_u64().unwrap() < 300);
    good["tick"] = json!(85);
    good["seq"] = json!(50);
    let at = all.iter().position(|r| r["tick"] == 90).unwrap();
    all.insert(at, good);
    let b = &g.bundle;
    let (mut s, log) = room(b, &truth);
    let want = play(&mut s, &log, 0..200);
    let (mut s, truth) = room(b, &truth);
    let guess = truth.without(&[Dropped { tick: 85, peer: "p-lost".into(), seq: Some(50), input: 0, kind: "addEntity", uuid: None, because_of: None, why: String::new(), alone: true }]);
    play(&mut s, &guess, 0..60);
    let snap = s.world.snapshot();
    let first = play(&mut s, &guess, 60..200);
    assert_eq!(first.iter().map(|t| t.0.len()).sum::<usize>(), 3);
    s.world.restore_from(&snap);
    assert_eq!(play(&mut s, &guess, 60..200), first);
    s.world.restore_from(&snap);
    let got = play(&mut s, &truth, 60..200);
    assert_eq!(got[..], want[60..]);
    assert_eq!(got.iter().map(|t| t.0.len()).sum::<usize>(), 0);
    // (The wing docks or is shot by then.)
    let here = ["lost", "another"].map(|u| { let u = s.data.input_uuid(u); s.world.index_of(u).is_some() });
    assert_eq!((here, away(&s).len()), ([true; 2], 0));
}

/// The records of `drop_follower`'s pilot, alone in the room: his own ship, and copies of a good and of a bad one of his fleet.
struct Yard {
    bundle: Value,
    own: Value,
    ships: [Value; 2],
}

impl Yard {
    fn new() -> Yard {
        let g = fixture::good("drop_follower");
        let mut inputs = g.inputs.clone();
        let all: Vec<Value> = records(&mut inputs).iter().flat_map(|r| r["inputs"].as_array().unwrap().clone()).collect();
        let of = |u: &str| all.iter().find(|i| i["kind"] == "addEntity" && i["uuid"] == u).unwrap().clone();
        Yard { bundle: g.bundle.clone(), own: of("ann"), ships: [of("ok"), of("bad")] }
    }

    fn ship(&self, uuid: &str, leader: &str, bad: bool) -> Value {
        let mut v = self.ships[bad as usize].clone();
        v["uuid"] = json!(uuid);
        for c in v["entity"]["components"].as_array_mut().unwrap() {
            if c[0] == "FormationComponent" {
                c[1]["leader"] = json!(leader);
            }
        }
        v
    }

    fn room(&self, records: Vec<Vec<Value>>) -> (Scene, InputLog) {
        let records: Vec<Value> = records.into_iter().enumerate()
            .map(|(t, inputs)| json!({ "tick": t, "peerId": "p-ann", "seq": t, "inputs": inputs })).collect();
        room(&self.bundle, &json!({ "ships": [], "frames": vec![json!([]); records.len()], "records": records }))
    }
}

/// The seeds of a test's rooms, one each: `usual` of them from 1 on, or FLEET_SEEDS=<from>..<to>. (What must have been seen is counted over all of
/// them together. A test of one seed shows what that seed happens to have.)
fn seeds(usual: u64) -> Range<u64> {
    let Ok(v) = std::env::var("FLEET_SEEDS") else { return 1..1 + usual };
    let (from, to) = v.split_once("..").expect("FLEET_SEEDS=<from>..<to>");
    from.parse().unwrap()..to.parse().unwrap()
}

/// An input of `who_falls`: of ship `.0`, behind `.1`.
#[derive(Clone, Copy, Debug, PartialEq)]
enum Of { Good(usize, usize), Bad(usize, usize), Removed(usize), Paid(usize) }

/// Section 6.2's rule, input by input, over again until nobody else falls. Ship 0 is the pilot's, who is here.
fn who_falls(here: &[bool], rows: &[bool], record: &[Of]) -> Vec<bool> {
    let mut falls = vec![false; record.len()];
    loop {
        let (mut now, mut found) = (here.to_vec(), None);
        for (k, of) in record.iter().enumerate() {
            let (Of::Good(_, u) | Of::Paid(u)) = *of else {
                if let Of::Removed(s) = *of { now[s] = false }
                continue;
            };
            let sent = |j: &usize| matches!(record[*j], Of::Good(s, _) if s == u);
            let comes = (k + 1..record.len()).any(|j| sent(&j) && !falls[j]);
            let away = rows[u] || (0..record.len()).any(|j| sent(&j) && falls[j] || matches!(record[j], Of::Bad(s, _) if s == u));
            if !falls[k] && !now[u] && !comes && away {
                found = Some(k);
                break;
            }
            if let (Of::Good(s, _), false) = (*of, falls[k]) { now[s] = true }
        }
        match found {
            Some(k) => falls[k] = true,
            None => return falls,
        }
    }
}

/// Records at random, of few ships: some sent twice, over one that is here, taken out, behind one that comes later or never.
/// What is dropped, and what the room keeps in mind, is what the rule says input by input.
#[test]
fn each_input_is_judged_by_the_room_as_it_is() {
    let yard = Yard::new();
    let name = |k: usize| if k == 0 { "ann".to_string() } else { format!("s{k}") };
    const SHIPS: usize = 6;
    let mut seen = [0; 4];
    for seed in seeds(120) {
        let mut r = detmath::Random::new(seed as u32);
        let mut n = |most: usize| (r.next() * most as f64) as usize;
        let log: Vec<Vec<Of>> = (0..12).map(|_| (0..1 + n(9)).map(|_| {
            let (s, u) = (1 + n(SHIPS - 1), n(SHIPS));
            match n(10) { 0..5 => Of::Good(s, u), 5..8 => Of::Bad(s, u), 8 => Of::Removed(s), _ => Of::Paid(s) }
        // (One that names itself names nobody.)
        }).filter(|o| !matches!(o, Of::Good(s, u) | Of::Bad(s, u) if s == u)).collect()).collect();
        let json = |o: &Of| match *o {
            Of::Good(s, u) => yard.ship(&name(s), &name(u), false),
            Of::Bad(s, u) => yard.ship(&name(s), &name(u), true),
            Of::Removed(s) => json!({ "kind": "removeEntity", "uuid": name(s) }),
            Of::Paid(s) => json!({ "kind": "refundFighter", "refund": { "carrier": name(s), "bayWeaponId": "nova:133" } }),
        };
        let records = std::iter::once(vec![yard.own.clone()]).chain(log.iter().map(|r| r.iter().map(json).collect())).collect();
        let (mut s, inputs) = yard.room(records);
        assert_eq!(inputs.apply(&mut s.world, &s.data, 0).unwrap(), []);
        let ids: Vec<_> = (0..SHIPS).map(|k| s.data.input_uuid(&name(k))).collect();
        for (t, record) in log.iter().enumerate() {
            let here: Vec<bool> = ids.iter().map(|u| s.world.index_of(*u).is_some()).collect();
            let mut rows: Vec<bool> = ids.iter().map(|u| s.world.turned_away.iter().any(|t| t.ship == *u)).collect();
            assert!((0..SHIPS).all(|k| !(here[k] && rows[k])));
            let falls = who_falls(&here, &rows, record);
            let got = inputs.apply(&mut s.world, &s.data, t + 1).unwrap();
            assert!(got.iter().all(|d| d.kind != "refundFighter" || d.because_of.is_some()), "{got:?}");
            let want: Vec<usize> = (0..record.len()).filter(|&k| falls[k] || matches!(record[k], Of::Bad(..))).collect();
            assert_eq!(got.iter().map(|d| d.input as usize).collect::<Vec<_>>(), want, "seed {seed}: {here:?} {rows:?} {record:?}");
            for (k, o) in record.iter().enumerate() {
                if let (Of::Bad(s, _), _) | (Of::Good(s, _), true) = (o, falls[k]) { rows[*s] = true }
                seen[0] += (falls[k]) as usize;
                seen[1] += matches!(o, Of::Good(_, u) if !falls[k] && *u != 0 && rows[*u]) as usize;
            }
            for k in 0..SHIPS {
                let now = s.world.index_of(ids[k]).is_some();
                assert_eq!(s.world.turned_away.iter().filter(|t| t.ship == ids[k]).count(), (rows[k] && !now) as usize, "{record:?}");
                seen[2] += (rows[k] && now) as usize;
                seen[3] += (rows[k] && !now) as usize;
            }
        }
    }
    assert!(seen.iter().all(|n| *n > 50), "{seen:?}");
}

/// An input of a peer in `every_outcome_follows_from_the_others`: the pilot's own ship; ship `.0` behind `.1`, a good one, one that the engine turns
/// away, one that says of nobody that it is theirs; one taken out; a fighter paid to one.
#[derive(Clone, Copy, Debug, PartialEq)]
enum Any { Own, Good(usize, usize), Bad(usize, usize), Loose(usize, usize), Removed(usize), Paid(usize) }

/// Two peers, whose pilots leave and come in anew, send ships under the same few names, their pilots' own among them. What became of each input is what
/// section 6.2 says of it, given what became of the others and who was here at that moment: a name taken, let go or held by
/// somebody else earlier in the record counts as it is then, and what a peer's earlier records left counts until that peer's pilot is in anew.
#[test]
fn every_outcome_follows_from_the_others() {
    let yard = Yard::new();
    let name = |k: usize| match k { 0 => "ann".to_string(), 1 => "ben".to_string(), k => format!("s{k}") };
    const SHIPS: usize = 6;
    let peers = ["p-ann", "p-ben"];
    let theirs = |mut v: Value, p: usize| {
        for c in v["entity"]["components"].as_array_mut().unwrap() {
            if c[0] == "MultiplayerData" { c[1]["owner"] = json!(peers[p]) }
            if c[0] == "ControlledBy" { c[1]["peerId"] = json!(peers[p]) }
            if c[0] == "PlayerEscort" { (c[1]["player"], c[1]["parent"]) = (json!(name(p)), json!(name(p))) }
        }
        v
    };
    let json = |p: usize, o: &Any| match *o {
        Any::Own => { let mut v = theirs(yard.own.clone(), p); v["uuid"] = json!(name(p)); v }
        Any::Good(s, u) => theirs(yard.ship(&name(s), &name(u), false), p),
        Any::Bad(s, u) => theirs(yard.ship(&name(s), &name(u), true), p),
        Any::Loose(s, u) => {
            let mut v = theirs(yard.ship(&name(s), &name(u), false), p);
            v["entity"]["components"].as_array_mut().unwrap().retain(|c| c[0] != "MultiplayerData");
            v
        }
        Any::Removed(s) => json!({ "kind": "removeEntity", "uuid": name(s) }),
        Any::Paid(s) => json!({ "kind": "refundFighter", "refund": { "carrier": name(s), "bayWeaponId": "nova:133" } }),
    };
    let mut seen = std::collections::BTreeMap::new();
    // (In the last three one who falls changes what a `removeEntity` takes out, and nobody's coming in: the record has to be gone through once more.)
    for seed in seeds(600).chain([2562, 3847, 6564]) {
        let mut r = detmath::Random::new(seed as u32);
        let mut n = |most: usize| (r.next() * most as f64) as usize;
        let log: Vec<(usize, Vec<Any>)> = (0..16).map(|t| if t < 2 { (t, vec![Any::Own]) } else {
            (n(2), (0..1 + n(8)).map(|_| {
                let (s, u) = (n(SHIPS), n(SHIPS));
                match n(30) { 0..8 => Any::Good(s, u), 8..15 => Any::Bad(s, u), 15 => Any::Loose(s, u), 16..18 => Any::Own, 18..27 => Any::Removed(s), _ => Any::Paid(u) }
            }).filter(|o| !matches!(o, Any::Good(s, u) | Any::Bad(s, u) | Any::Loose(s, u) if s == u)).collect())
        }).collect();
        let records: Vec<Value> = log.iter().enumerate().map(|(t, (p, r))| json!({ "tick": t, "peerId": peers[*p], "seq": t,
            "inputs": r.iter().map(|o| json(*p, o)).collect::<Vec<_>>() })).collect();
        let (mut s, inputs) = room(&yard.bundle, &json!({ "ships": [], "frames": vec![json!([]); records.len()], "records": records }));
        let ids: Vec<_> = (0..SHIPS).map(|k| s.data.input_uuid(&name(k))).collect();
        // Who holds a name: nobody, a peer, or a ship that is nobody's (2).
        let mut held = [None; SHIPS];
        for (t, (p, record)) in log.iter().enumerate() {
            let rows = |s: &Scene| ids.iter().map(|u| peers.map(|p| s.world.turned_away.iter().any(|t| *s.data.player.peers[t.peer] == *p && t.ship == *u))).collect::<Vec<_>>();
            let before = rows(&s);
            let got = inputs.apply(&mut s.world, &s.data, t).unwrap();
            let dropped: Vec<bool> = (0..record.len()).map(|k| got.iter().any(|d| d.input as usize == k)).collect();
            // As it went: who held the names at each input, and whom TS itself did not let in.
            let (mut at, mut ts) = (Vec::new(), Vec::new());
            for (k, o) in record.iter().enumerate() {
                at.push(held);
                let brings = match *o { Any::Own => Some((*p, *p)), Any::Good(s, _) | Any::Bad(s, _) => Some((s, *p)), Any::Loose(s, _) => Some((s, 2)), _ => None };
                ts.push(brings.is_some_and(|(s, _)| held[s].is_some_and(|h| h != *p)));
                if let (Some((s, by)), false) = (brings, dropped[k]) { held[s] = Some(by) }
                if let Any::Removed(s) = *o { if held[s] == Some(*p) { held[s] = None } }
            }
            assert_eq!(held.map(|h| h.is_some()).to_vec(), ids.iter().map(|u| s.world.index_of(*u).is_some()).collect::<Vec<_>>(), "seed {seed}: {record:?}");
            let ship = |k: usize| match record[k] { Any::Own => Some(*p), Any::Good(s, _) | Any::Bad(s, _) | Any::Loose(s, _) => Some(s), _ => None };
            let turned = |k: usize| ship(k).is_some() && dropped[k] && !ts[k];
            let anew = (0..record.len()).find(|&k| record[k] == Any::Own && !dropped[k]);
            for (k, o) in record.iter().enumerate() {
                // (An escort names its pilot as well.)
                let names = match *o { Any::Good(s, u) | Any::Loose(s, u) => vec![u, *p].into_iter().filter(|u| *u != s).collect(), Any::Paid(u) => vec![u], _ => vec![] };
                if names.is_empty() {
                    assert_eq!(dropped[k], ts[k] || matches!(o, Any::Bad(..)), "seed {seed}: {k} of {record:?}");
                    continue;
                }
                let of = |u: usize| {
                    let row = before[u][*p] && anew.is_none_or(|a| k < a);
                    let away = row || (0..record.len()).any(|j| ship(j) == Some(u) && turned(j));
                    let comes = (k + 1..record.len()).any(|j| ship(j) == Some(u) && !dropped[j]);
                    (at[k][u].is_none(), row, away, comes)
                };
                let falls = !ts[k] && names.iter().any(|u| { let (gone, _, away, comes) = of(*u); gone && away && !comes });
                assert_eq!(dropped[k], ts[k] || falls, "seed {seed}: {k} of {record:?} by {p}: {before:?}, {:?}", at[k]);
                for u in names {
                    let (gone, row, away, comes) = of(u);
                    *seen.entry(match () {
                        _ if ts[k] => "not let in by TS",
                        _ if !gone => "all are here",
                        _ if comes && away => "comes later",
                        _ if away && row && anew.is_some() => "falls by an earlier record, ahead of its pilot",
                        _ if away && row => "falls by an earlier record",
                        _ if away => "falls by its own record",
                        _ if before[u][*p] => "its pilot is here anew",
                        _ if before[u][1 - *p] => "away for the other peer alone",
                        _ => "nobody ever sent it",
                    }).or_insert(0) += 1;
                }
            }
            // The room keeps in mind whom the engine turned away and who is not here.
            let after = rows(&s);
            for u in 0..SHIPS {
                // (While somebody is here by that name, it is nobody's to miss.)
                if held[u].is_some() { continue }
                let mine = before[u][*p] && anew.is_none() || (0..record.len()).any(|j| ship(j) == Some(u) && turned(j));
                assert_eq!((after[u][*p], after[u][1 - *p]), (mine, before[u][1 - *p]), "seed {seed}: {} after {record:?}: {before:?}", name(u));
            }
            *seen.entry("a pilot whom TS does not let in").or_insert(0) += (0..record.len()).filter(|&k| record[k] == Any::Own && ts[k]).count();
        }
    }
    assert!(seen.len() == 10 && seen.values().all(|n| *n >= 20), "{seen:?}");
}

/// A ship that a record brings and that is nobody's cannot be taken out by the same record: it is there for one who names it, and so is that one for
/// who comes ahead of him.
#[test]
fn nobodys_ship() {
    let yard = Yard::new();
    let mut own = yard.own.clone();
    own["uuid"] = json!("ann");
    let owner = own["entity"]["components"].as_array().unwrap().iter().find(|c| c[0] == "ControlledBy").unwrap()[1]["peerId"].clone();
    let mut loose = yard.ship("s2", "ann", false);
    loose["entity"]["components"].as_array_mut().unwrap().retain(|c| c[0] != "MultiplayerData");
    let second = vec![yard.ship("s2", "ann", true), loose, json!({ "kind": "removeEntity", "uuid": "s2" }), yard.ship("s3", "s4", false), yard.ship("s4", "s2", false)];
    let records = [vec![own], second].into_iter().enumerate().map(|(t, inputs)| json!({ "tick": t, "peerId": owner, "seq": t, "inputs": inputs })).collect::<Vec<_>>();
    let (mut s, log) = room(&yard.bundle, &json!({ "ships": [], "frames": [[], []], "records": records }));
    log.apply(&mut s.world, &s.data, 0).unwrap();
    let dropped: Vec<usize> = log.apply(&mut s.world, &s.data, 1).unwrap().iter().map(|d| d.input as usize).collect();
    assert_eq!((dropped, away(&s).len()), (vec![0], 0));
}

/// A record in which the fall of one is what lets the other in, and the other's coming is what the one waits for: no answer agrees with itself. It is judged all the
/// same, and nobody comes in without one that was turned away.
#[test]
fn a_record_without_an_answer() {
    let yard = Yard::new();
    let away_ = vec![yard.ship("s2", "ann", true), yard.ship("s3", "ann", true)];
    // The pilot's name goes to a ship that is nobody's, behind s2; the pilot can come in anew only if that one falls; and if he does,
    // s2 comes behind s3, of whom he is told nothing any more.
    let mut loose = yard.ship("ann", "s2", false);
    loose["entity"]["components"].as_array_mut().unwrap().retain(|c| c[0] != "MultiplayerData");
    let record = vec![json!({ "kind": "removeEntity", "uuid": "ann" }), loose, yard.own.clone(), yard.ship("s2", "s3", false)];
    let (mut s, log) = yard.room(vec![vec![yard.own.clone()], away_, record]);
    let dropped: Vec<Vec<usize>> = (0..3).map(|t| log.apply(&mut s.world, &s.data, t).unwrap().iter().map(|d| d.input as usize).collect()).collect();
    assert_eq!(dropped, [vec![], vec![0, 1], vec![1, 3]]);
    let here = ["ann", "s2", "s3"].map(|u| { let u = s.data.input_uuid(u); s.world.index_of(u).is_some() });
    assert_eq!(here, [true, false, false], "{:?}", away(&s));
}

/// A ship that was turned away, and that a mission then brings by the same name after all: who names it is not without it.
#[test]
fn a_missions_ship() {
    let yard = Yard::new();
    let accept = |bad: bool| {
        let mut ship = yard.ship("s2", "ann", bad);
        let mut entity = ship["entity"].take();
        let c = entity["components"].as_array_mut().unwrap();
        c.retain(|c| !["MovementPhysics", "Missions", "PlayerEscort", "MultiplayerData"].contains(&c[0].as_str().unwrap()));
        c.push(json!(["MissionShipComponent", { "mission": "nova:128", "owner": "ann" }]));
        json!({ "kind": "acceptMission", "accepted": { "missionId": "nova:128", "mission": { "id": "nova:128", "acceptedDay": 0, "acceptedAt": "planet nova:128", "travelPlanet": null, "returnPlanet": null,
            "cargoType": -1, "cargoQty": 0, "cargoLoaded": false, "travelDone": false, "deadlineDay": null, "shipObjective": { "goal": 3, "systemId": null, "shipStart": 0,
            "behavior": 1, "dudeId": "nova:128", "total": 1, "satisfied": 0, "complete": false, "failed": false, "shipDonePending": false, "live": [] } }, "ships": [{ "uuid": "s2", "entity": entity }] } })
    };
    let mut own = yard.own.clone();
    own["uuid"] = json!("ann");
    let c = own["entity"]["components"].as_array_mut().unwrap();
    c.retain(|c| c[0] != "Missions");
    c.push(json!(["Missions", []]));
    let owner = own["entity"]["components"].as_array().unwrap().iter().find(|c| c[0] == "ControlledBy").unwrap()[1]["peerId"].clone();
    for (with, falls) in [(None, true), (Some(false), false), (Some(true), true)] {
        let mut second = vec![yard.ship("s2", "ann", true)];
        second.extend(with.map(accept));
        second.push(yard.ship("s3", "s2", false));
        let records = [vec![own.clone()], second].into_iter().enumerate().map(|(t, inputs)| json!({ "tick": t, "peerId": owner, "seq": t, "inputs": inputs })).collect::<Vec<_>>();
        let (mut s, log) = room(&yard.bundle, &json!({ "ships": [], "frames": [[], []], "records": records }));
        for t in 0..2 {
            log.apply(&mut s.world, &s.data, t).unwrap();
        }
        let here = ["ann", "s2", "s3"].map(|u| { let u = s.data.input_uuid(u); s.world.index_of(u).is_some() });
        assert_eq!(here, [true, with == Some(false), !falls], "{with:?}: {:?}", away(&s));
    }
}

/// As many ships as a record may bring, each behind the one before it, whose first is turned away; and as many behind one.
/// (What a peer sends must not hold up the room.)
#[test]
fn a_long_file_of_ships() {
    let yard = Yard::new();
    const MOST: usize = 2000;
    let name = |k: usize| format!("s{k}");
    for turn in 0..3 {
        // (In the order that they fly in, the other way around, and all behind the first.)
        let mut ships: Vec<Value> = (0..MOST).map(|k| yard.ship(&name(k), &name(if turn == 2 { 0 } else { k.saturating_sub(1) }), k == 0)).collect();
        if turn == 1 {
            ships.reverse();
        }
        let (mut s, log) = yard.room(vec![vec![yard.own.clone()], ships]);
        log.apply(&mut s.world, &s.data, 0).unwrap();
        let at = std::time::Instant::now();
        assert_eq!(log.apply(&mut s.world, &s.data, 1).unwrap().len(), MOST);
        let took = at.elapsed();
        assert_eq!(s.world.turned_away.len(), MOST);
        assert!(took.as_millis() < 300, "{turn}: {took:?}");
    }
}
