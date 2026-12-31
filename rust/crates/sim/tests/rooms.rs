//! Rooms that live long, and rooms side by side. Nothing the engine refuses may
//! depend on how long a room has lived, on how its inputs came in, or on what
//! another room of the same thread does.

use serde_json::{json, Value};
use sim::digest::digest;
use sim::inputs::InputLog;
use sim::scene::{load_bundle, Scene};
use sim::snapshot::Snapshot;

mod fixture;

fn load(name: &str) -> Scene {
    load_bundle(&fixture::good(name).bundle.to_string()).unwrap()
}

/// The log of one tick: its records alone.
fn tick(records: &[Value]) -> String {
    json!({"ships": [], "frames": [], "records": records}).to_string()
}

fn record(tick: u64, peer: &str, input: Value) -> Value {
    json!({"tick": tick, "peerId": peer, "seq": tick, "inputs": [input]})
}

struct Room {
    s: Scene,
    before: Snapshot,
}

impl Room {
    fn new(s: Scene) -> Room {
        let before = s.world.snapshot();
        Room { s, before }
    }
    /// Reads and applies a log's tick `t`, and steps.
    fn step(&mut self, log: &str, t: u64) -> Result<(), String> {
        let log = InputLog::from_json(log, &mut self.s.data)?;
        self.go(&log, t)
    }
    fn go(&mut self, log: &InputLog, t: u64) -> Result<(), String> {
        self.s.world.snapshot_into(&mut self.before);
        log.apply(&mut self.s.world, &self.s.data, t as usize)?;
        sim::try_step(&mut self.s.world, &self.s.data, &self.before)
    }
    fn digest(&self) -> u32 {
        digest(&self.s.world, &self.s.data)
    }
}

fn effects(key: &str, v: Value) -> Value {
    json!({"kind": "refuseMission", "refused": {"missionId": "nova:128", key: v}})
}

fn accepted(id: &str) -> Value {
    json!([id, {"acceptedDay": 0, "acceptedAt": "planet nova:128", "cargoType": -1, "cargoQty": 0, "cargoLoaded": false,
        "travelDone": false, "id": id, "travelPlanet": null, "returnPlanet": null, "deadlineDay": null}])
}

/// Hundreds of ticks, every one a log of its own, of a room that rolls back 10
/// ticks every 25, reading their logs again, and that starts again from a
/// snapshot in another engine every 100. `inputs(t)`: what happens before tick t.
fn long(name: &str, ticks: u64, inputs: impl Fn(u64) -> Vec<Value>) -> Room {
    let mut room = Room::new(load(name));
    let mut states: Vec<(Snapshot, u32)> = Vec::new();
    let mut done = 0;
    while done < ticks {
        states.truncate(done as usize);
        states.push((room.s.world.snapshot(), room.digest()));
        room.step(&tick(&inputs(done)), done).unwrap_or_else(|e| panic!("{name}, tick {done}: {e}"));
        done += 1;
        let again = |room: &mut Room, from: u64| {
            for t in from..done {
                assert_eq!(room.digest(), states[t as usize].1, "{name}, tick {t} again");
                room.step(&tick(&inputs(t)), t).unwrap_or_else(|e| panic!("{name}, tick {t} again: {e}"));
            }
        };
        if done % 25 == 0 {
            let now = room.digest();
            room.s.world.restore_from(&states[done as usize - 10].0);
            again(&mut room, done - 10);
            assert_eq!(room.digest(), now);
        }
        if done % 100 == 0 {
            // (A new engine knows the names of its own inputs only. Its uuids
            // and strings are numbered as they come, so it reads every log.)
            let now = room.digest();
            room = Room::new(load(name));
            again(&mut room, 0);
            assert_eq!(room.digest(), now);
        }
    }
    room
}

/// Far more hails for tribute than a pilot can be owed set strings.
#[test]
fn a_room_of_many_hails() {
    long("player_tribute", 400, |t| ["alice", "Bea", "carol", "dave"].into_iter().map(|p| {
        let target = ["planet nova:128", "planet nova:133", "planet nova:134"][(t % 3) as usize];
        record(t, p, json!({"kind": "hail", "action": {"kind": "demandTribute", "target": target}}))
    }).collect());
}

/// 100 kinds of cargo and 100 missions, each gone before the next comes, and
/// every oütf an input may give.
#[test]
fn a_room_where_much_comes_and_goes() {
    let mut any = load("mission_accept");
    let outfits: Vec<String> = (128..181).map(|k| format!("nova:{k}")).filter(|k| {
        let one = tick(&[record(0, "p-cy", effects("outfitsDelta", json!([[k, 1]])))]);
        InputLog::from_json(&one, &mut any.data).unwrap().refused().next().is_none()
    }).collect();
    assert!(outfits.len() > 5, "{outfits:?}");
    let junk = |k: u64, n: i32| json!([[format!("junk:nova:{}", 500 + k), n]]);
    let room = long("mission_accept", 400, |t| {
        let k = t / 4;
        let kind = &outfits[k as usize % outfits.len()];
        let mission = format!("nova:{}", 400 + k);
        let (some, others) = match t % 4 {
            0 => (effects("outfitsDelta", json!([[kind, 1]])), effects("cargoDelta", junk(k, 1))),
            1 => (effects("missionsStarted", json!([accepted(&mission)])), effects("creditsDelta", json!(1))),
            2 => (effects("outfitsDelta", json!([[kind, -1]])), effects("cargoDelta", junk(k, -1))),
            _ => (effects("missionsEnded", json!([mission])), effects("creditsDelta", json!(-1))),
        };
        vec![record(t, "p-cy", some), record(t, "p-cy", others)]
    });
    assert!(room.s.data.missions.defs.len() >= 100 && room.s.data.cargo_keys.len() >= 100);
}

/// A log's ticks are what its caller counts by, however far that is: a room
/// that has played for a month goes on as one that starts.
#[test]
fn a_log_of_a_very_late_tick() {
    for name in ["mission_accept", "player_tribute", "pilot_records", "player_arrive"] {
        let g = fixture::good(name);
        let frames = g.inputs["frames"].clone();
        let ticks = frames.as_array().unwrap().len() as u64;
        let mut want = Room::new(load(name));
        let log = InputLog::from_json(&g.inputs.to_string(), &mut want.s.data).unwrap();
        let want: Vec<u32> = (0..ticks).map(|t| { want.go(&log, t).unwrap(); want.digest() }).collect();
        for from in [30 * 24 * 3600 * 60, (1 << 40) + 7] {
            let mut late = g.inputs.clone();
            for r in late["records"].as_array_mut().unwrap() {
                r["tick"] = json!(r["tick"].as_u64().unwrap() + from);
            }
            late["frames"] = json!([]);
            let mut room = Room::new(load(name));
            let players = InputLog::from_json(&late.to_string(), &mut room.s.data).unwrap();
            let ships = InputLog::from_json(&json!({"ships": g.inputs["ships"], "frames": frames}).to_string(), &mut room.s.data).unwrap();
            for t in 0..ticks {
                room.s.world.snapshot_into(&mut room.before);
                ships.apply(&mut room.s.world, &room.s.data, t as usize).unwrap();
                room.go(&players, from + t).unwrap();
                assert_eq!(room.digest(), want[t as usize], "{name}, tick {from} + {t}");
            }
        }
    }
}

/// The room's own clock after a month: ticks, ms and ids.
#[test]
fn a_room_a_month_old() {
    for g in fixture::fixture() {
        let mut b = g.bundle.clone();
        let time = &mut b["genesis"]["time"];
        let frame = 30.0 * 24.0 * 3600.0 * 60.0;
        let ms = frame * time["delta_ms"].as_f64().unwrap();
        // (What the bundle itself times by that clock stays in the past.)
        time["frame"] = json!(frame);
        time["time"] = json!(ms);
        b["genesis"]["idCounter"] = json!(4_000_000_000u64);
        let mut room = Room::new(load_bundle(&b.to_string()).unwrap_or_else(|e| panic!("{}: {e}", g.name)));
        let log = InputLog::from_json(&g.inputs.to_string(), &mut room.s.data).unwrap();
        let mut half = (Snapshot::new(), 0);
        for t in 0..200 {
            if t == 100 {
                half = (room.s.world.snapshot(), 0);
            }
            room.go(&log, t).unwrap_or_else(|e| panic!("{}, tick {t}: {e}", g.name));
        }
        half.1 = room.digest();
        room.s.world.restore_from(&half.0);
        for t in 100..200 {
            room.go(&log, t).unwrap();
        }
        assert_eq!(room.digest(), half.1, "{}", g.name);
    }
}

/// So many came and went since the first ones that it takes 64 bits to say.
#[test]
fn a_room_that_has_seen_billions_come_and_go() {
    let g = fixture::good("mission_boarding");
    let mut near = Room::new(load("mission_boarding"));
    let mut far = Room::new(load("mission_boarding"));
    let log = InputLog::from_json(&g.inputs.to_string(), &mut near.s.data).unwrap();
    let same = InputLog::from_json(&g.inputs.to_string(), &mut far.s.data).unwrap();
    far.s.world.next_insertion += (1 << 33) + 5;
    for t in 0..200 {
        near.go(&log, t).unwrap();
        far.go(&same, t).unwrap();
        sim::snapshot::verify_roundtrip(&far.s.world).unwrap();
        far.before = far.s.world.snapshot();
        far.s.world.restore_from(&far.before);
        assert_eq!(near.digest(), far.digest(), "tick {t}");
    }
    assert!(far.s.world.entities.last().unwrap().insertion_order > 1 << 33);
}

/// Ids are numbered in 32 bits. The one after the last is the first again.
#[test]
fn a_room_that_runs_out_of_ids() {
    let g = fixture::good("asteroid_mining");
    let mut b = g.bundle.clone();
    b["genesis"]["idCounter"] = json!(u32::MAX - 3);
    let mut room = Room::new(load_bundle(&b.to_string()).unwrap());
    let log = InputLog::from_json(&g.inputs.to_string(), &mut room.s.data).unwrap();
    // (Past the last one, and not so far that it meets those that the bundle has: in a real room four thousand million lie between.)
    let round = (0..300).find(|&t| { room.go(&log, t).unwrap(); room.s.world.id_counter < u32::MAX / 2 });
    assert!(round.is_some() && room.s.world.id_counter < 100, "{}", room.s.world.id_counter);
}

// ---- side by side

/// Its digest after each tick, void ones included.
fn alone(name: &str, ticks: u64) -> Vec<u32> {
    let mut r = Room::new(load(name));
    let log = InputLog::from_json(&fixture::good(name).inputs.to_string(), &mut r.s.data).unwrap();
    (0..ticks).map(|t| { r.go(&log, t).unwrap(); r.digest() }).collect()
}

/// Two rooms of one thread, whose calls alternate, one of which fails all the
/// time: each is as if it were alone.
#[test]
fn two_rooms_do_not_meet() {
    let names = ["mission_boarding", "pilot_records", "player_arrive", "mission_leaves", "ai2_miners"];
    for (k, &x) in names.iter().enumerate() {
        let y = names[(k + 1) % names.len()];
        let ticks = 200;
        let want = [alone(x, ticks), alone(y, ticks)];
        let mut rooms = [x, y].map(|n| Room::new(load(n)));
        let logs = [0, 1].map(|i| InputLog::from_json(&fixture::good([x, y][i]).inputs.to_string(), &mut rooms[i].s.data).unwrap());
        rooms[0].s.world.outbox.on = true;
        for t in 0..ticks {
            // The first room's tick fails between the second's inputs and its step.
            for r in &mut rooms {
                r.s.world.snapshot_into(&mut r.before);
            }
            let events = rooms[0].s.world.outbox.out.len();
            for i in [0, 1] {
                logs[i].apply(&mut rooms[i].s.world, &rooms[i].s.data, t as usize).unwrap();
            }
            let [a, b] = &mut rooms;
            a.s.world.fault = Some("planted".into());
            assert_eq!(sim::try_step(&mut a.s.world, &a.s.data, &a.before), Err("planted".into()));
            assert_eq!(sim::try_step(&mut b.s.world, &b.s.data, &b.before), Ok(()), "{x} and {y}, tick {t}");
            assert_eq!(a.s.world.outbox.out.len(), events, "{x}, tick {t}: events of a void tick or its inputs");
            a.go(&logs[0], t).unwrap();
            assert_eq!([a.digest(), b.digest()], [want[0][t as usize], want[1][t as usize]], "{x} and {y}, tick {t}");
        }
        assert!(rooms[1].s.world.outbox.out.is_empty(), "{y}: nobody asked for its events");
    }
}

/// What a void tick would have shown is not shown; what the tick shows once it
/// is done is.
#[test]
fn a_void_tick_shows_nothing() {
    let g = fixture::good("mission_boarding");
    let mut r = Room::new(load_bundle(&g.bundle.to_string()).unwrap());
    let log = InputLog::from_json(&g.inputs.to_string(), &mut r.s.data).unwrap();
    r.s.world.outbox.on = true;
    let mut shown = 0;
    for t in 0..300 {
        let had = r.s.world.outbox.out.len();
        r.go(&log, t).unwrap();
        let events = r.s.world.outbox.out.split_off(had);
        if events.is_empty() {
            continue;
        }
        shown += 1;
        let before = std::mem::replace(&mut r.before, Snapshot::new());
        r.s.world.restore_from(&before);
        let at = r.digest();
        log.apply(&mut r.s.world, &r.s.data, t as usize).unwrap();
        r.s.world.fault = Some("planted".into());
        assert!(sim::try_step(&mut r.s.world, &r.s.data, &before).is_err());
        assert_eq!((r.s.world.outbox.out.len(), r.digest()), (had, at), "tick {t}");
        assert_eq!(r.s.world.fault, None);
        r.go(&log, t).unwrap();
        assert_eq!(format!("{:?}", &r.s.world.outbox.out[had..]), format!("{events:?}"), "tick {t}");
    }
    assert!(shown > 0, "no event at all");
}

/// What NO_PANIC.md tells the caller to do with a tick that is void: once more
/// without its inputs, and if that is void too the room is over.
#[derive(Debug, PartialEq)]
enum Ticked {
    Done,
    WithoutInputs(String),
    Over(String),
}

/// `bad`: what a tick cannot do, given whether it has its inputs.
fn by_the_rule(r: &mut Room, log: &InputLog, t: u64, bad: &dyn Fn(bool) -> Option<String>) -> Ticked {
    let Room { s, before } = r;
    s.world.snapshot_into(before);
    let mut step = |inputs: bool| {
        if inputs {
            log.apply(&mut s.world, &s.data, t as usize)?;
        }
        s.world.fault = bad(inputs);
        sim::try_step(&mut s.world, &s.data, before)
    };
    let Err(why) = step(true) else { return Ticked::Done };
    match step(false) {
        Ok(()) => Ticked::WithoutInputs(why),
        Err(why) => Ticked::Over(why),
    }
}

/// Two peers that follow the rule stay alike, whether a tick's inputs were at fault
/// or the room.
#[test]
fn a_void_tick_by_the_rule() {
    let g = fixture::good("mission_accept");
    let planted = || Some("planted".to_string());
    let peer = || {
        let mut r = Room::new(load("mission_accept"));
        let log = InputLog::from_json(&g.inputs.to_string(), &mut r.s.data).unwrap();
        (r, log)
    };
    let ([mut a, mut b], [la, lb]) = { let ((a, la), (b, lb)) = (peer(), peer()); ([a, b], [la, lb]) };
    // The inputs of tick 30 are at fault: the room goes on as one that never had them.
    let (mut without, _) = peer();
    let mut inputs = g.inputs.clone();
    inputs["records"].as_array_mut().unwrap().retain(|r| r["tick"] != 30);
    let less = InputLog::from_json(&inputs.to_string(), &mut without.s.data).unwrap();
    assert!(a.digest() == without.digest());
    for t in 0..100 {
        let bad = |inputs: bool| planted().filter(|_| t == 30 && inputs);
        let done = [by_the_rule(&mut a, &la, t, &bad), by_the_rule(&mut b, &lb, t, &bad)];
        let want = if t == 30 { Ticked::WithoutInputs("planted".into()) } else { Ticked::Done };
        assert!(done.iter().all(|d| *d == want), "tick {t}: {done:?}");
        without.go(&less, t).unwrap();
        assert_eq!([a.digest(), b.digest()], [without.digest(); 2], "tick {t}");
    }
    // The room is: it is over, with a reason, as it was after its last tick, however often it is asked.
    let at = a.digest();
    for _ in 0..3 {
        assert_eq!(by_the_rule(&mut a, &la, 100, &|_| planted()), Ticked::Over("planted".into()));
        assert_eq!(a.digest(), at);
    }
}

/// A guess on which a tick is void says nothing about the room: the caller holds there, and when the true
/// inputs of an earlier tick have come it goes back and plays on. In the same window an
/// input is dropped, now before the void tick, now behind it, each time with the same row.
#[test]
fn a_void_tick_that_is_rolled_back() {
    let g = fixture::good("mission_accept");
    let with = |extra: &[(u64, Value)]| {
        let mut i = g.inputs.clone();
        let all = i["records"].as_array_mut().unwrap();
        all.extend(extra.iter().map(|(t, v)| json!({"tick": t, "peerId": "zed", "seq": 100_000 + t, "inputs": [v]})));
        all.sort_by_key(|r| r["tick"].as_u64());
        i.to_string()
    };
    let bad = |t: u64| (t, json!({"kind": "dance"}));
    let late = (38, json!({"kind": "setTarget", "target": null}));
    for (dropped, void) in [(41u64, 45u64), (45, 41), (43, 43)] {
        let mut r = Room::new(load("mission_accept"));
        let mut straight = Room::new(load("mission_accept"));
        let truth = with(&[late.clone(), bad(dropped)]);
        let (guess, truth, known) = (with(&[bad(dropped)]), truth.clone(), InputLog::from_json(&truth, &mut straight.s.data).unwrap());
        let [guess, truth] = [guess, truth].map(|l| InputLog::from_json(&l, &mut r.s.data).unwrap());
        let rows = |r: &mut Room, log: &InputLog, t: u64| {
            r.s.world.snapshot_into(&mut r.before);
            let rows = log.apply(&mut r.s.world, &r.s.data, t as usize).unwrap();
            assert_eq!(rows.len(), (t == dropped) as usize, "tick {t}");
            format!("{rows:?}")
        };
        let mut want = Vec::new();
        for t in 0..100 {
            let said = rows(&mut straight, &known, t);
            sim::try_step(&mut straight.s.world, &straight.s.data, &straight.before).unwrap();
            want.push((said, straight.digest()));
        }
        let mut ring = Vec::new();
        for t in 0..=void {
            ring.push(r.s.world.snapshot());
            let said = rows(&mut r, &guess, t);
            assert!(t != dropped || said == want[t as usize].0);
            if t < void {
                sim::try_step(&mut r.s.world, &r.s.data, &r.before).unwrap();
            }
        }
        // Void with its inputs, and without: held there, and not over.
        for _ in 0..3 {
            let at = { r.s.world.restore_from(&ring[void as usize]); r.digest() };
            let planted = |_: bool| Some("planted".to_string());
            assert_eq!(by_the_rule(&mut r, &guess, void, &planted), Ticked::Over("planted".into()));
            assert_eq!(r.digest(), at);
        }
        r.s.world.restore_from(&ring[38]);
        for t in 38..100 {
            let said = rows(&mut r, &truth, t);
            sim::try_step(&mut r.s.world, &r.s.data, &r.before).unwrap_or_else(|e| panic!("tick {t}: {e}"));
            assert_eq!((said, r.digest()), want[t as usize], "tick {t}");
            r.s.world.check_lists().unwrap();
        }
    }
}

/// A bundle that is refused leaves nothing for the room that loads next, nor
/// does a restore keep an old complaint.
#[test]
fn a_fault_ends_with_its_room() {
    let mut r = Room::new(load("mission_accept"));
    r.s.world.fault = Some("planted".into());
    let snap = r.s.world.snapshot();
    let mut other = load("mission_accept");
    assert_eq!(other.world.fault, None);
    let before = other.world.snapshot();
    assert_eq!(sim::try_step(&mut other.world, &other.data, &before), Ok(()));
    r.s.world.restore_from(&snap);
    assert_eq!(sim::try_step(&mut r.s.world, &r.s.data, &snap), Ok(()));
}
